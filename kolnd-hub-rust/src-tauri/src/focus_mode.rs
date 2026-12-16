//! Modo foco do Kolnd Hub (Task 14).
//!
//! Espelha `kolnd-hub/src/main/focusMode.ts`: fonte única do estado
//! `{ ativo, sairNoFimDoJogo }` persistido na chave `modoFoco` do
//! `config.json` (normalizada pelo schema da Task 03). O estado é publicado
//! por IPC no evento `focus:changed` e o gate de notificações nativas do Hub
//! consulta `should_suppress_hub_notification()` antes de qualquer aviso.
//!
//! Persistir falhou? O estado continua valendo na sessão e o erro só é
//! registrado no log local — o modo foco nunca derruba a janela.
//!
//! Nenhuma telemetria: tudo fica no disco local do usuário.

#![allow(dead_code)]

use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::FocusModeConfig;
use serde_json::Value;
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter};

/// Nome do evento IPC publicado quando o estado do modo foco muda.
pub const FOCUS_CHANGED_EVENT: &str = "focus:changed";

/// Estado compartilhado do modo foco (ativo + auto-saída no fim do jogo).
#[derive(Debug)]
pub struct FocusModeState {
    config: Mutex<FocusModeConfig>,
}

impl FocusModeState {
    pub fn new(initial: FocusModeConfig) -> Self {
        Self {
            config: Mutex::new(initial),
        }
    }

    fn lock(&self) -> MutexGuard<'_, FocusModeConfig> {
        self.config
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Estado atual (`{ ativo, sairNoFimDoJogo }`).
    pub fn status(&self) -> FocusModeConfig {
        self.lock().clone()
    }

    pub fn is_active(&self) -> bool {
        self.lock().ativo
    }

    /// Gate único antes de qualquer notificação nativa do Hub.
    pub fn should_suppress_hub_notification(&self) -> bool {
        self.is_active()
    }

    fn set(&self, next: FocusModeConfig) {
        *self.lock() = next;
    }
}

/// `true` quando notificações nativas devem ser suprimidas (modo foco ativo).
pub fn should_suppress_hub_notification(active: bool) -> bool {
    active
}

/// Publica o estado no evento IPC `focus:changed` (falha só loga).
pub fn broadcast_focus_mode(app: &AppHandle, config: &FocusModeConfig) {
    if let Err(err) = app.emit(FOCUS_CHANGED_EVENT, config) {
        logger::warn(
            "focusMode",
            &format!("falha ao publicar o estado do modo foco: {err}"),
        );
    }
}

/// Núcleo testável: aplica o novo estado, persiste (best-effort) e publica.
pub fn apply_active_with<P, B>(
    state: &FocusModeState,
    active: bool,
    persist: P,
    publish: B,
) -> FocusModeConfig
where
    P: FnOnce(&FocusModeConfig) -> Result<(), String>,
    B: FnOnce(&FocusModeConfig),
{
    let mut next = state.status();
    next.ativo = active;
    state.set(next.clone());
    if let Err(message) = persist(&next) {
        logger::warn(
            "focusMode",
            &format!("falha ao salvar modo foco: {message}"),
        );
    }
    publish(&next);
    state.status()
}

/// Núcleo testável da auto-saída no fim do jogo.
pub fn apply_auto_exit_with<P, B>(
    state: &FocusModeState,
    exit_on_game_end: bool,
    persist: P,
    publish: B,
) -> FocusModeConfig
where
    P: FnOnce(&FocusModeConfig) -> Result<(), String>,
    B: FnOnce(&FocusModeConfig),
{
    let mut next = state.status();
    next.sair_no_fim_do_jogo = exit_on_game_end;
    state.set(next.clone());
    if let Err(message) = persist(&next) {
        logger::warn(
            "focusMode",
            &format!("falha ao salvar auto-saída do foco: {message}"),
        );
    }
    publish(&next);
    state.status()
}

fn persist_focus_config(store: &ConfigStore, config: &FocusModeConfig) -> Result<(), String> {
    let value: Value = serde_json::to_value(config)
        .map_err(|_| "não foi possível serializar o modo foco".to_owned())?;
    store
        .set_key(ConfigKey::ModoFoco, &value)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

/// Aplica e persiste `ativo` na store, publica `focus:changed` e devolve o estado.
pub fn apply_active(
    state: &FocusModeState,
    store: &ConfigStore,
    app: &AppHandle,
    active: bool,
) -> FocusModeConfig {
    apply_active_with(
        state,
        active,
        |config| persist_focus_config(store, config),
        |config| broadcast_focus_mode(app, config),
    )
}

/// Aplica e persiste `sairNoFimDoJogo`, publica `focus:changed` e devolve o estado.
pub fn apply_auto_exit(
    state: &FocusModeState,
    store: &ConfigStore,
    app: &AppHandle,
    exit_on_game_end: bool,
) -> FocusModeConfig {
    apply_auto_exit_with(
        state,
        exit_on_game_end,
        |config| persist_focus_config(store, config),
        |config| broadcast_focus_mode(app, config),
    )
}

/// Alterna o modo foco (callback do atalho global).
pub fn toggle(state: &FocusModeState, store: &ConfigStore, app: &AppHandle) -> FocusModeConfig {
    apply_active(state, store, app, !state.is_active())
}

// Testes co-localizados (estado, persistência na store e gate de notificações).
#[cfg(test)]
#[path = "focus_mode.test.rs"]
mod tests;
