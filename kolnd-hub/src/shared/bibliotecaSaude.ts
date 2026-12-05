// Motor puro da "Saúde da biblioteca" (Biblioteca).
//
// FRONTEIRA: este arquivo não importa `electron`, `fs`, `path`, `main/` nem
// `renderer/` — só tipos de `shared/`. Quem lê disco, chama IPC e abre modais é
// o renderer; aqui ficam apenas os quatro checks acionáveis e o resumo.
//
// Regra central: dado desconhecido NUNCA vira problema. Capa `undefined`,
// volume sem leitura ou campo inválido ficam de fora (desconhecido ≠ doente).

import type { SaudeDiscoVolume } from './saude-discos'

export type BibliotecaSaudeCheckId = 'exe-ausente' | 'pouco-espaco' | 'arte-ausente' | 'duplicado'

export type BibliotecaSaudeSeveridade = 'critico' | 'atencao' | 'info'

export type BibliotecaSaudeEstado = 'ok' | 'atencao' | 'critico'

/** Ação recomendada — o renderer mapeia para o modal/fluxo já existente. */
export type BibliotecaSaudeAcao =
  'corrigir-exe' | 'definir-capa' | 'remover' | 'buscar-jogos' | 'informativo'

/** Menor subconjunto de `Game` que o motor precisa (sem `installPath`, que não existe). */
export interface BibliotecaSaudeGame {
  id: string
  name: string
  exePath: string
  steamAppId?: number
  origin: string
}

export interface BibliotecaSaudeIssue {
  /** Id estável e determinístico (mesmos dados → mesmo id). */
  id: string
  check: BibliotecaSaudeCheckId
  severidade: BibliotecaSaudeSeveridade
  titulo: string
  detalhe: string
  gameIds: string[]
  acao: BibliotecaSaudeAcao
}

export interface BibliotecaSaudeResumo {
  totalJogos: number
  /** Itens críticos + de atenção (informativos ficam fora da conta). */
  totalProblemas: number
  /** Itens informativos (ex.: sem capa, mas com banner online possível). */
  totalInformativos: number
  porCheck: Record<BibliotecaSaudeCheckId, number>
  estado: BibliotecaSaudeEstado
}

export interface BibliotecaSaudeResultado {
  resumo: BibliotecaSaudeResumo
  itens: BibliotecaSaudeIssue[]
}

export interface BibliotecaSaudeInput {
  games: ReadonlyArray<BibliotecaSaudeGame>
  /** Ids cujo executável não existe (já calculados por `games:check-exes`). */
  missingExeIds?: ReadonlySet<string> | ReadonlyArray<string>
  /** Cache de capas da Biblioteca: `null` = sem capa, `undefined` = desconhecido. */
  covers?: Readonly<Record<string, string | null>>
  /** Volumes já achatados pelo chamador (`disks[].volumes` + `volumesSemDisco`). */
  volumes?: ReadonlyArray<SaudeDiscoVolume>
}

export interface BibliotecaSaudeDuplicataGrupo {
  gameIds: string[]
  motivo: 'appid' | 'exePath' | 'pasta' | 'nome-origem'
  /** Sinal fraco (nome + origem) → rótulo "possível duplicata". */
  possivel: boolean
}

export const GIB = 1024 ** 3

/** Abaixo de 10 GiB livres o volume entra em atenção. */
export const LIMIAR_LIVRE_BYTES = 10 * GIB

/** Abaixo de 5% livres o volume entra em atenção (mesmo com bytes acima do limite). */
export const LIMIAR_LIVRE_PERCENT = 5

/**
 * Mesmo limite de `EXE_PATH_MAX_LENGTH` (`main/games/naming.ts`). Duplicado
 * porque este motor não pode importar `main/`.
 */
export const BIBLIOTECA_SAUDE_EXE_PATH_MAX_LENGTH = 1024

const CHECK_ORDER: Record<BibliotecaSaudeCheckId, number> = {
  'exe-ausente': 0,
  'pouco-espaco': 1,
  'arte-ausente': 2,
  duplicado: 3
}

const SEVERIDADE_ORDER: Record<BibliotecaSaudeSeveridade, number> = {
  critico: 0,
  atencao: 1,
  info: 2
}

const DUPLICATA_LABEL: Record<BibliotecaSaudeDuplicataGrupo['motivo'], string> = {
  appid: 'mesmo Steam App ID',
  exePath: 'mesmo executável',
  pasta: 'mesma pasta do executável',
  'nome-origem': 'mesmo nome e mesma origem'
}

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown, maxLength = 400): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  return text.slice(0, maxLength)
}

function asSteamAppId(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (!Number.isInteger(value) || value <= 0) return null
  return value
}

function normalizeGame(raw: unknown): BibliotecaSaudeGame | null {
  if (!isRecord(raw)) return null
  const id = asNonEmptyString(raw.id, 200)
  const name = asNonEmptyString(raw.name, 200)
  if (!id || !name) return null
  const appid = asSteamAppId(raw.steamAppId)
  const exePath =
    typeof raw.exePath === 'string'
      ? raw.exePath.trim().slice(0, BIBLIOTECA_SAUDE_EXE_PATH_MAX_LENGTH)
      : ''
  return {
    id,
    name,
    exePath,
    ...(appid !== null ? { steamAppId: appid } : {}),
    origin: asNonEmptyString(raw.origin, 80) ?? ''
  }
}

/** Normaliza a letra do volume para "C:"; qualquer outra coisa → null. */
function normalizeVolumeLetter(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value
    .trim()
    .toUpperCase()
    .match(/^([A-Z]):?$/)
  return match ? `${match[1]}:` : null
}

/**
 * Deriva a letra do volume a partir do executável. Aceita `C:\...` e `C:/...`;
 * UNC (`\\servidor\...`), caminho relativo, `C:` sozinho e tipos errados → null.
 */
export function driveLetterFromExePath(exePath: unknown): string | null {
  if (typeof exePath !== 'string') return null
  const match = exePath.trim().match(/^([A-Za-z]):[\\/]/)
  return match ? `${match[1].toUpperCase()}:` : null
}

/** Acha o volume conhecido do jogo; lista achatada, comparação pela letra. */
export function findVolumeForGame(
  exePath: unknown,
  volumes: ReadonlyArray<SaudeDiscoVolume> | undefined
): SaudeDiscoVolume | null {
  const letter = driveLetterFromExePath(exePath)
  if (!letter || !Array.isArray(volumes)) return null
  for (const volume of volumes) {
    if (normalizeVolumeLetter(volume?.letra) === letter) return volume
  }
  return null
}

/**
 * Só marca quando há leitura confiável. Basta UM dos valores conhecidos abaixo
 * do limite; sem bytes nem percentual → false (desconhecido não é problema).
 */
export function isPoucoEspaco(volume: SaudeDiscoVolume | null | undefined): boolean {
  if (!isRecord(volume)) return false
  const livreBytes = isRecord(volume.livreBytes) ? volume.livreBytes.valor : null
  const tamanhoBytes = isRecord(volume.tamanhoBytes) ? volume.tamanhoBytes.valor : null
  const livrePercent = isRecord(volume.livrePercent) ? volume.livrePercent.valor : null
  const pocoBytes =
    typeof livreBytes === 'number' &&
    Number.isFinite(livreBytes) &&
    livreBytes >= 0 &&
    livreBytes < LIMIAR_LIVRE_BYTES

  const bytesValidos =
    typeof livreBytes === 'number' &&
    Number.isFinite(livreBytes) &&
    livreBytes >= 0 &&
    typeof tamanhoBytes === 'number' &&
    Number.isFinite(tamanhoBytes) &&
    tamanhoBytes > 0
  // O percentual vem da razão bruta quando há os dois tamanhos: o valor
  // arredondado a 0 casas escondia 4,6% e exibia "5%".
  const percentual = bytesValidos
    ? (livreBytes / tamanhoBytes) * 100
    : typeof livrePercent === 'number' &&
        Number.isFinite(livrePercent) &&
        livrePercent >= 0 &&
        livrePercent <= 100
      ? livrePercent
      : null
  const poucoPercent = percentual !== null && percentual < LIMIAR_LIVRE_PERCENT
  return pocoBytes || poucoPercent
}

/** Caminho comparável no Windows: minúsculo, barras iguais, sem barra final. */
function normalizedPathKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/\//g, '\\').replace(/\\+$/, '')
  if (!text || text === '.') return null
  return text.toLowerCase()
}

/**
 * Pasta do executável para o sinal forte de duplicata. Raiz do volume, caminho
 * relativo e caminho sem pasta → null (agrupar pela raiz geraria falso positivo).
 */
function folderKey(value: unknown): string | null {
  const normalized = normalizedPathKey(value)
  if (!normalized) return null
  const separator = normalized.lastIndexOf('\\')
  if (separator <= 0) return null
  const folder = normalized.slice(0, separator)
  if (!/^[a-z]:\\/.test(folder) && !folder.startsWith('\\\\')) return null
  if (/^[a-z]:$/.test(folder)) return null
  return folder
}

function nameKey(value: unknown): string | null {
  const text = asNonEmptyString(value, 200)
  if (!text) return null
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function originKey(value: unknown): string | null {
  const text = asNonEmptyString(value, 80)
  return text ? text.toLowerCase() : null
}

function toIdSet(value: BibliotecaSaudeInput['missingExeIds']): Set<string> {
  const ids = new Set<string>()
  if (value instanceof Set) {
    for (const id of value) {
      if (typeof id === 'string') ids.add(id)
    }
    return ids
  }
  if (Array.isArray(value)) {
    for (const id of value) {
      if (typeof id === 'string') ids.add(id)
    }
  }
  return ids
}

function gitUnit(value: number): string {
  const gib = value / GIB
  if (gib >= 1) return `${gib.toFixed(1).replace('.', ',')} GiB`
  const mib = value / 1024 ** 2
  return `${mib.toFixed(0)} MiB`
}

interface DuplicateAccumulator {
  gameIds: string[]
  motivo: BibliotecaSaudeDuplicataGrupo['motivo']
  possivel: boolean
}

interface StrongDuplicateBuild {
  groups: DuplicateAccumulator[]
  /** Grupos da mesma pasta com nomes diferentes: sinal fraco, não união forte. */
  weakFolders: number[][]
}

function buildStrongDuplicateGroups(games: BibliotecaSaudeGame[]): StrongDuplicateBuild {
  const parent = games.map((_, index) => index)

  function find(index: number): number {
    let root = index
    while (parent[root] !== root) root = parent[root]
    let current = index
    while (parent[current] !== current) {
      const next = parent[current]
      parent[current] = root
      current = next
    }
    return root
  }

  function union(a: number, b: number): void {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent[rootB] = rootA
  }

  const appidGroups = new Map<string, number[]>()
  const exeGroups = new Map<string, number[]>()
  const folderGroups = new Map<string, number[]>()

  games.forEach((game, index) => {
    const appid = asSteamAppId(game.steamAppId)
    if (appid !== null) {
      const key = String(appid)
      appidGroups.set(key, [...(appidGroups.get(key) ?? []), index])
    }
    const exe = normalizedPathKey(game.exePath)
    if (exe) exeGroups.set(exe, [...(exeGroups.get(exe) ?? []), index])
    const folder = folderKey(game.exePath)
    if (folder) folderGroups.set(folder, [...(folderGroups.get(folder) ?? []), index])
  })

  // Pasta sozinha não prova duplicata (emulador e launcher podem dividir o
  // diretório). Só vira sinal forte quando TODOS os membros têm o mesmo nome
  // normalizado; caso contrário, fica para o grupo fraco "possível duplicata".
  const folderStrongGroups = new Map<string, number[]>()
  const weakFolders: number[][] = []
  for (const [folder, indexes] of folderGroups) {
    if (indexes.length < 2) continue
    const names = indexes.map((index) => nameKey(games[index].name))
    const firstName = names[0]
    if (firstName && names.every((name) => name === firstName)) {
      folderStrongGroups.set(folder, indexes)
    } else {
      weakFolders.push(indexes)
    }
  }

  for (const indexes of [
    ...appidGroups.values(),
    ...exeGroups.values(),
    ...folderStrongGroups.values()
  ]) {
    for (let i = 1; i < indexes.length; i += 1) union(indexes[0], indexes[i])
  }

  // Motivo do componente: o sinal mais forte que realmente conecta membros.
  const components = new Map<number, number[]>()
  games.forEach((_, index) => {
    const root = find(index)
    components.set(root, [...(components.get(root) ?? []), index])
  })

  const groups: DuplicateAccumulator[] = []
  for (const indexes of components.values()) {
    if (indexes.length < 2) continue
    const hasSignal = (map: Map<string, number[]>): boolean =>
      [...map.values()].some(
        (members) => members.filter((index) => indexes.includes(index)).length >= 2
      )
    const motivo: BibliotecaSaudeDuplicataGrupo['motivo'] = hasSignal(appidGroups)
      ? 'appid'
      : hasSignal(exeGroups)
        ? 'exePath'
        : 'pasta'
    const gameIds = indexes.map((index) => games[index].id).sort((a, b) => collator.compare(a, b))
    groups.push({ gameIds, motivo, possivel: false })
  }

  groups.sort((a, b) => collator.compare(a.gameIds.join('+'), b.gameIds.join('+')))
  return { groups, weakFolders }
}

/**
 * Agrupa duplicatas. Sinais fortes (App ID, executável e pasta normalizados)
 * formam componentes conexos; nome + origem é apenas sinal fraco e o grupo sai
 * rotulado como "possível duplicata". Grupos com menos de 2 jogos não existem.
 */
export function groupDuplicates(
  games: ReadonlyArray<BibliotecaSaudeGame>
): BibliotecaSaudeDuplicataGrupo[] {
  const normalized: BibliotecaSaudeGame[] = []
  const seen = new Set<string>()
  if (Array.isArray(games)) {
    for (const raw of games) {
      const game = normalizeGame(raw)
      if (!game || seen.has(game.id)) continue
      seen.add(game.id)
      normalized.push(game)
    }
  }

  const { groups, weakFolders } = buildStrongDuplicateGroups(normalized)

  // Sinal fraco: mesmo nome normalizado + mesma origem. Um grupo já coberto
  // inteiro por um componente forte não é repetido.
  const weakGroups = new Map<string, number[]>()
  normalized.forEach((game, index) => {
    const name = nameKey(game.name)
    const origin = originKey(game.origin)
    if (!name || !origin) return
    const key = `${name}|${origin}`
    weakGroups.set(key, [...(weakGroups.get(key) ?? []), index])
  })

  const strongMembership = new Map<string, number>()
  groups.forEach((group, index) => {
    for (const id of group.gameIds) strongMembership.set(id, index)
  })

  const result: BibliotecaSaudeDuplicataGrupo[] = [...groups]
  const seenWeak = new Set<string>()

  const addWeakGroup = (
    indexes: number[],
    motivo: BibliotecaSaudeDuplicataGrupo['motivo']
  ): void => {
    if (indexes.length < 2) return
    const ids = indexes.map((index) => normalized[index].id).sort((a, b) => collator.compare(a, b))
    const key = ids.join('+')
    if (seenWeak.has(key)) return
    // Já coberto inteiro por um único componente forte: não repete o item.
    if (ids.every((id) => strongMembership.has(id))) {
      const groupIndexes = new Set(ids.map((id) => strongMembership.get(id)))
      if (groupIndexes.size === 1) return
    }
    seenWeak.add(key)
    result.push({ gameIds: ids, motivo, possivel: true })
  }

  for (const indexes of weakFolders) addWeakGroup(indexes, 'pasta')
  for (const indexes of weakGroups.values()) addWeakGroup(indexes, 'nome-origem')

  result.sort((a, b) => collator.compare(a.gameIds.join('+'), b.gameIds.join('+')))
  return result
}

function issueSortName(issue: BibliotecaSaudeIssue, names: Map<string, string>): string {
  const candidates = issue.gameIds
    .map((id) => names.get(id))
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
  if (candidates.length === 0) return issue.titulo
  return candidates.sort((a, b) => collator.compare(a, b))[0]
}

/**
 * Monta resumo + itens dos quatro checks. Função pura e determinística:
 * entradas ausentes/inválidas são ignoradas e nunca lançam.
 */
export function buildBibliotecaSaude(input: BibliotecaSaudeInput): BibliotecaSaudeResultado {
  const rawGames = isRecord(input) && Array.isArray(input.games) ? input.games : []
  const games: BibliotecaSaudeGame[] = []
  const seen = new Set<string>()
  for (const raw of rawGames) {
    const game = normalizeGame(raw)
    if (!game || seen.has(game.id)) continue
    seen.add(game.id)
    games.push(game)
  }
  const names = new Map(games.map((game) => [game.id, game.name]))

  const missingExeIds = toIdSet(isRecord(input) ? input.missingExeIds : undefined)
  const covers = isRecord(input) && isRecord(input.covers) ? input.covers : {}
  const volumes = isRecord(input) && Array.isArray(input.volumes) ? input.volumes : []
  const issues: BibliotecaSaudeIssue[] = []

  // 1) Executável ausente — já vem calculado pelo efeito da Biblioteca.
  for (const game of games) {
    if (!missingExeIds.has(game.id)) continue
    issues.push({
      id: `exe-ausente:${game.id}`,
      check: 'exe-ausente',
      severidade: 'critico',
      titulo: `Executável ausente: ${game.name}`,
      detalhe:
        'O executável deste jogo não foi encontrado no disco. Corrija o caminho ou remova a entrada.',
      gameIds: [game.id],
      acao: 'corrigir-exe'
    })
  }

  // 2) Pouco espaço — um item por volume, com os jogos que vivem nele.
  const lowSpace = new Map<string, { volume: SaudeDiscoVolume; gameIds: string[] }>()
  for (const game of games) {
    const letter = driveLetterFromExePath(game.exePath)
    if (!letter) continue
    const volume = findVolumeForGame(game.exePath, volumes)
    if (!volume || !isPoucoEspaco(volume)) continue
    const entry = lowSpace.get(letter) ?? { volume, gameIds: [] }
    entry.gameIds.push(game.id)
    lowSpace.set(letter, entry)
  }
  for (const [letter, entry] of lowSpace) {
    const livreBytes = entry.volume.livreBytes?.valor ?? null
    const livrePercent = entry.volume.livrePercent?.valor ?? null
    const parts: string[] = []
    if (typeof livreBytes === 'number' && Number.isFinite(livreBytes)) {
      parts.push(`${gitUnit(livreBytes)} livres`)
    }
    if (typeof livrePercent === 'number' && Number.isFinite(livrePercent)) {
      parts.push(`${Math.round(livrePercent)}% do volume`)
    }
    issues.push({
      id: `pouco-espaco:${letter}`,
      check: 'pouco-espaco',
      severidade: 'atencao',
      titulo: `Pouco espaço em ${letter}`,
      detalhe: `${letter} tem ${parts.join(' · ') || 'pouco espaço livre'}. Libere espaço neste disco para instalar ou atualizar jogos com segurança.`,
      gameIds: entry.gameIds.sort((a, b) => collator.compare(names.get(a) ?? a, names.get(b) ?? b)),
      acao: 'informativo'
    })
  }

  // 3) Capa/banner — `undefined` é desconhecido e fica de fora. Qualquer outro
  // valor só conta como capa se for string não vazia; null/número = ausente.
  for (const game of games) {
    const cover = covers[game.id]
    if (cover === undefined) continue
    if (typeof cover === 'string' && cover.trim() !== '') continue
    const hasBanner = asSteamAppId(game.steamAppId) !== null
    issues.push({
      id: `arte-ausente:${game.id}`,
      check: 'arte-ausente',
      severidade: hasBanner ? 'info' : 'atencao',
      titulo: hasBanner ? `Sem capa local: ${game.name}` : `Capa ausente: ${game.name}`,
      detalhe: hasBanner
        ? 'Sem capa definida; o jogo tem Steam App ID e pode usar o banner online como referência visual (não verificado).'
        : 'Sem capa definida e sem Steam App ID para banner online. Defina uma capa para identificar o jogo na grade.',
      gameIds: [game.id],
      acao: 'definir-capa'
    })
  }

  // 4) Duplicatas — nunca mescla/apaga; cada grupo vira um item de revisão.
  for (const group of groupDuplicates(games)) {
    const groupNames = group.gameIds
      .map((id) => names.get(id) ?? id)
      .sort((a, b) => collator.compare(a, b))
    const label = DUPLICATA_LABEL[group.motivo]
    issues.push({
      id: `duplicado:${group.gameIds.join('+')}`,
      check: 'duplicado',
      severidade: 'atencao',
      titulo: group.possivel
        ? `Possível duplicata: ${groupNames[0] ?? 'jogo'}`
        : `Entradas duplicadas: ${groupNames[0] ?? 'jogo'}`,
      detalhe: `${group.gameIds.length} entradas com ${label}: ${groupNames.join(', ')}. Revise e remova apenas a cópia indesejada.`,
      gameIds: group.gameIds,
      acao: 'remover'
    })
  }

  issues.sort((a, b) => {
    const bySeverity = SEVERIDADE_ORDER[a.severidade] - SEVERIDADE_ORDER[b.severidade]
    if (bySeverity !== 0) return bySeverity
    const byCheck = CHECK_ORDER[a.check] - CHECK_ORDER[b.check]
    if (byCheck !== 0) return byCheck
    return collator.compare(issueSortName(a, names), issueSortName(b, names))
  })

  const porCheck: Record<BibliotecaSaudeCheckId, number> = {
    'exe-ausente': 0,
    'pouco-espaco': 0,
    'arte-ausente': 0,
    duplicado: 0
  }
  for (const issue of issues) porCheck[issue.check] += 1

  const hasCritical = issues.some((issue) => issue.severidade === 'critico')
  const hasWarning = issues.some((issue) => issue.severidade === 'atencao')

  return {
    resumo: {
      totalJogos: games.length,
      totalProblemas: issues.filter((issue) => issue.severidade !== 'info').length,
      totalInformativos: issues.filter((issue) => issue.severidade === 'info').length,
      porCheck,
      estado: hasCritical ? 'critico' : hasWarning ? 'atencao' : 'ok'
    },
    itens: issues
  }
}
