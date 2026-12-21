//! Comandos IPC da Primeira Execução (equivalentes aos canais do Electron).
//!
//! O Tauri não aceita `:` em nomes de comando, então os canais do Electron
//! viram comandos `first_run_*`:
//! - `first_run_check` ↔ `firstRun:check` (`first_run:check`) — `IpcResponse<bool>`
//!   com `true` quando o flag `%APPDATA%\kolnd-hub\first-run-complete.flag`
//!   ainda não existe;
//! - `first_run_mark_complete` ↔ `firstRun:markComplete` — grava o flag e o
//!   snapshot `completed` em `%APPDATA%\kolnd-hub\first-run\state.json`;
//! - `first_run_start` ↔ `firstRun:start` — inicia o fluxo em segundo plano
//!   (trava de reentrância em `FirstRunState`) e responde imediatamente;
//! - `first_run_cancel` ↔ `firstRun:cancel` — pede cancelamento cooperativo;
//! - `first_run_retry_kloud_games` ↔ `firstRun:retry-kloud-games` — reexecuta
//!   somente a etapa do Kloud Games (falha é não fatal; um fluxo por vez).
//!
//! Eventos emitidos para a janela principal (`window::main_window` + `emit_to`):
//! `first_run:progress`, `first_run:log` e `first_run:complete`.
//!
//! Regras (padrão Task 04): todo comando confere `IpcFlowState::ensure_unlocked`
//! antes do despacho, valida o payload (objeto estrito/booleano estrito/
//! sem payload) sem ecoar valores crus, responde sempre `IpcResponse` pt-BR e
//! roda o trabalho fora da thread do handler (`tauri::async_runtime::spawn_blocking`).
//! Nenhuma telemetria: tudo fica no disco local do usuário.

#![allow(dead_code)]

use crate::first_run::{
    default_flag_path, default_state_path, emit_log_event, is_first_run,
    mark_first_run_complete_persisting, report_start_failure, retry_kloud_games_with,
    run_first_run_flow_with, CancelFlag, FirstRunError, FirstRunFlowParams, FirstRunState,
    RunningGuard, SystemBackend, TauriObserver, KLOUD_GAMES_BUSY_MESSAGE, MISSING_APPDATA_MESSAGE,
};
use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// Chave aceita no payload opcional de `first_run_start`.
pub const START_PAYLOAD_KEYS: [&str; 1] = ["allowPythonInstall"];
/// Mensagem fixa quando a tarefa de primeira execução é interrompida.
pub const TASK_ABORTED_MESSAGE: &str =
    "A operação de primeira execução foi interrompida antes de terminar. Tente novamente.";
/// Mensagem fixa de fluxo já em andamento.
pub const FLOW_BUSY_MESSAGE: &str = "A primeira execução já está em andamento.";

/// Payload já validado de `first_run_start`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FirstRunStartArgs {
    pub allow_python_install: bool,
}

// ── Helpers puros (testados em `first_run/ipc.test.rs`) ──────────────────

/// `first_run_start`: ausência/`null`/`{}` usa os padrões; objeto estrito aceita
/// apenas `allowPythonInstall` booleano estrito. Sem aprovação explícita nenhum
/// processo de instalação é executado.
pub fn validate_start_payload(
    payload: Option<&Value>,
) -> Result<FirstRunStartArgs, ValidationError> {
    match payload {
        None | Some(Value::Null) => Ok(FirstRunStartArgs::default()),
        Some(value @ Value::Object(_)) => {
            let map = validate_strict_object(value, "payload", &START_PAYLOAD_KEYS, &[])?;
            let allow_python_install = match map.get("allowPythonInstall") {
                None => false,
                Some(raw) => validate_bool(raw, "allowPythonInstall")?,
            };
            Ok(FirstRunStartArgs {
                allow_python_install,
            })
        }
        Some(_) => Err(ValidationError::invalid_type("payload")),
    }
}

/// Mapeia o erro de `mark_first_run_complete` para `IpcError` pt-BR com
/// mensagem fixa (nunca expõe caminho do usuário).
pub fn map_mark_complete_error(err: &FirstRunError) -> IpcError {
    let message = match err {
        FirstRunError::AppDataUnavailable => "Não foi possível localizar a pasta de dados do Hub.",
        FirstRunError::Io(_) => "Não foi possível marcar a primeira execução como concluída.",
    };
    IpcError::new(IpcErrorCode::InvalidArgument, message)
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

fn task_aborted_error(command: &str) -> IpcError {
    logger::warn(
        "first-run",
        &format!("{command}: tarefa interrompida antes de terminar"),
    );
    IpcError::new(IpcErrorCode::InvalidArgument, TASK_ABORTED_MESSAGE)
}

/// Roda trabalho bloqueante fora da thread do handler IPC (o executor async
/// continua livre para atender os demais comandos).
pub(crate) async fn run_first_run_blocking<T, F>(
    command: &'static str,
    task: F,
) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(_) => Err(task_aborted_error(command)),
    }
}

// ── Tarefas em segundo plano do fluxo ────────────────────────────────────

fn run_start_task(app: AppHandle, allow_python_install: bool, cancel: CancelFlag) {
    let _guard = RunningGuard::new(app.clone());
    let Some(flag_path) = default_flag_path() else {
        report_start_failure(&app, MISSING_APPDATA_MESSAGE);
        return;
    };
    let observer = TauriObserver::new(app.clone());
    let mut backend = SystemBackend::new();
    let params = FirstRunFlowParams {
        flag_path,
        allow_python_install,
        cancel,
        state_path: default_state_path(),
    };
    let _ = run_first_run_flow_with(&mut backend, &observer, &params);
}

fn run_retry_kloud_games_task(app: AppHandle) {
    let state = app.state::<FirstRunState>();
    if !state.try_begin() {
        emit_log_event(&app, KLOUD_GAMES_BUSY_MESSAGE);
        return;
    }
    let _guard = RunningGuard::new(app.clone());
    let observer: TauriObserver = TauriObserver::new(app.clone());
    let mut backend = SystemBackend::new();
    let state_path = default_state_path();
    retry_kloud_games_with(&mut backend, &observer, state_path.as_deref());
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// `first_run_check` ↔ `firstRun:check`: `true` se o flag de conclusão ainda
/// não existe (primeira execução).
#[tauri::command]
pub async fn first_run_check(app: AppHandle, payload: Option<Value>) -> IpcResponse<bool> {
    let command = "first-run:check";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    match run_first_run_blocking(command, || Ok(is_first_run())).await {
        Ok(is_first) => IpcResponse::ok(is_first),
        Err(error) => IpcResponse::fail(error),
    }
}

/// `first_run_mark_complete` ↔ `firstRun:markComplete`: grava o flag (escrita
/// direta, única exceção ao store) e persiste o snapshot `completed`.
#[tauri::command]
pub async fn first_run_mark_complete(app: AppHandle, payload: Option<Value>) -> IpcResponse<()> {
    let command = "first-run:mark-complete";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    match run_first_run_blocking(command, || {
        mark_first_run_complete_persisting().map_err(|err| map_mark_complete_error(&err))
    })
    .await
    {
        Ok(()) => {
            logger::info("first-run", "Primeira execução marcada como concluída");
            IpcResponse::done()
        }
        Err(error) => {
            rejected(command, &error);
            IpcResponse::fail(error)
        }
    }
}

/// `first_run_start` ↔ `firstRun:start`: inicia o fluxo completo em segundo
/// plano e responde na hora; progresso/log/complete vão por evento.
#[tauri::command]
pub async fn first_run_start(app: AppHandle, payload: Option<Value>) -> IpcResponse<()> {
    let command = "first-run:start";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    let args = match map_validation(command, validate_start_payload(payload.as_ref())) {
        Ok(args) => args,
        Err(error) => return IpcResponse::fail(error),
    };
    let cancel = {
        let state = app.state::<FirstRunState>();
        if !state.try_begin() {
            let error = IpcError::busy(FLOW_BUSY_MESSAGE);
            rejected(command, &error);
            return IpcResponse::fail(error);
        }
        state.cancel_flag()
    };
    logger::info("first-run", "Fluxo de primeira execução iniciado");
    let app_task = app.clone();
    // A tarefa roda em `spawn_blocking` e é desanexada de propósito: o
    // `firstRun:start` do Electron responde imediatamente e o renderer espera
    // os eventos `first_run:progress`/`log`/`complete`.
    let _spawned = tauri::async_runtime::spawn_blocking(move || {
        run_start_task(app_task, args.allow_python_install, cancel);
    });
    IpcResponse::done()
}

/// `first_run_cancel` ↔ `firstRun:cancel`: pede cancelamento cooperativo do
/// fluxo em andamento (o desfecho chega em `first_run:complete`).
#[tauri::command]
pub async fn first_run_cancel(app: AppHandle, payload: Option<Value>) -> IpcResponse<()> {
    let command = "first-run:cancel";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_first_run_blocking(command, move || {
        let state = app_task.state::<FirstRunState>();
        if state.request_cancel() {
            logger::info("first-run", "Cancelamento da primeira execução solicitado");
        }
        Ok(())
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => {
            rejected(command, &error);
            IpcResponse::fail(error)
        }
    }
}

/// `first_run_retry_kloud_games` ↔ `firstRun:retry-kloud-games`: tenta o
/// Kloud Games novamente sem reexecutar as outras etapas. Se outro fluxo
/// estiver em andamento, apenas loga a mensagem de espera (como no Electron) e
/// retorna sucesso.
#[tauri::command]
pub async fn first_run_retry_kloud_games(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<()> {
    let command = "first-run:retry-kloud-games";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    let _spawned = tauri::async_runtime::spawn_blocking(move || {
        run_retry_kloud_games_task(app_task);
    });
    IpcResponse::done()
}

// Testes co-localizados (validação Task 04, execução fora da thread e contrato).
#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
