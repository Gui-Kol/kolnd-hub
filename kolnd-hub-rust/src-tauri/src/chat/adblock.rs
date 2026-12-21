//! Bloqueador de anúncios da sessão do Chat (Task 20).
//!
//! FRONTEIRA: a lista é curada, estática e embutida no binário — nenhum
//! download remoto, nenhuma telemetria e nenhuma URL/domínio visitado é
//! persistido. O casamento é pelo SUFIXO do hostname (`ads.example.com` cobre
//! subdomínios) e a allowlist tem precedência total para nunca quebrar Go Live,
//! login/OAuth, Discord, captcha, áudio, vídeo ou anexos do Chat.
//!
//! O bloqueador vale SOMENTE para a sessão do Chat (partição
//! `persist:golive`, mesma abrangência do Electron). O wry/Tauri 2 não expõe
//! o `webRequest.onBeforeRequest` do Electron; por isso a lista canônica e a
//! decisão ficam aqui em Rust (puras, testadas) e um script de inicialização
//! local gerado a partir da MESMA lista cancela as requisições conhecidas
//! dentro do guest (fetch/XHR/beacon e elementos de mídia/script/iframe
//! inseridos na página). Nada é baixado da rede.

#![allow(dead_code)]

use super::origin::{ChatPartition, GOLIVE_HOST};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// Estado padrão do bloqueador (ligado, mesmo contrato do Electron).
pub const CHAT_AD_BLOCK_DEFAULT_ENABLED: bool = true;

/// Domínios de anúncio/rastreamento conhecidos (mesma lista curada do
/// Electron). Só entram domínios cujo único papel é anúncio/tracking —
/// buscadores, CDNs, tag managers e hosts do próprio site ficam de fora para
/// não arriscar funcionalidade do Go Live.
pub const CHAT_AD_BLOCKLIST: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "adservice.google.com",
    "google-analytics.com",
    "amazon-adsystem.com",
    "scorecardresearch.com",
    "adnxs.com",
    "criteo.com",
    "criteo.net",
    "taboola.com",
    "outbrain.com",
    "adsrvr.org",
    "pubmatic.com",
    "rubiconproject.com",
    "openx.net",
    "casalemedia.com",
    "moatads.com",
    "adcolony.com",
    "applovin.com",
    "chartboost.com",
    "inmobi.com",
    "smartadserver.com",
    "adform.net",
    "adsafeprotected.com",
    "adroll.com",
    "bidswitch.net",
    "contextweb.com",
    "exponential.com",
    "gumgum.com",
    "indexexchange.com",
    "media.net",
    "mgid.com",
    "nativeads.com",
    "quantserve.com",
    "serving-sys.com",
    "sharethrough.com",
    "spotxchange.com",
    "teads.tv",
    "triplelift.com",
    "yieldmo.com",
    "zemanta.com",
    "33across.com",
    "bluekai.com",
    "demdex.net",
    "everesttech.net",
    "krxd.net",
    "rlcdn.net",
    "tapad.com",
    "tribalfusion.com",
];

/// Hosts que NUNCA são bloqueados, mesmo que algum domínio da lista seja
/// parecido. Cobre o site, login/OAuth do Discord, captcha e serviços de
/// status; o matcher também trata subdomínios como permitidos (ex.:
/// `cdn.discordapp.com`), preservando áudio/vídeo/anexos do Chat.
pub const CHAT_AD_ALLOWLIST: &[&str] = &[
    GOLIVE_HOST,
    "apigolive.nemtudo.me",
    "discord.com",
    "discordapp.com",
    "discordapp.net",
    "discord.gg",
    "discord.media",
    "discordstatus.com",
    "hcaptcha.com",
    "recaptcha.net",
];

/// Tipos de recurso que podem ser cancelados. `mainFrame` e `webSocket` nunca
/// entram: derrubar a página ou o socket do site quebraria o Chat. `xhr` é o
/// nome usado pelo Electron para XMLHttpRequest; `xmlhttprequest`/`fetch`
/// ficam aceitos por compatibilidade.
pub const CHAT_AD_BLOCKED_RESOURCE_TYPES: &[&str] = &[
    "image",
    "script",
    "stylesheet",
    "subFrame",
    "media",
    "other",
    "xhr",
    "xmlhttprequest",
    "fetch",
];

/// `true` somente para a partição do Go Live (mesma sessão do bloqueador no
/// Electron: nenhuma outra sessão/partição do Hub é afetada).
pub const fn adblock_applies_to(partition: ChatPartition) -> bool {
    matches!(partition, ChatPartition::GoLive)
}

/// Requisição avaliada pelo bloqueador (pura, sem I/O).
#[derive(Debug, Clone, Copy)]
pub struct ChatAdBlockRequest<'a> {
    pub url: &'a str,
    pub resource_type: &'a str,
    pub enabled: bool,
    /// Origens (hostnames ou URLs) onde o bloqueador foi desativado.
    pub disabled_origins: &'a [String],
    /// Origem da página do guest; se estiver desativada, nada é bloqueado.
    pub page_origin: Option<&'a str>,
}

impl<'a> ChatAdBlockRequest<'a> {
    /// Requisição simples de requisição http(s) com o bloqueador ligado.
    pub fn new(url: &'a str, resource_type: &'a str) -> Self {
        Self {
            url,
            resource_type,
            enabled: true,
            disabled_origins: &[],
            page_origin: None,
        }
    }
}

/// `true` só quando o valor persistido explicitamente diz "desligado".
/// Qualquer outro valor (ausente, lixo, instalação antiga) mantém o padrão
/// ligado, espelhando o `parseAdBlockToggle` do Electron.
pub fn parse_ad_block_toggle(raw: Option<&Value>) -> bool {
    !matches!(raw, Some(Value::Bool(false)))
}

/// `true` para IPv4/IPv6 literais — não bloqueamos IPs (só hostnames
/// conhecidos).
fn is_ip_hostname(hostname: &str) -> bool {
    if hostname.starts_with('[') && hostname.ends_with(']') {
        return true;
    }
    let parts: Vec<&str> = hostname.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    parts.iter().all(|part| {
        !part.is_empty()
            && part.len() <= 3
            && part.chars().all(|ch| ch.is_ascii_digit())
            && part.parse::<u16>().is_ok_and(|n| n <= 255)
    })
}

/// Casamento por sufixo de hostname: `example.com` cobre `a.example.com`.
fn matches_host(hostname: &str, domain: &str) -> bool {
    hostname == domain || hostname.ends_with(&format!(".{domain}"))
}

fn hostname_from_url(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    let url = tauri::Url::parse(raw).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?;
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

/// Normaliza a lista de origens onde o usuário desativou o bloqueador. Aceita
/// strings com ou sem esquema (`https://sala.example.com`, `sala.example.com`)
/// e devolve só hostnames minúsculos, sem duplicatas. Valores inválidos são
/// descartados.
pub fn normalize_ad_block_disabled_origins(raw: &[String]) -> Vec<String> {
    let mut result = Vec::new();
    for item in raw {
        let value = item.trim();
        if value.is_empty() {
            continue;
        }
        let candidate = if value.contains("://") {
            value.to_owned()
        } else {
            format!("https://{value}")
        };
        let Ok(url) = tauri::Url::parse(&candidate) else {
            continue;
        };
        if url.scheme() != "http" && url.scheme() != "https" {
            continue;
        }
        let Some(host) = url.host_str() else {
            continue;
        };
        let hostname = host.to_ascii_lowercase();
        if hostname.is_empty() || result.iter().any(|seen| seen == &hostname) {
            continue;
        }
        result.push(hostname);
    }
    result
}

/// Decide se uma requisição da sessão do Chat deve ser cancelada. Puro e
/// tolerante: URL inválida/não http(s), `mainFrame`, `webSocket`, IP literal,
/// host da allowlist (inclusive subdomínios) e bloqueador desligado devolvem
/// `false`. O bloqueio é sempre por sufixo do hostname da lista curada.
pub fn should_block_chat_request(input: &ChatAdBlockRequest<'_>) -> bool {
    if !input.enabled {
        return false;
    }
    if !CHAT_AD_BLOCKED_RESOURCE_TYPES.contains(&input.resource_type) {
        return false;
    }
    let Some(hostname) = hostname_from_url(input.url) else {
        return false;
    };
    if is_ip_hostname(&hostname) {
        return false;
    }

    // Allowlist de primeira classe: site, login, Discord, captcha e subdomínios.
    for allowed in CHAT_AD_ALLOWLIST {
        if matches_host(&hostname, allowed) {
            return false;
        }
    }

    // "Desativar neste site": a origem da página dispensada não bloqueia nada.
    if !input.disabled_origins.is_empty() {
        if let Some(page_host) = input.page_origin.and_then(hostname_from_url) {
            let disabled = normalize_ad_block_disabled_origins(input.disabled_origins);
            if disabled.iter().any(|origin| origin == &page_host) {
                return false;
            }
        }
    }

    CHAT_AD_BLOCKLIST
        .iter()
        .any(|blocked| matches_host(&hostname, blocked))
}

/// Script local injetado apenas nos guests do Chat do Go Live. Instala um
/// bloqueio leve no documentos do site usando a MESMA lista estática acima:
/// cancela `fetch`, `XMLHttpRequest` e `sendBeacon` para domínios de
/// anúncio/rastreamento e neutraliza elementos de anúncio inseridos depois
/// (`script`, `img`, `iframe`, `link`, mídia). A allowlist sempre vence e nada
/// é baixado da rede. A flag `window.__kolndChatAdBlockEnabled` reflete o
/// estado atual (o toggle em runtime usa `chat_adblock_toggle_script`).
pub fn chat_adblock_init_script() -> String {
    chat_adblock_init_script_with(CHAT_AD_BLOCK_DEFAULT_ENABLED)
}

/// Variante do script de inicialização com o estado inicial do bloqueador.
pub fn chat_adblock_init_script_with(enabled: bool) -> String {
    let blocklist = serde_json::to_string(CHAT_AD_BLOCKLIST).unwrap_or_else(|_| "[]".to_owned());
    let allowlist = serde_json::to_string(CHAT_AD_ALLOWLIST).unwrap_or_else(|_| "[]".to_owned());
    let resource_types =
        serde_json::to_string(CHAT_AD_BLOCKED_RESOURCE_TYPES).unwrap_or_else(|_| "[]".to_owned());
    let enabled_flag = if enabled { "true" } else { "false" };
    format!(
        r#"window.__kolndChatAdBlockEnabled = {enabled_flag};
(function () {{
  if (window.__kolndChatAdBlockInstalled) return;
  window.__kolndChatAdBlockInstalled = true;
  var blocklist = {blocklist};
  var allowlist = {allowlist};
  var blockedTypes = new Set({resource_types});
  function isIp(host) {{
    if (!host) return false;
    if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']') return true;
    var parts = host.split('.');
    if (parts.length !== 4) return false;
    return parts.every(function (part) {{
      return /^\d{{1,3}}$/.test(part) && Number(part) <= 255;
    }});
  }}
  function matches(host, domain) {{
    return host === domain || host.slice(-(domain.length + 1)) === '.' + domain;
  }}
  function hostFromUrl(raw) {{
    if (typeof raw !== 'string' || !raw) return null;
    try {{
      var url = new URL(raw, location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      var host = url.hostname.toLowerCase();
      return host || null;
    }} catch (e) {{
      return null;
    }}
  }}
  function shouldBlock(raw, type) {{
    try {{
      if (window.__kolndChatAdBlockEnabled === false) return false;
      if (!blockedTypes.has(type)) return false;
      var host = hostFromUrl(raw);
      if (!host || isIp(host)) return false;
      for (var i = 0; i < allowlist.length; i++) {{
        if (matches(host, allowlist[i])) return false;
      }}
      for (var j = 0; j < blocklist.length; j++) {{
        if (matches(host, blocklist[j])) return true;
      }}
    }} catch (e) {{}}
    return false;
  }}
  if (typeof window.fetch === 'function') {{
    var originalFetch = window.fetch;
    window.fetch = function (input, init) {{
      var raw = typeof input === 'string'
        ? input
        : (input && typeof input.url === 'string' ? input.url : '');
      if (shouldBlock(raw, 'fetch')) {{
        return Promise.reject(new TypeError('Requisição bloqueada pelo bloqueador de anúncios do Chat.'));
      }}
      return originalFetch.apply(this, arguments);
    }};
  }}
  if (typeof window.XMLHttpRequest === 'function') {{
    var XHR = window.XMLHttpRequest;
    var originalOpen = XHR.prototype.open;
    var originalSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {{
      try {{
        this.__kolndAdBlocked = shouldBlock(String(url || ''), 'xhr');
      }} catch (e) {{
        this.__kolndAdBlocked = false;
      }}
      if (this.__kolndAdBlocked) {{
        return originalOpen.call(this, method, 'about:blank', true);
      }}
      return originalOpen.apply(this, arguments);
    }};
    XHR.prototype.send = function () {{
      if (this.__kolndAdBlocked) {{
        try {{ this.abort(); }} catch (e) {{}}
        return;
      }}
      return originalSend.apply(this, arguments);
    }};
  }}
  if (typeof navigator.sendBeacon === 'function') {{
    var originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {{
      if (shouldBlock(String(url || ''), 'xhr')) return false;
      return originalBeacon(url, data);
    }};
  }}
  function cleanElement(element) {{
    if (!element || element.nodeType !== 1) return;
    var tag = String(element.tagName || '').toLowerCase();
    var type = tag === 'script' ? 'script'
      : (tag === 'img' ? 'image'
      : (tag === 'iframe' ? 'subFrame'
      : ((tag === 'link' || tag === 'style') ? 'stylesheet'
      : ((tag === 'audio' || tag === 'video' || tag === 'source') ? 'media' : null))));
    if (!type) return;
    var raw = element.getAttribute && (element.getAttribute('src') || element.getAttribute('href'));
    if (raw && shouldBlock(raw, type)) {{
      try {{
        element.remove();
      }} catch (e) {{}}
    }}
  }}
  var observer = new MutationObserver(function (mutations) {{
    for (var i = 0; i < mutations.length; i++) {{
      var added = mutations[i].addedNodes || [];
      for (var j = 0; j < added.length; j++) {{
        var node = added[j];
        cleanElement(node);
        if (node && node.querySelectorAll) {{
          var nested = node.querySelectorAll('script,img,iframe,link,audio,video,source');
          for (var k = 0; k < nested.length; k++) cleanElement(nested[k]);
        }}
      }}
    }}
  }});
  if (document.documentElement) {{
    observer.observe(document.documentElement, {{ childList: true, subtree: true }});
  }}
}})();"#
    )
}

/// Script curto aplicado ao guest Go Live já montado para ligar/desligar o
/// bloqueador em runtime (sem recriar o WebView nem tocar na sessão).
pub fn chat_adblock_toggle_script(enabled: bool) -> String {
    format!(
        "window.__kolndChatAdBlockEnabled = {};",
        if enabled { "true" } else { "false" }
    )
}

/// Contador agregado de requisições bloqueadas nesta execução do Hub.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ChatAdBlockStats {
    pub blocked: u64,
}

/// Estado de sessão do bloqueador do Chat: toggle e contador só em memória
/// (nunca persistidos no disco).
#[derive(Debug)]
pub struct ChatAdBlockState {
    enabled: AtomicBool,
    blocked: AtomicU64,
}

impl Default for ChatAdBlockState {
    fn default() -> Self {
        Self::new()
    }
}

impl ChatAdBlockState {
    pub fn new() -> Self {
        Self::with_enabled(CHAT_AD_BLOCK_DEFAULT_ENABLED)
    }

    pub fn with_enabled(enabled: bool) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            blocked: AtomicU64::new(0),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Release);
    }

    /// Incrementa o contador agregado (satura no teto de `u64`).
    pub fn record_blocked(&self) -> u64 {
        let mut previous = self.blocked.load(Ordering::Relaxed);
        loop {
            let next = previous.saturating_add(1);
            match self.blocked.compare_exchange_weak(
                previous,
                next,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return next,
                Err(actual) => previous = actual,
            }
        }
    }

    pub fn blocked(&self) -> u64 {
        self.blocked.load(Ordering::Acquire)
    }

    /// Zera o contador (limpeza da sessão/recriação do guest).
    pub fn reset_stats(&self) {
        self.blocked.store(0, Ordering::Release);
    }

    pub fn stats(&self) -> ChatAdBlockStats {
        ChatAdBlockStats {
            blocked: self.blocked(),
        }
    }
}

// Testes co-localizados (lista curada, allowlist, bloqueio e script local).
#[cfg(test)]
#[path = "adblock.test.rs"]
mod tests;
