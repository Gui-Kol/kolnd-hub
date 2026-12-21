//! Biblioteca de jogos do Kolnd Hub (Task 12).
//!
//! - `library`: CRUD persistido na chave `games` do `config.json` (Task 03).
//! - `scanners`: leitura local (somente leitura) de Steam, Epic Games e
//!   Minecraft Launcher.
//! - `import`: orquestra os scanners e persistência com deduplicação.
//! - `icons`: ícones/capas dentro de `%APPDATA%\kolnd-hub\game-icons`.
//! - `exe_finder`: heurística para achar o executável principal de um jogo.
//! - `can_run`: verificação local "I CAN RUN?" contra o hardware do PC.
//! - `launch`: iniciar/encerrar jogo e contabilizar tempo de jogo.
//!
//! Nenhuma telemetria/envio remoto: tudo lê e grava apenas no PC do usuário.

pub mod can_run;
pub mod compatibilidade;
pub mod exe_finder;
pub mod icons;
pub mod import;
pub mod launch;
pub mod library;
pub mod scanners;
