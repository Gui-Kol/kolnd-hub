import { describe, expect, it } from 'vitest'
import type { AppState } from '../types'
import { computeDashboardStatus } from './dashboardStatus'

const running: AppState = { status: 'running' }
const stopped: AppState = { status: 'stopped' }
const error: AppState = { status: 'error' }

describe('computeDashboardStatus', () => {
  it('erro tem prioridade sobre ativos e parados', () => {
    expect(computeDashboardStatus({ a: running, b: error, c: stopped, d: stopped })).toEqual({
      tone: 'danger',
      label: 'Falha em 1 ferramenta',
      detail: '1 em execução · 3 offline'
    })
  })

  it('sem erro, conta as ferramentas em execução', () => {
    expect(computeDashboardStatus({ a: running, b: running, c: stopped })).toEqual({
      tone: 'success',
      label: '2 em execução',
      detail: '1 offline'
    })
  })

  it('tudo parado vira tom neutro, sem afirmar que está tudo bem', () => {
    expect(computeDashboardStatus({ a: stopped, b: stopped })).toEqual({
      tone: 'neutral',
      label: 'Nenhuma ferramenta em execução',
      detail: '2 offline'
    })
  })

  it('sem programas configurados não inventa contagem offline', () => {
    expect(computeDashboardStatus({})).toEqual({
      tone: 'neutral',
      label: 'Nenhuma ferramenta em execução',
      detail: 'Nenhum programa configurado'
    })
  })

  it('usa plural no rótulo quando há mais de um erro', () => {
    expect(computeDashboardStatus({ a: error, b: error }).label).toBe('Falha em 2 ferramentas')
  })
})
