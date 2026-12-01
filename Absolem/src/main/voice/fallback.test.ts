import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VoiceConfig } from '../../shared/config'
import type { VoiceStateChange } from '../../shared/voice'
import { createChatHistory, CHAT_STORE_KEY } from '../gemini/history'
import { LiveSession } from '../gemini/live'
import { FakeLiveTransport } from '../gemini/testing/fakeLiveTransport'
import {
  VOICE_TEXT_FALLBACK_MESSAGE,
  VoiceController,
  type VoiceSessionHandlers,
  type VoiceSessionLike
} from './controller'

/**
 * P3: quando o Live esgota as reconexões, a voz é encerrada em `error` e o
 * usuário recebe UM aviso de degradação pelo canal de erro do chat. O caminho
 * de texto (sessão própria via `chat:send`) continua disponível; reativar a voz
 * tenta reconectar do zero. Timers falsos; nenhuma rede e nenhum microfone.
 */

class FakeSession implements VoiceSessionLike {
  readonly closes: string[] = []
  readonly history: Array<{ role: 'user' | 'model'; text: string }> = []
  sent: Uint8Array[] = []
  interrupts = 0
  connect = vi.fn(async () => undefined)

  constructor(readonly handlers: VoiceSessionHandlers) {}

  sendAudio(pcm: Uint8Array): void {
    this.sent.push(pcm)
  }

  sendText(): void {}

  sendToolResponse(): void {}

  interrupt(): void {
    this.interrupts += 1
  }

  close(reason: string): void {
    this.closes.push(reason)
  }

  appendHistory(role: 'user' | 'model', text: string): void {
    this.history.push({ role, text })
  }
}

function networkError(): Error {
  const error = new Error('socket hang up') as Error & { code: string }
  error.code = 'ECONNRESET'
  return error
}

function voiceConfig(): VoiceConfig {
  return {
    enabled: false,
    inputDeviceId: null,
    outputDeviceId: null,
    outputVolume: 1,
    maxSessionMinutes: 60,
    silenceTimeoutSeconds: 60
  }
}

async function flushAsync(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

interface ControllerSetup {
  controller: VoiceController
  sessions: FakeSession[]
  statePushes: VoiceStateChange[]
  notifyFallback: ReturnType<typeof vi.fn>
}

function setupController(
  createSession?: (handlers: VoiceSessionHandlers) => VoiceSessionLike
): ControllerSetup {
  const sessions: FakeSession[] = []
  const statePushes: VoiceStateChange[] = []
  const notifyFallback = vi.fn()
  const controller = new VoiceController({
    getConfig: () => voiceConfig(),
    updateConfig: () => ({ success: true }),
    hasConsent: () => true,
    persistConsent: () => ({ ok: true }),
    requestConsent: async () => true,
    hasApiKey: () => true,
    checkBudget: () => undefined,
    createSession:
      createSession ??
      ((handlers) => {
        const session = new FakeSession(handlers)
        sessions.push(session)
        return session
      }),
    setAvatarState: () => undefined,
    pushState: (change) => statePushes.push(change),
    pushAudio: () => undefined,
    pushTranscript: () => undefined,
    isOverlayVisible: () => true,
    showOverlay: () => undefined,
    notify: () => undefined,
    notifyTextFallback: notifyFallback,
    memoryEnabled: () => false,
    history: { append: () => undefined }
  })
  return { controller, sessions, statePushes, notifyFallback }
}

function requireSession(sessions: FakeSession[]): FakeSession {
  const session = sessions[0]
  if (!session) throw new Error('sessão de voz ausente')
  return session
}

describe('fallback textual quando o Live esgota as reconexões', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('degrada uma única vez, avisa o usuário e não lança', async () => {
    vi.useFakeTimers()
    const { controller, sessions, statePushes, notifyFallback } = setupController()

    expect(controller.start().state).toBe('connecting')
    await flushAsync()
    expect(controller.getState()).toBe('listening')
    const session = requireSession(sessions)

    // Erro terminal emitido pelo Live depois de esgotar as tentativas.
    expect(() =>
      session.handlers.onError({
        kind: 'network',
        message: 'Falha de rede ao falar com o Gemini.'
      })
    ).not.toThrow()

    expect(controller.getState()).toBe('error')
    expect(controller.status().sessionActive).toBe(false)
    expect(session.closes).toEqual(['error'])
    expect(notifyFallback).toHaveBeenCalledTimes(1)
    expect(notifyFallback).toHaveBeenCalledWith(VOICE_TEXT_FALLBACK_MESSAGE)
    expect(statePushes.at(-1)).toMatchObject({ state: 'error' })
    // Timer de silêncio/duração máxima não pode ficar vivo depois da queda.
    expect(vi.getTimerCount()).toBe(0)

    // Duplicata/erro encadeado do mesmo episódio não repete o aviso.
    session.handlers.onError({ kind: 'network', message: 'outra falha' })
    session.handlers.onClose('error')
    expect(notifyFallback).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reativar a voz depois do fallback tenta reconectar normalmente', async () => {
    vi.useFakeTimers()
    const { controller, sessions, notifyFallback } = setupController()

    controller.start()
    await flushAsync()
    requireSession(sessions).handlers.onError({ kind: 'network', message: 'sem rede' })
    expect(controller.getState()).toBe('error')
    expect(vi.getTimerCount()).toBe(0)

    // Novo `start()` a partir de `error`: novo episódio, nova sessão.
    expect(controller.toggle().state).toBe('connecting')
    await flushAsync()
    expect(controller.getState()).toBe('listening')
    expect(sessions).toHaveLength(2)
    expect(sessions[1]?.connect).toHaveBeenCalledTimes(1)
    // O aviso anterior não é reenviado por uma simples reativação.
    expect(notifyFallback).toHaveBeenCalledTimes(1)

    controller.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('esgotamento real da reconexão do Live degrada sem lançar', async () => {
    const transport = new FakeLiveTransport()
    // 1ª conexão ok; a reconexão (2ª e última tentativa) falha.
    transport.failures = [undefined, networkError()]
    const sessions: LiveSession[] = []
    const { controller, notifyFallback } = setupController((handlers) => {
      const session = new LiveSession({
        transport,
        keys: { getApiKey: () => 'chave-de-teste' },
        usage: { checkBudget: () => undefined, record: () => ({}) },
        model: 'gemini-live-teste',
        handlers,
        maxAttempts: 2,
        sleep: async () => undefined
      })
      sessions.push(session)
      return session
    })

    controller.start()
    await vi.waitFor(() => expect(controller.getState()).toBe('listening'))
    const session = sessions[0]
    expect(session).toBeDefined()

    expect(() => transport.last?.emit({ type: 'error', error: networkError() })).not.toThrow()

    await vi.waitFor(() => expect(controller.getState()).toBe('error'))
    expect(session?.isClosed()).toBe(true)
    expect(session?.getStats()).toMatchObject({ attempts: 2, reconnects: 0 })
    expect(controller.status().sessionActive).toBe(false)
    expect(notifyFallback).toHaveBeenCalledTimes(1)
    expect(notifyFallback).toHaveBeenCalledWith(VOICE_TEXT_FALLBACK_MESSAGE)
  })

  it('o caminho de texto continua respondendo depois do fallback', async () => {
    vi.useFakeTimers()
    const { controller, sessions, notifyFallback } = setupController()

    controller.start()
    await flushAsync()
    requireSession(sessions).handlers.onError({ kind: 'network', message: 'sem rede' })
    expect(controller.getState()).toBe('error')
    expect(notifyFallback).toHaveBeenCalledTimes(1)

    // Chat de texto: sessão própria (`chat:send`), mesmo histórico persistido.
    const store = new Map<string, unknown>()
    const history = createChatHistory({
      store: {
        get: <T>(key: string, defaultValue: T): T =>
          store.has(key) ? (store.get(key) as T) : defaultValue,
        set: (key: string, value: unknown): void => {
          store.set(key, value)
        }
      }
    })
    history.append('user', 'pergunta anterior')
    const textTransport = new FakeLiveTransport(true)
    const deltas: string[] = []
    const turns: string[] = []
    let completed = false
    const textSession = new LiveSession({
      transport: textTransport,
      keys: { getApiKey: () => 'chave-de-teste' },
      usage: { checkBudget: () => undefined, record: () => ({}) },
      model: 'gemini-live-teste',
      handlers: {
        onTranscript: (event) => {
          if (event.role === 'model' && event.final) {
            deltas.push(event.text)
            turns.push(event.text)
          }
        },
        onTurnComplete: () => {
          completed = true
        }
      },
      history: history.getTurns().map((turn) => ({ role: turn.role, text: turn.text })),
      sleep: async () => undefined
    })

    await textSession.connect()
    textSession.sendText('oi')
    await flushAsync()

    expect(completed).toBe(true)
    expect(turns).toEqual(['Resposta sintética do transporte fake.'])
    expect(deltas.join('')).toContain('Resposta sintética')
    expect(store.get(CHAT_STORE_KEY)).toMatchObject({
      turns: [{ role: 'user', text: 'pergunta anterior' }]
    })
    textSession.close('turn-complete')
  })
})
