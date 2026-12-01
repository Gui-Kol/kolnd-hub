import { describe, expect, it, vi } from 'vitest'
import type { ToolEntry, ToolHandler } from '../gemini/tools/internal'
import { createToolRegistry, type ToolRegistry } from '../gemini/tools/registry'
import type { Routine } from '../../shared/routines'
import { MAX_ROUTINES } from '../../shared/routines'
import { createRoutineTools } from './routineTools'

function registryWithTools(): ToolRegistry {
  const registry = createToolRegistry()
  registry.registerTool({
    name: 'get_current_time',
    description: 'Hora atual.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    sensitive: false,
    category: 'internal',
    timeoutMs: 1_000
  })
  return registry
}

function setup(initial: Routine[] = []): {
  registry: ToolRegistry
  entries: ToolEntry[]
  routines: () => Routine[]
  setRoutines: ReturnType<typeof vi.fn>
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>
} {
  let current = [...initial]
  const registry = registryWithTools()
  const setRoutines = vi.fn((next: Routine[]) => {
    current = [...next]
    return { success: true as const }
  })
  const entries = createRoutineTools({
    registry,
    getRoutines: () => [...current],
    setRoutines
  })
  for (const entry of entries) registry.registerTool(entry.definition)
  const handlers = new Map<string, ToolHandler>(
    entries.map((entry) => [entry.definition.name, entry.handler])
  )
  return {
    registry,
    entries,
    routines: () => [...current],
    setRoutines,
    call: async (name, args) => {
      const handler = handlers.get(name)
      if (!handler) throw new Error(`handler ausente: ${name}`)
      return handler(args)
    }
  }
}

function routine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: 'r1',
    name: 'Lembrete',
    when: { type: 'daily', time: '09:00' },
    action: { tool: 'get_current_time' },
    enabled: true,
    ...overrides
  }
}

describe('ferramentas de rotina', () => {
  it('registra create/list/cancel como leitura interna', () => {
    const { registry, entries } = setup()

    expect(entries.map((entry) => entry.definition.name)).toEqual([
      'create_routine',
      'list_routines',
      'cancel_routine'
    ])
    expect(registry.getTool('create_routine')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('list_routines')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('cancel_routine')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
  })

  it('cria rotina diária com when aninhado e persiste via setRoutines', async () => {
    const { call, routines, setRoutines } = setup()

    const result = (await call('create_routine', {
      name: 'Tomar água',
      type: 'daily',
      time: '08:30',
      tool: 'get_current_time',
      args: { timezone: 'America/Sao_Paulo' }
    })) as Routine & { message: string }

    expect(result).toMatchObject({
      name: 'Tomar água',
      when: { type: 'daily', time: '08:30' },
      action: { tool: 'get_current_time', args: { timezone: 'America/Sao_Paulo' } },
      enabled: true
    })
    expect(result.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(setRoutines).toHaveBeenCalledTimes(1)
    expect(routines()).toHaveLength(1)
    expect(routines()[0]?.id).toBe(result.id)
  })

  it('cria rotina semanal e exige weekday válido', async () => {
    const { call, routines } = setup()

    const result = (await call('create_routine', {
      name: 'Revisão semanal',
      type: 'weekly',
      time: '18:00',
      weekday: 5,
      tool: 'get_current_time'
    })) as Routine
    expect(result.when).toEqual({ type: 'weekly', time: '18:00', weekday: 5 })
    expect(routines()[0]?.when.weekday).toBe(5)

    await expect(
      call('create_routine', {
        name: 'Sem dia',
        type: 'weekly',
        time: '18:00',
        tool: 'get_current_time'
      })
    ).rejects.toThrow('Não consegui criar a rotina')
  })

  it('recusa horário inválido, ferramenta inexistente e ferramenta de rotina', async () => {
    const { call } = setup()

    await expect(
      call('create_routine', {
        name: 'Inválida',
        type: 'daily',
        time: '25:00',
        tool: 'get_current_time'
      })
    ).rejects.toThrow('formato HH:MM')

    await expect(
      call('create_routine', {
        name: 'Inexistente',
        type: 'daily',
        time: '10:00',
        tool: 'nao_existe'
      })
    ).rejects.toThrow('não existe')

    await expect(
      call('create_routine', {
        name: 'Recursiva',
        type: 'daily',
        time: '10:00',
        tool: 'create_routine'
      })
    ).rejects.toThrow('uma rotina não pode chamar')
  })

  it('respeita o limite de 20 rotinas', async () => {
    const initial = Array.from({ length: MAX_ROUTINES }, (_, index) =>
      routine({ id: `r${index}`, name: `Rotina ${index}` })
    )
    const { call } = setup(initial)

    await expect(
      call('create_routine', {
        name: 'Excedente',
        type: 'daily',
        time: '10:00',
        tool: 'get_current_time'
      })
    ).rejects.toThrow(`limite de ${MAX_ROUTINES}`)
  })

  it('lista as rotinas cadastradas', async () => {
    const { call } = setup([
      routine({ id: 'r1', name: 'Uma' }),
      routine({ id: 'r2', name: 'Duas' })
    ])

    const result = (await call('list_routines', {})) as { routines: Routine[]; count: number }
    expect(result.count).toBe(2)
    expect(result.routines.map((item) => item.name)).toEqual(['Uma', 'Duas'])
  })

  it('cancela por id e recusa id inexistente', async () => {
    const { call, routines } = setup([routine({ id: 'r1' }), routine({ id: 'r2' })])

    const result = (await call('cancel_routine', { id: 'r1' })) as { id: string }
    expect(result.id).toBe('r1')
    expect(routines().map((item) => item.id)).toEqual(['r2'])

    await expect(call('cancel_routine', { id: 'r1' })).rejects.toThrow('rotina não encontrada')
  })
})
