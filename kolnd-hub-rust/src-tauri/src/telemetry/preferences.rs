//! Preferências de telemetria do Rust.
//!
//! Persistidas em arquivo próprio `%APPDATA%\kolnd-hub\telemetry.json` (fora
//! do ConfigStore), com escrita atômica (temporário na mesma pasta + flush +
//! sync_all + rename). O `apiKey` nunca faz parte da visão pública enviada ao
//! renderer — só `enabled`, `endpoint` e `installationId`.
//!
//! Normalização espelha `kolnd-hub/src/shared/telemetry.ts`: endpoint só
//! `https://script.google.com/macros/s/<token>/exec` sem credenciais/porta/
//! hash; API key com 32–256 caracteres de `[A-Za-z0-9+/_=-]`; `installationId`
//! UUID v4 em minúsculas; `enabled` só fica `true` quando os três existem.

#![allow(dead_code)]

use crate::logger;
use crate::store_schema::{now_iso8601_utc, parse_iso_timestamp_ms};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

pub const TELEMETRY_FILE_NAME: &str = "telemetry.json";
pub const TELEMETRY_ENDPOINT_MAX_LENGTH: usize = 500;
pub const TELEMETRY_API_KEY_MIN_LENGTH: usize = 32;
pub const TELEMETRY_API_KEY_MAX_LENGTH: usize = 256;
pub const TELEMETRY_ENDPOINT_HOST: &str = "script.google.com";

/// Mensagem fixa de preferências inválidas (mesmo texto do Electron).
pub const MSG_INVALID_PREFERENCES: &str = "Preferências inválidas.";
/// Mensagem fixa de falha ao gravar o arquivo local.
pub const MSG_SAVE_PREFERENCES_FAILED: &str = "Não foi possível salvar as preferências.";
/// Mensagem fixa ao tentar ativar sem endpoint/chave.
pub const MSG_ENABLE_REQUIRES_CONFIG: &str = "Configure endpoint e chave antes de ativar.";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TelemetryPreferences {
    pub enabled: bool,
    pub endpoint: String,
    pub api_key: String,
    pub installation_id: String,
}

/// Visão pública (sem `apiKey`): é o contrato do `telemetry:get-preferences`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicTelemetryPreferences {
    pub enabled: bool,
    pub endpoint: String,
    pub installation_id: String,
}

/// Patch parcial já validado de `telemetry:set-preferences`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TelemetryPrefsPatch {
    pub enabled: Option<bool>,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
}

/// `true` se a string é um UUID v4 (com hífens, versão 4 e variante 8/9/a/b).
pub fn is_uuid_v4(raw: &str) -> bool {
    if raw.len() != 36 {
        return false;
    }
    for (index, byte) in raw.bytes().enumerate() {
        match index {
            8 | 13 | 18 | 23 => {
                if byte != b'-' {
                    return false;
                }
            }
            14 => {
                if byte != b'4' {
                    return false;
                }
            }
            19 => {
                if !matches!(byte, b'8' | b'9' | b'a' | b'b' | b'A' | b'B') {
                    return false;
                }
            }
            _ => {
                if !byte.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    true
}

fn format_uuid_v4(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

fn system_random_bytes(buffer: &mut [u8]) -> bool {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn SystemFunction036(pbBuffer: *mut c_void, cbBuffer: u32) -> u8;
        }
        // SAFETY: `buffer` é um bloco válido de memória com o tamanho informado.
        let ok = unsafe {
            SystemFunction036(
                buffer.as_mut_ptr().cast::<c_void>(),
                u32::try_from(buffer.len()).unwrap_or(0),
            )
        };
        ok != 0
    }
    #[cfg(not(windows))]
    {
        let _ = buffer;
        false
    }
}

fn pseudo_random_bytes(buffer: &mut [u8]) {
    static FALLBACK_COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let mut state = nanos
        ^ (u64::from(std::process::id()) << 32)
        ^ FALLBACK_COUNTER.fetch_add(0x9E37_79B9_7F4A_7C15, Ordering::Relaxed);
    for chunk in buffer.chunks_mut(8) {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut mixed = state;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        mixed ^= mixed >> 31;
        let bytes = mixed.to_le_bytes();
        for (slot, value) in chunk.iter_mut().zip(bytes) {
            *slot = value;
        }
    }
}

/// Gera um UUID v4. No Windows usa `SystemFunction036` (RtlGenRandom); sem
/// essa fonte cai para um gerador pseudoaleatório com tempo/PID/contador.
pub fn generate_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    if !system_random_bytes(&mut bytes) {
        pseudo_random_bytes(&mut bytes);
    }
    format_uuid_v4(bytes)
}

/// `A-Za-z0-9+/_=-` (mesma allowlist do `normalizeTelemetryApiKey`).
fn is_api_key_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'_' | b'=' | b'-')
}

/// Chave de API: 32–256 caracteres após `trim`, só da allowlist.
pub fn normalize_api_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() < TELEMETRY_API_KEY_MIN_LENGTH
        || trimmed.len() > TELEMETRY_API_KEY_MAX_LENGTH
        || !trimmed.bytes().all(is_api_key_byte)
    {
        return None;
    }
    Some(trimmed.to_owned())
}

/// Endpoint: HTTPS em `script.google.com` com caminho
/// `/macros/s/<10+ [A-Za-z0-9_-]>/exec`, sem usuário/senha/porta/hash.
pub fn normalize_endpoint(raw: &str) -> Option<String> {
    if raw.len() > TELEMETRY_ENDPOINT_MAX_LENGTH {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.chars().any(char::is_control) || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &trimmed[8..]
    } else {
        return None;
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if !authority.eq_ignore_ascii_case(TELEMETRY_ENDPOINT_HOST) {
        // Usuário/senha, porta, host parecido ou subdomínio: tudo recusado.
        return None;
    }
    let tail = &rest[authority_end..];
    if tail.contains('#') {
        return None;
    }
    let (path, query) = match tail.find('?') {
        Some(index) => (&tail[..index], Some(&tail[index..])),
        None => (tail, None),
    };
    let prefix = "/macros/s/";
    let suffix = "/exec";
    let inner = path.strip_prefix(prefix)?.strip_suffix(suffix)?;
    if inner.len() < 10
        || inner
            .bytes()
            .any(|byte| !(byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')))
    {
        return None;
    }
    let mut normalized = format!("https://{TELEMETRY_ENDPOINT_HOST}{path}");
    if let Some(query) = query {
        normalized.push_str(query);
    }
    Some(normalized)
}

/// Normaliza o timestamp ISO-8601 estrito (`Z`, até 3 casas de milissegundo)
/// e devolve no formato canônico com milissegundos de 3 dígitos.
pub fn normalize_iso_timestamp(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 30 || !raw.is_ascii() {
        return None;
    }
    let bytes = raw.as_bytes();
    if bytes.len() < 20 || bytes[10] != b'T' {
        return None;
    }
    let fraction: Option<&str> = if bytes[19] == b'Z' {
        if bytes.len() != 20 {
            return None;
        }
        None
    } else {
        if bytes[19] != b'.' || !matches!(bytes.len(), 21..=24) || bytes.last() != Some(&b'Z') {
            return None;
        }
        // `.` + 1..=3 dígitos + `Z` → tamanhos 22..=24.
        if bytes.len() < 22 {
            return None;
        }
        Some(&raw[20..raw.len() - 1])
    };
    let fraction_len = fraction.map(str::len).unwrap_or(0);
    if fraction_len > 3 {
        return None;
    }
    let digits_at = |start: usize, len: usize| -> bool {
        bytes[start..start + len]
            .iter()
            .all(|byte| byte.is_ascii_digit())
    };
    if !(digits_at(0, 4)
        && bytes[4] == b'-'
        && digits_at(5, 2)
        && bytes[7] == b'-'
        && digits_at(8, 2)
        && digits_at(11, 2)
        && bytes[13] == b':'
        && digits_at(14, 2)
        && bytes[16] == b':'
        && digits_at(17, 2))
    {
        return None;
    }
    if let Some(fraction) = fraction {
        if fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
    }
    parse_iso_timestamp_ms(raw)?;
    let mut millis = 0i64;
    if let Some(fraction) = fraction {
        for (position, byte) in fraction.bytes().enumerate() {
            millis += i64::from(byte - b'0') * 10i64.pow(2 - position as u32);
        }
    }
    Some(format!("{}.{:03}Z", &raw[..19], millis))
}

/// Rótulo seguro: `trim().to_lowercase()`, iniciando por letra e com até 32
/// caracteres de `[a-z0-9_-]`.
pub fn normalize_telemetry_label(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    let bytes = trimmed.as_bytes();
    let first = *bytes.first()?;
    if !first.is_ascii_lowercase() {
        return None;
    }
    if trimmed.len() > 32 {
        return None;
    }
    if !bytes.iter().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
    }) {
        return None;
    }
    Some(trimmed)
}

/// Monta preferências normalizadas (mesmas regras do `normalizeTelemetryPreferences`).
pub fn normalize_preferences_parts(
    enabled: bool,
    endpoint: &str,
    api_key: &str,
    installation_id: &str,
) -> TelemetryPreferences {
    let endpoint = normalize_endpoint(endpoint).unwrap_or_default();
    let api_key = normalize_api_key(api_key).unwrap_or_default();
    let installation_id = if is_uuid_v4(installation_id) {
        installation_id.to_ascii_lowercase()
    } else {
        String::new()
    };
    let enabled =
        enabled && !endpoint.is_empty() && !api_key.is_empty() && !installation_id.is_empty();
    TelemetryPreferences {
        enabled,
        endpoint,
        api_key,
        installation_id,
    }
}

/// Leitura tolerante de um objeto JSON para as preferências.
pub fn normalize_preferences_value(value: &Value) -> TelemetryPreferences {
    let Some(map) = value.as_object() else {
        return TelemetryPreferences::default();
    };
    let enabled = map.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    let endpoint = map.get("endpoint").and_then(Value::as_str).unwrap_or("");
    let api_key = map.get("apiKey").and_then(Value::as_str).unwrap_or("");
    let installation_id = map
        .get("installationId")
        .and_then(Value::as_str)
        .unwrap_or("");
    normalize_preferences_parts(enabled, endpoint, api_key, installation_id)
}

impl TelemetryPreferences {
    pub fn public_view(&self) -> PublicTelemetryPreferences {
        PublicTelemetryPreferences {
            enabled: self.enabled,
            endpoint: self.endpoint.clone(),
            installation_id: self.installation_id.clone(),
        }
    }
}

/// Aplica um patch parcial sobre as preferências atuais e normaliza.
pub fn merge_preferences_patch(
    current: &TelemetryPreferences,
    patch: &TelemetryPrefsPatch,
) -> TelemetryPreferences {
    let enabled = patch.enabled.unwrap_or(current.enabled);
    let endpoint = patch
        .endpoint
        .as_deref()
        .unwrap_or(current.endpoint.as_str());
    let api_key = patch.api_key.as_deref().unwrap_or(current.api_key.as_str());
    normalize_preferences_parts(enabled, endpoint, api_key, &current.installation_id)
}

/// `true` quando o patch mudou endpoint ou chave (a fila deve ser limpa).
pub fn destination_changed(current: &TelemetryPreferences, next: &TelemetryPreferences) -> bool {
    current.endpoint != next.endpoint || current.api_key != next.api_key
}

// ── Arquivo local ────────────────────────────────────────────────────────

/// `%APPDATA%` → `...\kolnd-hub\telemetry.json`.
pub fn telemetry_file_path_in(appdata_dir: &Path) -> PathBuf {
    appdata_dir.join("kolnd-hub").join(TELEMETRY_FILE_NAME)
}

/// Caminho padrão do arquivo de preferências (None sem `%APPDATA%`).
pub fn default_preferences_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(telemetry_file_path_in(Path::new(&appdata)))
}

fn temp_path_for(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(TELEMETRY_FILE_NAME);
    let unique = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(temp_name),
        _ => PathBuf::from(temp_name),
    }
}

/// Escrita atômica (temporário + flush + sync_all + rename).
pub fn write_preferences_atomic(path: &Path, prefs: &TelemetryPreferences) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(prefs).map_err(io::Error::other)?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let temp_path = temp_path_for(path);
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
        return Err(err);
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    Ok(())
}

/// Lê as preferências com tolerância (ausente/corrompido → padrão seguro).
pub fn load_preferences(path: &Path) -> TelemetryPreferences {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_preferences_value(&value),
            Err(_) => {
                logger::warn(
                    "telemetry",
                    "telemetry.json inválido; usando preferências padrão",
                );
                TelemetryPreferences::default()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => TelemetryPreferences::default(),
        Err(_) => {
            logger::warn(
                "telemetry",
                "falha ao ler telemetry.json; usando preferências padrão",
            );
            TelemetryPreferences::default()
        }
    }
}

/// Store das preferências serializado por `Mutex`.
pub struct TelemetryPreferencesStore {
    path: Option<PathBuf>,
    state: Mutex<TelemetryPreferences>,
}

impl TelemetryPreferencesStore {
    pub fn at(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let prefs = load_preferences(&path);
        Self {
            path: Some(path),
            state: Mutex::new(prefs),
        }
    }

    /// Produção: `%APPDATA%\kolnd-hub\telemetry.json`, garantindo um
    /// `installationId` persistido (igual ao `ensureInstallationId`).
    pub fn open_default() -> Self {
        match default_preferences_path() {
            Some(path) => {
                let store = Self::at(path);
                store.ensure_installation_id();
                store
            }
            None => {
                logger::warn(
                    "telemetry",
                    "APPDATA indisponível; preferências de telemetria só em memória",
                );
                let store = Self::in_memory();
                store.ensure_installation_id();
                store
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Mutex::new(TelemetryPreferences::default()),
        }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, TelemetryPreferences> {
        match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub fn snapshot(&self) -> TelemetryPreferences {
        self.lock().clone()
    }

    pub fn public_preferences(&self) -> PublicTelemetryPreferences {
        self.snapshot().public_view()
    }

    /// Persiste e atualiza o estado em memória. Em falha de disco nada muda.
    pub fn set(&self, prefs: TelemetryPreferences) -> Result<TelemetryPreferences, String> {
        let normalized = normalize_preferences_parts(
            prefs.enabled,
            &prefs.endpoint,
            &prefs.api_key,
            &prefs.installation_id,
        );
        if let Some(path) = &self.path {
            write_preferences_atomic(path, &normalized).map_err(|err| {
                logger::error(
                    "telemetry",
                    &format!("falha ao gravar telemetry.json: {err}"),
                );
                MSG_SAVE_PREFERENCES_FAILED.to_owned()
            })?;
        }
        *self.lock() = normalized.clone();
        Ok(normalized)
    }

    /// Garante um `installationId` persistido. Devolve `true` se gerou agora.
    pub fn ensure_installation_id(&self) -> bool {
        let mut guard = self.lock();
        if !guard.installation_id.is_empty() {
            return false;
        }
        let mut next = guard.clone();
        next.installation_id = generate_uuid_v4();
        let normalized = normalize_preferences_parts(
            next.enabled,
            &next.endpoint,
            &next.api_key,
            &next.installation_id,
        );
        if let Some(path) = &self.path {
            if let Err(err) = write_preferences_atomic(path, &normalized) {
                logger::warn(
                    "telemetry",
                    &format!("falha ao registrar installationId em telemetry.json: {err}"),
                );
            }
        }
        *guard = normalized;
        true
    }
}

/// Timestamp ISO atual (usado ao enfileirar `session_start`).
pub fn now_telemetry_iso() -> String {
    now_iso8601_utc()
}

#[cfg(test)]
#[path = "preferences.test.rs"]
mod tests;
