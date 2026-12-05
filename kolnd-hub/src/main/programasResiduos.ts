// Resíduos da aba **Programas**: pré-visualização e exclusão de PASTAS de
// cache/configuração deixadas por apps desinstalados.
//
// Escopo desta task: somente pastas. Nada de chaves de registro, serviços ou
// tarefas. A validação é feita em duas camadas: `shared/programas` (raízes
// permitidas, filho direto, basename protegido) e este módulo (caminho
// resolvido, `lstat` sem symlink/junction, existência).
import { app } from 'electron'
import type { Dirent } from 'fs'
import { lstat, readdir, rm } from 'fs/promises'
import { join, resolve } from 'path'
import { measureDirectory } from './directorySize'
import { logger } from './logger'
import { resolveProgramaEntryById } from './programas'
import {
  isBlockedResidueName,
  isProtectedProgramName,
  normalizeProgramName,
  validateResiduePath,
  type ProgramaDeleteResiduesResult,
  type ProgramaResidue,
  type ProgramasResiduesResult
} from '../shared/programas'

function safeAppData(): string {
  try {
    return app.getPath('appData')
  } catch {
    return ''
  }
}

/**
 * Raízes permitidas para resíduos: %APPDATA%, %LOCALAPPDATA%,
 * %LOCALAPPDATA%\\Programs e %PROGRAMDATA%. Caminhos resolvidos e deduplicados.
 */
export function collectResidueRoots(): string[] {
  const appData = process.env.APPDATA || safeAppData()
  const localAppData = process.env.LOCALAPPDATA || ''
  const programData = process.env.ProgramData || process.env.PROGRAMDATA || ''

  const candidates = [
    appData,
    localAppData,
    localAppData ? join(localAppData, 'Programs') : '',
    programData
  ]

  const roots: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate) continue
    let resolved: string
    try {
      resolved = resolve(candidate)
    } catch {
      continue
    }
    const key = resolved.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    roots.push(resolved)
  }
  return roots
}

/** Alvos de casamento: nome normalizado do app e do editor (sem prefixos amplos). */
function residueTargets(name: string, publisher: string | undefined): Set<string> {
  const targets = new Set<string>()
  const normalizedName = normalizeProgramName(name)
  if (normalizedName) targets.add(normalizedName)
  const normalizedPublisher = normalizeProgramName(publisher ?? '')
  if (normalizedPublisher) targets.add(normalizedPublisher)
  return targets
}

/** Pastas filhas diretas de `root` cujo nome bate exatamente com um alvo. */
async function scanRoot(root: string, targets: Set<string>): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }

  const candidates: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    if (isBlockedResidueName(entry.name) || isProtectedProgramName(entry.name)) continue
    if (!targets.has(normalizeProgramName(entry.name))) continue
    candidates.push(join(root, entry.name))
  }
  return candidates
}

/** `true` quando o caminho é uma pasta real (não symlink/junction). */
async function isSafeDirectory(target: string): Promise<boolean> {
  try {
    const stats = await lstat(target)
    return stats.isDirectory() && !stats.isSymbolicLink()
  } catch {
    return false
  }
}

/** Procura resíduos (pastas) de um programa pelo id opaco. */
export async function findProgramaResidues(id: string): Promise<ProgramasResiduesResult> {
  // `true` = aceita o cache em memória: o app pode ter acabado de ser
  // desinstalado e não estar mais no registro, mas ainda tem pastas para limpar.
  const resolved = await resolveProgramaEntryById(id, true)
  if (!resolved.ok) return { ok: false, error: resolved.error }

  const { entry } = resolved
  const targets = residueTargets(entry.displayName, entry.publisher)
  if (targets.size === 0) {
    return { ok: true, id, name: entry.displayName, residues: [] }
  }

  try {
    const roots = collectResidueRoots()
    const scans = await Promise.all(roots.map((root) => scanRoot(root, targets)))

    const seen = new Set<string>()
    const candidates: string[] = []
    for (const path of scans.flat()) {
      const key = path.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (await isSafeDirectory(path)) candidates.push(path)
    }

    const residues: ProgramaResidue[] = await Promise.all(
      candidates.map(async (path) => {
        const size = await measureDirectory(path)
        return { path, sizeBytes: size.sizeBytes, truncated: size.truncated }
      })
    )

    residues.sort((a, b) => a.path.localeCompare(b.path, 'pt-BR'))
    return { ok: true, id, name: entry.displayName, residues }
  } catch (err) {
    logger.warn(
      'programas',
      'findProgramaResidues falhou:',
      err instanceof Error ? err.message : err
    )
    return {
      ok: false,
      error: 'Não foi possível procurar resíduos deste programa agora. Tente novamente.'
    }
  }
}

/** Valida e apaga as pastas de resíduos escolhidas. Falha de um item não impede os outros. */
export async function deleteProgramaResidues(
  paths: string[]
): Promise<ProgramaDeleteResiduesResult> {
  const roots = collectResidueRoots()
  const deleted: string[] = []
  const errors: Array<{ path: string; error: string }> = []
  const seen = new Set<string>()

  for (const rawPath of paths) {
    const trimmed = rawPath.trim()
    if (!trimmed) {
      errors.push({ path: rawPath, error: 'Caminho vazio.' })
      continue
    }

    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)

    const validation = validateResiduePath(trimmed, roots)
    if (!validation.ok) {
      errors.push({ path: trimmed, error: validation.reason })
      continue
    }

    let target: string
    try {
      target = resolve(trimmed)
    } catch {
      errors.push({ path: trimmed, error: 'Caminho inválido.' })
      continue
    }

    const resolvedValidation = validateResiduePath(target, roots)
    if (!resolvedValidation.ok) {
      errors.push({ path: trimmed, error: resolvedValidation.reason })
      continue
    }

    const base = target.slice(target.lastIndexOf('\\') + 1)
    if (isProtectedProgramName(base)) {
      errors.push({ path: trimmed, error: 'Pasta do próprio Hub/Kloud Games — protegida.' })
      continue
    }

    if (!(await isSafeDirectory(target))) {
      errors.push({ path: trimmed, error: 'O caminho não é uma pasta válida (ou é um link).' })
      continue
    }

    try {
      await rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 })
      deleted.push(target)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('programas', `falha ao apagar resíduo ${target}:`, message)
      errors.push({ path: trimmed, error: message })
    }
  }

  return { ok: errors.length === 0, deleted, errors }
}
