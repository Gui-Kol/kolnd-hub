import { extname, win32 } from 'path'
import { isPathInsideOrEqual, isSafeInputPath, isUncPath } from './paths'
import { READ_ALLOWED_EXTENSIONS, READ_MAX_BYTES } from './readFile'

/**
 * Criação e listagem de arquivos (task 05).
 *
 * - `writeTextFile` é SOMENTE CRIAÇÃO: usa `flag:'wx'` e recusa sobrescrever
 *   (nem `stat` antes do write, para não abrir janela de corrida). O caminho
 *   precisa ser absoluto, sob as raízes permitidas e com o pai já existente.
 * - `listDirectory` não recursa, devolve no máximo 200 entradas e pula nomes
 *   ocultos, `~$` e reparse points, como a busca já faz.
 * - Nenhum módulo aqui importa Electron: o `fs` é injetado para os testes.
 */

export const LIST_MAX_ENTRIES = 200

export interface FileToolsStat {
  size: number
  isFile: () => boolean
  isDirectory: () => boolean
  isSymbolicLink: () => boolean
}

export interface FileToolsDirent {
  name: string
  isFile: () => boolean
  isDirectory: () => boolean
  isSymbolicLink: () => boolean
}

export interface FileToolsFs {
  realpath: (path: string) => Promise<string>
  lstat: (path: string) => Promise<FileToolsStat>
  /** `wx` falha com EEXIST quando o arquivo já existe: sem sobrescrita. */
  writeFile: (
    path: string,
    data: string,
    options: { encoding: 'utf8'; flag: 'wx' }
  ) => Promise<void>
  readdir: (path: string, options: { withFileTypes: true }) => Promise<FileToolsDirent[]>
}

export interface FileToolsDeps {
  fs: FileToolsFs
  roots: string[]
}

export interface WriteFileInput {
  path: string
  content: string
}

export interface WriteFileResult {
  path: string
  bytes: number
}

export type DirectoryEntryKind = 'file' | 'directory'

export interface DirectoryEntry {
  name: string
  kind: DirectoryEntryKind
}

export interface ListDirectoryResult {
  path: string
  entries: DirectoryEntry[]
  truncated: boolean
}

function rootsOf(deps: FileToolsDeps): string[] {
  return deps.roots.filter((root) => typeof root === 'string' && root.length > 0)
}

function extensionAllowed(path: string): boolean {
  return (READ_ALLOWED_EXTENSIONS as readonly string[]).includes(extname(path).toLowerCase())
}

function isEexist(err: unknown): boolean {
  return Boolean(err) && typeof err === 'object' && (err as { code?: unknown }).code === 'EEXIST'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function writeTextFile(
  deps: FileToolsDeps,
  input: WriteFileInput
): Promise<WriteFileResult> {
  const inputPath = typeof input?.path === 'string' ? input.path.trim() : ''
  const content = typeof input?.content === 'string' ? input.content : null
  if (!inputPath) throw new Error('Caminho vazio.')
  if (content === null) throw new Error('O conteúdo precisa ser texto.')
  if (isUncPath(inputPath)) throw new Error('Caminho UNC não é permitido.')
  if (!isSafeInputPath(inputPath)) {
    throw new Error('Caminho inválido: use um caminho absoluto, sem "..".')
  }

  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > READ_MAX_BYTES) throw new Error('O conteúdo excede o limite de 1 MB.')

  const parentInput = win32.dirname(inputPath)
  if (!parentInput || parentInput === inputPath) {
    throw new Error('Caminho inválido: informe o arquivo dentro de uma pasta.')
  }

  let parentResolved: string
  try {
    parentResolved = await deps.fs.realpath(parentInput)
  } catch (err) {
    throw new Error(`A pasta de destino não existe ou não é acessível: ${errorMessage(err)}`, {
      cause: err
    })
  }
  if (isUncPath(parentResolved)) throw new Error('Caminho UNC não é permitido.')

  const roots = rootsOf(deps)
  if (!roots.some((root) => isPathInsideOrEqual(root, parentResolved))) {
    throw new Error('Pasta de destino fora das raízes permitidas.')
  }

  const parentStat = await deps.fs.lstat(parentResolved)
  if (parentStat.isSymbolicLink()) throw new Error('A pasta de destino é um reparse point.')
  if (!parentStat.isDirectory()) throw new Error('A pasta de destino não é uma pasta.')

  const destination = win32.join(parentResolved, win32.basename(inputPath))
  if (!extensionAllowed(destination)) {
    throw new Error(
      `Extensão não permitida para escrita. Aceitas: ${READ_ALLOWED_EXTENSIONS.join(', ')}.`
    )
  }

  try {
    await deps.fs.writeFile(destination, content, { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    if (isEexist(err)) {
      throw new Error(`O arquivo já existe; sobrescrever não é permitido: ${destination}`, {
        cause: err
      })
    }
    throw new Error(`Falha ao criar o arquivo: ${errorMessage(err)}`, { cause: err })
  }

  return { path: destination, bytes }
}

export async function listDirectory(
  deps: FileToolsDeps,
  input: { path: string }
): Promise<ListDirectoryResult> {
  const inputPath = typeof input?.path === 'string' ? input.path.trim() : ''
  if (!inputPath) throw new Error('Caminho vazio.')
  if (isUncPath(inputPath)) throw new Error('Caminho UNC não é permitido.')
  if (!isSafeInputPath(inputPath)) {
    throw new Error('Caminho inválido: use um caminho absoluto, sem "..".')
  }

  const resolved = await deps.fs.realpath(inputPath)
  if (isUncPath(resolved)) throw new Error('Caminho UNC não é permitido.')

  const roots = rootsOf(deps)
  if (!roots.some((root) => isPathInsideOrEqual(root, resolved))) {
    throw new Error('Pasta fora das raízes permitidas.')
  }

  const stat = await deps.fs.lstat(resolved)
  if (stat.isSymbolicLink()) throw new Error('Reparse point não é permitido.')
  if (!stat.isDirectory()) throw new Error('O caminho não é uma pasta.')

  let dirents: FileToolsDirent[]
  try {
    dirents = await deps.fs.readdir(resolved, { withFileTypes: true })
  } catch (err) {
    throw new Error(`Falha ao ler a pasta: ${errorMessage(err)}`, { cause: err })
  }

  const eligible: DirectoryEntry[] = []
  for (const entry of dirents) {
    if (entry.isSymbolicLink()) continue
    if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue
    const kind: DirectoryEntryKind | null = entry.isDirectory()
      ? 'directory'
      : entry.isFile()
        ? 'file'
        : null
    if (!kind) continue
    eligible.push({ name: entry.name, kind })
  }

  // Ordena antes de cortar: pastas primeiro e nomes estáveis, para o limite
  // não esconder justamente as pastas quando há muitos arquivos.
  eligible.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'pt-BR'))

  return {
    path: resolved,
    entries: eligible.slice(0, LIST_MAX_ENTRIES),
    truncated: eligible.length > LIST_MAX_ENTRIES
  }
}
