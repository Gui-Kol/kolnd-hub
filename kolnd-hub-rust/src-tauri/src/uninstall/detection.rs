//! Detecção somente leitura da desinstalação (Kloud Games e Kolnd Hub).
//!
//! Replica `uninstallDetection.ts` do Electron: consulta tolerante das chaves
//! `Uninstall` do registro, estado do serviço `KLOUD_GAMESsvc`, localização do
//! `KLOUD_GAMES.exe` e resolução do desinstalador do Hub. Nenhuma função aqui
//! apaga arquivo, altera registro ou eleva processos; falha/acesso negado/JSON
//! inválido nunca vira pânico — só `None`/`missing`/lista vazia.

use crate::logger;
use crate::system::process::run_process_str;
use crate::system::run_powershell;
use crate::uninstall::wipe::get_kloud_games_config_dirs;
use crate::uninstall::{KLOUD_PROCESS_NAME, KLOUD_SERVICE_NAME, KLOUD_TEMP_DIR_NAME};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Nome do desinstalador NSIS gerado pelo empacotamento do Hub.
pub const DEFAULT_HUB_UNINSTALLER_NAME: &str = "Uninstall Kolnd Hub.exe";
const SERVICE_QUERY_TIMEOUT_MS: u64 = 5_000;
const UNINSTALL_QUERY_TIMEOUT_MS: u64 = 20_000;
const MAX_WALK_DEPTH: u8 = 3;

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

/// Estado do serviço `KLOUD_GAMESsvc`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceStatus {
    Running,
    Stopped,
    Missing,
}

/// Status agregado da instalação do Kloud Games.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KloudGamesStatus {
    Installed,
    Partial,
    Missing,
}

/// Detecção completa do Kloud Games (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KloudGamesDetection {
    pub status: KloudGamesStatus,
    pub exe_path: Option<String>,
    pub service: ServiceStatus,
    pub entry: Option<UninstallEntry>,
}

/// Motivo de uma detecção `partial` (mesmo contrato do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KloudGamesPartialKind {
    Registry,
    Exe,
    Service,
}

impl KloudGamesPartialKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Registry => "registry-orphan",
            Self::Exe => "exe-orphan",
            Self::Service => "service-orphan",
        }
    }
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

/// Categoria de código de saída do msiexec (ou do wrapper PowerShell).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MsiexecExitCodeKind {
    Success,
    Cancelled,
    AlreadyAbsent,
    NeedsReboot,
    OtherInstall,
    PolicyBlocked,
    Fatal,
    UacDenied,
    NewerVersion,
    Unknown,
}

/// Código do msiexec mapeado para tipo + mensagem amigável pt-BR.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MsiexecExitCodeResult {
    pub kind: MsiexecExitCodeKind,
    pub message: String,
}

/// Tipo de entrada de desinstalação reconhecida.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UninstallMatchKind {
    Kloud,
    Hub,
}

// ── Parsers e classificações puras ────────────────────────────────────────

fn contains_kloud_games(lower: &str) -> bool {
    let mut search_from = 0usize;
    while let Some(offset) = lower[search_from..].find("kloud") {
        let after_kloud = search_from + offset + "kloud".len();
        let rest = &lower[after_kloud..];
        let candidate = match rest.chars().next() {
            Some(ch) if ch == '_' || ch == '-' || ch.is_whitespace() => &rest[ch.len_utf8()..],
            _ => rest,
        };
        if candidate.starts_with("games") {
            return true;
        }
        search_from = after_kloud;
        if search_from >= lower.len() {
            break;
        }
    }
    false
}

/// Classifica o `DisplayName`: Kloud Games (`KLOUD[\s_-]?GAMES` em qualquer
/// posição) ou Hub exatamente `Kolnd Hub` (case-insensitive).
pub fn match_uninstall_kind(display_name: &str) -> Option<UninstallMatchKind> {
    let lower = display_name.to_lowercase();
    if lower.trim() == "kolnd hub" {
        return Some(UninstallMatchKind::Hub);
    }
    if contains_kloud_games(&lower) {
        return Some(UninstallMatchKind::Kloud);
    }
    None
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
    match_uninstall_kind(&display_name)?;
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

/// Escolha da "melhor" entrada: `InstallLocation` com KLOUD_GAMES > com
/// ProductCode > primeira.
pub fn pick_best_uninstall_entry(entries: &[UninstallEntry]) -> Option<UninstallEntry> {
    if entries.is_empty() {
        return None;
    }
    if let Some(entry) = entries.iter().find(|entry| {
        entry
            .install_location
            .as_deref()
            .is_some_and(|location| location.to_ascii_uppercase().contains("KLOUD_GAMES"))
    }) {
        return Some(entry.clone());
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

/// Tabela exaustiva dos códigos conhecidos do msiexec.
pub fn map_msiexec_exit_code(code: Option<i32>) -> MsiexecExitCodeResult {
    let (kind, message): (MsiexecExitCodeKind, String) = match code {
        Some(0) => (
            MsiexecExitCodeKind::Success,
            "O Kloud Games foi desinstalado com sucesso.".to_owned(),
        ),
        Some(3010) | Some(1641) => (
            MsiexecExitCodeKind::NeedsReboot,
            "Reinicie o PC para concluir a remoção.".to_owned(),
        ),
        Some(1602) => (MsiexecExitCodeKind::Cancelled, "Cancelado por você.".to_owned()),
        Some(1605) | Some(1612) => (
            MsiexecExitCodeKind::AlreadyAbsent,
            "O Kloud Games já não constava como instalado — nada foi removido.".to_owned(),
        ),
        Some(1618) | Some(1500) => (
            MsiexecExitCodeKind::OtherInstall,
            "Outra instalação do Windows está em andamento. Aguarde e tente de novo (ou reinicie o PC).".to_owned(),
        ),
        Some(1625) => (
            MsiexecExitCodeKind::PolicyBlocked,
            "Esta máquina bloqueia desinstalações por política de grupo. Fale com o administrador.".to_owned(),
        ),
        Some(1638) => (
            MsiexecExitCodeKind::NewerVersion,
            "Já existe uma versão mais nova do Kloud Games instalada; nada foi removido.".to_owned(),
        ),
        Some(1603) => (
            MsiexecExitCodeKind::Fatal,
            "O Windows não conseguiu desinstalar (código 1603). Reinicie o PC e tente de novo; se persistir, use Configurações → Aplicativos.".to_owned(),
        ),
        Some(1604) => (
            MsiexecExitCodeKind::Fatal,
            "A desinstalação do Kloud Games falhou (código 1604). Reinicie o PC e tente de novo; se persistir, use Configurações → Aplicativos.".to_owned(),
        ),
        Some(1609) => (
            MsiexecExitCodeKind::Fatal,
            "A desinstalação do Kloud Games falhou (código 1609 — erro ao gravar o registro). Reinicie o PC e tente de novo; se persistir, use Configurações → Aplicativos.".to_owned(),
        ),
        Some(1619) => (
            MsiexecExitCodeKind::Fatal,
            "A desinstalação do Kloud Games falhou (código 1619 — o pacote não pôde ser aberto). Use Configurações → Aplicativos para desinstalar.".to_owned(),
        ),
        Some(1223) => (
            MsiexecExitCodeKind::UacDenied,
            "Você recusou a permissão (UAC). Nada foi removido.".to_owned(),
        ),
        Some(other) => (
            MsiexecExitCodeKind::Unknown,
            format!(
                "A desinstalação terminou com um código inesperado ({other}). Veja a pasta de logs para detalhes."
            ),
        ),
        None => (
            MsiexecExitCodeKind::Unknown,
            "A desinstalação terminou sem um código de saída conhecido. Veja a pasta de logs para detalhes.".to_owned(),
        ),
    };
    MsiexecExitCodeResult { kind, message }
}

// ── Serviço KLOUD_GAMESsvc ────────────────────────────────────────────────

/// Parse do `sc query KLOUD_GAMESsvc`: 1060 → ausente; RUNNING → rodando;
/// saída vazia → ausente; qualquer outro texto → parado.
pub fn parse_sc_query_output(output: &str) -> ServiceStatus {
    let lower = output.to_lowercase();
    if lower.contains("1060") {
        return ServiceStatus::Missing;
    }
    if lower.contains("running") {
        return ServiceStatus::Running;
    }
    if output.trim().is_empty() {
        return ServiceStatus::Missing;
    }
    ServiceStatus::Stopped
}

/// Interpreta saída capturada de um `sc query` que falhou (código não-zero).
pub fn service_status_from_failure(output: &str) -> ServiceStatus {
    let lower = output.to_lowercase();
    if lower.contains("running") {
        return ServiceStatus::Running;
    }
    if lower.contains("stopped") {
        return ServiceStatus::Stopped;
    }
    ServiceStatus::Missing
}

pub fn get_kloud_games_service_status() -> ServiceStatus {
    let output = run_process_str(
        "sc",
        &["query", KLOUD_SERVICE_NAME],
        SERVICE_QUERY_TIMEOUT_MS,
    );
    if output.spawn_error || output.timed_out {
        return ServiceStatus::Missing;
    }
    if output.code == Some(0) {
        parse_sc_query_output(&output.stdout)
    } else {
        service_status_from_failure(&format!("{}\n{}", output.stdout, output.stderr))
    }
}

// ── Localização do executável do Kloud Games ──────────────────────────────

fn env_path(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name)?;
    if value.is_empty() {
        return None;
    }
    Some(PathBuf::from(value))
}

fn walk_for_exe(dir: &Path, depth: u8) -> Option<PathBuf> {
    if depth > MAX_WALK_DEPTH {
        return None;
    }
    let entries: Vec<fs::DirEntry> = fs::read_dir(dir).ok()?.filter_map(Result::ok).collect();
    for entry in &entries {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_file()
            && entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(KLOUD_PROCESS_NAME)
        {
            return Some(entry.path());
        }
    }
    for entry in &entries {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let lower = entry.file_name().to_string_lossy().to_lowercase();
        if lower == "node_modules" || lower == "_internal" {
            continue;
        }
        if let Some(found) = walk_for_exe(&entry.path(), depth + 1) {
            return Some(found);
        }
    }
    None
}

/// Busca limitada por `KLOUD_GAMES.exe`: caminho salvo, candidatos diretos e
/// raízes de varredura (profundidade ≤ 3).
pub fn find_kloud_games_exe_in(
    saved: Option<&Path>,
    candidates: &[PathBuf],
    scan_roots: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(saved) = saved {
        if saved.is_file() {
            return Some(saved.to_path_buf());
        }
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate.clone());
        }
    }
    for root in scan_roots {
        if let Some(found) = walk_for_exe(root, 0) {
            return Some(found);
        }
    }
    None
}

fn saved_kloud_exe_path_in(appdata: &Path) -> Option<PathBuf> {
    let path = appdata.join("kolnd-hub").join("kloud-games.paths.json");
    let raw = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let exe = value.get("exePath")?.as_str()?.trim();
    if exe.is_empty() {
        None
    } else {
        Some(PathBuf::from(exe))
    }
}

fn saved_kloud_exe_path() -> Option<PathBuf> {
    crate::uninstall::default_appdata_dir().and_then(|appdata| saved_kloud_exe_path_in(&appdata))
}

/// Localiza o `KLOUD_GAMES.exe` no ambiente real.
pub fn find_kloud_games_exe() -> Option<String> {
    let program_files = env_path("ProgramFiles");
    let program_files_x86 = env_path("ProgramFiles(x86)");
    let program_w6432 = env_path("ProgramW6432");
    let mut candidates = Vec::new();
    let mut scan_roots = Vec::new();
    if let Some(root) = &program_files {
        candidates.push(
            root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME)
                .join(KLOUD_PROCESS_NAME),
        );
        scan_roots.push(root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME));
        scan_roots.push(
            root.join("WOW6432Node")
                .join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME),
        );
    }
    if let Some(root) = &program_w6432 {
        candidates.push(
            root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME)
                .join(KLOUD_PROCESS_NAME),
        );
        scan_roots.push(root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME));
    }
    if let Some(root) = &program_files_x86 {
        candidates.push(
            root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME)
                .join(KLOUD_PROCESS_NAME),
        );
        scan_roots.push(root.join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME));
    }
    let saved = saved_kloud_exe_path();
    find_kloud_games_exe_in(saved.as_deref(), &candidates, &scan_roots)
        .map(|path| path.to_string_lossy().into_owned())
}

/// Zera `exePath`/`installedAt` do estado salvo do Kloud Games (best-effort),
/// sem criar o arquivo se ele não existir.
pub fn reset_kloud_games_state_in(appdata: &Path) -> bool {
    let path = appdata.join("kolnd-hub").join("kloud-games.paths.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return true;
    };
    let mut value: Value =
        serde_json::from_str(&raw).unwrap_or_else(|_| Value::Object(Default::default()));
    let Some(map) = value.as_object_mut() else {
        return false;
    };
    map.insert("exePath".to_owned(), Value::Null);
    map.insert("installedAt".to_owned(), Value::Null);
    map.insert(
        "updatedAt".to_owned(),
        Value::String(crate::system::now_iso()),
    );
    match serde_json::to_string_pretty(&value) {
        Ok(text) => fs::write(&path, format!("{text}\n")).is_ok(),
        Err(_) => false,
    }
}

pub fn reset_kloud_games_state() {
    if let Some(appdata) = crate::uninstall::default_appdata_dir() {
        let _ = reset_kloud_games_state_in(&appdata);
    }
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

/// Coleta as entradas de desinstalação reconhecidas (Kloud Games e Hub),
/// fundindo HKLM (machine) e HKCU (user). Nunca lança.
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
        .into_iter()
        .filter(|entry| match_uninstall_kind(&entry.display_name).is_some())
        .collect()
}

pub fn find_kloud_games_uninstall_entry() -> Option<UninstallEntry> {
    let entries: Vec<UninstallEntry> = collect_uninstall_entries()
        .into_iter()
        .filter(|entry| {
            match_uninstall_kind(&entry.display_name) == Some(UninstallMatchKind::Kloud)
        })
        .collect();
    pick_best_uninstall_entry(&entries)
}

pub fn find_hub_uninstall_entry() -> Option<UninstallEntry> {
    let entries: Vec<UninstallEntry> = collect_uninstall_entries()
        .into_iter()
        .filter(|entry| match_uninstall_kind(&entry.display_name) == Some(UninstallMatchKind::Hub))
        .collect();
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

// ── Detecção agregada e status do Hub ─────────────────────────────────────

/// Combina exe, entrada de registro e serviço em um único status.
pub fn combine_kloud_games_detection(
    exe_path: Option<String>,
    entry: Option<UninstallEntry>,
    service: ServiceStatus,
) -> KloudGamesDetection {
    let has_exe = exe_path.is_some();
    let has_entry = entry.is_some();
    let service_present = service != ServiceStatus::Missing;
    let status = if !has_exe && !has_entry && !service_present {
        KloudGamesStatus::Missing
    } else if has_exe && has_entry {
        KloudGamesStatus::Installed
    } else {
        KloudGamesStatus::Partial
    };
    KloudGamesDetection {
        status,
        exe_path,
        service,
        entry,
    }
}

/// Classifica o motivo de uma detecção `partial`.
pub fn classify_kloud_games_partial(
    detection: &KloudGamesDetection,
) -> Option<KloudGamesPartialKind> {
    if detection.status != KloudGamesStatus::Partial {
        return None;
    }
    if detection.exe_path.is_some() {
        return Some(KloudGamesPartialKind::Exe);
    }
    if detection.entry.is_some() {
        return Some(KloudGamesPartialKind::Registry);
    }
    if detection.service != ServiceStatus::Missing {
        return Some(KloudGamesPartialKind::Service);
    }
    None
}

/// Detecção completa do Kloud Games no ambiente real (somente leitura).
pub fn detect_kloud_games() -> KloudGamesDetection {
    let exe_path = find_kloud_games_exe();
    let entry = find_kloud_games_uninstall_entry();
    let service = get_kloud_games_service_status();
    combine_kloud_games_detection(exe_path, entry, service)
}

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
        .filter(|entry| match_uninstall_kind(&entry.display_name) == Some(UninstallMatchKind::Hub))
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

/// Pastas de configuração do Kloud Games no ambiente real (usado pelo laudo).
pub fn kloud_games_config_dirs() -> Vec<PathBuf> {
    get_kloud_games_config_dirs()
}

/// `true` quando `%TEMP%\KLOUD_GAMES` não existe mais.
pub fn check_temp_cleaned_in(temp: Option<&Path>) -> bool {
    match temp {
        Some(dir) => !dir.join(KLOUD_TEMP_DIR_NAME).exists(),
        None => true,
    }
}

/// `true` quando os atalhos do Kloud Games no Menu Iniciar sumiram.
pub fn check_shortcuts_gone_in(appdata: Option<&Path>) -> bool {
    let Some(appdata) = appdata else {
        return true;
    };
    let programs = appdata
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs");
    if programs
        .join("LizardByte")
        .join(crate::uninstall::wipe::KLOUD_GAMES_DATA_BASENAME)
        .exists()
    {
        return false;
    }
    let Ok(entries) = fs::read_dir(&programs) else {
        return true;
    };
    for entry in entries.filter_map(Result::ok) {
        let lower = entry.file_name().to_string_lossy().to_lowercase();
        if lower.starts_with("kloud_games") && lower.ends_with(".lnk") {
            return false;
        }
    }
    true
}

/// `true` quando todas as pastas de configuração do Kloud Games sumiram.
pub fn check_config_gone_in(dirs: &[PathBuf]) -> bool {
    dirs.iter().all(|dir| !dir.exists())
}

#[cfg(test)]
#[path = "detection.test.rs"]
mod tests;
