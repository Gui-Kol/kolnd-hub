// Sons sintetizados da transição de entrada do Big Picture.
//
// O whoosh de ruído filtrado acompanha a desintegração das partículas
// (140–820 ms do modelo) e o impacto grave curto cai no selo (1480–1700 ms).
// Tudo é gerado por Web Audio, sem assets: nenhum arquivo novo entra no build.
//
// O contexto é único e criado sob demanda — a entrada do Big Picture já vem de
// um gesto do usuário — e é fechado no stop, para nunca ficar um AudioContext
// órfão. Falha de áudio é silenciosa: som é enfeite e não pode impedir a
// navegação. A decisão respeita o espelho de “Sons” que o Big Picture mantém
// em `isSfxEnabled()`.

import {
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_SEAL_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import { isSfxEnabled } from './sfx'

/** Teto de ganho da transição (whoosh + impacto somados nunca passam disto). */
export const TRANSITION_SFX_MAX_GAIN = 0.3
/** Pico do whoosh durante a desintegração. */
export const TRANSITION_WHOOSH_PEAK = 0.15
/** Pico do impacto grave no selo. */
export const TRANSITION_IMPACT_PEAK = 0.15
/** Fração do impacto tocada em `prefers-reduced-motion` (sem whoosh). */
export const TRANSITION_REDUCED_IMPACT_SCALE = 0.4

export interface TransitionSfxDecision {
  readonly play: boolean
  readonly whoosh: boolean
  readonly impact: boolean
  /** Multiplicador do pico do impacto (1 normal, 0,4 em reduced). */
  readonly impactGainScale: number
}

export interface TransitionSfxEnvelope {
  readonly whoosh: {
    /** Início relativo ao começo da entrada, em ms. */
    readonly startMs: number
    readonly durationMs: number
    readonly peak: number
    readonly filterStartHz: number
    readonly filterEndHz: number
  }
  readonly impact: {
    /** Início relativo ao começo da entrada, em ms. */
    readonly startMs: number
    readonly durationMs: number
    readonly peak: number
    /** Frequência do seno no ataque e no fim (dentro de 70–90 Hz). */
    readonly frequencyStartHz: number
    readonly frequencyEndHz: number
  }
  /** Soma dos picos: o limite que o mixer da transição nunca ultrapassa. */
  readonly maxGain: number
}

const WHOOSH_START_RATIO = PARTICLE_FOCUS_END_MS / PARTICLE_TOTAL_MS
const WHOOSH_DURATION_RATIO = (PARTICLE_DISINTEGRATE_MS - PARTICLE_FOCUS_END_MS) / PARTICLE_TOTAL_MS
const IMPACT_START_RATIO = PARTICLE_VORTEX_END_MS / PARTICLE_TOTAL_MS
const IMPACT_DURATION_RATIO = PARTICLE_SEAL_MS / PARTICLE_TOTAL_MS
const IMPACT_FREQUENCY_START_HZ = 88
const IMPACT_FREQUENCY_END_HZ = 70
const WHOOSH_LOWPASS_START_HZ = 6000
const WHOOSH_LOWPASS_END_HZ = 480
const WHOOSH_HIGHPASS_START_HZ = 90
const WHOOSH_HIGHPASS_END_HZ = 620

/** Normaliza a duração total; valores inválidos caem no modelo completo. */
function sanitizeTotal(totalMs: number): number {
  return Number.isFinite(totalMs) && totalMs > 0 ? totalMs : PARTICLE_TOTAL_MS
}

/**
 * Decide se a transição pode tocar e o que toca. `reduced` mantém só o impacto
 * (a 40%), porque o whoosh é justamente o som da desintegração visual.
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
    return { play: false, whoosh: false, impact: false, impactGainScale: 0 }
  }
  if (reduced === true) {
    return {
      play: true,
      whoosh: false,
      impact: true,
      impactGainScale: TRANSITION_REDUCED_IMPACT_SCALE
    }
  }
  return { play: true, whoosh: true, impact: true, impactGainScale: 1 }
}

/**
 * Envelope puro da transição completa. Os tempos escalam a coreografia de
 * partículas para a duração real (1700 ms com captura, 1180 ms no fallback),
 * então o whoosh termina antes do impacto mesmo quando a entrada é mais curta.
 */
export function createTransitionEnvelope(totalMs: number): TransitionSfxEnvelope {
  const total = sanitizeTotal(totalMs)
  const whooshStartMs = Math.round(total * WHOOSH_START_RATIO)
  const whooshDurationMs = Math.max(1, Math.round(total * WHOOSH_DURATION_RATIO))
  const impactDurationMs = Math.max(1, Math.round(total * IMPACT_DURATION_RATIO))
  const impactStartMs = Math.min(
    Math.round(total * IMPACT_START_RATIO),
    Math.max(0, Math.round(total) - impactDurationMs)
  )

  return {
    whoosh: {
      startMs: whooshStartMs,
      durationMs: whooshDurationMs,
      peak: TRANSITION_WHOOSH_PEAK,
      filterStartHz: WHOOSH_LOWPASS_START_HZ,
      filterEndHz: WHOOSH_LOWPASS_END_HZ
    },
    impact: {
      startMs: impactStartMs,
      durationMs: impactDurationMs,
      peak: TRANSITION_IMPACT_PEAK,
      frequencyStartHz: IMPACT_FREQUENCY_START_HZ,
      frequencyEndHz: IMPACT_FREQUENCY_END_HZ
    },
    maxGain: TRANSITION_WHOOSH_PEAK + TRANSITION_IMPACT_PEAK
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

/** Ruído branco com lowpass→highpass varrendo junto com a desintegração. */
function scheduleWhoosh(
  ctx: AudioContext,
  whoosh: TransitionSfxEnvelope['whoosh'],
  now: number
): void {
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
  highpass.frequency.setValueAtTime(WHOOSH_HIGHPASS_START_HZ, start)
  highpass.frequency.exponentialRampToValueAtTime(WHOOSH_HIGHPASS_END_HZ, start + duration)

  const gain = ctx.createGain()
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(whoosh.peak, start + duration * 0.28)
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
    ? Math.min(180, Math.max(1, sanitizeTotal(totalMs)))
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
  /** Preferência “Sons” do Big Picture; o default herda o espelho do módulo. */
  sounds?: boolean
  reduced?: boolean
  /** Duração real da entrada em ms (1700 com captura, 1180 no fallback). */
  totalMs?: number
}

/**
 * Agenda whoosh + impacto da entrada (ou só o impacto suave em reduced).
 * Qualquer falha de áudio é silenciosa e nunca lança.
 */
export function playBigPictureTransition(options: PlayBigPictureTransitionOptions = {}): void {
  const totalMs = options.totalMs ?? PARTICLE_TOTAL_MS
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
    const envelope = createTransitionEnvelope(totalMs)
    if (decision.whoosh) scheduleWhoosh(ctx, envelope.whoosh, now)
    if (decision.impact) scheduleImpact(ctx, envelope, decision, totalMs, now)
  } catch {
    // Áudio bloqueado/indisponível: a entrada segue sem som.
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
