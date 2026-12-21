// Testes de fluxo da tela Meu PC (fake DOM + invoke fake, sem DOM real):
// carregamento acessível, 11 abas, ações principais, modais, eventos Tauri,
// fallback de polling, HUD/overlay, erros com retry e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SPEED_TEST_ROUNDS,
  aggregateSpeedTestRounds,
  computePingJitterMs,
  createMeuPcScreen,
  listenTauriEvent
} from './meuPcScreen.mjs'
import {
  attachFakeTauri,
  createFakeDocument,
  createFakeEventBus,
  createFakeWindow,
  deferred,
  findAll,
  findButtonByText,
  flushPromises
} from '../../test/fakeDom.mjs'

const ok = (data) => ({ success: true, data })
const fail = (message = 'Falha simulada.') => ({
  success: false,
  error: { code: 'invalid_argument', message }
})

const NOW = '2026-12-16T12:34:56.000Z'

function defaultStartup() {
  return [
    {
      id: 'run:usuario:OneDrive',
      name: 'OneDrive',
      command: 'C:\\Users\\Exemplo\\OneDrive.exe /background',
      location: 'registro',
      scope: 'usuario',
      status: 'enabled',
      origin: 'run',
      arch: '64',
      editable: true,
      importance: 'critico',
      importanceSource: 'manual'
    },
    {
      id: 'startup-folder:usuario:Steam',
      name: 'Steam',
      command: '"C:\\Steam\\steam.exe" -silent',
      location: 'pasta-inicializacao',
      scope: 'usuario',
      status: 'disabled',
      origin: 'startup-folder',
      editable: true,
      importance: 'opcional',
      importanceSource: 'auto',
      detail: 'Atalho da pasta'
    },
    {
      id: 'run:sistema:Driver',
      name: '',
      command: '',
      location: 'registro',
      scope: 'sistema',
      status: 'enabled',
      origin: 'run',
      arch: '32',
      editable: false,
      importance: 'recomendado',
      importanceSource: 'auto'
    },
    {
      id: 'run:usuario:Inutil',
      name: 'Item Inútil',
      location: 'registro',
      scope: 'usuario',
      status: 'disabled',
      editable: true,
      importance: 'inutil',
      importanceSource: 'auto'
    }
  ]
}

function defaultVideo() {
  return {
    displays: [
      {
        id: '\\\\.\\DISPLAY1',
        name: 'Monitor Principal',
        primary: true,
        width: 1920,
        height: 1080,
        refreshHz: 144,
        resolutions: [
          { width: 2560, height: 1440, recommended: false, refreshRates: [165, 144] },
          { width: 1920, height: 1080, recommended: true, refreshRates: [144, 120, 60] },
          { width: 1280, height: 720, recommended: false, refreshRates: [60] }
        ],
        scale: { current: 125, recommended: 100, options: [100, 125, 150] }
      },
      {
        id: '\\\\.\\DISPLAY2',
        name: 'Secundário',
        primary: false,
        width: null,
        height: null,
        refreshHz: null,
        resolutions: [],
        scale: null
      }
    ],
    scalePercent: 125,
    powerPlan: { id: 'p1', name: 'Equilibrado' },
    powerPlans: [
      { id: 'p1', name: 'Equilibrado' },
      { id: 'p2', name: 'Alto desempenho' }
    ]
  }
}

function defaultWinget() {
  return {
    ok: true,
    items: [
      {
        name: '7-Zip',
        id: '7zip.7zip',
        currentVersion: '23.01',
        availableVersion: '24.09'
      },
      {
        name: '',
        id: 'Mozilla.Firefox',
        currentVersion: '',
        availableVersion: '121.0'
      }
    ],
    fromCache: false
  }
}

function defaultTemp() {
  return {
    roots: ['C:\\Temp'],
    files: [
      { name: 'antigo.tmp', sizeBytes: 2048 },
      { name: 'outro.log', sizeBytes: 1024 }
    ],
    totalFiles: 2,
    totalBytes: 3072,
    truncated: false
  }
}

function defaultPrograms() {
  return [
    {
      id: 'p1',
      name: 'Mozilla Firefox',
      version: '121.0',
      publisher: 'Mozilla',
      estimatedSizeBytes: 250000000,
      scope: 'machine',
      architecture: '64',
      uninstallerSupported: true
    },
    {
      id: 'p2',
      name: 'Absolem',
      version: '',
      publisher: '',
      scope: 'user',
      architecture: '',
      uninstallerSupported: false
    }
  ]
}

function defaultHealth() {
  return [
    {
      at: NOW,
      ramUsedPercent: 55.5,
      cpuTempC: null,
      gpuTempC: null,
      discos: []
    },
    {
      at: 'curto',
      ramUsedPercent: 40,
      cpuTempC: 60,
      gpuTempC: null,
      discos: [{ id: 'system', volumes: [{ letra: 'C:', livrePercent: 70 }] }]
    }
  ]
}

function defaultRamAutoStatus(overrides = {}) {
  return {
    enabled: true,
    intervalMinutes: 10,
    state: 'scheduled',
    running: false,
    minIntervalMinutes: 1,
    maxIntervalMinutes: 60,
    defaultIntervalMinutes: 10,
    nextRunAt: '2026-12-16T12:44:56.000Z',
    nextRunInMs: 600000,
    ...overrides
  }
}

function defaultSpeedTestResult(overrides = {}) {
  return {
    ok: true,
    at: NOW,
    downloadMbps: 120.4,
    uploadMbps: 45.6,
    downloadBytes: 15_000_000,
    uploadBytes: 5_000_000,
    downloadMs: 1000,
    uploadMs: 900,
    latencyMs: 18,
    jitterMs: null,
    ...overrides
  }
}

function defaultRam() {
  return {
    ok: true,
    totalBytes: 16 * 1024 * 1024 * 1024,
    usedBytes: 8 * 1024 * 1024 * 1024,
    usedPercent: 50,
    freeBytes: 8 * 1024 * 1024 * 1024,
    availableBytes: 10 * 1024 * 1024 * 1024,
    cacheBytes: 2 * 1024 * 1024 * 1024,
    standbyBytes: 1024 * 1024 * 1024,
    topProcesses: [
      { pid: 123, name: 'game.exe', workingSetBytes: 2 * 1024 * 1024 * 1024 },
      { pid: 456, name: 'app.exe', workingSetBytes: 512 * 1024 * 1024 }
    ],
    source: 'cim'
  }
}

function defaultBenchmark() {
  return [
    {
      kind: 'cpu',
      score: 123.456,
      threads: 8,
      cpuModel: 'CPU Exemplo',
      capturedAt: NOW
    },
    { kind: 'gpu', score: 98.7, gpuModel: 'GPU Exemplo' },
    { kind: 'x', score: null }
  ]
}

function defaultHwmon() {
  return {
    capturedAt: NOW,
    cpuUsagePercent: 25.5,
    cpuModel: 'CPU Exemplo',
    gpuModel: 'GPU Exemplo',
    gpuUsagePercent: 12.5,
    gpuVramUsedMb: 1024,
    gpuVramTotalMb: 8192,
    gpuTempC: 45,
    ramUsedPercent: 50,
    ramUsedBytes: 8 * 1024 * 1024 * 1024,
    ramTotalBytes: 16 * 1024 * 1024 * 1024,
    systemDiskFreePercent: 70
  }
}

function defaultPowerSchedule() {
  return { active: false, shutdownAt: null, secondsRemaining: null }
}

function defaultHudStatus() {
  return {
    config: {
      shortcut: 'Shift+Insert',
      visible: false,
      width: 300,
      scale: 'normal',
      backgroundOpacity: 60,
      items: {
        fps: true,
        frametime: true,
        process: true,
        'cpu.model': true,
        'cpu.usage': true,
        'cpu.clock': true,
        'cpu.temp': true,
        'cpu.voltage': true,
        'cpu.power': true,
        'gpu.model': true,
        'gpu.usage': true,
        'gpu.clock': true,
        'gpu.temp': true,
        'gpu.power': true,
        'gpu.vram': true,
        'gpu.memClock': true,
        'gpu.fan': true,
        'ram.usage': true,
        'ram.percent': false,
        'ram.clock': false,
        'ram.voltage': false,
        'energy.total': true,
        'energy.cpu': false,
        'energy.gpu': false,
        'energy.platform': false,
        updated: false
      },
      categories: {
        fps: true,
        cpu: true,
        gpu: true,
        ram: true,
        energy: true,
        footer: true
      }
    },
    engineBundled: true,
    fps: { state: 'live', fps: 120, frametimeMs: 8.3, processName: 'game.exe' },
    shortcutRegistered: true,
    captureActivation: 'active'
  }
}

function defaultHealthWindows() {
  return {
    supported: true,
    running: false,
    stage: 'idle',
    percent: null,
    elapsedMs: null,
    cancelRequested: false,
    lastResult: null,
    logPath: 'C:\\ProgramData\\Kolnd Hub\\saude\\ultimo.log'
  }
}

function defaultHealthDiscos() {
  return {
    supported: true,
    at: NOW,
    source: 'basic',
    disks: [
      {
        id: '0',
        nome: 'SSD NVMe',
        tipo: 'nvme',
        saude: 'ok',
        saudeDetalhe: 'Healthy · OK',
        tamanhoBytes: { valor: 1_000_000_000_000 },
        desgaste: { valor: null, motivo: 'requer administrador' },
        horasLigado: { valor: null, motivo: 'requer administrador' },
        temperaturaC: { valor: null, motivo: 'requer administrador' },
        errosLeitura: { valor: null, motivo: 'requer administrador' },
        errosEscrita: { valor: null, motivo: 'requer administrador' },
        volumes: [
          {
            letra: 'C:',
            rotulo: 'Sistema',
            sistemaArquivos: 'NTFS',
            tamanhoBytes: { valor: 1_000 },
            livreBytes: { valor: 500 },
            livrePercent: { valor: 50 },
            tipoUnidade: 'Fixed'
          }
        ]
      }
    ],
    volumesSemDisco: []
  }
}

function defaultHealthDiscosAdmin() {
  return {
    ...defaultHealthDiscos(),
    source: 'admin',
    disks: [
      {
        ...defaultHealthDiscos().disks[0],
        desgaste: { valor: 82 },
        horasLigado: { valor: 1234 },
        temperaturaC: { valor: 45 },
        errosLeitura: { valor: 0 },
        errosEscrita: { valor: 2 }
      }
    ]
  }
}

function defaultHealthTrend() {
  return [
    {
      at: NOW,
      cpuTempC: 55.5,
      gpuTempC: null,
      ramUsedPercent: 50,
      discos: [
        {
          id: '0',
          saude: 'ok',
          desgaste: 12,
          temperaturaC: 40,
          volumes: [{ letra: 'C:', livrePercent: 70 }]
        }
      ]
    }
  ]
}

function defaultHealthAlertas() {
  return { habilitado: false, estados: {} }
}

function createMeuPcFixture(options = {}) {
  const calls = []
  const overrides = { ...(options.overrides ?? {}) }
  const data = {
    startup: defaultStartup(),
    video: defaultVideo(),
    winget: defaultWinget(),
    temp: defaultTemp(),
    programs: defaultPrograms(),
    health: defaultHealth(),
    healthWindows: defaultHealthWindows(),
    healthDiscos: defaultHealthDiscos(),
    healthDiscosAdmin: defaultHealthDiscosAdmin(),
    healthTrend: defaultHealthTrend(),
    healthAlertas: defaultHealthAlertas(),
    ram: defaultRam(),
    ramAuto: defaultRamAutoStatus(),
    speedtest: defaultSpeedTestResult(),
    benchmark: defaultBenchmark(),
    hwmon: defaultHwmon(),
    hud: defaultHudStatus(),
    powerSchedule: defaultPowerSchedule(),
    ...(options.data ?? {})
  }
  const invoke = async (command, args) => {
    calls.push({ command, args })
    if (typeof overrides[command] === 'function') {
      return overrides[command](args, calls, data)
    }
    switch (command) {
      case 'system_startup_get':
        return ok(data.startup)
      case 'system_startup_toggle':
        return ok({ id: args?.payload?.id, enabled: args?.payload?.enabled })
      case 'system_video_get':
        return ok(data.video)
      case 'system_video_power_plan_set': {
        const plan = (data.video?.powerPlans ?? []).find((item) => item.id === args?.payload?.id)
        return ok(plan ?? { id: args?.payload?.id, name: 'Plano' })
      }
      case 'system_video_mode_set':
        return ok({ id: 1, timeoutMs: 10000, deadline: Date.now() + 10000 })
      case 'system_video_scale_set':
        return ok({ id: 2, timeoutMs: 10000, deadline: Date.now() + 10000 })
      case 'system_video_change_confirm':
        return ok({ ok: true, confirmed: true })
      case 'system_video_change_revert':
        return ok({ ok: true })
      case 'system_power_schedule_get':
        return ok(data.powerSchedule)
      case 'system_power_schedule_shutdown': {
        const minutes = Number(args?.minutes)
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
          return fail('Escolha um tempo entre 1 minuto e 24 horas.')
        }
        data.powerSchedule = {
          active: true,
          shutdownAt: Date.now() + minutes * 60 * 1000,
          secondsRemaining: minutes * 60
        }
        return ok({ ok: true, status: data.powerSchedule })
      }
      case 'system_power_cancel_shutdown':
        data.powerSchedule = defaultPowerSchedule()
        return ok({ ok: true, status: data.powerSchedule })
      case 'system_winget_list':
        return ok(data.winget)
      case 'system_winget_upgrade':
        return ok({ ok: true, exitCode: 0, log: '' })
      case 'system_winget_cancel':
        return ok({ ok: true })
      case 'system_speedtest_start':
        return ok(data.speedtest)
      case 'system_speedtest_cancel':
        return ok({ ok: true })
      case 'system_temp_preview':
        return ok(data.temp)
      case 'system_temp_clean':
        return ok({
          ok: true,
          filesRemoved: 2,
          bytesFreed: 2048,
          skippedLocked: 1,
          errors: 0,
          paths: []
        })
      case 'programas_list':
        return ok(data.programs)
      case 'programas_uninstall_one':
        return ok({
          id: args?.payload?.id ?? '',
          name: 'Mozilla Firefox',
          ok: true,
          needsAdmin: false,
          exitCode: 0
        })
      case 'system_health_history':
        return ok(data.health)
      case 'system_health_collect':
        return ok({ historyCount: 3, at: NOW, ramUsedPercent: 50, sample: {} })
      case 'saude_windows_status':
        return ok(data.healthWindows)
      case 'saude_windows_start':
        data.healthWindows = {
          ...defaultHealthWindows(),
          supported: data.healthWindows?.supported !== false,
          running: true,
          stage: 'starting'
        }
        return ok({ supported: true, ok: true })
      case 'saude_windows_cancel':
        if (data.healthWindows?.running) {
          data.healthWindows = { ...data.healthWindows, cancelRequested: true }
        }
        return ok({ ok: true })
      case 'saude_discos_get': {
        const elevated = Boolean(args?.payload?.elevated)
        return ok(elevated ? data.healthDiscosAdmin : data.healthDiscos)
      }
      case 'saude_discos_refresh':
        return ok(data.healthDiscos)
      case 'saude_tendencia_get_history':
        return ok(data.healthTrend)
      case 'saude_tendencia_clear_history':
        data.healthTrend = []
        return ok({ success: true })
      case 'saude_tendencia_get_alertas':
        return ok(data.healthAlertas)
      case 'saude_tendencia_set_alertas': {
        const enabled = Boolean(args?.payload)
        data.healthAlertas = { ...data.healthAlertas, habilitado: enabled }
        return ok({ success: true })
      }
      case 'system_ram_get':
        return ok(data.ram)
      case 'system_ram_optimize':
        return ok({
          ok: true,
          mode: 'trim',
          freedBytes: 1024 * 1024 * 1024,
          trimmedProcesses: 2
        })
      case 'system_ram_auto_get':
        return ok(data.ramAuto)
      case 'system_ram_auto_set': {
        const enabled = Boolean(args?.payload?.enabled)
        const intervalMinutes = Number(args?.payload?.intervalMinutes) || 10
        data.ramAuto = {
          ...defaultRamAutoStatus(),
          ...(data.ramAuto ?? {}),
          enabled,
          intervalMinutes,
          state: enabled ? 'scheduled' : 'disabled',
          running: false,
          nextRunInMs: enabled ? intervalMinutes * 60000 : undefined,
          nextRunAt: enabled ? (data.ramAuto?.nextRunAt ?? NOW) : undefined
        }
        return ok(data.ramAuto)
      }
      case 'system_benchmark_results':
        return ok(data.benchmark)
      case 'system_benchmark_cpu':
        return ok({
          entry: { kind: 'cpu', score: 500.5, threads: 8, cpuModel: 'CPU X', capturedAt: NOW },
          entries: [{ kind: 'cpu', score: 500.5, threads: 8, cpuModel: 'CPU X', capturedAt: NOW }]
        })
      case 'system_benchmark_save_gpu':
        return ok({
          entry: {
            kind: 'gpu',
            score: args?.payload?.score ?? 0,
            gpuModel: 'GPU X',
            capturedAt: NOW
          },
          entries: [
            { kind: 'gpu', score: args?.payload?.score ?? 0, gpuModel: 'GPU X', capturedAt: NOW }
          ]
        })
      case 'system_hwmon_sample':
        return ok(data.hwmon)
      case 'system_hwmon_start':
        return ok({ running: true, intervalMs: args?.payload?.intervalMs ?? 500 })
      case 'system_hwmon_stop':
        return ok({ running: false, intervalMs: 0 })
      case 'system_hud_status':
        return ok(data.hud)
      case 'system_hud_config_set': {
        const payload = args?.payload ?? {}
        data.hud.config = {
          ...data.hud.config,
          ...(payload.items || payload.categories ? {} : payload),
          items: payload.items
            ? { ...(data.hud.config.items ?? {}), ...payload.items }
            : (data.hud.config.items ?? {}),
          categories: payload.categories
            ? { ...(data.hud.config.categories ?? {}), ...payload.categories }
            : (data.hud.config.categories ?? {})
        }
        if (payload.visible === true) data.hud.captureActivation = 'active'
        return ok(data.hud.config)
      }
      case 'system_hud_fps':
        return ok({
          reading: { state: 'live', fps: 144, frametimeMs: 6.9, processName: 'game.exe' },
          engineBundled: true
        })
      case 'system_hud_hotkey_enable':
        return ok({ registered: true })
      case 'system_hud_hotkey_disable':
        return ok({ registered: false })
      default:
        return fail(`Comando desconhecido: ${command}`)
    }
  }
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  attachFakeTauri(win, { invoke, bus })
  const container = doc.createElement('div')
  doc.body.append(container)
  const toastRegion = doc.createElement('div')
  toastRegion.className = 'kolnd-toast-region'
  doc.body.append(toastRegion)
  const screen = createMeuPcScreen({
    doc,
    win,
    container,
    toastRegion,
    ...(options.screenOptions ?? {})
  })
  return { doc, win, bus, calls, invoke, data, screen, container, toastRegion, overrides }
}

function tabButton(fixture, id) {
  return fixture.container.querySelector(`#kolnd-meu-pc-tab-${id}`)
}

function panelOf(fixture, id) {
  return fixture.container.querySelector(`#kolnd-meu-pc-panel-${id}`)
}

function toastMessages(fixture) {
  return fixture.toastRegion
    .querySelectorAll('.kolnd-toast')
    .map((toast) => toast.querySelector('.kolnd-toast__message')?.textContent ?? toast.textContent)
}

function lastToast(fixture) {
  const messages = toastMessages(fixture)
  return messages[messages.length - 1] ?? ''
}

async function startScreen(fixture) {
  await fixture.screen.start()
  await flushPromises()
}

function clickTab(fixture, id) {
  tabButton(fixture, id).dispatch('click')
}

function buttonByText(root, text) {
  return findButtonByText(root, text)
}

function inputById(fixture, id) {
  return fixture.container.querySelector(`#${id}`)
}

test('start mostra placeholder acessível, abas por clique/teclado, cache e reload', async () => {
  const startupDeferred = deferred()
  const fixture = createMeuPcFixture({
    overrides: {
      system_startup_get: () => startupDeferred.promise
    }
  })
  const { screen, container, doc, calls } = fixture

  await screen.start()
  const panel = panelOf(fixture, 'startup')
  assert.equal(tabButton(fixture, 'startup').getAttribute('aria-selected'), 'true')
  assert.equal(panel.hidden, false)
  assert.equal(panel.getAttribute('aria-busy'), 'true')
  const loading = panel.querySelector('.kolnd-meu-pc__loading')
  assert.ok(loading)
  assert.equal(loading.getAttribute('role'), 'status')
  assert.equal(loading.getAttribute('aria-live'), 'polite')

  startupDeferred.resolve(ok(defaultStartup()))
  await flushPromises()
  assert.equal(panel.getAttribute('aria-busy'), 'false')
  assert.match(panel.textContent, /Programas na inicialização/)
  assert.equal(calls.filter((call) => call.command === 'system_startup_get').length, 1)

  // start idempotente.
  await screen.start()
  assert.equal(calls.filter((call) => call.command === 'system_startup_get').length, 1)

  // Clique na mesma aba usa cache (painel já carregado).
  clickTab(fixture, 'startup')
  await flushPromises()
  assert.equal(calls.filter((call) => call.command === 'system_startup_get').length, 1)

  // Troca de aba por clique e por teclado (setas/Home/End) + foco.
  clickTab(fixture, 'video')
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'video')
  assert.equal(panelOf(fixture, 'video').hidden, false)
  assert.equal(panelOf(fixture, 'startup').hidden, true)
  const videoTab = tabButton(fixture, 'video')
  let event = videoTab.dispatch('keydown', { key: 'ArrowRight' })
  await flushPromises()
  assert.equal(event.defaultPrevented, true)
  assert.equal(screen.getActiveTab(), 'winget')
  assert.equal(doc.activeElement, tabButton(fixture, 'winget'))

  event = tabButton(fixture, 'winget').dispatch('keydown', { key: 'ArrowLeft' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'video')
  assert.equal(doc.activeElement, videoTab)

  tabButton(fixture, 'video').dispatch('keydown', { key: 'End' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'hud')

  tabButton(fixture, 'hud').dispatch('keydown', { key: 'Home' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'startup')

  tabButton(fixture, 'startup').dispatch('keydown', { key: 'ArrowLeft' })
  await flushPromises()
  assert.equal(screen.getActiveTab(), 'hud')

  event = tabButton(fixture, 'hud').dispatch('keydown', { key: 'Enter' })
  assert.equal(event.defaultPrevented, false)

  screen.selectTab('inexistente')
  assert.equal(screen.getActiveTab(), 'hud')
  await screen.loadTab('inexistente')
  await flushPromises()

  // "Atualizar" força o recarregamento da aba ativa.
  const before = calls.filter((call) => call.command === 'system_hud_status').length
  buttonByText(container.querySelector('.kolnd-meu-pc__header-actions'), 'Atualizar').dispatch(
    'click'
  )
  await flushPromises()
  assert.equal(calls.filter((call) => call.command === 'system_hud_status').length, before + 1)

  // Voltar a uma aba já carregada não refaz a chamada sem force.
  const videoCalls = calls.filter((call) => call.command === 'system_video_get').length
  clickTab(fixture, 'video')
  await flushPromises()
  assert.equal(calls.filter((call) => call.command === 'system_video_get').length, videoCalls)
})

test('aba Início: render completo, toggle, importância informativa, erros e lista vazia', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { container, screen } = fixture
  let panel = panelOf(fixture, 'startup')
  assert.match(panel.textContent, /4/)
  assert.match(panel.textContent, /Programas na inicialização/)
  assert.match(panel.textContent, /Críticos/)
  assert.match(panel.textContent, /Opcionais\/Inúteis/)
  assert.match(panel.textContent, /importância exibida é informativa/)
  assert.match(panel.textContent, /OneDrive/)
  assert.match(panel.textContent, /Manual/)
  assert.match(panel.textContent, /Sistema/)
  assert.match(panel.textContent, /Pasta de Inicialização/)
  assert.match(panel.textContent, /Atalho da pasta/)
  assert.match(panel.textContent, /Item Inútil/)
  assert.match(panel.textContent, /Pasta de Inicialização|Registro/)
  // A importância é somente informativa: não existe mais seletor na linha do item.
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__item select').length, 0)
  assert.equal(panel.querySelector('select'), null)
  const items = panel.querySelectorAll('.kolnd-meu-pc__item')
  assert.equal(items.length, 4)
  assert.equal(
    items[0].querySelector('.kolnd-meu-pc__code').textContent.includes('OneDrive.exe'),
    true
  )
  assert.equal(items[2].querySelector('.kolnd-meu-pc__code'), null)
  const statusBadges = panel.querySelectorAll('.kolnd-startup__status-badge')
  assert.deepEqual(
    statusBadges.map((badge) => badge.textContent),
    ['Ativado', 'Desativado', 'Ativado', 'Desativado']
  )
  const importanceBadges = panel.querySelectorAll('.kolnd-startup__importance-badge')
  assert.deepEqual(
    importanceBadges.map((badge) => badge.textContent),
    ['Crítico', 'Opcional', 'Recomendado', 'Inútil']
  )
  assert.match(
    importanceBadges[0].getAttribute('aria-label'),
    /Importância informativa: Crítico/
  )
  const readOnlyNote = items[2].querySelector('.kolnd-startup__readonly')
  assert.ok(readOnlyNote)
  assert.match(readOnlyNote.textContent, /Somente leitura/)
  const systemButton = buttonByText(items[2], 'Desativar')
  assert.equal(systemButton.disabled, true)
  assert.match(systemButton.title, /administrador/)

  // Toggle do primeiro item (enabled -> desativado).
  buttonByText(items[0], 'Desativar').dispatch('click')
  await flushPromises()
  const toggleCall = fixture.calls.find((call) => call.command === 'system_startup_toggle')
  assert.deepEqual(toggleCall.args, {
    payload: { id: 'run:usuario:OneDrive', enabled: false }
  })
  assert.equal(lastToast(fixture), 'Item desativado na inicialização.')

  // Ativar item desativado.
  panel = panelOf(fixture, 'startup')
  const refreshedItems = panel.querySelectorAll('.kolnd-meu-pc__item')
  buttonByText(refreshedItems[1], 'Ativar').dispatch('click')
  await flushPromises()
  const secondToggle = fixture.calls
    .filter((call) => call.command === 'system_startup_toggle')
    .at(-1)
  assert.deepEqual(secondToggle.args, {
    payload: { id: 'startup-folder:usuario:Steam', enabled: true }
  })
  assert.equal(lastToast(fixture), 'Item ativado na inicialização.')

  // Erro de toggle vira toast.
  fixture.overrides.system_startup_toggle = () => Promise.resolve(fail('Toggle falhou.'))
  panel = panelOf(fixture, 'startup')
  buttonByText(panel.querySelectorAll('.kolnd-meu-pc__item')[0], 'Desativar').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Toggle falhou.')

  // O frontend não chama mais nenhum comando de alterar importância.
  assert.equal(
    fixture.calls.some((call) => /importance/i.test(call.command)),
    false
  )

  // Lista vazia.
  const emptyFixture = createMeuPcFixture({
    overrides: { system_startup_get: () => Promise.resolve(ok([])) }
  })
  await startScreen(emptyFixture)
  assert.match(
    panelOf(emptyFixture, 'startup').textContent,
    /Nenhum programa de inicialização encontrado\./
  )
})

test('Vídeo e energia: render editável, monitores, planos e estados vazio/parcial', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'video')
  await flushPromises()
  let panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Escala do Windows/)
  assert.match(panel.textContent, /125%/)
  assert.match(panel.textContent, /Equilibrado/)
  assert.match(panel.textContent, /Monitor Principal/)
  assert.match(panel.textContent, /Principal/)
  assert.match(panel.textContent, /1920 × 1080 • 144 Hz/)
  assert.match(panel.textContent, /Equilibrado \(ativo\)/)
  assert.match(panel.textContent, /Alto desempenho/)
  assert.match(panel.textContent, /Resolução de tela/)
  const resolution = inputById(fixture, 'kolnd-video-resolution')
  assert.equal(resolution.value, '1920x1080')
  assert.equal(resolution.querySelectorAll('option').length, 3)
  assert.match(resolution.textContent, /1920 × 1080 \(Recomendado\)/)
  const refresh = inputById(fixture, 'kolnd-video-refresh')
  assert.equal(refresh.value, '144')
  assert.match(refresh.textContent, /144 Hz \(Recomendado\)/)
  const scale = inputById(fixture, 'kolnd-video-scale')
  assert.equal(scale.value, '125')
  assert.match(scale.textContent, /100% \(Recomendado\)/)
  const monitor = inputById(fixture, 'kolnd-video-monitor')
  assert.equal(monitor.value, '\\\\.\\DISPLAY1')
  assert.match(monitor.textContent, /1\. Monitor Principal/)
  assert.match(monitor.textContent, /2\. Secundário/)

  monitor.value = '\\\\.\\DISPLAY2'
  monitor.dispatch('change')
  await flushPromises()
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Secundário/)
  assert.match(panel.textContent, /Resolução não informada/)
  assert.match(panel.textContent, /Resoluções não disponíveis para este monitor\./)
  assert.match(panel.textContent, /Escala não disponível para este monitor\./)
  assert.equal(inputById(fixture, 'kolnd-video-resolution'), null)
  assert.equal(inputById(fixture, 'kolnd-video-scale'), null)

  fixture.overrides.system_video_get = () =>
    Promise.resolve(ok({ displays: [], scalePercent: null, powerPlan: null, powerPlans: [] }))
  await fixture.screen.loadTab('video', true)
  await flushPromises()
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Nenhum adaptador de vídeo foi lido\./)
  assert.match(panel.textContent, /Não foi possível ler o powercfg/)
  assert.match(panel.textContent, /Não foi possível ler os planos de energia do Windows\./)
  assert.equal(panel.querySelector('.kolnd-meu-pc__chips'), null)
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__stat')[0].textContent.includes('—'), true)
})

test('Vídeo e energia: aplica resolução/taxa/escala com confirmação, reversão e erros', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'video')
  await flushPromises()
  const { doc, bus } = fixture

  // Alterar resolução: 144 Hz preservado (2560x1440 aceita 144).
  let select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '2560x1440'
  select.dispatch('change')
  await flushPromises()
  let modeCall = fixture.calls.filter((call) => call.command === 'system_video_mode_set').pop()
  assert.deepEqual(modeCall.args, {
    payload: {
      displayId: '\\\\.\\DISPLAY1',
      width: 2560,
      height: 1440,
      refreshHz: 144
    }
  })
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Manter estas configurações\?/)
  assert.match(modal.textContent, /Aplicado em Monitor Principal: 2560 × 1440 · 144 Hz\./)
  assert.match(modal.textContent, /1920 × 1080 · 144 Hz em 10 s/)
  assert.match(modal.textContent, /Voltando em/)
  assert.equal(inputById(fixture, 'kolnd-video-resolution').disabled, true)

  // Confirmação com spinner (busy) e sucesso.
  const confirmDeferred = deferred()
  fixture.overrides.system_video_change_confirm = () => confirmDeferred.promise
  buttonByText(modal, 'Manter alteração').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_video_change_confirm').length,
    1
  )
  confirmDeferred.resolve(ok({ ok: true, confirmed: true }))
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  let panel = panelOf(fixture, 'video')
  const notice = panel.querySelector('.kolnd-meu-pc__notice')
  assert.ok(notice)
  assert.equal(notice.getAttribute('role'), 'status')
  assert.match(panel.textContent, /Monitor Principal: 2560 × 1440 · 144 Hz\./)
  assert.equal(inputById(fixture, 'kolnd-video-resolution').disabled, false)

  // Escala: percentual enviado; confirmação recusada por timeout já revertido.
  fixture.overrides.system_video_change_confirm = () =>
    Promise.resolve(ok({ ok: true, confirmed: false }))
  select = inputById(fixture, 'kolnd-video-scale')
  select.value = '150'
  select.dispatch('change')
  await flushPromises()
  let scaleCall = fixture.calls.filter((call) => call.command === 'system_video_scale_set').pop()
  assert.deepEqual(scaleCall.args, {
    payload: { displayId: '\\\\.\\DISPLAY1', percent: 150 }
  })
  modal = doc.body.querySelector('.kolnd-modal')
  assert.match(modal.textContent, /Escala de Monitor Principal/)
  assert.match(modal.textContent, /150%/)
  assert.match(modal.textContent, /125%/)
  buttonByText(modal, 'Manter alteração').dispatch('click')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /O tempo para confirmar terminou — a alteração foi revertida\./)
  assert.equal(panel.querySelector('.kolnd-meu-pc__notice').getAttribute('role'), 'alert')
  delete fixture.overrides.system_video_change_confirm

  // Taxa de atualização: altera para 60 Hz e reverte manualmente.
  select = inputById(fixture, 'kolnd-video-refresh')
  assert.ok(select)
  select.value = '60'
  select.dispatch('change')
  await flushPromises()
  modeCall = fixture.calls.filter((call) => call.command === 'system_video_mode_set').pop()
  assert.equal(modeCall.args.payload.width, 1920)
  assert.equal(modeCall.args.payload.height, 1080)
  assert.equal(modeCall.args.payload.refreshHz, 60)
  modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  buttonByText(modal, 'Reverter agora').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_video_change_revert').length,
    1
  )
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Alteração revertida\./)

  // Retorno do backend sem ticket: aplica sem confirmação, com resolução 1280x720 (60 Hz).
  fixture.overrides.system_video_mode_set = () => Promise.resolve(ok({}))
  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Monitor Principal: 1280 × 720 · 60 Hz\./)
  delete fixture.overrides.system_video_mode_set

  // Evento de reversão automática: ok e erro; ids antigos/estranhos são ignorados.
  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  bus.emit('system:display-reverted', { changeId: 999, ok: true })
  await flushPromises()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  bus.emit('system:display-reverted', { changeId: 1, ok: true })
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  panel = panelOf(fixture, 'video')
  assert.match(
    panel.textContent,
    /Nenhuma confirmação em 10 s — voltamos para a configuração anterior\./
  )

  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  bus.emit('system:display-reverted', { changeId: 1, ok: false, error: 'Falha ao voltar.' })
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.match(panelOf(fixture, 'video').textContent, /Falha ao voltar\./)

  // Erro ao aplicar resolução: alerta inline e sem modal.
  fixture.overrides.system_video_mode_set = () => Promise.reject(new Error('Modo recusado.'))
  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  panel = panelOf(fixture, 'video')
  assert.match(panel.textContent, /Modo recusado\./)
  assert.equal(panel.querySelector('.kolnd-meu-pc__notice').getAttribute('role'), 'alert')
  delete fixture.overrides.system_video_mode_set

  // Erro ao aplicar escala e falha na confirmação/reversão.
  fixture.overrides.system_video_scale_set = () =>
    Promise.resolve(ok({ id: 3, deadline: Date.now() + 10000 }))
  select = inputById(fixture, 'kolnd-video-scale')
  select.value = '100'
  select.dispatch('change')
  await flushPromises()
  modal = doc.body.querySelector('.kolnd-modal')
  fixture.overrides.system_video_change_confirm = () => Promise.reject(new Error('confirm falhou'))
  buttonByText(modal, 'Manter alteração').dispatch('click')
  await flushPromises()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  assert.equal(lastToast(fixture), 'confirm falhou')
  assert.match(
    panelOf(fixture, 'video').textContent,
    /Não foi possível confirmar a alteração\. Aguarde a reversão automática\./
  )
  delete fixture.overrides.system_video_change_confirm
  fixture.overrides.system_video_change_revert = () =>
    Promise.resolve(ok({ ok: false, error: 'Revert recusado.' }))
  buttonByText(doc.body.querySelector('.kolnd-modal'), 'Reverter agora').dispatch('click')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.match(panelOf(fixture, 'video').textContent, /Revert recusado\./)
  delete fixture.overrides.system_video_change_revert

  fixture.overrides.system_video_scale_set = () => Promise.reject(new Error('Escala negada.'))
  select = inputById(fixture, 'kolnd-video-scale')
  select.value = '150'
  select.dispatch('change')
  await flushPromises()
  assert.match(panelOf(fixture, 'video').textContent, /Escala negada\./)

  // Fechar o modal (X) também dispara a reversão.
  delete fixture.overrides.system_video_scale_set
  fixture.overrides.system_video_scale_set = () =>
    Promise.resolve(ok({ id: 4, deadline: Date.now() + 10000 }))
  select = inputById(fixture, 'kolnd-video-scale')
  select.value = '150'
  select.dispatch('change')
  await flushPromises()
  const beforeReverts = fixture.calls.filter(
    (call) => call.command === 'system_video_change_revert'
  ).length
  doc.body.querySelector('.kolnd-modal .kolnd-modal__close').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_video_change_revert').length,
    beforeReverts + 1
  )
  delete fixture.overrides.system_video_scale_set

  // Rejeição no revert manual: mantém o aviso e o modal para o timeout agir.
  fixture.overrides.system_video_mode_set = () =>
    Promise.resolve(ok({ id: 5, deadline: Date.now() + 10000 }))
  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  fixture.overrides.system_video_change_revert = () => Promise.reject(new Error('revert caiu'))
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Reverter agora').dispatch('click')
  await flushPromises()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  assert.equal(lastToast(fixture), 'revert caiu')
  assert.match(
    panelOf(fixture, 'video').textContent,
    /Não foi possível reverter a alteração agora\. Aguarde a reversão automática\./
  )
  // O modal continua aberto; limpa pelo evento de timeout.
  bus.emit('system:display-reverted', { changeId: 5, ok: true })
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  delete fixture.overrides.system_video_change_revert
  delete fixture.overrides.system_video_mode_set
})

test('Vídeo e energia: bordas de contagem, escala sem ticket e falha ao recarregar', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'video')
  await flushPromises()
  const { doc, win } = fixture

  // Escala sem ticket (aplicação direta): aviso de sucesso sem modal.
  fixture.overrides.system_video_scale_set = () => Promise.resolve(ok({}))
  let select = inputById(fixture, 'kolnd-video-scale')
  select.value = '150'
  select.dispatch('change')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.match(
    panelOf(fixture, 'video').textContent,
    /Escala de Monitor Principal alterada para 150%\./
  )
  delete fixture.overrides.system_video_scale_set

  // Deadline vencido mostra "Revertendo…" e o tick reagenda o timer.
  fixture.overrides.system_video_scale_set = () =>
    Promise.resolve(ok({ id: 9, deadline: Date.now() - 1000 }))
  select = inputById(fixture, 'kolnd-video-scale')
  select.value = '100'
  select.dispatch('change')
  await flushPromises()
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.match(modal.textContent, /Revertendo…/)
  const pendingTimer = win.timeouts[win.timeouts.length - 1]
  assert.equal(typeof pendingTimer.callback, 'function')
  pendingTimer.callback()
  assert.ok(doc.body.querySelector('.kolnd-modal'))
  delete fixture.overrides.system_video_scale_set

  // Evento de reversão sem mensagem usa fallback amigável.
  fixture.bus.emit('system:display-reverted', { changeId: 9, ok: false })
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.match(
    panelOf(fixture, 'video').textContent,
    /Não foi possível reverter a alteração\. Verifique as configurações de tela\./
  )

  // Falha ao recarregar depois de uma aplicação mantém o aviso de erro do IPC.
  fixture.overrides.system_video_mode_get = undefined
  fixture.overrides.system_video_get = () => Promise.reject(new Error('leitura caiu'))
  fixture.overrides.system_video_mode_set = () => Promise.resolve(ok({ id: 10 }))
  select = inputById(fixture, 'kolnd-video-resolution')
  select.value = '1280x720'
  select.dispatch('change')
  await flushPromises()
  modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  fixture.bus.emit('system:display-reverted', {
    changeId: 10,
    ok: false,
    error: 'Falha real.'
  })
  await flushPromises()
  assert.match(panelOf(fixture, 'video').textContent, /Falha real\./)
  delete fixture.overrides.system_video_get
  delete fixture.overrides.system_video_mode_set
})

test('Vídeo e energia: plano de energia altera com feedback e trata erro', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'video')
  await flushPromises()
  const { doc } = fixture

  let panel = panelOf(fixture, 'video')
  const planButton = findButtonByText(panel, 'Usar este plano')
  assert.ok(planButton)
  assert.equal(planButton.getAttribute('aria-label'), 'Ativar plano Alto desempenho')
  const planDeferred = deferred()
  fixture.overrides.system_video_power_plan_set = () => planDeferred.promise
  planButton.dispatch('click')
  await flushPromises()
  let defaultPlanCall = fixture.calls.filter(
    (call) => call.command === 'system_video_power_plan_set'
  )[0]
  assert.deepEqual(defaultPlanCall.args, { payload: { id: 'p2' } })
  assert.equal(inputById(fixture, 'kolnd-video-resolution').disabled, true)
  planDeferred.resolve(ok({ id: 'p2', name: 'Alto desempenho' }))
  await flushPromises()
  assert.equal(lastToast(fixture), 'Plano de energia alterado para Alto desempenho.')
  assert.equal(inputById(fixture, 'kolnd-video-resolution').disabled, false)

  fixture.overrides.system_video_power_plan_set = () =>
    Promise.reject(new Error('Plano indisponível.'))
  findButtonByText(panelOf(fixture, 'video'), 'Usar este plano').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Plano indisponível.')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
})

test('Atualizações: atualizar todos em fila, cancelar, progresso e detalhes', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'winget')
  await flushPromises()
  let panel = panelOf(fixture, 'winget')
  assert.ok(buttonByText(panel, 'Atualizar todos (2)'))

  // Fila: primeiro ok, segundo erro com log; recarrega lista no final.
  const firstDeferred = deferred()
  const secondDeferred = deferred()
  let calls = 0
  fixture.overrides.system_winget_upgrade = () => {
    calls += 1
    return calls === 1 ? firstDeferred.promise : secondDeferred.promise
  }
  buttonByText(panel, 'Atualizar todos (2)').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  const progress = panel.querySelector('[role="progressbar"]')
  assert.ok(progress)
  assert.equal(progress.getAttribute('aria-valuemax'), '2')
  assert.equal(progress.getAttribute('aria-valuenow'), '0')
  assert.match(panel.textContent, /Atualizando: 7-Zip \(1 de 2\)/)
  assert.equal(buttonByText(panel, 'Verificar atualizações agora').disabled, true)
  firstDeferred.resolve(ok({ ok: true, exitCode: 0, log: 'primeiro ok' }))
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Atualizando: Mozilla\.Firefox \(2 de 2\)/)
  assert.equal(panel.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'), '1')
  secondDeferred.resolve(ok({ ok: false, exitCode: 1603, log: 'saida detalhada' }))
  await flushPromises()
  assert.equal(fixture.calls.filter((call) => call.command === 'system_winget_upgrade').length, 2)
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Fila concluída: 1 atualizado\(s\), 1 com erro\./)
  assert.equal(panel.querySelector('.kolnd-meu-pc__notice').getAttribute('role'), 'status')
  assert.equal(lastToast(fixture), 'Fila concluída: 1 atualizado(s), 1 com erro.')
  assert.match(panel.textContent, /Detalhes/)
  assert.match(panel.textContent, /Código de saída: 1603/)
  assert.match(panel.textContent, /saida detalhada/)
  delete fixture.overrides.system_winget_upgrade
  delete fixture.overrides.system_winget_cancel

  // Fila cancelada no primeiro item (resultado cancelled=true interrompe o loop).
  calls = 0
  const cancelDeferred = deferred()
  fixture.overrides.system_winget_upgrade = () => {
    calls += 1
    return cancelDeferred.promise
  }
  fixture.overrides.system_winget_cancel = () => Promise.resolve(ok({ ok: true }))
  buttonByText(panelOf(fixture, 'winget'), 'Atualizar todos (2)').dispatch('click')
  await flushPromises()
  buttonByText(panelOf(fixture, 'winget'), 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Cancelamento solicitado ao winget.')
  cancelDeferred.resolve(ok({ ok: false, cancelled: true, exitCode: null, log: 'cancelado' }))
  await flushPromises()
  assert.equal(fixture.calls.filter((call) => call.command === 'system_winget_upgrade').length, 3)
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Fila concluída: 0 atualizado\(s\), 1 cancelado\(s\)\./)
  assert.match(panel.textContent, /Cancelado/)
  assert.match(panel.textContent, /cancelado/)
  delete fixture.overrides.system_winget_cancel

  // Erro de rejeição no item da fila e erro sem mensagem.
  fixture.overrides.system_winget_upgrade = () => Promise.reject(new Error('IPC caiu'))
  buttonByText(panelOf(fixture, 'winget'), 'Atualizar todos (2)').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Fila concluída: 0 atualizado\(s\), 2 com erro\./)
  assert.match(panel.textContent, /IPC caiu/)
  delete fixture.overrides.system_winget_upgrade

  // Erro de listagem oferece "Tentar novamente" que recarrega a aba.
  fixture.overrides.system_winget_list = () =>
    Promise.resolve(ok({ ok: false, error: 'winget quebrado.', items: [] }))
  await fixture.screen.loadTab('winget', true)
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /winget quebrado\./)
  fixture.overrides.system_winget_list = () => Promise.resolve(ok(defaultWinget()))
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  await flushPromises()
  assert.ok(panelOf(fixture, 'winget').querySelector('.kolnd-meu-pc__item'))
})

test('Atualizações: seleção por item, contador, lote selecionado, busy e reset', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'winget')
  await flushPromises()
  const { doc } = fixture
  let panel = panelOf(fixture, 'winget')

  // Estado inicial: checkboxes acessíveis, contador zerado e lote desabilitado.
  let checks = panel.querySelectorAll('.kolnd-winget-check')
  assert.equal(checks.length, 2)
  assert.equal(checks[0].getAttribute('role'), 'checkbox')
  assert.equal(checks[0].getAttribute('aria-checked'), 'false')
  assert.match(checks[0].getAttribute('aria-label'), /Selecionar atualização 7-Zip/)
  assert.match(checks[1].getAttribute('aria-label'), /Selecionar atualização Mozilla\.Firefox/)
  assert.match(panel.textContent, /0 itens selecionados/)
  let batchButton = buttonByText(panel, 'Atualizar selecionados')
  assert.ok(batchButton)
  assert.equal(batchButton.disabled, true)
  // Ações existentes continuam presentes: individual e "Atualizar todos".
  assert.ok(buttonByText(panel, 'Atualizar todos (2)'))
  assert.equal(
    findAll(panel, (node) => node.tagName === 'BUTTON' && node.textContent.trim() === 'Atualizar')
      .length,
    2
  )

  // Selecionar o primeiro item: aria-checked, contador, habilitação, foco e destaque.
  checks[0].dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  checks = panel.querySelectorAll('.kolnd-winget-check')
  assert.equal(checks[0].getAttribute('aria-checked'), 'true')
  assert.equal(checks[1].getAttribute('aria-checked'), 'false')
  assert.match(panel.textContent, /1 item selecionado/)
  assert.equal(buttonByText(panel, 'Atualizar selecionados').disabled, false)
  assert.equal(
    panel.querySelectorAll('.kolnd-winget-item')[0].getAttribute('data-selected'),
    'true'
  )
  assert.equal(doc.activeElement, checks[0])

  // Selecionar o segundo e depois desmarcar o primeiro.
  checks[1].dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /2 itens selecionados/)
  panel.querySelectorAll('.kolnd-winget-check')[0].dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.equal(
    panel.querySelectorAll('.kolnd-winget-check')[0].getAttribute('aria-checked'),
    'false'
  )
  assert.equal(
    panel.querySelectorAll('.kolnd-winget-check')[1].getAttribute('aria-checked'),
    'true'
  )
  assert.match(panel.textContent, /1 item selecionado/)

  // Lote selecionado envia só o item marcado; busy bloqueia checkbox/edição.
  const selectedDeferred = deferred()
  fixture.overrides.system_winget_upgrade = () => selectedDeferred.promise
  buttonByText(panel, 'Atualizar selecionados').dispatch('click')
  await flushPromises()
  const upgradeCalls = fixture.calls.filter((call) => call.command === 'system_winget_upgrade')
  assert.equal(upgradeCalls.length, 1)
  assert.deepEqual(upgradeCalls[0].args, { payload: { id: 'Mozilla.Firefox' } })
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Atualizando: Mozilla\.Firefox \(1 de 1\)/)
  assert.equal(panel.querySelector('[role="progressbar"]').getAttribute('aria-valuemax'), '1')
  assert.equal(buttonByText(panel, 'Atualizar selecionados').disabled, true)
  assert.equal(buttonByText(panel, 'Atualizar todos (2)').disabled, true)
  const busyCheck = panel.querySelectorAll('.kolnd-winget-check')[1]
  assert.equal(busyCheck.disabled, true)
  busyCheck.dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.equal(
    panel.querySelectorAll('.kolnd-winget-check')[1].getAttribute('aria-checked'),
    'true'
  )
  assert.match(panel.textContent, /1 item selecionado/)
  selectedDeferred.resolve(ok({ ok: true, exitCode: 0, log: 'ok' }))
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Lote concluído: 1 atualizado\(s\)\./)
  assert.equal(lastToast(fixture), 'Lote concluído: 1 atualizado(s).')
  // Recarregar a lista zera a seleção.
  assert.match(panel.textContent, /0 itens selecionados/)
  assert.equal(buttonByText(panel, 'Atualizar selecionados').disabled, true)
  delete fixture.overrides.system_winget_upgrade

  // Cancelamento no lote selecionado interrompe a fila.
  panel.querySelectorAll('.kolnd-winget-check')[0].dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  const cancelDeferred = deferred()
  fixture.overrides.system_winget_upgrade = () => cancelDeferred.promise
  fixture.overrides.system_winget_cancel = () => Promise.resolve(ok({ ok: true }))
  buttonByText(panel, 'Atualizar selecionados').dispatch('click')
  await flushPromises()
  buttonByText(panelOf(fixture, 'winget'), 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Cancelamento solicitado ao winget.')
  cancelDeferred.resolve(ok({ ok: false, cancelled: true, exitCode: null, log: 'cancelado' }))
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Lote concluído: 0 atualizado\(s\), 1 cancelado\(s\)\./)
  assert.equal(fixture.calls.filter((call) => call.command === 'system_winget_upgrade').length, 2)
  delete fixture.overrides.system_winget_cancel
  delete fixture.overrides.system_winget_upgrade

  // Erro no item do lote vira resumo com erro e detalhes.
  panel.querySelectorAll('.kolnd-winget-check')[0].dispatch('click')
  await flushPromises()
  fixture.overrides.system_winget_upgrade = () => Promise.reject(new Error('Lote falhou.'))
  buttonByText(panelOf(fixture, 'winget'), 'Atualizar selecionados').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Lote concluído: 0 atualizado\(s\), 1 com erro\./)
  assert.match(panel.textContent, /Lote falhou\./)
  delete fixture.overrides.system_winget_upgrade

  // Item em busy no "Atualizar" individual não pode ser (des)selecionado.
  panel.querySelectorAll('.kolnd-winget-check')[0].dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  const singleDeferred = deferred()
  fixture.overrides.system_winget_upgrade = () => singleDeferred.promise
  buttonByText(panel.querySelectorAll('.kolnd-winget-item')[0], 'Atualizar').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  const singleCheck = panel.querySelectorAll('.kolnd-winget-check')[0]
  assert.equal(singleCheck.disabled, true)
  singleCheck.dispatch('click')
  await flushPromises()
  assert.equal(
    panelOf(fixture, 'winget')
      .querySelectorAll('.kolnd-winget-check')[0]
      .getAttribute('aria-checked'),
    'true'
  )
  singleDeferred.resolve(ok({ ok: true, exitCode: 0, log: '' }))
  await flushPromises()
  delete fixture.overrides.system_winget_upgrade

  // Recarregar a aba (force) zera a seleção.
  panel = panelOf(fixture, 'winget')
  panel.querySelectorAll('.kolnd-winget-check')[0].dispatch('click')
  await flushPromises()
  assert.match(panelOf(fixture, 'winget').textContent, /1 item selecionado/)
  await fixture.screen.loadTab('winget', true)
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /0 itens selecionados/)
  assert.equal(buttonByText(panel, 'Atualizar selecionados').disabled, true)
})

test('Programas: desinstalar com confirmação, sucesso, admin, erro e cancelamento', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'programs')
  await flushPromises()
  const { doc } = fixture

  let panel = panelOf(fixture, 'programs')
  let items = panel.querySelectorAll('.kolnd-meu-pc__item')
  assert.equal(items.length, 2)
  const uninstallButtons = findAll(
    panel,
    (node) => node.tagName === 'BUTTON' && node.textContent.trim() === 'Desinstalar'
  )
  assert.equal(uninstallButtons.length, 1)
  assert.equal(uninstallButtons[0].getAttribute('aria-label'), 'Desinstalar Mozilla Firefox')

  // Cancelar no modal não chama IPC.
  uninstallButtons[0].dispatch('click')
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Desinstalar programa\?/)
  assert.match(modal.textContent, /Mozilla Firefox/)
  assert.match(modal.textContent, /Mozilla • v121\.0/)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.equal(
    fixture.calls.filter((call) => call.command === 'programas_uninstall_one').length,
    0
  )

  // Confirmar: busy durante a chamada e lista atualizada (item removido).
  const uninstallDeferred = deferred()
  fixture.overrides.programas_uninstall_one = () => uninstallDeferred.promise
  buttonByText(panel, 'Desinstalar').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Desinstalar agora').dispatch('click')
  await flushPromises()
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  const uninstallCall = fixture.calls.find((call) => call.command === 'programas_uninstall_one')
  assert.deepEqual(uninstallCall.args, { payload: { id: 'p1', elevated: false } })
  panel = panelOf(fixture, 'programs')
  assert.match(panel.textContent, /Desinstalando…/)
  assert.match(panel.textContent, /Desinstalando Mozilla Firefox…/)
  const busyButtons = findAll(
    panel,
    (node) => node.tagName === 'BUTTON' && node.textContent.trim() === 'Desinstalando…'
  )
  assert.equal(busyButtons[0].disabled, true)
  fixture.data.programs = [fixture.data.programs[1]]
  uninstallDeferred.resolve(
    ok({ id: 'p1', name: 'Mozilla Firefox', ok: true, needsAdmin: false, exitCode: 0 })
  )
  await flushPromises()
  assert.equal(lastToast(fixture), 'Mozilla Firefox desinstalado.')
  panel = panelOf(fixture, 'programs')
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__item').length, 1)
  assert.doesNotMatch(panel.textContent, /Mozilla Firefox/)
  delete fixture.overrides.programas_uninstall_one

  // Restaura lista com 2 itens para os próximos cenários.
  fixture.data.programs = defaultPrograms()
  await fixture.screen.loadTab('programs', true)
  await flushPromises()
  panel = panelOf(fixture, 'programs')

  // Precisa de administrador: badge, botão elevado e confirmação com UAC.
  fixture.overrides.programas_uninstall_one = () =>
    Promise.resolve(
      ok({
        id: 'p1',
        name: 'Mozilla Firefox',
        ok: false,
        needsAdmin: true,
        exitCode: null,
        error: 'O desinstalador precisa de permissão de administrador.',
        detail: 'saida admin'
      })
    )
  buttonByText(panel, 'Desinstalar').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Desinstalar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'programs')
  assert.equal(lastToast(fixture), 'O desinstalador precisa de permissão de administrador.')
  assert.match(panel.textContent, /Precisa de administrador/)
  assert.match(panel.textContent, /saida admin/)
  const elevatedButton = buttonByText(panel, 'Executar como administrador')
  assert.ok(elevatedButton)
  elevatedButton.dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  assert.match(modal.textContent, /Desinstalar com permissão de administrador\?/)
  assert.match(modal.textContent, /UAC/)
  const elevatedDeferred = deferred()
  fixture.overrides.programas_uninstall_one = () => elevatedDeferred.promise
  buttonByText(modal, 'Desinstalar agora').dispatch('click')
  await flushPromises()
  const elevatedCall = fixture.calls
    .filter((call) => call.command === 'programas_uninstall_one')
    .pop()
  assert.deepEqual(elevatedCall.args, { payload: { id: 'p1', elevated: true } })
  elevatedDeferred.resolve(
    ok({
      id: 'p1',
      name: 'Mozilla Firefox',
      ok: true,
      needsAdmin: false,
      exitCode: 3010,
      needsReboot: true
    })
  )
  await flushPromises()
  assert.equal(lastToast(fixture), 'Mozilla Firefox desinstalado. Reinicie o PC para concluir.')
  delete fixture.overrides.programas_uninstall_one

  // Erro com laudo e erro de IPC.
  fixture.overrides.programas_uninstall_one = () =>
    Promise.resolve(
      ok({
        id: 'p1',
        name: 'Mozilla Firefox',
        ok: false,
        needsAdmin: false,
        exitCode: 1603,
        error: 'O Windows não conseguiu desinstalar (código 1603).',
        detail: 'linha 1\nlinha 2'
      })
    )
  buttonByText(panelOf(fixture, 'programs'), 'Desinstalar').dispatch('click')
  buttonByText(doc.body.querySelector('.kolnd-modal'), 'Desinstalar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'programs')
  assert.equal(lastToast(fixture), 'O Windows não conseguiu desinstalar (código 1603).')
  assert.match(panel.textContent, /Erro/)
  assert.match(panel.textContent, /linha 1/)
  assert.ok(panel.querySelector('.kolnd-meu-pc__log'))

  fixture.overrides.programas_uninstall_one = () => Promise.reject(new Error('uninstall caiu'))
  buttonByText(panelOf(fixture, 'programs'), 'Desinstalar').dispatch('click')
  buttonByText(doc.body.querySelector('.kolnd-modal'), 'Desinstalar agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'uninstall caiu')
  assert.match(panelOf(fixture, 'programs').textContent, /uninstall caiu/)
  delete fixture.overrides.programas_uninstall_one

  // Resultado sem nome/mensagem e falha no reload mantendo a lista.
  fixture.overrides.programas_uninstall_one = () =>
    Promise.resolve(ok({ id: 'p1', ok: false, needsAdmin: false, exitCode: null }))
  fixture.overrides.programas_list = () => Promise.reject(new Error('lista caiu'))
  buttonByText(panelOf(fixture, 'programs'), 'Desinstalar').dispatch('click')
  buttonByText(doc.body.querySelector('.kolnd-modal'), 'Desinstalar agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível desinstalar Mozilla Firefox.')
  assert.ok(panelOf(fixture, 'programs').querySelector('.kolnd-meu-pc__item'))
  delete fixture.overrides.programas_list
  delete fixture.overrides.programas_uninstall_one
})

test('Atualizações (winget): lista, verificar, cancelar, atualizar/busy, estados e erros', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'winget')
  await flushPromises()
  const { container } = fixture
  let panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /2 atualizações disponíveis\./)
  assert.match(panel.textContent, /7-Zip/)
  assert.match(panel.textContent, /23\.01 → 24\.09/)
  assert.match(panel.textContent, /Mozilla\.Firefox/)
  assert.match(panel.textContent, /\? → 121\.0/)

  // Verificar agora mostra placeholder acessível e envia force: true.
  const listDeferred = deferred()
  let forceMode = false
  fixture.overrides.system_winget_list = (args) => {
    if (args?.force) {
      forceMode = true
      return listDeferred.promise
    }
    return Promise.resolve(ok(defaultWinget()))
  }
  buttonByText(panel, 'Verificar atualizações agora').dispatch('click')
  const loading = panelOf(fixture, 'winget').querySelector('.kolnd-meu-pc__loading')
  assert.ok(loading)
  assert.equal(loading.getAttribute('role'), 'status')
  assert.equal(panelOf(fixture, 'winget').getAttribute('aria-busy'), 'true')
  assert.equal(forceMode, true)
  listDeferred.resolve(ok({ ...defaultWinget(), fromCache: true }))
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /do cache de 10 min/)
  assert.equal(panel.getAttribute('aria-busy'), 'false')

  // Cancelar: ok, recusa com erro, recusa sem erro e rejeição.
  buttonByText(panel, 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Cancelamento solicitado ao winget.')

  fixture.overrides.system_winget_cancel = () =>
    Promise.resolve(ok({ ok: false, error: 'Nada rodando.' }))
  buttonByText(panel, 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Nada rodando.')

  fixture.overrides.system_winget_cancel = () => Promise.resolve(ok({ ok: false }))
  buttonByText(panel, 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Nenhuma atualização em andamento.')

  fixture.overrides.system_winget_cancel = () => Promise.reject(new Error('cancel falhou'))
  buttonByText(panel, 'Cancelar atualização em andamento').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'cancel falhou')
  delete fixture.overrides.system_winget_cancel

  // Atualizar item: estado busy, clique duplicado ignorado, sucesso e reload.
  const upgradeDeferred = deferred()
  fixture.overrides.system_winget_upgrade = () => upgradeDeferred.promise
  fixture.overrides.system_winget_list = () => Promise.resolve(ok(defaultWinget()))
  const upgradeButton = buttonByText(panel, 'Atualizar')
  upgradeButton.dispatch('click')
  assert.equal(fixture.calls.filter((call) => call.command === 'system_winget_upgrade').length, 1)
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Atualizando…/)
  const disabledButtons = findAll(
    panel,
    (node) => node.tagName === 'BUTTON' && node.textContent.trim() === 'Atualizando…'
  )
  assert.equal(disabledButtons[0].disabled, true)
  // Clique duplicado no botão antigo é ignorado pelo guard de busy.
  upgradeButton.dispatch('click')
  assert.equal(fixture.calls.filter((call) => call.command === 'system_winget_upgrade').length, 1)
  upgradeDeferred.resolve(ok({ ok: true, exitCode: 0, log: '' }))
  await flushPromises()
  const upgradeCall = fixture.calls.find((call) => call.command === 'system_winget_upgrade')
  assert.deepEqual(upgradeCall.args, { payload: { id: '7zip.7zip' } })
  assert.equal(lastToast(fixture), '7-Zip atualizado com sucesso.')

  // Resultado ok:false e rejeição.
  panel = panelOf(fixture, 'winget')
  fixture.overrides.system_winget_upgrade = () =>
    Promise.resolve(ok({ ok: false, error: 'Falhou o pacote.' }))
  buttonByText(panel, 'Atualizar').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Falhou o pacote.')

  panel = panelOf(fixture, 'winget')
  fixture.overrides.system_winget_upgrade = () => Promise.reject(new Error('upgrade caiu'))
  buttonByText(panel, 'Atualizar').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'upgrade caiu')

  // finally: falha no reload cai em renderWinget(panel) sem quebrar.
  panel = panelOf(fixture, 'winget')
  fixture.overrides.system_winget_upgrade = () => Promise.resolve(ok({ ok: true }))
  fixture.overrides.system_winget_list = () => Promise.reject(new Error('list caiu'))
  buttonByText(panel, 'Atualizar').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), '7-Zip atualizado com sucesso.')
  assert.ok(panelOf(fixture, 'winget').querySelector('.kolnd-meu-pc__item'))

  // Resultado sem itens / winget ausente / erro / wingetMissing.
  fixture.overrides.system_winget_list = () =>
    Promise.resolve(ok({ ok: true, items: [], fromCache: true }))
  await fixture.screen.loadTab('winget', true)
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /Nenhuma atualização disponível/)
  assert.match(panel.textContent, /Todos os programas gerenciados pelo winget estão em dia\./)

  fixture.overrides.system_winget_list = () =>
    Promise.resolve(ok({ ok: false, wingetMissing: true, items: [] }))
  await fixture.screen.loadTab('winget', true)
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /O winget não está instalado neste PC\./)
  assert.match(panel.textContent, /Instale o Gerenciador de Aplicativos \(winget\)/)

  fixture.overrides.system_winget_list = () =>
    Promise.resolve(ok({ ok: false, error: 'winget quebrado.', items: [] }))
  await fixture.screen.loadTab('winget', true)
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  assert.match(panel.textContent, /winget quebrado\./)
  assert.equal(panel.querySelector('.kolnd-meu-pc__empty'), null)

  // Erro ao verificar agora mostra ErrorState com retry e recarrega.
  fixture.overrides.system_winget_list = () => Promise.reject(new Error('verificar falhou'))
  buttonByText(panelOf(fixture, 'winget'), 'Verificar atualizações agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'winget')
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /verificar falhou/)
  fixture.overrides.system_winget_list = () => Promise.resolve(ok(defaultWinget()))
  buttonByText(alert, 'Tentar novamente').dispatch('click')
  await flushPromises()
  assert.ok(panelOf(fixture, 'winget').querySelector('.kolnd-meu-pc__item'))
  assert.ok(container)
})

test('Rede e Limpeza: render, estado vazio, modal e erros', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { doc } = fixture

  assert.equal(tabButton(fixture, 'network').textContent, 'Rede')
  const callsBefore = fixture.calls.length
  clickTab(fixture, 'network')
  await flushPromises()
  let panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /Teste de rede/)
  assert.match(panel.textContent, /Nenhum teste de rede realizado ainda\./)
  assert.match(panel.textContent, /download, upload e ping/)
  assert.ok(buttonByText(panel, 'Testar rede'))
  assert.equal(panel.querySelector('input'), null)
  assert.equal(panel.querySelector('[role="alert"]'), null)
  // A aba Rede não consulta adaptadores nem comandos legados ao carregar.
  const networkCalls = fixture.calls
    .slice(callsBefore)
    .filter((call) => call.command.startsWith('system_network') || call.command.startsWith('rede_'))
  assert.equal(networkCalls.length, 0)

  fixture.overrides.system_speedtest_start = () => Promise.reject(new Error('rede indisponível'))
  buttonByText(panel, 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.querySelector('[role="alert"]').textContent, /rede indisponível/)
  assert.ok(buttonByText(panel, 'Tentar novamente'))
  delete fixture.overrides.system_speedtest_start
  await fixture.screen.loadTab('network', true)
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.ok(buttonByText(panel, 'Tentar novamente'))

  // Limpeza: preview com lista, modal, limpar e fechar.
  clickTab(fixture, 'temp')
  await flushPromises()
  panel = panelOf(fixture, 'temp')
  assert.match(panel.textContent, /2 arquivos antigos/)
  assert.match(panel.textContent, /antigo\.tmp/)
  assert.match(panel.textContent, /2,00 KB/)
  buttonByText(panel, 'Limpar arquivos temporários').dispatch('click')
  let modal = doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Limpar arquivos temporários\?/)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)

  buttonByText(panel, 'Limpar arquivos temporários').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Limpar agora').dispatch('click')
  await flushPromises()
  const cleanCall = fixture.calls.find((call) => call.command === 'system_temp_clean')
  assert.ok(cleanCall)
  assert.equal(
    lastToast(fixture),
    '2 arquivos removidos (2,00 KB liberados). 1 item em uso foi ignorado.'
  )
  modal.querySelector('.kolnd-modal__close').dispatch('click')
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)

  // Resultado de limpeza com erro e rejeição.
  panel = panelOf(fixture, 'temp')
  fixture.overrides.system_temp_clean = () =>
    Promise.resolve(ok({ ok: false, error: 'Permissão negada.' }))
  buttonByText(panel, 'Limpar arquivos temporários').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Limpar agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Permissão negada.')
  modal.querySelector('.kolnd-modal__close').dispatch('click')

  fixture.overrides.system_temp_clean = () => Promise.reject(new Error('clean caiu'))
  buttonByText(panelOf(fixture, 'temp'), 'Limpar arquivos temporários').dispatch('click')
  modal = doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Limpar agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'clean caiu')
  modal.querySelector('.kolnd-modal__close').dispatch('click')

  // Preview vazio/erro/truncado/lista grande (limite de 80).
  fixture.overrides.system_temp_preview = () =>
    Promise.resolve(ok({ totalFiles: 0, totalBytes: 0, files: [], truncated: false }))
  await fixture.screen.loadTab('temp', true)
  await flushPromises()
  panel = panelOf(fixture, 'temp')
  assert.match(panel.textContent, /Nenhum arquivo temporário com mais de 24 h/)
  assert.equal(buttonByText(panel, 'Limpar arquivos temporários').disabled, true)

  fixture.overrides.system_temp_preview = () => Promise.resolve(ok({ error: 'Sem acesso a TEMP.' }))
  await fixture.screen.loadTab('temp', true)
  await flushPromises()
  panel = panelOf(fixture, 'temp')
  assert.match(panel.textContent, /Sem acesso a TEMP\./)
  assert.equal(buttonByText(panel, 'Limpar arquivos temporários').disabled, true)

  const manyFiles = Array.from({ length: 81 }, (_, index) => ({
    name: `arquivo-${index}.tmp`,
    sizeBytes: 100
  }))
  fixture.overrides.system_temp_preview = () =>
    Promise.resolve(ok({ totalFiles: 1, totalBytes: 100, files: manyFiles, truncated: true }))
  await fixture.screen.loadTab('temp', true)
  await flushPromises()
  panel = panelOf(fixture, 'temp')
  assert.match(
    panel.textContent,
    /1 arquivo antigo \(100 B\) podem ser removidos \(lista parcial\)\./
  )
  assert.match(panel.textContent, /Mostrando os primeiros 80 arquivos\./)
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__file-row').length, 80)
})

test('Programas, Saúde e Memória: render, busca, ações e erros', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { container } = fixture

  // Programas: busca sem acento, contagens, vazio e truncado (>300).
  clickTab(fixture, 'programs')
  await flushPromises()
  let panel = panelOf(fixture, 'programs')
  assert.match(panel.textContent, /2 de 2 programas/)
  assert.match(panel.textContent, /Desinstalador disponível/)
  assert.match(panel.textContent, /Sem desinstalador suportado/)
  assert.match(panel.textContent, /Mozilla/)
  assert.match(panel.textContent, /238 MB/)
  assert.match(panel.textContent, /Usuário/)
  assert.match(panel.textContent, /Máquina/)
  const searchInput = panel.querySelector('.kolnd-search__input')
  searchInput.value = 'fire'
  searchInput.dispatch('input')
  panel = panelOf(fixture, 'programs')
  assert.match(panel.textContent, /1 programa encontrado/)
  assert.match(panel.textContent, /Mozilla Firefox/)
  searchInput.value = 'zzz'
  searchInput.dispatch('input')
  assert.match(panelOf(fixture, 'programs').textContent, /Nenhum programa corresponde à busca\./)

  const manyPrograms = Array.from({ length: 301 }, (_, index) => ({
    id: `p${index}`,
    name: `Programa ${index}`,
    version: '',
    publisher: '',
    scope: 'machine',
    architecture: '',
    uninstallerSupported: true
  }))
  fixture.overrides.programas_list = () => Promise.resolve(ok(manyPrograms))
  await fixture.screen.loadTab('programs', true)
  await flushPromises()
  panel = panelOf(fixture, 'programs')
  const clearedSearch = panel.querySelector('.kolnd-search__input')
  clearedSearch.value = ''
  clearedSearch.dispatch('input')
  panel = panelOf(fixture, 'programs')
  assert.match(panel.textContent, /Mostrando os primeiros 300 programas; refine a busca\./)
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__item').length, 300)

  // Saúde: histórico com/sem volume, coletar sucesso e erro, vazio.
  clickTab(fixture, 'health')
  await flushPromises()
  panel = panelOf(fixture, 'health')
  assert.ok(panel.querySelector('.kolnd-health-card--history'))
  assert.match(panel.textContent, /RAM em uso/)
  assert.match(panel.textContent, /55,5%/)
  assert.match(panel.textContent, /Disco do sistema/)
  assert.match(panel.textContent, /Temperaturas/)
  assert.match(panel.textContent, /Disco C: livre|disco C:/)
  buttonByText(panel, 'Coletar amostra agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Amostra coletada (3 no histórico local).')
  fixture.overrides.system_health_collect = () => Promise.reject(new Error('coleta falhou'))
  buttonByText(panelOf(fixture, 'health'), 'Coletar amostra agora').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'coleta falhou')

  fixture.overrides.system_health_history = () => Promise.resolve(ok([]))
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  assert.match(
    panelOf(fixture, 'health').textContent,
    /Nenhuma amostra de saúde registrada ainda\./
  )

  fixture.overrides.system_health_history = () =>
    Promise.resolve(
      ok([
        {
          at: NOW,
          ramUsedPercent: 70,
          cpuTempC: 55,
          gpuTempC: null,
          discos: [{ id: 'system', volumes: [{ letra: 'D:', livrePercent: 30 }] }]
        }
      ])
    )
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Disponíveis/)
  assert.match(panel.textContent, /Disco D: livre/)
  assert.match(panel.textContent, /disco D: 30,0% livre/)

  // Memória: snapshot completo, otimizar sem UAC e erros.
  clickTab(fixture, 'ram')
  await flushPromises()
  panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Memória em uso/)
  assert.match(panel.textContent, /50,0%/)
  assert.match(panel.textContent, /Disponível/)
  assert.match(panel.textContent, /Cache/)
  assert.match(panel.textContent, /Standby/)
  assert.match(panel.textContent, /Maiores consumidores de memória/)
  assert.match(panel.textContent, /game\.exe \(PID 123\)/)
  assert.equal(Number(panel.querySelector('.kolnd-meu-pc__progress').value), 50)
  buttonByText(panel, 'Otimizar working sets').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Working sets liberados (2 processos): 1,00 GB disponíveis.')

  fixture.overrides.system_ram_optimize = () =>
    Promise.resolve(ok({ ok: false, error: 'Sem permissão.' }))
  buttonByText(panelOf(fixture, 'ram'), 'Otimizar working sets').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Sem permissão.')

  fixture.overrides.system_ram_optimize = () => Promise.reject(new Error('otimizar caiu'))
  buttonByText(panelOf(fixture, 'ram'), 'Otimizar working sets').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'otimizar caiu')

  assert.doesNotMatch(panelOf(fixture, 'ram').textContent, /Limpar memória standby|Limpar standby/)
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_ram_purge').length,
    0
  )

  // Snapshot com erro (com/sem mensagem), campos ausentes e sem processos.
  fixture.overrides.system_ram_get = () =>
    Promise.resolve(ok({ ok: false, error: 'RAM bloqueada.' }))
  await fixture.screen.loadTab('ram', true)
  await flushPromises()
  assert.match(panelOf(fixture, 'ram').textContent, /RAM bloqueada\./)

  fixture.overrides.system_ram_get = () => Promise.resolve(ok({ ok: false }))
  await fixture.screen.loadTab('ram', true)
  await flushPromises()
  assert.match(panelOf(fixture, 'ram').textContent, /Não foi possível ler a memória\./)

  fixture.overrides.system_ram_get = () =>
    Promise.resolve(
      ok({
        ok: true,
        usedPercent: 10,
        usedBytes: 1024,
        totalBytes: 4096,
        freeBytes: 2048,
        cacheBytes: null,
        standbyBytes: null,
        topProcesses: []
      })
    )
  await fixture.screen.loadTab('ram', true)
  await flushPromises()
  panel = panelOf(fixture, 'ram')
  assert.equal(panel.querySelector('.kolnd-meu-pc__section'), null)
  assert.ok(container)
})

test('Benchmark: resultados, CPU sucesso/erro, GPU WebGL, 2D, indisponível e erros', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { doc, win } = fixture
  clickTab(fixture, 'benchmark')
  await flushPromises()
  let panel = panelOf(fixture, 'benchmark')
  assert.match(panel.textContent, /CPU — 123,46 pontos/)
  assert.match(panel.textContent, /GPU — 98,70 pontos/)
  assert.match(panel.textContent, /8 thread\(s\)/)
  assert.match(panel.textContent, /CPU Exemplo/)
  assert.match(panel.textContent, /GPU Exemplo/)
  assert.match(panel.textContent, /CPU — — pontos/)

  // CPU: estado medindo, sucesso e erro (restaura botão).
  const cpuDeferred = deferred()
  fixture.overrides.system_benchmark_cpu = () => cpuDeferred.promise
  let cpuButton = buttonByText(panel, 'Executar benchmark de CPU')
  cpuButton.dispatch('click')
  assert.equal(cpuButton.disabled, true)
  assert.equal(cpuButton.textContent, 'Medindo CPU…')
  cpuDeferred.resolve(
    ok({
      entry: { kind: 'cpu', score: 500.5, threads: 8, cpuModel: 'CPU X', capturedAt: NOW },
      entries: [{ kind: 'cpu', score: 500.5, threads: 8, cpuModel: 'CPU X', capturedAt: NOW }]
    })
  )
  await flushPromises()
  assert.equal(lastToast(fixture), 'CPU: 500,50 pontos.')
  panel = panelOf(fixture, 'benchmark')
  assert.match(panel.textContent, /CPU — 500,50 pontos/)

  fixture.overrides.system_benchmark_cpu = () => Promise.reject(new Error('cpu falhou'))
  cpuButton = buttonByText(panel, 'Executar benchmark de CPU')
  cpuButton.dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'cpu falhou')
  assert.equal(cpuButton.disabled, false)
  assert.equal(cpuButton.textContent, 'Executar benchmark de CPU')

  // GPU: WebGL com performance.now avançando e rAF síncrono.
  let mode = 'webgl'
  let tick = 0
  win.performance.now = () => {
    tick += 100
    return tick
  }
  win.requestAnimationFrame = (callback) => callback()
  const originalCreate = doc.createElement.bind(doc)
  const glMock = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    FLOAT: 7,
    TRIANGLES: 8,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader() {},
    linkProgram() {},
    getProgramParameter: () => true,
    useProgram() {},
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    getAttribLocation: () => 0,
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation: () => ({}),
    uniform1f() {},
    drawArrays() {},
    finish() {}
  }
  const context2d = {
    fillStyle: '',
    fillRect() {}
  }
  const patchedCreateElement = (tag) => {
    const node = originalCreate(tag)
    if (tag === 'canvas') {
      node.getContext = (type) => {
        if (mode === 'webgl') return type === 'webgl' ? glMock : null
        if (mode === 'shader-fail') {
          if (type === 'webgl') {
            return { ...glMock, getShaderParameter: () => false }
          }
          if (type === '2d') return context2d
          return null
        }
        if (mode === '2d') return type === '2d' ? context2d : null
        if (mode === 'throw') throw new Error('contexto quebrou')
        return null
      }
    }
    return node
  }
  doc.createElement = patchedCreateElement

  panel = panelOf(fixture, 'benchmark')
  let gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  const saveGpu = fixture.calls.find((call) => call.command === 'system_benchmark_save_gpu')
  assert.ok(saveGpu)
  assert.equal(typeof saveGpu.args.payload.score, 'number')
  assert.match(lastToast(fixture), /GPU: .* pontos\./)

  // Fallback 2D quando shader falha.
  panel = panelOf(fixture, 'benchmark')
  mode = 'shader-fail'
  tick = 0
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_benchmark_save_gpu').length,
    2
  )

  // Fallback 2D direto quando WebGL retorna null.
  panel = panelOf(fixture, 'benchmark')
  mode = '2d'
  tick = 0
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_benchmark_save_gpu').length,
    3
  )

  // Indisponível (sem contexto) mostra erro e restaura botão.
  panel = panelOf(fixture, 'benchmark')
  mode = 'none'
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.match(lastToast(fixture), /WebGL indisponível/)
  assert.equal(gpuButton.disabled, false)
  assert.equal(gpuButton.textContent, 'Executar benchmark de GPU (WebGL)')

  // getContext que lança cai no fallback 2D indisponível.
  panel = panelOf(fixture, 'benchmark')
  mode = 'throw'
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.match(lastToast(fixture), /WebGL indisponível/)

  // Canvas ausente.
  panel = panelOf(fixture, 'benchmark')
  doc.createElement = (tag) => (tag === 'canvas' ? null : originalCreate(tag))
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.match(lastToast(fixture), /Canvas indisponível/)
  doc.createElement = patchedCreateElement

  // Erro ao salvar GPU.
  panel = panelOf(fixture, 'benchmark')
  mode = 'webgl'
  tick = 0
  fixture.overrides.system_benchmark_save_gpu = () => Promise.resolve(fail('GPU falhou'))
  // backend responde IpcResponse success:false -> call lança
  gpuButton = buttonByText(panel, 'Executar benchmark de GPU (WebGL)')
  gpuButton.dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'GPU falhou')
  assert.equal(gpuButton.disabled, false)

  // Resultado vazio de benchmark.
  fixture.overrides.system_benchmark_results = () => Promise.resolve(ok([]))
  await fixture.screen.loadTab('benchmark', true)
  await flushPromises()
  assert.match(
    panelOf(fixture, 'benchmark').textContent,
    /Nenhum resultado de benchmark salvo ainda\./
  )
})

test('Monitor: carga/erro, amostrar, iniciar/parar, evento system:hwmon e intervalo', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { container, bus, doc } = fixture
  clickTab(fixture, 'monitor')
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /CPU/)
  assert.match(panel.textContent, /25,5%/)
  assert.match(panel.textContent, /CPU Exemplo/)
  assert.match(panel.textContent, /GPU Exemplo/)
  assert.match(panel.textContent, /Disco do sistema livre/)
  assert.match(panel.textContent, /Última amostra:/)

  // Alterar intervalo e amostrar agora.
  const intervalSelect = panel.querySelector('#kolnd-meu-pc-monitor-interval')
  intervalSelect.value = '1000'
  intervalSelect.dispatch('change')
  buttonByText(panel, 'Amostrar agora').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_hwmon_sample').length >= 2,
    true
  )

  // Erro na amostra aparece com role=alert e mantém botões.
  fixture.overrides.system_hwmon_sample = () => Promise.reject(new Error('amostra falhou'))
  buttonByText(panelOf(fixture, 'monitor'), 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /amostra falhou/)
  delete fixture.overrides.system_hwmon_sample

  // Iniciar monitor: chama system_hwmon_start com intervalo, assina evento e mostra toast.
  fixture.overrides.system_hwmon_start = () => Promise.reject(new Error('stream falhou'))
  buttonByText(panel, 'Iniciar monitor').dispatch('click')
  await flushPromises()
  const startCall = fixture.calls.find((call) => call.command === 'system_hwmon_start')
  assert.deepEqual(startCall.args, { payload: { intervalMs: 1000 } })
  assert.equal(lastToast(fixture), 'Monitor de hardware iniciado.')
  assert.equal(bus.count('system:hwmon'), 1)
  panel = panelOf(fixture, 'monitor')
  assert.ok(buttonByText(panel, 'Parar monitor'))

  // Evento system:hwmon atualiza snapshot e re-renderiza; payload inválido ignora.
  bus.emit('system:hwmon', { ...defaultHwmon(), cpuUsagePercent: 88.8 })
  assert.match(panelOf(fixture, 'monitor').textContent, /88,8%/)
  bus.emit('system:hwmon', null)
  assert.match(panelOf(fixture, 'monitor').textContent, /88,8%/)

  // Parar monitor limpa timer/listener e chama system_hwmon_stop (mesmo com erro).
  fixture.overrides.system_hwmon_stop = () => Promise.reject(new Error('stop falhou'))
  buttonByText(panelOf(fixture, 'monitor'), 'Parar monitor').dispatch('click')
  await flushPromises()
  assert.equal(
    fixture.calls.some((call) => call.command === 'system_hwmon_stop'),
    true
  )
  assert.equal(lastToast(fixture), 'Monitor de hardware parado.')
  assert.equal(bus.count('system:hwmon'), 0)
  assert.ok(buttonByText(panelOf(fixture, 'monitor'), 'Iniciar monitor'))
  assert.ok(container)
  assert.ok(doc)
})

test('Monitor: fallback de polling sem evento Tauri e erro na carga inicial', async () => {
  const sampleDeferred = deferred()
  const fixture = createMeuPcFixture({
    overrides: {
      system_hwmon_sample: () => sampleDeferred.promise
    }
  })
  const { screen, container, win } = fixture
  await screen.start()
  clickTab(fixture, 'monitor')
  // A carga inicial ficou pendente; resolve com erro para cobrir o catch de loadMonitor.
  sampleDeferred.reject(new Error('leitura inicial falhou'))
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /leitura inicial falhou/)
  assert.match(panel.textContent, /Carregando dados do monitor/)

  // Sem __TAURI__.event.listen, usa setInterval global como fallback.
  delete win.__TAURI__.event
  fixture.overrides.system_hwmon_sample = () => Promise.resolve(ok(defaultHwmon()))
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const intervals = []
  const cleared = []
  globalThis.setInterval = (callback, ms) => {
    intervals.push({ callback, ms })
    return 99
  }
  globalThis.clearInterval = (id) => cleared.push(id)
  try {
    panel = panelOf(fixture, 'monitor')
    buttonByText(panel, 'Iniciar monitor').dispatch('click')
    await flushPromises()
    assert.equal(intervals.length, 1)
    assert.equal(intervals[0].ms, 500)
    const before = fixture.calls.filter((call) => call.command === 'system_hwmon_sample').length
    await intervals[0].callback()
    await flushPromises()
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hwmon_sample').length,
      before + 1
    )
    assert.match(panelOf(fixture, 'monitor').textContent, /CPU/)
    buttonByText(panelOf(fixture, 'monitor'), 'Parar monitor').dispatch('click')
    await flushPromises()
    assert.deepEqual(cleared, [99])
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
  assert.ok(container)
})

test('HUD FPS: render, captura/limpeza de atalho, salvar/validar, hotkey e overlay', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { container, doc, bus } = fixture
  clickTab(fixture, 'hud')
  await flushPromises()
  let panel = panelOf(fixture, 'hud')
  assert.match(panel.textContent, /Motor PresentMon embarcado encontrado/)
  assert.match(panel.textContent, /120 FPS/)
  assert.match(panel.textContent, /8,3 ms • game\.exe/)
  assert.match(panel.textContent, /Registrado/)
  assert.match(panel.textContent, /Oculta/)
  assert.match(panel.textContent, /Largura 300 px • Normal/)
  assert.match(panel.textContent, /Ctrl \+ Shift \+ Insert|Shift \+ Insert/)
  assert.equal(inputById(fixture, 'kolnd-hud-shortcut').value, 'Shift+Insert')
  assert.equal(inputById(fixture, 'kolnd-hud-width').value, '300')
  assert.equal(inputById(fixture, 'kolnd-hud-opacity').value, '60')
  assert.equal(inputById(fixture, 'kolnd-hud-scale').value, 'normal')
  assert.equal(inputById(fixture, 'kolnd-hud-visible').value, 'false')

  // Capturar atalho: Esc cancela; tecla sem modificador ignora; combinação preenche.
  const listenersBefore = doc.listenerCount('keydown')
  buttonByText(panel, 'Capturar atalho').dispatch('click')
  assert.equal(doc.listenerCount('keydown'), listenersBefore + 1)
  assert.match(lastToast(fixture), /Pressione a combinação de teclas\. Esc cancela\./)
  doc.dispatchEvent('keydown', { key: 'Escape' })
  assert.equal(doc.listenerCount('keydown'), listenersBefore)

  buttonByText(panel, 'Capturar atalho').dispatch('click')
  doc.dispatchEvent('keydown', { key: 'x' })
  assert.equal(inputById(fixture, 'kolnd-hud-shortcut').value, 'Shift+Insert')
  doc.dispatchEvent('keydown', { key: 'h', ctrlKey: true, shiftKey: true })
  assert.equal(inputById(fixture, 'kolnd-hud-shortcut').value, 'Control+Shift+H')
  assert.equal(doc.listenerCount('keydown'), listenersBefore)

  // Limpar atalho limpa o campo.
  buttonByText(panel, 'Limpar atalho').dispatch('click')
  assert.equal(inputById(fixture, 'kolnd-hud-shortcut').value, '')

  // Validação local: campos inválidos mostram erros e não chamam IPC.
  inputById(fixture, 'kolnd-hud-shortcut').value = 'lixo'
  inputById(fixture, 'kolnd-hud-width').value = '9999'
  inputById(fixture, 'kolnd-hud-opacity').value = '200'
  buttonByText(panel, 'Salvar configuração do HUD').dispatch('click')
  assert.equal(fixture.calls.filter((call) => call.command === 'system_hud_config_set').length, 0)
  assert.equal(lastToast(fixture), 'Revise os campos destacados do HUD.')
  assert.equal(inputById(fixture, 'kolnd-hud-shortcut').getAttribute('aria-invalid'), 'true')

  // Salvar válido: normaliza e recarrega status.
  inputById(fixture, 'kolnd-hud-shortcut').value = 'shift+insert'
  inputById(fixture, 'kolnd-hud-width').value = '350'
  inputById(fixture, 'kolnd-hud-scale').value = 'grande'
  inputById(fixture, 'kolnd-hud-opacity').value = '75'
  inputById(fixture, 'kolnd-hud-visible').value = 'true'
  buttonByText(panel, 'Salvar configuração do HUD').dispatch('click')
  await flushPromises()
  const saveCall = fixture.calls.find((call) => call.command === 'system_hud_config_set')
  assert.deepEqual(saveCall.args, {
    payload: {
      shortcut: 'Shift+Insert',
      visible: true,
      width: 350,
      scale: 'grande',
      backgroundOpacity: 75,
      items: {
        fps: true,
        frametime: true,
        process: true,
        'cpu.model': true,
        'cpu.usage': true,
        'cpu.clock': true,
        'cpu.temp': true,
        'cpu.voltage': true,
        'cpu.power': true,
        'gpu.model': true,
        'gpu.usage': true,
        'gpu.clock': true,
        'gpu.temp': true,
        'gpu.power': true,
        'gpu.vram': true,
        'gpu.memClock': true,
        'gpu.fan': true,
        'ram.usage': true,
        'ram.percent': false,
        'ram.clock': false,
        'ram.voltage': false,
        'energy.total': true,
        'energy.cpu': false,
        'energy.gpu': false,
        'energy.platform': false,
        updated: false
      },
      categories: {
        fps: true,
        cpu: true,
        gpu: true,
        ram: true,
        energy: true,
        footer: true
      }
    }
  })
  assert.equal(lastToast(fixture), 'Configuração do HUD salva.')

  // Salvar com erro do backend.
  fixture.overrides.system_hud_config_set = () => Promise.resolve(fail('Config recusada.'))
  buttonByText(panelOf(fixture, 'hud'), 'Salvar configuração do HUD').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Config recusada.')
  delete fixture.overrides.system_hud_config_set

  // Hotkey enable/disable sucesso e erro.
  fixture.overrides.system_hud_hotkey_enable = () => Promise.resolve(ok({ registered: true }))
  buttonByText(panelOf(fixture, 'hud'), 'Ativar atalho global').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Atalho global ativado.')
  fixture.overrides.system_hud_hotkey_enable = () => Promise.reject(new Error('hotkey ocupado'))
  buttonByText(panelOf(fixture, 'hud'), 'Ativar atalho global').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'hotkey ocupado')

  buttonByText(panelOf(fixture, 'hud'), 'Desativar atalho global').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Atalho global desativado.')
  fixture.overrides.system_hud_hotkey_disable = () => Promise.reject(new Error('disable falhou'))
  buttonByText(panelOf(fixture, 'hud'), 'Desativar atalho global').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'disable falhou')
  delete fixture.overrides.system_hud_hotkey_disable

  // Overlay: mostrar inicia polling imediato e timer; evento system:hud-toggle alterna.
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const intervals = []
  const cleared = []
  globalThis.setInterval = (callback, ms) => {
    intervals.push({ callback, ms })
    return intervals.length
  }
  globalThis.clearInterval = (id) => cleared.push(id)
  try {
    const overlay = container.querySelector('.kolnd-meu-pc__hud-overlay')
    assert.equal(overlay.hidden, true)
    buttonByText(panelOf(fixture, 'hud'), 'Mostrar sobreposição').dispatch('click')
    await flushPromises()
    assert.equal(overlay.hidden, false)
    assert.match(overlay.textContent, /144 FPS/)
    assert.match(overlay.textContent, /6,9 ms • game\.exe/)
    assert.equal(intervals.length, 1)
    assert.equal(intervals[0].ms, 1000)

    // Poll com erro cai para a leitura do status (120 FPS).
    fixture.overrides.system_hud_fps = () => Promise.reject(new Error('fps falhou'))
    await intervals[0].callback()
    await flushPromises()
    assert.match(overlay.textContent, /120 FPS/)

    // Evento global de toggle sincroniza com o backend (GET status) em vez de
    // alternar localmente: evita duplo toggle com o atalho.
    fixture.data.hud.config.visible = false
    bus.emit('system:hud-toggle', null)
    await flushPromises()
    assert.equal(overlay.hidden, true)
    assert.deepEqual(cleared, [1])
    fixture.data.hud.config.visible = true
    bus.emit('system:hud-toggle', null)
    await flushPromises()
    assert.equal(overlay.hidden, false)

    // Ocultar pelo botão para o timer (IPC confirma visible=false).
    buttonByText(panelOf(fixture, 'hud'), 'Ocultar sobreposição').dispatch('click')
    await flushPromises()
    assert.equal(overlay.hidden, true)
    assert.equal(cleared.length, 2)
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

function setPowerMinutes(fixture, value) {
  const input = inputById(fixture, 'kolnd-power-minutes')
  input.value = value
  input.dispatch('input')
}

test('Vídeo e energia: desligamento programado, validação, contagem, cancelar e erros', async () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  const intervals = []
  const cleared = []
  globalThis.setInterval = (callback, ms) => {
    intervals.push({ callback, ms })
    return intervals.length
  }
  globalThis.clearInterval = (id) => cleared.push(id)
  try {
    const fixture = createMeuPcFixture()
    await startScreen(fixture)
    clickTab(fixture, 'video')
    await flushPromises()
    let panel = panelOf(fixture, 'video')
    assert.match(panel.textContent, /Desligamento programado/)
    assert.equal(inputById(fixture, 'kolnd-power-minutes').value, '30')

    // Valor inválido: erro inline e nenhum IPC de agendamento.
    setPowerMinutes(fixture, '0')
    buttonByText(panel, 'Agendar desligamento').dispatch('click')
    await flushPromises()
    panel = panelOf(fixture, 'video')
    assert.match(panel.textContent, /Escolha um tempo entre 1 minuto e 24 horas/)
    assert.equal(panel.querySelectorAll('[role="alert"]').length > 0, true)
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_power_schedule_shutdown').length,
      0
    )

    // Valor válido: envia apenas o número de minutos e mostra contagem.
    setPowerMinutes(fixture, '45')
    buttonByText(panel, 'Agendar desligamento').dispatch('click')
    await flushPromises()
    const scheduleCall = fixture.calls.find(
      (call) => call.command === 'system_power_schedule_shutdown'
    )
    assert.deepEqual(scheduleCall.args, { minutes: 45 })
    panel = panelOf(fixture, 'video')
    assert.match(panel.textContent, /Desligamento agendado/)
    assert.match(panel.textContent, /Desliga às/)
    assert.match(panel.textContent, /Cancelar desligamento/)
    assert.equal(intervals.length > 0, true)
    assert.equal(intervals[intervals.length - 1].ms, 1000)
    const counter = panel.querySelector('[data-power-countdown]')
    assert.ok(counter)
    assert.match(counter.textContent, /^\d{2}:\d{2}:\d{2}$/)

    // Tique do contador atualiza o texto.
    intervals[intervals.length - 1].callback()
    assert.match(panel.querySelector('[data-power-countdown]').textContent, /^\d{2}:\d{2}:\d{2}$/)

    // Cancelar remove o agendamento.
    buttonByText(panel, 'Cancelar desligamento').dispatch('click')
    await flushPromises()
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_power_cancel_shutdown').length,
      1
    )
    panel = panelOf(fixture, 'video')
    assert.match(panel.textContent, /Desligamento cancelado/)
    assert.ok(inputById(fixture, 'kolnd-power-minutes'))

    // Erro de agendamento retornado pelo backend (ok:false).
    fixture.overrides.system_power_schedule_shutdown = () =>
      Promise.resolve(
        ok({
          ok: false,
          error: 'Já existe um desligamento agendado no Windows.',
          status: { active: false, shutdownAt: null, secondsRemaining: null }
        })
      )
    setPowerMinutes(fixture, '10')
    buttonByText(panelOf(fixture, 'video'), 'Agendar desligamento').dispatch('click')
    await flushPromises()
    assert.match(panelOf(fixture, 'video').textContent, /Já existe um desligamento agendado/)
    delete fixture.overrides.system_power_schedule_shutdown

    // Erro de exceção no agendamento.
    fixture.overrides.system_power_schedule_shutdown = () =>
      Promise.reject(new Error('falha de IPC'))
    buttonByText(panelOf(fixture, 'video'), 'Agendar desligamento').dispatch('click')
    await flushPromises()
    assert.match(panelOf(fixture, 'video').textContent, /falha de IPC/)
    delete fixture.overrides.system_power_schedule_shutdown

    // Resposta inválida do agendamento/status.
    fixture.overrides.system_power_schedule_get = () => Promise.resolve(ok({ nada: true }))
    buttonByText(panelOf(fixture, 'video'), 'Agendar desligamento').dispatch('click')
    await flushPromises()
    assert.match(
      panelOf(fixture, 'video').textContent,
      /Não foi possível consultar o desligamento programado|Não foi possível agendar/
    )
    delete fixture.overrides.system_power_schedule_get

    // Status ativo carregado: botão cancelar e erro ao cancelar.
    fixture.data.powerSchedule = {
      active: true,
      shutdownAt: Date.now() + 5 * 60 * 1000,
      secondsRemaining: 300
    }
    fixture.overrides.system_power_cancel_shutdown = () => Promise.reject(new Error('cancelou mal'))
    buttonByText(fixture.container.querySelector('.kolnd-meu-pc__header-actions'), 'Atualizar').dispatch('click')
    await flushPromises()
    panel = panelOf(fixture, 'video')
    assert.match(panel.textContent, /Cancelar desligamento/)
    buttonByText(panel, 'Cancelar desligamento').dispatch('click')
    await flushPromises()
    assert.match(panelOf(fixture, 'video').textContent, /cancelou mal/)
    delete fixture.overrides.system_power_cancel_shutdown

    // Cancelamento rejeitado pelo backend (ok:false) e resposta inválida.
    fixture.overrides.system_power_cancel_shutdown = () =>
      Promise.resolve(
        ok({
          ok: false,
          error: 'Não foi possível cancelar o desligamento.',
          status: {
            active: true,
            shutdownAt: Date.now() + 60000,
            secondsRemaining: 60
          }
        })
      )
    buttonByText(panelOf(fixture, 'video'), 'Cancelar desligamento').dispatch('click')
    await flushPromises()
    assert.match(panelOf(fixture, 'video').textContent, /Não foi possível cancelar o desligamento/)
    fixture.overrides.system_power_cancel_shutdown = () => Promise.resolve(ok(null))
    buttonByText(panelOf(fixture, 'video'), 'Cancelar desligamento').dispatch('click')
    await flushPromises()
    assert.match(panelOf(fixture, 'video').textContent, /Não foi possível cancelar o desligamento/)
    delete fixture.overrides.system_power_cancel_shutdown

    // Deadline vencida durante a contagem: volta ao formulário.
    fixture.overrides.system_power_schedule_get = () =>
      Promise.resolve(
        ok({
          active: true,
          shutdownAt: Date.now() - 1000,
          secondsRemaining: 0
        })
      )
    buttonByText(fixture.container.querySelector('.kolnd-meu-pc__header-actions'), 'Atualizar').dispatch('click')
    await flushPromises()
    const expiredCallback = intervals[intervals.length - 1]?.callback
    if (typeof expiredCallback === 'function') expiredCallback()
    await flushPromises()
    assert.ok(inputById(fixture, 'kolnd-power-minutes'))
    fixture.screen.destroy()
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('Monitor: GPU com modelo, uso % e VRAM; indisponível sem leitura NVML', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'monitor')
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /GPU Exemplo/)
  assert.match(panel.textContent, /Uso 13%/)
  assert.match(panel.textContent, /VRAM 1,0 GB de 8,0 GB/)
  const available = panel.querySelector('[data-gpu-usage="available"]')
  assert.ok(available)
  assert.equal(panel.querySelector('.kolnd-meu-pc__stat--gpu'), available)
  assert.match(panel.textContent, /Uso da GPU/)
  const bars = panel.querySelectorAll('[role="progressbar"]')
  assert.equal(
    bars.some((bar) => (bar.getAttribute('aria-label') ?? '').includes('GPU')),
    true
  )
  assert.ok(panel.querySelector('.kolnd-monitor-spark--gpu'))
  fixture.screen.destroy()

  const unavailableFixture = createMeuPcFixture({
    data: {
      hwmon: {
        capturedAt: NOW,
        cpuUsagePercent: 10,
        cpuModel: 'CPU Exemplo',
        gpuModel: 'NVIDIA GeForce RTX 5060 Ti',
        gpuUsagePercent: null,
        gpuVramUsedMb: null,
        gpuVramTotalMb: 8151,
        ramUsedPercent: 20,
        ramUsedBytes: 1024,
        ramTotalBytes: 2048,
        systemDiskFreePercent: 50,
        processes: []
      }
    }
  })
  await startScreen(unavailableFixture)
  clickTab(unavailableFixture, 'monitor')
  await flushPromises()
  panel = panelOf(unavailableFixture, 'monitor')
  assert.match(panel.textContent, /NVIDIA GeForce RTX 5060 Ti/)
  assert.match(panel.textContent, /Uso indisponível/)
  assert.match(panel.textContent, /Uso da GPU: indisponível neste PC/)
  assert.ok(panel.querySelector('[data-gpu-usage="unavailable"]'))
  assert.ok(panel.querySelector('.kolnd-monitor-gpu__unavailable'))
  assert.equal(
    panel
      .querySelectorAll('[role="progressbar"]')
      .some((bar) => (bar.getAttribute('aria-label') ?? '').includes('GPU')),
    false
  )
  unavailableFixture.screen.destroy()
})

test('HUD: itens selecionáveis refletem no overlay em tempo real e somem ao trocar de aba', async () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  let nextInterval = 0
  globalThis.setInterval = () => ++nextInterval
  globalThis.clearInterval = () => {}
  try {
    const hud = defaultHudStatus()
    hud.config.visible = true
    const fixture = createMeuPcFixture({ data: { hud } })
    await startScreen(fixture)
    clickTab(fixture, 'hud')
    await flushPromises()
    const overlay = fixture.container.querySelector('.kolnd-meu-pc__hud-overlay')
    assert.equal(overlay.hidden, false)
    const panel = panelOf(fixture, 'hud')
    const fpsInput = inputById(fixture, 'kolnd-hud-item-fps')
    assert.equal(fpsInput.checked, true)
    assert.equal(fpsInput.disabled, true)
    assert.equal(fpsInput.getAttribute('data-hud-locked'), 'true')
    const fpsCategoryInput = inputById(fixture, 'kolnd-hud-category-fps')
    assert.equal(fpsCategoryInput.checked, true)
    assert.equal(fpsCategoryInput.disabled, true)
    assert.match(panel.textContent, /Sempre ativo ao iniciar a sobreposição/)
    assert.equal(inputById(fixture, 'kolnd-hud-item-updated').checked, false)
    assert.ok(panel.querySelector('.kolnd-meu-pc__hud-cards-grid'))
    assert.equal(panel.querySelectorAll('.kolnd-meu-pc__hud-card').length, 6)
    assert.equal(inputById(fixture, 'kolnd-hud-category-footer').checked, true)
    // Captura é automática: botão fixo de ativar não existe.
    assert.equal(findButtonByText(panel, 'Ativar captura de FPS'), null)
    assert.equal(findButtonByText(panel, 'Tentar ativar captura de FPS'), null)

    // Tentar desligar FPS (item ou categoria) é bloqueado localmente.
    const setCallsBefore = fixture.calls.filter(
      (call) => call.command === 'system_hud_config_set'
    ).length
    fpsInput.checked = false
    fpsInput.dispatch('change')
    fpsCategoryInput.checked = false
    fpsCategoryInput.dispatch('change')
    await flushPromises()
    assert.equal(fpsInput.checked, true)
    assert.equal(fpsCategoryInput.checked, true)
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').length,
      setCallsBefore
    )

    // Alternar item configurável persiste imediatamente (payload parcial).
    const cpuUsageInput = inputById(fixture, 'kolnd-hud-item-cpu-usage')
    cpuUsageInput.checked = false
    cpuUsageInput.dispatch('change')
    await flushPromises()
    const itemCall = fixture.calls
      .filter((call) => call.command === 'system_hud_config_set')
      .pop()
    assert.equal(itemCall.args.payload.items['cpu.usage'], false)
    assert.equal(fixture.data.hud.config.items['cpu.usage'], false)
    assert.equal(fixture.data.hud.config.items.fps, true)
    assert.equal(fixture.data.hud.config.visible, true)

    // Erro ao salvar item mostra toast e recarrega o estado real.
    fixture.overrides.system_hud_config_set = () => Promise.resolve(fail('item recusado'))
    const statusBefore = fixture.calls.filter((call) => call.command === 'system_hud_status').length
    const processInput = inputById(fixture, 'kolnd-hud-item-process')
    processInput.checked = false
    processInput.dispatch('change')
    await flushPromises()
    assert.equal(lastToast(fixture), 'item recusado')
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hud_status').length,
      statusBefore + 1
    )
    // Erro também no reload: mantém o último estado conhecido.
    fixture.overrides.system_hud_status = () => Promise.reject(new Error('status fora'))
    const retryInput = inputById(fixture, 'kolnd-hud-item-frametime')
    retryInput.checked = false
    retryInput.dispatch('change')
    await flushPromises()
    delete fixture.overrides.system_hud_status
    delete fixture.overrides.system_hud_config_set

    // Overlay some ao trocar de aba e volta ao retornar.
    clickTab(fixture, 'startup')
    await flushPromises()
    assert.equal(overlay.hidden, true)
    clickTab(fixture, 'hud')
    await flushPromises()
    assert.equal(overlay.hidden, false)

    // Falha ao ocultar pelo botão: mostra erro e mantém estado do backend.
    fixture.overrides.system_hud_config_set = () => Promise.reject(new Error('ocultar falhou'))
    buttonByText(panelOf(fixture, 'hud'), 'Ocultar sobreposição').dispatch('click')
    await flushPromises()
    assert.equal(lastToast(fixture), 'ocultar falhou')
    assert.equal(overlay.hidden, false)
    delete fixture.overrides.system_hud_config_set
    fixture.screen.destroy()
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('HUD: categorias independentes persistem sem apagar itens e restauram preferências', async () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  let nextInterval = 0
  globalThis.setInterval = () => ++nextInterval
  globalThis.clearInterval = () => {}
  try {
    const hud = defaultHudStatus()
    hud.config.visible = true
    const fixture = createMeuPcFixture({ data: { hud } })
    await startScreen(fixture)
    clickTab(fixture, 'hud')
    await flushPromises()
    let panel = panelOf(fixture, 'hud')

    // 6 cartões na ordem exigida.
    const cards = panel.querySelectorAll('.kolnd-meu-pc__hud-card')
    assert.deepEqual(
      cards.map((card) => card.getAttribute('data-hud-category-card')),
      ['fps', 'cpu', 'gpu', 'ram', 'energy', 'footer']
    )
    const cpuCard = panel.querySelector('[data-hud-category-card="cpu"]')
    assert.equal(cpuCard.getAttribute('data-hud-category-enabled'), 'true')
    // FPS (categoria e item) fica fixo em ligado; os demais são configuráveis.
    const lockedFpsCategory = inputById(fixture, 'kolnd-hud-category-fps')
    const lockedFpsItem = inputById(fixture, 'kolnd-hud-item-fps')
    assert.equal(lockedFpsCategory.checked, true)
    assert.equal(lockedFpsCategory.disabled, true)
    assert.equal(lockedFpsItem.checked, true)
    assert.equal(lockedFpsItem.disabled, true)

    // Desligar item individual e depois a categoria: patch parcial preserva itens.
    const cpuModel = inputById(fixture, 'kolnd-hud-item-cpu-model')
    cpuModel.checked = false
    cpuModel.dispatch('change')
    await flushPromises()
    assert.deepEqual(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop().args,
      { payload: { items: { 'cpu.model': false } } }
    )

    const cpuCategory = inputById(fixture, 'kolnd-hud-category-cpu')
    cpuCategory.checked = false
    cpuCategory.dispatch('change')
    await flushPromises()
    assert.deepEqual(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop().args,
      { payload: { categories: { cpu: false } } }
    )
    assert.equal(fixture.data.hud.config.categories.cpu, false)
    assert.equal(fixture.data.hud.config.items['cpu.usage'], true)
    assert.equal(fixture.data.hud.config.items['cpu.model'], false)
    assert.equal(cpuCard.getAttribute('data-hud-category-enabled'), 'false')
    assert.ok(cpuCard.classList.contains('kolnd-meu-pc__hud-card--off'))

    // Categoria independente: desligar GPU não mexe em CPU nem em itens.
    const gpuCategory = inputById(fixture, 'kolnd-hud-category-gpu')
    gpuCategory.checked = false
    gpuCategory.dispatch('change')
    await flushPromises()
    assert.equal(fixture.data.hud.config.categories.gpu, false)
    assert.equal(fixture.data.hud.config.categories.cpu, false)
    assert.equal(fixture.data.hud.config.categories.ram, true)
    assert.equal(fixture.data.hud.config.items['gpu.usage'], true)

    // Recarregar do backend mantém checks individuais e categorias reais.
    await fixture.screen.loadTab('hud', true)
    await flushPromises()
    panel = panelOf(fixture, 'hud')
    assert.equal(inputById(fixture, 'kolnd-hud-category-cpu').checked, false)
    assert.equal(inputById(fixture, 'kolnd-hud-category-gpu').checked, false)
    assert.equal(inputById(fixture, 'kolnd-hud-category-ram').checked, true)
    assert.equal(inputById(fixture, 'kolnd-hud-item-cpu-usage').checked, true)
    assert.equal(inputById(fixture, 'kolnd-hud-item-cpu-model').checked, false)

    // Religar CPU restaura as escolhas individuais salvas.
    const cpuCategoryAgain = inputById(fixture, 'kolnd-hud-category-cpu')
    cpuCategoryAgain.checked = true
    cpuCategoryAgain.dispatch('change')
    await flushPromises()
    assert.equal(fixture.data.hud.config.categories.cpu, true)
    assert.equal(fixture.data.hud.config.items['cpu.usage'], true)
    assert.equal(fixture.data.hud.config.items['cpu.model'], false)

    // Erro ao persistir categoria: toast e recarga restauram o estado real.
    fixture.overrides.system_hud_config_set = () => Promise.resolve(fail('categoria recusada'))
    const ramCategory = inputById(fixture, 'kolnd-hud-category-ram')
    ramCategory.checked = false
    ramCategory.dispatch('change')
    await flushPromises()
    assert.equal(lastToast(fixture), 'categoria recusada')
    assert.equal(fixture.data.hud.config.categories.ram, true)
    assert.equal(inputById(fixture, 'kolnd-hud-category-ram').checked, true)
    delete fixture.overrides.system_hud_config_set
    fixture.screen.destroy()
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('HUD: tamanho e opacidade aplicam em tempo real via patch parcial e refletem no overlay', async () => {
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  let nextInterval = 0
  globalThis.setInterval = () => ++nextInterval
  globalThis.clearInterval = () => {}
  try {
    const hud = defaultHudStatus()
    hud.config.visible = true
    const fixture = createMeuPcFixture({ data: { hud } })
    await startScreen(fixture)
    clickTab(fixture, 'hud')
    await flushPromises()
    const panel = panelOf(fixture, 'hud')
    const overlay = fixture.container.querySelector('.kolnd-meu-pc__hud-overlay')
    assert.equal(overlay.hidden, false)
    assert.equal(overlay.style.width, '300px')
    assert.equal(overlay.getAttribute('data-hud-width'), '300')
    assert.equal(overlay.getAttribute('data-hud-background-opacity'), '60')

    // Controles acessíveis de tamanho e opacidade presentes na configuração.
    const widthRange = inputById(fixture, 'kolnd-hud-width-range')
    const opacityRange = inputById(fixture, 'kolnd-hud-opacity-range')
    assert.equal(widthRange.type, 'range')
    assert.equal(widthRange.getAttribute('aria-valuemin'), '180')
    assert.equal(widthRange.getAttribute('aria-valuemax'), '560')
    assert.equal(widthRange.getAttribute('aria-valuenow'), '300')
    assert.equal(opacityRange.type, 'range')
    assert.equal(opacityRange.getAttribute('aria-valuemin'), '0')
    assert.equal(opacityRange.getAttribute('aria-valuemax'), '100')
    assert.equal(opacityRange.getAttribute('aria-valuenow'), '60')
    assert.equal(inputById(fixture, 'kolnd-hud-width').getAttribute('aria-label'), 'Tamanho da sobreposição (largura em pixels)')
    assert.equal(inputById(fixture, 'kolnd-hud-opacity').getAttribute('aria-label'), 'Opacidade do fundo da sobreposição (%)')
    assert.ok(panel.querySelector('[data-hud-size-control="width"]'))
    assert.ok(panel.querySelector('[data-hud-size-control="opacity"]'))

    // Predefinição de tamanho persiste patch parcial e atualiza o overlay.
    const presetGrande = panel.querySelector('[data-hud-width-preset="560"]')
    assert.ok(presetGrande)
    assert.equal(presetGrande.getAttribute('aria-pressed'), 'false')
    presetGrande.dispatch('click')
    await flushPromises()
    let lastSet = fixture.calls
      .filter((call) => call.command === 'system_hud_config_set')
      .pop()
    assert.deepEqual(lastSet.args, { payload: { width: 560 } })
    assert.equal(fixture.data.hud.config.width, 560)
    assert.equal(inputById(fixture, 'kolnd-hud-width').value, '560')
    assert.equal(presetGrande.getAttribute('aria-pressed'), 'true')
    assert.equal(overlay.style.width, '560px')
    assert.equal(overlay.getAttribute('data-hud-width'), '560')

    // Slider de largura: input + change não duplicam o patch.
    const setCallsBeforeWidth = fixture.calls.filter(
      (call) => call.command === 'system_hud_config_set'
    ).length
    widthRange.value = '420'
    widthRange.dispatch('input')
    widthRange.dispatch('change')
    await flushPromises()
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').length,
      setCallsBeforeWidth + 1
    )
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { width: 420 } })
    assert.equal(fixture.data.hud.config.width, 420)
    assert.equal(inputById(fixture, 'kolnd-hud-width').value, '420')
    assert.equal(widthRange.getAttribute('aria-valuenow'), '420')
    assert.equal(overlay.style.width, '420px')

    // Campo numérico de largura: digitação válida persiste normalizada e
    // valores fora dos limites não são enviados.
    const widthInput = inputById(fixture, 'kolnd-hud-width')
    widthInput.value = '435'
    widthInput.dispatch('input')
    await flushPromises()
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { width: 440 } })
    assert.equal(overlay.style.width, '440px')
    const setCallsBeforeInvalid = fixture.calls.filter(
      (call) => call.command === 'system_hud_config_set'
    ).length
    widthInput.value = '9999'
    widthInput.dispatch('input')
    widthInput.dispatch('change')
    await flushPromises()
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').length,
      setCallsBeforeInvalid
    )
    assert.equal(widthInput.getAttribute('aria-invalid'), 'true')
    widthInput.value = '350'
    widthInput.dispatch('change')
    await flushPromises()
    assert.equal(widthInput.getAttribute('aria-invalid'), null)
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { width: 350 } })

    // Opacidade por slider e campo numérico (passo de 5, 0–100%).
    opacityRange.value = '25'
    opacityRange.dispatch('input')
    await flushPromises()
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { backgroundOpacity: 25 } })
    assert.equal(fixture.data.hud.config.backgroundOpacity, 25)
    assert.equal(inputById(fixture, 'kolnd-hud-opacity').value, '25')
    assert.equal(opacityRange.getAttribute('aria-valuenow'), '25')
    assert.equal(overlay.getAttribute('data-hud-background-opacity'), '25')
    const opacityInput = inputById(fixture, 'kolnd-hud-opacity')
    opacityInput.value = '83'
    opacityInput.dispatch('change')
    await flushPromises()
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { backgroundOpacity: 85 } })
    assert.equal(inputById(fixture, 'kolnd-hud-opacity').value, '85')
    assert.equal(overlay.getAttribute('data-hud-background-opacity'), '85')
    const setCallsBeforeOpacityInvalid = fixture.calls.filter(
      (call) => call.command === 'system_hud_config_set'
    ).length
    opacityInput.value = '200'
    opacityInput.dispatch('change')
    await flushPromises()
    assert.equal(
      fixture.calls.filter((call) => call.command === 'system_hud_config_set').length,
      setCallsBeforeOpacityInvalid
    )
    assert.equal(opacityInput.getAttribute('aria-invalid'), 'true')
    opacityInput.value = '85'
    opacityInput.dispatch('change')

    // Escala também persiste em tempo real.
    const scaleSelect = inputById(fixture, 'kolnd-hud-scale')
    scaleSelect.value = 'grande'
    scaleSelect.dispatch('change')
    await flushPromises()
    lastSet = fixture.calls.filter((call) => call.command === 'system_hud_config_set').pop()
    assert.deepEqual(lastSet.args, { payload: { scale: 'grande' } })
    assert.equal(fixture.data.hud.config.scale, 'grande')
    assert.equal(overlay.getAttribute('data-hud-scale'), 'grande')

    // Erro ao persistir mostra toast e restaura o estado real do backend.
    fixture.overrides.system_hud_config_set = () => Promise.resolve(fail('tamanho recusado'))
    widthRange.value = '500'
    widthRange.dispatch('input')
    await flushPromises()
    assert.equal(lastToast(fixture), 'tamanho recusado')
    assert.equal(fixture.data.hud.config.width, 350)
    assert.equal(inputById(fixture, 'kolnd-hud-width').value, '350')
    assert.equal(overlay.style.width, '350px')
    delete fixture.overrides.system_hud_config_set
    fixture.screen.destroy()
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('HUD FPS: motor ausente, campos padrão, leitura inválida, overlay visível e erros', async () => {
  const fixture = createMeuPcFixture({
    data: {
      hud: {
        config: {
          shortcut: null,
          visible: true,
          width: null,
          scale: null,
          backgroundOpacity: null
        },
        engineBundled: false,
        fps: { state: 'no-presents', reason: 'no-presents' },
        shortcutRegistered: false
      }
    }
  })
  const originalSetInterval = globalThis.setInterval
  const originalClearInterval = globalThis.clearInterval
  let intervals = 0
  globalThis.setInterval = () => {
    intervals += 1
    return 5
  }
  globalThis.clearInterval = () => {}
  try {
    await startScreen(fixture)
    clickTab(fixture, 'hud')
    await flushPromises()
    const panel = panelOf(fixture, 'hud')
    assert.match(panel.textContent, /Motor PresentMon embarcado ausente/)
    assert.match(panel.textContent, /Leitura de FPS indisponível|Sem quadros capturados/)
    assert.match(panel.textContent, /Inativo/)
    assert.match(panel.textContent, /Visível/)
    assert.match(panel.textContent, /Largura 300 px • Normal/)
    assert.match(panel.textContent, /Sem atalho configurado/)
    assert.equal(inputById(fixture, 'kolnd-hud-width').value, '300')
    assert.equal(inputById(fixture, 'kolnd-hud-opacity').value, '60')
    assert.equal(inputById(fixture, 'kolnd-hud-scale').value, 'normal')
    assert.equal(inputById(fixture, 'kolnd-hud-visible').value, 'true')
    assert.equal(intervals, 1)
    const overlay = fixture.container.querySelector('.kolnd-meu-pc__hud-overlay')
    assert.equal(overlay.hidden, false)

    // Falha ao carregar o status mostra ErrorState com retry.
    fixture.overrides.system_hud_status = () => Promise.reject(new Error('hud falhou'))
    await fixture.screen.loadTab('hud', true)
    await flushPromises()
    const alert = panelOf(fixture, 'hud').querySelector('[role="alert"]')
    assert.ok(alert)
    assert.match(alert.textContent, /hud falhou/)
    fixture.overrides.system_hud_status = () => Promise.resolve(ok(defaultHudStatus()))
    buttonByText(alert, 'Tentar novamente').dispatch('click')
    await flushPromises()
    assert.ok(panelOf(fixture, 'hud').querySelector('#kolnd-hud-shortcut'))
  } finally {
    globalThis.setInterval = originalSetInterval
    globalThis.clearInterval = originalClearInterval
  }
})

test('eventos system:hud-toggle sem HUD carregado não abre overlay', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  // Ativa startup (state.hud ainda null): evento não alterna.
  const overlay = fixture.container.querySelector('.kolnd-meu-pc__hud-overlay')
  fixture.bus.emit('system:hud-toggle', null)
  assert.equal(overlay.hidden, true)
})

test('erro de carga com retry, sem invoke e destroy limpa DOM/modais/timers/listeners', async () => {
  let failStartup = true
  const fixture = createMeuPcFixture({
    overrides: {
      system_startup_get: () =>
        failStartup ? Promise.resolve(fail('Backend caiu.')) : Promise.resolve(ok(defaultStartup()))
    }
  })
  await startScreen(fixture)
  const { container, doc, bus, screen } = fixture
  const panel = panelOf(fixture, 'startup')
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /Não foi possível carregar/)
  assert.match(alert.textContent, /Backend caiu\./)
  failStartup = false
  buttonByText(alert, 'Tentar novamente').dispatch('click')
  await flushPromises()
  assert.equal(panel.querySelector('[role="alert"]'), null)
  assert.match(panel.textContent, /OneDrive/)

  // Abre modal (temp clean), inicia monitor e overlay para o destroy limpar tudo.
  clickTab(fixture, 'temp')
  await flushPromises()
  buttonByText(panelOf(fixture, 'temp'), 'Limpar arquivos temporários').dispatch('click')
  assert.ok(doc.body.querySelector('.kolnd-modal'))

  // Cria erro pendente em outra aba para destroy do activeErrorState.
  fixture.overrides.programas_list = () => Promise.reject(new Error('programas quebrados'))
  await screen.loadTab('programs', true)
  await flushPromises()

  // Captura de atalho ativa é limpa no destroy.
  clickTab(fixture, 'hud')
  await flushPromises()
  buttonByText(panelOf(fixture, 'hud'), 'Capturar atalho').dispatch('click')
  assert.equal(doc.listenerCount('keydown') >= 1, true)

  screen.destroy()
  screen.destroy()
  assert.equal(container.contains(screen.getElement()), false)
  assert.equal(doc.body.querySelector('.kolnd-modal'), null)
  assert.equal(fixture.toastRegion.parentNode, doc.body)
  await flushPromises()
  assert.equal(bus.count('system:hwmon'), 0)
  assert.equal(bus.count('system:hud-toggle'), 0)
  // Operações pós-destroy são inertes.
  screen.selectTab('usage')
  await screen.loadTab('startup', true)
  await flushPromises()
})

test('destroy remove região de toast própria; createMeuPcScreen exige document', async () => {
  assert.throws(() => createMeuPcScreen({ doc: null }), TypeError)
  const fixture = createMeuPcFixture()
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  attachFakeTauri(win, { invoke: fixture.invoke, bus })
  const container = doc.createElement('div')
  doc.body.append(container)
  const screen = createMeuPcScreen({ doc, win, container })
  await screen.start()
  await flushPromises()
  const ownRegion = doc.body.querySelector('.kolnd-toast-region')
  assert.ok(ownRegion)
  screen.destroy()
  assert.equal(doc.body.querySelector('.kolnd-toast-region'), null)
})

test('listenTauriEvent cobre formatos síncrono/promessa, erro e cancelamento', async () => {
  let unlistened = 0
  const syncWin = {
    __TAURI__: {
      event: {
        listen() {
          return () => {
            unlistened += 1
          }
        }
      }
    }
  }
  listenTauriEvent(syncWin, 'x', () => {})()
  assert.equal(unlistened, 1)

  let resolvedUnlisten = 0
  const pendingWin = {
    __TAURI__: {
      event: {
        listen() {
          return Promise.resolve(() => {
            resolvedUnlisten += 1
          })
        }
      }
    }
  }
  const cancelPending = listenTauriEvent(pendingWin, 'x', () => {})
  cancelPending()
  await flushPromises()
  assert.equal(resolvedUnlisten, 1)

  listenTauriEvent({ __TAURI__: { event: { listen: () => Promise.resolve('x') } } }, 'x', () => {})
  listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.reject(new Error('rejeitou')) } } },
    'x',
    () => {}
  )
  await flushPromises()
  assert.equal(
    listenTauriEvent(
      {
        __TAURI__: {
          event: {
            listen() {
              throw new Error('sincrono')
            }
          }
        }
      },
      'x',
      () => {}
    ),
    null
  )
  assert.equal(
    listenTauriEvent({}, 'x', () => {}),
    null
  )
  const broken = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen() {
            return () => {
              throw new Error('unlisten quebrado')
            }
          }
        }
      }
    },
    'x',
    () => {}
  )
  broken()
})

test('tela sem invoke/win mostra erro de integração em todas as abas', async () => {
  const fixture = createMeuPcFixture()
  const doc = createFakeDocument()
  const container = doc.createElement('div')
  doc.body.append(container)
  const toastRegion = doc.createElement('div')
  doc.body.append(toastRegion)
  const screen = createMeuPcScreen({ doc, win: {}, container, toastRegion })
  await screen.start()
  await flushPromises()
  const panel = container.querySelector('#kolnd-meu-pc-panel-startup')
  assert.match(
    panel.querySelector('[role="alert"]').textContent,
    /Integração com o aplicativo indisponível\./
  )
  // Aba com erro também passa pelo catch compartilhado.
  await screen.loadTab('video', true)
  await flushPromises()
  assert.ok(container.querySelector('#kolnd-meu-pc-panel-video [role="alert"]'))
  assert.ok(fixture.calls.length >= 0)
  screen.destroy()
})

test('Rede: teste de velocidade com 3 rodadas, ping, progresso, cancelamento, sucesso, erro e retry', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'network')
  await flushPromises()
  const { bus } = fixture
  let panel = panelOf(fixture, 'network')
  assert.equal(tabButton(fixture, 'network').textContent, 'Rede')
  assert.match(panel.textContent, /Teste de rede/)
  assert.match(panel.textContent, /Sob demanda/)
  assert.match(panel.textContent, /3 rodadas/)
  assert.match(panel.textContent, /ping/)
  // Progresso fora de execução e inválido é ignorado sem quebrar a tela.
  bus.emit('system:speedtest-progress', {
    phase: 'download',
    bytes: 1,
    totalMs: 5000,
    percent: 10,
    elapsedMs: 100,
    mbps: null
  })

  const testButton = buttonByText(panel, 'Testar rede')
  assert.ok(testButton)
  testButton.dispatch('click')
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /O teste baixa e envia bytes anônimos/)
  assert.match(panel.textContent, /3 rodadas/)
  assert.ok(buttonByText(panel, 'Iniciar teste'))
  buttonByText(panel, 'Agora não').dispatch('click')
  panel = panelOf(fixture, 'network')
  assert.ok(buttonByText(panel, 'Testar rede'))
  assert.equal(fixture.calls.filter((call) => call.command === 'system_speedtest_start').length, 0)

  // Inicia com deferred para observar estado de execução e progresso em tempo real.
  const started = deferred()
  let startCalls = 0
  fixture.overrides.system_speedtest_start = () => {
    startCalls += 1
    return started.promise
  }
  buttonByText(panel, 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /Rodada 1 de 3 · Conectando ao servidor neutro…/)
  const statusNode = panel.querySelector('.kolnd-network__status')
  assert.equal(statusNode.getAttribute('role'), 'status')
  assert.equal(statusNode.getAttribute('aria-live'), 'polite')
  const progressNode = panel.querySelector('[role="progressbar"]')
  assert.ok(progressNode)
  assert.equal(Number(progressNode.value), 0)
  assert.equal(progressNode.getAttribute('aria-label'), 'Progresso do ping')
  assert.ok(buttonByText(panel, 'Cancelar'))
  const stages = panel.querySelectorAll('.kolnd-network__stage')
  assert.deepEqual(
    stages.map((stage) => stage.dataset.stage),
    ['ping', 'download', 'upload']
  )
  assert.equal(stages[0].dataset.state, 'current')
  assert.equal(stages[1].dataset.state, 'pending')
  assert.equal(stages[2].dataset.state, 'pending')
  assert.match(panel.textContent, /Ping/)
  assert.match(panel.textContent, /Medindo…/)

  bus.emit('system:speedtest-progress', {
    phase: 'download',
    bytes: -1,
    totalMs: 5000,
    percent: 1,
    elapsedMs: 1,
    mbps: null
  })
  bus.emit('system:speedtest-progress', {
    phase: 'download',
    bytes: 1048576,
    totalMs: 5000,
    percent: 40,
    elapsedMs: 2000,
    mbps: 80.55
  })
  assert.match(panel.textContent, /Baixando… 40% · 80,6 Mbps/)
  const liveProgress = panel.querySelector('[role="progressbar"]')
  assert.equal(Number(liveProgress.value), 40)
  assert.equal(liveProgress.getAttribute('aria-valuenow'), '40')
  assert.equal(liveProgress.getAttribute('aria-label'), 'Progresso do download')
  assert.match(panel.textContent, /1,00 MB · 2,0 s de 5,0 s/)
  let liveStages = panel.querySelectorAll('.kolnd-network__stage')
  assert.equal(liveStages[0].dataset.state, 'done')
  assert.equal(liveStages[1].dataset.state, 'current')
  assert.equal(liveStages[2].dataset.state, 'pending')
  bus.emit('system:speedtest-progress', {
    phase: 'upload',
    bytes: 2097152,
    totalMs: 4000,
    percent: 75,
    elapsedMs: 3000,
    mbps: 30
  })
  assert.match(panel.textContent, /Enviando… 75% · 30,0 Mbps/)
  assert.equal(
    panel.querySelector('[role="progressbar"]').getAttribute('aria-label'),
    'Progresso do upload'
  )
  liveStages = panel.querySelectorAll('.kolnd-network__stage')
  assert.equal(liveStages[1].dataset.state, 'done')
  assert.equal(liveStages[2].dataset.state, 'current')

  started.resolve(ok(defaultSpeedTestResult()))
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.equal(startCalls, SPEED_TEST_ROUNDS)
  assert.equal(fixture.calls.filter((call) => call.command === 'system_speedtest_start').length, 3)
  assert.match(panel.textContent, /Download/)
  assert.match(panel.textContent, /Upload/)
  assert.match(panel.textContent, /Ping/)
  assert.match(panel.textContent, /120,4 Mbps/)
  assert.match(panel.textContent, /45,6 Mbps/)
  assert.match(panel.textContent, /18 ms/)
  assert.match(panel.textContent, /42,9 MB em 3,0 s/)
  assert.match(panel.textContent, /14,3 MB em 2,7 s/)
  assert.match(panel.textContent, /Média de 3 rodadas · jitter 0 ms/)
  assert.ok(buttonByText(panel, 'Testar rede'))
  assert.equal(panel.querySelector('[role="alert"]'), null)

  // Erro de IPC na execução: mensagem amigável e "Tentar novamente".
  fixture.overrides.system_speedtest_start = () => Promise.reject(new Error('rede caiu'))
  buttonByText(panel, 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  const alert = panel.querySelector('[role="alert"]')
  assert.ok(alert)
  assert.match(alert.textContent, /rede caiu/)
  assert.ok(buttonByText(panel, 'Tentar novamente'))

  // Resultado parcial (upload falhou) mostra cards + erro e não repete rodadas.
  fixture.overrides.system_speedtest_start = () =>
    Promise.resolve(
      ok({
        ...defaultSpeedTestResult({
          ok: false,
          uploadMbps: null,
          uploadBytes: 0,
          uploadMs: null,
          error: 'O upload falhou.'
        })
      })
    )
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /120,4 Mbps/)
  assert.match(panel.textContent, /—/)
  assert.match(panel.querySelector('[role="alert"]').textContent, /O upload falhou\./)
  assert.ok(buttonByText(panel, 'Tentar novamente'))
  // Botão de retry abre a confirmação antes de rodar de novo.
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  assert.ok(buttonByText(panelOf(fixture, 'network'), 'Iniciar teste'))

  // Cancelado: aviso de status, sem cards.
  fixture.overrides.system_speedtest_start = () =>
    Promise.resolve(
      ok({
        ok: false,
        cancelled: true,
        at: null,
        downloadMbps: null,
        uploadMbps: null,
        downloadBytes: 0,
        uploadBytes: 0,
        downloadMs: null,
        uploadMs: null,
        latencyMs: null,
        jitterMs: null,
        error: 'Teste de rede cancelado.'
      })
    )
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  const notice = panel.querySelector('[role="status"].kolnd-meu-pc__notice')
  assert.ok(notice)
  assert.match(notice.textContent, /Teste de rede cancelado; nenhum resultado foi salvo\./)
  assert.equal(panel.querySelector('.kolnd-network__results'), null)

  // Resposta em formato inesperado.
  fixture.overrides.system_speedtest_start = () => Promise.resolve(ok({ ok: 'sim' }))
  buttonByText(panel, 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /formato inesperado/)
  assert.ok(buttonByText(panel, 'Tentar novamente'))

  // Cancelamento pelo botão: pede cancelamento, mostra Cancelando…; erro vira toast.
  const activeStart = deferred()
  fixture.overrides.system_speedtest_start = () => activeStart.promise
  let cancelDeferred = deferred()
  fixture.overrides.system_speedtest_cancel = () => cancelDeferred.promise
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'network')
  buttonByText(panel, 'Cancelar').dispatch('click')
  await flushPromises()
  const cancellingButton = buttonByText(panelOf(fixture, 'network'), 'Cancelando…')
  assert.ok(cancellingButton)
  assert.equal(cancellingButton.disabled, true)
  // Clique duplicado enquanto cancela é ignorado.
  cancellingButton.dispatch('click')
  cancelDeferred.resolve(ok({ ok: false, error: 'Nada em andamento.' }))
  await flushPromises()
  assert.equal(lastToast(fixture), 'Nada em andamento.')
  assert.ok(buttonByText(panelOf(fixture, 'network'), 'Cancelar'))

  fixture.overrides.system_speedtest_cancel = () => Promise.reject(new Error('cancel caiu'))
  buttonByText(panelOf(fixture, 'network'), 'Cancelar').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'cancel caiu')
  assert.ok(buttonByText(panelOf(fixture, 'network'), 'Cancelar'))

  fixture.overrides.system_speedtest_cancel = () => Promise.resolve(ok({ ok: true }))
  buttonByText(panelOf(fixture, 'network'), 'Cancelar').dispatch('click')
  await flushPromises()
  assert.ok(buttonByText(panelOf(fixture, 'network'), 'Cancelando…'))
  activeStart.resolve(
    ok({
      ok: false,
      cancelled: true,
      at: null,
      downloadMbps: null,
      uploadMbps: null,
      downloadBytes: 0,
      uploadBytes: 0,
      downloadMs: null,
      uploadMs: null,
      latencyMs: null,
      jitterMs: null,
      error: 'Teste de rede cancelado.'
    })
  )
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /Teste de rede cancelado; nenhum resultado foi salvo\./)
  assert.ok(buttonByText(panel, 'Testar rede'))

  // Recarregar a aba não chama adaptadores nem comandos legados; o cartão segue disponível.
  const callsBeforeReload = fixture.calls.length
  await fixture.screen.loadTab('network', true)
  await flushPromises()
  panel = panelOf(fixture, 'network')
  assert.match(panel.textContent, /Teste de rede/)
  assert.ok(buttonByText(panel, 'Testar rede'))
  const reloadCalls = fixture.calls
    .slice(callsBeforeReload)
    .filter((call) => call.command.startsWith('system_network') || call.command.startsWith('rede_'))
  assert.equal(reloadCalls.length, 0)
})

test('destruir a tela durante o teste de velocidade pede cancelamento', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'network')
  await flushPromises()
  const pending = deferred()
  fixture.overrides.system_speedtest_start = () => pending.promise
  buttonByText(panelOf(fixture, 'network'), 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  // Simula falha síncrona do invoke ao cancelar no destroy: o catch é best-effort.
  let cancelAttempted = false
  fixture.win.__TAURI__.core.invoke = (command) => {
    if (command === 'system_speedtest_cancel') {
      cancelAttempted = true
      throw new Error('cancel síncrono falhou')
    }
    return Promise.resolve(ok(null))
  }
  fixture.screen.destroy()
  await flushPromises()
  assert.equal(cancelAttempted, true)
  assert.equal(fixture.screen.getActiveTab(), 'network')
})

test('Memória: limpeza automática com toggle, intervalo, validação, salvar, erros e evento', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  const { bus } = fixture
  clickTab(fixture, 'ram')
  await flushPromises()
  let panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Limpeza automática/)
  assert.match(panel.textContent, /Padrão: a cada 10 min/)
  let checkbox = inputById(fixture, 'kolnd-ram-auto-enabled')
  assert.equal(checkbox.checked, true)
  assert.equal(checkbox.getAttribute('role'), 'switch')
  let intervalInput = inputById(fixture, 'kolnd-ram-auto-interval')
  assert.equal(intervalInput.value, '10')
  assert.match(panel.textContent, /Limpeza configurada: a cada 10 min/)
  assert.match(panel.textContent, /Ativada • Limpeza a cada 10 min/)
  assert.match(panel.textContent, /Próxima execução em cerca de 10 min/)
  assert.match(panel.textContent, /Nenhuma execução automática registrada ainda\./)
  const statusLine = panel.querySelector('.kolnd-meu-pc__ram-auto-status [role="status"]')
  assert.ok(statusLine)
  assert.equal(statusLine.getAttribute('aria-live'), 'polite')

  // Validação inline: valor fora da faixa não chama o IPC e exibe erro acessível.
  const callsBefore = fixture.calls.filter((call) => call.command === 'system_ram_auto_set').length
  intervalInput.value = '0'
  intervalInput.dispatch('input')
  buttonByText(panel, 'Salvar limpeza automática').dispatch('click')
  panel = panelOf(fixture, 'ram')
  const inlineError = panel.querySelector('.kolnd-meu-pc__field-error')
  assert.equal(inlineError.hidden, false)
  assert.equal(inlineError.getAttribute('role'), 'alert')
  assert.match(inlineError.textContent, /entre 1 e 60 minutos/)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').getAttribute('aria-invalid'), 'true')
  assert.equal(
    fixture.calls.filter((call) => call.command === 'system_ram_auto_set').length,
    callsBefore
  )

  // Digitar novamente limpa o erro inline.
  intervalInput = inputById(fixture, 'kolnd-ram-auto-interval')
  intervalInput.value = '15'
  intervalInput.dispatch('input')
  panel = panelOf(fixture, 'ram')
  assert.equal(panel.querySelector('.kolnd-meu-pc__field-error').hidden, true)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').hasAttribute('aria-invalid'), false)

  // Salvar intervalo válido atualiza o estado real com feedback status.
  buttonByText(panel, 'Salvar limpeza automática').dispatch('click')
  await flushPromises()
  const intervalCall = fixture.calls.filter((call) => call.command === 'system_ram_auto_set').pop()
  assert.deepEqual(intervalCall.args, {
    payload: { enabled: true, intervalMinutes: 15 }
  })
  panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Limpeza configurada: a cada 15 min/)
  assert.match(panel.textContent, /Limpeza automática salva: a cada 15 min\./)
  assert.match(panel.textContent, /Próxima execução em cerca de 15 min/)
  const feedback = panel.querySelector('.kolnd-meu-pc__ram-auto-feedback')
  assert.equal(feedback.getAttribute('role'), 'status')
  assert.equal(feedback.hidden, false)

  // Desligar: input/salvar ficam desabilitados e o status reflete desativada.
  checkbox = inputById(fixture, 'kolnd-ram-auto-enabled')
  checkbox.checked = false
  checkbox.dispatch('change')
  await flushPromises()
  const disableCall = fixture.calls.filter((call) => call.command === 'system_ram_auto_set').pop()
  assert.deepEqual(disableCall.args, {
    payload: { enabled: false, intervalMinutes: 15 }
  })
  panel = panelOf(fixture, 'ram')
  checkbox = inputById(fixture, 'kolnd-ram-auto-enabled')
  assert.equal(checkbox.checked, false)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').disabled, true)
  assert.equal(buttonByText(panel, 'Salvar limpeza automática').disabled, true)
  assert.match(panel.textContent, /Desativada • Limpeza a cada 15 min/)
  assert.match(panel.textContent, /Sem execução agendada/)
  assert.match(panel.textContent, /Limpeza automática desativada\./)

  // Religar.
  checkbox.checked = true
  checkbox.dispatch('change')
  await flushPromises()
  panel = panelOf(fixture, 'ram')
  assert.equal(inputById(fixture, 'kolnd-ram-auto-enabled').checked, true)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').disabled, false)
  assert.equal(buttonByText(panel, 'Salvar limpeza automática').disabled, false)

  // Erro do IPC ao salvar: reverte o rascunho, mantém o estado e mostra alerta.
  fixture.overrides.system_ram_auto_set = () => Promise.reject(new Error('disco cheio'))
  intervalInput = inputById(fixture, 'kolnd-ram-auto-interval')
  intervalInput.value = '30'
  intervalInput.dispatch('input')
  buttonByText(panel, 'Salvar limpeza automática').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'ram')
  const saveError = panel.querySelector('.kolnd-meu-pc__ram-auto-feedback')
  assert.equal(saveError.getAttribute('role'), 'alert')
  assert.equal(saveError.hidden, false)
  assert.match(saveError.textContent, /disco cheio/)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').value, '15')
  assert.match(panel.textContent, /Limpeza configurada: a cada 15 min/)
  delete fixture.overrides.system_ram_auto_set

  // Resposta malformada do backend vira erro amigável.
  fixture.overrides.system_ram_auto_set = () => Promise.resolve(ok({}))
  intervalInput = inputById(fixture, 'kolnd-ram-auto-interval')
  intervalInput.value = '20'
  intervalInput.dispatch('input')
  buttonByText(panel, 'Salvar limpeza automática').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'ram')
  assert.match(
    panel.querySelector('.kolnd-meu-pc__ram-auto-feedback').textContent,
    /formato inesperado/
  )
  delete fixture.overrides.system_ram_auto_set

  // Evento system:ram-auto: em andamento e concluído atualizam status e textos.
  bus.emit('system:ram-auto', {
    enabled: true,
    intervalMinutes: 15,
    state: 'running',
    running: true,
    nextRunInMs: 0
  })
  panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Executando limpeza automática…/)
  assert.match(panel.textContent, /Limpeza automática em andamento…/)
  bus.emit('system:ram-auto', {
    enabled: true,
    intervalMinutes: 20,
    state: 'scheduled',
    running: false,
    lastRunAt: '2026-12-17T12:00:00.000Z',
    lastOk: true,
    lastTrimmedProcesses: 4,
    lastFreedBytes: 2 * 1024 * 1024,
    nextRunAt: '2026-12-17T12:20:00.000Z',
    nextRunInMs: 20 * 60000
  })
  panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Ativada • Limpeza a cada 20 min/)
  assert.match(
    panel.textContent,
    /Última execução automática: .* — 4 processos, 2,00 MB liberados\./
  )
  assert.match(panel.textContent, /Próxima execução em cerca de 20 min/)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-interval').value, '20')
  assert.equal(panel.querySelector('.kolnd-meu-pc__ram-auto-feedback').hidden, true)
  bus.emit('system:ram-auto', 'lixo')
  bus.emit('system:ram-auto', {
    enabled: false,
    intervalMinutes: 20,
    state: 'disabled',
    running: false,
    lastRunAt: '2026-12-17T12:20:00.000Z',
    lastOk: false,
    lastError: 'trim falhou'
  })
  panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Desativada • Limpeza a cada 20 min/)
  assert.match(panel.textContent, /falhou: trim falhou/)
  assert.equal(inputById(fixture, 'kolnd-ram-auto-enabled').checked, false)
})

test('Memória: limpeza automática indisponível e erro de carga com retry', async () => {
  const fixture = createMeuPcFixture({
    overrides: {
      system_ram_auto_get: () => Promise.resolve(ok({ enabled: 'x' }))
    }
  })
  await startScreen(fixture)
  clickTab(fixture, 'ram')
  await flushPromises()
  let panel = panelOf(fixture, 'ram')
  assert.match(panel.textContent, /Não foi possível ler a configuração da limpeza automática\./)
  assert.match(panel.textContent, /Memória em uso/)

  const broken = createMeuPcFixture()
  broken.overrides.system_ram_auto_get = () => Promise.reject(new Error('auto falhou'))
  await startScreen(broken)
  clickTab(broken, 'ram')
  await flushPromises()
  panel = panelOf(broken, 'ram')
  assert.match(panel.textContent, /auto falhou/)
  delete broken.overrides.system_ram_auto_get
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  await flushPromises()
  panel = panelOf(broken, 'ram')
  assert.match(panel.textContent, /Ativada • Limpeza a cada 10 min/)
})

test('Benchmark: visual, perfil, execução combinada, delta e modal de limpar histórico', async () => {
  const entries = [
    { kind: 'cpu', score: 200, threads: 8, cpuModel: 'CPU X', capturedAt: NOW },
    { kind: 'gpu', score: 90.5, gpuModel: 'GPU X', capturedAt: NOW },
    { kind: 'cpu', score: 160, threads: 8, cpuModel: 'CPU X', capturedAt: NOW }
  ]
  const fixture = createMeuPcFixture({ data: { benchmark: entries } })
  await startScreen(fixture)
  clickTab(fixture, 'benchmark')
  await flushPromises()
  let panel = panelOf(fixture, 'benchmark')
  assert.match(panel.textContent, /Benchmark de CPU e GPU/)
  assert.match(panel.textContent, /Pontuação final/)
  assert.match(panel.textContent, /Recorde pessoal: 200,00 pts/)
  const gamesButton = buttonByText(panel, 'Games')
  const iaButton = buttonByText(panel, 'IA local')
  const geralButton = buttonByText(panel, 'Geral')
  assert.equal(gamesButton.getAttribute('aria-pressed'), 'true')
  gamesButton.dispatch('click')
  buttonByText(panelOf(fixture, 'benchmark'), 'IA local').dispatch('click')
  panel = panelOf(fixture, 'benchmark')
  assert.equal(buttonByText(panel, 'IA local').getAttribute('aria-pressed'), 'true')
  buttonByText(panel, 'Geral').dispatch('click')
  panel = panelOf(fixture, 'benchmark')
  assert.equal(buttonByText(panel, 'Geral').getAttribute('aria-pressed'), 'true')
  assert.match(panel.textContent, /↑ 25,0% vs\. execução anterior/)
  assert.ok(panel.querySelector('.kolnd-bench-gauge'))
  assert.ok(panel.querySelector('[aria-hidden="true"]'))
  assert.ok(iaButton && geralButton)

  // Execução combinada: GPU (WebGL mockado) e depois CPU.
  let tick = 0
  fixture.win.performance.now = () => {
    tick += 100
    return tick
  }
  fixture.win.requestAnimationFrame = (callback) => callback()
  const originalCreate = fixture.doc.createElement.bind(fixture.doc)
  const glMock = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    FLOAT: 7,
    TRIANGLES: 8,
    createShader: () => ({}),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader() {},
    linkProgram() {},
    getProgramParameter: () => true,
    useProgram() {},
    createBuffer: () => ({}),
    bindBuffer() {},
    bufferData() {},
    getAttribLocation: () => 0,
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation: () => ({}),
    uniform1f() {},
    drawArrays() {},
    finish() {}
  }
  fixture.doc.createElement = (tag) => {
    const node = originalCreate(tag)
    if (tag === 'canvas') node.getContext = (type) => (type === 'webgl' ? glMock : null)
    return node
  }
  fixture.overrides.system_benchmark_cpu = () =>
    Promise.resolve(
      ok({
        entry: { kind: 'cpu', score: 210, threads: 8, cpuModel: 'CPU X', capturedAt: NOW },
        entries
      })
    )
  const beforeGpu = fixture.calls.filter((call) => call.command === 'system_benchmark_save_gpu').length
  const runAll = buttonByText(panelOf(fixture, 'benchmark'), 'Executar benchmark')
  runAll.dispatch('click')
  await flushPromises()
  const after = fixture.calls.filter((call) => call.command === 'system_benchmark_save_gpu').length
  assert.equal(after, beforeGpu + 1)
  assert.ok(fixture.calls.some((call) => call.command === 'system_benchmark_cpu'))
  assert.match(toastMessages(fixture).join(' | '), /CPU: 210,00 pontos\./)

  // CPU combinada com GPU indisponível continua para a CPU.
  fixture.doc.createElement = (tag) => {
    const node = originalCreate(tag)
    if (tag === 'canvas') node.getContext = () => null
    return node
  }
  fixture.overrides.system_benchmark_cpu = () =>
    Promise.resolve(
      ok({
        entry: { kind: 'cpu', score: 200, threads: 8, cpuModel: 'CPU X', capturedAt: NOW },
        entries
      })
    )
  buttonByText(panelOf(fixture, 'benchmark'), 'Executar benchmark').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /WebGL indisponível/)

  // Erro na CPU combinada mostra alerta inline e toast.
  fixture.overrides.system_benchmark_cpu = () => Promise.reject(new Error('cpu combinada falhou'))
  fixture.doc.createElement = (tag) => {
    const node = originalCreate(tag)
    if (tag === 'canvas') node.getContext = (type) => (type === 'webgl' ? glMock : null)
    return node
  }
  tick = 0
  buttonByText(panelOf(fixture, 'benchmark'), 'Executar benchmark').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'benchmark')
  assert.match(panel.textContent, /cpu combinada falhou/)
  assert.ok(panel.querySelector('[role="alert"]'))

  // Limpar histórico: abre modal, confirma e zera a lista.
  fixture.overrides.system_benchmark_clear = () => Promise.resolve(ok([]))
  buttonByText(panelOf(fixture, 'benchmark'), 'Limpar histórico').dispatch('click')
  const modal = fixture.doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /Limpar histórico do benchmark\?/)
  findButtonByText(modal, 'Limpar histórico').dispatch('click')
  await flushPromises()
  assert.equal(fixture.calls.some((call) => call.command === 'system_benchmark_clear'), true)
  assert.match(toastMessages(fixture).join(' | '), /Histórico do benchmark limpo\./)
  panel = panelOf(fixture, 'benchmark')
  assert.match(panel.textContent, /Nenhum resultado de benchmark salvo ainda\./)

  // Erro ao limpar mantém o modal aberto e mostra toast.
  fixture.overrides.system_benchmark_results = () => Promise.resolve(ok(entries))
  await fixture.screen.loadTab('benchmark', true)
  await flushPromises()
  fixture.overrides.system_benchmark_clear = () => Promise.reject(new Error('limpar falhou'))
  buttonByText(panelOf(fixture, 'benchmark'), 'Limpar histórico').dispatch('click')
  const modal2 = fixture.doc.body.querySelector('.kolnd-modal')
  findButtonByText(modal2, 'Limpar histórico').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /limpar falhou/)
  findButtonByText(fixture.doc.body.querySelector('.kolnd-modal'), 'Cancelar').dispatch('click')
})

test('Monitor: gráfico, rede, processos, pausa, ordenação e sensores', async () => {
  const extended = {
    ...defaultHwmon(),
    systemDiskFreeBytes: 700,
    systemDiskTotalBytes: 1000,
    netRxBytesTotal: 1000,
    netTxBytesTotal: 500,
    sensorsInstalled: false,
    processes: [
      { pid: 1, name: 'a.exe', workingSetBytes: 2 * 1024 * 1024, cpuTimeMs: 100 },
      { pid: 2, name: 'b.exe', workingSetBytes: 1 * 1024 * 1024, cpuTimeMs: 100 }
    ]
  }
  const fixture = createMeuPcFixture({ data: { hwmon: extended } })
  await startScreen(fixture)
  clickTab(fixture, 'monitor')
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /Histórico ao vivo/)
  assert.match(panel.textContent, /PawnIO não instalado/)
  assert.match(panel.textContent, /Processos principais/)
  assert.match(panel.textContent, /a\.exe/)
  assert.ok(panel.querySelector('.kolnd-monitor-spark__svg'))
  assert.ok(panel.querySelector('[role="progressbar"]'))
  assert.match(panel.textContent, /Aguardando segunda amostra/)

  // Segunda amostra calcula rede e CPU por processo.
  const second = {
    ...extended,
    capturedAt: '2026-12-16T12:34:57.000Z',
    netRxBytesTotal: 3048,
    netTxBytesTotal: 1524,
    cpuUsagePercent: 60,
    processes: [
      { pid: 1, name: 'a.exe', workingSetBytes: 2 * 1024 * 1024, cpuTimeMs: 600 },
      { pid: 2, name: 'b.exe', workingSetBytes: 1 * 1024 * 1024, cpuTimeMs: 100 }
    ]
  }
  fixture.overrides.system_hwmon_sample = () => Promise.resolve(ok(second))
  buttonByText(panel, 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /2,00 KB\/s/)
  assert.match(panel.textContent, /1,00 KB\/s/)
  assert.match(panel.textContent, /50,0% CPU/)

  // Ordenar por CPU e por memória.
  buttonByText(panel, 'Por CPU').dispatch('click')
  panel = panelOf(fixture, 'monitor')
  assert.equal(buttonByText(panel, 'Por CPU').getAttribute('aria-pressed'), 'true')
  buttonByText(panel, 'Por memória').dispatch('click')

  // Iniciar monitor, pausar (eventos ignorados) e retomar.
  fixture.overrides.system_hwmon_start = () => Promise.resolve(ok({ running: true, intervalMs: 500 }))
  buttonByText(panelOf(fixture, 'monitor'), 'Iniciar monitor').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.ok(buttonByText(panel, 'Pausar monitor'))
  buttonByText(panel, 'Pausar monitor').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.ok(buttonByText(panel, 'Retomar monitor'))
  assert.match(panel.textContent, /Pausado/)
  fixture.bus.emit('system:hwmon', { ...second, cpuUsagePercent: 99 })
  assert.doesNotMatch(panelOf(fixture, 'monitor').textContent, /99,0%/)
  buttonByText(panelOf(fixture, 'monitor'), 'Retomar monitor').dispatch('click')
  await flushPromises()
  fixture.bus.emit('system:hwmon', { ...second, cpuUsagePercent: 77.7 })
  assert.match(panelOf(fixture, 'monitor').textContent, /77,7%/)
  buttonByText(panelOf(fixture, 'monitor'), 'Parar monitor').dispatch('click')
  await flushPromises()

  // Snapshot sem processos e com erro com retry.
  fixture.overrides.system_hwmon_sample = () =>
    Promise.resolve(ok({ ...defaultHwmon(), sensorsInstalled: true }))
  buttonByText(panelOf(fixture, 'monitor'), 'Amostrar agora').dispatch('click')
  await flushPromises()
  assert.match(panelOf(fixture, 'monitor').textContent, /Processos indisponíveis nesta leitura\./)
  assert.match(panelOf(fixture, 'monitor').textContent, /PawnIO instalado/)
  fixture.overrides.system_hwmon_sample = () => Promise.reject(new Error('falha retry'))
  buttonByText(panelOf(fixture, 'monitor'), 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /falha retry/)
  fixture.overrides.system_hwmon_sample = () => Promise.resolve(ok(second))
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  await flushPromises()
  assert.equal(panelOf(fixture, 'monitor').querySelector('[role="alert"]'), null)
  fixture.screen.destroy()
  await flushPromises()
})

test('HUD FPS: captura automática, retry em falha/cancelamento e config_set ao alternar overlay', async () => {
  const fixture = createMeuPcFixture()
  fixture.data.hud.captureActivation = 'failed'
  await startScreen(fixture)
  clickTab(fixture, 'hud')
  await flushPromises()
  let panel = panelOf(fixture, 'hud')
  // Botão fixo não existe; em falha/cancelamento aparece apenas o retry.
  assert.equal(findButtonByText(panel, 'Ativar captura de FPS'), null)
  assert.ok(findButtonByText(panel, 'Tentar ativar captura de FPS'))
  assert.match(panel.textContent, /não foi ativada automaticamente/)

  // Estado inProgress mostra status e não mostra retry.
  fixture.data.hud.captureActivation = 'inProgress'
  await fixture.screen.loadTab('hud', true)
  await flushPromises()
  panel = panelOf(fixture, 'hud')
  assert.match(panel.textContent, /Ativando a captura de FPS automaticamente/)
  assert.equal(findButtonByText(panel, 'Tentar ativar captura de FPS'), null)

  // Cancelado mostra aviso específico e permite retry.
  fixture.data.hud.captureActivation = 'cancelled'
  await fixture.screen.loadTab('hud', true)
  await flushPromises()
  panel = panelOf(fixture, 'hud')
  assert.match(panel.textContent, /permissão de administrador para a captura de FPS foi cancelada/)
  fixture.data.hud.captureActivation = 'failed'
  await fixture.screen.loadTab('hud', true)
  await flushPromises()
  panel = panelOf(fixture, 'hud')

  fixture.overrides.system_hud_fps_activate = () => Promise.resolve(ok({ ok: true, reading: defaultHudStatus().fps }))
  buttonByText(panel, 'Tentar ativar captura de FPS').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /Captura de FPS ativada\./)
  panel = panelOf(fixture, 'hud')
  fixture.overrides.system_hud_fps_activate = () =>
    Promise.resolve(ok({ ok: false, cancelled: true, error: 'Permissão negada.' }))
  buttonByText(panel, 'Tentar ativar captura de FPS').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /Permissão negada\./)
  panel = panelOf(fixture, 'hud')
  fixture.overrides.system_hud_fps_activate = () => Promise.resolve(ok({ ok: false, error: '' }))
  buttonByText(panel, 'Tentar ativar captura de FPS').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /Não foi possível ativar a captura de FPS\./)
  panel = panelOf(fixture, 'hud')
  fixture.overrides.system_hud_fps_activate = () => Promise.reject(new Error('uac falhou'))
  buttonByText(panel, 'Tentar ativar captura de FPS').dispatch('click')
  await flushPromises()
  assert.match(toastMessages(fixture).join(' | '), /uac falhou/)
  delete fixture.overrides.system_hud_fps_activate

  // Alternar overlay persiste visible via config_set (best-effort).
  const before = fixture.calls.filter((call) => call.command === 'system_hud_config_set').length
  buttonByText(panelOf(fixture, 'hud'), 'Mostrar sobreposição').dispatch('click')
  await flushPromises()
  const after = fixture.calls.filter((call) => call.command === 'system_hud_config_set')
  assert.equal(after.length, before + 1)
  assert.deepEqual(after[after.length - 1].args, { payload: { visible: true } })
  fixture.screen.destroy()
  await flushPromises()
})

test('Saúde: Windows (DISM/SFC), discos, tendência e alertas', async () => {
  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  // Evento antes da aba montada não quebra (refs nulos).
  fixture.bus.emit('saude-windows:progress', { supported: true, running: true, stage: 'starting' })
  clickTab(fixture, 'health')
  await flushPromises()
  let panel = panelOf(fixture, 'health')
  assert.ok(panel.querySelector('.kolnd-health'))
  assert.match(panel.textContent, /Saúde do Windows/)
  assert.ok(panel.querySelector('.kolnd-health-summary'))
  assert.ok(panel.querySelector('.kolnd-health-summary-icon'))
  assert.match(panel.querySelector('.kolnd-health-summary').textContent, /Visão geral da saúde/)
  assert.equal(panel.querySelector('.kolnd-health-summary-status').getAttribute('role'), 'status')
  assert.equal(panel.querySelectorAll('.kolnd-health-overview .kolnd-health-stat').length, 4)
  assert.equal(panel.querySelectorAll('.kolnd-health-card').length, 4)
  assert.ok(panel.querySelector('.kolnd-health-card--windows .kolnd-health-card-icon--windows'))
  assert.ok(panel.querySelector('.kolnd-health-card--disks .kolnd-health-card-icon--disks'))
  assert.ok(panel.querySelector('.kolnd-health-card--trend .kolnd-health-card-icon--trend'))
  assert.ok(panel.querySelector('.kolnd-health-card--history .kolnd-health-card-icon--history'))
  const initialProgress = panel.querySelector('.kolnd-health-card--windows [role="progressbar"]')
  assert.ok(initialProgress)
  assert.equal(initialProgress.getAttribute('aria-valuemin'), '0')
  assert.equal(initialProgress.getAttribute('aria-valuemax'), '100')
  assert.equal(initialProgress.getAttribute('aria-valuenow'), '0')
  assert.equal(initialProgress.getAttribute('aria-valuetext'), 'Progresso indeterminado')
  assert.equal(initialProgress.getAttribute('data-indeterminate'), 'true')
  const initialSteps = panel.querySelectorAll('.kolnd-health-step')
  assert.equal(initialSteps.length, 4)
  assert.equal(
    initialSteps.every((step) => step.classList.contains('kolnd-health-step--pending')),
    true
  )
  assert.match(panel.textContent, /Aguardando início/)
  assert.match(panel.textContent, /SSD NVMe/)
  assert.match(panel.textContent, /Leitura básica \(sem administrador\)/)
  assert.match(panel.textContent, /Desgaste: — \(requer administrador\)/)
  assert.match(panel.textContent, /50% livre/)
  assert.match(panel.textContent, /Tendência e alertas/)
  assert.match(panel.textContent, /Alertas de saúde: desativados/)
  assert.match(panel.textContent, /CPU 55,5 °C/)
  assert.match(panel.textContent, /Log: C:\\ProgramData\\Kolnd Hub\\saude\\ultimo\.log/)
  const initialDisk = panel.querySelector('.kolnd-health-disk')
  assert.ok(initialDisk)
  assert.equal(initialDisk.getAttribute('data-tone'), 'success')
  const initialVolumeMeter = panel.querySelector(
    '.kolnd-health-volume [role="progressbar"]'
  )
  assert.ok(initialVolumeMeter)
  assert.equal(initialVolumeMeter.getAttribute('aria-valuenow'), '50')
  assert.equal(initialVolumeMeter.getAttribute('aria-valuemin'), '0')
  assert.equal(initialVolumeMeter.getAttribute('aria-valuemax'), '100')
  let startBtn = buttonByText(panel, 'Verificar Windows (DISM + SFC)')
  let cancelBtn = buttonByText(panel, 'Cancelar verificação')
  assert.equal(startBtn.disabled, false)
  assert.equal(cancelBtn.hidden, true)

  // Início: busy, bloqueio de clique duplicado, status running e cancelar.
  const startGate = deferred()
  fixture.overrides.saude_windows_start = (args, calls, data) =>
    startGate.promise.then(() => {
      data.healthWindows = { ...defaultHealthWindows(), running: true, stage: 'starting' }
      return ok({ supported: true, ok: true })
    })
  startBtn.dispatch('click')
  startBtn.dispatch('click')
  cancelBtn.dispatch('click')
  startGate.resolve()
  await flushPromises()
  delete fixture.overrides.saude_windows_start
  assert.equal(lastToast(fixture), 'Verificação solicitada. O Windows vai pedir permissão de administrador (UAC).')
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Preparando \(UAC\)/)
  assert.match(panel.textContent, /indeterminado/)
  assert.equal(panel.querySelector('.kolnd-health-summary').getAttribute('data-tone'), 'accent')
  assert.match(
    panel.querySelector('.kolnd-health-summary-badge').textContent,
    /Verificação em andamento/
  )
  startBtn = buttonByText(panel, 'Verificar Windows (DISM + SFC)')
  cancelBtn = buttonByText(panel, 'Cancelar verificação')
  assert.equal(startBtn.disabled, true)
  assert.equal(cancelBtn.hidden, false)
  assert.equal(cancelBtn.disabled, false)

  fixture.bus.emit('saude-windows:progress', {
    supported: true,
    running: true,
    stage: 'sfc',
    percent: 100,
    elapsedMs: 95000,
    cancelRequested: false,
    lastResult: null,
    logPath: 'C:\\log.txt'
  })
  fixture.bus.emit('saude-windows:progress', null)
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /SFC — verificação de arquivos/)
  assert.match(panel.textContent, /100%/)
  assert.match(panel.textContent, /1 min 35 s/)
  const progressNode = panel.querySelector('.kolnd-health-card--windows [role="progressbar"]')
  assert.equal(progressNode.getAttribute('aria-valuenow'), '100')
  assert.equal(progressNode.getAttribute('aria-valuetext'), '100%')
  assert.equal(progressNode.getAttribute('data-indeterminate'), null)
  assert.equal(progressNode.querySelector('.kolnd-health-progress-fill').style.width, '100%')
  const progressSteps = panel.querySelectorAll('.kolnd-health-step')
  assert.equal(progressSteps[2].classList.contains('kolnd-health-step--done'), true)
  assert.equal(progressSteps[3].classList.contains('kolnd-health-step--active'), true)
  assert.equal(progressSteps[3].getAttribute('aria-current'), 'step')

  cancelBtn = buttonByText(panel, 'Cancelar verificação')
  cancelBtn.dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Cancelamento pedido; o fluxo para ao terminar a etapa atual.')
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /cancelamento pedido/)
  assert.equal(buttonByText(panel, 'Cancelar verificação').disabled, true)

  fixture.bus.emit('saude-windows:progress', {
    supported: true,
    running: false,
    stage: 'done',
    percent: 100,
    elapsedMs: null,
    cancelRequested: false,
    logPath: 'C:\\log.txt',
    lastResult: { status: 'repaired', stage: 'sfc', at: NOW, summary: 'Reparos aplicados.' }
  })
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Reparado: Reparos aplicados\./)
  const doneResult = panel.querySelector('.kolnd-health-result')
  assert.equal(doneResult.hidden, false)
  assert.equal(doneResult.getAttribute('data-tone'), 'success')
  assert.equal(
    panel
      .querySelectorAll('.kolnd-health-step')
      .every((step) => step.classList.contains('kolnd-health-step--done')),
    true
  )
  assert.equal(panel.querySelector('.kolnd-health-summary').getAttribute('data-tone'), 'success')
  assert.equal(buttonByText(panel, 'Cancelar verificação').hidden, true)
  assert.equal(buttonByText(panel, 'Verificar Windows (DISM + SFC)').disabled, false)

  fixture.bus.emit('saude-windows:progress', {
    supported: true,
    running: false,
    stage: 'done',
    percent: null,
    elapsedMs: null,
    cancelRequested: false,
    logPath: null,
    error: 'UAC cancelado.',
    cancelled: true
  })
  panel = panelOf(fixture, 'health')
  const errorNode = panel.querySelector('.kolnd-meu-pc__health-error')
  assert.equal(errorNode.textContent, 'UAC cancelado.')
  assert.equal(errorNode.getAttribute('role'), 'alert')

  // Erros de start/cancel (resultado ok=false sem mensagem, com mensagem e rejeição).
  fixture.overrides.saude_windows_start = () => Promise.resolve(ok({ supported: true, ok: false, error: 'Ocupado.' }))
  buttonByText(panelOf(fixture, 'health'), 'Verificar Windows (DISM + SFC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Ocupado.')
  fixture.overrides.saude_windows_start = () => Promise.resolve(ok({ supported: false, ok: false }))
  buttonByText(panelOf(fixture, 'health'), 'Verificar Windows (DISM + SFC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível iniciar a verificação.')
  fixture.overrides.saude_windows_start = () => Promise.reject(new Error('start caiu'))
  buttonByText(panelOf(fixture, 'health'), 'Verificar Windows (DISM + SFC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'start caiu')
  delete fixture.overrides.saude_windows_start

  fixture.overrides.saude_windows_cancel = () => Promise.resolve(ok({ ok: false, error: 'Sem execução.' }))
  buttonByText(panelOf(fixture, 'health'), 'Cancelar verificação').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Sem execução.')
  fixture.overrides.saude_windows_cancel = () => Promise.resolve(ok({ ok: false }))
  buttonByText(panelOf(fixture, 'health'), 'Cancelar verificação').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível pedir o cancelamento.')
  fixture.overrides.saude_windows_cancel = () => Promise.reject(new Error('cancel caiu'))
  buttonByText(panelOf(fixture, 'health'), 'Cancelar verificação').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'cancel caiu')
  delete fixture.overrides.saude_windows_cancel

  // Falha ao reler status após ação é silenciosa (usa evento/estado atual).
  fixture.overrides.saude_windows_status = () => Promise.reject(new Error('status caiu'))
  fixture.overrides.saude_windows_start = () => Promise.resolve(ok({ supported: true, ok: true }))
  buttonByText(panelOf(fixture, 'health'), 'Verificar Windows (DISM + SFC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Verificação solicitada. O Windows vai pedir permissão de administrador (UAC).')
  delete fixture.overrides.saude_windows_status
  delete fixture.overrides.saude_windows_start

  // Discos: atualizar com busy, snapshot sem disco, erro inline e detalhes admin.
  const refreshGate = deferred()
  fixture.overrides.saude_discos_refresh = () => refreshGate.promise
  buttonByText(panelOf(fixture, 'health'), 'Atualizar discos').dispatch('click')
  buttonByText(panelOf(fixture, 'health'), 'Atualizar discos').dispatch('click')
  fixture.data.healthDiscos = {
    supported: true,
    at: null,
    source: 'basic',
    disks: [
      {
        id: '9',
        nome: 'Disco Exemplo',
        tipo: 'desconhecido',
        tipoMotivo: 'driver sem tipo',
        saude: 'desconhecido',
        saudeMotivo: 'driver sem saúde',
        desgaste: { valor: null, motivo: null },
        horasLigado: { valor: 10 },
        temperaturaC: { valor: 40 },
        errosLeitura: { valor: 0 },
        errosEscrita: { valor: 1 },
        volumes: []
      }
    ],
    volumesSemDisco: [{ letra: 'Z:', livrePercent: { valor: 5 } }]
  }
  refreshGate.resolve(ok(fixture.data.healthDiscos))
  await flushPromises()
  delete fixture.overrides.saude_discos_refresh
  assert.equal(lastToast(fixture), 'Discos atualizados.')
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Disco Exemplo/)
  assert.match(panel.textContent, /Tipo: driver sem tipo/)
  assert.match(panel.textContent, /Saúde: driver sem saúde/)
  assert.match(panel.textContent, /Volumes sem disco associado: Z:/)

  fixture.overrides.saude_discos_refresh = () =>
    Promise.resolve(ok({ supported: true, at: null, source: 'basic', disks: [] }))
  buttonByText(panel, 'Atualizar discos').dispatch('click')
  await flushPromises()
  assert.match(panelOf(fixture, 'health').textContent, /Nenhum disco encontrado\./)

  fixture.overrides.saude_discos_refresh = () =>
    Promise.resolve(ok({ supported: true, at: null, source: 'basic', disks: [], error: 'Disco travado.' }))
  buttonByText(panelOf(fixture, 'health'), 'Atualizar discos').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Disco travado.')
  assert.match(panelOf(fixture, 'health').textContent, /Disco travado\./)

  fixture.overrides.saude_discos_refresh = () => Promise.reject(new Error('refresh caiu'))
  buttonByText(panelOf(fixture, 'health'), 'Atualizar discos').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'refresh caiu')
  delete fixture.overrides.saude_discos_refresh

  // Detalhes com administrador: recarrega histórico; histórico best-effort.
  const trendCallsBefore = fixture.calls.filter((item) => item.command === 'saude_tendencia_get_history').length
  buttonByText(panelOf(fixture, 'health'), 'Detalhes com administrador (UAC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Detalhes dos discos atualizados com administrador.')
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Detalhes com administrador \(UAC\)/)
  assert.match(panel.textContent, /82%/)
  assert.match(panel.textContent, /1\.234 h/)
  assert.match(panel.textContent, /45,0 °C/)
  const wearMeter = panel.querySelector('[aria-label="Desgaste do disco SSD NVMe"]')
  assert.ok(wearMeter)
  assert.equal(wearMeter.getAttribute('role'), 'progressbar')
  assert.equal(wearMeter.getAttribute('aria-valuenow'), '82')
  assert.equal(wearMeter.getAttribute('aria-valuemin'), '0')
  assert.equal(wearMeter.getAttribute('aria-valuemax'), '100')
  assert.equal(wearMeter.getAttribute('data-tone'), 'warning')
  assert.ok(
    fixture.calls.filter((item) => item.command === 'saude_tendencia_get_history').length >
      trendCallsBefore
  )
  const elevatedCall = fixture.calls
    .filter((item) => item.command === 'saude_discos_get')
    .at(-1)
  assert.deepEqual(elevatedCall.args, { payload: { elevated: true } })

  fixture.overrides.saude_tendencia_get_history = () => Promise.reject(new Error('trend caiu'))
  fixture.overrides.saude_discos_get = (args) =>
    Promise.resolve(ok(args?.payload?.elevated ? fixture.data.healthDiscosAdmin : fixture.data.healthDiscos))
  buttonByText(panel, 'Detalhes com administrador (UAC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Detalhes dos discos atualizados com administrador.')
  delete fixture.overrides.saude_tendencia_get_history
  delete fixture.overrides.saude_discos_get

  fixture.overrides.saude_discos_get = () =>
    Promise.resolve(ok({ supported: true, at: null, source: 'basic', disks: [], error: 'UAC cancelado.' }))
  buttonByText(panelOf(fixture, 'health'), 'Detalhes com administrador (UAC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'UAC cancelado.')
  fixture.overrides.saude_discos_get = () => Promise.reject(new Error('elevado caiu'))
  buttonByText(panelOf(fixture, 'health'), 'Detalhes com administrador (UAC)').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'elevado caiu')
  delete fixture.overrides.saude_discos_get

  // Não suportado (fora do Windows): aviso honesto em Windows e discos.
  fixture.overrides.saude_windows_status = () =>
    Promise.resolve(ok({ supported: false, running: false, stage: 'idle', percent: null, elapsedMs: null, cancelRequested: false, lastResult: null, logPath: null }))
  fixture.overrides.saude_discos_get = () =>
    Promise.resolve(ok({ supported: false, at: null, source: 'basic', disks: [] }))
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Exclusivo do Windows/)
  assert.match(panel.textContent, /disponível apenas no Windows/)
  delete fixture.overrides.saude_windows_status
  delete fixture.overrides.saude_discos_get

  // Status inválido vira fallback honesto (não suportado).
  fixture.overrides.saude_windows_status = () => Promise.resolve(ok(null))
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  assert.match(panelOf(fixture, 'health').textContent, /Exclusivo do Windows/)
  delete fixture.overrides.saude_windows_status

  // Tendência: alertas (sucesso, erro, rejeição, fallback) e histórico vazio.
  fixture.data.healthDiscos = defaultHealthDiscos()
  fixture.data.healthDiscosAdmin = defaultHealthDiscosAdmin()
  fixture.data.healthAlertas = { habilitado: false, estados: {} }
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  panel = panelOf(fixture, 'health')
  let checkbox = panel.querySelector('#kolnd-health-alertas')
  assert.equal(checkbox.checked, false)
  const alertGate = deferred()
  fixture.overrides.saude_tendencia_set_alertas = (args, calls, data) =>
    alertGate.promise.then(() => {
      data.healthAlertas = { ...data.healthAlertas, habilitado: Boolean(args?.payload) }
      return ok({ success: true })
    })
  checkbox.checked = true
  checkbox.dispatch('change')
  checkbox.dispatch('change')
  alertGate.resolve()
  await flushPromises()
  delete fixture.overrides.saude_tendencia_set_alertas
  assert.equal(lastToast(fixture), 'Alertas de saúde ativados.')
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Alertas de saúde: ativados/)
  assert.equal(panel.querySelector('#kolnd-health-alertas').checked, true)

  fixture.overrides.saude_tendencia_set_alertas = () =>
    Promise.resolve(ok({ success: false, error: 'Falha ao salvar.' }))
  checkbox = panel.querySelector('#kolnd-health-alertas')
  checkbox.checked = false
  checkbox.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Falha ao salvar.')
  fixture.overrides.saude_tendencia_set_alertas = () => Promise.resolve(ok({ success: false }))
  checkbox = panelOf(fixture, 'health').querySelector('#kolnd-health-alertas')
  checkbox.checked = false
  checkbox.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível salvar os alertas de saúde.')
  fixture.overrides.saude_tendencia_set_alertas = () => Promise.reject(new Error('alertas caiu'))
  checkbox = panelOf(fixture, 'health').querySelector('#kolnd-health-alertas')
  checkbox.checked = true
  checkbox.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'alertas caiu')
  fixture.overrides.saude_tendencia_set_alertas = (args, calls, data) => {
    data.healthAlertas = { ...data.healthAlertas, habilitado: Boolean(args?.payload) }
    return Promise.resolve(ok({ success: true }))
  }
  fixture.overrides.saude_tendencia_get_alertas = () => Promise.reject(new Error('get alertas caiu'))
  checkbox = panelOf(fixture, 'health').querySelector('#kolnd-health-alertas')
  checkbox.checked = true
  checkbox.dispatch('change')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Alertas de saúde ativados.')
  assert.match(panelOf(fixture, 'health').textContent, /Alertas de saúde: ativados/)
  delete fixture.overrides.saude_tendencia_set_alertas
  delete fixture.overrides.saude_tendencia_get_alertas

  // Condições ativas e histórico vazio.
  fixture.data.healthAlertas = {
    habilitado: true,
    estados: { 'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-18' }, 'gpu-temp-alta': { ativo: false } }
  }
  fixture.data.healthTrend = []
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  panel = panelOf(fixture, 'health')
  assert.match(panel.textContent, /Alertas de saúde: ativados • 1 condição\(ões\) ativa\(s\)/)
  assert.match(panel.textContent, /Nenhuma amostra de tendência registrada ainda\./)
  assert.match(panel.textContent, /Última amostra/)
  assert.match(panel.textContent, /Sem métricas|Sem amostras/)
  const alertChips = panel.querySelectorAll('.kolnd-health-alert-chip')
  assert.equal(alertChips.length, 1)
  assert.match(alertChips[0].textContent, /Temperatura da CPU alta/)
  assert.ok(panel.querySelector('.kolnd-health-card--trend .kolnd-health-controls [role="switch"]'))

  // Amostra sem métricas (fallback "Sem métricas").
  fixture.data.healthTrend = [
    { at: NOW, cpuTempC: null, gpuTempC: null, ramUsedPercent: null, discos: [] }
  ]
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  assert.match(panelOf(fixture, 'health').textContent, /Sem métricas/)

  // Limpar histórico: cancelar, sucesso, falha e rejeição.
  fixture.data.healthTrend = defaultHealthTrend()
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  panel = panelOf(fixture, 'health')
  buttonByText(panel, 'Limpar histórico de saúde').dispatch('click')
  let modal = fixture.doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  buttonByText(modal, 'Cancelar').dispatch('click')
  assert.equal(fixture.doc.body.querySelector('.kolnd-modal'), null)

  buttonByText(panelOf(fixture, 'health'), 'Limpar histórico de saúde').dispatch('click')
  modal = fixture.doc.body.querySelector('.kolnd-modal')
  const clearGate = deferred()
  fixture.overrides.saude_tendencia_clear_history = () => clearGate.promise
  buttonByText(modal, 'Limpar histórico').dispatch('click')
  buttonByText(modal, 'Limpar histórico').dispatch('click')
  clearGate.resolve(ok({ success: true }))
  await flushPromises()
  delete fixture.overrides.saude_tendencia_clear_history
  assert.equal(lastToast(fixture), 'Histórico de saúde apagado.')
  assert.equal(fixture.doc.body.querySelector('.kolnd-modal'), null)
  assert.match(panelOf(fixture, 'health').textContent, /Nenhuma amostra de tendência registrada ainda\./)

  fixture.data.healthTrend = defaultHealthTrend()
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  fixture.overrides.saude_tendencia_clear_history = () => Promise.resolve(ok({ success: false }))
  buttonByText(panelOf(fixture, 'health'), 'Limpar histórico de saúde').dispatch('click')
  modal = fixture.doc.body.querySelector('.kolnd-modal')
  buttonByText(modal, 'Limpar histórico').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'Não foi possível limpar o histórico de saúde.')
  modal = fixture.doc.body.querySelector('.kolnd-modal')
  assert.ok(modal)
  fixture.overrides.saude_tendencia_clear_history = () => Promise.reject(new Error('clear caiu'))
  buttonByText(modal, 'Limpar histórico').dispatch('click')
  await flushPromises()
  assert.equal(lastToast(fixture), 'clear caiu')
  modal.querySelector('.kolnd-modal__close').dispatch('click')
  assert.equal(fixture.doc.body.querySelector('.kolnd-modal'), null)
  delete fixture.overrides.saude_tendencia_clear_history

  // Aba Saúde recarrega com falha total (Promise.all) → erro + retry.
  fixture.overrides.saude_discos_get = () => Promise.reject(new Error('saude caiu'))
  await fixture.screen.loadTab('health', true)
  await flushPromises()
  assert.match(panelOf(fixture, 'health').textContent, /saude caiu/)
  delete fixture.overrides.saude_discos_get
})

test('Rede: aba somente com teste de rede, helpers de média/ping e rodadas parciais', async () => {
  assert.ok(SPEED_TEST_ROUNDS >= 3)
  assert.equal(computePingJitterMs([10, 20, 15]), 8)
  assert.equal(computePingJitterMs([18]), null)
  assert.equal(computePingJitterMs(null), null)
  assert.equal(computePingJitterMs([18, 'x', -1]), null)

  const aggregate = aggregateSpeedTestRounds([
    {
      ok: true,
      at: NOW,
      downloadMbps: 100,
      uploadMbps: 20,
      downloadBytes: 1000,
      uploadBytes: 200,
      downloadMs: 1000,
      uploadMs: 500,
      latencyMs: 10,
      jitterMs: null
    },
    {
      ok: true,
      at: NOW,
      downloadMbps: 200,
      uploadMbps: 40,
      downloadBytes: 2000,
      uploadBytes: 400,
      downloadMs: 1000,
      uploadMs: 500,
      latencyMs: 20,
      jitterMs: null
    },
    {
      ok: true,
      at: NOW,
      downloadMbps: 120,
      uploadMbps: 60,
      downloadBytes: 3000,
      uploadBytes: 600,
      downloadMs: 1000,
      uploadMs: 500,
      latencyMs: 30,
      jitterMs: null
    }
  ])
  assert.equal(aggregate.ok, true)
  assert.equal(aggregate.downloadMbps, 140)
  assert.equal(aggregate.uploadMbps, 40)
  assert.equal(aggregate.downloadBytes, 6000)
  assert.equal(aggregate.uploadBytes, 1200)
  assert.equal(aggregate.downloadMs, 3000)
  assert.equal(aggregate.uploadMs, 1500)
  assert.equal(aggregate.latencyMs, 20)
  assert.equal(aggregate.jitterMs, 10)
  assert.equal('error' in aggregate, false)

  const partial = aggregateSpeedTestRounds(
    [
      {
        ok: true,
        at: NOW,
        downloadMbps: 90,
        uploadMbps: 30,
        downloadBytes: 1000,
        uploadBytes: 200,
        downloadMs: 1000,
        uploadMs: 500,
        latencyMs: 12,
        jitterMs: null
      }
    ],
    'Upload falhou.'
  )
  assert.equal(partial.ok, false)
  assert.equal(partial.downloadMbps, 90)
  assert.equal(partial.latencyMs, 12)
  assert.equal(partial.error, 'Upload falhou.')
  assert.equal(aggregateSpeedTestRounds([]), null)
  assert.equal(aggregateSpeedTestRounds([{ ok: false, error: 'sem medição' }]), null)
  assert.equal(aggregateSpeedTestRounds(null), null)

  const fixture = createMeuPcFixture()
  await startScreen(fixture)
  clickTab(fixture, 'network')
  await flushPromises()
  const panel = panelOf(fixture, 'network')
  assert.equal(tabButton(fixture, 'network').textContent, 'Rede')
  assert.match(panel.textContent, /Teste de rede/)
  assert.match(panel.textContent, /download e upload em Mbps e ping em ms/)
  assert.match(panel.textContent, /Nenhum teste de rede realizado ainda\./)
  assert.ok(buttonByText(panel, 'Testar rede'))
  assert.ok(panel.querySelector('.kolnd-network__card'))
  assert.equal(panel.querySelectorAll('.kolnd-meu-pc__item').length, 0)
  assert.equal(panel.querySelector('input'), null)
  assert.equal(panel.querySelector('select'), null)
  assert.equal(
    fixture.calls.some(
      (call) => call.command.startsWith('rede_') || call.command.startsWith('system_network')
    ),
    false
  )

  // Segunda rodada falha com erro: para e mantém a média parcial das rodadas válidas.
  let round = 0
  fixture.overrides.system_speedtest_start = () => {
    round += 1
    if (round === 1) return Promise.resolve(ok(defaultSpeedTestResult()))
    if (round === 2) {
      return Promise.resolve(
        ok(
          defaultSpeedTestResult({
            downloadMbps: 180.4,
            uploadMbps: 85.6,
            latencyMs: 26,
            downloadBytes: 30_000_000,
            uploadBytes: 10_000_000
          })
        )
      )
    }
    return Promise.resolve(
      ok({
        ok: false,
        at: null,
        downloadMbps: null,
        uploadMbps: null,
        downloadBytes: 0,
        uploadBytes: 0,
        downloadMs: null,
        uploadMs: null,
        latencyMs: null,
        jitterMs: null,
        error: 'A terceira rodada falhou.'
      })
    )
  }
  buttonByText(panel, 'Testar rede').dispatch('click')
  buttonByText(panelOf(fixture, 'network'), 'Iniciar teste').dispatch('click')
  await flushPromises()
  const updated = panelOf(fixture, 'network')
  assert.equal(round, 3)
  assert.match(updated.querySelector('[role="alert"]').textContent, /A terceira rodada falhou\./)
  assert.match(updated.textContent, /150,4 Mbps/)
  assert.match(updated.textContent, /65,6 Mbps/)
  assert.match(updated.textContent, /22 ms/)
  assert.match(updated.textContent, /Média de 2 rodadas/) // hmm: 2 rodadas usáveis? ver abaixo
  assert.ok(buttonByText(updated, 'Tentar novamente'))
})

test('Monitor completo: bateria, temperatura, energia, modelos, uptime, sparklines e tempo de CPU', async () => {
  const first = {
    ...defaultHwmon(),
    cpuCores: 8,
    cpuTempC: 61.5,
    cpuTempSource: 'measured',
    cpuPowerEstimatedW: 40.9,
    gpuPowerW: 26.5,
    platformPowerEstimatedW: 30,
    totalPowerEstimatedW: 97.4,
    batteryPresent: true,
    batteryPercent: 73,
    batteryCharging: true,
    batteryAcOnline: true,
    uptimeSeconds: 90_061,
    sensorsInstalled: true,
    netRxBytesTotal: 1000,
    netTxBytesTotal: 500,
    processes: [
      { pid: 11, name: 'a.exe', workingSetBytes: 2 * 1024 * 1024, cpuTimeMs: 12_000 },
      { pid: 12, name: 'b.exe', workingSetBytes: 1 * 1024 * 1024, cpuTimeMs: 3_723_000 }
    ]
  }
  const fixture = createMeuPcFixture({ data: { hwmon: first } })
  await startScreen(fixture)
  clickTab(fixture, 'monitor')
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')

  // Cards de modelo, uptime, temperatura e bateria.
  assert.match(panel.textContent, /Modelo da CPU/)
  assert.match(panel.textContent, /CPU Exemplo/)
  assert.match(panel.textContent, /8 núcleos/)
  assert.match(panel.textContent, /Modelo da GPU/)
  assert.match(panel.textContent, /GPU Exemplo/)
  assert.match(panel.textContent, /VRAM total 8,0 GB/)
  assert.match(panel.textContent, /Tempo de atividade/)
  assert.match(panel.textContent, /1 d 1 h 1 min/)
  assert.match(panel.textContent, /ligado há 1 d 1 h 1 min/)
  assert.match(panel.textContent, /Temperatura da CPU/)
  assert.match(panel.textContent, /61,5 °C/)
  assert.match(panel.textContent, /Medida \(driver\)/)
  assert.match(panel.textContent, /Temperatura da GPU/)
  assert.match(panel.textContent, /45,0 °C/)
  assert.match(panel.textContent, /NVML \(medida\)/)
  const batteryCard = panel.querySelector('[data-monitor-info="battery"]')
  assert.ok(batteryCard)
  assert.match(batteryCard.textContent, /Bateria/)
  assert.match(batteryCard.textContent, /73%/)
  assert.match(batteryCard.textContent, /Carregando/)
  assert.equal(batteryCard.getAttribute('data-battery-tone'), 'success')

  // Energia: total estimado, linhas com selos e barra medida da GPU.
  assert.match(panel.textContent, /Uso de energia/)
  assert.match(panel.textContent, /97,4 W/)
  assert.match(panel.textContent, /W no total \(estimado\)/)
  assert.match(panel.textContent, /CPU \(pacote\)/)
  assert.match(panel.textContent, /40,9 W/)
  assert.match(panel.textContent, /26,5 W/)
  assert.match(panel.textContent, /30,0 W/)
  assert.match(panel.textContent, /Medido/)
  assert.match(panel.textContent, /Estimado/)
  assert.ok(panel.querySelector('[data-power-row="gpu"]'))
  const bars = panel.querySelectorAll('[role="progressbar"]')
  const barByLabel = (label) =>
    bars.find((bar) => (bar.getAttribute('aria-label') ?? '').includes(label))
  assert.ok(barByLabel('Temperatura da CPU'))
  assert.equal(barByLabel('Temperatura da CPU').getAttribute('aria-valuetext'), '61,5 °C')
  assert.ok(barByLabel('Temperatura da GPU'))
  assert.ok(barByLabel('Nível da bateria'))
  assert.ok(barByLabel('GPU (placa): potência'))
  assert.ok(barByLabel('CPU (pacote): potência'))
  assert.ok(panel.querySelector('.kolnd-monitor-bar__fill--success'))

  // Processos com PID, memória, CPU e tempo de CPU (cabeçalho incluso).
  assert.ok(panel.querySelector('.kolnd-monitor-process--head'))
  assert.match(panel.textContent, /Tempo de CPU/)
  assert.match(panel.textContent, /PID 11/)
  assert.match(panel.textContent, /0:12/)
  assert.match(panel.textContent, /1:02:03/)

  // Segunda amostra: usar 75%/95% força tons warning/danger e alimenta disco/rede.
  const second = {
    ...first,
    capturedAt: '2026-12-16T12:34:57.000Z',
    cpuUsagePercent: 75,
    ramUsedPercent: 95,
    systemDiskFreePercent: 5,
    cpuTempC: 82,
    gpuTempC: 95,
    batteryPercent: 10,
    batteryCharging: false,
    batteryAcOnline: false,
    netRxBytesTotal: 3048,
    netTxBytesTotal: 1524
  }
  fixture.overrides.system_hwmon_sample = () => Promise.resolve(ok(second))
  buttonByText(panel, 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /Uso da CPU/)
  assert.match(panel.textContent, /82,0 °C/)
  assert.match(panel.textContent, /95,0 °C/)
  assert.match(panel.textContent, /Descarregando/)
  assert.match(panel.textContent, /10%/)
  assert.equal(
    panel.querySelector('[data-monitor-info="battery"]').getAttribute('data-battery-tone'),
    'danger'
  )
  assert.ok(panel.querySelector('.kolnd-monitor-bar__fill--warning'))
  assert.ok(panel.querySelector('.kolnd-monitor-bar__fill--danger'))
  assert.ok(panel.querySelector('.kolnd-monitor-spark--disk'))
  const netSpark = panel.querySelector('.kolnd-monitor-spark--net')
  assert.ok(netSpark)
  assert.match(netSpark.textContent, /Rede \(pico/)
  assert.equal(panel.querySelectorAll('.kolnd-monitor-spark__svg').length >= 4, true)

  fixture.screen.destroy()
  await flushPromises()
})

test('Monitor: sem bateria, temperatura/GPU indisponíveis, aviso PawnIO e retry', async () => {
  const semSensores = {
    ...defaultHwmon(),
    gpuUsagePercent: null,
    gpuTempC: null,
    gpuVramUsedMb: null,
    sensorsInstalled: false
  }
  const fixture = createMeuPcFixture({ data: { hwmon: semSensores } })
  await startScreen(fixture)
  clickTab(fixture, 'monitor')
  await flushPromises()
  let panel = panelOf(fixture, 'monitor')
  assert.equal(panel.querySelector('[data-monitor-info="battery"]'), null)
  assert.match(panel.textContent, /Requer sensores avançados \(PawnIO\)/)
  assert.match(panel.textContent, /Indisponível \(requer NVML\)/)
  assert.match(panel.textContent, /Tempo de atividade/)
  assert.match(panel.textContent, /Indisponível/)
  const notice = panel.querySelector('.kolnd-monitor-notice')
  assert.ok(notice)
  assert.equal(notice.getAttribute('role'), 'status')
  assert.match(notice.textContent, /dependem dos sensores avançados \(PawnIO\)/)
  // Sem temperatura não há barra de temperatura; sem GPU não há barra de GPU.
  const labels = panel
    .querySelectorAll('[role="progressbar"]')
    .map((bar) => bar.getAttribute('aria-label') ?? '')
  assert.equal(
    labels.some((label) => label.includes('Temperatura')),
    false
  )
  assert.equal(
    labels.some((label) => label.includes('GPU')),
    false
  )

  // PawnIO instalado mas sem leitura: aviso específico de driver.
  fixture.overrides.system_hwmon_sample = () =>
    Promise.resolve(ok({ ...semSensores, sensorsInstalled: true }))
  buttonByText(panel, 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.match(panel.textContent, /Driver não devolveu leitura/)
  assert.match(
    panelOf(fixture, 'monitor').querySelector('.kolnd-monitor-notice').textContent,
    /leitura elevada ativa/
  )

  // Erro na amostra mantém a leitura anterior com role=alert e retry funcional.
  fixture.overrides.system_hwmon_sample = () => Promise.reject(new Error('falha monitor'))
  buttonByText(panel, 'Amostrar agora').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.match(panel.querySelector('[role="alert"]').textContent, /falha monitor/)
  fixture.overrides.system_hwmon_sample = () =>
    Promise.resolve(ok({ ...semSensores, cpuTempC: 48.2, cpuTempSource: 'acpi' }))
  buttonByText(panel, 'Tentar novamente').dispatch('click')
  await flushPromises()
  panel = panelOf(fixture, 'monitor')
  assert.equal(panel.querySelector('[role="alert"]'), null)
  assert.match(panel.textContent, /48,2 °C/)
  assert.match(panel.textContent, /ACPI \(aproximada\)/)
  fixture.screen.destroy()
  await flushPromises()
})
