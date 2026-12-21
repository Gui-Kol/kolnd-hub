//! Mídia do Chat (Task 18): microfone, câmera, compartilhamento de tela, áudio
//! do sistema (loopback) e seletor de fontes de tela/janela.
//!
//! Regras de ouro:
//! - nada é capturado continuamente antes da resposta explícita do usuário:
//!   a listagem de fontes gera apenas miniaturas estáticas para o seletor e
//!   um pedido pendente; a escolha (ou cancelamento) resolve o pedido;
//! - o renderer nunca escolhe fonte arbitrária: só um id da lista capturada no
//!   pedido atual (a resposta devolve apenas o id escolhido);
//! - microfone/câmera respeitam a decisão explícita do usuário
//!   (`allowed` / `blocked` / `prompt`); com `prompt`, o WebView2 pergunta ao
//!   usuário e o Hub avisa o renderer;
//! - compartilhamento de tela só é permitido na origem exata do Go Live e
//!   apenas depois de uma resposta explícita com `sourceId`;
//! - áudio do sistema (loopback) só existe no Windows e nunca é ligado sem
//!   consentimento explícito;
//! - sem telemetria: os nomes/títulos de janela nunca vão para o log — só
//!   contagens e tipos.

#![allow(dead_code)]

use crate::chat::origin::{is_allowed_url_for, ChatPartition};
use crate::logger;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter};

/// Evento enviado à janela principal com o pedido normalizado do seletor de
/// tela (`chat:display-request`, equivalente ao Electron).
pub const CHAT_DISPLAY_REQUEST_EVENT: &str = "chat:display-request";
/// Evento enviado à janela principal quando o pedido é resolvido/cancelado
/// (`chat:respond-display-request`).
pub const CHAT_DISPLAY_RESPONSE_EVENT: &str = "chat:respond-display-request";

/// Teto de fontes exibidas no seletor (miniaturas de janelas podem ser pesadas).
pub const CHAT_DISPLAY_MAX_SOURCES: usize = 50;
/// Tamanho máximo das miniaturas estáticas do seletor (mesmo do Electron).
pub const CHAT_DISPLAY_THUMBNAIL_WIDTH: u32 = 320;
pub const CHAT_DISPLAY_THUMBNAIL_HEIGHT: u32 = 180;
/// Limite de segurança para um data URL de miniatura (~512 KB).
pub const CHAT_DISPLAY_MAX_THUMBNAIL_CHARS: usize = 512 * 1024;
/// Limite de segurança para um data URL de ícone de janela (~128 KB).
pub const CHAT_DISPLAY_MAX_ICON_CHARS: usize = 128 * 1024;
/// Se o renderer não responder, o pedido é cancelado nesse prazo.
pub const CHAT_DISPLAY_REQUEST_TIMEOUT_MS: u64 = 30_000;
/// Limites de tamanho dos campos aceitos na resposta do renderer.
pub const CHAT_DISPLAY_MAX_REQUEST_ID: usize = 200;
pub const CHAT_DISPLAY_MAX_SOURCE_ID: usize = 256;
pub const CHAT_DISPLAY_MAX_SOURCE_NAME: usize = 120;
pub const CHAT_DISPLAY_MAX_DISPLAY_ID: usize = 64;
/// Janela de validade do consentimento de compartilhamento de tela (o site
/// pode pedir `getDisplayMedia` logo após o usuário confirmar o seletor).
pub const CHAT_DISPLAY_CONSENT_TTL_MS: u64 = 60_000;
/// Evento enviado à janela principal quando o guest pede microfone/câmera e a
/// decisão está em `prompt`.
pub const CHAT_MEDIA_PERMISSION_EVENT: &str = "chat:media-permission-request";
/// Tipos de permissão de mídia controlados pelo Hub.
pub const CHAT_MEDIA_KINDS: [&str; 2] = ["microphone", "camera"];
/// Estados possíveis da permissão de mídia.
pub const CHAT_MEDIA_PERMISSION_STATES: [&str; 3] = ["allowed", "blocked", "prompt"];

/// Permissão de mídia do Chat (microfone ou câmera).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatMediaKind {
    Microphone,
    Camera,
}

impl ChatMediaKind {
    pub const ALL: [ChatMediaKind; 2] = [Self::Microphone, Self::Camera];

    pub const fn id(self) -> &'static str {
        match self {
            Self::Microphone => "microphone",
            Self::Camera => "camera",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "microphone" => Some(Self::Microphone),
            "camera" => Some(Self::Camera),
            _ => None,
        }
    }
}

/// Decisão do usuário para microfone/câmera.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MediaPermissionState {
    Allowed,
    Blocked,
    #[default]
    Prompt,
}

impl MediaPermissionState {
    pub const ALL: [MediaPermissionState; 3] = [Self::Allowed, Self::Blocked, Self::Prompt];

    pub const fn id(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::Blocked => "blocked",
            Self::Prompt => "prompt",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "allowed" => Some(Self::Allowed),
            "blocked" => Some(Self::Blocked),
            "prompt" => Some(Self::Prompt),
            _ => None,
        }
    }
}

/// Estados de microfone e câmera (default: `prompt`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MediaPermissionStates {
    pub microphone: MediaPermissionState,
    pub camera: MediaPermissionState,
}

impl MediaPermissionStates {
    pub const fn get(self, kind: ChatMediaKind) -> MediaPermissionState {
        match kind {
            ChatMediaKind::Microphone => self.microphone,
            ChatMediaKind::Camera => self.camera,
        }
    }

    pub fn set(&mut self, kind: ChatMediaKind, state: MediaPermissionState) {
        match kind {
            ChatMediaKind::Microphone => self.microphone = state,
            ChatMediaKind::Camera => self.camera = state,
        }
    }
}

/// Snapshot exposto ao renderer: permissões atuais + disponibilidade do loopback.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMediaPermissionSnapshot {
    pub microphone: MediaPermissionState,
    pub camera: MediaPermissionState,
    pub loopback_available: bool,
}

/// Status completo da mídia do Chat para o renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMediaStatus {
    pub microphone: MediaPermissionState,
    pub camera: MediaPermissionState,
    pub loopback_available: bool,
    pub max_sources: u32,
    pub thumbnail_width: u32,
    pub thumbnail_height: u32,
    pub request_timeout_ms: u64,
}

/// Fonte de tela/janela já normalizada (dados seguros para o renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDisplaySource {
    pub id: String,
    pub name: String,
    pub thumbnail_data_url: Option<String>,
    pub icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_id: Option<String>,
    pub is_screen: bool,
    pub thumbnail_width: u32,
    pub thumbnail_height: u32,
}

/// Fonte bruta vinda da enumeração do sistema (antes da normalização).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RawDisplaySource {
    pub id: String,
    pub name: String,
    pub thumbnail_data_url: Option<String>,
    pub icon_data_url: Option<String>,
    pub display_id: Option<String>,
    pub is_screen: Option<bool>,
}

/// Pedido de compartilhamento de tela enviado ao renderer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDisplayRequestPayload {
    pub request_id: String,
    pub sources: Vec<ChatDisplaySource>,
    pub audio_available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Resolução de um pedido de compartilhamento (`sourceId: null` = cancelou).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDisplayResolution {
    pub request_id: String,
    pub source_id: Option<String>,
    pub audio: bool,
    pub cancelled: bool,
}

/// Payload do evento `chat:media-permission-request` (sem URL/título).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMediaPermissionRequestPayload {
    pub kind: ChatMediaKind,
    pub partition: String,
}

/// Informação mínima de um pedido pendente (validação da resposta).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DisplayPendingInfo {
    pub request_id: String,
    pub source_ids: Vec<String>,
    pub audio_available: bool,
}

/// Resultado do processamento de uma resposta do renderer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DisplayRespondOutcome {
    Resolved {
        source_id: Option<String>,
        audio: bool,
        cancelled: bool,
    },
    UnknownRequest,
    UnknownSource,
    AudioUnavailable,
    Expired,
}

/// Decisão da política de permissão do WebView2 (pura, testável).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PermissionDecision {
    pub response: PermissionResponse,
    pub granted: bool,
    pub request_to_renderer: Option<ChatMediaKind>,
}

#[derive(Debug, Clone)]
struct PendingDisplayRequest {
    source_ids: Vec<String>,
    audio_available: bool,
    expires_at: Instant,
}

#[derive(Debug, Default)]
struct MediaInner {
    permissions: MediaPermissionStates,
    pending_display: HashMap<String, PendingDisplayRequest>,
    last_permission_request: Option<ChatMediaPermissionRequestPayload>,
    display_consent_until: Option<Instant>,
}

/// Estado compartilhado da mídia do Chat (permissões, pedidos pendentes e
/// consentimento explícito de compartilhamento de tela).
#[derive(Debug, Default)]
pub struct ChatMediaState {
    inner: Mutex<MediaInner>,
}

impl ChatMediaState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_inner(&self) -> MutexGuard<'_, MediaInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn permission_states(&self) -> MediaPermissionStates {
        self.lock_inner().permissions
    }

    pub fn permission_snapshot(&self) -> ChatMediaPermissionSnapshot {
        let permissions = self.permission_states();
        ChatMediaPermissionSnapshot {
            microphone: permissions.microphone,
            camera: permissions.camera,
            loopback_available: is_display_audio_available(),
        }
    }

    pub fn status(&self) -> ChatMediaStatus {
        let permissions = self.permission_states();
        ChatMediaStatus {
            microphone: permissions.microphone,
            camera: permissions.camera,
            loopback_available: is_display_audio_available(),
            max_sources: CHAT_DISPLAY_MAX_SOURCES as u32,
            thumbnail_width: CHAT_DISPLAY_THUMBNAIL_WIDTH,
            thumbnail_height: CHAT_DISPLAY_THUMBNAIL_HEIGHT,
            request_timeout_ms: CHAT_DISPLAY_REQUEST_TIMEOUT_MS,
        }
    }

    /// Aplica a decisão explícita do usuário para microfone/câmera.
    pub fn set_permission(&self, kind: ChatMediaKind, state: MediaPermissionState) {
        self.lock_inner().permissions.set(kind, state);
    }

    /// Registra o último pedido do site (para diagnóstico/estado da UI).
    pub fn record_permission_request(&self, kind: ChatMediaKind, partition: ChatPartition) {
        self.lock_inner().last_permission_request = Some(ChatMediaPermissionRequestPayload {
            kind,
            partition: partition.kind().to_owned(),
        });
    }

    pub fn last_permission_request(&self) -> Option<ChatMediaPermissionRequestPayload> {
        self.lock_inner().last_permission_request.clone()
    }

    /// Cria um pedido de compartilhamento pendente com timeout padrão de 30 s.
    pub fn create_display_request(
        &self,
        request_id: &str,
        sources: &[ChatDisplaySource],
        audio_available: bool,
        now: Instant,
    ) -> bool {
        self.create_display_request_with_timeout(
            request_id,
            sources,
            audio_available,
            now,
            Duration::from_millis(CHAT_DISPLAY_REQUEST_TIMEOUT_MS),
        )
    }

    /// Variante com timeout explícito (testes e fluxos controlados).
    pub fn create_display_request_with_timeout(
        &self,
        request_id: &str,
        sources: &[ChatDisplaySource],
        audio_available: bool,
        now: Instant,
        timeout: Duration,
    ) -> bool {
        if request_id.is_empty() || request_id.len() > CHAT_DISPLAY_MAX_REQUEST_ID {
            return false;
        }
        let mut inner = self.lock_inner();
        prune_expired(&mut inner, now);
        if inner.pending_display.contains_key(request_id) {
            return false;
        }
        inner.pending_display.insert(
            request_id.to_owned(),
            PendingDisplayRequest {
                source_ids: sources.iter().map(|source| source.id.clone()).collect(),
                audio_available,
                expires_at: now + timeout,
            },
        );
        true
    }

    /// Limpa pedidos expirados sem chamar callbacks (o renderer expira junto).
    pub fn prune_expired_display_requests(&self, now: Instant) -> usize {
        prune_expired(&mut self.lock_inner(), now)
    }

    pub fn pending_info(&self, request_id: &str, now: Instant) -> Option<DisplayPendingInfo> {
        let mut inner = self.lock_inner();
        prune_expired(&mut inner, now);
        inner
            .pending_display
            .get(request_id)
            .map(|entry| DisplayPendingInfo {
                request_id: request_id.to_owned(),
                source_ids: entry.source_ids.clone(),
                audio_available: entry.audio_available,
            })
    }

    pub fn pending_count(&self, now: Instant) -> usize {
        let mut inner = self.lock_inner();
        prune_expired(&mut inner, now);
        inner.pending_display.len()
    }

    /// Resolve um pedido pendente com a fonte escolhida ou cancelamento.
    /// Nada é resolvido para pedido inexistente/expirado ou fonte fora da
    /// lista capturada no pedido atual.
    pub fn respond_display(
        &self,
        request_id: &str,
        source_id: Option<String>,
        audio: bool,
        now: Instant,
    ) -> DisplayRespondOutcome {
        let mut inner = self.lock_inner();
        prune_expired(&mut inner, now);
        let Some(entry) = inner.pending_display.get(request_id) else {
            return DisplayRespondOutcome::UnknownRequest;
        };
        if let Some(chosen) = source_id.as_deref() {
            if !entry.source_ids.iter().any(|id| id == chosen) {
                return DisplayRespondOutcome::UnknownSource;
            }
        }
        if audio && !entry.audio_available {
            return DisplayRespondOutcome::AudioUnavailable;
        }
        let audio_available = entry.audio_available;
        inner.pending_display.remove(request_id);
        let cancelled = source_id.is_none();
        let effective_audio = !cancelled && audio && audio_available;
        if cancelled {
            inner.display_consent_until = None;
        } else {
            inner.display_consent_until =
                Some(now + Duration::from_millis(CHAT_DISPLAY_CONSENT_TTL_MS));
        }
        logger::info(
            "chat",
            if cancelled {
                "compartilhamento de tela cancelado pelo usuário"
            } else if effective_audio {
                "compartilhamento de tela iniciado (áudio do sistema: sim)"
            } else {
                "compartilhamento de tela iniciado (áudio do sistema: não)"
            },
        );
        DisplayRespondOutcome::Resolved {
            source_id: if cancelled { None } else { source_id },
            audio: effective_audio,
            cancelled,
        }
    }

    /// `true` quando o usuário acabou de escolher uma fonte explicitamente e o
    /// site pode iniciar a captura (janela curta de consentimento).
    pub fn has_display_consent(&self, now: Instant) -> bool {
        self.lock_inner()
            .display_consent_until
            .is_some_and(|until| now < until)
    }
}

fn prune_expired(inner: &mut MediaInner, now: Instant) -> usize {
    let before = inner.pending_display.len();
    inner
        .pending_display
        .retain(|_, entry| now < entry.expires_at);
    before - inner.pending_display.len()
}

/// Loopback de áudio do sistema só existe no Windows (mesma regra do Electron).
pub const fn is_display_audio_available() -> bool {
    cfg!(windows)
}

/// Limpa nome visível vindo do sistema: remove caracteres de controle, colapsa
/// espaços e trunca em `CHAT_DISPLAY_MAX_SOURCE_NAME` com reticências.
pub fn sanitize_source_name(raw: &str, is_screen: bool) -> String {
    let mut cleaned = String::new();
    let mut pending_space = false;
    for ch in raw.trim().chars() {
        if ch.is_control() {
            if !cleaned.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !cleaned.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            cleaned.push(' ');
            pending_space = false;
        }
        cleaned.push(ch);
    }
    if cleaned.is_empty() {
        return if is_screen { "Tela" } else { "Janela" }.to_owned();
    }
    if cleaned.chars().count() > CHAT_DISPLAY_MAX_SOURCE_NAME {
        let mut truncated: String = cleaned
            .chars()
            .take(CHAT_DISPLAY_MAX_SOURCE_NAME - 1)
            .collect();
        truncated.push('…');
        return truncated;
    }
    cleaned
}

fn is_valid_data_url(raw: &str, max_chars: usize) -> bool {
    raw.starts_with("data:image/")
        && raw.len() <= max_chars
        && !raw.chars().any(|ch| ch.is_control() || ch.is_whitespace())
}

fn sanitize_data_url(value: Option<&str>, max_chars: usize) -> Option<String> {
    let raw = value?;
    if is_valid_data_url(raw, max_chars) {
        Some(raw.to_owned())
    } else {
        None
    }
}

/// Normaliza e limita as fontes antes de enviá-las ao renderer. Descarta ids
/// vazios/duplicados/inválidos, nomes com controle, miniaturas/ícones que não
/// sejam `data:image/…` ou acima do limite, e o excedente acima de 50.
pub fn normalize_chat_display_sources(input: &[RawDisplaySource]) -> Vec<ChatDisplaySource> {
    let mut result = Vec::new();
    let mut seen: Vec<String> = Vec::new();

    for raw in input {
        if result.len() >= CHAT_DISPLAY_MAX_SOURCES {
            break;
        }
        let id = raw.id.trim();
        if id.is_empty()
            || id.len() > CHAT_DISPLAY_MAX_SOURCE_ID
            || id.chars().any(|ch| ch.is_control() || ch.is_whitespace())
            || seen.iter().any(|existing| existing == id)
        {
            continue;
        }
        let is_screen = raw.is_screen.unwrap_or_else(|| id.starts_with("screen:"));
        let name = sanitize_source_name(&raw.name, is_screen);
        let thumbnail_data_url = sanitize_data_url(
            raw.thumbnail_data_url.as_deref(),
            CHAT_DISPLAY_MAX_THUMBNAIL_CHARS,
        );
        let icon_data_url =
            sanitize_data_url(raw.icon_data_url.as_deref(), CHAT_DISPLAY_MAX_ICON_CHARS);
        let display_id = if is_screen {
            raw.display_id
                .as_deref()
                .map(str::trim)
                .filter(|value| {
                    !value.is_empty()
                        && value.len() <= CHAT_DISPLAY_MAX_DISPLAY_ID
                        && !value
                            .chars()
                            .any(|ch| ch.is_control() || ch.is_whitespace())
                })
                .map(str::to_owned)
        } else {
            None
        };
        result.push(ChatDisplaySource {
            id: id.to_owned(),
            name,
            thumbnail_data_url,
            icon_data_url,
            display_id,
            is_screen,
            thumbnail_width: CHAT_DISPLAY_THUMBNAIL_WIDTH,
            thumbnail_height: CHAT_DISPLAY_THUMBNAIL_HEIGHT,
        });
        seen.push(id.to_owned());
    }

    result
}

/// Enumera e normaliza as fontes de tela/janela disponíveis (miniaturas
/// estáticas 320×180). No Windows usa Win32/GDI; em outros sistemas devolve
/// lista vazia (o seletor mostra "nenhuma tela disponível").
pub fn list_chat_display_sources(max_sources: usize) -> Vec<ChatDisplaySource> {
    let limit = max_sources.clamp(1, CHAT_DISPLAY_MAX_SOURCES);
    let raw = crate::chat::sources::enumerate_display_sources(limit);
    normalize_chat_display_sources(&raw)
}

/// Gera um id opaco de pedido de compartilhamento (sem depender de UUID).
pub fn next_display_request_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!(
        "display-{:x}-{:x}-{:x}",
        std::process::id(),
        nanos,
        sequence
    )
}

/// Nome pt-BR do tipo de permissão (só para log/UI; nunca inclui URL/título).
pub fn permission_kind_label(kind: PermissionKind) -> &'static str {
    match kind {
        PermissionKind::Microphone => "microfone",
        PermissionKind::Camera => "câmera",
        PermissionKind::DisplayCapture => "compartilhamento de tela",
        PermissionKind::Notifications => "notificações",
        PermissionKind::ClipboardRead => "área de transferência (leitura)",
        _ => "outra",
    }
}

/// Política pura de permissão do WebView2 para os guests do Chat:
/// - só a origem exata da partição recebe qualquer permissão;
/// - microfone/câmera seguem a decisão do usuário (`allowed` = concede,
///   `blocked` = nega, `prompt` = deixa o WebView2 perguntar e avisa o Hub);
/// - notificações são concedidas na origem exata (o usuário ainda pode negar
///   no próprio site), como no Electron;
/// - compartilhamento de tela só no Go Live e só após consentimento explícito
///   do seletor (nunca automático);
/// - todo o resto é negado.
pub fn evaluate_permission_request(
    partition: ChatPartition,
    kind: PermissionKind,
    requesting_url: Option<&str>,
    states: MediaPermissionStates,
    display_consent: bool,
) -> PermissionDecision {
    let origin_allowed = requesting_url.is_some_and(|url| is_allowed_url_for(partition, url));
    if !origin_allowed {
        return PermissionDecision {
            response: PermissionResponse::Deny,
            granted: false,
            request_to_renderer: None,
        };
    }

    let decide_media = |state: MediaPermissionState, requested: ChatMediaKind| match state {
        MediaPermissionState::Allowed => PermissionDecision {
            response: PermissionResponse::Allow,
            granted: true,
            request_to_renderer: None,
        },
        MediaPermissionState::Blocked => PermissionDecision {
            response: PermissionResponse::Deny,
            granted: false,
            request_to_renderer: None,
        },
        MediaPermissionState::Prompt => PermissionDecision {
            response: PermissionResponse::Default,
            granted: false,
            request_to_renderer: Some(requested),
        },
    };

    match kind {
        PermissionKind::Microphone => decide_media(states.microphone, ChatMediaKind::Microphone),
        PermissionKind::Camera => decide_media(states.camera, ChatMediaKind::Camera),
        PermissionKind::Notifications => PermissionDecision {
            response: PermissionResponse::Allow,
            granted: true,
            request_to_renderer: None,
        },
        PermissionKind::DisplayCapture => {
            let allowed = partition == ChatPartition::GoLive && display_consent;
            PermissionDecision {
                response: if allowed {
                    PermissionResponse::Allow
                } else {
                    PermissionResponse::Deny
                },
                granted: allowed,
                request_to_renderer: None,
            }
        }
        _ => PermissionDecision {
            response: PermissionResponse::Deny,
            granted: false,
            request_to_renderer: None,
        },
    }
}

/// Publica o pedido do seletor de tela para a janela principal. Falha de
/// emissão é apenas logada (o renderer ainda recebe a resposta do comando).
pub fn emit_display_request(app: &AppHandle, payload: &ChatDisplayRequestPayload) {
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            CHAT_DISPLAY_REQUEST_EVENT,
            payload.clone(),
        )
        .is_err()
    {
        logger::warn("chat", "falha ao emitir pedido de compartilhamento de tela");
    }
}

/// Publica a resolução do pedido de compartilhamento de tela para a janela
/// principal. Nunca inclui nomes/títulos de janela — só o id opaco da fonte.
pub fn emit_display_response(app: &AppHandle, payload: &ChatDisplayResolution) {
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            CHAT_DISPLAY_RESPONSE_EVENT,
            payload.clone(),
        )
        .is_err()
    {
        logger::warn(
            "chat",
            "falha ao emitir resposta do compartilhamento de tela",
        );
    }
}

// Testes co-localizados (normalização de fontes, pedidos, permissões).
#[cfg(test)]
#[path = "media.test.rs"]
mod tests;
