use super::*;
use crate::telemetry::model::{TelemetryError, TelemetryEvent, TelemetryFeedback};
use crate::telemetry::preferences::{
    telemetry_file_path_in, TelemetryPreferencesStore, MSG_SAVE_PREFERENCES_FAILED,
};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kolnd-telemetry-ipc-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

const ENDPOINT: &str = "https://script.google.com/macros/s/AbCdEfGhIj123456/exec";
const API_KEY: &str = "abcdEFGH1234567890abcdEFGH1234567890+/=";
const EVENT_ID: &str = "123e4567-e89b-42d3-a456-426614174000";

fn state_with_temp(tag: &str) -> (TempDir, TelemetryState, PathBuf) {
    let dir = TempDir::new(tag);
    let path = telemetry_file_path_in(&dir.path);
    let store = TelemetryPreferencesStore::at(&path);
    store.ensure_installation_id();
    let state = TelemetryState::with_store(store);
    (dir, state, path)
}

fn event_payload() -> Value {
    json!({
        "eventId": EVENT_ID,
        "timestamp": "2026-12-18T12:34:56.000Z",
        "type": "action",
        "area": "dashboard",
        "action": "open",
        "version": "1.5.0"
    })
}

#[test]
fn set_preferences_valida_objeto_estrito_e_allowlists() {
    let patch = validate_set_preferences_payload(Some(&json!({ "enabled": true }))).unwrap();
    assert_eq!(patch.enabled, Some(true));
    assert!(patch.endpoint.is_none());

    let patch = validate_set_preferences_payload(Some(&json!({
        "endpoint": format!("  {ENDPOINT}  "),
        "apiKey": format!("  {API_KEY}  ")
    })))
    .unwrap();
    assert_eq!(patch.endpoint.as_deref(), Some(ENDPOINT));
    assert_eq!(patch.api_key.as_deref(), Some(API_KEY));

    let secrets = "VALOR-SECRETO";
    for invalid in [
        json!(null),
        json!("texto"),
        json!([]),
        json!({}),
        json!({ "enabled": "sim" }),
        json!({ "enabled": 1 }),
        json!({ "endpoint": 42 }),
        json!({ "apiKey": 42 }),
        json!({ "endpoint": format!("http://x/{secrets}") }),
        json!({ "apiKey": secrets }),
        json!({ "enabled": true, "extra": true }),
        json!({ "api_key": API_KEY }),
    ] {
        let error = validate_set_preferences_payload(Some(&invalid)).unwrap_err();
        assert!(!error.to_string().contains(secrets));
        assert!(validate_set_preferences_payload(Some(&invalid)).is_err());
    }
    assert!(validate_set_preferences_payload(None).is_err());
}

#[test]
fn validadores_de_evento_erro_e_feedback_nao_ecoam_valores() {
    assert!(validate_event_payload(Some(&event_payload())).is_ok());
    let invalid_event = json!({ "eventId": EVENT_ID, "area": "SEGREDO-123" });
    let error = validate_event_payload(Some(&invalid_event)).unwrap_err();
    assert_eq!(error.field, "payload");
    assert!(!error.to_string().contains("SEGREDO-123"));
    assert!(validate_event_payload(None).is_err());

    let error_payload = json!({
        "eventId": EVENT_ID,
        "timestamp": "2026-12-18T12:34:56.000Z",
        "type": "uncaught",
        "screen": "chat",
        "message": "unknown_error",
        "stack": "SEGREDO-STACK"
    });
    let parsed = validate_error_payload(Some(&error_payload)).unwrap();
    assert_eq!(parsed.message, "unknown_error");
    assert!(validate_error_payload(Some(&json!({ "eventId": "SEGREDO-123" }))).is_err());
    assert!(validate_error_payload(None).is_err());

    let feedback_payload = json!({
        "timestamp": "2026-12-18T12:34:56.000Z",
        "category": "elogio",
        "message": "Gostei muito",
        "version": "1.5.0"
    });
    assert!(validate_feedback_payload(Some(&feedback_payload)).is_ok());
    let mut secret_feedback = feedback_payload;
    secret_feedback["message"] = json!("token=SEGREDO-123");
    let error = validate_feedback_payload(Some(&secret_feedback)).unwrap_err();
    assert!(!error.to_string().contains("SEGREDO-123"));
    assert!(validate_feedback_payload(None).is_err());
}

#[test]
fn get_preferences_nao_expoe_api_key_e_gera_instalacao() {
    let (_dir, state, _path) = state_with_temp("get");
    let prefs = get_preferences(&state);
    assert!(!prefs.enabled);
    assert!(crate::telemetry::preferences::is_uuid_v4(
        &prefs.installation_id
    ));
    let serialized = serde_json::to_string(&prefs).unwrap();
    assert!(!serialized.contains("apiKey"));
}

#[test]
fn set_preferences_exige_configuracao_para_ativar() {
    let (_dir, state, _path) = state_with_temp("enable-empty");
    let result = set_preferences(
        &state,
        &TelemetryPrefsPatch {
            enabled: Some(true),
            endpoint: None,
            api_key: None,
        },
    );
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_ENABLE_REQUIRES_CONFIG));
    assert!(!state.store.snapshot().enabled);
}

#[test]
fn set_preferences_persiste_gera_session_start_e_limpa_fila() {
    let (_dir, state, path) = state_with_temp("flow");
    let configure = TelemetryPrefsPatch {
        enabled: None,
        endpoint: Some(ENDPOINT.to_owned()),
        api_key: Some(API_KEY.to_owned()),
    };
    assert!(set_preferences(&state, &configure).success);
    assert!(!state.store.snapshot().enabled);
    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains(API_KEY));

    // Evento com telemetria desabilitada é recusado.
    let event = validate_event_payload(Some(&event_payload())).unwrap();
    let denied = enqueue_event(&state, event.clone());
    assert!(!denied.success);
    assert!(denied.error.is_none());

    let enabled = TelemetryPrefsPatch {
        enabled: Some(true),
        endpoint: None,
        api_key: None,
    };
    assert!(set_preferences(&state, &enabled).success);
    assert!(state.store.snapshot().enabled);
    assert_eq!(
        state.queue.len(),
        1,
        "session_start de reativação enfileirado"
    );
    let queued = state.queue.snapshot()[0].clone();
    assert_eq!(queued.event_type, "session_start");
    assert_eq!(queued.area, "dashboard");
    assert_eq!(queued.action, "open");
    assert_eq!(queued.version, env!("CARGO_PKG_VERSION"));

    assert!(enqueue_event(&state, event.clone()).success);
    assert!(enqueue_event(&state, event).success);
    assert_eq!(state.queue.len(), 2);

    // Trocar o destino limpa a fila.
    let change_destination = TelemetryPrefsPatch {
        enabled: None,
        endpoint: Some("https://script.google.com/macros/s/OutroToken12345/exec".to_owned()),
        api_key: None,
    };
    assert!(set_preferences(&state, &change_destination).success);
    assert!(state.queue.is_empty());

    // Desligar também limpa a fila.
    let disabled = TelemetryPrefsPatch {
        enabled: Some(false),
        endpoint: None,
        api_key: None,
    };
    assert!(set_preferences(&state, &disabled).success);
    assert!(!state.store.snapshot().enabled);
    assert!(state.queue.is_empty());
}

#[test]
fn clear_local_preserva_instalacao_e_limpa_fila() {
    let (_dir, state, _path) = state_with_temp("clear");
    let id = state.store.snapshot().installation_id;
    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: None,
                endpoint: Some(ENDPOINT.to_owned()),
                api_key: Some(API_KEY.to_owned()),
            }
        )
        .success
    );
    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: Some(true),
                endpoint: None,
                api_key: None,
            }
        )
        .success
    );
    assert!(!state.queue.is_empty());

    let result = clear_local(&state);
    assert!(result.success);
    let prefs = state.store.snapshot();
    assert!(!prefs.enabled);
    assert!(prefs.endpoint.is_empty());
    assert!(prefs.api_key.is_empty());
    assert_eq!(prefs.installation_id, id);
    assert!(state.queue.is_empty());
}

#[test]
fn send_error_e_feedback_respeitam_consentimento_e_rate_limit_sem_envio_remoto() {
    let (_dir, state, _path) = state_with_temp("send");
    let error = TelemetryError {
        event_id: EVENT_ID.to_owned(),
        timestamp: "2026-12-18T12:34:56.000Z".to_owned(),
        event_type: "uncaught".to_owned(),
        screen: "chat".to_owned(),
        message: "unknown_error".to_owned(),
    };
    let feedback = TelemetryFeedback {
        timestamp: "2026-12-18T12:34:56.000Z".to_owned(),
        category: "sugestao".to_owned(),
        message: "texto seguro".to_owned(),
        version: "1.5.0".to_owned(),
    };

    // Desabilitada: recusa sem erro.
    let denied = send_error(&state, error.clone());
    assert!(!denied.success);
    assert!(denied.error.is_none());
    let denied = send_feedback(&state, feedback.clone());
    assert!(!denied.success);
    assert!(denied.error.is_none());

    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: None,
                endpoint: Some(ENDPOINT.to_owned()),
                api_key: Some(API_KEY.to_owned()),
            }
        )
        .success
    );
    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: Some(true),
                endpoint: None,
                api_key: None,
            }
        )
        .success
    );

    for _ in 0..IMMEDIATE_SEND_LIMIT {
        let result = send_error(&state, error.clone());
        assert!(!result.success);
        assert_eq!(result.error.as_deref(), Some(MSG_REMOTE_SENDING_DISABLED));
    }
    // Limite atingido: nega sem erro, inclusive para feedback.
    let limited = send_feedback(&state, feedback);
    assert!(!limited.success);
    assert!(limited.error.is_none());
}

#[test]
fn refresh_remote_sempre_devolve_nulos() {
    let (_dir, state, _path) = state_with_temp("refresh");
    let result = refresh_remote(&state);
    let value = serde_json::to_value(&result).unwrap();
    assert_eq!(value, json!({ "config": null, "license": null }));

    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: None,
                endpoint: Some(ENDPOINT.to_owned()),
                api_key: Some(API_KEY.to_owned()),
            }
        )
        .success
    );
    assert!(
        set_preferences(
            &state,
            &TelemetryPrefsPatch {
                enabled: Some(true),
                endpoint: None,
                api_key: None,
            }
        )
        .success
    );
    let result = refresh_remote(&state);
    assert!(result.config.is_none());
    assert!(result.license.is_none());
}

#[test]
fn falha_de_disco_vira_resultado_estruturado_sem_panico() {
    let dir = TempDir::new("blocked");
    let blocker = dir.path.join("arquivo");
    fs::write(&blocker, "x").unwrap();
    let store = TelemetryPreferencesStore::at(blocker.join("telemetry.json"));
    store.ensure_installation_id();
    let state = TelemetryState::with_store(store);
    let result = set_preferences(
        &state,
        &TelemetryPrefsPatch {
            enabled: None,
            endpoint: Some(ENDPOINT.to_owned()),
            api_key: Some(API_KEY.to_owned()),
        },
    );
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_SAVE_PREFERENCES_FAILED));
    let result = clear_local(&state);
    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some(MSG_SAVE_PREFERENCES_FAILED));
}

#[test]
fn blocking_executa_fora_da_thread_e_propaga_erro() {
    let caller = std::thread::current().id();
    let worker = tauri::async_runtime::block_on(blocking("telemetry:test", || {
        Ok(std::thread::current().id())
    }));
    assert!(worker.success);
    assert_ne!(worker.data.unwrap(), caller);

    let response: IpcResponse<()> =
        tauri::async_runtime::block_on(blocking("telemetry:test", || {
            Err(IpcError::busy("ocupado"))
        }));
    assert!(!response.success);
    assert_eq!(response.error.unwrap().code, IpcErrorCode::Busy);
}

#[test]
fn resultados_serializam_em_camel_case() {
    let ok = TelemetryOperationResult::ok();
    assert_eq!(
        serde_json::to_value(&ok).unwrap(),
        json!({ "success": true })
    );
    let failed = TelemetryOperationResult::failed("erro");
    assert_eq!(
        serde_json::to_value(&failed).unwrap(),
        json!({ "success": false, "error": "erro" })
    );
    let event: TelemetryEvent = validate_event_payload(Some(&event_payload())).unwrap();
    assert_eq!(event.event_type, "action");
}
