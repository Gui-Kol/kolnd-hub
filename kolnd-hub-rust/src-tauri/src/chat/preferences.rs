//! Preferências do Chat (Task 22): `lastPath`, `adBlock` e `whatsapp`.
//!
//! O estado vive em um arquivo próprio (`%APPDATA%\kolnd-hub\chat\prefs.json`),
//! FORA do `ConfigStore`/schema da Task 03 (`config.json`/`chatPrefs` não são
//! tocados). Escrita atômica (temporário + flush + sync + rename), leitura
//! tolerante: JSON corrompido ou campos com lixo caem nos defaults seguros.
//!
//! Regras de ouro:
//! - `adBlock` é ligado por padrão; só `false` explícito desliga (mesmo
//!   contrato do `parseAdBlockToggle` do Electron);
//! - `whatsapp.enabled`/`muted` só ligam com `true` explícito e `sound` só
//!   desliga com `false` explícito (espelha `normalizeWhatsAppPrefs`);
//! - `lastPath` passa pelo `normalize_chat_last_path` (sem query/hash, sem
//!   login/OAuth/convite, ≤ 300 caracteres); valor inválido nunca apaga a
//!   última sala válida;
//! - setters só alteram a memória depois de a gravação atômica dar certo;
//! - nenhum valor sensível vai para o log e nada sai da máquina.

#![allow(dead_code)]

use super::adblock::parse_ad_block_toggle;
use super::prefs::normalize_chat_last_path;
use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Subpasta do Chat em `%APPDATA%\kolnd-hub`.
pub const CHAT_PREFS_DIR: &str = "chat";
/// Nome do arquivo de preferências do Chat.
pub const CHAT_PREFS_FILE: &str = "prefs.json";

static PREFS_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Preferências do WhatsApp Web (`enabled`/`sound`/`muted`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatWhatsAppPrefs {
    /// `true` depois da primeira ativação pelo menu; lazy até lá.
    pub enabled: bool,
    /// Som curto do Hub quando o contador de não lidas aumenta.
    pub sound: bool,
    /// Silencia o áudio do guest e o som do Hub (o badge continua).
    pub muted: bool,
}

impl Default for ChatWhatsAppPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            sound: true,
            muted: false,
        }
    }
}

impl ChatWhatsAppPrefs {
    /// Normaliza `chatPrefs.whatsapp` lido do disco: tolerante de propósito,
    /// chaves extras são ignoradas e qualquer lixo cai no default.
    pub fn normalized_from_value(value: Option<&Value>) -> Self {
        let Some(Value::Object(map)) = value else {
            return Self::default();
        };
        Self {
            enabled: matches!(map.get("enabled"), Some(Value::Bool(true))),
            sound: !matches!(map.get("sound"), Some(Value::Bool(false))),
            muted: matches!(map.get("muted"), Some(Value::Bool(true))),
        }
    }
}

/// Patch parcial e estrito de `chatPrefs.whatsapp` (validado no IPC).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ChatWhatsAppPrefsPatch {
    pub enabled: Option<bool>,
    pub sound: Option<bool>,
    pub muted: Option<bool>,
}

impl ChatWhatsAppPrefsPatch {
    pub fn is_empty(&self) -> bool {
        self.enabled.is_none() && self.sound.is_none() && self.muted.is_none()
    }

    /// Aplica só os campos presentes; os ausentes preservam o valor atual.
    pub fn apply_to(self, prefs: &mut ChatWhatsAppPrefs) {
        if let Some(enabled) = self.enabled {
            prefs.enabled = enabled;
        }
        if let Some(sound) = self.sound {
            prefs.sound = sound;
        }
        if let Some(muted) = self.muted {
            prefs.muted = muted;
        }
    }
}

/// Preferências expostas por `chat_get_preferences` e gravadas em `prefs.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPreferencesPayload {
    pub last_path: String,
    pub ad_block: bool,
    pub whatsapp: ChatWhatsAppPrefs,
}

impl Default for ChatPreferencesPayload {
    fn default() -> Self {
        Self {
            last_path: String::new(),
            ad_block: true,
            whatsapp: ChatWhatsAppPrefs::default(),
        }
    }
}

/// Interpreta o JSON persistido de forma tolerante (nunca falha).
pub fn parse_chat_preferences_value(value: &Value) -> ChatPreferencesPayload {
    let Some(map) = value.as_object() else {
        return ChatPreferencesPayload::default();
    };
    let last_path = normalize_chat_last_path(
        map.get("lastPath")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    );
    let ad_block = parse_ad_block_toggle(map.get("adBlock"));
    let whatsapp = ChatWhatsAppPrefs::normalized_from_value(map.get("whatsapp"));
    ChatPreferencesPayload {
        last_path,
        ad_block,
        whatsapp,
    }
}

/// Caminho de `prefs.json` a partir da raiz de dados do app (`%APPDATA%`).
pub fn prefs_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("kolnd-hub")
        .join(CHAT_PREFS_DIR)
        .join(CHAT_PREFS_FILE)
}

/// `%APPDATA%\kolnd-hub\chat\prefs.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_prefs_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(prefs_path_in(Path::new(&appdata)))
}

fn load_preferences(path: &Path) -> ChatPreferencesPayload {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => parse_chat_preferences_value(&value),
            Err(_) => {
                logger::warn(
                    "chat",
                    "chat/prefs.json corrompido; usando preferências padrão do Chat",
                );
                ChatPreferencesPayload::default()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => ChatPreferencesPayload::default(),
        Err(_) => {
            logger::warn(
                "chat",
                "falha ao ler chat/prefs.json; usando preferências padrão do Chat",
            );
            ChatPreferencesPayload::default()
        }
    }
}

fn prefs_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(CHAT_PREFS_FILE);
    let unique = PREFS_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

fn write_preferences_atomic(path: &Path, prefs: &ChatPreferencesPayload) -> Result<(), String> {
    let mut bytes =
        serde_json::to_vec_pretty(prefs).map_err(|err| io::Error::other(err).to_string())?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }
    let temp_path = prefs_temp_path(path);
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

/// Estado das preferências do Chat, serializado por `Mutex`.
#[derive(Debug)]
pub struct ChatPreferencesState {
    path: Option<PathBuf>,
    inner: Mutex<ChatPreferencesPayload>,
}

impl ChatPreferencesState {
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let loaded = load_preferences(&path);
        Self {
            path: Some(path),
            inner: Mutex::new(loaded),
        }
    }

    pub fn open_default() -> Self {
        match default_prefs_path() {
            Some(path) => Self::at(path),
            None => {
                logger::warn(
                    "chat",
                    "APPDATA indisponível; preferências do Chat só em memória",
                );
                Self::in_memory()
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            inner: Mutex::new(ChatPreferencesPayload::default()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, ChatPreferencesPayload> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Snapshot já normalizado das preferências atuais.
    pub fn snapshot(&self) -> ChatPreferencesPayload {
        self.lock().clone()
    }

    /// Aplica uma mudança em uma cópia, grava atomicamente e só então comita
    /// na memória (falha de disco mantém o estado anterior).
    fn mutate(
        &self,
        change: impl FnOnce(&mut ChatPreferencesPayload),
    ) -> Result<ChatPreferencesPayload, String> {
        let mut guard = self.lock();
        let mut candidate = guard.clone();
        change(&mut candidate);
        if let Some(path) = self.path.as_deref() {
            write_preferences_atomic(path, &candidate)?;
        }
        *guard = candidate.clone();
        Ok(candidate)
    }

    /// Persiste o toggle do bloqueador de anúncios (só a sessão do Chat).
    pub fn set_ad_block(&self, enabled: bool) -> Result<ChatPreferencesPayload, String> {
        self.mutate(|candidate| {
            candidate.ad_block = enabled;
        })
    }

    /// Persiste um patch parcial de `chatPrefs.whatsapp`.
    pub fn set_whatsapp_prefs(
        &self,
        patch: ChatWhatsAppPrefsPatch,
    ) -> Result<ChatPreferencesPayload, String> {
        if patch.is_empty() {
            return Err("patch vazio de preferências do WhatsApp".to_owned());
        }
        self.mutate(|candidate| {
            patch.apply_to(&mut candidate.whatsapp);
        })
    }

    /// Guarda o último caminho válido já normalizado; `''`/inválido é
    /// ignorado e nunca apaga a última sala válida.
    pub fn set_last_path(&self, raw: &str) -> Option<String> {
        let normalized = normalize_chat_last_path(raw);
        if normalized.is_empty() {
            return None;
        }
        let mut guard = self.lock();
        if guard.last_path == normalized {
            return None;
        }
        let mut candidate = guard.clone();
        candidate.last_path = normalized.clone();
        if let Some(path) = self.path.as_deref() {
            if write_preferences_atomic(path, &candidate).is_err() {
                logger::warn(
                    "chat",
                    "falha ao salvar a última sala do Chat (preferências)",
                );
            }
        }
        *guard = candidate;
        Some(normalized)
    }

    /// Limpa o `lastPath` persistido (sessão do Chat limpa). Devolve `true` se
    /// havia algo para limpar.
    pub fn clear_last_path(&self) -> bool {
        let mut guard = self.lock();
        if guard.last_path.is_empty() {
            return false;
        }
        let mut candidate = guard.clone();
        candidate.last_path.clear();
        if let Some(path) = self.path.as_deref() {
            if write_preferences_atomic(path, &candidate).is_err() {
                logger::warn(
                    "chat",
                    "falha ao limpar a última sala do Chat (preferências)",
                );
            }
        }
        *guard = candidate;
        true
    }
}

// Testes co-localizados (defaults, normalização tolerante, persistência atômica).
#[cfg(test)]
#[path = "preferences.test.rs"]
mod tests;
