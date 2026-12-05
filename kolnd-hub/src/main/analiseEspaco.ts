// Scanner assíncrono da "Análise de espaço" (Meu PC → Saúde → Discos).
//
// SOMENTE LEITURA: usa apenas `readdir`/`lstat` (metadados). Nunca lê o
// conteúdo de um arquivo, nunca escreve/move/apaga e nunca pede UAC.
//
// O trabalho é cooperativo: `fs/promises` + `setImmediate` a cada lote de
// entradas, com limites rígidos de profundidade, entradas e tempo. O resultado
// parcial nunca é escondido — `limites`/`cancelado`/`parcial` contam a verdade.
//
// Privacidade: logs guardam só contagens, duração, flags e `err.code`; nunca
// caminhos, nomes de arquivo/pasta, usuário ou conteúdo.

import { randomUUID } from 'crypto'
import { lstat, readdir } from 'fs/promises'
import {
  ANALISE_MAX_DEPTH,
  ANALISE_MAX_ENTRIES,
  ANALISE_PROGRESS_THROTTLE_MS,
  ANALISE_TIME_BUDGET_MS,
  ANALISE_TOP_ARQUIVOS,
  ANALISE_TOP_PASTAS,
  ANALISE_YIELD_EVERY_ENTRIES,
  classifyRaizEspecial,
  devePularPasta,
  inserirTopArquivo,
  isCaminhoDentroDaRaiz,
  mesclarTopPastas,
  normalizeAnaliseEspacoParams,
  normalizeCaminhoAnalise,
  type AnaliseEspacoArquivo,
  type AnaliseEspacoCancelResult,
  type AnaliseEspacoContagens,
  type AnaliseEspacoLimites,
  type AnaliseEspacoParams,
  type AnaliseEspacoPasta,
  type AnaliseEspacoProgress,
  type AnaliseEspacoResultado
} from '../shared/analiseEspaco'
import type { SaudeDiscoVolume } from '../shared/saude-discos'
import { getSaudeDiscos } from './saude-discos'
import { logger } from './logger'

export interface AnaliseEspacoDirent {
  nome: string
  ehPasta: boolean
  ehArquivo: boolean
  ehLink: boolean
}

export interface AnaliseEspacoStat {
  isDirectory(): boolean
  isFile(): boolean
  isSymbolicLink(): boolean
  size: number
}

/** Dependências injetáveis — testes usam um fs falso e não tocam no disco. */
export interface AnaliseEspacoDeps {
  listarDiretorio: (caminho: string) => Promise<AnaliseEspacoDirent[]>
  lstat: (caminho: string) => Promise<AnaliseEspacoStat>
  agora: () => number
  /** Default: `new Promise((resolve) => setImmediate(resolve))`. */
  cederEventLoop: () => Promise<void>
  criarId: () => string
  listarVolumes: () => Promise<SaudeDiscoVolume[]>
}

/** Overrides usados pelos testes para não varrer 250 mil entradas/60 s. */
export interface AnaliseEspacoOptions {
  maxDepth?: number
  maxEntries?: number
  timeBudgetMs?: number
  progressThrottleMs?: number
  yieldEveryEntries?: number
}

export type AnaliseEspacoEmit = (progress: AnaliseEspacoProgress) => void

export interface AnaliseEspaco {
  executar: (
    params: AnaliseEspacoParams,
    emit: AnaliseEspacoEmit
  ) => Promise<AnaliseEspacoResultado>
  cancelar: () => AnaliseEspacoCancelResult
  estaAtivo: () => boolean
}

/** Dependências reais do main (fs assíncrono + relógio + ids + volumes). */
export function criarAnaliseEspacoDeps(): AnaliseEspacoDeps {
  return {
    listarDiretorio: async (caminho) => {
      const entries = await readdir(caminho, { withFileTypes: true })
      return entries.map((entry) => ({
        nome: entry.name,
        ehPasta: entry.isDirectory(),
        ehArquivo: entry.isFile(),
        ehLink: entry.isSymbolicLink()
      }))
    },
    lstat: (caminho) => lstat(caminho),
    agora: () => Date.now(),
    cederEventLoop: () => new Promise<void>((resolve) => setImmediate(resolve)),
    criarId: () => randomUUID(),
    listarVolumes: async () => {
      const snapshot = await getSaudeDiscos()
      return [
        ...snapshot.disks.flatMap((disco) => disco.volumes),
        ...(snapshot.volumesSemDisco ?? [])
      ]
    }
  }
}

function nomeBase(caminho: string): string {
  const normalizado = normalizeCaminhoAnalise(caminho).replace(/\\+$/, '')
  const partes = normalizado.split('\\')
  return partes[partes.length - 1] ?? ''
}

function juntarCaminho(diretorio: string, nome: string): string {
  const base = diretorio.replace(/\\+$/, '')
  return `${base}\\${nome}`
}

function codigoErro(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const codigo = (err as { code?: unknown }).code
    if (typeof codigo === 'string' && codigo) return codigo
  }
  return 'desconhecido'
}

function contagensZeradas(): AnaliseEspacoContagens {
  return {
    entradas: 0,
    pastas: 0,
    arquivos: 0,
    semAcesso: 0,
    pastasIgnoradas: 0,
    symlinksIgnorados: 0
  }
}

function limitesZerados(): AnaliseEspacoLimites {
  return { tempo: false, entradas: false, profundidade: false }
}

function resultadoErro(
  params: AnaliseEspacoParams | undefined,
  agora: number,
  mensagem: string
): AnaliseEspacoResultado {
  const raiz = typeof params?.path === 'string' ? normalizeCaminhoAnalise(params.path) : ''
  return {
    raiz,
    runId: '',
    at: new Date(agora).toISOString(),
    duracaoMs: 0,
    totalBytes: 0,
    pastas: [],
    arquivos: [],
    outrosBytes: 0,
    contagens: contagensZeradas(),
    limites: limitesZerados(),
    cancelado: false,
    parcial: false,
    error: mensagem
  }
}

/**
 * Cria um scanner com estado isolado (um job por vez). O mutex é global por
 * instância; a segunda chamada concorrente é recusada sem tocar no primeiro job.
 */
export function createAnaliseEspaco(
  deps: AnaliseEspacoDeps = criarAnaliseEspacoDeps(),
  options: AnaliseEspacoOptions = {}
): AnaliseEspaco {
  const maxDepth = options.maxDepth ?? ANALISE_MAX_DEPTH
  const maxEntries = options.maxEntries ?? ANALISE_MAX_ENTRIES
  const timeBudgetMs = options.timeBudgetMs ?? ANALISE_TIME_BUDGET_MS
  const progressThrottleMs = options.progressThrottleMs ?? ANALISE_PROGRESS_THROTTLE_MS
  const yieldEveryEntries = Math.max(1, options.yieldEveryEntries ?? ANALISE_YIELD_EVERY_ENTRIES)
  const topPastasLimit = ANALISE_TOP_PASTAS
  const topArquivosLimit = ANALISE_TOP_ARQUIVOS

  let ativo = false
  let token: { cancelado: boolean } | null = null

  function cancelar(): AnaliseEspacoCancelResult {
    if (!ativo || !token) return { ok: false, cancelado: false }
    token.cancelado = true
    return { ok: true, cancelado: true }
  }

  async function executar(
    params: AnaliseEspacoParams,
    emit: AnaliseEspacoEmit
  ): Promise<AnaliseEspacoResultado> {
    const agoraInicial = deps.agora()
    if (ativo) {
      return resultadoErro(
        params,
        agoraInicial,
        'Já existe uma análise em andamento. Aguarde ou cancele a atual e tente de novo.'
      )
    }

    ativo = true
    const meuToken = { cancelado: false }
    token = meuToken

    const runId = deps.criarId()
    const inicio = agoraInicial
    const contagens = contagensZeradas()
    const limites = limitesZerados()
    let pastasTop: AnaliseEspacoPasta[] = []
    let arquivosTop: AnaliseEspacoArquivo[] = []
    let bytesLidos = 0
    let ultimoProgresso = inicio
    let raizAnalisada = ''

    function decorrido(): number {
      return Math.max(0, deps.agora() - inicio)
    }

    function emitirProgresso(): void {
      const payload: AnaliseEspacoProgress = {
        runId,
        entradas: contagens.entradas,
        pastas: contagens.pastas,
        arquivos: contagens.arquivos,
        bytes: bytesLidos,
        semAcesso: contagens.semAcesso,
        pastasIgnoradas: contagens.pastasIgnoradas,
        symlinksIgnorados: contagens.symlinksIgnorados,
        decorridoMs: decorrido(),
        limites: { ...limites }
      }
      try {
        emit(payload)
      } catch {
        // Emissor é informativo (janela fechou); a varredura continua.
      }
    }

    function talvezEmitirProgresso(): void {
      const agora = deps.agora()
      if (agora - ultimoProgresso >= progressThrottleMs) {
        ultimoProgresso = agora
        emitirProgresso()
      }
    }

    function tempoEstourou(): boolean {
      if (limites.tempo) return true
      if (decorrido() >= timeBudgetMs) {
        limites.tempo = true
        return true
      }
      return false
    }

    async function visitar(diretorio: string, profundidade: number): Promise<number> {
      if (meuToken.cancelado || limites.tempo || limites.entradas) return 0
      if (tempoEstourou()) return 0
      if (profundidade >= maxDepth) {
        limites.profundidade = true
        return 0
      }

      let entries: AnaliseEspacoDirent[]
      try {
        entries = await deps.listarDiretorio(diretorio)
      } catch {
        contagens.semAcesso += 1
        return 0
      }

      let bytesDiretorio = 0
      for (const entry of entries) {
        if (meuToken.cancelado) return bytesDiretorio
        if (limites.tempo || limites.entradas) return bytesDiretorio
        if (contagens.entradas >= maxEntries) {
          limites.entradas = true
          return bytesDiretorio
        }

        contagens.entradas += 1
        if (contagens.entradas % yieldEveryEntries === 0) {
          await deps.cederEventLoop()
          if (meuToken.cancelado) return bytesDiretorio
          if (tempoEstourou()) return bytesDiretorio
        }

        const caminho = juntarCaminho(diretorio, entry.nome)

        // Defesa extra: nomes vindos do disco nunca mudam a raiz analisada.
        if (raizAnalisada && !isCaminhoDentroDaRaiz(caminho, raizAnalisada)) {
          continue
        }

        if (entry.ehLink) {
          contagens.symlinksIgnorados += 1
          continue
        }

        if (entry.ehPasta) {
          if (devePularPasta(entry.nome)) {
            contagens.pastasIgnoradas += 1
            continue
          }
          let statPasta: AnaliseEspacoStat
          try {
            statPasta = await deps.lstat(caminho)
          } catch {
            contagens.semAcesso += 1
            continue
          }
          if (statPasta.isSymbolicLink()) {
            contagens.symlinksIgnorados += 1
            continue
          }
          if (!statPasta.isDirectory()) continue
          contagens.pastas += 1
          const bytesSubarvore = await visitar(caminho, profundidade + 1)
          bytesDiretorio += bytesSubarvore
          if (profundidade === 0) {
            pastasTop = mesclarTopPastas(
              pastasTop,
              [{ caminho, nome: entry.nome, bytes: bytesSubarvore }],
              topPastasLimit
            )
          }
          talvezEmitirProgresso()
          continue
        }

        if (entry.ehArquivo) {
          let stat: AnaliseEspacoStat
          try {
            stat = await deps.lstat(caminho)
          } catch {
            contagens.semAcesso += 1
            continue
          }
          if (stat.isSymbolicLink()) {
            contagens.symlinksIgnorados += 1
            continue
          }
          if (!stat.isFile()) continue
          const bytes = Number.isFinite(stat.size) && stat.size > 0 ? stat.size : 0
          contagens.arquivos += 1
          bytesDiretorio += bytes
          bytesLidos += bytes
          arquivosTop = inserirTopArquivo(
            arquivosTop,
            { caminho, nome: entry.nome, bytes },
            topArquivosLimit
          )
          talvezEmitirProgresso()
        }
      }

      return bytesDiretorio
    }

    try {
      const validos = normalizeAnaliseEspacoParams(params)
      if (!validos) {
        return resultadoErro(params, agoraInicial, 'Parâmetro inválido para a análise de espaço.')
      }

      const raiz = validos.path
      raizAnalisada = raiz
      if (devePularPasta(nomeBase(raiz))) {
        return resultadoErro(
          validos,
          agoraInicial,
          'Esta pasta é protegida pelo Windows e não pode ser analisada.'
        )
      }

      let statRaiz: AnaliseEspacoStat
      try {
        statRaiz = await deps.lstat(raiz)
      } catch (err) {
        logger.warn('analise-espaco', 'falha ao acessar a raiz da análise', {
          codigo: codigoErro(err)
        })
        return resultadoErro(
          validos,
          deps.agora(),
          'Não foi possível acessar a pasta escolhida. Confira se ela existe e tente de novo.'
        )
      }

      if (statRaiz.isSymbolicLink()) {
        return resultadoErro(validos, deps.agora(), 'A raiz escolhida é um atalho/ link simbólico.')
      }
      if (!statRaiz.isDirectory()) {
        return resultadoErro(validos, deps.agora(), 'Escolha uma pasta para analisar.')
      }

      let volumes: SaudeDiscoVolume[] = []
      try {
        volumes = await deps.listarVolumes()
      } catch {
        // Falha ao consultar volumes não bloqueia: classificação desconhecida.
        volumes = []
      }

      const especial = classifyRaizEspecial(raiz, volumes)
      if (especial && validos.confirmarVolumeEspecial !== true) {
        return {
          raiz,
          runId,
          at: new Date(deps.agora()).toISOString(),
          duracaoMs: decorrido(),
          totalBytes: 0,
          pastas: [],
          arquivos: [],
          outrosBytes: 0,
          contagens: contagensZeradas(),
          limites: limitesZerados(),
          cancelado: false,
          parcial: false,
          requerConfirmacao: true
        }
      }

      // Primeiro evento sai na hora; os seguintes respeitam o throttle.
      ultimoProgresso = deps.agora()
      emitirProgresso()

      await visitar(raiz, 0)
      const totalBytes = bytesLidos

      const pastasTopFinal = pastasTop.map((pasta) => {
        const parcial =
          meuToken.cancelado || limites.tempo || limites.entradas || limites.profundidade
        return parcial ? { ...pasta, parcial: true } : pasta
      })
      const somaPastas = pastasTopFinal.reduce((soma, pasta) => soma + pasta.bytes, 0)
      const outrosBytes = Math.max(0, totalBytes - somaPastas)
      const parcial =
        meuToken.cancelado || limites.tempo || limites.entradas || limites.profundidade
      const agoraFinal = deps.agora()
      const duracaoMs = Math.max(0, agoraFinal - inicio)

      const resultado: AnaliseEspacoResultado = {
        raiz,
        runId,
        at: new Date(agoraFinal).toISOString(),
        duracaoMs,
        totalBytes,
        pastas: pastasTopFinal,
        arquivos: arquivosTop,
        outrosBytes,
        contagens: { ...contagens },
        limites: { ...limites },
        cancelado: meuToken.cancelado,
        parcial
      }

      logger.info('analise-espaco', 'análise concluída', {
        entradas: contagens.entradas,
        pastas: contagens.pastas,
        arquivos: contagens.arquivos,
        semAcesso: contagens.semAcesso,
        pastasIgnoradas: contagens.pastasIgnoradas,
        symlinksIgnorados: contagens.symlinksIgnorados,
        duracaoMs,
        limiteTempo: limites.tempo,
        limiteEntradas: limites.entradas,
        limiteProfundidade: limites.profundidade,
        cancelado: meuToken.cancelado,
        parcial
      })

      return resultado
    } catch (err) {
      logger.warn('analise-espaco', 'falha inesperada na análise de espaço', {
        codigo: codigoErro(err)
      })
      return resultadoErro(
        params,
        deps.agora(),
        'Não foi possível concluir a análise de espaço agora.'
      )
    } finally {
      if (token === meuToken) {
        token = null
        ativo = false
      }
    }
  }

  return {
    executar,
    cancelar,
    estaAtivo: () => ativo
  }
}
