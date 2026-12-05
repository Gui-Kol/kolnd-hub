import type { HwSnapshot } from '../shared/hwmon'
import type { SaudeDiscosSnapshot } from '../shared/saude-discos'
import {
  SAUDE_SAMPLE_INTERVAL_MS,
  avaliarSaudeAlertas,
  type SaudeAlertaTipo,
  type SaudeAlertasPrefs,
  type SaudeAmostra,
  type SaudeAmostraDisco,
  type SaudeAmostraNivel,
  type SaudeAmostraVolume
} from '../shared/saudeTendencia'
import { collectHwSnapshot } from './hwmon'
import { getSaudeDiscos } from './saude-discos'
import { appendSaudeHistorySample, getSaudeAlertas, setSaudeAlertasPrefs } from './store'
import { isAnyUninstallInProgress } from './uninstaller'
import { isGameSuspended, onGameSuspensionChange, recordSkippedWork } from './gameSuspension'
import { logger } from './logger'

/**
 * Amostrador ÚNICO de saúde no main (30 min).
 *
 * - Sem segundo polling do hwmon: usa `collectHwSnapshot()` direto (chamada de
 *   baixa frequência) e `getSaudeDiscos()` sem argumentos (básica ou cache
 *   admin já autorizado). Nunca passa `elevated: true` — nenhum UAC automático.
 * - Durante o jogo suspenso (feature 9) o tick não coleta; ao retomar, coleta
 *   imediatamente.
 * - Falha de qualquer fonte descarta a amostra e não derruba o main.
 * - Logs só com fonte/tipo/contagem — nunca valores, nome, serial ou usuário.
 */

export interface SaudeHistoryDeps {
  collectHw?: () => Promise<HwSnapshot>
  getDiscos?: () => Promise<SaudeDiscosSnapshot>
  append?: (amostra: SaudeAmostra) => boolean
  getAlertPrefs?: () => SaudeAlertasPrefs
  saveAlertPrefs?: (prefs: SaudeAlertasPrefs) => boolean
  notify?: (tipos: SaudeAlertaTipo[]) => void
  now?: () => number
  /** Desinstalação em andamento — pausa o tick inteiro. */
  isPaused?: () => boolean
  /** Jogo em execução (feature 9) — pula a coleta e registra o trabalho evitado. */
  isGameSuspended?: () => boolean
  recordSkipped?: () => void
  /** Assina transições de suspensão por jogo; devolve o unsubscribe. */
  onGameSuspensionChange?: (listener: (suspended: boolean) => void) => () => void
}

function mapVolumes(snapshot: SaudeDiscosSnapshot): SaudeAmostraVolume[][] {
  return snapshot.disks.map((disco) =>
    disco.volumes
      .filter((volume): volume is typeof volume & { letra: string } => volume.letra !== null)
      .map((volume) => ({
        letra: volume.letra,
        livrePercent: volume.livrePercent.valor
      }))
  )
}

/**
 * Monta a amostra a partir dos snapshots, copiando SÓ os campos permitidos.
 * `nome`, rótulo do volume, serial, sistema de arquivos e etc. nunca entram.
 * Desgaste/temperatura de disco só existem quando o snapshot é `source: 'admin'`.
 */
export function amostraDeSnapshots(
  hw: HwSnapshot,
  discos: SaudeDiscosSnapshot,
  at: number
): SaudeAmostra {
  const admin = discos.source === 'admin'
  const volumes = mapVolumes(discos)
  const amostraDiscos: SaudeAmostraDisco[] = discos.disks.map((disco, index) => ({
    id: disco.id,
    saude: disco.saude as SaudeAmostraNivel,
    desgaste: admin ? disco.desgaste.valor : null,
    temperaturaC: admin ? disco.temperaturaC.valor : null,
    volumes: volumes[index] ?? []
  }))
  return {
    at: new Date(at).toISOString(),
    cpuTempC: hw.cpu.tempC,
    gpuTempC: hw.gpu.tempC,
    ramUsedPercent: hw.ram.usedPercent,
    discos: amostraDiscos
  }
}

/**
 * Captura explícita de uma leitura elevada (clique em "Detalhes com
 * administrador"). Grava UMA amostra só com o snapshot `source: 'admin'`.
 * Chamada fora do amostrador; não abre UAC por si só.
 */
export function registrarSnapshotAdmin(
  snapshot: SaudeDiscosSnapshot,
  deps: { append?: (amostra: SaudeAmostra) => boolean; now?: () => number } = {}
): boolean {
  if (!snapshot.supported || snapshot.source !== 'admin' || snapshot.error || !snapshot.at) {
    return false
  }
  const now = deps.now ?? (() => Date.now())
  const append = deps.append ?? appendSaudeHistorySample
  const at = Date.parse(snapshot.at)
  const volumes = mapVolumes(snapshot)
  const amostra: SaudeAmostra = {
    at: Number.isFinite(at) ? new Date(at).toISOString() : new Date(now()).toISOString(),
    cpuTempC: null,
    gpuTempC: null,
    ramUsedPercent: null,
    discos: snapshot.disks.map((disco, index) => ({
      id: disco.id,
      saude: disco.saude as SaudeAmostraNivel,
      desgaste: disco.desgaste.valor,
      temperaturaC: disco.temperaturaC.valor,
      volumes: volumes[index] ?? []
    }))
  }
  return append(amostra)
}

/** Uma execução do amostrador (exportada para teste com deps injetadas). */
export async function runSaudeSampleTick(deps: SaudeHistoryDeps = {}): Promise<boolean> {
  const isPaused = deps.isPaused ?? isAnyUninstallInProgress
  if (isPaused()) return false

  const isSuspended = deps.isGameSuspended ?? isGameSuspended
  if (isSuspended()) {
    ;(deps.recordSkipped ?? (() => recordSkippedWork('saude')))()
    return false
  }

  // Guarda de sobreposição: um tick atrasado não coleta em paralelo.
  if (running) return false
  running = true
  try {
    const now = deps.now ?? (() => Date.now())
    const collectHw = deps.collectHw ?? collectHwSnapshot
    const getDiscos = deps.getDiscos ?? (() => getSaudeDiscos())
    const [hw, discos] = await Promise.allSettled([collectHw(), getDiscos()])
    if (hw.status === 'rejected' || discos.status === 'rejected') {
      const fontes = [
        hw.status === 'rejected' ? 'hwmon' : null,
        discos.status === 'rejected' ? 'discos' : null
      ]
        .filter((fonte): fonte is string => fonte !== null)
        .join(',')
      logger.warn('saude', `amostra descartada (fonte=${fontes})`)
      return false
    }

    const at = now()
    const amostra = amostraDeSnapshots(hw.value, discos.value, at)
    const append = deps.append ?? appendSaudeHistorySample
    append(amostra)

    const getPrefs = deps.getAlertPrefs ?? getSaudeAlertas
    const prefs = getPrefs()
    if (!prefs.habilitado) return true

    const avaliacao = avaliarSaudeAlertas(amostra, prefs, at)
    const save = deps.saveAlertPrefs ?? setSaudeAlertasPrefs
    // Persistir o estado ANTES de notificar: se o save falhar, não avisa. Assim
    // um reinício nunca reavisa a mesma condição no mesmo dia.
    if (!save(avaliacao.prefs)) return true
    if (avaliacao.notificar.length === 0) return true

    const notify = deps.notify ?? (() => undefined)
    notify(avaliacao.notificar)
    logger.info('saude', `alertas de saúde: tipos=${avaliacao.notificar.join(',')}`)
    return true
  } catch (err) {
    // Rede de segurança: nenhuma falha inesperada sobe para o timer.
    logger.warn(
      'saude',
      `falha inesperada no amostrador: ${err instanceof Error ? err.message : String(err)}`
    )
    return false
  } finally {
    running = false
  }
}

let timer: ReturnType<typeof setInterval> | null = null
let running = false
let generation = 0
let unsubscribeSuspension: (() => void) | null = null
let estavaSuspenso = false

function clearTimer(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

/**
 * Liga o amostrador: tick imediato + intervalo de 30 min. Assina a suspensão
 * por jogo para coletar imediatamente ao retomar.
 */
export function startSaudeHistorySampler(deps: SaudeHistoryDeps = {}): void {
  if (timer !== null) return
  generation += 1
  const token = generation

  void runSaudeSampleTick(deps)
  timer = setInterval(() => {
    if (token !== generation) return
    void runSaudeSampleTick(deps)
  }, SAUDE_SAMPLE_INTERVAL_MS)

  const subscribe =
    deps.onGameSuspensionChange ??
    ((listener: (suspended: boolean) => void) =>
      onGameSuspensionChange((status) => listener(status.suspended)))
  try {
    unsubscribeSuspension = subscribe((suspended) => {
      if (token !== generation) return
      if (suspended) {
        estavaSuspenso = true
        return
      }
      if (!estavaSuspenso) return
      estavaSuspenso = false
      // Coleta imediata ao retomar — sem esperar os 30 min do próximo tick.
      void runSaudeSampleTick(deps)
    })
  } catch (err) {
    logger.warn(
      'saude',
      `não foi possível assinar a suspensão por jogo: ${
        err instanceof Error ? err.message : String(err)
      }`
    )
  }
}

/** Para o timer e a assinatura no `before-quit`. */
export function stopSaudeHistorySampler(): void {
  generation += 1
  clearTimer()
  unsubscribeSuspension?.()
  unsubscribeSuspension = null
  estavaSuspenso = false
}

/** Apenas para testes: derruba o singleton. */
export function resetSaudeHistorySamplerForTests(): void {
  stopSaudeHistorySampler()
  running = false
}
