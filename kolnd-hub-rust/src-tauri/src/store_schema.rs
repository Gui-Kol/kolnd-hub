//! Schema tipado da configuração persistente (`%APPDATA%\kolnd-hub\config.json`).
//!
//! Reproduz o schema/normalizadores do store do Electron (`kolnd-hub/src/main/store.ts`
//! e `src/shared/*`) sem dependências externas além de `serde`/`serde_json`:
//! - structs com `Default` seguro para cada chave do config;
//! - normalizadores `normalize_*` tolerantes: qualquer lixo lido do disco cai no
//!   default/valor seguro em vez de derrubar a leitura;
//! - a leitura do arquivo passa por `Config::from_value`, então um `config.json`
//!   editado à mão com tipos errados nunca impede o app de abrir.
//!
//! Regra de privacidade: nenhum campo aqui persiste nome de PC/usuário, IP,
//! serial, MAC ou rótulo de volume — só ids/métricas agregadas.

// A API do schema é consumida pelas próximas tasks (IPC de games, prefs, saúde etc.);
// o crate é binário e ainda não usa tudo, então silenciamos o dead_code deste módulo.
#![allow(dead_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

pub const HUD_DEFAULT_SHORTCUT: &str = "Shift+Insert";
pub const HUD_WIDTH_MIN: u32 = 180;
pub const HUD_WIDTH_MAX: u32 = 560;
pub const HUD_WIDTH_STEP: u32 = 10;
pub const HUD_DEFAULT_WIDTH: u32 = 300;
pub const HUD_DEFAULT_BACKGROUND_OPACITY: u32 = 60;
pub const HUD_MAX_SHORTCUT_LENGTH: usize = 64;

pub const MAX_APP_SECTIONS: usize = 20;
pub const MAX_SECTION_NAME_LENGTH: usize = 32;

pub const MAX_GAME_COLLECTIONS: usize = 30;
pub const MAX_GAME_COLLECTION_TAGS: usize = 8;
pub const MAX_COLLECTION_NAME_LENGTH: usize = 24;
pub const MAX_PLAYTIME_DAYS: usize = 60;

pub const BIG_PICTURE_DEFAULT_HUD_BUTTON: u32 = 11;
pub const BIG_PICTURE_MAX_HUD_BUTTON: u32 = 15;

pub const CHAT_HOST: &str = "golive.nemtudo.me";
pub const CHAT_LAST_PATH_MAX_LENGTH: usize = 300;

pub const SAUDE_HISTORY_MAX_SAMPLES: usize = 500;
pub const SAUDE_HISTORY_MAX_AGE_DAYS: i64 = 30;
pub const SAUDE_HISTORY_MAX_DISKS: usize = 16;
pub const SAUDE_HISTORY_MAX_VOLUMES: usize = 32;
pub const SAUDE_HISTORY_MAX_ID: usize = 64;

pub const SAUDE_ALERTA_TIPOS: [&str; 5] = [
    "cpu-temp-alta",
    "gpu-temp-alta",
    "disco-desgaste-alto",
    "disco-desgaste-critico",
    "disco-livre-baixo",
];

const CHAT_BLOCKED_SEGMENTS: [&str; 7] = [
    "oauth", "oauth2", "auth", "callback", "login", "logout", "invite",
];

const APP_CATEGORIES: [&str; 4] = ["ai", "gaming", "streaming", "dev"];
const GAME_ICON_EXTENSIONS: [&str; 5] = [".png", ".jpg", ".jpeg", ".webp", ".svg"];

static NULL_VALUE: Value = Value::Null;

// ── Schema raiz ──────────────────────────────────────────────────────────

/// Conteúdo completo do `config.json` (chaves adaptadas do `HubStoreSchema` do Electron).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub apps: Vec<StoredAppConfig>,
    pub sections: Vec<AppSection>,
    pub startup_importance: BTreeMap<String, ImportanceLevel>,
    pub games: Vec<StoredGame>,
    pub launch_kloud_on_start: bool,
    pub hud: HudConfig,
    pub atalhos: ShortcutPrefs,
    pub modo_foco: FocusModeConfig,
    pub chat_prefs: ChatPrefs,
    pub big_picture: BigPicturePrefs,
    pub game_suspension: GameSuspensionPrefs,
    pub saude_history: Vec<SaudeAmostra>,
    pub saude_alertas: SaudeAlertasPrefs,
}

impl Config {
    /// Leitura tolerante de um JSON já parseado. Chave ausente ou com tipo errado
    /// cai no default daquela chave; chaves desconhecidas são ignoradas.
    pub fn from_value(value: &Value) -> Self {
        let Some(raw) = value.as_object() else {
            return Self::default();
        };
        Self {
            apps: raw.get("apps").map(normalize_apps).unwrap_or_default(),
            sections: raw
                .get("sections")
                .map(normalize_app_sections)
                .unwrap_or_default(),
            startup_importance: raw
                .get("startupImportance")
                .map(normalize_startup_importance)
                .unwrap_or_default(),
            games: raw.get("games").map(normalize_games).unwrap_or_default(),
            launch_kloud_on_start: raw
                .get("launchKloudOnStart")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            hud: raw.get("hud").map(normalize_hud_config).unwrap_or_default(),
            atalhos: raw
                .get("atalhos")
                .map(normalize_shortcut_prefs)
                .unwrap_or_default(),
            modo_foco: raw
                .get("modoFoco")
                .map(normalize_focus_mode_config)
                .unwrap_or_default(),
            chat_prefs: raw
                .get("chatPrefs")
                .map(normalize_chat_prefs)
                .unwrap_or_default(),
            big_picture: raw
                .get("bigPicture")
                .map(normalize_big_picture_prefs)
                .unwrap_or_default(),
            game_suspension: raw
                .get("gameSuspension")
                .map(normalize_game_suspension_prefs)
                .unwrap_or_default(),
            saude_history: raw
                .get("saudeHistory")
                .map(|value| normalize_saude_history(value, now_ms()))
                .unwrap_or_default(),
            saude_alertas: raw
                .get("saudeAlertas")
                .map(normalize_saude_alertas)
                .unwrap_or_default(),
        }
    }
}

// ── Apps e tabelas personalizadas ────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportanceLevel {
    Critico,
    Recomendado,
    Opcional,
    Inutil,
}

impl ImportanceLevel {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "critico" => Some(Self::Critico),
            "recomendado" => Some(Self::Recomendado),
            "opcional" => Some(Self::Opcional),
            "inutil" => Some(Self::Inutil),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredAppConfig {
    pub id: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub color: String,
    pub gradient: String,
    pub command: String,
    pub cwd: String,
    pub category: String,
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_shell: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_restart: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persist_logs: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSection {
    pub id: String,
    pub name: String,
    pub icon: String,
}

fn is_app_category(value: &str) -> bool {
    APP_CATEGORIES.contains(&value)
}

pub fn is_custom_section_id(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("custom-") else {
        return false;
    };
    (1..=24).contains(&rest.len())
        && rest
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn is_section_icon_key(value: &str) -> bool {
    matches!(
        value,
        "layers"
            | "video"
            | "music"
            | "image"
            | "code"
            | "terminal"
            | "gamepad"
            | "monitor"
            | "cloud"
            | "server"
            | "wrench"
            | "briefcase"
            | "book"
            | "camera"
            | "mic"
            | "globe"
            | "shield"
            | "flask"
            | "cpu"
            | "palette"
            | "download"
            | "folder"
            | "star"
            | "zap"
            | "sparkles"
            | "radio"
            | "tv"
            | "headphones"
            | "keyboard"
            | "database"
    )
}

pub fn normalize_app_config(input: &Value) -> Option<StoredAppConfig> {
    let raw = input.as_object()?;

    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let command = raw.get("command").and_then(Value::as_str).unwrap_or("");
    if id.is_empty() || command.is_empty() {
        return None;
    }

    let raw_category = raw.get("category").and_then(Value::as_str).unwrap_or("");
    let category = if is_app_category(raw_category) || is_custom_section_id(raw_category) {
        raw_category.to_owned()
    } else {
        "dev".to_owned()
    };

    let name = match raw.get("name").and_then(Value::as_str) {
        Some(name) if !name.trim().is_empty() => name.to_owned(),
        _ => id.to_owned(),
    };

    let tags = raw
        .get("tags")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let str_field = |key: &str, default: &str| -> String {
        raw.get(key)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| default.to_owned())
    };

    let url = raw
        .get("url")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);

    Some(StoredAppConfig {
        id: id.to_owned(),
        name,
        description: str_field("description", ""),
        icon: str_field("icon", "📦"),
        color: str_field("color", "#8B5CF6"),
        gradient: str_field("gradient", "from-violet-500 to-fuchsia-500"),
        command: command.to_owned(),
        cwd: str_field("cwd", ""),
        category,
        tags,
        url,
        use_shell: raw.get("useShell").and_then(Value::as_bool),
        auto_restart: raw.get("autoRestart").and_then(Value::as_bool),
        persist_logs: raw.get("persistLogs").and_then(Value::as_bool),
    })
}

pub fn normalize_apps(input: &Value) -> Vec<StoredAppConfig> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if let Some(app) = normalize_app_config(item) {
            if seen.insert(app.id.clone()) {
                out.push(app);
            }
        }
    }
    out
}

pub fn normalize_app_section(input: &Value) -> Option<AppSection> {
    let raw = input.as_object()?;
    let id = raw.get("id").and_then(Value::as_str).unwrap_or("");
    if !is_custom_section_id(id) {
        return None;
    }
    let name = raw.get("name").and_then(Value::as_str).map(str::trim)?;
    if name.is_empty() || char_len(name) > MAX_SECTION_NAME_LENGTH {
        return None;
    }
    let icon = match raw.get("icon").and_then(Value::as_str) {
        Some(value) if is_section_icon_key(value) => value,
        _ => "layers",
    };
    Some(AppSection {
        id: id.to_owned(),
        name: name.to_owned(),
        icon: icon.to_owned(),
    })
}

pub fn normalize_app_sections(input: &Value) -> Vec<AppSection> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if let Some(section) = normalize_app_section(item) {
            if seen.insert(section.id.clone()) {
                out.push(section);
            }
            if out.len() >= MAX_APP_SECTIONS {
                break;
            }
        }
    }
    out
}

pub fn normalize_startup_importance(input: &Value) -> BTreeMap<String, ImportanceLevel> {
    let Some(raw) = input.as_object() else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (key, value) in raw {
        if let Some(level) = value.as_str().and_then(ImportanceLevel::parse) {
            out.insert(key.clone(), level);
        }
    }
    out
}

// ── Jogos ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GameOrigin {
    Steam,
    Epic,
    Minecraft,
    Custom,
}

impl GameOrigin {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "steam" => Some(Self::Steam),
            "epic" => Some(Self::Epic),
            "minecraft" => Some(Self::Minecraft),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IconOrigin {
    Manual,
    Derived,
    Legacy,
    Online,
    Generated,
}

impl IconOrigin {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "manual" => Some(Self::Manual),
            "derived" => Some(Self::Derived),
            "legacy" => Some(Self::Legacy),
            "online" => Some(Self::Online),
            "generated" => Some(Self::Generated),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredGame {
    pub id: String,
    pub name: String,
    pub exe_path: String,
    pub icon_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_ext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_origin: Option<IconOrigin>,
    pub origin: GameOrigin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steam_app_id: Option<u64>,
    pub added_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collections: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playtime_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub playtime_days: Option<BTreeMap<String, u64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_played_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_path: Option<String>,
}

fn raw_or_null<'a>(raw: &'a Map<String, Value>, key: &str) -> &'a Value {
    raw.get(key).unwrap_or(&NULL_VALUE)
}

fn non_empty_trimmed(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn normalize_collection_name(value: &Value) -> Option<String> {
    let trimmed = value.as_str()?.trim();
    if trimmed.is_empty() || char_len(trimmed) > MAX_COLLECTION_NAME_LENGTH {
        return None;
    }
    Some(trimmed.to_owned())
}

pub fn normalize_game_collections(input: &Value, limit: usize) -> Vec<String> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let max = if limit > 0 {
        limit.min(MAX_GAME_COLLECTIONS)
    } else {
        MAX_GAME_COLLECTIONS
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let Some(name) = normalize_collection_name(item) else {
            continue;
        };
        if !seen.insert(name.to_lowercase()) {
            continue;
        }
        out.push(name);
        if out.len() >= max {
            break;
        }
    }
    out
}

fn floor_nonneg_u64(value: &Value) -> Option<u64> {
    let number = value.as_f64()?;
    if !number.is_finite() || number < 0.0 || number > u64::MAX as f64 {
        return None;
    }
    Some(number.floor() as u64)
}

fn nonneg_integer_u64(value: &Value) -> Option<u64> {
    if let Some(int) = value.as_u64() {
        return Some(int);
    }
    let number = value.as_f64()?;
    if !number.is_finite() || number < 0.0 || number.fract() != 0.0 || number > u64::MAX as f64 {
        return None;
    }
    Some(number as u64)
}

fn is_valid_playtime_day_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(idx, byte)| idx == 4 || idx == 7 || byte.is_ascii_digit())
}

pub fn normalize_playtime_days(input: &Value) -> BTreeMap<String, u64> {
    let Some(raw) = input.as_object() else {
        return BTreeMap::new();
    };
    let mut entries: Vec<(String, u64)> = Vec::new();
    for (key, value) in raw {
        if !is_valid_playtime_day_key(key) {
            continue;
        }
        let Some(seconds) = floor_nonneg_u64(value) else {
            continue;
        };
        if seconds == 0 {
            continue;
        }
        entries.push((key.clone(), seconds));
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0));
    entries.truncate(MAX_PLAYTIME_DAYS);
    entries.into_iter().collect()
}

fn is_hex_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn normalize_game(input: &Value) -> Option<StoredGame> {
    let raw = input.as_object()?;

    let id = raw
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let exe_path = raw
        .get("exePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if id.is_empty() || name.is_empty() || exe_path.is_empty() {
        return None;
    }

    let origin = raw
        .get("origin")
        .and_then(Value::as_str)
        .and_then(GameOrigin::parse)
        .unwrap_or(GameOrigin::Custom);

    let icon_path = non_empty_trimmed(raw.get("iconPath"));

    let steam_app_id = raw.get("steamAppId").and_then(nonneg_integer_u64);

    let added_at = match raw.get("addedAt").and_then(Value::as_str).map(str::trim) {
        Some(value) if !value.is_empty() => value.to_owned(),
        _ => now_iso8601_utc(),
    };

    let favorite = raw.get("favorite").and_then(Value::as_bool);

    let collections = {
        let normalized =
            normalize_game_collections(raw_or_null(raw, "collections"), MAX_GAME_COLLECTION_TAGS);
        if normalized.is_empty() {
            None
        } else {
            Some(normalized)
        }
    };

    let playtime_seconds = raw.get("playtimeSeconds").and_then(floor_nonneg_u64);

    let playtime_days = {
        let normalized = normalize_playtime_days(raw_or_null(raw, "playtimeDays"));
        if normalized.is_empty() {
            None
        } else {
            Some(normalized)
        }
    };

    let last_played_at = raw.get("lastPlayedAt").and_then(normalize_iso_timestamp);

    let cover_path = non_empty_trimmed(raw.get("coverPath"));

    // Identidade no cofre: sha e extensão só valem juntos.
    let icon_sha = raw
        .get("iconSha")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| is_hex_sha256(value))
        .map(str::to_owned);
    let raw_icon_ext = raw
        .get("iconExt")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let icon_ext = if GAME_ICON_EXTENSIONS.contains(&raw_icon_ext.as_str()) {
        Some(raw_icon_ext)
    } else {
        None
    };
    let (icon_sha, icon_ext) = match (icon_sha, icon_ext) {
        (Some(sha), Some(ext)) => (Some(sha), Some(ext)),
        _ => (None, None),
    };

    let icon_origin = raw
        .get("iconOrigin")
        .and_then(Value::as_str)
        .and_then(IconOrigin::parse);

    Some(StoredGame {
        id: id.to_owned(),
        name: name.to_owned(),
        exe_path: exe_path.to_owned(),
        icon_path,
        icon_sha,
        icon_ext,
        icon_origin,
        origin,
        steam_app_id,
        added_at,
        favorite,
        collections,
        playtime_seconds,
        playtime_days,
        last_played_at,
        cover_path,
    })
}

pub fn normalize_games(input: &Value) -> Vec<StoredGame> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen_ids = HashSet::new();
    let mut seen_steam = HashSet::new();
    let mut seen_exe = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let Some(game) = normalize_game(item) else {
            continue;
        };
        let exe_key = game.exe_path.to_lowercase();
        if seen_ids.contains(&game.id) {
            continue;
        }
        if let Some(steam) = game.steam_app_id {
            if seen_steam.contains(&steam) {
                continue;
            }
        }
        if seen_exe.contains(&exe_key) {
            continue;
        }
        seen_ids.insert(game.id.clone());
        if let Some(steam) = game.steam_app_id {
            seen_steam.insert(steam);
        }
        seen_exe.insert(exe_key);
        out.push(game);
    }
    out
}

// ── HUD e atalhos ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum HudScale {
    Compacta,
    #[default]
    Normal,
    Grande,
}

impl HudScale {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "compacta" => Some(Self::Compacta),
            "normal" => Some(Self::Normal),
            "grande" => Some(Self::Grande),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct HudItems {
    pub fps: bool,
    #[serde(rename = "cpu.model")]
    pub cpu_model: bool,
    #[serde(rename = "cpu.usage")]
    pub cpu_usage: bool,
    #[serde(rename = "cpu.clock")]
    pub cpu_clock: bool,
    #[serde(rename = "cpu.temp")]
    pub cpu_temp: bool,
    #[serde(rename = "cpu.voltage")]
    pub cpu_voltage: bool,
    #[serde(rename = "cpu.power")]
    pub cpu_power: bool,
    #[serde(rename = "gpu.model")]
    pub gpu_model: bool,
    #[serde(rename = "gpu.usage")]
    pub gpu_usage: bool,
    #[serde(rename = "gpu.clock")]
    pub gpu_clock: bool,
    #[serde(rename = "gpu.temp")]
    pub gpu_temp: bool,
    #[serde(rename = "gpu.power")]
    pub gpu_power: bool,
    #[serde(rename = "gpu.vram")]
    pub gpu_vram: bool,
    #[serde(rename = "gpu.memClock")]
    pub gpu_mem_clock: bool,
    #[serde(rename = "gpu.fan")]
    pub gpu_fan: bool,
    #[serde(rename = "ram.usage")]
    pub ram_usage: bool,
    #[serde(rename = "ram.percent")]
    pub ram_percent: bool,
    #[serde(rename = "ram.clock")]
    pub ram_clock: bool,
    #[serde(rename = "ram.voltage")]
    pub ram_voltage: bool,
    #[serde(rename = "energy.total")]
    pub energy_total: bool,
    #[serde(rename = "energy.cpu")]
    pub energy_cpu: bool,
    #[serde(rename = "energy.gpu")]
    pub energy_gpu: bool,
    #[serde(rename = "energy.platform")]
    pub energy_platform: bool,
    pub updated: bool,
}

impl Default for HudItems {
    fn default() -> Self {
        Self {
            fps: true,
            cpu_model: true,
            cpu_usage: true,
            cpu_clock: true,
            cpu_temp: true,
            cpu_voltage: true,
            cpu_power: true,
            gpu_model: true,
            gpu_usage: true,
            gpu_clock: true,
            gpu_temp: true,
            gpu_power: true,
            gpu_vram: true,
            gpu_mem_clock: true,
            gpu_fan: true,
            ram_usage: true,
            ram_percent: false,
            ram_clock: false,
            ram_voltage: false,
            energy_total: true,
            energy_cpu: false,
            energy_gpu: false,
            energy_platform: false,
            updated: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct HudConfig {
    pub shortcut: Option<String>,
    pub visible: bool,
    pub width: u32,
    pub scale: HudScale,
    pub background_opacity: u32,
    pub items: HudItems,
}

impl Default for HudConfig {
    fn default() -> Self {
        Self {
            shortcut: Some(HUD_DEFAULT_SHORTCUT.to_owned()),
            visible: false,
            width: HUD_DEFAULT_WIDTH,
            scale: HudScale::Normal,
            background_opacity: HUD_DEFAULT_BACKGROUND_OPACITY,
            items: HudItems::default(),
        }
    }
}

fn modifier_index(part: &str) -> Option<usize> {
    match part.to_ascii_lowercase().as_str() {
        "control" | "ctrl" | "commandorcontrol" | "cmdorctrl" => Some(0),
        "alt" | "option" => Some(1),
        "shift" => Some(2),
        "super" | "meta" | "command" | "cmd" => Some(3),
        _ => None,
    }
}

fn normalize_shortcut_key(raw: &str) -> Option<String> {
    if raw == " " {
        return Some("Space".to_owned());
    }
    let part = raw.trim();
    if part.is_empty() {
        return None;
    }
    let chars: Vec<char> = part.chars().collect();
    if chars.len() == 1 {
        let ch = chars[0];
        if ch.is_ascii_alphabetic() {
            return Some(ch.to_ascii_uppercase().to_string());
        }
        if ch.is_ascii_digit() {
            return Some(ch.to_string());
        }
    }
    let lower = part.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix('f') {
        if !rest.is_empty() && !rest.starts_with('0') && rest.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(number) = rest.parse::<u32>() {
                if (1..=24).contains(&number) {
                    return Some(format!("F{number}"));
                }
            }
        }
    }
    let named = match lower.as_str() {
        "space" => "Space",
        "tab" => "Tab",
        "enter" => "Enter",
        "return" => "Enter",
        "escape" | "esc" => "Esc",
        "backspace" => "Backspace",
        "delete" => "Delete",
        "insert" => "Insert",
        "home" => "Home",
        "end" => "End",
        "pageup" => "PageUp",
        "pagedown" => "PageDown",
        "up" => "Up",
        "down" => "Down",
        "left" => "Left",
        "right" => "Right",
        "arrowup" => "Up",
        "arrowdown" => "Down",
        "arrowleft" => "Left",
        "arrowright" => "Right",
        "printscreen" => "PrintScreen",
        "pause" => "Pause",
        _ => return None,
    };
    Some(named.to_owned())
}

/// Valida/normaliza um accelerator no formato canônico (`Control+Alt+K`).
/// Exige ao menos um modificador; qualquer entrada inválida retorna `None`.
pub fn normalize_accelerator(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || char_len(trimmed) > HUD_MAX_SHORTCUT_LENGTH {
        return None;
    }
    let parts: Vec<&str> = trimmed
        .split('+')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() < 2 || parts.len() > 5 {
        return None;
    }
    let mut modifiers = [false; 4];
    let mut key: Option<String> = None;
    for part in parts {
        if let Some(index) = modifier_index(part) {
            if modifiers[index] {
                return None;
            }
            modifiers[index] = true;
            continue;
        }
        if key.is_some() {
            return None;
        }
        key = Some(normalize_shortcut_key(part)?);
    }
    if modifiers.iter().all(|active| !active) {
        return None;
    }
    let key = key?;
    let mut out: Vec<&str> = Vec::with_capacity(5);
    for (index, name) in ["Control", "Alt", "Shift", "Super"].iter().enumerate() {
        if modifiers[index] {
            out.push(name);
        }
    }
    out.push(key.as_str());
    Some(out.join("+"))
}

pub fn normalize_hud_width(input: &Value) -> u32 {
    let Some(number) = input.as_f64().filter(|value| value.is_finite()) else {
        return HUD_DEFAULT_WIDTH;
    };
    let stepped = (number / HUD_WIDTH_STEP as f64).round() * HUD_WIDTH_STEP as f64;
    stepped.clamp(HUD_WIDTH_MIN as f64, HUD_WIDTH_MAX as f64) as u32
}

pub fn normalize_hud_background_opacity(input: &Value) -> u32 {
    let Some(number) = input.as_f64().filter(|value| value.is_finite()) else {
        return HUD_DEFAULT_BACKGROUND_OPACITY;
    };
    let stepped = (number / 5.0).round() * 5.0;
    stepped.clamp(0.0, 100.0) as u32
}

pub fn normalize_hud_items(input: &Value) -> HudItems {
    let mut items = HudItems::default();
    let Some(raw) = input.as_object() else {
        return items;
    };
    fn set(raw: &Map<String, Value>, key: &str, slot: &mut bool) {
        if let Some(value) = raw.get(key).and_then(Value::as_bool) {
            *slot = value;
        }
    }
    set(raw, "fps", &mut items.fps);
    set(raw, "cpu.model", &mut items.cpu_model);
    set(raw, "cpu.usage", &mut items.cpu_usage);
    set(raw, "cpu.clock", &mut items.cpu_clock);
    set(raw, "cpu.temp", &mut items.cpu_temp);
    set(raw, "cpu.voltage", &mut items.cpu_voltage);
    set(raw, "cpu.power", &mut items.cpu_power);
    set(raw, "gpu.model", &mut items.gpu_model);
    set(raw, "gpu.usage", &mut items.gpu_usage);
    set(raw, "gpu.clock", &mut items.gpu_clock);
    set(raw, "gpu.temp", &mut items.gpu_temp);
    set(raw, "gpu.power", &mut items.gpu_power);
    set(raw, "gpu.vram", &mut items.gpu_vram);
    set(raw, "gpu.memClock", &mut items.gpu_mem_clock);
    set(raw, "gpu.fan", &mut items.gpu_fan);
    set(raw, "ram.usage", &mut items.ram_usage);
    set(raw, "ram.percent", &mut items.ram_percent);
    set(raw, "ram.clock", &mut items.ram_clock);
    set(raw, "ram.voltage", &mut items.ram_voltage);
    set(raw, "energy.total", &mut items.energy_total);
    set(raw, "energy.cpu", &mut items.energy_cpu);
    set(raw, "energy.gpu", &mut items.energy_gpu);
    set(raw, "energy.platform", &mut items.energy_platform);
    set(raw, "updated", &mut items.updated);
    items
}

pub fn normalize_hud_config(input: &Value) -> HudConfig {
    let raw = input.as_object();
    let shortcut = match raw.and_then(|obj| obj.get("shortcut")) {
        Some(Value::Null) => None,
        Some(Value::String(value)) => {
            Some(normalize_accelerator(value).unwrap_or_else(|| HUD_DEFAULT_SHORTCUT.to_owned()))
        }
        _ => Some(HUD_DEFAULT_SHORTCUT.to_owned()),
    };
    let visible = raw
        .and_then(|obj| obj.get("visible"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let width = raw
        .and_then(|obj| obj.get("width"))
        .map(normalize_hud_width)
        .unwrap_or(HUD_DEFAULT_WIDTH);
    let scale = raw
        .and_then(|obj| obj.get("scale"))
        .and_then(Value::as_str)
        .and_then(HudScale::parse)
        .unwrap_or(HudScale::Normal);
    let background_opacity = raw
        .and_then(|obj| obj.get("backgroundOpacity"))
        .map(normalize_hud_background_opacity)
        .unwrap_or(HUD_DEFAULT_BACKGROUND_OPACITY);
    let items = raw
        .and_then(|obj| obj.get("items"))
        .map(normalize_hud_items)
        .unwrap_or_default();
    HudConfig {
        shortcut,
        visible,
        width,
        scale,
        background_opacity,
        items,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ShortcutPrefs {
    pub big_picture: Option<String>,
    pub modo_foco: Option<String>,
}

fn normalize_binding(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) if text.is_empty() => None,
        Some(Value::String(text)) => normalize_accelerator(text),
        _ => None,
    }
}

pub fn normalize_shortcut_prefs(input: &Value) -> ShortcutPrefs {
    let Some(raw) = input.as_object() else {
        return ShortcutPrefs::default();
    };
    ShortcutPrefs {
        big_picture: normalize_binding(raw.get("bigPicture")),
        modo_foco: normalize_binding(raw.get("modoFoco")),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FocusModeConfig {
    pub ativo: bool,
    pub sair_no_fim_do_jogo: bool,
}

impl Default for FocusModeConfig {
    fn default() -> Self {
        Self {
            ativo: false,
            sair_no_fim_do_jogo: true,
        }
    }
}

pub fn normalize_focus_mode_config(input: &Value) -> FocusModeConfig {
    let raw = input.as_object();
    FocusModeConfig {
        ativo: raw
            .and_then(|obj| obj.get("ativo"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        sair_no_fim_do_jogo: raw
            .and_then(|obj| obj.get("sairNoFimDoJogo"))
            .and_then(Value::as_bool)
            .unwrap_or(true),
    }
}

// ── Big Picture, Chat e suspensão durante o jogo ─────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BigPicturePrefs {
    pub monitor_id: Option<String>,
    pub hud_button: Option<u32>,
    pub sounds: bool,
}

impl Default for BigPicturePrefs {
    fn default() -> Self {
        Self {
            monitor_id: None,
            hud_button: Some(BIG_PICTURE_DEFAULT_HUD_BUTTON),
            sounds: true,
        }
    }
}

pub(crate) fn is_monitor_id(value: &str) -> bool {
    if char_len(value) > 32 {
        return false;
    }
    let digits = value.strip_prefix('-').unwrap_or(value);
    (1..=20).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
}

pub fn normalize_big_picture_prefs(input: &Value) -> BigPicturePrefs {
    let raw = input.as_object();
    let monitor_id = raw
        .and_then(|obj| obj.get("monitorId"))
        .and_then(Value::as_str)
        .filter(|value| is_monitor_id(value))
        .map(str::to_owned);
    let hud_button = match raw.and_then(|obj| obj.get("hudButton")) {
        None => Some(BIG_PICTURE_DEFAULT_HUD_BUTTON),
        Some(Value::Null) => None,
        Some(value) => match value.as_f64() {
            Some(number)
                if number.is_finite()
                    && number.fract() == 0.0
                    && (0.0..=BIG_PICTURE_MAX_HUD_BUTTON as f64).contains(&number) =>
            {
                Some(number as u32)
            }
            _ => Some(BIG_PICTURE_DEFAULT_HUD_BUTTON),
        },
    };
    let sounds = raw
        .and_then(|obj| obj.get("sounds"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    BigPicturePrefs {
        monitor_id,
        hud_button,
        sounds,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WhatsAppPrefs {
    pub enabled: bool,
    pub sound: bool,
    pub muted: bool,
}

impl Default for WhatsAppPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            sound: true,
            muted: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChatPrefs {
    pub last_path: String,
    pub ad_block: bool,
    pub whatsapp: WhatsAppPrefs,
}

impl Default for ChatPrefs {
    fn default() -> Self {
        Self {
            last_path: String::new(),
            ad_block: true,
            whatsapp: WhatsAppPrefs::default(),
        }
    }
}

/// Extrai o pathname validado da última sala do Chat: só https no host exato
/// do Go Live, sem query/hash, sem fluxos de login/OAuth/convite.
pub fn normalize_chat_last_path(value: Option<&Value>) -> String {
    let Some(raw) = value.and_then(Value::as_str) else {
        return String::new();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\\') {
        return String::new();
    }
    let Some(path_part) = extract_chat_path(trimmed) else {
        return String::new();
    };
    let Some(path) = normalize_path_segments(path_part) else {
        return String::new();
    };
    if path.is_empty() || path == "/" || char_len(&path) > CHAT_LAST_PATH_MAX_LENGTH {
        return String::new();
    }
    let first_segment = path
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if CHAT_BLOCKED_SEGMENTS.contains(&first_segment.as_str()) {
        return String::new();
    }
    path
}

fn find_scheme_separator(input: &str) -> Option<usize> {
    let bytes = input.as_bytes();
    let first = *bytes.first()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b':' {
            return Some(index);
        }
        if !(byte.is_ascii_alphanumeric() || matches!(*byte, b'+' | b'-' | b'.')) {
            return None;
        }
    }
    None
}

fn split_authority_path(after_slashes: &str) -> Option<&str> {
    let authority_end = after_slashes
        .find(['/', '?', '#'])
        .unwrap_or(after_slashes.len());
    let authority = &after_slashes[..authority_end];
    let host = authority.strip_suffix(":443").unwrap_or(authority);
    if !host.eq_ignore_ascii_case(CHAT_HOST) {
        return None;
    }
    let rest = &after_slashes[authority_end..];
    if rest.is_empty() || rest.starts_with('?') || rest.starts_with('#') {
        Some("/")
    } else {
        Some(rest)
    }
}

fn extract_chat_path(input: &str) -> Option<&str> {
    let rest = if let Some(separator) = find_scheme_separator(input) {
        let scheme = &input[..separator];
        if !scheme.eq_ignore_ascii_case("https") {
            return None;
        }
        let after_colon = input.get(separator + 1..)?;
        let after_slashes = after_colon.strip_prefix("//")?;
        split_authority_path(after_slashes)?
    } else if let Some(after_slashes) = input.strip_prefix("//") {
        split_authority_path(after_slashes)?
    } else {
        input
    };
    let end = rest.find(['?', '#']).unwrap_or(rest.len());
    Some(&rest[..end])
}

fn normalize_path_segments(path: &str) -> Option<String> {
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    if segments.is_empty() {
        return Some("/".to_owned());
    }
    let mut out = String::new();
    for segment in segments {
        out.push('/');
        out.push_str(segment);
    }
    Some(out)
}

pub fn normalize_whatsapp_prefs(input: Option<&Value>) -> WhatsAppPrefs {
    let Some(raw) = input.and_then(Value::as_object) else {
        return WhatsAppPrefs::default();
    };
    WhatsAppPrefs {
        enabled: raw.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        sound: raw.get("sound").and_then(Value::as_bool).unwrap_or(true),
        muted: raw.get("muted").and_then(Value::as_bool).unwrap_or(false),
    }
}

pub fn normalize_chat_prefs(input: &Value) -> ChatPrefs {
    let Some(raw) = input.as_object() else {
        return ChatPrefs::default();
    };
    ChatPrefs {
        last_path: normalize_chat_last_path(raw.get("lastPath")),
        // Só um `false` booleano desliga; ausência/lixo mantém o padrão ligado.
        ad_block: raw.get("adBlock") != Some(&Value::Bool(false)),
        whatsapp: normalize_whatsapp_prefs(raw.get("whatsapp")),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct GameSuspensionPrefs {
    pub enabled: bool,
    pub notify_on_enter: bool,
}

pub fn normalize_game_suspension_prefs(input: &Value) -> GameSuspensionPrefs {
    let Some(raw) = input.as_object() else {
        return GameSuspensionPrefs::default();
    };
    GameSuspensionPrefs {
        enabled: raw.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        notify_on_enter: raw
            .get("notifyOnEnter")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

// ── Saúde (tendência e alertas) ────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaudeNivel {
    Ok,
    Atencao,
    Critico,
    Desconhecido,
}

impl SaudeNivel {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "ok" => Some(Self::Ok),
            "atencao" => Some(Self::Atencao),
            "critico" => Some(Self::Critico),
            "desconhecido" => Some(Self::Desconhecido),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeAmostraVolume {
    pub letra: String,
    pub livre_percent: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeAmostraDisco {
    pub id: String,
    pub saude: SaudeNivel,
    pub desgaste: Option<f64>,
    pub temperatura_c: Option<f64>,
    pub volumes: Vec<SaudeAmostraVolume>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeAmostra {
    pub at: String,
    pub cpu_temp_c: Option<f64>,
    pub gpu_temp_c: Option<f64>,
    pub ram_used_percent: Option<f64>,
    pub discos: Vec<SaudeAmostraDisco>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeAlertaEstado {
    pub ativo: bool,
    pub ultimo_envio: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct SaudeAlertasPrefs {
    pub habilitado: bool,
    pub estados: BTreeMap<String, SaudeAlertaEstado>,
}

fn as_number(value: &Value) -> Option<f64> {
    value.as_f64().filter(|number| number.is_finite())
}

fn as_finite_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(_) => as_number(value),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<f64>().ok().filter(|n| n.is_finite())
        }
        _ => None,
    }
}

fn clamp_percent(value: &Value) -> Option<f64> {
    as_finite_number(value).map(|number| number.clamp(0.0, 100.0))
}

fn normalize_disco_id(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(truncate_chars(trimmed, SAUDE_HISTORY_MAX_ID))
            }
        }
        Value::Number(number) => {
            let as_float = number.as_f64()?;
            if !as_float.is_finite() {
                return None;
            }
            Some(truncate_chars(&number.to_string(), SAUDE_HISTORY_MAX_ID))
        }
        _ => None,
    }
}

fn normalize_volume_letter(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let limited = truncate_chars(trimmed, 8).to_ascii_uppercase();
    let letter = limited.strip_suffix(':').unwrap_or(&limited);
    let mut chars = letter.chars();
    let first = chars.next()?;
    if chars.next().is_some() || !first.is_ascii_uppercase() {
        return None;
    }
    Some(format!("{first}:"))
}

fn normalize_saude_volume(input: &Value) -> Option<SaudeAmostraVolume> {
    let raw = input.as_object()?;
    let letra = normalize_volume_letter(raw.get("letra").and_then(Value::as_str)?)?;
    Some(SaudeAmostraVolume {
        letra,
        livre_percent: raw.get("livrePercent").and_then(clamp_percent),
    })
}

pub fn normalize_saude_amostra(input: &Value) -> Option<SaudeAmostra> {
    let raw = input.as_object()?;
    let raw_at = raw.get("at").and_then(Value::as_str)?;
    let trimmed_at = raw_at.trim();
    let at = truncate_chars(trimmed_at, 40);
    if at.is_empty() {
        return None;
    }
    parse_iso_timestamp_ms(&at)?;

    let mut discos = Vec::new();
    let mut remaining_volumes = SAUDE_HISTORY_MAX_VOLUMES;
    if let Some(items) = raw.get("discos").and_then(Value::as_array) {
        for item in items.iter().take(SAUDE_HISTORY_MAX_DISKS) {
            let Some(disco) = item.as_object() else {
                continue;
            };
            let Some(id) = normalize_disco_id(disco.get("id")) else {
                continue;
            };
            let mut volumes = Vec::new();
            if let Some(volume_items) = disco.get("volumes").and_then(Value::as_array) {
                for volume_item in volume_items {
                    if remaining_volumes == 0 {
                        break;
                    }
                    if let Some(volume) = normalize_saude_volume(volume_item) {
                        volumes.push(volume);
                        remaining_volumes -= 1;
                    }
                }
            }
            discos.push(SaudeAmostraDisco {
                id,
                saude: disco
                    .get("saude")
                    .and_then(Value::as_str)
                    .and_then(SaudeNivel::parse)
                    .unwrap_or(SaudeNivel::Desconhecido),
                desgaste: disco.get("desgaste").and_then(clamp_percent),
                temperatura_c: disco.get("temperaturaC").and_then(as_finite_number),
                volumes,
            });
        }
    }

    Some(SaudeAmostra {
        at,
        cpu_temp_c: raw.get("cpuTempC").and_then(as_finite_number),
        gpu_temp_c: raw.get("gpuTempC").and_then(as_finite_number),
        ram_used_percent: raw.get("ramUsedPercent").and_then(clamp_percent),
        discos,
    })
}

pub fn normalize_saude_history(input: &Value, now_ms_value: i64) -> Vec<SaudeAmostra> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let limit = now_ms_value - SAUDE_HISTORY_MAX_AGE_DAYS * 86_400_000;
    let mut seen = HashSet::new();
    let mut valid = Vec::new();
    for item in items {
        let Some(sample) = normalize_saude_amostra(item) else {
            continue;
        };
        if !seen.insert(sample.at.clone()) {
            continue;
        }
        let Some(timestamp) = parse_iso_timestamp_ms(&sample.at) else {
            continue;
        };
        if timestamp < limit {
            continue;
        }
        valid.push(sample);
        if valid.len() >= SAUDE_HISTORY_MAX_SAMPLES {
            break;
        }
    }
    valid.sort_by(|a, b| {
        let left = parse_iso_timestamp_ms(&a.at).unwrap_or(0);
        let right = parse_iso_timestamp_ms(&b.at).unwrap_or(0);
        right.cmp(&left)
    });
    valid
}

fn normalize_local_date(value: &Value) -> Option<String> {
    let trimmed = value.as_str()?.trim();
    if trimmed.len() != 10 {
        return None;
    }
    parse_iso_timestamp_ms(trimmed)?;
    Some(trimmed.to_owned())
}

pub fn normalize_saude_alertas(input: &Value) -> SaudeAlertasPrefs {
    let Some(raw) = input.as_object() else {
        return SaudeAlertasPrefs::default();
    };
    let mut estados = BTreeMap::new();
    if let Some(estados_raw) = raw.get("estados").and_then(Value::as_object) {
        for tipo in SAUDE_ALERTA_TIPOS {
            let Some(estado) = estados_raw.get(tipo).and_then(Value::as_object) else {
                continue;
            };
            estados.insert(
                tipo.to_owned(),
                SaudeAlertaEstado {
                    ativo: estado
                        .get("ativo")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    ultimo_envio: estado.get("ultimoEnvio").and_then(normalize_local_date),
                },
            );
        }
    }
    SaudeAlertasPrefs {
        habilitado: raw
            .get("habilitado")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        estados,
    }
}

// ── Utilidades de texto/tempo ─────────────────────────────────────────────

fn char_len(text: &str) -> usize {
    text.chars().count()
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn normalize_iso_timestamp(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || char_len(trimmed) > 40 {
        return None;
    }
    parse_iso_timestamp_ms(trimmed)?;
    Some(trimmed.to_owned())
}

fn parse_digits(bytes: &[u8], start: usize, len: usize) -> Option<i64> {
    let slice = bytes.get(start..start + len)?;
    if !slice.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let mut value = 0i64;
    for byte in slice {
        value = value * 10 + i64::from(byte - b'0');
    }
    Some(value)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

/// Interpreta `YYYY-MM-DD` (UTC) ou `YYYY-MM-DDTHH:MM:SS(.fff)?(Z|±HH:MM)` em epoch ms.
pub fn parse_iso_timestamp_ms(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.is_empty() || text.len() > 40 {
        return None;
    }
    let bytes = text.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let year = parse_digits(bytes, 0, 4)?;
    if bytes.get(4) != Some(&b'-') {
        return None;
    }
    let month = parse_digits(bytes, 5, 2)?;
    if bytes.get(7) != Some(&b'-') {
        return None;
    }
    let day = parse_digits(bytes, 8, 2)?;
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year, month) {
        return None;
    }
    let mut hour = 0i64;
    let mut minute = 0i64;
    let mut second = 0i64;
    let mut millis = 0i64;
    let mut offset_minutes = 0i64;
    if bytes.len() > 10 {
        if bytes.get(10) != Some(&b'T') && bytes.get(10) != Some(&b' ') {
            return None;
        }
        if bytes.len() < 19 {
            return None;
        }
        hour = parse_digits(bytes, 11, 2)?;
        if bytes.get(13) != Some(&b':') {
            return None;
        }
        minute = parse_digits(bytes, 14, 2)?;
        if bytes.get(16) != Some(&b':') {
            return None;
        }
        second = parse_digits(bytes, 17, 2)?;
        if hour > 23 || minute > 59 || second > 59 {
            return None;
        }
        let mut index = 19;
        if bytes.get(index) == Some(&b'.') {
            index += 1;
            let start = index;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
            }
            if index == start {
                return None;
            }
            let mut value = 0i64;
            for (position, byte) in bytes[start..index].iter().take(3).enumerate() {
                value += i64::from(byte - b'0') * 10i64.pow(2 - position as u32);
            }
            millis = value;
        }
        match bytes.get(index) {
            Some(b'Z') | Some(b'z') => {
                index += 1;
            }
            Some(sign @ (b'+' | b'-')) => {
                let sign_value = if *sign == b'+' { 1 } else { -1 };
                if index + 6 > bytes.len() {
                    return None;
                }
                let offset_hour = parse_digits(bytes, index + 1, 2)?;
                if bytes.get(index + 3) != Some(&b':') {
                    return None;
                }
                let offset_min = parse_digits(bytes, index + 4, 2)?;
                if offset_hour > 23 || offset_min > 59 {
                    return None;
                }
                offset_minutes = sign_value * (offset_hour * 60 + offset_min);
                index += 6;
            }
            None => {}
            _ => return None,
        }
        if index != bytes.len() {
            return None;
        }
    }
    let days = days_from_civil(year, month, day);
    Some(
        days * 86_400_000 + (hour * 3_600 + minute * 60 + second) * 1_000 + millis
            - offset_minutes * 60_000,
    )
}

/// Epoch atual em milissegundos (UTC); usado para poda do histórico de saúde.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// ISO 8601 UTC atual (ex.: `2026-12-16T12:34:56.789Z`), sem dependência externa.
pub fn now_iso8601_utc() -> String {
    format_iso_utc(now_ms())
}

fn format_iso_utc(ms: i64) -> String {
    let total_secs = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let days = total_secs.div_euclid(86_400);
    let rem = total_secs.rem_euclid(86_400);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}
