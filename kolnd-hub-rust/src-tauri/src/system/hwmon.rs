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

/// Processo resumido exibido na aba Monitor (nome só na tela, nunca em log).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwProcess {
    pub pid: u32,
    pub name: String,
    pub working_set_bytes: u64,
    /// Tempo de CPU acumulado (kernel + user) em milissegundos; a UI calcula a
    /// variação entre amostras para estimar o uso por processo.
    pub cpu_time_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwmonSnapshot {
    pub captured_at: String,
    pub cpu_usage_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_model: Option<String>,
    /// Uso da GPU em % (NVML); `None` sem driver compatível → "Indisponível".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_usage_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_used_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_total_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_temp_c: Option<f64>,
    pub ram_used_percent: f64,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_disk_free_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_disk_free_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_disk_total_bytes: Option<u64>,
    /// Contadores acumulados de rede (todas as interfaces ativas, menos loopback).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub net_rx_bytes_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub net_tx_bytes_total: Option<u64>,
    /// Maiores processos por memória de trabalho (máximo 12).
    #[serde(default)]
    pub processes: Vec<HwProcess>,
    /// `true` quando a DLL do PawnIO está instalada (sensores avançados).
    #[serde(default)]
    pub sensors_installed: bool,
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
    use super::{CpuTimes, HwProcess};
    use std::ffi::c_void;
    use std::mem::size_of;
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

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_VM_READ: u32 = 0x0010;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GetDiskFreeSpaceExW(
            directory_name: *const u16,
            free_bytes_available: *mut u64,
            total_number_of_bytes: *mut u64,
            total_number_of_free_bytes: *mut u64,
        ) -> i32;
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> *mut c_void;
        fn Process32FirstW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: *mut c_void, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> *mut c_void;
        fn GetProcessTimes(
            process: *mut c_void,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    #[link(name = "psapi")]
    unsafe extern "system" {
        fn GetProcessMemoryInfo(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }

    #[link(name = "iphlpapi")]
    unsafe extern "system" {
        fn GetIfTable(table: *mut u8, size: *mut u32, order: i32) -> u32;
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

    /// Lê a tabela `MIB_IFROW` (860 bytes por linha) e soma os octetos
    /// recebidos/enviados das interfaces ativas, ignorando loopback.
    pub fn parse_if_table(bytes: &[u8]) -> Option<(u64, u64)> {
        if bytes.len() < 4 {
            return None;
        }
        let entries = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        let row_size = 860usize;
        if bytes.len() < 4 + entries.saturating_mul(row_size) {
            return None;
        }
        let mut rx: u64 = 0;
        let mut tx: u64 = 0;
        for index in 0..entries {
            let offset = 4 + index * row_size;
            let row = &bytes[offset..offset + row_size];
            let read = |at: usize| -> u32 {
                u32::from_le_bytes([row[at], row[at + 1], row[at + 2], row[at + 3]])
            };
            let if_type = read(516);
            let oper_status = read(544);
            // IF_OPER_STATUS_UP = 1; IF_TYPE_SOFTWARE_LOOPBACK = 24.
            if oper_status != 1 || if_type == 24 {
                continue;
            }
            rx = rx.saturating_add(u64::from(read(552)));
            tx = tx.saturating_add(u64::from(read(576)));
        }
        Some((rx, tx))
    }

    pub fn network_totals() -> Option<(u64, u64)> {
        let mut size: u32 = 0;
        // SAFETY: primeira chamada só consulta o tamanho necessário.
        let code = unsafe { GetIfTable(std::ptr::null_mut(), &mut size, 0) };
        if code != 122 || size == 0 || size > 4 * 1024 * 1024 {
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        // SAFETY: buffer tem `size` bytes e fica vivo durante a chamada.
        let code = unsafe { GetIfTable(buffer.as_mut_ptr(), &mut size, 0) };
        if code != 0 {
            return None;
        }
        parse_if_table(&buffer)
    }

    fn process_cpu_time_ms(handle: *mut c_void) -> u64 {
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        // SAFETY: handles e structs válidos durante a chamada.
        let ok =
            unsafe { GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) };
        if ok == 0 {
            return 0;
        }
        kernel.to_u64().saturating_add(user.to_u64()) / 10_000
    }

    fn process_memory_bytes(handle: *mut c_void) -> u64 {
        let mut counters = ProcessMemoryCounters {
            cb: size_of::<ProcessMemoryCounters>() as u32,
            page_fault_count: 0,
            peak_working_set_size: 0,
            working_set_size: 0,
            quota_peak_paged_pool_usage: 0,
            quota_paged_pool_usage: 0,
            quota_peak_non_paged_pool_usage: 0,
            quota_non_paged_pool_usage: 0,
            pagefile_usage: 0,
            peak_pagefile_usage: 0,
        };
        // SAFETY: `counters.cb` preenchido e struct viva durante a chamada.
        let ok = unsafe { GetProcessMemoryInfo(handle, &mut counters, counters.cb) };
        if ok == 0 {
            return 0;
        }
        counters.working_set_size as u64
    }

    fn wide_to_string(wide: &[u16]) -> String {
        let end = wide
            .iter()
            .position(|value| *value == 0)
            .unwrap_or(wide.len());
        String::from_utf16_lossy(&wide[..end]).trim().to_owned()
    }

    /// Maiores processos por memória de trabalho (até `max_processes`).
    pub fn top_processes(max_processes: usize) -> Vec<HwProcess> {
        // SAFETY: snapshot é fechado ao final; INVALID_HANDLE_VALUE é tratado.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut entry = ProcessEntry32W {
            dw_size: size_of::<ProcessEntry32W>() as u32,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0u16; 260],
        };
        let mut processes = Vec::new();
        // SAFETY: entry tem dw_size preenchido e snapshot é válido.
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) };
        while more != 0 {
            let pid = entry.th32_process_id;
            let name = wide_to_string(&entry.sz_exe_file);
            if pid > 4 && !name.is_empty() && name.chars().count() <= 120 {
                // SAFETY: OpenProcess devolve handle válido ou nulo; fechado abaixo.
                let handle = unsafe {
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid)
                };
                if !handle.is_null() {
                    let working_set = process_memory_bytes(handle);
                    let cpu_time_ms = process_cpu_time_ms(handle);
                    // SAFETY: handle foi aberto acima por esta função.
                    unsafe {
                        CloseHandle(handle);
                    }
                    if working_set > 0 {
                        processes.push(HwProcess {
                            pid,
                            name,
                            working_set_bytes: working_set,
                            cpu_time_ms,
                        });
                    }
                }
            }
            entry.dw_size = size_of::<ProcessEntry32W>() as u32;
            // SAFETY: entry/snapshot continuam válidos e `more` controla o loop.
            more = unsafe { Process32NextW(snapshot, &mut entry) };
        }
        // SAFETY: snapshot foi aberto acima por esta função.
        unsafe {
            CloseHandle(snapshot);
        }
        processes.sort_by(|left, right| {
            right
                .working_set_bytes
                .cmp(&left.working_set_bytes)
                .then_with(|| left.name.cmp(&right.name))
        });
        processes.truncate(max_processes);
        processes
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

/// (livre, total) do volume do sistema.
pub fn disk_space_bytes() -> Option<(u64, u64)> {
    let drive = system_drive_path();
    let path = std::path::Path::new(&drive);
    #[cfg(windows)]
    let space = win::disk_space(path);
    #[cfg(not(windows))]
    let space: Option<(u64, u64)> = {
        let _ = path;
        None
    };
    space.filter(|(_, total)| *total > 0)
}

/// Percentual livre do volume do sistema.
pub fn disk_free_percent() -> Option<f64> {
    disk_free_percent_from(disk_space_bytes())
}

/// Percentual livre a partir de `(livre, total)`.
pub fn disk_free_percent_from(space: Option<(u64, u64)>) -> Option<f64> {
    let (available, total) = space?;
    if total == 0 {
        return None;
    }
    Some(((available as f64 / total as f64) * 100.0).clamp(0.0, 100.0))
}

/// Caminho esperado da DLL do PawnIO (sensores avançados instalados).
pub fn pawnio_dll_path(program_files: &std::path::Path) -> std::path::PathBuf {
    program_files.join("PawnIO").join("PawnIOLib.dll")
}

/// `true` quando a DLL do PawnIO está instalada (não garante leitura elevada).
pub fn pawnio_installed() -> bool {
    let roots = [
        std::env::var_os("ProgramW6432"),
        std::env::var_os("ProgramFiles"),
    ];
    for root in roots.into_iter().flatten() {
        if root.is_empty() {
            continue;
        }
        if pawnio_dll_path(std::path::Path::new(&root)).is_file() {
            return true;
        }
    }
    false
}

fn network_totals() -> Option<(u64, u64)> {
    #[cfg(windows)]
    {
        win::network_totals()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn top_processes(max_processes: usize) -> Vec<HwProcess> {
    #[cfg(windows)]
    {
        win::top_processes(max_processes)
    }
    #[cfg(not(windows))]
    {
        let _ = max_processes;
        Vec::new()
    }
}

/// Soma simples de dois contadores `u32` (exposta para testes da tabela MIB).
#[cfg(windows)]
pub fn parse_if_table_for_test(bytes: &[u8]) -> Option<(u64, u64)> {
    win::parse_if_table(bytes)
}

/// Métricas leves para a sobreposição (HUD): sem listar processos, disco ou
/// rede — só CPU/RAM/GPU, coletadas apenas enquanto a janela está visível.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudMetrics {
    pub cpu_usage_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_model: Option<String>,
    pub ram_used_percent: f64,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_usage_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_used_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gpu_vram_total_mb: Option<u64>,
}

/// Coleta leve para o payload `hud:update` (sem top processos/rede/disco).
pub fn collect_hud_metrics() -> HudMetrics {
    let hardware = detect_hardware();
    let memory = collect_memory_snapshot();
    let gpu = crate::system::gpu::read_gpu();
    HudMetrics {
        cpu_usage_percent: sample_cpu_usage(),
        cpu_model: hardware.cpu_name,
        ram_used_percent: memory.used_percent.clamp(0.0, 100.0),
        ram_used_bytes: memory.used_bytes,
        ram_total_bytes: memory.total_bytes,
        gpu_model: gpu.model,
        gpu_usage_percent: gpu.usage_percent,
        gpu_vram_used_mb: gpu.vram_used_mb,
        gpu_vram_total_mb: gpu.vram_total_mb,
    }
}

/// Coleta uma amostra leve do hardware (para o evento e para Saúde).
pub fn collect_hwmon_snapshot() -> HwmonSnapshot {
    let hardware = detect_hardware();
    let gpu = crate::system::gpu::read_gpu();
    let memory = collect_memory_snapshot();
    let disk = disk_space_bytes();
    let net = network_totals();
    HwmonSnapshot {
        captured_at: now_iso(),
        cpu_usage_percent: sample_cpu_usage(),
        cpu_model: hardware.cpu_name,
        gpu_model: gpu.model,
        gpu_usage_percent: gpu.usage_percent,
        gpu_vram_used_mb: gpu.vram_used_mb,
        gpu_vram_total_mb: gpu.vram_total_mb,
        gpu_temp_c: gpu.temp_c,
        ram_used_percent: memory.used_percent.clamp(0.0, 100.0),
        ram_used_bytes: memory.used_bytes,
        ram_total_bytes: memory.total_bytes,
        system_disk_free_percent: disk_free_percent_from(disk),
        system_disk_free_bytes: disk.map(|(available, _)| available),
        system_disk_total_bytes: disk.map(|(_, total)| total),
        net_rx_bytes_total: net.map(|(rx, _)| rx),
        net_tx_bytes_total: net.map(|(_, tx)| tx),
        processes: top_processes(12),
        sensors_installed: pawnio_installed(),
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
