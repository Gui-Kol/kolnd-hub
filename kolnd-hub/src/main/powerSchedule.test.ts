// Suíte do desligamento programado: valida os minutos ANTES de tocar no
// Windows, confere os argumentos do shutdown.exe, a persistência da deadline
// e a tradução dos códigos de saída (1116 = nada agendado, 1190 = já existe).
// Nada aqui executa o shutdown de verdade: child_process e store são mocks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_SHUTDOWN_MINUTES, MIN_SHUTDOWN_MINUTES } from '../shared/power'

const { execFileAsyncMock, getPowerShutdownAt, setPowerShutdownAt, isAnyUninstallInProgress } =
  vi.hoisted(() => ({
    execFileAsyncMock: vi.fn(),
    getPowerShutdownAt: vi.fn(),
    setPowerShutdownAt: vi.fn(),
    isAnyUninstallInProgress: vi.fn(() => false)
  }))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }
}))

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  // `promisify(execFile)` usa o implementation `util.promisify.custom`; sem o
  // símbolo custom, promisify exigiria callback e os testes travariam.
  const execFile = Object.assign(vi.fn(), {
    [Symbol.for('nodejs.util.promisify.custom')]: execFileAsyncMock
  })
  return { ...actual, execFile }
})

vi.mock('./store', () => ({
  getPowerShutdownAt,
  setPowerShutdownAt
}))

vi.mock('./uninstaller', () => ({
  isAnyUninstallInProgress
}))

import { ipcMain } from 'electron'
import {
  cancelShutdown,
  getPowerScheduleStatus,
  registerPowerScheduleIpc,
  scheduleShutdown,
  shutdownNow
} from './powerSchedule'

const NOW = 1_800_000_000_000
const COMMENT = 'Desligamento programado pelo Kolnd Hub'

function mockSuccess(): void {
  execFileAsyncMock.mockResolvedValue({ stdout: '', stderr: '' })
}

function mockRc(rc: number): void {
  execFileAsyncMock.mockRejectedValue(Object.assign(new Error(`exit ${rc}`), { code: rc }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  getPowerShutdownAt.mockReturnValue(null)
  setPowerShutdownAt.mockReturnValue({ success: true })
  isAnyUninstallInProgress.mockReturnValue(false)
  mockSuccess()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('scheduleShutdown: validação de minutos', () => {
  it('recusa 0, 1441, fração, string, NaN e negativos sem chamar shutdown.exe', async () => {
    const invalid = [0, MAX_SHUTDOWN_MINUTES + 1, 1.5, '3', Number.NaN, -5, undefined, null]
    for (const value of invalid) {
      const result = await scheduleShutdown(value)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('Escolha um tempo entre 1 minuto e 24 horas.')
      expect(result.status.active).toBe(false)
    }
    expect(execFileAsyncMock).not.toHaveBeenCalled()
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })
})

describe('scheduleShutdown: sucesso', () => {
  it('chama /s /t em segundos, persiste a deadline e devolve status ativo', async () => {
    const result = await scheduleShutdown(90)

    expect(execFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(execFileAsyncMock).toHaveBeenCalledWith(
      'shutdown.exe',
      ['/s', '/t', '5400', '/c', COMMENT],
      expect.objectContaining({ windowsHide: true })
    )
    expect(setPowerShutdownAt).toHaveBeenCalledWith(NOW + 90 * 60 * 1000)
    expect(result).toEqual({
      ok: true,
      status: {
        active: true,
        shutdownAt: NOW + 90 * 60 * 1000,
        secondsRemaining: 5400
      }
    })
  })

  it('aceita a faixa completa (1 e 1440 minutos)', async () => {
    expect((await scheduleShutdown(MIN_SHUTDOWN_MINUTES)).ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenLastCalledWith(
      'shutdown.exe',
      ['/s', '/t', '60', '/c', COMMENT],
      expect.anything()
    )

    expect((await scheduleShutdown(MAX_SHUTDOWN_MINUTES)).ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenLastCalledWith(
      'shutdown.exe',
      ['/s', '/t', '86400', '/c', COMMENT],
      expect.anything()
    )
  })

  it('com deadline existente roda /a antes do novo /s', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)

    const result = await scheduleShutdown(10)

    expect(result.ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(execFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      'shutdown.exe',
      ['/a'],
      expect.objectContaining({ windowsHide: true })
    )
    expect(execFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      'shutdown.exe',
      ['/s', '/t', '600', '/c', COMMENT],
      expect.anything()
    )
  })

  it('falha do /a anterior é best-effort e o novo /s ainda roda', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)
    execFileAsyncMock.mockRejectedValueOnce(Object.assign(new Error('exit 5'), { code: 5 }))
    execFileAsyncMock.mockResolvedValueOnce({ stdout: '', stderr: '' })

    const result = await scheduleShutdown(5)

    expect(result.ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('rc 1190 explica que já existe um desligamento agendado e não persiste', async () => {
    mockRc(1190)

    const result = await scheduleShutdown(30)

    expect(result.ok).toBe(false)
    expect(result.error).toBe(
      'Já existe um desligamento agendado no Windows. Cancele-o e tente novamente.'
    )
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })

  it('outro rc vira mensagem genérica e não persiste', async () => {
    mockRc(5)

    const result = await scheduleShutdown(30)

    expect(result.ok).toBe(false)
    expect(result.error).toBe('Não foi possível agendar o desligamento. Tente novamente.')
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })
})

describe('cancelShutdown', () => {
  it('rc 0 cancela e limpa a chave', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)

    const result = await cancelShutdown()

    expect(execFileAsyncMock).toHaveBeenCalledWith(
      'shutdown.exe',
      ['/a'],
      expect.objectContaining({ windowsHide: true })
    )
    expect(setPowerShutdownAt).toHaveBeenCalledWith(null)
    expect(result).toEqual({
      ok: true,
      status: { active: false, shutdownAt: null, secondsRemaining: null }
    })
  })

  it('rc 1116 (nada agendado) conta como já inativo e limpa a chave', async () => {
    mockRc(1116)

    const result = await cancelShutdown()

    expect(result.ok).toBe(true)
    expect(result.status.active).toBe(false)
    expect(setPowerShutdownAt).toHaveBeenCalledWith(null)
  })

  it('outro rc mantém a chave e devolve erro pt-BR', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)
    mockRc(5)

    const result = await cancelShutdown()

    expect(result.ok).toBe(false)
    expect(result.error).toBe('Não foi possível cancelar o desligamento. Tente novamente.')
    expect(result.status.active).toBe(true)
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })
})

describe('shutdownNow', () => {
  it('desliga sem argumentos, sem /f e sem shell, limpando o estado', async () => {
    const result = await shutdownNow()

    expect(execFileAsyncMock).toHaveBeenCalledTimes(1)
    const [exe, args, options] = execFileAsyncMock.mock.calls[0] as [
      string,
      string[],
      Record<string, unknown>
    ]
    expect(exe).toBe('shutdown.exe')
    expect(args).toEqual(['/s', '/t', '0', '/c', COMMENT])
    expect(args).not.toContain('/f')
    expect(options).toEqual(expect.objectContaining({ windowsHide: true }))
    expect(options.shell).toBeUndefined()
    expect(setPowerShutdownAt).toHaveBeenCalledWith(null)
    expect(result).toEqual({
      ok: true,
      status: { active: false, shutdownAt: null, secondsRemaining: null }
    })
  })

  it('descarta um agendamento anterior com /a antes do /s', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)

    const result = await shutdownNow()

    expect(result.ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(execFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      'shutdown.exe',
      ['/a'],
      expect.objectContaining({ windowsHide: true })
    )
    expect(execFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      'shutdown.exe',
      ['/s', '/t', '0', '/c', COMMENT],
      expect.anything()
    )
  })

  it('falha do /a anterior é best-effort e o /s ainda roda', async () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_000)
    execFileAsyncMock.mockRejectedValueOnce(Object.assign(new Error('exit 5'), { code: 5 }))
    execFileAsyncMock.mockResolvedValueOnce({ stdout: '', stderr: '' })

    expect((await shutdownNow()).ok).toBe(true)
    expect(execFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('rc != 0 devolve erro amigável e não limpa a chave', async () => {
    mockRc(5)

    const result = await shutdownNow()

    expect(result.ok).toBe(false)
    expect(result.error).toBe('Não foi possível desligar o PC. Tente novamente.')
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })

  it('rc 1190 explica que já existe um desligamento agendado', async () => {
    mockRc(1190)

    const result = await shutdownNow()

    expect(result.ok).toBe(false)
    expect(result.error).toBe(
      'Já existe um desligamento agendado no Windows. Cancele-o e tente novamente.'
    )
  })

  it('recusa durante uma desinstalação em andamento sem tocar no Windows', async () => {
    isAnyUninstallInProgress.mockReturnValue(true)

    const result = await shutdownNow()

    expect(result.ok).toBe(false)
    expect(result.error).toBe('Uma desinstalação está em andamento — aguarde o término.')
    expect(execFileAsyncMock).not.toHaveBeenCalled()
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })
})

describe('getPowerScheduleStatus', () => {
  it('sem deadline devolve inativo', () => {
    expect(getPowerScheduleStatus(NOW)).toEqual({
      active: false,
      shutdownAt: null,
      secondsRemaining: null
    })
    expect(setPowerShutdownAt).not.toHaveBeenCalled()
  })

  it('deadline no futuro devolve os segundos arredondados para cima', () => {
    getPowerShutdownAt.mockReturnValue(NOW + 60_500)

    expect(getPowerScheduleStatus(NOW)).toEqual({
      active: true,
      shutdownAt: NOW + 60_500,
      secondsRemaining: 61
    })
  })

  it('deadline expirada limpa a chave e volta a inativo', () => {
    getPowerShutdownAt.mockReturnValue(NOW - 1_000)

    expect(getPowerScheduleStatus(NOW)).toEqual({
      active: false,
      shutdownAt: null,
      secondsRemaining: null
    })
    expect(setPowerShutdownAt).toHaveBeenCalledWith(null)
  })
})

describe('registerPowerScheduleIpc', () => {
  it('registra os quatro canais do card', () => {
    registerPowerScheduleIpc()

    const channels = vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel)
    expect(channels).toEqual([
      'power:get-schedule',
      'power:schedule-shutdown',
      'power:cancel-shutdown',
      'power:shutdown-now'
    ])
  })

  it('power:shutdown-now não recebe argumentos do renderer', async () => {
    registerPowerScheduleIpc()

    const handler = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === 'power:shutdown-now')?.[1] as (
      ...args: unknown[]
    ) => Promise<unknown>

    await expect(handler({})).resolves.toEqual({
      ok: true,
      status: { active: false, shutdownAt: null, secondsRemaining: null }
    })
  })
})
