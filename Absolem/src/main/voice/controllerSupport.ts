import type { ToolCallResult } from '../gemini/tools/router'

/**
 * Auxiliares sem estado do controlador de voz: constante de limiar, leitura de
 * RMS do PCM, validação de id de dispositivo e buffers de transcrição.
 */

const MAX_DEVICE_ID_LENGTH = 200
export const AUDIO_SPEECH_RMS = 0.02

export interface TranscriptBuffer {
  text: string
  final: boolean
  closed: boolean
  persisted: boolean
}

export function emptyBuffer(): TranscriptBuffer {
  return { text: '', final: false, closed: false, persisted: false }
}

/**
 * Frase pronta devolvida por ferramentas de ação (`result.message`). Só entra
 * no histórico sintético depois de uma execução ok e fica limitada a 200 chars.
 */
export function toolResultMessage(result: ToolCallResult): string | undefined {
  if (!result.ok) return undefined
  const value = result.result
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const message = (value as Record<string, unknown>).message
  if (typeof message !== 'string') return undefined
  const trimmed = message.trim()
  return trimmed ? trimmed.slice(0, 200) : undefined
}

export function normalizeDeviceId(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > MAX_DEVICE_ID_LENGTH) return undefined
  return trimmed
}

export function pcmRms(pcm: Uint8Array): number {
  const samples = Math.floor(pcm.byteLength / 2)
  if (samples === 0) return 0
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let sum = 0
  for (let index = 0; index < samples; index += 1) {
    const value = view.getInt16(index * 2, true) / 0x8000
    sum += value * value
  }
  return Math.sqrt(sum / samples)
}
