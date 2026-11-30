import { describe, expect, it } from 'vitest'
import type { AppConfig, SystemProcess } from '../types'
import { resolveAppState, withoutAppProcesses } from './appState'

const app: AppConfig = {
  id: 'app-x',
  name: 'App X',
  description: '',
  icon: '',
  color: '#000000',
  gradient: '',
  command: 'C:\\Apps\\AppX.exe',
  cwd: 'C:\\Apps',
  category: 'dev',
  tags: []
}

const proc = (name: string, path = ''): SystemProcess => ({ id: 1, name, path })

describe('resolveAppState', () => {
  it('parada em andamento vence o retrato antigo de processos (card fecha na hora)', () => {
    expect(
      resolveAppState({
        app,
        hubState: { status: 'running', source: 'hub' },
        backgroundProcesses: [proc('AppX.exe')],
        stopping: true
      })
    ).toEqual({ status: 'stopped', stopping: true })
  })

  it('processo do Hub tem prioridade sobre o segundo plano', () => {
    expect(
      resolveAppState({
        app,
        hubState: { status: 'running', startedAt: '2026-01-01T00:00:00.000Z' },
        backgroundProcesses: [proc('AppX.exe')],
        stopping: false
      })
    ).toEqual({
      status: 'running',
      startedAt: '2026-01-01T00:00:00.000Z',
      source: 'hub'
    })
  })

  it('detecta o processo em segundo plano quando o Hub não o lançou', () => {
    expect(
      resolveAppState({
        app,
        hubState: undefined,
        backgroundProcesses: [proc('outro.exe'), proc('AppX.exe')],
        stopping: false
      })
    ).toEqual({ status: 'running', source: 'background' })
  })

  it('sem processo e sem estado do Hub → parado', () => {
    expect(
      resolveAppState({
        app,
        hubState: undefined,
        backgroundProcesses: [],
        stopping: false
      })
    ).toEqual({ status: 'stopped' })
  })

  it('mantém o último estado do Hub quando não está mais rodando', () => {
    expect(
      resolveAppState({
        app,
        hubState: { status: 'error' },
        backgroundProcesses: [],
        stopping: false
      })
    ).toEqual({ status: 'error' })
  })
})

describe('withoutAppProcesses', () => {
  it('remove só os processos do app encerrado', () => {
    expect(
      withoutAppProcesses(app, [
        proc('AppX.exe'),
        proc('outro.exe', 'C:\\Outro\\AppX.exe'),
        proc('Outro.exe')
      ])
    ).toEqual([proc('Outro.exe')])
  })

  it('devolve a mesma lista quando nada casa', () => {
    const processes = [proc('Outro.exe')]
    expect(withoutAppProcesses(app, processes)).toEqual(processes)
  })
})
