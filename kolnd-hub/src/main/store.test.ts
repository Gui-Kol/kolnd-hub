import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HUD_DEFAULT_BACKGROUND_OPACITY, HUD_DEFAULT_ITEMS } from '../shared/hud'
import { defaultOrganizerState, type OrganizerTask } from '../shared/organizador'

/** Todos os itens ligados — default esperado em config nova/antiga. */
const HUD_ITEMS = { ...HUD_DEFAULT_ITEMS }
const HUD_BG = HUD_DEFAULT_BACKGROUND_OPACITY

type StoreMock = {
  get: ReturnType<typeof vi.fn>
  set: ReturnType<typeof vi.fn>
  delete: ReturnType<typeof vi.fn>
}

/**
 * electron-store é simulado. O `store` do store.ts é criado em nível de módulo
 * (durante a fase de import, antes do corpo deste teste rodar), então não
 * dá para referenciar uma `const` deste arquivo no construtor do Store simulado
 * (estaria na zona morta temporária). Usamos uma propriedade em globalThis,
 * criada dentro da factory de vi.mock (que roda na hora da import).
 */
vi.mock('electron-store', () => ({
  default: class {
    constructor(options?: unknown) {
      const g = globalThis as any
      // Guarda as opções (inclui `migrations`) para os testes da cadeia de migração.
      g.__kolndStoreOptions = options
      if (!g.__kolndStore) {
        g.__kolndStore = {
          get: vi.fn((_key: string, def: unknown) => def),
          set: vi.fn(),
          delete: vi.fn()
        }
      }
      return g.__kolndStore
    }
  }
}))
vi.mock('electron', () => ({
  app: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

// Import dinâmico: só é executado em beforeAll, depois de globalThis.__kolndStore existir.
let storeMod: typeof import('./store')

let getConfigSnapshot: typeof import('./store').getConfigSnapshot
let setApps: typeof import('./store').setApps
let setStartupImportance: typeof import('./store').setStartupImportance
let migrateFromLegacy: typeof import('./store').migrateFromLegacy
let getStoredGames: typeof import('./store').getStoredGames
let setStoredGames: typeof import('./store').setStoredGames
let getLaunchKloudOnStart: typeof import('./store').getLaunchKloudOnStart
let setLaunchKloudOnStart: typeof import('./store').setLaunchKloudOnStart
let getNotifyOnCrash: typeof import('./store').getNotifyOnCrash
let setNotifyOnCrash: typeof import('./store').setNotifyOnCrash
let getBigPicturePrefs: typeof import('./store').getBigPicturePrefs
let setBigPicturePrefs: typeof import('./store').setBigPicturePrefs
let normalizeAppConfig: typeof import('./store').normalizeAppConfig
let normalizeAppConfigs: typeof import('./store').normalizeAppConfigs
let normalizeStartupImportance: typeof import('./store').normalizeStartupImportance
let normalizeGame: typeof import('./store').normalizeGame
let normalizeGames: typeof import('./store').normalizeGames
let normalizeGameCollections: typeof import('./store').normalizeGameCollections
let normalizePlaytimeDays: typeof import('./store').normalizePlaytimeDays
let getGameCollections: typeof import('./store').getGameCollections
let setGameCollections: typeof import('./store').setGameCollections
let normalizeBenchmarkEntry: typeof import('./store').normalizeBenchmarkEntry
let normalizeBenchmarkGpuResult: typeof import('./store').normalizeBenchmarkGpuResult
let normalizeBenchmarkHistory: typeof import('./store').normalizeBenchmarkHistory
let getBenchmarkHistory: typeof import('./store').getBenchmarkHistory
let addBenchmarkEntry: typeof import('./store').addBenchmarkEntry
let clearBenchmarkHistory: typeof import('./store').clearBenchmarkHistory
let normalizeRamCleanupEntry: typeof import('./store').normalizeRamCleanupEntry
let normalizeRamCleanupHistory: typeof import('./store').normalizeRamCleanupHistory
let getRamCleanupHistory: typeof import('./store').getRamCleanupHistory
let setRamCleanupHistory: typeof import('./store').setRamCleanupHistory
let normalizeHudConfig: typeof import('./store').normalizeHudConfig
let getHudConfig: typeof import('./store').getHudConfig
let setHudShortcut: typeof import('./store').setHudShortcut
let setHudVisible: typeof import('./store').setHudVisible
let setHudSize: typeof import('./store').setHudSize
let setHudBackground: typeof import('./store').setHudBackground
let setHudItems: typeof import('./store').setHudItems
let getShortcutPrefs: typeof import('./store').getShortcutPrefs
let setShortcutBinding: typeof import('./store').setShortcutBinding
let getFocusModeConfig: typeof import('./store').getFocusModeConfig
let setFocusModeActive: typeof import('./store').setFocusModeActive
let setFocusAutoExit: typeof import('./store').setFocusAutoExit
let normalizeRemoteAccessPrefs: typeof import('./store').normalizeRemoteAccessPrefs
let getRemoteAccessPrefs: typeof import('./store').getRemoteAccessPrefs
let setRemotePublicIp: typeof import('./store').setRemotePublicIp
let getRemoteMode: typeof import('./store').getRemoteMode
let setRemoteMode: typeof import('./store').setRemoteMode
let getHwmonIntervalMs: typeof import('./store').getHwmonIntervalMs
let setHwmonIntervalMs: typeof import('./store').setHwmonIntervalMs
let getUsageLogPrefs: typeof import('./store').getUsageLogPrefs
let setUsageLogPrefs: typeof import('./store').setUsageLogPrefs
let normalizeUsageLogPrefs: typeof import('./store').normalizeUsageLogPrefs
let getRamAutoPrefs: typeof import('./store').getRamAutoPrefs
let setRamAutoPrefs: typeof import('./store').setRamAutoPrefs
let normalizeRamAutoPrefs: typeof import('./store').normalizeRamAutoPrefs
let getPowerShutdownAt: typeof import('./store').getPowerShutdownAt
let setPowerShutdownAt: typeof import('./store').setPowerShutdownAt
let normalizePowerPrefs: typeof import('./store').normalizePowerPrefs
let getGameSuspensionPrefs: typeof import('./store').getGameSuspensionPrefs
let setGameSuspensionPrefs: typeof import('./store').setGameSuspensionPrefs
let getChatPrefs: typeof import('./store').getChatPrefs
let setChatLastPath: typeof import('./store').setChatLastPath
let setChatAdBlock: typeof import('./store').setChatAdBlock
let setChatWhatsAppPrefs: typeof import('./store').setChatWhatsAppPrefs
let getSaudeHistory: typeof import('./store').getSaudeHistory
let appendSaudeHistorySample: typeof import('./store').appendSaudeHistorySample
let clearSaudeHistory: typeof import('./store').clearSaudeHistory
let getSaudeAlertas: typeof import('./store').getSaudeAlertas
let setSaudeAlertasPrefs: typeof import('./store').setSaudeAlertasPrefs
let setSaudeAlertasHabilitado: typeof import('./store').setSaudeAlertasHabilitado
let getOrganizador: typeof import('./store').getOrganizador
let setOrganizador: typeof import('./store').setOrganizador

beforeAll(async () => {
  storeMod = await import('./store')
  getConfigSnapshot = storeMod.getConfigSnapshot
  setApps = storeMod.setApps
  setStartupImportance = storeMod.setStartupImportance
  migrateFromLegacy = storeMod.migrateFromLegacy
  getStoredGames = storeMod.getStoredGames
  setStoredGames = storeMod.setStoredGames
  getLaunchKloudOnStart = storeMod.getLaunchKloudOnStart
  setLaunchKloudOnStart = storeMod.setLaunchKloudOnStart
  getNotifyOnCrash = storeMod.getNotifyOnCrash
  setNotifyOnCrash = storeMod.setNotifyOnCrash
  getBigPicturePrefs = storeMod.getBigPicturePrefs
  setBigPicturePrefs = storeMod.setBigPicturePrefs
  normalizeAppConfig = storeMod.normalizeAppConfig
  normalizeAppConfigs = storeMod.normalizeAppConfigs
  normalizeStartupImportance = storeMod.normalizeStartupImportance
  normalizeGame = storeMod.normalizeGame
  normalizeGames = storeMod.normalizeGames
  normalizeGameCollections = storeMod.normalizeGameCollections
  normalizePlaytimeDays = storeMod.normalizePlaytimeDays
  getGameCollections = storeMod.getGameCollections
  setGameCollections = storeMod.setGameCollections
  normalizeBenchmarkEntry = storeMod.normalizeBenchmarkEntry
  normalizeBenchmarkGpuResult = storeMod.normalizeBenchmarkGpuResult
  normalizeBenchmarkHistory = storeMod.normalizeBenchmarkHistory
  getBenchmarkHistory = storeMod.getBenchmarkHistory
  addBenchmarkEntry = storeMod.addBenchmarkEntry
  clearBenchmarkHistory = storeMod.clearBenchmarkHistory
  normalizeRamCleanupEntry = storeMod.normalizeRamCleanupEntry
  normalizeRamCleanupHistory = storeMod.normalizeRamCleanupHistory
  getRamCleanupHistory = storeMod.getRamCleanupHistory
  setRamCleanupHistory = storeMod.setRamCleanupHistory
  normalizeHudConfig = storeMod.normalizeHudConfig
  getHudConfig = storeMod.getHudConfig
  setHudShortcut = storeMod.setHudShortcut
  setHudVisible = storeMod.setHudVisible
  setHudSize = storeMod.setHudSize
  setHudBackground = storeMod.setHudBackground
  setHudItems = storeMod.setHudItems
  getShortcutPrefs = storeMod.getShortcutPrefs
  setShortcutBinding = storeMod.setShortcutBinding
  getFocusModeConfig = storeMod.getFocusModeConfig
  setFocusModeActive = storeMod.setFocusModeActive
  setFocusAutoExit = storeMod.setFocusAutoExit
  normalizeRemoteAccessPrefs = storeMod.normalizeRemoteAccessPrefs
  getRemoteAccessPrefs = storeMod.getRemoteAccessPrefs
  setRemotePublicIp = storeMod.setRemotePublicIp
  getRemoteMode = storeMod.getRemoteMode
  setRemoteMode = storeMod.setRemoteMode
  getHwmonIntervalMs = storeMod.getHwmonIntervalMs
  setHwmonIntervalMs = storeMod.setHwmonIntervalMs
  getUsageLogPrefs = storeMod.getUsageLogPrefs
  setUsageLogPrefs = storeMod.setUsageLogPrefs
  normalizeUsageLogPrefs = storeMod.normalizeUsageLogPrefs
  getRamAutoPrefs = storeMod.getRamAutoPrefs
  setRamAutoPrefs = storeMod.setRamAutoPrefs
  normalizeRamAutoPrefs = storeMod.normalizeRamAutoPrefs
  getPowerShutdownAt = storeMod.getPowerShutdownAt
  setPowerShutdownAt = storeMod.setPowerShutdownAt
  normalizePowerPrefs = storeMod.normalizePowerPrefs
  getGameSuspensionPrefs = storeMod.getGameSuspensionPrefs
  setGameSuspensionPrefs = storeMod.setGameSuspensionPrefs
  getChatPrefs = storeMod.getChatPrefs
  setChatLastPath = storeMod.setChatLastPath
  setChatAdBlock = storeMod.setChatAdBlock
  setChatWhatsAppPrefs = storeMod.setChatWhatsAppPrefs
  getSaudeHistory = storeMod.getSaudeHistory
  appendSaudeHistorySample = storeMod.appendSaudeHistorySample
  clearSaudeHistory = storeMod.clearSaudeHistory
  getSaudeAlertas = storeMod.getSaudeAlertas
  setSaudeAlertasPrefs = storeMod.setSaudeAlertasPrefs
  setSaudeAlertasHabilitado = storeMod.setSaudeAlertasHabilitado
  getOrganizador = storeMod.getOrganizador
  setOrganizador = storeMod.setOrganizador
})

const holder = (): StoreMock => (globalThis as any).__kolndStore

beforeEach(() => {
  vi.restoreAllMocks()
  const h = holder()
  h.get.mockImplementation((_key: string, def: unknown) => def)
  h.set.mockClear()
  h.delete.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

import type { StoredAppConfig, StoredGame } from './store'

// ── normalizeAppConfig ──────────────────────────────────────────

describe('normalizeAppConfig', () => {
  it('entrada válida é normalizada com defaults', () => {
    const out = normalizeAppConfig({
      id: '  meu-app ',
      command: 'app.exe',
      cwd: 'C:\\app',
      category: 'ai',
      tags: ['a', 123, 'b'],
      name: '',
      description: 123 as unknown as string
    }) as StoredAppConfig
    expect(out.id).toBe('meu-app')
    expect(out.name).toBe('meu-app')
    expect(out.description).toBe('')
    expect(out.category).toBe('ai')
    expect(out.tags).toEqual(['a', 'b'])
    expect(out.icon).toBe('📦')
    expect(out.command).toBe('app.exe')
    expect(out.cwd).toBe('C:\\app')
  })

  it('sem id ou command → null', () => {
    expect(normalizeAppConfig({ command: 'x.exe' })).toBeNull()
    expect(normalizeAppConfig({ id: 'x' })).toBeNull()
    expect(normalizeAppConfig(null)).toBeNull()
    expect(normalizeAppConfig('texto')).toBeNull()
  })

  it('categoria inválida vira "dev"', () => {
    const out = normalizeAppConfig({
      id: 'x',
      command: 'x.exe',
      category: 'invalido' as never
    }) as StoredAppConfig
    expect(out.category).toBe('dev')
  })

  it('categoria de tabela personalizada (custom-…) é preservada', () => {
    const out = normalizeAppConfig({
      id: 'x',
      command: 'x.exe',
      category: 'custom-video' as never
    }) as StoredAppConfig
    expect(out.category).toBe('custom-video')
  })

  it('url e useShell opcionais são preservados quando válidos', () => {
    const out = normalizeAppConfig({
      id: 'x',
      command: 'x.exe',
      url: 'https://example.com',
      useShell: false
    }) as StoredAppConfig
    expect(out.url).toBe('https://example.com')
    expect(out.useShell).toBe(false)
  })

  it('autoRestart opcional é preservado apenas quando booleano (06-6.4)', () => {
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', autoRestart: true }) as StoredAppConfig)
        .autoRestart
    ).toBe(true)
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', autoRestart: false }) as StoredAppConfig)
        .autoRestart
    ).toBe(false)
    // valor não-booleano é descartado (nunca vira truthy por acidente)
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', autoRestart: 'yes' }) as StoredAppConfig)
        .autoRestart
    ).toBeUndefined()
  })

  it('persistLogs opcional é preservado apenas quando booleano (05-5.7)', () => {
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', persistLogs: true }) as StoredAppConfig)
        .persistLogs
    ).toBe(true)
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', persistLogs: false }) as StoredAppConfig)
        .persistLogs
    ).toBe(false)
    // valor não-booleano é descartado (nunca vira truthy por acidente)
    expect(
      (normalizeAppConfig({ id: 'x', command: 'x.exe', persistLogs: 'yes' }) as StoredAppConfig)
        .persistLogs
    ).toBeUndefined()
  })
})

describe('normalizeAppConfigs', () => {
  it('não-array → []', () => {
    expect(normalizeAppConfigs(null)).toEqual([])
    expect(normalizeAppConfigs('x' as never)).toEqual([])
  })

  it('deduplica por id (primeira válida vence)', () => {
    const out = normalizeAppConfigs([
      { id: 'a', command: 'a.exe' },
      { id: 'a', command: 'b.exe' },
      { id: 'b', command: 'b.exe' },
      null,
      { command: 'sem-id.exe' }
    ])
    expect(out.map((a) => a.id)).toEqual(['a', 'b'])
  })
})

// ── normalizeStartupImportance ──────────────────────────────────

describe('normalizeStartupImportance', () => {
  it('filtra níveis inválidos e não-objetos', () => {
    expect(normalizeStartupImportance(null)).toEqual({})
    expect(normalizeStartupImportance([1] as never)).toEqual({})
    expect(normalizeStartupImportance({ a: 'critico', b: 'invalido', c: 42 })).toEqual({
      a: 'critico'
    })
    expect(normalizeStartupImportance({})).toEqual({})
  })
})

// ── normalizeGame / normalizeGames ─────────────────────────────

describe('normalizeGame', () => {
  it('jogo válido → normalizado', () => {
    const out = normalizeGame({
      id: 'g1',
      name: '  Jogo  ',
      exePath: 'C:\\Games\\g.exe',
      origin: 'steam',
      steamAppId: 123,
      iconPath: '',
      addedAt: ''
    }) as StoredGame
    expect(out.id).toBe('g1')
    expect(out.name).toBe('Jogo')
    expect(out.origin).toBe('steam')
    expect(out.steamAppId).toBe(123)
    expect(out.iconPath).toBeNull()
    expect(out.addedAt).toMatch(/\d{4}-\d{2}-\d{2}/)
  })

  it('campos obrigatórios ausentes → null; steamAppId inválido é ignorado', () => {
    expect(normalizeGame({ name: 'x', exePath: 'x.exe' })).toBeNull()
    expect(normalizeGame({ id: 'x', exePath: 'x.exe' })).toBeNull()
    expect(normalizeGame({ id: 'x', name: 'x' })).toBeNull()
    expect(normalizeGame(null)).toBeNull()
    const out = normalizeGame({
      id: 'x',
      name: 'x',
      exePath: 'x.exe',
      steamAppId: -5
    }) as StoredGame
    expect(out.steamAppId).toBeUndefined()
  })

  it('aceita as origens novas (epic/minecraft) e cai em custom quando inválida', () => {
    const epic = normalizeGame({
      id: 'e1',
      name: 'Epic',
      exePath: 'D:\\Epic\\e.exe',
      origin: 'epic'
    }) as StoredGame
    expect(epic.origin).toBe('epic')

    const minecraft = normalizeGame({
      id: 'm1',
      name: 'Minecraft',
      exePath: 'C:\\XboxGames\\Minecraft.exe',
      origin: 'minecraft'
    }) as StoredGame
    expect(minecraft.origin).toBe('minecraft')

    const invalid = normalizeGame({
      id: 'i1',
      name: 'Inválido',
      exePath: 'C:\\inv.exe',
      origin: 'playnite'
    }) as StoredGame
    expect(invalid.origin).toBe('custom')
  })
})

describe('normalizeGames', () => {
  it('não-array → []', () => {
    expect(normalizeGames(null)).toEqual([])
  })

  it('dedup por id, steamAppId e exePath (case-insensitive)', () => {
    const out = normalizeGames([
      { id: 'a', name: 'A', exePath: 'C:\\A\\a.exe', origin: 'custom' },
      { id: 'a', name: 'A2', exePath: 'C:\\A2\\a2.exe', origin: 'custom' },
      { id: 'b', name: 'B', exePath: 'C:\\B\\b.exe', origin: 'custom' },
      { id: 'c', name: 'C', exePath: 'C:\\C\\c.exe', origin: 'steam', steamAppId: 7 },
      { id: 'd', name: 'D', exePath: 'C:\\D\\d.exe', origin: 'steam', steamAppId: 7 }
    ])
    expect(out.map((g) => g.id)).toEqual(['a', 'b', 'c'])
  })
})

// ── Biblioteca: favoritos, coleções e tempo de jogo ────────────

describe('normalizeGame — campos novos da Biblioteca', () => {
  const base = { id: 'g1', name: 'Jogo', exePath: 'C:\\g.exe', origin: 'custom' }

  it('preserva favorite booleano e descarta outros tipos', () => {
    expect((normalizeGame({ ...base, favorite: true }) as StoredGame).favorite).toBe(true)
    expect((normalizeGame({ ...base, favorite: false }) as StoredGame).favorite).toBe(false)
    expect((normalizeGame({ ...base, favorite: 'sim' }) as StoredGame).favorite).toBeUndefined()
  })

  it('normaliza collections: trim, dedupe sem caixa, limite de 8 e nomes longos', () => {
    const out = normalizeGame({
      ...base,
      collections: ['  RPG ', 'rpg', '', 1, 'Ação']
    }) as StoredGame
    expect(out.collections).toEqual(['RPG', 'Ação'])

    const many = normalizeGame({
      ...base,
      collections: Array.from({ length: 12 }, (_, i) => `Coleção ${i}`)
    }) as StoredGame
    expect(many.collections).toHaveLength(8)

    const long = normalizeGame({ ...base, collections: ['x'.repeat(25)] }) as StoredGame
    expect(long.collections).toBeUndefined()
  })

  it('normaliza playtimeSeconds (inteiro ≥ 0)', () => {
    expect((normalizeGame({ ...base, playtimeSeconds: 90.7 }) as StoredGame).playtimeSeconds).toBe(
      90
    )
    expect(
      (normalizeGame({ ...base, playtimeSeconds: -1 }) as StoredGame).playtimeSeconds
    ).toBeUndefined()
    expect(
      (normalizeGame({ ...base, playtimeSeconds: Number.NaN }) as StoredGame).playtimeSeconds
    ).toBeUndefined()
  })

  it('normaliza playtimeDays: só datas válidas, valores positivos e 60 dias recentes', () => {
    const days: Record<string, number> = { '2026-01-01': 60, invalido: 3, '2026-01-02': -1 }
    for (let i = 0; i < 65; i += 1) {
      const day = String(i + 1).padStart(2, '0')
      days[`2025-12-${day}`] = 10
    }
    const out = normalizePlaytimeDays(days)
    expect(Object.keys(out)).toHaveLength(60)
    expect(out['2026-01-01']).toBe(60)
    expect(out['2026-01-02']).toBeUndefined()
    expect(out['invalido']).toBeUndefined()
    // Mantém os mais recentes: 2025-12-01 (o mais antigo) fica de fora.
    expect(out['2025-12-01']).toBeUndefined()
    expect(out['2025-12-31']).toBe(10)
  })

  it('lastPlayedAt inválido é descartado', () => {
    expect(
      (normalizeGame({ ...base, lastPlayedAt: '2026-01-01T00:00:00.000Z' }) as StoredGame)
        .lastPlayedAt
    ).toBe('2026-01-01T00:00:00.000Z')
    expect(
      (normalizeGame({ ...base, lastPlayedAt: 'ontem' }) as StoredGame).lastPlayedAt
    ).toBeUndefined()
  })
})

describe('gameCollections', () => {
  it('normaliza: trim, cap 30 e dedupe sem diferenciar caixa', () => {
    expect(normalizeGameCollections(null)).toEqual([])
    expect(normalizeGameCollections([' RPG ', 'rpg', '', 'Ação'])).toEqual(['RPG', 'Ação'])

    const many = normalizeGameCollections(Array.from({ length: 35 }, (_, i) => `Coleção ${i}`))
    expect(many).toHaveLength(30)
  })

  it('getGameCollections lê normalizado do store e setGameCollections persiste normalizado', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'gameCollections' ? ['  Favoritos ', 'favoritos', 'x'.repeat(30)] : def
    )
    expect(getGameCollections()).toEqual(['Favoritos'])

    expect(setGameCollections(['  A ', 'a', 'B'])).toEqual({ success: true })
    expect(h.set).toHaveBeenCalledWith('gameCollections', ['A', 'B'])
  })
})

// ── store-get/set wrappers (store simulado via globalThis holder) ──

describe('getConfigSnapshot', () => {
  it('store sem apps/importância → {apps: null, startupImportance: null}', () => {
    expect(getConfigSnapshot()).toEqual({ apps: null, startupImportance: null, sections: [] })
  })

  it('store com apps e importância → snapshot preenchido', () => {
    const h = holder()
    h.get.mockImplementation((key: string) => {
      if (key === 'apps')
        return [
          {
            id: 'a',
            command: 'a.exe',
            cwd: 'c',
            category: 'dev',
            name: 'A',
            description: '',
            icon: 'i',
            color: '#000',
            gradient: 'g',
            tags: []
          } as StoredAppConfig
        ]
      if (key === 'startupImportance') return { a: 'critico' }
      return undefined
    })
    const snap = getConfigSnapshot()
    expect(snap.apps?.length).toBe(1)
    expect(snap.startupImportance).toEqual({ a: 'critico' })
  })
})

describe('setApps / setStartupImportance', () => {
  it('setApps normaliza e grava (null → lista vazia salva sem lançar)', () => {
    const res = setApps(null)
    expect(res.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('apps', [])
    const res2 = setApps([{ id: 'a', command: 'a.exe', cwd: 'c' } as never])
    expect(res2.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('apps', expect.any(Array))
  })

  it('autoRestart sobrevive ao round-trip grava→lê→normaliza (06-6.4)', () => {
    const res = setApps([
      {
        id: 'a',
        command: 'a.exe',
        cwd: 'c',
        autoRestart: true
      } as never
    ])
    expect(res.success).toBe(true)
    // simula o que foi para o config.json
    const gravada = holder().set.mock.calls[0][1] as Array<Record<string, unknown>>
    expect(gravada[0].autoRestart).toBe(true)
    // relê como se viesse do disco (normalização na leitura/migração)
    const relida = normalizeAppConfigs(gravada)
    expect(relida[0].autoRestart).toBe(true)
  })

  it('persistLogs sobrevive ao round-trip grava→lê→normaliza (05-5.7)', () => {
    const res = setApps([
      {
        id: 'a',
        command: 'a.exe',
        cwd: 'c',
        persistLogs: true
      } as never
    ])
    expect(res.success).toBe(true)
    // simula o que foi para o config.json
    const gravada = holder().set.mock.calls[0][1] as Array<Record<string, unknown>>
    expect(gravada[0].persistLogs).toBe(true)
    // relê como se viesse do disco (normalização na leitura/migração)
    const relida = normalizeAppConfigs(gravada)
    expect(relida[0].persistLogs).toBe(true)
  })

  it('setStartupImportance normaliza e grava (null → mapa vazio salvo sem lançar)', () => {
    const res = setStartupImportance(null)
    expect(res.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('startupImportance', {})
    const res2 = setStartupImportance({ a: 'invalido' as never, b: 'critico' })
    expect(res2.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('startupImportance', { b: 'critico' })
  })
})

describe('migrateFromLegacy', () => {
  it('grava apenas as chaves enviadas', () => {
    const res = migrateFromLegacy({})
    expect(res.success).toBe(true)
    expect(holder().set).not.toHaveBeenCalled()
    const res2 = migrateFromLegacy({ apps: [{ id: 'a', command: 'a.exe', cwd: 'c' } as never] })
    expect(res2.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('apps', expect.any(Array))
  })
})

describe('getStoredGames / setStoredGames', () => {
  it('getStoredGames sempre normalizado; [] sem store', () => {
    expect(getStoredGames()).toEqual([])
    holder().get.mockImplementation(() => [
      { id: 'a', name: 'A', exePath: 'a.exe', origin: 'custom', addedAt: '2026' } as never
    ])
    expect(getStoredGames().length).toBe(1)
  })

  it('setStoredGames normaliza e grava (null → lista vazia salva sem lançar)', () => {
    const res = setStoredGames(null)
    expect(res.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('games', [])
    const res2 = setStoredGames([
      { id: 'a', name: 'A', exePath: 'a.exe', origin: 'custom' } as never
    ])
    expect(res2.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('games', expect.any(Array))
  })
})

describe('preferências (launchKloudOnStart / notifyOnCrash)', () => {
  it('getLaunchKloudOnStart default false', () => {
    expect(getLaunchKloudOnStart()).toBe(false)
    holder().get.mockImplementation(() => true)
    expect(getLaunchKloudOnStart()).toBe(true)
  })

  it('setLaunchKloudOnStart exige booleano', () => {
    expect(setLaunchKloudOnStart('sim' as never)).toEqual({
      success: false,
      error: 'Valor inválido para a preferência.'
    })
    const res = setLaunchKloudOnStart(true)
    expect(res.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('launchKloudOnStart', true)
  })

  it('getNotifyOnCrash default true (opt-out)', () => {
    expect(getNotifyOnCrash()).toBe(true)
    holder().get.mockImplementation(() => false)
    expect(getNotifyOnCrash()).toBe(false)
  })

  it('setNotifyOnCrash exige booleano e faz round-trip', () => {
    expect(setNotifyOnCrash('sim' as never)).toEqual({
      success: false,
      error: 'Valor inválido para a preferência.'
    })
    const res = setNotifyOnCrash(false)
    expect(res.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('notifyOnCrash', false)
    const res2 = setNotifyOnCrash(true)
    expect(res2.success).toBe(true)
    expect(holder().set).toHaveBeenCalledWith('notifyOnCrash', true)
  })
})

describe('Big Picture (bigPicture)', () => {
  const defaults = { monitorId: null, hudButton: 11, sounds: true }

  it('store vazio devolve o default do schema', () => {
    expect(getBigPicturePrefs()).toEqual(defaults)
    expect(holder().get).toHaveBeenCalledWith('bigPicture', defaults)
  })

  it('formato antigo `{ sounds: false }` preserva o som e preenche o resto', () => {
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'bigPicture' ? { sounds: false } : def
    )
    expect(getBigPicturePrefs()).toEqual({ monitorId: null, hudButton: 11, sounds: false })
  })

  it('monitor inválido cai em null e não derruba os outros campos', () => {
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'bigPicture' ? { monitorId: 'monitor-1', hudButton: 4, sounds: false } : def
    )
    expect(getBigPicturePrefs()).toEqual({ monitorId: null, hudButton: 4, sounds: false })
  })

  it('hudButton inválido volta ao default (16, -1, 1.5) e null desliga', () => {
    for (const hudButton of [16, -1, 1.5]) {
      holder().get.mockImplementation((key: string, def: unknown) =>
        key === 'bigPicture' ? { monitorId: '3', hudButton } : def
      )
      expect(getBigPicturePrefs().hudButton).toBe(11)
    }
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'bigPicture' ? { monitorId: '3', hudButton: null } : def
    )
    expect(getBigPicturePrefs().hudButton).toBeNull()
  })

  it('round-trip: grava normalizado e lê o mesmo objeto', () => {
    const h = holder()
    let saved: unknown = undefined
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'bigPicture' ? (saved ?? def) : def
    )
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'bigPicture') saved = value
    })

    expect(setBigPicturePrefs({ monitorId: '42', hudButton: 0, sounds: false })).toEqual({
      success: true,
      prefs: { monitorId: '42', hudButton: 0, sounds: false }
    })
    expect(h.set).toHaveBeenCalledWith('bigPicture', {
      monitorId: '42',
      hudButton: 0,
      sounds: false
    })
    expect(getBigPicturePrefs()).toEqual({ monitorId: '42', hudButton: 0, sounds: false })
  })

  it('setBigPicturePrefs aplica patch parcial sem apagar os outros campos', () => {
    const h = holder()
    let saved: unknown = { monitorId: '42', hudButton: 0, sounds: false }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'bigPicture' ? saved : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'bigPicture') saved = value
    })

    expect(setBigPicturePrefs({ hudButton: 7 })).toEqual({
      success: true,
      prefs: { monitorId: '42', hudButton: 7, sounds: false }
    })
    expect(saved).toEqual({ monitorId: '42', hudButton: 7, sounds: false })

    expect(setBigPicturePrefs({ sounds: false })).toEqual({
      success: true,
      prefs: { monitorId: '42', hudButton: 7, sounds: false }
    })

    expect(setBigPicturePrefs({ monitorId: null })).toEqual({
      success: true,
      prefs: { monitorId: null, hudButton: 7, sounds: false }
    })
    expect(saved).toEqual({ monitorId: null, hudButton: 7, sounds: false })
  })

  it('setBigPicturePrefs normaliza entrada inválida antes de gravar', () => {
    expect(setBigPicturePrefs(null)).toEqual({ success: true, prefs: defaults })
    expect(holder().set).toHaveBeenLastCalledWith('bigPicture', defaults)

    expect(setBigPicturePrefs({ monitorId: 'abc', hudButton: 99, sounds: 'sim' })).toEqual({
      success: true,
      prefs: defaults
    })
    expect(holder().set).toHaveBeenLastCalledWith('bigPicture', defaults)
  })

  it('schema do bigPicture tem default, tipos e additionalProperties', () => {
    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            bigPicture?: {
              type?: string
              default?: unknown
              additionalProperties?: boolean
              properties?: Record<string, unknown>
            }
          }
        }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.bigPicture?.type).toBe('object')
    expect(schema?.bigPicture?.default).toEqual(defaults)
    expect(schema?.bigPicture?.additionalProperties).toBe(true)
    expect(schema?.bigPicture?.properties).toEqual({
      monitorId: { type: ['string', 'null'] },
      hudButton: { type: ['number', 'null'] },
      sounds: { type: 'boolean' }
    })
  })
})

describe('registro de uso (usageLog)', () => {
  it('default ligado com 30 dias; normaliza enabled e retenção', () => {
    expect(getUsageLogPrefs()).toEqual({ enabled: true, retentionDays: 30 })

    holder().get.mockImplementation(() => ({ enabled: false, retentionDays: 7 }) as never)
    expect(getUsageLogPrefs()).toEqual({ enabled: false, retentionDays: 7 })

    expect(normalizeUsageLogPrefs({ enabled: 'sim', retentionDays: 12 })).toEqual({
      enabled: true,
      retentionDays: 30
    })
    expect(normalizeUsageLogPrefs({ enabled: false, retentionDays: 90 })).toEqual({
      enabled: false,
      retentionDays: 90
    })
  })

  it('setUsageLogPrefs valida o formato e só aceita retenção 7/30/90', () => {
    expect(setUsageLogPrefs(null)).toEqual({
      success: false,
      error: 'Preferências do registro de uso inválidas.'
    })
    expect(setUsageLogPrefs({ enabled: 'sim', retentionDays: 30 })).toEqual({
      success: false,
      error: 'Preferências do registro de uso inválidas: `enabled` deve ser booleano.'
    })
    expect(setUsageLogPrefs({ enabled: true, retentionDays: 15 })).toEqual({
      success: false,
      error: 'Retenção inválida: use 7, 30 ou 90 dias.'
    })
    expect(holder().set).not.toHaveBeenCalled()

    expect(setUsageLogPrefs({ enabled: false, retentionDays: 7 })).toEqual({ success: true })
    expect(holder().set).toHaveBeenCalledWith('usageLog', { enabled: false, retentionDays: 7 })
  })
})

describe('otimização automática de RAM (ramAuto)', () => {
  it('default desligado com 10 minutos; normaliza enabled e o intervalo', () => {
    expect(getRamAutoPrefs()).toEqual({ enabled: false, intervalMinutes: 10 })

    holder().get.mockImplementation(() => ({ enabled: true, intervalMinutes: 45 }) as never)
    expect(getRamAutoPrefs()).toEqual({ enabled: true, intervalMinutes: 45 })

    // `enabled` só conta como ligado quando é exatamente true.
    expect(normalizeRamAutoPrefs({ enabled: 'sim', intervalMinutes: 30 })).toEqual({
      enabled: false,
      intervalMinutes: 30
    })
    expect(normalizeRamAutoPrefs({ enabled: true, intervalMinutes: 0 })).toEqual({
      enabled: true,
      intervalMinutes: 1
    })
    expect(normalizeRamAutoPrefs({ enabled: true, intervalMinutes: 200 })).toEqual({
      enabled: true,
      intervalMinutes: 60
    })
    expect(normalizeRamAutoPrefs(null)).toEqual({ enabled: false, intervalMinutes: 10 })
  })

  it('setRamAutoPrefs valida o formato e grava o intervalo normalizado', () => {
    expect(setRamAutoPrefs(null)).toEqual({
      success: false,
      error: 'Preferências da otimização automática inválidas.'
    })
    expect(setRamAutoPrefs('10')).toEqual({
      success: false,
      error: 'Preferências da otimização automática inválidas.'
    })
    expect(setRamAutoPrefs({ intervalMinutes: 10 })).toEqual({
      success: false,
      error: 'Preferências da otimização automática inválidas: `enabled` deve ser booleano.'
    })
    expect(setRamAutoPrefs({ enabled: 'sim', intervalMinutes: 10 })).toEqual({
      success: false,
      error: 'Preferências da otimização automática inválidas: `enabled` deve ser booleano.'
    })
    expect(holder().set).not.toHaveBeenCalled()

    expect(setRamAutoPrefs({ enabled: true, intervalMinutes: 10.6 })).toEqual({ success: true })
    expect(holder().set).toHaveBeenCalledWith('ramAuto', { enabled: true, intervalMinutes: 11 })
  })
})

describe('suspensão durante o jogo (gameSuspension)', () => {
  it('default desligado e sem aviso; store sem a chave usa o default do schema', () => {
    expect(getGameSuspensionPrefs()).toEqual({ enabled: false, notifyOnEnter: false })
    expect(holder().get).toHaveBeenCalledWith('gameSuspension', {
      enabled: false,
      notifyOnEnter: false
    })

    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            gameSuspension?: {
              default?: unknown
              required?: unknown
              additionalProperties?: unknown
            }
          }
        }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.gameSuspension?.default).toEqual({ enabled: false, notifyOnEnter: false })
    // Sem required/additionalProperties: config editado à mão não invalida o arquivo.
    expect(schema?.gameSuspension?.required).toBeUndefined()
    expect(schema?.gameSuspension?.additionalProperties).toBeUndefined()
  })

  it('leitura indisponível cai no default sem lançar', () => {
    holder().get.mockImplementation(() => {
      throw new Error('store fora')
    })
    expect(getGameSuspensionPrefs()).toEqual({ enabled: false, notifyOnEnter: false })
  })

  it('normaliza lixo e grava com os dois booleanos', () => {
    holder().get.mockImplementation(
      () => ({ enabled: 'sim', notifyOnEnter: true, extra: 1 }) as never
    )
    expect(getGameSuspensionPrefs()).toEqual({ enabled: false, notifyOnEnter: true })

    expect(setGameSuspensionPrefs(null)).toEqual({
      success: false,
      error: 'Preferências da suspensão inválidas.'
    })
    expect(setGameSuspensionPrefs({ enabled: true })).toEqual({
      success: false,
      error: 'Preferências da suspensão inválidas: use `enabled` e `notifyOnEnter` booleanos.'
    })
    expect(setGameSuspensionPrefs({ enabled: true, notifyOnEnter: 'sim' })).toEqual({
      success: false,
      error: 'Preferências da suspensão inválidas: use `enabled` e `notifyOnEnter` booleanos.'
    })
    expect(holder().set).not.toHaveBeenCalled()

    expect(setGameSuspensionPrefs({ enabled: true, notifyOnEnter: false })).toEqual({
      success: true
    })
    expect(holder().set).toHaveBeenCalledWith('gameSuspension', {
      enabled: true,
      notifyOnEnter: false
    })
  })
})

describe('desligamento programado (power)', () => {
  it('store sem a chave devolve null e usa o default do schema', () => {
    expect(getPowerShutdownAt()).toBeNull()
    expect(holder().get).toHaveBeenCalledWith('power', { shutdownAt: null })

    const schema = (
      globalThis as {
        __kolndStoreOptions?: { schema?: { power?: { default?: unknown } } }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.power?.default).toEqual({ shutdownAt: null })
  })

  it('normaliza o valor lido do disco (lixo, fração, negativo e não finito → null)', () => {
    const h = holder()
    expect(normalizePowerPrefs({ shutdownAt: 1_800_000_000_000 })).toEqual({
      shutdownAt: 1_800_000_000_000
    })
    expect(normalizePowerPrefs(null)).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs('texto')).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs({ shutdownAt: '123' })).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs({ shutdownAt: 1.5 })).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs({ shutdownAt: -1 })).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs({ shutdownAt: 0 })).toEqual({ shutdownAt: null })
    expect(normalizePowerPrefs({ shutdownAt: Number.POSITIVE_INFINITY })).toEqual({
      shutdownAt: null
    })

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'power' ? { shutdownAt: 'amanhã' } : def
    )
    expect(getPowerShutdownAt()).toBeNull()
  })

  it('round-trip: grava a deadline, lê de volta e limpa com null', () => {
    const h = holder()
    let saved: unknown = { shutdownAt: null }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'power' ? saved : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'power') saved = value
    })

    expect(getPowerShutdownAt()).toBeNull()
    expect(setPowerShutdownAt(1_800_000_000_000)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('power', { shutdownAt: 1_800_000_000_000 })
    expect(getPowerShutdownAt()).toBe(1_800_000_000_000)

    expect(setPowerShutdownAt(null)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('power', { shutdownAt: null })
    expect(getPowerShutdownAt()).toBeNull()
  })

  it('entrada inválida grava null e reporta falha sem lançar', () => {
    const h = holder()
    const invalid = { success: false, error: 'Horário de desligamento inválido.' }
    expect(setPowerShutdownAt('amanhã')).toEqual(invalid)
    expect(h.set).toHaveBeenLastCalledWith('power', { shutdownAt: null })
    expect(setPowerShutdownAt(1.5)).toEqual(invalid)
    expect(setPowerShutdownAt(Number.NaN)).toEqual(invalid)
    expect(setPowerShutdownAt(undefined)).toEqual(invalid)
  })
})

// ── Chat (chatPrefs) ────────────────────────────────────────────

describe('preferências do Chat (chatPrefs)', () => {
  it('instalação antiga (sem adBlock) abre com adBlock ligado', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'chatPrefs' ? { lastPath: '/groups' } : def
    )
    expect(getChatPrefs()).toEqual({
      lastPath: '/groups',
      adBlock: true,
      whatsapp: { enabled: false, sound: true, muted: false }
    })
  })

  it('adBlock só desliga com false explícito; lixo mantém ligado', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'chatPrefs' ? { lastPath: '', adBlock: false } : def
    )
    expect(getChatPrefs().adBlock).toBe(false)

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'chatPrefs' ? { lastPath: '', adBlock: 'não' } : def
    )
    expect(getChatPrefs().adBlock).toBe(true)
  })

  it('schema tem adBlock booleano e default ligado', () => {
    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: { chatPrefs?: { default?: unknown; properties?: { adBlock?: unknown } } }
        }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.chatPrefs?.default).toEqual({
      lastPath: '',
      adBlock: true,
      whatsapp: { enabled: false, sound: true, muted: false }
    })
    expect(schema?.chatPrefs?.properties?.adBlock).toEqual({ type: 'boolean' })
    expect(
      (schema?.chatPrefs?.properties as { whatsapp?: { default?: unknown } } | undefined)?.whatsapp
        ?.default
    ).toEqual({ enabled: false, sound: true, muted: false })
  })

  it('setChatAdBlock preserva o lastPath e grava só o booleano', () => {
    const h = holder()
    let saved: unknown = { lastPath: '/rooms/42', adBlock: true }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'chatPrefs' ? saved : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'chatPrefs') saved = value
    })

    expect(setChatAdBlock(false)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('chatPrefs', {
      lastPath: '/rooms/42',
      adBlock: false,
      whatsapp: { enabled: false, sound: true, muted: false }
    })
    expect(getChatPrefs()).toEqual({
      lastPath: '/rooms/42',
      adBlock: false,
      whatsapp: { enabled: false, sound: true, muted: false }
    })

    expect(setChatAdBlock('sim')).toEqual({
      success: false,
      error: 'Valor inválido para o bloqueador de anúncios.'
    })
  })

  it('setChatLastPath preserva o adBlock já desligado', () => {
    const h = holder()
    let saved: unknown = { lastPath: '', adBlock: false }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'chatPrefs' ? saved : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'chatPrefs') saved = value
    })

    expect(setChatLastPath('/rooms/7?token=abc#x')).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('chatPrefs', {
      lastPath: '/rooms/7',
      adBlock: false,
      whatsapp: { enabled: false, sound: true, muted: false }
    })
  })

  it('setChatWhatsAppPrefs grava patch parcial preservando lastPath/adBlock', () => {
    const h = holder()
    let saved: unknown = { lastPath: '/rooms/9', adBlock: false }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'chatPrefs' ? saved : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'chatPrefs') saved = value
    })

    expect(setChatWhatsAppPrefs({ enabled: true })).toEqual({ success: true })
    expect(getChatPrefs().whatsapp).toEqual({ enabled: true, sound: true, muted: false })
    expect(getChatPrefs().lastPath).toBe('/rooms/9')
    expect(getChatPrefs().adBlock).toBe(false)

    expect(setChatWhatsAppPrefs({ sound: false, muted: true })).toEqual({ success: true })
    expect(getChatPrefs().whatsapp).toEqual({ enabled: true, sound: false, muted: true })
  })

  it('setChatWhatsAppPrefs recusa vazio, chave extra, tipo errado e store nulo', () => {
    const h = holder()
    h.set.mockClear()
    const invalid = { success: false, error: 'Preferências do WhatsApp inválidas.' }
    expect(setChatWhatsAppPrefs({})).toEqual(invalid)
    expect(setChatWhatsAppPrefs({ enabled: true, extra: true })).toEqual(invalid)
    expect(setChatWhatsAppPrefs({ sound: 'não' })).toEqual(invalid)
    expect(setChatWhatsAppPrefs(null)).toEqual(invalid)
    expect(setChatWhatsAppPrefs([])).toEqual(invalid)
    expect(h.set).not.toHaveBeenCalled()
  })

  it('normaliza whatsapp corrompido na leitura sem derrubar o app', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'chatPrefs'
        ? { lastPath: '/groups', adBlock: true, whatsapp: { enabled: 'sim', muted: 1 } }
        : def
    )
    expect(getChatPrefs().whatsapp).toEqual({ enabled: false, sound: true, muted: false })

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'chatPrefs'
        ? { lastPath: '/groups', adBlock: true, whatsapp: { sound: false, extra: 1 } }
        : def
    )
    expect(getChatPrefs().whatsapp).toEqual({ enabled: false, sound: false, muted: false })
  })
})

// ── config.json corrompido / fallbacks de erro ─────────────────

describe('config.json corrompido (leitura lançando)', () => {
  it('get* caem para defaults sem lançar; set reescreve válido depois', () => {
    const h = holder()
    h.get.mockImplementation(() => {
      throw new Error('Unexpected token } in JSON at position 42')
    })
    // Nenhuma exceção pode vazar para o consumidor:
    expect(getConfigSnapshot()).toEqual({ apps: null, startupImportance: null, sections: [] })
    expect(getStoredGames()).toEqual([])
    expect(getLaunchKloudOnStart()).toBe(false)
    expect(getNotifyOnCrash()).toBe(true)
    expect(getHudConfig()).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })

    // Recuperação: a leitura volta a funcionar e o set reescreve um config válido.
    h.get.mockImplementation((_key: string, def: unknown) => def)
    const res = setApps([{ id: 'a', command: 'a.exe', cwd: 'c' } as never])
    expect(res.success).toBe(true)
    expect(h.set).toHaveBeenCalledWith('apps', expect.any(Array))
  })

  it('get* com JSON `null` literal no arquivo não degenera (fallbacks seguros)', () => {
    // Arquivo com `null` literal: store.get('apps', []) devolve null →
    // `apps.length` lançaria, mas cai no catch de getConfigSnapshot → defaults.
    holder().get.mockImplementation(() => null)
    expect(getConfigSnapshot()).toEqual({ apps: null, startupImportance: null, sections: [] })
    expect(getStoredGames()).toEqual([])
    expect(getLaunchKloudOnStart()).toBe(false)
    expect(getNotifyOnCrash()).toBe(true)
    expect(getHudConfig()).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('set* com disco/escritura falhando → { success: false }, sem exceção crua', () => {
    const h = holder()
    h.set.mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    h.delete.mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    expect(setApps([{ id: 'a', command: 'a.exe', cwd: 'c' } as never]).success).toBe(false)
    expect(setStartupImportance({ a: 'critico' }).success).toBe(false)
    expect(setStoredGames(null).success).toBe(false)
    expect(setLaunchKloudOnStart(true).success).toBe(false)
    expect(setNotifyOnCrash(true).success).toBe(false)
    expect(setHudShortcut('Control+Alt+K').success).toBe(false)
    expect(setHudVisible(true).success).toBe(false)
    expect(migrateFromLegacy({ apps: [] }).success).toBe(false)
  })
})

// ── migrações de schema (cadeia 1.0.0 → 1.14.0) ─────────────────

describe('migrações de schema (cadeia 1.0.0 → 1.14.0)', () => {
  type FakeStore = {
    data: Record<string, unknown>
    get: (key: string, def?: unknown) => unknown
    set: (key: string, value: unknown) => void
    delete: (key: string) => void
  }

  const makeFakeStore = (data: Record<string, unknown>): FakeStore => ({
    data,
    get: (key: string, def?: unknown) => (key in data ? data[key] : def),
    set: (key: string, value: unknown) => {
      data[key] = value
    },
    delete: (key: string) => {
      delete data[key]
    }
  })

  // As migrations são capturadas do mock do electron-store (opções passadas ao construtor).
  const migrationsOf = (): Record<string, (s: FakeStore) => void> => {
    const migrations = (globalThis as { __kolndStoreOptions?: { migrations?: unknown } })
      .__kolndStoreOptions?.migrations
    if (!migrations || typeof migrations !== 'object') {
      throw new Error('migrations não capturadas do construtor do Store')
    }
    return migrations as Record<string, (s: FakeStore) => void>
  }

  const runChain = (s: FakeStore): void => {
    for (const version of [
      '1.0.0',
      '1.1.0',
      '1.2.0',
      '1.3.0',
      '1.4.0',
      '1.5.0',
      '1.6.0',
      '1.7.0',
      '1.8.0',
      '1.9.0',
      '1.10.0',
      '1.11.0',
      '1.12.0',
      '1.13.0',
      '1.14.0'
    ]) {
      migrationsOf()[version](s)
    }
  }

  it('nenhuma migração nova: a maior chave continua 1.15.0', () => {
    const versions = Object.keys(migrationsOf())
      .map((version) => ({ version, parts: version.split('.').map(Number) }))
      .sort((a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2])
    expect(versions.at(-1)?.version).toBe('1.15.0')
  })

  it('config 1.0.0 (sem games/launchKloudOnStart) migra para o formato atual', () => {
    const s = makeFakeStore({
      // Formato pré-1.1.0: apps com campos faltantes e entradas inválidas.
      apps: [
        { id: 'meu-app', command: 'app.exe' }, // faltam cwd/category/name…
        { id: '', command: 'sem-id.exe' }, // inválido → descartado
        'lixo' // inválido → descartado
      ],
      startupImportance: { a: 'critico', b: 'urgente', c: 7 }
      // sem `games`, `launchKloudOnStart`
    })
    runChain(s)
    // apps: normalizados; inválidos eliminados; campos preenchidos
    expect(s.data.apps).toHaveLength(1)
    expect(s.data.apps).toEqual([
      expect.objectContaining({ id: 'meu-app', command: 'app.exe', category: 'dev' })
    ])
    // startupImportance: só níveis válidos sobrevivem
    expect(s.data.startupImportance).toEqual({ a: 'critico' })
    // 1.2.0 garantiu a chave games (lista normalizada)
    expect(s.data.games).toEqual([])
    // 1.3.0 garantiu launchKloudOnStart boolean
    expect(s.data.launchKloudOnStart).toBe(false)
    // 1.5.0 garantiu benchmarkHistory vazio
    expect(s.data.benchmarkHistory).toEqual([])
    // 1.6.0/1.7.0 garantiram hud com atalho padrão, oculto e tamanho padrão
    expect(s.data.hud).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    // 1.8.0/1.9.0 garantiram remoteAccess (modo desligado, sem IP consultado)
    expect(s.data.remoteAccess).toEqual({
      mode: false,
      lastPublicIp: null,
      lastPublicIpCheckedAt: null
    })
    // 1.11.0 garantiu usageLog (registro ligado, retenção padrão)
    expect(s.data.usageLog).toEqual({ enabled: true, retentionDays: 30 })
  })

  it('games antigos sem origin/addedAt são preservados e normalizados (nada perdido)', () => {
    const s = makeFakeStore({
      apps: [{ id: 'a', command: 'a.exe', cwd: 'c', category: 'ai' }],
      games: [
        // Formato pré-1.2.0: sem origin e sem addedAt
        { id: 'g1', name: 'Jogo Um', exePath: 'C:\\Games\\g1.exe' }
      ]
    })
    runChain(s)
    expect(s.data.games).toHaveLength(1)
    expect(s.data.games).toEqual([
      expect.objectContaining({
        id: 'g1',
        name: 'Jogo Um',
        exePath: 'C:\\Games\\g1.exe',
        origin: 'custom'
      })
    ])
    const game = (s.data.games as Array<{ addedAt?: string }>)[0]
    expect(game.addedAt).toMatch(/\d{4}-\d{2}-\d{2}/)
  })

  it('1.14.0 apaga gamepad e bigPicture do config legado', () => {
    const s = makeFakeStore({
      // Objeto sem as chaves obrigatórias do GamepadConfig
      gamepad: { profile: 'nao-existe' },
      // Tipo errado para `sounds`
      bigPicture: { sounds: 'sim' }
    })
    runChain(s)
    expect(s.data).not.toHaveProperty('gamepad')
    expect(s.data).not.toHaveProperty('bigPicture')
  })

  it('1.8.0/1.9.0 normalizam remoteAccess (IP inválido volta a null, modo é preservado)', () => {
    const invalid = makeFakeStore({
      remoteAccess: { mode: true, lastPublicIp: 'lixo', lastPublicIpCheckedAt: 'x' }
    })
    runChain(invalid)
    expect(invalid.data.remoteAccess).toEqual({
      mode: true,
      lastPublicIp: null,
      lastPublicIpCheckedAt: null
    })

    const valid = makeFakeStore({
      remoteAccess: {
        mode: true,
        lastPublicIp: '201.10.20.30',
        lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
      }
    })
    runChain(valid)
    expect(valid.data.remoteAccess).toEqual({
      mode: true,
      lastPublicIp: '201.10.20.30',
      lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
    })
  })

  it('1.11.0 normaliza usageLog preservando valores válidos e corrigindo inválidos', () => {
    const valid = makeFakeStore({ usageLog: { enabled: false, retentionDays: 7 } })
    runChain(valid)
    expect(valid.data.usageLog).toEqual({ enabled: false, retentionDays: 7 })

    const invalid = makeFakeStore({ usageLog: { enabled: 'sim', retentionDays: 400 } })
    runChain(invalid)
    expect(invalid.data.usageLog).toEqual({ enabled: true, retentionDays: 30 })
  })

  it('1.12.0 normaliza ramAuto (default desligado, intervalo preso a 1–60)', () => {
    expect(typeof migrationsOf()['1.12.0']).toBe('function')

    const empty = makeFakeStore({})
    migrationsOf()['1.12.0'](empty)
    expect(empty.data.ramAuto).toEqual({ enabled: false, intervalMinutes: 10 })

    const valid = makeFakeStore({ ramAuto: { enabled: true, intervalMinutes: 45 } })
    migrationsOf()['1.12.0'](valid)
    expect(valid.data.ramAuto).toEqual({ enabled: true, intervalMinutes: 45 })

    const invalid = makeFakeStore({ ramAuto: { enabled: 'sim', intervalMinutes: 200 } })
    migrationsOf()['1.12.0'](invalid)
    expect(invalid.data.ramAuto).toEqual({ enabled: false, intervalMinutes: 60 })
  })

  it('migrações não lançam mesmo com chaves ilegíveis (arquivo inconsistente)', () => {
    const s: FakeStore = {
      data: {},
      get: () => {
        throw new Error('arquivo inconsistente')
      },
      set: () => {
        throw new Error('arquivo inconsistente')
      },
      delete: () => {
        throw new Error('arquivo inconsistente')
      }
    }
    for (const version of [
      '1.0.0',
      '1.1.0',
      '1.2.0',
      '1.3.0',
      '1.4.0',
      '1.5.0',
      '1.6.0',
      '1.7.0',
      '1.8.0',
      '1.9.0',
      '1.10.0',
      '1.11.0',
      '1.12.0',
      '1.13.0',
      '1.14.0'
    ]) {
      expect(() => migrationsOf()[version](s)).not.toThrow()
    }
  })

  it('1.5.0 normaliza benchmarkHistory (inválidos descartados, cap 20)', () => {
    const s = makeFakeStore({
      benchmarkHistory: [
        {
          id: 'ok',
          at: '2026-11-16T00:00:00.000Z',
          single: 10,
          multi: 20,
          ratio: 2,
          cores: 4,
          model: 'CPU de Teste',
          tests: 'lixo'
        },
        {
          id: 'ruim',
          at: '2026-11-16T00:00:00.000Z',
          single: -1,
          multi: 20,
          ratio: 2,
          cores: 4,
          model: 'CPU de Teste'
        },
        'lixo'
      ]
    })
    migrationsOf()['1.5.0'](s)
    expect(s.data.benchmarkHistory).toEqual([
      {
        id: 'ok',
        at: '2026-11-16T00:00:00.000Z',
        single: 10,
        multi: 20,
        ratio: 2,
        cores: 4,
        model: 'CPU de Teste',
        tests: []
      }
    ])
  })

  it('1.6.0 normaliza hud (atalho inválido → default, visible não-booleano → false)', () => {
    const s = makeFakeStore({
      hud: { shortcut: 'tecla-errada', visible: 'sim' }
    })
    migrationsOf()['1.6.0'](s)
    expect(s.data.hud).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })

    const valid = makeFakeStore({ hud: { shortcut: 'alt+ctrl+k', visible: true } })
    migrationsOf()['1.6.0'](valid)
    expect(valid.data.hud).toEqual({
      shortcut: 'Control+Alt+K',
      visible: true,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('1.7.0 acrescenta largura/escala padrão sem perder atalho e visibilidade', () => {
    const legacy = makeFakeStore({
      hud: { shortcut: 'Control+Shift+F9', visible: true }
    })
    migrationsOf()['1.7.0'](legacy)
    expect(legacy.data.hud).toEqual({
      shortcut: 'Control+Shift+F9',
      visible: true,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })

    const invalid = makeFakeStore({
      hud: { shortcut: 'Control+Shift+F9', visible: true, width: 9999, scale: 'gigante' }
    })
    migrationsOf()['1.7.0'](invalid)
    expect(invalid.data.hud).toEqual({
      shortcut: 'Control+Shift+F9',
      visible: true,
      width: 560,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })
})

// ── benchmarkHistory (histórico local do benchmark de CPU) ─────

describe('benchmarkHistory', () => {
  const makeEntry = (id = 'bench-1', at = '2026-11-16T10:00:00.000Z'): Record<string, unknown> => ({
    id,
    at,
    single: 120.5,
    multi: 800.25,
    ratio: 6.64,
    cores: 8,
    model: 'CPU de Teste',
    tests: [
      { id: 'integers', label: 'Inteiros (ARX)', single: 100, multi: 700 },
      { id: 'sha', label: 'SHA-256', single: 20, multi: 140 }
    ]
  })

  const makeGpu = (): Record<string, unknown> => ({
    supported: true,
    renderer: 'ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)',
    vendor: 'Google Inc. (NVIDIA)',
    metrics: {
      fillPixelsPerMs: 250_000,
      texelsPerMs: 1_000_000,
      trianglesPerMs: 1_500_000,
      drawCallsPerMs: 8_000
    },
    score: 1_000,
    samples: 3,
    durationMs: 4_200
  })

  const makeProfiles = (): Record<string, unknown> => ({
    games: 842,
    ia: 613,
    geral: 728,
    components: { single: 900.5, multi: 1000, memory: null, crypto: 54.2, gpu: 700 },
    missing: ['memory']
  })

  it('normaliza uma execução válida (trim, cortes e testes)', () => {
    const entry = normalizeBenchmarkEntry({
      ...makeEntry('  bench-1  '),
      model: 'x'.repeat(500),
      cores: 8.9,
      tests: [
        { id: 'integers', label: 'Inteiros (ARX)', single: 100, multi: 700 },
        { id: '', label: 'inválido', single: 1, multi: 1 },
        'lixo'
      ]
    })
    expect(entry).not.toBeNull()
    expect(entry?.id).toBe('bench-1')
    expect(entry?.model).toHaveLength(200)
    expect(entry?.cores).toBe(8)
    expect(entry?.tests).toHaveLength(1)
  })

  it('descarta entradas com números inválidos/negativos ou campos ausentes', () => {
    expect(normalizeBenchmarkEntry(null)).toBeNull()
    expect(normalizeBenchmarkEntry('texto')).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), single: -1 })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), multi: Infinity })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), ratio: '6' })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), cores: NaN })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), id: '' })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), at: '' })).toBeNull()
    expect(normalizeBenchmarkEntry({ ...makeEntry(), model: '' })).toBeNull()
  })

  it('tests inválido vira [] sem derrubar a execução', () => {
    const entry = normalizeBenchmarkEntry({ ...makeEntry(), tests: 'nada' })
    expect(entry?.tests).toEqual([])
  })

  it('preserva o resultado de GPU válido (nota separada da CPU)', () => {
    const entry = normalizeBenchmarkEntry({ ...makeEntry(), gpu: makeGpu() })
    expect(entry).not.toBeNull()
    expect(entry?.single).toBe(120.5)
    expect(entry?.gpu?.supported).toBe(true)
    expect(entry?.gpu?.score).toBe(1_000)
    expect(entry?.gpu?.metrics.fillPixelsPerMs).toBe(250_000)
    expect(entry?.gpu?.samples).toBe(3)
  })

  it('entrada antiga sem gpu continua válida (gpu ausente, CPU intacta)', () => {
    const entry = normalizeBenchmarkEntry(makeEntry())
    expect(entry).not.toBeNull()
    expect(entry?.gpu).toBeUndefined()
    expect(entry?.multi).toBe(800.25)
  })

  it('gpu inválida é descartada sozinha, preservando a execução de CPU', () => {
    const invalidVariants: unknown[] = [
      'gpu',
      { ...makeGpu(), supported: 'sim' },
      { ...makeGpu(), renderer: 123 },
      { ...makeGpu(), reason: 123 },
      { ...makeGpu(), metrics: null },
      {
        ...makeGpu(),
        metrics: { ...(makeGpu().metrics as Record<string, unknown>), texelsPerMs: -1 }
      },
      { ...makeGpu(), score: 10_001 },
      { ...makeGpu(), samples: 11 },
      { ...makeGpu(), durationMs: 120_001 }
    ]
    for (const gpu of invalidVariants) {
      const entry = normalizeBenchmarkEntry({ ...makeEntry(), gpu })
      expect(entry).not.toBeNull()
      expect(entry?.id).toBe('bench-1')
      expect(entry?.gpu).toBeUndefined()
    }
  })

  it('preserva perfis e o perfil exibido quando válidos', () => {
    const entry = normalizeBenchmarkEntry({
      ...makeEntry(),
      profiles: makeProfiles(),
      profile: 'games'
    })
    expect(entry).not.toBeNull()
    expect(entry?.profiles?.games).toBe(842)
    expect(entry?.profiles?.ia).toBe(613)
    expect(entry?.profiles?.geral).toBe(728)
    expect(entry?.profiles?.components.memory).toBeNull()
    expect(entry?.profiles?.components.crypto).toBe(54.2)
    expect(entry?.profiles?.missing).toEqual(['memory'])
    expect(entry?.profile).toBe('games')
    expect(entry?.single).toBe(120.5)
  })

  it('entrada antiga sem profiles/profile continua válida', () => {
    const entry = normalizeBenchmarkEntry(makeEntry())
    expect(entry).not.toBeNull()
    expect(entry?.profiles).toBeUndefined()
    expect(entry?.profile).toBeUndefined()
    expect(entry?.multi).toBe(800.25)
  })

  it('profiles inválidos são descartados sozinhos, preservando a CPU', () => {
    const invalidVariants: unknown[] = [
      'perfis',
      { ...makeProfiles(), games: 1_001 },
      { ...makeProfiles(), ia: 613.5 },
      { ...makeProfiles(), geral: -1 },
      { ...makeProfiles(), components: null },
      {
        ...makeProfiles(),
        components: { ...(makeProfiles().components as Record<string, unknown>), gpu: 'x' }
      },
      { ...makeProfiles(), missing: 'gpu' }
    ]
    for (const profiles of invalidVariants) {
      const entry = normalizeBenchmarkEntry({ ...makeEntry(), profiles })
      expect(entry).not.toBeNull()
      expect(entry?.id).toBe('bench-1')
      expect(entry?.single).toBe(120.5)
      expect(entry?.profiles).toBeUndefined()
    }
  })

  it('perfil inválido é descartado sem perder os perfis válidos', () => {
    const entry = normalizeBenchmarkEntry({
      ...makeEntry(),
      profiles: makeProfiles(),
      profile: 'cpu'
    })
    expect(entry).not.toBeNull()
    expect(entry?.profile).toBeUndefined()
    expect(entry?.profiles?.ia).toBe(613)
  })

  it('normalizeBenchmarkGpuResult normaliza limites e corta textos', () => {
    const gpu = normalizeBenchmarkGpuResult({
      ...makeGpu(),
      renderer: 'r'.repeat(500),
      score: 999.6,
      samples: 3.9,
      durationMs: 4200.7
    })
    expect(gpu?.renderer).toHaveLength(120)
    expect(gpu?.score).toBe(1_000)
    expect(gpu?.samples).toBe(3)
    expect(gpu?.durationMs).toBe(4_201)
    expect(normalizeBenchmarkGpuResult(null)).toBeNull()
    expect(normalizeBenchmarkGpuResult({ ...makeGpu(), score: -1 })).toBeNull()
  })

  it('normalizeBenchmarkHistory mantém entradas com e sem gpu', () => {
    const entries = normalizeBenchmarkHistory([
      { ...makeEntry('com-gpu'), gpu: makeGpu() },
      { ...makeEntry('sem-gpu'), gpu: 'inválido' },
      'lixo'
    ])
    expect(entries).toHaveLength(2)
    expect(entries[0].gpu?.score).toBe(1_000)
    expect(entries[1].id).toBe('sem-gpu')
    expect(entries[1].gpu).toBeUndefined()
  })

  it('normalizeBenchmarkHistory: não-array → [], deduplica e aplica cap 20', () => {
    expect(normalizeBenchmarkHistory(null)).toEqual([])
    const many = Array.from({ length: 25 }, (_, index) => makeEntry(`bench-${index}`))
    const capped = normalizeBenchmarkHistory([...many, many[0], 'lixo'])
    expect(capped).toHaveLength(20)
    expect(capped[0].id).toBe('bench-0')
    expect(capped[19].id).toBe('bench-19')
  })

  it('addBenchmarkEntry insere no topo e respeita o cap de 20', () => {
    const h = holder()
    const existing = Array.from({ length: 20 }, (_, index) => makeEntry(`bench-${index}`))
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'benchmarkHistory' ? existing : def
    )
    expect(addBenchmarkEntry(makeEntry('novo'))).toBe(true)
    expect(h.set).toHaveBeenCalledTimes(1)
    const saved = h.set.mock.calls[0][1] as Array<{ id: string }>
    expect(saved).toHaveLength(20)
    expect(saved[0].id).toBe('novo')
    expect(saved[19].id).toBe('bench-18')
  })

  it('addBenchmarkEntry ignora entrada inválida sem tocar no disco', () => {
    const h = holder()
    expect(addBenchmarkEntry({ id: 'x' })).toBe(false)
    expect(h.set).not.toHaveBeenCalled()
  })

  it('addBenchmarkEntry substitui a mesma execução pelo id (sem duplicar)', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'benchmarkHistory' ? [makeEntry('bench-1')] : def
    )
    expect(addBenchmarkEntry(makeEntry('bench-1'))).toBe(true)
    const saved = h.set.mock.calls[0][1] as Array<{ id: string }>
    expect(saved).toHaveLength(1)
  })

  it('getBenchmarkHistory normaliza o disco e tolera falha de leitura', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'benchmarkHistory' ? [makeEntry('bench-1'), 'lixo'] : def
    )
    expect(getBenchmarkHistory()).toHaveLength(1)
    h.get.mockImplementation(() => {
      throw new Error('corrompido')
    })
    expect(getBenchmarkHistory()).toEqual([])
  })

  it('clearBenchmarkHistory grava lista vazia', () => {
    const h = holder()
    expect(clearBenchmarkHistory()).toBe(true)
    expect(h.set).toHaveBeenCalledWith('benchmarkHistory', [])
  })
})

// ── ramCleanupHistory (últimas limpezas de RAM) ────────────────

describe('ramCleanupHistory', () => {
  const makeEntry = (id = 'ram-1', at = '2026-12-01T10:00:00.000Z'): Record<string, unknown> => ({
    id,
    at,
    origin: 'manual',
    mode: 'trim',
    trigger: 'manual',
    ok: true,
    freedBytes: 200,
    beforeAvailableBytes: 1_000,
    afterAvailableBytes: 1_200,
    freedPercent: 20
  })

  it('normaliza uma entrada válida e corta o erro em 120', () => {
    const entry = normalizeRamCleanupEntry({
      ...makeEntry('  ram-1  '),
      error: `  ${'x'.repeat(500)}  `
    })

    expect(entry).toMatchObject({
      id: 'ram-1',
      origin: 'manual',
      mode: 'trim',
      trigger: 'manual',
      ok: true,
      freedBytes: 200,
      beforeAvailableBytes: 1_000,
      afterAvailableBytes: 1_200,
      freedPercent: 20
    })
    expect(entry?.error).toHaveLength(120)
  })

  it('aceita leituras nulas e cancelamento', () => {
    const entry = normalizeRamCleanupEntry({
      ...makeEntry(),
      beforeAvailableBytes: null,
      afterAvailableBytes: null,
      freedPercent: null,
      cancelled: true
    })

    expect(entry).not.toBeNull()
    expect(entry?.beforeAvailableBytes).toBeNull()
    expect(entry?.afterAvailableBytes).toBeNull()
    expect(entry?.freedPercent).toBeNull()
    expect(entry?.cancelled).toBe(true)
  })

  it('descarta entradas inválidas sem derrubar a lista', () => {
    expect(normalizeRamCleanupEntry(null)).toBeNull()
    expect(normalizeRamCleanupEntry('texto')).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), id: '' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), at: '' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), trigger: '' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), origin: 'outra' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), mode: 'outro' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), ok: 'sim' })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), freedBytes: -1 })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), freedBytes: Infinity })).toBeNull()
    expect(normalizeRamCleanupEntry({ ...makeEntry(), beforeAvailableBytes: 'muito' })).toBeNull()
  })

  it('normalizeRamCleanupHistory: não-array → [], deduplica, ordena desc e cap 5', () => {
    expect(normalizeRamCleanupHistory(null)).toEqual([])
    const entries = normalizeRamCleanupHistory([
      makeEntry('ram-1', '2026-12-01T10:00:00.000Z'),
      makeEntry('ram-2', '2026-12-02T10:00:00.000Z'),
      makeEntry('ram-3', '2026-12-03T10:00:00.000Z'),
      makeEntry('ram-4', '2026-12-04T10:00:00.000Z'),
      makeEntry('ram-5', '2026-12-05T10:00:00.000Z'),
      makeEntry('ram-6', '2026-12-06T10:00:00.000Z'),
      makeEntry('ram-2', '2026-12-02T10:00:00.000Z'),
      'lixo'
    ])

    expect(entries).toHaveLength(5)
    expect(entries.map((entry) => entry.id)).toEqual(['ram-6', 'ram-5', 'ram-4', 'ram-3', 'ram-2'])
  })

  it('getRamCleanupHistory normaliza o disco e tolera falha de leitura', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'ramCleanupHistory' ? [makeEntry('ram-1'), 'lixo'] : def
    )
    expect(getRamCleanupHistory()).toHaveLength(1)

    h.get.mockImplementation(() => {
      throw new Error('corrompido')
    })
    expect(getRamCleanupHistory()).toEqual([])
  })

  it('setRamCleanupHistory grava a lista normalizada', () => {
    const h = holder()
    expect(setRamCleanupHistory([makeEntry('ram-1'), 'lixo'])).toBe(true)
    expect(h.set).toHaveBeenCalledTimes(1)
    expect(h.set.mock.calls[0][0]).toBe('ramCleanupHistory')
    expect(h.set.mock.calls[0][1]).toHaveLength(1)
  })
})

// ── hud (sobreposição) ─────────────────────────────────────────

describe('hud', () => {
  it('normalizeHudConfig cai no default com shortcut inválido', () => {
    const defaults = {
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    }
    expect(normalizeHudConfig(null)).toEqual(defaults)
    expect(normalizeHudConfig({ shortcut: '', visible: true })).toEqual({
      ...defaults,
      visible: true
    })
    expect(normalizeHudConfig({ shortcut: 'M', visible: 'sim' })).toEqual(defaults)
    expect(normalizeHudConfig({ shortcut: 'ctrl+alt+k', visible: true })).toEqual({
      ...defaults,
      shortcut: 'Control+Alt+K',
      visible: true
    })
  })

  it('normalizeHudConfig preserva shortcut=null (desativado) sem cair no default', () => {
    expect(normalizeHudConfig({ shortcut: null, visible: true })).toEqual({
      shortcut: null,
      visible: true,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    // `undefined` continua significando "sem escolha" → default histórico.
    expect(normalizeHudConfig({ visible: true }).shortcut).toBe('Shift+Insert')
  })

  it('normalizeHudConfig normaliza largura/escala e descarta valores fora da faixa', () => {
    expect(normalizeHudConfig({ width: 200, scale: 'compacta' })).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 200,
      scale: 'compacta',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    expect(normalizeHudConfig({ width: 9999, scale: 'gigante' })).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 560,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    expect(normalizeHudConfig({ width: '400' })).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('getHudConfig devolve o default sem store e normaliza o disco', () => {
    expect(getHudConfig()).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'Alt+Shift+F9', visible: true, width: 420, scale: 'grande' } : def
    )
    expect(getHudConfig()).toEqual({
      shortcut: 'Alt+Shift+F9',
      visible: true,
      width: 420,
      scale: 'grande',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'lixo', visible: 'x' } : def
    )
    expect(getHudConfig()).toEqual({
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('config antiga sem `items` lê o default e escolhas parciais são preservadas', () => {
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'Control+Alt+K', visible: true } : def
    )
    expect(getHudConfig().items).toEqual(HUD_ITEMS)

    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { items: { 'cpu.temp': false, desconhecido: true } } : def
    )
    const config = getHudConfig()
    expect(config.items['cpu.temp']).toBe(false)
    expect(config.items.fps).toBe(true)
  })

  it('setHudShortcut recusa atalho inválido sem tocar no disco e salva o válido', () => {
    const h = holder()
    expect(setHudShortcut('sem-modificador')).toEqual({
      success: false,
      error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.'
    })
    expect(h.set).not.toHaveBeenCalled()
    expect(setHudShortcut(42)).toEqual({
      success: false,
      error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.'
    })

    expect(setHudShortcut('alt+ctrl+k').success).toBe(true)
    expect(h.set).toHaveBeenCalledWith('hud', {
      shortcut: 'Control+Alt+K',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('setHudShortcut(null ou "") desativa sem erro e persiste null', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'Control+Alt+K', visible: true } : def
    )

    expect(setHudShortcut(null)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('hud', {
      shortcut: null,
      visible: true,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })

    expect(setHudShortcut('')).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('hud', expect.objectContaining({ shortcut: null }))
  })

  it('setHudVisible exige booleano e preserva o atalho atual', () => {
    const h = holder()
    expect(setHudVisible('sim')).toEqual({
      success: false,
      error: 'Valor inválido para a visibilidade da sobreposição.'
    })
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'Control+Shift+F10', visible: false } : def
    )
    expect(setHudVisible(true).success).toBe(true)
    expect(h.set).toHaveBeenCalledWith('hud', {
      shortcut: 'Control+Shift+F10',
      visible: true,
      width: 300,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('setHudSize valida tipos, normaliza largura e preserva atalho/visibilidade', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hud' ? { shortcut: 'Control+Alt+K', visible: true, width: 300 } : def
    )

    expect(setHudSize(null)).toEqual({ success: false, error: 'Requisição inválida.' })
    expect(setHudSize({})).toEqual({
      success: false,
      error: 'Informe a largura e/ou a escala do HUD.'
    })
    expect(setHudSize({ width: '400' })).toEqual({
      success: false,
      error: 'Largura inválida para a sobreposição.'
    })
    expect(setHudSize({ scale: 'gigante' })).toEqual({
      success: false,
      error: 'Escala inválida para a sobreposição.'
    })
    expect(h.set).not.toHaveBeenCalled()

    expect(setHudSize({ width: 433 })).toEqual({
      success: true,
      size: { width: 430, scale: 'normal' }
    })
    expect(h.set).toHaveBeenLastCalledWith('hud', {
      shortcut: 'Control+Alt+K',
      visible: true,
      width: 430,
      scale: 'normal',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })

    expect(setHudSize({ scale: 'grande' })).toEqual({
      success: true,
      size: { width: 300, scale: 'grande' }
    })
    expect(h.set).toHaveBeenLastCalledWith('hud', {
      shortcut: 'Control+Alt+K',
      visible: true,
      width: 300,
      scale: 'grande',
      backgroundOpacity: HUD_BG,
      items: HUD_ITEMS
    })
  })

  it('setHudBackground valida tipo, normaliza e preserva atalho/visibilidade/tamanho/itens', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hud'
        ? {
            shortcut: 'Control+Alt+K',
            visible: true,
            width: 420,
            scale: 'grande',
            items: { ...HUD_ITEMS, 'cpu.temp': false }
          }
        : def
    )

    expect(setHudBackground(null)).toEqual({
      success: false,
      error: 'Opacidade do fundo inválida. Use um valor de 0 a 100.'
    })
    expect(setHudBackground('60')).toEqual({
      success: false,
      error: 'Opacidade do fundo inválida. Use um valor de 0 a 100.'
    })
    expect(setHudBackground(Number.NaN).success).toBe(false)
    expect(h.set).not.toHaveBeenCalled()

    expect(setHudBackground(63)).toEqual({ success: true, opacity: 65 })
    expect(h.set).toHaveBeenLastCalledWith('hud', {
      shortcut: 'Control+Alt+K',
      visible: true,
      width: 420,
      scale: 'grande',
      backgroundOpacity: 65,
      items: { ...HUD_ITEMS, 'cpu.temp': false }
    })

    expect(setHudBackground(-10)).toEqual({ success: true, opacity: 0 })
    expect(setHudBackground(180)).toEqual({ success: true, opacity: 100 })
  })

  it('setHudItems mescla o patch e preserva atalho/visibilidade/largura/escala', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hud'
        ? { shortcut: 'Control+Alt+K', visible: true, width: 420, scale: 'grande' }
        : def
    )
    expect(setHudItems({ 'cpu.temp': false, fps: false })).toEqual({
      success: true,
      items: { ...HUD_ITEMS, 'cpu.temp': false, fps: false }
    })
    expect(h.set).toHaveBeenCalledWith('hud', {
      shortcut: 'Control+Alt+K',
      visible: true,
      width: 420,
      scale: 'grande',
      backgroundOpacity: HUD_BG,
      items: { ...HUD_ITEMS, 'cpu.temp': false, fps: false }
    })
  })

  it('setHudItems recusa payload inválido/desconhecido sem tocar no disco', () => {
    const h = holder()
    expect(setHudItems(null)).toEqual({ success: false, error: 'Requisição inválida.' })
    expect(setHudItems([])).toEqual({ success: false, error: 'Requisição inválida.' })
    expect(setHudItems({})).toEqual({ success: false, error: 'Informe ao menos um item.' })
    expect(setHudItems({ 'cpu.inventado': false })).toEqual({
      success: false,
      error: 'Item desconhecido: cpu.inventado'
    })
    expect(setHudItems({ 'cpu.temp': 'não' })).toEqual({
      success: false,
      error: 'Valor inválido para o item cpu.temp.'
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('schema do hud aceita `items` booleano e recusa outro tipo', () => {
    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            hud?: {
              additionalProperties?: boolean
              default?: { items?: unknown; backgroundOpacity?: unknown }
              properties?: {
                items?: { type?: string; additionalProperties?: unknown }
                backgroundOpacity?: { type?: string }
              }
            }
          }
        }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.hud?.additionalProperties).toBe(false)
    expect(schema?.hud?.default?.items).toEqual(HUD_ITEMS)
    expect(schema?.hud?.default?.backgroundOpacity).toBe(HUD_BG)
    expect(schema?.hud?.properties?.items).toEqual({
      type: 'object',
      additionalProperties: { type: 'boolean' }
    })
    expect(schema?.hud?.properties?.backgroundOpacity).toEqual({ type: 'number' })
  })

  it('schema do hud aceita `shortcut` nulo e não ganhou campos novos', () => {
    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            hud?: { additionalProperties?: boolean; properties?: Record<string, unknown> }
          }
        }
      }
    ).__kolndStoreOptions?.schema
    expect(schema?.hud?.additionalProperties).toBe(false)
    expect(schema?.hud?.properties?.shortcut).toEqual({ type: ['string', 'null'] })
    expect(Object.keys(schema?.hud?.properties ?? {}).sort()).toEqual([
      'backgroundOpacity',
      'items',
      'scale',
      'shortcut',
      'visible',
      'width'
    ])
  })
})

// ── atalhos auxiliares e modo foco ────────────────────────────

describe('atalhos e modo foco', () => {
  it('getShortcutPrefs cai no default sem store e normaliza o disco', () => {
    expect(getShortcutPrefs()).toEqual({ bigPicture: null, modoFoco: null })

    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'atalhos' ? { bigPicture: 'ctrl+alt+b', modoFoco: 'lixo' } : def
    )
    expect(getShortcutPrefs()).toEqual({ bigPicture: 'Control+Alt+B', modoFoco: null })
  })

  it('setShortcutBinding preserva a chave irmã e aceita null para desativar', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'atalhos' ? { bigPicture: 'Control+Alt+B', modoFoco: 'Control+Alt+F' } : def
    )

    expect(setShortcutBinding('bigPicture', 'alt+ctrl+k')).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('atalhos', {
      bigPicture: 'Control+Alt+K',
      modoFoco: 'Control+Alt+F'
    })

    expect(setShortcutBinding('modoFoco', null)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('atalhos', {
      bigPicture: 'Control+Alt+B',
      modoFoco: null
    })
  })

  it('setShortcutBinding recusa formato inválido sem tocar no disco', () => {
    const h = holder()
    expect(setShortcutBinding('bigPicture', 'sem-modificador')).toEqual({
      success: false,
      error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.'
    })
    expect(setShortcutBinding('modoFoco', 42).success).toBe(false)
    expect(h.set).not.toHaveBeenCalled()
  })

  it('getFocusModeConfig normaliza o disco e cai no default', () => {
    expect(getFocusModeConfig()).toEqual({ ativo: false, sairNoFimDoJogo: true })

    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'modoFoco' ? { ativo: true, sairNoFimDoJogo: false } : def
    )
    expect(getFocusModeConfig()).toEqual({ ativo: true, sairNoFimDoJogo: false })

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'modoFoco' ? { ativo: 'sim', sairNoFimDoJogo: 'não' } : def
    )
    expect(getFocusModeConfig()).toEqual({ ativo: false, sairNoFimDoJogo: true })
  })

  it('setFocusModeActive/setFocusAutoExit validam booleanos e preservam a chave irmã', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'modoFoco' ? { ativo: false, sairNoFimDoJogo: true } : def
    )

    expect(setFocusModeActive('sim')).toEqual({ success: false, error: 'Requisição inválida.' })
    expect(h.set).not.toHaveBeenCalled()

    expect(setFocusModeActive(true)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('modoFoco', {
      ativo: true,
      sairNoFimDoJogo: true
    })

    expect(setFocusAutoExit(false)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('modoFoco', {
      ativo: false,
      sairNoFimDoJogo: false
    })
  })

  it('schema novo tem default + normalizador, sem migração', () => {
    const schema = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            atalhos?: { default?: unknown; additionalProperties?: boolean }
            modoFoco?: { default?: unknown; additionalProperties?: boolean }
          }
          migrations?: Record<string, unknown>
        }
      }
    ).__kolndStoreOptions
    expect(schema?.schema?.atalhos).toMatchObject({
      default: { bigPicture: null, modoFoco: null },
      additionalProperties: false
    })
    expect(schema?.schema?.modoFoco).toMatchObject({
      default: { ativo: false, sairNoFimDoJogo: true },
      additionalProperties: false
    })
    // Nenhuma migração nova: a mais recente continua 1.15.0.
    expect(schema?.migrations && '1.15.0' in schema.migrations).toBe(true)
  })
})

// ── intervalo do monitor de hardware ──────────────────────────

describe('hwmonIntervalMs', () => {
  it('store vazio devolve o default de 500 ms', () => {
    expect(getHwmonIntervalMs()).toBe(500)
    expect(holder().get).toHaveBeenCalledWith('hwmonIntervalMs', 500)
  })

  it('normaliza o valor lido do disco (lixo volta ao default, fora da faixa faz clamp)', () => {
    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hwmonIntervalMs' ? 'lixo' : def
    )
    expect(getHwmonIntervalMs()).toBe(500)

    h.get.mockImplementation((key: string, def: unknown) => (key === 'hwmonIntervalMs' ? 50 : def))
    expect(getHwmonIntervalMs()).toBe(100)

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hwmonIntervalMs' ? 5000 : def
    )
    expect(getHwmonIntervalMs()).toBe(2000)
  })

  it('normaliza ao gravar: 50 → 100 e 5000 → 2000', () => {
    const h = holder()
    expect(setHwmonIntervalMs(50)).toEqual({ success: true, intervalMs: 100 })
    expect(h.set).toHaveBeenLastCalledWith('hwmonIntervalMs', 100)

    expect(setHwmonIntervalMs(5000)).toEqual({ success: true, intervalMs: 2000 })
    expect(h.set).toHaveBeenLastCalledWith('hwmonIntervalMs', 2000)
  })

  it('round-trip: grava 800 e lê 800', () => {
    const h = holder()
    let saved: unknown = 500
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hwmonIntervalMs' ? saved : def
    )
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'hwmonIntervalMs') saved = value
    })

    expect(getHwmonIntervalMs()).toBe(500)
    expect(setHwmonIntervalMs(800)).toEqual({ success: true, intervalMs: 800 })
    expect(getHwmonIntervalMs()).toBe(800)
  })

  it('tipo inválido vira erro sem tocar no disco e preserva o valor anterior', () => {
    const h = holder()
    let saved: unknown = 700
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'hwmonIntervalMs' ? saved : def
    )
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'hwmonIntervalMs') saved = value
    })

    const invalid = { success: false, error: 'Intervalo inválido para o monitor de hardware.' }
    expect(setHwmonIntervalMs('500')).toEqual(invalid)
    expect(setHwmonIntervalMs({})).toEqual(invalid)
    expect(setHwmonIntervalMs(null)).toEqual(invalid)
    expect(setHwmonIntervalMs(Number.NaN)).toEqual(invalid)
    expect(setHwmonIntervalMs(Number.POSITIVE_INFINITY)).toEqual(invalid)
    expect(h.set).not.toHaveBeenCalled()
    expect(getHwmonIntervalMs()).toBe(700)
  })
})

// ── acesso remoto ──────────────────────────────────────────────

describe('remoteAccess', () => {
  const defaults = { mode: false, lastPublicIp: null, lastPublicIpCheckedAt: null }

  it('normalizeRemoteAccessPrefs mantém IP válido (v4/v6) e o modo independente', () => {
    expect(normalizeRemoteAccessPrefs(null)).toEqual(defaults)
    expect(normalizeRemoteAccessPrefs({ lastPublicIp: '999.1.1.1' })).toEqual(defaults)
    expect(
      normalizeRemoteAccessPrefs({
        mode: true,
        lastPublicIp: '2804:14d::1',
        lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
      })
    ).toEqual({
      mode: true,
      lastPublicIp: '2804:14d::1',
      lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
    })
    // IP inválido zera o IP mas NÃO derruba o modo remoto.
    expect(normalizeRemoteAccessPrefs({ mode: true, lastPublicIp: 'lixo' })).toEqual({
      mode: true,
      lastPublicIp: null,
      lastPublicIpCheckedAt: null
    })
    expect(
      normalizeRemoteAccessPrefs({ lastPublicIp: '201.10.20.30', lastPublicIpCheckedAt: 42 })
    ).toEqual({ mode: false, lastPublicIp: '201.10.20.30', lastPublicIpCheckedAt: null })
  })

  it('getRemoteAccessPrefs/getRemoteMode devolvem defaults e normalizam o disco', () => {
    expect(getRemoteAccessPrefs()).toEqual(defaults)
    expect(getRemoteMode()).toBe(false)

    const h = holder()
    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'remoteAccess'
        ? {
            mode: true,
            lastPublicIp: '201.10.20.30',
            lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
          }
        : def
    )
    expect(getRemoteAccessPrefs()).toEqual({
      mode: true,
      lastPublicIp: '201.10.20.30',
      lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
    })
    expect(getRemoteMode()).toBe(true)

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'remoteAccess' ? { lastPublicIp: 'lixo' } : def
    )
    expect(getRemoteAccessPrefs()).toEqual(defaults)
    expect(getRemoteMode()).toBe(false)
  })

  it('setRemotePublicIp valida o IP e persiste o timestamp preservando o modo', () => {
    const h = holder()
    expect(setRemotePublicIp('lixo', null)).toEqual({
      success: false,
      error: 'IP público inválido.'
    })
    expect(h.set).not.toHaveBeenCalled()

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'remoteAccess' ? { mode: true, lastPublicIp: null, lastPublicIpCheckedAt: null } : def
    )
    expect(setRemotePublicIp('201.10.20.30', '2026-11-17T10:00:00.000Z')).toEqual({
      success: true
    })
    expect(h.set).toHaveBeenCalledWith('remoteAccess', {
      mode: true,
      lastPublicIp: '201.10.20.30',
      lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
    })
  })

  it('setRemoteMode valida o booleano e preserva o último IP consultado', () => {
    const h = holder()
    expect(setRemoteMode('sim')).toEqual({
      success: false,
      error: 'Valor inválido para o modo remoto.'
    })
    expect(h.set).not.toHaveBeenCalled()

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'remoteAccess'
        ? {
            mode: false,
            lastPublicIp: '201.10.20.30',
            lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
          }
        : def
    )
    expect(setRemoteMode(true)).toEqual({ success: true })
    expect(h.set).toHaveBeenCalledWith('remoteAccess', {
      mode: true,
      lastPublicIp: '201.10.20.30',
      lastPublicIpCheckedAt: '2026-11-17T10:00:00.000Z'
    })
  })
})

// ── store indisponível (construtor lança) ──────────────────────

describe('store indisponível (construtor do electron-store lança)', () => {
  it('degrada para modo fallback: get* com defaults, set* com erro, log de erro emitido', async () => {
    const loggerError = vi.fn()
    const loggerInfo = vi.fn()

    vi.resetModules()
    vi.doMock('./logger', () => ({
      logger: {
        debug: vi.fn(),
        info: loggerInfo,
        warn: vi.fn(),
        error: loggerError
      }
    }))
    vi.doMock('electron-store', () => ({
      default: class {
        constructor() {
          throw new Error('EPERM: operation not permitted, open config.json')
        }
      }
    }))

    try {
      const mod = await import('./store')

      // get* não lançam: caem para defaults / comportamento de fallback
      expect(mod.getConfigSnapshot()).toEqual({ apps: null, startupImportance: null, sections: [] })
      expect(mod.getStoredGames()).toEqual([])
      expect(mod.getLaunchKloudOnStart()).toBe(false)
      expect(mod.getNotifyOnCrash()).toBe(true)
      expect(mod.getHudConfig()).toEqual({
        shortcut: 'Shift+Insert',
        visible: false,
        width: 300,
        scale: 'normal',
        backgroundOpacity: HUD_BG,
        items: HUD_ITEMS
      })
      expect(mod.getRemoteAccessPrefs()).toEqual({
        mode: false,
        lastPublicIp: null,
        lastPublicIpCheckedAt: null
      })
      expect(mod.getRemoteMode()).toBe(false)
      expect(mod.getHwmonIntervalMs()).toBe(500)
      expect(mod.getBigPicturePrefs()).toEqual({ monitorId: null, hudButton: 11, sounds: true })

      // set* reportam erro controlado — nunca exceção crua
      expect(mod.setApps([{ id: 'a', command: 'a.exe', cwd: 'c' } as never])).toEqual({
        success: false,
        error: 'Store persistente indisponível'
      })
      expect(mod.setStartupImportance({ a: 'critico' })).toEqual({
        success: false,
        error: 'Store persistente indisponível'
      })
      expect(mod.setStoredGames(null).success).toBe(false)
      expect(mod.setLaunchKloudOnStart(true).success).toBe(false)
      expect(mod.setNotifyOnCrash(true).success).toBe(false)
      expect(mod.setHudShortcut('Control+Alt+K').success).toBe(false)
      expect(mod.setHudVisible(true).success).toBe(false)
      expect(mod.setHudSize({ width: 400 }).success).toBe(false)
      expect(mod.setRemotePublicIp('201.10.20.30', null).success).toBe(false)
      expect(mod.setRemoteMode(true).success).toBe(false)
      expect(mod.setHwmonIntervalMs(500).success).toBe(false)
      expect(mod.setBigPicturePrefs({ sounds: false }).success).toBe(false)
      expect(mod.migrateFromLegacy({ apps: [] }).success).toBe(false)

      // O erro de construção foi registrado no log (escopo 'store', modo fallback)
      expect(loggerError).toHaveBeenCalled()
      const fallbackLogged = loggerError.mock.calls.some(
        (call) => String(call[0]) === 'store' && String(call[1]).includes('fallback')
      )
      expect(fallbackLogged).toBe(true)
    } finally {
      vi.doUnmock('electron-store')
      vi.doUnmock('./logger')
      vi.resetModules()
    }
  })
})

// ── tendência e alertas de saúde ───────────────────────────────

describe('saudeHistory / saudeAlertas', () => {
  const agora = new Date(2026, 11, 4, 12, 0, 0).getTime()
  const amostra = (at = new Date(agora).toISOString()) => ({
    at,
    cpuTempC: 60,
    gpuTempC: null,
    ramUsedPercent: 40,
    discos: [
      {
        id: '0',
        saude: 'ok',
        desgaste: 12,
        temperaturaC: null,
        volumes: [{ letra: 'C:', livrePercent: 50 }]
      }
    ]
  })

  it('getSaudeHistory default [] e normaliza o que estiver no store', () => {
    expect(getSaudeHistory(agora)).toEqual([])
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'saudeHistory' ? [{ ...amostra(), serial: 'XYZ', nome: 'Disco' }, 'lixo'] : def
    )
    const out = getSaudeHistory(agora)
    expect(out).toHaveLength(1)
    expect(JSON.stringify(out)).not.toContain('XYZ')
    expect(JSON.stringify(out)).not.toContain('Disco')
  })

  it('appendSaudeHistorySample normaliza, grava e recusa inválida', () => {
    const h = holder()
    expect(appendSaudeHistorySample({ lixo: true }, agora)).toBe(false)
    expect(h.set).not.toHaveBeenCalled()

    expect(appendSaudeHistorySample(amostra(), agora)).toBe(true)
    const salvo = h.set.mock.calls.find((call) => call[0] === 'saudeHistory')?.[1]
    expect(Array.isArray(salvo)).toBe(true)
    expect((salvo as unknown[]).length).toBe(1)
  })

  it('clearSaudeHistory grava []', () => {
    const h = holder()
    expect(clearSaudeHistory()).toBe(true)
    expect(h.set).toHaveBeenCalledWith('saudeHistory', [])
  })

  it('getSaudeAlertas default desligado e normaliza lixo', () => {
    expect(getSaudeAlertas()).toEqual({ habilitado: false, estados: {} })
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'saudeAlertas'
        ? { habilitado: true, estados: { 'cpu-temp-alta': { ativo: true, ultimoEnvio: 'x' } } }
        : def
    )
    expect(getSaudeAlertas()).toEqual({
      habilitado: true,
      estados: { 'cpu-temp-alta': { ativo: true, ultimoEnvio: null } }
    })
  })

  it('setSaudeAlertasPrefs persiste normalizado', () => {
    const h = holder()
    expect(setSaudeAlertasPrefs({ habilitado: 'sim' })).toBe(true)
    expect(h.set).toHaveBeenCalledWith('saudeAlertas', { habilitado: false, estados: {} })
  })

  it('setSaudeAlertasHabilitado exige booleano', () => {
    expect(setSaudeAlertasHabilitado('sim')).toEqual({
      success: false,
      error: 'Valor inválido para os alertas de saúde.'
    })
  })

  it('ao ligar, zera `ativo` preservando `ultimoEnvio`; ao desligar mantém', () => {
    const h = holder()
    let salvo: unknown = {
      habilitado: false,
      estados: {
        'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-03' },
        'disco-livre-baixo': { ativo: true, ultimoEnvio: null }
      }
    }
    h.get.mockImplementation((key: string, def: unknown) => (key === 'saudeAlertas' ? salvo : def))
    h.set.mockImplementation((key: string, value: unknown) => {
      if (key === 'saudeAlertas') salvo = value
    })

    expect(setSaudeAlertasHabilitado(true)).toEqual({ success: true })
    expect(salvo).toEqual({
      habilitado: true,
      estados: {
        'cpu-temp-alta': { ativo: false, ultimoEnvio: '2026-12-03' },
        'disco-livre-baixo': { ativo: false, ultimoEnvio: null }
      }
    })

    h.get.mockImplementation((key: string, def: unknown) =>
      key === 'saudeAlertas'
        ? {
            habilitado: true,
            estados: { 'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-03' } }
          }
        : def
    )
    expect(setSaudeAlertasHabilitado(false)).toEqual({ success: true })
    expect(h.set).toHaveBeenLastCalledWith('saudeAlertas', {
      habilitado: false,
      estados: { 'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-03' } }
    })
  })

  it('schema novo tem default frouxo e NENHUMA migração nova', () => {
    const options = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: {
            saudeHistory?: Record<string, unknown>
            saudeAlertas?: Record<string, unknown>
          }
          migrations?: Record<string, unknown>
        }
      }
    ).__kolndStoreOptions
    expect(options?.schema?.saudeHistory).toEqual({ type: 'array', default: [] })
    expect(options?.schema?.saudeAlertas).toEqual({
      type: 'object',
      default: { habilitado: false, estados: {} },
      additionalProperties: true
    })
    // Chaves novas não entram em migração: a mais recente continua 1.15.0.
    const versions = Object.keys(options?.migrations ?? {})
    expect(versions).not.toContain('1.16.0')
    expect(options?.migrations && '1.15.0' in options.migrations).toBe(true)
  })
})

describe('organizador no store', () => {
  function organizerTask(patch: Partial<OrganizerTask> = {}): OrganizerTask {
    return {
      id: 'task-1',
      titulo: 'Tarefa',
      descricao: '',
      lista: 'backlog',
      ordem: 0,
      frenteId: 'frente-trabalho',
      prioridade: 'media',
      milestoneId: null,
      prazoEm: null,
      tags: [],
      origem: 'manual',
      versao: 1,
      movidaEm: '2026-12-08T10:00:00.000Z',
      criadaEm: '2026-12-08T10:00:00.000Z',
      atualizadaEm: '2026-12-08T10:00:00.000Z',
      ...patch
    }
  }

  it('schema tem as quatro frentes-semente e não cria migração nova', () => {
    const options = (
      globalThis as {
        __kolndStoreOptions?: {
          schema?: { organizador?: { type?: string; default?: unknown } }
          migrations?: Record<string, unknown>
        }
      }
    ).__kolndStoreOptions
    expect(options?.schema?.organizador?.type).toBe('object')
    expect(options?.schema?.organizador?.default).toEqual(defaultOrganizerState())
    expect(Object.keys(options?.migrations ?? {})).not.toContain('1.16.0')
  })

  it('lê valor inválido como default sem lançar', () => {
    holder().get.mockReturnValue('valor corrompido')
    expect(getOrganizador()).toEqual(defaultOrganizerState())
  })

  it('normaliza tarefas e ordens ao ler o valor persistido', () => {
    holder().get.mockImplementation((key: string, def: unknown) =>
      key === 'organizador'
        ? {
            ...defaultOrganizerState(),
            tarefas: [
              organizerTask({ id: 'a', lista: 'desconhecida' as never, ordem: 9 }),
              organizerTask({ id: 'b', ordem: 9 })
            ]
          }
        : def
    )
    const state = getOrganizador()
    expect(state.tarefas.map((task) => [task.id, task.lista, task.ordem])).toEqual([
      ['a', 'backlog', 0],
      ['b', 'backlog', 1]
    ])
  })

  it('normaliza e aplica os caps de histórico antes de gravar', () => {
    holder().get.mockImplementation((_key: string, def: unknown) => def)
    const planos = Array.from({ length: 61 }, (_, index) => ({
      data: `2026-12-${String((index % 28) + 1).padStart(2, '0')}`,
      blocos: [],
      mitTaskId: null,
      criadoEm: '2026-12-08T10:00:00.000Z',
      atualizadoEm: '2026-12-08T10:00:00.000Z'
    }))
    expect(
      setOrganizador({ ...defaultOrganizerState(), tarefas: [organizerTask()], planos })
    ).toEqual({ success: true })
    const written = holder().set.mock.calls[0]
    expect(written[0]).toBe('organizador')
    expect(written[1].tarefas).toHaveLength(1)
    expect(written[1].planos.length).toBeLessThanOrEqual(60)
    expect(written[1].revisoesDiarias).toEqual([])
    expect(written[1].revisoesSemanais).toEqual([])
  })

  it('devolve erro real quando a persistência falha', () => {
    holder().set.mockImplementation(() => {
      throw new Error('disco cheio')
    })
    expect(setOrganizador(defaultOrganizerState())).toEqual({
      success: false,
      error: 'disco cheio'
    })
  })
})
