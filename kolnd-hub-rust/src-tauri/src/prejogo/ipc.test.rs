use super::*;
use serde_json::json;
use std::cell::RefCell;

#[test]
fn validate_settings_payload_aceita_apenas_whitelist() {
    for key in PreJogoSettingsKey::ALL {
        assert_eq!(
            validate_settings_payload(Some(&json!(key.as_str()))),
            Ok(key)
        );
    }
    for invalid in [
        None,
        Some(json!(null)),
        Some(json!(true)),
        Some(json!(1)),
        Some(json!([])),
        Some(json!({ "key": "display" })),
        Some(json!("")),
        Some(json!("display ")),
        Some(json!("game_mode")),
        Some(json!("file:///C:/Windows")),
        Some(json!("ms-settings:display")),
    ] {
        let error = validate_settings_payload(invalid.as_ref()).unwrap_err();
        assert!(
            !error.to_string().contains("ms-settings"),
            "erro não deve ecoar URI: {error}"
        );
    }
}

#[test]
fn validate_check_reexporta_validacao_estrita() {
    assert_eq!(validate_check(None), Ok(PreJogoCheckParams::default()));
    assert_eq!(
        validate_check(Some(&json!({ "force": true, "gameId": " id " }))),
        Ok(PreJogoCheckParams {
            force: true,
            game_id: Some("id".to_owned())
        })
    );
    assert!(validate_check(Some(&json!({ "force": "sim" }))).is_err());
    assert!(validate_check(Some(&json!({ "other": true }))).is_err());
}

#[test]
fn open_settings_tenta_fallback_de_uris_fixas() {
    let tried = RefCell::new(Vec::<String>::new());
    let result = open_settings_with(PreJogoSettingsKey::Graficos, |uri| {
        tried.borrow_mut().push(uri.to_owned());
        uri == "ms-settings:graphics"
    });
    assert_eq!(result, PreJogoOpenSettingsResult { ok: true });
    assert_eq!(
        tried.borrow().as_slice(),
        [
            "ms-settings:display-advancedgraphics",
            "ms-settings:graphics"
        ]
    );
}

#[test]
fn open_settings_falha_em_todas_as_uris() {
    let tried = RefCell::new(Vec::<String>::new());
    let result = open_settings_with(PreJogoSettingsKey::Energia, |uri| {
        tried.borrow_mut().push(uri.to_owned());
        false
    });
    assert_eq!(result, PreJogoOpenSettingsResult { ok: false });
    assert_eq!(tried.borrow().as_slice(), ["ms-settings:powersleep"]);
}

#[test]
fn open_settings_sucesso_na_primeira_uri_nao_tenta_a_segunda() {
    let tried = RefCell::new(Vec::<String>::new());
    let result = open_settings_with(PreJogoSettingsKey::Graficos, |uri| {
        tried.borrow_mut().push(uri.to_owned());
        true
    });
    assert!(result.ok);
    assert_eq!(
        tried.borrow().as_slice(),
        ["ms-settings:display-advancedgraphics"]
    );
}

#[test]
fn resultado_abertura_serializa_apenas_ok() {
    assert_eq!(
        serde_json::to_value(PreJogoOpenSettingsResult::ok()).unwrap(),
        json!({ "ok": true })
    );
    assert_eq!(
        serde_json::to_value(PreJogoOpenSettingsResult::failed()).unwrap(),
        json!({ "ok": false })
    );
}

#[test]
fn constantes_e_contrato_de_resultado_sao_estaveis() {
    assert_eq!(PreJogoSettingsKey::ALL.len(), 6);
    assert_eq!(
        MSG_TASK_ABORTED,
        "A verificação pré-jogo foi interrompida antes de terminar. Tente novamente."
    );
    let key = PreJogoSettingsKey::GameMode;
    assert_eq!(key.as_str(), "game-mode");
    assert_eq!(key.settings_uris(), &["ms-settings:gaming-gamemode"]);
}
