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
use crate::system::{memory::collect_memory_snapshot, now_iso, run_powershell};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub const HWMON_INTERVAL_MIN_MS: u64 = 100;
pub const HWMON_INTERVAL_MAX_MS: u64 = 2_000;
pub const HWMON_INTERVAL_STEP_MS: u64 = 100;
pub const HWMON_INTERVAL_DEFAULT_MS: u64 = 500;
pub const HWMON_EVENT: &str = "system:hwmon";

// ── Modelo de estimativa de potência (espelha `powerEstimate.ts` do Electron) ──
pub const TDP_BASE_W: f64 = 35.0;
pub const TDP_PER_CORE_W: f64 = 4.5;
pub const TDP_MIN_W: f64 = 45.0;
pub const TDP_MAX_W: f64 = 150.0;
pub const IDLE_FRACTION: f64 = 0.25;
pub const LOAD_FRACTION: f64 = 0.75;
pub const LOAD_EXPONENT: f64 = 1.2;
pub const PLATFORM_ESTIMATED_W: f64 = 30.0;

// ── Temperatura ACPI da CPU (aproximada, sem elevação) ──
pub const MIN_PLAUSIBLE_CPU_TEMP_C: f64 = 15.0;
pub const MAX_PLAUSIBLE_CPU_TEMP_C: f64 = 110.0;
pub const CPU_TEMP_CACHE_TTL: Duration = Duration::from_secs(10);
pub const CPU_TEMP_TIMEOUT_MS: u64 = 2_500;
pub const CPU_TEMP_SOURCE_ACPI: &str = "acpi";
pub const CPU_TEMP_SOURCE_MEASURED: &str = "measured";

/// Estado da bateria exposto ao Monitor (PCs de mesa não têm bateria).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BatteryStatus {
    pub present: bool,
    pub percent: Option<f64>,
    pub charging: Option<bool>,
    pub ac_online: Option<bool>,
}

impl BatteryStatus {
    pub fn absent() -> Self {
        Self {
            present: false,
            percent: None,
            charging: None,
            ac_online: None,
        }
    }
}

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
    /// Temperatura da CPU em °C (ACPI aproximada sem driver elevado).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_temp_c: Option<f64>,
    /// Origem de `cpu_temp_c` (`acpi` ou `measured`); ausente sem leitura.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_temp_source: Option<String>,
    /// Núcleos físicos detectados (ou lógicos como fallback).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_cores: Option<u32>,
    /// Potência da GPU medida pela NVML, em watts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_power_w: Option<f64>,
    /// Potência estimada da CPU (modelo fixo; nunca é medição).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cpu_power_estimated_w: Option<f64>,
    /// Consumo fixo estimado da plataforma (placa, RAM, SSDs, ventoinhas).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_power_estimated_w: Option<f64>,
    /// Soma estimada (CPU + GPU medida + plataforma); só existe com GPU medida.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_power_estimated_w: Option<f64>,
    #[serde(default)]
    pub battery_present: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_charging: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battery_ac_online: Option<bool>,
    /// Tempo desde o boot, em segundos.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uptime_seconds: Option<u64>,
}

/// `true` para a leitura de bateria presente e sem flag de "sem bateria"/desconhecido.
pub fn parse_battery_status(
    ac_line_status: u8,
    battery_flag: u8,
    battery_life_percent: u8,
) -> BatteryStatus {
    let ac_online = match ac_line_status {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    };
    // BatteryFlag: 128 = No system battery; 255 = Unknown status.
    let present = battery_flag != 128 && battery_flag != 255;
    if !present {
        return BatteryStatus {
            present: false,
            percent: None,
            charging: None,
            ac_online,
        };
    }
    let percent = if battery_life_percent <= 100 {
        Some(f64::from(battery_life_percent))
    } else {
        None
    };
    let charging = if battery_flag == 255 {
        None
    } else {
        // Bit 8 = Battery is charging.
        Some(battery_flag & 8 != 0)
    };
    BatteryStatus {
        present: true,
        percent,
        charging,
        ac_online,
    }
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

/// Classe térmica estimada em W (`35 + 4,5 × núcleos`, limitada a 45–150 W).
pub fn tdp_class_watts(cores: u32) -> Option<f64> {
    if cores == 0 {
        return None;
    }
    Some((TDP_BASE_W + TDP_PER_CORE_W * f64::from(cores)).clamp(TDP_MIN_W, TDP_MAX_W))
}

/// Potência estimada da CPU em W, arredondada a 0,1 W (modelo do Electron).
pub fn estimate_cpu_watts(cores: Option<u32>, usage_percent: Option<f64>) -> Option<f64> {
    let tdp_class = tdp_class_watts(cores?)?;
    let usage = usage_percent
        .filter(|value| value.is_finite())?
        .clamp(0.0, 100.0);
    let load_fraction = IDLE_FRACTION + LOAD_FRACTION * (usage / 100.0).powf(LOAD_EXPONENT);
    Some(round1(tdp_class * load_fraction))
}

/// Total estimado em W; `None` quando qualquer parcela obrigatória falta
/// (sem GPU medida o total não é apresentado).
pub fn estimate_total_watts(
    cpu_estimated_w: Option<f64>,
    gpu_watts: Option<f64>,
    platform_w: Option<f64>,
) -> Option<f64> {
    let cpu = cpu_estimated_w.filter(|value| value.is_finite() && *value >= 0.0)?;
    let gpu = gpu_watts.filter(|value| value.is_finite() && *value >= 0.0)?;
    let platform = platform_w.filter(|value| value.is_finite() && *value >= 0.0)?;
    Some(round1(cpu + gpu + platform))
}

/// Décimos de Kelvin (ACPI) → °C plausível (15–110 °C), arredondado a 0,1.
pub fn acpi_tenths_kelvin_to_celsius(tenths: i64) -> Option<f64> {
    if tenths <= 0 {
        return None;
    }
    let celsius = round1((tenths as f64) / 10.0 - 273.15);
    if (MIN_PLAUSIBLE_CPU_TEMP_C..=MAX_PLAUSIBLE_CPU_TEMP_C).contains(&celsius) {
        Some(celsius)
    } else {
        None
    }
}

/// Escolhe a maior temperatura ACPI válida entre as zonas (determinístico).
pub fn select_cpu_temp_from_acpi(zones: &[i64], thermal: &[i64]) -> Option<f64> {
    zones
        .iter()
        .chain(thermal.iter())
        .filter_map(|tenths| acpi_tenths_kelvin_to_celsius(*tenths))
        .reduce(f64::max)
}

fn json_i64(value: &serde_json::Value) -> Option<i64> {
    value
        .as_i64()
        .or_else(|| {
            value
                .as_f64()
                .filter(|n| n.is_finite())
                .map(|n| n.round() as i64)
        })
        .or_else(|| {
            value
                .as_str()
                .and_then(|text| text.trim().parse::<i64>().ok())
        })
}

fn json_i64_list(value: &serde_json::Value, key: &str) -> Vec<i64> {
    match value.get(key) {
        Some(serde_json::Value::Array(items)) => items.iter().filter_map(json_i64).collect(),
        Some(other) => json_i64(other).into_iter().collect(),
        None => Vec::new(),
    }
}

/// Parser tolerante da saída JSON do PowerShell de temperatura ACPI.
pub fn parse_acpi_temp_json(raw: &str) -> Option<f64> {
    let text = raw.trim().trim_start_matches('\u{feff}');
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end <= start {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(&text[start..=end]).ok()?;
    select_cpu_temp_from_acpi(
        &json_i64_list(&value, "acpi"),
        &json_i64_list(&value, "thermal"),
    )
}

/// Converte ticks de `GetTickCount64` (ms) em segundos.
pub fn uptime_seconds_from_ticks(ticks_ms: u64) -> u64 {
    ticks_ms / 1000
}

/// `true` enquanto o cache de temperatura ACPI está dentro do TTL.
pub fn cpu_temp_cache_is_fresh(checked_at: Instant, now: Instant, ttl: Duration) -> bool {
    now.saturating_duration_since(checked_at) < ttl
}

/// Conta núcleos físicos em um buffer de `GetLogicalProcessorInformationEx`
/// (`Relationship = RelationProcessorCore = 0`; cada registro começa com
/// `relationship: u32` + `size: u32`, e os registros são contíguos).
pub fn count_processor_cores_from_ex(bytes: &[u8]) -> Option<u32> {
    if bytes.len() < 8 {
        return None;
    }
    let mut offset = 0usize;
    let mut count = 0u32;
    while offset + 8 <= bytes.len() {
        let relationship = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]);
        let size = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]) as usize;
        if size < 8 || offset + size > bytes.len() {
            return None;
        }
        if relationship == 0 {
            count = count.saturating_add(1);
        }
        offset += size;
    }
    if offset != bytes.len() {
        return None;
    }
    Some(count)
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

    /// `SYSTEM_POWER_STATUS` (winbase.h): 4 bytes + padding + 2 DWORDs.
    #[repr(C)]
    #[derive(Default)]
    pub struct SystemPowerStatus {
        pub ac_line_status: u8,
        pub battery_flag: u8,
        pub battery_life_percent: u8,
        pub system_status_flag: u8,
        pub battery_life_time: u32,
        pub battery_full_life_time: u32,
    }

    /// `RELATIONSHIP_TYPE::RelationProcessorCore`.
    const RELATION_PROCESSOR_CORE: u32 = 0;
    const MAX_PROCESSOR_INFO_BYTES: u32 = 1024 * 1024;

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
        fn GetSystemPowerStatus(system_power_status: *mut SystemPowerStatus) -> i32;
        fn GetTickCount64() -> u64;
        fn GetLogicalProcessorInformationEx(
            relationship_type: u32,
            buffer: *mut u8,
            returned_length: *mut u32,
        ) -> i32;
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

    /// Lê o estado de energia/bateria via `GetSystemPowerStatus`.
    pub fn read_power_status() -> Option<SystemPowerStatus> {
        let mut raw = SystemPowerStatus::default();
        // SAFETY: struct `#[repr(C)]` viva durante a chamada.
        let ok = unsafe { GetSystemPowerStatus(&mut raw) };
        if ok == 0 {
            None
        } else {
            Some(raw)
        }
    }

    /// Milissegundos desde o boot do sistema.
    pub fn read_uptime_ticks_ms() -> u64 {
        // SAFETY: função sem parâmetros, sempre disponível desde o Vista.
        unsafe { GetTickCount64() }
    }

    /// Núcleos físicos via `GetLogicalProcessorInformationEx` (best-effort).
    pub fn physical_core_count() -> Option<u32> {
        let mut length: u32 = 0;
        // SAFETY: primeira chamada só consulta o tamanho necessário.
        let _ = unsafe {
            GetLogicalProcessorInformationEx(
                RELATION_PROCESSOR_CORE,
                std::ptr::null_mut(),
                &mut length,
            )
        };
        if length == 0 || length > MAX_PROCESSOR_INFO_BYTES {
            return None;
        }
        let mut buffer = vec![0u8; length as usize];
        // SAFETY: buffer tem `length` bytes e fica vivo durante a chamada.
        let ok = unsafe {
            GetLogicalProcessorInformationEx(
                RELATION_PROCESSOR_CORE,
                buffer.as_mut_ptr(),
                &mut length,
            )
        };
        if ok == 0 {
            return None;
        }
        let used = (length as usize).min(buffer.len());
        super::count_processor_cores_from_ex(&buffer[..used]).filter(|count| *count > 0)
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

/// Estado da bateria (Windows: `GetSystemPowerStatus`; outros SOs: ausente).
pub fn read_battery_status() -> BatteryStatus {
    #[cfg(windows)]
    {
        match win::read_power_status() {
            Some(raw) => parse_battery_status(
                raw.ac_line_status,
                raw.battery_flag,
                raw.battery_life_percent,
            ),
            None => BatteryStatus::absent(),
        }
    }
    #[cfg(not(windows))]
    {
        BatteryStatus::absent()
    }
}

/// Segundos desde o boot (Windows: `GetTickCount64`; outros SOs: `None`).
pub fn read_uptime_seconds() -> Option<u64> {
    #[cfg(windows)]
    {
        Some(uptime_seconds_from_ticks(win::read_uptime_ticks_ms()))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Núcleos físicos da CPU (Windows: `GetLogicalProcessorInformationEx`).
pub fn physical_core_count() -> Option<u32> {
    #[cfg(windows)]
    {
        win::physical_core_count()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

const CPU_TEMP_SCRIPT: &str = r#"try { $acpi = @(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -ExpandProperty CurrentTemperature); $thermal = @(try { Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction Stop | Select-Object -ExpandProperty HighPrecisionTemperature } catch { @() }); [pscustomobject]@{ acpi = @($acpi); thermal = @($thermal) } | ConvertTo-Json -Depth 3 -Compress } catch { '{}' }"#;

/// Lê a temperatura ACPI aproximada da CPU via PowerShell (sem elevação).
fn read_cpu_temp_acpi() -> Option<f64> {
    let output = run_powershell(CPU_TEMP_SCRIPT, CPU_TEMP_TIMEOUT_MS);
    if output.spawn_error || output.timed_out {
        return None;
    }
    parse_acpi_temp_json(&output.stdout)
}

/// Leitura ACPI com cache curto (10 s) para não executar PowerShell a cada amostra.
pub fn read_cpu_temp_cached() -> Option<f64> {
    static CACHE: Mutex<Option<(Instant, Option<f64>)>> = Mutex::new(None);
    let guard = match CACHE.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut guard = guard;
    if let Some((checked_at, value)) = *guard {
        if cpu_temp_cache_is_fresh(checked_at, Instant::now(), CPU_TEMP_CACHE_TTL) {
            return value;
        }
    }
    let value = read_cpu_temp_acpi();
    *guard = Some((Instant::now(), value));
    value
}

/// Soma simples de dois contadores `u32` (exposta para testes da tabela MIB).
#[cfg(windows)]
pub fn parse_if_table_for_test(bytes: &[u8]) -> Option<(u64, u64)> {
    win::parse_if_table(bytes)
}

/// Clock da CPU para o HUD em MHz: usa o SMBIOS quando disponível e, se
/// ausente, converte `HardwareInfo.cpu_ghz` (registro `~MHz` cacheado) para
/// MHz, sempre validando a faixa plausível.
pub fn hud_cpu_clock_mhz(smbios_clock_mhz: Option<f64>, cpu_ghz: Option<f64>) -> Option<f64> {
    if let Some(clock) = smbios_clock_mhz.filter(|value| value.is_finite() && *value > 0.0) {
        return Some(clock);
    }
    let ghz = cpu_ghz.filter(|value| value.is_finite() && *value > 0.0)?;
    let mhz = (ghz * 1000.0).round();
    (crate::system::smbios::MIN_PLAUSIBLE_CPU_CLOCK_MHZ
        ..=crate::system::smbios::MAX_PLAUSIBLE_CPU_CLOCK_MHZ)
        .contains(&mhz)
        .then_some(mhz)
}

/// Soma o consumo total do HUD SOMENTE quando todas as parcelas são medições
/// reais (CPU, GPU e plataforma). Faltando qualquer parcela, o total fica
/// `None` → o overlay mostra "N/D" em vez de um número enganoso.
pub fn sum_measured_energy_watts(
    cpu_watts: Option<f64>,
    gpu_watts: Option<f64>,
    platform_watts: Option<f64>,
) -> Option<f64> {
    let cpu = cpu_watts.filter(|value| value.is_finite() && *value >= 0.0)?;
    let gpu = gpu_watts.filter(|value| value.is_finite() && *value >= 0.0)?;
    let platform = platform_watts.filter(|value| value.is_finite() && *value >= 0.0)?;
    Some(round1(cpu + gpu + platform))
}

/// Métricas leves para a sobreposição (HUD): sem listar processos, disco ou
/// rede — só CPU/RAM/GPU/energia, coletadas apenas enquanto a janela está
/// visível. Campos sem medição real ficam `None` (o overlay mostra "N/D");
/// nunca publicamos estimativas por TDP como se fossem medição.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudMetrics {
    pub cpu_usage_percent: Option<f64>,
    pub cpu_model: Option<String>,
    pub cpu_clock_mhz: Option<f64>,
    pub cpu_temp_c: Option<f64>,
    pub cpu_voltage_v: Option<f64>,
    /// Potência real da CPU: não há leitura sem elevação → sempre `None`.
    pub cpu_power_w: Option<f64>,
    pub ram_used_percent: f64,
    pub ram_used_bytes: u64,
    pub ram_total_bytes: u64,
    pub ram_clock_mhz: Option<f64>,
    pub ram_voltage_v: Option<f64>,
    pub gpu_model: Option<String>,
    pub gpu_usage_percent: Option<f64>,
    pub gpu_clock_mhz: Option<f64>,
    pub gpu_temp_c: Option<f64>,
    /// Potência real da GPU (NVML); reaproveitada em `energy_gpu_w`.
    pub gpu_power_w: Option<f64>,
    pub gpu_vram_used_mb: Option<u64>,
    pub gpu_vram_total_mb: Option<u64>,
    pub gpu_mem_clock_mhz: Option<f64>,
    pub gpu_fan_percent: Option<f64>,
    pub gpu_fan_rpm: Option<u32>,
    pub energy_total_w: Option<f64>,
    pub energy_cpu_w: Option<f64>,
    pub energy_gpu_w: Option<f64>,
    pub energy_platform_w: Option<f64>,
}

/// Coleta leve para o payload `hud:update` (sem top processos/rede/disco).
pub fn collect_hud_metrics() -> HudMetrics {
    let hardware = detect_hardware();
    let memory = collect_memory_snapshot();
    let gpu = crate::system::gpu::read_gpu();
    let smbios = crate::system::smbios::smbios_info();
    let cpu_clock_mhz = hud_cpu_clock_mhz(smbios.cpu_clock_mhz, hardware.cpu_ghz);
    let cpu_usage_percent = sample_cpu_usage();
    let cpu_temp_c = read_cpu_temp_cached();
    // Energia: só GPU tem medição real (NVML). CPU/plataforma não têm fonte
    // real sem elevação; total só existe com todas as parcelas reais.
    let energy_gpu_w = gpu.power_watts;
    let energy_cpu_w: Option<f64> = None;
    let energy_platform_w: Option<f64> = None;
    let energy_total_w = sum_measured_energy_watts(energy_cpu_w, energy_gpu_w, energy_platform_w);
    HudMetrics {
        cpu_usage_percent,
        cpu_model: hardware.cpu_name,
        cpu_clock_mhz,
        cpu_temp_c,
        cpu_voltage_v: smbios.cpu_voltage_v,
        cpu_power_w: energy_cpu_w,
        ram_used_percent: memory.used_percent.clamp(0.0, 100.0),
        ram_used_bytes: memory.used_bytes,
        ram_total_bytes: memory.total_bytes,
        ram_clock_mhz: smbios.ram_clock_mhz,
        ram_voltage_v: smbios.ram_voltage_v,
        gpu_model: gpu.model,
        gpu_usage_percent: gpu.usage_percent,
        gpu_clock_mhz: gpu.clock_mhz,
        gpu_temp_c: gpu.temp_c,
        gpu_power_w: gpu.power_watts,
        gpu_vram_used_mb: gpu.vram_used_mb,
        gpu_vram_total_mb: gpu.vram_total_mb,
        gpu_mem_clock_mhz: gpu.mem_clock_mhz,
        gpu_fan_percent: gpu.fan_percent,
        gpu_fan_rpm: gpu.fan_rpm,
        energy_total_w,
        energy_cpu_w,
        energy_gpu_w,
        energy_platform_w,
    }
}

/// Coleta uma amostra leve do hardware (para o evento e para Saúde).
pub fn collect_hwmon_snapshot() -> HwmonSnapshot {
    let hardware = detect_hardware();
    let gpu = crate::system::gpu::read_gpu();
    let memory = collect_memory_snapshot();
    let disk = disk_space_bytes();
    let net = network_totals();
    let cpu_usage_percent = sample_cpu_usage();
    let cpu_temp_c = read_cpu_temp_cached();
    let cpu_cores = physical_core_count().or(hardware.cpu_cores);
    let cpu_power_estimated_w = estimate_cpu_watts(cpu_cores, cpu_usage_percent);
    let platform_power_estimated_w = Some(PLATFORM_ESTIMATED_W);
    let total_power_estimated_w = estimate_total_watts(
        cpu_power_estimated_w,
        gpu.power_watts,
        platform_power_estimated_w,
    );
    let battery = read_battery_status();
    HwmonSnapshot {
        captured_at: now_iso(),
        cpu_usage_percent,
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
        cpu_temp_c,
        cpu_temp_source: cpu_temp_c.map(|_| CPU_TEMP_SOURCE_ACPI.to_owned()),
        cpu_cores,
        gpu_power_w: gpu.power_watts,
        cpu_power_estimated_w,
        platform_power_estimated_w,
        total_power_estimated_w,
        battery_present: battery.present,
        battery_percent: battery.percent,
        battery_charging: battery.charging,
        battery_ac_online: battery.ac_online,
        uptime_seconds: read_uptime_seconds(),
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
