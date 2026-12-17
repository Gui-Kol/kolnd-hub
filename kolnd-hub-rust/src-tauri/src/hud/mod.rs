//! HUD FPS do Kolnd Hub (Task 13): integração com o motor PresentMon
//! **embarcado** em `resources/fps` (nunca baixado em runtime), leitura do
//! sink `latest.json` do agente elevado, validação dos estados/leituras e
//! configuração do HUD (atalho, visibilidade, largura, escala, opacidade)
//! persistida na chave `hud` do store.
//!
//! Regra central (mesma do Electron): um número de FPS SÓ existe com
//! `state === "live"`; qualquer outro estado é `—` + motivo curto.
//!
//! Sem telemetria: nada sai da máquina e nenhum conteúdo do sink é logado.

#![allow(dead_code)]

pub mod hotkey;

use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::logger;
use crate::store::{ConfigKey, ConfigStore};
use crate::store_schema::{
    normalize_accelerator, normalize_hud_background_opacity, normalize_hud_width,
    parse_iso_timestamp_ms, HudConfig, HudScale,
};
use crate::system::now_iso;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const PRESENTMON_VERSION: &str = "2.6.0";
pub const PRESENTMON_FILE: &str = "PresentMon-2.6.0-x64.exe";
pub const PRESENTMON_SHA256: &str =
    "B2A706BC6AD475749E3B7E3409263AA1E6906D45BDCF993F6DBC0F660188F1AF";
pub const PRESENTMON_SIZE: u64 = 980_320;

pub const FPS_WINDOW_MS: u64 = 1_000;
pub const FPS_SINK_STALE_MS: i64 = 3_000;
pub const FPS_READ_MAX_BYTES: u64 = 64 * 1024;
pub const FPS_MAX_PIDS: usize = 64;
pub const FPS_MAX_FPS: f64 = 1_000.0;
pub const FPS_MAX_FRAMETIME_MS: f64 = 1_000.0;
pub const FPS_MAX_PROCESS_NAME_LENGTH: usize = 260;

pub const HUD_SCALES: [&str; 3] = ["compacta", "normal", "grande"];
pub const HUD_PATCH_KEYS: [&str; 5] =
    ["shortcut", "visible", "width", "scale", "backgroundOpacity"];

/// Leitura da faixa de FPS (contrato compartilhado com o renderer).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudFpsReading {
    pub state: String,
    pub fps: Option<f64>,
    pub frametime_ms: Option<f64>,
    pub process_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudStatus {
    pub config: HudConfig,
    /// `true` quando o executável do PresentMon embutido está presente no
    /// tamanho esperado (nunca baixamos o motor em runtime).
    pub engine_bundled: bool,
    pub fps: HudFpsReading,
    pub shortcut_registered: bool,
}

/// Leitura neutra (`—`) com motivo opcional; nunca carrega número.
pub fn reading_with_reason(state: &str, reason: Option<&str>) -> HudFpsReading {
    HudFpsReading {
        state: state.to_owned(),
        fps: None,
        frametime_ms: None,
        process_name: None,
        reason: reason.map(str::to_owned),
    }
}

/// Caminho do executável PresentMon embarcado em `resources/fps`.
pub fn resolve_bundled_presentmon(resources_dir: &Path) -> PathBuf {
    resources_dir.join("fps").join(PRESENTMON_FILE)
}

/// `true` somente para arquivo comum com o tamanho pinado do PresentMon.
pub fn is_presentmon_binary(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() == PRESENTMON_SIZE)
        .unwrap_or(false)
}

/// Raiz `%ProgramData%\Kolnd Hub\capture`.
pub fn resolve_capture_dir(program_data_dir: &Path) -> PathBuf {
    program_data_dir.join("Kolnd Hub").join("capture")
}

/// `%ProgramData%` (fallback `C:\ProgramData`).
pub fn default_program_data_dir() -> PathBuf {
    std::env::var_os("ProgramData")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:\\ProgramData"))
}

/// Caminho do sink `latest.json`.
pub fn sink_path(capture_dir: &Path) -> PathBuf {
    capture_dir.join("latest.json")
}

/// Heartbeat do Hub em `%APPDATA%\kolnd-hub\fps\heartbeat`.
pub fn resolve_heartbeat_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("fps").join("heartbeat")
}

/// Escreve o heartbeat (best-effort; o agente para após ~5 s sem ele).
pub fn write_heartbeat(path: &Path) -> bool {
    let Some(parent) = path.parent() else {
        return false;
    };
    if fs::create_dir_all(parent).is_err() {
        return false;
    }
    let temp = parent.join(format!("heartbeat-{}.tmp", std::process::id()));
    let ok = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(now_iso().as_bytes())?;
        file.flush()?;
        fs::rename(&temp, path)
    })()
    .is_ok();
    if !ok {
        let _ = fs::remove_file(&temp);
    }
    ok
}

fn finite_positive(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite() && *number > 0.0)
}

/// Converte uma amostra por PID do sink em FPS/frametime plausíveis.
fn sample_fps(
    presents: Option<f64>,
    frametime_ms: Option<f64>,
    window_ms: f64,
) -> Option<(f64, f64)> {
    let frametime = frametime_ms.filter(|value| *value > 0.0 && *value <= FPS_MAX_FRAMETIME_MS);
    if let Some(frametime) = frametime {
        let fps = 1000.0 / frametime;
        if fps > 0.0 && fps <= FPS_MAX_FPS {
            return Some(((fps * 100.0).round() / 100.0, frametime));
        }
    }
    let presents = presents?;
    if window_ms <= 0.0 {
        return None;
    }
    let fps = presents * 1000.0 / window_ms;
    if fps > 0.0 && fps <= FPS_MAX_FPS {
        Some(((fps * 100.0).round() / 100.0, 1000.0 / fps))
    } else {
        None
    }
}

/// Interpreta o `latest.json` do sink (schema 2) em uma leitura de FPS.
/// Qualquer dado inválido/desatualizado vira estado neutro, nunca número.
pub fn parse_sink(raw: &str, now_ms_value: i64) -> HudFpsReading {
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return reading_with_reason("warming", Some("warming"));
    };
    let Some(map) = parsed.as_object() else {
        return reading_with_reason("warming", Some("warming"));
    };
    if map.get("schema").and_then(Value::as_u64) != Some(2) {
        return reading_with_reason("outdated", Some("outdated"));
    }
    let Some(timestamp) = map.get("timestamp").and_then(Value::as_str) else {
        return reading_with_reason("warming", Some("warming"));
    };
    let Some(sink_ms) = parse_iso_timestamp_ms(timestamp) else {
        return reading_with_reason("warming", Some("warming"));
    };
    if now_ms_value.saturating_sub(sink_ms) > FPS_SINK_STALE_MS {
        return reading_with_reason("unavailable", Some("stale"));
    }
    let foreground_pid = map
        .get("foregroundPid")
        .and_then(Value::as_u64)
        .filter(|pid| *pid > 0);
    let Some(foreground_pid) = foreground_pid else {
        return reading_with_reason("no-target", Some("no-foreground"));
    };
    let window_ms = map
        .get("windowMs")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(FPS_WINDOW_MS as f64);
    let Some(pids) = map.get("pids").and_then(Value::as_array) else {
        return reading_with_reason("no-presents", Some("no-presents"));
    };
    for sample in pids.iter().take(FPS_MAX_PIDS) {
        let Some(sample_map) = sample.as_object() else {
            continue;
        };
        let pid = sample_map.get("pid").and_then(Value::as_u64).unwrap_or(0);
        if pid != foreground_pid {
            continue;
        }
        let presents = sample_map
            .get("presents")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value > 0.0);
        let frametime = sample_map
            .get("frametimeMs")
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite() && *value > 0.0);
        let Some((fps, frametime_ms)) = sample_fps(presents, frametime, window_ms) else {
            return reading_with_reason("no-presents", Some("no-presents"));
        };
        let raw_name = sample_map
            .get("name")
            .and_then(Value::as_str)
            .or_else(|| {
                if sample_map.get("name").is_none() {
                    map.get("foregroundName").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .map(str::trim)
            .filter(|name| {
                !name.is_empty()
                    && name.chars().count() <= FPS_MAX_PROCESS_NAME_LENGTH
                    && !name.chars().any(char::is_control)
            })
            .unwrap_or("Processo");
        return HudFpsReading {
            state: "live".to_owned(),
            fps: Some(fps),
            frametime_ms: Some(frametime_ms),
            process_name: Some(raw_name.to_owned()),
            reason: None,
        };
    }
    reading_with_reason("no-presents", Some("no-presents"))
}

/// Lê o sink do agente; ausente → `not-activated`, inválido → `warming`.
pub fn read_fps(sink: &Path, now_ms_value: i64) -> HudFpsReading {
    let Ok(metadata) = fs::metadata(sink) else {
        return reading_with_reason("not-activated", Some("not-activated"));
    };
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > FPS_READ_MAX_BYTES {
        return reading_with_reason("warming", Some("warming"));
    }
    match fs::read_to_string(sink) {
        Ok(raw) => parse_sink(&raw, now_ms_value),
        Err(_) => reading_with_reason("warming", Some("warming")),
    }
}

/// Status completo do HUD (config + motor embutido + leitura + atalho).
pub fn build_status(
    config: HudConfig,
    engine_bundled: bool,
    sink: &Path,
    now_ms_value: i64,
    shortcut_registered: bool,
) -> HudStatus {
    HudStatus {
        config,
        engine_bundled,
        fps: read_fps(sink, now_ms_value),
        shortcut_registered,
    }
}

/// Valida o patch de configuração do HUD (objeto estrito com campos conhecidos).
/// Devolve somente os campos validados/normalizados para mesclar na config.
pub fn validate_hud_patch(payload: &Value) -> Result<Map<String, Value>, ValidationError> {
    let map = validate_strict_object(payload, "payload", &HUD_PATCH_KEYS, &[])?;
    if map.is_empty() {
        return Err(ValidationError::invalid_format("payload"));
    }
    let mut out = Map::new();
    if let Some(value) = map.get("shortcut") {
        match value {
            Value::Null => {
                out.insert("shortcut".to_owned(), Value::Null);
            }
            Value::String(raw) => {
                let normalized = normalize_accelerator(raw)
                    .ok_or_else(|| ValidationError::invalid_format("shortcut"))?;
                out.insert("shortcut".to_owned(), Value::String(normalized));
            }
            _ => return Err(ValidationError::invalid_type("shortcut")),
        }
    }
    if let Some(value) = map.get("visible") {
        let visible = validate_bool(value, "visible")?;
        out.insert("visible".to_owned(), Value::Bool(visible));
    }
    if let Some(value) = map.get("width") {
        if !value.is_finite_number() {
            return Err(ValidationError::invalid_type("width"));
        }
        let width = normalize_hud_width(value);
        out.insert("width".to_owned(), Value::from(width));
    }
    if let Some(value) = map.get("scale") {
        let raw = value
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("scale"))?;
        if !HUD_SCALES.contains(&raw) {
            return Err(ValidationError::not_allowed("scale"));
        }
        out.insert("scale".to_owned(), Value::String(raw.to_owned()));
    }
    if let Some(value) = map.get("backgroundOpacity") {
        if !value.is_finite_number() {
            return Err(ValidationError::invalid_type("backgroundOpacity"));
        }
        let opacity = normalize_hud_background_opacity(value);
        out.insert("backgroundOpacity".to_owned(), Value::from(opacity));
    }
    Ok(out)
}

trait FiniteNumber {
    fn is_finite_number(&self) -> bool;
}

impl FiniteNumber for Value {
    fn is_finite_number(&self) -> bool {
        self.as_f64().is_some_and(f64::is_finite)
    }
}

/// Mescla o patch validado na configuração atual, devolvendo o valor da chave
/// `hud` pronto para o store (que ainda normaliza tudo).
pub fn merge_hud_config(current: &HudConfig, patch: &Map<String, Value>) -> Value {
    let mut value = serde_json::to_value(current).unwrap_or_else(|_| Value::Object(Map::new()));
    if let Value::Object(map) = &mut value {
        for (key, entry) in patch {
            map.insert(key.clone(), entry.clone());
        }
    }
    value
}

/// Aplica o patch validado no store (`hud`) e devolve a configuração normalizada.
pub fn update_hud_config(
    store: &ConfigStore,
    patch: &Map<String, Value>,
) -> Result<HudConfig, String> {
    let current = store.snapshot().hud;
    let mut merged = serde_json::to_value(&current).unwrap_or_else(|_| Value::Object(Map::new()));
    if let Value::Object(map) = &mut merged {
        for (key, entry) in patch {
            map.insert(key.clone(), entry.clone());
        }
    }
    let updated = store
        .set_key(ConfigKey::Hud, &merged)
        .map_err(|_| "Não foi possível salvar a configuração do HUD.".to_owned())?;
    logger::info("system", "hud: configuração atualizada");
    Ok(updated.hud)
}

/// Escala serde do HUD a partir do texto canônico.
pub fn scale_from_str(raw: &str) -> Option<HudScale> {
    match raw {
        "compacta" => Some(HudScale::Compacta),
        "normal" => Some(HudScale::Normal),
        "grande" => Some(HudScale::Grande),
        _ => None,
    }
}

// Testes co-localizados (sink, estados, patch e persistência).
#[cfg(test)]
#[path = "hud.test.rs"]
mod tests;
