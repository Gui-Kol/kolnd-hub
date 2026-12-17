//! Testes co-localizados da validação de argumentos dos comandos de atualização.

use super::*;
use serde_json::json;

#[test]
fn validate_install_release_id_aceita_inteiro_positivo() {
    assert_eq!(validate_install_release_id(&json!(42)).unwrap(), 42);
    assert_eq!(
        validate_install_release_id(&json!(462_789_737)).unwrap(),
        462_789_737
    );
}

#[test]
fn validate_install_release_id_rejeita_resto_com_codigo_invalid_argument() {
    for value in [
        json!(0),
        json!(-1),
        json!(1.5),
        json!("123"),
        json!(null),
        json!(true),
        json!([1]),
        json!(9_007_199_254_740_992u64),
    ] {
        let error = validate_install_release_id(&value).unwrap_err();
        assert_eq!(error.code, IpcErrorCode::InvalidArgument, "valor: {value}");
        assert!(!error.message.is_empty());
        // Mensagem nunca ecoa o valor cru recebido do renderer.
        assert!(!error.message.contains("123"));
    }
}

#[test]
fn validate_open_release_page_aceita_apenas_repositorio_oficial_https() {
    let url = "https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0";
    assert_eq!(validate_open_release_page(&json!(url)).unwrap(), url);
}

#[test]
fn validate_open_release_page_rejeita_esquema_host_valor_ou_tipo_invalido() {
    for value in [
        json!("http://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0"),
        json!("https://github.com/outro/repo/releases/tag/v1.5.0"),
        json!("https://evil.example/releases/tag/v1.5.0"),
        json!("javascript:alert(1)"),
        json!(""),
        json!(42),
        json!(null),
    ] {
        let error = validate_open_release_page(&value).unwrap_err();
        assert!(matches!(
            error.code,
            IpcErrorCode::InvalidArgument | IpcErrorCode::NotAllowed
        ));
    }
}
