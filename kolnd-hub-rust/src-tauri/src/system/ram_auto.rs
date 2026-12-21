//! Limpeza automática programada da memória RAM (aba Memória em Meu PC).
//!
//! - preferência persistida em `%APPDATA%\kolnd-hub\system\ram-auto.json`
//!   (arquivo próprio do módulo, fora do `ConfigStore`, escrito de forma
//!   atômica e lido de forma tolerante; ausente/corrompido cai no padrão);
//! - padrão: **ativada a cada 10 minutos** (faixa validada de 1 a 60 min);
//! - a primeira execução só acontece depois do intervalo completo (não roda
//!   imediatamente no boot), e cada execução seguinte é agendada a partir do
//!   término da anterior (nunca duas ao mesmo tempo);
//! - executa somente `trim_working_sets` (working sets, sem UAC, sem fechar
//!   programas). A limpeza standby com UAC continua sendo só por ação explícita
//!   do usuário;
//! - thread própria (`kolnd-ram-auto`) com espera por `Condvar`; desligar a
//!   preferência encerra o agendamento/thread e `shutdown` (saída do app) para
//!   e faz join; nada disso bloqueia o IPC (comandos usam `spawn_blocking`);
//! - evento `system:ram-auto` (payload `RamAutoStatus`) a cada início, término
//!   e alteração de preferência, além do estado exposto por `system_ram_auto_get`.

#![allow(dead_code)]

use crate::logger;
use crate::system::iso8601_utc;
use crate::system::memory::{trim_working_sets, RamOptimizeResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write as IoWrite;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, UNIX_EPOCH};

pub const RAM_AUTO_EVENT: &str = "system:ram-auto";
pub const RAM_AUTO_MIN_INTERVAL_MINUTES: u64 = 1;
pub const RAM_AUTO_MAX_INTERVAL_MINUTES: u64 = 60;
pub const RAM_AUTO_DEFAULT_INTERVAL_MINUTES: u64 = 10;
/// Decisão: ativada por padrão com 10 min (operação não elevada, sem UAC).
pub const RAM_AUTO_DEFAULT_ENABLED: bool = true;
pub const RAM_AUTO_PREFS_FILE: &str = "ram-auto.json";
const SAVE_ERROR: &str = "Não foi possível salvar a preferência da limpeza automática.";
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RamAutoPrefs {
    pub enabled: bool,
    pub interval_minutes: u64,
}

impl Default for RamAutoPrefs {
    fn default() -> Self {
        Self {
            enabled: RAM_AUTO_DEFAULT_ENABLED,
            interval_minutes: RAM_AUTO_DEFAULT_INTERVAL_MINUTES,
        }
    }
}

/// Estado completo exposto à UI e emitido em `system:ram-auto`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RamAutoStatus {
    pub enabled: bool,
    pub interval_minutes: u64,
    /// `disabled`, `scheduled` ou `running`.
    pub state: String,
    pub running: bool,
    pub min_interval_minutes: u64,
    pub max_interval_minutes: u64,
    pub default_interval_minutes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_freed_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_trimmed_processes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run_in_ms: Option<u64>,
}

/// Relógio em milissegundos desde a época (injetável nos testes).
pub trait RamAutoClock: Send + Sync {
    fn now_ms(&self) -> u64;
}

pub struct SystemRamClock;

impl SystemRamClock {
    fn epoch_ms() -> u64 {
        u64::try_from(crate::store_schema::now_ms()).unwrap_or(0)
    }
}

impl RamAutoClock for SystemRamClock {
    fn now_ms(&self) -> u64 {
        Self::epoch_ms()
    }
}

type RamTrimFn = Arc<dyn Fn() -> RamOptimizeResult + Send + Sync>;
type RamEmitFn = Arc<dyn Fn(&RamAutoStatus) + Send + Sync>;

fn iso_from_epoch_ms(ms: u64) -> String {
    iso8601_utc(UNIX_EPOCH + Duration::from_millis(ms))
}

// ── Normalização e validação (lógica pura, testada) ───────────────────────

/// Normaliza o intervalo: número finito é arredondado e preso a 1–60;
/// qualquer outro tipo volta ao padrão de 10 minutos.
pub fn normalize_ram_auto_interval_minutes(value: Option<&Value>) -> u64 {
    let Some(raw) = value else {
        return RAM_AUTO_DEFAULT_INTERVAL_MINUTES;
    };
    let Some(number) = raw.as_f64() else {
        return RAM_AUTO_DEFAULT_INTERVAL_MINUTES;
    };
    if !number.is_finite() {
        return RAM_AUTO_DEFAULT_INTERVAL_MINUTES;
    }
    let rounded = number.round();
    if rounded < RAM_AUTO_MIN_INTERVAL_MINUTES as f64 {
        RAM_AUTO_MIN_INTERVAL_MINUTES
    } else if rounded > RAM_AUTO_MAX_INTERVAL_MINUTES as f64 {
        RAM_AUTO_MAX_INTERVAL_MINUTES
    } else {
        rounded as u64
    }
}

/// Preferências normalizadas dentro da faixa (usado antes de gravar/agendar).
pub fn normalize_ram_auto_prefs_value(prefs: &RamAutoPrefs) -> RamAutoPrefs {
    let interval = prefs
        .interval_minutes
        .clamp(RAM_AUTO_MIN_INTERVAL_MINUTES, RAM_AUTO_MAX_INTERVAL_MINUTES);
    RamAutoPrefs {
        enabled: prefs.enabled,
        interval_minutes: interval,
    }
}

/// Lê preferências de forma tolerante (documento JSON vindo do disco).
pub fn normalize_ram_auto_prefs(input: &Value) -> RamAutoPrefs {
    let Some(map) = input.as_object() else {
        return RamAutoPrefs::default();
    };
    let defaults = RamAutoPrefs::default();
    let enabled = map
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(defaults.enabled);
    let interval_minutes = normalize_ram_auto_interval_minutes(map.get("intervalMinutes"));
    RamAutoPrefs {
        enabled,
        interval_minutes,
    }
}

// ── Persistência atômica (arquivo próprio do módulo) ──────────────────────

/// `%APPDATA%\kolnd-hub\system\ram-auto.json`.
pub fn ram_auto_prefs_path_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("kolnd-hub")
        .join("system")
        .join(RAM_AUTO_PREFS_FILE)
}

/// `%APPDATA%\kolnd-hub\system\ram-auto.json` (best-effort).
pub fn default_ram_auto_prefs_path() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(ram_auto_prefs_path_in(Path::new(&appdata)))
}

/// Leitura tolerante: ausente/corrompido/inválido cai no padrão seguro.
pub fn load_ram_auto_prefs(path: &Path) -> RamAutoPrefs {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_ram_auto_prefs(&value),
            Err(err) => {
                logger::warn(
                    "ram-auto",
                    &format!("preferências da limpeza automática inválidas; usando padrão: {err}"),
                );
                RamAutoPrefs::default()
            }
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => RamAutoPrefs::default(),
        Err(err) => {
            logger::warn(
                "ram-auto",
                &format!("falha ao ler preferências da limpeza automática; usando padrão: {err}"),
            );
            RamAutoPrefs::default()
        }
    }
}

fn temp_path_for(path: &Path) -> PathBuf {
    let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(RAM_AUTO_PREFS_FILE);
    let temp_name = format!("{file_name}.tmp-{}-{counter}", std::process::id());
    match path.parent() {
        Some(parent) => parent.join(temp_name),
        None => PathBuf::from(temp_name),
    }
}

/// Escrita atômica: temporário na mesma pasta + flush/sync + rename.
pub fn save_ram_auto_prefs(path: &Path, prefs: &RamAutoPrefs) -> Result<(), ()> {
    let normalized = normalize_ram_auto_prefs_value(prefs);
    let mut bytes = serde_json::to_vec_pretty(&normalized).map_err(|_| ())?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|_| ())?;
        }
    }
    let temp_path = temp_path_for(path);
    let write_result = (|| -> Result<(), ()> {
        let mut file = fs::File::create(&temp_path).map_err(|_| ())?;
        file.write_all(&bytes).map_err(|_| ())?;
        file.flush().map_err(|_| ())?;
        file.sync_all().map_err(|_| ())?;
        drop(file);
        fs::rename(&temp_path, path).map_err(|_| ())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result
}

// ── Agendamento e worker ──────────────────────────────────────────────────

struct Inner {
    prefs: RamAutoPrefs,
    running: bool,
    stop: bool,
    next_due_ms: Option<u64>,
    last_run_at: Option<String>,
    last_ok: Option<bool>,
    last_freed_bytes: Option<u64>,
    last_trimmed_processes: Option<u64>,
    last_error: Option<String>,
}

struct Shared {
    inner: Mutex<Inner>,
    wake: Condvar,
}

fn lock_inner(shared: &Shared) -> MutexGuard<'_, Inner> {
    shared
        .inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn wait_condvar<'a>(condvar: &Condvar, guard: MutexGuard<'a, Inner>) -> MutexGuard<'a, Inner> {
    condvar
        .wait(guard)
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn wait_timeout<'a>(
    condvar: &Condvar,
    guard: MutexGuard<'a, Inner>,
    duration: Duration,
) -> MutexGuard<'a, Inner> {
    condvar
        .wait_timeout(guard, duration)
        .map(|(guard, _)| guard)
        .unwrap_or_else(|poisoned| poisoned.into_inner().0)
}

fn build_status(inner: &Inner, now_ms: u64, minute_ms: u64) -> RamAutoStatus {
    let state = if inner.running {
        "running"
    } else if inner.prefs.enabled {
        "scheduled"
    } else {
        "disabled"
    };
    let (next_run_at, next_run_in_ms) = if inner.prefs.enabled {
        match inner.next_due_ms {
            Some(due) => (
                Some(iso_from_epoch_ms(due)),
                Some(due.saturating_sub(now_ms)),
            ),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    let _ = minute_ms;
    RamAutoStatus {
        enabled: inner.prefs.enabled,
        interval_minutes: inner.prefs.interval_minutes,
        state: state.to_owned(),
        running: inner.running,
        min_interval_minutes: RAM_AUTO_MIN_INTERVAL_MINUTES,
        max_interval_minutes: RAM_AUTO_MAX_INTERVAL_MINUTES,
        default_interval_minutes: RAM_AUTO_DEFAULT_INTERVAL_MINUTES,
        last_run_at: inner.last_run_at.clone(),
        last_ok: inner.last_ok,
        last_freed_bytes: inner.last_freed_bytes,
        last_trimmed_processes: inner.last_trimmed_processes,
        last_error: inner.last_error.clone(),
        next_run_at,
        next_run_in_ms,
    }
}

fn apply_result(
    inner: &mut Inner,
    result: &RamOptimizeResult,
    finished_at_ms: u64,
    minute_ms: u64,
) {
    inner.last_run_at = Some(iso_from_epoch_ms(finished_at_ms));
    inner.last_ok = Some(result.ok);
    inner.last_freed_bytes = Some(result.freed_bytes);
    inner.last_trimmed_processes = result.trimmed_processes;
    inner.last_error = result.error.clone();
    inner.next_due_ms = if inner.prefs.enabled {
        Some(finished_at_ms.saturating_add(inner.prefs.interval_minutes.saturating_mul(minute_ms)))
    } else {
        None
    };
}

fn log_result(result: &RamOptimizeResult) {
    if result.ok {
        logger::info(
            "ram-auto",
            &format!(
                "limpeza automática concluída: {} processo(s) ajustado(s), {} byte(s) liberados",
                result.trimmed_processes.unwrap_or(0),
                result.freed_bytes
            ),
        );
    } else {
        logger::warn(
            "ram-auto",
            &format!(
                "limpeza automática não concluiu: {}",
                result.error.as_deref().unwrap_or("erro desconhecido")
            ),
        );
    }
}

enum WorkerAction {
    Stop,
    Wait(Duration),
    WaitForever,
    Run(RamAutoStatus),
}

fn worker_loop(
    shared: Arc<Shared>,
    clock: Arc<dyn RamAutoClock>,
    trim: RamTrimFn,
    emit: RamEmitFn,
    minute_ms: u64,
) {
    loop {
        let action = {
            let mut inner = lock_inner(&shared);
            if inner.stop {
                WorkerAction::Stop
            } else if !inner.prefs.enabled || inner.running {
                // Desligada: timer parado (thread ociosa até ser notificada ou o shutdown).
                WorkerAction::WaitForever
            } else {
                match inner.next_due_ms {
                    Some(due) => {
                        let now = clock.now_ms();
                        if now >= due {
                            inner.running = true;
                            let status = build_status(&inner, clock.now_ms(), minute_ms);
                            WorkerAction::Run(status)
                        } else {
                            let wait_ms = due.saturating_sub(now).clamp(1, 60_000);
                            WorkerAction::Wait(Duration::from_millis(wait_ms))
                        }
                    }
                    None => WorkerAction::WaitForever,
                }
            }
        };
        match action {
            WorkerAction::Stop => break,
            WorkerAction::Wait(duration) => {
                let inner = lock_inner(&shared);
                drop(wait_timeout(&shared.wake, inner, duration));
            }
            WorkerAction::WaitForever => {
                let inner = lock_inner(&shared);
                drop(wait_condvar(&shared.wake, inner));
            }
            WorkerAction::Run(status) => {
                emit(&status);
                let result = (trim)();
                let finished_at = clock.now_ms();
                let (finished_status, stopped) = {
                    let mut inner = lock_inner(&shared);
                    inner.running = false;
                    apply_result(&mut inner, &result, finished_at, minute_ms);
                    let status = build_status(&inner, clock.now_ms(), minute_ms);
                    (status, inner.stop)
                };
                log_result(&result);
                if !stopped {
                    emit(&finished_status);
                }
            }
        }
    }
}

/// Serviço compartilhado: preferências, agendamento e thread do timer.
pub struct RamAutoService {
    path: Option<PathBuf>,
    shared: Arc<Shared>,
    clock: Arc<dyn RamAutoClock>,
    minute_ms: u64,
    trim: RamTrimFn,
    emit: RamEmitFn,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl RamAutoService {
    fn build(
        path: Option<PathBuf>,
        clock: Arc<dyn RamAutoClock>,
        trim: RamTrimFn,
        emit: RamEmitFn,
        minute_ms: u64,
    ) -> Self {
        let prefs = path.as_deref().map(load_ram_auto_prefs).unwrap_or_default();
        let prefs = normalize_ram_auto_prefs_value(&prefs);
        let now = clock.now_ms();
        let next_due_ms = if prefs.enabled {
            Some(now.saturating_add(prefs.interval_minutes.saturating_mul(minute_ms)))
        } else {
            None
        };
        let inner = Inner {
            prefs,
            running: false,
            stop: false,
            next_due_ms,
            last_run_at: None,
            last_ok: None,
            last_freed_bytes: None,
            last_trimmed_processes: None,
            last_error: None,
        };
        Self {
            path,
            shared: Arc::new(Shared {
                inner: Mutex::new(inner),
                wake: Condvar::new(),
            }),
            clock,
            minute_ms,
            trim,
            emit,
            handle: Mutex::new(None),
        }
    }

    /// Produção: `%APPDATA%\kolnd-hub\system\ram-auto.json`, relógio real e
    /// trim não elevado (`trim_working_sets`). O callback recebe os status
    /// para emitir `system:ram-auto`.
    pub fn open_default<E>(emit: E) -> Self
    where
        E: Fn(&RamAutoStatus) + Send + Sync + 'static,
    {
        let trim: RamTrimFn = Arc::new(trim_working_sets);
        Self::build(
            default_ram_auto_prefs_path(),
            Arc::new(SystemRamClock),
            trim,
            Arc::new(emit),
            60_000,
        )
    }

    /// Serviço em memória com dependências injetadas (testes sem disco/rede).
    pub fn in_memory_with(clock: Arc<dyn RamAutoClock>, trim: RamTrimFn, emit: RamEmitFn) -> Self {
        Self::build(None, clock, trim, emit, 60_000)
    }

    /// Serviço apontando para um arquivo específico (testes de persistência).
    pub fn with_file(
        path: PathBuf,
        clock: Arc<dyn RamAutoClock>,
        trim: RamTrimFn,
        emit: RamEmitFn,
    ) -> Self {
        Self::build(Some(path), clock, trim, emit, 60_000)
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub fn status(&self) -> RamAutoStatus {
        let inner = lock_inner(&self.shared);
        build_status(&inner, self.clock.now_ms(), self.minute_ms)
    }

    /// Inicia (se necessário) a thread do timer. Se a preferência estiver
    /// desligada, a thread fica ociosa e nenhum timer fica pendente.
    pub fn start(&self) {
        self.ensure_worker_running();
        let status = self.status();
        if status.enabled {
            logger::info(
                "ram-auto",
                &format!(
                    "limpeza automática agendada (a cada {} min; somente trim, sem UAC)",
                    status.interval_minutes
                ),
            );
        } else {
            logger::info("ram-auto", "limpeza automática desligada");
        }
    }

    fn ensure_worker_running(&self) {
        let mut slot = self
            .handle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let needs_spawn = match slot.as_ref() {
            Some(handle) => handle.is_finished(),
            None => true,
        };
        if !needs_spawn {
            return;
        }
        if let Some(previous) = slot.take() {
            let _ = previous.join();
        }
        let shared = Arc::clone(&self.shared);
        let clock = Arc::clone(&self.clock);
        let trim = Arc::clone(&self.trim);
        let emit = Arc::clone(&self.emit);
        let minute_ms = self.minute_ms;
        let spawned = thread::Builder::new()
            .name("kolnd-ram-auto".to_owned())
            .spawn(move || worker_loop(shared, clock, trim, emit, minute_ms));
        match spawned {
            Ok(handle) => *slot = Some(handle),
            Err(err) => logger::warn(
                "ram-auto",
                &format!("não foi possível iniciar o timer: {err}"),
            ),
        }
    }

    /// Valida, persiste (quando há arquivo) e (re)agenda conforme a nova
    /// preferência. Em falha de escrita o estado anterior permanece intacto.
    pub fn set_prefs(&self, prefs: RamAutoPrefs) -> Result<RamAutoStatus, String> {
        let next = normalize_ram_auto_prefs_value(&prefs);
        let (status, changed) = {
            let mut inner = lock_inner(&self.shared);
            let changed = inner.prefs != next;
            if let Some(path) = self.path.as_deref() {
                if save_ram_auto_prefs(path, &next).is_err() {
                    logger::error(
                        "ram-auto",
                        "falha ao gravar preferências da limpeza automática",
                    );
                    return Err(SAVE_ERROR.to_owned());
                }
            }
            if changed {
                inner.prefs = next;
                inner.next_due_ms = if inner.prefs.enabled {
                    Some(self.clock.now_ms().saturating_add(
                        inner.prefs.interval_minutes.saturating_mul(self.minute_ms),
                    ))
                } else {
                    None
                };
                self.shared.wake.notify_all();
            }
            (
                build_status(&inner, self.clock.now_ms(), self.minute_ms),
                changed,
            )
        };
        if changed {
            (self.emit)(&status);
            if status.enabled {
                self.ensure_worker_running();
            }
        }
        Ok(status)
    }

    /// Para o timer e encerra a thread (usado na saída do app e em testes).
    pub fn shutdown(&self) {
        {
            let mut inner = lock_inner(&self.shared);
            inner.stop = true;
            inner.next_due_ms = None;
            self.shared.wake.notify_all();
        }
        let handle = {
            let mut slot = self
                .handle
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            slot.take()
        };
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }
}

impl Drop for RamAutoService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
#[path = "ram_auto.test.rs"]
mod tests;
