//! Comandos IPC da aba **Saúde** (Meu PC → Saúde).
//!
//! Nomes Tauri equivalentes aos canais do Electron (o Tauri não aceita `:`):
//! - `saude_windows_start` ↔ `saude-windows:start` (sem argumentos);
//! - `saude_windows_status` ↔ `saude-windows:status` (sem argumentos);
//! - `saude_windows_cancel` ↔ `saude-windows:cancel` (sem argumentos);
//! - evento `saude-windows:progress` emitido durante a execução DISM/SFC;
//! - `saude_discos_get` ↔ `saude-discos:get` (`omitido`/`null`/`{}`/`{ elevated: boolean }`);
//! - `saude_discos_refresh` ↔ `saude-discos:refresh` (sem argumentos);
//! - `saude_tendencia_get_history` ↔ `saude-tendencia:get-history` (sem argumentos);
//! - `saude_tendencia_clear_history` ↔ `saude-tendencia:clear-history` (sem argumentos);
//! - `saude_tendencia_get_alertas` ↔ `saude-tendencia:get-alertas` (sem argumentos);
//! - `saude_tendencia_set_alertas` ↔ `saude-tendencia:set-alertas` (booleano estrito).
//!
//! Segurança (padrão Task 04): o `IpcFlowState` é conferido antes do despacho,
//! todo payload é validado (objeto estrito/whitelist/booleano estrito) antes de
//! tocar em UAC/PowerShell/arquivo e toda resposta é `IpcResponse` pt-BR, sem
//! ecoar valores crus. Todo trabalho pesado roda em `spawn_blocking`.

#![allow(dead_code)]

use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store_schema::{now_ms, SaudeAlertasPrefs, SaudeAmostra};
use crate::system::saude::discos::{
    SaudeDiscosGetParams, SaudeDiscosOrigem, SaudeDiscosService, SaudeDiscosSnapshot,
};
use crate::system::saude::tendencia::{SaudeAlertasSetResult, SaudeTendenciaState};
use crate::system::saude::windows::{
    SaudeWindowsCancelResult, SaudeWindowsProgress, SaudeWindowsService, SaudeWindowsStartResult,
    SAUDE_WINDOWS_PROGRESS_EVENT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Resposta de `saude-tendencia:clear-history` (mesmo formato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClearHistoryResult {
    pub success: bool,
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
            "A operação foi interrompida antes de terminar. Tente novamente.",
        )),
    }
}

// ── Validação de payloads (puras, testadas em `ipc.test.rs`) ─────────────

/// `saude_discos_get`: ausência/`null`/`{}` ou objeto estrito `{ elevated?: boolean }`.
pub fn validate_discos_get_payload(
    payload: Option<&Value>,
) -> Result<SaudeDiscosGetParams, ValidationError> {
    match payload {
        None | Some(Value::Null) => Ok(SaudeDiscosGetParams { elevated: false }),
        Some(value @ Value::Object(_)) => {
            let map = validate_strict_object(value, "payload", &["elevated"], &[])?;
            let elevated = match map.get("elevated") {
                None => false,
                Some(raw) => validate_bool(raw, "elevated")?,
            };
            Ok(SaudeDiscosGetParams { elevated })
        }
        Some(_) => Err(ValidationError::invalid_type("payload")),
    }
}

/// `saude_tendencia_set_alertas`: exatamente um booleano estrito.
pub fn validate_set_alertas_payload(payload: Option<&Value>) -> Result<bool, ValidationError> {
    match payload {
        Some(value) => validate_bool(value, "payload"),
        None => Err(ValidationError::invalid_type("payload")),
    }
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Inicia DISM + SFC (UAC único) e retorna imediatamente; o progresso vai por
/// evento `saude-windows:progress`. Uma execução por vez.
#[tauri::command]
pub async fn saude_windows_start(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeWindowsStartResult> {
    let command = "saude-windows:start";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let service = Arc::clone(app.state::<Arc<SaudeWindowsService>>().inner());
    blocking(command, move || Ok(service.start())).await
}

/// Devolve o progresso atual da verificação (ou o estado ocioso).
#[tauri::command]
pub async fn saude_windows_status(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeWindowsProgress> {
    let command = "saude-windows:status";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let service = Arc::clone(app.state::<Arc<SaudeWindowsService>>().inner());
    blocking(command, move || Ok(service.status())).await
}

/// Pede o cancelamento entre estágios (grava `stop.flag`).
#[tauri::command]
pub async fn saude_windows_cancel(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeWindowsCancelResult> {
    let command = "saude-windows:cancel";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let service = Arc::clone(app.state::<Arc<SaudeWindowsService>>().inner());
    blocking(command, move || Ok(service.cancel())).await
}

/// Leitura dos discos: básica sem UAC por padrão; `{ elevated: true }` abre UM
/// UAC para os contadores SMART. Uma leitura elevada válida grava uma amostra
/// no histórico de tendência (best-effort).
#[tauri::command]
pub async fn saude_discos_get(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeDiscosSnapshot> {
    let command = "saude-discos:get";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let params = match map_validation(command, validate_discos_get_payload(payload.as_ref())) {
        Ok(params) => params,
        Err(error) => return IpcResponse::fail(error),
    };
    let service = Arc::clone(app.state::<Arc<SaudeDiscosService>>().inner());
    let tendencia = Arc::clone(app.state::<Arc<SaudeTendenciaState>>().inner());
    blocking(command, move || {
        let at = now_ms();
        let snapshot = service.get(params.elevated, at);
        if params.elevated && snapshot.source == SaudeDiscosOrigem::Admin {
            let _ = tendencia.registrar_snapshot_admin(&snapshot, at);
        }
        Ok(snapshot)
    })
    .await
}

/// Botão "Atualizar": ignora o cache de 60 s e faz uma leitura básica nova.
#[tauri::command]
pub async fn saude_discos_refresh(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeDiscosSnapshot> {
    let command = "saude-discos:refresh";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let service = Arc::clone(app.state::<Arc<SaudeDiscosService>>().inner());
    blocking(command, move || Ok(service.refresh(now_ms()))).await
}

/// Histórico local agregado de saúde (mais recente primeiro; sem dado pessoal).
#[tauri::command]
pub async fn saude_tendencia_get_history(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<Vec<SaudeAmostra>> {
    let command = "saude-tendencia:get-history";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = Arc::clone(app.state::<Arc<SaudeTendenciaState>>().inner());
    blocking(command, move || Ok(state.history())).await
}

/// Limpa o histórico local de saúde (não altera as preferências de alerta).
#[tauri::command]
pub async fn saude_tendencia_clear_history(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<ClearHistoryResult> {
    let command = "saude-tendencia:clear-history";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = Arc::clone(app.state::<Arc<SaudeTendenciaState>>().inner());
    blocking(command, move || {
        Ok(ClearHistoryResult {
            success: state.clear_history(),
        })
    })
    .await
}

/// Preferências de alerta de saúde (default desligado).
#[tauri::command]
pub async fn saude_tendencia_get_alertas(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeAlertasPrefs> {
    let command = "saude-tendencia:get-alertas";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let state = Arc::clone(app.state::<Arc<SaudeTendenciaState>>().inner());
    blocking(command, move || Ok(state.alertas())).await
}

/// Liga/desliga as notificações de alerta de saúde (booleano estrito). Ao
/// ligar, avalia imediatamente a amostra mais recente (se recente).
#[tauri::command]
pub async fn saude_tendencia_set_alertas(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<SaudeAlertasSetResult> {
    let command = "saude-tendencia:set-alertas";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let enabled = match map_validation(command, validate_set_alertas_payload(payload.as_ref())) {
        Ok(enabled) => enabled,
        Err(error) => return IpcResponse::fail(error),
    };
    let state = Arc::clone(app.state::<Arc<SaudeTendenciaState>>().inner());
    blocking(command, move || {
        let result = state.set_alertas_habilitado(enabled);
        if result.success && enabled {
            let _ = state.avaliar_alertas_agora(now_ms());
        }
        Ok(result)
    })
    .await
}

/// Nome do evento de progresso (exposto para testes e documentação).
pub const SAUDE_WINDOWS_EVENT: &str = SAUDE_WINDOWS_PROGRESS_EVENT;

#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
