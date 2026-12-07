import { describe, expect, it } from 'vitest'
import { createSaudeFontesLoader, type SaudeFonteResult } from './saudeFontes'

type Fonte = 'discos' | 'ram'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/** Timers controlados à mão: o teste decide quando um timeout vence. */
function schedulerFake(): {
  schedule: (callback: () => void, ms: number) => number
  cancel: (handle: unknown) => void
  runAll: () => void
} {
  let nextId = 1
  const timers = new Map<number, () => void>()

  return {
    schedule: (callback, _ms) => {
      const id = nextId++
      timers.set(id, callback)
      return id
    },
    cancel: (handle) => {
      timers.delete(handle as number)
    },
    runAll: () => {
      const pending = [...timers.values()]
      timers.clear()
      for (const callback of pending) callback()
    }
  }
}

function criarLoader(scheduler: ReturnType<typeof schedulerFake>): {
  loader: ReturnType<typeof createSaudeFontesLoader<Fonte>>
  applied: Array<{ id: Fonte; result: SaudeFonteResult }>
} {
  const applied: Array<{ id: Fonte; result: SaudeFonteResult }> = []
  const loader = createSaudeFontesLoader<Fonte>({
    timeoutMs: 1000,
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    onResult: (id, result) => applied.push({ id, result })
  })
  return { loader, applied }
}

describe('createSaudeFontesLoader', () => {
  it('ignora a resposta da rodada anterior e aplica só a mais recente da fonte', async () => {
    const scheduler = schedulerFake()
    const { loader, applied } = criarLoader(scheduler)
    const antiga = deferred<string>()
    const nova = deferred<string>()

    const primeira = loader.load('discos', () => antiga.promise)
    const segunda = loader.load('discos', () => nova.promise)

    nova.resolve('nova')
    await segunda
    antiga.resolve('antiga')
    await primeira

    expect(applied).toEqual([{ id: 'discos', result: { ok: true, data: 'nova' } }])
  })

  it('marca erro no timeout e não aplica uma resposta tardia', async () => {
    const scheduler = schedulerFake()
    const { loader, applied } = criarLoader(scheduler)
    const tarde = deferred<string>()

    const leitura = loader.load('ram', () => tarde.promise)
    scheduler.runAll()
    await leitura

    expect(applied).toEqual([{ id: 'ram', result: { ok: false } }])

    tarde.resolve('tarde')
    await Promise.resolve()
    await Promise.resolve()

    expect(applied).toEqual([{ id: 'ram', result: { ok: false } }])
  })

  it('impede qualquer aplicação depois de dispose()', async () => {
    const scheduler = schedulerFake()
    const { loader, applied } = criarLoader(scheduler)
    const pendente = deferred<string>()

    const leitura = loader.load('discos', () => pendente.promise)
    loader.dispose()
    pendente.resolve('tardia')
    await leitura

    // Nem leituras novas iniciadas após o descarte podem aplicar.
    await loader.load('ram', () => Promise.resolve('nova'))

    expect(applied).toEqual([])
  })

  it('mantém as fontes independentes: a geração é por fonte, não global', async () => {
    const scheduler = schedulerFake()
    const { loader, applied } = criarLoader(scheduler)
    const discosAntigo = deferred<string>()
    const discosNovo = deferred<string>()
    const ram = deferred<string>()

    const pDiscosAntigo = loader.load('discos', () => discosAntigo.promise)
    const pRam = loader.load('ram', () => ram.promise)
    const pDiscosNovo = loader.load('discos', () => discosNovo.promise)

    ram.resolve('ram')
    await pRam
    discosAntigo.resolve('antigo')
    await pDiscosAntigo
    discosNovo.resolve('novo')
    await pDiscosNovo

    expect(applied).toEqual([
      { id: 'ram', result: { ok: true, data: 'ram' } },
      { id: 'discos', result: { ok: true, data: 'novo' } }
    ])
  })
})
