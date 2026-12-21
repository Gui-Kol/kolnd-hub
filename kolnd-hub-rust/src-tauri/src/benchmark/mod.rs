//! Benchmark/estresse contínuo (canais `benchmark:stress-*`).
//!
//! Este módulo cobre o teste de estresse de CPU do Electron (carga contínua em
//! processos filhos, watchdog de sinal de vida e progresso agregado a cada
//! 500 ms). A carga determinística e o histórico CPU/GPU continuam em
//! `crate::system::benchmark`.

#![allow(dead_code)]

pub mod ipc;
pub mod stress;
