//! Saúde dos discos — leitura operacional via PowerShell (sem shell).
//!
//! Decisões (espelham `saude-discos.ts` / `shared/saude-discos.ts` do Electron):
//! - SEM persistência: o cache é só em memória (60 s) e some ao fechar o Hub.
//! - A leitura básica NÃO abre UAC (`Get-PhysicalDisk`/`Get-Disk`/`Get-Volume`
//!   via PowerShell assíncrono com `-EncodedCommand`, timeout 20 s).
//! - A leitura elevada é opcional e explícita (`{ elevated: true }`): UM
//!   `Start-Process -Verb RunAs`, script curto por `-EncodedCommand`, snapshot
//!   atômico em `%ProgramData%\Kolnd Hub\saude-discos` com ACL por SID. O
//!   backend gera um `runId` novo e rejeita snapshot de outra execução.
//! - Campo ausente nunca vira número: o normalizador devolve `{ valor: None,
//!   motivo }` e a UI mostra "—" com o motivo técnico curto.

#![allow(dead_code)]

use crate::logger;
use crate::store_schema::{now_ms, parse_iso_timestamp_ms};
use crate::system::process;
use crate::system::{encode_powershell_script, now_iso, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

pub const SAUDE_DISCOS_CACHE_TTL_MS: i64 = 60_000;
pub const SAUDE_DISCOS_BASIC_TIMEOUT_MS: u64 = 20_000;
pub const SAUDE_DISCOS_ADMIN_TIMEOUT_MS: u64 = 60_000;
/// Teto defensivo da linha de comando do Windows (~32.767 caracteres).
pub const SAUDE_DISCOS_MAX_LAUNCHER_LENGTH: usize = 30_000;
/// Snapshot maior que isso é descartado antes do parse.
pub const SAUDE_DISCOS_SNAPSHOT_MAX_CHARS: usize = 2_000_000;
pub const SAUDE_DISCOS_SNAPSHOT_FILE_NAME: &str = "snapshot.json";
pub const SAUDE_DISCOS_MAX_DISKS: usize = 64;
pub const SAUDE_DISCOS_MAX_VOLUMES: usize = 128;
pub const UAC_CANCELLED_CODE: i32 = 1223;

const MAX_TEXT: usize = 160;
const MAX_ARQUIVOS: usize = 40;
const MAX_ROTULO: usize = 80;
const MAX_KEY: usize = 160;

static RUN_ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaudeDiscoTipo {
    Ssd,
    Hdd,
    Nvme,
    Desconhecido,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaudeDiscoNivel {
    Ok,
    Atencao,
    Critico,
    Desconhecido,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SaudeDiscosOrigem {
    Basic,
    Admin,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeDiscoValor<T> {
    pub valor: Option<T>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motivo: Option<String>,
}

impl<T> SaudeDiscoValor<T> {
    fn missing(motivo: &str) -> Self {
        Self {
            valor: None,
            motivo: Some(motivo.to_owned()),
        }
    }

    fn some(valor: T) -> Self {
        Self {
            valor: Some(valor),
            motivo: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeDiscoVolume {
    pub letra: Option<String>,
    pub rotulo: Option<String>,
    pub sistema_arquivos: Option<String>,
    pub tamanho_bytes: SaudeDiscoValor<u64>,
    pub livre_bytes: SaudeDiscoValor<u64>,
    pub livre_percent: SaudeDiscoValor<f64>,
    pub tipo_unidade: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeDisco {
    pub id: String,
    pub nome: String,
    #[serde(rename = "tipo")]
    pub tipo: SaudeDiscoTipo,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tipo_motivo: Option<String>,
    pub saude: SaudeDiscoNivel,
    pub saude_detalhe: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saude_motivo: Option<String>,
    pub tamanho_bytes: SaudeDiscoValor<u64>,
    pub desgaste: SaudeDiscoValor<f64>,
    pub horas_ligado: SaudeDiscoValor<u64>,
    pub temperatura_c: SaudeDiscoValor<f64>,
    pub erros_leitura: SaudeDiscoValor<u64>,
    pub erros_escrita: SaudeDiscoValor<u64>,
    pub volumes: Vec<SaudeDiscoVolume>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeDiscosSnapshot {
    pub supported: bool,
    pub at: Option<String>,
    pub source: SaudeDiscosOrigem,
    pub disks: Vec<SaudeDisco>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volumes_sem_disco: Option<Vec<SaudeDiscoVolume>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Parâmetros aceitos por `saude_discos_get`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SaudeDiscosGetParams {
    pub elevated: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SaudeDiscosNormalized {
    pub disks: Vec<SaudeDisco>,
    pub volumes_sem_disco: Vec<SaudeDiscoVolume>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SaudeDiscosSnapshotFile {
    pub run_id: String,
    pub at: String,
    pub data: Map<String, Value>,
}

/// Pasta escrita apenas pelo script elevado (Usuários só leitura).
pub fn saude_discos_dir_in(program_data_dir: &Path) -> PathBuf {
    program_data_dir.join("Kolnd Hub").join("saude-discos")
}

pub fn saude_discos_snapshot_path_in(program_data_dir: &Path) -> PathBuf {
    saude_discos_dir_in(program_data_dir).join(SAUDE_DISCOS_SNAPSHOT_FILE_NAME)
}

pub fn default_saude_discos_snapshot_path() -> PathBuf {
    let program_data = std::env::var_os("ProgramData")
        .or_else(|| std::env::var_os("PROGRAMDATA"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
    saude_discos_snapshot_path_in(&program_data)
}

fn generate_run_id() -> String {
    let seq = RUN_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{:x}{:x}{:x}", now_ms(), std::process::id(), seq)
}

// ── Scripts PowerShell (espelham o Electron) ─────────────────────────────

fn script_header() -> Vec<String> {
    vec![
        "$ErrorActionPreference = \"SilentlyContinue\"".to_owned(),
        "$ProgressPreference = \"SilentlyContinue\"".to_owned(),
        "try {".to_owned(),
        "  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)".to_owned(),
        "  $OutputEncoding = [Console]::OutputEncoding".to_owned(),
        "} catch {}".to_owned(),
    ]
}

fn storage_collection_lines() -> Vec<String> {
    vec![
        "$physicalObjects = @(Get-PhysicalDisk)".to_owned(),
        "$physical = @($physicalObjects | ForEach-Object {".to_owned(),
        "  [pscustomobject]@{ DeviceId = [string]$_.DeviceId; FriendlyName = [string]$_.FriendlyName; MediaType = [string]$_.MediaType; BusType = [string]$_.BusType; HealthStatus = [string]$_.HealthStatus; OperationalStatus = [string]$_.OperationalStatus; Size = $_.Size }".to_owned(),
        "})".to_owned(),
        "$disks = @(Get-Disk | ForEach-Object {".to_owned(),
        "  $d = $_".to_owned(),
        "  $letters = @()".to_owned(),
        "  try { $letters = @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Where-Object { $null -ne $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }) } catch {}".to_owned(),
        "  [pscustomobject]@{ Number = $d.Number; FriendlyName = [string]$d.FriendlyName; HealthStatus = [string]$d.HealthStatus; OperationalStatus = [string]$d.OperationalStatus; Size = $d.Size; DriveLetters = @($letters) }".to_owned(),
        "})".to_owned(),
        "$volumes = @(Get-Volume | ForEach-Object {".to_owned(),
        "  [pscustomobject]@{ DriveLetter = $(if ($null -ne $_.DriveLetter) { [string]$_.DriveLetter } else { $null }); FileSystemLabel = [string]$_.FileSystemLabel; FileSystem = [string]$_.FileSystem; Size = $_.Size; SizeRemaining = $_.SizeRemaining; DriveType = $_.DriveType }".to_owned(),
        "})".to_owned(),
    ]
}

/// Comando básico (sem UAC): JSON compacto no stdout.
pub fn build_basic_script() -> String {
    let mut lines = script_header();
    lines.extend(storage_collection_lines());
    lines.push(
        "[ordered]@{ physical = @($physical); disks = @($disks); volumes = @($volumes); reliability = @() } | ConvertTo-Json -Depth 6 -Compress"
            .to_owned(),
    );
    lines.join("\n")
}

const NVME_SMART_TYPE: &str = r#"using System;
using System.Runtime.InteropServices;
public static class NvmeSmart {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle handle, uint code, IntPtr input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);
  private static long Query(Microsoft.Win32.SafeHandles.SafeFileHandle handle, uint property) {
    var input = Marshal.AllocHGlobal(48);
    var output = Marshal.AllocHGlobal(560);
    try {
      for (var i = 0; i < 48; i++) Marshal.WriteByte(input, i, 0);
      Marshal.WriteInt32(input, 0, (int)property);
      Marshal.WriteInt32(input, 4, 0);
      Marshal.WriteInt32(input, 8, 3);
      Marshal.WriteInt32(input, 12, 2);
      Marshal.WriteInt32(input, 16, 2);
      Marshal.WriteInt32(input, 20, 0);
      Marshal.WriteInt32(input, 24, 40);
      Marshal.WriteInt32(input, 28, 512);
      int returned;
      if (!DeviceIoControl(handle, 0x2D1400u, input, 48, output, 560, out returned, IntPtr.Zero)) return -1;
      var offset = 8 + Marshal.ReadInt32(output, 24);
      if (offset < 48 || offset > 424) return -1;
      var hours = (ulong)Marshal.ReadInt64(output, offset + 128);
      return hours > 0x7FFFFFFF ? -1 : (long)hours;
    } finally {
      Marshal.FreeHGlobal(input);
      Marshal.FreeHGlobal(output);
    }
  }
  public static long Hours(int number) {
    var path = @"\\.\PhysicalDrive" + number;
    var handle = CreateFile(path, 0x80u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);
    if (handle.IsInvalid) return -1;
    try {
      var best = -1L;
      for (var property = 49u; property <= 50u; property++) {
        var hours = Query(handle, property);
        if (hours > best) best = hours;
      }
      return best;
    } finally {
      handle.Dispose();
    }
  }
}"#;

fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Script interno FIXO executado elevado (snapshot atômico com runId).
pub fn build_elevated_script(run_id: &str, snapshot_file: &str) -> String {
    let mut lines = script_header();
    lines.push(format!("$runId = {}", ps_quote(run_id)));
    lines.push(format!("$snapshot = {}", ps_quote(snapshot_file)));
    lines.push("$dir = Split-Path -Parent $snapshot".to_owned());
    lines.push("New-Item -ItemType Directory -Force -Path $dir | Out-Null".to_owned());
    lines.push("icacls $dir /inheritance:r /grant:r \"*S-1-5-32-544:(OI)(CI)F\" \"*S-1-5-32-545:(OI)(CI)RX\" \"*S-1-5-18:(OI)(CI)F\" | Out-Null".to_owned());
    lines.extend(storage_collection_lines());
    lines.push("$nvmeReady = $true".to_owned());
    lines.push("try {".to_owned());
    lines.push("  Add-Type -TypeDefinition @'".to_owned());
    lines.extend(NVME_SMART_TYPE.lines().map(str::to_owned));
    lines.push("'@".to_owned());
    lines.push("} catch { $nvmeReady = $false }".to_owned());
    lines.push("$reliability = @()".to_owned());
    lines.push("foreach ($p in $physicalObjects) {".to_owned());
    lines.push("  $c = $null".to_owned());
    lines.push("  try { $c = Get-StorageReliabilityCounter -PhysicalDisk $p -ErrorAction SilentlyContinue } catch {}".to_owned());
    lines.push("  $alt = $null".to_owned());
    lines.push("  if ($nvmeReady -and ([string]$p.BusType) -eq 'NVMe') {".to_owned());
    lines.push("    try {".to_owned());
    lines.push("      $hours = [NvmeSmart]::Hours([int]$p.DeviceId)".to_owned());
    lines.push("      if ($hours -ge 0) { $alt = $hours }".to_owned());
    lines.push("    } catch {}".to_owned());
    lines.push("  }".to_owned());
    lines.push("  if ($null -ne $c -or $null -ne $alt) {".to_owned());
    lines.push("    $wear = $null; $power = $null; $temp = $null; $readErrors = $null; $writeErrors = $null".to_owned());
    lines.push("    if ($null -ne $c) {".to_owned());
    lines.push("      $wear = $c.Wear; $power = $c.PowerOnHours; $temp = $c.Temperature; $readErrors = $c.ReadErrorsTotal; $writeErrors = $c.WriteErrorsTotal".to_owned());
    lines.push("    }".to_owned());
    lines.push("    $reliability += [pscustomobject]@{ DeviceId = [string]$p.DeviceId; Wear = $wear; PowerOnHours = $power; PowerOnHoursAlt = $alt; Temperature = $temp; ReadErrorsTotal = $readErrors; WriteErrorsTotal = $writeErrors }".to_owned());
    lines.push("  }".to_owned());
    lines.push("}".to_owned());
    lines.push("$obj = [ordered]@{ runId = $runId; at = (Get-Date).ToString(\"o\"); physical = @($physical); disks = @($disks); volumes = @($volumes); reliability = @($reliability) }".to_owned());
    lines.push("$json = $obj | ConvertTo-Json -Depth 6 -Compress".to_owned());
    lines.push("$tmp = $snapshot + \".tmp\"".to_owned());
    lines.push("[System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))".to_owned());
    lines.push("Move-Item -LiteralPath $tmp -Destination $snapshot -Force".to_owned());
    lines.join("\n")
}

/// Comando NÃO elevado que abre UM UAC e espera o script interno.
pub fn build_launcher(encoded_inner: &str) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'\n\
try {{\n\
  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{encoded_inner}'\n\
  if ($null -eq $p) {{ exit 1 }}\n\
  exit $p.ExitCode\n\
}} catch {{\n\
  $code = 1\n\
  try {{ if ($_.Exception.NativeErrorCode -eq 1223) {{ $code = 1223 }} }} catch {{}}\n\
  exit $code\n\
}}"
    )
}

/// Devolve a mensagem pt-BR quando o launcher passa do teto; `None` quando ok.
pub fn check_launcher_length(launcher: &str) -> Option<String> {
    if launcher.chars().count() <= SAUDE_DISCOS_MAX_LAUNCHER_LENGTH {
        return None;
    }
    Some(
        "O script de leitura dos discos ficou longo demais para o Windows; a leitura foi cancelada."
            .to_owned(),
    )
}

// ── Parse do JSON bruto ──────────────────────────────────────────────────

fn char_len(text: &str) -> usize {
    text.chars().count()
}

fn truncate_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Parse tolerante do JSON (objeto) emitido pelo PowerShell/snapshot.
pub fn parse_json_object(text: &str) -> Option<Map<String, Value>> {
    let trimmed = text.trim();
    if trimmed.is_empty() || char_len(trimmed) > SAUDE_DISCOS_SNAPSHOT_MAX_CHARS {
        return None;
    }
    let normalized = trimmed.trim_start_matches('\u{feff}').trim();
    let value: Value = serde_json::from_str(normalized).ok()?;
    match value {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// Parse do snapshot elevado; só aceita o `runId` gerado por ESTA execução.
pub fn parse_snapshot(text: &str, expected_run_id: &str) -> Option<SaudeDiscosSnapshotFile> {
    if expected_run_id.trim().is_empty() {
        return None;
    }
    let mut data = parse_json_object(text)?;
    let run_id = data
        .get("runId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if run_id.is_empty() || char_len(run_id) > 80 || run_id != expected_run_id {
        return None;
    }
    let at_raw = data
        .get("at")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if at_raw.is_empty() || char_len(at_raw) > 40 || parse_iso_timestamp_ms(at_raw).is_none() {
        return None;
    }
    let run_id_owned = run_id.to_owned();
    let at_owned = at_raw.to_owned();
    Some(SaudeDiscosSnapshotFile {
        run_id: run_id_owned,
        at: at_owned,
        data: std::mem::take(&mut data),
    })
}

// ── Normalização (pura) ──────────────────────────────────────────────────

fn as_record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

fn to_array(value: Option<&Value>) -> Vec<&Value> {
    match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(other) => vec![other],
    }
}

fn as_text(value: Option<&Value>, max_len: usize) -> Option<String> {
    let raw = value?.as_str()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_chars(trimmed, max_len))
}

fn as_text_value(value: &Value, max_len: usize) -> Option<String> {
    as_text(Some(value), max_len)
}

fn as_key(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(truncate_chars(trimmed, MAX_KEY))
            }
        }
        Value::Number(number) => {
            let float = number.as_f64()?;
            if !float.is_finite() {
                return None;
            }
            Some(number.to_string())
        }
        _ => None,
    }
}

fn as_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64().filter(|n| n.is_finite()),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            trimmed.parse::<f64>().ok().filter(|n| n.is_finite())
        }
        _ => None,
    }
}

fn as_bytes(value: Option<&Value>) -> Option<u64> {
    let number = as_number(value)?;
    if number < 0.0 {
        return None;
    }
    let rounded = number.round();
    if rounded < 0.0 || rounded > u64::MAX as f64 {
        return None;
    }
    Some(rounded as u64)
}

fn as_percent(value: Option<&Value>) -> Option<f64> {
    let number = as_number(value)?;
    Some(number.round().clamp(0.0, 100.0))
}

fn as_non_negative_int(value: Option<&Value>) -> Option<u64> {
    let number = as_number(value)?;
    if number < 0.0 {
        return None;
    }
    let rounded = number.round();
    if rounded < 0.0 || rounded > u64::MAX as f64 {
        return None;
    }
    Some(rounded as u64)
}

/// Normaliza uma letra de unidade ("C", "c:", " C ") para "C:".
pub fn normalize_disco_letra(value: Option<&Value>) -> Option<String> {
    let text = as_text(value, 8)?;
    let upper = text.to_ascii_uppercase();
    let letter = upper.strip_suffix(':').unwrap_or(&upper);
    let mut chars = letter.chars();
    let first = chars.next()?;
    if chars.next().is_some() || !first.is_ascii_uppercase() {
        return None;
    }
    Some(format!("{first}:"))
}

/// Classifica o tipo de mídia: NVMe vence MediaType; sem certeza, desconhecido.
pub fn classify_tipo(
    media_type: Option<&Value>,
    bus_type: Option<&Value>,
) -> (SaudeDiscoTipo, Option<String>) {
    let media = as_text(media_type, MAX_ARQUIVOS)
        .unwrap_or_default()
        .to_lowercase();
    let bus = as_text(bus_type, MAX_ARQUIVOS)
        .unwrap_or_default()
        .to_lowercase();
    if bus.contains("nvme") {
        return (SaudeDiscoTipo::Nvme, None);
    }
    if media.contains("ssd") {
        return (SaudeDiscoTipo::Ssd, None);
    }
    if media.contains("hdd") {
        return (SaudeDiscoTipo::Hdd, None);
    }
    (
        SaudeDiscoTipo::Desconhecido,
        Some("tipo de mídia não informado pelo driver".to_owned()),
    )
}

fn contem_token_ok(combined: &str) -> bool {
    combined.match_indices("ok").any(|(index, _)| {
        let before_ok = index == 0 || !combined.as_bytes()[index - 1].is_ascii_lowercase();
        let after = index + 2;
        let after_ok = after >= combined.len() || !combined.as_bytes()[after].is_ascii_lowercase();
        before_ok && after_ok
    })
}

/// Classifica a saúde operacional a partir de HealthStatus/OperationalStatus.
pub fn classify_saude(
    health_status: Option<&Value>,
    operational_status: Option<&Value>,
) -> (SaudeDiscoNivel, Option<String>, Option<String>) {
    let health = as_text(health_status, MAX_ARQUIVOS);
    let operational_text = match operational_status {
        Some(Value::Array(items)) => {
            let parts: Vec<String> = items
                .iter()
                .filter_map(|item| as_text_value(item, MAX_ARQUIVOS))
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(", "))
            }
        }
        Some(Value::String(_)) => as_text(operational_status, MAX_ARQUIVOS),
        _ => None,
    };
    let combined = format!(
        "{} {}",
        health.as_deref().unwrap_or(""),
        operational_text.as_deref().unwrap_or("")
    )
    .to_lowercase();
    let detalhe_parts: Vec<&str> = [health.as_deref(), operational_text.as_deref()]
        .into_iter()
        .flatten()
        .collect();
    let detalhe = if detalhe_parts.is_empty() {
        None
    } else {
        Some(detalhe_parts.join(" · "))
    };

    let nivel = if combined.contains("predictive") {
        SaudeDiscoNivel::Atencao
    } else if [
        "unhealthy",
        "failed",
        "failure",
        "error",
        "lost communication",
        "no contact",
    ]
    .iter()
    .any(|needle| combined.contains(needle))
    {
        SaudeDiscoNivel::Critico
    } else if ["warning", "degraded", "stressed"]
        .iter()
        .any(|needle| combined.contains(needle))
    {
        SaudeDiscoNivel::Atencao
    } else if combined.contains("healthy") || contem_token_ok(&combined) {
        SaudeDiscoNivel::Ok
    } else {
        SaudeDiscoNivel::Desconhecido
    };

    let motivo = if nivel == SaudeDiscoNivel::Desconhecido {
        Some("saúde não informada pelo driver".to_owned())
    } else {
        None
    };
    (nivel, detalhe, motivo)
}

fn counter_value(
    counter: Option<&Map<String, Value>>,
    field: &str,
    source: SaudeDiscosOrigem,
    field_reason: &str,
    normalize: impl Fn(Option<&Value>) -> Option<f64>,
) -> SaudeDiscoValor<f64> {
    if source == SaudeDiscosOrigem::Basic {
        return SaudeDiscoValor::missing("requer administrador");
    }
    let Some(counter) = counter else {
        return SaudeDiscoValor::missing("contador de confiabilidade indisponível");
    };
    match normalize(counter.get(field)) {
        Some(value) => SaudeDiscoValor::some(value),
        None => SaudeDiscoValor::missing(field_reason),
    }
}

fn counter_value_u64(
    counter: Option<&Map<String, Value>>,
    field: &str,
    source: SaudeDiscosOrigem,
    field_reason: &str,
    normalize: impl Fn(Option<&Value>) -> Option<u64>,
) -> SaudeDiscoValor<u64> {
    if source == SaudeDiscosOrigem::Basic {
        return SaudeDiscoValor::missing("requer administrador");
    }
    let Some(counter) = counter else {
        return SaudeDiscoValor::missing("contador de confiabilidade indisponível");
    };
    match normalize(counter.get(field)) {
        Some(value) => SaudeDiscoValor::some(value),
        None => SaudeDiscoValor::missing(field_reason),
    }
}

/// Horas ligado: primeiro positivo entre contador e log SMART do NVMe vence.
/// Todas as fontes 0 com desgaste/temperatura presentes → "não disponível".
fn horas_ligado_value(
    counter: Option<&Map<String, Value>>,
    source: SaudeDiscosOrigem,
    field_reason: &str,
) -> SaudeDiscoValor<u64> {
    if source == SaudeDiscosOrigem::Basic {
        return SaudeDiscoValor::missing("requer administrador");
    }
    let Some(counter) = counter else {
        return SaudeDiscoValor::missing("contador de confiabilidade indisponível");
    };
    let readings: Vec<u64> = ["PowerOnHours", "PowerOnHoursAlt"]
        .iter()
        .filter_map(|field| as_non_negative_int(counter.get(*field)))
        .collect();
    if readings.is_empty() {
        return SaudeDiscoValor::missing(field_reason);
    }
    if let Some(positive) = readings.iter().copied().find(|value| *value > 0) {
        return SaudeDiscoValor::some(positive);
    }
    let wear = as_percent(counter.get("Wear"));
    let temperature = as_number(counter.get("Temperature"));
    if wear.is_some() || temperature.is_some() {
        return SaudeDiscoValor::missing("horas ligado vieram 0, mas há desgaste/temperatura");
    }
    SaudeDiscoValor::some(0)
}

fn missing_u64(motivo: &str) -> SaudeDiscoValor<u64> {
    SaudeDiscoValor::missing(motivo)
}

fn normalize_volume(record: &Map<String, Value>) -> SaudeDiscoVolume {
    let tamanho = as_bytes(record.get("Size"));
    let livre = as_bytes(record.get("SizeRemaining"));
    let livre_percent = if tamanho.is_none() {
        SaudeDiscoValor::missing("tamanho do volume indisponível")
    } else if tamanho == Some(0) {
        SaudeDiscoValor::missing("volume sem tamanho utilizável")
    } else if livre.is_none() {
        SaudeDiscoValor::missing("espaço livre não informado")
    } else {
        let total = tamanho.unwrap_or(1) as f64;
        let free = livre.unwrap_or(0) as f64;
        SaudeDiscoValor::some((free / total * 100.0).round().clamp(0.0, 100.0))
    };
    SaudeDiscoVolume {
        letra: normalize_disco_letra(record.get("DriveLetter")),
        rotulo: as_text(record.get("FileSystemLabel"), MAX_ROTULO),
        sistema_arquivos: as_text(record.get("FileSystem"), MAX_ARQUIVOS),
        tamanho_bytes: match tamanho {
            Some(value) => SaudeDiscoValor::some(value),
            None => missing_u64("tamanho não informado pelo driver"),
        },
        livre_bytes: match livre {
            Some(value) => SaudeDiscoValor::some(value),
            None => missing_u64("espaço livre não informado pelo driver"),
        },
        livre_percent,
        tipo_unidade: as_text(record.get("DriveType"), MAX_ARQUIVOS),
    }
}

fn parse_records(value: Option<&Value>, limit: usize) -> Vec<&Map<String, Value>> {
    to_array(value)
        .into_iter()
        .take(limit)
        .filter_map(as_record)
        .collect()
}

fn index_by_key<'a>(
    records: &[&'a Map<String, Value>],
    field: &str,
) -> std::collections::HashMap<String, &'a Map<String, Value>> {
    let mut map = std::collections::HashMap::new();
    for record in records {
        if let Some(key) = as_key(record.get(field)) {
            map.entry(key).or_insert(*record);
        }
    }
    map
}

/// Normaliza a saída bruta do PowerShell (ou do snapshot elevado) em discos e
/// volumes prontos para a UI. Função pura.
pub fn normalize_saude_discos_data(
    raw: &Value,
    source: SaudeDiscosOrigem,
) -> SaudeDiscosNormalized {
    let empty = Map::new();
    let record = raw.as_object().unwrap_or(&empty);
    let physical = parse_records(record.get("physical"), SAUDE_DISCOS_MAX_DISKS);
    let disk_records = parse_records(record.get("disks"), SAUDE_DISCOS_MAX_DISKS);
    let volume_records = parse_records(record.get("volumes"), SAUDE_DISCOS_MAX_VOLUMES);
    let reliability_records = parse_records(record.get("reliability"), SAUDE_DISCOS_MAX_DISKS);

    let disk_by_number = index_by_key(&disk_records, "Number");
    let reliability_by_device_id = index_by_key(&reliability_records, "DeviceId");
    let volumes: Vec<SaudeDiscoVolume> = volume_records
        .iter()
        .map(|record| normalize_volume(record))
        .collect();
    let mut used_letters: HashSet<String> = HashSet::new();

    let mut attach_volumes = |letters: &HashSet<String>| -> Vec<SaudeDiscoVolume> {
        if letters.is_empty() {
            return Vec::new();
        }
        let attached: Vec<SaudeDiscoVolume> = volumes
            .iter()
            .filter(|volume| {
                volume
                    .letra
                    .as_ref()
                    .is_some_and(|letra| letters.contains(letra))
            })
            .cloned()
            .collect();
        for volume in &attached {
            if let Some(letra) = &volume.letra {
                used_letters.insert(letra.clone());
            }
        }
        attached
    };

    let mut disks: Vec<SaudeDisco> = Vec::new();
    if !physical.is_empty() {
        for (index, entry) in physical.iter().enumerate() {
            let id =
                as_key(entry.get("DeviceId")).unwrap_or_else(|| format!("disco-{}", index + 1));
            let disk_record = disk_by_number.get(&id).copied();
            let letters: HashSet<String> = disk_record
                .map(|record| {
                    to_array(record.get("DriveLetters"))
                        .into_iter()
                        .filter_map(|value| normalize_disco_letra(Some(value)))
                        .collect()
                })
                .unwrap_or_default();
            let counter = reliability_by_device_id.get(&id).copied();
            let (tipo, tipo_motivo) = classify_tipo(entry.get("MediaType"), entry.get("BusType"));
            let health_value = entry
                .get("HealthStatus")
                .filter(|value| !value.is_null())
                .or_else(|| disk_record.and_then(|record| record.get("HealthStatus")));
            let operational_value = entry
                .get("OperationalStatus")
                .filter(|value| !value.is_null())
                .or_else(|| disk_record.and_then(|record| record.get("OperationalStatus")));
            let (saude, saude_detalhe, saude_motivo) =
                classify_saude(health_value, operational_value);
            let tamanho = as_bytes(entry.get("Size"))
                .or_else(|| disk_record.and_then(|r| as_bytes(r.get("Size"))));
            let nome = as_text(entry.get("FriendlyName"), MAX_TEXT)
                .or_else(|| {
                    disk_record.and_then(|record| as_text(record.get("FriendlyName"), MAX_TEXT))
                })
                .unwrap_or_else(|| "Disco sem nome".to_owned());
            let volumes_anexados = attach_volumes(&letters);
            disks.push(SaudeDisco {
                id,
                nome,
                tipo,
                tipo_motivo,
                saude,
                saude_detalhe,
                saude_motivo,
                tamanho_bytes: match tamanho {
                    Some(value) => SaudeDiscoValor::some(value),
                    None => missing_u64("tamanho não informado pelo driver"),
                },
                desgaste: counter_value(
                    counter,
                    "Wear",
                    source,
                    "o driver não expõe desgaste",
                    as_percent,
                ),
                horas_ligado: horas_ligado_value(
                    counter,
                    source,
                    "o driver não expõe horas ligado",
                ),
                temperatura_c: counter_value(
                    counter,
                    "Temperature",
                    source,
                    "o driver não expõe temperatura",
                    as_number,
                ),
                erros_leitura: counter_value_u64(
                    counter,
                    "ReadErrorsTotal",
                    source,
                    "o driver não expõe erros de leitura",
                    as_non_negative_int,
                ),
                erros_escrita: counter_value_u64(
                    counter,
                    "WriteErrorsTotal",
                    source,
                    "o driver não expõe erros de escrita",
                    as_non_negative_int,
                ),
                volumes: volumes_anexados,
            });
        }
    } else {
        for (index, entry) in disk_records.iter().take(SAUDE_DISCOS_MAX_DISKS).enumerate() {
            let id = as_key(entry.get("Number")).unwrap_or_else(|| format!("disco-{}", index + 1));
            let letters: HashSet<String> = to_array(entry.get("DriveLetters"))
                .into_iter()
                .filter_map(|value| normalize_disco_letra(Some(value)))
                .collect();
            let (saude, saude_detalhe, saude_motivo) =
                classify_saude(entry.get("HealthStatus"), entry.get("OperationalStatus"));
            let tamanho = as_bytes(entry.get("Size"));
            let nome = as_text(entry.get("FriendlyName"), MAX_TEXT)
                .unwrap_or_else(|| "Disco sem nome".to_owned());
            let volumes_anexados = attach_volumes(&letters);
            disks.push(SaudeDisco {
                id,
                nome,
                tipo: SaudeDiscoTipo::Desconhecido,
                tipo_motivo: Some("tipo de mídia não informado pelo driver".to_owned()),
                saude,
                saude_detalhe,
                saude_motivo,
                tamanho_bytes: match tamanho {
                    Some(value) => SaudeDiscoValor::some(value),
                    None => missing_u64("tamanho não informado pelo driver"),
                },
                desgaste: counter_value(
                    None,
                    "Wear",
                    source,
                    "o driver não expõe desgaste",
                    as_percent,
                ),
                horas_ligado: horas_ligado_value(None, source, "o driver não expõe horas ligado"),
                temperatura_c: counter_value(
                    None,
                    "Temperature",
                    source,
                    "o driver não expõe temperatura",
                    as_number,
                ),
                erros_leitura: counter_value_u64(
                    None,
                    "ReadErrorsTotal",
                    source,
                    "o driver não expõe erros de leitura",
                    as_non_negative_int,
                ),
                erros_escrita: counter_value_u64(
                    None,
                    "WriteErrorsTotal",
                    source,
                    "o driver não expõe erros de escrita",
                    as_non_negative_int,
                ),
                volumes: volumes_anexados,
            });
        }
    }

    let volumes_sem_disco: Vec<SaudeDiscoVolume> = volumes
        .into_iter()
        .filter(|volume| match &volume.letra {
            Some(letra) => !used_letters.contains(letra),
            None => true,
        })
        .collect();

    SaudeDiscosNormalized {
        disks,
        volumes_sem_disco,
    }
}

fn snapshot_from_data(data: &Value, source: SaudeDiscosOrigem, at: String) -> SaudeDiscosSnapshot {
    let normalized = normalize_saude_discos_data(data, source);
    SaudeDiscosSnapshot {
        supported: true,
        at: Some(at),
        source,
        disks: normalized.disks,
        volumes_sem_disco: if normalized.volumes_sem_disco.is_empty() {
            None
        } else {
            Some(normalized.volumes_sem_disco)
        },
        error: None,
    }
}

fn unsupported_snapshot() -> SaudeDiscosSnapshot {
    SaudeDiscosSnapshot {
        supported: false,
        at: None,
        source: SaudeDiscosOrigem::Basic,
        disks: Vec::new(),
        volumes_sem_disco: None,
        error: None,
    }
}

fn snapshot_error(message: &str, supported: bool) -> SaudeDiscosSnapshot {
    SaudeDiscosSnapshot {
        supported,
        at: None,
        source: SaudeDiscosOrigem::Basic,
        disks: Vec::new(),
        volumes_sem_disco: None,
        error: Some(message.to_owned()),
    }
}

// ── Leitura (produção) ───────────────────────────────────────────────────

/// Fonte de leitura dos discos (produção: PowerShell; testes: fake).
pub trait SaudeDiscosReader: Send + Sync + 'static {
    fn is_supported(&self) -> bool;
    fn read_basic(&self) -> SaudeDiscosSnapshot;
    fn read_admin(&self) -> SaudeDiscosSnapshot;
}

pub struct SystemSaudeDiscosReader {
    snapshot_path: PathBuf,
}

impl SystemSaudeDiscosReader {
    pub fn new(snapshot_path: impl Into<PathBuf>) -> Self {
        Self {
            snapshot_path: snapshot_path.into(),
        }
    }

    pub fn default_reader() -> Self {
        Self::new(default_saude_discos_snapshot_path())
    }

    fn with_basic_fallback(&self, message: &str) -> SaudeDiscosSnapshot {
        let mut basic = self.read_basic();
        let base_error = basic.error.take();
        basic.error = Some(match base_error {
            Some(extra) => format!("{message} {extra}"),
            None => message.to_owned(),
        });
        basic
    }
}

impl SaudeDiscosReader for SystemSaudeDiscosReader {
    fn is_supported(&self) -> bool {
        cfg!(windows)
    }

    fn read_basic(&self) -> SaudeDiscosSnapshot {
        logger::info("saude-discos", "leitura básica iniciada (sem UAC)");
        let output = run_powershell(&build_basic_script(), SAUDE_DISCOS_BASIC_TIMEOUT_MS);
        if output.timed_out {
            logger::warn("saude-discos", "leitura básica excedeu o tempo limite");
            return snapshot_error(
                "A leitura dos discos demorou mais de 20 segundos e foi interrompida.",
                true,
            );
        }
        let Some(data) = parse_json_object(&output.stdout) else {
            logger::warn(
                "saude-discos",
                &format!(
                    "leitura básica sem JSON válido (código {})",
                    output
                        .code
                        .map(|code| code.to_string())
                        .unwrap_or_else(|| "nulo".to_owned())
                ),
            );
            return snapshot_error(
                "Não foi possível ler as informações dos discos agora.",
                true,
            );
        };
        let snapshot =
            snapshot_from_data(&Value::Object(data), SaudeDiscosOrigem::Basic, now_iso());
        logger::info(
            "saude-discos",
            &format!(
                "leitura básica concluída: {} disco(s)",
                snapshot.disks.len()
            ),
        );
        snapshot
    }

    fn read_admin(&self) -> SaudeDiscosSnapshot {
        let run_id = generate_run_id();
        let snapshot_file = self.snapshot_path.to_string_lossy().into_owned();
        let inner = build_elevated_script(&run_id, &snapshot_file);
        let launcher = build_launcher(&encode_powershell_script(&inner));
        if let Some(length_error) = check_launcher_length(&launcher) {
            logger::warn(
                "saude-discos",
                &format!(
                    "launcher com {} caracteres excede o limite de {}; spawn bloqueado",
                    launcher.chars().count(),
                    SAUDE_DISCOS_MAX_LAUNCHER_LENGTH
                ),
            );
            return self.with_basic_fallback(&length_error);
        }
        logger::info(
            "saude-discos",
            &format!(
                "leitura elevada solicitada (runId {})",
                &run_id[..run_id.len().min(8)]
            ),
        );
        let args = vec![
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-ExecutionPolicy".to_owned(),
            "Bypass".to_owned(),
            "-Command".to_owned(),
            launcher,
        ];
        let result = process::run_process("powershell.exe", &args, SAUDE_DISCOS_ADMIN_TIMEOUT_MS);
        if result.timed_out {
            return self.with_basic_fallback(
                "A leitura com administrador demorou mais de 60 segundos e foi interrompida.",
            );
        }
        if result.spawn_error {
            return self.with_basic_fallback(&format!(
                "Não foi possível abrir o PowerShell elevado: {}",
                result.stderr
            ));
        }
        if result.code == Some(UAC_CANCELLED_CODE) {
            return self.with_basic_fallback(
                "A permissão de administrador (UAC) foi cancelada; os detalhes elevados não foram lidos.",
            );
        }
        if result.code != Some(0) {
            let code_text = result
                .code
                .map(|code| code.to_string())
                .unwrap_or_else(|| "desconhecido".to_owned());
            return self.with_basic_fallback(&format!(
                "A leitura elevada terminou com código {code_text}; os detalhes não foram lidos."
            ));
        }
        let text = match fs::read_to_string(&self.snapshot_path) {
            Ok(text) => text,
            Err(_) => {
                return self.with_basic_fallback(
                    "O snapshot elevado não foi gravado no ProgramData; os detalhes não estão disponíveis.",
                )
            }
        };
        let Some(parsed) = parse_snapshot(&text, &run_id) else {
            logger::warn(
                "saude-discos",
                "snapshot elevado inválido ou de outro runId; descartado",
            );
            return self.with_basic_fallback(
                "O snapshot elevado não corresponde a esta execução; os detalhes foram descartados.",
            );
        };
        let snapshot = snapshot_from_data(
            &Value::Object(parsed.data),
            SaudeDiscosOrigem::Admin,
            parsed.at,
        );
        logger::info(
            "saude-discos",
            &format!(
                "leitura elevada concluída: {} disco(s)",
                snapshot.disks.len()
            ),
        );
        snapshot
    }
}

/// Cache em memória (60 s) e orquestração das leituras dos discos.
pub struct SaudeDiscosService {
    reader: Arc<dyn SaudeDiscosReader>,
    cache: Mutex<Option<(SaudeDiscosSnapshot, i64)>>,
}

impl SaudeDiscosService {
    pub fn open_default() -> Self {
        Self::with_reader(Arc::new(SystemSaudeDiscosReader::default_reader()))
    }

    pub fn with_reader(reader: Arc<dyn SaudeDiscosReader>) -> Self {
        Self {
            reader,
            cache: Mutex::new(None),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<(SaudeDiscosSnapshot, i64)>> {
        match self.cache.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn cached(&self, now_ms_value: i64) -> Option<SaudeDiscosSnapshot> {
        let mut cache = self.lock();
        if let Some((snapshot, stored_at)) = cache.as_ref() {
            if now_ms_value.saturating_sub(*stored_at) < SAUDE_DISCOS_CACHE_TTL_MS {
                return Some(snapshot.clone());
            }
            *cache = None;
        }
        None
    }

    fn store_cache(&self, snapshot: &SaudeDiscosSnapshot, now_ms_value: i64) {
        if snapshot.supported && snapshot.error.is_none() {
            *self.lock() = Some((snapshot.clone(), now_ms_value));
        }
    }

    /// Leitura para a UI. Sem `elevated`, usa o cache de 60 s ou a leitura
    /// básica; com `elevated: true`, só reaproveita cache de origem `admin`.
    pub fn get(&self, elevated: bool, now_ms_value: i64) -> SaudeDiscosSnapshot {
        if !self.reader.is_supported() {
            return unsupported_snapshot();
        }
        if let Some(cached) = self.cached(now_ms_value) {
            if !elevated || cached.source == SaudeDiscosOrigem::Admin {
                return cached;
            }
        }
        let snapshot = if elevated {
            self.reader.read_admin()
        } else {
            self.reader.read_basic()
        };
        if snapshot.supported
            && snapshot.error.is_none()
            && (!elevated || snapshot.source == SaudeDiscosOrigem::Admin)
        {
            self.store_cache(&snapshot, now_ms_value);
        }
        snapshot
    }

    /// Botão "Atualizar": ignora o TTL e faz uma leitura básica nova.
    pub fn refresh(&self, now_ms_value: i64) -> SaudeDiscosSnapshot {
        if !self.reader.is_supported() {
            return unsupported_snapshot();
        }
        *self.lock() = None;
        let snapshot = self.reader.read_basic();
        self.store_cache(&snapshot, now_ms_value);
        snapshot
    }
}

#[cfg(test)]
#[path = "discos.test.rs"]
mod tests;
