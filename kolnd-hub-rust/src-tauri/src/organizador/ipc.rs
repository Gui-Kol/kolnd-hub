//! Comandos IPC do Organizador (paridade com os canais `organizador:*` do
//! Electron). O Tauri não aceita `:` no nome do comando, então os canais
//! viram:
//! - `organizador:get`              → `organizador_get`
//! - `organizador:task:create`      → `organizador_task_create`
//! - `organizador:task:update`      → `organizador_task_update`
//! - `organizador:task:move`        → `organizador_task_move`
//! - `organizador:task:remove`      → `organizador_task_remove`
//! - `organizador:frente:create`    → `organizador_frente_create`
//! - `organizador:frente:update`    → `organizador_frente_update`
//! - `organizador:frente:remove`    → `organizador_frente_remove`
//! - `organizador:milestone:create` → `organizador_milestone_create`
//! - `organizador:milestone:update` → `organizador_milestone_update`
//! - `organizador:milestone:remove` → `organizador_milestone_remove`
//! - `organizador:plan:save`        → `organizador_plan_save`
//! - `organizador:review:daily/save`  → `organizador_review_daily_save`
//! - `organizador:review:weekly/save` → `organizador_review_weekly_save`
//!
//! Toda escrita bem-sucedida publica `organizador:changed` com o snapshot já
//! normalizado na janela principal (`window::main_window` + `emit_to`, dentro
//! da tarefa `spawn_blocking`). Os comandos são `async` e rodam o trabalho em
//! `tauri::async_runtime::spawn_blocking` fora da thread do handler IPC/WebView2;
//! o `IpcFlowState` é conferido antes do despacho (desinstalação destrutiva
//! trava tudo).
//!
//! Todos os payloads passam pela validação da Task 04 (objetos estritos,
//! whitelist, limites e booleanos estritos) antes de tocar no domínio. Erros
//! viram `IpcResponse` pt-BR com mensagem fixa — nunca o valor cru recebido —
//! e nenhum conteúdo do Organizador vai para o log.

#![allow(dead_code)]

use super::domain::{
    FrenteCreateInput, FrenteUpdatePatch, MilestoneCreateInput, MilestoneUpdatePatch,
    OrganizerDomain, OrganizerError, TaskCreateInput, TaskUpdatePatch,
};
use super::{
    is_hex_color, is_organizer_date, is_organizer_date_str, FrenteKind, MilestoneStatus,
    OrganizerDailyPlan, OrganizerDailyReview, OrganizerFrente, OrganizerListId, OrganizerMilestone,
    OrganizerPriority, OrganizerSource, OrganizerState, OrganizerTask, OrganizerWeeklyReview,
    ORGANIZER_LIMITS_BLOCOS_POR_PLANO, ORGANIZER_LIMITS_DESCRICAO, ORGANIZER_LIMITS_ID,
    ORGANIZER_LIMITS_NOME_FRENTE, ORGANIZER_LIMITS_TAG, ORGANIZER_LIMITS_TAGS,
    ORGANIZER_LIMITS_TAREFAS, ORGANIZER_LIMITS_TITULO,
};
use crate::ipc::validation::{
    validate_strict_object, BoundedString, StrictBool, ValidationError, ValidationFailure,
    ValidatorRule, Whitelist,
};
use crate::ipc::{IpcError, IpcErrorCode, IpcFlowState, IpcResponse};
use crate::logger;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

/// Evento emitido para a janela principal após cada escrita bem-sucedida.
pub const EVENT_ORGANIZER_CHANGED: &str = "organizador:changed";

/// Mensagem fixa quando a tarefa em segundo plano é interrompida.
pub const MSG_TASK_ABORTED: &str =
    "A operação do Organizador foi interrompida antes de terminar. Tente novamente.";

const TASK_CREATE_KEYS: [&str; 9] = [
    "titulo",
    "descricao",
    "lista",
    "frenteId",
    "prioridade",
    "milestoneId",
    "prazoEm",
    "tags",
    "origem",
];
const TASK_CREATE_REQUIRED: [&str; 2] = ["titulo", "frenteId"];
const TASK_UPDATE_KEYS: [&str; 7] = [
    "titulo",
    "descricao",
    "frenteId",
    "prioridade",
    "milestoneId",
    "prazoEm",
    "tags",
];
const TASK_UPDATE_REQUIRED: [&str; 3] = ["id", "patch", "versaoEsperada"];
const TASK_MOVE_KEYS: [&str; 4] = ["id", "lista", "indice", "versaoEsperada"];
const REMOVE_KEYS: [&str; 2] = ["id", "confirmado"];
const REMOVE_REQUIRED: [&str; 1] = ["id"];
const FRENTE_KEYS: [&str; 5] = ["nome", "kind", "ativa", "wipLimit", "cor"];
const FRENTE_CREATE_REQUIRED: [&str; 1] = ["nome"];
const FRENTE_UPDATE_KEYS: [&str; 2] = ["id", "patch"];
const FRENTE_UPDATE_REQUIRED: [&str; 2] = ["id", "patch"];
const MILESTONE_CREATE_KEYS: [&str; 4] = ["frenteId", "titulo", "status", "alvoEm"];
const MILESTONE_CREATE_REQUIRED: [&str; 2] = ["frenteId", "titulo"];
const MILESTONE_UPDATE_KEYS: [&str; 3] = ["id", "patch", "confirmado"];
const MILESTONE_UPDATE_REQUIRED: [&str; 2] = ["id", "patch"];
const PLAN_SAVE_KEYS: [&str; 1] = ["plano"];
const REVIEW_SAVE_KEYS: [&str; 1] = ["revisao"];
const REVIEW_SAVE_REQUIRED: [&str; 1] = ["revisao"];

/// Resultado `{ ok: true }` das remoções confirmadas (mesmo contrato do Electron).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganizerRemoveResult {
    pub ok: bool,
}

impl OrganizerRemoveResult {
    pub fn ok() -> Self {
        Self { ok: true }
    }
}

// ── Payloads já validados ─────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskUpdatePayload {
    pub id: String,
    pub patch: TaskUpdatePatch,
    pub versao_esperada: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskMovePayload {
    pub id: String,
    pub lista: OrganizerListId,
    pub indice: usize,
    pub versao_esperada: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemovePayload {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrenteUpdatePayload {
    pub id: String,
    pub patch: FrenteUpdatePatch,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MilestoneUpdatePayload {
    pub id: String,
    pub patch: MilestoneUpdatePatch,
    pub confirmado: bool,
}

// ── Helpers de validação (Task 04) ────────────────────────────────────────

fn invalid(field: &'static str, failure: ValidationFailure, message: &str) -> ValidationError {
    ValidationError {
        field,
        failure,
        message: message.to_owned(),
    }
}

fn reject_validation(command: &str, error: ValidationError) -> IpcError {
    let mapped: IpcError = error.into();
    rejected(command, &mapped);
    mapped
}

fn reject_domain(command: &str, error: OrganizerError) -> IpcError {
    let mapped = IpcError::new(IpcErrorCode::InvalidArgument, error.to_string());
    rejected(command, &mapped);
    mapped
}

fn rejected(command: &str, error: &IpcError) {
    logger::warn("ipc", &format!("{command} rejeitado: {}", error.message));
}

fn read_strict(
    value: &Value,
    field: &'static str,
    allowed: &'static [&'static str],
    required: &'static [&'static str],
    message: &'static str,
) -> Result<Map<String, Value>, ValidationError> {
    validate_strict_object(value, field, allowed, required)
        .map_err(|error| invalid(error.field, error.failure, message))
}

fn read_id(
    value: &Value,
    field: &'static str,
    message: &'static str,
) -> Result<String, ValidationError> {
    BoundedString::new(field, ORGANIZER_LIMITS_ID)
        .validate(value)
        .map(|raw| raw.trim().to_owned())
        .map_err(|_| invalid(field, ValidationFailure::InvalidFormat, message))
}

fn read_text(
    value: &Value,
    field: &'static str,
    max_len: usize,
    message: &'static str,
) -> Result<String, ValidationError> {
    BoundedString::new(field, max_len)
        .validate(value)
        .map(|raw| raw.trim().to_owned())
        .map_err(|_| invalid(field, ValidationFailure::InvalidFormat, message))
}

fn read_enum<T: Copy>(
    value: &Value,
    field: &'static str,
    allowed: &'static [&'static str],
    parse: fn(&str) -> Option<T>,
    message: &'static str,
) -> Result<T, ValidationError> {
    let raw = Whitelist { field, allowed }
        .validate(value)
        .map_err(|_| invalid(field, ValidationFailure::InvalidFormat, message))?;
    parse(&raw).ok_or_else(|| invalid(field, ValidationFailure::InvalidFormat, message))
}

fn optional_enum<T: Copy>(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    allowed: &'static [&'static str],
    parse: fn(&str) -> Option<T>,
    message: &'static str,
) -> Result<Option<T>, ValidationError> {
    match map.get(key) {
        None => Ok(None),
        Some(value) => read_enum(value, field, allowed, parse, message).map(Some),
    }
}

fn optional_text(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    max_len: usize,
    message: &'static str,
) -> Result<Option<String>, ValidationError> {
    match map.get(key) {
        None => Ok(None),
        Some(value) => {
            let raw = value
                .as_str()
                .ok_or_else(|| invalid(field, ValidationFailure::InvalidType, message))?;
            let text = raw.trim();
            if text.len() > max_len {
                return Err(invalid(field, ValidationFailure::TooLong, message));
            }
            Ok(Some(text.to_owned()))
        }
    }
}

fn optional_required_text(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    max_len: usize,
    message: &'static str,
) -> Result<Option<String>, ValidationError> {
    match map.get(key) {
        None => Ok(None),
        Some(value) => read_text(value, field, max_len, message).map(Some),
    }
}

fn optional_nullable_id(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    message: &'static str,
) -> Result<Option<String>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => read_id(value, field, message).map(Some),
    }
}

fn optional_nullable_date(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    message: &'static str,
) -> Result<Option<String>, ValidationError> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) if is_organizer_date_str(raw) => Ok(Some(raw.clone())),
        Some(_) => Err(invalid(field, ValidationFailure::InvalidFormat, message)),
    }
}

fn read_tags_array(items: &[Value], message: &'static str) -> Result<Vec<String>, ValidationError> {
    if items.len() > ORGANIZER_LIMITS_TAGS {
        return Err(invalid("tags", ValidationFailure::TooLong, message));
    }
    let mut tags = Vec::with_capacity(items.len());
    for item in items {
        tags.push(read_text(item, "tags", ORGANIZER_LIMITS_TAG, message)?);
    }
    Ok(tags)
}

fn optional_tags(
    map: &Map<String, Value>,
    key: &str,
    message: &'static str,
) -> Result<Option<Vec<String>>, ValidationError> {
    match map.get(key) {
        None => Ok(None),
        Some(Value::Array(items)) => read_tags_array(items, message).map(Some),
        Some(_) => Err(invalid("tags", ValidationFailure::InvalidType, message)),
    }
}

fn optional_bool(
    map: &Map<String, Value>,
    key: &str,
    field: &'static str,
    message: &'static str,
) -> Result<Option<bool>, ValidationError> {
    match map.get(key) {
        None => Ok(None),
        Some(value) => StrictBool::new(field)
            .validate(value)
            .map(Some)
            .map_err(|_| invalid(field, ValidationFailure::InvalidType, message)),
    }
}

fn optional_wip_limit(map: &Map<String, Value>) -> Result<Option<Option<u32>>, ValidationError> {
    const MESSAGE: &str = "Limite WIP da frente inválido.";
    match map.get("wipLimit") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::Number(number)) => {
            let Some(value) = number.as_u64() else {
                return Err(invalid(
                    "wipLimit",
                    ValidationFailure::InvalidFormat,
                    MESSAGE,
                ));
            };
            if value == 0 || value > ORGANIZER_LIMITS_TAREFAS as u64 {
                return Err(invalid(
                    "wipLimit",
                    ValidationFailure::InvalidFormat,
                    MESSAGE,
                ));
            }
            u32::try_from(value)
                .map(|limit| Some(Some(limit)))
                .map_err(|_| invalid("wipLimit", ValidationFailure::InvalidFormat, MESSAGE))
        }
        Some(_) => Err(invalid("wipLimit", ValidationFailure::InvalidType, MESSAGE)),
    }
}

fn optional_cor(map: &Map<String, Value>) -> Result<Option<Option<String>>, ValidationError> {
    const MESSAGE: &str = "Cor da frente inválida.";
    match map.get("cor") {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(raw)) if is_hex_color(raw.trim()) => {
            Ok(Some(Some(raw.trim().to_owned())))
        }
        Some(_) => Err(invalid("cor", ValidationFailure::InvalidFormat, MESSAGE)),
    }
}

fn read_version(value: &Value) -> Result<u32, ValidationError> {
    const MESSAGE: &str = "Versão esperada inválida.";
    match value.as_u64() {
        Some(value) if value > 0 => u32::try_from(value)
            .map_err(|_| invalid("versaoEsperada", ValidationFailure::InvalidFormat, MESSAGE)),
        _ => Err(invalid(
            "versaoEsperada",
            ValidationFailure::InvalidFormat,
            MESSAGE,
        )),
    }
}

fn read_index(value: &Value) -> Result<usize, ValidationError> {
    const MESSAGE: &str = "Índice de destino inválido.";
    match value.as_u64() {
        Some(value) => usize::try_from(value)
            .map_err(|_| invalid("indice", ValidationFailure::InvalidFormat, MESSAGE)),
        None => Err(invalid("indice", ValidationFailure::InvalidFormat, MESSAGE)),
    }
}

// ── Validadores de payload (puros; testados em `ipc.test.rs`) ─────────────

pub fn read_task_create_payload(value: &Value) -> Result<TaskCreateInput, ValidationError> {
    let raw = read_strict(
        value,
        "tarefa",
        &TASK_CREATE_KEYS,
        &TASK_CREATE_REQUIRED,
        "Tarefa inválida.",
    )?;
    let titulo = read_text(
        raw.get("titulo").unwrap_or(&Value::Null),
        "titulo",
        ORGANIZER_LIMITS_TITULO,
        "Título da tarefa inválido.",
    )?;
    let frente_id = read_id(
        raw.get("frenteId").unwrap_or(&Value::Null),
        "frenteId",
        "Frente da tarefa inválida.",
    )?;
    Ok(TaskCreateInput {
        titulo,
        frente_id,
        descricao: optional_text(
            &raw,
            "descricao",
            "descricao",
            ORGANIZER_LIMITS_DESCRICAO,
            "Descrição da tarefa inválida.",
        )?,
        lista: optional_enum(
            &raw,
            "lista",
            "lista",
            &["backlog", "executando", "pronto", "finalizado"],
            OrganizerListId::parse,
            "Lista do Organizador inválida.",
        )?,
        prioridade: optional_enum(
            &raw,
            "prioridade",
            "prioridade",
            &OrganizerPriority::ALLOWED,
            OrganizerPriority::parse,
            "Prioridade da tarefa inválida.",
        )?,
        milestone_id: optional_nullable_id(
            &raw,
            "milestoneId",
            "milestoneId",
            "Marco da tarefa inválido.",
        )?,
        prazo_em: optional_nullable_date(&raw, "prazoEm", "prazoEm", "Prazo da tarefa inválido.")?,
        tags: optional_tags(&raw, "tags", "Tags da tarefa inválidas.")?,
        origem: optional_enum(
            &raw,
            "origem",
            "origem",
            &OrganizerSource::ALLOWED,
            OrganizerSource::parse,
            "Origem da tarefa inválida.",
        )?,
    })
}

pub fn read_task_update_payload(value: &Value) -> Result<TaskUpdatePayload, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &TASK_UPDATE_REQUIRED,
        &TASK_UPDATE_REQUIRED,
        "Requisição inválida.",
    )?;
    let id = read_id(
        raw.get("id").unwrap_or(&Value::Null),
        "id",
        "Tarefa inválida.",
    )?;
    let versao_esperada = read_version(raw.get("versaoEsperada").unwrap_or(&Value::Null))?;
    let patch = read_strict(
        raw.get("patch").unwrap_or(&Value::Null),
        "patch",
        &TASK_UPDATE_KEYS,
        &[],
        "Alteração de tarefa inválida.",
    )?;

    let milestone_id = match patch.get("milestoneId") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(value) => Some(Some(read_id(
            value,
            "milestoneId",
            "Marco da tarefa inválido.",
        )?)),
    };
    let prazo_em = match patch.get("prazoEm") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(raw)) if is_organizer_date_str(raw) => Some(Some(raw.clone())),
        Some(_) => {
            return Err(invalid(
                "prazoEm",
                ValidationFailure::InvalidFormat,
                "Prazo da tarefa inválido.",
            ))
        }
    };

    Ok(TaskUpdatePayload {
        id,
        versao_esperada,
        patch: TaskUpdatePatch {
            titulo: optional_required_text(
                &patch,
                "titulo",
                "titulo",
                ORGANIZER_LIMITS_TITULO,
                "Título inválido.",
            )?,
            descricao: optional_text(
                &patch,
                "descricao",
                "descricao",
                ORGANIZER_LIMITS_DESCRICAO,
                "Descrição inválida.",
            )?,
            frente_id: match patch.get("frenteId") {
                None => None,
                Some(value) => Some(read_id(value, "frenteId", "Frente da tarefa inválida.")?),
            },
            prioridade: optional_enum(
                &patch,
                "prioridade",
                "prioridade",
                &OrganizerPriority::ALLOWED,
                OrganizerPriority::parse,
                "Prioridade da tarefa inválida.",
            )?,
            milestone_id,
            prazo_em,
            tags: optional_tags(&patch, "tags", "Tags da tarefa inválidas.")?,
        },
    })
}

pub fn read_task_move_payload(value: &Value) -> Result<TaskMovePayload, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &TASK_MOVE_KEYS,
        &TASK_MOVE_KEYS,
        "Requisição inválida.",
    )?;
    let id = read_id(
        raw.get("id").unwrap_or(&Value::Null),
        "id",
        "Tarefa inválida.",
    )?;
    let lista = read_enum(
        raw.get("lista").unwrap_or(&Value::Null),
        "lista",
        &["backlog", "executando", "pronto", "finalizado"],
        OrganizerListId::parse,
        "Lista do Organizador inválida.",
    )?;
    let indice = read_index(raw.get("indice").unwrap_or(&Value::Null))?;
    let versao_esperada = read_version(raw.get("versaoEsperada").unwrap_or(&Value::Null))?;
    Ok(TaskMovePayload {
        id,
        lista,
        indice,
        versao_esperada,
    })
}

pub fn read_remove_payload(
    value: &Value,
    message: &'static str,
) -> Result<RemovePayload, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &REMOVE_KEYS,
        &REMOVE_REQUIRED,
        "Requisição inválida.",
    )?;
    let id = read_id(raw.get("id").unwrap_or(&Value::Null), "id", message)?;
    match raw.get("confirmado") {
        Some(Value::Bool(true)) => Ok(RemovePayload { id }),
        _ => Err(invalid(
            "confirmado",
            ValidationFailure::NotAllowed,
            "Confirmação explícita obrigatória.",
        )),
    }
}

pub fn read_frente_create_payload(value: &Value) -> Result<FrenteCreateInput, ValidationError> {
    let raw = read_strict(
        value,
        "frente",
        &FRENTE_KEYS,
        &FRENTE_CREATE_REQUIRED,
        "Frente inválida.",
    )?;
    let nome = read_text(
        raw.get("nome").unwrap_or(&Value::Null),
        "nome",
        ORGANIZER_LIMITS_NOME_FRENTE,
        "Nome da frente inválido.",
    )?;
    Ok(FrenteCreateInput {
        nome,
        kind: optional_enum(
            &raw,
            "kind",
            "kind",
            &FrenteKind::ALLOWED,
            FrenteKind::parse,
            "Tipo de frente inválido.",
        )?,
        ativa: optional_bool(&raw, "ativa", "ativa", "Campo ativa da frente inválido.")?,
        wip_limit: optional_wip_limit(&raw)?.flatten(),
        cor: optional_cor(&raw)?.flatten(),
    })
}

pub fn read_frente_update_payload(value: &Value) -> Result<FrenteUpdatePayload, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &FRENTE_UPDATE_KEYS,
        &FRENTE_UPDATE_REQUIRED,
        "Requisição inválida.",
    )?;
    let id = read_id(
        raw.get("id").unwrap_or(&Value::Null),
        "id",
        "Frente inválida.",
    )?;
    let patch = read_strict(
        raw.get("patch").unwrap_or(&Value::Null),
        "patch",
        &FRENTE_KEYS,
        &[],
        "Alteração de frente inválida.",
    )?;
    Ok(FrenteUpdatePayload {
        id,
        patch: FrenteUpdatePatch {
            nome: optional_required_text(
                &patch,
                "nome",
                "nome",
                ORGANIZER_LIMITS_NOME_FRENTE,
                "Nome da frente inválido.",
            )?,
            kind: optional_enum(
                &patch,
                "kind",
                "kind",
                &FrenteKind::ALLOWED,
                FrenteKind::parse,
                "Tipo de frente inválido.",
            )?,
            ativa: optional_bool(&patch, "ativa", "ativa", "Campo ativa da frente inválido.")?,
            wip_limit: optional_wip_limit(&patch)?,
            cor: optional_cor(&patch)?,
        },
    })
}

pub fn read_milestone_create_payload(
    value: &Value,
) -> Result<MilestoneCreateInput, ValidationError> {
    let raw = read_strict(
        value,
        "marco",
        &MILESTONE_CREATE_KEYS,
        &MILESTONE_CREATE_REQUIRED,
        "Marco inválido.",
    )?;
    let frente_id = read_id(
        raw.get("frenteId").unwrap_or(&Value::Null),
        "frenteId",
        "Frente do marco inválida.",
    )?;
    let titulo = read_text(
        raw.get("titulo").unwrap_or(&Value::Null),
        "titulo",
        ORGANIZER_LIMITS_TITULO,
        "Título do marco inválido.",
    )?;
    Ok(MilestoneCreateInput {
        frente_id,
        titulo,
        status: optional_enum(
            &raw,
            "status",
            "status",
            &MilestoneStatus::ALLOWED,
            MilestoneStatus::parse,
            "Status do marco inválido.",
        )?,
        alvo_em: optional_nullable_date(&raw, "alvoEm", "alvoEm", "Data-alvo do marco inválida.")?,
    })
}

pub fn read_milestone_update_payload(
    value: &Value,
) -> Result<MilestoneUpdatePayload, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &MILESTONE_UPDATE_KEYS,
        &MILESTONE_UPDATE_REQUIRED,
        "Requisição inválida.",
    )?;
    let id = read_id(
        raw.get("id").unwrap_or(&Value::Null),
        "id",
        "Marco inválido.",
    )?;
    let confirmado = optional_bool(
        &raw,
        "confirmado",
        "confirmado",
        "Confirmação do marco inválida.",
    )?
    .unwrap_or(false);
    let patch = read_strict(
        raw.get("patch").unwrap_or(&Value::Null),
        "patch",
        &MILESTONE_CREATE_KEYS,
        &[],
        "Alteração de marco inválida.",
    )?;
    let alvo_em = match patch.get("alvoEm") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(raw)) if is_organizer_date_str(raw) => Some(Some(raw.clone())),
        Some(_) => {
            return Err(invalid(
                "alvoEm",
                ValidationFailure::InvalidFormat,
                "Data-alvo do marco inválida.",
            ))
        }
    };
    Ok(MilestoneUpdatePayload {
        id,
        confirmado,
        patch: MilestoneUpdatePatch {
            frente_id: match patch.get("frenteId") {
                None => None,
                Some(value) => Some(read_id(value, "frenteId", "Frente do marco inválida.")?),
            },
            titulo: optional_required_text(
                &patch,
                "titulo",
                "titulo",
                ORGANIZER_LIMITS_TITULO,
                "Título do marco inválido.",
            )?,
            status: optional_enum(
                &patch,
                "status",
                "status",
                &MilestoneStatus::ALLOWED,
                MilestoneStatus::parse,
                "Status do marco inválido.",
            )?,
            alvo_em,
        },
    })
}

pub fn read_plan_save_payload(value: &Value) -> Result<Value, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &PLAN_SAVE_KEYS,
        &PLAN_SAVE_KEYS,
        "Requisição inválida.",
    )?;
    let plano = raw.get("plano").cloned().unwrap_or(Value::Null);
    let Some(plan) = plano.as_object() else {
        return Err(invalid(
            "plano",
            ValidationFailure::InvalidType,
            "Plano diário inválido.",
        ));
    };
    if !is_organizer_date(plan.get("data").unwrap_or(&Value::Null)) {
        return Err(invalid(
            "data",
            ValidationFailure::InvalidFormat,
            "Data do plano inválida.",
        ));
    }
    match plan.get("blocos") {
        Some(Value::Array(items)) if items.len() <= ORGANIZER_LIMITS_BLOCOS_POR_PLANO => Ok(plano),
        _ => Err(invalid(
            "blocos",
            ValidationFailure::InvalidFormat,
            "Blocos do plano inválidos.",
        )),
    }
}

pub fn read_daily_review_payload(value: &Value) -> Result<Value, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &REVIEW_SAVE_KEYS,
        &REVIEW_SAVE_REQUIRED,
        "Requisição inválida.",
    )?;
    let revisao = raw.get("revisao").cloned().unwrap_or(Value::Null);
    let Some(review) = revisao.as_object() else {
        return Err(invalid(
            "revisao",
            ValidationFailure::InvalidType,
            "Revisão diária inválida.",
        ));
    };
    if !is_organizer_date(review.get("data").unwrap_or(&Value::Null)) {
        return Err(invalid(
            "data",
            ValidationFailure::InvalidFormat,
            "Data da revisão inválida.",
        ));
    }
    for key in ["planejadas", "concluidas"] {
        let valid = review.get(key).and_then(Value::as_u64).is_some();
        if !valid {
            return Err(invalid(
                "contagem",
                ValidationFailure::InvalidFormat,
                "Contagem da revisão inválida.",
            ));
        }
    }
    Ok(revisao)
}

pub fn read_weekly_review_payload(value: &Value) -> Result<Value, ValidationError> {
    let raw = read_strict(
        value,
        "requisicao",
        &REVIEW_SAVE_KEYS,
        &REVIEW_SAVE_REQUIRED,
        "Requisição inválida.",
    )?;
    let revisao = raw.get("revisao").cloned().unwrap_or(Value::Null);
    let Some(review) = revisao.as_object() else {
        return Err(invalid(
            "revisao",
            ValidationFailure::InvalidType,
            "Revisão semanal inválida.",
        ));
    };
    if !is_organizer_date(review.get("semanaInicio").unwrap_or(&Value::Null)) {
        return Err(invalid(
            "semanaInicio",
            ValidationFailure::InvalidFormat,
            "Início da semana inválido.",
        ));
    }
    let has_arrays = review.get("porFrente").is_some_and(Value::is_array)
        && review.get("tarefasTravadas").is_some_and(Value::is_array);
    if !has_arrays {
        return Err(invalid(
            "revisao",
            ValidationFailure::InvalidFormat,
            "Revisão semanal inválida.",
        ));
    }
    Ok(revisao)
}

// ── Handlers puros (testáveis sem Tauri) ──────────────────────────────────

pub fn handle_organizador_get(domain: &OrganizerDomain) -> IpcResponse<OrganizerState> {
    IpcResponse::ok(domain.get_state())
}

pub fn handle_task_create(domain: &OrganizerDomain, payload: &Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:create";
    let input = match read_task_create_payload(payload) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.create_task(&input) {
        Ok(task) => IpcResponse::ok(task),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_task_update(domain: &OrganizerDomain, payload: &Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:update";
    let parsed = match read_task_update_payload(payload) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.update_task(&parsed.id, &parsed.patch, parsed.versao_esperada) {
        Ok(task) => IpcResponse::ok(task),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_task_move(domain: &OrganizerDomain, payload: &Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:move";
    let parsed = match read_task_move_payload(payload) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.move_task(
        &parsed.id,
        parsed.lista,
        parsed.indice,
        parsed.versao_esperada,
    ) {
        Ok(task) => IpcResponse::ok(task),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_task_remove(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:task:remove";
    let parsed = match read_remove_payload(payload, "Tarefa inválida.") {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.remove_task(&parsed.id, true) {
        Ok(()) => IpcResponse::ok(OrganizerRemoveResult::ok()),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_frente_create(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerFrente> {
    let command = "organizador:frente:create";
    let input = match read_frente_create_payload(payload) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.create_frente(&input) {
        Ok(frente) => IpcResponse::ok(frente),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_frente_update(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerFrente> {
    let command = "organizador:frente:update";
    let parsed = match read_frente_update_payload(payload) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.update_frente(&parsed.id, &parsed.patch) {
        Ok(frente) => IpcResponse::ok(frente),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_frente_remove(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:frente:remove";
    let parsed = match read_remove_payload(payload, "Frente inválida.") {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.remove_frente(&parsed.id, true) {
        Ok(()) => IpcResponse::ok(OrganizerRemoveResult::ok()),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_milestone_create(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerMilestone> {
    let command = "organizador:milestone:create";
    let input = match read_milestone_create_payload(payload) {
        Ok(input) => input,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.create_milestone(&input) {
        Ok(milestone) => IpcResponse::ok(milestone),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_milestone_update(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerMilestone> {
    let command = "organizador:milestone:update";
    let parsed = match read_milestone_update_payload(payload) {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.update_milestone(&parsed.id, &parsed.patch, parsed.confirmado) {
        Ok(milestone) => IpcResponse::ok(milestone),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_milestone_remove(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:milestone:remove";
    let parsed = match read_remove_payload(payload, "Marco inválido.") {
        Ok(parsed) => parsed,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.remove_milestone(&parsed.id, true) {
        Ok(()) => IpcResponse::ok(OrganizerRemoveResult::ok()),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_plan_save(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerDailyPlan> {
    let command = "organizador:plan:save";
    let plano = match read_plan_save_payload(payload) {
        Ok(plano) => plano,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.save_plan(&plano) {
        Ok(plan) => IpcResponse::ok(plan),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_daily_review_save(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerDailyReview> {
    let command = "organizador:review:daily/save";
    let revisao = match read_daily_review_payload(payload) {
        Ok(revisao) => revisao,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.save_daily_review(&revisao) {
        Ok(review) => IpcResponse::ok(review),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

pub fn handle_weekly_review_save(
    domain: &OrganizerDomain,
    payload: &Value,
) -> IpcResponse<OrganizerWeeklyReview> {
    let command = "organizador:review:weekly/save";
    let revisao = match read_weekly_review_payload(payload) {
        Ok(revisao) => revisao,
        Err(error) => return IpcResponse::fail(reject_validation(command, error)),
    };
    match domain.save_weekly_review(&revisao) {
        Ok(review) => IpcResponse::ok(review),
        Err(error) => IpcResponse::fail(reject_domain(command, error)),
    }
}

// ── Emissão do evento e construção do domínio ─────────────────────────────

/// Publica `organizador:changed` na janela principal (se ainda existir).
/// Falha de emissão é só logada em debug: a escrita já foi persistida.
pub fn emit_organizer_changed(app: &AppHandle, state: &OrganizerState) {
    if crate::window::main_window(app).is_none() {
        logger::debug(
            "organizador",
            "janela principal ausente; evento organizador:changed não emitido",
        );
        return;
    }
    if let Err(err) = app.emit_to(
        crate::window::MAIN_WINDOW_LABEL,
        EVENT_ORGANIZER_CHANGED,
        state,
    ) {
        logger::debug(
            "organizador",
            &format!("falha ao emitir organizador:changed: {err}"),
        );
    }
}

/// Domínio gerenciado pelo Tauri: store padrão + emissão do evento na janela.
pub fn open_domain(app: AppHandle) -> OrganizerDomain {
    OrganizerDomain::open_default(Some(Arc::new(move |state| {
        emit_organizer_changed(&app, state);
    })))
}

// ── Comandos Tauri (registrados em main.rs) ───────────────────────────────

fn check_flow(app: &AppHandle, command: &str) -> Result<(), IpcError> {
    match app.state::<IpcFlowState>().ensure_unlocked() {
        Ok(()) => Ok(()),
        Err(error) => {
            rejected(command, &error);
            Err(error)
        }
    }
}

async fn run_organizer_command<T, F>(command: &'static str, task: F) -> IpcResponse<T>
where
    T: Send + 'static,
    F: FnOnce() -> IpcResponse<T> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(response) => response,
        Err(_) => {
            logger::warn(
                "organizador",
                &format!("{command}: tarefa interrompida antes de terminar"),
            );
            IpcResponse::fail(IpcError::new(
                IpcErrorCode::InvalidArgument,
                MSG_TASK_ABORTED,
            ))
        }
    }
}

/// `organizador:get` — estado completo normalizado.
#[tauri::command]
pub async fn organizador_get(app: AppHandle) -> IpcResponse<OrganizerState> {
    let command = "organizador:get";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_organizador_get(&domain)
    })
    .await
}

/// `organizador:task:create` — cria tarefa.
#[tauri::command]
pub async fn organizador_task_create(app: AppHandle, payload: Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:create";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_task_create(&domain, &payload)
    })
    .await
}

/// `organizador:task:update` — atualiza tarefa com versão esperada.
#[tauri::command]
pub async fn organizador_task_update(app: AppHandle, payload: Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:update";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_task_update(&domain, &payload)
    })
    .await
}

/// `organizador:task:move` — move tarefa entre listas/índices.
#[tauri::command]
pub async fn organizador_task_move(app: AppHandle, payload: Value) -> IpcResponse<OrganizerTask> {
    let command = "organizador:task:move";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_task_move(&domain, &payload)
    })
    .await
}

/// `organizador:task:remove` — remove tarefa (confirmação explícita).
#[tauri::command]
pub async fn organizador_task_remove(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:task:remove";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_task_remove(&domain, &payload)
    })
    .await
}

/// `organizador:frente:create` — cria frente.
#[tauri::command]
pub async fn organizador_frente_create(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerFrente> {
    let command = "organizador:frente:create";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_frente_create(&domain, &payload)
    })
    .await
}

/// `organizador:frente:update` — atualiza frente.
#[tauri::command]
pub async fn organizador_frente_update(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerFrente> {
    let command = "organizador:frente:update";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_frente_update(&domain, &payload)
    })
    .await
}

/// `organizador:frente:remove` — remove frente (confirmação explícita).
#[tauri::command]
pub async fn organizador_frente_remove(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:frente:remove";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_frente_remove(&domain, &payload)
    })
    .await
}

/// `organizador:milestone:create` — cria marco.
#[tauri::command]
pub async fn organizador_milestone_create(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerMilestone> {
    let command = "organizador:milestone:create";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_milestone_create(&domain, &payload)
    })
    .await
}

/// `organizador:milestone:update` — atualiza marco (congelar exige confirmação).
#[tauri::command]
pub async fn organizador_milestone_update(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerMilestone> {
    let command = "organizador:milestone:update";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_milestone_update(&domain, &payload)
    })
    .await
}

/// `organizador:milestone:remove` — remove marco (confirmação explícita).
#[tauri::command]
pub async fn organizador_milestone_remove(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerRemoveResult> {
    let command = "organizador:milestone:remove";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_milestone_remove(&domain, &payload)
    })
    .await
}

/// `organizador:plan:save` — salva plano diário.
#[tauri::command]
pub async fn organizador_plan_save(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerDailyPlan> {
    let command = "organizador:plan:save";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_plan_save(&domain, &payload)
    })
    .await
}

/// `organizador:review:daily/save` — salva revisão diária.
#[tauri::command]
pub async fn organizador_review_daily_save(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerDailyReview> {
    let command = "organizador:review:daily/save";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_daily_review_save(&domain, &payload)
    })
    .await
}

/// `organizador:review:weekly/save` — salva revisão semanal.
#[tauri::command]
pub async fn organizador_review_weekly_save(
    app: AppHandle,
    payload: Value,
) -> IpcResponse<OrganizerWeeklyReview> {
    let command = "organizador:review:weekly/save";
    if let Err(error) = check_flow(&app, command) {
        return IpcResponse::fail(error);
    }
    run_organizer_command(command, move || {
        let domain = app.state::<OrganizerDomain>();
        handle_weekly_review_save(&domain, &payload)
    })
    .await
}

// Testes co-localizados (validação Task 04 + handlers dos 14 canais).
#[cfg(test)]
#[path = "ipc.test.rs"]
mod tests;
