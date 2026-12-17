import test from 'node:test'
import assert from 'node:assert/strict'

import {
  acceleratorFromKeyEvent,
  createTauriInvoke,
  describeRamOptimize,
  describeWingetList,
  displayLabel,
  filterPrograms,
  formatAcceleratorLabel,
  formatBytes,
  formatFpsReading,
  formatNumber,
  formatPercent,
  importanceLabel,
  listenTauriEvent,
  normalizeAccelerator,
  normalizeHudFpsReading,
  normalizeSearchText,
  pickRefreshRate,
  refreshLabel,
  resolutionLabel,
  scaleLabel,
  summarizeProgramUninstall,
  summarizeTempClean,
  summarizeTempPreview,
  unwrapIpcResponse,
  validateHudForm
} from './meuPcScreen.mjs'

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
  assert.equal(
    resolutionLabel({ width: 1280, height: 720, recommended: false }),
    '1280 × 720'
  )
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
  assert.deepEqual(
    summarizeProgramUninstall({ ok: true, name: '', needsReboot: true }, 'App'),
    { tone: 'success', message: 'App desinstalado. Reinicie o PC para concluir.' }
  )
  assert.deepEqual(
    summarizeProgramUninstall(
      { ok: false, name: 'App', needsAdmin: true, error: 'Precisa de admin.' },
      'App'
    ),
    { tone: 'warning', message: 'Precisa de admin.' }
  )
  assert.deepEqual(
    summarizeProgramUninstall({ ok: false, name: 'App', needsAdmin: true }, 'App'),
    { tone: 'warning', message: 'App precisa de permissão de administrador.' }
  )
  assert.deepEqual(
    summarizeProgramUninstall({ ok: false, name: 'App', needsAdmin: false, error: 'Falhou.' }, 'App'),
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
