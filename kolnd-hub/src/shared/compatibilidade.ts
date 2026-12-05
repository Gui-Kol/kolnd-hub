// Compatibilidade de jogos — lógica pura da feature 12.
//
// FRONTEIRA: módulo puro, compartilhado pelo renderer e pelos testes. Nada de
// DOM, IPC, rede ou persistência aqui. A base de requisitos é local e os tiers
// de CPU/GPU são INDICATIVOS: servem para uma recomendação aproximada, não
// substituem os requisitos oficiais do jogo nem medem FPS.
//
// Os tiers vão de 1 (muito antigo/entrada) a 10 (topo de linha) e são derivados
// de palavras-chave do modelo — um modelo desconhecido devolve `null` em vez de
// um palpite, para o resultado nunca inventar hardware.

/** Requisito de CPU: tier indicativo + núcleos mínimos. */
export interface RequisitoCpu {
  tier: number
  cores: number
}

/** Requisito de GPU: tier indicativo + VRAM mínima em GB. */
export interface RequisitoGpu {
  tier: number
  vramGb: number
}

/** Requisitos completos de um jogo (mínimos ou recomendados). */
export interface RequisitosJogo {
  cpu: RequisitoCpu
  gpu: RequisitoGpu
  ramGb: number
  storageGb: number
}

/** Entrada curada da base local. */
export interface JogoRequisitos {
  id: string
  nome: string
  aliases: string[]
  minimo: RequisitosJogo
  recomendado: RequisitosJogo
}

/** Formato versionado da base local embutida. */
export interface JogosRequisitosDb {
  version: number
  jogos: JogoRequisitos[]
}

/** Hardware real lido do PC; campos ausentes são tratados como desconhecidos. */
export interface CompatibilidadeHardware {
  cpuModel?: string | null
  cpuCores?: number | null
  gpuModel?: string | null
  vramGb?: number | null
  ramGb?: number | null
  storageGb?: number | null
}

export type CompatibilityLevel = 'nao-roda' | 'minimo' | 'recomendado' | 'ultra'

export type CompatibilityBottleneck = 'cpu' | 'gpu' | 'vram' | 'ram' | 'storage' | null

export type CompatibilityComponentId = Exclude<CompatibilityBottleneck, null>

/** Linha da tabela requisitos × hardware. `null` em `meets*` = desconhecido. */
export interface CompatibilityComponent {
  id: CompatibilityComponentId
  label: string
  min: string
  recommended: string
  actual: string
  meetsMin: boolean | null
  meetsRecommended: boolean | null
  unknown: boolean
}

export interface CompatibilityResult {
  level: CompatibilityLevel
  preset: string
  bottleneck: CompatibilityBottleneck
  components: CompatibilityComponent[]
  /**
   * `true` quando faltou hardware para confirmar o nível. O `level` fica
   * conservador (nunca acima do que dá para comprovar) e a UI deve avisar.
   */
  indeterminate: boolean
}

/** Presets exibidos para cada nível. */
export const COMPATIBILITY_PRESETS: Readonly<Record<CompatibilityLevel, string>> = {
  'nao-roda': '—',
  minimo: '720p baixo',
  recomendado: '1080p médio',
  ultra: '1440p alto'
}

/** Ordem canônica dos componentes (também define o desempate do gargalo). */
const COMPONENT_ORDER: readonly CompatibilityComponentId[] = [
  'cpu',
  'gpu',
  'vram',
  'ram',
  'storage'
]

/** Texto comparável: sem acentos, minúsculo, sem ™/®/© e com espaços colapsados. */
export function normalizeGameName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[™®©]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/** Normaliza o nome de um modelo de hardware (mesma limpeza, sem pontuação). */
function normalizeModelName(value: string | null | undefined): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/** Todos os nomes comparáveis de um jogo (nome oficial + aliases). */
function gameNames(game: JogoRequisitos): string[] {
  return [normalizeGameName(game.nome), ...game.aliases.map(normalizeGameName)].filter(Boolean)
}

/** Todos os tokens da consulta aparecem no candidato (evita match por 1 letra). */
function containsAllTokens(query: string, candidate: string): boolean {
  const queryTokens = query.split(' ').filter(Boolean)
  if (queryTokens.length < 2) return false
  const candidateTokens = new Set(candidate.split(' ').filter(Boolean))
  return queryTokens.every((token) => candidateTokens.has(token))
}

/** `true` quando o candidato contém a consulta ou todos os tokens dela. */
function containsQuery(candidate: string, query: string): boolean {
  return candidate.includes(query) || containsAllTokens(query, candidate)
}

interface RankedGame {
  game: JogoRequisitos
  rank: number
  distance: number
}

function rankGame(game: JogoRequisitos, query: string): RankedGame | null {
  const names = gameNames(game)
  if (names.length === 0) return null
  const name = names[0]

  // 0 = nome exato; 1 = alias exato; 2 = nome/alias contém a consulta.
  if (name === query) return { game, rank: 0, distance: 0 }
  if (names.slice(1).includes(query)) {
    return { game, rank: 1, distance: Math.abs(name.length - query.length) }
  }
  if (names.some((candidate) => containsQuery(candidate, query))) {
    return { game, rank: 2, distance: Math.abs(name.length - query.length) }
  }
  return null
}

/**
 * Busca jogos na base local. Prioriza nome exato, depois alias exato e por fim
 * "contém"; no empate vence o nome mais próximo em comprimento e, por último,
 * a ordem alfabética. Devolve no máximo 3 candidatos (ou [] sem consulta/base).
 */
export function matchGames(
  query: string,
  db: JogosRequisitosDb | readonly JogoRequisitos[]
): JogoRequisitos[] {
  const normalized = normalizeGameName(query)
  if (!normalized) return []
  const games: readonly JogoRequisitos[] = Array.isArray(db) ? db : (db as JogosRequisitosDb).jogos
  if (!Array.isArray(games) || games.length === 0) return []

  const ranked: RankedGame[] = []
  for (const game of games) {
    const match = rankGame(game, normalized)
    if (match) ranked.push(match)
  }

  ranked.sort(
    (a, b) =>
      a.rank - b.rank || a.distance - b.distance || a.game.nome.localeCompare(b.game.nome, 'pt-BR')
  )
  return ranked.slice(0, 3).map((item) => item.game)
}

/** Tabela de tiers de GPU por palavra-chave (ordem: mais específico primeiro). */
const GPU_TIERS: ReadonlyArray<readonly [string, number]> = [
  // NVIDIA RTX 50
  ['rtx 5090', 10],
  ['rtx 5080', 9],
  ['rtx 5070 ti', 9],
  ['rtx 5070', 8],
  ['rtx 5060 ti', 7],
  ['rtx 5060', 6],
  // NVIDIA RTX 40
  ['rtx 4090', 10],
  ['rtx 4080', 9],
  ['rtx 4070 ti', 8],
  ['rtx 4070', 8],
  ['rtx 4060 ti', 7],
  ['rtx 4060', 6],
  // NVIDIA RTX 30
  ['rtx 3090', 9],
  ['rtx 3080 ti', 9],
  ['rtx 3080', 8],
  ['rtx 3070 ti', 8],
  ['rtx 3070', 7],
  ['rtx 3060 ti', 7],
  ['rtx 3060', 6],
  ['rtx 3050', 4],
  // NVIDIA RTX 20
  ['rtx 2080 ti', 7],
  ['rtx 2080', 7],
  ['rtx 2070', 6],
  ['rtx 2060', 5],
  // NVIDIA GTX
  ['gtx 1080 ti', 6],
  ['gtx 1080', 5],
  ['gtx 1070 ti', 5],
  ['gtx 1070', 5],
  ['gtx 1060', 4],
  ['gtx 1650', 3],
  ['gtx 1050', 2],
  ['gt 1030', 1],
  ['gtx 970', 3],
  ['gtx 960', 2],
  // AMD RX 7000
  ['rx 7900 xtx', 9],
  ['rx 7900 xt', 9],
  ['rx 7800 xt', 8],
  ['rx 7700 xt', 7],
  ['rx 7600', 6],
  // AMD RX 6000
  ['rx 6950 xt', 9],
  ['rx 6900 xt', 8],
  ['rx 6800 xt', 8],
  ['rx 6800', 7],
  ['rx 6700 xt', 7],
  ['rx 6600 xt', 6],
  ['rx 6600', 5],
  ['rx 6500 xt', 4],
  // AMD RX 5000/500
  ['rx 5700 xt', 5],
  ['rx 580', 3],
  ['rx 570', 2],
  // AMD integradas
  ['radeon 780m', 3],
  ['radeon 680m', 2],
  ['vega 8', 1],
  ['radeon graphics', 1],
  // Intel Arc / integradas
  ['arc a770', 6],
  ['arc a750', 5],
  ['arc a580', 5],
  ['arc a380', 4],
  ['intel arc', 4],
  ['iris xe', 2],
  ['iris plus', 1],
  ['uhd graphics', 1],
  ['hd graphics', 1]
]

/** Tier indicativo de GPU (1–10); modelo desconhecido → `null`. */
export function gpuTier(model: string | null | undefined): number | null {
  const text = normalizeModelName(model)
  if (!text) return null
  for (const [keyword, tier] of GPU_TIERS) {
    if (text.includes(keyword)) return tier
  }
  return null
}

function clampTier(value: number): number {
  return Math.min(10, Math.max(1, value))
}

/** Tier indicativo de CPU Intel Core pela família + geração do número. */
function intelCoreTier(text: string): number | null {
  const match = text.match(/\bi([3579])[-\s]?(\d{4,5})(?![0-9])/)
  if (!match) {
    if (text.includes('core i9')) return 9
    if (text.includes('core i7')) return 8
    if (text.includes('core i5')) return 6
    if (text.includes('core i3')) return 3
    return null
  }
  const family = Number(match[1])
  const digits = match[2]
  // 4 dígitos: 1º é a geração (ex.: 8700 = 8ª). 5 dígitos: 2 primeiros (12400 = 12ª).
  const generation = digits.length === 5 ? Number(digits.slice(0, 2)) : Number(digits.slice(0, 1))
  const base = family === 9 ? 7 : family === 7 ? 6 : family === 5 ? 4 : 2
  let tier = base
  if (generation >= 12) tier += 2
  else if (generation >= 8) tier += 1
  else if (generation <= 4) tier -= 1
  return clampTier(tier)
}

/** Tier indicativo de CPU AMD Ryzen pela família + série do número. */
function ryzenTier(text: string): number | null {
  const match = text.match(/\bryzen\s*([3579])\s*(\d{4})(?![0-9])/)
  if (!match) {
    if (text.includes('ryzen 9')) return 9
    if (text.includes('ryzen 7')) return 8
    if (text.includes('ryzen 5')) return 6
    if (text.includes('ryzen 3')) return 4
    return null
  }
  const family = Number(match[1])
  const series = Number(match[2].slice(0, 1))
  const base = family === 9 ? 9 : family === 7 ? 8 : family === 5 ? 6 : 4
  let tier = base
  if (series >= 7) tier += 1
  else if (series <= 2) tier -= 1
  return clampTier(tier)
}

/** Núcleos elevam o tier em no máximo 1 — e só quando já há folga para isso. */
function refineCpuTierByCores(tier: number, cores: number | null | undefined): number {
  if (typeof cores !== 'number' || !Number.isFinite(cores) || cores <= 0) return tier
  if (cores >= 16 && tier <= 8) return clampTier(tier + 1)
  if (cores >= 12 && tier <= 7) return clampTier(tier + 1)
  return tier
}

/**
 * Tier indicativo de CPU (1–10) por palavras-chave; modelo desconhecido → `null`.
 * `cores` só refina um tier já reconhecido (nunca inventa modelo).
 */
export function cpuTier(
  model: string | null | undefined,
  cores: number | null | undefined
): number | null {
  const text = normalizeModelName(model)
  if (!text) return null

  let tier = intelCoreTier(text)
  if (tier === null) tier = ryzenTier(text)
  if (tier === null) {
    if (text.includes('threadripper')) tier = 9
    else if (text.includes('fx ')) tier = 3
    else if (text.includes('athlon')) tier = 2
    else if (text.includes('pentium')) tier = 2
    else if (text.includes('celeron')) tier = 1
  }
  if (tier === null) return null
  return refineCpuTierByCores(tier, cores)
}

function formatGb(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`
}

function cpuRequirementLabel(req: RequisitoCpu): string {
  return `Tier ${req.tier} · ${req.cores} núcleos`
}

function gpuRequirementLabel(req: RequisitoGpu): string {
  return `Tier ${req.tier}`
}

function vramRequirementLabel(req: RequisitoGpu): string {
  return formatGb(req.vramGb)
}

function meetsCpu(tier: number | null, cores: number | null, req: RequisitoCpu): boolean | null {
  if (tier === null) return null
  if (tier < req.tier) return false
  if (cores !== null && cores < req.cores) return false
  return true
}

function meetsGpu(tier: number | null, req: RequisitoGpu): boolean | null {
  if (tier === null) return null
  return tier >= req.tier
}

function meetsVram(vramGb: number | null, req: RequisitoGpu): boolean | null {
  if (vramGb === null) return null
  return vramGb >= req.vramGb
}

function meetsRam(ramGb: number | null, req: number): boolean | null {
  if (ramGb === null) return null
  return ramGb >= req
}

function meetsStorage(storageGb: number | null, req: number): boolean | null {
  if (storageGb === null) return null
  return storageGb >= req
}

/** Primeiro componente que falha (ou é desconhecido, exceto armazenamento). */
function firstFailure(
  components: readonly CompatibilityComponent[],
  field: 'meetsMin' | 'meetsRecommended'
): CompatibilityBottleneck {
  for (const id of COMPONENT_ORDER) {
    const component = components.find((item) => item.id === id)
    if (!component) continue
    if (component[field] === false) return id
    // Armazenamento desconhecido não impede a análise de desempenho.
    if (component[field] === null && id !== 'storage') return id
  }
  return null
}

interface MarginMetric {
  id: CompatibilityComponentId
  actual: number
  required: number
}

/** Componente com menor folga relativa em relação ao recomendado. */
function tightestComponent(
  components: readonly CompatibilityComponent[],
  metrics: readonly MarginMetric[]
): CompatibilityBottleneck {
  let tightest: CompatibilityBottleneck = null
  let bestMargin = Number.POSITIVE_INFINITY
  for (const id of COMPONENT_ORDER) {
    const component = components.find((item) => item.id === id)
    if (!component || component.meetsRecommended !== true) continue
    const metric = metrics.find((item) => item.id === id)
    if (!metric) continue
    const margin = (metric.actual - metric.required) / Math.max(1, metric.required)
    if (margin < bestMargin) {
      bestMargin = margin
      tightest = id
    }
  }
  return tightest
}

function finiteNonNegative(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Compara os requisitos do jogo com o hardware informado.
 *
 * Regras (indicativas):
 * - falha no mínimo → `nao-roda`; atende mínimo mas não o recomendado → `minimo`;
 * - atende o recomendado → `recomendado`; GPU ≥ recomendado + 2 e CPU ≥
 *   recomendado + 1 → `ultra`;
 * - hardware desconhecido não vira palpite: a linha fica `unknown` e o nível é
 *   conservador (`indeterminate: true`), nunca acima do que dá para comprovar.
 */
export function evaluateCompatibility(input: {
  game: JogoRequisitos
  hardware: CompatibilidadeHardware
}): CompatibilityResult {
  const { game, hardware } = input
  const cpuTierValue = cpuTier(hardware.cpuModel, hardware.cpuCores)
  // `0`/ausente = núcleos desconhecidos; não pode reprovar a CPU sozinho.
  const cores =
    typeof hardware.cpuCores === 'number' &&
    Number.isFinite(hardware.cpuCores) &&
    hardware.cpuCores > 0
      ? hardware.cpuCores
      : null
  const gpuTierValue = gpuTier(hardware.gpuModel)
  const vramGb = finiteNonNegative(hardware.vramGb)
  const ramGb = finiteNonNegative(hardware.ramGb)
  const storageGb = finiteNonNegative(hardware.storageGb)

  const min = game.minimo
  const rec = game.recomendado

  const components: CompatibilityComponent[] = [
    {
      id: 'cpu',
      label: 'CPU',
      min: cpuRequirementLabel(min.cpu),
      recommended: cpuRequirementLabel(rec.cpu),
      actual:
        cpuTierValue === null
          ? `${hardware.cpuModel?.trim() || 'CPU não identificada'} · tier desconhecido`
          : `${hardware.cpuModel?.trim() || 'CPU'} · tier ${cpuTierValue}${cores !== null ? ` · ${cores} núcleos` : ''}`,
      meetsMin: meetsCpu(cpuTierValue, cores, min.cpu),
      meetsRecommended: meetsCpu(cpuTierValue, cores, rec.cpu),
      unknown: cpuTierValue === null
    },
    {
      id: 'gpu',
      label: 'GPU',
      min: gpuRequirementLabel(min.gpu),
      recommended: gpuRequirementLabel(rec.gpu),
      actual:
        gpuTierValue === null
          ? `${hardware.gpuModel?.trim() || 'GPU não identificada'} · tier desconhecido`
          : `${hardware.gpuModel?.trim() || 'GPU'} · tier ${gpuTierValue}`,
      meetsMin: meetsGpu(gpuTierValue, min.gpu),
      meetsRecommended: meetsGpu(gpuTierValue, rec.gpu),
      unknown: gpuTierValue === null
    },
    {
      id: 'vram',
      label: 'VRAM',
      min: vramRequirementLabel(min.gpu),
      recommended: vramRequirementLabel(rec.gpu),
      actual: vramGb === null ? 'VRAM indisponível' : formatGb(vramGb),
      meetsMin: meetsVram(vramGb, min.gpu),
      meetsRecommended: meetsVram(vramGb, rec.gpu),
      unknown: vramGb === null
    },
    {
      id: 'ram',
      label: 'RAM',
      min: formatGb(min.ramGb),
      recommended: formatGb(rec.ramGb),
      actual: ramGb === null ? 'RAM indisponível' : formatGb(ramGb),
      meetsMin: meetsRam(ramGb, min.ramGb),
      meetsRecommended: meetsRam(ramGb, rec.ramGb),
      unknown: ramGb === null
    },
    {
      id: 'storage',
      label: 'Armazenamento',
      min: formatGb(min.storageGb),
      recommended: formatGb(rec.storageGb),
      actual: storageGb === null ? 'Armazenamento indisponível' : formatGb(storageGb),
      meetsMin: meetsStorage(storageGb, min.storageGb),
      meetsRecommended: meetsStorage(storageGb, rec.storageGb),
      unknown: storageGb === null
    }
  ]

  const minFails = components.some((component) => component.meetsMin === false)
  const minUnknown = components.some(
    (component) => component.meetsMin === null && component.id !== 'storage'
  )
  const recFails = components.some((component) => component.meetsRecommended === false)
  const recUnknown = components.some(
    (component) => component.meetsRecommended === null && component.id !== 'storage'
  )

  let level: CompatibilityLevel
  let indeterminate = false
  if (minFails) {
    level = 'nao-roda'
  } else if (minUnknown) {
    // Não dá para confirmar nem o mínimo: nível conservador + aviso na UI.
    level = 'nao-roda'
    indeterminate = true
  } else if (recFails) {
    level = 'minimo'
  } else if (recUnknown) {
    // O mínimo foi comprovado; o recomendado não. Fica no piso honesto.
    level = 'minimo'
    indeterminate = true
  } else if (
    gpuTierValue !== null &&
    cpuTierValue !== null &&
    gpuTierValue >= rec.gpu.tier + 2 &&
    cpuTierValue >= rec.cpu.tier + 1
  ) {
    level = 'ultra'
  } else {
    level = 'recomendado'
  }

  const metrics: MarginMetric[] = []
  if (cpuTierValue !== null) {
    metrics.push({ id: 'cpu', actual: cpuTierValue, required: rec.cpu.tier })
  }
  if (gpuTierValue !== null) {
    metrics.push({ id: 'gpu', actual: gpuTierValue, required: rec.gpu.tier })
  }
  if (vramGb !== null) {
    metrics.push({ id: 'vram', actual: vramGb, required: rec.gpu.vramGb })
  }
  if (ramGb !== null) {
    metrics.push({ id: 'ram', actual: ramGb, required: rec.ramGb })
  }
  if (storageGb !== null) {
    metrics.push({ id: 'storage', actual: storageGb, required: rec.storageGb })
  }

  let bottleneck: CompatibilityBottleneck
  if (level === 'nao-roda') {
    bottleneck = firstFailure(components, 'meetsMin')
  } else if (level === 'minimo') {
    bottleneck = firstFailure(components, 'meetsRecommended')
  } else {
    bottleneck = tightestComponent(components, metrics)
  }

  return {
    level,
    preset: COMPATIBILITY_PRESETS[level],
    bottleneck,
    components,
    indeterminate
  }
}
