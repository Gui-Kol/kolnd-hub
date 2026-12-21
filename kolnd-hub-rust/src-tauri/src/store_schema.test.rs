//! Testes diretos do schema típado da configuração (normalizadores puros).

use super::*;
use serde_json::json;

#[test]
fn config_from_value_e_tolerante_a_lixo_e_chaves_desconhecidas() {
    assert_eq!(Config::from_value(&json!(null)), Config::default());
    assert_eq!(Config::from_value(&json!([1, 2, 3])), Config::default());

    let parsed = Config::from_value(&json!({
        "apps": "lixo",
        "sections": [{"id": "custom-jogos", "name": "Jogos", "icon": "gamepad"}],
        "startupImportance": {"app.exe": "critico", "outro": "invalido"},
        "games": 42,
        "hud": {
            "shortcut": null,
            "width": 9999,
            "backgroundOpacity": 33.3,
            "scale": "grande",
            "items": {"cpu.usage": false, "fps": false},
            "categories": {"cpu": false, "fps": false}
        },
        "chaveDesconhecida": true
    }));
    assert!(parsed.apps.is_empty());
    assert_eq!(parsed.sections.len(), 1);
    assert_eq!(parsed.sections[0].name, "Jogos");
    assert_eq!(
        parsed.startup_importance.get("app.exe"),
        Some(&ImportanceLevel::Critico)
    );
    assert_eq!(parsed.startup_importance.len(), 1);
    assert!(parsed.games.is_empty());
    assert_eq!(parsed.hud.shortcut, None);
    assert_eq!(parsed.hud.width, HUD_WIDTH_MAX);
    assert_eq!(parsed.hud.background_opacity, 35);
    assert_eq!(parsed.hud.scale, HudScale::Grande);
    assert!(!parsed.hud.items.cpu_usage);
    assert!(parsed.hud.items.fps, "FPS sempre ativo no HUD");
    assert!(!parsed.hud.categories.cpu);
    assert!(parsed.hud.categories.fps, "categoria FPS sempre ativa");
}

#[test]
fn apps_e_secoes_normalizam_campos_e_deduplicam() {
    assert!(!is_custom_section_id("custom-"));
    assert!(!is_custom_section_id("custom-MAIUSCULA"));
    assert!(!is_custom_section_id(&format!("custom-{}", "a".repeat(25))));
    assert!(is_custom_section_id("custom-a1"));
    assert!(is_custom_section_id(&format!("custom-{}", "a".repeat(24))));

    assert!(normalize_app_config(&json!({"id": "x"})).is_none());
    assert!(normalize_app_config(&json!({"command": "x"})).is_none());
    let app = normalize_app_config(&json!({
        "id": "  app1 ",
        "command": "run.exe",
        "category": "custom-minhasecao",
        "tags": ["a", 2, null, "b"],
        "url": "",
        "useShell": true
    }))
    .expect("app válido");
    assert_eq!(app.id, "app1");
    assert_eq!(app.name, "app1");
    assert_eq!(app.category, "custom-minhasecao");
    assert_eq!(app.tags, vec!["a".to_string(), "b".to_string()]);
    assert_eq!(app.icon, "📦");
    assert_eq!(app.url, None);
    assert_eq!(app.use_shell, Some(true));

    let apps = normalize_apps(&json!([
        {"id": "a", "command": "1", "category": "invalida"},
        {"id": "a", "command": "2"},
        {"id": "b", "command": "3", "category": "gaming", "name": "Jogo"}
    ]));
    assert_eq!(apps.len(), 2);
    assert_eq!(apps[0].category, "dev");
    assert_eq!(apps[1].name, "Jogo");

    assert!(normalize_app_section(&json!({"id": "x", "name": "A"})).is_none());
    assert!(normalize_app_section(&json!({"id": "custom-ok", "name": "   "})).is_none());
    assert!(normalize_app_section(&json!({"id": "custom-ok", "name": "a".repeat(33)})).is_none());
    let section = normalize_app_section(&json!({
        "id": "custom-ok",
        "name": "  Minha Seção  ",
        "icon": "icone-invalido"
    }))
    .expect("seção válida");
    assert_eq!(section.name, "Minha Seção");
    assert_eq!(section.icon, "layers");
    let sections = normalize_app_sections(&json!([
        {"id": "custom-a", "name": "A", "icon": "video"},
        {"id": "custom-a", "name": "B"},
        "lixo"
    ]));
    assert_eq!(sections.len(), 1);
    assert_eq!(sections[0].icon, "video");
}

#[test]
fn accelerator_normaliza_modificadores_e_teclas() {
    assert_eq!(
        crate::store_schema::normalize_accelerator(" ctrl + alt + k "),
        Some("Control+Alt+K".to_owned())
    );
    assert_eq!(
        crate::store_schema::normalize_accelerator("Shift+F5"),
        Some("Shift+F5".to_owned())
    );
    assert_eq!(
        crate::store_schema::normalize_accelerator("CmdOrCtrl+Space"),
        Some("Control+Space".to_owned())
    );
    assert_eq!(
        crate::store_schema::normalize_accelerator("super + esc"),
        Some("Super+Esc".to_owned())
    );
    assert_eq!(
        crate::store_schema::normalize_accelerator("Option+1"),
        Some("Alt+1".to_owned())
    );
    assert_eq!(
        crate::store_schema::normalize_accelerator("Control+Alt+Shift+Super+PrintScreen"),
        Some("Control+Alt+Shift+Super+PrintScreen".to_owned())
    );
    for invalid in [
        "",
        "   ",
        "K",
        "Control",
        "Control+Control+K",
        "Hyper+K",
        "Control+Alt+K+J",
        "Control+F0",
        "Control+F25",
        "Control+Unknown",
    ] {
        assert_eq!(
            crate::store_schema::normalize_accelerator(invalid),
            None,
            "entrada inválida: {invalid:?}"
        );
    }
}

#[test]
fn hud_normaliza_largura_opacidade_itens_e_config() {
    assert_eq!(normalize_hud_width(&json!(234)), 230);
    assert_eq!(normalize_hud_width(&json!(139)), HUD_WIDTH_MIN);
    assert_eq!(normalize_hud_width(&json!(10)), HUD_WIDTH_MIN);
    assert_eq!(normalize_hud_width(&json!(10000)), HUD_WIDTH_MAX);
    assert_eq!(normalize_hud_width(&json!("abc")), HUD_DEFAULT_WIDTH);
    assert_eq!(normalize_hud_width(&Value::Null), HUD_DEFAULT_WIDTH);

    assert_eq!(normalize_hud_background_opacity(&json!(33.3)), 35);
    assert_eq!(normalize_hud_background_opacity(&json!(-10)), 0);
    assert_eq!(normalize_hud_background_opacity(&json!(150)), 100);
    assert_eq!(
        normalize_hud_background_opacity(&Value::Null),
        HUD_DEFAULT_BACKGROUND_OPACITY
    );

    let items = normalize_hud_items(&json!({
        "fps": false,
        "cpu.usage": false,
        "ram.percent": true,
        "updated": true
    }));
    assert!(items.fps);
    assert!(!items.cpu_usage);
    assert!(items.ram_percent);
    assert!(items.updated);
    assert_eq!(normalize_hud_items(&json!("lixo")), HudItems::default());

    let categories =
        normalize_hud_categories(&json!({"cpu": false, "fps": false, "footer": false}));
    assert!(categories.fps);
    assert!(!categories.cpu);
    assert!(!categories.footer);
    assert!(categories.gpu);
    assert_eq!(
        normalize_hud_categories(&json!(null)),
        HudCategories::default()
    );

    let fallback = normalize_hud_config(&json!({
        "shortcut": "invalido",
        "width": 234,
        "scale": "compacta",
        "backgroundOpacity": 49.9
    }));
    assert_eq!(fallback.shortcut.as_deref(), Some(HUD_DEFAULT_SHORTCUT));
    assert_eq!(fallback.width, 230);
    assert_eq!(fallback.scale, HudScale::Compacta);
    assert_eq!(fallback.background_opacity, 50);
    assert_eq!(normalize_hud_config(&Value::Null), HudConfig::default());
    let custom = normalize_hud_config(&json!({"shortcut": "Alt+X", "visible": true}));
    assert_eq!(custom.shortcut.as_deref(), Some("Alt+X"));
    assert!(custom.visible);
}

#[test]
fn chat_last_path_aceita_apenas_https_no_host_exato() {
    assert_eq!(
        normalize_chat_last_path(Some(&json!("https://golive.nemtudo.me/groups/abc?x=1#y"))),
        "/groups/abc"
    );
    assert_eq!(
        normalize_chat_last_path(Some(&json!("https://GOLIVE.NEMTUDO.ME:443/a//b/./c/"))),
        "/a/b/c"
    );
    assert_eq!(
        normalize_chat_last_path(Some(&json!("https://golive.nemtudo.me/groups/../x"))),
        "/x"
    );
    assert_eq!(
        normalize_chat_last_path(Some(&json!("//golive.nemtudo.me/groups/a"))),
        "/groups/a"
    );
    for invalid in [
        "",
        "   ",
        "http://golive.nemtudo.me/groups/a",
        "https://evil.com/groups/a",
        "https://golive.nemtudo.me.evil.com/groups/a",
        "https://user:pass@golive.nemtudo.me/groups/a",
        "https://golive.nemtudo.me/",
        "https://golive.nemtudo.me?x=1",
        "https://golive.nemtudo.me/groups\\a",
        "https://golive.nemtudo.me/oauth/a",
        "https://golive.nemtudo.me/LOGIN/a",
        &format!("https://golive.nemtudo.me/{}", "a".repeat(400)),
    ] {
        let value = json!(invalid);
        assert_eq!(
            normalize_chat_last_path(Some(&value)),
            "",
            "path inválido: {invalid:?}"
        );
    }
    let last = json!("/grupos/42");
    assert_eq!(normalize_chat_last_path(Some(&last)), "/grupos/42");
    assert_eq!(normalize_chat_last_path(None), "");
    assert_eq!(normalize_chat_last_path(Some(&json!(123))), "");
}

#[test]
fn preferencias_de_chat_whatsapp_e_suspensao() {
    assert_eq!(
        normalize_whatsapp_prefs(None),
        WhatsAppPrefs {
            enabled: false,
            sound: true,
            muted: false
        }
    );
    assert_eq!(
        normalize_whatsapp_prefs(Some(
            &json!({"enabled": true, "sound": false, "muted": true})
        )),
        WhatsAppPrefs {
            enabled: true,
            sound: false,
            muted: true
        }
    );
    assert_eq!(
        normalize_whatsapp_prefs(Some(&json!({"enabled": 1, "sound": "x"}))),
        WhatsAppPrefs::default()
    );
    assert_eq!(normalize_chat_prefs(&json!(null)), ChatPrefs::default());
    assert_eq!(
        normalize_chat_prefs(&json!({"adBlock": false, "lastPath": "https://golive.nemtudo.me/g"})),
        ChatPrefs {
            last_path: "/g".to_owned(),
            ad_block: false,
            whatsapp: WhatsAppPrefs::default()
        }
    );
    assert!(
        normalize_chat_prefs(&json!({"adBlock": "false"})).ad_block,
        "adBlock só desliga com false booleano"
    );
    assert_eq!(
        normalize_game_suspension_prefs(&json!({"enabled": true, "notifyOnEnter": true})),
        GameSuspensionPrefs {
            enabled: true,
            notify_on_enter: true
        }
    );
    assert_eq!(
        normalize_game_suspension_prefs(&json!("lixo")),
        GameSuspensionPrefs::default()
    );
    assert_eq!(
        normalize_shortcut_prefs(&json!({"a": 1})),
        ShortcutPrefs::default()
    );
}

#[test]
fn saude_amostra_e_historico_filtram_valores() {
    let sample = normalize_saude_amostra(&json!({
        "at": "2026-12-16T12:00:00.000Z",
        "cpuTempC": "55.5",
        "gpuTempC": null,
        "ramUsedPercent": 150,
        "discos": [
            {
                "id": 42,
                "saude": "ok",
                "desgaste": -5,
                "temperaturaC": "40.5",
                "volumes": [
                    {"letra": " c: ", "livrePercent": 50},
                    {"letra": "CD:", "livrePercent": 10},
                    {"letra": "d", "livrePercent": "80"},
                    {"letra": ""}
                ]
            },
            {"id": "  ", "volumes": []},
            "lixo"
        ]
    }))
    .expect("amostra válida");
    assert_eq!(sample.at, "2026-12-16T12:00:00.000Z");
    assert_eq!(sample.cpu_temp_c, Some(55.5));
    assert_eq!(sample.gpu_temp_c, None);
    assert_eq!(sample.ram_used_percent, Some(100.0));
    assert_eq!(sample.discos.len(), 1);
    let disco = &sample.discos[0];
    assert_eq!(disco.id, "42");
    assert_eq!(disco.saude, SaudeNivel::Ok);
    assert_eq!(disco.desgaste, Some(0.0));
    assert_eq!(disco.temperatura_c, Some(40.5));
    assert_eq!(disco.volumes.len(), 2);
    assert_eq!(disco.volumes[0].letra, "C:");
    assert_eq!(disco.volumes[0].livre_percent, Some(50.0));
    assert_eq!(disco.volumes[1].letra, "D:");
    assert_eq!(disco.volumes[1].livre_percent, Some(80.0));

    assert!(normalize_saude_amostra(&json!({"at": "invalido"})).is_none());
    assert!(
        normalize_saude_amostra(&json!({"at": "2026-12-16T12:00:00Z", "discos": "x"})).is_some()
    );

    let now = parse_iso_timestamp_ms("2026-12-16T12:00:00.000Z").expect("timestamp");
    let history = normalize_saude_history(
        &json!([
            {"at": "2026-12-16T12:00:00.000Z"},
            {"at": "2026-12-16T12:00:00.000Z"},
            {"at": "2020-01-01T00:00:00.000Z"},
            {"at": "lixo"}
        ]),
        now,
    );
    assert_eq!(history.len(), 1);
    assert_eq!(normalize_saude_history(&json!({}), now).len(), 0);

    let alertas = normalize_saude_alertas(&json!({
        "habilitado": true,
        "estados": {
            "cpu-temp-alta": {"ativo": true, "ultimoEnvio": "2026-12-16"},
            "invalido": "lixo"
        }
    }));
    assert!(alertas.habilitado);
    assert_eq!(alertas.estados.len(), 1);
    assert_eq!(
        alertas
            .estados
            .get("cpu-temp-alta")
            .and_then(|estado| estado.ultimo_envio.as_deref()),
        Some("2026-12-16")
    );
    assert_eq!(
        normalize_saude_alertas(&json!("lixo")),
        SaudeAlertasPrefs::default()
    );
}

#[test]
fn timestamps_iso_sao_interpretados_e_formatados() {
    let utc = parse_iso_timestamp_ms("2026-12-16T12:34:56.789Z").expect("iso completo");
    assert_eq!(
        parse_iso_timestamp_ms("2026-12-17T12:34:56.789+24:00"),
        None,
        "offset fora do intervalo"
    );
    assert_eq!(
        parse_iso_timestamp_ms("2026-12-16T12:34:56.5Z"),
        Some(utc - 289)
    );
    assert_eq!(
        parse_iso_timestamp_ms("2026-12-16 12:34:56.789z"),
        Some(utc)
    );
    assert_eq!(
        parse_iso_timestamp_ms("2026-12-16T15:34:56.789+03:00"),
        Some(utc)
    );
    assert_eq!(
        parse_iso_timestamp_ms("2026-12-16T09:34:56.789-03:00"),
        Some(utc)
    );
    let date_only = parse_iso_timestamp_ms("2026-12-16").expect("data ISO");
    assert_eq!(date_only, utc - (12 * 3_600_000 + 34 * 60_000 + 56_789));
    assert!(parse_iso_timestamp_ms("2024-02-29").is_some());
    assert!(parse_iso_timestamp_ms("2026-12-16T12:00:00").is_some());
    for invalid in [
        "",
        "   ",
        "2026-13-01",
        "2026-00-01",
        "2026-02-29",
        "2025-02-29",
        "2025-04-31",
        "2026-12-16T24:00:00Z",
        "2026-12-16T12:60:00Z",
        "2026-12-16T12:00:60Z",
        "2026-12-16T12:00:00.Z",
        "2026-12-16T12:00:00+03",
        "2026-12-16T12:00:00+25:00",
        "2026-12-16T12:00:00+03:60",
        "2026-12-16T12:00:00Zx",
        "2026-12-16X12:00:00Z",
        "2026-12-16T12:00Z",
        &"2".repeat(41),
    ] {
        assert_eq!(
            parse_iso_timestamp_ms(invalid),
            None,
            "timestamp inválido: {invalid:?}"
        );
    }
    assert!(now_ms() > 0);
    let generated = now_iso8601_utc();
    let parsed_generated = parse_iso_timestamp_ms(&generated).expect("ISO gerado");
    assert!((now_ms() - parsed_generated).abs() < 5_000);
    assert_eq!(format_iso_utc(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(format_iso_utc(-1), "1969-12-31T23:59:59.999Z");
}
