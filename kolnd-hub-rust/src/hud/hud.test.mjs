// Testes do overlay `hud.html` (sem DOM real): monta os nós esperados no
// fake DOM, executa o script inline e chama `render` com payloads do backend.
// Cobre os 26 itens, categorias, unidades pt-BR, "N/D", estados de FPS e rodapé.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

import { createFakeDocument, createFakeWindow } from '../test/fakeDom.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HTML = readFileSync(join(HERE, 'hud.html'), 'utf8')

const ITEM_KEYS = [
  'fps',
  'frametime',
  'process',
  'cpu.model',
  'cpu.usage',
  'cpu.clock',
  'cpu.temp',
  'cpu.voltage',
  'cpu.power',
  'gpu.model',
  'gpu.usage',
  'gpu.clock',
  'gpu.temp',
  'gpu.power',
  'gpu.vram',
  'gpu.memClock',
  'gpu.fan',
  'ram.usage',
  'ram.percent',
  'ram.clock',
  'ram.voltage',
  'energy.total',
  'energy.cpu',
  'energy.gpu',
  'energy.platform',
  'updated'
]
const DEFAULT_ITEMS = {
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
}
const ALL_CATEGORIES = {
  fps: true,
  cpu: true,
  gpu: true,
  ram: true,
  energy: true,
  footer: true
}

function createHudHarness() {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const byId = new Map()
  const add = (tag, id, className = '') => {
    const node = doc.createElement(tag)
    if (id) {
      node.id = id
      node.setAttribute('id', id)
      byId.set(id, node)
    }
    if (className) node.className = className
    doc.body.append(node)
    return node
  }
  const root = add('main', 'hud')
  add('section', 'hud-fps', 'hud-fps')
  add('div', 'hud-fps-row', 'hud-fps-row')
  add('span', 'hud-fps-value', 'hud-fps-value')
  add('span', 'hud-unit', 'hud-unit')
  add('span', 'hud-frametime', 'hud-frametime')
  add('div', 'hud-fps-meta', 'hud-fps-meta')
  add('span', 'hud-process', 'hud-process')
  add('span', 'hud-reason', 'hud-reason')
  const metricsEl = add('dl', 'hud-metrics', 'hud-metrics')
  const rowPattern = /<div class="hud-row" data-item="([^"]+)" data-category="([^"]+)">[\s\S]*?<dd id="([^"]+)">/g
  let match
  while ((match = rowPattern.exec(HTML))) {
    const [, key, category, ddId] = match
    const row = doc.createElement('div')
    row.className = 'hud-row'
    row.setAttribute('data-item', key)
    row.setAttribute('data-category', category)
    const dd = doc.createElement('dd')
    dd.id = ddId
    dd.setAttribute('id', ddId)
    byId.set(ddId, dd)
    row.append(dd)
    metricsEl.append(row)
  }
  const remainingIds = [
    'hud-cpu-model',
    'hud-cpu-usage',
    'hud-cpu-clock',
    'hud-cpu-temp',
    'hud-cpu-voltage',
    'hud-cpu-power',
    'hud-gpu-model',
    'hud-gpu-usage',
    'hud-gpu-clock',
    'hud-gpu-temp',
    'hud-gpu-power',
    'hud-gpu-vram',
    'hud-gpu-mem-clock',
    'hud-gpu-fan',
    'hud-ram-usage',
    'hud-ram-percent',
    'hud-ram-clock',
    'hud-ram-voltage',
    'hud-energy-total',
    'hud-energy-cpu',
    'hud-energy-gpu',
    'hud-energy-platform'
  ]
  for (const id of remainingIds) {
    if (byId.has(id)) continue
    const dd = doc.createElement('dd')
    dd.id = id
    dd.setAttribute('id', id)
    byId.set(id, dd)
    metricsEl.append(dd)
  }
  add('div', 'hud-updated', 'hud-updated')
  doc.getElementById = (id) => byId.get(id) ?? null
  const script = HTML.slice(HTML.lastIndexOf('<script>') + 8, HTML.lastIndexOf('</script>'))
  vm.runInNewContext(script, {
    window: win,
    document: doc,
    Array,
    Object,
    String,
    Number,
    Math,
    Date,
    Promise,
    isFinite,
    isNaN
  })
  assert.ok(win.__kolndHud && typeof win.__kolndHud.render === 'function')
  return { doc, byId, render: win.__kolndHud.render, root }
}

function fullPayload(overrides = {}) {
  return {
    reading: {
      state: 'live',
      fps: 144,
      frametimeMs: 6.94,
      processName: 'game.exe'
    },
    metrics: {
      cpuUsagePercent: 12.5,
      cpuModel: 'AMD Ryzen 7 5700X',
      cpuClockMhz: 3600,
      cpuTempC: 55,
      cpuVoltageV: 1.1,
      cpuPowerW: null,
      ramUsedPercent: 50,
      ramUsedBytes: 8 * 1024 ** 3,
      ramTotalBytes: 16 * 1024 ** 3,
      ramClockMhz: 3200,
      ramVoltageV: 1.35,
      gpuModel: 'NVIDIA GeForce RTX 5060 Ti',
      gpuUsagePercent: 30,
      gpuClockMhz: 2775,
      gpuTempC: 60,
      gpuPowerW: 120.4,
      gpuVramUsedMb: 2048,
      gpuVramTotalMb: 8192,
      gpuMemClockMhz: 14000,
      gpuFanPercent: 45,
      gpuFanRpm: 1500,
      energyTotalW: null,
      energyCpuW: null,
      energyGpuW: 120.4,
      energyPlatformW: null
    },
    config: {
      scale: 'normal',
      backgroundOpacity: 60,
      items: { ...DEFAULT_ITEMS, ...(overrides.items ?? {}) },
      categories: { ...ALL_CATEGORIES, ...(overrides.categories ?? {}) }
    },
    updatedAt: '2026-12-18T12:34:56.000Z',
    ...overrides
  }
}

function textOf(byId, id) {
  return byId.get(id)?.textContent ?? ''
}

function isHidden(byId, id) {
  return byId.get(id)?.hasAttribute('hidden') === true
}

test('overlay renderiza todas as métricas com unidades pt-BR e N/D honesto', () => {
  const { byId, render } = createHudHarness()
  const payload = fullPayload()
  payload.config.items.updated = true
  render(payload)

  assert.equal(byId.get('hud').getAttribute('data-scale'), 'normal')
  assert.equal(isHidden(byId, 'hud-fps'), false)
  assert.equal(textOf(byId, 'hud-fps-value'), '144')
  assert.equal(isHidden(byId, 'hud-unit'), false)
  assert.equal(textOf(byId, 'hud-frametime'), '6,9 ms')
  assert.equal(textOf(byId, 'hud-process'), 'game.exe')
  assert.equal(isHidden(byId, 'hud-reason'), true)

  assert.equal(textOf(byId, 'hud-cpu-model'), 'AMD Ryzen 7 5700X')
  assert.equal(textOf(byId, 'hud-cpu-usage'), '12,5%')
  assert.equal(textOf(byId, 'hud-cpu-clock'), '3,60 GHz')
  assert.equal(textOf(byId, 'hud-cpu-temp'), '55,0 °C')
  assert.equal(textOf(byId, 'hud-cpu-voltage'), '1,10 V')
  // Sem medição real de potência da CPU → N/D com destaque visual.
  assert.equal(textOf(byId, 'hud-cpu-power'), 'N/D')
  assert.ok(byId.get('hud-cpu-power').classList.contains('hud-nd'))

  assert.equal(textOf(byId, 'hud-gpu-model'), 'NVIDIA GeForce RTX 5060 Ti')
  assert.equal(textOf(byId, 'hud-gpu-usage'), '30%')
  assert.equal(textOf(byId, 'hud-gpu-clock'), '2775 MHz')
  assert.equal(textOf(byId, 'hud-gpu-temp'), '60,0 °C')
  assert.equal(textOf(byId, 'hud-gpu-power'), '120,4 W')
  assert.equal(textOf(byId, 'hud-gpu-vram'), '2,0/8,0 GB')
  assert.equal(textOf(byId, 'hud-gpu-mem-clock'), '14000 MHz')
  assert.equal(textOf(byId, 'hud-gpu-fan'), '1.500 RPM')

  assert.equal(textOf(byId, 'hud-ram-usage'), '8,0/16,0 GB')
  assert.equal(textOf(byId, 'hud-ram-percent'), '50,0%')
  assert.equal(textOf(byId, 'hud-ram-clock'), '3200 MHz')
  assert.equal(textOf(byId, 'hud-ram-voltage'), '1,35 V')

  assert.equal(textOf(byId, 'hud-energy-total'), 'N/D')
  assert.equal(textOf(byId, 'hud-energy-cpu'), 'N/D')
  assert.equal(textOf(byId, 'hud-energy-gpu'), '120,4 W')
  assert.equal(textOf(byId, 'hud-energy-platform'), 'N/D')

  assert.equal(isHidden(byId, 'hud-updated'), false)
  assert.match(textOf(byId, 'hud-updated'), /^Atualizado às /)
  assert.equal(textOf(byId, 'hud-updated').includes('N/D'), false)
})

test('overlay oculta itens e categorias desligados sem perder o estado dos itens', () => {
  const { byId, render } = createHudHarness()
  const items = { ...DEFAULT_ITEMS }
  items.updated = true
  items['cpu.power'] = false
  render(fullPayload({ items }))

  // Acessa as linhas pelo fake DOM via id do dd → parentNode é a row.
  const rowHidden = (ddId) => byId.get(ddId).parentNode.hasAttribute('hidden')

  assert.equal(rowHidden('hud-cpu-power'), true)
  assert.equal(rowHidden('hud-cpu-usage'), false)
  assert.equal(byId.get('hud-updated').hasAttribute('hidden'), false)

  // Categoria CPU desligada: TODAS as linhas CPU ocultas, demais visíveis.
  const cpuOff = fullPayload({
    items,
    categories: { ...ALL_CATEGORIES, cpu: false }
  })
  render(cpuOff)
  for (const id of [
    'hud-cpu-model',
    'hud-cpu-usage',
    'hud-cpu-clock',
    'hud-cpu-temp',
    'hud-cpu-voltage',
    'hud-cpu-power'
  ]) {
    assert.equal(rowHidden(id), true, `${id} deveria estar oculto`)
  }
  assert.equal(rowHidden('hud-gpu-usage'), false)
  assert.equal(rowHidden('hud-ram-usage'), false)

  // FPS é obrigatório: mesmo payload tentando desligar categoria/item mantém
  // a faixa de FPS visível; os demais itens seguem configuráveis.
  render(
    fullPayload({
      items: { ...items, fps: false, frametime: false },
      categories: { ...ALL_CATEGORIES, fps: false }
    })
  )
  assert.equal(isHidden(byId, 'hud-fps'), false)
  assert.equal(isHidden(byId, 'hud-fps-value'), false)
  assert.equal(isHidden(byId, 'hud-frametime'), true)
  assert.equal(textOf(byId, 'hud-process'), 'game.exe')

  // Rodapé: item ligado mas categoria desligada → oculto; vice-versa também.
  render(fullPayload({ items, categories: { ...ALL_CATEGORIES, footer: false } }))
  assert.equal(isHidden(byId, 'hud-updated'), true)
  render(
    fullPayload({
      items: { ...items, updated: false },
      categories: ALL_CATEGORIES
    })
  )
  assert.equal(isHidden(byId, 'hud-updated'), true)

  // Categoria ENERGIA desligada oculta suas linhas.
  render(fullPayload({ items, categories: { ...ALL_CATEGORIES, energy: false } }))
  for (const id of [
    'hud-energy-total',
    'hud-energy-cpu',
    'hud-energy-gpu',
    'hud-energy-platform'
  ]) {
    assert.equal(rowHidden(id), true, `${id} deveria estar oculto`)
  }

  // Nenhuma métrica visível → dl inteira oculta (sem espaço vazio).
  const allOff = { ...DEFAULT_ITEMS }
  for (const key of Object.keys(allOff)) allOff[key] = false
  render(fullPayload({ items: allOff }))
  assert.equal(isHidden(byId, 'hud-metrics'), true)
  // FPS é obrigatório: a faixa continua visível mesmo com tudo desligado.
  assert.equal(isHidden(byId, 'hud-fps'), false)
  assert.equal(isHidden(byId, 'hud-fps-value'), false)
  assert.equal(isHidden(byId, 'hud-frametime'), true)
  assert.equal(isHidden(byId, 'hud-updated'), true)
})

test('overlay mantém estado neutro do FPS e formata ausências como N/D', () => {
  const { byId, render } = createHudHarness()
  render({
    reading: { state: 'no-target', reason: 'self-focus' },
    metrics: {},
    config: { items: { ...DEFAULT_ITEMS }, categories: { ...ALL_CATEGORIES } },
    updatedAt: 'nao-e-data'
  })
  assert.equal(isHidden(byId, 'hud-fps'), false)
  assert.equal(textOf(byId, 'hud-fps-value'), '—')
  assert.equal(isHidden(byId, 'hud-unit'), true)
  assert.equal(textOf(byId, 'hud-frametime'), '— ms')
  assert.equal(textOf(byId, 'hud-process'), 'FPS do app em foco')
  assert.equal(textOf(byId, 'hud-reason'), 'Abra o jogo e use o atalho')
  assert.equal(isHidden(byId, 'hud-reason'), false)
  // Itens padrão ligados sem métricas → N/D em todas as linhas visíveis.
  assert.equal(textOf(byId, 'hud-cpu-model'), 'N/D')
  assert.equal(textOf(byId, 'hud-cpu-usage'), 'N/D')
  assert.equal(textOf(byId, 'hud-gpu-vram'), 'N/D')
  assert.equal(textOf(byId, 'hud-ram-usage'), 'N/D')
  assert.equal(textOf(byId, 'hud-energy-total'), 'N/D')
  assert.equal(textOf(byId, 'hud-gpu-usage'), 'N/D')
  assert.equal(isHidden(byId, 'hud-metrics'), false)
  assert.equal(textOf(byId, 'hud-updated'), 'Atualizado às N/D')

  // Ventoinha cai para percentual quando não há RPM.
  render(
    fullPayload({
      metrics: {
        ...fullPayload().metrics,
        gpuFanRpm: null,
        gpuFanPercent: 45
      }
    })
  )
  assert.equal(textOf(byId, 'hud-gpu-fan'), '45%')

  // FPS desligado no payload é forçado de volta para ligado.
  render(
    fullPayload({
      items: { ...DEFAULT_ITEMS, fps: false },
      categories: ALL_CATEGORIES
    })
  )
  assert.equal(isHidden(byId, 'hud-fps-value'), false)
  assert.equal(isHidden(byId, 'hud-unit'), false)
  assert.equal(textOf(byId, 'hud-fps-value'), '144')
  assert.equal(textOf(byId, 'hud-frametime'), '6,9 ms')
  assert.equal(textOf(byId, 'hud-process'), 'game.exe')

  // Só processo ligado: FPS continua visível (obrigatório) e frametime oculto.
  render(
    fullPayload({
      items: { ...DEFAULT_ITEMS, fps: false, frametime: false, process: true },
      categories: ALL_CATEGORIES
    })
  )
  assert.equal(isHidden(byId, 'hud-fps-row'), false)
  assert.equal(isHidden(byId, 'hud-fps-value'), false)
  assert.equal(isHidden(byId, 'hud-frametime'), true)
  assert.equal(isHidden(byId, 'hud-fps-meta'), false)
  assert.equal(textOf(byId, 'hud-process'), 'game.exe')
})

test('overlay cobre todas as 26 chaves e aceita payload inválido sem quebrar', () => {
  const { doc, byId, render } = createHudHarness()
  assert.equal(ITEM_KEYS.length, 26)
  const rowKeys = new Set(
    doc
      .querySelectorAll('.hud-row')
      .map((node) => node.getAttribute('data-item'))
  )
  const metricKeys = ITEM_KEYS.filter(
    (key) => !['fps', 'frametime', 'process', 'updated'].includes(key)
  )
  assert.deepEqual([...rowKeys].sort(), metricKeys.sort())
  assert.equal(HTML.includes("'cpu.clock'"), true)
  assert.equal(HTML.includes("'gpu.memClock'"), true)
  assert.equal(HTML.includes("'ram.voltage'"), true)
  assert.equal(HTML.includes("'energy.platform'"), true)
  render(null)
  render(undefined)
  render({})
  // Sem config, usa defaults do backend (categorias ligadas) e N/D.
  render({ config: {}, reading: {}, metrics: {} })
  assert.equal(textOf(byId, 'hud-cpu-usage'), 'N/D')
  assert.equal(isHidden(byId, 'hud-metrics'), false)
})
