import { describe, expect, it, vi } from 'vitest'
import {
  createUpdateQueue,
  type UpdateQueueHandlers,
  type UpdateQueueItemState
} from './updateQueue'

/**
 * Testes da fila pura: sem React e sem Electron. `upgradeOne` e `kill` são
 * injetados, então cada cenário — inclusive IPC que rejeita — roda isolado.
 */

interface Collected {
  handlers: UpdateQueueHandlers
  states: Array<[string, UpdateQueueItemState]>
  progress: Array<{ done: number; total: number }>
  settled: string[]
  startedAt: number | null
}

function collect(): Collected {
  const collected: Collected = {
    handlers: {
      onItemState: (id, state) => collected.states.push([id, state]),
      onProgress: (progress) => collected.progress.push(progress),
      onItemSettled: (id) => collected.settled.push(id),
      onStarted: (startedAt) => {
        collected.startedAt = startedAt
      }
    },
    states: [],
    progress: [],
    settled: [],
    startedAt: null
  }
  return collected
}

function okResult(id: string, exitCode = 0): { ok: boolean; exitCode: number; log: string } {
  return { ok: true, exitCode, log: `${id} concluído` }
}

function failResult(id: string, exitCode = 1): { ok: boolean; exitCode: number; log: string } {
  return { ok: false, exitCode, log: `${id} falhou` }
}

describe('createUpdateQueue', () => {
  it('roda em série e resume todos os sucessos', async () => {
    const calls: string[] = []
    const upgradeOne = vi.fn(async (id: string) => {
      calls.push(id)
      return okResult(id)
    })
    const queue = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true })),
      now: () => 1000
    })
    const collected = collect()

    const result = await queue.run(['a', 'b', 'c'], collected.handlers)

    expect(result).not.toBeNull()
    expect(calls).toEqual(['a', 'b', 'c'])
    expect(result?.okCount).toBe(3)
    expect(result?.errCount).toBe(0)
    expect(result?.cancelledCount).toBe(0)
    expect(result?.cancelled).toBe(false)
    expect(result?.summary).toEqual({
      text: '3 atualização(ões) concluída(s)',
      tone: 'ok'
    })
    expect(result?.states).toEqual({
      a: { status: 'concluido', exitCode: 0, log: 'a concluído' },
      b: { status: 'concluido', exitCode: 0, log: 'b concluído' },
      c: { status: 'concluido', exitCode: 0, log: 'c concluído' }
    })
    expect(collected.startedAt).toBe(1000)
    expect(result?.startedAt).toBe(1000)
    expect(result?.finishedAt).toBe(1000)
    expect(collected.progress).toEqual([
      { done: 1, total: 3 },
      { done: 2, total: 3 },
      { done: 3, total: 3 }
    ])
    expect(collected.settled).toEqual(['a', 'b', 'c'])
    expect(queue.isRunning()).toBe(false)
  })

  it('erro no meio não aborta a fila: marca o item e continua', async () => {
    const calls: string[] = []
    const upgradeOne = vi.fn(async (id: string) => {
      calls.push(id)
      return id === 'b' ? failResult(id, 2) : okResult(id)
    })
    const queue = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true }))
    })
    const collected = collect()

    const result = await queue.run(['a', 'b', 'c'], collected.handlers)

    expect(calls).toEqual(['a', 'b', 'c'])
    expect(result?.okCount).toBe(2)
    expect(result?.errCount).toBe(1)
    expect(result?.summary).toEqual({ text: '2 concluída(s), 1 com erro', tone: 'warn' })
    expect(result?.states.b).toEqual({ status: 'erro', exitCode: 2, log: 'b falhou' })
    expect(result?.states.c.status).toBe('concluido')
    expect(queue.isRunning()).toBe(false)
  })

  it('falha em todos os itens vira resumo de erro', async () => {
    const upgradeOne = vi.fn(async (id: string) => failResult(id, 1))
    const queue = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true }))
    })
    const collected = collect()

    const result = await queue.run(['a', 'b'], collected.handlers)

    expect(result?.okCount).toBe(0)
    expect(result?.errCount).toBe(2)
    expect(result?.summary).toEqual({ text: '0 concluída(s), 2 com erro', tone: 'error' })
    expect(result?.states.a.status).toBe('erro')
    expect(result?.states.b.status).toBe('erro')
  })

  it('rejeição do IPC vira erro do item e a fila segue', async () => {
    const upgradeOne = vi.fn(async (id: string) => {
      if (id === 'b') throw new Error('canal IPC caiu')
      return okResult(id)
    })
    const queue = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true }))
    })
    const collected = collect()

    const result = await queue.run(['a', 'b', 'c'], collected.handlers)

    expect(result).not.toBeNull()
    expect(result?.okCount).toBe(2)
    expect(result?.errCount).toBe(1)
    expect(result?.states.b).toEqual({
      status: 'erro',
      exitCode: null,
      log: 'canal IPC caiu'
    })
    expect(result?.states.c.status).toBe('concluido')
    expect(result?.summary.tone).toBe('warn')
    expect(queue.isRunning()).toBe(false)
  })

  it('cancelamento mata o processo (mesmo com kill rejeitando) e para no item em curso', async () => {
    const kill = vi.fn(async () => {
      throw new Error('kill indisponível')
    })
    const upgradeOne = vi.fn(async (id: string) => {
      // O usuário cancela enquanto o primeiro item está em execução.
      if (id === 'a') await queue.cancel()
      return okResult(id)
    })
    const queue = createUpdateQueue({ upgradeOne, kill })
    const collected = collect()

    const result = await queue.run(['a', 'b', 'c'], collected.handlers)

    expect(kill).toHaveBeenCalledTimes(1)
    expect(upgradeOne).toHaveBeenCalledTimes(1)
    expect(result?.cancelled).toBe(true)
    expect(result?.cancelledCount).toBe(1)
    expect(result?.okCount).toBe(0)
    expect(result?.summary).toEqual({
      text: '0 concluída(s) — atualização cancelada',
      tone: 'warn'
    })
    expect(result?.states.a.status).toBe('cancelado')
    expect(result?.states.b).toEqual({ status: 'aguardando' })
    expect(collected.progress).toEqual([{ done: 1, total: 3 }])
    expect(queue.isRunning()).toBe(false)
  })

  it('cancelar depois do primeiro item não deixa estado preso', async () => {
    const queueRef: { current: ReturnType<typeof createUpdateQueue> | null } = { current: null }
    const upgradeOne = vi.fn(async (id: string) => {
      if (id === 'a') await queueRef.current?.cancel()
      return okResult(id)
    })
    queueRef.current = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true }))
    })
    const collected = collect()

    const result = await queueRef.current.run(['a', 'b'], collected.handlers)

    expect(result?.cancelledCount).toBe(1)
    expect(result?.states.a.status).toBe('cancelado')
    expect(queueRef.current.isRunning()).toBe(false)
  })

  it('não roda de novo em paralelo nem com lista vazia', async () => {
    const upgradeOne = vi.fn(async (id: string) => okResult(id))
    const queue = createUpdateQueue({
      upgradeOne,
      kill: vi.fn(async () => ({ ok: true }))
    })

    expect(await queue.run([], collect().handlers)).toBeNull()

    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    upgradeOne.mockImplementationOnce(async (id: string) => {
      await gate
      return okResult(id)
    })

    const first = queue.run(['a'], collect().handlers)
    expect(queue.isRunning()).toBe(true)
    expect(await queue.run(['b'], collect().handlers)).toBeNull()

    release?.()
    await first
    expect(upgradeOne).toHaveBeenCalledTimes(1)
    expect(queue.isRunning()).toBe(false)
  })
})
