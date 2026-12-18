//! Contador de não lidas do Chat (Task 19).
//!
//! O título da página do site é a única fonte de não lidas: `parse_chat_unread`
//! lê `(N) …`, `[N] …`, `•`/`*`, `N mensagens` e “nova mensagem” e devolve
//! apenas `{ count, hasUnread }`. O título em si NUNCA sai daqui: não atravessa
//! o IPC, não vai para evento e não vai para o log.
//!
//! O estado de não lidas é só de sessão (memória do processo) e o evento para a
//! janela principal só é emitido quando o par `count`/`hasUnread` muda — mesmo
//! contrato do `chat:unread`/`chat:whatsapp-unread` do Electron.
//!
//! Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use super::origin::ChatPartition;
use crate::logger;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager};

/// Teto do contador; a UI ainda compacta acima de 9 para `9+`.
pub const CHAT_UNREAD_MAX: u32 = 99;

/// Evento de não lidas do Go Live para a janela principal.
pub const CHAT_UNREAD_EVENT: &str = "chat:unread";
/// Evento de não lidas do WhatsApp Web para a janela principal.
pub const CHAT_WHATSAPP_UNREAD_EVENT: &str = "chat:whatsapp-unread";

/// Bullets aceitos como “há algo novo, sem número” (mesmo conjunto do Electron).
const CHAT_UNREAD_BULLETS: [char; 7] = ['•', '*', '·', '●', '▪', '◦', '‣'];

/// Estado de não lidas exibido na UI (nunca inclui o título do site).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChatUnread {
    /// Contagem explícita do título. `0` com `has_unread: true` significa “há
    /// algo novo, mas sem número” e vira um ponto na UI.
    pub count: u32,
    pub has_unread: bool,
}

impl ChatUnread {
    /// Estado limpo reutilizado pelo backend e pelos testes.
    pub const NONE: ChatUnread = ChatUnread {
        count: 0,
        has_unread: false,
    };

    pub fn none() -> Self {
        Self::NONE
    }

    /// Normaliza count para 0..=99; sem `has_unread` o estado é sempre limpo.
    pub fn normalized(self) -> Self {
        if !self.has_unread {
            return Self::NONE;
        }
        Self {
            count: self.count.min(CHAT_UNREAD_MAX),
            has_unread: true,
        }
    }
}

/// Snapshot das duas partições exposto ao renderer (`chat_unread_get`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ChatUnreadSnapshot {
    pub golive: ChatUnread,
    pub whatsapp: ChatUnread,
}

/// Evento de não lidas do WhatsApp Web enviado à janela principal
/// (`chat:whatsapp-unread`): contagem + `increased`/`focused`, nunca o título.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatWhatsAppUnreadEvent {
    pub count: u32,
    pub has_unread: bool,
    /// `true` só quando a contagem aumentou em relação ao título anterior.
    pub increased: bool,
    /// `true` quando o guest do WhatsApp estava focado no momento do evento.
    pub focused: bool,
}

impl ChatWhatsAppUnreadEvent {
    pub const NONE: Self = Self {
        count: 0,
        has_unread: false,
        increased: false,
        focused: false,
    };
}

/// `true` quando a não lida do WhatsApp aumentou. O primeiro título depois do
/// attach (`previous === None`) é baseline e nunca conta como aumento; contagem
/// igual ou menor também não.
pub fn did_whatsapp_unread_increase(previous: Option<ChatUnread>, next: ChatUnread) -> bool {
    match previous {
        Some(previous) => next.normalized().count > previous.normalized().count,
        None => false,
    }
}

fn unread_with_count(count: u32) -> ChatUnread {
    if count == 0 {
        return ChatUnread::NONE;
    }
    ChatUnread {
        count: count.min(CHAT_UNREAD_MAX),
        has_unread: true,
    }
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_'
}

/// Lê o prefixo `(N) …` ou `[N] …` (com espaços tolerados e `+` opcional).
fn parse_prefix_count(value: &str) -> Option<u32> {
    let mut chars = value.chars();
    let close = match chars.next()? {
        '(' => ')',
        '[' => ']',
        _ => return None,
    };
    let rest = chars.as_str().trim_start_matches(char::is_whitespace);
    let digit_count = rest
        .bytes()
        .take_while(|byte| byte.is_ascii_digit())
        .count();
    if digit_count == 0 || digit_count > 4 {
        return None;
    }
    let (digits, after_digits) = rest.split_at(digit_count);
    let after = after_digits.trim_start_matches(char::is_whitespace);
    let after = after.strip_prefix('+').unwrap_or(after);
    let after = after.trim_start_matches(char::is_whitespace);
    if !after.starts_with(close) {
        return None;
    }
    digits.parse::<u32>().ok()
}

/// Procura `N mensagem`/`N mensagens` case-insensitive com `\b` no fim.
fn parse_message_count(value: &str) -> Option<u32> {
    let lower = value.to_ascii_lowercase();
    for (index, _) in lower.match_indices("mensage") {
        let tail = &lower.as_bytes()[index + 7..];
        let valid_tail = match tail {
            [b'm', rest @ ..] => rest.first().is_none_or(|byte| !is_word_byte(*byte)),
            [b'n', b's', rest @ ..] => rest.first().is_none_or(|byte| !is_word_byte(*byte)),
            _ => false,
        };
        if !valid_tail {
            continue;
        }
        // Precisa de ao menos um espaço antes de "mensage".
        let before = &lower[..index];
        let trimmed = before.trim_end_matches(char::is_whitespace);
        if trimmed.len() == before.len() {
            continue;
        }
        let digits_start = trimmed.trim_end_matches(|ch: char| ch.is_ascii_digit());
        let digits = &trimmed[digits_start.len()..];
        if digits.is_empty() {
            continue;
        }
        // O regex `\d{1,4}` casa com os até 4 dígitos adjacentes ao espaço.
        let tail_digits: String = {
            let kept: String = digits.chars().rev().take(4).collect();
            kept.chars().rev().collect()
        };
        if let Ok(count) = tail_digits.parse::<u32>() {
            return Some(count);
        }
    }
    None
}

/// Procura “nova(s) mensagem(ns)” case-insensitive com `\b` nas bordas.
fn contains_new_message(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    for (index, _) in lower.match_indices("nova") {
        if let Some(prev) = lower[..index].chars().next_back() {
            if is_word_char(prev) {
                continue;
            }
        }
        let mut pos = index + 4;
        if lower[pos..].starts_with('s') {
            pos += 1;
        }
        let rest = &lower[pos..];
        let trimmed = rest.trim_start_matches(char::is_whitespace);
        if trimmed.len() == rest.len() {
            continue;
        }
        for suffix in ["mensagem", "mensagens"] {
            if let Some(after) = trimmed.strip_prefix(suffix) {
                if after.chars().next().is_none_or(|ch| !is_word_char(ch)) {
                    return true;
                }
            }
        }
    }
    false
}

/// Lê o indicador de não lidas a partir do título do site (equivalente ao
/// `parseChatUnread` do Electron). Puro e tolerante: nunca devolve o título e
/// no máximo 99.
pub fn parse_chat_unread(title: &str) -> ChatUnread {
    let value = title.trim();
    if value.is_empty() {
        return ChatUnread::NONE;
    }

    if let Some(count) = parse_prefix_count(value) {
        return unread_with_count(count);
    }

    if value
        .chars()
        .next()
        .is_some_and(|first| CHAT_UNREAD_BULLETS.contains(&first))
    {
        return ChatUnread {
            count: 0,
            has_unread: true,
        };
    }

    if let Some(count) = parse_message_count(value) {
        return unread_with_count(count);
    }

    if contains_new_message(value) {
        return ChatUnread {
            count: 0,
            has_unread: true,
        };
    }

    ChatUnread::NONE
}

/// Nome do evento de não lidas da partição.
pub const fn chat_unread_event_name(partition: ChatPartition) -> &'static str {
    match partition {
        ChatPartition::GoLive => CHAT_UNREAD_EVENT,
        ChatPartition::WhatsApp => CHAT_WHATSAPP_UNREAD_EVENT,
    }
}

/// Estado interno: snapshot emitido + baseline do título do WhatsApp.
#[derive(Debug, Default)]
struct ChatUnreadInner {
    snapshot: ChatUnreadSnapshot,
    whatsapp_baseline: Option<ChatUnread>,
}

/// Último valor emitido por partição (estado só de sessão, nunca persistido).
#[derive(Debug, Default)]
pub struct ChatUnreadState {
    inner: Mutex<ChatUnreadInner>,
}

impl ChatUnreadState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, ChatUnreadInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn slot(snapshot: &mut ChatUnreadSnapshot, partition: ChatPartition) -> &mut ChatUnread {
        match partition {
            ChatPartition::GoLive => &mut snapshot.golive,
            ChatPartition::WhatsApp => &mut snapshot.whatsapp,
        }
    }

    /// Registra o novo valor e devolve `Some` apenas quando `count`/`has_unread`
    /// mudou em relação ao último emitido.
    pub fn record_change(&self, partition: ChatPartition, next: ChatUnread) -> Option<ChatUnread> {
        let next = next.normalized();
        let mut inner = self.lock();
        let current = Self::slot(&mut inner.snapshot, partition);
        if *current == next {
            return None;
        }
        *current = next;
        Some(next)
    }

    /// Processa um título do WhatsApp: primeiro título é baseline (sem som),
    /// só reemite quando `count`/`has_unread` muda e calcula `increased` contra
    /// o título anterior do WhatsApp.
    pub fn record_whatsapp_title(
        &self,
        next: ChatUnread,
        focused: bool,
    ) -> Option<ChatWhatsAppUnreadEvent> {
        let next = next.normalized();
        let mut inner = self.lock();
        let previous = inner.whatsapp_baseline;
        if previous == Some(next) {
            return None;
        }
        let increased = did_whatsapp_unread_increase(previous, next);
        inner.whatsapp_baseline = Some(next);
        inner.snapshot.whatsapp = next;
        Some(ChatWhatsAppUnreadEvent {
            count: next.count,
            has_unread: next.has_unread,
            increased,
            focused,
        })
    }

    /// Novo attach/reset do WhatsApp: zera baseline e contador.
    pub fn reset_whatsapp(&self) -> ChatWhatsAppUnreadEvent {
        let mut inner = self.lock();
        inner.whatsapp_baseline = None;
        inner.snapshot.whatsapp = ChatUnread::NONE;
        ChatWhatsAppUnreadEvent::NONE
    }

    pub fn current(&self, partition: ChatPartition) -> ChatUnread {
        let mut inner = self.lock();
        *Self::slot(&mut inner.snapshot, partition)
    }

    pub fn snapshot(&self) -> ChatUnreadSnapshot {
        self.lock().snapshot
    }
}

fn emit_chat_unread(app: &AppHandle, partition: ChatPartition, unread: ChatUnread) {
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            chat_unread_event_name(partition),
            unread,
        )
        .is_err()
    {
        // Sem detalhe do erro/título: só o tipo da partição.
        logger::warn(
            "chat",
            &format!(
                "falha ao emitir contador de não lidas do Chat ({})",
                partition.kind()
            ),
        );
    }
}

fn emit_whatsapp_unread(app: &AppHandle, event: ChatWhatsAppUnreadEvent) {
    if app
        .emit_to(
            crate::window::MAIN_WINDOW_LABEL,
            CHAT_WHATSAPP_UNREAD_EVENT,
            event,
        )
        .is_err()
    {
        logger::warn("chat", "falha ao emitir contador de não lidas do WhatsApp");
    }
}

/// Publica a não lida da partição só quando o valor muda. O título nunca é
/// recebido aqui — só o `ChatUnread` já calculado. Para o WhatsApp usa o
/// baseline/foco do título (comportamento do Electron).
pub fn publish_chat_unread(app: &AppHandle, partition: ChatPartition, next: ChatUnread) {
    match partition {
        ChatPartition::WhatsApp => {
            publish_whatsapp_unread(app, next, false);
        }
        ChatPartition::GoLive => {
            let Some(state) = app.try_state::<ChatUnreadState>() else {
                return;
            };
            let Some(change) = state.record_change(partition, next) else {
                return;
            };
            emit_chat_unread(app, partition, change);
        }
    }
}

/// Publica a não lida do WhatsApp com `increased`/`focused`; o título em si
/// nunca sai desta função.
pub fn publish_whatsapp_unread(
    app: &AppHandle,
    next: ChatUnread,
    focused: bool,
) -> Option<ChatWhatsAppUnreadEvent> {
    let state = app.try_state::<ChatUnreadState>()?;
    let event = state.record_whatsapp_title(next, focused)?;
    emit_whatsapp_unread(app, event);
    Some(event)
}

/// Zera o contador da partição (novo attach do guest, ex.: após recriação).
pub fn reset_chat_unread(app: &AppHandle, partition: ChatPartition) {
    match partition {
        ChatPartition::WhatsApp => {
            if let Some(state) = app.try_state::<ChatUnreadState>() {
                let event = state.reset_whatsapp();
                emit_whatsapp_unread(app, event);
            }
        }
        ChatPartition::GoLive => publish_chat_unread(app, partition, ChatUnread::NONE),
    }
}

/// Processa uma mudança de título do guest: calcula o contador e publica só se
/// mudou. O título nunca é logado nem sai desta função.
pub fn handle_chat_title(app: &AppHandle, partition: ChatPartition, title: &str) {
    let next = parse_chat_unread(title);
    publish_chat_unread(app, partition, next);
}

/// Variante que informa se o guest estava focado (usada no evento do WhatsApp).
pub fn handle_chat_title_with_focus(
    app: &AppHandle,
    partition: ChatPartition,
    title: &str,
    focused: bool,
) {
    let next = parse_chat_unread(title);
    match partition {
        ChatPartition::WhatsApp => {
            publish_whatsapp_unread(app, next, focused);
        }
        ChatPartition::GoLive => publish_chat_unread(app, partition, next),
    }
}

// Testes co-localizados (detecção de não lidas, estado e emissão só na mudança).
#[cfg(test)]
#[path = "unread.test.rs"]
mod tests;
