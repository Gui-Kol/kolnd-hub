//! Vídeo e energia: monitores/modos/escala (via `system::display`, Win32
//! direto) e planos de energia (`powercfg`). A leitura alimenta a aba "Vídeo e
//! energia"; as alterações (resolução, taxa, escala e plano ativo) são
//! validadas contra a enumeração real antes de qualquer chamada ao Windows.

#![allow(dead_code)]

use crate::logger;
use crate::system::display::{self, DisplayDescriptor};
use crate::system::process::run_process_str;
use crate::system::{ps_quote, run_powershell};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const VIDEO_QUERY_TIMEOUT_MS: u64 = 15_000;
pub const POWERCFG_TIMEOUT_MS: u64 = 8_000;

pub use crate::system::display::SCALE_STEPS;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerScheme {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub displays: Vec<DisplayDescriptor>,
    pub scale_percent: Option<u32>,
    pub power_plan: Option<PowerScheme>,
    pub power_plans: Vec<PowerScheme>,
}

/// Converte `AppliedDPI` em percentual de escala conhecido (`100`, `125`, ...).
pub fn scale_percent_from_dpi(dpi: u32) -> Option<u32> {
    if dpi == 0 || dpi > 4800 {
        return None;
    }
    let raw = (dpi as f64 * 100.0 / 96.0).round() as u32;
    SCALE_STEPS
        .iter()
        .copied()
        .min_by_key(|step| step.abs_diff(raw))
        .filter(|step| step.abs_diff(raw) <= 15)
}

fn value_to_u32(value: &Value) -> Option<u32> {
    value
        .as_u64()
        .and_then(|number| u32::try_from(number).ok())
        .or_else(|| {
            value
                .as_str()
                .and_then(|text| text.trim().parse::<u32>().ok())
        })
}

fn parse_display_list(raw: &Value) -> Vec<DisplayDescriptor> {
    let rows: Vec<&Value> = match raw.get("displays") {
        Some(Value::Array(items)) => items.iter().collect(),
        Some(Value::Object(_)) => raw.get("displays").into_iter().collect(),
        _ => Vec::new(),
    };
    let mut displays = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let Some(map) = row.as_object() else {
            continue;
        };
        let name = map
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty() && name.len() <= 200)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Adaptador {}", index + 1));
        let width = map.get("width").and_then(value_to_u32).filter(|v| *v > 0);
        let height = map.get("height").and_then(value_to_u32).filter(|v| *v > 0);
        let refresh = map.get("refresh").and_then(value_to_u32).filter(|v| *v > 0);
        displays.push(DisplayDescriptor {
            id: format!("display-{}", index + 1),
            name,
            primary: index == 0,
            width,
            height,
            refresh_hz: refresh,
            resolutions: Vec::new(),
            scale: None,
        });
    }
    displays
}

/// Normaliza o JSON do PowerShell em `VideoInfo` (sem plano de energia).
pub fn build_video_info(raw: &Value) -> VideoInfo {
    let displays = parse_display_list(raw);
    let scale_percent = raw
        .get("appliedDpi")
        .and_then(value_to_u32)
        .and_then(scale_percent_from_dpi);
    VideoInfo {
        displays,
        scale_percent,
        power_plan: None,
        power_plans: Vec::new(),
    }
}

fn extract_guid(line: &str) -> Option<String> {
    // Aceita `Power Scheme GUID:` (en-US) e `GUID do Esquema de Energia:`
    // (pt-BR) — o GUID em si é sempre o mesmo formato 8-4-4-4-12.
    let chars: Vec<char> = line.chars().collect();
    if chars.len() < 36 {
        return None;
    }
    for start in 0..=chars.len() - 36 {
        let candidate = &chars[start..start + 36];
        let valid = candidate.iter().enumerate().all(|(index, ch)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *ch == '-'
            } else {
                ch.is_ascii_hexdigit()
            }
        });
        if valid {
            return Some(candidate.iter().collect());
        }
    }
    None
}

fn extract_scheme_name(line: &str) -> Option<String> {
    let start = line.find('(')?;
    let end = line.rfind(')')?;
    if end <= start + 1 {
        return None;
    }
    let name = line[start + 1..end].trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_owned())
    }
}

/// Interpreta uma linha de `powercfg` com `Power Scheme GUID:`.
pub fn parse_power_scheme_line(line: &str) -> Option<PowerScheme> {
    let id = extract_guid(line)?;
    let name = extract_scheme_name(line).unwrap_or_else(|| "Plano de energia".to_owned());
    Some(PowerScheme { id, name })
}

/// Lista os planos de `powercfg /list` (linhas comuns, ignora cabeçalho/lixo).
pub fn parse_power_schemes(text: &str) -> Vec<PowerScheme> {
    let mut schemes: Vec<PowerScheme> = Vec::new();
    for line in text.lines() {
        if let Some(scheme) = parse_power_scheme_line(line) {
            if !schemes.iter().any(|existing| existing.id == scheme.id) {
                schemes.push(scheme);
            }
        }
    }
    schemes
}

/// Interpreta o plano ativo de `powercfg /getactivescheme`.
pub fn parse_active_scheme(text: &str) -> Option<PowerScheme> {
    text.lines().find_map(parse_power_scheme_line)
}

/// GUID canônico `8-4-4-4-12` em hexadecimal.
pub fn is_valid_power_guid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 8 | 13 | 18 | 23) {
            if *byte != b'-' {
                return false;
            }
        } else if !byte.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// Valida a forma do id de plano vindo do renderer (não confirma existência).
pub fn validate_power_plan_payload(
    payload: &Value,
) -> Result<String, crate::ipc::validation::ValidationError> {
    let map = crate::ipc::validation::validate_strict_object(payload, "payload", &["id"], &["id"])?;
    let raw = map
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| crate::ipc::validation::ValidationError::invalid_type("id"))?;
    if raw.is_empty() {
        return Err(crate::ipc::validation::ValidationError::empty("id"));
    }
    if !is_valid_power_guid(raw) {
        return Err(crate::ipc::validation::ValidationError::invalid_format(
            "id",
        ));
    }
    Ok(raw.to_owned())
}

fn video_script() -> String {
    format!(
        r#"$ErrorActionPreference = 'SilentlyContinue'
$displays = Get-CimInstance Win32_VideoController | ForEach-Object {{
  [pscustomobject]@{{ name = $_.Name; width = $_.CurrentHorizontalResolution; height = $_.CurrentVerticalResolution; refresh = $_.CurrentRefreshRate }}
}}
$dpi = $null
try {{
  $dpi = (Get-ItemProperty -LiteralPath '{}' -Name 'AppliedDPI').AppliedDPI
}} catch {{ }}
[pscustomobject]@{{ displays = @($displays); appliedDpi = $dpi }} | ConvertTo-Json -Depth 4 -Compress
"#,
        ps_quote("HKCU:\\Control Panel\\Desktop\\WindowMetrics")
    )
}

fn query_legacy_video_info() -> VideoInfo {
    let mut info = VideoInfo {
        displays: Vec::new(),
        scale_percent: None,
        power_plan: None,
        power_plans: Vec::new(),
    };
    let output = run_powershell(&video_script(), VIDEO_QUERY_TIMEOUT_MS);
    if !output.timed_out && !output.spawn_error {
        if let Ok(parsed) = serde_json::from_str::<Value>(output.stdout.trim()) {
            info = build_video_info(&parsed);
        }
    }
    info
}

/// Lê vídeo/energia (monitores + modos + escala e planos de energia).
pub fn query_video_info() -> VideoInfo {
    let display_list = display::query_displays();
    let mut info = if display_list.is_empty() {
        query_legacy_video_info()
    } else {
        let scale_percent = display_list
            .iter()
            .find(|item| item.primary)
            .and_then(|item| item.scale.as_ref())
            .map(|scale| scale.current);
        VideoInfo {
            displays: display_list,
            scale_percent,
            power_plan: None,
            power_plans: Vec::new(),
        }
    };

    let listed = run_process_str("powercfg", &["/list"], POWERCFG_TIMEOUT_MS);
    if !listed.timed_out && !listed.spawn_error {
        info.power_plans = parse_power_schemes(&listed.stdout);
    }
    let active = run_process_str("powercfg", &["/getactivescheme"], POWERCFG_TIMEOUT_MS);
    if !active.timed_out && !active.spawn_error {
        info.power_plan = parse_active_scheme(&active.stdout);
    }
    logger::info(
        "system",
        &format!(
            "video: {} monitor(es), plano de energia {}",
            info.displays.len(),
            if info.power_plan.is_some() {
                "lido"
            } else {
                "indisponível"
            }
        ),
    );
    info
}

/// Altera o plano de energia ativo validando o GUID contra o `powercfg /list`.
pub fn set_active_power_scheme(id: &str) -> Result<PowerScheme, String> {
    if !is_valid_power_guid(id) {
        return Err("Plano de energia inválido.".to_owned());
    }
    let listed = run_process_str("powercfg", &["/list"], POWERCFG_TIMEOUT_MS);
    if listed.spawn_error {
        return Err("Não foi possível consultar os planos de energia do Windows.".to_owned());
    }
    if listed.timed_out {
        return Err(
            "A consulta aos planos de energia demorou mais que o esperado. Tente novamente."
                .to_owned(),
        );
    }
    let schemes = parse_power_schemes(&listed.stdout);
    let scheme = schemes
        .into_iter()
        .find(|scheme| scheme.id.eq_ignore_ascii_case(id))
        .ok_or_else(|| "Plano de energia não encontrado neste PC.".to_owned())?;
    let applied = run_process_str("powercfg", &["/setactive", &scheme.id], POWERCFG_TIMEOUT_MS);
    if applied.spawn_error {
        return Err(
            "Não foi possível alterar o plano de energia agora. Tente novamente.".to_owned(),
        );
    }
    if applied.timed_out {
        return Err("A alteração do plano de energia demorou mais que o esperado.".to_owned());
    }
    if !applied.success() {
        return Err(
            "O Windows não permitiu alterar o plano de energia. Tente novamente.".to_owned(),
        );
    }
    logger::info("system", "powercfg: plano de energia ativo alterado");
    Ok(scheme)
}

// Testes co-localizados (parsers puros de DPI, CIM e powercfg).
#[cfg(test)]
#[path = "video.test.rs"]
mod tests;
