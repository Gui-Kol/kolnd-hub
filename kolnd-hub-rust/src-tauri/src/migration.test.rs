//! Testes co-localizados da migração: mapeamento das chaves antigas do
//! Electron, preservação de valores válidos, corrupção tolerada e idempotência.
//! Usam diretórios temporários próprios (nunca `%APPDATA%` real).

use super::*;
use crate::store::{write_config_atomic, ConfigKey};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-migration-{name}-{}-{}",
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

/// Fixture com todas as chaves mapeadas + chaves exclusivas do Electron.
fn legacy_fixture() -> Value {
    json!({
        "apps": [
            {
                "id": "obs",
                "name": "OBS Studio",
                "description": "Gravação e transmissão",
                "icon": "🎥",
                "color": "#123456",
                "gradient": "from-red-500 to-blue-500",
                "command": "C:\\Program Files\\obs\\obs64.exe",
                "cwd": "C:\\Program Files\\obs",
                "category": "streaming",
                "tags": ["video", "stream"],
                "url": "https://obsproject.com",
                "useShell": true,
                "autoRestart": true,
                "persistLogs": true
            }
        ],
        "sections": [
            { "id": "custom-tools", "name": "Ferramentas", "icon": "wrench" }
        ],
        "startupImportance": { "obs": "critico" },
        "games": [
            {
                "id": "game-1",
                "name": "Jogo Teste",
                "exePath": "C:\\Games\\game.exe",
                "iconPath": "C:\\icons\\game.png",
                "origin": "steam",
                "steamAppId": 123,
                "addedAt": "2026-01-02T03:04:05.000Z",
                "favorite": true,
                "collections": ["RPG"],
                "playtimeSeconds": 3600,
                "playtimeDays": { "2026-01-01": 1800 },
                "lastPlayedAt": "2026-01-02T03:04:05.000Z",
                "coverPath": "C:\\covers\\game.jpg"
            }
        ],
        "launchKloudOnStart": true,
        "hud": {
            "shortcut": "Control+Shift+K",
            "visible": true,
            "width": 420,
            "scale": "grande",
            "backgroundOpacity": 75,
            "items": { "fps": false, "cpu.temp": false, "ram.percent": true }
        },
        "atalhos": {
            "bigPicture": "Control+Shift+B",
            "modoFoco": "Control+Alt+F"
        },
        "modoFoco": { "ativo": true, "sairNoFimDoJogo": false },
        "chatPrefs": {
            "lastPath": "/sala/abc",
            "adBlock": false,
            "whatsapp": { "enabled": true, "sound": false, "muted": true }
        },
        "bigPicture": {
            "monitorId": "-12345",
            "hudButton": 12,
            "sounds": false
        },
        "gameSuspension": { "enabled": true, "notifyOnEnter": true },
        "saudeHistory": [
            {
                "at": "2099-01-01T12:00:00.000Z",
                "cpuTempC": 55.5,
                "gpuTempC": 66.0,
                "ramUsedPercent": 42.0,
                "discos": [
                    {
                        "id": "0",
                        "saude": "ok",
                        "desgaste": 5.0,
                        "temperaturaC": 35.0,
                        "volumes": [{ "letra": "C:", "livrePercent": 50.0 }]
                    }
                ]
            }
        ],
        "saudeAlertas": {
            "habilitado": true,
            "estados": {
                "cpu-temp-alta": { "ativo": true, "ultimoEnvio": "2099-01-01" }
            }
        },
        "notifyOnCrash": true,
        "benchmarkHistory": [],
        "gameCollections": ["RPG"],
        "remoteAccess": {
            "mode": true,
            "lastPublicIp": "203.0.113.10",
            "lastPublicIpCheckedAt": "2026-01-01T00:00:00.000Z"
        },
        "telemetry": {
            "enabled": false,
            "endpoint": "",
            "apiKey": "nao-registrar-em-log",
            "installationId": ""
        },
        "__internal__": { "migrations": { "version": "1.16.0" } }
    })
}

#[test]
fn migra_chaves_antigas_para_o_formato_novo_sem_perda() {
    let dir = temp_dir("map");
    let path = dir.join("config.json");
    fs::write(&path, serde_json::to_vec(&legacy_fixture()).unwrap()).unwrap();

    let outcome = migrate_at(&path);
    let MigrationOutcome::Migrated {
        mapped_keys,
        legacy_keys,
    } = outcome
    else {
        panic!("esperado Migrated, veio {outcome:?}");
    };

    let expected_mapped: Vec<&str> = ConfigKey::ALL.iter().map(|key| key.as_str()).collect();
    assert_eq!(mapped_keys, expected_mapped);
    assert_eq!(
        legacy_keys,
        vec![
            "__internal__",
            "benchmarkHistory",
            "gameCollections",
            "launchKloudOnStart",
            "modoFoco",
            "notifyOnCrash",
            "remoteAccess",
            "telemetry"
        ]
    );

    let written: Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).expect("JSON novo válido");
    let obj = written.as_object().unwrap();
    let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    keys.sort_unstable();
    let mut expected_keys: Vec<&str> = ConfigKey::ALL.iter().map(|key| key.as_str()).collect();
    expected_keys.sort_unstable();
    assert_eq!(keys, expected_keys);
    // Chaves exclusivas do Electron não vazam para o arquivo novo, nem segredo.
    assert!(!obj.contains_key("telemetry"));
    assert!(!obj.contains_key("__internal__"));
    assert!(!fs::read_to_string(&path)
        .unwrap()
        .contains("nao-registrar-em-log"));

    // Todos os campos mapeados preservam os valores válidos do arquivo antigo.
    assert_eq!(written["apps"][0]["id"], json!("obs"));
    assert_eq!(written["apps"][0]["name"], json!("OBS Studio"));
    assert_eq!(
        written["apps"][0]["command"],
        json!("C:\\Program Files\\obs\\obs64.exe")
    );
    assert_eq!(written["apps"][0]["category"], json!("streaming"));
    assert_eq!(written["apps"][0]["tags"], json!(["video", "stream"]));
    assert_eq!(written["apps"][0]["url"], json!("https://obsproject.com"));
    assert_eq!(written["apps"][0]["useShell"], json!(true));
    assert_eq!(written["apps"][0]["autoRestart"], json!(true));
    assert_eq!(written["apps"][0]["persistLogs"], json!(true));
    assert_eq!(written["sections"][0]["id"], json!("custom-tools"));
    assert_eq!(written["sections"][0]["icon"], json!("wrench"));
    assert_eq!(written["startupImportance"]["obs"], json!("critico"));
    assert_eq!(written["games"][0]["id"], json!("game-1"));
    assert_eq!(written["games"][0]["exePath"], json!("C:\\Games\\game.exe"));
    assert_eq!(written["games"][0]["steamAppId"], json!(123));
    assert_eq!(written["games"][0]["favorite"], json!(true));
    assert_eq!(written["games"][0]["collections"], json!(["RPG"]));
    assert_eq!(written["games"][0]["playtimeSeconds"], json!(3600));
    assert_eq!(
        written["games"][0]["playtimeDays"]["2026-01-01"],
        json!(1800)
    );
    assert_eq!(
        written["games"][0]["coverPath"],
        json!("C:\\covers\\game.jpg")
    );
    // Chaves legadas de Kloud Games/modo foco são descartadas com segurança.
    assert!(!obj.contains_key("launchKloudOnStart"));
    assert!(!obj.contains_key("modoFoco"));
    assert!(written["atalhos"].get("modoFoco").is_none());
    assert_eq!(written["hud"]["shortcut"], json!("Control+Shift+K"));
    assert_eq!(written["hud"]["visible"], json!(true));
    assert_eq!(written["hud"]["width"], json!(420));
    assert_eq!(written["hud"]["scale"], json!("grande"));
    assert_eq!(written["hud"]["backgroundOpacity"], json!(75));
    assert_eq!(written["hud"]["items"]["fps"], json!(false));
    assert_eq!(written["hud"]["items"]["cpu.temp"], json!(false));
    assert_eq!(written["hud"]["items"]["ram.percent"], json!(true));
    assert_eq!(written["atalhos"]["bigPicture"], json!("Control+Shift+B"));
    assert_eq!(written["chatPrefs"]["lastPath"], json!("/sala/abc"));
    assert_eq!(written["chatPrefs"]["adBlock"], json!(false));
    assert_eq!(written["chatPrefs"]["whatsapp"]["enabled"], json!(true));
    assert_eq!(written["chatPrefs"]["whatsapp"]["sound"], json!(false));
    assert_eq!(written["chatPrefs"]["whatsapp"]["muted"], json!(true));
    assert_eq!(written["bigPicture"]["monitorId"], json!("-12345"));
    assert_eq!(written["bigPicture"]["hudButton"], json!(12));
    assert_eq!(written["bigPicture"]["sounds"], json!(false));
    assert_eq!(written["gameSuspension"]["enabled"], json!(true));
    assert_eq!(written["gameSuspension"]["notifyOnEnter"], json!(true));
    assert_eq!(
        written["saudeHistory"][0]["at"],
        json!("2099-01-01T12:00:00.000Z")
    );
    assert_eq!(written["saudeHistory"][0]["cpuTempC"], json!(55.5));
    assert_eq!(
        written["saudeHistory"][0]["discos"][0]["volumes"][0]["letra"],
        json!("C:")
    );
    assert_eq!(written["saudeAlertas"]["habilitado"], json!(true));
    assert_eq!(
        written["saudeAlertas"]["estados"]["cpu-temp-alta"]["ultimoEnvio"],
        json!("2099-01-01")
    );
    assert!(temp_files_in(&dir).is_empty());
}

#[test]
fn migracao_e_idempotente_e_nao_regrava_formato_novo() {
    let dir = temp_dir("idempotent");
    let path = dir.join("config.json");
    fs::write(&path, serde_json::to_vec(&legacy_fixture()).unwrap()).unwrap();

    assert!(matches!(
        migrate_at(&path),
        MigrationOutcome::Migrated { .. }
    ));
    let first = fs::read_to_string(&path).unwrap();

    assert_eq!(migrate_at(&path), MigrationOutcome::AlreadyMigrated);
    let second = fs::read_to_string(&path).unwrap();
    assert_eq!(first, second);
    assert!(temp_files_in(&dir).is_empty());
}

#[test]
fn arquivo_ja_no_formato_novo_nao_e_reescrito() {
    let dir = temp_dir("new-format");
    let path = dir.join("config.json");
    write_config_atomic(&path, &Config::default()).unwrap();
    let before = fs::read_to_string(&path).unwrap();

    assert_eq!(migrate_at(&path), MigrationOutcome::AlreadyMigrated);
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

#[test]
fn arquivo_ausente_nao_cria_nada() {
    let dir = temp_dir("missing");
    let path = dir.join("config.json");

    assert_eq!(migrate_at(&path), MigrationOutcome::NoLegacyConfig);
    assert!(!path.exists());
}

#[test]
fn json_corrompido_e_ignorado_sem_sobrescrever_o_arquivo() {
    let dir = temp_dir("corrupt");
    let path = dir.join("config.json");
    let broken = "{\"apps\": [ {\"id\": \"x\" ";
    fs::write(&path, broken).unwrap();

    let outcome = migrate_at(&path);
    assert!(matches!(outcome, MigrationOutcome::Corrupted(_)));
    assert_eq!(fs::read_to_string(&path).unwrap(), broken);
    assert!(temp_files_in(&dir).is_empty());
}

#[test]
fn json_que_nao_e_objeto_e_tratado_como_corrompido() {
    let dir = temp_dir("non-object");
    let path = dir.join("config.json");
    fs::write(&path, "[1, 2, 3]").unwrap();

    assert!(matches!(migrate_at(&path), MigrationOutcome::Corrupted(_)));
    assert_eq!(fs::read_to_string(&path).unwrap(), "[1, 2, 3]");
}

#[test]
fn objeto_parcial_com_apenas_chaves_conhecidas_recebe_formato_completo() {
    let dir = temp_dir("partial");
    let path = dir.join("config.json");
    fs::write(
        &path,
        serde_json::to_vec(&json!({
            "hud": { "shortcut": "Control+Alt+H" }
        }))
        .unwrap(),
    )
    .unwrap();

    let outcome = migrate_at(&path);
    let MigrationOutcome::Migrated { legacy_keys, .. } = outcome else {
        panic!("esperado Migrated, veio {outcome:?}");
    };
    assert!(legacy_keys.is_empty());

    let written: Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).expect("JSON novo válido");
    assert_eq!(written.as_object().unwrap().len(), ConfigKey::ALL.len());
    assert_eq!(written["hud"]["shortcut"], json!("Control+Alt+H"));
    assert_eq!(written["atalhos"]["bigPicture"], Value::Null);
}

#[test]
fn config_legado_do_rust_com_kloud_e_modo_foco_migra_sem_quebrar() {
    let dir = temp_dir("legacy-rust");
    let path = dir.join("config.json");
    let mut legacy = serde_json::to_value(Config::default()).unwrap();
    legacy["launchKloudOnStart"] = json!(true);
    legacy["modoFoco"] = json!({ "ativo": true, "sairNoFimDoJogo": false });
    legacy["atalhos"]["modoFoco"] = json!("Control+Alt+F");
    legacy["hud"]["shortcut"] = json!("Control+Alt+H");
    fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    let outcome = migrate_at(&path);
    let MigrationOutcome::Migrated { legacy_keys, .. } = outcome else {
        panic!("esperado Migrated, veio {outcome:?}");
    };
    assert_eq!(legacy_keys, vec!["launchKloudOnStart", "modoFoco"]);

    let written: Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).expect("JSON novo válido");
    assert_eq!(written.as_object().unwrap().len(), ConfigKey::ALL.len());
    assert_eq!(written["hud"]["shortcut"], json!("Control+Alt+H"));
    assert!(!written
        .as_object()
        .unwrap()
        .contains_key("launchKloudOnStart"));
    assert!(!written.as_object().unwrap().contains_key("modoFoco"));
    assert_eq!(migrate_at(&path), MigrationOutcome::AlreadyMigrated);
}

#[test]
fn mapeamento_puro_preserva_validos_e_cai_no_default_por_lixo() {
    let mapped = map_legacy_value(&json!({
        "apps": "lixo",
        "hud": 42,
        "launchKloudOnStart": "sim",
        "modoFoco": { "ativo": true },
        "chatPrefs": { "lastPath": "https://golive.nemtudo.me/sala/xyz?token=segredo" },
        "chave-antiga": { "valor": 1 }
    }));

    assert!(mapped.config.apps.is_empty());
    assert_eq!(mapped.config.hud, crate::store_schema::HudConfig::default());
    // Query string é descartada pelo normalizador do Chat (sem perda de path).
    assert_eq!(mapped.config.chat_prefs.last_path, "/sala/xyz");
    assert_eq!(
        mapped.legacy_keys,
        vec!["chave-antiga", "launchKloudOnStart", "modoFoco"]
    );
}

#[test]
fn chaves_nao_mapeadas_sao_listadas_ordenadas() {
    let value = json!({
        "zeta": 1,
        "apps": [],
        "__internal__": {},
        "alpha": true
    });
    assert_eq!(unmapped_keys(&value), vec!["__internal__", "alpha", "zeta"]);
    assert!(!is_new_format(&value));
    assert!(!is_new_format(&json!([])));
    assert!(unmapped_keys(&json!("texto")).is_empty());
}
