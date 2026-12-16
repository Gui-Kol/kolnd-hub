//! Testes co-localizados da validação dos comandos de mídia do Chat.

use super::*;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;

#[test]
fn validate_permission_set_args_aceita_objeto_estrito_valido() {
    let parsed = validate_permission_set_args(&json!({
        "kind": "microphone",
        "state": "allowed"
    }))
    .unwrap();
    assert_eq!(parsed.kind, ChatMediaKind::Microphone);
    assert_eq!(parsed.state, MediaPermissionState::Allowed);

    let parsed = validate_permission_set_args(&json!({
        "kind": "camera",
        "state": "blocked"
    }))
    .unwrap();
    assert_eq!(parsed.kind, ChatMediaKind::Camera);
    assert_eq!(parsed.state, MediaPermissionState::Blocked);

    let parsed = validate_permission_set_args(&json!({
        "kind": "camera",
        "state": "prompt"
    }))
    .unwrap();
    assert_eq!(parsed.state, MediaPermissionState::Prompt);
}

#[test]
fn validate_permission_set_args_rejeita_campos_tipos_e_allowlist() {
    for payload in [
        json!({"kind": "microphone"}),
        json!({"state": "allowed"}),
        json!({"kind": "microphone", "state": "allowed", "extra": true}),
        json!({"kind": "display", "state": "allowed"}),
        json!({"kind": "microphone", "state": "denied"}),
        json!({"kind": 1, "state": "allowed"}),
        json!({"kind": "microphone", "state": true}),
        json!(null),
        json!([]),
        json!("microphone"),
    ] {
        let error = validate_permission_set_args(&payload).unwrap_err();
        assert!(
            matches!(
                error.failure,
                ValidationFailure::InvalidType
                    | ValidationFailure::MissingField
                    | ValidationFailure::UnknownField
                    | ValidationFailure::NotAllowed
            ),
            "payload: {payload}, erro: {error:?}"
        );
    }
    // Nunca ecoa o valor cru recebido.
    let error = validate_permission_set_args(&json!({
        "kind": "segredo-cru",
        "state": "allowed"
    }))
    .unwrap_err();
    assert!(!error.message.contains("segredo-cru"));
}

#[test]
fn validate_display_response_args_aceita_escolha_e_cancelamento() {
    let parsed = validate_display_response_args(&json!({
        "requestId": "display-1",
        "sourceId": "screen:0",
        "audio": true
    }))
    .unwrap();
    assert_eq!(parsed.request_id, "display-1");
    assert_eq!(parsed.source_id.as_deref(), Some("screen:0"));
    assert!(parsed.audio);

    let cancelled = validate_display_response_args(&json!({
        "requestId": "display-1",
        "sourceId": null,
        "audio": false
    }))
    .unwrap();
    assert_eq!(cancelled.request_id, "display-1");
    assert_eq!(cancelled.source_id, None);
    assert!(!cancelled.audio);
}

#[test]
fn validate_display_response_args_rejeita_formato_limites_e_extras() {
    for missing in DISPLAY_RESPONSE_FIELDS {
        let mut payload = json!({
            "requestId": "display-1",
            "sourceId": "screen:0",
            "audio": false
        });
        payload.as_object_mut().unwrap().remove(missing);
        let error = validate_display_response_args(&payload).unwrap_err();
        assert_eq!(
            error.failure,
            ValidationFailure::MissingField,
            "campo: {missing}"
        );
    }

    for payload in [
        json!({"requestId": "display-1", "sourceId": "screen:0", "audio": false, "extra": 1}),
        json!({"requestId": "", "sourceId": null, "audio": false}),
        json!({"requestId": "display 1", "sourceId": null, "audio": false}),
        json!({"requestId": "display\n1", "sourceId": null, "audio": false}),
        json!({"requestId": "display-1", "sourceId": "screen 0", "audio": false}),
        json!({"requestId": "display-1", "sourceId": 42, "audio": false}),
        json!({"requestId": "display-1", "sourceId": true, "audio": false}),
        json!({"requestId": "display-1", "sourceId": null, "audio": "false"}),
        json!({"requestId": "display-1", "sourceId": null, "audio": 0}),
        json!({"requestId": "display-1", "sourceId": null}),
        json!(null),
        json!("display-1"),
    ] {
        assert!(
            validate_display_response_args(&payload).is_err(),
            "payload deveria falhar: {payload}"
        );
    }

    let long_request = "r".repeat(CHAT_DISPLAY_MAX_REQUEST_ID + 1);
    assert!(validate_display_response_args(&json!({
        "requestId": long_request,
        "sourceId": null,
        "audio": false
    }))
    .is_err());
    let long_source = "s".repeat(CHAT_DISPLAY_MAX_SOURCE_ID + 1);
    assert!(validate_display_response_args(&json!({
        "requestId": "display-1",
        "sourceId": long_source,
        "audio": false
    }))
    .is_err());

    let raw_secret = "segredo-de-janela";
    let error = validate_display_response_args(&json!({
        "requestId": "display-1",
        "sourceId": format!("{raw_secret} com espaço"),
        "audio": false
    }))
    .unwrap_err();
    assert!(!error.message.contains(raw_secret));
}

#[test]
fn validate_media_kind_e_state_usam_allowlist_fechada() {
    assert_eq!(
        validate_media_kind(&json!("microphone")).unwrap(),
        ChatMediaKind::Microphone
    );
    assert_eq!(
        validate_media_kind(&json!("camera")).unwrap(),
        ChatMediaKind::Camera
    );
    for value in [
        json!("display"),
        json!("Microphone"),
        json!(""),
        json!(1),
        json!(null),
    ] {
        let error = validate_media_kind(&value).unwrap_err();
        assert!(matches!(
            error.failure,
            ValidationFailure::NotAllowed | ValidationFailure::InvalidType
        ));
    }
    assert_eq!(
        validate_permission_state(&json!("prompt")).unwrap(),
        MediaPermissionState::Prompt
    );
    for value in [json!("denied"), json!("Allowed"), json!(""), json!(true)] {
        assert!(validate_permission_state(&value).is_err());
    }
}
