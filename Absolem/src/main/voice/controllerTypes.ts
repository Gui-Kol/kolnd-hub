import type { AvatarState } from '../../shared/avatar'
import type { VoiceConfig } from '../../shared/config'
import type { VoiceAudioPush, VoiceStateChange, VoiceTranscriptPush } from '../../shared/voice'
import type { GeminiFunctionCall, GeminiFunctionResponse } from '../gemini/transport'
import type { ToolCallResult } from '../gemini/tools/router'

/**
 * Contratos do controlador de voz (main).
 *
 * Ficam separados do controlador para que a sessão, o histórico e os testes
 * possam tipar os dublês sem importar o ciclo de vida inteiro.
 */

export interface VoiceSessionTranscript {
  role: 'user' | 'model'
  text: string
  final: boolean
}

export interface VoiceSessionHandlers {
  onAudio: (data: Uint8Array, sampleRate: number) => void
  onTranscript: (event: VoiceSessionTranscript) => void
  onToolCall: (calls: GeminiFunctionCall[]) => void
  onError: (error: { kind: string; message: string }) => void
  onClose: (reason: string) => void
  onInterrupted: () => void
  onTurnComplete: () => void
}

export interface VoiceSessionLike {
  connect: () => Promise<void>
  sendAudio: (pcm: Uint8Array) => void
  sendText: (text: string) => void
  sendToolResponse?: (responses: GeminiFunctionResponse[]) => void
  interrupt: () => void
  close: (reason: string) => void
  appendHistory: (role: 'user' | 'model', text: string) => void
}

export interface VoiceHistoryLike {
  append: (role: 'user' | 'model', text: string, interrupted?: boolean) => void
  /** Memória de longo prazo (task 09): sessão/turnos no SQLite. */
  beginSession?: (sessionId: string, at: number) => void
  endSession?: (sessionId: string, at: number) => void
  appendTurn?: (turn: VoiceHistoryTurn) => void
}

export interface VoiceHistoryTurn {
  sessionId: string
  role: 'user' | 'model'
  content: string
  at: number
  interrupted: boolean
}

export interface VoiceLoggerLike {
  debug: (scope: string, message: unknown, ...args: unknown[]) => void
  info: (scope: string, message: unknown, ...args: unknown[]) => void
  warn: (scope: string, message: unknown, ...args: unknown[]) => void
}

export interface VoiceControllerDeps {
  getConfig: () => VoiceConfig
  updateConfig: (patch: Partial<VoiceConfig>) => { success: boolean; error?: string }
  hasConsent: () => boolean
  persistConsent: (granted: boolean) => { ok: boolean; error?: string }
  /** Mostra o diálogo da primeira ativação e persiste a decisão. */
  requestConsent: () => Promise<boolean>
  hasApiKey: () => boolean
  checkBudget: () => void
  createSession: (handlers: VoiceSessionHandlers) => VoiceSessionLike
  setAvatarState: (state: AvatarState) => void
  pushState: (change: VoiceStateChange) => void
  pushAudio: (push: VoiceAudioPush) => void
  pushTranscript: (push: VoiceTranscriptPush) => void
  /** Roteador composto da task 08 (permissão → confirmação → execução). */
  routeToolCall?: (call: GeminiFunctionCall) => Promise<ToolCallResult>
  isOverlayVisible: () => boolean
  showOverlay: () => void
  notify: (message: string) => void
  /**
   * Aviso de degradação: o Live esgotou as reconexões e a conversa continua
   * por texto. Canal separado de `notify` para chegar ao renderer pelo
   * `chat:error` (o `notify` de produção só registra no log).
   */
  notifyTextFallback?: (message: string) => void
  /** Cancela a saudação em andamento (qualquer início de voz a interrompe). */
  cancelGreeting?: () => void
  /** Memória (task 09) desligada por padrão: transcrição não vai ao disco. */
  memoryEnabled: () => boolean
  history: VoiceHistoryLike
  logger?: VoiceLoggerLike
  now?: () => number
}
