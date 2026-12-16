//! Monitor de hardware leve (Task 13): amostragem contínua de uso de CPU,
//! memória, disco do sistema e identificação de CPU/GPU, exposta via evento
//! IPC (`system:hwmon`) enquanto a tela estiver aberta.
//!
//! A amostragem é barata (APIs nativas do Windows, sem PowerShell a cada
//! ciclo); o modelo de CPU/GPU vem do cache da detecção local já usada em
//! "I CAN RUN?". Sem telemetria: nada sai da máquina.

#![allow(dead_code)]

use crate::games::can_run::detect_hardware;
use crate::logger;
use crate::system::{memory::collect_memory_snapshot, now_iso};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub const HWMON_INTERVAL_MIN_MS: u64 = 100;
pub const HWMON_INTERVAL_MAX_MS: u64 = 2_000;
pub const HWMON_INTERVAL_STEP_MS: u64 = 100;
pub const HWMON_INTERVAL_DEFAULT_MS: u64 = 500;
pub const HWMON_EVENT: &str = "system:hwmon";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwmonSnapshot {
    pub captured_at: String,
    pub cpu_usage_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_model: Option<String>,
    pub ram_used_percent: f64,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_disk_free_percent: Option<f64>,
}

/// Normaliza o intervalo de polling (múltiplo de 100 ms entre 100 e 2000 ms).
pub fn normalize_interval_ms(input: Option<u64>) -> u64 {
    let Some(value) = input else {
        return HWMON_INTERVAL_DEFAULT_MS;
    };
    let stepped =
        ((value + HWMON_INTERVAL_STEP_MS / 2) / HWMON_INTERVAL_STEP_MS) * HWMON_INTERVAL_STEP_MS;
    stepped.clamp(HWMON_INTERVAL_MIN_MS, HWMON_INTERVAL_MAX_MS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CpuTimes {
    pub idle: u64,
    pub kernel: u64,
    pub user: u64,
}

/// Calcula o uso de CPU (%) entre duas leituras de `GetSystemTimes`.
/// `kernel` inclui o tempo ocioso; total = kernel + user.
pub fn cpu_usage_from_delta(previous: CpuTimes, current: CpuTimes) -> Option<f64> {
    let idle = current.idle.checked_sub(previous.idle)?;
    let kernel = current.kernel.checked_sub(previous.kernel)?;
    let user = current.user.checked_sub(previous.user)?;
    let total = kernel.checked_add(user)?;
    if total == 0 {
        return None;
    }
    let busy = total.saturating_sub(idle);
    Some(((busy as f64 / total as f64) * 100.0).clamp(0.0, 100.0))
}

#[cfg(windows)]
mod win {
    use super::CpuTimes;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    impl FileTime {
        fn to_u64(&self) -> u64 {
            (u64::from(self.high) << 32) | u64::from(self.low)
        }
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GetDiskFreeSpaceExW(
            directory_name: *const u16,
            free_bytes_available: *mut u64,
            total_number_of_bytes: *mut u64,
            total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    pub fn read_cpu_times() -> Option<CpuTimes> {
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        // SAFETY: structs #[repr(C)] válidas e vivas durante a chamada.
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
        if ok == 0 {
            return None;
        }
        Some(CpuTimes {
            idle: idle.to_u64(),
            kernel: kernel.to_u64(),
            user: user.to_u64(),
        })
    }

    /// (livre, total) em bytes do volume que contém `path`.
    pub fn disk_space(path: &Path) -> Option<(u64, u64)> {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut available: u64 = 0;
        let mut total: u64 = 0;
        let mut free: u64 = 0;
        // SAFETY: `wide` termina em NUL e os ponteiros de saída estão vivos.
        let ok =
            unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, &mut total, &mut free) };
        if ok == 0 || total == 0 {
            return None;
        }
        Some((available, total))
    }
}

fn read_cpu_times() -> Option<CpuTimes> {
    #[cfg(windows)]
    {
        win::read_cpu_times()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Uso de CPU (%) por amostragem curta (delta de ~150 ms) via API nativa.
pub fn sample_cpu_usage() -> Option<f64> {
    let previous = read_cpu_times()?;
    thread::sleep(Duration::from_millis(150));
    let current = read_cpu_times()?;
    cpu_usage_from_delta(previous, current)
}

/// Caminho do volume do sistema (`%SystemDrive%\`), sem rótulo de volume.
pub fn system_drive_path() -> String {
    let drive = std::env::var("SystemDrive")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "C:".to_owned());
    format!("{drive}\\")
}

/// Percentual livre do volume do sistema.
pub fn disk_free_percent() -> Option<f64> {
    let drive = system_drive_path();
    let path = std::path::Path::new(&drive);
    #[cfg(windows)]
    let space = win::disk_space(path);
    #[cfg(not(windows))]
    let space: Option<(u64, u64)> = None;
    let (available, total) = space?;
    if total == 0 {
        return None;
    }
    Some(((available as f64 / total as f64) * 100.0).clamp(0.0, 100.0))
}

/// Coleta uma amostra leve do hardware (para o evento e para Saúde).
pub fn collect_hwmon_snapshot() -> HwmonSnapshot {
    let hardware = detect_hardware();
    let memory = collect_memory_snapshot();
    HwmonSnapshot {
        captured_at: now_iso(),
        cpu_usage_percent: sample_cpu_usage(),
        cpu_model: hardware.cpu_name,
        gpu_model: hardware.gpu_name,
        ram_used_percent: memory.used_percent.clamp(0.0, 100.0),
        ram_used_bytes: memory.used_bytes,
        ram_total_bytes: memory.total_bytes,
        system_disk_free_percent: disk_free_percent(),
    }
}

/// Stream de amostragem contínua (thread única, sem sobreposição).
#[derive(Default)]
pub struct HwmonStream {
    stop: Mutex<Arc<AtomicBool>>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl HwmonStream {
    pub fn new() -> Self {
        Self {
            stop: Mutex::new(Arc::new(AtomicBool::new(false))),
            handle: Mutex::new(None),
        }
    }

    /// Inicia (ou reinicia) o stream; emite cada amostra pelo callback até `stop`.
    pub fn start<F>(&self, interval_ms: u64, emit: F) -> bool
    where
        F: Fn(HwmonSnapshot) + Send + 'static,
    {
        self.stop();
        let interval = normalize_interval_ms(Some(interval_ms));
        let stop = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.stop.lock() {
            *guard = Arc::clone(&stop);
        }
        let thread_stop = Arc::clone(&stop);
        let spawned = thread::Builder::new()
            .name("kolnd-hwmon".to_owned())
            .spawn(move || {
                while !thread_stop.load(Ordering::Acquire) {
                    let snapshot = collect_hwmon_snapshot();
                    emit(snapshot);
                    let mut remaining = interval;
                    while remaining > 0 && !thread_stop.load(Ordering::Acquire) {
                        let step = remaining.min(50);
                        thread::sleep(Duration::from_millis(step));
                        remaining -= step;
                    }
                }
            });
        match spawned {
            Ok(handle) => {
                if let Ok(mut guard) = self.handle.lock() {
                    *guard = Some(handle);
                }
                logger::debug("system", &format!("hwmon: stream iniciado ({interval} ms)"));
                true
            }
            Err(_) => {
                logger::warn("system", "hwmon: falha ao iniciar thread de amostragem");
                false
            }
        }
    }

    /// Sinaliza parada e aguarda a thread (best-effort).
    pub fn stop(&self) {
        if let Ok(guard) = self.stop.lock() {
            guard.store(true, Ordering::Release);
        }
        let handle = self.handle.lock().ok().and_then(|mut guard| guard.take());
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }

    pub fn is_running(&self) -> bool {
        self.handle
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }
}

impl Drop for HwmonStream {
    fn drop(&mut self) {
        self.stop();
    }
}

// Testes co-localizados (intervalo, delta de CPU e coleta real leve).
#[cfg(test)]
#[path = "hwmon.test.rs"]
mod tests;
