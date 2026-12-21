//! Comando IPC `diagnostic_export` (equivalente ao `diagnostic:export` do
//! Electron; o Tauri não aceita `:` no nome).
//!
//! Sem argumentos. Monta o relatório sanitizado (versões, contagens do store e
//! últimas linhas dos logs — nunca comandos/cwd/URLs/nomes de jogos), copia
//! para a área de transferência via Win32 (`CF_UNICODETEXT`) e devolve
//! `{ success, error? }`. O conteúdo nunca é logado; nenhum arquivo é enviado
//! para fora da máquina. O trabalho roda em `spawn_blocking` e o
//! `IpcFlowState` é conferido antes do despacho.

#![allow(dead_code)]

use super::build_diagnostic_report;
use crate::ipc::system::validate_no_payload;
use crate::ipc::validation::ValidationError;
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store::ConfigStore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

/// Mensagem fixa de falha ao copiar para a área de transferência.
pub const MSG_CLIPBOARD_FAILED: &str =
    "Não foi possível copiar o diagnóstico para a área de transferência.";
/// Mensagem fixa quando a tarefa é interrompida.
pub const MSG_TASK_ABORTED: &str =
    "A exportação do diagnóstico foi interrompida antes de terminar. Tente novamente.";

/// Resposta de `diagnostic:export` (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagnosticExportResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl DiagnosticExportResult {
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

fn flow_check(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    let result = app.state::<IpcFlowState>().ensure_unlocked();
    if let Err(error) = &result {
        rejected(command, error);
    }
    result
}

/// Lógica pura de exportação com injeção do construtor do relatório e do
/// copiador (testável sem janela/clipboard reais).
pub fn export_diagnostic_with<Build, Copy>(build: Build, copy: Copy) -> DiagnosticExportResult
where
    Build: FnOnce() -> String,
    Copy: FnOnce(&str) -> Result<(), ()>,
{
    let report = build();
    match copy(&report) {
        Ok(()) => {
            logger::info(
                "diagnostic",
                "Diagnóstico copiado para a área de transferência",
            );
            DiagnosticExportResult::ok()
        }
        Err(()) => {
            logger::error(
                "diagnostic",
                "Falha ao copiar diagnóstico para a área de transferência",
            );
            DiagnosticExportResult::failed(MSG_CLIPBOARD_FAILED)
        }
    }
}

/// Comando `diagnostic:export` (nome Tauri `diagnostic_export`).
#[tauri::command]
pub async fn diagnostic_export(
    app: AppHandle,
    payload: Option<Value>,
) -> IpcResponse<DiagnosticExportResult> {
    let command = "diagnostic:export";
    if let Err(error) = flow_check(&app, command) {
        return IpcResponse::fail(error);
    }
    if let Err(error) = map_validation(command, validate_no_payload(payload.as_ref())) {
        return IpcResponse::fail(error);
    }
    let config = app.state::<ConfigStore>().snapshot();
    let result = match tauri::async_runtime::spawn_blocking(move || {
        export_diagnostic_with(|| build_diagnostic_report(&config), clipboard_write_text)
    })
    .await
    {
        Ok(result) => result,
        Err(_) => {
            logger::warn(
                "diagnostic",
                "tarefa de exportação do diagnóstico interrompida",
            );
            return IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ));
        }
    };
    IpcResponse::ok(result)
}

/// UTF-16 terminado em NUL para `CF_UNICODETEXT`.
pub fn clipboard_utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Escreve texto em `CF_UNICODETEXT` (tenta reabrir o clipboard por até
/// ~200 ms). Nunca loga o conteúdo.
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
#[path = "ipc.test.rs"]
mod tests;
