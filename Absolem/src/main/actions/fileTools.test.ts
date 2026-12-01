import { describe, expect, it, vi } from 'vitest'
import { READ_MAX_BYTES } from './readFile'
import {
  LIST_MAX_ENTRIES,
  listDirectory,
  writeTextFile,
  type FileToolsDirent,
  type FileToolsFs
} from './fileTools'

/**
 * Criação/listagem (T1) com `fs` fake: nenhum arquivo real é criado ou lido.
 */

const ROOT = 'C:\\Users\\Ana\\Documents'
const ROOTS = [ROOT]

function dirent(name: string, kind: 'file' | 'directory' | 'link' = 'file'): FileToolsDirent {
  return {
    name,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => kind === 'link'
  }
}

function createFs(overrides: Partial<FileToolsFs> = {}): FileToolsFs {
  return {
    realpath: vi.fn(async () => ROOT),
    lstat: vi.fn(async () => ({
      size: 0,
      isFile: () => false,
      isDirectory: () => true,
      isSymbolicLink: () => false
    })),
    writeFile: vi.fn(async () => undefined),
    readdir: vi.fn(async () => []),
    ...overrides
  }
}

function eexist(): NodeJS.ErrnoException {
  return Object.assign(new Error('EEXIST: file already exists'), { code: 'EEXIST' })
}

describe('write_file', () => {
  it('cria um arquivo novo com UTF-8 e flag wx', async () => {
    const fs = createFs()

    const result = await writeTextFile(
      { fs, roots: ROOTS },
      { path: 'C:\\Users\\Ana\\Documents\\nota.txt', content: 'olá' }
    )

    expect(result).toEqual({
      path: 'C:\\Users\\Ana\\Documents\\nota.txt',
      bytes: Buffer.byteLength('olá', 'utf8')
    })
    expect(fs.writeFile).toHaveBeenCalledWith('C:\\Users\\Ana\\Documents\\nota.txt', 'olá', {
      encoding: 'utf8',
      flag: 'wx'
    })
  })

  it('recusa caminho fora das raízes antes de escrever', async () => {
    const fs = createFs({ realpath: vi.fn(async () => 'C:\\Users\\Ana\\Desktop') })

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Desktop\\nota.txt', content: 'x' }
      )
    ).rejects.toThrow(/raízes permitidas/)
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('recusa UNC antes de tocar no disco', async () => {
    const fs = createFs()

    await expect(
      writeTextFile({ fs, roots: ROOTS }, { path: '\\\\servidor\\share\\nota.txt', content: 'x' })
    ).rejects.toThrow(/UNC/)
    expect(fs.realpath).not.toHaveBeenCalled()
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('recusa caminho com ".."', async () => {
    const fs = createFs()

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\..\\segredo.txt', content: 'x' }
      )
    ).rejects.toThrow(/inválido/)
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('recusa sobrescrever arquivo existente (EEXIST)', async () => {
    const fs = createFs({ writeFile: vi.fn(async () => Promise.reject(eexist())) })

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\nota.txt', content: 'x' }
      )
    ).rejects.toThrow(/já existe.*sobrescrever/)
  })

  it('recusa extensão fora da allowlist de texto', async () => {
    const fs = createFs()

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\malware.exe', content: 'x' }
      )
    ).rejects.toThrow(/Extensão não permitida/)
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('recusa conteúdo acima de 1 MB sem escrever', async () => {
    const fs = createFs()

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\grande.txt', content: 'a'.repeat(READ_MAX_BYTES + 1) }
      )
    ).rejects.toThrow(/1 MB/)
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it('recusa pai inexistente com erro claro', async () => {
    const fs = createFs({
      realpath: vi.fn(async () => Promise.reject(new Error('ENOENT')))
    })

    await expect(
      writeTextFile(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\sumiu\\nota.txt', content: 'x' }
      )
    ).rejects.toThrow(/pasta de destino não existe/)
    expect(fs.writeFile).not.toHaveBeenCalled()
  })
})

describe('list_directory', () => {
  it('lista no máximo 200 entradas e ignora ocultos, ~$ e reparse points', async () => {
    const entries: FileToolsDirent[] = Array.from({ length: LIST_MAX_ENTRIES + 30 }, (_, index) =>
      dirent(`arquivo-${index}.txt`)
    )
    entries.push(dirent('.oculto'), dirent('~$temporario.docx'), dirent('link.txt', 'link'))
    entries.push(dirent('subpasta', 'directory'))
    const fs = createFs({ readdir: vi.fn(async () => entries) })

    const result = await listDirectory({ fs, roots: ROOTS }, { path: ROOT })

    expect(result.entries).toHaveLength(LIST_MAX_ENTRIES)
    expect(result.truncated).toBe(true)
    expect(result.entries.some((entry) => entry.name.startsWith('.'))).toBe(false)
    expect(result.entries.some((entry) => entry.name.startsWith('~$'))).toBe(false)
    expect(result.entries.some((entry) => entry.name === 'link.txt')).toBe(false)
    expect(result.entries).toContainEqual({ name: 'subpasta', kind: 'directory' })
    expect(result.entries[0]?.kind).toBe('directory')
  })

  it('não marca truncamento quando cabe no limite', async () => {
    const entries = Array.from({ length: LIST_MAX_ENTRIES }, (_, index) =>
      dirent(`arquivo-${index}.txt`)
    )
    const fs = createFs({ readdir: vi.fn(async () => entries) })

    const result = await listDirectory({ fs, roots: ROOTS }, { path: ROOT })

    expect(result.entries).toHaveLength(LIST_MAX_ENTRIES)
    expect(result.truncated).toBe(false)
  })

  it('recusa pasta fora das raízes', async () => {
    const fs = createFs({ realpath: vi.fn(async () => 'C:\\Users\\Ana\\Desktop') })

    await expect(
      listDirectory({ fs, roots: ROOTS }, { path: 'C:\\Users\\Ana\\Desktop' })
    ).rejects.toThrow(/raízes permitidas/)
    expect(fs.readdir).not.toHaveBeenCalled()
  })

  it('recusa UNC e ".." antes do realpath', async () => {
    const fs = createFs()

    await expect(
      listDirectory({ fs, roots: ROOTS }, { path: '\\\\servidor\\share' })
    ).rejects.toThrow(/UNC/)
    await expect(
      listDirectory({ fs, roots: ROOTS }, { path: 'C:\\Users\\Ana\\Documents\\..' })
    ).rejects.toThrow(/inválido/)
    expect(fs.realpath).not.toHaveBeenCalled()
  })

  it('recusa caminho que não é pasta', async () => {
    const fs = createFs({
      lstat: vi.fn(async () => ({
        size: 10,
        isFile: () => true,
        isDirectory: () => false,
        isSymbolicLink: () => false
      }))
    })

    await expect(
      listDirectory({ fs, roots: ROOTS }, { path: 'C:\\Users\\Ana\\Documents\\nota.txt' })
    ).rejects.toThrow(/não é uma pasta/)
  })
})
