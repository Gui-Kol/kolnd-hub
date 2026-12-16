//! Validadores genéricos e dedicados para argumentos IPC.
//!
//! O renderer pode estar comprometido (XSS), então todo argumento que chega do
//! WebView é tratado como valor não confiável: tipo, tamanho máximo, formato e
//! allowlists são checados antes de qualquer uso. Espelha a validação rigorosa
//! do main do Electron (`kolnd-hub/src/main/games/naming.ts`,
//! `kolnd-hub/src/main/ipc/shell.ts`, `store.ts`).
//!
//! Nenhuma mensagem de erro ecoa o valor cru recebido: URLs podem carregar
//! query/hash sensível e o log/diagnóstico nunca deve guardar esse conteúdo.

#![allow(dead_code)]

use crate::store_schema::is_custom_section_id;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Limite de tamanho do id de jogo/entrada (mesmo do `GAME_ID_MAX_LENGTH` do Electron).
pub const GAME_ID_MAX_LENGTH: usize = 200;
/// Limite de tamanho de caminho de executável (mesmo do `EXE_PATH_MAX_LENGTH`).
pub const EXE_PATH_MAX_LENGTH: usize = 1024;
/// Limite de tamanho de URL externa aceita no IPC.
pub const URL_MAX_LENGTH: usize = 2048;
/// Limite de tamanho de `appId` em `app:launch`.
pub const APP_ID_MAX_LENGTH: usize = 100;
/// Limite de tamanho do comando em `app:launch`.
pub const COMMAND_MAX_LENGTH: usize = 4096;
/// Limite de tamanho do diretório de trabalho em `app:launch`.
pub const CWD_MAX_LENGTH: usize = 1024;
/// Limite de tamanho de texto copiado para a área de transferência (8 KB).
pub const CLIPBOARD_MAX_LENGTH: usize = 8192;

/// Categorias embutidas aceitas no store (espelha `APP_CATEGORIES` do `store_schema.rs`).
pub const APP_CATEGORIES: [&str; 4] = ["ai", "gaming", "streaming", "dev"];
/// Níveis de importância da inicialização aceitos no store.
pub const IMPORTANCE_LEVELS: [&str; 4] = ["critico", "recomendado", "opcional", "inutil"];

/// Classificação da falha de validação, usada para mapear o código estruturado de erro.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValidationFailure {
    InvalidType,
    Empty,
    TooLong,
    InvalidFormat,
    NotAllowed,
    MissingField,
    UnknownField,
}

/// Erro de validação de um argumento IPC. `field` é sempre um nome estático
/// conhecido do backend, nunca conteúdo vindo do renderer.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{field}: {message}")]
pub struct ValidationError {
    pub field: &'static str,
    pub failure: ValidationFailure,
    pub message: String,
}

impl ValidationError {
    fn new(field: &'static str, failure: ValidationFailure, message: impl Into<String>) -> Self {
        Self {
            field,
            failure,
            message: message.into(),
        }
    }

    pub fn invalid_type(field: &'static str) -> Self {
        Self::new(field, ValidationFailure::InvalidType, "tipo inválido")
    }

    pub fn empty(field: &'static str) -> Self {
        Self::new(field, ValidationFailure::Empty, "não pode ser vazio")
    }

    pub fn too_long(field: &'static str, max_len: usize) -> Self {
        Self::new(
            field,
            ValidationFailure::TooLong,
            format!("excede o tamanho máximo permitido ({max_len})"),
        )
    }

    pub fn invalid_format(field: &'static str) -> Self {
        Self::new(field, ValidationFailure::InvalidFormat, "formato inválido")
    }

    pub fn not_allowed(field: &'static str) -> Self {
        Self::new(
            field,
            ValidationFailure::NotAllowed,
            "valor fora da allowlist",
        )
    }
}

/// Regra genérica de validação de um argumento IPC (tipo, tamanho, formato,
/// allowlist/objeto estrito). Implementações devolvem um valor já seguro para uso.
pub trait ValidatorRule {
    type Output;

    fn validate(&self, value: &Value) -> Result<Self::Output, ValidationError>;
}

/// String obrigatória, não vazia (após `trim`) e com tamanho máximo limitado.
#[derive(Debug, Clone, Copy)]
pub struct BoundedString {
    pub field: &'static str,
    pub max_len: usize,
}

impl BoundedString {
    pub const fn new(field: &'static str, max_len: usize) -> Self {
        Self { field, max_len }
    }
}

impl ValidatorRule for BoundedString {
    type Output = String;

    fn validate(&self, value: &Value) -> Result<Self::Output, ValidationError> {
        let raw = value
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type(self.field))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::empty(self.field));
        }
        if trimmed.len() > self.max_len {
            return Err(ValidationError::too_long(self.field, self.max_len));
        }
        Ok(raw.to_owned())
    }
}

/// Booleano estrito (aceita apenas `true`/`false` JSON, nunca `1`, `"true"` etc.).
#[derive(Debug, Clone, Copy)]
pub struct StrictBool {
    pub field: &'static str,
}

impl StrictBool {
    pub const fn new(field: &'static str) -> Self {
        Self { field }
    }
}

impl ValidatorRule for StrictBool {
    type Output = bool;

    fn validate(&self, value: &Value) -> Result<Self::Output, ValidationError> {
        value
            .as_bool()
            .ok_or_else(|| ValidationError::invalid_type(self.field))
    }
}

/// String que precisa pertencer a uma allowlist/enum fechado.
#[derive(Debug, Clone, Copy)]
pub struct Whitelist {
    pub field: &'static str,
    pub allowed: &'static [&'static str],
}

impl ValidatorRule for Whitelist {
    type Output = String;

    fn validate(&self, value: &Value) -> Result<Self::Output, ValidationError> {
        let raw = value
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type(self.field))?;
        if self.allowed.contains(&raw) {
            Ok(raw.to_owned())
        } else {
            Err(ValidationError::not_allowed(self.field))
        }
    }
}

/// Objeto JSON estrito: todas as chaves precisam estar em `allowed` e as chaves
/// de `required` precisam existir (chaves desconhecidas são rejeitadas).
#[derive(Debug, Clone, Copy)]
pub struct StrictObject {
    pub field: &'static str,
    pub allowed: &'static [&'static str],
    pub required: &'static [&'static str],
}

impl ValidatorRule for StrictObject {
    type Output = Map<String, Value>;

    fn validate(&self, value: &Value) -> Result<Self::Output, ValidationError> {
        let map = value
            .as_object()
            .ok_or_else(|| ValidationError::invalid_type(self.field))?;
        for key in map.keys() {
            if !self.allowed.contains(&key.as_str()) {
                return Err(ValidationError::new(
                    self.field,
                    ValidationFailure::UnknownField,
                    "campo não permitido",
                ));
            }
        }
        for key in self.required {
            if !map.contains_key(*key) {
                return Err(ValidationError::new(
                    self.field,
                    ValidationFailure::MissingField,
                    format!("campo obrigatório ausente: {key}"),
                ));
            }
        }
        Ok(map.clone())
    }
}

// ── Validadores dedicados por domínio/canal ──────────────────────────────

/// Id de jogo/entrada: string não vazia, até `GAME_ID_MAX_LENGTH` caracteres
/// (mesma regra de `isValidId` do Electron).
pub fn validate_id(value: &Value) -> Result<String, ValidationError> {
    BoundedString::new("id", GAME_ID_MAX_LENGTH).validate(value)
}

/// Caminho de executável: string não vazia, até `EXE_PATH_MAX_LENGTH`
/// (mesma regra de `isValidExePath` do Electron).
pub fn validate_exe_path(value: &Value) -> Result<String, ValidationError> {
    BoundedString::new("exePath", EXE_PATH_MAX_LENGTH).validate(value)
}

/// Confere o esquema de uma URL externa (`https:`, `http:` ou `mailto:`),
/// bloqueando `file:`, `javascript:`, `data:`, protocolos arbitrários e URLs
/// malformadas. Replica `isAllowedExternalUrl` do Electron.
pub fn is_allowed_external_url(raw: &str) -> bool {
    allowed_url_scheme(raw).is_some()
}

/// Esquema normalizado (`https`, `http` ou `mailto`) de uma URL permitida.
/// Retorna `None` para qualquer URL inválida ou fora da allowlist.
pub fn allowed_url_scheme(raw: &str) -> Option<&'static str> {
    if raw.is_empty() || raw.len() > URL_MAX_LENGTH {
        return None;
    }
    // Controle/quebra de linha/espaço em URL bruta é sinal de entrada malformada
    // ou tentativa de injeção no parser; recusa antes de qualquer parsing.
    if raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return None;
    }
    let colon = raw.find(':')?;
    let scheme = &raw[..colon];
    let bytes = scheme.as_bytes();
    let first = *bytes.first()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    {
        return None;
    }
    let rest = &raw[colon + 1..];
    if scheme.eq_ignore_ascii_case("mailto") {
        return if rest.is_empty() {
            None
        } else {
            Some("mailto")
        };
    }
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority_and_rest = rest.strip_prefix("//")?;
    let authority_end = authority_and_rest
        .find(['/', '?', '#'])
        .unwrap_or(authority_and_rest.len());
    let authority = &authority_and_rest[..authority_end];
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        &host_port[..=end]
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return None;
    }
    if scheme.eq_ignore_ascii_case("https") {
        Some("https")
    } else {
        Some("http")
    }
}

/// URL externa permitida (`https`, `http`, `mailto`) com limite de tamanho.
pub fn validate_external_url(value: &Value) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("url"))?;
    if raw.is_empty() {
        return Err(ValidationError::empty("url"));
    }
    if raw.len() > URL_MAX_LENGTH {
        return Err(ValidationError::too_long("url", URL_MAX_LENGTH));
    }
    if !is_allowed_external_url(raw) {
        return Err(ValidationError::new(
            "url",
            ValidationFailure::NotAllowed,
            "esquema não permitido (use https, http ou mailto)",
        ));
    }
    Ok(raw.to_owned())
}

/// Categoria de app: allowlist embutida (`ai`, `gaming`, `streaming`, `dev`)
/// ou seção personalizada `custom-<1..24 alfanuméricos minúsculos>`.
pub fn is_allowed_app_category(raw: &str) -> bool {
    APP_CATEGORIES.contains(&raw) || is_custom_section_id(raw)
}

pub fn validate_app_category(value: &Value) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("category"))?;
    if is_allowed_app_category(raw) {
        Ok(raw.to_owned())
    } else {
        Err(ValidationError::not_allowed("category"))
    }
}

/// Nível de importância da inicialização (`critico`, `recomendado`,
/// `opcional`, `inutil`).
pub fn validate_importance_level(value: &Value) -> Result<String, ValidationError> {
    Whitelist {
        field: "importance",
        allowed: &IMPORTANCE_LEVELS,
    }
    .validate(value)
}

/// Booleano estrito para um campo nomeado.
pub fn validate_bool(value: &Value, field: &'static str) -> Result<bool, ValidationError> {
    StrictBool::new(field).validate(value)
}

/// Objeto estrito genérico (chaves permitidas/obrigatórias explícitas).
pub fn validate_strict_object(
    value: &Value,
    field: &'static str,
    allowed: &'static [&'static str],
    required: &'static [&'static str],
) -> Result<Map<String, Value>, ValidationError> {
    StrictObject {
        field,
        allowed,
        required,
    }
    .validate(value)
}

/// Texto para a área de transferência: string de até 8 KB (vazio é aceito,
/// como no `clipboard:write` do Electron).
pub fn validate_clipboard_text(value: &Value) -> Result<String, ValidationError> {
    let raw = value
        .as_str()
        .ok_or_else(|| ValidationError::invalid_type("text"))?;
    if raw.len() > CLIPBOARD_MAX_LENGTH {
        return Err(ValidationError::too_long("text", CLIPBOARD_MAX_LENGTH));
    }
    Ok(raw.to_owned())
}

// ── Payload de app:launch ────────────────────────────────────────────────

pub const LAUNCH_ALLOWED_KEYS: [&str; 3] = ["appId", "command", "cwd"];
pub const LAUNCH_REQUIRED_KEYS: [&str; 2] = ["appId", "command"];

/// Argumentos de `app:launch` já validados. `cwd` ausente/null vira string vazia.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchArgs {
    pub app_id: String,
    pub command: String,
    pub cwd: String,
}

/// Valida o objeto de `app:launch`: apenas `appId`, `command` e `cwd`, com
/// `appId`/`command` obrigatórios e limites de tamanho. `cwd` pode faltar ou
/// ser `null` (vira vazio); qualquer outro tipo é rejeitado.
pub fn validate_launch_args(value: &Value) -> Result<LaunchArgs, ValidationError> {
    let map = validate_strict_object(value, "launch", &LAUNCH_ALLOWED_KEYS, &LAUNCH_REQUIRED_KEYS)?;

    let app_id_value = map.get("appId").cloned().unwrap_or(Value::Null);
    let app_id = BoundedString::new("appId", APP_ID_MAX_LENGTH).validate(&app_id_value)?;

    let command_value = map.get("command").cloned().unwrap_or(Value::Null);
    let command = BoundedString::new("command", COMMAND_MAX_LENGTH).validate(&command_value)?;

    let cwd = match map.get("cwd") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(raw)) if raw.len() <= CWD_MAX_LENGTH => raw.clone(),
        Some(Value::String(_)) => return Err(ValidationError::too_long("cwd", CWD_MAX_LENGTH)),
        Some(_) => return Err(ValidationError::invalid_type("cwd")),
    };

    Ok(LaunchArgs {
        app_id,
        command,
        cwd,
    })
}

// Testes co-localizados (validadores e handlers representativos).
#[cfg(test)]
#[path = "validation.test.rs"]
mod tests;
