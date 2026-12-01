import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { CaptureStatus } from '../../shared/screen'
import type { CaptureRuntime } from '../capture/instance'
import { TEST_RENDERER_URL, trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>(),
  listSources: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  warn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => state.listeners.set(channel, handler)
  }
}))

vi.mock('../capture/sources', () => ({
  listSources: (...args: unknown[]) => state.listSources(...args)
}))

vi.mock('../logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: state.warn, error: vi.fn() }
}))

const { registerCaptureIpc } = await import('./capture')

const mode = { value: 'ask' as CaptureStatus['mode'] }

const runtimeStatus: CaptureStatus = {
  mode: 'ask',
  proactive: false,
  active: false,
  capturesLastHour: 0,
  capturesPerHourLimit: 20
}

interface FakeRuntime {
  status: ReturnType<typeof vi.fn>
  statusResult: ReturnType<typeof vi.fn>
  ask: ReturnType<typeof vi.fn>
  handleFrameResult: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  submitRegion: ReturnType<typeof vi.fn>
  isRegionContents: ReturnType<typeof vi.fn>
  selector: { select: ReturnType<typeof vi.fn> }
}

function makeRuntime(): FakeRuntime {
  return {
    status: vi.fn(() => ({ ...runtimeStatus, mode: mode.value })),
    statusResult: vi.fn(() => ({ ok: true, status: runtimeStatus })),
    ask: vi.fn(),
    handleFrameResult: vi.fn(() => ({ ok: true })),
    cancel: vi.fn(),
    submitRegion: vi.fn(() => true),
    isRegionContents: vi.fn(() => true),
    selector: { select: vi.fn(async () => null) }
  }
}

let runtime: FakeRuntime

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

function emit(channel: string, event: unknown, payload?: unknown): void {
  const listener = state.listeners.get(channel)
  if (!listener) throw new Error(`listener ausente: ${channel}`)
  listener(event, payload)
}

beforeEach(() => {
  state.handlers.clear()
  state.listeners.clear()
  state.listSources.mockReset()
  state.warn.mockReset()
  mode.value = 'ask'
  runtime = makeRuntime()
  registerCaptureIpc(runtime as unknown as CaptureRuntime)
})

describe('IPC de captura: fontes', () => {
  it('separa telas e janelas e ordena pelos displays numéricos', async () => {
    state.listSources.mockResolvedValue([
      { id: 'w1', name: 'Janela', kind: 'window', displayId: '9' },
      { id: 's10', name: 'Tela 10', kind: 'screen', displayId: '10' },
      { id: 's2', name: 'Tela 2', kind: 'screen', displayId: '2' }
    ])

    const result = (await invoke(IPC.captureSources)) as {
      ok: true
      screens: Array<{ id: string }>
      windows: Array<{ id: string }>
    }

    expect(result.ok).toBe(true)
    expect(result.screens.map((screen) => screen.id)).toEqual(['s2', 's10'])
    expect(result.windows.map((window) => window.id)).toEqual(['w1'])
  })

  it('usa ordem alfabética quando o display não é numérico', async () => {
    state.listSources.mockResolvedValue([
      { id: 'b', name: 'B', kind: 'screen', displayId: 'b' },
      { id: 'a', name: 'A', kind: 'screen', displayId: 'a' },
      { id: 'sem', name: 'Sem display', kind: 'screen' }
    ])

    const result = (await invoke(IPC.captureSources)) as {
      ok: true
      screens: Array<{ id: string }>
    }
    expect(result.screens.map((screen) => screen.id)).toEqual(['sem', 'a', 'b'])
  })

  it('falha ao listar fontes vira mensagem sanitizada', async () => {
    state.listSources.mockRejectedValue(new Error('driver em C:\\Users\\joao\\app'))

    const result = (await invoke(IPC.captureSources)) as { ok: false; error: string }

    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('joao')
    expect(state.warn).toHaveBeenCalledTimes(1)
  })
})

describe('IPC de captura: pedido', () => {
  it('aceita o pedido mínimo e não inclui campos opcionais vazios', () => {
    expect(
      invoke(IPC.captureAsk, { requestId: 'r1', kind: 'screen', question: 'o que é isto?' })
    ).toEqual({ ok: true })
    expect(runtime.ask).toHaveBeenCalledWith({
      requestId: 'r1',
      kind: 'screen',
      question: 'o que é isto?'
    })
  })

  it('normaliza display, região e proactive', () => {
    invoke(IPC.captureAsk, {
      requestId: '  r2  ',
      kind: 'region',
      question: '  leia  ',
      displayId: '  d1  ',
      region: { displayId: 'd1', rect: { x: 10, y: 10, width: 100, height: 100 } },
      proactive: true
    })

    expect(runtime.ask).toHaveBeenCalledWith({
      requestId: 'r2',
      kind: 'region',
      question: 'leia',
      displayId: 'd1',
      region: { displayId: 'd1', rect: { x: 10, y: 10, width: 100, height: 100 } },
      proactive: true
    })
  })

  it('recusa cada campo inválido sem chamar o runtime', () => {
    const invalid: unknown[] = [
      null,
      'pedido',
      [],
      { kind: 'screen', question: 'x' },
      { requestId: 'a'.repeat(129), kind: 'screen', question: 'x' },
      { requestId: 7, kind: 'screen', question: 'x' },
      { requestId: 'r', kind: 'screen', question: '   ' },
      { requestId: 'r', kind: 'screen', question: 'a'.repeat(4_001) },
      { requestId: 'r', kind: 'webcam', question: 'x' },
      { requestId: 'r', kind: 'screen', question: 'x', displayId: 42 },
      { requestId: 'r', kind: 'screen', question: 'x', displayId: 'a'.repeat(65) },
      {
        requestId: 'r',
        kind: 'region',
        question: 'x',
        region: { displayId: 'd', rect: { x: 0, y: 0, width: 5, height: 5 } }
      },
      { requestId: 'r', kind: 'screen', question: 'x', proactive: 'sim' }
    ]

    for (const payload of invalid) {
      expect(invoke(IPC.captureAsk, payload)).toMatchObject({ ok: false })
    }
    expect(runtime.ask).not.toHaveBeenCalled()
  })

  it('modo off recusa o pedido sem tocar no runtime', () => {
    mode.value = 'off'

    const result = invoke(IPC.captureAsk, {
      requestId: 'r',
      kind: 'screen',
      question: 'x'
    }) as { ok: false; error: string }

    expect(result.ok).toBe(false)
    expect(result.error).toContain('Captura de tela desligada')
    expect(runtime.ask).not.toHaveBeenCalled()
  })
})

describe('IPC de captura: região e status', () => {
  it('modo off recusa a seleção de região', async () => {
    mode.value = 'off'
    const result = (await invoke(IPC.captureRegion)) as { ok: false; error: string }
    expect(result.ok).toBe(false)
    expect(runtime.selector.select).not.toHaveBeenCalled()
  })

  it('seleção cancelada e concluída', async () => {
    await expect(invoke(IPC.captureRegion)).resolves.toEqual({
      ok: true,
      canceled: true,
      selection: null
    })

    const selection = { displayId: 'd1', rect: { x: 0, y: 0, width: 50, height: 50 } }
    runtime.selector.select.mockResolvedValue(selection)
    await expect(invoke(IPC.captureRegion)).resolves.toEqual({
      ok: true,
      canceled: false,
      selection
    })
  })

  it('falha da seleção vira erro sanitizado', async () => {
    runtime.selector.select.mockRejectedValue(new Error('janela em C:\\Users\\joao'))
    const result = (await invoke(IPC.captureRegion)) as { ok: false; error: string }
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('joao')
  })

  it('capture:status delega ao runtime', () => {
    expect(invoke(IPC.captureStatus)).toEqual({ ok: true, status: runtimeStatus })
  })
})

describe('IPC de captura: resultado e cancelamento', () => {
  it('capture:result traduz sucesso e falha do runtime', () => {
    expect(invoke(IPC.captureResult, { requestId: 'r', ok: true })).toEqual({ ok: true })

    runtime.handleFrameResult.mockReturnValue({ ok: false, error: 'frame atrasado' })
    expect(invoke(IPC.captureResult, { requestId: 'r', ok: false })).toEqual({
      ok: false,
      error: 'frame atrasado'
    })

    runtime.handleFrameResult.mockReturnValue({ ok: false })
    expect(invoke(IPC.captureResult, undefined)).toEqual({
      ok: false,
      error: 'captura falhou'
    })
  })

  it('capture:cancel aceita vazio e payload válido', () => {
    expect(invoke(IPC.captureCancel)).toEqual({ ok: true })
    expect(runtime.cancel).toHaveBeenCalledWith({})

    expect(invoke(IPC.captureCancel, { requestId: 'r1', kind: 'region' })).toEqual({ ok: true })
    expect(runtime.cancel).toHaveBeenLastCalledWith({ requestId: 'r1', kind: 'region' })
  })

  it('capture:cancel recusa payload e campos inválidos', () => {
    for (const payload of [
      'x',
      [],
      { requestId: '' },
      { requestId: 'a'.repeat(129) },
      { requestId: 7 },
      { kind: 'webcam' }
    ]) {
      expect(invoke(IPC.captureCancel, payload)).toMatchObject({ ok: false })
    }
    expect(runtime.cancel).not.toHaveBeenCalled()
  })

  it('resultado de região exige remetente da janela de seleção', () => {
    const payload = { displayId: 'd1', rect: { x: 0, y: 0, width: 40, height: 40 } }
    const fromRegionWindow = { senderFrame: { url: TEST_RENDERER_URL }, sender: { id: 7 } }

    // Sem `sender` o handler ignora mesmo com frame confiável.
    emit(IPC.captureRegionResult, trustedEvent(), payload)
    expect(runtime.submitRegion).not.toHaveBeenCalled()
    expect(state.warn).toHaveBeenCalledTimes(1)

    runtime.isRegionContents.mockReturnValue(false)
    emit(IPC.captureRegionResult, fromRegionWindow, payload)
    expect(runtime.submitRegion).not.toHaveBeenCalled()
    expect(state.warn).toHaveBeenCalledTimes(2)

    runtime.isRegionContents.mockReturnValue(true)
    runtime.submitRegion.mockReturnValue(false)
    emit(IPC.captureRegionResult, fromRegionWindow, payload)
    expect(runtime.submitRegion).toHaveBeenLastCalledWith(7, payload)
    expect(state.warn).toHaveBeenCalledTimes(3)

    runtime.submitRegion.mockReturnValue(true)
    emit(IPC.captureRegionResult, fromRegionWindow, payload)
    expect(runtime.submitRegion).toHaveBeenLastCalledWith(7, payload)
    expect(state.warn).toHaveBeenCalledTimes(3)
  })
})
