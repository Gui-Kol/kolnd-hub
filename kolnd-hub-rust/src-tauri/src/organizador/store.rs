//! Persistência do Organizador em arquivo próprio (`%APPDATA%\kolnd-hub\organizador.json`).
//!
//! O Electron guarda o estado do Organizador em uma store separada do
//! `ConfigStore`; aqui mantemos a mesma separação: o arquivo
//! `organizador.json` fica FORA do `config.json`/schema de 11 chaves.
//!
//! - leitura tolerante: ausente → estado padrão; corrompido/ilegível → loga e
//!   usa o padrão; válido → normalizado (`shared/organizador.ts` portado em
//!   `super`);
//! - escrita atômica: temporário na mesma pasta + `flush`/`sync_all` + rename;
//! - memória só é atualizada depois da escrita em disco dar certo;
//! - sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use super::{
    default_organizer_state, normalize_organizer_state, normalize_state_typed, OrganizerState,
};
use crate::logger;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Nome do arquivo do Organizador em `%APPDATA%\kolnd-hub`.
pub const ORGANIZER_STORE_FILE: &str = "organizador.json";

static ORGANIZER_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Erro de persistência do Organizador (mensagem pública fixa, sem ecoar caminho).
#[derive(Debug, thiserror::Error)]
pub enum OrganizerStoreError {
    #[error("Store persistente indisponível.")]
    Unavailable,
    #[error("Não foi possível salvar o Organizador.")]
    Io(#[source] io::Error),
}

/// Contrato mínimo de leitura/escrita usado pelo domínio (injetável nos testes).
pub trait OrganizerStorage: Send + Sync {
    fn get(&self) -> OrganizerState;
    fn set(&self, state: &OrganizerState) -> Result<(), OrganizerStoreError>;
}

/// Caminho do `organizador.json` a partir de uma raiz de dados do app.
pub fn organizador_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join(ORGANIZER_STORE_FILE)
}

/// `%APPDATA%\kolnd-hub\organizador.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_organizer_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(organizador_path_in(Path::new(&appdata)))
}

/// Lê o estado do disco com tolerância (ausente → padrão; corrompido → loga e padrão).
pub fn load_organizer_state(path: &Path) -> OrganizerState {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_organizer_state(&value),
            Err(err) => {
                logger::warn(
                    "organizador",
                    &format!("organizador.json corrompido; usando estado padrão: {err}"),
                );
                default_organizer_state()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => default_organizer_state(),
        Err(_) => {
            logger::warn(
                "organizador",
                "falha ao ler organizador.json; usando estado padrão",
            );
            default_organizer_state()
        }
    }
}

fn organizer_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(ORGANIZER_STORE_FILE);
    let unique = ORGANIZER_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

/// Grava o estado em JSON formatado via temporário + rename atômico. Se algo
/// falhar, o temporário é removido e o destino anterior fica intacto.
pub fn write_organizer_state_atomic(
    path: &Path,
    state: &OrganizerState,
) -> Result<(), OrganizerStoreError> {
    let mut bytes = serde_json::to_vec_pretty(state)
        .map_err(|err| OrganizerStoreError::Io(io::Error::other(err)))?;
    bytes.push(b'\n');

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(OrganizerStoreError::Io)?;
        }
    }

    let temp_path = organizer_temp_path(path);
    let write_result = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(OrganizerStoreError::Io(err));
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(OrganizerStoreError::Io(err));
    }
    Ok(())
}

/// Store do Organizador: estado normalizado em memória + arquivo próprio.
pub struct OrganizerStore {
    path: Option<PathBuf>,
    state: Mutex<OrganizerState>,
}

impl OrganizerStore {
    /// Abre no caminho indicado, carregando (e normalizando) do disco.
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let state = load_organizer_state(&path);
        Self {
            path: Some(path),
            state: Mutex::new(state),
        }
    }

    /// Store padrão em `%APPDATA%\kolnd-hub\organizador.json`; sem `%APPDATA%`
    /// degrada para memória (escritas retornam `Unavailable`).
    pub fn open_default() -> Self {
        match default_organizer_path() {
            Some(path) => Self::at(path),
            None => {
                logger::warn(
                    "organizador",
                    "APPDATA indisponível; Organizador só em memória (sem persistência)",
                );
                Self::in_memory()
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Mutex::new(default_organizer_state()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, OrganizerState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn snapshot(&self) -> OrganizerState {
        self.lock().clone()
    }
}

impl OrganizerStorage for OrganizerStore {
    fn get(&self) -> OrganizerState {
        self.snapshot()
    }

    fn set(&self, state: &OrganizerState) -> Result<(), OrganizerStoreError> {
        let Some(path) = self.path.as_deref() else {
            return Err(OrganizerStoreError::Unavailable);
        };
        let normalized = normalize_state_typed(state);
        let mut guard = self.lock();
        if let Err(err) = write_organizer_state_atomic(path, &normalized) {
            if let OrganizerStoreError::Io(io_error) = &err {
                logger::error(
                    "organizador",
                    &format!("falha ao gravar organizador.json: {io_error}"),
                );
            }
            return Err(err);
        }
        *guard = normalized;
        Ok(())
    }
}

// Testes co-localizados (persistência atômica, leitura tolerante, store em memória).
#[cfg(test)]
#[path = "store.test.rs"]
mod tests;
