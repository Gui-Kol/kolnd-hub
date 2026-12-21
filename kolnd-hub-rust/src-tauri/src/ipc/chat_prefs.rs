//! Comandos IPC de preferências e de não lidas do Chat (Task 19).
//!
//! Os nomes usam `_` porque o Tauri não aceita `:` no nome
//! (`chat:get-preferences` vira `chat_prefs_get`). O renderer nunca envia URL
//! nem caminho: o backend é o dono do `lastPath` (captura na navegação do guest
//! e persiste na sessão local fora do `ConfigStore`) e do contador de não lidas
//! (calculado a partir do título do site, sem nunca expor o título).
//!
//! Comandos:
//! - `chat_prefs_get()` — `{ lastPath }` já normalizado (só pathname, ≤ 300);
//! - `chat_unread_get()` — snapshot `{ golive, whatsapp }` de `{ count, hasUnread }`.
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use crate::chat::prefs::{ChatPrefsPayload, ChatPrefsState};
use crate::chat::unread::{ChatUnreadSnapshot, ChatUnreadState};
use crate::ipc::{run_normal_command, IpcFlowState, IpcResponse};
use tauri::{AppHandle, Manager};

/// Último caminho da sala do Go Live (só o pathname já normalizado; nunca
/// query/hash nem hosts de login/OAuth/convite).
#[tauri::command]
pub fn chat_prefs_get(app: AppHandle) -> IpcResponse<ChatPrefsPayload> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let last_path = app
            .try_state::<ChatPrefsState>()
            .map(|prefs| prefs.last_path())
            .unwrap_or_default();
        IpcResponse::ok(ChatPrefsPayload { last_path })
    })
}

/// Snapshot das não lidas das duas partições (só sessão; nunca o título do
/// site). Serve para a UI montar o estado inicial sem esperar um evento.
#[tauri::command]
pub fn chat_unread_get(app: AppHandle) -> IpcResponse<ChatUnreadSnapshot> {
    let flow = app.state::<IpcFlowState>();
    run_normal_command(&flow, || {
        let snapshot = app
            .try_state::<ChatUnreadState>()
            .map(|state| state.snapshot())
            .unwrap_or_default();
        IpcResponse::ok(snapshot)
    })
}

// Testes co-localizados (formato dos payloads e bloqueio por fluxo destrutivo).
#[cfg(test)]
#[path = "chat_prefs.test.rs"]
mod tests;
