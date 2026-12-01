import { randomUUID } from 'crypto'
import type { ToolEntry } from '../gemini/tools/internal'
import type { ToolRegistry } from '../gemini/tools/registry'
import {
  MAX_ROUTINE_NAME,
  MAX_ROUTINES,
  isValidRoutineTime,
  normalizeRoutine,
  type Routine,
  type RoutineAction,
  type RoutineWhen
} from '../../shared/routines'

/**
 * Ferramentas de rotina (task 04/T1).
 *
 * O modelo cria/listar/cancela lembretes simples; a execução continua no
 * scheduler, que confirma ferramentas sensíveis na hora. O registro é
 * consultado em tempo de chamada para recusar alvos inexistentes e impedir que
 * uma rotina chame outra (recursão acidental).
 */

export interface RoutineToolsDeps {
  registry: ToolRegistry
  getRoutines: () => Routine[]
  setRoutines: (next: Routine[]) => { success: boolean; error?: string }
}

const ROUTINE_TOOL_NAMES = new Set(['create_routine', 'list_routines', 'cancel_routine'])

function friendlyError(action: string, message: string): Error {
  const trimmed = message.trim()
  if (trimmed.startsWith('Não consegui')) return new Error(trimmed)
  return new Error(`Não consegui ${action}: ${trimmed}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function routineView(routine: Routine): {
  id: string
  name: string
  when: RoutineWhen
  action: RoutineAction
  enabled: boolean
} {
  return {
    id: routine.id,
    name: routine.name,
    when: routine.when,
    action: routine.action,
    enabled: routine.enabled
  }
}

export function createRoutineTools(deps: RoutineToolsDeps): ToolEntry[] {
  return [
    {
      definition: {
        name: 'create_routine',
        description:
          'Cria um lembrete/rotina local que roda só com o Absolem aberto. Informe o horário ' +
          'local HH:MM, a frequência (daily ou weekly), a ferramenta a executar e os argumentos. ' +
          'A ferramenta alvo não pode ser outra rotina.',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Nome curto da rotina.',
              minLength: 1,
              maxLength: MAX_ROUTINE_NAME
            },
            type: {
              type: 'string',
              description: 'daily (todo dia) ou weekly (um dia da semana).',
              enum: ['daily', 'weekly']
            },
            time: {
              type: 'string',
              description: 'Horário local no formato HH:MM.',
              minLength: 5,
              maxLength: 5
            },
            weekday: {
              type: 'integer',
              description: 'Dia da semana em weekly: 0 = domingo ... 6 = sábado.',
              minimum: 0,
              maximum: 6
            },
            tool: {
              type: 'string',
              description: 'Nome exato de uma ferramenta disponível.',
              minLength: 2,
              maxLength: 64
            },
            args: {
              type: 'object',
              description: 'Argumentos da ferramenta, iguais aos de uma chamada normal.'
            }
          },
          required: ['name', 'type', 'time', 'tool'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: (args) => {
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        if (!name) throw friendlyError('criar a rotina', 'informe um nome.')
        if (name.length > MAX_ROUTINE_NAME) {
          throw friendlyError(
            'criar a rotina',
            `o nome deve ter no máximo ${MAX_ROUTINE_NAME} caracteres.`
          )
        }

        const type = args.type
        if (type !== 'daily' && type !== 'weekly') {
          throw friendlyError('criar a rotina', 'o tipo deve ser daily ou weekly.')
        }

        const time = args.time
        if (!isValidRoutineTime(time)) {
          throw friendlyError('criar a rotina', 'o horário deve estar no formato HH:MM.')
        }

        const when: RoutineWhen = { type, time }
        if (type === 'weekly') {
          const weekday = args.weekday
          if (
            typeof weekday !== 'number' ||
            !Number.isInteger(weekday) ||
            weekday < 0 ||
            weekday > 6
          ) {
            throw friendlyError(
              'criar a rotina',
              'informe o dia da semana (0 a 6) para uma rotina semanal.'
            )
          }
          when.weekday = weekday as RoutineWhen['weekday']
        }

        const tool = typeof args.tool === 'string' ? args.tool.trim() : ''
        if (!tool) throw friendlyError('criar a rotina', 'informe a ferramenta a executar.')
        if (ROUTINE_TOOL_NAMES.has(tool)) {
          throw friendlyError(
            'criar a rotina',
            'uma rotina não pode chamar create_routine, list_routines ou cancel_routine.'
          )
        }
        if (!deps.registry.getTool(tool)) {
          throw friendlyError('criar a rotina', `a ferramenta "${tool}" não existe.`)
        }

        let actionArgs: Record<string, unknown> | undefined
        if (args.args !== undefined) {
          if (!isRecord(args.args)) {
            throw friendlyError(
              'criar a rotina',
              'os argumentos da ferramenta devem ser um objeto.'
            )
          }
          actionArgs = args.args
        }

        const current = deps.getRoutines()
        if (current.length >= MAX_ROUTINES) {
          throw friendlyError(
            'criar a rotina',
            `o limite de ${MAX_ROUTINES} rotinas já foi atingido.`
          )
        }

        const routine = normalizeRoutine({
          id: randomUUID(),
          name,
          when,
          action: { tool, ...(actionArgs ? { args: actionArgs } : {}) },
          enabled: true
        })
        if (!routine) {
          throw friendlyError('criar a rotina', 'os dados informados são inválidos.')
        }

        const saved = deps.setRoutines([...current, routine])
        if (!saved.success) {
          throw friendlyError('criar a rotina', saved.error ?? 'não foi possível salvar.')
        }

        return {
          ...routineView(routine),
          message: `Rotina "${routine.name}" criada.`
        }
      }
    },
    {
      definition: {
        name: 'list_routines',
        description: 'Lista as rotinas/lembretes locais agendados, com horário e ferramenta.',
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
      handler: () => {
        const routines = deps.getRoutines().map(routineView)
        return {
          routines,
          count: routines.length,
          message:
            routines.length === 0
              ? 'Nenhuma rotina agendada.'
              : `${routines.length} rotina(s) agendada(s).`
        }
      }
    },
    {
      definition: {
        name: 'cancel_routine',
        description: 'Cancela uma rotina/lembrete pelo id devolvido por list_routines.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Id da rotina.',
              minLength: 1,
              maxLength: 64
            }
          },
          required: ['id'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: (args) => {
        const id = typeof args.id === 'string' ? args.id.trim() : ''
        if (!id) throw friendlyError('cancelar a rotina', 'informe o id da rotina.')
        const current = deps.getRoutines()
        const routine = current.find((item) => item.id === id)
        if (!routine) {
          throw friendlyError('cancelar a rotina', 'rotina não encontrada.')
        }
        const saved = deps.setRoutines(current.filter((item) => item.id !== id))
        if (!saved.success) {
          throw friendlyError('cancelar a rotina', saved.error ?? 'não foi possível salvar.')
        }
        return {
          id: routine.id,
          name: routine.name,
          message: `Rotina "${routine.name}" cancelada.`
        }
      }
    }
  ]
}
