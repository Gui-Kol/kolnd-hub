//! Preferências de sessão do Chat (Task 19): último caminho da sala (`lastPath`).
//!
//! O `lastPath` é só o pathname do Go Live, sempre começando com `/`, sem
//! query/hash (convite e `state` de OAuth nunca vão ao disco), limitado a 300
//! caracteres e nunca de hosts de login/OAuth/convite. A normalização espelha o
//! `normalizeChatLastPath` do Electron.
//!
//! O estado é de sessão e vive em um arquivo próprio
//! (`%APPDATA%\kolnd-hub\chat-session.json`), FORA do `ConfigStore`/schema da
//! Task 03 (`config.json`/`chatPrefs` não são tocados). Escrita atômica
//! (temporário + flush + sync + rename), leitura tolerante.
//!
//! Regras de ouro:
//! - login/OAuth/convite normalizam para `''` e NUNCA apagam uma última sala
//!   válida (o chamador ignora `''`);
//! - nenhum valor sensível vai para o log: só “salva”/“limpa”;
//! - sem telemetria: tudo fica no disco local do usuário.

#![allow(dead_code)]

use super::origin::{is_golive_url, GOLIVE_HOST, GOLIVE_LOGIN_URL};
use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Teto do caminho persistido da última sala.
pub const CHAT_LAST_PATH_MAX_LENGTH: usize = 300;

/// Nome do arquivo de sessão do Chat em `%APPDATA%\kolnd-hub`.
pub const CHAT_SESSION_FILE: &str = "chat-session.json";

/// Primeiros segmentos que NUNCA são persistidos como última sala: login/OAuth
/// e convites podem carregar fluxo sensível. Comparação sem diferenciar caixa.
const CHAT_LAST_PATH_BLOCKED_SEGMENTS: [&str; 7] = [
    "oauth", "oauth2", "auth", "callback", "login", "logout", "invite",
];

static SESSION_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Payload de `chat_prefs_get` (só o caminho já normalizado).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPrefsPayload {
    pub last_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredChatSession {
    last_path: String,
}

/// Normaliza o caminho da última sala do Chat para persistir localmente.
///
/// Aceita só string com algo útil, resolve URL relativa contra
/// `https://golive.nemtudo.me` e exige https no host EXATO do site (sem
/// subdomínio nem porta alternativa, sem credenciais). Devolve somente o
/// `pathname`, sempre começando com `/`, sem query/hash — um convite ou
/// `state` do OAuth nunca vai para o disco. Caminhos de login/OAuth/convite, a
/// raiz, o vazio e qualquer coisa acima de 300 caracteres viram `''`.
pub fn normalize_chat_last_path(raw: &str) -> String {
    let value = raw.trim();
    if value.is_empty() {
        return String::new();
    }
    let Ok(base) = tauri::Url::parse(&format!("https://{GOLIVE_HOST}")) else {
        return String::new();
    };
    let Ok(url) = base.join(value) else {
        return String::new();
    };
    if url.scheme() != "https" {
        return String::new();
    }
    if !url
        .host_str()
        .is_some_and(|host| host.eq_ignore_ascii_case(GOLIVE_HOST))
    {
        return String::new();
    }
    if url.port().is_some() {
        return String::new();
    }
    if !url.username().is_empty() || url.password().is_some() {
        return String::new();
    }
    let pathname = url.path();
    if !pathname.starts_with('/') || pathname == "/" {
        return String::new();
    }
    if pathname.chars().count() > CHAT_LAST_PATH_MAX_LENGTH {
        return String::new();
    }
    let first_segment = pathname
        .split('/')
        .nth(1)
        .unwrap_or("")
        .to_ascii_lowercase();
    if CHAT_LAST_PATH_BLOCKED_SEGMENTS.contains(&first_segment.as_str()) {
        return String::new();
    }
    pathname.to_owned()
}

/// URL inicial do guest Go Live: `https://golive.nemtudo.me<lastPath>` ou a
/// tela de login (`/login`) quando não há caminho válido (sem sessão).
pub fn golive_start_url(last_path: &str) -> String {
    let normalized = normalize_chat_last_path(last_path);
    if normalized.is_empty() {
        return GOLIVE_LOGIN_URL.to_owned();
    }
    format!("https://{GOLIVE_HOST}{normalized}")
}

/// URL de entrada do guest Go Live: começa sempre pela tela de login
/// (`/login`), que o próprio site redireciona para a home quando já há sessão.
/// Com um `lastPath` válido, leva `?next=<caminho>` para o site retomar a
/// última sala depois do login (o query não é persistido no disco).
pub fn golive_login_gate_url(last_path: &str) -> String {
    let normalized = normalize_chat_last_path(last_path);
    let Ok(mut url) = tauri::Url::parse(GOLIVE_LOGIN_URL) else {
        return GOLIVE_LOGIN_URL.to_owned();
    };
    if !normalized.is_empty() {
        url.query_pairs_mut().append_pair("next", &normalized);
    }
    url.to_string()
}

/// Caminho do arquivo de sessão do Chat a partir de uma raiz de dados do app.
pub fn session_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join(CHAT_SESSION_FILE)
}

/// `%APPDATA%\kolnd-hub\chat-session.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_session_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(session_path_in(Path::new(&appdata)))
}

fn load_last_path(path: &Path) -> String {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_chat_last_path(
                value
                    .get("lastPath")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            ),
            Err(_) => {
                logger::warn(
                    "chat",
                    "chat-session.json corrompido; começando com sessão vazia",
                );
                String::new()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => String::new(),
        Err(_) => {
            logger::warn(
                "chat",
                "falha ao ler chat-session.json; usando sessão vazia",
            );
            String::new()
        }
    }
}

fn session_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(CHAT_SESSION_FILE);
    let unique = SESSION_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

fn write_session_atomic(path: &Path, last_path: &str) -> Result<(), String> {
    let stored = StoredChatSession {
        last_path: last_path.to_owned(),
    };
    let mut bytes =
        serde_json::to_vec_pretty(&stored).map_err(|err| io::Error::other(err).to_string())?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }
    let temp_path = session_temp_path(path);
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
        return Err(err.to_string());
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err.to_string());
    }
    Ok(())
}

/// Estado de sessão do `lastPath` do Chat, serializado por `Mutex`.
pub struct ChatPrefsState {
    path: Option<PathBuf>,
    last_path: Mutex<String>,
}

impl ChatPrefsState {
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let last_path = load_last_path(&path);
        Self {
            path: Some(path),
            last_path: Mutex::new(last_path),
        }
    }

    pub fn open_default() -> Self {
        match default_session_path() {
            Some(path) => Self::at(path),
            None => {
                logger::warn(
                    "chat",
                    "APPDATA indisponível; última sala do Chat só em memória",
                );
                Self::in_memory()
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            last_path: Mutex::new(String::new()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, String> {
        self.last_path
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Último caminho válido já normalizado (`''` quando não há).
    pub fn last_path(&self) -> String {
        self.lock().clone()
    }

    fn persist(&self, last_path: &str) -> Result<(), String> {
        let Some(path) = self.path.as_deref() else {
            return Ok(());
        };
        write_session_atomic(path, last_path)
    }

    /// Guarda um caminho já normalizável (pathname ou URL do Go Live). Devolve
    /// `Some(novo)` só quando o valor válido mudou; `''`/inválido é ignorado e
    /// nunca apaga a última sala válida.
    pub fn remember_last_path(&self, raw: &str) -> Option<String> {
        let normalized = normalize_chat_last_path(raw);
        if normalized.is_empty() {
            return None;
        }
        let mut guard = self.lock();
        if *guard == normalized {
            return None;
        }
        *guard = normalized.clone();
        if self.persist(&normalized).is_err() {
            logger::warn("chat", "falha ao salvar a última sala do Chat");
        } else {
            logger::info("chat", "última sala do Chat salva");
        }
        Some(normalized)
    }

    /// Lembra o caminho somente quando a URL é do host exato do Go Live.
    pub fn remember_url(&self, raw_url: &str) -> Option<String> {
        if !is_golive_url(raw_url) {
            return None;
        }
        self.remember_last_path(raw_url)
    }

    /// Limpa o caminho salvo (sessão do Chat limpa). Devolve `true` se mudou.
    pub fn clear(&self) -> bool {
        let mut guard = self.lock();
        if guard.is_empty() {
            return false;
        }
        guard.clear();
        if self.persist("").is_err() {
            logger::warn("chat", "falha ao limpar a última sala do Chat");
        } else {
            logger::info("chat", "última sala do Chat limpa");
        }
        true
    }
}

// Testes co-localizados (normalização de lastPath, URL inicial e persistência).
#[cfg(test)]
#[path = "prefs.test.rs"]
mod tests;
