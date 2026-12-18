//! Domínio do Organizador (regras de negócio do main do Electron).
//!
//! Não importa Tauri: recebe leitura/escrita (`OrganizerStorage`), relógio,
//! geração de ids e o publicador do evento por injeção. Assim as regras de
//! concorrência otimista (`versao`), limites e cascatas de remoção são
//! testáveis sem o app, e a camada IPC decide quando emitir
//! `organizador:changed`.
//!
//! Toda mutação é serializada por um `Mutex` próprio (o read-modify-write não
//! pode se intercalar entre dois IPCs) e só notifica depois que a escrita em
//! disco deu certo.

#![allow(dead_code)]

use super::store::{OrganizerStorage, OrganizerStore, OrganizerStoreError};
use super::{
    is_organizer_date_str, move_task as move_task_pure, next_order, normalize_all_orders,
    normalize_frente_typed, normalize_milestone_typed, normalize_organizer_daily_review,
    normalize_organizer_plan, normalize_organizer_weekly_review, normalize_state_typed,
    normalize_task_typed, FrenteKind, MilestoneStatus, OrganizerDailyPlan, OrganizerDailyReview,
    OrganizerFrente, OrganizerListId, OrganizerMilestone, OrganizerPriority, OrganizerSource,
    OrganizerState, OrganizerTask, OrganizerWeeklyReview, MSG_TASK_CONFLICT,
    ORGANIZER_LIMITS_FRENTES, ORGANIZER_LIMITS_MARCOS, ORGANIZER_LIMITS_TAREFAS,
};
use crate::logger;
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

/// Erro de negócio/persistência do Organizador (mensagem pt-BR fixa).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct OrganizerError(pub String);

impl OrganizerError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

fn err(message: impl Into<String>) -> OrganizerError {
    OrganizerError::new(message)
}

fn require_id(raw: &str, message: &str) -> Result<String, OrganizerError> {
    super::normalize_id_str(raw).ok_or_else(|| err(message))
}

fn require_version(versao: u32) -> Result<u32, OrganizerError> {
    if versao == 0 {
        Err(err("Versão esperada inválida."))
    } else {
        Ok(versao)
    }
}

// ── Entradas já validadas pela camada IPC ─────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskCreateInput {
    pub titulo: String,
    pub frente_id: String,
    pub descricao: Option<String>,
    pub lista: Option<OrganizerListId>,
    pub prioridade: Option<OrganizerPriority>,
    pub milestone_id: Option<String>,
    pub prazo_em: Option<String>,
    pub tags: Option<Vec<String>>,
    pub origem: Option<OrganizerSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TaskUpdatePatch {
    pub titulo: Option<String>,
    pub descricao: Option<String>,
    pub frente_id: Option<String>,
    pub prioridade: Option<OrganizerPriority>,
    /// `Some(None)` limpa o marco; `None` mantém o valor atual.
    pub milestone_id: Option<Option<String>>,
    /// `Some(None)` limpa o prazo; `None` mantém o valor atual.
    pub prazo_em: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrenteCreateInput {
    pub nome: String,
    pub kind: Option<FrenteKind>,
    pub ativa: Option<bool>,
    pub wip_limit: Option<u32>,
    pub cor: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FrenteUpdatePatch {
    pub nome: Option<String>,
    pub kind: Option<FrenteKind>,
    pub ativa: Option<bool>,
    /// `Some(None)` limpa o limite (volta ao global); `None` mantém.
    pub wip_limit: Option<Option<u32>>,
    /// `Some(None)` limpa a cor; `None` mantém.
    pub cor: Option<Option<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MilestoneCreateInput {
    pub frente_id: String,
    pub titulo: String,
    pub status: Option<MilestoneStatus>,
    pub alvo_em: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MilestoneUpdatePatch {
    pub frente_id: Option<String>,
    pub titulo: Option<String>,
    pub status: Option<MilestoneStatus>,
    /// `Some(None)` limpa a data-alvo; `None` mantém.
    pub alvo_em: Option<Option<String>>,
}

// ── Injeções de efeitos ───────────────────────────────────────────────────

pub type OrganizerClock = Arc<dyn Fn() -> String + Send + Sync>;
pub type OrganizerIdGenerator = Arc<dyn Fn() -> String + Send + Sync>;
pub type OrganizerNotifier = Arc<dyn Fn(&OrganizerState) + Send + Sync>;

fn default_clock() -> OrganizerClock {
    Arc::new(crate::store_schema::now_iso8601_utc)
}

fn default_id_generator() -> OrganizerIdGenerator {
    Arc::new(generate_organizer_id)
}

/// Id opaco estável (sem dado pessoal: pid + época + contador).
pub fn generate_organizer_id() -> String {
    static ORGANIZER_ID_COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = ORGANIZER_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!(
        "org-{:x}-{:x}-{:x}",
        std::process::id(),
        crate::store_schema::now_ms(),
        sequence
    )
}

fn find_frente<'a>(state: &'a OrganizerState, frente_id: &str) -> Option<&'a OrganizerFrente> {
    state.frentes.iter().find(|frente| frente.id == frente_id)
}

fn find_milestone<'a>(
    state: &'a OrganizerState,
    milestone_id: &str,
) -> Option<&'a OrganizerMilestone> {
    state.marcos.iter().find(|marco| marco.id == milestone_id)
}

/// Domínio do Organizador com store, relógio, ids e notificação injetáveis.
pub struct OrganizerDomain {
    storage: Arc<dyn OrganizerStorage>,
    now: OrganizerClock,
    new_id: OrganizerIdGenerator,
    notify: Option<OrganizerNotifier>,
    write_lock: Mutex<()>,
}

impl OrganizerDomain {
    pub fn with_deps(
        storage: Arc<dyn OrganizerStorage>,
        now: OrganizerClock,
        new_id: OrganizerIdGenerator,
        notify: Option<OrganizerNotifier>,
    ) -> Self {
        Self {
            storage,
            now,
            new_id,
            notify,
            write_lock: Mutex::new(()),
        }
    }

    pub fn new(storage: Arc<dyn OrganizerStorage>) -> Self {
        Self::with_deps(storage, default_clock(), default_id_generator(), None)
    }

    /// Store padrão em `%APPDATA%\kolnd-hub\organizador.json` com notificador
    /// opcional (o shell injeta a emissão do evento Tauri).
    pub fn open_default(notify: Option<OrganizerNotifier>) -> Self {
        Self::with_deps(
            Arc::new(OrganizerStore::open_default()),
            default_clock(),
            default_id_generator(),
            notify,
        )
    }

    fn lock_write(&self) -> MutexGuard<'_, ()> {
        self.write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn get_state(&self) -> OrganizerState {
        normalize_state_typed(&self.storage.get())
    }

    pub fn list_tasks(&self) -> Vec<OrganizerTask> {
        self.get_state().tarefas
    }

    fn persist_locked(&self, next: OrganizerState) -> Result<OrganizerState, OrganizerError> {
        let normalized = normalize_state_typed(&next);
        self.storage
            .set(&normalized)
            .map_err(|error: OrganizerStoreError| err(error.to_string()))?;
        if let Some(notify) = &self.notify {
            notify(&normalized);
        }
        Ok(normalized)
    }

    // ── Tarefas ───────────────────────────────────────────────────────────

    pub fn create_task(&self, input: &TaskCreateInput) -> Result<OrganizerTask, OrganizerError> {
        let _guard = self.lock_write();
        let state = self.get_state();
        if state.tarefas.len() >= ORGANIZER_LIMITS_TAREFAS {
            return Err(err("Limite de tarefas atingido."));
        }
        let frente_id = require_id(&input.frente_id, "Frente da tarefa inválida.")?;
        if find_frente(&state, &frente_id).is_none() {
            return Err(err("Frente da tarefa não encontrada."));
        }
        let milestone_id = match &input.milestone_id {
            Some(raw) => {
                let id = require_id(raw, "Marco da tarefa inválido.")?;
                if find_milestone(&state, &id).is_none() {
                    return Err(err("Marco da tarefa não encontrado."));
                }
                Some(id)
            }
            None => None,
        };
        if let Some(prazo) = &input.prazo_em {
            if !is_organizer_date_str(prazo) {
                return Err(err("Prazo da tarefa inválido."));
            }
        }

        let timestamp = (self.now)();
        let lista = input.lista.unwrap_or(OrganizerListId::Backlog);
        let ordem = next_order(&state.tarefas, lista);
        let task = normalize_task_typed(&OrganizerTask {
            id: (self.new_id)(),
            titulo: input.titulo.clone(),
            descricao: input.descricao.clone().unwrap_or_default(),
            lista,
            ordem,
            frente_id,
            prioridade: input.prioridade.unwrap_or(OrganizerPriority::Media),
            milestone_id,
            prazo_em: input.prazo_em.clone(),
            tags: input.tags.clone().unwrap_or_default(),
            origem: input.origem.unwrap_or(OrganizerSource::Manual),
            versao: 1,
            movida_em: timestamp.clone(),
            criada_em: timestamp.clone(),
            atualizada_em: timestamp,
        })
        .ok_or_else(|| err("Tarefa inválida."))?;

        let mut next = state;
        next.tarefas.push(task.clone());
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "tarefa criada");
        Ok(persisted
            .tarefas
            .into_iter()
            .find(|item| item.id == task.id)
            .unwrap_or(task))
    }

    pub fn update_task(
        &self,
        id: &str,
        patch: &TaskUpdatePatch,
        versao_esperada: u32,
    ) -> Result<OrganizerTask, OrganizerError> {
        let _guard = self.lock_write();
        let task_id = require_id(id, "Tarefa inválida.")?;
        let expected = require_version(versao_esperada)?;
        let state = self.get_state();
        let current = state
            .tarefas
            .iter()
            .find(|task| task.id == task_id)
            .cloned()
            .ok_or_else(|| err("Tarefa não encontrada."))?;
        if current.versao != expected {
            return Err(err(MSG_TASK_CONFLICT));
        }

        let mut updated = current.clone();
        if let Some(titulo) = &patch.titulo {
            updated.titulo = titulo.clone();
        }
        if let Some(descricao) = &patch.descricao {
            updated.descricao = descricao.clone();
        }
        if let Some(frente_id) = &patch.frente_id {
            let frente_id = require_id(frente_id, "Frente da tarefa inválida.")?;
            if find_frente(&state, &frente_id).is_none() {
                return Err(err("Frente da tarefa não encontrada."));
            }
            updated.frente_id = frente_id;
        }
        if let Some(prioridade) = patch.prioridade {
            updated.prioridade = prioridade;
        }
        if let Some(milestone_id) = &patch.milestone_id {
            updated.milestone_id = match milestone_id {
                Some(raw) => {
                    let id = require_id(raw, "Marco da tarefa inválido.")?;
                    if find_milestone(&state, &id).is_none() {
                        return Err(err("Marco da tarefa não encontrado."));
                    }
                    Some(id)
                }
                None => None,
            };
        }
        if let Some(prazo_em) = &patch.prazo_em {
            updated.prazo_em = match prazo_em {
                Some(prazo) => {
                    if !is_organizer_date_str(prazo) {
                        return Err(err("Prazo da tarefa inválido."));
                    }
                    Some(prazo.clone())
                }
                None => None,
            };
        }
        if let Some(tags) = &patch.tags {
            updated.tags = tags.clone();
        }
        updated.id = current.id.clone();
        updated.versao = current.versao.saturating_add(1);
        updated.atualizada_em = (self.now)();

        let updated = normalize_task_typed(&updated).ok_or_else(|| err("Tarefa inválida."))?;
        let mut next = state;
        next.tarefas = next
            .tarefas
            .into_iter()
            .map(|task| {
                if task.id == task_id {
                    updated.clone()
                } else {
                    task
                }
            })
            .collect();
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "tarefa atualizada");
        Ok(persisted
            .tarefas
            .into_iter()
            .find(|task| task.id == task_id)
            .unwrap_or(updated))
    }

    pub fn move_task(
        &self,
        id: &str,
        lista: OrganizerListId,
        indice: usize,
        versao_esperada: u32,
    ) -> Result<OrganizerTask, OrganizerError> {
        let _guard = self.lock_write();
        let task_id = require_id(id, "Tarefa inválida.")?;
        let expected = require_version(versao_esperada)?;
        let state = self.get_state();
        let current = state
            .tarefas
            .iter()
            .find(|task| task.id == task_id)
            .ok_or_else(|| err("Tarefa não encontrada."))?;
        if current.versao != expected {
            return Err(err(MSG_TASK_CONFLICT));
        }

        let timestamp = (self.now)();
        let moved = move_task_pure(&state.tarefas, &task_id, lista, indice, expected)
            .map_err(OrganizerError::new)?;
        let moved: Vec<OrganizerTask> = moved
            .into_iter()
            .map(|mut task| {
                if task.id == task_id {
                    task.movida_em = timestamp.clone();
                    task.atualizada_em = timestamp.clone();
                }
                task
            })
            .collect();
        let next = OrganizerState {
            tarefas: moved,
            ..state
        };
        let persisted = self.persist_locked(next)?;
        let updated = persisted
            .tarefas
            .into_iter()
            .find(|task| task.id == task_id)
            .ok_or_else(|| err("Tarefa não encontrada."))?;
        logger::info("organizador", "tarefa movida");
        Ok(updated)
    }

    pub fn remove_task(&self, id: &str, confirmado: bool) -> Result<(), OrganizerError> {
        let _guard = self.lock_write();
        let task_id = require_id(id, "Tarefa inválida.")?;
        if !confirmado {
            return Err(err("Remover tarefa exige confirmação explícita."));
        }
        let state = self.get_state();
        if !state.tarefas.iter().any(|task| task.id == task_id) {
            return Err(err("Tarefa não encontrada."));
        }
        // As referências em planos/revisões são limpas pelo normalizador do estado.
        let tarefas = normalize_all_orders(
            state
                .tarefas
                .into_iter()
                .filter(|task| task.id != task_id)
                .collect(),
        );
        let next = OrganizerState { tarefas, ..state };
        self.persist_locked(next)?;
        logger::info("organizador", "tarefa removida");
        Ok(())
    }

    // ── Frentes ───────────────────────────────────────────────────────────

    pub fn create_frente(
        &self,
        input: &FrenteCreateInput,
    ) -> Result<OrganizerFrente, OrganizerError> {
        let _guard = self.lock_write();
        let state = self.get_state();
        if state.frentes.len() >= ORGANIZER_LIMITS_FRENTES {
            return Err(err("Limite de frentes atingido."));
        }
        let frente = normalize_frente_typed(&OrganizerFrente {
            id: (self.new_id)(),
            nome: input.nome.clone(),
            kind: input.kind.unwrap_or(FrenteKind::Pessoal),
            ativa: input.ativa.unwrap_or(true),
            wip_limit: input.wip_limit,
            cor: input.cor.clone(),
        })
        .ok_or_else(|| err("Frente inválida."))?;

        let mut next = state;
        next.frentes.push(frente.clone());
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "frente criada");
        Ok(persisted
            .frentes
            .into_iter()
            .find(|item| item.id == frente.id)
            .unwrap_or(frente))
    }

    pub fn update_frente(
        &self,
        id: &str,
        patch: &FrenteUpdatePatch,
    ) -> Result<OrganizerFrente, OrganizerError> {
        let _guard = self.lock_write();
        let frente_id = require_id(id, "Frente inválida.")?;
        let state = self.get_state();
        let current = find_frente(&state, &frente_id)
            .cloned()
            .ok_or_else(|| err("Frente não encontrada."))?;
        let mut updated = current.clone();
        if let Some(nome) = &patch.nome {
            updated.nome = nome.clone();
        }
        if let Some(kind) = patch.kind {
            updated.kind = kind;
        }
        if let Some(ativa) = patch.ativa {
            updated.ativa = ativa;
        }
        if let Some(wip_limit) = &patch.wip_limit {
            updated.wip_limit = *wip_limit;
        }
        if let Some(cor) = &patch.cor {
            updated.cor = cor.clone();
        }
        updated.id = current.id.clone();
        let updated = normalize_frente_typed(&updated).ok_or_else(|| err("Frente inválida."))?;

        let mut next = state;
        next.frentes = next
            .frentes
            .into_iter()
            .map(|frente| {
                if frente.id == frente_id {
                    updated.clone()
                } else {
                    frente
                }
            })
            .collect();
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "frente atualizada");
        Ok(persisted
            .frentes
            .into_iter()
            .find(|frente| frente.id == frente_id)
            .unwrap_or(updated))
    }

    pub fn remove_frente(&self, id: &str, confirmado: bool) -> Result<(), OrganizerError> {
        let _guard = self.lock_write();
        let frente_id = require_id(id, "Frente inválida.")?;
        if !confirmado {
            return Err(err("Remover frente exige confirmação explícita."));
        }
        let state = self.get_state();
        if find_frente(&state, &frente_id).is_none() {
            return Err(err("Frente não encontrada."));
        }
        // Nunca apaga em cascata: tarefas/marcos órfãos seriam perdidos em silêncio.
        if state.tarefas.iter().any(|task| task.frente_id == frente_id) {
            return Err(err("A frente ainda tem tarefas; mova-as antes de remover."));
        }
        if state
            .marcos
            .iter()
            .any(|marco| marco.frente_id == frente_id)
        {
            return Err(err(
                "A frente ainda tem marcos; remova-os antes de remover.",
            ));
        }
        let mut next = state;
        next.frentes.retain(|frente| frente.id != frente_id);
        self.persist_locked(next)?;
        logger::info("organizador", "frente removida");
        Ok(())
    }

    // ── Marcos ────────────────────────────────────────────────────────────

    pub fn create_milestone(
        &self,
        input: &MilestoneCreateInput,
    ) -> Result<OrganizerMilestone, OrganizerError> {
        let _guard = self.lock_write();
        let state = self.get_state();
        if state.marcos.len() >= ORGANIZER_LIMITS_MARCOS {
            return Err(err("Limite de marcos atingido."));
        }
        let frente_id = require_id(&input.frente_id, "Frente do marco inválida.")?;
        if find_frente(&state, &frente_id).is_none() {
            return Err(err("Frente do marco não encontrada."));
        }
        if let Some(alvo) = &input.alvo_em {
            if !is_organizer_date_str(alvo) {
                return Err(err("Data-alvo do marco inválida."));
            }
        }
        let timestamp = (self.now)();
        let marco = normalize_milestone_typed(&OrganizerMilestone {
            id: (self.new_id)(),
            frente_id,
            titulo: input.titulo.clone(),
            status: input.status.unwrap_or(MilestoneStatus::Aberto),
            alvo_em: input.alvo_em.clone(),
            criado_em: timestamp.clone(),
            atualizado_em: timestamp,
        })
        .ok_or_else(|| err("Marco inválido."))?;

        let mut next = state;
        next.marcos.push(marco.clone());
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "marco criado");
        Ok(persisted
            .marcos
            .into_iter()
            .find(|item| item.id == marco.id)
            .unwrap_or(marco))
    }

    pub fn update_milestone(
        &self,
        id: &str,
        patch: &MilestoneUpdatePatch,
        confirmado: bool,
    ) -> Result<OrganizerMilestone, OrganizerError> {
        let _guard = self.lock_write();
        let milestone_id = require_id(id, "Marco inválido.")?;
        let state = self.get_state();
        let current = find_milestone(&state, &milestone_id)
            .cloned()
            .ok_or_else(|| err("Marco não encontrado."))?;
        let mut updated = current.clone();
        if let Some(frente_id) = &patch.frente_id {
            let frente_id = require_id(frente_id, "Frente do marco inválida.")?;
            if find_frente(&state, &frente_id).is_none() {
                return Err(err("Frente do marco não encontrada."));
            }
            updated.frente_id = frente_id;
        }
        if let Some(titulo) = &patch.titulo {
            updated.titulo = titulo.clone();
        }
        if let Some(alvo_em) = &patch.alvo_em {
            updated.alvo_em = match alvo_em {
                Some(alvo) => {
                    if !is_organizer_date_str(alvo) {
                        return Err(err("Data-alvo do marco inválida."));
                    }
                    Some(alvo.clone())
                }
                None => None,
            };
        }
        // Congelar é destrutivo para o fluxo (sai da seleção de MIT): só com intenção.
        if patch.status == Some(MilestoneStatus::Congelado)
            && current.status != MilestoneStatus::Congelado
            && !confirmado
        {
            return Err(err("Congelar marco exige confirmação explícita."));
        }
        if let Some(status) = patch.status {
            updated.status = status;
        }
        updated.id = current.id.clone();
        updated.atualizado_em = (self.now)();
        let updated = normalize_milestone_typed(&updated).ok_or_else(|| err("Marco inválido."))?;

        let mut next = state;
        next.marcos = next
            .marcos
            .into_iter()
            .map(|marco| {
                if marco.id == milestone_id {
                    updated.clone()
                } else {
                    marco
                }
            })
            .collect();
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "marco atualizado");
        Ok(persisted
            .marcos
            .into_iter()
            .find(|marco| marco.id == milestone_id)
            .unwrap_or(updated))
    }

    pub fn remove_milestone(&self, id: &str, confirmado: bool) -> Result<(), OrganizerError> {
        let _guard = self.lock_write();
        let milestone_id = require_id(id, "Marco inválido.")?;
        if !confirmado {
            return Err(err("Remover marco exige confirmação explícita."));
        }
        let state = self.get_state();
        if find_milestone(&state, &milestone_id).is_none() {
            return Err(err("Marco não encontrado."));
        }
        let tarefas = state
            .tarefas
            .into_iter()
            .map(|mut task| {
                if task.milestone_id.as_deref() == Some(milestone_id.as_str()) {
                    task.milestone_id = None;
                }
                task
            })
            .collect();
        let marcos = state
            .marcos
            .into_iter()
            .filter(|marco| marco.id != milestone_id)
            .collect();
        let next = OrganizerState {
            tarefas,
            marcos,
            ..state
        };
        self.persist_locked(next)?;
        logger::info("organizador", "marco removido");
        Ok(())
    }

    // ── Plano diário e revisões ───────────────────────────────────────────

    pub fn save_plan(&self, input: &Value) -> Result<OrganizerDailyPlan, OrganizerError> {
        let _guard = self.lock_write();
        let plan = normalize_organizer_plan(input).ok_or_else(|| err("Plano diário inválido."))?;
        let state = self.get_state();
        let existing_created = state
            .planos
            .iter()
            .find(|item| item.data == plan.data)
            .map(|item| item.criado_em.clone());
        let timestamp = (self.now)();
        let OrganizerDailyPlan {
            data,
            blocos,
            mit_task_id,
            ..
        } = plan;
        let saved = OrganizerDailyPlan {
            data: data.clone(),
            blocos,
            mit_task_id,
            criado_em: existing_created.unwrap_or_else(|| timestamp.clone()),
            atualizado_em: timestamp,
        };
        let mut planos: Vec<OrganizerDailyPlan> = state
            .planos
            .into_iter()
            .filter(|item| item.data != data)
            .collect();
        planos.push(saved.clone());
        let next = OrganizerState { planos, ..state };
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "plano diário salvo");
        Ok(persisted
            .planos
            .into_iter()
            .find(|item| item.data == saved.data)
            .unwrap_or(saved))
    }

    pub fn save_daily_review(&self, input: &Value) -> Result<OrganizerDailyReview, OrganizerError> {
        let _guard = self.lock_write();
        let review = normalize_organizer_daily_review(input)
            .ok_or_else(|| err("Revisão diária inválida."))?;
        let state = self.get_state();
        let existing_created = state
            .revisoes_diarias
            .iter()
            .find(|item| item.data == review.data)
            .map(|item| item.criado_em.clone());
        let mut saved = review;
        saved.criado_em = existing_created.unwrap_or_else(|| (self.now)());
        let data = saved.data.clone();
        let mut revisoes_diarias: Vec<OrganizerDailyReview> = state
            .revisoes_diarias
            .into_iter()
            .filter(|item| item.data != data)
            .collect();
        revisoes_diarias.push(saved.clone());
        let next = OrganizerState {
            revisoes_diarias,
            ..state
        };
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "revisão diária salva");
        Ok(persisted
            .revisoes_diarias
            .into_iter()
            .find(|item| item.data == saved.data)
            .unwrap_or(saved))
    }

    pub fn save_weekly_review(
        &self,
        input: &Value,
    ) -> Result<OrganizerWeeklyReview, OrganizerError> {
        let _guard = self.lock_write();
        let review = normalize_organizer_weekly_review(input)
            .ok_or_else(|| err("Revisão semanal inválida."))?;
        let state = self.get_state();
        let existing_created = state
            .revisoes_semanais
            .iter()
            .find(|item| item.semana_inicio == review.semana_inicio)
            .map(|item| item.criado_em.clone());
        let mut saved = review;
        saved.criado_em = existing_created.unwrap_or_else(|| (self.now)());
        let semana_inicio = saved.semana_inicio.clone();
        let mut revisoes_semanais: Vec<OrganizerWeeklyReview> = state
            .revisoes_semanais
            .into_iter()
            .filter(|item| item.semana_inicio != semana_inicio)
            .collect();
        revisoes_semanais.push(saved.clone());
        let next = OrganizerState {
            revisoes_semanais,
            ..state
        };
        let persisted = self.persist_locked(next)?;
        logger::info("organizador", "revisão semanal salva");
        Ok(persisted
            .revisoes_semanais
            .into_iter()
            .find(|item| item.semana_inicio == saved.semana_inicio)
            .unwrap_or(saved))
    }
}

// Testes co-localizados (CRUD, concorrência otimista, cascatas, limites).
#[cfg(test)]
#[path = "domain.test.rs"]
mod tests;
