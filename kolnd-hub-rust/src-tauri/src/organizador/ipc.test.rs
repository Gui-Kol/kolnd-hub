//! Testes co-localizados dos validadores Task 04 e dos handlers dos 14 canais
//! IPC do Organizador.

use super::*;
use crate::ipc::IpcErrorCode;
use crate::organizador::default_organizer_state;
use crate::organizador::domain::OrganizerDomain;
use crate::organizador::store::{OrganizerStorage, OrganizerStoreError};
use serde_json::json;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const NOW: &str = "2026-12-08T10:00:00.000Z";

struct IpcStorage {
    state: Mutex<OrganizerState>,
    writes: AtomicUsize,
}

impl IpcStorage {
    fn new(initial: OrganizerState) -> Self {
        Self {
            state: Mutex::new(initial),
            writes: AtomicUsize::new(0),
        }
    }

    fn writes(&self) -> usize {
        self.writes.load(Ordering::SeqCst)
    }

    fn current(&self) -> OrganizerState {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl OrganizerStorage for IpcStorage {
    fn get(&self) -> OrganizerState {
        self.current()
    }

    fn set(&self, state: &OrganizerState) -> Result<(), OrganizerStoreError> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        *self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = state.clone();
        Ok(())
    }
}

struct IpcHarness {
    domain: OrganizerDomain,
    storage: Arc<IpcStorage>,
    notifications: Arc<Mutex<Vec<OrganizerState>>>,
}

fn harness() -> IpcHarness {
    let storage = Arc::new(IpcStorage::new(default_organizer_state()));
    let notifications = Arc::new(Mutex::new(Vec::new()));
    let counter = Arc::new(AtomicU64::new(0));
    let clock: crate::organizador::domain::OrganizerClock = Arc::new(|| NOW.to_owned());
    let new_id: crate::organizador::domain::OrganizerIdGenerator =
        Arc::new(move || format!("novo-{}", counter.fetch_add(1, Ordering::SeqCst) + 1));
    let notify: crate::organizador::domain::OrganizerNotifier = {
        let notifications = notifications.clone();
        Arc::new(move |state: &OrganizerState| {
            notifications
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(state.clone());
        })
    };
    IpcHarness {
        domain: OrganizerDomain::with_deps(storage.clone(), clock, new_id, Some(notify)),
        storage,
        notifications,
    }
}

fn expect_ok<T>(response: IpcResponse<T>) -> T {
    assert!(response.success, "esperava sucesso: {:?}", response.error);
    response.data.expect("data presente")
}

fn expect_error<T>(response: IpcResponse<T>) -> IpcError {
    assert!(!response.success);
    assert!(response.data.is_none());
    response.error.expect("erro presente")
}

#[test]
fn valida_payload_de_criacao_de_tarefa() {
    let parsed = read_task_create_payload(&json!({
        "titulo": "  Tarefa  ",
        "frenteId": " frente-trabalho ",
        "descricao": "  detalhe  ",
        "lista": "pronto",
        "prioridade": "alta",
        "origem": "absolem",
        "milestoneId": " marco-1 ",
        "prazoEm": "2026-12-20",
        "tags": [" Casa ", "Trabalho"]
    }))
    .expect("payload válido");
    assert_eq!(parsed.titulo, "Tarefa");
    assert_eq!(parsed.frente_id, "frente-trabalho");
    assert_eq!(parsed.descricao.as_deref(), Some("detalhe"));
    assert_eq!(parsed.lista, Some(OrganizerListId::Pronto));
    assert_eq!(parsed.prioridade, Some(OrganizerPriority::Alta));
    assert_eq!(parsed.origem, Some(OrganizerSource::Absolem));
    assert_eq!(parsed.milestone_id.as_deref(), Some("marco-1"));
    assert_eq!(parsed.prazo_em.as_deref(), Some("2026-12-20"));
    assert_eq!(
        parsed.tags,
        Some(vec!["Casa".to_owned(), "Trabalho".to_owned()])
    );

    let minimal = read_task_create_payload(&json!({
        "titulo": "Tarefa",
        "frenteId": "frente-trabalho",
        "descricao": "",
        "milestoneId": null,
        "prazoEm": null
    }))
    .expect("mínimo");
    assert_eq!(minimal.descricao.as_deref(), Some(""));
    assert_eq!(minimal.milestone_id, None);
    assert_eq!(minimal.prazo_em, None);

    for value in [
        json!(null),
        json!([]),
        json!({ "frenteId": "frente-trabalho" }),
        json!({ "titulo": "Tarefa" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "campoExtra": "SEGREDO" }),
        json!({ "titulo": "x".repeat(161), "frenteId": "frente-trabalho" }),
        json!({ "titulo": "Tarefa", "frenteId": "x".repeat(101) }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "lista": "arquivada" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "prioridade": "urgente" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "origem": "ia" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "prazoEm": "31/02/2026" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "milestoneId": "" }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "descricao": 5 }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "descricao": "x".repeat(4_001) }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "tags": vec!["x"; 9] }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "tags": ["x".repeat(25)] }),
        json!({ "titulo": "Tarefa", "frenteId": "frente-trabalho", "tags": "x" }),
    ] {
        let error = read_task_create_payload(&value).expect_err("deveria rejeitar");
        let message = error.to_string();
        assert!(!message.contains("SEGREDO"));
        assert!(!message.is_empty());
    }
}

#[test]
fn valida_payloads_de_update_e_move_de_tarefa() {
    let parsed = read_task_update_payload(&json!({
        "id": " task-1 ",
        "versaoEsperada": 2,
        "patch": {
            "titulo": " Novo ",
            "descricao": "",
            "frenteId": "frente-projetos",
            "prioridade": "critica",
            "milestoneId": null,
            "prazoEm": "2026-12-20",
            "tags": ["Casa"]
        }
    }))
    .expect("update válido");
    assert_eq!(parsed.id, "task-1");
    assert_eq!(parsed.versao_esperada, 2);
    assert_eq!(parsed.patch.titulo.as_deref(), Some("Novo"));
    assert_eq!(parsed.patch.descricao.as_deref(), Some(""));
    assert_eq!(parsed.patch.frente_id.as_deref(), Some("frente-projetos"));
    assert_eq!(parsed.patch.milestone_id, Some(None));
    assert_eq!(parsed.patch.prazo_em, Some(Some("2026-12-20".to_owned())));

    let empty_patch = read_task_update_payload(&json!({
        "id": "task-1",
        "versaoEsperada": 1,
        "patch": {}
    }))
    .expect("patch vazio");
    assert_eq!(empty_patch.patch, TaskUpdatePatch::default());

    let clears = read_task_update_payload(&json!({
        "id": "task-1",
        "versaoEsperada": 1,
        "patch": { "milestoneId": "marco-1", "prazoEm": null }
    }))
    .expect("patch com marco");
    assert_eq!(clears.patch.milestone_id, Some(Some("marco-1".to_owned())));
    assert_eq!(clears.patch.prazo_em, Some(None));

    for value in [
        json!({ "id": "task-1", "patch": {}, "versaoEsperada": 1, "extra": true }),
        json!({ "id": "task-1", "patch": [], "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": { "lista": "pronto" }, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": { "titulo": "" }, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": { "descricao": 2 }, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": { "milestoneId": 2 }, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": { "prazoEm": "31/02/2026" }, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "patch": {}, "versaoEsperada": 0 }),
        json!({ "id": "task-1", "patch": {}, "versaoEsperada": -1 }),
        json!({ "id": "task-1", "patch": {}, "versaoEsperada": 1.5 }),
        json!({ "id": "", "patch": {}, "versaoEsperada": 1 }),
    ] {
        read_task_update_payload(&value).expect_err("update inválido");
    }

    let move_payload = read_task_move_payload(&json!({
        "id": "task-1",
        "lista": "executando",
        "indice": 0,
        "versaoEsperada": 1
    }))
    .expect("move válido");
    assert_eq!(move_payload.lista, OrganizerListId::Executando);
    assert_eq!(move_payload.indice, 0);
    for value in [
        json!({ "id": "task-1", "lista": "arquivada", "indice": 0, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "lista": "backlog", "indice": -1, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "lista": "backlog", "indice": 1.5, "versaoEsperada": 1 }),
        json!({ "id": "task-1", "lista": "backlog", "indice": 0, "versaoEsperada": 0 }),
        json!({ "id": "task-1", "lista": "backlog", "indice": 0 }),
    ] {
        read_task_move_payload(&value).expect_err("move inválido");
    }
}

#[test]
fn valida_payloads_de_remocao() {
    let parsed = read_remove_payload(
        &json!({ "id": " task-1 ", "confirmado": true }),
        "Tarefa inválida.",
    )
    .expect("remoção válida");
    assert_eq!(parsed.id, "task-1");

    for value in [
        json!({ "id": "task-1", "confirmado": false }),
        json!({ "id": "task-1" }),
        json!({ "id": "task-1", "confirmado": "sim" }),
        json!({ "id": "task-1", "confirmado": true, "extra": 1 }),
        json!({ "id": "", "confirmado": true }),
        json!(null),
    ] {
        read_remove_payload(&value, "Tarefa inválida.").expect_err("remoção inválida");
    }
}

#[test]
fn valida_payloads_de_frente_e_marco() {
    let frente = read_frente_create_payload(&json!({
        "nome": " Estudos ",
        "kind": "projeto",
        "ativa": false,
        "wipLimit": 4,
        "cor": " #112233 "
    }))
    .expect("frente válida");
    assert_eq!(frente.nome, "Estudos");
    assert_eq!(frente.kind, Some(FrenteKind::Projeto));
    assert_eq!(frente.ativa, Some(false));
    assert_eq!(frente.wip_limit, Some(4));
    assert_eq!(frente.cor.as_deref(), Some("#112233"));

    let minimal =
        read_frente_create_payload(&json!({ "nome": "X", "wipLimit": null, "cor": null }))
            .expect("frente mínima");
    assert_eq!(minimal.wip_limit, None);
    assert_eq!(minimal.cor, None);

    for value in [
        json!({ "nome": "" }),
        json!({ "nome": "x".repeat(121) }),
        json!({ "nome": "X", "kind": "outro" }),
        json!({ "nome": "X", "ativa": "nao" }),
        json!({ "nome": "X", "wipLimit": 0 }),
        json!({ "nome": "X", "wipLimit": 2_001 }),
        json!({ "nome": "X", "wipLimit": "2" }),
        json!({ "nome": "X", "cor": "vermelho" }),
        json!({ "nome": "X", "cor": "#123" }),
        json!({ "nome": "X", "extra": 1 }),
    ] {
        read_frente_create_payload(&value).expect_err("frente inválida");
    }

    let update = read_frente_update_payload(&json!({
        "id": "frente-1",
        "patch": { "nome": " Nova ", "kind": "lazer", "ativa": true, "wipLimit": null, "cor": null }
    }))
    .expect("update de frente válido");
    assert_eq!(update.id, "frente-1");
    assert_eq!(update.patch.nome.as_deref(), Some("Nova"));
    assert_eq!(update.patch.kind, Some(FrenteKind::Lazer));
    assert_eq!(update.patch.ativa, Some(true));
    assert_eq!(update.patch.wip_limit, Some(None));
    assert_eq!(update.patch.cor, Some(None));
    for value in [
        json!({ "id": "frente-1", "patch": { "nome": "" } }),
        json!({ "id": "frente-1", "patch": { "cor": "azul" } }),
        json!({ "id": "frente-1", "patch": { "extra": 1 } }),
        json!({ "id": "frente-1", "patch": [] }),
        json!({ "id": "", "patch": {} }),
        json!({ "id": "frente-1" }),
    ] {
        read_frente_update_payload(&value).expect_err("update de frente inválido");
    }

    let milestone = read_milestone_create_payload(&json!({
        "frenteId": " frente-trabalho ",
        "titulo": " Entrega ",
        "status": "concluido",
        "alvoEm": "2026-12-20"
    }))
    .expect("marco válido");
    assert_eq!(milestone.frente_id, "frente-trabalho");
    assert_eq!(milestone.titulo, "Entrega");
    assert_eq!(milestone.status, Some(MilestoneStatus::Concluido));
    assert_eq!(milestone.alvo_em.as_deref(), Some("2026-12-20"));

    let milestone_min = read_milestone_create_payload(&json!({
        "frenteId": "frente-trabalho",
        "titulo": "Entrega",
        "status": null,
        "alvoEm": null
    }));
    // `status`/`alvoEm` explícitos como null não são aceitos por enum/date
    // (o contrato usa ausência para "padrão"/"sem data").
    milestone_min.expect_err("null explícito em status");
    for value in [
        json!({ "frenteId": "frente-trabalho" }),
        json!({ "frenteId": "frente-trabalho", "titulo": "x", "status": "sumido" }),
        json!({ "frenteId": "frente-trabalho", "titulo": "x", "alvoEm": "2026-02-30" }),
        json!({ "frenteId": "frente-trabalho", "titulo": "", "alvoEm": null }),
        json!({ "frenteId": "frente-trabalho", "titulo": "x", "extra": 1 }),
    ] {
        read_milestone_create_payload(&value).expect_err("marco inválido");
    }

    let update = read_milestone_update_payload(&json!({
        "id": "marco-1",
        "patch": { "frenteId": "frente-projetos", "titulo": " Novo ", "status": "congelado", "alvoEm": null },
        "confirmado": true
    }))
    .expect("update de marco válido");
    assert_eq!(update.id, "marco-1");
    assert!(update.confirmado);
    assert_eq!(update.patch.frente_id.as_deref(), Some("frente-projetos"));
    assert_eq!(update.patch.titulo.as_deref(), Some("Novo"));
    assert_eq!(update.patch.status, Some(MilestoneStatus::Congelado));
    assert_eq!(update.patch.alvo_em, Some(None));

    let without_confirm = read_milestone_update_payload(&json!({
        "id": "marco-1",
        "patch": {}
    }))
    .expect("update sem confirmação");
    assert!(!without_confirm.confirmado);

    for value in [
        json!({ "id": "marco-1", "patch": {}, "confirmado": "sim" }),
        json!({ "id": "marco-1", "patch": { "status": "sumido" } }),
        json!({ "id": "marco-1", "patch": { "alvoEm": "31/02/2026" } }),
        json!({ "id": "marco-1", "patch": { "titulo": "" } }),
        json!({ "id": "marco-1", "patch": { "extra": true } }),
        json!({ "id": "", "patch": {} }),
    ] {
        read_milestone_update_payload(&value).expect_err("update de marco inválido");
    }
}

#[test]
fn valida_payloads_de_plano_e_revisoes() {
    let plano = json!({ "data": "2026-12-08", "blocos": [] });
    assert_eq!(
        read_plan_save_payload(&json!({ "plano": plano })).expect("plano válido"),
        plano
    );
    for value in [
        json!({}),
        json!({ "plano": null }),
        json!({ "plano": [] }),
        json!({ "plano": { "data": "2026-02-30", "blocos": [] } }),
        json!({ "plano": { "data": "2026-12-08" } }),
        json!({ "plano": { "data": "2026-12-08", "blocos": vec![json!({}); 25] } }),
        json!({ "plano": plano, "extra": true }),
    ] {
        read_plan_save_payload(&value).expect_err("plano inválido");
    }

    let diaria = json!({ "data": "2026-12-08", "planejadas": 3, "concluidas": 2 });
    assert_eq!(
        read_daily_review_payload(&json!({ "revisao": diaria })).expect("revisão diária válida"),
        diaria
    );
    for value in [
        json!({}),
        json!({ "revisao": null }),
        json!({ "revisao": [] }),
        json!({ "revisao": { "data": "2026-12-08", "planejadas": 3 } }),
        json!({ "revisao": { "data": "2026-12-08", "planejadas": -1, "concluidas": 0 } }),
        json!({ "revisao": { "data": "2026-12-08", "planejadas": 1.5, "concluidas": 0 } }),
        json!({ "revisao": { "data": "2026-02-30", "planejadas": 1, "concluidas": 0 } }),
        json!({ "revisao": diaria, "extra": true }),
    ] {
        read_daily_review_payload(&value).expect_err("revisão diária inválida");
    }

    let semanal = json!({ "semanaInicio": "2026-12-07", "porFrente": [], "tarefasTravadas": [] });
    assert_eq!(
        read_weekly_review_payload(&json!({ "revisao": semanal })).expect("revisão semanal válida"),
        semanal
    );
    for value in [
        json!({}),
        json!({ "revisao": "x" }),
        json!({ "revisao": { "semanaInicio": "2026-12-07", "porFrente": [] } }),
        json!({ "revisao": { "semanaInicio": "2026-12-07", "tarefasTravadas": [] } }),
        json!({ "revisao": { "semanaInicio": "2026-02-30", "porFrente": [], "tarefasTravadas": [] } }),
        json!({ "revisao": { "semanaInicio": "2026-12-07", "porFrente": "x", "tarefasTravadas": [] } }),
    ] {
        read_weekly_review_payload(&value).expect_err("revisão semanal inválida");
    }
}

#[test]
fn handlers_dos_14_canais_funcionam_de_ponta_a_ponta() {
    let h = harness();

    let state = expect_ok(handle_organizador_get(&h.domain));
    assert_eq!(state.frentes.len(), 4);

    let task = expect_ok(handle_task_create(
        &h.domain,
        &json!({
            "titulo": "Tarefa A",
            "frenteId": "frente-trabalho",
            "prioridade": "alta",
            "tags": ["Casa"]
        }),
    ));
    assert_eq!(task.id, "novo-1");
    assert_eq!(task.lista, OrganizerListId::Backlog);

    let updated = expect_ok(handle_task_update(
        &h.domain,
        &json!({
            "id": task.id,
            "versaoEsperada": 1,
            "patch": { "titulo": "Tarefa B", "descricao": "detalhe" }
        }),
    ));
    assert_eq!(updated.titulo, "Tarefa B");
    assert_eq!(updated.versao, 2);

    let moved = expect_ok(handle_task_move(
        &h.domain,
        &json!({
            "id": task.id,
            "lista": "executando",
            "indice": 0,
            "versaoEsperada": 2
        }),
    ));
    assert_eq!(moved.lista, OrganizerListId::Executando);
    assert_eq!(moved.versao, 3);

    let frente = expect_ok(handle_frente_create(
        &h.domain,
        &json!({ "nome": "Estudos", "kind": "projeto", "cor": "#112233" }),
    ));
    assert_eq!(frente.nome, "Estudos");
    let frente = expect_ok(handle_frente_update(
        &h.domain,
        &json!({ "id": frente.id, "patch": { "ativa": false, "wipLimit": 2 } }),
    ));
    assert!(!frente.ativa);
    assert_eq!(frente.wip_limit, Some(2));
    assert_eq!(
        expect_ok(handle_frente_remove(
            &h.domain,
            &json!({ "id": frente.id, "confirmado": true })
        )),
        OrganizerRemoveResult { ok: true }
    );

    let marco = expect_ok(handle_milestone_create(
        &h.domain,
        &json!({ "frenteId": "frente-trabalho", "titulo": "Entrega", "alvoEm": "2026-12-20" }),
    ));
    let frozen_error = expect_error(handle_milestone_update(
        &h.domain,
        &json!({ "id": marco.id, "patch": { "status": "congelado" } }),
    ));
    assert_eq!(frozen_error.code, IpcErrorCode::InvalidArgument);
    assert!(frozen_error.message.contains("confirmação"));
    let frozen = expect_ok(handle_milestone_update(
        &h.domain,
        &json!({ "id": marco.id, "patch": { "status": "congelado" }, "confirmado": true }),
    ));
    assert_eq!(frozen.status, MilestoneStatus::Congelado);
    assert_eq!(
        expect_ok(handle_milestone_remove(
            &h.domain,
            &json!({ "id": marco.id, "confirmado": true })
        )),
        OrganizerRemoveResult { ok: true }
    );

    let plan = expect_ok(handle_plan_save(
        &h.domain,
        &json!({
            "plano": {
                "data": "2026-12-08",
                "blocos": [{
                    "id": "bloco-1",
                    "data": "2026-12-08",
                    "inicio": "09:00",
                    "fim": "10:00",
                    "tipo": "foco",
                    "titulo": "Foco",
                    "taskId": task.id
                }],
                "mitTaskId": task.id
            }
        }),
    ));
    assert_eq!(plan.data, "2026-12-08");
    assert_eq!(plan.blocos.len(), 1);

    let daily = expect_ok(handle_daily_review_save(
        &h.domain,
        &json!({
            "revisao": {
                "data": "2026-12-08",
                "planejadas": 4,
                "concluidas": 3,
                "gargalos": ["contexto"],
                "observacoes": "ok"
            }
        }),
    ));
    assert!((daily.taxa_conclusao - 0.75).abs() < f64::EPSILON);

    let weekly = expect_ok(handle_weekly_review_save(
        &h.domain,
        &json!({
            "revisao": {
                "semanaInicio": "2026-12-07",
                "porFrente": [
                    { "frenteId": "frente-trabalho", "concluidas": 1, "abertas": 1, "marcosAbertos": 0 }
                ],
                "tarefasTravadas": [
                    { "taskId": task.id, "diasParada": 8, "decisao": "agendar" }
                ]
            }
        }),
    ));
    assert_eq!(weekly.semana_inicio, "2026-12-07");

    assert_eq!(
        expect_ok(handle_task_remove(
            &h.domain,
            &json!({ "id": task.id, "confirmado": true })
        )),
        OrganizerRemoveResult { ok: true }
    );
    let after = expect_ok(handle_organizador_get(&h.domain));
    assert!(after.tarefas.is_empty());
    assert_eq!(after.planos[0].mit_task_id, None);
    assert_eq!(after.planos[0].blocos[0].task_id, None);
    assert!(after.revisoes_semanais[0].tarefas_travadas.is_empty());

    // Cada escrita bem-sucedida notificou o snapshot normalizado (evento
    // `organizador:changed` no shell) e persistiu no store.
    let notifications = h
        .notifications
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    assert_eq!(notifications.len(), h.storage.writes());
    assert_eq!(notifications.len(), 13);
    assert!(notifications
        .last()
        .expect("último snapshot")
        .tarefas
        .is_empty());
    assert_eq!(h.storage.current().revisoes_semanais.len(), 1);
}

#[test]
fn handlers_rejeitam_payloads_invalidos_sem_tocar_no_store() {
    let h = harness();
    let writes_before = h.storage.writes();

    assert!(!handle_task_create(&h.domain, &json!({ "titulo": "x" })).success);
    assert!(
        !handle_task_update(
            &h.domain,
            &json!({ "id": "task-1", "patch": {}, "versaoEsperada": 0 })
        )
        .success
    );
    assert!(
        !handle_task_move(
            &h.domain,
            &json!({ "id": "task-1", "lista": "x", "indice": 0, "versaoEsperada": 1 })
        )
        .success
    );
    assert!(
        !handle_task_remove(&h.domain, &json!({ "id": "task-1", "confirmado": false })).success
    );
    assert!(!handle_frente_create(&h.domain, &json!({ "nome": "" })).success);
    assert!(
        !handle_frente_update(&h.domain, &json!({ "id": "frente-trabalho", "patch": [] })).success
    );
    assert!(!handle_frente_remove(&h.domain, &json!({ "id": "frente-trabalho" })).success);
    assert!(
        !handle_milestone_create(
            &h.domain,
            &json!({ "frenteId": "frente-trabalho", "titulo": "x", "status": "x" })
        )
        .success
    );
    assert!(
        !handle_milestone_update(
            &h.domain,
            &json!({ "id": "marco-1", "patch": { "extra": 1 } })
        )
        .success
    );
    assert!(
        !handle_milestone_remove(&h.domain, &json!({ "id": "marco-1", "confirmado": false }))
            .success
    );
    assert!(!handle_plan_save(&h.domain, &json!({ "plano": {} })).success);
    assert!(
        !handle_daily_review_save(&h.domain, &json!({ "revisao": { "data": "2026-02-30" } }))
            .success
    );
    assert!(
        !handle_weekly_review_save(&h.domain, &json!({ "revisao": { "semanaInicio": "x" } }))
            .success
    );
    assert_eq!(h.storage.writes(), writes_before);
    assert!(h
        .notifications
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .is_empty());
}

#[test]
fn handlers_propagam_erros_de_dominio_com_texto_fixo() {
    let h = harness();
    let missing = expect_error(handle_task_remove(
        &h.domain,
        &json!({ "id": "ausente", "confirmado": true }),
    ));
    assert_eq!(missing.code, IpcErrorCode::InvalidArgument);
    assert!(missing.message.contains("não encontrada"));

    let plan_error = expect_error(handle_plan_save(
        &h.domain,
        &json!({
            "plano": {
                "data": "2026-12-08",
                "blocos": [
                    { "id": "b1", "data": "2026-12-08", "inicio": "09:00", "fim": "10:00", "tipo": "foco", "titulo": "A" },
                    { "id": "b2", "data": "2026-12-08", "inicio": "09:30", "fim": "10:30", "tipo": "foco", "titulo": "B" }
                ]
            }
        }),
    ));
    assert_eq!(plan_error.message, "Plano diário inválido.");
    let daily_error = expect_error(handle_daily_review_save(
        &h.domain,
        &json!({ "revisao": { "data": "2026-12-08", "planejadas": 3_000, "concluidas": 1 } }),
    ));
    assert_eq!(daily_error.message, "Revisão diária inválida.");
    let weekly_error = expect_error(handle_weekly_review_save(
        &h.domain,
        &json!({
            "revisao": {
                "semanaInicio": "2026-12-07",
                "porFrente": "x",
                "tarefasTravadas": []
            }
        }),
    ));
    assert!(!weekly_error.message.is_empty());
}

#[test]
fn removals_informam_confirmacao_explicita_obrigatoria() {
    let h = harness();
    let error = expect_error(handle_task_remove(
        &h.domain,
        &json!({ "id": "task-1", "confirmado": "true" }),
    ));
    assert_eq!(error.code, IpcErrorCode::NotAllowed);
    assert!(error.message.contains("Confirmação"));
}
