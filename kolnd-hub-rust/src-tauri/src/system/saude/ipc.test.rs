use super::*;
use serde_json::json;

#[test]
fn comandos_sem_argumentos_recusam_payload() {
    assert!(validate_no_payload(None).is_ok());
    assert!(validate_no_payload(Some(&Value::Null)).is_ok());
    assert!(validate_no_payload(Some(&json!({}))).is_err());
    assert!(validate_no_payload(Some(&json!(true))).is_err());
    assert!(validate_no_payload(Some(&json!([]))).is_err());
}

#[test]
fn discos_get_aceita_objeto_estrito_com_elevated_opcional() {
    assert_eq!(
        validate_discos_get_payload(None).unwrap(),
        SaudeDiscosGetParams { elevated: false }
    );
    assert_eq!(
        validate_discos_get_payload(Some(&Value::Null)).unwrap(),
        SaudeDiscosGetParams { elevated: false }
    );
    assert_eq!(
        validate_discos_get_payload(Some(&json!({}))).unwrap(),
        SaudeDiscosGetParams { elevated: false }
    );
    assert_eq!(
        validate_discos_get_payload(Some(&json!({ "elevated": true }))).unwrap(),
        SaudeDiscosGetParams { elevated: true }
    );
    assert_eq!(
        validate_discos_get_payload(Some(&json!({ "elevated": false }))).unwrap(),
        SaudeDiscosGetParams { elevated: false }
    );

    assert_eq!(
        validate_discos_get_payload(Some(&json!("true")))
            .unwrap_err()
            .field,
        "payload"
    );
    assert!(validate_discos_get_payload(Some(&json!([true]))).is_err());
    assert!(validate_discos_get_payload(Some(&json!({ "elevated": "sim" }))).is_err());
    assert!(validate_discos_get_payload(Some(&json!({ "elevated": 1 }))).is_err());
    assert!(validate_discos_get_payload(Some(&json!({ "extra": true }))).is_err());
    assert!(validate_discos_get_payload(Some(&json!({ "elevated": true, "extra": 1 }))).is_err());
    assert_eq!(
        validate_discos_get_payload(Some(&json!({ "extra": true })))
            .unwrap_err()
            .failure,
        crate::ipc::validation::ValidationFailure::UnknownField
    );
}

#[test]
fn set_alertas_exige_booleano_estrito() {
    assert!(validate_set_alertas_payload(Some(&json!(true))).unwrap());
    assert!(!validate_set_alertas_payload(Some(&json!(false))).unwrap());
    assert!(validate_set_alertas_payload(None).is_err());
    assert!(validate_set_alertas_payload(Some(&Value::Null)).is_err());
    assert!(validate_set_alertas_payload(Some(&json!("true"))).is_err());
    assert!(validate_set_alertas_payload(Some(&json!(1))).is_err());
    assert!(validate_set_alertas_payload(Some(&json!({ "habilitado": true }))).is_err());
    let erro = validate_set_alertas_payload(Some(&json!("sim"))).unwrap_err();
    assert_eq!(erro.field, "payload");
    assert!(erro.message.contains("tipo inválido"));
    assert!(!erro.message.contains("sim"));
}

#[test]
fn constantes_evento_e_serializacao_das_respostas() {
    assert_eq!(
        SAUDE_WINDOWS_EVENT, SAUDE_WINDOWS_PROGRESS_EVENT,
        "alias do evento aponta para o canal do Electron"
    );
    assert_eq!(SAUDE_WINDOWS_EVENT, "saude-windows:progress");

    let clear = ClearHistoryResult { success: true };
    assert_eq!(
        serde_json::to_value(&clear).unwrap(),
        json!({ "success": true })
    );

    let start_ok = SaudeWindowsStartResult {
        supported: true,
        ok: true,
        error: None,
    };
    assert_eq!(
        serde_json::to_value(&start_ok).unwrap(),
        json!({ "supported": true, "ok": true })
    );
    let start_err = SaudeWindowsStartResult {
        supported: false,
        ok: false,
        error: Some("indisponível".to_owned()),
    };
    assert_eq!(
        serde_json::to_value(&start_err).unwrap(),
        json!({ "supported": false, "ok": false, "error": "indisponível" })
    );

    let cancel = SaudeWindowsCancelResult {
        ok: false,
        error: Some("Nenhuma verificação em andamento.".to_owned()),
    };
    assert_eq!(
        serde_json::to_value(&cancel).unwrap(),
        json!({ "ok": false, "error": "Nenhuma verificação em andamento." })
    );

    let snapshot = SaudeDiscosSnapshot {
        supported: true,
        at: None,
        source: SaudeDiscosOrigem::Basic,
        disks: Vec::new(),
        volumes_sem_disco: None,
        error: None,
    };
    assert_eq!(
        serde_json::to_value(&snapshot).unwrap(),
        json!({ "supported": true, "at": null, "source": "basic", "disks": [] })
    );

    let alertas = SaudeAlertasSetResult {
        success: false,
        error: Some("erro".to_owned()),
    };
    assert_eq!(
        serde_json::to_value(&alertas).unwrap(),
        json!({ "success": false, "error": "erro" })
    );
}
