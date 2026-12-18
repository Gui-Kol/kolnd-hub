//! Comandos IPC do terminal OpenCode / Kolnd-IA (Tasks 23 e 24).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`kolnd-ia:start` vira `kolnd_ia_start`). Contrato consolidado na Task 24:
//! - `kolnd_ia_start(args?)` — inicia (ou devolve) a sessão; `args` opcional
//!   `{ cols?, rows? }` estrito;
//! - `kolnd_ia_write(data)` / `kolnd_ia_input(data)` — entrada no PTY
//!   (string não vazia ≤ 64 KiB UTF-8, nunca logada nem persistida);
//! - `kolnd_ia_resize(args)` — objeto estrito `{ cols, rows }` em faixa válida;
//! - `kolnd_ia_stop()` — encerra a sessão e a árvore do processo;
//! - `kolnd_ia_state_get()` — snapshot para replay (status, logs, saída recente).
//!
//! Eventos emitidos para a janela principal: `kolnd-ia:data` (saída do PTY em
//! tempo real), `kolnd-ia:status`, `kolnd-ia:exit` e `kolnd-ia:log`.
//!
//! Todo argumento é validado (Task 04) antes de usar: ausência, tipo errado,
//! tamanho acima do limite, campo extra ou faixa inválida viram
//! `IpcResponse { success: false, error: { code, message } }`, nunca pânico e
//! nunca ecoando o valor cru recebido. O histórico em disco (Task 24) é
//! alimentado pelo gerenciador com logs de sistema e saída do PTY; a entrada do
//! usuário nunca entra no histórico nem no logger global. Sem telemetria:
//! nenhum conteúdo do terminal sai da máquina.

#![allow(dead_code)]

use crate::ipc::validation::{validate_strict_object, ValidationError, ValidationFailure};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::kolnd_ia::bridge::{
    DEFAULT_COLS, DEFAULT_ROWS, INPUT_MAX_BYTES, MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS,
};
use crate::kolnd_ia::fullscreen::TerminalFullscreenStatus;
use crate::kolnd_ia::manager::error_message;
use crate::kolnd_ia::picker::{pick_folder, PickFolderError};
use crate::kolnd_ia::prefs::{
    CwdUpdateError, KolndIaCwdPayload, KolndIaPickCwdResult, KolndIaPrefsState,
    KolndIaStartupPayload, StartupUpdateError,
};
use crate::kolnd_ia::{KolndIaError, KolndIaManager, KolndIaSnapshot};
use crate::logger;
use serde_json::{Map, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

const START_ALLOWED_KEYS: [&str; 2] = ["cols", "rows"];
const RESIZE_ALLOWED_KEYS: [&str; 2] = ["cols", "rows"];
const RESIZE_REQUIRED_KEYS: [&str; 2] = ["cols", "rows"];
const FULLSCREEN_ALLOWED_KEYS: [&str; 1] = ["active"];
const FULLSCREEN_REQUIRED_KEYS: [&str; 1] = ["active"];
const STARTUP_ALLOWED_KEYS: [&str; 2] = ["api", "startup"];
const STARTUP_REQUIRED_KEYS: [&str; 2] = ["api", "startup"];

/// Título do diálogo nativo de escolha de pasta.
pub const CWD_PICK_TITLE: &str = "Escolher pasta de trabalho do OpenCode";
/// Mensagem fixa quando o seletor nativo falha (nunca inclui caminho).
pub const MSG_CWD_PICK_FAILED: &str = "Não foi possível abrir o seletor de pastas.";

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_validation_error(command: &str, error: ValidationError) -> IpcError {
    let mapped: IpcError = error.into();
    rejected(command, &mapped);
    mapped
}

fn map_session_error(command: &str, error: &KolndIaError) -> IpcError {
    let mapped = IpcError::new(IpcErrorCode::InvalidArgument, error_message(error));
    rejected(command, &mapped);
    mapped
}

fn parse_dimension(
    map: &Map<String, Value>,
    field: &'static str,
    min: u16,
    max: u16,
    required: bool,
    default: u16,
) -> Result<u16, ValidationError> {
    match map.get(field) {
        None | Some(Value::Null) => {
            if required {
                Err(ValidationError::invalid_type(field))
            } else {
                Ok(default)
            }
        }
        Some(Value::Number(number)) => {
            let Some(value) = number.as_u64() else {
                return Err(ValidationError::invalid_type(field));
            };
            if value < u64::from(min) || value > u64::from(max) {
                return Err(ValidationError {
                    field,
                    failure: ValidationFailure::InvalidFormat,
                    message: format!("fora da faixa permitida ({min} a {max})"),
                });
            }
            u16::try_from(value).map_err(|_| ValidationError::invalid_type(field))
        }
        Some(_) => Err(ValidationError::invalid_type(field)),
    }
}

/// Valida os argumentos opcionais de `kolnd_ia_start`: `null`/ausente usa as
/// dimensões padrão; objeto estrito aceita apenas `cols`/`rows` inteiros.
pub fn handle_start_args(value: Option<&Value>) -> Result<(u16, u16), ValidationError> {
    match value {
        None => Ok((DEFAULT_COLS, DEFAULT_ROWS)),
        Some(value) if value.is_null() => Ok((DEFAULT_COLS, DEFAULT_ROWS)),
        Some(other) => {
            let map = validate_strict_object(other, "args", &START_ALLOWED_KEYS, &[])?;
            let cols = parse_dimension(&map, "cols", MIN_COLS, MAX_COLS, false, DEFAULT_COLS)?;
            let rows = parse_dimension(&map, "rows", MIN_ROWS, MAX_ROWS, false, DEFAULT_ROWS)?;
            Ok((cols, rows))
        }
    }
}

/// Valida `kolnd_ia_resize`: objeto estrito com `cols` e `rows` obrigatórios.
pub fn handle_resize_args(value: &Value) -> Result<(u16, u16), ValidationError> {
    let map = validate_strict_object(value, "args", &RESIZE_ALLOWED_KEYS, &RESIZE_REQUIRED_KEYS)?;
    let cols = parse_dimension(&map, "cols", MIN_COLS, MAX_COLS, true, DEFAULT_COLS)?;
    let rows = parse_dimension(&map, "rows", MIN_ROWS, MAX_ROWS, true, DEFAULT_ROWS)?;
    Ok((cols, rows))
}

/// Valida a entrada de texto do terminal: string não vazia, ≤ 64 KiB UTF-8.
pub fn validate_write_input(value: &Value) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("data"))?;
    if raw.is_empty() {
        return Err(ValidationError::empty("data"));
    }
    if raw.len() > INPUT_MAX_BYTES {
        return Err(ValidationError::too_long("data", INPUT_MAX_BYTES));
    }
    Ok(raw.to_owned())
}

/// Mensagem fixa da tarefa interrompida antes de terminar.
pub const TASK_ABORTED_MESSAGE: &str =
    "A operação do terminal foi interrompida antes de terminar. Tente novamente.";

/// Valida `kolnd_ia_fullscreen_set`: objeto estrito `{ active: bool }`.
pub fn handle_fullscreen_args(value: &Value) -> Result<bool, ValidationError> {
    let map = validate_strict_object(
        value,
        "args",
        &FULLSCREEN_ALLOWED_KEYS,
        &FULLSCREEN_REQUIRED_KEYS,
    )?;
    match map.get("active") {
        Some(Value::Bool(active)) => Ok(*active),
        _ => Err(ValidationError::invalid_type("active")),
    }
}

fn map_cwd_update_error(command: &str, error: CwdUpdateError) -> IpcError {
    let mapped = IpcError::new(IpcErrorCode::InvalidArgument, error.user_message());
    // Nunca ecoa o caminho recebido; fica só a mensagem fixa do erro.
    rejected(command, &mapped);
    mapped
}

/// Estado atual da pasta de trabalho (pasta efetiva, padrão e aviso de fallback).
pub fn handle_cwd_get(prefs: &KolndIaPrefsState) -> KolndIaCwdPayload {
    prefs.payload()
}

/// Fluxo puro de `kolnd_ia_pick_cwd`: abre o seletor (injetável nos testes),
/// valida o caminho retornado e persiste via `prefs`. Cancelar não altera nada.
pub fn handle_pick_cwd_with<P>(
    prefs: &KolndIaPrefsState,
    pick: P,
) -> Result<KolndIaPickCwdResult, IpcError>
where
    P: FnOnce() -> Result<Option<PathBuf>, PickFolderError>,
{
    let command = "kolnd-ia:pick-cwd";
    match pick() {
        Ok(None) => Ok(KolndIaPickCwdResult {
            canceled: true,
            state: prefs.payload(),
        }),
        Ok(Some(path)) => {
            let state = prefs
                .set_cwd(Some(path.as_path()))
                .map_err(|error| map_cwd_update_error(command, error))?;
            Ok(KolndIaPickCwdResult {
                canceled: false,
                state,
            })
        }
        Err(_) => {
            let mapped = IpcError::new(IpcErrorCode::InvalidArgument, MSG_CWD_PICK_FAILED);
            rejected(command, &mapped);
            Err(mapped)
        }
    }
}

/// Fluxo puro de `kolnd_ia_cwd_reset`: volta para a pasta padrão do usuário.
pub fn handle_reset_cwd(prefs: &KolndIaPrefsState) -> Result<KolndIaCwdPayload, IpcError> {
    prefs
        .reset_cwd()
        .map_err(|error| map_cwd_update_error("kolnd-ia:cwd-reset", error))
}

/// Executa trabalho do terminal fora da thread do handler IPC.
///
/// Comandos síncronos do Tauri rodam na thread principal (handler do
/// WebView2): criar/derrubar o ConPTY, juntar threads e emitir eventos ali
/// pode travar o event loop e congelar todo o IPC. `spawn_blocking` mantém o
/// loop livre enquanto o gerenciador trabalha e emite os eventos.
pub(crate) async fn run_kolnd_ia_task<T, F>(task: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(_) => {
            logger::warn(
                "ipc",
                "tarefa do terminal Kolnd-IA interrompida antes de terminar",
            );
            Err(IpcError::new(
                IpcErrorCode::InvalidArgument,
                TASK_ABORTED_MESSAGE,
            ))
        }
    }
}

/// Confere o travamento de fluxo (desinstalação destrutiva) antes do despacho.
fn check_flow(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    let flow = app.state::<IpcFlowState>();
    match flow.ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

/// Inicia (ou devolve a sessão viva de) o terminal PowerShell com ConPTY.
#[tauri::command]
pub async fn kolnd_ia_start(app: AppHandle, args: Option<Value>) -> IpcResponse<KolndIaSnapshot> {
    let command = "kolnd-ia:start";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let (cols, rows) = match handle_start_args(args.as_ref()) {
        Ok(dimensions) => dimensions,
        Err(error) => return IpcResponse::fail(map_validation_error(command, error)),
    };
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let manager = app_task.state::<KolndIaManager>();
        manager
            .start(&app_task, cols, rows)
            .map_err(|error| map_session_error(command, &error))
    })
    .await
    {
        Ok(snapshot) => IpcResponse::ok(snapshot),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Envia entrada do renderer para o stdin do PTY.
#[tauri::command]
pub async fn kolnd_ia_write(app: AppHandle, data: Option<Value>) -> IpcResponse<()> {
    handle_write(app, data.unwrap_or(Value::Null), "kolnd-ia:write").await
}

/// Alias de `kolnd_ia_write` (nome `kolnd-ia:input` do contrato da Task 24).
#[tauri::command]
pub async fn kolnd_ia_input(app: AppHandle, data: Option<Value>) -> IpcResponse<()> {
    handle_write(app, data.unwrap_or(Value::Null), "kolnd-ia:input").await
}

async fn handle_write(app: AppHandle, data: Value, command: &'static str) -> IpcResponse<()> {
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let text = match validate_write_input(&data) {
        Ok(text) => text,
        Err(error) => return IpcResponse::fail(map_validation_error(command, error)),
    };
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let manager = app_task.state::<KolndIaManager>();
        manager
            .write(&text)
            .map_err(|error| map_session_error(command, &error))
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Redimensiona o terminal (linhas/colunas) em faixa plausível.
#[tauri::command]
pub async fn kolnd_ia_resize(app: AppHandle, args: Option<Value>) -> IpcResponse<()> {
    let command = "kolnd-ia:resize";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let args = args.unwrap_or(Value::Null);
    let (cols, rows) = match handle_resize_args(&args) {
        Ok(dimensions) => dimensions,
        Err(error) => return IpcResponse::fail(map_validation_error(command, error)),
    };
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let manager = app_task.state::<KolndIaManager>();
        manager
            .resize(cols, rows)
            .map_err(|error| map_session_error(command, &error))
    })
    .await
    {
        Ok(()) => IpcResponse::done(),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Encerra a sessão do terminal e a árvore do processo.
#[tauri::command]
pub async fn kolnd_ia_stop(app: AppHandle) -> IpcResponse<KolndIaSnapshot> {
    let command = "kolnd-ia:stop";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let manager = app_task.state::<KolndIaManager>();
        Ok(manager.stop(&app_task))
    })
    .await
    {
        Ok(snapshot) => IpcResponse::ok(snapshot),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Snapshot atual para replay/reconexão da sub-aba (logs e saída recente).
#[tauri::command]
pub async fn kolnd_ia_state_get(app: AppHandle) -> IpcResponse<KolndIaSnapshot> {
    let command = "kolnd-ia:state-get";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let manager = app_task.state::<KolndIaManager>();
        Ok(manager.snapshot())
    })
    .await
    {
        Ok(snapshot) => IpcResponse::ok(snapshot),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Pasta de trabalho atual do terminal (configurada ou padrão) para a UI.
#[tauri::command]
pub async fn kolnd_ia_cwd_get(app: AppHandle) -> IpcResponse<KolndIaCwdPayload> {
    let command = "kolnd-ia:cwd-get";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let prefs = app_task.state::<KolndIaPrefsState>();
        Ok(handle_cwd_get(&prefs))
    })
    .await
    {
        Ok(payload) => IpcResponse::ok(payload),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Abre o seletor nativo de pasta; se escolhida, valida e persiste para os
/// próximos inícios do PTY. `canceled: true` quando o usuário fecha o diálogo.
#[tauri::command]
pub async fn kolnd_ia_pick_cwd(app: AppHandle) -> IpcResponse<KolndIaPickCwdResult> {
    let command = "kolnd-ia:pick-cwd";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let prefs = app_task.state::<KolndIaPrefsState>();
        let owner = crate::window::main_window(&app_task)
            .and_then(|window| window.hwnd().ok().map(|hwnd| hwnd.0 as isize));
        handle_pick_cwd_with(&prefs, || pick_folder(CWD_PICK_TITLE, owner))
    })
    .await
    {
        Ok(result) => IpcResponse::ok(result),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Restaura a pasta de trabalho padrão do usuário (`%USERPROFILE%`).
#[tauri::command]
pub async fn kolnd_ia_cwd_reset(app: AppHandle) -> IpcResponse<KolndIaCwdPayload> {
    let command = "kolnd-ia:cwd-reset";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let prefs = app_task.state::<KolndIaPrefsState>();
        handle_reset_cwd(&prefs)
    })
    .await
    {
        Ok(payload) => IpcResponse::ok(payload),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Entra/sai da tela cheia real da janela principal junto com o overlay do
/// terminal; restaura posição/tamanho/maximizado ao sair (idempotente).
#[tauri::command]
pub async fn kolnd_ia_fullscreen_set(
    app: AppHandle,
    args: Option<Value>,
) -> IpcResponse<TerminalFullscreenStatus> {
    let command = "kolnd-ia:fullscreen-set";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let args = args.unwrap_or(Value::Null);
    let active = match handle_fullscreen_args(&args) {
        Ok(active) => active,
        Err(error) => return IpcResponse::fail(map_validation_error(command, error)),
    };
    let app_task = app.clone();
    match run_kolnd_ia_task(move || crate::kolnd_ia::fullscreen::set_active(&app_task, active))
        .await
    {
        Ok(status) => IpcResponse::ok(status),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Valida `kolnd_ia_set_startup`: objeto estrito `{ api, startup }` (strings).
/// A validação de conteúdo/persistência acontece em `handle_set_startup_with`.
pub fn handle_set_startup_with(
    prefs: &KolndIaPrefsState,
    value: &Value,
) -> Result<KolndIaStartupPayload, IpcError> {
    let command = "kolnd-ia:set-startup";
    let map = validate_strict_object(value, "args", &STARTUP_ALLOWED_KEYS, &STARTUP_REQUIRED_KEYS)
        .map_err(|error| map_validation_error(command, error))?;
    let api = match map.get("api") {
        Some(Value::String(text)) => text,
        _ => {
            return Err(map_validation_error(
                command,
                ValidationError::invalid_type("api"),
            ))
        }
    };
    let startup = match map.get("startup") {
        Some(Value::String(text)) => text,
        _ => {
            return Err(map_validation_error(
                command,
                ValidationError::invalid_type("startup"),
            ))
        }
    };
    prefs
        .set_startup(api, startup)
        .map_err(|error| match error {
            StartupUpdateError::Invalid(inner) => {
                let mapped = IpcError::new(IpcErrorCode::InvalidArgument, inner.user_message());
                rejected(command, &mapped);
                mapped
            }
            StartupUpdateError::Save => {
                let mapped = IpcError::new(IpcErrorCode::Busy, error.user_message());
                rejected(command, &mapped);
                mapped
            }
        })
}

#[tauri::command]
pub async fn kolnd_ia_startup_get(app: AppHandle) -> IpcResponse<KolndIaStartupPayload> {
    let command = "kolnd-ia:startup-get";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let prefs = app_task.state::<KolndIaPrefsState>();
        Ok(prefs.startup_payload())
    })
    .await
    {
        Ok(payload) => IpcResponse::ok(payload),
        Err(error) => IpcResponse::fail(error),
    }
}

/// Persiste API/modelo e código executado ao iniciar o OpenCode. O conteúdo
/// nunca é logado; o backend monta o ambiente do PTY a partir destes valores.
#[tauri::command]
pub async fn kolnd_ia_set_startup(
    app: AppHandle,
    args: Option<Value>,
) -> IpcResponse<KolndIaStartupPayload> {
    let command = "kolnd-ia:set-startup";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let args = args.unwrap_or(Value::Null);
    let app_task = app.clone();
    match run_kolnd_ia_task(move || {
        let prefs = app_task.state::<KolndIaPrefsState>();
        let payload = handle_set_startup_with(&prefs, &args)?;
        logger::info("kolnd-ia", "preferências de início do OpenCode atualizadas");
        Ok(payload)
    })
    .await
    {
        Ok(payload) => IpcResponse::ok(payload),
        Err(error) => IpcResponse::fail(error),
    }
}

#[cfg(test)]
#[path = "kolnd_ia.test.rs"]
mod tests;
