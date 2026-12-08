// Sons sintetizados da transição do Big Picture — entrada e saída.
//
// Entrada (1700 ms): riser de ruído filtrado na desintegração das partículas
// (140–820 ms), shimmer agudo curto no selo (1450–1640 ms) e impacto grave
// (1480–1700 ms). Saída (1100 ms): whoosh reverso descendente (80–760 ms) e
// fechamento grave (860–1100 ms). Tudo é gerado por Web Audio, sem assets:
// nenhum arquivo novo entra no build nem dependência nova no package.json.
//
// O contexto é único e criado sob demanda — a transição já vem de um gesto do
// usuário — e é fechado no stop, para nunca ficar um AudioContext órfão. Falha
// de áudio é silenciosa: som é enfeite e não pode impedir a navegação. A
// decisão respeita o espelho de “Sons” que o Big Picture mantém em
// `isSfxEnabled()`.

import {
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import { isSfxEnabled } from './sfx'

/** Direção da transição: abertura (enter) ou fechamento (exit). */
export type TransitionDirection = 'enter' | 'exit'

/** Teto de ganho da transição (soma dos picos de todas as camadas). */
export const TRANSITION_SFX_MAX_GAIN = 0.35
/** Pico do whoosh (riser na entrada, reverso na saída). */
export const TRANSITION_WHOOSH_PEAK = 0.14
/** Pico do impacto grave (entrada) ou fechamento (saída). */
export const TRANSITION_IMPACT_PEAK = 0.16
/** Pico somado do cluster de senos agudos do shimmer de entrada. */
export const TRANSITION_SHIMMER_PEAK = 0.05
/** Fração do impacto tocada em `prefers-reduced-motion` (sem whoosh/shimmer). */
export const TRANSITION_REDUCED_IMPACT_SCALE = 0.4
/** Duração canônica da entrada (com captura). */
export const TRANSITION_ENTER_TOTAL_MS = PARTICLE_TOTAL_MS
/** Duração canônica da saída. */
export const TRANSITION_EXIT_TOTAL_MS = 1100

export interface TransitionSfxDecision {
  readonly play: boolean
  readonly whoosh: boolean
  readonly shimmer: boolean
  readonly impact: boolean
  /** Multiplicador do pico do impacto (1 normal, 0,4 em reduced). */
  readonly impactGainScale: number
}

export interface TransitionWhooshEnvelope {
  /** Início relativo ao começo da transição, em ms. */
  readonly startMs: number
  readonly durationMs: number
  readonly peak: number
  readonly filterStartHz: number
  readonly filterEndHz: number
  readonly highpassStartHz: number
  readonly highpassEndHz: number
  /** Saída: sweep descendente (reverso), com pico mais tarde no envelope. */
  readonly reverse: boolean
}

export interface TransitionImpactEnvelope {
  /** Início relativo ao começo da transição, em ms. */
  readonly startMs: number
  readonly durationMs: number
  readonly peak: number
  /** Frequência do seno no ataque e no fim (grave). */
  readonly frequencyStartHz: number
  readonly frequencyEndHz: number
}

export interface TransitionShimmerEnvelope {
  readonly startMs: number
  readonly durationMs: number
  readonly peak: number
  /** Cluster de senos agudos; o ganho de cada um é `peak / length`. */
  readonly frequenciesHz: readonly number[]
}

export interface TransitionSfxEnvelope {
  readonly direction: TransitionDirection
  readonly totalMs: number
  readonly whoosh: TransitionWhooshEnvelope
  /** Só a entrada tem brilho; a saída fecha direto no grave. */
  readonly shimmer: TransitionShimmerEnvelope | null
  /** Impacto (entrada) ou fechamento grave (saída). */
  readonly impact: TransitionImpactEnvelope
  /** Soma dos picos: o limite que o mixer da transição nunca ultrapassa. */
  readonly maxGain: number
}

interface EnvelopeSpec {
  readonly totalMs: number
  readonly whoosh: {
    startMs: number
    endMs: number
    peak: number
    filterStartHz: number
    filterEndHz: number
    highpassStartHz: number
    highpassEndHz: number
    reverse: boolean
  }
  readonly shimmer: {
    startMs: number
    endMs: number
    peak: number
    frequenciesHz: readonly number[]
  } | null
  readonly impact: {
    startMs: number
    endMs: number
    peak: number
    frequencyStartHz: number
    frequencyEndHz: number
  }
}

// A saída dura 1100 ms: whoosh reverso na primeira metade e fechamento no fim.
const EXIT_WHOOSH_END_MS = 760
const EXIT_IMPACT_START_MS = 860
// O shimmer nasce 30 ms antes do selo para “acender” junto com o flash.
const ENTER_SHIMMER_START_MS = 1450
const ENTER_SHIMMER_END_MS = 1640
const ENTER_SHIMMER_FREQUENCIES_HZ = [1760, 2093, 2637, 3136] as const

const ENTER_SPEC: EnvelopeSpec = {
  totalMs: TRANSITION_ENTER_TOTAL_MS,
  whoosh: {
    startMs: PARTICLE_FOCUS_END_MS,
    endMs: PARTICLE_DISINTEGRATE_MS,
    peak: TRANSITION_WHOOSH_PEAK,
    // Riser: os filtros abrem enquanto o ruído sobe com a desintegração.
    filterStartHz: 420,
    filterEndHz: 7200,
    highpassStartHz: 90,
    highpassEndHz: 900,
    reverse: false
  },
  shimmer: {
    startMs: ENTER_SHIMMER_START_MS,
    endMs: ENTER_SHIMMER_END_MS,
    peak: TRANSITION_SHIMMER_PEAK,
    frequenciesHz: ENTER_SHIMMER_FREQUENCIES_HZ
  },
  impact: {
    startMs: PARTICLE_VORTEX_END_MS,
    endMs: PARTICLE_TOTAL_MS,
    peak: TRANSITION_IMPACT_PEAK,
    frequencyStartHz: 88,
    frequencyEndHz: 70
  }
}

const EXIT_SPEC: EnvelopeSpec = {
  totalMs: TRANSITION_EXIT_TOTAL_MS,
  whoosh: {
    startMs: 80,
    endMs: EXIT_WHOOSH_END_MS,
    peak: TRANSITION_WHOOSH_PEAK,
    // Reverso: os filtros fecham num sweep descendente, como fita rebobinando.
    filterStartHz: 7200,
    filterEndHz: 320,
    highpassStartHz: 900,
    highpassEndHz: 80,
    reverse: true
  },
  shimmer: null,
  impact: {
    startMs: EXIT_IMPACT_START_MS,
    endMs: TRANSITION_EXIT_TOTAL_MS,
    peak: TRANSITION_IMPACT_PEAK,
    frequencyStartHz: 90,
    frequencyEndHz: 58
  }
}

function canonicalTotal(direction: TransitionDirection): number {
  return direction === 'exit' ? TRANSITION_EXIT_TOTAL_MS : TRANSITION_ENTER_TOTAL_MS
}

/** Normaliza a duração total; valores inválidos caem no modelo da direção. */
function sanitizeTotal(totalMs: number, direction: TransitionDirection): number {
  return Number.isFinite(totalMs) && totalMs > 0
    ? Math.max(1, Math.round(totalMs))
    : canonicalTotal(direction)
}

/** Escala um intervalo canônico para a duração real, sempre dentro de [0, total]. */
function scaleRange(
  startMs: number,
  endMs: number,
  scale: number,
  total: number
): { startMs: number; durationMs: number } {
  const start = Math.min(total - 1, Math.max(0, Math.round(startMs * scale)))
  const end = Math.min(total, Math.max(start + 1, Math.round(endMs * scale)))
  return { startMs: start, durationMs: end - start }
}

/**
 * Decide se a transição pode tocar e o que toca. `reduced` mantém só o impacto
 * (a 40%), porque whoosh e shimmer são o som do movimento que o usuário pediu
 * para atenuar.
 */
export function shouldPlayTransitionSfx({
  enabled,
  sounds,
  reduced
}: {
  enabled: boolean
  sounds: boolean
  reduced: boolean
}): TransitionSfxDecision {
  if (enabled !== true || sounds !== true) {
    return { play: false, whoosh: false, shimmer: false, impact: false, impactGainScale: 0 }
  }
  if (reduced === true) {
    return {
      play: true,
      whoosh: false,
      shimmer: false,
      impact: true,
      impactGainScale: TRANSITION_REDUCED_IMPACT_SCALE
    }
  }
  return { play: true, whoosh: true, shimmer: true, impact: true, impactGainScale: 1 }
}

/**
 * Envelope puro da transição. Os tempos canônicos (1700 ms na entrada, 1100 ms
 * na saída) escalam para a duração real — a entrada de fallback dura 1180 ms —
 * então o whoosh sempre termina antes do impacto mesmo encurtado.
 */
export function createTransitionEnvelope(
  totalMs: number,
  direction: TransitionDirection = 'enter'
): TransitionSfxEnvelope {
  const resolved: TransitionDirection = direction === 'exit' ? 'exit' : 'enter'
  const spec = resolved === 'exit' ? EXIT_SPEC : ENTER_SPEC
  const total = sanitizeTotal(totalMs, resolved)
  const scale = total / spec.totalMs

  const whoosh = scaleRange(spec.whoosh.startMs, spec.whoosh.endMs, scale, total)
  const impact = scaleRange(spec.impact.startMs, spec.impact.endMs, scale, total)
  const shimmer = spec.shimmer
    ? scaleRange(spec.shimmer.startMs, spec.shimmer.endMs, scale, total)
    : null

  return {
    direction: resolved,
    totalMs: total,
    whoosh: {
      ...whoosh,
      peak: spec.whoosh.peak,
      filterStartHz: spec.whoosh.filterStartHz,
      filterEndHz: spec.whoosh.filterEndHz,
      highpassStartHz: spec.whoosh.highpassStartHz,
      highpassEndHz: spec.whoosh.highpassEndHz,
      reverse: spec.whoosh.reverse
    },
    shimmer:
      spec.shimmer && shimmer
        ? {
            ...shimmer,
            peak: spec.shimmer.peak,
            frequenciesHz: [...spec.shimmer.frequenciesHz]
          }
        : null,
    impact: {
      ...impact,
      peak: spec.impact.peak,
      frequencyStartHz: spec.impact.frequencyStartHz,
      frequencyEndHz: spec.impact.frequencyEndHz
    },
    // Arredonda em milésimos: a soma em ponto flutuante daria 0,35000000000000003.
    maxGain:
      Math.round(
        (spec.whoosh.peak + spec.impact.peak + (spec.shimmer ? spec.shimmer.peak : 0)) * 1000
      ) / 1000
  }
}

let audioContext: AudioContext | null = null
let activeSources: AudioScheduledSourceNode[] = []
let activeNodes: AudioNode[] = []

/** Contexto lazy: um por ciclo de vida; nunca um por quadro/som. */
function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (audioContext && audioContext.state !== 'closed') return audioContext
  audioContext = null
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    audioContext = new Ctor()
  } catch {
    audioContext = null
  }
  return audioContext
}

/** Para e desconecta os nós agendados, mantendo o contexto para reuso. */
function stopActiveNodes(): void {
  const now = audioContext?.currentTime
  for (const source of activeSources) {
    try {
      if (now === undefined) source.stop()
      else source.stop(now)
    } catch {
      // Já parado/fechado: nada a fazer.
    }
  }
  activeSources = []
  for (const node of activeNodes) {
    try {
      node.disconnect()
    } catch {
      // Nó já desconectado: nada a fazer.
    }
  }
  activeNodes = []
}

function noiseBuffer(ctx: AudioContext, durationSeconds: number): AudioBuffer {
  const length = Math.max(1, Math.ceil(ctx.sampleRate * durationSeconds))
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let index = 0; index < length; index += 1) data[index] = Math.random() * 2 - 1
  return buffer
}

/**
 * Ruído branco filtrado. O riser abre lowpass/highpass; o reverso da saída
 * faz o caminho contrário e adia o pico, para soar como uma fita rebobinando.
 */
function scheduleWhoosh(ctx: AudioContext, whoosh: TransitionWhooshEnvelope, now: number): void {
  const start = now + whoosh.startMs / 1000
  const duration = Math.max(0.01, whoosh.durationMs / 1000)

  const source = ctx.createBufferSource()
  source.buffer = noiseBuffer(ctx, duration)

  const lowpass = ctx.createBiquadFilter()
  lowpass.type = 'lowpass'
  lowpass.Q.value = 0.9
  lowpass.frequency.setValueAtTime(whoosh.filterStartHz, start)
  lowpass.frequency.exponentialRampToValueAtTime(whoosh.filterEndHz, start + duration)

  const highpass = ctx.createBiquadFilter()
  highpass.type = 'highpass'
  highpass.Q.value = 0.7
  highpass.frequency.setValueAtTime(whoosh.highpassStartHz, start)
  highpass.frequency.exponentialRampToValueAtTime(whoosh.highpassEndHz, start + duration)

  const gain = ctx.createGain()
  const peakAt = start + duration * (whoosh.reverse ? 0.68 : 0.28)
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(whoosh.peak, peakAt)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)

  source.connect(lowpass)
  lowpass.connect(highpass)
  highpass.connect(gain)
  gain.connect(ctx.destination)
  source.start(start)
  source.stop(start + duration + 0.02)

  activeSources.push(source)
  activeNodes.push(source, lowpass, highpass, gain)
}

/** Cluster de senos agudos: um brilho curto, dividido para somar só `peak`. */
function scheduleShimmer(ctx: AudioContext, shimmer: TransitionShimmerEnvelope, now: number): void {
  const start = now + shimmer.startMs / 1000
  const duration = Math.max(0.01, shimmer.durationMs / 1000)
  const count = Math.max(1, shimmer.frequenciesHz.length)
  const perOscillator = Math.max(0.0001, shimmer.peak / count)
  const attack = Math.min(0.012, duration / 3)

  for (const frequency of shimmer.frequenciesHz) {
    const oscillator = ctx.createOscillator()
    oscillator.type = 'sine'
    oscillator.frequency.setValueAtTime(frequency, start)

    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(perOscillator, start + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)

    oscillator.connect(gain)
    gain.connect(ctx.destination)
    oscillator.start(start)
    oscillator.stop(start + duration + 0.02)

    activeSources.push(oscillator)
    activeNodes.push(oscillator, gain)
  }
}

/** Seno grave com queda curta de frequência e envelope de impacto. */
function scheduleImpact(
  ctx: AudioContext,
  envelope: TransitionSfxEnvelope,
  decision: TransitionSfxDecision,
  totalMs: number,
  now: number
): void {
  const reduced = decision.impactGainScale < 1
  // Em reduced a entrada inteira dura 150 ms: o impacto entra no começo e
  // termina junto com o fade, em vez de ser cortado no meio do selo.
  const startMs = reduced ? 0 : envelope.impact.startMs
  const durationMs = reduced
    ? Math.min(180, Math.max(1, sanitizeTotal(totalMs, envelope.direction)))
    : envelope.impact.durationMs
  const start = now + startMs / 1000
  const duration = Math.max(0.01, durationMs / 1000)
  const attack = Math.min(0.006, duration / 4)
  const peak = Math.max(0.0001, envelope.impact.peak * decision.impactGainScale)

  const oscillator = ctx.createOscillator()
  oscillator.type = 'sine'
  oscillator.frequency.setValueAtTime(envelope.impact.frequencyStartHz, start)
  oscillator.frequency.exponentialRampToValueAtTime(
    envelope.impact.frequencyEndHz,
    start + duration
  )

  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(peak, start + attack)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)

  oscillator.connect(gain)
  gain.connect(ctx.destination)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.02)

  activeSources.push(oscillator)
  activeNodes.push(oscillator, gain)
}

export interface PlayBigPictureTransitionOptions {
  /** Entrada (default, compatível com a chamada antiga) ou saída. */
  direction?: TransitionDirection
  /** Preferência “Sons” do Big Picture; o default herda o espelho do módulo. */
  sounds?: boolean
  reduced?: boolean
  /** Duração real da transição em ms; o default é a canônica da direção. */
  totalMs?: number
}

/**
 * Agenda a transição completa da direção (ou só o impacto suave em reduced).
 * Qualquer falha de áudio é silenciosa e nunca lança.
 */
export function playBigPictureTransition(options: PlayBigPictureTransitionOptions = {}): void {
  const direction: TransitionDirection = options.direction === 'exit' ? 'exit' : 'enter'
  const totalMs = options.totalMs ?? canonicalTotal(direction)
  const decision = shouldPlayTransitionSfx({
    enabled: isSfxEnabled(),
    sounds: options.sounds ?? true,
    reduced: options.reduced === true
  })
  if (!decision.play) return

  try {
    // Um novo disparo não pode empilhar o anterior; o contexto é reaproveitado.
    stopActiveNodes()
    const ctx = getContext()
    if (!ctx) return
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)

    const now = ctx.currentTime
    const envelope = createTransitionEnvelope(totalMs, direction)
    if (decision.whoosh) scheduleWhoosh(ctx, envelope.whoosh, now)
    if (decision.shimmer && envelope.shimmer) scheduleShimmer(ctx, envelope.shimmer, now)
    if (decision.impact) scheduleImpact(ctx, envelope, decision, totalMs, now)
  } catch {
    // Áudio bloqueado/indisponível: a transição segue sem som.
    stopActiveNodes()
  }
}

/** Para a transição e fecha o contexto: o unmount não deixa áudio órfão. */
export function stopBigPictureTransition(): void {
  stopActiveNodes()
  const ctx = audioContext
  audioContext = null
  if (!ctx) return
  try {
    if (ctx.state !== 'closed') void ctx.close().catch(() => undefined)
  } catch {
    // Contexto já fechado: nada a fazer.
  }
}
