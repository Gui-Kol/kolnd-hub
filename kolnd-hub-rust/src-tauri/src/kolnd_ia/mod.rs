//! Kolnd-IA (rótulo visível "OpenCode") — terminal PowerShell com PTY real.
//!
//! A sessão roda no backend Rust (ConPTY no Windows) e é controlada por IPC:
//! entrada do renderer → stdin do PTY, saída do PTY → eventos `kolnd-ia:data`
//! em tempo real, redimensionamento via `ResizePseudoConsole` e encerramento
//! limpo (Job Object + ClosePseudoConsole). Nenhum conteúdo do terminal sai da
//! máquina; o logger global só registra eventos de ciclo de vida (nunca o que
//! foi digitado nem a saída do terminal).
//!
//! Histórico em disco (Task 24): `kolnd_ia::history` grava, de forma assíncrona
//! e com rotação por dia/tamanho, somente logs de sistema e a saída do PTY em
//! `%APPDATA%\kolnd-hub\kolnd-ia\logs\`. A entrada digitada pelo usuário
//! (`kolnd-ia:input`/`kolnd-ia:write`) nunca é persistida nem copiada para o
//! `kolnd-hub.log`.

#![allow(dead_code)]

pub mod bridge;
pub mod fullscreen;
pub mod history;
pub mod manager;
pub mod picker;
pub mod prefs;
pub mod pty;

pub use bridge::KolndIaSnapshot;
pub use manager::{KolndIaError, KolndIaManager};

/// Eventos IPC mecânicos do terminal (Tauri aceita `:` em nomes de evento).
pub const EVENT_DATA: &str = "kolnd-ia:data";
pub const EVENT_STATUS: &str = "kolnd-ia:status";
pub const EVENT_EXIT: &str = "kolnd-ia:exit";
pub const EVENT_LOG: &str = "kolnd-ia:log";
