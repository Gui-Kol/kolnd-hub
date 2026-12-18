//! Checklist pré-jogo (Dashboard) — contrato, validação e lógica pura.
//!
//! Espelha `kolnd-hub/src/shared/pre-jogo.ts` e `kolnd-hub/src/main/pre-jogo.ts`
//! do Electron: todo probe é somente leitura (refresh dos monitores, plano de
//! energia, Game Mode, HAGS, driver de vídeo, espaço em disco do jogo e
//! reinício pendente) e ausência de leitura nunca vira `ok` por suposição —
//! vira `desconhecido` com motivo curto em pt-BR.
//!
//! Regras preservadas:
//! - cache curto de 30 s por `gameId` (LRU com teto de 24 chaves); `force`
//!   ignora o cache e refaz a leitura;
//! - `open-settings` só aceita a whitelist fixa de chaves → tela nativa do
//!   Windows (`ms-settings:`), nunca uma URI vinda do renderer;
//! - nenhum log carrega caminho de jogo, nome de usuário ou identificador
//!   pessoal; nada é enviado para fora da máquina.

#![allow(dead_code)]

use crate::ipc::validation::{validate_bool, validate_strict_object, ValidationError};
use crate::logger;
use crate::store_schema::StoredGame;
use crate::system::display::DisplayDescriptor;
use crate::system::saude::discos::{SaudeDiscosService, SaudeDiscosSnapshot};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

pub mod ipc;

// ── Constantes (mesmos valores do Electron) ───────────────────────────────

/// TTL do cache de snapshot (30 s).
pub const PREJOGO_CACHE_TTL_MS: i64 = 30_000;
/// Teto de chaves no cache LRU (por `gameId`, `""` sem jogo).
pub const PREJOGO_CACHE_MAX_ENTRIES: usize = 24;
/// Driver com mais de 12 meses de calendário vira `atencao`; 12 exatos é `ok`.
pub const PREJOGO_DRIVER_MAX_AGE_MONTHS: i64 = 12;
/// Abaixo de 10% livre no disco do jogo vira `atencao`.
pub const PREJOGO_DISK_FREE_MIN_PERCENT: f64 = 10.0;
/// Mesmo limite de id de `games`/`shared/pre-jogo.ts`.
pub const PREJOGO_GAME_ID_MAX_LENGTH: usize = 200;
/// Timeout dos utilitários `powercfg`/`reg` (4 s no Electron).
pub const PREJOGO_EXEC_TIMEOUT_MS: u64 = 4_000;
/// Timeout da consulta CIM do driver de vídeo (generoso: 1ª chamada do WMI).
pub const PREJOGO_DRIVER_QUERY_TIMEOUT_MS: u64 = 8_000;

/// GUIDs canônicos dos planos de energia (o texto do `powercfg` muda com o
/// idioma; só o GUID é estável).
pub const PREJOGO_POWER_SAVER_GUID: &str = "a1841308-3541-4fab-bc81-f71556f20b4a";
pub const PREJOGO_BALANCED_GUID: &str = "381b4222-f694-41f0-9685-ff5bb260df2e";
pub const PREJOGO_HIGH_PERFORMANCE_GUID: &str = "8e5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
pub const PREJOGO_ULTIMATE_GUID: &str = "e9a42b02-d5df-448d-aa00-03f14749eb61";

// Chaves de registro lidas em modo somente leitura (as mesmas do Electron).
pub const PREJOGO_GAME_MODE_KEY: &str = "HKCU\\Software\\Microsoft\\GameBar";
pub const PREJOGO_GAME_MODE_VALUE: &str = "AutoGameModeEnabled";
pub const PREJOGO_HAGS_KEY: &str = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers";
pub const PREJOGO_HAGS_VALUE: &str = "HwSchMode";
pub const PREJOGO_REBOOT_WINDOWS_UPDATE_KEY: &str =
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired";
pub const PREJOGO_REBOOT_SERVICING_KEY: &str =
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending";
pub const PREJOGO_REBOOT_PENDING_RENAMES_KEY: &str =
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager";
pub const PREJOGO_REBOOT_PENDING_RENAMES_VALUE: &str = "PendingFileRenameOperations";

const MONITOR_AJUDA: &str =
    "Abra Configurações > Sistema > Vídeo > Vídeo avançado e escolha a taxa máxima disponível para a resolução atual.";
const MSG_PARAM_INVALIDO: &str =
    "Parâmetro inválido: use apenas { force: boolean, gameId: string }.";

// ── Tipos do contrato ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PreJogoStatus {
    Ok,
    Atencao,
    Desconhecido,
}

/// Chave fixa da tela nativa do Windows (nunca uma URI vinda do renderer).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PreJogoSettingsKey {
    Display,
    Energia,
    GameMode,
    Graficos,
    WindowsUpdate,
    Armazenamento,
}

impl PreJogoSettingsKey {
    pub const ALL: [Self; 6] = [
        Self::Display,
        Self::Energia,
        Self::GameMode,
        Self::Graficos,
        Self::WindowsUpdate,
        Self::Armazenamento,
    ];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "display" => Some(Self::Display),
            "energia" => Some(Self::Energia),
            "game-mode" => Some(Self::GameMode),
            "graficos" => Some(Self::Graficos),
            "windows-update" => Some(Self::WindowsUpdate),
            "armazenamento" => Some(Self::Armazenamento),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Display => "display",
            Self::Energia => "energia",
            Self::GameMode => "game-mode",
            Self::Graficos => "graficos",
            Self::WindowsUpdate => "windows-update",
            Self::Armazenamento => "armazenamento",
        }
    }

    /// Mapa fixo chave → telas nativas (`ms-settings:`), na ordem de fallback.
    pub const fn settings_uris(self) -> &'static [&'static str] {
        match self {
            Self::Display => &["ms-settings:display-advanced"],
            Self::Energia => &["ms-settings:powersleep"],
            Self::GameMode => &["ms-settings:gaming-gamemode"],
            Self::Graficos => &[
                "ms-settings:display-advancedgraphics",
                "ms-settings:graphics",
            ],
            Self::WindowsUpdate => &["ms-settings:windowsupdate"],
            Self::Armazenamento => &["ms-settings:storagesense"],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreJogoItem {
    pub id: String,
    pub titulo: String,
    pub status: PreJogoStatus,
    pub motivo: String,
    pub como_corrigir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings: Option<PreJogoSettingsKey>,
}

/// Referência mínima do jogo selecionado — nunca carrega `exePath`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreJogoGameRef {
    pub id: String,
    pub name: String,
    /// Letra normalizada ("C:"), derivada do executável.
    pub drive: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreJogoSnapshot {
    /// `false` fora do Windows — a UI mostra o aviso e desabilita a verificação.
    pub supported: bool,
    /// ISO da leitura; `null` quando não houve leitura válida.
    pub at: Option<String>,
    pub items: Vec<PreJogoItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game: Option<PreJogoGameRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PreJogoCheckParams {
    /// `true` ignora o cache de 30 s ("Verificar de novo").
    pub force: bool,
    /// Jogo da Biblioteca usado só para avaliar o espaço em disco.
    pub game_id: Option<String>,
}

impl PreJogoCheckParams {
    /// Chave do cache: `gameId` ou `""` sem jogo.
    pub fn cache_key(&self) -> String {
        self.game_id.clone().unwrap_or_default()
    }
}

// ── Validação/normalização (pura) ─────────────────────────────────────────

/// Normaliza os parâmetros de `pre-jogo:check`. `None` (sem payload) vira o
/// padrão; `null`/tipo errado/chave extra/`gameId` vazio ou longo → `None`.
pub fn normalize_check_params(payload: Option<&Value>) -> Option<PreJogoCheckParams> {
    let Some(value) = payload else {
        return Some(PreJogoCheckParams::default());
    };
    if !value.is_object() {
        return None;
    }
    let map = validate_strict_object(value, "payload", &["force", "gameId"], &[]).ok()?;
    let force = match map.get("force") {
        None => false,
        Some(raw) => validate_bool(raw, "force").ok()?,
    };
    let game_id = match map.get("gameId") {
        None => None,
        Some(raw) => {
            let text = raw.as_str()?;
            let trimmed = text.trim();
            let chars = trimmed.chars().count();
            if chars == 0 || chars > PREJOGO_GAME_ID_MAX_LENGTH {
                return None;
            }
            Some(trimmed.to_owned())
        }
    };
    Some(PreJogoCheckParams { force, game_id })
}

// ── Parsers puros dos utilitários do Windows ──────────────────────────────

/// Extrai o primeiro GUID (`8-4-4-4-12`) da saída do `powercfg` (ignora o
/// texto localizado) e devolve em minúsculas.
pub fn parse_power_scheme_guid(stdout: &str) -> Option<String> {
    let bytes = stdout.as_bytes();
    if bytes.len() < 36 {
        return None;
    }
    for start in 0..=bytes.len() - 36 {
        let candidate = &bytes[start..start + 36];
        let valid = candidate.iter().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                *byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        });
        if valid {
            return Some(String::from_utf8_lossy(candidate).to_ascii_lowercase());
        }
    }
    None
}

fn starts_with_ci(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len()
        && text.is_char_boundary(prefix.len())
        && text[..prefix.len()].eq_ignore_ascii_case(prefix)
}

/// Lê um `REG_DWORD` da saída de `reg query`. Devolve `None` quando o valor
/// não aparece, o tipo é diferente ou o número está fora de 32 bits.
///
/// Espelha a regex `/^\s*{nome}\s+REG_DWORD(?:_LITTLE_ENDIAN)?\s+(0x...|\d+)\s*$/mi`.
pub fn parse_reg_dword(stdout: &str, value_name: &str) -> Option<u32> {
    if value_name.is_empty() {
        return None;
    }
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !starts_with_ci(trimmed, value_name) {
            continue;
        }
        let after_name = &trimmed[value_name.len()..];
        if !after_name.chars().next().is_some_and(char::is_whitespace) {
            continue;
        }
        let mut tokens = after_name.split_whitespace();
        let Some(kind) = tokens.next() else {
            continue;
        };
        if !kind.eq_ignore_ascii_case("REG_DWORD")
            && !kind.eq_ignore_ascii_case("REG_DWORD_LITTLE_ENDIAN")
        {
            continue;
        }
        let Some(raw) = tokens.next() else {
            continue;
        };
        if tokens.next().is_some() {
            continue;
        }
        let parsed = if let Some(hex) = raw.strip_prefix("0x").or_else(|| raw.strip_prefix("0X")) {
            if hex.is_empty() || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            u64::from_str_radix(hex, 16).ok()
        } else {
            if !raw.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            raw.parse::<u64>().ok()
        }?;
        if parsed > u64::from(u32::MAX) {
            return None;
        }
        return Some(parsed as u32);
    }
    None
}

/// `PendingFileRenameOperations` é `REG_MULTI_SZ`: a chave existe sempre, o que
/// importa é o valor existir com dados. O nome precisa casar inteiro
/// (`PendingFileRenameOperationsBackup` não responde pelo valor real).
pub fn reg_value_has_data(stdout: &str, value_name: &str) -> bool {
    if value_name.is_empty() {
        return false;
    }
    for line in stdout.lines() {
        let trimmed = line.trim_start();
        let Some(name_end) = trimmed.find(char::is_whitespace) else {
            continue;
        };
        let name = &trimmed[..name_end];
        let rest = trimmed[name_end..].trim_start();
        let Some(kind_end) = rest.find(char::is_whitespace) else {
            continue;
        };
        let kind = &rest[..kind_end];
        if !kind
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("REG_"))
        {
            continue;
        }
        if !name.eq_ignore_ascii_case(value_name) {
            continue;
        }
        let is_string_type = kind.eq_ignore_ascii_case("REG_MULTI_SZ")
            || kind.eq_ignore_ascii_case("REG_SZ")
            || kind.eq_ignore_ascii_case("REG_EXPAND_SZ");
        if !is_string_type {
            return false;
        }
        return !rest[kind_end..].trim().is_empty();
    }
    false
}

/// Deriva a letra do disco de um caminho absoluto do Windows. Rejeita UNC,
/// caminhos relativos, `C:foo` (relativo à unidade) e entradas vazias.
pub fn game_drive_from_exe_path(exe_path: &str) -> Option<String> {
    let text = exe_path.trim();
    if text.is_empty() || text.contains('\0') {
        return None;
    }
    let bytes = text.as_bytes();
    if bytes.len() < 3 {
        return None;
    }
    if !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return None;
    }
    if bytes[2] != b'\\' && bytes[2] != b'/' {
        return None;
    }
    Some(format!("{}:", (bytes[0] as char).to_ascii_uppercase()))
}

// ── Data (calendário UTC sem dependência externa) ─────────────────────────

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 {
        i64::from(month) - 3
    } else {
        i64::from(month) + 9
    };
    let doy = (153 * mp + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

fn parse_date_parts(text: &str) -> Option<(i64, u32, u32)> {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(index, byte)| matches!(index, 4 | 7) || byte.is_ascii_digit())
    {
        return None;
    }
    let year: i64 = text[0..4].parse().ok()?;
    let month: u32 = text[5..7].parse().ok()?;
    let day: u32 = text[8..10].parse().ok()?;
    // `Date.UTC` do JS mapeia anos 0..99 para 1900+ano e o roundtrip falha;
    // o mesmo vale aqui (ano 0000..0099 é tratado como inválido).
    if year < 100 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let (cy, cm, cd) = civil_from_days(days);
    if (cy, cm, cd) != (year, month, day) {
        return None;
    }
    Some((days, month, day))
}

/// Normaliza a data de driver vinda do CIM: `/Date(ms)/`, `YYYY-MM-DD...` ou
/// `AAAAMMDD...` → `YYYY-MM-DD` (mesmo critério de `normalizeDriverDate` do
/// Electron). Data inválida/ausente → `None`.
pub fn normalize_driver_date(value: Option<&str>) -> Option<String> {
    let text = value?.trim();
    if text.is_empty() {
        return None;
    }
    if let Some(inner) = text
        .strip_prefix("/Date(")
        .and_then(|rest| rest.strip_suffix(")/"))
    {
        let ms: i64 = inner.parse().ok()?;
        // Fora do intervalo válido de `Date` do JS (±8,64e15 ms) → null.
        if !(-8_640_000_000_000_000..=8_640_000_000_000_000).contains(&ms) {
            return None;
        }
        let days = ms.div_euclid(86_400_000);
        let (year, month, day) = civil_from_days(days);
        return Some(format!("{year:04}-{month:02}-{day:02}"));
    }
    let bytes = text.as_bytes();
    let (year, month, day): (i64, u32, u32) =
        if bytes.len() >= 10 && bytes[4] == b'-' && bytes[7] == b'-' {
            if !(0..10).all(|index| matches!(index, 4 | 7) || bytes[index].is_ascii_digit()) {
                return None;
            }
            (
                text[0..4].parse().ok()?,
                text[5..7].parse().ok()?,
                text[8..10].parse().ok()?,
            )
        } else if bytes.len() >= 8 && bytes[..8].iter().all(u8::is_ascii_digit) {
            (
                text[0..4].parse().ok()?,
                text[4..6].parse().ok()?,
                text[6..8].parse().ok()?,
            )
        } else {
            return None;
        };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

// ── Avaliações puras (espelham `shared/pre-jogo.ts`) ──────────────────────

fn item_base(
    id: &str,
    titulo: &str,
    como_corrigir: &str,
    settings: PreJogoSettingsKey,
) -> PreJogoItem {
    PreJogoItem {
        id: id.to_owned(),
        titulo: titulo.to_owned(),
        status: PreJogoStatus::Desconhecido,
        motivo: String::new(),
        como_corrigir: como_corrigir.to_owned(),
        settings: Some(settings),
    }
}

pub fn evaluate_power_scheme(guid: Option<&str>) -> PreJogoItem {
    let mut item = item_base(
        "energia",
        "Plano de energia",
        "Abra Configurações > Sistema > Energia e escolha Alto desempenho ou Ultimate Performance.",
        PreJogoSettingsKey::Energia,
    );
    let Some(guid) = guid else {
        item.motivo = "Não foi possível ler o plano de energia ativo.".to_owned();
        return item;
    };
    let normalized = guid.trim().to_ascii_lowercase();
    let (status, motivo) = if normalized == PREJOGO_POWER_SAVER_GUID {
        (
            PreJogoStatus::Atencao,
            "O plano Economia de energia reduz o desempenho em jogos.",
        )
    } else if normalized == PREJOGO_BALANCED_GUID {
        (
            PreJogoStatus::Atencao,
            "O plano Equilibrado pode reduzir o desempenho em jogos.",
        )
    } else if normalized == PREJOGO_HIGH_PERFORMANCE_GUID {
        (PreJogoStatus::Ok, "O plano Alto desempenho está ativo.")
    } else if normalized == PREJOGO_ULTIMATE_GUID {
        (
            PreJogoStatus::Ok,
            "O plano Ultimate Performance está ativo.",
        )
    } else {
        (
            PreJogoStatus::Desconhecido,
            "Plano de energia personalizado (GUID não reconhecido).",
        )
    };
    item.status = status;
    item.motivo = motivo.to_owned();
    item
}

pub fn evaluate_game_mode(value: Option<u32>) -> PreJogoItem {
    let mut item = item_base(
        "game-mode",
        "Game Mode",
        "Abra Configurações > Jogos > Game Mode e ligue o modo de jogo.",
        PreJogoSettingsKey::GameMode,
    );
    match value {
        Some(1) => {
            item.status = PreJogoStatus::Ok;
            item.motivo = "O Game Mode do Windows está ligado.".to_owned();
        }
        Some(0) => {
            item.status = PreJogoStatus::Atencao;
            item.motivo = "O Game Mode do Windows está desligado.".to_owned();
        }
        None => {
            item.motivo =
                "O Windows não gravou o estado do Game Mode; o padrão pode variar.".to_owned();
        }
        Some(_) => {
            item.motivo = "O Windows informou um valor inesperado para o Game Mode.".to_owned();
        }
    }
    item
}

pub fn evaluate_hags(value: Option<u32>) -> PreJogoItem {
    let mut item = item_base(
        "hags",
        "Agendamento de GPU (HAGS)",
        "Abra Configurações > Sistema > Vídeo > Elementos gráficos e ligue o agendamento de GPU acelerado por hardware.",
        PreJogoSettingsKey::Graficos,
    );
    match value {
        Some(2) => {
            item.status = PreJogoStatus::Ok;
            item.motivo = "O HAGS está ligado.".to_owned();
        }
        Some(1) => {
            item.status = PreJogoStatus::Atencao;
            item.motivo = "O HAGS está desligado.".to_owned();
        }
        None => {
            item.motivo = "O Windows não informou o estado do HAGS.".to_owned();
        }
        Some(_) => {
            item.motivo = "O Windows informou um valor inesperado para o HAGS.".to_owned();
        }
    }
    item
}

/// Idade do driver em meses de calendário. Exatamente 12 meses ainda é `ok`;
/// acima disso vira `atencao`. Data ausente, inválida ou futura é
/// `desconhecido`.
pub fn evaluate_driver_age(driver_date: Option<&str>, now_ms: i64) -> PreJogoItem {
    let mut item = item_base(
        "driver",
        "Driver de vídeo",
        "Atualize o driver de vídeo pelo aplicativo do fabricante ou pelo Windows Update.",
        PreJogoSettingsKey::WindowsUpdate,
    );
    let Some(driver_date) = driver_date.filter(|text| !text.is_empty()) else {
        item.motivo = "A data do driver de vídeo não foi informada.".to_owned();
        return item;
    };
    let Some((driver_days, driver_month, driver_day)) = parse_date_parts(driver_date.trim()) else {
        item.motivo = "A data do driver de vídeo é inválida.".to_owned();
        return item;
    };
    let now_days = now_ms.div_euclid(86_400_000);
    let (now_year, now_month, now_day) = civil_from_days(now_days);
    if driver_days > now_days {
        item.motivo = "A data do driver de vídeo está no futuro.".to_owned();
        return item;
    }
    let driver_year: i64 = driver_date.trim()[0..4].parse().unwrap_or(0);
    let mut months =
        (now_year - driver_year) * 12 + (i64::from(now_month) - i64::from(driver_month));
    if now_day < driver_day {
        months -= 1;
    }
    let months = months.max(0);
    let date_text = driver_date.trim();
    if months > PREJOGO_DRIVER_MAX_AGE_MONTHS {
        item.status = PreJogoStatus::Atencao;
        item.motivo = format!(
            "Driver de {date_text} com {months} meses. Atualize para a versão mais recente."
        );
    } else {
        item.status = PreJogoStatus::Ok;
        item.motivo = format!("Driver de {date_text} com {months} meses.");
    }
    item
}

fn format_gb(bytes: u64) -> String {
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    format!("{:.1} GB", bytes as f64 / GIB).replace('.', ",")
}

/// Percentual com no máximo uma casa e **truncado**, nunca arredondado para
/// cima: 9,99% não pode aparecer como "10%" num item de atenção.
fn format_percent(percent: f64) -> String {
    let truncated = (percent * 10.0).floor() / 10.0;
    let text = format!("{truncated:.1}").replace('.', ",");
    let trimmed = text.strip_suffix(",0").unwrap_or(&text);
    format!("{trimmed}%")
}

/// Espaço livre no volume do jogo. Abaixo de 10% vira `atencao`; sem volume
/// ou sem os tamanhos informados vira `desconhecido`.
pub fn evaluate_disk_free(
    drive: Option<&str>,
    free_bytes: Option<u64>,
    total_bytes: Option<u64>,
) -> PreJogoItem {
    let mut item = item_base(
        "disco",
        "Espaço no disco",
        "Libere espaço no disco do jogo ou escolha outro disco na instalação.",
        PreJogoSettingsKey::Armazenamento,
    );
    let drive = drive.map(str::trim).unwrap_or("");
    if drive.is_empty() {
        item.motivo = "Selecione um jogo para conferir o espaço no disco dele.".to_owned();
        return item;
    }
    let (Some(free), Some(total)) = (free_bytes, total_bytes) else {
        item.motivo = format!("O Windows não informou o espaço livre do disco {drive}.");
        return item;
    };
    if total == 0 || free > total {
        item.motivo = format!("O Windows não informou o espaço livre do disco {drive}.");
        return item;
    }
    let percent = (free as f64 / total as f64) * 100.0;
    let percent_text = format_percent(percent);
    item.motivo = format!(
        "O disco {drive} tem {} livres ({percent_text}).",
        format_gb(free)
    );
    item.status = if percent < PREJOGO_DISK_FREE_MIN_PERCENT {
        PreJogoStatus::Atencao
    } else {
        PreJogoStatus::Ok
    };
    item
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PreJogoRebootSources {
    /// `Some(true)` = fonte pendente; `Some(false)` = ausente/limpa;
    /// `None` = leitura desconhecida/erro inesperado.
    pub windows_update: Option<bool>,
    pub servicing: Option<bool>,
    pub pending_renames: Option<bool>,
}

/// Reinício pendente por três fontes. Qualquer fonte pendente → `atencao`;
/// leitura desconhecida em qualquer fonte (sem pendência confirmada) →
/// `desconhecido`.
pub fn evaluate_reboot(sources: &PreJogoRebootSources) -> PreJogoItem {
    let mut item = item_base(
        "reinicio",
        "Reinício pendente",
        "Conclua o reinício do Windows antes de jogar.",
        PreJogoSettingsKey::WindowsUpdate,
    );
    if sources.windows_update == Some(true)
        || sources.servicing == Some(true)
        || sources.pending_renames == Some(true)
    {
        item.status = PreJogoStatus::Atencao;
        item.motivo = "O Windows tem uma atualização ou instalação aguardando reinício.".to_owned();
    } else if sources.windows_update.is_none()
        || sources.servicing.is_none()
        || sources.pending_renames.is_none()
    {
        item.motivo = "Não foi possível confirmar se há reinício pendente.".to_owned();
    } else {
        item.status = PreJogoStatus::Ok;
        item.motivo = "Nenhum reinício pendente encontrado.".to_owned();
    }
    item
}

/// VRR/G-Sync na v1: sempre `desconhecido`. O Windows não expõe o estado
/// efetivo de forma confiável sem ferramenta de terceiros.
pub fn build_vrr_item() -> PreJogoItem {
    let mut item = item_base(
        "vrr",
        "VRR / G-Sync",
        "Confira VRR/G-Sync no painel da placa de vídeo ou nas Configurações de vídeo avançado.",
        PreJogoSettingsKey::Graficos,
    );
    item.motivo =
        "O Windows não expõe o estado efetivo de VRR/G-Sync de forma confiável (detecção a confirmar)."
            .to_owned();
    item
}

fn monitor_item(id: String, titulo: String, status: PreJogoStatus, motivo: String) -> PreJogoItem {
    PreJogoItem {
        id,
        titulo,
        status,
        motivo,
        como_corrigir: MONITOR_AJUDA.to_owned(),
        settings: Some(PreJogoSettingsKey::Display),
    }
}

/// Um item por monitor: compara a taxa atual com a maior taxa aceita pela
/// resolução atual. Monitor sem a resolução na lista vira `desconhecido`.
pub fn build_monitor_items(
    displays: &[DisplayDescriptor],
    error: Option<&str>,
) -> Vec<PreJogoItem> {
    if displays.is_empty() {
        let motivo = error
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .unwrap_or("O Windows não informou os monitores conectados.")
            .to_owned();
        return vec![monitor_item(
            "monitor".to_owned(),
            "Taxa de atualização".to_owned(),
            PreJogoStatus::Desconhecido,
            motivo,
        )];
    }
    displays
        .iter()
        .enumerate()
        .map(|(index, display)| {
            let id = format!("monitor-{}", index + 1);
            let name = display.name.trim();
            let label = if name.is_empty() {
                format!("monitor {}", index + 1)
            } else {
                name.to_owned()
            };
            let titulo = format!("Taxa de atualização — {label}");
            let max_hz = match (display.width, display.height) {
                (Some(width), Some(height)) => display
                    .resolutions
                    .iter()
                    .find(|entry| entry.width == width && entry.height == height)
                    .and_then(|entry| {
                        entry
                            .refresh_rates
                            .iter()
                            .copied()
                            .filter(|rate| *rate > 0)
                            .max()
                    }),
                _ => None,
            };
            let current_hz = display.refresh_hz.filter(|rate| *rate > 0);
            let (Some(max_hz), Some(current_hz)) = (max_hz, current_hz) else {
                return monitor_item(
                    id,
                    titulo,
                    PreJogoStatus::Desconhecido,
                    "O Windows não informou a taxa máxima desta resolução.".to_owned(),
                );
            };
            if current_hz >= max_hz {
                let (width, height) = (display.width.unwrap_or(0), display.height.unwrap_or(0));
                monitor_item(
                    id,
                    titulo,
                    PreJogoStatus::Ok,
                    format!(
                        "Está em {current_hz} Hz, a taxa máxima de {max_hz} Hz para {width} × {height}."
                    ),
                )
            } else {
                monitor_item(
                    id,
                    titulo,
                    PreJogoStatus::Atencao,
                    format!(
                        "Está em {current_hz} Hz, mas esta resolução aceita até {max_hz} Hz."
                    ),
                )
            }
        })
        .collect()
}

// ── Disco do jogo (lógica pura com fontes injetáveis) ─────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameDiskResult {
    pub game: Option<PreJogoGameRef>,
    pub item: PreJogoItem,
}

/// Cruza o jogo da Biblioteca com o volume do disco e avalia o espaço livre.
/// `lookup` devolve o jogo pelo id; `find_volume` devolve `(livre, total)` em
/// bytes da letra normalizada ("C:") quando o volume é encontrado.
pub fn build_game_disk_with<L, V>(
    game_id: Option<&str>,
    lookup: L,
    find_volume: V,
) -> GameDiskResult
where
    L: FnOnce(&str) -> Option<StoredGame>,
    V: FnOnce(&str) -> Option<(Option<u64>, Option<u64>)>,
{
    let Some(game_id) = game_id else {
        return GameDiskResult {
            game: None,
            item: evaluate_disk_free(None, None, None),
        };
    };
    let Some(game) = lookup(game_id.trim()) else {
        let mut item = evaluate_disk_free(None, None, None);
        item.motivo = "Jogo não encontrado na biblioteca.".to_owned();
        return GameDiskResult { game: None, item };
    };
    let Some(drive) = game_drive_from_exe_path(&game.exe_path) else {
        let mut item = evaluate_disk_free(None, None, None);
        item.motivo = "Não foi possível identificar o disco do jogo.".to_owned();
        return GameDiskResult {
            game: Some(PreJogoGameRef {
                id: game.id,
                name: game.name,
                drive: String::new(),
            }),
            item,
        };
    };
    let reference = PreJogoGameRef {
        id: game.id,
        name: game.name,
        drive: drive.clone(),
    };
    let (free, total) = find_volume(&drive).unwrap_or((None, None));
    GameDiskResult {
        game: Some(reference),
        item: evaluate_disk_free(Some(&drive), free, total),
    }
}

// ── Fontes de probe (injetáveis nos testes) ───────────────────────────────

#[derive(Debug, Clone, Default)]
pub struct MonitorProbe {
    pub displays: Vec<DisplayDescriptor>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DriverProbe {
    pub driver_date: Option<String>,
    pub model: Option<String>,
}

pub trait PreJogoProbeSource {
    fn monitors(&self) -> MonitorProbe;
    fn power_scheme_guid(&self) -> Option<String>;
    fn game_mode(&self) -> Option<u32>;
    fn hags(&self) -> Option<u32>;
    fn driver(&self) -> DriverProbe;
    fn game_disk(&self, game_id: Option<&str>) -> GameDiskResult;
    fn reboot(&self) -> PreJogoRebootSources;
}

fn build_driver_item(probe: &DriverProbe, now_ms: i64) -> PreJogoItem {
    let mut item = evaluate_driver_age(probe.driver_date.as_deref(), now_ms);
    let model = probe.model.as_deref().map(str::trim).unwrap_or("");
    if !model.is_empty() {
        item.titulo = format!("Driver de vídeo — {model}");
    }
    item
}

// ── Cache LRU (30 s, teto 24) ─────────────────────────────────────────────

#[derive(Debug, Clone)]
struct CachedSnapshot {
    key: String,
    snapshot: PreJogoSnapshot,
    stored_at: i64,
}

/// Estado gerenciado no `main.rs`: cache LRU do checklist e cache do driver.
pub struct PreJogoState {
    cache: Mutex<Vec<CachedSnapshot>>,
    driver: OnceLock<DriverProbe>,
}

impl PreJogoState {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(Vec::new()),
            driver: OnceLock::new(),
        }
    }

    fn cache_get(&self, key: &str, now_ms: i64) -> Option<PreJogoSnapshot> {
        let mut guard = self.cache.lock().ok()?;
        let position = guard.iter().position(|entry| entry.key == key)?;
        let expired = now_ms - guard[position].stored_at >= PREJOGO_CACHE_TTL_MS;
        if expired {
            guard.remove(position);
            return None;
        }
        let entry = guard.remove(position);
        let snapshot = entry.snapshot.clone();
        guard.push(entry);
        Some(snapshot)
    }

    fn cache_put(&self, key: &str, snapshot: PreJogoSnapshot, now_ms: i64) {
        let Ok(mut guard) = self.cache.lock() else {
            return;
        };
        guard.retain(|entry| entry.key != key);
        guard.retain(|entry| now_ms - entry.stored_at < PREJOGO_CACHE_TTL_MS);
        while guard.len() >= PREJOGO_CACHE_MAX_ENTRIES {
            guard.remove(0);
        }
        guard.push(CachedSnapshot {
            key: key.to_owned(),
            snapshot,
            stored_at: now_ms,
        });
    }

    /// Apenas para testes: tamanho atual do cache LRU.
    pub fn cache_len_for_tests(&self) -> usize {
        self.cache.lock().map(|guard| guard.len()).unwrap_or(0)
    }

    /// Apenas para testes: descarta o cache de snapshots.
    pub fn clear_cache_for_tests(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            guard.clear();
        }
    }
}

impl Default for PreJogoState {
    fn default() -> Self {
        Self::new()
    }
}

// ── Execução do checklist (pura, com cache) ───────────────────────────────

/// Executa o checklist com uma fonte de probes e o cache do estado. Fora do
/// Windows devolve `supported: false` sem cache; sem `force`, devolve o
/// snapshot em cache se ainda estiver dentro do TTL.
pub fn check_pre_jogo_with_source<S: PreJogoProbeSource + ?Sized>(
    state: &PreJogoState,
    params: &PreJogoCheckParams,
    at: &str,
    now_ms: i64,
    supported: bool,
    source: &S,
) -> PreJogoSnapshot {
    if !supported {
        return PreJogoSnapshot {
            supported: false,
            at: Some(at.to_owned()),
            items: Vec::new(),
            game: None,
            error: None,
        };
    }
    let key = params.cache_key();
    if !params.force {
        if let Some(cached) = state.cache_get(&key, now_ms) {
            return cached;
        }
    }

    let monitors_probe = source.monitors();
    let mut items = build_monitor_items(&monitors_probe.displays, monitors_probe.error.as_deref());
    items.push(evaluate_power_scheme(source.power_scheme_guid().as_deref()));
    items.push(evaluate_game_mode(source.game_mode()));
    items.push(evaluate_hags(source.hags()));
    items.push(build_vrr_item());
    items.push(build_driver_item(&source.driver(), now_ms));
    let disk = source.game_disk(params.game_id.as_deref());
    items.push(disk.item);
    items.push(evaluate_reboot(&source.reboot()));

    let attention = items
        .iter()
        .filter(|item| item.status == PreJogoStatus::Atencao)
        .count();
    let unknown = items
        .iter()
        .filter(|item| item.status == PreJogoStatus::Desconhecido)
        .count();
    logger::info(
        "pre-jogo",
        &format!(
            "checklist executado: {} itens, {} atenção, {} desconhecidos",
            items.len(),
            attention,
            unknown
        ),
    );

    let snapshot = PreJogoSnapshot {
        supported: true,
        at: Some(at.to_owned()),
        items,
        game: disk.game,
        error: None,
    };
    state.cache_put(&key, snapshot.clone(), now_ms);
    snapshot
}

// ── Probes reais (somente leitura no Windows) ─────────────────────────────

/// `%SystemRoot%\System32\<arquivo>` (PATH pode estar adulterado por um
/// processo do usuário; fallback `C:\Windows`).
pub fn system32_binary(file_name: &str) -> String {
    fn is_abs_drive_root(value: &str) -> bool {
        let bytes = value.as_bytes();
        bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/')
    }
    let root = std::env::var("SystemRoot")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| is_abs_drive_root(value))
        .unwrap_or_else(|| "C:\\Windows".to_owned());
    Path::new(&root)
        .join("System32")
        .join(file_name)
        .to_string_lossy()
        .into_owned()
}

fn run_system32(file_name: &str, args: &[&str]) -> crate::system::process::ProcessOutput {
    let owned: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    crate::system::process::run_process(
        &system32_binary(file_name),
        &owned,
        PREJOGO_EXEC_TIMEOUT_MS,
    )
}

fn read_power_scheme_guid() -> Option<String> {
    let output = run_system32("powercfg.exe", &["/getactivescheme"]);
    if output.success() {
        parse_power_scheme_guid(&output.stdout)
    } else {
        None
    }
}

fn read_reg_dword(key: &str, value_name: &str) -> Option<u32> {
    let output = run_system32("reg.exe", &["query", key, "/v", value_name]);
    if !output.success() {
        return None;
    }
    parse_reg_dword(&output.stdout, value_name)
}

/// Existência de uma chave: exit 1 = ausente; outro erro = leitura
/// desconhecida (`None`).
fn read_key_pending(key: &str) -> Option<bool> {
    let output = run_system32("reg.exe", &["query", key]);
    if output.success() {
        Some(true)
    } else if !output.timed_out
        && !output.spawn_error
        && !output.cancelled
        && output.code == Some(1)
    {
        Some(false)
    } else {
        None
    }
}

fn read_pending_renames() -> Option<bool> {
    let output = run_system32(
        "reg.exe",
        &[
            "query",
            PREJOGO_REBOOT_PENDING_RENAMES_KEY,
            "/v",
            PREJOGO_REBOOT_PENDING_RENAMES_VALUE,
        ],
    );
    if !output.success() {
        return if !output.timed_out
            && !output.spawn_error
            && !output.cancelled
            && output.code == Some(1)
        {
            Some(false)
        } else {
            None
        };
    }
    Some(reg_value_has_data(
        &output.stdout,
        PREJOGO_REBOOT_PENDING_RENAMES_VALUE,
    ))
}

fn read_reboot_pending() -> PreJogoRebootSources {
    PreJogoRebootSources {
        windows_update: read_key_pending(PREJOGO_REBOOT_WINDOWS_UPDATE_KEY),
        servicing: read_key_pending(PREJOGO_REBOOT_SERVICING_KEY),
        pending_renames: read_pending_renames(),
    }
}

fn gpu_driver_script() -> &'static str {
    r#"$ErrorActionPreference = 'SilentlyContinue'
$rows = @(Get-CimInstance Win32_VideoController | Select-Object Name, DriverDate)
ConvertTo-Json -InputObject $rows -Depth 3 -Compress
"#
}

/// Extrai a data normalizada do driver principal a partir do JSON do CIM
/// (`Win32_VideoController`). Array ou objeto único; ignora adaptadores
/// virtuais/software e prefere GPU discreta (mesma prioridade do monitor).
pub fn parse_driver_date_from_cim(value: &Value) -> Option<String> {
    let rows: Vec<&Value> = match value {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![value],
        _ => return None,
    };
    let mut candidates: Vec<(String, Option<String>)> = Vec::new();
    for row in rows {
        let Some(map) = row.as_object() else {
            continue;
        };
        let name = map
            .get("Name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let Some(name) = name else {
            continue;
        };
        let date = map
            .get("DriverDate")
            .and_then(Value::as_str)
            .and_then(|raw| normalize_driver_date(Some(raw)));
        candidates.push((name.to_owned(), date));
    }
    let mut filtered: Vec<&(String, Option<String>)> = candidates
        .iter()
        .filter(|(name, _)| !crate::system::gpu::is_virtual_gpu_name(name))
        .collect();
    if filtered.is_empty() {
        filtered = candidates.iter().collect();
    }
    filtered
        .into_iter()
        .min_by_key(|(name, _)| crate::system::gpu::gpu_vendor_rank(name))
        .and_then(|(_, date)| date.clone())
}

fn query_gpu_driver_date() -> Option<String> {
    let output =
        crate::system::run_powershell(gpu_driver_script(), PREJOGO_DRIVER_QUERY_TIMEOUT_MS);
    if output.timed_out || output.spawn_error || !output.success() {
        return None;
    }
    let parsed: Value = serde_json::from_str(output.stdout.trim()).ok()?;
    parse_driver_date_from_cim(&parsed)
}

fn query_gpu_driver_probe() -> DriverProbe {
    let model = crate::system::gpu::primary_gpu_identity().model;
    let driver_date = query_gpu_driver_date();
    DriverProbe { driver_date, model }
}

/// Probes reais: jogos vêm do snapshot do `ConfigStore`, discos do serviço
/// de saúde básica (sem UAC) e o driver do CIM (cacheado no estado).
pub struct SystemProbes<'a> {
    pub games: &'a [StoredGame],
    pub disks: &'a SaudeDiscosService,
    pub driver: &'a OnceLock<DriverProbe>,
}

fn find_volume_space(
    snapshot: &SaudeDiscosSnapshot,
    drive: &str,
) -> Option<(Option<u64>, Option<u64>)> {
    let target = drive.trim().to_ascii_uppercase();
    let disks = snapshot.disks.iter().flat_map(|disk| disk.volumes.iter());
    let loose = snapshot.volumes_sem_disco.iter().flatten();
    for volume in disks.chain(loose) {
        let Some(letra) = volume.letra.as_deref() else {
            continue;
        };
        if letra.trim().eq_ignore_ascii_case(&target) {
            return Some((volume.livre_bytes.valor, volume.tamanho_bytes.valor));
        }
    }
    None
}

impl PreJogoProbeSource for SystemProbes<'_> {
    fn monitors(&self) -> MonitorProbe {
        MonitorProbe {
            displays: crate::system::display::query_displays(),
            error: None,
        }
    }

    fn power_scheme_guid(&self) -> Option<String> {
        read_power_scheme_guid()
    }

    fn game_mode(&self) -> Option<u32> {
        read_reg_dword(PREJOGO_GAME_MODE_KEY, PREJOGO_GAME_MODE_VALUE)
    }

    fn hags(&self) -> Option<u32> {
        read_reg_dword(PREJOGO_HAGS_KEY, PREJOGO_HAGS_VALUE)
    }

    fn driver(&self) -> DriverProbe {
        self.driver.get_or_init(query_gpu_driver_probe).clone()
    }

    fn game_disk(&self, game_id: Option<&str>) -> GameDiskResult {
        let snapshot = game_id.map(|_| self.disks.get(false, crate::store_schema::now_ms()));
        build_game_disk_with(
            game_id,
            |id| self.games.iter().find(|game| game.id == id).cloned(),
            |drive| {
                let snapshot = snapshot.as_ref()?;
                find_volume_space(snapshot, drive)
            },
        )
    }

    fn reboot(&self) -> PreJogoRebootSources {
        read_reboot_pending()
    }
}

/// Produção: monta os probes do sistema e roda o checklist com o cache do
/// estado. Deve ser chamado dentro de `spawn_blocking`.
pub fn check_pre_jogo(
    app: &tauri::AppHandle,
    state: &PreJogoState,
    params: &PreJogoCheckParams,
) -> PreJogoSnapshot {
    use tauri::Manager;
    let at = crate::system::now_iso();
    let now = crate::store_schema::now_ms();
    let supported = cfg!(windows);
    if !supported {
        return check_pre_jogo_with_source(state, params, &at, now, false, &NoopProbes);
    }
    let store = app.state::<crate::store::ConfigStore>();
    let games = store.snapshot().games;
    let disks_state = app.state::<std::sync::Arc<SaudeDiscosService>>();
    let probes = SystemProbes {
        games: &games,
        disks: disks_state.inner().as_ref(),
        driver: &state.driver,
    };
    check_pre_jogo_with_source(state, params, &at, now, true, &probes)
}

struct NoopProbes;

impl PreJogoProbeSource for NoopProbes {
    fn monitors(&self) -> MonitorProbe {
        MonitorProbe::default()
    }
    fn power_scheme_guid(&self) -> Option<String> {
        None
    }
    fn game_mode(&self) -> Option<u32> {
        None
    }
    fn hags(&self) -> Option<u32> {
        None
    }
    fn driver(&self) -> DriverProbe {
        DriverProbe::default()
    }
    fn game_disk(&self, _game_id: Option<&str>) -> GameDiskResult {
        GameDiskResult {
            game: None,
            item: evaluate_disk_free(None, None, None),
        }
    }
    fn reboot(&self) -> PreJogoRebootSources {
        PreJogoRebootSources::default()
    }
}

/// Mensagem fixa de parâmetro inválido (usada pelo IPC para não vazar valor).
pub const MSG_CHECK_PARAMS_INVALID: &str = MSG_PARAM_INVALIDO;

/// Valida um payload `Value` de `pre-jogo:check` conforme a Task 04 (objeto
/// estrito com `force` booleano e `gameId` string ≤200), sem ecoar valores.
pub fn validate_check_payload(
    payload: Option<&Value>,
) -> Result<PreJogoCheckParams, ValidationError> {
    let Some(value) = payload else {
        return Ok(PreJogoCheckParams::default());
    };
    if value.is_null() {
        return Err(ValidationError::invalid_format("payload"));
    }
    let map = validate_strict_object(value, "payload", &["force", "gameId"], &[])?;
    let force = match map.get("force") {
        None => false,
        Some(raw) => validate_bool(raw, "force")?,
    };
    let game_id = match map.get("gameId") {
        None => None,
        Some(raw) => {
            let text = raw
                .as_str()
                .ok_or_else(|| ValidationError::invalid_type("gameId"))?;
            let trimmed = text.trim();
            let chars = trimmed.chars().count();
            if chars == 0 {
                return Err(ValidationError::empty("gameId"));
            }
            if chars > PREJOGO_GAME_ID_MAX_LENGTH {
                return Err(ValidationError::too_long(
                    "gameId",
                    PREJOGO_GAME_ID_MAX_LENGTH,
                ));
            }
            Some(trimmed.to_owned())
        }
    };
    Ok(PreJogoCheckParams { force, game_id })
}

// Testes co-localizados (lógica pura, parsers, cache e avaliações).
#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
