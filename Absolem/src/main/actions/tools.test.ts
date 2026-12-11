import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '../gemini/tools/registry'
import type { ToolHandler } from '../gemini/tools/internal'
import { createActionLimiter } from '../audit/actions'
import { parseAllowedExternalUrl } from '../../shared/search'
import { youtubeSearchQueryFromUrl } from '../youtube/search'
import { createActionToolEntries, registerActionTools, type ActionToolsEnv } from './tools'
import type { HubControlEnv } from '../hubControl/actions'
import { createHubKnowledgeTool } from '../knowledge/hubTool'
import { createAbsolemKnowledgeTool } from '../knowledge/absolemKnowledge'

/**
 * Integração das definições ao registro da task 05 (T10): schema válido,
 * categorias corretas e handlers que recusam antes de executar.
 */

function env(overrides: Partial<ActionToolsEnv> = {}): ActionToolsEnv {
  return {
    catalog: {
      load: async () => ({ apps: [], cached: false }),
      listNames: async () => ['Bloco de Notas'],
      open: vi.fn(async () => ({
        ok: false as const,
        reason: 'unknown' as const,
        error: 'fora do catálogo'
      })),
      registerAumid: async () => ({ ok: true })
    },
    searchApps: async () => [],
    openFolder: async (path) => ({ path, kind: 'directory' }),
    processes: {
      list: async () => [],
      close: vi.fn(async () => ({
        ok: false as const,
        pid: 1,
        reason: 'not-found' as const,
        error: 'x'
      }))
    },
    hubStatus: async () => ({
      version: '1.3.1',
      dataPath: '%APPDATA%\\kolnd-hub',
      firstRunComplete: true,
      running: { absolem: false, kloudGames: false },
      processCounts: { absolem: 0, kloudGames: 0 }
    }),
    readHubLogs: async () => ({
      path: '%APPDATA%\\kolnd-hub\\logs\\kolnd-hub.log',
      lines: [],
      count: 0,
      truncated: false,
      maxLines: 50,
      maxBytes: 64 * 1024
    }),
    readHubConfig: async () => ({
      path: '%APPDATA%\\kolnd-hub\\config.json',
      appCount: 0,
      apps: [],
      gameCount: 0,
      collectionCount: 0,
      benchmarkCount: 0,
      sections: [],
      preferences: {}
    }),
    hubControl: {
      available: () => false,
      execute: vi.fn<HubControlEnv['execute']>(async (action) => ({
        ok: false as const,
        action,
        code: 'unavailable' as const,
        message: 'Controle indisponível.'
      }))
    },
    getSystemInfo: async () => ({
      os: { platform: 'win32', release: '10.0.26100', arch: 'x64', hostname: 'PC' },
      cpu: { model: 'CPU', cores: 8, speedMHz: 3_600 },
      memory: { totalBytes: 16, freeBytes: 8, usedBytes: 8 },
      uptimeSeconds: 100,
      disks: [],
      gpu: []
    }),
    diagnoseNetwork: async ({ target, ports }) => ({
      target,
      tcp: (ports ?? [47984, 47989, 48010]).map((port) => ({ port, open: false })),
      openPorts: [],
      ping: { responded: false },
      summary: `Alvo ${target}.`
    }),
    search: async () => ({ results: [], truncated: false, timedOut: false, scannedDirectories: 0 }),
    readFile: async () => ({ path: '', text: '', truncated: false, bytes: 0, lines: 0 }),
    writeFile: async () => ({ path: '', bytes: 0 }),
    listDirectory: async () => ({ path: '', entries: [], truncated: false }),
    planFileOps: async () => ({ ops: [], totalBytes: 0, summary: '' }),
    applyFileOps: async () => ({ ok: true as const, id: 'x', ops: [], totalBytes: 0 }),
    undoFileOp: async () => ({ ok: true as const, id: 'x', undone: 0 }),
    openUrl: async (url) => {
      const allowed = parseAllowedExternalUrl(url)
      if (!allowed) throw new Error('Apenas links http ou https podem ser abertos.')
      return { url: allowed }
    },
    openYoutube: async () => ({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      title: 'Episódio 400',
      videoId: 'oDVH4HnGByU'
    }),
    system: {
      lock: async () => ({ ok: true as const }),
      sleep: async () => ({ ok: true as const }),
      shutdown: async () => ({ ok: true as const }),
      restart: async () => ({ ok: true as const }),
      cancelShutdown: async () => ({ ok: true as const }),
      setVolume: async () => ({ ok: true as const }),
      setBrightness: async () => ({ ok: true as const })
    },
    uia: {
      getUiTree: async () => ({ ok: true as const, nodes: [], partial: false, nodeCount: 0 }),
      invokeElement: vi.fn(async () => ({
        ok: false as const,
        code: 'failed' as const,
        error: 'não chamado'
      }))
    },
    listWindows: async () => [],
    focusWindow: async () => ({ ok: true as const, pid: 1 }),
    readClipboard: async () => ({ text: '', chars: 0, truncated: false }),
    writeClipboard: async (text) => ({ chars: text.length }),
    mediaControl: async (action) => ({ action }),
    limiter: createActionLimiter(),
    ...overrides
  }
}

type SchemaVisitor = (key: string, value: unknown, path: string) => void

/** Percorre o schema inteiro (propriedades, itens, etc.) e entrega cada chave. */
function walkSchema(schema: unknown, visit: SchemaVisitor, path = 'parameters'): void {
  if (!schema || typeof schema !== 'object') return
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => walkSchema(item, visit, `${path}[${index}]`))
    return
  }
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    visit(key, value, `${path}.${key}`)
    if (key === 'enum') continue
    walkSchema(value, visit, `${path}.${key}`)
  }
}

describe('ferramentas de ações', () => {
  it('nenhum schema usa enum com valor não string (Gemini Live exige strings)', () => {
    const entries = [
      ...createActionToolEntries(env()),
      createHubKnowledgeTool({ env: {} }),
      createAbsolemKnowledgeTool()
    ]
    const offenders: string[] = []

    for (const entry of entries) {
      walkSchema(entry.definition.parameters, (key, value, path) => {
        if (key !== 'enum' || !Array.isArray(value)) return
        const invalid = value.filter((item) => typeof item !== 'string')
        if (invalid.length > 0) {
          offenders.push(`${entry.definition.name}: ${path} = ${JSON.stringify(invalid)}`)
        }
      })
    }

    expect(offenders).toEqual([])
  })

  it('nenhum schema de ferramenta declara default', () => {
    const entries = [
      ...createActionToolEntries(env()),
      createHubKnowledgeTool({ env: {} }),
      createAbsolemKnowledgeTool()
    ]
    const offenders: string[] = []

    for (const entry of entries) {
      walkSchema(entry.definition.parameters, (key, _value, path) => {
        if (key === 'default') offenders.push(`${entry.definition.name}: ${path}`)
      })
    }

    expect(offenders).toEqual([])
  })

  it('network_diagnose declara ports como enum de strings e converte para número', async () => {
    const diagnoseNetwork = vi.fn(
      async ({ target, ports }: { target: string; ports?: number[] }) => ({
        target,
        tcp: (ports ?? []).map((port) => ({ port, open: false })),
        openPorts: [],
        ping: { responded: false },
        summary: `Alvo ${target}.`
      })
    )
    const entries = createActionToolEntries(env({ diagnoseNetwork }))
    const entry = entries.find((item) => item.definition.name === 'network_diagnose')
    if (!entry) throw new Error('network_diagnose ausente')

    expect(entry.definition.parameters).toMatchObject({
      properties: {
        ports: {
          type: 'array',
          items: { type: 'string', enum: ['47984', '47989', '48010'] }
        }
      }
    })

    await entry.handler({ target: 'meu-pc.local', ports: ['47984', '48010'] })
    expect(diagnoseNetwork).toHaveBeenLastCalledWith({
      target: 'meu-pc.local',
      ports: [47984, 48010]
    })
  })

  it('registra todas as definições com categoria e sensibilidade corretas', () => {
    const registry = createToolRegistry()
    const handlers = new Map<string, ToolHandler>()

    const result = registerActionTools(registry, handlers, createActionToolEntries(env()))

    expect(result).toEqual({ ok: true, errors: [] })
    expect(registry.listTools().map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'open_app',
        'search_apps',
        'open_folder',
        'close_process',
        'search_files',
        'read_file',
        'write_file',
        'list_directory',
        'apply_file_ops',
        'undo_file_op',
        'shutdown_computer',
        'get_ui_tree',
        'invoke_element',
        'list_windows',
        'focus_window',
        'clipboard_read',
        'clipboard_write',
        'media_control',
        'open_youtube',
        'hub_status',
        'read_hub_logs',
        'read_hub_config',
        'get_system_info',
        'network_diagnose'
      ])
    )
    expect(registry.getTool('open_app')).toMatchObject({
      category: 'apps.launch',
      sensitive: true,
      timeoutMs: 20_000
    })
    expect(registry.getTool('open_app')?.description).toContain('espera')
    expect(registry.getTool('open_app')?.description).toContain('confirmar que ele abriu')
    expect(registry.getTool('shutdown_computer')).toMatchObject({
      category: 'system.power',
      sensitive: true
    })
    expect(registry.getTool('get_ui_tree')).toMatchObject({
      category: 'uia.control',
      sensitive: true
    })
    expect(registry.getTool('read_file')).toMatchObject({
      category: 'files.read',
      sensitive: false
    })
    expect(registry.getTool('write_file')).toMatchObject({
      category: 'files.write',
      sensitive: true
    })
    expect(registry.getTool('list_directory')).toMatchObject({
      category: 'files.read',
      sensitive: false
    })
    expect(registry.getTool('open_url')).toMatchObject({
      category: 'web.search',
      sensitive: false
    })
    expect(registry.getTool('open_youtube')).toMatchObject({
      category: 'web.search',
      sensitive: false,
      timeoutMs: 20_000
    })
    expect(registry.getTool('search_apps')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('open_folder')).toMatchObject({
      category: 'apps.launch',
      sensitive: false
    })
    expect(registry.getTool('list_windows')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('focus_window')).toMatchObject({
      category: 'uia.control',
      sensitive: true
    })
    expect(registry.getTool('clipboard_read')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('clipboard_write')).toMatchObject({
      category: 'internal',
      sensitive: true
    })
    expect(registry.getTool('media_control')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('hub_status')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('read_hub_logs')).toMatchObject({
      category: 'files.read',
      sensitive: false
    })
    expect(registry.getTool('read_hub_config')).toMatchObject({
      category: 'files.read',
      sensitive: false
    })
    expect(registry.getTool('get_system_info')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
    expect(registry.getTool('network_diagnose')).toMatchObject({
      category: 'internal',
      sensitive: false
    })
  })

  it('hub_control expõe updates.check na não destrutiva e updates.install só na destrutiva', async () => {
    const execute = vi.fn<HubControlEnv['execute']>(async (action) => ({
      ok: true as const,
      action,
      message: '',
      data: { updateAvailable: true, version: 'v9.9.9' }
    }))
    const entries = createActionToolEntries(env({ hubControl: { available: () => true, execute } }))
    const hubControl = entries.find((item) => item.definition.name === 'hub_control')
    const destructive = entries.find((item) => item.definition.name === 'hub_control_destructive')
    if (!hubControl || !destructive) throw new Error('hub_control ausente')

    const hubParams = hubControl.definition.parameters as {
      properties: { action: { enum: string[] } }
    }
    const destructiveParams = destructive.definition.parameters as {
      properties: { action: { enum: string[] } }
    }
    expect(hubParams.properties.action.enum).toContain('updates.check')
    expect(hubParams.properties.action.enum).not.toContain('updates.install')
    expect(destructiveParams.properties.action.enum).toContain('updates.install')
    expect(destructiveParams.properties.action.enum).not.toContain('updates.check')
    expect(hubControl.definition.description).toContain('updates.check')

    const result = await hubControl.handler({ action: 'updates.check' })
    expect(execute).toHaveBeenCalledWith('updates.check', undefined)
    expect(result).toMatchObject({
      ok: true,
      action: 'updates.check',
      message: 'Há uma atualização disponível para o Hub.'
    })
  })

  it('organizer_task_create plano sem frenteId resolve a primeira frente ativa', async () => {
    const execute = vi.fn<HubControlEnv['execute']>(async (action) => {
      if (action === 'organizer.get') {
        return {
          ok: true as const,
          action,
          message: '',
          data: {
            frentes: [
              { id: 'f-inativa', ativa: false },
              { id: 'f-trabalho', ativa: true, nome: 'Trabalho' }
            ],
            tarefas: [],
            marcos: [],
            planos: [],
            revisoesDiarias: [],
            revisoesSemanais: []
          }
        }
      }
      return {
        ok: true as const,
        action,
        message: '',
        data: { id: 't1', titulo: 'Revisar backlog', lista: 'backlog', frenteId: 'f-trabalho' }
      }
    })
    const entries = createActionToolEntries(env({ hubControl: { available: () => true, execute } }))
    const entry = entries.find((item) => item.definition.name === 'organizer_task_create')
    if (!entry) throw new Error('organizer_task_create ausente')

    const result = (await entry.handler({
      titulo: ' Revisar backlog ',
      lista: 'backlog'
    })) as { ok: boolean; frenteId?: string; message: string }

    expect(result.ok).toBe(true)
    expect(result.frenteId).toBe('f-trabalho')
    expect(result.message).toContain('Criei a tarefa')
    expect(execute).toHaveBeenCalledWith('organizer.get', undefined)
    expect(execute).toHaveBeenCalledWith('organizer.task.create', {
      titulo: 'Revisar backlog',
      lista: 'backlog',
      frenteId: 'f-trabalho',
      origem: 'absolem'
    })
  })

  it('organizer_task_create aceita payload legado e recusa entradas inválidas sem chamar o Hub', async () => {
    const execute = vi.fn<HubControlEnv['execute']>(async (action) => ({
      ok: true as const,
      action,
      message: '',
      data:
        action === 'organizer.get'
          ? {
              frentes: [],
              tarefas: [],
              marcos: [],
              planos: [],
              revisoesDiarias: [],
              revisoesSemanais: []
            }
          : { id: 't1' }
    }))
    const entries = createActionToolEntries(env({ hubControl: { available: () => true, execute } }))
    const entry = entries.find((item) => item.definition.name === 'organizer_task_create')
    if (!entry) throw new Error('organizer_task_create ausente')

    // Formato legado continua funcionando.
    const legacy = (await entry.handler({
      payload: { titulo: 'Tarefa legada', frenteId: 'f1' }
    })) as { ok: boolean }
    expect(legacy.ok).toBe(true)
    expect(execute).toHaveBeenLastCalledWith('organizer.task.create', {
      titulo: 'Tarefa legada',
      frenteId: 'f1',
      origem: 'absolem'
    })

    execute.mockClear()
    const semTitulo = (await entry.handler({})) as { ok: boolean; message: string }
    expect(semTitulo).toMatchObject({ ok: false })
    expect(semTitulo.message).toContain('título da tarefa')
    expect(execute).not.toHaveBeenCalled()

    const prazoInvalido = (await entry.handler({
      titulo: 'X',
      prazoEm: '31-12-2026'
    })) as { ok: boolean; message: string }
    expect(prazoInvalido.ok).toBe(false)
    expect(prazoInvalido.message).toContain('Prazo inválido')
    expect(execute).not.toHaveBeenCalled()

    // Sem frente ativa: erro acionável, sem tentar criar com id inventado.
    const semFrente = (await entry.handler({ titulo: 'X' })) as {
      ok: boolean
      message: string
    }
    expect(semFrente.ok).toBe(false)
    expect(semFrente.message).toContain('Nenhuma frente ativa')
    expect(execute.mock.calls.filter(([action]) => action === 'organizer.task.create')).toEqual([])
  })

  it('organizer_task_create propaga indisponibilidade do controle sem inventar sucesso', async () => {
    const execute = vi.fn<HubControlEnv['execute']>()
    const entries = createActionToolEntries(
      env({ hubControl: { available: () => false, execute } })
    )
    const entry = entries.find((item) => item.definition.name === 'organizer_task_create')
    if (!entry) throw new Error('organizer_task_create ausente')

    const result = (await entry.handler({ titulo: 'X' })) as { ok: boolean; message: string }
    expect(result.ok).toBe(false)
    expect(result.message).toContain('não está disponível')
    expect(execute).not.toHaveBeenCalled()
  })

  it('open_url abre http/https e recusa o resto antes do navegador', async () => {
    const openUrl = vi.fn(async (url: string) => ({ url }))
    const entries = createActionToolEntries(env({ openUrl }))
    const openUrlEntry = entries.find((entry) => entry.definition.name === 'open_url')
    if (!openUrlEntry) throw new Error('open_url ausente')

    await expect(
      openUrlEntry.handler({ url: 'https://www.youtube.com/results?search_query=absolem' })
    ).resolves.toEqual({
      url: 'https://www.youtube.com/results?search_query=absolem',
      message: 'Abri o site www.youtube.com no navegador.'
    })
    expect(openUrl).toHaveBeenCalledTimes(1)

    // Sem override: a allowlist compartilhada recusa antes de qualquer abertura.
    const rejecting = createActionToolEntries(env())
    const rejectingEntry = rejecting.find((entry) => entry.definition.name === 'open_url')
    if (!rejectingEntry) throw new Error('open_url ausente')

    await expect(rejectingEntry.handler({ url: 'javascript:alert(1)' })).rejects.toThrow(
      /^Não consegui abrir o site: .*http ou https/
    )
    await expect(
      rejectingEntry.handler({ url: 'file:///C:/Windows/System32/calc.exe' })
    ).rejects.toThrow(/http ou https/)
  })

  it('open_youtube pesquisa e devolve apenas o vídeo direto (watch?v=)', async () => {
    const openYoutube = vi.fn(async (_query: string) => ({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      title: 'Episódio 400 da casa automática',
      videoId: 'oDVH4HnGByU'
    }))
    const entries = createActionToolEntries(env({ openYoutube }))
    const entry = entries.find((item) => item.definition.name === 'open_youtube')
    if (!entry) throw new Error('open_youtube ausente')

    const result = (await entry.handler({ query: '  casa automatica episodio 400  ' })) as {
      url: string
      title: string
      videoId: string
    }

    expect(openYoutube).toHaveBeenCalledWith('casa automatica episodio 400')
    expect(result).toEqual({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      title: 'Episódio 400 da casa automática',
      videoId: 'oDVH4HnGByU',
      message: 'Abri o vídeo "Episódio 400 da casa automática" no navegador.'
    })
    expect(result.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/)
    expect(result.url).not.toContain('/results')
  })

  it('open_url de resultados do YouTube é desviado para o vídeo direto', async () => {
    const openYoutube = vi.fn(async (_query: string) => ({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      title: 'Episódio 400',
      videoId: 'oDVH4HnGByU'
    }))
    // Mesma composição do openUrl de instance.ts: reconhece a busca e desvia
    // para openYoutube em vez de abrir a página de resultados.
    const openUrl = vi.fn(async (url: string) => {
      const allowed = parseAllowedExternalUrl(url)
      if (!allowed) throw new Error('Apenas links http ou https podem ser abertos.')
      const query = youtubeSearchQueryFromUrl(allowed)
      if (query) return { url: (await openYoutube(query)).url }
      return { url: allowed }
    })
    const entries = createActionToolEntries(env({ openUrl, openYoutube }))
    const entry = entries.find((item) => item.definition.name === 'open_url')
    if (!entry) throw new Error('open_url ausente')

    const resultsUrl = 'https://www.youtube.com/results?search_query=casa+automatica+episodio+400'
    await expect(entry.handler({ url: resultsUrl })).resolves.toEqual({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      message: 'Abri o site www.youtube.com no navegador.'
    })
    expect(openYoutube).toHaveBeenCalledWith('casa automatica episodio 400')
    expect(openUrl.mock.calls[0]?.[0]).toBe(resultsUrl)

    // URL comum continua abrindo direto, sem passar pelo resolvedor.
    openYoutube.mockClear()
    await expect(entry.handler({ url: 'https://example.com/artigo' })).resolves.toEqual({
      url: 'https://example.com/artigo',
      message: 'Abri o site example.com no navegador.'
    })
    expect(openYoutube).not.toHaveBeenCalled()
  })

  it('open_youtube recusa query vazia e propaga erro sem resultado', async () => {
    const openYoutube = vi.fn(async () => ({
      url: 'https://www.youtube.com/watch?v=oDVH4HnGByU',
      title: 'x',
      videoId: 'oDVH4HnGByU'
    }))
    const entries = createActionToolEntries(env({ openYoutube }))
    const entry = entries.find((item) => item.definition.name === 'open_youtube')
    if (!entry) throw new Error('open_youtube ausente')

    await expect(entry.handler({ query: '   ' })).rejects.toThrow(/1 a 200/)
    await expect(entry.handler({ query: 'x'.repeat(201) })).rejects.toThrow(/1 a 200/)
    expect(openYoutube).not.toHaveBeenCalled()

    const failing = createActionToolEntries(
      env({
        openYoutube: async () => {
          throw new Error('Nenhum vídeo encontrado no YouTube para "xyz".')
        }
      })
    )
    const failingEntry = failing.find((item) => item.definition.name === 'open_youtube')
    if (!failingEntry) throw new Error('open_youtube ausente')

    await expect(failingEntry.handler({ query: 'xyz' })).rejects.toThrow(/Nenhum vídeo/)
  })

  it('open_app recusa nome fora do catálogo sem reportar sucesso', async () => {
    const entries = createActionToolEntries(env())
    const openApp = entries.find((entry) => entry.definition.name === 'open_app')
    if (!openApp) throw new Error('open_app ausente')

    await expect(openApp.handler({ name: 'Inexistente' })).rejects.toThrow(/fora do catálogo/)
  })

  it('open_app repassa a frase pronta e a flag de app já aberto', async () => {
    const base = env()
    const open = vi.fn(async (_name: string) => ({
      ok: true as const,
      app: { name: 'Insomnia', kind: 'known' as const, target: 'C:\\Apps\\Insomnia.exe' },
      pid: 4321,
      verified: true,
      alreadyRunning: true as const,
      message: 'O aplicativo Insomnia já estava aberto.'
    }))
    const entries = createActionToolEntries(env({ catalog: { ...base.catalog, open } }))
    const entry = entries.find((item) => item.definition.name === 'open_app')
    if (!entry) throw new Error('open_app ausente')

    await expect(entry.handler({ name: 'Insomnia' })).resolves.toEqual({
      app: 'Insomnia',
      pid: 4321,
      verified: true,
      message: 'O aplicativo Insomnia já estava aberto.',
      alreadyRunning: true
    })
    expect(open).toHaveBeenCalledWith('Insomnia')
  })

  it('search_apps apara a consulta e recusa vazia', async () => {
    const searchApps = vi.fn(async () => ['Bloco de Notas'])
    const entries = createActionToolEntries(env({ searchApps }))
    const entry = entries.find((item) => item.definition.name === 'search_apps')
    if (!entry) throw new Error('search_apps ausente')

    await expect(entry.handler({ query: '  bloco  ' })).resolves.toEqual({
      apps: ['Bloco de Notas']
    })
    expect(searchApps).toHaveBeenCalledWith('bloco')

    await expect(entry.handler({ query: '   ' })).rejects.toThrow(/1 a 100/)
    expect(searchApps).toHaveBeenCalledTimes(1)
  })

  it('open_folder devolve a frase conforme o tipo e envolve erro', async () => {
    const openFolder = vi.fn(async (path: string) => ({
      path,
      kind: path.endsWith('.txt') ? ('file' as const) : ('directory' as const)
    }))
    const entries = createActionToolEntries(env({ openFolder }))
    const entry = entries.find((item) => item.definition.name === 'open_folder')
    if (!entry) throw new Error('open_folder ausente')

    await expect(entry.handler({ path: 'C:\\Docs\\relatorio.txt' })).resolves.toEqual({
      path: 'C:\\Docs\\relatorio.txt',
      kind: 'file',
      message: 'Revelei o arquivo C:\\Docs\\relatorio.txt no Explorer.'
    })
    await expect(entry.handler({ path: 'C:\\Docs' })).resolves.toEqual({
      path: 'C:\\Docs',
      kind: 'directory',
      message: 'Abri a pasta C:\\Docs no Explorer.'
    })

    const failing = createActionToolEntries(
      env({
        openFolder: async () => {
          throw new Error('Fora das raízes permitidas')
        }
      })
    )
    const failingEntry = failing.find((item) => item.definition.name === 'open_folder')
    if (!failingEntry) throw new Error('open_folder ausente')

    await expect(failingEntry.handler({ path: 'C:\\Windows' })).rejects.toThrow(
      /^Não consegui abrir a pasta: Fora das raízes permitidas/
    )
  })

  it('close_process devolve a frase com o nome do processo fechado', async () => {
    const processes = {
      list: vi.fn(async () => [
        { name: 'Insomnia.exe', pid: 50, sessionName: 'Console', memKB: 900 }
      ]),
      close: vi.fn(async () => ({ ok: true as const, pid: 50, forced: false }))
    }
    const entries = createActionToolEntries(env({ processes }))
    const entry = entries.find((item) => item.definition.name === 'close_process')
    if (!entry) throw new Error('close_process ausente')

    await expect(entry.handler({ pid: 50 })).resolves.toEqual({
      ok: true,
      pid: 50,
      forced: false,
      message: 'Fechei o Insomnia.exe.'
    })
  })

  it('close_process em falha devolve frase amigável', async () => {
    const processes = {
      list: vi.fn(async () => [
        { name: 'Insomnia.exe', pid: 50, sessionName: 'Console', memKB: 900 }
      ]),
      close: vi.fn(async () => ({
        ok: false as const,
        pid: 50,
        reason: 'failed' as const,
        error: 'acesso negado',
        canForce: true
      }))
    }
    const entries = createActionToolEntries(env({ processes }))
    const entry = entries.find((item) => item.definition.name === 'close_process')
    if (!entry) throw new Error('close_process ausente')

    await expect(entry.handler({ pid: 50 })).rejects.toThrow(
      /^Não consegui fechar Insomnia\.exe: acesso negado/
    )
  })

  it('write_file devolve a frase amigável e envolve erro do módulo', async () => {
    const writeFile = vi.fn(async () => ({
      path: 'C:\\Users\\Ana\\Documents\\nota.txt',
      bytes: 2
    }))
    const entries = createActionToolEntries(env({ writeFile }))
    const entry = entries.find((item) => item.definition.name === 'write_file')
    if (!entry) throw new Error('write_file ausente')

    await expect(
      entry.handler({ path: 'C:\\Users\\Ana\\Documents\\nota.txt', content: 'oi' })
    ).resolves.toEqual({
      path: 'C:\\Users\\Ana\\Documents\\nota.txt',
      bytes: 2,
      message: 'Criei o arquivo C:\\Users\\Ana\\Documents\\nota.txt.'
    })
    expect(writeFile).toHaveBeenCalledWith({
      path: 'C:\\Users\\Ana\\Documents\\nota.txt',
      content: 'oi'
    })

    const failing = createActionToolEntries(
      env({
        writeFile: async () => {
          throw new Error('O arquivo já existe')
        }
      })
    )
    const failingEntry = failing.find((item) => item.definition.name === 'write_file')
    if (!failingEntry) throw new Error('write_file ausente')

    await expect(failingEntry.handler({ path: 'C:\\x.txt', content: 'oi' })).rejects.toThrow(
      /^Não consegui criar o arquivo: O arquivo já existe/
    )
  })

  it('list_directory repassa o caminho e envolve erro amigável', async () => {
    const listDirectory = vi.fn(async () => ({ path: 'C:\\Docs', entries: [], truncated: false }))
    const entries = createActionToolEntries(env({ listDirectory }))
    const entry = entries.find((item) => item.definition.name === 'list_directory')
    if (!entry) throw new Error('list_directory ausente')

    await expect(entry.handler({ path: 'C:\\Docs' })).resolves.toEqual({
      path: 'C:\\Docs',
      entries: [],
      truncated: false
    })
    expect(listDirectory).toHaveBeenCalledWith({ path: 'C:\\Docs' })
  })

  it('invoke_element recusa papel inválido antes de chamar a UIA', async () => {
    const fake = env()
    const entries = createActionToolEntries(fake)
    const invoke = entries.find((entry) => entry.definition.name === 'invoke_element')
    if (!invoke) throw new Error('invoke_element ausente')

    await expect(invoke.handler({ name: 'Salvar', role: 'coordenada' })).rejects.toThrow(/role/)
    expect(fake.uia.invokeElement).not.toHaveBeenCalled()
  })

  it('hub_status repassa o diagnóstico do Hub sem efeito colateral', async () => {
    const hubStatus = vi.fn(async () => ({
      version: '1.3.1',
      dataPath: '%APPDATA%\\kolnd-hub',
      firstRunComplete: true,
      running: { absolem: true, kloudGames: false },
      processCounts: { absolem: 1, kloudGames: 0 }
    }))
    const entries = createActionToolEntries(env({ hubStatus }))
    const entry = entries.find((item) => item.definition.name === 'hub_status')
    if (!entry) throw new Error('hub_status ausente')

    await expect(entry.handler({})).resolves.toEqual({
      version: '1.3.1',
      dataPath: '%APPDATA%\\kolnd-hub',
      firstRunComplete: true,
      running: { absolem: true, kloudGames: false },
      processCounts: { absolem: 1, kloudGames: 0 }
    })
    expect(hubStatus).toHaveBeenCalledTimes(1)
  })

  it('read_hub_logs usa 50 linhas por padrão e valida o limite antes do env', async () => {
    const readHubLogs = vi.fn(async () => ({
      path: '%APPDATA%\\kolnd-hub\\logs\\kolnd-hub.log',
      lines: ['linha'],
      count: 1,
      truncated: false,
      maxLines: 50,
      maxBytes: 64 * 1024
    }))
    const entries = createActionToolEntries(env({ readHubLogs }))
    const entry = entries.find((item) => item.definition.name === 'read_hub_logs')
    if (!entry) throw new Error('read_hub_logs ausente')

    await expect(entry.handler({})).resolves.toMatchObject({ lines: ['linha'], maxLines: 50 })
    expect(readHubLogs).toHaveBeenLastCalledWith({})

    await entry.handler({ lines: 200 })
    expect(readHubLogs).toHaveBeenLastCalledWith({ lines: 200 })

    await expect(entry.handler({ lines: 0 })).rejects.toThrow(/1 a 200/)
    await expect(entry.handler({ lines: 201 })).rejects.toThrow(/1 a 200/)
    await expect(entry.handler({ lines: 2.5 })).rejects.toThrow(/1 a 200/)
    expect(readHubLogs).toHaveBeenCalledTimes(2)
  })

  it('read_hub_logs envolve erro do módulo em linguagem amigável', async () => {
    const entries = createActionToolEntries(
      env({
        readHubLogs: async () => {
          throw new Error('O log do Hub ainda não existe.')
        }
      })
    )
    const entry = entries.find((item) => item.definition.name === 'read_hub_logs')
    if (!entry) throw new Error('read_hub_logs ausente')

    await expect(entry.handler({})).rejects.toThrow(
      /^Não consegui ler os logs do Hub: O log do Hub ainda não existe/
    )
  })

  it('read_hub_config devolve o resumo e envolve erro do módulo', async () => {
    const summary = {
      path: '%APPDATA%\\kolnd-hub\\config.json',
      appCount: 1,
      apps: [{ id: 'kloud', name: 'Kloud Games' }],
      gameCount: 2,
      collectionCount: 0,
      benchmarkCount: 0,
      sections: [{ title: 'Favoritos' }],
      preferences: { notifyOnCrash: true }
    }
    const readHubConfig = vi.fn(async () => summary)
    const entries = createActionToolEntries(env({ readHubConfig }))
    const entry = entries.find((item) => item.definition.name === 'read_hub_config')
    if (!entry) throw new Error('read_hub_config ausente')

    await expect(entry.handler({})).resolves.toEqual(summary)

    const failing = createActionToolEntries(
      env({
        readHubConfig: async () => {
          throw new Error('O config.json do Hub não é um JSON válido.')
        }
      })
    )
    const failingEntry = failing.find((item) => item.definition.name === 'read_hub_config')
    if (!failingEntry) throw new Error('read_hub_config ausente')
    await expect(failingEntry.handler({})).rejects.toThrow(
      /^Não consegui ler a configuração do Hub: O config.json do Hub não é um JSON válido/
    )
  })

  it('get_system_info devolve o retrato do env', async () => {
    const getSystemInfo = vi.fn(async () => ({
      os: { platform: 'win32', release: '10.0.26100', arch: 'x64', hostname: 'PC-KOLND' },
      cpu: { model: 'AMD Ryzen 7', cores: 16, speedMHz: 3_600 },
      memory: { totalBytes: 32, freeBytes: 12, usedBytes: 20 },
      uptimeSeconds: 3_600,
      disks: [{ mount: 'C:\\', totalBytes: 100, freeBytes: 40 }],
      gpu: ['NVIDIA GeForce RTX 4060']
    }))
    const entries = createActionToolEntries(env({ getSystemInfo }))
    const entry = entries.find((item) => item.definition.name === 'get_system_info')
    if (!entry) throw new Error('get_system_info ausente')

    await expect(entry.handler({})).resolves.toMatchObject({
      os: { hostname: 'PC-KOLND' },
      gpu: ['NVIDIA GeForce RTX 4060']
    })
    expect(getSystemInfo).toHaveBeenCalledTimes(1)
  })

  it('network_diagnose valida o alvo antes do env e repassa portas permitidas', async () => {
    const diagnoseNetwork = vi.fn(
      async ({ target, ports }: { target: string; ports?: number[] }) => ({
        target,
        tcp: (ports ?? [47984, 47989, 48010]).map((port) => ({ port, open: port === 47984 })),
        openPorts: [47984],
        ping: { responded: true },
        summary: `Alvo ${target}.`
      })
    )
    const entries = createActionToolEntries(env({ diagnoseNetwork }))
    const entry = entries.find((item) => item.definition.name === 'network_diagnose')
    if (!entry) throw new Error('network_diagnose ausente')

    await expect(entry.handler({ target: ' 192.168.1.10 ' })).resolves.toMatchObject({
      target: '192.168.1.10',
      openPorts: [47984]
    })
    expect(diagnoseNetwork).toHaveBeenLastCalledWith({ target: '192.168.1.10' })

    await entry.handler({ target: 'meu-pc.local', ports: [47984] })
    expect(diagnoseNetwork).toHaveBeenLastCalledWith({ target: 'meu-pc.local', ports: [47984] })

    await expect(entry.handler({ target: '   ' })).rejects.toThrow(/Informe um IP ou hostname/)
    await expect(entry.handler({ target: 'host', ports: '47984' })).rejects.toThrow(/lista/)
    expect(diagnoseNetwork).toHaveBeenCalledTimes(2)
  })

  it('network_diagnose envolve erro do módulo em linguagem amigável', async () => {
    const entries = createActionToolEntries(
      env({
        diagnoseNetwork: async () => {
          throw new Error('Alvo inválido: use um IPv4 ou hostname.')
        }
      })
    )
    const entry = entries.find((item) => item.definition.name === 'network_diagnose')
    if (!entry) throw new Error('network_diagnose ausente')

    await expect(entry.handler({ target: 'host -t' })).rejects.toThrow(
      /^Não consegui diagnosticar a rede: Alvo inválido/
    )
  })

  it('list_windows devolve a lista do env', async () => {
    const listWindows = vi.fn(async () => [{ pid: 7, title: 'Editor' }])
    const entries = createActionToolEntries(env({ listWindows }))
    const entry = entries.find((item) => item.definition.name === 'list_windows')
    if (!entry) throw new Error('list_windows ausente')

    await expect(entry.handler({})).resolves.toEqual({
      windows: [{ pid: 7, title: 'Editor' }]
    })
    expect(listWindows).toHaveBeenCalledTimes(1)
  })

  it('focus_window exige PID ou título e repassa ao env', async () => {
    const focusWindow = vi.fn(async () => ({ ok: true as const, pid: 7 }))
    const entries = createActionToolEntries(env({ focusWindow }))
    const entry = entries.find((item) => item.definition.name === 'focus_window')
    if (!entry) throw new Error('focus_window ausente')

    await expect(entry.handler({})).rejects.toThrow(/PID ou o título/)
    expect(focusWindow).not.toHaveBeenCalled()

    await expect(entry.handler({ pid: 7 })).resolves.toEqual({
      ok: true,
      pid: 7,
      message: 'Trouxe a janela para frente.'
    })
    expect(focusWindow).toHaveBeenCalledWith({ pid: 7 })
  })

  it('focus_window em falha do módulo devolve erro amigável', async () => {
    const entries = createActionToolEntries(
      env({
        focusWindow: async () => ({
          ok: false as const,
          reason: 'notfound' as const,
          error: 'Não encontrei uma janela com esse PID/título.'
        })
      })
    )
    const entry = entries.find((item) => item.definition.name === 'focus_window')
    if (!entry) throw new Error('focus_window ausente')

    await expect(entry.handler({ title: 'X' })).rejects.toThrow(/Não encontrei uma janela/)
  })

  it('clipboard_read e clipboard_write propagam limites e frase', async () => {
    const readClipboard = vi.fn(async () => ({ text: 'oi', chars: 2, truncated: false }))
    const writeClipboard = vi.fn(async (text: string) => ({ chars: text.length }))
    const entries = createActionToolEntries(env({ readClipboard, writeClipboard }))

    const readEntry = entries.find((item) => item.definition.name === 'clipboard_read')
    if (!readEntry) throw new Error('clipboard_read ausente')
    await expect(readEntry.handler({})).resolves.toEqual({
      text: 'oi',
      chars: 2,
      truncated: false
    })

    const writeEntry = entries.find((item) => item.definition.name === 'clipboard_write')
    if (!writeEntry) throw new Error('clipboard_write ausente')
    await expect(writeEntry.handler({ text: 'copiar' })).resolves.toEqual({
      chars: 6,
      message: 'Copiei o texto para a área de transferência.'
    })
    await expect(writeEntry.handler({ text: 123 })).rejects.toThrow(/precisa ser string/)
    expect(writeClipboard).toHaveBeenCalledTimes(1)
  })

  it('media_control valida o enum antes de chamar o env', async () => {
    const mediaControl = vi.fn(async () => ({ action: 'next' as const }))
    const entries = createActionToolEntries(env({ mediaControl }))
    const entry = entries.find((item) => item.definition.name === 'media_control')
    if (!entry) throw new Error('media_control ausente')

    await expect(entry.handler({ action: 'next' })).resolves.toEqual({
      action: 'next',
      message: 'Enviei o comando de mídia next.'
    })
    expect(mediaControl).toHaveBeenCalledWith('next')

    await expect(entry.handler({ action: 'mute' })).rejects.toThrow(/inválida/)
    expect(mediaControl).toHaveBeenCalledTimes(1)
  })
})
