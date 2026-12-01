import Store from 'electron-store'
import { logger } from './logger'
import { type AbsolemConfig, type Routine, type StoreKey } from '../shared/config'
import { CONFIG_KEYS } from '../shared/configSchema'
import {
  DEFAULT_FACTORIES,
  defaultAbsolemConfig,
  isStoreKey,
  normalizeAbsolemConfig,
  normalizeRoutinesConfig,
  normalizeStoreValue,
  schema,
  type StoreLike
} from './storeConfig'
import { STORE_MIGRATIONS } from './storeMigrations'
import { BatchedStore } from './storeBatch'
import { deepFreeze, getStoreRevision, invalidateStoreCache } from './storeCache'
import { STORE_SCHEMA_VERSION } from '../shared/configSchema'

export * from './storeConfig'
export * from './storeMigrations'
export * from './storeBatch'
export { normalizeOverlayConfig } from '../shared/overlay'
export { STORE_SCHEMA_VERSION }

/**
 * Store persistente do Absolem (`%APPDATA%\absolem\config.json`).
 *
 * Este arquivo é a fachada: normalizadores/defaults/schema em `storeConfig`,
 * migrações em `storeMigrations`, gravação adiada em `storeBatch` e a revisão
 * de cache em `storeCache`. Aqui ficam a abertura do electron-store, o
 * singleton loteado e as leituras/escritas normalizadas.
 */

/** Store em memória: fallback quando o config.json está corrompido/inacessível. */
export function createMemoryStore(): StoreLike {
  const data = new Map<string, unknown>()
  return {
    get<T>(key: string, defaultValue: T): T {
      return data.has(key) ? (data.get(key) as T) : defaultValue
    },
    set(key: string, value: unknown): void {
      data.set(key, value)
    },
    delete(key: string): void {
      data.delete(key)
    }
  }
}

export interface CreatedStore {
  store: StoreLike
  persistent: boolean
  /**
   * Grava várias chaves numa única reescrita do arquivo. O electron-store
   * aceita `set(object)` e chama `_write` uma vez só, o que evita duas
   * reescritas quando `chat` e `usage` vencem no mesmo lote.
   */
  writeMany?: (entries: Record<string, unknown>) => void
}

/**
 * electron-store 8 aceita `projectVersion` em runtime (index.js lê a opção),
 * mas a tipagem da v8 o remove de `Options` (o `conf` usa a versão do app).
 * A interseção mantém a versão do schema explícita sem `any`.
 */
type AbsolemStoreOptions = Store.Options<AbsolemConfig> & { projectVersion: string }

/**
 * Abre o config.json. Falha vira store em memória e log `store`; o app nunca
 * deixa de abrir por causa da configuração.
 *
 * Separar `chat`/`usage` em arquivos próprios foi considerado e descartado
 * nesta onda: o schema, as migrações e o `projectVersion` são de um arquivo só,
 * e um segundo electron-store exigiria migrar dados existentes, replicar o
 * fallback para memória e lidar com dois arquivos corrompidos de forma
 * independente. O lote abaixo já elimina a maior parte da amplificação sem
 * arriscar o formato persistido.
 */
export function createAbsolemStore(): CreatedStore {
  try {
    const options: AbsolemStoreOptions = {
      name: 'config',
      projectVersion: STORE_SCHEMA_VERSION,
      schema,
      migrations: STORE_MIGRATIONS
    }
    const store = new Store<AbsolemConfig>(options)
    return {
      store,
      persistent: true,
      writeMany: (entries) => store.set(entries as Partial<AbsolemConfig>)
    }
  } catch (err) {
    logger.error(
      'store',
      'config.json inválido ou inacessível; usando store em memória (não persistente):',
      err
    )
    const memory = createMemoryStore()
    return {
      store: memory,
      persistent: false,
      writeMany: (entries) => {
        for (const [key, value] of Object.entries(entries)) memory.set(key, value)
      }
    }
  }
}

const created = createAbsolemStore()
const batched = new BatchedStore(created.store, created.writeMany, invalidateStoreCache)
const store: StoreLike = batched

let snapshotCache: { revision: number; value: AbsolemConfig } | null = null
const keyCache = new Map<StoreKey, { revision: number; value: AbsolemConfig[StoreKey] }>()

/** `true` quando o config.json foi aberto; `false` no fallback em memória. */
export function isStoreAvailable(): boolean {
  return created.persistent
}

/**
 * Grava no disco todas as escritas adiadas de `chat`/`usage`.
 *
 * Deve ser chamado no `before-quit` (e antes de qualquer leitura externa ao
 * processo) para não perder o último turno. É seguro chamar várias vezes ou em
 * paralelo: o que já foi gravado vira no-op.
 */
export function flushStore(): Promise<void> {
  return batched.flush()
}

/**
 * Acesso `get`/`set` para módulos que persistem coleções próprias
 * (`usage`/`chat`). O snapshot normalizado continua sendo o caminho do IPC.
 *
 * As chaves quentes (`chat`/`usage`) passam pela gravação adiada; as demais
 * seguem direto para o disco. `flushStore()` força o que estiver pendente.
 */
export function getPersistentStore(): StoreLike {
  return store
}

/** Default de uma chave isolada, sem montar/normalizar o snapshot inteiro. */
function defaultStoreValue(key: StoreKey): AbsolemConfig[StoreKey] {
  return DEFAULT_FACTORIES[key]()
}

/** Lê o valor bruto de todas as chaves; o default já é o normalizador de `undefined`. */
function readRawStoreConfig(): Record<keyof AbsolemConfig, unknown> {
  const raw: Record<string, unknown> = {}
  for (const key of CONFIG_KEYS) raw[key] = store.get(key, DEFAULT_FACTORIES[key]())
  return raw
}

/**
 * Lê e normaliza todas as chaves. Nunca lança.
 *
 * O resultado fica em cache enquanto a revisão não muda: chamadas repetidas
 * devolvem a MESMA referência (congelada em profundidade). Escrever em qualquer
 * chave — inclusive `chat`/`usage` pendentes no `BatchedStore` — incrementa a
 * revisão e força uma nova normalização na chamada seguinte.
 */
export function getStoreSnapshot(): AbsolemConfig {
  const revision = getStoreRevision()
  if (snapshotCache && snapshotCache.revision === revision) {
    return snapshotCache.value
  }
  try {
    const value = deepFreeze(normalizeAbsolemConfig(readRawStoreConfig()))
    snapshotCache = { revision, value }
    return value
  } catch (err) {
    logger.error('store', 'Falha ao ler config.json; usando defaults em memória:', err)
    // Sem cache: se a leitura falhou, a próxima tentativa deve tentar de novo.
    return deepFreeze(defaultAbsolemConfig())
  }
}

/**
 * Lê uma chave já normalizada, normalizando SOMENTE ela.
 *
 * O valor fica em cache por chave, invalidado pela mesma revisão do snapshot.
 * Devolve o mesmo objeto congelado enquanto nada for escrito.
 */
export function getStoreValue(key: StoreKey): AbsolemConfig[StoreKey] {
  const revision = getStoreRevision()
  const cached = keyCache.get(key)
  if (cached && cached.revision === revision) return cached.value
  try {
    const value = deepFreeze(normalizeStoreValue(key, store.get(key, defaultStoreValue(key))))
    keyCache.set(key, { revision, value })
    return value
  } catch (err) {
    logger.error('store', `Falha ao ler a chave ${key}; usando o default:`, err)
    // Sem cache: uma falha de leitura não vira valor "efetivo" até a próxima.
    return deepFreeze(defaultStoreValue(key))
  }
}

/**
 * Persiste a lista de rotinas. `routines` é uma coleção própria e não passa
 * pelo IPC genérico do store (`STORE_KEYS`), então tem um setter dedicado que
 * normaliza ids/horários e descarta entradas inválidas antes de gravar.
 */
export function setRoutines(next: Routine[]): { success: boolean; error?: string } {
  try {
    store.set('routines', normalizeRoutinesConfig(next))
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', 'Falha ao salvar as rotinas:', message)
    return { success: false, error: message }
  }
}

/** Normaliza e persiste uma chave. Valor inválido nunca derruba o app. */
export function setStoreValue(key: StoreKey, value: unknown): { success: boolean; error?: string } {
  if (!isStoreKey(key)) {
    return { success: false, error: 'Chave de configuração desconhecida.' }
  }
  try {
    store.set(key, normalizeStoreValue(key, value))
    return { success: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logger.error('store', `Falha ao salvar a chave ${key}:`, message)
    return { success: false, error: message }
  }
}
