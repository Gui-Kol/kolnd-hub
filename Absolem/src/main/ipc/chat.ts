import type { BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc'
import type { ChatCancelRequest, ChatSendRequest, IpcError, SimpleResult } from '../../shared/ipc'
import type { ChatDonePush, ChatErrorPush } from '../../shared/gemini'
import { subscribeUsageWarning } from '../gemini/instance'
import { getUsageMeter } from '../gemini/instance'
import { LiveSession } from '../gemini/live'
import { createLiveTransport, getLiveApiKey } from '../gemini/liveTransportFactory'
import { getApiKey } from '../secrets'
import { getPersistentStore, getStoreSnapshot } from '../store'
import { buildSessionSystemInstruction } from '../gemini/session'
import { createChatHistory } from '../gemini/history'
import { getActionsRuntime } from '../actions/instance'
import { getSearchRuntime } from '../search/instance'
import { getCaptureRuntime } from '../capture/instance'
import { getMemoryBlock, getMemoryRuntime } from '../memory/instance'
import { LIVE_VOICE_NAME } from '../../shared/voice'
import { buildSourcesBlock } from '../search/answer'
import type { GeminiFunctionCall, GeminiFunctionResponse } from '../gemini/transport'
import type { ToolCallResult } from '../gemini/tools/router'
import { recordDiagnosticError } from './diagnostics'
import { DeltaCoalescer } from './deltaCoalescer'
import type { IpcContext } from './lifecycle'
import { handle } from './register'
import { registerShutdownHook } from '../shutdown'
import { logger } from '../logger'

/**
 * Streaming de texto por IPC.
 *
 * `chat:send` responde na hora e a geração continua em background: nada que o
 * renderer aguarda bloqueia o socket. Apenas um turno fica ativo por vez (novo
 * `requestId` encerra o anterior, como no engine histórico) e nenhum delta,
 * erro ou tool response escapa depois do close/cancelamento.
 */

const MAX_REQUEST_ID = 128
const MAX_TEXT_CHARS = 32_000

function failure(error: string): IpcError {
  return { ok: false, error }
}

/** Persistência é acessória: falha no store/memória nunca derruba o turno. */
function bestEffort(message: string, run: () => void): void {
  try {
    run()
  } catch (error) {
    logger.warn('chat', message, error)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function send(window: BrowserWindow | null, channel: string, payload: unknown): void {
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send(channel, payload)
  } catch {
    // Janela fechando entre a checagem e o envio: o próximo push tenta de novo.
  }
}

const emptyUsage: ChatDonePush['usage'] = {
  input: 0,
  output: 0,
  total: 0,
  estimated: false
}

interface ChatTurn {
  requestId: string
  session: LiveSession
  /** Cancelado/encerrado: nenhum push novo pode sair deste turno. */
  settled: boolean
  /** Histórico/memória já fechados: no máximo uma vez por turno. */
  finalized: boolean
  finalize: (reason: string) => void
  /** Buffer de streaming: agrega os pedaços em janelas de `chat:delta`. */
  delta: DeltaCoalescer
}

const chatSessions = new Map<string, ChatTurn>()
let activeRequestId: string | null = null
let usageWarningUnsubscribe: (() => void) | null = null
let shutdownHookRegistered = false

export function registerChatIpc(ctx: IpcContext, _legacyEngine?: unknown): void {
  const broadcast = (channel: string, payload: unknown): void => {
    const overlay = ctx.getOverlayWindow()
    send(overlay, channel, payload)
    const main = ctx.getMainWindow()
    if (main !== overlay) send(main, channel, payload)
  }

  // Remount/re-registro não acumula assinantes de aviso de uso.
  usageWarningUnsubscribe?.()
  usageWarningUnsubscribe = subscribeUsageWarning((warning) => {
    // Payload do contrato: sem o mês interno do medidor.
    broadcast(IPC.geminiUsageWarning, {
      percent: warning.percent,
      cap: warning.cap,
      used: warning.used
    })
  })

  // Mesmo histórico da voz (`chat.turns`, lido pelo painel de histórico).
  const chatHistory = createChatHistory({ store: getPersistentStore() })

  const settle = (turn: ChatTurn): void => {
    if (chatSessions.get(turn.requestId) === turn) chatSessions.delete(turn.requestId)
    if (activeRequestId === turn.requestId) activeRequestId = null
  }

  /** Encerra um turno no máximo uma vez e libera o `requestId`. */
  const closeTurn = (turn: ChatTurn, reason: string): void => {
    if (turn.settled) return
    turn.settled = true
    settle(turn)
    // Cancelamento/substituição descarta o texto pendente e o timer: o turno
    // encerrado não deixa um `chat:delta` tardio para trás.
    turn.delta.cancel()
    turn.finalize(reason)
    // Cancelar/substituir o turno interrompe fetch de página em voo; sem isso
    // a rede continuaria consumindo depois que ninguém mais usa o resultado.
    getSearchRuntime()?.endTurn(turn.requestId)
    try {
      turn.session.close(reason)
    } catch {
      // Sessão já pode ter caído; o encerramento lógico continua.
    }
  }

  const cancelTurn = (requestId: string, reason: string): void => {
    const turn = chatSessions.get(requestId)
    if (!turn) return
    closeTurn(turn, reason)
  }

  if (!shutdownHookRegistered) {
    shutdownHookRegistered = true
    registerShutdownHook('chat', () => {
      for (const requestId of [...chatSessions.keys()]) cancelTurn(requestId, 'shutdown')
    })
  }

  handle(IPC.chatSend, (_event, payload: unknown): SimpleResult => {
    if (
      !isRecord(payload) ||
      typeof payload.requestId !== 'string' ||
      payload.requestId.length === 0 ||
      payload.requestId.length > MAX_REQUEST_ID ||
      typeof payload.text !== 'string' ||
      payload.text.trim().length === 0 ||
      payload.text.length > MAX_TEXT_CHARS
    ) {
      return failure(`Payload inválido para ${IPC.chatSend}.`)
    }
    const request: ChatSendRequest = { requestId: payload.requestId, text: payload.text }

    // Duplicado concorrente com o mesmo id (duplo clique/IPC repetido): uma
    // única sessão; o stream já sai pelo mesmo requestId.
    if (chatSessions.has(request.requestId)) return { ok: true }

    // Uma conversa por vez: o novo turno encerra o anterior antes de abrir
    // outra sessão Live, sem deixar deltas/erros tardios do antigo.
    for (const requestId of [...chatSessions.keys()]) {
      if (requestId !== request.requestId) cancelTurn(requestId, 'superseded')
    }

    // Cada turno tem contadores próprios de busca/abertura (task 10, T7).
    getSearchRuntime()?.beginTurn(request.requestId)
    const snapshot = getStoreSnapshot()
    const actions = getActionsRuntime()
    const search = getSearchRuntime()
    const capture = getCaptureRuntime()
    const tools = [
      ...(actions?.registry.listTools() ?? []),
      ...(search?.listTools() ?? []),
      ...(capture?.listTools() ?? [])
    ]
    let session: LiveSession | null = null
    let lastModelTranscript = ''
    let liveSources: Array<{ title: string; url: string }> = []
    const persistHistory = snapshot.memory.enabled
    // Sessão de memória própria do texto (a voz usa outro id), uma por turno.
    const memory = getMemoryRuntime()
    const memorySessionId = `chat:${request.requestId}`
    const turn: ChatTurn = {
      requestId: request.requestId,
      session: null as unknown as LiveSession,
      settled: false,
      finalized: false,
      finalize: () => undefined,
      delta: null as unknown as DeltaCoalescer
    }
    // Streaming agregado: um `chat:delta` a cada ~50 ms (ou 512 caracteres),
    // com o texto sempre na ordem original dos pedaços.
    turn.delta = new DeltaCoalescer({
      emit: (text) => {
        // O cancelamento já zera o buffer; o guarda cobre um flush que tenha
        // entrado na fila no exato instante do encerramento.
        if (turn.settled) return
        broadcast(IPC.chatDelta, { requestId: request.requestId, text })
      }
    })
    // Fecha histórico/memória no máximo uma vez, qualquer que seja o caminho
    // (fim normal, erro, cancelamento, substituição ou shutdown).
    turn.finalize = (reason: string): void => {
      if (turn.finalized) return
      turn.finalized = true
      const response = lastModelTranscript.trim().length > 0 ? lastModelTranscript : ''
      const interrupted = reason !== 'turn-complete'
      if (persistHistory && response) {
        bestEffort('falha ao gravar resposta no histórico', () => {
          chatHistory.append('model', response, Date.now(), interrupted)
        })
      }
      if (memory) {
        if (response) {
          bestEffort('falha ao gravar resposta na memória', () => {
            memory.recordTurn({
              sessionId: memorySessionId,
              role: 'model',
              content: response,
              at: Date.now(),
              interrupted
            })
          })
        }
        // O encerramento roda mesmo se o turno do modelo falhar.
        bestEffort('falha ao encerrar sessão de memória', () => {
          memory.endSession(memorySessionId, Date.now())
        })
      }
    }
    if (persistHistory) {
      bestEffort('falha ao gravar pergunta no histórico', () => {
        chatHistory.append('user', request.text)
      })
    }
    if (memory) {
      const at = Date.now()
      bestEffort('falha ao abrir sessão de memória', () => {
        memory.beginSession(memorySessionId, at)
      })
      bestEffort('falha ao gravar pergunta na memória', () => {
        memory.recordTurn({
          sessionId: memorySessionId,
          role: 'user',
          content: request.text,
          at,
          interrupted: false
        })
      })
    }
    const isActive = (): boolean => !turn.settled
    const sendError = (error: { kind: ChatErrorPush['kind']; message: string }): void => {
      if (!isActive()) return
      // Erro é terminal: o texto já recebido sai antes do `chat:error`.
      turn.delta.close()
      turn.settled = true
      settle(turn)
      turn.finalize('error')
      recordDiagnosticError(error)
      broadcast(IPC.chatError, { requestId: request.requestId, ...error } satisfies ChatErrorPush)
      capture?.setLiveSession(null)
    }
    const route = async (call: GeminiFunctionCall): Promise<ToolCallResult> => {
      if (capture?.listTools().some((tool) => tool.name === call.name)) {
        return capture.routeToolCall(call)
      }
      if (search?.hasTool(call.name)) return search.route(call)
      if (actions) return actions.route(call)
      return { ok: false, error: { kind: 'not-found', message: 'Ferramenta indisponível.' } }
    }
    session = new LiveSession({
      transport: createLiveTransport(),
      keys: { getApiKey: () => getLiveApiKey(getApiKey) },
      usage: getUsageMeter(),
      model: snapshot.gemini.liveModel,
      voiceName: LIVE_VOICE_NAME,
      temperature: snapshot.gemini.temperature,
      systemInstruction: buildSessionSystemInstruction({
        defaultLanguage: snapshot.ui.language,
        ...(tools.length > 0
          ? { tools: tools.map((tool) => ({ name: tool.name, category: tool.category })) }
          : {}),
        webEnabled: tools.some((tool) => tool.category === 'web.search'),
        memoryText: getMemoryBlock(request.text)
      }),
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      })),
      googleSearch: snapshot.web.enabled,
      handlers: {
        onAudio: () => undefined,
        onTranscript: (event) => {
          if (!isActive()) return
          if (event.role !== 'model' || !event.text) return
          const delta = event.text.startsWith(lastModelTranscript)
            ? event.text.slice(lastModelTranscript.length)
            : event.text
          lastModelTranscript = event.text
          if (delta) turn.delta.push(delta)
        },
        onToolCall: (calls) => {
          void (async () => {
            const responses: GeminiFunctionResponse[] = []
            for (const call of calls) {
              if (!isActive()) return
              let result: ToolCallResult
              try {
                result = await route(call)
              } catch (err) {
                result = {
                  ok: false,
                  error: {
                    kind: 'failed',
                    message:
                      err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300)
                  }
                }
              }
              if (!isActive()) return
              responses.push({
                name: call.name,
                ...(typeof call.id === 'string' && call.id.length > 0 ? { id: call.id } : {}),
                response: result.ok
                  ? { ok: true, result: result.result ?? null }
                  : { ok: false, error: result.error }
              })
            }
            if (responses.length > 0 && isActive()) session?.sendToolResponse(responses)
          })().catch(() => {
            // Falha ao montar/enviar a resposta não derruba o processo; o
            // encerramento do turno continua pelo done/erro do Live.
          })
        },
        onTurnComplete: () => {
          if (!isActive()) return
          turn.finalize('turn-complete')
          if (liveSources.length > 0) {
            turn.delta.push(`\n\n${buildSourcesBlock(liveSources)}`)
          }
          // Ordem garantida: todo o texto pendente sai num `chat:delta`
          // síncrono antes do `chat:done` terminal.
          turn.delta.close()
          broadcast(IPC.chatDone, { requestId: request.requestId, usage: emptyUsage })
          turn.settled = true
          settle(turn)
          capture?.setLiveSession(null)
          try {
            session?.close('turn-complete')
          } catch {
            // Sessão já encerrada.
          }
        },
        onGrounding: (sources) => {
          if (isActive()) liveSources = sources
        },
        onError: (error) => sendError(error)
      }
    })
    turn.session = session
    activeRequestId = request.requestId
    chatSessions.set(request.requestId, turn)
    capture?.setLiveSession(session)
    void session
      .connect()
      .then(() => {
        if (isActive()) session?.sendText(request.text)
      })
      .catch((error: unknown) => {
        if (!isActive()) return
        sendError({
          kind: 'unknown',
          message: error instanceof Error ? error.message : 'Falha ao conectar ao Gemini Live.'
        })
        session?.close('error')
      })
    return { ok: true }
  })

  handle(IPC.chatCancel, (_event, payload: unknown): SimpleResult => {
    if (
      !isRecord(payload) ||
      typeof payload.requestId !== 'string' ||
      payload.requestId.length === 0 ||
      payload.requestId.length > MAX_REQUEST_ID
    ) {
      return failure(`Payload inválido para ${IPC.chatCancel}.`)
    }
    const request: ChatCancelRequest = { requestId: payload.requestId }
    cancelTurn(request.requestId, 'cancelled')
    return { ok: true }
  })
}
