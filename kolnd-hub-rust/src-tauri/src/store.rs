//! Store de configuração JSON em `%APPDATA%\kolnd-hub\config.json`.
//!
//! Substitui o `electron-store` do app Electron (`kolnd-hub/src/main/store.ts`):
//! - leitura tolerante: arquivo ausente → defaults; arquivo corrompido → loga e
//!   cai em defaults sem derrubar o app; arquivo válido → passa pelos
//!   normalizadores do schema (`store_schema.rs`);
//! - escrita atômica: grava em arquivo temporário na mesma pasta, faz `flush` +
//!   `sync_all` e renomeia sobre o destino;
//! - validação antes de gravar (`config:set`): patch precisa ser objeto com
//!   chaves conhecidas e tipos compatíveis; a alteração só é aplicada em memória
//!   depois que a escrita em disco dá certo;
//! - nenhuma telemetria/envio remoto: a config vive só no disco local do usuário.
//!
//! Comandos IPC registrados no `main.rs`: `config_get` e `config_set`,
//! equivalentes aos canais `config:get`/`config:set` do Electron (o Tauri não
//! aceita `:` em nomes de comando).
//!
//! Etapa futura (Task 06 — migração): importar chaves do `config.json` antigo
//! do Electron via `ConfigStore::set_patch`.

// A API pública será consumida pelas próximas tasks (IPC de games, prefs etc.);
// o crate é binário e ainda não usa tudo, então silenciamos o dead_code.
#![allow(dead_code)]

use crate::logger;
use crate::store_schema::{
    normalize_app_sections, normalize_apps, normalize_big_picture_prefs, normalize_chat_prefs,
    normalize_focus_mode_config, normalize_game_suspension_prefs, normalize_games,
    normalize_hud_config, normalize_saude_alertas, normalize_saude_history,
    normalize_shortcut_prefs, normalize_startup_importance, now_ms, Config,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Chaves aceitas no `config.json`/patch de `config:set`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConfigKey {
    Apps,
    Sections,
    StartupImportance,
    Games,
    LaunchKloudOnStart,
    Hud,
    Atalhos,
    ModoFoco,
    ChatPrefs,
    BigPicture,
    GameSuspension,
    SaudeHistory,
    SaudeAlertas,
}

impl ConfigKey {
    pub const ALL: [Self; 13] = [
        Self::Apps,
        Self::Sections,
        Self::StartupImportance,
        Self::Games,
        Self::LaunchKloudOnStart,
        Self::Hud,
        Self::Atalhos,
        Self::ModoFoco,
        Self::ChatPrefs,
        Self::BigPicture,
        Self::GameSuspension,
        Self::SaudeHistory,
        Self::SaudeAlertas,
    ];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "apps" => Some(Self::Apps),
            "sections" => Some(Self::Sections),
            "startupImportance" => Some(Self::StartupImportance),
            "games" => Some(Self::Games),
            "launchKloudOnStart" => Some(Self::LaunchKloudOnStart),
            "hud" => Some(Self::Hud),
            "atalhos" => Some(Self::Atalhos),
            "modoFoco" => Some(Self::ModoFoco),
            "chatPrefs" => Some(Self::ChatPrefs),
            "bigPicture" => Some(Self::BigPicture),
            "gameSuspension" => Some(Self::GameSuspension),
            "saudeHistory" => Some(Self::SaudeHistory),
            "saudeAlertas" => Some(Self::SaudeAlertas),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Apps => "apps",
            Self::Sections => "sections",
            Self::StartupImportance => "startupImportance",
            Self::Games => "games",
            Self::LaunchKloudOnStart => "launchKloudOnStart",
            Self::Hud => "hud",
            Self::Atalhos => "atalhos",
            Self::ModoFoco => "modoFoco",
            Self::ChatPrefs => "chatPrefs",
            Self::BigPicture => "bigPicture",
            Self::GameSuspension => "gameSuspension",
            Self::SaudeHistory => "saudeHistory",
            Self::SaudeAlertas => "saudeAlertas",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("Store persistente indisponível")]
    Unavailable,
    #[error("Patch de configuração inválido")]
    InvalidPatch,
    #[error("Chave de configuração desconhecida: {0}")]
    UnknownKey(String),
    #[error("Valor inválido para '{0}'")]
    InvalidValue(&'static str),
    #[error("Falha ao gravar config.json: {0}")]
    Io(#[from] io::Error),
}

/// Caminho do `config.json` a partir de uma raiz de dados do app.
pub fn config_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join("config.json")
}

/// `%APPDATA%\kolnd-hub\config.json` (best-effort; `None` quando `%APPDATA%` falta).
pub fn default_config_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(config_path_in(Path::new(&appdata)))
}

/// Parseia o texto do config com tolerância (sem tocar no disco/log).
pub fn parse_config_str(raw: &str) -> Result<Config, serde_json::Error> {
    let value: Value = serde_json::from_str(raw)?;
    Ok(Config::from_value(&value))
}

/// Lê o config do disco: ausente → defaults; corrompido/ilegível → loga e defaults.
pub fn load_config(path: &Path) -> Config {
    match fs::read_to_string(path) {
        Ok(raw) => match parse_config_str(&raw) {
            Ok(config) => config,
            Err(err) => {
                logger::error(
                    "store",
                    &format!("config.json corrompido; usando defaults: {err}"),
                );
                Config::default()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => Config::default(),
        Err(err) => {
            logger::warn(
                "store",
                &format!("falha ao ler config.json; usando defaults: {err}"),
            );
            Config::default()
        }
    }
}

fn atomic_temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("config.json");
    let unique = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

/// Grava o config em JSON formatado via arquivo temporário + rename atômico.
/// Se qualquer passo falhar, o temporário é removido e o destino antigo fica intacto.
pub fn write_config_atomic(path: &Path, config: &Config) -> Result<(), StoreError> {
    let mut bytes =
        serde_json::to_vec_pretty(config).map_err(|err| StoreError::Io(io::Error::other(err)))?;
    bytes.push(b'\n');

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let temp_path = atomic_temp_path(path);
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
        return Err(StoreError::Io(err));
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(StoreError::Io(err));
    }
    Ok(())
}

fn require_object<'a>(
    value: &'a Value,
    key: &'static str,
) -> Result<&'a serde_json::Map<String, Value>, StoreError> {
    value.as_object().ok_or(StoreError::InvalidValue(key))
}

fn require_array<'a>(value: &'a Value, key: &'static str) -> Result<&'a Vec<Value>, StoreError> {
    value.as_array().ok_or(StoreError::InvalidValue(key))
}

/// Aplica um único par chave/valor validando o tipo de topo e passando pelos
/// normalizadores do schema (o mesmo caminho da leitura do disco).
pub fn apply_key(config: &mut Config, key: ConfigKey, value: &Value) -> Result<(), StoreError> {
    match key {
        ConfigKey::Apps => {
            require_array(value, "apps")?;
            config.apps = normalize_apps(value);
        }
        ConfigKey::Sections => {
            require_array(value, "sections")?;
            config.sections = normalize_app_sections(value);
        }
        ConfigKey::StartupImportance => {
            require_object(value, "startupImportance")?;
            config.startup_importance = normalize_startup_importance(value);
        }
        ConfigKey::Games => {
            require_array(value, "games")?;
            config.games = normalize_games(value);
        }
        ConfigKey::LaunchKloudOnStart => {
            config.launch_kloud_on_start = value
                .as_bool()
                .ok_or(StoreError::InvalidValue("launchKloudOnStart"))?;
        }
        ConfigKey::Hud => {
            require_object(value, "hud")?;
            config.hud = normalize_hud_config(value);
        }
        ConfigKey::Atalhos => {
            require_object(value, "atalhos")?;
            config.atalhos = normalize_shortcut_prefs(value);
        }
        ConfigKey::ModoFoco => {
            require_object(value, "modoFoco")?;
            config.modo_foco = normalize_focus_mode_config(value);
        }
        ConfigKey::ChatPrefs => {
            require_object(value, "chatPrefs")?;
            config.chat_prefs = normalize_chat_prefs(value);
        }
        ConfigKey::BigPicture => {
            require_object(value, "bigPicture")?;
            config.big_picture = normalize_big_picture_prefs(value);
        }
        ConfigKey::GameSuspension => {
            require_object(value, "gameSuspension")?;
            config.game_suspension = normalize_game_suspension_prefs(value);
        }
        ConfigKey::SaudeHistory => {
            require_array(value, "saudeHistory")?;
            config.saude_history = normalize_saude_history(value, now_ms());
        }
        ConfigKey::SaudeAlertas => {
            require_object(value, "saudeAlertas")?;
            config.saude_alertas = normalize_saude_alertas(value);
        }
    }
    Ok(())
}

/// Valida e aplica um patch (objeto com uma ou mais chaves conhecidas).
/// Qualquer chave/valor inválido rejeita o patch inteiro sem alterar `config`.
pub fn apply_patch(config: &mut Config, patch: &Value) -> Result<(), StoreError> {
    let Some(raw) = patch.as_object() else {
        return Err(StoreError::InvalidPatch);
    };
    if raw.is_empty() {
        return Err(StoreError::InvalidPatch);
    }
    // Trabalha num clone e só comita no fim: patch com uma chave inválida não
    // pode aplicar as anteriores pela metade.
    let mut candidate = config.clone();
    for (key, value) in raw {
        let parsed = ConfigKey::parse(key).ok_or_else(|| StoreError::UnknownKey(key.clone()))?;
        apply_key(&mut candidate, parsed, value)?;
    }
    *config = candidate;
    Ok(())
}

/// Store em memória + arquivo; serializada por `Mutex` para leitura/escrita
/// atômica entre comandos IPC.
pub struct ConfigStore {
    path: Option<PathBuf>,
    state: Mutex<Config>,
}

impl ConfigStore {
    /// Abre (ou cria em memória) a store no caminho indicado, carregando do disco.
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let config = load_config(&path);
        Self {
            path: Some(path),
            state: Mutex::new(config),
        }
    }

    /// Store padrão em `%APPDATA%\kolnd-hub\config.json`; sem `%APPDATA%`,
    /// degrada para memória com defaults (escrita retorna `Unavailable`).
    pub fn open_default() -> Self {
        match default_config_path() {
            Some(path) => Self::at(path),
            None => {
                logger::warn(
                    "store",
                    "APPDATA indisponível; store em memória com defaults",
                );
                Self::in_memory()
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Mutex::new(Config::default()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, Config> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn snapshot(&self) -> Config {
        self.lock().clone()
    }

    /// Valida e grava uma chave; validação/escrita falha não altera o estado em memória.
    pub fn set_key(&self, key: ConfigKey, value: &Value) -> Result<Config, StoreError> {
        self.update(|config| apply_key(config, key, value))
    }

    /// Valida e grava um patch de chaves; falha em qualquer chave não grava nada.
    pub fn set_patch(&self, patch: &Value) -> Result<Config, StoreError> {
        self.update(|config| apply_patch(config, patch))
    }

    fn update<F>(&self, mutate: F) -> Result<Config, StoreError>
    where
        F: FnOnce(&mut Config) -> Result<(), StoreError>,
    {
        let Some(path) = self.path.as_deref() else {
            return Err(StoreError::Unavailable);
        };
        let mut guard = self.lock();
        let mut candidate = guard.clone();
        mutate(&mut candidate)?;
        write_config_atomic(path, &candidate)?;
        let snapshot = candidate.clone();
        *guard = candidate;
        Ok(snapshot)
    }
}

/// Resultado estruturado de `config:set` (mesmo formato do setter do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigSetResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ConfigSetResult {
    pub fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }

    pub fn err(error: impl Into<String>) -> Self {
        Self {
            success: false,
            error: Some(error.into()),
        }
    }
}

/// Canal IPC `config:get` (nome Tauri `config_get`): devolve o snapshot normalizado.
#[tauri::command]
pub fn config_get(store: tauri::State<'_, ConfigStore>) -> Config {
    store.snapshot()
}

/// Canal IPC `config:set` (nome Tauri `config_set`): recebe um patch com chaves
/// conhecidas, valida/normaliza e só então grava atomicamente.
#[tauri::command]
pub fn config_set(store: tauri::State<'_, ConfigStore>, patch: Value) -> ConfigSetResult {
    match store.set_patch(&patch) {
        Ok(_) => ConfigSetResult::ok(),
        Err(err) => {
            logger::warn("store", &format!("config:set rejeitado: {err}"));
            ConfigSetResult::err(err.to_string())
        }
    }
}

// Testes co-localizados (schema, defaults, corrompido, escrita atômica e IPC lógico).
#[cfg(test)]
#[path = "store.test.rs"]
mod tests;
