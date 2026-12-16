//! Iniciar e encerrar jogos da biblioteca, com registro local de tempo de jogo.
//!
//! `games:launch` faz spawn direto do executável do jogo (sem shell, sem
//! elevação) e guarda o processo em memória; `games:stop` encerra o processo
//! rastreado e soma o tempo decorrido em `playtimeSeconds`/`playtimeDays` via
//! `library::record_playtime` (persistido na store da Task 03). Jogos não
//! contam como apps gerenciados do Hub. Nada sai da máquina.

#![allow(dead_code)]

use crate::games::library::{self, LibraryError};
use crate::logger;
use crate::store::ConfigStore;
use crate::store_schema::now_iso8601_utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::process::{Child, Command};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

/// Resultado de `games:launch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchGameResult {
    pub id: String,
    pub pid: u32,
    pub already_running: bool,
    pub started_at: String,
}

/// Resultado de `games:stop`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopGameResult {
    pub id: String,
    pub stopped: bool,
    pub killed: bool,
    pub playtime_seconds: u64,
}

/// Jogo atualmente em execução rastreado pelo Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningGameInfo {
    pub id: String,
    pub pid: u32,
    pub elapsed_seconds: u64,
    pub started_at: String,
}

/// Erros de domínio de launch/stop (mensagens pt-BR curtas, sem caminhos).
#[derive(Debug, thiserror::Error)]
pub enum LaunchError {
    #[error("Jogo não encontrado na biblioteca.")]
    NotFound,
    #[error("Executável do jogo não encontrado.")]
    ExeMissing,
    #[error("Não foi possível iniciar o jogo.")]
    Spawn,
}

struct RunningProcess {
    child: Child,
    started_at: Instant,
    started_iso: String,
}

/// Processos de jogos rastreados pelo Hub (compartilhado via `tauri::State`).
#[derive(Default)]
pub struct RunningGames {
    inner: Mutex<HashMap<String, RunningProcess>>,
}

impl RunningGames {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, RunningProcess>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn record_playtime_best_effort(store: &ConfigStore, id: &str, seconds: u64) {
        match library::record_playtime(store, id, seconds) {
            Ok(_) => {}
            Err(LibraryError::NotFound) => {}
            Err(err) => logger::warn("games", &format!("Falha ao registrar tempo de jogo: {err}")),
        }
    }

    /// Remove da tabela os processos que já terminaram sozinhos, registrando o
    /// tempo de jogo decorrido (best-effort).
    pub fn reap_exited(&self, store: &ConfigStore) {
        let finished: Vec<(String, u64)> = {
            let mut map = self.lock();
            let mut finished = Vec::new();
            map.retain(|id, entry| match entry.child.try_wait() {
                Ok(Some(_)) => {
                    finished.push((id.clone(), duration_seconds(&entry.started_at)));
                    false
                }
                _ => true,
            });
            finished
        };
        for (id, seconds) in finished {
            Self::record_playtime_best_effort(store, &id, seconds);
            logger::info("games", &format!("Jogo encerrado: {id} ({seconds}s)"));
        }
    }

    /// Inicia o executável do jogo (ou devolve a instância já rastreada).
    pub fn launch(&self, store: &ConfigStore, id: &str) -> Result<LaunchGameResult, LaunchError> {
        let target = id.trim();
        self.reap_exited(store);
        {
            let map = self.lock();
            if let Some(entry) = map.get(target) {
                return Ok(LaunchGameResult {
                    id: target.to_owned(),
                    pid: entry.child.id(),
                    already_running: true,
                    started_at: entry.started_iso.clone(),
                });
            }
        }
        let game = library::get_game(store, target).ok_or(LaunchError::NotFound)?;
        let exe = Path::new(&game.exe_path);
        let is_file = fs::metadata(exe)
            .map(|metadata| metadata.is_file())
            .unwrap_or(false);
        if !is_file {
            return Err(LaunchError::ExeMissing);
        }
        let mut command = Command::new(exe);
        if let Some(parent) = exe.parent() {
            if parent.is_dir() {
                command.current_dir(parent);
            }
        }
        let child = command.spawn().map_err(|err| {
            logger::warn("games", &format!("Falha ao iniciar jogo: {}", err.kind()));
            LaunchError::Spawn
        })?;
        let pid = child.id();
        let started_iso = now_iso8601_utc();
        {
            let mut map = self.lock();
            map.insert(
                target.to_owned(),
                RunningProcess {
                    child,
                    started_at: Instant::now(),
                    started_iso: started_iso.clone(),
                },
            );
        }
        if let Err(err) = library::mark_last_played(store, target, &started_iso) {
            if !matches!(err, LibraryError::NotFound) {
                logger::warn(
                    "games",
                    &format!("Falha ao marcar último jogo aberto: {err}"),
                );
            }
        }
        logger::info("games", &format!("Jogo iniciado: {} ({target})", game.name));
        Ok(LaunchGameResult {
            id: target.to_owned(),
            pid,
            already_running: false,
            started_at: started_iso,
        })
    }

    /// Encerra o processo rastreado do jogo e registra o tempo de jogo.
    pub fn stop(&self, store: &ConfigStore, id: &str) -> Result<StopGameResult, LaunchError> {
        let target = id.trim();
        self.reap_exited(store);
        let removed = self.lock().remove(target);
        let Some(mut entry) = removed else {
            return Ok(StopGameResult {
                id: target.to_owned(),
                stopped: false,
                killed: false,
                playtime_seconds: 0,
            });
        };
        let elapsed = duration_seconds(&entry.started_at);
        let killed = match entry.child.kill() {
            Ok(()) => true,
            Err(_) => false,
        };
        let _ = entry.child.wait();
        Self::record_playtime_best_effort(store, target, elapsed);
        logger::info(
            "games",
            &format!("Jogo encerrado pelo Hub: {target} ({elapsed}s)"),
        );
        Ok(StopGameResult {
            id: target.to_owned(),
            stopped: true,
            killed,
            playtime_seconds: elapsed,
        })
    }

    /// Lista os jogos em execução rastreados (limpando processos já mortos).
    pub fn list_running(&self, store: &ConfigStore) -> Vec<RunningGameInfo> {
        self.reap_exited(store);
        let map = self.lock();
        let mut out: Vec<RunningGameInfo> = map
            .iter()
            .map(|(id, entry)| RunningGameInfo {
                id: id.clone(),
                pid: entry.child.id(),
                elapsed_seconds: duration_seconds(&entry.started_at),
                started_at: entry.started_iso.clone(),
            })
            .collect();
        out.sort_by(|left, right| left.id.cmp(&right.id));
        out
    }

    pub fn is_running(&self, id: &str) -> bool {
        self.lock().contains_key(id.trim())
    }

    pub fn tracking_count(&self) -> usize {
        self.lock().len()
    }
}

fn duration_seconds(started_at: &Instant) -> u64 {
    started_at.elapsed().as_secs()
}

// Testes co-localizados (erros de launch/stop e estado rastreado).
#[cfg(test)]
#[path = "launch.test.rs"]
mod tests;
