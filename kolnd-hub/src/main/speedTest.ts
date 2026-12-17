import type { IncomingMessage } from 'http'
import { Agent, request as httpsRequest } from 'https'
import { logger } from './logger'
import {
  SPEED_TEST_DOWNLOAD_CHUNK_BYTES,
  SPEED_TEST_DOWNLOAD_MAX_BYTES,
  SPEED_TEST_DOWNLOAD_MAX_MS,
  SPEED_TEST_PROGRESS_THROTTLE_MS,
  SPEED_TEST_TOTAL_TIMEOUT_MS,
  SPEED_TEST_UPLOAD_CHUNK_BYTES,
  SPEED_TEST_UPLOAD_MAX_BYTES,
  SPEED_TEST_UPLOAD_MAX_MS,
  SPEED_TEST_WARMUP_FRACTION,
  buildSpeedTestUrl,
  calcularJanelaMedida,
  calcularMbps,
  calcularPercentual,
  type SpeedTestCancelResult,
  type SpeedTestPhase,
  type SpeedTestProgress,
  type SpeedTestResult
} from '../shared/speedTest'

/**
 * Teste de velocidade — download/upload em Mbps no main.
 *
 * Decisões (task 05):
 * - SÓ roda por ação explícita do usuário; nunca em background;
 * - endpoints neutros da Cloudflare Speed, sem cookies/credenciais e sem
 *   telemetria própria; URL/host/IP nunca são logados nem devolvidos;
 * - cada fase roda por TEMPO (~5 s download, ~4 s upload): repete blocos com a
 *   mesma conexão (keep-alive) até fechar a janela, com teto de bytes por fase;
 * - o primeiro ~20% do tempo é descartado (aquecimento/TCP ramp) da janela;
 * - progresso sai com throttle de ~200 ms, cancelável, um job por vez;
 * - `request`, relógio e timers são injetáveis para testar sem rede real.
 */

const UPLOAD_CHUNK_BYTES = 64 * 1024
/** Guarda contra servidor que responda instantaneamente (evita loop sem tempo). */
const MAX_BLOCOS_POR_FASE = 64
/** Reaproveita a conexão entre blocos: sem TLS handshake/slow start a cada bloco. */
const keepAliveAgent = new Agent({ keepAlive: true, maxSockets: 1 })
const USER_AGENT = 'Kolnd-Hub-SpeedTest'
/** Códigos de erro do Node que são seguros no log (nunca host/query). */
const CODIGO_SEGURO = /^[A-Z0-9_]{1,32}$/

export interface SpeedTestRequestOptions {
  url: string
  method: 'GET' | 'POST'
  /** Bytes do corpo no upload; 0 no download. */
  bodyBytes: number
}

export interface SpeedTestRequestHandlers {
  /** Primeiro byte de resposta (cabeçalhos) — usado como TTFB do download. */
  onHead?: () => void
  /** Cada bloco transferido (download) ou escrito (upload). */
  onBytes: (bytes: number) => void
  onDone: () => void
  onError: (error: Error) => void
}

export interface SpeedTestRequestHandle {
  abort: () => void
}

export type SpeedTestRequest = (
  options: SpeedTestRequestOptions,
  handlers: SpeedTestRequestHandlers
) => SpeedTestRequestHandle

export interface SpeedTestDeps {
  request: SpeedTestRequest
  now: () => number
  setTimeout: (callback: () => void, ms: number) => unknown
  clearTimeout: (id: unknown) => void
  /** Recebe o progresso já throttleado; o IPC injeta o `webContents.send`. */
  onProgress: (progress: SpeedTestProgress) => void
}

class SpeedTestCanceladaError extends Error {
  constructor() {
    super('Teste de velocidade cancelado.')
    this.name = 'SpeedTestCanceladaError'
  }
}

interface FaseConfig {
  phase: SpeedTestPhase
  url: string
  method: 'GET' | 'POST'
  /** Bytes de cada bloco requisitado (a URL já aponta para esse tamanho). */
  chunkBytes: number
  /** Janela alvo da fase; encerra ao fechar o tempo ou o teto de bytes. */
  durationMs: number
  /** Teto de segurança de bytes da fase. */
  maxBytes: number
}

interface FaseBruta {
  bytesTotais: number
  bytesNoAquecimento: number | null
  iniciadoEmMs: number
  aquecimentoEmMs: number | null
  terminadoEmMs: number
  /** TTFB (primeiro byte) quando o servidor respondeu. */
  ttfbMs: number | null
}

function resultadoVazio(): SpeedTestResult {
  return {
    ok: false,
    at: null,
    downloadMbps: null,
    uploadMbps: null,
    downloadBytes: 0,
    uploadBytes: 0,
    downloadMs: null,
    uploadMs: null,
    latencyMs: null,
    jitterMs: null
  }
}

/** Implementação real com `https` do Node (sem dependências novas). */
export function criarRequestHttps(
  options: SpeedTestRequestOptions,
  handlers: SpeedTestRequestHandlers
): SpeedTestRequestHandle {
  let aborted = false
  let settled = false
  let request: ReturnType<typeof httpsRequest> | null = null
  let response: IncomingMessage | null = null

  const finalizar = (acao: () => void): void => {
    if (settled) return
    settled = true
    acao()
  }

  const falhar = (error: Error): void => finalizar(() => handlers.onError(error))
  const concluir = (): void => finalizar(handlers.onDone)

  try {
    const url = new URL(options.url)
    if (url.protocol !== 'https:') {
      falhar(new Error('Protocolo inválido para o teste de velocidade.'))
      return { abort: () => undefined }
    }

    const headers: Record<string, string | number> = {
      accept: '*/*',
      'user-agent': USER_AGENT
    }
    if (options.method === 'POST') {
      headers['content-type'] = 'application/octet-stream'
      headers['content-length'] = String(options.bodyBytes)
    }

    request = httpsRequest(
      url,
      { method: options.method, headers, agent: keepAliveAgent },
      (res) => {
        response = res
        if (aborted) {
          res.destroy()
          return
        }
        const status = res.statusCode ?? 0
        if (status < 200 || status >= 300) {
          res.on('error', () => undefined)
          res.resume()
          falhar(new Error(`HTTP ${status}`))
          return
        }

        handlers.onHead?.()
        res.on('data', (chunk: Buffer) => {
          if (aborted || settled) return
          handlers.onBytes(chunk.length)
        })
        res.on('end', concluir)
        res.on('error', (error: Error) => falhar(error))
      }
    )

    request.on('error', (error: Error) => falhar(error))
    request.on('timeout', () => {
      falhar(new Error('Tempo esgotado na conexão.'))
      try {
        request?.destroy()
      } catch {
        // best-effort: o resultado já está decidido
      }
    })

    if (options.method === 'POST') {
      let enviados = 0
      const buffer = Buffer.alloc(UPLOAD_CHUNK_BYTES)

      const escrever = (): void => {
        if (aborted || settled) return
        while (enviados < options.bodyBytes) {
          const tamanho = Math.min(UPLOAD_CHUNK_BYTES, options.bodyBytes - enviados)
          let aceito: boolean
          try {
            aceito = request!.write(
              tamanho === UPLOAD_CHUNK_BYTES ? buffer : buffer.subarray(0, tamanho)
            )
          } catch (err) {
            falhar(err instanceof Error ? err : new Error('Falha ao enviar os bytes.'))
            return
          }
          enviados += tamanho
          handlers.onBytes(tamanho)
          if (!aceito) {
            request!.once('drain', escrever)
            return
          }
        }
        request!.end()
      }

      escrever()
    } else {
      request.end()
    }
  } catch (err) {
    falhar(err instanceof Error ? err : new Error('Falha ao iniciar a requisição.'))
  }

  return {
    abort: () => {
      aborted = true
      try {
        response?.destroy()
      } catch {
        // best-effort
      }
      try {
        request?.destroy()
      } catch {
        // best-effort
      }
    }
  }
}

function depsPadrao(): SpeedTestDeps {
  return {
    request: criarRequestHttps,
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    onProgress: (progress) => {
      try {
        progressEmitter(progress)
      } catch {
        // Janela fechando: nunca interromper a medição por falha de emissão.
      }
    }
  }
}

let running = false
let cancelRequested = false
let activeAbort: (() => void) | null = null
let progressEmitter: (progress: SpeedTestProgress) => void = () => undefined

/** O módulo IPC injeta o `webContents.send` aqui (mesmo padrão da Saúde). */
export function setSpeedTestProgressEmitter(emitter: (progress: SpeedTestProgress) => void): void {
  progressEmitter = emitter
}

export function isSpeedTestRunning(): boolean {
  return running
}

/**
 * Executa UMA fase (download ou upload) por uma janela de tempo: pede blocos
 * em sequência reusando a conexão e encerra ao fechar `durationMs` ou atingir
 * `maxBytes`; o que já chegou é medido. Cancamento/timeout de outra camada é
 * sinalizado via `cancelRequested`.
 */
function executarFase(deps: SpeedTestDeps, config: FaseConfig): Promise<FaseBruta> {
  return new Promise((resolve, reject) => {
    const iniciadoEmMs = deps.now()
    const deadline = iniciadoEmMs + Math.max(1, config.durationMs)
    const aquecimentoMs = Math.max(1, Math.floor(config.durationMs * SPEED_TEST_WARMUP_FRACTION))
    const aquecimentoDeadline = iniciadoEmMs + aquecimentoMs
    let bytesTotais = 0
    let bytesNoAquecimento: number | null = null
    let aquecimentoEmMs: number | null = null
    let ttfbMs: number | null = null
    let lastEmit = 0
    let settled = false
    let blocos = 0
    let timer: unknown = null

    const emitir = (forcar: boolean): void => {
      const agora = deps.now()
      if (!forcar && agora - lastEmit < SPEED_TEST_PROGRESS_THROTTLE_MS) return
      lastEmit = agora
      const janela = calcularJanelaMedida({
        bytesTotais,
        bytesNoAquecimento,
        iniciadoEmMs,
        aquecimentoEmMs,
        terminadoEmMs: agora
      })
      try {
        deps.onProgress({
          phase: config.phase,
          bytes: bytesTotais,
          totalMs: Math.max(1, config.durationMs),
          percent: calcularPercentual(Math.max(0, agora - iniciadoEmMs), config.durationMs),
          mbps: janela ? calcularMbps(janela.bytes, janela.duracaoMs) : null,
          elapsedMs: Math.max(0, agora - iniciadoEmMs)
        })
      } catch {
        // Progresso é acessório: falha de emissão não pode matar a medição.
      }
    }

    const terminar = (error?: Error): void => {
      if (settled) return
      settled = true
      if (timer !== null) deps.clearTimeout(timer)
      activeAbort = null
      if (error) {
        reject(error)
        return
      }
      const terminadoEmMs = deps.now()
      emitir(true)
      resolve({
        bytesTotais,
        bytesNoAquecimento,
        iniciadoEmMs,
        aquecimentoEmMs,
        terminadoEmMs,
        ttfbMs
      })
    }

    timer = deps.setTimeout(
      () => {
        // Teto de tempo da fase: interrompe o bloco atual e mede o que já chegou.
        try {
          activeAbort?.()
        } catch {
          // best-effort: o resultado da fase já está decidido
        }
        terminar()
      },
      Math.max(1, config.durationMs)
    )

    const atualizar = (bytes: number): void => {
      if (settled) return
      if (!Number.isFinite(bytes) || bytes <= 0) return
      bytesTotais += bytes
      const agora = deps.now()
      if (bytesNoAquecimento === null && agora >= aquecimentoDeadline) {
        bytesNoAquecimento = bytesTotais
        aquecimentoEmMs = agora
      }
      if (bytesTotais >= config.maxBytes) {
        // Teto de segurança: mede o que já veio e encerra a fase.
        try {
          activeAbort?.()
        } catch {
          // best-effort: o resultado da fase já está decidido
        }
        terminar()
        return
      }
      emitir(false)
    }

    const iniciarBloco = (): void => {
      if (settled) return
      if (
        deps.now() >= deadline ||
        bytesTotais >= config.maxBytes ||
        blocos >= MAX_BLOCOS_POR_FASE
      ) {
        terminar()
        return
      }
      blocos += 1
      const meuBloco = blocos
      const handle = deps.request(
        {
          url: config.url,
          method: config.method,
          bodyBytes: config.method === 'POST' ? config.chunkBytes : 0
        },
        {
          onHead: () => {
            if (settled || ttfbMs !== null) return
            ttfbMs = Math.max(0, deps.now() - iniciadoEmMs)
          },
          onBytes: atualizar,
          onDone: () => {
            if (settled) return
            // Fecha a janela ou pede o próximo bloco na mesma conexão.
            iniciarBloco()
          },
          onError: (error) => {
            if (settled) return
            if (cancelRequested) {
              terminar(new SpeedTestCanceladaError())
              return
            }
            // Já há bytes medidos: entrega o que foi possível medir.
            if (bytesTotais > 0) {
              terminar()
              return
            }
            terminar(error)
          }
        }
      )
      if (settled) return
      // Um bloco mais novo já começou (onDone síncrono): não sobrescreve o abort.
      if (blocos !== meuBloco) return
      activeAbort = () => {
        try {
          handle.abort()
        } catch {
          // best-effort: o cancelamento já foi sinalizado
        }
      }
    }

    iniciarBloco()
  })
}

function restanteMs(deadline: number, now: () => number): number {
  return Math.max(0, deadline - now())
}

async function executarTeste(deps: SpeedTestDeps): Promise<SpeedTestResult> {
  const inicioGeral = deps.now()
  const deadline = inicioGeral + SPEED_TEST_TOTAL_TIMEOUT_MS
  let faseAtual: SpeedTestPhase = 'download'

  try {
    if (cancelRequested) throw new SpeedTestCanceladaError()

    const restanteDownload = restanteMs(deadline, deps.now)
    if (restanteDownload <= 0) {
      return {
        ...resultadoVazio(),
        at: new Date().toISOString(),
        error: 'O teste de velocidade demorou mais de 20 segundos e foi interrompido.'
      }
    }

    const urlDownload = buildSpeedTestUrl('download', SPEED_TEST_DOWNLOAD_CHUNK_BYTES)
    if (!urlDownload) throw new Error('Parâmetros de download inválidos.')
    const download = await executarFase(deps, {
      phase: 'download',
      url: urlDownload,
      method: 'GET',
      chunkBytes: SPEED_TEST_DOWNLOAD_CHUNK_BYTES,
      durationMs: Math.min(SPEED_TEST_DOWNLOAD_MAX_MS, restanteDownload),
      maxBytes: SPEED_TEST_DOWNLOAD_MAX_BYTES
    })
    if (cancelRequested) throw new SpeedTestCanceladaError()

    const janelaDownload = calcularJanelaMedida(download)
    const downloadMbps = janelaDownload
      ? calcularMbps(janelaDownload.bytes, janelaDownload.duracaoMs)
      : null
    if (!janelaDownload || downloadMbps === null) {
      return {
        ...resultadoVazio(),
        at: new Date().toISOString(),
        error: 'O download não transferiu bytes suficientes. Verifique a conexão e tente novamente.'
      }
    }

    faseAtual = 'upload'
    const restanteUpload = restanteMs(deadline, deps.now)
    if (restanteUpload <= 0) {
      return {
        ok: false,
        at: new Date().toISOString(),
        downloadMbps,
        uploadMbps: null,
        downloadBytes: janelaDownload.bytes,
        uploadBytes: 0,
        downloadMs: janelaDownload.duracaoMs,
        uploadMs: null,
        latencyMs: download.ttfbMs,
        jitterMs: null,
        error: 'O tempo total do teste acabou antes do upload. O download foi medido.'
      }
    }

    const urlUpload = buildSpeedTestUrl('upload', SPEED_TEST_UPLOAD_CHUNK_BYTES)
    if (!urlUpload) throw new Error('Parâmetros de upload inválidos.')
    const upload = await executarFase(deps, {
      phase: 'upload',
      url: urlUpload,
      method: 'POST',
      chunkBytes: SPEED_TEST_UPLOAD_CHUNK_BYTES,
      durationMs: Math.min(SPEED_TEST_UPLOAD_MAX_MS, restanteUpload),
      maxBytes: SPEED_TEST_UPLOAD_MAX_BYTES
    })
    if (cancelRequested) throw new SpeedTestCanceladaError()

    const janelaUpload = calcularJanelaMedida(upload)
    const uploadMbps = janelaUpload
      ? calcularMbps(janelaUpload.bytes, janelaUpload.duracaoMs)
      : null
    if (!janelaUpload || uploadMbps === null) {
      return {
        ...resultadoVazio(),
        at: new Date().toISOString(),
        downloadMbps,
        downloadBytes: janelaDownload.bytes,
        downloadMs: janelaDownload.duracaoMs,
        latencyMs: download.ttfbMs,
        error: 'O download foi medido, mas o upload não transferiu bytes suficientes.'
      }
    }

    logger.info(
      'speed-test',
      `teste concluído: download ${downloadMbps} Mbps (${janelaDownload.bytes} bytes em ${janelaDownload.duracaoMs} ms), ` +
        `upload ${uploadMbps} Mbps (${janelaUpload.bytes} bytes em ${janelaUpload.duracaoMs} ms)`
    )

    return {
      ok: true,
      at: new Date().toISOString(),
      downloadMbps,
      uploadMbps,
      downloadBytes: janelaDownload.bytes,
      uploadBytes: janelaUpload.bytes,
      downloadMs: janelaDownload.duracaoMs,
      uploadMs: janelaUpload.duracaoMs,
      latencyMs: download.ttfbMs,
      jitterMs: null
    }
  } catch (err) {
    if (err instanceof SpeedTestCanceladaError || cancelRequested) {
      logger.info('speed-test', 'teste cancelado pelo usuário')
      return {
        ...resultadoVazio(),
        cancelled: true,
        error: 'Teste de velocidade cancelado.'
      }
    }

    // NUNCA logar a mensagem crua do Node: ela pode conter host/URL. Só o
    // código (ENOTFOUND/ECONNRESET...) é seguro.
    const code = (err as { code?: unknown } | null)?.code
    const detalhe = typeof code === 'string' && CODIGO_SEGURO.test(code) ? code : 'erro de rede'
    logger.warn('speed-test', `falha ao medir ${faseAtual}: ${detalhe}`)

    return {
      ...resultadoVazio(),
      at: new Date().toISOString(),
      error:
        faseAtual === 'download'
          ? 'Não foi possível medir o download. Verifique a conexão e tente novamente.'
          : 'O download foi medido, mas o upload falhou. Verifique a conexão e tente novamente.'
    }
  }
}

/**
 * Inicia o teste (um por vez). A Promise resolve no fim para a UI exibir o
 * resultado; o progresso chega pelo emissor injetado em paralelo.
 */
export function startSpeedTest(deps?: SpeedTestDeps): Promise<SpeedTestResult> {
  if (running) {
    return Promise.resolve({
      ...resultadoVazio(),
      error: 'Já existe um teste de velocidade em andamento.'
    })
  }

  running = true
  cancelRequested = false
  const efetivas = deps ?? depsPadrao()

  return executarTeste(efetivas).finally(() => {
    running = false
    cancelRequested = false
    activeAbort = null
    // Libera sockets ociosos do keep-alive; o próximo teste abre conexão nova.
    keepAliveAgent.destroy()
  })
}

/** Pede o cancelamento; a Promise do `start` resolve com `cancelled: true`. */
export function cancelSpeedTest(): SpeedTestCancelResult {
  if (!running) return { ok: false, error: 'Nenhum teste de velocidade em andamento.' }
  cancelRequested = true
  try {
    activeAbort?.()
  } catch {
    // best-effort: o flag de cancelamento já basta
  }
  return { ok: true }
}

/** Hook exclusivo de teste: limpa o estado entre casos. */
export function resetSpeedTestForTests(): void {
  running = false
  cancelRequested = false
  activeAbort = null
  progressEmitter = () => undefined
}
