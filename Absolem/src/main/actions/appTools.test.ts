import { describe, expect, it, vi } from 'vitest'
import {
  APP_SEARCH_MAX_RESULTS,
  normalizeAppName,
  resolveOpenFolderTarget,
  searchAppNames,
  type OpenFolderFs
} from './appTools'

/**
 * Busca de apps e alvo de abertura (T2) sem catálogo/Electron reais.
 */

const ROOT = 'C:\\Users\\Ana\\Documents'
const ROOTS = [ROOT]

function createFs(overrides: Partial<OpenFolderFs> = {}): OpenFolderFs {
  return {
    realpath: vi.fn(async () => 'C:\\Users\\Ana\\Documents\\relatorio.txt'),
    lstat: vi.fn(async () => ({
      isFile: () => true,
      isDirectory: () => false,
      isSymbolicLink: () => false
    })),
    ...overrides
  }
}

describe('busca de aplicativos', () => {
  it('normaliza sem acento, caixa e espaços extras', () => {
    expect(normalizeAppName('  Configurações  ')).toBe('configuracoes')
    expect(normalizeAppName('BLOCO   de Notas')).toBe('bloco de notas')
    expect(normalizeAppName('Ação')).toBe('acao')
  })

  it('encontra nome exato ignorando acento e caixa', () => {
    const names = ['Configurações', 'Bloco de Notas', 'Calculadora']

    expect(searchAppNames(names, 'configuracoes')).toEqual(['Configurações'])
    expect(searchAppNames(names, 'BLOCO')).toEqual(['Bloco de Notas'])
  })

  it('aceita parte do nome e início de palavra', () => {
    const names = ['Bloco de Notas', 'Calculadora', 'Paint']

    expect(searchAppNames(names, 'notas')).toEqual(['Bloco de Notas'])
    expect(searchAppNames(names, 'calc')).toEqual(['Calculadora'])
  })

  it('faz busca fuzzy por subsequência', () => {
    expect(searchAppNames(['Bloco de Notas'], 'bln')).toEqual(['Bloco de Notas'])
  })

  it('devolve no máximo 20 nomes, sem duplicatas', () => {
    const names = [
      ...Array.from({ length: 40 }, (_, index) => `Aplicativo ${index + 1}`),
      'Bloco de Notas',
      'bloco de notas',
      'BLOCO DE NOTAS'
    ]

    const result = searchAppNames(names, 'bloco')

    expect(result).toEqual(['Bloco de Notas'])
    expect(searchAppNames(names, 'aplicativo')).toHaveLength(APP_SEARCH_MAX_RESULTS)
  })

  it('consulta vazia ou sem correspondência devolve lista vazia', () => {
    expect(searchAppNames(['Paint'], '   ')).toEqual([])
    expect(searchAppNames(['Paint'], 'inexistente')).toEqual([])
  })
})

describe('abertura de pasta', () => {
  it('classifica arquivo e pasta sob a raiz', async () => {
    const fileFs = createFs()
    await expect(
      resolveOpenFolderTarget(
        { fs: fileFs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\relatorio.txt' }
      )
    ).resolves.toEqual({ path: 'C:\\Users\\Ana\\Documents\\relatorio.txt', kind: 'file' })

    const dirFs = createFs({
      realpath: vi.fn(async () => ROOT),
      lstat: vi.fn(async () => ({
        isFile: () => false,
        isDirectory: () => true,
        isSymbolicLink: () => false
      }))
    })
    await expect(
      resolveOpenFolderTarget({ fs: dirFs, roots: ROOTS }, { path: ROOT })
    ).resolves.toEqual({ path: ROOT, kind: 'directory' })
  })

  it('recusa caminho fora das raízes', async () => {
    const fs = createFs({ realpath: vi.fn(async () => 'C:\\Users\\Ana\\Desktop\\segredo.txt') })

    await expect(
      resolveOpenFolderTarget(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Desktop\\segredo.txt' }
      )
    ).rejects.toThrow(/raízes permitidas/)
  })

  it('recusa UNC e ".." antes do realpath', async () => {
    const fs = createFs()

    await expect(
      resolveOpenFolderTarget({ fs, roots: ROOTS }, { path: '\\\\servidor\\share' })
    ).rejects.toThrow(/UNC/)
    await expect(
      resolveOpenFolderTarget(
        { fs, roots: ROOTS },
        { path: 'C:\\Users\\Ana\\Documents\\..\\segredo.txt' }
      )
    ).rejects.toThrow(/inválido/)
    expect(fs.realpath).not.toHaveBeenCalled()
  })

  it('recusa reparse point', async () => {
    const fs = createFs({
      lstat: vi.fn(async () => ({
        isFile: () => false,
        isDirectory: () => true,
        isSymbolicLink: () => true
      }))
    })

    await expect(resolveOpenFolderTarget({ fs, roots: ROOTS }, { path: ROOT })).rejects.toThrow(
      /Reparse point/
    )
  })

  it('recusa caminho que não é arquivo nem pasta', async () => {
    const fs = createFs({
      lstat: vi.fn(async () => ({
        isFile: () => false,
        isDirectory: () => false,
        isSymbolicLink: () => false
      }))
    })

    await expect(resolveOpenFolderTarget({ fs, roots: ROOTS }, { path: ROOT })).rejects.toThrow(
      /não é arquivo nem pasta/
    )
  })
})
