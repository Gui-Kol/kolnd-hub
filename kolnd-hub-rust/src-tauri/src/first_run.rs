//! Primeira execução do Kolnd Hub: flag, detecção Python/pip e etapas do fluxo.
//!
//! Espelha o `firstRunInstaller.ts` / `firstRun.ts` do Electron:
//! - ausência de `%APPDATA%\kolnd-hub\first-run-complete.flag` define a primeira
//!   execução (`is_first_run`);
//! - etapas ordenadas `check → python → kloud-games → programs → finalize`, com
//!   eventos de progresso/log/complete para o frontend;
//! - falha do Kloud Games **não** bloqueia o Hub;
//! - o marcador só é gravado no `finalize` depois que as etapas obrigatórias
//!   terminam com sucesso, e a queda do Kloud Games não impede o `finalize`;
//! - detecção de Python/pip roda processos (`--version`, `-m pip --version`) em
//!   thread de fundo (`spawn_blocking`/thread própria), com timeout, sem travar o
//!   event loop da janela;
//! - instalação via winget apenas é **planejada** por padrão: a execução exige
//!   aprovação explícita (`allow_python_install = true`). Sem aprovação, nenhum
//!   processo de instalação é iniciado.
//!
//! O flag é gravado com escrita direta (`fs::write`), única exceção aceita ao
//! padrão do store de configuração — mesma exceção documentada no Electron.
//!
//! Nenhuma telemetria: tudo fica no disco local do usuário.

// A API pública será consumida pelo frontend/tasks futuras; o crate é binário e
// ainda não usa todo o módulo, então silenciamos o dead_code.
#![allow(dead_code)]

use crate::logger;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Nome do arquivo de flag de primeira execução (mesmo do Electron).
pub const FLAG_FILENAME: &str = "first-run-complete.flag";
/// Candidatos de executável Python, na ordem de preferência do Electron.
pub const PYTHON_CANDIDATES: [&str; 3] = ["py", "python", "python3"];
/// Id do pacote Python 3.12 no winget (mesmo do Electron).
pub const PYTHON_WINGET_ID: &str = "Python.Python.3.12";
/// Programa usado para instalar o Python.
pub const WINGET_PROGRAM: &str = "winget";
/// Timeout das sondas `--version`/`-m pip --version` (5 s, igual ao Electron).
pub const PROBE_TIMEOUT_MS: u64 = 5_000;
/// Timeout da instalação via winget (o MSI pode demorar alguns minutos).
pub const INSTALL_TIMEOUT_MS: u64 = 300_000;

/// Evento emitido para o frontend quando uma etapa muda de estado.
pub const FIRST_RUN_PROGRESS_EVENT: &str = "first-run:progress";
/// Evento de linha de log do fluxo de primeira execução.
pub const FIRST_RUN_LOG_EVENT: &str = "first-run:log";
/// Evento final do fluxo (`FirstRunCompleteEvent`).
pub const FIRST_RUN_COMPLETE_EVENT: &str = "first-run:complete";

/// Caminho do flag a partir de uma raiz de dados do app (`%APPDATA%`).
pub fn flag_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join(FLAG_FILENAME)
}

/// `%APPDATA%\kolnd-hub\first-run-complete.flag` (best-effort; `None` sem `%APPDATA%`).
pub fn default_flag_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(flag_path_in(Path::new(&appdata)))
}

/// `true` quando o flag ainda não existe (primeira execução).
pub fn is_first_run_at(flag_path: &Path) -> bool {
    !flag_path.exists()
}

/// Ausência do flag = primeira execução. Sem `%APPDATA%`, assume primeira
/// execução (o fluxo falha de forma explícita ao tentar gravar o marcador).
pub fn is_first_run() -> bool {
    match default_flag_path() {
        Some(path) => is_first_run_at(&path),
        None => true,
    }
}

/// Grava o flag com escrita direta (criando a pasta se necessário). Única
/// exceção aceita ao padrão do store, análoga ao `writeFileSync` do Electron.
pub fn mark_first_run_complete_at(flag_path: &Path) -> io::Result<()> {
    if let Some(parent) = flag_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(flag_path, "1")
}

/// Erros da API de flag com caminho padrão.
#[derive(Debug, thiserror::Error)]
pub enum FirstRunError {
    #[error("APPDATA indisponível")]
    AppDataUnavailable,
    #[error("Falha ao gravar marcador de primeira execução: {0}")]
    Io(#[from] io::Error),
}

/// Marca a primeira execução como concluída no caminho padrão.
pub fn mark_first_run_complete() -> Result<(), FirstRunError> {
    let path = default_flag_path().ok_or(FirstRunError::AppDataUnavailable)?;
    mark_first_run_complete_at(&path)?;
    Ok(())
}

/// Remove o flag (útil para testes/reinstalação forçada). Ausente é sucesso.
pub fn reset_first_run_at(flag_path: &Path) -> io::Result<()> {
    match fs::remove_file(flag_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

/// Resultado bruto de um processo sondado/mockado.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub error: Option<String>,
}

impl ProcessOutput {
    /// Saída bem-sucedida (código 0).
    pub fn ok(stdout: impl Into<String>) -> Self {
        Self {
            success: true,
            code: Some(0),
            stdout: stdout.into(),
            stderr: String::new(),
            timed_out: false,
            error: None,
        }
    }

    /// Falha ao iniciar o processo (executável inexistente etc.).
    pub fn spawn_error(message: impl Into<String>) -> Self {
        Self {
            success: false,
            code: None,
            stdout: String::new(),
            stderr: String::new(),
            timed_out: false,
            error: Some(message.into()),
        }
    }

    /// Saída combinada como no Electron: `stdout` se não vazio, senão `stderr`.
    pub fn combined_output(&self) -> String {
        let stdout = self.stdout.trim();
        if !stdout.is_empty() {
            return stdout.to_owned();
        }
        self.stderr.trim().to_owned()
    }
}

/// Executor de processos injetável (mockável nos testes).
pub trait ProcessRunner {
    fn run(&self, program: &str, args: &[&str], timeout_ms: u64) -> ProcessOutput;
}

/// Executor real com timeout, sem janela de console no Windows.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemProcessRunner;

impl ProcessRunner for SystemProcessRunner {
    fn run(&self, program: &str, args: &[&str], timeout_ms: u64) -> ProcessOutput {
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // CREATE_NO_WINDOW: sondas/instalação não piscam um console na tela.
            command.creation_flags(0x0800_0000);
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(err) => return ProcessOutput::spawn_error(err.to_string()),
        };
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        return ProcessOutput {
                            success: false,
                            code: None,
                            stdout: String::new(),
                            stderr: String::new(),
                            timed_out: true,
                            error: Some("tempo limite excedido".to_owned()),
                        };
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(err) => return ProcessOutput::spawn_error(err.to_string()),
            }
        }
        match child.wait_with_output() {
            Ok(output) => ProcessOutput {
                success: output.status.success(),
                code: output.status.code(),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
                timed_out: false,
                error: None,
            },
            Err(err) => ProcessOutput::spawn_error(err.to_string()),
        }
    }
}

/// Resultado da detecção de dependências (mesmo formato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyCheckResult {
    pub python_installed: bool,
    pub python_version: Option<String>,
    pub pip_installed: bool,
    pub all_installed: bool,
}

impl DependencyCheckResult {
    pub fn from_parts(python_version: Option<String>, pip_installed: bool) -> Self {
        let python_installed = python_version.is_some();
        Self {
            python_installed,
            python_version,
            pip_installed,
            all_installed: python_installed && pip_installed,
        }
    }
}

/// Normaliza a saída de `--version`: remove o prefixo `Python ` (case-insensitive).
pub fn parse_python_version(output: &str) -> Option<String> {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let without_prefix = if bytes.len() >= 6 && bytes[..6].eq_ignore_ascii_case(b"python") {
        if bytes.len() == 6 {
            ""
        } else if bytes[6].is_ascii_whitespace() {
            // Os 6 primeiros bytes são ASCII ("python"), então o índice 6 é fronteira válida.
            trimmed[6..].trim()
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    if without_prefix.is_empty() {
        None
    } else {
        Some(without_prefix.to_owned())
    }
}

/// Detecta Python (via `--version` em `py`/`python`/`python3`) e pip.
pub fn check_dependencies_with(runner: &dyn ProcessRunner) -> DependencyCheckResult {
    let mut python_version: Option<String> = None;
    for candidate in PYTHON_CANDIDATES {
        let output = runner.run(candidate, &["--version"], PROBE_TIMEOUT_MS);
        if let Some(version) = parse_python_version(&output.combined_output()) {
            python_version = Some(version);
            break;
        }
    }

    let mut pip_installed = false;
    for candidate in PYTHON_CANDIDATES {
        let output = runner.run(candidate, &["-m", "pip", "--version"], PROBE_TIMEOUT_MS);
        if output.success {
            pip_installed = true;
            break;
        }
    }

    DependencyCheckResult::from_parts(python_version, pip_installed)
}

/// Relatório textual de dependências (log da etapa `check`).
pub fn format_dependency_report(result: &DependencyCheckResult) -> String {
    let python = if result.python_installed {
        format!(
            "instalado ({})",
            result
                .python_version
                .as_deref()
                .unwrap_or("versão desconhecida")
        )
    } else {
        "NÃO instalado".to_owned()
    };
    let pip = if result.pip_installed {
        "disponível"
    } else {
        "NÃO disponível"
    };
    format!("=== Relatório de Dependências ===\nPython: {python}\npip: {pip}")
}

/// Programa + argumentos de uma instalação planejada.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallCommand {
    pub program: String,
    pub args: Vec<String>,
}

impl InstallCommand {
    /// Comando winget silencioso para instalar o Python 3.12 (mesmos argumentos
    /// do Electron: `--silent --accept-package-agreements --accept-source-agreements`).
    pub fn python_via_winget() -> Self {
        Self {
            program: WINGET_PROGRAM.to_owned(),
            args: vec![
                "install".to_owned(),
                "--id".to_owned(),
                PYTHON_WINGET_ID.to_owned(),
                "--silent".to_owned(),
                "--accept-package-agreements".to_owned(),
                "--accept-source-agreements".to_owned(),
            ],
        }
    }

    /// Argumentos como `&str` para o `ProcessRunner`.
    pub fn arg_refs(&self) -> Vec<&str> {
        self.args.iter().map(String::as_str).collect()
    }

    /// Representação textual para log/mensagem de aprovação.
    pub fn command_line(&self) -> String {
        if self.args.is_empty() {
            self.program.clone()
        } else {
            format!("{} {}", self.program, self.args.join(" "))
        }
    }
}

/// `true` se o winget responde a `--version` com sucesso.
pub fn is_winget_available_with(runner: &dyn ProcessRunner) -> bool {
    runner
        .run(WINGET_PROGRAM, &["--version"], PROBE_TIMEOUT_MS)
        .success
}

/// Resultado da etapa `python`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PythonInstallOutcome {
    AlreadyInstalled,
    Installed,
    /// Faltou Python/pip e a instalação não foi aprovada pelo usuário; nada foi
    /// executado, apenas o plano é devolvido.
    NeedsApproval {
        plan: InstallCommand,
    },
    Failed(String),
}

/// Instala o Python via winget somente se faltar e se houver aprovação
/// explícita. Sem aprovação, nenhum processo de instalação é iniciado.
pub fn ensure_python_install_with(
    runner: &dyn ProcessRunner,
    check: &DependencyCheckResult,
    allow_install: bool,
) -> PythonInstallOutcome {
    if check.python_installed && check.pip_installed {
        return PythonInstallOutcome::AlreadyInstalled;
    }
    let plan = InstallCommand::python_via_winget();
    if !allow_install {
        return PythonInstallOutcome::NeedsApproval { plan };
    }
    if !is_winget_available_with(runner) {
        return PythonInstallOutcome::Failed(
            "winget não encontrado. Instale o Python manualmente ou execute este app como administrador."
                .to_owned(),
        );
    }
    let output = runner.run(&plan.program, &plan.arg_refs(), INSTALL_TIMEOUT_MS);
    if output.success {
        PythonInstallOutcome::Installed
    } else if output.timed_out {
        PythonInstallOutcome::Failed(
            "Tempo limite excedido ao instalar Python via winget".to_owned(),
        )
    } else if let Some(code) = output.code {
        PythonInstallOutcome::Failed(format!("winget saiu com código {code}"))
    } else if let Some(err) = output.error {
        PythonInstallOutcome::Failed(err)
    } else {
        PythonInstallOutcome::Failed("Erro desconhecido ao instalar Python".to_owned())
    }
}

/// Identificador das etapas do fluxo (ordem de execução em `ALL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FirstRunStep {
    Check,
    Python,
    KloudGames,
    Programs,
    Finalize,
}

impl FirstRunStep {
    pub const ALL: [Self; 5] = [
        Self::Check,
        Self::Python,
        Self::KloudGames,
        Self::Programs,
        Self::Finalize,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Check => "check",
            Self::Python => "python",
            Self::KloudGames => "kloud-games",
            Self::Programs => "programs",
            Self::Finalize => "finalize",
        }
    }
}

/// Estado de uma etapa (mesmo vocabulário do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FirstRunStepStatus {
    Running,
    Done,
    Error,
}

/// Payload de progresso enviado ao frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunProgressEvent {
    pub step_id: FirstRunStep,
    pub status: FirstRunStepStatus,
    pub progress: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Payload final do fluxo (`first-run:complete`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirstRunCompleteEvent {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Resultado de uma etapa não obrigatória/plugável.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepOutcome {
    Done(String),
    Skipped(String),
    Failed(String),
}

/// Operações reais das etapas; os testes substituem por um fake.
pub trait FirstRunBackend {
    fn check_dependencies(&mut self) -> DependencyCheckResult;
    fn install_python(
        &mut self,
        check: &DependencyCheckResult,
        allow_install: bool,
    ) -> PythonInstallOutcome;
    fn install_kloud_games(&mut self) -> StepOutcome;
    fn deploy_programs(&mut self) -> StepOutcome;
}

/// Observador de progresso/log/complete (implementação Tauri emite eventos).
pub trait FirstRunObserver {
    fn on_progress(&self, event: &FirstRunProgressEvent);
    fn on_log(&self, line: &str);
    fn on_complete(&self, event: &FirstRunCompleteEvent);
}

/// Backend padrão: detecção real e instalação via winget sob aprovação. As
/// integrações de Kloud Games e deploy de programas entram nas tasks próprias;
/// por ora retornam `Skipped` (não bloqueiam).
pub struct SystemBackend {
    runner: Box<dyn ProcessRunner>,
}

impl SystemBackend {
    pub fn new() -> Self {
        Self {
            runner: Box::new(SystemProcessRunner),
        }
    }

    pub fn with_runner(runner: Box<dyn ProcessRunner>) -> Self {
        Self { runner }
    }
}

impl Default for SystemBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl FirstRunBackend for SystemBackend {
    fn check_dependencies(&mut self) -> DependencyCheckResult {
        check_dependencies_with(self.runner.as_ref())
    }

    fn install_python(
        &mut self,
        check: &DependencyCheckResult,
        allow_install: bool,
    ) -> PythonInstallOutcome {
        ensure_python_install_with(self.runner.as_ref(), check, allow_install)
    }

    fn install_kloud_games(&mut self) -> StepOutcome {
        StepOutcome::Skipped(
            "Integração do Kloud Games ainda não disponível nesta build; seguir sem bloquear."
                .to_owned(),
        )
    }

    fn deploy_programs(&mut self) -> StepOutcome {
        StepOutcome::Skipped(
            "Deploy de programas do ecossistema ainda não disponível nesta build.".to_owned(),
        )
    }
}

fn emit_progress(
    observer: &dyn FirstRunObserver,
    step: FirstRunStep,
    status: FirstRunStepStatus,
    progress: u8,
    message: &str,
) {
    observer.on_progress(&FirstRunProgressEvent {
        step_id: step,
        status,
        progress,
        message: Some(message.to_owned()),
    });
}

fn finish_failure(observer: &dyn FirstRunObserver, message: String) -> FirstRunCompleteEvent {
    let event = FirstRunCompleteEvent {
        success: false,
        error: Some(message),
    };
    observer.on_complete(&event);
    event
}

fn run_check_step(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
) -> DependencyCheckResult {
    emit_progress(
        observer,
        FirstRunStep::Check,
        FirstRunStepStatus::Running,
        0,
        "Verificando dependências do sistema…",
    );
    observer.on_log("[check] Verificando dependências do sistema…");

    let result = backend.check_dependencies();
    for line in format_dependency_report(&result).lines() {
        observer.on_log(line);
    }

    if !result.all_installed {
        let mut missing: Vec<&str> = Vec::new();
        if !result.python_installed {
            missing.push("Python");
        } else if !result.pip_installed {
            missing.push("pip");
        }
        observer.on_log(&format!("[check] Faltam: {}", missing.join(", ")));
    } else {
        observer.on_log("[check] Todas as dependências já estão instaladas.");
    }

    emit_progress(
        observer,
        FirstRunStep::Check,
        FirstRunStepStatus::Done,
        100,
        "Dependências verificadas",
    );
    observer.on_log("[check] Concluído.");
    result
}

fn run_python_step(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
    check: &DependencyCheckResult,
    allow_install: bool,
) -> Result<(), String> {
    let already_installed = check.python_installed && check.pip_installed;
    let running_message = if already_installed {
        "Python já instalado"
    } else {
        "Instalando Python 3.x e pip…"
    };
    emit_progress(
        observer,
        FirstRunStep::Python,
        FirstRunStepStatus::Running,
        0,
        running_message,
    );

    if already_installed {
        observer.on_log("[python] Python e pip já estão instalados. Pulando.");
        emit_progress(
            observer,
            FirstRunStep::Python,
            FirstRunStepStatus::Done,
            100,
            "Python já instalado",
        );
        return Ok(());
    }

    observer.on_log("[python] Instalando Python 3.x e pip…");
    match backend.install_python(check, allow_install) {
        PythonInstallOutcome::AlreadyInstalled => {
            observer.on_log("[python] Python e pip já estão instalados. Pulando.");
            emit_progress(
                observer,
                FirstRunStep::Python,
                FirstRunStepStatus::Done,
                100,
                "Python já instalado",
            );
            Ok(())
        }
        PythonInstallOutcome::Installed => {
            observer.on_log("[python] Python instalado com sucesso.");
            emit_progress(
                observer,
                FirstRunStep::Python,
                FirstRunStepStatus::Done,
                100,
                "Python instalado",
            );
            Ok(())
        }
        PythonInstallOutcome::NeedsApproval { plan } => {
            let message = format!(
                "Instalação do Python requer aprovação do usuário: {}",
                plan.command_line()
            );
            observer.on_log(&format!("[python] {message}"));
            emit_progress(
                observer,
                FirstRunStep::Python,
                FirstRunStepStatus::Error,
                0,
                &message,
            );
            Err(message)
        }
        PythonInstallOutcome::Failed(error) => {
            let message = if error.is_empty() {
                "Erro desconhecido ao instalar Python".to_owned()
            } else {
                error
            };
            observer.on_log(&format!("[python] Falha: {message}"));
            emit_progress(
                observer,
                FirstRunStep::Python,
                FirstRunStepStatus::Error,
                0,
                &message,
            );
            Err(message)
        }
    }
}

fn run_kloud_games_step(backend: &mut dyn FirstRunBackend, observer: &dyn FirstRunObserver) {
    emit_progress(
        observer,
        FirstRunStep::KloudGames,
        FirstRunStepStatus::Running,
        0,
        "Instalando Kloud Games…",
    );
    observer.on_log("[kloud-games] Verificando instalação do Kloud Games…");

    // Falha do Kloud Games nunca bloqueia: loga, marca a etapa como erro e segue.
    match backend.install_kloud_games() {
        StepOutcome::Done(message) => {
            observer.on_log(&format!("[kloud-games] {message}"));
            emit_progress(
                observer,
                FirstRunStep::KloudGames,
                FirstRunStepStatus::Done,
                100,
                "Kloud Games instalado",
            );
        }
        StepOutcome::Skipped(message) => {
            observer.on_log(&format!("[kloud-games] {message}"));
            emit_progress(
                observer,
                FirstRunStep::KloudGames,
                FirstRunStepStatus::Done,
                100,
                &message,
            );
        }
        StepOutcome::Failed(error) => {
            observer.on_log(&format!("[kloud-games] Falha (não fatal): {error}"));
            emit_progress(
                observer,
                FirstRunStep::KloudGames,
                FirstRunStepStatus::Error,
                0,
                &error,
            );
        }
    }
}

fn run_programs_step(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
) -> Result<(), String> {
    emit_progress(
        observer,
        FirstRunStep::Programs,
        FirstRunStepStatus::Running,
        0,
        "Configurando programas do ecossistema…",
    );
    observer.on_log("[programs] Verificando programas do ecossistema…");

    match backend.deploy_programs() {
        StepOutcome::Done(message) => {
            observer.on_log(&format!("[programs] {message}"));
            emit_progress(
                observer,
                FirstRunStep::Programs,
                FirstRunStepStatus::Done,
                100,
                "Programas configurados",
            );
            observer.on_log("[programs] Concluído.");
            Ok(())
        }
        StepOutcome::Skipped(message) => {
            observer.on_log(&format!("[programs] {message}"));
            emit_progress(
                observer,
                FirstRunStep::Programs,
                FirstRunStepStatus::Done,
                100,
                &message,
            );
            Ok(())
        }
        StepOutcome::Failed(error) => {
            observer.on_log(&format!("[programs] Falha: {error}"));
            emit_progress(
                observer,
                FirstRunStep::Programs,
                FirstRunStepStatus::Error,
                0,
                &error,
            );
            Err(error)
        }
    }
}

fn run_finalize_step(observer: &dyn FirstRunObserver, flag_path: &Path) -> FirstRunCompleteEvent {
    let label = "Finalizando instalação…";
    emit_progress(
        observer,
        FirstRunStep::Finalize,
        FirstRunStepStatus::Running,
        0,
        label,
    );
    observer.on_log("[finalize] Iniciando: Finalizando instalação…");

    match mark_first_run_complete_at(flag_path) {
        Ok(()) => {
            observer.on_log("[KolndHub] Marcador de primeira execução salvo.");
            emit_progress(
                observer,
                FirstRunStep::Finalize,
                FirstRunStepStatus::Done,
                100,
                label,
            );
            observer.on_log("[finalize] Concluído.");
            let event = FirstRunCompleteEvent {
                success: true,
                error: None,
            };
            observer.on_complete(&event);
            event
        }
        Err(err) => {
            let message = format!("Falha ao gravar marcador de primeira execução: {err}");
            observer.on_log(&format!("[finalize] {message}"));
            emit_progress(
                observer,
                FirstRunStep::Finalize,
                FirstRunStepStatus::Error,
                0,
                &message,
            );
            finish_failure(observer, message)
        }
    }
}

/// Executa o fluxo completo `check → python → kloud-games → programs → finalize`.
///
/// O flag só é gravado no `finalize`, depois de todas as etapas obrigatórias
/// darem certo. Falha em `kloud-games` é não fatal (segue para `programs` e
/// `finalize`). Falha em `python` ou `programs` encerra sem gravar o flag.
pub fn run_first_run_flow(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
    flag_path: &Path,
    allow_python_install: bool,
) -> FirstRunCompleteEvent {
    let check = run_check_step(backend, observer);
    if let Err(err) = run_python_step(backend, observer, &check, allow_python_install) {
        return finish_failure(observer, err);
    }
    run_kloud_games_step(backend, observer);
    if let Err(err) = run_programs_step(backend, observer) {
        return finish_failure(observer, err);
    }
    run_finalize_step(observer, flag_path)
}

/// Observador real: emite eventos Tauri e grava as linhas no logger local.
struct TauriObserver {
    app: AppHandle,
}

impl FirstRunObserver for TauriObserver {
    fn on_progress(&self, event: &FirstRunProgressEvent) {
        if let Err(err) = self.app.emit(FIRST_RUN_PROGRESS_EVENT, event.clone()) {
            logger::warn("first-run", &format!("falha ao emitir progresso: {err}"));
        }
    }

    fn on_log(&self, line: &str) {
        logger::info("first-run", line);
        if let Err(err) = self.app.emit(FIRST_RUN_LOG_EVENT, line.to_owned()) {
            logger::warn("first-run", &format!("falha ao emitir log: {err}"));
        }
    }

    fn on_complete(&self, event: &FirstRunCompleteEvent) {
        if event.success {
            logger::info("first-run", "Fluxo de primeira execução concluído");
        } else if let Some(err) = &event.error {
            logger::warn(
                "first-run",
                &format!("Fluxo de primeira execução falhou: {err}"),
            );
        } else {
            logger::warn("first-run", "Fluxo de primeira execução falhou");
        }
        if let Err(err) = self.app.emit(FIRST_RUN_COMPLETE_EVENT, event.clone()) {
            logger::warn("first-run", &format!("falha ao emitir complete: {err}"));
        }
    }
}

/// Estado de execução do fluxo (evita duas execuções simultâneas).
#[derive(Debug, Default)]
pub struct FirstRunState {
    running: AtomicBool,
}

impl FirstRunState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    fn try_begin(&self) -> bool {
        self.running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn finish(&self) {
        self.running.store(false, Ordering::Release);
    }
}

/// Libera o estado `running` ao sair da thread do fluxo (mesmo em pânico).
struct RunningGuard {
    app: AppHandle,
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        self.app.state::<FirstRunState>().finish();
    }
}

/// Resultado estruturado equivalente ao `{ success, error? }` do Electron.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirstRunActionResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl FirstRunActionResult {
    pub fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }

    pub fn err(error: impl Into<String>) -> Self {
        Self {
            success: false,
            error: Some(error.into()),
        }
    }
}

/// Canal IPC `firstRun:check` (nome Tauri `first_run_check`).
#[tauri::command]
pub fn first_run_check() -> bool {
    is_first_run()
}

/// Canal IPC `firstRun:start` (nome Tauri `first_run_start`).
///
/// Retorna imediatamente e roda o fluxo numa thread própria, sem bloquear o
/// event loop da janela. `allow_python_install` (camelCase no frontend:
/// `allowPythonInstall`) precisa ser `true` para autorizar o winget; ausente ou
/// `false` apenas planeja a instalação e não executa nada.
#[tauri::command]
pub fn first_run_start(app: AppHandle, allow_python_install: Option<bool>) -> FirstRunActionResult {
    let allow_python_install = allow_python_install.unwrap_or(false);
    {
        let state = app.state::<FirstRunState>();
        if !state.try_begin() {
            return FirstRunActionResult::err("Primeira execução já está em andamento");
        }
    }
    logger::info("first-run", "Fluxo de primeira execução iniciado");

    let flag_path = default_flag_path();
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("kolnd-first-run".to_owned())
        .spawn(move || {
            let _guard = RunningGuard {
                app: handle.clone(),
            };
            let observer = TauriObserver { app: handle };
            let Some(flag_path) = flag_path else {
                let message =
                    "APPDATA indisponível; não é possível gravar o marcador de primeira execução";
                observer.on_log(&format!("[finalize] {message}"));
                observer.on_complete(&FirstRunCompleteEvent {
                    success: false,
                    error: Some(message.to_owned()),
                });
                return;
            };
            let mut backend = SystemBackend::new();
            let _ = run_first_run_flow(&mut backend, &observer, &flag_path, allow_python_install);
        });

    if let Err(err) = spawned {
        app.state::<FirstRunState>().finish();
        logger::error(
            "first-run",
            &format!("falha ao iniciar thread da primeira execução: {err}"),
        );
        return FirstRunActionResult::err("Não foi possível iniciar a primeira execução");
    }
    FirstRunActionResult::ok()
}

// Testes co-localizados (flag, detecção com processo mockado, plano winget e etapas).
#[cfg(test)]
#[path = "first_run.test.rs"]
mod tests;
