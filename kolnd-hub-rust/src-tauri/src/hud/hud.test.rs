use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn now_ms_ref() -> i64 {
    parse_iso_timestamp_ms("2026-12-16T12:00:10.000Z").unwrap()
}

fn temp_dir() -> PathBuf {
    let id = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("kolnd-hud-test-{}-{}", std::process::id(), id));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn sink_vivo_com_pid_em_primeiro_plano_vira_live() {
    let raw = json!({
        "schema": 2,
        "engine": { "name": "PresentMon", "version": "2.6.0" },
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 1234,
        "foregroundName": "jogo.exe",
        "windowMs": 1000,
        "pids": [
            { "pid": 99, "name": "outro", "presents": 30, "frametimeMs": 20.0 },
            { "pid": 1234, "name": "Jogo", "presents": 144, "frametimeMs": 6.94 }
        ]
    });
    let reading = parse_sink(&raw.to_string(), now_ms_ref());
    assert_eq!(reading.state, "live");
    assert_eq!(reading.process_name.as_deref(), Some("Jogo"));
    assert!((reading.fps.unwrap() - 144.09).abs() < 0.05);
    assert_eq!(reading.frametime_ms, Some(6.94));
    assert!(reading.reason.is_none());
}

#[test]
fn sink_vivo_sem_frametime_usa_presents_por_janela() {
    let raw = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 7,
        "windowMs": 500,
        "pids": [{ "pid": 7, "name": "jogo", "presents": 30 }]
    });
    let reading = parse_sink(&raw.to_string(), now_ms_ref());
    assert_eq!(reading.state, "live");
    assert_eq!(reading.fps, Some(60.0));
    assert_eq!(reading.frametime_ms, Some(16.666666666666668));
}

#[test]
fn sink_sem_foreground_ou_sem_amostra_fica_neutro() {
    let no_fg = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": null,
        "windowMs": 1000,
        "pids": []
    });
    let reading = parse_sink(&no_fg.to_string(), now_ms_ref());
    assert_eq!(reading.state, "no-target");
    assert_eq!(reading.reason.as_deref(), Some("no-foreground"));
    assert!(reading.fps.is_none());

    let no_presents = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 5,
        "windowMs": 1000,
        "pids": [{ "pid": 5, "name": "jogo", "presents": 0, "frametimeMs": 0 }]
    });
    let reading = parse_sink(&no_presents.to_string(), now_ms_ref());
    assert_eq!(reading.state, "no-presents");
    assert_eq!(reading.reason.as_deref(), Some("no-presents"));
    assert!(reading.fps.is_none());
}

#[test]
fn sink_desatualizado_ou_schema_errado_nunca_carrega_numero() {
    let stale = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:00.000Z",
        "foregroundPid": 1234,
        "windowMs": 1000,
        "pids": [{ "pid": 1234, "name": "Jogo", "presents": 144, "frametimeMs": 6.94 }]
    });
    let reading = parse_sink(&stale.to_string(), now_ms_ref());
    assert_eq!(reading.state, "unavailable");
    assert_eq!(reading.reason.as_deref(), Some("stale"));
    assert!(reading.fps.is_none());
    assert!(reading.process_name.is_none());

    let outdated = json!({ "schema": 1, "timestamp": "2026-12-16T12:00:09.000Z" });
    let reading = parse_sink(&outdated.to_string(), now_ms_ref());
    assert_eq!(reading.state, "outdated");
    assert_eq!(reading.reason.as_deref(), Some("outdated"));

    let garbage = parse_sink("nao e json", now_ms_ref());
    assert_eq!(garbage.state, "warming");
    assert!(garbage.fps.is_none());
    assert!(garbage.frametime_ms.is_none());
}

#[test]
fn leitura_do_sink_ausente_e_nao_ativado() {
    let dir = temp_dir();
    let missing = sink_path(&dir);
    let reading = read_fps(&missing, now_ms_ref());
    assert_eq!(reading.state, "not-activated");
    assert_eq!(reading.reason.as_deref(), Some("not-activated"));
    assert!(reading.fps.is_none());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn leitura_do_sink_valido_em_arquivo() {
    let dir = temp_dir();
    let sink = sink_path(&dir);
    fs::write(
        &sink,
        json!({
            "schema": 2,
            "timestamp": "2026-12-16T12:00:09.000Z",
            "foregroundPid": 42,
            "windowMs": 1000,
            "pids": [{ "pid": 42, "name": "Jogo", "presents": 60, "frametimeMs": 16.6667 }]
        })
        .to_string(),
    )
    .unwrap();
    let reading = read_fps(&sink, now_ms_ref());
    assert_eq!(reading.state, "live");
    assert_eq!(reading.fps, Some(60.0));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn caminhos_do_motor_e_do_sink_ficam_em_locais_esperados() {
    let resources = Path::new("C:\\Apps\\Kolnd Hub\\resources");
    let bundled = resolve_bundled_presentmon(resources);
    assert!(bundled.ends_with(Path::new("fps").join(PRESENTMON_FILE)));
    let capture = resolve_capture_dir(Path::new("C:\\ProgramData"));
    assert_eq!(
        capture,
        Path::new("C:\\ProgramData")
            .join("Kolnd Hub")
            .join("capture")
    );
    assert!(sink_path(&capture).ends_with("latest.json"));
    let default_dir = resolve_fps_sink_dir(Path::new("C:\\ProgramData"), None);
    assert_eq!(default_dir, capture);
    let override_dir = resolve_fps_sink_dir(
        Path::new("C:\\ProgramData"),
        Some(Path::new("C:\\Users\\X\\AppData\\Roaming\\kolnd-hub")),
    );
    assert_eq!(
        override_dir,
        Path::new("C:\\Users\\X\\AppData\\Roaming\\kolnd-hub").join("fps-sink")
    );
    let relative_ignored =
        resolve_fps_sink_dir(Path::new("C:\\ProgramData"), Some(Path::new("relativo")));
    assert_eq!(relative_ignored, capture);
    let heartbeat = resolve_heartbeat_path(Path::new("C:\\Users\\X\\AppData\\Roaming\\kolnd-hub"));
    assert!(heartbeat.ends_with(Path::new("fps").join("heartbeat")));
}

#[test]
fn motor_embarcado_e_conferido_pelo_tamanho_pinado() {
    let dir = temp_dir();
    let exe = resolve_bundled_presentmon(&dir);
    assert!(!is_presentmon_binary(&exe));
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    let file = fs::File::create(&exe).unwrap();
    file.set_len(PRESENTMON_SIZE - 1).unwrap();
    assert!(!is_presentmon_binary(&exe));
    file.set_len(PRESENTMON_SIZE).unwrap();
    assert!(is_presentmon_binary(&exe));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn heartbeat_e_gravado_em_pasta_propria() {
    let dir = temp_dir();
    let heartbeat = resolve_heartbeat_path(&dir);
    assert!(write_heartbeat(&heartbeat));
    let content = fs::read_to_string(&heartbeat).unwrap();
    assert!(content.ends_with('Z'));
    assert_eq!(content.len(), 24);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn patch_do_hud_valida_e_normaliza_campos() {
    let patch = validate_hud_patch(&json!({
        "shortcut": "ctrl+alt+k",
        "visible": true,
        "width": 337,
        "scale": "grande",
        "backgroundOpacity": 63
    }))
    .unwrap();
    assert_eq!(
        patch.get("shortcut").and_then(Value::as_str),
        Some("Control+Alt+K")
    );
    assert_eq!(patch.get("visible").and_then(Value::as_bool), Some(true));
    assert_eq!(patch.get("width").and_then(Value::as_u64), Some(340));
    assert_eq!(patch.get("scale").and_then(Value::as_str), Some("grande"));
    assert_eq!(
        patch.get("backgroundOpacity").and_then(Value::as_u64),
        Some(65)
    );

    let disabled = validate_hud_patch(&json!({ "shortcut": null })).unwrap();
    assert_eq!(disabled.get("shortcut"), Some(&Value::Null));

    assert!(validate_hud_patch(&json!({})).is_err());
    assert!(validate_hud_patch(&json!({ "shortcut": "K" })).is_err());
    assert!(validate_hud_patch(&json!({ "shortcut": 5 })).is_err());
    assert!(validate_hud_patch(&json!({ "visible": "sim" })).is_err());
    assert!(validate_hud_patch(&json!({ "width": "300" })).is_err());
    assert!(validate_hud_patch(&json!({ "scale": "gigante" })).is_err());
    assert!(validate_hud_patch(&json!({ "backgroundOpacity": true })).is_err());
    assert!(validate_hud_patch(&json!({ "extra": 1 })).is_err());
}

#[test]
fn patch_de_itens_valida_objeto_estrito_e_preserva_nao_enviados() {
    let patch = validate_hud_patch(&json!({
        "items": { "fps": false, "frametime": false, "process": true, "gpu.usage": false }
    }))
    .unwrap();
    // FPS é obrigatório: pedido para desligar é normalizado para ligado.
    assert_eq!(patch["items"]["fps"], json!(true));
    assert_eq!(patch["items"]["frametime"], json!(false));
    assert_eq!(patch["items"]["process"], json!(true));
    assert_eq!(patch["items"]["gpu.usage"], json!(false));

    assert!(validate_hud_patch(&json!({ "items": {} })).is_err());
    assert!(validate_hud_patch(&json!({ "items": { "fps": "nao" } })).is_err());
    assert!(validate_hud_patch(&json!({ "items": { "desconhecido": true } })).is_err());
    assert!(validate_hud_patch(&json!({ "items": true })).is_err());

    let path = std::env::temp_dir().join(format!(
        "kolnd-hud-items-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    let updated = update_hud_config(&store, &patch).unwrap();
    assert!(updated.items.fps);
    assert!(!updated.items.frametime);
    assert!(updated.items.process);
    assert!(!updated.items.gpu_usage);
    // Itens não enviados mantêm o default atual.
    assert!(updated.items.cpu_usage);
    assert!(updated.items.ram_usage);
    // Categoria FPS também permanece ligada.
    assert!(updated.categories.fps);
    let _ = fs::remove_file(path);
}

#[test]
fn fps_e_obrigatorio_mesmo_com_patch_ou_config_antiga_desligando() {
    let patch = validate_hud_patch(&json!({ "items": { "fps": false } })).unwrap();
    assert_eq!(patch["items"]["fps"], json!(true));
    let patch_cat = validate_hud_patch(&json!({ "categories": { "fps": false } })).unwrap();
    assert_eq!(patch_cat["categories"]["fps"], json!(true));
    // Pedido com tipo inválido continua rejeitado.
    assert!(validate_hud_patch(&json!({ "items": { "fps": "nao" } })).is_err());

    let old = crate::store_schema::normalize_hud_config(&json!({
        "visible": true,
        "items": { "fps": false, "frametime": false, "process": true },
        "categories": { "fps": false, "cpu": false }
    }));
    assert!(old.items.fps);
    assert!(old.categories.fps);
    // Demais preferências são preservadas.
    assert!(!old.items.frametime);
    assert!(old.items.process);
    assert!(!old.categories.cpu);
    assert!(old.visible);

    let path = std::env::temp_dir().join(format!(
        "kolnd-hud-fps-obrigatorio-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    let stored = store
        .set_key(
            ConfigKey::Hud,
            &json!({
                "visible": true,
                "items": { "fps": false, "frametime": false },
                "categories": { "fps": false, "gpu": false }
            }),
        )
        .unwrap();
    assert!(stored.hud.items.fps);
    assert!(stored.hud.categories.fps);
    assert!(!stored.hud.items.frametime);
    assert!(!stored.hud.categories.gpu);
    assert!(stored.hud.visible);
    let _ = fs::remove_file(path);
}

#[test]
fn patch_de_categorias_valida_parcial_e_preserva_itens() {
    let patch = validate_hud_patch(&json!({
        "categories": { "cpu": false, "energy": false }
    }))
    .unwrap();
    assert_eq!(patch["categories"]["cpu"], json!(false));
    assert_eq!(patch["categories"]["energy"], json!(false));
    assert!(validate_hud_patch(&json!({ "categories": {} })).is_err());
    assert!(validate_hud_patch(&json!({ "categories": { "cpu": "nao" } })).is_err());
    assert!(validate_hud_patch(&json!({ "categories": { "mouse": true } })).is_err());
    assert!(validate_hud_patch(&json!({ "categories": true })).is_err());
    // Categoria FPS não pode ser desligada por patch.
    let fps_cat = validate_hud_patch(&json!({ "categories": { "fps": false } })).unwrap();
    assert_eq!(fps_cat["categories"]["fps"], json!(true));

    let path = std::env::temp_dir().join(format!(
        "kolnd-hud-categories-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    let items_patch = validate_hud_patch(&json!({
        "items": { "cpu.usage": false, "gpu.usage": false }
    }))
    .unwrap();
    let first = update_hud_config(&store, &items_patch).unwrap();
    assert!(!first.items.cpu_usage);
    assert!(first.categories.cpu);

    let disabled = update_hud_config(&store, &patch).unwrap();
    // Categoria desligada não apaga os itens individuais.
    assert!(!disabled.categories.cpu);
    assert!(!disabled.categories.energy);
    assert!(disabled.categories.fps);
    assert!(disabled.categories.footer);
    assert!(!disabled.items.cpu_usage);
    assert!(disabled.items.cpu_clock);
    assert!(disabled.items.energy_total);

    // Reativar a categoria restaura os itens como estavam.
    let enable_cpu = validate_hud_patch(&json!({ "categories": { "cpu": true } })).unwrap();
    let reenabled = update_hud_config(&store, &enable_cpu).unwrap();
    assert!(reenabled.categories.cpu);
    assert!(!reenabled.categories.energy);
    assert!(!reenabled.items.cpu_usage);
    assert!(reenabled.items.cpu_clock);

    // Arquivo recarrega o campo persistido.
    let reloaded = ConfigStore::at(&path).snapshot().hud;
    assert_eq!(reloaded.categories, reenabled.categories);
    assert_eq!(reloaded.items, reenabled.items);
    let _ = fs::remove_file(path);
}

#[test]
fn categorias_normalizam_compativel_com_config_antiga() {
    let old = crate::store_schema::normalize_hud_config(&json!({
        "items": { "fps": false }
    }));
    assert!(old.categories.fps);
    assert!(old.categories.cpu);
    assert!(old.categories.gpu);
    assert!(old.categories.ram);
    assert!(old.categories.energy);
    assert!(old.categories.footer);
    let mixed = crate::store_schema::normalize_hud_config(&json!({
        "categories": { "fps": false, "ram": false, "footer": "x", "desconhecida": false }
    }));
    assert!(mixed.categories.fps);
    assert!(!mixed.categories.ram);
    assert!(mixed.categories.footer);
    let serialized = serde_json::to_value(&mixed).unwrap();
    assert_eq!(serialized["categories"]["ram"], json!(false));
    assert_eq!(serialized["categories"]["fps"], json!(true));
}

#[test]
fn hud_items_novos_tem_default_ligado_e_normalizam_tipo() {
    let items = crate::store_schema::normalize_hud_items(&json!({
        "fps": false,
        "frametime": false,
        "process": "x"
    }));
    assert!(items.fps);
    assert!(!items.frametime);
    assert!(items.process);
    let default = crate::store_schema::HudItems::default();
    assert!(default.frametime);
    assert!(default.process);
}

#[test]
fn patch_e_mesclado_e_persistido_no_store() {
    let path = std::env::temp_dir().join(format!(
        "kolnd-hud-store-{}-{}.json",
        std::process::id(),
        crate::store_schema::now_ms()
    ));
    let store = ConfigStore::at(&path);
    let patch = validate_hud_patch(&json!({
        "shortcut": "Control+Alt+M",
        "visible": true,
        "width": 320,
        "scale": "compacta",
        "backgroundOpacity": 80
    }))
    .unwrap();
    let updated = update_hud_config(&store, &patch).unwrap();
    assert_eq!(updated.shortcut.as_deref(), Some("Control+Alt+M"));
    assert!(updated.visible);
    assert_eq!(updated.width, 320);
    assert_eq!(updated.scale, HudScale::Compacta);
    assert_eq!(updated.background_opacity, 80);

    let no_shortcut = validate_hud_patch(&json!({ "shortcut": null })).unwrap();
    let updated = update_hud_config(&store, &no_shortcut).unwrap();
    assert!(updated.shortcut.is_none());
    assert!(updated.visible);
    let _ = fs::remove_file(path);
}

#[test]
fn alvo_segue_politica_do_electron_self_e_ignorados() {
    let raw = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 4242,
        "foregroundName": "kolnd hub.exe",
        "windowMs": 1000,
        "pids": [{ "pid": 4242, "name": "kolnd hub.exe", "presents": 60, "frametimeMs": 16.6 }]
    })
    .to_string();
    let self_focus = parse_sink_with_self(&raw, now_ms_ref(), Some(4242));
    assert_eq!(self_focus.state, "no-target");
    assert_eq!(self_focus.reason.as_deref(), Some("self-focus"));
    assert!(self_focus.fps.is_none());

    let explorer = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 10,
        "foregroundName": "explorer.exe",
        "windowMs": 1000,
        "pids": [{ "pid": 10, "name": "explorer.exe", "presents": 60, "frametimeMs": 16.6 }]
    });
    let ignored = parse_sink_with_self(&explorer.to_string(), now_ms_ref(), Some(4242));
    assert_eq!(ignored.state, "no-target");
    assert_eq!(ignored.reason.as_deref(), Some("foreground-ignored"));

    let sample_ignored = json!({
        "schema": 2,
        "timestamp": "2026-12-16T12:00:09.000Z",
        "foregroundPid": 11,
        "windowMs": 1000,
        "pids": [{ "pid": 11, "name": "dwm.exe", "presents": 60, "frametimeMs": 16.6 }]
    });
    let result = parse_sink_with_self(&sample_ignored.to_string(), now_ms_ref(), Some(4242));
    assert_eq!(result.state, "no-target");
    assert_eq!(result.reason.as_deref(), Some("foreground-ignored"));

    assert!(is_ignored_process("EXPLORER.EXE"));
    assert!(!is_ignored_process("jogo.exe"));
    assert!(!is_ignored_process(""));
    assert_eq!(display_process_name(" Jogo.exe ").as_deref(), Some("Jogo"));
    assert_eq!(display_process_name("  "), None);
    assert_eq!(display_process_name("bad\nname"), None);
    assert_eq!(display_process_name(".exe"), None);
}

#[test]
fn leitura_com_engine_ausente_vira_engine_missing() {
    let dir = temp_dir();
    let sink = sink_path(&dir);
    let reading = read_fps_with_engine(&sink, now_ms_ref(), false, Some(1));
    assert_eq!(reading.state, "unavailable");
    assert_eq!(reading.reason.as_deref(), Some("engine-missing"));
    let not_activated = read_fps_with_engine(&sink, now_ms_ref(), true, Some(1));
    assert_eq!(not_activated.state, "not-activated");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn candidatos_encontram_presentmon_em_producao_e_debug() {
    let root = temp_dir();
    let resources = root.join("prod");
    let prod_exe = resolve_bundled_presentmon(&resources);
    fs::create_dir_all(prod_exe.parent().unwrap()).unwrap();
    fs::File::create(&prod_exe)
        .unwrap()
        .set_len(PRESENTMON_SIZE)
        .unwrap();
    let candidates = presentmon_candidates(Some(&resources), None, None);
    assert_eq!(resolve_presentmon_in(&candidates), Some(prod_exe));

    let debug_root = temp_dir();
    let manifest_dir = debug_root.join("kolnd-hub-rust");
    let dev_resources = manifest_dir.join("resources");
    let dev_exe = resolve_bundled_presentmon(&dev_resources);
    fs::create_dir_all(dev_exe.parent().unwrap()).unwrap();
    fs::File::create(&dev_exe)
        .unwrap()
        .set_len(PRESENTMON_SIZE)
        .unwrap();
    let candidates = presentmon_candidates(None, None, Some(&manifest_dir));
    assert_eq!(resolve_presentmon_in(&candidates), Some(dev_exe));
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&debug_root);
}

#[test]
fn status_monta_config_motor_leitura_e_atalho() {
    let dir = temp_dir();
    let sink = sink_path(&dir);
    let status = build_status(HudConfig::default(), false, &sink, now_ms_ref(), false);
    assert!(!status.engine_bundled);
    assert!(!status.shortcut_registered);
    assert_eq!(status.fps.state, "not-activated");
    let json = serde_json::to_value(&status).unwrap();
    assert!(json.get("engineBundled").is_some());
    assert!(json.get("shortcutRegistered").is_some());
    assert!(json.get("captureActivation").is_some());
    let _ = fs::remove_dir_all(&dir);
}
