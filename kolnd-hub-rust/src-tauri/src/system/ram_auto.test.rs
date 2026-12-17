use super::*;
use serde_json::json;
use std::fs;
use std::sync::atomic::{AtomicU64, AtomicUsize};
use std::sync::mpsc;

struct FakeClock {
    now: AtomicU64,
}

impl FakeClock {
    fn new(start: u64) -> Self {
        Self {
            now: AtomicU64::new(start),
        }
    }
}

impl RamAutoClock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
}

fn ok_result(freed: u64) -> RamOptimizeResult {
    RamOptimizeResult {
        ok: true,
        mode: "trim".to_owned(),
        cancelled: None,
        freed_bytes: freed,
        before_available_bytes: Some(1),
        after_available_bytes: Some(3072),
        trimmed_processes: Some(2),
        skipped: 0,
        errors: 34,
        error: None,
    }
}

fn temp_dir() -> PathBuf {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-hub-ram-auto-test-{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn emit_collector() -> (RamEmitFn, Arc<Mutex<Vec<RamAutoStatus>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&events);
    let emit: RamEmitFn = Arc::new(move |status| {
        sink.lock().unwrap().push(status.clone());
    });
    (emit, events)
}

fn wait_until(mut condition: impl FnMut() -> bool, timeout_ms: u64) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout_ms);
    while std::time::Instant::now() < deadline {
        if condition() {
            return true;
        }
        thread::sleep(Duration::from_millis(5));
    }
    condition()
}

#[test]
fn padrao_ativado_10_min_e_normalizacao_tolerante() {
    let defaults = RamAutoPrefs::default();
    assert!(defaults.enabled);
    assert_eq!(defaults.interval_minutes, 10);
    assert_eq!(normalize_ram_auto_prefs(&json!({})), defaults);
    assert_eq!(normalize_ram_auto_prefs(&json!("lixo")), defaults);
    assert_eq!(
        normalize_ram_auto_prefs(&json!({"enabled": false, "intervalMinutes": 25})),
        RamAutoPrefs {
            enabled: false,
            interval_minutes: 25
        }
    );
    assert_eq!(
        normalize_ram_auto_prefs(&json!({"enabled": "sim", "intervalMinutes": 999})),
        RamAutoPrefs {
            enabled: true,
            interval_minutes: 60
        }
    );
    assert_eq!(
        normalize_ram_auto_interval_minutes(Some(&json!(0))),
        RAM_AUTO_MIN_INTERVAL_MINUTES
    );
    assert_eq!(normalize_ram_auto_interval_minutes(Some(&json!(-5))), 1);
    assert_eq!(normalize_ram_auto_interval_minutes(Some(&json!(61))), 60);
    assert_eq!(normalize_ram_auto_interval_minutes(Some(&json!(10.6))), 11);
    assert_eq!(
        normalize_ram_auto_interval_minutes(Some(&json!("30"))),
        RAM_AUTO_DEFAULT_INTERVAL_MINUTES
    );
    assert_eq!(
        normalize_ram_auto_interval_minutes(None),
        RAM_AUTO_DEFAULT_INTERVAL_MINUTES
    );
    let clamped = normalize_ram_auto_prefs_value(&RamAutoPrefs {
        enabled: false,
        interval_minutes: 500,
    });
    assert_eq!(clamped.interval_minutes, 60);
    assert!(!clamped.enabled);
}

#[test]
fn persistencia_atomica_le_grava_e_tolera_corrupcao() {
    let dir = temp_dir();
    let path = ram_auto_prefs_path_in(&dir);
    assert_eq!(load_ram_auto_prefs(&path), RamAutoPrefs::default());

    let prefs = RamAutoPrefs {
        enabled: false,
        interval_minutes: 25,
    };
    save_ram_auto_prefs(&path, &prefs).unwrap();
    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("\"enabled\": false"));
    assert!(raw.contains("\"intervalMinutes\": 25"));
    assert_eq!(load_ram_auto_prefs(&path), prefs);

    // Sem temporários sobrando.
    let entries: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec![RAM_AUTO_PREFS_FILE.to_owned()]);

    // Conteúdo inválido volta ao padrão.
    fs::write(&path, "{lixo").unwrap();
    assert_eq!(load_ram_auto_prefs(&path), RamAutoPrefs::default());
    // Campos fora da faixa são presos a 1–60 (tolerante).
    fs::write(&path, r#"{"enabled":"sim","intervalMinutes":999}"#).unwrap();
    let tolerant = load_ram_auto_prefs(&path);
    assert!(tolerant.enabled);
    assert_eq!(tolerant.interval_minutes, 60);
    // Gravação normaliza a faixa.
    save_ram_auto_prefs(
        &path,
        &RamAutoPrefs {
            enabled: false,
            interval_minutes: 0,
        },
    )
    .unwrap();
    let saved = load_ram_auto_prefs(&path);
    assert_eq!(saved.interval_minutes, 1);
    assert!(!saved.enabled);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn falha_de_gravacao_retorna_erro_e_nao_altera_estado() {
    let dir = temp_dir();
    let blocker = dir.join("arquivo-bloqueando");
    fs::write(&blocker, "conteudo").unwrap();
    let bad_path = blocker.join("ram-auto.json");
    let clock: Arc<dyn RamAutoClock> = Arc::new(FakeClock::new(1_000_000));
    let (emit, _events) = emit_collector();
    let trim: RamTrimFn = Arc::new(|| ok_result(0));
    let service = RamAutoService::with_file(bad_path, clock, trim, emit);
    let before = service.status();
    assert!(before.enabled);
    assert_eq!(before.interval_minutes, 10);
    let error = service
        .set_prefs(RamAutoPrefs {
            enabled: false,
            interval_minutes: 15,
        })
        .unwrap_err();
    assert_eq!(error, SAVE_ERROR);
    assert_eq!(service.status(), before);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn agendamento_usa_intervalo_relogio_e_reagenda_ao_mudar() {
    let fake = Arc::new(FakeClock::new(1_000_000));
    let clock: Arc<dyn RamAutoClock> = fake;
    let trim: RamTrimFn = Arc::new(|| ok_result(0));
    let (emit, events) = emit_collector();
    let service = RamAutoService::in_memory_with(clock, trim, emit);

    let status = service.status();
    assert!(status.enabled);
    assert_eq!(status.interval_minutes, 10);
    assert_eq!(status.state, "scheduled");
    assert!(!status.running);
    assert_eq!(status.next_run_in_ms, Some(600_000));
    assert_eq!(
        status.next_run_at.as_deref(),
        Some("1970-01-01T00:26:40.000Z")
    );
    assert_eq!(status.last_run_at, None);
    assert_eq!(status.last_ok, None);
    assert_eq!(status.min_interval_minutes, 1);
    assert_eq!(status.max_interval_minutes, 60);
    assert_eq!(status.default_interval_minutes, 10);

    let disabled = service
        .set_prefs(RamAutoPrefs {
            enabled: false,
            interval_minutes: 15,
        })
        .unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.interval_minutes, 15);
    assert_eq!(disabled.state, "disabled");
    assert_eq!(disabled.next_run_at, None);
    assert_eq!(disabled.next_run_in_ms, None);
    assert_eq!(events.lock().unwrap().len(), 1);
    assert_eq!(events.lock().unwrap()[0], disabled);

    let enabled = service
        .set_prefs(RamAutoPrefs {
            enabled: true,
            interval_minutes: 2,
        })
        .unwrap();
    assert_eq!(enabled.state, "scheduled");
    assert_eq!(enabled.next_run_in_ms, Some(120_000));
    assert_eq!(events.lock().unwrap().len(), 2);

    // Mesmo valor não reagenda nem emite de novo.
    let same = service
        .set_prefs(RamAutoPrefs {
            enabled: true,
            interval_minutes: 2,
        })
        .unwrap();
    assert_eq!(same.next_run_in_ms, Some(120_000));
    assert_eq!(events.lock().unwrap().len(), 2);

    // Faixa é presa a 1–60 antes de agendar.
    let clamped = service
        .set_prefs(RamAutoPrefs {
            enabled: true,
            interval_minutes: 0,
        })
        .unwrap();
    assert_eq!(clamped.interval_minutes, 1);
    assert_eq!(clamped.next_run_in_ms, Some(60_000));
}

#[test]
fn servico_recarrega_preferencia_persistida() {
    let dir = temp_dir();
    let path = ram_auto_prefs_path_in(&dir);
    let clock: Arc<dyn RamAutoClock> = Arc::new(FakeClock::new(1_000_000));
    let trim: RamTrimFn = Arc::new(|| ok_result(0));
    let (emit, _events) = emit_collector();

    let service = RamAutoService::with_file(
        path.clone(),
        Arc::clone(&clock),
        Arc::clone(&trim),
        Arc::clone(&emit),
    );
    assert!(service.status().enabled);
    let saved = service
        .set_prefs(RamAutoPrefs {
            enabled: false,
            interval_minutes: 25,
        })
        .unwrap();
    assert!(!saved.enabled);
    assert_eq!(saved.interval_minutes, 25);
    assert_eq!(service.path(), Some(path.as_path()));

    let reloaded = RamAutoService::with_file(path.clone(), clock, trim, emit);
    let status = reloaded.status();
    assert!(!status.enabled);
    assert_eq!(status.interval_minutes, 25);
    assert_eq!(status.state, "disabled");
    assert_eq!(status.next_run_at, None);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn worker_executa_periodicamente_sem_sobrepor_e_para_ao_desabilitar() {
    let calls = Arc::new(AtomicUsize::new(0));
    let active = Arc::new(AtomicUsize::new(0));
    let max_active = Arc::new(AtomicUsize::new(0));
    let trim_calls = Arc::clone(&calls);
    let trim_active = Arc::clone(&active);
    let trim_max = Arc::clone(&max_active);
    let trim: RamTrimFn = Arc::new(move || {
        let current = trim_active.fetch_add(1, Ordering::SeqCst) + 1;
        trim_max.fetch_max(current, Ordering::SeqCst);
        let count = trim_calls.fetch_add(1, Ordering::SeqCst) + 1;
        thread::sleep(Duration::from_millis(25));
        trim_active.fetch_sub(1, Ordering::SeqCst);
        ok_result(1024 * count as u64)
    });
    let (emit, events) = emit_collector();
    let service = RamAutoService::build(
        None,
        Arc::new(SystemRamClock),
        Arc::clone(&trim),
        Arc::clone(&emit),
        10,
    );
    service
        .set_prefs(RamAutoPrefs {
            enabled: true,
            interval_minutes: 1,
        })
        .unwrap();
    service.start();

    assert!(
        wait_until(|| calls.load(Ordering::SeqCst) >= 2, 3_000),
        "worker não executou duas vezes"
    );
    assert_eq!(max_active.load(Ordering::SeqCst), 1);

    let disabled = service
        .set_prefs(RamAutoPrefs {
            enabled: false,
            interval_minutes: 1,
        })
        .unwrap();
    assert!(!disabled.enabled);
    assert!(wait_until(|| active.load(Ordering::SeqCst) == 0, 1_000));
    let calls_after_disable = calls.load(Ordering::SeqCst);
    thread::sleep(Duration::from_millis(100));
    assert_eq!(
        calls.load(Ordering::SeqCst),
        calls_after_disable,
        "timer continuou após desabilitar"
    );
    assert_eq!(max_active.load(Ordering::SeqCst), 1);

    let snapshot = events.lock().unwrap();
    assert!(snapshot.iter().any(|item| item.state == "running"));
    assert!(snapshot.iter().any(|item| item.last_ok == Some(true)));
    assert!(snapshot
        .iter()
        .any(|item| item.last_freed_bytes.is_some() && item.last_run_at.is_some()));
    drop(snapshot);
    service.shutdown();
}

#[test]
fn trim_em_andamento_nao_sobrepoe_nem_dispara_outro_apos_desabilitar() {
    let calls = Arc::new(AtomicUsize::new(0));
    let (started_tx, started_rx) = mpsc::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let started = Mutex::new(started_tx);
    let release = Mutex::new(release_rx);
    let trim_calls = Arc::clone(&calls);
    let trim: RamTrimFn = Arc::new(move || {
        let count = trim_calls.fetch_add(1, Ordering::SeqCst) + 1;
        if count == 1 {
            let _ = started.lock().unwrap().send(());
            let _ = release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_millis(2_000));
        }
        ok_result(0)
    });
    let (emit, _events) = emit_collector();
    let service = RamAutoService::build(None, Arc::new(SystemRamClock), trim, emit, 10);
    service
        .set_prefs(RamAutoPrefs {
            enabled: true,
            interval_minutes: 1,
        })
        .unwrap();
    service.start();
    started_rx
        .recv_timeout(Duration::from_millis(1_500))
        .expect("trim não iniciou");

    // Vários intervalos passam com o trim ainda em andamento: nada sobrepõe.
    thread::sleep(Duration::from_millis(80));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(service.status().running);

    let disabled = service
        .set_prefs(RamAutoPrefs {
            enabled: false,
            interval_minutes: 1,
        })
        .unwrap();
    assert!(!disabled.enabled);
    release_tx.send(()).unwrap();
    thread::sleep(Duration::from_millis(60));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(!service.status().running);
    service.shutdown();
}

#[test]
fn status_serializa_em_camel_case_e_shutdown_e_idempotente() {
    let clock: Arc<dyn RamAutoClock> = Arc::new(FakeClock::new(0));
    let trim: RamTrimFn = Arc::new(|| ok_result(2048));
    let (emit, _events) = emit_collector();
    let service = RamAutoService::in_memory_with(clock, trim, emit);
    let value = serde_json::to_value(service.status()).unwrap();
    assert_eq!(value["enabled"], true);
    assert_eq!(value["intervalMinutes"], 10);
    assert_eq!(value["state"], "scheduled");
    assert_eq!(value["nextRunInMs"], 600_000);
    assert_eq!(value["minIntervalMinutes"], 1);
    assert_eq!(value["maxIntervalMinutes"], 60);
    assert_eq!(value["defaultIntervalMinutes"], 10);
    assert!(value.get("lastRunAt").is_none());
    service.shutdown();
    service.shutdown();
    assert_eq!(iso_from_epoch_ms(0), "1970-01-01T00:00:00.000Z");
}

#[test]
fn worker_iniciado_desabilitado_nao_executa_e_encerra_no_shutdown() {
    let dir = temp_dir();
    let path = ram_auto_prefs_path_in(&dir);
    save_ram_auto_prefs(
        &path,
        &RamAutoPrefs {
            enabled: false,
            interval_minutes: 1,
        },
    )
    .unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let trim_calls = Arc::clone(&calls);
    let trim: RamTrimFn = Arc::new(move || {
        trim_calls.fetch_add(1, Ordering::SeqCst);
        ok_result(0)
    });
    let clock: Arc<dyn RamAutoClock> = Arc::new(FakeClock::new(0));
    let (emit, _events) = emit_collector();
    let service = RamAutoService::with_file(path, clock, trim, emit);
    service.start();
    let status = service.status();
    assert!(!status.enabled);
    assert_eq!(status.state, "disabled");
    thread::sleep(Duration::from_millis(60));
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    service.shutdown();
    let _ = fs::remove_dir_all(&dir);
}
