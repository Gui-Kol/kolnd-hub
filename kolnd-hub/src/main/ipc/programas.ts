// Canais IPC da aba **Programas** (Meu PC → Programas).
//
// Contrato (validado aqui, sem argumentos livres de comando):
//   programas:list             → sem argumentos
//   programas:uninstall        → { ids: string[] } (1–50 ids hex)
//   programas:uninstall-one    → { id, elevated: boolean }
//   programas:residues         → { id }
//   programas:delete-residues  → { paths: string[] }
//   programas:progress         → evento por item (enviado pelo main)
import { ipcMain } from 'electron'
import {
  isValidProgramaId,
  type ProgramaUninstallResult,
  type ProgramasListResult,
  type ProgramasResiduesResult,
  type ProgramaDeleteResiduesResult,
  type ProgramasUninstallResult
} from '../../shared/programas'
import {
  listProgramas,
  programProgressEmitter,
  runProgramaUninstallOne,
  runProgramasUninstall
} from '../programas'
import { deleteProgramaResidues, findProgramaResidues } from '../programasResiduos'
import { logger } from '../logger'

const MAX_BATCH_IDS = 50
const MAX_RESIDUE_PATHS = 100
const MAX_PATH_LENGTH = 4096

/** Guarda de reentrância: uma desinstalação por vez (sequencial no main). */
let programaUninstallInProgress = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

function isIdPayload(value: unknown): value is { id: string } {
  return isRecord(value) && hasOnlyKeys(value, ['id']) && isValidProgramaId(value.id)
}

type IdsParse = { ok: true; ids: string[] } | { ok: false; error: string }

function parseIdsPayload(payload: unknown): IdsParse {
  if (!isRecord(payload) || !hasOnlyKeys(payload, ['ids'])) {
    return { ok: false, error: 'Parâmetro inválido: use { ids: string[] }.' }
  }
  if (!Array.isArray(payload.ids)) {
    return { ok: false, error: 'Parâmetro inválido: "ids" deve ser uma lista.' }
  }
  if (payload.ids.length < 1 || payload.ids.length > MAX_BATCH_IDS) {
    return {
      ok: false,
      error: `Selecione entre 1 e ${MAX_BATCH_IDS} programas por vez.`
    }
  }

  const ids: string[] = []
  const seen = new Set<string>()
  for (const rawId of payload.ids) {
    if (!isValidProgramaId(rawId)) {
      return { ok: false, error: 'Parâmetro inválido: id de programa fora do formato.' }
    }
    const normalized = rawId.toLowerCase()
    if (seen.has(normalized)) {
      return { ok: false, error: 'A lista contém ids duplicados.' }
    }
    seen.add(normalized)
    ids.push(normalized)
  }
  return { ok: true, ids }
}

type OneParse = { ok: true; id: string; elevated: boolean } | { ok: false; error: string }

function parseOnePayload(payload: unknown): OneParse {
  if (!isRecord(payload) || !hasOnlyKeys(payload, ['id', 'elevated'])) {
    return { ok: false, error: 'Parâmetro inválido: use { id, elevated }.' }
  }
  if (!isValidProgramaId(payload.id)) {
    return { ok: false, error: 'Parâmetro inválido: id de programa fora do formato.' }
  }
  if (typeof payload.elevated !== 'boolean') {
    return { ok: false, error: 'Parâmetro inválido: "elevated" deve ser booleano.' }
  }
  return { ok: true, id: payload.id.toLowerCase(), elevated: payload.elevated }
}

type PathsParse = { ok: true; paths: string[] } | { ok: false; error: string }

function parseDeleteResiduesPayload(payload: unknown): PathsParse {
  if (!isRecord(payload) || !hasOnlyKeys(payload, ['paths'])) {
    return { ok: false, error: 'Parâmetro inválido: use { paths: string[] }.' }
  }
  if (!Array.isArray(payload.paths)) {
    return { ok: false, error: 'Parâmetro inválido: "paths" deve ser uma lista.' }
  }
  if (payload.paths.length < 1 || payload.paths.length > MAX_RESIDUE_PATHS) {
    return {
      ok: false,
      error: `Selecione entre 1 e ${MAX_RESIDUE_PATHS} pastas de resíduos por vez.`
    }
  }

  const paths: string[] = []
  const seen = new Set<string>()
  for (const rawPath of payload.paths) {
    if (typeof rawPath !== 'string') {
      return { ok: false, error: 'Parâmetro inválido: cada caminho deve ser texto.' }
    }
    const trimmed = rawPath.trim()
    if (trimmed.length === 0 || trimmed.length > MAX_PATH_LENGTH) {
      return { ok: false, error: 'Parâmetro inválido: caminho vazio ou longo demais.' }
    }
    if (trimmed.includes('\u0000') || trimmed.includes('\r') || trimmed.includes('\n')) {
      return { ok: false, error: 'Parâmetro inválido: caminho com caracteres de controle.' }
    }
    const key = trimmed.toLowerCase()
    if (seen.has(key)) {
      return { ok: false, error: 'A lista contém caminhos duplicados.' }
    }
    seen.add(key)
    paths.push(trimmed)
  }
  return { ok: true, paths }
}

function busyResult(): ProgramasUninstallResult {
  return {
    ok: false,
    results: [],
    error: 'Já existe uma desinstalação em andamento. Aguarde o término e tente de novo.'
  }
}

function busyOneResult(id: string): ProgramaUninstallResult {
  return {
    id,
    name: '',
    ok: false,
    needsAdmin: false,
    exitCode: null,
    error: 'Já existe uma desinstalação em andamento. Aguarde o término e tente de novo.'
  }
}

/** Registra os canais da aba Programas. */
export function registerProgramasIpc(): void {
  ipcMain.handle(
    'programas:list',
    async (_event, ...args: unknown[]): Promise<ProgramasListResult> => {
      if (args.length > 0) {
        logger.warn('programas', 'programas:list ignorou argumentos inesperados')
        return { ok: false, error: 'Parâmetro inválido: programas:list não aceita argumentos.' }
      }
      return listProgramas()
    }
  )

  ipcMain.handle(
    'programas:uninstall',
    async (event, payload?: unknown, ...rest: unknown[]): Promise<ProgramasUninstallResult> => {
      if (rest.length > 0) {
        return { ok: false, results: [], error: 'Parâmetro inválido: argumentos demais.' }
      }
      const parsed = parseIdsPayload(payload)
      if (!parsed.ok) return { ok: false, results: [], error: parsed.error }
      if (programaUninstallInProgress) return busyResult()

      programaUninstallInProgress = true
      try {
        return await runProgramasUninstall(parsed.ids, programProgressEmitter(event.sender))
      } finally {
        programaUninstallInProgress = false
      }
    }
  )

  ipcMain.handle(
    'programas:uninstall-one',
    async (event, payload?: unknown, ...rest: unknown[]): Promise<ProgramaUninstallResult> => {
      if (rest.length > 0) {
        return {
          id: '',
          name: '',
          ok: false,
          needsAdmin: false,
          exitCode: null,
          error: 'Parâmetro inválido: argumentos demais.'
        }
      }
      const parsed = parseOnePayload(payload)
      if (!parsed.ok) {
        return {
          id: isRecord(payload) && typeof payload.id === 'string' ? payload.id : '',
          name: '',
          ok: false,
          needsAdmin: false,
          exitCode: null,
          error: parsed.error
        }
      }
      if (programaUninstallInProgress) return busyOneResult(parsed.id)

      programaUninstallInProgress = true
      try {
        return await runProgramaUninstallOne(
          parsed.id,
          parsed.elevated,
          programProgressEmitter(event.sender)
        )
      } finally {
        programaUninstallInProgress = false
      }
    }
  )

  ipcMain.handle(
    'programas:residues',
    async (_event, payload?: unknown, ...rest: unknown[]): Promise<ProgramasResiduesResult> => {
      if (rest.length > 0) {
        return { ok: false, error: 'Parâmetro inválido: argumentos demais.' }
      }
      if (!isIdPayload(payload)) {
        return { ok: false, error: 'Parâmetro inválido: use { id }.' }
      }
      return findProgramaResidues(payload.id.toLowerCase())
    }
  )

  ipcMain.handle(
    'programas:delete-residues',
    async (
      _event,
      payload?: unknown,
      ...rest: unknown[]
    ): Promise<ProgramaDeleteResiduesResult> => {
      if (rest.length > 0) {
        return {
          ok: false,
          deleted: [],
          errors: [],
          error: 'Parâmetro inválido: argumentos demais.'
        }
      }
      const parsed = parseDeleteResiduesPayload(payload)
      if (!parsed.ok) return { ok: false, deleted: [], errors: [], error: parsed.error }

      if (programaUninstallInProgress) {
        return {
          ok: false,
          deleted: [],
          errors: [],
          error: 'Aguarde a desinstalação em andamento terminar antes de excluir resíduos.'
        }
      }

      return deleteProgramaResidues(parsed.paths)
    }
  )
}
