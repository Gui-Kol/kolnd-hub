use super::*;
use crate::store_schema::parse_iso_timestamp_ms;

fn sample_paths() -> CapturePaths {
    CapturePaths {
        presentmon: Some(PathBuf::from(
            "C:\\Apps\\Kolnd Hub\\fps\\PresentMon-2.6.0-x64.exe",
        )),
        capture_dir: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture"),
        sink: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture\\latest.json"),
        heartbeat: PathBuf::from("C:\\Users\\X\\AppData\\Roaming\\kolnd-hub\\fps\\heartbeat"),
        staged_exe: PathBuf::from(
            "C:\\ProgramData\\Kolnd Hub\\capture\\bin\\PresentMon-2.6.0-x64.exe",
        ),
        staged_script: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture\\agent\\fps-agent.ps1"),
        agent_source: PathBuf::from(
            "C:\\Users\\X\\AppData\\Roaming\\kolnd-hub\\fps\\fps-agent.ps1",
        ),
        stop_flag: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture\\stop.flag"),
        error_file: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture\\agent-error.txt"),
        manifest: PathBuf::from("C:\\ProgramData\\Kolnd Hub\\capture\\manifest.json"),
    }
}

#[test]
fn tap_agrega_csv_do_presentmon_e_gera_sink_schema_2() {
    let mut tap = CsvTap::new();
    assert!(!tap.ingest_line(""));
    assert!(!tap.ingest_line("cabecalho que nao tem as colunas"));
    assert!(!tap.saw_header);
    assert!(tap.ingest_line("Application,ProcessID,msBetweenPresents,msInPresentAPI"));
    assert!(tap.saw_header);
    assert!(tap.ingest_line("jogo.exe,1234,6.94,1.0"));
    assert!(tap.ingest_line("jogo.exe,1234,7.06,0.5"));
    assert!(tap.ingest_line("fundo.exe,99,16.0,1.0"));
    assert!(!tap.ingest_line("jogo.exe,abc,6.0,0"));
    assert!(!tap.ingest_line("jogo.exe,0,6.0,0"));
    assert!(!tap.ingest_line("jogo.exe,1234"));
    assert!(tap.has_rows());

    let payload = tap.build_sink_payload(
        Some(1234),
        Some("jogo.exe"),
        1000,
        "2026-12-17T12:00:00.000Z",
    );
    assert_eq!(payload["schema"], 2);
    assert_eq!(payload["engine"]["name"], "PresentMon");
    assert_eq!(payload["engine"]["version"], PRESENTMON_VERSION);
    assert_eq!(payload["foregroundPid"], 1234);
    assert_eq!(payload["foregroundName"], "jogo.exe");
    assert_eq!(payload["windowMs"], 1000);
    let pids = payload["pids"].as_array().unwrap();
    assert_eq!(pids.len(), 2);
    assert_eq!(pids[0]["pid"], 1234);
    assert_eq!(pids[0]["name"], "jogo.exe");
    assert_eq!(pids[0]["presents"], 2);
    assert!((pids[0]["frametimeMs"].as_f64().unwrap() - 7.0).abs() < 0.001);
    assert_eq!(pids[1]["pid"], 99);
    assert!(!tap.has_rows());
    assert_eq!(tap.lines_in_window, 0);

    // O payload produzido é compreendido pelo parser de leitura (contrato).
    let reading = crate::hud::parse_sink_with_self(
        &payload.to_string(),
        parse_iso_timestamp_ms("2026-12-17T12:00:01.000Z").unwrap(),
        Some(4242),
    );
    assert_eq!(reading.state, "live");
    assert_eq!(reading.process_name.as_deref(), Some("jogo"));
}

#[test]
fn tap_limita_pids_e_lida_com_campos_vazios() {
    let mut tap = CsvTap::new();
    tap.ingest_line("Application,ProcessID,msBetweenPresents");
    for pid in 1..=80 {
        tap.ingest_line(&format!("app{pid}.exe,{pid},10.0"));
    }
    let payload = tap.build_sink_payload(None, None, 1000, "2026-12-17T12:00:00.000Z");
    assert_eq!(payload["pids"].as_array().unwrap().len(), FPS_MAX_PIDS);
    assert!(payload["foregroundPid"].is_null());
    // Linhas acima do teto por janela são ignoradas.
    let mut capped = CsvTap::new();
    capped.ingest_line("Application,ProcessID,msBetweenPresents");
    capped.lines_in_window = FPS_MAX_LINES_PER_WINDOW;
    assert!(!capped.ingest_line("jogo.exe,5,10.0"));
}

#[test]
fn tap_usa_nome_padrao_quando_aplicacao_vem_vazia() {
    let mut tap = CsvTap::new();
    tap.ingest_line("\"Application\",\"ProcessID\",\"msBetweenPresents\"");
    tap.ingest_line("\"\",7,\"12.5\"");
    let payload = tap.build_sink_payload(Some(7), None, 1000, "2026-12-17T12:00:00.000Z");
    assert_eq!(payload["pids"][0]["name"], "Processo");
    assert_eq!(payload["pids"][0]["frametimeMs"], 12.5);
}

#[test]
fn mensagem_de_recusa_reconhece_access_denied_em_pt_e_en() {
    assert!(is_access_denied_message(
        "error: failed to start trace session: access denied."
    ));
    assert!(is_access_denied_message(
        "PresentMon requires administrative privileges"
    ));
    assert!(is_access_denied_message("Acesso negado ao iniciar sessão"));
    assert!(!is_access_denied_message("outro erro qualquer"));
}

#[test]
fn caminhos_de_script_precisam_ser_absolutos_e_seguros() {
    assert!(is_safe_script_path(
        "C:\\ProgramData\\Kolnd Hub\\capture\\latest.json"
    ));
    assert!(is_safe_script_path("\\\\server\\share\\arquivo"));
    assert!(!is_safe_script_path(""));
    assert!(!is_safe_script_path("relativo\\arquivo"));
    assert!(!is_safe_script_path("C:\\pasta\"quebrada"));
    assert!(!is_safe_script_path("C:\\pasta\nlinha"));
    assert!(ps_quote("a'b").contains("a''b"));
}

#[test]
fn supervisor_e_elevacao_incluem_caminhos_hashes_e_sem_aspas_soltas() {
    let paths = sample_paths();
    let script = build_supervisor_script(&paths);
    assert!(script.contains("Add-Type -TypeDefinition $source"));
    assert!(script.contains("KolndFpsTap"));
    assert!(script.contains("PresentMon-2.6.0-x64.exe"));
    assert!(script.contains("latest.json"));
    assert!(script.contains("KolndHubFpsCapture"));
    assert!(script.contains("--v1_metrics"));
    let hash = "A".repeat(64);
    let elevation = build_elevation_script(&paths, &hash);
    assert!(elevation.contains(&hash));
    assert!(elevation.contains(PRESENTMON_SHA256));
    assert!(elevation.contains("icacls.exe"));
    assert!(elevation.contains("Get-FileHash -Algorithm SHA256"));
    assert!(elevation.contains("fps-agent.ps1"));
    assert!(elevation.contains("PresentMon-2.6.0-x64.exe"));
    assert!(elevation.contains("manifest.json"));
    assert!(elevation.contains("Kolnd Hub\\capture"));
    assert!(elevation.contains(&PRESENTMON_SIZE.to_string()));
}

#[test]
fn args_do_motor_usam_sessao_propria_e_stdout() {
    let args = presentmon_args();
    assert!(args.contains(&"--output_stdout"));
    assert!(args.contains(&"--v1_metrics"));
    assert!(args.contains(&"--stop_existing_session"));
    assert!(args.contains(&PRESENTMON_SESSION_NAME));
}

#[test]
fn ativacao_sem_motor_falha_sem_uac() {
    let mut paths = sample_paths();
    paths.presentmon = None;
    let activation = activate_capture(&paths);
    assert!(!activation.ok);
    assert!(!activation.cancelled);
    assert!(activation.error.unwrap().contains("não encontrado"));
    let cancelled = CaptureActivation::cancelled();
    assert!(cancelled.cancelled && cancelled.error.is_some());
    let failed = CaptureActivation::failed("x");
    assert!(!failed.ok && !failed.cancelled);
    assert_eq!(
        super::activation_state_for(&CaptureActivation::ok()),
        super::CaptureActivationState::Active
    );
    assert_eq!(
        super::activation_state_for(&cancelled),
        super::CaptureActivationState::Cancelled
    );
    assert_eq!(
        super::activation_state_for(&failed),
        super::CaptureActivationState::Failed
    );
    assert_eq!(
        super::CaptureActivationState::default(),
        super::CaptureActivationState::Idle
    );
    let json = serde_json::to_string(&super::CaptureActivationState::InProgress).unwrap();
    assert_eq!(json, "\"inProgress\"");
}

#[test]
fn ativacao_com_motor_invalido_recusa_sem_elevar() {
    let mut paths = sample_paths();
    let dir = std::env::temp_dir().join(format!("kolnd-fps-act-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let fake = dir.join("PresentMon-2.6.0-x64.exe");
    fs::write(&fake, b"nao e o motor").unwrap();
    paths.presentmon = Some(fake);
    let activation = activate_capture(&paths);
    assert!(!activation.ok);
    assert!(activation.error.unwrap().contains("corrompido"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn janelas_do_tap_alimentam_historico_de_fps_e_frametime() {
    let mut tap = CsvTap::new();
    assert!(tap.ingest_line("Application,ProcessID,msBetweenPresents"));
    // Janela lenta (~100 FPS, 10 ms) e depois rápida (~200 FPS, 5 ms): cada
    // uma gera uma leitura `live` consumida pelo histórico do overlay
    // (1% Low FPS e sparkline de frametime).
    assert!(tap.ingest_line("jogo.exe,1234,10.0"));
    let slow_payload = tap.build_sink_payload(
        Some(1234),
        Some("jogo.exe"),
        1000,
        "2026-12-17T12:00:00.000Z",
    );
    let slow_now = parse_iso_timestamp_ms("2026-12-17T12:00:01.000Z").unwrap();
    let slow = crate::hud::parse_sink_with_self(&slow_payload.to_string(), slow_now, None);
    assert_eq!(slow.state, "live");
    let slow_fps = slow.fps.expect("fps live para histórico do 1% Low");
    let slow_frametime = slow.frametime_ms.expect("frametime live para o sparkline");
    assert!((slow_fps - 100.0).abs() < 0.01);
    assert!((slow_frametime - 10.0).abs() < 0.001);

    assert!(tap.ingest_line("jogo.exe,1234,5.0"));
    let fast_payload = tap.build_sink_payload(
        Some(1234),
        Some("jogo.exe"),
        1000,
        "2026-12-17T12:00:01.000Z",
    );
    let fast_now = parse_iso_timestamp_ms("2026-12-17T12:00:02.000Z").unwrap();
    let fast = crate::hud::parse_sink_with_self(&fast_payload.to_string(), fast_now, None);
    assert_eq!(fast.state, "live");
    let fast_fps = fast.fps.expect("fps live na segunda janela");
    let fast_frametime = fast.frametime_ms.expect("frametime live na segunda janela");
    assert!(fast_fps > slow_fps);
    assert!(fast_frametime < slow_frametime);
}

#[test]
fn sink_atomico_grava_e_substitui_arquivo() {
    let dir = std::env::temp_dir().join(format!("kolnd-fps-sink-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let sink = dir.join("latest.json");
    assert!(write_sink_atomic(&sink, "{\"schema\":2}"));
    assert_eq!(fs::read_to_string(&sink).unwrap(), "{\"schema\":2}");
    assert!(write_sink_atomic(&sink, "{\"schema\":2,\"x\":1}"));
    assert_eq!(fs::read_to_string(&sink).unwrap(), "{\"schema\":2,\"x\":1}");
    let _ = fs::remove_dir_all(&dir);
}
