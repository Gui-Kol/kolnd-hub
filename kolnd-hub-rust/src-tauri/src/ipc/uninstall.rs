//! Comandos IPC de desinstalação (Task 16).
//!
//! Nomes Tauri equivalentes aos canais do Electron (o Tauri não aceita `:`):
//! - `uninstall_kloud_status` ↔ `uninstall:kloud-status` (somente leitura);
//! - `uninstall_kloud_games` ↔ `uninstall:kloud-games` (evento
//!   `uninstall:progress`/`uninstall:log`/`uninstall:complete`);
//! - `uninstall_hub_status` ↔ `uninstall:hub-status` (somente leitura);
//! - `uninstall_hub` ↔ `uninstall:hub` (Kloud → backup → spawn → wipe);
//! - `uninstall_backup_data` ↔ `uninstall:backup-data` (cópia opcional antes
//!   do wipe, com pasta escolhida pelo usuário ou Documentos);
//! - `uninstall_open_logs` ↔ `uninstall:open-logs` (abre a pasta de logs).
//!
//! Toda ação destrutiva exige confirmação digitada (`KLOUD_GAMES` /
//! `Kolnd Hub`, case-insensitive), trava a UI/bandeja/X/`app:shutdown` via
//! `IpcFlowState` durante todo o fluxo e publica `config:flow` +
//! `uninstall:state`. Nada é apagado se o desinstalador/MSI não for
//! encontrado. Nenhuma telemetria: log e backup ficam no disco do usuário.

#![allow(dead_code)]

use crate::ipc::validation::{validate_strict_object, ValidationError, ValidationFailure};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use crate::store::ConfigStore;
use crate::uninstall::backup::{
    backup_kolnd_hub_data, backup_stamp, default_documents_dir, BackupResult,
};
use crate::uninstall::detection::{
    detect_kloud_games, find_hub_uninstaller, HubUninstallStatus, KloudGamesDetection,
};
use crate::uninstall::hub::{
    run_hub_uninstall_steps, validate_hub_uninstall_args, HubUninstallOutcome,
};
use crate::uninstall::kloud::run_kloud_uninstall;
use crate::uninstall::{
    default_appdata_dir, hub_logs_dir_in, validate_confirmation_phrase, ProgressSink,
    UninstallProgress, UninstallReport, KLOUD_CONFIRMATION_PHRASE,
};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Atraso antes de encerrar o Hub após o spawn confirmado do desinstalador:
/// dá tempo de o renderer receber `uninstall:complete` e a resposta do IPC.
const UNINSTALL_QUIT_DELAY_MS: u64 = 400;
const BACKUP_KEYS: [&str; 1] = ["targetDir"];
const BACKUP_PATH_MAX_LENGTH: usize = 1024;

// ── Helpers puros (testados em `ipc/uninstall.test.rs`) ──────────────────

/// Valida a confirmação digitada do Kloud Games (`KLOUD_GAMES`,
/// case-insensitive).
pub fn validate_kloud_confirmation(value: &Value) -> Result<(), IpcError> {
    validate_confirmation_phrase(value, "confirmation", KLOUD_CONFIRMATION_PHRASE)
        .map_err(IpcError::from)
}

/// `true` para caminho absoluto Windows (`X:\...`, `X:/...` ou `\\servidor\...`).
pub fn is_absolute_windows_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    drive || path.starts_with("\\\\")
}

/// Valida o payload de `uninstall:backup-data`:
/// `null` ou `{ targetDir?: string | null }` (objeto estrito). Caminho
/// escolhido pelo usuário precisa ser absoluto, ≤ 1024 bytes e sem
/// caracteres de controle.
pub fn validate_backup_payload(payload: &Value) -> Result<Option<PathBuf>, IpcError> {
    if payload.is_null() {
        return Ok(None);
    }
    let map =
        validate_strict_object(payload, "backup", &BACKUP_KEYS, &[]).map_err(IpcError::from)?;
    let Some(raw) = map.get("targetDir") else {
        return Ok(None);
    };
    if raw.is_null() {
        return Ok(None);
    }
    let Some(raw_text) = raw.as_str() else {
        return Err(ValidationError::invalid_type("targetDir").into());
    };
    let text = raw_text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.len() > BACKUP_PATH_MAX_LENGTH {
        return Err(ValidationError::too_long("targetDir", BACKUP_PATH_MAX_LENGTH).into());
    }
    if text.chars().any(char::is_control) {
        return Err(ValidationError::invalid_format("targetDir").into());
    }
    if !is_absolute_windows_path(text) {
        return Err(ValidationError {
            field: "targetDir",
            failure: ValidationFailure::InvalidFormat,
            message: "informe um caminho absoluto".to_owned(),
        }
        .into());
    }
    Ok(Some(PathBuf::from(text)))
}

fn internal_error(message: &'static str) -> IpcError {
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

/// Publica o travamento/liberação do fluxo destrutivo nos dois eventos que a
/// UI escuta (`config:flow` e `uninstall:state`).
pub fn broadcast_lock(app: &AppHandle, locked: bool) {
    crate::ipc::config::broadcast_flow_status(app, locked);
    if let Err(err) = app.emit("uninstall:state", crate::ipc::config::FlowStatus { locked }) {
        logger::warn(
            "uninstall",
            &format!("falha ao publicar uninstall:state: {err}"),
        );
    }
}

/// Sink de eventos Tauri do fluxo de desinstalação.
struct TauriSink {
    app: AppHandle,
}

impl ProgressSink for TauriSink {
    fn progress(&mut self, event: UninstallProgress) {
        if let Err(err) = self.app.emit("uninstall:progress", event) {
            logger::warn(
                "uninstall",
                &format!("falha ao emitir uninstall:progress: {err}"),
            );
        }
    }

    fn log(&mut self, line: &str) {
        if let Err(err) = self.app.emit("uninstall:log", line.to_owned()) {
            logger::warn(
                "uninstall",
                &format!("falha ao emitir uninstall:log: {err}"),
            );
        }
    }
}

/// Encerra os jogos monitorados pelo Hub (equivalente ao `killAll` do
/// Electron) com registro de tempo de jogo. Best-effort.
fn stop_running_apps(app: &AppHandle) -> Result<(), String> {
    let store = app.state::<ConfigStore>();
    let running = app.state::<crate::games::launch::RunningGames>();
    let games = running.list_running(&store);
    for game in games {
        if let Err(err) = running.stop(&store, &game.id) {
            logger::warn(
                "uninstall",
                &format!("falha ao encerrar jogo rastreado antes da desinstalação: {err}"),
            );
        }
    }
    Ok(())
}

/// Agenda o encerramento do Hub depois de o desinstalador ter sido iniciado:
/// destrói a janela e pede a saída explícita (`request_explicit_quit`).
fn schedule_uninstall_quit(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("kolnd-uninstall-quit".to_owned())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(UNINSTALL_QUIT_DELAY_MS));
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = handle.get_webview_window(crate::window::MAIN_WINDOW_LABEL) {
                    let _ = window.destroy();
                }
                if let Err(err) = crate::window::request_explicit_quit(&handle) {
                    logger::warn(
                        "uninstall",
                        &format!(
                            "não foi possível encerrar o Hub após iniciar o desinstalador: {}",
                            err.message
                        ),
                    );
                }
            });
        });
    if spawned.is_err() {
        logger::warn(
            "uninstall",
            "não foi possível agendar o encerramento do Hub após iniciar o desinstalador",
        );
    }
}

#[cfg(windows)]
fn open_folder(path: &Path) -> Result<(), ()> {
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
    let file = to_wide(&path.to_string_lossy());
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
fn open_folder(_path: &Path) -> Result<(), ()> {
    Err(())
}

// ── Comandos Tauri registrados em main.rs ────────────────────────────────

/// Status do Kloud Games (somente leitura; nunca apaga nem eleva).
#[tauri::command]
pub async fn uninstall_kloud_status(app: AppHandle) -> IpcResponse<KloudGamesDetection> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("uninstall:kloud-status", &error);
        return IpcResponse::fail(error);
    }
    match tauri::async_runtime::spawn_blocking(detect_kloud_games).await {
        Ok(detection) => IpcResponse::ok(detection),
        Err(_) => IpcResponse::fail(internal_error(
            "Não foi possível consultar o status do Kloud Games.",
        )),
    }
}

/// Disponibilidade do desinstalador do Hub (somente leitura).
#[tauri::command]
pub async fn uninstall_hub_status(app: AppHandle) -> IpcResponse<HubUninstallStatus> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("uninstall:hub-status", &error);
        return IpcResponse::fail(error);
    }
    let packaged = crate::updates::is_packaged_build();
    match tauri::async_runtime::spawn_blocking(move || find_hub_uninstaller(packaged)).await {
        Ok(detection) => IpcResponse::ok(HubUninstallStatus::from_detection(&detection, packaged)),
        Err(_) => IpcResponse::fail(internal_error(
            "Não foi possível consultar o desinstalador do Kolnd Hub.",
        )),
    }
}

/// Desinstala o Kloud Games (MSI elevado + limpeza + laudo). Exige a frase
/// digitada `KLOUD_GAMES`; durante o fluxo a UI/saída ficam inertes.
#[tauri::command]
pub async fn uninstall_kloud_games(
    app: AppHandle,
    confirmation: Value,
) -> IpcResponse<UninstallReport> {
    if let Err(error) = validate_kloud_confirmation(&confirmation) {
        rejected("uninstall:kloud-games", &error);
        return IpcResponse::fail(error);
    }
    let handle = app.clone();
    let joined =
        tauri::async_runtime::spawn_blocking(move || -> Result<UninstallReport, IpcError> {
            let flow = handle.state::<IpcFlowState>();
            let guard = match flow.try_begin_destructive() {
                Ok(guard) => guard,
                Err(error) => return Err(error),
            };
            broadcast_lock(&handle, true);
            logger::info("uninstall", "iniciando desinstalação do Kloud Games");
            let mut sink = TauriSink {
                app: handle.clone(),
            };
            let report = run_kloud_uninstall(&mut sink);
            if let Err(err) = handle.emit("uninstall:complete", &report) {
                logger::warn(
                    "uninstall",
                    &format!("falha ao emitir uninstall:complete: {err}"),
                );
            }
            if report.success {
                logger::info("uninstall", "desinstalação do Kloud Games concluída");
            } else {
                logger::warn(
                    "uninstall",
                    &format!(
                        "desinstalação do Kloud Games sem sucesso (etapa: {})",
                        report.stage.as_deref().unwrap_or("desconhecida")
                    ),
                );
            }
            drop(guard);
            broadcast_lock(&handle, false);
            Ok(report)
        })
        .await;
    match joined {
        Ok(Ok(report)) => IpcResponse::ok(report),
        Ok(Err(error)) => {
            rejected("uninstall:kloud-games", &error);
            IpcResponse::fail(error)
        }
        Err(_) => IpcResponse::fail(internal_error(
            "Não foi possível desinstalar o Kloud Games agora. Tente novamente.",
        )),
    }
}

/// Desinstala o Kolnd Hub: valida a frase `Kolnd Hub`, resolve o
/// desinstalador, roda o fluxo do Kloud Games, inicia o desinstalador
/// desanexado e faz o wipe opcional. Em sucesso com spawn confirmado o Hub
/// encerra em seguida.
#[tauri::command]
pub async fn uninstall_hub(app: AppHandle, args: Value) -> IpcResponse<HubUninstallOutcome> {
    let parsed = match validate_hub_uninstall_args(&args) {
        Ok(parsed) => parsed,
        Err(error) => {
            let mapped: IpcError = error.into();
            rejected("uninstall:hub", &mapped);
            return IpcResponse::fail(mapped);
        }
    };
    let handle = app.clone();
    let joined =
        tauri::async_runtime::spawn_blocking(move || -> Result<HubUninstallOutcome, IpcError> {
            let flow = handle.state::<IpcFlowState>();
            let guard = match flow.try_begin_destructive() {
                Ok(guard) => guard,
                Err(error) => return Err(error),
            };
            broadcast_lock(&handle, true);
            logger::info("uninstall", "iniciando desinstalação do Kolnd Hub");
            let mut sink = TauriSink {
                app: handle.clone(),
            };
            let app_for_stop = handle.clone();
            let mut stop_apps = move || stop_running_apps(&app_for_stop);
            let outcome = run_hub_uninstall_steps(&parsed, &mut sink, &mut stop_apps);
            if let Err(err) = handle.emit("uninstall:complete", &outcome) {
                logger::warn(
                    "uninstall",
                    &format!("falha ao emitir uninstall:complete: {err}"),
                );
            }
            if outcome.success && outcome.spawned {
                logger::info(
                    "uninstall",
                    "desinstalador do Kolnd Hub iniciado; encerrando o Hub em seguida",
                );
            } else if outcome.paused {
                logger::warn(
                    "uninstall",
                    "desinstalação do Kolnd Hub pausada na etapa do Kloud Games",
                );
            } else {
                logger::warn(
                    "uninstall",
                    &format!(
                        "desinstalação do Kolnd Hub sem sucesso (etapa: {})",
                        outcome.stage.as_deref().unwrap_or("desconhecida")
                    ),
                );
            }
            drop(guard);
            broadcast_lock(&handle, false);
            Ok(outcome)
        })
        .await;
    match joined {
        Ok(Ok(outcome)) => {
            if outcome.success && outcome.spawned {
                let _ = stop_running_apps(&app);
                schedule_uninstall_quit(app);
            }
            IpcResponse::ok(outcome)
        }
        Ok(Err(error)) => {
            rejected("uninstall:hub", &error);
            IpcResponse::fail(error)
        }
        Err(_) => IpcResponse::fail(internal_error(
            "Não foi possível desinstalar o Kolnd Hub agora. Tente novamente.",
        )),
    }
}

/// Backup opcional de `%APPDATA%\kolnd-hub` antes do wipe. `payload` é `null`
/// (Documentos) ou `{ targetDir?: string | null }`.
#[tauri::command]
pub async fn uninstall_backup_data(app: AppHandle, payload: Value) -> IpcResponse<BackupResult> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("uninstall:backup-data", &error);
        return IpcResponse::fail(error);
    }
    let target = match validate_backup_payload(&payload) {
        Ok(target) => target,
        Err(error) => {
            rejected("uninstall:backup-data", &error);
            return IpcResponse::fail(error);
        }
    };
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let Some(appdata) = default_appdata_dir() else {
            return BackupResult::failed(
                "APPDATA indisponível — não foi possível localizar a pasta de dados do Hub.",
            );
        };
        let stamp = backup_stamp(&crate::system::now_iso());
        let documents = default_documents_dir();
        let result =
            backup_kolnd_hub_data(&appdata, target.as_deref(), documents.as_deref(), &stamp);
        if result.success {
            logger::info("uninstall", "backup dos dados do Hub concluído");
        } else {
            logger::warn("uninstall", "backup dos dados do Hub não foi concluído");
        }
        result
    })
    .await;
    match joined {
        Ok(result) => IpcResponse::ok(result),
        Err(_) => IpcResponse::fail(internal_error(
            "Não foi possível fazer o backup dos dados do Hub.",
        )),
    }
}

/// Abre a pasta de logs do Hub (`%APPDATA%\kolnd-hub\logs`) no Explorador.
#[tauri::command]
pub fn uninstall_open_logs(app: AppHandle) -> IpcResponse<()> {
    if let Err(error) = app.state::<IpcFlowState>().ensure_unlocked() {
        rejected("uninstall:open-logs", &error);
        return IpcResponse::fail(error);
    }
    let Some(appdata) = default_appdata_dir() else {
        let error = internal_error("Não foi possível localizar a pasta de logs do Hub.");
        rejected("uninstall:open-logs", &error);
        return IpcResponse::fail(error);
    };
    let logs_dir = hub_logs_dir_in(&appdata);
    let _ = std::fs::create_dir_all(&logs_dir);
    match open_folder(&logs_dir) {
        Ok(()) => IpcResponse::done(),
        Err(()) => {
            let error = internal_error("Não foi possível abrir a pasta de logs do Hub.");
            rejected("uninstall:open-logs", &error);
            IpcResponse::fail(error)
        }
    }
}

#[cfg(test)]
#[path = "uninstall.test.rs"]
mod tests;
