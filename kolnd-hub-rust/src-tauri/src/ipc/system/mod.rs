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

use crate::hud::hotkey::HotkeyManager;
use crate::hud::{
    self, build_status, is_presentmon_binary, read_fps, resolve_bundled_presentmon, sink_path,
    validate_hud_patch, write_heartbeat, HudFpsReading, HudStatus,
};
use crate::ipc::validation::{
    validate_bool, validate_importance_level, validate_strict_object, ValidationError,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store::ConfigStore;
use crate::store_schema::{HudConfig, ImportanceLevel, SaudeAmostra};
use crate::system::benchmark::{
    self, append_result, default_benchmark_path, load_results, run_cpu_benchmark,
    save_gpu_benchmark, validate_gpu_benchmark_payload, BenchmarkEntry,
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
use crate::system::programs::{self, InstalledProgram};
use crate::system::startup::{
    self, list_startup_items, set_startup_enabled, set_startup_importance, validate_startup_toggle,
    StartupItem, StartupToggle,
};
use crate::system::temp_clean::{self, TempCleanResult, TempPreview};
use crate::system::video::{self, VideoInfo};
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

#[tauri::command]
pub async fn system_video_get(app: AppHandle) -> IpcResponse<VideoInfo> {
    if let Err(error) = flow_check(&app) {
        return IpcResponse::fail(error);
    }
    blocking("system:video-get", || Ok(video::query_video_info())).await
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
    blocking("system:winget-upgrade", move || {
        Ok(upgrade_one(&state, &id))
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
    blocking("system:benchmark-cpu", move || {
        let entry = run_cpu_benchmark(parsed.threads, iterations);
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
    let started = stream.start(interval_ms, move |snapshot| {
        let _ = app.emit(HWMON_EVENT, &snapshot);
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

fn resource_dir_of(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok()
}

fn capture_sink_path() -> PathBuf {
    sink_path(&hud::resolve_capture_dir(&hud::default_program_data_dir()))
}

fn heartbeat_path_of(store: &ConfigStore) -> Option<PathBuf> {
    let config_path = store.path()?;
    let app_dir = config_path.parent()?;
    Some(hud::resolve_heartbeat_path(app_dir))
}

fn engine_bundled_for(app: &AppHandle) -> bool {
    resource_dir_of(app)
        .map(|dir| is_presentmon_binary(&resolve_bundled_presentmon(&dir)))
        .unwrap_or(false)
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
    let shortcut_registered = app.state::<HotkeyManager>().is_registered();
    let config_for_task = config;
    let sink = capture_sink_path();
    blocking("system:hud-status", move || {
        if let Some(path) = heartbeat {
            let _ = write_heartbeat(&path);
        }
        Ok(build_status(
            config_for_task,
            engine_bundled,
            &sink,
            now_ms(),
            shortcut_registered,
        ))
    })
    .await
}

#[tauri::command]
pub fn system_hud_config_set(
    flow: tauri::State<'_, IpcFlowState>,
    store: tauri::State<'_, ConfigStore>,
    hotkey: tauri::State<'_, HotkeyManager>,
    payload: Value,
) -> IpcResponse<HudConfig> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    let patch = match map_validation("system:hud-config-set", validate_hud_patch(&payload)) {
        Ok(patch) => patch,
        Err(error) => return IpcResponse::fail(error),
    };
    match hud::update_hud_config(&store, &patch) {
        Ok(updated) => {
            if updated.shortcut.is_none() {
                hotkey.unregister();
            }
            IpcResponse::ok(updated)
        }
        Err(message) => {
            let error = IpcError::new(IpcErrorCode::InvalidArgument, message);
            rejected("system:hud-config-set", &error);
            IpcResponse::fail(error)
        }
    }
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
            reading: read_fps(&sink, now_ms()),
            engine_bundled,
        })
    })
    .await
}

#[tauri::command]
pub fn system_hud_hotkey_enable(
    flow: tauri::State<'_, IpcFlowState>,
    app: AppHandle,
    store: tauri::State<'_, ConfigStore>,
    hotkey: tauri::State<'_, HotkeyManager>,
) -> IpcResponse<HotkeyResult> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    let Some(shortcut) = store.snapshot().hud.shortcut else {
        let error = IpcError::new(
            IpcErrorCode::InvalidArgument,
            "Nenhum atalho do HUD configurado. Defina uma combinação válida primeiro.",
        );
        rejected("system:hud-hotkey-enable", &error);
        return IpcResponse::fail(error);
    };
    match hotkey.register(&shortcut, move || {
        let _ = app.emit("system:hud-toggle", ());
    }) {
        Ok(()) => {
            logger::info("system", "hud: atalho global registrado");
            IpcResponse::ok(HotkeyResult {
                registered: true,
                error: None,
            })
        }
        Err(message) => {
            let error = IpcError::new(IpcErrorCode::Busy, message);
            rejected("system:hud-hotkey-enable", &error);
            IpcResponse::fail(error)
        }
    }
}

#[tauri::command]
pub fn system_hud_hotkey_disable(
    flow: tauri::State<'_, IpcFlowState>,
    hotkey: tauri::State<'_, HotkeyManager>,
) -> IpcResponse<HotkeyResult> {
    if let Err(error) = ensure_unlocked(&flow) {
        return IpcResponse::fail(error);
    }
    hotkey.unregister();
    IpcResponse::ok(HotkeyResult {
        registered: false,
        error: None,
    })
}

// Testes co-localizados (validadores de payload opcional e resultados IPC).
#[cfg(test)]
#[path = "system.test.rs"]
mod tests;
