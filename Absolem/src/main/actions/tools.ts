import type { ToolEntry, ToolHandler } from '../gemini/tools/internal'
import type { ToolRegistry } from '../gemini/tools/registry'
import type { ActionToolsEnv, ProcessActions } from './toolEntries/env'
import { appsToolEntries } from './toolEntries/apps'
import { hubToolEntries } from './toolEntries/hub'
import { filesToolEntries } from './toolEntries/files'
import { powerToolEntries } from './toolEntries/power'
import { uiToolEntries } from './toolEntries/ui'
import { mediaToolEntries } from './toolEntries/media'
import { organizerToolEntries } from './toolEntries/organizer'

export type { ActionToolsEnv, ProcessActions }

/**
 * Ferramentas reais de controle do computador (task 08, T10).
 *
 * Cada entrada declara `category` (a permissão consultada pelo roteador da task
 * 05) e `sensitive` como metadado de risco. Com `allow`, a categoria executa
 * sem confirmação repetida; `ask` continua confirmando e `deny` bloqueando. Os
 * handlers só recebem argumentos já validados pelo schema e nunca aceitam
 * string de comando.
 *
 * As entradas vivem agrupadas por domínio em `./toolEntries`, cada grupo com
 * seu próprio arquivo; a ordem abaixo é a ordem pública do registro.
 */

export function createActionToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    ...appsToolEntries(env),
    ...hubToolEntries(env),
    ...filesToolEntries(env),
    ...powerToolEntries(env),
    ...uiToolEntries(env),
    ...mediaToolEntries(env),
    ...organizerToolEntries(env)
  ]
}

export function registerActionTools(
  registry: ToolRegistry,
  handlers: Map<string, ToolHandler>,
  entries: ToolEntry[]
): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  for (const entry of entries) {
    const result = registry.registerTool(entry.definition)
    if (!result.ok) {
      errors.push(result.error ?? `falha ao registrar ${entry.definition.name}`)
      continue
    }
    handlers.set(entry.definition.name, entry.handler)
  }
  return { ok: errors.length === 0, errors }
}
