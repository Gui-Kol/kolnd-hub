import { WEB_SYSTEM_RULES } from '../search/injection'
import { buildSystemPrompt } from './prompts'

/**
 * Montagem única da instrução de sistema de uma sessão do Absolem.
 *
 * Ordem fixa: prompt base → bloco extra antes da web (por exemplo, regras de
 * tela) → regras de pesquisa (quando há ferramenta web) → memória → append.
 * Partes vazias ou só com espaços são descartadas; as demais são unidas por
 * uma linha em branco. A função é pura: não lê store, memória nem logger.
 */
export interface SessionSystemInstructionInput {
  tools?: Array<{ name: string; description?: string; category?: string }>
  defaultLanguage?: string
  webEnabled?: boolean
  memoryText?: string
  extraBeforeWeb?: string
  append?: string
}

export function buildSessionSystemInstruction(input: SessionSystemInstructionInput = {}): string {
  const base = buildSystemPrompt({
    ...(input.defaultLanguage !== undefined ? { defaultLanguage: input.defaultLanguage } : {}),
    ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {})
  })
  const parts = [
    base,
    input.extraBeforeWeb,
    input.webEnabled ? WEB_SYSTEM_RULES : '',
    input.memoryText,
    input.append
  ]
  return parts
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .map((part) => part.trim())
    .join('\n\n')
}
