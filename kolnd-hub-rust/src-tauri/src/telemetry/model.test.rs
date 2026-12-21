use super::*;
use serde_json::json;

const EVENT_ID: &str = "123E4567-E89B-42D3-A456-426614174000";

fn valid_event() -> Value {
    json!({
        "eventId": EVENT_ID,
        "timestamp": "2026-12-18T12:34:56.789Z",
        "type": "session_start",
        "area": " Dashboard ",
        "action": "OPEN",
        "version": "1.5.0"
    })
}

#[test]
fn evento_valido_e_normalizado_sem_ecos() {
    let event = normalize_event(&valid_event()).unwrap();
    assert_eq!(event.event_id, EVENT_ID.to_ascii_lowercase());
    assert_eq!(event.timestamp, "2026-12-18T12:34:56.789Z");
    assert_eq!(event.event_type, "session_start");
    assert_eq!(event.area, "dashboard");
    assert_eq!(event.action, "open");
    assert_eq!(event.version, "1.5.0");
    let serialized = serde_json::to_value(&event).unwrap();
    assert_eq!(serialized["type"], "session_start");
    assert!(serialized.get("eventType").is_none());
}

#[test]
fn evento_rejeita_campos_extras_tipos_e_allowlists() {
    let mut extra = valid_event();
    extra["stack"] = json!("boom");
    assert!(normalize_event(&extra).is_none());

    let mut invalid_id = valid_event();
    invalid_id["eventId"] = json!("nao-e-uuid");
    assert!(normalize_event(&invalid_id).is_none());

    let mut v1 = valid_event();
    v1["eventId"] = json!("123e4567-e89b-12d3-a456-426614174000");
    assert!(normalize_event(&v1).is_none());

    for (key, value) in [
        ("timestamp", json!("2026-12-18 12:34:56")),
        ("type", json!("unknown")),
        ("area", json!("financeiro")),
        ("action", json!("delete")),
        ("version", json!("1.5")),
        ("version", json!("1.5.0-beta")),
    ] {
        let mut candidate = valid_event();
        candidate[key] = value;
        assert!(normalize_event(&candidate).is_none(), "campo {key}");
    }

    let missing = json!({ "eventId": EVENT_ID });
    assert!(normalize_event(&missing).is_none());
    assert!(normalize_event(&json!(null)).is_none());
    assert!(normalize_event(&json!([])).is_none());
}

#[test]
fn erro_valido_descarta_stack_e_valida_allowlists() {
    let value = json!({
        "eventId": EVENT_ID,
        "timestamp": "2026-12-18T12:34:56Z",
        "type": "handled",
        "screen": "configuracoes",
        "message": "operation_failed",
        "stack": "linha secreta com C:\\Users\\Fulano"
    });
    let error = normalize_error(&value).unwrap();
    assert_eq!(error.event_id, EVENT_ID.to_ascii_lowercase());
    assert_eq!(error.timestamp, "2026-12-18T12:34:56.000Z");
    assert_eq!(error.screen, "configuracoes");
    let serialized = serde_json::to_string(&error).unwrap();
    assert!(!serialized.contains("linha secreta"));
    assert!(!serialized.contains("stack"));

    for (key, value) in [
        ("type", json!("crashed")),
        ("screen", json!("desconhecida")),
        ("message", json!("stack trace com senha")),
        ("timestamp", json!("ontem")),
    ] {
        let mut candidate = json!({
            "eventId": EVENT_ID,
            "timestamp": "2026-12-18T12:34:56.000Z",
            "type": "uncaught",
            "screen": "chat",
            "message": "unknown_error"
        });
        candidate[key] = value;
        assert!(normalize_error(&candidate).is_none(), "campo {key}");
    }

    let mut extra = json!({
        "eventId": EVENT_ID,
        "timestamp": "2026-12-18T12:34:56.000Z",
        "type": "operation",
        "screen": "chat",
        "message": "request_timeout",
        "extra": true
    });
    assert!(normalize_error(&extra).is_none());
    extra.as_object_mut().unwrap().remove("extra");
    assert!(normalize_error(&extra).is_some());
}

fn valid_feedback(message: &str) -> Value {
    json!({
        "timestamp": "2026-12-18T12:34:56.5Z",
        "category": "sugestao",
        "message": message,
        "version": "1.5.0"
    })
}

#[test]
fn feedback_normaliza_quebras_e_rejeita_dados_sensiveis() {
    let feedback = normalize_feedback(&valid_feedback("  Odeio\tquebras\nno meio  ")).unwrap();
    assert_eq!(feedback.message, "Odeio quebras no meio");
    assert_eq!(feedback.timestamp, "2026-12-18T12:34:56.500Z");

    for message in [
        "meu token: abc1234",
        "senha=segredo",
        "api_key: xyz",
        "https://exemplo.com/rota",
        "C:\\Users\\Fulano\\arquivo",
        "\\\\servidor\\share",
        "contato@exemplo.com",
        "ip 192.168.0.1",
        "2001:db8::1",
        "rode --flag=1",
        "powershell -c dir",
        "/home/usuario/arquivo",
    ] {
        assert!(
            normalize_feedback(&valid_feedback(message)).is_none(),
            "deveria recusar: {message}"
        );
    }

    assert!(normalize_feedback(&valid_feedback("texto comum sem segredo")).is_some());
    let long = "a".repeat(TELEMETRY_FEEDBACK_MESSAGE_MAX + 1);
    assert!(normalize_feedback(&valid_feedback(&long)).is_none());
    assert!(normalize_feedback(&valid_feedback("   ")).is_none());

    let mut bad_category = valid_feedback("tudo certo");
    bad_category["category"] = json!("reclamacao");
    assert!(normalize_feedback(&bad_category).is_none());

    let mut extra = valid_feedback("tudo certo");
    extra["email"] = json!("x@y.com");
    assert!(normalize_feedback(&extra).is_none());
}

#[test]
fn versao_segura_aceita_apenas_tres_numeros() {
    assert!(is_safe_version("1.5.0"));
    assert!(is_safe_version("123.456.7890"));
    assert!(!is_safe_version("1.5"));
    assert!(!is_safe_version("1.5.0.1"));
    assert!(!is_safe_version("1.5.x"));
    assert!(!is_safe_version("1234.5.0"));
    assert!(!is_safe_version(".5.0"));
}

#[test]
fn ipv6_e_email_nao_geram_falso_positivo_em_texto_comum() {
    assert!(!contains_email_or_network("texto normal sem dados"));
    assert!(!contains_email_or_network("versão 1.2.3"));
    assert!(!contains_email_or_network("@ sem local"));
    assert!(contains_email_or_network("192.168.1.1"));
    assert!(contains_email_or_network("2001:db8::1"));
    assert!(contains_email_or_network("fulano@exemplo.com"));
}
