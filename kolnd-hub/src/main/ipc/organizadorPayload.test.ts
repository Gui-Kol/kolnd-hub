import { describe, expect, it } from 'vitest'
import {
  readDailyReviewPayload,
  readFrenteCreatePayload,
  readFrenteUpdatePayload,
  readMilestoneCreatePayload,
  readMilestoneUpdatePayload,
  readPlanSavePayload,
  readRemovePayload,
  readTaskCreatePayload,
  readTaskMovePayload,
  readTaskUpdatePayload,
  readWeeklyReviewPayload
} from './organizadorPayload'

const taskCreate = { titulo: 'Tarefa', frenteId: 'frente-trabalho' }

describe('payloads do Organizador — tarefas', () => {
  it('aceita criação válida e rejeita campos fora do contrato', () => {
    expect(readTaskCreatePayload({ ...taskCreate, prioridade: 'alta' })).toMatchObject(taskCreate)
    expect(() => readTaskCreatePayload({ ...taskCreate, campoExtra: true })).toThrow(
      'Tarefa inválida'
    )
    expect(() => readTaskCreatePayload({ frenteId: 'frente-trabalho' })).toThrow('Título')
    expect(() => readTaskCreatePayload({ titulo: 'x' })).toThrow('Frente')
    expect(() => readTaskCreatePayload({ ...taskCreate, titulo: 'x'.repeat(161) })).toThrow(
      'Título'
    )
    expect(() => readTaskCreatePayload({ ...taskCreate, lista: 'arquivada' })).toThrow('Lista')
    expect(() => readTaskCreatePayload({ ...taskCreate, prioridade: 'urgente' })).toThrow(
      'Prioridade'
    )
    expect(() => readTaskCreatePayload({ ...taskCreate, origem: 'ia' })).toThrow('Origem')
    expect(() => readTaskCreatePayload({ ...taskCreate, prazoEm: '31/02/2026' })).toThrow('Prazo')
    expect(() => readTaskCreatePayload({ ...taskCreate, tags: new Array(9).fill('x') })).toThrow(
      'Tags'
    )
    expect(() => readTaskCreatePayload(null)).toThrow('Tarefa inválida')
  })

  it('valida update e move incluindo versão esperada', () => {
    expect(
      readTaskUpdatePayload({ id: 'task-1', patch: { titulo: 'Novo' }, versaoEsperada: 2 })
    ).toMatchObject({ id: 'task-1', versaoEsperada: 2 })
    expect(() =>
      readTaskUpdatePayload({ id: 'task-1', patch: { lista: 'pronto' }, versaoEsperada: 2 })
    ).toThrow('Alteração de tarefa inválida')
    expect(() => readTaskUpdatePayload({ id: 'task-1', patch: {}, versaoEsperada: 0 })).toThrow(
      'Versão'
    )
    expect(
      readTaskMovePayload({ id: 'task-1', lista: 'backlog', indice: 0, versaoEsperada: 1 })
    ).toMatchObject({ lista: 'backlog', indice: 0 })
    expect(() =>
      readTaskMovePayload({ id: 'task-1', lista: 'arquivada', indice: 0, versaoEsperada: 1 })
    ).toThrow('Lista')
    expect(() =>
      readTaskMovePayload({ id: 'task-1', lista: 'backlog', indice: -1, versaoEsperada: 1 })
    ).toThrow('Índice')
  })

  it('exige confirmação explícita para remover', () => {
    expect(readRemovePayload({ id: 'task-1', confirmado: true }, 'Tarefa inválida.')).toEqual({
      id: 'task-1',
      confirmado: true
    })
    expect(() =>
      readRemovePayload({ id: 'task-1', confirmado: false }, 'Tarefa inválida.')
    ).toThrow('Confirmação')
    expect(() =>
      readRemovePayload({ id: 'task-1', confirmado: true, extra: 1 }, 'Tarefa inválida.')
    ).toThrow('Requisição inválida')
  })
})

describe('payloads do Organizador — frentes e marcos', () => {
  it('valida frente create/update', () => {
    expect(readFrenteCreatePayload({ nome: 'Estudos', kind: 'projeto' })).toMatchObject({
      nome: 'Estudos'
    })
    expect(() => readFrenteCreatePayload({ nome: '' })).toThrow('Nome')
    expect(() => readFrenteCreatePayload({ nome: 'X', kind: 'outro' })).toThrow('Tipo')
    expect(() => readFrenteCreatePayload({ nome: 'X', wipLimit: 0 })).toThrow('Limite WIP')
    expect(() => readFrenteCreatePayload({ nome: 'X', cor: 'vermelho' })).toThrow('Cor')
    expect(readFrenteUpdatePayload({ id: 'frente-1', patch: { ativa: false } })).toMatchObject({
      id: 'frente-1'
    })
    expect(() => readFrenteUpdatePayload({ id: 'frente-1', patch: { cor: '#123' } })).toThrow('Cor')
  })

  it('valida marco create/update e aceita confirmação só booleana', () => {
    expect(
      readMilestoneCreatePayload({
        frenteId: 'frente-trabalho',
        titulo: 'Entrega',
        alvoEm: '2026-12-20'
      })
    ).toMatchObject({ titulo: 'Entrega' })
    expect(() => readMilestoneCreatePayload({ frenteId: 'frente-trabalho' })).toThrow('Título')
    expect(() =>
      readMilestoneCreatePayload({
        frenteId: 'frente-trabalho',
        titulo: 'x',
        alvoEm: '2026-02-30'
      })
    ).toThrow('Data-alvo')
    expect(
      readMilestoneUpdatePayload({ id: 'marco-1', patch: { status: 'aberto' } })
    ).toMatchObject({ id: 'marco-1' })
    expect(() =>
      readMilestoneUpdatePayload({ id: 'marco-1', patch: {}, confirmado: 'sim' })
    ).toThrow('Confirmação')
    expect(() =>
      readMilestoneUpdatePayload({ id: 'marco-1', patch: { status: 'sumido' } })
    ).toThrow('Status')
  })
})

describe('payloads do Organizador — plano e revisões', () => {
  it('valida o formato do plano antes de normalizar blocos', () => {
    const plano = { data: '2026-12-08', blocos: [] }
    expect(readPlanSavePayload({ plano })).toEqual(plano)
    expect(() => readPlanSavePayload({})).toThrow('Plano diário inválido')
    expect(() => readPlanSavePayload({ plano: { data: '2026-02-30', blocos: [] } })).toThrow(
      'Data do plano'
    )
    expect(() => readPlanSavePayload({ plano: { data: '2026-12-08' } })).toThrow('Blocos')
    expect(() =>
      readPlanSavePayload({ plano: { data: '2026-12-08', blocos: new Array(25).fill({}) } })
    ).toThrow('Blocos')
  })

  it('valida revisões diária e semanal', () => {
    expect(
      readDailyReviewPayload({
        revisao: { data: '2026-12-08', planejadas: 3, concluidas: 2 }
      })
    ).toMatchObject({ data: '2026-12-08' })
    expect(() =>
      readDailyReviewPayload({ revisao: { data: '2026-12-08', planejadas: -1, concluidas: 0 } })
    ).toThrow('Contagem')
    expect(() =>
      readDailyReviewPayload({ revisao: { data: '2026-12-08', planejadas: 1 } })
    ).toThrow('Contagem')

    expect(
      readWeeklyReviewPayload({
        revisao: { semanaInicio: '2026-12-07', porFrente: [], tarefasTravadas: [] }
      })
    ).toMatchObject({ semanaInicio: '2026-12-07' })
    expect(() =>
      readWeeklyReviewPayload({ revisao: { semanaInicio: '2026-12-07', porFrente: [] } })
    ).toThrow('Revisão semanal')
  })
})
