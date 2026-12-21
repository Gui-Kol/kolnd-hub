//! Inicialização do Windows (Programas de inicialização): leitura de
//! `HKCU/HKLM\...\Run`, `Run32`, pastas de Inicialização e status em
//! `StartupApproved`, além de ativar/desativar (somente itens do usuário) e da
//! importância informativa (`critico`/`recomendado`/`opcional`/`inutil`),
//! classificada por heurística. Valores legados em `startupImportance` no store
//! ainda são respeitados na leitura; não há mais comando de escrita.
//!
//! Sem telemetria e sem log de nomes/comandos: o retorno fica só na tela local.

#![allow(dead_code)]

use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::logger;
use crate::store_schema::ImportanceLevel;
use crate::system::{base64_decode, ps_quote, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

#[cfg(test)]
use crate::store::{ConfigKey, ConfigStore};
#[cfg(test)]
use serde_json::Map;

pub const STARTUP_ID_MAX_LENGTH: usize = 260;
pub const STARTUP_NAME_MAX_LENGTH: usize = 200;
pub const STARTUP_COMMAND_MAX_LENGTH: usize = 2048;
pub const STARTUP_LIST_TIMEOUT_MS: u64 = 20_000;
pub const STARTUP_TOGGLE_TIMEOUT_MS: u64 = 15_000;

pub const STARTUP_APPROVED_BYTES: usize = 12;

pub const STARTUP_ORIGINS: [&str; 3] = ["run", "run32", "startup-folder"];
pub const STARTUP_SCOPES: [&str; 2] = ["usuario", "sistema"];

/// Item de inicialização exposto à tela Meu PC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    pub id: String,
    pub name: String,
    pub command: String,
    /// `registro` ou `pasta-inicializacao`.
    pub location: String,
    /// `usuario` ou `sistema`.
    pub scope: String,
    /// `enabled` ou `disabled`.
    pub status: String,
    /// `run`, `run32` ou `startup-folder`.
    pub origin: String,
    pub arch: Option<String>,
    pub editable: bool,
    pub importance: ImportanceLevel,
    /// `auto` (heurística) ou `manual` (escolhido pelo usuário no store).
    pub importance_source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approved_name: Option<String>,
}

/// Payload validado de `system_startup_toggle`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupToggle {
    pub id: String,
    pub enabled: bool,
}

/// Partes validadas de um id de inicialização (`origem:escopo:nome`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupId {
    pub origin: String,
    pub scope: String,
    pub name: String,
}

/// Converte o nível de importância para o texto do store/UI.
pub fn importance_label(level: ImportanceLevel) -> &'static str {
    match level {
        ImportanceLevel::Critico => "critico",
        ImportanceLevel::Recomendado => "recomendado",
        ImportanceLevel::Opcional => "opcional",
        ImportanceLevel::Inutil => "inutil",
    }
}

fn has_control_chars(value: &str) -> bool {
    value.chars().any(|ch| ch.is_control())
}

/// Valida e separa um id `origem:escopo:nome` (nome pode conter `:`).
pub fn parse_startup_id(id: &str) -> Option<StartupId> {
    if id.is_empty() || id.len() > STARTUP_ID_MAX_LENGTH || has_control_chars(id) {
        return None;
    }
    let mut parts = id.splitn(3, ':');
    let origin = parts.next()?;
    let scope = parts.next()?;
    let name = parts.next()?;
    if !STARTUP_ORIGINS.contains(&origin) || !STARTUP_SCOPES.contains(&scope) {
        return None;
    }
    if name.trim().is_empty() || name.len() > STARTUP_NAME_MAX_LENGTH {
        return None;
    }
    Some(StartupId {
        origin: origin.to_owned(),
        scope: scope.to_owned(),
        name: name.to_owned(),
    })
}

/// Decodifica o valor `StartupApproved` (base64 de bytes): 0x02/0x06 (par) =
/// habilitado, 0x03/0x07 (ímpar) = desabilitado. Ausente/inválido = habilitado.
pub fn parse_approved_status(base64: Option<&str>) -> &'static str {
    let Some(raw) = base64 else {
        return "enabled";
    };
    let Some(bytes) = base64_decode(raw) else {
        return "enabled";
    };
    let Some(first) = bytes.first() else {
        return "enabled";
    };
    if first % 2 == 0 {
        "enabled"
    } else {
        "disabled"
    }
}

/// Bytes gravados em `StartupApproved` (12 bytes; 0x02 liga, 0x03 desliga).
pub fn build_approved_bytes(enabled: bool) -> [u8; STARTUP_APPROVED_BYTES] {
    let mut bytes = [0u8; STARTUP_APPROVED_BYTES];
    bytes[0] = if enabled { 0x02 } else { 0x03 };
    bytes
}

/// Classificação heurística de importância (valores legados do store ainda
/// sobrepõem na leitura).
pub fn classify_importance(name: &str, _command: &str) -> ImportanceLevel {
    let lower = name.to_ascii_lowercase();
    let critical_keywords = [
        "defender",
        "antivirus",
        "security",
        "seguranca",
        "realtek",
        "audio",
        "nvidia",
        "amd",
        "intel",
        "synaptics",
        "touchpad",
        "bluetooth",
        "input",
    ];
    if critical_keywords
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return ImportanceLevel::Critico;
    }
    let useless_keywords = [
        "update",
        "updater",
        "atualiz",
        "telemetry",
        "crash",
        "report",
        "helper",
        "adobearm",
    ];
    if useless_keywords
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return ImportanceLevel::Inutil;
    }
    let optional_keywords = [
        "launcher", "tray", "steam", "discord", "spotify", "onedrive", "teams", "skype", "zoom",
        "adobe", "creative", "game", "cloud", "sync", "dropbox",
    ];
    if optional_keywords
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        return ImportanceLevel::Opcional;
    }
    ImportanceLevel::Recomendado
}

fn as_trimmed(value: &Value, max_len: usize) -> Option<String> {
    let raw = value.as_str()?.trim();
    if raw.is_empty() || raw.chars().any(|ch| ch.is_control()) || raw.len() > max_len {
        return None;
    }
    Some(raw.to_owned())
}

fn approved_key(origin: &str, scope: &str, name: &str) -> String {
    format!("{origin}:{scope}:{name}")
}

/// Monta a lista normalizada a partir do JSON do PowerShell e das
/// sobreposições do store. Puro e tolerante a lixo.
pub fn build_startup_items(
    raw: &Value,
    overrides: &BTreeMap<String, ImportanceLevel>,
) -> Vec<StartupItem> {
    let mut approved: BTreeMap<String, String> = BTreeMap::new();
    let approved_items: Vec<&Value> = match raw.get("approved") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("approved").into_iter().collect(),
        _ => Vec::new(),
    };
    for entry in approved_items {
        let Some(map) = entry.as_object() else {
            continue;
        };
        let origin = map.get("origin").and_then(Value::as_str).unwrap_or("");
        let scope = map.get("scope").and_then(Value::as_str).unwrap_or("");
        let name = map.get("name").and_then(Value::as_str).unwrap_or("");
        let value = map.get("value").and_then(Value::as_str).unwrap_or("");
        if !name.is_empty() && !value.is_empty() {
            approved.insert(approved_key(origin, scope, name), value.to_owned());
        }
    }

    let raw_items: Vec<&Value> = match raw.get("items") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("items").into_iter().collect(),
        _ => Vec::new(),
    };

    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for entry in raw_items {
        let Some(map) = entry.as_object() else {
            continue;
        };
        let Some(name) = map
            .get("name")
            .and_then(|value| as_trimmed(value, STARTUP_NAME_MAX_LENGTH))
        else {
            continue;
        };
        if name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        let command = map
            .get("command")
            .and_then(|value| as_trimmed(value, STARTUP_COMMAND_MAX_LENGTH))
            .unwrap_or_default();
        let origin = map.get("origin").and_then(Value::as_str).unwrap_or("run");
        if !STARTUP_ORIGINS.contains(&origin) {
            continue;
        }
        let scope = map
            .get("scope")
            .and_then(Value::as_str)
            .unwrap_or("usuario");
        if !STARTUP_SCOPES.contains(&scope) {
            continue;
        }
        let approved_name = map
            .get("approvedName")
            .and_then(|value| as_trimmed(value, STARTUP_NAME_MAX_LENGTH))
            .unwrap_or_else(|| name.clone());
        let id = format!("{origin}:{scope}:{name}");
        if id.len() > STARTUP_ID_MAX_LENGTH || !seen.insert(id.clone()) {
            continue;
        }

        let location = if origin == "startup-folder" {
            "pasta-inicializacao"
        } else {
            "registro"
        };
        let arch = match origin {
            "run" => Some("64".to_owned()),
            "run32" => Some("32".to_owned()),
            _ => None,
        };
        let editable = scope == "usuario";
        let status = if origin == "startup-folder" || origin == "run" || origin == "run32" {
            let key = approved_key(origin, scope, &approved_name);
            parse_approved_status(approved.get(&key).map(String::as_str))
        } else {
            "enabled"
        };
        let (importance, importance_source) = match overrides.get(&id) {
            Some(level) => (*level, "manual"),
            None => (classify_importance(&name, &command), "auto"),
        };
        let detail = if editable {
            None
        } else {
            Some("Itens do sistema exigem permissão de administrador.".to_owned())
        };

        items.push(StartupItem {
            id,
            name,
            command,
            location: location.to_owned(),
            scope: scope.to_owned(),
            status: status.to_owned(),
            origin: origin.to_owned(),
            arch,
            editable,
            importance,
            importance_source: importance_source.to_owned(),
            detail,
            approved_name: Some(approved_name),
        });
    }
    items.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    items
}

/// Script PowerShell que lista Run/Run32/pastas e os valores StartupApproved.
/// Retorna somente JSON; nunca grava nada.
pub fn build_list_script() -> &'static str {
    r#"$ErrorActionPreference = 'SilentlyContinue'
$items = New-Object System.Collections.ArrayList
function Add-Run([string]$key, [string]$origin, [string]$scope) {
  if (Test-Path -LiteralPath $key) {
    $props = Get-ItemProperty -LiteralPath $key
    foreach ($p in $props.PSObject.Properties) {
      if ($p.Name -like 'PS*') { continue }
      [void]$items.Add([pscustomobject]@{ name = $p.Name; command = [string]$p.Value; origin = $origin; scope = $scope; approvedName = $p.Name })
    }
  }
}
Add-Run 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'run' 'usuario'
Add-Run 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' 'run' 'sistema'
Add-Run 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run' 'run32' 'sistema'
$dirs = @(
  @{ path = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'); scope = 'usuario' },
  @{ path = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup'); scope = 'sistema' }
)
foreach ($dir in $dirs) {
  if ($dir.path -and (Test-Path -LiteralPath $dir.path)) {
    foreach ($f in (Get-ChildItem -LiteralPath $dir.path -File)) {
      if ($f.Name -ieq 'desktop.ini') { continue }
      [void]$items.Add([pscustomobject]@{ name = $f.Name; command = $f.FullName; origin = 'startup-folder'; scope = $dir.scope; approvedName = $f.Name })
    }
  }
}
$approved = New-Object System.Collections.ArrayList
function Add-Approved([string]$sub, [string]$origin, [string]$scope) {
  $path = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$sub"
  if (Test-Path -LiteralPath $path) {
    $props = Get-ItemProperty -LiteralPath $path
    foreach ($p in $props.PSObject.Properties) {
      if ($p.Name -like 'PS*') { continue }
      if ($p.Value -is [byte[]]) {
        [void]$approved.Add([pscustomobject]@{ origin = $origin; scope = $scope; name = $p.Name; value = [Convert]::ToBase64String($p.Value) })
      }
    }
  }
}
Add-Approved 'Run' 'run' 'usuario'
Add-Approved 'Run32' 'run32' 'usuario'
Add-Approved 'StartupFolder' 'startup-folder' 'usuario'
[pscustomobject]@{ items = $items; approved = $approved } | ConvertTo-Json -Depth 5 -Compress
"#
}

/// Lista os itens de inicialização do PC (somente leitura; PowerShell oculto).
pub fn list_startup_items(
    overrides: &BTreeMap<String, ImportanceLevel>,
) -> Result<Vec<StartupItem>, String> {
    let output = run_powershell(build_list_script(), STARTUP_LIST_TIMEOUT_MS);
    if output.timed_out || output.spawn_error {
        return Err("Não foi possível consultar os programas de inicialização agora.".to_owned());
    }
    let raw = output.stdout.trim();
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|_| "Resposta inválida ao listar a inicialização.".to_owned())?;
    let items = build_startup_items(&parsed, overrides);
    logger::info("system", &format!("startup: {} itens lidos", items.len()));
    Ok(items)
}

/// Valida o payload de `system_startup_toggle`.
pub fn validate_startup_toggle(payload: &Value) -> Result<StartupToggle, ValidationError> {
    let map = validate_strict_object(payload, "payload", &["id", "enabled"], &["id", "enabled"])?;
    let raw_id = map.get("id").cloned().unwrap_or(Value::Null);
    let id = raw_id
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .filter(|value| value.len() <= STARTUP_ID_MAX_LENGTH)
        .ok_or_else(|| ValidationError::invalid_format("id"))?
        .to_owned();
    let enabled = validate_bool(map.get("enabled").unwrap_or(&Value::Null), "enabled")?;
    let parsed = parse_startup_id(&id).ok_or_else(|| ValidationError::not_allowed("id"))?;
    if parsed.scope != "usuario" {
        return Err(ValidationError::not_allowed("id"));
    }
    Ok(StartupToggle { id, enabled })
}

/// Script que grava o valor `StartupApproved` do item do usuário.
pub fn build_toggle_script(parsed: &StartupId, enabled: bool) -> Option<String> {
    if parsed.scope != "usuario" {
        return None;
    }
    let sub = match parsed.origin.as_str() {
        "run" => "Run",
        "run32" => "Run32",
        "startup-folder" => "StartupFolder",
        _ => return None,
    };
    let bytes = build_approved_bytes(enabled);
    let byte_list = bytes
        .iter()
        .map(|byte| byte.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let key = format!(
        "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\{sub}"
    );
    Some(format!(
        "$ErrorActionPreference = 'Stop'\n$key = '{key}'\nif (-not (Test-Path -LiteralPath $key)) {{ New-Item -Path $key -Force | Out-Null }}\nSet-ItemProperty -LiteralPath $key -Name '{name}' -Value ([byte[]]({byte_list})) -Type Binary\nif ($?) {{ 'ok' }}",
        name = ps_quote(&parsed.name)
    ))
}

/// Ativa/desativa um item de inicialização do usuário via `StartupApproved`.
pub fn set_startup_enabled(toggle: &StartupToggle) -> Result<(), String> {
    let parsed = parse_startup_id(&toggle.id)
        .ok_or_else(|| "Identificador de inicialização inválido.".to_owned())?;
    if parsed.scope != "usuario" {
        return Err("Itens do sistema exigem permissão de administrador.".to_owned());
    }
    let script = build_toggle_script(&parsed, toggle.enabled)
        .ok_or_else(|| "Identificador de inicialização inválido.".to_owned())?;
    let output = run_powershell(&script, STARTUP_TOGGLE_TIMEOUT_MS);
    if output.timed_out || output.spawn_error || output.code != Some(0) {
        return Err("Não foi possível alterar este item de inicialização.".to_owned());
    }
    logger::info(
        "system",
        &format!(
            "startup: item {} {}",
            if toggle.enabled {
                "ativado"
            } else {
                "desativado"
            },
            if parsed.origin == "startup-folder" {
                "(pasta)"
            } else {
                "(registro)"
            }
        ),
    );
    Ok(())
}

/// Mantido apenas para os testes co-localizados (`startup.test.rs`, fora do
/// escopo desta alteração): a UI e o IPC não expõem mais a escrita da
/// importância, portanto esta função não existe mais no build de produção.
#[cfg(test)]
pub fn set_startup_importance(
    store: &ConfigStore,
    id: &str,
    importance: ImportanceLevel,
) -> Result<(), String> {
    let parsed = parse_startup_id(id)
        .ok_or_else(|| "Identificador de inicialização inválido.".to_owned())?;
    if parsed.name.is_empty() {
        return Err("Identificador de inicialização inválido.".to_owned());
    }
    let mut map = store.snapshot().startup_importance;
    map.insert(id.to_owned(), importance);
    let mut object = Map::new();
    for (key, value) in &map {
        object.insert(
            key.clone(),
            Value::String(importance_label(*value).to_owned()),
        );
    }
    store
        .set_key(ConfigKey::StartupImportance, &Value::Object(object))
        .map_err(|_| "Não foi possível salvar a importância no store.".to_owned())?;
    Ok(())
}

// Testes co-localizados (parsers puros: ids, approved, normalização).
#[cfg(test)]
#[path = "startup.test.rs"]
mod tests;
