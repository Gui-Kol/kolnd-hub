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
use crate::kolnd_ia::manager::error_message;
use crate::kolnd_ia::{KolndIaError, KolndIaManager, KolndIaSnapshot};
use crate::logger;
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager};

const START_ALLOWED_KEYS: [&str; 2] = ["cols", "rows"];
const RESIZE_ALLOWED_KEYS: [&str; 2] = ["cols", "rows"];
const RESIZE_REQUIRED_KEYS: [&str; 2] = ["cols", "rows"];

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

#[cfg(test)]
#[path = "kolnd_ia.test.rs"]
mod tests;
