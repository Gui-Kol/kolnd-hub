//! Testes co-localizados do domínio do Organizador (CRUD, concorrência
//! otimista, cascatas, limites e notificação após escrita).

use super::*;
use crate::organizador::{
    default_organizer_state, normalize_organizer_state, normalize_state_typed, OrganizerFrente,
    OrganizerListId, OrganizerMilestone, OrganizerPriority, OrganizerState, OrganizerTask,
};
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const NOW: &str = "2026-12-08T10:00:00.000Z";
const LATER: &str = "2026-12-08T11:30:00.000Z";

struct FakeStorage {
    state: Mutex<OrganizerState>,
    writes: AtomicUsize,
    fail_unavailable: AtomicBool,
}

impl FakeStorage {
    fn new(state: OrganizerState) -> Self {
        Self {
            state: Mutex::new(normalize_state_typed(&state)),
            writes: AtomicUsize::new(0),
            fail_unavailable: AtomicBool::new(false),
        }
    }
}

impl OrganizerStorage for FakeStorage {
    fn get(&self) -> OrganizerState {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set(&self, state: &OrganizerState) -> Result<(), OrganizerStoreError> {
        if self.fail_unavailable.load(Ordering::SeqCst) {
            return Err(OrganizerStoreError::Unavailable);
        }
        self.writes.fetch_add(1, Ordering::SeqCst);
        *self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = normalize_state_typed(state);
        Ok(())
    }
}

struct Harness {
    domain: OrganizerDomain,
    storage: Arc<FakeStorage>,
    notifications: Arc<Mutex<Vec<OrganizerState>>>,
    now: Arc<Mutex<String>>,
}

impl Harness {
    fn new(initial: OrganizerState) -> Self {
        let storage = Arc::new(FakeStorage::new(initial));
        let notifications = Arc::new(Mutex::new(Vec::new()));
        let now = Arc::new(Mutex::new(NOW.to_owned()));
        let counter = Arc::new(AtomicU64::new(0));
        let now_clock: OrganizerClock = {
            let now = now.clone();
            Arc::new(move || {
                now.lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone()
            })
        };
        let new_id: OrganizerIdGenerator = Arc::new(move || {
            let sequence = counter.fetch_add(1, Ordering::SeqCst) + 1;
            format!("novo-{sequence}")
        });
        let notify: OrganizerNotifier = {
            let notifications = notifications.clone();
            Arc::new(move |state: &OrganizerState| {
                notifications
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push(state.clone());
            })
        };
        let domain = OrganizerDomain::with_deps(storage.clone(), now_clock, new_id, Some(notify));
        Self {
            domain,
            storage,
            notifications,
            now,
        }
    }

    fn set_now(&self, value: &str) {
        *self
            .now
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = value.to_owned();
    }

    fn writes(&self) -> usize {
        self.storage.writes.load(Ordering::SeqCst)
    }

    fn current(&self) -> OrganizerState {
        self.storage.get()
    }

    fn notifications(&self) -> Vec<OrganizerState> {
        self.notifications
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

fn make_task(id: &str, lista: OrganizerListId, ordem: u32) -> OrganizerTask {
    OrganizerTask {
        id: id.to_owned(),
        titulo: format!("Tarefa {id}"),
        descricao: String::new(),
        lista,
        ordem,
        frente_id: "frente-trabalho".to_owned(),
        prioridade: OrganizerPriority::Media,
        milestone_id: None,
        prazo_em: None,
        tags: Vec::new(),
        origem: crate::organizador::OrganizerSource::Manual,
        versao: 1,
        movida_em: NOW.to_owned(),
        criada_em: NOW.to_owned(),
        atualizada_em: NOW.to_owned(),
    }
}

fn state_with_tasks(tasks: Vec<OrganizerTask>) -> OrganizerState {
    OrganizerState {
        tarefas: tasks,
        ..default_organizer_state()
    }
}

fn task_create_input() -> TaskCreateInput {
    TaskCreateInput {
        titulo: "  Entregar relatório  ".to_owned(),
        frente_id: "frente-trabalho".to_owned(),
        descricao: Some("até sexta".to_owned()),
        lista: None,
        prioridade: Some(OrganizerPriority::Alta),
        milestone_id: None,
        prazo_em: None,
        tags: Some(vec!["trabalho".to_owned()]),
        origem: None,
    }
}

#[test]
fn cria_tarefa_com_ordem_densa_versao_timestamps_e_notifica() {
    let h = Harness::new(default_organizer_state());
    let created = h
        .domain
        .create_task(&task_create_input())
        .expect("criar tarefa");
    assert_eq!(created.id, "novo-1");
    assert_eq!(created.titulo, "Entregar relatório");
    assert_eq!(created.lista, OrganizerListId::Backlog);
    assert_eq!(created.ordem, 0);
    assert_eq!(created.prioridade, OrganizerPriority::Alta);
    assert_eq!(created.versao, 1);
    assert_eq!(created.criada_em, NOW);
    assert_eq!(created.movida_em, NOW);
    assert_eq!(created.atualizada_em, NOW);
    assert_eq!(h.current().tarefas.len(), 1);
    let notifications = h.notifications();
    assert_eq!(notifications.len(), 1);
    assert_eq!(notifications[0].tarefas[0].id, "novo-1");
    assert_eq!(h.writes(), 1);

    let second = h
        .domain
        .create_task(&TaskCreateInput {
            titulo: "Segunda".to_owned(),
            frente_id: "frente-trabalho".to_owned(),
            descricao: None,
            lista: Some(OrganizerListId::Executando),
            prioridade: None,
            milestone_id: None,
            prazo_em: None,
            tags: None,
            origem: Some(crate::organizador::OrganizerSource::Absolem),
        })
        .expect("segunda tarefa");
    assert_eq!(second.ordem, 0);
    assert_eq!(second.lista, OrganizerListId::Executando);
    assert_eq!(second.origem, crate::organizador::OrganizerSource::Absolem);
    let backlog_order = h
        .domain
        .create_task(&TaskCreateInput {
            titulo: "Terceira".to_owned(),
            frente_id: "frente-trabalho".to_owned(),
            descricao: None,
            lista: None,
            prioridade: None,
            milestone_id: None,
            prazo_em: None,
            tags: None,
            origem: None,
        })
        .expect("terceira tarefa");
    assert_eq!(backlog_order.ordem, 1);
}

#[test]
fn cria_tarefa_rejeita_frente_marco_prazo_invalidos_e_limite() {
    let h = Harness::new(default_organizer_state());
    let mut input = task_create_input();
    input.frente_id = "ausente".to_owned();
    assert!(h
        .domain
        .create_task(&input)
        .unwrap_err()
        .0
        .contains("não encontrada"));

    let mut input = task_create_input();
    input.milestone_id = Some("marco-ausente".to_owned());
    assert!(h
        .domain
        .create_task(&input)
        .unwrap_err()
        .0
        .contains("Marco"));

    let mut input = task_create_input();
    input.prazo_em = Some("2026-02-30".to_owned());
    assert!(h
        .domain
        .create_task(&input)
        .unwrap_err()
        .0
        .contains("Prazo"));

    let mut input = task_create_input();
    input.titulo = "   ".to_owned();
    assert_eq!(
        h.domain.create_task(&input).unwrap_err().0,
        "Tarefa inválida."
    );

    let tasks: Vec<OrganizerTask> = (0..ORGANIZER_LIMITS_TAREFAS)
        .map(|index| {
            make_task(
                &format!("task-{index}"),
                OrganizerListId::Backlog,
                index as u32,
            )
        })
        .collect();
    let full = Harness::new(state_with_tasks(tasks));
    let error = full.domain.create_task(&task_create_input()).unwrap_err();
    assert!(error.0.contains("Limite"));
    assert_eq!(full.writes(), 0);
    assert_eq!(h.writes(), 0);
}

#[test]
fn atualiza_tarefa_com_concorrencia_otimista_e_preserva_movida_em() {
    let h = Harness::new(state_with_tasks(vec![make_task(
        "task-a",
        OrganizerListId::Backlog,
        0,
    )]));
    h.set_now(LATER);
    let updated = h
        .domain
        .update_task(
            "task-a",
            &TaskUpdatePatch {
                titulo: Some("Tarefa revisada".to_owned()),
                prioridade: Some(OrganizerPriority::Critica),
                tags: Some(vec![
                    "Casa".to_owned(),
                    "casa".to_owned(),
                    "Urgente".to_owned(),
                ]),
                ..TaskUpdatePatch::default()
            },
            1,
        )
        .expect("atualizar");
    assert_eq!(updated.titulo, "Tarefa revisada");
    assert_eq!(updated.prioridade, OrganizerPriority::Critica);
    assert_eq!(updated.tags, vec!["Casa", "Urgente"]);
    assert_eq!(updated.versao, 2);
    assert_eq!(updated.movida_em, NOW);
    assert_eq!(updated.atualizada_em, LATER);
    let conflict = h
        .domain
        .update_task("task-a", &TaskUpdatePatch::default(), 1)
        .unwrap_err();
    assert!(conflict.0.contains("outra sessão"));
    let invalid_version = h
        .domain
        .update_task("task-a", &TaskUpdatePatch::default(), 0)
        .unwrap_err();
    assert!(invalid_version.0.contains("Versão"));
    let missing = h
        .domain
        .update_task("ausente", &TaskUpdatePatch::default(), 1)
        .unwrap_err();
    assert!(missing.0.contains("não encontrada"));
}

#[test]
fn atualiza_tarefa_limpa_marco_prazo_e_valida_referencias() {
    let initial = normalize_organizer_state(&json!({
        "tarefas": [{
            "id": "task-a",
            "titulo": "Tarefa A",
            "frenteId": "frente-trabalho",
            "lista": "backlog",
            "milestoneId": "marco-1",
            "prazoEm": "2026-12-20",
            "versao": 1,
            "movidaEm": NOW,
            "criadaEm": NOW,
            "atualizadaEm": NOW
        }],
        "marcos": [{
            "id": "marco-1",
            "frenteId": "frente-trabalho",
            "titulo": "Entrega",
            "status": "aberto",
            "criadoEm": NOW,
            "atualizadoEm": NOW
        }]
    }));
    let h = Harness::new(initial);
    let cleared = h
        .domain
        .update_task(
            "task-a",
            &TaskUpdatePatch {
                milestone_id: Some(None),
                prazo_em: Some(None),
                descricao: Some("nova descrição".to_owned()),
                ..TaskUpdatePatch::default()
            },
            1,
        )
        .expect("limpar campos");
    assert_eq!(cleared.milestone_id, None);
    assert_eq!(cleared.prazo_em, None);
    assert_eq!(cleared.descricao, "nova descrição");

    let invalid_frente = h
        .domain
        .update_task(
            "task-a",
            &TaskUpdatePatch {
                frente_id: Some("ausente".to_owned()),
                ..TaskUpdatePatch::default()
            },
            2,
        )
        .unwrap_err();
    assert!(invalid_frente.0.contains("Frente da tarefa não encontrada"));
    let invalid_milestone = h
        .domain
        .update_task(
            "task-a",
            &TaskUpdatePatch {
                milestone_id: Some(Some("ausente".to_owned())),
                ..TaskUpdatePatch::default()
            },
            2,
        )
        .unwrap_err();
    assert!(invalid_milestone.0.contains("Marco"));
    let invalid_prazo = h
        .domain
        .update_task(
            "task-a",
            &TaskUpdatePatch {
                prazo_em: Some(Some("2026-02-30".to_owned())),
                ..TaskUpdatePatch::default()
            },
            2,
        )
        .unwrap_err();
    assert!(invalid_prazo.0.contains("Prazo"));
}

#[test]
fn move_tarefa_entre_listas_e_dentro_da_mesma_lista() {
    let h = Harness::new(state_with_tasks(vec![
        make_task("a", OrganizerListId::Backlog, 0),
        make_task("b", OrganizerListId::Backlog, 1),
        make_task("c", OrganizerListId::Backlog, 2),
    ]));
    h.set_now(LATER);
    let moved = h
        .domain
        .move_task("a", OrganizerListId::Backlog, 2, 1)
        .expect("mover no backlog");
    assert_eq!(moved.ordem, 2);
    assert_eq!(moved.versao, 2);
    assert_eq!(moved.movida_em, LATER);
    assert_eq!(moved.atualizada_em, LATER);
    let mut ordered: Vec<(String, u32)> = h
        .current()
        .tarefas
        .into_iter()
        .map(|task| (task.id, task.ordem))
        .collect();
    ordered.sort_by_key(|(_, ordem)| *ordem);
    assert_eq!(
        ordered,
        vec![
            ("b".to_owned(), 0),
            ("c".to_owned(), 1),
            ("a".to_owned(), 2)
        ]
    );

    let to_pronto = h
        .domain
        .move_task("b", OrganizerListId::Pronto, 0, 1)
        .expect("mover para pronto");
    assert_eq!(to_pronto.lista, OrganizerListId::Pronto);
    assert_eq!(to_pronto.versao, 2);
    assert_eq!(to_pronto.ordem, 0);

    let conflict = h
        .domain
        .move_task("b", OrganizerListId::Backlog, 0, 1)
        .unwrap_err();
    assert!(conflict.0.contains("outra sessão"));
    let bad_index = h
        .domain
        .move_task("b", OrganizerListId::Backlog, 99, 2)
        .unwrap_err();
    assert!(bad_index.0.contains("Índice"));
    let missing = h
        .domain
        .move_task("ausente", OrganizerListId::Backlog, 0, 1)
        .unwrap_err();
    assert!(missing.0.contains("não encontrada"));
}

#[test]
fn remove_tarefa_exige_confirmacao_densifica_e_limpa_referencias() {
    let initial = normalize_organizer_state(&json!({
        "tarefas": [
            { "id": "a", "titulo": "A", "frenteId": "frente-trabalho", "lista": "backlog", "ordem": 0, "movidaEm": NOW, "criadaEm": NOW, "atualizadaEm": NOW },
            { "id": "b", "titulo": "B", "frenteId": "frente-trabalho", "lista": "backlog", "ordem": 1, "movidaEm": NOW, "criadaEm": NOW, "atualizadaEm": NOW },
            { "id": "c", "titulo": "C", "frenteId": "frente-trabalho", "lista": "backlog", "ordem": 2, "movidaEm": NOW, "criadaEm": NOW, "atualizadaEm": NOW }
        ],
        "planos": [{
            "data": "2026-12-08",
            "blocos": [{
                "id": "bloco-1", "data": "2026-12-08", "inicio": "09:00", "fim": "10:00",
                "tipo": "foco", "titulo": "Foco", "taskId": "b", "frenteId": "frente-trabalho"
            }],
            "mitTaskId": "b",
            "criadoEm": NOW,
            "atualizadoEm": NOW
        }],
        "revisoesDiarias": [{
            "data": "2026-12-08", "planejadas": 1, "concluidas": 1,
            "mitProximoDiaTaskId": "b", "criadoEm": NOW
        }]
    }));
    let h = Harness::new(initial);
    let not_confirmed = h.domain.remove_task("b", false).unwrap_err();
    assert!(not_confirmed.0.contains("confirmação"));
    h.domain.remove_task("b", true).expect("remover");
    let current = h.current();
    let mut remaining: Vec<(String, u32)> = current
        .tarefas
        .iter()
        .map(|task| (task.id.clone(), task.ordem))
        .collect();
    remaining.sort_by_key(|(_, ordem)| *ordem);
    assert_eq!(remaining, vec![("a".to_owned(), 0), ("c".to_owned(), 1)]);
    assert_eq!(current.planos[0].mit_task_id, None);
    assert_eq!(current.planos[0].blocos[0].task_id, None);
    assert_eq!(current.revisoes_diarias[0].mit_proximo_dia_task_id, None);
    let missing = h.domain.remove_task("ausente", true).unwrap_err();
    assert!(missing.0.contains("não encontrada"));
}

#[test]
fn frentes_crud_com_limites_e_bloqueio_de_remocao() {
    let h = Harness::new(default_organizer_state());
    let frente = h
        .domain
        .create_frente(&FrenteCreateInput {
            nome: "  Estudos ".to_owned(),
            kind: Some(FrenteKind::Projeto),
            ativa: None,
            wip_limit: Some(2),
            cor: Some("#112233".to_owned()),
        })
        .expect("criar frente");
    assert_eq!(frente.id, "novo-1");
    assert_eq!(frente.nome, "Estudos");
    assert_eq!(frente.kind, FrenteKind::Projeto);
    assert!(frente.ativa);
    assert_eq!(frente.wip_limit, Some(2));
    assert_eq!(frente.cor.as_deref(), Some("#112233"));

    let invalid = h
        .domain
        .create_frente(&FrenteCreateInput {
            nome: "   ".to_owned(),
            kind: None,
            ativa: None,
            wip_limit: None,
            cor: None,
        })
        .unwrap_err();
    assert_eq!(invalid.0, "Frente inválida.");

    let updated = h
        .domain
        .update_frente(
            &frente.id,
            &FrenteUpdatePatch {
                nome: Some("Estudos 2".to_owned()),
                ativa: Some(false),
                wip_limit: Some(None),
                cor: Some(None),
                ..FrenteUpdatePatch::default()
            },
        )
        .expect("atualizar frente");
    assert_eq!(updated.nome, "Estudos 2");
    assert!(!updated.ativa);
    assert_eq!(updated.wip_limit, None);
    assert_eq!(updated.cor, None);

    let missing = h
        .domain
        .update_frente("ausente", &FrenteUpdatePatch::default())
        .unwrap_err();
    assert!(missing.0.contains("não encontrada"));

    h.domain.create_task(&task_create_input()).expect("tarefa");
    let with_task = h.domain.remove_frente("frente-trabalho", true).unwrap_err();
    assert!(with_task.0.contains("ainda tem tarefas"));
    let confirm = h.domain.remove_frente(&frente.id, false).unwrap_err();
    assert!(confirm.0.contains("confirmação"));
    h.domain
        .remove_frente(&frente.id, true)
        .expect("remover frente");

    let with_milestone = h
        .domain
        .create_milestone(&MilestoneCreateInput {
            frente_id: "frente-projetos".to_owned(),
            titulo: "Entrega".to_owned(),
            status: None,
            alvo_em: None,
        })
        .expect("marco");
    assert_eq!(with_milestone.frente_id, "frente-projetos");
    let blocked = h.domain.remove_frente("frente-projetos", true).unwrap_err();
    assert!(blocked.0.contains("ainda tem marcos"));

    let frentes: Vec<OrganizerFrente> = (0..ORGANIZER_LIMITS_FRENTES)
        .map(|index| OrganizerFrente {
            id: format!("frente-{index}"),
            nome: format!("Frente {index}"),
            kind: FrenteKind::Pessoal,
            ativa: true,
            wip_limit: None,
            cor: None,
        })
        .collect();
    let full = Harness::new(OrganizerState {
        frentes,
        ..default_organizer_state()
    });
    let limit = full
        .domain
        .create_frente(&FrenteCreateInput {
            nome: "Excedente".to_owned(),
            kind: None,
            ativa: None,
            wip_limit: None,
            cor: None,
        })
        .unwrap_err();
    assert!(limit.0.contains("Limite"));
}

#[test]
fn marcos_crud_com_confirmacao_para_congelar_e_cascata() {
    let h = Harness::new(default_organizer_state());
    let marco = h
        .domain
        .create_milestone(&MilestoneCreateInput {
            frente_id: "frente-trabalho".to_owned(),
            titulo: "  Entrega  ".to_owned(),
            status: None,
            alvo_em: Some("2026-12-20".to_owned()),
        })
        .expect("criar marco");
    assert_eq!(marco.titulo, "Entrega");
    assert_eq!(marco.status, MilestoneStatus::Aberto);
    assert_eq!(marco.alvo_em.as_deref(), Some("2026-12-20"));
    assert_eq!(marco.criado_em, NOW);
    assert_eq!(marco.atualizado_em, NOW);

    let missing_confirmation = h
        .domain
        .update_milestone(
            &marco.id,
            &MilestoneUpdatePatch {
                status: Some(MilestoneStatus::Congelado),
                ..MilestoneUpdatePatch::default()
            },
            false,
        )
        .unwrap_err();
    assert!(missing_confirmation.0.contains("confirmação"));
    h.set_now(LATER);
    let frozen = h
        .domain
        .update_milestone(
            &marco.id,
            &MilestoneUpdatePatch {
                status: Some(MilestoneStatus::Congelado),
                titulo: Some("Entrega final".to_owned()),
                ..MilestoneUpdatePatch::default()
            },
            true,
        )
        .expect("congelar marco");
    assert_eq!(frozen.status, MilestoneStatus::Congelado);
    assert_eq!(frozen.titulo, "Entrega final");
    assert_eq!(frozen.atualizado_em, LATER);

    let invalid_frente = h
        .domain
        .update_milestone(
            &marco.id,
            &MilestoneUpdatePatch {
                frente_id: Some("ausente".to_owned()),
                ..MilestoneUpdatePatch::default()
            },
            true,
        )
        .unwrap_err();
    assert!(invalid_frente.0.contains("Frente do marco não encontrada"));
    let invalid_date = h
        .domain
        .update_milestone(
            &marco.id,
            &MilestoneUpdatePatch {
                alvo_em: Some(Some("2026-02-30".to_owned())),
                ..MilestoneUpdatePatch::default()
            },
            true,
        )
        .unwrap_err();
    assert!(invalid_date.0.contains("Data-alvo"));

    let missing_frente = h
        .domain
        .create_milestone(&MilestoneCreateInput {
            frente_id: "ausente".to_owned(),
            titulo: "Outro".to_owned(),
            status: None,
            alvo_em: None,
        })
        .unwrap_err();
    assert!(missing_frente.0.contains("Frente do marco não encontrada"));
    let bad_date = h
        .domain
        .create_milestone(&MilestoneCreateInput {
            frente_id: "frente-trabalho".to_owned(),
            titulo: "Outro".to_owned(),
            status: None,
            alvo_em: Some("2026-02-30".to_owned()),
        })
        .unwrap_err();
    assert!(bad_date.0.contains("Data-alvo"));
    let missing = h
        .domain
        .update_milestone("ausente", &MilestoneUpdatePatch::default(), true)
        .unwrap_err();
    assert!(missing.0.contains("não encontrado"));

    let task = h
        .domain
        .create_task(&TaskCreateInput {
            titulo: "Tarefa com marco".to_owned(),
            frente_id: "frente-trabalho".to_owned(),
            descricao: None,
            lista: None,
            prioridade: None,
            milestone_id: Some(marco.id.clone()),
            prazo_em: None,
            tags: None,
            origem: None,
        })
        .expect("tarefa com marco");
    assert_eq!(task.milestone_id.as_deref(), Some(marco.id.as_str()));
    let not_confirmed = h.domain.remove_milestone(&marco.id, false).unwrap_err();
    assert!(not_confirmed.0.contains("confirmação"));
    h.domain
        .remove_milestone(&marco.id, true)
        .expect("remover marco");
    let current = h.current();
    assert!(current.marcos.is_empty());
    assert_eq!(current.tarefas[0].milestone_id, None);
    let missing_remove = h.domain.remove_milestone(&marco.id, true).unwrap_err();
    assert!(missing_remove.0.contains("não encontrado"));

    let marcos: Vec<OrganizerMilestone> = (0..ORGANIZER_LIMITS_MARCOS)
        .map(|index| OrganizerMilestone {
            id: format!("marco-{index}"),
            frente_id: "frente-trabalho".to_owned(),
            titulo: format!("Marco {index}"),
            status: MilestoneStatus::Aberto,
            alvo_em: None,
            criado_em: NOW.to_owned(),
            atualizado_em: NOW.to_owned(),
        })
        .collect();
    let full = Harness::new(OrganizerState {
        marcos,
        ..default_organizer_state()
    });
    let limit = full
        .domain
        .create_milestone(&MilestoneCreateInput {
            frente_id: "frente-trabalho".to_owned(),
            titulo: "Excedente".to_owned(),
            status: None,
            alvo_em: None,
        })
        .unwrap_err();
    assert!(limit.0.contains("Limite"));
}

#[test]
fn salva_plano_preserva_criado_em_e_rejeita_sobreposicao() {
    let h = Harness::new(state_with_tasks(vec![make_task(
        "task-1",
        OrganizerListId::Backlog,
        0,
    )]));
    let plan = json!({
        "data": "2026-12-08",
        "blocos": [
            {
                "id": "bloco-1",
                "data": "2026-12-08",
                "inicio": "09:00",
                "fim": "10:00",
                "tipo": "foco",
                "titulo": "Foco",
                "taskId": "task-1",
                "frenteId": "frente-trabalho"
            }
        ],
        "mitTaskId": "task-1",
        "criadoEm": NOW,
        "atualizadoEm": NOW
    });
    let first = h.domain.save_plan(&plan).expect("salvar plano");
    assert_eq!(first.criado_em, NOW);
    assert_eq!(first.atualizado_em, NOW);
    assert_eq!(first.mit_task_id.as_deref(), Some("task-1"));

    h.set_now(LATER);
    let second = h
        .domain
        .save_plan(&json!({
            "data": "2026-12-08",
            "blocos": [],
            "mitTaskId": "ausente"
        }))
        .expect("atualizar plano");
    assert_eq!(second.criado_em, NOW);
    assert_eq!(second.atualizado_em, LATER);
    assert_eq!(second.mit_task_id, None);
    assert_eq!(h.current().planos.len(), 1);

    let overlap = h
        .domain
        .save_plan(&json!({
            "data": "2026-12-08",
            "blocos": [
                { "id": "bloco-1", "data": "2026-12-08", "inicio": "09:00", "fim": "10:00", "tipo": "foco", "titulo": "Foco" },
                { "id": "bloco-2", "data": "2026-12-08", "inicio": "09:30", "fim": "10:30", "tipo": "foco", "titulo": "Outro" }
            ]
        }))
        .unwrap_err();
    assert_eq!(overlap.0, "Plano diário inválido.");
    let invalid = h
        .domain
        .save_plan(&json!({ "data": "2026-02-30", "blocos": [] }))
        .unwrap_err();
    assert_eq!(invalid.0, "Plano diário inválido.");
}

#[test]
fn salva_revisoes_diaria_e_semanal_substituindo_pela_chave() {
    let h = Harness::new(default_organizer_state());
    let daily = h
        .domain
        .save_daily_review(&json!({
            "data": "2026-12-08",
            "planejadas": 4,
            "concluidas": 3,
            "gargalos": ["contexto"],
            "observacoes": ""
        }))
        .expect("salvar revisão diária");
    assert!((daily.taxa_conclusao - 0.75).abs() < f64::EPSILON);
    assert_eq!(daily.criado_em, NOW);
    h.set_now(LATER);
    let updated = h
        .domain
        .save_daily_review(&json!({
            "data": "2026-12-08",
            "planejadas": 5,
            "concluidas": 5,
            "gargalos": [],
            "observacoes": "ok"
        }))
        .expect("atualizar revisão diária");
    assert_eq!(updated.criado_em, NOW);
    assert_eq!(h.current().revisoes_diarias.len(), 1);
    let invalid_daily = h
        .domain
        .save_daily_review(&json!({ "data": "2026-12-08" }))
        .unwrap_err();
    assert_eq!(invalid_daily.0, "Revisão diária inválida.");

    let weekly = h
        .domain
        .save_weekly_review(&json!({
            "semanaInicio": "2026-12-07",
            "porFrente": [
                { "frenteId": "frente-trabalho", "concluidas": 2, "abertas": 1, "marcosAbertos": 0 },
                { "frenteId": "frente-ausente", "concluidas": 1, "abertas": 0, "marcosAbertos": 0 }
            ],
            "tarefasTravadas": [
                { "taskId": "task-ausente", "diasParada": 9, "decisao": "agendar" }
            ]
        }))
        .expect("salvar revisão semanal");
    assert_eq!(weekly.semana_inicio, "2026-12-07");
    assert_eq!(weekly.criado_em, LATER);
    let current = h.current();
    assert_eq!(current.revisoes_semanais.len(), 1);
    assert_eq!(current.revisoes_semanais[0].por_frente.len(), 1);
    assert!(current.revisoes_semanais[0].tarefas_travadas.is_empty());

    h.set_now("2026-12-08T12:00:00.000Z");
    let updated_weekly = h
        .domain
        .save_weekly_review(&json!({
            "semanaInicio": "2026-12-07",
            "porFrente": [],
            "tarefasTravadas": []
        }))
        .expect("atualizar revisão semanal");
    assert_eq!(updated_weekly.criado_em, LATER);
    assert_eq!(h.current().revisoes_semanais.len(), 1);
    let invalid_weekly = h
        .domain
        .save_weekly_review(&json!({ "semanaInicio": "2026-12-07", "porFrente": [] }))
        .unwrap_err();
    assert_eq!(invalid_weekly.0, "Revisão semanal inválida.");
}

#[test]
fn erro_de_persistencia_propaga_mensagem_e_nao_notifica() {
    let h = Harness::new(default_organizer_state());
    h.storage.fail_unavailable.store(true, Ordering::SeqCst);
    let error = h.domain.create_task(&task_create_input()).unwrap_err();
    assert_eq!(error.0, "Store persistente indisponível.");
    assert!(h.notifications().is_empty());
}

#[test]
fn get_state_e_list_tasks_normalizam_o_snapshot() {
    let h = Harness::new(state_with_tasks(vec![make_task(
        "a",
        OrganizerListId::Backlog,
        5,
    )]));
    let state = h.domain.get_state();
    assert_eq!(state.tarefas[0].ordem, 0);
    assert_eq!(h.domain.list_tasks().len(), 1);
    let error = h.domain.get_state();
    assert_eq!(error.frentes.len(), 4);
}
