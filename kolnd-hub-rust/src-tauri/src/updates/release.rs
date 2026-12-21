//! Metadados da release do GitHub, allowlist de URLs e validação do ID.
//!
//! Espelha `kolnd-hub/src/shared/updates.ts`: a resposta da API é lida sem
//! confiar no formato (campos ausentes/estranhos viram fallback ou descartam o
//! asset/release) e a única superfície externa permitida é o repositório
//! público `Gui-Kol/kolnd-hub` no GitHub (downloads e CDN
//! `*.githubusercontent.com`). Nenhuma URL vinda do renderer é usada: o
//! renderer só devolve o ID numérico da release.

#![allow(dead_code)]

use crate::ipc::validation::{validate_external_url, ValidationError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Repositório público de onde o Hub lê as releases.
pub const UPDATE_REPO: &str = "Gui-Kol/kolnd-hub";
pub const UPDATE_RELEASES_API_URL: &str = "https://api.github.com/repos/Gui-Kol/kolnd-hub/releases";
pub const UPDATE_LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/Gui-Kol/kolnd-hub/releases/latest";

/// Teto do instalador: hoje o Setup tem ~300 MB; 800 MB cobre folga.
pub const MAX_INSTALLER_BYTES: u64 = 800 * 1024 * 1024;

const MAX_ASSET_NAME: usize = 200;
const MAX_RELEASE_TAG: usize = 64;
const MAX_URL: usize = 2048;
const MAX_NOTES: usize = 4000;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// URL da release específica (usada pelo main para reconsultar por ID).
pub fn update_release_api_url(release_id: u64) -> String {
    format!("{UPDATE_RELEASES_API_URL}/{release_id}")
}

// ── URLs e allowlist ─────────────────────────────────────────────────────

/// URL HTTPS decomposta o suficiente para o cliente WinHTTP e a allowlist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpsUrl {
    pub host: String,
    pub port: u16,
    /// Caminho + query (sem fragmento), sempre começando por `/`.
    pub path_and_query: String,
}

fn is_valid_host_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.')
}

/// Interpreta uma URL `https://host[:porta]/caminho?query` com limites e
/// caracteres estritos; qualquer outra coisa devolve `None`.
pub fn parse_https_url(raw: &str) -> Option<HttpsUrl> {
    if raw.is_empty() || raw.len() > MAX_URL {
        return None;
    }
    if raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return None;
    }
    let scheme_end = raw.find("://")?;
    if !raw[..scheme_end].eq_ignore_ascii_case("https") {
        return None;
    }
    let rest = &raw[scheme_end + 3..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host_raw, port) = match authority.rsplit_once(':') {
        Some((host, port_raw)) => {
            if port_raw.is_empty() || !port_raw.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let port: u16 = port_raw.parse().ok()?;
            if port == 0 {
                return None;
            }
            (host, port)
        }
        None => (authority, 443u16),
    };
    if host_raw.is_empty()
        || host_raw.len() > 253
        || host_raw.starts_with('.')
        || host_raw.ends_with('.')
        || host_raw.contains("..")
        || !host_raw.bytes().all(is_valid_host_char)
    {
        return None;
    }
    let host = host_raw.to_ascii_lowercase();

    let tail = &rest[authority_end..];
    let without_fragment = match tail.find('#') {
        Some(index) => &tail[..index],
        None => tail,
    };
    let path_and_query = if without_fragment.is_empty() {
        "/".to_owned()
    } else if without_fragment.starts_with('?') {
        format!("/{without_fragment}")
    } else if without_fragment.starts_with('/') {
        without_fragment.to_owned()
    } else {
        return None;
    };

    Some(HttpsUrl {
        host,
        port,
        path_and_query,
    })
}

fn format_https_url(parsed: &HttpsUrl) -> String {
    if parsed.port == 443 {
        format!("https://{}{}", parsed.host, parsed.path_and_query)
    } else {
        format!(
            "https://{}:{}{}",
            parsed.host, parsed.port, parsed.path_and_query
        )
    }
}

/// Só o próprio GitHub: a URL de download inicial aponta para o repositório
/// público; redirecionamentos do CDN ficam em `*.githubusercontent.com`.
/// Impede o main de baixar um `.exe` de qualquer host que a resposta da API
/// (ou um MITM) mande.
pub fn is_allowed_release_download_url(raw_url: &str) -> bool {
    let Some(parsed) = parse_https_url(raw_url) else {
        return false;
    };
    let host = parsed.host.as_str();
    if host == "github.com" {
        return parsed
            .path_and_query
            .starts_with(&format!("/{UPDATE_REPO}/releases/download/"));
    }
    host.len() > ".githubusercontent.com".len() && host.ends_with(".githubusercontent.com")
}

/// Página da release: somente `github.com` no repositório oficial e por https.
pub fn is_allowed_release_page_url(raw_url: &str) -> bool {
    let Some(parsed) = parse_https_url(raw_url) else {
        return false;
    };
    parsed.host == "github.com"
        && parsed
            .path_and_query
            .starts_with(&format!("/{UPDATE_REPO}/releases/"))
}

/// Resolve o cabeçalho `Location` de um redirecionamento contra a URL base,
/// normalizando o resultado por `parse_https_url`. Devolve `None` para
/// destinos inválidos ou que não sejam https.
pub fn resolve_redirect_url(base: &str, location: &str) -> Option<String> {
    let location = location.trim();
    if location.is_empty()
        || location.len() > MAX_URL
        || location
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return None;
    }
    if location.starts_with("https://") {
        let parsed = parse_https_url(location)?;
        return Some(format_https_url(&parsed));
    }
    if location.starts_with("//") {
        let parsed = parse_https_url(&format!("https:{location}"))?;
        return Some(format_https_url(&parsed));
    }
    if location.contains("://") {
        // http:// ou qualquer outro esquema é recusado.
        return None;
    }
    // Esquema sem `//` (`javascript:`, `data:`, `mailto:`): o primeiro segmento
    // de um caminho relativo não pode conter `:` (RFC 3986).
    let first_segment = location.split(['/', '?', '#']).next().unwrap_or("");
    if first_segment.contains(':') {
        return None;
    }
    let base_parsed = parse_https_url(base)?;
    let base_path = base_parsed.path_and_query.split('?').next().unwrap_or("/");
    let resolved_path = if location.starts_with('/') {
        location.to_owned()
    } else if location.starts_with('?') {
        format!("{base_path}{location}")
    } else {
        let directory = match base_path.rfind('/') {
            Some(index) => &base_path[..=index],
            None => "/",
        };
        format!("{directory}{location}")
    };
    let parsed = parse_https_url(&format!("https://{}{resolved_path}", base_parsed.host))?;
    Some(format_https_url(&parsed))
}

/// Valida a URL da página da release para `updates_open_release_page`: passa
/// pela validação genérica da Task 04 e depois pela allowlist do repositório.
pub fn validate_release_page_url(value: &Value) -> Result<String, ValidationError> {
    let url = validate_external_url(value)?;
    if !is_allowed_release_page_url(&url) {
        return Err(ValidationError::not_allowed("url"));
    }
    Ok(url)
}

// ── Modelo da release ────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseAsset {
    pub name: String,
    /// Tamanho informado pelo GitHub em bytes (0 = desconhecido).
    pub size: u64,
    pub download_url: String,
    /// `sha256:<hex>` quando o GitHub informa o digest; `None` nos assets antigos.
    pub digest: Option<String>,
}

impl ReleaseAsset {
    /// `hex` minúsculo do digest, quando publicado (`sha256:<64 hex>`).
    pub fn digest_hex(&self) -> Option<&str> {
        let digest = self.digest.as_deref()?;
        let hex = digest.strip_prefix("sha256:")?;
        (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    /// ID numérico estável do GitHub — é o que o renderer devolve no install.
    pub id: u64,
    pub tag: String,
    pub name: String,
    pub page_url: String,
    pub published_at: Option<String>,
    /// Corpo da release (já truncado para não inflar a UI).
    pub notes: String,
    /// `.exe` de instalação escolhido; `None` quando a release só tem zip/portable.
    pub installer: Option<ReleaseAsset>,
}

fn read_url_field(value: Option<&Value>) -> Option<String> {
    let raw = value?.as_str()?;
    if raw.is_empty() || raw.len() > MAX_URL {
        return None;
    }
    Some(raw.to_owned())
}

fn valid_sha256_digest(raw: &str) -> Option<String> {
    let normalized = raw.trim().to_ascii_lowercase();
    let hex = normalized.strip_prefix("sha256:")?;
    if hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Some(normalized)
    } else {
        None
    }
}

fn parse_asset(raw: &Value) -> Option<ReleaseAsset> {
    let object = raw.as_object()?;
    let name = object
        .get("name")
        .and_then(Value::as_str)?
        .trim()
        .to_owned();
    if name.is_empty() || name.chars().count() > MAX_ASSET_NAME {
        return None;
    }
    let download_url = read_url_field(object.get("browser_download_url"))?;
    if !is_allowed_release_download_url(&download_url) {
        return None;
    }
    let size = object
        .get("size")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value.trunc() as u64)
        .unwrap_or(0);
    if size > MAX_INSTALLER_BYTES {
        return None;
    }
    let digest = match object.get("digest").and_then(Value::as_str) {
        Some(raw_digest) => valid_sha256_digest(raw_digest),
        None => None,
    };
    Some(ReleaseAsset {
        name,
        size,
        download_url,
        digest,
    })
}

/// Escolhe o instalador NSIS entre os assets: precisa ser `.exe` e não pode
/// ser o pacote portable; entre os candidatos, prefere o que tem "setup".
pub fn pick_installer_asset(raw_assets: Option<&Value>) -> Option<ReleaseAsset> {
    let assets = raw_assets?.as_array()?;
    let candidates: Vec<ReleaseAsset> = assets
        .iter()
        .filter_map(parse_asset)
        .filter(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            lower.ends_with(".exe") && !lower.contains("portable") && !lower.contains("unpacked")
        })
        .collect();
    candidates
        .iter()
        .find(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            lower.contains("setup") || lower.contains("instalador") || lower.contains("installer")
        })
        .or_else(|| candidates.first())
        .cloned()
}

/// Valida a resposta da API do GitHub sem confiar no formato.
pub fn parse_release(raw: &Value) -> Option<ReleaseInfo> {
    let object = raw.as_object()?;
    let id = object
        .get("id")
        .and_then(Value::as_u64)
        .filter(|id| *id > 0 && *id <= MAX_SAFE_INTEGER)?;
    let tag = object
        .get("tag_name")
        .and_then(Value::as_str)?
        .trim()
        .to_owned();
    if tag.is_empty() || tag.chars().count() > MAX_RELEASE_TAG {
        return None;
    }
    let page_url = read_url_field(object.get("html_url"))?;
    if !is_allowed_release_page_url(&page_url) {
        return None;
    }
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| tag.clone());
    let published_at = object
        .get("published_at")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 40)
        .map(str::to_owned);
    let notes = object
        .get("body")
        .and_then(Value::as_str)
        .map(|body| body.chars().take(MAX_NOTES).collect())
        .unwrap_or_default();

    Some(ReleaseInfo {
        id,
        tag,
        name,
        page_url,
        published_at,
        notes,
        installer: pick_installer_asset(object.get("assets")),
    })
}

/// Motivo (pt-BR) do lado da release para não instalar pelo próprio app:
/// asset de instalação ausente ou sem `digest` SHA-256 publicado.
pub fn release_install_blocker(release: &ReleaseInfo) -> Option<&'static str> {
    match &release.installer {
        None => Some(
            "Esta release não tem um instalador .exe anexado. Abra a página do release para baixar manualmente.",
        ),
        Some(asset) if asset.digest.is_none() => Some(
            "Esta release não publicou o hash SHA-256 do instalador. Por segurança, baixe pela página do release.",
        ),
        Some(_) => None,
    }
}

/// `true` somente em build empacotado com instalador `.exe` **e** hash
/// SHA-256 publicado. O digest é obrigatório — nunca executar sem conferir.
pub fn is_release_installable(release: &ReleaseInfo, is_packaged: bool) -> bool {
    is_packaged && release_install_blocker(release).is_none()
}

/// Valida o `releaseId` recebido do renderer: inteiro positivo e seguro.
pub fn validate_release_id(value: &Value) -> Result<u64, ValidationError> {
    match value.as_u64() {
        Some(id) if id > 0 && id <= MAX_SAFE_INTEGER => Ok(id),
        Some(_) => Err(ValidationError::invalid_format("releaseId")),
        None => Err(ValidationError::invalid_type("releaseId")),
    }
}

// Testes co-localizados (allowlist/normalização de URL, parser da release e ID).
#[cfg(test)]
#[path = "release.test.rs"]
mod tests;
