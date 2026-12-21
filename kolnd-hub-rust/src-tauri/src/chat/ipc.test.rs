//! Testes co-localizados da validação dos comandos de preferências/tela cheia
//! do Chat (Task 22).

use super::*;
use crate::chat::media::{CHAT_DISPLAY_REQUEST_EVENT, CHAT_DISPLAY_RESPONSE_EVENT};
use crate::chat::unread::CHAT_WHATSAPP_UNREAD_EVENT;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;

#[test]
fn validate_adblock_aceita_somente_objeto_estrito_com_enabled_booleano() {
    let parsed = validate_adblock_args(&json!({ "enabled": true })).unwrap();
    assert!(parsed.enabled);
    let parsed = validate_adblock_args(&json!({ "enabled": false })).unwrap();
    assert!(!parsed.enabled);

    for payload in [
        json!({}),
        json!({ "enabled": true, "extra": true }),
        json!({ "enabled": "true" }),
        json!({ "enabled": 1 }),
        json!({ "enabled": null }),
        json!(true),
        json!(null),
        json!([]),
        json!("enabled"),
    ] {
        let error = validate_adblock_args(&payload).unwrap_err();
        assert!(
            matches!(
                error.failure,
                ValidationFailure::InvalidType
                    | ValidationFailure::MissingField
                    | ValidationFailure::UnknownField
            ),
            "payload: {payload}, erro: {error:?}"
        );
        if let Some(raw) = payload.as_str() {
            assert!(!error.message.contains(raw));
        }
    }
}

#[test]
fn validate_whatsapp_prefs_aceita_patch_parcial_estrito() {
    let parsed = validate_whatsapp_prefs_args(&json!({ "enabled": true })).unwrap();
    assert_eq!(parsed.enabled, Some(true));
    assert_eq!(parsed.sound, None);
    assert_eq!(parsed.muted, None);

    let parsed = validate_whatsapp_prefs_args(&json!({
        "enabled": false,
        "sound": false,
        "muted": true
    }))
    .unwrap();
    assert_eq!(parsed.enabled, Some(false));
    assert_eq!(parsed.sound, Some(false));
    assert_eq!(parsed.muted, Some(true));
    assert!(!parsed.is_empty());

    let parsed = validate_whatsapp_prefs_args(&json!({ "muted": false })).unwrap();
    assert_eq!(parsed.muted, Some(false));
}

#[test]
fn validate_whatsapp_prefs_rejeita_vazio_chave_extra_e_tipo_errado() {
    for payload in [
        json!({}),
        json!({ "extra": true }),
        json!({ "enabled": "true" }),
        json!({ "sound": 1 }),
        json!({ "muted": null }),
        json!({ "enabled": true, "extra": false }),
        json!(null),
        json!(true),
        json!(["enabled"]),
        json!("enabled"),
    ] {
        let error = validate_whatsapp_prefs_args(&payload).unwrap_err();
        assert!(
            matches!(
                error.failure,
                ValidationFailure::InvalidType
                    | ValidationFailure::Empty
                    | ValidationFailure::UnknownField
            ),
            "payload: {payload}, erro: {error:?}"
        );
        if let Some(raw) = payload.as_str() {
            assert!(!error.message.contains(raw));
        }
    }
}

#[test]
fn validate_full_screen_aceita_apenas_booleano_estrito() {
    assert!(validate_full_screen_arg(&json!(true)).unwrap());
    assert!(!validate_full_screen_arg(&json!(false)).unwrap());

    for payload in [
        json!(null),
        json!("true"),
        json!(1),
        json!(0),
        json!({ "enabled": true }),
        json!([true]),
    ] {
        let error = validate_full_screen_arg(&payload).unwrap_err();
        assert_eq!(error.failure, ValidationFailure::InvalidType);
        assert_eq!(error.field, "fullscreen");
    }
}

#[test]
fn nomes_dos_eventos_e_payloads_esperados() {
    assert_eq!(CHAT_DISPLAY_REQUEST_EVENT, "chat:display-request");
    assert_eq!(CHAT_DISPLAY_RESPONSE_EVENT, "chat:respond-display-request");
    assert_eq!(CHAT_WHATSAPP_UNREAD_EVENT, "chat:whatsapp-unread");

    let payload = ChatPreferencesPayload::default();
    let envelope = IpcResponse::ok(payload);
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        json!({
            "success": true,
            "data": {
                "lastPath": "",
                "adBlock": true,
                "whatsapp": { "enabled": false, "sound": true, "muted": false }
            }
        })
    );
}

#[test]
fn stats_do_bloqueador_serializa_contagem() {
    let stats = ChatAdBlockStats { blocked: 7 };
    assert_eq!(
        serde_json::to_value(stats).unwrap(),
        json!({ "blocked": 7 })
    );
}
