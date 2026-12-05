// Contrato puro da limpeza de caches de jogos (Meu PC → Saúde → Limpeza).
//
// A allowlist é fechada por ID: o renderer nunca envia caminho, raiz ou appid.
// O main resolve os caminhos a partir de %LOCALAPPDATA% e da descoberta da
// Steam. Este módulo não importa `fs`, `path` nem `electron` — só operações de
// string, para poder rodar em teste puro e ser compartilhado pelo renderer.

export const GAME_CACHE_TARGET_IDS = [
  'd3d',
  'nvidia-dx',
  'nvidia-gl',
  'amd-dx',
  'steam-shadercache'
] as const

export type GameCacheTargetId = (typeof GAME_CACHE_TARGET_IDS)[number]

/** Rótulos fixos da UI. Nunca incluem caminho completo do usuário. */
export const GAME_CACHE_TARGET_LABELS: Record<GameCacheTargetId, string> = {
  d3d: 'DirectX shader cache',
  'nvidia-dx': 'NVIDIA DXCache',
  'nvidia-gl': 'NVIDIA GLCache',
  'amd-dx': 'AMD DxCache',
  'steam-shadercache': 'Steam shadercache'
}

/** Estado de uso: drivers não são verificáveis; Steam tem checagem autoritativa. */
export type GameCacheUsage = 'sim' | 'nao' | 'nao-verificado'

export interface GameCacheTargetPreview {
  id: GameCacheTargetId
  label: string
  /** Caminhos seguros para exibição (`%LOCALAPPDATA%\...`, `%USERPROFILE%\...`). */
  paths: string[]
  sizeBytes: number
  fileCount: number
  emUso: GameCacheUsage
  acessivel: boolean
  podeLimpar: boolean
  /** Medição estourou tempo/profundidade/entradas — exibir como "≥". */
  truncated: boolean
  /** Motivo em pt-BR quando não é possível limpar. */
  motivo?: string
  /** Apenas no Steam: appids numéricos descobertos no shadercache. */
  appIds?: number[]
}

export interface GameCachePreviewResult {
  ok: boolean
  targets: GameCacheTargetPreview[]
  /** Mensagem amigável apenas para falha global/request inválido. */
  error?: string
}

export interface GameCacheCleanTargetResult {
  id: GameCacheTargetId
  label: string
  /** Bytes efetivamente removidos (lstat antes do unlink). */
  bytes: number
  /** Arquivos removidos (pastas vazias e diretórios de appid não entram na conta). */
  arquivos: number
  /** Itens mantidos por estarem em uso ou sem permissão (EPERM/EACCES/EBUSY). */
  pulados: number
  /** Falhas inesperadas — nunca abortam o alvo nem os demais. */
  erros: number
  /** Explicação honesta quando o alvo foi recusado ou algo ficou para trás. */
  motivo?: string
}

export interface GameCacheCleanResult {
  ok: boolean
  targets: GameCacheCleanTargetResult[]
  bytes: number
  arquivos: number
  pulados: number
  erros: number
  /** Mensagem amigável apenas para request inválido/operação em andamento. */
  error?: string
}

export type GameCacheCleanRequest = { alvos: GameCacheTargetId[] }

export type NormalizedGameCacheCleanRequest =
  { ok: true; alvos: GameCacheTargetId[] } | { ok: false; error: string }

const INVALID_REQUEST_MESSAGE = 'Selecione caches de jogos válidos para limpar.'

export function isGameCacheTargetId(value: unknown): value is GameCacheTargetId {
  return typeof value === 'string' && (GAME_CACHE_TARGET_IDS as readonly string[]).includes(value)
}

/**
 * Aceita somente `{ alvos: string[] }` com 1–5 ids conhecidos. Deduplica sem
 * alterar a ordem. Qualquer valor inválido é recusado com mensagem genérica,
 * sem ecoar o conteúdo recebido (ele pode conter caminho ou segredo).
 */
export function normalizeGameCacheCleanRequest(input: unknown): NormalizedGameCacheCleanRequest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: INVALID_REQUEST_MESSAGE }
  }

  const record = input as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1 || keys[0] !== 'alvos') {
    return { ok: false, error: INVALID_REQUEST_MESSAGE }
  }

  const raw = record.alvos
  if (!Array.isArray(raw)) return { ok: false, error: INVALID_REQUEST_MESSAGE }
  if (raw.length < 1 || raw.length > GAME_CACHE_TARGET_IDS.length) {
    return { ok: false, error: INVALID_REQUEST_MESSAGE }
  }

  const alvos: GameCacheTargetId[] = []
  const seen = new Set<GameCacheTargetId>()
  for (const entry of raw) {
    if (!isGameCacheTargetId(entry)) return { ok: false, error: INVALID_REQUEST_MESSAGE }
    if (seen.has(entry)) continue
    seen.add(entry)
    alvos.push(entry)
  }

  if (alvos.length === 0) return { ok: false, error: INVALID_REQUEST_MESSAGE }
  return { ok: true, alvos }
}

/** Normaliza barras/caixa preservando o `\\` inicial de caminhos UNC. */
function normalizePathSyntax(value: string): string {
  const trimmed = value.trim().replace(/\//g, '\\')
  const unc = trimmed.startsWith('\\\\')
  const body = (unc ? trimmed.slice(2) : trimmed).replace(/\\+/g, '\\').replace(/\\+$/, '')
  return (unc ? '\\\\' : '') + body
}

function isAbsoluteWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:\\/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)
}

/**
 * `true` quando `child` está estritamente dentro de `root` (nunca a própria
 * raiz). Compara sem diferenciar caixa e aceita `/` ou `\`. Rejeita `..`/`.`
 * e irmãos com prefixo parecido (`C:\foo2` não está dentro de `C:\foo`).
 */
export function isPathInsideRoot(child: string, root: string): boolean {
  if (typeof child !== 'string' || typeof root !== 'string') return false
  const normalizedChild = normalizePathSyntax(child)
  const normalizedRoot = normalizePathSyntax(root)
  if (!normalizedChild || !normalizedRoot) return false
  if (!isAbsoluteWindowsPath(normalizedChild) || !isAbsoluteWindowsPath(normalizedRoot))
    return false

  const segments = normalizedChild.split('\\')
  if (segments.some((part) => part === '.' || part === '..')) return false

  const childKey = normalizedChild.toLowerCase()
  const rootKey = normalizedRoot.toLowerCase()
  if (childKey === rootKey) return false
  return childKey.startsWith(`${rootKey}\\`)
}

/**
 * Appid do shadercache da Steam: somente dígitos, inteiro > 0, até 10 dígitos.
 * `temp`, `0`, `-1`, `1/2` e `..` ficam de fora.
 */
export function isSteamCacheAppId(name: string): boolean {
  if (typeof name !== 'string' || !/^\d{1,10}$/.test(name)) return false
  const value = Number(name)
  return Number.isSafeInteger(value) && value > 0
}

/**
 * Troca o prefixo de `absolute` por `%LOCALAPPDATA%` ou `%USERPROFILE%`.
 * Prefere `%LOCALAPPDATA%` (subpasta do perfil), então o nome do usuário não
 * aparece quando o caminho está sob o perfil. Fora desses prefixos, devolve o
 * caminho como veio (ex.: outra unidade).
 */
export function toDisplayPath(
  absolute: string,
  context: { localAppData?: string; userProfile?: string }
): string {
  if (typeof absolute !== 'string') return ''
  const normalizedAbsolute = normalizePathSyntax(absolute)
  if (!normalizedAbsolute) return ''

  const prefixes: Array<{ base: string | undefined; token: string }> = [
    { base: context.localAppData, token: '%LOCALAPPDATA%' },
    { base: context.userProfile, token: '%USERPROFILE%' }
  ]

  for (const { base, token } of prefixes) {
    if (!base) continue
    const normalizedBase = normalizePathSyntax(base)
    if (!normalizedBase) continue
    const absoluteKey = normalizedAbsolute.toLowerCase()
    const baseKey = normalizedBase.toLowerCase()
    if (absoluteKey === baseKey) return token
    if (!absoluteKey.startsWith(`${baseKey}\\`)) continue
    const rest = normalizedAbsolute.slice(normalizedBase.length + 1)
    return `${token}\\${rest}`
  }

  return normalizedAbsolute
}

/** Soma os contadores de todos os alvos (usada no resultado agregado). */
export function aggregateGameCacheCleanTotals(
  targets: readonly GameCacheCleanTargetResult[]
): Pick<GameCacheCleanResult, 'bytes' | 'arquivos' | 'pulados' | 'erros'> {
  return targets.reduce(
    (totals, target) => ({
      bytes: totals.bytes + target.bytes,
      arquivos: totals.arquivos + target.arquivos,
      pulados: totals.pulados + target.pulados,
      erros: totals.erros + target.erros
    }),
    { bytes: 0, arquivos: 0, pulados: 0, erros: 0 }
  )
}
