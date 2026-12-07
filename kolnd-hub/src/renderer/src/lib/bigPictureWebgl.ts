// Renderer WebGL2 instanciado da transição v3 do Big Picture.
//
// A captura da tela antiga (textura A) é quebrada na MESMA grade de tela cheia
// e cada bloco voa até a célula correspondente da composição do Big Picture
// (textura B), sem passar por uma moldura/mini-espelho. Tudo é GPU: quatro
// vértices por instância, um único `drawArraysInstanced` por quadro e nenhum
// `readPixels`.
//
// Nada aqui toca React: o componente cria o contexto, entrega as duas texturas
// e chama `draw(elapsedMs)` no rAF. `draw`/`resize`/`dispose` são tolerantes a
// contexto perdido — a integração só precisa consultar `lost` e cair no fade.
//
// As fases/durações vêm do modelo v2 (140/680/660/220 = 1700 ms) e formam a
// linha do tempo nominal do shader. `durationMs` comprime/estica a animação
// sobre essa linha (a saída usa 1100 ms) sem mexer nas janelas por instância;
// o alvo em moldura da v2 não é usado.

import {
  PARTICLE_DISINTEGRATE_END_MS,
  PARTICLE_FOCUS_END_MS,
  PARTICLE_TOTAL_MS,
  PARTICLE_VORTEX_END_MS
} from './bigPictureParticles'
import { resolveCanvasDpr, type RenderQuality } from './bigPictureRender'

/** Célula alvo do tier `high` (8 px rende 32.400 partículas em 1080p). */
export const V3_CELL_PX = 8
/** Teto de instâncias do tier `high` (4K/8K re-gridam para caber). */
export const V3_MAX_PARTICLES = 48000
/** Célula do tier `low` (14–16 px) para ~10,5k instâncias em 1080p. */
export const V3_LOW_CELL_PX = 14
/** Teto de instâncias do tier `low`. */
export const V3_LOW_MAX_PARTICLES = 14000
/** Semente padrão; trocar só muda a coreografia, nunca a grade. */
export const V3_DEFAULT_SEED = 7

const FALLBACK_WIDTH = 1920
const FALLBACK_HEIGHT = 1080
const MIN_DIMENSION = 1
const TAU = Math.PI * 2
const INSTANCE_FLOATS = 10
const INSTANCE_STRIDE = INSTANCE_FLOATS * 4
const CORNER_VERTICES = 4

export interface V3Grid {
  /** Largura lógica (px CSS). */
  width: number
  /** Altura lógica (px CSS). */
  height: number
  columns: number
  rows: number
  cellWidth: number
  cellHeight: number
  count: number
  /** Célula base usada no cálculo (pode crescer para respeitar o cap). */
  cellPx: number
}

export interface V3GridOptions {
  cellPx?: number
  maxParticles?: number
}

export interface V3Instance {
  /** Centro do bloco na grade, em px CSS. */
  homeX: number
  homeY: number
  /** Lado do bloco (px CSS); cobre a célula mesmo com arredondamento de grade. */
  size: number
  /** Deslocamento da explosão em relação à casa (px CSS). */
  driftX: number
  driftY: number
  /** Rotação máxima da explosão (radianos). */
  spin: number
  /** Atraso normalizado (0–1) dentro da fase de explosão. */
  delay: number
  /** Janela de mistura A→B em ms (mesmo relógio global). */
  mixStart: number
  mixEnd: number
  /** Semente visual (0–1) usada pelo shader para o vórtice. */
  seed: number
}

export type V3Direction = 'enter' | 'exit'

export interface WebglTransitionOptions {
  /** Captura da tela antiga (textura A). */
  imageA: TexImageSource
  /** Canvas-alvo do Big Picture (textura B). */
  canvasB: TexImageSource
  quality?: RenderQuality
  /** `enter` vai de A para B (padrão); `exit` vai de B para A. */
  direction?: V3Direction
  /** Duração da animação em ms; default = `PARTICLE_TOTAL_MS` (1700). */
  durationMs?: number
  /** Instâncias prontas; sem elas, a grade é derivada do canvas/qualidade. */
  instances?: readonly V3Instance[]
  /** DPR explícito (testes); sem ele, usa `window.devicePixelRatio` limitado a 2. */
  dpr?: number
  seed?: number
}

export interface WebglTransition {
  readonly ok: true
  /** Vira `true` em `webglcontextlost`; a integração deve cair no fade. */
  readonly lost: boolean
  draw(elapsedMs: number): void
  resize(): void
  dispose(): void
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** Mantém o bloco inteiro (centro ± size/2) dentro da viewport. */
function centerWithin(center: number, size: number, limit: number): number {
  const half = size / 2
  if (limit <= size) return limit / 2
  return clamp(center, half, limit - half)
}

/** PRNG determinístico (mulberry32): mesma seed → mesma sequência. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Grade de tela cheia com célula de referência e teto de partículas. Quando a
 * célula pedida estoura o cap (4K, por exemplo), a célula cresce preservando o
 * aspecto da viewport em vez de cortar a tela.
 */
export function resolveV3Grid(
  width: number,
  height: number,
  { cellPx = V3_CELL_PX, maxParticles = V3_MAX_PARTICLES }: V3GridOptions = {}
): V3Grid {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  const baseCell = positive(cellPx, V3_CELL_PX)
  const cap = Number.isFinite(maxParticles)
    ? Math.max(1, Math.floor(maxParticles))
    : V3_MAX_PARTICLES

  let cell = baseCell
  let columns = Math.max(1, Math.floor(safeWidth / cell))
  let rows = Math.max(1, Math.floor(safeHeight / cell))

  const countFor = (candidate: number): number =>
    Math.max(1, Math.floor(safeWidth / candidate)) * Math.max(1, Math.floor(safeHeight / candidate))

  if (columns * rows > cap) {
    // Busca binária pela menor célula que cabe no cap; `hi` = maior dimensão
    // garante 1×1, então o limite é sempre respeitado (inclusive em aspecto
    // extremo, onde a estimativa por área erra).
    let low = baseCell
    let high = Math.max(safeWidth, safeHeight)
    for (let attempt = 0; attempt < 48; attempt += 1) {
      const middle = (low + high) / 2
      if (countFor(middle) <= cap) high = middle
      else low = middle
    }
    cell = high
    columns = Math.max(1, Math.floor(safeWidth / cell))
    rows = Math.max(1, Math.floor(safeHeight / cell))
  }

  return {
    width: safeWidth,
    height: safeHeight,
    columns,
    rows,
    cellWidth: safeWidth / columns,
    cellHeight: safeHeight / rows,
    count: columns * rows,
    cellPx: cell
  }
}

/**
 * Instâncias determinísticas da grade. Cada bloco guarda casa, tamanho, vetor
 * de explosão, rotação, atraso, janela de mistura A→B e uma semente visual.
 * As casas ficam sempre dentro da viewport; o `drift` é a única parte que pode
 * sair da tela durante o burst (intencional) e retorna a zero no vórtice.
 */
export function buildV3Instances(grid: V3Grid, seed: number = V3_DEFAULT_SEED): V3Instance[] {
  const safeGrid = sanitizeGrid(grid)
  const random = mulberry32(Number.isFinite(seed) ? seed : V3_DEFAULT_SEED)
  const { width, height, columns, rows, cellWidth, cellHeight } = safeGrid
  const size = Math.max(cellWidth, cellHeight)
  const halfWidth = columns / 2
  const halfHeight = rows / 2
  const maxRadius =
    Math.hypot(
      halfWidth > 0 ? (halfWidth - 0.5) / halfWidth : 0,
      halfHeight > 0 ? (halfHeight - 0.5) / halfHeight : 0
    ) || 1
  const reach = Math.min(width, height) * 0.45
  const instances: V3Instance[] = []

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const normalizedX = halfWidth > 0 ? (col + 0.5 - halfWidth) / halfWidth : 0
      const normalizedY = halfHeight > 0 ? (row + 0.5 - halfHeight) / halfHeight : 0
      const stagger = clamp(Math.hypot(normalizedX, normalizedY) / maxRadius, 0, 1)

      // Explosão radial com ruído e um empurrão extra para fora nas bordas;
      // o vórtice do shader devolve tudo para a casa.
      const angle = random() * TAU
      const magnitude = reach * (0.25 + random() * 0.9)
      const driftX = Math.cos(angle) * magnitude + normalizedX * reach * 0.45
      const driftY = Math.sin(angle) * magnitude + normalizedY * reach * 0.45 - reach * 0.12

      // A→B começa depois do burst e termina junto do vórtice; os blocos da
      // borda chegam um pouco depois, criando a sensação de reconstrução.
      const mixStart = clamp(
        PARTICLE_DISINTEGRATE_END_MS + 180 + stagger * 180 + random() * 70,
        0,
        PARTICLE_TOTAL_MS - 1
      )
      const mixEnd = clamp(
        Math.min(PARTICLE_VORTEX_END_MS, mixStart + 90 + random() * 110),
        mixStart + 1,
        PARTICLE_TOTAL_MS
      )

      instances.push({
        homeX: centerWithin((col + 0.5) * cellWidth, size, width),
        homeY: centerWithin((row + 0.5) * cellHeight, size, height),
        size: positive(size, MIN_DIMENSION),
        driftX: finiteOr(driftX, 0),
        driftY: finiteOr(driftY, 0),
        spin: finiteOr((random() * 2 - 1) * Math.PI, 0),
        delay: clamp(stagger * 0.22 + random() * 0.03, 0, 1),
        mixStart,
        mixEnd,
        seed: random()
      })
    }
  }

  return instances
}

/** Normaliza o relógio: >1 é ms; 0–1 é progresso normalizado (compatível com ambos). */
function resolveElapsed(t: number): number {
  if (Number.isNaN(t)) return 0
  if (!Number.isFinite(t)) return t > 0 ? PARTICLE_TOTAL_MS : 0
  return t <= 1 ? clamp(t, 0, 1) * PARTICLE_TOTAL_MS : clamp(t, 0, PARTICLE_TOTAL_MS)
}

/**
 * Progresso 0–1 do relógio na duração pedida. O shader faz a mesma conta
 * (`u_time / u_duration`) e reexpande para a linha nominal de 1700 ms, onde
 * vivem as janelas de mistura por instância.
 */
export function normalizeV3Progress(
  elapsedMs: number,
  durationMs: number = PARTICLE_TOTAL_MS
): number {
  const duration = positive(durationMs, PARTICLE_TOTAL_MS)
  return clamp(finiteOr(elapsedMs, 0), 0, duration) / duration
}

/**
 * Janela de mistura em ms. Instâncias geradas usam ms; uma instância com os
 * dois valores em 0–1 é tratada como normalizada e convertida.
 */
function resolveMixWindow(instance?: Pick<V3Instance, 'mixStart' | 'mixEnd'>): {
  start: number
  end: number
} {
  const rawStart = finiteOr(instance?.mixStart ?? Number.NaN, PARTICLE_DISINTEGRATE_END_MS)
  const rawEnd = finiteOr(instance?.mixEnd ?? Number.NaN, PARTICLE_VORTEX_END_MS)
  const normalized = rawStart >= 0 && rawStart <= 1 && rawEnd >= 0 && rawEnd <= 1
  const start = clamp(
    normalized ? rawStart * PARTICLE_TOTAL_MS : rawStart,
    0,
    PARTICLE_TOTAL_MS - 1
  )
  const end = clamp(normalized ? rawEnd * PARTICLE_TOTAL_MS : rawEnd, start + 1, PARTICLE_TOTAL_MS)
  return { start, end }
}

/**
 * Mistura A→B (0 = captura, 1 = alvo) para uma instância no instante `t`
 * (ms ou progresso 0–1). É monotônica na janela e satura fora dela.
 */
export function mixAt(t: number, instance: Pick<V3Instance, 'mixStart' | 'mixEnd'>): number {
  const elapsed = resolveElapsed(t)
  const { start, end } = resolveMixWindow(instance)
  return smoothstep(start, end, elapsed)
}

/**
 * Envelope global de alpha (0–1) no instante `t` (ms ou progresso 0–1). Sobe
 * no foco, fica cheio até o fim do vórtice e chega a zero exatamente em
 * 1700 ms, quando a UI real assume. É contínuo e monotônico em cada trecho.
 */
export function alphaAt(t: number): number {
  const elapsed = resolveElapsed(t)
  const fadeIn = smoothstep(0, PARTICLE_FOCUS_END_MS, elapsed)
  const fadeOut = 1 - smoothstep(PARTICLE_VORTEX_END_MS, PARTICLE_TOTAL_MS, elapsed)
  return clamp(fadeIn * fadeOut, 0, 1)
}

function sanitizeGrid(grid: V3Grid): V3Grid {
  const width = positive(grid?.width, FALLBACK_WIDTH)
  const height = positive(grid?.height, FALLBACK_HEIGHT)
  const columns = Math.max(1, Math.floor(positive(grid?.columns, 1)))
  const rows = Math.max(1, Math.floor(positive(grid?.rows, 1)))
  return {
    width,
    height,
    columns,
    rows,
    cellWidth: width / columns,
    cellHeight: height / rows,
    count: columns * rows,
    cellPx: positive(grid?.cellPx, V3_CELL_PX)
  }
}

/** Empacota as instâncias no layout intercalado do VBO (10 floats cada). */
function packInstances(instances: readonly V3Instance[]): Float32Array {
  const data = new Float32Array(instances.length * INSTANCE_FLOATS)
  for (let index = 0; index < instances.length; index += 1) {
    const instance = instances[index]
    const { start: mixStart, end: mixEnd } = resolveMixWindow(instance)
    const offset = index * INSTANCE_FLOATS
    data[offset] = finiteOr(instance?.homeX, 0)
    data[offset + 1] = finiteOr(instance?.homeY, 0)
    data[offset + 2] = positive(instance?.size, MIN_DIMENSION)
    data[offset + 3] = finiteOr(instance?.driftX, 0)
    data[offset + 4] = finiteOr(instance?.driftY, 0)
    data[offset + 5] = finiteOr(instance?.spin, 0)
    data[offset + 6] = clamp(finiteOr(instance?.delay, 0), 0, 1)
    data[offset + 7] = mixStart
    data[offset + 8] = mixEnd
    data[offset + 9] = clamp(finiteOr(instance?.seed, 0), 0, 1)
  }
  return data
}

/**
 * Shaders GLSL ES 3.00. O relógio chega em segundos (`u_time`), mas as janelas
 * das instâncias estão em ms — a conversão é feita uma vez por vértice.
 * `v_uv` é calculado a partir da CASA (mesma célula para A e B), então os dois
 * lados amostram exatamente o mesmo pedaço da tela.
 */
export const V3_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_home;
layout(location = 2) in float a_size;
layout(location = 3) in vec2 a_drift;
layout(location = 4) in float a_spin;
layout(location = 5) in float a_delay;
layout(location = 6) in vec2 a_mix;
layout(location = 7) in float a_seed;

uniform float u_time;
uniform float u_duration;
uniform vec2 u_resolution;
uniform float u_dpr;

out vec2 v_uv;
out vec2 v_local;
out float v_mix;
out float v_alpha;

const float TOTAL_MS = ${PARTICLE_TOTAL_MS.toFixed(1)};
const float FOCUS_END_MS = ${PARTICLE_FOCUS_END_MS.toFixed(1)};
const float BURST_END_MS = ${PARTICLE_DISINTEGRATE_END_MS.toFixed(1)};
const float VORTEX_END_MS = ${PARTICLE_VORTEX_END_MS.toFixed(1)};
const float PI = 3.141592653589793;

float easeOutQuint(float t) {
  return 1.0 - pow(1.0 - t, 5.0);
}

void main() {
  // u_time e u_duration chegam em segundos; a razão é o progresso 0–1 na
  // duração escolhida e as fases abaixo continuam no relógio nominal de 1700 ms.
  float progress = clamp(u_time / max(u_duration, 0.001), 0.0, 1.0);
  float ms = progress * TOTAL_MS;
  float focusT = clamp(ms / FOCUS_END_MS, 0.0, 1.0);
  float burstT = clamp((ms - FOCUS_END_MS) / (BURST_END_MS - FOCUS_END_MS), 0.0, 1.0);
  float local = clamp((burstT - a_delay) / max(1.0 - a_delay, 0.001), 0.0, 1.0);
  float burst = easeOutQuint(local);
  float vortexT = clamp((ms - BURST_END_MS) / (VORTEX_END_MS - BURST_END_MS), 0.0, 1.0);

  // Retorno suave ao fim do vórtice: o drift e a rotação zeram junto da arc.
  float returnT = vortexT * vortexT * (3.0 - 2.0 * vortexT);
  float arc = sin(PI * vortexT);
  vec2 escaped = a_drift * burst * (1.0 - returnT);

  // Vórtice por instância: ângulo/raio variam pela seed, mas nascem e morrem
  // em zero (sin(0)=sin(PI)=0), preservando a continuidade.
  float angle = a_seed * 6.28318530718 + vortexT * 5.0 + (a_home.x + a_home.y) * 0.001;
  float radius = a_size * (2.0 + a_seed * 5.0) * arc;
  vec2 swirl = vec2(cos(angle), sin(angle)) * radius;
  vec2 pos = a_home + escaped + swirl;

  float rotation = a_spin * burst * (1.0 - returnT) + a_spin * 0.35 * arc;
  float scale = 1.0 + 0.14 * sin(PI * burstT) * (1.0 - returnT);
  float s = sin(rotation);
  float c = cos(rotation);
  vec2 corner = a_corner * a_size * 0.5 * scale;
  vec2 rotated = vec2(corner.x * c - corner.y * s, corner.x * s + corner.y * c);

  vec2 cssSize = max(u_resolution / max(u_dpr, 0.0001), vec2(1.0));
  vec2 clip = ((pos + rotated) / cssSize) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

  // UV da célula em casa (não do bloco animado), igual para A e B.
  v_uv = (a_home + a_corner * a_size * 0.5) / cssSize;
  v_local = a_corner;
  v_mix = smoothstep(a_mix.x, a_mix.y, ms);
  v_alpha = clamp(smoothstep(0.0, FOCUS_END_MS, ms) * (1.0 - smoothstep(VORTEX_END_MS, TOTAL_MS, ms)), 0.0, 1.0);
}
`

export const V3_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec2 v_local;
in float v_mix;
in float v_alpha;

uniform sampler2D u_texA;
uniform sampler2D u_texB;

out vec4 outColor;

void main() {
  vec4 a = texture(u_texA, v_uv);
  vec4 b = texture(u_texB, v_uv);
  vec3 color = mix(a.rgb, b.rgb, clamp(v_mix, 0.0, 1.0));

  // Borda suave dentro do quad: evita serrilhado e deixa os vãos respirarem.
  float edge = min(
    min(v_local.x + 1.0, 1.0 - v_local.x),
    min(v_local.y + 1.0, 1.0 - v_local.y)
  );
  float border = smoothstep(0.0, 0.12, edge);
  float alpha = clamp(v_alpha * border, 0.0, 1.0);

  // Contexto premultiplicado: RGB já ponderado pelo alpha.
  outColor = vec4(color * alpha, alpha);
}
`

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  premultipliedAlpha: true,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance'
}

type CanvasLike = HTMLCanvasElement

function readDeviceDpr(): number {
  if (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)) {
    return resolveCanvasDpr(window.devicePixelRatio)
  }
  return 1
}

/** Só `exit` inverte o sentido; qualquer valor fora do tipo cai em `enter`. */
function resolveDirection(direction?: V3Direction): V3Direction {
  return direction === 'exit' ? 'exit' : 'enter'
}

/** Duração em ms com fallback seguro para a linha nominal de 1700 ms. */
function resolveDuration(durationMs?: number): number {
  return positive(durationMs ?? PARTICLE_TOTAL_MS, PARTICLE_TOTAL_MS)
}

/** Tamanho lógico do canvas, com fallback para o próprio buffer/1080p. */
function readCssSize(canvas: CanvasLike, dpr: number): { width: number; height: number } {
  let width = 0
  let height = 0
  try {
    if (typeof canvas.getBoundingClientRect === 'function') {
      const rect = canvas.getBoundingClientRect()
      width = rect.width
      height = rect.height
    }
  } catch {
    // Sem layout (teste/jsdom): usa clientWidth/buffer abaixo.
  }
  if (!(width > 0) && Number.isFinite(canvas.clientWidth)) width = canvas.clientWidth
  if (!(height > 0) && Number.isFinite(canvas.clientHeight)) height = canvas.clientHeight
  if (!(width > 0) && Number.isFinite(canvas.width) && canvas.width > 0) width = canvas.width / dpr
  if (!(height > 0) && Number.isFinite(canvas.height) && canvas.height > 0)
    height = canvas.height / dpr
  return {
    width: width > 0 ? width : FALLBACK_WIDTH,
    height: height > 0 ? height : FALLBACK_HEIGHT
  }
}

function sourceDimensions(source: TexImageSource): { width: number; height: number } {
  const value = source as {
    naturalWidth?: number
    naturalHeight?: number
    videoWidth?: number
    videoHeight?: number
    width?: number
    height?: number
  }
  return {
    width: finiteOr(value.naturalWidth ?? value.videoWidth ?? value.width ?? 0, 0),
    height: finiteOr(value.naturalHeight ?? value.videoHeight ?? value.height ?? 0, 0)
  }
}

/**
 * Testa o suporte a WebGL2. Sem canvas, usa um canvas de sondagem novo (nunca
 * o canvas real, para não congelar os atributos que o renderer pede).
 */
export function isWebgl2Available(canvas?: CanvasLike | null): boolean {
  try {
    if (canvas) return canvas.getContext('webgl2') !== null
    if (typeof document === 'undefined') return false
    const probe = document.createElement('canvas')
    return probe.getContext('webgl2') !== null
  } catch {
    return false
  }
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createTexture(gl: WebGL2RenderingContext, source: TexImageSource): WebGLTexture | null {
  const texture = gl.createTexture()
  if (!texture) return null
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  // Sem FLIP_Y: a primeira linha da fonte DOM é v=0, igual ao UV calculado
  // com y para baixo (casa do bloco).
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  return texture
}

/**
 * Cria o renderer da transição. Retorna `null` quando não há WebGL2, quando o
 * shader/programa não compila, quando a textura excede `MAX_TEXTURE_SIZE` ou
 * quando o upload falha — a integração então usa o fade.
 */
export function createWebglTransition(
  canvas: CanvasLike,
  options: WebglTransitionOptions
): WebglTransition | null {
  if (!canvas || !options || !options.imageA || !options.canvasB) return null
  if (options.quality === 'fallback') return null

  let gl: WebGL2RenderingContext | null
  try {
    gl = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES) as WebGL2RenderingContext | null
  } catch {
    return null
  }
  if (!gl) return null

  const context = gl
  const quality: RenderQuality = options.quality ?? 'high'
  const direction = resolveDirection(options.direction)
  const durationMs = resolveDuration(options.durationMs)
  const explicitDpr = options.dpr !== undefined ? resolveCanvasDpr(options.dpr) : null
  let dpr = explicitDpr ?? readDeviceDpr()

  // 4K cabe nos limites atuais, mas uma fonte maior que MAX_TEXTURE_SIZE
  // falharia silenciosamente: melhor devolver null e deixar o fade cuidar.
  let maxTexture = 0
  try {
    maxTexture = Number(context.getParameter(context.MAX_TEXTURE_SIZE))
  } catch {
    // Contexto de teste sem getParameter: segue sem o limite.
  }
  if (Number.isFinite(maxTexture) && maxTexture > 0) {
    const sourceA = sourceDimensions(options.imageA)
    const sourceB = sourceDimensions(options.canvasB)
    if (sourceA.width > maxTexture || sourceA.height > maxTexture) return null
    if (sourceB.width > maxTexture || sourceB.height > maxTexture) return null
  }

  let renderWidth = 1
  let renderHeight = 1
  let vertexShader: WebGLShader | null = null
  let fragmentShader: WebGLShader | null = null
  let program: WebGLProgram | null = null
  let cornerBuffer: WebGLBuffer | null = null
  let instanceBuffer: WebGLBuffer | null = null
  let vertexArray: WebGLVertexArrayObject | null = null
  let textureA: WebGLTexture | null = null
  let textureB: WebGLTexture | null = null
  let uniformTime: WebGLUniformLocation | null = null
  let uniformDuration: WebGLUniformLocation | null = null
  let uniformResolution: WebGLUniformLocation | null = null
  let uniformDpr: WebGLUniformLocation | null = null
  let uniformTexA: WebGLUniformLocation | null = null
  let uniformTexB: WebGLUniformLocation | null = null
  let released = false
  let lost = false
  let instanceCount = 0

  const customInstances =
    options.instances && options.instances.length > 0 ? options.instances : null
  const seed = options.seed ?? V3_DEFAULT_SEED

  function onContextLost(event: Event): void {
    lost = true
    if (typeof event.preventDefault === 'function') event.preventDefault()
  }

  const release = (): void => {
    if (released) return
    released = true
    try {
      canvas.removeEventListener('webglcontextlost', onContextLost)
    } catch {
      // Canvas sem listeners (teste): nada a remover.
    }
    try {
      if (textureA) context.deleteTexture(textureA)
      if (textureB) context.deleteTexture(textureB)
    } catch {
      // Contexto já perdido: os objetos morreram junto.
    }
    try {
      if (vertexArray) context.deleteVertexArray(vertexArray)
      if (instanceBuffer) context.deleteBuffer(instanceBuffer)
      if (cornerBuffer) context.deleteBuffer(cornerBuffer)
    } catch {
      // Idem.
    }
    try {
      if (program) context.deleteProgram(program)
      if (vertexShader) context.deleteShader(vertexShader)
      if (fragmentShader) context.deleteShader(fragmentShader)
    } catch {
      // Idem.
    }
    textureA = null
    textureB = null
    vertexArray = null
    instanceBuffer = null
    cornerBuffer = null
    program = null
    vertexShader = null
    fragmentShader = null
  }

  const uploadInstances = (instances: readonly V3Instance[]): void => {
    const data = packInstances(instances)
    instanceCount = instances.length
    context.bindBuffer(context.ARRAY_BUFFER, instanceBuffer)
    context.bufferData(context.ARRAY_BUFFER, data, context.DYNAMIC_DRAW)
  }

  const rebuildForSize = (): void => {
    const size = readCssSize(canvas, dpr)
    renderWidth = Math.max(1, Math.round(size.width * dpr))
    renderHeight = Math.max(1, Math.round(size.height * dpr))
    canvas.width = renderWidth
    canvas.height = renderHeight

    if (customInstances) {
      uploadInstances(customInstances)
      return
    }
    const grid = resolveV3Grid(
      size.width,
      size.height,
      quality === 'low'
        ? { cellPx: V3_LOW_CELL_PX, maxParticles: V3_LOW_MAX_PARTICLES }
        : { cellPx: V3_CELL_PX, maxParticles: V3_MAX_PARTICLES }
    )
    uploadInstances(buildV3Instances(grid, seed))
  }

  try {
    vertexShader = compileShader(context, context.VERTEX_SHADER, V3_VERTEX_SHADER)
    fragmentShader = compileShader(context, context.FRAGMENT_SHADER, V3_FRAGMENT_SHADER)
    if (!vertexShader || !fragmentShader) {
      release()
      return null
    }

    program = context.createProgram()
    if (!program) {
      release()
      return null
    }
    context.attachShader(program, vertexShader)
    context.attachShader(program, fragmentShader)
    context.linkProgram(program)
    if (!context.getProgramParameter(program, context.LINK_STATUS)) {
      release()
      return null
    }

    uniformTime = context.getUniformLocation(program, 'u_time')
    uniformDuration = context.getUniformLocation(program, 'u_duration')
    uniformResolution = context.getUniformLocation(program, 'u_resolution')
    uniformDpr = context.getUniformLocation(program, 'u_dpr')
    uniformTexA = context.getUniformLocation(program, 'u_texA')
    uniformTexB = context.getUniformLocation(program, 'u_texB')

    cornerBuffer = context.createBuffer()
    instanceBuffer = context.createBuffer()
    vertexArray = context.createVertexArray()
    if (!cornerBuffer || !instanceBuffer || !vertexArray) {
      release()
      return null
    }

    context.bindVertexArray(vertexArray)

    context.bindBuffer(context.ARRAY_BUFFER, cornerBuffer)
    context.bufferData(
      context.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      context.STATIC_DRAW
    )
    context.enableVertexAttribArray(0)
    context.vertexAttribPointer(0, 2, context.FLOAT, false, 0, 0)

    context.bindBuffer(context.ARRAY_BUFFER, instanceBuffer)
    // home(2) size(1) drift(2) spin(1) delay(1) mix(2) seed(1) = 10 floats.
    context.enableVertexAttribArray(1)
    context.vertexAttribPointer(1, 2, context.FLOAT, false, INSTANCE_STRIDE, 0)
    context.vertexAttribDivisor(1, 1)
    context.enableVertexAttribArray(2)
    context.vertexAttribPointer(2, 1, context.FLOAT, false, INSTANCE_STRIDE, 8)
    context.vertexAttribDivisor(2, 1)
    context.enableVertexAttribArray(3)
    context.vertexAttribPointer(3, 2, context.FLOAT, false, INSTANCE_STRIDE, 12)
    context.vertexAttribDivisor(3, 1)
    context.enableVertexAttribArray(4)
    context.vertexAttribPointer(4, 1, context.FLOAT, false, INSTANCE_STRIDE, 20)
    context.vertexAttribDivisor(4, 1)
    context.enableVertexAttribArray(5)
    context.vertexAttribPointer(5, 1, context.FLOAT, false, INSTANCE_STRIDE, 24)
    context.vertexAttribDivisor(5, 1)
    context.enableVertexAttribArray(6)
    context.vertexAttribPointer(6, 2, context.FLOAT, false, INSTANCE_STRIDE, 28)
    context.vertexAttribDivisor(6, 1)
    context.enableVertexAttribArray(7)
    context.vertexAttribPointer(7, 1, context.FLOAT, false, INSTANCE_STRIDE, 36)
    context.vertexAttribDivisor(7, 1)
    context.bindVertexArray(null)

    textureA = createTexture(context, options.imageA)
    textureB = createTexture(context, options.canvasB)
    if (!textureA || !textureB) {
      release()
      return null
    }

    // A direção só troca qual textura ocupa o início do mix: em `exit` o
    // primeiro quadro é a composição B e o último é a captura A.
    const fromTexture = direction === 'exit' ? textureB : textureA
    const toTexture = direction === 'exit' ? textureA : textureB

    context.useProgram(program)
    context.enable(context.BLEND)
    // Saída premultiplicada (o fragment já multiplica o RGB pelo alpha).
    context.blendFunc(context.ONE, context.ONE_MINUS_SRC_ALPHA)
    context.disable(context.DEPTH_TEST)
    context.disable(context.CULL_FACE)

    rebuildForSize()

    canvas.addEventListener('webglcontextlost', onContextLost)

    const draw = (elapsedMs: number): void => {
      if (released || lost) return
      if (typeof context.isContextLost === 'function' && context.isContextLost()) {
        lost = true
        return
      }
      const elapsed = clamp(finiteOr(elapsedMs, 0), 0, durationMs)
      context.viewport(0, 0, renderWidth, renderHeight)
      context.clearColor(0, 0, 0, 0)
      context.clear(context.COLOR_BUFFER_BIT)
      context.useProgram(program)
      context.activeTexture(context.TEXTURE0)
      context.bindTexture(context.TEXTURE_2D, fromTexture)
      context.uniform1i(uniformTexA, 0)
      context.activeTexture(context.TEXTURE1)
      context.bindTexture(context.TEXTURE_2D, toTexture)
      context.uniform1i(uniformTexB, 1)
      context.uniform1f(uniformTime, elapsed / 1000)
      context.uniform1f(uniformDuration, durationMs / 1000)
      context.uniform2f(uniformResolution, renderWidth, renderHeight)
      context.uniform1f(uniformDpr, dpr)
      context.bindVertexArray(vertexArray)
      context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, CORNER_VERTICES, instanceCount)
      context.bindVertexArray(null)
    }

    const resize = (): void => {
      if (released || lost) return
      dpr = explicitDpr ?? readDeviceDpr()
      rebuildForSize()
    }

    return {
      ok: true,
      get lost(): boolean {
        return lost
      },
      draw,
      resize,
      dispose: release
    }
  } catch {
    release()
    return null
  }
}
