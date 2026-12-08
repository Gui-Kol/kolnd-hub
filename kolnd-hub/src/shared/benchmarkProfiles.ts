// Perfis de benchmark (Games, IA local e Geral) e pontuação final 0–1000.
//
// FRONTEIRA: módulo puro, compartilhado por main, preload e renderer. Nada de
// DOM nem de persistência aqui. As notas de CPU (`single`/`multi`/`ratio`) e a
// nota de GPU (`gpu.score`) NÃO mudam: os perfis apenas as combinam em uma
// pontuação final indicativa, derivada da mesma execução.
//
// Cada componente é normalizado pela referência do próprio componente:
// `clamp(valor / referência, 0, 1) × 1000`. Valor ausente/≤ 0 é **faltante** e
// não entra na média — o perfil é renormalizado pela soma dos pesos presentes,
// então uma GPU não medida (ou memória/crypto ausentes) não derruba a nota.
//
// As referências são indicativas e calibradas para a máquina de referência
// (Ryzen 7 5700X): `single` e `multi` já são notas da escala Kolnd (~600 e
// ~5.000), enquanto memória/crypto usam MOps/s das cargas e a GPU usa a nota
// 0–10.000 da feature 08 (3.000 pontos de GPU ≈ 1.000 no perfil).

/** Perfis exibidos na interface. `geral` combina `games` e `ia`. */
export type BenchmarkProfileId = 'games' | 'ia' | 'geral'

/** Componentes que entram na pontuação dos perfis. */
export type BenchmarkComponentId = 'single' | 'multi' | 'memory' | 'crypto' | 'gpu'

/** Resultado dos três perfis + componentes normalizados e faltantes. */
export interface BenchmarkProfiles {
  /** Perfil Games (0–1000). */
  games: number
  /** Perfil IA local (0–1000). */
  ia: number
  /** Média simples de Games e IA (0–1000). */
  geral: number
  /** Nota normalizada de cada componente; `null` quando faltante. */
  components: Record<BenchmarkComponentId, number | null>
  /** Componentes faltantes, na ordem canônica (`single`…`gpu`). */
  missing: string[]
}

/** Entrada mínima: o que `runBenchmark` já monta ao final da execução. */
export interface BenchmarkProfilesInput {
  single: number
  multi: number
  tests: ReadonlyArray<{ id: string; multi: number }>
  gpu?: { score: number } | null
}

/**
 * Referência de 1.000 pontos por componente (indicativas). `memory`/`crypto`
 * estão em MOps/s (`tests[].multi`); `single`/`multi` são as notas da escala
 * Kolnd; `gpu` é a nota da feature 08 (0–10.000).
 */
export const PROFILE_REFERENCES: Readonly<Record<BenchmarkComponentId, number>> = {
  single: 600,
  multi: 5000,
  memory: 1000,
  crypto: 1000,
  gpu: 3000
}

type ProfileWeights = Readonly<Partial<Record<BenchmarkComponentId, number>>>

/**
 * Pesos dos perfis Games e IA local (cada um soma 1). Games prioriza a GPU e
 * o single-thread; IA local prioriza multi-thread, memória e crypto (AES/SHA).
 */
export const PROFILE_WEIGHTS: Readonly<Record<'games' | 'ia', ProfileWeights>> = {
  games: { single: 0.3, multi: 0.15, memory: 0.1, gpu: 0.45 },
  ia: { multi: 0.35, memory: 0.25, crypto: 0.15, gpu: 0.15, single: 0.1 }
}

/** Perfis válidos (whitelist de IPC e do histórico). */
export const BENCHMARK_PROFILE_IDS = ['games', 'ia', 'geral'] as const

/** `true` quando o valor é um id de perfil conhecido. */
export function isBenchmarkProfileId(value: unknown): value is BenchmarkProfileId {
  return value === 'games' || value === 'ia' || value === 'geral'
}

/** Ordem canônica dos componentes — também a ordem de `missing`. */
const COMPONENT_ORDER: readonly BenchmarkComponentId[] = [
  'single',
  'multi',
  'memory',
  'crypto',
  'gpu'
]

const MAX_MISSING_ITEM = 40

/** Arredonda e limita uma nota em 0–1000; entrada inválida → 0. */
function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.min(1000, Math.max(0, value)))
}

/** Normaliza um componente; valor ≤ 0/ausente → `null` (faltante). */
function normalizeComponent(value: number, reference: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null
  return Math.min(1, value / reference) * 1000
}

/** `.multi` de um teste pelo id; ausente/inválido → 0. */
function testMulti(tests: BenchmarkProfilesInput['tests'], id: string): number {
  const test = tests.find((item) => item.id === id)
  if (!test || !Number.isFinite(test.multi) || test.multi <= 0) return 0
  return test.multi
}

/**
 * Média das cargas AES e SHA (`.multi`). Se uma faltar, usa a outra; se ambas
 * faltarem, 0 (componente faltante depois da normalização).
 */
function cryptoValue(tests: BenchmarkProfilesInput['tests']): number {
  const values = ['aes', 'sha'].map((id) => testMulti(tests, id)).filter((value) => value > 0)
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/**
 * Média ponderada **renormalizada** pelos componentes presentes. Sem nenhum
 * peso presente a nota é 0 (nunca divide por zero).
 */
function weightedProfileScore(
  weights: ProfileWeights,
  components: BenchmarkProfiles['components']
): number {
  let totalWeight = 0
  let total = 0
  for (const id of COMPONENT_ORDER) {
    const weight = weights[id]
    if (!weight || weight <= 0) continue
    const value = components[id]
    if (value === null) continue
    total += weight * value
    totalWeight += weight
  }
  if (totalWeight <= 0) return 0
  return clampScore(total / totalWeight)
}

/**
 * Calcula os três perfis a partir de uma execução concluída. Puro e
 * determinístico: a UI pode recalcular a partir do histórico sem medir de novo.
 */
export function computeBenchmarkProfiles(input: BenchmarkProfilesInput): BenchmarkProfiles {
  const tests = Array.isArray(input.tests) ? input.tests : []
  const raw: Record<BenchmarkComponentId, number> = {
    single: Number.isFinite(input.single) ? input.single : 0,
    multi: Number.isFinite(input.multi) ? input.multi : 0,
    memory: testMulti(tests, 'memory'),
    crypto: cryptoValue(tests),
    gpu: input.gpu && Number.isFinite(input.gpu.score) ? input.gpu.score : 0
  }

  const components = {} as BenchmarkProfiles['components']
  const missing: string[] = []
  for (const id of COMPONENT_ORDER) {
    const value = normalizeComponent(raw[id], PROFILE_REFERENCES[id])
    components[id] = value
    if (value === null) missing.push(id)
  }

  const games = weightedProfileScore(PROFILE_WEIGHTS.games, components)
  const ia = weightedProfileScore(PROFILE_WEIGHTS.ia, components)
  return {
    games,
    ia,
    geral: clampScore((games + ia) / 2),
    components,
    missing
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Nota persistida: inteiro finito entre 0 e 1000; qualquer outro → null. */
function readProfileScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1000) {
    return null
  }
  return value
}

/** Componente persistido: `null` ou número finito entre 0 e 1000. */
function readComponentScore(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000) {
    return undefined
  }
  return value
}

/**
 * Valida/normaliza os perfis vindos do disco ou do IPC. Estrutura inválida →
 * `null`; o chamador descarta **só os perfis**, preservando a execução de CPU
 * (entradas antigas, gravadas antes da feature 09, simplesmente não têm o campo).
 */
export function normalizeBenchmarkProfiles(input: unknown): BenchmarkProfiles | null {
  if (!isRecord(input)) return null
  const games = readProfileScore(input.games)
  const ia = readProfileScore(input.ia)
  const geral = readProfileScore(input.geral)
  if (games === null || ia === null || geral === null) return null
  if (!isRecord(input.components)) return null

  const components = {} as BenchmarkProfiles['components']
  for (const id of COMPONENT_ORDER) {
    const value = readComponentScore(input.components[id])
    if (value === undefined) return null
    components[id] = value
  }

  if (!Array.isArray(input.missing)) return null
  const missing: string[] = []
  for (const item of input.missing) {
    if (typeof item !== 'string') return null
    const trimmed = item.trim().slice(0, MAX_MISSING_ITEM)
    if (trimmed) missing.push(trimmed)
  }

  return { games, ia, geral, components, missing }
}
