//! Programas instalados (somente leitura): lê as chaves `Uninstall` do
//! registro (HKLM 64/32 bits e HKCU) e devolve nome, versão, fabricante,
//! tamanho estimado e suporte a desinstalador. O comando de desinstalação
//! nunca sai do backend — a tela só recebe o id opaco e o status.

#![allow(dead_code)]

use crate::logger;
use crate::system::run_powershell;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROGRAMS_QUERY_TIMEOUT_MS: u64 = 30_000;
pub const MAX_PROGRAMS: usize = 2000;
pub const PROGRAM_NAME_MAX_LENGTH: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledProgram {
    /// FNV-1a 64 bits (hex) do caminho da chave do registro — id opaco.
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_size_bytes: Option<u64>,
    pub scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub architecture: Option<String>,
    /// `msi`, `exe`, `unsupported` ou `none`.
    pub uninstaller: String,
    pub uninstaller_supported: bool,
}

/// Hash FNV-1a 64 bits em hex (16 caracteres) — id opaco estável.
pub fn stable_id(key: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.trim().to_ascii_lowercase().bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn first_command_token(command: &str) -> Option<String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let token = rest[..end].trim();
        if token.is_empty() {
            None
        } else {
            Some(token.to_owned())
        }
    } else {
        trimmed
            .split_whitespace()
            .next()
            .map(|token| token.trim().to_owned())
    }
}

fn basename(path: &str) -> String {
    let normalized = path.replace('/', "\\");
    match normalized.rfind('\\') {
        Some(index) => normalized[index + 1..].to_ascii_lowercase(),
        None => normalized.to_ascii_lowercase(),
    }
}

const BLOCKED_EXES: [&str; 6] = [
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "wscript.exe",
    "cscript.exe",
    "mshta.exe",
];

/// Classifica o comando de desinstalação em `msi`, `exe`, `unsupported` ou `none`.
pub fn classify_uninstaller(uninstall: &str, quiet: &str) -> &'static str {
    let command = if quiet.trim().is_empty() {
        uninstall.trim()
    } else {
        quiet.trim()
    };
    if command.is_empty() {
        return "none";
    }
    let Some(token) = first_command_token(command) else {
        return "unsupported";
    };
    let lower = token.to_ascii_lowercase();
    if lower == "msiexec" || lower == "msiexec.exe" || basename(&token) == "msiexec.exe" {
        return "msi";
    }
    let base = basename(&token);
    if BLOCKED_EXES.contains(&base.as_str()) {
        return "unsupported";
    }
    let absolute = (token.len() > 2 && token.as_bytes()[1] == b':')
        || token.starts_with("\\\\")
        || token.replace('/', "\\").contains('\\');
    if !absolute || !base.ends_with(".exe") {
        return "unsupported";
    }
    "exe"
}

fn opt_text(value: Option<&Value>, max_len: usize) -> Option<String> {
    let raw = value?.as_str()?.trim();
    if raw.is_empty() || raw.chars().any(|ch| ch.is_control()) || raw.len() > max_len {
        return None;
    }
    Some(raw.to_owned())
}

fn parse_size_kb(value: Option<&Value>) -> Option<u64> {
    let number = match value? {
        Value::Number(number) => number.as_u64()?,
        Value::String(text) => text.trim().parse::<u64>().ok()?,
        _ => return None,
    };
    number.checked_mul(1024)
}

/// Normaliza o JSON do PowerShell na lista de programas instalados.
pub fn build_programs(raw: &Value) -> Vec<InstalledProgram> {
    let rows: Vec<&Value> = match raw.get("programs") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("programs").into_iter().collect(),
        _ => Vec::new(),
    };
    let mut out = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for row in rows {
        if out.len() >= MAX_PROGRAMS {
            break;
        }
        let Some(map) = row.as_object() else {
            continue;
        };
        let Some(name) = opt_text(map.get("name"), PROGRAM_NAME_MAX_LENGTH) else {
            continue;
        };
        let key = map.get("key").and_then(Value::as_str).unwrap_or(&name);
        let id = stable_id(key);
        if seen.contains(&id) {
            continue;
        }
        seen.push(id.clone());
        let uninstall = map.get("uninstall").and_then(Value::as_str).unwrap_or("");
        let quiet = map.get("quiet").and_then(Value::as_str).unwrap_or("");
        let uninstaller = classify_uninstaller(uninstall, quiet);
        let scope = match map.get("scope").and_then(Value::as_str) {
            Some("user") => "user",
            _ => "machine",
        };
        out.push(InstalledProgram {
            id,
            name,
            version: opt_text(map.get("version"), 64),
            publisher: opt_text(map.get("publisher"), 200),
            install_location: opt_text(map.get("location"), 512),
            estimated_size_bytes: parse_size_kb(map.get("sizeKb")),
            scope: scope.to_owned(),
            architecture: opt_text(map.get("arch"), 8),
            uninstaller: uninstaller.to_owned(),
            uninstaller_supported: matches!(uninstaller, "msi" | "exe"),
        });
    }
    out.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    out
}

fn programs_script() -> &'static str {
    r#"$ErrorActionPreference = 'SilentlyContinue'
$paths = @(
  @{ path = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = '64' },
  @{ path = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = '32' },
  @{ path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user'; arch = '64' }
)
$out = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p.path)) { continue }
  foreach ($key in (Get-ChildItem -LiteralPath $p.path)) {
    $props = Get-ItemProperty -LiteralPath $key.PSPath
    if (-not $props -or -not $props.DisplayName) { continue }
    if ($props.SystemComponent -eq 1) { continue }
    if ($props.ReleaseType -match 'Update|Hotfix') { continue }
    [void]$out.Add([pscustomobject]@{
      key = [string]$key.PSPath
      name = [string]$props.DisplayName
      version = [string]$props.DisplayVersion
      publisher = [string]$props.Publisher
      location = [string]$props.InstallLocation
      uninstall = [string]$props.UninstallString
      quiet = [string]$props.QuietUninstallString
      sizeKb = $props.EstimatedSize
      scope = $p.scope
      arch = $p.arch
    })
  }
}
[pscustomobject]@{ programs = $out } | ConvertTo-Json -Depth 4 -Compress
"#
}

/// Lista os programas instalados no PC (somente leitura, sem log de nomes).
pub fn list_programs() -> Vec<InstalledProgram> {
    let output = run_powershell(programs_script(), PROGRAMS_QUERY_TIMEOUT_MS);
    if output.timed_out || output.spawn_error {
        logger::warn("system", "programas: consulta ao registro não concluiu");
        return Vec::new();
    }
    match serde_json::from_str::<Value>(output.stdout.trim()) {
        Ok(parsed) => {
            let programs = build_programs(&parsed);
            logger::info(
                "system",
                &format!("programas: {} instalado(s) lido(s)", programs.len()),
            );
            programs
        }
        Err(_) => {
            logger::warn("system", "programas: resposta inválida do PowerShell");
            Vec::new()
        }
    }
}

// Testes co-localizados (hash opaco, classificação de desinstalador e parser).
#[cfg(test)]
#[path = "programs.test.rs"]
mod tests;
