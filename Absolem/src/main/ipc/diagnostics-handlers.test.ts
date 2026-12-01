import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { GeminiStatusInfo } from '../../shared/gemini'
import type { DiagnosticsExportDeps } from '../../shared/diagnostics'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler)
  },
  dialog: { showSaveDialog: vi.fn() }
}))

const diagnostics = await import('./diagnostics')

const status: GeminiStatusInfo = {
  configured: true,
  model: 'gemini-2.0-flash',
  lastError: null,
  disabledReason: null,
  usage: { today: 1, month: 2, cap: 3_000_000, percent: 0 }
}

function engine() {
  return {
    status: vi.fn(() => status),
    getPromptVersion: vi.fn(() => '1.2.3'),
    getLiveModel: vi.fn(() => 'gemini-3.8-live')
  }
}

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

function exportDeps(): DiagnosticsExportDeps & {
  showSaveDialog: ReturnType<typeof vi.fn>
  writeFile: ReturnType<typeof vi.fn>
} {
  return {
    showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: 'C:\\diag.json' }),
    writeFile: vi.fn().mockResolvedValue(undefined)
  }
}

beforeEach(() => {
  state.handlers.clear()
  diagnostics.resetDiagnosticErrorsForTests()
})

describe('IPC de diagnóstico: Gemini', () => {
  it('devolve metadados sem a chave', () => {
    diagnostics.registerDiagnosticsIpc(engine(), { getLiveModel: () => 'gemini-3.8-live' })

    const result = invoke(IPC.diagnosticsGemini) as {
      ok: true
      diagnostics: { model: string; liveModel: string; sdkPackage: string }
    }

    expect(result.ok).toBe(true)
    expect(result.diagnostics.model).toBe('gemini-2.0-flash')
    expect(result.diagnostics.liveModel).toBe('gemini-3.8-live')
    expect(result.diagnostics.sdkPackage).toBe('@google/genai')
  })

  it('recusa payload e converte exceção do motor em erro', () => {
    const source = engine()
    source.status.mockImplementation(() => {
      throw new Error('motor indisponível')
    })
    diagnostics.registerDiagnosticsIpc(source)

    expect(invoke(IPC.diagnosticsGemini, { extra: true })).toMatchObject({ ok: false })
    expect(invoke(IPC.diagnosticsGemini)).toEqual({
      ok: false,
      error: 'Falha ao montar o diagnóstico do Gemini: motor indisponível'
    })
  })
})

describe('IPC de diagnóstico: overlay', () => {
  it('devolve o fps medido ou null quando inválido/ausente', async () => {
    diagnostics.registerDiagnosticsIpc(engine(), { getOverlayFps: async () => 59.5 })
    expect(await invoke(IPC.diagnosticsOverlay)).toEqual({ ok: true, fps: 59.5 })

    diagnostics.registerDiagnosticsIpc(engine(), { getOverlayFps: async () => Number.NaN })
    expect(await invoke(IPC.diagnosticsOverlay)).toEqual({ ok: true, fps: null })

    diagnostics.registerDiagnosticsIpc(engine())
    expect(await invoke(IPC.diagnosticsOverlay)).toEqual({ ok: true, fps: null })
  })

  it('falha ao medir o overlay vira erro sanitizado', async () => {
    diagnostics.registerDiagnosticsIpc(engine(), {
      getOverlayFps: async () => {
        throw new Error('sem janela')
      }
    })

    expect(await invoke(IPC.diagnosticsOverlay)).toEqual({
      ok: false,
      error: 'Falha ao ler a métrica do overlay: sem janela'
    })
  })
})

describe('IPC de diagnóstico: exportação', () => {
  it('grava o relatório redigido com os dados injetados', async () => {
    const deps = exportDeps()
    diagnostics.recordDiagnosticError({ kind: 'auth', message: 'chave inválida', at: 1 } as never)
    diagnostics.registerDiagnosticsIpc(engine(), {
      getAppInfo: () => ({ name: 'Absolem', version: '9.9.9', platform: 'win32' }),
      getRuntimeVersions: () => ({ electron: '28', chromium: '120', node: '18' }),
      getLiveModel: () => 'gemini-3.8-live',
      getOverlayFps: async () => 60,
      getMicrophone: () => ({ state: 'on', consentGranted: true }),
      getMemory: () => ({ total: 3, approxBytes: 120 }),
      now: () => new Date('2026-01-02T03:04:05.000Z'),
      exportDeps: deps
    })

    const result = await invoke(IPC.diagnosticsExport)
    expect(result).toEqual({ ok: true, canceled: false, filePath: 'C:\\diag.json' })
    expect(deps.writeFile).toHaveBeenCalledTimes(1)

    const data = JSON.parse(deps.writeFile.mock.calls[0]?.[1] as string) as {
      generatedAt: string
      app: { version: string }
      models: { live: string }
      memory: { total: number }
      recentErrors: Array<{ kind: string }>
      gemini: { apiKey?: string }
    }
    expect(data.generatedAt).toBe('2026-01-02T03:04:05.000Z')
    expect(data.app.version).toBe('9.9.9')
    expect(data.models.live).toBe('gemini-3.8-live')
    expect(data.memory.total).toBe(3)
    expect(data.recentErrors[0]?.kind).toBe('auth')
    expect(data.gemini.apiKey).toBeUndefined()
  })

  it('cancelar o diálogo não é erro', async () => {
    const deps = exportDeps()
    deps.showSaveDialog.mockResolvedValue({ canceled: true })
    diagnostics.registerDiagnosticsIpc(engine(), { exportDeps: deps })

    expect(await invoke(IPC.diagnosticsExport)).toEqual({ ok: true, canceled: true })
    expect(deps.writeFile).not.toHaveBeenCalled()
  })

  it('falha do diálogo e do app viram erro legível', async () => {
    const deps = exportDeps()
    deps.showSaveDialog.mockRejectedValue(new Error('sem diálogo'))
    diagnostics.registerDiagnosticsIpc(engine(), { exportDeps: deps })
    expect(await invoke(IPC.diagnosticsExport)).toEqual({
      ok: false,
      error: 'Falha ao abrir o diálogo: sem diálogo'
    })

    diagnostics.registerDiagnosticsIpc(engine(), {
      getAppInfo: () => {
        throw new Error('sem informações')
      }
    })
    expect(await invoke(IPC.diagnosticsExport)).toEqual({
      ok: false,
      error: 'Falha ao exportar o diagnóstico: sem informações'
    })
  })
})

describe('erros recentes do diagnóstico', () => {
  it('ignora entradas inválidas e mantém só as cinco últimas', () => {
    diagnostics.recordDiagnosticError(null as never)
    diagnostics.recordDiagnosticError({ kind: 1, message: 'x' } as never)
    diagnostics.recordDiagnosticError({ kind: 'auth', message: 1 } as never)

    for (let index = 0; index < 7; index += 1) {
      diagnostics.recordDiagnosticError({ kind: 'unknown', message: `erro ${index}` })
    }

    const recent = diagnostics.getRecentDiagnosticErrors()
    expect(recent).toHaveLength(diagnostics.MAX_DIAGNOSTIC_ERRORS)
    expect(recent[0]?.message).toBe('erro 2')
    expect(recent.at(-1)?.message).toBe('erro 6')
    expect(recent[0]).not.toBe(diagnostics.getRecentDiagnosticErrors()[0])
  })
})
