import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GameImportProgress,
  GameImportReport,
  GameSourceImportReport
} from '../shared/gameImport'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  scanSteamGames: vi.fn(),
  scanEpicGames: vi.fn(),
  scanMinecraftLauncher: vi.fn(),
  logInfo: vi.fn(),
  logError: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('./steamScanner', () => ({ scanSteamGames: mocks.scanSteamGames }))
vi.mock('./epicScanner', () => ({ scanEpicGames: mocks.scanEpicGames }))
vi.mock('./minecraftScanner', () => ({
  scanMinecraftLauncher: mocks.scanMinecraftLauncher
}))
vi.mock('./logger', () => ({
  logger: { info: mocks.logInfo, warn: vi.fn(), error: mocks.logError, debug: vi.fn() }
}))

import { importGamesFromAllSources, registerGameImportIpc } from './gameImport'
import type { GameImportSource } from './gameImport'

/** Relatório mínimo de uma fonte para os testes do orquestrador. */
function sourceReport(
  source: GameSourceImportReport['source'],
  overrides: Partial<GameSourceImportReport> = {}
): GameSourceImportReport {
  return {
    source,
    label: source === 'steam' ? 'Steam' : source === 'epic' ? 'Epic Games' : 'Minecraft Launcher',
    detected: true,
    imported: 0,
    alreadyInLibrary: 0,
    ignored: 0,
    noExe: 0,
    errors: [],
    ...overrides
  }
}

function source(id: GameImportSource['id'], scan: GameImportSource['scan']): GameImportSource {
  return {
    id,
    label: id === 'steam' ? 'Steam' : id === 'epic' ? 'Epic Games' : 'Minecraft Launcher',
    scan
  }
}

/** Evento IPC mínimo: `sender` recebe os progressos enviados ao renderer. */
function fakeEvent(): {
  event: {
    sender: { isDestroyed: () => boolean; send: (channel: string, payload: unknown) => void }
  }
  sent: Array<{ channel: string; payload: unknown }>
} {
  const sent: Array<{ channel: string; payload: unknown }> = []
  return {
    event: {
      sender: {
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload })
      }
    },
    sent
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.handlers.clear()
  mocks.scanSteamGames.mockResolvedValue(sourceReport('steam'))
  mocks.scanEpicGames.mockResolvedValue(sourceReport('epic'))
  mocks.scanMinecraftLauncher.mockResolvedValue(sourceReport('minecraft'))
})

describe('importGamesFromAllSources', () => {
  it('roda as fontes em sequência, agrega os relatórios e soma os importados', async () => {
    const order: string[] = []
    const report = await importGamesFromAllSources([
      source('steam', async () => {
        order.push('steam')
        return sourceReport('steam', { imported: 2 })
      }),
      source('epic', async () => {
        order.push('epic')
        return sourceReport('epic', { imported: 1 })
      }),
      source('minecraft', async () => {
        order.push('minecraft')
        return sourceReport('minecraft', { detected: false, message: 'Não encontrado.' })
      })
    ])

    expect(order).toEqual(['steam', 'epic', 'minecraft'])
    expect(report.ok).toBe(true)
    expect(report.imported).toBe(3)
    expect(report.sources.map((entry) => entry.source)).toEqual(['steam', 'epic', 'minecraft'])
    expect(report.sources[2]).toMatchObject({ detected: false, message: 'Não encontrado.' })
  })

  it('fonte não detectada não vira erro e as demais continuam', async () => {
    const report = await importGamesFromAllSources([
      source('steam', async () =>
        sourceReport('steam', { detected: false, message: 'Steam não detectada.' })
      ),
      source('epic', async () => sourceReport('epic', { imported: 4 }))
    ])

    expect(report.ok).toBe(true)
    expect(report.imported).toBe(4)
    expect(report.sources[0]).toMatchObject({
      detected: false,
      errors: [],
      message: 'Steam não detectada.'
    })
  })

  it('falha isolada de uma fonte não aborta as seguintes', async () => {
    const report = await importGamesFromAllSources([
      source('epic', async () => {
        throw new Error('manifesto corrompido')
      }),
      source('steam', async () => sourceReport('steam', { imported: 1 }))
    ])

    expect(report.ok).toBe(true)
    expect(report.imported).toBe(1)
    expect(report.sources[0]).toMatchObject({
      source: 'epic',
      label: 'Epic Games',
      detected: true,
      imported: 0,
      errors: ['manifesto corrompido'],
      message: 'Não foi possível buscar os jogos de Epic Games.'
    })
    expect(mocks.logError).toHaveBeenCalled()
    expect(report.sources[1].imported).toBe(1)
  })

  it('falha sem Error usa mensagem padrão amigável', async () => {
    const report = await importGamesFromAllSources([
      source('minecraft', async () => {
        throw 'falha estranha'
      })
    ])

    expect(report.sources[0].errors).toEqual(['Ocorreu um erro inesperado ao procurar os jogos.'])
  })

  it('lista vazia devolve relatório ok com zero importados', async () => {
    await expect(importGamesFromAllSources([])).resolves.toEqual({
      ok: true,
      sources: [],
      imported: 0
    })
  })

  it('emite progresso 1-based por fonte antes de cada varredura', async () => {
    const progress: GameImportProgress[] = []
    const report = await importGamesFromAllSources(
      [
        source('steam', async () => sourceReport('steam', { imported: 1 })),
        source('epic', async () => sourceReport('epic'))
      ],
      { onProgress: (item) => progress.push(item) }
    )

    expect(report.ok).toBe(true)
    expect(progress).toEqual([
      { source: 'steam', label: 'Steam', index: 1, total: 2 },
      { source: 'epic', label: 'Epic Games', index: 2, total: 2 }
    ])
  })

  it('cancelamento para antes da próxima fonte e preserva o que já foi importado', async () => {
    let cancel = false
    const scanned: string[] = []
    const progress: GameImportProgress[] = []

    const report = await importGamesFromAllSources(
      [
        source('steam', async () => {
          scanned.push('steam')
          // Simula o pedido chegando enquanto a primeira fonte ainda roda.
          cancel = true
          return sourceReport('steam', { imported: 2 })
        }),
        source('epic', async () => {
          scanned.push('epic')
          return sourceReport('epic', { imported: 1 })
        })
      ],
      { isCancelled: () => cancel, onProgress: (item) => progress.push(item) }
    )

    expect(scanned).toEqual(['steam'])
    expect(report).toMatchObject({
      ok: false,
      cancelled: true,
      imported: 2,
      error: 'Cancelado pelo usuário'
    })
    expect(report.sources.map((entry) => entry.source)).toEqual(['steam'])
    expect(progress).toEqual([{ source: 'steam', label: 'Steam', index: 1, total: 2 }])
  })
})

describe('registerGameImportIpc', () => {
  it('registra games:import-all e devolve o relatório agregado', async () => {
    const { event, sent } = fakeEvent()
    registerGameImportIpc()
    const handler = mocks.handlers.get('games:import-all')
    expect(handler).toBeDefined()
    await expect(handler?.(event)).resolves.toMatchObject({ ok: true, imported: 0 })
    expect(mocks.scanSteamGames).toHaveBeenCalled()
    expect(mocks.scanEpicGames).toHaveBeenCalled()
    expect(mocks.scanMinecraftLauncher).toHaveBeenCalled()
    // Uma mensagem de progresso por fonte, no canal documentado.
    expect(sent).toHaveLength(3)
    expect(sent.every((item) => item.channel === 'games:import-progress')).toBe(true)
  })

  it('registra games:import-cancel e para a busca em andamento', async () => {
    const { event, sent } = fakeEvent()
    const deferred: { finish?: () => void } = {}
    registerGameImportIpc({
      sources: [
        source(
          'steam',
          () =>
            new Promise<GameSourceImportReport>((resolve) => {
              deferred.finish = () => resolve(sourceReport('steam', { imported: 1 }))
            })
        ),
        source('epic', async () => sourceReport('epic', { imported: 1 }))
      ]
    })

    const handler = mocks.handlers.get('games:import-all')
    const cancel = mocks.handlers.get('games:import-cancel')
    expect(cancel).toBeDefined()
    // Sem busca ativa, cancelar não afirma ter cancelado nada.
    expect(cancel?.({})).toEqual({ ok: true, cancelled: false })

    const promise = handler?.(event) as Promise<GameImportReport>
    // O progresso da primeira fonte é emitido antes de o scan travar na promise.
    expect(sent).toEqual([
      {
        channel: 'games:import-progress',
        payload: { source: 'steam', label: 'Steam', index: 1, total: 2 }
      }
    ])

    expect(cancel?.({})).toEqual({ ok: true, cancelled: true })
    deferred.finish?.()
    await expect(promise).resolves.toMatchObject({
      ok: false,
      cancelled: true,
      imported: 1,
      error: 'Cancelado pelo usuário'
    })
  })

  it('recusa argumentos extras no cancelamento', () => {
    registerGameImportIpc()
    const cancel = mocks.handlers.get('games:import-cancel')
    expect(cancel?.({}, 'extra')).toEqual({ ok: false, cancelled: false })
  })
})
