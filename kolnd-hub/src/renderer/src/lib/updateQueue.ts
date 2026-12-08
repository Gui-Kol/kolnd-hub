// Fila sequencial de atualizações do winget — lógica pura, sem React/IPC.
//
// O renderer chama o IPC um app por vez e aguarda o resultado antes do próximo
// (o winget disputa locks de instalador/fonte). A ordem e o estado da fila
// vivem aqui; o componente só espelha os eventos em `setState`.
//
// Garantias (testadas em `updateQueue.test.ts`):
// - rejeição de `upgradeOne` vira erro do item e a fila continua;
// - `cancel()` engole a rejeição de `kill()` e marca o item em curso;
// - `run()` sempre devolve um resumo — a UI nunca fica presa em "rodando".

import type { WingetKillResult, WingetUpgradeResult } from '../types'

export type UpdateQueueItemStatus =
  'aguardando' | 'atualizando' | 'concluido' | 'erro' | 'cancelado'

export interface UpdateQueueItemState {
  status: UpdateQueueItemStatus
  exitCode?: number | null
  log?: string
}

export type UpdateQueueTone = 'ok' | 'warn' | 'error'

export interface UpdateQueueSummary {
  text: string
  tone: UpdateQueueTone
}

export interface UpdateQueueHandlers {
  /** Transição de estado de um item (`aguardando` → `atualizando` → desfecho). */
  onItemState: (id: string, state: UpdateQueueItemState) => void
  /** Quantos itens já terminaram, do total selecionado. */
  onProgress: (progress: { done: number; total: number }) => void
  /** Item encerrado: o componente remove a barra de progresso dele. */
  onItemSettled?: (id: string) => void
  /** Início real da fila (relógio injetável nos testes). */
  onStarted?: (startedAt: number) => void
}

export interface UpdateQueueDeps {
  upgradeOne: (id: string) => Promise<WingetUpgradeResult>
  /** Interrompe o processo em curso; best-effort. */
  kill: () => Promise<WingetKillResult>
  /** Relógio injetável para `startedAt`/`finishedAt` nos testes. */
  now?: () => number
}

export interface UpdateQueueResult {
  okCount: number
  errCount: number
  cancelledCount: number
  /** Cancelamento pedido (mesmo antes do primeiro item começar). */
  cancelled: boolean
  /** Estado final de cada item da fila (a UI mantém o estado ao vivo). */
  states: Record<string, UpdateQueueItemState>
  summary: UpdateQueueSummary
  startedAt: number
  finishedAt: number
}

export interface UpdateQueue {
  /**
   * Roda a fila em série. Devolve `null` sem tocar em nada quando já existe
   * uma fila rodando ou a lista está vazia; caso contrário, nunca rejeita.
   */
  run: (ids: readonly string[], handlers: UpdateQueueHandlers) => Promise<UpdateQueueResult | null>
  /** Pede o cancelamento e tenta matar o processo em curso (nunca rejeita). */
  cancel: () => Promise<void>
  isRunning: () => boolean
}

/** Resumo pt-BR no mesmo tom usado pelo banner de status da aba. */
function buildSummary(okCount: number, errCount: number, cancelled: boolean): UpdateQueueSummary {
  if (cancelled) {
    return {
      text: `${okCount} concluída(s)${
        errCount > 0 ? `, ${errCount} com erro` : ''
      } — atualização cancelada`,
      tone: 'warn'
    }
  }
  if (errCount > 0) {
    return {
      text: `${okCount} concluída(s), ${errCount} com erro`,
      tone: okCount > 0 ? 'warn' : 'error'
    }
  }
  return { text: `${okCount} atualização(ões) concluída(s)`, tone: 'ok' }
}

/** Mensagem curta para uma rejeição inesperada do IPC. */
function rejectionResult(error: unknown): WingetUpgradeResult {
  return {
    ok: false,
    exitCode: null,
    log: error instanceof Error ? error.message : String(error)
  }
}

export function createUpdateQueue(deps: UpdateQueueDeps): UpdateQueue {
  const now = deps.now ?? ((): number => Date.now())
  let running = false
  let cancelled = false

  const isRunning = (): boolean => running

  const cancel = async (): Promise<void> => {
    if (!running) return
    cancelled = true
    try {
      await deps.kill()
    } catch {
      // Best-effort: a fila ainda para no próximo item; o processo é encerrado
      // pelo main quando possível e o item em curso vira "cancelado".
    }
  }

  const run = async (
    ids: readonly string[],
    handlers: UpdateQueueHandlers
  ): Promise<UpdateQueueResult | null> => {
    if (running) return null
    const queue = ids.filter((id, index) => id.length > 0 && ids.indexOf(id) === index)
    if (queue.length === 0) return null

    running = true
    cancelled = false
    const startedAt = now()
    const states: Record<string, UpdateQueueItemState> = {}
    for (const id of queue) states[id] = { status: 'aguardando' }

    // Um callback de UI (setState) não pode interromper a fila nem pular o
    // resumo final; os eventos são best-effort.
    const emitItemState = (id: string, state: UpdateQueueItemState): void => {
      try {
        handlers.onItemState(id, state)
      } catch {
        // A fila segue; o próximo evento corrige a UI.
      }
    }
    const emitProgress = (done: number, total: number): void => {
      try {
        handlers.onProgress({ done, total })
      } catch {
        // Idem: progresso é só exibição.
      }
    }
    const emitSettled = (id: string): void => {
      try {
        handlers.onItemSettled?.(id)
      } catch {
        // Idem.
      }
    }

    try {
      handlers.onStarted?.(startedAt)
    } catch {
      // Idem.
    }

    let done = 0
    let okCount = 0
    let errCount = 0
    let cancelledCount = 0

    try {
      for (const id of queue) {
        if (cancelled) break // cancelado antes de começar: os demais ficam pendentes
        states[id] = { status: 'atualizando' }
        emitItemState(id, states[id])

        let result: WingetUpgradeResult
        try {
          result = await deps.upgradeOne(id)
        } catch (error) {
          // Rejeição de IPC não pode travar a fila: vira erro do item e segue.
          result = rejectionResult(error)
        }

        done += 1
        emitSettled(id)

        if (cancelled) {
          // O item em curso foi interrompido pelo usuário: marca como cancelado.
          cancelledCount += 1
          states[id] = { status: 'cancelado', exitCode: result.exitCode, log: result.log }
          emitItemState(id, states[id])
          emitProgress(done, queue.length)
          break
        }

        if (result.ok) okCount += 1
        else errCount += 1 // erro por item não aborta a fila — prossegue
        states[id] = {
          status: result.ok ? 'concluido' : 'erro',
          exitCode: result.exitCode,
          log: result.log
        }
        emitItemState(id, states[id])
        emitProgress(done, queue.length)
      }
    } finally {
      // Sempre libera a fila: a UI nunca fica presa em "rodando".
      running = false
    }

    const finishedAt = now()
    return {
      okCount,
      errCount,
      cancelledCount,
      cancelled,
      states,
      summary: buildSummary(okCount, errCount, cancelled),
      startedAt,
      finishedAt
    }
  }

  return { run, cancel, isRunning }
}
