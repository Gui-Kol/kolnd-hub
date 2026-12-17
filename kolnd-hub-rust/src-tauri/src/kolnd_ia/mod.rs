//! Kolnd-IA (rótulo visível "OpenCode") — terminal PowerShell com PTY real.
//!
//! A sessão roda no backend Rust (ConPTY no Windows) e é controlada por IPC:
//! entrada do renderer → stdin do PTY, saída do PTY → eventos `kolnd-ia:data`
//! em tempo real, redimensionamento via `ResizePseudoConsole` e encerramento
//! limpo (Job Object + ClosePseudoConsole). Nenhum conteúdo do terminal sai da
//! máquina; o logger global só registra eventos de ciclo de vida (nunca o que
//! foi digitado nem a saída do terminal).

#![allow(dead_code)]

pub mod bridge;
pub mod manager;
pub mod pty;

pub use bridge::KolndIaSnapshot;
pub use manager::{KolndIaError, KolndIaManager};

/// Eventos IPC mecânicos do terminal (Tauri aceita `:` em nomes de evento).
pub const EVENT_DATA: &str = "kolnd-ia:data";
pub const EVENT_STATUS: &str = "kolnd-ia:status";
pub const EVENT_EXIT: &str = "kolnd-ia:exit";
pub const EVENT_LOG: &str = "kolnd-ia:log";
