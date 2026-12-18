//! Fila local de eventos de telemetria (em memória) + rate limit.
//!
//! Espelha as regras do `queue.ts`/`rateLimit.ts` do Electron:
//! - teto de 500 eventos e 512 KiB (medidos pelo JSON serializado);
//! - lote de envio máximo de 10 eventos;
//! - retry com atrasos fixos `[60 s, 5 min, 15 min, 30 min]` (após 4
//!   tentativas o evento expira);
//! - eventos com mais de 8 dias são descartados no flush;
//! - `enqueue` deduplica por `eventId`.
//!
//! Nesta versão do Rust não há envio remoto: `flush_with` existe para manter o
//! contrato testável (o callback `send` é injetado), mas a produção não o
//! conecta a nenhum endpoint.

#![allow(dead_code)]

use super::model::{normalize_event, TelemetryEvent};
use crate::store_schema::parse_iso_timestamp_ms;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;

pub const TELEMETRY_QUEUE_LIMIT: usize = 500;
pub const TELEMETRY_QUEUE_BYTES_LIMIT: usize = 512 * 1024;
pub const TELEMETRY_BATCH_LIMIT: usize = 10;
pub const TELEMETRY_RETRY_DELAYS_MS: [i64; 4] = [60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
pub const TELEMETRY_MAX_EVENT_AGE_MS: i64 = 8 * 24 * 60 * 60 * 1000;

/// Evento na fila com metadados de tentativa/agendamento.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryQueuedEvent {
    pub event_id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub area: String,
    pub action: String,
    pub version: String,
    pub attempts: u32,
    pub next_attempt_at: i64,
}

impl TelemetryQueuedEvent {
    fn from_event(event: TelemetryEvent, attempts: u32, next_attempt_at: i64) -> Self {
        Self {
            event_id: event.event_id,
            timestamp: event.timestamp,
            event_type: event.event_type,
            area: event.area,
            action: event.action,
            version: event.version,
            attempts,
            next_attempt_at,
        }
    }

    pub fn event(&self) -> TelemetryEvent {
        TelemetryEvent {
            event_id: self.event_id.clone(),
            timestamp: self.timestamp.clone(),
            event_type: self.event_type.clone(),
            area: self.area.clone(),
            action: self.action.clone(),
            version: self.version.clone(),
        }
    }
}

fn queue_bytes(items: &[TelemetryQueuedEvent]) -> usize {
    serde_json::to_string(items)
        .map(|text| text.len())
        .unwrap_or(usize::MAX)
}

fn value_to_i64_safe_integer(value: &Value) -> Option<i64> {
    let number = value.as_f64()?;
    if !number.is_finite() || number.fract() != 0.0 || number < 0.0 {
        return None;
    }
    // Number.isSafeInteger: até 2^53 - 1.
    if number > 9_007_199_254_740_991.0 {
        return None;
    }
    Some(number as i64)
}

/// Normaliza uma lista vinda de arquivo/IPC (tolerante, igual ao
/// `normalizeQueue`): descarta itens inválidos/duplicados e respeita os tetos.
pub fn normalize_queue(input: &Value) -> Vec<TelemetryQueuedEvent> {
    let Some(values) = input.as_array() else {
        return Vec::new();
    };
    let mut seen: Vec<String> = Vec::new();
    let mut items: Vec<TelemetryQueuedEvent> = Vec::new();
    for value in values {
        let Some(map) = value.as_object() else {
            continue;
        };
        let Some(attempts) = map
            .get("attempts")
            .and_then(Value::as_f64)
            .and_then(|number| {
                if number.is_finite() && number.fract() == 0.0 && (0.0..=4.0).contains(&number) {
                    Some(number as u32)
                } else {
                    None
                }
            })
        else {
            continue;
        };
        let Some(next_attempt_at) = map.get("nextAttemptAt").and_then(value_to_i64_safe_integer)
        else {
            continue;
        };
        let event_value = serde_json::json!({
            "eventId": map.get("eventId").cloned().unwrap_or(Value::Null),
            "timestamp": map.get("timestamp").cloned().unwrap_or(Value::Null),
            "type": map.get("type").cloned().unwrap_or(Value::Null),
            "area": map.get("area").cloned().unwrap_or(Value::Null),
            "action": map.get("action").cloned().unwrap_or(Value::Null),
            "version": map.get("version").cloned().unwrap_or(Value::Null),
        });
        let Some(normalized) = normalize_event(&event_value) else {
            continue;
        };
        if seen.contains(&normalized.event_id) {
            continue;
        }
        seen.push(normalized.event_id.clone());
        items.push(TelemetryQueuedEvent::from_event(
            normalized,
            attempts,
            next_attempt_at,
        ));
        if items.len() >= TELEMETRY_QUEUE_LIMIT {
            break;
        }
    }
    while queue_bytes(&items) > TELEMETRY_QUEUE_BYTES_LIMIT {
        items.pop();
    }
    items
}

/// Fila em memória protegida por `Mutex` (serializa enqueue/clear/flush).
#[derive(Default)]
pub struct TelemetryQueue {
    items: Mutex<Vec<TelemetryQueuedEvent>>,
}

impl TelemetryQueue {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<TelemetryQueuedEvent>> {
        match self.items.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn snapshot(&self) -> Vec<TelemetryQueuedEvent> {
        self.lock().clone()
    }

    /// Enfileira um evento normalizado; duplicados por `eventId` são sucesso
    /// sem nova entrada. Aplica os tetos de quantidade/bytes removendo os mais
    /// antigos (frente da fila).
    pub fn enqueue(&self, event: TelemetryEvent, now_ms: i64) -> bool {
        let value = match serde_json::to_value(&event) {
            Ok(value) => value,
            Err(_) => return false,
        };
        let Some(normalized) = normalize_event(&value) else {
            return false;
        };
        let mut items = self.lock();
        if items
            .iter()
            .any(|item| item.event_id == normalized.event_id)
        {
            return true;
        }
        items.push(TelemetryQueuedEvent::from_event(normalized, 0, now_ms));
        while items.len() > TELEMETRY_QUEUE_LIMIT
            || queue_bytes(&items) > TELEMETRY_QUEUE_BYTES_LIMIT
        {
            if items.is_empty() {
                break;
            }
            items.remove(0);
        }
        true
    }

    /// Envia (via callback injetado) até 10 eventos vencidos e aplica retry
    /// com backoff fixo. Devolve quantos eventos foram confirmados. Com
    /// `enabled = false` não faz nada.
    pub fn flush_with<F>(&self, send: F, enabled: bool, now_ms: i64) -> usize
    where
        F: FnOnce(&[TelemetryEvent]) -> bool,
    {
        if !enabled {
            return 0;
        }
        let mut items = self.lock();
        items.retain(|item| {
            parse_iso_timestamp_ms(&item.timestamp)
                .map(|timestamp| now_ms - timestamp <= TELEMETRY_MAX_EVENT_AGE_MS)
                .unwrap_or(false)
        });
        let due_ids: Vec<String> = items
            .iter()
            .filter(|item| item.next_attempt_at <= now_ms)
            .take(TELEMETRY_BATCH_LIMIT)
            .map(|item| item.event_id.clone())
            .collect();
        if due_ids.is_empty() {
            return 0;
        }
        let due: Vec<TelemetryEvent> = items
            .iter()
            .filter(|item| due_ids.contains(&item.event_id))
            .map(TelemetryQueuedEvent::event)
            .collect();
        let ok = send(&due);
        if ok {
            items.retain(|item| !due_ids.contains(&item.event_id));
            return due.len();
        }
        let mut next_items: Vec<TelemetryQueuedEvent> = Vec::with_capacity(items.len());
        for item in items.drain(..) {
            if !due_ids.contains(&item.event_id) {
                next_items.push(item);
                continue;
            }
            let attempts = item.attempts.saturating_add(1);
            if attempts as usize > TELEMETRY_RETRY_DELAYS_MS.len() {
                continue;
            }
            let delay = TELEMETRY_RETRY_DELAYS_MS[(attempts - 1) as usize];
            next_items.push(TelemetryQueuedEvent {
                attempts,
                next_attempt_at: now_ms.saturating_add(delay),
                ..item
            });
        }
        *items = next_items;
        0
    }

    pub fn clear(&self) {
        self.lock().clear();
    }
}

/// Janela fixa simples (anti-abuso do renderer), igual ao
/// `TelemetryRateLimiter` do Electron.
pub struct TelemetryRateLimiter {
    limit: u32,
    window_ms: i64,
    state: Mutex<RateLimiterState>,
}

#[derive(Debug, Clone, Copy, Default)]
struct RateLimiterState {
    window_started_at: Option<i64>,
    count: u32,
}

impl TelemetryRateLimiter {
    pub fn new(limit: u32, window_ms: i64) -> Self {
        Self {
            limit,
            window_ms,
            state: Mutex::new(RateLimiterState::default()),
        }
    }

    pub fn consume(&self, now_ms: i64) -> bool {
        if now_ms < 0 {
            return false;
        }
        let mut state = match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let reset = match state.window_started_at {
            None => true,
            Some(started) => now_ms < started || now_ms.saturating_sub(started) >= self.window_ms,
        };
        if reset {
            state.window_started_at = Some(now_ms);
            state.count = 0;
        }
        if state.count >= self.limit {
            return false;
        }
        state.count += 1;
        true
    }
}

#[cfg(test)]
#[path = "queue.test.rs"]
mod tests;
