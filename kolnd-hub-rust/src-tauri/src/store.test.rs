//! Testes co-localizados da store: schema, normalizadores, defaults, leitura
//! tolerante/corrompida, validação antes de gravar e escrita atômica.
//! Usam diretórios temporários próprios (nunca `%APPDATA%` real).

use super::*;
use crate::store_schema::*;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-store-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn temp_files_in(dir: &std::path::Path) -> Vec<String> {
    fs::read_dir(dir)
        .expect("ler diretório temporário")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".tmp-"))
        .collect()
}

#[test]
fn defaults_seguros_para_config_vazia() {
    let config = Config::default();
    assert!(config.apps.is_empty());
    assert!(config.sections.is_empty());
    assert!(config.startup_importance.is_empty());
    assert!(config.games.is_empty());

    assert_eq!(config.hud.shortcut.as_deref(), Some("Shift+Insert"));
    assert!(!config.hud.visible);
    assert_eq!(config.hud.width, 300);
    assert_eq!(config.hud.scale, HudScale::Normal);
    assert_eq!(config.hud.background_opacity, 60);
    assert_eq!(config.hud.items, HudItems::default());

    assert_eq!(config.atalhos, ShortcutPrefs { big_picture: None });
    assert_eq!(
        config.chat_prefs,
        ChatPrefs {
            last_path: String::new(),
            ad_block: true,
            whatsapp: WhatsAppPrefs {
                enabled: false,
                sound: true,
                muted: false
            }
        }
    );
    assert_eq!(
        config.big_picture,
        BigPicturePrefs {
            monitor_id: None,
            hud_button: Some(11),
            sounds: true
        }
    );
    assert_eq!(config.game_suspension, GameSuspensionPrefs::default());
    assert!(!config.game_suspension.enabled);
    assert!(!config.game_suspension.notify_on_enter);
    assert!(config.saude_history.is_empty());
    assert!(!config.saude_alertas.habilitado);
    assert!(config.saude_alertas.estados.is_empty());

    // A serialização contém todas as chaves esperadas em camelCase.
    let value = serde_json::to_value(&config).unwrap();
    let obj = value.as_object().unwrap();
    for key in [
        "apps",
        "sections",
        "startupImportance",
        "games",
        "hud",
        "atalhos",
        "chatPrefs",
        "bigPicture",
        "gameSuspension",
        "saudeHistory",
        "saudeAlertas",
    ] {
        assert!(obj.contains_key(key), "chave ausente: {key}");
    }
    assert_eq!(obj.len(), ConfigKey::ALL.len());
    assert!(!obj.contains_key("launchKloudOnStart"));
    assert!(!obj.contains_key("modoFoco"));
    assert_eq!(obj["hud"]["backgroundOpacity"], json!(60));
    assert_eq!(obj["hud"]["items"]["cpu.model"], json!(true));
    assert_eq!(obj["hud"]["items"]["ram.percent"], json!(false));
    assert_eq!(obj["chatPrefs"]["adBlock"], json!(true));
    assert_eq!(obj["bigPicture"]["hudButton"], json!(11));
}

#[test]
fn config_key_cobre_todas_as_chaves_do_schema() {
    for key in ConfigKey::ALL {
        assert_eq!(ConfigKey::parse(key.as_str()), Some(key));
        let serialized = serde_json::to_string(&key).unwrap();
        assert_eq!(serialized, format!("\"{}\"", key.as_str()));
        let parsed: ConfigKey = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed, key);
    }
    assert_eq!(ConfigKey::parse("desconhecida"), None);
}

#[test]
fn caminho_padrao_usa_appdata_kolnd_hub_config_json() {
    let appdata = Path::new(r"C:\Users\exemplo\AppData\Roaming");
    assert_eq!(
        config_path_in(appdata),
        PathBuf::from(r"C:\Users\exemplo\AppData\Roaming")
            .join("kolnd-hub")
            .join("config.json")
    );
}

#[test]
fn arquivo_ausente_cai_em_defaults() {
    let dir = temp_dir("ausente");
    let path = dir.join("kolnd-hub").join("config.json");
    assert_eq!(load_config(&path), Config::default());
    let store = ConfigStore::at(&path);
    assert_eq!(store.snapshot(), Config::default());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn arquivo_corrompido_loga_e_cai_em_defaults() {
    let dir = temp_dir("corrompido");
    let path = dir.join("config.json");

    fs::write(&path, "{ isto não é json válido").unwrap();
    assert_eq!(load_config(&path), Config::default());

    // JSON válido mas com raiz errada também cai em defaults.
    fs::write(&path, "[]").unwrap();
    assert_eq!(load_config(&path), Config::default());
    fs::write(&path, "null").unwrap();
    assert_eq!(load_config(&path), Config::default());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn leitura_tolerante_a_lixo_por_chave() {
    let raw = json!({
        "apps": [
            "nao-e-objeto",
            {
                "id": "app-1",
                "command": "cmd.exe",
                "category": "categoria-invalida",
                "name": "   ",
                "tags": ["a", 42, "b"],
                "useShell": true
            },
            { "id": "app-1", "command": "duplicado" },
            { "id": "app-2", "command": "x", "category": "custom-tools" }
        ],
        "sections": [
            { "id": "custom-1", "name": "Ferramentas", "icon": "icone-desconhecido" },
            { "id": "invalido", "name": "x" },
            { "id": "custom-2", "name": "" }
        ],
        "startupImportance": {
            "app-1": "critico",
            "app-2": "lixo",
            "app-3": 3
        },
        "games": [
            {
                "id": "g1",
                "name": "Jogo",
                "exePath": "C:\\jogo.exe",
                "origin": "steam",
                "steamAppId": 10,
                "collections": ["RPG", "rpg", "  "],
                "iconSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "iconExt": ".PNG",
                "playtimeSeconds": 12.9
            },
            { "id": "g1", "name": "duplicado", "exePath": "C:\\outro.exe" },
            { "id": "g2", "name": "sem exe" }
        ],
        "launchKloudOnStart": "true",
        "hud": {
            "shortcut": "ctrl+alt+k",
            "visible": "sim",
            "width": 9999,
            "scale": "gigante",
            "backgroundOpacity": -10,
            "items": { "fps": false, "cpu.model": "nao-bool", "desconhecido": true }
        },
        "atalhos": { "bigPicture": "ctrl+alt+k", "modoFoco": 123 },
        "modoFoco": { "ativo": "sim", "sairNoFimDoJogo": false },
        "chatPrefs": {
            "lastPath": "https://golive.nemtudo.me/groups/room-1?token=segredo#hash",
            "adBlock": "nao-e-bool",
            "whatsapp": { "enabled": true, "sound": "x", "muted": "sim" }
        },
        "bigPicture": { "monitorId": "abc", "hudButton": 99, "sounds": "x" },
        "gameSuspension": { "enabled": "true", "notifyOnEnter": true },
        "saudeHistory": "nao-e-lista",
        "saudeAlertas": { "habilitado": "sim", "estados": "lixo" },
        "chaveDesconhecida": { "x": 1 }
    });

    let config = Config::from_value(&raw);

    assert_eq!(config.apps.len(), 2);
    assert_eq!(config.apps[0].id, "app-1");
    assert_eq!(config.apps[0].name, "app-1");
    assert_eq!(config.apps[0].category, "dev");
    assert_eq!(config.apps[0].tags, vec!["a", "b"]);
    assert_eq!(config.apps[0].use_shell, Some(true));
    assert_eq!(config.apps[1].category, "custom-tools");

    assert_eq!(config.sections.len(), 1);
    assert_eq!(config.sections[0].icon, "layers");

    assert_eq!(
        config.startup_importance.get("app-1"),
        Some(&ImportanceLevel::Critico)
    );
    assert_eq!(config.startup_importance.len(), 1);

    assert_eq!(config.games.len(), 1);
    let game = &config.games[0];
    assert_eq!(game.id, "g1");
    assert_eq!(game.origin, GameOrigin::Steam);
    assert_eq!(game.collections, Some(vec!["RPG".to_owned()]));
    assert_eq!(game.icon_ext.as_deref(), Some(".png"));
    assert_eq!(game.icon_sha.as_ref().map(String::len), Some(64));
    assert_eq!(game.playtime_seconds, Some(12));

    assert_eq!(config.hud.shortcut.as_deref(), Some("Control+Alt+K"));
    assert!(!config.hud.visible);
    assert_eq!(config.hud.width, 560);
    assert_eq!(config.hud.scale, HudScale::Normal);
    assert_eq!(config.hud.background_opacity, 0);
    assert!(!config.hud.items.fps);
    // `cpu.model` veio com tipo inválido → mantém o default (true).
    assert!(config.hud.items.cpu_model);

    assert_eq!(config.atalhos.big_picture.as_deref(), Some("Control+Alt+K"));

    // Chaves legadas (Kloud Games/modo foco) são ignoradas na leitura e somem
    // da serialização sem quebrar o restante do config.
    let serialized = serde_json::to_value(&config).unwrap();
    assert!(serialized.get("launchKloudOnStart").is_none());
    assert!(serialized.get("modoFoco").is_none());
    assert!(serialized["atalhos"].get("modoFoco").is_none());

    assert_eq!(config.chat_prefs.last_path, "/groups/room-1");
    assert!(config.chat_prefs.ad_block);
    assert!(config.chat_prefs.whatsapp.enabled);
    assert!(config.chat_prefs.whatsapp.sound);
    assert!(!config.chat_prefs.whatsapp.muted);

    assert_eq!(config.big_picture.monitor_id, None);
    assert_eq!(config.big_picture.hud_button, Some(11));
    assert!(config.big_picture.sounds);

    assert!(!config.game_suspension.enabled);
    assert!(config.game_suspension.notify_on_enter);

    assert!(config.saude_history.is_empty());
    assert!(!config.saude_alertas.habilitado);
    assert!(config.saude_alertas.estados.is_empty());
}

#[test]
fn normaliza_accelerator_para_forma_canonica() {
    assert_eq!(
        normalize_accelerator("shift+insert").as_deref(),
        Some("Shift+Insert")
    );
    assert_eq!(
        normalize_accelerator("Ctrl+Alt+K").as_deref(),
        Some("Control+Alt+K")
    );
    assert_eq!(
        normalize_accelerator("meta+arrowup").as_deref(),
        Some("Super+Up")
    );
    assert_eq!(
        normalize_accelerator("Super+Shift+Ctrl+Alt+F12").as_deref(),
        Some("Control+Alt+Shift+Super+F12")
    );
    assert_eq!(
        normalize_accelerator("Alt+Space").as_deref(),
        Some("Alt+Space")
    );
    assert_eq!(normalize_accelerator("Alt+ ").as_deref(), None);
    assert_eq!(normalize_accelerator("K"), None);
    assert_eq!(normalize_accelerator("Ctrl+Ctrl+K"), None);
    assert_eq!(normalize_accelerator("Ctrl+Alt"), None);
    assert_eq!(normalize_accelerator("Ctrl+Alt+Shift+Super+Meta+K"), None);
    assert_eq!(normalize_accelerator("Ctrl+F25"), None);
    assert_eq!(normalize_accelerator("Ctrl+F01"), None);
    assert_eq!(normalize_accelerator(""), None);
    let too_long = format!("Ctrl+{}", "A".repeat(70));
    assert_eq!(normalize_accelerator(&too_long), None);
}

#[test]
fn hud_aceita_atalho_desativado_nulo_e_arredonda_tamanhos() {
    let disabled = normalize_hud_config(&json!({ "shortcut": null }));
    assert_eq!(disabled.shortcut, None);
    assert_eq!(disabled.width, 300);

    let invalid = normalize_hud_config(&json!({ "shortcut": "K" }));
    assert_eq!(invalid.shortcut.as_deref(), Some("Shift+Insert"));

    let empty = normalize_hud_config(&json!({}));
    assert_eq!(empty.shortcut.as_deref(), Some("Shift+Insert"));

    let sized = normalize_hud_config(&json!({
        "width": 305,
        "backgroundOpacity": 62,
        "scale": "grande"
    }));
    assert_eq!(sized.width, 310);
    assert_eq!(sized.background_opacity, 60);
    assert_eq!(sized.scale, HudScale::Grande);
}

#[test]
fn chat_last_path_so_aceita_https_no_host_exato_sem_fluxo_sensivel() {
    let norm = |value: &str| normalize_chat_last_path(Some(&Value::String(value.to_owned())));

    assert_eq!(
        norm("https://golive.nemtudo.me/groups/abc?token=1#x"),
        "/groups/abc"
    );
    assert_eq!(norm("/groups/abc"), "/groups/abc");
    assert_eq!(norm("groups/abc"), "/groups/abc");
    assert_eq!(
        norm("https://golive.nemtudo.me:443/groups/abc"),
        "/groups/abc"
    );
    assert_eq!(norm("http://golive.nemtudo.me/groups/abc"), "");
    assert_eq!(norm("https://evil.com/groups/abc"), "");
    assert_eq!(norm("https://golive.nemtudo.me.evil.com/groups/abc"), "");
    assert_eq!(norm("https://golive.nemtudo.me/"), "");
    assert_eq!(norm("https://golive.nemtudo.me/login/callback"), "");
    assert_eq!(norm("/oauth/authorize"), "");
    assert_eq!(norm("/invite/xyz"), "");
    assert_eq!(norm("javascript:alert(1)"), "");
    assert_eq!(norm(""), "");
    assert_eq!(norm("https://user:pass@golive.nemtudo.me/groups"), "");
    assert_eq!(norm(&format!("/{}", "a".repeat(400))), "");

    let prefs = normalize_chat_prefs(&json!({ "lastPath": "/groups/x", "adBlock": false }));
    assert!(!prefs.ad_block);
    let garbage = normalize_chat_prefs(&json!({ "lastPath": "/groups/x", "adBlock": "false" }));
    assert!(garbage.ad_block);
}

#[test]
fn normalize_games_dedup_por_id_steam_e_exe() {
    let sha = "0123456789abcdef".repeat(4);
    let raw = json!([
        {
            "id": "1",
            "name": "A",
            "exePath": "C:\\Games\\A.exe",
            "origin": "steam",
            "steamAppId": 100,
            "addedAt": "2026-01-01T00:00:00.000Z"
        },
        { "id": "2", "name": "B", "exePath": "c:\\games\\a.exe", "origin": "epic" },
        { "id": "3", "name": "C", "exePath": "C:\\Games\\C.exe", "origin": "steam", "steamAppId": 100 },
        {
            "id": "4",
            "name": "D",
            "exePath": "C:\\Games\\D.exe",
            "origin": "origem-invalida",
            "iconSha": sha,
            "iconExt": ".jpg",
            "iconOrigin": "manual",
            "playtimeDays": {
                "2026-01-02": 5,
                "2026-01-01": 2,
                "invalido": 9,
                "2026-01-03": 0
            }
        },
        { "id": "", "name": "sem id", "exePath": "x" }
    ]);

    let games = normalize_games(&raw);
    assert_eq!(games.len(), 2);
    assert_eq!(games[0].id, "1");
    assert_eq!(games[0].origin, GameOrigin::Steam);
    assert_eq!(games[0].added_at, "2026-01-01T00:00:00.000Z");
    assert_eq!(games[1].id, "4");
    assert_eq!(games[1].origin, GameOrigin::Custom);
    assert_eq!(games[1].icon_ext.as_deref(), Some(".jpg"));
    assert_eq!(games[1].icon_origin, Some(IconOrigin::Manual));

    let days = games[1].playtime_days.as_ref().unwrap();
    assert_eq!(days.len(), 2);
    assert_eq!(days.get("2026-01-02"), Some(&5));
    assert_eq!(days.get("2026-01-01"), Some(&2));

    // sha só vale junto com extensão válida.
    let sem_ext = normalize_game(&json!({
        "id": "x",
        "name": "x",
        "exePath": "x.exe",
        "iconSha": "a".repeat(64),
        "iconExt": ".bmp"
    }))
    .unwrap();
    assert_eq!(sem_ext.icon_sha, None);
    assert_eq!(sem_ext.icon_ext, None);
}

#[test]
fn playtime_days_mantem_os_60_dias_mais_recentes() {
    let mut map = serde_json::Map::new();
    for day in 1..=70 {
        map.insert(format!("2026-01-{day:02}"), json!(day));
    }
    let normalized = normalize_playtime_days(&Value::Object(map));
    assert_eq!(normalized.len(), 60);
    assert!(normalized.contains_key("2026-01-70"));
    assert!(!normalized.contains_key("2026-01-01"));
}

#[test]
fn sections_tem_cap_de_20_e_icone_invalido_vira_layers() {
    let items: Vec<Value> = (0..25)
        .map(
            |i| json!({ "id": format!("custom-s{i}"), "name": format!("Tabela {i}"), "icon": "x" }),
        )
        .collect();
    let sections = normalize_app_sections(&Value::Array(items));
    assert_eq!(sections.len(), 20);
    assert!(sections.iter().all(|section| section.icon == "layers"));
}

#[test]
fn saude_history_descarta_invalidos_poda_antigos_e_nao_guarda_dado_pessoal() {
    let now = parse_iso_timestamp_ms("2026-12-16T12:00:00.000Z").unwrap();
    let recent = "2026-12-16T11:00:00.000Z";
    let old = "2026-10-01T00:00:00.000Z";
    let raw = json!([
        {
            "at": recent,
            "cpuTempC": "70.5",
            "gpuTempC": 80,
            "ramUsedPercent": 150,
            "nomePc": "PC-DO-USUARIO",
            "ip": "10.0.0.1",
            "discos": [
                {
                    "id": 0,
                    "saude": "atencao",
                    "desgaste": "120",
                    "temperaturaC": 45,
                    "serial": "ABC",
                    "volumes": [
                        { "letra": "c", "livrePercent": "42.5", "rotulo": "Sistema" },
                        { "letra": "invalido" }
                    ]
                }
            ]
        },
        { "at": recent, "cpuTempC": 1 },
        { "at": old, "cpuTempC": 50 },
        { "at": "nao-e-data" },
        "lixo"
    ]);

    let history = normalize_saude_history(&raw, now);
    assert_eq!(history.len(), 1);
    let sample = &history[0];
    assert_eq!(sample.at, recent);
    assert_eq!(sample.cpu_temp_c, Some(70.5));
    assert_eq!(sample.gpu_temp_c, Some(80.0));
    assert_eq!(sample.ram_used_percent, Some(100.0));
    assert_eq!(sample.discos.len(), 1);

    let disco = &sample.discos[0];
    assert_eq!(disco.id, "0");
    assert_eq!(disco.saude, SaudeNivel::Atencao);
    assert_eq!(disco.desgaste, Some(100.0));
    assert_eq!(disco.temperatura_c, Some(45.0));
    assert_eq!(disco.volumes.len(), 1);
    assert_eq!(disco.volumes[0].letra, "C:");
    assert_eq!(disco.volumes[0].livre_percent, Some(42.5));

    let serialized = serde_json::to_string(&history).unwrap();
    assert!(!serialized.contains("PC-DO-USUARIO"));
    assert!(!serialized.contains("10.0.0.1"));
    assert!(!serialized.contains("ABC"));
    assert!(!serialized.contains("Sistema"));
}

#[test]
fn saude_alertas_aceita_so_tipos_conhecidos_e_datas_validas() {
    let prefs = normalize_saude_alertas(&json!({
        "habilitado": true,
        "estados": {
            "cpu-temp-alta": { "ativo": true, "ultimoEnvio": "2026-12-16" },
            "gpu-temp-alta": { "ativo": "sim", "ultimoEnvio": "data-invalida" },
            "tipo-desconhecido": { "ativo": true }
        }
    }));
    assert!(prefs.habilitado);
    assert_eq!(prefs.estados.len(), 2);
    assert_eq!(
        prefs.estados.get("cpu-temp-alta"),
        Some(&SaudeAlertaEstado {
            ativo: true,
            ultimo_envio: Some("2026-12-16".to_owned())
        })
    );
    assert_eq!(
        prefs.estados.get("gpu-temp-alta"),
        Some(&SaudeAlertaEstado {
            ativo: false,
            ultimo_envio: None
        })
    );
    assert!(!prefs.estados.contains_key("tipo-desconhecido"));

    assert_eq!(
        normalize_saude_alertas(&json!("lixo")),
        SaudeAlertasPrefs::default()
    );
}

#[test]
fn escrita_atomica_cria_pasta_grava_json_valido_e_nao_deixa_temporario() {
    let dir = temp_dir("escrita");
    let path = dir.join("kolnd-hub").join("config.json");
    let store = ConfigStore::at(&path);

    let updated = store
        .set_patch(&json!({
            "hud": { "shortcut": "Control+Alt+H" },
            "games": [
                {
                    "id": "g1",
                    "name": "Jogo",
                    "exePath": "C:\\jogo.exe",
                    "origin": "custom",
                    "addedAt": "2026-12-16T00:00:00.000Z"
                }
            ]
        }))
        .unwrap();
    assert_eq!(updated.hud.shortcut.as_deref(), Some("Control+Alt+H"));
    assert_eq!(updated.games.len(), 1);
    assert!(path.exists());

    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.ends_with('\n'));
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["hud"]["shortcut"], json!("Control+Alt+H"));
    assert_eq!(parsed["games"][0]["id"], json!("g1"));
    assert!(parsed.get("launchKloudOnStart").is_none());
    assert!(parsed.get("modoFoco").is_none());
    assert!(temp_files_in(path.parent().unwrap()).is_empty());

    // Nova instância relê do disco o mesmo estado.
    let reloaded = ConfigStore::at(&path);
    assert_eq!(reloaded.snapshot(), updated);

    // Segunda escrita substitui o conteúdo de forma atômica.
    let updated2 = store
        .set_patch(&json!({ "hud": { "shortcut": null } }))
        .unwrap();
    assert_eq!(updated2.hud.shortcut, None);
    assert_eq!(updated2.games.len(), 1);
    let parsed2: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(parsed2["hud"]["shortcut"], Value::Null);
    assert_eq!(ConfigStore::at(&path).snapshot(), updated2);
    assert!(temp_files_in(path.parent().unwrap()).is_empty());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn config_set_valida_patch_inteiro_antes_de_gravar() {
    let dir = temp_dir("validacao");
    let path = dir.join("config.json");
    let store = ConfigStore::at(&path);

    // Chave desconhecida rejeita e não cria/grava o arquivo.
    let err = store
        .set_patch(&json!({ "chaveDesconhecida": true }))
        .unwrap_err();
    assert!(matches!(err, StoreError::UnknownKey(ref key) if key == "chaveDesconhecida"));
    assert!(!path.exists());

    // Chave legada removida é desconhecida e rejeitada sem gravar.
    let legacy = store
        .set_patch(&json!({ "launchKloudOnStart": true }))
        .unwrap_err();
    assert!(matches!(legacy, StoreError::UnknownKey(ref key) if key == "launchKloudOnStart"));
    let legacy = store.set_patch(&json!({ "modoFoco": {} })).unwrap_err();
    assert!(matches!(legacy, StoreError::UnknownKey(ref key) if key == "modoFoco"));
    assert!(!path.exists());

    // Tipo inválido rejeita.
    let err = store.set_patch(&json!({ "hud": "lixo" })).unwrap_err();
    assert!(matches!(err, StoreError::InvalidValue("hud")));
    assert!(!path.exists());

    // Patch com uma chave boa e uma ruim não aplica nem a boa (nem em memória).
    let err = store
        .set_patch(&json!({ "games": [], "hud": "lixo" }))
        .unwrap_err();
    assert!(matches!(err, StoreError::InvalidValue("hud")));
    assert!(store.snapshot().games.is_empty());
    assert!(!path.exists());

    // Patch vazio ou não-objeto é inválido.
    assert!(matches!(
        store.set_patch(&json!({})).unwrap_err(),
        StoreError::InvalidPatch
    ));
    assert!(matches!(
        store.set_patch(&json!([1, 2])).unwrap_err(),
        StoreError::InvalidPatch
    ));

    // Chave válida grava e normaliza.
    let updated = store
        .set_patch(&json!({
            "hud": { "shortcut": null, "width": 1000 },
            "games": []
        }))
        .unwrap();
    assert_eq!(updated.hud.shortcut, None);
    assert_eq!(updated.hud.width, 560);
    assert!(path.exists());

    // `set_key` direto valida e grava.
    let updated = store
        .set_key(ConfigKey::Hud, &json!({ "shortcut": "Ctrl+Alt+K" }))
        .unwrap();
    assert_eq!(updated.hud.shortcut.as_deref(), Some("Control+Alt+K"));
    let err = store.set_key(ConfigKey::Hud, &json!(1)).unwrap_err();
    assert!(matches!(err, StoreError::InvalidValue("hud")));
    assert_eq!(
        store.snapshot().hud.shortcut.as_deref(),
        Some("Control+Alt+K")
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn store_em_memoria_le_defaults_e_recusa_escrita() {
    let store = ConfigStore::in_memory();
    assert_eq!(store.snapshot(), Config::default());
    assert_eq!(store.path(), None);
    let err = store.set_patch(&json!({ "hud": {} })).unwrap_err();
    assert!(matches!(err, StoreError::Unavailable));
    assert_eq!(store.snapshot(), Config::default());
}

#[test]
fn falha_de_escrita_retorna_erro_e_mantem_estado_anterior() {
    // Um ARQUIVO no meio do caminho força `create_dir_all` a falhar.
    let dir = temp_dir("falha");
    let blocker = dir.join("bloco");
    fs::write(&blocker, "nao e pasta").unwrap();
    let path = blocker.join("sub").join("config.json");
    let store = ConfigStore::at(&path);
    assert_eq!(store.snapshot(), Config::default());

    let err = store.set_patch(&json!({ "hud": {} })).unwrap_err();
    assert!(matches!(err, StoreError::Io(_)));
    assert_eq!(store.snapshot(), Config::default());
    assert!(!path.exists());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn falha_no_rename_remove_temporario_e_retorna_erro() {
    let dir = temp_dir("falha-rename");
    let path = dir.join("config.json");
    // Diretório no lugar do arquivo: o rename do temporário falha.
    fs::create_dir_all(&path).unwrap();
    let result = write_config_atomic(&path, &Config::default());
    assert!(matches!(result, Err(StoreError::Io(_))));
    assert!(temp_files_in(&dir).is_empty());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn config_serializa_e_rele_sem_perda() {
    let value = json!({
        "apps": [],
        "sections": [],
        "startupImportance": {},
        "games": [],
        "launchKloudOnStart": true,
        "hud": {
            "shortcut": null,
            "visible": true,
            "width": 420,
            "scale": "compacta",
            "backgroundOpacity": 75,
            "items": { "fps": false }
        },
        "atalhos": { "bigPicture": "Control+Alt+B", "modoFoco": null },
        "modoFoco": { "ativo": true, "sairNoFimDoJogo": false },
        "chatPrefs": {
            "lastPath": "/groups/sala",
            "adBlock": false,
            "whatsapp": { "enabled": true, "sound": false, "muted": true }
        },
        "bigPicture": { "monitorId": "-12345", "hudButton": null, "sounds": false },
        "gameSuspension": { "enabled": true, "notifyOnEnter": true },
        "saudeHistory": [],
        "saudeAlertas": {
            "habilitado": true,
            "estados": {
                "cpu-temp-alta": { "ativo": true, "ultimoEnvio": "2026-12-16" }
            }
        }
    });
    let config = Config::from_value(&value);
    let serialized = serde_json::to_value(&config).unwrap();
    // Chaves legadas presentes no arquivo antigo são descartadas.
    assert!(serialized.get("launchKloudOnStart").is_none());
    assert!(serialized.get("modoFoco").is_none());
    assert!(serialized["atalhos"].get("modoFoco").is_none());
    let reloaded = Config::from_value(&serialized);
    assert_eq!(reloaded, config);

    assert_eq!(config.hud.width, 420);
    assert_eq!(config.hud.background_opacity, 75);
    assert_eq!(config.hud.scale, HudScale::Compacta);
    assert!(!config.hud.items.fps);
    assert!(config.hud.items.cpu_model);
    assert_eq!(config.big_picture.monitor_id.as_deref(), Some("-12345"));
    assert_eq!(config.big_picture.hud_button, None);
    assert_eq!(config.chat_prefs.last_path, "/groups/sala");
    assert!(!config.chat_prefs.ad_block);
    assert_eq!(config.saude_alertas.estados.len(), 1);
}
