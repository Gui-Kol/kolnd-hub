//! Comandos IPC das atualizações do Hub (Task 15).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome do comando:
//! - `updates_check` ↔ `updates:check` (não recebe argumentos);
//! - `updates_install` ↔ `updates:install` (apenas o ID numérico da release —
//!   a URL do instalador é sempre reconsultada/validada no backend);
//! - `updates_cancel` ↔ `updates:cancel` (interrompe o download);
//! - `updates_open_release_page` ↔ abrir a página do release no navegador
//!   (allowlist do repositório oficial; usado quando não há hash publicado ou
//!   o build não é empacotado).
//!
//! O progresso chega ao renderer pelo evento `update:progress`
//! (`{ received, bytesTotal, percent }`). Consulta e download rodam em
//! `tauri::async_runtime::spawn_blocking` para não bloquear a thread da UI.

#![allow(dead_code)]

use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::updates::install::{default_update_dir, install_update_core, RealBackend};
use crate::updates::release::{validate_release_id, validate_release_page_url};
use crate::updates::{
    check_for_update, is_packaged_build, CancelUpdateResult, UpdateCheckResult,
    UpdateInstallResult, UpdateProgress, UpdateState,
};
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Mesmo atraso do Electron: dá tempo de o renderer receber a resposta do IPC
/// e o NSIS iniciar antes de o Hub fechar para liberar os arquivos.
const QUIT_DELAY_MS: u64 = 1500;

// ── Helpers puros (testados em ipc/updates.test.rs) ──────────────────────

/// Valida o `releaseId` recebido do renderer e mapeia para `IpcError`.
pub fn validate_install_release_id(value: &Value) -> Result<u64, IpcError> {
    validate_release_id(value).map_err(IpcError::from)
}

/// Valida a URL da página do release (https + repositório oficial).
pub fn validate_open_release_page(url: &Value) -> Result<String, IpcError> {
    validate_release_page_url(url).map_err(IpcError::from)
}

fn internal_error(message: &'static str) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Consulta a última release do GitHub e diz se há atualização (banner).
/// Falha de rede é silenciosa: volta `ok: false` dentro do resultado, sem
/// derrubar o app nem virar erro de IPC.
#[tauri::command]
pub async fn updates_check(app: AppHandle) -> IpcResponse<UpdateCheckResult> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        logger::warn(
            "ipc",
            &format!("updates:check bloqueado: {}", error.message),
        );
        return IpcResponse::fail(error);
    }
    let packaged = is_packaged_build();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        check_for_update(env!("CARGO_PKG_VERSION"), packaged)
    })
    .await;
    match joined {
        Ok(result) => IpcResponse::ok(result),
        Err(_) => IpcResponse::ok(UpdateCheckResult::network_failure(packaged)),
    }
}

/// Baixa, verifica (SHA-256 + Authenticode), revalida o hash e abre o
/// instalador da release informada. Quando o instalador abre, o Hub agenda o
/// próprio encerramento depois de `QUIT_DELAY_MS`.
#[tauri::command]
pub async fn updates_install(
    app: AppHandle,
    release_id: Value,
) -> IpcResponse<UpdateInstallResult> {
    let release_id = match validate_install_release_id(&release_id) {
        Ok(id) => id,
        Err(error) => {
            logger::warn(
                "ipc",
                &format!("updates:install rejeitado: {}", error.message),
            );
            return IpcResponse::fail(error);
        }
    };
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        logger::warn(
            "ipc",
            &format!("updates:install bloqueado: {}", error.message),
        );
        return IpcResponse::fail(error);
    }

    let packaged = is_packaged_build();
    let app_for_task = app.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let temp_dir = default_update_dir();
        let backend = RealBackend;
        let state = app_for_task.state::<UpdateState>();
        let app_for_progress = app_for_task.clone();
        let mut on_progress = move |progress: UpdateProgress| {
            let _ = app_for_progress.emit("update:progress", progress);
        };
        install_update_core(
            release_id,
            state.inner(),
            &temp_dir,
            packaged,
            &backend,
            &mut on_progress,
        )
    })
    .await;

    match joined {
        Ok(result) => {
            if result.ok {
                schedule_installer_quit(app);
            }
            IpcResponse::ok(result)
        }
        Err(_) => {
            logger::warn("ipc", "updates:install interrompido antes de terminar");
            IpcResponse::ok(UpdateInstallResult::error(
                "Não foi possível concluir a atualização agora. Tente novamente.",
            ))
        }
    }
}

/// Cancela o download em andamento (botão "Cancelar" do banner).
#[tauri::command]
pub fn updates_cancel(app: AppHandle) -> IpcResponse<CancelUpdateResult> {
    let result = app.state::<UpdateState>().cancel();
    if result.cancelled {
        logger::info("updates", "cancelamento do download solicitado");
    }
    IpcResponse::ok(result)
}

/// Abre a página do release no navegador padrão (somente repositório oficial,
/// via `ShellExecuteW`). Usado quando a release não publicou hash SHA-256 ou o
/// build não é empacotado.
#[tauri::command]
pub fn updates_open_release_page(url: Value) -> IpcResponse<()> {
    let url = match validate_open_release_page(&url) {
        Ok(url) => url,
        Err(error) => {
            logger::warn(
                "ipc",
                &format!("updates:open-release-page rejeitado: {}", error.message),
            );
            return IpcResponse::fail(error);
        }
    };
    match open_external_url(&url) {
        Ok(()) => IpcResponse::done(),
        Err(()) => {
            logger::warn(
                "updates",
                "não foi possível abrir a página do release no navegador",
            );
            IpcResponse::fail(internal_error(
                "Não foi possível abrir a página do release no navegador.",
            ))
        }
    }
}

fn schedule_installer_quit(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("kolnd-update-quit".to_owned())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(QUIT_DELAY_MS));
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Err(error) = crate::window::request_explicit_quit(&handle) {
                    logger::warn(
                        "updates",
                        &format!(
                            "não foi possível encerrar o Hub para instalar: {}",
                            error.message
                        ),
                    );
                }
            });
        });
    if spawned.is_err() {
        logger::warn(
            "updates",
            "não foi possível agendar o encerramento do Hub após abrir o instalador",
        );
    }
}

#[cfg(windows)]
fn open_external_url(url: &str) -> Result<(), ()> {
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

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let operation = to_wide("open");
    let file = to_wide(url);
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
fn open_external_url(_url: &str) -> Result<(), ()> {
    Err(())
}

// Testes co-localizados (validação dos argumentos e mapeamento de erro).
#[cfg(test)]
#[path = "updates.test.rs"]
mod tests;
