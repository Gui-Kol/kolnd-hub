//! Contrato e normalização do Organizador (paridade com
//! `kolnd-hub/src/shared/organizador.ts`).
//!
//! Este módulo é deliberadamente puro: tipos, limites, normalizadores e
//! helpers de negócio (ordem densa, move com concorrência otimista, MIT,
//! taxa de conclusão). Persistência, relógio, geração de ids e efeitos ficam
//! em `store.rs`, `domain.rs` e `ipc.rs`.
//!
//! A normalização é tolerante na leitura (um `organizador.json` editado à mão
//! nunca derruba o app) e rígida na escrita: ids pendurados são limpos,
//! listas são limitadas e ordens voltam a ser densas (0..n-1).
//!
//! Sem telemetria: os dados vivem apenas no disco local do usuário.

#![allow(dead_code)]

use crate::store_schema::parse_iso_timestamp_ms;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

pub mod domain;
pub mod ipc;
pub mod store;

// ── Limites (espelham `ORGANIZER_LIMITS` do Electron) ──────────────────────

pub const ORGANIZER_LIMITS_TAREFAS: usize = 2_000;
pub const ORGANIZER_LIMITS_FRENTES: usize = 100;
pub const ORGANIZER_LIMITS_MARCOS: usize = 100;
pub const ORGANIZER_LIMITS_PLANOS: usize = 60;
pub const ORGANIZER_LIMITS_REVISOES_DIARIAS: usize = 60;
pub const ORGANIZER_LIMITS_REVISOES_SEMANAIS: usize = 12;
pub const ORGANIZER_LIMITS_BLOCOS_POR_PLANO: usize = 24;
pub const ORGANIZER_LIMITS_TITULO: usize = 160;
pub const ORGANIZER_LIMITS_DESCRICAO: usize = 4_000;
pub const ORGANIZER_LIMITS_NOME_FRENTE: usize = 120;
pub const ORGANIZER_LIMITS_ID: usize = 100;
pub const ORGANIZER_LIMITS_TIMESTAMP: usize = 40;
pub const ORGANIZER_LIMITS_TAGS: usize = 8;
pub const ORGANIZER_LIMITS_TAG: usize = 24;
pub const ORGANIZER_LIMITS_GARGALOS: usize = 12;
pub const ORGANIZER_LIMITS_GARGALO: usize = 240;
pub const ORGANIZER_LIMITS_OBSERVACOES: usize = 4_000;
pub const ORGANIZER_LIMITS_REVISAO_POR_FRENTE: usize = 100;
pub const ORGANIZER_LIMITS_STALE_DIAS: u64 = 7;
pub const ORGANIZER_LIMITS_DIAS_PARADA: usize = 365_000;

pub const EMPTY_TIMESTAMP: &str = "1970-01-01T00:00:00.000Z";
pub const STALE_MS: i64 = (ORGANIZER_LIMITS_STALE_DIAS as i64) * 24 * 60 * 60 * 1_000;

// ── Enums do contrato ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrganizerListId {
    Backlog,
    Executando,
    Pronto,
    Finalizado,
}

impl OrganizerListId {
    pub const ALL: [Self; 4] = [
        Self::Backlog,
        Self::Executando,
        Self::Pronto,
        Self::Finalizado,
    ];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "backlog" => Some(Self::Backlog),
            "executando" => Some(Self::Executando),
            "pronto" => Some(Self::Pronto),
            "finalizado" => Some(Self::Finalizado),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::Executando => "executando",
            Self::Pronto => "pronto",
            Self::Finalizado => "finalizado",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrganizerSource {
    Manual,
    Absolem,
}

impl OrganizerSource {
    pub const ALLOWED: [&'static str; 2] = ["manual", "absolem"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "manual" => Some(Self::Manual),
            "absolem" => Some(Self::Absolem),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrganizerPriority {
    Baixa,
    Media,
    Alta,
    Critica,
}

impl OrganizerPriority {
    pub const ALLOWED: [&'static str; 4] = ["baixa", "media", "alta", "critica"];
    pub const ALL: [Self; 4] = [Self::Baixa, Self::Media, Self::Alta, Self::Critica];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "baixa" => Some(Self::Baixa),
            "media" => Some(Self::Media),
            "alta" => Some(Self::Alta),
            "critica" => Some(Self::Critica),
            _ => None,
        }
    }

    pub fn weight(self) -> u8 {
        match self {
            Self::Baixa => 0,
            Self::Media => 1,
            Self::Alta => 2,
            Self::Critica => 3,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrenteKind {
    Trabalho,
    Projeto,
    Pessoal,
    Lazer,
}

impl FrenteKind {
    pub const ALLOWED: [&'static str; 4] = ["trabalho", "projeto", "pessoal", "lazer"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "trabalho" => Some(Self::Trabalho),
            "projeto" => Some(Self::Projeto),
            "pessoal" => Some(Self::Pessoal),
            "lazer" => Some(Self::Lazer),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MilestoneStatus {
    Aberto,
    Concluido,
    Congelado,
}

impl MilestoneStatus {
    pub const ALLOWED: [&'static str; 3] = ["aberto", "concluido", "congelado"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "aberto" => Some(Self::Aberto),
            "concluido" => Some(Self::Concluido),
            "congelado" => Some(Self::Congelado),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TimeBlockKind {
    Foco,
    Compromisso,
    Pessoal,
    Respiro,
    Lazer,
}

impl TimeBlockKind {
    pub const ALLOWED: [&'static str; 5] = ["foco", "compromisso", "pessoal", "respiro", "lazer"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "foco" => Some(Self::Foco),
            "compromisso" => Some(Self::Compromisso),
            "pessoal" => Some(Self::Pessoal),
            "respiro" => Some(Self::Respiro),
            "lazer" => Some(Self::Lazer),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StaleDecision {
    Executar,
    Agendar,
    Congelar,
}

impl StaleDecision {
    pub const ALLOWED: [&'static str; 3] = ["executar", "agendar", "congelar"];

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "executar" => Some(Self::Executar),
            "agendar" => Some(Self::Agendar),
            "congelar" => Some(Self::Congelar),
            _ => None,
        }
    }
}

// ── Tipos persistidos/transportados (camelCase no JSON) ────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerFrente {
    pub id: String,
    pub nome: String,
    pub kind: FrenteKind,
    pub ativa: bool,
    pub wip_limit: Option<u32>,
    pub cor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerMilestone {
    pub id: String,
    pub frente_id: String,
    pub titulo: String,
    pub status: MilestoneStatus,
    pub alvo_em: Option<String>,
    pub criado_em: String,
    pub atualizado_em: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerTask {
    pub id: String,
    pub titulo: String,
    pub descricao: String,
    pub lista: OrganizerListId,
    pub ordem: u32,
    pub frente_id: String,
    pub prioridade: OrganizerPriority,
    pub milestone_id: Option<String>,
    pub prazo_em: Option<String>,
    pub tags: Vec<String>,
    pub origem: OrganizerSource,
    pub versao: u32,
    pub movida_em: String,
    pub criada_em: String,
    pub atualizada_em: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeBlock {
    pub id: String,
    pub data: String,
    pub inicio: String,
    pub fim: String,
    pub tipo: TimeBlockKind,
    pub titulo: String,
    pub task_id: Option<String>,
    pub frente_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerDailyPlan {
    pub data: String,
    pub blocos: Vec<TimeBlock>,
    pub mit_task_id: Option<String>,
    pub criado_em: String,
    pub atualizado_em: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerDailyReview {
    pub data: String,
    pub planejadas: u32,
    pub concluidas: u32,
    pub taxa_conclusao: f64,
    pub gargalos: Vec<String>,
    pub mit_proximo_dia_task_id: Option<String>,
    pub observacoes: String,
    pub criado_em: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerWeeklyReviewFront {
    pub frente_id: String,
    pub concluidas: u32,
    pub abertas: u32,
    pub marcos_abertos: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerWeeklyStaleTask {
    pub task_id: String,
    pub dias_parada: u32,
    pub decisao: Option<StaleDecision>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerWeeklyReview {
    pub semana_inicio: String,
    pub por_frente: Vec<OrganizerWeeklyReviewFront>,
    pub tarefas_travadas: Vec<OrganizerWeeklyStaleTask>,
    pub criado_em: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OrganizerReviews {
    pub revisoes_diarias: Vec<OrganizerDailyReview>,
    pub revisoes_semanais: Vec<OrganizerWeeklyReview>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizerState {
    pub tarefas: Vec<OrganizerTask>,
    pub frentes: Vec<OrganizerFrente>,
    pub marcos: Vec<OrganizerMilestone>,
    pub planos: Vec<OrganizerDailyPlan>,
    pub revisoes_diarias: Vec<OrganizerDailyReview>,
    pub revisoes_semanais: Vec<OrganizerWeeklyReview>,
}

// ── Helpers de leitura/normalização ───────────────────────────────────────

fn normalize_id_value(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    let id = raw.trim();
    if id.is_empty() || id.len() > ORGANIZER_LIMITS_ID {
        None
    } else {
        Some(id.to_owned())
    }
}

pub fn normalize_id_str(raw: &str) -> Option<String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > ORGANIZER_LIMITS_ID {
        None
    } else {
        Some(id.to_owned())
    }
}

fn normalize_required_text(value: &Value, max_len: usize) -> Option<String> {
    let raw = value.as_str()?;
    let text = raw.trim();
    if text.is_empty() || text.len() > max_len {
        None
    } else {
        Some(text.to_owned())
    }
}

fn normalize_optional_text(value: Option<&Value>, max_len: usize) -> String {
    let Some(raw) = value.and_then(Value::as_str) else {
        return String::new();
    };
    let trimmed = raw.trim();
    trimmed.chars().take(max_len).collect()
}

fn normalize_nullable_id(map: &Map<String, Value>, key: &str) -> Option<String> {
    match map.get(key) {
        None | Some(Value::Null) => None,
        Some(value) => normalize_id_value(value),
    }
}

fn normalize_timestamp(value: Option<&Value>) -> String {
    let Some(raw) = value.and_then(Value::as_str) else {
        return EMPTY_TIMESTAMP.to_owned();
    };
    let timestamp = raw.trim();
    if timestamp.is_empty()
        || timestamp.len() > ORGANIZER_LIMITS_TIMESTAMP
        || parse_iso_timestamp_ms(timestamp).is_none()
    {
        return EMPTY_TIMESTAMP.to_owned();
    }
    timestamp.to_owned()
}

fn parse_digits(bytes: &[u8], start: usize, len: usize) -> Option<i64> {
    let slice = bytes.get(start..start + len)?;
    let mut value = 0i64;
    for byte in slice {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(byte - b'0');
    }
    Some(value)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Só aceita datas civis reais (`YYYY-MM-DD`), evitando rolagem de 31/02.
/// Anos 0000–0099 são recusados para casar com o `Date.UTC` do JavaScript.
pub fn is_organizer_date_str(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let Some(year) = parse_digits(bytes, 0, 4) else {
        return false;
    };
    let Some(month) = parse_digits(bytes, 5, 2) else {
        return false;
    };
    let Some(day) = parse_digits(bytes, 8, 2) else {
        return false;
    };
    if year < 100 || !(1..=12).contains(&month) {
        return false;
    }
    day >= 1 && day <= days_in_month(year, month)
}

pub fn is_organizer_date(value: &Value) -> bool {
    value.as_str().is_some_and(is_organizer_date_str)
}

fn normalize_date(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(raw)) if is_organizer_date_str(raw) => Some(raw.clone()),
        _ => None,
    }
}

fn normalize_count(value: &Value, maximum: usize) -> Option<u32> {
    let count = value.as_u64()?;
    if count <= maximum as u64 {
        u32::try_from(count).ok()
    } else {
        None
    }
}

fn normalize_ordem(value: Option<&Value>) -> u32 {
    let Some(number) = value.and_then(Value::as_f64) else {
        return 0;
    };
    if !number.is_finite() || number < 0.0 {
        return 0;
    }
    let floored = number.floor();
    if floored > f64::from(u32::MAX) {
        u32::MAX
    } else {
        floored as u32
    }
}

pub fn is_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit)
}

fn normalize_wip_limit(map: &Map<String, Value>) -> Option<u32> {
    let value = map.get("wipLimit")?;
    if value.is_null() {
        return None;
    }
    let limit = value.as_u64()?;
    if limit > 0 && limit <= ORGANIZER_LIMITS_TAREFAS as u64 {
        u32::try_from(limit).ok()
    } else {
        None
    }
}

fn normalize_cor(map: &Map<String, Value>) -> Option<String> {
    let raw = map.get("cor")?.as_str()?.trim();
    if is_hex_color(raw) {
        Some(raw.to_owned())
    } else {
        None
    }
}

pub fn default_organizer_state() -> OrganizerState {
    // Apenas sementes editáveis do primeiro uso, não um cadastro fixo.
    let frente = |id: &str, nome: &str, kind: FrenteKind| OrganizerFrente {
        id: id.to_owned(),
        nome: nome.to_owned(),
        kind,
        ativa: true,
        wip_limit: None,
        cor: None,
    };
    OrganizerState {
        tarefas: Vec::new(),
        frentes: vec![
            frente("frente-trabalho", "NTT DATA", FrenteKind::Trabalho),
            frente("frente-projetos", "Projetos paralelos", FrenteKind::Projeto),
            frente("frente-pessoal", "Pessoal", FrenteKind::Pessoal),
            frente("frente-lazer", "Lazer", FrenteKind::Lazer),
        ],
        marcos: Vec::new(),
        planos: Vec::new(),
        revisoes_diarias: Vec::new(),
        revisoes_semanais: Vec::new(),
    }
}

pub fn normalize_organizer_frente(input: &Value) -> Option<OrganizerFrente> {
    let raw = input.as_object()?;
    let id = normalize_id_value(raw.get("id")?)?;
    let nome = normalize_required_text(raw.get("nome")?, ORGANIZER_LIMITS_NOME_FRENTE)?;
    let kind = raw
        .get("kind")
        .and_then(Value::as_str)
        .and_then(FrenteKind::parse)
        .unwrap_or(FrenteKind::Pessoal);
    let ativa = raw.get("ativa").and_then(Value::as_bool) != Some(false);
    Some(OrganizerFrente {
        id,
        nome,
        kind,
        ativa,
        wip_limit: normalize_wip_limit(raw),
        cor: normalize_cor(raw),
    })
}

pub fn normalize_organizer_frentes(input: &Value) -> Vec<OrganizerFrente> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for item in items {
        let Some(frente) = normalize_organizer_frente(item) else {
            continue;
        };
        if !seen.insert(frente.id.clone()) {
            continue;
        }
        output.push(frente);
        if output.len() >= ORGANIZER_LIMITS_FRENTES {
            break;
        }
    }
    output
}

pub fn normalize_organizer_milestone(input: &Value) -> Option<OrganizerMilestone> {
    let raw = input.as_object()?;
    let id = normalize_id_value(raw.get("id")?)?;
    let frente_id = normalize_id_value(raw.get("frenteId")?)?;
    let titulo = normalize_required_text(raw.get("titulo")?, ORGANIZER_LIMITS_TITULO)?;
    let status = raw
        .get("status")
        .and_then(Value::as_str)
        .and_then(MilestoneStatus::parse)
        .unwrap_or(MilestoneStatus::Aberto);
    Some(OrganizerMilestone {
        id,
        frente_id,
        titulo,
        status,
        alvo_em: normalize_date(raw.get("alvoEm")),
        criado_em: normalize_timestamp(raw.get("criadoEm")),
        atualizado_em: normalize_timestamp(raw.get("atualizadoEm")),
    })
}

pub fn normalize_organizer_milestones(input: &Value) -> Vec<OrganizerMilestone> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for item in items {
        let Some(milestone) = normalize_organizer_milestone(item) else {
            continue;
        };
        if !seen.insert(milestone.id.clone()) {
            continue;
        }
        output.push(milestone);
        if output.len() >= ORGANIZER_LIMITS_MARCOS {
            break;
        }
    }
    output
}

pub fn normalize_tags_value(input: &Value) -> Vec<String> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for item in items {
        let Some(tag) = normalize_required_text(item, ORGANIZER_LIMITS_TAG) else {
            continue;
        };
        let key = tag.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        output.push(tag);
        if output.len() >= ORGANIZER_LIMITS_TAGS {
            break;
        }
    }
    output
}

pub fn normalize_tags_strings(tags: &[String]) -> Vec<String> {
    let values: Vec<Value> = tags.iter().cloned().map(Value::String).collect();
    normalize_tags_value(&Value::Array(values))
}

pub fn normalize_organizer_task(input: &Value) -> Option<OrganizerTask> {
    let raw = input.as_object()?;
    let id = normalize_id_value(raw.get("id")?)?;
    let titulo = normalize_required_text(raw.get("titulo")?, ORGANIZER_LIMITS_TITULO)?;
    let frente_id = normalize_id_value(raw.get("frenteId")?)?;
    let lista = raw
        .get("lista")
        .and_then(Value::as_str)
        .and_then(OrganizerListId::parse)
        .unwrap_or(OrganizerListId::Backlog);
    let prioridade = raw
        .get("prioridade")
        .and_then(Value::as_str)
        .and_then(OrganizerPriority::parse)
        .unwrap_or(OrganizerPriority::Media);
    let origem = raw
        .get("origem")
        .and_then(Value::as_str)
        .and_then(OrganizerSource::parse)
        .unwrap_or(OrganizerSource::Manual);
    let versao = raw
        .get("versao")
        .and_then(Value::as_u64)
        .filter(|value| *value > 0)
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(1);
    Some(OrganizerTask {
        id,
        titulo,
        descricao: normalize_optional_text(raw.get("descricao"), ORGANIZER_LIMITS_DESCRICAO),
        lista,
        ordem: normalize_ordem(raw.get("ordem")),
        frente_id,
        prioridade,
        milestone_id: normalize_nullable_id(raw, "milestoneId"),
        prazo_em: normalize_date(raw.get("prazoEm")),
        tags: raw
            .get("tags")
            .map(normalize_tags_value)
            .unwrap_or_default(),
        origem,
        versao,
        movida_em: normalize_timestamp(raw.get("movidaEm")),
        criada_em: normalize_timestamp(raw.get("criadaEm")),
        atualizada_em: normalize_timestamp(raw.get("atualizadaEm")),
    })
}

/// Renumera uma lista sem mutar a entrada: a posição original desempata
/// ordens duplicadas, tornando a recuperação determinística.
pub fn normalize_orders(tasks: &[OrganizerTask], lista: OrganizerListId) -> Vec<OrganizerTask> {
    let mut indexed: Vec<(usize, &OrganizerTask)> = tasks
        .iter()
        .enumerate()
        .filter(|(_, task)| task.lista == lista)
        .collect();
    indexed.sort_by(|(left_index, left), (right_index, right)| {
        left.ordem
            .cmp(&right.ordem)
            .then(left_index.cmp(right_index))
    });
    let mut orders: HashMap<&str, u32> = HashMap::new();
    for (ordem, (_, task)) in indexed.into_iter().enumerate() {
        orders.insert(task.id.as_str(), ordem as u32);
    }
    tasks
        .iter()
        .map(|task| {
            if task.lista == lista {
                if let Some(&ordem) = orders.get(task.id.as_str()) {
                    let mut updated = task.clone();
                    updated.ordem = ordem;
                    return updated;
                }
            }
            task.clone()
        })
        .collect()
}

pub fn normalize_all_orders(tasks: Vec<OrganizerTask>) -> Vec<OrganizerTask> {
    OrganizerListId::ALL
        .into_iter()
        .fold(tasks, |output, lista| normalize_orders(&output, lista))
}

pub fn normalize_organizer_tasks(input: &Value) -> Vec<OrganizerTask> {
    let Some(items) = input.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for item in items {
        let Some(task) = normalize_organizer_task(item) else {
            continue;
        };
        if !seen.insert(task.id.clone()) {
            continue;
        }
        output.push(task);
        if output.len() >= ORGANIZER_LIMITS_TAREFAS {
            break;
        }
    }
    normalize_all_orders(output)
}

pub fn next_order(tasks: &[OrganizerTask], lista: OrganizerListId) -> u32 {
    let count = tasks.iter().filter(|task| task.lista == lista).count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

pub const MSG_TASK_CONFLICT: &str =
    "A tarefa foi alterada por outra sessão. Recarregue e tente novamente.";

/// Move com concorrência otimista e devolve um novo vetor. Timestamps são
/// aplicados pelo domínio, que possui o relógio; este helper continua puro.
pub fn move_task(
    tasks: &[OrganizerTask],
    task_id: &str,
    para_lista: OrganizerListId,
    para_indice: usize,
    versao_esperada: u32,
) -> Result<Vec<OrganizerTask>, String> {
    if versao_esperada == 0 {
        return Err("Versão esperada inválida.".to_owned());
    }
    let normalized = normalize_all_orders(tasks.to_vec());
    let current = normalized
        .iter()
        .find(|task| task.id == task_id)
        .cloned()
        .ok_or_else(|| "Tarefa não encontrada.".to_owned())?;
    if current.versao != versao_esperada {
        return Err(MSG_TASK_CONFLICT.to_owned());
    }

    let remaining: Vec<OrganizerTask> = normalized
        .into_iter()
        .filter(|task| task.id != task_id)
        .collect();
    let mut destination: Vec<OrganizerTask> = remaining
        .iter()
        .filter(|task| task.lista == para_lista)
        .cloned()
        .collect();
    destination.sort_by(|left, right| left.ordem.cmp(&right.ordem).then(left.id.cmp(&right.id)));
    if para_indice > destination.len() {
        return Err("Índice de destino inválido.".to_owned());
    }

    let mut moved = current;
    moved.lista = para_lista;
    moved.versao = moved.versao.saturating_add(1);
    destination.insert(para_indice, moved);
    let repositioned: Vec<OrganizerTask> = destination
        .into_iter()
        .enumerate()
        .map(|(ordem, mut task)| {
            task.ordem = ordem as u32;
            task
        })
        .collect();
    let without_destination: Vec<OrganizerTask> = remaining
        .into_iter()
        .filter(|task| task.lista != para_lista)
        .collect();
    let mut combined = without_destination;
    combined.extend(repositioned);
    Ok(normalize_all_orders(combined))
}

pub fn is_stale(task: &OrganizerTask, now_ms: i64) -> bool {
    let Some(moved_at) = parse_iso_timestamp_ms(&task.movida_em) else {
        return false;
    };
    now_ms - moved_at > STALE_MS
}

pub fn completion_rate(planejadas: f64, concluidas: f64) -> f64 {
    if !planejadas.is_finite() || !concluidas.is_finite() || planejadas <= 0.0 || concluidas <= 0.0
    {
        return 0.0;
    }
    (concluidas / planejadas).min(1.0)
}

/// Escolhe o MIT sem depender da ordem de entrada nem de relógio/aleatório.
pub fn pick_mit(
    tasks: &[OrganizerTask],
    frentes: &[OrganizerFrente],
    marcos: &[OrganizerMilestone],
) -> Option<OrganizerTask> {
    let active_fronts: HashSet<&str> = frentes
        .iter()
        .filter(|frente| frente.ativa)
        .map(|frente| frente.id.as_str())
        .collect();
    let open_milestones: HashSet<&str> = marcos
        .iter()
        .filter(|marco| marco.status == MilestoneStatus::Aberto)
        .map(|marco| marco.id.as_str())
        .collect();
    let mut candidates: Vec<OrganizerTask> = tasks
        .iter()
        .filter(|task| {
            task.lista != OrganizerListId::Finalizado
                && active_fronts.contains(task.frente_id.as_str())
        })
        .cloned()
        .collect();
    candidates.sort_by(|left, right| {
        right
            .prioridade
            .weight()
            .cmp(&left.prioridade.weight())
            .then_with(|| {
                let left_open = left
                    .milestone_id
                    .as_deref()
                    .is_some_and(|id| open_milestones.contains(id));
                let right_open = right
                    .milestone_id
                    .as_deref()
                    .is_some_and(|id| open_milestones.contains(id));
                right_open.cmp(&left_open)
            })
            .then_with(|| {
                let left_deadline = left.prazo_em.as_deref().unwrap_or("9999-12-31");
                let right_deadline = right.prazo_em.as_deref().unwrap_or("9999-12-31");
                left_deadline
                    .cmp(right_deadline)
                    .then_with(|| left.id.cmp(&right.id))
            })
    });
    candidates.into_iter().next()
}

fn normalize_time(value: &str) -> Option<i32> {
    let bytes = value.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return None;
    }
    let hours = parse_digits(bytes, 0, 2)?;
    let minutes = parse_digits(bytes, 3, 2)?;
    if hours > 23 || minutes > 59 {
        return None;
    }
    i32::try_from(hours * 60 + minutes).ok()
}

fn normalize_time_block(input: &Value, data: &str) -> Option<TimeBlock> {
    let raw = input.as_object()?;
    let id = normalize_id_value(raw.get("id")?)?;
    let titulo = normalize_required_text(raw.get("titulo")?, ORGANIZER_LIMITS_TITULO)?;
    if raw.get("data").and_then(Value::as_str) != Some(data) {
        return None;
    }
    let inicio = raw.get("inicio").and_then(Value::as_str).unwrap_or("");
    let fim = raw.get("fim").and_then(Value::as_str).unwrap_or("");
    let start = normalize_time(inicio)?;
    let end = normalize_time(fim)?;
    if start >= end {
        return None;
    }
    let tipo = raw
        .get("tipo")
        .and_then(Value::as_str)
        .and_then(TimeBlockKind::parse)?;
    Some(TimeBlock {
        id,
        data: data.to_owned(),
        inicio: inicio.to_owned(),
        fim: fim.to_owned(),
        tipo,
        titulo,
        task_id: normalize_nullable_id(raw, "taskId"),
        frente_id: normalize_nullable_id(raw, "frenteId"),
    })
}

pub fn normalize_organizer_plan(input: &Value) -> Option<OrganizerDailyPlan> {
    let raw = input.as_object()?;
    let data = normalize_date(raw.get("data"))?;
    let raw_blocos = raw.get("blocos")?.as_array()?;
    if raw_blocos.len() > ORGANIZER_LIMITS_BLOCOS_POR_PLANO {
        return None;
    }
    let mut blocos = Vec::new();
    let mut ids = HashSet::new();
    for item in raw_blocos {
        let block = normalize_time_block(item, &data)?;
        if !ids.insert(block.id.clone()) {
            return None;
        }
        blocos.push(block);
    }
    blocos.sort_by(|left, right| {
        left.inicio
            .cmp(&right.inicio)
            .then_with(|| left.id.cmp(&right.id))
    });
    for index in 1..blocos.len() {
        if blocos[index].inicio < blocos[index - 1].fim {
            return None;
        }
    }
    Some(OrganizerDailyPlan {
        data,
        blocos,
        mit_task_id: normalize_nullable_id(raw, "mitTaskId"),
        criado_em: normalize_timestamp(raw.get("criadoEm")),
        atualizado_em: normalize_timestamp(raw.get("atualizadoEm")),
    })
}

fn normalize_gargalos(input: Option<&Value>) -> Vec<String> {
    let Some(items) = input.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut output = Vec::new();
    for item in items {
        if let Some(text) = normalize_required_text(item, ORGANIZER_LIMITS_GARGALO) {
            output.push(text);
            if output.len() >= ORGANIZER_LIMITS_GARGALOS {
                break;
            }
        }
    }
    output
}

pub fn normalize_organizer_daily_review(input: &Value) -> Option<OrganizerDailyReview> {
    let raw = input.as_object()?;
    let data = normalize_date(raw.get("data"))?;
    let planejadas = normalize_count(raw.get("planejadas")?, ORGANIZER_LIMITS_TAREFAS)?;
    let concluidas = normalize_count(raw.get("concluidas")?, ORGANIZER_LIMITS_TAREFAS)?;
    Some(OrganizerDailyReview {
        data,
        planejadas,
        concluidas,
        // A taxa é derivada, nunca confiada ao payload, para manter 0..1.
        taxa_conclusao: completion_rate(f64::from(planejadas), f64::from(concluidas)),
        gargalos: normalize_gargalos(raw.get("gargalos")),
        mit_proximo_dia_task_id: normalize_nullable_id(raw, "mitProximoDiaTaskId"),
        observacoes: normalize_optional_text(raw.get("observacoes"), ORGANIZER_LIMITS_OBSERVACOES),
        criado_em: normalize_timestamp(raw.get("criadoEm")),
    })
}

pub fn normalize_organizer_weekly_review(input: &Value) -> Option<OrganizerWeeklyReview> {
    let raw = input.as_object()?;
    let semana_inicio = normalize_date(raw.get("semanaInicio"))?;
    let raw_por_frente = raw.get("porFrente")?.as_array()?;
    let raw_travadas = raw.get("tarefasTravadas")?.as_array()?;

    let mut por_frente = Vec::new();
    let mut front_ids = HashSet::new();
    for value in raw_por_frente
        .iter()
        .take(ORGANIZER_LIMITS_REVISAO_POR_FRENTE)
    {
        let Some(item) = value.as_object() else {
            continue;
        };
        let Some(frente_id) = item.get("frenteId").and_then(normalize_id_value) else {
            continue;
        };
        let Some(concluidas) = item
            .get("concluidas")
            .and_then(|value| normalize_count(value, ORGANIZER_LIMITS_TAREFAS))
        else {
            continue;
        };
        let Some(abertas) = item
            .get("abertas")
            .and_then(|value| normalize_count(value, ORGANIZER_LIMITS_TAREFAS))
        else {
            continue;
        };
        let Some(marcos_abertos) = item
            .get("marcosAbertos")
            .and_then(|value| normalize_count(value, ORGANIZER_LIMITS_MARCOS))
        else {
            continue;
        };
        if !front_ids.insert(frente_id.clone()) {
            continue;
        }
        por_frente.push(OrganizerWeeklyReviewFront {
            frente_id,
            concluidas,
            abertas,
            marcos_abertos,
        });
    }

    let mut tarefas_travadas = Vec::new();
    let mut task_ids = HashSet::new();
    for value in raw_travadas.iter().take(ORGANIZER_LIMITS_TAREFAS) {
        let Some(item) = value.as_object() else {
            continue;
        };
        let Some(task_id) = item.get("taskId").and_then(normalize_id_value) else {
            continue;
        };
        let Some(dias_parada) = item
            .get("diasParada")
            .and_then(|value| normalize_count(value, ORGANIZER_LIMITS_DIAS_PARADA))
        else {
            continue;
        };
        let decisao = match item.get("decisao") {
            Some(Value::Null) => None,
            Some(Value::String(raw)) => match StaleDecision::parse(raw) {
                Some(decisao) => Some(decisao),
                None => continue,
            },
            _ => continue,
        };
        if !task_ids.insert(task_id.clone()) {
            continue;
        }
        tarefas_travadas.push(OrganizerWeeklyStaleTask {
            task_id,
            dias_parada,
            decisao,
        });
    }

    Some(OrganizerWeeklyReview {
        semana_inicio,
        por_frente,
        tarefas_travadas,
        criado_em: normalize_timestamp(raw.get("criadoEm")),
    })
}

fn newest_by_key<T>(items: Vec<T>, key: impl Fn(&T) -> String, limit: usize) -> Vec<T> {
    let mut seen = HashSet::new();
    let mut output = Vec::new();
    for item in items {
        if seen.insert(key(&item)) {
            output.push(item);
        }
    }
    output.sort_by_key(|item| std::cmp::Reverse(key(item)));
    output.truncate(limit);
    output
}

pub fn normalize_organizer_reviews(input: &Value) -> OrganizerReviews {
    let raw = input.as_object();
    let diarias: Vec<OrganizerDailyReview> = raw
        .and_then(|map| map.get("revisoesDiarias"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(normalize_organizer_daily_review)
                .collect()
        })
        .unwrap_or_default();
    let semanais: Vec<OrganizerWeeklyReview> = raw
        .and_then(|map| map.get("revisoesSemanais"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(normalize_organizer_weekly_review)
                .collect()
        })
        .unwrap_or_default();
    OrganizerReviews {
        revisoes_diarias: newest_by_key(
            diarias,
            |review| review.data.clone(),
            ORGANIZER_LIMITS_REVISOES_DIARIAS,
        ),
        revisoes_semanais: newest_by_key(
            semanais,
            |review| review.semana_inicio.clone(),
            ORGANIZER_LIMITS_REVISOES_SEMANAIS,
        ),
    }
}

/// Normaliza o snapshot inteiro e também suas referências. Um arquivo editado
/// à mão pode perder um item inválido, mas nunca deixa ids pendurados no board.
pub fn normalize_organizer_state(input: &Value) -> OrganizerState {
    let defaults = default_organizer_state();
    let Some(raw) = input.as_object() else {
        return defaults;
    };

    let frentes = match raw.get("frentes") {
        None => defaults.frentes,
        Some(value) => normalize_organizer_frentes(value),
    };
    let front_ids: HashSet<&str> = frentes.iter().map(|frente| frente.id.as_str()).collect();
    let marcos: Vec<OrganizerMilestone> =
        normalize_organizer_milestones(raw.get("marcos").unwrap_or(&Value::Null))
            .into_iter()
            .filter(|marco| front_ids.contains(marco.frente_id.as_str()))
            .collect();
    let milestone_ids: HashSet<&str> = marcos.iter().map(|marco| marco.id.as_str()).collect();
    let tarefas: Vec<OrganizerTask> =
        normalize_organizer_tasks(raw.get("tarefas").unwrap_or(&Value::Null))
            .into_iter()
            .filter(|task| front_ids.contains(task.frente_id.as_str()))
            .map(|mut task| {
                task.milestone_id = task
                    .milestone_id
                    .filter(|id| milestone_ids.contains(id.as_str()));
                task
            })
            .collect();
    let task_ids: HashSet<&str> = tarefas.iter().map(|task| task.id.as_str()).collect();

    let planos: Vec<OrganizerDailyPlan> = raw
        .get("planos")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(normalize_organizer_plan).collect())
        .unwrap_or_default();
    let planos: Vec<OrganizerDailyPlan> = planos
        .into_iter()
        .map(|mut plan| {
            plan.mit_task_id = plan.mit_task_id.filter(|id| task_ids.contains(id.as_str()));
            for block in &mut plan.blocos {
                block.task_id = block
                    .task_id
                    .take()
                    .filter(|id| task_ids.contains(id.as_str()));
                block.frente_id = block
                    .frente_id
                    .take()
                    .filter(|id| front_ids.contains(id.as_str()));
            }
            plan
        })
        .collect();

    let reviews = normalize_organizer_reviews(input);
    let revisoes_diarias: Vec<OrganizerDailyReview> = reviews
        .revisoes_diarias
        .into_iter()
        .map(|mut review| {
            review.mit_proximo_dia_task_id = review
                .mit_proximo_dia_task_id
                .filter(|id| task_ids.contains(id.as_str()));
            review
        })
        .collect();
    let revisoes_semanais: Vec<OrganizerWeeklyReview> = reviews
        .revisoes_semanais
        .into_iter()
        .map(|mut review| {
            review
                .por_frente
                .retain(|item| front_ids.contains(item.frente_id.as_str()));
            review
                .tarefas_travadas
                .retain(|item| task_ids.contains(item.task_id.as_str()));
            review
        })
        .collect();

    OrganizerState {
        tarefas,
        frentes,
        marcos,
        planos: newest_by_key(planos, |plan| plan.data.clone(), ORGANIZER_LIMITS_PLANOS),
        revisoes_diarias,
        revisoes_semanais,
    }
}

/// Normaliza um snapshot já tipado passando pelo mesmo caminho do JSON.
pub fn normalize_state_typed(state: &OrganizerState) -> OrganizerState {
    match serde_json::to_value(state) {
        Ok(value) => normalize_organizer_state(&value),
        Err(_) => default_organizer_state(),
    }
}

pub fn normalize_task_typed(task: &OrganizerTask) -> Option<OrganizerTask> {
    serde_json::to_value(task)
        .ok()
        .and_then(|value| normalize_organizer_task(&value))
}

pub fn normalize_frente_typed(frente: &OrganizerFrente) -> Option<OrganizerFrente> {
    serde_json::to_value(frente)
        .ok()
        .and_then(|value| normalize_organizer_frente(&value))
}

pub fn normalize_milestone_typed(milestone: &OrganizerMilestone) -> Option<OrganizerMilestone> {
    serde_json::to_value(milestone)
        .ok()
        .and_then(|value| normalize_organizer_milestone(&value))
}

// Testes co-localizados (normalização, limites, ordem/move, plano/revisões).
#[cfg(test)]
#[path = "mod.test.rs"]
mod tests;
