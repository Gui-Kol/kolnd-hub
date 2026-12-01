import { LatencyTracker, type LatencySummary } from '../latency'

/**
 * Métricas da sessão de voz (somente números, sem conteúdo).
 *
 * As transcrições e o estado vivem no controlador; aqui só ficam os relógios de
 * fase e os contadores de áudio, para que `latencySummary` não carregue lógica
 * de sessão.
 */

export interface VoiceLatencyLog {
  reason: string
  phases: LatencySummary
  audio: {
    chunks: number
    bytes: number
    sampleRate: number
  }
  bargeIns: number
}

export class VoiceMetrics {
  private readonly tracker = new LatencyTracker()
  private sessionStartAt: number | null = null
  private firstAudioAt: number | null = null
  private turnAudioAt: number | null = null
  private audioChunks = 0
  private audioBytes = 0
  private bargeIns = 0

  /** Início de sessão: zera os relógios/contadores e mede o `start`. */
  beginSession(startedAt: number, now: number): void {
    this.sessionStartAt = startedAt
    this.firstAudioAt = null
    this.turnAudioAt = null
    this.audioChunks = 0
    this.audioBytes = 0
    this.bargeIns = 0
    this.tracker.record('start', now - startedAt)
  }

  /** Conectou: mede desde o início da sessão, quando disponível. */
  recordConnect(now: number): void {
    if (this.sessionStartAt !== null) {
      this.tracker.record('connect', now - this.sessionStartAt)
    }
  }

  /** Primeiro áudio do turno (e da sessão) marca os dois relógios. */
  noteAudio(now: number): void {
    if (this.firstAudioAt === null) {
      this.firstAudioAt = now
      if (this.sessionStartAt !== null) {
        this.tracker.record('first-audio', now - this.sessionStartAt)
      }
    }
    if (this.turnAudioAt === null) this.turnAudioAt = now
  }

  /** Fim de turno: mede o turno se houve áudio e zera o relógio do turno. */
  noteTurnComplete(now: number): void {
    if (this.turnAudioAt !== null) {
      this.tracker.record('turn', now - this.turnAudioAt)
      this.turnAudioAt = null
    }
  }

  /** Interrupção: o próximo áudio inicia um turno novo. */
  clearTurnAudio(): void {
    this.turnAudioAt = null
  }

  /** Barge-in: conta e mede a fase. */
  recordBargeIn(startedAt: number, now: number): void {
    this.bargeIns += 1
    this.tracker.record('barge-in', now - startedAt)
  }

  /** Parada: mede a fase `stop`. */
  recordStop(startedAt: number, now: number): void {
    this.tracker.record('stop', now - startedAt)
  }

  /** Chunk de microfone aceito (enviado ao Live). */
  noteChunk(bytes: number): void {
    this.audioChunks += 1
    this.audioBytes += bytes
  }

  summary(): LatencySummary {
    return this.tracker.summary()
  }

  /**
   * Payload do log de latências. `null` quando nenhuma fase foi medida, o que
   * mantém o log silencioso nos caminhos sem sessão.
   */
  describe(reason: string): VoiceLatencyLog | null {
    const phases = this.tracker.summary()
    if (Object.keys(phases).length === 0) return null
    return {
      reason,
      phases,
      audio: {
        chunks: this.audioChunks,
        bytes: this.audioBytes,
        sampleRate: 16_000
      },
      bargeIns: this.bargeIns
    }
  }
}
