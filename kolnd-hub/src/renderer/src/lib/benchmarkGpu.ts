import {
  computeGpuScore,
  isSoftwareRenderer,
  type GpuBenchmarkMetrics,
  type GpuBenchmarkResult
} from '../../../shared/benchmarkGpu'

/**
 * Medição de GPU com WebGL2 (renderer).
 *
 * Por que no renderer: o main é Node puro, sem contexto gráfico. O canvas é
 * criado sob demanda e nunca entra no DOM — só existe para o teste. O módulo não
 * toca em `document` no topo: importar isto no ambiente node (testes/tooling)
 * não pode quebrar.
 *
 * Escopo da medição: throughput sintético de preenchimento, texturas,
 * triângulos e draw calls. NÃO é FPS de jogo; a nota é indicativa e separada da
 * nota de CPU.
 *
 * Honestidade: renderizador de software, ausência de WebGL2, janela oculta e
 * perda de contexto devolvem `supported: false` com motivo — nunca um número
 * inventado.
 */

const CANVAS_SIZE = 1024
const WARMUP_BATCHES = 1
const SAMPLE_COUNT = 3
const FILL_FRAMES = 8
const TEXTURE_FRAMES = 8
const TRIANGLE_FRAMES = 4
const DRAW_FRAMES = 4
const TRIANGLES_PER_FRAME = 120_000
const DRAW_CALLS_PER_FRAME = 4_000
const TEXTURE_SAMPLES_PER_PIXEL = 4
/** Alvo de duração; amostras são interrompidas ao estourar (sempre ≥ 1). */
const TARGET_DURATION_MS = 8_000
const MAX_TEXT = 120

const FULLSCREEN_VERTEX = `#version 300 es
out vec2 vUv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}`

const FILL_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
void main() {
  float acc = 0.0;
  for (int i = 0; i < 32; i++) {
    float fi = float(i) + 1.0;
    acc += sin(vUv.x * fi * 12.9898 + vUv.y * 78.233) * cos(vUv.y * fi * 4.1414 - vUv.x * 3.7);
  }
  outColor = vec4(acc * 0.01, acc * 0.005, 0.0, 1.0);
}`

const TEXTURE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uTexture;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 offset = vec2(0.5 / 1024.0);
  vec4 a = texture(uTexture, vUv);
  vec4 b = texture(uTexture, vUv + offset);
  vec4 c = texture(uTexture, vUv + vec2(-offset.x, offset.y));
  vec4 d = texture(uTexture, vUv + vec2(offset.x, -offset.y));
  outColor = a + b + c + d;
}`

const TRIANGLE_VERTEX = `#version 300 es
in vec2 aPos;
void main() {
  float column = float(gl_InstanceID % 256);
  float row = float(gl_InstanceID / 256);
  vec2 base = vec2(column / 128.0 - 1.0, row / 256.0 - 1.0);
  gl_Position = vec4(base + aPos, 0.0, 1.0);
}`

const TRIANGLE_FRAGMENT = `#version 300 es
precision highp float;
out vec4 outColor;
void main() {
  outColor = vec4(0.2, 0.4, 0.6, 1.0);
}`

function now(): number {
  return performance.now()
}

function emptyMetrics(): GpuBenchmarkMetrics {
  return {
    fillPixelsPerMs: 0,
    texelsPerMs: 0,
    trianglesPerMs: 0,
    drawCallsPerMs: 0
  }
}

/** Taxa = trabalho / tempo; tempo não positivo nunca divide por zero. */
function rate(work: number, elapsedMs: number): number {
  if (!Number.isFinite(work) || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
  return work / elapsedMs
}

/** Mediana das amostras válidas (> 0); sem amostras válidas → 0. */
function median(values: ReadonlyArray<number>): number {
  const valid = values.filter((value) => Number.isFinite(value) && value > 0)
  if (valid.length === 0) return 0
  const sorted = [...valid].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function medianMetrics(samples: ReadonlyArray<GpuBenchmarkMetrics>): GpuBenchmarkMetrics {
  return {
    fillPixelsPerMs: median(samples.map((sample) => sample.fillPixelsPerMs)),
    texelsPerMs: median(samples.map((sample) => sample.texelsPerMs)),
    trianglesPerMs: median(samples.map((sample) => sample.trianglesPerMs)),
    drawCallsPerMs: median(samples.map((sample) => sample.drawCallsPerMs))
  }
}

function readParameter(gl: WebGL2RenderingContext, parse: number): string {
  const value = gl.getParameter(parse)
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : ''
}

function compileProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram | null {
  const vertex = gl.createShader(gl.VERTEX_SHADER)
  const fragment = gl.createShader(gl.FRAGMENT_SHADER)
  if (!vertex || !fragment) {
    if (vertex) gl.deleteShader(vertex)
    if (fragment) gl.deleteShader(fragment)
    return null
  }

  gl.shaderSource(vertex, vertexSource)
  gl.shaderSource(fragment, fragmentSource)
  gl.compileShader(vertex)
  gl.compileShader(fragment)

  const compiled =
    gl.getShaderParameter(vertex, gl.COMPILE_STATUS) &&
    gl.getShaderParameter(fragment, gl.COMPILE_STATUS)
  if (!compiled) {
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    return null
  }

  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    return null
  }
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return program
}

/** Textura determinística 1024×1024 (upload feito uma vez, fora da medição). */
function createPatternTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const texture = gl.createTexture()
  if (!texture) return null
  const pixels = new Uint8Array(CANVAS_SIZE * CANVAS_SIZE * 4)
  for (let index = 0; index < pixels.length; index += 4) {
    const pixel = index / 4
    pixels[index] = (pixel * 13) & 0xff
    pixels[index + 1] = (pixel * 7) & 0xff
    pixels[index + 2] = (pixel * 29) & 0xff
    pixels[index + 3] = 255
  }
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    CANVAS_SIZE,
    CANVAS_SIZE,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels
  )
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return texture
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Executa a medição completa. Devolve sempre um resultado — falhas viram
 * `supported: false` com motivo; nenhum recurso WebGL fica alocado.
 */
export async function runGpuBenchmark(): Promise<GpuBenchmarkResult> {
  const startedAt = now()
  const duration = (): number => Math.max(0, Math.round(now() - startedAt))
  const unsupported = (
    reason: string,
    extra: Partial<GpuBenchmarkResult> = {}
  ): GpuBenchmarkResult => ({
    supported: false,
    reason,
    renderer: extra.renderer ?? '',
    vendor: extra.vendor ?? '',
    metrics: emptyMetrics(),
    score: 0,
    samples: extra.samples ?? 0,
    durationMs: duration()
  })

  if (typeof document === 'undefined') {
    return unsupported('WebGL2 não está disponível neste ambiente.')
  }
  if (document.hidden) {
    return unsupported('Mantenha a janela do Hub visível para medir a GPU.')
  }

  const canvas = document.createElement('canvas')
  canvas.width = CANVAS_SIZE
  canvas.height = CANVAS_SIZE
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    depth: false,
    stencil: false,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false
  })
  if (!gl) return unsupported('WebGL2 não está disponível nesta máquina.')

  const programs: WebGLProgram[] = []
  const buffers: WebGLBuffer[] = []
  const vaos: WebGLVertexArrayObject[] = []
  const textures: WebGLTexture[] = []
  let contextLost = false
  const onContextLost = (event: Event): void => {
    event.preventDefault()
    contextLost = true
  }
  canvas.addEventListener('webglcontextlost', onContextLost)

  const cleanup = (): void => {
    canvas.removeEventListener('webglcontextlost', onContextLost)
    for (const program of programs) gl.deleteProgram(program)
    for (const buffer of buffers) gl.deleteBuffer(buffer)
    for (const vao of vaos) gl.deleteVertexArray(vao)
    for (const texture of textures) gl.deleteTexture(texture)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
  const renderer = debugInfo
    ? readParameter(gl, debugInfo.UNMASKED_RENDERER_WEBGL)
    : readParameter(gl, gl.RENDERER)
  const vendor = debugInfo
    ? readParameter(gl, debugInfo.UNMASKED_VENDOR_WEBGL)
    : readParameter(gl, gl.VENDOR)

  if (isSoftwareRenderer(renderer, vendor)) {
    cleanup()
    return unsupported('Renderizador de software detectado (sem aceleração por hardware).', {
      renderer,
      vendor
    })
  }

  let failure: string | null = null
  const samples: GpuBenchmarkMetrics[] = []

  try {
    const fillProgram = compileProgram(gl, FULLSCREEN_VERTEX, FILL_FRAGMENT)
    const textureProgram = compileProgram(gl, FULLSCREEN_VERTEX, TEXTURE_FRAGMENT)
    const triangleProgram = compileProgram(gl, TRIANGLE_VERTEX, TRIANGLE_FRAGMENT)
    if (!fillProgram || !textureProgram || !triangleProgram) {
      if (fillProgram) gl.deleteProgram(fillProgram)
      if (textureProgram) gl.deleteProgram(textureProgram)
      if (triangleProgram) gl.deleteProgram(triangleProgram)
      cleanup()
      return unsupported('Não foi possível preparar o teste de GPU (WebGL2).', { renderer, vendor })
    }
    programs.push(fillProgram, textureProgram, triangleProgram)

    const emptyVao = gl.createVertexArray()
    const triangleVao = gl.createVertexArray()
    const triangleBuffer = gl.createBuffer()
    const texture = createPatternTexture(gl)
    if (!emptyVao || !triangleVao || !triangleBuffer || !texture) {
      if (emptyVao) gl.deleteVertexArray(emptyVao)
      if (triangleVao) gl.deleteVertexArray(triangleVao)
      if (triangleBuffer) gl.deleteBuffer(triangleBuffer)
      if (texture) gl.deleteTexture(texture)
      cleanup()
      return unsupported('Não foi possível preparar o teste de GPU (WebGL2).', { renderer, vendor })
    }
    vaos.push(emptyVao, triangleVao)
    buffers.push(triangleBuffer)
    textures.push(texture)

    gl.bindVertexArray(triangleVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, triangleBuffer)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0.02, 0.02, -0.02, -0.02, -0.02]),
      gl.STATIC_DRAW
    )
    const positionLocation = gl.getAttribLocation(triangleProgram, 'aPos')
    if (positionLocation < 0) {
      gl.bindVertexArray(null)
      cleanup()
      return unsupported('Não foi possível preparar o teste de GPU (WebGL2).', { renderer, vendor })
    }
    gl.enableVertexAttribArray(positionLocation)
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    const textureUniform = gl.getUniformLocation(textureProgram, 'uTexture')
    gl.useProgram(textureProgram)
    gl.uniform1i(textureUniform, 0)

    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.viewport(0, 0, CANVAS_SIZE, CANVAS_SIZE)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)

    const measureFill = (frames: number): number => {
      gl.bindVertexArray(emptyVao)
      gl.useProgram(fillProgram)
      gl.viewport(0, 0, CANVAS_SIZE, CANVAS_SIZE)
      const start = now()
      for (let frame = 0; frame < frames; frame++) gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.finish()
      return rate(CANVAS_SIZE * CANVAS_SIZE * frames, now() - start)
    }

    const measureTextures = (frames: number): number => {
      gl.bindVertexArray(emptyVao)
      gl.useProgram(textureProgram)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.viewport(0, 0, CANVAS_SIZE, CANVAS_SIZE)
      const start = now()
      for (let frame = 0; frame < frames; frame++) gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.finish()
      const texels = CANVAS_SIZE * CANVAS_SIZE * TEXTURE_SAMPLES_PER_PIXEL * frames
      return rate(texels, now() - start)
    }

    const measureTriangles = (frames: number): number => {
      gl.bindVertexArray(triangleVao)
      gl.useProgram(triangleProgram)
      gl.viewport(0, 0, CANVAS_SIZE, CANVAS_SIZE)
      const start = now()
      for (let frame = 0; frame < frames; frame++) {
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, TRIANGLES_PER_FRAME)
      }
      gl.finish()
      return rate(TRIANGLES_PER_FRAME * frames, now() - start)
    }

    const measureDrawCalls = (frames: number): number => {
      gl.bindVertexArray(triangleVao)
      gl.useProgram(triangleProgram)
      gl.viewport(0, 0, CANVAS_SIZE, CANVAS_SIZE)
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(0, 0, 1, 1)
      const start = now()
      for (let frame = 0; frame < frames; frame++) {
        for (let draw = 0; draw < DRAW_CALLS_PER_FRAME; draw++) {
          gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
      }
      gl.finish()
      gl.disable(gl.SCISSOR_TEST)
      return rate(DRAW_CALLS_PER_FRAME * frames, now() - start)
    }

    const measureBatch = (): GpuBenchmarkMetrics => ({
      fillPixelsPerMs: measureFill(FILL_FRAMES),
      texelsPerMs: measureTextures(TEXTURE_FRAMES),
      trianglesPerMs: measureTriangles(TRIANGLE_FRAMES),
      drawCallsPerMs: measureDrawCalls(DRAW_FRAMES)
    })

    // Aquecimento descartado: o primeiro batch paga compilação/cache do driver.
    for (let warmup = 0; warmup < WARMUP_BATCHES; warmup++) measureBatch()

    for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
      if (contextLost || gl.isContextLost()) {
        failure = 'A GPU perdeu o contexto durante o teste. Tente novamente.'
        break
      }
      if (document.hidden) {
        failure = 'Mantenha a janela do Hub visível para medir a GPU.'
        break
      }
      samples.push(measureBatch())
      if (now() - startedAt >= TARGET_DURATION_MS) break
      await yieldToBrowser()
    }

    if (samples.length === 0 && !failure) {
      failure = 'Não foi possível medir a GPU. Tente novamente.'
    }
    if (contextLost) failure = 'A GPU perdeu o contexto durante o teste. Tente novamente.'
  } catch {
    failure = 'Não foi possível concluir a medição da GPU. Tente novamente.'
  } finally {
    cleanup()
  }

  if (failure) return unsupported(failure, { renderer, vendor, samples: samples.length })

  const metrics = medianMetrics(samples)
  return {
    supported: true,
    renderer,
    vendor,
    metrics,
    score: computeGpuScore(metrics),
    samples: samples.length,
    durationMs: duration()
  }
}
