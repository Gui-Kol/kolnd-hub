import { describe, expect, it } from 'vitest'
import {
  ANALISE_MAX_DEPTH,
  ANALISE_MAX_ENTRIES,
  ANALISE_MAX_PATH_LENGTH,
  ANALISE_PROGRESS_THROTTLE_MS,
  ANALISE_TIME_BUDGET_MS,
  ANALISE_TOP_ARQUIVOS,
  ANALISE_TOP_PASTAS,
  ANALISE_YIELD_EVERY_ENTRIES,
  classifyRaizEspecial,
  devePularPasta,
  inserirTopArquivo,
  isCaminhoAbsolutoAnalise,
  isCaminhoDentroDaRaiz,
  mesclarTopPastas,
  normalizeAnaliseEspacoParams,
  normalizeCaminhoAnalise,
  type AnaliseEspacoArquivo,
  type AnaliseEspacoPasta
} from './analiseEspaco'
import type { SaudeDiscoVolume } from './saude-discos'

function volume(over: Partial<SaudeDiscoVolume> = {}): SaudeDiscoVolume {
  return {
    letra: 'C:',
    rotulo: null,
    sistemaArquivos: 'NTFS',
    tamanhoBytes: { valor: 100 },
    livreBytes: { valor: 50 },
    livrePercent: { valor: 50 },
    tipoUnidade: 'Fixed',
    ...over
  }
}

function pasta(caminho: string, bytes: number): AnaliseEspacoPasta {
  return { caminho, nome: caminho.split('\\').pop() ?? caminho, bytes }
}

function arquivo(caminho: string, bytes: number): AnaliseEspacoArquivo {
  return { caminho, nome: caminho.split('\\').pop() ?? caminho, bytes }
}

describe('constantes da análise de espaço', () => {
  it('mantém os limites decididos no plano', () => {
    expect(ANALISE_MAX_DEPTH).toBe(12)
    expect(ANALISE_MAX_ENTRIES).toBe(250_000)
    expect(ANALISE_TIME_BUDGET_MS).toBe(60_000)
    expect(ANALISE_TOP_PASTAS).toBe(20)
    expect(ANALISE_TOP_ARQUIVOS).toBe(20)
    expect(ANALISE_PROGRESS_THROTTLE_MS).toBe(150)
    expect(ANALISE_YIELD_EVERY_ENTRIES).toBe(500)
    expect(ANALISE_MAX_PATH_LENGTH).toBe(4096)
  })
})

describe('normalizeAnaliseEspacoParams', () => {
  it('aceita somente path absoluto e a confirmação opcional', () => {
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\Jogos' })).toEqual({ path: 'C:\\Jogos' })
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\', confirmarVolumeEspecial: true })).toEqual({
      path: 'C:\\',
      confirmarVolumeEspecial: true
    })
    expect(normalizeAnaliseEspacoParams({ path: '//servidor/share/pasta' })).toEqual({
      path: '\\\\servidor\\share\\pasta'
    })
  })

  it('recusa chave extra, formato errado e confirmação não booleana', () => {
    expect(normalizeAnaliseEspacoParams(null)).toBeNull()
    expect(normalizeAnaliseEspacoParams([])).toBeNull()
    expect(normalizeAnaliseEspacoParams({})).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\a', extra: 1 })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 10 })).toBeNull()
    expect(
      normalizeAnaliseEspacoParams({ path: 'C:\\a', confirmarVolumeEspecial: 'sim' })
    ).toBeNull()
  })

  it('recusa caminho relativo, com . ou .., controle ou acima de 4096', () => {
    expect(normalizeAnaliseEspacoParams({ path: 'Jogos' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:Jogos' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: '\\Jogos' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\Jogos\\..\\Windows' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\Jogos\\.. \\Windows' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\Jogos\\.\\Sub' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\a\u0000b' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: 'C:\\a\nb' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: `C:\\${'a'.repeat(4096)}` })).toBeNull()
  })

  it('aceita UNC com compartilhamento e recusa UNC sem share', () => {
    expect(normalizeAnaliseEspacoParams({ path: '\\\\servidor\\share' })).not.toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: '\\\\servidor\\share\\pasta' })).not.toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: '\\\\servidor' })).toBeNull()
    expect(normalizeAnaliseEspacoParams({ path: '\\\\servidor\\' })).toBeNull()
  })
})

describe('normalizeCaminhoAnalise / isCaminhoAbsolutoAnalise', () => {
  it('normaliza barras e o separador final, preservando a raiz', () => {
    expect(normalizeCaminhoAnalise('C:/Jogos/Steam/')).toBe('C:\\Jogos\\Steam')
    expect(normalizeCaminhoAnalise('C:\\Jogos\\\\Steam')).toBe('C:\\Jogos\\Steam')
    expect(normalizeCaminhoAnalise('C:\\')).toBe('C:\\')
    expect(normalizeCaminhoAnalise('C:\\\\')).toBe('C:\\')
    expect(normalizeCaminhoAnalise('\\\\servidor\\share\\')).toBe('\\\\servidor\\share')
    expect(normalizeCaminhoAnalise('   ')).toBe('')
  })

  it('reconhece absolutos de unidade e UNC', () => {
    expect(isCaminhoAbsolutoAnalise('C:\\Jogos')).toBe(true)
    expect(isCaminhoAbsolutoAnalise('d:/Jogos')).toBe(true)
    expect(isCaminhoAbsolutoAnalise('\\\\servidor\\share\\pasta')).toBe(true)
    expect(isCaminhoAbsolutoAnalise('Jogos\\Steam')).toBe(false)
    expect(isCaminhoAbsolutoAnalise('C:Jogos')).toBe(false)
    expect(isCaminhoAbsolutoAnalise('\\\\servidor')).toBe(false)
  })
})

describe('isCaminhoDentroDaRaiz', () => {
  it('não confunde C:\\Foo com C:\\Foobar', () => {
    expect(isCaminhoDentroDaRaiz('C:\\Foo', 'C:\\Foo')).toBe(true)
    expect(isCaminhoDentroDaRaiz('C:\\Foo\\Bar', 'C:\\Foo')).toBe(true)
    expect(isCaminhoDentroDaRaiz('C:\\Foo\\Bar', 'C:\\Foo\\')).toBe(true)
    expect(isCaminhoDentroDaRaiz('c:\\foo\\bar', 'C:\\FOO')).toBe(true)
    expect(isCaminhoDentroDaRaiz('C:\\Foobar', 'C:\\Foo')).toBe(false)
    expect(isCaminhoDentroDaRaiz('C:\\Foobar\\x', 'C:\\Foo')).toBe(false)
    expect(isCaminhoDentroDaRaiz('C:\\Foo', 'C:\\Foo\\Bar')).toBe(false)
    expect(isCaminhoDentroDaRaiz('C:\\Foo\\..\\Windows', 'C:\\Foo')).toBe(false)
    expect(isCaminhoDentroDaRaiz('C:\\Foo\\.\\Bar', 'C:\\Foo')).toBe(false)
  })

  it('trata a raiz da unidade e UNC corretamente', () => {
    expect(isCaminhoDentroDaRaiz('C:\\Windows', 'C:\\')).toBe(true)
    expect(isCaminhoDentroDaRaiz('C:\\', 'C:\\')).toBe(true)
    expect(isCaminhoDentroDaRaiz('D:\\Foo', 'C:\\')).toBe(false)
    expect(isCaminhoDentroDaRaiz('\\\\servidor\\share\\a', '\\\\servidor\\share')).toBe(true)
    expect(isCaminhoDentroDaRaiz('\\\\servidor\\share2\\a', '\\\\servidor\\share')).toBe(false)
  })
})

describe('devePularPasta', () => {
  it('compara o basename em caixa mista', () => {
    expect(devePularPasta('Windows')).toBe(true)
    expect(devePularPasta('WINDOWS')).toBe(true)
    expect(devePularPasta('$Recycle.Bin')).toBe(true)
    expect(devePularPasta('$RECYCLE.BIN')).toBe(true)
    expect(devePularPasta('System Volume Information')).toBe(true)
    expect(devePularPasta('system volume information')).toBe(true)
    expect(devePularPasta('C:\\Windows\\')).toBe(true)
    expect(devePularPasta('D:/$Recycle.Bin')).toBe(true)
    expect(devePularPasta('Windows.old')).toBe(false)
    expect(devePularPasta('Meus Jogos')).toBe(false)
  })
})

describe('classifyRaizEspecial', () => {
  it('classifica UNC como rede e consulta o DriveType pela letra', () => {
    expect(classifyRaizEspecial('\\\\servidor\\share\\jogos', [])).toBe('rede')
    expect(classifyRaizEspecial('C:\\Jogos', [volume()])).toBeNull()
    expect(
      classifyRaizEspecial('D:\\Jogos', [volume({ letra: 'D:', tipoUnidade: 'Removable' })])
    ).toBe('removivel')
    expect(
      classifyRaizEspecial('E:\\Jogos', [volume({ letra: 'E:', tipoUnidade: 'Network' })])
    ).toBe('rede')
    expect(
      classifyRaizEspecial('F:\\Jogos', [volume({ letra: 'F:', tipoUnidade: null })])
    ).toBeNull()
    expect(classifyRaizEspecial('G:\\Jogos', [])).toBeNull()
  })
})

describe('mesclarTopPastas', () => {
  it('ordena por bytes, deduplica e respeita o limite', () => {
    const atual = [pasta('C:\\a', 10), pasta('C:\\b', 30)]
    const novos = [pasta('C:\\b', 35), pasta('C:\\c', 20), pasta('D:\\d', 5)]
    expect(mesclarTopPastas(atual, novos, 2)).toEqual([pasta('C:\\b', 35), pasta('C:\\c', 20)])
    expect(mesclarTopPastas(atual, novos, 10).map((item) => item.caminho)).toEqual([
      'C:\\b',
      'C:\\c',
      'C:\\a',
      'D:\\d'
    ])
    expect(mesclarTopPastas(atual, novos, 0)).toEqual([])
  })
})

describe('inserirTopArquivo', () => {
  it('mantém a lista fixa ordenada e sem duplicatas', () => {
    let lista: AnaliseEspacoArquivo[] = []
    lista = inserirTopArquivo(lista, arquivo('C:\\a.bin', 10), 2)
    lista = inserirTopArquivo(lista, arquivo('C:\\b.bin', 30), 2)
    lista = inserirTopArquivo(lista, arquivo('C:\\c.bin', 20), 2)
    expect(lista.map((item) => item.caminho)).toEqual(['C:\\b.bin', 'C:\\c.bin'])

    lista = inserirTopArquivo(lista, arquivo('C:\\b.bin', 40), 2)
    expect(lista[0]).toEqual(arquivo('C:\\b.bin', 40))
    expect(lista).toHaveLength(2)
  })

  it('ignora valor inválido sem alterar a lista', () => {
    const lista = [arquivo('C:\\a.bin', 10)]
    expect(inserirTopArquivo(lista, arquivo('C:\\b.bin', Number.NaN))).toBe(lista)
    expect(inserirTopArquivo(lista, arquivo('C:\\b.bin', -1))).toBe(lista)
  })
})
