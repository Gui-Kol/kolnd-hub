// Tipos e cálculos puros do benchmark de GPU (aba Benchmark em Meu PC).
//
// FRONTEIRA: nada de DOM aqui. A medição WebGL2 roda no renderer
// (`renderer/src/lib/benchmarkGpu.ts`); este módulo é compartilhado pelo
// renderer, preload e main para validar o payload e calcular a nota.
//
// A nota de GPU é SEPARADA da nota de CPU (`single`/`multi`/`ratio`): são
// escalas e cargas diferentes. A nota é indicativa — mede throughput sintético
// de preenchimento/texturas/triângulos/draw calls, não FPS de jogo.

/** Métricas medidas no renderer, normalizadas por milissegundo. */
export interface GpuBenchmarkMetrics {
  /** Pixels de fragmento pesado por ms (fullscreen quad com shader de sin/cos). */
  fillPixelsPerMs: number
  /** Texels amostrados por ms (textura 1024×1024, 4 amostras por pixel). */
  texelsPerMs: number
  /** Triângulos processados por ms (uma chamada instanciada). */
  trianglesPerMs: number
  /** Draw calls de um triângulo por ms. */
  drawCallsPerMs: number
}

/** Resultado completo da medição de GPU, pronto para a UI e o histórico. */
export interface GpuBenchmarkResult {
  /** `false` = recusa honesta (sem WebGL2, software, janela oculta, contexto perdido). */
  supported: boolean
  /** Motivo legível quando `supported` é `false`. */
  reason?: string
  /** String do renderizador (UNMASKED_RENDERER_WEBGL com fallback). */
  renderer: string
  /** Fabricante reportado pelo driver (UNMASKED_VENDOR_WEBGL com fallback). */
  vendor: string
  metrics: GpuBenchmarkMetrics
  /** Nota 0–10.000 (separada da nota de CPU). */
  score: number
  /** Quantas amostras válidas entraram na mediana. */
  samples: number
  /** Duração total da medição (ms) — informativa, não entra na nota. */
  durationMs: number
}

/**
 * Subconjunto que o renderer envia ao main. A nota fica de fora de propósito:
 * o main recalcula `score` a partir das métricas (nunca confia em nota pronta).
 */
export interface GpuBenchmarkInput {
  supported: boolean
  reason?: string
  renderer: string
  vendor: string
  metrics: GpuBenchmarkMetrics
  samples: number
  durationMs: number
}

/**
 * Referências de 1.000 pontos por métrica (indicativas; a escala é consistente
 * entre execuções, não é FPS de jogo). Atingir a referência em todas as quatro
 * métricas vale 1.000 pontos; o teto de 10.000 exige 10× a referência (a
 * sub-nota é limitada a 10× para uma medição corrompida não inflar o score).
 */
export const GPU_REFERENCES = {
  fillPixelsPerMs: 250_000,
  texelsPerMs: 1_000_000,
  trianglesPerMs: 1_500_000,
  drawCallsPerMs: 8_000
} as const

/**
 * Pesos da média ponderada (somam 1). Preenchimento pesa mais porque é a carga
 * que melhor separa GPUs de entrada de placas discretas; draw calls pesa menos
 * porque depende muito do driver/overhead da API.
 */
export const GPU_WEIGHTS = {
  fill: 0.35,
  texels: 0.25,
  triangles: 0.25,
  draws: 0.15
} as const

/** Texto máximo aceito no payload (renderer/vendor/motivo). */
const MAX_GPU_TEXT = 120
const MAX_GPU_SAMPLES = 10
const MAX_GPU_DURATION_MS = 120_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Métrica válida: número finito e positivo; ausente/NaN/negativa → 0. */
function readMetric(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_GPU_TEXT) : ''
}

/**
 * Detecta renderizador de software (SwiftShader, llvmpipe, adaptador básico do
 * Windows). Medir nesses casos produziria uma nota sem valor representativo —
 * a UI mostra o motivo em vez de um número enganoso.
 */
export function isSoftwareRenderer(
  renderer: string | null | undefined,
  vendor: string | null | undefined
): boolean {
  const text = `${typeof renderer === 'string' ? renderer : ''} ${
    typeof vendor === 'string' ? vendor : ''
  }`
  return /swiftshader|llvmpipe|software|basic render/i.test(text)
}

/**
 * Nota de GPU: cada métrica vira uma sub-nota `1000 × métrica/referência`
 * (limitada a 10× a referência) e a nota final é a média ponderada arredondada.
 * Métrica inválida/ausente vale 0; sem métricas a nota é 0.
 */
export function computeGpuScore(metrics: Partial<GpuBenchmarkMetrics> | null | undefined): number {
  if (!metrics) return 0
  const subScore = (value: unknown, reference: number): number => {
    const metric = readMetric(value)
    if (metric <= 0) return 0
    return Math.min(10, metric / reference) * 1000
  }
  const total =
    GPU_WEIGHTS.fill * subScore(metrics.fillPixelsPerMs, GPU_REFERENCES.fillPixelsPerMs) +
    GPU_WEIGHTS.texels * subScore(metrics.texelsPerMs, GPU_REFERENCES.texelsPerMs) +
    GPU_WEIGHTS.triangles * subScore(metrics.trianglesPerMs, GPU_REFERENCES.trianglesPerMs) +
    GPU_WEIGHTS.draws * subScore(metrics.drawCallsPerMs, GPU_REFERENCES.drawCallsPerMs)
  return Math.round(total)
}

/**
 * Valida/normaliza o payload vindo do renderer (IPC). Estrutura inválida →
 * `null` (o handler recusa o run com erro claro). Métricas ausentes/NaN/negativas
 * viram 0 — a nota resultante é honesta (0 naquela parcela), não um erro.
 */
export function normalizeGpuInput(input: unknown): GpuBenchmarkInput | null {
  if (!isRecord(input)) return null
  if (typeof input.supported !== 'boolean') return null
  if (typeof input.renderer !== 'string' || typeof input.vendor !== 'string') return null
  if (input.reason !== undefined && input.reason !== null && typeof input.reason !== 'string') {
    return null
  }
  if (!isRecord(input.metrics)) return null

  const sampleCount =
    typeof input.samples === 'number' && Number.isFinite(input.samples)
      ? Math.min(MAX_GPU_SAMPLES, Math.max(0, Math.trunc(input.samples)))
      : 0
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
      ? Math.min(MAX_GPU_DURATION_MS, Math.max(0, input.durationMs))
      : 0

  const normalized: GpuBenchmarkInput = {
    supported: input.supported,
    renderer: readText(input.renderer),
    vendor: readText(input.vendor),
    metrics: {
      fillPixelsPerMs: readMetric(input.metrics.fillPixelsPerMs),
      texelsPerMs: readMetric(input.metrics.texelsPerMs),
      trianglesPerMs: readMetric(input.metrics.trianglesPerMs),
      drawCallsPerMs: readMetric(input.metrics.drawCallsPerMs)
    },
    samples: sampleCount,
    durationMs
  }
  const reason = readText(input.reason)
  if (reason) normalized.reason = reason
  return normalized
}

/**
 * Monta o resultado final a partir do payload validado, recalculando a nota no
 * main. Sem nenhuma métrica positiva o resultado deixa de ser `supported`
 * (nota 0) mesmo que o renderer tenha dito o contrário.
 */
export function buildGpuBenchmarkResult(input: GpuBenchmarkInput): GpuBenchmarkResult {
  const hasMetrics = Object.values(input.metrics).some(
    (value) => Number.isFinite(value) && value > 0
  )
  const supported = input.supported && hasMetrics
  const result: GpuBenchmarkResult = {
    supported,
    renderer: input.renderer,
    vendor: input.vendor,
    metrics: { ...input.metrics },
    score: supported ? computeGpuScore(input.metrics) : 0,
    samples: input.samples,
    durationMs: input.durationMs
  }
  const reason = input.reason ?? (supported ? undefined : 'Sem métricas de GPU.')
  if (reason) result.reason = reason
  return result
}
