//! Primeira execução do Kolnd Hub: flag, detecção Python/pip, etapas do fluxo.
//!
//! Espelha o `firstRunInstaller.ts` / `firstRun.ts` do Electron:
//! - ausência de `%APPDATA%\kolnd-hub\first-run-complete.flag` define a primeira
//!   execução (`is_first_run`);
//! - etapas ordenadas `check → python → kloud-games → programs → finalize`, com
//!   eventos de progresso/log/complete para o frontend;
//! - o marcador só é gravado no `finalize` depois que as etapas obrigatórias
//!   terminam com sucesso; falha do Kloud Games é **não fatal** e nunca bloqueia
//!   o Hub;
//! - cancelamento cooperativo entre etapas (e antes de gravar o marcador) via
//!   `FirstRunState`/`CancelFlag`;
//! - estado do fluxo persistido em arquivo próprio
//!   (`%APPDATA%\kolnd-hub\first-run\state.json`), fora do `ConfigStore`;
//! - detecção de Python/pip roda processos (`--version`, `-m pip --version`) em
//!   thread de fundo (`spawn_blocking`/thread própria), com timeout, sem travar o
//!   event loop da janela;
//! - instalação via winget apenas é **planejada** por padrão: a execução exige
//!   aprovação explícita (`allow_python_install = true`). Sem aprovação, nenhum
//!   processo de instalação é iniciado.
//!
//! Os comandos Tauri (`first_run_check`, `first_run_mark_complete`,
//! `first_run_start`, `first_run_cancel`, `first_run_retry_kloud_games`) ficam
//! no submódulo `ipc`; os eventos são emitidos para a janela principal
//! (`window::main_window` + `emit_to`), nunca por `get_webview_window`.
//!
//! O flag é gravado com escrita direta (`fs::write`), única exceção aceita ao
//! padrão do store de configuração — mesma exceção documentada no Electron.
//!
//! Nenhuma telemetria: tudo fica no disco local do usuário.

// A API pública será consumida pelo frontend/tasks futuras; o crate é binário e
// ainda não usa todo o módulo, então silenciamos o dead_code.
#![allow(dead_code)]

pub mod ipc;

use crate::logger;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Nome do arquivo de flag de primeira execução (mesmo do Electron).
pub const FLAG_FILENAME: &str = "first-run-complete.flag";
/// Pasta do estado do fluxo de primeira execução (fora do `ConfigStore`).
pub const STATE_DIR_NAME: &str = "first-run";
/// Arquivo do estado do fluxo dentro de `%APPDATA%\kolnd-hub\first-run\`.
pub const STATE_FILENAME: &str = "state.json";
/// Mensagem de erro/complete quando o usuário cancela o fluxo.
pub const CANCELLED_MESSAGE: &str = "Instalação cancelada pelo usuário.";
/// Log emitido quando `retry_kloud_games` chega durante outro fluxo.
pub const KLOUD_GAMES_BUSY_MESSAGE: &str = "[kloud-games] Aguarde a instalação em andamento…";
/// Mensagem fixa quando não há diretório de dados do Hub (`%APPDATA%`).
pub const MISSING_APPDATA_MESSAGE: &str =
    "APPDATA indisponível; não é possível gravar o marcador de primeira execução";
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
pub const FIRST_RUN_PROGRESS_EVENT: &str = "first_run:progress";
/// Evento de linha de log do fluxo de primeira execução.
pub const FIRST_RUN_LOG_EVENT: &str = "first_run:log";
/// Evento final do fluxo (`FirstRunCompleteEvent`).
pub const FIRST_RUN_COMPLETE_EVENT: &str = "first_run:complete";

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

/// Pasta do estado do fluxo a partir de uma raiz de dados do app (`%APPDATA%`).
pub fn state_dir_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join(STATE_DIR_NAME)
}

/// Caminho de `%APPDATA%\kolnd-hub\first-run\state.json` a partir da raiz de dados.
pub fn state_path_in(app_data_dir: &Path) -> PathBuf {
    state_dir_in(app_data_dir).join(STATE_FILENAME)
}

/// `%APPDATA%\kolnd-hub\first-run\state.json` (best-effort; `None` sem `%APPDATA%`).
pub fn default_state_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(state_path_in(Path::new(&appdata)))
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

/// Marca a primeira execução como concluída (flag + snapshot `Completed` do
/// fluxo quando disponível). Usado pelo IPC `first_run_mark_complete`.
pub fn mark_first_run_complete_persisting() -> Result<(), FirstRunError> {
    let flag_path = default_flag_path().ok_or(FirstRunError::AppDataUnavailable)?;
    let state_path = default_state_path();
    mark_first_run_complete_with_state(&flag_path, state_path.as_deref())
}

/// Grava o flag e, quando `state_path` é informado, persiste o snapshot final
/// como `Completed` (best-effort: falha no snapshot não desfaz o flag).
pub fn mark_first_run_complete_with_state(
    flag_path: &Path,
    state_path: Option<&Path>,
) -> Result<(), FirstRunError> {
    mark_first_run_complete_at(flag_path)?;
    if let Some(state_path) = state_path {
        let mut recorder = FirstRunFlowRecorder::new(state_path.to_path_buf());
        recorder.record_complete(&FirstRunCompleteEvent {
            success: true,
            error: None,
        });
    }
    Ok(())
}

// ── Estado do fluxo persistido em `%APPDATA%\kolnd-hub\first-run\state.json` ──

static STATE_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Situação geral do fluxo de primeira execução persistida em disco.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FirstRunFlowStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

/// Snapshot do fluxo gravado em `%APPDATA%\kolnd-hub\first-run\state.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunFlowSnapshot {
    pub status: FirstRunFlowStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_step: Option<FirstRunStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<FirstRunProgressEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub updated_at: String,
}

impl FirstRunFlowSnapshot {
    /// Snapshot inicial (`running`, sem etapa atual).
    pub fn running() -> Self {
        Self {
            status: FirstRunFlowStatus::Running,
            current_step: None,
            progress: None,
            error: None,
            updated_at: crate::store_schema::now_iso8601_utc(),
        }
    }
}

/// Escrita atômica do snapshot (temp na mesma pasta + flush/sync + rename).
/// Em falha, o arquivo temporário é removido e o destino anterior fica intacto.
pub fn write_flow_snapshot_atomic(path: &Path, snapshot: &FirstRunFlowSnapshot) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(snapshot).map_err(io::Error::other)?;
    bytes.push(b'\n');

    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(STATE_FILENAME);
    let unique = STATE_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = path.with_file_name(format!("{file_name}.tmp-{}-{unique}", std::process::id()));

    let write_result = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    Ok(())
}

/// Leitura tolerante do snapshot: ausente, ilegível ou JSON inválido → `None`
/// (com aviso no logger local, nunca pânico).
pub fn read_flow_snapshot(path: &Path) -> Option<FirstRunFlowSnapshot> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(_) => return None,
    };
    match serde_json::from_slice::<FirstRunFlowSnapshot>(&bytes) {
        Ok(snapshot) => Some(snapshot),
        Err(err) => {
            logger::warn(
                "first-run",
                &format!("estado do fluxo em disco inválido; ignorando: {err}"),
            );
            None
        }
    }
}

/// Mantém o snapshot atualizado junto ao fluxo. Falha de disco é logada e nunca
/// interrompe a primeira execução.
#[derive(Debug)]
pub struct FirstRunFlowRecorder {
    path: PathBuf,
    snapshot: FirstRunFlowSnapshot,
    /// No retry do Kloud Games o status terminal do fluxo é preservado; apenas
    /// a etapa/último progresso são atualizados.
    preserve_status: bool,
}

impl FirstRunFlowRecorder {
    /// Recorder do fluxo principal: começa `running` e evolui até o desfecho.
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            snapshot: FirstRunFlowSnapshot::running(),
            preserve_status: false,
        }
    }

    /// Recorder do retry do Kloud Games: preserva o status já gravado (se
    /// existir) e atualiza somente o último progresso/etapa.
    pub fn preserving(path: PathBuf) -> Self {
        let snapshot = read_flow_snapshot(&path).unwrap_or_else(FirstRunFlowSnapshot::running);
        Self {
            path,
            snapshot,
            preserve_status: true,
        }
    }

    pub fn snapshot(&self) -> &FirstRunFlowSnapshot {
        &self.snapshot
    }

    /// Persiste o snapshot inicial (`running`) ao começar o fluxo.
    pub fn begin(&mut self) {
        self.save();
    }

    /// Registra um evento de progresso e persiste o snapshot.
    pub fn record_progress(&mut self, event: &FirstRunProgressEvent) {
        self.snapshot.current_step = Some(event.step_id);
        self.snapshot.progress = Some(event.clone());
        if !self.preserve_status {
            self.snapshot.status = FirstRunFlowStatus::Running;
            self.snapshot.error = None;
        }
        self.snapshot.updated_at = crate::store_schema::now_iso8601_utc();
        self.save();
    }

    /// Registra o desfecho do fluxo (`completed`/`failed`/`cancelled`).
    pub fn record_complete(&mut self, event: &FirstRunCompleteEvent) {
        let status = if event.success {
            FirstRunFlowStatus::Completed
        } else if event.error.as_deref() == Some(CANCELLED_MESSAGE) {
            FirstRunFlowStatus::Cancelled
        } else {
            FirstRunFlowStatus::Failed
        };
        self.snapshot.status = status;
        self.snapshot.error = if event.success {
            None
        } else {
            event.error.clone()
        };
        self.snapshot.updated_at = crate::store_schema::now_iso8601_utc();
        self.save();
    }

    fn save(&self) {
        if let Err(err) = write_flow_snapshot_atomic(&self.path, &self.snapshot) {
            logger::warn(
                "first-run",
                &format!("falha ao gravar estado do fluxo de primeira execução: {err}"),
            );
        }
    }
}

/// Encapsula o observer real persistindo o snapshot a cada progresso/complete.
struct PersistingObserver<'a> {
    inner: &'a dyn FirstRunObserver,
    recorder: RefCell<FirstRunFlowRecorder>,
}

impl<'a> PersistingObserver<'a> {
    fn new(inner: &'a dyn FirstRunObserver, recorder: FirstRunFlowRecorder) -> Self {
        Self {
            inner,
            recorder: RefCell::new(recorder),
        }
    }
}

impl FirstRunObserver for PersistingObserver<'_> {
    fn on_progress(&self, event: &FirstRunProgressEvent) {
        self.recorder.borrow_mut().record_progress(event);
        self.inner.on_progress(event);
    }

    fn on_log(&self, line: &str) {
        self.inner.on_log(line);
    }

    fn on_complete(&self, event: &FirstRunCompleteEvent) {
        self.recorder.borrow_mut().record_complete(event);
        self.inner.on_complete(event);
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

/// Resultado da etapa `kloud-games` (falha nunca bloqueia o fluxo).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KloudGamesOutcome {
    Installed,
    AlreadyInstalled,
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
    fn install_kloud_games(&mut self) -> KloudGamesOutcome;
    fn deploy_programs(&mut self) -> StepOutcome;
}

/// Observador de progresso/log/complete (implementação Tauri emite eventos).
pub trait FirstRunObserver {
    fn on_progress(&self, event: &FirstRunProgressEvent);
    fn on_log(&self, line: &str);
    fn on_complete(&self, event: &FirstRunCompleteEvent);
}

/// Backend padrão: detecção real e instalação via winget sob aprovação. O
/// deploy de programas entra em task própria; por ora retorna `Skipped` (não
/// bloqueia).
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

    fn install_kloud_games(&mut self) -> KloudGamesOutcome {
        // Sem MSI embutido nesta build: falha é não fatal e o usuário pode
        // tentar novamente depois (`first_run_retry_kloud_games`).
        KloudGamesOutcome::Failed(
            "Instalação automática do Kloud Games não está disponível nesta build.".to_owned(),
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

/// Etapa `kloud-games`: falha é **não fatal** (loga, marca erro na etapa e o
/// fluxo continua). Nunca retorna erro.
fn run_kloud_games_step(backend: &mut dyn FirstRunBackend, observer: &dyn FirstRunObserver) {
    emit_progress(
        observer,
        FirstRunStep::KloudGames,
        FirstRunStepStatus::Running,
        0,
        "Instalando Kloud Games…",
    );
    observer.on_log("[kloud-games] Verificando instalação do Kloud Games…");

    match backend.install_kloud_games() {
        KloudGamesOutcome::Installed => {
            observer.on_log("[kloud-games] Kloud Games instalado/disponível.");
            emit_progress(
                observer,
                FirstRunStep::KloudGames,
                FirstRunStepStatus::Done,
                100,
                "Kloud Games instalado",
            );
        }
        KloudGamesOutcome::AlreadyInstalled => {
            observer.on_log("[kloud-games] já instalado — pulando");
            emit_progress(
                observer,
                FirstRunStep::KloudGames,
                FirstRunStepStatus::Done,
                100,
                "Kloud Games já instalado",
            );
        }
        KloudGamesOutcome::Failed(error) => {
            let error = if error.is_empty() {
                "Erro desconhecido ao instalar Kloud Games".to_owned()
            } else {
                error
            };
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

/// Encerra o fluxo como cancelado pelo usuário (sem gravar o flag).
fn finish_cancelled(observer: &dyn FirstRunObserver) -> FirstRunCompleteEvent {
    observer.on_log("[KolndHub] Instalação cancelada pelo usuário.");
    let event = FirstRunCompleteEvent {
        success: false,
        error: Some(CANCELLED_MESSAGE.to_owned()),
    };
    observer.on_complete(&event);
    event
}

fn aborted(cancel: &CancelFlag, observer: &dyn FirstRunObserver) -> Option<FirstRunCompleteEvent> {
    if cancel.is_requested() {
        Some(finish_cancelled(observer))
    } else {
        None
    }
}

fn run_finalize_step(
    observer: &dyn FirstRunObserver,
    flag_path: &Path,
    cancel: &CancelFlag,
) -> FirstRunCompleteEvent {
    let label = "Finalizando instalação…";
    emit_progress(
        observer,
        FirstRunStep::Finalize,
        FirstRunStepStatus::Running,
        0,
        label,
    );
    observer.on_log("[finalize] Iniciando: Finalizando instalação…");

    if cancel.is_requested() {
        observer.on_log("[finalize] Cancelado pelo usuário.");
        emit_progress(
            observer,
            FirstRunStep::Finalize,
            FirstRunStepStatus::Error,
            0,
            "Cancelado pelo usuário",
        );
        return finish_cancelled(observer);
    }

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

/// Token compartilhado de cancelamento cooperativo entre o estado IPC e o
/// fluxo em execução.
#[derive(Debug, Clone, Default)]
pub struct CancelFlag {
    requested: Arc<AtomicBool>,
}

impl CancelFlag {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn request(&self) {
        self.requested.store(true, Ordering::Release);
    }

    pub fn is_requested(&self) -> bool {
        self.requested.load(Ordering::Acquire)
    }

    fn reset(&self) {
        self.requested.store(false, Ordering::Release);
    }
}

/// Parâmetros do fluxo completo (flag, aprovação de winget, cancelamento e
/// arquivo de estado próprio).
#[derive(Debug, Clone)]
pub struct FirstRunFlowParams {
    pub flag_path: PathBuf,
    pub allow_python_install: bool,
    pub cancel: CancelFlag,
    pub state_path: Option<PathBuf>,
}

impl FirstRunFlowParams {
    pub fn new(flag_path: impl Into<PathBuf>, allow_python_install: bool) -> Self {
        Self {
            flag_path: flag_path.into(),
            allow_python_install,
            cancel: CancelFlag::new(),
            state_path: None,
        }
    }
}

/// Executa o fluxo completo `check → python → kloud-games → programs → finalize`.
///
/// O flag só é gravado no `finalize`, depois de todas as etapas obrigatórias
/// darem certo. Falha em `python` ou `programs` encerra sem gravar o flag; falha
/// do Kloud Games é não fatal. Cancelamento entre etapas encerra sem gravar o
/// flag.
pub fn run_first_run_flow(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
    flag_path: &Path,
    allow_python_install: bool,
) -> FirstRunCompleteEvent {
    run_first_run_flow_with(
        backend,
        observer,
        &FirstRunFlowParams::new(flag_path, allow_python_install),
    )
}

/// Igual a `run_first_run_flow`, com cancelamento e persistência própria.
pub fn run_first_run_flow_with(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
    params: &FirstRunFlowParams,
) -> FirstRunCompleteEvent {
    let persisting = params.state_path.as_ref().map(|path| {
        let mut recorder = FirstRunFlowRecorder::new(path.clone());
        recorder.begin();
        PersistingObserver::new(observer, recorder)
    });
    let flow_observer: &dyn FirstRunObserver = match &persisting {
        Some(persisting) => persisting,
        None => observer,
    };

    let check = run_check_step(backend, flow_observer);
    if let Some(event) = aborted(&params.cancel, flow_observer) {
        return event;
    }
    if let Err(err) = run_python_step(backend, flow_observer, &check, params.allow_python_install) {
        return finish_failure(flow_observer, err);
    }
    if let Some(event) = aborted(&params.cancel, flow_observer) {
        return event;
    }
    run_kloud_games_step(backend, flow_observer);
    if let Some(event) = aborted(&params.cancel, flow_observer) {
        return event;
    }
    if let Err(err) = run_programs_step(backend, flow_observer) {
        return finish_failure(flow_observer, err);
    }
    if let Some(event) = aborted(&params.cancel, flow_observer) {
        return event;
    }
    run_finalize_step(flow_observer, &params.flag_path, &params.cancel)
}

/// Reexecuta somente a etapa `kloud-games` (botão "Tentar novamente" da tela de
/// primeira execução). Não emite `complete`, não bloqueia o Hub e, quando
/// `state_path` é informado, atualiza o progresso preservando o status do fluxo.
pub fn retry_kloud_games_with(
    backend: &mut dyn FirstRunBackend,
    observer: &dyn FirstRunObserver,
    state_path: Option<&Path>,
) {
    let persisting = state_path.map(|path| {
        PersistingObserver::new(
            observer,
            FirstRunFlowRecorder::preserving(path.to_path_buf()),
        )
    });
    let flow_observer: &dyn FirstRunObserver = match &persisting {
        Some(persisting) => persisting,
        None => observer,
    };
    run_kloud_games_step(backend, flow_observer);
}

/// Retry sem persistência (atalho para testes/chamadas simples).
pub fn retry_kloud_games(backend: &mut dyn FirstRunBackend, observer: &dyn FirstRunObserver) {
    retry_kloud_games_with(backend, observer, None);
}

/// Emite um evento para a janela principal (`window::main_window` consultado
/// por `get_window`, nunca `get_webview_window`). Janela ausente ou erro de
/// emissão apenas loga; o fluxo continua.
fn emit_main_window_event<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: T) {
    if crate::window::main_window(app).is_none() {
        logger::debug(
            "first-run",
            &format!("janela principal ausente; {event} não emitido"),
        );
        return;
    }
    let alias = match event {
        FIRST_RUN_PROGRESS_EVENT => Some(crate::events::EVENT_FIRST_RUN_PROGRESS),
        FIRST_RUN_LOG_EVENT => Some(crate::events::EVENT_FIRST_RUN_LOG),
        FIRST_RUN_COMPLETE_EVENT => Some(crate::events::EVENT_FIRST_RUN_COMPLETE),
        _ => None,
    };
    let alias_payload = alias.map(|_| payload.clone());
    if let Err(err) = app.emit_to(crate::window::MAIN_WINDOW_LABEL, event, payload) {
        logger::warn("first-run", &format!("falha ao emitir {event}: {err}"));
    }
    // Alias com o canal do preload do Electron (`firstRun:*`).
    if let (Some(alias), Some(alias_payload)) = (alias, alias_payload) {
        let _ = crate::events::emit_to_main(app, alias, alias_payload);
    }
}

/// Emite uma linha de log do fluxo (`first_run:log`) e grava no logger local.
pub(crate) fn emit_log_event(app: &AppHandle, line: &str) {
    logger::info("first-run", line);
    emit_main_window_event(app, FIRST_RUN_LOG_EVENT, line.to_owned());
}

/// Observador real: emite eventos Tauri para a janela principal e grava as
/// linhas no logger local.
pub(crate) struct TauriObserver {
    app: AppHandle,
}

impl TauriObserver {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl FirstRunObserver for TauriObserver {
    fn on_progress(&self, event: &FirstRunProgressEvent) {
        emit_main_window_event(&self.app, FIRST_RUN_PROGRESS_EVENT, event.clone());
    }

    fn on_log(&self, line: &str) {
        emit_log_event(&self.app, line);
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
        emit_main_window_event(&self.app, FIRST_RUN_COMPLETE_EVENT, event.clone());
    }
}

/// Reporta falha anterior ao início do fluxo (ex.: `%APPDATA%` indisponível)
/// pelos mesmos eventos/logs dos demais desfechos.
pub(crate) fn report_start_failure(app: &AppHandle, message: &str) {
    let observer = TauriObserver::new(app.clone());
    observer.on_log(&format!("[finalize] {message}"));
    observer.on_complete(&FirstRunCompleteEvent {
        success: false,
        error: Some(message.to_owned()),
    });
}

/// Estado de execução do fluxo (trava de reentrância + cancelamento).
#[derive(Debug, Default)]
pub struct FirstRunState {
    running: AtomicBool,
    cancel: CancelFlag,
}

impl FirstRunState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    pub fn is_cancel_requested(&self) -> bool {
        self.cancel.is_requested()
    }

    /// Tenta iniciar um fluxo (start ou retry). O cancelamento é zerado ao
    /// começar, como no `install()` do Electron.
    pub(crate) fn try_begin(&self) -> bool {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        self.cancel.reset();
        true
    }

    /// Sinaliza cancelamento; devolve `true` se havia um fluxo em andamento.
    pub(crate) fn request_cancel(&self) -> bool {
        let was_running = self.is_running();
        self.cancel.request();
        was_running
    }

    pub(crate) fn cancel_flag(&self) -> CancelFlag {
        self.cancel.clone()
    }

    pub(crate) fn finish(&self) {
        self.running.store(false, Ordering::Release);
        self.cancel.reset();
    }
}

/// Libera o estado `running` ao sair da thread do fluxo (mesmo em pânico).
pub(crate) struct RunningGuard {
    app: AppHandle,
}

impl RunningGuard {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        self.app.state::<FirstRunState>().finish();
    }
}

// Testes co-localizados (flag, detecção com processo mockado, plano winget e etapas).
#[cfg(test)]
#[path = "first_run.test.rs"]
mod tests;
