// Tipos e regras puras da aba "Saúde do Windows" (DISM + SFC).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `power.ts`/`ram.ts`). Quem executa DISM/SFC é o main; o renderer
// só formata o progresso que recebe.

/** Estágios do fluxo; `idle` = nenhuma execução iniciada nesta sessão. */
export const SAUDE_WINDOWS_STAGES = [
  'idle',
  'starting',
  'dism-checkhealth',
  'dism-scanhealth',
  'dism-restorehealth',
  'sfc',
  'done'
] as const

export type SaudeWindowsStage = (typeof SAUDE_WINDOWS_STAGES)[number]

/**
 * Resultado final (sentinela gravada pelo próprio script elevado).
 *
 * - `ok`: nenhuma corrupção reparável foi sinalizada e o SFC concluiu.
 * - `repaired`: o DISM restaurou a imagem do componente.
 * - `repair-needed`: havia corrupção que o fluxo não conseguiu reparar.
 * - `failed`: a execução não terminou (erro/timeout).
 * - `cancelled`: cancelada entre estágios ou com o UAC recusado.
 */
export const SAUDE_WINDOWS_RESULTS = [
  'ok',
  'repair-needed',
  'repaired',
  'failed',
  'cancelled'
] as const

export type SaudeWindowsResultStatus = (typeof SAUDE_WINDOWS_RESULTS)[number]

/** Teto do resumo persistido — a saída bruta do sistema nunca entra no store. */
export const SAUDE_WINDOWS_SUMMARY_MAX = 240

/**
 * Códigos de saída do `sfc /scannow` no Windows:
 * `0` = íntegro, `1` = encontrou e reparou, `2` = encontrou e não reparou.
 * Exportados para o script elevado e para os testes de regressão.
 */
export const SFC_REPAIRED_CODE = 1
export const SFC_NOT_REPAIRED_CODE = 2

/** Último resultado persistido (chave `saudeWindows` do electron-store). */
export interface SaudeWindowsLastResult {
  status: SaudeWindowsResultStatus
  /** Último estágio de trabalho observado (nunca o estágio sintético `done`). */
  stage: SaudeWindowsStage
  /** ISO do término da execução. */
  at: string
  /** Resumo curto e redigido, em pt-BR. */
  summary: string
}

/** Estado/progresso exposto ao renderer (IPC `saude-windows:status` + evento). */
export interface SaudeWindowsProgress {
  /** false fora do Windows — a UI mostra o aviso e desabilita o início. */
  supported: boolean
  running: boolean
  stage: SaudeWindowsStage
  /** 0–100 dentro do estágio atual; null = indeterminado (nunca inventar). */
  percent: number | null
  /** Milissegundos desde o início da execução atual; null quando parado. */
  elapsedMs: number | null
  /** Cancelamento pedido; o script só o aplica entre estágios. */
  cancelRequested: boolean
  lastResult: SaudeWindowsLastResult | null
  /** Caminho completo do log do Windows; null fora do Windows. */
  logPath: string | null
  error?: string
  /** true quando o UAC foi recusado (erro claro para a UI). */
  cancelled?: boolean
}

/** Resposta imediata de `saude-windows:start`. */
export interface SaudeWindowsStartResult {
  supported: boolean
  ok: boolean
  error?: string
}

/** Resposta de `saude-windows:cancel`. */
export interface SaudeWindowsCancelResult {
  ok: boolean
  error?: string
}

export function isSaudeWindowsStage(value: unknown): value is SaudeWindowsStage {
  return typeof value === 'string' && (SAUDE_WINDOWS_STAGES as readonly string[]).includes(value)
}

export function isSaudeWindowsResultStatus(value: unknown): value is SaudeWindowsResultStatus {
  return typeof value === 'string' && (SAUDE_WINDOWS_RESULTS as readonly string[]).includes(value)
}

/** Percentual inteiro de 0 a 100 (clamp) ou null quando não é número válido. */
export function normalizeSaudeWindowsPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(100, Math.max(0, Math.round(value)))
}

/**
 * Normaliza o último resultado lido do disco ou vindo do IPC.
 *
 * Qualquer campo inválido descarta o objeto inteiro (null): o store nunca
 * guarda um resultado parcial que a UI não saiba renderizar. O resumo é
 * cortado no teto e a saída bruta do sistema jamais é aceita.
 */
export function normalizeSaudeWindowsLastResult(input: unknown): SaudeWindowsLastResult | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  if (!isSaudeWindowsResultStatus(raw.status)) return null
  if (!isSaudeWindowsStage(raw.stage)) return null
  if (typeof raw.at !== 'string' || !raw.at.trim() || raw.at.trim().length > 40) return null
  const at = raw.at.trim()
  if (Number.isNaN(Date.parse(at))) return null
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  return {
    status: raw.status,
    stage: raw.stage,
    at,
    summary: summary.slice(0, SAUDE_WINDOWS_SUMMARY_MAX)
  }
}
