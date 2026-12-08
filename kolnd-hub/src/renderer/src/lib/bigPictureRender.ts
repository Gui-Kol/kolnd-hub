// Helpers puros do pipeline de render da transição do Big Picture.
//
// Nada aqui toca DOM/React: o componente apenas consome estas decisões para
// limitar DPR/partículas, escolher a qualidade (high/low/fallback) e aplicar
// ghosting. Manter a decisão fora do efeito do canvas deixa o comportamento
// testável sem rAF/canvas reais e garante que o guard de FPS decida uma única
// vez por execução.

import { PARTICLE_MAX_PARTICLES, type ParticlePhase } from './bigPictureParticles'

/** Qualidade efetiva do canvas durante uma execução da entrada. */
export type RenderQuality = 'high' | 'low' | 'fallback'

/** Degradação decidida pelo guard de FPS (null = mantém `high`). */
export type RenderDegradation = 'low' | 'fallback'

/** Quantidade de quadros medidos após o warm-up antes de decidir. */
export const FPS_SAMPLE_COUNT = 12
/** Abaixo disso (média) o render entra em `low`. */
export const FPS_LOW_THRESHOLD = 48
/** Abaixo disso (média) o canvas desliga e a entrada conclui sem ele. */
export const FPS_FALLBACK_THRESHOLD = 30
/** Teto de DPR do canvas: acima de 2 o custo dobra sem ganho visível. */
export const MAX_CANVAS_DPR = 2
/** Célula de referência usada para o teto de partículas por área. */
export const PARTICLE_TARGET_CELL_PX = 37
/** Fator de redução do re-grid quando a qualidade cai para `low`. */
export const LOW_PARTICLE_FACTOR = 0.7
/** Alpha do rastro durante a desintegração (dentro da faixa 0,10–0,18). */
const TRAIL_ALPHA = 0.14

const FALLBACK_WIDTH = 1920
const FALLBACK_HEIGHT = 1080
const MIN_DIMENSION = 1

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** DPR do canvas limitado a [1, 2]; valores inválidos caem em 1. */
export function resolveCanvasDpr(devicePixelRatio: number): number {
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) return 1
  return Math.min(Math.max(devicePixelRatio, 1), MAX_CANVAS_DPR)
}

/**
 * Teto de partículas para o tamanho lógico da tela. A área define o alvo
 * (~1 célula de 37 px por partícula) e `PARTICLE_MAX_PARTICLES` fecha o teto;
 * o grid arredonda colunas/linhas depois, então este valor é só o orçamento.
 */
export function resolveParticleLimit(width: number, height: number): number {
  const safeWidth = positive(width, FALLBACK_WIDTH)
  const safeHeight = positive(height, FALLBACK_HEIGHT)
  const target = Math.round(
    (safeWidth * safeHeight) / (PARTICLE_TARGET_CELL_PX * PARTICLE_TARGET_CELL_PX)
  )
  return Math.min(PARTICLE_MAX_PARTICLES, Math.max(MIN_DIMENSION, target))
}

/**
 * Guard de FPS: só decide depois de amostras suficientes (pós warm-up).
 * Ignora amostras inválidas para um único quadro lento não derrubar a média.
 */
export function shouldDegrade(fpsSamples: readonly number[]): RenderDegradation | null {
  const samples = fpsSamples.filter((fps) => Number.isFinite(fps) && fps > 0)
  if (samples.length < FPS_SAMPLE_COUNT) return null

  const average = samples.reduce((sum, fps) => sum + fps, 0) / samples.length
  if (average < FPS_FALLBACK_THRESHOLD) return 'fallback'
  if (average < FPS_LOW_THRESHOLD) return 'low'
  return null
}

export interface RenderQualityInput {
  /** FPS medidos após o warm-up; vazio na primeira decisão. */
  fpsSamples: readonly number[]
  /** Partículas do layout atual; zero/ inválido força o fallback. */
  particleCount: number
  reduced: boolean
  hasCapture: boolean
}

/**
 * Qualidade do canvas para a execução. `reduced`/ausência de captura usam a
 * coreografia antiga (fallback); com dados suficientes, o guard pode rebaixar
 * para `low` ou desligar o canvas em `fallback`. Antes das 12 amostras fica
 * em `high` — o componente mede o warm-up e nunca re-cria o canvas ao decidir.
 */
export function resolveRenderQuality({
  fpsSamples,
  particleCount,
  reduced,
  hasCapture
}: RenderQualityInput): RenderQuality {
  if (reduced || !hasCapture) return 'fallback'
  const count = Number.isFinite(particleCount) ? particleCount : 0
  if (count <= 0) return 'fallback'
  return shouldDegrade(fpsSamples) ?? 'high'
}

/**
 * Alpha do rastro (ghosting) por fase/qualidade. Só a desintegração em `high`
 * deixa rastro; `low`/`fallback` limpam normalmente e a remontagem (vórtice/
 * selo) sempre limpa para não virar "lama".
 */
export function trailAlpha(phase: ParticlePhase, quality: RenderQuality): number {
  if (quality !== 'high' || phase !== 'disintegrate') return 0
  return TRAIL_ALPHA
}
