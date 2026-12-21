//! Saúde do Windows — DISM (CheckHealth → ScanHealth → RestoreHealth) e depois
//! `sfc /scannow`, na ordem recomendada pela Microsoft.
//!
//! Decisões (espelham `saude-windows.ts` do Electron):
//! - O Hub é per-user (sem admin). Toda a sequência roda em UM processo
//!   PowerShell elevado via `Start-Process -Verb RunAs` + `-EncodedCommand`
//!   (nunca um `.ps1` em pasta gravável). O UAC só abre por ação explícita
//!   (`saude_windows_start`) e é único para toda a verificação.
//! - O processo elevado grava `%ProgramData%\Kolnd Hub\saude\status.json`
//!   (Usuários só leitura) e o backend faz polling somente leitura emitindo
//!   `saude-windows:progress`.
//! - Percentual é extraído apenas por regex ASCII equivalente `(\d{1,3})%`;
//!   o resultado final é a sentinela `RESULT=...` gravada pelo script — nunca
//!   uma palavra localizada da saída do DISM/SFC.
//! - Cancelamento só entre estágios (arquivo `stop.flag` em
//!   `%LOCALAPPDATA%\kolnd-hub\saude`); SFC/DISM em andamento não são mortos.
//! - O último resultado fica em `%APPDATA%\kolnd-hub\saude\windows-last.json`
//!   (JSON próprio, fora do ConfigStore), sempre redigido (resumo curto, nunca
//!   a saída bruta).

#![allow(dead_code)]

use crate::logger;
use crate::store_schema::{now_ms, parse_iso_timestamp_ms};
use crate::system::saude::tendencia::{
    default_saude_data_dir, windows_last_path_in, write_json_atomic,
};
use crate::system::{encode_powershell_script, now_iso};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

pub const SAUDE_WINDOWS_PROGRESS_EVENT: &str = "saude-windows:progress";
pub const SAUDE_WINDOWS_POLL_INTERVAL_MS: u64 = 1_000;
pub const SAUDE_WINDOWS_TIMEOUT_MS: u64 = 60 * 60_000;
/// Teto defensivo da linha de comando do Windows (~32.767 caracteres).
pub const SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH: usize = 30_000;
pub const SAUDE_WINDOWS_LOG_FILE_NAME: &str = "ultimo.log";
pub const SAUDE_WINDOWS_STATUS_FILE_NAME: &str = "status.json";
pub const SAUDE_WINDOWS_STOP_FILE_NAME: &str = "stop.flag";
pub const SFC_REPAIRED_CODE: i32 = 1;
pub const SFC_NOT_REPAIRED_CODE: i32 = 2;
pub const SAUDE_WINDOWS_SUMMARY_MAX: usize = 240;
pub const SCAN_CORRUPT_CODE: u32 = 0x800F_081F;
pub const UAC_CANCELLED_CODE: i32 = 1223;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Estágios do fluxo; `idle` = nenhuma execução iniciada nesta sessão.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SaudeWindowsStage {
    #[serde(rename = "idle")]
    Idle,
    #[serde(rename = "starting")]
    Starting,
    #[serde(rename = "dism-checkhealth")]
    DismCheckHealth,
    #[serde(rename = "dism-scanhealth")]
    DismScanHealth,
    #[serde(rename = "dism-restorehealth")]
    DismRestoreHealth,
    #[serde(rename = "sfc")]
    Sfc,
    #[serde(rename = "done")]
    Done,
}

impl SaudeWindowsStage {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Starting => "starting",
            Self::DismCheckHealth => "dism-checkhealth",
            Self::DismScanHealth => "dism-scanhealth",
            Self::DismRestoreHealth => "dism-restorehealth",
            Self::Sfc => "sfc",
            Self::Done => "done",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "idle" => Some(Self::Idle),
            "starting" => Some(Self::Starting),
            "dism-checkhealth" => Some(Self::DismCheckHealth),
            "dism-scanhealth" => Some(Self::DismScanHealth),
            "dism-restorehealth" => Some(Self::DismRestoreHealth),
            "sfc" => Some(Self::Sfc),
            "done" => Some(Self::Done),
            _ => None,
        }
    }
}

/// Resultado final (sentinela gravada pelo próprio script elevado).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SaudeWindowsResultStatus {
    #[serde(rename = "ok")]
    Ok,
    #[serde(rename = "repair-needed")]
    RepairNeeded,
    #[serde(rename = "repaired")]
    Repaired,
    #[serde(rename = "failed")]
    Failed,
    #[serde(rename = "cancelled")]
    Cancelled,
}

impl SaudeWindowsResultStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::RepairNeeded => "repair-needed",
            Self::Repaired => "repaired",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "ok" => Some(Self::Ok),
            "repair-needed" => Some(Self::RepairNeeded),
            "repaired" => Some(Self::Repaired),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

/// Último resultado persistido (chave JSON própria; mesma forma do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeWindowsLastResult {
    pub status: SaudeWindowsResultStatus,
    /// Último estágio de trabalho observado (nunca o estágio sintético `done`).
    pub stage: SaudeWindowsStage,
    /// ISO do término da execução.
    pub at: String,
    /// Resumo curto e redigido, em pt-BR (nunca a saída bruta).
    pub summary: String,
}

/// Estado/progresso exposto ao renderer (`saude_windows_status` + evento).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeWindowsProgress {
    pub supported: bool,
    pub running: bool,
    pub stage: SaudeWindowsStage,
    /// 0–100 dentro do estágio atual; `None` = indeterminado (nunca inventar).
    pub percent: Option<f64>,
    /// Milissegundos desde o início da execução atual; `None` quando parado.
    pub elapsed_ms: Option<u64>,
    pub cancel_requested: bool,
    pub last_result: Option<SaudeWindowsLastResult>,
    /// Caminho completo do log do Windows; `None` fora do Windows.
    pub log_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// `true` quando o UAC foi recusado (erro claro para a UI).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
}

/// Resposta imediata de `saude_windows_start`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeWindowsStartResult {
    pub supported: bool,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Resposta de `saude_windows_cancel`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeWindowsCancelResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Estrutura interna do `status.json` gravado pelo script elevado.
#[derive(Debug, Clone, PartialEq)]
pub struct SaudeWindowsStatusFile {
    pub run_id: String,
    pub stage: SaudeWindowsStage,
    pub percent: Option<f64>,
    pub done: bool,
    pub result: Option<SaudeWindowsResultStatus>,
}

/// Pasta do status/log criada pelo script elevado (Usuários só leitura).
pub fn saude_windows_dir_in(program_data_dir: &Path) -> PathBuf {
    program_data_dir.join("Kolnd Hub").join("saude")
}

pub fn saude_windows_local_dir_in(local_app_data_dir: &Path) -> PathBuf {
    local_app_data_dir.join("kolnd-hub").join("saude")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaudeWindowsPaths {
    pub status_dir: PathBuf,
    pub status_file: PathBuf,
    pub log_file: PathBuf,
    /// `stop.flag` fica em `%LOCALAPPDATA%\kolnd-hub\saude` (gravável pelo main).
    pub stop_flag: Option<PathBuf>,
}

pub fn saude_windows_paths_in(
    program_data_dir: &Path,
    local_app_data_dir: Option<&Path>,
) -> SaudeWindowsPaths {
    let status_dir = saude_windows_dir_in(program_data_dir);
    let status_file = status_dir.join(SAUDE_WINDOWS_STATUS_FILE_NAME);
    let log_file = status_dir.join(SAUDE_WINDOWS_LOG_FILE_NAME);
    let stop_flag = local_app_data_dir
        .map(|local| saude_windows_local_dir_in(local).join(SAUDE_WINDOWS_STOP_FILE_NAME));
    SaudeWindowsPaths {
        status_dir,
        status_file,
        log_file,
        stop_flag,
    }
}

/// Resolve os caminhos a partir das variáveis de ambiente do Windows.
pub fn default_saude_windows_paths() -> SaudeWindowsPaths {
    let program_data = std::env::var_os("ProgramData")
        .or_else(|| std::env::var_os("PROGRAMDATA"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("LocalAppData"))
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    saude_windows_paths_in(&program_data, local_app_data.as_deref())
}

/// Extrai o último percentual ASCII da linha (tolerante a idioma). Valores
/// acima de 100 são presos em 100; ausência de percentual → `None`.
pub fn parse_percent(line: &str) -> Option<f64> {
    let bytes = line.as_bytes();
    let mut last: Option<f64> = None;
    for index in 0..bytes.len() {
        if bytes[index] != b'%' {
            continue;
        }
        let mut end = index;
        while end > 0 && bytes[end - 1].is_ascii_whitespace() {
            end -= 1;
        }
        // Parte decimal opcional: `[.,]\d+` (o valor capturado é a parte inteira).
        let mut cursor = end;
        while cursor > 0 && bytes[cursor - 1].is_ascii_digit() {
            cursor -= 1;
        }
        let frac_start = cursor;
        if frac_start < end
            && frac_start > 0
            && (bytes[frac_start - 1] == b'.' || bytes[frac_start - 1] == b',')
        {
            let sep = frac_start - 1;
            let mut int_cursor = sep;
            while int_cursor > 0 && bytes[int_cursor - 1].is_ascii_digit() {
                int_cursor -= 1;
            }
            if int_cursor < sep {
                let start = int_cursor.max(sep.saturating_sub(3));
                if let Ok(text) = std::str::from_utf8(&bytes[start..sep]) {
                    if let Ok(value) = text.parse::<u32>() {
                        last = Some(f64::from(value).clamp(0.0, 100.0));
                    }
                }
                continue;
            }
        }
        // Sem parte decimal válida: usa os últimos até 3 dígitos antes do `%`.
        let mut int_cursor = end;
        while int_cursor > 0 && bytes[int_cursor - 1].is_ascii_digit() {
            int_cursor -= 1;
        }
        if int_cursor < end {
            let start = int_cursor.max(end.saturating_sub(3));
            if let Ok(text) = std::str::from_utf8(&bytes[start..end]) {
                if let Ok(value) = text.parse::<u32>() {
                    last = Some(f64::from(value).clamp(0.0, 100.0));
                }
            }
        }
    }
    last
}

fn normalize_percent_value(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    if !number.is_finite() {
        return None;
    }
    Some(number.round().clamp(0.0, 100.0))
}

/// Parse tolerante do `status.json`. Arquivo ausente/inválido → `None`.
/// `done: true` sem resultado válido é tratado como inválido.
pub fn parse_status(text: &str) -> Option<SaudeWindowsStatusFile> {
    let value: Value = serde_json::from_str(text).ok()?;
    let raw = value.as_object()?;
    let run_id_raw = raw.get("runId").and_then(Value::as_str)?;
    let run_id = run_id_raw.trim();
    if run_id.is_empty() || run_id.chars().count() > 80 {
        return None;
    }
    let stage = raw
        .get("stage")
        .and_then(Value::as_str)
        .and_then(SaudeWindowsStage::parse)?;
    if stage == SaudeWindowsStage::Idle {
        return None;
    }
    let percent = normalize_percent_value(raw.get("percent"));
    let done = raw.get("done").and_then(Value::as_bool).unwrap_or(false);
    let result = raw
        .get("result")
        .and_then(Value::as_str)
        .and_then(SaudeWindowsResultStatus::parse);
    if done && result.is_none() {
        return None;
    }
    Some(SaudeWindowsStatusFile {
        run_id: run_id.to_owned(),
        stage,
        percent,
        done,
        result,
    })
}

/// Normaliza o último resultado persistido (qualquer campo inválido → `None`).
pub fn normalize_last_result(input: &Value) -> Option<SaudeWindowsLastResult> {
    let raw = input.as_object()?;
    let status = raw
        .get("status")
        .and_then(Value::as_str)
        .and_then(SaudeWindowsResultStatus::parse)?;
    let stage = raw
        .get("stage")
        .and_then(Value::as_str)
        .and_then(SaudeWindowsStage::parse)?;
    let at_raw = raw.get("at").and_then(Value::as_str)?.trim();
    if at_raw.is_empty() || at_raw.chars().count() > 40 {
        return None;
    }
    parse_iso_timestamp_ms(at_raw)?;
    let summary_raw = raw.get("summary").and_then(Value::as_str).unwrap_or("");
    let summary: String = summary_raw
        .trim()
        .chars()
        .take(SAUDE_WINDOWS_SUMMARY_MAX)
        .collect();
    Some(SaudeWindowsLastResult {
        status,
        stage,
        at: at_raw.to_owned(),
        summary,
    })
}

pub fn load_last_result(path: &Path) -> Option<SaudeWindowsLastResult> {
    let raw = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    normalize_last_result(&value)
}

/// Escapa um caminho para string single-quoted do PowerShell.
pub fn escape_powershell_literal(value: &str) -> String {
    value.replace('\'', "''")
}

fn ps_quote(value: &str) -> String {
    format!("'{}'", escape_powershell_literal(value))
}

/// Tabela pura da classificação final — espelha os `if` do script elevado.
pub fn classify_result(
    scan_code: u32,
    restore_ok: bool,
    sfc_code: i32,
) -> SaudeWindowsResultStatus {
    if scan_code == 0 {
        if sfc_code == 0 {
            return SaudeWindowsResultStatus::Ok;
        }
        if sfc_code == SFC_REPAIRED_CODE {
            return SaudeWindowsResultStatus::Repaired;
        }
        if sfc_code == SFC_NOT_REPAIRED_CODE {
            return SaudeWindowsResultStatus::RepairNeeded;
        }
        return SaudeWindowsResultStatus::Failed;
    }
    if scan_code == SCAN_CORRUPT_CODE {
        let sfc_ok = sfc_code == 0 || sfc_code == SFC_REPAIRED_CODE;
        return if restore_ok && sfc_ok {
            SaudeWindowsResultStatus::Repaired
        } else {
            SaudeWindowsResultStatus::RepairNeeded
        };
    }
    SaudeWindowsResultStatus::Failed
}

pub fn summary_for(result: SaudeWindowsResultStatus, uac_cancelled: bool) -> String {
    if uac_cancelled {
        return "A permissão de administrador (UAC) foi cancelada; nada foi alterado.".to_owned();
    }
    match result {
        SaudeWindowsResultStatus::Ok => {
            "Nenhuma corrupção foi encontrada; o Windows está íntegro.".to_owned()
        }
        SaudeWindowsResultStatus::Repaired => {
            "A verificação encontrou e reparou arquivos do Windows.".to_owned()
        }
        SaudeWindowsResultStatus::RepairNeeded => {
            "A verificação encontrou problemas que não puderam ser reparados. Consulte o log."
                .to_owned()
        }
        SaudeWindowsResultStatus::Failed => {
            "A verificação não foi concluída. Consulte o log para detalhes.".to_owned()
        }
        SaudeWindowsResultStatus::Cancelled => {
            "Verificação cancelada — o pedido foi aplicado entre as etapas.".to_owned()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaudeWindowsScriptOptions {
    pub run_id: String,
    pub status_dir: String,
    pub status_file: String,
    pub log_file: String,
    pub stop_flag: String,
}

const INNER_SCRIPT_BODY: &str = r#"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
icacls $dir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" "*S-1-5-18:(OI)(CI)F" | Out-Null
function Append-Log([string]$text) {
  [System.IO.File]::AppendAllText($log, $text + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}
function Write-Status([string]$stage, $percent, [bool]$done, $result) {
  $obj = [ordered]@{ runId = $runId; stage = $stage; percent = $percent; done = $done; result = $result }
  $json = $obj | ConvertTo-Json -Compress
  $tmp = $status + ".tmp"
  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $status -Force
}
function Decode-Output([byte[]]$bytes) {
  if ($null -eq $bytes -or $bytes.Length -eq 0) { return "" }
  $enc = $null
  if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) {
    $enc = [System.Text.Encoding]::Unicode
  } else {
    $limit = [Math]::Min($bytes.Length, 512)
    $zeros = 0
    for ($i = 0; $i -lt $limit; $i++) { if ($bytes[$i] -eq 0) { $zeros++ } }
    if ($limit -gt 0 -and ($zeros / $limit) -gt 0.25) {
      $enc = [System.Text.Encoding]::Unicode
    } else {
      $enc = [System.Text.Encoding]::GetEncoding([System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
    }
  }
  return $enc.GetString($bytes).Replace([string][char]0xFEFF, "")
}
function Invoke-Stage([string]$stage, [string]$file, [string[]]$arguments) {
  Write-Status $stage $null $false $null
  Append-Log ("===== " + $stage + " =====")
  $quoted = @()
  foreach ($a in $arguments) { $quoted += ('"' + $a + '"') }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $file
  $psi.Arguments = ($quoted -join " ")
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = New-Object System.Diagnostics.Process
  $p.StartInfo = $psi
  $p.Start() | Out-Null
  $errTask = $p.StandardError.ReadToEndAsync()
  $buffer = New-Object byte[] 8192
  $ms = New-Object System.IO.MemoryStream
  $readTask = $null
  $last = -1
  while (-not $p.HasExited) {
    if ($null -eq $readTask) { $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length) }
    $completed = $false
    try { $completed = $readTask.Wait(400) } catch { $completed = $true }
    if ($completed) {
      $n = 0
      try { $n = $readTask.Result } catch { $n = 0 }
      if ($n -gt 0) {
        $ms.Write($buffer, 0, $n)
        $text = Decode-Output $ms.ToArray()
        $tail = $text
        if ($tail.Length -gt 400) { $tail = $tail.Substring($tail.Length - 400) }
        $pctMatches = [regex]::Matches($tail, '(\d{1,3})(?:[.,]\d+)?\s*%')
        if ($pctMatches.Count -gt 0) {
          $v = [int]$pctMatches[$pctMatches.Count - 1].Groups[1].Value
          if ($v -ge 0 -and $v -le 100 -and $v -gt $last) { $last = $v; Write-Status $stage $last $false $null }
        }
      } else { Start-Sleep -Milliseconds 400 }
      $readTask = $null
    }
  }
  if ($null -eq $readTask) { $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length) }
  while ($true) {
    $n = 0
    try { $n = $readTask.Result } catch { $n = 0 }
    if ($n -le 0) { break }
    $ms.Write($buffer, 0, $n)
    $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length)
  }
  $p.WaitForExit()
  $code = $p.ExitCode
  $stdout = Decode-Output $ms.ToArray()
  if ($stdout) { Append-Log $stdout }
  $stderr = ""
  try { $stderr = $errTask.Result } catch {}
  if ($stderr) { Append-Log ($stderr.Replace([string][char]0, "")) }
  $ms.Dispose()
  $p.Dispose()
  Write-Status $stage 100 $false $null
  return $code
}
function To-UInt32([int]$value) {
  return [uint32]([int64]$value -band [int64]4294967295)
}
function Finish([string]$stage, [string]$result) {
  Write-Status "done" 100 $true $result
  Append-Log ("RESULT=" + $result)
}
try { [System.IO.File]::WriteAllText($log, "", (New-Object System.Text.UTF8Encoding($false))) } catch {}
Append-Log ("inicio " + (Get-Date).ToString("o") + " run=" + $runId)
Write-Status "starting" $null $false $null
try {
  if (Test-Path -LiteralPath $stopFlag) { Finish "starting" "cancelled"; exit 0 }
  $code = Invoke-Stage "dism-checkhealth" (Join-Path $env:WINDIR "System32\Dism.exe") @("/Online","/Cleanup-Image","/CheckHealth")
  Append-Log ("checkhealth exit=" + $code)
  $restoreOk = $false
  $sfcOk = $false
  $result = "failed"
  if (Test-Path -LiteralPath $stopFlag) { Finish "dism-scanhealth" "cancelled"; exit 0 }
  $code = Invoke-Stage "dism-scanhealth" (Join-Path $env:WINDIR "System32\Dism.exe") @("/Online","/Cleanup-Image","/ScanHealth")
  $scanCode = To-UInt32 $code
  $scanCorrupt = ($scanCode -eq (To-UInt32 0x800F081F))
  Append-Log ("scanhealth exit=" + $scanCode)
  if (Test-Path -LiteralPath $stopFlag) { Finish "dism-scanhealth" "cancelled"; exit 0 }
  if ($scanCorrupt) {
    if (Test-Path -LiteralPath $stopFlag) { Finish "dism-restorehealth" "cancelled"; exit 0 }
    $code = Invoke-Stage "dism-restorehealth" (Join-Path $env:WINDIR "System32\Dism.exe") @("/Online","/Cleanup-Image","/RestoreHealth")
    $restoreOk = ($code -eq 0 -or $code -eq 3010)
    Append-Log ("restorehealth exit=" + $code)
    if (Test-Path -LiteralPath $stopFlag) { Finish "dism-restorehealth" "cancelled"; exit 0 }
  }
  if (Test-Path -LiteralPath $stopFlag) { Finish "sfc" "cancelled"; exit 0 }
  $code = Invoke-Stage "sfc" (Join-Path $env:WINDIR "System32\sfc.exe") @("/scannow")
  Append-Log ("sfc exit=" + $code)
  $sfcHealthy = ($code -eq 0)
  $sfcRepaired = ($code -eq 1)
  $sfcNotRepaired = ($code -eq 2)
  $sfcOk = ($sfcHealthy -or $sfcRepaired)
  if (Test-Path -LiteralPath $stopFlag) { Finish "sfc" "cancelled"; exit 0 }
  if ($scanCorrupt) {
    if ($restoreOk -and $sfcOk) { $result = "repaired" } else { $result = "repair-needed" }
  } elseif ($scanCode -eq 0) {
    if ($sfcHealthy) { $result = "ok" }
    elseif ($sfcRepaired) { $result = "repaired" }
    elseif ($sfcNotRepaired) { $result = "repair-needed" }
    else { $result = "failed" }
  } else {
    $result = "failed"
  }
  Finish "sfc" $result
  exit 0
} catch {
  Append-Log ("ERRO: " + $_.Exception.Message)
  Finish "done" "failed"
  exit 1
}"#;

/// Script interno FIXO executado ELEVADO. Cria a pasta com ACL por SID, grava o
/// log completo em `ultimo.log` e a sentinela `RESULT=...` no fim.
pub fn build_inner_script(options: &SaudeWindowsScriptOptions) -> String {
    let header = [
        "$ErrorActionPreference = \"SilentlyContinue\"".to_owned(),
        format!("$runId = {}", ps_quote(&options.run_id)),
        format!("$dir = {}", ps_quote(&options.status_dir)),
        format!("$status = {}", ps_quote(&options.status_file)),
        format!("$log = {}", ps_quote(&options.log_file)),
        format!("$stopFlag = {}", ps_quote(&options.stop_flag)),
    ]
    .join("\n");
    format!("{header}{INNER_SCRIPT_BODY}")
}

/// Comando NÃO elevado: abre UM UAC e espera o script interno. Cancelamento do
/// UAC vira exit 1223. Só aspas simples: o launcher é passado por `-Command`.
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
    if launcher.chars().count() <= SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH {
        return None;
    }
    Some("O script de verificação ficou longo demais para o Windows; reduza o script.".to_owned())
}

/// Desfecho de uma execução (injetável via `SaudeWindowsRunner`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FollowOutcome {
    pub result: SaudeWindowsResultStatus,
    pub error: Option<String>,
    pub uac_cancelled: bool,
}

impl FollowOutcome {
    pub fn failed(error: impl Into<String>) -> Self {
        Self {
            result: SaudeWindowsResultStatus::Failed,
            error: Some(error.into()),
            uac_cancelled: false,
        }
    }
}

/// Executor da verificação (produção: PowerShell/UAC; testes: fake).
pub trait SaudeWindowsRunner: Send + Sync + 'static {
    fn run(
        &self,
        run_id: &str,
        paths: &SaudeWindowsPaths,
        on_update: &(dyn Fn(SaudeWindowsStage, Option<f64>) + Send + Sync),
    ) -> FollowOutcome;
}

fn hidden_command(program: &str, args: &[String]) -> Command {
    let mut command = Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn read_run_status(paths: &SaudeWindowsPaths, run_id: &str) -> Option<SaudeWindowsStatusFile> {
    let text = fs::read_to_string(&paths.status_file).ok()?;
    let parsed = parse_status(&text)?;
    if parsed.run_id != run_id {
        return None;
    }
    Some(parsed)
}

/// Executor real: prepara arquivos, dispara o launcher PowerShell (sem shell)
/// e faz polling do `status.json` até o término/timeout.
pub struct SystemSaudeWindowsRunner;

impl SaudeWindowsRunner for SystemSaudeWindowsRunner {
    fn run(
        &self,
        run_id: &str,
        paths: &SaudeWindowsPaths,
        on_update: &(dyn Fn(SaudeWindowsStage, Option<f64>) + Send + Sync),
    ) -> FollowOutcome {
        if let Some(stop_flag) = &paths.stop_flag {
            let _ = fs::remove_file(stop_flag);
            if let Some(parent) = stop_flag.parent() {
                let _ = fs::create_dir_all(parent);
            }
        }
        let _ = fs::remove_file(&paths.status_file);

        let inner = build_inner_script(&SaudeWindowsScriptOptions {
            run_id: run_id.to_owned(),
            status_dir: paths.status_dir.to_string_lossy().into_owned(),
            status_file: paths.status_file.to_string_lossy().into_owned(),
            log_file: paths.log_file.to_string_lossy().into_owned(),
            stop_flag: paths
                .stop_flag
                .as_ref()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_default(),
        });
        let launcher = build_launcher(&encode_powershell_script(&inner));
        if let Some(length_error) = check_launcher_length(&launcher) {
            logger::warn(
                "saude-windows",
                &format!(
                    "launcher com {} caracteres excede o limite de {}; spawn bloqueado",
                    launcher.chars().count(),
                    SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH
                ),
            );
            return FollowOutcome::failed(length_error);
        }

        let args = vec![
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-ExecutionPolicy".to_owned(),
            "Bypass".to_owned(),
            "-Command".to_owned(),
            launcher,
        ];
        let mut command = hidden_command("powershell.exe", &args);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(err) => {
                return FollowOutcome::failed(format!(
                    "Não foi possível iniciar o PowerShell: {err}"
                ));
            }
        };
        logger::info(
            "saude-windows",
            &format!(
                "execução iniciada (runId {})",
                &run_id[..run_id.len().min(8)]
            ),
        );

        // Drena os pipes para o processo não bloquear; o conteúdo nunca é logado.
        if let Some(mut stdout) = child.stdout.take() {
            thread::spawn(move || {
                use std::io::Read;
                let mut sink = Vec::new();
                let _ = stdout.read_to_end(&mut sink);
            });
        }
        if let Some(mut stderr) = child.stderr.take() {
            thread::spawn(move || {
                use std::io::Read;
                let mut sink = Vec::new();
                let _ = stderr.read_to_end(&mut sink);
            });
        }

        let started = Instant::now();
        let mut last_status: Option<SaudeWindowsStatusFile> = None;
        let mut exit_code: Option<i32> = None;

        loop {
            if started.elapsed().as_millis() as u64 > SAUDE_WINDOWS_TIMEOUT_MS {
                let _ = child.kill();
                let _ = child.wait();
                return FollowOutcome::failed(
                    "A verificação demorou mais de 60 minutos e foi interrompida do lado do Hub. O Windows pode continuar o trabalho em segundo plano.",
                );
            }

            if let Some(parsed) = read_run_status(paths, run_id) {
                last_status = Some(parsed.clone());
                on_update(parsed.stage, parsed.percent);
                if parsed.done && parsed.result.is_some() {
                    let result = parsed.result.unwrap_or(SaudeWindowsResultStatus::Failed);
                    wait_briefly_for_exit(&mut child);
                    return FollowOutcome {
                        result,
                        error: None,
                        uac_cancelled: false,
                    };
                }
            }

            match child.try_wait() {
                Ok(Some(status)) => {
                    exit_code = status.code();
                    if let Some(final_status) = read_run_status(paths, run_id) {
                        last_status = Some(final_status.clone());
                        on_update(final_status.stage, final_status.percent);
                        if final_status.done && final_status.result.is_some() {
                            return FollowOutcome {
                                result: final_status
                                    .result
                                    .unwrap_or(SaudeWindowsResultStatus::Failed),
                                error: None,
                                uac_cancelled: false,
                            };
                        }
                    }
                    break;
                }
                Ok(None) => {}
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            }

            thread::sleep(Duration::from_millis(SAUDE_WINDOWS_POLL_INTERVAL_MS));
        }

        if exit_code == Some(UAC_CANCELLED_CODE) {
            return FollowOutcome {
                result: SaudeWindowsResultStatus::Cancelled,
                error: Some(
                    "A permissão de administrador (UAC) foi cancelada. Nada foi alterado."
                        .to_owned(),
                ),
                uac_cancelled: true,
            };
        }
        if started.elapsed().as_millis() as u64 > SAUDE_WINDOWS_TIMEOUT_MS {
            return FollowOutcome::failed(
                "A verificação demorou mais de 60 minutos e foi interrompida do lado do Hub. O Windows pode continuar o trabalho em segundo plano.",
            );
        }
        match &last_status {
            Some(status) if status.done && status.result.is_some() => FollowOutcome {
                result: status.result.unwrap_or(SaudeWindowsResultStatus::Failed),
                error: None,
                uac_cancelled: false,
            },
            Some(_) => FollowOutcome {
                result: SaudeWindowsResultStatus::Failed,
                error: None,
                uac_cancelled: false,
            },
            None => FollowOutcome::failed(
                "A verificação terminou sem registrar um resultado. Consulte o log.",
            ),
        }
    }
}

fn wait_briefly_for_exit(child: &mut std::process::Child) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Debug)]
struct RuntimeState {
    supported: bool,
    running: bool,
    stage: SaudeWindowsStage,
    percent: Option<f64>,
    started_at_ms: Option<i64>,
    cancel_requested: bool,
    last_work_stage: SaudeWindowsStage,
    error: Option<String>,
    cancelled: bool,
    last_result: Option<SaudeWindowsLastResult>,
}

impl RuntimeState {
    fn idle(supported: bool, last_result: Option<SaudeWindowsLastResult>) -> Self {
        Self {
            supported,
            running: false,
            stage: SaudeWindowsStage::Idle,
            percent: None,
            started_at_ms: None,
            cancel_requested: false,
            last_work_stage: SaudeWindowsStage::Starting,
            error: None,
            cancelled: false,
            last_result,
        }
    }
}

type ProgressEmitter = Arc<dyn Fn(&SaudeWindowsProgress) + Send + Sync>;

/// Serviço em memória da Saúde do Windows (uma execução por vez).
///
/// O trabalho pesado roda em thread própria disparada por `start` (nunca na
/// thread do IPC); o `IpcFlowState` é conferido antes do despacho pelo handler.
pub struct SaudeWindowsService {
    paths: SaudeWindowsPaths,
    runner: Arc<dyn SaudeWindowsRunner>,
    emitter: ProgressEmitter,
    last_result_path: Option<PathBuf>,
    inner: Mutex<RuntimeState>,
    idle: Condvar,
}

impl SaudeWindowsService {
    /// Produção: caminhos do ambiente, executor real, suporte por plataforma.
    pub fn open_default(emitter: ProgressEmitter) -> Self {
        let paths = default_saude_windows_paths();
        let last_result_path = default_saude_data_dir().map(|dir| windows_last_path_in(&dir));
        let last_result = last_result_path.as_deref().and_then(load_last_result);
        let supported = cfg!(windows);
        Self {
            paths,
            runner: Arc::new(SystemSaudeWindowsRunner),
            emitter,
            last_result_path,
            inner: Mutex::new(RuntimeState::idle(supported, last_result)),
            idle: Condvar::new(),
        }
    }

    /// Construção com peças injetáveis (testes sem executar DISM/SFC reais).
    pub fn with_parts(
        paths: SaudeWindowsPaths,
        last_result_path: Option<PathBuf>,
        supported: bool,
        runner: Arc<dyn SaudeWindowsRunner>,
        emitter: ProgressEmitter,
    ) -> Self {
        let last_result = last_result_path.as_deref().and_then(load_last_result);
        Self {
            paths,
            runner,
            emitter,
            last_result_path,
            inner: Mutex::new(RuntimeState::idle(supported, last_result)),
            idle: Condvar::new(),
        }
    }

    pub fn paths(&self) -> &SaudeWindowsPaths {
        &self.paths
    }

    fn lock(&self) -> MutexGuard<'_, RuntimeState> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn emit_progress(&self) {
        let progress = self.status();
        (self.emitter)(&progress);
    }

    /// Estado atual + último resultado persistido, sempre validado.
    pub fn status(&self) -> SaudeWindowsProgress {
        let inner = self.lock();
        let elapsed_ms = if inner.running {
            inner
                .started_at_ms
                .map(|started| (now_ms() - started).max(0) as u64)
        } else {
            None
        };
        SaudeWindowsProgress {
            supported: inner.supported,
            running: inner.running,
            stage: inner.stage,
            percent: inner.percent,
            elapsed_ms,
            cancel_requested: inner.cancel_requested,
            last_result: inner.last_result.clone(),
            log_path: if inner.supported {
                Some(self.paths.log_file.to_string_lossy().into_owned())
            } else {
                None
            },
            error: inner.error.clone(),
            cancelled: if inner.cancelled { Some(true) } else { None },
        }
    }

    fn next_run_id() -> String {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        format!("{:x}{:x}{:x}", now_ms(), std::process::id(), seq)
    }

    /// Inicia o fluxo completo e retorna imediatamente; uma execução por vez.
    pub fn start(self: &Arc<Self>) -> SaudeWindowsStartResult {
        {
            let mut inner = self.lock();
            if !inner.supported {
                return SaudeWindowsStartResult {
                    supported: false,
                    ok: false,
                    error: Some("A Saúde do Windows está disponível apenas no Windows.".to_owned()),
                };
            }
            if inner.running {
                return SaudeWindowsStartResult {
                    supported: true,
                    ok: false,
                    error: Some("Já existe uma verificação em andamento.".to_owned()),
                };
            }
            inner.running = true;
            inner.stage = SaudeWindowsStage::Starting;
            inner.percent = None;
            inner.started_at_ms = Some(now_ms());
            inner.cancel_requested = false;
            inner.last_work_stage = SaudeWindowsStage::Starting;
            inner.error = None;
            inner.cancelled = false;
        }
        let run_id = Self::next_run_id();
        logger::info("saude-windows", "verificação solicitada; aguardando UAC");
        self.emit_progress();

        let service = Arc::clone(self);
        thread::Builder::new()
            .name("kolnd-saude-windows".to_owned())
            .spawn(move || {
                let observer = |stage: SaudeWindowsStage, percent: Option<f64>| {
                    service.update_progress(stage, percent);
                };
                let paths = service.paths.clone();
                let outcome = service.runner.run(&run_id, &paths, &observer);
                service.finalize(outcome);
            })
            .ok();

        SaudeWindowsStartResult {
            supported: true,
            ok: true,
            error: None,
        }
    }

    fn update_progress(&self, stage: SaudeWindowsStage, percent: Option<f64>) {
        {
            let mut inner = self.lock();
            if !inner.running {
                return;
            }
            if stage != SaudeWindowsStage::Done {
                inner.last_work_stage = stage;
            }
            inner.stage = stage;
            inner.percent = percent;
        }
        self.emit_progress();
    }

    fn finalize(&self, outcome: FollowOutcome) {
        let last_result = {
            let inner = self.lock();
            SaudeWindowsLastResult {
                status: outcome.result,
                stage: inner.last_work_stage,
                at: now_iso(),
                summary: summary_for(outcome.result, outcome.uac_cancelled),
            }
        };
        if let Some(path) = &self.last_result_path {
            if let Err(err) = write_json_atomic(path, &last_result) {
                logger::warn(
                    "saude-windows",
                    &format!("não foi possível persistir o último resultado: {err}"),
                );
            }
        }
        {
            let mut inner = self.lock();
            inner.last_result = Some(last_result);
            inner.running = false;
            inner.stage = SaudeWindowsStage::Done;
            inner.percent = if outcome.result == SaudeWindowsResultStatus::Failed {
                None
            } else {
                Some(100.0)
            };
            inner.started_at_ms = None;
            inner.error = outcome.error.clone();
            inner.cancelled = outcome.uac_cancelled;
            self.idle.notify_all();
        }
        logger::info(
            "saude-windows",
            &format!("verificação concluída: {}", outcome.result.as_str()),
        );
        self.emit_progress();
    }

    /// Pede o cancelamento entre estágios (grava `stop.flag`). SFC/DISM em
    /// andamento nunca são mortos no meio.
    pub fn cancel(&self) -> SaudeWindowsCancelResult {
        {
            let inner = self.lock();
            if !inner.running {
                return SaudeWindowsCancelResult {
                    ok: false,
                    error: Some("Nenhuma verificação em andamento.".to_owned()),
                };
            }
            if inner.cancel_requested {
                return SaudeWindowsCancelResult {
                    ok: true,
                    error: None,
                };
            }
        }
        let Some(stop_flag) = self.paths.stop_flag.clone() else {
            return SaudeWindowsCancelResult {
                ok: false,
                error: Some("Não foi possível localizar a pasta local do Hub.".to_owned()),
            };
        };
        let write_result = (|| -> std::io::Result<()> {
            if let Some(parent) = stop_flag.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(&stop_flag, now_iso())
        })();
        if write_result.is_err() {
            return SaudeWindowsCancelResult {
                ok: false,
                error: Some("Não foi possível gravar o pedido de cancelamento.".to_owned()),
            };
        }
        {
            let mut inner = self.lock();
            if !inner.running {
                return SaudeWindowsCancelResult {
                    ok: false,
                    error: Some("Nenhuma verificação em andamento.".to_owned()),
                };
            }
            inner.cancel_requested = true;
        }
        logger::info(
            "saude-windows",
            "cancelamento solicitado; será aplicado entre as etapas",
        );
        self.emit_progress();
        SaudeWindowsCancelResult {
            ok: true,
            error: None,
        }
    }

    /// Aguarda o término da execução em andamento (usado por testes).
    pub fn wait_for_idle(&self, timeout_ms: u64) -> bool {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1));
        let mut inner = self.lock();
        while inner.running {
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            let remaining = deadline.saturating_duration_since(now);
            match self.idle.wait_timeout(inner, remaining) {
                Ok((guard, _)) => inner = guard,
                Err(poisoned) => inner = poisoned.into_inner().0,
            }
        }
        true
    }
}

/// Emite `saude-windows:progress` na janela principal, se ela ainda existir.
pub fn emit_saude_windows_progress(app: &tauri::AppHandle, progress: &SaudeWindowsProgress) {
    use tauri::Emitter;
    if crate::window::main_window(app).is_none() {
        logger::debug(
            "saude-windows",
            "janela principal ausente; saude-windows:progress não emitido",
        );
        return;
    }
    if let Err(err) = app.emit_to(
        crate::window::MAIN_WINDOW_LABEL,
        SAUDE_WINDOWS_PROGRESS_EVENT,
        progress,
    ) {
        logger::debug(
            "saude-windows",
            &format!("falha ao emitir saude-windows:progress: {err}"),
        );
    }
}

#[cfg(test)]
#[path = "windows.test.rs"]
mod tests;
