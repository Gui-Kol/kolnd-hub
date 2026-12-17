//! Comandos IPC de erro/carga do Chat (Task 20).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`chat:load-error` vira `chat_load_error`). O renderer só informa a
//! partição (`persist:golive`/`persist:whatsapp`, allowlist fechada) — nunca
//! URL, pasta de sessão ou caminho. Todos respeitam o travamento de fluxo
//! destrutivo (`IpcFlowState::ensure_unlocked` via `run_normal_command`).
//!
//! Comandos:
//! - `chat_error_state_get(partition)` — snapshot `{ partition, state, retries, error? }`
//! - `chat_load_retry(partition)` — "Tentar novamente": recarrega o guest
//! - `chat_restart(partition)` — "Reiniciar Chat": recria o WebView na mesma partição
//! - `chat_open_in_browser(partition)` — abre a URL fixa (sem query) no navegador
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use crate::chat::load::{ChatLoadPhase, ChatLoadSnapshot, ChatLoadState};
use crate::chat::origin::ChatPartition;
use crate::chat::webview::{
    open_chat_in_browser, reload_chat_webview, restart_chat_webview, ChatWebviewError,
    ChatWebviewInfo, ChatWebviewState,
};
use crate::ipc::chat::validate_chat_partition;
use crate::ipc::{run_normal_command, IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde_json::Value;
use tauri::{AppHandle, Manager};

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn map_webview_error(err: &ChatWebviewError) -> IpcError {
    let message = match err {
        ChatWebviewError::WindowUnavailable => {
            "A janela principal não está disponível para exibir o Chat."
        }
        ChatWebviewError::DataDirUnavailable => {
            "Não foi possível localizar a pasta local de dados do Hub."
        }
        ChatWebviewError::DataDirCreateFailed => {
            "Não foi possível preparar a sessão isolada do Chat."
        }
        ChatWebviewError::CreateFailed(_) => "Não foi possível reiniciar o Chat.",
        ChatWebviewError::DispatchFailed(_) => "Não foi possível atualizar a área do Chat.",
        ChatWebviewError::NotCreated => "O Chat ainda não foi iniciado.",
        ChatWebviewError::NoBounds => "A área do Chat ainda não foi posicionada.",
    };
    IpcError::new(IpcErrorCode::InvalidArgument, message)
}

fn log_failure(command: &str, partition: ChatPartition, err: &ChatWebviewError) {
    logger::warn(
        "chat",
        &format!("{command} falhou ({}): {err}", partition.kind()),
    );
}

fn invalid_partition(command: &str, error: crate::ipc::validation::ValidationError) -> IpcError {
    let mapped: IpcError = error.into();
    rejected(command, &mapped);
    mapped
}

/// Snapshot do estado de carga/erro da partição (para a tela montar sem perder
/// um erro emitido antes de assinar os eventos).
#[tauri::command]
pub fn chat_error_state_get(app: AppHandle, partition: Value) -> IpcResponse<ChatLoadSnapshot> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let partition = match validate_chat_partition(&partition) {
            Ok(partition) => partition,
            Err(error) => {
                return IpcResponse::fail(invalid_partition("chat:error-state-get", error))
            }
        };
        let snapshot = match app.try_state::<ChatLoadState>() {
            Some(state) => state.snapshot(partition),
            None => ChatLoadSnapshot {
                partition: partition.id().to_owned(),
                state: ChatLoadPhase::Idle,
                retries: 0,
                error: None,
            },
        };
        IpcResponse::ok(snapshot)
    })
}

/// "Tentar novamente": recarrega o guest existente e reinicia o timeout de
/// 45 s/contador de recargas. A sessão persistente continua a mesma.
#[tauri::command]
pub fn chat_load_retry(app: AppHandle, partition: Value) -> IpcResponse<()> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let partition = match validate_chat_partition(&partition) {
            Ok(partition) => partition,
            Err(error) => return IpcResponse::fail(invalid_partition("chat:load-retry", error)),
        };
        match reload_chat_webview(&app, partition) {
            Ok(()) => IpcResponse::done(),
            Err(err) => {
                log_failure("chat:load-retry", partition, &err);
                IpcResponse::fail(map_webview_error(&err))
            }
        }
    })
}

/// "Reiniciar Chat": encerra o WebView da partição e cria outro na mesma
/// partição/sessão, preservando a geometria e a visibilidade anteriores.
#[tauri::command]
pub fn chat_restart(app: AppHandle, partition: Value) -> IpcResponse<ChatWebviewInfo> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let partition = match validate_chat_partition(&partition) {
            Ok(partition) => partition,
            Err(error) => return IpcResponse::fail(invalid_partition("chat:restart", error)),
        };
        let state = app.state::<ChatWebviewState>();
        match restart_chat_webview(&app, &state, partition) {
            Ok(info) => IpcResponse::ok(info),
            Err(err) => {
                log_failure("chat:restart", partition, &err);
                IpcResponse::fail(map_webview_error(&err))
            }
        }
    })
}

/// "Abrir no navegador": abre a URL fixa e sem query da partição no navegador
/// padrão do sistema. O renderer nunca informa a URL.
#[tauri::command]
pub fn chat_open_in_browser(app: AppHandle, partition: Value) -> IpcResponse<()> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let partition = match validate_chat_partition(&partition) {
            Ok(partition) => partition,
            Err(error) => {
                return IpcResponse::fail(invalid_partition("chat:open-in-browser", error))
            }
        };
        match open_chat_in_browser(partition) {
            Ok(()) => IpcResponse::done(),
            Err(()) => {
                let error = IpcError::new(
                    IpcErrorCode::InvalidArgument,
                    "Não foi possível abrir o Chat no navegador.",
                );
                rejected("chat:open-in-browser", &error);
                IpcResponse::fail(error)
            }
        }
    })
}

// Testes co-localizados (mapeamento de erros, snapshot e travamento de fluxo).
#[cfg(test)]
#[path = "chat_errors.test.rs"]
mod tests;
