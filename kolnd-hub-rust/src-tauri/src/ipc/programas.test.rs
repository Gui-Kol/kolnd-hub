use super::*;
use serde_json::json;

#[test]
fn list_nao_aceita_argumentos() {
    assert!(validate_list_payload(None).is_ok());
    assert!(validate_list_payload(Some(&Value::Null)).is_ok());
    let err = validate_list_payload(Some(&json!({}))).unwrap_err();
    assert_eq!(err.field, "payload");
    assert!(validate_list_payload(Some(&json!("x"))).is_err());
}

#[test]
fn batch_valida_formato_limites_e_duplicados() {
    let ids = validate_uninstall_batch_payload(&json!({ "ids": ["ABCDEF", " 0123 "] })).unwrap();
    assert_eq!(ids, vec!["abcdef".to_owned(), "0123".to_owned()]);

    assert!(validate_uninstall_batch_payload(&json!({})).is_err());
    assert!(validate_uninstall_batch_payload(&json!({ "ids": "abc" })).is_err());
    assert!(validate_uninstall_batch_payload(&json!({ "ids": [] })).is_err());
    assert!(validate_uninstall_batch_payload(&json!({ "ids": ["abc", "ABC"] })).is_err());
    assert!(validate_uninstall_batch_payload(&json!({ "ids": ["zzz"] })).is_err());
    assert!(validate_uninstall_batch_payload(&json!({ "ids": ["abc"], "extra": 1 })).is_err());
    let too_many: Vec<String> = (0..=MAX_BATCH_IDS)
        .map(|index| format!("{index:016x}"))
        .collect();
    assert!(validate_uninstall_batch_payload(&json!({ "ids": too_many })).is_err());
    let max_ok: Vec<String> = (0..MAX_BATCH_IDS)
        .map(|index| format!("{index:016x}"))
        .collect();
    assert_eq!(
        validate_uninstall_batch_payload(&json!({ "ids": max_ok }))
            .unwrap()
            .len(),
        MAX_BATCH_IDS
    );
}

#[test]
fn one_exige_id_e_elevated_booleano() {
    let parsed = validate_uninstall_one_payload(&json!({ "id": "ABC", "elevated": true })).unwrap();
    assert_eq!(parsed.id, "abc");
    assert!(parsed.elevated);

    let parsed =
        validate_uninstall_one_payload(&json!({ "id": "abc", "elevated": false })).unwrap();
    assert!(!parsed.elevated);

    assert!(validate_uninstall_one_payload(&json!({ "id": "abc" })).is_err());
    assert!(validate_uninstall_one_payload(&json!({ "id": "abc", "elevated": "sim" })).is_err());
    assert!(validate_uninstall_one_payload(&json!({ "id": "xyz", "elevated": true })).is_err());
    assert!(
        validate_uninstall_one_payload(&json!({ "id": "abc", "elevated": true, "extra": 1 }))
            .is_err()
    );
}

#[test]
fn residues_valida_id_objeto_estrito() {
    assert_eq!(
        validate_residues_payload(&json!({ "id": "A1B2" })).unwrap(),
        "a1b2"
    );
    assert!(validate_residues_payload(&json!({})).is_err());
    assert!(validate_residues_payload(&json!({ "id": "xyz" })).is_err());
    assert!(validate_residues_payload(&json!({ "id": "abc", "extra": 1 })).is_err());
    assert!(validate_residues_payload(&json!("abc")).is_err());
}

#[test]
fn delete_residues_valida_lista_controles_e_duplicados() {
    let paths = validate_delete_residues_payload(&json!({
        "paths": [r" C:\Users\A\AppData\Local\App ", r"C:\ProgramData\Outro"]
    }))
    .unwrap();
    assert_eq!(
        paths,
        vec![
            r"C:\Users\A\AppData\Local\App".to_owned(),
            r"C:\ProgramData\Outro".to_owned()
        ]
    );

    assert!(validate_delete_residues_payload(&json!({})).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": "x" })).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": [] })).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": [42] })).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": [" "] })).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": ["C:\\a\nb"] })).is_err());
    assert!(validate_delete_residues_payload(&json!({ "paths": ["C:\\A", "c:\\a"] })).is_err());
    let long = format!("C:\\{}", "a".repeat(RESIDUE_PATH_MAX_LENGTH));
    assert!(validate_delete_residues_payload(&json!({ "paths": [long] })).is_err());
    let too_many: Vec<String> = (0..=MAX_RESIDUE_PATHS)
        .map(|index| format!(r"C:\Temp\App{index}"))
        .collect();
    assert!(validate_delete_residues_payload(&json!({ "paths": too_many })).is_err());
    assert!(
        validate_delete_residues_payload(&json!({ "paths": [r"C:\App"], "extra": 1 })).is_err()
    );
}

#[test]
fn progresso_serializa_em_camel_case_e_constantes_batem_com_electron() {
    assert_eq!(PROGRAMS_PROGRESS_EVENT, "programas:progress");
    let progress = ProgramaProgress {
        id: "abc".to_owned(),
        phase: "done".to_owned(),
        exit_code: Some(0),
        error: None,
    };
    let value = serde_json::to_value(&progress).unwrap();
    assert_eq!(
        value,
        json!({ "id": "abc", "phase": "done", "exitCode": 0 })
    );
    let running = ProgramaProgress::running("def");
    let value = serde_json::to_value(&running).unwrap();
    assert_eq!(value, json!({ "id": "def", "phase": "running" }));
}
