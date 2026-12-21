//! Telemetria local do Kolnd Hub (paridade de contrato com o Electron, sem
//! envio remoto nesta versão).
//!
//! O Rust não tem telemetria remota: os comandos `telemetry_*` gerenciam
//! preferências locais (`%APPDATA%\kolnd-hub\telemetry.json`), a fila de
//! eventos em memória e o rate limit, mas NUNCA abrem conexão com endpoint
//! remoto. Qualquer envio remoto exigiria decisão explícita do usuário.
//!
//! - `preferences.rs`: preferências, normalização, geração de UUID e escrita
//!   atômica do arquivo próprio (fora do ConfigStore).
//! - `model.rs`: normalização whitelist de eventos/erros/feedbacks.
//! - `queue.rs`: fila em memória, limite de idade/tamanho, retry e rate limit.
//! - `ipc.rs`: comandos Tauri `telemetry_*` (validação Task 04, `IpcFlowState`,
//!   `IpcResponse` pt-BR e trabalho em `spawn_blocking`).

#![allow(dead_code)]

pub mod ipc;
pub mod model;
pub mod preferences;
pub mod queue;
