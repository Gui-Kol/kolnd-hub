//! Limpeza de sessão do Chat (Task 22): SOMENTE a partição `persist:golive`.
//!
//! Equivale ao `chat:clear-session` do Electron: apaga cookies, cache,
//! localStorage/IndexedDB e demais dados da sessão do Go Live, zera o
//! `lastPath` persistido e o contador em memória do bloqueador. Nenhuma outra
//! partição/sessão do Hub (`persist:whatsapp`, dados do app, config) é tocada.
//! O renderer nunca informa caminho: o backend usa a pasta exclusiva da
//! partição derivada de `%LOCALAPPDATA%`.

#![allow(dead_code)]

use super::adblock::ChatAdBlockState;
use super::origin::ChatPartition;
use super::preferences::ChatPreferencesState;
use super::webview::{clear_chat_session, ChatWebviewError};
use crate::logger;
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

/// Partição limpa pelo canal `chat:clear-session` (só Go Live).
pub const CHAT_CLEAR_SESSION_PARTITION: ChatPartition = ChatPartition::GoLive;

/// Remove e recria uma pasta de dados de sessão vazia. Usada apenas no fluxo
/// da partição escolhida pelo chamador (nunca em pastas fora do Chat).
pub fn reset_partition_directory(data_dir: &Path) -> Result<(), ChatWebviewError> {
    if data_dir.exists() && fs::remove_dir_all(data_dir).is_err() {
        return Err(ChatWebviewError::DataDirCreateFailed);
    }
    if fs::create_dir_all(data_dir).is_err() {
        return Err(ChatWebviewError::DataDirCreateFailed);
    }
    Ok(())
}

/// Limpa a sessão da partição informada. Para o Go Live também zera o
/// `lastPath` persistido e o contador em memória do bloqueador de anúncios;
/// a sessão do WhatsApp nunca é afetada por um clear do Go Live.
pub fn clear_chat_session_for(
    app: &AppHandle,
    partition: ChatPartition,
) -> Result<(), ChatWebviewError> {
    clear_chat_session(app, partition)?;
    if partition == ChatPartition::GoLive {
        if let Some(prefs) = app.try_state::<ChatPreferencesState>() {
            prefs.clear_last_path();
        }
        if let Some(adblock) = app.try_state::<ChatAdBlockState>() {
            adblock.reset_stats();
        }
        logger::info("chat", "sessão e cache do Chat limpos (persist:golive)");
    }
    Ok(())
}

/// `chat:clear-session` sem argumento: limpa APENAS `persist:golive`.
pub fn clear_golive_session(app: &AppHandle) -> Result<(), ChatWebviewError> {
    clear_chat_session_for(app, CHAT_CLEAR_SESSION_PARTITION)
}

// Testes co-localizados (escopo da limpeza: Go Live sim, WhatsApp intacto).
#[cfg(test)]
#[path = "session.test.rs"]
mod tests;
