import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORE_KEYS } from '../shared/config'
import {
  CONFIG_KEYS,
  CONFIG_SCHEMA,
  CONFIG_SCHEMA_COVERS_STORE_KEYS,
  SCHEMA_VERSIONS,
  STORE_SCHEMA_VERSION,
  matchesSchemaShape
} from '../shared/configSchema'
import { THEME_SCALE_MAX, defaultTheme } from '../shared/theme'

const state = vi.hoisted(() => {
  const options: unknown = undefined
  return {
    fail: false,
    data: new Map<string, unknown>(),
    // Chaves lidas do "disco" (electron-store), para provar leitura por chave.
    reads: [] as string[],
    // Chaves gravadas no "disco" (electron-store), para medir coalescência.
    writes: [] as string[],
    // Reescritas do arquivo: cada `set(string)` ou `set(object)` conta uma vez.
    commits: 0,
    options,
    logError: vi.fn()
  }
})

vi.mock('electron-store', () => ({
  default: class {
    constructor(options?: unknown) {
      state.options = options
      if (state.fail) throw new Error('config.json corrompido')
    }

    get(key: string, defaultValue: unknown): unknown {
      state.reads.push(key)
      return state.data.has(key) ? state.data.get(key) : defaultValue
    }

    set(keyOrObject: string | Record<string, unknown>, value?: unknown): void {
      state.commits += 1
      // O electron-store real aceita `set(object)` e reescreve o arquivo uma vez.
      if (typeof keyOrObject === 'object' && keyOrObject !== null) {
        for (const [key, entry] of Object.entries(keyOrObject)) {
          state.writes.push(key)
          state.data.set(key, entry)
        }
        return
      }
      state.writes.push(keyOrObject)
      state.data.set(keyOrObject, value)
    }

    delete(key: string): void {
      state.data.delete(key)
    }
  }
}))

vi.mock('./logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: state.logError }
}))

interface FakeStore {
  get<T>(key: string, defaultValue: T): T
  set(key: string, value: unknown): void
  delete(key: string): void
}

type StoreModule = typeof import('./store')

let storeMod: StoreModule

function fakeStore(): FakeStore {
  return {
    get<T>(key: string, defaultValue: T): T {
      return state.data.has(key) ? (state.data.get(key) as T) : defaultValue
    },
    set(key: string, value: unknown): void {
      state.data.set(key, value)
    },
    delete(key: string): void {
      state.data.delete(key)
    }
  }
}

/** Executa uma migração do schema; falha alto se a versão sumir do mapa. */
function runMigration(version: string, store: FakeStore): void {
  const migrate = storeMod.STORE_MIGRATIONS[version]
  if (!migrate) throw new Error(`migração ${version} ausente`)
  migrate(store)
}

interface StoreOptionsShape {
  projectVersion?: string
  migrations?: Record<string, unknown>
}

beforeEach(async () => {
  vi.resetModules()
  state.data.clear()
  state.reads.length = 0
  state.writes.length = 0
  state.commits = 0
  state.fail = false
  state.options = undefined
  state.logError.mockClear()
  storeMod = await import('./store')
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('store persistente', () => {
  it('defaults preenchidos', () => {
    expect(storeMod.getStoreSnapshot()).toEqual(storeMod.defaultAbsolemConfig())

    const options = state.options as StoreOptionsShape
    expect(options.projectVersion).toBe('1.17.0')
    expect(Object.keys(options.migrations ?? {})).toEqual([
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
      '1.14.0',
      '1.15.0',
      '1.16.0',
      '1.17.0'
    ])
  })

  it('usa o mesmo modelo Live para todas as capacidades', () => {
    expect(storeMod.defaultGeminiConfig()).toEqual({
      model: 'gemini-3.8-live',
      liveModel: 'gemini-3.8-live',
      temperature: 0.7,
      monthlyTokenCap: 2_000_000,
      unlimitedUsage: false
    })
  })

  it('normaliza configurações legadas para o modelo Live único', () => {
    expect(
      storeMod.normalizeGeminiConfig({
        model: 'gemini-2.5-flash-lite',
        liveModel: 'gemini-3-flash-live',
        temperature: 0.4
      })
    ).toMatchObject({
      model: 'gemini-3.8-live',
      liveModel: 'gemini-3.8-live',
      temperature: 0.4,
      monthlyTokenCap: 2_000_000,
      unlimitedUsage: false
    })

    expect(
      storeMod.normalizeGeminiConfig({
        model: ' modelo-texto-customizado ',
        liveModel: ' voz-live-customizada '
      })
    ).toMatchObject({
      model: 'gemini-3.8-live',
      liveModel: 'gemini-3.8-live'
    })
    expect(storeMod.normalizeGeminiConfig({}).model).toBe('gemini-3.8-live')
    expect(storeMod.normalizeGeminiConfig({}).liveModel).toBe('gemini-3.8-live')
  })

  it('valor inválido é normalizado sem perder os válidos', () => {
    state.data.set('theme', { primaryColor: '#123456', style: 'inexistente', scale: 9 })
    state.data.set('overlay', {
      visible: true,
      position: 'top-right',
      offsetX: 'longe',
      width: 5,
      height: 9999,
      shortcut: 'invalido',
      hideOnFullscreen: 'sim'
    })
    state.data.set('voice', { enabled: true, inputDeviceId: 42, outputVolume: 9 })

    const snapshot = storeMod.getStoreSnapshot()

    expect(snapshot.theme).toEqual({
      ...defaultTheme(),
      primaryColor: '#123456',
      scale: THEME_SCALE_MAX
    })
    expect(snapshot.overlay).toEqual({
      visible: true,
      position: 'top-right',
      offsetX: 0,
      offsetY: 0,
      width: 90,
      height: 560,
      shortcut: 'Control+Alt+A',
      hideOnFullscreen: false
    })
    expect(snapshot.voice).toEqual({
      enabled: true,
      inputDeviceId: null,
      outputDeviceId: null,
      outputVolume: 1,
      maxSessionMinutes: 15,
      silenceTimeoutSeconds: 20,
      bargeIn: true,
      shortcut: 'Control+Alt+Space'
    })
  })

  it('migração 1.1.0 preserva dados da 1.0.0, 1.2.0 converte e 1.3.0 migra o tema', () => {
    state.data.set('theme', { mode: 'light', accent: '#abcdef' })
    state.data.set('overlay', { enabled: true, position: 'top-left', scale: 1.5 })
    const store = fakeStore()

    runMigration('1.0.0', store)
    expect(state.data.get('theme')).toEqual({ mode: 'light', accent: '#abcdef' })

    runMigration('1.1.0', store)

    expect(state.data.get('theme')).toEqual({ mode: 'light', accent: '#abcdef' })
    expect(state.data.get('overlay')).toEqual({
      enabled: true,
      position: 'top-left',
      scale: 1.5
    })
    for (const key of STORE_KEYS) {
      // `memory` só nasce na 1.8.0 e `web` na 1.9.0 (tasks 09 e 10).
      if (key === 'memory' || key === 'web') continue
      expect(state.data.has(key)).toBe(true)
    }

    runMigration('1.2.0', store)
    const migrated = {
      visible: true,
      position: 'top-left',
      offsetX: 0,
      offsetY: 0,
      width: 120,
      height: 120,
      shortcut: 'Control+Alt+A',
      hideOnFullscreen: false
    }
    expect(state.data.get('overlay')).toEqual(migrated)

    // Idempotente: rodar de novo sobre o formato atual não muda nada.
    runMigration('1.2.0', store)
    expect(state.data.get('overlay')).toEqual(migrated)

    // 1.3.0: `accent` vira `primaryColor`; `mode` é descartado; defaults entram.
    runMigration('1.3.0', store)
    const migratedTheme = { ...defaultTheme(), primaryColor: '#abcdef' }
    expect(state.data.get('theme')).toEqual(migratedTheme)

    runMigration('1.3.0', store)
    expect(state.data.get('theme')).toEqual(migratedTheme)
  })

  it('1.4.0 adiciona teto de tokens, usage e chat preservando a configuração', () => {
    state.data.set('gemini', { model: 'gemini-2.0-flash', temperature: 0.3 })
    const store = fakeStore()

    runMigration('1.4.0', store)

    expect(state.data.get('gemini')).toEqual({
      model: 'gemini-3.8-live',
      liveModel: 'gemini-3.8-live',
      temperature: 0.3,
      monthlyTokenCap: 2_000_000,
      unlimitedUsage: false
    })
    expect(state.data.get('usage')).toEqual({ days: {}, warnedMonths: [] })
    expect(state.data.get('chat')).toEqual({ turns: [] })

    // Idempotente.
    runMigration('1.4.0', store)
    expect(state.data.get('gemini')).toMatchObject({ monthlyTokenCap: 2_000_000 })
  })

  describe('1.16.0 - uso ilimitado interno', () => {
    it('adiciona desligado por padrão e preserva valor explícito', () => {
      const store = fakeStore()
      state.data.set('gemini', {
        model: 'gemini-3.8-live',
        liveModel: 'gemini-3.8-live',
        temperature: 0.7,
        monthlyTokenCap: 2_000_000
      })

      runMigration('1.16.0', store)
      expect(state.data.get('gemini')).toMatchObject({ unlimitedUsage: false })

      state.data.set('gemini', {
        ...(state.data.get('gemini') as Record<string, unknown>),
        unlimitedUsage: true
      })
      runMigration('1.16.0', store)
      expect(state.data.get('gemini')).toMatchObject({ unlimitedUsage: true })
    })
  })

  describe('1.17.0 - tamanho padrão 120x120', () => {
    it('aplica o novo padrão preservando posição, atalho e visibilidade', () => {
      const store = fakeStore()
      state.data.set('overlay', {
        visible: true,
        position: 'top-right',
        offsetX: 40,
        offsetY: -20,
        width: 240,
        height: 270,
        shortcut: 'Control+Shift+A',
        hideOnFullscreen: false
      })

      runMigration('1.17.0', store)

      expect(state.data.get('overlay')).toEqual({
        visible: true,
        position: 'top-right',
        offsetX: 40,
        offsetY: -20,
        width: 120,
        height: 120,
        shortcut: 'Control+Shift+A',
        hideOnFullscreen: false
      })

      // Idempotente: rodar de novo mantém o mesmo resultado.
      const once = state.data.get('overlay')
      runMigration('1.17.0', store)
      expect(state.data.get('overlay')).toEqual(once)
    })
  })

  it('1.6.0 migra screenCapture e preserva telemetry', () => {
    state.data.set('privacy', { telemetry: true, screenCapture: true })
    const store = fakeStore()

    runMigration('1.6.0', store)

    const migrated = state.data.get('privacy') as Record<string, unknown>
    expect(migrated).toMatchObject({
      telemetry: true,
      screen: { mode: 'on', proactive: false }
    })
    expect(migrated).not.toHaveProperty('screenCapture')
    expect((migrated.screen as Record<string, unknown>).blocklist).toContain('1password')

    // `false` vira off.
    state.data.set('privacy', { screenCapture: false })
    runMigration('1.6.0', store)
    expect(state.data.get('privacy')).toMatchObject({
      telemetry: false,
      screen: { mode: 'off', proactive: false }
    })

    // Idempotente sobre o formato novo.
    state.data.set('privacy', { telemetry: true, screen: { mode: 'ask', proactive: true } })
    runMigration('1.6.0', store)
    expect(state.data.get('privacy')).toMatchObject({
      telemetry: true,
      screen: { mode: 'ask', proactive: true }
    })
  })

  it('1.7.0 migra permissões por categoria preservando microphone e descartando legado', () => {
    state.data.set('permissions', {
      microphone: true,
      paused: true,
      screenVision: true,
      computerControl: true,
      fileAccess: true
    })
    const store = fakeStore()

    runMigration('1.7.0', store)

    const migrated = state.data.get('permissions') as Record<string, unknown>
    expect(migrated).toEqual({
      microphone: true,
      paused: true,
      categories: {
        'apps.launch': 'allow',
        'apps.close': 'allow',
        'files.read': 'allow',
        'files.write': 'allow',
        'system.power': 'allow',
        'uia.control': 'allow',
        'web.search': 'allow',
        'memory.delete': 'ask',
        organizer: 'allow'
      }
    })
    expect(migrated).not.toHaveProperty('computerControl')

    // Categorias válidas já existentes são preservadas; inválidas caem no default.
    state.data.set('permissions', {
      microphone: false,
      paused: false,
      categories: { 'system.power': 'ask', 'uia.control': 'talvez' }
    })
    runMigration('1.7.0', store)
    expect(state.data.get('permissions')).toMatchObject({
      categories: { 'system.power': 'ask', 'uia.control': 'allow' }
    })

    // Idempotente.
    const first = state.data.get('permissions')
    runMigration('1.7.0', store)
    expect(state.data.get('permissions')).toEqual(first)
  })

  it('1.8.0 adiciona memória ligada por padrão e preserva a escolha existente', () => {
    const store = fakeStore()

    runMigration('1.8.0', store)
    expect(state.data.get('memory')).toEqual({
      enabled: true,
      autoExtract: true,
      lastConsolidationAt: null,
      note: ''
    })

    state.data.set('memory', { enabled: false, autoExtract: false, lastConsolidationAt: 123 })
    runMigration('1.8.0', store)
    expect(state.data.get('memory')).toEqual({
      enabled: false,
      autoExtract: false,
      lastConsolidationAt: 123,
      note: ''
    })
  })

  it('1.9.0 adiciona pesquisa ligada por padrão e preserva a escolha existente', () => {
    const store = fakeStore()

    runMigration('1.9.0', store)
    expect(state.data.get('web')).toEqual({ enabled: true })

    state.data.set('web', { enabled: false })
    runMigration('1.9.0', store)
    expect(state.data.get('web')).toEqual({ enabled: false })

    // Idempotente e valor inválido cai no default seguro (ligado).
    state.data.set('web', { enabled: 'não' })
    runMigration('1.9.0', store)
    expect(state.data.get('web')).toEqual({ enabled: true })
  })

  describe('1.11.0 - tema v2', () => {
    const v1Classic = {
      version: 1,
      presetId: 'classic',
      primaryColor: '#3b82f6',
      effectColor: '#93c5fd',
      glowIntensity: 0.7,
      style: 'classic',
      outfit: 'none',
      accessories: [],
      particleDensity: 'medium',
      scale: 1,
      reducedMotion: false
    }

    it('store 1.10.0 com tema classic migra para 1.11.0', () => {
      const store = fakeStore()
      state.data.set('theme', v1Classic)

      runMigration('1.11.0', store)

      const theme = state.data.get('theme') as { version: number; look: string }
      expect(theme.version).toBe(2)
      expect(theme.look).toBe('storybook')
    })

    it('cores do usuário são preservadas', () => {
      const store = fakeStore()
      state.data.set('theme', {
        ...v1Classic,
        primaryColor: '#123456',
        effectColor: '#abcdef'
      })

      runMigration('1.11.0', store)

      const theme = state.data.get('theme') as Record<string, unknown>
      expect(theme.primaryColor).toBe('#123456')
      expect(theme.effectColor).toBe('#abcdef')
      expect(theme.presetId).toBe('classic')
    })

    it('look ausente vira storybook', () => {
      const store = fakeStore()
      state.data.set('theme', { ...v1Classic, presetId: 'neon', look: undefined })

      runMigration('1.11.0', store)

      const theme = state.data.get('theme') as Record<string, unknown>
      expect(theme.look).toBe('storybook')
      expect(theme.presetId).toBe('neon')
      expect(theme.bellyColor).toBe('#ade4ef')
      expect(theme.detailColor).toBe('#f06292')
      expect(theme.outlineStrength).toBe(0.7)
    })

    it('store 1.11.0 não é remigrado', () => {
      const store = fakeStore()
      state.data.set('theme', v1Classic)
      runMigration('1.11.0', store)
      const once = state.data.get('theme') as Record<string, unknown>

      runMigration('1.11.0', store)

      expect(state.data.get('theme')).toEqual(once)
      expect(once.version).toBe(2)
    })
  })

  describe('1.12.0 - modelo de texto e modelo Live', () => {
    it('troca modelo desligado pelo default e preenche liveModel', () => {
      const store = fakeStore()
      state.data.set('gemini', { model: 'gemini-2.0-flash', temperature: 0.3 })

      runMigration('1.12.0', store)

      expect(state.data.get('gemini')).toEqual({
        model: 'gemini-3.8-live',
        liveModel: 'gemini-3.8-live',
        temperature: 0.3,
        monthlyTokenCap: 2_000_000,
        unlimitedUsage: false
      })
    })

    it('troca também gemini-2.0-flash-lite', () => {
      const store = fakeStore()
      state.data.set('gemini', { model: 'gemini-2.0-flash-lite' })

      runMigration('1.12.0', store)

      expect(state.data.get('gemini')).toMatchObject({
        model: 'gemini-3.8-live',
        liveModel: 'gemini-3.8-live'
      })
    })

    it('preserva modelo customizado e fixa liveModel', () => {
      const store = fakeStore()
      state.data.set('gemini', {
        model: 'gemini-3.8-live',
        liveModel: 'gemini-3.8-live',
        temperature: 1.1
      })

      runMigration('1.12.0', store)

      expect(state.data.get('gemini')).toEqual({
        model: 'gemini-3.8-live',
        liveModel: 'gemini-3.8-live',
        temperature: 1.1,
        monthlyTokenCap: 2_000_000,
        unlimitedUsage: false
      })
    })

    it('é idempotente', () => {
      const store = fakeStore()
      state.data.set('gemini', { model: 'gemini-2.0-flash' })
      runMigration('1.12.0', store)
      const once = state.data.get('gemini')

      runMigration('1.12.0', store)

      expect(state.data.get('gemini')).toEqual(once)
    })
  })

  describe('1.13.0 - overlay sempre visível', () => {
    it('zera hideOnFullscreen existente preservando o resto do overlay', () => {
      const store = fakeStore()
      state.data.set('overlay', {
        visible: true,
        position: 'top-right',
        offsetX: 10,
        offsetY: 20,
        width: 400,
        height: 500,
        shortcut: 'Control+Shift+A',
        hideOnFullscreen: true
      })

      runMigration('1.13.0', store)

      expect(state.data.get('overlay')).toEqual({
        visible: true,
        position: 'top-right',
        offsetX: 10,
        offsetY: 20,
        width: 400,
        height: 500,
        shortcut: 'Control+Shift+A',
        hideOnFullscreen: false
      })
    })

    it('default é sempre visível e a migração é idempotente', () => {
      const store = fakeStore()

      // Sem overlay no disco: cria o default já com hideOnFullscreen false.
      runMigration('1.13.0', store)
      expect(state.data.get('overlay')).toEqual({
        ...storeMod.defaultOverlayConfig(),
        hideOnFullscreen: false
      })

      const once = state.data.get('overlay')
      runMigration('1.13.0', store)
      expect(state.data.get('overlay')).toEqual(once)
    })
  })

  describe('1.14.0 - memória em texto', () => {
    it('adiciona note vazio preservando a configuração existente', () => {
      const store = fakeStore()
      state.data.set('memory', { enabled: false, autoExtract: false, lastConsolidationAt: 456 })

      runMigration('1.14.0', store)

      expect(state.data.get('memory')).toEqual({
        enabled: false,
        autoExtract: false,
        lastConsolidationAt: 456,
        note: ''
      })
    })

    it('preserva a nota existente, corta no limite e é idempotente', () => {
      const store = fakeStore()
      state.data.set('memory', {
        enabled: true,
        autoExtract: true,
        lastConsolidationAt: null,
        note: 'Sempre me chame de Gui.'
      })

      runMigration('1.14.0', store)
      const once = state.data.get('memory')
      expect(once).toMatchObject({ note: 'Sempre me chame de Gui.' })

      state.data.set('memory', { note: 'x'.repeat(20_000) })
      runMigration('1.14.0', store)
      const capped = state.data.get('memory') as { note: string }
      expect(capped.note).toHaveLength(16_000)

      runMigration('1.14.0', store)
      expect(state.data.get('memory')).toEqual(capped)
    })
  })

  describe('1.15.0 - permissões padrão solicitadas', () => {
    it('preenche ausentes e preserva escolhas explícitas', () => {
      const store = fakeStore()
      runMigration('1.15.0', store)

      expect(state.data.get('privacy')).toMatchObject({
        telemetry: false,
        screen: { mode: 'on' }
      })
      expect(state.data.get('permissions')).toEqual({
        microphone: true,
        paused: false,
        categories: {
          'apps.launch': 'allow',
          'apps.close': 'allow',
          'files.read': 'allow',
          'files.write': 'allow',
          'system.power': 'allow',
          'uia.control': 'allow',
          'web.search': 'allow',
          'memory.delete': 'ask',
          organizer: 'allow'
        }
      })

      state.data.set('privacy', {
        telemetry: false,
        screen: { mode: 'off', blocklist: [], proactive: false }
      })
      state.data.set('permissions', {
        microphone: false,
        paused: true,
        categories: { 'apps.launch': 'deny' }
      })
      runMigration('1.15.0', store)

      expect(state.data.get('privacy')).toMatchObject({ screen: { mode: 'off' } })
      expect(state.data.get('permissions')).toMatchObject({
        microphone: false,
        paused: true,
        categories: { 'apps.launch': 'deny' }
      })
    })
  })

  describe('setRoutines', () => {
    it('normaliza e persiste a lista, descartando entradas inválidas', () => {
      const result = storeMod.setRoutines([
        {
          id: 'r1',
          name: '  Tomar água  ',
          when: { type: 'daily', time: '08:30' },
          action: { tool: 'get_current_time' },
          enabled: true
        },
        {
          id: 'inválido!',
          name: 'Some',
          when: { type: 'daily', time: '09:00' },
          action: { tool: 'get_current_time' },
          enabled: true
        }
      ])

      expect(result).toEqual({ success: true })
      expect(storeMod.getStoreSnapshot().routines).toEqual([
        {
          id: 'r1',
          name: 'Tomar água',
          when: { type: 'daily', time: '08:30' },
          action: { tool: 'get_current_time' },
          enabled: true
        }
      ])
    })

    it('limita a lista a 20 rotinas', () => {
      const routines = Array.from({ length: 25 }, (_, index) => ({
        id: `r${index}`,
        name: `Rotina ${index}`,
        when: { type: 'daily' as const, time: '10:00' },
        action: { tool: 'get_current_time' },
        enabled: true
      }))

      expect(storeMod.setRoutines(routines)).toEqual({ success: true })
      expect(storeMod.getStoreSnapshot().routines).toHaveLength(20)
    })
  })

  it('store corrompido não lança', async () => {
    state.fail = true
    vi.resetModules()

    const mod = await import('./store')

    expect(mod.isStoreAvailable()).toBe(false)
    expect(state.logError).toHaveBeenCalledWith(
      'store',
      expect.stringContaining('config.json'),
      expect.any(Error)
    )
    expect(mod.getStoreSnapshot()).toEqual(mod.defaultAbsolemConfig())

    expect(mod.setStoreValue('theme', { primaryColor: '#abcdef', presetId: 'neon' })).toEqual({
      success: true
    })
    expect(mod.getStoreSnapshot().theme).toEqual({
      ...defaultTheme(),
      primaryColor: '#abcdef',
      presetId: 'neon'
    })
  })

  describe('cache do snapshot por revisão', () => {
    it('devolve a mesma referência congelada enquanto nada muda', () => {
      const first = storeMod.getStoreSnapshot()
      const second = storeMod.getStoreSnapshot()

      expect(second).toBe(first)
      expect(Object.isFrozen(first)).toBe(true)
      expect(Object.isFrozen(first.overlay)).toBe(true)
      expect(Object.isFrozen(first.privacy.screen.blocklist)).toBe(true)
      expect(Object.isFrozen(first.chat.turns)).toBe(true)
    })

    it('mutação do retorno não contamina o cache', () => {
      const snapshot = storeMod.getStoreSnapshot()

      expect(() => {
        snapshot.overlay.visible = true
      }).toThrow(TypeError)
      expect(() => {
        snapshot.memory.note = 'invadido'
      }).toThrow(TypeError)
      expect(() => {
        snapshot.chat.turns.push({ role: 'user', text: 'injetado', at: 0 })
      }).toThrow(TypeError)

      const next = storeMod.getStoreSnapshot()
      expect(next).toBe(snapshot)
      expect(next.overlay.visible).toBe(false)
      expect(next.memory.note).toBe('')
      expect(next.chat.turns).toEqual([])
    })

    it('invalida após setStoreValue, setRoutines e chat/usage pendentes', async () => {
      const base = storeMod.getStoreSnapshot()

      storeMod.setStoreValue('theme', { primaryColor: '#123456' })
      const afterTheme = storeMod.getStoreSnapshot()
      expect(afterTheme).not.toBe(base)
      expect(afterTheme.theme.primaryColor).toBe('#123456')
      expect(storeMod.getStoreSnapshot()).toBe(afterTheme)

      storeMod.setRoutines([
        {
          id: 'r1',
          name: 'Tomar água',
          when: { type: 'daily', time: '08:30' },
          action: { tool: 'get_current_time' },
          enabled: true
        }
      ])
      const afterRoutines = storeMod.getStoreSnapshot()
      expect(afterRoutines).not.toBe(afterTheme)
      expect(afterRoutines.routines).toHaveLength(1)

      const persistent = storeMod.getPersistentStore()
      const chat = {
        turns: [{ role: 'user' as const, text: 'oi', at: 1 }]
      }
      persistent.set('chat', chat)

      // A gravação continua adiada, mas o snapshot já reflete o pendente.
      expect(state.writes).not.toContain('chat')
      const afterChat = storeMod.getStoreSnapshot()
      expect(afterChat).not.toBe(afterRoutines)
      expect(afterChat.chat).toEqual(chat)

      const usage = { days: {}, warnedMonths: ['2026-12'] }
      persistent.set('usage', usage)
      expect(state.writes).not.toContain('usage')
      const afterUsage = storeMod.getStoreSnapshot()
      expect(afterUsage).not.toBe(afterChat)
      expect(afterUsage.usage).toEqual(usage)

      // O flush não muda o valor efetivo: a revisão não sobe e a referência vale.
      await storeMod.flushStore()
      expect(state.data.get('chat')).toEqual(chat)
      expect(state.data.get('usage')).toEqual(usage)
      expect(storeMod.getStoreSnapshot()).toBe(afterUsage)
    })

    it('invalida quando uma migração reescreve o valor', () => {
      state.data.set('overlay', {
        ...storeMod.defaultOverlayConfig(),
        hideOnFullscreen: true
      })
      const before = storeMod.getStoreSnapshot()
      expect(before.overlay.hideOnFullscreen).toBe(true)

      // Migrações escrevem direto no store base, fora do BatchedStore.
      runMigration('1.13.0', fakeStore())

      const after = storeMod.getStoreSnapshot()
      expect(after).not.toBe(before)
      expect(after.overlay.hideOnFullscreen).toBe(false)
    })

    it('getStoreValue normaliza somente a chave pedida e cacheia por chave', () => {
      state.reads.length = 0
      const overlay = storeMod.getStoreValue('overlay')
      expect(state.reads).toEqual(['overlay'])
      expect(Object.isFrozen(overlay)).toBe(true)

      // Cache hit: não toca no store nem em outras chaves.
      state.reads.length = 0
      expect(storeMod.getStoreValue('overlay')).toBe(overlay)
      expect(state.reads).toEqual([])

      // Uma escrita nova invalida só a leitura seguinte (mesma revisão global).
      storeMod.setStoreValue('overlay', { visible: true })
      state.reads.length = 0
      expect(storeMod.getStoreValue('overlay')).toMatchObject({ visible: true })
      expect(state.reads).toEqual(['overlay'])
    })

    it('getStoreValue enxerga chat pendente antes do flush', async () => {
      const persistent = storeMod.getPersistentStore()
      const chat = { turns: [{ role: 'model' as const, text: 'olá', at: 2 }] }

      persistent.set('chat', chat)

      expect(storeMod.getStoreValue('chat')).toEqual(chat)
      expect(state.writes).not.toContain('chat')

      await storeMod.flushStore()
      expect(storeMod.getStoreValue('chat')).toEqual(chat)
    })
  })

  describe('persistência em lote de chat/usage', () => {
    function chatState(count: number) {
      return {
        turns: Array.from({ length: count }, (_, index) => ({
          role: index % 2 === 0 ? ('user' as const) : ('model' as const),
          text: `turno-${index}`,
          at: index
        }))
      }
    }

    it('leitura imediatamente após a escrita devolve o valor novo', async () => {
      const persistent = storeMod.getPersistentStore()
      const value = chatState(1)

      persistent.set('chat', value)

      // A API continua síncrona: o pendente é lido antes do disco.
      expect(persistent.get('chat', { turns: [] })).toEqual(value)
      expect(storeMod.getStoreSnapshot().chat).toEqual(value)
      // E o disco ainda não foi tocado: a gravação é adiada.
      expect(state.writes).not.toContain('chat')

      await storeMod.flushStore()
      expect(state.data.get('chat')).toEqual(value)
    })

    it('coalesce múltiplas escritas dentro da janela de debounce', async () => {
      vi.useFakeTimers()
      const persistent = storeMod.getPersistentStore()

      persistent.set('chat', chatState(1))
      persistent.set('chat', chatState(2))
      persistent.set('chat', chatState(3))

      expect(state.writes.filter((key) => key === 'chat')).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(storeMod.STORE_FLUSH_DEBOUNCE_MS)

      // Três `set` no mesmo intervalo viram uma única reescrita do arquivo.
      expect(state.writes.filter((key) => key === 'chat')).toHaveLength(1)
      expect(state.data.get('chat')).toEqual(chatState(3))
      expect(persistent.get('chat', { turns: [] })).toEqual(chatState(3))
    })

    it('grava chat e usage numa única reescrita do arquivo', async () => {
      const persistent = storeMod.getPersistentStore()
      const before = state.commits

      persistent.set('chat', chatState(1))
      persistent.set('usage', { days: {}, warnedMonths: [] })
      await storeMod.flushStore()

      // Um único `set(object)`: as duas chaves quentes no mesmo lote.
      expect(state.commits - before).toBe(1)
      expect(state.data.get('chat')).toEqual(chatState(1))
      expect(state.data.get('usage')).toEqual({ days: {}, warnedMonths: [] })
    })

    it('força a gravação ao atingir o limite de escritas pendentes', async () => {
      vi.useFakeTimers()
      const persistent = storeMod.getPersistentStore()
      const total = storeMod.STORE_FLUSH_MAX_PENDING_WRITES

      for (let index = 1; index <= total; index += 1) {
        persistent.set('chat', chatState(index))
      }

      // Sem avançar o relógio: o limite já enfileirou a gravação.
      await vi.advanceTimersByTimeAsync(0)

      expect(state.writes.filter((key) => key === 'chat')).toHaveLength(1)
      expect(state.data.get('chat')).toEqual(chatState(total))
    })

    it('respeita o teto de espera mesmo com escritas contínuas', async () => {
      vi.useFakeTimers()
      const persistent = storeMod.getPersistentStore()

      // Uma escrita a cada 300ms reiniciaria o debounce para sempre; o teto de
      // 2s precisa vencer sozinho.
      for (let index = 0; index < 6; index += 1) {
        persistent.set('usage', { days: {}, warnedMonths: [`2026-11-${index}`] })
        await vi.advanceTimersByTimeAsync(300)
      }
      expect(state.writes.filter((key) => key === 'usage')).toHaveLength(0)

      persistent.set('usage', { days: {}, warnedMonths: ['2026-11-06'] })
      await vi.advanceTimersByTimeAsync(200)

      // Aos 2.000ms a gravação aconteceu apesar das escritas contínuas.
      expect(state.writes.filter((key) => key === 'usage')).toHaveLength(1)
      expect(state.data.get('usage')).toEqual({ days: {}, warnedMonths: ['2026-11-06'] })
    })

    it('grava a versão mais nova quando uma escrita chega durante o flush', async () => {
      const persistent = storeMod.getPersistentStore()

      persistent.set('chat', chatState(1))
      const flushing = storeMod.flushStore()
      persistent.set('chat', chatState(2))
      await flushing
      await storeMod.flushStore()

      // Nenhuma escrita antiga atropela a mais recente.
      expect(state.data.get('chat')).toEqual(chatState(2))
    })

    it('flushStore persiste tudo e é seguro chamar várias vezes', async () => {
      const persistent = storeMod.getPersistentStore()
      const chat = chatState(2)
      const usage = { days: { '2026-11-26': { input: 10, output: 5, calls: 1 } }, warnedMonths: [] }

      persistent.set('chat', chat)
      persistent.set('usage', usage)

      await Promise.all([storeMod.flushStore(), storeMod.flushStore()])
      await storeMod.flushStore()

      expect(state.data.get('chat')).toEqual(chat)
      expect(state.data.get('usage')).toEqual(usage)

      // Chamada extra sem pendências não reescreve nada.
      const writes = state.writes.length
      await storeMod.flushStore()
      expect(state.writes.length).toBe(writes)
    })
  })
})

describe('schema declarativo (fonte única)', () => {
  /** Normaliza uma chave do schema; `routines` tem normalizador próprio (fora do IPC). */
  function normalize(key: keyof typeof CONFIG_SCHEMA, input: unknown): unknown {
    return key === 'routines'
      ? storeMod.normalizeRoutinesConfig(input)
      : storeMod.normalizeStoreValue(key, input)
  }

  it('toda chave do schema tem normalizador e default derivado dele', () => {
    expect(CONFIG_SCHEMA_COVERS_STORE_KEYS).toBe(true)
    const defaults = storeMod.defaultAbsolemConfig()

    for (const key of CONFIG_KEYS) {
      expect(CONFIG_SCHEMA[key].normalize).toBe(key)
      // O normalizador existe de fato (não é só um rótulo)...
      expect(normalize(key, undefined)).toEqual(defaults[key])
      // ...e o default é exatamente a normalização da entrada vazia.
      expect(normalize(key, {})).toEqual(defaults[key])
    }
  })

  it('defaults e snapshot normalizado respeitam a forma persistida', () => {
    const defaults = storeMod.defaultAbsolemConfig()
    const snapshot = storeMod.getStoreSnapshot()

    for (const key of CONFIG_KEYS) {
      const { shape } = CONFIG_SCHEMA[key]
      expect(matchesSchemaShape(shape, defaults[key])).toBe(true)
      expect(matchesSchemaShape(shape, snapshot[key])).toBe(true)
    }
  })

  it('as migrações cobrem todas as versões declaradas e a versão corrente', () => {
    expect(Object.keys(storeMod.STORE_MIGRATIONS)).toEqual([...SCHEMA_VERSIONS])
    expect(storeMod.STORE_SCHEMA_VERSION).toBe(STORE_SCHEMA_VERSION)
    expect(STORE_SCHEMA_VERSION).toBe(SCHEMA_VERSIONS[SCHEMA_VERSIONS.length - 1])

    for (const key of CONFIG_KEYS) {
      const { since } = CONFIG_SCHEMA[key]
      expect(SCHEMA_VERSIONS).toContain(since)
      expect(typeof storeMod.STORE_MIGRATIONS[since]).toBe('function')
    }
  })
})
