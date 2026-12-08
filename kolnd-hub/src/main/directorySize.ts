// Medição assíncrona de diretório com tetos rígidos.
//
// Extraído de `programasResiduos.ts` para ser reutilizado pela limpeza de
// caches de jogos sem duplicar a lógica. Falha de leitura nunca lança: a
// medição fica marcada como parcial (`truncated`) e o chamador decide como
// exibir (ex.: "≥ 120 MB"). Symlinks/junctions nunca são seguidos.
import type { Dirent } from 'fs'
import { lstat, readdir } from 'fs/promises'
import { join } from 'path'

/** Limite de tempo padrão da medição (3 s). */
export const SIZE_TIME_LIMIT_MS = 3000
/** Profundidade máxima padrão dentro do diretório. */
export const SIZE_MAX_DEPTH = 8
/** Teto padrão de entradas visitadas. */
export const SIZE_MAX_ENTRIES = 20_000

export interface MeasureDirectoryOptions {
  /** Tempo máximo em ms. Padrão: 3000. */
  timeLimitMs?: number
  /** Profundidade máxima. Padrão: 8. */
  maxDepth?: number
  /** Entradas visitadas no total. Padrão: 20.000. */
  maxEntries?: number
}

export interface DirectoryMeasurement {
  sizeBytes: number
  fileCount: number
  truncated: boolean
}

/**
 * Soma o tamanho dos arquivos de `root` de forma assíncrona, com orçamento de
 * tempo, profundidade e entradas. Diretório inexistente/sem permissão devolve
 * `truncated: true` em vez de exceção. A raiz nunca é removida nem alterada.
 */
export async function measureDirectory(
  root: string,
  options: MeasureDirectoryOptions = {}
): Promise<DirectoryMeasurement> {
  const timeLimitMs = options.timeLimitMs ?? SIZE_TIME_LIMIT_MS
  const maxDepth = options.maxDepth ?? SIZE_MAX_DEPTH
  const maxEntries = options.maxEntries ?? SIZE_MAX_ENTRIES

  const startedAt = Date.now()
  const pending: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  let total = 0
  let fileCount = 0
  let visited = 0
  let truncated = false

  while (pending.length > 0) {
    if (Date.now() - startedAt > timeLimitMs) {
      truncated = true
      break
    }

    const current = pending.pop()!
    let entries: Dirent[]
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      truncated = true
      continue
    }

    for (const entry of entries) {
      visited += 1
      if (visited > maxEntries) {
        truncated = true
        break
      }

      const fullPath = join(current.dir, entry.name)
      if (entry.isSymbolicLink()) continue

      if (entry.isDirectory()) {
        if (current.depth >= maxDepth) {
          truncated = true
          continue
        }
        pending.push({ dir: fullPath, depth: current.depth + 1 })
        continue
      }

      if (!entry.isFile()) continue
      try {
        const stats = await lstat(fullPath)
        if (stats.isSymbolicLink()) continue
        total += stats.size
        fileCount += 1
      } catch {
        truncated = true
      }
    }

    if (truncated && visited > maxEntries) break
    if (Date.now() - startedAt > timeLimitMs) {
      truncated = true
      break
    }
  }

  return { sizeBytes: total, fileCount, truncated }
}
