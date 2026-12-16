//! Monitor e otimização de memória RAM (aba Memória em Meu PC).
//!
//! - leitura base via `GlobalMemoryStatusEx` (sempre disponível, sem PowerShell);
//! - detalhes (cache, standby, commit e 10 maiores working sets) via PowerShell
//!   quando disponível, com fallback silencioso;
//! - otimização de working sets sem elevação (best-effort, nunca fecha
//!   processos e nunca derruba o app);
//! - purge da lista standby com UAC explícito (não executado sem ação do
//!   usuário; cancelamento do UAC vira estado próprio).
//!
//! Nenhum nome de processo/caminho é gravado em log/store.

#![allow(dead_code)]

use crate::logger;
use crate::system::{ps_quote, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const RAM_DETAIL_TIMEOUT_MS: u64 = 8_000;
pub const RAM_TRIM_TIMEOUT_MS: u64 = 20_000;
pub const RAM_PURGE_TIMEOUT_MS: u64 = 60_000;
pub const MAX_TOP_PROCESSES: usize = 10;

pub const CRITICAL_PROCESS_NAMES: [&str; 17] = [
    "System",
    "Idle",
    "Registry",
    "Memory Compression",
    "csrss",
    "wininit",
    "winlogon",
    "services",
    "lsass",
    "smss",
    "fontdrvhost",
    "dwm",
    "explorer",
    "audiodg",
    "sihost",
    "ctfmon",
    "taskhostw",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RamProcess {
    pub pid: u32,
    pub name: String,
    pub working_set_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshot {
    pub ok: bool,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub used_percent: f64,
    pub free_bytes: u64,
    pub available_bytes: Option<u64>,
    pub cache_bytes: Option<u64>,
    pub standby_bytes: Option<u64>,
    pub committed_bytes: Option<u64>,
    pub top_processes: Vec<RamProcess>,
    /// `cim` (PowerShell detalhado) ou `os` (API do Windows).
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RamOptimizeResult {
    pub ok: bool,
    /// `trim` ou `purge`.
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    pub freed_bytes: u64,
    pub before_available_bytes: Option<u64>,
    pub after_available_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trimmed_processes: Option<u64>,
    pub skipped: u64,
    pub errors: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[cfg(windows)]
mod win_memory {
    #[repr(C)]
    pub struct MemoryStatusEx {
        pub length: u32,
        pub memory_load: u32,
        pub total_phys: u64,
        pub avail_phys: u64,
        pub total_page_file: u64,
        pub avail_page_file: u64,
        pub total_virtual: u64,
        pub avail_virtual: u64,
        pub avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }

    /// (total, disponível) em bytes via API nativa do Windows.
    pub fn totals() -> Option<(u64, u64)> {
        let mut status = MemoryStatusEx {
            length: std::mem::size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 0,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        // SAFETY: `status` é #[repr(C)] com `length` preenchido e vivo durante a chamada.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 || status.total_phys == 0 {
            return None;
        }
        Some((status.total_phys, status.avail_phys.min(status.total_phys)))
    }
}

fn os_totals() -> (u64, u64) {
    #[cfg(windows)]
    {
        win_memory::totals().unwrap_or((0, 0))
    }
    #[cfg(not(windows))]
    {
        (0, 0)
    }
}

fn non_negative(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => number.as_u64().or_else(|| {
            number
                .as_f64()
                .filter(|n| *n >= 0.0)
                .map(|n| n.floor() as u64)
        }),
        Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn kib_to_bytes(value: Option<u64>) -> Option<u64> {
    value.and_then(|kb| kb.checked_mul(1024))
}

/// Lista dos processos de maior working set (array ou objeto único), limitada a 10.
pub fn parse_top_processes(value: Option<&Value>) -> Vec<RamProcess> {
    let rows: Vec<&Value> = match value {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => value.into_iter().collect(),
        _ => Vec::new(),
    };
    let mut processes = Vec::new();
    for row in rows {
        let Some(map) = row.as_object() else {
            continue;
        };
        let pid = map
            .get("Id")
            .or_else(|| map.get("pid"))
            .and_then(non_negative)
            .unwrap_or(0);
        let name = map
            .get("ProcessName")
            .or_else(|| map.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| {
                !name.is_empty() && name.len() <= 200 && !name.chars().any(char::is_control)
            })
            .map(str::to_owned);
        let working_set = map
            .get("WorkingSet64")
            .or_else(|| map.get("workingSetBytes"))
            .and_then(non_negative);
        let (Some(name), Some(working_set)) = (name, working_set) else {
            continue;
        };
        if pid == 0 || pid > u32::MAX as u64 {
            continue;
        }
        processes.push(RamProcess {
            pid: pid as u32,
            name,
            working_set_bytes: working_set,
        });
    }
    processes.sort_by(|left, right| {
        right
            .working_set_bytes
            .cmp(&left.working_set_bytes)
            .then_with(|| left.name.cmp(&right.name))
    });
    processes.truncate(MAX_TOP_PROCESSES);
    processes
}

fn base_snapshot(total: u64, available: u64) -> MemorySnapshot {
    let total = total.max(1);
    let available = available.min(total);
    let used = total.saturating_sub(available);
    MemorySnapshot {
        ok: true,
        total_bytes: total,
        used_bytes: used,
        used_percent: (used as f64 / total as f64) * 100.0,
        free_bytes: total.saturating_sub(used),
        available_bytes: Some(available),
        cache_bytes: None,
        standby_bytes: None,
        committed_bytes: None,
        top_processes: Vec::new(),
        source: "os".to_owned(),
        error: None,
    }
}

/// Converte o JSON do PowerShell (Win32_OperatingSystem em KiB +
/// Win32_PerfRawData_PerfOS_Memory em bytes) no snapshot; fallback nos totais
/// nativos quando o JSON está ausente/inválido.
pub fn build_memory_snapshot(
    raw: Option<&Value>,
    fallback_total: u64,
    fallback_available: u64,
) -> MemorySnapshot {
    let fallback = base_snapshot(fallback_total, fallback_available);
    let Some(raw) = raw else {
        return fallback;
    };
    let Some(map) = raw.as_object() else {
        return fallback;
    };
    let total = kib_to_bytes(map.get("TotalVisibleMemorySize").and_then(non_negative))
        .filter(|value| *value > 0)
        .unwrap_or(fallback.total_bytes);
    let free_physical = kib_to_bytes(map.get("FreePhysicalMemory").and_then(non_negative));
    let available = map
        .get("AvailableBytes")
        .and_then(non_negative)
        .or(free_physical)
        .unwrap_or(fallback.available_bytes.unwrap_or(0))
        .min(total);
    let mut snapshot = base_snapshot(total, available);
    snapshot.source = "cim".to_owned();
    snapshot.free_bytes = free_physical.unwrap_or(snapshot.free_bytes).min(total);
    snapshot.cache_bytes = map.get("CacheBytes").and_then(non_negative);
    snapshot.committed_bytes = map.get("CommittedBytes").and_then(non_negative);
    let standby_parts: Vec<u64> = [
        "StandbyCacheNormalPriorityBytes",
        "StandbyCacheReserveBytes",
        "StandbyCacheCoreBytes",
    ]
    .iter()
    .filter_map(|key| map.get(*key).and_then(non_negative))
    .collect();
    if !standby_parts.is_empty() {
        snapshot.standby_bytes = Some(standby_parts.iter().copied().sum());
    }
    snapshot.top_processes = parse_top_processes(map.get("Processes"));
    snapshot
}

fn detail_script() -> &'static str {
    r#"$ErrorActionPreference = 'Stop'
$os = Get-CimInstance Win32_OperatingSystem
$mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
$procs = Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Id,ProcessName,WorkingSet64
[pscustomobject]@{
  TotalVisibleMemorySize = $os.TotalVisibleMemorySize
  FreePhysicalMemory = $os.FreePhysicalMemory
  AvailableBytes = $mem.AvailableBytes
  CacheBytes = $mem.CacheBytes
  StandbyCacheNormalPriorityBytes = $mem.StandbyCacheNormalPriorityBytes
  StandbyCacheReserveBytes = $mem.StandbyCacheReserveBytes
  StandbyCacheCoreBytes = $mem.StandbyCacheCoreBytes
  CommittedBytes = $mem.CommittedBytes
  Processes = @($procs)
} | ConvertTo-Json -Compress -Depth 4
"#
}

/// Lê a memória: base nativa + detalhes do PowerShell (best-effort).
pub fn collect_memory_snapshot() -> MemorySnapshot {
    let (total, available) = os_totals();
    if total == 0 {
        return MemorySnapshot {
            ok: false,
            total_bytes: 0,
            used_bytes: 0,
            used_percent: 0.0,
            free_bytes: 0,
            available_bytes: None,
            cache_bytes: None,
            standby_bytes: None,
            committed_bytes: None,
            top_processes: Vec::new(),
            source: "os".to_owned(),
            error: Some(
                "Não foi possível ler a memória deste PC agora. Tente novamente em alguns instantes."
                    .to_owned(),
            ),
        };
    }
    let output = run_powershell(detail_script(), RAM_DETAIL_TIMEOUT_MS);
    let parsed = if output.timed_out || output.spawn_error {
        None
    } else {
        serde_json::from_str::<Value>(output.stdout.trim()).ok()
    };
    build_memory_snapshot(parsed.as_ref(), total, available)
}

/// Monta o script de trim de working sets (sem elevação).
pub fn build_trim_script(hub_pid: u32, hub_name: &str) -> String {
    let critical = CRITICAL_PROCESS_NAMES
        .iter()
        .map(|name| format!("'{}'", ps_quote(name)))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Runtime.InteropServices;
public static class KolndRam {{
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("psapi.dll", SetLastError = true)]
  public static extern bool EmptyWorkingSet(IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr handle);
}}
'@
Add-Type -TypeDefinition $code
$critical = @({critical})
$hubPid = {pid}
$hubName = '{hub_name}'
$trimmed = 0
$skipped = 0
$errors = 0
foreach ($p in Get-Process -ErrorAction SilentlyContinue) {{
  try {{
    if ($p.Id -eq $PID -or $p.Id -eq $hubPid) {{ $skipped++; continue }}
    if ($hubName -and $p.ProcessName -ieq $hubName) {{ $skipped++; continue }}
    if ($p.SessionId -eq 0) {{ $skipped++; continue }}
    if ($critical -contains $p.ProcessName) {{ $skipped++; continue }}
    $handle = [KolndRam]::OpenProcess(0x0400 -bor 0x0100, $false, $p.Id)
    if ($handle -eq [IntPtr]::Zero) {{ $skipped++; continue }}
    try {{
      if ([KolndRam]::EmptyWorkingSet($handle)) {{ $trimmed++ }} else {{ $errors++ }}
    }} finally {{
      [void][KolndRam]::CloseHandle($handle)
    }}
  }} catch {{
    $errors++
  }}
}}
[pscustomobject]@{{ trimmed = $trimmed; skipped = $skipped; errors = $errors }} | ConvertTo-Json -Compress
"#,
        critical = critical,
        pid = hub_pid,
        hub_name = ps_quote(hub_name)
    )
}

/// Script de purge da standby list (roda já elevado).
pub fn build_purge_script() -> &'static str {
    r#"$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Runtime.InteropServices;
public static class KolndStandby {
  [StructLayout(LayoutKind.Sequential, Pack = 1)]
  public struct TokPriv1Luid {
    public int Count;
    public long Luid;
    public int Attr;
  }
  [DllImport("kernel32.dll", ExactSpelling = true)]
  public static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
  public static extern bool OpenProcessToken(IntPtr process, int access, ref IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern bool LookupPrivilegeValue(string host, string name, ref long luid);
  [DllImport("advapi32.dll", ExactSpelling = true, SetLastError = true)]
  public static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TokPriv1Luid state, int length, IntPtr previous, IntPtr returnLength);
  [DllImport("ntdll.dll")]
  public static extern int NtSetSystemInformation(int infoClass, ref int info, int length);
  public static int Purge() {
    IntPtr token = IntPtr.Zero;
    if (!OpenProcessToken(GetCurrentProcess(), 0x28, ref token)) return -1;
    TokPriv1Luid state;
    state.Count = 1;
    state.Luid = 0;
    state.Attr = 0x2;
    if (!LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", ref state.Luid)) return -2;
    if (!AdjustTokenPrivileges(token, false, ref state, 0, IntPtr.Zero, IntPtr.Zero)) return -3;
    int command = 4;
    return NtSetSystemInformation(80, ref command, sizeof(int));
  }
}
'@
Add-Type -TypeDefinition $code
try {
  $result = [KolndStandby]::Purge()
  if ($result -ne 0) {
    [pscustomobject]@{ ok = $false; code = $result } | ConvertTo-Json -Compress
    exit 1
  }
  [pscustomobject]@{ ok = $true; code = 0 } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ ok = $false; code = -1 } | ConvertTo-Json -Compress
  exit 1
}
"#
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TrimCounts {
    pub trimmed: u64,
    pub skipped: u64,
    pub errors: u64,
}

fn count(value: Option<&Value>) -> u64 {
    value.and_then(non_negative).unwrap_or(0)
}

/// Interpreta a saída do script de trim; `None` se não for o objeto esperado.
pub fn parse_trim_output(raw: &str) -> Option<TrimCounts> {
    let parsed: Value = serde_json::from_str(raw.trim()).ok()?;
    let map = parsed.as_object()?;
    if !map.contains_key("trimmed") && !map.contains_key("skipped") && !map.contains_key("errors") {
        return None;
    }
    Some(TrimCounts {
        trimmed: count(map.get("trimmed")),
        skipped: count(map.get("skipped")),
        errors: count(map.get("errors")),
    })
}

/// `true` somente quando o JSON do purge elevado traz `{ ok: true }`.
pub fn parse_purge_output(raw: &str) -> bool {
    serde_json::from_str::<Value>(raw.trim())
        .ok()
        .and_then(|value| value.get("ok").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// Detecta cancelamento do UAC na saída do wrapper elevado.
pub fn is_uac_cancelled(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "canceled by the user",
        "cancelled by the user",
        "cancelado pelo usuário",
        "cancelado pelo usuario",
        "the operation was canceled",
        "a operação foi cancelada",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Diferença de disponível antes/depois, nunca negativa.
pub fn compute_freed_bytes(before: Option<u64>, after: Option<u64>) -> u64 {
    match (before, after) {
        (Some(before), Some(after)) if after > before => after - before,
        _ => 0,
    }
}

/// Libera working sets sem elevação (nunca encerra processos).
pub fn trim_working_sets() -> RamOptimizeResult {
    let before = collect_memory_snapshot();
    let output = run_powershell(
        &build_trim_script(std::process::id(), "kolnd-hub"),
        RAM_TRIM_TIMEOUT_MS,
    );
    let counts = if output.timed_out || output.spawn_error {
        None
    } else {
        parse_trim_output(&output.stdout)
    };
    let after = collect_memory_snapshot();
    let after_available = after.available_bytes;
    let freed_bytes = compute_freed_bytes(before.available_bytes, after_available);
    let Some(counts) = counts else {
        logger::warn(
            "system",
            &format!(
                "memoria: trim sem resultado válido (timeout={})",
                output.timed_out
            ),
        );
        return RamOptimizeResult {
            ok: false,
            mode: "trim".to_owned(),
            cancelled: None,
            freed_bytes,
            before_available_bytes: before.available_bytes,
            after_available_bytes: after_available,
            trimmed_processes: Some(0),
            skipped: 0,
            errors: 1,
            error: Some(if output.timed_out {
                "A liberação de memória demorou mais que o esperado. Nenhum programa foi fechado; tente novamente em alguns instantes."
                    .to_owned()
            } else {
                "Não foi possível liberar a memória dos programas agora. Nenhum programa foi fechado; tente novamente em alguns instantes."
                    .to_owned()
            }),
        };
    };
    logger::info(
        "system",
        &format!(
            "memoria: trim liberou working set de {} processo(s)",
            counts.trimmed
        ),
    );
    RamOptimizeResult {
        ok: true,
        mode: "trim".to_owned(),
        cancelled: None,
        freed_bytes,
        before_available_bytes: before.available_bytes,
        after_available_bytes: after_available,
        trimmed_processes: Some(counts.trimmed),
        skipped: counts.skipped,
        errors: counts.errors,
        error: None,
    }
}

/// Argumentos do wrapper elevado que pede UAC (`-Verb RunAs`) e executa o purge
/// por `-EncodedCommand` (mesmo padrão do remoteAccess do Electron).
pub fn build_elevated_purge_args() -> Vec<String> {
    let inner = crate::system::encode_powershell_script(build_purge_script());
    let wrapper = format!(
        "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{inner}') -Verb RunAs -Wait -PassThru; exit $p.ExitCode"
    );
    vec![
        "-NoProfile".to_owned(),
        "-NonInteractive".to_owned(),
        "-ExecutionPolicy".to_owned(),
        "Bypass".to_owned(),
        "-EncodedCommand".to_owned(),
        crate::system::encode_powershell_script(&wrapper),
    ]
}

/// Purge da standby list (pede UAC; só deve ser chamado por ação explícita).
pub fn purge_standby_memory() -> RamOptimizeResult {
    let before = collect_memory_snapshot();
    let args = build_elevated_purge_args();
    let output = crate::system::process::run_process("powershell.exe", &args, RAM_PURGE_TIMEOUT_MS);
    let combined = output.combined();
    if is_uac_cancelled(&combined) {
        return RamOptimizeResult {
            ok: false,
            mode: "purge".to_owned(),
            cancelled: Some(true),
            freed_bytes: 0,
            before_available_bytes: before.available_bytes,
            after_available_bytes: None,
            trimmed_processes: None,
            skipped: 0,
            errors: 0,
            error: Some(
                "A permissão de administrador foi cancelada. A memória standby não foi alterada; tente de novo quando quiser."
                    .to_owned(),
            ),
        };
    }
    let stdout = output.stdout.trim();
    let explicit_failure = !stdout.is_empty() && !parse_purge_output(stdout);
    if output.timed_out || output.code != Some(0) || explicit_failure || output.spawn_error {
        logger::warn(
            "system",
            &format!("memoria: purge não concluiu (timeout={})", output.timed_out),
        );
        return RamOptimizeResult {
            ok: false,
            mode: "purge".to_owned(),
            cancelled: None,
            freed_bytes: 0,
            before_available_bytes: before.available_bytes,
            after_available_bytes: None,
            trimmed_processes: None,
            skipped: 0,
            errors: 1,
            error: Some(if output.timed_out {
                "A otimização avançada demorou mais que o esperado. Nada foi alterado de forma permanente; tente novamente em alguns instantes."
                    .to_owned()
            } else {
                "Não foi possível limpar a memória standby agora. Nada foi alterado de forma permanente; tente novamente em alguns instantes."
                    .to_owned()
            }),
        };
    }
    let after = collect_memory_snapshot();
    RamOptimizeResult {
        ok: true,
        mode: "purge".to_owned(),
        cancelled: None,
        freed_bytes: compute_freed_bytes(before.available_bytes, after.available_bytes),
        before_available_bytes: before.available_bytes,
        after_available_bytes: after.available_bytes,
        trimmed_processes: None,
        skipped: 0,
        errors: 0,
        error: None,
    }
}

// Testes co-localizados (parsers puros de memória/trim/purge/UAC).
#[cfg(test)]
#[path = "memory.test.rs"]
mod tests;
