//! Comandos IPC `telemetry_*` (equivalentes aos canais `telemetry:*` do
//! Electron; o Tauri não aceita `:` no nome).
//!
//! - `telemetry_get_preferences` ↔ `telemetry:get-preferences`
//! - `telemetry_set_preferences` ↔ `telemetry:set-preferences`
//! - `telemetry_clear_local` ↔ `telemetry:clear-local`
//! - `telemetry_enqueue_event` ↔ `telemetry:enqueue-event`
//! - `telemetry_send_error` ↔ `telemetry:send-error`
//! - `telemetry_send_feedback` ↔ `telemetry:send-feedback`
//! - `telemetry_refresh_remote` ↔ `telemetry:refresh-remote`
//!
//! **Sem envio remoto nesta versão**: as preferências e a fila ficam locais em
//! `%APPDATA%\kolnd-hub\telemetry.json` / memória; `send-error`,
//! `send-feedback` e `refresh-remote` validam entrada/consentimento/rate limit
//! e respondem que não há destino remoto configurado. O `apiKey` nunca sai do
//! backend, não é logado e não faz parte da resposta de leitura.
//!
//! Todos os comandos são `async` e rodam o trabalho em `spawn_blocking` fora
//! da thread do handler IPC/WebView2; o `IpcFlowState` é conferido antes do
//! despacho e todo payload passa pela validação da Task 04 (objetos estritos,
//! allowlists e limites), com `IpcResponse` pt-BR sem ecoar valores crus.

#![allow(dead_code)]

use super::model::{
    normalize_error, normalize_event, normalize_feedback, TelemetryError, TelemetryEvent,
    TelemetryFeedback,
};
use super::preferences::{
    destination_changed, generate_uuid_v4, merge_preferences_patch, normalize_api_key,
    normalize_endpoint, now_telemetry_iso, PublicTelemetryPreferences, TelemetryPreferences,
    TelemetryPreferencesStore, TelemetryPrefsPatch, MSG_ENABLE_REQUIRES_CONFIG,
};
use super::queue::{TelemetryQueue, TelemetryRateLimiter};
use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::{
    validate_bool, validate_strict_object, ValidationError, ValidationFailure,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store_schema::now_ms;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Limite do envio imediato (erro/feedback): 10 por minuto.
pub const IMMEDIATE_SEND_LIMIT: u32 = 10;
/// Limite de leitura remota: 6 por minuto.
pub const REMOTE_READ_LIMIT: u32 = 6;
/// Janela dos rate limits (60 s).
pub const RATE_LIMIT_WINDOW_MS: i64 = 60_000;

/// Mensagem fixa quando o envio remoto está indisponível nesta versão.
pub const MSG_REMOTE_SENDING_DISABLED: &str =
    "O envio remoto de telemetria está desativado nesta versão.";
/// Mensagem fixa quando a tarefa é interrompida antes de terminar.
pub const MSG_TASK_ABORTED: &str =
    "A operação de telemetria foi interrompida antes de terminar. Tente novamente.";

const PREFERENCES_PATCH_KEYS: [&str; 3] = ["enabled", "endpoint", "apiKey"];

/// Resultado `{ success, error? }` igual ao `normalizeTelemetryOperationResult`
/// do Electron.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TelemetryOperationResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl TelemetryOperationResult {
    pub fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            error: Some(message.into()),
        }
    }

    pub fn denied() -> Self {
        Self {
            success: false,
            error: None,
        }
    }
}

/// Resposta de `telemetry_refresh_remote`: sem backend remoto, sempre nulos.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TelemetryRefreshResult {
    pub config: Option<Value>,
    pub license: Option<Value>,
}

impl TelemetryRefreshResult {
    pub fn empty() -> Self {
        Self {
            config: None,
            license: None,
        }
    }
}

/// Estado gerenciado no `main.rs`: preferências + fila + rate limits.
pub struct TelemetryState {
    pub store: TelemetryPreferencesStore,
    pub queue: TelemetryQueue,
    immediate_send_limit: TelemetryRateLimiter,
    remote_read_limit: TelemetryRateLimiter,
}

impl TelemetryState {
    pub fn with_store(store: TelemetryPreferencesStore) -> Self {
        Self {
            store,
            queue: TelemetryQueue::new(),
            immediate_send_limit: TelemetryRateLimiter::new(
                IMMEDIATE_SEND_LIMIT,
                RATE_LIMIT_WINDOW_MS,
            ),
            remote_read_limit: TelemetryRateLimiter::new(REMOTE_READ_LIMIT, RATE_LIMIT_WINDOW_MS),
        }
    }

    pub fn open_default() -> Self {
        Self::with_store(TelemetryPreferencesStore::open_default())
    }

    pub fn at(path: impl Into<PathBuf>) -> Self {
        Self::with_store(TelemetryPreferencesStore::at(path))
    }

    pub fn in_memory() -> Self {
        let store = TelemetryPreferencesStore::in_memory();
        store.ensure_installation_id();
        Self::with_store(store)
    }
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped = IpcError::from(error);
        rejected(command, &mapped);
        mapped
    })
}

fn flow_check(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    let result = app.state::<IpcFlowState>().ensure_unlocked();
    if let Err(error) = &result {
        rejected(command, error);
    }
    result
}

fn state_of(app: &AppHandle) -> Arc<TelemetryState> {
    Arc::clone(app.state::<Arc<TelemetryState>>().inner())
}

async fn blocking<T, F>(command: &str, task: F) -> IpcResponse<T>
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
        Err(_) => IpcResponse::fail(IpcError::new(
            IpcErrorCode::InvalidArgument,
            MSG_TASK_ABORTED,
        )),
    }
}

// ── Validação de payloads (puras) ────────────────────────────────────────

fn invalid_payload(message: &str) -> ValidationError {
    ValidationError {
        field: "payload",
        failure: ValidationFailure::InvalidFormat,
        message: message.to_owned(),
    }
}

/// `telemetry:set-preferences`: objeto estrito com ao menos uma das chaves
/// `enabled`, `endpoint`, `apiKey`; endpoint/chave são normalizados aqui e
/// valores inválidos são recusados (nunca ecoados).
pub fn validate_set_preferences_payload(
    payload: Option<&Value>,
) -> Result<TelemetryPrefsPatch, ValidationError> {
    let value = match payload {
        Some(value) if !value.is_null() => value,
        _ => return Err(ValidationError::invalid_type("payload")),
    };
    let map = validate_strict_object(value, "payload", &PREFERENCES_PATCH_KEYS, &[])?;
    if map.is_empty() {
        return Err(invalid_payload("preferências inválidas"));
    }
    let mut patch = TelemetryPrefsPatch::default();
    if let Some(raw) = map.get("enabled") {
        patch.enabled = Some(validate_bool(raw, "enabled")?);
    }
    if let Some(raw) = map.get("endpoint") {
        let text = raw
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("endpoint"))?;
        let normalized =
            normalize_endpoint(text).ok_or_else(|| ValidationError::invalid_format("endpoint"))?;
        patch.endpoint = Some(normalized);
    }
    if let Some(raw) = map.get("apiKey") {
        let text = raw
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("apiKey"))?;
        let normalized =
            normalize_api_key(text).ok_or_else(|| ValidationError::invalid_format("apiKey"))?;
        patch.api_key = Some(normalized);
    }
    Ok(patch)
}

/// `telemetry:enqueue-event`: objeto estrito no contrato do `TelemetryEvent`.
pub fn validate_event_payload(payload: Option<&Value>) -> Result<TelemetryEvent, ValidationError> {
    let value = match payload {
        Some(value) if !value.is_null() => value,
        _ => return Err(ValidationError::invalid_type("payload")),
    };
    normalize_event(value).ok_or_else(|| invalid_payload("evento de telemetria inválido"))
}

/// `telemetry:send-error`: objeto estrito no contrato do `TelemetryError`.
pub fn validate_error_payload(payload: Option<&Value>) -> Result<TelemetryError, ValidationError> {
    let value = match payload {
        Some(value) if !value.is_null() => value,
        _ => return Err(ValidationError::invalid_type("payload")),
    };
    normalize_error(value).ok_or_else(|| invalid_payload("erro de telemetria inválido"))
}

/// `telemetry:send-feedback`: objeto estrito no contrato do `TelemetryFeedback`.
pub fn validate_feedback_payload(
    payload: Option<&Value>,
) -> Result<TelemetryFeedback, ValidationError> {
    let value = match payload {
        Some(value) if !value.is_null() => value,
        _ => return Err(ValidationError::invalid_type("payload")),
    };
    normalize_feedback(value).ok_or_else(|| invalid_payload("feedback inválido"))
}

// ── Lógica pura dos comandos (testável sem AppHandle) ────────────────────

pub fn get_preferences(state: &TelemetryState) -> PublicTelemetryPreferences {
    state.store.public_preferences()
}

fn enqueue_session_start(state: &TelemetryState, now_ms_value: i64) -> bool {
    let event = TelemetryEvent {
        event_id: generate_uuid_v4(),
        timestamp: now_telemetry_iso(),
        event_type: "session_start".to_owned(),
        area: "dashboard".to_owned(),
        action: "open".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
    };
    state.queue.enqueue(event, now_ms_value)
}

pub fn set_preferences(
    state: &TelemetryState,
    patch: &TelemetryPrefsPatch,
) -> TelemetryOperationResult {
    let current = state.store.snapshot();
    let next = merge_preferences_patch(&current, patch);
    if patch.enabled == Some(true) && !next.enabled {
        return TelemetryOperationResult::failed(MSG_ENABLE_REQUIRES_CONFIG);
    }
    let destination_changed = destination_changed(&current, &next);
    let saved = match state.store.set(next) {
        Ok(saved) => saved,
        Err(message) => return TelemetryOperationResult::failed(message),
    };
    logger::info("telemetry", "preferências de telemetria salvas");
    // Limpa a fila ao desativar ou quando o destino mudou; apenas ligar o
    // toggle preserva eventos já enfileirados (igual ao Electron).
    if patch.enabled == Some(false) || destination_changed {
        state.queue.clear();
    }
    if patch.enabled == Some(true) && saved.enabled {
        let _ = enqueue_session_start(state, now_ms());
        logger::info(
            "telemetry",
            "toggle ativado: session_start de reativação enfileirado localmente",
        );
    }
    TelemetryOperationResult::ok()
}

pub fn clear_local(state: &TelemetryState) -> TelemetryOperationResult {
    let current = state.store.snapshot();
    let next = TelemetryPreferences {
        enabled: false,
        endpoint: String::new(),
        api_key: String::new(),
        installation_id: current.installation_id,
    };
    let result = match state.store.set(next) {
        Ok(_) => TelemetryOperationResult::ok(),
        Err(message) => TelemetryOperationResult::failed(message),
    };
    state.queue.clear();
    if result.success {
        logger::info("telemetry", "dados locais de telemetria limpos");
    }
    result
}

pub fn enqueue_event(state: &TelemetryState, event: TelemetryEvent) -> TelemetryOperationResult {
    if !state.store.snapshot().enabled {
        return TelemetryOperationResult::denied();
    }
    let ok = state.queue.enqueue(event, now_ms());
    if ok {
        TelemetryOperationResult::ok()
    } else {
        TelemetryOperationResult::denied()
    }
}

/// Erro de telemetria: valida consentimento/rate limit; não há envio remoto.
pub fn send_error(state: &TelemetryState, _error: TelemetryError) -> TelemetryOperationResult {
    if !state.store.snapshot().enabled || !state.immediate_send_limit.consume(now_ms()) {
        return TelemetryOperationResult::denied();
    }
    logger::info(
        "telemetry",
        "telemetry:send-error recebido; envio remoto desativado nesta versão",
    );
    TelemetryOperationResult::failed(MSG_REMOTE_SENDING_DISABLED)
}

/// Feedback: valida consentimento/rate limit; não há envio remoto.
pub fn send_feedback(
    state: &TelemetryState,
    _feedback: TelemetryFeedback,
) -> TelemetryOperationResult {
    if !state.store.snapshot().enabled || !state.immediate_send_limit.consume(now_ms()) {
        return TelemetryOperationResult::denied();
    }
    logger::info(
        "telemetry",
        "telemetry:send-feedback recebido; envio remoto desativado nesta versão",
    );
    TelemetryOperationResult::failed(MSG_REMOTE_SENDING_DISABLED)
}

/// Consulta remota: sem backend remoto, sempre `{ config: null, license: null }`.
pub fn refresh_remote(state: &TelemetryState) -> TelemetryRefreshResult {
    let prefs = state.store.snapshot();
    if !prefs.enabled {
        return TelemetryRefreshResult::empty();
    }
    if !state.remote_read_limit.consume(now_ms()) {
        return TelemetryRefreshResult::empty();
    }
    logger::debug(
        "telemetry",
        "telemetry:refresh-remote sem endpoint remoto nesta versão; resposta vazia",
    );
    TelemetryRefreshResult::empty()
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

#[tauri::command]
pub async fn telemetry_get_preferences(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<PublicTelemetryPreferences> {
    let command = "telemetry:get-preferences";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(get_preferences(&state))).await
}

#[tauri::command]
pub async fn telemetry_set_preferences(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryOperationResult> {
    let command = "telemetry:set-preferences";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let patch = match map_validation(command, validate_set_preferences_payload(payload.as_ref())) {
        Ok(patch) => patch,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = state_of(&app);
    blocking(command, move || Ok(set_preferences(&state, &patch))).await
}

#[tauri::command]
pub async fn telemetry_clear_local(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryOperationResult> {
    let command = "telemetry:clear-local";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(clear_local(&state))).await
}

#[tauri::command]
pub async fn telemetry_enqueue_event(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryOperationResult> {
    let command = "telemetry:enqueue-event";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let event = match map_validation(command, validate_event_payload(payload.as_ref())) {
        Ok(event) => event,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = state_of(&app);
    blocking(command, move || Ok(enqueue_event(&state, event))).await
}

#[tauri::command]
pub async fn telemetry_send_error(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryOperationResult> {
    let command = "telemetry:send-error";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let error_payload = match map_validation(command, validate_error_payload(payload.as_ref())) {
        Ok(error) => error,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = state_of(&app);
    blocking(command, move || Ok(send_error(&state, error_payload))).await
}

#[tauri::command]
pub async fn telemetry_send_feedback(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryOperationResult> {
    let command = "telemetry:send-feedback";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let feedback = match map_validation(command, validate_feedback_payload(payload.as_ref())) {
        Ok(feedback) => feedback,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = state_of(&app);
    blocking(command, move || Ok(send_feedback(&state, feedback))).await
}

#[tauri::command]
pub async fn telemetry_refresh_remote(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<TelemetryRefreshResult> {
    let command = "telemetry:refresh-remote";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = state_of(&app);
    blocking(command, move || Ok(refresh_remote(&state))).await
}

#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
