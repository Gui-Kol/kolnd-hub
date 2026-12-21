import test from 'node:test'
import assert from 'node:assert/strict'

import {
  HEALTH_ALERTA_TIPOS,
  HEALTH_DISCO_NIVEIS,
  HEALTH_DISCO_NIVEL_LABELS,
  HEALTH_DISCO_TIPOS,
  HEALTH_DISCO_TIPO_LABELS,
  HEALTH_WINDOWS_RESULT_IDS,
  HEALTH_WINDOWS_RESULT_LABELS,
  HEALTH_WINDOWS_STAGE_IDS,
  HEALTH_WINDOWS_STAGE_LABELS,
  REDE_DNS_MAX_SERVERS,
  formatRedeDnsMs,
  isValidRedeDnsIpv4,
  normalizeRedeDnsActionResult,
  normalizeRedeDnsBackup,
  normalizeRedeDnsStatus,
  normalizeRedeDnsTestResult,
  parseRedeDnsServersInput,
  acceleratorFromKeyEvent,
  benchmarkGaugePercent,
  formatHealthElapsed,
  normalizeHealthAlertasPrefs,
  normalizeHealthDiscosSnapshot,
  normalizeHealthHistory,
  normalizeHealthWindowsLastResult,
  normalizeHealthWindowsProgress,
  buildSparklinePath,
  computeBenchmarkDelta,
  computeNetworkRates,
  computeProcessCpuMap,
  createTauriInvoke,
  describeRamAutoLastRun,
  describeSensors,
  formatBenchmarkDate,
  formatBenchmarkDelta,
  formatDataRate,
  isValidBenchmarkEntry,
  normalizeHwmonSnapshot,
  pushMonitorHistory,
  selectBenchmarkMetric,
  sortMonitorProcesses,
  describeRamAutoNextRun,
  describeRamAutoState,
  describeRamOptimize,
  describeWingetList,
  displayLabel,
  filterPrograms,
  formatAcceleratorLabel,
  formatBytes,
  formatFpsReading,
  formatNumber,
  formatPercent,
  formatSpeedTestLatency,
  formatSpeedTestMbps,
  importanceLabel,
  listenTauriEvent,
  normalizeAccelerator,
  normalizeHudFpsReading,
  normalizeRamAutoStatus,
  normalizeSearchText,
  normalizeSpeedTestProgress,
  normalizeSpeedTestResult,
  pickRefreshRate,
  refreshLabel,
  resolutionLabel,
  scaleLabel,
  speedTestMeasurementDetail,
  summarizeProgramUninstall,
  summarizeTempClean,
  summarizeTempPreview,
  unwrapIpcResponse,
  validateHudForm,
  validateRamAutoForm,
  describeMonitorGpu,
  describeMonitorBattery,
  describeMonitorEnergy,
  describeMonitorTemperatures,
  buildSparklinePathScaled,
  formatCpuTime,
  formatTempC,
  formatUptime,
  formatWatts,
  temperatureBarPercent,
  temperatureTone,
  usageTone,
  formatShutdownClock,
  formatShutdownCountdown,
  formatShutdownRemaining,
  formatVramGb,
  normalizeHudItems,
  normalizeHudCategories,
  effectiveHudItem,
  normalizePowerActionResult,
  normalizePowerScheduleStatus,
  remainingShutdownSeconds,
  validateShutdownMinutes,
  HUD_CATEGORIES,
  HUD_CATEGORY_IDS,
  HUD_DEFAULT_CATEGORIES,
  HUD_ITEM_TOGGLES,
  HUD_DEFAULT_ITEMS
} from './meuPcScreen.mjs'

test('benchmark: entradas, delta, data e gauge', () => {
  assert.equal(isValidBenchmarkEntry({ kind: 'cpu', score: 10 }), true)
  assert.equal(isValidBenchmarkEntry({ kind: 'gpu', score: 0 }), true)
  assert.equal(isValidBenchmarkEntry({ kind: 'x', score: 1 }), false)
  assert.equal(isValidBenchmarkEntry({ kind: 'cpu', score: -1 }), false)
  assert.equal(isValidBenchmarkEntry({ kind: 'cpu', score: Number.NaN }), false)
  assert.equal(isValidBenchmarkEntry(null), false)
  assert.equal(computeBenchmarkDelta(120, 100), 20)
  assert.equal(computeBenchmarkDelta(80, 100), -20)
  assert.equal(computeBenchmarkDelta(10, 0), null)
  assert.equal(computeBenchmarkDelta('10', 5), null)
  assert.equal(formatBenchmarkDelta(20), '↑ 20,0%')
  assert.equal(formatBenchmarkDelta(-12.34), '↓ 12,3%')
  assert.equal(formatBenchmarkDelta(null), '—')
  assert.equal(formatBenchmarkDate(null), '—')
  assert.equal(formatBenchmarkDate('lixo'), '—')
  assert.match(formatBenchmarkDate('2026-12-16T12:34:56.000Z'), /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/)
  assert.equal(benchmarkGaugePercent(50, 100), 50)
  assert.equal(benchmarkGaugePercent(200, 100), 100)
  assert.equal(benchmarkGaugePercent(50, 0), 0)
  assert.equal(benchmarkGaugePercent(null, 10), 0)
})

test('benchmark: seleção por perfil e melhor resultado', () => {
  const entries = [
    { kind: 'cpu', score: 200, threads: 8, capturedAt: '2026-12-16T12:00:00.000Z' },
    { kind: 'gpu', score: 90, capturedAt: '2026-12-16T12:01:00.000Z' },
    { kind: 'cpu', score: 150, threads: 8, capturedAt: '2026-12-15T12:00:00.000Z' },
    { kind: 'x', score: null }
  ]
  const games = selectBenchmarkMetric(entries, 'games')
  assert.equal(games.kind, 'gpu')
  assert.equal(games.entry.score, 90)
  assert.equal(games.best, 90)
  assert.equal(games.delta, null)
  const ia = selectBenchmarkMetric(entries, 'ia')
  assert.equal(ia.kind, 'cpu')
  assert.equal(ia.entry.score, 200)
  assert.equal(ia.best, 200)
  assert.ok(Math.abs(ia.delta - 33.3333) < 0.01)
  const geral = selectBenchmarkMetric(entries, 'geral')
  assert.equal(geral.kind, 'cpu')
  const noGpu = selectBenchmarkMetric([entries[0]], 'games')
  assert.equal(noGpu.kind, 'cpu')
  assert.equal(noGpu.entry.score, 200)
  const empty = selectBenchmarkMetric(null, 'games')
  assert.equal(empty.entry, null)
  assert.equal(empty.best, 0)
})

test('monitor: normalização, histórico, rede, gráfico e processos', () => {
  assert.equal(normalizeHwmonSnapshot(null), null)
  assert.equal(normalizeHwmonSnapshot({ capturedAt: '' }), null)
  const snapshot = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:10.000Z',
    cpuUsagePercent: 25.5,
    cpuModel: ' CPU X ',
    gpuModel: ' GPU X ',
    ramUsedPercent: 50,
    ramUsedBytes: 1024,
    ramTotalBytes: 2048,
    systemDiskFreePercent: 70,
    systemDiskFreeBytes: 700,
    systemDiskTotalBytes: 1000,
    netRxBytesTotal: 2000,
    netTxBytesTotal: 1000,
    sensorsInstalled: true,
    processes: [
      { pid: 1, name: 'a.exe', workingSetBytes: 500, cpuTimeMs: 100 },
      { pid: 0, name: 'invalido', workingSetBytes: 1 },
      { pid: 2, name: '', workingSetBytes: 1 },
      'lixo'
    ]
  })
  assert.equal(snapshot.cpuUsagePercent, 25.5)
  assert.equal(snapshot.cpuModel, 'CPU X')
  assert.equal(snapshot.processes.length, 1)
  assert.equal(snapshot.sensorsInstalled, true)
  const history = pushMonitorHistory(undefined, snapshot, 2)
  pushMonitorHistory(history, { cpuUsagePercent: 40, ramUsedPercent: 60 }, 2)
  pushMonitorHistory(history, { cpuUsagePercent: 50, ramUsedPercent: 70 }, 2)
  pushMonitorHistory(history, { cpuUsagePercent: 150, ramUsedPercent: -5 }, 2)
  assert.deepEqual(history.cpu, [50, 100])
  assert.deepEqual(history.ram, [70, 0])
  assert.ok(pushMonitorHistory(null, null, 0).cpu.length === 0)

  const previous = {
    capturedAt: '2026-12-16T12:00:00.000Z',
    netRxBytesTotal: 1000,
    netTxBytesTotal: 500
  }
  const current = {
    capturedAt: '2026-12-16T12:00:02.000Z',
    netRxBytesTotal: 3000,
    netTxBytesTotal: 1500
  }
  const rates = computeNetworkRates(previous, current)
  assert.equal(rates.rxBytesPerSec, 1000)
  assert.equal(rates.txBytesPerSec, 500)
  assert.equal(computeNetworkRates(null, current), null)
  assert.equal(computeNetworkRates(previous, { ...current, capturedAt: 'lixo' }), null)
  assert.equal(computeNetworkRates(previous, { ...current, netRxBytesTotal: 1 }), null)
  assert.equal(formatDataRate(512), '512 B/s')
  assert.equal(formatDataRate(2048), '2,00 KB/s')
  assert.equal(formatDataRate(null), '—')
  assert.equal(formatDataRate(-5), '—')

  assert.equal(buildSparklinePath([], 200, 48), '')
  assert.equal(buildSparklinePath([50], 200, 48), 'M 0 24.00 L 200 24.00')
  const path = buildSparklinePath([0, 50, 100], 200, 48)
  assert.match(path, /^M 0\.00 48\.00 L 100\.00 24\.00 L 200\.00 0\.00$/)
  assert.equal(buildSparklinePath([150, -10], 0, 0), 'M 0.00 0.00 L 200.00 48.00')

  const previousCpu = new Map([
    [1, 100],
    [3, 50]
  ])
  const processes = [
    { pid: 1, name: 'a.exe', workingSetBytes: 500, cpuTimeMs: 150 },
    { pid: 2, name: 'b.exe', workingSetBytes: 900, cpuTimeMs: 300 },
    { pid: 3, name: 'c.exe', workingSetBytes: 200, cpuTimeMs: 40 }
  ]
  const cpuMap = computeProcessCpuMap(previousCpu, processes, 1000)
  assert.equal(cpuMap.get(1), 5)
  assert.equal(cpuMap.get(2), 0)
  assert.equal(cpuMap.get(3), 0)
  assert.equal(computeProcessCpuMap(previousCpu, processes, 0).size, 0)
  assert.equal(sortMonitorProcesses(processes, cpuMap, 'memory')[0].pid, 2)
  assert.equal(sortMonitorProcesses(processes, cpuMap, 'cpu')[0].pid, 1)
  assert.deepEqual(sortMonitorProcesses(null, null, 'memory'), [])
  assert.match(describeSensors(true), /PawnIO instalado/)
  assert.match(describeSensors(false), /PawnIO não instalado/)
})

test('normalizeSearchText remove acentos e caixa', () => {
  assert.equal(normalizeSearchText('  Ação Rápida  '), 'acao rapida')
  assert.equal(normalizeSearchText(null), '')
})

test('formatBytes formata unidades em pt-BR', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1024), '1,00 KB')
  assert.equal(formatBytes(1536), '1,50 KB')
  assert.equal(formatBytes(10 * 1024 * 1024), '10,0 MB')
  assert.equal(formatBytes(250 * 1024 * 1024), '250 MB')
  assert.equal(formatBytes(2 * 1024 ** 3), '2,00 GB')
  assert.equal(formatBytes(-5), '0 B')
  assert.equal(formatBytes('lixo'), '0 B')
})

test('formatPercent e formatNumber tratam invalidos', () => {
  assert.equal(formatPercent(55.56, 1), '55,6%')
  assert.equal(formatPercent(120), '100%')
  assert.equal(formatPercent(null), '—')
  assert.equal(formatPercent(Number.NaN), '—')
  assert.equal(formatNumber(1234567), '1.234.567')
  assert.equal(formatNumber(-1), '—')
  assert.equal(formatNumber('x'), '—')
})

test('importanceLabel cobre niveis e fallback', () => {
  assert.equal(importanceLabel('critico'), 'Crítico')
  assert.equal(importanceLabel('recomendado'), 'Recomendado')
  assert.equal(importanceLabel('opcional'), 'Opcional')
  assert.equal(importanceLabel('inutil'), 'Inútil')
  assert.equal(importanceLabel('desconhecido'), 'Recomendado')
})

test('unwrapIpcResponse devolve data ou lanca erro sem ecoar valor', () => {
  assert.deepEqual(unwrapIpcResponse({ success: true, data: [1, 2] }), [1, 2])
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: { message: 'Falha amigável' } }),
    /Falha amigável/
  )
  assert.throws(() => unwrapIpcResponse({ success: false, error: {} }), /Não foi possível concluir/)
})

test('createTauriInvoke resolve as duas pontas do Tauri 2', async () => {
  const calls = []
  const globalInvoke = createTauriInvoke({
    __TAURI__: { core: { invoke: async (command, args) => (calls.push([command, args]), 'ok') } }
  })
  assert.equal(await globalInvoke('system_video_get', { force: true }), 'ok')
  assert.deepEqual(calls[0], ['system_video_get', { force: true }])
  const internalInvoke = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: async () => 42 }
  })
  assert.equal(await internalInvoke('x'), 42)
  assert.equal(createTauriInvoke({}), null)
})

test('listenTauriEvent devolve null sem API e cancela inscricao pendente', async () => {
  assert.equal(
    listenTauriEvent({}, 'system:hwmon', () => {}),
    null
  )
  let unlistenCalls = 0
  const cancel = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: () =>
            Promise.resolve(() => {
              unlistenCalls += 1
            })
        }
      }
    },
    'system:hwmon',
    () => {}
  )
  assert.equal(typeof cancel, 'function')
  cancel()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(unlistenCalls, 1)
})

test('summaries de limpeza de temporarios sao claros', () => {
  assert.match(summarizeTempPreview({ error: 'Sem acesso' }), /Sem acesso/)
  assert.match(summarizeTempPreview({ totalFiles: 0, totalBytes: 0 }), /Nenhum arquivo/)
  assert.match(
    summarizeTempPreview({ totalFiles: 3, totalBytes: 2048, truncated: true }),
    /3 arquivos antigos \(2,00 KB\).*parcial/
  )
  assert.match(
    summarizeTempClean({ ok: true, filesRemoved: 4, bytesFreed: 4096, skippedLocked: 2 }),
    /4 arquivos removidos \(4,00 KB liberados\)\. 2 itens em uso/
  )
  assert.match(summarizeTempClean({ ok: false, error: 'Falhou' }), /Falhou/)
  assert.match(
    summarizeTempClean({ ok: true, filesRemoved: 0, bytesFreed: 0, skippedLocked: 0 }),
    /Nenhum arquivo temporário/
  )
})

test('summaries do winget e da RAM', () => {
  assert.match(describeWingetList({ wingetMissing: true }), /winget não está instalado/)
  assert.match(describeWingetList({ ok: false, error: 'Timeout' }), /Timeout/)
  assert.match(
    describeWingetList({ ok: true, items: [], fromCache: true }),
    /Nenhuma atualização disponível \(do cache/
  )
  assert.match(
    describeWingetList({
      ok: true,
      items: [{ id: 'a' }, { id: 'b' }],
      fromCache: false
    }),
    /2 atualizações disponíveis\./
  )
  assert.match(
    describeRamOptimize({ ok: true, mode: 'trim', trimmedProcesses: 3, freedBytes: 2048 }),
    /3 processos.*2,00 KB/
  )
  assert.match(
    describeRamOptimize({ ok: true, mode: 'purge', freedBytes: 1024 }),
    /standby limpa: 1,00 KB/
  )
  assert.match(
    describeRamOptimize({ ok: false, cancelled: true, error: 'UAC cancelado' }),
    /UAC cancelado/
  )
  assert.match(describeRamOptimize({ ok: false, error: 'Falhou' }), /Falhou/)
})

test('filterPrograms busca por nome fabricante e versao sem acento', () => {
  const programs = [
    { name: 'Ação Jogo', publisher: 'Studio X', version: '1.2' },
    { name: 'Navegador', publisher: 'Fundação Web', version: '120.0' },
    { name: 'Editor', publisher: 'Dev Co', version: '3.0' }
  ]
  assert.equal(filterPrograms(programs, '').length, 3)
  assert.equal(filterPrograms(programs, 'acao')[0].name, 'Ação Jogo')
  assert.equal(filterPrograms(programs, 'fundacao web')[0].name, 'Navegador')
  assert.equal(filterPrograms(programs, '3.0')[0].name, 'Editor')
  assert.equal(filterPrograms(programs, 'inexistente').length, 0)
  assert.equal(filterPrograms(null, 'x').length, 0)
})

test('leitura de FPS so mostra numero em live', () => {
  const live = normalizeHudFpsReading({
    state: 'live',
    fps: 144.4,
    frametimeMs: 6.94,
    processName: ' Jogo '
  })
  assert.deepEqual(live, { state: 'live', fps: 144.4, frametimeMs: 6.94, processName: 'Jogo' })
  assert.equal(
    normalizeHudFpsReading({ state: 'live', fps: 0, frametimeMs: 6, processName: 'Jogo' }),
    null
  )
  assert.equal(
    normalizeHudFpsReading({ state: 'live', fps: 2000, frametimeMs: 6, processName: 'Jogo' }),
    null
  )
  assert.equal(
    normalizeHudFpsReading({ state: 'live', fps: 60, frametimeMs: 6, processName: '' }),
    null
  )
  const stale = normalizeHudFpsReading({
    state: 'unavailable',
    fps: 144,
    frametimeMs: 6,
    processName: 'Jogo',
    reason: 'stale'
  })
  assert.deepEqual(stale, {
    state: 'unavailable',
    fps: null,
    frametimeMs: null,
    processName: null,
    reason: 'stale'
  })
  assert.equal(normalizeHudFpsReading({ state: 'desconhecido' }), null)
  assert.equal(normalizeHudFpsReading('lixo'), null)
  assert.equal(
    normalizeHudFpsReading({ state: 'warming', reason: 'motivo-invalido' }).reason,
    undefined
  )
})

test('formatFpsReading exibe traço e motivo fora de live', () => {
  const live = formatFpsReading({
    state: 'live',
    fps: 59.6,
    frametimeMs: 16.77,
    processName: 'Jogo'
  })
  assert.equal(live.live, true)
  assert.equal(live.value, '60 FPS')
  assert.equal(live.detail, '16,8 ms • Jogo')
  const stale = formatFpsReading({ state: 'unavailable', fps: 999, reason: 'stale' })
  assert.equal(stale.live, false)
  assert.equal(stale.value, '—')
  assert.match(stale.detail, /desatualizada/)
  const invalid = formatFpsReading(null)
  assert.equal(invalid.value, '—')
})

test('accelerator normaliza, formata e le eventos de teclado', () => {
  assert.equal(normalizeAccelerator('ctrl+alt+k'), 'Control+Alt+K')
  assert.equal(normalizeAccelerator('Shift+Insert'), 'Shift+Insert')
  assert.equal(normalizeAccelerator('Super+Shift+5'), 'Shift+Super+5')
  assert.equal(normalizeAccelerator('Control+F12'), 'Control+F12')
  assert.equal(normalizeAccelerator('K'), null)
  assert.equal(normalizeAccelerator('Control+Alt'), null)
  assert.equal(normalizeAccelerator('Control+K+J'), null)
  assert.equal(normalizeAccelerator('Control+Control+K'), null)
  assert.equal(normalizeAccelerator(''), null)
  assert.equal(normalizeAccelerator(123), null)
  assert.equal(formatAcceleratorLabel('Control+Alt+M'), 'Ctrl + Alt + M')
  assert.equal(formatAcceleratorLabel('Super+Shift+K'), 'Shift + Win + K')
  assert.equal(
    acceleratorFromKeyEvent({
      key: 'k',
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      metaKey: false
    }),
    'Control+Alt+K'
  )
  assert.equal(
    acceleratorFromKeyEvent({
      key: 'ArrowUp',
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      metaKey: false
    }),
    'Shift+Up'
  )
  assert.equal(
    acceleratorFromKeyEvent({
      key: ' ',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false
    }),
    'Control+Space'
  )
  assert.equal(
    acceleratorFromKeyEvent({
      key: 'k',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false
    }),
    null
  )
})

test('rotulos de video e selecao de taxa seguem o padrao do Windows', () => {
  assert.equal(
    resolutionLabel({ width: 1920, height: 1080, recommended: true }),
    '1920 × 1080 (Recomendado)'
  )
  assert.equal(resolutionLabel({ width: 1280, height: 720, recommended: false }), '1280 × 720')
  assert.equal(resolutionLabel({}), '? × ?')
  assert.equal(refreshLabel(144, 144), '144 Hz (Recomendado)')
  assert.equal(refreshLabel(60, 144), '60 Hz')
  assert.equal(scaleLabel(100, 100), '100% (Recomendado)')
  assert.equal(scaleLabel(125, 100), '125%')
  assert.equal(displayLabel({ name: 'DELL' }, 0), '1. DELL')
  assert.equal(displayLabel(null, 1), '2. Monitor')
  const resolution = { width: 1920, height: 1080, refreshRates: [165, 144, 60] }
  assert.equal(pickRefreshRate(resolution, 144), 144)
  assert.equal(pickRefreshRate(resolution, 75), 165)
  assert.equal(pickRefreshRate({ refreshRates: [] }, 60), 0)
  assert.equal(pickRefreshRate(null, 60), 0)
})

test('summarizeProgramUninstall cobre sucesso, reinicio, admin e erro', () => {
  assert.deepEqual(
    summarizeProgramUninstall(
      { ok: true, name: 'Firefox', needsAdmin: false, needsReboot: false },
      'Fallback'
    ),
    { tone: 'success', message: 'Firefox desinstalado.' }
  )
  assert.deepEqual(summarizeProgramUninstall({ ok: true, name: '', needsReboot: true }, 'App'), {
    tone: 'success',
    message: 'App desinstalado. Reinicie o PC para concluir.'
  })
  assert.deepEqual(
    summarizeProgramUninstall(
      { ok: false, name: 'App', needsAdmin: true, error: 'Precisa de admin.' },
      'App'
    ),
    { tone: 'warning', message: 'Precisa de admin.' }
  )
  assert.deepEqual(summarizeProgramUninstall({ ok: false, name: 'App', needsAdmin: true }, 'App'), {
    tone: 'warning',
    message: 'App precisa de permissão de administrador.'
  })
  assert.deepEqual(
    summarizeProgramUninstall(
      { ok: false, name: 'App', needsAdmin: false, error: 'Falhou.' },
      'App'
    ),
    { tone: 'error', message: 'Falhou.' }
  )
  assert.deepEqual(summarizeProgramUninstall({ ok: false, name: 'App' }, 'App'), {
    tone: 'error',
    message: 'Não foi possível desinstalar App.'
  })
  assert.deepEqual(summarizeProgramUninstall(null, 'App'), {
    tone: 'error',
    message: 'Não foi possível desinstalar App.'
  })
})

test('teste de velocidade: formatacao e detalhes', () => {
  assert.equal(formatSpeedTestMbps(120.44), '120,4 Mbps')
  assert.equal(formatSpeedTestMbps(0), '0,0 Mbps')
  assert.equal(formatSpeedTestMbps(null), '—')
  assert.equal(formatSpeedTestMbps(-1), '—')
  assert.equal(formatSpeedTestMbps('x'), '—')
  assert.equal(formatSpeedTestLatency(18.4), '18 ms')
  assert.equal(formatSpeedTestLatency(null), '—')
  assert.equal(formatSpeedTestLatency(-2), '—')
  assert.equal(speedTestMeasurementDetail(15_000_000, 1000), '14,3 MB em 1,0 s')
  assert.equal(speedTestMeasurementDetail(0, 1000), 'Sem medição.')
  assert.equal(speedTestMeasurementDetail(1000, 0), 'Sem medição.')
  assert.equal(speedTestMeasurementDetail(1000, null), 'Sem medição.')
})

test('normalizeSpeedTestProgress valida e limita campos', () => {
  const progress = normalizeSpeedTestProgress({
    phase: 'download',
    bytes: 1000.4,
    totalMs: 5000,
    percent: 140,
    mbps: 80.55,
    elapsedMs: 1000.6
  })
  assert.deepEqual(progress, {
    phase: 'download',
    bytes: 1000,
    totalMs: 5000,
    percent: 100,
    mbps: 80.55,
    elapsedMs: 1001
  })
  const zero = normalizeSpeedTestProgress({
    phase: 'upload',
    bytes: 0,
    totalMs: 4000,
    percent: 0,
    mbps: null,
    elapsedMs: 10
  })
  assert.equal(zero.percent, 0)
  assert.equal(zero.mbps, null)
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'upload',
      bytes: 0,
      totalMs: 4000,
      percent: -5,
      mbps: null,
      elapsedMs: 10
    }),
    null
  )
  assert.equal(normalizeSpeedTestProgress(null), null)
  assert.equal(normalizeSpeedTestProgress([]), null)
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'ping',
      bytes: 1,
      totalMs: 1,
      percent: 1,
      elapsedMs: 1,
      mbps: null
    }),
    null
  )
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'download',
      bytes: -1,
      totalMs: 1,
      percent: 1,
      elapsedMs: 1,
      mbps: null
    }),
    null
  )
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'download',
      bytes: 1,
      totalMs: 0,
      percent: 1,
      elapsedMs: 1,
      mbps: null
    }),
    null
  )
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'download',
      bytes: 1,
      totalMs: 10,
      percent: 1,
      elapsedMs: 1
    }),
    null
  )
  assert.equal(
    normalizeSpeedTestProgress({
      phase: 'download',
      bytes: 1,
      totalMs: 10,
      percent: 1,
      elapsedMs: 1,
      mbps: -1
    }),
    null
  )
})

test('normalizeSpeedTestResult valida contrato completo', () => {
  const base = {
    ok: true,
    at: '2026-12-17T12:00:00.000Z',
    downloadMbps: 120.4,
    uploadMbps: 45.6,
    downloadBytes: 15000000.4,
    uploadBytes: 5000000.6,
    downloadMs: 1000.4,
    uploadMs: 900.6,
    latencyMs: 18.2,
    jitterMs: null
  }
  const result = normalizeSpeedTestResult(base)
  assert.equal(result.ok, true)
  assert.equal(result.downloadMbps, 120.4)
  assert.equal(result.uploadMbps, 45.6)
  assert.equal(result.downloadBytes, 15000000)
  assert.equal(result.uploadBytes, 5000001)
  assert.equal(result.downloadMs, 1000)
  assert.equal(result.uploadMs, 901)
  assert.equal(result.latencyMs, 18)
  assert.equal(result.jitterMs, null)
  assert.equal('error' in result, false)
  assert.equal('cancelled' in result, false)

  const cancelled = normalizeSpeedTestResult({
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
    error: '  Teste cancelado.  '
  })
  assert.equal(cancelled.cancelled, true)
  assert.equal(cancelled.at, null)
  assert.equal(cancelled.error, 'Teste cancelado.')

  assert.equal(normalizeSpeedTestResult(null), null)
  assert.equal(normalizeSpeedTestResult([]), null)
  assert.equal(normalizeSpeedTestResult({ ...base, ok: 'sim' }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, cancelled: 'sim' }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, at: 123 }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, at: 'x' }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, at: 'a'.repeat(41) }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, downloadBytes: -1 }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, downloadMbps: 'x' }), null)
  assert.equal(normalizeSpeedTestResult({ ...base, uploadMs: 'x' }), null)
  const withoutAt = normalizeSpeedTestResult({ ...base, at: undefined })
  assert.equal(withoutAt.at, null)
})

test('validateRamAutoForm valida inteiro de 1 a 60', () => {
  assert.deepEqual(validateRamAutoForm({ enabled: true, intervalMinutes: '15' }), {
    ok: true,
    error: null,
    values: { enabled: true, intervalMinutes: 15 }
  })
  assert.deepEqual(validateRamAutoForm({ enabled: false, intervalMinutes: 60 }).values, {
    enabled: false,
    intervalMinutes: 60
  })
  for (const invalid of ['', 'abc', '12.5', '0', '61', '-1', 0, 61, 10.5, null]) {
    const result = validateRamAutoForm({ enabled: true, intervalMinutes: invalid })
    assert.equal(result.ok, false, `valor aceito: ${String(invalid)}`)
    assert.match(result.error, /entre 1 e 60 minutos/)
    assert.equal(result.values, null)
  }
})

test('normalizeRamAutoStatus e textos de estado', () => {
  const status = normalizeRamAutoStatus({
    enabled: true,
    intervalMinutes: 99,
    state: 'running',
    running: true,
    lastRunAt: ' 2026-12-17T12:00:00.000Z ',
    lastOk: true,
    lastFreedBytes: 2048,
    lastTrimmedProcesses: 3,
    lastError: ' ',
    nextRunAt: '2026-12-17T12:10:00.000Z',
    nextRunInMs: 600000
  })
  assert.equal(status.intervalMinutes, 60)
  assert.equal(status.state, 'running')
  assert.equal(status.running, true)
  assert.equal(status.lastRunAt, '2026-12-17T12:00:00.000Z')
  assert.equal(status.lastError, null)
  assert.equal(status.minIntervalMinutes, 1)
  assert.equal(status.maxIntervalMinutes, 60)
  assert.equal(status.defaultIntervalMinutes, 10)

  const fallback = normalizeRamAutoStatus({ enabled: false, intervalMinutes: 10 })
  assert.equal(fallback.state, 'disabled')
  assert.equal(fallback.running, false)
  assert.equal(
    normalizeRamAutoStatus({ enabled: true, intervalMinutes: 10, state: 'x' }).state,
    'scheduled'
  )
  assert.equal(normalizeRamAutoStatus({ enabled: true, intervalMinutes: 0 }), null)
  assert.equal(normalizeRamAutoStatus({ enabled: 'sim', intervalMinutes: 10 }), null)
  assert.equal(normalizeRamAutoStatus(null), null)
  assert.equal(normalizeRamAutoStatus([]), null)

  assert.equal(describeRamAutoState(null), 'Limpeza automática indisponível.')
  assert.match(describeRamAutoState(status), /Executando limpeza automática/)
  assert.match(
    describeRamAutoState({ ...status, running: false, state: 'scheduled' }),
    /^Ativada • Limpeza a cada 60 min/
  )
  assert.match(
    describeRamAutoState({ ...status, enabled: false, running: false, state: 'disabled' }),
    /^Desativada • Limpeza a cada 60 min/
  )

  assert.equal(
    describeRamAutoNextRun(null),
    'Sem execução agendada (limpeza automática desativada).'
  )
  assert.equal(
    describeRamAutoNextRun({ enabled: false }),
    'Sem execução agendada (limpeza automática desativada).'
  )
  assert.equal(describeRamAutoNextRun(status), 'Limpeza automática em andamento…')
  assert.match(
    describeRamAutoNextRun({
      enabled: true,
      state: 'scheduled',
      nextRunInMs: 60000,
      nextRunAt: 'curto'
    }),
    /Próxima execução em cerca de 1 min \(curto\)\./
  )
  assert.match(
    describeRamAutoNextRun({ enabled: true, state: 'scheduled', nextRunInMs: 0 }),
    /Próxima execução em cerca de 1 min\./
  )
  assert.match(
    describeRamAutoNextRun({ enabled: true, state: 'scheduled' }),
    /reagendada pelo aplicativo/
  )

  assert.equal(describeRamAutoLastRun(null), 'Nenhuma execução automática registrada ainda.')
  assert.equal(
    describeRamAutoLastRun({ lastRunAt: null }),
    'Nenhuma execução automática registrada ainda.'
  )
  assert.match(
    describeRamAutoLastRun({
      lastRunAt: '2026-12-17T12:00:00.000Z',
      lastOk: true,
      lastTrimmedProcesses: 1,
      lastFreedBytes: 2048
    }),
    /— 1 processo, 2,00 KB liberados\./
  )
  assert.match(
    describeRamAutoLastRun({
      lastRunAt: 'curto',
      lastOk: false,
      lastError: 'falha fixa'
    }),
    /^Última execução automática: curto — falhou: falha fixa$/
  )
  assert.match(
    describeRamAutoLastRun({ lastRunAt: 'curto', lastOk: false, lastError: null }),
    /falhou\.$/
  )
  assert.match(describeRamAutoLastRun({ lastRunAt: 'curto' }), /curto\.$/)
})

test('validateHudForm valida campos e normaliza valores', () => {
  const ok = validateHudForm({
    shortcut: 'ctrl+alt+m',
    visible: true,
    width: 337,
    scale: 'grande',
    backgroundOpacity: 63
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.values, {
    shortcut: 'Control+Alt+M',
    visible: true,
    width: 340,
    scale: 'grande',
    backgroundOpacity: 65
  })
  const disabled = validateHudForm({
    shortcut: '',
    visible: false,
    width: 300,
    scale: 'normal',
    backgroundOpacity: 60
  })
  assert.equal(disabled.ok, true)
  assert.equal(disabled.values.shortcut, null)
  const invalid = validateHudForm({
    shortcut: 'K',
    width: 100,
    scale: 'gigante',
    backgroundOpacity: 200
  })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.errors.shortcut)
  assert.ok(invalid.errors.width)
  assert.ok(invalid.errors.scale)
  assert.ok(invalid.errors.backgroundOpacity)
})

test('desligamento programado: validacao, normalizacao e formatacao', () => {
  assert.equal(validateShutdownMinutes(1), 1)
  assert.equal(validateShutdownMinutes(1440), 1440)
  assert.equal(validateShutdownMinutes(' 30 '), 30)
  for (const invalid of [0, 1441, -1, 1.5, '1,5', '', '   ', null, undefined, 'abc']) {
    assert.equal(validateShutdownMinutes(invalid), null)
  }

  assert.equal(remainingShutdownSeconds(null, 1000), null)
  assert.equal(remainingShutdownSeconds('x', 1000), null)
  assert.equal(remainingShutdownSeconds(1000, 'x'), null)
  assert.equal(remainingShutdownSeconds(61000, 1000), 60)
  assert.equal(remainingShutdownSeconds(1000, 5000), 0)

  assert.equal(formatShutdownRemaining(3600), '1 h')
  assert.equal(formatShutdownRemaining(3601), '1 h 1 min')
  assert.equal(formatShutdownRemaining(2700), '45 min')
  assert.equal(formatShutdownRemaining('x'), '0 min')
  assert.equal(formatShutdownCountdown(3661), '01:01:01')
  assert.equal(formatShutdownCountdown(NaN), '00:00:00')
  assert.equal(formatShutdownCountdown(0), '00:00:00')
  assert.match(formatShutdownClock(Date.now()), /^\d{2}:\d{2}$/)
  assert.equal(formatShutdownClock('x'), '--:--')
  assert.equal(formatShutdownClock(NaN), '--:--')

  const inactive = { active: false, shutdownAt: null, secondsRemaining: null }
  assert.deepEqual(normalizePowerScheduleStatus(inactive), inactive)
  assert.deepEqual(normalizePowerScheduleStatus({ active: false }), inactive)
  assert.deepEqual(
    normalizePowerScheduleStatus({ active: true, shutdownAt: 123456, secondsRemaining: 60 }),
    { active: true, shutdownAt: 123456, secondsRemaining: 60 }
  )
  assert.deepEqual(
    normalizePowerScheduleStatus({ active: true, shutdownAt: 123456, secondsRemaining: null }),
    { active: true, shutdownAt: 123456, secondsRemaining: null }
  )
  for (const invalid of [
    null,
    'x',
    [],
    { active: 'sim' },
    { active: true, shutdownAt: 'x', secondsRemaining: 1 },
    { active: true, shutdownAt: 1, secondsRemaining: 'x' },
    { active: true, shutdownAt: null, secondsRemaining: 1 }
  ]) {
    assert.equal(normalizePowerScheduleStatus(invalid), null)
  }

  assert.deepEqual(normalizePowerActionResult({ ok: true, status: inactive }), {
    ok: true,
    error: undefined,
    status: inactive
  })
  assert.deepEqual(
    normalizePowerActionResult({ ok: false, error: 'falhou', status: inactive }),
    { ok: false, error: 'falhou', status: inactive }
  )
  assert.equal(normalizePowerActionResult(null), null)
  assert.equal(normalizePowerActionResult({ ok: 'sim', status: inactive }), null)
  assert.equal(normalizePowerActionResult({ ok: true, status: inactive, error: 5 }), null)
})

test('itens do HUD: defaults, normalizacao e formulario', () => {
  assert.equal(HUD_CATEGORIES.length, 6)
  assert.deepEqual([...HUD_CATEGORY_IDS], ['fps', 'cpu', 'gpu', 'ram', 'energy', 'footer'])
  assert.equal(HUD_ITEM_TOGGLES.length, 26)
  assert.equal(new Set(HUD_ITEM_TOGGLES.map((item) => item.key)).size, 26)
  for (const item of HUD_ITEM_TOGGLES) {
    assert.ok(HUD_CATEGORY_IDS.includes(item.category), `categoria inválida: ${item.key}`)
    assert.equal(item.key in HUD_DEFAULT_ITEMS, true)
  }
  assert.equal('cpu.clock' in HUD_DEFAULT_ITEMS, true)
  assert.equal('gpu.memClock' in HUD_DEFAULT_ITEMS, true)
  assert.equal('energy.platform' in HUD_DEFAULT_ITEMS, true)
  assert.equal(HUD_DEFAULT_ITEMS.fps, true)
  assert.equal(HUD_DEFAULT_ITEMS['cpu.clock'], true)
  assert.equal(HUD_DEFAULT_ITEMS['cpu.power'], true)
  assert.equal(HUD_DEFAULT_ITEMS['ram.clock'], false)
  assert.equal(HUD_DEFAULT_ITEMS['energy.total'], true)
  assert.equal(HUD_DEFAULT_ITEMS['energy.cpu'], false)
  assert.equal(HUD_DEFAULT_ITEMS.updated, false)
  assert.deepEqual(normalizeHudItems(undefined), { ...HUD_DEFAULT_ITEMS })
  // FPS é obrigatório: pedido para desligar é forçado de volta para ligado.
  assert.deepEqual(normalizeHudItems({ fps: false, process: 'x', extra: true }), {
    ...HUD_DEFAULT_ITEMS,
    fps: true
  })
  assert.deepEqual(normalizeHudItems({ fps: false, 'cpu.clock': false }), {
    ...HUD_DEFAULT_ITEMS,
    fps: true,
    'cpu.clock': false
  })
  assert.deepEqual(normalizeHudItems([1, 2]), { ...HUD_DEFAULT_ITEMS })
  assert.deepEqual(normalizeHudCategories(undefined), { ...HUD_DEFAULT_CATEGORIES })
  assert.deepEqual(normalizeHudCategories({ fps: false, cpu: false, ram: 'x' }), {
    ...HUD_DEFAULT_CATEGORIES,
    fps: true,
    cpu: false
  })
  assert.deepEqual(normalizeHudCategories([1]), { ...HUD_DEFAULT_CATEGORIES })
  assert.equal(
    HUD_ITEM_TOGGLES.find((item) => item.key === 'fps').description,
    'Sempre ativo ao iniciar a sobreposição'
  )
  assert.equal(
    effectiveHudItem(
      { ...HUD_DEFAULT_ITEMS, fps: false },
      { ...HUD_DEFAULT_CATEGORIES, fps: false },
      'fps'
    ),
    true
  )
  assert.equal(
    effectiveHudItem(
      { ...HUD_DEFAULT_ITEMS, frametime: false },
      { ...HUD_DEFAULT_CATEGORIES },
      'frametime'
    ),
    false
  )
  assert.equal(
    effectiveHudItem(
      { ...HUD_DEFAULT_ITEMS, 'cpu.usage': true },
      { ...HUD_DEFAULT_CATEGORIES, cpu: false },
      'cpu.usage'
    ),
    false
  )
  assert.equal(
    effectiveHudItem(
      { ...HUD_DEFAULT_ITEMS, 'cpu.usage': false },
      { ...HUD_DEFAULT_CATEGORIES, cpu: true },
      'cpu.usage'
    ),
    false
  )
  assert.equal(
    effectiveHudItem(
      { ...HUD_DEFAULT_ITEMS, 'cpu.usage': true },
      { ...HUD_DEFAULT_CATEGORIES, cpu: true },
      'cpu.usage'
    ),
    true
  )
  assert.equal(effectiveHudItem(HUD_DEFAULT_ITEMS, HUD_DEFAULT_CATEGORIES, 'nao.existe'), false)
  const withItems = validateHudForm({
    shortcut: 'Shift+Insert',
    visible: false,
    width: 300,
    scale: 'normal',
    backgroundOpacity: 60,
    items: { fps: false },
    categories: { energy: false }
  })
  assert.equal(withItems.ok, true)
  assert.equal(withItems.values.items.fps, true)
  assert.equal(withItems.values.items.frametime, true)
  assert.equal(withItems.values.categories.fps, true)
  assert.equal(withItems.values.categories.energy, false)
  assert.equal(withItems.values.categories.cpu, true)
})

test('GPU do monitor: descricao, VRAM e historico', () => {
  assert.deepEqual(describeMonitorGpu(null), {
    usage: 'Carregando…',
    usageAvailable: false,
    vram: null,
    detail: 'Aguardando amostra'
  })
  assert.deepEqual(
    describeMonitorGpu({
      gpuUsagePercent: 12.5,
      gpuVramUsedMb: 1024,
      gpuVramTotalMb: 8192
    }),
    {
      usage: '13%',
      usageAvailable: true,
      vram: '1,0 GB de 8,0 GB',
      detail: 'Uso 13% · VRAM 1,0 GB de 8,0 GB'
    }
  )
  assert.equal(
    describeMonitorGpu({ gpuUsagePercent: null, gpuVramTotalMb: 8192 }).detail,
    'Uso indisponível · VRAM 8,0 GB'
  )
  assert.equal(describeMonitorGpu({ gpuVramUsedMb: 512 }).vram, '0,5 GB')
  assert.equal(describeMonitorGpu({}).detail, 'Uso indisponível')
  assert.equal(formatVramGb(0), '0,0 GB')
  assert.equal(formatVramGb(null), '—')
  assert.equal(formatVramGb(-1), '—')

  const snapshot = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuUsagePercent: 10,
    gpuModel: 'RTX',
    gpuUsagePercent: 25,
    gpuVramUsedMb: 100,
    gpuVramTotalMb: 8000,
    gpuTempC: 50,
    ramUsedPercent: 40,
    ramUsedBytes: 1,
    ramTotalBytes: 2,
    processes: []
  })
  assert.equal(snapshot.gpuUsagePercent, 25)
  assert.equal(snapshot.gpuVramUsedMb, 100)
  assert.equal(snapshot.gpuVramTotalMb, 8000)
  assert.equal(snapshot.gpuTempC, 50)
  const history = pushMonitorHistory({ cpu: [], ram: [] }, snapshot, 2)
  assert.deepEqual(history.gpu, [25])
  pushMonitorHistory(history, snapshot, 2)
  pushMonitorHistory(history, snapshot, 2)
  assert.deepEqual(history.gpu, [25, 25])
  const noGpu = pushMonitorHistory(null, { cpuUsagePercent: 5, ramUsedPercent: 10 })
  assert.equal(noGpu.gpu, undefined)
})

test('saude windows: normalizacao de progresso, resultado e duracao', () => {
  assert.ok(HEALTH_WINDOWS_STAGE_IDS.includes('sfc'))
  assert.ok(HEALTH_WINDOWS_RESULT_IDS.includes('repaired'))
  assert.equal(HEALTH_WINDOWS_STAGE_LABELS.idle, 'Aguardando início')
  assert.equal(HEALTH_WINDOWS_RESULT_LABELS.ok, 'Tudo certo')

  const last = normalizeHealthWindowsLastResult({
    status: 'repaired',
    stage: 'sfc',
    at: '2026-12-18T12:00:00.000Z',
    summary: `  ${'x'.repeat(400)}  `
  })
  assert.equal(last.status, 'repaired')
  assert.equal(last.summary.length, 240)
  assert.equal(normalizeHealthWindowsLastResult(null), null)
  assert.equal(normalizeHealthWindowsLastResult({ status: 'x', stage: 'sfc', at: '2026-12-18T12:00:00.000Z' }), null)
  assert.equal(normalizeHealthWindowsLastResult({ status: 'ok', stage: 'x', at: '2026-12-18T12:00:00.000Z' }), null)
  assert.equal(normalizeHealthWindowsLastResult({ status: 'ok', stage: 'sfc', at: 'curto' }), null)
  assert.equal(normalizeHealthWindowsLastResult({ status: 'ok', stage: 'sfc', at: 'data invalida' }), null)
  assert.equal(normalizeHealthWindowsLastResult({ status: 'ok', stage: 'sfc', at: '2026-12-18T12:00:00.000Z' }).summary, '')

  const progress = normalizeHealthWindowsProgress({
    supported: true,
    running: true,
    stage: 'dism-scanhealth',
    percent: 55.6,
    elapsedMs: 95000,
    cancelRequested: true,
    lastResult: last,
    logPath: ' C:\\log.txt ',
    error: ' erro ',
    cancelled: true
  })
  assert.deepEqual(progress, {
    supported: true,
    running: true,
    stage: 'dism-scanhealth',
    percent: 56,
    elapsedMs: 95000,
    cancelRequested: true,
    lastResult: last,
    logPath: 'C:\\log.txt',
    error: 'erro',
    cancelled: true
  })
  const edges = normalizeHealthWindowsProgress({
    stage: 'desconhecido',
    percent: -10,
    elapsedMs: -5,
    logPath: '',
    cancelled: false
  })
  assert.equal(edges.stage, 'idle')
  assert.equal(edges.percent, 0)
  assert.equal(edges.elapsedMs, null)
  assert.equal(edges.logPath, null)
  assert.equal(edges.error, undefined)
  assert.equal(edges.cancelled, undefined)
  assert.equal(normalizeHealthWindowsProgress({ percent: 250 }).percent, 100)
  assert.equal(normalizeHealthWindowsProgress({ percent: NaN }).percent, null)
  assert.equal(normalizeHealthWindowsProgress(null), null)
  assert.equal(normalizeHealthWindowsProgress([]), null)
  assert.equal(normalizeHealthWindowsProgress('x'), null)

  assert.equal(formatHealthElapsed(null), '—')
  assert.equal(formatHealthElapsed(NaN), '—')
  assert.equal(formatHealthElapsed(-1), '—')
  assert.equal(formatHealthElapsed(0), '0 min 00 s')
  assert.equal(formatHealthElapsed(65000), '1 min 05 s')
  assert.equal(formatHealthElapsed(3_600_000), '1 h 0 min')
  assert.equal(formatHealthElapsed(9_000_000), '2 h 30 min')
})

test('saude discos: normalizacao honesta de snapshot, volumes e motivos', () => {
  assert.ok(HEALTH_DISCO_TIPOS.includes('nvme'))
  assert.ok(HEALTH_DISCO_NIVEIS.includes('critico'))
  assert.equal(HEALTH_DISCO_TIPO_LABELS.hdd, 'HDD')
  assert.equal(HEALTH_DISCO_NIVEL_LABELS.atencao, 'Atenção')

  const fallback = normalizeHealthDiscosSnapshot('lixo')
  assert.equal(fallback.supported, false)
  assert.equal(fallback.at, null)
  assert.equal(fallback.source, 'basic')
  assert.deepEqual(fallback.disks, [])
  assert.equal(fallback.error, null)

  const snapshot = normalizeHealthDiscosSnapshot({
    supported: true,
    at: '2026-12-18T12:00:00.000Z',
    source: 'admin',
    disks: [
      {
        id: ' 0 ',
        nome: '',
        tipo: 'nvme',
        tipoMotivo: ' motivo ',
        saude: 'critico',
        saudeMotivo: ' saude ',
        saudeDetalhe: null,
        tamanhoBytes: { valor: 1000.6, motivo: 42 },
        desgaste: { valor: 120 },
        horasLigado: { valor: -3 },
        temperaturaC: { valor: '45' },
        errosLeitura: { valor: 2.4 },
        errosEscrita: {},
        volumes: [
          {
            letra: 'c',
            rotulo: ' Sistema ',
            sistemaArquivos: 'NTFS',
            tamanhoBytes: { valor: 100 },
            livreBytes: { valor: 50 },
            livrePercent: { valor: 50.4 },
            tipoUnidade: 'Fixed'
          },
          { letra: 'inválida' },
          null
        ]
      },
      {
        id: '',
        tipo: 'x',
        saude: 'x',
        volumes: []
      },
      null
    ],
    volumesSemDisco: [{ letra: 'Z:', livrePercent: { valor: 75 } }, 'x'],
    error: '  falha  '
  })
  assert.equal(snapshot.supported, true)
  assert.equal(snapshot.at, '2026-12-18T12:00:00.000Z')
  assert.equal(snapshot.source, 'admin')
  assert.equal(snapshot.error, 'falha')
  assert.equal(snapshot.disks.length, 2)
  const disk = snapshot.disks[0]
  assert.equal(disk.id, '0')
  assert.equal(disk.nome, 'Disco sem nome')
  assert.equal(disk.tipo, 'nvme')
  assert.equal(disk.tipoMotivo, 'motivo')
  assert.equal(disk.saude, 'critico')
  assert.equal(disk.saudeMotivo, 'saude')
  assert.equal(disk.saudeDetalhe, null)
  assert.deepEqual(disk.tamanhoBytes, { valor: 1001, motivo: null })
  assert.deepEqual(disk.desgaste, { valor: 100, motivo: null })
  assert.deepEqual(disk.horasLigado, { valor: null, motivo: null })
  assert.deepEqual(disk.temperaturaC, { valor: null, motivo: null })
  assert.deepEqual(disk.errosLeitura, { valor: 2, motivo: null })
  assert.deepEqual(disk.errosEscrita, { valor: null, motivo: null })
  assert.equal(disk.volumes.length, 2)
  assert.deepEqual(disk.volumes[0], {
    letra: 'C:',
    rotulo: 'Sistema',
    sistemaArquivos: 'NTFS',
    tamanhoBytes: { valor: 100, motivo: null },
    livreBytes: { valor: 50, motivo: null },
    livrePercent: { valor: 50.4, motivo: null },
    tipoUnidade: 'Fixed'
  })
  assert.equal(disk.volumes[1].letra, null)
  assert.deepEqual(disk.volumes[1].tamanhoBytes, { valor: null, motivo: null })
  const emptyDisk = snapshot.disks[1]
  assert.equal(emptyDisk.id, 'disco-2')
  assert.equal(emptyDisk.tipo, 'desconhecido')
  assert.equal(emptyDisk.saude, 'desconhecido')
  assert.equal(snapshot.volumesSemDisco.length, 1)
  assert.equal(snapshot.volumesSemDisco[0].letra, 'Z:')
  const empty = normalizeHealthDiscosSnapshot({ supported: true, disks: [] })
  assert.equal(empty.at, null)
  assert.equal(empty.source, 'basic')
  assert.equal(empty.error, null)
})

test('saude tendencia: historico e alertas normalizados', () => {
  assert.ok(HEALTH_ALERTA_TIPOS.includes('disco-livre-baixo'))
  assert.deepEqual(normalizeHealthAlertasPrefs(null), { habilitado: false, estados: {} })
  assert.deepEqual(normalizeHealthAlertasPrefs('x'), { habilitado: false, estados: {} })
  const prefs = normalizeHealthAlertasPrefs({
    habilitado: true,
    estados: {
      'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-18' },
      'gpu-temp-alta': { ativo: 'sim' },
      desconhecido: { ativo: true },
      'disco-livre-baixo': 'lixo'
    }
  })
  assert.equal(prefs.habilitado, true)
  assert.deepEqual(prefs.estados['cpu-temp-alta'], { ativo: true, ultimoEnvio: '2026-12-18' })
  assert.deepEqual(prefs.estados['gpu-temp-alta'], { ativo: false, ultimoEnvio: null })
  assert.equal(prefs.estados.desconhecido, undefined)
  assert.equal(prefs.estados['disco-livre-baixo'], undefined)
  assert.deepEqual(
    normalizeHealthAlertasPrefs({ habilitado: 1, estados: [] }),
    { habilitado: false, estados: {} }
  )

  assert.deepEqual(normalizeHealthHistory('x'), [])
  const history = normalizeHealthHistory([
    { at: 'curto' },
    null,
    {
      at: ' 2026-12-18T12:00:00.000Z ',
      cpuTempC: 55.5,
      gpuTempC: '45',
      ramUsedPercent: 50,
      extra: 'ignorado',
      discos: [
        {
          id: ' 0 ',
          volumes: [
            { letra: 'c', livrePercent: 70.6 },
            { letra: 'inválida', livrePercent: 10 },
            { letra: 'D:', livrePercent: 'x' }
          ]
        },
        { id: '', volumes: [] },
        null
      ]
    }
  ])
  assert.equal(history.length, 1)
  assert.equal(history[0].at, '2026-12-18T12:00:00.000Z')
  assert.equal(history[0].cpuTempC, 55.5)
  assert.equal(history[0].gpuTempC, null)
  assert.equal(history[0].ramUsedPercent, 50)
  assert.equal(history[0].discos.length, 1)
  assert.equal(history[0].discos[0].id, '0')
  assert.deepEqual(history[0].discos[0].volumes, [
    { letra: 'C:', livrePercent: 71 },
    { letra: 'D:', livrePercent: null }
  ])
})

test('rede/dns: ipv4, entrada de servidores e formatacao de ms', () => {
  assert.equal(REDE_DNS_MAX_SERVERS, 4)
  for (const valid of ['0.0.0.0', '255.255.255.255', '192.168.0.1', '01.02.03.04']) {
    assert.equal(isValidRedeDnsIpv4(valid), true, valid)
  }
  for (const invalid of [
    '',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '1.2.3.a',
    ' 1.2.3.4',
    '1.2.3.4 ',
    '1.2.3.4/24',
    '::1',
    123,
    null
  ]) {
    assert.equal(isValidRedeDnsIpv4(invalid), false, String(invalid))
  }

  assert.deepEqual(parseRedeDnsServersInput(''), {
    servers: [],
    error: 'Informe ao menos um servidor DNS IPv4.'
  })
  assert.equal(parseRedeDnsServersInput(null).error, 'Informe ao menos um servidor DNS IPv4.')
  assert.deepEqual(parseRedeDnsServersInput('1.1.1.1, 8.8.8.8;1.1.1.1'), {
    servers: ['1.1.1.1', '8.8.8.8'],
    error: null
  })
  assert.deepEqual(parseRedeDnsServersInput('1.1.1.1\n8.8.8.8'), {
    servers: ['1.1.1.1', '8.8.8.8'],
    error: null
  })
  assert.match(parseRedeDnsServersInput('1.1.1.1 999.9.9.9').error, /IPv4 v/)
  assert.match(
    parseRedeDnsServersInput('1.1.1.1 1.1.1.2 1.1.1.3 1.1.1.4 1.1.1.5').error,
    /no m.ximo 4/
  )

  assert.equal(formatRedeDnsMs(18.24), '18,2 ms')
  assert.equal(formatRedeDnsMs(0), '0,0 ms')
  assert.equal(formatRedeDnsMs(null), '—')
  assert.equal(formatRedeDnsMs(-1), '—')
  assert.equal(formatRedeDnsMs(Number.NaN), '—')
})

test('rede/dns: backup, status, resultado de teste e acao normalizados', () => {
  assert.equal(normalizeRedeDnsBackup(null), null)
  assert.equal(normalizeRedeDnsBackup('x'), null)
  assert.equal(normalizeRedeDnsBackup([]), null)
  const backup = normalizeRedeDnsBackup({
    adapterIndex: 7,
    adapterAlias: ' Wi-Fi ',
    servers: ['1.1.1.1', '1.1.1.1', '8.8.8.8'],
    at: '2026-12-16T12:00:00.000Z'
  })
  assert.deepEqual(backup, {
    adapterIndex: 7,
    adapterAlias: 'Wi-Fi',
    servers: ['1.1.1.1', '8.8.8.8'],
    at: '2026-12-16T12:00:00.000Z'
  })
  const fallbackAlias = normalizeRedeDnsBackup({
    adapterIndex: 3,
    servers: [],
    at: '2026-12-16T12:00:00.000Z'
  })
  assert.equal(fallbackAlias.adapterAlias, 'Adaptador 3')
  for (const invalid of [
    { adapterIndex: '7', servers: [], at: '2026-12-16T12:00:00.000Z' },
    { adapterIndex: 7, servers: '1.1.1.1', at: '2026-12-16T12:00:00.000Z' },
    { adapterIndex: 7, servers: [], at: 'ontem' },
    { adapterIndex: 7, servers: ['inválido'], at: '2026-12-16T12:00:00.000Z' },
    {
      adapterIndex: 7,
      servers: ['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4', '1.1.1.5'],
      at: '2026-12-16T12:00:00.000Z'
    },
    { adapterIndex: 100001, servers: [], at: '2026-12-16T12:00:00.000Z' }
  ]) {
    assert.equal(normalizeRedeDnsBackup(invalid), null)
  }

  assert.equal(normalizeRedeDnsStatus(null), null)
  const status = normalizeRedeDnsStatus({
    supported: true,
    at: '2026-12-16T12:00:00.000Z',
    adapters: [
      {
        index: 7,
        alias: ' Wi-Fi ',
        descricao: ' Intel ',
        enderecos: ['1.1.1.1', '1.1.1.1', 'lixo', '8.8.8.8', '9.9.9.9', '4.4.4.4', '2.2.2.2'],
        virtual: false
      },
      { index: 9, alias: '', enderecos: [], virtual: true, motivoIgnorado: ' ZeroTier ' },
      { index: 'inválido', alias: 'Ignorado' },
      null
    ],
    backup
  })
  assert.equal(status.supported, true)
  assert.equal(status.adapters.length, 2)
  assert.equal(status.adapters[0].alias, 'Wi-Fi')
  assert.equal(status.adapters[0].descricao, 'Intel')
  assert.deepEqual(status.adapters[0].enderecos, ['1.1.1.1', '8.8.8.8', '9.9.9.9', '4.4.4.4'])
  assert.equal(status.adapters[1].alias, 'Adaptador 9')
  assert.equal(status.adapters[1].virtual, true)
  assert.equal(status.adapters[1].motivoIgnorado, 'ZeroTier')
  assert.deepEqual(status.backup, backup)
  assert.equal(normalizeRedeDnsStatus('x'), null)

  const comErro = normalizeRedeDnsStatus({ supported: false, error: '  falha  ', backup: 'lixo' })
  assert.equal(comErro.supported, false)
  assert.equal(comErro.error, 'falha')
  assert.equal(comErro.backup, null)
  assert.equal(comErro.adapters.length, 0)

  assert.equal(normalizeRedeDnsTestResult(null), null)
  assert.equal(normalizeRedeDnsTestResult([]), null)
  const teste = normalizeRedeDnsTestResult({
    supported: true,
    at: '2026-12-16T12:00:00.000Z',
    adapters: [{ index: 7, alias: 'Wi-Fi', enderecos: ['1.1.1.1'] }],
    principal: 7,
    conexao: {
      gateway: { endereco: ' 192.168.1.1 ', latenciaMs: 4.2, perdaPercent: 0, jitterMs: 0.5 },
      internet: { latenciaMs: 12.5, perdaPercent: 25, amostras: 4 },
      dns: { provedor: ' Cloudflare ', medianaMs: 18.2, p95Ms: 25.4, sucesso: 1.5, consultas: 9 }
    },
    ranking: [
      {
        id: 'cloudflare',
        nome: 'Cloudflare',
        servidores: ['1.1.1.1', '1.1.1.1', 'lixo'],
        medianaMs: 18.2,
        p95Ms: 25.4,
        sucesso: 1.2,
        consultas: 9
      },
      { id: 'google', nome: '', servidores: [], medianaMs: null, sucesso: 'x', consultas: -1 },
      { nome: 'sem id' },
      null
    ],
    melhor: 'cloudflare'
  })
  assert.equal(teste.principal, 7)
  assert.equal(teste.conexao.gateway.endereco, '192.168.1.1')
  assert.equal(teste.conexao.internet.amostras, 4)
  assert.equal(teste.conexao.dns.provedor, 'Cloudflare')
  assert.equal(teste.conexao.dns.sucesso, 1)
  assert.equal(teste.ranking.length, 2)
  assert.deepEqual(teste.ranking[0].servidores, ['1.1.1.1'])
  assert.equal(teste.ranking[0].sucesso, 1)
  assert.equal(teste.ranking[1].nome, 'google')
  assert.equal(teste.ranking[1].medianaMs, null)
  assert.equal(teste.ranking[1].sucesso, 0)
  assert.equal(teste.ranking[1].consultas, 0)
  assert.equal(teste.melhor, 'cloudflare')
  assert.equal(teste.error, null)

  const parcial = normalizeRedeDnsTestResult({
    supported: true,
    at: null,
    principal: null,
    conexao: { gateway: null, internet: null, dns: null },
    ranking: [],
    melhor: null,
    error: '  Nenhum adaptador  '
  })
  assert.equal(parcial.conexao.gateway, null)
  assert.equal(parcial.conexao.internet, null)
  assert.equal(parcial.conexao.dns, null)
  assert.equal(parcial.error, 'Nenhum adaptador')
  assert.equal(parcial.at, null)

  const semConexao = normalizeRedeDnsTestResult({ supported: false, conexao: 'x' })
  assert.equal(semConexao.supported, false)
  assert.equal(semConexao.conexao, null)

  assert.equal(normalizeRedeDnsActionResult(null), null)
  assert.equal(normalizeRedeDnsActionResult('x'), null)
  const acao = normalizeRedeDnsActionResult({
    success: true,
    backup,
    servers: ['1.1.1.1', '1.1.1.1', 'inválido', '8.8.8.8'],
    at: '2026-12-16T12:00:00.000Z'
  })
  assert.equal(acao.success, true)
  assert.deepEqual(acao.backup, backup)
  assert.deepEqual(acao.servers, ['1.1.1.1', '8.8.8.8'])
  assert.equal(acao.error, null)
  const falha = normalizeRedeDnsActionResult({ success: false, error: ' Falhou ' })
  assert.equal(falha.success, false)
  assert.equal(falha.error, 'Falhou')
  assert.equal(falha.backup, null)
  assert.deepEqual(falha.servers, [])
})

test('monitor: campos aditivos (energia, temperatura, bateria, uptime) são normalizados', () => {
  const completo = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuUsagePercent: 42,
    cpuModel: 'Ryzen 7 5700X',
    cpuCores: 8,
    cpuTempC: 61.5,
    cpuTempSource: 'measured',
    cpuPowerEstimatedW: 44.2,
    gpuModel: 'RTX 5060 Ti',
    gpuTempC: 55,
    gpuPowerW: 26.5,
    platformPowerEstimatedW: 30,
    totalPowerEstimatedW: 100.7,
    batteryPresent: true,
    batteryPercent: 73,
    batteryCharging: true,
    batteryAcOnline: true,
    uptimeSeconds: 93_784,
    ramUsedPercent: 50,
    ramUsedBytes: 1024,
    ramTotalBytes: 2048,
    systemDiskFreePercent: 70,
    processes: []
  })
  assert.equal(completo.cpuCores, 8)
  assert.equal(completo.cpuTempC, 61.5)
  assert.equal(completo.cpuTempSource, 'measured')
  assert.equal(completo.cpuPowerEstimatedW, 44.2)
  assert.equal(completo.gpuTempC, 55)
  assert.equal(completo.gpuPowerW, 26.5)
  assert.equal(completo.platformPowerEstimatedW, 30)
  assert.equal(completo.totalPowerEstimatedW, 100.7)
  assert.equal(completo.batteryPresent, true)
  assert.equal(completo.batteryPercent, 73)
  assert.equal(completo.batteryCharging, true)
  assert.equal(completo.batteryAcOnline, true)
  assert.equal(completo.uptimeSeconds, 93_784)

  const invalidos = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuCores: 0,
    cpuTempC: 999,
    cpuTempSource: 'desconhecida',
    cpuPowerEstimatedW: -1,
    gpuTempC: -5,
    gpuPowerW: Number.NaN,
    platformPowerEstimatedW: 'x',
    totalPowerEstimatedW: null,
    batteryPresent: 'sim',
    batteryPercent: 130,
    batteryCharging: 'sim',
    batteryAcOnline: 1,
    uptimeSeconds: -2
  })
  assert.equal(invalidos.cpuCores, null)
  assert.equal(invalidos.cpuTempC, null)
  assert.equal(invalidos.cpuTempSource, 'unavailable')
  assert.equal(invalidos.cpuPowerEstimatedW, null)
  assert.equal(invalidos.gpuTempC, null)
  assert.equal(invalidos.gpuPowerW, null)
  assert.equal(invalidos.platformPowerEstimatedW, null)
  assert.equal(invalidos.totalPowerEstimatedW, null)
  assert.equal(invalidos.batteryPresent, false)
  assert.equal(invalidos.batteryPercent, null)
  assert.equal(invalidos.batteryCharging, null)
  assert.equal(invalidos.batteryAcOnline, null)
  assert.equal(invalidos.uptimeSeconds, null)

  // Temperatura numérica sem origem declarada cai em ACPI; origem válida é mantida.
  const semOrigem = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuTempC: 48.2,
    cpuTempSource: 'x'
  })
  assert.equal(semOrigem.cpuTempSource, 'acpi')
  const acpi = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuTempC: 48.2,
    cpuTempSource: 'acpi'
  })
  assert.equal(acpi.cpuTempSource, 'acpi')
  const semLeitura = normalizeHwmonSnapshot({
    capturedAt: '2026-12-16T12:00:00.000Z',
    cpuTempSource: 'measured'
  })
  assert.equal(semLeitura.cpuTempSource, 'unavailable')
})

test('monitor: histórico de disco e rede, sparkline escalado e formatação', () => {
  const history = pushMonitorHistory(undefined, { cpuUsagePercent: 10, ramUsedPercent: 20 }, 2)
  pushMonitorHistory(
    history,
    { cpuUsagePercent: 30, ramUsedPercent: 40, systemDiskFreePercent: 70 },
    2,
    { rxBytesPerSec: 1000, txBytesPerSec: 500 }
  )
  pushMonitorHistory(
    history,
    { cpuUsagePercent: 50, ramUsedPercent: 60, systemDiskFreePercent: 25 },
    2,
    { rxBytesPerSec: 3000, txBytesPerSec: 1000 }
  )
  assert.deepEqual(history.cpu, [30, 50])
  assert.deepEqual(history.disk, [30, 75])
  assert.deepEqual(history.net, [1500, 4000])
  // Taxa inválida não entra no histórico; snapshot inválido devolve null nas taxas.
  pushMonitorHistory(history, { systemDiskFreePercent: 150 }, 2, {
    rxBytesPerSec: null,
    txBytesPerSec: 10
  })
  assert.deepEqual(history.net, [1500, 4000])
  assert.deepEqual(history.disk, [75, 0])

  assert.equal(buildSparklinePathScaled([], 200, 48), '')
  assert.equal(buildSparklinePathScaled([0], 200, 48), 'M 0 48.00 L 200 48.00')
  assert.equal(buildSparklinePathScaled([100], 200, 48), 'M 0 0.00 L 200 0.00')
  assert.equal(
    buildSparklinePathScaled([0, 50, 100], 200, 48),
    'M 0.00 48.00 L 100.00 24.00 L 200.00 0.00'
  )
  assert.equal(buildSparklinePathScaled([-5, 'x', Number.NaN]), '')

  assert.equal(usageTone(10), 'success')
  assert.equal(usageTone(70), 'warning')
  assert.equal(usageTone(90), 'danger')
  assert.equal(usageTone(null), 'accent')
  assert.equal(temperatureTone(60), 'success')
  assert.equal(temperatureTone(75), 'warning')
  assert.equal(temperatureTone(88), 'danger')
  assert.equal(temperatureTone(undefined), 'accent')
  assert.equal(temperatureBarPercent(55), 50)
  assert.equal(temperatureBarPercent(200), 100)
  assert.equal(temperatureBarPercent(-1), null)
  assert.equal(temperatureBarPercent(null), null)

  assert.equal(formatTempC(48.24), '48,2 °C')
  assert.equal(formatTempC(null), '—')
  assert.equal(formatWatts(26.54), '26,5 W')
  assert.equal(formatWatts(-1), '—')
  assert.equal(formatWatts(Number.NaN), '—')
  assert.equal(formatUptime(0), '0 s')
  assert.equal(formatUptime(45), '45 s')
  assert.equal(formatUptime(3720), '1 h 2 min')
  assert.equal(formatUptime(90_061), '1 d 1 h 1 min')
  assert.equal(formatUptime(-1), '—')
  assert.equal(formatUptime(null), '—')
  assert.equal(formatCpuTime(0), '0:00')
  assert.equal(formatCpuTime(12_340), '0:12')
  assert.equal(formatCpuTime(3_723_000), '1:02:03')
  assert.equal(formatCpuTime(-1), '—')
  assert.equal(formatCpuTime('x'), '—')
})

test('monitor: descrição de bateria, temperatura e energia', () => {
  assert.deepEqual(describeMonitorBattery(null), {
    available: false,
    value: '—',
    detail: 'Sem bateria detectada',
    tone: 'neutral'
  })
  assert.equal(
    describeMonitorBattery({ batteryPresent: false, batteryPercent: 50 }).available,
    false
  )
  const carregando = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: 73.4,
    batteryCharging: true,
    batteryAcOnline: true
  })
  assert.equal(carregando.available, true)
  assert.equal(carregando.value, '73%')
  assert.equal(carregando.detail, 'Carregando')
  assert.equal(carregando.tone, 'success')
  const descarregando = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: 20,
    batteryCharging: false,
    batteryAcOnline: false
  })
  assert.equal(descarregando.detail, 'Descarregando')
  assert.equal(descarregando.tone, 'warning')
  const critica = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: 10,
    batteryCharging: false
  })
  assert.equal(critica.tone, 'danger')
  const naTomada = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: 100,
    batteryCharging: false,
    batteryAcOnline: true
  })
  assert.equal(naTomada.detail, 'Na tomada')
  const desconhecida = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: null,
    batteryCharging: null,
    batteryAcOnline: null
  })
  assert.equal(desconhecida.value, '—')
  assert.equal(desconhecida.detail, 'Estado desconhecido')
  assert.equal(desconhecida.tone, 'accent')
  const soTomada = describeMonitorBattery({
    batteryPresent: true,
    batteryPercent: 90,
    batteryCharging: null,
    batteryAcOnline: true
  })
  assert.equal(soTomada.detail, 'Na tomada')

  const semDados = describeMonitorTemperatures(null)
  assert.equal(semDados.cpu.available, false)
  assert.equal(semDados.cpu.source, 'unavailable')
  assert.equal(semDados.gpu.available, false)
  const temps = describeMonitorTemperatures({
    cpuTempC: 80,
    cpuTempSource: 'acpi',
    gpuTempC: 90
  })
  assert.equal(temps.cpu.available, true)
  assert.equal(temps.cpu.value, '80,0 °C')
  assert.equal(temps.cpu.source, 'acpi')
  assert.equal(temps.cpu.sourceLabel, 'ACPI (aproximada)')
  assert.equal(temps.cpu.tone, 'warning')
  assert.equal(temps.gpu.available, true)
  assert.equal(temps.gpu.source, 'measured')
  assert.equal(temps.gpu.sourceLabel, 'NVML (medida)')
  assert.equal(temps.gpu.tone, 'danger')
  const medida = describeMonitorTemperatures({ cpuTempC: 50, cpuTempSource: 'measured' })
  assert.equal(medida.cpu.sourceLabel, 'Medida (driver)')
  assert.equal(medida.cpu.tone, 'success')

  const semEnergia = describeMonitorEnergy(null)
  assert.equal(semEnergia.total.available, false)
  assert.equal(semEnergia.total.value, '—')
  assert.equal(semEnergia.total.sourceLabel, 'Indisponível')
  assert.equal(semEnergia.rows.length, 3)
  assert.equal(
    semEnergia.rows.every((row) => row.available === false),
    true
  )

  const energia = describeMonitorEnergy({
    cpuPowerEstimatedW: 40.9,
    gpuPowerW: 26.5,
    platformPowerEstimatedW: 30,
    totalPowerEstimatedW: 97.4
  })
  assert.equal(energia.total.value, '97,4 W')
  assert.equal(energia.total.sourceLabel, 'Estimado')
  assert.equal(energia.maxW, 40.9)
  assert.equal(energia.rows[0].sourceLabel, 'Estimado')
  assert.equal(energia.rows[1].sourceLabel, 'Medido')
  assert.ok(Math.abs(energia.rows[1].percent - 64.79) < 0.05)
  assert.equal(energia.rows[2].value, '30,0 W')
  const parcial = describeMonitorEnergy({ cpuPowerEstimatedW: 40 })
  assert.equal(parcial.rows[1].available, false)
  assert.equal(parcial.rows[1].sourceLabel, 'Indisponível')
  assert.equal(parcial.rows[1].percent, 0)
  assert.equal(parcial.total.available, false)
})
