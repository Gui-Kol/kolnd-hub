import { describe, expect, it } from 'vitest'
import { AVATAR_STATES } from '../../../../shared/avatar'
import {
  BALL_COLORS,
  ballColorForState,
  ballDiameter,
  ballVisualFrame,
  createAvatarBall
} from './ball'

const EXPECTED_COLORS: Record<string, string> = {
  idle: '#3b82f6',
  listening: '#22c55e',
  speaking: '#eab308',
  thinking: '#f59e0b',
  error: '#ef4444'
}

const ZERO_METRICS = {
  fps: 0,
  frameMs: 0,
  drawCalls: 0,
  triangles: 0,
  degradation: 0
}

interface FakeContext {
  setTransform: () => void
  clearRect: () => void
  createRadialGradient: () => { addColorStop: () => void }
  beginPath: () => void
  arc: () => void
  fill: () => void
  stroke: () => void
  fillStyle: string
  strokeStyle: string
  lineWidth: number
}

function createCanvas(width = 480, height = 360, audit?: { paints: number }): HTMLCanvasElement {
  const gradient = { addColorStop: () => undefined }
  const context: FakeContext = {
    setTransform: () => undefined,
    clearRect: () => {
      if (audit) audit.paints += 1
    },
    createRadialGradient: () => gradient,
    beginPath: () => undefined,
    arc: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0
  }
  return {
    clientWidth: width,
    clientHeight: height,
    width: 0,
    height: 0,
    parentElement: null,
    getContext: (type: string) => (type === '2d' ? context : null)
  } as unknown as HTMLCanvasElement
}

function installBrowser(
  raf: (callback: FrameRequestCallback) => number,
  cancel: (handle: number) => void = () => undefined,
  audit?: { added: number; removed: number }
): () => void {
  const fakeWindow = {
    requestAnimationFrame: raf,
    cancelAnimationFrame: (handle: number) => cancel(handle),
    devicePixelRatio: 1,
    addEventListener: () => {
      if (audit) audit.added += 1
    },
    removeEventListener: () => {
      if (audit) audit.removed += 1
    }
  }
  const fakeDocument = {
    visibilityState: 'visible',
    addEventListener: () => {
      if (audit) audit.added += 1
    },
    removeEventListener: () => {
      if (audit) audit.removed += 1
    }
  }
  const scope = globalThis as unknown as Record<string, unknown>
  const hadWindow = 'window' in scope
  const hadDocument = 'document' in scope
  const previousWindow = scope.window
  const previousDocument = scope.document
  scope.window = fakeWindow
  scope.document = fakeDocument
  return () => {
    if (hadWindow) scope.window = previousWindow
    else delete scope.window
    if (hadDocument) scope.document = previousDocument
    else delete scope.document
  }
}

/** Scheduler de rAF falso: guarda callbacks pendentes e roda um por vez. */
function installScheduler(audit?: { added: number; removed: number }) {
  let nextId = 1
  const pending = new Map<number, FrameRequestCallback>()
  const restore = installBrowser(
    (callback) => {
      const id = nextId
      nextId += 1
      pending.set(id, callback)
      return id
    },
    (id) => {
      pending.delete(id)
    },
    audit
  )
  const runNext = (timestamp: number): void => {
    const first = pending.entries().next()
    if (first.done) return
    pending.delete(first.value[0])
    first.value[1](timestamp)
  }
  return { pending, runNext, restore }
}

/** Roda o rAF falso de `startMs` a `endMs` com o passo do monitor simulado. */
function pumpFrames(
  scheduler: ReturnType<typeof installScheduler>,
  startMs: number,
  endMs: number,
  stepMs: number
): void {
  for (let time = startMs; time < endMs - 1e-9; time += stepMs) {
    if (scheduler.pending.size === 0) return
    scheduler.runNext(time)
  }
}

describe('cores fixas por estado', () => {
  it('cada estado tem a cor aprovada', () => {
    expect(Object.keys(BALL_COLORS).sort()).toEqual(
      ['error', 'idle', 'listening', 'speaking', 'thinking'].sort()
    )
    for (const state of AVATAR_STATES) {
      expect(ballColorForState(state)).toBe(EXPECTED_COLORS[state])
    }
  })
})

describe('ballVisualFrame', () => {
  const amplitudes: Record<string, number> = {
    idle: 0.025,
    listening: 0.06,
    speaking: 0.14,
    thinking: 0.08,
    error: 0
  }

  it('pulso fica sempre em 0..1 e respeita a amplitude do estado', () => {
    for (const state of AVATAR_STATES) {
      let minScale = Number.POSITIVE_INFINITY
      let maxScale = 0
      for (let step = 0; step <= 800; step += 1) {
        for (const level of [0, 0.5, 1]) {
          const frame = ballVisualFrame(state, {
            timeSeconds: step * 0.01,
            level,
            reducedMotion: false
          })
          expect(frame.pulse).toBeGreaterThanOrEqual(0)
          expect(frame.pulse).toBeLessThanOrEqual(1)
          expect(Number.isFinite(frame.diameterScale)).toBe(true)
          expect(frame.glow).toBeGreaterThanOrEqual(0)
          expect(frame.glow).toBeLessThanOrEqual(1)
          minScale = Math.min(minScale, frame.diameterScale)
          maxScale = Math.max(maxScale, frame.diameterScale)
        }
      }
      expect(maxScale - 1).toBeLessThanOrEqual((amplitudes[state] ?? 0) + 1e-9)
      expect(1 - minScale).toBeLessThanOrEqual((amplitudes[state] ?? 0) + 1e-9)
    }
  })

  it('nível 0 não explode o pulso de listening/speaking', () => {
    for (const state of ['listening', 'speaking'] as const) {
      for (let step = 0; step <= 200; step += 1) {
        const frame = ballVisualFrame(state, {
          timeSeconds: step * 0.05,
          level: 0,
          reducedMotion: false
        })
        expect(Math.abs(frame.diameterScale - 1)).toBeLessThanOrEqual(
          (amplitudes[state] ?? 0) + 1e-9
        )
      }
    }
  })

  it('erro fica parado', () => {
    const first = ballVisualFrame('error', {
      timeSeconds: 0,
      level: 1,
      reducedMotion: false
    })
    const later = ballVisualFrame('error', {
      timeSeconds: 7.3,
      level: 1,
      reducedMotion: false
    })
    expect(first).toEqual(later)
    expect(first.diameterScale).toBe(1)
  })

  it('reduced motion é estático em qualquer estado e tempo', () => {
    for (const state of AVATAR_STATES) {
      const atZero = ballVisualFrame(state, {
        timeSeconds: 0,
        level: 1,
        reducedMotion: true
      })
      const later = ballVisualFrame(state, {
        timeSeconds: 5.7,
        level: 1,
        reducedMotion: true
      })
      expect(atZero).toEqual(later)
      expect(atZero.diameterScale).toBe(1)
      expect(atZero.pulse).toBe(0)
    }
  })
})

describe('ballDiameter', () => {
  it('usa 46% do menor lado e aplica a escala do tema', () => {
    expect(ballDiameter(480, 1)).toBeCloseTo(220.8)
    expect(ballDiameter(480, 1.5)).toBeCloseTo(331.2)
    expect(ballDiameter(100, 1)).toBeCloseTo(46)
  })

  it('limita a escala em 0.8..1.5 e cabe na elipse de clique', () => {
    expect(ballDiameter(480, 0.1)).toBe(ballDiameter(480, 0.8))
    expect(ballDiameter(480, 9)).toBe(ballDiameter(480, 1.5))
    expect(ballDiameter(480, 1.5)).toBeLessThan(480 * 0.86)
    expect(ballDiameter(480, 1.5)).toBeLessThan(480 * 0.9)
  })
})

describe('ciclo de vida da bola', () => {
  it('sem loop as métricas ficam zeradas e o dispose é idempotente', () => {
    const handle = createAvatarBall(createCanvas(), { visible: false })

    expect(handle.isRunning()).toBe(false)
    expect(handle.getMetrics()).toEqual(ZERO_METRICS)
    expect(handle.getState()).toBe('idle')

    handle.setState('listening')
    expect(handle.getState()).toBe('listening')
    handle.setTheme({ accent: '#ffffff' })
    handle.setOutlineStrength(0)
    handle.setLook('holo')
    handle.setLevel(0.5)
    handle.resize()

    handle.dispose()
    handle.dispose()
    expect(handle.getMetrics()).toEqual(ZERO_METRICS)
    expect(handle.isRunning()).toBe(false)
  })

  it('cada frame pintado reporta 1 draw e o pause zera as métricas', () => {
    const queued: FrameRequestCallback[] = []
    const restore = installBrowser((callback) => {
      queued.push(callback)
      return queued.length
    })

    try {
      const handle = createAvatarBall(createCanvas(), { visible: true })
      expect(handle.isRunning()).toBe(true)

      // Par em 30 fps: o segundo quadro em 16 ms é descartado pelo gate e só
      // 34 ms depois do primeiro entra nas métricas.
      queued.shift()?.(100)
      queued.shift()?.(116)
      expect(handle.getMetrics()).toEqual(ZERO_METRICS)

      queued.shift()?.(134)

      const metrics = handle.getMetrics()
      expect(metrics.drawCalls).toBe(1)
      expect(metrics.frameMs).toBeCloseTo(34)
      expect(metrics.fps).toBeCloseTo(29.4)
      expect(metrics.triangles).toBe(0)
      expect(metrics.degradation).toBe(0)

      handle.setVisible(false)
      expect(handle.isRunning()).toBe(false)
      expect(handle.getMetrics()).toEqual(ZERO_METRICS)

      handle.dispose()
      handle.dispose()
    } finally {
      restore()
    }
  })
})

describe('limite de taxa de quadros', () => {
  it('idle desenha ~30 quadros por segundo em monitor de 165 Hz', () => {
    const scheduler = installScheduler()
    const audit = { paints: 0 }
    try {
      const handle = createAvatarBall(createCanvas(480, 360, audit), { visible: true })
      const baseline = audit.paints

      pumpFrames(scheduler, 0, 1000, 1000 / 165)

      expect(audit.paints - baseline).toBe(30)
      expect(handle.getMetrics().fps).toBeGreaterThan(28)
      expect(handle.getMetrics().fps).toBeLessThan(32)
    } finally {
      scheduler.restore()
    }
  })

  it('listening/speaking/thinking desenham ~60 quadros por segundo', () => {
    for (const state of ['listening', 'speaking', 'thinking'] as const) {
      const scheduler = installScheduler()
      const audit = { paints: 0 }
      try {
        createAvatarBall(createCanvas(480, 360, audit), { visible: true, state })
        const baseline = audit.paints
        pumpFrames(scheduler, 0, 1000, 1000 / 165)
        expect(audit.paints - baseline).toBe(60)
      } finally {
        scheduler.restore()
      }
    }
  })

  it('trocar de estado reativa o gate e desenha sem esperar a pausa do idle', () => {
    const scheduler = installScheduler()
    const audit = { paints: 0 }
    try {
      const handle = createAvatarBall(createCanvas(480, 360, audit), { visible: true })
      const baseline = audit.paints

      // 500 ms de idle: ~15 quadros desenhados.
      pumpFrames(scheduler, 0, 500, 1000 / 165)
      const idlePaints = audit.paints - baseline
      expect(idlePaints).toBeGreaterThanOrEqual(14)
      expect(idlePaints).toBeLessThanOrEqual(16)

      handle.setState('speaking')
      // O próximo vsync já pinta (marco do gate zerado na troca).
      const beforeSwitch = audit.paints
      pumpFrames(scheduler, 505, 1000, 1000 / 165)
      expect(audit.paints - beforeSwitch).toBe(30)
      expect(handle.getState()).toBe('speaking')
      expect(handle.isRunning()).toBe(true)
    } finally {
      scheduler.restore()
    }
  })
})

describe('pausa de quadros estáticos', () => {
  it('reduced motion desenha um quadro e não mantém o rAF', () => {
    const scheduler = installScheduler()
    try {
      const handle = createAvatarBall(createCanvas(), { visible: true, reducedMotion: true })
      expect(scheduler.pending.size).toBe(1)

      scheduler.runNext(100)
      expect(handle.isRunning()).toBe(false)
      expect(scheduler.pending.size).toBe(0)

      // Nível novo é um quadro novo, não um loop.
      handle.setLevel(0.7)
      expect(scheduler.pending.size).toBe(1)
      scheduler.runNext(116)
      expect(scheduler.pending.size).toBe(0)
      expect(handle.isRunning()).toBe(false)
    } finally {
      scheduler.restore()
    }
  })

  it('error fica parado e volta a animar ao trocar de estado', () => {
    const scheduler = installScheduler()
    try {
      const handle = createAvatarBall(createCanvas(), { visible: true, state: 'error' })
      expect(scheduler.pending.size).toBe(1)
      scheduler.runNext(100)
      expect(handle.isRunning()).toBe(false)

      handle.setState('idle')
      expect(scheduler.pending.size).toBe(1)
      scheduler.runNext(116)
      expect(handle.isRunning()).toBe(true)
      expect(scheduler.pending.size).toBe(1)

      // O próximo quadro animado agenda outro; não há duplicação.
      scheduler.runNext(132)
      expect(scheduler.pending.size).toBe(1)
    } finally {
      scheduler.restore()
    }
  })

  it('ocultar cancela o rAF e mostrar retoma exatamente um loop', () => {
    const scheduler = installScheduler()
    try {
      const handle = createAvatarBall(createCanvas(), { visible: true })
      expect(scheduler.pending.size).toBe(1)
      scheduler.runNext(100)
      expect(handle.isRunning()).toBe(true)

      handle.setVisible(false)
      expect(handle.isRunning()).toBe(false)
      expect(scheduler.pending.size).toBe(0)
      expect(handle.getMetrics()).toEqual(ZERO_METRICS)

      handle.setVisible(true)
      expect(scheduler.pending.size).toBe(1)
      scheduler.runNext(200)
      expect(handle.isRunning()).toBe(true)
      expect(scheduler.pending.size).toBe(1)
    } finally {
      scheduler.restore()
    }
  })

  it('dispose remove os listeners de visibilidade e resize', () => {
    const audit = { added: 0, removed: 0 }
    const scheduler = installScheduler(audit)
    try {
      const handle = createAvatarBall(createCanvas(), { visible: true })
      expect(audit.added).toBe(2)
      handle.dispose()
      expect(audit.removed).toBe(2)
      expect(scheduler.pending.size).toBe(0)
    } finally {
      scheduler.restore()
    }
  })
})
