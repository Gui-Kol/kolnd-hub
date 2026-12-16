//! Registro de uso local do Kolnd Hub (Task 14).
//!
//! Espelha o `usageLog.ts` do app Electron (`kolnd-hub/src/main/usageLog.ts`) e
//! o contrato `shared/usage.ts` sem dependências novas:
//! - um arquivo JSONL por dia local (`usage-AAAA-MM-DD.jsonl`) em
//!   `%APPDATA%\kolnd-hub\logs`, ao lado do `kolnd-hub.log`;
//! - eventos fechados (`session-start`/`session-end`, `page-view`,
//!   `app-launch`/`app-stop`, `game-launch`, `action`);
//! - privacidade: só ids, nomes exibidos, página, versão, ação e duração —
//!   nunca comando, caminho de executável, IP, URL, token ou título de janela;
//! - escrita best-effort: falha de disco loga e devolve `false`, nunca panica
//!   nem derruba o app;
//! - retenção configurável em `{7, 30, 90}` dias (padrão 30), poda na troca de
//!   dia; guarda de 2 MB por arquivo diário;
//! - apagar o histórico remove só arquivos `usage-*.jsonl` — o `kolnd-hub.log`
//!   nunca é tocado.
//!
//! Nada sai da máquina: o registro vive apenas no disco local do usuário.

#![allow(dead_code)]

use crate::logger;
use crate::store_schema::{now_ms, parse_iso_timestamp_ms};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Opções de retenção aceitas (dias), iguais às da UI (`shared/usage.ts`).
pub const USAGE_RETENTION_OPTIONS: [u32; 3] = [7, 30, 90];
/// Retenção padrão (dias).
pub const USAGE_RETENTION_DEFAULT: u32 = 30;
/// Tamanho máximo do arquivo do dia (2 MB); acima disso o dia para de anexar.
pub const USAGE_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Quantidade padrão de eventos devolvida pela leitura.
pub const USAGE_READ_DEFAULT_LIMIT: usize = 2000;
/// Quantidade máxima de eventos devolvida pela leitura/exportação.
pub const USAGE_READ_MAX_LIMIT: usize = 10_000;

/// Limite de tamanho de ids (sessão/app/jogo).
pub const MAX_APP_ID_LENGTH: usize = 120;
/// Limite de tamanho de nomes exibidos (app/jogo).
pub const MAX_APP_NAME_LENGTH: usize = 120;
const MAX_ID_LENGTH: usize = MAX_APP_ID_LENGTH;
const MAX_NAME_LENGTH: usize = MAX_APP_NAME_LENGTH;
const MAX_VERSION_LENGTH: usize = 40;
/// Teto de segurança para `durationSeconds` (~10 anos).
const MAX_DURATION_SECONDS: u64 = 315_360_000;

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);

// ── Tipos fechados do registro ────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageEventType {
    SessionStart,
    SessionEnd,
    PageView,
    AppLaunch,
    AppStop,
    GameLaunch,
    Action,
}

impl UsageEventType {
    pub const ALL: [Self; 7] = [
        Self::SessionStart,
        Self::SessionEnd,
        Self::PageView,
        Self::AppLaunch,
        Self::AppStop,
        Self::GameLaunch,
        Self::Action,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::SessionStart => "session-start",
            Self::SessionEnd => "session-end",
            Self::PageView => "page-view",
            Self::AppLaunch => "app-launch",
            Self::AppStop => "app-stop",
            Self::GameLaunch => "game-launch",
            Self::Action => "action",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == raw)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UsagePage {
    Dashboard,
    Settings,
    Inicializacao,
    Biblioteca,
    Chat,
    Absolem,
}

impl UsagePage {
    pub const ALL: [Self; 6] = [
        Self::Dashboard,
        Self::Settings,
        Self::Inicializacao,
        Self::Biblioteca,
        Self::Chat,
        Self::Absolem,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dashboard => "dashboard",
            Self::Settings => "settings",
            Self::Inicializacao => "inicializacao",
            Self::Biblioteca => "biblioteca",
            Self::Chat => "chat",
            Self::Absolem => "absolem",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|page| page.as_str() == raw)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageAction {
    ConfigExport,
    ConfigImport,
}

impl UsageAction {
    pub const ALL: [Self; 2] = [Self::ConfigExport, Self::ConfigImport];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConfigExport => "config-export",
            Self::ConfigImport => "config-import",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|action| action.as_str() == raw)
    }
}

/// Evento do registro de uso (schema camelCase com `type` literal).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageEvent {
    /// ISO 8601 UTC do momento do evento.
    pub ts: String,
    #[serde(rename = "type")]
    pub kind: UsageEventType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<UsagePage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<UsageAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_seconds: Option<u64>,
}

/// Campos aceitos ao construir um evento (todos validados/limitados).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UsageEventInput {
    pub session_id: Option<String>,
    pub page: Option<UsagePage>,
    pub app_id: Option<String>,
    pub name: Option<String>,
    pub game_id: Option<String>,
    pub version: Option<String>,
    pub action: Option<UsageAction>,
    pub duration_seconds: Option<u64>,
}

/// Preferências do registro de uso (`usageLog` no store).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UsageLogPrefs {
    pub enabled: bool,
    pub retention_days: u32,
}

impl Default for UsageLogPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            retention_days: USAGE_RETENTION_DEFAULT,
        }
    }
}

impl UsageLogPrefs {
    pub fn normalized(self) -> Self {
        Self {
            enabled: self.enabled,
            retention_days: normalize_retention_days(self.retention_days),
        }
    }
}

/// Retenção válida (7/30/90); qualquer outro valor cai no padrão 30.
pub fn normalize_retention_days(days: u32) -> u32 {
    if USAGE_RETENTION_OPTIONS.contains(&days) {
        days
    } else {
        USAGE_RETENTION_DEFAULT
    }
}

/// `true` quando `days` é uma retenção permitida (7, 30 ou 90).
pub fn is_valid_retention_days(days: u32) -> bool {
    USAGE_RETENTION_OPTIONS.contains(&days)
}

/// Normaliza a chave `usageLog` de forma tolerante (leitura do JSON/arquivo).
pub fn normalize_usage_log_prefs(input: &Value) -> UsageLogPrefs {
    let Some(raw) = input.as_object() else {
        return UsageLogPrefs::default();
    };
    let enabled = raw.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let retention_days = raw
        .get("retentionDays")
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .map(normalize_retention_days)
        .unwrap_or(USAGE_RETENTION_DEFAULT);
    UsageLogPrefs {
        enabled,
        retention_days,
    }
}

/// Resultado de `usage:clear` (mesmo formato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClearUsageResult {
    pub success: bool,
    pub removed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Opções de leitura/filtro do registro de uso.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UsageReadOptions {
    pub from: Option<String>,
    pub to: Option<String>,
    pub kind: Option<UsageEventType>,
    pub page: Option<UsagePage>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageExportFormat {
    Json,
    Csv,
}

impl UsageExportFormat {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "json" => Some(Self::Json),
            "csv" => Some(Self::Csv),
            _ => None,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Csv => "csv",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Json => "JSON",
            Self::Csv => "CSV",
        }
    }
}

// ── Resumo agregado ───────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummaryDay {
    pub date: String,
    pub events: u64,
    pub seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageRankItem {
    pub id: String,
    pub name: String,
    pub launches: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsagePageViews {
    pub dashboard: u64,
    pub settings: u64,
    pub inicializacao: u64,
    pub biblioteca: u64,
    pub chat: u64,
    pub absolem: u64,
}

impl UsagePageViews {
    fn increment(&mut self, page: UsagePage) {
        match page {
            UsagePage::Dashboard => self.dashboard += 1,
            UsagePage::Settings => self.settings += 1,
            UsagePage::Inicializacao => self.inicializacao += 1,
            UsagePage::Biblioteca => self.biblioteca += 1,
            UsagePage::Chat => self.chat += 1,
            UsagePage::Absolem => self.absolem += 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub total_sessions: u64,
    pub total_seconds: u64,
    pub by_day: Vec<UsageSummaryDay>,
    pub top_apps: Vec<UsageRankItem>,
    pub top_games: Vec<UsageRankItem>,
    pub page_views: UsagePageViews,
}

// ── Data/hora local (sem dependências) ────────────────────────────────────

/// Componentes de data/hora local (usados para a chave `AAAA-MM-DD` do dia).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalDateTime {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    pub millisecond: u32,
}

impl LocalDateTime {
    pub const fn new(year: i32, month: u32, day: u32) -> Self {
        Self {
            year,
            month,
            day,
            hour: 0,
            minute: 0,
            second: 0,
            millisecond: 0,
        }
    }

    pub fn now() -> Self {
        #[cfg(windows)]
        {
            windows_local_now()
        }
        #[cfg(not(windows))]
        {
            let ms = now_ms();
            let total_secs = ms.div_euclid(1_000);
            let days = total_secs.div_euclid(86_400);
            let rem = total_secs.rem_euclid(86_400);
            let (year, month, day) = civil_from_days(days);
            Self {
                year: year as i32,
                month: month as u32,
                day: day as u32,
                hour: (rem / 3_600) as u32,
                minute: ((rem % 3_600) / 60) as u32,
                second: (rem % 60) as u32,
                millisecond: ms.rem_euclid(1_000) as u32,
            }
        }
    }

    /// Chave `AAAA-MM-DD` da data local.
    pub fn date_key(&self) -> String {
        format!("{:04}-{:02}-{:02}", self.year, self.month, self.day)
    }

    /// Epoch ms tratando os componentes como UTC (usado só em testes/eventos fixos).
    pub fn unix_ms_utc(&self) -> i64 {
        let days = days_from_civil(
            i64::from(self.year),
            i64::from(self.month),
            i64::from(self.day),
        );
        days * 86_400_000
            + (i64::from(self.hour) * 3_600 + i64::from(self.minute) * 60 + i64::from(self.second))
                * 1_000
            + i64::from(self.millisecond)
    }

    fn add_days(&self, delta: i64) -> Self {
        let days = days_from_civil(
            i64::from(self.year),
            i64::from(self.month),
            i64::from(self.day),
        ) + delta;
        let (year, month, day) = civil_from_days(days);
        Self {
            year: year as i32,
            month: month as u32,
            day: day as u32,
            ..*self
        }
    }
}

#[cfg(windows)]
fn windows_local_now() -> LocalDateTime {
    #[repr(C)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLocalTime(time: *mut SystemTime);
    }

    let mut st = SystemTime {
        year: 0,
        month: 0,
        day_of_week: 0,
        day: 0,
        hour: 0,
        minute: 0,
        second: 0,
        milliseconds: 0,
    };
    // SAFETY: `st` é uma struct #[repr(C)] válida durante a chamada.
    unsafe {
        GetLocalTime(&mut st);
    }
    LocalDateTime {
        year: i32::from(st.year),
        month: u32::from(st.month),
        day: u32::from(st.day),
        hour: u32::from(st.hour),
        minute: u32::from(st.minute),
        second: u32::from(st.second),
        millisecond: u32::from(st.milliseconds),
    }
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

/// ISO 8601 UTC a partir de epoch ms (`2026-12-16T12:34:56.789Z`).
pub fn format_iso_utc_ms(ms: i64) -> String {
    let total_secs = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let days = total_secs.div_euclid(86_400);
    let rem = total_secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn utc_date_key_from_ms(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// `true` para `AAAA-MM-DD` com dígitos e data válida.
pub fn is_date_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    if !bytes
        .iter()
        .enumerate()
        .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
    {
        return false;
    }
    let year = value[0..4].parse::<i64>().unwrap_or(0);
    let month = value[5..7].parse::<i64>().unwrap_or(0);
    let day = value[8..10].parse::<i64>().unwrap_or(0);
    (1..=12).contains(&month) && day >= 1 && day <= days_in_month(year, month)
}

/// `true` quando o nome é um arquivo diário do registro de uso.
pub fn is_usage_file_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("usage-") else {
        return false;
    };
    let Some(day_key) = rest.strip_suffix(".jsonl") else {
        return false;
    };
    is_date_key(day_key)
}

fn usage_file_path(dir: &Path, day_key: &str) -> PathBuf {
    dir.join(format!("usage-{day_key}.jsonl"))
}

// ── Normalização de eventos ───────────────────────────────────────────────

fn clean_string(value: &str, max_length: usize) -> Option<String> {
    if value.is_empty() {
        return None;
    }
    let mut text = String::new();
    for ch in value.chars() {
        let code = ch as u32;
        if code < 32 || code == 127 {
            text.push(' ');
        } else {
            text.push(ch);
        }
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_length).collect())
}

fn clean_text(value: &Value, max_length: usize) -> Option<String> {
    clean_string(value.as_str()?, max_length)
}

fn normalize_duration(raw: Option<&Value>) -> Option<u64> {
    let number = raw.and_then(Value::as_f64)?;
    if !number.is_finite() {
        return None;
    }
    let floored = number.max(0.0).floor();
    let seconds = if floored >= MAX_DURATION_SECONDS as f64 {
        MAX_DURATION_SECONDS
    } else {
        floored as u64
    };
    Some(seconds)
}

/// Normaliza um evento lido/construído; devolve `None` para linha inválida.
/// Campos desconhecidos (comando, caminho, URL, IP, título etc.) são descartados.
pub fn normalize_usage_event_value(input: &Value) -> Option<UsageEvent> {
    let raw = input.as_object()?;
    let kind = UsageEventType::parse(raw.get("type")?.as_str()?)?;
    let ts_raw = raw.get("ts")?.as_str()?;
    if ts_raw.trim().is_empty() || ts_raw.len() > 40 {
        return None;
    }
    let ms = parse_iso_timestamp_ms(ts_raw)?;
    Some(UsageEvent {
        ts: format_iso_utc_ms(ms),
        kind,
        session_id: raw
            .get("sessionId")
            .and_then(|value| clean_text(value, MAX_ID_LENGTH)),
        page: raw
            .get("page")
            .and_then(Value::as_str)
            .and_then(UsagePage::parse),
        app_id: raw
            .get("appId")
            .and_then(|value| clean_text(value, MAX_ID_LENGTH)),
        name: raw
            .get("name")
            .and_then(|value| clean_text(value, MAX_NAME_LENGTH)),
        game_id: raw
            .get("gameId")
            .and_then(|value| clean_text(value, MAX_ID_LENGTH)),
        version: raw
            .get("version")
            .and_then(|value| clean_text(value, MAX_VERSION_LENGTH)),
        action: raw
            .get("action")
            .and_then(Value::as_str)
            .and_then(UsageAction::parse),
        duration_seconds: normalize_duration(raw.get("durationSeconds")),
    })
}

/// Constrói um evento com `ts` a partir do epoch ms informado.
pub fn build_usage_event_at(
    kind: UsageEventType,
    input: UsageEventInput,
    time_ms: i64,
) -> UsageEvent {
    UsageEvent {
        ts: format_iso_utc_ms(time_ms),
        kind,
        session_id: input
            .session_id
            .as_deref()
            .and_then(|value| clean_string(value, MAX_ID_LENGTH)),
        page: input.page,
        app_id: input
            .app_id
            .as_deref()
            .and_then(|value| clean_string(value, MAX_ID_LENGTH)),
        name: input
            .name
            .as_deref()
            .and_then(|value| clean_string(value, MAX_NAME_LENGTH)),
        game_id: input
            .game_id
            .as_deref()
            .and_then(|value| clean_string(value, MAX_ID_LENGTH)),
        version: input
            .version
            .as_deref()
            .and_then(|value| clean_string(value, MAX_VERSION_LENGTH)),
        action: input.action,
        duration_seconds: input
            .duration_seconds
            .map(|seconds| seconds.min(MAX_DURATION_SECONDS)),
    }
}

// ── Retenção, poda e escrita ──────────────────────────────────────────────

/// Chave de corte: mantém os últimos `retention_days` dias, hoje incluso.
pub fn retention_cutoff_key(reference: LocalDateTime, retention_days: u32) -> String {
    let days = i64::from(normalize_retention_days(retention_days));
    reference.add_days(-(days - 1)).date_key()
}

/// Poda arquivos do registro mais antigos que a retenção.
/// Só apaga nomes que casam `usage-AAAA-MM-DD.jsonl` — nunca `kolnd-hub.log`.
pub fn prune_usage_files(dir: &Path, reference: LocalDateTime, retention_days: u32) -> usize {
    let cutoff = retention_cutoff_key(reference, retention_days);
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !is_usage_file_name(name) {
            continue;
        }
        let Some(day_key) = name.get(6..16) else {
            continue;
        };
        if day_key >= cutoff.as_str() {
            continue;
        }
        if fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Estado de execução do registro (último dia podado e aviso de tamanho).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UsageLogRuntime {
    pub last_pruned_day_key: Option<String>,
    pub size_guard_warned_day_key: Option<String>,
}

/// Anexa um evento ao arquivo do dia local. Best-effort: nunca panica.
/// Devolve `true` quando a linha foi gravada.
pub fn append_usage_event_in(
    dir: &Path,
    event: &UsageEvent,
    now: LocalDateTime,
    prefs: UsageLogPrefs,
    runtime: &mut UsageLogRuntime,
) -> bool {
    if !prefs.enabled {
        return false;
    }
    let Ok(value) = serde_json::to_value(event) else {
        return false;
    };
    let Some(normalized) = normalize_usage_event_value(&value) else {
        return false;
    };
    let retention_days = normalize_retention_days(prefs.retention_days);
    let today_key = now.date_key();

    let result = (|| -> io::Result<bool> {
        fs::create_dir_all(dir)?;

        // A poda roda na troca de dia (ou na primeira gravação da sessão).
        if runtime.last_pruned_day_key.as_deref() != Some(today_key.as_str()) {
            prune_usage_files(dir, now, retention_days);
            runtime.last_pruned_day_key = Some(today_key.clone());
        }

        let file = usage_file_path(dir, &today_key);
        let size = fs::metadata(&file).map(|meta| meta.len()).unwrap_or(0);
        if size >= USAGE_MAX_FILE_BYTES {
            if runtime.size_guard_warned_day_key.as_deref() != Some(today_key.as_str()) {
                runtime.size_guard_warned_day_key = Some(today_key.clone());
                logger::warn(
                    "usageLog",
                    &format!(
                        "arquivo do dia atingiu {USAGE_MAX_FILE_BYTES} bytes; registro pausado até amanhã"
                    ),
                );
            }
            return Ok(false);
        }

        let line = format!(
            "{}\n",
            serde_json::to_string(&normalized).map_err(io::Error::other)?
        );
        let mut file_handle = OpenOptions::new().create(true).append(true).open(&file)?;
        file_handle.write_all(line.as_bytes())?;
        file_handle.flush()?;
        Ok(true)
    })();

    match result {
        Ok(wrote) => wrote,
        Err(err) => {
            // Falha de disco NUNCA derruba o app: registra e segue sem o evento.
            logger::error(
                "usageLog",
                &format!("Falha ao gravar o registro de uso: {err}"),
            );
            false
        }
    }
}

// ── Leitura, resumo, CSV e exportação ─────────────────────────────────────

fn normalized_limit(limit: Option<usize>) -> usize {
    match limit {
        Some(value) => value.clamp(1, USAGE_READ_MAX_LIMIT),
        None => USAGE_READ_DEFAULT_LIMIT,
    }
}

/// Lê os eventos do período (mais recente primeiro). Linhas malformadas são
/// ignoradas individualmente; diretório ausente/ilegível devolve lista vazia.
pub fn read_usage_events_in(dir: &Path, options: &UsageReadOptions) -> Vec<UsageEvent> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut events = Vec::new();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !is_usage_file_name(name) {
            continue;
        }
        let Some(day_key) = name.get(6..16) else {
            continue;
        };
        if let Some(from) = options.from.as_deref() {
            if day_key < from {
                continue;
            }
        }
        if let Some(to) = options.to.as_deref() {
            if day_key > to {
                continue;
            }
        }
        let Ok(text) = fs::read_to_string(entry.path()) else {
            continue;
        };
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let Some(event) = normalize_usage_event_value(&value) else {
                continue;
            };
            if let Some(kind) = options.kind {
                if event.kind != kind {
                    continue;
                }
            }
            if let Some(page) = options.page {
                if event.page != Some(page) {
                    continue;
                }
            }
            events.push(event);
        }
    }
    events.sort_by(|left, right| {
        let left_ms = parse_iso_timestamp_ms(&left.ts).unwrap_or(0);
        let right_ms = parse_iso_timestamp_ms(&right.ts).unwrap_or(0);
        right_ms.cmp(&left_ms)
    });
    events.truncate(normalized_limit(options.limit));
    events
}

fn bump_rank(
    map: &mut std::collections::HashMap<String, UsageRankItem>,
    id: &str,
    name: Option<&str>,
) {
    let entry = map.entry(id.to_owned()).or_insert_with(|| UsageRankItem {
        id: id.to_owned(),
        name: name.unwrap_or(id).to_owned(),
        launches: 0,
    });
    entry.launches += 1;
    if let Some(name) = name {
        entry.name = name.to_owned();
    }
}

fn sorted_rank(map: std::collections::HashMap<String, UsageRankItem>) -> Vec<UsageRankItem> {
    let mut items: Vec<UsageRankItem> = map.into_values().collect();
    items.sort_by(|left, right| {
        right
            .launches
            .cmp(&left.launches)
            .then_with(|| left.name.cmp(&right.name))
    });
    items
}

/// Resumo agregado dos eventos recebidos. Função pura.
pub fn summarize_usage(events: &[UsageEvent]) -> UsageSummary {
    let mut total_sessions = 0u64;
    let mut total_seconds = 0u64;
    let mut by_day: std::collections::BTreeMap<String, (u64, u64)> =
        std::collections::BTreeMap::new();
    let mut apps = std::collections::HashMap::new();
    let mut games = std::collections::HashMap::new();
    let mut page_views = UsagePageViews::default();

    for event in events {
        let Some(ms) = parse_iso_timestamp_ms(&event.ts) else {
            continue;
        };
        let day_key = utc_date_key_from_ms(ms);
        let day = by_day.entry(day_key).or_insert((0, 0));
        day.0 += 1;
        match event.kind {
            UsageEventType::SessionStart => total_sessions += 1,
            UsageEventType::SessionEnd => {
                if let Some(seconds) = event.duration_seconds {
                    total_seconds += seconds;
                    day.1 += seconds;
                }
            }
            UsageEventType::PageView => {
                if let Some(page) = event.page {
                    page_views.increment(page);
                }
            }
            UsageEventType::AppLaunch => {
                if let Some(id) = event.app_id.as_deref() {
                    bump_rank(&mut apps, id, event.name.as_deref());
                }
            }
            UsageEventType::GameLaunch => {
                if let Some(id) = event.game_id.as_deref() {
                    bump_rank(&mut games, id, event.name.as_deref());
                }
            }
            UsageEventType::AppStop | UsageEventType::Action => {}
        }
    }

    let mut days: Vec<UsageSummaryDay> = by_day
        .into_iter()
        .map(|(date, (events, seconds))| UsageSummaryDay {
            date,
            events,
            seconds,
        })
        .collect();
    days.reverse();

    UsageSummary {
        total_sessions,
        total_seconds,
        by_day: days,
        top_apps: sorted_rank(apps),
        top_games: sorted_rank(games),
        page_views,
    }
}

/// Apaga todos os arquivos do registro de uso (só `usage-*.jsonl`).
pub fn clear_usage_files_in(dir: &Path) -> ClearUsageResult {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return ClearUsageResult {
                success: true,
                removed: 0,
                error: None,
            };
        }
        Err(err) => {
            logger::error(
                "usageLog",
                &format!("Falha ao limpar o registro de uso: {err}"),
            );
            return ClearUsageResult {
                success: false,
                removed: 0,
                error: Some("Não foi possível limpar o registro de uso.".to_owned()),
            };
        }
    };
    let mut removed = 0u64;
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !is_usage_file_name(name) {
            continue;
        }
        if fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    ClearUsageResult {
        success: true,
        removed,
        error: None,
    }
}

fn csv_cell(value: Option<&str>) -> String {
    let Some(text) = value else {
        return String::new();
    };
    if text.chars().any(|ch| matches!(ch, '"' | ',' | '\r' | '\n')) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_owned()
    }
}

const USAGE_CSV_HEADER: &str =
    "data_hora,tipo,sessao,pagina,app_id,nome,jogo_id,versao,acao,duracao_segundos";

/// Converte eventos em CSV (cabeçalho pt-BR, escape de `"`, `,` e quebras).
pub fn usage_to_csv(events: &[UsageEvent]) -> String {
    let mut lines = Vec::with_capacity(events.len() + 1);
    lines.push(USAGE_CSV_HEADER.to_owned());
    for event in events {
        let duration = event.duration_seconds.map(|value| value.to_string());
        let row = [
            csv_cell(Some(event.ts.as_str())),
            csv_cell(Some(event.kind.as_str())),
            csv_cell(event.session_id.as_deref()),
            csv_cell(event.page.map(UsagePage::as_str)),
            csv_cell(event.app_id.as_deref()),
            csv_cell(event.name.as_deref()),
            csv_cell(event.game_id.as_deref()),
            csv_cell(event.version.as_deref()),
            csv_cell(event.action.map(UsageAction::as_str)),
            csv_cell(duration.as_deref()),
        ]
        .join(",");
        lines.push(row);
    }
    format!("{}\r\n", lines.join("\r\n"))
}

/// Conteúdo do arquivo exportado (JSON formatado ou CSV).
pub fn export_usage_content(events: &[UsageEvent], format: UsageExportFormat) -> String {
    match format {
        UsageExportFormat::Json => {
            let body = serde_json::to_string_pretty(events).unwrap_or_else(|_| "[]".to_owned());
            format!("{body}\n")
        }
        UsageExportFormat::Csv => usage_to_csv(events),
    }
}

/// Nome sugerido do arquivo exportado (`kolnd-hub-uso-AAAAMMDD.ext`).
pub fn default_export_name(format: UsageExportFormat, now: LocalDateTime) -> String {
    format!(
        "kolnd-hub-uso-{:04}{:02}{:02}.{}",
        now.year,
        now.month,
        now.day,
        format.extension()
    )
}

// ── Serviço gerenciado (estado + preferências + arquivos) ─────────────────

/// Diretório de logs a partir de uma raiz de dados do app.
pub fn logs_dir_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join("logs")
}

/// `%APPDATA%\kolnd-hub\logs` (best-effort; `None` quando `%APPDATA%` falta).
pub fn default_logs_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(logs_dir_in(Path::new(&appdata)))
}

/// Identificador opaco de sessão (sem dado pessoal: epoch + contador).
pub fn generate_session_id(time_ms: i64) -> String {
    let counter = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("s{time_ms:x}-{counter:x}")
}

struct ServiceState {
    prefs: UsageLogPrefs,
    runtime: UsageLogRuntime,
}

/// Serviço do registro de uso local (gerenciado pelo Tauri).
pub struct UsageLogService {
    dir: Option<PathBuf>,
    state: Mutex<ServiceState>,
}

impl UsageLogService {
    pub fn new(dir: Option<PathBuf>, prefs: UsageLogPrefs) -> Self {
        Self {
            dir,
            state: Mutex::new(ServiceState {
                prefs: prefs.normalized(),
                runtime: UsageLogRuntime::default(),
            }),
        }
    }

    /// Serviço padrão em `%APPDATA%\kolnd-hub\logs`; sem `%APPDATA%`, só memória.
    pub fn open_default(prefs: UsageLogPrefs) -> Self {
        Self::new(default_logs_dir(), prefs)
    }

    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, ServiceState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn prefs(&self) -> UsageLogPrefs {
        self.lock().prefs.clone()
    }

    pub fn set_prefs(&self, prefs: UsageLogPrefs) {
        self.lock().prefs = prefs.normalized();
    }

    fn append_locked(&self, dir: &Path, event: &UsageEvent, now: LocalDateTime) -> bool {
        let mut guard = self.lock();
        let prefs = guard.prefs.clone();
        let mut runtime = std::mem::take(&mut guard.runtime);
        let wrote = append_usage_event_in(dir, event, now, prefs, &mut runtime);
        guard.runtime = runtime;
        wrote
    }

    /// Registra um evento construído agora (best-effort).
    pub fn record(&self, kind: UsageEventType, input: UsageEventInput) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let now = LocalDateTime::now();
        let event = build_usage_event_at(kind, input, now_ms());
        self.append_locked(&dir, &event, now)
    }

    /// Registra um evento com data/hora local fixa (usado nos testes).
    pub fn record_at(
        &self,
        kind: UsageEventType,
        input: UsageEventInput,
        now: LocalDateTime,
    ) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let event = build_usage_event_at(kind, input, now.unix_ms_utc());
        self.append_locked(&dir, &event, now)
    }

    /// Anexa um evento já construído (validado na gravação).
    pub fn append_event(&self, event: &UsageEvent) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let now = LocalDateTime::now();
        self.append_locked(&dir, event, now)
    }

    pub fn read(&self, options: &UsageReadOptions) -> Vec<UsageEvent> {
        let Some(dir) = self.dir.as_deref() else {
            return Vec::new();
        };
        read_usage_events_in(dir, options)
    }

    pub fn summary(&self, options: &UsageReadOptions) -> UsageSummary {
        summarize_usage(&self.read(options))
    }

    pub fn clear(&self) -> ClearUsageResult {
        let Some(dir) = self.dir.as_deref() else {
            return ClearUsageResult {
                success: true,
                removed: 0,
                error: None,
            };
        };
        let result = clear_usage_files_in(dir);
        if result.success {
            let mut guard = self.lock();
            guard.runtime = UsageLogRuntime::default();
        }
        result
    }

    /// Conteúdo completo para exportação (até o limite máximo de leitura).
    pub fn export(&self, format: UsageExportFormat) -> String {
        let events = self.read(&UsageReadOptions {
            limit: Some(USAGE_READ_MAX_LIMIT),
            ..UsageReadOptions::default()
        });
        export_usage_content(&events, format)
    }
}

// ── Sessão do Hub ─────────────────────────────────────────────────────────

/// Sessão do Hub para os eventos `session-start`/`session-end`.
pub struct UsageSession {
    id: String,
    started_ms: i64,
    ended: AtomicBool,
}

impl UsageSession {
    /// Inicia a sessão e registra `session-start` (best-effort).
    pub fn start(service: &UsageLogService, version: &str) -> Self {
        let started_ms = now_ms();
        let id = generate_session_id(started_ms);
        let session = Self {
            id: id.clone(),
            started_ms,
            ended: AtomicBool::new(false),
        };
        service.record(
            UsageEventType::SessionStart,
            UsageEventInput {
                session_id: Some(id),
                version: Some(version.to_owned()),
                ..UsageEventInput::default()
            },
        );
        session
    }

    /// Encerra a sessão uma única vez e registra `session-end` (best-effort).
    pub fn end(&self, service: &UsageLogService) {
        if self.ended.swap(true, Ordering::AcqRel) {
            return;
        }
        let elapsed = now_ms().saturating_sub(self.started_ms).max(0);
        let duration_seconds = u64::try_from(elapsed / 1_000).unwrap_or(0);
        service.record(
            UsageEventType::SessionEnd,
            UsageEventInput {
                session_id: Some(self.id.clone()),
                duration_seconds: Some(duration_seconds),
                ..UsageEventInput::default()
            },
        );
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn started_ms(&self) -> i64 {
        self.started_ms
    }
}

// Testes co-localizados (normalização, retenção, poda, guarda de tamanho, leitura, CSV).
#[cfg(test)]
#[path = "usage_log.test.rs"]
mod tests;
