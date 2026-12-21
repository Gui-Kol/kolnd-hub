use super::*;
use crate::telemetry::model::TelemetryEvent;
use serde_json::json;

const TIMESTAMP: &str = "2026-12-18T12:00:00.000Z";
const OLD_TIMESTAMP: &str = "2020-01-01T00:00:00.000Z";
const NOW_MS: i64 = 1_798_000_000_000;

fn uuid_for(index: u32) -> String {
    format!("123e4567-e89b-42d3-a456-{:012x}", index)
}

fn event(index: u32) -> TelemetryEvent {
    TelemetryEvent {
        event_id: uuid_for(index),
        timestamp: TIMESTAMP.to_owned(),
        event_type: "action".to_owned(),
        area: "dashboard".to_owned(),
        action: "open".to_owned(),
        version: "1.5.0".to_owned(),
    }
}

#[test]
fn normalize_queue_filtra_invalidos_e_duplicados() {
    let valid = event(1);
    let duplicated = event(1);
    let mut second = event(2);
    second.timestamp = "2026-12-18T12:00:00.5Z".to_owned();
    let input = json!([
        { "eventId": valid.event_id, "timestamp": valid.timestamp, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 0, "nextAttemptAt": 10 },
        { "eventId": duplicated.event_id, "timestamp": duplicated.timestamp, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 1, "nextAttemptAt": 20 },
        { "eventId": second.event_id, "timestamp": second.timestamp, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 4, "nextAttemptAt": 30 },
        { "eventId": uuid_for(3), "timestamp": TIMESTAMP, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 5, "nextAttemptAt": 40 },
        { "eventId": uuid_for(4), "timestamp": TIMESTAMP, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 0, "nextAttemptAt": -1 },
        { "eventId": uuid_for(5), "timestamp": TIMESTAMP, "type": "action", "area": "dashboard", "action": "open", "version": "1.5.0", "attempts": 1.5, "nextAttemptAt": 0 },
        "lixo",
        null
    ]);
    let items = normalize_queue(&input);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].event_id, uuid_for(1));
    assert_eq!(items[0].attempts, 0);
    assert_eq!(items[0].next_attempt_at, 10);
    assert_eq!(items[1].event_id, uuid_for(2));
    assert_eq!(items[1].attempts, 4);
    assert_eq!(items[1].next_attempt_at, 30);
    assert!(normalize_queue(&json!({})).is_empty());
}

#[test]
fn enqueue_deduplica_e_respeita_teto_de_quantidade() {
    let queue = TelemetryQueue::new();
    assert!(queue.enqueue(event(1), NOW_MS));
    assert!(queue.enqueue(event(1), NOW_MS));
    assert_eq!(queue.len(), 1);

    for index in 2..=(TELEMETRY_QUEUE_LIMIT as u32 + 5) {
        assert!(queue.enqueue(event(index), NOW_MS));
    }
    assert_eq!(queue.len(), TELEMETRY_QUEUE_LIMIT);
    let snapshot = queue.snapshot();
    assert_eq!(snapshot[0].event_id, uuid_for(6));
    assert_eq!(
        snapshot.last().unwrap().event_id,
        uuid_for(TELEMETRY_QUEUE_LIMIT as u32 + 5)
    );

    queue.clear();
    assert!(queue.is_empty());
}

#[test]
fn enqueue_valida_evento_normalizado() {
    let queue = TelemetryQueue::new();
    let mut invalid = event(1);
    invalid.area = "fora".to_owned();
    assert!(!queue.enqueue(invalid, NOW_MS));
    assert!(queue.is_empty());
}

#[test]
fn flush_envia_em_lotes_e_aplica_sucesso() {
    let queue = TelemetryQueue::new();
    for index in 1..=12 {
        queue.enqueue(event(index), NOW_MS);
    }
    let received = std::cell::RefCell::new(Vec::new());
    let sent = queue.flush_with(
        |items| {
            received.borrow_mut().push(items.len());
            true
        },
        true,
        NOW_MS,
    );
    assert_eq!(sent, TELEMETRY_BATCH_LIMIT);
    assert_eq!(received.into_inner(), vec![TELEMETRY_BATCH_LIMIT]);
    assert_eq!(queue.len(), 2);

    let sent = queue.flush_with(|items| items.len() == 2, true, NOW_MS);
    assert_eq!(sent, 2);
    assert!(queue.is_empty());

    // Desabilitado não envia nem altera.
    queue.enqueue(event(99), NOW_MS);
    let mut called = false;
    let sent = queue.flush_with(
        |_| {
            called = true;
            true
        },
        false,
        NOW_MS,
    );
    assert_eq!(sent, 0);
    assert!(!called);
    assert_eq!(queue.len(), 1);
}

#[test]
fn flush_aplica_retry_com_backoff_e_expira_apos_quatro_tentativas() {
    let queue = TelemetryQueue::new();
    queue.enqueue(event(1), NOW_MS);
    let mut failed_calls = 0;
    let mut now = NOW_MS;

    let result = queue.flush_with(
        |_| {
            failed_calls += 1;
            false
        },
        true,
        now,
    );
    assert_eq!(result, 0);
    let item = queue.snapshot()[0].clone();
    assert_eq!(item.attempts, 1);
    assert_eq!(item.next_attempt_at, NOW_MS + TELEMETRY_RETRY_DELAYS_MS[0]);

    // Antes do atraso não há envio.
    assert_eq!(queue.flush_with(|_| true, true, NOW_MS + 1), 0);
    assert_eq!(failed_calls, 1);

    for delay in TELEMETRY_RETRY_DELAYS_MS.iter().skip(1) {
        now = queue.snapshot()[0].next_attempt_at;
        assert_eq!(queue.flush_with(|_| false, true, now), 0);
        let expected_next = now + delay;
        assert_eq!(queue.snapshot()[0].next_attempt_at, expected_next);
        failed_calls += 1;
    }
    assert_eq!(failed_calls, 4);
    assert_eq!(queue.snapshot()[0].attempts, 4);

    // Quinta falha remove o evento.
    now = queue.snapshot()[0].next_attempt_at;
    assert_eq!(queue.flush_with(|_| false, true, now), 0);
    assert!(queue.is_empty());
}

#[test]
fn flush_descarta_eventos_com_mais_de_oito_dias() {
    let queue = TelemetryQueue::new();
    let mut old = event(1);
    old.timestamp = OLD_TIMESTAMP.to_owned();
    queue.enqueue(old, NOW_MS);
    queue.enqueue(event(2), NOW_MS);
    let mut called = 0;
    let sent = queue.flush_with(
        |items| {
            called += 1;
            assert_eq!(items.len(), 1);
            true
        },
        true,
        NOW_MS,
    );
    assert_eq!(sent, 1);
    assert_eq!(called, 1);
    assert!(queue.is_empty());
}

#[test]
fn rate_limiter_usa_janela_fixa_e_recusa_tempo_invalido() {
    let limiter = TelemetryRateLimiter::new(2, 1_000);
    assert!(!limiter.consume(-1));
    assert!(limiter.consume(0));
    assert!(limiter.consume(10));
    assert!(!limiter.consume(20));
    assert!(limiter.consume(1_000));
    assert!(limiter.consume(1_500));
    assert!(!limiter.consume(1_999));
    // Relógio voltou: reinicia a janela.
    assert!(limiter.consume(500));
    assert!(limiter.consume(501));
    assert!(!limiter.consume(502));
}
