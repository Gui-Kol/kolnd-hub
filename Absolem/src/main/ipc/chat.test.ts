import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../../shared/ipc'
import { trustedEvent } from './testing'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<{ channel: string; payload: unknown; target?: string }>,
  store: new Map<string, unknown>(),
  storeFails: false,
  memory: {
    block: '',
    queries: [] as string[],
    started: [] as Array<{ id: string; at: number }>,
    turns: [] as Array<{
      sessionId: string
      role: 'user' | 'model'
      content: string
      at: number
      interrupted?: boolean
    }>,
    ended: [] as Array<{ id: string; at: number }>
  },
  live: {
    instances: [] as Array<unknown>,
    autoComplete: true,
    failConnect: false
  }
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      state.handlers.set(channel, handler)
    }
  },
  globalShortcut: { register: () => true, unregister: () => undefined },
  app: { on: () => undefined, isPackaged: false },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  shell: { openExternal: async () => undefined }
}))

vi.mock('../gemini/instance', () => ({
  subscribeUsageWarning: () => () => undefined,
  getUsageMeter: () => ({
    checkBudget: () => undefined,
    record: () => undefined,
    snapshot: () => ({ today: 0, month: 0, cap: 2_000_000, percent: 0 })
  })
}))

vi.mock('../store', () => ({
  getStoreSnapshot: () => ({
    gemini: { liveModel: 'gemini-3.8-live', temperature: 0.7 },
    ui: { language: 'pt-BR' },
    web: { enabled: true },
    memory: { enabled: true, autoExtract: false, note: '' }
  }),
  getPersistentStore: () => ({
    get: <T>(key: string, defaultValue: T): T =>
      state.store.has(key) ? (state.store.get(key) as T) : defaultValue,
    set: (key: string, value: unknown): void => {
      if (state.storeFails) throw new Error('falha fake de escrita no store')
      state.store.set(key, value)
    }
  })
}))

vi.mock('../memory/instance', () => ({
  getMemoryBlock: (query: string): string => {
    state.memory.queries.push(query)
    return state.memory.block
  },
  getMemoryRuntime: () => ({
    beginSession: (id: string, at: number): void => {
      state.memory.started.push({ id, at })
    },
    recordTurn: (turn: (typeof state.memory.turns)[number]): void => {
      state.memory.turns.push(turn)
    },
    endSession: (id: string, at: number): void => {
      state.memory.ended.push({ id, at })
    }
  })
}))

vi.mock('../secrets', () => ({ getApiKey: () => 'chave-de-teste' }))
vi.mock('../actions/instance', () => ({ getActionsRuntime: () => null }))
vi.mock('../search/instance', () => ({ getSearchRuntime: () => null }))
vi.mock('../capture/instance', () => ({ getCaptureRuntime: () => null }))
vi.mock('../gemini/sdk', () => ({ SdkLiveTransport: class {} }))
vi.mock('../gemini/live', () => ({
  LiveSession: class {
    readonly handlers: {
      onTranscript?: (event: { role: 'model'; text: string; final: boolean }) => void
      onToolCall?: (calls: Array<{ name: string; args?: unknown }>) => void
      onTurnComplete?: () => void
      onError?: (error: { kind: string; message: string }) => void
    }
    readonly closeReasons: string[] = []
    lastText = ''
    systemInstruction: string | undefined
    constructor(options: {
      systemInstruction?: string
      handlers: {
        onTranscript?: (event: { role: 'model'; text: string; final: boolean }) => void
        onToolCall?: (calls: Array<{ name: string; args?: unknown }>) => void
        onTurnComplete?: () => void
        onError?: (error: { kind: string; message: string }) => void
      }
    }) {
      this.handlers = options.handlers
      this.systemInstruction = options.systemInstruction
      state.live.instances.push(this)
    }
    connect = vi.fn(async () => {
      if (state.live.failConnect) throw new Error('falha fake de conexão')
    })
    sendText = vi.fn((text: string) => {
      this.lastText = text
      if (state.live.autoComplete) this.complete(`eco: ${text}`)
    })
    emitTranscript = (text: string, final = false): void => {
      this.handlers.onTranscript?.({ role: 'model', text, final })
    }
    complete = (text: string): void => {
      this.handlers.onTranscript?.({ role: 'model', text, final: true })
      this.handlers.onTurnComplete?.()
    }
    emitToolCall = (calls: Array<{ name: string; args?: unknown }>): void => {
      this.handlers.onToolCall?.(calls)
    }
    emitError = (kind: string, message = 'falha fake'): void => {
      this.handlers.onError?.({ kind, message })
    }
    sendToolResponse = vi.fn()
    close = vi.fn((reason: string) => {
      this.closeReasons.push(reason)
    })
  }
}))

const { registerChatIpc } = await import('./chat')
const { createChatHistory } = await import('../gemini/history')
const { listHistory } = await import('./history')

interface FakeWindow {
  isDestroyed: () => boolean
  webContents: { send: (channel: string, payload: unknown) => void }
}

function fakeWindow(target: string): FakeWindow {
  return {
    isDestroyed: () => false,
    webContents: {
      send: (channel, payload) => state.sent.push({ channel, payload, target })
    }
  }
}

function setup() {
  const overlay = fakeWindow('overlay')
  const main = fakeWindow('main')
  registerChatIpc({
    getMainWindow: () => main as never,
    getOverlayWindow: () => overlay as never,
    getStoreSnapshot: () => ({}) as never,
    isQuitting: () => false
  })
  return { overlay, main }
}

/** Envios de um único alvo (overlay), sem a duplicata do broadcast. */
function sentTo(target: string, channel: string) {
  return state.sent.filter((entry) => entry.target === target && entry.channel === channel)
}

function deltaTexts(): string[] {
  return sentTo('overlay', IPC.chatDelta).map((entry) => (entry.payload as { text: string }).text)
}

function persistedHistory() {
  return createChatHistory({
    store: {
      get: <T>(key: string, defaultValue: T): T =>
        state.store.has(key) ? (state.store.get(key) as T) : defaultValue,
      set: (key: string, value: unknown): void => {
        state.store.set(key, value)
      }
    }
  })
}

function handler(channel: string): (event: unknown, payload: unknown) => unknown {
  const found = state.handlers.get(channel)
  if (!found) throw new Error(`handler ausente: ${channel}`)
  return found
}

interface FakeLive {
  lastText: string
  systemInstruction: string | undefined
  closeReasons: string[]
  close: { mock: { calls: unknown[] } }
  complete: (text: string) => void
  emitTranscript: (text: string, final?: boolean) => void
  emitToolCall: (calls: Array<{ name: string; args?: unknown }>) => void
  emitError: (kind: string, message?: string) => void
  sendToolResponse: { mock: { calls: unknown[][] } }
}

function live(index: number): FakeLive {
  const instance = state.live.instances[index]
  if (!instance) throw new Error(`sessão fake ausente: ${index}`)
  return instance as FakeLive
}

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  state.sent.length = 0
  state.store.clear()
  state.storeFails = false
  state.memory.block = ''
  state.memory.queries.length = 0
  state.memory.started.length = 0
  state.memory.turns.length = 0
  state.memory.ended.length = 0
  state.live.instances.length = 0
  state.live.autoComplete = true
  state.live.failConnect = false
})

afterEach(() => {
  vi.useRealTimers()
})

describe('chat por IPC', () => {
  it('injeta o bloco de memória no systemInstruction do chat', async () => {
    setup()
    state.live.autoComplete = false
    state.memory.block = 'Memória: o usuário se chama Ana.'

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'mem1', text: 'qual é o meu nome?' })
    await flushAsync()

    expect(state.memory.queries).toEqual(['qual é o meu nome?'])
    expect(live(0).systemInstruction).toContain('Memória: o usuário se chama Ana.')
  })

  it('persiste usuário e resposta em chat.turns e o painel lê', async () => {
    setup()

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'h1', text: 'lembre disso' })
    await flushAsync()

    const history = persistedHistory()
    expect(history.getTurns()).toMatchObject([
      { role: 'user', text: 'lembre disso' },
      { role: 'model', text: 'eco: lembre disso' }
    ])

    const listed = listHistory(
      {
        getTurns: history.getTurns,
        memoryEnabled: () => true
      },
      undefined
    )
    expect(listed).toMatchObject({
      ok: true,
      enabled: true,
      turns: [
        { role: 'user', text: 'lembre disso', interrupted: false },
        { role: 'model', text: 'eco: lembre disso', interrupted: false }
      ]
    })
  })

  it('falha ao gravar histórico não impede chatDone, fechamento nem memória', async () => {
    setup()
    state.storeFails = true

    expect(() =>
      handler(IPC.chatSend)(trustedEvent(), { requestId: 'f1', text: 'oi' })
    ).not.toThrow()
    await flushAsync()

    expect(state.sent.map((entry) => entry.channel)).toContain(IPC.chatDone)
    expect(live(0).closeReasons).toContain('turn-complete')
    // A falha do histórico não impede a memória (blocos independentes).
    expect(state.memory.turns).toHaveLength(2)
    expect(state.memory.ended).toHaveLength(1)
  })

  it('cancelamento grava o parcial como interrompido e não grava resposta vazia', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'h2', text: 'pergunta' })
    await flushAsync()
    live(0).emitTranscript('resposta pela metade')
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'h2' })

    expect(persistedHistory().getTurns()).toMatchObject([
      { role: 'user', text: 'pergunta' },
      { role: 'model', text: 'resposta pela metade', interrupted: true }
    ])

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'h3', text: 'outra pergunta' })
    await flushAsync()
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'h3' })

    expect(
      persistedHistory()
        .getTurns()
        .map((turn) => turn.role)
    ).toEqual(['user', 'model', 'user'])
  })

  it('abre, grava e encerra a sessão de memória uma vez por turno', async () => {
    setup()

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'm1', text: 'oi memória' })
    await flushAsync()

    expect(state.memory.started).toHaveLength(1)
    expect(state.memory.started[0]?.id).toBe('chat:m1')
    expect(state.memory.turns).toMatchObject([
      { sessionId: 'chat:m1', role: 'user', content: 'oi memória', interrupted: false },
      { sessionId: 'chat:m1', role: 'model', content: 'eco: oi memória', interrupted: false }
    ])
    expect(state.memory.ended).toHaveLength(1)
    expect(state.memory.ended[0]?.id).toBe('chat:m1')

    // Caminhos tardios depois do fim não duplicam modelo nem encerramento.
    live(0).complete('eco: oi memória')
    live(0).emitError('network')
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'm1' })

    expect(state.memory.turns).toHaveLength(2)
    expect(state.memory.ended).toHaveLength(1)
  })

  it('erro encerra a sessão de memória uma única vez mesmo sem resposta', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'm2', text: 'vai falhar' })
    await flushAsync()
    live(0).emitError('network', 'caiu')
    live(0).emitError('network', 'caiu de novo')
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'm2' })

    expect(state.memory.started).toHaveLength(1)
    expect(state.memory.turns).toMatchObject([
      { sessionId: 'chat:m2', role: 'user', content: 'vai falhar', interrupted: false }
    ])
    expect(state.memory.ended).toHaveLength(1)
  })

  it('chat:send responde antes da geração e empurra delta/done', async () => {
    setup()

    const result = handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })

    expect(result).toEqual({ ok: true })
    expect(state.sent).toHaveLength(0)

    await Promise.resolve()
    await Promise.resolve()

    const channels = state.sent.map((entry) => entry.channel)
    expect(channels).toEqual([IPC.chatDelta, IPC.chatDelta, IPC.chatDone, IPC.chatDone])
    expect(state.sent[0]?.payload).toEqual({ requestId: 'r1', text: 'eco: oi' })
    expect(state.sent[2]?.payload).toEqual({
      requestId: 'r1',
      usage: { input: 0, output: 0, total: 0, estimated: false }
    })
  })

  it('responde pelo Live sem objeto cru do SDK', async () => {
    setup()

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })
    await Promise.resolve()

    expect(state.sent.map((entry) => entry.channel)).toEqual([
      IPC.chatDelta,
      IPC.chatDelta,
      IPC.chatDone,
      IPC.chatDone
    ])
  })

  it('chat:cancel valida payload e cancela pelo requestId', () => {
    setup()

    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: '' })).toEqual({
      ok: false,
      error: 'Payload inválido para chat:cancel.'
    })
    expect(state.sent).toHaveLength(0)

    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })).toEqual({ ok: true })
  })

  it('novo requestId encerra o anterior sem delta/done tardio', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'primeiro' })
    await flushAsync()
    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r2', text: 'segundo' })
    await flushAsync()

    expect(live(0).closeReasons).toEqual(['superseded'])
    live(0).complete('resposta tardia do primeiro')
    expect(
      state.sent.some((entry) => JSON.stringify(entry.payload).includes('tardia do primeiro'))
    ).toBe(false)

    live(1).complete('resposta do segundo')
    expect(state.sent.map((entry) => entry.channel)).toEqual([
      IPC.chatDelta,
      IPC.chatDelta,
      IPC.chatDone,
      IPC.chatDone
    ])
    for (const entry of state.sent) {
      expect(entry.payload).toMatchObject({ requestId: 'r2' })
    }
    expect(live(0).closeReasons).toEqual(['superseded'])
    expect(live(1).closeReasons).toEqual(['turn-complete'])
  })

  it('cancel antes da resposta não emite delta/erro e fecha uma vez', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })
    await flushAsync()
    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })).toEqual({ ok: true })
    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })).toEqual({ ok: true })

    live(0).complete('não deve aparecer')
    live(0).emitError('network', 'não deve aparecer')
    await flushAsync()

    expect(state.sent).toHaveLength(0)
    expect(live(0).closeReasons).toEqual(['cancelled'])
  })

  it('erro de conexão depois do cancelamento não vira chat:error', async () => {
    setup()
    state.live.failConnect = true

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })
    await flushAsync()

    expect(state.sent).toHaveLength(0)
    expect(live(0).closeReasons).toEqual(['cancelled'])
  })

  it('tool response resolvida depois do cancelamento não é reenviada', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })
    await flushAsync()
    live(0).emitToolCall([{ name: 'get_current_time', args: {} }])
    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })
    await flushAsync()

    expect(live(0).sendToolResponse.mock.calls).toHaveLength(0)
  })

  it('mesmo requestId concorrente abre uma única sessão', async () => {
    setup()
    state.live.autoComplete = false

    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi' })
    handler(IPC.chatSend)(trustedEvent(), { requestId: 'r1', text: 'oi de novo' })
    await flushAsync()

    expect(state.live.instances).toHaveLength(1)
    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: 'r1' })).toEqual({ ok: true })
    expect(live(0).closeReasons).toEqual(['cancelled'])
  })

  it('100 turnos concorrentes terminam sem deadlock e só o último responde', async () => {
    setup()
    state.live.autoComplete = false
    const startedAt = performance.now()

    await Promise.all(
      Array.from({ length: 100 }, (_, index) =>
        Promise.resolve(
          handler(IPC.chatSend)(trustedEvent(), {
            requestId: `r${index}`,
            text: `pergunta ${index}`
          })
        )
      )
    )
    await flushAsync()

    const elapsed = performance.now() - startedAt
    expect(state.live.instances).toHaveLength(100)
    expect(elapsed).toBeLessThan(2_000)
    for (let index = 0; index < 99; index += 1) {
      expect(live(index).closeReasons).toEqual(['superseded'])
    }
    expect(live(99).closeReasons).toEqual([])

    state.sent.length = 0
    live(99).complete('resposta final')
    await flushAsync()
    expect(state.sent.filter((entry) => entry.channel === IPC.chatDelta)).toHaveLength(2)
    expect(state.sent.filter((entry) => entry.channel === IPC.chatDone)).toHaveLength(2)
    for (const entry of state.sent) {
      expect(entry.payload).toMatchObject({ requestId: 'r99' })
    }
    expect(live(99).closeReasons).toEqual(['turn-complete'])
  })
})

describe('coalescência de chat:delta', () => {
  async function startTurn(requestId: string): Promise<void> {
    setup()
    state.live.autoComplete = false
    vi.useFakeTimers()
    handler(IPC.chatSend)(trustedEvent(), { requestId, text: 'pergunta' })
    await flushAsync()
  }

  it('N deltas dentro da janela viram um único evento, na ordem', async () => {
    await startTurn('c1')

    live(0).emitTranscript('ol')
    live(0).emitTranscript('olá')
    live(0).emitTranscript('olá, mundo')
    expect(deltaTexts()).toEqual([])

    vi.advanceTimersByTime(50)
    expect(deltaTexts()).toEqual(['olá, mundo'])
    // Um broadcast por janela (overlay + main), não um por pedaço.
    expect(sentTo('overlay', IPC.chatDelta)).toHaveLength(1)
    expect(sentTo('main', IPC.chatDelta)).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)

    handler(IPC.chatCancel)(trustedEvent(), { requestId: 'c1' })
  })

  it('entrega todo o texto antes do chat:done terminal', async () => {
    await startTurn('c2')

    live(0).emitTranscript('parcial')
    live(0).emitTranscript('parcial e final')
    live(0).complete('parcial e final')

    expect(deltaTexts()).toEqual(['parcial e final'])
    expect(sentTo('overlay', IPC.chatDone)).toHaveLength(1)
    expect(
      state.sent.filter((entry) => entry.target === 'overlay').map((entry) => entry.channel)
    ).toEqual([IPC.chatDelta, IPC.chatDone])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('faz flush imediato quando o buffer passa do teto de caracteres', async () => {
    await startTurn('c3')

    const text = 'a'.repeat(600)
    live(0).emitTranscript(text.slice(0, 300))
    expect(deltaTexts()).toEqual([])

    // Mais 300 pedaços: 600 >= 512, sai na hora sem esperar os 50 ms.
    live(0).emitTranscript(text)
    expect(deltaTexts()).toEqual([text])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('erro de stream entrega o pendente antes do chat:error', async () => {
    await startTurn('c4')

    live(0).emitTranscript('parcial')
    live(0).emitError('network', 'caiu')

    expect(
      state.sent.filter((entry) => entry.target === 'overlay').map((entry) => entry.channel)
    ).toEqual([IPC.chatDelta, IPC.chatError])
    expect(deltaTexts()).toEqual(['parcial'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancelamento descarta o pendente e não deixa timer vivo', async () => {
    await startTurn('c5')

    live(0).emitTranscript('não deve sair')
    expect(handler(IPC.chatCancel)(trustedEvent(), { requestId: 'c5' })).toEqual({ ok: true })
    vi.advanceTimersByTime(500)

    expect(deltaTexts()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserva o texto total e reduz os eventos numa resposta de 200 chunks', async () => {
    await startTurn('c6')

    const chunks = Array.from({ length: 200 }, (_, index) => String.fromCharCode(97 + (index % 26)))
    let cumulative = ''
    for (const chunk of chunks) {
      cumulative += chunk
      live(0).emitTranscript(cumulative)
      vi.advanceTimersByTime(5)
    }
    live(0).complete(cumulative)

    const events = deltaTexts()
    // Propriedade: o texto concatenado é idêntico ao dos deltas originais.
    expect(events.join('')).toBe(chunks.join(''))
    // Janela fixa: ~10 chunks por 50 ms -> 200 pedaços viram 20 eventos (90%).
    expect(events).toHaveLength(20)
    expect(events.length / chunks.length).toBeLessThanOrEqual(0.1)
  })
})
