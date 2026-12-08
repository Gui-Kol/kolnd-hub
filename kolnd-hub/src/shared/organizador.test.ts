import { describe, expect, it } from 'vitest'
import {
  completionRate,
  defaultOrganizerState,
  isOrganizerDate,
  isStale,
  moveTask,
  nextOrder,
  normalizeOrders,
  normalizeOrganizerDailyReview,
  normalizeOrganizerFrentes,
  normalizeOrganizerPlan,
  normalizeOrganizerReviews,
  normalizeOrganizerState,
  normalizeOrganizerTask,
  normalizeOrganizerWeeklyReview,
  ORGANIZER_LIMITS,
  pickMit,
  type OrganizerDailyPlan,
  type OrganizerFrente,
  type OrganizerMilestone,
  type OrganizerTask
} from './organizador'

function task(patch: Partial<OrganizerTask> = {}): OrganizerTask {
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
    movidaEm: '2026-12-01T12:00:00.000Z',
    criadaEm: '2026-12-01T12:00:00.000Z',
    atualizadaEm: '2026-12-01T12:00:00.000Z',
    ...patch
  }
}

function frente(patch: Partial<OrganizerFrente> = {}): OrganizerFrente {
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

function milestone(patch: Partial<OrganizerMilestone> = {}): OrganizerMilestone {
  return {
    id: 'milestone-1',
    frenteId: 'frente-trabalho',
    titulo: 'Entrega',
    status: 'aberto',
    alvoEm: null,
    criadoEm: '2026-12-01T12:00:00.000Z',
    atualizadoEm: '2026-12-01T12:00:00.000Z',
    ...patch
  }
}

function plan(patch: Partial<OrganizerDailyPlan> = {}): OrganizerDailyPlan {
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

describe('contrato e normalização de tarefas', () => {
  it('cria o default com as quatro frentes editáveis e coleções independentes', () => {
    const first = defaultOrganizerState()
    const second = defaultOrganizerState()
    expect(first.frentes.map((item) => item.nome)).toEqual([
      'NTT DATA',
      'Projetos paralelos',
      'Pessoal',
      'Lazer'
    ])
    expect(first.tarefas).toEqual([])
    expect(first).not.toBe(second)
    expect(first.frentes).not.toBe(second.frentes)
  })

  it('descarta tarefa sem campos obrigatórios e limita o conteúdo', () => {
    expect(normalizeOrganizerTask(null)).toBeNull()
    expect(normalizeOrganizerTask({})).toBeNull()
    expect(normalizeOrganizerTask(task({ titulo: '' }))).toBeNull()
    expect(normalizeOrganizerTask(task({ titulo: 'x'.repeat(161) }))).toBeNull()

    const normalized = normalizeOrganizerTask(
      task({
        titulo: '  Título válido  ',
        descricao: 'x'.repeat(4_100),
        tags: [' Urgente ', 'urgente', '', 'x'.repeat(25), 'Casa'],
        versao: 0
      })
    )
    expect(normalized).toMatchObject({
      titulo: 'Título válido',
      tags: ['Urgente', 'Casa'],
      versao: 1
    })
    expect(normalized?.descricao).toHaveLength(ORGANIZER_LIMITS.descricao)
  })

  it('lista, prioridade e origem desconhecidas caem em valores seguros', () => {
    expect(
      normalizeOrganizerTask({
        ...task(),
        lista: 'arquivada',
        prioridade: 'urgente',
        origem: 'desconhecida'
      })
    ).toMatchObject({ lista: 'backlog', prioridade: 'media', origem: 'manual' })
  })

  it('normaliza frentes, remove ids duplicados e aplica o cap', () => {
    const items = Array.from({ length: 105 }, (_, index) =>
      frente({ id: `frente-${index}`, nome: `Frente ${index}` })
    )
    items.push(items[0])
    const normalized = normalizeOrganizerFrentes(items)
    expect(normalized).toHaveLength(ORGANIZER_LIMITS.frentes)
    expect(new Set(normalized.map((item) => item.id)).size).toBe(ORGANIZER_LIMITS.frentes)
    expect(normalizeOrganizerFrentes('lixo')).toEqual([])
  })

  it('aceita somente datas civis reais', () => {
    expect(isOrganizerDate('2026-02-28')).toBe(true)
    expect(isOrganizerDate('2026-02-30')).toBe(false)
    expect(isOrganizerDate('08/12/2026')).toBe(false)
  })
})

describe('ordem e move', () => {
  it('normaliza ordens duplicadas de forma densa sem mutar a entrada', () => {
    const input = [
      task({ id: 'a', ordem: 8 }),
      task({ id: 'b', ordem: 8 }),
      task({ id: 'c', ordem: 2, lista: 'pronto' })
    ]
    const output = normalizeOrders(input, 'backlog')
    expect(output.map((item) => [item.id, item.ordem])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2]
    ])
    expect(input[0].ordem).toBe(8)
    expect(nextOrder(output, 'backlog')).toBe(2)
    expect(nextOrder(output, 'pronto')).toBe(1)
  })

  it('move entre listas, incrementa a versão e densifica origem e destino', () => {
    const input = [
      task({ id: 'a', ordem: 0 }),
      task({ id: 'b', ordem: 1, versao: 3 }),
      task({ id: 'c', ordem: 2 }),
      task({ id: 'd', lista: 'pronto', ordem: 0 })
    ]
    const output = moveTask(input, 'b', 'pronto', 1, 3)
    expect(output.find((item) => item.id === 'b')).toMatchObject({
      lista: 'pronto',
      ordem: 1,
      versao: 4
    })
    expect(
      output
        .filter((item) => item.lista === 'backlog')
        .sort((a, b) => a.ordem - b.ordem)
        .map((item) => [item.id, item.ordem])
    ).toEqual([
      ['a', 0],
      ['c', 1]
    ])
    expect(input.find((item) => item.id === 'b')).toMatchObject({ lista: 'backlog', versao: 3 })
  })

  it('reordena dentro da mesma lista usando o índice após remover o item', () => {
    const output = moveTask(
      [task({ id: 'a' }), task({ id: 'b', ordem: 1 }), task({ id: 'c', ordem: 2 })],
      'a',
      'backlog',
      2,
      1
    )
    expect(
      output
        .filter((item) => item.lista === 'backlog')
        .sort((a, b) => a.ordem - b.ordem)
        .map((item) => item.id)
    ).toEqual(['b', 'c', 'a'])
  })

  it('rejeita versão divergente, lista e índice inválidos sem alterar as tarefas', () => {
    const input = [task()]
    expect(() => moveTask(input, 'task-1', 'pronto', 0, 2)).toThrow('outra sessão')
    expect(() => moveTask(input, 'task-1', 'arquivada' as never, 0, 1)).toThrow('Lista')
    expect(() => moveTask(input, 'task-1', 'pronto', 1, 1)).toThrow('Índice')
    expect(() => moveTask(input, 'ausente', 'pronto', 0, 1)).toThrow('não encontrada')
    expect(input).toEqual([task()])
  })
})

describe('stale, completionRate e MIT', () => {
  it('considera travada somente depois de sete dias completos', () => {
    const current = task({ movidaEm: '2026-12-01T12:00:00.000Z' })
    expect(isStale(current, '2026-12-08T12:00:00.000Z')).toBe(false)
    expect(isStale(current, '2026-12-08T12:00:00.001Z')).toBe(true)
    expect(isStale(current, 'data inválida')).toBe(false)
  })

  it('calcula a taxa com divisão por zero segura e teto de 1', () => {
    expect(completionRate(0, 0)).toBe(0)
    expect(completionRate(0, 3)).toBe(0)
    expect(completionRate(4, 1)).toBe(0.25)
    expect(completionRate(2, 5)).toBe(1)
    expect(completionRate(Number.NaN, 1)).toBe(0)
  })

  it('prioriza criticidade, marco aberto e prazo, com desempate determinístico', () => {
    const fronts = [frente()]
    const milestones = [milestone()]
    const tasks = [
      task({ id: 'b', prioridade: 'alta', prazoEm: '2026-12-20' }),
      task({ id: 'a', prioridade: 'alta', prazoEm: '2026-12-20' }),
      task({ id: 'critical', prioridade: 'critica', prazoEm: '2026-12-30' })
    ]
    expect(pickMit(tasks, fronts, milestones)?.id).toBe('critical')
    expect(pickMit(tasks.slice(0, 2), fronts, milestones)?.id).toBe('a')
    expect(
      pickMit(
        [
          task({ id: 'plain', prioridade: 'alta', prazoEm: '2026-12-01' }),
          task({ id: 'milestone', prioridade: 'alta', milestoneId: 'milestone-1' })
        ],
        fronts,
        milestones
      )?.id
    ).toBe('milestone')
  })

  it('ignora concluídas e frentes inativas', () => {
    expect(
      pickMit(
        [task({ id: 'done', lista: 'finalizado' }), task({ id: 'open' })],
        [frente({ ativa: false })],
        []
      )
    ).toBeNull()
  })
})

describe('plano e revisões', () => {
  it('ordena blocos válidos e normaliza o MIT', () => {
    const input = plan({
      blocos: [
        { ...plan().blocos[0], id: 'late', inicio: '11:00', fim: '12:00' },
        { ...plan().blocos[0], id: 'early', inicio: '08:00', fim: '09:00' }
      ]
    })
    expect(normalizeOrganizerPlan(input)?.blocos.map((block) => block.id)).toEqual([
      'early',
      'late'
    ])
  })

  it('rejeita sobreposição, horário invertido, dia divergente e excesso de blocos', () => {
    const first = plan().blocos[0]
    expect(
      normalizeOrganizerPlan(
        plan({
          blocos: [first, { ...first, id: 'block-2', inicio: '09:30', fim: '10:30' }]
        })
      )
    ).toBeNull()
    expect(
      normalizeOrganizerPlan(plan({ blocos: [{ ...first, inicio: '10:00', fim: '09:00' }] }))
    ).toBeNull()
    expect(normalizeOrganizerPlan(plan({ blocos: [{ ...first, data: '2026-12-09' }] }))).toBeNull()
    expect(
      normalizeOrganizerPlan(
        plan({
          blocos: Array.from({ length: 25 }, (_, index) => ({ ...first, id: `block-${index}` }))
        })
      )
    ).toBeNull()
  })

  it('deriva a taxa da revisão diária e limita textos', () => {
    const review = normalizeOrganizerDailyReview({
      data: '2026-12-08',
      planejadas: 4,
      concluidas: 3,
      taxaConclusao: 99,
      gargalos: [' Gargalo '],
      mitProximoDiaTaskId: null,
      observacoes: 'x'.repeat(4_100),
      criadoEm: '2026-12-08T20:00:00.000Z'
    })
    expect(review).toMatchObject({ taxaConclusao: 0.75, gargalos: ['Gargalo'] })
    expect(review?.observacoes).toHaveLength(4_000)
    expect(normalizeOrganizerDailyReview({ data: '2026-12-08' })).toBeNull()
  })

  it('normaliza revisão semanal e rejeita decisão fora da whitelist', () => {
    const valid = {
      semanaInicio: '2026-12-07',
      porFrente: [{ frenteId: 'frente-trabalho', concluidas: 2, abertas: 3, marcosAbertos: 1 }],
      tarefasTravadas: [{ taskId: 'task-1', diasParada: 9, decisao: 'agendar' }],
      criadoEm: '2026-12-08T20:00:00.000Z'
    }
    expect(normalizeOrganizerWeeklyReview(valid)?.tarefasTravadas[0].decisao).toBe('agendar')
    expect(
      normalizeOrganizerWeeklyReview({
        ...valid,
        tarefasTravadas: [{ taskId: 'task-1', diasParada: 9, decisao: 'apagar' }]
      })?.tarefasTravadas
    ).toEqual([])
  })

  it('deduplica e poda os históricos pelos mais recentes', () => {
    const reviews = normalizeOrganizerReviews({
      revisoesDiarias: [
        {
          data: '2026-12-01',
          planejadas: 1,
          concluidas: 1,
          gargalos: [],
          observacoes: ''
        },
        {
          data: '2026-12-02',
          planejadas: 2,
          concluidas: 1,
          gargalos: [],
          observacoes: ''
        },
        {
          data: '2026-12-01',
          planejadas: 9,
          concluidas: 9,
          gargalos: [],
          observacoes: ''
        }
      ],
      revisoesSemanais: []
    })
    expect(reviews.revisoesDiarias.map((review) => review.data)).toEqual([
      '2026-12-02',
      '2026-12-01'
    ])
    expect(reviews.revisoesDiarias[1].planejadas).toBe(1)
  })
})

describe('normalizeOrganizerState', () => {
  it('volta ao default para valor inválido e remove referências penduradas', () => {
    expect(normalizeOrganizerState('corrompido')).toEqual(defaultOrganizerState())
    const state = normalizeOrganizerState({
      ...defaultOrganizerState(),
      tarefas: [
        task({ milestoneId: 'ausente' }),
        task({ id: 'orphan', frenteId: 'frente-ausente' })
      ],
      marcos: [milestone({ frenteId: 'frente-ausente' })],
      planos: [plan({ mitTaskId: 'ausente' })]
    })
    expect(state.tarefas).toHaveLength(1)
    expect(state.tarefas[0].milestoneId).toBeNull()
    expect(state.marcos).toEqual([])
    expect(state.planos[0].mitTaskId).toBeNull()
    expect(state.planos[0].blocos[0]).toMatchObject({
      taskId: 'task-1',
      frenteId: 'frente-trabalho'
    })
  })
})
