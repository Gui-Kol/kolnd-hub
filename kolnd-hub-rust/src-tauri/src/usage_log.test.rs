//! Testes co-localizados do registro de uso local (Task 14).

use super::*;
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-usage-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn day() -> LocalDateTime {
    LocalDateTime::new(2026, 11, 25)
}

fn event_at(kind: UsageEventType, input: UsageEventInput, date: LocalDateTime) -> UsageEvent {
    build_usage_event_at(kind, input, date.unix_ms_utc())
}

#[test]
fn date_key_e_nome_do_arquivo_sao_estritos() {
    assert_eq!(day().date_key(), "2026-11-25");
    assert!(is_date_key("2026-11-25"));
    assert!(!is_date_key("2026-02-30"));
    assert!(!is_date_key("25-11-2026"));
    assert!(!is_date_key("2026-11-25T00:00:00Z"));

    assert!(is_usage_file_name("usage-2026-11-25.jsonl"));
    assert!(!is_usage_file_name("usage-2026-11-25.log"));
    assert!(!is_usage_file_name("usage-25-11-2026.jsonl"));
    assert!(!is_usage_file_name("usage-2026-11-25.jsonl.1"));
    assert!(!is_usage_file_name("kolnd-hub.log"));
    assert!(!is_usage_file_name("usage-2026-13-01.jsonl"));
}

#[test]
fn event_type_page_action_e_prefs_normalizam_por_allowlist() {
    assert_eq!(
        UsageEventType::parse("session-start"),
        Some(UsageEventType::SessionStart)
    );
    assert_eq!(
        UsageEventType::parse("page-view"),
        Some(UsageEventType::PageView)
    );
    assert_eq!(
        UsageEventType::parse("game-launch"),
        Some(UsageEventType::GameLaunch)
    );
    assert_eq!(UsageEventType::parse("desconhecido"), None);
    assert_eq!(UsageEventType::SessionEnd.as_str(), "session-end");

    assert_eq!(
        UsagePage::parse("inicializacao"),
        Some(UsagePage::Inicializacao)
    );
    assert_eq!(UsagePage::parse("admin"), None);
    assert_eq!(
        UsageAction::parse("config-export"),
        Some(UsageAction::ConfigExport)
    );
    assert_eq!(UsageAction::parse("wipe"), None);

    assert_eq!(normalize_retention_days(7), 7);
    assert_eq!(normalize_retention_days(30), 30);
    assert_eq!(normalize_retention_days(90), 90);
    assert_eq!(normalize_retention_days(14), USAGE_RETENTION_DEFAULT);
    assert!(is_valid_retention_days(90));
    assert!(!is_valid_retention_days(0));

    let prefs = normalize_usage_log_prefs(&json!({ "enabled": false, "retentionDays": 90 }));
    assert_eq!(
        prefs,
        UsageLogPrefs {
            enabled: false,
            retention_days: 90
        }
    );
    let fallback = normalize_usage_log_prefs(&json!({ "enabled": "sim", "retentionDays": 400 }));
    assert_eq!(fallback, UsageLogPrefs::default());
    assert_eq!(
        serde_json::to_value(UsageLogPrefs::default()).unwrap(),
        json!({ "enabled": true, "retentionDays": 30 })
    );
}

#[test]
fn normalize_usage_event_descarta_campos_desconhecidos_e_sensiveis() {
    let value = json!({
        "ts": "2026-11-25T12:34:56.789Z",
        "type": "page-view",
        "page": "settings",
        "sessionId": "  sessão\n1  ",
        "command": "powershell -Command segredo",
        "exePath": "C:\\Users\\Fulano\\jogo.exe",
        "url": "https://exemplo.invalido/token=abc",
        "ip": "192.168.0.10",
        "windowTitle": "Título privado",
        "extra": { "qualquer": true }
    });
    let event = normalize_usage_event_value(&value).expect("evento válido");
    assert_eq!(event.ts, "2026-11-25T12:34:56.789Z");
    assert_eq!(event.kind, UsageEventType::PageView);
    assert_eq!(event.page, Some(UsagePage::Settings));
    assert_eq!(event.session_id.as_deref(), Some("sessão 1"));

    let serialized = serde_json::to_value(&event).unwrap();
    let object = serialized.as_object().unwrap();
    for forbidden in ["command", "exePath", "url", "ip", "windowTitle", "extra"] {
        assert!(
            !object.contains_key(forbidden),
            "campo {forbidden} não pode existir"
        );
    }
    assert_eq!(object.get("type"), Some(&json!("page-view")));
    assert_eq!(object.get("page"), Some(&json!("settings")));
}

#[test]
fn normalize_usage_event_rejeita_lixo_e_limita_duracao() {
    assert!(normalize_usage_event_value(&json!(null)).is_none());
    assert!(normalize_usage_event_value(&json!({ "type": "page-view", "ts": "x" })).is_none());
    assert!(normalize_usage_event_value(
        &json!({ "type": "tipo-invalido", "ts": "2026-11-25T12:00:00Z" })
    )
    .is_none());
    assert!(normalize_usage_event_value(
        &json!({ "type": "session-start", "ts": "2026-11-25T12:00:00Z", "page": "admin" })
    )
    .unwrap()
    .page
    .is_none());

    let negative = normalize_usage_event_value(&json!({
        "type": "session-end",
        "ts": "2026-11-25T12:00:00Z",
        "durationSeconds": -12.7
    }))
    .unwrap();
    assert_eq!(negative.duration_seconds, Some(0));

    let huge = normalize_usage_event_value(&json!({
        "type": "session-end",
        "ts": "2026-11-25T12:00:00Z",
        "durationSeconds": 9_999_999_999.0
    }))
    .unwrap();
    assert_eq!(huge.duration_seconds, Some(MAX_DURATION_SECONDS));

    let fractional = normalize_usage_event_value(&json!({
        "type": "session-end",
        "ts": "2026-11-25T12:00:00Z",
        "durationSeconds": 12.9
    }))
    .unwrap();
    assert_eq!(fractional.duration_seconds, Some(12));
}

#[test]
fn build_usage_event_limita_textos_e_duracao() {
    let long_name = "A".repeat(MAX_NAME_LENGTH + 20);
    let event = build_usage_event_at(
        UsageEventType::AppLaunch,
        UsageEventInput {
            app_id: Some("app-1".to_owned()),
            name: Some(long_name),
            duration_seconds: Some(MAX_DURATION_SECONDS + 10),
            ..UsageEventInput::default()
        },
        0,
    );
    assert_eq!(event.ts, "1970-01-01T00:00:00.000Z");
    assert_eq!(event.name.as_deref().map(str::len), Some(MAX_NAME_LENGTH));
    assert_eq!(event.duration_seconds, Some(MAX_DURATION_SECONDS));
    assert_eq!(event.app_id.as_deref(), Some("app-1"));
}

#[test]
fn append_grava_jsonl_do_dia_e_respeita_enabled() {
    let dir = temp_dir("append");
    let mut runtime = UsageLogRuntime::default();
    let event = event_at(
        UsageEventType::PageView,
        UsageEventInput {
            page: Some(UsagePage::Settings),
            ..UsageEventInput::default()
        },
        day(),
    );
    assert!(append_usage_event_in(
        &dir,
        &event,
        day(),
        UsageLogPrefs::default(),
        &mut runtime
    ));
    let file = dir.join("usage-2026-11-25.jsonl");
    let text = fs::read_to_string(&file).expect("arquivo do dia");
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 1);
    let parsed: Value = serde_json::from_str(lines[0]).unwrap();
    assert_eq!(parsed["type"], json!("page-view"));
    assert_eq!(parsed["page"], json!("settings"));
    assert!(runtime.last_pruned_day_key.as_deref() == Some("2026-11-25"));

    // Desligado por preferência: não grava nem devolve sucesso.
    let disabled = UsageLogPrefs {
        enabled: false,
        retention_days: 30,
    };
    let event2 = event_at(
        UsageEventType::PageView,
        UsageEventInput {
            page: Some(UsagePage::Chat),
            ..UsageEventInput::default()
        },
        day(),
    );
    assert!(!append_usage_event_in(
        &dir,
        &event2,
        day(),
        disabled,
        &mut runtime
    ));
    assert_eq!(fs::read_to_string(&file).unwrap().lines().count(), 1);

    // Evento inválido (ts lixo) é recusado sem gravar.
    let invalid = UsageEvent {
        ts: "lixo".to_owned(),
        kind: UsageEventType::SessionStart,
        session_id: None,
        page: None,
        app_id: None,
        name: None,
        game_id: None,
        version: None,
        action: None,
        duration_seconds: None,
    };
    assert!(!append_usage_event_in(
        &dir,
        &invalid,
        day(),
        UsageLogPrefs::default(),
        &mut runtime
    ));
    assert_eq!(fs::read_to_string(&file).unwrap().lines().count(), 1);
}

#[test]
fn falha_de_disco_no_uso_log_nao_derruba() {
    let dir = temp_dir("disk-fail");
    // Um arquivo comum no lugar do diretório: create_dir_all falha.
    let blocked = dir.join("nao-e-pasta");
    fs::write(&blocked, b"x").unwrap();
    let mut runtime = UsageLogRuntime::default();
    let event = event_at(
        UsageEventType::SessionStart,
        UsageEventInput {
            session_id: Some("s1".to_owned()),
            ..UsageEventInput::default()
        },
        day(),
    );
    assert!(!append_usage_event_in(
        &blocked,
        &event,
        day(),
        UsageLogPrefs::default(),
        &mut runtime
    ));
    // Serviço sem diretório também não grava e não falha.
    let service = UsageLogService::new(None, UsageLogPrefs::default());
    assert!(!service.record(UsageEventType::SessionStart, UsageEventInput::default()));
    assert!(service.read(&UsageReadOptions::default()).is_empty());
    assert_eq!(
        service.clear(),
        ClearUsageResult {
            success: true,
            removed: 0,
            error: None
        }
    );
}

#[test]
fn poda_respeita_retencao_7_30_90_e_so_apaga_usage_jsonl() {
    let dir = temp_dir("prune");
    for name in [
        "usage-2026-11-24.jsonl",
        "usage-2026-11-19.jsonl",
        "usage-2026-11-18.jsonl",
        "usage-2026-11-10.jsonl",
        "usage-2026-08-01.jsonl",
        "kolnd-hub.log",
        "kolnd-hub.log.1",
        "outro.jsonl",
    ] {
        fs::write(dir.join(name), b"").unwrap();
    }
    // Retenção 7: corte em 2026-11-19 (hoje incluso).
    let removed = prune_usage_files(&dir, day(), 7);
    assert_eq!(removed, 3);
    assert!(!dir.join("usage-2026-11-18.jsonl").exists());
    assert!(!dir.join("usage-2026-11-10.jsonl").exists());
    assert!(!dir.join("usage-2026-08-01.jsonl").exists());
    assert!(dir.join("usage-2026-11-19.jsonl").exists());
    assert!(dir.join("usage-2026-11-24.jsonl").exists());
    assert!(dir.join("kolnd-hub.log").exists());
    assert!(dir.join("kolnd-hub.log.1").exists());
    assert!(dir.join("outro.jsonl").exists());

    // Retenção inválida cai no padrão 30: corte em 2026-10-27.
    let dir30 = temp_dir("prune30");
    fs::write(dir30.join("usage-2026-10-26.jsonl"), b"").unwrap();
    fs::write(dir30.join("usage-2026-10-27.jsonl"), b"").unwrap();
    assert_eq!(prune_usage_files(&dir30, day(), 14), 1);
    assert!(!dir30.join("usage-2026-10-26.jsonl").exists());
    assert!(dir30.join("usage-2026-10-27.jsonl").exists());

    // Retenção 90: corte em 2026-08-28.
    let dir90 = temp_dir("prune90");
    fs::write(dir90.join("usage-2026-08-27.jsonl"), b"").unwrap();
    fs::write(dir90.join("usage-2026-08-28.jsonl"), b"").unwrap();
    assert_eq!(prune_usage_files(&dir90, day(), 90), 1);
    assert!(!dir90.join("usage-2026-08-27.jsonl").exists());
    assert!(dir90.join("usage-2026-08-28.jsonl").exists());

    assert_eq!(retention_cutoff_key(day(), 30), "2026-10-27");
}

#[test]
fn poda_na_troca_de_dia_pelo_servico() {
    let dir = temp_dir("day-change");
    fs::write(dir.join("usage-2026-11-10.jsonl"), b"").unwrap();
    let service = UsageLogService::new(Some(dir.clone()), UsageLogPrefs::default());
    let first = LocalDateTime::new(2026, 11, 24);
    // Primeira gravação do dia 24: corte (30 dias) em 2026-10-26; 11-10 fica.
    assert!(service.record_at(
        UsageEventType::SessionStart,
        UsageEventInput::default(),
        first
    ));
    assert!(dir.join("usage-2026-11-10.jsonl").exists());

    // Troca de dia: novo dia com retenção 7 → 11-10 é podado na gravação.
    service.set_prefs(UsageLogPrefs {
        enabled: true,
        retention_days: 7,
    });
    let second = LocalDateTime::new(2026, 12, 1);
    assert!(service.record_at(
        UsageEventType::SessionStart,
        UsageEventInput::default(),
        second
    ));
    assert!(!dir.join("usage-2026-11-10.jsonl").exists());
    assert!(dir.join("usage-2026-12-01.jsonl").exists());
}

#[test]
fn guarda_de_2mb_pausa_o_arquivo_do_dia() {
    let dir = temp_dir("size-guard");
    let file = dir.join("usage-2026-11-25.jsonl");
    fs::write(&file, "x".repeat(USAGE_MAX_FILE_BYTES as usize)).unwrap();
    let before = fs::metadata(&file).unwrap().len();
    assert_eq!(before, USAGE_MAX_FILE_BYTES);

    let mut runtime = UsageLogRuntime::default();
    let event = event_at(
        UsageEventType::PageView,
        UsageEventInput {
            page: Some(UsagePage::Dashboard),
            ..UsageEventInput::default()
        },
        day(),
    );
    assert!(!append_usage_event_in(
        &dir,
        &event,
        day(),
        UsageLogPrefs::default(),
        &mut runtime
    ));
    assert_eq!(fs::metadata(&file).unwrap().len(), before);
    assert_eq!(
        runtime.size_guard_warned_day_key.as_deref(),
        Some("2026-11-25")
    );
}

#[test]
fn clear_apaga_so_arquivos_usage_e_mantem_log() {
    let dir = temp_dir("clear");
    fs::write(dir.join("usage-2026-11-24.jsonl"), b"{}\n").unwrap();
    fs::write(dir.join("usage-2026-11-25.jsonl"), b"{}\n").unwrap();
    fs::write(dir.join("kolnd-hub.log"), b"log").unwrap();
    fs::write(dir.join("kolnd-hub.log.1"), b"log").unwrap();
    fs::write(dir.join("outro.jsonl"), b"x").unwrap();

    let result = clear_usage_files_in(&dir);
    assert_eq!(
        result,
        ClearUsageResult {
            success: true,
            removed: 2,
            error: None
        }
    );
    assert!(!dir.join("usage-2026-11-24.jsonl").exists());
    assert!(!dir.join("usage-2026-11-25.jsonl").exists());
    assert!(dir.join("kolnd-hub.log").exists());
    assert!(dir.join("kolnd-hub.log.1").exists());
    assert!(dir.join("outro.jsonl").exists());

    // Diretório inexistente: sucesso com 0 removidos.
    let missing = dir.join("nao-existe");
    assert_eq!(
        clear_usage_files_in(&missing),
        ClearUsageResult {
            success: true,
            removed: 0,
            error: None
        }
    );
}

#[test]
fn read_filtra_por_periodo_tipo_pagina_e_limite_ignorando_linhas_corrompidas() {
    let dir = temp_dir("read");
    let day_a = LocalDateTime::new(2026, 11, 24);
    let day_b = LocalDateTime::new(2026, 11, 25);
    let events_a = [
        event_at(
            UsageEventType::PageView,
            UsageEventInput {
                page: Some(UsagePage::Chat),
                ..UsageEventInput::default()
            },
            day_a,
        ),
        event_at(
            UsageEventType::AppLaunch,
            UsageEventInput {
                app_id: Some("app-1".to_owned()),
                name: Some("App Um".to_owned()),
                ..UsageEventInput::default()
            },
            day_a,
        ),
    ];
    let events_b = [event_at(
        UsageEventType::PageView,
        UsageEventInput {
            page: Some(UsagePage::Settings),
            ..UsageEventInput::default()
        },
        day_b,
    )];

    let mut text_a = String::new();
    for event in &events_a {
        text_a.push_str(&serde_json::to_string(event).unwrap());
        text_a.push('\n');
    }
    text_a.push_str("linha corrompida\n");
    text_a.push_str("{\"type\":\"page-view\"}\n");
    fs::write(dir.join("usage-2026-11-24.jsonl"), text_a).unwrap();
    let text_b = format!("{}\n", serde_json::to_string(&events_b[0]).unwrap());
    fs::write(dir.join("usage-2026-11-25.jsonl"), text_b).unwrap();
    // Arquivo fora do padrão é ignorado.
    fs::write(dir.join("outro.jsonl"), "{\"qualquer\":1}\n").unwrap();

    let all = read_usage_events_in(&dir, &UsageReadOptions::default());
    assert_eq!(all.len(), 3);
    // Mais recente primeiro.
    assert_eq!(all[0].page, Some(UsagePage::Settings));
    assert_eq!(all[0].ts, "2026-11-25T00:00:00.000Z");
    assert_eq!(all[1].ts, "2026-11-24T00:00:00.000Z");

    let only_24 = read_usage_events_in(
        &dir,
        &UsageReadOptions {
            from: Some("2026-11-24".to_owned()),
            to: Some("2026-11-24".to_owned()),
            ..UsageReadOptions::default()
        },
    );
    assert_eq!(only_24.len(), 2);

    let only_pages = read_usage_events_in(
        &dir,
        &UsageReadOptions {
            kind: Some(UsageEventType::PageView),
            ..UsageReadOptions::default()
        },
    );
    assert_eq!(only_pages.len(), 2);
    let only_settings = read_usage_events_in(
        &dir,
        &UsageReadOptions {
            page: Some(UsagePage::Settings),
            ..UsageReadOptions::default()
        },
    );
    assert_eq!(only_settings.len(), 1);

    let limited = read_usage_events_in(
        &dir,
        &UsageReadOptions {
            limit: Some(1),
            ..UsageReadOptions::default()
        },
    );
    assert_eq!(limited.len(), 1);
    assert_eq!(limited[0].page, Some(UsagePage::Settings));
}

#[test]
fn summarize_agrega_sessoes_apps_jogos_paginas_e_dias() {
    let day24 = LocalDateTime::new(2026, 11, 24);
    let day25 = LocalDateTime::new(2026, 11, 25);
    let events = vec![
        event_at(
            UsageEventType::SessionStart,
            UsageEventInput {
                session_id: Some("s1".to_owned()),
                version: Some("1.5.0".to_owned()),
                ..UsageEventInput::default()
            },
            day24,
        ),
        event_at(
            UsageEventType::SessionEnd,
            UsageEventInput {
                session_id: Some("s1".to_owned()),
                duration_seconds: Some(120),
                ..UsageEventInput::default()
            },
            day24,
        ),
        event_at(
            UsageEventType::PageView,
            UsageEventInput {
                page: Some(UsagePage::Settings),
                ..UsageEventInput::default()
            },
            day25,
        ),
        event_at(
            UsageEventType::PageView,
            UsageEventInput {
                page: Some(UsagePage::Settings),
                ..UsageEventInput::default()
            },
            day25,
        ),
        event_at(
            UsageEventType::AppLaunch,
            UsageEventInput {
                app_id: Some("app-1".to_owned()),
                name: Some("App Um".to_owned()),
                ..UsageEventInput::default()
            },
            day25,
        ),
        event_at(
            UsageEventType::AppLaunch,
            UsageEventInput {
                app_id: Some("app-1".to_owned()),
                name: Some("App Um".to_owned()),
                ..UsageEventInput::default()
            },
            day25,
        ),
        event_at(
            UsageEventType::GameLaunch,
            UsageEventInput {
                game_id: Some("g1".to_owned()),
                name: Some("Jogo".to_owned()),
                ..UsageEventInput::default()
            },
            day25,
        ),
    ];
    let summary = summarize_usage(&events);
    assert_eq!(summary.total_sessions, 1);
    assert_eq!(summary.total_seconds, 120);
    assert_eq!(summary.by_day.len(), 2);
    assert_eq!(summary.by_day[0].date, "2026-11-25");
    assert_eq!(summary.by_day[0].events, 5);
    assert_eq!(summary.by_day[1].date, "2026-11-24");
    assert_eq!(summary.by_day[1].seconds, 120);
    assert_eq!(summary.page_views.settings, 2);
    assert_eq!(summary.page_views.chat, 0);
    assert_eq!(summary.top_apps.len(), 1);
    assert_eq!(summary.top_apps[0].id, "app-1");
    assert_eq!(summary.top_apps[0].launches, 2);
    assert_eq!(summary.top_games[0].id, "g1");
}

#[test]
fn csv_escapa_e_json_exporta_com_cabecalho_correto() {
    let event = build_usage_event_at(
        UsageEventType::AppLaunch,
        UsageEventInput {
            session_id: Some("s1".to_owned()),
            app_id: Some("app-1".to_owned()),
            name: Some("App, \"Um\"".to_owned()),
            ..UsageEventInput::default()
        },
        LocalDateTime::new(2026, 11, 25).unix_ms_utc(),
    );
    let csv = usage_to_csv(std::slice::from_ref(&event));
    let mut lines = csv.split("\r\n");
    assert_eq!(lines.next(), Some(USAGE_CSV_HEADER));
    assert!(lines.next().unwrap().contains("\"App, \"\"Um\"\"\""));
    assert!(csv.ends_with("\r\n"));

    let json = export_usage_content(&[event], UsageExportFormat::Json);
    assert!(json.ends_with('\n'));
    let parsed: Vec<Value> = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0]["type"], json!("app-launch"));
    assert_eq!(parsed[0]["appId"], json!("app-1"));
    assert_eq!(
        default_export_name(UsageExportFormat::Csv, day()),
        "kolnd-hub-uso-20261125.csv"
    );
    assert_eq!(
        default_export_name(UsageExportFormat::Json, day()),
        "kolnd-hub-uso-20261125.json"
    );
}

#[test]
fn servico_registra_le_resume_e_sessao_encerra_uma_vez() {
    let dir = temp_dir("service");
    let service = UsageLogService::new(Some(dir.clone()), UsageLogPrefs::default());
    assert!(service.record_at(
        UsageEventType::AppLaunch,
        UsageEventInput {
            app_id: Some("app-1".to_owned()),
            name: Some("App Um".to_owned()),
            ..UsageEventInput::default()
        },
        day()
    ));
    let events = service.read(&UsageReadOptions::default());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].app_id.as_deref(), Some("app-1"));
    assert_eq!(
        service.summary(&UsageReadOptions::default()).top_apps.len(),
        1
    );
    assert!(service
        .export(UsageExportFormat::Csv)
        .starts_with(USAGE_CSV_HEADER));

    // Sessão: um session-start e um único session-end (segunda chamada ignorada).
    let session = UsageSession::start(&service, "1.5.0");
    session.end(&service);
    session.end(&service);
    let events = service.read(&UsageReadOptions::default());
    let starts = events
        .iter()
        .filter(|event| event.kind == UsageEventType::SessionStart)
        .count();
    let ends = events
        .iter()
        .filter(|event| event.kind == UsageEventType::SessionEnd)
        .count();
    assert_eq!(starts, 1);
    assert_eq!(ends, 1);
    assert!(events
        .iter()
        .any(|event| event.kind == UsageEventType::SessionStart
            && event.version.as_deref() == Some("1.5.0")
            && event.session_id.as_deref() == Some(session.id())));
    assert!(session.started_ms() > 0);

    let cleared = service.clear();
    assert!(cleared.success);
    assert!(cleared.removed >= 1);
    assert!(service.read(&UsageReadOptions::default()).is_empty());
}

#[test]
fn logs_dir_in_usa_pasta_esperada() {
    let base = Path::new("C:\\Users\\Exemplo\\AppData\\Roaming");
    assert_eq!(logs_dir_in(base), base.join("kolnd-hub").join("logs"));
}
