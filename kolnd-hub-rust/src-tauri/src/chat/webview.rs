//! Ciclo de vida dos WebViews do Chat (WebView2/Tauri) com sessões isoladas.
//!
//! Cada partição vira um WebView filho da janela principal, criado com sua
//! própria pasta de dados do WebView2 (`data_directory`), handlers de
//! navegação/popup da política de `origin` e devtools conforme a política de
//! inspeção. A sessão de cada guest é persistente no disco local e isolada da
//! outra: Go Live e WhatsApp nunca compartilham cookies/localStorage/cache.
//!
//! O frontend só manda a partição (`persist:golive`/`persist:whatsapp`) e a
//! geometria (coordenadas lógicas relativas à janela principal). Trocar de aba
//! só esconde/mostra o WebView: ele continua montado e a sessão não cai.

#![allow(dead_code)]

use super::adblock::{adblock_applies_to, chat_adblock_init_script_with, ChatAdBlockState};
use super::effects::defer_chat_effect;
use super::load::ChatLoadState;
use super::media::{
    evaluate_permission_request, permission_kind_label, ChatMediaPermissionRequestPayload,
    ChatMediaState, MediaPermissionStates, CHAT_MEDIA_PERMISSION_EVENT,
};
use super::origin::{
    classify_navigation, classify_popup, inspect_element_allowed, is_allowed_navigation_url_for,
    is_golive_url, redact_chat_url, ChatNavigationDecision, ChatPartition, PopupDecision,
};
use super::preferences::ChatPreferencesState;
use super::prefs::{golive_login_gate_url, ChatPrefsState};
use super::unread::{handle_chat_title_with_focus, reset_chat_unread};
use crate::ipc::validation::is_allowed_external_url;
use crate::logger;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder,
    WebviewUrl,
};

/// Nome da pasta do Hub em `%LOCALAPPDATA%` usada pelas sessões do WebView2.
pub const CHAT_APP_DIR: &str = "com.kolnd.hub";
/// Subpasta que guarda as sessões isoladas do Chat.
pub const CHAT_DATA_DIR_NAME: &str = "webview2";

/// Geometria do WebView em pixels lógicos relativos ao canto superior esquerdo
/// da área cliente da janela principal.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChatBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Configuração pura de criação de um guest (testável sem abrir janela).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChatWebviewConfig {
    pub label: &'static str,
    pub url: &'static str,
    pub data_dir_name: &'static str,
}

/// Informação segura devolvida ao renderer após criar/garantir o guest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatWebviewInfo {
    pub partition: String,
    pub origin: String,
}

/// Falha interna do gerenciamento do WebView (nunca carrega URL crua).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatWebviewError {
    WindowUnavailable,
    DataDirUnavailable,
    DataDirCreateFailed,
    CreateFailed(String),
    DispatchFailed(String),
    NotCreated,
    NoBounds,
}

impl fmt::Display for ChatWebviewError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WindowUnavailable => write!(f, "janela principal indisponível"),
            Self::DataDirUnavailable => write!(f, "pasta local de dados indisponível"),
            Self::DataDirCreateFailed => {
                write!(f, "não foi possível preparar a pasta da sessão isolada")
            }
            Self::CreateFailed(detail) => {
                write!(f, "não foi possível criar o WebView do Chat: {detail}")
            }
            Self::DispatchFailed(detail) => {
                write!(f, "não foi possível atualizar o WebView do Chat: {detail}")
            }
            Self::NotCreated => write!(f, "WebView do Chat não foi criado"),
            Self::NoBounds => write!(f, "geometria do WebView do Chat não foi informada"),
        }
    }
}

#[derive(Debug, Clone, Default)]
struct PartitionRuntime {
    created: bool,
    visible: bool,
    bounds: Option<ChatBounds>,
}

/// Estado de criação/visibilidade/geometria dos guests, compartilhado entre os
/// comandos IPC e a janela. Os handles reais continuam no Tauri (`AppHandle`).
#[derive(Debug, Default)]
pub struct ChatWebviewState {
    inner: Mutex<HashMap<ChatPartition, PartitionRuntime>>,
}

impl ChatWebviewState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_state(&self) -> MutexGuard<'_, HashMap<ChatPartition, PartitionRuntime>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Marca que o WebView foi criado agora: estado limpo, oculto e sem geometria.
    pub fn mark_created(&self, partition: ChatPartition) {
        self.lock_state().insert(
            partition,
            PartitionRuntime {
                created: true,
                visible: false,
                bounds: None,
            },
        );
    }

    /// Registra que o WebView já existe, preservando geometria/visibilidade.
    pub fn mark_present(&self, partition: ChatPartition) {
        let mut map = self.lock_state();
        let entry = map.entry(partition).or_default();
        entry.created = true;
    }

    /// Remove o estado de um WebView que não existe mais (janela recriada etc.).
    pub fn mark_missing(&self, partition: ChatPartition) {
        self.lock_state().remove(&partition);
    }

    pub fn record_bounds(&self, partition: ChatPartition, bounds: ChatBounds, visible: bool) {
        let mut map = self.lock_state();
        let entry = map.entry(partition).or_default();
        entry.created = true;
        entry.bounds = Some(bounds);
        entry.visible = visible;
    }

    pub fn record_visible(&self, partition: ChatPartition, visible: bool) {
        let mut map = self.lock_state();
        let entry = map.entry(partition).or_default();
        entry.created = true;
        entry.visible = visible;
    }

    pub fn is_created(&self, partition: ChatPartition) -> bool {
        self.lock_state()
            .get(&partition)
            .is_some_and(|state| state.created)
    }

    pub fn is_visible(&self, partition: ChatPartition) -> bool {
        self.lock_state()
            .get(&partition)
            .is_some_and(|state| state.visible)
    }

    pub fn last_bounds(&self, partition: ChatPartition) -> Option<ChatBounds> {
        self.lock_state()
            .get(&partition)
            .and_then(|state| state.bounds)
    }
}

/// Configuração do guest por partição: rótulo único, URL inicial permitida e
/// subpasta exclusiva de dados (isolamento de cookies/localStorage).
pub fn webview_config(partition: ChatPartition) -> ChatWebviewConfig {
    ChatWebviewConfig {
        label: partition.webview_label(),
        url: partition.initial_url(),
        data_dir_name: partition.data_dir_name(),
    }
}

/// Pasta da sessão de uma partição dentro da raiz local do Hub.
/// As duas partições são irmãs e distintas (`.../webview2/golive` e
/// `.../webview2/whatsapp`), nunca compartilhando `data_directory`.
pub fn partition_data_dir_in(base: &Path, partition: ChatPartition) -> PathBuf {
    base.join(CHAT_DATA_DIR_NAME)
        .join(partition.data_dir_name())
}

fn local_app_data_root() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .filter(|value| !value.is_empty())
        .map(|value| PathBuf::from(value).join(CHAT_APP_DIR))
}

/// Pasta padrão da sessão isolada: `%LOCALAPPDATA%\com.kolnd.hub\webview2\<partição>`.
pub fn default_partition_data_dir(partition: ChatPartition) -> Result<PathBuf, ChatWebviewError> {
    let root = local_app_data_root().ok_or(ChatWebviewError::DataDirUnavailable)?;
    Ok(partition_data_dir_in(&root, partition))
}

fn open_external_chat_link(partition: ChatPartition, raw_url: &str) {
    // Defesa em profundidade: só https/http/mailto chegam aqui pela política.
    if !is_allowed_external_url(raw_url) {
        logger::warn(
            "chat",
            &format!(
                "link externo bloqueado ({}): {}",
                partition.kind(),
                redact_chat_url(raw_url)
            ),
        );
        return;
    }
    match open_external_url(raw_url) {
        Ok(()) => logger::info(
            "chat",
            &format!(
                "link externo aberto no navegador ({}): {}",
                partition.kind(),
                redact_chat_url(raw_url)
            ),
        ),
        Err(()) => logger::warn(
            "chat",
            &format!(
                "não foi possível abrir o link externo ({}): {}",
                partition.kind(),
                redact_chat_url(raw_url)
            ),
        ),
    }
}

/// Handler equivalente ao `will-navigate`/`will-redirect` do Electron: só a
/// origem exata da partição continua no guest; externo permitido abre no
/// navegador e o resto é bloqueado.
fn handle_navigation(partition: ChatPartition, raw_url: &str) -> bool {
    match classify_navigation(partition, raw_url) {
        ChatNavigationDecision::Allow => true,
        ChatNavigationDecision::External => {
            open_external_chat_link(partition, raw_url);
            false
        }
        ChatNavigationDecision::Block => {
            logger::warn(
                "chat",
                &format!(
                    "navegação bloqueada ({}): {}",
                    partition.kind(),
                    redact_chat_url(raw_url)
                ),
            );
            false
        }
    }
}

/// Destino de um pedido de pop-up (`window.open`/`target="_blank"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PopupAction {
    /// A própria WebView do guest navega para a URL (site/login/OAuth).
    NavigateGuest,
    /// Abre no navegador padrão (comportamento de navegador real).
    OpenExternal,
    /// Bloqueia sem abrir nem navegar o guest.
    Block,
}

/// Política de pop-up do Hub: nenhuma janela nova é criada dentro do Hub.
/// Pop-up da allowlist do guest (site e hosts de login/OAuth do Go Live) navega
/// o próprio guest — é o caminho do “Continuar com Discord”, que abre
/// `apigolive.nemtudo.me/auth/oauth/discord/start`; link externo https/http/mailto
/// abre no navegador padrão; esquemas perigosos e URLs inválidas são bloqueados.
fn popup_action(partition: ChatPartition, raw_url: &str) -> PopupAction {
    match classify_popup(partition, raw_url) {
        PopupDecision::Guest => PopupAction::NavigateGuest,
        PopupDecision::External => PopupAction::OpenExternal,
        PopupDecision::Block => PopupAction::Block,
    }
}

/// Handler equivalente ao `setWindowOpenHandler` do Electron: nenhuma janela é
/// criada no Hub (`Deny` sempre). Pop-up permitido no guest navega a própria
/// WebView; link externo https/http/mailto abre no navegador padrão; o resto é
/// bloqueado e logado.
fn handle_new_window(app: &AppHandle, partition: ChatPartition, raw_url: &str) {
    match popup_action(partition, raw_url) {
        PopupAction::NavigateGuest => {
            let raw = raw_url.to_owned();
            let app = app.clone();
            // Callback do WebView2 roda na thread principal: navegar o guest
            // é agendado fora dela (evita reentrância no evento).
            defer_chat_effect(move || {
                let Some(webview) = app.get_webview(partition.webview_label()) else {
                    logger::warn(
                        "chat",
                        &format!(
                            "popup interno ignorado: WebView não encontrado ({})",
                            partition.kind()
                        ),
                    );
                    return;
                };
                let Ok(url) = Url::parse(&raw) else {
                    logger::warn(
                        "chat",
                        &format!("popup interno inválido ({})", partition.kind()),
                    );
                    return;
                };
                match webview.navigate(url) {
                    Ok(()) => logger::info(
                        "chat",
                        &format!(
                            "popup interno navega o guest ({}): {}",
                            partition.kind(),
                            redact_chat_url(&raw)
                        ),
                    ),
                    Err(_) => logger::warn(
                        "chat",
                        &format!("falha ao navegar popup interno ({})", partition.kind()),
                    ),
                }
            });
        }
        PopupAction::OpenExternal => {
            let raw = raw_url.to_owned();
            // Callback do WebView2 roda na thread principal: abrir o navegador
            // é agendado fora dela (evita reentrância no evento).
            defer_chat_effect(move || open_external_chat_link(partition, &raw));
        }
        PopupAction::Block => logger::info(
            "chat",
            &format!(
                "popup bloqueado ({}): {}",
                partition.kind(),
                redact_chat_url(raw_url)
            ),
        ),
    }
}

fn dispatch_error(partition: ChatPartition, action: &str, err: tauri::Error) -> ChatWebviewError {
    logger::warn(
        "chat",
        &format!("falha ao {action} o WebView ({})", partition.kind()),
    );
    ChatWebviewError::DispatchFailed(err.to_string())
}

/// Aplica a política de permissões de mídia do Chat ao pedido do guest
/// (microfone/câmera seguem a decisão do usuário; compartilhamento de tela só
/// com consentimento explícito do seletor; demais permissões são negadas).
/// Nada é concedido para origem fora da allowlist exata da partição.
fn handle_permission_request(
    webview: &Webview,
    partition: ChatPartition,
    kind: PermissionKind,
    media_state: Option<&ChatMediaState>,
) -> PermissionResponse {
    let requesting_url = webview.url().ok().map(|url| url.to_string());
    let now = Instant::now();
    let (states, display_consent) = match media_state {
        Some(state) => (state.permission_states(), state.has_display_consent(now)),
        None => (MediaPermissionStates::default(), false),
    };
    let decision = evaluate_permission_request(
        partition,
        kind,
        requesting_url.as_deref(),
        states,
        display_consent,
    );
    let label = permission_kind_label(kind);
    if let Some(requested) = decision.request_to_renderer {
        if let Some(state) = media_state {
            state.record_permission_request(requested, partition);
        }
        let payload = ChatMediaPermissionRequestPayload {
            kind: requested,
            partition: partition.kind().to_owned(),
        };
        let app = webview.app_handle().clone();
        // `emit_to` faz `eval` no WebView; fora da thread principal do callback.
        defer_chat_effect(move || {
            let _ = app.emit_to(
                crate::window::MAIN_WINDOW_LABEL,
                CHAT_MEDIA_PERMISSION_EVENT,
                payload,
            );
        });
        logger::info(
            "chat",
            &format!(
                "permissão de mídia aguardando decisão do usuário: {label} ({})",
                partition.kind()
            ),
        );
    } else if decision.granted {
        logger::info(
            "chat",
            &format!("permissão concedida: {label} ({})", partition.kind()),
        );
    } else {
        logger::info(
            "chat",
            &format!("permissão negada: {label} ({})", partition.kind()),
        );
    }
    decision.response
}

/// Lembra a última sala do Go Live a partir de uma URL (só host exato do site;
/// login/OAuth/convite e hosts externos são ignorados sem apagar o valor atual).
/// Espelha o caminho também nas preferências (`chat/prefs.json`).
fn remember_chat_path_from_url(app: &AppHandle, raw_url: &str) {
    if !is_golive_url(raw_url) {
        return;
    }
    let Some(prefs) = app.try_state::<ChatPrefsState>() else {
        return;
    };
    let Some(path) = prefs.remember_url(raw_url) else {
        return;
    };
    if let Some(compat) = app.try_state::<ChatPreferencesState>() {
        let _ = compat.set_last_path(&path);
    }
}

/// Título novo do guest: calcula só `{ count, hasUnread }` (+ `increased`/
/// `focused` no WhatsApp) e publica se mudar. O título do site nunca é logado
/// nem atravessa o IPC. Aproveita para lembrar a última sala (SPA pode mudar o
/// caminho sem novo `on_navigation`). Roda fora da thread principal (via
/// `defer_chat_effect`) porque `emit_to` faz `eval`.
fn handle_document_title_changed(
    app: &AppHandle,
    partition: ChatPartition,
    title: &str,
    current_url: Option<&str>,
    focused: bool,
) {
    handle_chat_title_with_focus(app, partition, title, focused);
    if partition == ChatPartition::GoLive {
        if let Some(url) = current_url {
            remember_chat_path_from_url(app, url);
        }
    }
}

/// URL inicial da partição: Go Live começa pela tela de login (`/login`) e o
/// próprio site redireciona para a última sala válida (`?next=`) quando já há
/// sessão; WhatsApp usa a URL fixa da partição.
fn start_url_for_partition(app: &AppHandle, partition: ChatPartition) -> String {
    match partition {
        ChatPartition::GoLive => {
            let last_path = app
                .try_state::<ChatPrefsState>()
                .map(|prefs| prefs.last_path())
                .unwrap_or_default();
            golive_login_gate_url(&last_path)
        }
        ChatPartition::WhatsApp => ChatPartition::WhatsApp.initial_url().to_owned(),
    }
}

/// Garante o WebView filho da partição na janela principal. Idempotente: se já
/// existe, devolve a mesma configuração sem recriar (sessão preservada).
pub fn ensure_chat_webview(
    app: &AppHandle,
    state: &ChatWebviewState,
    partition: ChatPartition,
) -> Result<ChatWebviewInfo, ChatWebviewError> {
    let config = webview_config(partition);
    let info = ChatWebviewInfo {
        partition: partition.id().to_owned(),
        origin: partition.origin().to_owned(),
    };

    if app.get_webview(config.label).is_some() {
        state.mark_present(partition);
        return Ok(info);
    }

    let window = app
        .get_window(crate::window::MAIN_WINDOW_LABEL)
        .ok_or(ChatWebviewError::WindowUnavailable)?;
    let data_dir = default_partition_data_dir(partition)?;
    if std::fs::create_dir_all(&data_dir).is_err() {
        return Err(ChatWebviewError::DataDirCreateFailed);
    }
    // Go Live começa na tela de login (que retoma a última sala via site).
    let start_url = start_url_for_partition(app, partition);
    let initial_url = Url::parse(&start_url).map_err(|_| ChatWebviewError::WindowUnavailable)?;
    let inspect = inspect_element_allowed();

    let app_for_nav = app.clone();
    let app_for_popup = app.clone();
    let media_state = app
        .try_state::<Arc<ChatMediaState>>()
        .map(|state| Arc::clone(state.inner()));
    let mut builder = WebviewBuilder::new(config.label, WebviewUrl::External(initial_url))
        // Pasta de dados exclusiva => cookies/localStorage/IndexedDB/cache
        // isolados entre Go Live e WhatsApp (e do restante do Hub).
        .data_directory(data_dir)
        .devtools(inspect)
        .focused(false)
        .on_navigation(move |url| {
            let allowed = handle_navigation(partition, url.as_str());
            if allowed && partition == ChatPartition::GoLive {
                remember_chat_path_from_url(&app_for_nav, url.as_str());
            }
            allowed
        })
        .on_new_window(move |url, _features| {
            handle_new_window(&app_for_popup, partition, url.as_str());
            // Nenhuma janela nova é criada no Hub, em nenhum caminho.
            NewWindowResponse::Deny
        })
        .on_page_load(move |webview, payload| {
            let app = webview.app_handle();
            let allowed = is_allowed_navigation_url_for(partition, payload.url().as_str());
            if allowed && partition == ChatPartition::GoLive {
                remember_chat_path_from_url(app, payload.url().as_str());
            }
            let Some(load_state) = app.try_state::<ChatLoadState>() else {
                return;
            };
            match payload.event() {
                PageLoadEvent::Started => load_state.handle_page_started(app, partition),
                PageLoadEvent::Finished => {
                    load_state.handle_page_finished(app, partition, allowed);
                }
            }
        })
        .on_document_title_changed(move |webview, title| {
            let app = webview.app_handle().clone();
            let current_url = if partition == ChatPartition::GoLive {
                webview.url().ok().map(|url| url.to_string())
            } else {
                None
            };
            // Foco do guest: usado apenas no payload de `chat:whatsapp-unread`.
            let focused = if partition == ChatPartition::WhatsApp {
                webview.window().is_focused().unwrap_or(false)
            } else {
                false
            };
            defer_chat_effect(move || {
                handle_document_title_changed(
                    &app,
                    partition,
                    &title,
                    current_url.as_deref(),
                    focused,
                );
            });
        })
        .on_permission_request(move |webview, kind| {
            handle_permission_request(&webview, partition, kind, media_state.as_deref())
        });
    // Bloqueador de anúncios: script local gerado da mesma lista estática do
    // Rust, injetado SOMENTE no guest do Go Live (equivalente ao
    // `webRequest.onBeforeRequest` registrado só na sessão do Chat no
    // Electron). Nenhum download remoto acontece. O estado inicial vem do
    // `ChatAdBlockState` (sincronizado com `chat/prefs.json`).
    if adblock_applies_to(partition) {
        let enabled = app
            .try_state::<ChatAdBlockState>()
            .map(|state| state.is_enabled())
            .unwrap_or(true);
        builder = builder.initialization_script(chat_adblock_init_script_with(enabled));
    }

    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(1.0, 1.0),
        )
        .map_err(|err| {
            logger::warn(
                "chat",
                &format!("falha ao criar o WebView do Chat ({})", partition.kind()),
            );
            ChatWebviewError::CreateFailed(err.to_string())
        })?;
    let _ = webview.hide();
    state.mark_created(partition);
    // Guest novo/recreado começa sem não lidas: zera o badge se havia algo.
    reset_chat_unread(app, partition);
    logger::info(
        "chat",
        &format!(
            "WebView do Chat criado ({}) em sessão isolada",
            partition.kind()
        ),
    );
    Ok(info)
}

/// Aplica geometria/visibilidade ao guest. O WebView permanece montado quando
/// oculto (troca de aba não destrói a sessão).
pub fn set_chat_bounds(
    app: &AppHandle,
    state: &ChatWebviewState,
    partition: ChatPartition,
    bounds: ChatBounds,
    visible: bool,
) -> Result<(), ChatWebviewError> {
    let label = partition.webview_label();
    let Some(webview) = app.get_webview(label) else {
        state.mark_missing(partition);
        return Err(ChatWebviewError::NotCreated);
    };

    if visible && bounds.width > 0.0 && bounds.height > 0.0 {
        webview
            .set_position(LogicalPosition::new(bounds.x, bounds.y))
            .map_err(|err| dispatch_error(partition, "posicionar", err))?;
        webview
            .set_size(LogicalSize::new(bounds.width, bounds.height))
            .map_err(|err| dispatch_error(partition, "redimensionar", err))?;
        webview
            .show()
            .map_err(|err| dispatch_error(partition, "exibir", err))?;
        state.record_bounds(partition, bounds, true);
        let _ = webview.set_focus();
    } else {
        webview
            .hide()
            .map_err(|err| dispatch_error(partition, "ocultar", err))?;
        state.record_bounds(partition, bounds, false);
    }
    Ok(())
}

/// Mostra/oculta o guest sem recriá-lo. Ao mostrar, reaplica a última
/// geometria conhecida.
pub fn set_chat_visible(
    app: &AppHandle,
    state: &ChatWebviewState,
    partition: ChatPartition,
    visible: bool,
) -> Result<(), ChatWebviewError> {
    let label = partition.webview_label();
    let Some(webview) = app.get_webview(label) else {
        state.mark_missing(partition);
        // Ocultar um guest que ainda não existe é um no-op (já está oculto):
        // a tela esconde todas as outras partições ao ativar uma aba.
        if !visible {
            return Ok(());
        }
        return Err(ChatWebviewError::NotCreated);
    };

    if !visible {
        webview
            .hide()
            .map_err(|err| dispatch_error(partition, "ocultar", err))?;
        state.record_visible(partition, false);
        return Ok(());
    }

    let bounds = state
        .last_bounds(partition)
        .ok_or(ChatWebviewError::NoBounds)?;
    if bounds.width <= 0.0 || bounds.height <= 0.0 {
        webview
            .hide()
            .map_err(|err| dispatch_error(partition, "ocultar", err))?;
        state.record_visible(partition, false);
        return Ok(());
    }
    webview
        .set_position(LogicalPosition::new(bounds.x, bounds.y))
        .map_err(|err| dispatch_error(partition, "posicionar", err))?;
    webview
        .set_size(LogicalSize::new(bounds.width, bounds.height))
        .map_err(|err| dispatch_error(partition, "redimensionar", err))?;
    webview
        .show()
        .map_err(|err| dispatch_error(partition, "exibir", err))?;
    state.record_visible(partition, true);
    let _ = webview.set_focus();
    Ok(())
}

/// "Tentar novamente" (Task 20): reinicia o estado de carga/timeout e recarrega
/// o guest existente sem trocar a partição/sessão. O frontend reaplica a
/// geometria em seguida (`chat_webview_set_bounds`).
pub fn reload_chat_webview(
    app: &AppHandle,
    partition: ChatPartition,
) -> Result<(), ChatWebviewError> {
    let label = partition.webview_label();
    let Some(webview) = app.get_webview(label) else {
        return Err(ChatWebviewError::NotCreated);
    };
    webview
        .reload()
        .map_err(|err| dispatch_error(partition, "recarregar", err))?;
    if let Some(load_state) = app.try_state::<ChatLoadState>() {
        load_state.begin_manual_retry(app, partition);
    }
    logger::info(
        "chat",
        &format!("recarga manual do Chat solicitada ({})", partition.kind()),
    );
    Ok(())
}

/// "Reiniciar Chat" (Task 20): encerra o guest atual e cria outro na MESMA
/// partição (`data_directory` exclusivo preservado), reaplicando a última
/// geometria/visibilidade conhecida. Usado após crash/travamento ou como
/// recuperação explícita da tela de erro.
pub fn restart_chat_webview(
    app: &AppHandle,
    state: &ChatWebviewState,
    partition: ChatPartition,
) -> Result<ChatWebviewInfo, ChatWebviewError> {
    let previous_bounds = state.last_bounds(partition);
    let previous_visible = state.is_visible(partition);
    if let Some(webview) = app.get_webview(partition.webview_label()) {
        if webview.close().is_err() {
            logger::warn(
                "chat",
                &format!("falha ao encerrar o WebView antigo ({})", partition.kind()),
            );
        }
    }
    state.mark_missing(partition);
    if let Some(load_state) = app.try_state::<ChatLoadState>() {
        load_state.reset_for_restart(app, partition);
    }
    let info = ensure_chat_webview(app, state, partition)?;
    if let Some(bounds) = previous_bounds {
        let _ = set_chat_bounds(app, state, partition, bounds, previous_visible);
    }
    logger::info(
        "chat",
        &format!("Chat reiniciado na mesma partição ({})", partition.kind()),
    );
    Ok(info)
}

/// "Início": navega o guest para a página inicial da partição (`/groups` no
/// Go Live, `web.whatsapp.com` no WhatsApp), reiniciando timeout/contador de
/// recargas como uma tentativa manual. Não recria o WebView nem a sessão.
pub fn go_home_chat_webview(
    app: &AppHandle,
    partition: ChatPartition,
) -> Result<(), ChatWebviewError> {
    let label = partition.webview_label();
    let Some(webview) = app.get_webview(label) else {
        return Err(ChatWebviewError::NotCreated);
    };
    let url =
        Url::parse(partition.initial_url()).map_err(|_| ChatWebviewError::WindowUnavailable)?;
    webview
        .navigate(url)
        .map_err(|err| dispatch_error(partition, "navegar ao início", err))?;
    if let Some(load_state) = app.try_state::<ChatLoadState>() {
        load_state.begin_manual_retry(app, partition);
    }
    logger::info(
        "chat",
        &format!("Chat navegado ao início ({})", partition.kind()),
    );
    Ok(())
}

/// "Limpar sessão do Chat": apaga cookies/cache/dados locais SOMENTE da
/// partição informada (`data_directory` exclusivo) e leva o guest de volta à
/// página inicial (login). Se o WebView ainda não existe, remove os arquivos da
/// sessão da partição no disco (recriando a pasta vazia). Zera o `lastPath` do
/// Go Live e as não lidas. Nenhuma outra partição/sessão do Hub é tocada.
pub fn clear_chat_session(
    app: &AppHandle,
    partition: ChatPartition,
) -> Result<(), ChatWebviewError> {
    let data_dir = default_partition_data_dir(partition)?;
    if let Some(webview) = app.get_webview(partition.webview_label()) {
        webview
            .clear_all_browsing_data()
            .map_err(|err| dispatch_error(partition, "limpar a sessão", err))?;
        // Go Live volta à tela de login (sem sessão); as demais partições
        // voltam à URL inicial fixa.
        let target = if partition == ChatPartition::GoLive {
            golive_login_gate_url("")
        } else {
            partition.initial_url().to_owned()
        };
        let url = Url::parse(&target).map_err(|_| ChatWebviewError::WindowUnavailable)?;
        webview
            .navigate(url)
            .map_err(|err| dispatch_error(partition, "voltar ao início", err))?;
    } else {
        if data_dir.exists() && std::fs::remove_dir_all(&data_dir).is_err() {
            return Err(ChatWebviewError::DataDirCreateFailed);
        }
        if std::fs::create_dir_all(&data_dir).is_err() {
            return Err(ChatWebviewError::DataDirCreateFailed);
        }
    }
    if partition == ChatPartition::GoLive {
        if let Some(prefs) = app.try_state::<ChatPrefsState>() {
            prefs.clear();
        }
    }
    reset_chat_unread(app, partition);
    if let Some(load_state) = app.try_state::<ChatLoadState>() {
        load_state.begin_manual_retry(app, partition);
    }
    logger::info(
        "chat",
        &format!("sessão do Chat limpa ({})", partition.kind()),
    );
    Ok(())
}

/// "Abrir no navegador" (Task 20): abre a URL FIXA e sem query da partição
/// (`https://golive.nemtudo.me/groups` ou `https://web.whatsapp.com/`) no
/// navegador padrão. O renderer nunca informa URL.
pub fn open_chat_in_browser(partition: ChatPartition) -> Result<(), ()> {
    let url = partition.initial_url();
    if !is_allowed_external_url(url) {
        logger::warn(
            "chat",
            &format!(
                "URL fixa inválida para abrir no navegador ({})",
                partition.kind()
            ),
        );
        return Err(());
    }
    match open_external_url(url) {
        Ok(()) => {
            logger::info(
                "chat",
                &format!(
                    "Chat aberto no navegador ({}) em {}",
                    partition.kind(),
                    redact_chat_url(url)
                ),
            );
            Ok(())
        }
        Err(()) => {
            logger::warn(
                "chat",
                &format!("falha ao abrir o Chat no navegador ({})", partition.kind()),
            );
            Err(())
        }
    }
}

#[cfg(windows)]
fn open_external_url(url: &str) -> Result<(), ()> {
    use std::ffi::c_void;
    use std::ptr;

    const SW_SHOWNORMAL: i32 = 1;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> *mut c_void;
    }

    fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let operation = to_wide("open");
    let file = to_wide(url);
    // SAFETY: strings terminam em NUL e permanecem vivas durante a chamada;
    // parâmetros/diretório nulos são permitidos pela API.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err(())
    }
}

#[cfg(not(windows))]
fn open_external_url(_url: &str) -> Result<(), ()> {
    Err(())
}

// Testes inline da política de pop-up (o arquivo webview.test.rs também roda).
#[cfg(test)]
mod popup_tests {
    use super::*;

    #[test]
    fn popup_do_guest_navega_o_proprio_webview_inclusive_login_oauth() {
        for raw in [
            "https://golive.nemtudo.me/sala?convite=abc#topo",
            "https://golive.nemtudo.me/",
            "https://golive.nemtudo.me/login",
            "https://apigolive.nemtudo.me/auth/oauth/discord/start?returnTo=%2Flogin",
            "https://discord.com/oauth2/authorize",
        ] {
            assert_eq!(
                popup_action(ChatPartition::GoLive, raw),
                PopupAction::NavigateGuest,
                "valor: {raw}"
            );
        }
        for raw in [
            "https://web.whatsapp.com/",
            "https://web.whatsapp.com/login",
        ] {
            assert_eq!(
                popup_action(ChatPartition::WhatsApp, raw),
                PopupAction::NavigateGuest,
                "valor: {raw}"
            );
        }
    }

    #[test]
    fn popup_externo_permitido_abre_no_navegador_externo() {
        for raw in [
            "https://discord.com.evil.com/oauth2/authorize",
            "https://exemplo.com/",
            "http://exemplo.com/",
            "mailto:suporte@exemplo.com",
        ] {
            assert_eq!(
                popup_action(ChatPartition::GoLive, raw),
                PopupAction::OpenExternal,
                "valor: {raw}"
            );
        }
        // No WhatsApp só a própria origem fica no guest; o resto permitido é externo.
        for raw in [
            "https://golive.nemtudo.me/groups",
            "https://apigolive.nemtudo.me/auth/oauth/discord/start",
            "https://discord.com/oauth2/authorize",
            "mailto:suporte@exemplo.com",
        ] {
            assert_eq!(
                popup_action(ChatPartition::WhatsApp, raw),
                PopupAction::OpenExternal,
                "valor: {raw}"
            );
        }
    }

    #[test]
    fn popup_perigoso_ou_invalido_fica_bloqueado() {
        for raw in [
            "javascript:alert(1)",
            "data:text/html,x",
            "file:///C:/Windows",
            "ftp://exemplo.com",
            "about:blank",
            "",
            "lixo",
        ] {
            assert_eq!(
                popup_action(ChatPartition::GoLive, raw),
                PopupAction::Block,
                "valor: {raw}"
            );
            assert_eq!(
                popup_action(ChatPartition::WhatsApp, raw),
                PopupAction::Block,
                "valor: {raw}"
            );
        }
    }
}

// Testes co-localizados (configuração por partição, isolamento de pastas e estado).
#[cfg(test)]
#[path = "webview.test.rs"]
mod tests;
