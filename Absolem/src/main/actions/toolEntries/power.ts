import type { ToolEntry } from '../../gemini/tools/internal'
import type { ActionToolsEnv } from './env'
import { actionResult } from './env'

/** Energia da máquina (bloquear, suspender, desligar) e volume/brilho. */
export function powerToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'lock_workstation',
        description: 'Bloqueia a estação de trabalho.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.lock())
    },
    {
      definition: {
        name: 'sleep_computer',
        description: 'Coloca o computador em suspensão.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.sleep())
    },
    {
      definition: {
        name: 'shutdown_computer',
        description: 'Agenda o desligamento em 60 s, com aviso e possibilidade de cancelar.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.shutdown())
    },
    {
      definition: {
        name: 'restart_computer',
        description: 'Agenda o reinício em 60 s, com aviso e possibilidade de cancelar.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.restart())
    },
    {
      definition: {
        name: 'cancel_shutdown',
        description: 'Cancela um desligamento ou reinício agendado.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.cancelShutdown())
    },
    {
      definition: {
        name: 'set_volume',
        description: 'Ajusta o volume (0-100) e confirma o efeito; pode não ser suportado.',
        parameters: {
          type: 'object',
          properties: {
            level: { type: 'integer', description: 'Volume de 0 a 100.', minimum: 0, maximum: 100 }
          },
          required: ['level'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 15_000
      },
      handler: async (args) => actionResult(await env.system.setVolume(Number(args.level)))
    },
    {
      definition: {
        name: 'set_brightness',
        description: 'Ajusta o brilho (0-100) e confirma o efeito; pode não ser suportado.',
        parameters: {
          type: 'object',
          properties: {
            level: { type: 'integer', description: 'Brilho de 0 a 100.', minimum: 0, maximum: 100 }
          },
          required: ['level'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 15_000
      },
      handler: async (args) => actionResult(await env.system.setBrightness(Number(args.level)))
    }
  ]
}
