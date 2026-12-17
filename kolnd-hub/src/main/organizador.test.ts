import { describe, expect, it } from 'vitest'
import {
  ORGANIZER_LIMITS,
  defaultOrganizerState,
  normalizeOrganizerState,
  type OrganizerState,
  type OrganizerTask
} from '../shared/organizador'
import { createOrganizadorDomain, type OrganizadorDomainDeps } from './organizador'

const NOW = '2026-12-08T10:00:00.000Z'
const LATER = '2026-12-08T11:30:00.000Z'

interface Harness {
  domain: ReturnType<typeof createOrganizadorDomain>
  writes: number
  notifications: OrganizerState[]
  current: () => OrganizerState
  setNow: (value: string) => void
}

function harness(initial: OrganizerState = defaultOrganizerState()): Harness {
  let state = initial
  let now = NOW
  let counter = 0
  let writes = 0
  const notifications: OrganizerState[] = []

  const deps: OrganizadorDomainDeps = {
    store: {
      get: () => state,
      set: (input) => {
        writes += 1
        state = normalizeOrganizerState(input)
        return { success: true }
      }
    },
    now: () => now,
    newId: () => `novo-${++counter}`,
    notify: (snapshot) => notifications.push(snapshot)
  }

  return {
    domain: createOrganizadorDomain(deps),
    get writes() {
      return writes
    },
    notifications,
    current: () => state,
    setNow: (value) => {
      now = value
    }
  } as Harness
}

function withTask(overrides: Partial<OrganizerTask> = {}): OrganizerTask {
  return {
    id: 'task-a',
    titulo: 'Tarefa A',
    descricao: '',
    lista: 'backlog',
    ordem: 0,
    frenteId: 'frente-trabalho',
    prioridade: 'media',
    milestoneId: null,
    prazoEm: null,
    tags: [],
    origem: 'manual',
    versao: 1,
    movidaEm: NOW,
    criadaEm: NOW,
    atualizadaEm: NOW,
    ...overrides
  }
}

function stateWithTasks(...tasks: OrganizerTask[]): OrganizerState {
  return { ...defaultOrganizerState(), tarefas: tasks }
}

describe('domínio do Organizador — tarefas', () => {
  it('cria tarefa com ordem densa, versão 1, timestamps e evento de mudança', () => {
    const h = harness()
    const created = h.domain.createTask({
      titulo: '  Entregar relatório  ',
      descricao: 'até sexta',
      frenteId: 'frente-trabalho',
      prioridade: 'alta',
      tags: ['trabalho']
    })

    expect(created).toMatchObject({
      id: 'novo-1',
      titulo: 'Entregar relatório',
      lista: 'backlog',
      ordem: 0,
      prioridade: 'alta',
      versao: 1,
      criadaEm: NOW,
      movidaEm: NOW,
      atualizadaEm: NOW
    })
    expect(h.current().tarefas).toHaveLength(1)
    expect(h.notifications[h.notifications.length - 1]?.tarefas[0].id).toBe('novo-1')
  })

  it('rejeita tarefa sem frente existente, enum inválido e chave fora do contrato', () => {
    const h = harness()
    expect(() => h.domain.createTask({ titulo: 'x', frenteId: 'ausente' })).toThrow(
      'não encontrada'
    )
    expect(() =>
      h.domain.createTask({ titulo: 'x', frenteId: 'frente-trabalho', prioridade: 'urgente' })
    ).toThrow('Prioridade')
    expect(() =>
      h.domain.createTask({ titulo: 'x', frenteId: 'frente-trabalho', lista: 'arquivada' })
    ).toThrow('Lista')
    expect(() =>
      h.domain.createTask({ titulo: 'x', frenteId: 'frente-trabalho', campoExtra: true })
    ).toThrow('Tarefa inválida')
    expect(h.writes).toBe(0)
  })

  it('respeita o cap de tarefas', () => {
    const h = harness(
      stateWithTasks(
        ...Array.from({ length: ORGANIZER_LIMITS.tarefas }, (_, index) =>
          withTask({ id: `task-${index}`, ordem: index })
        )
      )
    )
    expect(() => h.domain.createTask({ titulo: 'nova', frenteId: 'frente-trabalho' })).toThrow(
      'Limite'
    )
  })

  it('atualiza com concorrência otimista e preserva movidaEm', () => {
    const h = harness(stateWithTasks(withTask()))
    h.setNow(LATER)
    const updated = h.domain.updateTask(
      'task-a',
      { titulo: 'Tarefa revisada', prioridade: 'critica' },
      1
    )
    expect(updated).toMatchObject({
      titulo: 'Tarefa revisada',
      prioridade: 'critica',
      versao: 2,
      movidaEm: NOW,
      atualizadaEm: LATER
    })
    expect(() => h.domain.updateTask('task-a', { titulo: 'outra' }, 1)).toThrow('outra sessão')
  })

  it('não deixa atualizar lista pelo patch genérico (só move muda de lista)', () => {
    const h = harness(stateWithTasks(withTask()))
    expect(() => h.domain.updateTask('task-a', { lista: 'pronto' }, 1)).toThrow(
      'Alteração de tarefa inválida'
    )
    expect(h.current().tarefas[0]).toEqual(withTask())
  })

  it('move dentro da mesma lista, incrementa versão e atualiza movidaEm/atualizadaEm', () => {
    const h = harness(
      stateWithTasks(
        withTask({ id: 'a', ordem: 0 }),
        withTask({ id: 'b', ordem: 1 }),
        withTask({ id: 'c', ordem: 2 })
      )
    )
    h.setNow(LATER)
    const moved = h.domain.moveTask('a', 'backlog', 2, 1)
    expect(moved).toMatchObject({ id: 'a', lista: 'backlog', ordem: 2, versao: 2 })
    expect(moved.movidaEm).toBe(LATER)
    expect(
      h
        .current()
        .tarefas.slice()
        .sort((a, b) => a.ordem - b.ordem)
        .map((task) => task.id)
    ).toEqual(['b', 'c', 'a'])
  })

  it('remove só com confirmação e densifica a lista restante', () => {
    const h = harness(
      stateWithTasks(
        withTask({ id: 'a', ordem: 0 }),
        withTask({ id: 'b', ordem: 1 }),
        withTask({ id: 'c', ordem: 2 })
      )
    )
    expect(() => h.domain.removeTask('b', false)).toThrow('confirmação')
    expect(h.domain.removeTask('b', true)).toEqual({ ok: true })
    expect(
      h
        .current()
        .tarefas.slice()
        .sort((a, b) => a.ordem - b.ordem)
        .map((task) => [task.id, task.ordem])
    ).toEqual([
      ['a', 0],
      ['c', 1]
    ])
  })
})

describe('domínio do Organizador — frentes e marcos', () => {
  it('cria e edita frentes com validação de tipo', () => {
    const h = harness()
    const frente = h.domain.createFrente({
      nome: 'Estudos',
      kind: 'projeto',
      cor: '#112233'
    })
    expect(frente).toMatchObject({
      id: 'novo-1',
      nome: 'Estudos',
      kind: 'projeto',
      ativa: true,
      cor: '#112233'
    })
    expect(() => h.domain.createFrente({ nome: 'X', kind: 'outro' })).toThrow('Tipo de frente')
    const updated = h.domain.updateFrente(frente.id, { ativa: false, nome: 'Estudos 2' })
    expect(updated).toMatchObject({ nome: 'Estudos 2', ativa: false })
  })

  it('bloqueia remover frente com tarefas e exige confirmação', () => {
    const h = harness(stateWithTasks(withTask()))
    expect(() => h.domain.removeFrente('frente-trabalho', false)).toThrow('confirmação')
    expect(() => h.domain.removeFrente('frente-trabalho', true)).toThrow('ainda tem tarefas')
    expect(h.current().frentes.some((frente) => frente.id === 'frente-trabalho')).toBe(true)
  })

  it('cria marco e exige confirmação para congelar', () => {
    const h = harness()
    const marco = h.domain.createMilestone({
      frenteId: 'frente-trabalho',
      titulo: 'Entrega',
      alvoEm: '2026-12-20'
    })
    expect(marco).toMatchObject({ status: 'aberto', alvoEm: '2026-12-20' })
    expect(() => h.domain.updateMilestone(marco.id, { status: 'congelado' })).toThrow('confirmação')
    const frozen = h.domain.updateMilestone(marco.id, { status: 'congelado' }, true)
    expect(frozen.status).toBe('congelado')
  })

  it('remove marco só com confirmação e limpa referências nas tarefas', () => {
    const h = harness()
    const marco = h.domain.createMilestone({ frenteId: 'frente-trabalho', titulo: 'Entrega' })
    const task = h.domain.createTask({
      titulo: 'Tarefa',
      frenteId: 'frente-trabalho',
      milestoneId: marco.id
    })
    expect(() => h.domain.removeMilestone(marco.id, false)).toThrow('confirmação')
    expect(h.domain.removeMilestone(marco.id, true)).toEqual({ ok: true })
    expect(h.current().tarefas.find((item) => item.id === task.id)?.milestoneId).toBeNull()
  })
})

describe('domínio do Organizador — plano e revisões', () => {
  it('salva plano válido, preserva criadoEm no upsert e rejeita sobreposição', () => {
    const h = harness()
    const plan = {
      data: '2026-12-08',
      blocos: [
        {
          id: 'bloco-1',
          data: '2026-12-08',
          inicio: '09:00',
          fim: '10:00',
          tipo: 'foco',
          titulo: 'Foco',
          taskId: null,
          frenteId: null
        }
      ],
      mitTaskId: null,
      criadoEm: NOW,
      atualizadoEm: NOW
    }
    const first = h.domain.savePlan(plan)
    expect(first.criadoEm).toBe(NOW)
    h.setNow(LATER)
    const second = h.domain.savePlan({ ...plan, blocos: [] })
    expect(second.criadoEm).toBe(NOW)
    expect(second.atualizadoEm).toBe(LATER)
    expect(h.current().planos).toHaveLength(1)

    expect(() =>
      h.domain.savePlan({
        ...plan,
        blocos: [
          plan.blocos[0],
          { ...plan.blocos[0], id: 'bloco-2', inicio: '09:30', fim: '10:30' }
        ]
      })
    ).toThrow('Plano diário inválido')
  })

  it('salva revisões diária e semanal substituindo pela mesma chave', () => {
    const h = harness()
    const daily = h.domain.saveDailyReview({
      data: '2026-12-08',
      planejadas: 4,
      concluidas: 3,
      gargalos: ['contexto'],
      observacoes: ''
    })
    expect(daily.taxaConclusao).toBe(0.75)
    h.setNow(LATER)
    const dailyUpdated = h.domain.saveDailyReview({
      data: '2026-12-08',
      planejadas: 5,
      concluidas: 5,
      gargalos: [],
      observacoes: 'ok'
    })
    expect(dailyUpdated.criadoEm).toBe(NOW)
    expect(h.current().revisoesDiarias).toHaveLength(1)

    const weekly = h.domain.saveWeeklyReview({
      semanaInicio: '2026-12-07',
      porFrente: [{ frenteId: 'frente-trabalho', concluidas: 2, abertas: 1, marcosAbertos: 0 }],
      tarefasTravadas: []
    })
    expect(weekly.semanaInicio).toBe('2026-12-07')
    expect(h.current().revisoesSemanais).toHaveLength(1)
  })

  it('propaga erro de persistência e não notifica', () => {
    let notified = 0
    const domain = createOrganizadorDomain({
      store: {
        get: () => defaultOrganizerState(),
        set: () => ({ success: false, error: 'disco cheio' })
      },
      now: () => NOW,
      newId: () => 'novo-1',
      notify: () => {
        notified += 1
      }
    })
    expect(() => domain.createTask({ titulo: 'x', frenteId: 'frente-trabalho' })).toThrow(
      'disco cheio'
    )
    expect(notified).toBe(0)
  })
})
