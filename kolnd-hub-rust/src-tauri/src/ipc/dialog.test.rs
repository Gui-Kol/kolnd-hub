//! Testes co-localizados dos helpers puros de `dialog:pick-path`.

use super::*;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;
use std::path::PathBuf;

#[test]
fn validate_pick_path_args_aceita_modos_e_opcionais() {
    let file = validate_pick_path_args(&json!("file"), None, None).unwrap();
    assert_eq!(file.mode, PickPathMode::File);
    assert_eq!(file.current_value, None);
    assert_eq!(file.dialog_title, None);

    let dir = validate_pick_path_args(
        &json!("directory"),
        Some(&json!(" \"C:\\Jogos\\jogo.exe\" ")),
        Some(&json!("  Escolha o jogo  ")),
    )
    .unwrap();
    assert_eq!(dir.mode, PickPathMode::Directory);
    assert_eq!(dir.current_value.as_deref(), Some("C:\\Jogos\\jogo.exe"));
    assert_eq!(dir.dialog_title.as_deref(), Some("Escolha o jogo"));

    let empty_current =
        validate_pick_path_args(&json!("file"), Some(&json!("   ")), Some(&json!(null))).unwrap();
    assert_eq!(empty_current.current_value, None);
    assert_eq!(empty_current.dialog_title, None);
}

#[test]
fn validate_pick_path_args_rejeita_modo_invalido_sem_ecoar_valor() {
    for mode in [
        json!("folder"),
        json!("FILE"),
        json!(1),
        json!(null),
        json!(""),
    ] {
        let error = validate_pick_path_args(&mode, None, None).unwrap_err();
        assert!(
            matches!(
                error.failure,
                ValidationFailure::NotAllowed | ValidationFailure::InvalidType
            ),
            "modo: {mode}, erro: {error:?}"
        );
    }
    let error = validate_pick_path_args(&json!("arquivo-secreto"), None, None).unwrap_err();
    assert!(!error.to_string().contains("arquivo-secreto"));

    assert_eq!(
        validate_pick_path_args(&json!("file"), Some(&json!(42)), None)
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_pick_path_args(
            &json!("file"),
            Some(&json!("x".repeat(CURRENT_VALUE_MAX_LENGTH + 1))),
            None
        )
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
    assert_eq!(
        validate_pick_path_args(&json!("file"), None, Some(&json!(true)))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn dialog_title_e_truncado_e_vazio_usa_padrao_por_modo() {
    let long = "x".repeat(200);
    let parsed = validate_pick_path_args(&json!("file"), None, Some(&json!(long.clone()))).unwrap();
    let title = effective_dialog_title(parsed.mode, parsed.dialog_title.as_deref());
    assert_eq!(title.chars().count(), DIALOG_TITLE_MAX_CHARS);
    assert!(title.chars().all(|ch| ch == 'x'));

    assert_eq!(
        effective_dialog_title(PickPathMode::File, None),
        DEFAULT_FILE_TITLE
    );
    assert_eq!(
        effective_dialog_title(PickPathMode::Directory, Some("   ")),
        DEFAULT_DIRECTORY_TITLE
    );
}

#[test]
fn compute_default_folder_espelha_electron() {
    let file = Path::new("C:\\Jogos\\jogo.exe");
    let dir = Path::new("C:\\Jogos");
    let missing = Path::new("C:\\Jogos\\nao-existe.exe");
    let no_parent = Path::new("C:\\Nada\\x.exe");

    // Arquivo existente: pasta-pai nos dois modos.
    assert_eq!(
        compute_default_folder(PickPathMode::File, file, |_| true),
        Some(PathBuf::from("C:\\Jogos"))
    );
    assert_eq!(
        compute_default_folder(PickPathMode::Directory, file, |_| true),
        Some(PathBuf::from("C:\\Jogos"))
    );
    // Pasta existente: modo directory usa a própria pasta; file usa o pai.
    assert_eq!(
        compute_default_folder(PickPathMode::Directory, dir, |_| true),
        Some(PathBuf::from("C:\\Jogos"))
    );
    assert_eq!(
        compute_default_folder(PickPathMode::File, dir, |_| true),
        Some(PathBuf::from("C:\\"))
    );
    // Caminho inexistente: pai existente vira pasta inicial.
    assert_eq!(
        compute_default_folder(PickPathMode::File, missing, |candidate| {
            candidate == dir
        }),
        Some(PathBuf::from("C:\\Jogos"))
    );
    assert_eq!(
        compute_default_folder(PickPathMode::File, no_parent, |_| false),
        None
    );
}

#[test]
fn pick_path_result_serializa_contrato_do_electron() {
    assert_eq!(
        serde_json::to_value(PickPathResult::picked("C:\\app.exe".to_owned())).unwrap(),
        json!({ "success": true, "path": "C:\\app.exe" })
    );
    assert_eq!(
        serde_json::to_value(PickPathResult::canceled()).unwrap(),
        json!({ "success": false, "canceled": true })
    );
    assert_eq!(
        serde_json::to_value(PickPathResult::failed(MSG_PICK_FAILED)).unwrap(),
        json!({ "success": false, "error": MSG_PICK_FAILED })
    );
    let envelope = IpcResponse::ok(PickPathResult::canceled());
    assert_eq!(
        serde_json::to_value(&envelope).unwrap(),
        json!({ "success": true, "data": { "success": false, "canceled": true } })
    );
}

#[cfg(not(windows))]
#[test]
fn pick_path_native_fora_do_windows_falha_sem_panico() {
    assert_eq!(
        pick_path_native("titulo", PickPathMode::File, None, None),
        Err(())
    );
}
