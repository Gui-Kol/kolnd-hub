// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import {
  TRANSITION_IMPACT_PEAK,
  TRANSITION_REDUCED_IMPACT_SCALE,
  TRANSITION_SFX_MAX_GAIN,
  createTransitionEnvelope,
  playBigPictureTransition,
  shouldPlayTransitionSfx,
  stopBigPictureTransition
} from './bigPictureSfx'
import { setSfxEnabled } from './sfx'

interface ParamEvent {
  type: 'set' | 'linear' | 'exponential'
  value: number
  time: number
}

class FakeAudioParam {
  events: ParamEvent[] = []

  setValueAtTime(value: number, time: number): this {
    this.events.push({ type: 'set', value, time })
    return this
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.events.push({ type: 'linear', value, time })
    return this
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.events.push({ type: 'exponential', value, time })
    return this
  }

  cancelScheduledValues(_time: number): void {}
}

class FakeAudioNode {
  connections: FakeAudioNode[] = []

  connect(target: FakeAudioNode): FakeAudioNode {
    this.connections.push(target)
    return target
  }

  disconnect(): void {
    this.connections = []
  }
}

class FakeGainNode extends FakeAudioNode {
  gain = new FakeAudioParam()
}

class FakeFilterNode extends FakeAudioNode {
  type: BiquadFilterType = 'lowpass'
  frequency = new FakeAudioParam()
  Q = new FakeAudioParam()
}

class FakeSourceNode extends FakeAudioNode {
  buffer: AudioBuffer | null = null
  startedAt: number | null = null
  stoppedAt: number | null = null

  start(when = 0): void {
    this.startedAt = when
  }

  stop(when = 0): void {
    this.stoppedAt = when
  }
}

class FakeOscillatorNode extends FakeSourceNode {
  type: OscillatorType = 'sine'
  frequency = new FakeAudioParam()
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []

  state: AudioContextState = 'running'
  currentTime = 0
  sampleRate = 48000
  destination = new FakeAudioNode()
  bufferSources: FakeSourceNode[] = []
  oscillators: FakeOscillatorNode[] = []
  gains: FakeGainNode[] = []
  filters: FakeFilterNode[] = []
  closeCalls = 0
  resumeCalls = 0

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  createGain(): FakeGainNode {
    const node = new FakeGainNode()
    this.gains.push(node)
    return node
  }

  createBufferSource(): FakeSourceNode {
    const node = new FakeSourceNode()
    this.bufferSources.push(node)
    return node
  }

  createBiquadFilter(): FakeFilterNode {
    const node = new FakeFilterNode()
    this.filters.push(node)
    return node
  }

  createOscillator(): FakeOscillatorNode {
    const node = new FakeOscillatorNode()
    this.oscillators.push(node)
    return node
  }

  createBuffer(_channels: number, length: number, _sampleRate: number): AudioBuffer {
    const data = new Float32Array(length)
    return { getChannelData: (_channel: number) => data } as unknown as AudioBuffer
  }

  resume(): Promise<void> {
    this.resumeCalls += 1
    this.state = 'running'
    return Promise.resolve()
  }

  close(): Promise<void> {
    this.closeCalls += 1
    this.state = 'closed'
    return Promise.resolve()
  }
}

function maxGain(ctx: FakeAudioContext): number {
  return Math.max(0, ...ctx.gains.flatMap((node) => node.gain.events.map((event) => event.value)))
}

beforeEach(() => {
  FakeAudioContext.instances = []
  vi.stubGlobal('AudioContext', FakeAudioContext)
  setSfxEnabled(true)
})

afterEach(() => {
  stopBigPictureTransition()
  setSfxEnabled(true)
  vi.unstubAllGlobals()
})

describe('createTransitionEnvelope', () => {
  it('alinha o whoosh à desintegração e o impacto ao selo', () => {
    const envelope = createTransitionEnvelope(PARTICLE_TOTAL_MS)

    expect(envelope.whoosh.startMs).toBe(PARTICLE_FOCUS_END_MS)
    expect(envelope.whoosh.startMs + envelope.whoosh.durationMs).toBe(PARTICLE_DISINTEGRATE_MS)
    expect(envelope.impact.startMs).toBe(PARTICLE_VORTEX_END_MS)
    expect(envelope.impact.startMs + envelope.impact.durationMs).toBe(PARTICLE_TOTAL_MS)
  })

  it('mantém o whoosh antes do impacto na entrada curta do fallback', () => {
    const envelope = createTransitionEnvelope(1180)

    expect(envelope.whoosh.startMs).toBeGreaterThan(0)
    expect(envelope.whoosh.startMs + envelope.whoosh.durationMs).toBeLessThan(
      envelope.impact.startMs
    )
    expect(envelope.impact.startMs + envelope.impact.durationMs).toBeLessThanOrEqual(1180)
  })

  it('nunca passa do teto de ganho da transição', () => {
    const envelope = createTransitionEnvelope(PARTICLE_TOTAL_MS)

    expect(envelope.whoosh.peak).toBeGreaterThan(0)
    expect(envelope.impact.peak).toBeGreaterThan(0)
    expect(envelope.maxGain).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
    expect(envelope.whoosh.peak + envelope.impact.peak).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
  })

  it('sanitiza durações inválidas sem gerar tempos negativos', () => {
    for (const total of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      const envelope = createTransitionEnvelope(total)
      expect(envelope.whoosh.startMs).toBeGreaterThanOrEqual(0)
      expect(envelope.whoosh.durationMs).toBeGreaterThan(0)
      expect(envelope.impact.startMs).toBeGreaterThanOrEqual(0)
      expect(envelope.impact.durationMs).toBeGreaterThan(0)
      expect(envelope.maxGain).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
    }
  })

  it('mantém a frequência do impacto na faixa grave de 70–90 Hz', () => {
    const envelope = createTransitionEnvelope(PARTICLE_TOTAL_MS)

    expect(envelope.impact.frequencyStartHz).toBeGreaterThanOrEqual(70)
    expect(envelope.impact.frequencyStartHz).toBeLessThanOrEqual(90)
    expect(envelope.impact.frequencyEndHz).toBeGreaterThanOrEqual(70)
    expect(envelope.impact.frequencyEndHz).toBeLessThanOrEqual(90)
  })
})

describe('shouldPlayTransitionSfx', () => {
  it('não toca nada com sons desligados', () => {
    expect(shouldPlayTransitionSfx({ enabled: false, sounds: true, reduced: false }).play).toBe(
      false
    )
    expect(shouldPlayTransitionSfx({ enabled: true, sounds: false, reduced: false }).play).toBe(
      false
    )
    expect(shouldPlayTransitionSfx({ enabled: true, sounds: true, reduced: false }).whoosh).toBe(
      true
    )
  })

  it('toca whoosh + impacto no modo normal', () => {
    const decision = shouldPlayTransitionSfx({ enabled: true, sounds: true, reduced: false })

    expect(decision).toEqual({
      play: true,
      whoosh: true,
      impact: true,
      impactGainScale: 1
    })
  })

  it('em reduced remove o whoosh e deixa só o impacto a 40%', () => {
    const decision = shouldPlayTransitionSfx({ enabled: true, sounds: true, reduced: true })

    expect(decision.play).toBe(true)
    expect(decision.whoosh).toBe(false)
    expect(decision.impact).toBe(true)
    expect(decision.impactGainScale).toBeCloseTo(TRANSITION_REDUCED_IMPACT_SCALE)
  })
})

describe('playBigPictureTransition', () => {
  it('cria um contexto e agenda whoosh + impacto no modo normal', () => {
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })

    expect(FakeAudioContext.instances).toHaveLength(1)
    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(1)
    expect(ctx.oscillators).toHaveLength(1)
    expect(ctx.filters).toHaveLength(2)
    expect(ctx.bufferSources[0].startedAt).not.toBeNull()
    expect(ctx.oscillators[0].startedAt).not.toBeNull()
    expect(maxGain(ctx)).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
  })

  it('reaproveita o contexto entre disparos e fecha no stop', () => {
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })

    expect(FakeAudioContext.instances).toHaveLength(1)
    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(2)

    stopBigPictureTransition()
    expect(ctx.closeCalls).toBe(1)
    expect(ctx.bufferSources.every((source) => source.stoppedAt !== null)).toBe(true)
    expect(ctx.oscillators.every((oscillator) => oscillator.stoppedAt !== null)).toBe(true)

    // Depois do close, um novo disparo cria outro contexto sob demanda.
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })
    expect(FakeAudioContext.instances).toHaveLength(2)
  })

  it('não cria contexto com a preferência de sons desligada', () => {
    setSfxEnabled(false)
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })
    expect(FakeAudioContext.instances).toHaveLength(0)

    setSfxEnabled(true)
    playBigPictureTransition({ sounds: false, totalMs: PARTICLE_TOTAL_MS })
    expect(FakeAudioContext.instances).toHaveLength(0)
  })

  it('em reduced toca só o impacto, bem abaixo do teto', () => {
    playBigPictureTransition({ reduced: true, totalMs: 150 })

    expect(FakeAudioContext.instances).toHaveLength(1)
    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(0)
    expect(ctx.oscillators).toHaveLength(1)
    expect(maxGain(ctx)).toBeGreaterThan(0)
    expect(maxGain(ctx)).toBeLessThanOrEqual(
      TRANSITION_IMPACT_PEAK * TRANSITION_REDUCED_IMPACT_SCALE
    )
  })

  it('stop é idempotente e não lança sem contexto', () => {
    expect(() => stopBigPictureTransition()).not.toThrow()
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })
    expect(() => {
      stopBigPictureTransition()
      stopBigPictureTransition()
    }).not.toThrow()
    expect(FakeAudioContext.instances[0].closeCalls).toBe(1)
  })

  it('falha ao criar o contexto é silenciosa', () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('audio bloqueado')
        }
      }
    )

    expect(() => playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })).not.toThrow()
    expect(FakeAudioContext.instances).toHaveLength(0)
  })
})
