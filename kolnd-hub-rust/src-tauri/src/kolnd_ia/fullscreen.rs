//! Tela cheia do terminal OpenCode/Kolnd-IA: estado e restauração exata da
//! janela principal.
//!
//! O frontend tem um overlay de tela cheia próprio (cobrindo titlebar/topbar e
//! deixando o shell inerte) e, em paralelo, pede ao backend para colocar a
//! janela principal em tela cheia real via `kolnd_ia_fullscreen_set`.
//!
//! Regras:
//! - antes de mexer na janela guardamos um snapshot (posição externa, tamanho
//!   interno, maximizada e tela cheia) e ao sair a janela é restaurada
//!   exatamente ao estado anterior;
//! - falha ao entrar restaura o snapshot e não deixa estado ativo;
//! - operações idempotentes: ativar ativo / desativar inativo não chamam a
//!   janela de novo;
//! - comandos são `async` + `spawn_blocking` (`ipc/kolnd_ia.rs`); nunca rodam
//!   na thread do handler IPC.

use crate::ipc::{IpcError, IpcErrorCode};
use crate::logger;
use crate::window::main_window;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Window};

/// Escopo do logger para eventos da tela cheia do terminal.
const FULLSCREEN_SCOPE: &str = "kolnd-ia";

pub const ERR_WINDOW_UNAVAILABLE: &str = "Janela principal indisponível.";
pub const ERR_ENTER_FAILED: &str = "Não foi possível colocar a janela em tela cheia.";
pub const ERR_EXIT_FAILED: &str = "Não foi possível restaurar a janela ao sair da tela cheia.";

/// Estado exposto pelo comando de tela cheia.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFullscreenStatus {
    pub active: bool,
}

/// Erros de domínio com mensagem fixa em pt-BR (nunca ecoam detalhes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FullscreenError {
    WindowUnavailable,
    EnterFailed,
    ExitFailed,
}

impl FullscreenError {
    pub fn user_message(self) -> &'static str {
        match self {
            Self::WindowUnavailable => ERR_WINDOW_UNAVAILABLE,
            Self::EnterFailed => ERR_ENTER_FAILED,
            Self::ExitFailed => ERR_EXIT_FAILED,
        }
    }

    pub fn into_ipc_error(self) -> IpcError {
        IpcError::new(IpcErrorCode::InvalidArgument, self.user_message())
    }
}

/// Snapshot da janela antes de entrar em tela cheia (posição externa e tamanho
/// interno em pixels físicos: no Tauri o `set_size` ajusta o tamanho interno,
/// então guardamos `inner_size` para a janela voltar exatamente ao tamanho
/// original — a moldura invisível de resize soma alguns pixels no retângulo
/// externo).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowSnapshot {
    pub position_x: i32,
    pub position_y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
    pub fullscreen: bool,
}

/// Plano de restauração (puro): maximizada volta maximizada; senão, posição e
/// tamanho originais; tela cheia anterior é reaplicada por último.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RestorePlan {
    pub leave_fullscreen: bool,
    pub maximize: bool,
    pub position: Option<(i32, i32)>,
    pub size: Option<(u32, u32)>,
    pub restore_fullscreen: bool,
}

pub fn plan_restore(snapshot: &WindowSnapshot) -> RestorePlan {
    RestorePlan {
        leave_fullscreen: true,
        maximize: snapshot.maximized,
        position: if snapshot.maximized {
            None
        } else {
            Some((snapshot.position_x, snapshot.position_y))
        },
        size: if snapshot.maximized {
            None
        } else {
            Some((snapshot.width, snapshot.height))
        },
        restore_fullscreen: snapshot.fullscreen,
    }
}

/// Operações de janela necessárias à tela cheia do terminal (injetáveis nos
/// testes com um fake que registra chamadas).
pub trait FullscreenWindowOps {
    fn snapshot(&self) -> Result<WindowSnapshot, String>;
    fn enter_fullscreen(&self) -> Result<(), String>;
    fn restore_window(&self, snapshot: &WindowSnapshot) -> Result<(), String>;
}

/// Estado interno protegido por Mutex em `TerminalFullscreenState`.
#[derive(Debug, Default)]
pub struct TerminalFullscreenRuntime {
    active: bool,
    owned_window: bool,
    snapshot: Option<WindowSnapshot>,
}

impl TerminalFullscreenRuntime {
    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn status(&self) -> TerminalFullscreenStatus {
        TerminalFullscreenStatus {
            active: self.active,
        }
    }

    pub fn snapshot(&self) -> Option<WindowSnapshot> {
        self.snapshot
    }

    pub fn owns_window(&self) -> bool {
        self.owned_window
    }
}

/// Estado global gerenciado no `main.rs`.
#[derive(Debug, Default)]
pub struct TerminalFullscreenState {
    inner: Mutex<TerminalFullscreenRuntime>,
}

impl TerminalFullscreenState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, TerminalFullscreenRuntime> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn is_active(&self) -> bool {
        self.lock().is_active()
    }
}

/// Aplica a transição desejada usando ops abstratas (testável sem janela real).
pub fn apply_set_active_with<W: FullscreenWindowOps>(
    active: bool,
    window: Option<&W>,
    runtime: &mut TerminalFullscreenRuntime,
) -> Result<TerminalFullscreenStatus, FullscreenError> {
    if active == runtime.active {
        return Ok(runtime.status());
    }
    if active {
        let Some(window) = window else {
            runtime.active = true;
            runtime.owned_window = false;
            runtime.snapshot = None;
            return Ok(runtime.status());
        };
        let snapshot = window
            .snapshot()
            .map_err(|_| FullscreenError::WindowUnavailable)?;
        if window.enter_fullscreen().is_err() {
            // Rollback: nunca deixar a janela presa em tela cheia por falha.
            let _ = window.restore_window(&snapshot);
            return Err(FullscreenError::EnterFailed);
        }
        runtime.active = true;
        runtime.owned_window = true;
        runtime.snapshot = Some(snapshot);
        return Ok(runtime.status());
    }

    let snapshot = runtime.snapshot.take();
    let owned = runtime.owned_window;
    runtime.active = false;
    runtime.owned_window = false;
    if owned {
        if let (Some(snapshot), Some(window)) = (snapshot, window) {
            if window.restore_window(&snapshot).is_err() {
                return Err(FullscreenError::ExitFailed);
            }
        }
    }
    Ok(runtime.status())
}

// ── Implementação real sobre a janela Tauri ───────────────────────────────

struct TauriFullscreenOps<'a> {
    window: &'a Window,
}

impl FullscreenWindowOps for TauriFullscreenOps<'_> {
    fn snapshot(&self) -> Result<WindowSnapshot, String> {
        let position = self
            .window
            .outer_position()
            .map_err(|err| err.to_string())?;
        let size = self.window.inner_size().map_err(|err| err.to_string())?;
        let maximized = self.window.is_maximized().unwrap_or(false);
        let fullscreen = self.window.is_fullscreen().unwrap_or(false);
        Ok(WindowSnapshot {
            position_x: position.x,
            position_y: position.y,
            width: size.width,
            height: size.height,
            maximized,
            fullscreen,
        })
    }

    fn enter_fullscreen(&self) -> Result<(), String> {
        if self.window.is_maximized().unwrap_or(false) {
            let _ = self.window.unmaximize();
        }
        self.window
            .set_fullscreen(true)
            .map_err(|err| err.to_string())
    }

    fn restore_window(&self, snapshot: &WindowSnapshot) -> Result<(), String> {
        let plan = plan_restore(snapshot);
        let mut first_error: Option<String> = None;
        let mut record = |result: Result<(), tauri::Error>| {
            if let Err(err) = result {
                if first_error.is_none() {
                    first_error = Some(err.to_string());
                }
            }
        };
        if plan.leave_fullscreen {
            record(self.window.set_fullscreen(false));
        }
        if plan.maximize {
            record(self.window.maximize());
        } else {
            let _ = self.window.unmaximize();
            if let Some((x, y)) = plan.position {
                record(self.window.set_position(PhysicalPosition::new(x, y)));
            }
            if let Some((width, height)) = plan.size {
                record(self.window.set_size(PhysicalSize::new(width, height)));
            }
        }
        if plan.restore_fullscreen {
            record(self.window.set_fullscreen(true));
        }
        match first_error {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }
}

/// Ativa/desativa a tela cheia real da janela principal para o terminal.
/// Idempotente; chamado apenas de `spawn_blocking` (`ipc/kolnd_ia.rs`).
pub fn set_active(app: &AppHandle, active: bool) -> Result<TerminalFullscreenStatus, IpcError> {
    let window = main_window(app);
    let state = app.state::<TerminalFullscreenState>();
    let result = {
        let mut runtime = state.lock();
        let ops = window.as_ref().map(|window| TauriFullscreenOps { window });
        apply_set_active_with(active, ops.as_ref(), &mut runtime)
    };
    match result {
        Ok(status) => {
            logger::info(
                FULLSCREEN_SCOPE,
                if status.active {
                    "tela cheia do terminal ativada"
                } else {
                    "tela cheia do terminal desativada"
                },
            );
            Ok(status)
        }
        Err(error) => {
            logger::warn(
                FULLSCREEN_SCOPE,
                &format!("falha na tela cheia do terminal: {}", error.user_message()),
            );
            Err(error.into_ipc_error())
        }
    }
}

#[cfg(test)]
#[path = "fullscreen.test.rs"]
mod tests;
