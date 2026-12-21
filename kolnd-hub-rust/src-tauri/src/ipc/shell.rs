//! Comandos IPC de shell/área de transferência (equivalentes aos canais do
//! Electron: `shell:openExternal`, `shell:openPath`, `clipboard:write` e
//! abertura da pasta de logs `app:open-logs-folder`).
//!
//! Tudo recebe `Value` e passa pela validação da Task 04 antes de qualquer
//! efeito: URL externa só com esquema `https`/`http`/`mailto`, caminho de até
//! 1024 caracteres sem controle, texto de clipboard até 8 KB. Nunca ecoa o
//! valor cru em erro/log (links e textos copiados podem carregar tokens).
//!
//! No Windows as ações usam FFI direta (sem crates novas):
//! - abertura de URL/pasta via `ShellExecuteW`;
//! - clipboard via `OpenClipboard`/`SetClipboardData(CF_UNICODETEXT)`.
//!
//! Comandos que bloqueiam (shell/clipboard) rodam em `spawn_blocking` fora da
//! thread do handler IPC/WebView2.

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_clipboard_text, validate_external_url, ValidationError, ValidationFailure,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::path_utils;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// Limite do caminho em `shell:openPath` (mesmo do Electron).
pub const SHELL_PATH_MAX_LENGTH: usize = 1024;
/// Mensagem fixa de falha ao abrir link externo.
pub const MSG_OPEN_EXTERNAL_FAILED: &str = "Não foi possível abrir o link no navegador padrão.";
/// Mensagem fixa de falha ao abrir caminho no Explorador.
pub const MSG_OPEN_PATH_FAILED: &str = "Não foi possível abrir o caminho no Explorador.";
/// Mensagem fixa de falha ao abrir a pasta de logs.
pub const MSG_OPEN_LOGS_FAILED: &str = "Não foi possível abrir a pasta de logs do Hub.";
/// Mensagem fixa quando a tarefa em segundo plano é interrompida.
pub const MSG_TASK_ABORTED: &str =
    "A operação foi interrompida antes de terminar. Tente novamente.";

/// Resultado de `clipboard_write` (mesmo contrato `{ ok }` do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClipboardWriteResult {
    pub ok: bool,
}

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

fn check_flow(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    match app.state::<IpcFlowState>().ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

fn internal_error(message: &'static str) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

/// Valida o caminho de `shell:openPath`: string, até 1024 caracteres, não vazia
/// (após `trim`) e sem caracteres de controle/NUL.
pub fn validate_shell_path(value: &Value) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("path"))?;
    if raw.len() > SHELL_PATH_MAX_LENGTH {
        return Err(ValidationError::too_long("path", SHELL_PATH_MAX_LENGTH));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ValidationError::empty("path"));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(ValidationError {
            field: "path",
            failure: ValidationFailure::InvalidFormat,
            message: "o caminho contém caracteres inválidos".to_owned(),
        });
    }
    Ok(trimmed.to_owned())
}

/// Valida e resolve o caminho do `shell:openPath` (expande `%VAR%`/`~` e
/// resolve relativos contra a base do app, como `resolvePath` do Electron).
pub fn resolve_shell_path(base_dir: &std::path::Path, raw: &str) -> std::path::PathBuf {
    path_utils::resolve_path(base_dir, raw)
}

/// UTF-16 terminado em NUL para `CF_UNICODETEXT` (inclui o terminador).
pub fn clipboard_utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Abre uma URL externa validada no navegador padrão.
#[tauri::command]
pub async fn shell_open_external(app: AppHandle, url: Value) -> IpcResponse<()> {
    let command = "shell:openExternal";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let url = match map_validation(command, validate_external_url(&url)) {
        Ok(url) => url,
        Err(error) => return IpcResponse::fail(error),
    };
    match tauri::async_runtime::spawn_blocking(move || open_with_shell(&url)).await {
        Ok(Ok(())) => {
            logger::info("shell", "link externo aberto no navegador padrão");
            IpcResponse::done()
        }
        Ok(Err(())) => {
            logger::warn("shell", "falha ao abrir link externo (ShellExecute)");
            IpcResponse::fail(internal_error(MSG_OPEN_EXTERNAL_FAILED))
        }
        Err(_) => {
            logger::warn("shell", "tarefa de abertura de link externo interrompida");
            IpcResponse::fail(internal_error(MSG_TASK_ABORTED))
        }
    }
}

/// Abre um caminho local (arquivo/pasta) no Explorer/aplicativo padrão.
#[tauri::command]
pub async fn shell_open_path(app: AppHandle, path: Value) -> IpcResponse<()> {
    let command = "shell:openPath";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let raw = match map_validation(command, validate_shell_path(&path)) {
        Ok(raw) => raw,
        Err(error) => return IpcResponse::fail(error),
    };
    match tauri::async_runtime::spawn_blocking(move || {
        let resolved = resolve_shell_path(&path_utils::app_base_dir(), &raw);
        if !resolved.exists() {
            return Err(());
        }
        open_with_shell(&resolved.to_string_lossy())
    })
    .await
    {
        Ok(Ok(())) => {
            logger::info("shell", "caminho aberto no Explorer/aplicativo padrão");
            IpcResponse::done()
        }
        Ok(Err(())) => {
            logger::warn(
                "shell",
                "falha ao abrir caminho (inexistente ou ShellExecute)",
            );
            IpcResponse::fail(internal_error(MSG_OPEN_PATH_FAILED))
        }
        Err(_) => {
            logger::warn("shell", "tarefa de abertura de caminho interrompida");
            IpcResponse::fail(internal_error(MSG_TASK_ABORTED))
        }
    }
}

/// Copia texto para a área de transferência. O conteúdo nunca é logado; só o
/// tamanho em bytes. Falha do SO devolve `{ ok: false }` (como no Electron).
#[tauri::command]
pub async fn clipboard_write(app: AppHandle, text: Value) -> IpcResponse<ClipboardWriteResult> {
    let command = "clipboard:write";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    let text = match map_validation(command, validate_clipboard_text(&text)) {
        Ok(text) => text,
        Err(error) => return IpcResponse::fail(error),
    };
    let length = text.len();
    match tauri::async_runtime::spawn_blocking(move || clipboard_write_text(&text)).await {
        Ok(Ok(())) => {
            logger::info(
                "shell",
                &format!("texto copiado para a área de transferência ({length} bytes)"),
            );
            IpcResponse::ok(ClipboardWriteResult { ok: true })
        }
        Ok(Err(())) => {
            logger::warn(
                "shell",
                "falha ao copiar texto para a área de transferência",
            );
            IpcResponse::ok(ClipboardWriteResult { ok: false })
        }
        Err(_) => {
            logger::warn(
                "shell",
                "tarefa de cópia para a área de transferência interrompida",
            );
            IpcResponse::fail(internal_error(MSG_TASK_ABORTED))
        }
    }
}

/// Abre `%APPDATA%\kolnd-hub\logs` no Explorador (cria a pasta se faltar).
#[tauri::command]
pub async fn shell_open_logs_folder(app: AppHandle) -> IpcResponse<()> {
    let command = "shell:openLogsFolder";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    match tauri::async_runtime::spawn_blocking(|| -> Result<(), ()> {
        let appdata = crate::uninstall::default_appdata_dir().ok_or(())?;
        let logs_dir = crate::uninstall::hub_logs_dir_in(&appdata);
        std::fs::create_dir_all(&logs_dir).map_err(|_| ())?;
        open_with_shell(&logs_dir.to_string_lossy())
    })
    .await
    {
        Ok(Ok(())) => {
            logger::info("shell", "pasta de logs aberta no Explorador");
            IpcResponse::done()
        }
        Ok(Err(())) => {
            logger::warn("shell", "falha ao abrir pasta de logs do Hub");
            IpcResponse::fail(internal_error(MSG_OPEN_LOGS_FAILED))
        }
        Err(_) => {
            logger::warn("shell", "tarefa de abertura da pasta de logs interrompida");
            IpcResponse::fail(internal_error(MSG_TASK_ABORTED))
        }
    }
}

/// Abre um alvo (URL/caminho/pasta) com o verb `open` do ShellExecuteW.
#[cfg(windows)]
fn open_with_shell(target: &str) -> Result<(), ()> {
    use std::ffi::c_void;
    use std::ptr;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> *mut c_void;
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let operation = wide("open");
    let file = wide(target);
    // SAFETY: strings terminam em NUL e permanecem vivas durante a chamada;
    // parâmetros/diretório nulos são permitidos pela API.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err(())
    }
}

#[cfg(not(windows))]
fn open_with_shell(_target: &str) -> Result<(), ()> {
    Err(())
}

/// Escreve texto em `CF_UNICODETEXT` (tenta reabrir o clipboard por até ~200 ms).
#[cfg(windows)]
fn clipboard_write_text(text: &str) -> Result<(), ()> {
    use std::ffi::c_void;
    use std::ptr;
    use std::time::Duration;

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;
    const OPEN_ATTEMPTS: u32 = 20;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
    }

    let units = clipboard_utf16(text);
    let bytes = units.len().checked_mul(2).ok_or(())?;

    let mut opened = false;
    for _ in 0..OPEN_ATTEMPTS {
        // SAFETY: dono nulo abre o clipboard da thread atual.
        if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
            opened = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    if !opened {
        return Err(());
    }

    let result = (|| -> Result<(), ()> {
        // SAFETY: clipboard já aberto nesta thread; limpa o dono anterior.
        if unsafe { EmptyClipboard() } == 0 {
            return Err(());
        }
        // SAFETY: alocação de memória móvel global com tamanho conhecido.
        let mem = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes) };
        if mem.is_null() {
            return Err(());
        }
        // SAFETY: handle recém-alocado ainda não pertence ao clipboard.
        let locked = unsafe { GlobalLock(mem) };
        if locked.is_null() {
            // SAFETY: libera a alocação que não foi repassada ao clipboard.
            unsafe {
                GlobalFree(mem);
            }
            return Err(());
        }
        // SAFETY: `locked` tem `bytes` bytes e `units` tem exatamente `bytes`.
        unsafe {
            ptr::copy_nonoverlapping(units.as_ptr().cast::<u8>(), locked.cast::<u8>(), bytes);
            GlobalUnlock(mem);
        }
        // SAFETY: em sucesso o clipboard assume a propriedade de `mem`; em
        // falha `mem` continua nosso e é liberado.
        let stored = unsafe { SetClipboardData(CF_UNICODETEXT, mem) };
        if stored.is_null() {
            unsafe {
                GlobalFree(mem);
            }
            return Err(());
        }
        Ok(())
    })();

    // SAFETY: par do OpenClipboard bem-sucedido.
    unsafe {
        CloseClipboard();
    }
    result
}

#[cfg(not(windows))]
fn clipboard_write_text(_text: &str) -> Result<(), ()> {
    Err(())
}

#[cfg(test)]
#[path = "shell.test.rs"]
mod tests;
