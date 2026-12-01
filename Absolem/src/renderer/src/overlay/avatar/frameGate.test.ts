import { describe, expect, it } from 'vitest'
import { AVATAR_STATES } from '../../../../shared/avatar'
import { evaluateFrameGate, frameIntervalMs, targetFpsForState } from './frameGate'

/** Simula um rAF de `hz` fixo e devolve os timestamps desenhados. */
function simulate(state: (typeof AVATAR_STATES)[number], hz: number, durationMs: number): number[] {
  const step = 1000 / hz
  let mark: number | null = null
  const draws: number[] = []
  for (let time = 0; time < durationMs - 1e-9; time += step) {
    const decision = evaluateFrameGate(state, mark, time)
    mark = decision.lastDrawMs
    if (decision.draw) draws.push(time)
  }
  return draws
}

describe('alvo de fps por estado', () => {
  it('idle roda a 30 fps e os estados animados a 60 fps', () => {
    expect(targetFpsForState('idle')).toBe(30)
    expect(frameIntervalMs('idle')).toBeCloseTo(1000 / 30)

    for (const state of ['listening', 'speaking', 'thinking'] as const) {
      expect(targetFpsForState(state)).toBe(60)
      expect(frameIntervalMs(state)).toBeCloseTo(1000 / 60)
    }
  })
})

describe('evaluateFrameGate', () => {
  it('idle desenha 30 quadros por segundo em qualquer refresh', () => {
    for (const hz of [60, 144, 165, 240]) {
      expect(simulate('idle', hz, 1000)).toHaveLength(30)
    }
  })

  it('listening/speaking/thinking desenham 60 quadros por segundo', () => {
    for (const hz of [60, 144, 165, 240]) {
      for (const state of ['listening', 'speaking', 'thinking'] as const) {
        expect(simulate(state, hz, 1000)).toHaveLength(60)
      }
    }
  })

  it('a média dos intervalos fica no alvo mesmo em 165 Hz', () => {
    const idle = simulate('idle', 165, 1000)
    const idleAvg = ((idle.at(-1) ?? 0) - (idle[0] ?? 0)) / (idle.length - 1)
    expect(idleAvg).toBeCloseTo(1000 / 30, 0)

    const speaking = simulate('speaking', 165, 1000)
    const speakingAvg = ((speaking.at(-1) ?? 0) - (speaking[0] ?? 0)) / (speaking.length - 1)
    expect(speakingAvg).toBeCloseTo(1000 / 60, 0)
  })

  it('o primeiro quadro sempre desenha e ancora no relógio atual', () => {
    expect(evaluateFrameGate('idle', null, 1234)).toEqual({ draw: true, lastDrawMs: 1234 })
  })

  it('descarta o quadro cedo e mantém o marco', () => {
    const first = evaluateFrameGate('idle', null, 0)
    const early = evaluateFrameGate('idle', first.lastDrawMs, 10)
    expect(early.draw).toBe(false)
    expect(early.lastDrawMs).toBe(0)
    // 31 ms já cabe na folga de 10% do alvo de 30 fps.
    expect(evaluateFrameGate('idle', 0, 31).draw).toBe(true)
    // 15 ms de 60 fps: 10 ms é cedo, 16 ms cabe.
    expect(evaluateFrameGate('speaking', 0, 10).draw).toBe(false)
    expect(evaluateFrameGate('speaking', 0, 16).draw).toBe(true)
  })

  it('relógio retrocedido desenha e reancora', () => {
    expect(evaluateFrameGate('idle', 500, 100)).toEqual({ draw: true, lastDrawMs: 100 })
  })

  it('parada longa desenha uma vez e não solta rajada de atrasados', () => {
    const afterStall = evaluateFrameGate('idle', 0, 5000)
    expect(afterStall).toEqual({ draw: true, lastDrawMs: 5000 })
    // O próximo vsync (6 ms depois) continua cedo para 30 fps.
    expect(evaluateFrameGate('idle', afterStall.lastDrawMs, 5006).draw).toBe(false)
  })
})
