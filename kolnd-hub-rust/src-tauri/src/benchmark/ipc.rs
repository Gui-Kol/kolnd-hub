//! Comandos IPC do teste de estresse (`benchmark:stress-*`).
//!
//! Nomes Tauri (o Tauri não aceita `:` no nome):
//! - `benchmark_stress_start` ↔ `benchmark:stress-start` (sem argumentos);
//! - `benchmark_stress_stop` ↔ `benchmark:stress-stop` (sem argumentos);
//! - `benchmark_stress_ack` ↔ `benchmark:stress-ack` (sem argumentos; sinal de
//!   vida do watchdog);
//! - `benchmark_stress_progress` — leitura do progresso agregado atual (mesmo
//!   payload do evento `benchmark:stress-progress`, emitido para
//!   `window::main_window` a cada 500 ms durante o estresse).
//!
//! Todos são `async` + `spawn_blocking` (spawn/kill de processos e emissão de
//! evento nunca rodam na thread síncrona do handler IPC/WebView2), conferem o
//! `IpcFlowState` antes do despacho, recusam qualquer payload (`validate_no_payload`)
//! e respondem `IpcResponse` pt-BR. Os resultados `{ ok, error? }` de start/stop
//! seguem o contrato do Electron (busy/falha viram `ok: false` no `data`, não
//! erro de validação).

#![allow(dead_code)]

use super::stress::{
    StressManager, StressProgress, StressStartResult, StressStopResult, MSG_TASK_ABORTED,
};
use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::ValidationError;
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation<T>(command: &str, result: Result<T, ValidationError>) -> Result<T, IpcError> {
    result.map_err(|error| {
        let mapped: IpcError = error.into();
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
        Err(_) => {
            logger::warn(command, MSG_TASK_ABORTED);
            IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ))
        }
    }
}

fn manager_of(app: &AppHandle) -> Arc<StressManager> {
    let state = app.state::<Arc<StressManager>>();
    Arc::clone(state.inner())
}

// ── Validação (pura) ──────────────────────────────────────────────────────

/// Os comandos de estresse não aceitam argumentos: só ausência/`null`.
pub fn validate_stress_payload(payload: Option<&Value>) -> Result<(), ValidationError> {
    validate_no_payload(payload)
}

// ── Comandos Tauri registrados em main.rs ─────────────────────────────────

/// Inicia a carga contínua em N processos filhos (núcleos lógicos, teto 32).
#[tauri::command]
pub async fn benchmark_stress_start(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<StressStartResult> {
    let command = "benchmark:stress-start";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_stress_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let manager = manager_of(&app);
    blocking(command, move || Ok(manager.start(None))).await
}

/// Para o estresse e mata todos os filhos (nunca deixa processo órfão).
#[tauri::command]
pub async fn benchmark_stress_stop(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<StressStopResult> {
    let command = "benchmark:stress-stop";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_stress_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let manager = manager_of(&app);
    blocking(command, move || Ok(manager.stop())).await
}

/// Sinal de vida do renderer para o watchdog (a interface chama a cada 2 s).
#[tauri::command]
pub async fn benchmark_stress_ack(app: AppHandle, payload: Option<Value>) -> IpcResponse<()> {
    let command = "benchmark:stress-ack";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_stress_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let manager = manager_of(&app);
    blocking(command, move || {
        manager.ack();
        Ok(())
    })
    .await
}

/// Progresso agregado atual (sem sessão: zerado com `checksumOk: true`).
#[tauri::command]
pub async fn benchmark_stress_progress(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<StressProgress> {
    let command = "benchmark:stress-progress";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_stress_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let manager = manager_of(&app);
    blocking(command, move || Ok(manager.progress())).await
}

// Testes co-localizados (payload, contrato de resposta e constantes).
#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
