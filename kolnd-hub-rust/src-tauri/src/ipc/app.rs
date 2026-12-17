//! Comandos IPC de lançamento/parada/estado de apps gerenciados pelo Hub
//! (Task IA — paridade com `app:launch`, `app:stop` e `app:status` do Electron).
//!
//! Por ora o único app gerenciado é o **Absolem** (a aba IA só pode iniciar o
//! aplicativo embutido). Todo argumento vindo do renderer é validado com as
//! regras da Task 04 antes de qualquer efeito; o caminho do executável é
//! sempre resolvido pelo backend a partir dos recursos/instalação do Hub —
//! `command`/`cwd` recebidos são validados na forma, mas nunca executados.
//!
//! Os comandos rodam em `spawn_blocking` (`run_app_task`) fora da thread do
//! handler IPC, como os comandos do Chat: spawn/espera/kill e emissão de
//! eventos nunca bloqueiam o event loop do WebView2. O `IpcFlowState` é
//! conferido antes do despacho (desinstalação destrutiva trava tudo).

#![allow(dead_code)]

use crate::absolem::{
    resolve_absolem_exe_with_dev, AbsolemError, AbsolemManager, AbsolemState, AbsolemStateSink,
    ABSOLEM_APP_ID, EVENT_APP_STATUS,
};
use crate::ipc::validation::{
    validate_launch_args, LaunchArgs, ValidationError, ValidationFailure, ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

/// Publica o estado do Absolem na janela principal via evento Tauri.
struct TauriStateSink {
    app: AppHandle,
}

impl AbsolemStateSink for TauriStateSink {
    fn publish(&self, state: &AbsolemState) {
        if let Err(err) =
            self.app
                .emit_to(crate::window::MAIN_WINDOW_LABEL, EVENT_APP_STATUS, state)
        {
            logger::debug(
                "app",
                &format!("falha ao emitir evento {EVENT_APP_STATUS}: {err}"),
            );
        }
    }
}

fn tauri_sink(app: &AppHandle) -> Arc<TauriStateSink> {
    Arc::new(TauriStateSink { app: app.clone() })
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

/// Mensagem fixa da tarefa interrompida antes de terminar.
pub const TASK_ABORTED_MESSAGE: &str =
    "A operação do aplicativo foi interrompida antes de terminar. Tente novamente.";

/// Executa trabalho de lançamento/parada/status fora da thread do handler IPC.
pub(crate) async fn run_app_task<T, F>(task: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(_) => {
            logger::warn("app", "tarefa de app interrompida antes de terminar");
            Err(IpcError::new(
                IpcErrorCode::InvalidArgument,
                TASK_ABORTED_MESSAGE,
            ))
        }
    }
}

/// Confere o travamento de fluxo antes de qualquer despacho (Task 04).
pub fn check_app_flow(flow: &IpcFlowState, command: &str) -> Result<(), IpcError> {
    match flow.ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

/// Allowlist dos apps gerenciados por estas ações (somente Absolem).
pub const MANAGED_APP_IDS: [&str; 1] = [ABSOLEM_APP_ID];

/// Valida o id do app gerenciado (`absolem` é o único aceito hoje).
pub fn validate_managed_app_id(value: &Value) -> Result<&'static str, ValidationError> {
    let raw = Whitelist {
        field: "appId",
        allowed: &MANAGED_APP_IDS,
    }
    .validate(value)?;
    if raw.trim().eq_ignore_ascii_case(ABSOLEM_APP_ID) {
        Ok(ABSOLEM_APP_ID)
    } else {
        Err(ValidationError {
            field: "appId",
            failure: ValidationFailure::NotAllowed,
            message: "somente o Absolem é gerenciado por esta ação".to_owned(),
        })
    }
}

/// Valida o objeto estrito de `app_launch` (Task 04) e restringe ao Absolem.
/// O `command`/`cwd` validados não são usados para executar nada: o backend
/// resolve o executável seguro a partir dos recursos do Hub.
pub fn validate_absolem_launch(value: &Value) -> Result<LaunchArgs, ValidationError> {
    let mut parsed = validate_launch_args(value)?;
    if !parsed.app_id.trim().eq_ignore_ascii_case(ABSOLEM_APP_ID) {
        return Err(ValidationError {
            field: "appId",
            failure: ValidationFailure::NotAllowed,
            message: "somente o Absolem pode ser iniciado por esta ação".to_owned(),
        });
    }
    parsed.app_id = ABSOLEM_APP_ID.to_owned();
    Ok(parsed)
}

fn map_absolem_error(command: &str, error: &AbsolemError) -> IpcError {
    let code = match error {
        AbsolemError::AlreadyRunning | AbsolemError::Stopping => IpcErrorCode::Busy,
        _ => IpcErrorCode::InvalidArgument,
    };
    let mapped = IpcError::new(code, error.to_string());
    rejected(command, &mapped);
    mapped
}

/// Resolve o Absolem a partir de bases confiáveis (recursos/instalação do Hub
/// e, em build de desenvolvimento, o staging do repositório). Sempre dentro
/// do crate/instalação — nunca de um caminho informado pelo renderer.
pub fn resolve_absolem_exe(app: &AppHandle) -> Result<PathBuf, AbsolemError> {
    let resource_dir = app.path().resource_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let dev_resources = if cfg!(debug_assertions) {
        Some(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("resources"),
        )
    } else {
        None
    };
    resolve_absolem_exe_with_dev(
        resource_dir.as_deref(),
        exe_dir.as_deref(),
        dev_resources.as_deref(),
    )
}

/// Inicia o Absolem embutido (idempotente/recusado se já em execução).
#[tauri::command]
pub async fn app_launch(app: AppHandle, args: Value) -> IpcResponse<AbsolemState> {
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), "app:launch") {
        return IpcResponse::fail(error);
    }
    if let Err(error) = validate_absolem_launch(&args) {
        let mapped: IpcError = error.into();
        rejected("app:launch", &mapped);
        return IpcResponse::fail(mapped);
    }
    let app_task = app.clone();
    match run_app_task(move || {
        let exe = resolve_absolem_exe(&app_task)
            .map_err(|error| map_absolem_error("app:launch", &error))?;
        let manager = app_task.state::<AbsolemManager>();
        let sink = tauri_sink(&app_task);
        manager
            .launch(&exe, &sink)
            .map_err(|error| map_absolem_error("app:launch", &error))
    })
    .await
    {
        Ok(state) => IpcResponse::ok(state),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Encerra o Absolem rastreado pelo Hub.
#[tauri::command]
pub async fn app_stop(app: AppHandle, app_id: Value) -> IpcResponse<AbsolemState> {
    let command = "app:stop";
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = validate_managed_app_id(&app_id) {
        let mapped: IpcError = error.into();
        rejected(command, &mapped);
        return IpcResponse::fail(mapped);
    }
    let app_task = app.clone();
    match run_app_task(move || {
        let manager = app_task.state::<AbsolemManager>();
        let sink = tauri_sink(&app_task);
        manager
            .stop(&sink)
            .map_err(|error| map_absolem_error(command, &error))
    })
    .await
    {
        Ok(state) => IpcResponse::ok(state),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Estado atual do Absolem (para sincronizar a UI ao abrir a aba IA).
#[tauri::command]
pub async fn app_status(app: AppHandle, app_id: Value) -> IpcResponse<AbsolemState> {
    let command = "app:status";
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = validate_managed_app_id(&app_id) {
        let mapped: IpcError = error.into();
        rejected(command, &mapped);
        return IpcResponse::fail(mapped);
    }
    let app_task = app.clone();
    match run_app_task(move || {
        let manager = app_task.state::<AbsolemManager>();
        let sink = tauri_sink(&app_task);
        Ok(manager.status(&sink))
    })
    .await
    {
        Ok(state) => IpcResponse::ok(state),
        Err(error) => IpcResponse::fail(error),
    }
}

#[cfg(test)]
#[path = "app.test.rs"]
mod tests;
