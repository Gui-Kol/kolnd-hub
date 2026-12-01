import { isPathInsideOrEqual, isSafeInputPath, isUncPath } from './paths'

/**
 * Busca de apps e abertura de pastas (task 05, T2).
 *
 * - `searchAppNames` normaliza sem acento/caixa e ordena por relevância, sem
 *   depender do catálogo nem do Electron;
 * - `resolveOpenFolderTarget` valida o caminho sob as raízes antes de o
 *   chamador abrir o Explorer; o `shell` só é tocado em `instance.ts`.
 */

export const APP_SEARCH_MAX_RESULTS = 20

export interface OpenFolderStat {
  isFile: () => boolean
  isDirectory: () => boolean
  isSymbolicLink: () => boolean
}

export interface OpenFolderFs {
  realpath: (path: string) => Promise<string>
  lstat: (path: string) => Promise<OpenFolderStat>
}

export interface OpenFolderDeps {
  fs: OpenFolderFs
  roots: string[]
}

export type OpenFolderKind = 'file' | 'directory'

export interface OpenFolderTarget {
  path: string
  kind: OpenFolderKind
}

/** Minúsculas, sem acento e com espaços normalizados para comparar nomes. */
export function normalizeAppName(input: string): string {
  if (typeof input !== 'string') return ''
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function isSubsequence(query: string, target: string): boolean {
  let index = 0
  for (const char of target) {
    if (char === query[index]) index += 1
    if (index === query.length) return true
  }
  return query.length === 0
}

function scoreName(name: string, query: string): number {
  const normalized = normalizeAppName(name)
  if (!normalized || !query) return -1
  if (normalized === query) return 1_000
  if (normalized.startsWith(query)) return 900
  const tokens = normalized.split(' ')
  if (tokens.some((token) => token.startsWith(query))) return 700
  const index = normalized.indexOf(query)
  if (index >= 0) return 500 - Math.min(index, 400)
  if (isSubsequence(query, normalized)) return 100
  return -1
}

/**
 * Busca fuzzy (sem acento/caixa) sobre os nomes do catálogo. Devolve até 20
 * nomes distintos, do mais relevante para o menos relevante.
 */
export function searchAppNames(
  names: readonly string[],
  query: string,
  limit = APP_SEARCH_MAX_RESULTS
): string[] {
  const normalizedQuery = normalizeAppName(query)
  if (!normalizedQuery) return []
  const max = Math.min(APP_SEARCH_MAX_RESULTS, Math.max(1, Math.floor(limit)))
  const seen = new Set<string>()
  const scored: Array<{ name: string; score: number }> = []

  for (const name of names) {
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    if (!trimmed) continue
    const key = normalizeAppName(trimmed)
    if (!key || seen.has(key)) continue
    const score = scoreName(trimmed, normalizedQuery)
    if (score < 0) continue
    seen.add(key)
    scored.push({ name: trimmed, score })
  }

  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'pt-BR'))
  return scored.slice(0, max).map((item) => item.name)
}

/**
 * Valida o caminho para o Explorer. Arquivo é revelado pelo pai; pasta é
 * aberta. Reparse point e caminho fora das raízes são recusados.
 */
export async function resolveOpenFolderTarget(
  deps: OpenFolderDeps,
  input: { path: string }
): Promise<OpenFolderTarget> {
  const inputPath = typeof input?.path === 'string' ? input.path.trim() : ''
  if (!inputPath) throw new Error('Caminho vazio.')
  if (isUncPath(inputPath)) throw new Error('Caminho UNC não é permitido.')
  if (!isSafeInputPath(inputPath)) {
    throw new Error('Caminho inválido: use um caminho absoluto, sem "..".')
  }

  const resolved = await deps.fs.realpath(inputPath)
  if (isUncPath(resolved)) throw new Error('Caminho UNC não é permitido.')

  const roots = deps.roots.filter((root) => typeof root === 'string' && root.length > 0)
  if (!roots.some((root) => isPathInsideOrEqual(root, resolved))) {
    throw new Error('Arquivo ou pasta fora das raízes permitidas.')
  }

  const stat = await deps.fs.lstat(resolved)
  if (stat.isSymbolicLink()) throw new Error('Reparse point não é permitido.')
  if (stat.isDirectory()) return { path: resolved, kind: 'directory' }
  if (stat.isFile()) return { path: resolved, kind: 'file' }
  throw new Error('O caminho não é arquivo nem pasta.')
}
