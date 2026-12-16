//! Testes co-localizados da primeira execução: flag, detecção Python/pip com
//! processos mockados, plano de instalação via winget e orquestração das etapas.
//! Usam diretórios temporários próprios (nunca `%APPDATA%` real) e não executam
//! processos nem instalações reais.

use super::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

static TEMP_COUNTER: AtomicU32 = AtomicU32::new(0);

fn temp_dir(name: &str) -> PathBuf {
    let unique = format!(
        "kolnd-hub-rust-first-run-{name}-{}-{}",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    );
    let dir = std::env::temp_dir().join(unique);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("criar diretório temporário do teste");
    dir
}

fn exit_code(code: i32) -> ProcessOutput {
    ProcessOutput {
        success: false,
        code: Some(code),
        stdout: String::new(),
        stderr: String::new(),
        timed_out: false,
        error: None,
    }
}

// ── Processo mockado ───────────────────────────────────────────────────────

#[derive(Default)]
struct MockRunner {
    responses: HashMap<(String, String), ProcessOutput>,
    calls: RefCell<Vec<(String, Vec<String>, u64)>>,
}

impl MockRunner {
    fn new() -> Self {
        Self::default()
    }

    fn with(mut self, program: &str, args: &[&str], output: ProcessOutput) -> Self {
        self.responses
            .insert((program.to_owned(), args.join("\u{1f}")), output);
        self
    }

    fn calls(&self) -> Vec<(String, Vec<String>, u64)> {
        self.calls.borrow().clone()
    }
}

impl ProcessRunner for MockRunner {
    fn run(&self, program: &str, args: &[&str], timeout_ms: u64) -> ProcessOutput {
        let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        self.calls
            .borrow_mut()
            .push((program.to_owned(), args.clone(), timeout_ms));
        let key = (program.to_owned(), args.join("\u{1f}"));
        self.responses
            .get(&key)
            .cloned()
            .unwrap_or_else(|| ProcessOutput::spawn_error("executável não encontrado"))
    }
}

// ── Backend/observador falsos para o fluxo ────────────────────────────────

struct FakeBackend {
    check: DependencyCheckResult,
    python_outcome: PythonInstallOutcome,
    kloud_outcome: StepOutcome,
    programs_outcome: StepOutcome,
    python_calls: Vec<bool>,
    order: Vec<&'static str>,
}

impl FakeBackend {
    fn ready() -> Self {
        Self {
            check: DependencyCheckResult::from_parts(Some("3.12.1".to_owned()), true),
            python_outcome: PythonInstallOutcome::AlreadyInstalled,
            kloud_outcome: StepOutcome::Done("Kloud Games instalado.".to_owned()),
            programs_outcome: StepOutcome::Done("Programas configurados.".to_owned()),
            python_calls: Vec::new(),
            order: Vec::new(),
        }
    }

    fn missing_python(mut self, python_outcome: PythonInstallOutcome) -> Self {
        self.check = DependencyCheckResult::from_parts(None, false);
        self.python_outcome = python_outcome;
        self
    }
}

impl FirstRunBackend for FakeBackend {
    fn check_dependencies(&mut self) -> DependencyCheckResult {
        self.order.push("check");
        self.check.clone()
    }

    fn install_python(
        &mut self,
        _check: &DependencyCheckResult,
        allow_install: bool,
    ) -> PythonInstallOutcome {
        self.order.push("python");
        self.python_calls.push(allow_install);
        self.python_outcome.clone()
    }

    fn install_kloud_games(&mut self) -> StepOutcome {
        self.order.push("kloud-games");
        self.kloud_outcome.clone()
    }

    fn deploy_programs(&mut self) -> StepOutcome {
        self.order.push("programs");
        self.programs_outcome.clone()
    }
}

#[derive(Default)]
struct RecordingObserver {
    progress: RefCell<Vec<FirstRunProgressEvent>>,
    logs: RefCell<Vec<String>>,
    complete: RefCell<Vec<FirstRunCompleteEvent>>,
}

impl RecordingObserver {
    fn progress_events(&self) -> Vec<FirstRunProgressEvent> {
        self.progress.borrow().clone()
    }

    fn logs(&self) -> Vec<String> {
        self.logs.borrow().clone()
    }

    fn complete_events(&self) -> Vec<FirstRunCompleteEvent> {
        self.complete.borrow().clone()
    }

    fn has_progress(&self, step: FirstRunStep, status: FirstRunStepStatus) -> bool {
        self.progress
            .borrow()
            .iter()
            .any(|event| event.step_id == step && event.status == status)
    }
}

impl FirstRunObserver for RecordingObserver {
    fn on_progress(&self, event: &FirstRunProgressEvent) {
        self.progress.borrow_mut().push(event.clone());
    }

    fn on_log(&self, line: &str) {
        self.logs.borrow_mut().push(line.to_owned());
    }

    fn on_complete(&self, event: &FirstRunCompleteEvent) {
        self.complete.borrow_mut().push(event.clone());
    }
}

// ── Flag de primeira execução ──────────────────────────────────────────────

#[test]
fn flag_path_fica_em_appdata_kolnd_hub() {
    let root = Path::new("C:\\Users\\Teste\\AppData\\Roaming");
    assert_eq!(
        flag_path_in(root),
        root.join("kolnd-hub").join("first-run-complete.flag")
    );
}

#[test]
fn ausencia_do_flag_define_primeira_execucao() {
    let dir = temp_dir("flag-ausente");
    let flag = flag_path_in(&dir);
    assert!(is_first_run_at(&flag));
}

#[test]
fn marcar_primeira_execucao_cria_pasta_e_grava_flag() {
    let dir = temp_dir("flag-marcar");
    let flag = flag_path_in(&dir);
    assert!(!flag.parent().expect("pai do flag").exists());

    mark_first_run_complete_at(&flag).expect("gravar flag");
    assert!(!is_first_run_at(&flag));
    assert_eq!(fs::read_to_string(&flag).expect("ler flag"), "1");

    // Idempotente: gravar de novo não falha.
    mark_first_run_complete_at(&flag).expect("regravar flag");
    assert_eq!(fs::read_to_string(&flag).expect("ler flag"), "1");
}

#[test]
fn reset_remove_flag_e_ausente_e_sucesso() {
    let dir = temp_dir("flag-reset");
    let flag = flag_path_in(&dir);
    reset_first_run_at(&flag).expect("resetar flag ausente");
    assert!(is_first_run_at(&flag));

    mark_first_run_complete_at(&flag).expect("gravar flag");
    assert!(!is_first_run_at(&flag));
    reset_first_run_at(&flag).expect("remover flag");
    assert!(is_first_run_at(&flag));
}

// ── Parse de versão e detecção de dependências ─────────────────────────────

#[test]
fn parse_python_version_remove_prefixo_e_espacos() {
    assert_eq!(
        parse_python_version("Python 3.12.1\r\n"),
        Some("3.12.1".to_owned())
    );
    assert_eq!(
        parse_python_version("  python   3.11.9  "),
        Some("3.11.9".to_owned())
    );
    assert_eq!(parse_python_version("3.10.4"), Some("3.10.4".to_owned()));
    assert_eq!(parse_python_version(""), None);
    assert_eq!(parse_python_version("   "), None);
    assert_eq!(parse_python_version("Python   "), None);
}

#[test]
fn deteccao_com_python_e_pip_instalados() {
    let runner = MockRunner::new()
        .with("py", &["--version"], ProcessOutput::ok("Python 3.12.1\n"))
        .with(
            "py",
            &["-m", "pip", "--version"],
            ProcessOutput::ok("pip 24.0 from ..."),
        );
    let result = check_dependencies_with(&runner);
    assert!(result.python_installed);
    assert_eq!(result.python_version.as_deref(), Some("3.12.1"));
    assert!(result.pip_installed);
    assert!(result.all_installed);

    let calls = runner.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "py");
    assert_eq!(calls[0].1, vec!["--version"]);
    assert_eq!(calls[0].2, PROBE_TIMEOUT_MS);
    assert_eq!(calls[1].0, "py");
    assert_eq!(calls[1].1, vec!["-m", "pip", "--version"]);
}

#[test]
fn deteccao_faz_fallback_entre_candidatos_e_le_stderr() {
    // `py` não existe; `python` responde versão no stderr (comportamento antigo).
    let mut python_version_output = ProcessOutput::ok("");
    python_version_output.stderr = "Python 3.11.9\r\n".to_owned();
    let runner = MockRunner::new()
        .with("python", &["--version"], python_version_output)
        .with("py", &["-m", "pip", "--version"], exit_code(1))
        .with(
            "python",
            &["-m", "pip", "--version"],
            ProcessOutput::ok("pip 23.3.1"),
        );

    let result = check_dependencies_with(&runner);
    assert!(result.python_installed);
    assert_eq!(result.python_version.as_deref(), Some("3.11.9"));
    assert!(result.pip_installed);
    assert!(result.all_installed);

    let calls = runner.calls();
    let programs: Vec<(String, Vec<String>)> = calls
        .iter()
        .map(|(p, a, _)| (p.clone(), a.clone()))
        .collect();
    // py --version falhou → tentou python --version; depois pip em py falhou → python.
    assert_eq!(
        programs,
        vec![
            ("py".to_owned(), vec!["--version".to_owned()]),
            ("python".to_owned(), vec!["--version".to_owned()]),
            (
                "py".to_owned(),
                vec!["-m".to_owned(), "pip".to_owned(), "--version".to_owned()]
            ),
            (
                "python".to_owned(),
                vec!["-m".to_owned(), "pip".to_owned(), "--version".to_owned()]
            ),
        ]
    );
}

#[test]
fn deteccao_sem_python_nem_pip() {
    let runner = MockRunner::new();
    let result = check_dependencies_with(&runner);
    assert!(!result.python_installed);
    assert_eq!(result.python_version, None);
    assert!(!result.pip_installed);
    assert!(!result.all_installed);

    // Tenta os 3 candidatos para versão e para pip.
    assert_eq!(runner.calls().len(), 6);
}

#[test]
fn deteccao_python_instalado_sem_pip() {
    let runner = MockRunner::new()
        .with(
            "python3",
            &["--version"],
            ProcessOutput::ok("Python 3.10.0"),
        )
        .with("python3", &["-m", "pip", "--version"], exit_code(1));
    let result = check_dependencies_with(&runner);
    assert!(result.python_installed);
    assert_eq!(result.python_version.as_deref(), Some("3.10.0"));
    assert!(!result.pip_installed);
    assert!(!result.all_installed);
}

#[test]
fn relatorio_de_dependencias_lista_python_e_pip() {
    let ok = DependencyCheckResult::from_parts(Some("3.12.1".to_owned()), true);
    let report = format_dependency_report(&ok);
    assert!(report.contains("Python: instalado (3.12.1)"));
    assert!(report.contains("pip: disponível"));

    let missing = DependencyCheckResult::from_parts(None, false);
    let report = format_dependency_report(&missing);
    assert!(report.contains("Python: NÃO instalado"));
    assert!(report.contains("pip: NÃO disponível"));
}

// ── Plano winget / instalação de Python ────────────────────────────────────

#[test]
fn plano_winget_usa_id_silencioso_e_aceites() {
    let plan = InstallCommand::python_via_winget();
    assert_eq!(plan.program, "winget");
    assert_eq!(
        plan.args,
        vec![
            "install",
            "--id",
            "Python.Python.3.12",
            "--silent",
            "--accept-package-agreements",
            "--accept-source-agreements"
        ]
    );
    assert!(plan
        .command_line()
        .starts_with("winget install --id Python.Python.3.12"));
}

#[test]
fn python_ja_instalado_nao_executa_nada() {
    let runner = MockRunner::new();
    let check = DependencyCheckResult::from_parts(Some("3.12.1".to_owned()), true);
    let outcome = ensure_python_install_with(&runner, &check, true);
    assert_eq!(outcome, PythonInstallOutcome::AlreadyInstalled);
    assert!(runner.calls().is_empty());
}

#[test]
fn python_faltando_sem_aprovacao_apenas_planeja_sem_spawnar() {
    let runner = MockRunner::new();
    let check = DependencyCheckResult::from_parts(None, false);
    let outcome = ensure_python_install_with(&runner, &check, false);
    match outcome {
        PythonInstallOutcome::NeedsApproval { plan } => {
            assert_eq!(plan, InstallCommand::python_via_winget());
        }
        other => panic!("esperava NeedsApproval, veio {other:?}"),
    }
    assert!(
        runner.calls().is_empty(),
        "sem aprovação nenhum processo deve ser executado (nem winget --version)"
    );
}

#[test]
fn python_faltando_com_aprovacao_sem_winget_falha() {
    let runner = MockRunner::new();
    let check = DependencyCheckResult::from_parts(None, false);
    let outcome = ensure_python_install_with(&runner, &check, true);
    match outcome {
        PythonInstallOutcome::Failed(message) => {
            assert!(message.contains("winget não encontrado"));
        }
        other => panic!("esperava Failed, veio {other:?}"),
    }
    let calls = runner.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "winget");
    assert_eq!(calls[0].1, vec!["--version"]);
}

#[test]
fn python_faltando_com_aprovacao_executa_winget_silencioso() {
    let runner = MockRunner::new()
        .with("winget", &["--version"], ProcessOutput::ok("v1.8.0"))
        .with(
            "winget",
            &[
                "install",
                "--id",
                "Python.Python.3.12",
                "--silent",
                "--accept-package-agreements",
                "--accept-source-agreements",
            ],
            ProcessOutput::ok(""),
        );
    let check = DependencyCheckResult::from_parts(None, false);
    let outcome = ensure_python_install_with(&runner, &check, true);
    assert_eq!(outcome, PythonInstallOutcome::Installed);

    let calls = runner.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].1, vec!["--version"]);
    assert_eq!(calls[1].0, "winget");
    assert_eq!(calls[1].1[0], "install");
    assert_eq!(calls[1].1[1], "--id");
    assert_eq!(calls[1].1[2], "Python.Python.3.12");
    assert!(calls[1].1.contains(&"--silent".to_owned()));
    assert!(calls[1]
        .1
        .contains(&"--accept-package-agreements".to_owned()));
    assert_eq!(calls[1].2, INSTALL_TIMEOUT_MS);
}

#[test]
fn python_faltando_com_winget_falhando_reporta_codigo() {
    let runner = MockRunner::new()
        .with("winget", &["--version"], ProcessOutput::ok("v1.8.0"))
        .with(
            "winget",
            &[
                "install",
                "--id",
                "Python.Python.3.12",
                "--silent",
                "--accept-package-agreements",
                "--accept-source-agreements",
            ],
            exit_code(42),
        );
    let check = DependencyCheckResult::from_parts(None, false);
    let outcome = ensure_python_install_with(&runner, &check, true);
    match outcome {
        PythonInstallOutcome::Failed(message) => {
            assert!(message.contains("42"), "mensagem: {message}");
        }
        other => panic!("esperava Failed, veio {other:?}"),
    }
}

// ── Fluxo de etapas ────────────────────────────────────────────────────────

#[test]
fn fluxo_completo_grava_flag_e_emite_etapas_em_ordem() {
    let dir = temp_dir("fluxo-ok");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready();
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, false);

    assert_eq!(
        result,
        FirstRunCompleteEvent {
            success: true,
            error: None
        }
    );
    assert!(!is_first_run_at(&flag));
    assert_eq!(fs::read_to_string(&flag).expect("ler flag"), "1");

    assert_eq!(
        backend.order,
        vec!["check", "kloud-games", "programs"],
        "python já instalado não chama install_python"
    );
    assert!(backend.python_calls.is_empty());

    let progress = observer.progress_events();
    // Cada etapa obrigatória/opcional emite running e done, nesta ordem.
    let steps: Vec<FirstRunStep> = progress.iter().map(|e| e.step_id).collect();
    assert_eq!(
        steps,
        vec![
            FirstRunStep::Check,
            FirstRunStep::Check,
            FirstRunStep::Python,
            FirstRunStep::Python,
            FirstRunStep::KloudGames,
            FirstRunStep::KloudGames,
            FirstRunStep::Programs,
            FirstRunStep::Programs,
            FirstRunStep::Finalize,
            FirstRunStep::Finalize,
        ]
    );
    for (index, event) in progress.iter().enumerate() {
        let expected = if index % 2 == 0 {
            FirstRunStepStatus::Running
        } else {
            FirstRunStepStatus::Done
        };
        assert_eq!(event.status, expected, "evento {index}");
        assert!(event.message.is_some());
    }
    assert_eq!(progress.last().expect("último progresso").progress, 100);

    let logs = observer.logs();
    assert!(logs
        .iter()
        .any(|l| l.contains("Marcador de primeira execução salvo")));
    assert!(logs
        .iter()
        .any(|l| l.contains("[check] Todas as dependências já estão instaladas.")));

    let completes = observer.complete_events();
    assert_eq!(completes.len(), 1);
    assert!(completes[0].success);
}

#[test]
fn python_ja_instalado_pula_com_mensagem_propria() {
    let dir = temp_dir("fluxo-python-ok");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready();
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, true);
    assert!(result.success);

    let progress = observer.progress_events();
    assert!(progress.iter().any(|e| {
        e.step_id == FirstRunStep::Python
            && e.status == FirstRunStepStatus::Done
            && e.message.as_deref() == Some("Python já instalado")
    }));
}

#[test]
fn python_faltando_sem_aprovacao_falha_e_nao_grava_flag() {
    let dir = temp_dir("fluxo-python-sem-aprovacao");
    let flag = flag_path_in(&dir);
    let plan = InstallCommand::python_via_winget();
    let mut backend =
        FakeBackend::ready().missing_python(PythonInstallOutcome::NeedsApproval { plan });
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, false);

    assert!(!result.success);
    let error = result.error.expect("erro preenchido");
    assert!(error.contains("aprovação"), "erro: {error}");
    assert!(is_first_run_at(&flag), "flag não pode existir após falha");
    assert_eq!(backend.python_calls, vec![false]);
    // Não avança para kloud-games/programs/finalize.
    assert_eq!(backend.order, vec!["check", "python"]);
    assert!(observer.has_progress(FirstRunStep::Python, FirstRunStepStatus::Error));
    assert_eq!(observer.complete_events().len(), 1);
    assert!(!observer.complete_events()[0].success);
}

#[test]
fn python_faltando_com_aprovacao_instala_e_conclui() {
    let dir = temp_dir("fluxo-python-instala");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready().missing_python(PythonInstallOutcome::Installed);
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, true);

    assert!(result.success, "{result:?}");
    assert_eq!(backend.python_calls, vec![true]);
    assert_eq!(
        backend.order,
        vec!["check", "python", "kloud-games", "programs"]
    );
    assert!(!is_first_run_at(&flag));
    assert!(observer.has_progress(FirstRunStep::Python, FirstRunStepStatus::Done));
}

#[test]
fn python_faltando_instalacao_falha_nao_grava_flag() {
    let dir = temp_dir("fluxo-python-falha");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready().missing_python(PythonInstallOutcome::Failed(
        "winget saiu com código 1".to_owned(),
    ));
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, true);

    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some("winget saiu com código 1"));
    assert!(is_first_run_at(&flag));
    assert_eq!(backend.order, vec!["check", "python"]);
}

#[test]
fn falha_do_kloud_games_nao_bloqueia_o_hub() {
    let dir = temp_dir("fluxo-kloud-falha");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready();
    backend.kloud_outcome = StepOutcome::Failed("MSI do Kloud Games indisponível".to_owned());
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, false);

    assert!(result.success, "falha do Kloud Games não deve bloquear");
    assert!(!is_first_run_at(&flag), "flag deve ser gravado no finalize");
    assert_eq!(
        backend.order,
        vec!["check", "kloud-games", "programs"],
        "segue para programs/finalize após falha do Kloud Games"
    );
    assert!(observer.has_progress(FirstRunStep::KloudGames, FirstRunStepStatus::Error));
    assert!(observer.has_progress(FirstRunStep::Programs, FirstRunStepStatus::Done));
    assert!(observer.has_progress(FirstRunStep::Finalize, FirstRunStepStatus::Done));
    assert!(observer
        .logs()
        .iter()
        .any(|l| l.contains("[kloud-games] Falha (não fatal)")));
    let completes = observer.complete_events();
    assert_eq!(completes.len(), 1);
    assert!(completes[0].success);
}

#[test]
fn kloud_games_pulado_nao_impede_conclusao() {
    let dir = temp_dir("fluxo-kloud-skip");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready();
    backend.kloud_outcome = StepOutcome::Skipped("não disponível nesta build".to_owned());
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, false);
    assert!(result.success);
    assert!(!is_first_run_at(&flag));
    assert!(observer.has_progress(FirstRunStep::KloudGames, FirstRunStepStatus::Done));
}

#[test]
fn falha_em_programs_bloqueia_e_nao_grava_flag() {
    let dir = temp_dir("fluxo-programs-falha");
    let flag = flag_path_in(&dir);
    let mut backend = FakeBackend::ready();
    backend.programs_outcome = StepOutcome::Failed("falha no deploy".to_owned());
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &flag, false);

    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some("falha no deploy"));
    assert!(is_first_run_at(&flag));
    assert_eq!(backend.order, vec!["check", "kloud-games", "programs"]);
    assert!(observer.has_progress(FirstRunStep::Programs, FirstRunStepStatus::Error));
    assert!(!observer.has_progress(FirstRunStep::Finalize, FirstRunStepStatus::Done));
    let completes = observer.complete_events();
    assert_eq!(completes.len(), 1);
    assert!(!completes[0].success);
}

#[test]
fn falha_ao_gravar_flag_reporta_erro() {
    // Caminho impossível: usa o próprio diretório como se fosse o arquivo do flag.
    let dir = temp_dir("fluxo-flag-erro");
    let mut backend = FakeBackend::ready();
    let observer = RecordingObserver::default();

    let result = run_first_run_flow(&mut backend, &observer, &dir, false);

    assert!(!result.success);
    let error = result.error.expect("erro preenchido");
    assert!(error.contains("Falha ao gravar marcador"), "erro: {error}");
    assert!(observer.has_progress(FirstRunStep::Finalize, FirstRunStepStatus::Error));
}

#[test]
fn execucao_seguinte_nao_e_primeira_execucao() {
    let dir = temp_dir("fluxo-seguinte");
    let flag = flag_path_in(&dir);
    mark_first_run_complete_at(&flag).expect("gravar flag");
    assert!(!is_first_run_at(&flag));
}

// ── Estado de execução ─────────────────────────────────────────────────────

#[test]
fn estado_impede_execucoes_simultaneas_e_libera_no_fim() {
    let state = FirstRunState::new();
    assert!(!state.is_running());
    assert!(state.try_begin());
    assert!(state.is_running());
    assert!(!state.try_begin(), "segunda chamada não pode começar");

    state.finish();
    assert!(!state.is_running());
    assert!(state.try_begin(), "após terminar pode começar de novo");
}

#[test]
fn etapas_ordenadas_cobrem_o_fluxo_do_electron() {
    let ids: Vec<&str> = FirstRunStep::ALL.iter().map(|step| step.as_str()).collect();
    assert_eq!(
        ids,
        vec!["check", "python", "kloud-games", "programs", "finalize"]
    );
}
