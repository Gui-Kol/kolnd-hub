/**
 * Temporizadores de silêncio e de duração máxima da sessão de voz.
 *
 * Só cuidam de armar/desarmar timers; a decisão de parar a voz e avisar o
 * usuário continua no controlador, via callbacks.
 */

export interface SessionTimerOptions {
  /** Config vigente no instante em que o timer é armado. */
  getSilenceSeconds: () => number
  getMaxMinutes: () => number
  /** Chamado após o prazo de silêncio (com os segundos usados no aviso). */
  onSilenceTimeout: (seconds: number) => void
  /** Chamado após o prazo máximo (com os minutos usados no aviso). */
  onMaxTimeout: (minutes: number) => void
}

export class SessionTimers {
  private silenceTimer: ReturnType<typeof setTimeout> | null = null
  private maxTimer: ReturnType<typeof setTimeout> | null = null
  private readonly options: SessionTimerOptions

  constructor(options: SessionTimerOptions) {
    this.options = options
  }

  armSilence(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    const seconds = Math.max(1, this.options.getSilenceSeconds())
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null
      this.options.onSilenceTimeout(seconds)
    }, seconds * 1000)
  }

  armMax(): void {
    if (this.maxTimer) clearTimeout(this.maxTimer)
    const minutes = Math.max(1, this.options.getMaxMinutes())
    this.maxTimer = setTimeout(
      () => {
        this.maxTimer = null
        this.options.onMaxTimeout(minutes)
      },
      minutes * 60 * 1000
    )
  }

  clear(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer)
    if (this.maxTimer) clearTimeout(this.maxTimer)
    this.silenceTimer = null
    this.maxTimer = null
  }
}
