//! Estado de execução de uma atualização (reentrância + cancelamento).
//!
//! Espelha o `installing`/`cancelRequested` do `appUpdates.ts`: só um fluxo de
//! instalação por vez; o cancelamento é cooperativo (uma flag atômica que o
//! download confere a cada bloco) e o `InstallSession` limpa tudo no Drop,
//! inclusive em caminho de erro.

#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, Ordering};

/// Resposta de `updates:cancel` (`{ ok, cancelled }`, como no preload do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelUpdateResult {
    pub ok: bool,
    pub cancelled: bool,
}

#[derive(Debug, Default)]
pub struct UpdateState {
    installing: AtomicBool,
    cancel_requested: AtomicBool,
}

impl UpdateState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_installing(&self) -> bool {
        self.installing.load(Ordering::Acquire)
    }

    pub fn is_cancel_requested(&self) -> bool {
        self.cancel_requested.load(Ordering::Acquire)
    }

    /// Tenta iniciar uma instalação; devolve `None` se já houver outra em curso.
    pub fn try_begin_install(&self) -> Option<InstallSession<'_>> {
        if self
            .installing
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        self.cancel_requested.store(false, Ordering::Release);
        Some(InstallSession { state: self })
    }

    /// Cancela o download em andamento (botão "Cancelar" do banner).
    pub fn cancel(&self) -> CancelUpdateResult {
        if !self.installing.load(Ordering::Acquire) {
            return CancelUpdateResult {
                ok: false,
                cancelled: false,
            };
        }
        self.cancel_requested.store(true, Ordering::Release);
        CancelUpdateResult {
            ok: true,
            cancelled: true,
        }
    }
}

/// Guarda RAII da instalação em andamento; libera `installing` ao sair de escopo.
#[derive(Debug)]
pub struct InstallSession<'a> {
    state: &'a UpdateState,
}

impl InstallSession<'_> {
    /// Flag atômica consultada pelo download para interromper cedo.
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.state.cancel_requested
    }

    pub fn is_cancel_requested(&self) -> bool {
        self.state.cancel_requested.load(Ordering::Acquire)
    }
}

impl Drop for InstallSession<'_> {
    fn drop(&mut self) {
        self.state.cancel_requested.store(false, Ordering::Release);
        self.state.installing.store(false, Ordering::Release);
    }
}

#[cfg(test)]
#[path = "state.test.rs"]
mod tests;
