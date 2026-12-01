import { randomBytes } from 'crypto'
import type { VoiceHistoryLike } from './controllerTypes'

export interface MemorySessionOptions {
  memoryEnabled: () => boolean
  history: VoiceHistoryLike
  /** Relógio de timestamps de memória (pode ser injetado em teste). */
  now: () => number
  onError: (message: string, err: unknown) => void
}

/**
 * Sessão de memória de longo prazo (task 09): abre no connect e fecha na
 * parada/erro. Sem memória ligada, é no-op.
 */
export class MemorySessionTracker {
  private sessionId: string | null = null
  private readonly options: MemorySessionOptions

  constructor(options: MemorySessionOptions) {
    this.options = options
  }

  begin(): void {
    this.sessionId = null
    if (!this.options.memoryEnabled() || !this.options.history.beginSession) return
    const sessionId = `${this.options.now().toString(36)}-${randomBytes(4).toString('hex')}`
    try {
      this.options.history.beginSession(sessionId, this.options.now())
      this.sessionId = sessionId
    } catch (err) {
      this.options.onError('falha ao abrir a sessão de memória', err)
    }
  }

  finish(): void {
    const sessionId = this.sessionId
    this.sessionId = null
    if (!sessionId || !this.options.history.endSession) return
    try {
      this.options.history.endSession(sessionId, this.options.now())
    } catch (err) {
      this.options.onError('falha ao encerrar a sessão de memória', err)
    }
  }

  /** Id vigente (usado ao gravar turnos). */
  get id(): string | null {
    return this.sessionId
  }
}
