import { logger } from './logger'
import type { StoreLike } from './storeConfig'

/**
 * Camada de gravação adiada na frente do electron-store.
 *
 * - O valor em memória é atualizado na hora: `get` lê o pendente antes do disco,
 *   então `set` seguido de `get` continua devolvendo o valor novo (API síncrona
 *   preservada para `history`/`usage` e para o snapshot do IPC).
 * - As chaves quentes só vão ao disco após `STORE_FLUSH_DEBOUNCE_MS`, quando
 *   acumulam `STORE_FLUSH_MAX_PENDING_WRITES` escritas ou estouram
 *   `STORE_FLUSH_MAX_WAIT_MS`.
 * - As gravações são serializadas numa cadeia de promises e sempre gravam o
 *   valor mais novo no momento da execução; uma escrita antiga nunca atropela
 *   uma mais recente.
 * - `chat` e `usage` pendentes saem juntas numa única reescrita do arquivo.
 * - As demais chaves continuam sendo gravadas imediatamente.
 */

/**
 * Chaves quentes: coleções que crescem a cada turno (`chat.turns` chega a 200
 * entradas e `usage.days` guarda 62 dias). Elas vivem no mesmo config.json, mas
 * não podem regravar o arquivo inteiro a cada escrita: o electron-store grava
 * de forma síncrona e reescreve todas as chaves juntas.
 */
export const HOT_STORE_KEYS: readonly string[] = ['chat', 'usage']

/** Janela de debounce: escritas no mesmo intervalo são coalescidas. */
export const STORE_FLUSH_DEBOUNCE_MS = 500

/** Teto de espera: mesmo em rajada contínua a chave vai ao disco neste prazo. */
export const STORE_FLUSH_MAX_WAIT_MS = 2_000

/** Limite por quantidade: N escritas pendentes forçam a gravação. */
export const STORE_FLUSH_MAX_PENDING_WRITES = 16

/** Rodadas do dreno em `flushStore` (pega escritas que chegam durante o flush). */
export const STORE_FLUSH_MAX_ROUNDS = 4

interface PendingWrite {
  value: unknown
  /** Escritas acumuladas desde a última gravação (reinicia após o flush). */
  writes: number
  /** Instante da primeira escrita ainda pendente, base do teto de espera. */
  firstDirtyAt: number
  timer: ReturnType<typeof setTimeout> | null
}

/** Gravação adiada das chaves quentes usada por `store.ts`. */
export class BatchedStore implements StoreLike {
  private readonly base: StoreLike
  private readonly writeMany: (entries: Record<string, unknown>) => void
  private readonly onWrite: () => void
  private readonly pending = new Map<string, PendingWrite>()
  private writeChain: Promise<void> = Promise.resolve()

  constructor(
    base: StoreLike,
    writeMany?: (entries: Record<string, unknown>) => void,
    onWrite?: () => void
  ) {
    this.base = base
    this.writeMany =
      writeMany ??
      ((entries) => {
        for (const [key, value] of Object.entries(entries)) this.base.set(key, value)
      })
    this.onWrite = onWrite ?? (() => undefined)
  }

  get<T>(key: string, defaultValue: T): T {
    const entry = this.pending.get(key)
    if (entry) return entry.value as T
    return this.base.get(key, defaultValue)
  }

  set(key: string, value: unknown): void {
    // A revisão sobe na hora, inclusive para `chat`/`usage` pendentes: o
    // snapshot precisa enxergar o valor em memória mesmo antes do flush.
    this.onWrite()
    if (!HOT_STORE_KEYS.includes(key)) {
      this.base.set(key, value)
      return
    }
    const now = Date.now()
    const previous = this.pending.get(key)
    if (previous?.timer) {
      clearTimeout(previous.timer)
      previous.timer = null
    }
    const entry: PendingWrite = {
      value,
      writes: (previous?.writes ?? 0) + 1,
      firstDirtyAt: previous?.firstDirtyAt ?? now,
      timer: null
    }
    this.pending.set(key, entry)

    // Rajada longa: não espera o debounce nem o teto para não perder dados.
    if (entry.writes >= STORE_FLUSH_MAX_PENDING_WRITES) {
      void this.flushPending()
      return
    }

    const remaining = Math.max(0, STORE_FLUSH_MAX_WAIT_MS - (now - entry.firstDirtyAt))
    const delay = Math.min(STORE_FLUSH_DEBOUNCE_MS, remaining)
    entry.timer = setTimeout(() => {
      entry.timer = null
      // Só grava se esta entrada ainda for a pendente (uma escrita mais nova
      // pode ter substituído a referência e agendado outro timer).
      if (this.pending.get(key) === entry) void this.flushPending()
    }, delay)
  }

  delete(key: string): void {
    this.onWrite()
    const entry = this.pending.get(key)
    if (entry?.timer) clearTimeout(entry.timer)
    this.pending.delete(key)
    this.base.delete(key)
  }

  /** Grava tudo o que está pendente, inclusive o que chegar durante o dreno. */
  async flush(): Promise<void> {
    for (let round = 0; round < STORE_FLUSH_MAX_ROUNDS; round += 1) {
      if (this.pending.size === 0) break
      await this.flushPending()
    }
    await this.writeChain
  }

  /**
   * Grava TODAS as chaves pendentes numa única reescrita do arquivo.
   *
   * O lote é montado no instante da execução, então uma escrita mais nova que
   * tenha chegado enquanto a cadeia aguardava entra no lugar da antiga.
   */
  private flushPending(): Promise<void> {
    if (this.pending.size === 0) return this.writeChain
    return this.enqueue(() => {
      if (this.pending.size === 0) return
      const entries: Record<string, unknown> = {}
      for (const [key, entry] of this.pending) {
        if (entry.timer) {
          clearTimeout(entry.timer)
          entry.timer = null
        }
        entries[key] = entry.value
      }
      try {
        this.writeMany(entries)
        // `writeMany` é síncrono: nada muda no mapa entre montar e gravar.
        this.pending.clear()
      } catch (err) {
        // Mantém o pendente para a próxima tentativa (nova escrita ou flush).
        logger.error('store', 'Falha ao persistir chat/usage:', err)
      }
    })
  }

  private enqueue(write: () => void): Promise<void> {
    const next = this.writeChain.then(write)
    // A cadeia nunca rejeita: o erro já é logado e as escritas seguintes andam.
    this.writeChain = next.catch(() => undefined)
    return this.writeChain
  }
}
