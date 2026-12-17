//! Testes co-localizados da validação IPC da desinstalação (Task 16).

use super::*;
use crate::ipc::IpcErrorCode;
use serde_json::json;
use std::path::PathBuf;

#[test]
fn validate_kloud_confirmation_aceita_kolud_games_case_insensitive() {
    for phrase in ["KLOUD_GAMES", "kloud_games", "  KlOuD_GaMeS  "] {
        assert!(
            validate_kloud_confirmation(&json!(phrase)).is_ok(),
            "{phrase}"
        );
    }
    let error = validate_kloud_confirmation(&json!("segredo-123")).unwrap_err();
    assert_eq!(error.code, IpcErrorCode::InvalidArgument);
    assert!(error.message.contains("KLOUD_GAMES"));
    assert!(!error.message.contains("segredo-123"));

    let type_error = validate_kloud_confirmation(&json!(true)).unwrap_err();
    assert_eq!(type_error.code, IpcErrorCode::InvalidArgument);
    assert_eq!(
        validate_kloud_confirmation(&json!(null)).unwrap_err().code,
        IpcErrorCode::InvalidArgument
    );
    // Frase do Hub não vale para o Kloud Games.
    assert!(validate_kloud_confirmation(&json!("Kolnd Hub")).is_err());
}

#[test]
fn is_absolute_windows_path_aceita_unidade_e_unc() {
    assert!(is_absolute_windows_path("C:\\Backups"));
    assert!(is_absolute_windows_path("c:/backups/hub"));
    assert!(is_absolute_windows_path("D:\\x"));
    assert!(is_absolute_windows_path(
        "\\\\servidor\\compartilhamento\\hub"
    ));
    assert!(!is_absolute_windows_path("C:relativo"));
    assert!(!is_absolute_windows_path("\\relativo"));
    assert!(!is_absolute_windows_path("Backups\\Hub"));
    assert!(!is_absolute_windows_path(""));
    assert!(!is_absolute_windows_path("1:\\backups"));
}

#[test]
fn validate_backup_payload_aceita_null_vazio_e_caminho_absoluto() {
    assert_eq!(validate_backup_payload(&Value::Null).unwrap(), None);
    assert_eq!(validate_backup_payload(&json!({})).unwrap(), None);
    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": null })).unwrap(),
        None
    );
    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": "   " })).unwrap(),
        None
    );
    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": "  C:\\Backups\\Hub  " })).unwrap(),
        Some(PathBuf::from("C:\\Backups\\Hub"))
    );
    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": "\\\\servidor\\share" })).unwrap(),
        Some(PathBuf::from("\\\\servidor\\share"))
    );
}

#[test]
fn validate_backup_payload_rejeita_relativo_tipo_extra_e_limites() {
    let relative = validate_backup_payload(&json!({ "targetDir": "Backups\\Hub" })).unwrap_err();
    assert_eq!(relative.code, IpcErrorCode::InvalidArgument);
    assert!(relative.message.contains("absoluto"));
    assert!(!relative.message.contains("Backups"));

    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": 42 }))
            .unwrap_err()
            .code,
        IpcErrorCode::InvalidArgument
    );
    assert_eq!(
        validate_backup_payload(&json!({ "targetDir": "C:\\x", "extra": 1 }))
            .unwrap_err()
            .code,
        IpcErrorCode::InvalidArgument
    );
    assert!(validate_backup_payload(&json!({ "targetDir": "C:\\a\nb" }))
        .unwrap_err()
        .message
        .contains("formato inválido"));
    let long = format!("C:\\{}", "a".repeat(1100));
    assert!(validate_backup_payload(&json!({ "targetDir": long }))
        .unwrap_err()
        .message
        .contains("tamanho máximo"));
    assert_eq!(
        validate_backup_payload(&json!("C:\\Backups"))
            .unwrap_err()
            .code,
        IpcErrorCode::InvalidArgument
    );
}
