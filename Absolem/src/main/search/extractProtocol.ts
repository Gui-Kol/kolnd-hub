import type { ExtractedPage } from './extract'

/**
 * Contrato entre a main e o processo de extração (task 10, item 10).
 *
 * O parser (`linkedom`) roda em um `utilityProcess`: a main envia o HTML e o
 * worker devolve o mesmo `ExtractedPage` que `extractReadable` já produzia. Este
 * módulo não importa `linkedom` (o import de `ExtractedPage` é só de tipo), para
 * que a main consiga falar o protocolo sem carregar o parser no próprio bundle.
 */

/** Teto de entrada; o fetch já limita o corpo a 2 MB, com folga para ações. */
export const EXTRACT_MAX_INPUT_BYTES = 4 * 1024 * 1024

/** Teto por requisição: parser travado nunca prende o turno de voz/IPC. */
export const EXTRACT_WORKER_TIMEOUT_MS = 8_000

export interface ExtractRequest {
  type: 'extract'
  id: number
  html: string
  url?: string
}

export interface ExtractWorkerFailure {
  code: string
  message: string
}

export type ExtractResponse =
  | { type: 'extract-result'; id: number; ok: true; page: ExtractedPage }
  | { type: 'extract-result'; id: number; ok: false; error: ExtractWorkerFailure }

function isPage(value: unknown): value is ExtractedPage {
  if (!value || typeof value !== 'object') return false
  const page = value as Record<string, unknown>
  return (
    typeof page.title === 'string' &&
    typeof page.text === 'string' &&
    typeof page.truncated === 'boolean' &&
    typeof page.chars === 'number'
  )
}

/** Validação defensiva: mensagem de processo filho nunca é confiável. */
export function isExtractResponse(value: unknown): value is ExtractResponse {
  if (!value || typeof value !== 'object') return false
  const response = value as Record<string, unknown>
  if (response.type !== 'extract-result' || typeof response.id !== 'number') return false
  if (response.ok === true) return isPage(response.page)
  if (response.ok !== false) return false
  const error = response.error as Record<string, unknown> | undefined
  return !!error && typeof error.code === 'string' && typeof error.message === 'string'
}
