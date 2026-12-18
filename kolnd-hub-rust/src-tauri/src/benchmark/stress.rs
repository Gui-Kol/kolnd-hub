//! Sessão de estresse contínuo de CPU (equivalente ao `startStress` do
//! Electron).
//!
//! - N processos filhos (um por núcleo lógico, teto 32) em carga contínua sem
//!   pausa; cada filho é o próprio executável em modo worker
//!   (`KOLND_HUB_BENCH_STRESS_WORKER=1`), escolhido no início do `main` antes
//!   de qualquer bootstrap, com prioridade BELOW_NORMAL para manter a
//!   interface utilizável;
//! - protocolo por linha JSON no stdout do filho
//!   `{"type":"stress","elapsedMs":123,"checksumOk":true}`; o stdin fica aberto
//!   no pai e o filho sai sozinho no EOF (pai morreu → sem órfão);
//! - progresso agregado a cada 500 ms em um único evento
//!   `benchmark:stress-progress` para a janela principal (`window::main_window`);
//! - watchdog: o renderer manda `benchmark:stress-ack` (a cada 2 s); mais de
//!   10 s sem ack com a janela visível encerra a carga; janela inexistente
//!   (fechada/destruída) também encerra;
//! - execução única: busy responde `{ ok: false, error }` como no Electron;
//! - fim, cancelamento, watchdog, fechamento da janela e `RunEvent::Exit`
//!   matam todos os filhos.
//!
//! Nada sai da máquina; logs só citam contagem/duração e motivo fixo.

#![allow(dead_code)]

use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Evento de progresso agregado emitido para a janela principal.
pub const STRESS_PROGRESS_EVENT: &str = "benchmark:stress-progress";
/// Cadência única do progresso agregado (500 ms no Electron).
pub const STRESS_PROGRESS_INTERVAL_MS: u64 = 500;
/// Watchdog: sem `ack` do renderer por mais que isto (com a janela visível) a
/// carga é encerrada sozinha.
pub const STRESS_ACK_TIMEOUT_MS: i64 = 10_000;
/// Teto de processos filhos (mesmo `MAX_THREADS` do Electron).
pub const MAX_STRESS_THREADS: usize = 32;
/// Variável de ambiente que coloca o executável em modo worker.
pub const STRESS_WORKER_ENV: &str = "KOLND_HUB_BENCH_STRESS_WORKER";

pub const MSG_BUSY: &str = "Já existe um teste em andamento. Aguarde ou pare o teste atual.";
pub const MSG_START_FAILED: &str = "Não foi possível iniciar o teste de estresse. Tente novamente.";
pub const MSG_TASK_ABORTED: &str =
    "A operação do teste de estresse foi interrompida antes de terminar. Tente novamente.";

const MAX_STREAM_LINE_BYTES: usize = 64 * 1024;
const WORKER_EMIT_INTERVAL_MS: u64 = 500;
const WORKER_CHUNK_ITERATIONS: u64 = 500_000;
const WORKER_BASELINE_ITERATIONS: u64 = 4_096;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ── Contrato IPC (mesmo formato do preload do Electron) ───────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StressStartResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threads: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl StressStartResult {
    pub fn started(threads: usize) -> Self {
        Self {
            ok: true,
            threads: Some(threads),
            error: None,
        }
    }

    pub fn failed(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            threads: None,
            error: Some(error.into()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StressStopResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checksum_ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl StressStopResult {
    pub fn stopped(elapsed_ms: u64, checksum_ok: bool) -> Self {
        Self {
            ok: true,
            elapsed_ms: Some(elapsed_ms),
            checksum_ok: Some(checksum_ok),
            error: None,
        }
    }

    pub fn idle() -> Self {
        Self::stopped(0, true)
    }

    pub fn failed(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            elapsed_ms: None,
            checksum_ok: None,
            error: Some(error.into()),
        }
    }
}

/// Progresso agregado da sessão (payload do evento e de
/// `benchmark_stress_progress`). Sem sessão ativa: tudo zerado, `checksumOk:
/// true`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StressProgress {
    pub elapsed_ms: u64,
    pub threads: usize,
    pub checksum_ok: bool,
}

impl StressProgress {
    pub const fn idle() -> Self {
        Self {
            elapsed_ms: 0,
            threads: 0,
            checksum_ok: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StressWorkerEvent {
    pub elapsed_ms: u64,
    pub checksum_ok: bool,
}

// ── Lógica pura ───────────────────────────────────────────────────────────

/// Regra do watchdog do estresse: o renderer precisa dar sinal de vida. Pura
/// para ser testada sem timers — a decisão depende só dos instantes.
pub fn should_stop_for_missing_ack(now_ms: i64, last_ack_ms: i64, timeout_ms: i64) -> bool {
    now_ms.saturating_sub(last_ack_ms) > timeout_ms
}

/// Número de processos filhos: pedido limitado a 1..=32; sem pedido usa os
/// núcleos lógicos (mínimo 1).
pub fn clamp_threads(requested: Option<usize>, logical_cores: usize) -> usize {
    let cores = logical_cores.max(1);
    requested.unwrap_or(cores).clamp(1, MAX_STRESS_THREADS)
}

fn default_logical_cores() -> usize {
    thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1)
}

/// Valida uma linha JSON do worker (`{"type":"stress","elapsedMs":N,"checksumOk":bool}`).
/// Linha fora do protocolo → `None` (é ignorada, nunca derruba a sessão).
pub fn parse_stress_line(line: &str) -> Option<StressWorkerEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_STREAM_LINE_BYTES || !trimmed.starts_with('{') {
        return None;
    }
    let parsed: Value = serde_json::from_str(trimmed).ok()?;
    let map = parsed.as_object()?;
    if map.get("type").and_then(Value::as_str) != Some("stress") {
        return None;
    }
    let elapsed = map.get("elapsedMs").and_then(Value::as_f64)?;
    if !elapsed.is_finite() || elapsed < 0.0 {
        return None;
    }
    let elapsed_ms = elapsed.min(u64::MAX as f64) as u64;
    let checksum_ok = map.get("checksumOk") == Some(&Value::Bool(true));
    Some(StressWorkerEvent {
        elapsed_ms,
        checksum_ok,
    })
}

/// Linha de protocolo emitida pelo worker no stdout.
pub fn stress_worker_line(elapsed_ms: u64, checksum_ok: bool) -> String {
    format!("{{\"type\":\"stress\",\"elapsedMs\":{elapsed_ms},\"checksumOk\":{checksum_ok}}}")
}

// ── Abstrações (injetáveis nos testes) ────────────────────────────────────

/// Flag compartilhada de integridade da sessão: qualquer filho que reporte
/// falha (ou morra sozinho) marca `false`; nunca volta a `true`.
#[derive(Debug)]
pub struct StressFlags {
    checksum_ok: AtomicBool,
}

impl Default for StressFlags {
    fn default() -> Self {
        Self::new()
    }
}

impl StressFlags {
    pub fn new() -> Self {
        Self {
            checksum_ok: AtomicBool::new(true),
        }
    }

    pub fn mark_bad(&self) {
        self.checksum_ok.store(false, Ordering::Release);
    }

    pub fn checksum_ok(&self) -> bool {
        self.checksum_ok.load(Ordering::Acquire)
    }
}

pub trait StressChildHandle: Send {
    /// `true` quando o processo filho já encerrou (inesperadamente).
    fn exited(&mut self) -> bool;
    /// Mata o processo e aguarda o término (idempotente).
    fn kill(&mut self);
}

pub trait StressSpawner: Send + Sync {
    fn spawn(&self, flags: Arc<StressFlags>) -> Result<Box<dyn StressChildHandle>, String>;
}

pub trait StressClock: Send + Sync {
    fn now_ms(&self) -> i64;
}

pub trait StressMonitor: Send + Sync {
    /// `None` quando a janela principal não existe mais (fechada); `Some(bool)`
    /// conforme a visibilidade (watchdog só vale com a janela visível).
    fn window_visibility(&self) -> Option<bool>;
    fn emit_progress(&self, progress: &StressProgress);
}

struct SystemClock;

impl StressClock for SystemClock {
    fn now_ms(&self) -> i64 {
        crate::store_schema::now_ms()
    }
}

/// Monitor de produção: eventos vão só para a janela principal (nunca
/// `get_webview_window`, que falha com WebViews filhos do Chat).
struct TauriStressMonitor {
    app: AppHandle,
}

impl StressMonitor for TauriStressMonitor {
    fn window_visibility(&self) -> Option<bool> {
        let window = crate::window::main_window(&self.app)?;
        Some(window.is_visible().unwrap_or(false))
    }

    fn emit_progress(&self, progress: &StressProgress) {
        if let Some(window) = crate::window::main_window(&self.app) {
            let _ = window.emit(STRESS_PROGRESS_EVENT, progress);
        }
    }
}

// ── Stream do worker (parser de stdout) ───────────────────────────────────

/// Lê as linhas do stdout de um filho e atualiza a flag de integridade. Erro
/// ou EOF encerra a leitura sem pânico.
pub fn read_stress_stream<R: BufRead>(mut reader: R, flags: &StressFlags) {
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if line.len() <= MAX_STREAM_LINE_BYTES {
                    if let Some(event) = parse_stress_line(&line) {
                        if !event.checksum_ok {
                            flags.mark_bad();
                            logger::warn(
                                "benchmark",
                                "processo do teste de estresse reportou falha na carga",
                            );
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
}

// ── Processo filho real ───────────────────────────────────────────────────

struct ProcessStressChild {
    child: Child,
    /// Pipe de stdin mantido aberto: o EOF só chega ao worker quando o pai
    /// morre (ou o handle é fechado), garantindo saída própria sem órfão.
    _stdin: Option<ChildStdin>,
}

impl StressChildHandle for ProcessStressChild {
    fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for ProcessStressChild {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct ProcessStressSpawner;

impl StressSpawner for ProcessStressSpawner {
    fn spawn(&self, flags: Arc<StressFlags>) -> Result<Box<dyn StressChildHandle>, String> {
        let exe = std::env::current_exe().map_err(|_| "executável indisponível".to_owned())?;
        let mut command = Command::new(exe);
        command
            .env(STRESS_WORKER_ENV, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .spawn()
            .map_err(|_| "falha ao iniciar processo".to_owned())?;
        let stdin = child.stdin.take();
        if let Some(stdout) = child.stdout.take() {
            let reader_flags = Arc::clone(&flags);
            let _ = thread::Builder::new()
                .name("kolnd-bench-stress-reader".to_owned())
                .spawn(move || read_stress_stream(BufReader::new(stdout), &reader_flags));
        }
        Ok(Box::new(ProcessStressChild {
            child,
            _stdin: stdin,
        }))
    }
}

// ── Worker (modo do próprio executável) ───────────────────────────────────

/// Chamado no início do `main`: se `KOLND_HUB_BENCH_STRESS_WORKER=1`, roda o
/// laço de carga contínua até ser morto/EOF do stdin e devolve `true` (o
/// processo deve encerrar em seguida, sem inicializar o Hub).
pub fn maybe_run_stress_worker() -> bool {
    if std::env::var(STRESS_WORKER_ENV).ok().as_deref() != Some("1") {
        return false;
    }
    run_stress_worker();
    true
}

#[cfg(windows)]
fn set_worker_priority() {
    use std::ffi::c_void;
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn SetPriorityClass(process: *mut c_void, priority_class: u32) -> i32;
    }
    // SAFETY: pseudo-handle do processo atual; falha não é fatal.
    unsafe {
        SetPriorityClass(GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS);
    }
}

#[cfg(not(windows))]
fn set_worker_priority() {}

fn run_stress_worker() {
    set_worker_priority();
    let stop = Arc::new(AtomicBool::new(false));
    let reader_stop = Arc::clone(&stop);
    let _ = thread::Builder::new()
        .name("kolnd-bench-stress-stdin".to_owned())
        .spawn(move || {
            let mut stdin = std::io::stdin();
            let mut buffer = [0u8; 256];
            loop {
                match stdin.read(&mut buffer) {
                    Ok(0) | Err(_) => {
                        reader_stop.store(true, Ordering::Release);
                        break;
                    }
                    Ok(_) => {}
                }
            }
        });
    let baseline = crate::system::benchmark::cpu_workload(WORKER_BASELINE_ITERATIONS);
    let mut checksum_ok = true;
    let started = Instant::now();
    let mut last_emit = Instant::now();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    while !stop.load(Ordering::Acquire) {
        let _ = crate::system::benchmark::cpu_workload(WORKER_CHUNK_ITERATIONS);
        if crate::system::benchmark::cpu_workload(WORKER_BASELINE_ITERATIONS) != baseline {
            checksum_ok = false;
        }
        if last_emit.elapsed() >= Duration::from_millis(WORKER_EMIT_INTERVAL_MS) {
            let elapsed_ms = started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64;
            let line = stress_worker_line(elapsed_ms, checksum_ok);
            if writeln!(out, "{line}").is_err() || out.flush().is_err() {
                break;
            }
            last_emit = Instant::now();
        }
    }
}

// ── Sessão e gerenciador ──────────────────────────────────────────────────

struct ChildSlot {
    handle: Box<dyn StressChildHandle>,
    exited_reported: bool,
}

struct ActiveSession {
    id: u64,
    threads: usize,
    started_at_ms: i64,
    last_ack_ms: i64,
    flags: Arc<StressFlags>,
    children: Vec<ChildSlot>,
    stop_flag: Arc<AtomicBool>,
    ticker: Option<JoinHandle<()>>,
}

fn progress_for(session: &ActiveSession, now_ms: i64) -> StressProgress {
    StressProgress {
        elapsed_ms: now_ms.saturating_sub(session.started_at_ms).max(0) as u64,
        threads: session.threads,
        checksum_ok: session.flags.checksum_ok(),
    }
}

/// Estado gerenciado no `main.rs` (`Arc<StressManager>`).
pub struct StressManager {
    inner: Mutex<Option<ActiveSession>>,
    spawner: Arc<dyn StressSpawner>,
    clock: Arc<dyn StressClock>,
    monitor: Arc<dyn StressMonitor>,
    run_ticker: bool,
    ack_timeout_ms: i64,
    progress_interval_ms: u64,
    logical_cores: usize,
    sequence: AtomicU64,
}

impl StressManager {
    /// Produção: filhos reais (próprio executável em modo worker), relógio do
    /// sistema, eventos para a janela principal e thread de progresso 500 ms.
    pub fn new_system(app: AppHandle) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(None),
            spawner: Arc::new(ProcessStressSpawner),
            clock: Arc::new(SystemClock),
            monitor: Arc::new(TauriStressMonitor { app }),
            run_ticker: true,
            ack_timeout_ms: STRESS_ACK_TIMEOUT_MS,
            progress_interval_ms: STRESS_PROGRESS_INTERVAL_MS,
            logical_cores: default_logical_cores(),
            sequence: AtomicU64::new(0),
        })
    }

    /// Testes: spawner/relógio/monitor falsos, sem thread de progresso (o
    /// teste chama `tick` manualmente com o relógio controlado).
    pub fn with_parts(
        spawner: Arc<dyn StressSpawner>,
        clock: Arc<dyn StressClock>,
        monitor: Arc<dyn StressMonitor>,
        logical_cores: usize,
    ) -> Self {
        Self {
            inner: Mutex::new(None),
            spawner,
            clock,
            monitor,
            run_ticker: false,
            ack_timeout_ms: STRESS_ACK_TIMEOUT_MS,
            progress_interval_ms: STRESS_PROGRESS_INTERVAL_MS,
            logical_cores,
            sequence: AtomicU64::new(0),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, Option<ActiveSession>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn is_running(&self) -> bool {
        self.lock_inner().is_some()
    }

    /// Inicia uma sessão de estresse (uma por vez). `requested_threads` é só
    /// para testes/uso direto; o IPC sempre passa `None` (núcleos lógicos).
    pub fn start(self: &Arc<Self>, requested_threads: Option<usize>) -> StressStartResult {
        let mut guard = self.lock_inner();
        if guard.is_some() {
            return StressStartResult::failed(MSG_BUSY);
        }
        let threads = clamp_threads(requested_threads, self.logical_cores);
        let flags = Arc::new(StressFlags::new());
        let mut children: Vec<ChildSlot> = Vec::with_capacity(threads);
        for _ in 0..threads {
            match self.spawner.spawn(Arc::clone(&flags)) {
                Ok(handle) => children.push(ChildSlot {
                    handle,
                    exited_reported: false,
                }),
                Err(_) => {
                    for slot in children.iter_mut() {
                        slot.handle.kill();
                    }
                    logger::warn("benchmark", "falha ao iniciar o teste de estresse");
                    return StressStartResult::failed(MSG_START_FAILED);
                }
            }
        }
        let now = self.clock.now_ms();
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let stop_flag = Arc::new(AtomicBool::new(false));
        let mut session = ActiveSession {
            id,
            threads,
            started_at_ms: now,
            last_ack_ms: now,
            flags,
            children,
            stop_flag: Arc::clone(&stop_flag),
            ticker: None,
        };
        if self.run_ticker {
            let manager = Arc::clone(self);
            let stop = Arc::clone(&stop_flag);
            let interval = self.progress_interval_ms;
            let spawned = thread::Builder::new()
                .name("kolnd-bench-stress".to_owned())
                .spawn(move || loop {
                    let mut waited = 0u64;
                    while waited < interval {
                        if stop.load(Ordering::Acquire) {
                            return;
                        }
                        let step = 25u64.min(interval - waited);
                        thread::sleep(Duration::from_millis(step));
                        waited += step;
                    }
                    if stop.load(Ordering::Acquire) {
                        return;
                    }
                    manager.tick();
                });
            match spawned {
                Ok(handle) => session.ticker = Some(handle),
                Err(_) => {
                    for slot in session.children.iter_mut() {
                        slot.handle.kill();
                    }
                    logger::warn(
                        "benchmark",
                        "falha ao iniciar a thread de progresso do teste de estresse",
                    );
                    return StressStartResult::failed(MSG_START_FAILED);
                }
            }
        }
        let initial = progress_for(&session, now);
        *guard = Some(session);
        drop(guard);
        logger::info(
            "benchmark",
            &format!("teste de estresse iniciado com {threads} processo(s) filho(s)"),
        );
        self.monitor.emit_progress(&initial);
        StressStartResult::started(threads)
    }

    /// Um ciclo do progresso agregado: verifica filhos mortos, watchdog e
    /// emite o evento (ou encerra a sessão quando a janela sumiu/watchdog).
    pub fn tick(&self) {
        let now = self.clock.now_ms();
        let mut emit: Option<StressProgress> = None;
        let mut should_stop = false;
        {
            let mut guard = self.lock_inner();
            let Some(session) = guard.as_mut() else {
                return;
            };
            for slot in session.children.iter_mut() {
                if !slot.exited_reported && slot.handle.exited() {
                    slot.exited_reported = true;
                    session.flags.mark_bad();
                    logger::warn(
                        "benchmark",
                        "processo do teste de estresse encerrou inesperadamente",
                    );
                }
            }
            match self.monitor.window_visibility() {
                None => should_stop = true,
                Some(true) => {
                    if should_stop_for_missing_ack(now, session.last_ack_ms, self.ack_timeout_ms) {
                        logger::warn(
                            "benchmark",
                            "interface sem responder durante o teste de estresse — carga encerrada pelo watchdog",
                        );
                        should_stop = true;
                    } else {
                        emit = Some(progress_for(session, now));
                    }
                }
                Some(false) => emit = Some(progress_for(session, now)),
            }
        }
        if should_stop {
            let _ = self.stop_session();
            return;
        }
        if let Some(progress) = emit {
            self.monitor.emit_progress(&progress);
        }
    }

    /// Sinal de vida do renderer (watchdog). Sem sessão, não faz nada.
    pub fn ack(&self) {
        let now = self.clock.now_ms();
        let mut guard = self.lock_inner();
        if let Some(session) = guard.as_mut() {
            session.last_ack_ms = now;
        }
    }

    /// Progresso atual (sem sessão: tudo zerado, `checksumOk: true`).
    pub fn progress(&self) -> StressProgress {
        let now = self.clock.now_ms();
        let guard = self.lock_inner();
        match guard.as_ref() {
            Some(session) => progress_for(session, now),
            None => StressProgress::idle(),
        }
    }

    /// Para a sessão atual e mata todos os filhos (sem sessão, `idle`).
    pub fn stop(&self) -> StressStopResult {
        self.stop_session()
    }

    /// Encerramento do app (`RunEvent::Exit`): garante que nenhum filho fique
    /// órfão.
    pub fn shutdown(&self) {
        let _ = self.stop_session();
    }

    fn stop_session(&self) -> StressStopResult {
        let taken = self.lock_inner().take();
        let Some(session) = taken else {
            return StressStopResult::idle();
        };
        let now = self.clock.now_ms();
        session.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = session.ticker {
            if handle.thread().id() != thread::current().id() {
                let _ = handle.join();
            }
        }
        let mut children = session.children;
        for slot in children.iter_mut() {
            slot.handle.kill();
        }
        let elapsed_ms = now.saturating_sub(session.started_at_ms).max(0) as u64;
        let checksum_ok = session.flags.checksum_ok();
        logger::info(
            "benchmark",
            &format!(
                "teste de estresse parado após {} s — {} processo(s) encerrado(s)",
                (elapsed_ms as f64 / 1000.0).round() as u64,
                session.threads
            ),
        );
        StressStopResult::stopped(elapsed_ms, checksum_ok)
    }
}

impl Drop for StressManager {
    fn drop(&mut self) {
        let _ = self.stop_session();
    }
}

// Testes co-localizados (lógica pura, watchdog, sessão com fakes e stream).
#[cfg(test)]
#[path = "stress.test.rs"]
mod tests;
