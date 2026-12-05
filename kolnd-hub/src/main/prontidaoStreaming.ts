import { collectHwSnapshot } from './hwmon'
import { runPowerShell, runPowerShellCommand } from './hwmon/powershell'
import { isKloudGamesRunning } from './kloudGames'
import { logger } from './logger'
import { buildRedeDnsPingScript, encodePowerShellCommand, getGatewayLocal } from './redeDns'
import { probeTcp } from './remoteAccess'
import { getSaudeDiscos } from './saude-discos'
import { isValidIpv4, parseRedeDnsPingJson, type RedeDnsPingResumo } from '../shared/redeDns'
import type { HwGpuVendor } from '../shared/hwmon'
import {
  PRONTIDAO_DISK_TIMEOUT_MS,
  PRONTIDAO_GATEWAY_TIMEOUT_MS,
  PRONTIDAO_HW_TIMEOUT_MS,
  PRONTIDAO_PING_TIMEOUT_MS,
  PRONTIDAO_SERVICE_TIMEOUT_MS,
  PRONTIDAO_TCP_PORTS,
  PRONTIDAO_TCP_TIMEOUT_MS,
  avaliarDisco,
  avaliarEncoder,
  avaliarPortasTcp,
  avaliarPortasUdp,
  avaliarProcesso,
  avaliarRede,
  avaliarServico,
  avaliarTemperaturas,
  comporSnapshot,
  inferGpuEncoder,
  normalizeProntidaoCheckParams,
  parseServiceStatusOutput,
  tituloProntidaoItem,
  type ProntidaoAlvo,
  type ProntidaoItem,
  type ProntidaoItemId,
  type ProntidaoRedeResumo,
  type ProntidaoServiceEstado,
  type ProntidaoSnapshot
} from '../shared/prontidao-streaming'

/**
 * Prontidão para streaming (Kloud Games) — sondagens no main.
 *
 * Tudo aqui é SOMENTE LEITURA: o serviço é consultado por `Get-Service`
 * assíncrono (sem parar/iniciar), as portas TCP são um connect curto em
 * 127.0.0.1, o hardware/disco vêm dos leitores existentes e o ping usa o mesmo
 * script IPv4 do Rede e DNS. Nada abre UAC, altera firewall/serviço/resolução,
 * persiste o alvo ou envia dados para fora da máquina.
 *
 * Privacidade: o IP do cliente existe só no parâmetro desta chamada. O log
 * registra apenas a contagem de itens e o snapshot devolvido traz só o
 * agregado de rede — nunca o endereço do alvo.
 */

const SERVICE_NAME = 'KLOUD_GAMESsvc'

/** Script fixo: só lê o serviço e devolve o estado por CÓDIGO, não por rótulo. */
export const PRONTIDAO_SERVICE_SCRIPT =
  `$s = Get-Service -Name '${SERVICE_NAME}' -ErrorAction SilentlyContinue; ` +
  'if ($null -eq $s) { "MISSING" } else { [int]$s.Status }'

export interface ProntidaoHardware {
  gpuVendor: HwGpuVendor | null
  gpuModel: string | null
  vramTotalMb: number | null
  cpuTempC: number | null
  gpuTempC: number | null
}

/** Sondas injetáveis: os testes passam fakes e nunca tocam em rede/hardware. */
export interface ProntidaoDeps {
  readServiceState: () => Promise<ProntidaoServiceEstado>
  readProcess: () => Promise<boolean>
  readTcpPorts: () => Promise<number[]>
  readHardware: () => Promise<ProntidaoHardware | null>
  readDiskFree: () => Promise<number | null>
  measureNetwork: (alvo: ProntidaoAlvo) => Promise<ProntidaoRedeResumo | null>
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function itemFalha(id: ProntidaoItemId, motivo: string): ProntidaoItem {
  return { id, titulo: tituloProntidaoItem(id), status: 'nao_verificado', motivo }
}

async function readServiceState(): Promise<ProntidaoServiceEstado> {
  try {
    const resultado = await runPowerShellCommand(
      PRONTIDAO_SERVICE_SCRIPT,
      PRONTIDAO_SERVICE_TIMEOUT_MS
    )
    if (resultado.timedOut || resultado.code !== 0) return 'unknown'
    return parseServiceStatusOutput(resultado.stdout)
  } catch {
    return 'unknown'
  }
}

async function readTcpPorts(): Promise<number[]> {
  const probes = await Promise.all(
    PRONTIDAO_TCP_PORTS.map(async (port) => ({
      port,
      open: await probeTcp('127.0.0.1', port, PRONTIDAO_TCP_TIMEOUT_MS)
    }))
  )
  return probes.filter((probe) => probe.open).map((probe) => probe.port)
}

async function readHardware(): Promise<ProntidaoHardware | null> {
  try {
    const snapshot = await withTimeout(collectHwSnapshot(), PRONTIDAO_HW_TIMEOUT_MS)
    return {
      gpuVendor: snapshot.gpu.vendor,
      gpuModel: snapshot.gpu.model,
      vramTotalMb: snapshot.gpu.vramTotalMb,
      cpuTempC: snapshot.cpu.tempC,
      gpuTempC: snapshot.gpu.tempC
    }
  } catch {
    return null
  }
}

/** Normaliza "C:"/"C"/"c:\" para "C:"; qualquer outra coisa vira null. */
function normalizeDriveLetter(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const text = value
    .trim()
    .toUpperCase()
    .replace(/[\\/]+$/, '')
  if (/^[A-Z]:$/.test(text)) return text
  if (/^[A-Z]$/.test(text)) return `${text}:`
  return null
}

async function readDiskFree(): Promise<number | null> {
  try {
    const snapshot = await withTimeout(getSaudeDiscos(), PRONTIDAO_DISK_TIMEOUT_MS)
    const alvo = normalizeDriveLetter(process.env.SystemDrive ?? 'C:')
    if (!alvo) return null
    const volumes = [
      ...snapshot.disks.flatMap((disk) => disk.volumes),
      ...(snapshot.volumesSemDisco ?? [])
    ]
    const volume = volumes.find((candidate) => normalizeDriveLetter(candidate.letra) === alvo)
    const livre = volume?.livrePercent.valor
    return typeof livre === 'number' && Number.isFinite(livre) ? livre : null
  } catch {
    return null
  }
}

async function measureNetwork(alvo: ProntidaoAlvo): Promise<ProntidaoRedeResumo | null> {
  try {
    const ip =
      alvo.tipo === 'gateway'
        ? await getGatewayLocal(PRONTIDAO_GATEWAY_TIMEOUT_MS)
        : isValidIpv4(alvo.ip)
          ? alvo.ip
          : null
    if (!ip) return null

    const script = buildRedeDnsPingScript(ip)
    if (!script) return null

    const resultado = await runPowerShell(
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodePowerShellCommand(script)
      ],
      PRONTIDAO_PING_TIMEOUT_MS,
      null
    )
    if (resultado.timedOut) return null

    const resumo: RedeDnsPingResumo | null = parseRedeDnsPingJson(resultado.stdout)
    if (!resumo) return null
    // Só o agregado: o IP do alvo fica fora do retorno, do log e de qualquer erro.
    return {
      enviados: resumo.enviados,
      recebidos: resumo.recebidos,
      perdaPercent: resumo.perdaPercent,
      latenciaMediaMs: resumo.latenciaMediaMs,
      jitterMs: resumo.jitterMs
    }
  } catch {
    return null
  }
}

const DEFAULT_PRONTIDAO_DEPS: ProntidaoDeps = {
  readServiceState,
  readProcess: isKloudGamesRunning,
  readTcpPorts,
  readHardware,
  readDiskFree,
  measureNetwork
}

/**
 * Executa todas as sondas independentes em paralelo, com `Promise.allSettled`:
 * uma falha vira um item `nao_verificado` e nunca derruba o canal. O snapshot
 * não contém IP, caminho, nome de máquina nem dado pessoal.
 */
export async function checkProntidao(
  params: unknown,
  deps: ProntidaoDeps = DEFAULT_PRONTIDAO_DEPS
): Promise<ProntidaoSnapshot> {
  const normalizado = normalizeProntidaoCheckParams(params)
  if (!normalizado) {
    return comporSnapshot({
      supported: process.platform === 'win32',
      at: null,
      itens: [],
      alvoTipo: null,
      encoder: null,
      error: 'Parâmetro inválido para a verificação de prontidão.'
    })
  }

  const alvo: ProntidaoAlvo = normalizado.alvo ?? { tipo: 'gateway' }
  const [servicoRes, processoRes, tcpRes, hardwareRes, discoRes, redeRes] =
    await Promise.allSettled([
      deps.readServiceState(),
      deps.readProcess(),
      deps.readTcpPorts(),
      deps.readHardware(),
      deps.readDiskFree(),
      deps.measureNetwork(alvo)
    ] as const)

  const hardware = hardwareRes.status === 'fulfilled' ? hardwareRes.value : null
  const itens: ProntidaoItem[] = [
    servicoRes.status === 'fulfilled'
      ? avaliarServico(servicoRes.value)
      : avaliarServico('unknown'),
    processoRes.status === 'fulfilled'
      ? avaliarProcesso(processoRes.value)
      : itemFalha('processo', 'Não foi possível verificar o processo do Kloud Games agora.'),
    tcpRes.status === 'fulfilled'
      ? avaliarPortasTcp(tcpRes.value)
      : itemFalha('portas_tcp', 'Não foi possível testar as portas TCP agora.'),
    avaliarPortasUdp(),
    hardwareRes.status === 'fulfilled'
      ? avaliarEncoder(hardware ? { vendor: hardware.gpuVendor, model: hardware.gpuModel } : null)
      : itemFalha('encoder', 'Não foi possível ler a GPU para inferir o encoder.'),
    redeRes.status === 'fulfilled' ? avaliarRede(redeRes.value) : avaliarRede(null),
    discoRes.status === 'fulfilled'
      ? avaliarDisco(discoRes.value)
      : itemFalha('disco', 'Não foi possível ler o espaço livre do disco do sistema.'),
    hardwareRes.status === 'fulfilled'
      ? avaliarTemperaturas(hardware?.cpuTempC ?? null, hardware?.gpuTempC ?? null)
      : itemFalha('temperatura', 'Não foi possível ler as temperaturas de CPU/GPU.')
  ]

  const encoder = hardware && hardware.gpuVendor ? inferGpuEncoder(hardware.gpuVendor) : null

  // Log único e agregado: sem alvo, sem IP e sem resultado bruto de hardware.
  logger.info('prontidao-streaming', `verificação executada: ${itens.length} itens`)

  return comporSnapshot({
    supported: process.platform === 'win32',
    at: new Date().toISOString(),
    itens,
    alvoTipo: alvo.tipo,
    encoder
  })
}
