//! Lançamento e ciclo de vida do aplicativo Absolem gerenciado pelo Hub.
//!
//! Equivalente Rust do `app:launch`/`app:stop`/`app:status` do Electron
//! (`kolnd-hub/src/main/ipc/app.ts` + `appLifecycle.ts` + `processManager.ts`),
//! restrito ao Absolem (a aba IA só pode iniciar o aplicativo embutido). O
//! backend resolve o executável a partir de diretórios confiáveis do Hub
//! (`programs/Absolem/Absolem.exe` nos recursos/instalação e, em build de
//! desenvolvimento, no staging `resources/` do projeto) — **nunca** aceita
//! caminho ou comando arbitrário do renderer.
//!
//! Regras:
//! - uma única instância rastreada: segundo lançamento enquanto em execução é
//!   recusado;
//! - o processo filho é monitorado em thread própria e a transição final vira
//!   evento `app:status` (também publicado pelo comando de status);
//! - encerramento pelo Hub mata a árvore de processos (taskkill /T /F no
//!   Windows, como o tree-kill do Electron) e o `Drop`/`shutdown` não deixa
//!   processo órfão;
//! - sem telemetria e sem requisições externas: tudo fica na máquina.

#![allow(dead_code)]

use crate::logger;
use crate::store_schema::now_iso8601_utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// Id do app gerenciado (mesmo `ABSCOLEM_APP_ID` do Electron).
pub const ABSOLEM_APP_ID: &str = "absolem";
/// Nome do executável embutido nos recursos do Hub.
pub const ABSOLEM_EXE_NAME: &str = "Absolem.exe";
/// Pasta intermediária do layout de recursos (`programs/Absolem/Absolem.exe`).
pub const ABSOLEM_PROGRAMS_DIR: &str = "programs";
/// Pasta do build Electron do Absolem dentro de `programs/`.
pub const ABSOLEM_DIR_NAME: &str = "Absolem";
/// Evento emitido para a janela principal a cada transição de estado.
pub const EVENT_APP_STATUS: &str = "app:status";
/// Escopo do logger do Hub.
pub const ABSOLEM_SCOPE: &str = "absolem";
/// Intervalo de checagem do processo filho pela thread de monitoramento.
pub const MONITOR_INTERVAL: Duration = Duration::from_millis(200);
/// Mensagem fixa quando o processo termina sem pedido de parada do Hub.
pub const MSG_UNEXPECTED_EXIT: &str = "O Absolem encerrou inesperadamente.";
/// Versão do Hub repassada ao Absolem (paridade com `ABSOLEM_HUB_VERSION`).
pub const HUB_VERSION_ENV: &str = "ABSOLEM_HUB_VERSION";

/// Estado do processo do Absolem (serializado em minúsculas, como a UI espera).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppStatus {
    Running,
    Stopped,
    Error,
}

impl AppStatus {
    pub fn is_running(self) -> bool {
        matches!(self, Self::Running)
    }
}

/// Snapshot/evento de estado do Absolem (`camelCase` para o renderer).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbsolemState {
    pub app_id: String,
    pub status: AppStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl AbsolemState {
    pub fn stopped() -> Self {
        Self {
            app_id: ABSOLEM_APP_ID.to_owned(),
            status: AppStatus::Stopped,
            started_at: None,
            source: None,
            pid: None,
            message: None,
        }
    }
}

/// Erros de domínio do gerenciador (mensagens fixas pt-BR, sem caminhos crus).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AbsolemError {
    #[error("O aplicativo Absolem não foi encontrado na instalação do Kolnd Hub.")]
    ExeMissing,
    #[error("A abertura do Absolem foi cancelada na solicitação de administrador.")]
    ElevationCancelled,
    #[error("O Absolem já está em execução.")]
    AlreadyRunning,
    #[error("O Absolem está sendo encerrado. Aguarde a conclusão.")]
    Stopping,
    #[error("O Absolem não está em execução.")]
    NotRunning,
    #[error("Não foi possível iniciar o Absolem.")]
    SpawnFailed,
    #[error("Não foi possível encerrar o Absolem.")]
    StopFailed,
}

/// Destino de publicação do estado (produção: evento Tauri; testes: registro).
pub trait AbsolemStateSink: Send + Sync {
    fn publish(&self, state: &AbsolemState);
}

/// Abstração do processo filho para permitir testes sem executar binários.
pub trait AbsolemProcess: Send {
    fn pid(&self) -> u32;
    /// `Ok(None)` enquanto vivo; `Ok(Some(code))` quando já terminou.
    fn try_wait(&mut self) -> Result<Option<i32>, ()>;
    /// Encerra o processo e sua árvore (idempotente quando já terminou).
    fn kill_tree(&mut self) -> Result<(), ()>;
}

/// Abstração do spawn para injeção de mocks nos testes.
pub trait AbsolemSpawner: Send + Sync {
    fn spawn(&self, exe: &Path) -> Result<Box<dyn AbsolemProcess>, AbsolemError>;
}

// ── Resolução segura do executável ───────────────────────────────────────

/// Candidatos `programs/Absolem/Absolem.exe` para cada base confiável, em ordem.
pub fn absolem_exe_candidates(bases: &[PathBuf]) -> Vec<PathBuf> {
    bases
        .iter()
        .map(|base| {
            base.join(ABSOLEM_PROGRAMS_DIR)
                .join(ABSOLEM_DIR_NAME)
                .join(ABSOLEM_EXE_NAME)
        })
        .collect()
}

/// Confere se o caminho é um arquivo `.../programs/Absolem/Absolem.exe`
/// (estrutura esperada do recurso embutido, sem aceitar outro executável).
pub fn is_safe_absolem_exe(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    let Some(dir) = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
    else {
        return false;
    };
    let Some(parent) = path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
    else {
        return false;
    };
    name.eq_ignore_ascii_case(ABSOLEM_EXE_NAME)
        && dir.eq_ignore_ascii_case(ABSOLEM_DIR_NAME)
        && parent.eq_ignore_ascii_case(ABSOLEM_PROGRAMS_DIR)
}

/// Remove o prefixo verbatim (`\\?\C:\...`) que `canonicalize` adiciona no
/// Windows: `CreateProcessW`/`Command::current_dir` esperam o caminho normal.
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            if rest.len() >= 2 && rest.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

/// Resolve o primeiro candidato seguro dentre as bases (sem acessar rede).
pub fn resolve_absolem_exe_from_bases(bases: &[PathBuf]) -> Option<PathBuf> {
    for candidate in absolem_exe_candidates(bases) {
        if !is_safe_absolem_exe(&candidate) {
            continue;
        }
        match candidate.canonicalize() {
            Ok(canonical) if is_safe_absolem_exe(&canonical) => {
                return Some(strip_verbatim_prefix(canonical))
            }
            Ok(_) => continue,
            Err(_) => return Some(candidate),
        }
    }
    None
}

/// Monta as bases confiáveis (recurso/instalação, pasta do executável e, em
/// build de desenvolvimento, o staging do repositório) e resolve o Absolem.
pub fn resolve_absolem_exe_with_dev(
    resource_dir: Option<&Path>,
    exe_dir: Option<&Path>,
    dev_resources: Option<&Path>,
) -> Result<PathBuf, AbsolemError> {
    let mut bases: Vec<PathBuf> = Vec::new();
    for base in [resource_dir, exe_dir, dev_resources].into_iter().flatten() {
        let path = base.to_path_buf();
        if !bases.contains(&path) {
            bases.push(path);
        }
    }
    resolve_absolem_exe_from_bases(&bases).ok_or(AbsolemError::ExeMissing)
}

// ── Processo real (Windows) ──────────────────────────────────────────────

struct SystemProcess {
    child: Child,
    pid: u32,
}

#[cfg(windows)]
const ERROR_ELEVATION_REQUIRED: i32 = 740;

impl AbsolemProcess for SystemProcess {
    fn pid(&self) -> u32 {
        self.pid
    }

    fn try_wait(&mut self) -> Result<Option<i32>, ()> {
        match self.child.try_wait() {
            Ok(None) => Ok(None),
            Ok(Some(status)) => Ok(Some(status.code().unwrap_or(1))),
            Err(_) => Err(()),
        }
    }

    fn kill_tree(&mut self) -> Result<(), ()> {
        if matches!(self.try_wait(), Ok(Some(_))) {
            return Ok(());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            // Equivalente ao tree-kill (`taskkill /pid <pid> /T /F`) usado pelo
            // processManager do Electron: encerra também os filhos Chromium.
            let _ = Command::new("taskkill")
                .args(["/PID", &self.pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        match self.try_wait() {
            Ok(Some(_)) => Ok(()),
            _ => Err(()),
        }
    }
}

/// Spawner de produção: executa o executável resolvido diretamente (sem shell),
/// com o diretório de trabalho na pasta do próprio Absolem. Quando o executável
/// exige elevação (`requireAdministrator`, caso do Absolem empacotado), pede a
/// elevação ao Windows (`ShellExecuteExW` com verbo `runas`) — o UAC aparece
/// para o usuário e o cancelamento vira erro amigável, como no Hub Electron.
#[derive(Debug, Default)]
pub struct SystemSpawner;

impl AbsolemSpawner for SystemSpawner {
    fn spawn(&self, exe: &Path) -> Result<Box<dyn AbsolemProcess>, AbsolemError> {
        let Some(cwd) = exe.parent() else {
            return Err(AbsolemError::SpawnFailed);
        };
        let mut command = Command::new(exe);
        command
            .current_dir(cwd)
            .env(HUB_VERSION_ENV, env!("CARGO_PKG_VERSION"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        match command.spawn() {
            Ok(child) => {
                let pid = child.id();
                Ok(Box::new(SystemProcess { child, pid }))
            }
            #[cfg(windows)]
            Err(err) if err.raw_os_error() == Some(ERROR_ELEVATION_REQUIRED) => {
                logger::info(
                    ABSOLEM_SCOPE,
                    "Absolem exige administrador; solicitando elevação (UAC) ao Windows",
                );
                spawn_elevated(exe, cwd)
            }
            Err(err) => {
                logger::warn(
                    ABSOLEM_SCOPE,
                    &format!(
                        "falha ao iniciar o processo do Absolem ({:?}, código {:?})",
                        err.kind(),
                        err.raw_os_error()
                    ),
                );
                Err(AbsolemError::SpawnFailed)
            }
        }
    }
}

#[cfg(windows)]
mod elevated {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    type Handle = *mut c_void;

    const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
    const SEE_MASK_FLAG_NO_UI: u32 = 0x0000_0400;
    const SW_SHOWNORMAL: i32 = 1;
    const ERROR_CANCELLED: i32 = 1223;
    const STILL_ACTIVE: u32 = 259;
    const WAIT_OBJECT_0: u32 = 0;
    const WAIT_TIMEOUT: u32 = 258;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: Handle,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: Handle,
        lp_id_list: *mut c_void,
        lp_class: *const u16,
        hkey_class: *mut c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: Handle,
        h_process: Handle,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetProcessId(process: Handle) -> u32;
        fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
        fn TerminateProcess(process: Handle, exit_code: u32) -> i32;
        fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLastError() -> u32;
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// Mapeia o erro do `ShellExecuteExW` para o erro de domínio (sem pânico).
    pub(super) fn map_shell_execute_error(code: u32) -> AbsolemError {
        if code as i32 == ERROR_CANCELLED {
            AbsolemError::ElevationCancelled
        } else {
            logger::warn(
                ABSOLEM_SCOPE,
                &format!("ShellExecuteEx runas falhou (código {code})"),
            );
            AbsolemError::SpawnFailed
        }
    }

    /// Processo elevado aberto via ShellExecuteEx (`runas`).
    pub(super) struct ElevatedProcess {
        handle: Handle,
        pid: u32,
    }

    // SAFETY: o handle é de posse exclusiva desta struct e só é usado por ela
    // (ou fechado no Drop).
    unsafe impl Send for ElevatedProcess {}

    impl ElevatedProcess {
        pub(super) fn new(handle: Handle, pid: u32) -> Self {
            Self { handle, pid }
        }
    }

    impl AbsolemProcess for ElevatedProcess {
        fn pid(&self) -> u32 {
            self.pid
        }

        fn try_wait(&mut self) -> Result<Option<i32>, ()> {
            let wait = unsafe { WaitForSingleObject(self.handle, 0) };
            if wait == WAIT_TIMEOUT {
                return Ok(None);
            }
            if wait != WAIT_OBJECT_0 {
                return Err(());
            }
            let mut code: u32 = 0;
            if unsafe { GetExitCodeProcess(self.handle, &mut code) } == 0 {
                return Err(());
            }
            if code == STILL_ACTIVE {
                Ok(None)
            } else {
                Ok(Some(code as i32))
            }
        }

        fn kill_tree(&mut self) -> Result<(), ()> {
            if matches!(self.try_wait(), Ok(Some(_))) {
                return Ok(());
            }
            let terminated = unsafe { TerminateProcess(self.handle, 1) };
            if terminated == 0 {
                let code = unsafe { GetLastError() };
                logger::warn(
                    ABSOLEM_SCOPE,
                    &format!("falha ao encerrar o Absolem elevado (código {code})"),
                );
                return Err(());
            }
            let _ = unsafe { WaitForSingleObject(self.handle, 5000) };
            match self.try_wait() {
                Ok(Some(_)) => Ok(()),
                _ => Err(()),
            }
        }
    }

    impl Drop for ElevatedProcess {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = ptr::null_mut();
            }
        }
    }

    /// Pede ao Windows para abrir o Absolem elevado (UAC). Devolve o processo
    /// rastreado ou erro amigável (cancelamento do UAC vira `ElevationCancelled`).
    pub(super) fn spawn_elevated(
        exe: &Path,
        cwd: &Path,
    ) -> Result<Box<dyn AbsolemProcess>, AbsolemError> {
        let verb = wide("runas");
        let file = wide_path(exe);
        let directory = wide_path(cwd);
        let mut info: ShellExecuteInfoW = unsafe { std::mem::zeroed() };
        info.cb_size = std::mem::size_of::<ShellExecuteInfoW>() as u32;
        info.f_mask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI;
        info.lp_verb = verb.as_ptr();
        info.lp_file = file.as_ptr();
        info.lp_directory = directory.as_ptr();
        info.n_show = SW_SHOWNORMAL;
        let ok = unsafe { ShellExecuteExW(&mut info) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            return Err(map_shell_execute_error(code));
        }
        if info.h_process.is_null() {
            logger::warn(
                ABSOLEM_SCOPE,
                "ShellExecuteEx runas não devolveu o processo do Absolem",
            );
            return Err(AbsolemError::SpawnFailed);
        }
        let pid = unsafe { GetProcessId(info.h_process) };
        if pid == 0 {
            unsafe {
                CloseHandle(info.h_process);
            }
            return Err(AbsolemError::SpawnFailed);
        }
        Ok(Box::new(ElevatedProcess::new(info.h_process, pid)))
    }
}

#[cfg(windows)]
fn spawn_elevated(exe: &Path, cwd: &Path) -> Result<Box<dyn AbsolemProcess>, AbsolemError> {
    elevated::spawn_elevated(exe, cwd)
}

#[cfg(not(windows))]
fn spawn_elevated(_exe: &Path, _cwd: &Path) -> Result<Box<dyn AbsolemProcess>, AbsolemError> {
    Err(AbsolemError::SpawnFailed)
}

// ── Gerenciador de sessão única ──────────────────────────────────────────

struct Inner {
    process: Option<Box<dyn AbsolemProcess>>,
    status: AppStatus,
    started_at: Option<String>,
    source: Option<String>,
    message: Option<String>,
    pid: Option<u32>,
    stopping: bool,
    generation: u64,
}

impl Inner {
    fn new() -> Self {
        Self {
            process: None,
            status: AppStatus::Stopped,
            started_at: None,
            source: None,
            message: None,
            pid: None,
            stopping: false,
            generation: 0,
        }
    }

    fn state(&self) -> AbsolemState {
        AbsolemState {
            app_id: ABSOLEM_APP_ID.to_owned(),
            status: self.status,
            started_at: self.started_at.clone(),
            source: self.source.clone(),
            pid: self.pid,
            message: self.message.clone(),
        }
    }

    fn clear_run(&mut self, status: AppStatus, message: Option<String>) {
        self.process = None;
        self.pid = None;
        self.status = status;
        self.started_at = None;
        self.source = None;
        self.message = message;
    }
}

/// Estado compartilhado do Absolem gerenciado pelo Tauri (`app.manage`).
pub struct AbsolemManager {
    shared: Arc<Mutex<Inner>>,
    spawner: Arc<dyn AbsolemSpawner>,
    monitor_interval: Duration,
}

impl Default for AbsolemManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AbsolemManager {
    pub fn new() -> Self {
        Self::with_spawner(Arc::new(SystemSpawner), MONITOR_INTERVAL)
    }

    /// Construtor para testes (spawner mock e intervalo curto de monitoração).
    pub fn with_spawner(spawner: Arc<dyn AbsolemSpawner>, monitor_interval: Duration) -> Self {
        Self {
            shared: Arc::new(Mutex::new(Inner::new())),
            spawner,
            monitor_interval,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        lock_inner(&self.shared)
    }

    /// Inicia o executável resolvido (recusa se já houver sessão viva).
    pub fn launch<S>(&self, exe: &Path, sink: &Arc<S>) -> Result<AbsolemState, AbsolemError>
    where
        S: AbsolemStateSink + 'static,
    {
        let mut inner = self.lock();
        if inner.stopping {
            return Err(AbsolemError::Stopping);
        }
        if let Some(process) = inner.process.as_mut() {
            match process.try_wait() {
                Ok(None) => return Err(AbsolemError::AlreadyRunning),
                _ => inner.clear_run(AppStatus::Stopped, None),
            }
        } else if inner.status.is_running() {
            inner.clear_run(AppStatus::Stopped, None);
        }
        let process = self.spawner.spawn(exe)?;
        let pid = process.pid();
        let generation = inner.generation.wrapping_add(1);
        inner.generation = generation;
        inner.process = Some(process);
        inner.pid = Some(pid);
        inner.status = AppStatus::Running;
        inner.started_at = Some(now_iso8601_utc());
        inner.source = Some("hub".to_owned());
        inner.message = None;
        let state = inner.state();
        drop(inner);
        logger::info(ABSOLEM_SCOPE, &format!("Absolem iniciado (PID {pid})."));
        sink.publish(&state);
        let sink_dyn: Arc<dyn AbsolemStateSink> = sink.clone();
        spawn_monitor(
            Arc::clone(&self.shared),
            generation,
            self.monitor_interval,
            sink_dyn,
        );
        Ok(state)
    }

    /// Encerra a sessão rastreada e a árvore do processo. Idempotente quando o
    /// processo já terminou; erro se não houver sessão em execução.
    pub fn stop<S>(&self, sink: &Arc<S>) -> Result<AbsolemState, AbsolemError>
    where
        S: AbsolemStateSink + 'static,
    {
        let mut process = {
            let mut inner = self.lock();
            if inner.stopping {
                return Err(AbsolemError::Stopping);
            }
            let Some(mut process) = inner.process.take() else {
                if inner.status.is_running() {
                    inner.clear_run(AppStatus::Stopped, None);
                    let state = inner.state();
                    drop(inner);
                    sink.publish(&state);
                    return Ok(state);
                }
                return Err(AbsolemError::NotRunning);
            };
            if matches!(process.try_wait(), Ok(Some(_))) {
                inner.clear_run(AppStatus::Stopped, None);
                inner.generation = inner.generation.wrapping_add(1);
                let state = inner.state();
                drop(inner);
                sink.publish(&state);
                return Ok(state);
            }
            inner.stopping = true;
            inner.pid = None;
            process
        };

        let killed = process.kill_tree();
        let mut inner = self.lock();
        inner.stopping = false;
        if killed.is_err() && matches!(process.try_wait(), Ok(None)) {
            let pid = process.pid();
            inner.process = Some(process);
            inner.pid = Some(pid);
            inner.status = AppStatus::Running;
            return Err(AbsolemError::StopFailed);
        }
        inner.generation = inner.generation.wrapping_add(1);
        inner.clear_run(AppStatus::Stopped, None);
        let state = inner.state();
        drop(inner);
        logger::info(ABSOLEM_SCOPE, "Absolem encerrado pelo Hub.");
        sink.publish(&state);
        Ok(state)
    }

    /// Lê o estado atual, reconciliando a saída do processo se a thread de
    /// monitoramento ainda não tiver publicado a transição.
    pub fn status<S>(&self, sink: &Arc<S>) -> AbsolemState
    where
        S: AbsolemStateSink + 'static,
    {
        let mut changed = None;
        let state = {
            let mut inner = self.lock();
            let exited = inner
                .process
                .as_mut()
                .and_then(|process| match process.try_wait() {
                    Ok(Some(code)) => Some(code),
                    _ => None,
                });
            if let Some(code) = exited {
                let (status, message) = exit_transition(code);
                inner.clear_run(status, message);
                inner.generation = inner.generation.wrapping_add(1);
                changed = Some(inner.state());
            }
            inner.state()
        };
        if let Some(state) = changed {
            sink.publish(&state);
        }
        state
    }

    /// Snapshot sem publicar evento (para leituras diretas).
    pub fn snapshot(&self) -> AbsolemState {
        self.lock().state()
    }

    /// Encerramento no shutdown do Hub: sem eventos, sem processo órfão.
    pub fn shutdown(&self) {
        let process = {
            let mut inner = self.lock();
            inner.generation = inner.generation.wrapping_add(1);
            inner.process.take()
        };
        if let Some(mut process) = process {
            if process.kill_tree().is_err() {
                logger::warn(ABSOLEM_SCOPE, "falha ao encerrar o Absolem no shutdown");
            }
        }
        let mut inner = self.lock();
        inner.stopping = false;
        inner.clear_run(AppStatus::Stopped, None);
    }
}

impl Drop for AbsolemManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn lock_inner(shared: &Arc<Mutex<Inner>>) -> MutexGuard<'_, Inner> {
    shared
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn exit_transition(code: i32) -> (AppStatus, Option<String>) {
    if code == 0 {
        (AppStatus::Stopped, None)
    } else {
        (AppStatus::Error, Some(MSG_UNEXPECTED_EXIT.to_owned()))
    }
}

fn spawn_monitor(
    shared: Arc<Mutex<Inner>>,
    generation: u64,
    interval: Duration,
    sink: Arc<dyn AbsolemStateSink>,
) {
    let spawned = std::thread::Builder::new()
        .name("kolnd-absolem-monitor".to_owned())
        .spawn(move || loop {
            std::thread::sleep(interval);
            let state = {
                let mut inner = lock_inner(&shared);
                if inner.generation != generation {
                    break;
                }
                let Some(process) = inner.process.as_mut() else {
                    break;
                };
                match process.try_wait() {
                    Ok(Some(code)) => {
                        let (status, message) = exit_transition(code);
                        inner.clear_run(status, message);
                        Some(inner.state())
                    }
                    Ok(None) => None,
                    Err(_) => break,
                }
            };
            if let Some(state) = state {
                match state.status {
                    AppStatus::Error => logger::warn(
                        ABSOLEM_SCOPE,
                        "o processo do Absolem encerrou inesperadamente",
                    ),
                    _ => logger::info(ABSOLEM_SCOPE, "o processo do Absolem foi encerrado"),
                }
                sink.publish(&state);
                break;
            }
        });
    if spawned.is_err() {
        logger::warn(
            ABSOLEM_SCOPE,
            "falha ao iniciar a thread de monitoramento do Absolem",
        );
    }
}

#[cfg(test)]
#[path = "absolem.test.rs"]
mod tests;
