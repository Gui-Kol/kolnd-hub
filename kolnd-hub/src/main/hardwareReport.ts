import { app } from 'electron'
import { hostname, userInfo } from 'os'
import { collectHwSnapshot } from './hwmon'
import { getSaudeDiscos } from './saude-discos'
import { getBenchmarkHistory, getSaudeWindowsLastResult } from './store'
import { computeBenchmarkProfiles } from '../shared/benchmarkProfiles'
import type { HwSnapshot } from '../shared/hwmon'
import type { BenchmarkEntry } from './store'
import type { SaudeDisco, SaudeDiscoValor } from '../shared/saude-discos'
import { redactSecrets } from './diagnostic'
import {
  HARDWARE_REPORT_NOTICE,
  redactPersonalData,
  renderHardwareReportTxt,
  serializeHardwareReportJson,
  type HardwareReportBenchmarkEntry,
  type HardwareReportData,
  type HardwareReportDisk,
  type HardwareReportFormat,
  type KnownPersonalData
} from '../shared/hardwareReport'

/**
 * Coletor do relatório de hardware (Configurações → Diagnóstico).
 *
 * Só lê fontes LOCAIS já disponíveis no Hub: snapshot do monitor, saúde básica
 * dos discos (sem UAC), histórico do benchmark, último resultado do DISM/SFC e
 * a versão do app. Nada de `collectSystemInfo`, logs, comandos, cwd, URLs,
 * nomes de jogos ou caminhos. Falha/timeout de um coletor vira uma seção
 * "indisponível" — nunca derruba a exportação.
 */

export const HARDWARE_REPORT_TIMEOUT_MS = 12_000
const BENCHMARK_HISTORY_LIMIT = 5
const BIOS_MOTIVO = 'não disponível nesta versão'

type TimeoutResult<T> = { ok: true; value: T } | { ok: false; motivo: string }

/** Roda a promessa contra um relógio; rejeição vira `motivo` (nunca lança). */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = HARDWARE_REPORT_TIMEOUT_MS
): Promise<TimeoutResult<T>> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const guarded = promise.then(
    (value): TimeoutResult<T> => ({ ok: true, value }),
    (): TimeoutResult<T> => ({ ok: false, motivo: 'indisponível' })
  )
  const timeout = new Promise<TimeoutResult<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, motivo: 'tempo esgotado' }), timeoutMs)
  })
  try {
    return await Promise.race([guarded, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

function safeRead<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

/** Inicia um coletor assíncrono capturando também um throw síncrono. */
function startCollector<T>(fn: () => Promise<T>): Promise<T> {
  return Promise.resolve().then(fn)
}

/** Texto honesto para um campo indisponível; UAC ganha a mensagem fixa. */
function missingReason(motivo: string | undefined): string {
  const trimmed = motivo?.trim()
  if (!trimmed) return 'não disponível'
  if (/administrador/i.test(trimmed)) return 'não disponível (requer administrador)'
  return `não disponível (${trimmed})`
}

function mapDisk(disk: SaudeDisco): HardwareReportDisk {
  const motivos = new Set<string>()
  const readNumber = (field: SaudeDiscoValor<number>): number | null => {
    if (field.valor !== null) return field.valor
    motivos.add(missingReason(field.motivo))
    return null
  }

  const volumes = disk.volumes.map((volume) => {
    if (volume.livrePercent.valor === null) {
      motivos.add(missingReason(volume.livrePercent.motivo))
    }
    // Só letra e percentual: o rótulo é nome escolhido pelo usuário e não
    // faz parte da whitelist exportada.
    return {
      letra: volume.letra,
      livrePercent: volume.livrePercent.valor
    }
  })

  return {
    nome: disk.nome,
    tipo: disk.tipo,
    saude: disk.saude,
    tamanhoBytes: readNumber(disk.tamanhoBytes),
    desgaste: readNumber(disk.desgaste),
    horasLigado: readNumber(disk.horasLigado),
    temperaturaC: readNumber(disk.temperaturaC),
    motivos: [...motivos],
    volumes
  }
}

function mapBenchmarkEntry(entry: BenchmarkEntry): HardwareReportBenchmarkEntry {
  const gpu = entry.gpu?.supported === true ? { score: entry.gpu.score } : null
  const profiles =
    entry.profiles ??
    computeBenchmarkProfiles({
      single: entry.single,
      multi: entry.multi,
      tests: entry.tests.map((test) => ({ id: test.id, multi: test.multi })),
      gpu
    })
  return {
    at: entry.at,
    single: entry.single,
    multi: entry.multi,
    ratio: entry.ratio,
    cores: entry.cores,
    gpu,
    profiles: { games: profiles.games, ia: profiles.ia, geral: profiles.geral }
  }
}

interface HardwareSections {
  hwDisponivel: boolean
  hwMotivo: string | null
  cpu: HardwareReportData['cpu']
  placaMae: HardwareReportData['placaMae']
  ram: HardwareReportData['ram']
  gpu: HardwareReportData['gpu']
}

function mapHardware(snapshot: HwSnapshot | null, motivo: string | null): HardwareSections {
  if (!snapshot) {
    return {
      hwDisponivel: false,
      hwMotivo: motivo ?? 'indisponível',
      cpu: { modelo: null },
      placaMae: { modelo: null, bios: null, biosMotivo: BIOS_MOTIVO },
      ram: { descricao: null, instaladaGb: null, velocidadeMhz: null },
      gpu: {
        modelo: null,
        vendor: null,
        vramTotalMb: null,
        driverVersion: null,
        driverDate: null
      }
    }
  }

  return {
    hwDisponivel: true,
    hwMotivo: null,
    cpu: { modelo: snapshot.specs.cpu ?? snapshot.cpu.model ?? null },
    placaMae: { modelo: snapshot.specs.board ?? null, bios: null, biosMotivo: BIOS_MOTIVO },
    ram: {
      descricao: snapshot.specs.ram ?? null,
      instaladaGb: snapshot.ram.installedGb ?? null,
      velocidadeMhz: snapshot.ram.speedMhz ?? null
    },
    gpu: {
      modelo: snapshot.specs.gpu ?? snapshot.gpu.model ?? null,
      vendor: snapshot.gpu.vendor ?? null,
      vramTotalMb: snapshot.gpu.vramTotalMb ?? null,
      driverVersion: snapshot.gpu.driverVersion ?? null,
      driverDate: snapshot.gpu.driverDate ?? null
    }
  }
}

/**
 * Monta o objeto whitelist já normalizado. `timeoutMs` é injetável só para os
 * testes; em produção o padrão é `HARDWARE_REPORT_TIMEOUT_MS`.
 */
export async function collectHardwareReportData(
  timeoutMs: number = HARDWARE_REPORT_TIMEOUT_MS
): Promise<HardwareReportData> {
  const [hwResult, disksResult] = await Promise.all([
    withTimeout(
      startCollector(() => collectHwSnapshot()),
      timeoutMs
    ),
    withTimeout(
      startCollector(() => getSaudeDiscos()),
      timeoutMs
    )
  ])

  const hardware = hwResult.ok
    ? mapHardware(hwResult.value, null)
    : mapHardware(null, hwResult.motivo)

  let discos: HardwareReportData['discos']
  if (!disksResult.ok) {
    discos = {
      disponivel: false,
      motivo: `não disponível (${disksResult.motivo})`,
      itens: []
    }
  } else {
    const snapshot = disksResult.value
    const disponivel = snapshot.supported && !snapshot.error
    discos = {
      disponivel,
      motivo: disponivel ? null : (snapshot.error ?? 'disponível apenas no Windows'),
      itens: disponivel ? snapshot.disks.map(mapDisk) : []
    }
  }

  const history = safeRead(() => getBenchmarkHistory(), [])
  const windows = safeRead(() => getSaudeWindowsLastResult(), null)

  return {
    aviso: HARDWARE_REPORT_NOTICE,
    geradoEm: new Date().toISOString(),
    hub: { versao: safeRead(() => app.getVersion(), 'indisponível') },
    ...hardware,
    discos,
    benchmark: {
      total: history.length,
      ultimas: history.slice(0, BENCHMARK_HISTORY_LIMIT).map(mapBenchmarkEntry)
    },
    saude: {
      windows: windows
        ? {
            status: windows.status,
            stage: windows.stage,
            at: windows.at,
            summary: windows.summary
          }
        : null
    }
  }
}

/** Dados conhecidos do ambiente — usados só para remoção, nunca gravados. */
function collectKnownPersonalData(): KnownPersonalData {
  const known: KnownPersonalData = {}
  try {
    const name = hostname()
    if (name) known.hostname = name
  } catch {
    // Sem hostname: segue só com username/paths conhecidos.
  }
  try {
    const user = userInfo().username
    if (user) known.username = user
  } catch {
    // Perfil sem usuário legível: a redação genérica continua valendo.
  }
  const paths: string[] = []
  for (const key of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP'] as const) {
    const value = process.env[key]
    if (value && value.trim()) paths.push(value.trim())
  }
  if (paths.length > 0) known.paths = paths
  return known
}

/**
 * Renderiza TXT/JSON e aplica as DUAS camadas no texto final:
 * `redactSecrets` (segredos) e `redactPersonalData` (dados pessoais).
 */
export function buildHardwareReport(
  format: HardwareReportFormat,
  data: HardwareReportData
): string {
  const rendered =
    format === 'json' ? serializeHardwareReportJson(data) : renderHardwareReportTxt(data)
  return redactPersonalData(redactSecrets(rendered), collectKnownPersonalData())
}
