// Testes de lógica pura do Organizador (sem DOM): normalizadores portados de
// `shared/organizador.ts`, helpers do Kanban, validações locais e leitura de
// eventos. O controlador é exercitado em `organizadorFlow.test.mjs`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  EMPTY_KANBAN_FILTER,
  EMPTY_TIMESTAMP,
  KANBAN_COLUMNS,
  ORGANIZER_LIMITS,
  PRIORITY_LABELS,
  buildMoveTargets,
  buildWeeklySuggestions,
  clampDropIndex,
  collectStaleTasks,
  completionRate,
  defaultOrganizerState,
  filterOrganizerTasks,
  formatDateBr,
  formatLocalDate,
  groupTasksByList,
  hasActiveFilter,
  isConflictError,
  isFrenteKind,
  isHexColor,
  isMilestoneStatus,
  isOrganizerDate,
  isOrganizerList,
  isOrganizerPriority,
  isOrganizerSnapshot,
  isOrganizerSource,
  isStale,
  isStaleDecision,
  isTimeBlockKind,
  moveTask,
  moveTaskOptimistically,
  nextOrder,
  normalizeAllOrders,
  normalizeOrganizerDailyReview,
  normalizeOrganizerFrente,
  normalizeOrganizerFrentes,
  normalizeOrganizerMilestone,
  normalizeOrganizerMilestones,
  normalizeOrganizerPlan,
  normalizeOrganizerReviews,
  normalizeOrganizerState,
  normalizeOrganizerTask,
  normalizeOrganizerTasks,
  normalizeOrganizerWeeklyReview,
  normalizeOrders,
  normalizeTags,
  parseGargalos,
  parseMoveTarget,
  parseTags,
  pickMit,
  readOrganizerEvent,
  readOrganizerSnapshot,
  removeTaskFromState,
  serializeTags,
  sortTasksForList,
  todayLocalDate,
  upsertTask,
  validateDailyReviewDraft,
  validateTaskForm,
  validateWeeklyReviewDraft,
  weekStartDate
} from './organizadorModel.mjs'
import {
  ORGANIZER_COMMANDS,
  ORGANIZER_EVENTS,
  ORGANIZER_TABS,
  ORGANIZER_TAB_IDS,
  createTauriInvoke,
  listenTauriEvent,
  parseCountValue,
  planFeedbackMessage,
  unwrapIpcResponse
} from './organizador.mjs'

const NOW = '2026-12-08T10:00:00.000Z'

function task(patch = {}) {
  return {
    id: 'task-1',
    titulo: 'Entregar relatório',
    descricao: 'Descrição',
    lista: 'backlog',
    ordem: 0,
    frenteId: 'frente-trabalho',
    prioridade: 'media',
    milestoneId: null,
    prazoEm: null,
    tags: ['trabalho'],
    origem: 'manual',
    versao: 1,
    movidaEm: NOW,
    criadaEm: NOW,
    atualizadaEm: NOW,
    ...patch
  }
}

function frente(patch = {}) {
  return {
    id: 'frente-trabalho',
    nome: 'Trabalho',
    kind: 'trabalho',
    ativa: true,
    wipLimit: null,
    cor: null,
    ...patch
  }
}

function milestone(patch = {}) {
  return {
    id: 'milestone-1',
    frenteId: 'frente-trabalho',
    titulo: 'Entrega',
    status: 'aberto',
    alvoEm: null,
    criadoEm: NOW,
    atualizadoEm: NOW,
    ...patch
  }
}

function plan(patch = {}) {
  return {
    data: '2026-12-08',
    blocos: [
      {
        id: 'block-1',
        data: '2026-12-08',
        inicio: '09:00',
        fim: '10:00',
        tipo: 'foco',
        titulo: 'Foco',
        taskId: 'task-1',
        frenteId: 'frente-trabalho'
      }
    ],
    mitTaskId: 'task-1',
    criadoEm: '2026-12-08T08:00:00.000Z',
    atualizadoEm: '2026-12-08T08:00:00.000Z',
    ...patch
  }
}

test('constantes públicas espelham o contrato do Electron', () => {
  assert.deepEqual(
    ORGANIZER_TAB_IDS,
    ORGANIZER_TABS.map((tab) => tab.id)
  )
  assert.equal(ORGANIZER_EVENTS.changed, 'organizador:changed')
  assert.equal(ORGANIZER_COMMANDS.get, 'organizador_get')
  assert.equal(ORGANIZER_COMMANDS.createTask, 'organizador_task_create')
  assert.equal(ORGANIZER_COMMANDS.updateTask, 'organizador_task_update')
  assert.equal(ORGANIZER_COMMANDS.moveTask, 'organizador_task_move')
  assert.equal(ORGANIZER_COMMANDS.removeTask, 'organizador_task_remove')
  assert.equal(ORGANIZER_COMMANDS.createFrente, 'organizador_frente_create')
  assert.equal(ORGANIZER_COMMANDS.updateFrente, 'organizador_frente_update')
  assert.equal(ORGANIZER_COMMANDS.removeFrente, 'organizador_frente_remove')
  assert.equal(ORGANIZER_COMMANDS.createMilestone, 'organizador_milestone_create')
  assert.equal(ORGANIZER_COMMANDS.updateMilestone, 'organizador_milestone_update')
  assert.equal(ORGANIZER_COMMANDS.removeMilestone, 'organizador_milestone_remove')
  assert.equal(ORGANIZER_COMMANDS.savePlan, 'organizador_plan_save')
  assert.equal(ORGANIZER_COMMANDS.saveDailyReview, 'organizador_review_daily_save')
  assert.equal(ORGANIZER_COMMANDS.saveWeeklyReview, 'organizador_review_weekly_save')
  assert.equal(KANBAN_COLUMNS.length, 4)
  assert.equal(KANBAN_COLUMNS[0].titulo, 'Backlog')
  assert.equal(PRIORITY_LABELS.critica, 'Crítica')
  assert.deepEqual(EMPTY_KANBAN_FILTER, {
    texto: '',
    frenteId: 'todas',
    prioridade: 'todas'
  })
})

test('defaultOrganizerState cria quatro frentes editáveis independentes', () => {
  const first = defaultOrganizerState()
  const second = defaultOrganizerState()
  assert.deepEqual(
    first.frentes.map((item) => item.nome),
    ['NTT DATA', 'Projetos paralelos', 'Pessoal', 'Lazer']
  )
  assert.deepEqual(first.tarefas, [])
  assert.notEqual(first, second)
  assert.notEqual(first.frentes, second.frentes)
})

test('normaliza tarefas, tags e limites como o contrato', () => {
  assert.equal(normalizeOrganizerTask(null), null)
  assert.equal(normalizeOrganizerTask({}), null)
  assert.equal(normalizeOrganizerTask(task({ titulo: '' })), null)
  assert.equal(normalizeOrganizerTask(task({ titulo: 'x'.repeat(161) })), null)

  const normalized = normalizeOrganizerTask(
    task({
      titulo: '  Título válido  ',
      descricao: 'x'.repeat(4100),
      tags: [' Urgente ', 'urgente', '', 'x'.repeat(25), 'Casa'],
      versao: 0,
      ordem: -2,
      lista: 'arquivada',
      prioridade: 'urgente',
      origem: 'desconhecida',
      milestoneId: 'marco-1',
      prazoEm: '2026-02-30',
      movidaEm: 'data inválida',
      criadaEm: 1,
      atualizadaEm: NOW
    })
  )
  assert.equal(normalized.titulo, 'Título válido')
  assert.deepEqual(normalized.tags, ['Urgente', 'Casa'])
  assert.equal(normalized.versao, 1)
  assert.equal(normalized.ordem, 0)
  assert.equal(normalized.descricao.length, ORGANIZER_LIMITS.descricao)
  assert.equal(normalized.lista, 'backlog')
  assert.equal(normalized.prioridade, 'media')
  assert.equal(normalized.origem, 'manual')
  assert.equal(normalized.milestoneId, 'marco-1')
  assert.equal(normalized.prazoEm, null)
  assert.equal(normalized.movidaEm, EMPTY_TIMESTAMP)
  assert.equal(normalized.criadaEm, EMPTY_TIMESTAMP)
  assert.equal(normalized.atualizadaEm, NOW)
  assert.equal(normalizeOrganizerTask(task({ frenteId: ' ' })), null)
  assert.deepEqual(normalizeTags('lixo'), [])
  assert.deepEqual(normalizeTags(['a', 'A', 'b']), ['a', 'b'])
})

test('normaliza frentes e marcos com defaults, deduplicação e cap', () => {
  const frenteNormalized = normalizeOrganizerFrente({
    id: ' frente-x ',
    nome: ' Estudos ',
    kind: 'invalido',
    ativa: 'nao',
    wipLimit: 0,
    cor: '#123'
  })
  assert.equal(frenteNormalized.id, 'frente-x')
  assert.equal(frenteNormalized.nome, 'Estudos')
  assert.equal(frenteNormalized.kind, 'pessoal')
  assert.equal(frenteNormalized.ativa, true)
  assert.equal(frenteNormalized.wipLimit, null)
  assert.equal(frenteNormalized.cor, null)

  const valid = normalizeOrganizerFrente({
    id: 'frente-y',
    nome: 'Projeto',
    kind: 'projeto',
    ativa: false,
    wipLimit: 3,
    cor: ' #AABBCC '
  })
  assert.equal(valid.kind, 'projeto')
  assert.equal(valid.ativa, false)
  assert.equal(valid.wipLimit, 3)
  assert.equal(valid.cor, '#AABBCC')
  assert.equal(normalizeOrganizerFrente({ id: 'x' }), null)

  const frentes = Array.from({ length: 105 }, (_, index) => frente({ id: `frente-${index}` }))
  frentes.push(frentes[0])
  const normalizedFrentes = normalizeOrganizerFrentes(frentes)
  assert.equal(normalizedFrentes.length, ORGANIZER_LIMITS.frentes)
  assert.equal(new Set(normalizedFrentes.map((item) => item.id)).size, ORGANIZER_LIMITS.frentes)
  assert.deepEqual(normalizeOrganizerFrentes('lixo'), [])

  const milestoneNormalized = normalizeOrganizerMilestone({
    id: 'marco-1',
    frenteId: 'frente-trabalho',
    titulo: '  Entrega ',
    status: 'sumido',
    alvoEm: '2026-02-30'
  })
  assert.equal(milestoneNormalized.titulo, 'Entrega')
  assert.equal(milestoneNormalized.status, 'aberto')
  assert.equal(milestoneNormalized.alvoEm, null)
  assert.equal(milestoneNormalized.criadoEm, EMPTY_TIMESTAMP)
  assert.equal(normalizeOrganizerMilestone({ id: 'm' }), null)

  const marcos = Array.from({ length: 105 }, (_, index) => milestone({ id: `marco-${index}` }))
  marcos.push(marcos[0])
  assert.equal(normalizeOrganizerMilestones(marcos).length, ORGANIZER_LIMITS.marcos)
  assert.deepEqual(normalizeOrganizerMilestones(null), [])
})

test('enums, datas e cores são validados', () => {
  assert.equal(isOrganizerDate('2026-02-28'), true)
  assert.equal(isOrganizerDate('2024-02-29'), true)
  assert.equal(isOrganizerDate('2026-02-29'), false)
  assert.equal(isOrganizerDate('2026-02-30'), false)
  assert.equal(isOrganizerDate('08/12/2026'), false)
  assert.equal(isOrganizerDate('0050-01-01'), false)
  assert.equal(isOrganizerList('backlog'), true)
  assert.equal(isOrganizerList('outra'), false)
  assert.equal(isOrganizerPriority('critica'), true)
  assert.equal(isOrganizerPriority('urgente'), false)
  assert.equal(isOrganizerSource('manual'), true)
  assert.equal(isOrganizerSource('ia'), false)
  assert.equal(isFrenteKind('lazer'), true)
  assert.equal(isFrenteKind('outro'), false)
  assert.equal(isMilestoneStatus('congelado'), true)
  assert.equal(isMilestoneStatus('x'), false)
  assert.equal(isTimeBlockKind('respiro'), true)
  assert.equal(isTimeBlockKind('sono'), false)
  assert.equal(isStaleDecision('agendar'), true)
  assert.equal(isStaleDecision('apagar'), false)
  assert.equal(isHexColor('#a1B2c3'), true)
  assert.equal(isHexColor('a1b2c3'), false)
  assert.equal(isHexColor('#12345'), false)
})

test('ordens densas, nextOrder e move preservam o contrato', () => {
  const input = [
    task({ id: 'a', ordem: 8 }),
    task({ id: 'b', ordem: 8 }),
    task({ id: 'c', ordem: 2, lista: 'pronto' })
  ]
  const output = normalizeOrders(input, 'backlog')
  assert.deepEqual(
    output.map((item) => [item.id, item.ordem]),
    [
      ['a', 0],
      ['b', 1],
      ['c', 2]
    ]
  )
  assert.equal(input[0].ordem, 8)
  assert.equal(nextOrder(output, 'backlog'), 2)
  assert.equal(nextOrder(output, 'pronto'), 1)
  assert.throws(() => normalizeOrders(input, 'arquivada'), /Lista/)
  assert.throws(() => nextOrder(input, 'arquivada'), /Lista/)
  assert.equal(normalizeAllOrders(input)[0].ordem, 0)

  const tasks = [
    task({ id: 'a', ordem: 0 }),
    task({ id: 'b', ordem: 1, versao: 3 }),
    task({ id: 'c', ordem: 2 }),
    task({ id: 'd', lista: 'pronto', ordem: 0 })
  ]
  const moved = moveTask(tasks, 'b', 'pronto', 1, 3)
  assert.deepEqual(
    moved.find((item) => item.id === 'b'),
    task({ id: 'b', lista: 'pronto', ordem: 1, versao: 4 })
  )
  assert.deepEqual(
    moved
      .filter((item) => item.lista === 'backlog')
      .sort((x, y) => x.ordem - y.ordem)
      .map((item) => [item.id, item.ordem]),
    [
      ['a', 0],
      ['c', 1]
    ]
  )
  assert.equal(tasks.find((item) => item.id === 'b').versao, 3)

  const reordered = moveTask(
    [task({ id: 'a' }), task({ id: 'b', ordem: 1 }), task({ id: 'c', ordem: 2 })],
    'a',
    'backlog',
    2,
    1
  )
  assert.deepEqual(
    reordered
      .slice()
      .sort((x, y) => x.ordem - y.ordem)
      .map((item) => item.id),
    ['b', 'c', 'a']
  )
  assert.throws(() => moveTask([task()], 'task-1', 'pronto', 0, 2), /outra sessão/)
  assert.throws(() => moveTask([task()], 'task-1', 'arquivada', 0, 1), /Lista/)
  assert.throws(() => moveTask([task()], 'task-1', 'pronto', 1, 1), /Índice/)
  assert.throws(() => moveTask([task()], 'ausente', 'pronto', 0, 1), /não encontrada/)
  assert.throws(() => moveTask([task()], 'task-1', 'pronto', -1, 1), /Índice/)
  assert.throws(() => moveTask([task()], 'task-1', 'pronto', 0, 0), /Versão/)
})

test('stale, completionRate e pickMit seguem as regras do Electron', () => {
  const current = task({ movidaEm: '2026-12-01T12:00:00.000Z' })
  assert.equal(isStale(current, '2026-12-08T12:00:00.000Z'), false)
  assert.equal(isStale(current, '2026-12-08T12:00:00.001Z'), true)
  assert.equal(isStale(current, new Date('2026-12-08T12:00:00.001Z')), true)
  assert.equal(isStale(current, Date.parse('2026-12-08T12:00:00.001Z')), true)
  assert.equal(isStale(current, 'data inválida'), false)
  assert.equal(isStale(task({ movidaEm: 'ruim' }), Date.now()), false)

  assert.equal(completionRate(0, 0), 0)
  assert.equal(completionRate(0, 3), 0)
  assert.equal(completionRate(4, 1), 0.25)
  assert.equal(completionRate(2, 5), 1)
  assert.equal(completionRate(Number.NaN, 1), 0)

  const fronts = [frente()]
  const milestones = [milestone()]
  const tasks = [
    task({ id: 'b', prioridade: 'alta', prazoEm: '2026-12-20' }),
    task({ id: 'a', prioridade: 'alta', prazoEm: '2026-12-20' }),
    task({ id: 'critical', prioridade: 'critica', prazoEm: '2026-12-30' })
  ]
  assert.equal(pickMit(tasks, fronts, milestones)?.id, 'critical')
  assert.equal(pickMit(tasks.slice(0, 2), fronts, milestones)?.id, 'a')
  assert.equal(
    pickMit(
      [
        task({ id: 'plain', prioridade: 'alta', prazoEm: '2026-12-01' }),
        task({ id: 'milestone', prioridade: 'alta', milestoneId: 'milestone-1' })
      ],
      fronts,
      milestones
    )?.id,
    'milestone'
  )
  assert.equal(
    pickMit(
      [task({ id: 'done', lista: 'finalizado' }), task({ id: 'open' })],
      [frente({ ativa: false })],
      []
    ),
    null
  )
})

test('normaliza plano, revisões e poda referências no estado', () => {
  const sorted = normalizeOrganizerPlan(
    plan({
      blocos: [
        { ...plan().blocos[0], id: 'late', inicio: '11:00', fim: '12:00' },
        { ...plan().blocos[0], id: 'early', inicio: '08:00', fim: '09:00' }
      ]
    })
  )
  assert.deepEqual(
    sorted.blocos.map((block) => block.id),
    ['early', 'late']
  )
  const first = plan().blocos[0]
  assert.equal(
    normalizeOrganizerPlan(
      plan({
        blocos: [first, { ...first, id: 'block-2', inicio: '09:30', fim: '10:30' }]
      })
    ),
    null
  )
  assert.equal(
    normalizeOrganizerPlan(plan({ blocos: [{ ...first, inicio: '10:00', fim: '09:00' }] })),
    null
  )
  assert.equal(normalizeOrganizerPlan(plan({ blocos: [{ ...first, data: '2026-12-09' }] })), null)
  assert.equal(
    normalizeOrganizerPlan(
      plan({
        blocos: Array.from({ length: 25 }, (_, index) => ({ ...first, id: `block-${index}` }))
      })
    ),
    null
  )
  assert.equal(
    normalizeOrganizerPlan(
      plan({
        blocos: [
          { ...first, id: 'dup' },
          { ...first, id: 'dup', inicio: '10:00', fim: '11:00' }
        ]
      })
    ),
    null
  )
  assert.equal(normalizeOrganizerPlan(plan({ blocos: [{ ...first, tipo: 'sono' }] })), null)
  assert.equal(normalizeOrganizerPlan({ data: '2026-02-30', blocos: [] }), null)
  assert.equal(normalizeOrganizerPlan({ data: '2026-12-08' }), null)

  const review = normalizeOrganizerDailyReview({
    data: '2026-12-08',
    planejadas: 4,
    concluidas: 3,
    taxaConclusao: 99,
    gargalos: [' Gargalo ', '', 'x'.repeat(300)],
    mitProximoDiaTaskId: null,
    observacoes: 'x'.repeat(4100),
    criadoEm: NOW
  })
  assert.equal(review.taxaConclusao, 0.75)
  assert.deepEqual(review.gargalos, ['Gargalo'])
  assert.equal(review.observacoes.length, 4000)
  assert.equal(normalizeOrganizerDailyReview({ data: '2026-12-08' }), null)
  assert.equal(
    normalizeOrganizerDailyReview({ data: '2026-12-08', planejadas: -1, concluidas: 0 }),
    null
  )

  const weeklyValid = {
    semanaInicio: '2026-12-07',
    porFrente: [{ frenteId: 'frente-trabalho', concluidas: 2, abertas: 3, marcosAbertos: 1 }],
    tarefasTravadas: [{ taskId: 'task-1', diasParada: 9, decisao: 'agendar' }],
    criadoEm: NOW
  }
  assert.equal(normalizeOrganizerWeeklyReview(weeklyValid).tarefasTravadas[0].decisao, 'agendar')
  assert.deepEqual(
    normalizeOrganizerWeeklyReview({
      ...weeklyValid,
      tarefasTravadas: [{ taskId: 'task-1', diasParada: 9, decisao: 'apagar' }]
    }).tarefasTravadas,
    []
  )
  assert.deepEqual(
    normalizeOrganizerWeeklyReview({
      ...weeklyValid,
      tarefasTravadas: [{ taskId: 'task-1', diasParada: 9 }]
    }).tarefasTravadas,
    []
  )
  assert.deepEqual(
    normalizeOrganizerWeeklyReview({
      ...weeklyValid,
      porFrente: [
        weeklyValid.porFrente[0],
        { frenteId: 'frente-trabalho', concluidas: 1, abertas: 1, marcosAbertos: 1 },
        'lixo',
        { frenteId: 'sem-contagem', concluidas: null, abertas: 1, marcosAbertos: 1 }
      ]
    }).porFrente,
    weeklyValid.porFrente
  )
  assert.equal(normalizeOrganizerWeeklyReview({ semanaInicio: '2026-12-07', porFrente: [] }), null)

  const reviews = normalizeOrganizerReviews({
    revisoesDiarias: [
      { data: '2026-12-01', planejadas: 1, concluidas: 1, gargalos: [], observacoes: '' },
      { data: '2026-12-02', planejadas: 2, concluidas: 1, gargalos: [], observacoes: '' },
      { data: '2026-12-01', planejadas: 9, concluidas: 9, gargalos: [], observacoes: '' }
    ],
    revisoesSemanais: []
  })
  assert.deepEqual(
    reviews.revisoesDiarias.map((item) => item.data),
    ['2026-12-02', '2026-12-01']
  )
  assert.equal(reviews.revisoesDiarias[1].planejadas, 1)

  const state = normalizeOrganizerState({
    ...defaultOrganizerState(),
    tarefas: [task({ milestoneId: 'ausente' }), task({ id: 'orphan', frenteId: 'frente-ausente' })],
    marcos: [milestone({ frenteId: 'frente-ausente' })],
    planos: [plan({ mitTaskId: 'ausente' })],
    revisoesDiarias: [
      { data: '2026-12-08', planejadas: 1, concluidas: 1, mitProximoDiaTaskId: 'ausente' }
    ],
    revisoesSemanais: [
      {
        semanaInicio: '2026-12-07',
        porFrente: [
          { frenteId: 'frente-trabalho', concluidas: 1, abertas: 0, marcosAbertos: 0 },
          { frenteId: 'frente-ausente', concluidas: 1, abertas: 0, marcosAbertos: 0 }
        ],
        tarefasTravadas: [
          { taskId: 'task-1', diasParada: 8, decisao: null },
          { taskId: 'ausente', diasParada: 8, decisao: null }
        ]
      }
    ]
  })
  assert.equal(state.tarefas.length, 1)
  assert.equal(state.tarefas[0].milestoneId, null)
  assert.deepEqual(state.marcos, [])
  assert.equal(state.planos[0].mitTaskId, null)
  assert.equal(state.planos[0].blocos[0].taskId, 'task-1')
  assert.equal(state.revisoesDiarias[0].mitProximoDiaTaskId, null)
  assert.equal(state.revisoesSemanais[0].porFrente.length, 1)
  assert.equal(state.revisoesSemanais[0].tarefasTravadas.length, 1)
  assert.deepEqual(normalizeOrganizerState('corrompido'), defaultOrganizerState())
  assert.deepEqual(normalizeOrganizerState({ frentes: null }).frentes, [])
  assert.equal(normalizeOrganizerState({}).frentes.length, 4)
  assert.deepEqual(normalizeOrganizerState({ planos: 'x' }).planos, [])
})

test('normalizeOrganizerTasks e moveTaskOptimistically preservam id/ordem', () => {
  const tasks = normalizeOrganizerTasks([
    task({ id: 'a', ordem: 5 }),
    task({ id: 'b', ordem: 5 }),
    task({ id: 'a', ordem: 9 }),
    task({ titulo: '' })
  ])
  assert.deepEqual(
    tasks.map((item) => [item.id, item.ordem]),
    [
      ['a', 0],
      ['b', 1]
    ]
  )
  assert.deepEqual(normalizeOrganizerTasks('x'), [])

  const state = {
    ...defaultOrganizerState(),
    tarefas: [task({ id: 'a' }), task({ id: 'b', ordem: 1 })]
  }
  const optimistic = moveTaskOptimistically(state, 'a', 'pronto', 99)
  assert.equal(optimistic.tarefas.find((item) => item.id === 'a').lista, 'pronto')
  assert.equal(optimistic.tarefas.find((item) => item.id === 'a').versao, 2)
  assert.throws(() => moveTaskOptimistically(state, 'ausente', 'pronto', 0), /não encontrada/)

  const upserted = upsertTask(state, { ...task({ id: 'c' }), titulo: 'Nova' })
  assert.equal(upserted.tarefas.length, 3)
  const replaced = upsertTask(state, task({ id: 'a', titulo: 'Atualizada' }))
  assert.equal(replaced.tarefas.find((item) => item.id === 'a').titulo, 'Atualizada')
  const removed = removeTaskFromState(state, 'a')
  assert.deepEqual(
    removed.tarefas.map((item) => item.id),
    ['b']
  )
})

test('helpers de Kanban filtram, agrupam, formatam e montam destinos', () => {
  const tasks = [
    task({ id: 'a', titulo: 'Relatório', descricao: 'Urgente', lista: 'backlog', ordem: 1 }),
    task({ id: 'b', titulo: 'Outro', lista: 'backlog', ordem: 0 }),
    task({
      id: 'c',
      titulo: 'Feito',
      lista: 'pronto',
      prioridade: 'alta',
      frenteId: 'frente-lazer'
    })
  ]
  assert.equal(hasActiveFilter(EMPTY_KANBAN_FILTER), false)
  assert.equal(hasActiveFilter({ ...EMPTY_KANBAN_FILTER, texto: 'x' }), true)
  assert.equal(hasActiveFilter({ ...EMPTY_KANBAN_FILTER, frenteId: 'frente-lazer' }), true)
  assert.equal(hasActiveFilter({ ...EMPTY_KANBAN_FILTER, prioridade: 'alta' }), true)

  assert.deepEqual(
    filterOrganizerTasks(tasks, EMPTY_KANBAN_FILTER).map((item) => item.id),
    ['a', 'b', 'c']
  )
  assert.deepEqual(
    filterOrganizerTasks(tasks, { ...EMPTY_KANBAN_FILTER, texto: 'urgente' }).map(
      (item) => item.id
    ),
    ['a']
  )
  assert.deepEqual(
    filterOrganizerTasks(tasks, { ...EMPTY_KANBAN_FILTER, frenteId: 'frente-lazer' }).map(
      (item) => item.id
    ),
    ['c']
  )
  assert.deepEqual(
    filterOrganizerTasks(tasks, { ...EMPTY_KANBAN_FILTER, prioridade: 'alta' }).map(
      (item) => item.id
    ),
    ['c']
  )
  assert.deepEqual(
    sortTasksForList([task({ id: 'z', ordem: 0 }), task({ id: 'a', ordem: 0 })]).map(
      (item) => item.id
    ),
    ['a', 'z']
  )

  const groups = groupTasksByList(tasks)
  assert.deepEqual(
    groups.backlog.map((item) => item.id),
    ['b', 'a']
  )
  assert.deepEqual(
    groups.pronto.map((item) => item.id),
    ['c']
  )
  assert.deepEqual(groups.executando, [])
  assert.deepEqual(groups.finalizado, [])

  assert.equal(clampDropIndex(Number.NaN, 4), 4)
  assert.equal(clampDropIndex(-3, 4), 0)
  assert.equal(clampDropIndex(9, 4), 4)
  assert.equal(clampDropIndex(2.7, 4), 2)

  assert.equal(formatDateBr('2026-12-08'), '08/12/2026')
  assert.equal(formatDateBr(null), '')
  assert.equal(formatDateBr('08/12/2026'), '')
  assert.deepEqual(parseTags(' Casa, casa, , Trabalho, x'.repeat(1)), ['Casa', 'Trabalho', 'x'])
  assert.deepEqual(parseTags(''), [])
  assert.equal(serializeTags(['a', 'b']), 'a, b')
  assert.equal(serializeTags(null), '')
  assert.deepEqual(parseGargalos('contexto; tempo\noutro'), ['contexto', 'tempo', 'outro'])
  assert.deepEqual(parseGargalos(''), [])

  const targets = buildMoveTargets('backlog')
  assert.equal(targets.length, 7)
  assert.equal(targets[0].value, 'backlog:fim')
  assert.equal(targets[1].value, 'executando:inicio')
  assert.deepEqual(parseMoveTarget('pronto:fim'), { lista: 'pronto', indice: 'fim' })
  assert.deepEqual(parseMoveTarget('pronto:fim:extra'), { lista: 'pronto', indice: 'fim' })
  assert.equal(parseMoveTarget('arquivada:fim'), null)
  assert.equal(parseMoveTarget('pronto:meio'), null)
  assert.equal(parseMoveTarget(null), null)
})

test('datas locais, semana e leitura de snapshot/evento', () => {
  assert.equal(formatLocalDate(new Date(2026, 11, 8)), '2026-12-08')
  assert.equal(todayLocalDate(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(weekStartDate('2026-12-08'), '2026-12-07')
  assert.equal(weekStartDate('2026-12-07'), '2026-12-07')
  assert.equal(weekStartDate('2026-12-13'), '2026-12-07')
  assert.equal(weekStartDate('2026-02-30'), null)

  const small = normalizeOrganizerState({
    tarefas: [task()],
    frentes: [frente()],
    marcos: [],
    planos: [],
    revisoesDiarias: [],
    revisoesSemanais: []
  })
  assert.equal(readOrganizerSnapshot(small).tarefas.length, 1)
  assert.equal(readOrganizerSnapshot({ tarefas: [], frentes: [] }), null)
  assert.equal(readOrganizerSnapshot(null), null)
  assert.equal(readOrganizerSnapshot('x'), null)
  assert.equal(readOrganizerSnapshot([]), null)
  assert.equal(isOrganizerSnapshot(small), true)
  assert.equal(isOrganizerSnapshot({}), false)
  assert.equal(readOrganizerEvent({ payload: small }).tarefas.length, 1)
  assert.equal(readOrganizerEvent(small).tarefas.length, 1)
  assert.equal(readOrganizerEvent({ payload: { tarefas: 'x' } }), null)
  assert.equal(readOrganizerEvent(null), null)
  assert.equal(readOrganizerEvent('x'), null)
})

test('valida formulários locais antes do IPC', () => {
  const frentes = [frente()]
  const marcos = [milestone()]
  assert.equal(
    validateTaskForm({ titulo: 'Tarefa', frenteId: 'frente-trabalho' }, frentes, marcos),
    null
  )
  assert.equal(
    validateTaskForm({ titulo: ' ', frenteId: 'frente-trabalho' }, frentes, marcos),
    'Informe um título para a tarefa.'
  )
  assert.match(
    validateTaskForm({ titulo: 'x'.repeat(161), frenteId: 'frente-trabalho' }, frentes, marcos),
    /até 160/
  )
  assert.match(
    validateTaskForm(
      { titulo: 'Tarefa', descricao: 'x'.repeat(4001), frenteId: 'frente-trabalho' },
      frentes,
      marcos
    ),
    /descrição/
  )
  assert.equal(validateTaskForm({ titulo: 'Tarefa' }, frentes, marcos), 'Escolha uma frente.')
  assert.equal(
    validateTaskForm({ titulo: 'Tarefa', frenteId: 'outra' }, frentes, marcos),
    'Escolha uma frente.'
  )
  assert.equal(
    validateTaskForm(
      { titulo: 'Tarefa', frenteId: 'frente-trabalho', prazoEm: '31/02/2026' },
      frentes,
      marcos
    ),
    'Prazo inválido.'
  )
  assert.equal(
    validateTaskForm(
      { titulo: 'Tarefa', frenteId: 'frente-trabalho', milestoneId: 'ausente' },
      frentes,
      marcos
    ),
    'O marco escolhido não existe mais.'
  )

  assert.equal(validateDailyReviewDraft({ data: '2026-12-08', planejadas: 2, concluidas: 1 }), null)
  assert.equal(
    validateDailyReviewDraft({ data: '2026-02-30', planejadas: 2, concluidas: 1 }),
    'Data da revisão inválida.'
  )
  assert.equal(
    validateDailyReviewDraft({ data: '2026-12-08', planejadas: -1, concluidas: 1 }),
    'Informe contagens inteiras e não negativas.'
  )
  assert.equal(
    validateDailyReviewDraft({ data: '2026-12-08', planejadas: 1.5, concluidas: 1 }),
    'Informe contagens inteiras e não negativas.'
  )
  assert.equal(
    validateDailyReviewDraft({ data: '2026-12-08', planejadas: 2001, concluidas: 1 }),
    'Informe contagens inteiras e não negativas.'
  )

  const weekly = {
    semanaInicio: '2026-12-07',
    porFrente: [{ frenteId: 'frente-trabalho', concluidas: 1, abertas: 2, marcosAbertos: 0 }],
    tarefasTravadas: [{ taskId: 'task-1', diasParada: 8, decisao: null }]
  }
  assert.equal(validateWeeklyReviewDraft(weekly), null)
  assert.equal(validateWeeklyReviewDraft(null), 'Início da semana inválido.')
  assert.equal(
    validateWeeklyReviewDraft({ ...weekly, semanaInicio: 'x' }),
    'Início da semana inválido.'
  )
  assert.equal(
    validateWeeklyReviewDraft({ ...weekly, porFrente: 'x' }),
    'Revisão semanal inválida.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      porFrente: [{ frenteId: '', concluidas: 0, abertas: 0, marcosAbertos: 0 }]
    }),
    'Frente da revisão inválida.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      porFrente: [{ frenteId: 'f', concluidas: -1, abertas: 0, marcosAbertos: 0 }]
    }),
    'Informe contagens inteiras e não negativas.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      porFrente: [{ frenteId: 'f', concluidas: 0, abertas: 0, marcosAbertos: 101 }]
    }),
    'Informe contagens inteiras e não negativas.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      tarefasTravadas: [{ taskId: '', diasParada: 8, decisao: null }]
    }),
    'Tarefa da revisão inválida.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      tarefasTravadas: [{ taskId: 't', diasParada: -1, decisao: null }]
    }),
    'Dias parados inválidos.'
  )
  assert.equal(
    validateWeeklyReviewDraft({
      ...weekly,
      tarefasTravadas: [{ taskId: 't', diasParada: 1, decisao: 'apagar' }]
    }),
    'Decisão inválida para tarefa parada.'
  )

  assert.equal(isConflictError(new Error('A tarefa foi alterada por outra sessão.')), true)
  assert.equal(isConflictError({ message: 'alterada por outra sessão' }), true)
  assert.equal(isConflictError('erro comum'), false)
  assert.equal(isConflictError(null), false)
})

test('sugestões e tarefas paradas da revisão semanal', () => {
  const snapshot = {
    ...defaultOrganizerState(),
    tarefas: [
      task({ id: 'old', lista: 'executando', movidaEm: '2020-01-01T00:00:00.000Z' }),
      task({
        id: 'done',
        lista: 'finalizado',
        frenteId: 'frente-lazer',
        movidaEm: '2020-01-01T00:00:00.000Z'
      }),
      task({ id: 'new', lista: 'backlog', frenteId: 'frente-lazer' })
    ],
    marcos: [milestone()]
  }
  const suggestions = buildWeeklySuggestions(snapshot)
  assert.deepEqual(
    suggestions.map((row) => [row.frenteId, row.concluidas, row.abertas, row.marcosAbertos]),
    [
      ['frente-trabalho', 0, 1, 1],
      ['frente-projetos', 0, 0, 0],
      ['frente-pessoal', 0, 0, 0],
      ['frente-lazer', 1, 1, 0]
    ]
  )
  const empty = buildWeeklySuggestions(null)
  assert.equal(empty.length, 4)
  const stale = collectStaleTasks(snapshot, Date.parse('2026-12-08T10:00:00.000Z'))
  assert.equal(stale.length, 1)
  assert.equal(stale[0].taskId, 'old')
  assert.ok(stale[0].diasParada > 7)
  assert.deepEqual(collectStaleTasks(null, 0), [])
})

test('respostas IPC e helpers de contagem', () => {
  assert.equal(unwrapIpcResponse({ success: true, data: { ok: true } }).ok, true)
  assert.deepEqual(unwrapIpcResponse({ success: true }), undefined)
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
  assert.throws(() => unwrapIpcResponse({ success: false }), /Não foi possível concluir/)
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: { message: 'Falha específica' } }),
    /Falha específica/
  )
  assert.equal(parseCountValue('12'), 12)
  assert.equal(parseCountValue(' 0 '), 0)
  assert.equal(Number.isNaN(parseCountValue('')), true)
  assert.equal(Number.isNaN(parseCountValue('-1')), true)
  assert.equal(Number.isNaN(parseCountValue('1.5')), true)
  assert.equal(parseCountValue('abc'), Number.NaN)
  assert.match(planFeedbackMessage(true), /salvo/)
  assert.match(planFeedbackMessage(false), /inválido/)
})

test('createTauriInvoke e listenTauriEvent aceitam Tauri global e __TAURI_INTERNALS__', async () => {
  const calls = []
  const globalWin = {
    __TAURI__: {
      core: {
        invoke: (command, args) => {
          calls.push([command, args])
          return Promise.resolve({ success: true })
        }
      }
    }
  }
  const invokeGlobal = createTauriInvoke(globalWin)
  await invokeGlobal('cmd', { a: 1 })
  assert.deepEqual(calls, [['cmd', { a: 1 }]])

  const internalsWin = {
    __TAURI_INTERNALS__: {
      invoke: (command) => Promise.resolve(command)
    }
  }
  const invokeInternals = createTauriInvoke(internalsWin)
  assert.equal(await invokeInternals('cmd'), 'cmd')
  assert.equal(createTauriInvoke({}), null)
  assert.equal(createTauriInvoke(null), null)

  let unlistened = false
  const events = []
  const win = {
    __TAURI__: {
      event: {
        listen(name, handler) {
          events.push(name)
          handler({ payload: 1 })
          return Promise.resolve(() => {
            unlistened = true
          })
        }
      }
    }
  }
  const handler = () => {}
  const stop = listenTauriEvent(win, 'organizador:changed', handler)
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(events, ['organizador:changed'])
  stop()
  assert.equal(unlistened, true)

  assert.equal(listenTauriEvent({}, 'x', handler), null)
  const throwing = {
    __TAURI__: {
      event: {
        listen() {
          throw new Error('falha')
        }
      }
    }
  }
  assert.equal(listenTauriEvent(throwing, 'x', handler), null)

  let lateUnlistened = false
  const lateWin = {
    __TAURI__: {
      event: {
        listen() {
          return Promise.resolve(() => {
            lateUnlistened = true
          })
        }
      }
    }
  }
  const stopLate = listenTauriEvent(lateWin, 'x', handler)
  stopLate()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(lateUnlistened, true)

  const syncWin = {
    __TAURI__: {
      event: {
        listen() {
          return () => {}
        }
      }
    }
  }
  const stopSync = listenTauriEvent(syncWin, 'x', handler)
  stopSync()
  const badWin = {
    __TAURI__: {
      event: {
        listen() {
          return 42
        }
      }
    }
  }
  assert.equal(typeof listenTauriEvent(badWin, 'x', handler), 'function')
  const rejectedWin = {
    __TAURI__: {
      event: {
        listen() {
          return Promise.reject(new Error('offline'))
        }
      }
    }
  }
  assert.equal(typeof listenTauriEvent(rejectedWin, 'x', handler), 'function')
  await Promise.resolve()
  await Promise.resolve()
})
