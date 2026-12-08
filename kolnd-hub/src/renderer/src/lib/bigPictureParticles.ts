// Modelo puro da coreografia em partículas da entrada do Big Picture (v2).
//
// Nada aqui toca DOM/React: o componente só desenha no canvas os estados que
// este módulo calcula. A semente é determinística, então o mesmo tamanho de
// tela/seed produz exatamente a mesma coreografia (testável e sem surpresa a
// cada abertura). São quatro fases:
//   1. foco (0–140 ms): a captura "respira" (1→1,04) e ganha um leve brilho;
//   2. desintegração (140–820 ms): os blocos saem do lugar em onda do centro
//      para as bordas, com ruído, gravidade leve e rotação;
//   3. vórtice (820–1480 ms): espiral convergindo para células DENTRO da
//      moldura, preservando a posição relativa (mini-espelho da tela), com
//      overshoot de 4% e lock escalonado;
//   4. selo (1480–1700 ms): os blocos travados dão lugar ao fade/flash final.
//
// Nomes legados (`PARTICLE_DISINTEGRATE_MS`/`PARTICLE_CONVERGE_MS`) continuam
// exportados porque o componente atual os usa como limites do backdrop. Eles
// somam `PARTICLE_TOTAL_MS` (820 + 880), então a compatibilidade é preservada.

/** Fase 1: foco/respiro da captura antes de quebrar. */
export const PARTICLE_FOCUS_MS = 140
/** Fase 2: desintegração com stagger do centro para as bordas. */
export const PARTICLE_DISINTEGRATION_MS = 680
/** Fase 3: vórtice/remontagem no mini-espelho dentro da moldura. */
export const PARTICLE_VORTEX_MS = 660
/** Fase 4: selo/flash e fade para a interface. */
export const PARTICLE_SEAL_MS = 220
/** Duração total da animação em partículas (antes do fade para a interface). */
export const PARTICLE_TOTAL_MS =
  PARTICLE_FOCUS_MS + PARTICLE_DISINTEGRATION_MS + PARTICLE_VORTEX_MS + PARTICLE_SEAL_MS

/** Limite do foco (fim da fase 1). */
export const PARTICLE_FOCUS_END_MS = PARTICLE_FOCUS_MS
/** Limite legado: fim da desintegração/começo da convergência (820 ms). */
export const PARTICLE_DISINTEGRATE_MS = PARTICLE_FOCUS_MS + PARTICLE_DISINTEGRATION_MS
/** Limite explícito: fim da desintegração/começo do vórtice. */
export const PARTICLE_DISINTEGRATE_END_MS = PARTICLE_DISINTEGRATE_MS
/** Limite: fim do vórtice/começo do selo. */
export const PARTICLE_VORTEX_END_MS = PARTICLE_DISINTEGRATE_END_MS + PARTICLE_VORTEX_MS
/** Duração legada de convergência (vórtice + selo), usada pelo componente atual. */
export const PARTICLE_CONVERGE_MS = PARTICLE_VORTEX_MS + PARTICLE_SEAL_MS
/** Fim absoluto da animação. */
export const PARTICLE_SEAL_END_MS = PARTICLE_TOTAL_MS

/** Teto de partículas: mais que isso o canvas perde o ganho visual. */
export const PARTICLE_MAX_PARTICLES = 1800

export type ParticlePhase = 'focus' | 'disintegrate' | 'vortex' | 'seal'

const DEFAULT_MAX_PARTICLES = PARTICLE_MAX_PARTICLES
// 37 px por célula rende ~1500 partículas em 1080p e bate no teto em 4K.
const TARGET_CELL_PX = 37
// Margem da moldura em relação à tela: deixa a interface respirar nas bordas.
const FRAME_MARGIN = 0.08
const MIN_DIMENSION = 1
const FALLBACK_WIDTH = 1920
const FALLBACK_HEIGHT = 1080
const SHATTER_GRAVITY = 0.8
const SHATTER_STAGGER_WINDOW = 0.22
const LOCK_START = 0.35
const LOCK_SPAN = 0.5

export interface ParticleGrid {
  /** Largura lógica do canvas em px CSS. */
  width: number
  /** Altura lógica do canvas em px CSS. */
  height: number
  columns: number
  rows: number
  cellWidth: number
  cellHeight: number
  count: number
}

/** Retângulo central que representa a "tela" do Big Picture. */
export interface ParticleFrame {
  x: number
  y: number
  width: number
  height: number
}

export interface Particle {
  index: number
  col: number
  row: number
  /** Retângulo de origem na captura (px CSS). */
  sourceX: number
  sourceY: number
  sourceWidth: number
  sourceHeight: number
  /** Deslocamento da desintegração em relação ao centro do bloco. */
  driftX: number
  driftY: number
  /** Rotação máxima aplicada na desintegração (radianos). */
  spin: number
  /** Célula final DENTRO da moldura (centro do bloco). */
  targetX: number
  targetY: number
  /** Tamanho da célula final no mini-espelho (px CSS). */
  targetWidth: number
  targetHeight: number
  /** Atraso legado da convergência (0–0.32), derivado do stagger. */
  delay: number
  /** Onda normalizada do centro (0) para as bordas (1). */
  stagger: number
  /** Tempo normalizado (0–1) de chegada ao alvo dentro do vórtice. */
  lockAt: number
  /** Velocidade angular do vórtice (rad/s). */
  swirl: number
  /** Profundidade (0,8–1,2): varia o raio/ângulo do vórtice. */
  depth: number
  /** Semente visual (0–1) para cor/brilho determinístico no render. */
  colorSeed: number
  /** Mistura de acento (0–1) usada para o brilho da moldura. */
  accent: number
  /** Moldura compartilhada, usada para prender o overshoot dentro da tela. */
  bounds: ParticleFrame
}

export interface ParticleState {
  x: number
  y: number
  alpha: number
  rotation: number
  /** Escala uniforme de compatibilidade (média de scaleX/scaleY). */
  scale: number
  accentMix: number
  /** Brilho de acento (0–1) aplicado pelo render. */
  glow: number
  /** Rastro/ghosting (0–1) durante a desintegração. */
  trail: number
  scaleX: number
  scaleY: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** Normaliza o tempo global; NaN vira 0 e ±Infinity satura nos extremos. */
function normalizeElapsed(value: number): number {
  if (Number.isNaN(value)) return 0
  if (!Number.isFinite(value)) return value > 0 ? PARTICLE_TOTAL_MS : 0
  return clamp(value, 0, PARTICLE_TOTAL_MS)
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

/** Saída acelerada (quintic): o bloco "escapa" rápido e desacelera no ar. */
function easeOutQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5)
}

/**
 * `easeOutBack` calibrado: pico de ~4% acima de 1 e retorno exato a 1 em t=1.
 * É o overshoot do lock — some antes do selo e não deixa posição torta.
 */
function easeOutBack(t: number): number {
  const c1 = 1.03
  const c3 = c1 + 1
  const u = t - 1
  return 1 + c3 * u * u * u + c1 * u * u
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t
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
 * Deriva uma grade ~16:9 adaptativa ao tamanho da janela, limitada por área
 * (`maxParticles`, teto 1800) e por uma célula de referência de 37 px. Em
 * 1920×1080 resulta em 52×29 (1508 partículas); em 4K bate no teto (56×32,
 * 1792) — não existe grade 16:9 inteira que dê exatamente 1800.
 */
export function resolveParticleGrid(
  width: number,
  height: number,
  maxParticles: number = DEFAULT_MAX_PARTICLES
): ParticleGrid {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  const cap = !Number.isFinite(maxParticles)
    ? DEFAULT_MAX_PARTICLES
    : maxParticles < 1
      ? 1
      : Math.floor(maxParticles)
  const desired = Math.max(
    1,
    Math.min(cap, Math.round((safeWidth * safeHeight) / (TARGET_CELL_PX * TARGET_CELL_PX)))
  )

  const aspect = safeWidth / safeHeight
  let columns = Math.max(1, Math.min(cap, Math.round(Math.sqrt(desired * aspect))))
  let rows = Math.max(1, Math.min(cap, Math.round(columns / aspect)))
  while (columns * rows > cap) {
    if (columns >= rows && columns > 1) columns -= 1
    else if (rows > 1) rows -= 1
    else break
  }

  return {
    width: safeWidth,
    height: safeHeight,
    columns,
    rows,
    cellWidth: safeWidth / columns,
    cellHeight: safeHeight / rows,
    count: columns * rows
  }
}

/**
 * Moldura central onde as partículas se reúnem. A margem de 8% deixa a
 * interface real visível nas bordas e vira o "mini-espelho" da captura.
 */
export function resolveParticleFrame(width: number, height: number): ParticleFrame {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  return {
    x: safeWidth * FRAME_MARGIN,
    y: safeHeight * FRAME_MARGIN,
    width: safeWidth * (1 - FRAME_MARGIN * 2),
    height: safeHeight * (1 - FRAME_MARGIN * 2)
  }
}

/** Posição de fim da desintegração (inclui a gravidade leve). */
function shatterEnd(particle: Particle): { x: number; y: number } {
  const sourceWidth = positive(particle.sourceWidth, MIN_DIMENSION)
  const sourceHeight = positive(particle.sourceHeight, MIN_DIMENSION)
  const sourceCenterX = finiteOr(particle.sourceX, 0) + sourceWidth / 2
  const sourceCenterY = finiteOr(particle.sourceY, 0) + sourceHeight / 2
  return {
    x: sourceCenterX + finiteOr(particle.driftX, 0),
    y: sourceCenterY + finiteOr(particle.driftY, 0) + sourceHeight * SHATTER_GRAVITY
  }
}

function sanitizeGrid(grid: ParticleGrid): ParticleGrid {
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
    count: columns * rows
  }
}

function sanitizeFrame(frame: ParticleFrame): ParticleFrame {
  const fallback = resolveParticleFrame(FALLBACK_WIDTH, FALLBACK_HEIGHT)
  return {
    x: finiteOr(frame?.x, fallback.x),
    y: finiteOr(frame?.y, fallback.y),
    width: positive(frame?.width, fallback.width),
    height: positive(frame?.height, fallback.height)
  }
}

/**
 * Cria a grade de partículas com a semente determinística. Cada bloco guarda
 * seu retângulo de origem (para desenhar o pedaço da captura), um destino em
 * célula interna da moldura (mini-espelho) e os parâmetros do vórtice.
 */
export function createParticles(
  grid: ParticleGrid,
  frame: ParticleFrame,
  seed: number = 1
): Particle[] {
  const safeGrid = sanitizeGrid(grid)
  const safeFrame = sanitizeFrame(frame)
  const random = mulberry32(Number.isFinite(seed) ? seed : 1)
  const { columns, rows, cellWidth, cellHeight } = safeGrid
  const particles: Particle[] = []
  const targetWidth = safeFrame.width / columns
  const targetHeight = safeFrame.height / rows
  const halfWidth = columns / 2
  const halfHeight = rows / 2
  // Raio máximo real (canto mais distante) para o stagger chegar a 1 na borda.
  const maxRadius =
    Math.hypot(
      halfWidth > 0 ? (halfWidth - 0.5) / halfWidth : 0,
      halfHeight > 0 ? (halfHeight - 0.5) / halfHeight : 0
    ) || 1

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const index = row * columns + col
      const sourceX = col * cellWidth
      const sourceY = row * cellHeight

      // Onda radial normalizada: centro 0, cantos 1. Sem jitter para o teste
      // conseguir ordenar lock/stagger e o render ter uma frente de onda limpa.
      const normalizedX = halfWidth > 0 ? (col + 0.5 - halfWidth) / halfWidth : 0
      const normalizedY = halfHeight > 0 ? (row + 0.5 - halfHeight) / halfHeight : 0
      const stagger = clamp(Math.hypot(normalizedX, normalizedY) / maxRadius, 0, 1)

      const angle = random() * Math.PI * 2
      const radius = Math.max(cellWidth, cellHeight)
      const outward = 0.6 + random() * 1.6
      const driftX =
        Math.cos(angle) * radius * (0.9 + random() * 2.4) + normalizedX * radius * outward
      const driftY =
        Math.sin(angle) * radius * (0.6 + random() * 1.8) -
        radius * (0.5 + random() * 1.2) +
        normalizedY * radius * outward

      particles.push({
        index,
        col,
        row,
        sourceX,
        sourceY,
        sourceWidth: cellWidth,
        sourceHeight: cellHeight,
        driftX,
        driftY,
        spin: (random() * 2 - 1) * Math.PI * 1.1,
        targetX: safeFrame.x + (col + 0.5) * targetWidth,
        targetY: safeFrame.y + (row + 0.5) * targetHeight,
        targetWidth,
        targetHeight,
        delay: stagger * 0.32,
        stagger,
        // A borda chega depois do centro, mas todas travaram antes do selo.
        lockAt: LOCK_START + stagger * LOCK_SPAN,
        swirl: (random() * 2 - 1) * 2.4,
        depth: 0.8 + random() * 0.4,
        colorSeed: random(),
        accent: random(),
        bounds: safeFrame
      })
    }
  }

  return particles
}

/** Fase correspondente ao instante global (as bordas pertencem à fase seguinte). */
export function particlePhaseAt(elapsedMs: number): ParticlePhase {
  const elapsed = normalizeElapsed(elapsedMs)
  if (elapsed < PARTICLE_FOCUS_END_MS) return 'focus'
  if (elapsed < PARTICLE_DISINTEGRATE_END_MS) return 'disintegrate'
  if (elapsed < PARTICLE_VORTEX_END_MS) return 'vortex'
  return 'seal'
}

function resolveBounds(
  particle: Particle,
  targetX: number,
  targetY: number,
  targetWidth: number,
  targetHeight: number
): ParticleFrame {
  const bounds = particle.bounds
  const width = positive(bounds?.width, targetWidth)
  const height = positive(bounds?.height, targetHeight)
  return {
    x: finiteOr(bounds?.x, targetX - width / 2),
    y: finiteOr(bounds?.y, targetY - height / 2),
    width,
    height
  }
}

/** Garante que nenhum NaN/Infinity escape para o canvas. */
function finalizeState(state: ParticleState, fallbackX: number, fallbackY: number): ParticleState {
  const scaleX = Math.max(0, finiteOr(state.scaleX, finiteOr(state.scale, 1)))
  const scaleY = Math.max(0, finiteOr(state.scaleY, scaleX))
  return {
    x: finiteOr(state.x, fallbackX),
    y: finiteOr(state.y, fallbackY),
    alpha: clamp(finiteOr(state.alpha, 0), 0, 1),
    rotation: finiteOr(state.rotation, 0),
    scale: Math.max(0, finiteOr(state.scale, (scaleX + scaleY) / 2)),
    accentMix: clamp(finiteOr(state.accentMix, 0), 0, 1),
    glow: clamp(finiteOr(state.glow, 0), 0, 1),
    trail: clamp(finiteOr(state.trail, 0), 0, 1),
    scaleX,
    scaleY
  }
}

/**
 * Estado visual de uma partícula no instante global `elapsedMs`. As quatro
 * fases são contínuas nas viradas; o alpha começa em 0 no foco e chega a 0
 * exatamente em `PARTICLE_TOTAL_MS` (nada é desenhado depois do fim).
 */
export function particleStateAt(particle: Particle, elapsedMs: number): ParticleState {
  const elapsed = normalizeElapsed(elapsedMs)
  const sourceWidth = positive(particle?.sourceWidth, MIN_DIMENSION)
  const sourceHeight = positive(particle?.sourceHeight, MIN_DIMENSION)
  const sourceX = finiteOr(particle?.sourceX, 0)
  const sourceY = finiteOr(particle?.sourceY, 0)
  const sourceCenterX = sourceX + sourceWidth / 2
  const sourceCenterY = sourceY + sourceHeight / 2
  const targetX = finiteOr(particle?.targetX, sourceCenterX)
  const targetY = finiteOr(particle?.targetY, sourceCenterY)
  const targetWidth = positive(particle?.targetWidth, sourceWidth)
  const targetHeight = positive(particle?.targetHeight, sourceHeight)
  const targetScaleX = targetWidth / sourceWidth
  const targetScaleY = targetHeight / sourceHeight
  const stagger = clamp(finiteOr(particle?.stagger, 0), 0, 1)
  const lockAt = clamp(finiteOr(particle?.lockAt, LOCK_START + LOCK_SPAN), 0.05, 0.95)
  const swirl = finiteOr(particle?.swirl, 0)
  const depth = clamp(finiteOr(particle?.depth, 1), 0.8, 1.2)
  const spin = finiteOr(particle?.spin, 0)
  const bounds = resolveBounds(particle, targetX, targetY, targetWidth, targetHeight)

  let x = sourceCenterX
  let y = sourceCenterY
  let alpha: number
  let rotation = 0
  let scaleX: number
  let scaleY: number
  let accentMix = 0
  let glow: number
  let trail = 0

  if (elapsed < PARTICLE_FOCUS_END_MS) {
    // Foco: respiro global 1→1,04 enquanto o backdrop escurece.
    const t = clamp(elapsed / PARTICLE_FOCUS_MS, 0, 1)
    const eased = easeOutCubic(t)
    const scale = lerp(1, 1.04, eased)
    alpha = smoothstep(0, 1, t)
    scaleX = scale
    scaleY = scale
    glow = 0.12 * eased
  } else if (elapsed < PARTICLE_DISINTEGRATE_END_MS) {
    // Desintegração: onda do centro para a borda (stagger só atrasa o start;
    // todos chegam ao fim da fase juntos) com gravidade leve e rotação.
    const phaseT = clamp((elapsed - PARTICLE_FOCUS_END_MS) / PARTICLE_DISINTEGRATION_MS, 0, 1)
    const startAt = stagger * SHATTER_STAGGER_WINDOW
    const local = clamp((phaseT - startAt) / (1 - startAt), 0, 1)
    const eased = easeOutQuint(local)
    const end = shatterEnd(particle)
    // A gravidade entra quadrática; no fim da fase ela já está embutida em
    // `end.y`, então o vórtice começa exatamente nessa posição.
    const endBaseY = end.y - sourceHeight * SHATTER_GRAVITY
    x = lerp(sourceCenterX, end.x, eased)
    y = lerp(sourceCenterY, endBaseY, eased) + sourceHeight * SHATTER_GRAVITY * eased * eased
    alpha = lerp(1, 0.9, eased)
    rotation = spin * eased
    const scale = lerp(1.04, 0.92, eased)
    scaleX = scale
    scaleY = scale
    accentMix = 0.35 * smoothstep(0.25, 0.85, phaseT)
    glow = lerp(0.12, 0.5, eased)
    trail = 0.4 * eased
  } else if (elapsed < PARTICLE_VORTEX_END_MS) {
    // Vórtice: cada partícula espirala até sua célula e trava em `lockAt`.
    const phaseT = clamp((elapsed - PARTICLE_DISINTEGRATE_END_MS) / PARTICLE_VORTEX_MS, 0, 1)
    const local = clamp(phaseT / lockAt, 0, 1)
    const eased = easeInOutCubic(local)
    const easedBack = easeOutBack(local)
    const start = shatterEnd(particle)
    const baseX = lerp(start.x, targetX, Math.min(1, easedBack))
    const baseY = lerp(start.y, targetY, Math.min(1, easedBack))
    // Arco lateral que nasce e morre em zero: no start não quebra a
    // continuidade e no lock entrega exatamente a célula alvo.
    const arc = Math.sin(Math.PI * local)
    const radius = Math.max(sourceWidth, sourceHeight) * 1.4 * depth * arc
    const angle = swirl * ((elapsed - PARTICLE_DISINTEGRATE_END_MS) / 1000) + depth * Math.PI
    const overshoot = Math.max(0, easedBack - 1)
    x = baseX + Math.cos(angle) * radius + (targetX - start.x) * overshoot
    y = baseY + Math.sin(angle) * radius + (targetY - start.y) * overshoot
    // O overshoot só pode esticar a moldura quando a base já entrou nela; o
    // clamp desconta meia célula para o bloco inteiro continuar dentro dela.
    const insetX = Math.min(targetWidth / 2, bounds.width / 2)
    const insetY = Math.min(targetHeight / 2, bounds.height / 2)
    if (baseX >= bounds.x && baseX <= bounds.x + bounds.width) {
      x = clamp(x, bounds.x + insetX, bounds.x + bounds.width - insetX)
    }
    if (baseY >= bounds.y && baseY <= bounds.y + bounds.height) {
      y = clamp(y, bounds.y + insetY, bounds.y + bounds.height - insetY)
    }
    alpha = lerp(0.9, 1, eased)
    rotation = spin * (1 - eased)
    scaleX = lerp(0.92, targetScaleX, easedBack)
    scaleY = lerp(0.92, targetScaleY, easedBack)
    accentMix = lerp(0.35, 1, eased)
    glow = lerp(0.5, 1, eased)
    trail = lerp(0.4, 0.15, eased)
  } else {
    // Selo: tudo travado na célula; flash curto e fade para a interface real.
    const t = clamp((elapsed - PARTICLE_VORTEX_END_MS) / PARTICLE_SEAL_MS, 0, 1)
    x = targetX
    y = targetY
    alpha = 1 - smoothstep(0, 1, t)
    const pulse = 1 + 0.02 * Math.sin(Math.PI * t)
    scaleX = targetScaleX * pulse
    scaleY = targetScaleY * pulse
    accentMix = 1
    glow = 1 - smoothstep(0, 0.55, t)
    trail = 0.15 * (1 - t)
  }

  return finalizeState(
    {
      x,
      y,
      alpha,
      rotation,
      scale: (scaleX + scaleY) / 2,
      accentMix,
      glow,
      trail,
      scaleX,
      scaleY
    },
    sourceCenterX,
    sourceCenterY
  )
}

/**
 * Soma do alpha para um grupo de partículas — usada pelo componente para
 * encerrar o desenho cedo quando todas já sumiram.
 */
export function particleAlphaTotal(particles: readonly Particle[], elapsedMs: number): number {
  let total = 0
  for (const particle of particles) total += particleStateAt(particle, elapsedMs).alpha
  return total
}
