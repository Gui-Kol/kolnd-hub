import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  openPath: vi.fn(async (_caminho: string) => ''),
  showItemInFolder: vi.fn(),
  logWarn: vi.fn(),
  logInfo: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\fake-userdata' },
  shell: {
    openPath: mocks.openPath,
    showItemInFolder: mocks.showItemInFolder
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))

vi.mock('../logger', () => ({
  logger: {
    info: mocks.logInfo,
    warn: mocks.logWarn,
    error: vi.fn(),
    debug: vi.fn()
  }
}))

import { registerAnaliseEspacoIpc } from './analiseEspaco'
import type { AnaliseEspacoStat, AnaliseEspaco } from '../analiseEspaco'
import type { AnaliseEspacoProgress, AnaliseEspacoResultado } from '../../shared/analiseEspaco'

function progresso(over: Partial<AnaliseEspacoProgress> = {}): AnaliseEspacoProgress {
  return {
    runId: 'run-1',
    entradas: 0,
    pastas: 0,
    arquivos: 0,
    bytes: 0,
    semAcesso: 0,
    pastasIgnoradas: 0,
    symlinksIgnorados: 0,
    decorridoMs: 0,
    limites: { tempo: false, entradas: false, profundidade: false },
    ...over
  }
}

function resultado(over: Partial<AnaliseEspacoResultado> = {}): AnaliseEspacoResultado {
  return {
    raiz: 'C:\\Raiz',
    runId: 'run-1',
    at: '2026-12-04T12:00:00.000Z',
    duracaoMs: 10,
    totalBytes: 0,
    pastas: [],
    arquivos: [],
    outrosBytes: 0,
    contagens: {
      entradas: 0,
      pastas: 0,
      arquivos: 0,
      semAcesso: 0,
      pastasIgnoradas: 0,
      symlinksIgnorados: 0
    },
    limites: { tempo: false, entradas: false, profundidade: false },
    cancelado: false,
    parcial: false,
    ...over
  }
}

interface FakeConfig {
  resultado?: Partial<AnaliseEspacoResultado>
  ativo?: boolean
  executar?: AnaliseEspaco['executar']
  cancelar?: AnaliseEspaco['cancelar']
}

function criarAnaliseFake(config: FakeConfig = {}): {
  analise: AnaliseEspaco
  executar: Mock<AnaliseEspaco['executar']>
  cancelar: Mock<AnaliseEspaco['cancelar']>
  estaAtivo: Mock<AnaliseEspaco['estaAtivo']>
} {
  const executar = vi.fn<AnaliseEspaco['executar']>(
    config.executar ??
      (async (_params, emit) => {
        emit(progresso())
        return resultado(config.resultado)
      })
  )
  const cancelar = vi.fn<AnaliseEspaco['cancelar']>(
    config.cancelar ?? (() => ({ ok: true, cancelado: true }))
  )
  const estaAtivo = vi.fn<AnaliseEspaco['estaAtivo']>(() => config.ativo ?? false)
  return { analise: { executar, cancelar, estaAtivo }, executar, cancelar, estaAtivo }
}

function stat(kind: 'dir' | 'file' | 'link' | 'other'): AnaliseEspacoStat {
  return {
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'link',
    size: 0
  }
}

function evento(destruido = false): {
  sender: { isDestroyed: () => boolean; send: Mock }
  send: Mock
} {
  const send = vi.fn()
  return { sender: { isDestroyed: () => destruido, send }, send }
}

function registrar(
  analise: AnaliseEspaco,
  lstatImpl: (caminho: string) => Promise<AnaliseEspacoStat> = async () => stat('dir')
): { lstat: Mock<(caminho: string) => Promise<AnaliseEspacoStat>> } {
  const lstat = vi.fn(lstatImpl)
  registerAnaliseEspacoIpc({
    criarAnalise: () => analise,
    lstat,
    openPath: mocks.openPath,
    revealItem: mocks.showItemInFolder
  })
  return { lstat }
}

function chamar(canal: string, sender: unknown, ...args: unknown[]): unknown {
  return mocks.handlers.get(canal)?.({ sender }, ...args)
}

async function iniciar(): Promise<void> {
  const { sender } = evento()
  const resposta = (await chamar('analise-espaco:start', sender, {
    path: 'C:\\Raiz'
  })) as { ok: boolean }
  expect(resposta.ok).toBe(true)
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.openPath.mockResolvedValue('')
})

describe('analise-espaco:start', () => {
  it('valida o payload, executa e envia o progresso ao sender que pediu', async () => {
    const { analise, executar } = criarAnaliseFake()
    registrar(analise)
    const { sender, send } = evento()

    const resposta = (await chamar('analise-espaco:start', sender, {
      path: 'C:/Raiz/'
    })) as { ok: boolean; resultado?: AnaliseEspacoResultado }

    expect(resposta.ok).toBe(true)
    expect(resposta.resultado?.raiz).toBe('C:\\Raiz')
    expect(executar).toHaveBeenCalledWith({ path: 'C:\\Raiz' }, expect.any(Function))
    expect(send).toHaveBeenCalledWith('analise-espaco:progress', expect.any(Object))
  })

  it('recusa argumentos extras e payload inválido antes de executar', async () => {
    const { analise, executar } = criarAnaliseFake()
    registrar(analise)
    const { sender } = evento()

    const extras = (await chamar('analise-espaco:start', sender, { path: 'C:\\Raiz' }, 'x')) as {
      ok: boolean
    }
    expect(extras.ok).toBe(false)

    const extraKey = (await chamar('analise-espaco:start', sender, {
      path: 'C:\\Raiz',
      extra: 1
    })) as { ok: boolean }
    expect(extraKey.ok).toBe(false)

    const relativo = (await chamar('analise-espaco:start', sender, { path: 'Raiz' })) as {
      ok: boolean
    }
    expect(relativo.ok).toBe(false)

    const comPontoPonto = (await chamar('analise-espaco:start', sender, {
      path: 'C:\\Raiz\\..\\Windows'
    })) as { ok: boolean }
    expect(comPontoPonto.ok).toBe(false)
    expect(executar).not.toHaveBeenCalled()
  })

  it('recusa uma segunda análise enquanto a primeira está ativa', async () => {
    const { analise, executar } = criarAnaliseFake({ ativo: true })
    registrar(analise)
    const { sender } = evento()

    const resposta = (await chamar('analise-espaco:start', sender, {
      path: 'C:\\Raiz'
    })) as { ok: boolean; error?: string }

    expect(resposta.ok).toBe(false)
    expect(resposta.error).toContain('análise em andamento')
    expect(executar).not.toHaveBeenCalled()
  })

  it('devolve erro do scanner e requerConfirmacao sem guardar raiz', async () => {
    const comErro = criarAnaliseFake({ resultado: { error: 'falha qualquer' } })
    registrar(comErro.analise)
    const erro = (await chamar('analise-espaco:start', evento().sender, {
      path: 'C:\\Raiz'
    })) as { ok: boolean; error?: string }
    expect(erro).toEqual({ ok: false, error: 'falha qualquer' })

    const confirmacao = criarAnaliseFake({ resultado: { requerConfirmacao: true } })
    registrar(confirmacao.analise)
    const { sender } = evento()
    const resposta = (await chamar('analise-espaco:start', sender, {
      path: 'C:\\Raiz'
    })) as { ok: boolean; requerConfirmacao?: boolean }
    expect(resposta).toEqual({ ok: true, requerConfirmacao: true })

    const aberto = (await chamar('analise-espaco:open-path', sender, {
      path: 'C:\\Raiz'
    })) as { ok: boolean }
    expect(aberto.ok).toBe(false)
  })

  it('não envia progresso se a janela foi destruída', async () => {
    const { analise } = criarAnaliseFake()
    registrar(analise)
    const { sender, send } = evento(true)

    await chamar('analise-espaco:start', sender, { path: 'C:\\Raiz' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('analise-espaco:cancel', () => {
  it('cancela sem argumentos e recusa argumentos extras', async () => {
    const { analise, cancelar } = criarAnaliseFake()
    registrar(analise)
    const { sender } = evento()

    const ok = await chamar('analise-espaco:cancel', sender)
    expect(ok).toEqual({ ok: true, cancelado: true })
    expect(cancelar).toHaveBeenCalledTimes(1)

    const recusado = (await chamar('analise-espaco:cancel', sender, 'x')) as {
      ok: boolean
      cancelado: boolean
    }
    expect(recusado).toEqual({ ok: false, cancelado: false })
    expect(cancelar).toHaveBeenCalledTimes(1)
  })
})

describe('analise-espaco:open-path', () => {
  it('sem análise anterior recusa qualquer caminho', async () => {
    const { analise } = criarAnaliseFake()
    const { lstat } = registrar(analise)
    const { sender } = evento()

    const resposta = await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz' })
    expect(resposta).toMatchObject({ ok: false })
    expect(lstat).not.toHaveBeenCalled()
  })

  it('recusa caminho fora da raiz, com .., malformado ou com argumentos extras', async () => {
    const { analise } = criarAnaliseFake()
    const { lstat } = registrar(analise)
    await iniciar()
    const { sender } = evento()

    for (const payload of [
      { path: 'C:\\Outro' },
      { path: 'C:\\Foobar' },
      { path: 'C:\\Raiz\\..\\Windows' },
      { path: 'Raiz' },
      { path: 'C:\\Raiz', extra: 1 },
      { path: 10 },
      {}
    ]) {
      const resposta = await chamar('analise-espaco:open-path', sender, payload)
      expect(resposta).toMatchObject({ ok: false })
    }
    const extras = await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz' }, 'x')
    expect(extras).toMatchObject({ ok: false })
    expect(lstat).not.toHaveBeenCalled()
  })

  it('recusa link, item inexistente e item que não é pasta nem arquivo', async () => {
    const { analise } = criarAnaliseFake()
    const respostas: Array<'link' | 'missing' | 'other'> = []
    const { lstat } = registrar(analise, async () => {
      const caso = respostas.shift()
      if (caso === 'missing') throw Object.assign(new Error('sumiu'), { code: 'ENOENT' })
      return stat(caso ?? 'dir')
    })
    await iniciar()
    const { sender } = evento()

    respostas.push('link')
    expect(
      await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz\\atalho' })
    ).toMatchObject({ ok: false })

    respostas.push('missing')
    expect(
      await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz\\sumiu' })
    ).toMatchObject({ ok: false })

    respostas.push('other')
    expect(
      await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz\\device' })
    ).toMatchObject({ ok: false })

    expect(lstat).toHaveBeenCalledTimes(3)
    expect(mocks.openPath).not.toHaveBeenCalled()
    expect(mocks.showItemInFolder).not.toHaveBeenCalled()
  })

  it('abre pasta com openPath e revela arquivo com showItemInFolder (nunca executa)', async () => {
    const { analise } = criarAnaliseFake()
    const tipos: Array<'dir' | 'file'> = ['dir', 'file']
    registrar(analise, async () => stat(tipos.shift() ?? 'dir'))
    await iniciar()
    const { sender } = evento()

    const pasta = await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz\\Jogos' })
    expect(pasta).toEqual({ ok: true })
    expect(mocks.openPath).toHaveBeenCalledWith('C:\\Raiz\\Jogos')

    const arquivo = await chamar('analise-espaco:open-path', sender, {
      path: 'C:\\Raiz\\app.exe'
    })
    expect(arquivo).toEqual({ ok: true })
    expect(mocks.showItemInFolder).toHaveBeenCalledWith('C:\\Raiz\\app.exe')
    expect(mocks.openPath).toHaveBeenCalledTimes(1)
  })

  it('aceita a própria raiz e devolve erro honesto quando openPath falha', async () => {
    const { analise } = criarAnaliseFake()
    registrar(analise)
    await iniciar()
    const { sender } = evento()

    const raiz = await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz' })
    expect(raiz).toEqual({ ok: true })
    expect(mocks.openPath).toHaveBeenCalledWith('C:\\Raiz')

    mocks.openPath.mockResolvedValueOnce('sem associação')
    const falha = await chamar('analise-espaco:open-path', sender, { path: 'C:\\Raiz' })
    expect(falha).toMatchObject({ ok: false })
  })

  it('não coloca caminho nos logs ao recusar', async () => {
    const { analise } = criarAnaliseFake()
    registrar(analise)
    await iniciar()
    const { sender } = evento()

    await chamar('analise-espaco:open-path', sender, { path: 'C:\\Outro' })
    const serializado = JSON.stringify(mocks.logWarn.mock.calls)
    expect(serializado).not.toContain('C:\\\\Outro')
  })
})
