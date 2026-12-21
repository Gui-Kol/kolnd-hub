//! Testes co-localizados da configuração persistente de apps.

use super::*;
use crate::ipc::validation::ValidationFailure;
use crate::ipc::{run_normal_command, IpcFlowState};
use crate::store::ConfigStore;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let unique = format!(
            "kolnd-hub-rust-app-config-{label}-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(unique);
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("criar diretório temporário");
        Self { path }
    }

    fn store(&self) -> ConfigStore {
        ConfigStore::at(self.path.join("config.json"))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn sample_app(id: &str) -> Value {
    json!({
        "id": id,
        "name": "App Um",
        "command": "C:\\Apps\\app.exe",
        "cwd": "C:\\Apps",
        "category": "dev"
    })
}

#[test]
fn snapshot_serializa_campos_e_nulos_como_electron() {
    let empty = snapshot_from_config(&Config::default());
    assert_eq!(
        serde_json::to_value(&empty).unwrap(),
        json!({ "apps": null, "startupImportance": null, "sections": [] })
    );

    let mut config = Config {
        apps: vec![crate::store_schema::normalize_app_config(&sample_app("a")).unwrap()],
        ..Config::default()
    };
    config
        .startup_importance
        .insert("a".to_owned(), ImportanceLevel::Critico);
    config.sections = vec![AppSection {
        id: "custom-jogos".to_owned(),
        name: "Jogos".to_owned(),
        icon: "gamepad".to_owned(),
    }];
    let snapshot = snapshot_from_config(&config);
    assert_eq!(snapshot.apps.as_ref().unwrap().len(), 1);
    assert_eq!(
        snapshot.startup_importance.as_ref().unwrap().get("a"),
        Some(&ImportanceLevel::Critico)
    );
    assert_eq!(snapshot.sections.len(), 1);
    assert_eq!(
        serde_json::to_value(&snapshot).unwrap()["sections"][0]["id"],
        json!("custom-jogos")
    );
}

#[test]
fn validate_apps_payload_exige_array_e_limita_tamanho() {
    assert!(validate_apps_payload(&json!([])).is_ok());
    assert!(validate_apps_payload(&json!([sample_app("a")])).is_ok());
    for value in [json!(null), json!({}), json!("x"), json!(1)] {
        assert_eq!(
            validate_apps_payload(&value).unwrap_err().failure,
            ValidationFailure::InvalidType
        );
    }
    let huge: Vec<Value> = (0..=MAX_APP_CONFIGS)
        .map(|index| sample_app(&format!("app-{index}")))
        .collect();
    assert_eq!(
        validate_apps_payload(&Value::Array(huge))
            .unwrap_err()
            .failure,
        ValidationFailure::TooLong
    );
}

#[test]
fn validate_sections_payload_exige_array_e_limita_20() {
    assert!(validate_sections_payload(&json!([])).is_ok());
    let sections: Vec<Value> = (0..MAX_APP_SECTIONS)
        .map(|index| {
            json!({
                "id": format!("custom-s{index}"),
                "name": format!("Tabela {index}"),
                "icon": "layers"
            })
        })
        .collect();
    assert!(validate_sections_payload(&Value::Array(sections.clone())).is_ok());
    let mut too_many = sections;
    too_many.push(json!({ "id": "custom-extra", "name": "Extra", "icon": "layers" }));
    assert_eq!(
        validate_sections_payload(&Value::Array(too_many))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_sections_payload(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn validate_startup_importance_aceita_niveis_e_rejeita_invalidos() {
    for level in IMPORTANCE_LEVELS {
        assert!(
            validate_startup_importance_payload(&json!({ "app-1": level })).is_ok(),
            "nível válido: {level}"
        );
    }
    assert!(validate_startup_importance_payload(&json!({})).is_ok());

    for value in [json!(null), json!([]), json!("critico")] {
        assert_eq!(
            validate_startup_importance_payload(&value)
                .unwrap_err()
                .failure,
            ValidationFailure::InvalidType
        );
    }
    let invalid = validate_startup_importance_payload(&json!({ "app": "urgente" })).unwrap_err();
    assert_eq!(invalid.failure, ValidationFailure::NotAllowed);
    assert!(!invalid.to_string().contains("urgente"));
    assert_eq!(
        validate_startup_importance_payload(&json!({ "app": 3 }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_startup_importance_payload(&json!({ "   ": "critico" }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidFormat
    );
    assert_eq!(
        validate_startup_importance_payload(
            &json!({ "a".repeat(APP_ID_MAX_LENGTH + 1): "critico" })
        )
        .unwrap_err()
        .failure,
        ValidationFailure::TooLong
    );
}

#[test]
fn validate_migrate_payload_e_objeto_estrito_com_chaves_opcionais() {
    let empty = validate_migrate_payload(&json!({})).unwrap();
    assert_eq!(empty.apps, None);
    assert_eq!(empty.startup_importance, None);

    let only_apps = validate_migrate_payload(&json!({ "apps": [sample_app("a")] })).unwrap();
    assert!(only_apps.apps.is_some());
    assert!(only_apps.startup_importance.is_none());

    let both = validate_migrate_payload(&json!({
        "apps": [sample_app("a")],
        "startupImportance": { "a": "opcional" }
    }))
    .unwrap();
    assert!(both.apps.is_some());
    assert!(both.startup_importance.is_some());

    assert_eq!(
        validate_migrate_payload(&json!({ "extra": true }))
            .unwrap_err()
            .failure,
        ValidationFailure::UnknownField
    );
    assert_eq!(
        validate_migrate_payload(&json!({ "apps": null }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_migrate_payload(&json!({ "startupImportance": [] }))
            .unwrap_err()
            .failure,
        ValidationFailure::InvalidType
    );
    assert_eq!(
        validate_migrate_payload(&json!(null)).unwrap_err().failure,
        ValidationFailure::InvalidType
    );
}

#[test]
fn handlers_gravam_normalizam_e_recusam_sem_persistir() {
    let temp = TempDir::new("handlers");
    let store = temp.store();

    // Inicialmente vazio → snapshot com nulos.
    let snapshot = handle_config_get(&store);
    assert!(snapshot.success);
    assert_eq!(
        serde_json::to_value(snapshot.data.unwrap()).unwrap(),
        json!({ "apps": null, "startupImportance": null, "sections": [] })
    );

    // Apps válidos + um inválido descartado pela normalização do schema.
    let response = handle_config_set_apps(
        &store,
        &json!([sample_app("a"), { "id": "", "command": "" }]),
    );
    assert!(response.success);
    assert!(response.data.unwrap().success);
    let saved = store.snapshot();
    assert_eq!(saved.apps.len(), 1);
    assert_eq!(saved.apps[0].id, "a");

    // Tipo errado rejeita e não mexe no que já foi salvo.
    let bad = handle_config_set_apps(&store, &json!("nao-e-array"));
    assert!(!bad.success);
    assert_eq!(bad.error.unwrap().code, IpcErrorCode::InvalidArgument);
    assert_eq!(store.snapshot().apps.len(), 1);

    // Sections normalizadas (id inválido descartado).
    let sections = handle_config_set_sections(
        &store,
        &json!([
            { "id": "custom-jogos", "name": "  Jogos  ", "icon": "gamepad" },
            { "id": "invalido", "name": "X", "icon": "layers" }
        ]),
    );
    assert!(sections.success);
    assert_eq!(store.snapshot().sections.len(), 1);
    assert_eq!(store.snapshot().sections[0].name, "Jogos");

    // Importância válida e inválida.
    let importance =
        handle_config_set_startup_importance(&store, &json!({ "a": "critico", "b": "inutil" }));
    assert!(importance.success);
    assert_eq!(store.snapshot().startup_importance.len(), 2);
    let bad_importance = handle_config_set_startup_importance(&store, &json!({ "c": "urgente" }));
    assert!(!bad_importance.success);
    assert_eq!(store.snapshot().startup_importance.len(), 2);
}

#[test]
fn handlers_migram_tudo_em_uma_escrita_e_sem_chaves_nao_altera() {
    let temp = TempDir::new("migrate");
    let store = temp.store();

    let empty = handle_config_migrate(&store, &json!({}));
    assert!(empty.success);
    assert_eq!(store.snapshot(), Config::default());

    let response = handle_config_migrate(
        &store,
        &json!({
            "apps": [sample_app("migrado")],
            "startupImportance": { "migrado": "recomendado" }
        }),
    );
    assert!(response.success);
    let snapshot = store.snapshot();
    assert_eq!(snapshot.apps.len(), 1);
    assert_eq!(snapshot.apps[0].id, "migrado");
    assert_eq!(
        snapshot.startup_importance.get("migrado"),
        Some(&ImportanceLevel::Recomendado)
    );

    // Payload com uma chave inválida rejeita tudo sem alterar o arquivo.
    let before = store.snapshot();
    let rejected = handle_config_migrate(
        &store,
        &json!({
            "apps": [sample_app("outro")],
            "startupImportance": { "x": "invalido" }
        }),
    );
    assert!(!rejected.success);
    assert_eq!(store.snapshot(), before);
}

#[test]
fn comandos_respeitam_travamento_de_fluxo() {
    let temp = TempDir::new("flow");
    let store = temp.store();
    let flow = IpcFlowState::new();
    {
        let _guard = flow.try_begin_destructive().unwrap();
        let response: IpcResponse<ConfigSnapshot> =
            run_normal_command(&flow, || handle_config_get(&store));
        assert!(!response.success);
        assert_eq!(response.error.unwrap().code, IpcErrorCode::Locked);
    }
    let response: IpcResponse<ConfigSnapshot> =
        run_normal_command(&flow, || handle_config_get(&store));
    assert!(response.success);
}
