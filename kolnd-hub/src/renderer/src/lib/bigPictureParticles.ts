// Modelo puro da desintegração em partículas da entrada do Big Picture.
//
// Nada aqui toca DOM/React: o componente só desenha no canvas os estados que
// este módulo calcula. A semente é determinística, então o mesmo tamanho de
// tela/seed produz exatamente a mesma coreografia (testável e sem surpresa a
// cada abertura). As duas fases são:
//   1. desintegração (~600 ms): cada bloco da captura sai do lugar com ruído,
//      rotação e fade-in;
//   2. convergência (~700 ms): os blocos voam para a moldura/grid que
//      representa a tela do Big Picture e somem no fade final.

/** Fase 1: blocos se deslocam/giram a partir da captura. */
export const PARTICLE_DISINTEGRATE_MS = 600
/** Fase 2: convergência para a moldura do Big Picture. */
export const PARTICLE_CONVERGE_MS = 700
/** Duração total da animação em partículas (antes do fade para a interface). */
export const PARTICLE_TOTAL_MS = PARTICLE_DISINTEGRATE_MS + PARTICLE_CONVERGE_MS

const DEFAULT_MAX_PARTICLES = 1296
const TARGET_CELL_PX = 40
const MIN_DIMENSION = 1
const FALLBACK_WIDTH = 1920
const FALLBACK_HEIGHT = 1080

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
  /** Deslocamento da fase 1 em relação ao centro do bloco. */
  driftX: number
  driftY: number
  /** Rotação máxima aplicada na desintegração (radianos). */
  spin: number
  /** Posição final no perímetro da moldura (centro do bloco). */
  targetX: number
  targetY: number
  /** Atraso normalizado (0–0.32) para a convergência não ser um bloco só. */
  delay: number
  /** Mistura de acento (0–1) usada para o brilho da moldura. */
  accent: number
}

export interface ParticleState {
  x: number
  y: number
  alpha: number
  rotation: number
  scale: number
  accentMix: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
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
 * (`maxParticles`) e por uma célula de referência de 40 px. Em 1920×1080 isso
 * resulta na grade 48×27 (1296 partículas) do plano.
 */
export function resolveParticleGrid(
  width: number,
  height: number,
  maxParticles: number = DEFAULT_MAX_PARTICLES
): ParticleGrid {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  const cap = Number.isFinite(maxParticles) ? Math.max(1, Math.floor(maxParticles)) : 1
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
 * Moldura central onde as partículas se reúnem. As margens deixam a interface
 * real visível nas bordas durante o fade final.
 */
export function resolveParticleFrame(width: number, height: number): ParticleFrame {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  return {
    x: safeWidth * 0.14,
    y: safeHeight * 0.1,
    width: safeWidth * 0.72,
    height: safeHeight * 0.8
  }
}

/** Ponto no perímetro do retângulo para `t` em [0, 1). */
function pointOnFrame(frame: ParticleFrame, t: number): { x: number; y: number } {
  const width = Math.max(MIN_DIMENSION, frame.width)
  const height = Math.max(MIN_DIMENSION, frame.height)
  const perimeter = 2 * (width + height)
  let distance = (((t % 1) + 1) % 1) * perimeter

  if (distance < width) return { x: frame.x + distance, y: frame.y }
  distance -= width
  if (distance < height) return { x: frame.x + width, y: frame.y + distance }
  distance -= height
  if (distance < width) return { x: frame.x + width - distance, y: frame.y + height }
  distance -= width
  return { x: frame.x, y: frame.y + height - distance }
}

/**
 * Cria a grade de partículas com a semente determinística. Cada bloco guarda
 * seu retângulo de origem (para desenhar o pedaço da captura) e um destino no
 * perímetro da moldura.
 */
export function createParticles(
  grid: ParticleGrid,
  frame: ParticleFrame,
  seed: number = 1
): Particle[] {
  const random = mulberry32(seed)
  const count = Math.max(1, grid.columns * grid.rows)
  const particles: Particle[] = []

  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.columns; col += 1) {
      const index = row * grid.columns + col
      const target = pointOnFrame(frame, (index + 0.5) / count)
      const angle = random() * Math.PI * 2
      const radius = Math.max(grid.cellWidth, grid.cellHeight) * (0.8 + random() * 3.2)

      particles.push({
        index,
        col,
        row,
        sourceX: col * grid.cellWidth,
        sourceY: row * grid.cellHeight,
        sourceWidth: grid.cellWidth,
        sourceHeight: grid.cellHeight,
        driftX: Math.cos(angle) * radius,
        driftY: Math.sin(angle) * radius - grid.cellHeight * (0.5 + random() * 1.5),
        spin: (random() * 2 - 1) * Math.PI * 0.9,
        targetX: target.x,
        targetY: target.y,
        delay: random() * 0.32,
        accent: random()
      })
    }
  }

  return particles
}

/**
 * Estado visual de uma partícula em `elapsedMs`. O alpha sobe no começo,
 * permanece visível na desintegração e cai a zero no fim da convergência.
 */
export function particleStateAt(particle: Particle, elapsedMs: number): ParticleState {
  const elapsed = clamp(Number.isFinite(elapsedMs) ? elapsedMs : 0, 0, PARTICLE_TOTAL_MS)
  const sourceCenterX = particle.sourceX + particle.sourceWidth / 2
  const sourceCenterY = particle.sourceY + particle.sourceHeight / 2
  const endDisintegrateX = sourceCenterX + particle.driftX
  const endDisintegrateY = sourceCenterY + particle.driftY

  if (elapsed <= PARTICLE_DISINTEGRATE_MS) {
    const t = elapsed / PARTICLE_DISINTEGRATE_MS
    const eased = easeInOutCubic(t)
    return {
      x: lerp(sourceCenterX, endDisintegrateX, eased),
      y: lerp(sourceCenterY, endDisintegrateY, eased),
      alpha: smoothstep(0, 140, elapsed),
      rotation: particle.spin * eased,
      scale: 1,
      accentMix: 0
    }
  }

  const t = clamp((elapsed - PARTICLE_DISINTEGRATE_MS) / PARTICLE_CONVERGE_MS, 0, 1)
  // O atraso consome no máximo ~1/3 da fase para nenhuma partícula terminar
  // depois do fade final.
  const local = clamp((t - particle.delay * 0.34) / (1 - particle.delay * 0.34), 0, 1)
  const eased = easeInOutCubic(local)

  return {
    x: lerp(endDisintegrateX, particle.targetX, eased),
    y: lerp(endDisintegrateY, particle.targetY, eased),
    alpha: 1 - smoothstep(0.62, 1, t),
    rotation: particle.spin * (1 - eased),
    scale: 1 - 0.62 * eased,
    accentMix: smoothstep(0.15, 0.7, t)
  }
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
