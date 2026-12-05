import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => 'C:\\fake-userdata' } }))
vi.mock('./logger', () => ({ logger: loggerMock }))
vi.mock('./saude-discos', () => ({
  getSaudeDiscos: vi.fn(async () => ({ disks: [], volumesSemDisco: [] }))
}))

import {
  createAnaliseEspaco,
  type AnaliseEspacoDeps,
  type AnaliseEspacoOptions
} from './analiseEspaco'
import {
  normalizeCaminhoAnalise,
  type AnaliseEspacoProgress,
  type AnaliseEspacoResultado
} from '../shared/analiseEspaco'
import type { SaudeDiscoVolume } from '../shared/saude-discos'

type Tipo = 'dir' | 'file' | 'link'

interface NodeDef {
  tipo: Tipo
  size?: number
  /** Quando false, o link aparece como arquivo no dirent e só o lstat o revela. */
  reportarLink?: boolean
  filhos?: Record<string, NodeDef>
}

function chave(caminho: string): string {
  return normalizeCaminhoAnalise(caminho).toLowerCase()
}

interface FakeDeps extends Omit<AnaliseEspacoDeps, 'listarDiretorio' | 'lstat' | 'cederEventLoop'> {
  listarDiretorio: Mock<AnaliseEspacoDeps['listarDiretorio']>
  lstat: Mock<AnaliseEspacoDeps['lstat']>
  cederEventLoop: Mock<AnaliseEspacoDeps['cederEventLoop']>
}

function fakeDeps(
  raiz: string,
  definicao: NodeDef,
  overrides: Partial<Omit<AnaliseEspacoDeps, 'listarDiretorio' | 'lstat' | 'cederEventLoop'>> = {}
): FakeDeps {
  const diretorios = new Map<
    string,
    Array<{ nome: string; ehPasta: boolean; ehArquivo: boolean; ehLink: boolean }>
  >()
  const stats = new Map<string, { tipo: Tipo; size: number }>()

  function visitar(caminho: string, def: NodeDef): void {
    stats.set(chave(caminho), { tipo: def.tipo, size: def.size ?? 0 })
    if (def.tipo !== 'dir') return
    const entries: Array<{
      nome: string
      ehPasta: boolean
      ehArquivo: boolean
      ehLink: boolean
    }> = []
    for (const [nome, filho] of Object.entries(def.filhos ?? {})) {
      const caminhoFilho = `${caminho.replace(/\\+$/, '')}\\${nome}`
      visitar(caminhoFilho, filho)
      entries.push({
        nome,
        ehPasta: filho.tipo === 'dir',
        ehArquivo: filho.tipo === 'file' || (filho.tipo === 'link' && filho.reportarLink === false),
        ehLink: filho.tipo === 'link' && filho.reportarLink !== false
      })
    }
    diretorios.set(chave(caminho), entries)
  }
  visitar(raiz, definicao)

  const listarDiretorio = vi.fn(async (caminho: string) => {
    const entries = diretorios.get(chave(caminho))
    if (!entries) throw Object.assign(new Error('sem diretório'), { code: 'ENOENT' })
    return entries
  })
  const lstat = vi.fn(async (caminho: string) => {
    const stat = stats.get(chave(caminho))
    if (!stat) throw Object.assign(new Error('sem item'), { code: 'ENOENT' })
    return {
      isDirectory: () => stat.tipo === 'dir',
      isFile: () => stat.tipo === 'file',
      isSymbolicLink: () => stat.tipo === 'link',
      size: stat.size
    }
  })

  const deps: FakeDeps = {
    listarDiretorio,
    lstat,
    agora: () => 1_000,
    cederEventLoop: vi.fn(async () => undefined),
    criarId: () => 'run-teste',
    listarVolumes: async () => [],
    ...overrides
  }
  return deps
}

function volume(tipoUnidade: string, letra = 'C:'): SaudeDiscoVolume {
  return {
    letra,
    rotulo: null,
    sistemaArquivos: 'NTFS',
    tamanhoBytes: { valor: 100 },
    livreBytes: { valor: 50 },
    livrePercent: { valor: 50 },
    tipoUnidade
  }
}

function executar(
  deps: AnaliseEspacoDeps,
  options: AnaliseEspacoOptions = {},
  params: { path: string; confirmarVolumeEspecial?: boolean } = { path: 'C:\\Raiz' }
): {
  analise: ReturnType<typeof createAnaliseEspaco>
  emit: ReturnType<typeof vi.fn>
  promessa: Promise<AnaliseEspacoResultado>
} {
  const analise = createAnaliseEspaco(deps, options)
  const emit = vi.fn<(progress: AnaliseEspacoProgress) => void>()
  return { analise, emit, promessa: analise.executar(params, emit) }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('analise de espaço — árvore e totais', () => {
  it('soma a árvore, ordena as pastas filhas e monta o top de arquivos', async () => {
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: {
        'root.bin': { tipo: 'file', size: 10 },
        a: {
          tipo: 'dir',
          filhos: {
            'one.bin': { tipo: 'file', size: 20 },
            deep: { tipo: 'dir', filhos: { 'deep.bin': { tipo: 'file', size: 30 } } }
          }
        },
        b: { tipo: 'dir', filhos: { 'two.bin': { tipo: 'file', size: 5 } } }
      }
    })

    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.error).toBeUndefined()
    expect(resultado.totalBytes).toBe(65)
    expect(resultado.contagens).toMatchObject({ pastas: 3, arquivos: 4, semAcesso: 0 })
    expect(resultado.pastas.map((pasta) => [pasta.nome, pasta.bytes])).toEqual([
      ['a', 50],
      ['b', 5]
    ])
    expect(resultado.arquivos.map((arquivo) => [arquivo.nome, arquivo.bytes])).toEqual([
      ['deep.bin', 30],
      ['one.bin', 20],
      ['root.bin', 10],
      ['two.bin', 5]
    ])
    expect(resultado.outrosBytes).toBe(10)
    expect(resultado.parcial).toBe(false)
    expect(resultado.cancelado).toBe(false)
    expect(resultado.limites).toEqual({ tempo: false, entradas: false, profundidade: false })
  })

  it('não conta pastas protegidas, links e itens sem acesso nos totais', async () => {
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: {
        Windows: { tipo: 'dir', filhos: { 'x.bin': { tipo: 'file', size: 100 } } },
        '$Recycle.Bin': { tipo: 'dir', filhos: { 'y.bin': { tipo: 'file', size: 200 } } },
        'System Volume Information': {
          tipo: 'dir',
          filhos: { 'z.bin': { tipo: 'file', size: 300 } }
        },
        atalho: { tipo: 'link' },
        normal: { tipo: 'dir', filhos: { 'n.bin': { tipo: 'file', size: 7 } } }
      }
    })

    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.totalBytes).toBe(7)
    expect(resultado.contagens.pastasIgnoradas).toBe(3)
    expect(resultado.contagens.symlinksIgnorados).toBe(1)
    expect(resultado.contagens.pastas).toBe(1)
    expect(resultado.arquivos.map((arquivo) => arquivo.nome)).toEqual(['n.bin'])
  })

  it('não desce em pasta que o lstat revela como link (junction disfarçada)', async () => {
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: {
        falsa: { tipo: 'dir', filhos: { 'x.bin': { tipo: 'file', size: 50 } } },
        real: { tipo: 'dir', filhos: { 'y.bin': { tipo: 'file', size: 3 } } }
      }
    })
    const lstatOriginal = deps.lstat.getMockImplementation()!
    deps.lstat.mockImplementation(async (caminho: string) => {
      if (chave(caminho).endsWith('\\falsa')) {
        return {
          isDirectory: () => false,
          isFile: () => false,
          isSymbolicLink: () => true,
          size: 0
        }
      }
      return lstatOriginal(caminho)
    })

    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.contagens.symlinksIgnorados).toBe(1)
    expect(resultado.totalBytes).toBe(3)
    expect(resultado.arquivos.map((arquivo) => arquivo.nome)).toEqual(['y.bin'])
    expect(deps.listarDiretorio).not.toHaveBeenCalledWith(expect.stringMatching(/falsa$/i))
  })

  it('conta link revelado só pelo lstat e segue após falhas de acesso', async () => {
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: {
        'link.bin': { tipo: 'link', reportarLink: false },
        semAcesso: { tipo: 'dir', filhos: {} },
        'ok.bin': { tipo: 'file', size: 9 }
      }
    })
    const listarOriginal = deps.listarDiretorio.getMockImplementation()!
    deps.listarDiretorio.mockImplementation(async (caminho: string) => {
      if (chave(caminho).endsWith('\\semacesso')) {
        throw Object.assign(new Error('sem acesso'), { code: 'EACCES' })
      }
      return listarOriginal(caminho)
    })

    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.totalBytes).toBe(9)
    expect(resultado.contagens.symlinksIgnorados).toBe(1)
    expect(resultado.contagens.semAcesso).toBe(1)
    expect(resultado.contagens.arquivos).toBe(1)
  })
})

describe('analise de espaço — limites e cancelamento', () => {
  function arvoreComArquivos(quantidade: number): NodeDef {
    const filhos: Record<string, NodeDef> = {}
    for (let i = 0; i < quantidade; i += 1) filhos[`f${i}.bin`] = { tipo: 'file', size: 1 }
    return { tipo: 'dir', filhos }
  }

  it('limita a profundidade, marca a flag e mantém o que já foi lido', async () => {
    let atual: NodeDef = { tipo: 'dir', filhos: { 'fundo.bin': { tipo: 'file', size: 100 } } }
    for (let i = 14; i >= 1; i -= 1) atual = { tipo: 'dir', filhos: { [`d${i}`]: atual } }
    atual.filhos = { ...atual.filhos, 'raiz.bin': { tipo: 'file', size: 1 } }

    const deps = fakeDeps('C:\\Raiz', atual)
    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.limites.profundidade).toBe(true)
    expect(resultado.parcial).toBe(true)
    expect(resultado.totalBytes).toBe(1)
    expect(resultado.arquivos.map((arquivo) => arquivo.nome)).toEqual(['raiz.bin'])
  })

  it('limita o total de entradas e devolve parcial', async () => {
    const deps = fakeDeps('C:\\Raiz', arvoreComArquivos(5))
    const { promessa } = executar(deps, { maxEntries: 3 })
    const resultado = await promessa

    expect(resultado.limites.entradas).toBe(true)
    expect(resultado.parcial).toBe(true)
    expect(resultado.totalBytes).toBe(3)
    expect(resultado.contagens.entradas).toBe(3)
  })

  it('limita o tempo com relógio injetado sem descartar o lido', async () => {
    let relogio = 0
    const deps = fakeDeps('C:\\Raiz', arvoreComArquivos(10), {
      agora: () => {
        relogio += 10
        return relogio
      }
    })
    const { promessa } = executar(deps, { timeBudgetMs: 45, yieldEveryEntries: 1 })
    const resultado = await promessa

    expect(resultado.limites.tempo).toBe(true)
    expect(resultado.parcial).toBe(true)
    expect(resultado.totalBytes).toBeGreaterThan(0)
    expect(resultado.totalBytes).toBeLessThan(10)
  })

  it('cancelamento devolve parcial com cancelado: true', async () => {
    const deps = fakeDeps('C:\\Raiz', arvoreComArquivos(4), {})
    const analise = createAnaliseEspaco(deps, { yieldEveryEntries: 1 })
    let yields = 0
    deps.cederEventLoop = vi.fn(async () => {
      yields += 1
      if (yields === 2) analise.cancelar()
    })
    const emit = vi.fn()
    const resultado = await analise.executar({ path: 'C:\\Raiz' }, emit)

    expect(resultado.cancelado).toBe(true)
    expect(resultado.parcial).toBe(true)
    expect(resultado.totalBytes).toBeGreaterThan(0)
    expect(resultado.totalBytes).toBeLessThan(4)
    expect(analise.estaAtivo()).toBe(false)
  })

  it('recusa uma segunda análise concorrente sem afetar a primeira', async () => {
    let liberar!: (stat: {
      isDirectory: () => boolean
      isFile: () => boolean
      isSymbolicLink: () => boolean
      size: number
    }) => void
    const portao = new Promise<{
      isDirectory: () => boolean
      isFile: () => boolean
      isSymbolicLink: () => boolean
      size: number
    }>((resolve) => {
      liberar = resolve
    })
    const deps = fakeDeps('C:\\Raiz', { tipo: 'dir', filhos: {} })
    deps.lstat = vi.fn(async () => portao)

    const analise = createAnaliseEspaco(deps)
    const primeira = analise.executar({ path: 'C:\\Raiz' }, vi.fn())
    const segunda = await analise.executar({ path: 'C:\\Raiz' }, vi.fn())

    expect(segunda.error).toContain('análise em andamento')
    expect(analise.estaAtivo()).toBe(true)

    liberar({
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
      size: 0
    })
    const resultadoPrimeira = await primeira
    expect(resultadoPrimeira.error).toBeUndefined()
    expect(analise.estaAtivo()).toBe(false)
  })
})

describe('analise de espaço — raiz e confirmação de volume', () => {
  it('recebe requerConfirmacao sem varrer volume removível/rede', async () => {
    const deps = fakeDeps(
      'C:\\Raiz',
      { tipo: 'dir', filhos: {} },
      {
        listarVolumes: async () => [volume('Removable')]
      }
    )
    const { promessa } = executar(deps)
    const resultado = await promessa

    expect(resultado.requerConfirmacao).toBe(true)
    expect(resultado.error).toBeUndefined()
    expect(deps.listarDiretorio).not.toHaveBeenCalled()
  })

  it('varre o volume especial depois da confirmação', async () => {
    const deps = fakeDeps(
      'C:\\Raiz',
      { tipo: 'dir', filhos: {} },
      {
        listarVolumes: async () => [volume('Network')]
      }
    )
    const { promessa } = executar(
      deps,
      {},
      {
        path: 'C:\\Raiz',
        confirmarVolumeEspecial: true
      }
    )
    const resultado = await promessa

    expect(resultado.requerConfirmacao).toBeUndefined()
    expect(resultado.error).toBeUndefined()
    expect(deps.listarDiretorio).toHaveBeenCalled()
  })

  it('trata UNC como rede e falha de volumes como desconhecido', async () => {
    const unc = fakeDeps('\\\\servidor\\share', { tipo: 'dir', filhos: {} })
    const semConfirmar = await createAnaliseEspaco(unc).executar(
      { path: '\\\\servidor\\share' },
      vi.fn()
    )
    expect(semConfirmar.requerConfirmacao).toBe(true)

    const falha = fakeDeps(
      'C:\\Raiz',
      { tipo: 'dir', filhos: {} },
      {
        listarVolumes: async () => {
          throw new Error('sem volumes')
        }
      }
    )
    const resultado = await createAnaliseEspaco(falha).executar({ path: 'C:\\Raiz' }, vi.fn())
    expect(resultado.error).toBeUndefined()
    expect(resultado.requerConfirmacao).toBeUndefined()
  })

  it('recusa raiz protegida, arquivo, link e caminho inacessível', async () => {
    const protegida = fakeDeps('C:\\Windows', { tipo: 'dir', filhos: {} })
    const rWindows = await createAnaliseEspaco(protegida).executar({ path: 'C:\\Windows' }, vi.fn())
    expect(rWindows.error).toContain('protegida')
    expect(protegida.listarDiretorio).not.toHaveBeenCalled()

    const arquivo = fakeDeps('C:\\arquivo.txt', { tipo: 'file', size: 1 })
    const rArquivo = await createAnaliseEspaco(arquivo).executar(
      { path: 'C:\\arquivo.txt' },
      vi.fn()
    )
    expect(rArquivo.error).toContain('pasta')

    const link = fakeDeps('C:\\atalho', { tipo: 'link' })
    const rLink = await createAnaliseEspaco(link).executar({ path: 'C:\\atalho' }, vi.fn())
    expect(rLink.error).toContain('link')

    const inexistente = fakeDeps('C:\\Raiz', { tipo: 'dir', filhos: {} })
    const rInexistente = await createAnaliseEspaco(inexistente).executar(
      { path: 'C:\\NaoExiste' },
      vi.fn()
    )
    expect(rInexistente.error).toBeTruthy()
    expect(inexistente.listarDiretorio).not.toHaveBeenCalled()
  })

  it('recusa payload inválido sem tocar no fs', async () => {
    const deps = fakeDeps('C:\\Raiz', { tipo: 'dir', filhos: {} })
    const resultado = await createAnaliseEspaco(deps).executar(
      { path: 'C:\\Raiz\\..\\Windows' },
      vi.fn()
    )
    expect(resultado.error).toBeTruthy()
    expect(deps.lstat).not.toHaveBeenCalled()
  })
})

describe('analise de espaço — progresso e logs', () => {
  it('emite o primeiro progresso na hora e não um evento por arquivo', async () => {
    const emit = vi.fn<(progress: AnaliseEspacoProgress) => void>()
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [`f${i}.bin`, { tipo: 'file', size: i + 1 }])
      )
    })
    deps.listarDiretorio.mockImplementation(async () => {
      expect(emit).toHaveBeenCalled()
      return Array.from({ length: 12 }, (_, i) => ({
        nome: `f${i}.bin`,
        ehPasta: false,
        ehArquivo: true,
        ehLink: false
      }))
    })

    const analise = createAnaliseEspaco(deps, { progressThrottleMs: 1_000 })
    await analise.executar({ path: 'C:\\Raiz' }, emit)

    expect(emit).toHaveBeenCalledTimes(1)
    const primeiro = emit.mock.calls[0][0]
    expect(primeiro).toMatchObject({ runId: 'run-teste', entradas: 0, bytes: 0 })
    expect(primeiro).not.toHaveProperty('raiz')
  })

  it('registra só contagens/flags no log, nunca o caminho', async () => {
    const deps = fakeDeps('C:\\Raiz', {
      tipo: 'dir',
      filhos: { 'segredo-do-usuario.bin': { tipo: 'file', size: 3 } }
    })
    await createAnaliseEspaco(deps).executar({ path: 'C:\\Raiz' }, vi.fn())

    expect(loggerMock.info).toHaveBeenCalled()
    const serializado = JSON.stringify(loggerMock.info.mock.calls)
    expect(serializado).not.toContain('C:\\\\Raiz')
    expect(serializado).not.toContain('segredo-do-usuario')
  })
})
