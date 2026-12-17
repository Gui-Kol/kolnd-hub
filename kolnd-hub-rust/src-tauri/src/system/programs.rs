//! Programas instalados e desinstalação: lê as chaves `Uninstall` do registro
//! (HKLM 64/32 bits e HKCU 64/32 bits) e devolve nome, versão, fabricante,
//! tamanho estimado e o status do desinstalador. O comando de desinstalação
//! nunca sai do backend: a tela só recebe o id opaco e o status; na hora de
//! desinstalar o id é re-resolvido no registro e o comando é validado
//! (MSI com GUID / EXE absoluto fora de `C:\Windows`, sem interpretadores).

#![allow(dead_code)]

use crate::ipc::validation::{
    validate_bool, validate_strict_object, ValidationError, ValidatorRule,
};
use crate::logger;
use crate::system::process::{run_process, ProcessOutput};
use crate::system::{encode_powershell_script, ps_quote, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};

pub const PROGRAMS_QUERY_TIMEOUT_MS: u64 = 30_000;
pub const PROGRAM_UNINSTALL_TIMEOUT_MS: u64 = 10 * 60_000;
pub const MAX_PROGRAMS: usize = 2000;
pub const PROGRAM_NAME_MAX_LENGTH: usize = 200;
pub const PROGRAM_ID_MAX_LENGTH: usize = 64;
pub const PROGRAM_OUTPUT_LIMIT: usize = 8000;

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

/// Entrada bruta do registro (uso interno: nunca sai do backend).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramRecord {
    pub id: String,
    pub key_path: String,
    pub name: String,
    pub version: Option<String>,
    pub publisher: Option<String>,
    pub install_location: Option<String>,
    pub uninstall: String,
    pub quiet: String,
    pub estimated_size_bytes: Option<u64>,
    pub scope: String,
    pub architecture: Option<String>,
}

/// Comando de desinstalação resolvido e validado (nunca vem do renderer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UninstallCommand {
    Msi { product_code: String },
    Exe { exe: String, args: Vec<String> },
}

impl UninstallCommand {
    pub fn kind(&self) -> &'static str {
        match self {
            UninstallCommand::Msi { .. } => "msi",
            UninstallCommand::Exe { .. } => "exe",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedProgram {
    pub id: String,
    pub name: String,
    pub command: UninstallCommand,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramUninstallResult {
    pub id: String,
    pub name: String,
    pub ok: bool,
    pub needs_admin: bool,
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs_reboot: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramUninstallPayload {
    pub id: String,
    pub elevated: bool,
}

/// Guarda de reentrância (uma desinstalação por vez).
#[derive(Debug, Default)]
pub struct ProgramUninstallState {
    running: AtomicBool,
}

pub struct ProgramUninstallGuard<'a> {
    state: &'a ProgramUninstallState,
}

impl Drop for ProgramUninstallGuard<'_> {
    fn drop(&mut self) {
        self.state.running.store(false, Ordering::Release);
    }
}

impl ProgramUninstallState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    pub fn try_begin(&self) -> Option<ProgramUninstallGuard<'_>> {
        if self
            .running
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            Some(ProgramUninstallGuard { state: self })
        } else {
            None
        }
    }
}

/// Regra de validação (Task 04) do id opaco de programa (hex, até 64).
#[derive(Debug, Clone, Copy)]
pub struct ProgramIdRule;

impl ValidatorRule for ProgramIdRule {
    type Output = String;

    fn validate(&self, value: &Value) -> Result<String, ValidationError> {
        let raw = value
            .as_str()
            .ok_or_else(|| ValidationError::invalid_type("id"))?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::empty("id"));
        }
        if trimmed.len() > PROGRAM_ID_MAX_LENGTH {
            return Err(ValidationError::too_long("id", PROGRAM_ID_MAX_LENGTH));
        }
        if !trimmed.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return Err(ValidationError::invalid_format("id"));
        }
        Ok(trimmed.to_ascii_lowercase())
    }
}

/// Valida o payload `{ id, elevated? }` de `system_programs_uninstall`.
pub fn validate_uninstall_payload(
    payload: &Value,
) -> Result<ProgramUninstallPayload, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["id", "elevated"], &["id"])?;
    let id = ProgramIdRule.validate(map.get("id").unwrap_or(&Value::Null))?;
    let elevated = match map.get("elevated") {
        None => false,
        Some(value) => validate_bool(value, "elevated")?,
    };
    Ok(ProgramUninstallPayload { id, elevated })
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

/// `true` quando o caminho está sob a pasta do Windows (`C:\Windows\...`).
pub fn is_under_windows_directory(path: &str) -> bool {
    let normalized = path.replace('/', "\\");
    let bytes = normalized.as_bytes();
    if bytes.len() < 10 {
        return false;
    }
    if !(bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\') {
        return false;
    }
    let rest = &normalized[3..];
    if rest.len() < 7 || !rest[..7].eq_ignore_ascii_case("windows") {
        return false;
    }
    rest.len() == 7 || rest.as_bytes()[7] == b'\\'
}

/// `true` quando o caminho é absoluto no Windows (`C:\...` ou `\\servidor\share`).
pub fn is_absolute_windows_path(value: &str) -> bool {
    let normalized = value.replace('/', "\\");
    let bytes = normalized.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
        return true;
    }
    // UNC: \\servidor\share
    if !normalized.starts_with("\\\\") {
        return false;
    }
    let rest = &normalized[2..];
    let mut parts = rest.split('\\');
    let server = parts.next().unwrap_or("");
    let share = parts.next().unwrap_or("");
    !server.is_empty() && !share.is_empty()
}

/// Tokeniza uma linha de comando no padrão do Windows (aspas duplas, barras e
/// espaços), devolvendo os tokens sem as aspas. O resultado vai como argv
/// separado para `Command::args` — nunca para um shell.
pub fn parse_windows_command_line(raw: &str) -> Vec<String> {
    if raw.is_empty() {
        return Vec::new();
    }
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut has_token = false;
    let mut backslashes = 0usize;
    for ch in raw.chars() {
        if ch == '\\' {
            backslashes += 1;
            continue;
        }
        if ch == '"' {
            if backslashes > 0 {
                for _ in 0..(backslashes / 2) {
                    current.push('\\');
                }
                if backslashes % 2 == 1 {
                    current.push('"');
                } else {
                    in_quotes = !in_quotes;
                }
                backslashes = 0;
                has_token = true;
            } else {
                in_quotes = !in_quotes;
                has_token = true;
            }
            continue;
        }
        if backslashes > 0 {
            for _ in 0..backslashes {
                current.push('\\');
            }
            backslashes = 0;
        }
        if !in_quotes && (ch == ' ' || ch == '\t') {
            if has_token || !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
                has_token = false;
            }
            continue;
        }
        current.push(ch);
        has_token = true;
    }
    if backslashes > 0 {
        for _ in 0..backslashes {
            current.push('\\');
        }
    }
    if has_token || !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn find_msi_guid_in(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() < 38 {
        return None;
    }
    for start in 0..=chars.len() - 38 {
        if chars[start] != '{' || chars[start + 37] != '}' {
            continue;
        }
        let mut ok = true;
        for (offset, ch) in chars[start + 1..start + 37].iter().enumerate() {
            if matches!(offset, 8 | 13 | 18 | 23) {
                if *ch != '-' {
                    ok = false;
                    break;
                }
            } else if !ch.is_ascii_hexdigit() {
                ok = false;
                break;
            }
        }
        if ok {
            return Some(
                chars[start..start + 38]
                    .iter()
                    .collect::<String>()
                    .to_ascii_uppercase(),
            );
        }
    }
    None
}

/// Extrai o ProductCode de `/I{GUID}` ou `/X{GUID}` (GUID canônico entre
/// chaves). Devolve em maiúsculas ou `None`.
pub fn extract_msi_product_code(raw: &str) -> Option<String> {
    let tokens = parse_windows_command_line(raw);
    for index in 1..tokens.len() {
        let token = &tokens[index];
        let mut chars = token.chars();
        if chars.next() != Some('/') {
            continue;
        }
        let Some(flag) = chars.next() else {
            continue;
        };
        if !(flag.eq_ignore_ascii_case(&'i') || flag.eq_ignore_ascii_case(&'x')) {
            continue;
        }
        let inline: String = chars.collect();
        let inline = inline.trim();
        let candidate = if !inline.is_empty() {
            inline.to_owned()
        } else {
            tokens.get(index + 1).cloned().unwrap_or_default()
        };
        if let Some(guid) = find_msi_guid_in(&candidate) {
            return Some(guid);
        }
    }
    None
}

/// Resolve e valida o comando de desinstalação (mesmas regras do Electron).
pub fn resolve_uninstall_command(raw: &str) -> Result<UninstallCommand, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("Sem comando de desinstalação.".to_owned());
    }
    let tokens = parse_windows_command_line(text);
    let Some(exe) = tokens.first().cloned() else {
        return Err("Comando de desinstalação vazio.".to_owned());
    };
    if exe.is_empty() {
        return Err("Comando de desinstalação vazio.".to_owned());
    }
    let args = tokens[1..].to_vec();
    let base = basename(&exe);

    if base == "msiexec" || base == "msiexec.exe" {
        let product_code = extract_msi_product_code(text).ok_or_else(|| {
            "Comando MSI sem um código de produto (/I{GUID} ou /X{GUID}) válido.".to_owned()
        })?;
        return Ok(UninstallCommand::Msi { product_code });
    }
    if BLOCKED_EXES.contains(&base.as_str()) {
        return Err(format!(
            "Desinstalador não suportado ({base}): scripts e interpretadores são bloqueados."
        ));
    }
    if !is_absolute_windows_path(&exe) {
        return Err(
            "O caminho do desinstalador não é absoluto — comando não suportado.".to_owned(),
        );
    }
    if is_under_windows_directory(&exe) {
        return Err("Executável da pasta do Windows bloqueado por segurança.".to_owned());
    }
    Ok(UninstallCommand::Exe { exe, args })
}

fn normalize_program_name(value: &str) -> String {
    value
        .replace(['™', '®', '©'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// `true` para componentes do próprio Hub/Kloud (nunca desinstalar por aqui).
pub fn is_protected_program_name(name: &str) -> bool {
    let normalized = normalize_program_name(name);
    let compact: String = normalized
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect();
    if compact.is_empty() {
        return false;
    }
    compact.contains("kolnd") || compact.contains("kloud")
}

/// Classifica o comando de desinstalação em `msi`, `exe`, `unsupported` ou `none`.
pub fn classify_uninstaller(uninstall: &str, quiet: &str) -> &'static str {
    let command = if uninstall.trim().is_empty() {
        quiet.trim()
    } else {
        uninstall.trim()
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
    if is_under_windows_directory(&token) {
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

/// Normaliza o JSON do PowerShell nas entradas brutas (inclui comandos; uso
/// interno do backend).
pub fn parse_program_records(raw: &Value) -> Vec<ProgramRecord> {
    let rows: Vec<&Value> = match raw.get("programs") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("programs").into_iter().collect(),
        _ => Vec::new(),
    };
    let mut out: Vec<ProgramRecord> = Vec::new();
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
        let scope = match map.get("scope").and_then(Value::as_str) {
            Some("user") => "user",
            _ => "machine",
        };
        out.push(ProgramRecord {
            id,
            key_path: key.trim().to_owned(),
            name,
            version: opt_text(map.get("version"), 64),
            publisher: opt_text(map.get("publisher"), 200),
            install_location: opt_text(map.get("location"), 512),
            uninstall: map
                .get("uninstall")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_owned(),
            quiet: map
                .get("quiet")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_owned(),
            estimated_size_bytes: parse_size_kb(map.get("sizeKb")),
            scope: scope.to_owned(),
            architecture: opt_text(map.get("arch"), 8),
        });
    }
    out
}

pub fn record_to_program(record: &ProgramRecord) -> InstalledProgram {
    let uninstaller = classify_uninstaller(&record.uninstall, &record.quiet);
    InstalledProgram {
        id: record.id.clone(),
        name: record.name.clone(),
        version: record.version.clone(),
        publisher: record.publisher.clone(),
        install_location: record.install_location.clone(),
        estimated_size_bytes: record.estimated_size_bytes,
        scope: record.scope.clone(),
        architecture: record.architecture.clone(),
        uninstaller: uninstaller.to_owned(),
        uninstaller_supported: matches!(uninstaller, "msi" | "exe"),
    }
}

/// Normaliza o JSON do PowerShell na lista de programas instalados.
pub fn build_programs(raw: &Value) -> Vec<InstalledProgram> {
    let mut out: Vec<InstalledProgram> = parse_program_records(raw)
        .iter()
        .map(record_to_program)
        .collect();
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
  @{ path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user'; arch = '64' },
  @{ path = 'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user'; arch = '32' }
)
$out = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  if (-not (Test-Path -LiteralPath $p.path)) { continue }
  foreach ($key in (Get-ChildItem -LiteralPath $p.path)) {
    $props = Get-ItemProperty -LiteralPath $key.PSPath
    if (-not $props -or -not $props.DisplayName) { continue }
    if ($props.SystemComponent -eq 1) { continue }
    if ($props.ParentKeyName) { continue }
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

/// Lê as entradas brutas do registro (None quando a consulta falha).
pub fn query_program_records() -> Option<Vec<ProgramRecord>> {
    let output = run_powershell(programs_script(), PROGRAMS_QUERY_TIMEOUT_MS);
    if output.timed_out || output.spawn_error {
        logger::warn("system", "programas: consulta ao registro não concluiu");
        return None;
    }
    match serde_json::from_str::<Value>(output.stdout.trim()) {
        Ok(parsed) => Some(parse_program_records(&parsed)),
        Err(_) => {
            logger::warn("system", "programas: resposta inválida do PowerShell");
            None
        }
    }
}

/// Lista os programas instalados no PC (somente leitura, sem log de nomes).
pub fn list_programs() -> Vec<InstalledProgram> {
    let Some(records) = query_program_records() else {
        return Vec::new();
    };
    let mut programs: Vec<InstalledProgram> = records.iter().map(record_to_program).collect();
    programs.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    logger::info(
        "system",
        &format!("programas: {} instalado(s) lido(s)", programs.len()),
    );
    programs
}

/// Re-lê o registro e resolve um id opaco para o comando validado.
pub fn resolve_program_by_id(id: &str) -> Result<ResolvedProgram, String> {
    let normalized = id.trim().to_ascii_lowercase();
    if normalized.is_empty() || !normalized.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("Programa inválido.".to_owned());
    }
    let records = query_program_records().ok_or_else(|| {
        "Não foi possível ler o registro de programas instalados. Tente novamente.".to_owned()
    })?;
    let record = records
        .into_iter()
        .find(|record| record.id == normalized)
        .ok_or_else(|| {
            "Programa não encontrado no registro. Ele pode ter sido removido ou atualizado."
                .to_owned()
        })?;
    if is_protected_program_name(&record.name) {
        return Err(
            "Este programa é um componente protegido do Hub e não pode ser desinstalado por aqui."
                .to_owned(),
        );
    }
    let raw_command = if record.uninstall.trim().is_empty() {
        record.quiet.as_str()
    } else {
        record.uninstall.as_str()
    };
    let command = resolve_uninstall_command(raw_command)?;
    Ok(ResolvedProgram {
        id: record.id,
        name: record.name,
        command,
    })
}

fn limit_output(output: &ProcessOutput) -> Option<String> {
    let stdout = output.stdout.trim();
    let stderr = output.stderr.trim();
    let text = match (stdout.is_empty(), stderr.is_empty()) {
        (true, true) => return None,
        (false, true) => stdout.to_owned(),
        (true, false) => stderr.to_owned(),
        (false, false) => format!("{stdout}\n{stderr}"),
    };
    if text.chars().count() > PROGRAM_OUTPUT_LIMIT {
        let skip = text.chars().count() - PROGRAM_OUTPUT_LIMIT;
        Some(text.chars().skip(skip).collect())
    } else {
        Some(text)
    }
}

fn is_elevation_failure(output: &ProcessOutput) -> bool {
    if !output.spawn_error {
        return false;
    }
    let text = output.stderr.to_lowercase();
    text.contains("740")
        || text.contains("elevation")
        || text.contains("requires elevation")
        || text.contains("access is denied")
        || text.contains("acesso negado")
        || text.contains("elevação")
        || text.contains("elevacao")
}

fn is_uac_denied(output: &ProcessOutput) -> bool {
    let text = format!("{} {}", output.stderr, output.stdout).to_lowercase();
    text.contains("canceled by the user")
        || text.contains("cancelled by the user")
        || text.contains("cancelado pelo usuário")
        || text.contains("cancelada pelo usuário")
        || text.contains("0x800704c7")
        || text.contains("código 1223")
        || text.contains("code 1223")
}

/// Mensagem pt-BR para códigos de saída comuns de desinstaladores.
pub fn describe_exit_code(code: Option<i32>) -> String {
    match code {
        Some(1602) => "Cancelado por você.".to_owned(),
        Some(1605) | Some(1612) => {
            "O programa já não estava instalado — nada foi removido.".to_owned()
        }
        Some(1618) | Some(1500) => {
            "Outra instalação do Windows está em andamento. Aguarde e tente de novo.".to_owned()
        }
        Some(1625) => "Esta máquina bloqueia desinstalações por política de grupo.".to_owned(),
        Some(1603) => "O Windows não conseguiu desinstalar (código 1603).".to_owned(),
        Some(1641) | Some(3010) => "Reinicie o PC para concluir a remoção.".to_owned(),
        Some(1223) => "Você recusou a permissão (UAC). Nada foi removido.".to_owned(),
        Some(code) => format!("A desinstalação terminou com um código inesperado ({code})."),
        None => "A desinstalação terminou sem um código de saída conhecido.".to_owned(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutedUninstall {
    pub ok: bool,
    pub needs_admin: bool,
    pub exit_code: Option<i32>,
    pub needs_reboot: bool,
    pub error: Option<String>,
    pub detail: Option<String>,
}

/// Traduz o resultado do processo para o laudo do item (puro, testável).
pub fn result_from_run(output: &ProcessOutput, kind: &str) -> ExecutedUninstall {
    let detail = limit_output(output);
    if output.timed_out {
        return ExecutedUninstall {
            ok: false,
            needs_admin: false,
            exit_code: None,
            needs_reboot: false,
            error: Some("A desinstalação excedeu o tempo limite de 10 minutos.".to_owned()),
            detail,
        };
    }
    if is_elevation_failure(output) {
        return ExecutedUninstall {
            ok: false,
            needs_admin: true,
            exit_code: None,
            needs_reboot: false,
            error: Some("O desinstalador precisa de permissão de administrador.".to_owned()),
            detail,
        };
    }
    if is_uac_denied(output) {
        return ExecutedUninstall {
            ok: false,
            needs_admin: false,
            exit_code: output.code,
            needs_reboot: false,
            error: Some("Você recusou a permissão (UAC). Nada foi removido.".to_owned()),
            detail,
        };
    }
    let success_codes: &[i32] = if kind == "msi" {
        &[0, 1605, 1612, 3010, 1641]
    } else {
        &[0, 3010, 1641]
    };
    let ok = output
        .code
        .is_some_and(|code| success_codes.contains(&code));
    let needs_reboot = matches!(output.code, Some(3010) | Some(1641));
    let error = if ok {
        None
    } else if output.spawn_error && output.code.is_none() {
        Some("Não foi possível iniciar o desinstalador.".to_owned())
    } else {
        Some(describe_exit_code(output.code))
    };
    ExecutedUninstall {
        ok,
        needs_admin: false,
        exit_code: output.code,
        needs_reboot,
        error,
        detail,
    }
}

fn build_elevated_runner(inner_script: &str) -> String {
    let encoded = encode_powershell_script(inner_script);
    format!(
        "$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','{encoded}'; if ($null -eq $p) {{ exit 1 }}; exit $p.ExitCode"
    )
}

fn msi_inner_script(product_code: &str) -> String {
    let guid = ps_quote(product_code);
    format!(
        "$p = Start-Process msiexec.exe -Wait -PassThru -WindowStyle Hidden -ArgumentList '/x','\"{guid}\"','/qn','/norestart'\nif ($null -eq $p) {{ exit 1 }}\nexit $p.ExitCode"
    )
}

fn exe_inner_script(exe: &str, args: &[String]) -> String {
    let quoted_exe = ps_quote(exe);
    let argument_list = if args.is_empty() {
        String::new()
    } else {
        let joined = args
            .iter()
            .map(|arg| format!("'{}'", ps_quote(arg)))
            .collect::<Vec<_>>()
            .join(", ");
        format!(" -ArgumentList @({joined})")
    };
    format!(
        "$p = Start-Process -FilePath '{quoted_exe}'{argument_list} -Verb RunAs -Wait -PassThru -WindowStyle Hidden\nif ($null -eq $p) {{ exit 1 }}\nexit $p.ExitCode"
    )
}

fn run_elevated_script(inner_script: &str) -> ProcessOutput {
    let runner = build_elevated_runner(inner_script);
    run_powershell(&runner, PROGRAM_UNINSTALL_TIMEOUT_MS)
}

/// Executa o comando validado (sem shell; MSI sempre elevado; EXE direto ou
/// elevado via UAC conforme a escolha explícita do usuário).
pub fn execute_uninstall_command(command: &UninstallCommand, elevated: bool) -> ProcessOutput {
    match command {
        UninstallCommand::Msi { product_code } => {
            run_elevated_script(&msi_inner_script(product_code))
        }
        UninstallCommand::Exe { exe, args } => {
            if elevated {
                run_elevated_script(&exe_inner_script(exe, args))
            } else {
                run_process(exe, args, PROGRAM_UNINSTALL_TIMEOUT_MS)
            }
        }
    }
}

/// Executa um comando já resolvido com runner injetável (testes).
pub fn execute_resolved_with<F>(
    prepared: &ResolvedProgram,
    elevated: bool,
    runner: F,
) -> ProgramUninstallResult
where
    F: FnOnce(&UninstallCommand, bool) -> ProcessOutput,
{
    let kind = prepared.command.kind();
    let output = runner(&prepared.command, elevated);
    let executed = result_from_run(&output, kind);
    ProgramUninstallResult {
        id: prepared.id.clone(),
        name: prepared.name.clone(),
        ok: executed.ok,
        needs_admin: executed.needs_admin,
        exit_code: executed.exit_code,
        needs_reboot: if executed.needs_reboot {
            Some(true)
        } else {
            None
        },
        error: executed.error,
        detail: executed.detail,
    }
}

fn error_result(id: &str, name: &str, error: String) -> ProgramUninstallResult {
    ProgramUninstallResult {
        id: id.to_owned(),
        name: name.to_owned(),
        ok: false,
        needs_admin: false,
        exit_code: None,
        needs_reboot: None,
        error: Some(error),
        detail: None,
    }
}

/// Fluxo completo de desinstalação de um item identificado pelo id opaco.
pub fn uninstall_program(id: &str, elevated: bool) -> ProgramUninstallResult {
    let normalized = id.trim().to_ascii_lowercase();
    match resolve_program_by_id(&normalized) {
        Ok(prepared) => execute_resolved_with(&prepared, elevated, execute_uninstall_command),
        Err(error) => error_result(&normalized, "", error),
    }
}

// Testes co-localizados (hash opaco, classificação de desinstalador e parser).
#[cfg(test)]
#[path = "programs.test.rs"]
mod tests;
