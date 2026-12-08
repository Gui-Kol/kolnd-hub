/** Resultado de uma leitura: sucesso com o dado bruto ou falha (erro/timeout). */
export type SaudeFonteResult = { ok: true; data: unknown } | { ok: false }

export interface SaudeFontesLoaderDeps<K extends string> {
  timeoutMs: number
  schedule: (callback: () => void, ms: number) => unknown
  cancel: (handle: unknown) => void
  onResult: (id: K, result: SaudeFonteResult) => void
  isActive?: () => boolean
}

export interface SaudeFontesLoader<K extends string> {
  load: (id: K, fetcher: () => Promise<unknown>) => Promise<void>
  loadAll: (map: Record<K, () => Promise<unknown>>) => Promise<void>
  dispose: () => void
}

/**
 * Coordena as leituras da Visão geral de Saúde sem React/DOM.
 *
 * A corrida que motivou este módulo: ao clicar "Atualizar" durante uma leitura,
 * a resposta antiga podia chegar depois e sobrescrever o resultado novo (ou
 * apagar o "carregando"). Por isso cada fonte tem uma geração própria e apenas
 * a requisição mais recente dela pode chamar `onResult`.
 */
export function createSaudeFontesLoader<K extends string>(
  deps: SaudeFontesLoaderDeps<K>
): SaudeFontesLoader<K> {
  const generations = new Map<K, number>()
  let ativo = true

  const podeAplicar = (): boolean => ativo && (deps.isActive ? deps.isActive() : true)

  const load = (id: K, fetcher: () => Promise<unknown>): Promise<void> => {
    if (!ativo) return Promise.resolve()

    // Geração por fonte (não global): atualizar uma fonte não invalida as outras.
    const generation = (generations.get(id) ?? 0) + 1
    generations.set(id, generation)

    return new Promise<void>((resolve) => {
      let settled = false

      const finish = (result: SaudeFonteResult): void => {
        if (settled) return
        settled = true
        // Só a requisição mais recente da fonte aplica; as antigas terminam em silêncio.
        if (generation === generations.get(id) && podeAplicar()) deps.onResult(id, result)
        resolve()
      }

      const timer = deps.schedule(() => finish({ ok: false }), deps.timeoutMs)

      let request: Promise<unknown>
      try {
        request = fetcher()
      } catch {
        // Fetcher que lança de forma síncrona vira erro do card, nunca valor inventado.
        deps.cancel(timer)
        finish({ ok: false })
        return
      }

      request.then(
        (data) => {
          // Resposta dentro do prazo cancela o timer para ele não marcar erro depois.
          deps.cancel(timer)
          finish({ ok: true, data })
        },
        () => {
          deps.cancel(timer)
          finish({ ok: false })
        }
      )
    })
  }

  const loadAll = (map: Record<K, () => Promise<unknown>>): Promise<void> => {
    const ids = Object.keys(map) as K[]
    return Promise.all(ids.map((id) => load(id, map[id]))).then(() => undefined)
  }

  const dispose = (): void => {
    ativo = false
    // Libera as gerações e garante que nenhum `onResult` rode após o desmonte.
    generations.clear()
  }

  return { load, loadAll, dispose }
}
