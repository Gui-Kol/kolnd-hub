//! Testes co-localizados do gerenciador do Absolem (resolução segura de
//! caminho, validação de estados, launch/stop/status com spawner mockado).

use super::*;
use serde_json::json;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kolnd-absolem-test-{}-{label}-{nanos}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar pasta temporária");
    dir
}

fn fake_layout(root: &Path) -> PathBuf {
    let dir = root.join("programs").join("Absolem");
    fs::create_dir_all(&dir).expect("criar pasta do Absolem");
    let exe = dir.join("Absolem.exe");
    fs::write(&exe, b"MZ fake").expect("criar Absolem.exe falso");
    exe
}

#[derive(Default)]
struct RecordingSink {
    states: Mutex<Vec<AbsolemState>>,
}

impl RecordingSink {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn states(&self) -> Vec<AbsolemState> {
        self.states
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl AbsolemStateSink for RecordingSink {
    fn publish(&self, state: &AbsolemState) {
        self.states
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(state.clone());
    }
}

struct MockProcessState {
    exited: Option<i32>,
    killed: bool,
    kill_fails: bool,
}

struct MockProcess {
    pid: u32,
    state: Arc<Mutex<MockProcessState>>,
}

impl AbsolemProcess for MockProcess {
    fn pid(&self) -> u32 {
        self.pid
    }

    fn try_wait(&mut self) -> Result<Option<i32>, ()> {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Ok(state.exited)
    }

    fn kill_tree(&mut self) -> Result<(), ()> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.exited.is_some() {
            state.killed = true;
            return Ok(());
        }
        if state.kill_fails {
            return Err(());
        }
        state.killed = true;
        state.exited = Some(1);
        Ok(())
    }
}

#[derive(Clone)]
struct MockSpawner {
    spawns: Arc<Mutex<Vec<Arc<Mutex<MockProcessState>>>>>,
    exes: Arc<Mutex<Vec<PathBuf>>>,
    next_pid: Arc<AtomicU32>,
    fail: Arc<AtomicBool>,
}

impl MockSpawner {
    fn new() -> Self {
        Self {
            spawns: Arc::new(Mutex::new(Vec::new())),
            exes: Arc::new(Mutex::new(Vec::new())),
            next_pid: Arc::new(AtomicU32::new(100)),
            fail: Arc::new(AtomicBool::new(false)),
        }
    }

    fn processes(&self) -> Vec<Arc<Mutex<MockProcessState>>> {
        self.spawns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn spawn_count(&self) -> usize {
        self.processes().len()
    }

    fn exes(&self) -> Vec<PathBuf> {
        self.exes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl AbsolemSpawner for MockSpawner {
    fn spawn(&self, exe: &Path) -> Result<Box<dyn AbsolemProcess>, AbsolemError> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(AbsolemError::SpawnFailed);
        }
        self.exes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(exe.to_path_buf());
        let state = Arc::new(Mutex::new(MockProcessState {
            exited: None,
            killed: false,
            kill_fails: false,
        }));
        self.spawns
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(Arc::clone(&state));
        let pid = self.next_pid.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(MockProcess { pid, state }))
    }
}

fn setup(interval: Duration) -> (AbsolemManager, MockSpawner, Arc<RecordingSink>) {
    let spawner = MockSpawner::new();
    let manager = AbsolemManager::with_spawner(Arc::new(spawner.clone()), interval);
    (manager, spawner, RecordingSink::new())
}

fn wait_until(timeout_ms: u64, check: impl Fn() -> bool) -> bool {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    while Instant::now() < deadline {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    check()
}

// ── Resolução segura do executável ───────────────────────────────────────

#[test]
fn resolve_absolem_exe_aceita_layout_programs_absolem() {
    let root = unique_temp_dir("layout");
    let exe = fake_layout(&root);
    let resolved =
        resolve_absolem_exe_from_bases(std::slice::from_ref(&root)).expect("resolver Absolem");
    assert!(resolved.ends_with("programs/Absolem/Absolem.exe"));
    assert_eq!(
        resolved,
        strip_verbatim_prefix(exe.canonicalize().expect("canonicalizar caminho criado"))
    );
    assert!(is_safe_absolem_exe(&exe));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn resolve_absolem_exe_rejeita_nomes_e_pastas_erradas() {
    let root = unique_temp_dir("rejeita");
    // Nome errado.
    let wrong_name_dir = root.join("a").join("programs").join("Absolem");
    fs::create_dir_all(&wrong_name_dir).unwrap();
    let wrong_name = wrong_name_dir.join("Outro.exe");
    fs::write(&wrong_name, b"x").unwrap();
    assert!(!is_safe_absolem_exe(&wrong_name));
    // Pasta pai errada.
    let wrong_dir = root.join("b").join("programs").join("Outro");
    fs::create_dir_all(&wrong_dir).unwrap();
    let wrong_dir_exe = wrong_dir.join("Absolem.exe");
    fs::write(&wrong_dir_exe, b"x").unwrap();
    assert!(!is_safe_absolem_exe(&wrong_dir_exe));
    // Pasta avó errada (sem programs/).
    let wrong_parent = root.join("c").join("Absolem");
    fs::create_dir_all(&wrong_parent).unwrap();
    let wrong_parent_exe = wrong_parent.join("Absolem.exe");
    fs::write(&wrong_parent_exe, b"x").unwrap();
    assert!(!is_safe_absolem_exe(&wrong_parent_exe));
    // Diretório chamado Absolem.exe não é arquivo.
    let dir_named_exe = root
        .join("d")
        .join("programs")
        .join("Absolem")
        .join("Absolem.exe");
    fs::create_dir_all(&dir_named_exe).unwrap();
    assert!(!is_safe_absolem_exe(&dir_named_exe));
    // Caminho inexistente.
    assert!(!is_safe_absolem_exe(&root.join("nada")));
    let bases = [
        root.join("a"),
        root.join("b"),
        root.join("c"),
        root.join("d"),
    ];
    assert_eq!(resolve_absolem_exe_from_bases(&bases), None);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn resolve_absolem_exe_usa_primeira_base_valida_e_deduplica() {
    let root = unique_temp_dir("ordem");
    let base_empty = root.join("vazia");
    fs::create_dir_all(&base_empty).unwrap();
    let base_valid = root.join("valida");
    let exe = fake_layout(&base_valid);
    let resolved = resolve_absolem_exe_from_bases(&[base_empty.clone(), base_valid.clone()])
        .expect("usar segunda base");
    assert_eq!(resolved, strip_verbatim_prefix(exe.canonicalize().unwrap()));

    let via_dev = resolve_absolem_exe_with_dev(None, Some(&base_empty), Some(&base_valid)).unwrap();
    assert_eq!(via_dev, resolved);
    let via_resource = resolve_absolem_exe_with_dev(Some(&base_valid), Some(&base_valid), None)
        .expect("base repetida não interfere");
    assert_eq!(via_resource, resolved);
    assert_eq!(
        resolve_absolem_exe_with_dev(None, None, None),
        Err(AbsolemError::ExeMissing)
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn resolve_absolem_exe_encontra_staging_real_do_repositorio() {
    let dev_resources = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("resources");
    let resolved = resolve_absolem_exe_with_dev(None, None, Some(&dev_resources))
        .expect("staging real/placeholder do Absolem precisa existir (tauri-build exige)");
    assert!(is_safe_absolem_exe(&resolved));
    assert!(resolved.ends_with("programs/Absolem/Absolem.exe"));
}

// ── Gerenciador (mock) ───────────────────────────────────────────────────

#[test]
fn estado_inicial_fica_parado_e_sem_eventos() {
    let (manager, spawner, sink) = setup(Duration::from_millis(5));
    let state = manager.status(&sink);
    assert_eq!(state, AbsolemState::stopped());
    assert_eq!(state.status, AppStatus::Stopped);
    assert!(!state.status.is_running());
    assert!(sink.states().is_empty());
    assert_eq!(spawner.spawn_count(), 0);
}

#[test]
fn launch_publica_running_com_pid_e_origem_hub() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    let state = manager.launch(&exe, &sink).expect("lançar mock");
    assert_eq!(state.app_id, ABSOLEM_APP_ID);
    assert_eq!(state.status, AppStatus::Running);
    assert_eq!(state.pid, Some(100));
    assert_eq!(state.source.as_deref(), Some("hub"));
    assert!(state.started_at.is_some());
    assert_eq!(state.message, None);
    assert_eq!(spawner.spawn_count(), 1);
    assert_eq!(spawner.exes(), vec![exe]);
    let events = sink.states();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0], state);
    assert_eq!(manager.snapshot().status, AppStatus::Running);
}

#[test]
fn segundo_launch_enquanto_rodando_e_recusado_sem_spawn_extra() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    let error = manager.launch(&exe, &sink).unwrap_err();
    assert_eq!(error, AbsolemError::AlreadyRunning);
    assert_eq!(spawner.spawn_count(), 1);
    assert_eq!(sink.states().len(), 1);
}

#[test]
fn spawn_falho_mantem_parado_e_nao_publica_evento() {
    let (manager, spawner, sink) = setup(Duration::from_millis(5));
    spawner.fail.store(true, Ordering::SeqCst);
    let error = manager
        .launch(Path::new(r"C:\x\Absolem.exe"), &sink)
        .unwrap_err();
    assert_eq!(error, AbsolemError::SpawnFailed);
    assert_eq!(manager.snapshot(), AbsolemState::stopped());
    assert!(sink.states().is_empty());
}

#[test]
fn stop_encerra_arvore_publica_stopped_e_e_idempotente_no_erro() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    let stopped = manager.stop(&sink).expect("parar mock");
    assert_eq!(stopped.status, AppStatus::Stopped);
    assert_eq!(stopped.pid, None);
    assert_eq!(stopped.started_at, None);
    assert_eq!(stopped.source, None);
    let process = spawner.processes().remove(0);
    assert!(process.lock().unwrap().killed);

    let events = sink.states();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1], stopped);

    let error = manager.stop(&sink).unwrap_err();
    assert_eq!(error, AbsolemError::NotRunning);
    assert!(manager.stop(&sink).is_err());
}

#[test]
fn stop_sem_sessao_retorna_not_running() {
    let (manager, _spawner, sink) = setup(Duration::from_millis(500));
    assert_eq!(manager.stop(&sink).unwrap_err(), AbsolemError::NotRunning);
    assert!(sink.states().is_empty());
}

#[test]
fn stop_de_processo_ja_encerrado_devolve_stopped() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().exited = Some(0);
    let state = manager.stop(&sink).expect("parada de processo já morto");
    assert_eq!(state.status, AppStatus::Stopped);
    assert!(!spawner.processes()[0].lock().unwrap().killed);
    assert_eq!(sink.states().len(), 2);
}

#[test]
fn falha_ao_matar_mantem_running_e_devolve_erro() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().kill_fails = true;
    assert_eq!(manager.stop(&sink).unwrap_err(), AbsolemError::StopFailed);
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.status, AppStatus::Running);
    assert_eq!(snapshot.pid, Some(100));
    assert_eq!(sink.states().len(), 1);
}

#[test]
fn monitor_detecta_saida_normal_como_stopped() {
    let (manager, spawner, sink) = setup(Duration::from_millis(5));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().exited = Some(0);
    assert!(
        wait_until(1000, || {
            manager.snapshot().status == AppStatus::Stopped
                && sink.states().last().map(|state| state.status) == Some(AppStatus::Stopped)
        }),
        "monitor deveria publicar stopped"
    );
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.started_at, None);
    assert_eq!(snapshot.source, None);
    assert_eq!(snapshot.message, None);
    let events = sink.states();
    assert_eq!(
        events.last().map(|state| state.status),
        Some(AppStatus::Stopped)
    );
}

#[test]
fn monitor_detecta_saida_inesperada_como_erro() {
    let (manager, spawner, sink) = setup(Duration::from_millis(5));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().exited = Some(42);
    assert!(
        wait_until(1000, || {
            manager.snapshot().status == AppStatus::Error
                && sink.states().last().map(|state| state.status) == Some(AppStatus::Error)
        }),
        "monitor deveria publicar error"
    );
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.message.as_deref(), Some(MSG_UNEXPECTED_EXIT));
    assert_eq!(snapshot.pid, None);
    let events = sink.states();
    let last = events.last().unwrap();
    assert_eq!(last.status, AppStatus::Error);
    assert_eq!(last.message.as_deref(), Some(MSG_UNEXPECTED_EXIT));
}

#[test]
fn status_reconcilia_saida_sem_depender_do_monitor() {
    let (manager, spawner, sink) = setup(Duration::from_secs(5));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().exited = Some(7);
    let state = manager.status(&sink);
    assert_eq!(state.status, AppStatus::Error);
    assert_eq!(state.message.as_deref(), Some(MSG_UNEXPECTED_EXIT));
    let events = sink.states();
    assert_eq!(
        events.last().map(|state| state.status),
        Some(AppStatus::Error)
    );
    // Segunda consulta não duplica evento.
    let again = manager.status(&sink);
    assert_eq!(again, state);
    assert_eq!(sink.states().len(), 2);
}

#[test]
fn relaunch_apos_saida_cria_nova_sessao() {
    let (manager, spawner, sink) = setup(Duration::from_millis(5));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    spawner.processes()[0].lock().unwrap().exited = Some(0);
    assert!(wait_until(1000, || {
        manager.snapshot().status == AppStatus::Stopped
            && sink.states().last().map(|state| state.status) == Some(AppStatus::Stopped)
    }));
    let second = manager.launch(&exe, &sink).expect("relançar");
    assert_eq!(second.pid, Some(101));
    assert_eq!(spawner.spawn_count(), 2);
    assert_eq!(second.status, AppStatus::Running);
}

#[test]
fn shutdown_encerra_processo_sem_publicar_evento() {
    let (manager, spawner, sink) = setup(Duration::from_millis(500));
    let exe = PathBuf::from(r"C:\Hub\programs\Absolem\Absolem.exe");
    manager.launch(&exe, &sink).unwrap();
    manager.shutdown();
    assert!(spawner.processes()[0].lock().unwrap().killed);
    assert_eq!(manager.snapshot(), AbsolemState::stopped());
    assert_eq!(sink.states().len(), 1);
    manager.shutdown();
    manager.shutdown();
}

#[test]
fn estado_serializa_em_camel_case_para_o_renderer() {
    let state = AbsolemState {
        app_id: ABSOLEM_APP_ID.to_owned(),
        status: AppStatus::Running,
        started_at: Some("2026-12-17T12:00:00.000Z".to_owned()),
        source: Some("hub".to_owned()),
        pid: Some(1234),
        message: None,
    };
    assert_eq!(
        serde_json::to_value(&state).unwrap(),
        json!({
            "appId": "absolem",
            "status": "running",
            "startedAt": "2026-12-17T12:00:00.000Z",
            "source": "hub",
            "pid": 1234
        })
    );
    assert_eq!(EVENT_APP_STATUS, "app:status");
    assert_eq!(AbsolemState::stopped().app_id, "absolem");
    assert_eq!(
        serde_json::to_value(AppStatus::Error).unwrap(),
        json!("error")
    );
}

#[cfg(windows)]
#[test]
fn shell_execute_runas_mapeia_cancelamento_e_falhas() {
    assert_eq!(
        elevated::map_shell_execute_error(1223),
        AbsolemError::ElevationCancelled
    );
    assert_eq!(
        elevated::map_shell_execute_error(5),
        AbsolemError::SpawnFailed
    );
    assert_eq!(ERROR_ELEVATION_REQUIRED, 740);
}

// Mantém o descarte seguro do processo elevado coberto quando o handle é nulo.
#[cfg(windows)]
#[test]
fn processo_elevado_com_handle_nulo_nao_vaza() {
    let process = elevated::ElevatedProcess::new(std::ptr::null_mut(), 0);
    assert_eq!(process.pid(), 0);
    drop(process);
}

#[test]
fn erros_tem_mensagens_fixas_sem_detalhes() {
    let cases = [
        (AbsolemError::ExeMissing, "não foi encontrado"),
        (AbsolemError::ElevationCancelled, "cancelada"),
        (AbsolemError::AlreadyRunning, "já está em execução"),
        (AbsolemError::Stopping, "sendo encerrado"),
        (AbsolemError::NotRunning, "não está em execução"),
        (AbsolemError::SpawnFailed, "iniciar o Absolem"),
        (AbsolemError::StopFailed, "encerrar o Absolem"),
    ];
    for (error, expected) in cases {
        let text = error.to_string();
        assert!(text.contains(expected), "mensagem: {text}");
        assert!(
            !text.contains("C:\\"),
            "erro não deve vazar caminho: {text}"
        );
    }
}
