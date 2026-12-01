/**
 * Coalescência dos deltas de streaming do chat.
 *
 * O Live do Gemini emite a transcrição acumulada a cada pedaço da resposta;
 * repassar cada pedaço como um `chat:delta` gera dezenas de eventos IPC por
 * segundo (e um re-render por evento no renderer). O buffer acumula o texto e
 * o entrega em janelas fixas de `windowMs`, preservando a ordem de chegada.
 *
 * Garantias:
 * - nada é perdido: `flush()`/`close()` entregam o buffer antes de qualquer
 *   evento terminal (`done`/`error`) e o teto de caracteres força a saída
 *   mesmo sob rajada contínua;
 * - o texto entregue é sempre `join(pedaços)` na ordem original;
 * - a janela é fixa (não é debounce): uma rajada contínua não posterga o envio
 *   indefinidamente;
 * - `cancel()` descarta o pendente e o timer: turno cancelado não emite nada.
 */

/** Janela típica de agregação: no máximo um `chat:delta` a cada 50 ms. */
export const CHAT_DELTA_WINDOW_MS = 50

/** Teto do buffer: acima disso o texto sai na hora, sem esperar a janela. */
export const CHAT_DELTA_MAX_BUFFER_CHARS = 512

export interface DeltaCoalescerOptions {
  /** Entrega um lote de texto já concatenado, na ordem original. */
  emit: (text: string) => void
  windowMs?: number
  maxBufferChars?: number
}

export class DeltaCoalescer {
  private readonly emitText: (text: string) => void
  private readonly windowMs: number
  private readonly maxBufferChars: number
  private buffer = ''
  private timer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(options: DeltaCoalescerOptions) {
    this.emitText = options.emit
    this.windowMs = options.windowMs ?? CHAT_DELTA_WINDOW_MS
    this.maxBufferChars = Math.max(1, options.maxBufferChars ?? CHAT_DELTA_MAX_BUFFER_CHARS)
  }

  /** Caracteres ainda não entregues (diagnóstico/testes). */
  get pendingChars(): number {
    return this.buffer.length
  }

  push(text: string): void {
    if (this.closed || text.length === 0) return
    this.buffer += text
    // Rajada longa: o teto de caracteres vence a janela para não segurar
    // demais o texto e para não crescer sem limite.
    if (this.buffer.length >= this.maxBufferChars) {
      this.flush()
      return
    }
    if (this.timer === null) {
      const timer = setTimeout(() => {
        this.timer = null
        this.flush()
      }, this.windowMs)
      // Timer curto não deve segurar o processo/main vivo entre turnos.
      timer.unref?.()
      this.timer = timer
    }
  }

  /** Entrega o pendente agora, na ordem original. */
  flush(): void {
    this.clearTimer()
    if (this.closed || this.buffer.length === 0) return
    const text = this.buffer
    this.buffer = ''
    this.emitText(text)
  }

  /** Entrega o pendente e encerra: pushes seguintes são ignorados. */
  close(): void {
    this.flush()
    this.closed = true
  }

  /** Descarta o pendente e cancela o timer: nada mais sai deste buffer. */
  cancel(): void {
    this.closed = true
    this.buffer = ''
    this.clearTimer()
  }

  private clearTimer(): void {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
  }
}
