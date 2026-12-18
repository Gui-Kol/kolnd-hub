// Testes co-localizados do módulo de eventos (`events.rs`): nomes dos canais,
// validadores Task 04 dos payloads, registro em `main.rs` e contrato de
// emissão (window::main_window + emit_to + spawn_blocking).

use super::*;
use serde_json::json;

fn assert_valid(validate: fn(&Value) -> Result<Value, ValidationError>, payload: Value) -> Value {
    match validate(&payload) {
        Ok(value) => value,
        Err(err) => panic!("payload deveria ser válido: {err}"),
    }
}

fn assert_invalid(
    validate: fn(&Value) -> Result<Value, ValidationError>,
    payload: Value,
) -> ValidationError {
    match validate(&payload) {
        Ok(_) => panic!("payload deveria ser rejeitado: {payload}"),
        Err(err) => err,
    }
}

#[test]
fn constantes_cobrem_todos_os_canais_do_preload() {
    let expected = [
        "app:status-changed",
        "app:output",
        "chat:display-request",
        "chat:unread",
        "chat:whatsapp-unread",
        "saude-windows:progress",
        "saude:open",
        "analise-espaco:progress",
        "winget:upgrade-progress",
        "speedtest:progress",
        "hwmon:update",
        "display:change-reverted",
        "hud:status",
        "hud:update",
        "focus:changed",
        "game-suspension:change",
        "programas:progress",
        "uninstall:progress",
        "uninstall:log",
        "uninstall:complete",
        "benchmark:progress",
        "benchmark:stress-progress",
        "firstRun:progress",
        "firstRun:log",
        "firstRun:complete",
        "organizador:changed",
        "bigPicture:enter-requested",
    ];
    assert_eq!(ALL_EVENT_NAMES.len(), expected.len());
    for name in expected {
        assert!(ALL_EVENT_NAMES.contains(&name), "canal ausente: {name}");
    }
    let mut unique: Vec<&str> = ALL_EVENT_NAMES.to_vec();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), ALL_EVENT_NAMES.len());
    assert_eq!(EVENT_COMMANDS.len(), ALL_EVENT_NAMES.len());
    assert_eq!(EVENT_HUD_STATUS, "hud:status");
    assert_eq!(
        EVENT_BIG_PICTURE_ENTER_REQUESTED,
        "bigPicture:enter-requested"
    );
}

#[test]
fn main_registra_todos_os_comandos_de_eventos() {
    let main_source = include_str!("main.rs");
    assert!(main_source.contains("mod events;"));
    for command in EVENT_COMMANDS {
        let needle = format!("events::{command}");
        assert!(
            main_source.contains(&needle),
            "main.rs não registra {needle}"
        );
    }
}

#[test]
fn emissao_usa_janela_principal_emit_to_e_spawn_blocking() {
    let source = include_str!("events.rs");
    assert!(source.contains("crate::window::main_window(app)"));
    assert!(source.contains("window.emit_to(crate::window::MAIN_WINDOW_LABEL, event, payload)"));
    assert!(!source.contains(".get_webview_window("));
    assert!(source.contains("tauri::async_runtime::spawn_blocking"));
    assert!(source.contains("app.state::<IpcFlowState>().ensure_unlocked()"));
}

#[test]
fn fluxos_reais_publicam_aliases_do_preload() {
    assert!(include_str!("ipc/app.rs").contains("EVENT_APP_STATUS_CHANGED"));
    assert!(include_str!("big_picture.rs").contains("EVENT_BIG_PICTURE_ENTER_REQUESTED"));
    assert!(include_str!("first_run.rs").contains("EVENT_FIRST_RUN_PROGRESS"));
    let system = include_str!("ipc/system/mod.rs");
    for alias in [
        "EVENT_SPEEDTEST_PROGRESS",
        "EVENT_HWMON_UPDATE",
        "EVENT_DISPLAY_CHANGE_REVERTED",
        "EVENT_WINGET_UPGRADE_PROGRESS",
        "EVENT_BENCHMARK_PROGRESS",
        "EVENT_HUD_STATUS",
    ] {
        assert!(system.contains(alias), "ipc/system não publica {alias}");
    }
    let overlay = include_str!("hud/overlay.rs");
    assert!(overlay.contains("EVENT_HUD_UPDATE"));
    assert!(overlay.contains("EVENT_HUD_STATUS"));
}

#[test]
fn payloads_tipados_serializam_em_camel_case() {
    let status = serde_json::to_value(AppStatusChangedEvent {
        app_id: ABSOLEM_APP_ID_FOR_TEST.to_owned(),
        status: crate::absolem::AppStatus::Running,
    })
    .unwrap();
    assert_eq!(status, json!({ "appId": "absolem", "status": "running" }));

    let winget = serde_json::to_value(WingetUpgradeProgressEvent {
        id: "App.Id".to_owned(),
        percent: None,
        phase: "starting".to_owned(),
        elapsed_ms: 0,
    })
    .unwrap();
    assert_eq!(
        winget,
        json!({ "id": "App.Id", "percent": null, "phase": "starting", "elapsedMs": 0 })
    );

    let bench = serde_json::to_value(BenchmarkProgressEvent {
        phase: "single".to_owned(),
        test_id: "cpu".to_owned(),
        test_label: "CPU".to_owned(),
        test_index: 1,
        test_count: 2,
        percent: 50.0,
    })
    .unwrap();
    assert_eq!(
        bench,
        json!({
            "phase": "single",
            "testId": "cpu",
            "testLabel": "CPU",
            "testIndex": 1,
            "testCount": 2,
            "percent": 50.0
        })
    );
}

const ABSOLEM_APP_ID_FOR_TEST: &str = "absolem";

#[test]
fn validate_app_status_changed_aceita_e_rejeita() {
    assert_valid(
        validate_app_status_changed,
        json!({ "appId": "absolem", "status": "running" }),
    );
    for status in ["running", "stopped", "error"] {
        assert_valid(
            validate_app_status_changed,
            json!({ "appId": "absolem", "status": status }),
        );
    }
    assert_invalid(
        validate_app_status_changed,
        json!({ "appId": "absolem", "status": "desconhecido" }),
    );
    assert_invalid(validate_app_status_changed, json!({ "status": "running" }));
    assert_invalid(
        validate_app_status_changed,
        json!({ "appId": "absolem", "status": "running", "extra": 1 }),
    );
    assert_invalid(
        validate_app_status_changed,
        json!({ "appId": "", "status": "running" }),
    );
}

#[test]
fn validate_app_output_aceita_e_rejeita() {
    assert_valid(
        validate_app_output,
        json!({ "appId": "absolem", "data": "linha\n" }),
    );
    assert_valid(
        validate_app_output,
        json!({ "appId": "absolem", "data": "" }),
    );
    assert_invalid(
        validate_app_output,
        json!({ "appId": "absolem", "data": 123 }),
    );
    assert_invalid(validate_app_output, json!({ "appId": "absolem" }));
    let grande = "x".repeat(16 * 1024 + 1);
    assert_invalid(
        validate_app_output,
        json!({ "appId": "absolem", "data": grande }),
    );
}

#[test]
fn validate_chat_display_request_aceita_e_rejeita() {
    assert_valid(
        validate_chat_display_request,
        json!({
            "requestId": "pedido-1",
            "sources": [{ "id": "tela-1" }],
            "audioAvailable": true
        }),
    );
    assert_invalid(
        validate_chat_display_request,
        json!({ "requestId": "pedido-1", "sources": [], "audioAvailable": "sim" }),
    );
    assert_invalid(
        validate_chat_display_request,
        json!({ "requestId": "pedido-1", "audioAvailable": false }),
    );
    let sources: Vec<Value> = (0..51).map(|index| json!({ "id": index })).collect();
    assert_invalid(
        validate_chat_display_request,
        json!({ "requestId": "pedido-1", "sources": sources, "audioAvailable": true }),
    );
    assert_invalid(
        validate_chat_display_request,
        json!({ "requestId": "pedido-1", "sources": ["texto"], "audioAvailable": true }),
    );
}

#[test]
fn validate_chat_unread_e_whatsapp_unread() {
    assert_valid(
        validate_chat_unread,
        json!({ "count": 3, "hasUnread": true }),
    );
    assert_invalid(
        validate_chat_unread,
        json!({ "count": 1000, "hasUnread": true }),
    );
    assert_invalid(
        validate_chat_unread,
        json!({ "count": -1, "hasUnread": true }),
    );
    assert_invalid(validate_chat_unread, json!({ "count": 1 }));

    assert_valid(
        validate_chat_whatsapp_unread,
        json!({ "count": 2, "hasUnread": true, "increased": true, "focused": false }),
    );
    assert_invalid(
        validate_chat_whatsapp_unread,
        json!({ "count": 2, "hasUnread": true, "increased": true }),
    );
    assert_invalid(
        validate_chat_whatsapp_unread,
        json!({ "count": 2, "hasUnread": "true", "increased": true, "focused": false }),
    );
}

#[test]
fn validate_saude_windows_progress_aceita_e_rejeita() {
    assert_valid(
        validate_saude_windows_progress,
        json!({
            "supported": true,
            "running": true,
            "stage": "dism-checkhealth",
            "percent": null,
            "elapsedMs": 1200,
            "cancelRequested": false,
            "lastResult": null,
            "logPath": null
        }),
    );
    assert_invalid(
        validate_saude_windows_progress,
        json!({ "supported": true, "running": true, "cancelRequested": false }),
    );
    assert_invalid(
        validate_saude_windows_progress,
        json!({
            "supported": true,
            "running": true,
            "stage": "sfc",
            "cancelRequested": false,
            "percent": 150
        }),
    );
    assert_invalid(
        validate_saude_windows_progress,
        json!({
            "supported": true,
            "running": true,
            "stage": "sfc",
            "cancelRequested": false,
            "lastResult": "x"
        }),
    );
}

#[test]
fn validate_saude_open_aceita_e_rejeita() {
    assert_valid(validate_saude_open, json!({ "section": "visao" }));
    assert_valid(validate_saude_open, json!({ "section": "discos" }));
    assert_invalid(validate_saude_open, json!({ "section": "outra" }));
    assert_invalid(validate_saude_open, json!({}));
}

#[test]
fn validate_analise_espaco_progress_aceita_e_rejeita() {
    let valid = json!({
        "runId": "run-1",
        "entradas": 10,
        "pastas": 2,
        "arquivos": 8,
        "bytes": 4096,
        "semAcesso": 0,
        "pastasIgnoradas": 0,
        "symlinksIgnorados": 0,
        "decorridoMs": 150,
        "limites": { "tempo": false, "entradas": false, "profundidade": false }
    });
    assert_valid(validate_analise_espaco_progress, valid.clone());
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("runId");
    assert_invalid(validate_analise_espaco_progress, missing);
    let mut negative = valid.clone();
    negative["entradas"] = json!(-1);
    assert_invalid(validate_analise_espaco_progress, negative);
    let mut limits = valid;
    limits["limites"] = json!({ "tempo": true, "entradas": true });
    assert_invalid(validate_analise_espaco_progress, limits);
}

#[test]
fn validate_winget_upgrade_progress_aceita_e_rejeita() {
    assert_valid(
        validate_winget_upgrade_progress,
        json!({ "id": "App.Id", "percent": null, "phase": "starting", "elapsedMs": 0 }),
    );
    assert_valid(
        validate_winget_upgrade_progress,
        json!({ "id": "App.Id", "percent": 42.5, "phase": "working", "elapsedMs": 10 }),
    );
    assert_invalid(
        validate_winget_upgrade_progress,
        json!({ "id": "App.Id", "percent": null, "phase": "pausado", "elapsedMs": 0 }),
    );
    assert_invalid(
        validate_winget_upgrade_progress,
        json!({ "id": "App.Id", "percent": 120, "phase": "done", "elapsedMs": 0 }),
    );
    assert_invalid(
        validate_winget_upgrade_progress,
        json!({ "id": "", "percent": null, "phase": "done", "elapsedMs": 0 }),
    );
}

#[test]
fn validate_speedtest_progress_aceita_e_rejeita() {
    assert_valid(
        validate_speedtest_progress,
        json!({
            "phase": "download",
            "bytes": 1000,
            "totalMs": 5000,
            "percent": 20,
            "mbps": null,
            "elapsedMs": 1000
        }),
    );
    assert_valid(
        validate_speedtest_progress,
        json!({
            "phase": "upload",
            "bytes": 100,
            "totalMs": 4000,
            "percent": 100,
            "mbps": 32.5,
            "elapsedMs": 4000
        }),
    );
    assert_invalid(
        validate_speedtest_progress,
        json!({
            "phase": "latency",
            "bytes": 1000,
            "totalMs": 5000,
            "percent": 20,
            "mbps": null,
            "elapsedMs": 1000
        }),
    );
    assert_invalid(
        validate_speedtest_progress,
        json!({
            "phase": "download",
            "bytes": 1000,
            "totalMs": 5000,
            "percent": 120,
            "mbps": null,
            "elapsedMs": 1000
        }),
    );
    assert_invalid(validate_speedtest_progress, json!({ "phase": "download" }));
}

#[test]
fn validate_hwmon_update_aceita_e_rejeita() {
    let mut valid = json!({
        "capturedAt": "2026-12-18T00:00:00.000Z",
        "ramUsedPercent": 42.5,
        "ramUsedBytes": 1024,
        "ramTotalBytes": 2048,
        "cpuModel": "CPU",
        "processes": [{ "pid": 1 }],
        "sensorsInstalled": false
    });
    assert_valid(validate_hwmon_update, valid.clone());
    valid["ramUsedPercent"] = json!(150);
    assert_invalid(validate_hwmon_update, valid);
    assert_invalid(
        validate_hwmon_update,
        json!({
            "capturedAt": "2026-12-18T00:00:00.000Z",
            "ramUsedPercent": 10,
            "ramUsedBytes": 1,
            "ramTotalBytes": 2,
            "desconhecido": true
        }),
    );
    assert_invalid(
        validate_hwmon_update,
        json!({
            "capturedAt": "2026-12-18T00:00:00.000Z",
            "ramUsedPercent": 10,
            "ramUsedBytes": 1,
            "ramTotalBytes": 2,
            "processes": "x"
        }),
    );
}

#[test]
fn validate_display_change_reverted_aceita_e_rejeita() {
    assert_valid(
        validate_display_change_reverted,
        json!({ "changeId": 1, "ok": true }),
    );
    assert_valid(
        validate_display_change_reverted,
        json!({ "changeId": 2, "ok": false, "error": "falha" }),
    );
    assert_invalid(
        validate_display_change_reverted,
        json!({ "changeId": -1, "ok": true }),
    );
    assert_invalid(validate_display_change_reverted, json!({ "changeId": 1 }));
}

#[test]
fn validate_hud_status_aceita_e_rejeita() {
    assert_valid(
        validate_hud_status,
        json!({ "config": { "visible": false }, "registered": true }),
    );
    assert_valid(
        validate_hud_status,
        json!({ "config": {}, "registered": false, "error": "atalho em uso" }),
    );
    assert_invalid(
        validate_hud_status,
        json!({ "config": "x", "registered": true }),
    );
    assert_invalid(validate_hud_status, json!({ "config": {} }));
}

#[test]
fn validate_hud_update_aceita_e_rejeita() {
    assert_valid(
        validate_hud_update,
        json!({
            "reading": { "state": "live" },
            "metrics": { "cpu": 1 },
            "config": { "visible": true },
            "updatedAt": "2026-12-18T00:00:00.000Z"
        }),
    );
    assert_valid(
        validate_hud_update,
        json!({ "snapshot": { "cpu": 1 }, "backgroundOpacity": 60 }),
    );
    assert_invalid(validate_hud_update, json!({ "metrics": {} }));
    assert_invalid(validate_hud_update, json!({ "reading": "x" }));
    assert_invalid(
        validate_hud_update,
        json!({ "reading": {}, "backgroundOpacity": 150 }),
    );
    assert_invalid(
        validate_hud_update,
        json!({ "reading": {}, "updatedAt": 123 }),
    );
}

#[test]
fn validate_focus_changed_aceita_e_rejeita() {
    assert_valid(
        validate_focus_changed,
        json!({ "ativo": false, "sairNoFimDoJogo": true }),
    );
    assert_invalid(validate_focus_changed, json!({ "ativo": true }));
    assert_invalid(
        validate_focus_changed,
        json!({ "ativo": "sim", "sairNoFimDoJogo": true }),
    );
}

#[test]
fn validate_game_suspension_change_aceita_e_rejeita() {
    let base = json!({
        "prefs": { "enabled": false, "notifyOnEnter": false },
        "suspended": false,
        "since": null,
        "gameCount": 0,
        "skipped": { "ram-auto": 0, "saude": 0 },
        "lastSession": null
    });
    assert_valid(validate_game_suspension_change, base.clone());
    assert_valid(
        validate_game_suspension_change,
        json!({
            "prefs": { "enabled": true, "notifyOnEnter": true },
            "suspended": true,
            "since": "2026-12-18T00:00:00.000Z",
            "gameCount": 1,
            "skipped": { "ram-auto": 2, "saude": 1 },
            "lastSession": {
                "startedAt": "2026-12-18T00:00:00.000Z",
                "endedAt": "2026-12-18T01:00:00.000Z",
                "skipped": { "ram-auto": 1, "saude": 0 }
            }
        }),
    );
    let mut empty_since = base.clone();
    empty_since["since"] = json!("");
    assert_invalid(validate_game_suspension_change, empty_since);
    let mut bad_skipped = base.clone();
    bad_skipped["skipped"] = json!({ "ram-auto": -1, "saude": 0 });
    assert_invalid(validate_game_suspension_change, bad_skipped);
    let mut bad_session = base;
    bad_session["lastSession"] = json!({ "startedAt": "x" });
    assert_invalid(validate_game_suspension_change, bad_session);
}

#[test]
fn validate_programas_progress_aceita_e_rejeita() {
    assert_valid(
        validate_programas_progress,
        json!({ "id": "opaco", "phase": "running" }),
    );
    assert_valid(
        validate_programas_progress,
        json!({ "id": "opaco", "phase": "error", "exitCode": 1, "error": "falhou" }),
    );
    assert_invalid(
        validate_programas_progress,
        json!({ "id": "opaco", "phase": "cancelado" }),
    );
    assert_invalid(
        validate_programas_progress,
        json!({ "id": "opaco", "phase": "done", "exitCode": 1.5 }),
    );
}

#[test]
fn validate_uninstall_progress_log_e_complete() {
    assert_valid(
        validate_uninstall_progress,
        json!({ "stepId": "backup", "status": "running", "progress": 10 }),
    );
    assert_valid(
        validate_uninstall_progress,
        json!({ "stepId": "done", "status": "done", "progress": 100, "message": "ok" }),
    );
    assert_invalid(
        validate_uninstall_progress,
        json!({ "stepId": "done", "status": "done", "progress": 150 }),
    );
    assert_invalid(
        validate_uninstall_progress,
        json!({ "stepId": "done", "status": "finalizado", "progress": 100 }),
    );

    assert_valid(validate_uninstall_log, json!("linha de log"));
    assert_valid(validate_uninstall_log, json!(""));
    assert_invalid(validate_uninstall_log, json!(123));
    assert_invalid(validate_uninstall_log, json!("x".repeat(4097)));

    assert_valid(validate_uninstall_complete, json!({ "success": true }));
    assert_valid(
        validate_uninstall_complete,
        json!({
            "success": false,
            "error": "falhou",
            "stage": "spawn",
            "wipeErrors": ["a"],
            "logPath": "C:\\log.txt"
        }),
    );
    assert_invalid(validate_uninstall_complete, json!({ "error": "x" }));
    assert_invalid(
        validate_uninstall_complete,
        json!({ "success": true, "wipeErrors": "x" }),
    );
}

#[test]
fn validate_benchmark_e_stress_progress() {
    assert_valid(
        validate_benchmark_progress,
        json!({
            "phase": "single",
            "testId": "cpu",
            "testLabel": "CPU",
            "testIndex": 1,
            "testCount": 3,
            "percent": 33.3
        }),
    );
    assert_invalid(
        validate_benchmark_progress,
        json!({
            "phase": "triple",
            "testId": "cpu",
            "testLabel": "CPU",
            "testIndex": 1,
            "testCount": 3,
            "percent": 33.3
        }),
    );
    assert_invalid(
        validate_benchmark_progress,
        json!({
            "phase": "single",
            "testId": "cpu",
            "testLabel": "CPU",
            "testIndex": 0,
            "testCount": 3,
            "percent": 33.3
        }),
    );

    assert_valid(
        validate_benchmark_stress_progress,
        json!({ "elapsedMs": 500, "threads": 8, "checksumOk": true }),
    );
    assert_invalid(
        validate_benchmark_stress_progress,
        json!({ "elapsedMs": 500, "threads": 2000, "checksumOk": true }),
    );
    assert_invalid(
        validate_benchmark_stress_progress,
        json!({ "elapsedMs": 500, "threads": 8 }),
    );
}

#[test]
fn validate_first_run_progress_log_e_complete() {
    assert_valid(
        validate_first_run_progress,
        json!({ "stepId": "python", "status": "running", "progress": 25 }),
    );
    assert_valid(
        validate_first_run_progress,
        json!({
            "stepId": "check",
            "status": "done",
            "progress": 100,
            "message": "ok"
        }),
    );
    assert_invalid(
        validate_first_run_progress,
        json!({ "stepId": "python", "status": "finalizado", "progress": 25 }),
    );
    assert_invalid(
        validate_first_run_progress,
        json!({ "stepId": "python", "status": "running", "progress": -1 }),
    );

    assert_valid(validate_first_run_log, json!("[check] ok"));
    assert_invalid(validate_first_run_log, json!(42));

    assert_valid(validate_first_run_complete, json!({ "success": true }));
    assert_valid(
        validate_first_run_complete,
        json!({ "success": false, "error": "falhou" }),
    );
    assert_invalid(validate_first_run_complete, json!({ "error": "x" }));
}

#[test]
fn validate_organizador_changed_aceita_e_rejeita() {
    let valid = json!({
        "tarefas": [],
        "frentes": [],
        "marcos": [],
        "planos": [],
        "revisoesDiarias": [],
        "revisoesSemanais": []
    });
    assert_valid(validate_organizador_changed, valid.clone());
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("tarefas");
    assert_invalid(validate_organizador_changed, missing);
    let mut wrong = valid;
    wrong["frentes"] = json!({});
    assert_invalid(validate_organizador_changed, wrong);
}

#[test]
fn validate_big_picture_enter_requested_aceita_e_rejeita() {
    assert_valid(validate_big_picture_enter_requested, json!({}));
    assert_valid(
        validate_big_picture_enter_requested,
        json!({ "captureDataUrl": null, "captureWidth": null, "captureHeight": null }),
    );
    assert_valid(
        validate_big_picture_enter_requested,
        json!({
            "captureDataUrl": "data:image/png;base64,AA==",
            "captureWidth": 1920,
            "captureHeight": 1080
        }),
    );
    assert_invalid(
        validate_big_picture_enter_requested,
        json!({ "captureDataUrl": "http://exemplo/imagem.png" }),
    );
    assert_invalid(
        validate_big_picture_enter_requested,
        json!({ "captureWidth": -1 }),
    );
    assert_invalid(
        validate_big_picture_enter_requested,
        json!({ "captureHeight": 200000 }),
    );
}
