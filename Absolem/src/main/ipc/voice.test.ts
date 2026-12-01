import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import type { VoiceStatus } from '../../shared/voice'
import type { VoiceController } from '../voice/controller'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Handler>()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
    on: (channel: string, handler: Handler) => state.listeners.set(channel, handler)
  }
}))

const { registerVoiceIpc } = await import('./voice')

const status: VoiceStatus = {
  state: 'off',
  reason: null,
  consentGranted: false,
  sessionActive: false,
  inputDeviceId: null,
  outputDeviceId: null,
  outputVolume: 1,
  bargeIn: true
}

interface FakeController {
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  toggle: ReturnType<typeof vi.fn>
  status: ReturnType<typeof vi.fn>
  interrupt: ReturnType<typeof vi.fn>
  setConsent: ReturnType<typeof vi.fn>
  setDevice: ReturnType<typeof vi.fn>
  handleAudioChunk: ReturnType<typeof vi.fn>
  handleBargeIn: ReturnType<typeof vi.fn>
  handleSilence: ReturnType<typeof vi.fn>
}

function makeController(): FakeController {
  return {
    start: vi.fn(() => status),
    stop: vi.fn(() => status),
    toggle: vi.fn(() => status),
    status: vi.fn(() => status),
    interrupt: vi.fn(() => status),
    setConsent: vi.fn(() => ({ ok: true, status })),
    setDevice: vi.fn(() => ({ ok: true, status })),
    handleAudioChunk: vi.fn(),
    handleBargeIn: vi.fn(),
    handleSilence: vi.fn()
  }
}

let controller: FakeController

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

function emit(channel: string, payload?: unknown): void {
  const listener = state.listeners.get(channel)
  if (!listener) throw new Error(`listener ausente: ${channel}`)
  listener(trustedEvent(), payload)
}

beforeEach(() => {
  state.handlers.clear()
  state.listeners.clear()
  controller = makeController()
  registerVoiceIpc(controller as unknown as VoiceController)
})

describe('IPC de voz: ações sem payload', () => {
  it.each([
    [IPC.voiceStart, 'start'],
    [IPC.voiceStop, 'stop'],
    [IPC.voiceToggle, 'toggle'],
    [IPC.voiceStatus, 'status'],
    [IPC.voiceInterrupt, 'interrupt']
  ] as const)('%s responde com o status do controlador', (channel, action) => {
    expect(invoke(channel)).toEqual({ ok: true, status })
    expect(controller[action]).toHaveBeenCalledTimes(1)
  })

  it('ação sem payload recusa dados extras', () => {
    const result = invoke(IPC.voiceStart, { extra: true })
    expect(result).toMatchObject({ ok: false })
    expect((result as { error: string }).error).toContain(String(IPC.voiceStart))
    expect(controller.start).not.toHaveBeenCalled()
  })

  it('exceção do controlador vira erro sem lançar', () => {
    controller.toggle.mockImplementation(() => {
      throw new Error('motor travado')
    })

    expect(invoke(IPC.voiceToggle)).toEqual({
      ok: false,
      error: 'Falha em voice:toggle: motor travado'
    })
  })
})

describe('IPC de voz: consentimento', () => {
  it('payload inválido é recusado antes do controlador', () => {
    for (const payload of [undefined, null, 'sim', [], {}, { granted: 'sim' }]) {
      expect(invoke(IPC.voiceSetConsent, payload)).toMatchObject({ ok: false })
    }
    expect(controller.setConsent).not.toHaveBeenCalled()
  })

  it('consentimento válido devolve o status', () => {
    expect(invoke(IPC.voiceSetConsent, { granted: true })).toEqual({ ok: true, status })
    expect(controller.setConsent).toHaveBeenCalledWith(true)
  })

  it('falha e exceção do controlador viram erro legível', () => {
    controller.setConsent.mockReturnValue({ ok: false, error: 'sem microfone', status })
    expect(invoke(IPC.voiceSetConsent, { granted: false })).toEqual({
      ok: false,
      error: 'sem microfone'
    })

    controller.setConsent.mockReturnValue({ ok: false, status })
    expect(invoke(IPC.voiceSetConsent, { granted: false })).toEqual({
      ok: false,
      error: 'Falha ao salvar o consentimento.'
    })

    controller.setConsent.mockImplementation(() => {
      throw new Error('disco cheio')
    })
    expect(invoke(IPC.voiceSetConsent, { granted: true })).toEqual({
      ok: false,
      error: 'Falha em voice:set-consent: disco cheio'
    })
  })
})

describe('IPC de voz: dispositivos', () => {
  it('payload inválido é recusado', () => {
    for (const payload of [undefined, null, 'padrão', []]) {
      expect(invoke(IPC.voiceSetDevice, payload)).toMatchObject({ ok: false })
    }
    expect(controller.setDevice).not.toHaveBeenCalled()
  })

  it('objeto vazio preserva todos os dispositivos', () => {
    expect(invoke(IPC.voiceSetDevice, {})).toEqual({ ok: true, status })
    expect(controller.setDevice).toHaveBeenCalledWith({})
  })

  it('campo desconhecido é recusado com o nome do campo', () => {
    const result = invoke(IPC.voiceSetDevice, { inputDeviceId: 'mic', volume: 2 }) as {
      ok: false
      error: string
    }
    expect(result.ok).toBe(false)
    expect(result.error).toContain('volume')
    expect(controller.setDevice).not.toHaveBeenCalled()
  })

  it('tipo inválido de entrada ou saída é recusado', () => {
    expect(invoke(IPC.voiceSetDevice, { inputDeviceId: 7 })).toMatchObject({ ok: false })
    expect(invoke(IPC.voiceSetDevice, { outputDeviceId: true })).toMatchObject({ ok: false })
    expect(controller.setDevice).not.toHaveBeenCalled()
  })

  it('normaliza entrada/saída nulas e texto', () => {
    expect(invoke(IPC.voiceSetDevice, { inputDeviceId: 'mic-1', outputDeviceId: null })).toEqual({
      ok: true,
      status
    })
    expect(controller.setDevice).toHaveBeenCalledWith({
      inputDeviceId: 'mic-1',
      outputDeviceId: null
    })
  })

  it('falha e exceção do controlador viram erro legível', () => {
    controller.setDevice.mockReturnValue({ ok: false, status })
    expect(invoke(IPC.voiceSetDevice, { inputDeviceId: 'x' })).toEqual({
      ok: false,
      error: 'Falha ao trocar o dispositivo.'
    })

    controller.setDevice.mockImplementation(() => {
      throw new Error('driver ausente')
    })
    expect(invoke(IPC.voiceSetDevice, { inputDeviceId: 'x' })).toEqual({
      ok: false,
      error: 'Falha em voice:set-device: driver ausente'
    })
  })
})

describe('IPC de voz: canais sem resposta', () => {
  it('converte Uint8Array, ArrayBuffer e outras views em bytes', () => {
    const bytes = new Uint8Array([1, 2, 3])
    emit(IPC.voiceAudioChunk, bytes)
    expect(controller.handleAudioChunk).toHaveBeenLastCalledWith(bytes)

    const buffer = new Uint8Array([4, 5]).buffer
    emit(IPC.voiceAudioChunk, buffer)
    expect(controller.handleAudioChunk).toHaveBeenLastCalledWith(new Uint8Array(buffer))

    const view = new Uint16Array([256, 512])
    emit(IPC.voiceAudioChunk, view)
    const converted = controller.handleAudioChunk.mock.calls.at(-1)?.[0] as Uint8Array
    expect(converted).toBeInstanceOf(Uint8Array)
    expect(converted.byteLength).toBe(view.byteLength)
  })

  it('payload que não é binário vira null no controlador', () => {
    emit(IPC.voiceAudioChunk, 'texto')
    expect(controller.handleAudioChunk).toHaveBeenLastCalledWith(null)
  })

  it('barge-in e silêncio só disparam sem payload', () => {
    emit(IPC.voiceBargeIn, { dados: true })
    emit(IPC.voiceSilence, 'x')
    expect(controller.handleBargeIn).not.toHaveBeenCalled()
    expect(controller.handleSilence).not.toHaveBeenCalled()

    emit(IPC.voiceBargeIn)
    emit(IPC.voiceSilence, null)
    expect(controller.handleBargeIn).toHaveBeenCalledTimes(1)
    expect(controller.handleSilence).toHaveBeenCalledTimes(1)
  })
})
