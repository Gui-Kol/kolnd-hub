import { beforeEach, describe, expect, it, vi } from 'vitest'
import { STORE_KEYS } from '../shared/config'
import { THEME_SCALE_MAX, defaultTheme } from '../shared/theme'

const state = vi.hoisted(() => ({
  fail: false,
  data: new Map<string, unknown>(),
  options: undefined as unknown,
  logError: vi.fn()
}))

vi.mock('electron-store', () => ({
  default: class {
    constructor(options?: unknown) {
      state.options = options
      if (state.fail) throw new Error('config.json corrompido')
    }

    get(key: string, defaultValue: unknown): unknown {
      return state.data.has(key) ? state.data.get(key) : defaultValue
    }

    set(key: string, value: unknown): void {
      state.data.set(key, value)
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

interface StoreOptionsShape {
  projectVersion?: string
  migrations?: Record<string, unknown>
}

beforeEach(async () => {
  vi.resetModules()
  state.data.clear()
  state.fail = false
  state.options = undefined
  state.logError.mockClear()
  storeMod = await import('./store')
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

    storeMod.STORE_MIGRATIONS['1.0.0'](store)
    expect(state.data.get('theme')).toEqual({ mode: 'light', accent: '#abcdef' })

    storeMod.STORE_MIGRATIONS['1.1.0'](store)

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

    storeMod.STORE_MIGRATIONS['1.2.0'](store)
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
    storeMod.STORE_MIGRATIONS['1.2.0'](store)
    expect(state.data.get('overlay')).toEqual(migrated)

    // 1.3.0: `accent` vira `primaryColor`; `mode` é descartado; defaults entram.
    storeMod.STORE_MIGRATIONS['1.3.0'](store)
    const migratedTheme = { ...defaultTheme(), primaryColor: '#abcdef' }
    expect(state.data.get('theme')).toEqual(migratedTheme)

    storeMod.STORE_MIGRATIONS['1.3.0'](store)
    expect(state.data.get('theme')).toEqual(migratedTheme)
  })

  it('1.4.0 adiciona teto de tokens, usage e chat preservando a configuração', () => {
    state.data.set('gemini', { model: 'gemini-2.0-flash', temperature: 0.3 })
    const store = fakeStore()

    storeMod.STORE_MIGRATIONS['1.4.0'](store)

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
    storeMod.STORE_MIGRATIONS['1.4.0'](store)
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

      storeMod.STORE_MIGRATIONS['1.16.0'](store)
      expect(state.data.get('gemini')).toMatchObject({ unlimitedUsage: false })

      state.data.set('gemini', {
        ...(state.data.get('gemini') as Record<string, unknown>),
        unlimitedUsage: true
      })
      storeMod.STORE_MIGRATIONS['1.16.0'](store)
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

      storeMod.STORE_MIGRATIONS['1.17.0'](store)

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
      storeMod.STORE_MIGRATIONS['1.17.0'](store)
      expect(state.data.get('overlay')).toEqual(once)
    })
  })

  it('1.6.0 migra screenCapture e preserva telemetry', () => {
    state.data.set('privacy', { telemetry: true, screenCapture: true })
    const store = fakeStore()

    storeMod.STORE_MIGRATIONS['1.6.0'](store)

    const migrated = state.data.get('privacy') as Record<string, unknown>
    expect(migrated).toMatchObject({
      telemetry: true,
      screen: { mode: 'on', proactive: false }
    })
    expect(migrated).not.toHaveProperty('screenCapture')
    expect((migrated.screen as Record<string, unknown>).blocklist).toContain('1password')

    // `false` vira off.
    state.data.set('privacy', { screenCapture: false })
    storeMod.STORE_MIGRATIONS['1.6.0'](store)
    expect(state.data.get('privacy')).toMatchObject({
      telemetry: false,
      screen: { mode: 'off', proactive: false }
    })

    // Idempotente sobre o formato novo.
    state.data.set('privacy', { telemetry: true, screen: { mode: 'ask', proactive: true } })
    storeMod.STORE_MIGRATIONS['1.6.0'](store)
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

    storeMod.STORE_MIGRATIONS['1.7.0'](store)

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
        'memory.delete': 'ask'
      }
    })
    expect(migrated).not.toHaveProperty('computerControl')

    // Categorias válidas já existentes são preservadas; inválidas caem no default.
    state.data.set('permissions', {
      microphone: false,
      paused: false,
      categories: { 'system.power': 'ask', 'uia.control': 'talvez' }
    })
    storeMod.STORE_MIGRATIONS['1.7.0'](store)
    expect(state.data.get('permissions')).toMatchObject({
      categories: { 'system.power': 'ask', 'uia.control': 'allow' }
    })

    // Idempotente.
    const first = state.data.get('permissions')
    storeMod.STORE_MIGRATIONS['1.7.0'](store)
    expect(state.data.get('permissions')).toEqual(first)
  })

  it('1.8.0 adiciona memória ligada por padrão e preserva a escolha existente', () => {
    const store = fakeStore()

    storeMod.STORE_MIGRATIONS['1.8.0'](store)
    expect(state.data.get('memory')).toEqual({
      enabled: true,
      autoExtract: true,
      lastConsolidationAt: null,
      note: ''
    })

    state.data.set('memory', { enabled: false, autoExtract: false, lastConsolidationAt: 123 })
    storeMod.STORE_MIGRATIONS['1.8.0'](store)
    expect(state.data.get('memory')).toEqual({
      enabled: false,
      autoExtract: false,
      lastConsolidationAt: 123,
      note: ''
    })
  })

  it('1.9.0 adiciona pesquisa ligada por padrão e preserva a escolha existente', () => {
    const store = fakeStore()

    storeMod.STORE_MIGRATIONS['1.9.0'](store)
    expect(state.data.get('web')).toEqual({ enabled: true })

    state.data.set('web', { enabled: false })
    storeMod.STORE_MIGRATIONS['1.9.0'](store)
    expect(state.data.get('web')).toEqual({ enabled: false })

    // Idempotente e valor inválido cai no default seguro (ligado).
    state.data.set('web', { enabled: 'não' })
    storeMod.STORE_MIGRATIONS['1.9.0'](store)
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

      storeMod.STORE_MIGRATIONS['1.11.0'](store)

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

      storeMod.STORE_MIGRATIONS['1.11.0'](store)

      const theme = state.data.get('theme') as Record<string, unknown>
      expect(theme.primaryColor).toBe('#123456')
      expect(theme.effectColor).toBe('#abcdef')
      expect(theme.presetId).toBe('classic')
    })

    it('look ausente vira storybook', () => {
      const store = fakeStore()
      state.data.set('theme', { ...v1Classic, presetId: 'neon', look: undefined })

      storeMod.STORE_MIGRATIONS['1.11.0'](store)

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
      storeMod.STORE_MIGRATIONS['1.11.0'](store)
      const once = state.data.get('theme') as Record<string, unknown>

      storeMod.STORE_MIGRATIONS['1.11.0'](store)

      expect(state.data.get('theme')).toEqual(once)
      expect(once.version).toBe(2)
    })
  })

  describe('1.12.0 - modelo de texto e modelo Live', () => {
    it('troca modelo desligado pelo default e preenche liveModel', () => {
      const store = fakeStore()
      state.data.set('gemini', { model: 'gemini-2.0-flash', temperature: 0.3 })

      storeMod.STORE_MIGRATIONS['1.12.0'](store)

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

      storeMod.STORE_MIGRATIONS['1.12.0'](store)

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

      storeMod.STORE_MIGRATIONS['1.12.0'](store)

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
      storeMod.STORE_MIGRATIONS['1.12.0'](store)
      const once = state.data.get('gemini')

      storeMod.STORE_MIGRATIONS['1.12.0'](store)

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

      storeMod.STORE_MIGRATIONS['1.13.0'](store)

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
      storeMod.STORE_MIGRATIONS['1.13.0'](store)
      expect(state.data.get('overlay')).toEqual({
        ...storeMod.defaultOverlayConfig(),
        hideOnFullscreen: false
      })

      const once = state.data.get('overlay')
      storeMod.STORE_MIGRATIONS['1.13.0'](store)
      expect(state.data.get('overlay')).toEqual(once)
    })
  })

  describe('1.14.0 - memória em texto', () => {
    it('adiciona note vazio preservando a configuração existente', () => {
      const store = fakeStore()
      state.data.set('memory', { enabled: false, autoExtract: false, lastConsolidationAt: 456 })

      storeMod.STORE_MIGRATIONS['1.14.0'](store)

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

      storeMod.STORE_MIGRATIONS['1.14.0'](store)
      const once = state.data.get('memory')
      expect(once).toMatchObject({ note: 'Sempre me chame de Gui.' })

      state.data.set('memory', { note: 'x'.repeat(20_000) })
      storeMod.STORE_MIGRATIONS['1.14.0'](store)
      const capped = state.data.get('memory') as { note: string }
      expect(capped.note).toHaveLength(16_000)

      storeMod.STORE_MIGRATIONS['1.14.0'](store)
      expect(state.data.get('memory')).toEqual(capped)
    })
  })

  describe('1.15.0 - permissões padrão solicitadas', () => {
    it('preenche ausentes e preserva escolhas explícitas', () => {
      const store = fakeStore()
      storeMod.STORE_MIGRATIONS['1.15.0'](store)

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
          'memory.delete': 'ask'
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
      storeMod.STORE_MIGRATIONS['1.15.0'](store)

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
})
