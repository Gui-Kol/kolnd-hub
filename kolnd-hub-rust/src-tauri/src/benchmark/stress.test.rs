use super::*;
use std::io::Cursor;
use std::sync::atomic::AtomicIsize;

// ── Fakes (sem processos/relógio reais) ───────────────────────────────────

struct FakeClock {
    now: AtomicIsize,
}

impl FakeClock {
    fn new(start: i64) -> Arc<Self> {
        Arc::new(Self {
            now: AtomicIsize::new(start as isize),
        })
    }

    fn set(&self, value: i64) {
        self.now.store(value as isize, Ordering::SeqCst);
    }

    fn advance(&self, delta: i64) {
        self.now.fetch_add(delta as isize, Ordering::SeqCst);
    }
}

impl StressClock for FakeClock {
    fn now_ms(&self) -> i64 {
        self.now.load(Ordering::SeqCst) as i64
    }
}

struct FakeMonitor {
    visible: Mutex<Option<bool>>,
    events: Mutex<Vec<StressProgress>>,
    visibility_checks: AtomicIsize,
}

impl FakeMonitor {
    fn new(visible: Option<bool>) -> Arc<Self> {
        Arc::new(Self {
            visible: Mutex::new(visible),
            events: Mutex::new(Vec::new()),
            visibility_checks: AtomicIsize::new(0),
        })
    }

    fn set_visible(&self, visible: Option<bool>) {
        *self.visible.lock().unwrap() = visible;
    }

    fn events(&self) -> Vec<StressProgress> {
        self.events.lock().unwrap().clone()
    }
}

impl StressMonitor for FakeMonitor {
    fn window_visibility(&self) -> Option<bool> {
        self.visibility_checks.fetch_add(1, Ordering::SeqCst);
        *self.visible.lock().unwrap()
    }

    fn emit_progress(&self, progress: &StressProgress) {
        self.events.lock().unwrap().push(*progress);
    }
}

#[derive(Clone)]
struct ChildControl {
    exited: Arc<AtomicBool>,
    killed: Arc<AtomicBool>,
}

struct FakeChild {
    control: ChildControl,
}

impl StressChildHandle for FakeChild {
    fn exited(&mut self) -> bool {
        self.control.exited.load(Ordering::SeqCst)
    }

    fn kill(&mut self) {
        self.control.killed.store(true, Ordering::SeqCst);
    }
}

struct FakeSpawner {
    controls: Mutex<Vec<ChildControl>>,
    flags: Mutex<Vec<Arc<StressFlags>>>,
    attempts: AtomicIsize,
    fail_at: Option<usize>,
}

impl FakeSpawner {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            controls: Mutex::new(Vec::new()),
            flags: Mutex::new(Vec::new()),
            attempts: AtomicIsize::new(0),
            fail_at: None,
        })
    }

    fn failing_at(index: usize) -> Arc<Self> {
        Arc::new(Self {
            controls: Mutex::new(Vec::new()),
            flags: Mutex::new(Vec::new()),
            attempts: AtomicIsize::new(0),
            fail_at: Some(index),
        })
    }

    fn controls(&self) -> Vec<ChildControl> {
        self.controls.lock().unwrap().clone()
    }

    fn flags(&self) -> Vec<Arc<StressFlags>> {
        self.flags.lock().unwrap().clone()
    }
}

impl StressSpawner for FakeSpawner {
    fn spawn(&self, flags: Arc<StressFlags>) -> Result<Box<dyn StressChildHandle>, String> {
        let attempt = self.attempts.fetch_add(1, Ordering::SeqCst) as usize;
        if self.fail_at == Some(attempt) {
            return Err("falha simulada".to_owned());
        }
        let control = ChildControl {
            exited: Arc::new(AtomicBool::new(false)),
            killed: Arc::new(AtomicBool::new(false)),
        };
        self.controls.lock().unwrap().push(control.clone());
        self.flags.lock().unwrap().push(flags);
        Ok(Box::new(FakeChild { control }))
    }
}

struct Harness {
    manager: Arc<StressManager>,
    spawner: Arc<FakeSpawner>,
    clock: Arc<FakeClock>,
    monitor: Arc<FakeMonitor>,
}

const BASE_MS: i64 = 1_000_000;

fn harness_with(spawner: Arc<FakeSpawner>, visible: Option<bool>, cores: usize) -> Harness {
    let clock = FakeClock::new(BASE_MS);
    let monitor = FakeMonitor::new(visible);
    let manager = Arc::new(StressManager::with_parts(
        spawner.clone(),
        clock.clone(),
        monitor.clone(),
        cores,
    ));
    Harness {
        manager,
        spawner,
        clock,
        monitor,
    }
}

fn harness(cores: usize) -> Harness {
    harness_with(FakeSpawner::new(), Some(true), cores)
}

// ── Lógica pura ───────────────────────────────────────────────────────────

#[test]
fn watchdog_compara_apenas_instantes() {
    assert!(!should_stop_for_missing_ack(10_000, 0, 10_000));
    assert!(should_stop_for_missing_ack(10_001, 0, 10_000));
    assert!(!should_stop_for_missing_ack(5_000, 10_000, 10_000));
    assert!(should_stop_for_missing_ack(
        25_000,
        14_999,
        STRESS_ACK_TIMEOUT_MS
    ));
    assert!(!should_stop_for_missing_ack(
        24_999,
        15_000,
        STRESS_ACK_TIMEOUT_MS
    ));
}

#[test]
fn clamp_threads_respeita_faixa_e_nucleos() {
    assert_eq!(clamp_threads(None, 8), 8);
    assert_eq!(clamp_threads(None, 0), 1);
    assert_eq!(clamp_threads(None, 64), MAX_STRESS_THREADS);
    assert_eq!(clamp_threads(Some(4), 8), 4);
    assert_eq!(clamp_threads(Some(2), 8), 2);
    assert_eq!(clamp_threads(Some(0), 8), 1);
    assert_eq!(clamp_threads(Some(999), 8), MAX_STRESS_THREADS);
    assert_eq!(clamp_threads(Some(16), 0), 16);
}

#[test]
fn parse_stress_line_valida_protocolo() {
    assert_eq!(
        parse_stress_line(r#"{"type":"stress","elapsedMs":500,"checksumOk":true}"#),
        Some(StressWorkerEvent {
            elapsed_ms: 500,
            checksum_ok: true
        })
    );
    assert_eq!(
        parse_stress_line("  {\"type\":\"stress\",\"elapsedMs\":12.9,\"checksumOk\":false}  "),
        Some(StressWorkerEvent {
            elapsed_ms: 12,
            checksum_ok: false
        })
    );
    assert_eq!(
        parse_stress_line(r#"{"type":"stress","elapsedMs":1}"#),
        Some(StressWorkerEvent {
            elapsed_ms: 1,
            checksum_ok: false
        })
    );
    assert_eq!(
        parse_stress_line(r#"{"type":"stress","elapsedMs":1,"checksumOk":"true"}"#),
        Some(StressWorkerEvent {
            elapsed_ms: 1,
            checksum_ok: false
        })
    );
    for invalid in [
        "",
        "   ",
        "texto",
        "[]",
        r#"{"type":"ready"}"#,
        r#"{"type":"stress"}"#,
        r#"{"type":"stress","elapsedMs":"500","checksumOk":true}"#,
        r#"{"type":"stress","elapsedMs":-1,"checksumOk":true}"#,
        r#"{"type":"stress","elapsedMs":1,"checksumOk":true"#,
    ] {
        assert_eq!(parse_stress_line(invalid), None, "{invalid}");
    }
    let long = format!(
        "{{\"type\":\"stress\",\"elapsedMs\":1,\"checksumOk\":true,\"pad\":\"{}\"}}",
        "x".repeat(MAX_STREAM_LINE_BYTES)
    );
    assert_eq!(parse_stress_line(&long), None);
}

#[test]
fn worker_line_faz_ida_e_volta_com_parser() {
    for (elapsed, ok) in [(0u64, true), (1234, true), (99_999, false)] {
        let line = stress_worker_line(elapsed, ok);
        assert_eq!(
            parse_stress_line(&line),
            Some(StressWorkerEvent {
                elapsed_ms: elapsed,
                checksum_ok: ok
            })
        );
    }
}

#[test]
fn read_stress_stream_marca_falha_e_ignora_lixo() {
    let ok_flags = StressFlags::new();
    assert!(ok_flags.checksum_ok());
    let ok_stream = Cursor::new(
        "{\"type\":\"stress\",\"elapsedMs\":1,\"checksumOk\":true}\n\
         lixo\n\
         \n\
         {\"type\":\"ready\"}\n\
         {\"type\":\"stress\",\"elapsedMs\":2,\"checksumOk\":true}\n"
            .as_bytes()
            .to_vec(),
    );
    read_stress_stream(ok_stream, &ok_flags);
    assert!(ok_flags.checksum_ok());

    let bad_flags = StressFlags::new();
    let bad_stream = Cursor::new(
        "{\"type\":\"stress\",\"elapsedMs\":1,\"checksumOk\":true}\n\
         {\"type\":\"stress\",\"elapsedMs\":2,\"checksumOk\":false}\n"
            .as_bytes()
            .to_vec(),
    );
    read_stress_stream(bad_stream, &bad_flags);
    assert!(!bad_flags.checksum_ok());
    bad_flags.mark_bad();
    assert!(!bad_flags.checksum_ok());
}

#[test]
fn flags_nao_volta_para_ok_depois_de_falha() {
    let flags = StressFlags::default();
    assert!(flags.checksum_ok());
    flags.mark_bad();
    assert!(!flags.checksum_ok());
}

// ── Sessão com fakes ──────────────────────────────────────────────────────

#[test]
fn start_cria_filhos_e_emite_progresso_inicial() {
    let h = harness(8);
    let result = h.manager.start(Some(3));
    assert_eq!(result, StressStartResult::started(3));
    assert!(h.manager.is_running());
    let controls = h.spawner.controls();
    assert_eq!(controls.len(), 3);
    assert!(controls
        .iter()
        .all(|control| !control.killed.load(Ordering::SeqCst)));
    assert_eq!(
        h.monitor.events(),
        vec![StressProgress::idle().with_threads(3)]
    );

    let busy = h.manager.start(Some(1));
    assert_eq!(busy, StressStartResult::failed(MSG_BUSY));
    assert_eq!(h.spawner.controls().len(), 3);
}

#[test]
fn start_sem_pedido_usa_nucleos_logicos_com_teto() {
    let many = harness(40);
    assert_eq!(
        many.manager.start(None),
        StressStartResult::started(MAX_STRESS_THREADS)
    );
    assert_eq!(many.spawner.controls().len(), MAX_STRESS_THREADS);

    let zero = harness(0);
    assert_eq!(zero.manager.start(None), StressStartResult::started(1));
    assert_eq!(zero.spawner.controls().len(), 1);
}

#[test]
fn stop_mata_os_filhos_e_devolve_tempo_e_checksum() {
    let h = harness(4);
    assert!(h.manager.start(Some(2)).ok);
    h.clock.advance(1_250);
    let stopped = h.manager.stop();
    assert_eq!(stopped, StressStopResult::stopped(1_250, true));
    assert!(h
        .spawner
        .controls()
        .iter()
        .all(|control| control.killed.load(Ordering::SeqCst)));
    assert!(!h.manager.is_running());
    assert_eq!(h.manager.progress(), StressProgress::idle());

    // Parar de novo sem sessão é idempotente.
    assert_eq!(h.manager.stop(), StressStopResult::idle());

    // Uma nova sessão pode começar depois da parada.
    let second = h.manager.start(Some(1));
    assert_eq!(second, StressStartResult::started(1));
    assert_eq!(h.spawner.controls().len(), 3);
    let _ = h.manager.stop();
}

#[test]
fn falha_de_spawn_mata_os_anteriores_e_reporta_erro() {
    let h = harness_with(FakeSpawner::failing_at(1), Some(true), 8);
    let result = h.manager.start(Some(3));
    assert_eq!(result, StressStartResult::failed(MSG_START_FAILED));
    let controls = h.spawner.controls();
    assert_eq!(controls.len(), 1);
    assert!(controls[0].killed.load(Ordering::SeqCst));
    assert!(!h.manager.is_running());
    assert!(h.monitor.events().is_empty());
    assert_eq!(h.manager.progress(), StressProgress::idle());
}

#[test]
fn tick_agrega_progresso_e_detecta_filho_morto() {
    let h = harness(4);
    assert!(h.manager.start(Some(2)).ok);
    assert_eq!(h.monitor.events().len(), 1);

    h.clock.advance(500);
    h.manager.tick();
    h.clock.advance(500);
    h.manager.tick();
    let events = h.monitor.events();
    assert_eq!(events.len(), 3);
    assert_eq!(
        events[1],
        StressProgress {
            elapsed_ms: 500,
            threads: 2,
            checksum_ok: true
        }
    );
    assert_eq!(events[2].elapsed_ms, 1_000);
    assert!(events[2].checksum_ok);

    let controls = h.spawner.controls();
    controls[0].exited.store(true, Ordering::SeqCst);
    h.clock.advance(500);
    h.manager.tick();
    let events = h.monitor.events();
    assert_eq!(events.len(), 4);
    assert!(!events[3].checksum_ok);
    assert!(!h.manager.progress().checksum_ok);
    assert_eq!(h.manager.progress().elapsed_ms, 1_500);

    // Próximo ciclo não loga de novo, mas mantém checksumOk false.
    h.clock.advance(500);
    h.manager.tick();
    assert!(!h.manager.progress().checksum_ok);
    assert!(!h.monitor.events().last().unwrap().checksum_ok);
    let _ = h.manager.stop();
}

#[test]
fn watchdog_encerra_apos_timeout_sem_ack_e_ack_renova_prazo() {
    let h = harness(2);
    assert!(h.manager.start(Some(1)).ok);
    h.clock.advance(STRESS_ACK_TIMEOUT_MS);
    h.manager.tick();
    assert!(h.manager.is_running());
    assert_eq!(h.monitor.events().len(), 2);

    h.manager.ack();
    h.clock.advance(6_000);
    h.manager.tick();
    assert!(h.manager.is_running());
    assert_eq!(h.monitor.events().len(), 3);

    h.clock.advance(4_000);
    h.manager.tick();
    assert!(
        h.manager.is_running(),
        "exatamente no limite ainda não encerra"
    );
    assert_eq!(h.monitor.events().len(), 4);

    let events_before = h.monitor.events().len();
    h.clock.advance(1);
    h.manager.tick();
    assert!(!h.manager.is_running());
    assert_eq!(h.monitor.events().len(), events_before);
    assert!(h
        .spawner
        .controls()
        .iter()
        .all(|control| control.killed.load(Ordering::SeqCst)));
    assert_eq!(h.manager.progress(), StressProgress::idle());
}

#[test]
fn watchdog_so_vale_com_janela_visivel_e_encerra_sem_janela() {
    let hidden = harness_with(FakeSpawner::new(), Some(false), 2);
    assert!(hidden.manager.start(Some(1)).ok);
    hidden.clock.advance(20_000);
    hidden.manager.tick();
    assert!(
        hidden.manager.is_running(),
        "janela oculta não dispara watchdog"
    );
    let events = hidden.monitor.events();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1].elapsed_ms, 20_000);

    hidden.monitor.set_visible(None);
    let before = hidden.monitor.events().len();
    hidden.manager.tick();
    assert!(
        !hidden.manager.is_running(),
        "janela ausente encerra a carga"
    );
    assert_eq!(hidden.monitor.events().len(), before);
    assert!(hidden
        .spawner
        .controls()
        .iter()
        .all(|control| control.killed.load(Ordering::SeqCst)));
}

#[test]
fn tick_sem_sessao_e_ack_sem_sessao_sao_noops() {
    let h = harness(2);
    h.manager.tick();
    h.manager.ack();
    assert!(h.monitor.events().is_empty());
    assert!(!h.manager.is_running());
    assert_eq!(h.manager.progress(), StressProgress::idle());
    assert_eq!(h.monitor.visibility_checks.load(Ordering::SeqCst), 0);
}

#[test]
fn filhos_compartilham_flags_e_shutdown_encerra() {
    let h = harness(3);
    assert!(h.manager.start(Some(2)).ok);
    let flags = h.spawner.flags();
    assert_eq!(flags.len(), 2);
    assert!(Arc::ptr_eq(&flags[0], &flags[1]));
    flags[0].mark_bad();
    assert!(!h.manager.progress().checksum_ok);

    h.clock.advance(100);
    h.manager.shutdown();
    assert!(!h.manager.is_running());
    assert!(h
        .spawner
        .controls()
        .iter()
        .all(|control| control.killed.load(Ordering::SeqCst)));
    // shutdown sem sessão também é inofensivo.
    h.manager.shutdown();
}

#[test]
fn progresso_calcula_tempo_decorrido_com_clock_controlado() {
    let h = harness(2);
    assert_eq!(h.manager.progress(), StressProgress::idle());
    assert!(h.manager.start(Some(2)).ok);
    h.clock.advance(333);
    assert_eq!(
        h.manager.progress(),
        StressProgress {
            elapsed_ms: 333,
            threads: 2,
            checksum_ok: true
        }
    );
    // Clock atrasado nunca produz tempo negativo.
    h.clock.set(BASE_MS - 500);
    assert_eq!(h.manager.progress().elapsed_ms, 0);
    let _ = h.manager.stop();
}

trait ProgressExt {
    fn with_threads(self, threads: usize) -> Self;
}

impl ProgressExt for StressProgress {
    fn with_threads(mut self, threads: usize) -> Self {
        self.threads = threads;
        self
    }
}
