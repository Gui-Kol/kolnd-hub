import type { VoiceSessionLike } from './controllerTypes'

/** Espera máxima pela fala de confirmação depois de uma ferramenta. */
export const TOOL_REPLY_GUARD_MS = 6_000

export const TOOL_REPLY_NUDGE =
  'Responda ao usuário em uma frase curta o resultado da ação que você acabou de executar, sucesso ou falha.'

export interface ToolReplyGuardOptions {
  /** Sessão vigente no instante do nudge (pode ter fechado). */
  getSession: () => VoiceSessionLike | null
  /** Registro do nudge enviado (o controlador decide o canal de log). */
  onNudged: () => void
}

/**
 * Vigia de confirmação após `sendToolResponse`: uma única rodada de ferramenta
 * por vez, com no máximo um nudge por rodada.
 *
 * - `arm` arma o timer de `TOOL_REPLY_GUARD_MS` e reseta os marcadores.
 * - `noteModelSpeech` desarma assim que o modelo fala (áudio ou transcrição).
 * - `cancel` desarma sem marcar como respondido (nova rodada de ferramenta).
 * - `sendNudge` envia no máximo uma vez e nunca sem sessão.
 */
export class ToolReplyGuard {
  private timer: ReturnType<typeof setTimeout> | null = null
  private pending = false
  private nudged = false
  private readonly options: ToolReplyGuardOptions

  constructor(options: ToolReplyGuardOptions) {
    this.options = options
  }

  /** `true` enquanto o vigia de uma rodada aguarda a confirmação falada. */
  isPending(): boolean {
    return this.pending
  }

  /** Novo `onToolCall`: cancela o vigia anterior sem marcar como respondido. */
  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending = false
    this.nudged = false
  }

  /** Arma o vigia de confirmação de UMA rodada de ferramenta. */
  arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.pending = true
    this.nudged = false
    this.timer = setTimeout(() => {
      this.timer = null
      this.sendNudge()
    }, TOOL_REPLY_GUARD_MS)
  }

  /** O modelo falou (áudio ou transcrição): a confirmação chegou. */
  noteModelSpeech(): void {
    if (!this.pending) return
    this.pending = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** No máximo um nudge por rodada; nunca depois de fechar/parar. */
  sendNudge(): void {
    if (!this.pending || this.nudged) return
    const session = this.options.getSession()
    if (!session) return
    this.nudged = true
    this.pending = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    try {
      session.sendText(TOOL_REPLY_NUDGE)
    } catch {
      // Sessão fechando: não há o que pedir.
    }
    this.options.onNudged()
  }

  /** Desarma tudo (parada, erro, fechamento ou limpeza de timers). */
  clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending = false
    this.nudged = false
  }
}
