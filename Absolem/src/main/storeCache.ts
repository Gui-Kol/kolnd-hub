/**
 * Revisão do store: sobe a cada escrita que possa mudar o valor efetivo. É o
 * único sinal de invalidação — snapshot e cache por chave guardam a revisão em
 * que foram produzidos e só reaproveitam o valor enquanto ela não muda.
 *
 * Escritas de `chat`/`usage` incrementam a revisão no próprio `set` do
 * `BatchedStore`, antes do flush, para que o snapshot reflita o pendente.
 */
let storeRevision = 0

export function getStoreRevision(): number {
  return storeRevision
}

/** Invalida snapshot e caches por chave de uma vez. */
export function invalidateStoreCache(): void {
  storeRevision += 1
}

/**
 * Congela o valor (e os objetos/arrays aninhados) antes de guardar no cache.
 *
 * Um snapshot é lido por muitos módulos; devolver o mesmo objeto só é seguro se
 * ninguém puder mutá-lo. O congelamento profundo transforma uma mutação
 * acidental em erro imediato (módulos ESM são strict) em vez de corromper o
 * cache para as próximas leituras.
 */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested)
    }
  }
  return value
}
