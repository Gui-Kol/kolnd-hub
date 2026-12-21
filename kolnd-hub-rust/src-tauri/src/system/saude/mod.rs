//! Saúde do PC: Windows (DISM + SFC), discos (volumes/SMART) e tendência/alertas.
//!
//! Equivale aos módulos `saude-windows.ts`, `saude-discos.ts`, `saudeHistory.ts`,
//! `saudeAlerts.ts` e `shared/saudeTendencia.ts` do Electron.
//!
//! Regras centrais (espelham o Electron):
//! - Nenhum dado pessoal é persistido: só métricas agregadas, id de disco
//!   (DeviceId) e letra do volume. Rótulo de volume, serial, nome do PC/usuário
//!   e saída bruta do DISM/SFC nunca entram no histórico nem nos logs.
//! - Nada de telemetria e nada de rede; tudo é local.
//! - UAC nunca é disparado automaticamente: DISM/SFC só iniciam por ação
//!   explícita (`saude_windows_start`) e a leitura SMART só com
//!   `saude_discos_get({ elevated: true })`.
//! - Toda execução externa é assíncrona (dentro de `spawn_blocking`/thread
//!   própria), sem `shell: true` e sem `execFileSync`/`spawnSync`.
//! - Histórico de tendência, preferências de alertas e último resultado do
//!   Windows ficam em arquivo JSON próprio em `%APPDATA%\kolnd-hub\saude\`,
//!   fora do `ConfigStore` de 11 chaves.

#![allow(dead_code)]

pub mod alertas;
pub mod discos;
pub mod ipc;
pub mod tendencia;
pub mod windows;
