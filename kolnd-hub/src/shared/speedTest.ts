// Tipos e funções puras do teste de velocidade (Meu PC → Saúde → Rede e DNS).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `redeDns.ts`). Quem faz a medição é o main; o renderer só formata
// o que recebe (e revalida o formato vindo do IPC).
//
// Regras centrais:
// - nada roda em background: a medição só começa por ação explícita do usuário;
// - servidor neutro (Cloudflare Speed), sem cookies/credenciais; a URL e o IP
//   nunca entram em log nem no resultado devolvido à interface;
// - campo sem medição NUNCA vira número inventado: `null` + motivo na UI.

/** Endpoints neutros de throughput (bytes anônimos, sem cookies). */
export const SPEED_TEST_DOWNLOAD_URL = 'https://speed.cloudflare.com/__down'
export const SPEED_TEST_UPLOAD_URL = 'https://speed.cloudflare.com/__up'

/**
 * Cada requisição pede um bloco de bytes; o teste repete blocos até fechar a
 * janela de tempo. O Cloudflare limita o corpo a ~95 MB por requisição, então
 * blocos menores com a mesma conexão (keep-alive) mantêm o link cheio sem
 * abrir um handshake novo a cada bloco.
 */
export const SPEED_TEST_DOWNLOAD_CHUNK_BYTES = 25 * 1024 * 1024
export const SPEED_TEST_UPLOAD_CHUNK_BYTES = 10 * 1024 * 1024

/**
 * Janela de medição por fase: a fase roda por tempo (não por bytes). Antes,
 * numa conexão rápida, 25 MB terminavam em ~0,3 s e a leitura variava demais;
 * ~5 s de download e ~4 s de upload dão uma amostra estável.
 */
export const SPEED_TEST_DOWNLOAD_MAX_MS = 5_000
export const SPEED_TEST_UPLOAD_MAX_MS = 4_000

/** Teto de segurança de bytes por fase (links muito rápidos). */
export const SPEED_TEST_DOWNLOAD_MAX_BYTES = 750 * 1024 * 1024
export const SPEED_TEST_UPLOAD_MAX_BYTES = 400 * 1024 * 1024

/** Descarta o primeiro ~20% do tempo (aquecimento/TCP ramp) antes de medir. */
export const SPEED_TEST_WARMUP_FRACTION = 0.2

/** Teto total defensivo do teste (download + upload + folga). */
export const SPEED_TEST_TOTAL_TIMEOUT_MS = 20_000

/** Progresso emitido no máximo a cada ~200 ms. */
export const SPEED_TEST_PROGRESS_THROTTLE_MS = 200

/** Teto defensivo de bytes aceito ao montar a URL de um bloco de teste. */
export const SPEED_TEST_MAX_BYTES = 64 * 1024 * 1024

export const SPEED_TEST_PHASES = ['download', 'upload'] as const
export type SpeedTestPhase = (typeof SPEED_TEST_PHASES)[number]

/** Evento `speedtest:progress` enviado pelo main para a janela. */
export interface SpeedTestProgress {
  phase: SpeedTestPhase
  /** Bytes transferidos desde o início da fase (inclui o aquecimento). */
  bytes: number
  /** Janela alvo da fase em ms (a barra avança por tempo, não por bytes). */
  totalMs: number
  /** 0–100 do progresso da fase. */
  percent: number
  /** Mbps da janela medida; null quando ainda não há amostra válida. */
  mbps: number | null
  elapsedMs: number
}

/** Resultado final de `speedtest:start` (o progresso sai por evento). */
export interface SpeedTestResult {
  ok: boolean
  /** true quando o usuário cancelou (nada é reportado como medido). */
  cancelled?: boolean
  /** ISO do término; null quando nem chegou a executar. */
  at: string | null
  downloadMbps: number | null
  uploadMbps: number | null
  /** Bytes da janela medida (aquecimento já descontado). */
  downloadBytes: number
  uploadBytes: number
  /** Duração da janela medida; null quando a fase não produziu amostra. */
  downloadMs: number | null
  uploadMs: number | null
  /** TTFB do download em ms; null quando indisponível. */
  latencyMs: number | null
  /** Variação entre as fases quando dá para calcular; null caso contrário. */
  jitterMs: number | null
  error?: string
}

/** Resposta de `speedtest:cancel`. */
export interface SpeedTestCancelResult {
  ok: boolean
  error?: string
}

/** Medição diária usada para recortar a janela após o aquecimento. */
export interface SpeedTestMedicaoBruta {
  bytesTotais: number
  /** Bytes acumulados no instante em que o aquecimento terminou; null = não chegou lá. */
  bytesNoAquecimento: number | null
  iniciadoEmMs: number
  /** Instante do fim do aquecimento; null = não chegou lá. */
  aquecimentoEmMs: number | null
  terminadoEmMs: number
}

/** Janela efetivamente medida (bytes e duração), já sem o aquecimento. */
export interface SpeedTestJanela {
  bytes: number
  duracaoMs: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asFiniteNumber(value: unknown, minimum = 0): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) return null
  return value
}

function asNullableFinite(value: unknown, minimum = 0): number | null | undefined {
  if (value === null) return null
  const parsed = asFiniteNumber(value, minimum)
  return parsed === null ? undefined : parsed
}

function arredondar1(value: number): number {
  return Math.round(value * 10) / 10
}

export function isSpeedTestPhase(value: unknown): value is SpeedTestPhase {
  return typeof value === 'string' && (SPEED_TEST_PHASES as readonly string[]).includes(value)
}

/**
 * Monta a URL do endpoint neutro. Fase desconhecida, bytes inválidos ou acima
 * do teto devolvem null — nada de URL arbitrária vinda de fora.
 */
export function buildSpeedTestUrl(phase: unknown, bytes: unknown): string | null {
  if (!isSpeedTestPhase(phase)) return null
  if (typeof bytes !== 'number' || !Number.isInteger(bytes)) return null
  if (bytes <= 0 || bytes > SPEED_TEST_MAX_BYTES) return null
  const base = phase === 'download' ? SPEED_TEST_DOWNLOAD_URL : SPEED_TEST_UPLOAD_URL
  return `${base}?bytes=${bytes}`
}

/**
 * Mbps a partir de bytes e milissegundos. Arredonda para 1 casa (mesma
 * precisão exibida na UI). Entrada inválida/zerada devolve null — nunca 0
 * inventado para um teste que não mediu nada.
 */
export function calcularMbps(bytes: number, duracaoMs: number): number | null {
  if (!Number.isFinite(bytes) || !Number.isFinite(duracaoMs)) return null
  if (bytes <= 0 || duracaoMs <= 0) return null
  const mbps = (bytes * 8) / (duracaoMs / 1000) / 1_000_000
  if (!Number.isFinite(mbps) || mbps <= 0) return null
  return arredondar1(mbps)
}

/**
 * Recorta a janela medida: descarta tudo o que veio antes do fim do
 * aquecimento (bytes e tempo correspondentes). Se a fase terminou antes de
 * atingir 10% (rede muito lenta ou amostra curta), usa a fase inteira — é
 * melhor um número honesto do trecho curto do que nenhum.
 */
export function calcularJanelaMedida(medicao: SpeedTestMedicaoBruta): SpeedTestJanela | null {
  const total = asFiniteNumber(medicao.bytesTotais)
  const inicio = asFiniteNumber(medicao.iniciadoEmMs)
  const fim = asFiniteNumber(medicao.terminadoEmMs)
  if (total === null || inicio === null || fim === null) return null
  if (total <= 0 || fim <= inicio) return null

  const bytesAquecimento = asFiniteNumber(medicao.bytesNoAquecimento)
  const instanteAquecimento = asFiniteNumber(medicao.aquecimentoEmMs)
  if (
    bytesAquecimento !== null &&
    instanteAquecimento !== null &&
    bytesAquecimento > 0 &&
    bytesAquecimento < total &&
    instanteAquecimento >= inicio &&
    fim > instanteAquecimento
  ) {
    return {
      bytes: total - bytesAquecimento,
      duracaoMs: fim - instanteAquecimento
    }
  }

  return { bytes: total, duracaoMs: fim - inicio }
}

/** Percentual inteiro de 0 a 100 (clamp); 0 quando a meta é inválida. */
export function calcularPercentual(bytes: number, totalBytes: number): number {
  if (!Number.isFinite(bytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) return 0
  const percent = Math.round((bytes / totalBytes) * 100)
  return Math.min(100, Math.max(0, percent))
}

/** Formata Mbps em pt-BR determinístico; null/ inválido vira "—". */
export function formatarMbps(valor: number | null): string {
  if (valor === null || !Number.isFinite(valor) || valor < 0) return '—'
  return `${arredondar1(valor).toFixed(1).replace('.', ',')} Mbps`
}

/** Formata bytes em B/KB/MB com 1 casa; usado no detalhe do resultado. */
export function formatarBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(1).replace('.', ',')} MB`
  const kb = bytes / 1024
  if (kb >= 1) return `${kb.toFixed(1).replace('.', ',')} KB`
  return `${Math.round(bytes)} B`
}

/**
 * Revalida o progresso vindo do main (mesma função para preload/testes).
 * Qualquer campo inválido invalida o evento inteiro — a UI ignora em vez de
 * renderizar um número quebrado.
 */
export function normalizeSpeedTestProgress(input: unknown): SpeedTestProgress | null {
  const raw = asRecord(input)
  if (!raw) return null
  if (!isSpeedTestPhase(raw.phase)) return null
  const bytes = asFiniteNumber(raw.bytes)
  const totalMs = asFiniteNumber(raw.totalMs)
  const percent = asFiniteNumber(raw.percent)
  const elapsedMs = asFiniteNumber(raw.elapsedMs)
  const mbps = asNullableFinite(raw.mbps)
  if (bytes === null || totalMs === null || totalMs <= 0) return null
  if (percent === null || elapsedMs === null || mbps === undefined) return null
  return {
    phase: raw.phase,
    bytes: Math.round(bytes),
    totalMs: Math.max(1, Math.round(totalMs)),
    percent: Math.min(100, Math.max(0, Math.round(percent))),
    mbps,
    elapsedMs: Math.round(elapsedMs)
  }
}

/** Revalida o resultado final vindo do main antes de exibir. */
export function normalizeSpeedTestResult(input: unknown): SpeedTestResult | null {
  const raw = asRecord(input)
  if (!raw) return null
  if (typeof raw.ok !== 'boolean') return null
  if (raw.cancelled !== undefined && typeof raw.cancelled !== 'boolean') return null

  let at: string | null = null
  if (raw.at !== null && raw.at !== undefined) {
    if (typeof raw.at !== 'string') return null
    const text = raw.at.trim()
    if (!text || text.length > 40 || Number.isNaN(Date.parse(text))) return null
    at = text
  }

  const downloadMbps = asNullableFinite(raw.downloadMbps)
  const uploadMbps = asNullableFinite(raw.uploadMbps)
  const downloadBytes = asFiniteNumber(raw.downloadBytes)
  const uploadBytes = asFiniteNumber(raw.uploadBytes)
  const downloadMs = asNullableFinite(raw.downloadMs)
  const uploadMs = asNullableFinite(raw.uploadMs)
  const latencyMs = asNullableFinite(raw.latencyMs)
  const jitterMs = asNullableFinite(raw.jitterMs)
  if (
    downloadMbps === undefined ||
    uploadMbps === undefined ||
    downloadBytes === null ||
    uploadBytes === null ||
    downloadMs === undefined ||
    uploadMs === undefined ||
    latencyMs === undefined ||
    jitterMs === undefined
  ) {
    return null
  }

  const error = typeof raw.error === 'string' ? raw.error.trim().slice(0, 240) : ''
  return {
    ok: raw.ok,
    ...(raw.cancelled === true ? { cancelled: true } : {}),
    at,
    downloadMbps,
    uploadMbps,
    downloadBytes: Math.round(downloadBytes),
    uploadBytes: Math.round(uploadBytes),
    downloadMs: downloadMs === null ? null : Math.round(downloadMs),
    uploadMs: uploadMs === null ? null : Math.round(uploadMs),
    latencyMs: latencyMs === null ? null : Math.round(latencyMs),
    jitterMs: jitterMs === null ? null : Math.round(jitterMs),
    ...(error ? { error } : {})
  }
}
