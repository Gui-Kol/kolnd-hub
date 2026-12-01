import type { VoiceConfig } from '../../shared/config'
import type { VoiceSetDeviceRequest, VoiceState, VoiceStatus } from '../../shared/voice'
import { VOICE_REASONS } from '../../shared/voice'
import type { GeminiFunctionCall, GeminiFunctionResponse } from '../gemini/transport'
import type { ToolCallResult } from '../gemini/tools/router'
import type { LatencySummary } from '../latency'
import { MICROPHONE_DENIED_MESSAGE } from './consent'
import { VoiceStateMachine } from './machine'
import {
  AUDIO_SPEECH_RMS,
  emptyBuffer,
  normalizeDeviceId,
  pcmRms,
  toolResultMessage
} from './controllerSupport'
import { ToolReplyGuard } from './toolReplyGuard'
import { MemorySessionTracker } from './memorySession'
import { SessionTimers } from './sessionTimers'
import { VoiceMetrics } from './voiceMetrics'
import type {
  VoiceControllerDeps,
  VoiceSessionHandlers,
  VoiceSessionLike,
  VoiceSessionTranscript
} from './controllerTypes'

/**
 * Controlador da voz (main). Dono do estado, do consentimento, dos timers e da
 * sessão Live. O IPC é uma casca fina sobre esta classe; os testes montam o
 * controlador com sessão, relógio e callbacks falsos (nenhuma rede, nenhum
 * microfone).
 *
 * Este arquivo orquestra; os contratos ficam em `controllerTypes`, o vigia de
 * confirmação em `toolReplyGuard`, os timers em `sessionTimers`, as métricas em
 * `voiceMetrics` e a sessão de memória em `memorySession`.
 */

export type {
  VoiceControllerDeps,
  VoiceHistoryLike,
  VoiceHistoryTurn,
  VoiceLoggerLike,
  VoiceSessionHandlers,
  VoiceSessionLike,
  VoiceSessionTranscript
} from './controllerTypes'

export { TOOL_REPLY_GUARD_MS, TOOL_REPLY_NUDGE } from './toolReplyGuard'

/**
 * Aviso único quando o Live esgota as reconexões. A sessão de voz é encerrada
 * em `error`, mas o chat por texto segue disponível no mesmo histórico.
 */
export const VOICE_TEXT_FALLBACK_MESSAGE =
  'Voz indisponível no momento. Continuando por texto; toque no avatar para tentar de novo.'

export class VoiceController {
  private readonly deps: VoiceControllerDeps
  private readonly machine: VoiceStateMachine
  private readonly metrics = new VoiceMetrics()
  private readonly toolReply: ToolReplyGuard
  private readonly timers: SessionTimers
  private readonly memorySession: MemorySessionTracker
  private session: VoiceSessionLike | null = null
  private epoch = 0
  private consentAsked = false
  private transcripts = { user: emptyBuffer(), model: emptyBuffer() }
  /**
   * Fallback textual já avisado nesta tentativa de voz. Um episódio de queda
   * avisa uma única vez; um novo `start()` rearma para a próxima tentativa.
   */
  private textFallbackAnnounced = false

  constructor(deps: VoiceControllerDeps) {
    this.deps = deps
    this.toolReply = new ToolReplyGuard({
      getSession: () => this.session,
      onNudged: () => this.deps.logger?.debug('voice', 'nudge de confirmação enviado')
    })
    this.timers = new SessionTimers({
      getSilenceSeconds: () => this.deps.getConfig().silenceTimeoutSeconds,
      getMaxMinutes: () => this.deps.getConfig().maxSessionMinutes,
      onSilenceTimeout: (seconds) => {
        if (this.machine.getState() === 'off' || this.machine.getState() === 'error') return
        this.stop(VOICE_REASONS.timeoutSilence)
        this.deps.notify(`Sessão de voz encerrada após ${seconds} s sem fala.`)
      },
      onMaxTimeout: (minutes) => {
        if (this.machine.getState() === 'off' || this.machine.getState() === 'error') return
        this.stop(VOICE_REASONS.timeoutMaxDuration)
        this.deps.notify(`Sessão de voz encerrada após ${minutes} min (limite de custo).`)
      }
    })
    this.memorySession = new MemorySessionTracker({
      memoryEnabled: () => this.deps.memoryEnabled(),
      history: this.deps.history,
      now: () => this.now(),
      onError: (message, err) => this.deps.logger?.warn('voice', message, err)
    })
    this.machine = new VoiceStateMachine({
      onState: (change) => {
        deps.logger?.info('voice', 'estado alterado', {
          state: change.state,
          reason: change.reason
        })
        deps.pushState(change)
      },
      onAvatar: (state) => deps.setAvatarState(state),
      onRejected: (from, to) => {
        deps.logger?.debug('voice', 'transição rejeitada', { from, to })
      }
    })
  }

  status(): VoiceStatus {
    const config = this.deps.getConfig()
    return {
      state: this.machine.getState(),
      reason: this.machine.getReason(),
      consentGranted: this.deps.hasConsent(),
      sessionActive: this.session !== null,
      inputDeviceId: config.inputDeviceId,
      outputDeviceId: config.outputDeviceId,
      outputVolume: config.outputVolume,
      bargeIn: config.bargeIn !== false
    }
  }

  getState(): VoiceState {
    return this.machine.getState()
  }

  start(source: 'ipc' | 'shortcut' = 'ipc'): VoiceStatus {
    const startedAt = this.monotonicNow()
    // Cada tentativa de reativar a voz é um novo episódio: se o Live falhar de
    // novo, o aviso de fallback textual volta a ser emitido uma vez.
    this.textFallbackAnnounced = false
    this.deps.logger?.info('voice', 'início solicitado', {
      source,
      state: this.machine.getState(),
      consent: this.deps.hasConsent(),
      overlay: this.deps.isOverlayVisible()
    })
    this.deps.cancelGreeting?.()
    if (!this.deps.isOverlayVisible()) {
      if (source === 'shortcut') {
        this.deps.logger?.warn('voice', 'atalho recebido com overlay oculto')
        this.deps.showOverlay()
        this.deps.notify('Absolem visível. Clique no avatar para falar.')
        return this.status()
      }
      this.fail('Absolem está desativado. Ative o overlay para falar.')
      return this.status()
    }
    if (this.machine.getState() !== 'off' && this.machine.getState() !== 'error') {
      return this.status()
    }
    if (!this.deps.hasApiKey()) {
      this.deps.logger?.warn('voice', 'voz bloqueada: chave ausente')
      this.fail('Chave do Gemini não configurada.')
      return this.status()
    }
    try {
      this.deps.checkBudget()
    } catch (err) {
      this.deps.logger?.warn('voice', 'voz bloqueada pelo orçamento', {
        type: err instanceof Error ? err.name : typeof err
      })
      this.fail(err instanceof Error ? err.message : 'Limite de custo atingido.')
      return this.status()
    }

    if (this.machine.getState() === 'error') {
      // `error -> connecting` é válido; o motivo antigo é descartado.
    }
    this.machine.transition('connecting', source)
    this.metrics.beginSession(startedAt, this.monotonicNow())
    const epoch = ++this.epoch
    void this.beginStart(epoch).catch((err: unknown) => {
      if (epoch !== this.epoch) return
      this.fail(err instanceof Error ? err.message : 'Falha ao iniciar a voz.')
    })
    return this.status()
  }

  stop(reason: string = VOICE_REASONS.user): VoiceStatus {
    const startedAt = this.monotonicNow()
    this.deps.logger?.info('voice', 'parada solicitada', {
      reason,
      state: this.machine.getState(),
      hadSession: this.session !== null
    })
    this.epoch += 1
    this.clearTimers()
    this.memorySession.finish()
    const session = this.session
    this.session = null
    this.transcripts = { user: emptyBuffer(), model: emptyBuffer() }
    if (session) {
      try {
        session.close(reason)
      } catch {
        // Sessão já encerrada.
      }
    }
    if (this.machine.getState() !== 'off') {
      this.machine.transition('off', reason)
    }
    this.metrics.recordStop(startedAt, this.monotonicNow())
    this.logLatencySummary('stop')
    return this.status()
  }

  toggle(source: 'ipc' | 'shortcut' = 'ipc'): VoiceStatus {
    const state = this.machine.getState()
    if (state === 'off' || state === 'error') return this.start(source)
    return this.stop(source === 'shortcut' ? VOICE_REASONS.shortcut : VOICE_REASONS.user)
  }

  interrupt(): VoiceStatus {
    if (this.session) this.session.interrupt()
    const state = this.machine.getState()
    if (state === 'speaking' || state === 'thinking') {
      this.machine.transition('listening', VOICE_REASONS.interrupted)
    }
    return this.status()
  }

  setConsent(granted: boolean): { ok: boolean; status: VoiceStatus; error?: string } {
    this.deps.logger?.info('voice', 'consentimento recebido', { granted })
    const result = this.deps.persistConsent(granted)
    if (!result.ok) {
      this.deps.logger?.warn('voice', 'falha ao persistir consentimento', {
        granted,
        errorType: result.error ? 'storage' : 'unknown'
      })
      return {
        ok: false,
        status: this.status(),
        error: result.error ?? 'Não foi possível salvar o consentimento.'
      }
    }
    if (!granted) {
      this.deps.logger?.warn('voice', 'consentimento negado')
      this.consentAsked = true
      if (this.session || this.machine.getState() !== 'off') {
        this.stop(VOICE_REASONS.consentDenied)
      }
      this.fail(MICROPHONE_DENIED_MESSAGE)
      return { ok: true, status: this.status() }
    }
    this.consentAsked = false
    if (this.machine.getState() === 'error') {
      this.machine.transition('off', 'consent')
    }
    return { ok: true, status: this.status() }
  }

  setDevice(request: VoiceSetDeviceRequest): {
    ok: boolean
    status: VoiceStatus
    error?: string
  } {
    const patch: Partial<VoiceConfig> = {}
    if (request.inputDeviceId !== undefined) {
      const input = normalizeDeviceId(request.inputDeviceId)
      if (input === undefined) {
        return { ok: false, status: this.status(), error: 'Dispositivo de entrada inválido.' }
      }
      patch.inputDeviceId = input
    }
    if (request.outputDeviceId !== undefined) {
      const output = normalizeDeviceId(request.outputDeviceId)
      if (output === undefined) {
        return { ok: false, status: this.status(), error: 'Dispositivo de saída inválido.' }
      }
      patch.outputDeviceId = output
    }
    if (Object.keys(patch).length === 0) {
      return { ok: false, status: this.status(), error: 'Nenhum dispositivo informado.' }
    }

    // Nunca trocar de dispositivo no meio de uma fala: encerra a sessão.
    if (this.session || this.machine.getState() !== 'off') {
      this.stop(VOICE_REASONS.deviceChanged)
      this.deps.notify('Dispositivo de áudio alterado: a sessão de voz foi encerrada.')
    }
    const result = this.deps.updateConfig(patch)
    if (!result.success) {
      return { ok: false, status: this.status(), error: result.error ?? 'Falha ao salvar.' }
    }
    return { ok: true, status: this.status() }
  }

  handleAudioChunk(data: unknown): void {
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      this.deps.logger?.debug('voice', 'chunk de microfone ignorado', { valid: false })
      return
    }
    if (data.byteLength % 2 !== 0 || data.byteLength > 65_536) {
      this.deps.logger?.warn('voice', 'chunk de microfone rejeitado', {
        bytes: data.byteLength,
        reason: data.byteLength % 2 !== 0 ? 'odd-size' : 'too-large'
      })
      return
    }
    const state = this.machine.getState()
    if (!this.session || state === 'off' || state === 'error' || state === 'connecting') {
      this.deps.logger?.debug('voice', 'chunk de microfone ignorado', {
        bytes: data.byteLength,
        state,
        session: Boolean(this.session)
      })
      return
    }
    if (pcmRms(data) >= AUDIO_SPEECH_RMS) this.timers.armSilence()
    this.metrics.noteChunk(data.byteLength)
    this.deps.logger?.debug('voice', 'chunk de microfone aceito', {
      bytes: data.byteLength,
      sampleRate: 16_000,
      state
    })
    this.session.sendAudio(data)
  }

  handleBargeIn(): void {
    if (this.deps.getConfig().bargeIn === false) return
    const state = this.machine.getState()
    // Sem sessão ativa (off/error/connecting) não há geração para interromper
    // nem timer de silêncio a rearmar: o comando tardio é descartado.
    if (!this.session || state === 'off' || state === 'error' || state === 'connecting') return
    const startedAt = this.monotonicNow()
    this.deps.logger?.debug('voice', 'barge-in recebido do renderer')
    // O pre-roll de 300 ms não precisa ser reenviado: os chunks anteriores já
    // foram transmitidos ao Live em tempo real; aqui só interrompemos a
    // geração e voltamos a ouvir.
    this.session.interrupt()
    this.timers.armSilence()
    if (state === 'speaking' || state === 'thinking') {
      this.machine.transition('listening', VOICE_REASONS.bargeIn)
    }
    this.metrics.recordBargeIn(startedAt, this.monotonicNow())
  }

  handleSilence(): void {
    // O VAD local já corta a reprodução; o timeout do main é medido pela RMS
    // dos chunks de áudio. O evento existe para o indicador da task 11.
  }

  notifyOverlayHidden(): void {
    if (this.machine.getState() === 'off') return
    this.stop(VOICE_REASONS.hide)
  }

  shutdown(): void {
    if (this.machine.getState() === 'off' && !this.session) return
    this.stop(VOICE_REASONS.shutdown)
  }

  private async beginStart(epoch: number): Promise<void> {
    if (!this.deps.hasConsent()) {
      if (this.consentAsked) {
        this.fail(MICROPHONE_DENIED_MESSAGE)
        return
      }
      this.consentAsked = true
      const granted = await this.deps.requestConsent()
      this.deps.logger?.info('voice', 'diálogo de consentimento concluído', { granted })
      if (epoch !== this.epoch) return
      if (!granted || !this.deps.hasConsent()) {
        this.deps.logger?.warn('voice', 'voz bloqueada por consentimento', {
          granted,
          persisted: this.deps.hasConsent()
        })
        this.fail(MICROPHONE_DENIED_MESSAGE)
        return
      }
    }

    if (epoch !== this.epoch || this.machine.getState() !== 'connecting') return
    try {
      const session = this.deps.createSession(this.buildHandlers(epoch))
      this.session = session
      this.deps.logger?.info('voice', 'sessão de voz criada')
      await session.connect()
      if (epoch !== this.epoch || this.machine.getState() !== 'connecting') {
        session.close('cancelled')
        return
      }
      this.transcripts = { user: emptyBuffer(), model: emptyBuffer() }
      this.memorySession.begin()
      this.machine.transition('listening', 'connected')
      this.metrics.recordConnect(this.monotonicNow())
      this.timers.armSilence()
      this.timers.armMax()
    } catch (err) {
      if (epoch !== this.epoch) return
      const message = err instanceof Error ? err.message : 'Falha ao conectar a voz.'
      // Falha de conexão que não passou por `onError` (ex.: sessão injetada):
      // mesmo desfecho, com o aviso de fallback textual.
      this.fail(message, { textFallback: true })
    }
  }

  private buildHandlers(epoch: number): VoiceSessionHandlers {
    return {
      onAudio: (data, sampleRate) => {
        if (epoch !== this.epoch) return
        const now = this.monotonicNow()
        this.metrics.noteAudio(now)
        this.deps.logger?.debug('voice', 'áudio recebido do Live', {
          bytes: data.byteLength,
          sampleRate
        })
        this.noteModelSpeech()
        const state = this.machine.getState()
        if (state === 'listening') {
          this.machine.transition('thinking', 'response')
        }
        if (this.machine.getState() === 'thinking') {
          this.machine.transition('speaking', 'audio')
        }
        this.deps.pushAudio({ data, sampleRate })
        this.timers.armSilence()
      },
      onTranscript: (event) => {
        if (epoch !== this.epoch) return
        this.deps.logger?.debug('voice', 'transcrição recebida', {
          role: event.role,
          final: event.final,
          chars: typeof event.text === 'string' ? event.text.length : 0
        })
        this.handleTranscript(event)
      },
      onToolCall: (calls) => {
        if (epoch !== this.epoch) return
        void this.handleToolCalls(epoch, calls).catch((err: unknown) => {
          if (epoch !== this.epoch) return
          this.deps.logger?.warn('voice', 'falha ao responder ferramenta', {
            type: err instanceof Error ? err.name : typeof err
          })
        })
      },
      onError: (error) => {
        if (epoch !== this.epoch) return
        this.deps.logger?.warn('voice', 'erro recebido da sessão', {
          kind: error.kind,
          messageType: typeof error.message
        })
        // Erro terminal do Live (reconexões esgotadas ou falha sem retry):
        // encerra a voz em `error` e degrada para texto uma única vez.
        this.fail(error.message, { textFallback: true })
      },
      onClose: (reason) => {
        if (epoch !== this.epoch) return
        this.deps.logger?.info('voice', 'sessão de voz fechada', { reason })
        this.session = null
        this.clearTimers()
        this.memorySession.finish()
        this.logLatencySummary('close')
        if (this.machine.getState() !== 'off' && this.machine.getState() !== 'error') {
          this.machine.transition('off', reason)
        }
      },
      onInterrupted: () => {
        if (epoch !== this.epoch) return
        this.handleInterrupted()
      },
      onTurnComplete: () => {
        if (epoch !== this.epoch) return
        this.metrics.noteTurnComplete(this.monotonicNow())
        this.deps.logger?.debug('voice', 'turno Live concluído')
        // Turno fechado sem fala depois de uma ferramenta: pede a confirmação
        // uma única vez, em vez de deixar o usuário no silêncio.
        if (this.toolReply.isPending()) this.toolReply.sendNudge()
        this.transcripts = { user: emptyBuffer(), model: emptyBuffer() }
        const state = this.machine.getState()
        if (state === 'speaking' || state === 'thinking') {
          this.machine.transition('listening', VOICE_REASONS.turnComplete)
        }
      }
    }
  }

  /**
   * Roteia cada `toolCall` do Live pelo mesmo roteador da conversa de texto.
   * Falha/recusa vira resposta estruturada ao modelo; a sessão nunca fecha por
   * causa de uma ferramenta.
   */
  private async handleToolCalls(epoch: number, calls: GeminiFunctionCall[]): Promise<void> {
    const route = this.deps.routeToolCall
    this.deps.logger?.debug('voice', 'tool call recebida do Live', { count: calls.length })
    if (!route || calls.length === 0) return
    // Um novo `onToolCall` significa que o turno continua com ferramenta (ex.:
    // list_apps -> open_app): o vigia da rodada anterior não pode disparar no
    // meio da próxima ação. Cancela sem marcar como respondido.
    this.cancelToolReplyGuard()

    const responses: GeminiFunctionResponse[] = []
    const syntheticMessages: string[] = []
    for (const call of calls) {
      if (epoch !== this.epoch) return
      let result: ToolCallResult
      try {
        result = await route(call)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        result = { ok: false, error: { kind: 'failed', message: message.slice(0, 300) } }
      }
      if (epoch !== this.epoch) return
      responses.push({
        name: call.name,
        ...(typeof call.id === 'string' && call.id.length > 0 ? { id: call.id } : {}),
        response: result.ok
          ? { ok: true, result: result.result ?? null }
          : { ok: false, error: result.error }
      })
      const message = toolResultMessage(result)
      if (message) syntheticMessages.push(message)
    }
    if (epoch !== this.epoch || responses.length === 0) return
    const session = this.session
    if (!session) return
    session.sendToolResponse?.(responses)
    this.deps.logger?.info('voice', 'tool response enviado', {
      tools: responses.map((response) => response.name),
      ids: responses
        .map((response) => response.id)
        .filter((id): id is string => typeof id === 'string')
    })
    // Rede de segurança: se a sessão cair e reconectar, o modelo continua
    // sabendo o que foi executado, mesmo sem o resultado da ferramenta.
    for (const message of syntheticMessages) {
      try {
        session.appendHistory('model', message)
      } catch {
        // Sessão fechando: o histórico em memória não é crítico aqui.
      }
    }
    // A confirmação falada é obrigatória: se o modelo não falar e o turno
    // terminar (ou 6 s passarem), um único nudge pede a frase de resultado.
    this.toolReply.arm()
  }

  private handleTranscript(event: VoiceSessionTranscript): void {
    const text = typeof event.text === 'string' ? event.text : ''
    if (!text) return
    if (event.role === 'model') this.noteModelSpeech()
    const buffer = this.transcripts[event.role]
    if (event.final) {
      buffer.text = text
      buffer.final = true
      buffer.closed = true
      this.deps.pushTranscript({ role: event.role, text, final: true, interrupted: false })
      this.persistTurn(event.role, text)
      return
    }
    // Parcial depois de final não substitui o texto final do turno.
    if (buffer.closed) return
    buffer.text = text
    buffer.final = false
    this.deps.pushTranscript({ role: event.role, text, final: false, interrupted: false })
  }

  private handleInterrupted(): void {
    const model = this.transcripts.model
    this.metrics.clearTurnAudio()
    if (model.text) {
      this.deps.pushTranscript({
        role: 'model',
        text: model.text,
        final: model.final,
        interrupted: true
      })
      this.session?.appendHistory('model', model.text)
      if (!model.final && !model.persisted) {
        model.persisted = true
        this.persistTurn('model', model.text, true)
      }
      model.closed = true
    }
    const state = this.machine.getState()
    if (state === 'speaking' || state === 'thinking') {
      this.machine.transition('listening', VOICE_REASONS.interrupted)
    }
  }

  private persistTurn(role: 'user' | 'model', text: string, interrupted = false): void {
    // Histórico textual em memória da sessão: usado na reconexão do Live.
    this.session?.appendHistory(role, text)
    if (!this.deps.memoryEnabled()) return
    try {
      if (this.memorySession.id && this.deps.history.appendTurn) {
        this.deps.history.appendTurn({
          sessionId: this.memorySession.id,
          role,
          content: text,
          at: this.now(),
          interrupted
        })
      } else {
        this.deps.history.append(role, text, interrupted)
      }
    } catch (err) {
      this.deps.logger?.warn('voice', 'falha ao gravar transcrição na memória', err)
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  /** Relógio monotônico só para latências (nunca para timestamps de memória). */
  private monotonicNow(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
    return this.now()
  }

  /** Novo `onToolCall`: cancela o vigia anterior sem marcar como respondido. */
  private cancelToolReplyGuard(): void {
    this.toolReply.cancel()
  }

  /** O modelo falou (áudio ou transcrição): a confirmação chegou. */
  private noteModelSpeech(): void {
    this.toolReply.noteModelSpeech()
  }

  private fail(message: string, options: { textFallback?: boolean } = {}): void {
    this.epoch += 1
    this.clearTimers()
    this.memorySession.finish()
    const session = this.session
    this.session = null
    this.transcripts = { user: emptyBuffer(), model: emptyBuffer() }
    if (session) {
      try {
        session.close('error')
      } catch {
        // Sessão já encerrada.
      }
    }
    if (this.machine.getState() === 'error') {
      this.machine.setReason(message)
    } else {
      this.machine.transition('error', message)
    }
    this.deps.logger?.warn('voice', 'voz em estado de erro', {
      messageType: typeof message,
      messageChars: message.length
    })
    // Voz degradada: o chat por texto independe desta sessão (usa o mesmo
    // histórico/memória via `chat:send`), então só falta avisar o usuário —
    // uma vez por episódio, sem repetir em erros encadeados do mesmo desfecho.
    if (options.textFallback) this.announceTextFallback()
    this.logLatencySummary('error')
  }

  /** Avisa uma única vez que a voz caiu e a conversa segue por texto. */
  private announceTextFallback(): void {
    if (this.textFallbackAnnounced) return
    this.textFallbackAnnounced = true
    this.deps.logger?.warn('voice', 'fallback textual ativado', {
      state: this.machine.getState()
    })
    try {
      if (this.deps.notifyTextFallback) {
        this.deps.notifyTextFallback(VOICE_TEXT_FALLBACK_MESSAGE)
      } else {
        this.deps.notify(VOICE_TEXT_FALLBACK_MESSAGE)
      }
    } catch (err) {
      // O aviso é acessório: falha ao notificar não pode derrubar o main.
      this.deps.logger?.warn('voice', 'falha ao avisar o fallback textual', err)
    }
  }

  /** Resumo numérico das fases (teste/diagnóstico); nunca inclui conteúdo. */
  latencySummary(): LatencySummary {
    return this.metrics.summary()
  }

  private logLatencySummary(reason: string): void {
    const payload = this.metrics.describe(reason)
    if (!payload) return
    this.deps.logger?.info('voice', 'latências agregadas da voz', payload)
  }

  private clearTimers(): void {
    this.timers.clear()
    this.toolReply.clear()
  }
}
