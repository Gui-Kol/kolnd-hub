import type { ToolEntry } from '../../gemini/tools/internal'
import { argText } from '../../gemini/tools/args'
import { UIA_ROLES, type UiInvokeResult, type UiRole, type UiTreeResult } from '../uia'
import type { FocusWindowResult } from '../windowTools'
import type { ActionToolsEnv } from './env'
import { friendlyError } from './env'

/** UIAutomation e janelas: árvore de controles, acionamento e foco. */
export function uiToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'get_ui_tree',
        description: 'Lê a árvore de controles da janela em primeiro plano (UIAutomation, gated).',
        parameters: {
          type: 'object',
          properties: {
            maxNodes: { type: 'integer', description: 'Limite de nós (até 500).', minimum: 1 }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 20_000
      },
      handler: async (args): Promise<UiTreeResult> => {
        const result = await env.uia.getUiTree({
          ...(typeof args.maxNodes === 'number' ? { maxNodes: args.maxNodes } : {})
        })
        if (!result.ok) throw new Error(result.error)
        return result
      }
    },
    {
      definition: {
        name: 'invoke_element',
        description:
          'Aciona um elemento por nome e papel exatos (sem coordenada). Campo de senha é recusado.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Nome exato do elemento.', maxLength: 500 },
            role: {
              type: 'string',
              description: 'Papel do controle (button, edit, menu_item, ...).',
              maxLength: 32
            },
            windowTitle: {
              type: 'string',
              description: 'Título exato da janela (opcional).',
              maxLength: 200
            }
          },
          required: ['name', 'role'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 10_000
      },
      handler: async (args): Promise<UiInvokeResult> => {
        const role = argText(args.role)
        if (!(UIA_ROLES as readonly string[]).includes(role)) {
          throw new Error('Papel (role) de UIAutomation inválido.')
        }
        if (!env.limiter.checkUia()) throw new Error('Aguarde 2 s entre ações de UIAutomation.')
        const result = await env.uia.invokeElement({
          name: argText(args.name),
          role: role as UiRole,
          ...(typeof args.windowTitle === 'string' ? { windowTitle: args.windowTitle } : {})
        })
        if (!result.ok) throw new Error(result.error)
        return result
      }
    },
    {
      definition: {
        name: 'list_windows',
        description:
          'Lista até 100 janelas de topo abertas, com PID e título, para escolher o foco.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 15_000
      },
      handler: async () => ({ windows: await env.listWindows() })
    },
    {
      definition: {
        name: 'focus_window',
        description:
          'Traz uma janela para frente pelo PID (preferido) ou pelo título exato quando ' +
          'existe apenas uma janela com esse título.',
        parameters: {
          type: 'object',
          properties: {
            pid: {
              type: 'integer',
              description: 'PID da janela, como aparece em list_windows.',
              minimum: 1,
              maximum: 2_147_483_647
            },
            title: {
              type: 'string',
              description: 'Título exato e único da janela (fallback sem PID).',
              maxLength: 200
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        const pid = typeof args.pid === 'number' ? args.pid : undefined
        const title = typeof args.title === 'string' ? args.title : undefined
        if (pid === undefined && title === undefined) {
          throw new Error('Informe o PID ou o título da janela.')
        }
        if (!env.limiter.checkUia()) throw new Error('Aguarde 2 s entre ações de UIAutomation.')
        let result: FocusWindowResult
        try {
          result = await env.focusWindow({
            ...(pid !== undefined ? { pid } : {}),
            ...(title !== undefined ? { title } : {})
          })
        } catch (err) {
          throw friendlyError('focar a janela', err)
        }
        if (!result.ok) throw new Error(result.error)
        return { ok: true, pid: result.pid, message: 'Trouxe a janela para frente.' }
      }
    }
  ]
}
