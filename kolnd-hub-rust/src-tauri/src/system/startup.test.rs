use super::*;
use crate::system::base64_encode;
use serde_json::json;

#[test]
fn parse_startup_id_aceita_formatos_validos() {
    assert_eq!(
        parse_startup_id("run:usuario:OneDrive"),
        Some(StartupId {
            origin: "run".to_owned(),
            scope: "usuario".to_owned(),
            name: "OneDrive".to_owned(),
        })
    );
    let with_colon = parse_startup_id("startup-folder:usuario:Meu App.lnk").unwrap();
    assert_eq!(with_colon.name, "Meu App.lnk");
    let with_extra_colon = parse_startup_id("run32:sistema:C:\\App").unwrap();
    assert_eq!(with_extra_colon.name, "C:\\App");
}

#[test]
fn parse_startup_id_rejeita_lixo() {
    assert_eq!(parse_startup_id(""), None);
    assert_eq!(parse_startup_id("uwp:usuario:App"), None);
    assert_eq!(parse_startup_id("run:admin:App"), None);
    assert_eq!(parse_startup_id("run:usuario:"), None);
    assert_eq!(parse_startup_id("run:usuario:   "), None);
    assert_eq!(parse_startup_id("run:usuario:a\nb"), None);
    assert_eq!(
        parse_startup_id(&format!("run:usuario:{}", "a".repeat(300))),
        None
    );
}

#[test]
fn approved_status_le_par_impar_e_default() {
    assert_eq!(parse_approved_status(None), "enabled");
    assert_eq!(parse_approved_status(Some("###")), "enabled");
    assert_eq!(parse_approved_status(Some(&base64_encode(&[2]))), "enabled");
    assert_eq!(parse_approved_status(Some(&base64_encode(&[6]))), "enabled");
    assert_eq!(
        parse_approved_status(Some(&base64_encode(&[3]))),
        "disabled"
    );
    assert_eq!(
        parse_approved_status(Some(&base64_encode(&[7]))),
        "disabled"
    );
    assert_eq!(parse_approved_status(Some(&base64_encode(&[]))), "enabled");
}

#[test]
fn approved_bytes_tem_12_bytes_e_marca_correto() {
    let enabled = build_approved_bytes(true);
    let disabled = build_approved_bytes(false);
    assert_eq!(enabled.len(), STARTUP_APPROVED_BYTES);
    assert_eq!(enabled[0], 0x02);
    assert_eq!(disabled[0], 0x03);
    assert_eq!(
        parse_approved_status(Some(&base64_encode(&enabled))),
        "enabled"
    );
    assert_eq!(
        parse_approved_status(Some(&base64_encode(&disabled))),
        "disabled"
    );
}

#[test]
fn classificacao_de_importancia_usa_keywords() {
    assert_eq!(
        classify_importance("Windows Defender", ""),
        ImportanceLevel::Critico
    );
    assert_eq!(
        classify_importance("Realtek Audio", ""),
        ImportanceLevel::Critico
    );
    assert_eq!(
        classify_importance("Adobe Updater", ""),
        ImportanceLevel::Inutil
    );
    assert_eq!(classify_importance("Steam", ""), ImportanceLevel::Opcional);
    assert_eq!(
        classify_importance("App Desconhecido", ""),
        ImportanceLevel::Recomendado
    );
}

#[test]
fn build_startup_items_normaliza_aprovados_e_sobreposicoes() {
    let raw = json!({
        "items": [
            { "name": "OneDrive", "command": "C:\\OneDrive.exe", "origin": "run", "scope": "usuario", "approvedName": "OneDrive" },
            { "name": "Steam", "command": "C:\\Steam.exe", "origin": "run", "scope": "usuario", "approvedName": "Steam" },
            { "name": "Driver32", "command": "C:\\drv.exe", "origin": "run32", "scope": "sistema", "approvedName": "Driver32" },
            { "name": "Atalho.lnk", "command": "C:\\Atalho.lnk", "origin": "startup-folder", "scope": "usuario", "approvedName": "Atalho.lnk" },
            { "name": "Desktop.ini", "command": "x", "origin": "startup-folder", "scope": "usuario" },
            { "name": "", "command": "x", "origin": "run", "scope": "usuario" },
            { "name": "OrigemRuim", "command": "x", "origin": "uwp", "scope": "usuario" },
            { "name": "OneDrive", "command": "duplicado", "origin": "run", "scope": "usuario" }
        ],
        "approved": [
            { "origin": "run", "scope": "usuario", "name": "OneDrive", "value": base64_encode(&[3]) },
            { "origin": "startup-folder", "scope": "usuario", "name": "Atalho.lnk", "value": base64_encode(&[2]) }
        ]
    });
    let mut overrides = BTreeMap::new();
    overrides.insert("run:usuario:Steam".to_owned(), ImportanceLevel::Critico);
    let items = build_startup_items(&raw, &overrides);
    assert_eq!(items.len(), 4);

    let atalho = items.iter().find(|item| item.name == "Atalho.lnk").unwrap();
    assert_eq!(atalho.location, "pasta-inicializacao");
    assert_eq!(atalho.origin, "startup-folder");
    assert_eq!(atalho.arch, None);
    assert!(atalho.editable);
    assert_eq!(atalho.status, "enabled");

    let driver = items.iter().find(|item| item.name == "Driver32").unwrap();
    assert_eq!(driver.location, "registro");
    assert_eq!(driver.arch.as_deref(), Some("32"));
    assert!(!driver.editable);
    assert_eq!(driver.importance, ImportanceLevel::Recomendado);

    let onedrive = items.iter().find(|item| item.name == "OneDrive").unwrap();
    assert_eq!(onedrive.status, "disabled");
    assert_eq!(onedrive.importance, ImportanceLevel::Opcional);
    assert_eq!(onedrive.importance_source, "auto");
    assert_eq!(onedrive.command, "C:\\OneDrive.exe");

    let steam = items.iter().find(|item| item.name == "Steam").unwrap();
    assert_eq!(steam.status, "enabled");
    assert_eq!(steam.importance, ImportanceLevel::Critico);
    assert_eq!(steam.importance_source, "manual");
}

#[test]
fn build_startup_items_tolera_json_sem_chaves_ou_formato_errado() {
    let empty = build_startup_items(&json!({}), &BTreeMap::new());
    assert!(empty.is_empty());
    let object = json!({
        "items": { "name": "Unico", "command": "x", "origin": "run", "scope": "usuario" }
    });
    assert_eq!(build_startup_items(&object, &BTreeMap::new()).len(), 1);
    let lixo = build_startup_items(&json!("lixo"), &BTreeMap::new());
    assert!(lixo.is_empty());
}

#[test]
fn validate_startup_toggle_exige_objeto_estrito() {
    assert!(validate_startup_toggle(&json!({ "id": "run:usuario:App", "enabled": true })).is_ok());
    assert!(validate_startup_toggle(&json!({ "id": "run:usuario:App" })).is_err());
    assert!(
        validate_startup_toggle(&json!({ "id": "run:usuario:App", "enabled": "true" })).is_err()
    );
    assert!(validate_startup_toggle(
        &json!({ "id": "run:usuario:App", "enabled": true, "extra": 1 })
    )
    .is_err());
    assert!(validate_startup_toggle(&json!({ "id": "run:sistema:App", "enabled": true })).is_err());
    assert!(validate_startup_toggle(&json!({ "id": "uwp:x", "enabled": true })).is_err());
    assert!(validate_startup_toggle(&json!({ "id": "x".repeat(300), "enabled": true })).is_err());
}

#[test]
fn toggle_script_escapa_nome_e_so_aceita_usuario() {
    let parsed = parse_startup_id("run:usuario:It's App").unwrap();
    let script = build_toggle_script(&parsed, false).unwrap();
    assert!(script.contains("It''s App"));
    assert!(script.contains("([byte[]](3,0,0,0,0,0,0,0,0,0,0,0))"));
    assert!(script.contains("StartupApproved\\Run"));
    assert!(build_toggle_script(&parse_startup_id("run:sistema:App").unwrap(), true).is_none());

    let folder = parse_startup_id("startup-folder:usuario:App.lnk").unwrap();
    let script = build_toggle_script(&folder, true).unwrap();
    assert!(script.contains("StartupApproved\\StartupFolder"));
    assert!(script.contains("([byte[]](2,0,0,0,0,0,0,0,0,0,0,0))"));
}

#[test]
fn set_startup_importance_persiste_no_store() {
    let store = ConfigStore::in_memory();
    assert!(set_startup_importance(&store, "run:usuario:Steam", ImportanceLevel::Critico).is_err());
    let path = std::env::temp_dir().join(format!(
        "kolnd-startup-test-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    set_startup_importance(&store, "run:usuario:Steam", ImportanceLevel::Inutil).unwrap();
    let snapshot = store.snapshot();
    assert_eq!(
        snapshot.startup_importance.get("run:usuario:Steam"),
        Some(&ImportanceLevel::Inutil)
    );
    let _ = std::fs::remove_file(path);
}
