//! Comandos IPC da tela Meu PC (Task 13).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome do comando
//! (`system_startup_get` ↔ `system:startup-get`). Todo argumento vindo do
//! renderer chega como `Value` e é validado (tipo, tamanho, allowlist, objeto
//! estrito) antes de qualquer uso; mensagens de erro nunca ecoam o valor cru.
//!
//! Handlers de leitura rodam o trabalho de sistema dentro de
//! `tauri::async_runtime::spawn_blocking` (a thread da UI nunca espera por
//! PowerShell/registro/winget), com timeout e cancelamento cooperativo.

#![allow(dead_code)]

use crate::hud::capture::{activate_capture, CapturePaths};
use crate::hud::hotkey::HotkeyManager;
use crate::hud::{
    self, read_fps_with_engine, resolve_presentmon_for_app, validate_hud_patch, write_heartbeat,
    HudFpsReading, HudStatus,
};
use crate::ipc::validation::{
    validate_bool, validate_importance_level, validate_strict_object, ValidationError,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::shortcuts::{ShortcutAction, ShortcutManager};
use crate::store::ConfigStore;
use crate::store_schema::{HudConfig, ImportanceLevel, SaudeAmostra};
use crate::system::benchmark::{
    self, append_result, clear_results, default_benchmark_path, load_results, run_cpu_benchmark,
    save_gpu_benchmark, validate_gpu_benchmark_payload, BenchmarkEntry,
};
use crate::system::display::{
    self, spawn_revert_watchdog, DisplayChangeState, DisplayChangeTicket, DisplayConfirmResult,
    DisplayRevertResult, DisplayRevertedEvent, PendingDisplayAction,
};
use crate::system::health::{self, record_health_snapshot, HealthSnapshot};
use crate::system::hwmon::{
    collect_hwmon_snapshot, normalize_interval_ms, HwmonSnapshot, HwmonStream, HWMON_EVENT,
};
use crate::system::memory::{
    collect_memory_snapshot, purge_standby_memory, trim_working_sets, MemorySnapshot,
    RamOptimizeResult,
};
use crate::system::network::{self, NetworkInfo};
use crate::system::now_ms;
use crate::system::power::{
    cancel_shutdown, schedule_shutdown, validate_shutdown_minutes, PowerActionResult,
    PowerScheduleState, PowerScheduleStatus,
};
use crate::system::programs::{self, InstalledProgram, ProgramUninstallState};
use crate::system::ram_auto::{
    RamAutoPrefs, RamAutoService, RamAutoStatus, RAM_AUTO_MAX_INTERVAL_MINUTES,
    RAM_AUTO_MIN_INTERVAL_MINUTES,
};
use crate::system::speedtest::{
    run_speed_test, SpeedTestCancelResult, SpeedTestProgress, SpeedTestResult, SpeedTestState,
    SPEEDTEST_PROGRESS_EVENT,
};
use crate::system::startup::{
    self, list_startup_items, set_startup_enabled, set_startup_importance, validate_startup_toggle,
    StartupItem, StartupToggle,
};
use crate::system::temp_clean::{self, TempCleanResult, TempPreview};
use crate::system::video::{self, PowerScheme, VideoInfo};
use crate::system::winget::{
    cancel_upgrade, list_upgrades, upgrade_one, validate_upgrade_payload, WingetCancelResult,
    WingetListResult, WingetState, WingetUpgradeResult,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn internal_error() -> IpcError {
    IpcError::new(
        IpcErrorCode::InvalidArgument,
        "Não foi possível concluir a operação agora. Tente novamente.",
    )
}

fn join_error() -> IpcError {
    IpcError::new(
        IpcErrorCode::InvalidArgument,
        "A operação foi interrompida antes de terminar. Tente novamente.",
    )
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped = IpcError::from(error);
        rejected(command, &mapped);
        mapped
    })
}

/// Executa a tarefa pesada fora da thread da UI e converte em `IpcResponse`.
async fn blocking<T, F>(command: &'static str, task: F) -> IpcResponse<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(Ok(data)) => IpcResponse::ok(data),
        Ok(Err(error)) => {
            rejected(command, &error);
            IpcResponse::fail(error)
        }
        Err(_) => IpcResponse::fail(join_error()),
    }
}

fn ensure_unlocked(flow: &IpcFlowState) -> Result<(), IpcError> {
    flow.ensure_unlocked()
}

fn flow_check(app: &AppHandle) -> Result<(), IpcError> {
    app.state::<IpcFlowState>().ensure_unlocked()
}

// ── Validação de payloads opcionais (puras, testadas) ────────────────────

/// `force` opcional: ausente/null → `false`; precisa ser booleano estrito.
pub fn validate_force_flag(value: Option<&Value>) -> Result<bool, ValidationError> {
    match value {
        None | Some(Value::Null) => Ok(false),
        Some(other) => validate_bool(other, "force"),
    }
}

/// Payload opcional do benchmark de CPU: `{ threads?, iterations? }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CpuBenchmarkPayload {
    pub threads: Option<usize>,
    pub iterations: Option<u64>,
}

pub const MAX_BENCHMARK_ITERATIONS: u64 = 20_000_000;

pub fn validate_benchmark_payload(
    payload: Option<&Value>,
) -> Result<CpuBenchmarkPayload, ValidationError> {
    let Some(value) = payload else {
        return Ok(CpuBenchmarkPayload::default());
    };
    if value.is_null() {
        return Ok(CpuBenchmarkPayload::default());
    }
    let map = validate_strict_object(value, "payload", &["threads", "iterations"], &[])?;
    let mut out = CpuBenchmarkPayload::default();
    if let Some(raw) = map.get("threads") {
        let threads = raw
            .as_u64()
            .filter(|value| (1..=benchmark::MAX_BENCHMARK_THREADS as u64).contains(value))
            .ok_or_else(|| ValidationError::invalid_format("threads"))?;
        out.threads = usize::try_from(threads).ok();
    }
    if let Some(raw) = map.get("iterations") {
        let iterations = raw
            .as_u64()
            .filter(|value| (1..=MAX_BENCHMARK_ITERATIONS).contains(value))
            .ok_or_else(|| ValidationError::invalid_format("iterations"))?;
        out.iterations = Some(iterations);
    }
    Ok(out)
}

/// Payload opcional do monitor: `{ intervalMs? }`.
pub fn validate_hwmon_interval_payload(payload: Option<&Value>) -> Result<u64, ValidationError> {
    let Some(value) = payload else {
        return Ok(normalize_interval_ms(None));
    };
    if value.is_null() {
        return Ok(normalize_interval_ms(None));
    }
    let map = validate_strict_object(value, "payload", &["intervalMs"], &[])?;
    let Some(raw) = map.get("intervalMs") else {
        return Ok(normalize_interval_ms(None));
    };
    let interval = raw
        .as_u64()
        .ok_or_else(|| ValidationError::invalid_type("intervalMs"))?;
    Ok(normalize_interval_ms(Some(interval)))
}

/// `system_speedtest_start`/`cancel` não aceitam argumentos: apenas
/// `None`/`null` são aceitos (qualquer objeto/valor é recusado).
pub fn validate_no_payload(payload: Option<&Value>) -> Result<(), ValidationError> {
    match payload {
        None | Some(Value::Null) => Ok(()),
        Some(_) => Err(ValidationError::invalid_format("payload")),
    }
}

pub const RAM_AUTO_KEYS: [&str; 2] = ["enabled", "intervalMinutes"];

/// Payload `system_ram_auto_set`: objeto estrito
/// `{ enabled: boolean, intervalMinutes: inteiro 1..60 }`.
pub fn validate_ram_auto_payload(payload: &Value) -> Result<RamAutoPrefs, ValidationError> {
    let map = validate_strict_object(payload, "payload", &RAM_AUTO_KEYS, &RAM_AUTO_KEYS)?;
    let enabled = validate_bool(map.get("enabled").unwrap_or(&Value::Null), "enabled")?;
    let raw = map.get("intervalMinutes").unwrap_or(&Value::Null);
    let minutes = raw
        .as_u64()
        .filter(|value| {
            (RAM_AUTO_MIN_INTERVAL_MINUTES..=RAM_AUTO_MAX_INTERVAL_MINUTES).contains(value)
        })
        .ok_or_else(|| ValidationError::invalid_format("intervalMinutes"))?;
    Ok(RamAutoPrefs {
        enabled,
        interval_minutes: minutes,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwmonStartResult {
    pub running: bool,
    pub interval_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSaveOutcome {
    pub entry: BenchmarkEntry,
    pub entries: Vec<BenchmarkEntry>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudFpsPayload {
    pub reading: HudFpsReading,
    pub engine_bundled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyResult {
    pub registered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudActivatePayload {
    pub ok: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub reading: HudFpsReading,
    pub engine_bundled: bool,
}

// ── Inicialização ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn system_startup_get(app: AppHandle) -> IpcResponse<Vec<StartupItem>> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let overrides = app.state::<ConfigStore>().snapshot().startup_importance;
    blocking("system:startup-get", move || {
        list_startup_items(&overrides)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

#[tauri::command]
pub async fn system_startup_toggle(app: AppHandle, payload: Value) -> IpcResponse<StartupToggle> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let toggle = match map_validation("system:startup-toggle", validate_startup_toggle(&payload)) {
        Ok(toggle) => toggle,
        Err(error) => return IpcResponse::fail(error),
    };
    let response_toggle = toggle.clone();
    blocking("system:startup-toggle", move || {
        set_startup_enabled(&toggle)
            .map(|()| response_toggle)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

#[tauri::command]
pub fn system_startup_set_importance(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    payload: Value,
) -> IpcResponse<String> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    let map = match map_validation(
        "system:startup-set-importance",
        validate_strict_object(
            &payload,
            "payload",
            &["id", "importance"],
            &["id", "importance"],
        ),
    ) {
        Ok(map) => map,
        Err(error) => return IpcResponse::fail(error),
    };
    let raw_id = map.get("id").cloned().unwrap_or(Value::Null);
    let id = match map_validation(
        "system:startup-set-importance",
        raw_id
            .as_str()
            .map(str::trim)
            .filter(|value| startup::parse_startup_id(value).is_some())
            .map(str::to_owned)
            .ok_or_else(|| ValidationError::not_allowed("id")),
    ) {
        Ok(id) => id,
        Err(error) => return IpcResponse::fail(error),
    };
    let importance_label = match map_validation(
        "system:startup-set-importance",
        validate_importance_level(map.get("importance").unwrap_or(&Value::Null)),
    ) {
        Ok(label) => label,
        Err(error) => return IpcResponse::fail(error),
    };
    let Some(level) = ImportanceLevel::parse(&importance_label) else {
        let error = IpcError::new(
            IpcErrorCode::NotAllowed,
            "importance: valor fora da allowlist",
        );
        rejected("system:startup-set-importance", &error);
        return IpcResponse::fail(error);
    };
    match set_startup_importance(&store, &id, level) {
        Ok(()) => IpcResponse::ok(startup::importance_label(level).to_owned()),
        Err(message) => {
            let error = IpcError::new(IpcErrorCode::InvalidArgument, message);
            rejected("system:startup-set-importance", &error);
            IpcResponse::fail(error)
        }
    }
}

// ── Vídeo e energia ───────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayModePayload {
    pub display_id: String,
    pub width: u32,
    pub height: u32,
    pub refresh_hz: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayScalePayload {
    pub display_id: String,
    pub percent: u32,
}

fn validate_display_id_field(
    map: &serde_json::Map<String, Value>,
) -> Result<String, ValidationError> {
    let raw = map
        .get("displayId")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| ValidationError::invalid_type("displayId"))?;
    if raw.is_empty() {
        return Err(ValidationError::empty("displayId"));
    }
    if raw.len() > display::MAX_DISPLAY_ID_LENGTH {
        return Err(ValidationError::too_long(
            "displayId",
            display::MAX_DISPLAY_ID_LENGTH,
        ));
    }
    if !display::is_valid_display_id(raw) {
        return Err(ValidationError::invalid_format("displayId"));
    }
    Ok(raw.to_owned())
}

fn required_u32(
    map: &serde_json::Map<String, Value>,
    field: &'static str,
) -> Result<u32, ValidationError> {
    let value = map
        .get(field)
        .and_then(Value::as_u64)
        .filter(|value| *value <= u64::from(u32::MAX))
        .ok_or_else(|| ValidationError::invalid_type(field))?;
    u32::try_from(value).map_err(|_| ValidationError::invalid_type(field))
}

/// Valida o payload `{ displayId, width, height, refreshHz }`.
pub fn validate_display_mode_payload(
    payload: &Value,
) -> Result<DisplayModePayload, ValidationError> {
    let map = validate_strict_object(
        payload,
        "payload",
        &["displayId", "width", "height", "refreshHz"],
        &["displayId", "width", "height", "refreshHz"],
    )?;
    let display_id = validate_display_id_field(&map)?;
    let width = required_u32(&map, "width")?;
    let height = required_u32(&map, "height")?;
    let refresh_hz = required_u32(&map, "refreshHz")?;
    if !(display::MIN_WIDTH..=display::MAX_WIDTH).contains(&width) {
        return Err(ValidationError::invalid_format("width"));
    }
    if !(display::MIN_HEIGHT..=display::MAX_HEIGHT).contains(&height) {
        return Err(ValidationError::invalid_format("height"));
    }
    if !(display::MIN_REFRESH_HZ..=display::MAX_REFRESH_HZ).contains(&refresh_hz) {
        return Err(ValidationError::invalid_format("refreshHz"));
    }
    Ok(DisplayModePayload {
        display_id,
        width,
        height,
        refresh_hz,
    })
}

/// Valida o payload `{ displayId, percent }` (degraus de escala conhecidos).
pub fn validate_display_scale_payload(
    payload: &Value,
) -> Result<DisplayScalePayload, ValidationError> {
    let map = validate_strict_object(
        payload,
        "payload",
        &["displayId", "percent"],
        &["displayId", "percent"],
    )?;
    let display_id = validate_display_id_field(&map)?;
    let percent = required_u32(&map, "percent")?;
    if !display::SCALE_STEPS.contains(&percent) {
        return Err(ValidationError::invalid_format("percent"));
    }
    Ok(DisplayScalePayload {
        display_id,
        percent,
    })
}

fn display_state_of(app: &AppHandle) -> Arc<DisplayChangeState> {
    let state = app.state::<Arc<DisplayChangeState>>();
    Arc::clone(state.inner())
}

#[tauri::command]
pub async fn system_video_get(app: AppHandle) -> IpcResponse<VideoInfo> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:video-get", || Ok(video::query_video_info())).await
}

#[tauri::command]
pub async fn system_video_power_plan_set(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<PowerScheme> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let id = match map_validation(
        "system:video-power-plan-set",
        video::validate_power_plan_payload(&payload),
    ) {
        Ok(id) => id,
        Err(error) => return IpcResponse::fail(error),
    };
    blocking("system:video-power-plan-set", move || {
        video::set_active_power_scheme(&id)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))
    })
    .await
}

#[tauri::command]
pub async fn system_video_mode_set(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<DisplayChangeTicket> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let input = match map_validation(
        "system:video-mode-set",
        validate_display_mode_payload(&payload),
    ) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = display_state_of(&app);
    let app_for_task = app.clone();
    blocking("system:video-mode-set", move || {
        let displays = display::query_displays();
        let display = displays
            .iter()
            .find(|item| item.id.eq_ignore_ascii_case(&input.display_id))
            .ok_or_else(|| {
                IpcError::new(IpcErrorCode::InvalidArgument, "Monitor não encontrado.")
            })?;
        let available = display.resolutions.iter().any(|resolution| {
            resolution.width == input.width
                && resolution.height == input.height
                && resolution.refresh_rates.contains(&input.refresh_hz)
        });
        if !available {
            return Err(IpcError::new(
                IpcErrorCode::NotAllowed,
                display::resolution_error_message(-100),
            ));
        }
        let (Some(previous_width), Some(previous_height), Some(previous_refresh)) =
            (display.width, display.height, display.refresh_hz)
        else {
            return Err(IpcError::new(
                IpcErrorCode::InvalidArgument,
                "Não foi possível ler o modo atual da tela.",
            ));
        };
        display::apply_display_mode(&display.id, input.width, input.height, input.refresh_hz)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        let ticket = state.schedule(PendingDisplayAction::Mode {
            device: display.id.clone(),
            width: previous_width,
            height: previous_height,
            refresh_hz: previous_refresh,
        });
        let change_id = ticket.id;
        let timeout_ms = ticket.timeout_ms;
        spawn_revert_watchdog(
            Arc::clone(&state),
            change_id,
            timeout_ms,
            move |ok, error| {
                let event = DisplayRevertedEvent {
                    change_id,
                    ok,
                    error,
                };
                let _ = app_for_task.emit("system:display-reverted", event.clone());
                // Alias com o canal do preload do Electron (`display:change-reverted`).
                let _ = crate::events::emit_to_main(
                    &app_for_task,
                    crate::events::EVENT_DISPLAY_CHANGE_REVERTED,
                    event,
                );
            },
        );
        logger::info(
            "system",
            "video: resolução/taxa aplicada; aguardando confirmação",
        );
        Ok(ticket)
    })
    .await
}

#[tauri::command]
pub async fn system_video_scale_set(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<DisplayChangeTicket> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let input = match map_validation(
        "system:video-scale-set",
        validate_display_scale_payload(&payload),
    ) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = display_state_of(&app);
    let app_for_task = app.clone();
    blocking("system:video-scale-set", move || {
        let displays = display::query_displays();
        let display = displays
            .iter()
            .find(|item| item.id.eq_ignore_ascii_case(&input.display_id))
            .ok_or_else(|| {
                IpcError::new(IpcErrorCode::InvalidArgument, "Monitor não encontrado.")
            })?;
        let Some(scale_info) = display.scale.as_ref() else {
            return Err(IpcError::new(
                IpcErrorCode::NotAllowed,
                "Não foi possível ler a escala atual da tela.",
            ));
        };
        if !scale_info.options.contains(&input.percent) {
            return Err(IpcError::new(
                IpcErrorCode::NotAllowed,
                display::scale_error_message(-100),
            ));
        }
        let raw = display::read_display_scale(&display.id).ok_or_else(|| {
            IpcError::new(
                IpcErrorCode::InvalidArgument,
                "Não foi possível ler a escala atual da tela.",
            )
        })?;
        let rel = display::scale_percent_to_rel(
            input.percent,
            scale_info.recommended,
            raw.min_rel,
            raw.max_rel,
        )
        .ok_or_else(|| {
            IpcError::new(IpcErrorCode::NotAllowed, display::scale_error_message(-100))
        })?;
        let previous_rel = raw.cur_rel;
        display::apply_display_scale_rel(&display.id, rel)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        let ticket = state.schedule(PendingDisplayAction::Scale {
            device: display.id.clone(),
            scale_rel: previous_rel,
        });
        let change_id = ticket.id;
        let timeout_ms = ticket.timeout_ms;
        spawn_revert_watchdog(
            Arc::clone(&state),
            change_id,
            timeout_ms,
            move |ok, error| {
                let event = DisplayRevertedEvent {
                    change_id,
                    ok,
                    error,
                };
                let _ = app_for_task.emit("system:display-reverted", event.clone());
                // Alias com o canal do preload do Electron (`display:change-reverted`).
                let _ = crate::events::emit_to_main(
                    &app_for_task,
                    crate::events::EVENT_DISPLAY_CHANGE_REVERTED,
                    event,
                );
            },
        );
        logger::info("system", "video: escala aplicada; aguardando confirmação");
        Ok(ticket)
    })
    .await
}

#[tauri::command]
pub async fn system_video_change_confirm(app: AppHandle) -> IpcResponse<DisplayConfirmResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let state = display_state_of(&app);
    blocking("system:video-change-confirm", move || {
        let confirmed = state.confirm();
        Ok(DisplayConfirmResult {
            ok: true,
            confirmed,
        })
    })
    .await
}

#[tauri::command]
pub async fn system_video_change_revert(app: AppHandle) -> IpcResponse<DisplayRevertResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let state = display_state_of(&app);
    blocking("system:video-change-revert", move || {
        match state.revert_pending() {
            Some(Ok(())) | None => Ok(DisplayRevertResult {
                ok: true,
                error: None,
            }),
            Some(Err(message)) => Ok(DisplayRevertResult {
                ok: false,
                error: Some(message),
            }),
        }
    })
    .await
}

// ── winget ────────────────────────────────────────────────────────────────

fn winget_state_of(app: &AppHandle) -> Arc<WingetState> {
    let state = app.state::<Arc<WingetState>>();
    Arc::clone(state.inner())
}

#[tauri::command]
pub async fn system_winget_list(
    app: AppHandle,
    force: Option<Value>,
) -> IpcResponse<WingetListResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let force = match map_validation("system:winget-list", validate_force_flag(force.as_ref())) {
        Ok(force) => force,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = winget_state_of(&app);
    blocking("system:winget-list", move || {
        Ok(list_upgrades(&state, force))
    })
    .await
}

#[tauri::command]
pub async fn system_winget_upgrade(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<WingetUpgradeResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let id = match map_validation("system:winget-upgrade", validate_upgrade_payload(&payload)) {
        Ok(id) => id,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = winget_state_of(&app);
    let app_for_task = app.clone();
    blocking("system:winget-upgrade", move || {
        let started = std::time::Instant::now();
        let _ = crate::events::emit_to_main(
            &app_for_task,
            crate::events::EVENT_WINGET_UPGRADE_PROGRESS,
            crate::events::WingetUpgradeProgressEvent {
                id: id.clone(),
                percent: None,
                phase: "starting".to_owned(),
                elapsed_ms: 0,
            },
        );
        let result = upgrade_one(&state, &id);
        let elapsed_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
        let _ = crate::events::emit_to_main(
            &app_for_task,
            crate::events::EVENT_WINGET_UPGRADE_PROGRESS,
            crate::events::WingetUpgradeProgressEvent {
                id,
                percent: None,
                phase: if result.ok { "done" } else { "error" }.to_owned(),
                elapsed_ms,
            },
        );
        Ok(result)
    })
    .await
}

#[tauri::command]
pub fn system_winget_cancel(
    flow: tauri::State<'_, IpcFlowState>,
    state: tauri::State<'_, Arc<WingetState>>,
) -> IpcResponse<WingetCancelResult> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(cancel_upgrade(&state))
}

// ── Rede/DNS, limpeza, programas ──────────────────────────────────────────

#[tauri::command]
pub async fn system_network_get(app: AppHandle) -> IpcResponse<NetworkInfo> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:network-get", || Ok(network::query_network_info())).await
}

fn speedtest_state_of(app: &AppHandle) -> Arc<SpeedTestState> {
    let state = app.state::<Arc<SpeedTestState>>();
    Arc::clone(state.inner())
}

#[tauri::command]
pub async fn system_speedtest_start(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SpeedTestResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(
        "system:speedtest-start",
        validate_no_payload(payload.as_ref()),
    ) {
        return IpcResponse::fail(error);
    }
    let state = speedtest_state_of(&app);
    let cancel_state = Arc::clone(&state);
    let Some(guard) = state.try_begin() else {
        let error = IpcError::new(
            IpcErrorCode::Busy,
            "Já existe um teste de velocidade em andamento.",
        );
        rejected("system:speedtest-start", &error);
        return IpcResponse::fail(error);
    };
    blocking("system:speedtest-start", move || {
        let _guard = guard;
        let progress_app = app;
        let cancel = move || cancel_state.is_cancel_requested();
        let mut on_progress = |progress: SpeedTestProgress| {
            let _ = progress_app.emit(SPEEDTEST_PROGRESS_EVENT, progress.clone());
            // Alias com o canal do preload do Electron (`speedtest:progress`).
            let _ = crate::events::emit_to_main(
                &progress_app,
                crate::events::EVENT_SPEEDTEST_PROGRESS,
                progress,
            );
        };
        Ok(run_speed_test(&cancel, &mut on_progress))
    })
    .await
}

#[tauri::command]
pub async fn system_speedtest_cancel(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SpeedTestCancelResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(
        "system:speedtest-cancel",
        validate_no_payload(payload.as_ref()),
    ) {
        return IpcResponse::fail(error);
    }
    let state = speedtest_state_of(&app);
    blocking("system:speedtest-cancel", move || Ok(state.cancel())).await
}

#[tauri::command]
pub async fn system_temp_preview(app: AppHandle) -> IpcResponse<TempPreview> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:temp-preview", || Ok(temp_clean::preview_temp())).await
}

#[tauri::command]
pub async fn system_temp_clean(app: AppHandle) -> IpcResponse<TempCleanResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:temp-clean", || Ok(temp_clean::clean_temp())).await
}

#[tauri::command]
pub async fn system_programs_get(app: AppHandle) -> IpcResponse<Vec<InstalledProgram>> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:programs-get", || Ok(programs::list_programs())).await
}

#[tauri::command]
pub async fn system_programs_uninstall(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<programs::ProgramUninstallResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let input = match map_validation(
        "system:programs-uninstall",
        programs::validate_uninstall_payload(&payload),
    ) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = Arc::clone(app.state::<Arc<ProgramUninstallState>>().inner());
    blocking("system:programs-uninstall", move || {
        let _guard = state.try_begin().ok_or_else(|| {
            IpcError::new(
                IpcErrorCode::Busy,
                "Já existe uma desinstalação em andamento. Aguarde o término e tente de novo.",
            )
        })?;
        logger::info("system", "programas: desinstalação solicitada");
        Ok(programs::uninstall_program(&input.id, input.elevated))
    })
    .await
}

// ── Saúde e memória ───────────────────────────────────────────────────────

#[tauri::command]
pub async fn system_health_collect(app: AppHandle) -> IpcResponse<HealthSnapshot> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let hw = match tauri::async_runtime::spawn_blocking(collect_hwmon_snapshot).await {
        Ok(snapshot) => snapshot,
        Err(_) => return IpcResponse::fail(join_error()),
    };
    let store = app.state::<ConfigStore>();
    IpcResponse::ok(record_health_snapshot(&store, &hw))
}

#[tauri::command]
pub fn system_health_history(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
) -> IpcResponse<Vec<SaudeAmostra>> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    IpcResponse::ok(health::health_history(&store))
}

#[tauri::command]
pub async fn system_ram_get(app: AppHandle) -> IpcResponse<MemorySnapshot> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:ram-get", || Ok(collect_memory_snapshot())).await
}

#[tauri::command]
pub async fn system_ram_optimize(app: AppHandle) -> IpcResponse<RamOptimizeResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:ram-optimize", || Ok(trim_working_sets())).await
}

#[tauri::command]
pub async fn system_ram_purge(app: AppHandle) -> IpcResponse<RamOptimizeResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:ram-purge", || Ok(purge_standby_memory())).await
}

fn ram_auto_service_of(app: &AppHandle) -> Arc<RamAutoService> {
    let state = app.state::<Arc<RamAutoService>>();
    Arc::clone(state.inner())
}

#[tauri::command]
pub async fn system_ram_auto_get(app: AppHandle) -> IpcResponse<RamAutoStatus> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let service = ram_auto_service_of(&app);
    blocking("system:ram-auto-get", move || Ok(service.status())).await
}

#[tauri::command]
pub async fn system_ram_auto_set(app: AppHandle, payload: Value) -> IpcResponse<RamAutoStatus> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let prefs = match map_validation("system:ram-auto-set", validate_ram_auto_payload(&payload)) {
        Ok(prefs) => prefs,
        Err(error) => return IpcResponse::fail(error),
    };
    let service = ram_auto_service_of(&app);
    blocking("system:ram-auto-set", move || {
        let status = service
            .set_prefs(prefs)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        logger::info(
            "system",
            &format!(
                "ram-auto: preferência salva (ativa={}, intervalo={} min)",
                status.enabled, status.interval_minutes
            ),
        );
        Ok(status)
    })
    .await
}

// ── Benchmark CPU/GPU ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn system_benchmark_cpu(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<BenchmarkSaveOutcome> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let parsed = match map_validation(
        "system:benchmark-cpu",
        validate_benchmark_payload(payload.as_ref()),
    ) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(error),
    };
    let iterations = parsed
        .iterations
        .unwrap_or(benchmark::DEFAULT_CPU_ITERATIONS);
    let app_for_task = app.clone();
    blocking("system:benchmark-cpu", move || {
        let _ = crate::events::emit_to_main(
            &app_for_task,
            crate::events::EVENT_BENCHMARK_PROGRESS,
            crate::events::BenchmarkProgressEvent {
                phase: "single".to_owned(),
                test_id: "cpu-workload".to_owned(),
                test_label: "CPU".to_owned(),
                test_index: 1,
                test_count: 1,
                percent: 0.0,
            },
        );
        let entry = run_cpu_benchmark(parsed.threads, iterations);
        let _ = crate::events::emit_to_main(
            &app_for_task,
            crate::events::EVENT_BENCHMARK_PROGRESS,
            crate::events::BenchmarkProgressEvent {
                phase: "multi".to_owned(),
                test_id: "cpu-workload".to_owned(),
                test_label: "CPU".to_owned(),
                test_index: 1,
                test_count: 1,
                percent: 100.0,
            },
        );
        let path = default_benchmark_path().ok_or_else(internal_error)?;
        let entries = append_result(&path, entry.clone())
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        Ok(BenchmarkSaveOutcome { entry, entries })
    })
    .await
}

#[tauri::command]
pub async fn system_benchmark_save_gpu(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<BenchmarkSaveOutcome> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let input = match map_validation(
        "system:benchmark-save-gpu",
        validate_gpu_benchmark_payload(&payload),
    ) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(error),
    };
    blocking("system:benchmark-save-gpu", move || {
        let path = default_benchmark_path().ok_or_else(internal_error)?;
        let (entry, entries) = save_gpu_benchmark(&path, input)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        Ok(BenchmarkSaveOutcome { entry, entries })
    })
    .await
}

#[tauri::command]
pub async fn system_benchmark_results(app: AppHandle) -> IpcResponse<Vec<BenchmarkEntry>> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:benchmark-results", || {
        Ok(default_benchmark_path()
            .map(|path| load_results(&path))
            .unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn system_benchmark_clear(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<Vec<BenchmarkEntry>> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(
        "system:benchmark-clear",
        validate_no_payload(payload.as_ref()),
    ) {
        return IpcResponse::fail(error);
    }
    blocking("system:benchmark-clear", || {
        let Some(path) = default_benchmark_path() else {
            return Err(internal_error());
        };
        let entries = clear_results(&path)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        logger::info("system", "benchmark: histórico local limpo");
        Ok(entries)
    })
    .await
}

// ── Monitor de hardware ───────────────────────────────────────────────────

#[tauri::command]
pub async fn system_hwmon_sample(app: AppHandle) -> IpcResponse<HwmonSnapshot> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:hwmon-sample", || Ok(collect_hwmon_snapshot())).await
}

#[tauri::command]
pub fn system_hwmon_start(
    flow: tauri::State<'_, IpcFlowState>,
    app: AppHandle,
    stream: tauri::State<'_, HwmonStream>,
    payload: Option<Value>,
) -> IpcResponse<HwmonStartResult> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    let interval_ms = match map_validation(
        "system:hwmon-start",
        validate_hwmon_interval_payload(payload.as_ref()),
    ) {
        Ok(interval) => interval,
        Err(error) => return IpcResponse::fail(error),
    };
    let hwmon_app = app.clone();
    let started = stream.start(interval_ms, move |snapshot| {
        let _ = hwmon_app.emit(HWMON_EVENT, &snapshot);
        // Alias com o canal do preload do Electron (`hwmon:update`).
        let _ =
            crate::events::emit_to_main(&hwmon_app, crate::events::EVENT_HWMON_UPDATE, snapshot);
    });
    if !started {
        let error = IpcError::new(
            IpcErrorCode::Busy,
            "Não foi possível iniciar o monitor de hardware.",
        );
        rejected("system:hwmon-start", &error);
        return IpcResponse::fail(error);
    }
    logger::info(
        "system",
        &format!("hwmon: monitor ativo ({interval_ms} ms)"),
    );
    IpcResponse::ok(HwmonStartResult {
        running: true,
        interval_ms,
    })
}

#[tauri::command]
pub fn system_hwmon_stop(
    flow: tauri::State<'_, IpcFlowState>,
    stream: tauri::State<'_, HwmonStream>,
) -> IpcResponse<HwmonStartResult> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    stream.stop();
    IpcResponse::ok(HwmonStartResult {
        running: false,
        interval_ms: 0,
    })
}

// ── HUD FPS (PresentMon embarcado) ────────────────────────────────────────

// Desligamento programado (aba Vídeo e energia): status, agendar e cancelar.

/// Status atual do desligamento programado (deadline persistida + contagem).
#[tauri::command]
pub async fn system_power_schedule_get(app: AppHandle) -> IpcResponse<PowerScheduleStatus> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let app_for_task = app.clone();
    blocking("system:power-schedule-get", move || {
        let state = app_for_task.state::<Arc<PowerScheduleState>>();
        Ok(state.status(now_ms()))
    })
    .await
}

/// Agenda o desligamento em N minutos (1..1440). O renderer só envia o número;
/// o backend monta `shutdown.exe /s /t <segundos> /c <texto fixo>`.
#[tauri::command]
pub async fn system_power_schedule_shutdown(
    app: AppHandle,
    minutes: Option<Value>,
) -> IpcResponse<PowerActionResult> {
    let command = "system:power-schedule-shutdown";
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let total = match map_validation(command, validate_shutdown_minutes(minutes.as_ref())) {
        Ok(total) => total,
        Err(error) => return IpcResponse::fail(error),
    };
    let app_for_task = app.clone();
    blocking(command, move || {
        let state = app_for_task.state::<Arc<PowerScheduleState>>();
        Ok(schedule_shutdown(&state, total))
    })
    .await
}

/// Cancela o desligamento agendado (`shutdown.exe /a`).
#[tauri::command]
pub async fn system_power_cancel_shutdown(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<PowerActionResult> {
    let command = "system:power-cancel-shutdown";
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let app_for_task = app.clone();
    blocking(command, move || {
        let state = app_for_task.state::<Arc<PowerScheduleState>>();
        Ok(cancel_shutdown(&state))
    })
    .await
}

fn resource_dir_of(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok()
}

fn capture_sink_path() -> PathBuf {
    hud::default_sink_path()
}

fn heartbeat_path_of(store: &ConfigStore) -> Option<PathBuf> {
    let config_path = store.path()?;
    let app_dir = config_path.parent()?;
    Some(hud::resolve_heartbeat_path(app_dir))
}

fn engine_bundled_for(app: &AppHandle) -> bool {
    resolve_presentmon_for_app(app).is_some()
}

fn hud_shortcut_registered_for(app: &AppHandle) -> bool {
    if let Some(manager) = app.try_state::<ShortcutManager>() {
        manager.is_action_registered(ShortcutAction::Hud)
    } else if let Some(hotkey) = app.try_state::<HotkeyManager>() {
        hotkey.is_registered()
    } else {
        let _ = resource_dir_of(app);
        false
    }
}

/// Publica `hud:status` (canal do preload do Electron) na janela principal.
fn emit_hud_status_event(app: &AppHandle, config: &HudConfig) {
    let _ = crate::events::emit_to_main(
        app,
        crate::events::EVENT_HUD_STATUS,
        crate::events::HudStatusEvent {
            config: config.clone(),
            registered: hud_shortcut_registered_for(app),
            error: None,
        },
    );
}

#[tauri::command]
pub async fn system_hud_status(app: AppHandle) -> IpcResponse<HudStatus> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let config = app.state::<ConfigStore>().snapshot().hud;
    let heartbeat = if config.visible {
        let store = app.state::<ConfigStore>();
        heartbeat_path_of(&store)
    } else {
        None
    };
    let engine_bundled = engine_bundled_for(&app);
    let shortcut_registered = hud_shortcut_registered_for(&app);
    let config_for_task = config;
    let sink = capture_sink_path();
    let status_app = app.clone();
    blocking("system:hud-status", move || {
        if let Some(path) = heartbeat {
            let _ = write_heartbeat(&path);
        }
        let reading =
            read_fps_with_engine(&sink, now_ms(), engine_bundled, Some(std::process::id()));
        emit_hud_status_event(&status_app, &config_for_task);
        Ok(HudStatus {
            config: config_for_task,
            engine_bundled,
            fps: reading,
            shortcut_registered,
        })
    })
    .await
}

#[tauri::command]
pub async fn system_hud_config_set(app: AppHandle, payload: Value) -> IpcResponse<HudConfig> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let patch = match map_validation("system:hud-config-set", validate_hud_patch(&payload)) {
        Ok(patch) => patch,
        Err(error) => return IpcResponse::fail(error),
    };
    let app_for_task = app.clone();
    blocking("system:hud-config-set", move || {
        let store = app_for_task.state::<ConfigStore>();
        let updated = hud::update_hud_config(&store, &patch)
            .map_err(|message| IpcError::new(IpcErrorCode::InvalidArgument, message))?;
        if updated.shortcut.is_none() {
            if let Some(manager) = app_for_task.try_state::<ShortcutManager>() {
                manager.unregister_action(ShortcutAction::Hud);
            } else if let Some(hotkey) = app_for_task.try_state::<HotkeyManager>() {
                hotkey.unregister();
            }
        }
        hud::overlay::apply_config(&app_for_task, &updated);
        emit_hud_status_event(&app_for_task, &updated);
        Ok(updated)
    })
    .await
}

#[tauri::command]
pub async fn system_hud_fps(app: AppHandle) -> IpcResponse<HudFpsPayload> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let engine_bundled = engine_bundled_for(&app);
    let sink = capture_sink_path();
    blocking("system:hud-fps", move || {
        Ok(HudFpsPayload {
            reading: read_fps_with_engine(
                &sink,
                now_ms(),
                engine_bundled,
                Some(std::process::id()),
            ),
            engine_bundled,
        })
    })
    .await
}

#[tauri::command]
pub async fn system_hud_fps_activate(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<HudActivatePayload> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(
        "system:hud-fps-activate",
        validate_no_payload(payload.as_ref()),
    ) {
        return IpcResponse::fail(error);
    }
    let app_for_task = app.clone();
    blocking("system:hud-fps-activate", move || {
        let paths = CapturePaths::resolve(&app_for_task);
        let activation = activate_capture(&paths);
        let engine_bundled = paths.presentmon.is_some();
        let sink = paths.sink;
        let reading =
            read_fps_with_engine(&sink, now_ms(), engine_bundled, Some(std::process::id()));
        Ok(HudActivatePayload {
            ok: activation.ok,
            cancelled: activation.cancelled,
            error: activation.error,
            reading,
            engine_bundled,
        })
    })
    .await
}

#[tauri::command]
pub async fn system_hud_hotkey_enable(app: AppHandle) -> IpcResponse<HotkeyResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let shortcut = app.state::<ConfigStore>().snapshot().hud.shortcut;
    let Some(shortcut) = shortcut else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Nenhum atalho do HUD configurado. Defina uma combinação válida primeiro.",
        );
        rejected("system:hud-hotkey-enable", &error);
        return IpcResponse::fail(error);
    };
    let app_for_task = app.clone();
    blocking("system:hud-hotkey-enable", move || {
        let result = if let Some(manager) = app_for_task.try_state::<ShortcutManager>() {
            manager.ensure_registered(ShortcutAction::Hud, &shortcut)
        } else if let Some(hotkey) = app_for_task.try_state::<HotkeyManager>() {
            let emit_app = app_for_task.clone();
            hotkey.register(&shortcut, move || {
                let _ = emit_app.emit("system:hud-toggle", ());
            })
        } else {
            Err("Atalho global indisponível.".to_owned())
        };
        match result {
            Ok(()) => {
                logger::info("system", "hud: atalho global registrado");
                let config = app_for_task.state::<ConfigStore>().snapshot().hud;
                emit_hud_status_event(&app_for_task, &config);
                Ok(HotkeyResult {
                    registered: true,
                    error: None,
                })
            }
            Err(message) => Err(IpcError::new(IpcErrorCode::Busy, message)),
        }
    })
    .await
}

#[tauri::command]
pub async fn system_hud_hotkey_disable(app: AppHandle) -> IpcResponse<HotkeyResult> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    let app_for_task = app.clone();
    blocking("system:hud-hotkey-disable", move || {
        if let Some(manager) = app_for_task.try_state::<ShortcutManager>() {
            manager.unregister_action(ShortcutAction::Hud);
        } else if let Some(hotkey) = app_for_task.try_state::<HotkeyManager>() {
            hotkey.unregister();
        }
        let config = app_for_task.state::<ConfigStore>().snapshot().hud;
        emit_hud_status_event(&app_for_task, &config);
        Ok(HotkeyResult {
            registered: false,
            error: None,
        })
    })
    .await
}

// Testes co-localizados (validadores de payload opcional e resultados IPC).
#[cfg(test)]
#[path = "system.test.rs"]
mod tests;
