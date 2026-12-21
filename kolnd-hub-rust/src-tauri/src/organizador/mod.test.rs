//! Testes co-localizados do contrato/normalização do Organizador.

use super::*;
use serde_json::json;

const NOW: &str = "2026-12-08T10:00:00.000Z";

fn test_date(index: usize) -> String {
    let (month, day) = if index <= 28 {
        (1, index)
    } else if index <= 56 {
        (2, index - 28)
    } else {
        (3, index - 56)
    };
    format!("2026-{month:02}-{day:02}")
}

fn frente_json(id: &str) -> Value {
    json!({
        "id": id,
        "nome": format!("Frente {id}"),
        "kind": "trabalho",
        "ativa": true,
        "wipLimit": null,
        "cor": null
    })
}

fn task_json(patch: Value) -> Value {
    let mut base = json!({
        "id": "task-1",
        "titulo": "Entregar relatório",
        "descricao": "Descrição",
        "lista": "backlog",
        "ordem": 0,
        "frenteId": "frente-trabalho",
        "prioridade": "media",
        "milestoneId": null,
        "prazoEm": null,
        "tags": ["trabalho"],
        "origem": "manual",
        "versao": 1,
        "movidaEm": NOW,
        "criadaEm": NOW,
        "atualizadaEm": NOW
    });
    if let (Some(target), Some(patch_map)) = (base.as_object_mut(), patch.as_object()) {
        for (key, value) in patch_map {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

fn task_struct(patch: &[(&str, Value)]) -> OrganizerTask {
    let mut value = task_json(json!({}));
    for (key, item) in patch {
        value
            .as_object_mut()
            .expect("objeto")
            .insert((*key).to_owned(), item.clone());
    }
    normalize_organizer_task(&value).expect("tarefa válida")
}

fn milestone_json(id: &str, frente_id: &str) -> Value {
    json!({
        "id": id,
        "frenteId": frente_id,
        "titulo": "Entrega",
        "status": "aberto",
        "alvoEm": null,
        "criadoEm": NOW,
        "atualizadoEm": NOW
    })
}

fn plan_json(patch: Value) -> Value {
    let mut base = json!({
        "data": "2026-12-08",
        "blocos": [{
            "id": "block-1",
            "data": "2026-12-08",
            "inicio": "09:00",
            "fim": "10:00",
            "tipo": "foco",
            "titulo": "Foco",
            "taskId": "task-1",
            "frenteId": "frente-trabalho"
        }],
        "mitTaskId": "task-1",
        "criadoEm": NOW,
        "atualizadoEm": NOW
    });
    if let (Some(target), Some(patch_map)) = (base.as_object_mut(), patch.as_object()) {
        for (key, value) in patch_map {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

#[test]
fn default_tem_quatro_frentes_editaveis_e_colecoes_vazias() {
    let first = default_organizer_state();
    let second = default_organizer_state();
    let nomes: Vec<&str> = first.frentes.iter().map(|f| f.nome.as_str()).collect();
    assert_eq!(
        nomes,
        vec!["NTT DATA", "Projetos paralelos", "Pessoal", "Lazer"]
    );
    assert!(first.tarefas.is_empty());
    assert!(first.marcos.is_empty());
    assert!(first.planos.is_empty());
    assert_eq!(first, second);
    assert_eq!(first.frentes[0].kind, FrenteKind::Trabalho);
    assert!(first.frentes[0].ativa);
}

#[test]
fn normaliza_tarefa_descartando_invalidas_e_limitando_conteudo() {
    assert!(normalize_organizer_task(&Value::Null).is_none());
    assert!(normalize_organizer_task(&json!({})).is_none());
    assert!(normalize_organizer_task(&task_json(json!({ "titulo": "" }))).is_none());
    assert!(normalize_organizer_task(&task_json(json!({ "titulo": "x".repeat(161) }))).is_none());
    assert!(normalize_organizer_task(&task_json(json!({ "frenteId": "" }))).is_none());

    let normalized = normalize_organizer_task(&task_json(json!({
        "titulo": "  Título válido  ",
        "descricao": "x".repeat(4_100),
        "tags": [" Urgente ", "urgente", "", "x".repeat(25), "Casa"],
        "versao": 0,
        "ordem": -3.0
    })))
    .expect("tarefa normalizada");
    assert_eq!(normalized.titulo, "Título válido");
    assert_eq!(normalized.tags, vec!["Urgente", "Casa"]);
    assert_eq!(normalized.versao, 1);
    assert_eq!(normalized.descricao.len(), ORGANIZER_LIMITS_DESCRICAO);
    assert_eq!(normalized.ordem, 0);
}

#[test]
fn lista_prioridade_origem_e_timestamps_desconhecidos_caem_em_valores_seguros() {
    let normalized = normalize_organizer_task(&task_json(json!({
        "lista": "arquivada",
        "prioridade": "urgente",
        "origem": "desconhecida",
        "milestoneId": "marco-1",
        "prazoEm": "2026-02-30",
        "movidaEm": "data inválida",
        "criadaEm": 42,
        "atualizadaEm": "2026-12-08T10:00:00.000Z"
    })))
    .expect("tarefa normalizada");
    assert_eq!(normalized.lista, OrganizerListId::Backlog);
    assert_eq!(normalized.prioridade, OrganizerPriority::Media);
    assert_eq!(normalized.origem, OrganizerSource::Manual);
    assert_eq!(normalized.milestone_id.as_deref(), Some("marco-1"));
    assert_eq!(normalized.prazo_em, None);
    assert_eq!(normalized.movida_em, EMPTY_TIMESTAMP);
    assert_eq!(normalized.criada_em, EMPTY_TIMESTAMP);
    assert_eq!(normalized.atualizada_em, "2026-12-08T10:00:00.000Z");
}

#[test]
fn normaliza_frentes_removendo_duplicadas_e_aplicando_cap() {
    let mut items: Vec<Value> = (0..105)
        .map(|index| frente_json(&format!("frente-{index}")))
        .collect();
    items.push(frente_json("frente-0"));
    let normalized = normalize_organizer_frentes(&Value::Array(items));
    assert_eq!(normalized.len(), ORGANIZER_LIMITS_FRENTES);
    assert_eq!(
        normalized
            .iter()
            .map(|frente| frente.id.as_str())
            .collect::<HashSet<_>>()
            .len(),
        ORGANIZER_LIMITS_FRENTES
    );
    assert!(normalize_organizer_frentes(&json!("lixo")).is_empty());
}

#[test]
fn normaliza_campos_opcionais_de_frente() {
    let normalized = normalize_organizer_frente(&json!({
        "id": " frente-x ",
        "nome": "  Estudos ",
        "kind": "invalido",
        "ativa": "nao",
        "wipLimit": 0,
        "cor": "#123"
    }))
    .expect("frente normalizada");
    assert_eq!(normalized.id, "frente-x");
    assert_eq!(normalized.nome, "Estudos");
    assert_eq!(normalized.kind, FrenteKind::Pessoal);
    assert!(normalized.ativa);
    assert_eq!(normalized.wip_limit, None);
    assert_eq!(normalized.cor, None);

    let valid = normalize_organizer_frente(&json!({
        "id": "frente-y",
        "nome": "Projeto",
        "kind": "projeto",
        "ativa": false,
        "wipLimit": 3,
        "cor": " #AABBCC "
    }))
    .expect("frente válida");
    assert_eq!(valid.kind, FrenteKind::Projeto);
    assert!(!valid.ativa);
    assert_eq!(valid.wip_limit, Some(3));
    assert_eq!(valid.cor.as_deref(), Some("#AABBCC"));
    assert!(normalize_organizer_frente(&json!({ "id": "x" })).is_none());
    assert!(normalize_organizer_frente(&json!({ "id": "x", "nome": "n".repeat(121) })).is_none());
}

#[test]
fn normaliza_marcos_com_defaults_e_cap() {
    let normalized = normalize_organizer_milestone(&json!({
        "id": "marco-1",
        "frenteId": "frente-trabalho",
        "titulo": "  Entrega ",
        "status": "sumido",
        "alvoEm": "2026-02-30"
    }))
    .expect("marco normalizado");
    assert_eq!(normalized.titulo, "Entrega");
    assert_eq!(normalized.status, MilestoneStatus::Aberto);
    assert_eq!(normalized.alvo_em, None);
    assert_eq!(normalized.criado_em, EMPTY_TIMESTAMP);
    assert!(normalize_organizer_milestone(&json!({ "id": "m" })).is_none());

    let mut items: Vec<Value> = (0..105)
        .map(|index| milestone_json(&format!("marco-{index}"), "frente-trabalho"))
        .collect();
    items.push(milestone_json("marco-0", "frente-trabalho"));
    let list = normalize_organizer_milestones(&Value::Array(items));
    assert_eq!(list.len(), ORGANIZER_LIMITS_MARCOS);
    assert!(normalize_organizer_milestones(&json!(null)).is_empty());
}

#[test]
fn aceita_somente_datas_civis_reais() {
    assert!(is_organizer_date_str("2026-02-28"));
    assert!(is_organizer_date_str("2024-02-29"));
    assert!(!is_organizer_date_str("2026-02-29"));
    assert!(!is_organizer_date_str("2026-02-30"));
    assert!(!is_organizer_date_str("08/12/2026"));
    assert!(!is_organizer_date_str("2026-13-01"));
    assert!(!is_organizer_date_str("0050-01-01"));
    assert!(!is_organizer_date(&json!(20261208)));
    assert!(is_hex_color("#a1B2c3"));
    assert!(!is_hex_color("a1b2c3"));
    assert!(!is_hex_color("#12345"));
}

#[test]
fn normaliza_ordens_duplicadas_de_forma_densa_sem_mutar_entrada() {
    let input = vec![
        task_struct(&[("id", json!("a")), ("ordem", json!(8))]),
        task_struct(&[("id", json!("b")), ("ordem", json!(8))]),
        task_struct(&[
            ("id", json!("c")),
            ("ordem", json!(2)),
            ("lista", json!("pronto")),
        ]),
    ];
    let output = normalize_orders(&input, OrganizerListId::Backlog);
    let pairs: Vec<(&str, u32)> = output
        .iter()
        .map(|task| (task.id.as_str(), task.ordem))
        .collect();
    assert_eq!(pairs, vec![("a", 0), ("b", 1), ("c", 2)]);
    assert_eq!(input[0].ordem, 8);
    assert_eq!(next_order(&output, OrganizerListId::Backlog), 2);
    assert_eq!(next_order(&output, OrganizerListId::Pronto), 1);
}

#[test]
fn move_entre_listas_incrementa_versao_e_densifica_origem_e_destino() {
    let input = vec![
        task_struct(&[("id", json!("a")), ("ordem", json!(0))]),
        task_struct(&[
            ("id", json!("b")),
            ("ordem", json!(1)),
            ("versao", json!(3)),
        ]),
        task_struct(&[("id", json!("c")), ("ordem", json!(2))]),
        task_struct(&[
            ("id", json!("d")),
            ("lista", json!("pronto")),
            ("ordem", json!(0)),
        ]),
    ];
    let output = move_task(&input, "b", OrganizerListId::Pronto, 1, 3).expect("move válido");
    let moved = output.iter().find(|task| task.id == "b").expect("b");
    assert_eq!(moved.lista, OrganizerListId::Pronto);
    assert_eq!(moved.ordem, 1);
    assert_eq!(moved.versao, 4);
    let mut backlog: Vec<&OrganizerTask> = output
        .iter()
        .filter(|task| task.lista == OrganizerListId::Backlog)
        .collect();
    backlog.sort_by_key(|task| task.ordem);
    assert_eq!(
        backlog
            .iter()
            .map(|task| (task.id.as_str(), task.ordem))
            .collect::<Vec<_>>(),
        vec![("a", 0), ("c", 1)]
    );
    let original = input
        .iter()
        .find(|task| task.id == "b")
        .expect("b original");
    assert_eq!(original.lista, OrganizerListId::Backlog);
    assert_eq!(original.versao, 3);
}

#[test]
fn reordena_na_mesma_lista_usando_indice_apos_remover_item() {
    let input = vec![
        task_struct(&[("id", json!("a")), ("ordem", json!(0))]),
        task_struct(&[("id", json!("b")), ("ordem", json!(1))]),
        task_struct(&[("id", json!("c")), ("ordem", json!(2))]),
    ];
    let output =
        move_task(&input, "a", OrganizerListId::Backlog, 2, 1).expect("move na mesma lista");
    let mut ordered: Vec<&OrganizerTask> = output.iter().collect();
    ordered.sort_by_key(|task| task.ordem);
    assert_eq!(
        ordered
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        vec!["b", "c", "a"]
    );
}

#[test]
fn move_rejeita_versao_divergente_indice_e_tarefa_ausente() {
    let input = vec![task_struct(&[])];
    let conflict = move_task(&input, "task-1", OrganizerListId::Pronto, 0, 2).unwrap_err();
    assert!(conflict.contains("outra sessão"));
    let bad_index = move_task(&input, "task-1", OrganizerListId::Pronto, 1, 1).unwrap_err();
    assert!(bad_index.contains("Índice"));
    let missing = move_task(&input, "ausente", OrganizerListId::Pronto, 0, 1).unwrap_err();
    assert!(missing.contains("não encontrada"));
    let zero = move_task(&input, "task-1", OrganizerListId::Backlog, 0, 0).unwrap_err();
    assert!(zero.contains("Versão"));
    assert_eq!(input.len(), 1);
    assert_eq!(input[0].versao, 1);
}

#[test]
fn normaliza_tarefas_removendo_duplicadas_e_aplicando_cap() {
    let mut items: Vec<Value> = (0..2_005)
        .map(|index| {
            task_json(json!({
                "id": format!("task-{index}"),
                "ordem": index
            }))
        })
        .collect();
    items.push(task_json(json!({ "id": "task-0" })));
    let normalized = normalize_organizer_tasks(&Value::Array(items));
    assert_eq!(normalized.len(), ORGANIZER_LIMITS_TAREFAS);
    let unique: HashSet<&str> = normalized.iter().map(|task| task.id.as_str()).collect();
    assert_eq!(unique.len(), ORGANIZER_LIMITS_TAREFAS);
    assert!(normalize_organizer_tasks(&json!("x")).is_empty());
}

#[test]
fn stale_taxa_e_mit_seguem_regras_do_electron() {
    let current = task_struct(&[("movidaEm", json!("2026-12-01T12:00:00.000Z"))]);
    let exactly = parse_iso_timestamp_ms("2026-12-08T12:00:00.000Z").expect("epoch");
    let later = parse_iso_timestamp_ms("2026-12-08T12:00:00.001Z").expect("epoch");
    assert!(!is_stale(&current, exactly));
    assert!(is_stale(&current, later));
    let invalid = task_struct(&[("movidaEm", json!(EMPTY_TIMESTAMP))]);
    assert!(!is_stale(&invalid, 0));

    assert_eq!(completion_rate(0.0, 0.0), 0.0);
    assert_eq!(completion_rate(0.0, 3.0), 0.0);
    assert_eq!(completion_rate(4.0, 1.0), 0.25);
    assert_eq!(completion_rate(2.0, 5.0), 1.0);
    assert_eq!(completion_rate(f64::NAN, 1.0), 0.0);

    let frentes = normalize_organizer_frentes(&json!([
        { "id": "frente-trabalho", "nome": "Trabalho", "kind": "trabalho", "ativa": true }
    ]));
    let marcos =
        vec![
            normalize_organizer_milestone(&milestone_json("milestone-1", "frente-trabalho"))
                .expect("marco"),
        ];
    let tasks = vec![
        task_struct(&[
            ("id", json!("b")),
            ("prioridade", json!("alta")),
            ("prazoEm", json!("2026-12-20")),
        ]),
        task_struct(&[
            ("id", json!("a")),
            ("prioridade", json!("alta")),
            ("prazoEm", json!("2026-12-20")),
        ]),
        task_struct(&[
            ("id", json!("critical")),
            ("prioridade", json!("critica")),
            ("prazoEm", json!("2026-12-30")),
        ]),
    ];
    assert_eq!(
        pick_mit(&tasks, &frentes, &marcos).map(|task| task.id),
        Some("critical".to_owned())
    );
    assert_eq!(
        pick_mit(&tasks[..2], &frentes, &marcos).map(|task| task.id),
        Some("a".to_owned())
    );
    let milestone_task = task_struct(&[
        ("id", json!("plain")),
        ("prioridade", json!("alta")),
        ("prazoEm", json!("2026-12-01")),
    ]);
    let with_milestone = task_struct(&[
        ("id", json!("milestone")),
        ("prioridade", json!("alta")),
        ("milestoneId", json!("milestone-1")),
    ]);
    assert_eq!(
        pick_mit(&[milestone_task, with_milestone], &frentes, &marcos).map(|task| task.id),
        Some("milestone".to_owned())
    );
    let inactive = normalize_organizer_frentes(&json!([
        { "id": "frente-trabalho", "nome": "Trabalho", "kind": "trabalho", "ativa": false }
    ]));
    let done = task_struct(&[("id", json!("done")), ("lista", json!("finalizado"))]);
    let open = task_struct(&[("id", json!("open"))]);
    assert!(pick_mit(&[done, open], &inactive, &[]).is_none());
}

#[test]
fn normaliza_plano_ordenando_blocos_e_validando_sobreposicoes() {
    let sorted = normalize_organizer_plan(&plan_json(json!({
        "blocos": [
            { "id": "late", "data": "2026-12-08", "inicio": "11:00", "fim": "12:00", "tipo": "foco", "titulo": "Tarde" },
            { "id": "early", "data": "2026-12-08", "inicio": "08:00", "fim": "09:00", "tipo": "respiro", "titulo": "Manhã" }
        ]
    })))
    .expect("plano válido");
    let ids: Vec<&str> = sorted.blocos.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, vec!["early", "late"]);
    assert_eq!(sorted.mit_task_id.as_deref(), Some("task-1"));

    let first = json!({
        "id": "block-1",
        "data": "2026-12-08",
        "inicio": "09:00",
        "fim": "10:00",
        "tipo": "foco",
        "titulo": "Foco"
    });
    let overlap = plan_json(json!({
        "blocos": [first, { "id": "block-2", "data": "2026-12-08", "inicio": "09:30", "fim": "10:30", "tipo": "foco", "titulo": "Outro" }]
    }));
    assert!(normalize_organizer_plan(&overlap).is_none());
    let reversed = plan_json(json!({
        "blocos": [{ "id": "block-1", "data": "2026-12-08", "inicio": "10:00", "fim": "09:00", "tipo": "foco", "titulo": "Foco" }]
    }));
    assert!(normalize_organizer_plan(&reversed).is_none());
    let wrong_day = plan_json(json!({
        "blocos": [{ "id": "block-1", "data": "2026-12-09", "inicio": "09:00", "fim": "10:00", "tipo": "foco", "titulo": "Foco" }]
    }));
    assert!(normalize_organizer_plan(&wrong_day).is_none());
    let duplicate: Vec<Value> = (0..2)
        .map(|_| {
            json!({ "id": "block-1", "data": "2026-12-08", "inicio": "09:00", "fim": "10:00", "tipo": "foco", "titulo": "Foco" })
        })
        .collect();
    assert!(normalize_organizer_plan(&plan_json(json!({ "blocos": duplicate }))).is_none());
    let mut too_many: Vec<Value> = Vec::new();
    for index in 0..25 {
        let hour = 6 + (index / 2);
        let minute = if index % 2 == 0 { "00" } else { "30" };
        let end_hour = if index % 2 == 0 { hour } else { hour + 1 };
        let end_minute = if index % 2 == 0 { "30" } else { "00" };
        too_many.push(json!({
            "id": format!("block-{index}"),
            "data": "2026-12-08",
            "inicio": format!("{hour:02}:{minute}"),
            "fim": format!("{end_hour:02}:{end_minute}"),
            "tipo": "foco",
            "titulo": "Foco"
        }));
    }
    assert!(normalize_organizer_plan(&plan_json(json!({ "blocos": too_many }))).is_none());
    let bad_tipo = plan_json(json!({
        "blocos": [{ "id": "block-1", "data": "2026-12-08", "inicio": "09:00", "fim": "10:00", "tipo": "sono", "titulo": "Foco" }]
    }));
    assert!(normalize_organizer_plan(&bad_tipo).is_none());
    let bad_time = plan_json(json!({
        "blocos": [{ "id": "block-1", "data": "2026-12-08", "inicio": "25:00", "fim": "26:00", "tipo": "foco", "titulo": "Foco" }]
    }));
    assert!(normalize_organizer_plan(&bad_time).is_none());
    assert!(normalize_organizer_plan(&json!({ "data": "2026-02-30", "blocos": [] })).is_none());
    assert!(normalize_organizer_plan(&json!({ "data": "2026-12-08" })).is_none());
}

#[test]
fn normaliza_revisao_diaria_derivando_taxa_e_limitando_textos() {
    let review = normalize_organizer_daily_review(&json!({
        "data": "2026-12-08",
        "planejadas": 4,
        "concluidas": 3,
        "taxaConclusao": 99,
        "gargalos": [" Gargalo ", "", "x".repeat(300)],
        "mitProximoDiaTaskId": null,
        "observacoes": "x".repeat(4_100),
        "criadoEm": NOW
    }))
    .expect("revisão válida");
    assert!((review.taxa_conclusao - 0.75).abs() < f64::EPSILON);
    assert_eq!(review.gargalos, vec!["Gargalo"]);
    assert_eq!(review.observacoes.len(), ORGANIZER_LIMITS_OBSERVACOES);
    assert_eq!(review.criado_em, NOW);
    assert!(normalize_organizer_daily_review(&json!({ "data": "2026-12-08" })).is_none());
    assert!(normalize_organizer_daily_review(&json!({
        "data": "2026-12-08", "planejadas": -1, "concluidas": 0
    }))
    .is_none());
    assert!(normalize_organizer_daily_review(&json!({
        "data": "2026-12-08", "planejadas": 2_001, "concluidas": 0
    }))
    .is_none());
}

#[test]
fn normaliza_revisao_semanal_e_rejeita_decisao_fora_da_whitelist() {
    let valid = json!({
        "semanaInicio": "2026-12-07",
        "porFrente": [
            { "frenteId": "frente-trabalho", "concluidas": 2, "abertas": 3, "marcosAbertos": 1 },
            { "frenteId": "frente-trabalho", "concluidas": 9, "abertas": 9, "marcosAbertos": 9 },
            { "frenteId": "", "concluidas": 1, "abertas": 1, "marcosAbertos": 1 },
            "lixo"
        ],
        "tarefasTravadas": [
            { "taskId": "task-1", "diasParada": 9, "decisao": "agendar" },
            { "taskId": "task-1", "diasParada": 1, "decisao": null },
            { "taskId": "task-2", "diasParada": 9, "decisao": "apagar" },
            { "taskId": "task-3", "diasParada": 9 },
            { "taskId": "task-4", "diasParada": 2, "decisao": null },
            { "taskId": "task-5", "diasParada": "x", "decisao": "executar" },
            "lixo"
        ],
        "criadoEm": NOW
    });
    let review = normalize_organizer_weekly_review(&valid).expect("revisão válida");
    assert_eq!(review.semana_inicio, "2026-12-07");
    assert_eq!(review.por_frente.len(), 1);
    assert_eq!(review.por_frente[0].concluidas, 2);
    let travadas: Vec<(&str, Option<StaleDecision>)> = review
        .tarefas_travadas
        .iter()
        .map(|item| (item.task_id.as_str(), item.decisao))
        .collect();
    assert_eq!(
        travadas,
        vec![("task-1", Some(StaleDecision::Agendar)), ("task-4", None)]
    );
    assert!(normalize_organizer_weekly_review(&json!({
        "semanaInicio": "2026-12-07",
        "porFrente": []
    }))
    .is_none());
    assert!(normalize_organizer_weekly_review(&json!({
        "semanaInicio": "2026-02-30",
        "porFrente": [],
        "tarefasTravadas": []
    }))
    .is_none());
}

#[test]
fn normaliza_reviews_deduplicando_e_podando_pelos_mais_recentes() {
    let reviews = normalize_organizer_reviews(&json!({
        "revisoesDiarias": [
            { "data": "2026-12-01", "planejadas": 1, "concluidas": 1, "gargalos": [], "observacoes": "" },
            { "data": "2026-12-02", "planejadas": 2, "concluidas": 1, "gargalos": [], "observacoes": "" },
            { "data": "2026-12-01", "planejadas": 9, "concluidas": 9, "gargalos": [], "observacoes": "" }
        ],
        "revisoesSemanais": [
            { "semanaInicio": "2026-11-30", "porFrente": [], "tarefasTravadas": [] },
            { "semanaInicio": "2026-12-07", "porFrente": [], "tarefasTravadas": [] }
        ]
    }));
    let datas: Vec<&str> = reviews
        .revisoes_diarias
        .iter()
        .map(|review| review.data.as_str())
        .collect();
    assert_eq!(datas, vec!["2026-12-02", "2026-12-01"]);
    assert_eq!(reviews.revisoes_diarias[1].planejadas, 1);
    assert_eq!(reviews.revisoes_semanais[0].semana_inicio, "2026-12-07");

    let many_daily: Vec<Value> = (1..=65)
        .map(|day| json!({ "data": test_date(day), "planejadas": 1, "concluidas": 1 }))
        .collect();
    let pruned = normalize_organizer_reviews(&json!({ "revisoesDiarias": many_daily }));
    assert_eq!(
        pruned.revisoes_diarias.len(),
        ORGANIZER_LIMITS_REVISOES_DIARIAS
    );
    assert_eq!(pruned.revisoes_diarias[0].data, "2026-03-09");
    assert!(normalize_organizer_reviews(&json!("lixo"))
        .revisoes_diarias
        .is_empty());
}

#[test]
fn normaliza_estado_removendo_referencias_penduradas() {
    let invalid = normalize_organizer_state(&json!("corrompido"));
    assert_eq!(invalid, default_organizer_state());

    let sem_frentes = normalize_organizer_state(&json!({ "frentes": null }));
    assert!(sem_frentes.frentes.is_empty());

    let state = normalize_organizer_state(&json!({
        "frentes": [
            { "id": "frente-trabalho", "nome": "Trabalho", "kind": "trabalho", "ativa": true }
        ],
        "tarefas": [
            task_json(json!({ "id": "task-1", "milestoneId": "ausente" })),
            task_json(json!({ "id": "orphan", "frenteId": "frente-ausente" }))
        ],
        "marcos": [
            milestone_json("marco-1", "frente-trabalho"),
            milestone_json("marco-2", "frente-ausente")
        ],
        "planos": [
            plan_json(json!({ "mitTaskId": "ausente" }))
        ],
        "revisoesDiarias": [
            { "data": "2026-12-08", "planejadas": 1, "concluidas": 1, "mitProximoDiaTaskId": "ausente" }
        ],
        "revisoesSemanais": [
            {
                "semanaInicio": "2026-12-07",
                "porFrente": [
                    { "frenteId": "frente-trabalho", "concluidas": 1, "abertas": 0, "marcosAbertos": 0 },
                    { "frenteId": "frente-ausente", "concluidas": 1, "abertas": 0, "marcosAbertos": 0 }
                ],
                "tarefasTravadas": [
                    { "taskId": "task-1", "diasParada": 8, "decisao": null },
                    { "taskId": "ausente", "diasParada": 8, "decisao": null }
                ]
            }
        ]
    }));
    assert_eq!(state.tarefas.len(), 1);
    assert_eq!(state.tarefas[0].milestone_id, None);
    assert_eq!(state.marcos.len(), 1);
    assert_eq!(state.marcos[0].id, "marco-1");
    assert_eq!(state.planos[0].mit_task_id, None);
    assert_eq!(state.planos[0].blocos[0].task_id.as_deref(), Some("task-1"));
    assert_eq!(
        state.planos[0].blocos[0].frente_id.as_deref(),
        Some("frente-trabalho")
    );
    assert_eq!(state.revisoes_diarias[0].mit_proximo_dia_task_id, None);
    assert_eq!(state.revisoes_semanais[0].por_frente.len(), 1);
    assert_eq!(state.revisoes_semanais[0].tarefas_travadas.len(), 1);
}

#[test]
fn normaliza_estado_sem_frentes_usa_seeds_e_poda_planos_antigos() {
    let defaults = normalize_organizer_state(&json!({ "tarefas": [] }));
    assert_eq!(defaults.frentes.len(), 4);

    let planos: Vec<Value> = (1..=65)
        .map(|day| {
            json!({
                "data": test_date(day),
                "blocos": [],
                "mitTaskId": null
            })
        })
        .collect();
    let state = normalize_organizer_state(&json!({ "planos": planos }));
    assert_eq!(state.planos.len(), ORGANIZER_LIMITS_PLANOS);
    assert_eq!(state.planos[0].data, "2026-03-09");
}

#[test]
fn normalizacao_tipada_passa_pelo_mesmo_caminho() {
    let mut task = task_struct(&[("id", json!("task-1"))]);
    task.titulo = "  Título com espaços  ".to_owned();
    let normalized = normalize_task_typed(&task).expect("tarefa");
    assert_eq!(normalized.titulo, "Título com espaços");

    let frente = OrganizerFrente {
        id: " frente-x ".to_owned(),
        nome: "  Nome ".to_owned(),
        kind: FrenteKind::Trabalho,
        ativa: true,
        wip_limit: Some(2),
        cor: None,
    };
    let frente = normalize_frente_typed(&frente).expect("frente");
    assert_eq!(frente.id, "frente-x");
    assert_eq!(frente.nome, "Nome");

    let milestone = OrganizerMilestone {
        id: "marco".to_owned(),
        frente_id: "frente-x".to_owned(),
        titulo: " Marco ".to_owned(),
        status: MilestoneStatus::Aberto,
        alvo_em: None,
        criado_em: NOW.to_owned(),
        atualizado_em: NOW.to_owned(),
    };
    let milestone = normalize_milestone_typed(&milestone).expect("marco");
    assert_eq!(milestone.titulo, "Marco");

    let state = OrganizerState {
        tarefas: vec![task],
        ..default_organizer_state()
    };
    assert_eq!(normalize_state_typed(&state).tarefas.len(), 1);
}

#[test]
fn enums_fazem_parse_e_serializacao_minuscula() {
    assert_eq!(
        OrganizerListId::parse("backlog"),
        Some(OrganizerListId::Backlog)
    );
    assert_eq!(OrganizerListId::parse("outro"), None);
    assert_eq!(OrganizerListId::Backlog.as_str(), "backlog");
    assert_eq!(FrenteKind::parse("lazer"), Some(FrenteKind::Lazer));
    assert_eq!(
        MilestoneStatus::parse("concluido"),
        Some(MilestoneStatus::Concluido)
    );
    assert_eq!(
        TimeBlockKind::parse("respiro"),
        Some(TimeBlockKind::Respiro)
    );
    assert_eq!(
        StaleDecision::parse("congelar"),
        Some(StaleDecision::Congelar)
    );
    assert_eq!(
        OrganizerPriority::parse("critica"),
        Some(OrganizerPriority::Critica)
    );
    assert_eq!(
        OrganizerSource::parse("absolem"),
        Some(OrganizerSource::Absolem)
    );
    assert_eq!(
        serde_json::to_value(OrganizerListId::Executando).unwrap(),
        json!("executando")
    );
}
