// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PARTICLE_DISINTEGRATE_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import {
  TRANSITION_ENTER_TOTAL_MS,
  TRANSITION_EXIT_TOTAL_MS,
  TRANSITION_IMPACT_PEAK,
  TRANSITION_REDUCED_IMPACT_SCALE,
  TRANSITION_SFX_MAX_GAIN,
  TRANSITION_SHIMMER_PEAK,
  TRANSITION_WHOOSH_PEAK,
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

function filterSweep(filter: FakeFilterNode): { start: number; end: number } {
  const events = filter.frequency.events
  return { start: events[0].value, end: events[events.length - 1].value }
}

function layerGain(envelope: ReturnType<typeof createTransitionEnvelope>): number {
  return envelope.whoosh.peak + envelope.impact.peak + (envelope.shimmer?.peak ?? 0)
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
  it('alinha a entrada ao modelo de partículas (riser, shimmer e impacto)', () => {
    const envelope = createTransitionEnvelope(PARTICLE_TOTAL_MS)

    expect(envelope.direction).toBe('enter')
    expect(envelope.totalMs).toBe(PARTICLE_TOTAL_MS)
    expect(envelope.whoosh.startMs).toBe(PARTICLE_FOCUS_END_MS)
    expect(envelope.whoosh.startMs + envelope.whoosh.durationMs).toBe(PARTICLE_DISINTEGRATE_MS)
    expect(envelope.shimmer).not.toBeNull()
    expect(envelope.shimmer?.startMs).toBe(1450)
    expect((envelope.shimmer?.startMs ?? 0) + (envelope.shimmer?.durationMs ?? 0)).toBe(1640)
    expect(envelope.shimmer?.peak).toBe(TRANSITION_SHIMMER_PEAK)
    expect(envelope.impact.startMs).toBe(PARTICLE_VORTEX_END_MS)
    expect(envelope.impact.startMs + envelope.impact.durationMs).toBe(PARTICLE_TOTAL_MS)
  })

  it('usa o default enter quando a direção é omitida', () => {
    expect(createTransitionEnvelope(TRANSITION_ENTER_TOTAL_MS).direction).toBe('enter')
    expect(createTransitionEnvelope(TRANSITION_EXIT_TOTAL_MS).direction).toBe('enter')
  })

  it('monta a saída com whoosh reverso e fechamento, sem shimmer', () => {
    const envelope = createTransitionEnvelope(TRANSITION_EXIT_TOTAL_MS, 'exit')

    expect(envelope.direction).toBe('exit')
    expect(envelope.totalMs).toBe(TRANSITION_EXIT_TOTAL_MS)
    expect(envelope.whoosh.startMs).toBe(80)
    expect(envelope.whoosh.startMs + envelope.whoosh.durationMs).toBe(760)
    expect(envelope.whoosh.reverse).toBe(true)
    expect(envelope.whoosh.filterStartHz).toBeGreaterThan(envelope.whoosh.filterEndHz)
    expect(envelope.whoosh.highpassStartHz).toBeGreaterThan(envelope.whoosh.highpassEndHz)
    expect(envelope.shimmer).toBeNull()
    expect(envelope.impact.startMs).toBe(860)
    expect(envelope.impact.startMs + envelope.impact.durationMs).toBe(TRANSITION_EXIT_TOTAL_MS)
  })

  it('mantém os envelopes monotônicos nas duas direções e durações curtas', () => {
    const cases: Array<[number, 'enter' | 'exit']> = [
      [PARTICLE_TOTAL_MS, 'enter'],
      [TRANSITION_EXIT_TOTAL_MS, 'exit'],
      [1180, 'enter'],
      [500, 'exit']
    ]

    for (const [total, direction] of cases) {
      const envelope = createTransitionEnvelope(total, direction)
      const whooshEnd = envelope.whoosh.startMs + envelope.whoosh.durationMs
      const impactEnd = envelope.impact.startMs + envelope.impact.durationMs

      expect(envelope.whoosh.startMs).toBeGreaterThanOrEqual(0)
      expect(whooshEnd).toBeLessThanOrEqual(envelope.impact.startMs)
      expect(envelope.impact.startMs).toBeGreaterThanOrEqual(0)
      expect(impactEnd).toBeLessThanOrEqual(envelope.totalMs)
      if (envelope.shimmer) {
        const shimmerEnd = envelope.shimmer.startMs + envelope.shimmer.durationMs
        expect(envelope.shimmer.startMs).toBeGreaterThanOrEqual(whooshEnd)
        expect(shimmerEnd).toBeLessThanOrEqual(impactEnd)
      }
    }
  })

  it('mantém o whoosh antes do impacto na entrada curta do fallback', () => {
    const envelope = createTransitionEnvelope(1180, 'enter')

    expect(envelope.whoosh.startMs).toBeGreaterThan(0)
    expect(envelope.whoosh.startMs + envelope.whoosh.durationMs).toBeLessThan(
      envelope.impact.startMs
    )
    expect(envelope.impact.startMs + envelope.impact.durationMs).toBeLessThanOrEqual(1180)
  })

  it('nunca passa do teto de ganho nas duas direções', () => {
    for (const direction of ['enter', 'exit'] as const) {
      const envelope = createTransitionEnvelope(
        direction === 'exit' ? TRANSITION_EXIT_TOTAL_MS : PARTICLE_TOTAL_MS,
        direction
      )

      expect(envelope.whoosh.peak).toBeGreaterThanOrEqual(0.14)
      expect(envelope.whoosh.peak).toBeLessThanOrEqual(0.16)
      expect(envelope.impact.peak).toBe(0.16)
      expect(layerGain(envelope)).toBeCloseTo(envelope.maxGain)
      expect(envelope.maxGain).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
    }

    expect(
      Math.round(
        (TRANSITION_WHOOSH_PEAK + TRANSITION_IMPACT_PEAK + TRANSITION_SHIMMER_PEAK) * 1000
      ) / 1000
    ).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
  })

  it('sanitiza durações inválidas sem gerar tempos negativos', () => {
    for (const direction of ['enter', 'exit'] as const) {
      const canonical = direction === 'exit' ? TRANSITION_EXIT_TOTAL_MS : TRANSITION_ENTER_TOTAL_MS

      for (const total of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        const envelope = createTransitionEnvelope(total, direction)
        expect(envelope.totalMs).toBe(canonical)
        expect(envelope.whoosh.startMs).toBeGreaterThanOrEqual(0)
        expect(envelope.whoosh.durationMs).toBeGreaterThan(0)
        expect(envelope.impact.startMs).toBeGreaterThanOrEqual(0)
        expect(envelope.impact.durationMs).toBeGreaterThan(0)
        expect(envelope.maxGain).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)
      }
    }
  })

  it('mantém as frequências graves do impacto/fechamento em faixa audível', () => {
    const enter = createTransitionEnvelope(PARTICLE_TOTAL_MS, 'enter')
    const exit = createTransitionEnvelope(TRANSITION_EXIT_TOTAL_MS, 'exit')

    expect(enter.impact.frequencyStartHz).toBeGreaterThanOrEqual(70)
    expect(enter.impact.frequencyStartHz).toBeLessThanOrEqual(90)
    expect(enter.impact.frequencyEndHz).toBeGreaterThanOrEqual(70)
    expect(enter.impact.frequencyEndHz).toBeLessThanOrEqual(90)

    expect(exit.impact.frequencyStartHz).toBeGreaterThan(exit.impact.frequencyEndHz)
    expect(exit.impact.frequencyEndHz).toBeGreaterThanOrEqual(40)
    expect(exit.impact.frequencyStartHz).toBeLessThanOrEqual(120)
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

  it('toca whoosh + shimmer + impacto no modo normal', () => {
    const decision = shouldPlayTransitionSfx({ enabled: true, sounds: true, reduced: false })

    expect(decision).toEqual({
      play: true,
      whoosh: true,
      shimmer: true,
      impact: true,
      impactGainScale: 1
    })
  })

  it('em reduced remove whoosh/shimmer e deixa só o impacto a 40%', () => {
    const decision = shouldPlayTransitionSfx({ enabled: true, sounds: true, reduced: true })

    expect(decision.play).toBe(true)
    expect(decision.whoosh).toBe(false)
    expect(decision.shimmer).toBe(false)
    expect(decision.impact).toBe(true)
    expect(decision.impactGainScale).toBeCloseTo(TRANSITION_REDUCED_IMPACT_SCALE)
  })
})

describe('playBigPictureTransition', () => {
  it('cria um contexto e agenda riser + shimmer + impacto na entrada', () => {
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })

    expect(FakeAudioContext.instances).toHaveLength(1)
    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(1)
    expect(ctx.filters).toHaveLength(2)
    // 4 senos do shimmer + 1 impacto.
    expect(ctx.oscillators).toHaveLength(5)
    expect(ctx.bufferSources[0].startedAt).not.toBeNull()
    expect(ctx.oscillators.every((oscillator) => oscillator.startedAt !== null)).toBe(true)
    expect(maxGain(ctx)).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)

    const [lowpass, highpass] = ctx.filters
    expect(filterSweep(lowpass).end).toBeGreaterThan(filterSweep(lowpass).start)
    expect(filterSweep(highpass).end).toBeGreaterThan(filterSweep(highpass).start)
  })

  it('mantém a assinatura antiga tocando a entrada por default', () => {
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })

    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(1)
    expect(ctx.oscillators).toHaveLength(5)
  })

  it('agenda o whoosh reverso e o fechamento na saída, sem shimmer', () => {
    playBigPictureTransition({ direction: 'exit' })

    expect(FakeAudioContext.instances).toHaveLength(1)
    const ctx = FakeAudioContext.instances[0]
    expect(ctx.bufferSources).toHaveLength(1)
    expect(ctx.filters).toHaveLength(2)
    // Só o fechamento grave (sem cluster de shimmer).
    expect(ctx.oscillators).toHaveLength(1)
    expect(maxGain(ctx)).toBeLessThanOrEqual(TRANSITION_SFX_MAX_GAIN)

    const [lowpass, highpass] = ctx.filters
    expect(filterSweep(lowpass).end).toBeLessThan(filterSweep(lowpass).start)
    expect(filterSweep(highpass).end).toBeLessThan(filterSweep(highpass).start)
  })

  it('reaproveita o contexto entre disparos e fecha no stop', () => {
    playBigPictureTransition({ totalMs: PARTICLE_TOTAL_MS })
    playBigPictureTransition({ direction: 'exit', totalMs: TRANSITION_EXIT_TOTAL_MS })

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
    playBigPictureTransition({ direction: 'exit' })
    expect(FakeAudioContext.instances).toHaveLength(0)

    setSfxEnabled(true)
    playBigPictureTransition({ sounds: false, totalMs: PARTICLE_TOTAL_MS })
    playBigPictureTransition({ direction: 'exit', sounds: false })
    expect(FakeAudioContext.instances).toHaveLength(0)
  })

  it('em reduced toca só o impacto, bem abaixo do teto, nas duas direções', () => {
    for (const direction of ['enter', 'exit'] as const) {
      stopBigPictureTransition()
      playBigPictureTransition({ direction, reduced: true, totalMs: 150 })

      const ctx = FakeAudioContext.instances[FakeAudioContext.instances.length - 1]
      expect(ctx.bufferSources).toHaveLength(0)
      expect(ctx.filters).toHaveLength(0)
      expect(ctx.oscillators).toHaveLength(1)
      expect(maxGain(ctx)).toBeGreaterThan(0)
      expect(maxGain(ctx)).toBeLessThanOrEqual(
        TRANSITION_IMPACT_PEAK * TRANSITION_REDUCED_IMPACT_SCALE
      )
    }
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

    expect(() => playBigPictureTransition({ direction: 'exit' })).not.toThrow()
    expect(FakeAudioContext.instances).toHaveLength(0)
  })
})
