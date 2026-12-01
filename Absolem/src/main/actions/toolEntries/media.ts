import type { ToolEntry } from '../../gemini/tools/internal'
import { MEDIA_ACTIONS, isMediaAction } from '../mediaTools'
import type { ActionToolsEnv } from './env'
import { friendlyError } from './env'

/** Área de transferência e controle do player de mídia. */
export function mediaToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'clipboard_read',
        description: 'Lê o texto da área de transferência (até 100.000 caracteres).',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: async () => {
        try {
          return await env.readClipboard()
        } catch (err) {
          throw friendlyError('ler a área de transferência', err)
        }
      }
    },
    {
      definition: {
        name: 'clipboard_write',
        description: 'Copia um texto para a área de transferência (até 100.000 caracteres).',
        parameters: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'Texto a copiar.',
              maxLength: 100_000
            }
          },
          required: ['text'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: async (args) => {
        if (typeof args.text !== 'string') {
          throw new Error('O texto da área de transferência precisa ser string.')
        }
        try {
          const result = await env.writeClipboard(args.text)
          return {
            ...result,
            message: 'Copiei o texto para a área de transferência.'
          }
        } catch (err) {
          throw friendlyError('copiar para a área de transferência', err)
        }
      }
    },
    {
      definition: {
        name: 'media_control',
        description: 'Controla o player atual: play_pause, next, previous ou stop.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Ação de mídia.',
              enum: [...MEDIA_ACTIONS]
            }
          },
          required: ['action'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        const action = args.action
        if (!isMediaAction(action)) {
          throw new Error('Ação de mídia inválida (play_pause, next, previous ou stop).')
        }
        try {
          const result = await env.mediaControl(action)
          return {
            ...result,
            message: `Enviei o comando de mídia ${action}.`
          }
        } catch (err) {
          throw friendlyError('controlar a mídia', err)
        }
      }
    }
  ]
}
