//! Recarga controlada e estado de carga do Chat (Task 20).
//!
//! Máquina de estados pura por partição (`ChatLoadMachine`) + runtime mínimo
//! sobre os hooks `on_page_load` do WebView2:
//! - cada navegação começa em `Loading` com timeout de 45 s;
//! - falhas repetíveis (offline, DNS, timeout, recusa, desconhecida) ganham no
//!   máximo duas recargas automáticas com intervalo de 1,5 s; o contador só
//!   zera quando uma página termina de carregar (não a cada tentativa, para não
//!   virar loop);
//! - falha não repetível (certificado, bloqueio) ou após esgotar as recargas
//!   vira `Error` e mostra a tela de erro (o WebView é ocultado para o overlay
//!   em HTML ficar visível);
//! - crash/travamento vira erro `crash` (recriar o guest é a recuperação);
//! - "Tentar novamente" reseta o contador e recarrega; "Reiniciar Chat" reseta
//!   o estado e recria o guest na mesma partição.
//!
//! O wry/Tauri 2.13 não expõe `did-fail-load`/`render-process-gone`; o timeout
//! de 45 s cobre navegação que não termina e uma navegação concluída fora da
//! origem permitida (ex.: página de erro do WebView2) é tratada como falha
//! desconhecida repetível. A classificação completa por código fica pronta em
//! `errors.rs` (pura, testada) para quando o código estiver disponível.
//!
//! Sem telemetria: logs só citam partição e tipo, nunca URL/título/conteúdo.

#![allow(dead_code)]

use super::effects::defer_chat_effect;
use super::errors::{
    chat_crash_payload, chat_load_error_payload, chat_page_timeout_error, chat_unknown_load_error,
    describe_chat_load_error_for, ChatErrorPayload, ChatFailureKind, CHAT_AUTO_RETRY_DELAY_MS,
    CHAT_LOAD_TIMEOUT_MS, CHAT_MAX_AUTO_RETRIES,
};
use super::origin::ChatPartition;
use super::webview::{set_chat_visible, ChatWebviewState};
use crate::logger;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Evento de tela de erro do Chat (payload `ChatErrorPayload`).
pub const CHAT_LOAD_ERROR_EVENT: &str = "chat:load-error";
/// Evento de mudança de estado de carga (`ChatLoadStateEvent`).
pub const CHAT_LOAD_STATE_EVENT: &str = "chat:load-state";

/// Fase de carga de uma partição (só sessão, nunca persistida).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatLoadPhase {
    #[default]
    Idle,
    Loading,
    Retrying,
    Loaded,
    Error,
}

/// Snapshot exposto pelo IPC `chat_error_state_get`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLoadSnapshot {
    pub partition: String,
    pub state: ChatLoadPhase,
    pub retries: u32,
    pub error: Option<ChatErrorPayload>,
}

/// Payload do evento `chat:load-state`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLoadStateEvent {
    pub partition: String,
    pub state: ChatLoadPhase,
}

/// Efeito colateral decidido pela máquina de estados pura.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LoadAction {
    None,
    /// Inicia o timeout de 45 s para o token da tentativa atual.
    StartTimeout {
        token: u64,
    },
    /// Agenda uma recarga automática depois de 1,5 s.
    ScheduleReload {
        delay_ms: u64,
        token: u64,
    },
    /// O intervalo venceu e ainda é a tentativa atual: recarregar agora.
    ReloadNow {
        token: u64,
    },
    /// Página principal carregou (contador de recargas zerado).
    Loaded,
    /// Falha final: mostrar a tela de erro e ocultar o guest.
    ShowError(ChatErrorPayload),
}

/// Máquina de estados pura de carga/recarga de uma partição.
#[derive(Debug, Clone)]
pub struct ChatLoadMachine {
    phase: ChatLoadPhase,
    token: u64,
    retries: u32,
    error: Option<ChatErrorPayload>,
}

impl Default for ChatLoadMachine {
    fn default() -> Self {
        Self {
            phase: ChatLoadPhase::Idle,
            token: 0,
            retries: 0,
            error: None,
        }
    }
}

impl ChatLoadMachine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn phase(&self) -> ChatLoadPhase {
        self.phase
    }

    pub fn retries(&self) -> u32 {
        self.retries
    }

    pub fn error(&self) -> Option<&ChatErrorPayload> {
        self.error.as_ref()
    }

    pub fn token(&self) -> u64 {
        self.token
    }

    pub fn snapshot(&self, partition: ChatPartition) -> ChatLoadSnapshot {
        ChatLoadSnapshot {
            partition: partition.id().to_owned(),
            state: self.phase,
            retries: self.retries,
            error: self.error.clone(),
        }
    }

    /// Nova navegação começou: limpa erro anterior (inclusive crash), inicia
    /// novo token e agenda o timeout. O contador de recargas NÃO zera aqui.
    pub fn on_navigation_started(&mut self, _partition: ChatPartition) -> LoadAction {
        self.token = self.token.wrapping_add(1);
        self.phase = ChatLoadPhase::Loading;
        self.error = None;
        LoadAction::StartTimeout { token: self.token }
    }

    /// Página principal terminou de carregar: só vale durante `Loading` (um
    /// finish atrasado de página de erro/recarga não pode apagar a falha).
    pub fn on_page_finished(&mut self, _partition: ChatPartition) -> LoadAction {
        if self.phase != ChatLoadPhase::Loading {
            return LoadAction::None;
        }
        self.token = self.token.wrapping_add(1);
        self.phase = ChatLoadPhase::Loaded;
        self.retries = 0;
        self.error = None;
        LoadAction::Loaded
    }

    fn apply_failure(
        &mut self,
        partition: ChatPartition,
        error: super::errors::ChatLoadError,
    ) -> LoadAction {
        if error.reason == super::errors::ChatErrorReason::Aborted {
            return LoadAction::None;
        }
        if !error.retryable || self.retries >= CHAT_MAX_AUTO_RETRIES {
            self.token = self.token.wrapping_add(1);
            self.phase = ChatLoadPhase::Error;
            let payload = chat_load_error_payload(partition, &error, self.retries);
            self.error = Some(payload.clone());
            return LoadAction::ShowError(payload);
        }
        self.retries += 1;
        self.token = self.token.wrapping_add(1);
        self.phase = ChatLoadPhase::Retrying;
        self.error = None;
        LoadAction::ScheduleReload {
            delay_ms: CHAT_AUTO_RETRY_DELAY_MS,
            token: self.token,
        }
    }

    fn failure_allowed(&self) -> bool {
        matches!(
            self.phase,
            ChatLoadPhase::Idle | ChatLoadPhase::Loading | ChatLoadPhase::Retrying
        )
    }

    /// Timeout de 45 s da tentativa `token`. Tokens antigos são ignorados.
    pub fn on_timeout(&mut self, partition: ChatPartition, token: u64) -> LoadAction {
        if self.phase != ChatLoadPhase::Loading || token != self.token {
            return LoadAction::None;
        }
        let error = chat_page_timeout_error(partition);
        self.apply_failure(partition, error)
    }

    /// Falha de navegação relatada pelo WebView (código/descrição). `aborted`
    /// (subframe/navegação cancelada) é ignorado e não cobre o Chat.
    pub fn on_load_error(
        &mut self,
        partition: ChatPartition,
        error_code: i32,
        error_description: &str,
        is_main_frame: bool,
    ) -> LoadAction {
        if !self.failure_allowed() {
            return LoadAction::None;
        }
        let error =
            describe_chat_load_error_for(partition, error_code, error_description, is_main_frame);
        self.apply_failure(partition, error)
    }

    /// Página terminou fora da origem permitida (ex.: página de erro do
    /// WebView2): falha desconhecida repetível.
    pub fn on_unknown_failure(&mut self, partition: ChatPartition) -> LoadAction {
        if !self.failure_allowed() {
            return LoadAction::None;
        }
        let error = chat_unknown_load_error(partition);
        self.apply_failure(partition, error)
    }

    /// O intervalo de 1,5 s da recarga automática venceu. Devolve `ReloadNow`
    /// apenas se ainda for a tentativa atual.
    pub fn on_retry_due(&mut self, _partition: ChatPartition, token: u64) -> LoadAction {
        if self.phase != ChatLoadPhase::Retrying || token != self.token {
            return LoadAction::None;
        }
        self.token = self.token.wrapping_add(1);
        self.phase = ChatLoadPhase::Loading;
        LoadAction::ReloadNow { token: self.token }
    }

    /// "Tentar novamente": zera o contador de recargas, limpa o erro e começa
    /// uma nova tentativa com timeout.
    pub fn on_manual_retry(&mut self, _partition: ChatPartition) -> LoadAction {
        self.retries = 0;
        self.error = None;
        self.phase = ChatLoadPhase::Loading;
        self.token = self.token.wrapping_add(1);
        LoadAction::StartTimeout { token: self.token }
    }

    /// "Reiniciar Chat"/guest recriado: estado limpo, contador zerado.
    pub fn on_restart(&mut self, _partition: ChatPartition) -> LoadAction {
        self.token = self.token.wrapping_add(1);
        self.retries = 0;
        self.error = None;
        self.phase = ChatLoadPhase::Idle;
        LoadAction::None
    }

    /// Crash/travamento do guest: mostra erro específico e nunca recarrega em
    /// loop (recriar o WebView é a recuperação).
    pub fn on_crash(&mut self, partition: ChatPartition) -> LoadAction {
        self.token = self.token.wrapping_add(1);
        self.retries = 0;
        self.phase = ChatLoadPhase::Error;
        let payload = chat_crash_payload(partition);
        self.error = Some(payload.clone());
        LoadAction::ShowError(payload)
    }
}

/// Estado de carga das duas partições, compartilhado entre IPC e WebView.
#[derive(Debug, Default)]
pub struct ChatLoadState {
    inner: Mutex<HashMap<ChatPartition, ChatLoadMachine>>,
}

impl ChatLoadState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<ChatPartition, ChatLoadMachine>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn transition<F>(&self, partition: ChatPartition, action: F) -> LoadAction
    where
        F: FnOnce(&mut ChatLoadMachine) -> LoadAction,
    {
        let mut map = self.lock();
        let machine = map.entry(partition).or_default();
        action(machine)
    }

    /// Snapshot atual da partição (sem lado efeito).
    pub fn snapshot(&self, partition: ChatPartition) -> ChatLoadSnapshot {
        let mut map = self.lock();
        map.entry(partition).or_default().snapshot(partition)
    }

    /// Reinicia a máquina ao recriar o guest (mesma partição/sessão).
    pub fn reset_for_restart(&self, app: &AppHandle, partition: ChatPartition) {
        let action = self.transition(partition, |machine| machine.on_restart(partition));
        let app = app.clone();
        defer_chat_effect(move || {
            emit_load_state(&app, partition, ChatLoadPhase::Idle);
            execute_action(&app, partition, action);
        });
    }

    /// Hook `on_page_load(Started)`. Roda na thread principal do WebView2: a
    /// transição é síncrona e os efeitos (emit/WebView) vão para a thread de
    /// efeitos, mantendo o event loop livre.
    pub fn handle_page_started(&self, app: &AppHandle, partition: ChatPartition) {
        let action = self.transition(partition, |machine| {
            machine.on_navigation_started(partition)
        });
        let app = app.clone();
        defer_chat_effect(move || {
            if matches!(action, LoadAction::StartTimeout { .. }) {
                emit_load_state(&app, partition, ChatLoadPhase::Loading);
            }
            execute_action(&app, partition, action);
        });
    }

    /// Hook `on_page_load(Finished)`: se a URL final não pertence à origem
    /// exata da partição (página de erro do WebView2), trata como falha.
    pub fn handle_page_finished(
        &self,
        app: &AppHandle,
        partition: ChatPartition,
        url_allowed: bool,
    ) {
        let action = if url_allowed {
            self.transition(partition, |machine| machine.on_page_finished(partition))
        } else {
            self.transition(partition, |machine| machine.on_unknown_failure(partition))
        };
        let app = app.clone();
        defer_chat_effect(move || execute_action(&app, partition, action));
    }

    /// Falha classificada pelo código/descrição do Chromium.
    pub fn handle_load_error(
        &self,
        app: &AppHandle,
        partition: ChatPartition,
        error_code: i32,
        error_description: &str,
        is_main_frame: bool,
    ) {
        let action = self.transition(partition, |machine| {
            machine.on_load_error(partition, error_code, error_description, is_main_frame)
        });
        let app = app.clone();
        defer_chat_effect(move || execute_action(&app, partition, action));
    }

    /// Crash/travamento do guest (quando o runtime conseguir detectar).
    pub fn handle_crash(&self, app: &AppHandle, partition: ChatPartition) {
        let action = self.transition(partition, |machine| machine.on_crash(partition));
        let app = app.clone();
        defer_chat_effect(move || execute_action(&app, partition, action));
    }

    /// "Tentar novamente": limpa o erro, zera o contador e inicia timeout. O
    /// chamador recarrega o WebView em seguida.
    pub fn begin_manual_retry(&self, app: &AppHandle, partition: ChatPartition) {
        let action = self.transition(partition, |machine| machine.on_manual_retry(partition));
        let app = app.clone();
        defer_chat_effect(move || {
            if matches!(action, LoadAction::StartTimeout { .. }) {
                emit_load_state(&app, partition, ChatLoadPhase::Loading);
            }
            execute_action(&app, partition, action);
        });
    }

    /// Timeout interno (chamado pela thread do timer).
    pub fn handle_timeout(&self, app: &AppHandle, partition: ChatPartition, token: u64) {
        let action = self.transition(partition, |machine| machine.on_timeout(partition, token));
        let app = app.clone();
        defer_chat_effect(move || execute_action(&app, partition, action));
    }

    /// Retry automático vencido (chamado pela thread do intervalo).
    pub fn handle_retry_due(&self, app: &AppHandle, partition: ChatPartition, token: u64) {
        let action = self.transition(partition, |machine| machine.on_retry_due(partition, token));
        let app = app.clone();
        defer_chat_effect(move || execute_action(&app, partition, action));
    }
}

fn emit_load_state(app: &AppHandle, partition: ChatPartition, state: ChatLoadPhase) {
    let payload = ChatLoadStateEvent {
        partition: partition.id().to_owned(),
        state,
    };
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            CHAT_LOAD_STATE_EVENT,
            payload,
        )
        .is_err()
    {
        logger::warn(
            "chat",
            &format!(
                "falha ao emitir estado de carga do Chat ({})",
                partition.kind()
            ),
        );
    }
}

fn emit_load_error(app: &AppHandle, payload: &ChatErrorPayload) {
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            CHAT_LOAD_ERROR_EVENT,
            payload,
        )
        .is_err()
    {
        logger::warn("chat", "falha ao emitir erro de carga do Chat");
    }
}

/// Oculta o guest para a tela de erro em HTML ficar visível. Não altera a
/// visibilidade desejada em `ChatWebviewState` (restaurada ao carregar).
fn hide_chat_for_error(app: &AppHandle, partition: ChatPartition) {
    if let Some(webview) = app.get_webview(partition.webview_label()) {
        if webview.hide().is_err() {
            logger::warn(
                "chat",
                &format!(
                    "falha ao ocultar o Chat para a tela de erro ({})",
                    partition.kind()
                ),
            );
        }
    }
}

/// Reexibe o guest (com a última geometria conhecida) se a partição estava
/// visível antes do erro.
fn restore_chat_after_load(app: &AppHandle, partition: ChatPartition) {
    if let Some(state) = app.try_state::<ChatWebviewState>() {
        if state.is_visible(partition) {
            if let Err(err) = set_chat_visible(app, &state, partition, true) {
                logger::warn(
                    "chat",
                    &format!(
                        "falha ao reexibir o Chat após carregar ({}): {err}",
                        partition.kind()
                    ),
                );
            }
        }
    }
}

fn execute_action(app: &AppHandle, partition: ChatPartition, action: LoadAction) {
    match action {
        LoadAction::None => {}
        LoadAction::StartTimeout { token } => spawn_timeout(app.clone(), partition, token),
        LoadAction::ScheduleReload { delay_ms, token } => {
            emit_load_state(app, partition, ChatLoadPhase::Retrying);
            spawn_retry(app.clone(), partition, token, delay_ms);
        }
        LoadAction::ReloadNow { token } => {
            emit_load_state(app, partition, ChatLoadPhase::Loading);
            // Teto finito mesmo se a recarga não emitir eventos de página.
            spawn_timeout(app.clone(), partition, token);
            let Some(webview) = app.get_webview(partition.webview_label()) else {
                logger::warn(
                    "chat",
                    &format!(
                        "recarga automática ignorada: WebView ausente ({})",
                        partition.kind()
                    ),
                );
                return;
            };
            if webview.reload().is_err() {
                logger::warn(
                    "chat",
                    &format!("falha na recarga automática do Chat ({})", partition.kind()),
                );
            }
        }
        LoadAction::Loaded => {
            emit_load_state(app, partition, ChatLoadPhase::Loaded);
            restore_chat_after_load(app, partition);
        }
        LoadAction::ShowError(payload) => {
            hide_chat_for_error(app, partition);
            emit_load_state(app, partition, ChatLoadPhase::Error);
            emit_load_error(app, &payload);
        }
    }
}

fn spawn_timeout(app: AppHandle, partition: ChatPartition, token: u64) {
    let _ = std::thread::Builder::new()
        .name(format!("kolnd-chat-timeout-{}", partition.kind()))
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(CHAT_LOAD_TIMEOUT_MS));
            if let Some(state) = app.try_state::<ChatLoadState>() {
                state.handle_timeout(&app, partition, token);
            }
        });
}

fn spawn_retry(app: AppHandle, partition: ChatPartition, token: u64, delay_ms: u64) {
    let _ = std::thread::Builder::new()
        .name(format!("kolnd-chat-retry-{}", partition.kind()))
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(delay_ms));
            if let Some(state) = app.try_state::<ChatLoadState>() {
                state.handle_retry_due(&app, partition, token);
            }
        });
}

/// `true` quando o payload é de crash (independe de `retryable`).
pub fn is_crash_payload(payload: &ChatErrorPayload) -> bool {
    payload.kind == ChatFailureKind::Crash
}

// Testes co-localizados (máquina de estados de timeout/recarga/erro/crash).
#[cfg(test)]
#[path = "load.test.rs"]
mod tests;
