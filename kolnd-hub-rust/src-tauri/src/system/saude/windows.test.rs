use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kolnd-hub-saude-windows-test-{}-{}-{}",
        name,
        std::process::id(),
        TEMP_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn test_paths(dir: &Path) -> SaudeWindowsPaths {
    saude_windows_paths_in(&dir.join("program-data"), Some(&dir.join("local-app-data")))
}

struct FakeRunner {
    updates: Vec<(SaudeWindowsStage, Option<f64>)>,
    outcome: FollowOutcome,
    gate: Option<Arc<(Mutex<bool>, Condvar)>>,
    started: Arc<Mutex<bool>>,
}

impl SaudeWindowsRunner for FakeRunner {
    fn run(
        &self,
        _run_id: &str,
        _paths: &SaudeWindowsPaths,
        on_update: &(dyn Fn(SaudeWindowsStage, Option<f64>) + Send + Sync),
    ) -> FollowOutcome {
        *self.started.lock().unwrap() = true;
        for (stage, percent) in &self.updates {
            on_update(*stage, *percent);
        }
        if let Some(gate) = &self.gate {
            let (lock, condvar) = &**gate;
            let mut released = lock.lock().unwrap();
            while !*released {
                released = condvar.wait(released).unwrap();
            }
        }
        self.outcome.clone()
    }
}

fn release_gate(gate: &Arc<(Mutex<bool>, Condvar)>) {
    let (lock, condvar) = &**gate;
    *lock.lock().unwrap() = true;
    condvar.notify_all();
}

struct FakeService {
    service: Arc<SaudeWindowsService>,
    events: Arc<Mutex<Vec<SaudeWindowsProgress>>>,
    paths: SaudeWindowsPaths,
    dir: PathBuf,
}

fn build_fake_service(
    name: &str,
    updates: Vec<(SaudeWindowsStage, Option<f64>)>,
    outcome: FollowOutcome,
    gate: Option<Arc<(Mutex<bool>, Condvar)>>,
    supported: bool,
) -> FakeService {
    let dir = temp_dir(name);
    let paths = test_paths(&dir);
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&events);
    let emitter: ProgressEmitter = Arc::new(move |progress| {
        sink.lock().unwrap().push(progress.clone());
    });
    let started = Arc::new(Mutex::new(false));
    let runner = Arc::new(FakeRunner {
        updates,
        outcome,
        gate,
        started,
    });
    let last_path = dir.join("saude").join("windows-last.json");
    let service = Arc::new(SaudeWindowsService::with_parts(
        paths.clone(),
        Some(last_path),
        supported,
        runner,
        emitter,
    ));
    FakeService {
        service,
        events,
        paths,
        dir,
    }
}

#[test]
fn percentual_parser_tolera_idioma_e_limita_100() {
    assert_eq!(parse_percent("Progresso: 50%"), Some(50.0));
    assert_eq!(parse_percent("12,5% concluído"), Some(12.0));
    assert_eq!(parse_percent("12.7 %"), Some(12.0));
    assert_eq!(parse_percent("abc sem numero"), None);
    assert_eq!(parse_percent(""), None);
    assert_eq!(parse_percent("150%"), Some(100.0));
    assert_eq!(parse_percent("1234%"), Some(100.0));
    assert_eq!(parse_percent("0%"), Some(0.0));
    // Última ocorrência da linha (DISM/SFC reescrevem progresso com \r).
    assert_eq!(parse_percent("20%\r75%"), Some(75.0));
    assert_eq!(parse_percent("100% e depois 20%"), Some(20.0));
    assert_eq!(parse_percent("texto 100% completo"), Some(100.0));
    // Percentual com decimal sem inteiro e com espaço antes do %.
    assert_eq!(parse_percent("99.5 %"), Some(99.0));
    assert_eq!(parse_percent("%"), None);
}

#[test]
fn status_file_parse_tolerante_e_valida_campos() {
    let valid =
        r#"{"runId":"abc","stage":"dism-scanhealth","percent":55.6,"done":false,"result":null}"#;
    let parsed = parse_status(valid).unwrap();
    assert_eq!(parsed.run_id, "abc");
    assert_eq!(parsed.stage, SaudeWindowsStage::DismScanHealth);
    assert_eq!(parsed.percent, Some(56.0));
    assert!(!parsed.done);
    assert_eq!(parsed.result, None);

    let done = r#"{"runId":" abc ","stage":"done","percent":100,"done":true,"result":"repaired"}"#;
    let parsed = parse_status(done).unwrap();
    assert_eq!(parsed.run_id, "abc");
    assert_eq!(parsed.stage, SaudeWindowsStage::Done);
    assert!(parsed.done);
    assert_eq!(parsed.result, Some(SaudeWindowsResultStatus::Repaired));

    // done sem resultado válido → inválido.
    assert!(parse_status(r#"{"runId":"a","stage":"done","done":true,"result":null}"#).is_none());
    assert!(parse_status(r#"{"runId":"a","stage":"done","done":true,"result":"x"}"#).is_none());
    // idle é inválido no status.
    assert!(parse_status(r#"{"runId":"a","stage":"idle","done":false}"#).is_none());
    // runId vazio/longo/inválido.
    assert!(parse_status(r#"{"runId":"  ","stage":"sfc"}"#).is_none());
    let long_id = "x".repeat(81);
    assert!(parse_status(&format!(r#"{{"runId":"{long_id}","stage":"sfc"}}"#)).is_none());
    assert!(parse_status("não é json").is_none());
    assert!(parse_status("[1,2]").is_none());
    // Percentual fora de número vira None; não invalida o arquivo.
    let bad_pct = parse_status(r#"{"runId":"a","stage":"sfc","percent":"x"}"#).unwrap();
    assert_eq!(bad_pct.percent, None);
    let clamped = parse_status(r#"{"runId":"a","stage":"sfc","percent":-5}"#).unwrap();
    assert_eq!(clamped.percent, Some(0.0));
}

#[test]
fn classificacao_final_bate_com_o_script_elevado() {
    assert_eq!(classify_result(0, false, 0), SaudeWindowsResultStatus::Ok);
    assert_eq!(
        classify_result(0, false, SFC_REPAIRED_CODE),
        SaudeWindowsResultStatus::Repaired
    );
    assert_eq!(
        classify_result(0, false, SFC_NOT_REPAIRED_CODE),
        SaudeWindowsResultStatus::RepairNeeded
    );
    assert_eq!(
        classify_result(0, false, 9),
        SaudeWindowsResultStatus::Failed
    );
    // 0x800F081F como i32 negativo convertido para u32.
    assert_eq!(
        classify_result(SCAN_CORRUPT_CODE, true, 0),
        SaudeWindowsResultStatus::Repaired
    );
    assert_eq!(
        classify_result(SCAN_CORRUPT_CODE, true, SFC_REPAIRED_CODE),
        SaudeWindowsResultStatus::Repaired
    );
    assert_eq!(
        classify_result(SCAN_CORRUPT_CODE, false, 0),
        SaudeWindowsResultStatus::RepairNeeded
    );
    assert_eq!(
        classify_result(SCAN_CORRUPT_CODE, true, SFC_NOT_REPAIRED_CODE),
        SaudeWindowsResultStatus::RepairNeeded
    );
    assert_eq!(
        classify_result(0x1234, true, 0),
        SaudeWindowsResultStatus::Failed
    );
    assert_eq!(
        SaudeWindowsStage::parse("sfc"),
        Some(SaudeWindowsStage::Sfc)
    );
    assert_eq!(
        SaudeWindowsStage::parse("idle"),
        Some(SaudeWindowsStage::Idle)
    );
    assert_eq!(SaudeWindowsStage::parse("nope"), None);
    assert_eq!(
        SaudeWindowsStage::Done.as_str(),
        "done",
        "estágio serializa em kebab-case"
    );
    assert_eq!(
        serde_json::to_value(SaudeWindowsStage::DismCheckHealth).unwrap(),
        json!("dism-checkhealth")
    );
    assert_eq!(
        serde_json::to_value(SaudeWindowsResultStatus::RepairNeeded).unwrap(),
        json!("repair-needed")
    );
}

#[test]
fn scripts_e_launcher_espelham_o_electron() {
    let options = SaudeWindowsScriptOptions {
        run_id: "run-'x'".to_owned(),
        status_dir: r"C:\ProgramData\Kolnd Hub\saude".to_owned(),
        status_file: r"C:\ProgramData\Kolnd Hub\saude\status.json".to_owned(),
        log_file: r"C:\ProgramData\Kolnd Hub\saude\ultimo.log".to_owned(),
        stop_flag: r"C:\Local\stop.flag".to_owned(),
    };
    let inner = build_inner_script(&options);
    assert!(inner.contains("$runId = 'run-''x'''"));
    assert!(inner.contains("dism-checkhealth"));
    assert!(inner.contains("dism-scanhealth"));
    assert!(inner.contains("dism-restorehealth"));
    assert!(inner.contains("sfc.exe"));
    assert!(inner.contains("Finish \"sfc\" $result"));
    assert!(inner.contains("$sfcRepaired = ($code -eq 1)"));
    assert!(inner.contains("$sfcNotRepaired = ($code -eq 2)"));
    assert!(inner.contains("icacls $dir"));
    assert!(inner.contains("RESULT="));
    assert_eq!(escape_powershell_literal("a'b"), "a''b");

    let encoded = encode_powershell_script(&inner);
    let launcher = build_launcher(&encoded);
    assert!(launcher.contains("-Verb RunAs"));
    assert!(launcher.contains("-EncodedCommand"));
    assert!(launcher.contains(&encoded));
    assert!(launcher.contains("1223"));
    assert!(check_launcher_length(&launcher).is_none());
    let huge = "a".repeat(SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH + 1);
    assert!(check_launcher_length(&huge).is_some());
    assert_eq!(
        check_launcher_length(&"a".repeat(SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH)),
        None
    );
}

#[test]
fn ultimo_resultado_normaliza_e_persiste() {
    let value = json!({
        "status": "ok",
        "stage": "sfc",
        "at": "2026-12-18T12:00:00.000Z",
        "summary": "x".repeat(400)
    });
    let parsed = normalize_last_result(&value).unwrap();
    assert_eq!(parsed.status, SaudeWindowsResultStatus::Ok);
    assert_eq!(parsed.stage, SaudeWindowsStage::Sfc);
    assert_eq!(parsed.summary.chars().count(), SAUDE_WINDOWS_SUMMARY_MAX);
    assert!(normalize_last_result(&json!({ "status": "ok" })).is_none());
    assert!(normalize_last_result(&json!({
        "status": "ok", "stage": "sfc", "at": "curto"
    }))
    .is_none());
    assert!(normalize_last_result(&json!({
        "status": "bad", "stage": "sfc", "at": "2026-12-18T12:00:00.000Z"
    }))
    .is_none());
    // Sem resumo vira string vazia (nunca inventa texto).
    let sem_resumo = normalize_last_result(&json!({
        "status": "failed", "stage": "starting", "at": "2026-12-18T12:00:00.000Z"
    }))
    .unwrap();
    assert_eq!(sem_resumo.summary, "");

    let dir = temp_dir("last");
    let path = dir.join("windows-last.json");
    write_json_atomic(&path, &parsed).unwrap();
    assert_eq!(load_last_result(&path), Some(parsed.clone()));
    fs::write(&path, "lixo").unwrap();
    assert_eq!(load_last_result(&path), None);
    assert_eq!(load_last_result(&dir.join("nao-existe.json")), None);
}

#[test]
fn resumo_pt_br_e_redigido() {
    assert!(summary_for(SaudeWindowsResultStatus::Ok, false).contains("íntegro"));
    assert!(summary_for(SaudeWindowsResultStatus::Repaired, false).contains("reparou"));
    assert!(summary_for(SaudeWindowsResultStatus::RepairNeeded, false).contains("não puderam"));
    assert!(summary_for(SaudeWindowsResultStatus::Failed, false).contains("não foi concluída"));
    assert!(summary_for(SaudeWindowsResultStatus::Cancelled, false).contains("cancelada"));
    assert!(summary_for(SaudeWindowsResultStatus::Ok, true).contains("UAC"));
}

#[test]
fn servico_executa_fake_emite_progresso_e_persiste_resultado() {
    let fake = build_fake_service(
        "ok",
        vec![
            (SaudeWindowsStage::Starting, None),
            (SaudeWindowsStage::DismCheckHealth, Some(10.0)),
            (SaudeWindowsStage::Sfc, Some(100.0)),
        ],
        FollowOutcome {
            result: SaudeWindowsResultStatus::Repaired,
            error: None,
            uac_cancelled: false,
        },
        None,
        true,
    );
    let initial = fake.service.status();
    assert!(initial.supported);
    assert!(!initial.running);
    assert_eq!(initial.stage, SaudeWindowsStage::Idle);
    assert_eq!(initial.last_result, None);
    assert!(initial.log_path.unwrap().ends_with("ultimo.log"));

    let started = fake.service.start();
    assert!(started.supported && started.ok);
    assert_eq!(started.error, None);
    assert!(fake.service.wait_for_idle(3000));

    let status = fake.service.status();
    assert!(!status.running);
    assert_eq!(status.stage, SaudeWindowsStage::Done);
    assert_eq!(status.percent, Some(100.0));
    assert_eq!(status.elapsed_ms, None);
    assert!(!status.cancel_requested);
    let last = status.last_result.unwrap();
    assert_eq!(last.status, SaudeWindowsResultStatus::Repaired);
    assert_eq!(last.stage, SaudeWindowsStage::Sfc);
    assert!(last.at.contains('T'));
    assert!(last.summary.contains("reparou"));

    let persisted = load_last_result(&fake.dir.join("saude").join("windows-last.json")).unwrap();
    assert_eq!(persisted, last);

    let events = fake.events.lock().unwrap().clone();
    assert!(events.len() >= 4);
    assert!(events
        .iter()
        .any(|event| event.stage == SaudeWindowsStage::Sfc && event.percent == Some(100.0)));
    assert!(!events.last().unwrap().running);

    // Depois de concluído pode iniciar de novo.
    assert!(fake.service.start().ok);
    assert!(fake.service.wait_for_idle(3000));
    let _ = fs::remove_dir_all(&fake.dir);
}

#[test]
fn servico_recusa_inicio_concorrente_e_registra_falha() {
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let fake = build_fake_service(
        "busy",
        vec![(SaudeWindowsStage::DismScanHealth, Some(40.0))],
        FollowOutcome::failed("falhou de propósito"),
        Some(Arc::clone(&gate)),
        true,
    );
    assert!(fake.service.start().ok);
    let deadline = Instant::now() + Duration::from_secs(2);
    while fake.service.status().stage != SaudeWindowsStage::DismScanHealth
        && Instant::now() < deadline
    {
        thread::sleep(Duration::from_millis(5));
    }
    let busy = fake.service.start();
    assert!(busy.supported);
    assert!(!busy.ok);
    assert_eq!(
        busy.error.as_deref(),
        Some("Já existe uma verificação em andamento.")
    );
    let running = fake.service.status();
    assert!(running.running);
    assert_eq!(running.stage, SaudeWindowsStage::DismScanHealth);
    assert_eq!(running.percent, Some(40.0));
    assert!(running.elapsed_ms.is_some());

    release_gate(&gate);
    assert!(fake.service.wait_for_idle(3000));
    let status = fake.service.status();
    assert!(!status.running);
    assert_eq!(status.stage, SaudeWindowsStage::Done);
    assert_eq!(status.percent, None, "falha não inventa 100%");
    assert_eq!(status.error.as_deref(), Some("falhou de propósito"));
    assert_eq!(status.cancelled, None);
    assert_eq!(
        status.last_result.unwrap().status,
        SaudeWindowsResultStatus::Failed
    );
    let _ = fs::remove_dir_all(&fake.dir);
}

#[test]
fn servico_nao_suportado_e_cancelamento_entre_etapas() {
    let unsupported = build_fake_service(
        "unsupported",
        vec![],
        FollowOutcome::failed("nao deveria rodar"),
        None,
        false,
    );
    let status = unsupported.service.status();
    assert!(!status.supported);
    assert_eq!(status.log_path, None);
    let result = unsupported.service.start();
    assert!(!result.supported);
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("Windows"));
    let cancel = unsupported.service.cancel();
    assert!(!cancel.ok);
    let _ = fs::remove_dir_all(&unsupported.dir);

    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let fake = build_fake_service(
        "cancel",
        vec![(SaudeWindowsStage::Starting, None)],
        FollowOutcome {
            result: SaudeWindowsResultStatus::Cancelled,
            error: Some("cancelado".to_owned()),
            uac_cancelled: false,
        },
        Some(Arc::clone(&gate)),
        true,
    );
    assert!(fake.service.start().ok);
    let first = fake.service.cancel();
    assert!(first.ok);
    assert_eq!(first.error, None);
    let stop_flag = fake.paths.stop_flag.clone().unwrap();
    assert!(stop_flag.exists());
    assert!(fake.service.status().cancel_requested);
    // Segundo cancelamento já pedido é idempotente.
    assert!(fake.service.cancel().ok);

    release_gate(&gate);
    assert!(fake.service.wait_for_idle(3000));
    release_gate(&gate);
    let _ = fs::remove_dir_all(&fake.dir);

    // Sem stop.flag (sem LOCALAPPDATA) não dá para cancelar.
    let dir = temp_dir("no-stop");
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&events);
    let emitter: ProgressEmitter = Arc::new(move |progress| {
        sink.lock().unwrap().push(progress.clone());
    });
    let gate2 = Arc::new((Mutex::new(false), Condvar::new()));
    let runner = Arc::new(FakeRunner {
        updates: vec![],
        outcome: FollowOutcome {
            result: SaudeWindowsResultStatus::Ok,
            error: None,
            uac_cancelled: false,
        },
        gate: Some(Arc::clone(&gate2)),
        started: Arc::new(Mutex::new(false)),
    });
    let paths = saude_windows_paths_in(&dir.join("program-data"), None);
    let service = Arc::new(SaudeWindowsService::with_parts(
        paths, None, true, runner, emitter,
    ));
    assert!(service.start().ok);
    let cancel = service.cancel();
    assert!(!cancel.ok);
    assert!(cancel.error.unwrap().contains("pasta local"));
    release_gate(&gate2);
    assert!(service.wait_for_idle(3000));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn uac_cancelado_marca_cancelled_e_persiste_resumo() {
    let fake = build_fake_service(
        "uac",
        vec![(SaudeWindowsStage::Starting, None)],
        FollowOutcome {
            result: SaudeWindowsResultStatus::Cancelled,
            error: Some("UAC cancelado".to_owned()),
            uac_cancelled: true,
        },
        None,
        true,
    );
    assert!(fake.service.start().ok);
    assert!(fake.service.wait_for_idle(3000));
    let status = fake.service.status();
    assert_eq!(status.cancelled, Some(true));
    assert_eq!(status.percent, Some(100.0));
    let last = status.last_result.unwrap();
    assert_eq!(last.status, SaudeWindowsResultStatus::Cancelled);
    assert!(last.summary.contains("UAC"));
    let _ = fs::remove_dir_all(&fake.dir);
}

#[test]
fn paths_padrao_derivam_de_programdata_e_localappdata() {
    let paths = saude_windows_paths_in(
        Path::new(r"C:\ProgramData"),
        Some(Path::new(r"C:\Users\X\AppData\Local")),
    );
    assert!(paths.status_file.ends_with("Kolnd Hub/saude/status.json"));
    assert!(paths.log_file.ends_with("Kolnd Hub/saude/ultimo.log"));
    assert!(paths
        .stop_flag
        .unwrap()
        .ends_with("kolnd-hub/saude/stop.flag"));
    let defaults = default_saude_windows_paths();
    assert!(defaults.status_file.ends_with("status.json"));
}
