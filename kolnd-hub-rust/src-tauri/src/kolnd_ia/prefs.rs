//! Preferências do terminal Kolnd-IA/OpenCode: pasta de trabalho configurável.
//!
//! A pasta escolhida fica em `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json` (arquivo
//! próprio do módulo, fora do `ConfigStore`), escrito de forma atômica. O
//! renderer nunca define a pasta diretamente: o backend abre o seletor nativo
//! (`picker.rs`), valida que o caminho é absoluto, existente e um diretório e
//! só então persiste. Na ausência/invalidez do valor configurado o PTY volta
//! para `%USERPROFILE%` (`default_working_dir`), avisando de forma amigável.
//!
//! Nada sai da máquina; o caminho nunca é ecoado em mensagens de erro nem
//! registrado em excesso no logger.

use crate::kolnd_ia::bridge::{default_working_dir, TERMINAL_SCOPE};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write as IoWrite;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

/// Limite de caracteres do caminho persistido (mesma ordem de grandeza do
/// limite de `cwd` da validação de IPC).
pub const MAX_CWD_CHARS: usize = 1024;
/// Nome do arquivo de preferências dentro de `%APPDATA%\kolnd-hub\kolnd-ia\`.
pub const PREFS_FILE_NAME: &str = "prefs.json";

pub const MSG_CWD_EMPTY: &str = "Pasta de trabalho vazia.";
pub const MSG_CWD_TOO_LONG: &str = "Caminho da pasta de trabalho longo demais.";
pub const MSG_CWD_NOT_ABSOLUTE: &str = "Informe um caminho absoluto para a pasta de trabalho.";
pub const MSG_CWD_INVALID: &str = "Pasta de trabalho inválida.";
pub const MSG_CWD_NOT_FOUND: &str = "A pasta de trabalho configurada não existe mais.";
pub const MSG_CWD_NOT_DIRECTORY: &str = "O caminho escolhido não é uma pasta.";
pub const MSG_CWD_UNREADABLE: &str = "Não foi possível acessar a pasta de trabalho.";
pub const MSG_CWD_FALLBACK: &str =
    "A pasta de trabalho configurada está indisponível; usando a pasta padrão.";
pub const MSG_CWD_SAVE_FAILED: &str = "Não foi possível salvar a pasta de trabalho.";

/// Erros de validação da pasta de trabalho (mensagem fixa, nunca ecoa o valor).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CwdError {
    Empty,
    TooLong,
    NotAbsolute,
    Invalid,
    NotFound,
    NotDirectory,
    Unreadable,
}

impl CwdError {
    pub fn user_message(self) -> &'static str {
        match self {
            Self::Empty => MSG_CWD_EMPTY,
            Self::TooLong => MSG_CWD_TOO_LONG,
            Self::NotAbsolute => MSG_CWD_NOT_ABSOLUTE,
            Self::Invalid => MSG_CWD_INVALID,
            Self::NotFound => MSG_CWD_NOT_FOUND,
            Self::NotDirectory => MSG_CWD_NOT_DIRECTORY,
            Self::Unreadable => MSG_CWD_UNREADABLE,
        }
    }
}

/// Erro ao atualizar a pasta persistida (validação ou escrita em disco).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CwdUpdateError {
    Invalid(CwdError),
    Save,
}

impl CwdUpdateError {
    pub fn user_message(self) -> &'static str {
        match self {
            Self::Invalid(error) => error.user_message(),
            Self::Save => MSG_CWD_SAVE_FAILED,
        }
    }
}

/// Resultado da sondagem de um caminho (injetável nos testes puros).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CwdProbe {
    Directory,
    NotFound,
    NotDirectory,
    Error,
}

/// Sonda real do sistema de arquivos (somente leitura).
pub fn probe_working_dir(path: &Path) -> CwdProbe {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => CwdProbe::Directory,
        Ok(_) => CwdProbe::NotDirectory,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => CwdProbe::NotFound,
        Err(_) => CwdProbe::Error,
    }
}

/// Valida apenas a forma do caminho (sem tocar no disco).
pub fn validate_working_dir_shape(raw: &str) -> Result<PathBuf, CwdError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CwdError::Empty);
    }
    if trimmed.chars().count() > MAX_CWD_CHARS {
        return Err(CwdError::TooLong);
    }
    if trimmed.chars().any(|ch| ch == '\0' || ch.is_control()) {
        return Err(CwdError::Invalid);
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(CwdError::NotAbsolute);
    }
    Ok(path)
}

/// Valida forma + existência + tipo diretório de um caminho textual.
pub fn validate_working_dir(raw: &str) -> Result<PathBuf, CwdError> {
    let path = validate_working_dir_shape(raw)?;
    validate_working_dir_path(&path)
}

/// Valida um `PathBuf` já resolvido (ex.: retornado pelo seletor nativo).
pub fn validate_working_dir_path(path: &Path) -> Result<PathBuf, CwdError> {
    let rendered = path.to_string_lossy();
    let checked = validate_working_dir_shape(&rendered)?;
    match probe_working_dir(&checked) {
        CwdProbe::Directory => Ok(checked),
        CwdProbe::NotFound => Err(CwdError::NotFound),
        CwdProbe::NotDirectory => Err(CwdError::NotDirectory),
        CwdProbe::Error => Err(CwdError::Unreadable),
    }
}

/// Resultado da resolução da pasta de trabalho efetiva do terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedWorkingDir {
    pub path: Option<PathBuf>,
    pub default_path: Option<PathBuf>,
    pub configured: Option<String>,
    pub is_default: bool,
    pub warning: Option<&'static str>,
}

/// Resolve a pasta efetiva usando uma sonda injetável (pura para testes).
///
/// Se a pasta configurada for válida e existir, ela vence. Caso contrário o
/// resultado é a pasta padrão (quando existir) e `warning` explica o motivo do
/// fallback em texto amigável — sem nunca incluir o caminho.
pub fn resolve_working_dir_with<F>(
    configured: Option<&str>,
    default: Option<PathBuf>,
    probe: F,
) -> ResolvedWorkingDir
where
    F: Fn(&Path) -> CwdProbe,
{
    let default_path = default.filter(|path| probe(path) == CwdProbe::Directory);
    let configured_trimmed = configured
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    let Some(raw) = configured_trimmed.as_deref() else {
        return ResolvedWorkingDir {
            path: default_path.clone(),
            default_path,
            configured: None,
            is_default: true,
            warning: None,
        };
    };

    match validate_working_dir_shape(raw) {
        Ok(path) => match probe(&path) {
            CwdProbe::Directory => ResolvedWorkingDir {
                path: Some(path),
                default_path,
                configured: Some(raw.to_owned()),
                is_default: false,
                warning: None,
            },
            CwdProbe::NotFound => {
                fallback_resolved(default_path, configured_trimmed, Some(MSG_CWD_NOT_FOUND))
            }
            CwdProbe::NotDirectory => fallback_resolved(
                default_path,
                configured_trimmed,
                Some(MSG_CWD_NOT_DIRECTORY),
            ),
            CwdProbe::Error => {
                fallback_resolved(default_path, configured_trimmed, Some(MSG_CWD_UNREADABLE))
            }
        },
        Err(error) => {
            fallback_resolved(default_path, configured_trimmed, Some(error.user_message()))
        }
    }
}

fn fallback_resolved(
    default_path: Option<PathBuf>,
    configured: Option<String>,
    warning: Option<&'static str>,
) -> ResolvedWorkingDir {
    ResolvedWorkingDir {
        path: default_path.clone(),
        default_path,
        configured,
        is_default: true,
        warning,
    }
}

/// Resolve a pasta efetiva com a sonda real do sistema de arquivos.
pub fn resolve_working_dir(
    configured: Option<&str>,
    default: Option<PathBuf>,
) -> ResolvedWorkingDir {
    resolve_working_dir_with(configured, default, probe_working_dir)
}

/// Estado exposto à UI (caminho efetivo, pasta padrão e aviso de fallback).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaCwdPayload {
    pub cwd: String,
    pub is_default: bool,
    pub default_cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

impl ResolvedWorkingDir {
    pub fn payload(&self) -> KolndIaCwdPayload {
        KolndIaCwdPayload {
            cwd: self
                .path
                .as_ref()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
            is_default: self.is_default,
            default_cwd: self
                .default_path
                .as_ref()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
            warning: self.warning.map(str::to_owned),
        }
    }
}

/// Resultado de `kolnd_ia_pick_cwd`: cancelamento não altera a pasta atual.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaPickCwdResult {
    pub canceled: bool,
    #[serde(flatten)]
    pub state: KolndIaCwdPayload,
}

// ── Arquivo de preferências ───────────────────────────────────────────────

/// Conteúdo persistido de `prefs.json` (tolerante a campos extras/ausentes).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KolndIaPrefs {
    #[serde(default)]
    pub cwd: Option<String>,
}

/// Caminho do arquivo de preferências dentro de uma raiz de dados do app.
pub fn prefs_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("kolnd-hub")
        .join("kolnd-ia")
        .join(PREFS_FILE_NAME)
}

/// `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_prefs_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(prefs_path_in(Path::new(&appdata)))
}

fn clean_stored_cwd(value: Option<String>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

/// Lê as preferências de forma tolerante: ausente/corrompido cai no padrão.
pub fn load_prefs(path: &Path) -> KolndIaPrefs {
    let Ok(text) = fs::read_to_string(path) else {
        return KolndIaPrefs::default();
    };
    match serde_json::from_str::<KolndIaPrefs>(&text) {
        Ok(mut prefs) => {
            prefs.cwd = clean_stored_cwd(prefs.cwd);
            prefs
        }
        Err(_) => {
            crate::logger::warn(
                TERMINAL_SCOPE,
                "preferências do terminal inválidas; usando os valores padrão",
            );
            KolndIaPrefs::default()
        }
    }
}

/// Escrita atômica: arquivo temporário na mesma pasta + flush/sync + rename.
pub fn save_prefs(path: &Path, prefs: &KolndIaPrefs) -> Result<(), ()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| ())?;
    }
    let content = serde_json::to_vec_pretty(prefs).map_err(|_| ())?;
    let tmp_name = match path.file_name().and_then(|name| name.to_str()) {
        Some(name) => format!("{name}.tmp-{}", std::process::id()),
        None => format!(".kolnd-ia-prefs.tmp-{}", std::process::id()),
    };
    let tmp_path = path.with_file_name(tmp_name);
    let write_result = (|| -> Result<(), ()> {
        let mut file = fs::File::create(&tmp_path).map_err(|_| ())?;
        file.write_all(&content).map_err(|_| ())?;
        file.flush().map_err(|_| ())?;
        file.sync_all().map_err(|_| ())?;
        drop(file);
        fs::rename(&tmp_path, path).map_err(|_| ())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_result
}

/// Estado compartilhado das preferências (carregado uma vez no bootstrap).
#[derive(Debug)]
pub struct KolndIaPrefsState {
    path: Option<PathBuf>,
    inner: Mutex<KolndIaPrefs>,
}

impl KolndIaPrefsState {
    /// Estado apontando para um arquivo específico (ou só memória se `None`).
    pub fn at(path: Option<PathBuf>) -> Self {
        let prefs = path.as_deref().map(load_prefs).unwrap_or_default();
        Self {
            path,
            inner: Mutex::new(prefs),
        }
    }

    /// Estado padrão em `%APPDATA%\kolnd-hub\kolnd-ia\prefs.json`.
    pub fn open_default() -> Self {
        Self::at(default_prefs_path())
    }

    /// Estado só de memória (testes; nada é lido nem gravado em disco).
    pub fn in_memory() -> Self {
        Self::at(None)
    }

    fn lock(&self) -> MutexGuard<'_, KolndIaPrefs> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Caminho persistido cru (pode não existir mais no disco).
    pub fn configured_cwd(&self) -> Option<String> {
        self.lock().cwd.clone()
    }

    /// Resolução completa com a sonda real (pasta efetiva + fallback).
    pub fn resolved_cwd(&self) -> ResolvedWorkingDir {
        resolve_working_dir(self.configured_cwd().as_deref(), default_working_dir())
    }

    /// Payload para a UI.
    pub fn payload(&self) -> KolndIaCwdPayload {
        self.resolved_cwd().payload()
    }

    /// Valida, persiste (quando houver arquivo) e atualiza a pasta em memória.
    /// Em falha de validação/escrita o estado anterior permanece intacto.
    pub fn set_cwd(&self, path: Option<&Path>) -> Result<KolndIaCwdPayload, CwdUpdateError> {
        let next_cwd = match path {
            Some(path) => Some(validate_working_dir_path(path).map_err(CwdUpdateError::Invalid)?),
            None => None,
        };
        let next = KolndIaPrefs {
            cwd: next_cwd.map(|path| path.to_string_lossy().into_owned()),
        };
        let mut guard = self.lock();
        if let Some(file) = self.path.as_deref() {
            save_prefs(file, &next).map_err(|_| CwdUpdateError::Save)?;
        }
        *guard = next;
        drop(guard);
        Ok(self.payload())
    }

    /// Volta à pasta padrão do usuário (`%USERPROFILE%`).
    pub fn reset_cwd(&self) -> Result<KolndIaCwdPayload, CwdUpdateError> {
        self.set_cwd(None)
    }
}

#[cfg(test)]
#[path = "prefs.test.rs"]
mod tests;
