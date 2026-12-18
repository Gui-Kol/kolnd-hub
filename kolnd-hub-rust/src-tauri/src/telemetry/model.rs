//! Tipos e normalização whitelist da telemetria (espelham
//! `kolnd-hub/src/shared/telemetry.ts` do Electron).
//!
//! Toda entrada vem de um renderer que pode estar comprometido: campos
//! desconhecidos, rótulos fora das allowlists, timestamps malformados e
//! mensagens com segredos/caminhos/e-mails/IPs são recusados antes de qualquer
//! uso. A stack de erro nunca é propagada.

#![allow(dead_code)]

use super::preferences::{is_uuid_v4, normalize_iso_timestamp, normalize_telemetry_label};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Áreas permitidas em eventos e erros.
pub const TELEMETRY_AREAS: [&str; 8] = [
    "dashboard",
    "biblioteca",
    "monitor",
    "saude",
    "configuracoes",
    "organizador",
    "chat",
    "outro",
];

/// Ações permitidas nos eventos.
pub const TELEMETRY_ACTIONS: [&str; 9] = [
    "open", "close", "start", "stop", "save", "cancel", "refresh", "export", "other",
];

/// Tipos permitidos de evento.
pub const TELEMETRY_EVENT_TYPES: [&str; 4] =
    ["session_start", "session_end", "navigation", "action"];

/// Tipos permitidos de erro.
pub const TELEMETRY_ERROR_TYPES: [&str; 3] = ["uncaught", "handled", "operation"];

/// Mensagens fixas permitidas em erros (nunca texto livre do renderer).
pub const TELEMETRY_ERROR_MESSAGES: [&str; 6] = [
    "operation_failed",
    "network_unavailable",
    "request_timeout",
    "invalid_response",
    "invalid_input",
    "unknown_error",
];

/// Categorias permitidas de feedback.
pub const TELEMETRY_FEEDBACK_CATEGORIES: [&str; 4] = ["sugestao", "problema", "elogio", "outro"];

/// Limite de caracteres da mensagem de feedback (antes da normalização).
pub const TELEMETRY_FEEDBACK_MESSAGE_MAX: usize = 3000;

const EVENT_KEYS: [&str; 6] = ["eventId", "timestamp", "type", "area", "action", "version"];
const ERROR_ALLOWED_KEYS: [&str; 6] =
    ["eventId", "timestamp", "type", "screen", "message", "stack"];
const FEEDBACK_KEYS: [&str; 4] = ["timestamp", "category", "message", "version"];

/// Evento de telemetria normalizado (`type` é campo reservado em Rust).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryEvent {
    pub event_id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub area: String,
    pub action: String,
    pub version: String,
}

/// Erro de telemetria normalizado (stack nunca é propagada).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryError {
    pub event_id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub screen: String,
    pub message: String,
}

/// Feedback normalizado (mensagem livre já validada contra dados sensíveis).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryFeedback {
    pub timestamp: String,
    pub category: String,
    pub message: String,
    pub version: String,
}

fn only_keys(map: &serde_json::Map<String, Value>, allowed: &[&str]) -> bool {
    map.keys().all(|key| allowed.contains(&key.as_str()))
}

/// `MAJOR.MINOR.PATCH` com até 3/3/4 dígitos (formato `SAFE_VERSION`).
pub fn is_safe_version(raw: &str) -> bool {
    let parts: Vec<&str> = raw.split('.').collect();
    if parts.len() != 3 {
        return false;
    }
    let limits = [3usize, 3, 4];
    parts.iter().zip(limits).all(|(part, limit)| {
        !part.is_empty() && part.len() <= limit && part.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// Rótulo seguro: `trim().to_lowercase()` e allowlist fechada.
fn normalize_label_field(value: Option<&Value>, allow: &[&str]) -> Option<String> {
    let raw = value?.as_str()?;
    let normalized = normalize_telemetry_label(raw)?;
    if allow.contains(&normalized.as_str()) {
        Some(normalized)
    } else {
        None
    }
}

/// Normaliza um evento: objeto estrito com exatamente as 6 chaves conhecidas.
pub fn normalize_event(value: &Value) -> Option<TelemetryEvent> {
    let map = value.as_object()?;
    if !only_keys(map, &EVENT_KEYS) {
        return None;
    }
    let event_id = map.get("eventId")?.as_str()?;
    if !is_uuid_v4(event_id) {
        return None;
    }
    let timestamp = normalize_iso_timestamp(map.get("timestamp")?.as_str()?)?;
    let event_type = map.get("type")?.as_str()?;
    if !TELEMETRY_EVENT_TYPES.contains(&event_type) {
        return None;
    }
    let area = normalize_label_field(map.get("area"), &TELEMETRY_AREAS)?;
    let action = normalize_label_field(map.get("action"), &TELEMETRY_ACTIONS)?;
    let version = map.get("version")?.as_str()?;
    if !is_safe_version(version) {
        return None;
    }
    Some(TelemetryEvent {
        event_id: event_id.to_ascii_lowercase(),
        timestamp,
        event_type: event_type.to_owned(),
        area,
        action,
        version: version.to_owned(),
    })
}

/// Normaliza um erro: chaves conhecidas (stack aceita e descartada), evento
/// UUID v4, timestamp ISO, tela/área e mensagem das allowlists.
pub fn normalize_error(value: &Value) -> Option<TelemetryError> {
    let map = value.as_object()?;
    if !only_keys(map, &ERROR_ALLOWED_KEYS) {
        return None;
    }
    let event_id = map.get("eventId")?.as_str()?;
    if !is_uuid_v4(event_id) {
        return None;
    }
    let timestamp = normalize_iso_timestamp(map.get("timestamp")?.as_str()?)?;
    let event_type = map.get("type")?.as_str()?;
    if !TELEMETRY_ERROR_TYPES.contains(&event_type) {
        return None;
    }
    let screen = normalize_label_field(map.get("screen"), &TELEMETRY_AREAS)?;
    let message = map.get("message")?.as_str()?.trim();
    if !TELEMETRY_ERROR_MESSAGES.contains(&message) {
        return None;
    }
    Some(TelemetryError {
        event_id: event_id.to_ascii_lowercase(),
        timestamp,
        event_type: event_type.to_owned(),
        screen,
        message: message.to_owned(),
    })
}

/// Normaliza feedback: categoria allowlist, timestamp ISO, versão segura e
/// mensagem sem segredos/caminhos/comandos/e-mails/IPs.
pub fn normalize_feedback(value: &Value) -> Option<TelemetryFeedback> {
    let map = value.as_object()?;
    if !only_keys(map, &FEEDBACK_KEYS) {
        return None;
    }
    let category = map.get("category")?.as_str()?;
    if !TELEMETRY_FEEDBACK_CATEGORIES.contains(&category) {
        return None;
    }
    let timestamp = normalize_iso_timestamp(map.get("timestamp")?.as_str()?)?;
    let raw_message = map.get("message")?.as_str()?;
    if raw_message.trim().is_empty() || raw_message.chars().count() > TELEMETRY_FEEDBACK_MESSAGE_MAX
    {
        return None;
    }
    let sanitized: String = raw_message
        .chars()
        .map(|ch| {
            if matches!(ch, '\r' | '\n' | '\t') {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let message = sanitized.trim();
    if message.is_empty()
        || contains_secret_or_path(message)
        || contains_email_or_network(message)
        || contains_local_path_or_command(message)
    {
        return None;
    }
    let version = map.get("version")?.as_str()?;
    if !is_safe_version(version) {
        return None;
    }
    Some(TelemetryFeedback {
        timestamp,
        category: category.to_owned(),
        message: message.to_owned(),
        version: version.to_owned(),
    })
}

fn ascii_lower(text: &str) -> String {
    text.to_ascii_lowercase()
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// Procura um IPv4 no formato `\b\d{1,3}(\.\d{1,3}){3}\b` (sem validar
/// octetos, igual à regex do `shared/telemetry.ts`).
fn contains_ipv4_like(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if !bytes[index].is_ascii_digit() {
            index += 1;
            continue;
        }
        if index > 0 && is_word_byte(bytes[index - 1]) {
            index += 1;
            continue;
        }
        let start = index;
        let mut cursor = index;
        let mut ok = true;
        for group in 0..4 {
            let group_start = cursor;
            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                cursor += 1;
            }
            let len = cursor - group_start;
            if len == 0 || len > 3 {
                ok = false;
                break;
            }
            if group < 3 {
                if bytes.get(cursor) != Some(&b'.') {
                    ok = false;
                    break;
                }
                cursor += 1;
            }
        }
        if ok && (cursor >= bytes.len() || !is_word_byte(bytes[cursor])) {
            return true;
        }
        index = start + 1;
    }
    false
}

fn contains_http_url(lower: &str) -> bool {
    lower.contains("http://") || lower.contains("https://")
}

fn contains_drive_or_unc(lower: &str) -> bool {
    if lower.contains("\\\\") {
        return true;
    }
    let bytes = lower.as_bytes();
    let mut index = 0usize;
    while index + 2 < bytes.len() {
        if bytes[index].is_ascii_lowercase()
            && bytes[index + 1] == b':'
            && bytes[index + 2] == b'\\'
        {
            return true;
        }
        index += 1;
    }
    false
}

const SECRET_LABELS: [&str; 7] = [
    "token", "password", "senha", "api_key", "api-key", "api key", "apikey",
];

fn contains_secret_or_path(text: &str) -> bool {
    let lower = ascii_lower(text);
    if contains_drive_or_unc(&lower) || contains_http_url(&lower) || contains_ipv4_like(&lower) {
        return true;
    }
    let bytes = lower.as_bytes();
    for label in SECRET_LABELS {
        let mut offset = 0usize;
        while let Some(found) = lower[offset..].find(label) {
            let mut cursor = offset + found + label.len();
            while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            if cursor < bytes.len() && matches!(bytes[cursor], b':' | b'=') {
                return true;
            }
            offset = offset + found + label.len();
            if offset >= lower.len() {
                break;
            }
        }
    }
    false
}

fn is_email_local_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'%' | b'+' | b'-' | b'[' | b']')
}

fn is_domain_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-')
}

fn contains_email(text: &str) -> bool {
    let bytes = text.as_bytes();
    for (at, byte) in bytes.iter().enumerate() {
        if *byte != b'@' {
            continue;
        }
        // Parte local contígua antes do `@`.
        let mut local_start = at;
        while local_start > 0 && is_email_local_byte(bytes[local_start - 1]) {
            local_start -= 1;
        }
        if local_start == at {
            continue;
        }
        // Domínio contíguo depois do `@`, terminando em `.TLD` com 2+ letras.
        let mut domain_end = at + 1;
        while domain_end < bytes.len() && is_domain_byte(bytes[domain_end]) {
            domain_end += 1;
        }
        let domain = &text[at + 1..domain_end];
        if let Some(dot) = domain.rfind('.') {
            let tld = &domain[dot + 1..];
            if tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic()) && dot > 0 {
                return true;
            }
        }
    }
    false
}

fn contains_ipv6_like(text: &str) -> bool {
    let bytes = text.as_bytes();
    let is_token_byte = |byte: u8| byte.is_ascii_hexdigit() || byte == b':';
    let mut index = 0usize;
    while index < bytes.len() {
        if !is_token_byte(bytes[index]) {
            index += 1;
            continue;
        }
        let start = index;
        while index < bytes.len() && is_token_byte(bytes[index]) {
            index += 1;
        }
        // Limites de palavra do JS (`\b`): não pode tocar letra/dígito/`_`.
        let starts_at_boundary = start == 0 || !is_word_byte(bytes[start - 1]);
        let ends_at_boundary = index >= bytes.len() || !is_word_byte(bytes[index]);
        if !starts_at_boundary || !ends_at_boundary {
            continue;
        }
        let token = &text[start..index];
        // `(?:[0-9a-f]{1,4}:){2,}`: ao menos dois grupos hex não vazios
        // seguidos de `:` no início do token.
        let mut groups = 0usize;
        let mut cursor = 0usize;
        while cursor < token.len() {
            let group_start = cursor;
            while cursor < token.len()
                && token.as_bytes()[cursor].is_ascii_hexdigit()
                && cursor - group_start < 4
            {
                cursor += 1;
            }
            if cursor == group_start || token.as_bytes().get(cursor) != Some(&b':') {
                break;
            }
            cursor += 1;
            groups += 1;
            if groups >= 2 {
                return true;
            }
        }
    }
    false
}

fn contains_email_or_network(text: &str) -> bool {
    contains_email(text) || contains_ipv4_like(text) || contains_ipv6_like(text)
}

fn contains_local_path_or_command(text: &str) -> bool {
    let lower = ascii_lower(text);
    if contains_drive_or_unc(&lower) {
        return true;
    }
    let bytes = lower.as_bytes();
    let is_sep = |index: usize| {
        if index == 0 {
            true
        } else {
            bytes
                .get(index - 1)
                .map(|byte| byte.is_ascii_whitespace())
                .unwrap_or(true)
        }
    };
    // Caminhos POSIX conhecidos após início/espaço.
    for root in ["/home/", "/users/", "/var/", "/etc/", "/tmp/", "/opt/"] {
        let mut offset = 0usize;
        while let Some(found) = lower[offset..].find(root) {
            let position = offset + found;
            if is_sep(position) {
                return true;
            }
            offset = position + root.len();
        }
    }
    // Flags `--flag=` / `-f=` após início/espaço.
    for (index, byte) in bytes.iter().enumerate() {
        if *byte == b'-' && is_sep(index) {
            let mut cursor = index;
            while cursor < bytes.len() && bytes[cursor] == b'-' {
                cursor += 1;
            }
            if cursor < bytes.len() && bytes[cursor].is_ascii_alphabetic() {
                while cursor < bytes.len()
                    && (bytes[cursor].is_ascii_alphanumeric()
                        || bytes[cursor] == b'-'
                        || bytes[cursor] == b'_')
                {
                    cursor += 1;
                }
                if bytes.get(cursor) == Some(&b'=') {
                    return true;
                }
            }
        }
    }
    // Interpretadores de shell seguidos de espaço.
    for keyword in ["powershell", "cmd", "bash", "sh"] {
        let mut offset = 0usize;
        while let Some(found) = lower[offset..].find(keyword) {
            let position = offset + found;
            let mut cursor = position + keyword.len();
            if lower[cursor..].starts_with(".exe") {
                cursor += 4;
            }
            if is_sep(position) && cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                return true;
            }
            offset = position + keyword.len();
        }
    }
    false
}

#[cfg(test)]
#[path = "model.test.rs"]
mod tests;
