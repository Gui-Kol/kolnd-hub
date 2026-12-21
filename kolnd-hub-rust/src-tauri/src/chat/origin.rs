//! Política pura de origem, navegação e popup do Chat (Task 17).
//!
//! O guest do WhatsApp Web só navega para a origem exata da própria partição
//! (`web.whatsapp.com`). O guest do Go Live pode navegar pelo site
//! (`golive.nemtudo.me`) e pelos hosts fixos do login/OAuth (`apigolive.nemtudo.me`
//! e `discord.com`), para o fluxo “Continuar com Discord” concluir dentro da
//! própria partição. Permissões de mídia/notificação continuam restritas à
//! origem exata do site; links externos https/http/mailto continuam podendo ser
//! abertos no navegador do sistema (mesma allowlist de esquema do IPC), mas
//! nunca navegam dentro do WebView do Hub.

use crate::ipc::validation::is_allowed_external_url;
use crate::logger;
use serde::{Deserialize, Serialize};
use tauri::Url;

/// Partição persistente do Go Live (mesmo nome do Electron).
pub const GOLIVE_PARTITION: &str = "persist:golive";
/// Partição persistente do WhatsApp Web (mesmo nome do Electron).
pub const WHATSAPP_PARTITION: &str = "persist:whatsapp";
/// Host exato do site do Go Live (origem da partição e das permissões).
pub const GOLIVE_HOST: &str = "golive.nemtudo.me";
/// Host exato da API/login do Go Live (o OAuth começa em `/auth/oauth/...`).
pub const GOLIVE_API_HOST: &str = "apigolive.nemtudo.me";
/// Host exato do provedor OAuth do Discord usado pelo login do Go Live.
pub const DISCORD_OAUTH_HOST: &str = "discord.com";
/// Allowlist fechada de hosts que podem navegar DENTRO do guest do Go Live:
/// o site, a API/login e o provedor OAuth do Discord. Permissões de mídia e
/// notificação continuam só para `GOLIVE_HOST`.
pub const GOLIVE_GUEST_HOSTS: [&str; 3] = [GOLIVE_HOST, GOLIVE_API_HOST, DISCORD_OAUTH_HOST];
/// Host exato permitido para o guest do WhatsApp Web.
pub const WHATSAPP_HOST: &str = "web.whatsapp.com";
/// URL inicial do Go Live (Início → /groups).
pub const GOLIVE_URL: &str = "https://golive.nemtudo.me/groups";
/// Tela de login do Go Live (primeira tela quando não há sessão/lastPath).
pub const GOLIVE_LOGIN_URL: &str = "https://golive.nemtudo.me/login";
/// URL inicial do WhatsApp Web.
pub const WHATSAPP_URL: &str = "https://web.whatsapp.com/";
/// Allowlist fechada de partições aceitas no IPC.
pub const CHAT_PARTITION_IDS: [&str; 2] = [GOLIVE_PARTITION, WHATSAPP_PARTITION];

/// Limite de tamanho de URL aceita na política de origem (mesmo do IPC).
const URL_MAX_LENGTH: usize = 2048;
/// Limite de tamanho da URL redigida para log (esquema + host + caminho).
const REDACTED_URL_MAX_CHARS: usize = 200;

/// Guest do Chat. A partição define sessão, origem permitida e URL inicial.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatPartition {
    GoLive,
    WhatsApp,
}

impl ChatPartition {
    pub const ALL: [ChatPartition; 2] = [Self::GoLive, Self::WhatsApp];

    /// Nome persistente da partição (`persist:golive` / `persist:whatsapp`).
    pub const fn id(self) -> &'static str {
        match self {
            Self::GoLive => GOLIVE_PARTITION,
            Self::WhatsApp => WHATSAPP_PARTITION,
        }
    }

    /// Identificador curto usado em comandos/logs internos.
    pub const fn kind(self) -> &'static str {
        match self {
            Self::GoLive => "golive",
            Self::WhatsApp => "whatsapp",
        }
    }

    /// `Some` apenas para os nomes exatos das duas partições.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            GOLIVE_PARTITION => Some(Self::GoLive),
            WHATSAPP_PARTITION => Some(Self::WhatsApp),
            _ => None,
        }
    }

    /// Host exato da origem permitida dentro do guest.
    pub const fn host(self) -> &'static str {
        match self {
            Self::GoLive => GOLIVE_HOST,
            Self::WhatsApp => WHATSAPP_HOST,
        }
    }

    /// Origem canônica https (sem barra final) exposta ao renderer.
    pub const fn origin(self) -> &'static str {
        match self {
            Self::GoLive => "https://golive.nemtudo.me",
            Self::WhatsApp => "https://web.whatsapp.com",
        }
    }

    /// URL inicial carregada ao criar o WebView da partição.
    pub const fn initial_url(self) -> &'static str {
        match self {
            Self::GoLive => GOLIVE_URL,
            Self::WhatsApp => WHATSAPP_URL,
        }
    }

    /// Rótulo único do WebView filho na janela principal.
    pub const fn webview_label(self) -> &'static str {
        match self {
            Self::GoLive => "chat-golive",
            Self::WhatsApp => "chat-whatsapp",
        }
    }

    /// Nome da subpasta de dados exclusiva desta partição.
    pub const fn data_dir_name(self) -> &'static str {
        match self {
            Self::GoLive => "golive",
            Self::WhatsApp => "whatsapp",
        }
    }
}

/// Decide o destino de uma navegação disparada pelo site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatNavigationDecision {
    /// Continua dentro do guest (origem exata ou hosts de login/OAuth no Go Live).
    Allow,
    /// Bloqueia no WebView e abre no navegador do sistema (https/http/mailto).
    External,
    /// Esquema perigoso, URL inválida ou fora do permitido: bloqueia sem abrir.
    Block,
}

/// Decide o destino de um `window.open`/`target="_blank"` disparado pelo site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PopupDecision {
    /// Nenhuma janela nova: a própria WebView do guest navega para a URL.
    Guest,
    /// Abre no navegador do sistema (https/http/mailto).
    External,
    /// Bloqueia sem abrir.
    Block,
}

fn parse_strict_https(raw: &str) -> Option<Url> {
    if raw.is_empty() || raw.len() > URL_MAX_LENGTH {
        return None;
    }
    // Controle/espaço em URL bruta é sinal de entrada malformada ou tentativa
    // de injeção no parser; o parser WHATWG removeria parte disso em silêncio.
    if raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    // Porta explícita diferente de 443 (`.port()` fica `None` na porta padrão).
    if url.port().is_some() {
        return None;
    }
    // URL com credenciais não é uma origem normal do site e é recusada.
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    Some(url)
}

fn is_https_host(raw: &str, expected_host: &str) -> bool {
    match parse_strict_https(raw) {
        Some(url) => url
            .host_str()
            .is_some_and(|host| host.eq_ignore_ascii_case(expected_host)),
        None => false,
    }
}

fn is_https_host_in(raw: &str, expected_hosts: &[&str]) -> bool {
    match parse_strict_https(raw) {
        Some(url) => url.host_str().is_some_and(|host| {
            expected_hosts
                .iter()
                .any(|expected| host.eq_ignore_ascii_case(expected))
        }),
        None => false,
    }
}

/// `true` só para https no host exato do Go Live (origem/permissões/lastPath).
pub fn is_golive_url(raw: &str) -> bool {
    is_https_host(raw, GOLIVE_HOST)
}

/// `true` para https nos hosts fixos de NAVEGAÇÃO do guest Go Live: site,
/// API/login (`/auth/oauth/...`) e OAuth do Discord. Nunca libera permissões.
pub fn is_golive_guest_url(raw: &str) -> bool {
    is_https_host_in(raw, &GOLIVE_GUEST_HOSTS)
}

/// `true` só para https no host exato do WhatsApp Web.
pub fn is_whatsapp_url(raw: &str) -> bool {
    is_https_host(raw, WHATSAPP_HOST)
}

/// `true` só para a origem exata da partição (usada pelas permissões de mídia
/// e pela validação do site). No Go Live é somente `golive.nemtudo.me`.
pub fn is_allowed_url_for(partition: ChatPartition, raw: &str) -> bool {
    match partition {
        ChatPartition::GoLive => is_golive_url(raw),
        ChatPartition::WhatsApp => is_whatsapp_url(raw),
    }
}

/// `true` para URLs que podem carregar DENTRO do guest da partição: o Go Live
/// aceita o site e os hosts fixos de login/OAuth; o WhatsApp só a origem exata.
pub fn is_allowed_navigation_url_for(partition: ChatPartition, raw: &str) -> bool {
    match partition {
        ChatPartition::GoLive => is_golive_guest_url(raw),
        ChatPartition::WhatsApp => is_whatsapp_url(raw),
    }
}

/// Classifica uma navegação para a partição: os hosts permitidos do guest
/// continuam nele (no Go Live, site + login/OAuth); http/https/mailto fora
/// deles é externo; o resto é bloqueado.
pub fn classify_navigation(partition: ChatPartition, raw: &str) -> ChatNavigationDecision {
    if is_allowed_navigation_url_for(partition, raw) {
        return ChatNavigationDecision::Allow;
    }
    if is_allowed_external_url(raw) {
        return ChatNavigationDecision::External;
    }
    ChatNavigationDecision::Block
}

/// Classifica um popup para a partição: URL permitida no guest navega o
/// próprio guest (inclusive o popup de OAuth do Go Live), http/https/mailto
/// externo abre no navegador, o resto é bloqueado.
pub fn classify_popup(partition: ChatPartition, raw: &str) -> PopupDecision {
    if is_allowed_navigation_url_for(partition, raw) {
        return PopupDecision::Guest;
    }
    if is_allowed_external_url(raw) {
        return PopupDecision::External;
    }
    PopupDecision::Block
}

/// Redige uma URL para log: esquema + host + caminho, sem query/hash (convites
/// e `state` de OAuth podem carregar token), sem usuário/senha e com limite de
/// ~200 caracteres. Esquemas não-http(s) aparecem só pelo nome do esquema
/// (`mailto:`), para nunca vazar endereço/conteúdo no log.
pub fn redact_chat_url(raw: &str) -> String {
    let Ok(url) = Url::parse(raw) else {
        return "<url inválida>".to_owned();
    };
    let scheme = url.scheme();
    let mut shown = if scheme == "http" || scheme == "https" {
        let host = url.host_str().unwrap_or("");
        let mut value = format!("{scheme}://{host}");
        if let Some(port) = url.port() {
            value.push(':');
            value.push_str(&port.to_string());
        }
        value.push_str(url.path());
        value
    } else {
        format!("{scheme}:")
    };
    if shown.chars().count() > REDACTED_URL_MAX_CHARS {
        shown = shown
            .chars()
            .take(REDACTED_URL_MAX_CHARS - 1)
            .collect::<String>();
        shown.push('…');
    }
    shown
}

/// Política pura de "Inspecionar elemento": só em build não empacotado com
/// `KOLND_HUB_LOG_LEVEL=debug` (case-insensitive, espaços nas pontas ignorados).
pub fn is_inspect_allowed(packaged: bool, log_level: Option<&str>) -> bool {
    !packaged && log_level.is_some_and(|level| level.trim().eq_ignore_ascii_case("debug"))
}

/// Estado real da inspeção neste processo: build não empacotado (debug) e
/// variável de log em `debug`.
pub fn inspect_element_allowed() -> bool {
    let log_level = std::env::var(logger::ENV_LOG_LEVEL).ok();
    is_inspect_allowed(crate::updates::is_packaged_build(), log_level.as_deref())
}

// Testes co-localizados (allowlist de origem, navegação, popup, redação e inspeção).
#[cfg(test)]
#[path = "origin.test.rs"]
mod tests;
