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
use crate::app_icon;
use crate::ipc::validation::{
    validate_launch_args, LaunchArgs, ValidationError, ValidationFailure, ValidatorRule, Whitelist,
    COMMAND_MAX_LENGTH, CWD_MAX_LENGTH,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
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
        // Alias com o canal do preload do Electron (`app:status-changed`).
        if let Err(err) = crate::events::emit_to_main(
            &self.app,
            crate::events::EVENT_APP_STATUS_CHANGED,
            crate::events::AppStatusChangedEvent {
                app_id: state.app_id.clone(),
                status: state.status,
            },
        ) {
            logger::debug(
                "app",
                &format!("falha ao emitir evento app:status-changed: {}", err.message),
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

/// Resultado de `app_preview_icon` (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPreviewIconResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl AppPreviewIconResult {
    pub fn ok(data_url: String) -> Self {
        Self {
            success: true,
            data_url: Some(data_url),
            error: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            success: false,
            data_url: None,
            error: Some(message.into()),
        }
    }
}

/// Mensagem fixa quando o executável não existe no disco.
pub const MSG_APP_EXE_NOT_FOUND: &str = "Executável não encontrado.";
/// Mensagem fixa quando o executável não tem ícone utilizável.
pub const MSG_APP_ICON_UNAVAILABLE: &str = "O executável não tem um ícone utilizável.";
/// Limite de leitura do arquivo de log persistente de um app (4 MB).
pub const APP_LOG_MAX_READ_BYTES: u64 = 4 * 1024 * 1024;

/// Resumo de status de um app gerenciado (formato de `app:all-status`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatusEntry {
    pub status: crate::absolem::AppStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
}

/// Converte o snapshot do Absolem no resumo do mapa de status.
pub fn status_entry_from_state(state: &AbsolemState) -> AppStatusEntry {
    AppStatusEntry {
        status: state.status,
        started_at: state.started_at.clone(),
    }
}

/// Mapa de todos os apps gerenciados (hoje somente o Absolem).
pub fn all_managed_statuses(state: &AbsolemState) -> BTreeMap<String, AppStatusEntry> {
    let mut map = BTreeMap::new();
    map.insert(state.app_id.clone(), status_entry_from_state(state));
    map
}

/// Argumentos validados de `app_preview_icon`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewIconArgs {
    pub command: String,
    pub cwd: String,
}

/// Valida `command` (≤ 4096) e `cwd` opcional (≤ 1024).
pub fn validate_preview_icon_args(
    command: &Value,
    cwd: Option<&Value>,
) -> Result<PreviewIconArgs, ValidationError> {
    let raw_command = command
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("command"))?;
    let trimmed_command = raw_command.trim();
    if trimmed_command.is_empty() {
        return Err(ValidationError::empty("command"));
    }
    if trimmed_command.len() > COMMAND_MAX_LENGTH {
        return Err(ValidationError::too_long("command", COMMAND_MAX_LENGTH));
    }
    let cwd = match cwd {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(raw)) => {
            if raw.len() > CWD_MAX_LENGTH {
                return Err(ValidationError::too_long("cwd", CWD_MAX_LENGTH));
            }
            raw.trim().to_owned()
        }
        Some(_) => return Err(ValidationError::invalid_type("cwd")),
    };
    Ok(PreviewIconArgs {
        command: raw_command.to_owned(),
        cwd,
    })
}

/// Nome saneado do arquivo de log por app (`<appId>.log`), sem permitir
/// traversal: caracteres fora de `[A-Za-z0-9._-]` viram `_` (mesmo Electron).
pub fn app_log_file_name(app_id: &str) -> String {
    let sanitized: String = app_id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    format!("{sanitized}.log")
}

fn read_tail_string(path: &Path, max_bytes: u64) -> std::io::Result<String> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(err) => return Err(err),
    };
    if !metadata.is_file() || metadata.len() == 0 {
        return Ok(String::new());
    }
    let mut file = fs::File::open(path)?;
    if metadata.len() > max_bytes {
        let offset = metadata.len() - max_bytes;
        file.seek(SeekFrom::Start(offset))?;
    }
    let mut bytes = Vec::with_capacity(metadata.len().min(max_bytes) as usize);
    file.read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Lê o log persistente do app em `logs_dir` (vazio quando o arquivo não
/// existe; lê apenas os últimos `max_bytes`).
pub fn read_app_log_from_dir(
    logs_dir: &Path,
    app_id: &str,
    max_bytes: u64,
) -> std::io::Result<String> {
    let path = logs_dir.join(app_log_file_name(app_id));
    read_tail_string(&path, max_bytes)
}

/// Pré-visualização do ícone embutido do executável do app (sem gravar nada).
#[tauri::command]
pub async fn app_preview_icon(
    app: AppHandle,
    command: Value,
    cwd: Option<Value>,
) -> IpcResponse<AppPreviewIconResult> {
    let command_name = "app:preview-icon";
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), command_name) {
        return IpcResponse::fail(error);
    }
    let args = match validate_preview_icon_args(&command, cwd.as_ref()) {
        Ok(args) => args,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected(command_name, &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    match run_app_task(move || {
        let base_dir = crate::path_utils::app_base_dir();
        let exe_path = match app_icon::resolve_preview_exe(&args.command, &args.cwd, &base_dir) {
            Ok(path) => path,
            Err(err) => {
                logger::warn("app", &format!("app:preview-icon comando inválido: {err}"));
                return Ok(AppPreviewIconResult::failed(err.to_string()));
            }
        };
        if !exe_path.is_file() {
            return Ok(AppPreviewIconResult::failed(MSG_APP_EXE_NOT_FOUND));
        }
        match app_icon::exe_icon_data_url(&exe_path) {
            Some(data_url) => Ok(AppPreviewIconResult::ok(data_url)),
            None => Ok(AppPreviewIconResult::failed(MSG_APP_ICON_UNAVAILABLE)),
        }
    })
    .await
    {
        Ok(result) => IpcResponse::ok(result),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Status de todos os apps gerenciados (mapa `appId → { status, startedAt? }`).
#[tauri::command]
pub async fn app_all_status(app: AppHandle) -> IpcResponse<BTreeMap<String, AppStatusEntry>> {
    let command = "app:all-status";
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_app_task(move || {
        let manager = app_task.state::<AbsolemManager>();
        let sink = tauri_sink(&app_task);
        let state = manager.status(&sink);
        Ok(all_managed_statuses(&state))
    })
    .await
    {
        Ok(map) => IpcResponse::ok(map),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Logs persistentes do app (`%APPDATA%\kolnd-hub\logs\<appId>.log`).
/// Devolve string vazia quando o arquivo ainda não existe.
#[tauri::command]
pub async fn app_logs(app: AppHandle, app_id: Value) -> IpcResponse<String> {
    let command = "app:logs";
    if let Err(error) = check_app_flow(&app.state::<IpcFlowState>(), command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = validate_managed_app_id(&app_id) {
        let mapped: IpcError = error.into();
        rejected(command, &mapped);
        return IpcResponse::fail(mapped);
    }
    match run_app_task(move || {
        let Some(appdata) = crate::uninstall::default_appdata_dir() else {
            return Ok(String::new());
        };
        let logs_dir = crate::uninstall::hub_logs_dir_in(&appdata);
        match read_app_log_from_dir(&logs_dir, ABSOLEM_APP_ID, APP_LOG_MAX_READ_BYTES) {
            Ok(text) => Ok(text),
            Err(err) => {
                logger::warn("app", &format!("falha ao ler log do app: {:?}", err.kind()));
                Ok(String::new())
            }
        }
    })
    .await
    {
        Ok(text) => IpcResponse::ok(text),
        Err(error) => IpcResponse::fail(error),
    }
}

#[cfg(test)]
#[path = "app.test.rs"]
mod tests;
