//! Sistema de atualizações do Hub (Task 15).
//!
//! Única consulta externa automática do app: **um** GET na API pública do
//! GitHub (`/repos/Gui-Kol/kolnd-hub/releases/latest`) a cada abertura. Nada de
//! identificador, telemetria ou upload — nenhum dado sai da máquina além desse
//! GET (e do download do instalador iniciado explicitamente pelo usuário).
//! Qualquer falha de rede é silenciosa: o Hub abre normalmente, só sem o banner.
//!
//! Segurança (mesmo desenho do Electron, `kolnd-hub/src/main/appUpdates.ts`):
//! - o renderer NUNCA informa URL; ele devolve apenas o ID numérico da release
//!   que o main mostrou, e o main reconsulta o GitHub por esse ID;
//! - download e redirecionamentos passam por allowlist (só `github.com` do
//!   repositório oficial e `*.githubusercontent.com`);
//! - o `digest` SHA-256 publicado pelo GitHub é obrigatório; asset sem hash
//!   nunca é executado (a UI cai para a página do release);
//! - antes de abrir o instalador, confere a assinatura Authenticode (aceita
//!   `NotSigned` porque o projeto não assina) e recalcula o hash do arquivo em
//!   disco (fecha a janela TOCTOU);
//! - o Hub se encerra depois de abrir o NSIS para liberar os arquivos em uso.

#![allow(dead_code)]

pub mod hash;
pub mod http;
pub mod install;
pub mod release;
pub mod semver;
pub mod signature;
pub mod state;

pub use release::{parse_release, ReleaseInfo};
pub use state::{CancelUpdateResult, UpdateState};

use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const UPDATE_API_TIMEOUT_MS: u32 = 10_000;
pub const MAX_API_BODY: usize = 512 * 1024;
pub const API_HEADERS: &str =
    "Accept: application/vnd.github+json\r\nX-GitHub-Api-Version: 2022-11-28\r\n";

/// Progresso do download enviado ao renderer via evento `update:progress`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub received: u64,
    pub bytes_total: u64,
    /// 0–100 (arredondado); 100 só quando o download terminou e o hash conferiu.
    pub percent: u8,
}

/// Resultado de `updates:check`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub ok: bool,
    pub release: Option<ReleaseInfo>,
    /// `true` quando a tag da release é mais nova que a instalada (SemVer);
    /// tags fora do formato nunca viram atualização.
    pub update_available: bool,
    /// Só no app empacotado, com instalador `.exe` **e** `digest` SHA-256
    /// publicado. Sem qualquer um dos três, a UI cai para a página do release.
    pub can_auto_install: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl UpdateCheckResult {
    pub fn no_release(is_packaged: bool) -> Self {
        Self {
            ok: true,
            release: None,
            update_available: false,
            can_auto_install: is_packaged,
            error: None,
        }
    }

    pub fn network_failure(is_packaged: bool) -> Self {
        Self {
            ok: false,
            release: None,
            update_available: false,
            can_auto_install: is_packaged,
            error: Some("Não foi possível verificar atualizações.".to_owned()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateInstallAction {
    Installer,
    Page,
}

/// Resultado de `updates:install`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub ok: bool,
    /// `installer` = download concluído e Setup aberto (o Hub vai encerrar).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<UpdateInstallAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    /// `true` quando o usuário cancelou o download em andamento.
    #[serde(default, skip_serializing_if = "is_false")]
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl UpdateInstallResult {
    pub fn installer() -> Self {
        Self {
            ok: true,
            action: Some(UpdateInstallAction::Installer),
            page_url: None,
            cancelled: false,
            error: None,
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            action: None,
            page_url: None,
            cancelled: false,
            error: Some(message.into()),
        }
    }

    pub fn cancelled() -> Self {
        Self {
            ok: false,
            action: None,
            page_url: None,
            cancelled: true,
            error: Some(install::CANCELLED_MESSAGE.to_owned()),
        }
    }

    pub fn page_only(page_url: &str, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            action: Some(UpdateInstallAction::Page),
            page_url: Some(page_url.to_owned()),
            cancelled: false,
            error: Some(message.into()),
        }
    }
}

/// `true` em build de release empacotado (equivalente ao `app.isPackaged` do
/// Electron): em `cargo run`/dev a atualização automática fica desabilitada e o
/// banner só oferece a página do release.
pub const fn is_packaged_build() -> bool {
    !cfg!(debug_assertions)
}

fn parse_release_response(status: u16, body: &str) -> Result<Option<ReleaseInfo>, String> {
    if status == 404 {
        return Ok(None);
    }
    if status != 200 {
        return Err(format!("GitHub respondeu HTTP {status}."));
    }
    let raw: Value = serde_json::from_str(body)
        .map_err(|_| "Resposta do GitHub em formato inesperado.".to_owned())?;
    parse_release(&raw)
        .map(Some)
        .ok_or_else(|| "Resposta do GitHub em formato inesperado.".to_owned())
}

/// Última release estável publicada; `None` quando o repositório não tem nenhuma.
pub fn fetch_latest_release() -> Result<Option<ReleaseInfo>, String> {
    let response = http::get_text(
        release::UPDATE_LATEST_RELEASE_API_URL,
        Some(API_HEADERS),
        MAX_API_BODY,
        UPDATE_API_TIMEOUT_MS,
    )?;
    parse_release_response(response.status, &response.body)
}

/// Reconsulta a release pelo ID numérico (nunca por URL vinda do renderer).
pub fn fetch_release(release_id: u64) -> Result<Option<ReleaseInfo>, String> {
    let url = release::update_release_api_url(release_id);
    let response = http::get_text(&url, Some(API_HEADERS), MAX_API_BODY, UPDATE_API_TIMEOUT_MS)?;
    parse_release_response(response.status, &response.body)
}

/// Decide se a release vira banner (SemVer) e se pode ser instalada sozinha.
pub fn evaluate_check_result(
    release: Option<ReleaseInfo>,
    installed_version: &str,
    is_packaged: bool,
) -> UpdateCheckResult {
    let Some(release) = release else {
        return UpdateCheckResult::no_release(is_packaged);
    };

    if semver::parse_version_tag(&release.tag).is_none() {
        logger::info(
            "updates",
            &format!(
                "release {} ignorada: tag \"{}\" não é SemVer (instalado {})",
                release.id, release.tag, installed_version
            ),
        );
    }
    let update_available = semver::is_release_newer_than_installed(&release.tag, installed_version);
    if update_available {
        logger::info(
            "updates",
            &format!(
                "atualização disponível: {} (release {})",
                release.tag, release.id
            ),
        );
    } else {
        logger::info(
            "updates",
            &format!(
                "sem atualização: release {} vs instalado {}",
                release.tag, installed_version
            ),
        );
    }
    let can_auto_install = release::is_release_installable(&release, is_packaged);
    UpdateCheckResult {
        ok: true,
        release: Some(release),
        update_available,
        can_auto_install,
        error: None,
    }
}

/// Consulta a release mais recente e diz se há atualização. Falha de rede é
/// silenciosa: loga em `info` e devolve `ok: false` sem erro para a UI.
pub fn check_for_update(installed_version: &str, is_packaged: bool) -> UpdateCheckResult {
    match fetch_latest_release() {
        Ok(release) => evaluate_check_result(release, installed_version, is_packaged),
        Err(message) => {
            logger::info("updates", &format!("verificação indisponível: {message}"));
            UpdateCheckResult::network_failure(is_packaged)
        }
    }
}

// Testes co-localizados (avaliação do check e parsing da resposta da API).
#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
