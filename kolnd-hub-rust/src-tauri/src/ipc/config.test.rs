//! Testes co-localizados dos validadores e stores da tela Configurações (Task 14).

use super::*;
use crate::ipc::validation::ValidationFailure;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-config-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn temp_files_in(dir: &Path) -> Vec<String> {
    fs::read_dir(dir)
        .expect("ler diretório temporário")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect()
}

#[test]
fn normalize_general_prefs_segue_defaults_e_allowlists() {
    let defaults = GeneralPrefs::default();
    assert_eq!(defaults.theme, "dark");
    assert_eq!(defaults.language, "pt-BR");
    assert!(defaults.notify_on_crash);
    assert!(!defaults.start_with_windows);
    assert_eq!(defaults.usage_log, UsageLogPrefs::default());

    let full = normalize_general_prefs(&json!({
        "theme": "dark",
        "language": "pt-BR",
        "notifyOnCrash": false,
        "startWithWindows": true,
        "usageLog": { "enabled": false, "retentionDays": 90 }
    }));
    assert_eq!(
        full,
        GeneralPrefs {
            theme: "dark".to_owned(),
            language: "pt-BR".to_owned(),
            notify_on_crash: false,
            start_with_windows: true,
            usage_log: UsageLogPrefs {
                enabled: false,
                retention_days: 90
            }
        }
    );

    let garbage = normalize_general_prefs(&json!({
        "theme": "claro",
        "language": "en-US",
        "notifyOnCrash": "sim",
        "startWithWindows": 1,
        "usageLog": { "enabled": "x", "retentionDays": 400 }
    }));
    assert_eq!(garbage, GeneralPrefs::default());
    assert_eq!(
        normalize_general_prefs(&json!(null)),
        GeneralPrefs::default()
    );
    assert_eq!(normalize_general_prefs(&json!([])), GeneralPrefs::default());
}

#[test]
fn validate_general_patch_aceita_parcial_e_rejeita_invalido() {
    let patch = validate_general_patch(&json!({ "theme": "dark" })).unwrap();
    assert_eq!(patch.theme.as_deref(), Some("dark"));
    assert_eq!(patch.language, None);
    assert!(patch.touches_store_prefs());

    let full = validate_general_patch(&json!({
        "theme": "dark",
        "language": "pt-BR",
        "notifyOnCrash": false,
        "startWithWindows": true
    }))
    .unwrap();
    assert_eq!(full.notify_on_crash, Some(false));
    assert_eq!(full.start_with_windows, Some(true));
    assert!(full.touches_store_prefs());
    assert!(!GeneralPrefsPatch::default().touches_store_prefs());

    // Campo legado do Kloud Games não é mais aceito no patch.
    assert_eq!(
        validate_general_patch(&json!({ "launchKloudOnStart": true }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );

    assert_eq!(
        validate_general_patch(&json!({})).unwrap_err().failure,
        ValidationFailure::Empty
    );
    assert_eq!(
        validate_general_patch(&json!({ "tema": "dark" }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_general_patch(&json!({ "theme": "claro" }))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    let err = validate_general_patch(&json!({ "language": "en-US" })).unwrap_err();
    assert_eq!(err.failure, ValidationFailure::NotAllowed);
    assert!(!err.message.contains("en-US"));
    assert_eq!(
        validate_general_patch(&json!({ "notifyOnCrash": 1 }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_general_patch(&json!({ "startWithWindows": "sim" }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_general_patch(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_usage_log_prefs_exige_booleano_e_retencao_valida() {
    for days in usage_log::USAGE_RETENTION_OPTIONS {
        let prefs = validate_usage_log_prefs(&json!({
            "enabled": true,
            "retentionDays": days
        }))
        .unwrap();
        assert!(prefs.enabled);
        assert_eq!(prefs.retention_days, days);
    }
    let disabled = validate_usage_log_prefs(&json!({
        "enabled": false,
        "retentionDays": 30
    }))
    .unwrap();
    assert!(!disabled.enabled);

    assert_eq!(
        validate_usage_log_prefs(&json!({ "enabled": true, "retentionDays": 14 }))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_usage_log_prefs(&json!({ "enabled": "sim", "retentionDays": 30 }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_usage_log_prefs(&json!({ "enabled": true }))
            .unwrap_err()
            .failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        validate_usage_log_prefs(&json!({ "enabled": true, "retentionDays": 30, "extra": 1 }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_usage_log_prefs(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_usage_filters_aceita_ausente_null_e_objeto_estrito() {
    assert_eq!(
        validate_usage_filters(None).unwrap(),
        UsageReadOptions::default()
    );
    assert_eq!(
        validate_usage_filters(Some(&Value::Null)).unwrap(),
        UsageReadOptions::default()
    );
    let options = validate_usage_filters(Some(&json!({
        "from": "2026-11-01",
        "to": "2026-11-25",
        "type": "page-view",
        "page": "settings",
        "limit": 50
    })))
    .unwrap();
    assert_eq!(options.from.as_deref(), Some("2026-11-01"));
    assert_eq!(options.to.as_deref(), Some("2026-11-25"));
    assert_eq!(options.kind, Some(UsageEventType::PageView));
    assert_eq!(options.page, Some(UsagePage::Settings));
    assert_eq!(options.limit, Some(50));

    assert!(validate_usage_filters(Some(&json!({ "from": null, "to": null }))).is_ok());
    assert_eq!(
        validate_usage_filters(Some(&json!({ "from": "25-11-2026" })))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_usage_filters(Some(&json!({ "type": "wipe" })))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_usage_filters(Some(&json!({ "page": "admin" })))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_usage_filters(Some(&json!({ "limit": 0 })))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_usage_filters(Some(&json!({ "limit": 99_999 })))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_usage_filters(Some(&json!({ "desconhecido": 1 })))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
}

#[test]
fn validate_export_format_e_page_e_app_event() {
    assert_eq!(
        validate_export_format(&json!({ "format": "json" })).unwrap(),
        UsageExportFormat::Json
    );
    assert_eq!(
        validate_export_format(&json!({ "format": "csv" })).unwrap(),
        UsageExportFormat::Csv
    );
    assert_eq!(
        validate_export_format(&json!({ "format": "xml" }))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_export_format(&json!({})).unwrap_err().failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        validate_export_format(&json!({ "format": "json", "path": "C:\\x" }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );

    assert_eq!(
        validate_page_value(&json!("biblioteca")).unwrap(),
        UsagePage::Biblioteca
    );
    assert_eq!(
        validate_page_value(&json!("admin")).unwrap_err().failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_page_value(&json!(1)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );

    let (kind, input) = validate_app_event_payload(&json!({
        "type": "app-launch",
        "appId": "app-1",
        "name": "App Um"
    }))
    .unwrap();
    assert_eq!(kind, UsageEventType::AppLaunch);
    assert_eq!(input.app_id.as_deref(), Some("app-1"));
    assert_eq!(input.name.as_deref(), Some("App Um"));

    let (kind, input) = validate_app_event_payload(&json!({
        "type": "app-stop",
        "appId": "app-1",
        "name": null
    }))
    .unwrap();
    assert_eq!(kind, UsageEventType::AppStop);
    assert_eq!(input.name, None);
    assert_eq!(
        validate_app_event_payload(&json!({ "type": "page-view", "appId": "x" }))
            .unwrap_err()
            .failure,
        ValidationFailure::NotAllowed
    );
    assert_eq!(
        validate_app_event_payload(&json!({ "type": "app-launch" }))
            .unwrap_err()
            .failure,
        ValidationFailure::MissingField
    );
    assert_eq!(
        validate_app_event_payload(&json!({ "type": "app-launch", "appId": "" }))
            .unwrap_err()
            .failure,
        ValidationFailure::Empty
    );
}

#[test]
fn validate_uninstall_confirmation_aceita_frase_case_insensitive() {
    assert!(validate_uninstall_confirmation(&json!("Kolnd Hub")).is_ok());
    assert!(validate_uninstall_confirmation(&json!("kolnd hub")).is_ok());
    assert!(validate_uninstall_confirmation(&json!("KOLND HUB")).is_ok());
    assert!(validate_uninstall_confirmation(&json!("  KoLnD hUb  ")).is_ok());

    let err = validate_uninstall_confirmation(&json!("segredo-123")).unwrap_err();
    assert_eq!(err.field, "confirmation");
    assert_eq!(err.failure, ValidationFailure::InvalidFormat);
    assert!(!err.message.contains("segredo-123"));
    assert_eq!(
        validate_uninstall_confirmation(&json!("Kolnd"))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_uninstall_confirmation(&json!("Outro App"))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_uninstall_confirmation(&json!(123))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_uninstall_confirmation(&json!(null))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn general_prefs_store_grava_atomico_recarrega_e_ignora_corrompido() {
    let dir = temp_dir("prefs-store");
    let path = dir.join("prefs.json");
    let store = GeneralPrefsStore::at(&path);
    assert_eq!(store.snapshot(), GeneralPrefs::default());

    let patch = validate_general_patch(&json!({
        "theme": "dark",
        "language": "pt-BR",
        "notifyOnCrash": false,
        "startWithWindows": true
    }))
    .unwrap();
    let saved = store.apply_patch(&patch).unwrap();
    assert!(!saved.notify_on_crash);
    assert!(saved.start_with_windows);
    assert!(path.exists());
    assert!(temp_files_in(&dir).is_empty());

    let updated = store
        .update_usage_log(&UsageLogPrefs {
            enabled: false,
            retention_days: 90,
        })
        .unwrap();
    assert_eq!(
        updated,
        UsageLogPrefs {
            enabled: false,
            retention_days: 90
        }
    );

    let reloaded = GeneralPrefsStore::at(&path);
    assert_eq!(reloaded.snapshot(), store.snapshot());
    assert!(!reloaded.snapshot().notify_on_crash);
    assert!(reloaded.snapshot().start_with_windows);
    assert_eq!(reloaded.snapshot().usage_log.retention_days, 90);
    let raw: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(raw["theme"], json!("dark"));
    assert_eq!(raw["usageLog"]["retentionDays"], json!(90));

    // Corrompido: cai nos defaults sem derrubar e preserva o arquivo até nova escrita.
    fs::write(&path, "{nao-e-json").unwrap();
    let corrupted = GeneralPrefsStore::at(&path);
    assert_eq!(corrupted.snapshot(), GeneralPrefs::default());

    // Store em memória não grava (erro amigável).
    let memory = GeneralPrefsStore::in_memory();
    assert!(memory.update_usage_log(&UsageLogPrefs::default()).is_err());
    assert!(memory.apply_patch(&patch).is_err());
}

#[test]
fn prefs_path_in_usa_pasta_esperada() {
    let base = Path::new("C:\\Users\\Exemplo\\AppData\\Roaming");
    assert_eq!(
        prefs_path_in(base),
        base.join("kolnd-hub").join("prefs.json")
    );
}

#[test]
fn usage_export_result_serializa_campos_opcionais() {
    assert_eq!(
        serde_json::to_value(UsageExportResult::canceled()).unwrap(),
        json!({ "success": false, "canceled": true })
    );
    assert_eq!(
        serde_json::to_value(UsageExportResult::failed("falhou")).unwrap(),
        json!({ "success": false, "error": "falhou" })
    );
    assert_eq!(
        serde_json::to_value(UsageExportResult::exported("C:\\x\\uso.json".to_owned())).unwrap(),
        json!({ "success": true, "path": "C:\\x\\uso.json" })
    );
    assert_eq!(
        serde_json::to_value(FlowStatus { locked: true }).unwrap(),
        json!({ "locked": true })
    );
    assert_eq!(
        serde_json::to_value(UninstallConfirmation { confirmed: true }).unwrap(),
        json!({ "confirmed": true })
    );
}
