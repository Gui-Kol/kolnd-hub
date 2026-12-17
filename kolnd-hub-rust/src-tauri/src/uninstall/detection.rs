//! Detecção somente leitura da desinstalação do Kolnd Hub.
//!
//! Replica `uninstallDetection.ts` do Electron: consulta tolerante das chaves
//! `Uninstall` do registro e resolução do desinstalador do Hub. Nenhuma função
//! aqui apaga arquivo, altera registro ou eleva processos; falha/acesso
//! negado/JSON inválido nunca vira pânico — só `None`/`missing`/lista vazia.

use crate::logger;
use crate::system::run_powershell;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

/// Nome do desinstalador NSIS gerado pelo empacotamento do Hub.
pub const DEFAULT_HUB_UNINSTALLER_NAME: &str = "Uninstall Kolnd Hub.exe";
const UNINSTALL_QUERY_TIMEOUT_MS: u64 = 20_000;

/// Entrada de desinstalação encontrada no registro.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallEntry {
    /// GUID do produto MSI (com chaves); `None` quando não é MSI.
    pub product_code: Option<String>,
    /// `UninstallString` com as aspas externas removidas.
    pub uninstall_string: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    /// `machine`, `user`, `both` ou `unknown`.
    pub scope: String,
}

/// Disponibilidade do desinstalador do Hub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubUninstallDetection {
    pub available: bool,
    pub uninstaller_path: Option<String>,
    /// `default-path`, `registry` ou `None`.
    pub source: Option<String>,
    pub entry: Option<UninstallEntry>,
    /// `exe` (NSIS) ou `msi` (fallback pelo ProductCode do registro).
    pub method: Option<String>,
}

impl HubUninstallDetection {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            uninstaller_path: None,
            source: None,
            entry: None,
            method: None,
        }
    }

    /// Alvo executável da desinstalação do Hub, se disponível.
    pub fn target(&self) -> Option<HubUninstallTarget> {
        if !self.available {
            return None;
        }
        if self.method.as_deref() == Some("msi") {
            let code = self
                .entry
                .as_ref()
                .and_then(|entry| entry.product_code.clone())?;
            return valid_product_code(&code).then_some(HubUninstallTarget::Msi(code));
        }
        let path = self.uninstaller_path.clone()?;
        Some(HubUninstallTarget::Exe(path))
    }
}

/// Alvo do desinstalador do Hub: executável NSIS ou remoção MSI elevada.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HubUninstallTarget {
    Exe(String),
    Msi(String),
}

/// Status exposto por `uninstall:hub-status` (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubUninstallStatus {
    pub available: bool,
    pub uninstaller_path: Option<String>,
    pub is_packaged: bool,
}

impl HubUninstallStatus {
    pub fn from_detection(detection: &HubUninstallDetection, is_packaged: bool) -> Self {
        Self {
            available: detection.available,
            uninstaller_path: detection.uninstaller_path.clone(),
            is_packaged,
        }
    }
}

// ── Parsers e classificações puras ────────────────────────────────────────

/// Classifica o `DisplayName`: somente o Hub exatamente `Kolnd Hub`
/// (case-insensitive, ignorando espaços nas pontas).
pub fn is_hub_display_name(display_name: &str) -> bool {
    display_name.trim().to_lowercase() == "kolnd hub"
}

fn dequote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].trim().to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Extrai o `{GUID}` de um `UninstallString` de MSI (`msiexec ...`).
pub fn extract_product_code(uninstall_string: &str) -> Option<String> {
    if !uninstall_string.to_ascii_lowercase().contains("msiexec") {
        return None;
    }
    let bytes = uninstall_string.as_bytes();
    for index in 0..bytes.len() {
        if bytes[index] != b'{' {
            continue;
        }
        if index + 37 >= bytes.len() {
            break;
        }
        if bytes[index + 37] != b'}' {
            continue;
        }
        let body = &bytes[index + 1..index + 37];
        if body
            .iter()
            .all(|byte| byte.is_ascii_hexdigit() || *byte == b'-')
        {
            let text = std::str::from_utf8(body).ok()?.to_ascii_uppercase();
            return Some(format!("{{{text}}}"));
        }
    }
    None
}

/// `true` quando `code` tem o formato `{36 hex/hífen}`.
pub fn valid_product_code(code: &str) -> bool {
    let trimmed = code.trim();
    if trimmed.len() != 38 || !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return false;
    }
    trimmed[1..37]
        .bytes()
        .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    let raw = value.get(key)?.as_str()?.trim();
    if raw.is_empty() {
        None
    } else {
        Some(raw.to_owned())
    }
}

fn parse_entry(item: &Value) -> Option<UninstallEntry> {
    if !item.is_object() {
        return None;
    }
    let display_name = string_field(item, "DisplayName")?;
    if !is_hub_display_name(&display_name) {
        return None;
    }
    let raw_uninstall = string_field(item, "UninstallString")?;
    let uninstall_string = dequote(&raw_uninstall);
    if uninstall_string.is_empty() {
        return None;
    }
    let scope = match string_field(item, "scope").as_deref() {
        Some("machine") => "machine",
        Some("user") => "user",
        Some("both") => "both",
        _ => "unknown",
    };
    Some(UninstallEntry {
        product_code: extract_product_code(&uninstall_string),
        uninstall_string,
        display_name,
        display_version: string_field(item, "DisplayVersion"),
        install_location: string_field(item, "InstallLocation"),
        publisher: string_field(item, "Publisher"),
        scope: scope.to_owned(),
    })
}

/// Parse tolerante do JSON do registro (`ConvertTo-Json`): aceita array ou
/// objeto único, ignora itens inválidos e entradas de outros programas.
pub fn parse_uninstall_entries(json: &str) -> Vec<UninstallEntry> {
    let raw = json.trim_start_matches('\u{feff}').trim();
    if raw.is_empty() {
        return Vec::new();
    }
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        logger::warn(
            "uninstall-detection",
            "JSON do registro inválido — ignorado",
        );
        return Vec::new();
    };
    let items: Vec<&Value> = match &parsed {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![&parsed],
        _ => Vec::new(),
    };
    items.iter().filter_map(|item| parse_entry(item)).collect()
}

fn same_product(left: &UninstallEntry, right: &UninstallEntry) -> bool {
    match (&left.product_code, &right.product_code) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => {
            left.display_name.trim().to_lowercase() == right.display_name.trim().to_lowercase()
                && left.display_version.as_deref().unwrap_or("")
                    == right.display_version.as_deref().unwrap_or("")
        }
    }
}

/// Funde as entradas machine/user, marcando `both` quando o mesmo produto
/// aparece nos dois escopos.
pub fn merge_scopes(machine: &[UninstallEntry], user: &[UninstallEntry]) -> Vec<UninstallEntry> {
    let mut merged: Vec<UninstallEntry> = Vec::new();
    for machine_entry in machine {
        let mut entry = machine_entry.clone();
        if user
            .iter()
            .any(|user_entry| same_product(machine_entry, user_entry))
        {
            entry.scope = "both".to_owned();
        }
        merged.push(entry);
    }
    for user_entry in user {
        if machine
            .iter()
            .any(|machine_entry| same_product(machine_entry, user_entry))
        {
            continue;
        }
        merged.push(user_entry.clone());
    }
    merged
}

/// Escolha da "melhor" entrada: a primeira com ProductCode; senão a primeira.
pub fn pick_best_uninstall_entry(entries: &[UninstallEntry]) -> Option<UninstallEntry> {
    if entries.is_empty() {
        return None;
    }
    if let Some(entry) = entries.iter().find(|entry| entry.product_code.is_some()) {
        return Some(entry.clone());
    }
    Some(entries[0].clone())
}

/// Remove aspas externas/iniciais do `UninstallString` e devolve o caminho do
/// executável.
pub fn resolve_executable_path(uninstall_string: &str) -> String {
    let trimmed = uninstall_string.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        return match rest.find('"') {
            Some(index) if index > 0 => rest[..index].to_owned(),
            _ => rest.to_owned(),
        };
    }
    trimmed.to_owned()
}

// ── Consulta ao registro ──────────────────────────────────────────────────

const UNINSTALL_QUERY_SCRIPT: &str = r#"$ErrorActionPreference = 'SilentlyContinue'
$hives = @(
  @{ path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine' },
  @{ path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine' },
  @{ path = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user' }
)
$out = New-Object System.Collections.ArrayList
foreach ($h in $hives) {
  $items = Get-ItemProperty -Path ($h.path + '\*') -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.UninstallString } | Select-Object DisplayName,DisplayVersion,Publisher,InstallLocation,UninstallString
  foreach ($it in $items) {
    [void]$out.Add([pscustomobject]@{
      scope = $h.scope
      DisplayName = [string]$it.DisplayName
      DisplayVersion = [string]$it.DisplayVersion
      Publisher = [string]$it.Publisher
      InstallLocation = [string]$it.InstallLocation
      UninstallString = [string]$it.UninstallString
    })
  }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
"#;

/// Coleta as entradas de desinstalação do Hub, fundindo HKLM (machine) e
/// HKCU (user). Nunca lança.
pub fn collect_uninstall_entries() -> Vec<UninstallEntry> {
    let output = run_powershell(UNINSTALL_QUERY_SCRIPT, UNINSTALL_QUERY_TIMEOUT_MS);
    if output.timed_out || output.spawn_error {
        logger::warn(
            "uninstall-detection",
            "consulta ao registro não concluiu; seguindo sem entradas",
        );
        return Vec::new();
    }
    let entries = parse_uninstall_entries(&output.stdout);
    let machine: Vec<UninstallEntry> = entries
        .iter()
        .filter(|entry| entry.scope == "machine")
        .cloned()
        .collect();
    let user: Vec<UninstallEntry> = entries
        .iter()
        .filter(|entry| entry.scope == "user" || entry.scope == "both")
        .cloned()
        .collect();
    merge_scopes(&machine, &user)
}

pub fn find_hub_uninstall_entry() -> Option<UninstallEntry> {
    let entries = collect_uninstall_entries();
    if entries.is_empty() {
        return None;
    }
    let user_entries: Vec<UninstallEntry> = entries
        .iter()
        .filter(|entry| entry.scope == "user" || entry.scope == "both")
        .cloned()
        .collect();
    if user_entries.is_empty() {
        pick_best_uninstall_entry(&entries)
    } else {
        pick_best_uninstall_entry(&user_entries)
    }
}

// ── Resolução do desinstalador do Hub ─────────────────────────────────────

/// Resolução pura do desinstalador do Hub com verificador de existência
/// injetável (testes não tocam o disco/registro reais).
pub fn resolve_hub_uninstaller_from(
    packaged: bool,
    exe_dir: Option<&Path>,
    entries: &[UninstallEntry],
    exists: &dyn Fn(&Path) -> bool,
) -> HubUninstallDetection {
    if !packaged {
        return HubUninstallDetection::unavailable();
    }
    if let Some(dir) = exe_dir {
        let default_path = dir.join(DEFAULT_HUB_UNINSTALLER_NAME);
        if exists(&default_path) {
            return HubUninstallDetection {
                available: true,
                uninstaller_path: Some(default_path.to_string_lossy().into_owned()),
                source: Some("default-path".to_owned()),
                entry: None,
                method: Some("exe".to_owned()),
            };
        }
    }
    let hub_entries: Vec<UninstallEntry> = entries
        .iter()
        .filter(|entry| is_hub_display_name(&entry.display_name))
        .cloned()
        .collect();
    if hub_entries.is_empty() {
        return HubUninstallDetection::unavailable();
    }
    let user_entries: Vec<UninstallEntry> = hub_entries
        .iter()
        .filter(|entry| entry.scope == "user" || entry.scope == "both")
        .cloned()
        .collect();
    let entry = pick_best_uninstall_entry(if user_entries.is_empty() {
        &hub_entries
    } else {
        &user_entries
    });
    let Some(entry) = entry else {
        return HubUninstallDetection::unavailable();
    };
    if !entry
        .uninstall_string
        .to_ascii_lowercase()
        .contains("msiexec")
    {
        let candidate = resolve_executable_path(&entry.uninstall_string);
        if !candidate.is_empty() && exists(Path::new(&candidate)) {
            return HubUninstallDetection {
                available: true,
                uninstaller_path: Some(candidate),
                source: Some("registry".to_owned()),
                entry: Some(entry),
                method: Some("exe".to_owned()),
            };
        }
    }
    if let Some(code) = entry.product_code.as_deref() {
        if valid_product_code(code) {
            return HubUninstallDetection {
                available: true,
                uninstaller_path: None,
                source: Some("registry".to_owned()),
                entry: Some(entry),
                method: Some("msi".to_owned()),
            };
        }
    }
    HubUninstallDetection {
        available: false,
        uninstaller_path: None,
        source: None,
        entry: Some(entry),
        method: None,
    }
}

/// Resolve o desinstalador do Hub no ambiente real (NSIS ao lado do executável
/// ou fallback pelo registro/MSI). Nunca lança.
pub fn find_hub_uninstaller(packaged: bool) -> HubUninstallDetection {
    if !packaged {
        return HubUninstallDetection::unavailable();
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let entries = collect_uninstall_entries();
    resolve_hub_uninstaller_from(packaged, exe_dir.as_deref(), &entries, &|path| {
        path.exists()
    })
}

#[cfg(test)]
#[path = "detection.test.rs"]
mod tests;
