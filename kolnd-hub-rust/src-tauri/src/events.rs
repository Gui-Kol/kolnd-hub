//! Eventos Tauri equivalentes aos listeners `on*` do preload do Electron.
//!
//! O preload do Electron expõe callbacks `onStatusChanged`, `onChatUnread`,
//! `onUninstallProgress` etc. que escutam eventos enviados pelo main para a
//! janela. No backend Rust estes eventos são publicados com os MESMOS nomes de
//! canal e formato de payload (`camelCase`) espelhando `kolnd-hub/src/shared`,
//! sempre para a janela principal (`window::main_window` + `emit_to("main")`).
//!
//! Não é telemetria e nada sai da máquina: os dados continuam locais na
//! janela do Hub. Este módulo concentra:
//! - constantes dos canais (um por listener do preload);
//! - validadores Task 04 dos payloads (`validate_*`), sem ecoar valor cru;
//! - `emit_to_main`: emissão tipada via `window::main_window` (nunca
//!   `get_webview_window`, que falha com WebViews filhos do Chat);
//! - comandos `events_emit_*` (`async` + `spawn_blocking`, `IpcFlowState`,
//!   validação Task 04 e `IpcResponse` pt-BR) registrados em `main.rs`.
//!
//! Observação de paridade: alguns fluxos têm eventos próprios do backend Rust
//! (`system:speedtest-progress`, `system:hwmon`, `first_run:*`, `app:status`,
//! `big-picture:*`). Esses eventos continuam sendo emitidos; os fluxos também
//! publicam o alias com o nome do Electron (ex.: `speedtest:progress`,
//! `hwmon:update`, `firstRun:*`, `app:status-changed`,
//! `bigPicture:enter-requested`) para que o renderer possa migrar sem quebra.

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_bool, validate_strict_object, BoundedString, ValidationError, ValidationFailure,
    ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store_schema::HudConfig;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager};

// ── Canais dos eventos (mesmos nomes do preload do Electron) ────────────

pub const EVENT_APP_STATUS_CHANGED: &str = "app:status-changed";
pub const EVENT_APP_OUTPUT: &str = "app:output";
pub const EVENT_CHAT_DISPLAY_REQUEST: &str = "chat:display-request";
pub const EVENT_CHAT_UNREAD: &str = "chat:unread";
pub const EVENT_CHAT_WHATSAPP_UNREAD: &str = "chat:whatsapp-unread";
pub const EVENT_SAUDE_WINDOWS_PROGRESS: &str = "saude-windows:progress";
pub const EVENT_SAUDE_OPEN: &str = "saude:open";
pub const EVENT_ANALISE_ESPACO_PROGRESS: &str = "analise-espaco:progress";
pub const EVENT_WINGET_UPGRADE_PROGRESS: &str = "winget:upgrade-progress";
pub const EVENT_SPEEDTEST_PROGRESS: &str = "speedtest:progress";
pub const EVENT_HWMON_UPDATE: &str = "hwmon:update";
pub const EVENT_DISPLAY_CHANGE_REVERTED: &str = "display:change-reverted";
pub const EVENT_HUD_STATUS: &str = "hud:status";
pub const EVENT_HUD_UPDATE: &str = "hud:update";
pub const EVENT_FOCUS_CHANGED: &str = "focus:changed";
pub const EVENT_GAME_SUSPENSION_CHANGE: &str = "game-suspension:change";
pub const EVENT_PROGRAMAS_PROGRESS: &str = "programas:progress";
pub const EVENT_UNINSTALL_PROGRESS: &str = "uninstall:progress";
pub const EVENT_UNINSTALL_LOG: &str = "uninstall:log";
pub const EVENT_UNINSTALL_COMPLETE: &str = "uninstall:complete";
pub const EVENT_BENCHMARK_PROGRESS: &str = "benchmark:progress";
pub const EVENT_BENCHMARK_STRESS_PROGRESS: &str = "benchmark:stress-progress";
pub const EVENT_FIRST_RUN_PROGRESS: &str = "firstRun:progress";
pub const EVENT_FIRST_RUN_LOG: &str = "firstRun:log";
pub const EVENT_FIRST_RUN_COMPLETE: &str = "firstRun:complete";
pub const EVENT_ORGANIZADOR_CHANGED: &str = "organizador:changed";
pub const EVENT_BIG_PICTURE_ENTER_REQUESTED: &str = "bigPicture:enter-requested";

/// Todos os nomes de evento implementados por este módulo (ordem do preload).
pub const ALL_EVENT_NAMES: [&str; 27] = [
    EVENT_APP_STATUS_CHANGED,
    EVENT_APP_OUTPUT,
    EVENT_CHAT_DISPLAY_REQUEST,
    EVENT_CHAT_UNREAD,
    EVENT_CHAT_WHATSAPP_UNREAD,
    EVENT_SAUDE_WINDOWS_PROGRESS,
    EVENT_SAUDE_OPEN,
    EVENT_ANALISE_ESPACO_PROGRESS,
    EVENT_WINGET_UPGRADE_PROGRESS,
    EVENT_SPEEDTEST_PROGRESS,
    EVENT_HWMON_UPDATE,
    EVENT_DISPLAY_CHANGE_REVERTED,
    EVENT_HUD_STATUS,
    EVENT_HUD_UPDATE,
    EVENT_FOCUS_CHANGED,
    EVENT_GAME_SUSPENSION_CHANGE,
    EVENT_PROGRAMAS_PROGRESS,
    EVENT_UNINSTALL_PROGRESS,
    EVENT_UNINSTALL_LOG,
    EVENT_UNINSTALL_COMPLETE,
    EVENT_BENCHMARK_PROGRESS,
    EVENT_BENCHMARK_STRESS_PROGRESS,
    EVENT_FIRST_RUN_PROGRESS,
    EVENT_FIRST_RUN_LOG,
    EVENT_FIRST_RUN_COMPLETE,
    EVENT_ORGANIZADOR_CHANGED,
    EVENT_BIG_PICTURE_ENTER_REQUESTED,
];

/// Comandos de emissão registrados em `main.rs` (o Tauri não aceita `:`).
pub const EVENT_COMMANDS: [&str; 27] = [
    "events_emit_app_status_changed",
    "events_emit_app_output",
    "events_emit_chat_display_request",
    "events_emit_chat_unread",
    "events_emit_chat_whatsapp_unread",
    "events_emit_saude_windows_progress",
    "events_emit_saude_open",
    "events_emit_analise_espaco_progress",
    "events_emit_winget_upgrade_progress",
    "events_emit_speedtest_progress",
    "events_emit_hwmon_update",
    "events_emit_display_change_reverted",
    "events_emit_hud_status",
    "events_emit_hud_update",
    "events_emit_focus_changed",
    "events_emit_game_suspension_change",
    "events_emit_programas_progress",
    "events_emit_uninstall_progress",
    "events_emit_uninstall_log",
    "events_emit_uninstall_complete",
    "events_emit_benchmark_progress",
    "events_emit_benchmark_stress_progress",
    "events_emit_first_run_progress",
    "events_emit_first_run_log",
    "events_emit_first_run_complete",
    "events_emit_organizador_changed",
    "events_emit_big_picture_enter_requested",
];

/// Mensagem fixa quando a janela principal não está disponível.
pub const MSG_MAIN_WINDOW_UNAVAILABLE: &str =
    "A janela principal não está disponível para receber o evento.";
/// Mensagem fixa quando o Tauri recusa a emissão do evento.
pub const MSG_EVENT_EMIT_FAILED: &str = "Não foi possível enviar o evento para a janela principal.";
/// Mensagem fixa quando a tarefa assíncrona de emissão é interrompida.
pub const MSG_EVENT_TASK_ABORTED: &str = "A emissão do evento foi interrompida antes de terminar.";
/// Limites de payload (bytes serializados) para evitar eventos gigantes.
pub const EVENT_OBJECT_MAX_BYTES: usize = 64 * 1024;
pub const EVENT_CHAT_DISPLAY_MAX_BYTES: usize = 2 * 1024 * 1024;
pub const EVENT_HUD_UPDATE_MAX_BYTES: usize = 256 * 1024;
pub const EVENT_ORGANIZER_MAX_BYTES: usize = 1024 * 1024;
pub const EVENT_BIG_PICTURE_MAX_BYTES: usize = 5 * 1024 * 1024;

const APP_STATUS_VALUES: [&str; 3] = ["running", "stopped", "error"];
const SAUDE_OPEN_SECTIONS: [&str; 2] = ["visao", "discos"];
const WINGET_PHASES: [&str; 4] = ["starting", "working", "done", "error"];
const SPEEDTEST_PHASES: [&str; 2] = ["download", "upload"];
const PROGRAMA_PHASES: [&str; 4] = ["running", "done", "error", "needsAdmin"];
const STEP_STATUSES: [&str; 3] = ["running", "done", "error"];
const BENCHMARK_PHASES: [&str; 2] = ["single", "multi"];

// ── Payloads tipados usados pelas emissões internas ─────────────────────

/// Payload de `app:status-changed` (`appId` + status em minúsculas).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatusChangedEvent {
    pub app_id: String,
    pub status: crate::absolem::AppStatus,
}

/// Payload de `winget:upgrade-progress` (mesmo formato de `shared/winget.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WingetUpgradeProgressEvent {
    pub id: String,
    pub percent: Option<f64>,
    pub phase: String,
    pub elapsed_ms: u64,
}

/// Payload de `benchmark:progress` (mesmo formato de `shared/benchmark.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkProgressEvent {
    pub phase: String,
    pub test_id: String,
    pub test_label: String,
    pub test_index: u32,
    pub test_count: u32,
    pub percent: f64,
}

/// Payload de `hud:status` (mesmo formato de `shared/hud.ts`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudStatusEvent {
    pub config: HudConfig,
    pub registered: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// ── Emissão ──────────────────────────────────────────────────────────────

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

/// Emite um evento tipado para a janela principal (`window::main_window` +
/// `emit_to("main", ...)`). Nunca entra em pânico: janela ausente ou erro do
/// Tauri viram `IpcError` com mensagem fixa pt-BR e log sem payload.
pub fn emit_to_main<T: Serialize + Clone>(
    app: &AppHandle,
    event: &str,
    payload: T,
) -> Result<(), IpcError> {
    let Some(window) = crate::window::main_window(app) else {
        logger::warn(
            "events",
            &format!("janela principal ausente; evento {event} não emitido"),
        );
        return Err(IpcError::new(
            IpcErrorCode::InvalidArgument,
            MSG_MAIN_WINDOW_UNAVAILABLE,
        ));
    };
    match window.emit_to(crate::window::MAIN_WINDOW_LABEL, event, payload) {
        Ok(()) => Ok(()),
        Err(err) => {
            logger::warn("events", &format!("falha ao emitir evento {event}: {err}"));
            Err(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_EVENT_EMIT_FAILED,
            ))
        }
    }
}

async fn emit_command(
    app: AppHandle,
    command: &'static str,
    event: &'static str,
    payload: Value,
    validate: fn(&Value) -> Result<Value, ValidationError>,
) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected(command, &error);
        return IpcResponse::fail(error);
    }
    let validated = match validate(&payload) {
        Ok(value) => value,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected(command, &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    match tauri::async_runtime::spawn_blocking(move || emit_to_main(&app, event, validated)).await {
        Ok(Ok(())) => {
            logger::debug(
                "events",
                &format!("evento {event} emitido para a janela principal"),
            );
            IpcResponse::done()
        }
        Ok(Err(error)) => {
            rejected(command, &error);
            IpcResponse::fail(error)
        }
        Err(_) => {
            let error = IpcError::new(IpcErrorCode::InvalidArgument, MSG_EVENT_TASK_ABORTED);
            rejected(command, &error);
            IpcResponse::fail(error)
        }
    }
}

fn missing_field(field: &'static str) -> ValidationError {
    ValidationError {
        field,
        failure: ValidationFailure::MissingField,
        message: "campo obrigatório ausente".to_owned(),
    }
}

fn out_of_range(field: &'static str) -> ValidationError {
    ValidationError {
        field,
        failure: ValidationFailure::InvalidFormat,
        message: "valor fora do intervalo permitido".to_owned(),
    }
}

// ── Helpers puros de validação ──────────────────────────────────────────

fn bounded_text(
    value: &Value,
    field: &'static str,
    max_len: usize,
) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type(field))?;
    if raw.len() > max_len {
        return Err(ValidationError::too_long(field, max_len));
    }
    Ok(raw.to_owned())
}

fn required_string(
    map: &Map<String, Value>,
    key: &'static str,
    max_len: usize,
) -> Result<String, ValidationError> {
    let value = map.get(key).ok_or_else(|| missing_field(key))?;
    BoundedString::new(key, max_len).validate(value)
}

fn optional_text(
    map: &Map<String, Value>,
    key: &'static str,
    max_len: usize,
) -> Result<Option<String>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => bounded_text(value, key, max_len).map(Some),
    }
}

fn required_bool(map: &Map<String, Value>, key: &'static str) -> Result<bool, ValidationError> {
    let value = map.get(key).ok_or_else(|| missing_field(key))?;
    validate_bool(value, key)
}

fn optional_bool(
    map: &Map<String, Value>,
    key: &'static str,
) -> Result<Option<bool>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => validate_bool(value, key).map(Some),
    }
}

fn required_u64(
    map: &Map<String, Value>,
    key: &'static str,
    min: u64,
    max: u64,
) -> Result<u64, ValidationError> {
    let value = map.get(key).ok_or_else(|| missing_field(key))?;
    let number = value
        .as_u64()
        .ok_or_else(|| ValidationError::invalid_type(key))?;
    if number < min || number > max {
        return Err(out_of_range(key));
    }
    Ok(number)
}

fn optional_u64(
    map: &Map<String, Value>,
    key: &'static str,
    min: u64,
    max: u64,
) -> Result<Option<u64>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => required_u64(map, key, min, max).map(Some),
    }
}

fn required_f64(
    map: &Map<String, Value>,
    key: &'static str,
    min: f64,
    max: f64,
) -> Result<f64, ValidationError> {
    let value = map.get(key).ok_or_else(|| missing_field(key))?;
    let number = value
        .as_f64()
        .filter(|value| value.is_finite())
        .ok_or_else(|| ValidationError::invalid_type(key))?;
    if number < min || number > max {
        return Err(out_of_range(key));
    }
    Ok(number)
}

fn optional_f64(
    map: &Map<String, Value>,
    key: &'static str,
    min: f64,
    max: f64,
) -> Result<Option<f64>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(_) => required_f64(map, key, min, max).map(Some),
    }
}

fn ensure_object(
    value: &Value,
    field: &'static str,
) -> Result<Map<String, Value>, ValidationError> {
    value
        .as_object()
        .cloned()
        .ok_or_else(|| ValidationError::invalid_type(field))
}

fn ensure_max_bytes(value: &Value, field: &'static str, max: usize) -> Result<(), ValidationError> {
    let bytes = serde_json::to_vec(value)
        .map(|encoded| encoded.len())
        .unwrap_or(usize::MAX);
    if bytes > max {
        return Err(ValidationError::too_long(field, max));
    }
    Ok(())
}

fn ensure_array(
    map: &Map<String, Value>,
    key: &'static str,
    max_items: usize,
) -> Result<(), ValidationError> {
    let value = map.get(key).ok_or_else(|| missing_field(key))?;
    let array = value
        .as_array()
        .ok_or_else(|| ValidationError::invalid_type(key))?;
    if array.len() > max_items {
        return Err(ValidationError::too_long(key, max_items));
    }
    Ok(())
}

// ── Validadores Task 04 por evento ──────────────────────────────────────

pub fn validate_app_status_changed(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(value, "payload", &["appId", "status"], &["appId", "status"])?;
    required_string(&map, "appId", 100)?;
    let status = map.get("status").unwrap_or(&Value::Null);
    Whitelist {
        field: "status",
        allowed: &APP_STATUS_VALUES,
    }
    .validate(status)?;
    Ok(value.clone())
}

pub fn validate_app_output(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(value, "payload", &["appId", "data"], &["appId", "data"])?;
    required_string(&map, "appId", 100)?;
    let data = map.get("data").unwrap_or(&Value::Null);
    bounded_text(data, "data", 16 * 1024)?;
    Ok(value.clone())
}

pub fn validate_chat_display_request(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["requestId", "sources", "audioAvailable", "error"],
        &["requestId", "sources", "audioAvailable"],
    )?;
    required_string(&map, "requestId", 128)?;
    ensure_array(&map, "sources", 50)?;
    let sources = map.get("sources").and_then(Value::as_array);
    if let Some(sources) = sources {
        if sources.iter().any(|item| !item.is_object()) {
            return Err(ValidationError::invalid_type("sources"));
        }
    }
    required_bool(&map, "audioAvailable")?;
    optional_text(&map, "error", 500)?;
    ensure_max_bytes(value, "payload", EVENT_CHAT_DISPLAY_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_chat_unread(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["count", "hasUnread"],
        &["count", "hasUnread"],
    )?;
    required_u64(&map, "count", 0, 999)?;
    required_bool(&map, "hasUnread")?;
    Ok(value.clone())
}

pub fn validate_chat_whatsapp_unread(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["count", "hasUnread", "increased", "focused"],
        &["count", "hasUnread", "increased", "focused"],
    )?;
    required_u64(&map, "count", 0, 999)?;
    required_bool(&map, "hasUnread")?;
    required_bool(&map, "increased")?;
    required_bool(&map, "focused")?;
    Ok(value.clone())
}

pub fn validate_saude_windows_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "supported",
            "running",
            "stage",
            "percent",
            "elapsedMs",
            "cancelRequested",
            "lastResult",
            "logPath",
            "error",
            "cancelled",
        ],
        &["supported", "running", "stage", "cancelRequested"],
    )?;
    required_bool(&map, "supported")?;
    required_bool(&map, "running")?;
    required_string(&map, "stage", 64)?;
    required_bool(&map, "cancelRequested")?;
    optional_f64(&map, "percent", 0.0, 100.0)?;
    optional_u64(&map, "elapsedMs", 0, u64::MAX)?;
    optional_text(&map, "logPath", 1024)?;
    optional_text(&map, "error", 500)?;
    optional_bool(&map, "cancelled")?;
    match map.get("lastResult") {
        None | Some(Value::Null) => {}
        Some(other) if other.is_object() => {}
        Some(_) => return Err(ValidationError::invalid_type("lastResult")),
    }
    ensure_max_bytes(value, "payload", EVENT_OBJECT_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_saude_open(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(value, "payload", &["section"], &["section"])?;
    let section = map.get("section").unwrap_or(&Value::Null);
    Whitelist {
        field: "section",
        allowed: &SAUDE_OPEN_SECTIONS,
    }
    .validate(section)?;
    Ok(value.clone())
}

pub fn validate_analise_espaco_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "runId",
            "entradas",
            "pastas",
            "arquivos",
            "bytes",
            "semAcesso",
            "pastasIgnoradas",
            "symlinksIgnorados",
            "decorridoMs",
            "limites",
        ],
        &[
            "runId",
            "entradas",
            "pastas",
            "arquivos",
            "bytes",
            "semAcesso",
            "pastasIgnoradas",
            "symlinksIgnorados",
            "decorridoMs",
            "limites",
        ],
    )?;
    required_string(&map, "runId", 128)?;
    for key in [
        "entradas",
        "pastas",
        "arquivos",
        "bytes",
        "semAcesso",
        "pastasIgnoradas",
        "symlinksIgnorados",
        "decorridoMs",
    ] {
        required_u64(&map, key, 0, u64::MAX)?;
    }
    let limites = map.get("limites").ok_or_else(|| missing_field("limites"))?;
    let limites_map = validate_strict_object(
        limites,
        "limites",
        &["tempo", "entradas", "profundidade"],
        &["tempo", "entradas", "profundidade"],
    )?;
    required_bool(&limites_map, "tempo")?;
    required_bool(&limites_map, "entradas")?;
    required_bool(&limites_map, "profundidade")?;
    Ok(value.clone())
}

pub fn validate_winget_upgrade_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["id", "percent", "phase", "elapsedMs"],
        &["id", "percent", "phase", "elapsedMs"],
    )?;
    required_string(&map, "id", 128)?;
    optional_f64(&map, "percent", 0.0, 100.0)?;
    let phase = map.get("phase").unwrap_or(&Value::Null);
    Whitelist {
        field: "phase",
        allowed: &WINGET_PHASES,
    }
    .validate(phase)?;
    required_u64(&map, "elapsedMs", 0, u64::MAX)?;
    Ok(value.clone())
}

pub fn validate_speedtest_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["phase", "bytes", "totalMs", "percent", "mbps", "elapsedMs"],
        &["phase", "bytes", "totalMs", "percent", "mbps", "elapsedMs"],
    )?;
    let phase = map.get("phase").unwrap_or(&Value::Null);
    Whitelist {
        field: "phase",
        allowed: &SPEEDTEST_PHASES,
    }
    .validate(phase)?;
    required_u64(&map, "bytes", 0, u64::MAX)?;
    required_u64(&map, "totalMs", 0, u64::MAX)?;
    required_f64(&map, "percent", 0.0, 100.0)?;
    optional_f64(&map, "mbps", 0.0, 1_000_000.0)?;
    required_u64(&map, "elapsedMs", 0, u64::MAX)?;
    Ok(value.clone())
}

pub fn validate_hwmon_update(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "capturedAt",
            "cpuUsagePercent",
            "cpuModel",
            "gpuModel",
            "gpuUsagePercent",
            "gpuVramUsedMb",
            "gpuVramTotalMb",
            "gpuTempC",
            "ramUsedPercent",
            "ramUsedBytes",
            "ramTotalBytes",
            "systemDiskFreePercent",
            "systemDiskFreeBytes",
            "systemDiskTotalBytes",
            "netRxBytesTotal",
            "netTxBytesTotal",
            "processes",
            "sensorsInstalled",
        ],
        &[
            "capturedAt",
            "ramUsedPercent",
            "ramUsedBytes",
            "ramTotalBytes",
        ],
    )?;
    required_string(&map, "capturedAt", 40)?;
    optional_f64(&map, "cpuUsagePercent", 0.0, 100.0)?;
    optional_text(&map, "cpuModel", 200)?;
    optional_text(&map, "gpuModel", 200)?;
    optional_f64(&map, "gpuUsagePercent", 0.0, 100.0)?;
    optional_u64(&map, "gpuVramUsedMb", 0, u64::MAX)?;
    optional_u64(&map, "gpuVramTotalMb", 0, u64::MAX)?;
    optional_f64(&map, "gpuTempC", -100.0, 500.0)?;
    required_f64(&map, "ramUsedPercent", 0.0, 100.0)?;
    required_u64(&map, "ramUsedBytes", 0, u64::MAX)?;
    required_u64(&map, "ramTotalBytes", 0, u64::MAX)?;
    optional_f64(&map, "systemDiskFreePercent", 0.0, 100.0)?;
    optional_u64(&map, "systemDiskFreeBytes", 0, u64::MAX)?;
    optional_u64(&map, "systemDiskTotalBytes", 0, u64::MAX)?;
    optional_u64(&map, "netRxBytesTotal", 0, u64::MAX)?;
    optional_u64(&map, "netTxBytesTotal", 0, u64::MAX)?;
    if map.contains_key("processes") {
        ensure_array(&map, "processes", 64)?;
        let processes = map.get("processes").and_then(Value::as_array);
        if let Some(processes) = processes {
            if processes.iter().any(|item| !item.is_object()) {
                return Err(ValidationError::invalid_type("processes"));
            }
        }
    }
    optional_bool(&map, "sensorsInstalled")?;
    ensure_max_bytes(value, "payload", EVENT_OBJECT_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_display_change_reverted(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["changeId", "ok", "error"],
        &["changeId", "ok"],
    )?;
    required_u64(&map, "changeId", 0, u64::MAX)?;
    required_bool(&map, "ok")?;
    optional_text(&map, "error", 500)?;
    Ok(value.clone())
}

pub fn validate_hud_status(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["config", "registered", "error"],
        &["config", "registered"],
    )?;
    let config = map.get("config").ok_or_else(|| missing_field("config"))?;
    ensure_object(config, "config")?;
    required_bool(&map, "registered")?;
    optional_text(&map, "error", 500)?;
    ensure_max_bytes(value, "payload", EVENT_OBJECT_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_hud_update(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "reading",
            "metrics",
            "config",
            "updatedAt",
            "snapshot",
            "size",
            "capturedAt",
            "fps",
            "items",
            "backgroundOpacity",
        ],
        &[],
    )?;
    if !map.contains_key("reading") && !map.contains_key("snapshot") {
        return Err(missing_field("reading"));
    }
    for key in [
        "reading", "metrics", "config", "snapshot", "size", "fps", "items",
    ] {
        if let Some(item) = map.get(key) {
            if !item.is_object() {
                return Err(ValidationError::invalid_type(key));
            }
        }
    }
    for key in ["updatedAt", "capturedAt"] {
        if map.contains_key(key) {
            let value = map.get(key).unwrap_or(&Value::Null);
            bounded_text(value, key, 40)?;
        }
    }
    optional_u64(&map, "backgroundOpacity", 0, 100)?;
    ensure_max_bytes(value, "payload", EVENT_HUD_UPDATE_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_focus_changed(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["ativo", "sairNoFimDoJogo"],
        &["ativo", "sairNoFimDoJogo"],
    )?;
    required_bool(&map, "ativo")?;
    required_bool(&map, "sairNoFimDoJogo")?;
    Ok(value.clone())
}

fn validate_skipped_counts(value: &Value) -> Result<(), ValidationError> {
    let map = validate_strict_object(
        value,
        "skipped",
        &["ram-auto", "saude"],
        &["ram-auto", "saude"],
    )?;
    required_u64(&map, "ram-auto", 0, u64::MAX)?;
    required_u64(&map, "saude", 0, u64::MAX)?;
    Ok(())
}

pub fn validate_game_suspension_change(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "prefs",
            "suspended",
            "since",
            "gameCount",
            "skipped",
            "lastSession",
        ],
        &[
            "prefs",
            "suspended",
            "since",
            "gameCount",
            "skipped",
            "lastSession",
        ],
    )?;
    let prefs = map.get("prefs").ok_or_else(|| missing_field("prefs"))?;
    let prefs_map = validate_strict_object(
        prefs,
        "prefs",
        &["enabled", "notifyOnEnter"],
        &["enabled", "notifyOnEnter"],
    )?;
    required_bool(&prefs_map, "enabled")?;
    required_bool(&prefs_map, "notifyOnEnter")?;
    required_bool(&map, "suspended")?;
    match map.get("since") {
        None | Some(Value::Null) => {}
        Some(raw) => {
            let text = bounded_text(raw, "since", 40)?;
            if text.is_empty() {
                return Err(ValidationError::empty("since"));
            }
        }
    }
    required_u64(&map, "gameCount", 0, u64::MAX)?;
    let skipped = map.get("skipped").ok_or_else(|| missing_field("skipped"))?;
    validate_skipped_counts(skipped)?;
    match map.get("lastSession") {
        None | Some(Value::Null) => {}
        Some(raw) => {
            let session = validate_strict_object(
                raw,
                "lastSession",
                &["startedAt", "endedAt", "skipped"],
                &["startedAt", "endedAt", "skipped"],
            )?;
            required_string(&session, "startedAt", 40)?;
            required_string(&session, "endedAt", 40)?;
            let session_skipped = session
                .get("skipped")
                .ok_or_else(|| missing_field("skipped"))?;
            validate_skipped_counts(session_skipped)?;
        }
    }
    ensure_max_bytes(value, "payload", EVENT_OBJECT_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_programas_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["id", "phase", "exitCode", "error"],
        &["id", "phase"],
    )?;
    required_string(&map, "id", 200)?;
    let phase = map.get("phase").unwrap_or(&Value::Null);
    Whitelist {
        field: "phase",
        allowed: &PROGRAMA_PHASES,
    }
    .validate(phase)?;
    match map.get("exitCode") {
        None | Some(Value::Null) => {}
        Some(raw) => {
            let code = raw
                .as_i64()
                .ok_or_else(|| ValidationError::invalid_type("exitCode"))?;
            if !(i64::from(i32::MIN)..=i64::from(i32::MAX)).contains(&code) {
                return Err(ValidationError::too_long("exitCode", 11));
            }
        }
    }
    optional_text(&map, "error", 500)?;
    Ok(value.clone())
}

pub fn validate_uninstall_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["stepId", "status", "progress", "message"],
        &["stepId", "status", "progress"],
    )?;
    required_string(&map, "stepId", 64)?;
    let status = map.get("status").unwrap_or(&Value::Null);
    Whitelist {
        field: "status",
        allowed: &STEP_STATUSES,
    }
    .validate(status)?;
    required_f64(&map, "progress", 0.0, 100.0)?;
    optional_text(&map, "message", 500)?;
    Ok(value.clone())
}

pub fn validate_uninstall_log(value: &Value) -> Result<Value, ValidationError> {
    bounded_text(value, "payload", 4096)?;
    Ok(value.clone())
}

pub fn validate_uninstall_complete(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "success",
            "spawned",
            "error",
            "stage",
            "wipeErrors",
            "logPath",
            "paused",
            "kloudError",
            "report",
            "needsReboot",
        ],
        &["success"],
    )?;
    required_bool(&map, "success")?;
    optional_bool(&map, "spawned")?;
    optional_text(&map, "error", 500)?;
    optional_text(&map, "stage", 64)?;
    optional_text(&map, "logPath", 1024)?;
    optional_text(&map, "kloudError", 500)?;
    optional_bool(&map, "paused")?;
    optional_bool(&map, "needsReboot")?;
    if map.contains_key("wipeErrors") {
        ensure_array(&map, "wipeErrors", 200)?;
        let errors = map.get("wipeErrors").and_then(Value::as_array);
        if let Some(errors) = errors {
            for item in errors {
                bounded_text(item, "wipeErrors", 1024)?;
            }
        }
    }
    ensure_max_bytes(value, "payload", EVENT_OBJECT_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_benchmark_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "phase",
            "testId",
            "testLabel",
            "testIndex",
            "testCount",
            "percent",
        ],
        &[
            "phase",
            "testId",
            "testLabel",
            "testIndex",
            "testCount",
            "percent",
        ],
    )?;
    let phase = map.get("phase").unwrap_or(&Value::Null);
    Whitelist {
        field: "phase",
        allowed: &BENCHMARK_PHASES,
    }
    .validate(phase)?;
    required_string(&map, "testId", 200)?;
    required_string(&map, "testLabel", 200)?;
    required_u64(&map, "testIndex", 1, 10_000)?;
    required_u64(&map, "testCount", 1, 10_000)?;
    required_f64(&map, "percent", 0.0, 100.0)?;
    Ok(value.clone())
}

pub fn validate_benchmark_stress_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["elapsedMs", "threads", "checksumOk"],
        &["elapsedMs", "threads", "checksumOk"],
    )?;
    required_u64(&map, "elapsedMs", 0, u64::MAX)?;
    required_u64(&map, "threads", 0, 1024)?;
    required_bool(&map, "checksumOk")?;
    Ok(value.clone())
}

pub fn validate_first_run_progress(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["stepId", "status", "progress", "message"],
        &["stepId", "status", "progress"],
    )?;
    required_string(&map, "stepId", 64)?;
    let status = map.get("status").unwrap_or(&Value::Null);
    Whitelist {
        field: "status",
        allowed: &STEP_STATUSES,
    }
    .validate(status)?;
    required_f64(&map, "progress", 0.0, 100.0)?;
    optional_text(&map, "message", 500)?;
    Ok(value.clone())
}

pub fn validate_first_run_log(value: &Value) -> Result<Value, ValidationError> {
    bounded_text(value, "payload", 4096)?;
    Ok(value.clone())
}

pub fn validate_first_run_complete(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(value, "payload", &["success", "error"], &["success"])?;
    required_bool(&map, "success")?;
    optional_text(&map, "error", 500)?;
    Ok(value.clone())
}

pub fn validate_organizador_changed(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &[
            "tarefas",
            "frentes",
            "marcos",
            "planos",
            "revisoesDiarias",
            "revisoesSemanais",
        ],
        &[
            "tarefas",
            "frentes",
            "marcos",
            "planos",
            "revisoesDiarias",
            "revisoesSemanais",
        ],
    )?;
    for key in [
        "tarefas",
        "frentes",
        "marcos",
        "planos",
        "revisoesDiarias",
        "revisoesSemanais",
    ] {
        let raw = map.get(key).unwrap_or(&Value::Null);
        if !raw.is_array() {
            return Err(ValidationError::invalid_type(key));
        }
    }
    ensure_max_bytes(value, "payload", EVENT_ORGANIZER_MAX_BYTES)?;
    Ok(value.clone())
}

pub fn validate_big_picture_enter_requested(value: &Value) -> Result<Value, ValidationError> {
    let map = validate_strict_object(
        value,
        "payload",
        &["captureDataUrl", "captureWidth", "captureHeight"],
        &[],
    )?;
    match map.get("captureDataUrl") {
        None | Some(Value::Null) => {}
        Some(raw) => {
            let data = raw
                .as_str()
                .ok_or_else(|| ValidationError::invalid_type("captureDataUrl"))?;
            if data.len() > 4 * 1024 * 1024 {
                return Err(ValidationError::too_long("captureDataUrl", 4 * 1024 * 1024));
            }
            if !data.is_empty() && !data.starts_with("data:image/") {
                return Err(ValidationError::invalid_format("captureDataUrl"));
            }
        }
    }
    optional_u64(&map, "captureWidth", 0, 100_000)?;
    optional_u64(&map, "captureHeight", 0, 100_000)?;
    ensure_max_bytes(value, "payload", EVENT_BIG_PICTURE_MAX_BYTES)?;
    Ok(value.clone())
}

// ── Comandos Tauri de emissão (registrados em main.rs) ─────────────────
//
// O Tauri não aceita `:` no nome do comando; `events_emit_<Canal>` emite o
// evento de mesmo canal para a janela principal. Todos são `async`, conferem
// `IpcFlowState` antes do despacho, validam o payload com Task 04 e devolvem
// `IpcResponse` pt-BR; a emissão roda em `spawn_blocking` (toca a janela).

#[tauri::command]
pub async fn events_emit_app_status_changed(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-app-status-changed",
        EVENT_APP_STATUS_CHANGED,
        payload,
        validate_app_status_changed,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_app_output(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-app-output",
        EVENT_APP_OUTPUT,
        payload,
        validate_app_output,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_chat_display_request(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-chat-display-request",
        EVENT_CHAT_DISPLAY_REQUEST,
        payload,
        validate_chat_display_request,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_chat_unread(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-chat-unread",
        EVENT_CHAT_UNREAD,
        payload,
        validate_chat_unread,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_chat_whatsapp_unread(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-chat-whatsapp-unread",
        EVENT_CHAT_WHATSAPP_UNREAD,
        payload,
        validate_chat_whatsapp_unread,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_saude_windows_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-saude-windows-progress",
        EVENT_SAUDE_WINDOWS_PROGRESS,
        payload,
        validate_saude_windows_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_saude_open(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-saude-open",
        EVENT_SAUDE_OPEN,
        payload,
        validate_saude_open,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_analise_espaco_progress(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-analise-espaco-progress",
        EVENT_ANALISE_ESPACO_PROGRESS,
        payload,
        validate_analise_espaco_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_winget_upgrade_progress(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-winget-upgrade-progress",
        EVENT_WINGET_UPGRADE_PROGRESS,
        payload,
        validate_winget_upgrade_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_speedtest_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-speedtest-progress",
        EVENT_SPEEDTEST_PROGRESS,
        payload,
        validate_speedtest_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_hwmon_update(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-hwmon-update",
        EVENT_HWMON_UPDATE,
        payload,
        validate_hwmon_update,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_display_change_reverted(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-display-change-reverted",
        EVENT_DISPLAY_CHANGE_REVERTED,
        payload,
        validate_display_change_reverted,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_hud_status(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-hud-status",
        EVENT_HUD_STATUS,
        payload,
        validate_hud_status,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_hud_update(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-hud-update",
        EVENT_HUD_UPDATE,
        payload,
        validate_hud_update,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_focus_changed(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-focus-changed",
        EVENT_FOCUS_CHANGED,
        payload,
        validate_focus_changed,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_game_suspension_change(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-game-suspension-change",
        EVENT_GAME_SUSPENSION_CHANGE,
        payload,
        validate_game_suspension_change,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_programas_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-programas-progress",
        EVENT_PROGRAMAS_PROGRESS,
        payload,
        validate_programas_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_uninstall_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-uninstall-progress",
        EVENT_UNINSTALL_PROGRESS,
        payload,
        validate_uninstall_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_uninstall_log(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-uninstall-log",
        EVENT_UNINSTALL_LOG,
        payload,
        validate_uninstall_log,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_uninstall_complete(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-uninstall-complete",
        EVENT_UNINSTALL_COMPLETE,
        payload,
        validate_uninstall_complete,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_benchmark_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-benchmark-progress",
        EVENT_BENCHMARK_PROGRESS,
        payload,
        validate_benchmark_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_benchmark_stress_progress(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-benchmark-stress-progress",
        EVENT_BENCHMARK_STRESS_PROGRESS,
        payload,
        validate_benchmark_stress_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_first_run_progress(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-first-run-progress",
        EVENT_FIRST_RUN_PROGRESS,
        payload,
        validate_first_run_progress,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_first_run_log(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-first-run-log",
        EVENT_FIRST_RUN_LOG,
        payload,
        validate_first_run_log,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_first_run_complete(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-first-run-complete",
        EVENT_FIRST_RUN_COMPLETE,
        payload,
        validate_first_run_complete,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_organizador_changed(app: AppHandle, payload: Value) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-organizador-changed",
        EVENT_ORGANIZADOR_CHANGED,
        payload,
        validate_organizador_changed,
    )
    .await
}

#[tauri::command]
pub async fn events_emit_big_picture_enter_requested(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<()> {
    emit_command(
        app,
        "events:emit-big-picture-enter-requested",
        EVENT_BIG_PICTURE_ENTER_REQUESTED,
        payload,
        validate_big_picture_enter_requested,
    )
    .await
}

#[cfg(test)]
#[path = "events.test.rs"]
mod tests;
