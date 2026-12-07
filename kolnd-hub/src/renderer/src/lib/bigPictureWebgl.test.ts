import { describe, expect, it, vi } from 'vitest'
import {
  PARTICLE_DISINTEGRATE_END_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import {
  V3_CELL_PX,
  V3_DEFAULT_SEED,
  V3_FRAGMENT_SHADER,
  V3_LOW_CELL_PX,
  V3_LOW_MAX_PARTICLES,
  V3_MAX_PARTICLES,
  V3_VERTEX_SHADER,
  alphaAt,
  buildV3Instances,
  createWebglTransition,
  isWebgl2Available,
  mixAt,
  normalizeV3Progress,
  resolveV3Grid,
  type V3Grid,
  type V3Instance
} from './bigPictureWebgl'

const EPSILON = 0.0001

function assertFinite(value: number): void {
  expect(Number.isFinite(value)).toBe(true)
}

function makeFakeGl(): any {
  return {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ARRAY_BUFFER: 34962,
    STATIC_DRAW: 35044,
    DYNAMIC_DRAW: 35048,
    FLOAT: 5126,
    TRIANGLE_STRIP: 5,
    TEXTURE_2D: 3553,
    TEXTURE0: 33984,
    TEXTURE1: 33985,
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    LINEAR: 9729,
    CLAMP_TO_EDGE: 33071,
    COLOR_BUFFER_BIT: 16384,
    MAX_TEXTURE_SIZE: 3379,
    BLEND: 3042,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 771,
    DEPTH_TEST: 2929,
    CULL_FACE: 2884,
    createShader: vi.fn(() => ({ kind: 'shader' })),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({ kind: 'program' })),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    createBuffer: vi.fn(() => ({ kind: 'buffer' })),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    deleteBuffer: vi.fn(),
    createVertexArray: vi.fn(() => ({ kind: 'vao' })),
    bindVertexArray: vi.fn(),
    deleteVertexArray: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    vertexAttribDivisor: vi.fn(),
    createTexture: vi.fn(() => ({ kind: 'texture' })),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    deleteTexture: vi.fn(),
    getUniformLocation: vi.fn((_program: unknown, name: string) => ({ name })),
    useProgram: vi.fn(),
    activeTexture: vi.fn(),
    uniform1i: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    drawArraysInstanced: vi.fn(),
    getParameter: vi.fn(() => 16384),
    isContextLost: vi.fn(() => false),
    enable: vi.fn(),
    disable: vi.fn(),
    blendFunc: vi.fn()
  }
}

interface FakeCanvasHarness {
  canvas: HTMLCanvasElement
  gl: any
  listeners: Map<string, Array<(event: any) => void>>
  setSize: (width: number, height: number) => void
}

function makeFakeCanvas(gl: any = makeFakeGl()): FakeCanvasHarness {
  let viewport = { width: 1920, height: 1080 }
  const listeners = new Map<string, Array<(event: any) => void>>()
  const canvas: any = {
    width: 0,
    height: 0,
    clientWidth: 0,
    clientHeight: 0,
    getContext: vi.fn(() => gl),
    getBoundingClientRect: vi.fn(() => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: viewport.width,
      bottom: viewport.height,
      width: viewport.width,
      height: viewport.height
    })),
    addEventListener: vi.fn((type: string, listener: (event: any) => void) => {
      const current = listeners.get(type) ?? []
      current.push(listener)
      listeners.set(type, current)
    }),
    removeEventListener: vi.fn((type: string, listener: (event: any) => void) => {
      const current = listeners.get(type) ?? []
      listeners.set(
        type,
        current.filter((candidate) => candidate !== listener)
      )
    })
  }

  return {
    canvas: canvas as HTMLCanvasElement,
    gl,
    listeners,
    setSize: (width: number, height: number) => {
      viewport = { width, height }
    }
  }
}

function createHarness(
  gl: any = makeFakeGl(),
  options: { direction?: 'enter' | 'exit'; durationMs?: number } = {}
): {
  harness: FakeCanvasHarness
  transition: NonNullable<ReturnType<typeof createWebglTransition>>
} {
  const harness = makeFakeCanvas(gl)
  const transition = createWebglTransition(harness.canvas, {
    imageA: { width: 1920, height: 1080 } as unknown as TexImageSource,
    canvasB: { width: 1920, height: 1080 } as unknown as TexImageSource,
    dpr: 1,
    seed: V3_DEFAULT_SEED,
    ...options
  })
  if (!transition) throw new Error('esperava um renderer WebGL válido')
  return { harness, transition }
}

describe('resolveV3Grid', () => {
  it('faz 240×135 = 32.400 blocos de 8 px em 1080p', () => {
    const grid = resolveV3Grid(1920, 1080)
    expect(grid.columns).toBe(240)
    expect(grid.rows).toBe(135)
    expect(grid.count).toBe(32400)
    expect(grid.count).toBeLessThanOrEqual(V3_MAX_PARTICLES)
    expect(grid.cellWidth).toBeCloseTo(V3_CELL_PX, 5)
    expect(grid.cellHeight).toBeCloseTo(V3_CELL_PX, 5)
    expect(grid.cellPx).toBe(V3_CELL_PX)
  })

  it('cresce a célula em 4K para respeitar o cap de 48k sem perder o aspecto', () => {
    const grid = resolveV3Grid(3840, 2160)
    expect(grid.count).toBeLessThanOrEqual(V3_MAX_PARTICLES)
    expect(grid.count).toBeGreaterThan(40000)
    expect(grid.cellPx).toBeGreaterThan(V3_CELL_PX)
    expect(grid.columns / grid.rows).toBeCloseTo(16 / 9, 1)
    expect(grid.cellWidth).toBeCloseTo(grid.cellHeight, 1)
  })

  it('usa célula 14–16 px e no máximo 14k no tier low', () => {
    const grid = resolveV3Grid(1920, 1080, {
      cellPx: V3_LOW_CELL_PX,
      maxParticles: V3_LOW_MAX_PARTICLES
    })
    expect(grid.count).toBeLessThanOrEqual(V3_LOW_MAX_PARTICLES)
    expect(grid.count).toBeGreaterThan(9000)
    expect(grid.cellWidth).toBeGreaterThanOrEqual(14)
    expect(grid.cellWidth).toBeLessThanOrEqual(16)
    expect(grid.cellHeight).toBeGreaterThanOrEqual(14)
    expect(grid.cellHeight).toBeLessThanOrEqual(16)
  })

  it('normaliza dimensões inválidas e nunca devolve menos de 1 bloco', () => {
    const fallback = resolveV3Grid(0, Number.NaN)
    expect(fallback.width).toBe(1920)
    expect(fallback.height).toBe(1080)
    expect(fallback.count).toBe(32400)

    const tiny = resolveV3Grid(-10, -10, { cellPx: 0, maxParticles: 0 })
    expect(tiny.columns).toBe(1)
    expect(tiny.rows).toBe(1)
    expect(tiny.count).toBe(1)
  })
})

describe('buildV3Instances', () => {
  const grid = resolveV3Grid(1920, 1080)

  it('é determinístico para a mesma grade/seed e muda com outra seed', () => {
    const first = buildV3Instances(grid, 7)
    const second = buildV3Instances(grid, 7)
    const other = buildV3Instances(grid, 8)

    expect(second).toEqual(first)
    expect(other.length).toBe(first.length)
    expect(other[0]).not.toEqual(first[0])
  })

  it('gera uma instância por célula, sem NaN e com casa dentro da tela', () => {
    const instances = buildV3Instances(grid, V3_DEFAULT_SEED)
    expect(instances.length).toBe(grid.count)

    // Checagem em massa sem 20k chamadas de expect (que dominariam o teste).
    const invalid = instances.filter((instance) => {
      const finite =
        Number.isFinite(instance.homeX) &&
        Number.isFinite(instance.homeY) &&
        Number.isFinite(instance.size) &&
        Number.isFinite(instance.driftX) &&
        Number.isFinite(instance.driftY) &&
        Number.isFinite(instance.spin) &&
        Number.isFinite(instance.delay) &&
        Number.isFinite(instance.mixStart) &&
        Number.isFinite(instance.mixEnd) &&
        Number.isFinite(instance.seed)
      return (
        !finite ||
        instance.homeX <= 0 ||
        instance.homeX >= grid.width ||
        instance.homeY <= 0 ||
        instance.homeY >= grid.height ||
        instance.homeX - instance.size / 2 < -EPSILON ||
        instance.homeX + instance.size / 2 > grid.width + EPSILON ||
        instance.homeY - instance.size / 2 < -EPSILON ||
        instance.homeY + instance.size / 2 > grid.height + EPSILON ||
        instance.size <= 0 ||
        instance.delay < 0 ||
        instance.delay > 1 ||
        instance.seed < 0 ||
        instance.seed > 1 ||
        instance.mixStart < 0 ||
        instance.mixStart >= instance.mixEnd ||
        instance.mixEnd > PARTICLE_TOTAL_MS
      )
    })
    expect(invalid).toEqual([])
  })

  it('só começa a mistura A→B depois da explosão e fecha até o fim do vórtice', () => {
    const instances: V3Instance[] = buildV3Instances(grid, 3)
    for (const instance of instances) {
      expect(instance.mixStart).toBeGreaterThanOrEqual(PARTICLE_DISINTEGRATE_END_MS)
      expect(instance.mixEnd).toBeLessThanOrEqual(PARTICLE_VORTEX_END_MS)
    }
  })

  it('mantém o bloco inteiro dentro da tela em viewport de dimensões quebradas', () => {
    const odd = resolveV3Grid(1366, 768)
    const outside = buildV3Instances(odd, 5).filter(
      (instance) =>
        instance.homeX - instance.size / 2 < -EPSILON ||
        instance.homeX + instance.size / 2 > odd.width + EPSILON ||
        instance.homeY - instance.size / 2 < -EPSILON ||
        instance.homeY + instance.size / 2 > odd.height + EPSILON
    )
    expect(outside).toEqual([])
  })
})

describe('mixAt', () => {
  const instance = { mixStart: 1000, mixEnd: 1200 }

  it('fica em A antes da janela, cruza o meio e termina em B', () => {
    expect(mixAt(0, instance)).toBe(0)
    expect(mixAt(999, instance)).toBe(0)
    expect(mixAt(1000, instance)).toBe(0)
    expect(mixAt(1100, instance)).toBeCloseTo(0.5, 5)
    expect(mixAt(1200, instance)).toBe(1)
    expect(mixAt(1700, instance)).toBe(1)
  })

  it('é monotônico ao longo de toda a animação', () => {
    let previous = -EPSILON
    for (let t = 0; t <= PARTICLE_TOTAL_MS; t += 20) {
      const value = mixAt(t, instance)
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }
    expect(previous).toBe(1)
  })

  it('tolera janela inválida sem NaN', () => {
    const value = mixAt(850, { mixStart: Number.NaN, mixEnd: Number.NaN })
    assertFinite(value)
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(1)
  })

  it('aceita tempo/janela normalizados (0–1) além de ms', () => {
    const normalized = { mixStart: 0.6, mixEnd: 0.8 }
    expect(mixAt(0.5, normalized)).toBe(0)
    expect(mixAt(0.7, normalized)).toBeCloseTo(0.5, 5)
    expect(mixAt(0.9, normalized)).toBe(1)
    expect(alphaAt(0.5)).toBe(1)
    expect(alphaAt(1)).toBe(0)
  })
})

describe('normalizeV3Progress', () => {
  it('mapeia 1100 ms e 1700 ms no mesmo progresso 0–1', () => {
    expect(normalizeV3Progress(0, 1100)).toBe(0)
    expect(normalizeV3Progress(550, 1100)).toBeCloseTo(0.5, 5)
    expect(normalizeV3Progress(1100, 1100)).toBe(1)
    expect(normalizeV3Progress(850, 1700)).toBeCloseTo(0.5, 5)
    expect(normalizeV3Progress(1700)).toBe(1)
  })

  it('satura tempo fora da duração e cai em 1700 com duração inválida', () => {
    expect(normalizeV3Progress(2000, 1100)).toBe(1)
    expect(normalizeV3Progress(-50, 1100)).toBe(0)
    expect(normalizeV3Progress(Number.NaN, 1100)).toBe(0)
    expect(normalizeV3Progress(850, 0)).toBeCloseTo(850 / PARTICLE_TOTAL_MS, 5)
    expect(normalizeV3Progress(850, Number.NaN)).toBeCloseTo(850 / PARTICLE_TOTAL_MS, 5)
  })
})

describe('alphaAt', () => {
  it('sobe no foco, fica cheio no meio e zera em 1700 ms', () => {
    expect(alphaAt(0)).toBe(0)
    expect(alphaAt(PARTICLE_FOCUS_END_MS / 2)).toBeCloseTo(0.5, 5)
    expect(alphaAt(PARTICLE_FOCUS_END_MS)).toBe(1)
    expect(alphaAt(PARTICLE_DISINTEGRATE_END_MS)).toBe(1)
    expect(alphaAt(PARTICLE_VORTEX_END_MS)).toBe(1)
    expect(alphaAt((PARTICLE_VORTEX_END_MS + PARTICLE_TOTAL_MS) / 2)).toBeCloseTo(0.5, 5)
    expect(alphaAt(PARTICLE_TOTAL_MS)).toBe(0)
    expect(alphaAt(PARTICLE_TOTAL_MS + 500)).toBe(0)
  })

  it('é monotônico na entrada e na saída e satura valores inválidos', () => {
    let previous = -EPSILON
    for (let t = 0; t <= PARTICLE_FOCUS_END_MS; t += 5) {
      const value = alphaAt(t)
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }

    previous = 1 + EPSILON
    for (let t = PARTICLE_VORTEX_END_MS; t <= PARTICLE_TOTAL_MS; t += 5) {
      const value = alphaAt(t)
      expect(value).toBeLessThanOrEqual(previous)
      previous = value
    }

    expect(alphaAt(Number.NaN)).toBe(0)
    expect(alphaAt(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(alphaAt(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('isWebgl2Available', () => {
  it('retorna true quando o canvas entrega webgl2 e false quando não', () => {
    expect(isWebgl2Available({ getContext: () => ({}) } as unknown as HTMLCanvasElement)).toBe(true)
    expect(isWebgl2Available({ getContext: () => null } as unknown as HTMLCanvasElement)).toBe(
      false
    )
  })

  it('não lança quando getContext falha ou não há document', () => {
    const throwing = {
      getContext: () => {
        throw new Error('sem GPU')
      }
    } as unknown as HTMLCanvasElement
    expect(isWebgl2Available(throwing)).toBe(false)
    // Ambiente de teste é Node (sem document): nenhum canvas de sondagem.
    expect(isWebgl2Available()).toBe(false)
  })
})

describe('createWebglTransition', () => {
  it('compila os shaders, sobe A/B e desenha 32.400 instâncias', () => {
    const { harness, transition } = createHarness()
    const { gl, canvas } = harness

    expect(transition.ok).toBe(true)
    expect(transition.lost).toBe(false)
    expect(canvas.width).toBe(1920)
    expect(canvas.height).toBe(1080)
    expect((canvas as any).getContext).toHaveBeenCalledWith(
      'webgl2',
      expect.objectContaining({
        alpha: true,
        antialias: false,
        premultipliedAlpha: true
      })
    )

    expect(gl.createShader).toHaveBeenCalledTimes(2)
    expect(gl.shaderSource).toHaveBeenCalledWith(expect.anything(), V3_VERTEX_SHADER)
    expect(gl.shaderSource).toHaveBeenCalledWith(expect.anything(), V3_FRAGMENT_SHADER)
    expect(gl.getProgramParameter).toHaveBeenCalledWith(expect.anything(), gl.LINK_STATUS)
    expect(gl.texImage2D).toHaveBeenCalledTimes(2)
    expect(gl.texParameteri).toHaveBeenCalledWith(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      gl.CLAMP_TO_EDGE
    )
    expect(gl.texParameteri).toHaveBeenCalledWith(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_T,
      gl.CLAMP_TO_EDGE
    )
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)

    const instanceUpload = gl.bufferData.mock.calls.find(
      (call: unknown[]) => call[2] === gl.DYNAMIC_DRAW
    )
    expect(instanceUpload).toBeTruthy()
    expect(instanceUpload[1]).toBeInstanceOf(Float32Array)
    expect((instanceUpload[1] as Float32Array).length).toBe(32400 * 10)

    transition.draw(0)
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 1920, 1080)
    expect(gl.clear).toHaveBeenLastCalledWith(gl.COLOR_BUFFER_BIT)
    expect(gl.drawArraysInstanced).toHaveBeenLastCalledWith(gl.TRIANGLE_STRIP, 0, 4, 32400)
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name: 'u_time' }), 0)
    expect(gl.uniform1f).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'u_duration' }),
      PARTICLE_TOTAL_MS / 1000
    )
    expect(gl.uniform2f).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'u_resolution' }),
      1920,
      1080
    )
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name: 'u_dpr' }), 1)
    expect(gl.uniform1i).toHaveBeenCalledWith(expect.objectContaining({ name: 'u_texA' }), 0)
    expect(gl.uniform1i).toHaveBeenCalledWith(expect.objectContaining({ name: 'u_texB' }), 1)

    transition.draw(850)
    expect(gl.uniform1f).toHaveBeenCalledWith(expect.objectContaining({ name: 'u_time' }), 0.85)
    expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2)
  })

  it('resize refaz a grade/DPR e o draw usa o novo viewport', () => {
    const { harness, transition } = createHarness()
    const { gl, canvas } = harness

    harness.setSize(1280, 720)
    transition.resize()
    expect(canvas.width).toBe(1280)
    expect(canvas.height).toBe(720)

    transition.draw(400)
    expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 1280, 720)
    expect(gl.drawArraysInstanced).toHaveBeenLastCalledWith(gl.TRIANGLE_STRIP, 0, 4, 14400)
  })

  it('mantém A→B no enter e inverte para B→A no exit', () => {
    const enter = createHarness()
    const enterTextures = enter.harness.gl.createTexture.mock.results.map(
      (result: { value: unknown }) => result.value
    )
    enter.harness.gl.bindTexture.mockClear()
    enter.transition.draw(850)
    expect(enter.harness.gl.bindTexture.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      enterTextures[0],
      enterTextures[1]
    ])
    enter.transition.dispose()

    const exit = createHarness(makeFakeGl(), { direction: 'exit' })
    const exitTextures = exit.harness.gl.createTexture.mock.results.map(
      (result: { value: unknown }) => result.value
    )
    exit.harness.gl.bindTexture.mockClear()
    exit.transition.draw(850)
    expect(exit.harness.gl.bindTexture.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      exitTextures[1],
      exitTextures[0]
    ])
    exit.transition.dispose()
  })

  it('normaliza a duração de 1100 ms no uniform e satura no fim', () => {
    const { harness, transition } = createHarness(makeFakeGl(), { durationMs: 1100 })
    const { gl } = harness
    const lastUniform = (name: string): unknown => {
      const calls = gl.uniform1f.mock.calls.filter(
        (call: unknown[]) => (call[0] as { name?: string }).name === name
      )
      return calls.at(-1)?.[1]
    }

    transition.draw(550)
    expect(lastUniform('u_time')).toBeCloseTo(0.55, 5)
    expect(lastUniform('u_duration')).toBeCloseTo(1.1, 5)

    transition.draw(5000)
    expect(lastUniform('u_time')).toBeCloseTo(1.1, 5)

    transition.draw(Number.NaN)
    expect(lastUniform('u_time')).toBe(0)
    transition.dispose()
  })

  it('usa ~10,5k instâncias no tier low', () => {
    const harness = makeFakeCanvas()
    const transition = createWebglTransition(harness.canvas, {
      imageA: { width: 100, height: 100 } as unknown as TexImageSource,
      canvasB: { width: 100, height: 100 } as unknown as TexImageSource,
      quality: 'low',
      dpr: 1
    })
    expect(transition).not.toBeNull()
    transition?.draw(0)
    const [, , , count] = harness.gl.drawArraysInstanced.mock.calls.at(-1)
    expect(count).toBeLessThanOrEqual(V3_LOW_MAX_PARTICLES)
    expect(count).toBeGreaterThan(9000)
  })

  it('aceita instâncias prontas sem derivar a grade', () => {
    const instances: V3Instance[] = [
      {
        homeX: 10,
        homeY: 10,
        size: 10,
        driftX: 5,
        driftY: -5,
        spin: 0.2,
        delay: 0.1,
        mixStart: 900,
        mixEnd: 1200,
        seed: 0.3
      },
      {
        homeX: 20,
        homeY: 10,
        size: 10,
        driftX: 0,
        driftY: 0,
        spin: 0,
        delay: 0,
        mixStart: 900,
        mixEnd: 1200,
        seed: 0.4
      }
    ]
    const harness = makeFakeCanvas()
    const transition = createWebglTransition(harness.canvas, {
      imageA: { width: 100, height: 100 } as unknown as TexImageSource,
      canvasB: { width: 100, height: 100 } as unknown as TexImageSource,
      instances,
      dpr: 1
    })
    expect(transition).not.toBeNull()
    transition?.draw(0)
    expect(harness.gl.drawArraysInstanced).toHaveBeenLastCalledWith(
      harness.gl.TRIANGLE_STRIP,
      0,
      4,
      2
    )
  })

  it('dispose é idempotente e libera programa, buffers e texturas', () => {
    const { harness, transition } = createHarness()
    const { gl } = harness
    const drawCalls = gl.drawArraysInstanced.mock.calls.length

    transition.dispose()
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
    expect(gl.deleteVertexArray).toHaveBeenCalledTimes(1)
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(2)
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2)

    transition.dispose()
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
    expect(gl.deleteTexture).toHaveBeenCalledTimes(2)

    transition.draw(100)
    expect(gl.drawArraysInstanced.mock.calls.length).toBe(drawCalls)
  })

  it('marca lost no contextlost e para de desenhar', () => {
    const { harness, transition } = createHarness()
    const listeners = harness.listeners.get('webglcontextlost') ?? []
    expect(listeners).toHaveLength(1)

    const preventDefault = vi.fn()
    listeners[0]({ preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    expect(transition.lost).toBe(true)

    const calls = harness.gl.drawArraysInstanced.mock.calls.length
    transition.draw(500)
    transition.resize()
    expect(harness.gl.drawArraysInstanced.mock.calls.length).toBe(calls)
  })

  it('retorna null sem WebGL2, com qualidade fallback ou textura grande demais', () => {
    const noContext = makeFakeCanvas()
    noContext.canvas.getContext = vi.fn(() => null) as never
    expect(
      createWebglTransition(noContext.canvas, {
        imageA: {} as TexImageSource,
        canvasB: {} as TexImageSource
      })
    ).toBeNull()

    const fallback = makeFakeCanvas()
    const fallbackTransition = createWebglTransition(fallback.canvas, {
      imageA: {} as TexImageSource,
      canvasB: {} as TexImageSource,
      quality: 'fallback'
    })
    expect(fallbackTransition).toBeNull()
    expect(fallback.canvas.getContext).not.toHaveBeenCalled()

    const smallLimit = makeFakeGl()
    smallLimit.getParameter = vi.fn(() => 100)
    const huge = makeFakeCanvas(smallLimit)
    const hugeTransition = createWebglTransition(huge.canvas, {
      imageA: { width: 200, height: 100 } as unknown as TexImageSource,
      canvasB: { width: 100, height: 100 } as unknown as TexImageSource
    })
    expect(hugeTransition).toBeNull()
  })

  it('não lança e devolve null quando o shader/programa não compila', () => {
    const shaderFail = makeFakeGl()
    shaderFail.getShaderParameter = vi.fn(() => false)
    const shaderCanvas = makeFakeCanvas(shaderFail)
    expect(
      createWebglTransition(shaderCanvas.canvas, {
        imageA: {} as TexImageSource,
        canvasB: {} as TexImageSource
      })
    ).toBeNull()
    expect(shaderFail.deleteShader).toHaveBeenCalled()

    const linkFail = makeFakeGl()
    linkFail.getProgramParameter = vi.fn(() => false)
    const linkCanvas = makeFakeCanvas(linkFail)
    expect(
      createWebglTransition(linkCanvas.canvas, {
        imageA: {} as TexImageSource,
        canvasB: {} as TexImageSource
      })
    ).toBeNull()
    expect(linkFail.deleteProgram).toHaveBeenCalled()
  })

  it('não lança quando getContext ou getParameter explode', () => {
    const throwing = makeFakeCanvas()
    throwing.canvas.getContext = vi.fn(() => {
      throw new Error('driver')
    }) as never
    expect(
      createWebglTransition(throwing.canvas, {
        imageA: {} as TexImageSource,
        canvasB: {} as TexImageSource
      })
    ).toBeNull()

    const noParameter = makeFakeGl()
    noParameter.getParameter = vi.fn(() => {
      throw new Error('sem parâmetro')
    })
    const harness = makeFakeCanvas(noParameter)
    const transition = createWebglTransition(harness.canvas, {
      imageA: { width: 10, height: 10 } as unknown as TexImageSource,
      canvasB: { width: 10, height: 10 } as unknown as TexImageSource,
      dpr: 1
    })
    expect(transition).not.toBeNull()
    transition?.dispose()
  })

  it('normaliza instâncias com NaN e garante count inteiro', () => {
    const harness = makeFakeCanvas()
    const transition = createWebglTransition(harness.canvas, {
      imageA: {} as TexImageSource,
      canvasB: {} as TexImageSource,
      dpr: 1,
      instances: [
        {
          homeX: Number.NaN,
          homeY: Number.POSITIVE_INFINITY,
          size: -1,
          driftX: Number.NaN,
          driftY: 0,
          spin: 0,
          delay: 2,
          mixStart: 1300,
          mixEnd: 1200,
          seed: 2
        }
      ]
    })
    expect(transition).not.toBeNull()
    const upload = harness.gl.bufferData.mock.calls.find(
      (call: unknown[]) => call[2] === harness.gl.DYNAMIC_DRAW
    )
    const data = upload[1] as Float32Array
    for (const value of Array.from(data)) assertFinite(value)
    expect(data[6]).toBe(1)
    expect(data[9]).toBe(1)
    transition?.dispose()
  })
})

describe('shader sources', () => {
  it('declara os uniforms, atributos e o mix A/B esperados', () => {
    for (const token of [
      'u_time',
      'u_duration',
      'u_resolution',
      'u_dpr',
      'a_corner',
      'a_home',
      'a_size',
      'a_drift',
      'a_spin',
      'a_delay',
      'a_mix',
      'a_seed'
    ]) {
      expect(V3_VERTEX_SHADER).toContain(token)
    }
    for (const token of ['u_texA', 'u_texB', 'v_mix', 'v_alpha', 'texture(']) {
      expect(V3_FRAGMENT_SHADER).toContain(token)
    }
    expect(V3_VERTEX_SHADER).toContain('u_time / max(u_duration')
  })
})

describe('grade 4K', () => {
  it('nunca passa do cap mesmo em 8K', () => {
    const grid: V3Grid = resolveV3Grid(7680, 4320)
    expect(grid.count).toBeLessThanOrEqual(V3_MAX_PARTICLES)
    expect(grid.count).toBeGreaterThan(0)
  })

  it('respeita o cap em aspecto extremo (a busca não depende da área)', () => {
    for (const [width, height] of [
      [100000, 10],
      [10, 100000],
      [1, 100000],
      [100000, 1]
    ]) {
      const grid = resolveV3Grid(width, height)
      expect(grid.count).toBeGreaterThan(0)
      expect(grid.count).toBeLessThanOrEqual(V3_MAX_PARTICLES)
      expect(Number.isFinite(grid.cellPx)).toBe(true)
    }
  })
})
