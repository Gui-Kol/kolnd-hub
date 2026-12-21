// Tela Meu PC do Kolnd Hub (Task 13).
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–12), consumindo os
// componentes base (Button, Modal, Toast, ErrorState) e os tokens do tema.
// O backend Rust expõe os comandos `system_*` (IPC validado e assíncrono);
// esta tela apenas normaliza o que recebe, exibe e dispara ações explícitas.
//
// Nenhum dado do PC sai da máquina: tudo é local, sem telemetria e sem
// requisições externas. O motor PresentMon nunca é baixado em runtime.

import { createButton } from '../../components/button.mjs'
import { createModal } from '../../components/modal.mjs'
import { createSearchInput } from '../../components/searchInput.mjs'
import { createToast, createToastRegion } from '../../components/toast.mjs'
import { createErrorState } from '../../components/errorState.mjs'

export const MEU_PC_CLASS = 'kolnd-meu-pc'
export const MAX_PROGRAMS_RENDER = 300
export const MAX_TEMP_FILES_RENDER = 80
export const MAX_HEALTH_SAMPLES_RENDER = 30
export const RAM_AUTO_MIN_MINUTES = 1
export const RAM_AUTO_MAX_MINUTES = 60
export const RAM_AUTO_DEFAULT_MINUTES = 10
export const RAM_AUTO_STATES = Object.freeze(['disabled', 'scheduled', 'running'])

export const IMPORTANCE_LEVELS = Object.freeze(['critico', 'recomendado', 'opcional', 'inutil'])
export const IMPORTANCE_LABELS = Object.freeze({
  critico: 'Crítico',
  recomendado: 'Recomendado',
  opcional: 'Opcional',
  inutil: 'Inútil'
})

export const TABS = Object.freeze([
  Object.freeze({ id: 'startup', label: 'Início' }),
  Object.freeze({ id: 'video', label: 'Vídeo e energia' }),
  Object.freeze({ id: 'winget', label: 'Atualizações' }),
  Object.freeze({ id: 'network', label: 'Rede' }),
  Object.freeze({ id: 'temp', label: 'Limpeza' }),
  Object.freeze({ id: 'programs', label: 'Programas' }),
  Object.freeze({ id: 'health', label: 'Saúde' }),
  Object.freeze({ id: 'ram', label: 'Memória' }),
  Object.freeze({ id: 'benchmark', label: 'Benchmark' }),
  Object.freeze({ id: 'monitor', label: 'Monitor' }),
  Object.freeze({ id: 'hud', label: 'HUD FPS' })
])

export const HUD_SCALES = Object.freeze(['compacta', 'normal', 'grande'])
export const HUD_SCALE_LABELS = Object.freeze({
  compacta: 'Compacta',
  normal: 'Normal',
  grande: 'Grande'
})
export const HUD_DEFAULT_SHORTCUT = 'Shift+Insert'
export const HUD_WIDTH_MIN = 180
export const HUD_WIDTH_MAX = 560
export const HUD_WIDTH_STEP = 10
export const HUD_DEFAULT_WIDTH = 300
export const HUD_OPACITY_MIN = 0
export const HUD_OPACITY_MAX = 100
export const HUD_OPACITY_STEP = 5
export const HUD_DEFAULT_BACKGROUND_OPACITY = 60
export const HUD_WIDTH_PRESETS = Object.freeze([
  Object.freeze({ id: 'compacta', label: 'Compacta', width: 180 }),
  Object.freeze({ id: 'normal', label: 'Normal', width: 300 }),
  Object.freeze({ id: 'grande', label: 'Grande', width: 560 })
])
export const MIN_SHUTDOWN_MINUTES = 1
export const MAX_SHUTDOWN_MINUTES = 1440

/** Dica do FPS obrigatório (categoria e item ficam sempre ligados). */
export const HUD_FPS_LOCK_HINT = 'Sempre ativo ao iniciar a sobreposição'

/**
 * Categorias do HUD, na ordem dos cartões: linha superior FPS | CPU | GPU;
 * linha inferior RAM | ENERGIA | RODAPÉ. O interruptor principal de cada
 * categoria (persistido em `hud.categories`) oculta o grupo inteiro no overlay
 * sem apagar as preferências individuais de `hud.items`.
 */
export const HUD_CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'fps',
    label: 'FPS',
    description: `${HUD_FPS_LOCK_HINT} (frametime e processo configuráveis)`
  }),
  Object.freeze({
    id: 'cpu',
    label: 'CPU',
    description: 'Modelo, uso, clock, temperatura, Vcore e potência'
  }),
  Object.freeze({
    id: 'gpu',
    label: 'GPU',
    description:
      'Modelo, uso, clock, temperatura, potência, VRAM, clock da VRAM e ventoinha'
  }),
  Object.freeze({
    id: 'ram',
    label: 'RAM',
    description: 'Uso em GB, ocupação, clock e tensão'
  }),
  Object.freeze({
    id: 'energy',
    label: 'Energia',
    description: 'Consumo total, da CPU, da GPU e da plataforma'
  }),
  Object.freeze({
    id: 'footer',
    label: 'Rodapé',
    description: 'Hora da última atualização das métricas'
  })
])
export const HUD_CATEGORY_IDS = Object.freeze(HUD_CATEGORIES.map((category) => category.id))
export const HUD_DEFAULT_CATEGORIES = Object.freeze({
  fps: true,
  cpu: true,
  gpu: true,
  ram: true,
  energy: true,
  footer: true
})

/** Itens que o overlay HUD sabe exibir (todas as 26 chaves de `hud.items`). */
export const HUD_ITEM_TOGGLES = Object.freeze([
  Object.freeze({ key: 'fps', category: 'fps', label: 'FPS', description: HUD_FPS_LOCK_HINT }),
  Object.freeze({ key: 'frametime', category: 'fps', label: 'Frametime', description: 'Tempo de cada quadro (ms)' }),
  Object.freeze({ key: 'process', category: 'fps', label: 'Processo ativo', description: 'Jogo ou app em primeiro plano' }),
  Object.freeze({ key: 'cpu.model', category: 'cpu', label: 'Modelo da CPU', description: 'Nome do processador' }),
  Object.freeze({ key: 'cpu.usage', category: 'cpu', label: 'Uso de CPU', description: 'Percentual de uso da CPU' }),
  Object.freeze({ key: 'cpu.clock', category: 'cpu', label: 'Clock da CPU', description: 'Frequência reportada em MHz/GHz' }),
  Object.freeze({ key: 'cpu.temp', category: 'cpu', label: 'Temperatura da CPU', description: 'Temperatura aproximada via ACPI (°C)' }),
  Object.freeze({ key: 'cpu.voltage', category: 'cpu', label: 'Vcore', description: 'Tensão da CPU (V)' }),
  Object.freeze({ key: 'cpu.power', category: 'cpu', label: 'Potência da CPU', description: 'Consumo da CPU (W); N/D sem medição real' }),
  Object.freeze({ key: 'gpu.model', category: 'gpu', label: 'Modelo da GPU', description: 'Nome da placa de vídeo' }),
  Object.freeze({ key: 'gpu.usage', category: 'gpu', label: 'Uso da GPU', description: 'Percentual de uso da GPU' }),
  Object.freeze({ key: 'gpu.clock', category: 'gpu', label: 'Clock da GPU', description: 'Clock gráfico atual (MHz)' }),
  Object.freeze({ key: 'gpu.temp', category: 'gpu', label: 'Temperatura da GPU', description: 'Temperatura da GPU (°C)' }),
  Object.freeze({ key: 'gpu.power', category: 'gpu', label: 'Potência da GPU', description: 'Consumo da GPU (W)' }),
  Object.freeze({ key: 'gpu.vram', category: 'gpu', label: 'VRAM', description: 'Memória de vídeo usada e total (MB/GB)' }),
  Object.freeze({ key: 'gpu.memClock', category: 'gpu', label: 'Clock da VRAM', description: 'Clock da memória de vídeo (MHz)' }),
  Object.freeze({ key: 'gpu.fan', category: 'gpu', label: 'Ventoinha', description: 'Rotação (RPM) ou percentual (%)' }),
  Object.freeze({ key: 'ram.usage', category: 'ram', label: 'Uso de RAM', description: 'Memória usada em GB' }),
  Object.freeze({ key: 'ram.percent', category: 'ram', label: 'Ocupação da RAM', description: 'Percentual de RAM em uso' }),
  Object.freeze({ key: 'ram.clock', category: 'ram', label: 'Clock da RAM', description: 'Frequência da memória (MHz)' }),
  Object.freeze({ key: 'ram.voltage', category: 'ram', label: 'Tensão da RAM', description: 'Tensão da memória (V)' }),
  Object.freeze({ key: 'energy.total', category: 'energy', label: 'Consumo total', description: 'Soma das parcelas reais (W)' }),
  Object.freeze({ key: 'energy.cpu', category: 'energy', label: 'Consumo da CPU', description: 'Consumo real da CPU (W)' }),
  Object.freeze({ key: 'energy.gpu', category: 'energy', label: 'Consumo da GPU', description: 'Consumo real da GPU (W)' }),
  Object.freeze({ key: 'energy.platform', category: 'energy', label: 'Consumo da plataforma', description: 'Consumo real da plataforma (W)' }),
  Object.freeze({ key: 'updated', category: 'footer', label: 'Hora da atualização', description: 'Instante da última leitura' })
])
export const HUD_DEFAULT_ITEMS = Object.freeze({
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
})

export const HUD_FPS_STATES = Object.freeze([
  'live',
  'warming',
  'no-target',
  'no-presents',
  'unavailable',
  'outdated',
  'not-activated'
])
export const HUD_FPS_REASONS = Object.freeze([
  'self-focus',
  'foreground-ignored',
  'no-foreground',
  'no-presents',
  'stale',
  'engine-missing',
  'outdated',
  'not-activated',
  'warming'
])
export const HUD_FPS_REASON_LABELS = Object.freeze({
  'self-focus': 'O próprio Hub está em primeiro plano',
  'foreground-ignored': 'O processo em primeiro plano foi ignorado',
  'no-foreground': 'Nenhum jogo em primeiro plano',
  'no-presents': 'Sem quadros capturados',
  stale: 'Leitura de FPS desatualizada',
  'engine-missing': 'Motor PresentMon embarcado não encontrado',
  outdated: 'Captura de FPS desatualizada',
  'not-activated': 'Captura de FPS não ativada',
  warming: 'Aquecendo a captura de FPS'
})
export const FPS_MAX_FPS = 1000
export const FPS_MAX_FRAMETIME_MS = 1000
export const FPS_MAX_PROCESS_NAME_LENGTH = 260

// ── Lógica pura (testada em `meuPcScreen.test.mjs`) ───────────────────────

/** Normaliza texto para busca/filtros: minúsculas, sem acentos e sem espaços nas pontas. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function numberOrZero(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

function formatDecimal(value, digits) {
  const fixed = Number(value).toFixed(digits)
  return digits > 0 ? fixed.replace('.', ',') : fixed
}

/** Tamanho em bytes legível em pt-BR (base 1024, até TB). */
export function formatBytes(bytes) {
  const value = numberOrZero(bytes)
  if (value < 1024) return `${Math.round(value)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let scaled = value / 1024
  let unitIndex = 0
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024
    unitIndex += 1
  }
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
  return `${formatDecimal(scaled, digits)} ${units[unitIndex]}`
}

/** Percentual formatado (0–100), ou `—` quando ausente/ inválido. */
export function formatPercent(value, digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${formatDecimal(Math.min(100, Math.max(0, value)), digits)}%`
}

/** Número inteiro com separador de milhar pt-BR. */
export function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  const rounded = Math.round(value)
  const text = String(rounded)
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    if (index > 0 && (text.length - index) % 3 === 0) out += '.'
    out += text[index]
  }
  return out
}

/** Rótulo pt-BR do nível de importância da inicialização. */
export function importanceLabel(value) {
  return IMPORTANCE_LABELS[value] ?? 'Recomendado'
}

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!response || typeof response !== 'object') {
    throw new Error('Resposta inválida do aplicativo.')
  }
  if (response.success !== true) {
    const message =
      typeof response.error?.message === 'string' && response.error.message.trim()
        ? response.error.message
        : 'Não foi possível concluir a ação.'
    throw new Error(message)
  }
  return response.data
}

/** Resolve o `invoke` do Tauri 2 (com ou sem `withGlobalTauri`). */
export function createTauriInvoke(win) {
  const globalTauri = win?.__TAURI__
  if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
    return (command, args) => globalTauri.core.invoke(command, args)
  }
  const internals = win?.__TAURI_INTERNALS__
  if (internals && typeof internals.invoke === 'function') {
    return (command, args) => internals.invoke(command, args)
  }
  return null
}

/** Inscreve em um evento Tauri 2 quando disponível; devolve função de cancelar ou `null`. */
export function listenTauriEvent(win, name, handler) {
  const listen = win?.__TAURI__?.event?.listen
  if (typeof listen !== 'function') return null
  let unlisten = null
  let cancelled = false
  try {
    const pending = listen.call(win.__TAURI__.event, name, handler)
    if (pending && typeof pending.then === 'function') {
      pending
        .then((fn) => {
          if (typeof fn !== 'function') return
          if (cancelled) fn()
          else unlisten = fn
        })
        .catch(() => {})
    } else if (typeof pending === 'function') {
      unlisten = pending
    }
  } catch {
    return null
  }
  return () => {
    cancelled = true
    if (typeof unlisten === 'function') {
      try {
        unlisten()
      } catch {
        // best-effort
      }
      unlisten = null
    }
  }
}

/** Resumo em pt-BR da pré-visualização de limpeza de temporários. */
export function summarizeTempPreview(preview) {
  if (!preview || typeof preview !== 'object') return 'Não foi possível ler as pastas temporárias.'
  if (preview.error) return String(preview.error)
  const files = Number(preview.totalFiles) || 0
  const bytes = Number(preview.totalBytes) || 0
  if (files === 0) return 'Nenhum arquivo temporário com mais de 24 h para remover.'
  const suffix = preview.truncated ? ' (lista parcial)' : ''
  return `${files === 1 ? '1 arquivo antigo' : `${formatNumber(files)} arquivos antigos`} (${formatBytes(bytes)}) podem ser removidos${suffix}.`
}

/** Resumo em pt-BR do resultado da limpeza de temporários. */
export function summarizeTempClean(result) {
  if (!result || typeof result !== 'object') return 'A limpeza não retornou resultado.'
  if (!result.ok) return String(result.error || 'Não foi possível concluir a limpeza.')
  const removed = Number(result.filesRemoved) || 0
  const freed = Number(result.bytesFreed) || 0
  const skipped = Number(result.skippedLocked) || 0
  let text =
    removed === 0
      ? 'Nenhum arquivo temporário foi removido.'
      : `${removed === 1 ? '1 arquivo removido' : `${formatNumber(removed)} arquivos removidos`} (${formatBytes(freed)} liberados).`
  if (skipped > 0)
    text += ` ${skipped === 1 ? '1 item em uso foi ignorado' : `${skipped} itens em uso foram ignorados`}.`
  return text
}

/** Resumo em pt-BR do resultado da listagem do winget. */
export function describeWingetList(result) {
  if (!result || typeof result !== 'object') return 'Não foi possível consultar o winget.'
  if (result.wingetMissing) return 'O winget não está instalado neste PC.'
  if (!result.ok) return String(result.error || 'Não foi possível consultar o winget.')
  const items = Array.isArray(result.items) ? result.items : []
  const suffix = result.fromCache ? ' (do cache de 10 min)' : ''
  if (items.length === 0) return `Nenhuma atualização disponível${suffix}.`
  return `${items.length === 1 ? '1 atualização disponível' : `${items.length} atualizações disponíveis`}${suffix}.`
}

/** Contador pt-BR de itens selecionados na aba Atualizações. */
export function describeWingetSelection(count) {
  const number = Number(count)
  const total = Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
  return total === 1 ? '1 item selecionado' : `${total} itens selecionados`
}

/** Resumo em pt-BR do resultado de otimização de memória. */
export function describeRamOptimize(result) {
  if (!result || typeof result !== 'object') return 'A otimização não retornou resultado.'
  if (result.cancelled) return String(result.error || 'A permissão de administrador foi cancelada.')
  if (!result.ok) return String(result.error || 'Não foi possível otimizar a memória agora.')
  const freed = formatBytes(result.freedBytes)
  if (result.mode === 'purge') return `Memória standby limpa: ${freed} liberados.`
  const count = Number(result.trimmedProcesses) || 0
  const processes =
    count === 0 ? 'nenhum processo elegível' : count === 1 ? '1 processo' : `${count} processos`
  return `Working sets liberados (${processes}): ${freed} disponíveis.`
}

/** Filtra programas instalados por nome, fabricante ou versão. */
export function filterPrograms(programs, query) {
  const list = Array.isArray(programs) ? programs : []
  const needle = normalizeSearchText(query)
  if (!needle) return list.slice()
  return list.filter((program) => {
    if (!program || typeof program !== 'object') return false
    const haystack = normalizeSearchText(
      [program.name, program.publisher, program.version].filter(Boolean).join(' ')
    )
    return haystack.includes(needle)
  })
}

/** Rótulo de resolução no padrão das Configurações do Windows. */
export function resolutionLabel(resolution) {
  const base = `${resolution?.width ?? '?'} × ${resolution?.height ?? '?'}`
  return resolution?.recommended ? `${base} (Recomendado)` : base
}

/** Rótulo de taxa de atualização (`165 Hz (Recomendado)` / `60 Hz`). */
export function refreshLabel(hz, recommendedHz) {
  return hz === recommendedHz ? `${hz} Hz (Recomendado)` : `${hz} Hz`
}

/** Rótulo de escala (`100% (Recomendado)` / `125%`). */
export function scaleLabel(percent, recommended) {
  return percent === recommended ? `${percent}% (Recomendado)` : `${percent}%`
}

/** `1. DELL U2720Q` — índice na ordem devolvida pelo backend. */
export function displayLabel(display, index) {
  return `${index + 1}. ${display?.name || 'Monitor'}`
}

/** Taxa a aplicar ao trocar de resolução (preserva a atual; senão a maior). */
export function pickRefreshRate(resolution, preferredHz) {
  const rates = Array.isArray(resolution?.refreshRates) ? resolution.refreshRates : []
  if (rates.length === 0) return 0
  if (Number.isInteger(preferredHz) && rates.includes(preferredHz)) return preferredHz
  return Math.max(...rates)
}

/** Resumo em pt-BR do resultado da desinstalação de um programa. */
export function summarizeProgramUninstall(result, fallbackName) {
  const name =
    (result && typeof result.name === 'string' && result.name.trim()) || fallbackName || 'Programa'
  if (!result || typeof result !== 'object') {
    return { tone: 'error', message: `Não foi possível desinstalar ${name}.` }
  }
  if (result.ok) {
    return {
      tone: 'success',
      message: `${name} desinstalado.${result.needsReboot ? ' Reinicie o PC para concluir.' : ''}`
    }
  }
  if (result.needsAdmin) {
    return {
      tone: 'warning',
      message: result.error || `${name} precisa de permissão de administrador.`
    }
  }
  return {
    tone: 'error',
    message: result.error || `Não foi possível desinstalar ${name}.`
  }
}

/**
 * Normaliza a leitura de FPS do HUD (mesmo contrato de `shared/fps.ts`).
 * `null` para entrada inválida; em `live` fps/frametime/nome precisam ser
 * plausíveis; nos demais estados os números são descartados.
 */
export function normalizeHudFpsReading(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (!HUD_FPS_STATES.includes(input.state)) return null
  if (input.state === 'live') {
    const fps = input.fps
    const frametime = input.frametimeMs
    if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0 || fps > FPS_MAX_FPS)
      return null
    if (
      typeof frametime !== 'number' ||
      !Number.isFinite(frametime) ||
      frametime <= 0 ||
      frametime > FPS_MAX_FRAMETIME_MS
    ) {
      return null
    }
    if (typeof input.processName !== 'string') return null
    const name = input.processName.trim()
    if (!name || name.length > FPS_MAX_PROCESS_NAME_LENGTH) return null
    return { state: 'live', fps, frametimeMs: frametime, processName: name }
  }
  const reading = { state: input.state, fps: null, frametimeMs: null, processName: null }
  if (HUD_FPS_REASONS.includes(input.reason)) reading.reason = input.reason
  return reading
}

/** Texto de exibição da faixa de FPS: só `live` mostra número; resto é `—` + motivo. */
export function formatFpsReading(input) {
  const reading = normalizeHudFpsReading(input)
  if (!reading) {
    return { live: false, value: '—', detail: 'Leitura de FPS indisponível', reason: null }
  }
  if (reading.state === 'live') {
    const fps = Math.round(reading.fps)
    return {
      live: true,
      value: `${fps} FPS`,
      detail: `${formatDecimal(reading.frametimeMs, 1)} ms • ${reading.processName}`,
      reason: null
    }
  }
  const reason = reading.reason ?? null
  return {
    live: false,
    value: '—',
    detail: HUD_FPS_REASON_LABELS[reason] ?? 'Captura de FPS indisponível',
    reason
  }
}

const MODIFIER_ALIASES = Object.freeze({
  control: 'Control',
  ctrl: 'Control',
  commandorcontrol: 'Control',
  cmdorctrl: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Super',
  command: 'Super',
  cmd: 'Super'
})
const MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Super']
const MODIFIER_LABELS = Object.freeze({ Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Super: 'Win' })
const NAMED_KEYS = Object.freeze({
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Esc',
  esc: 'Esc',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  printscreen: 'PrintScreen',
  pause: 'Pause'
})

function normalizeShortcutKey(value) {
  if (value === ' ') return 'Space'
  const part = String(value ?? '').trim()
  if (!part) return null
  if (/^[a-z]$/i.test(part)) return part.toUpperCase()
  if (/^[0-9]$/.test(part)) return part
  const match = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(part)
  if (match) return `F${match[1]}`
  return NAMED_KEYS[part.toLowerCase()] ?? null
}

/** Valida/normaliza um accelerator no formato canônico (mesma regra do backend). */
export function normalizeAccelerator(input) {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > 64) return null
  const parts = trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length < 2 || parts.length > MODIFIER_ORDER.length + 1) return null
  const modifiers = new Set()
  let key = null
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      if (modifiers.has(modifier)) return null
      modifiers.add(modifier)
      continue
    }
    if (key !== null) return null
    key = normalizeShortcutKey(part)
    if (!key) return null
  }
  if (!key || modifiers.size === 0) return null
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier))
  return [...ordered, key].join('+')
}

/** Converte um `keydown` em accelerator; teclas isoladas/sem modificador → `null`. */
export function acceleratorFromKeyEvent(event) {
  const key = normalizeShortcutKey(event?.key)
  if (!key) return null
  const modifiers = []
  if (event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey) modifiers.push('Super')
  if (modifiers.length === 0) return null
  return [...modifiers, key].join('+')
}

/** Rótulo legível do atalho (`Control+Alt+M` → `Ctrl + Alt + M`). */
export function formatAcceleratorLabel(accelerator) {
  const normalized = normalizeAccelerator(accelerator)
  if (!normalized) return String(accelerator ?? '')
  return normalized
    .split('+')
    .map((part) => MODIFIER_LABELS[part] ?? part)
    .join(' + ')
}

/** Normaliza a visibilidade dos itens do HUD (nunca confia no IPC/store). */
export function normalizeHudItems(input) {
  const out = { ...HUD_DEFAULT_ITEMS }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of Object.keys(out)) {
      if (typeof input[key] === 'boolean') out[key] = input[key]
    }
  }
  // FPS é obrigatório na sobreposição; demais itens continuam configuráveis.
  out.fps = true
  return out
}

/** Normaliza as categorias do HUD (ausente/inválido → todas ligadas). */
export function normalizeHudCategories(input) {
  const out = { ...HUD_DEFAULT_CATEGORIES }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of Object.keys(out)) {
      if (typeof input[key] === 'boolean') out[key] = input[key]
    }
  }
  // A categoria FPS é sempre ativa junto com o item `fps`.
  out.fps = true
  return out
}

/** Item efetivamente exibido no overlay: categoria ligada E item ligado. */
export function effectiveHudItem(items, categories, key) {
  const toggle = HUD_ITEM_TOGGLES.find((entry) => entry.key === key)
  if (!toggle) return false
  return (
    normalizeHudCategories(categories)[toggle.category] === true &&
    normalizeHudItems(items)[key] === true
  )
}

export const REDE_DNS_MAX_SERVERS = 4

/** IPv4 estrito: quatro octetos 0–255, sem espaços/prefixo IPv6 (espelha o backend). */
export function isValidRedeDnsIpv4(value) {
  if (typeof value !== 'string') return false
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false
  return value.split('.').every((part) => {
    const octet = Number(part)
    return Number.isInteger(octet) && octet >= 0 && octet <= 255
  })
}

/** Interpreta o texto do campo (vírgula/espaço/ponto e vírgula) em 1–4 IPv4. */
export function parseRedeDnsServersInput(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) {
    return { servers: [], error: 'Informe ao menos um servidor DNS IPv4.' }
  }
  const parts = text.split(/[\s,;]+/).filter((part) => part.length > 0)
  const servers = []
  for (const part of parts) {
    if (!isValidRedeDnsIpv4(part)) {
      return {
        servers: [],
        error: 'Informe apenas endereços IPv4 válidos (ex.: 1.1.1.1, 1.0.0.1).'
      }
    }
    if (!servers.includes(part)) servers.push(part)
  }
  if (servers.length > REDE_DNS_MAX_SERVERS) {
    return { servers: [], error: `Use no máximo ${REDE_DNS_MAX_SERVERS} servidores DNS.` }
  }
  return { servers, error: null }
}

export function normalizeRedeDnsBackup(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const adapterIndex =
    Number.isInteger(raw.adapterIndex) && raw.adapterIndex >= 0 && raw.adapterIndex <= 100000
      ? raw.adapterIndex
      : null
  const at =
    typeof raw.at === 'string' && raw.at.trim() && !Number.isNaN(Date.parse(raw.at))
      ? raw.at.trim().slice(0, 40)
      : null
  if (adapterIndex === null || !at || !Array.isArray(raw.servers)) return null
  const servers = []
  for (const item of raw.servers) {
    if (!isValidRedeDnsIpv4(item)) return null
    if (!servers.includes(item)) servers.push(item)
  }
  if (servers.length > REDE_DNS_MAX_SERVERS) return null
  const adapterAlias =
    typeof raw.adapterAlias === 'string' && raw.adapterAlias.trim()
      ? raw.adapterAlias.trim().slice(0, 160)
      : `Adaptador ${adapterIndex}`
  return { adapterIndex, adapterAlias, servers, at }
}

function normalizeRedeDnsAdapter(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const index =
    Number.isInteger(raw.index) && raw.index >= 0 && raw.index <= 100000 ? raw.index : null
  if (index === null) return null
  const enderecos = []
  for (const item of Array.isArray(raw.enderecos) ? raw.enderecos : []) {
    if (isValidRedeDnsIpv4(item) && !enderecos.includes(item)) enderecos.push(item)
  }
  return {
    index,
    alias:
      typeof raw.alias === 'string' && raw.alias.trim()
        ? raw.alias.trim().slice(0, 160)
        : `Adaptador ${index}`,
    descricao: typeof raw.descricao === 'string' ? raw.descricao.trim().slice(0, 160) : '',
    enderecos: enderecos.slice(0, REDE_DNS_MAX_SERVERS),
    virtual: raw.virtual === true,
    motivoIgnorado:
      typeof raw.motivoIgnorado === 'string' ? raw.motivoIgnorado.trim().slice(0, 240) : ''
  }
}

/** Revalida o retorno de `rede_dns_status`. */
export function normalizeRedeDnsStatus(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return {
    supported: raw.supported !== false,
    at: typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim().slice(0, 40) : null,
    adapters: (Array.isArray(raw.adapters) ? raw.adapters : [])
      .map(normalizeRedeDnsAdapter)
      .filter(Boolean),
    backup: normalizeRedeDnsBackup(raw.backup),
    error: typeof raw.error === 'string' && raw.error.trim() ? raw.error.trim().slice(0, 240) : null
  }
}

function nonNegativeNumberOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

function normalizeRedeDnsResultado(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 40) : null
  if (!id) return null
  const servidores = []
  for (const item of Array.isArray(raw.servidores) ? raw.servidores : []) {
    if (isValidRedeDnsIpv4(item) && !servidores.includes(item)) servidores.push(item)
  }
  const sucesso =
    typeof raw.sucesso === 'number' && Number.isFinite(raw.sucesso)
      ? Math.min(1, Math.max(0, raw.sucesso))
      : 0
  return {
    id,
    nome: typeof raw.nome === 'string' && raw.nome.trim() ? raw.nome.trim().slice(0, 80) : id,
    servidores: servidores.slice(0, REDE_DNS_MAX_SERVERS),
    medianaMs: nonNegativeNumberOrNull(raw.medianaMs),
    p95Ms: nonNegativeNumberOrNull(raw.p95Ms),
    sucesso,
    consultas: Number.isInteger(raw.consultas) && raw.consultas >= 0 ? raw.consultas : 0
  }
}

/** Revalida o retorno de `rede_dns_test`. */
export function normalizeRedeDnsTestResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const conexaoRaw = raw.conexao && typeof raw.conexao === 'object' ? raw.conexao : null
  const gatewayRaw =
    conexaoRaw?.gateway && typeof conexaoRaw.gateway === 'object' ? conexaoRaw.gateway : null
  const internetRaw =
    conexaoRaw?.internet && typeof conexaoRaw.internet === 'object' ? conexaoRaw.internet : null
  const dnsRaw = conexaoRaw?.dns && typeof conexaoRaw.dns === 'object' ? conexaoRaw.dns : null
  const ranking = (Array.isArray(raw.ranking) ? raw.ranking : [])
    .map(normalizeRedeDnsResultado)
    .filter(Boolean)
  return {
    supported: raw.supported !== false,
    at: typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim().slice(0, 40) : null,
    adapters: (Array.isArray(raw.adapters) ? raw.adapters : [])
      .map(normalizeRedeDnsAdapter)
      .filter(Boolean),
    principal: Number.isInteger(raw.principal) && raw.principal >= 0 ? raw.principal : null,
    conexao: conexaoRaw
      ? {
          gateway: gatewayRaw
            ? {
                endereco:
                  typeof gatewayRaw.endereco === 'string'
                    ? gatewayRaw.endereco.trim().slice(0, 64)
                    : '',
                latenciaMs: nonNegativeNumberOrNull(gatewayRaw.latenciaMs),
                perdaPercent: nonNegativeNumberOrNull(gatewayRaw.perdaPercent),
                jitterMs: nonNegativeNumberOrNull(gatewayRaw.jitterMs)
              }
            : null,
          internet: internetRaw
            ? {
                latenciaMs: nonNegativeNumberOrNull(internetRaw.latenciaMs),
                perdaPercent: nonNegativeNumberOrNull(internetRaw.perdaPercent),
                amostras:
                  Number.isInteger(internetRaw.amostras) && internetRaw.amostras >= 0
                    ? internetRaw.amostras
                    : 0
              }
            : null,
          dns: dnsRaw
            ? {
                provedor:
                  typeof dnsRaw.provedor === 'string' ? dnsRaw.provedor.trim().slice(0, 80) : '',
                medianaMs: nonNegativeNumberOrNull(dnsRaw.medianaMs),
                p95Ms: nonNegativeNumberOrNull(dnsRaw.p95Ms),
                sucesso:
                  typeof dnsRaw.sucesso === 'number' && Number.isFinite(dnsRaw.sucesso)
                    ? Math.min(1, Math.max(0, dnsRaw.sucesso))
                    : 0,
                consultas:
                  Number.isInteger(dnsRaw.consultas) && dnsRaw.consultas >= 0 ? dnsRaw.consultas : 0
              }
            : null
        }
      : null,
    ranking,
    melhor: typeof raw.melhor === 'string' && raw.melhor.trim() ? raw.melhor.trim() : null,
    error: typeof raw.error === 'string' && raw.error.trim() ? raw.error.trim().slice(0, 240) : null
  }
}

/** Revalida o retorno de `rede_dns_apply`/`rede_dns_undo`. */
export function normalizeRedeDnsActionResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const servers = []
  for (const item of Array.isArray(raw.servers) ? raw.servers : []) {
    if (isValidRedeDnsIpv4(item) && !servers.includes(item)) servers.push(item)
  }
  return {
    success: raw.success === true,
    error:
      typeof raw.error === 'string' && raw.error.trim() ? raw.error.trim().slice(0, 240) : null,
    backup: raw.backup === null ? null : normalizeRedeDnsBackup(raw.backup),
    servers: servers.slice(0, REDE_DNS_MAX_SERVERS),
    at: typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim().slice(0, 40) : null
  }
}

/** Milissegundos pt-BR; ausente/inválido vira "—". */
export function formatRedeDnsMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  return `${formatDecimal(Math.round(value * 10) / 10, 1)} ms`
}

/** Normaliza a largura do HUD para o passo/limites do backend. */
export function normalizeHudWidthValue(raw, fallback = HUD_DEFAULT_WIDTH) {
  if (raw === null || raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  const stepped = Math.round(value / HUD_WIDTH_STEP) * HUD_WIDTH_STEP
  return Math.min(HUD_WIDTH_MAX, Math.max(HUD_WIDTH_MIN, stepped))
}

/** Normaliza a opacidade do fundo do HUD (0–100%, passo de 5). */
export function normalizeHudOpacityValue(raw, fallback = HUD_DEFAULT_BACKGROUND_OPACITY) {
  if (raw === null || raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  const stepped = Math.round(value / HUD_OPACITY_STEP) * HUD_OPACITY_STEP
  return Math.min(HUD_OPACITY_MAX, Math.max(HUD_OPACITY_MIN, stepped))
}

/** Valida o formulário de configuração do HUD (espelha os limites do backend). */
export function validateHudForm(input = {}) {
  const errors = {}
  const rawShortcut = String(input.shortcut ?? '').trim()
  let shortcut = null
  if (rawShortcut) {
    shortcut = normalizeAccelerator(rawShortcut)
    if (!shortcut) errors.shortcut = 'Use ao menos um modificador e uma tecla (ex.: Shift+Insert).'
  }
  const width = Number(input.width)
  if (!Number.isFinite(width) || width < HUD_WIDTH_MIN || width > HUD_WIDTH_MAX) {
    errors.width = `A largura deve ficar entre ${HUD_WIDTH_MIN} e ${HUD_WIDTH_MAX} px.`
  }
  const opacity = Number(input.backgroundOpacity)
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 100) {
    errors.backgroundOpacity = 'A opacidade deve ficar entre 0 e 100%.'
  }
  const scale = String(input.scale ?? 'normal')
  if (!HUD_SCALES.includes(scale)) errors.scale = 'Escala inválida.'
  const visible = Boolean(input.visible)
  const values = {
    shortcut,
    visible,
    width: Math.round(width / HUD_WIDTH_STEP) * HUD_WIDTH_STEP,
    scale,
    backgroundOpacity: Math.round(opacity / 5) * 5
  }
  if (input.items !== undefined) values.items = normalizeHudItems(input.items)
  if (input.categories !== undefined) {
    values.categories = normalizeHudCategories(input.categories)
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values
  }
}

// ── Desligamento programado (aba Vídeo e energia) ────────────────────────────

/** Valida/normaliza o status do desligamento programado vindo do IPC. */
export function normalizePowerScheduleStatus(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.active !== 'boolean') return null
  const shutdownAt =
    raw.shutdownAt === null || raw.shutdownAt === undefined
      ? null
      : typeof raw.shutdownAt === 'number' && Number.isFinite(raw.shutdownAt)
        ? raw.shutdownAt
        : undefined
  const secondsRemaining =
    raw.secondsRemaining === null || raw.secondsRemaining === undefined
      ? null
      : typeof raw.secondsRemaining === 'number' && Number.isFinite(raw.secondsRemaining)
        ? raw.secondsRemaining
        : undefined
  if (shutdownAt === undefined || secondsRemaining === undefined) return null
  if (!raw.active) return { active: false, shutdownAt: null, secondsRemaining: null }
  if (shutdownAt === null) return null
  return { active: true, shutdownAt, secondsRemaining }
}

/** Valida/normaliza o resultado de agendar/cancelar o desligamento. */
export function normalizePowerActionResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const status = normalizePowerScheduleStatus(raw.status)
  if (!status || typeof raw.ok !== 'boolean') return null
  if (raw.error !== undefined && raw.error !== null && typeof raw.error !== 'string') return null
  return { ok: raw.ok, error: raw.error || undefined, status }
}

/** Inteiro de 1 a 1440 minutos, ou `null`. */
export function validateShutdownMinutes(raw) {
  const text = typeof raw === 'number' ? raw : String(raw ?? '').trim()
  if (text === '') return null
  const value = typeof text === 'number' ? text : Number(text)
  if (!Number.isInteger(value)) return null
  if (value < MIN_SHUTDOWN_MINUTES || value > MAX_SHUTDOWN_MINUTES) return null
  return value
}

/** Segundos restantes arredondados para cima (nunca negativos). */
export function remainingShutdownSeconds(shutdownAt, now = Date.now()) {
  if (typeof shutdownAt !== 'number' || !Number.isFinite(shutdownAt)) return null
  if (typeof now !== 'number' || !Number.isFinite(now)) return null
  return Math.max(0, Math.ceil((shutdownAt - now) / 1000))
}

/** Texto curto da contagem (`2 h 59 min`, `45 min`). */
export function formatShutdownRemaining(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0
  const totalMinutes = Math.ceil(total / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0 && minutes > 0) return `${hours} h ${minutes} min`
  if (hours > 0) return `${hours} h`
  return `${minutes} min`
}

/** Contador regressivo `HH:MM:SS`. */
export function formatShutdownCountdown(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}`
}

/** Horário local `HH:MM` do desligamento (`--:--` se inválido). */
export function formatShutdownClock(epochMs) {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return '--:--'
  const date = new Date(epochMs)
  if (Number.isNaN(date.getTime())) return '--:--'
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// ── Teste de velocidade e limpeza automática de RAM ───────────────────────

function finiteOrNull(value, minimum = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) return null
  return value
}

function nullableFinite(value, minimum = 0) {
  if (value === null) return null
  return finiteOrNull(value, minimum) ?? undefined
}

/** Formata Mbps em pt-BR determinístico; null/inválido vira "—". */
export function formatSpeedTestMbps(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  return `${formatDecimal(Math.round(value * 10) / 10, 1)} Mbps`
}

/** Latência (TTFB) em ms; ausente/inválida vira "—". */
export function formatSpeedTestLatency(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  return `${Math.round(value)} ms`
}

/** Detalhe "X MB em Y s" do card de download/upload. */
export function speedTestMeasurementDetail(bytes, durationMs) {
  const size = Number(bytes)
  const duration = Number(durationMs)
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(duration) || duration <= 0) {
    return 'Sem medição.'
  }
  return `${formatBytes(size)} em ${formatDecimal(duration / 1000, 1)} s`
}

/** Revalida o progresso vindo do evento `system:speedtest-progress`. */
export function normalizeSpeedTestProgress(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (input.phase !== 'download' && input.phase !== 'upload') return null
  const bytes = finiteOrNull(input.bytes)
  const totalMs = finiteOrNull(input.totalMs)
  const percent = finiteOrNull(input.percent)
  const elapsedMs = finiteOrNull(input.elapsedMs)
  const mbps = nullableFinite(input.mbps)
  if (bytes === null || totalMs === null || totalMs <= 0) return null
  if (percent === null || elapsedMs === null || mbps === undefined) return null
  return {
    phase: input.phase,
    bytes: Math.round(bytes),
    totalMs: Math.max(1, Math.round(totalMs)),
    percent: Math.min(100, Math.max(0, Math.round(percent))),
    mbps,
    elapsedMs: Math.round(elapsedMs)
  }
}

/** Revalida o resultado final de `system_speedtest_start` antes de exibir. */
export function normalizeSpeedTestResult(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (typeof input.ok !== 'boolean') return null
  if (input.cancelled !== undefined && typeof input.cancelled !== 'boolean') return null
  let at = null
  if (input.at !== null && input.at !== undefined) {
    if (typeof input.at !== 'string') return null
    const text = input.at.trim()
    if (!text || text.length > 40 || Number.isNaN(Date.parse(text))) return null
    at = text
  }
  const downloadMbps = nullableFinite(input.downloadMbps)
  const uploadMbps = nullableFinite(input.uploadMbps)
  const downloadBytes = finiteOrNull(input.downloadBytes)
  const uploadBytes = finiteOrNull(input.uploadBytes)
  const downloadMs = nullableFinite(input.downloadMs)
  const uploadMs = nullableFinite(input.uploadMs)
  const latencyMs = nullableFinite(input.latencyMs)
  const jitterMs = nullableFinite(input.jitterMs)
  if (
    downloadMbps === undefined ||
    uploadMbps === undefined ||
    downloadBytes === null ||
    uploadBytes === null ||
    downloadMs === undefined ||
    uploadMs === undefined ||
    latencyMs === undefined ||
    jitterMs === undefined
  ) {
    return null
  }
  const error = typeof input.error === 'string' ? input.error.trim().slice(0, 240) : ''
  return {
    ok: input.ok,
    ...(input.cancelled === true ? { cancelled: true } : {}),
    at,
    downloadMbps,
    uploadMbps,
    downloadBytes: Math.round(downloadBytes),
    uploadBytes: Math.round(uploadBytes),
    downloadMs: downloadMs === null ? null : Math.round(downloadMs),
    uploadMs: uploadMs === null ? null : Math.round(uploadMs),
    latencyMs: latencyMs === null ? null : Math.round(latencyMs),
    jitterMs: jitterMs === null ? null : Math.round(jitterMs),
    ...(error ? { error } : {})
  }
}

/** Rodadas padrão do teste de rede: mais amostras para médias estáveis. */
export const SPEED_TEST_ROUNDS = 3

function averageFinite(values) {
  const valid = (Array.isArray(values) ? values : []).filter(
    (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
  )
  if (valid.length === 0) return null
  return valid.reduce((sum, value) => sum + value, 0) / valid.length
}

/** Jitter (ms) pela diferença média absoluta entre latências consecutivas. */
export function computePingJitterMs(latencies) {
  const values = (Array.isArray(latencies) ? latencies : []).filter(
    (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
  )
  if (values.length < 2) return null
  let total = 0
  for (let index = 1; index < values.length; index += 1) {
    total += Math.abs(values[index] - values[index - 1])
  }
  return Math.round(total / (values.length - 1))
}

/**
 * Agrega as rodadas de `system_speedtest_start` em uma média estável de
 * download, upload e ping (latência). Campos ausentes/inválidos são ignorados
 * e nenhum número é inventado: sem nenhuma medição devolve `null`.
 */
export function aggregateSpeedTestRounds(samples, error = null) {
  const list = (Array.isArray(samples) ? samples : []).filter(
    (sample) => sample && typeof sample === 'object' && !Array.isArray(sample)
  )
  const usable = list.filter(
    (sample) =>
      typeof sample.downloadMbps === 'number' ||
      typeof sample.uploadMbps === 'number' ||
      typeof sample.latencyMs === 'number'
  )
  if (usable.length === 0) return null
  const sumOf = (field) =>
    usable.reduce((sum, sample) => {
      const value = sample[field]
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? sum + value : sum
    }, 0)
  const mbpsOf = (mbpsField, bytesField, msField) => {
    const average = averageFinite(usable.map((sample) => sample[mbpsField]))
    if (average !== null) return Math.round(average * 100) / 100
    const bytes = sumOf(bytesField)
    const durationMs = sumOf(msField)
    if (bytes > 0 && durationMs > 0) {
      return Math.round(((bytes * 8) / (durationMs / 1000) / 1_000_000) * 100) / 100
    }
    return null
  }
  const downloadBytes = sumOf('downloadBytes')
  const uploadBytes = sumOf('uploadBytes')
  const downloadMs = sumOf('downloadMs')
  const uploadMs = sumOf('uploadMs')
  const latencies = usable
    .map((sample) => sample.latencyMs)
    .filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  const averageLatency = averageFinite(latencies)
  const message = typeof error === 'string' && error.trim() ? error.trim().slice(0, 240) : ''
  const allOk =
    usable.length === list.length && list.every((sample) => sample.ok !== false) && !message
  let at = null
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const value = list[index].at
    if (typeof value === 'string' && value.trim()) {
      at = value.trim().slice(0, 40)
      break
    }
  }
  return {
    ok: allOk,
    at,
    downloadMbps: mbpsOf('downloadMbps', 'downloadBytes', 'downloadMs'),
    uploadMbps: mbpsOf('uploadMbps', 'uploadBytes', 'uploadMs'),
    downloadBytes: Math.round(downloadBytes),
    uploadBytes: Math.round(uploadBytes),
    downloadMs: downloadMs > 0 ? Math.round(downloadMs) : null,
    uploadMs: uploadMs > 0 ? Math.round(uploadMs) : null,
    latencyMs: averageLatency === null ? null : Math.round(averageLatency),
    jitterMs: computePingJitterMs(latencies),
    ...(message ? { error: message } : {})
  }
}

/** Valida o formulário da limpeza automática (inteiro de 1 a 60). */
export function validateRamAutoForm(input = {}) {
  const enabled = Boolean(input.enabled)
  const raw = input.intervalMinutes
  let parsed = null
  if (typeof raw === 'number') parsed = raw
  else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) parsed = Number(trimmed)
  }
  if (
    parsed === null ||
    !Number.isInteger(parsed) ||
    parsed < RAM_AUTO_MIN_MINUTES ||
    parsed > RAM_AUTO_MAX_MINUTES
  ) {
    return {
      ok: false,
      error: `Informe um número inteiro entre ${RAM_AUTO_MIN_MINUTES} e ${RAM_AUTO_MAX_MINUTES} minutos.`,
      values: null
    }
  }
  return { ok: true, error: null, values: { enabled, intervalMinutes: parsed } }
}

/** Revalida o estado da limpeza automática vindo do IPC/evento. */
export function normalizeRamAutoStatus(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (typeof input.enabled !== 'boolean') return null
  const interval = finiteOrNull(input.intervalMinutes)
  if (interval === null || interval < 1) return null
  const intervalMinutes = Math.min(
    RAM_AUTO_MAX_MINUTES,
    Math.max(RAM_AUTO_MIN_MINUTES, Math.round(interval))
  )
  const state = RAM_AUTO_STATES.includes(input.state)
    ? input.state
    : input.enabled
      ? 'scheduled'
      : 'disabled'
  const optionalText = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  return {
    enabled: input.enabled,
    intervalMinutes,
    state,
    running: input.running === true || state === 'running',
    lastRunAt: optionalText(input.lastRunAt),
    lastOk: typeof input.lastOk === 'boolean' ? input.lastOk : null,
    lastFreedBytes: finiteOrNull(input.lastFreedBytes),
    lastTrimmedProcesses: finiteOrNull(input.lastTrimmedProcesses),
    lastError: optionalText(input.lastError),
    nextRunAt: optionalText(input.nextRunAt),
    nextRunInMs: finiteOrNull(input.nextRunInMs),
    minIntervalMinutes: RAM_AUTO_MIN_MINUTES,
    maxIntervalMinutes: RAM_AUTO_MAX_MINUTES,
    defaultIntervalMinutes: RAM_AUTO_DEFAULT_MINUTES
  }
}

function formatRamAutoDate(iso) {
  if (typeof iso !== 'string' || iso.length < 16) return String(iso ?? '')
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Linha de estado da limpeza automática ("Ativada • a cada 10 min"). */
export function describeRamAutoState(status) {
  if (!status || typeof status !== 'object') return 'Limpeza automática indisponível.'
  const interval = Number(status.intervalMinutes) || RAM_AUTO_DEFAULT_MINUTES
  if (!status.enabled) return `Desativada • Limpeza a cada ${interval} min`
  if (status.running || status.state === 'running') {
    return `Executando limpeza automática… • a cada ${interval} min`
  }
  return `Ativada • Limpeza a cada ${interval} min`
}

/** Texto da próxima execução agendada (ou aviso quando desativada). */
export function describeRamAutoNextRun(status) {
  if (!status || typeof status !== 'object' || !status.enabled) {
    return 'Sem execução agendada (limpeza automática desativada).'
  }
  if (status.running || status.state === 'running') return 'Limpeza automática em andamento…'
  const remaining = finiteOrNull(status.nextRunInMs)
  if (remaining !== null) {
    const minutes = Math.max(1, Math.ceil(remaining / 60000))
    const when = status.nextRunAt ? ` (${formatRamAutoDate(status.nextRunAt)})` : ''
    return `Próxima execução em cerca de ${minutes} min${when}.`
  }
  return 'A próxima execução será reagendada pelo aplicativo.'
}

/** Texto da última execução automática (sucesso/falha/sem registro). */
export function describeRamAutoLastRun(status) {
  if (!status || typeof status !== 'object' || !status.lastRunAt) {
    return 'Nenhuma execução automática registrada ainda.'
  }
  const when = formatRamAutoDate(status.lastRunAt)
  if (status.lastOk === true) {
    const count = Number(status.lastTrimmedProcesses) || 0
    const processes = count === 1 ? '1 processo' : `${count} processos`
    return `Última execução automática: ${when} — ${processes}, ${formatBytes(status.lastFreedBytes)} liberados.`
  }
  if (status.lastOk === false) {
    return `Última execução automática: ${when} — falhou${status.lastError ? `: ${status.lastError}` : '.'}`
  }
  return `Última execução automática: ${when}.`
}

// ── Benchmark e Monitor: lógica pura (testada) ────────────────────────────

export const BENCHMARK_PROFILES = Object.freeze(['games', 'ia', 'geral'])
export const BENCHMARK_PROFILE_LABELS = Object.freeze({
  games: 'Games',
  ia: 'IA local',
  geral: 'Geral'
})
export const MONITOR_HISTORY_LIMIT = 40
export const MONITOR_PROCESS_LIMIT = 8
export const CPU_TEMP_SOURCES = Object.freeze(['measured', 'acpi', 'unavailable'])
export const POWER_SOURCE_LABELS = Object.freeze({
  measured: 'Medido',
  estimated: 'Estimado',
  unavailable: 'Indisponível'
})
export const MONITOR_TEMP_WARNING_C = 75
export const MONITOR_TEMP_DANGER_C = 88
export const MONITOR_TEMP_SCALE_C = 110
export const MONITOR_USAGE_WARNING_PERCENT = 70
export const MONITOR_USAGE_DANGER_PERCENT = 90

/** `true` para uma entrada de benchmark plausível (cpu/gpu + score finito). */
export function isValidBenchmarkEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  if (entry.kind !== 'cpu' && entry.kind !== 'gpu') return false
  return typeof entry.score === 'number' && Number.isFinite(entry.score) && entry.score >= 0
}

/** Variação percentual em relação à execução anterior (null sem base válida). */
export function computeBenchmarkDelta(current, previous) {
  if (
    typeof current !== 'number' ||
    typeof previous !== 'number' ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous <= 0
  ) {
    return null
  }
  return ((current - previous) / previous) * 100
}

/** Texto pt-BR do delta (`↑ 12,3%` / `↓ 4,0%` / `—`). */
export function formatBenchmarkDelta(delta) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) return '—'
  const arrow = delta >= 0 ? '↑' : '↓'
  return `${arrow} ${formatDecimal(Math.abs(delta), 1)}%`
}

/** Data/hora curta do histórico; ISO inválido vira `—`. */
export function formatBenchmarkDate(iso) {
  if (typeof iso !== 'string' || !iso.trim()) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Largura (0–100%) da barra/gauge em relação ao melhor resultado. */
export function benchmarkGaugePercent(value, best) {
  if (
    typeof value !== 'number' ||
    typeof best !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isFinite(best) ||
    best <= 0
  ) {
    return 0
  }
  return Math.min(100, Math.max(0, (value / best) * 100))
}

/**
 * Métrica em destaque no gauge conforme o perfil escolhido:
 * Games prioriza GPU (se houver resultado); IA local e Geral mostram CPU
 * (Geral usa a execução mais recente entre CPU e GPU).
 */
export function selectBenchmarkMetric(entries, profile = 'games') {
  const valid = (Array.isArray(entries) ? entries : []).filter(isValidBenchmarkEntry)
  const cpu = valid.filter((entry) => entry.kind === 'cpu')
  const gpu = valid.filter((entry) => entry.kind === 'gpu')
  let kind = 'cpu'
  if (profile === 'games') kind = gpu.length > 0 ? 'gpu' : 'cpu'
  else if (profile === 'geral') kind = valid[0]?.kind === 'gpu' ? 'gpu' : 'cpu'
  const series = kind === 'gpu' ? gpu : cpu
  const entry = series[0] ?? null
  const previous = series[1] ?? null
  const best = series.reduce((max, item) => Math.max(max, item.score), 0)
  return {
    kind,
    label: kind === 'gpu' ? 'GPU' : 'CPU',
    entry,
    previous,
    best,
    delta: entry && previous ? computeBenchmarkDelta(entry.score, previous.score) : null
  }
}

function finiteNumberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function textOrNull(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function normalizeMonitorProcesses(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item) => ({
      pid: Number(item.pid) || 0,
      name: textOrNull(item.name) ?? '',
      workingSetBytes: Math.max(0, Number(item.workingSetBytes) || 0),
      cpuTimeMs: Math.max(0, Number(item.cpuTimeMs) || 0)
    }))
    .filter((item) => item.pid > 0 && item.name)
}

function positiveIntegerOrNull(value) {
  return Number.isInteger(value) && value > 0 && value <= 1024 ? value : null
}

function nonNegativeIntegerOrNull(value) {
  return Number.isInteger(value) && value >= 0 ? value : null
}

function percentOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : null
}

function tempOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 150
    ? value
    : null
}

function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null
}

function normalizeCpuTempSource(value, tempC) {
  if (tempC === null) return 'unavailable'
  return typeof value === 'string' && CPU_TEMP_SOURCES.includes(value) ? value : 'acpi'
}

/** Valida/normaliza uma amostra do Monitor (nunca confia no IPC). */
export function normalizeHwmonSnapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const capturedAt = textOrNull(input.capturedAt)
  if (!capturedAt) return null
  const cpuTempC = tempOrNull(input.cpuTempC)
  return {
    capturedAt,
    cpuUsagePercent: finiteNumberOrNull(input.cpuUsagePercent),
    cpuModel: textOrNull(input.cpuModel),
    cpuCores: positiveIntegerOrNull(input.cpuCores),
    cpuTempC,
    cpuTempSource: normalizeCpuTempSource(input.cpuTempSource, cpuTempC),
    cpuPowerEstimatedW: nonNegativeNumberOrNull(input.cpuPowerEstimatedW),
    gpuModel: textOrNull(input.gpuModel),
    gpuUsagePercent: finiteNumberOrNull(input.gpuUsagePercent),
    gpuVramUsedMb: finiteNumberOrNull(input.gpuVramUsedMb),
    gpuVramTotalMb: finiteNumberOrNull(input.gpuVramTotalMb),
    gpuTempC: tempOrNull(input.gpuTempC),
    gpuPowerW: nonNegativeNumberOrNull(input.gpuPowerW),
    platformPowerEstimatedW: nonNegativeNumberOrNull(input.platformPowerEstimatedW),
    totalPowerEstimatedW: nonNegativeNumberOrNull(input.totalPowerEstimatedW),
    batteryPresent: input.batteryPresent === true,
    batteryPercent: percentOrNull(input.batteryPercent),
    batteryCharging: boolOrNull(input.batteryCharging),
    batteryAcOnline: boolOrNull(input.batteryAcOnline),
    uptimeSeconds: nonNegativeIntegerOrNull(input.uptimeSeconds),
    ramUsedPercent: finiteNumberOrNull(input.ramUsedPercent),
    ramUsedBytes: finiteNumberOrNull(input.ramUsedBytes),
    ramTotalBytes: finiteNumberOrNull(input.ramTotalBytes),
    systemDiskFreePercent: finiteNumberOrNull(input.systemDiskFreePercent),
    systemDiskFreeBytes: finiteNumberOrNull(input.systemDiskFreeBytes),
    systemDiskTotalBytes: finiteNumberOrNull(input.systemDiskTotalBytes),
    netRxBytesTotal: finiteNumberOrNull(input.netRxBytesTotal),
    netTxBytesTotal: finiteNumberOrNull(input.netTxBytesTotal),
    processes: normalizeMonitorProcesses(input.processes),
    sensorsInstalled: input.sensorsInstalled === true
  }
}

/** Adiciona a amostra ao histórico dos gráficos (limite `limit` pontos). */
export function pushMonitorHistory(
  history,
  snapshot,
  limit = MONITOR_HISTORY_LIMIT,
  netRate = null
) {
  const target = history && typeof history === 'object' ? history : { cpu: [], ram: [] }
  if (!Array.isArray(target.cpu)) target.cpu = []
  if (!Array.isArray(target.ram)) target.ram = []
  if (snapshot && typeof snapshot.cpuUsagePercent === 'number') {
    target.cpu.push(Math.min(100, Math.max(0, snapshot.cpuUsagePercent)))
  }
  if (snapshot && typeof snapshot.ramUsedPercent === 'number') {
    target.ram.push(Math.min(100, Math.max(0, snapshot.ramUsedPercent)))
  }
  if (snapshot && typeof snapshot.gpuUsagePercent === 'number') {
    if (!Array.isArray(target.gpu)) target.gpu = []
    target.gpu.push(Math.min(100, Math.max(0, snapshot.gpuUsagePercent)))
  }
  if (
    snapshot &&
    typeof snapshot.systemDiskFreePercent === 'number' &&
    Number.isFinite(snapshot.systemDiskFreePercent)
  ) {
    if (!Array.isArray(target.disk)) target.disk = []
    target.disk.push(Math.min(100, Math.max(0, 100 - snapshot.systemDiskFreePercent)))
  }
  const rx = finiteNumberOrNull(netRate?.rxBytesPerSec)
  const tx = finiteNumberOrNull(netRate?.txBytesPerSec)
  if (rx !== null && tx !== null && rx >= 0 && tx >= 0) {
    if (!Array.isArray(target.net)) target.net = []
    target.net.push(rx + tx)
  }
  const safeLimit = Math.max(1, Number(limit) || MONITOR_HISTORY_LIMIT)
  while (target.cpu.length > safeLimit) target.cpu.shift()
  while (target.ram.length > safeLimit) target.ram.shift()
  for (const key of ['gpu', 'disk', 'net']) {
    if (Array.isArray(target[key])) {
      while (target[key].length > safeLimit) target[key].shift()
    }
  }
  return target
}

/** MiB em GB com 1 casa (pt-BR); `null`/inválido vira `—`. */
export function formatVramGb(mb) {
  if (typeof mb !== 'number' || !Number.isFinite(mb) || mb < 0) return '—'
  return `${formatDecimal(mb / 1024, 1)} GB`
}

/** Detalhe do card de GPU: uso (ou indisponível) e VRAM quando houver. */
export function describeMonitorGpu(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { usage: 'Carregando…', usageAvailable: false, vram: null, detail: 'Aguardando amostra' }
  }
  const usage = snapshot.gpuUsagePercent
  const usageAvailable = typeof usage === 'number' && Number.isFinite(usage)
  const usageText = usageAvailable ? `Uso ${formatPercent(usage, 0)}` : 'Uso indisponível'
  const usedMb = snapshot.gpuVramUsedMb
  const totalMb = snapshot.gpuVramTotalMb
  const hasUsed = typeof usedMb === 'number' && Number.isFinite(usedMb)
  const hasTotal = typeof totalMb === 'number' && Number.isFinite(totalMb) && totalMb > 0
  let vram = null
  if (hasUsed && hasTotal) vram = `${formatVramGb(usedMb)} de ${formatVramGb(totalMb)}`
  else if (hasTotal) vram = formatVramGb(totalMb)
  else if (hasUsed) vram = formatVramGb(usedMb)
  return {
    usage: usageAvailable ? formatPercent(usage, 0) : '—',
    usageAvailable,
    vram,
    detail: vram ? `${usageText} · VRAM ${vram}` : usageText
  }
}

/** Cor de barra por percentual de uso (verde/amarelo/vermelho). */
export function usageTone(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'accent'
  if (percent >= MONITOR_USAGE_DANGER_PERCENT) return 'danger'
  if (percent >= MONITOR_USAGE_WARNING_PERCENT) return 'warning'
  return 'success'
}

/** Cor de barra/estado por temperatura (°C). */
export function temperatureTone(tempC) {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return 'accent'
  if (tempC >= MONITOR_TEMP_DANGER_C) return 'danger'
  if (tempC >= MONITOR_TEMP_WARNING_C) return 'warning'
  return 'success'
}

/** Percentual (0–100) da barra de temperatura na escala de 110 °C. */
export function temperatureBarPercent(tempC) {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC) || tempC < 0) return null
  return Math.min(100, Math.max(0, (tempC / MONITOR_TEMP_SCALE_C) * 100))
}

/** Texto de temperatura em pt-BR (`48,2 °C` ou `—`). */
export function formatTempC(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${formatDecimal(value, 1)} °C`
}

/** Texto de potência em pt-BR (`26,5 W` ou `—`). */
export function formatWatts(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  return `${formatDecimal(value, 1)} W`
}

/** Tempo de atividade resumido (`2 d 3 h 5 min`, `4 h 12 min`, `45 s`). */
export function formatUptime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.floor(seconds)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const parts = []
  if (days > 0) parts.push(`${days} d`)
  if (hours > 0) parts.push(`${hours} h`)
  if (minutes > 0) parts.push(`${minutes} min`)
  if (parts.length === 0) parts.push(`${secs} s`)
  return parts.join(' ')
}

/** Tempo de CPU acumulado de um processo (`1:02:03` ou `12:34`), ou `—`. */
export function formatCpuTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value) => String(value).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`
  return `${minutes}:${pad(seconds)}`
}

/** Descrição do card de bateria (só exibido quando há bateria). */
export function describeMonitorBattery(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.batteryPresent !== true) {
    return { available: false, value: '—', detail: 'Sem bateria detectada', tone: 'neutral' }
  }
  const percent = percentOrNull(snapshot.batteryPercent)
  const charging = snapshot.batteryCharging
  let detail = 'Estado desconhecido'
  if (charging === true) detail = 'Carregando'
  else if (charging === false)
    detail = snapshot.batteryAcOnline === true ? 'Na tomada' : 'Descarregando'
  else if (snapshot.batteryAcOnline === true) detail = 'Na tomada'
  let tone = 'accent'
  if (charging === true) tone = 'success'
  else if (percent !== null && percent <= 15) tone = 'danger'
  else if (percent !== null && percent <= 30) tone = 'warning'
  return {
    available: true,
    value: percent === null ? '—' : formatPercent(percent, 0),
    detail,
    tone,
    percent
  }
}

function describeMonitorTemperature(tempC, source, measuredLabel) {
  const available = typeof tempC === 'number' && Number.isFinite(tempC)
  const normalizedSource = available ? (source === 'measured' ? 'measured' : 'acpi') : 'unavailable'
  const sourceLabel =
    normalizedSource === 'measured'
      ? (measuredLabel ?? 'Medida (driver)')
      : normalizedSource === 'acpi'
        ? 'ACPI (aproximada)'
        : 'Indisponível'
  return {
    available,
    tempC: available ? tempC : null,
    value: formatTempC(tempC),
    source: normalizedSource,
    sourceLabel,
    tone: temperatureTone(tempC),
    percent: temperatureBarPercent(tempC)
  }
}

/** Temperaturas da CPU (ACPI/driver) e da GPU (NVML) para cards e barras. */
export function describeMonitorTemperatures(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : null
  const cpuTemp = tempOrNull(source?.cpuTempC)
  const gpuTemp = tempOrNull(source?.gpuTempC)
  return {
    cpu: describeMonitorTemperature(cpuTemp, source?.cpuTempSource, 'Medida (driver)'),
    gpu: describeMonitorTemperature(
      gpuTemp,
      gpuTemp === null ? 'unavailable' : 'measured',
      'NVML (medida)'
    )
  }
}

/** Uso de energia em W: CPU/plataforma estimadas e GPU medida (NVML). */
export function describeMonitorEnergy(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : null
  const cpuW = nonNegativeNumberOrNull(source?.cpuPowerEstimatedW)
  const gpuW = nonNegativeNumberOrNull(source?.gpuPowerW)
  const platformW = nonNegativeNumberOrNull(source?.platformPowerEstimatedW)
  const totalW = nonNegativeNumberOrNull(source?.totalPowerEstimatedW)
  const maxW = Math.max(cpuW ?? 0, gpuW ?? 0, platformW ?? 0, 1)
  const row = (id, label, watts, kind) => {
    const available = watts !== null
    const rowSource = available ? kind : 'unavailable'
    return {
      id,
      label,
      watts,
      value: formatWatts(watts),
      available,
      source: rowSource,
      sourceLabel: POWER_SOURCE_LABELS[rowSource],
      percent: available ? Math.min(100, Math.max(0, (watts / maxW) * 100)) : 0
    }
  }
  const totalSource = totalW === null ? 'unavailable' : 'estimated'
  return {
    maxW,
    total: {
      watts: totalW,
      value: formatWatts(totalW),
      available: totalW !== null,
      source: totalSource,
      sourceLabel: POWER_SOURCE_LABELS[totalSource]
    },
    rows: [
      row('cpu', 'CPU (pacote)', cpuW, 'estimated'),
      row('gpu', 'GPU (placa)', gpuW, 'measured'),
      row('platform', 'Plataforma (placa, RAM, SSDs)', platformW, 'estimated')
    ]
  }
}

/** Taxas de rede (bytes/s) a partir dos contadores acumulados entre amostras. */
export function computeNetworkRates(previous, current) {
  if (!previous || !current) return null
  const previousAt = Date.parse(previous.capturedAt)
  const currentAt = Date.parse(current.capturedAt)
  if (!Number.isFinite(previousAt) || !Number.isFinite(currentAt)) return null
  const elapsedMs = currentAt - previousAt
  if (elapsedMs <= 0) return null
  const rxPrev = finiteNumberOrNull(previous.netRxBytesTotal)
  const txPrev = finiteNumberOrNull(previous.netTxBytesTotal)
  const rxNow = finiteNumberOrNull(current.netRxBytesTotal)
  const txNow = finiteNumberOrNull(current.netTxBytesTotal)
  if (rxPrev === null || txPrev === null || rxNow === null || txNow === null) return null
  if (rxNow < rxPrev || txNow < txPrev) return null
  return {
    rxBytesPerSec: ((rxNow - rxPrev) / elapsedMs) * 1000,
    txBytesPerSec: ((txNow - txPrev) / elapsedMs) * 1000
  }
}

/** Taxa em bytes/s legível (`—` quando ausente). */
export function formatDataRate(bytesPerSecond) {
  if (
    typeof bytesPerSecond !== 'number' ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond < 0
  ) {
    return '—'
  }
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`
  return `${formatBytes(bytesPerSecond)}/s`
}

/** Caminho SVG (sparkline) de valores 0–100 numa caixa `width` × `height`. */
export function buildSparklinePath(values, width = 200, height = 48) {
  const list = (Array.isArray(values) ? values : []).filter(
    (value) => typeof value === 'number' && Number.isFinite(value)
  )
  if (list.length === 0) return ''
  const w = Math.max(1, Number(width) || 200)
  const h = Math.max(1, Number(height) || 48)
  const toY = (value) => h - (Math.min(100, Math.max(0, value)) / 100) * h
  if (list.length === 1) {
    const y = toY(list[0]).toFixed(2)
    return `M 0 ${y} L ${w} ${y}`
  }
  return list
    .map((value, index) => {
      const x = ((index / (list.length - 1)) * w).toFixed(2)
      const y = toY(value).toFixed(2)
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`
    })
    .join(' ')
}

/** Caminho SVG auto-escalado pelo máximo (para séries sem teto fixo, ex.: rede). */
export function buildSparklinePathScaled(values, width = 200, height = 48) {
  const list = (Array.isArray(values) ? values : []).filter(
    (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
  )
  if (list.length === 0) return ''
  const w = Math.max(1, Number(width) || 200)
  const h = Math.max(1, Number(height) || 48)
  const max = Math.max(...list)
  const toY = (value) => (max > 0 ? h - (Math.min(max, value) / max) * h : h)
  if (list.length === 1) {
    const y = toY(list[0]).toFixed(2)
    return `M 0 ${y} L ${w} ${y}`
  }
  return list
    .map((value, index) => {
      const x = ((index / (list.length - 1)) * w).toFixed(2)
      const y = toY(value).toFixed(2)
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`
    })
    .join(' ')
}

/**
 * Uso aproximado de CPU por processo (0–100%) a partir da variação de
 * `cpuTimeMs` entre amostras. Sem base anterior devolve 0.
 */
export function computeProcessCpuMap(previousCpuMap, processes, elapsedMs) {
  const next = new Map()
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return next
  for (const process of Array.isArray(processes) ? processes : []) {
    if (!process || !process.pid) continue
    const previous = previousCpuMap?.get?.(process.pid)
    if (typeof previous !== 'number' || !Number.isFinite(previous)) {
      next.set(process.pid, 0)
      continue
    }
    const delta = process.cpuTimeMs - previous
    if (!Number.isFinite(delta) || delta <= 0) {
      next.set(process.pid, 0)
      continue
    }
    const percent = Math.min(100, Math.max(0, (delta / elapsedMs) * 100))
    next.set(process.pid, Math.round(percent * 10) / 10)
  }
  return next
}

/** Ordena e limita os processos do Monitor (`memory` ou `cpu`). */
export function sortMonitorProcesses(processes, cpuMap, sortBy = 'memory') {
  const list = (Array.isArray(processes) ? processes : []).slice()
  const cpuOf = (item) => {
    const value = cpuMap?.get?.(item.pid)
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  list.sort((left, right) => {
    if (sortBy === 'cpu') {
      const diff = cpuOf(right) - cpuOf(left)
      if (diff !== 0) return diff
    }
    return (
      right.workingSetBytes - left.workingSetBytes ||
      left.name.localeCompare(right.name, 'pt-BR')
    )
  })
  return list.slice(0, MONITOR_PROCESS_LIMIT)
}

/** Texto de status dos sensores avançados (PawnIO). */
export function describeSensors(installed) {
  return installed
    ? 'PawnIO instalado — sensores avançados disponíveis quando a leitura elevada estiver ativa.'
    : 'PawnIO não instalado — temperatura e potência exigem o PawnIO com leitura elevada.'
}

// ── Saúde do Windows / discos / tendência (IPC equivalente ao Electron) ───

export const HEALTH_WINDOWS_STAGE_LABELS = Object.freeze({
  idle: 'Aguardando início',
  starting: 'Preparando (UAC)',
  'dism-checkhealth': 'DISM — verificação rápida',
  'dism-scanhealth': 'DISM — varredura da imagem',
  'dism-restorehealth': 'DISM — reparo da imagem',
  sfc: 'SFC — verificação de arquivos',
  done: 'Concluído'
})
export const HEALTH_WINDOWS_STAGE_IDS = Object.freeze(Object.keys(HEALTH_WINDOWS_STAGE_LABELS))
export const HEALTH_WINDOWS_RESULT_LABELS = Object.freeze({
  ok: 'Tudo certo',
  repaired: 'Reparado',
  'repair-needed': 'Reparo pendente',
  failed: 'Não concluído',
  cancelled: 'Cancelado'
})
export const HEALTH_WINDOWS_RESULT_IDS = Object.freeze(Object.keys(HEALTH_WINDOWS_RESULT_LABELS))
export const HEALTH_DISCO_TIPOS = Object.freeze(['ssd', 'hdd', 'nvme', 'desconhecido'])
export const HEALTH_DISCO_TIPO_LABELS = Object.freeze({
  ssd: 'SSD',
  hdd: 'HDD',
  nvme: 'NVMe',
  desconhecido: 'Desconhecido'
})
export const HEALTH_DISCO_NIVEIS = Object.freeze(['ok', 'atencao', 'critico', 'desconhecido'])
export const HEALTH_DISCO_NIVEL_LABELS = Object.freeze({
  ok: 'Saudável',
  atencao: 'Atenção',
  critico: 'Crítico',
  desconhecido: 'Desconhecido'
})
export const HEALTH_ALERTA_TIPOS = Object.freeze([
  'cpu-temp-alta',
  'gpu-temp-alta',
  'disco-desgaste-alto',
  'disco-desgaste-critico',
  'disco-livre-baixo'
])
export const HEALTH_ALERTA_LABELS = Object.freeze({
  'cpu-temp-alta': 'Temperatura da CPU alta',
  'gpu-temp-alta': 'Temperatura da GPU alta',
  'disco-desgaste-alto': 'Desgaste alto em disco',
  'disco-desgaste-critico': 'Desgaste crítico em disco',
  'disco-livre-baixo': 'Pouco espaço livre em disco'
})
export const HEALTH_WINDOWS_STEPS = Object.freeze([
  Object.freeze({ id: 'dism-checkhealth', label: 'DISM CheckHealth' }),
  Object.freeze({ id: 'dism-scanhealth', label: 'DISM ScanHealth' }),
  Object.freeze({ id: 'dism-restorehealth', label: 'DISM RestoreHealth' }),
  Object.freeze({ id: 'sfc', label: 'SFC /scannow' })
])
const HEALTH_WINDOWS_SUMMARY_MAX = 240

function healthFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function healthText(value, maxLength = 240) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : null
}

/** Normaliza o último resultado persistido (qualquer campo inválido → null). */
export function normalizeHealthWindowsLastResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!HEALTH_WINDOWS_RESULT_IDS.includes(raw.status)) return null
  if (!HEALTH_WINDOWS_STAGE_IDS.includes(raw.stage)) return null
  if (typeof raw.at !== 'string' || !raw.at.trim() || raw.at.trim().length > 40) return null
  const at = raw.at.trim()
  if (Number.isNaN(Date.parse(at))) return null
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  return {
    status: raw.status,
    stage: raw.stage,
    at,
    summary: summary.slice(0, HEALTH_WINDOWS_SUMMARY_MAX)
  }
}

/** Normaliza o progresso de `saude_windows_status` e do evento de progresso. */
export function normalizeHealthWindowsProgress(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const stage = HEALTH_WINDOWS_STAGE_IDS.includes(raw.stage) ? raw.stage : 'idle'
  const percentNumber = healthFinite(raw.percent)
  const percent =
    percentNumber === null ? null : Math.min(100, Math.max(0, Math.round(percentNumber)))
  const elapsedNumber = healthFinite(raw.elapsedMs)
  const elapsedMs = elapsedNumber === null || elapsedNumber < 0 ? null : elapsedNumber
  const result = {
    supported: raw.supported === true,
    running: raw.running === true,
    stage,
    percent,
    elapsedMs,
    cancelRequested: raw.cancelRequested === true,
    lastResult: normalizeHealthWindowsLastResult(raw.lastResult),
    logPath: healthText(raw.logPath, 1024)
  }
  const error = healthText(raw.error, 600)
  if (error) result.error = error
  if (raw.cancelled === true) result.cancelled = true
  return result
}

/** Duração curta em pt-BR; null vira "—" (nunca inventar tempo). */
export function formatHealthElapsed(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—'
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60)
    return `${hours} h ${minutes % 60} min`
  }
  return `${minutes} min ${String(seconds).padStart(2, '0')} s`
}

function normalizeHealthValor(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valor: null, motivo: null }
  }
  let valor = healthFinite(raw.valor)
  if (valor !== null && options.integer) valor = Math.round(valor)
  if (valor !== null && options.clampPercent) valor = Math.min(100, Math.max(0, valor))
  if (valor !== null && options.nonNegative && valor < 0) valor = null
  return { valor, motivo: healthText(raw.motivo, 160) }
}

function normalizeHealthLetra(value) {
  const text = healthText(value, 8)
  if (!text) return null
  const upper = text.toUpperCase()
  const match = /^([A-Z]):?$/.exec(upper)
  return match ? `${match[1]}:` : null
}

function normalizeHealthVolume(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return {
    letra: normalizeHealthLetra(raw.letra),
    rotulo: healthText(raw.rotulo, 80),
    sistemaArquivos: healthText(raw.sistemaArquivos, 40),
    tamanhoBytes: normalizeHealthValor(raw.tamanhoBytes, { integer: true, nonNegative: true }),
    livreBytes: normalizeHealthValor(raw.livreBytes, { integer: true, nonNegative: true }),
    livrePercent: normalizeHealthValor(raw.livrePercent, { clampPercent: true }),
    tipoUnidade: healthText(raw.tipoUnidade, 40)
  }
}

function normalizeHealthDisk(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const tipo = HEALTH_DISCO_TIPOS.includes(raw.tipo) ? raw.tipo : 'desconhecido'
  const saude = HEALTH_DISCO_NIVEIS.includes(raw.saude) ? raw.saude : 'desconhecido'
  const volumes = (Array.isArray(raw.volumes) ? raw.volumes : [])
    .slice(0, 128)
    .map(normalizeHealthVolume)
    .filter(Boolean)
  const disk = {
    id: healthText(raw.id, 160) ?? `disco-${index + 1}`,
    nome: healthText(raw.nome, 160) ?? 'Disco sem nome',
    tipo,
    saude,
    saudeDetalhe: healthText(raw.saudeDetalhe, 160),
    tamanhoBytes: normalizeHealthValor(raw.tamanhoBytes, { integer: true, nonNegative: true }),
    desgaste: normalizeHealthValor(raw.desgaste, { clampPercent: true }),
    horasLigado: normalizeHealthValor(raw.horasLigado, { integer: true, nonNegative: true }),
    temperaturaC: normalizeHealthValor(raw.temperaturaC),
    errosLeitura: normalizeHealthValor(raw.errosLeitura, { integer: true, nonNegative: true }),
    errosEscrita: normalizeHealthValor(raw.errosEscrita, { integer: true, nonNegative: true }),
    volumes
  }
  const tipoMotivo = healthText(raw.tipoMotivo, 160)
  if (tipoMotivo) disk.tipoMotivo = tipoMotivo
  const saudeMotivo = healthText(raw.saudeMotivo, 160)
  if (saudeMotivo) disk.saudeMotivo = saudeMotivo
  return disk
}

/** Normaliza o snapshot de `saude_discos_get`/`refresh` (nunca inventa dados). */
export function normalizeHealthDiscosSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      supported: false,
      at: null,
      source: 'basic',
      disks: [],
      volumesSemDisco: [],
      error: null
    }
  }
  const source = raw.source === 'admin' ? 'admin' : 'basic'
  const atRaw = typeof raw.at === 'string' ? raw.at.trim() : ''
  const at = atRaw && !Number.isNaN(Date.parse(atRaw)) ? atRaw : null
  const disks = (Array.isArray(raw.disks) ? raw.disks : [])
    .slice(0, 64)
    .map(normalizeHealthDisk)
    .filter(Boolean)
  const volumesSemDisco = (Array.isArray(raw.volumesSemDisco) ? raw.volumesSemDisco : [])
    .slice(0, 128)
    .map(normalizeHealthVolume)
    .filter(Boolean)
  const snapshot = {
    supported: raw.supported === true,
    at,
    source,
    disks,
    volumesSemDisco,
    error: healthText(raw.error, 400)
  }
  return snapshot
}

/** Normaliza as preferências de alerta de saúde (tipos fechados). */
export function normalizeHealthAlertasPrefs(raw) {
  const estados = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const source = raw.estados
    if (source && typeof source === 'object' && !Array.isArray(source)) {
      for (const tipo of HEALTH_ALERTA_TIPOS) {
        const estado = source[tipo]
        if (!estado || typeof estado !== 'object' || Array.isArray(estado)) continue
        estados[tipo] = {
          ativo: estado.ativo === true,
          ultimoEnvio: typeof estado.ultimoEnvio === 'string' ? estado.ultimoEnvio : null
        }
      }
    }
  }
  return {
    habilitado: Boolean(raw && typeof raw === 'object' && raw.habilitado === true),
    estados
  }
}

/** Normaliza o histórico de tendência (amostras agregadas, sem dado pessoal). */
export function normalizeHealthHistory(raw) {
  if (!Array.isArray(raw)) return []
  const list = []
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const at = healthText(item.at, 40)
    if (!at || Number.isNaN(Date.parse(at))) continue
    const discos = (Array.isArray(item.discos) ? item.discos : [])
      .slice(0, 16)
      .map((disco) => {
        if (!disco || typeof disco !== 'object' || Array.isArray(disco)) return null
        const id = healthText(disco.id, 64)
        if (!id) return null
        const volumes = (Array.isArray(disco.volumes) ? disco.volumes : [])
          .slice(0, 32)
          .map((volume) => {
            if (!volume || typeof volume !== 'object' || Array.isArray(volume)) return null
            const letra = normalizeHealthLetra(volume.letra)
            if (!letra) return null
            const livre = healthFinite(volume.livrePercent)
            return {
              letra,
              livrePercent:
                livre === null ? null : Math.min(100, Math.max(0, Math.round(livre)))
            }
          })
          .filter(Boolean)
        return { id, volumes }
      })
      .filter(Boolean)
    list.push({
      at,
      cpuTempC: healthFinite(item.cpuTempC),
      gpuTempC: healthFinite(item.gpuTempC),
      ramUsedPercent: healthFinite(item.ramUsedPercent),
      discos
    })
  }
  return list
}

function healthValorText(valor, format) {
  if (valor && valor.valor !== null && valor.valor !== undefined) return format(valor.valor)
  if (valor?.motivo) return `— (${valor.motivo})`
  return '—'
}

function healthWindowsResultTone(status) {
  if (status === 'ok' || status === 'repaired') return 'success'
  if (status === 'repair-needed') return 'warning'
  if (status === 'failed') return 'danger'
  return 'neutral'
}

function healthWindowsTone(status) {
  if (!status) return 'neutral'
  if (status.running) return 'accent'
  if (status.error) return 'danger'
  if (status.lastResult) return healthWindowsResultTone(status.lastResult.status)
  return 'neutral'
}

function healthWindowsBadgeLabel(status) {
  if (!status) return 'Aguardando início'
  if (status.running) return status.cancelRequested ? 'Cancelando…' : 'Em execução'
  if (status.error) return 'Falha'
  if (status.lastResult) {
    return HEALTH_WINDOWS_RESULT_LABELS[status.lastResult.status] ?? status.lastResult.status
  }
  return HEALTH_WINDOWS_STAGE_LABELS[status.stage] ?? 'Aguardando início'
}

function healthDiskTone(saude) {
  if (saude === 'ok') return 'success'
  if (saude === 'atencao') return 'warning'
  if (saude === 'critico') return 'danger'
  return 'neutral'
}

function healthWearTone(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'neutral'
  if (percent >= 90) return 'danger'
  if (percent >= 70) return 'warning'
  return 'success'
}

function healthFreeSpaceTone(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'neutral'
  if (percent <= 10) return 'danger'
  if (percent <= 20) return 'warning'
  return 'success'
}

function healthWindowsStepStates(status) {
  const ids = HEALTH_WINDOWS_STEPS.map((step) => step.id)
  const states = ids.map(() => 'pending')
  if (!status) return states
  if (status.stage === 'done') {
    const completed =
      status.lastResult?.status === 'ok' || status.lastResult?.status === 'repaired'
    if (completed) {
      for (let index = 0; index < states.length; index += 1) states[index] = 'done'
    }
    return states
  }
  const current = ids.indexOf(status.stage)
  if (current >= 0) {
    for (let index = 0; index < current; index += 1) states[index] = 'done'
    states[current] = status.running ? 'active' : 'done'
  }
  return states
}

function summarizeHealthWindowsForOverview(status) {
  if (!status || !status.supported) {
    return { value: 'Indisponível', detail: 'Exclusivo do Windows' }
  }
  if (status.running) {
    return {
      value: 'Em execução',
      detail: HEALTH_WINDOWS_STAGE_LABELS[status.stage] ?? status.stage
    }
  }
  if (status.lastResult) {
    const label = HEALTH_WINDOWS_RESULT_LABELS[status.lastResult.status] ?? status.lastResult.status
    const stage = HEALTH_WINDOWS_STAGE_LABELS[status.lastResult.stage] ?? status.lastResult.stage
    return { value: label, detail: status.lastResult.summary || `Etapa: ${stage}` }
  }
  if (status.error) return { value: 'Falha', detail: status.error }
  return { value: 'Não verificado', detail: 'Aguardando início' }
}

function deriveHealthOverview(windows, discos, alertas, trend) {
  const status = windows ?? {
    supported: false,
    running: false,
    stage: 'idle',
    lastResult: null,
    error: null
  }
  const disksList = Array.isArray(discos?.disks) ? discos.disks : []
  const diskCritical = disksList.filter((disk) => disk.saude === 'critico').length
  const diskAttention = disksList.filter((disk) => disk.saude === 'atencao').length
  const allDisksOk = disksList.length > 0 && disksList.every((disk) => disk.saude === 'ok')
  const activeAlerts = Object.values(alertas?.estados ?? {}).filter(
    (estado) => estado?.ativo === true
  ).length
  const trendCount = Array.isArray(trend) ? trend.length : 0
  const lastStatus = status.lastResult?.status ?? null
  let tone = 'neutral'
  let label = 'Aguardando verificações'
  let detail = 'Nenhuma verificação concluída ainda. Use os cartões abaixo para começar.'
  if (!status.supported && discos && discos.supported === false) {
    tone = 'neutral'
    label = 'Indisponível neste sistema'
    detail = 'Os recursos de saúde são exclusivos do Windows. Nada foi alterado.'
  } else if (status.running) {
    tone = 'accent'
    label = status.cancelRequested ? 'Cancelando verificação' : 'Verificação em andamento'
    detail = `Saúde do Windows: ${HEALTH_WINDOWS_STAGE_LABELS[status.stage] ?? status.stage}.`
  } else if (diskCritical > 0 || lastStatus === 'failed') {
    tone = 'danger'
    label = 'Atenção crítica'
    detail =
      diskCritical > 0
        ? `${diskCritical} disco(s) em estado crítico${lastStatus === 'failed' ? ' e verificação do Windows não concluída' : ''}.`
        : 'A verificação do Windows não foi concluída.'
  } else if (diskAttention > 0 || lastStatus === 'repair-needed' || typeof status.error === 'string') {
    tone = 'warning'
    label = 'Pontos de atenção'
    detail =
      diskAttention > 0
        ? `${diskAttention} disco(s) pedem atenção${lastStatus === 'repair-needed' ? ' e há reparo pendente no Windows' : ''}.`
        : 'Há um ponto de atenção pendente.'
  } else if (lastStatus === 'ok' || lastStatus === 'repaired' || (allDisksOk && !lastStatus)) {
    tone = 'success'
    label = 'Tudo certo'
    detail =
      lastStatus === 'repaired'
        ? 'Reparos aplicados e discos monitorados sem alertas críticos.'
        : 'Nenhum problema encontrado nas últimas verificações.'
  }
  return {
    tone,
    label,
    detail,
    diskCount: disksList.length,
    diskCritical,
    diskAttention,
    activeAlerts,
    trendCount,
    alertsEnabled: alertas?.habilitado === true
  }
}

// ── Helpers de DOM (sem innerHTML) ────────────────────────────────────────

function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild)
}

function createBadge(doc, text, tone = 'neutral') {
  return createEl(doc, 'span', `kolnd-meu-pc__badge kolnd-meu-pc__badge--${tone}`, text)
}

function createInfoCard(doc, label, value, detail, options = {}) {
  const card = createEl(
    doc,
    'div',
    options.className
      ? `kolnd-meu-pc__stat surface-card ${options.className}`
      : 'kolnd-meu-pc__stat surface-card'
  )
  card.append(createEl(doc, 'span', 'kolnd-meu-pc__stat-label', label))
  card.append(createEl(doc, 'strong', 'kolnd-meu-pc__stat-value tnum', value))
  if (detail) card.append(createEl(doc, 'span', 'kolnd-meu-pc__stat-detail', detail))
  if (options.attrs && typeof options.attrs === 'object') {
    for (const [name, attrValue] of Object.entries(options.attrs)) {
      card.setAttribute(name, String(attrValue))
    }
  }
  return card
}

function createField(doc, { id, label, type = 'text', value = '', min, max, step, placeholder }) {
  const wrap = createEl(doc, 'div', 'kolnd-meu-pc__field')
  const labelEl = createEl(doc, 'label', 'kolnd-meu-pc__label', label)
  labelEl.htmlFor = id
  const input = createEl(doc, 'input', 'kolnd-meu-pc__input')
  input.id = id
  input.type = type
  input.value = value
  if (type === 'number') {
    if (min !== undefined) input.min = String(min)
    if (max !== undefined) input.max = String(max)
    if (step !== undefined) input.step = String(step)
  }
  if (placeholder) input.placeholder = placeholder
  if (type === 'text') input.autocomplete = 'off'
  const error = createEl(doc, 'p', 'kolnd-meu-pc__field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  wrap.append(labelEl, input, error)
  return { wrap, input, error }
}

function setFieldError(field, message) {
  field.error.textContent = message ?? ''
  field.error.hidden = !message
  if (message) field.input.setAttribute('aria-invalid', 'true')
  else field.input.removeAttribute('aria-invalid')
}

function createSelectControl(doc, { id, label, options, value, disabled, onChange, ariaLabel }) {
  const wrap = createEl(doc, 'div', 'kolnd-meu-pc__field')
  const labelEl = createEl(doc, 'label', 'kolnd-meu-pc__label', label)
  labelEl.htmlFor = id
  const select = createEl(doc, 'select', 'kolnd-meu-pc__select')
  select.id = id
  if (ariaLabel) select.setAttribute('aria-label', ariaLabel)
  for (const option of options) {
    const node = createEl(doc, 'option', null, option.label)
    node.value = String(option.value)
    if (String(option.value) === String(value)) node.selected = true
    select.append(node)
  }
  select.value = String(value ?? '')
  select.disabled = Boolean(disabled)
  if (typeof onChange === 'function') {
    select.addEventListener('change', () => onChange(select.value))
  }
  wrap.append(labelEl, select)
  return { wrap, select }
}

// ── Controlador da tela ───────────────────────────────────────────────────

/**
 * Cria a tela Meu PC.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   invoke?: ((command: string, args?: object) => Promise<any>) | null,
 *   container?: Element | null,
 *   toastRegion?: Element | null,
 *   toastContainer?: Element | null,
 *   title?: string
 * }} [options]
 */
export function createMeuPcScreen(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createMeuPcScreen precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)

  const state = {
    activeTab: 'startup',
    started: false,
    destroyed: false,
    startup: null,
    video: null,
    videoSelectedId: null,
    videoBusy: false,
    videoPending: null,
    videoNotice: null,
    videoConfirmModal: null,
    videoCountdownEl: null,
    videoCountdownTimer: null,
    power: null,
    powerLoading: false,
    powerBusy: false,
    powerMinutes: '30',
    powerFormError: null,
    powerActionError: null,
    powerNotice: null,
    powerNow: Date.now(),
    powerCountdownEl: null,
    powerCountdownTimer: null,
    winget: null,
    wingetBusyId: null,
    wingetRunning: false,
    wingetCancelRequested: false,
    wingetOutcomes: {},
    wingetSummary: null,
    wingetTotal: 0,
    wingetDone: 0,
    wingetSelected: new Set(),
    speedtest: {
      confirming: false,
      running: false,
      cancelling: false,
      round: 0,
      rounds: SPEED_TEST_ROUNDS,
      progress: null,
      samples: [],
      resultRounds: 0,
      result: null,
      error: null,
      notice: null,
      host: null,
      refs: null
    },
    temp: null,
    programs: null,
    programsQuery: '',
    programsOutcomes: {},
    programBusyId: null,
    health: null,
    healthWindows: null,
    healthDiscos: null,
    healthTrend: null,
    healthAlertas: null,
    healthWindowsBusy: false,
    healthDiscosBusy: false,
    healthAlertasBusy: false,
    healthRefs: null,
    ram: null,
    ramAuto: {
      status: null,
      draftInterval: String(RAM_AUTO_DEFAULT_MINUTES),
      feedback: null,
      feedbackMessage: '',
      fieldError: null,
      saving: false,
      refs: null
    },
    benchmark: null,
    benchmarkProfile: 'games',
    benchmarkError: null,
    benchmarkRunning: false,
    benchmarkProgress: null,
    monitor: {
      running: false,
      paused: false,
      intervalMs: 500,
      snapshot: null,
      error: null,
      history: { cpu: [], ram: [] },
      previousSnapshot: null,
      netRate: null,
      processCpu: new Map(),
      processCpuTimes: new Map(),
      processSort: 'memory'
    },
    hud: null,
    hudOverlayVisible: false,
    hudBusy: false,
    hudReading: null,
    hudFpsTimer: null,
    hudActivateBusy: false
  }

  const ownedModals = new Set()
  let activeErrorState = null
  let destroyHandlers = []
  let monitorTimer = null
  let monitorUnlisten = null
  let hudToggleUnlisten = null
  let shortcutsCleanup = null

  const ownToastRegion = !options.toastRegion
  const toastRegion =
    options.toastRegion ?? createToastRegion({ doc, container: options.toastContainer ?? doc.body })

  async function call(command, args) {
    if (!invoke) throw new Error('Integração com o aplicativo indisponível.')
    return unwrapIpcResponse(await invoke(command, args))
  }

  function errorMessage(err) {
    const text = err && typeof err.message === 'string' ? err.message.trim() : ''
    return text || 'Não foi possível concluir a ação.'
  }

  function showToast(kind, message) {
    createToast({ doc, win, container: toastRegion, kind, message, duration: 4500 })
  }

  function openModal(modalOptions) {
    let modal = null
    modal = createModal({
      doc,
      win,
      ...modalOptions,
      onClose: (info) => {
        if (modal) ownedModals.delete(modal)
        modal?.destroy()
        if (typeof modalOptions.onClose === 'function') modalOptions.onClose(info)
      }
    })
    ownedModals.add(modal)
    modal.open()
    return modal
  }

  function setPanelBusy(panel, busy) {
    if (!panel) return
    panel.setAttribute('aria-busy', busy ? 'true' : 'false')
  }

  function createLoadingNode(message) {
    const loading = createEl(doc, 'p', 'kolnd-meu-pc__loading', message)
    loading.setAttribute('role', 'status')
    loading.setAttribute('aria-live', 'polite')
    return loading
  }

  function showPanelError(panel, message, retry) {
    clearNode(panel)
    setPanelBusy(panel, false)
    const stateNode = createErrorState({
      doc,
      title: 'Não foi possível carregar',
      message,
      onRetry: retry,
      autoFocus: false
    })
    activeErrorState = stateNode
    panel.append(stateNode.getElement())
  }

  // ── Estrutura base ─────────────────────────────────────────────────────

  const root = createEl(doc, 'section', MEU_PC_CLASS)
  root.setAttribute('aria-labelledby', 'kolnd-meu-pc-title')

  const header = createEl(doc, 'header', 'kolnd-meu-pc__header')
  const headingWrap = createEl(doc, 'div', 'kolnd-meu-pc__heading')
  const titleEl = createEl(doc, 'h1', 'kolnd-meu-pc__title', options.title ?? 'Meu PC')
  titleEl.id = 'kolnd-meu-pc-title'
  const subtitle = createEl(
    doc,
    'p',
    'kolnd-meu-pc__subtitle',
    'Diagnóstico e ajustes locais do computador. Nada sai da máquina.'
  )
  headingWrap.append(titleEl, subtitle)
  const headerActions = createEl(doc, 'div', 'kolnd-meu-pc__header-actions')
  const refreshGroup = createButton({
    doc,
    label: 'Atualizar',
    variant: 'ghost',
    onClick: () => reloadActiveTab()
  })
  headerActions.append(refreshGroup)
  header.append(headingWrap, headerActions)

  const tabList = createEl(doc, 'div', 'kolnd-meu-pc__tabs')
  tabList.setAttribute('role', 'tablist')
  tabList.setAttribute('aria-label', 'Seções de Meu PC')
  const tabButtons = new Map()
  for (const tab of TABS) {
    const button = createEl(doc, 'button', 'kolnd-meu-pc__tab', tab.label)
    button.type = 'button'
    button.id = `kolnd-meu-pc-tab-${tab.id}`
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', `kolnd-meu-pc-panel-${tab.id}`)
    button.setAttribute('aria-selected', 'false')
    button.tabIndex = -1
    button.addEventListener('click', () => selectTab(tab.id))
    button.addEventListener('keydown', (event) => handleTabKeydown(event, tab.id))
    tabList.append(button)
    tabButtons.set(tab.id, button)
  }

  const panelHost = createEl(doc, 'div', 'kolnd-meu-pc__panels')
  const panels = new Map()
  for (const tab of TABS) {
    const panel = createEl(doc, 'div', 'kolnd-meu-pc__panel')
    panel.id = `kolnd-meu-pc-panel-${tab.id}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', `kolnd-meu-pc-tab-${tab.id}`)
    panel.hidden = true
    panelHost.append(panel)
    panels.set(tab.id, panel)
  }

  const overlay = createEl(doc, 'aside', 'kolnd-meu-pc__hud-overlay')
  overlay.hidden = true
  overlay.setAttribute('aria-label', 'Sobreposição do HUD')
  const overlayTitle = createEl(doc, 'strong', 'kolnd-meu-pc__overlay-fps', '— FPS')
  const overlayDetail = createEl(
    doc,
    'span',
    'kolnd-meu-pc__overlay-detail',
    'Captura de FPS não ativada'
  )
  overlay.append(overlayTitle, overlayDetail)

  root.append(header, tabList, panelHost, overlay)

  // ── Navegação ──────────────────────────────────────────────────────────

  function selectTab(tabId) {
    if (state.destroyed) return
    if (!TABS.some((tab) => tab.id === tabId)) return
    const previous = state.activeTab
    state.activeTab = tabId
    for (const tab of TABS) {
      const button = tabButtons.get(tab.id)
      const panel = panels.get(tab.id)
      const active = tab.id === tabId
      button.setAttribute('aria-selected', active ? 'true' : 'false')
      button.tabIndex = active ? 0 : -1
      panel.hidden = !active
      if (active && previous !== tabId) button.classList.add('kolnd-meu-pc__tab--active')
      else button.classList.remove('kolnd-meu-pc__tab--active')
    }
    if (tabButtons.get(tabId)) tabButtons.get(tabId).classList.add('kolnd-meu-pc__tab--active')
    if (previous === 'video' && tabId !== 'video') stopPowerCountdown()
    if (previous === 'hud' && tabId !== 'hud') stopHudOverlay()
    if (tabId === 'video' && previous !== 'video' && panelsLoaded.has('video')) {
      renderVideo(panelOf('video'))
    }
    if (tabId === 'hud' && previous !== 'hud' && panelsLoaded.has('hud')) {
      updateOverlay()
      if (state.hudOverlayVisible) startHudOverlay()
    }
    loadTab(tabId)
  }

  function handleTabKeydown(event, tabId) {
    const index = TABS.findIndex((tab) => tab.id === tabId)
    if (index < 0) return
    let nextIndex = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    const nextId = TABS[nextIndex].id
    selectTab(nextId)
    tabButtons.get(nextId)?.focus()
  }

  function panelOf(tabId) {
    return panels.get(tabId)
  }

  function reloadActiveTab() {
    loadTab(state.activeTab, true)
  }

  const panelsLoaded = new Set()

  async function loadTab(tabId, force = false) {
    if (state.destroyed) return
    const panel = panelOf(tabId)
    if (!panel) return
    if (!force && panel.childElementCount > 0 && panelsLoaded.has(tabId)) {
      return
    }
    const loaders = {
      startup: loadStartup,
      video: loadVideo,
      winget: loadWinget,
      network: loadNetwork,
      temp: loadTemp,
      programs: loadPrograms,
      health: loadHealth,
      ram: loadRam,
      benchmark: loadBenchmark,
      monitor: loadMonitor,
      hud: loadHud
    }
    const loader = loaders[tabId]
    if (!loader) return
    clearNode(panel)
    setPanelBusy(panel, true)
    panel.append(createLoadingNode('Carregando informações do PC…'))
    try {
      await loader(force)
      panelsLoaded.add(tabId)
      setPanelBusy(panel, false)
    } catch (err) {
      panelsLoaded.delete(tabId)
      showPanelError(panel, errorMessage(err), () => loadTab(tabId, true))
    }
  }

  // ── Inicialização ──────────────────────────────────────────────────────

  async function loadStartup() {
    const panel = panelOf('startup')
    const items = await call('system_startup_get')
    state.startup = Array.isArray(items) ? items : []
    renderStartup(panel)
  }

  function renderStartup(panel) {
    clearNode(panel)
    const items = Array.isArray(state.startup) ? state.startup : []
    const counts = { critico: 0, recomendado: 0, opcional: 0, inutil: 0 }
    let enabledCount = 0
    for (const item of items) {
      if (counts[item.importance] !== undefined) counts[item.importance] += 1
      if (item.status === 'enabled') enabledCount += 1
    }
    const wrap = createEl(doc, 'div', 'kolnd-startup')

    const summary = createEl(doc, 'header', 'kolnd-startup__summary')
    const intro = createEl(doc, 'div', 'kolnd-startup__intro')
    const heading = createEl(
      doc,
      'h2',
      'kolnd-startup__heading',
      'Programas de inicialização'
    )
    heading.id = 'kolnd-startup-heading'
    intro.append(
      heading,
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note kolnd-startup__description',
        'Ative ou desative programas que iniciam com o Windows. A importância exibida é informativa e classificada automaticamente. Itens do sistema são somente leitura.'
      )
    )
    summary.append(intro)
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-startup__stats')
    stats.append(
      createInfoCard(
        doc,
        'Programas na inicialização',
        String(items.length),
        `${enabledCount} ativados • ${items.length - enabledCount} desativados`,
        { className: 'kolnd-startup__stat kolnd-startup__stat--total' }
      ),
      createInfoCard(doc, 'Críticos', String(counts.critico), 'Essenciais para o sistema', {
        className: 'kolnd-startup__stat kolnd-startup__stat--critico'
      }),
      createInfoCard(
        doc,
        'Recomendados',
        String(counts.recomendado),
        'Uso comum do dia a dia',
        { className: 'kolnd-startup__stat kolnd-startup__stat--recomendado' }
      ),
      createInfoCard(
        doc,
        'Opcionais/Inúteis',
        String(counts.opcional + counts.inutil),
        'Podem ser desativados sem impacto',
        { className: 'kolnd-startup__stat kolnd-startup__stat--opcional' }
      )
    )
    summary.append(stats)
    wrap.append(summary)

    if (items.length === 0) {
      wrap.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty kolnd-startup__empty',
          'Nenhum programa de inicialização encontrado.'
        )
      )
      panel.append(wrap)
      return
    }

    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list kolnd-startup__list')
    list.setAttribute('aria-label', 'Programas de inicialização')
    for (const item of items) {
      const enabled = item.status === 'enabled'
      const readOnly = item.editable === false || item.scope === 'sistema'
      const importance = IMPORTANCE_LEVELS.includes(item.importance)
        ? item.importance
        : 'recomendado'
      const li = createEl(
        doc,
        'li',
        `kolnd-meu-pc__item surface-card kolnd-startup__item kolnd-startup__item--${
          enabled ? 'enabled' : 'disabled'
        }${readOnly ? ' kolnd-startup__item--readonly' : ''} kolnd-startup__item--importance-${importance}`
      )
      li.setAttribute('data-startup-id', item.id)
      li.setAttribute('data-status', enabled ? 'enabled' : 'disabled')
      li.setAttribute('data-importance', importance)

      const main = createEl(doc, 'div', 'kolnd-startup__main')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head kolnd-startup__head')
      head.append(
        createEl(doc, 'strong', 'kolnd-meu-pc__item-title kolnd-startup__title', item.name || 'Item')
      )
      const badges = createEl(doc, 'div', 'kolnd-startup__badges')
      const statusBadge = createBadge(doc, enabled ? 'Ativado' : 'Desativado', enabled ? 'success' : 'neutral')
      statusBadge.classList.add('kolnd-startup__status-badge')
      badges.append(statusBadge)
      const importanceBadge = createBadge(doc, importanceLabel(item.importance), item.importance)
      importanceBadge.classList.add('kolnd-startup__importance-badge')
      importanceBadge.title = 'Importância informativa (classificada automaticamente).'
      importanceBadge.setAttribute(
        'aria-label',
        `Importância informativa: ${importanceLabel(item.importance)}`
      )
      badges.append(importanceBadge)
      if (item.importanceSource === 'manual') {
        const manualBadge = createBadge(doc, 'Manual', 'accent')
        manualBadge.classList.add('kolnd-startup__manual-badge')
        manualBadge.title = 'Importância definida anteriormente e mantida localmente.'
        badges.append(manualBadge)
      }
      if (item.scope === 'sistema') {
        const systemBadge = createBadge(doc, 'Sistema', 'warning')
        systemBadge.classList.add('kolnd-startup__system-badge')
        systemBadge.title = 'Item do sistema: somente leitura.'
        badges.append(systemBadge)
      }
      head.append(badges)
      main.append(head)

      if (item.command) {
        const commandWrap = createEl(doc, 'div', 'kolnd-startup__command')
        const commandLabel = createEl(doc, 'span', 'kolnd-startup__command-label', 'Comando')
        commandLabel.setAttribute('aria-hidden', 'true')
        const command = createEl(doc, 'code', 'kolnd-meu-pc__code kolnd-startup__code', item.command)
        commandWrap.append(commandLabel, command)
        main.append(commandWrap)
      }

      const metaParts = []
      metaParts.push(
        item.location === 'pasta-inicializacao' ? 'Pasta de Inicialização' : 'Registro'
      )
      if (item.arch) metaParts.push(`${item.arch} bits`)
      if (item.detail) metaParts.push(item.detail)
      if (metaParts.length)
        main.append(createEl(doc, 'p', 'kolnd-meu-pc__meta kolnd-startup__meta', metaParts.join(' • ')))

      const actions = createEl(doc, 'div', 'kolnd-meu-pc__item-actions kolnd-startup__actions')
      const toggleGroup = createButton({
        doc,
        label: enabled ? 'Desativar' : 'Ativar',
        ariaLabel: `${enabled ? 'Desativar' : 'Ativar'} ${item.name || 'item'} na inicialização`,
        variant: enabled ? 'secondary' : 'primary',
        size: 'sm',
        className: 'kolnd-startup__toggle',
        onClick: () => toggleStartupItem(item)
      })
      if (readOnly) {
        toggleGroup.button.disabled = true
        toggleGroup.button.title = 'Itens do sistema exigem permissão de administrador.'
        toggleGroup.dataset.disabled = 'true'
        const readOnlyNote = createEl(
          doc,
          'p',
          'kolnd-startup__readonly',
          'Somente leitura • requer administrador'
        )
        readOnlyNote.id = `kolnd-startup-readonly-${encodeURIComponent(item.id).slice(0, 48)}`
        toggleGroup.button.setAttribute('aria-describedby', readOnlyNote.id)
        actions.append(toggleGroup, readOnlyNote)
      } else {
        actions.append(toggleGroup)
      }
      li.append(main, actions)
      list.append(li)
    }
    wrap.append(list)
    panel.append(wrap)
  }

  function focusStartupToggle(id) {
    const panel = panelOf('startup')
    if (!panel) return
    for (const node of panel.querySelectorAll('.kolnd-startup__item')) {
      if (node.getAttribute('data-startup-id') !== id) continue
      const button = node.querySelector('.kolnd-startup__toggle')
      if (button && !button.disabled && typeof button.focus === 'function') button.focus()
      return
    }
  }

  async function toggleStartupItem(item) {
    try {
      await call('system_startup_toggle', {
        payload: { id: item.id, enabled: item.status !== 'enabled' }
      })
      showToast(
        'success',
        item.status === 'enabled'
          ? 'Item desativado na inicialização.'
          : 'Item ativado na inicialização.'
      )
      await loadStartup()
      focusStartupToggle(item.id)
    } catch (err) {
      showToast('error', errorMessage(err))
    }
  }

  // ── Vídeo e energia ────────────────────────────────────────────────────

  async function loadVideo() {
    const panel = panelOf('video')
    state.video = await call('system_video_get')
    state.videoBusy = false
    await loadPowerSchedule()
    renderVideo(panel)
  }

  async function loadPowerSchedule() {
    state.powerLoading = true
    try {
      const status = normalizePowerScheduleStatus(await call('system_power_schedule_get'))
      if (status) {
        state.power = status
        state.powerNow = Date.now()
      } else {
        state.powerActionError = 'Não foi possível consultar o desligamento programado. Tente novamente.'
      }
    } catch (err) {
      state.powerActionError = errorMessage(
        err,
        'Não foi possível consultar o desligamento programado. Tente novamente.'
      )
    } finally {
      state.powerLoading = false
      syncPowerCountdown()
    }
  }

  async function reloadVideoData() {
    try {
      state.video = await call('system_video_get')
    } catch {
      // Mantém a última leitura conhecida; o aviso da ação explica a falha.
    }
  }

  function selectedDisplayOf(info) {
    const displays = Array.isArray(info?.displays) ? info.displays : []
    if (displays.length === 0) return null
    if (state.videoSelectedId) {
      const found = displays.find((item) => item.id === state.videoSelectedId)
      if (found) return found
    }
    return displays.find((item) => item.primary) ?? displays[0]
  }

  function renderVideo(panel) {
    clearNode(panel)
    const info = state.video || {}
    const displays = Array.isArray(info.displays) ? info.displays : []
    const busy = Boolean(state.videoBusy)
    const pending = state.videoPending
    const locked = busy || Boolean(pending)

    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Alterações de resolução, taxa de atualização, escala e plano de energia são aplicadas ao Windows. Mudanças de tela pedem confirmação em 10 s e são revertidas automaticamente se você não confirmar.'
      )
    )

    if (state.videoNotice) {
      const notice = createEl(
        doc,
        'p',
        `kolnd-meu-pc__notice kolnd-meu-pc__notice--${state.videoNotice.tone}`,
        state.videoNotice.message
      )
      notice.setAttribute('role', state.videoNotice.tone === 'success' ? 'status' : 'alert')
      panel.append(notice)
    }

    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(
        doc,
        'Escala do Windows',
        info.scalePercent ? `${info.scalePercent}%` : '—',
        'Aplicada ao monitor principal'
      ),
      createInfoCard(
        doc,
        'Plano de energia ativo',
        info.powerPlan?.name ?? '—',
        info.powerPlan?.id ? 'Definido pelo Windows' : 'Não foi possível ler o powercfg'
      ),
      createInfoCard(doc, 'Monitores', String(displays.length))
    )
    panel.append(stats)

    if (displays.length === 0) {
      panel.append(createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhum adaptador de vídeo foi lido.'))
    } else {
      if (displays.length > 1) {
        const monitorField = createSelectControl(doc, {
          id: 'kolnd-video-monitor',
          label: 'Monitor',
          ariaLabel: 'Monitor',
          options: displays.map((display, index) => ({
            value: display.id,
            label: displayLabel(display, index)
          })),
          value: selectedDisplayOf(info)?.id ?? displays[0].id,
          disabled: locked,
          onChange: (value) => {
            state.videoSelectedId = value
            renderVideo(panel)
          }
        })
        panel.append(monitorField.wrap)
      }

      const display = selectedDisplayOf(info)
      if (display) {
        state.videoSelectedId = display.id
        const card = createEl(doc, 'div', 'kolnd-meu-pc__item surface-card')
        const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
        head.append(
          createEl(doc, 'strong', 'kolnd-meu-pc__item-title', display.name || 'Adaptador')
        )
        if (display.primary) head.append(createBadge(doc, 'Principal', 'accent'))
        const resolution =
          display.width && display.height
            ? `${display.width} × ${display.height}`
            : 'Resolução não informada'
        const refresh = display.refreshHz ? ` • ${display.refreshHz} Hz` : ''
        head.append(createBadge(doc, `${resolution}${refresh}`, 'neutral'))
        card.append(head)

        const resolutions = Array.isArray(display.resolutions) ? display.resolutions : []
        const controls = createEl(doc, 'div', 'kolnd-meu-pc__field-row')
        if (resolutions.length === 0) {
          card.append(
            createEl(
              doc,
              'p',
              'kolnd-meu-pc__meta',
              'Resoluções não disponíveis para este monitor.'
            )
          )
        } else {
          const currentResolution =
            resolutions.find(
              (item) => item.width === display.width && item.height === display.height
            ) ?? null
          const resolutionField = createSelectControl(doc, {
            id: 'kolnd-video-resolution',
            label: 'Resolução de tela',
            ariaLabel: 'Resolução de tela',
            options: resolutions.map((item) => ({
              value: `${item.width}x${item.height}`,
              label: resolutionLabel(item)
            })),
            value: `${display.width}x${display.height}`,
            disabled: locked,
            onChange: (value) => {
              const [widthText, heightText] = String(value).split('x')
              const width = Number(widthText)
              const height = Number(heightText)
              if (!Number.isInteger(width) || !Number.isInteger(height)) return
              if (width === display.width && height === display.height) return
              const target = resolutions.find(
                (item) => item.width === width && item.height === height
              )
              if (!target) return
              void applyVideoMode(
                display,
                target.width,
                target.height,
                pickRefreshRate(target, display.refreshHz)
              )
            }
          })
          controls.append(resolutionField.wrap)

          const refreshRates = currentResolution?.refreshRates ?? []
          const recommendedHz = refreshRates.length > 0 ? Math.max(...refreshRates) : 0
          if (currentResolution && refreshRates.length > 0) {
            const refreshField = createSelectControl(doc, {
              id: 'kolnd-video-refresh',
              label: 'Taxa de atualização',
              ariaLabel: 'Taxa de atualização',
              options: refreshRates.map((hz) => ({
                value: hz,
                label: refreshLabel(hz, recommendedHz)
              })),
              value: display.refreshHz,
              disabled: locked || refreshRates.length < 2,
              onChange: (value) => {
                const hz = Number(value)
                if (!Number.isInteger(hz) || hz === display.refreshHz) return
                void applyVideoMode(display, display.width, display.height, hz)
              }
            })
            controls.append(refreshField.wrap)
          }
        }

        if (display.scale) {
          const scaleField = createSelectControl(doc, {
            id: 'kolnd-video-scale',
            label: 'Escala',
            ariaLabel: 'Escala da tela',
            options: display.scale.options.map((percent) => ({
              value: percent,
              label: scaleLabel(percent, display.scale.recommended)
            })),
            value: display.scale.current,
            disabled: locked,
            onChange: (value) => {
              const percent = Number(value)
              if (!Number.isInteger(percent) || percent === display.scale.current) return
              void applyVideoScale(display, percent)
            }
          })
          controls.append(scaleField.wrap)
        } else {
          card.append(
            createEl(doc, 'p', 'kolnd-meu-pc__meta', 'Escala não disponível para este monitor.')
          )
        }
        if (controls.childElementCount > 0) card.append(controls)
        panel.append(card)
      }
    }

    const plans = Array.isArray(info.powerPlans) ? info.powerPlans : []
    if (plans.length > 0) {
      const section = createEl(doc, 'div', 'kolnd-meu-pc__section')
      section.append(
        createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Planos de energia disponíveis')
      )
      const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
      for (const plan of plans) {
        const active = Boolean(info.powerPlan?.id && plan.id === info.powerPlan.id)
        const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
        const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
        head.append(
          createEl(
            doc,
            'strong',
            'kolnd-meu-pc__item-title',
            `${plan.name}${active ? ' (ativo)' : ''}`
          )
        )
        if (active) head.append(createBadge(doc, 'Ativo', 'accent'))
        li.append(head)
        if (!active) {
          const action = createButton({
            doc,
            label: 'Usar este plano',
            variant: 'secondary',
            size: 'sm',
            onClick: () => activatePowerPlan(plan)
          })
          action.button.setAttribute('aria-label', `Ativar plano ${plan.name}`)
          action.button.disabled = locked
          li.append(action)
        }
        list.append(li)
      }
      section.append(list)
      panel.append(section)
    } else {
      panel.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          'Não foi possível ler os planos de energia do Windows.'
        )
      )
    }

    renderPowerSchedule(panel)
  }

  function shutdownRemainingNow() {
    if (!state.power || state.power.active !== true || state.power.shutdownAt === null) return null
    return remainingShutdownSeconds(state.power.shutdownAt, Date.now())
  }

  function stopPowerCountdown() {
    if (state.powerCountdownTimer !== null) {
      try {
        if (win && typeof win.clearInterval === 'function') {
          win.clearInterval(state.powerCountdownTimer)
        } else {
          clearInterval(state.powerCountdownTimer)
        }
      } catch {
        // best-effort
      }
      state.powerCountdownTimer = null
    }
  }

  function syncPowerCountdown() {
    const element = state.powerCountdownEl
    const active =
      state.power &&
      state.power.active === true &&
      typeof state.power.shutdownAt === 'number' &&
      state.power.shutdownAt > 0
    stopPowerCountdown()
    if (!active) return
    if (element) updatePowerCountdownElement(element)
    const interval =
      win && typeof win.setInterval === 'function' ? win.setInterval.bind(win) : setInterval
    state.powerCountdownTimer = interval(() => {
      if (state.destroyed) return
      const now = Date.now()
      state.powerNow = now
      const seconds = shutdownRemainingNow()
      if (seconds === null || seconds <= 0) {
        // Deadline vencida: relê o status real (o backend limpa o estado).
        if (state.power) {
          state.power = { active: false, shutdownAt: null, secondsRemaining: null }
        }
        if (state.powerCountdownEl) updatePowerCountdownElement(state.powerCountdownEl)
        syncPowerCountdown()
        if (!state.destroyed && state.activeTab === 'video') renderVideo(panelOf('video'))
        return
      }
      if (state.powerCountdownEl) updatePowerCountdownElement(state.powerCountdownEl)
    }, 1000)
  }

  function updatePowerCountdownElement(element) {
    const seconds = shutdownRemainingNow()
    if (seconds === null) return
    const clock = state.power?.shutdownAt ? formatShutdownClock(state.power.shutdownAt) : '--:--'
    const text = element.querySelector?.('[data-power-countdown-text]')
    const counter = element.querySelector?.('[data-power-countdown]')
    if (text && counter) {
      text.textContent = `Desliga às ${clock} — em ${formatShutdownRemaining(seconds)}`
      counter.textContent = formatShutdownCountdown(seconds)
    } else {
      element.textContent = `Desliga às ${clock} (em ${formatShutdownRemaining(seconds)})`
    }
  }

  function renderPowerSchedule(panel) {
    const card = createEl(doc, 'div', 'kolnd-meu-pc__item surface-card kolnd-meu-pc__power')
    card.setAttribute('role', 'group')
    card.setAttribute('aria-label', 'Desligamento programado')
    const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
    head.append(
      createEl(doc, 'strong', 'kolnd-meu-pc__item-title', 'Desligamento programado'),
      createBadge(doc, 'Windows', 'neutral')
    )
    card.append(
      head,
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'O Windows desliga o PC no horário escolhido, mesmo com o Hub fechado. O timer é do próprio Windows (shutdown.exe).'
      )
    )

    const active = state.power && state.power.active === true && typeof state.power.shutdownAt === 'number'
    if (state.powerLoading && !state.power) {
      const loading = createEl(doc, 'p', 'kolnd-meu-pc__loading', 'Lendo o desligamento programado…')
      loading.setAttribute('role', 'status')
      card.append(loading)
    } else if (active) {
      const info = createEl(doc, 'p', 'kolnd-meu-pc__notice kolnd-meu-pc__notice--warning')
      info.setAttribute('role', 'status')
      info.setAttribute('aria-live', 'polite')
      info.setAttribute('data-power-status', 'active')
      state.powerCountdownEl = info
      const text = createEl(doc, 'span', 'kolnd-meu-pc__power-countdown-text', '')
      text.setAttribute('data-power-countdown-text', 'true')
      const counter = createEl(doc, 'span', 'kolnd-meu-pc__power-countdown tnum', '')
      counter.setAttribute('data-power-countdown', 'true')
      counter.setAttribute('aria-label', 'Tempo restante até o desligamento')
      info.append(text, counter)
      const seconds = shutdownRemainingNow() ?? 0
      text.textContent = `Desliga às ${formatShutdownClock(state.power.shutdownAt)} — em ${formatShutdownRemaining(seconds)}`
      counter.textContent = formatShutdownCountdown(seconds)
      card.append(
        info,
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          'Continua valendo com o Hub fechado. Cancele para manter o PC ligado.'
        )
      )
      const cancelGroup = createButton({
        doc,
        label: state.powerBusy ? 'Cancelando…' : 'Cancelar desligamento',
        variant: 'secondary',
        size: 'sm',
        ariaLabel: 'Cancelar o desligamento programado',
        onClick: () => {
          void cancelPowerShutdown()
        }
      })
      cancelGroup.button.disabled = Boolean(state.powerBusy)
      card.append(cancelGroup)
    } else {
      state.powerCountdownEl = null
      const row = createEl(doc, 'div', 'kolnd-meu-pc__field-row kolnd-meu-pc__power-row')
      const field = createField(doc, {
        id: 'kolnd-power-minutes',
        label: 'Desligar em (minutos)',
        type: 'number',
        value: state.powerMinutes,
        min: MIN_SHUTDOWN_MINUTES,
        max: MAX_SHUTDOWN_MINUTES,
        step: 1,
        placeholder: '30'
      })
      field.input.setAttribute('aria-label', 'Minutos para desligar o PC (1 a 1440)')
      field.input.inputMode = 'numeric'
      field.input.disabled = Boolean(state.powerBusy)
      field.input.addEventListener('input', () => {
        state.powerMinutes = field.input.value
        state.powerFormError = null
        setFieldError(field, '')
      })
      if (state.powerFormError) setFieldError(field, state.powerFormError)
      const scheduleGroup = createButton({
        doc,
        label: state.powerBusy ? 'Agendando…' : 'Agendar desligamento',
        variant: 'primary',
        size: 'md',
        ariaLabel: 'Agendar desligamento do PC',
        onClick: () => {
          void schedulePowerShutdown()
        }
      })
      scheduleGroup.button.disabled = Boolean(state.powerBusy)
      row.append(field.wrap, scheduleGroup)
      card.append(row)
      card.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          `Escolha um tempo entre ${MIN_SHUTDOWN_MINUTES} e ${MAX_SHUTDOWN_MINUTES} minutos. O agendamento só é enviado ao Windows quando você clicar em Agendar desligamento.`
        )
      )
      if (state.powerFormError) {
        const formError = createEl(doc, 'p', 'kolnd-meu-pc__field-error', state.powerFormError)
        formError.setAttribute('role', 'alert')
        card.append(formError)
      }
    }

    if (state.powerNotice) {
      const notice = createEl(
        doc,
        'p',
        `kolnd-meu-pc__notice kolnd-meu-pc__notice--${state.powerNotice.tone}`,
        state.powerNotice.message
      )
      notice.setAttribute('role', state.powerNotice.tone === 'success' ? 'status' : 'alert')
      card.append(notice)
    }
    if (state.powerActionError) {
      const error = createEl(doc, 'p', 'kolnd-meu-pc__field-error', state.powerActionError)
      error.setAttribute('role', 'alert')
      card.append(error)
    }
    panel.append(card)
    syncPowerCountdown()
  }

  async function schedulePowerShutdown() {
    if (state.powerBusy) return
    const minutes = validateShutdownMinutes(state.powerMinutes)
    if (minutes === null) {
      state.powerFormError = `Escolha um tempo entre ${MIN_SHUTDOWN_MINUTES} minuto e 24 horas.`
      state.powerActionError = null
      if (state.activeTab === 'video') renderVideo(panelOf('video'))
      return
    }
    state.powerBusy = true
    state.powerFormError = null
    state.powerActionError = null
    state.powerNotice = null
    if (state.activeTab === 'video') renderVideo(panelOf('video'))
    try {
      const result = normalizePowerActionResult(
        await call('system_power_schedule_shutdown', { minutes })
      )
      if (!result) {
        state.powerActionError = 'Não foi possível agendar o desligamento. Tente novamente.'
      } else {
        state.power = result.status
        state.powerNow = Date.now()
        if (result.ok) {
          const clock = result.status.shutdownAt
            ? formatShutdownClock(result.status.shutdownAt)
            : '--:--'
          state.powerNotice = {
            tone: 'success',
            message: `Desligamento agendado para ${clock} (${minutes} min).`
          }
        } else {
          state.powerActionError =
            result.error || 'Não foi possível agendar o desligamento. Tente novamente.'
        }
      }
    } catch (err) {
      state.powerActionError = errorMessage(
        err,
        'Não foi possível agendar o desligamento. Tente novamente.'
      )
    } finally {
      state.powerBusy = false
    }
    await loadPowerSchedule()
    if (!state.destroyed) renderVideo(panelOf('video'))
  }

  async function cancelPowerShutdown() {
    if (state.powerBusy) return
    state.powerBusy = true
    state.powerActionError = null
    state.powerNotice = null
    if (state.activeTab === 'video') renderVideo(panelOf('video'))
    try {
      const result = normalizePowerActionResult(await call('system_power_cancel_shutdown'))
      if (!result) {
        state.powerActionError = 'Não foi possível cancelar o desligamento. Tente novamente.'
      } else {
        state.power = result.status
        state.powerNow = Date.now()
        if (result.ok) {
          state.powerNotice = { tone: 'success', message: 'Desligamento cancelado.' }
        } else {
          state.powerActionError =
            result.error || 'Não foi possível cancelar o desligamento. Tente novamente.'
        }
      }
    } catch (err) {
      state.powerActionError = errorMessage(
        err,
        'Não foi possível cancelar o desligamento. Tente novamente.'
      )
    } finally {
      state.powerBusy = false
    }
    await loadPowerSchedule()
    if (!state.destroyed) renderVideo(panelOf('video'))
  }

  function videoErrorMessage(err, fallback) {
    const text = errorMessage(err)
    return text && text !== 'Não foi possível concluir a ação.' ? text : fallback
  }

  async function applyVideoMode(display, width, height, refreshHz) {
    if (state.videoBusy || state.videoPending) return
    const previous = {
      width: display.width,
      height: display.height,
      refreshHz: display.refreshHz
    }
    state.videoBusy = true
    state.videoNotice = null
    renderVideo(panelOf('video'))
    try {
      const ticket = await call('system_video_mode_set', {
        payload: { displayId: display.id, width, height, refreshHz }
      })
      await reloadVideoData()
      state.videoBusy = false
      state.videoSelectedId = display.id
      const appliedLabel = `${width} × ${height} · ${refreshHz} Hz`
      const successMessage = `${display.name}: ${appliedLabel}.`
      if (ticket && typeof ticket.id === 'number') {
        state.videoPending = {
          id: ticket.id,
          deadline: Number(ticket.deadline) || Date.now() + 10_000,
          subject: display.name,
          appliedLabel,
          restoreLabel: `${previous.width} × ${previous.height} · ${previous.refreshHz} Hz`,
          restoreTarget: 'tela',
          successMessage
        }
        openDisplayConfirmModal()
      } else {
        state.videoNotice = { tone: 'success', message: successMessage }
      }
    } catch (err) {
      state.videoBusy = false
      await reloadVideoData()
      state.videoNotice = {
        tone: 'danger',
        message: videoErrorMessage(
          err,
          'Não foi possível alterar a resolução de tela. Tente novamente.'
        )
      }
    }
    renderVideo(panelOf('video'))
  }

  async function applyVideoScale(display, percent) {
    if (state.videoBusy || state.videoPending) return
    const previousPercent = display.scale?.current ?? percent
    state.videoBusy = true
    state.videoNotice = null
    renderVideo(panelOf('video'))
    try {
      const ticket = await call('system_video_scale_set', {
        payload: { displayId: display.id, percent }
      })
      await reloadVideoData()
      state.videoBusy = false
      state.videoSelectedId = display.id
      const successMessage = `Escala de ${display.name} alterada para ${percent}%.`
      if (ticket && typeof ticket.id === 'number') {
        state.videoPending = {
          id: ticket.id,
          deadline: Number(ticket.deadline) || Date.now() + 10_000,
          subject: `Escala de ${display.name}`,
          appliedLabel: `${percent}%`,
          restoreLabel: `${previousPercent}%`,
          restoreTarget: 'escala',
          successMessage
        }
        openDisplayConfirmModal()
      } else {
        state.videoNotice = { tone: 'success', message: successMessage }
      }
    } catch (err) {
      state.videoBusy = false
      await reloadVideoData()
      state.videoNotice = {
        tone: 'danger',
        message: videoErrorMessage(
          err,
          'Não foi possível alterar a escala da tela. Tente novamente.'
        )
      }
    }
    renderVideo(panelOf('video'))
  }

  async function activatePowerPlan(plan) {
    if (state.videoBusy || state.videoPending) return
    state.videoBusy = true
    state.videoNotice = null
    renderVideo(panelOf('video'))
    try {
      const active = await call('system_video_power_plan_set', {
        payload: { id: plan.id }
      })
      await reloadVideoData()
      state.videoBusy = false
      showToast('success', `Plano de energia alterado para ${active?.name || plan.name}.`)
    } catch (err) {
      state.videoBusy = false
      await reloadVideoData()
      showToast('error', videoErrorMessage(err, 'Não foi possível alterar o plano de energia.'))
    }
    renderVideo(panelOf('video'))
  }

  function updateVideoCountdown() {
    const pending = state.videoPending
    const element = state.videoCountdownEl
    if (!pending || !element) return
    const remainingMs = Math.max(0, Number(pending.deadline || 0) - Date.now())
    if (remainingMs <= 0) {
      element.textContent = 'Revertendo…'
      return
    }
    element.textContent = `Voltando em ${Math.ceil(remainingMs / 1000)} s…`
  }

  function stopVideoCountdown() {
    if (state.videoCountdownTimer !== null) {
      try {
        if (win && typeof win.clearTimeout === 'function') {
          win.clearTimeout(state.videoCountdownTimer)
        } else {
          clearTimeout(state.videoCountdownTimer)
        }
      } catch {
        // best-effort
      }
      state.videoCountdownTimer = null
    }
  }

  function startVideoCountdown() {
    stopVideoCountdown()
    updateVideoCountdown()
    const schedule =
      win && typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout
    const tick = () => {
      if (!state.videoPending || !state.videoCountdownEl) return
      updateVideoCountdown()
      const remainingMs = Math.max(0, Number(state.videoPending?.deadline || 0) - Date.now())
      if (remainingMs > 0) state.videoCountdownTimer = schedule(tick, 250)
    }
    state.videoCountdownTimer = schedule(tick, 250)
  }

  function openDisplayConfirmModal() {
    const pending = state.videoPending
    if (!pending) return
    stopVideoCountdown()
    const countdown = createEl(doc, 'p', 'kolnd-meu-pc__countdown', '')
    countdown.setAttribute('role', 'timer')
    countdown.setAttribute('aria-live', 'polite')
    state.videoCountdownEl = countdown
    startVideoCountdown()
    const modal = openModal({
      title: 'Manter estas configurações?',
      description: `Aplicado em ${pending.subject}: ${pending.appliedLabel}.`,
      closeLabel: 'Reverter alteração',
      content: [
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__note',
          `A ${pending.restoreTarget} voltará para ${pending.restoreLabel} em 10 s.`
        ),
        countdown
      ],
      actions: [
        {
          key: 'cancel',
          label: 'Reverter agora',
          variant: 'secondary',
          cancel: true,
          closeOnClick: false,
          onClick: ({ close }) => {
            void handleVideoRevert(close)
          }
        },
        {
          key: 'confirm',
          label: 'Manter alteração',
          variant: 'primary',
          primary: true,
          closeOnClick: false,
          onClick: ({ close }) => {
            void handleVideoConfirm(close)
          }
        }
      ],
      onClose: (info) => {
        state.videoConfirmModal = null
        state.videoCountdownEl = null
        stopVideoCountdown()
        const reason = info?.reason
        if (
          reason === 'confirm' ||
          reason === 'revert' ||
          reason === 'timeout' ||
          reason === 'destroy'
        ) {
          return
        }
        if (state.videoPending) {
          state.videoPending = null
          void call('system_video_change_revert')
            .catch(() => {})
            .finally(async () => {
              await reloadVideoData()
              renderVideo(panelOf('video'))
            })
        }
      }
    })
    state.videoConfirmModal = modal
  }

  async function handleVideoConfirm(close) {
    const pending = state.videoPending
    if (!pending || state.videoBusy) return
    state.videoBusy = true
    try {
      const result = await call('system_video_change_confirm')
      state.videoPending = null
      state.videoBusy = false
      if (typeof close === 'function') close('confirm')
      await reloadVideoData()
      state.videoNotice = result?.confirmed
        ? { tone: 'success', message: pending.successMessage }
        : {
            tone: 'danger',
            message: 'O tempo para confirmar terminou — a alteração foi revertida.'
          }
    } catch (err) {
      state.videoBusy = false
      state.videoNotice = {
        tone: 'danger',
        message: 'Não foi possível confirmar a alteração. Aguarde a reversão automática.'
      }
      showToast('error', errorMessage(err))
    }
    renderVideo(panelOf('video'))
  }

  async function handleVideoRevert(close) {
    const pending = state.videoPending
    if (!pending || state.videoBusy) return
    state.videoBusy = true
    try {
      const result = await call('system_video_change_revert')
      state.videoPending = null
      state.videoBusy = false
      if (typeof close === 'function') close('revert')
      await reloadVideoData()
      state.videoNotice =
        result?.ok === false
          ? {
              tone: 'danger',
              message:
                result.error ||
                'Não foi possível reverter a alteração. Verifique as configurações de tela.'
            }
          : { tone: 'success', message: 'Alteração revertida.' }
    } catch (err) {
      state.videoBusy = false
      await reloadVideoData()
      state.videoNotice = {
        tone: 'danger',
        message: 'Não foi possível reverter a alteração agora. Aguarde a reversão automática.'
      }
      showToast('error', errorMessage(err))
    }
    renderVideo(panelOf('video'))
  }

  function handleDisplayRevertedEvent(event) {
    const payload = event?.payload ?? event ?? {}
    const pending = state.videoPending
    if (!pending || payload.changeId !== pending.id) return
    state.videoPending = null
    state.videoCountdownEl = null
    stopVideoCountdown()
    const modal = state.videoConfirmModal
    state.videoConfirmModal = null
    if (modal) {
      try {
        modal.close('timeout')
      } catch {
        // best-effort
      }
    }
    void (async () => {
      await reloadVideoData()
      state.videoNotice = payload.ok
        ? {
            tone: 'success',
            message: 'Nenhuma confirmação em 10 s — voltamos para a configuração anterior.'
          }
        : {
            tone: 'danger',
            message:
              payload.error ||
              'Não foi possível reverter a alteração. Verifique as configurações de tela.'
          }
      renderVideo(panelOf('video'))
    })()
  }

  // ── Atualizações (winget) ──────────────────────────────────────────────

  const WINGET_OUTCOME_LABELS = Object.freeze({
    aguardando: 'Aguardando…',
    atualizando: 'Atualizando…',
    concluido: 'Concluído',
    erro: 'Erro',
    cancelado: 'Cancelado'
  })

  async function loadWinget(force = false) {
    const panel = panelOf('winget')
    // Recarregar a aba (ou a lista após um lote) descarta a seleção anterior:
    // os itens são re-fetchados e a seleção vive apenas na memória da tela.
    state.wingetSelected = new Set()
    try {
      state.winget = await call('system_winget_list', { force: Boolean(force) })
    } finally {
      state.wingetBusyId = null
      state.wingetRunning = false
    }
    renderWinget(panel)
  }

  function toggleWingetSelection(id) {
    if (state.wingetRunning || state.wingetBusyId) return
    if (typeof id !== 'string' || !id) return
    const next = new Set(state.wingetSelected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    state.wingetSelected = next
    renderWinget(panelOf('winget'))
    focusWingetCheckbox(id)
  }

  function focusWingetCheckbox(id) {
    const panel = panelOf('winget')
    if (!panel) return
    for (const node of panel.querySelectorAll('.kolnd-winget-check')) {
      if (node.getAttribute('data-winget-id') !== id) continue
      if (typeof node.focus === 'function') node.focus()
      return
    }
  }

  function renderWinget(panel) {
    clearNode(panel)
    const result = state.winget || {}
    const items = Array.isArray(result.items) ? result.items : []
    const running = Boolean(state.wingetRunning)
    const busyOrRunning = running || Boolean(state.wingetBusyId)
    if (state.wingetSelected.size > 0) {
      const validIds = new Set(items.map((item) => item.id))
      const kept = new Set()
      for (const id of state.wingetSelected) {
        if (validIds.has(id)) kept.add(id)
      }
      state.wingetSelected = kept
    }
    const headBar = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    const summary = createEl(doc, 'p', 'kolnd-meu-pc__note', describeWingetList(result))
    const checkGroup = createButton({
      doc,
      label: 'Verificar atualizações agora',
      variant: 'primary',
      onClick: async () => {
        clearNode(panel)
        setPanelBusy(panel, true)
        panel.append(createLoadingNode('Consultando o winget…'))
        try {
          await loadWinget(true)
          setPanelBusy(panel, false)
        } catch (err) {
          showPanelError(panel, errorMessage(err), () => loadTab('winget', true))
        }
      }
    })
    checkGroup.button.disabled = running
    const cancelGroup = createButton({
      doc,
      label: 'Cancelar atualização em andamento',
      variant: 'subtle-danger',
      onClick: async () => {
        if (state.wingetRunning) state.wingetCancelRequested = true
        try {
          const cancelResult = await call('system_winget_cancel')
          if (cancelResult?.ok) showToast('info', 'Cancelamento solicitado ao winget.')
          else showToast('error', cancelResult?.error || 'Nenhuma atualização em andamento.')
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    headBar.append(summary, checkGroup, cancelGroup)
    if (result.ok && items.length > 0) {
      const upgradeAllGroup = createButton({
        doc,
        label: `Atualizar todos (${items.length})`,
        variant: 'secondary',
        onClick: () => {
          void upgradeAll()
        }
      })
      upgradeAllGroup.button.disabled = busyOrRunning
      headBar.append(upgradeAllGroup)

      const selectedCount = state.wingetSelected.size
      const selectionBar = createEl(doc, 'div', 'kolnd-winget-selection')
      selectionBar.setAttribute('role', 'group')
      selectionBar.setAttribute('aria-label', 'Atualização em lote')
      const selectionCount = createEl(
        doc,
        'span',
        'kolnd-winget-selection__count tnum',
        describeWingetSelection(selectedCount)
      )
      selectionCount.setAttribute('role', 'status')
      selectionCount.setAttribute('aria-live', 'polite')
      const upgradeSelectedGroup = createButton({
        doc,
        label: 'Atualizar selecionados',
        variant: 'primary',
        ariaLabel: 'Atualizar selecionados',
        onClick: () => {
          void upgradeSelected()
        }
      })
      upgradeSelectedGroup.button.disabled = busyOrRunning || selectedCount === 0
      if (selectedCount === 0) {
        upgradeSelectedGroup.button.title =
          'Selecione ao menos uma atualização para atualizar em lote.'
      }
      selectionBar.append(selectionCount, upgradeSelectedGroup)
      headBar.append(selectionBar)
    }
    panel.append(headBar)

    if (state.wingetSummary) {
      const tone = state.wingetSummary.tone || 'ok'
      const banner = createEl(
        doc,
        'p',
        `kolnd-meu-pc__notice kolnd-meu-pc__notice--${tone === 'ok' ? 'success' : tone === 'warning' ? 'warning' : 'danger'}`,
        state.wingetSummary.text
      )
      banner.setAttribute('role', 'status')
      panel.append(banner)
    }

    if (!result.ok) {
      if (result.wingetMissing) {
        panel.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__empty',
            'Instale o Gerenciador de Aplicativos (winget) para listar e aplicar atualizações.'
          )
        )
      } else {
        const retry = createButton({
          doc,
          label: 'Tentar novamente',
          variant: 'secondary',
          onClick: () => {
            void loadTab('winget', true)
          }
        })
        panel.append(retry)
      }
      return
    }
    if (items.length === 0) {
      panel.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          'Todos os programas gerenciados pelo winget estão em dia.'
        )
      )
      return
    }

    if (running) {
      const total = Math.max(1, Number(state.wingetTotal) || items.length)
      const done = Math.min(total, Number(state.wingetDone) || 0)
      const progressWrap = createEl(doc, 'div', 'kolnd-meu-pc__section')
      const progress = createEl(doc, 'progress', 'kolnd-meu-pc__progress')
      progress.setAttribute('max', String(total))
      progress.value = done
      progress.setAttribute('role', 'progressbar')
      progress.setAttribute('aria-label', 'Progresso das atualizações')
      progress.setAttribute('aria-valuemin', '0')
      progress.setAttribute('aria-valuemax', String(total))
      progress.setAttribute('aria-valuenow', String(done))
      progress.setAttribute('aria-valuetext', `${done} de ${total} concluídos`)
      const current = items.find((item) => item.id === state.wingetBusyId)
      const status = createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta tnum',
        current
          ? `Atualizando: ${current.name || current.id} (${done + 1} de ${total})`
          : `${done}/${total} concluídos`
      )
      status.setAttribute('role', 'status')
      progressWrap.append(progress, status)
      panel.append(progressWrap)
    }

    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list kolnd-winget-list')
    list.setAttribute('aria-label', 'Atualizações disponíveis')
    for (const item of items) {
      const busy = state.wingetBusyId === item.id
      const selected = state.wingetSelected.has(item.id)
      const li = createEl(
        doc,
        'li',
        `kolnd-meu-pc__item surface-card kolnd-winget-item${selected ? ' kolnd-winget-item--selected' : ''}${busy ? ' kolnd-winget-item--busy' : ''}`
      )
      li.setAttribute('data-winget-id', item.id)
      li.setAttribute('data-selected', selected ? 'true' : 'false')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head kolnd-winget-item__head')
      const checkbox = createEl(doc, 'button', 'kolnd-winget-check')
      checkbox.type = 'button'
      checkbox.setAttribute('role', 'checkbox')
      checkbox.setAttribute('aria-checked', selected ? 'true' : 'false')
      checkbox.setAttribute('aria-label', `Selecionar atualização ${item.name || item.id}`)
      checkbox.setAttribute('data-winget-id', item.id)
      checkbox.disabled = busyOrRunning
      const mark = createEl(doc, 'span', 'kolnd-winget-check__mark', '✓')
      mark.setAttribute('aria-hidden', 'true')
      checkbox.append(mark)
      checkbox.addEventListener('click', () => toggleWingetSelection(item.id))
      head.append(checkbox)
      head.append(createEl(doc, 'strong', 'kolnd-meu-pc__item-title', item.name || item.id))
      const outcome = state.wingetOutcomes?.[item.id]
      if (outcome) {
        const tone =
          outcome.status === 'concluido'
            ? 'success'
            : outcome.status === 'erro'
              ? 'danger'
              : outcome.status === 'cancelado' || outcome.status === 'aguardando'
                ? 'warning'
                : 'accent'
        head.append(createBadge(doc, WINGET_OUTCOME_LABELS[outcome.status] || outcome.status, tone))
      }
      li.append(head)
      li.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          `${item.id} • ${item.currentVersion || '?'} → ${item.availableVersion}`
        )
      )
      const upgradeGroup = createButton({
        doc,
        label: busy ? 'Atualizando…' : 'Atualizar',
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          void upgradeSingle(item)
        }
      })
      upgradeGroup.button.disabled = busyOrRunning
      li.append(upgradeGroup)
      if (
        outcome &&
        (outcome.status === 'erro' || outcome.status === 'cancelado') &&
        (outcome.error || outcome.log)
      ) {
        const details = createEl(doc, 'details', 'kolnd-meu-pc__details')
        const summaryNode = createEl(doc, 'summary', null, 'Detalhes')
        details.append(summaryNode)
        if (outcome.exitCode !== undefined && outcome.exitCode !== null) {
          details.append(
            createEl(doc, 'p', 'kolnd-meu-pc__meta', `Código de saída: ${outcome.exitCode}`)
          )
        }
        if (outcome.error) {
          details.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', outcome.error))
        }
        if (outcome.log) {
          details.append(createEl(doc, 'pre', 'kolnd-meu-pc__log', outcome.log))
        }
        li.append(details)
      }
      list.append(li)
    }
    panel.append(list)
  }

  async function upgradeSingle(item) {
    if (state.wingetBusyId || state.wingetRunning) return
    state.wingetBusyId = item.id
    state.wingetOutcomes = {
      ...state.wingetOutcomes,
      [item.id]: { status: 'atualizando' }
    }
    renderWinget(panelOf('winget'))
    try {
      const upgradeResult = await call('system_winget_upgrade', { payload: { id: item.id } })
      if (upgradeResult?.ok) {
        state.wingetOutcomes = {
          ...state.wingetOutcomes,
          [item.id]: {
            status: 'concluido',
            exitCode: upgradeResult.exitCode ?? null,
            log: upgradeResult.log || ''
          }
        }
        showToast('success', `${item.name || item.id} atualizado com sucesso.`)
      } else {
        const cancelled = Boolean(upgradeResult?.cancelled)
        const message = upgradeResult?.error || 'Não foi possível atualizar este pacote.'
        state.wingetOutcomes = {
          ...state.wingetOutcomes,
          [item.id]: {
            status: cancelled ? 'cancelado' : 'erro',
            error: message,
            exitCode: upgradeResult?.exitCode ?? null,
            log: upgradeResult?.log || ''
          }
        }
        showToast('error', message)
      }
    } catch (err) {
      const message = errorMessage(err)
      state.wingetOutcomes = {
        ...state.wingetOutcomes,
        [item.id]: { status: 'erro', error: message, exitCode: null, log: '' }
      }
      showToast('error', message)
    } finally {
      state.wingetBusyId = null
      try {
        await loadWinget(true)
      } catch {
        renderWinget(panelOf('winget'))
      }
    }
  }

  async function upgradeAll() {
    const current = state.winget || {}
    const items = Array.isArray(current.items) ? current.items : []
    if (items.length === 0) return
    await runWingetBatch(items, { summaryPrefix: 'Fila concluída', preserveOutcomes: false })
  }

  async function upgradeSelected() {
    const current = state.winget || {}
    const items = Array.isArray(current.items) ? current.items : []
    const selectedItems = items.filter((item) => state.wingetSelected.has(item.id))
    if (selectedItems.length === 0) return
    await runWingetBatch(selectedItems, {
      summaryPrefix: 'Lote concluído',
      preserveOutcomes: true
    })
  }

  async function runWingetBatch(items, options = {}) {
    if (state.wingetRunning || state.wingetBusyId) return
    const list = Array.isArray(items) ? items.filter((item) => item && item.id) : []
    if (list.length === 0) return
    const summaryPrefix =
      typeof options.summaryPrefix === 'string' && options.summaryPrefix.trim()
        ? options.summaryPrefix.trim()
        : 'Fila concluída'
    state.wingetRunning = true
    state.wingetCancelRequested = false
    state.wingetSummary = null
    state.wingetTotal = list.length
    state.wingetDone = 0
    const waitingOutcomes = Object.fromEntries(
      list.map((item) => [item.id, { status: 'aguardando' }])
    )
    state.wingetOutcomes = options.preserveOutcomes
      ? { ...state.wingetOutcomes, ...waitingOutcomes }
      : waitingOutcomes
    renderWinget(panelOf('winget'))

    let okCount = 0
    let errorCount = 0
    let cancelledCount = 0
    for (const item of list) {
      if (state.wingetCancelRequested) break
      state.wingetBusyId = item.id
      state.wingetOutcomes = {
        ...state.wingetOutcomes,
        [item.id]: { status: 'atualizando' }
      }
      renderWinget(panelOf('winget'))
      try {
        const result = await call('system_winget_upgrade', { payload: { id: item.id } })
        if (result?.ok) {
          okCount += 1
          state.wingetOutcomes = {
            ...state.wingetOutcomes,
            [item.id]: {
              status: 'concluido',
              exitCode: result.exitCode ?? null,
              log: result.log || ''
            }
          }
        } else if (result?.cancelled) {
          cancelledCount += 1
          state.wingetCancelRequested = true
          state.wingetOutcomes = {
            ...state.wingetOutcomes,
            [item.id]: {
              status: 'cancelado',
              error: result.error,
              exitCode: result.exitCode ?? null,
              log: result.log || ''
            }
          }
        } else {
          errorCount += 1
          state.wingetOutcomes = {
            ...state.wingetOutcomes,
            [item.id]: {
              status: 'erro',
              error: result?.error || 'Não foi possível atualizar este pacote.',
              exitCode: result?.exitCode ?? null,
              log: result?.log || ''
            }
          }
        }
      } catch (err) {
        errorCount += 1
        state.wingetOutcomes = {
          ...state.wingetOutcomes,
          [item.id]: { status: 'erro', error: errorMessage(err), exitCode: null, log: '' }
        }
      }
      state.wingetDone += 1
      state.wingetBusyId = null
      renderWinget(panelOf('winget'))
    }

    state.wingetRunning = false
    state.wingetCancelRequested = false
    const parts = [`${okCount} atualizado(s)`]
    if (cancelledCount > 0) parts.push(`${cancelledCount} cancelado(s)`)
    if (errorCount > 0) parts.push(`${errorCount} com erro`)
    const tone = errorCount > 0 || cancelledCount > 0 ? (okCount > 0 ? 'warning' : 'error') : 'ok'
    state.wingetSummary = { text: `${summaryPrefix}: ${parts.join(', ')}.`, tone }
    showToast(
      tone === 'ok' ? 'success' : tone === 'warning' ? 'info' : 'error',
      state.wingetSummary.text
    )
    try {
      await loadWinget(true)
    } catch {
      renderWinget(panelOf('winget'))
    }
    const remaining = new Set(
      (Array.isArray(state.winget?.items) ? state.winget.items : []).map((item) => item.id)
    )
    const kept = {}
    for (const [id, outcome] of Object.entries(state.wingetOutcomes)) {
      if ((outcome.status === 'erro' || outcome.status === 'cancelado') && remaining.has(id)) {
        kept[id] = outcome
      }
    }
    state.wingetOutcomes = kept
    renderWinget(panelOf('winget'))
  }

  // ── Rede (teste de download, upload e ping) ───────────────────────────

  async function loadNetwork() {
    const panel = panelOf('network')
    renderNetwork(panel)
  }

  function renderNetwork(panel) {
    if (!panel) return
    clearNode(panel)
    const host = createEl(doc, 'div', 'kolnd-network')
    state.speedtest.host = host
    renderSpeedTest(host)
    panel.append(host)
  }

  function updateSpeedTestStageNodes() {
    const refs = state.speedtest.refs
    if (!refs || !refs.stageEls) return
    const st = state.speedtest
    const current = st.progress
    const phase = current?.phase ?? null
    const latencies = (Array.isArray(st.samples) ? st.samples : [])
      .map((sample) => sample?.latencyMs)
      .filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
    const averageLatency =
      latencies.length > 0
        ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
        : null
    const setStage = (key, stateName, value) => {
      const stage = refs.stageEls[key]
      if (!stage) return
      stage.row.dataset.state = stateName
      if (stage.valueEl) stage.valueEl.textContent = value
    }
    setStage(
      'ping',
      phase ? 'done' : 'current',
      phase
        ? averageLatency === null
          ? 'Concluído'
          : formatSpeedTestLatency(averageLatency)
        : 'Medindo…'
    )
    setStage(
      'download',
      !phase ? 'pending' : phase === 'download' ? 'current' : 'done',
      phase === 'download'
        ? `${current.percent}% · ${formatSpeedTestMbps(current.mbps)}`
        : phase === 'upload'
          ? 'Concluído'
          : 'Aguardando'
    )
    setStage(
      'upload',
      phase === 'upload' ? 'current' : 'pending',
      phase === 'upload'
        ? `${current.percent}% · ${formatSpeedTestMbps(current.mbps)}`
        : 'Aguardando'
    )
  }

  function updateSpeedTestProgressNodes(progress) {
    const refs = state.speedtest.refs
    if (!refs || !refs.statusEl) return
    const st = state.speedtest
    const current = progress ?? st.progress
    const totalRounds = Math.max(1, Number(st.rounds) || SPEED_TEST_ROUNDS)
    const round = Math.min(totalRounds, Math.max(1, Number(st.round) || 1))
    if (!current) {
      refs.statusEl.textContent = `Rodada ${round} de ${totalRounds} · Conectando ao servidor neutro…`
      if (refs.progressEl) {
        refs.progressEl.value = 0
        refs.progressEl.setAttribute('aria-valuenow', '0')
        refs.progressEl.setAttribute('aria-label', 'Progresso do ping')
      }
      if (refs.detailEl) {
        refs.detailEl.textContent =
          'O primeiro ~20% de cada rodada é descartado como aquecimento; nada é salvo.'
      }
      updateSpeedTestStageNodes()
      return
    }
    const phaseLabel = current.phase === 'upload' ? 'Enviando' : 'Baixando'
    refs.statusEl.textContent = `Rodada ${round} de ${totalRounds} · ${phaseLabel}… ${current.percent}% · ${formatSpeedTestMbps(current.mbps)}`
    if (refs.progressEl) {
      refs.progressEl.value = current.percent
      refs.progressEl.setAttribute('aria-valuenow', String(current.percent))
      refs.progressEl.setAttribute('aria-label', `Progresso do ${current.phase}`)
    }
    if (refs.detailEl) {
      const elapsed = formatDecimal(Math.max(0, Number(current.elapsedMs) || 0) / 1000, 1)
      const total = formatDecimal(Math.max(0, Number(current.totalMs) || 0) / 1000, 1)
      refs.detailEl.textContent = `${formatBytes(current.bytes)} · ${elapsed} s de ${total} s · o primeiro ~20% do tempo é descartado`
    }
    updateSpeedTestStageNodes()
  }

  function renderSpeedTest(host) {
    if (!host) return
    clearNode(host)
    const st = state.speedtest
    const totalRounds = Math.max(1, Number(st.rounds) || SPEED_TEST_ROUNDS)
    const round = Math.min(totalRounds, Math.max(1, Number(st.round) || 1))
    const card = createEl(doc, 'section', 'kolnd-network__card surface-card')
    card.setAttribute('aria-label', 'Teste de rede')
    card.setAttribute('aria-busy', st.running ? 'true' : 'false')
    const head = createEl(doc, 'div', 'kolnd-network__head')
    const heading = createEl(doc, 'div', 'kolnd-network__heading')
    heading.append(createEl(doc, 'h3', 'kolnd-network__title', 'Teste de rede'))
    heading.append(
      createEl(
        doc,
        'p',
        'kolnd-network__note',
        `Mede download e upload em Mbps e ping em ms com ${totalRounds} rodadas para uma média mais estável. Só roda quando você confirma; nenhum dado pessoal é enviado ou salvo.`
      )
    )
    head.append(heading, createBadge(doc, 'Sob demanda', 'accent'))
    card.append(head)

    if (st.running) {
      const wrap = createEl(doc, 'div', 'kolnd-network__running')
      const status = createEl(
        doc,
        'p',
        'kolnd-network__status',
        `Rodada ${round} de ${totalRounds} · Conectando ao servidor neutro…`
      )
      status.setAttribute('role', 'status')
      status.setAttribute('aria-live', 'polite')
      const progress = createEl(doc, 'progress', 'kolnd-network__progress')
      progress.max = 100
      progress.value = 0
      progress.setAttribute('role', 'progressbar')
      progress.setAttribute('aria-valuemin', '0')
      progress.setAttribute('aria-valuemax', '100')
      progress.setAttribute('aria-valuenow', '0')
      progress.setAttribute('aria-label', 'Progresso do ping')
      const stages = createEl(doc, 'ul', 'kolnd-network__stages')
      stages.setAttribute('role', 'list')
      stages.setAttribute('aria-label', 'Etapas do teste de rede')
      const stageEls = {}
      const addStage = (key, label) => {
        const row = createEl(doc, 'li', 'kolnd-network__stage')
        row.dataset.stage = key
        row.dataset.state = 'pending'
        row.append(
          createEl(doc, 'span', 'kolnd-network__stage-label', label),
          createEl(doc, 'span', 'kolnd-network__stage-value', 'Aguardando')
        )
        stageEls[key] = { row, valueEl: row.querySelector('.kolnd-network__stage-value') }
        stages.append(row)
      }
      addStage('ping', 'Ping')
      addStage('download', 'Download')
      addStage('upload', 'Upload')
      const detail = createEl(
        doc,
        'p',
        'kolnd-network__meta',
        'O primeiro ~20% de cada rodada é descartado como aquecimento; nada é salvo.'
      )
      const cancelGroup = createButton({
        doc,
        label: st.cancelling ? 'Cancelando…' : 'Cancelar',
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          void cancelSpeedTest(host)
        }
      })
      cancelGroup.button.disabled = Boolean(st.cancelling)
      wrap.append(status, progress, stages, detail, cancelGroup)
      card.append(wrap)
      st.refs = {
        statusEl: status,
        progressEl: progress,
        detailEl: detail,
        stageEls,
        cancelButton: cancelGroup.button
      }
      updateSpeedTestProgressNodes(st.progress)
    } else {
      st.refs = null
      if (st.confirming) {
        const confirmWrap = createEl(doc, 'div', 'kolnd-network__confirm')
        confirmWrap.append(
          createEl(
            doc,
            'p',
            'kolnd-network__note',
            `O teste baixa e envia bytes anônimos a um servidor neutro (Cloudflare Speed) em ${totalRounds} rodadas (~30 s no total; download ~5 s e upload ~4 s por rodada) e mede também o ping. Nenhum dado pessoal é enviado ou salvo; o resultado não é gravado em disco.`
          )
        )
        const confirmActions = createEl(doc, 'div', 'kolnd-network__actions')
        const startGroup = createButton({
          doc,
          label: 'Iniciar teste',
          variant: 'primary',
          onClick: () => {
            void startSpeedTest(host)
          }
        })
        const dismissGroup = createButton({
          doc,
          label: 'Agora não',
          variant: 'ghost',
          onClick: () => {
            state.speedtest.confirming = false
            renderSpeedTest(host)
          }
        })
        confirmActions.append(startGroup, dismissGroup)
        confirmWrap.append(confirmActions)
        card.append(confirmWrap)
      } else {
        const hasOutcome = Boolean(st.result || st.error || st.notice)
        if (!hasOutcome) {
          card.append(
            createEl(
              doc,
              'p',
              'kolnd-network__empty',
              'Nenhum teste de rede realizado ainda. Use "Testar rede" para medir download, upload e ping.'
            )
          )
        }
        const actions = createEl(doc, 'div', 'kolnd-network__actions')
        const testGroup = createButton({
          doc,
          label: st.error ? 'Tentar novamente' : 'Testar rede',
          variant: 'secondary',
          onClick: () => {
            if (state.speedtest.running) return
            state.speedtest.confirming = true
            state.speedtest.error = null
            state.speedtest.notice = null
            renderSpeedTest(host)
          }
        })
        actions.append(testGroup)
        card.append(actions)
        card.append(
          createEl(
            doc,
            'p',
            'kolnd-network__meta',
            `O teste roda ${totalRounds} rodadas (~30 s no total), com download de ~5 s e upload de ~4 s em cada uma, e usa a média para download, upload e ping. Em conexões rápidas pode transferir centenas de MB.`
          )
        )
      }
      if (st.error) {
        const alert = createEl(
          doc,
          'p',
          'kolnd-meu-pc__notice kolnd-meu-pc__notice--danger',
          st.error
        )
        alert.setAttribute('role', 'alert')
        card.append(alert)
      }
      if (st.notice) {
        const notice = createEl(
          doc,
          'p',
          'kolnd-meu-pc__notice kolnd-meu-pc__notice--success',
          st.notice
        )
        notice.setAttribute('role', 'status')
        card.append(notice)
      }
      const result = st.result
      if (
        result &&
        (result.downloadMbps !== null || result.uploadMbps !== null || result.latencyMs !== null)
      ) {
        const resultRounds = Math.max(1, Number(st.resultRounds) || 1)
        const jitter =
          result.jitterMs !== null && result.jitterMs !== undefined
            ? ` · jitter ${Math.round(result.jitterMs)} ms`
            : ''
        const pingDetail = `${resultRounds > 1 ? `Média de ${resultRounds} rodadas` : 'Latência medida'}${jitter}`
        const results = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-network__results')
        results.append(
          createInfoCard(
            doc,
            'Download',
            formatSpeedTestMbps(result.downloadMbps),
            speedTestMeasurementDetail(result.downloadBytes, result.downloadMs)
          ),
          createInfoCard(
            doc,
            'Upload',
            formatSpeedTestMbps(result.uploadMbps),
            speedTestMeasurementDetail(result.uploadBytes, result.uploadMs)
          ),
          createInfoCard(doc, 'Ping', formatSpeedTestLatency(result.latencyMs), pingDetail)
        )
        card.append(results)
        card.append(
          createEl(
            doc,
            'p',
            'kolnd-network__meta',
            'O resultado é descartado ao fechar a aba e não é salvo em disco.'
          )
        )
      }
    }
    host.append(card)
  }

  function renderSpeedTestIfCurrent(host) {
    const target = state.speedtest.host ?? host
    if (target) renderSpeedTest(target)
  }

  async function startSpeedTest(host) {
    const st = state.speedtest
    if (st.running) return
    st.confirming = false
    st.running = true
    st.cancelling = false
    st.rounds = SPEED_TEST_ROUNDS
    st.round = 1
    st.progress = null
    st.samples = []
    st.resultRounds = 0
    st.result = null
    st.error = null
    st.notice = null
    renderSpeedTest(host)
    const finish = () => {
      st.running = false
      st.cancelling = false
      st.progress = null
      st.refs = null
    }
    try {
      for (let round = 1; round <= SPEED_TEST_ROUNDS; round += 1) {
        if (state.destroyed) return
        st.round = round
        st.progress = null
        if (round > 1) renderSpeedTestIfCurrent(host)
        const raw = await call('system_speedtest_start')
        if (state.destroyed) return
        const result = normalizeSpeedTestResult(raw)
        if (!result) {
          finish()
          st.result = null
          st.resultRounds = 0
          st.error = 'O teste de rede respondeu em um formato inesperado.'
          renderSpeedTestIfCurrent(host)
          return
        }
        if (result.cancelled) {
          finish()
          st.result = null
          st.resultRounds = 0
          st.notice = 'Teste de rede cancelado; nenhum resultado foi salvo.'
          renderSpeedTestIfCurrent(host)
          return
        }
        if (!result.ok) {
          const samples = [...st.samples, result]
          const aggregate = aggregateSpeedTestRounds(
            samples,
            result.error || 'O teste de rede não foi concluído.'
          )
          const normalized = aggregate ? normalizeSpeedTestResult(aggregate) : null
          const usableSamples = samples.filter(
            (sample) =>
              typeof sample.downloadMbps === 'number' ||
              typeof sample.uploadMbps === 'number' ||
              typeof sample.latencyMs === 'number'
          ).length
          finish()
          st.result = normalized
          st.resultRounds = normalized ? usableSamples : 0
          st.error = result.error || 'O teste de rede não foi concluído.'
          renderSpeedTestIfCurrent(host)
          return
        }
        st.samples.push(result)
      }
      const aggregate = aggregateSpeedTestRounds(st.samples)
      const normalized = aggregate ? normalizeSpeedTestResult(aggregate) : null
      const sampleCount = st.samples.length
      finish()
      if (!normalized) {
        st.result = null
        st.resultRounds = 0
        st.error = 'O teste de rede não retornou medições.'
      } else {
        st.result = normalized
        st.resultRounds = sampleCount
      }
      renderSpeedTestIfCurrent(host)
    } catch (err) {
      if (state.destroyed) return
      finish()
      st.result = null
      st.resultRounds = 0
      st.error = errorMessage(err)
      renderSpeedTestIfCurrent(host)
    }
  }

  async function cancelSpeedTest(host) {
    const st = state.speedtest
    if (!st.running || st.cancelling) return
    st.cancelling = true
    renderSpeedTestIfCurrent(host)
    try {
      const outcome = await call('system_speedtest_cancel')
      if (state.destroyed) return
      if (outcome && outcome.ok === false && outcome.error) {
        st.cancelling = false
        renderSpeedTestIfCurrent(host)
        showToast('error', outcome.error)
      }
    } catch (err) {
      if (state.destroyed) return
      st.cancelling = false
      renderSpeedTestIfCurrent(host)
      showToast('error', errorMessage(err))
    }
  }

  // ── Limpeza de temporários ─────────────────────────────────────────────

  async function loadTemp() {
    const panel = panelOf('temp')
    state.temp = await call('system_temp_preview')
    renderTemp(panel)
  }

  function renderTemp(panel) {
    clearNode(panel)
    const preview = state.temp || {}
    panel.append(createEl(doc, 'p', 'kolnd-meu-pc__note', summarizeTempPreview(preview)))
    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta',
        'Somente arquivos com mais de 24 h nas pastas TEMP/TMP, %LOCALAPPDATA%\\Temp e %SystemRoot%\\Temp são considerados. Itens em uso são preservados.'
      )
    )
    const cleanGroup = createButton({
      doc,
      label: 'Limpar arquivos temporários',
      variant: 'danger',
      helpId: 'screen.pc',
      helpTitle: 'Limpeza de arquivos temporários',
      onClick: () => confirmTempClean()
    })
    cleanGroup.button.disabled = Boolean(preview.error) || (Number(preview.totalFiles) || 0) === 0
    panel.append(cleanGroup)
    const files = Array.isArray(preview.files) ? preview.files : []
    if (files.length > 0) {
      const list = createEl(doc, 'ul', 'kolnd-meu-pc__list kolnd-meu-pc__list--compact')
      for (const file of files.slice(0, MAX_TEMP_FILES_RENDER)) {
        const li = createEl(doc, 'li', 'kolnd-meu-pc__file-row')
        li.append(createEl(doc, 'span', 'kolnd-meu-pc__file-name', file.name || ''))
        li.append(
          createEl(doc, 'span', 'kolnd-meu-pc__file-size tnum', formatBytes(file.sizeBytes))
        )
        list.append(li)
      }
      panel.append(list)
      if (files.length > MAX_TEMP_FILES_RENDER) {
        panel.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__meta',
            `Mostrando os primeiros ${MAX_TEMP_FILES_RENDER} arquivos.`
          )
        )
      }
    }
  }

  function confirmTempClean() {
    const preview = state.temp || {}
    openModal({
      title: 'Limpar arquivos temporários?',
      description: summarizeTempPreview(preview),
      destructive: true,
      content: [
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          'Os arquivos elegíveis (mais de 24 h) serão removidos das pastas temporárias. Arquivos em uso são ignorados e nada fora dessas pastas é alterado.'
        )
      ],
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'clean',
          label: 'Limpar agora',
          variant: 'danger',
          primary: true,
          onClick: async () => {
            try {
              const result = await call('system_temp_clean')
              showToast(result?.ok ? 'success' : 'error', summarizeTempClean(result))
              await loadTemp()
            } catch (err) {
              showToast('error', errorMessage(err))
            }
          }
        }
      ]
    })
  }

  // ── Programas instalados ───────────────────────────────────────────────

  function pruneProgramOutcomes() {
    const ids = new Set(
      (Array.isArray(state.programs) ? state.programs : []).map((program) => program?.id)
    )
    const kept = {}
    for (const [id, outcome] of Object.entries(state.programsOutcomes || {})) {
      if (ids.has(id)) kept[id] = outcome
    }
    state.programsOutcomes = kept
  }

  async function loadPrograms() {
    const panel = panelOf('programs')
    state.programs = await call('programas_list')
    state.programBusyId = null
    pruneProgramOutcomes()
    renderPrograms(panel)
  }

  function renderPrograms(panel) {
    clearNode(panel)
    const programs = Array.isArray(state.programs) ? state.programs : []
    const search = createSearchInput({
      doc,
      win,
      label: 'Buscar programas instalados',
      placeholder: 'Nome, fabricante ou versão…',
      onInput: (value) => {
        state.programsQuery = value
        renderProgramList()
      }
    })
    if (state.programsQuery && typeof search.getInput === 'function') {
      search.getInput().value = state.programsQuery
    }
    const toolbar = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    toolbar.append(search.getElement())
    panel.append(toolbar)

    const listHost = createEl(doc, 'div', 'kolnd-meu-pc__programs-host')
    panel.append(listHost)

    function renderProgramList() {
      clearNode(listHost)
      const filtered = filterPrograms(programs, state.programsQuery)
      listHost.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta tnum',
          filtered.length === 1
            ? '1 programa encontrado'
            : `${formatNumber(filtered.length)} de ${formatNumber(programs.length)} programas`
        )
      )
      if (filtered.length === 0) {
        listHost.append(
          createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhum programa corresponde à busca.')
        )
        return
      }
      const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
      for (const program of filtered.slice(0, MAX_PROGRAMS_RENDER)) {
        const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
        const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
        head.append(createEl(doc, 'strong', 'kolnd-meu-pc__item-title', program.name || 'Programa'))
        if (program.version) head.append(createBadge(doc, `v${program.version}`, 'neutral'))
        head.append(
          createBadge(
            doc,
            program.uninstallerSupported
              ? 'Desinstalador disponível'
              : 'Sem desinstalador suportado',
            program.uninstallerSupported ? 'success' : 'warning'
          )
        )
        const busy = state.programBusyId === program.id
        const anyBusy = Boolean(state.programBusyId)
        const outcome = state.programsOutcomes?.[program.id]
        if (outcome) {
          if (outcome.ok) {
            head.append(
              createBadge(doc, `Concluído${outcome.needsReboot ? ' (reinicie)' : ''}`, 'success')
            )
          } else if (outcome.needsAdmin) {
            head.append(createBadge(doc, 'Precisa de administrador', 'warning'))
          } else {
            head.append(createBadge(doc, 'Erro', 'danger'))
          }
        }
        if (busy) head.append(createBadge(doc, 'Desinstalando…', 'accent'))
        li.append(head)
        const parts = []
        if (program.publisher) parts.push(program.publisher)
        if (program.estimatedSizeBytes) parts.push(formatBytes(program.estimatedSizeBytes))
        parts.push(program.scope === 'user' ? 'Usuário' : 'Máquina')
        if (program.architecture) parts.push(`${program.architecture} bits`)
        li.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', parts.join(' • ')))

        const actions = createEl(doc, 'div', 'kolnd-meu-pc__item-actions')
        if (program.uninstallerSupported) {
          const uninstallGroup = createButton({
            doc,
            label: busy ? 'Desinstalando…' : 'Desinstalar',
            variant: 'subtle-danger',
            size: 'sm',
            onClick: () => openProgramUninstallModal(program, false)
          })
          uninstallGroup.button.setAttribute(
            'aria-label',
            `Desinstalar ${program.name || 'programa'}`
          )
          uninstallGroup.button.disabled = anyBusy
          actions.append(uninstallGroup)
        }
        if (outcome?.needsAdmin && program.uninstallerSupported) {
          const elevatedGroup = createButton({
            doc,
            label: 'Executar como administrador',
            variant: 'secondary',
            size: 'sm',
            onClick: () => openProgramUninstallModal(program, true)
          })
          elevatedGroup.button.disabled = anyBusy
          actions.append(elevatedGroup)
        }
        if (actions.childElementCount > 0) li.append(actions)
        if (busy) {
          const status = createEl(
            doc,
            'p',
            'kolnd-meu-pc__meta',
            `Desinstalando ${program.name || 'programa'}…`
          )
          status.setAttribute('role', 'status')
          li.append(status)
        }
        if (outcome?.error) {
          li.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', outcome.error))
        }
        if (outcome?.detail) {
          const details = createEl(doc, 'details', 'kolnd-meu-pc__details')
          details.append(createEl(doc, 'summary', null, 'Detalhes'))
          details.append(createEl(doc, 'pre', 'kolnd-meu-pc__log', outcome.detail))
          li.append(details)
        }
        list.append(li)
      }
      listHost.append(list)
      if (filtered.length > MAX_PROGRAMS_RENDER) {
        listHost.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__meta',
            `Mostrando os primeiros ${MAX_PROGRAMS_RENDER} programas; refine a busca.`
          )
        )
      }
    }

    renderProgramList()
  }

  function openProgramUninstallModal(program, elevated) {
    if (state.programBusyId) return
    const name = program.name || 'Programa'
    openModal({
      title: elevated ? 'Desinstalar com permissão de administrador?' : 'Desinstalar programa?',
      description: elevated
        ? `"${name}" será removido com elevação (UAC).`
        : `"${name}" será removido do computador.`,
      destructive: true,
      content: [
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__note',
          elevated
            ? 'O Windows vai pedir permissão de administrador (UAC). Se você recusar, nada será removido.'
            : 'Feche o programa antes de continuar. Esta ação não pode ser desfeita. Desinstaladores MSI pedem permissão de administrador (UAC).'
        ),
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          [program.publisher, program.version ? `v${program.version}` : null]
            .filter(Boolean)
            .join(' • ')
        )
      ],
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'uninstall',
          label: 'Desinstalar agora',
          variant: 'danger',
          primary: true,
          closeOnClick: true,
          onClick: () => {
            void uninstallProgram(program, elevated)
          }
        }
      ]
    })
  }

  async function uninstallProgram(program, elevated) {
    if (state.programBusyId) return
    const name = program.name || 'Programa'
    state.programBusyId = program.id
    renderPrograms(panelOf('programs'))
    try {
      const payload = { id: program.id, elevated: Boolean(elevated) }
      const result = await call('programas_uninstall_one', { payload })
      state.programsOutcomes = { ...state.programsOutcomes, [program.id]: result }
      const summary = summarizeProgramUninstall(result, name)
      showToast(
        summary.tone === 'success' ? 'success' : summary.tone === 'warning' ? 'info' : 'error',
        summary.message
      )
    } catch (err) {
      const message = errorMessage(err)
      state.programsOutcomes = {
        ...state.programsOutcomes,
        [program.id]: {
          id: program.id,
          name,
          ok: false,
          needsAdmin: false,
          exitCode: null,
          error: message
        }
      }
      showToast('error', message)
    } finally {
      state.programBusyId = null
      try {
        state.programs = await call('programas_list')
        pruneProgramOutcomes()
      } catch {
        // Mantém a última lista conhecida; o toast/laudo do item explica o erro.
      }
      renderPrograms(panelOf('programs'))
    }
  }

  // ── Saúde ──────────────────────────────────────────────────────────────

  async function loadHealth() {
    const panel = panelOf('health')
    const [history, windows, discos, trend, alertas] = await Promise.all([
      call('system_health_history'),
      call('saude_windows_status'),
      call('saude_discos_get', { payload: {} }),
      call('saude_tendencia_get_history'),
      call('saude_tendencia_get_alertas')
    ])
    state.health = Array.isArray(history) ? history : []
    state.healthWindows = normalizeHealthWindowsProgress(windows) ?? defaultHealthWindowsProgress()
    state.healthDiscos = normalizeHealthDiscosSnapshot(discos)
    state.healthTrend = normalizeHealthHistory(trend)
    state.healthAlertas = normalizeHealthAlertasPrefs(alertas)
    renderHealth(panel)
  }

  function defaultHealthWindowsProgress() {
    return {
      supported: false,
      running: false,
      stage: 'idle',
      percent: null,
      elapsedMs: null,
      cancelRequested: false,
      lastResult: null,
      logPath: null
    }
  }

  function healthWindowsStatusText(status) {
    const percent = status.percent === null ? 'indeterminado' : `${status.percent}%`
    let text = `${HEALTH_WINDOWS_STAGE_LABELS[status.stage] ?? status.stage} • ${percent} • ${formatHealthElapsed(status.elapsedMs)}`
    if (status.running && status.cancelRequested) text += ' • cancelamento pedido'
    return text
  }

  async function refreshHealthWindowsStatus() {
    try {
      const status = normalizeHealthWindowsProgress(await call('saude_windows_status'))
      if (status) state.healthWindows = status
    } catch {
      // O evento de progresso cobre a próxima atualização.
    }
    updateHealthWindowsNodes()
  }

  function updateHealthWindowsNodes() {
    const refs = state.healthRefs
    const status = state.healthWindows
    if (!refs || !status) return
    const overview = deriveHealthOverview(
      status,
      state.healthDiscos,
      state.healthAlertas,
      state.healthTrend
    )
    if (refs.summary) refs.summary.setAttribute('data-tone', overview.tone)
    if (refs.summaryBadge) {
      refs.summaryBadge.className = `kolnd-meu-pc__badge kolnd-meu-pc__badge--${overview.tone} kolnd-health-summary-badge`
      refs.summaryBadge.textContent = overview.label
    }
    if (refs.summaryStatus) refs.summaryStatus.textContent = overview.detail
    if (refs.summaryWindowsValue || refs.summaryWindowsDetail) {
      const winSummary = summarizeHealthWindowsForOverview(status)
      if (refs.summaryWindowsValue) refs.summaryWindowsValue.textContent = winSummary.value
      if (refs.summaryWindowsDetail) refs.summaryWindowsDetail.textContent = winSummary.detail
    }
    if (refs.statusLine) refs.statusLine.textContent = healthWindowsStatusText(status)
    const percent = status.percent
    if (refs.progress) {
      refs.progress.setAttribute('aria-valuenow', String(percent ?? 0))
      refs.progress.setAttribute(
        'aria-valuetext',
        percent === null ? 'Progresso indeterminado' : `${percent}%`
      )
      if (percent === null) refs.progress.setAttribute('data-indeterminate', 'true')
      else refs.progress.removeAttribute('data-indeterminate')
    }
    if (refs.progressFill) refs.progressFill.style.width = percent === null ? '' : `${percent}%`
    if (refs.progressValue) refs.progressValue.textContent = percent === null ? '—' : `${percent}%`
    if (refs.indeterminate) refs.indeterminate.hidden = percent !== null
    if (refs.windowsBadge) {
      refs.windowsBadge.className = `kolnd-meu-pc__badge kolnd-meu-pc__badge--${healthWindowsTone(status)} kolnd-health-card-badge`
      refs.windowsBadge.textContent = healthWindowsBadgeLabel(status)
    }
    if (Array.isArray(refs.stepRefs)) {
      const states = healthWindowsStepStates(status)
      refs.stepRefs.forEach((step, index) => {
        const stepState = states[index] ?? 'pending'
        step.node.className = `kolnd-health-step kolnd-health-step--${stepState}`
        if (stepState === 'active') step.node.setAttribute('aria-current', 'step')
        else step.node.removeAttribute('aria-current')
      })
    }
    if (refs.resultLine) {
      const last = status.lastResult
      refs.resultLine.hidden = !last
      if (last) {
        const label = HEALTH_WINDOWS_RESULT_LABELS[last.status] ?? last.status
        refs.resultLine.textContent = `${label}: ${last.summary || 'sem resumo.'} (${formatTimestamp(last.at)})`
        refs.resultLine.setAttribute('data-tone', healthWindowsResultTone(last.status))
      } else {
        refs.resultLine.textContent = ''
        refs.resultLine.removeAttribute('data-tone')
      }
    }
    if (refs.errorLine) {
      const error = status.error || ''
      refs.errorLine.hidden = !error
      refs.errorLine.textContent = error
      refs.errorLine.setAttribute('role', error ? 'alert' : 'status')
    }
    if (refs.logLine) {
      refs.logLine.hidden = !status.logPath
      refs.logLine.textContent = status.logPath ? `Log: ${status.logPath}` : ''
    }
    const busy = state.healthWindowsBusy === true
    if (refs.startButton) refs.startButton.disabled = busy || status.running
    if (refs.cancelButton) {
      refs.cancelButton.hidden = !status.running
      refs.cancelButton.disabled = busy || status.cancelRequested || !status.running
    }
  }

  async function startHealthWindows() {
    if (state.healthWindowsBusy) return
    state.healthWindowsBusy = true
    updateHealthWindowsNodes()
    try {
      const result = await call('saude_windows_start')
      if (!result || result.ok !== true) {
        showToast('error', result?.error || 'Não foi possível iniciar a verificação.')
      } else {
        showToast('info', 'Verificação solicitada. O Windows vai pedir permissão de administrador (UAC).')
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.healthWindowsBusy = false
      await refreshHealthWindowsStatus()
    }
  }

  async function cancelHealthWindows() {
    if (state.healthWindowsBusy) return
    state.healthWindowsBusy = true
    updateHealthWindowsNodes()
    try {
      const result = await call('saude_windows_cancel')
      if (!result || result.ok !== true) {
        showToast('error', result?.error || 'Não foi possível pedir o cancelamento.')
      } else {
        showToast('info', 'Cancelamento pedido; o fluxo para ao terminar a etapa atual.')
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.healthWindowsBusy = false
      await refreshHealthWindowsStatus()
    }
  }

  function createHealthCard(modifier, ariaLabel, icon, title, description) {
    const section = createEl(doc, 'section', `kolnd-health-card kolnd-health-card--${modifier} surface-card`)
    section.setAttribute('aria-label', ariaLabel)
    const head = createEl(doc, 'div', 'kolnd-health-card-head')
    const iconNode = createEl(doc, 'span', `kolnd-health-card-icon kolnd-health-card-icon--${icon}`)
    iconNode.setAttribute('aria-hidden', 'true')
    const copy = createEl(doc, 'div', 'kolnd-health-card-heading')
    copy.append(createEl(doc, 'h3', 'kolnd-health-card-title', title))
    if (description) {
      copy.append(createEl(doc, 'p', 'kolnd-meu-pc__note kolnd-health-card-desc', description))
    }
    const badges = createEl(doc, 'div', 'kolnd-health-badges')
    head.append(iconNode, copy, badges)
    section.append(head)
    return { section, badges }
  }

  function createHealthMeter(label, percent, tone) {
    const track = createEl(doc, 'div', 'kolnd-health-meter')
    track.setAttribute('role', 'progressbar')
    track.setAttribute('aria-label', label)
    track.setAttribute('aria-valuemin', '0')
    track.setAttribute('aria-valuemax', '100')
    track.setAttribute('aria-valuenow', String(percent))
    track.setAttribute('data-tone', tone)
    const fill = createEl(doc, 'div', 'kolnd-health-meter-fill')
    fill.setAttribute('aria-hidden', 'true')
    fill.style.width = `${percent}%`
    track.append(fill)
    return track
  }

  function createHealthMetric(label, value, tone = null) {
    const tile = createEl(doc, 'div', 'kolnd-health-metric')
    if (tone) tile.setAttribute('data-tone', tone)
    tile.append(createEl(doc, 'span', 'kolnd-health-metric-label', `${label}: `))
    tile.append(createEl(doc, 'strong', 'kolnd-health-metric-value tnum', value))
    return tile
  }

  function renderHealthSummary() {
    const windows = state.healthWindows ?? defaultHealthWindowsProgress()
    const discos = state.healthDiscos
    const alertas = state.healthAlertas ?? { habilitado: false, estados: {} }
    const trend = Array.isArray(state.healthTrend) ? state.healthTrend : []
    const overview = deriveHealthOverview(windows, discos, alertas, trend)
    const summary = createEl(doc, 'header', 'kolnd-health-summary')
    summary.setAttribute('data-tone', overview.tone)
    const head = createEl(doc, 'div', 'kolnd-health-summary-head')
    const icon = createEl(doc, 'span', 'kolnd-health-summary-icon')
    icon.setAttribute('aria-hidden', 'true')
    const copy = createEl(doc, 'div', 'kolnd-health-summary-copy')
    copy.append(
      createEl(doc, 'h2', 'kolnd-health-summary-title', 'Visão geral da saúde'),
      createEl(
        doc,
        'p',
        'kolnd-health-summary-desc',
        'Resumo das verificações do Windows, dos discos e dos alertas de tendência. Tudo fica salvo apenas neste PC.'
      )
    )
    const badge = createBadge(doc, overview.label, overview.tone)
    badge.classList.add('kolnd-health-summary-badge')
    head.append(icon, copy, badge)
    const statusText = createEl(doc, 'p', 'kolnd-health-summary-status', overview.detail)
    statusText.setAttribute('role', 'status')
    statusText.setAttribute('aria-live', 'polite')
    summary.append(head, statusText)
    const winSummary = summarizeHealthWindowsForOverview(windows)
    const diskLabel = `${overview.diskCount} ${overview.diskCount === 1 ? 'disco' : 'discos'}`
    let diskDetail = 'Sem discos detectados'
    if (overview.diskCritical > 0) diskDetail = `${overview.diskCritical} crítico(s)`
    else if (overview.diskAttention > 0) diskDetail = `${overview.diskAttention} com atenção`
    else if (overview.diskCount > 0) diskDetail = 'Monitorados'
    const alertasDetail =
      overview.activeAlerts > 0
        ? `${overview.activeAlerts} condição(ões) ativa(s)`
        : 'Nenhuma condição ativa'
    const trendDetail = trend[0]?.at ? `Última: ${formatTimestamp(trend[0].at)}` : 'Sem amostras'
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-health-overview')
    const winCard = createInfoCard(doc, 'Saúde do Windows', winSummary.value, winSummary.detail, {
      className: 'kolnd-health-stat',
      attrs: { 'data-health-stat': 'windows' }
    })
    stats.append(
      winCard,
      createInfoCard(doc, 'Discos monitorados', diskLabel, diskDetail, {
        className: 'kolnd-health-stat',
        attrs: { 'data-health-stat': 'disks' }
      }),
      createInfoCard(
        doc,
        'Alertas de saúde',
        overview.alertsEnabled ? 'Ativados' : 'Desativados',
        alertasDetail,
        { className: 'kolnd-health-stat', attrs: { 'data-health-stat': 'alerts' } }
      ),
      createInfoCard(doc, 'Amostras na tendência', String(overview.trendCount), trendDetail, {
        className: 'kolnd-health-stat',
        attrs: { 'data-health-stat': 'trend' }
      })
    )
    summary.append(stats)
    state.healthRefs = {
      ...(state.healthRefs ?? {}),
      summary,
      summaryBadge: badge,
      summaryStatus: statusText,
      summaryWindowsValue: winCard.querySelector('.kolnd-meu-pc__stat-value'),
      summaryWindowsDetail: winCard.querySelector('.kolnd-meu-pc__stat-detail')
    }
    return summary
  }

  function renderHealthWindowsSection() {
    const { section, badges } = createHealthCard(
      'windows',
      'Saúde do Windows',
      'windows',
      'Saúde do Windows',
      'DISM (CheckHealth → ScanHealth → RestoreHealth) e depois SFC, na ordem recomendada pela Microsoft. O Windows pede permissão de administrador (UAC) uma única vez; nada roda sozinho.'
    )
    const status = state.healthWindows ?? defaultHealthWindowsProgress()
    if (!status.supported) {
      badges.append(createBadge(doc, 'Indisponível', 'neutral'))
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty kolnd-health-empty',
          'Exclusivo do Windows — a Saúde do Windows usa DISM e SFC, ferramentas que só existem no Windows. Nada foi alterado neste sistema.'
        )
      )
      return section
    }
    const statusBadge = createBadge(doc, healthWindowsBadgeLabel(status), healthWindowsTone(status))
    statusBadge.classList.add('kolnd-health-card-badge')
    badges.append(statusBadge)
    const statusLine = createEl(doc, 'p', 'kolnd-health-statusline tnum')
    statusLine.setAttribute('role', 'status')
    statusLine.setAttribute('aria-live', 'polite')
    const progressWrap = createEl(doc, 'div', 'kolnd-health-progress-wrap')
    const progress = createEl(doc, 'div', 'kolnd-health-progress')
    progress.setAttribute('role', 'progressbar')
    progress.setAttribute('aria-label', 'Progresso da Saúde do Windows')
    progress.setAttribute('aria-valuemin', '0')
    progress.setAttribute('aria-valuemax', '100')
    progress.setAttribute('aria-valuenow', '0')
    const progressFill = createEl(doc, 'div', 'kolnd-health-progress-fill')
    progressFill.setAttribute('aria-hidden', 'true')
    progress.append(progressFill)
    const progressValue = createEl(doc, 'span', 'kolnd-health-progress-value tnum')
    progressWrap.append(progress, progressValue)
    const indeterminate = createEl(
      doc,
      'p',
      'kolnd-meu-pc__note kolnd-health-note',
      'Percentual ainda indeterminado — o Windows informa quando disponível.'
    )
    const stepsList = createEl(doc, 'ol', 'kolnd-health-steps')
    stepsList.setAttribute('aria-label', 'Etapas da verificação do Windows')
    const stepRefs = HEALTH_WINDOWS_STEPS.map((step, index) => {
      const item = createEl(doc, 'li', 'kolnd-health-step kolnd-health-step--pending')
      const number = createEl(doc, 'span', 'kolnd-health-step-index tnum', String(index + 1))
      number.setAttribute('aria-hidden', 'true')
      const label = createEl(doc, 'span', 'kolnd-health-step-label', step.label)
      item.append(number, label)
      stepsList.append(item)
      return { id: step.id, node: item }
    })
    const resultLine = createEl(doc, 'p', 'kolnd-health-result')
    const errorLine = createEl(doc, 'p', 'kolnd-meu-pc__health-error kolnd-health-error')
    const logLine = createEl(doc, 'p', 'kolnd-meu-pc__note kolnd-health-log')
    const actions = createEl(doc, 'div', 'kolnd-health-actions')
    const startGroup = createButton({
      doc,
      label: 'Verificar Windows (DISM + SFC)',
      variant: 'primary',
      onClick: () => {
        void startHealthWindows()
      }
    })
    const cancelGroup = createButton({
      doc,
      label: 'Cancelar verificação',
      variant: 'danger',
      onClick: () => {
        void cancelHealthWindows()
      }
    })
    actions.append(startGroup, cancelGroup)
    section.append(
      statusLine,
      progressWrap,
      indeterminate,
      stepsList,
      resultLine,
      errorLine,
      logLine,
      actions
    )
    state.healthRefs = {
      ...(state.healthRefs ?? {}),
      windowsBadge: statusBadge,
      statusLine,
      progress,
      progressFill,
      progressValue,
      indeterminate,
      stepRefs,
      resultLine,
      errorLine,
      logLine,
      startButton: startGroup.button,
      cancelButton: cancelGroup.button
    }
    updateHealthWindowsNodes()
    return section
  }

  function renderHealthDiscosSection() {
    const { section, badges } = createHealthCard(
      'disks',
      'Saúde dos discos',
      'disks',
      'Saúde dos discos',
      'A leitura básica não pede administrador. Os contadores SMART (desgaste, horas ligado e temperatura) exigem a leitura com administrador (UAC) e só são lidos quando você clicar.'
    )
    const snapshot = state.healthDiscos
    if (!snapshot || !snapshot.supported) {
      badges.append(createBadge(doc, 'Indisponível', 'neutral'))
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty kolnd-health-empty',
          'A Saúde dos discos está disponível apenas no Windows.'
        )
      )
      return section
    }
    const sourceLabel =
      snapshot.source === 'admin'
        ? 'Detalhes com administrador (UAC)'
        : 'Leitura básica (sem administrador)'
    const atLabel = snapshot.at ? ` • ${formatTimestamp(snapshot.at)}` : ''
    badges.append(
      createBadge(
        doc,
        snapshot.source === 'admin' ? 'Administrador' : 'Sem administrador',
        snapshot.source === 'admin' ? 'accent' : 'neutral'
      ),
      createBadge(
        doc,
        `${snapshot.disks.length} ${snapshot.disks.length === 1 ? 'disco' : 'discos'}`,
        'neutral'
      )
    )
    const toolbar = createEl(doc, 'div', 'kolnd-health-toolbar')
    toolbar.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta kolnd-health-toolbar-info',
        `${sourceLabel}${atLabel} • ${snapshot.disks.length} disco(s)`
      )
    )
    const refreshGroup = createButton({
      doc,
      label: 'Atualizar discos',
      variant: 'secondary',
      size: 'sm',
      onClick: () => {
        void updateHealthDiscos('refresh')
      }
    })
    const elevatedGroup = createButton({
      doc,
      label: 'Detalhes com administrador (UAC)',
      variant: 'secondary',
      size: 'sm',
      onClick: () => {
        void updateHealthDiscos('elevated')
      }
    })
    refreshGroup.button.disabled = state.healthDiscosBusy === true
    elevatedGroup.button.disabled = state.healthDiscosBusy === true
    const toolbarActions = createEl(doc, 'div', 'kolnd-health-toolbar-actions')
    toolbarActions.append(refreshGroup, elevatedGroup)
    toolbar.append(toolbarActions)
    section.append(toolbar)
    if (snapshot.error) {
      const errorNode = createEl(
        doc,
        'p',
        'kolnd-meu-pc__health-error kolnd-health-error',
        snapshot.error
      )
      errorNode.setAttribute('role', 'alert')
      section.append(errorNode)
    }
    if (snapshot.disks.length === 0) {
      if (!snapshot.error) {
        section.append(
          createEl(doc, 'p', 'kolnd-meu-pc__empty kolnd-health-empty', 'Nenhum disco encontrado.')
        )
      }
      return section
    }
    const list = createEl(doc, 'ul', 'kolnd-health-disks')
    for (const disco of snapshot.disks) {
      const tone = healthDiskTone(disco.saude)
      const li = createEl(doc, 'li', 'kolnd-health-disk')
      li.setAttribute('data-tone', tone)
      const head = createEl(doc, 'div', 'kolnd-health-disk-head')
      head.append(createEl(doc, 'strong', 'kolnd-health-disk-title', disco.nome))
      const diskBadges = createEl(doc, 'div', 'kolnd-health-disk-badges')
      diskBadges.append(
        createBadge(doc, HEALTH_DISCO_TIPO_LABELS[disco.tipo] ?? 'Desconhecido', 'neutral'),
        createBadge(doc, HEALTH_DISCO_NIVEL_LABELS[disco.saude] ?? 'Desconhecido', tone)
      )
      head.append(diskBadges)
      li.append(head)
      const detailParts = []
      if (disco.tipoMotivo) detailParts.push(`Tipo: ${disco.tipoMotivo}`)
      if (disco.saudeDetalhe) detailParts.push(`Saúde: ${disco.saudeDetalhe}`)
      else if (disco.saudeMotivo) detailParts.push(`Saúde: ${disco.saudeMotivo}`)
      if (detailParts.length) {
        li.append(
          createEl(doc, 'p', 'kolnd-meu-pc__meta kolnd-health-disk-detail', detailParts.join(' • '))
        )
      }
      const desgasteValor = disco.desgaste?.valor
      const errosLeitura = disco.errosLeitura?.valor
      const errosEscrita = disco.errosEscrita?.valor
      const metrics = createEl(doc, 'div', 'kolnd-health-metrics')
      metrics.append(
        createHealthMetric('Tamanho', healthValorText(disco.tamanhoBytes, formatBytes)),
        createHealthMetric(
          'Desgaste',
          healthValorText(disco.desgaste, (value) => formatPercent(value, 0)),
          desgasteValor === null || desgasteValor === undefined
            ? null
            : healthWearTone(desgasteValor)
        ),
        createHealthMetric(
          'Horas ligado',
          healthValorText(disco.horasLigado, (value) => `${formatNumber(value)} h`)
        ),
        createHealthMetric(
          'Temperatura',
          healthValorText(disco.temperaturaC, (value) => `${formatDecimal(value, 1)} °C`)
        ),
        createHealthMetric(
          'Erros de leitura',
          healthValorText(disco.errosLeitura, formatNumber),
          typeof errosLeitura === 'number' && errosLeitura > 0 ? 'warning' : null
        ),
        createHealthMetric(
          'Erros de escrita',
          healthValorText(disco.errosEscrita, formatNumber),
          typeof errosEscrita === 'number' && errosEscrita > 0 ? 'warning' : null
        )
      )
      li.append(metrics)
      if (desgasteValor !== null && desgasteValor !== undefined) {
        const desgastePct = Math.min(100, Math.max(0, Math.round(desgasteValor)))
        li.append(
          createHealthMeter(
            `Desgaste do disco ${disco.nome}`,
            desgastePct,
            healthWearTone(desgastePct)
          )
        )
      }
      if (disco.volumes.length > 0) {
        const volumesList = createEl(doc, 'ul', 'kolnd-health-volumes')
        for (const volume of disco.volumes) {
          const row = createEl(doc, 'li', 'kolnd-health-volume')
          const volumeHead = createEl(doc, 'div', 'kolnd-health-volume-head')
          const nameParts = [volume.letra ?? 'Sem letra']
          if (volume.rotulo) nameParts.push(volume.rotulo)
          if (volume.sistemaArquivos) nameParts.push(volume.sistemaArquivos)
          volumeHead.append(
            createEl(doc, 'span', 'kolnd-health-volume-name', nameParts.join(' • '))
          )
          const sizeParts = [
            `${healthValorText(volume.livrePercent, (value) => `${formatPercent(value, 0)} livre`)}`,
            `${healthValorText(volume.livreBytes, formatBytes)} livres de ${healthValorText(volume.tamanhoBytes, formatBytes)}`
          ]
          volumeHead.append(
            createEl(doc, 'span', 'kolnd-health-volume-size tnum', sizeParts.join(' • '))
          )
          row.append(volumeHead)
          const livrePct = volume.livrePercent?.valor
          if (livrePct !== null && livrePct !== undefined) {
            const pct = Math.min(100, Math.max(0, Math.round(livrePct)))
            row.append(
              createHealthMeter(
                `Espaço livre em ${volume.letra ?? 'volume'}`,
                pct,
                healthFreeSpaceTone(pct)
              )
            )
          }
          volumesList.append(row)
        }
        li.append(volumesList)
      }
      list.append(li)
    }
    section.append(list)
    if (snapshot.volumesSemDisco.length > 0) {
      const semDisco = snapshot.volumesSemDisco
        .map((volume) => volume.letra ?? 'sem letra')
        .join(', ')
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__note kolnd-health-note',
          `Volumes sem disco associado: ${semDisco}.`
        )
      )
    }
    return section
  }

  async function updateHealthDiscos(mode) {
    if (state.healthDiscosBusy) return
    state.healthDiscosBusy = true
    const panel = panelOf('health')
    if (!state.destroyed && state.activeTab === 'health') renderHealth(panel)
    try {
      const raw =
        mode === 'elevated'
          ? await call('saude_discos_get', { payload: { elevated: true } })
          : await call('saude_discos_refresh')
      const snapshot = normalizeHealthDiscosSnapshot(raw)
      state.healthDiscos = snapshot
      if (snapshot.error) {
        showToast('error', snapshot.error)
      } else {
        showToast(
          'success',
          mode === 'elevated'
            ? 'Detalhes dos discos atualizados com administrador.'
            : 'Discos atualizados.'
        )
      }
      if (mode === 'elevated' && snapshot.source === 'admin' && !snapshot.error) {
        try {
          state.healthTrend = normalizeHealthHistory(await call('saude_tendencia_get_history'))
        } catch {
          // Histórico é best-effort: falha não quebra a leitura dos discos.
        }
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.healthDiscosBusy = false
      if (!state.destroyed && state.activeTab === 'health') renderHealth(panelOf('health'))
    }
  }

  function healthSampleSummary(sample) {
    const parts = []
    if (sample.cpuTempC !== null) parts.push(`CPU ${formatDecimal(sample.cpuTempC, 1)} °C`)
    if (sample.gpuTempC !== null) parts.push(`GPU ${formatDecimal(sample.gpuTempC, 1)} °C`)
    if (sample.ramUsedPercent !== null) parts.push(`RAM ${formatPercent(sample.ramUsedPercent, 1)}`)
    if (parts.length === 0) parts.push('Sem métricas')
    return parts.join(' • ')
  }

  function renderHealthTrendSection() {
    const { section, badges } = createHealthCard(
      'trend',
      'Tendência e alertas de saúde',
      'trend',
      'Tendência e alertas',
      'Histórico local com até 500 amostras / 30 dias. Somente métricas agregadas (temperaturas, RAM, desgaste e letras de volume); nenhum dado pessoal é gravado.'
    )
    const alertas = state.healthAlertas ?? { habilitado: false, estados: {} }
    const activeTypes = Object.entries(alertas.estados ?? {})
      .filter(([, estado]) => estado?.ativo === true)
      .map(([tipo]) => tipo)
    const activeCount = activeTypes.length
    badges.append(
      createBadge(
        doc,
        alertas.habilitado ? 'Alertas ativados' : 'Alertas desativados',
        alertas.habilitado ? 'success' : 'neutral'
      )
    )
    const controls = createEl(doc, 'div', 'kolnd-health-controls')
    const toggleLabel = createEl(doc, 'label', 'kolnd-meu-pc__toggle kolnd-health-switch')
    toggleLabel.htmlFor = 'kolnd-health-alertas'
    const checkbox = createEl(doc, 'input', 'kolnd-meu-pc__checkbox kolnd-health-checkbox')
    checkbox.id = 'kolnd-health-alertas'
    checkbox.type = 'checkbox'
    checkbox.checked = Boolean(alertas.habilitado)
    checkbox.disabled = state.healthAlertasBusy === true
    checkbox.setAttribute('role', 'switch')
    checkbox.setAttribute('aria-label', 'Ativar alertas de saúde')
    checkbox.addEventListener('change', () => {
      void setHealthAlertas(Boolean(checkbox.checked))
    })
    toggleLabel.append(checkbox, createEl(doc, 'span', null, 'Alertas de saúde'))
    const clearGroup = createButton({
      doc,
      label: 'Limpar histórico de saúde',
      variant: 'subtle-danger',
      size: 'sm',
      onClick: () => openHealthClearModal()
    })
    clearGroup.button.disabled = state.healthAlertasBusy === true
    controls.append(toggleLabel, clearGroup)
    section.append(controls)
    section.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta kolnd-health-alertas-meta',
        `Alertas de saúde: ${alertas.habilitado ? 'ativados' : 'desativados'}${activeCount > 0 ? ` • ${activeCount} condição(ões) ativa(s)` : ''}`
      )
    )
    if (activeTypes.length > 0) {
      const alertList = createEl(doc, 'ul', 'kolnd-health-alert-list')
      alertList.setAttribute('aria-label', 'Condições de alerta ativas')
      for (const tipo of activeTypes) {
        const li = createEl(doc, 'li', 'kolnd-health-alert-item')
        const chip = createBadge(doc, HEALTH_ALERTA_LABELS[tipo] ?? tipo, 'warning')
        chip.classList.add('kolnd-health-alert-chip')
        li.append(chip)
        alertList.append(li)
      }
      section.append(alertList)
    }
    const history = Array.isArray(state.healthTrend) ? state.healthTrend : []
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-health-trend-stats')
    stats.append(
      createInfoCard(doc, 'Amostras na tendência', String(history.length), null, {
        className: 'kolnd-health-stat'
      }),
      createInfoCard(
        doc,
        'Última amostra',
        history[0]?.at ? formatTimestamp(history[0].at) : '—',
        history[0] ? healthSampleSummary(history[0]) : 'Sem amostras',
        { className: 'kolnd-health-stat' }
      )
    )
    section.append(stats)
    if (history.length === 0) {
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty kolnd-health-empty',
          'Nenhuma amostra de tendência registrada ainda.'
        )
      )
      return section
    }
    const list = createEl(doc, 'ul', 'kolnd-health-history')
    for (const sample of history.slice(0, MAX_HEALTH_SAMPLES_RENDER)) {
      const li = createEl(doc, 'li', 'kolnd-health-sample')
      li.append(createEl(doc, 'span', 'kolnd-health-sample-time tnum', formatTimestamp(sample.at)))
      li.append(
        createEl(doc, 'span', 'kolnd-health-sample-metrics tnum', healthSampleSummary(sample))
      )
      list.append(li)
    }
    section.append(list)
    return section
  }

  async function setHealthAlertas(enabled) {
    if (state.healthAlertasBusy) return
    state.healthAlertasBusy = true
    try {
      const result = await call('saude_tendencia_set_alertas', { payload: Boolean(enabled) })
      if (!result || result.success !== true) {
        showToast('error', result?.error || 'Não foi possível salvar os alertas de saúde.')
      } else {
        let next = null
        try {
          next = normalizeHealthAlertasPrefs(await call('saude_tendencia_get_alertas'))
        } catch {
          next = {
            habilitado: Boolean(enabled),
            estados: state.healthAlertas?.estados ?? {}
          }
        }
        state.healthAlertas = next
        showToast(
          'success',
          enabled ? 'Alertas de saúde ativados.' : 'Alertas de saúde desativados.'
        )
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.healthAlertasBusy = false
      if (!state.destroyed && state.activeTab === 'health') renderHealth(panelOf('health'))
    }
  }

  function openHealthClearModal() {
    openModal({
      title: 'Limpar histórico de saúde?',
      description:
        'As amostras de tendência salvas localmente serão apagadas. As preferências de alerta não são alteradas.',
      destructive: true,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'clear',
          label: 'Limpar histórico',
          variant: 'danger',
          primary: true,
          closeOnClick: false,
          onClick: async ({ close }) => {
            if (state.healthAlertasBusy) return false
            state.healthAlertasBusy = true
            try {
              const result = await call('saude_tendencia_clear_history')
              if (!result || result.success !== true) {
                showToast('error', 'Não foi possível limpar o histórico de saúde.')
                return false
              }
              state.healthTrend = []
              showToast('success', 'Histórico de saúde apagado.')
              if (!state.destroyed) renderHealth(panelOf('health'))
              if (typeof close === 'function') close('clear')
              return true
            } catch (err) {
              showToast('error', errorMessage(err))
              return false
            } finally {
              state.healthAlertasBusy = false
            }
          }
        }
      ]
    })
  }

  function renderHealthLegacySection() {
    const history = Array.isArray(state.health) ? state.health : []
    const { section, badges } = createHealthCard(
      'history',
      'Histórico de saúde',
      'history',
      'Histórico de saúde',
      'Histórico local com até 500 amostras / 30 dias. Somente métricas agregadas (RAM, disco e temperaturas quando disponíveis); nenhum dado pessoal é gravado.'
    )
    const collectGroup = createButton({
      doc,
      label: 'Coletar amostra agora',
      variant: 'primary',
      onClick: async () => {
        try {
          const snapshot = await call('system_health_collect')
          showToast('info', `Amostra coletada (${snapshot?.historyCount ?? 0} no histórico local).`)
          await loadHealth()
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    const actions = createEl(doc, 'div', 'kolnd-health-actions')
    actions.append(collectGroup)
    section.append(actions)
    if (history.length === 0) {
      badges.append(createBadge(doc, 'Sem amostras', 'neutral'))
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty kolnd-health-empty',
          'Nenhuma amostra de saúde registrada ainda.'
        )
      )
      return section
    }
    badges.append(
      createBadge(
        doc,
        `${history.length} ${history.length === 1 ? 'amostra' : 'amostras'}`,
        'neutral'
      )
    )
    const latest = history[0]
    const volume = Array.isArray(latest.discos?.[0]?.volumes) ? latest.discos[0].volumes[0] : null
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-health-legacy-stats')
    stats.append(
      createInfoCard(
        doc,
        'RAM em uso',
        formatPercent(latest.ramUsedPercent, 1),
        latest.at ? formatTimestamp(latest.at) : undefined,
        { className: 'kolnd-health-stat' }
      ),
      createInfoCard(
        doc,
        volume ? `Disco ${volume.letra} livre` : 'Disco do sistema',
        volume ? formatPercent(volume.livrePercent, 1) : '—',
        'Volume do sistema',
        { className: 'kolnd-health-stat' }
      ),
      createInfoCard(doc, 'Amostras no histórico', String(history.length), null, {
        className: 'kolnd-health-stat'
      }),
      createInfoCard(
        doc,
        'Temperaturas',
        latest.cpuTempC != null || latest.gpuTempC != null ? 'Disponíveis' : '—',
        'Leituras térmicas exigem sensores locais',
        { className: 'kolnd-health-stat' }
      )
    )
    section.append(stats)
    const list = createEl(doc, 'ul', 'kolnd-health-history')
    for (const sample of history.slice(0, MAX_HEALTH_SAMPLES_RENDER)) {
      const li = createEl(doc, 'li', 'kolnd-health-sample')
      li.append(createEl(doc, 'span', 'kolnd-health-sample-time tnum', formatTimestamp(sample.at)))
      const disk = sample.discos?.[0]?.volumes?.[0]
      const parts = [`RAM ${formatPercent(sample.ramUsedPercent, 1)}`]
      if (disk) parts.push(`disco ${disk.letra} ${formatPercent(disk.livrePercent, 1)} livre`)
      li.append(createEl(doc, 'span', 'kolnd-health-sample-metrics tnum', parts.join(' • ')))
      list.append(li)
    }
    section.append(list)
    return section
  }

  function renderHealth(panel) {
    clearNode(panel)
    state.healthRefs = null
    const wrap = createEl(doc, 'div', 'kolnd-health')
    wrap.append(
      renderHealthSummary(),
      renderHealthWindowsSection(),
      renderHealthDiscosSection(),
      renderHealthTrendSection(),
      renderHealthLegacySection()
    )
    panel.append(wrap)
  }

  function formatTimestamp(iso) {
    if (typeof iso !== 'string' || iso.length < 16) return String(iso ?? '')
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return iso
    const pad = (value) => String(value).padStart(2, '0')
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  // ── Memória ────────────────────────────────────────────────────────────

  async function loadRam() {
    const panel = panelOf('ram')
    const [snapshot, autoStatus] = await Promise.all([
      call('system_ram_get'),
      call('system_ram_auto_get')
    ])
    state.ram = snapshot
    applyRamAutoStatus(autoStatus, { resetDraft: true })
    state.ramAuto.feedback = null
    state.ramAuto.feedbackMessage = ''
    state.ramAuto.fieldError = null
    renderRam(panel)
  }

  function applyRamAutoStatus(raw, options = {}) {
    const status = normalizeRamAutoStatus(raw)
    if (!status) return null
    const previous = state.ramAuto.status
    state.ramAuto.status = status
    if (
      options.resetDraft ||
      !previous ||
      state.ramAuto.draftInterval === String(previous.intervalMinutes)
    ) {
      state.ramAuto.draftInterval = String(status.intervalMinutes)
    }
    return status
  }

  function renderRamAutoStatusNodes(host) {
    if (!host) return
    clearNode(host)
    const status = state.ramAuto.status
    if (!status) return
    const line = createEl(doc, 'p', 'kolnd-meu-pc__meta tnum', describeRamAutoState(status))
    line.setAttribute('role', 'status')
    line.setAttribute('aria-live', 'polite')
    host.append(line)
    host.append(createEl(doc, 'p', 'kolnd-meu-pc__note', describeRamAutoNextRun(status)))
    host.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', describeRamAutoLastRun(status)))
  }

  function updateRamAutoNodes() {
    const st = state.ramAuto
    const refs = st.refs
    if (!refs) return
    const status = st.status
    if (status) {
      if (refs.checkbox) {
        refs.checkbox.checked = Boolean(status.enabled)
        refs.checkbox.disabled = Boolean(st.saving)
      }
      if (refs.field?.input) refs.field.input.disabled = Boolean(st.saving) || !status.enabled
      if (refs.summary) {
        refs.summary.textContent = `Limpeza configurada: a cada ${status.intervalMinutes} min`
      }
    }
    if (refs.statusHost) renderRamAutoStatusNodes(refs.statusHost)
    if (refs.saveButton) refs.saveButton.disabled = Boolean(st.saving) || !status?.enabled
    if (refs.feedback) {
      refs.feedback.textContent = st.feedbackMessage || ''
      refs.feedback.hidden = !st.feedbackMessage
      refs.feedback.setAttribute('role', st.feedback === 'error' ? 'alert' : 'status')
      refs.feedback.setAttribute('aria-live', st.feedback === 'error' ? 'assertive' : 'polite')
    }
  }

  function renderRamAutoSection(panel) {
    const st = state.ramAuto
    const status = st.status
    const section = createEl(doc, 'section', 'kolnd-meu-pc__ram-auto surface-card')
    section.setAttribute('aria-label', 'Limpeza automática de memória')
    section.append(createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Limpeza automática'))
    section.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Libera a memória ociosa dos programas no intervalo escolhido, sem pedir administrador (UAC) e sem fechar programas. O Hub precisa estar aberto; a primeira limpeza acontece depois do intervalo. Padrão: a cada 10 min.'
      )
    )
    if (!status) {
      section.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          'Não foi possível ler a configuração da limpeza automática.'
        )
      )
      panel.append(section)
      return
    }

    const controls = createEl(doc, 'div', 'kolnd-meu-pc__ram-auto-controls')
    const toggleLabel = createEl(doc, 'label', 'kolnd-meu-pc__toggle')
    toggleLabel.htmlFor = 'kolnd-ram-auto-enabled'
    const checkbox = createEl(doc, 'input', 'kolnd-meu-pc__checkbox')
    checkbox.id = 'kolnd-ram-auto-enabled'
    checkbox.type = 'checkbox'
    checkbox.checked = Boolean(status.enabled)
    checkbox.disabled = Boolean(st.saving)
    checkbox.setAttribute('role', 'switch')
    checkbox.setAttribute('aria-label', 'Ativar limpeza automática de memória')
    checkbox.addEventListener('change', () => {
      const current = state.ramAuto.status
      if (!current) return
      void saveRamAutoPrefs({
        enabled: Boolean(checkbox.checked),
        intervalMinutes: current.intervalMinutes
      })
    })
    toggleLabel.append(checkbox, createEl(doc, 'span', null, 'Limpeza automática ativada'))

    const field = createField(doc, {
      id: 'kolnd-ram-auto-interval',
      label: `Intervalo em minutos (${RAM_AUTO_MIN_MINUTES}–${RAM_AUTO_MAX_MINUTES})`,
      type: 'number',
      value: st.draftInterval,
      min: RAM_AUTO_MIN_MINUTES,
      max: RAM_AUTO_MAX_MINUTES,
      step: 1
    })
    field.input.disabled = Boolean(st.saving) || !status.enabled
    if (st.fieldError) setFieldError(field, st.fieldError)
    field.input.addEventListener('input', () => {
      state.ramAuto.draftInterval = field.input.value
      if (state.ramAuto.fieldError) {
        state.ramAuto.fieldError = null
        setFieldError(field, '')
      }
    })

    const saveGroup = createButton({
      doc,
      label: 'Salvar limpeza automática',
      variant: 'primary',
      size: 'sm',
      onClick: () => saveRamAutoFromForm(field)
    })
    saveGroup.button.disabled = Boolean(st.saving) || !status.enabled
    controls.append(toggleLabel, field.wrap, saveGroup)
    section.append(controls)

    const summary = createEl(
      doc,
      'p',
      'kolnd-meu-pc__meta tnum',
      `Limpeza configurada: a cada ${status.intervalMinutes} min`
    )
    section.append(summary)

    const statusHost = createEl(doc, 'div', 'kolnd-meu-pc__ram-auto-status')
    renderRamAutoStatusNodes(statusHost)
    section.append(statusHost)

    const feedback = createEl(doc, 'p', 'kolnd-meu-pc__ram-auto-feedback', st.feedbackMessage || '')
    feedback.setAttribute('role', st.feedback === 'error' ? 'alert' : 'status')
    feedback.setAttribute('aria-live', st.feedback === 'error' ? 'assertive' : 'polite')
    feedback.hidden = !st.feedbackMessage
    section.append(feedback)

    st.refs = {
      section,
      statusHost,
      summary,
      checkbox,
      field,
      saveButton: saveGroup.button,
      feedback
    }
    panel.append(section)
  }

  function saveRamAutoFromForm(field) {
    const current = state.ramAuto.status
    if (!current || state.ramAuto.saving) return
    const value = field?.input?.value ?? state.ramAuto.draftInterval
    state.ramAuto.draftInterval = value
    const validation = validateRamAutoForm({
      enabled: current.enabled,
      intervalMinutes: value
    })
    if (!validation.ok) {
      state.ramAuto.fieldError = validation.error
      state.ramAuto.feedback = null
      state.ramAuto.feedbackMessage = ''
      if (field) setFieldError(field, validation.error)
      updateRamAutoNodes()
      return
    }
    state.ramAuto.fieldError = null
    if (field) setFieldError(field, '')
    void saveRamAutoPrefs(validation.values)
  }

  async function saveRamAutoPrefs(next) {
    const st = state.ramAuto
    if (st.saving) return
    const previous = st.status
    st.saving = true
    st.feedback = null
    st.feedbackMessage = ''
    st.fieldError = null
    updateRamAutoNodes()
    try {
      const raw = await call('system_ram_auto_set', {
        payload: {
          enabled: Boolean(next.enabled),
          intervalMinutes: Number(next.intervalMinutes)
        }
      })
      if (state.destroyed) return
      const status = applyRamAutoStatus(raw, { resetDraft: true })
      if (!status) throw new Error('O aplicativo respondeu em um formato inesperado.')
      st.saving = false
      st.feedback = 'saved'
      st.feedbackMessage = status.enabled
        ? `Limpeza automática salva: a cada ${status.intervalMinutes} min.`
        : 'Limpeza automática desativada.'
      if (st.refs?.field) {
        st.refs.field.input.value = String(status.intervalMinutes)
        setFieldError(st.refs.field, '')
      }
      updateRamAutoNodes()
    } catch (err) {
      if (state.destroyed) return
      st.saving = false
      if (previous) st.draftInterval = String(previous.intervalMinutes)
      st.feedback = 'error'
      st.feedbackMessage = errorMessage(err)
      if (st.refs?.field) {
        st.refs.field.input.value = st.draftInterval
        setFieldError(st.refs.field, '')
      }
      updateRamAutoNodes()
    }
  }

  function renderRam(panel) {
    clearNode(panel)
    const snapshot = state.ram || {}
    if (snapshot.ok === false) {
      panel.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          snapshot.error || 'Não foi possível ler a memória.'
        )
      )
      return
    }
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    const available = snapshot.availableBytes ?? snapshot.freeBytes
    stats.append(
      createInfoCard(
        doc,
        'Memória em uso',
        formatPercent(snapshot.usedPercent, 1),
        `${formatBytes(snapshot.usedBytes)} de ${formatBytes(snapshot.totalBytes)}`
      ),
      createInfoCard(
        doc,
        'Disponível',
        formatBytes(available),
        'Inclui memória standby reaproveitável'
      ),
      createInfoCard(
        doc,
        'Cache',
        snapshot.cacheBytes != null ? formatBytes(snapshot.cacheBytes) : '—'
      ),
      createInfoCard(
        doc,
        'Standby',
        snapshot.standbyBytes != null ? formatBytes(snapshot.standbyBytes) : '—'
      )
    )
    panel.append(stats)
    const progress = createEl(doc, 'progress', 'kolnd-meu-pc__progress')
    progress.max = 100
    progress.value = Math.min(100, Math.max(0, Number(snapshot.usedPercent) || 0))
    progress.setAttribute('aria-label', 'Uso de memória RAM')
    panel.append(progress)

    const actions = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    const optimizeGroup = createButton({
      doc,
      label: 'Otimizar working sets',
      variant: 'primary',
      onClick: async () => {
        try {
          const result = await call('system_ram_optimize')
          showToast(result?.ok ? 'success' : 'error', describeRamOptimize(result))
          await loadRam()
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    actions.append(optimizeGroup)
    panel.append(actions)
    renderRamAutoSection(panel)

    const processes = Array.isArray(snapshot.topProcesses) ? snapshot.topProcesses : []
    if (processes.length > 0) {
      const section = createEl(doc, 'div', 'kolnd-meu-pc__section')
      section.append(
        createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Maiores consumidores de memória')
      )
      const list = createEl(doc, 'ul', 'kolnd-meu-pc__list kolnd-meu-pc__list--compact')
      for (const process of processes) {
        const li = createEl(doc, 'li', 'kolnd-meu-pc__file-row')
        li.append(
          createEl(doc, 'span', 'kolnd-meu-pc__file-name', `${process.name} (PID ${process.pid})`)
        )
        li.append(
          createEl(
            doc,
            'span',
            'kolnd-meu-pc__file-size tnum',
            formatBytes(process.workingSetBytes)
          )
        )
        list.append(li)
      }
      section.append(list)
      panel.append(section)
    }
  }

  // ── Benchmark CPU/GPU ──────────────────────────────────────────────────

  // ── Benchmark CPU/GPU ──────────────────────────────────────────────────

  async function loadBenchmark() {
    const panel = panelOf('benchmark')
    state.benchmarkError = null
    state.benchmark = await call('system_benchmark_results')
    renderBenchmark(panel)
  }

  function benchmarkCpuModel(entries) {
    const cpu = entries.find((entry) => isValidBenchmarkEntry(entry) && entry.kind === 'cpu')
    return cpu?.cpuModel || state.monitor?.snapshot?.cpuModel || null
  }

  function benchmarkGpuModel(entries) {
    const gpu = entries.find((entry) => isValidBenchmarkEntry(entry) && entry.kind === 'gpu')
    return gpu?.gpuModel || state.monitor?.snapshot?.gpuModel || null
  }

  function createBenchmarkIcon(className) {
    const wrap = createEl(doc, 'div', className)
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute(
      'd',
      'M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3Zm1 4.5v5.08l3.36 2.43-1.18 1.63L11 13.5V7.5h2Z'
    )
    path.setAttribute('fill', 'currentColor')
    svg.append(path)
    wrap.append(svg)
    return wrap
  }

  function createBenchmarkGauge(doc, label, value, percent, tone = 'accent') {
    const wrap = createEl(doc, 'div', 'kolnd-bench-gauge')
    const head = createEl(doc, 'div', 'kolnd-bench-gauge__head')
    head.append(
      createEl(doc, 'span', 'kolnd-bench-gauge__label', label),
      createEl(doc, 'span', 'kolnd-bench-gauge__value tnum', value)
    )
    const track = createEl(doc, 'div', 'kolnd-bench-gauge__track')
    track.setAttribute('aria-hidden', 'true')
    const fill = createEl(doc, 'div', `kolnd-bench-gauge__fill kolnd-bench-gauge__fill--${tone}`)
    fill.style.width = `${Math.min(100, Math.max(0, Number(percent) || 0))}%`
    track.append(fill)
    wrap.append(head, track)
    return wrap
  }

  function renderBenchmark(panel) {
    clearNode(panel)
    const entries = Array.isArray(state.benchmark) ? state.benchmark : []
    const validCpu = entries.filter(
      (entry) => isValidBenchmarkEntry(entry) && entry.kind === 'cpu'
    )
    const validGpu = entries.filter(
      (entry) => isValidBenchmarkEntry(entry) && entry.kind === 'gpu'
    )
    const latestCpu = validCpu[0] ?? null
    const latestGpu = validGpu[0] ?? null
    const cpuModel = benchmarkCpuModel(entries)
    const gpuModel = benchmarkGpuModel(entries)
    const cores = latestCpu?.threads ?? null

    // ── Hero card ───────────────────────────────────────────────────────
    const hero = createEl(doc, 'section', 'kolnd-bench-hero surface-card')
    hero.setAttribute('aria-labelledby', 'kolnd-bench-title')
    const heroHead = createEl(doc, 'div', 'kolnd-bench-hero__head')
    heroHead.append(createBenchmarkIcon('kolnd-bench-hero__icon'))
    const headingWrap = createEl(doc, 'div', 'kolnd-bench-hero__heading')
    const title = createEl(doc, 'h3', 'kolnd-bench-hero__title', 'Benchmark de CPU e GPU')
    title.id = 'kolnd-bench-title'
    headingWrap.append(
      title,
      createEl(
        doc,
        'p',
        'kolnd-bench-hero__desc',
        'Mede a GPU via WebGL (preenchimento e shaders) e a CPU com carga inteira em todas as threads. Tudo roda localmente, em processos separados — nada sai daqui.'
      )
    )
    heroHead.append(headingWrap)
    hero.append(heroHead)

    const chips = createEl(doc, 'div', 'kolnd-bench-chips')
    const cpuChip = createEl(
      doc,
      'code',
      'kolnd-bench-chip',
      cpuModel || 'Detectando CPU…'
    )
    cpuChip.title = cpuModel || 'Modelo da CPU'
    const coreChip = createEl(
      doc,
      'code',
      'kolnd-bench-chip kolnd-bench-chip--muted',
      cores ? `${cores} thread(s)` : 'Núcleos —'
    )
    if (gpuModel) {
      const gpuChip = createEl(doc, 'code', 'kolnd-bench-chip kolnd-bench-chip--muted', gpuModel)
      gpuChip.title = gpuModel
      chips.append(cpuChip, coreChip, gpuChip)
    } else {
      chips.append(cpuChip, coreChip)
    }
    hero.append(chips)

    const profileWrap = createEl(doc, 'div', 'kolnd-bench-profile-wrap')
    profileWrap.append(
      createEl(
        doc,
        'p',
        'kolnd-bench-profile__label',
        'Perfil da pontuação final'
      )
    )
    const profileGroup = createEl(doc, 'div', 'kolnd-bench-profiles')
    profileGroup.setAttribute('role', 'group')
    profileGroup.setAttribute('aria-label', 'Perfil da pontuação final')
    for (const profile of BENCHMARK_PROFILES) {
      const button = createEl(
        doc,
        'button',
        'kolnd-bench-profile',
        BENCHMARK_PROFILE_LABELS[profile] ?? profile
      )
      button.type = 'button'
      button.setAttribute('aria-pressed', profile === state.benchmarkProfile ? 'true' : 'false')
      button.addEventListener('click', () => {
        state.benchmarkProfile = profile
        if (state.activeTab === 'benchmark') renderBenchmark(panelOf('benchmark'))
      })
      profileGroup.append(button)
    }
    profileWrap.append(
      profileGroup,
      createEl(
        doc,
        'p',
        'kolnd-bench-profile__hint',
        'O perfil só muda o destaque: uma execução gera os resultados de CPU e GPU sem medições extras.'
      )
    )
    hero.append(profileWrap)

    const primaryActions = createEl(doc, 'div', 'kolnd-bench-actions')
    const runAllGroup = createButton({
      doc,
      label: state.benchmarkRunning ? 'Executando benchmark…' : 'Executar benchmark',
      variant: 'primary',
      onClick: () => runAllBenchmark(panel)
    })
    runAllGroup.button.disabled = Boolean(state.benchmarkRunning)
    runAllGroup.button.setAttribute('aria-busy', state.benchmarkRunning ? 'true' : 'false')
    primaryActions.append(runAllGroup)
    if (state.benchmarkRunning) {
      const status = createEl(
        doc,
        'p',
        'kolnd-bench-progress',
        state.benchmarkProgress === 'gpu'
          ? 'Medindo GPU (WebGL)…'
          : state.benchmarkProgress === 'cpu'
            ? 'Medindo CPU…'
            : 'Preparando o benchmark…'
      )
      status.setAttribute('role', 'status')
      status.setAttribute('aria-live', 'polite')
      primaryActions.append(status)
    }
    hero.append(primaryActions)

    const secondary = createEl(doc, 'div', 'kolnd-bench-secondary')
    const cpuGroup = createButton({
      doc,
      label: 'Executar benchmark de CPU',
      variant: 'secondary',
      onClick: async () => {
        const original = cpuGroup.button.textContent
        cpuGroup.button.disabled = true
        cpuGroup.button.textContent = 'Medindo CPU…'
        try {
          const outcome = await call('system_benchmark_cpu', { payload: {} })
          state.benchmark = Array.isArray(outcome?.entries) ? outcome.entries : state.benchmark
          state.benchmarkError = null
          showToast('success', `CPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
          renderBenchmark(panel)
        } catch (err) {
          state.benchmarkError = errorMessage(err)
          showToast('error', errorMessage(err))
          cpuGroup.button.disabled = false
          cpuGroup.button.textContent = original
        }
      }
    })
    cpuGroup.button.disabled = Boolean(state.benchmarkRunning)
    const gpuGroup = createButton({
      doc,
      label: 'Executar benchmark de GPU (WebGL)',
      variant: 'ghost',
      onClick: async () => {
        gpuGroup.button.disabled = true
        gpuGroup.button.textContent = 'Medindo GPU…'
        try {
          const workload = await runGpuBenchmark(win, doc)
          if (!workload.available) {
            showToast('error', workload.reason || 'WebGL indisponível para medir a GPU.')
            gpuGroup.button.disabled = false
            gpuGroup.button.textContent = 'Executar benchmark de GPU (WebGL)'
            return
          }
          const outcome = await call('system_benchmark_save_gpu', {
            payload: { score: workload.score }
          })
          state.benchmark = Array.isArray(outcome?.entries) ? outcome.entries : state.benchmark
          state.benchmarkError = null
          showToast('success', `GPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
          renderBenchmark(panel)
        } catch (err) {
          state.benchmarkError = errorMessage(err)
          showToast('error', errorMessage(err))
          gpuGroup.button.disabled = false
          gpuGroup.button.textContent = 'Executar benchmark de GPU (WebGL)'
        }
      }
    })
    gpuGroup.button.disabled = Boolean(state.benchmarkRunning)
    secondary.append(cpuGroup, gpuGroup)
    hero.append(secondary)
    hero.append(
      createEl(
        doc,
        'p',
        'kolnd-bench-hero__note',
        'Resultados salvos apenas neste PC (últimos 20). GPU via WebGL é indicativa — não é FPS de jogo.'
      )
    )
    panel.append(hero)

    if (state.benchmarkError) {
      const errorBox = createEl(doc, 'div', 'kolnd-meu-pc__notice kolnd-meu-pc__notice--danger')
      errorBox.setAttribute('role', 'alert')
      errorBox.textContent = state.benchmarkError
      panel.append(errorBox)
    }

    // ── Resultado (gauge + cards CPU/GPU) ────────────────────────────────
    if (latestCpu || latestGpu) {
      const metric = selectBenchmarkMetric(entries, state.benchmarkProfile)
      const resultWrap = createEl(doc, 'section', 'kolnd-bench-result')
      const resultHead = createEl(doc, 'div', 'kolnd-bench-result__head')
      const resultTitle = createEl(doc, 'h3', 'kolnd-bench-result__title', 'Resultado')
      resultHead.append(resultTitle)
      if (metric.delta !== null) {
        const delta = createEl(
          doc,
          'span',
          `kolnd-bench-delta ${metric.delta >= 0 ? 'kolnd-bench-delta--up' : 'kolnd-bench-delta--down'}`,
          `${metric.label} ${formatBenchmarkDelta(metric.delta)} vs. execução anterior`
        )
        delta.setAttribute('aria-label', `Variação de ${metric.label} em relação à execução anterior`)
        resultHead.append(delta)
      }
      resultWrap.append(resultHead)

      const gaugeCard = createEl(doc, 'div', 'kolnd-bench-gauge-card surface-card')
      const gaugeTop = createEl(doc, 'div', 'kolnd-bench-gauge-card__top')
      const gaugeInfo = createEl(doc, 'div', 'kolnd-bench-gauge-card__info')
      gaugeInfo.append(
        createEl(doc, 'p', 'kolnd-bench-kicker', 'Pontuação final'),
        createEl(
          doc,
          'p',
          'kolnd-bench-gauge-card__score',
          metric.entry ? formatBenchmarkScore(metric.entry.score) : '—'
        ),
        createEl(
          doc,
          'p',
          'kolnd-bench-gauge-card__subtitle',
          metric.entry
            ? `pts · perfil ${BENCHMARK_PROFILE_LABELS[state.benchmarkProfile]} · destaque ${metric.label}`
            : `Sem resultado de ${metric.label} nesta execução`
        )
      )
      const profileSummary = createEl(doc, 'div', 'kolnd-bench-profile-summary')
      for (const profile of BENCHMARK_PROFILES) {
        const selected = selectBenchmarkMetric(entries, profile)
        const pill = createEl(
          doc,
          'span',
          `kolnd-bench-pill ${profile === state.benchmarkProfile ? 'kolnd-bench-pill--active' : ''}`,
          `${BENCHMARK_PROFILE_LABELS[profile]} ${selected.entry ? formatBenchmarkScore(selected.entry.score) : '—'}`
        )
        profileSummary.append(pill)
      }
      gaugeTop.append(gaugeInfo, profileSummary)
      gaugeCard.append(gaugeTop)
      gaugeCard.append(
        createBenchmarkGauge(
          doc,
          `Aproveitamento (${metric.best > 0 ? `${formatBenchmarkScore(metric.best)} pts de recorde` : 'sem recorde'})`,
          metric.entry ? `${Math.round(benchmarkGaugePercent(metric.entry.score, metric.best))}%` : '—',
          metric.entry ? benchmarkGaugePercent(metric.entry.score, metric.best) : 0,
          'accent'
        )
      )
      gaugeCard.append(
        createEl(
          doc,
          'p',
          'kolnd-bench-gauge-card__note',
          'Pontuação indicativa calculada localmente a partir da carga fixa; a escolha do perfil só altera o destaque.'
        )
      )
      resultWrap.append(gaugeCard)

      const cards = createEl(doc, 'div', 'kolnd-bench-cards')
      const cardDefs = [
        { kind: 'cpu', title: 'CPU', entry: latestCpu, previous: validCpu[1] ?? null, model: cpuModel, tone: 'success' },
        { kind: 'gpu', title: 'GPU', entry: latestGpu, previous: validGpu[1] ?? null, model: gpuModel, tone: 'accent' }
      ]
      for (const cardDef of cardDefs) {
        if (!cardDef.entry) continue
        const card = createEl(doc, 'article', 'kolnd-bench-card surface-card')
        const cardHead = createEl(doc, 'div', 'kolnd-bench-card__head')
        cardHead.append(
          createEl(doc, 'h4', 'kolnd-bench-card__title', cardDef.title),
          createBadge(doc, cardDef.title, cardDef.tone)
        )
        card.append(cardHead)
        const scoreRow = createEl(doc, 'p', 'kolnd-bench-card__score')
        scoreRow.append(
          createEl(doc, 'span', 'kolnd-bench-card__score-value tnum', formatBenchmarkScore(cardDef.entry.score)),
          createEl(doc, 'span', 'kolnd-bench-card__score-unit', 'pts')
        )
        card.append(scoreRow)
        if (cardDef.model) {
          card.append(createEl(doc, 'p', 'kolnd-bench-card__model', cardDef.model))
        }
        const metaParts = []
        if (cardDef.kind === 'cpu' && cardDef.entry.threads) {
          metaParts.push(`${cardDef.entry.threads} thread(s)`)
        }
        if (cardDef.entry.capturedAt) metaParts.push(formatBenchmarkDate(cardDef.entry.capturedAt))
        if (metaParts.length) {
          card.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', metaParts.join(' • ')))
        }
        const best = (cardDef.kind === 'cpu' ? validCpu : validGpu).reduce(
          (max, item) => Math.max(max, item.score),
          0
        )
        card.append(
          createBenchmarkGauge(
            doc,
            `Recorde pessoal: ${formatBenchmarkScore(best)} pts`,
            `${Math.round(benchmarkGaugePercent(cardDef.entry.score, best))}%`,
            benchmarkGaugePercent(cardDef.entry.score, best),
            cardDef.kind === 'gpu' ? 'accent' : 'success'
          )
        )
        if (cardDef.previous) {
          const delta = computeBenchmarkDelta(cardDef.entry.score, cardDef.previous.score)
          if (delta !== null) {
            card.append(
              createEl(
                doc,
                'p',
                `kolnd-bench-delta ${delta >= 0 ? 'kolnd-bench-delta--up' : 'kolnd-bench-delta--down'}`,
                `${formatBenchmarkDelta(delta)} vs. execução anterior`
              )
            )
          }
        }
        cards.append(card)
      }
      resultWrap.append(cards)
      panel.append(resultWrap)
    }

    // ── Histórico ────────────────────────────────────────────────────────
    const historyCard = createEl(doc, 'section', 'kolnd-bench-history surface-card')
    const historyHead = createEl(doc, 'div', 'kolnd-bench-history__head')
    historyHead.append(createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Histórico'))
    if (entries.length > 0) {
      const clearGroup = createButton({
        doc,
        label: 'Limpar histórico',
        variant: 'subtle-danger',
        size: 'sm',
        onClick: () => openBenchmarkClearModal(panel)
      })
      historyHead.append(clearGroup)
    }
    historyCard.append(historyHead)
    if (entries.length === 0) {
      historyCard.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          'Nenhum resultado de benchmark salvo ainda.'
        )
      )
      panel.append(historyCard)
      return
    }
    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
    const seenByKind = { cpu: 0, gpu: 0 }
    for (const entry of entries) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
      const kindLabel = entry.kind === 'gpu' ? 'GPU' : 'CPU'
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
      head.append(
        createEl(
          doc,
          'strong',
          'kolnd-meu-pc__item-title',
          `${kindLabel} — ${formatBenchmarkScore(entry.score)} pontos`
        )
      )
      head.append(
        createBadge(
          doc,
          kindLabel,
          entry.kind === 'gpu' ? 'accent' : 'success'
        )
      )
      const valid = isValidBenchmarkEntry(entry) && (entry.kind === 'cpu' || entry.kind === 'gpu')
      if (valid) {
        const index = seenByKind[entry.kind]
        seenByKind[entry.kind] += 1
        const series = entry.kind === 'gpu' ? validGpu : validCpu
        const previous = series[index + 1] ?? null
        const delta = previous ? computeBenchmarkDelta(entry.score, previous.score) : null
        if (delta !== null) {
          head.append(
            createBadge(
              doc,
              formatBenchmarkDelta(delta),
              delta >= 0 ? 'success' : 'danger'
            )
          )
        }
      }
      li.append(head)
      const parts = []
      if (entry.threads) parts.push(`${entry.threads} thread(s)`)
      if (entry.cpuModel) parts.push(entry.cpuModel)
      if (entry.gpuModel) parts.push(entry.gpuModel)
      if (entry.capturedAt) parts.push(formatBenchmarkDate(entry.capturedAt))
      if (parts.length) li.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', parts.join(' • ')))
      list.append(li)
    }
    historyCard.append(list)
    panel.append(historyCard)
  }

  function openBenchmarkClearModal(panel) {
    openModal({
      title: 'Limpar histórico do benchmark?',
      description:
        'As execuções salvas serão apagadas e a comparação com o melhor resultado nesta máquina volta a ficar vazia. Os resultados futuros continuam sendo salvos normalmente.',
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'clear',
          label: 'Limpar histórico',
          variant: 'danger',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            try {
              const result = await call('system_benchmark_clear')
              state.benchmark = Array.isArray(result) ? result : []
              state.benchmarkError = null
              showToast('success', 'Histórico do benchmark limpo.')
              if (!state.destroyed) renderBenchmark(panel)
              return true
            } catch (err) {
              showToast('error', errorMessage(err))
              return false
            }
          }
        }
      ]
    })
  }

  async function runAllBenchmark(panel) {
    if (state.benchmarkRunning) return
    state.benchmarkRunning = true
    state.benchmarkError = null
    state.benchmarkProgress = 'gpu'
    if (state.activeTab === 'benchmark') renderBenchmark(panel)
    try {
      const workload = await runGpuBenchmark(win, doc)
      if (state.destroyed) return
      if (workload.available) {
        try {
          const outcome = await call('system_benchmark_save_gpu', {
            payload: { score: workload.score }
          })
          state.benchmark = Array.isArray(outcome?.entries) ? outcome.entries : state.benchmark
          showToast('success', `GPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      } else {
        showToast('error', workload.reason || 'WebGL indisponível para medir a GPU.')
      }
      state.benchmarkProgress = 'cpu'
      if (!state.destroyed && state.activeTab === 'benchmark') renderBenchmark(panelOf('benchmark'))
      const outcome = await call('system_benchmark_cpu', { payload: {} })
      state.benchmark = Array.isArray(outcome?.entries) ? outcome.entries : state.benchmark
      showToast('success', `CPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
    } catch (err) {
      state.benchmarkError = errorMessage(err)
      showToast('error', errorMessage(err))
    } finally {
      state.benchmarkRunning = false
      state.benchmarkProgress = null
      if (!state.destroyed && state.activeTab === 'benchmark') renderBenchmark(panelOf('benchmark'))
    }
  }

  function formatBenchmarkScore(score) {
    if (typeof score !== 'number' || !Number.isFinite(score)) return '—'
    return formatDecimal(score, 2)
  }

  /**
   * Carga local de GPU via WebGL (ou fallback 2D) para o benchmark. Nunca faz
   * requisição externa; se o WebGL não estiver disponível devolve
   * `{ available: false }` sem inventar pontuação.
   */
  function runGpuBenchmark(targetWin, targetDoc) {
    return new Promise((resolve) => {
      const createCanvas = () => targetDoc?.createElement?.('canvas')
      const canvas = createCanvas()
      if (!canvas) {
        resolve({ available: false, reason: 'Canvas indisponível para medir a GPU.' })
        return
      }
      const now = () =>
        typeof targetWin?.performance?.now === 'function' ? targetWin.performance.now() : Date.now()
      const finish =
        typeof targetWin?.requestAnimationFrame === 'function'
          ? (callback) => targetWin.requestAnimationFrame(callback)
          : (callback) => setTimeout(() => callback(now()), 16)

      let gl = null
      try {
        gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl')
      } catch {
        gl = null
      }
      if (gl && typeof gl.createShader === 'function') {
        try {
          const compile = (type, source) => {
            const shader = gl.createShader(type)
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
              throw new Error('shader')
            }
            return shader
          }
          const vertex = compile(
            gl.VERTEX_SHADER,
            'attribute vec2 p;void main(){gl_Position=vec4(p,0.0,1.0);}'
          )
          const fragment = compile(
            gl.FRAGMENT_SHADER,
            'precision highp float;uniform float t;void main(){float a=0.0;for(int i=0;i<64;i++){a+=sin(float(i)+t)*cos(t*0.5+float(i)*0.25);}gl_FragColor=vec4(fract(a),0.0,0.0,1.0);}'
          )
          const program = gl.createProgram()
          gl.attachShader(program, vertex)
          gl.attachShader(program, fragment)
          gl.linkProgram(program)
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link')
          gl.useProgram(program)
          const buffer = gl.createBuffer()
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
          const location = gl.getAttribLocation(program, 'p')
          gl.enableVertexAttribArray(location)
          gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
          const timeLocation = gl.getUniformLocation(program, 't')
          const started = now()
          let frames = 0
          const draw = () => {
            const elapsed = now() - started
            gl.uniform1f(timeLocation, elapsed / 100)
            gl.drawArrays(gl.TRIANGLES, 0, 3)
            gl.finish()
            frames += 1
            if (elapsed < 300) {
              finish(draw)
              return
            }
            const score = Math.max(0, frames * 10)
            resolve({ available: true, score: Math.round(score * 100) / 100 })
          }
          finish(draw)
          return
        } catch {
          // cai no fallback 2D
        }
      }
      let context2d = null
      try {
        context2d = canvas.getContext('2d')
      } catch {
        context2d = null
      }
      if (!context2d) {
        resolve({ available: false, reason: 'WebGL indisponível para medir a GPU neste ambiente.' })
        return
      }
      const started = now()
      let frames = 0
      const draw2d = () => {
        const elapsed = now() - started
        context2d.fillStyle = frames % 2 === 0 ? '#e2a33f' : '#151d26'
        context2d.fillRect(0, 0, 128, 128)
        frames += 1
        if (elapsed < 200) {
          finish(draw2d)
          return
        }
        const score = Math.max(0, frames * 5)
        resolve({ available: true, score: Math.round(score * 100) / 100 })
      }
      finish(draw2d)
    })
  }

  // ── Monitor de hardware ────────────────────────────────────────────────

  async function loadMonitor() {
    const panel = panelOf('monitor')
    if (!state.monitor.snapshot) {
      try {
        const snapshot = await call('system_hwmon_sample')
        applyMonitorSnapshot(snapshot)
      } catch (err) {
        state.monitor.error = errorMessage(err)
      }
    }
    renderMonitor(panel)
  }

  function applyMonitorSnapshot(raw) {
    const snapshot = normalizeHwmonSnapshot(raw)
    if (!snapshot) return null
    const monitor = state.monitor
    const previous = monitor.snapshot
    const previousAt = previous ? Date.parse(previous.capturedAt) : NaN
    const currentAt = Date.parse(snapshot.capturedAt)
    const elapsedMs = Number.isFinite(previousAt) && Number.isFinite(currentAt)
      ? currentAt - previousAt
      : NaN
    monitor.netRate = computeNetworkRates(previous, snapshot)
    monitor.processCpu = computeProcessCpuMap(
      monitor.processCpuTimes,
      snapshot.processes,
      elapsedMs
    )
    monitor.processCpuTimes = new Map(
      snapshot.processes.map((process) => [process.pid, process.cpuTimeMs])
    )
    pushMonitorHistory(monitor.history, snapshot, MONITOR_HISTORY_LIMIT, monitor.netRate)
    monitor.previousSnapshot = previous
    monitor.snapshot = snapshot
    monitor.error = null
    return snapshot
  }

  function createMonitorBar(label, percent, tone = 'accent', options = {}) {
    const wrap = createEl(
      doc,
      'div',
      options.className ? `kolnd-monitor-bar ${options.className}` : 'kolnd-monitor-bar'
    )
    const head = createEl(doc, 'div', 'kolnd-monitor-bar__head')
    head.append(
      createEl(doc, 'span', 'kolnd-monitor-bar__label', label),
      createEl(
        doc,
        'span',
        'kolnd-monitor-bar__value tnum',
        options.valueText ?? formatPercent(percent, 1)
      )
    )
    const track = createEl(doc, 'div', 'kolnd-monitor-bar__track')
    const safe = typeof percent === 'number' && Number.isFinite(percent)
      ? Math.min(100, Math.max(0, percent))
      : 0
    track.setAttribute('role', 'progressbar')
    track.setAttribute('aria-label', options.ariaLabel ?? `${label}: uso`)
    track.setAttribute('aria-valuemin', '0')
    track.setAttribute('aria-valuemax', '100')
    track.setAttribute('aria-valuenow', String(Math.round(safe)))
    if (options.ariaValueText) track.setAttribute('aria-valuetext', options.ariaValueText)
    const fill = createEl(doc, 'div', `kolnd-monitor-bar__fill kolnd-monitor-bar__fill--${tone}`)
    fill.style.width = `${safe}%`
    track.append(fill)
    wrap.append(head, track)
    return wrap
  }

  function createSparkline(label, values, className, options = {}) {
    const box = createEl(doc, 'div', `kolnd-monitor-spark ${className ?? ''}`.trim())
    box.append(createEl(doc, 'span', 'kolnd-monitor-spark__label', label))
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 200 48')
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', `Histórico de ${label}`)
    svg.setAttribute('class', 'kolnd-monitor-spark__svg')
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    const d = options.scaled
      ? buildSparklinePathScaled(values, 200, 48)
      : buildSparklinePath(values, 200, 48)
    path.setAttribute('d', d || 'M 0 48 L 200 48')
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke-width', '2')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke-linejoin', 'round')
    path.setAttribute('class', 'kolnd-monitor-spark__path')
    svg.append(path)
    box.append(svg)
    return box
  }

  function renderMonitor(panel) {
    clearNode(panel)
    const monitor = state.monitor
    const snapshot = monitor.snapshot
    const controls = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    const intervalLabel = createEl(doc, 'label', 'kolnd-meu-pc__inline-label', 'Intervalo')
    intervalLabel.htmlFor = 'kolnd-meu-pc-monitor-interval'
    const intervalSelect = createEl(doc, 'select', 'kolnd-meu-pc__select')
    intervalSelect.id = 'kolnd-meu-pc-monitor-interval'
    for (const value of [250, 500, 1000, 2000]) {
      const option = createEl(doc, 'option', null, value === 1000 ? '1 s' : `${value} ms`)
      option.value = String(value)
      if (value === monitor.intervalMs) option.selected = true
      intervalSelect.append(option)
    }
    intervalSelect.addEventListener('change', () => {
      monitor.intervalMs = Number(intervalSelect.value) || 500
      if (monitor.running) {
        call('system_hwmon_start', { payload: { intervalMs: monitor.intervalMs } }).catch(() => {})
      }
    })
    const startGroup = createButton({
      doc,
      label: monitor.running ? 'Parar monitor' : 'Iniciar monitor',
      variant: monitor.running ? 'subtle-danger' : 'primary',
      onClick: () => (monitor.running ? stopMonitor() : startMonitor())
    })
    const sampleGroup = createButton({
      doc,
      label: 'Amostrar agora',
      variant: 'ghost',
      onClick: async () => {
        await sampleOnce()
        if (!state.destroyed && state.activeTab === 'monitor') renderMonitor(panelOf('monitor'))
      }
    })
    controls.append(intervalLabel, intervalSelect, startGroup)
    if (monitor.running) {
      const pauseGroup = createButton({
        doc,
        label: monitor.paused ? 'Retomar monitor' : 'Pausar monitor',
        variant: 'secondary',
        onClick: () => toggleMonitorPause()
      })
      controls.append(pauseGroup)
    }
    controls.append(sampleGroup)
    panel.append(controls)
    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Amostragem leve local (uso de CPU, memória e disco do sistema). O evento system:hwmon é usado quando disponível; sem ele, a tela consulta por intervalo.'
      )
    )
    if (monitor.error) {
      const errorNode = createEl(doc, 'p', 'kolnd-meu-pc__empty', monitor.error)
      errorNode.setAttribute('role', 'alert')
      panel.append(errorNode)
      const retryGroup = createButton({
        doc,
        label: 'Tentar novamente',
        variant: 'secondary',
        size: 'sm',
        onClick: async () => {
          await sampleOnce()
          if (!state.destroyed) renderMonitor(panelOf('monitor'))
        }
      })
      panel.append(retryGroup)
    }
    if (!snapshot) {
      const loading = createEl(doc, 'p', 'kolnd-meu-pc__loading', 'Carregando dados do monitor (GPU, CPU, RAM)…')
      loading.setAttribute('role', 'status')
      panel.append(loading)
      const retryGroup = createButton({
        doc,
        label: 'Tentar novamente',
        variant: 'secondary',
        size: 'sm',
        onClick: async () => {
          await sampleOnce()
          if (!state.destroyed) renderMonitor(panelOf('monitor'))
        }
      })
      retryGroup.button.setAttribute('data-monitor-retry', 'true')
      panel.append(retryGroup)
      return
    }

    const header = createEl(doc, 'section', 'kolnd-monitor-header surface-card')
    const headerText = createEl(doc, 'div', 'kolnd-monitor-header__text')
    headerText.append(
      createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Monitor de hardware'),
      createEl(
        doc,
        'p',
        'kolnd-monitor-header__meta',
        `Última amostra: ${formatTimestamp(snapshot.capturedAt)}`
      ),
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta',
        `Intervalo ${monitor.intervalMs} ms • ${monitor.running ? (monitor.paused ? 'pausado' : 'ao vivo') : 'parado'} • dados locais${snapshot.uptimeSeconds !== null ? ` • ligado há ${formatUptime(snapshot.uptimeSeconds)}` : ''}`
      )
    )
    const statusBadge = createEl(
      doc,
      'span',
      `kolnd-meu-pc__badge kolnd-meu-pc__badge--${monitor.running ? (monitor.paused ? 'warning' : 'success') : 'neutral'}`,
      monitor.running ? (monitor.paused ? 'Pausado' : 'Ao vivo') : 'Parado'
    )
    header.append(headerText, statusBadge)
    panel.append(header)

    const gpuInfo = describeMonitorGpu(snapshot)
    const temps = describeMonitorTemperatures(snapshot)
    const battery = describeMonitorBattery(snapshot)
    const energy = describeMonitorEnergy(snapshot)
    const cpuDetailParts = []
    if (snapshot.cpuCores) {
      cpuDetailParts.push(`${snapshot.cpuCores} ${snapshot.cpuCores === 1 ? 'núcleo' : 'núcleos'}`)
    }
    if (temps.cpu.available) cpuDetailParts.push(temps.cpu.value)
    const cpuDetail = cpuDetailParts.join(' • ') || snapshot.cpuModel || undefined
    const cpuModelDetail = snapshot.cpuCores
      ? `${snapshot.cpuCores} ${snapshot.cpuCores === 1 ? 'núcleo' : 'núcleos'}`
      : 'Modelo identificado localmente'
    const gpuModelDetail = snapshot.gpuVramTotalMb
      ? `VRAM total ${formatVramGb(snapshot.gpuVramTotalMb)}`
      : 'Modelo identificado localmente'
    const cpuTempDetail = temps.cpu.available
      ? temps.cpu.sourceLabel
      : snapshot.sensorsInstalled
        ? 'Driver não devolveu leitura nesta amostra'
        : 'Requer sensores avançados (PawnIO)'
    const gpuTempDetail = temps.gpu.available ? temps.gpu.sourceLabel : 'Indisponível (requer NVML)'
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(doc, 'CPU', formatPercent(snapshot.cpuUsagePercent, 1), cpuDetail),
      createInfoCard(
        doc,
        'RAM',
        formatPercent(snapshot.ramUsedPercent, 1),
        `${formatBytes(snapshot.ramUsedBytes)} de ${formatBytes(snapshot.ramTotalBytes)}`
      ),
      createInfoCard(
        doc,
        'Disco do sistema livre',
        formatPercent(snapshot.systemDiskFreePercent, 1),
        snapshot.systemDiskTotalBytes
          ? `${formatBytes(snapshot.systemDiskFreeBytes)} livres de ${formatBytes(snapshot.systemDiskTotalBytes)}`
          : undefined
      ),
      createInfoCard(doc, 'GPU', gpuInfo.usage, gpuInfo.detail, {
        className: 'kolnd-meu-pc__stat--gpu',
        attrs: { 'data-gpu-usage': gpuInfo.usageAvailable ? 'available' : 'unavailable' }
      }),
      createInfoCard(doc, 'Modelo da CPU', snapshot.cpuModel || 'Não detectado', cpuModelDetail, {
        className: 'kolnd-monitor-info kolnd-monitor-info--model',
        attrs: { 'data-monitor-info': 'cpu-model' }
      }),
      createInfoCard(
        doc,
        'Modelo da GPU',
        snapshot.gpuModel || 'GPU não detectada',
        gpuModelDetail,
        {
          className: 'kolnd-monitor-info kolnd-monitor-info--model',
          attrs: { 'data-monitor-info': 'gpu-model' }
        }
      ),
      createInfoCard(
        doc,
        'Tempo de atividade',
        formatUptime(snapshot.uptimeSeconds),
        snapshot.uptimeSeconds === null ? 'Indisponível' : 'Desde o último boot',
        { className: 'kolnd-monitor-info', attrs: { 'data-monitor-info': 'uptime' } }
      ),
      createInfoCard(doc, 'Temperatura da CPU', temps.cpu.value, cpuTempDetail, {
        className: `kolnd-monitor-info kolnd-monitor-info--temp kolnd-monitor-info--${temps.cpu.tone}`,
        attrs: {
          'data-monitor-info': 'cpu-temp',
          'data-temp-available': temps.cpu.available ? 'true' : 'false'
        }
      }),
      createInfoCard(doc, 'Temperatura da GPU', temps.gpu.value, gpuTempDetail, {
        className: `kolnd-monitor-info kolnd-monitor-info--temp kolnd-monitor-info--${temps.gpu.tone}`,
        attrs: {
          'data-monitor-info': 'gpu-temp',
          'data-temp-available': temps.gpu.available ? 'true' : 'false'
        }
      }),
      createInfoCard(
        doc,
        'Sensores (PawnIO)',
        snapshot.sensorsInstalled ? 'Instalado' : 'Não instalado',
        describeSensors(snapshot.sensorsInstalled)
      ),
      createInfoCard(
        doc,
        'Rede',
        monitor.netRate ? formatDataRate(monitor.netRate.rxBytesPerSec) : '—',
        monitor.netRate
          ? `Download • Envio ${formatDataRate(monitor.netRate.txBytesPerSec)}`
          : 'Aguardando segunda amostra para calcular a taxa'
      )
    )
    if (battery.available) {
      stats.append(
        createInfoCard(doc, 'Bateria', battery.value, battery.detail, {
          className: `kolnd-monitor-info kolnd-monitor-info--battery kolnd-monitor-info--${battery.tone}`,
          attrs: { 'data-monitor-info': 'battery', 'data-battery-tone': battery.tone }
        })
      )
    }
    panel.append(stats)

    const diskUsed =
      snapshot.systemDiskFreePercent === null
        ? null
        : 100 - Math.min(100, Math.max(0, snapshot.systemDiskFreePercent))
    const bars = createEl(doc, 'div', 'kolnd-monitor-bars surface-card')
    bars.append(
      createMonitorBar('Uso da CPU', snapshot.cpuUsagePercent, usageTone(snapshot.cpuUsagePercent)),
      createMonitorBar('Uso da RAM', snapshot.ramUsedPercent, usageTone(snapshot.ramUsedPercent)),
      createMonitorBar('Disco ocupado', diskUsed, usageTone(diskUsed))
    )
    if (gpuInfo.usageAvailable) {
      bars.append(
        createMonitorBar(
          'Uso da GPU',
          snapshot.gpuUsagePercent,
          usageTone(snapshot.gpuUsagePercent)
        )
      )
    } else {
      const unavailable = createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta kolnd-monitor-gpu__unavailable',
        'Uso da GPU: indisponível neste PC (sem leitura NVML/driver compatível).'
      )
      unavailable.setAttribute('role', 'status')
      bars.append(unavailable)
    }
    if (temps.cpu.available) {
      bars.append(
        createMonitorBar('Temperatura da CPU', temps.cpu.percent, temps.cpu.tone, {
          valueText: temps.cpu.value,
          ariaLabel: 'Temperatura da CPU',
          ariaValueText: temps.cpu.value
        })
      )
    }
    if (temps.gpu.available) {
      bars.append(
        createMonitorBar('Temperatura da GPU', temps.gpu.percent, temps.gpu.tone, {
          valueText: temps.gpu.value,
          ariaLabel: 'Temperatura da GPU',
          ariaValueText: temps.gpu.value
        })
      )
    }
    if (battery.available && battery.percent !== null) {
      bars.append(
        createMonitorBar('Bateria', battery.percent, battery.tone, {
          valueText: battery.value,
          ariaLabel: 'Nível da bateria',
          ariaValueText: `${battery.value} • ${battery.detail}`
        })
      )
    }
    if (!temps.cpu.available) {
      const notice = createEl(
        doc,
        'p',
        'kolnd-monitor-notice',
        snapshot.sensorsInstalled
          ? 'Temperatura da CPU indisponível nesta leitura: o driver de sensores não devolveu temperatura (leitura elevada ativa?).'
          : 'Temperatura e potência da CPU dependem dos sensores avançados (PawnIO) com leitura elevada; sem eles a potência é estimada.'
      )
      notice.setAttribute('role', 'status')
      bars.append(notice)
    }
    panel.append(bars)

    const energySection = createEl(doc, 'section', 'kolnd-monitor-energy surface-card')
    energySection.setAttribute('aria-label', 'Uso de energia')
    const energyHead = createEl(doc, 'div', 'kolnd-monitor-energy__head')
    energyHead.append(
      createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Uso de energia'),
      createEl(
        doc,
        'span',
        `kolnd-meu-pc__badge kolnd-meu-pc__badge--${energy.total.available ? 'warning' : 'neutral'}`,
        energy.total.sourceLabel
      )
    )
    energySection.append(energyHead)
    const energyTotal = createEl(doc, 'p', 'kolnd-monitor-energy__total')
    energyTotal.append(
      createEl(doc, 'strong', 'kolnd-monitor-energy__total-value tnum', energy.total.value),
      createEl(
        doc,
        'span',
        'kolnd-monitor-energy__total-label',
        energy.total.available ? 'W no total (estimado)' : 'Total indisponível sem GPU medida'
      )
    )
    energySection.append(energyTotal)
    const energyRows = createEl(doc, 'div', 'kolnd-monitor-energy__rows')
    for (const row of energy.rows) {
      const rowNode = createEl(doc, 'div', 'kolnd-monitor-energy__row')
      rowNode.setAttribute('data-power-row', row.id)
      const rowHead = createEl(doc, 'div', 'kolnd-monitor-energy__row-head')
      rowHead.append(
        createEl(doc, 'span', 'kolnd-monitor-bar__label', row.label),
        createEl(doc, 'span', 'kolnd-monitor-energy__value tnum', row.value),
        createEl(
          doc,
          'span',
          `kolnd-meu-pc__badge kolnd-meu-pc__badge--${row.source === 'measured' ? 'success' : row.available ? 'warning' : 'neutral'}`,
          row.sourceLabel
        )
      )
      rowNode.append(rowHead)
      if (row.available) {
        const track = createEl(doc, 'div', 'kolnd-monitor-bar__track')
        track.setAttribute('role', 'progressbar')
        track.setAttribute('aria-label', `${row.label}: potência`)
        track.setAttribute('aria-valuemin', '0')
        track.setAttribute('aria-valuemax', '100')
        track.setAttribute('aria-valuenow', String(Math.round(row.percent)))
        track.setAttribute('aria-valuetext', row.value)
        const fill = createEl(
          doc,
          'div',
          `kolnd-monitor-bar__fill kolnd-monitor-bar__fill--${row.source === 'measured' ? 'success' : 'accent'}`
        )
        fill.style.width = `${row.percent}%`
        track.append(fill)
        rowNode.append(track)
      }
      energyRows.append(rowNode)
    }
    energySection.append(energyRows)
    energySection.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta kolnd-monitor-energy__hint',
        'A GPU é medida pela NVML (NVIDIA). A CPU e a plataforma são estimadas pelo modelo fixo (classe térmica × uso + 30 W fixos) — não são medições.'
      )
    )
    panel.append(energySection)

    const graphs = createEl(doc, 'div', 'kolnd-monitor-graphs surface-card')
    const graphsHead = createEl(doc, 'div', 'kolnd-monitor-graphs__head')
    graphsHead.append(
      createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Histórico ao vivo'),
      createEl(
        doc,
        'span',
        'kolnd-meu-pc__meta',
        `${monitor.history.cpu.length} amostra(s) na janela`
      )
    )
    graphs.append(graphsHead)
    const graphGrid = createEl(doc, 'div', 'kolnd-monitor-graphs__grid')
    graphGrid.append(
      createSparkline('CPU (%)', monitor.history.cpu, 'kolnd-monitor-spark--cpu'),
      createSparkline('RAM (%)', monitor.history.ram, 'kolnd-monitor-spark--ram')
    )
    if (Array.isArray(monitor.history.gpu) && monitor.history.gpu.length > 0) {
      graphGrid.append(
        createSparkline('GPU (%)', monitor.history.gpu, 'kolnd-monitor-spark--gpu')
      )
    }
    if (Array.isArray(monitor.history.disk) && monitor.history.disk.length > 0) {
      graphGrid.append(
        createSparkline('Disco usado (%)', monitor.history.disk, 'kolnd-monitor-spark--disk')
      )
    }
    if (Array.isArray(monitor.history.net) && monitor.history.net.length > 0) {
      const peak = Math.max(...monitor.history.net)
      graphGrid.append(
        createSparkline(
          `Rede (pico ${formatDataRate(peak)})`,
          monitor.history.net,
          'kolnd-monitor-spark--net',
          { scaled: true }
        )
      )
    }
    graphs.append(graphGrid)
    panel.append(graphs)

    const processesSection = createEl(doc, 'section', 'kolnd-monitor-processes surface-card')
    const processesHead = createEl(doc, 'div', 'kolnd-monitor-processes__head')
    processesHead.append(
      createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Processos principais'),
      (() => {
        const sortWrap = createEl(doc, 'div', 'kolnd-bench-profiles kolnd-bench-profiles--compact')
        sortWrap.setAttribute('role', 'group')
        sortWrap.setAttribute('aria-label', 'Ordenar processos')
        for (const [sortBy, label] of [
          ['memory', 'Por memória'],
          ['cpu', 'Por CPU']
        ]) {
          const button = createEl(doc, 'button', 'kolnd-bench-profile', label)
          button.type = 'button'
          button.setAttribute('aria-pressed', monitor.processSort === sortBy ? 'true' : 'false')
          button.addEventListener('click', () => {
            monitor.processSort = sortBy
            if (!state.destroyed && state.activeTab === 'monitor') renderMonitor(panelOf('monitor'))
          })
          sortWrap.append(button)
        }
        return sortWrap
      })()
    )
    processesSection.append(processesHead)
    const sorted = sortMonitorProcesses(snapshot.processes, monitor.processCpu, monitor.processSort)
    if (sorted.length === 0) {
      processesSection.append(
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__empty',
          'Processos indisponíveis nesta leitura.'
        )
      )
    } else {
      const list = createEl(doc, 'ul', 'kolnd-monitor-process-list')
      const headRow = createEl(doc, 'li', 'kolnd-monitor-process kolnd-monitor-process--head')
      headRow.setAttribute('aria-hidden', 'true')
      headRow.append(
        createEl(doc, 'span', 'kolnd-monitor-process__name', 'Processo'),
        createEl(doc, 'span', 'kolnd-monitor-process__pid', 'PID'),
        createEl(doc, 'span', 'kolnd-monitor-process__memory', 'Memória'),
        createEl(doc, 'span', 'kolnd-monitor-process__cpu', 'CPU'),
        createEl(doc, 'span', 'kolnd-monitor-process__time', 'Tempo de CPU')
      )
      list.append(headRow)
      for (const process of sorted) {
        const row = createEl(doc, 'li', 'kolnd-monitor-process')
        const name = createEl(doc, 'span', 'kolnd-monitor-process__name', process.name)
        name.title = `${process.name} (PID ${process.pid})`
        const cpuTime = createEl(
          doc,
          'span',
          'kolnd-monitor-process__time tnum',
          formatCpuTime(process.cpuTimeMs)
        )
        cpuTime.title = 'Tempo de CPU acumulado'
        row.append(
          name,
          createEl(doc, 'span', 'kolnd-monitor-process__pid tnum', `PID ${process.pid}`),
          createEl(
            doc,
            'span',
            'kolnd-monitor-process__memory tnum',
            formatBytes(process.workingSetBytes)
          ),
          createEl(
            doc,
            'span',
            'kolnd-monitor-process__cpu tnum',
            `${formatPercent(monitor.processCpu.get(process.pid) ?? 0, 1)} CPU`
          ),
          cpuTime
        )
        list.append(row)
      }
      processesSection.append(list)
    }
    panel.append(processesSection)

    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta kolnd-monitor-footnote',
        'Temperatura e potência da CPU dependem dos sensores avançados (PawnIO) com leitura elevada; sem eles, a temperatura exibida é a leitura ACPI aproximada do firmware e a potência da CPU é estimada. Disco e rede são lidos sem elevação.'
      )
    )
  }

  async function sampleOnce() {
    try {
      const snapshot = await call('system_hwmon_sample')
      applyMonitorSnapshot(snapshot)
    } catch (err) {
      state.monitor.error = errorMessage(err)
    }
  }

  function toggleMonitorPause() {
    const monitor = state.monitor
    if (!monitor.running) return
    monitor.paused = !monitor.paused
    if (!state.destroyed && state.activeTab === 'monitor') renderMonitor(panelOf('monitor'))
    showToast('info', monitor.paused ? 'Monitor pausado.' : 'Monitor retomado.')
  }

  async function startMonitor() {
    const monitor = state.monitor
    if (monitor.running) return
    monitor.running = true
    monitor.paused = false
    monitor.error = null
    try {
      await call('system_hwmon_start', { payload: { intervalMs: monitor.intervalMs } })
    } catch {
      // fallback: polling local abaixo
    }
    monitorUnlisten = listenTauriEvent(win, 'system:hwmon', (event) => {
      if (monitor.paused) return
      const snapshot = applyMonitorSnapshot(event?.payload)
      if (!snapshot) return
      renderMonitorIfActive()
    })
    if (!monitorUnlisten) {
      if (monitorTimer) clearInterval(monitorTimer)
      monitorTimer = setInterval(
        async () => {
          if (state.destroyed || !monitor.running || monitor.paused) return
          await sampleOnce()
          renderMonitorIfActive()
        },
        Math.max(100, monitor.intervalMs)
      )
    }
    renderMonitor(panelOf('monitor'))
    showToast('info', 'Monitor de hardware iniciado.')
  }

  async function stopMonitor() {
    const monitor = state.monitor
    if (!monitor.running) return
    monitor.running = false
    monitor.paused = false
    if (monitorTimer) {
      clearInterval(monitorTimer)
      monitorTimer = null
    }
    if (monitorUnlisten) {
      monitorUnlisten()
      monitorUnlisten = null
    }
    try {
      await call('system_hwmon_stop')
    } catch {
      // best-effort
    }
    renderMonitorIfActive()
    showToast('info', 'Monitor de hardware parado.')
  }

  function renderMonitorIfActive() {
    if (state.activeTab === 'monitor' && !state.destroyed) renderMonitor(panelOf('monitor'))
  }

  // ── HUD FPS (PresentMon embarcado) ─────────────────────────────────────

  async function loadHud() {
    const panel = panelOf('hud')
    state.hud = await call('system_hud_status')
    state.hudOverlayVisible = Boolean(state.hud?.config?.visible)
    renderHud(panel)
    if (state.activeTab === 'hud' && state.hudOverlayVisible) startHudOverlay()
    else stopHudOverlay()
  }

  function renderHud(panel) {
    clearNode(panel)
    const status = state.hud || {}
    const config = status.config || {}
    const currentWidth = normalizeHudWidthValue(config.width)
    const currentOpacity = normalizeHudOpacityValue(config.backgroundOpacity)
    const engineOk = Boolean(status.engineBundled)
    const captureActivation =
      typeof status.captureActivation === 'string' ? status.captureActivation : 'idle'
    const captureRetryVisible =
      engineOk && (captureActivation === 'cancelled' || captureActivation === 'failed')
    panel.append(
      createEl(
        doc,
        'p',
        engineOk ? 'kolnd-meu-pc__note' : 'kolnd-meu-pc__warning',
        engineOk
          ? 'Motor PresentMon embarcado encontrado em resources/fps. O Hub não baixa o motor em runtime.'
          : 'Motor PresentMon embarcado ausente em resources/fps. Nada é baixado em runtime; a captura de FPS fica indisponível.'
      )
    )
    if (captureActivation === 'inProgress') {
      const captureStatus = createEl(
        doc,
        'p',
        'kolnd-meu-pc__note kolnd-meu-pc__hud-capture-status',
        'Ativando a captura de FPS automaticamente…'
      )
      captureStatus.setAttribute('role', 'status')
      panel.append(captureStatus)
    } else if (captureRetryVisible) {
      const captureWarning = createEl(
        doc,
        'p',
        'kolnd-meu-pc__warning kolnd-meu-pc__hud-capture-status',
        captureActivation === 'cancelled'
          ? 'A permissão de administrador para a captura de FPS foi cancelada. Use "Tentar ativar captura de FPS" para tentar novamente.'
          : 'A captura de FPS não foi ativada automaticamente. Use "Tentar ativar captura de FPS" para tentar novamente.'
      )
      captureWarning.setAttribute('role', 'alert')
      panel.append(captureWarning)
    }
    const fpsInfo = formatFpsReading(status.fps)
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(doc, 'FPS atual', fpsInfo.value, fpsInfo.detail),
      createInfoCard(
        doc,
        'Atalho global',
        status.shortcutRegistered ? 'Registrado' : 'Inativo',
        config.shortcut ? formatAcceleratorLabel(config.shortcut) : 'Sem atalho configurado'
      ),
      createInfoCard(
        doc,
        'Sobreposição',
        config.visible ? 'Visível' : 'Oculta',
        `Largura ${currentWidth} px • ${HUD_SCALE_LABELS[config.scale] ?? 'Normal'} • Fundo ${currentOpacity}%`
      )
    )
    panel.append(stats)

    const form = createEl(doc, 'div', 'kolnd-meu-pc__form surface-card')
    form.append(createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Configuração do HUD'))
    const shortcutField = createField(doc, {
      id: 'kolnd-hud-shortcut',
      label: 'Atalho global (ex.: Shift+Insert)',
      value: config.shortcut ?? '',
      placeholder: HUD_DEFAULT_SHORTCUT
    })
    const shortcutRow = createEl(doc, 'div', 'kolnd-meu-pc__field-row')
    const captureGroup = createButton({
      doc,
      label: 'Capturar atalho',
      variant: 'ghost',
      size: 'sm',
      onClick: () => captureShortcut(shortcutField)
    })
    const clearGroup = createButton({
      doc,
      label: 'Limpar atalho',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        shortcutField.input.value = ''
        setFieldError(shortcutField, '')
      }
    })
    shortcutRow.append(captureGroup, clearGroup)
    const widthField = createField(doc, {
      id: 'kolnd-hud-width',
      label: `Largura (${HUD_WIDTH_MIN}–${HUD_WIDTH_MAX} px)`,
      type: 'number',
      value: String(currentWidth),
      min: HUD_WIDTH_MIN,
      max: HUD_WIDTH_MAX,
      step: HUD_WIDTH_STEP
    })
    widthField.input.setAttribute('aria-label', 'Tamanho da sobreposição (largura em pixels)')
    const widthRange = createEl(doc, 'input', 'kolnd-meu-pc__hud-range')
    widthRange.type = 'range'
    widthRange.id = 'kolnd-hud-width-range'
    widthRange.min = String(HUD_WIDTH_MIN)
    widthRange.max = String(HUD_WIDTH_MAX)
    widthRange.step = String(HUD_WIDTH_STEP)
    widthRange.value = String(currentWidth)
    widthRange.setAttribute('data-hud-size-control', 'width')
    widthRange.setAttribute('aria-label', 'Tamanho da sobreposição (largura em pixels)')
    widthRange.setAttribute('aria-valuemin', String(HUD_WIDTH_MIN))
    widthRange.setAttribute('aria-valuemax', String(HUD_WIDTH_MAX))
    widthRange.setAttribute('aria-valuenow', String(currentWidth))
    widthRange.setAttribute('aria-valuetext', `${currentWidth} px`)
    const widthRangeValue = createEl(
      doc,
      'output',
      'kolnd-meu-pc__hud-range-value',
      `${currentWidth} px`
    )
    widthRangeValue.setAttribute('for', 'kolnd-hud-width-range')
    widthRangeValue.setAttribute('aria-live', 'polite')
    const widthRangeRow = createEl(doc, 'div', 'kolnd-meu-pc__hud-range-row')
    widthRangeRow.append(widthRange, widthRangeValue)
    const widthPresets = createEl(doc, 'div', 'kolnd-meu-pc__hud-size-presets')
    widthPresets.setAttribute('role', 'group')
    widthPresets.setAttribute('aria-label', 'Tamanhos predefinidos da sobreposição')
    const widthPresetButtons = new Map()
    for (const preset of HUD_WIDTH_PRESETS) {
      const presetGroup = createButton({
        doc,
        label: `${preset.label} (${preset.width} px)`,
        variant: 'ghost',
        size: 'sm',
        className: 'kolnd-meu-pc__hud-size-preset',
        ariaLabel: `Tamanho ${preset.label}: ${preset.width} pixels`,
        onClick: () => applyHudWidth(preset.width, { syncNumber: true, persist: true })
      })
      presetGroup.button.setAttribute('data-hud-width-preset', String(preset.width))
      presetGroup.button.setAttribute(
        'aria-pressed',
        preset.width === currentWidth ? 'true' : 'false'
      )
      widthPresetButtons.set(preset.width, presetGroup.button)
      widthPresets.append(presetGroup)
    }
    const sizeFieldset = createEl(doc, 'fieldset', 'kolnd-meu-pc__hud-size')
    sizeFieldset.setAttribute('aria-label', 'Tamanho da sobreposição')
    sizeFieldset.append(
      createEl(doc, 'legend', 'kolnd-meu-pc__label', 'Tamanho da sobreposição'),
      widthField.wrap,
      widthRangeRow,
      widthPresets
    )
    const opacityField = createField(doc, {
      id: 'kolnd-hud-opacity',
      label: 'Opacidade do fundo (0–100%)',
      type: 'number',
      value: String(currentOpacity),
      min: HUD_OPACITY_MIN,
      max: HUD_OPACITY_MAX,
      step: HUD_OPACITY_STEP
    })
    opacityField.input.setAttribute('aria-label', 'Opacidade do fundo da sobreposição (%)')
    const opacityRange = createEl(doc, 'input', 'kolnd-meu-pc__hud-range')
    opacityRange.type = 'range'
    opacityRange.id = 'kolnd-hud-opacity-range'
    opacityRange.min = String(HUD_OPACITY_MIN)
    opacityRange.max = String(HUD_OPACITY_MAX)
    opacityRange.step = String(HUD_OPACITY_STEP)
    opacityRange.value = String(currentOpacity)
    opacityRange.setAttribute('data-hud-size-control', 'opacity')
    opacityRange.setAttribute('aria-label', 'Opacidade do fundo da sobreposição (%)')
    opacityRange.setAttribute('aria-valuemin', String(HUD_OPACITY_MIN))
    opacityRange.setAttribute('aria-valuemax', String(HUD_OPACITY_MAX))
    opacityRange.setAttribute('aria-valuenow', String(currentOpacity))
    opacityRange.setAttribute('aria-valuetext', `${currentOpacity}%`)
    const opacityRangeValue = createEl(
      doc,
      'output',
      'kolnd-meu-pc__hud-range-value',
      `${currentOpacity}%`
    )
    opacityRangeValue.setAttribute('for', 'kolnd-hud-opacity-range')
    opacityRangeValue.setAttribute('aria-live', 'polite')
    const opacityRangeRow = createEl(doc, 'div', 'kolnd-meu-pc__hud-range-row')
    opacityRangeRow.append(opacityRange, opacityRangeValue)
    const opacityFieldset = createEl(doc, 'fieldset', 'kolnd-meu-pc__hud-size')
    opacityFieldset.setAttribute('aria-label', 'Opacidade do fundo da sobreposição')
    opacityFieldset.append(
      createEl(doc, 'legend', 'kolnd-meu-pc__label', 'Opacidade do fundo'),
      opacityField.wrap,
      opacityRangeRow
    )
    const appearanceControls = createEl(doc, 'div', 'kolnd-meu-pc__hud-appearance')
    appearanceControls.append(sizeFieldset, opacityFieldset)

    function syncHudWidthControls(value) {
      widthRange.value = String(value)
      widthRange.setAttribute('aria-valuenow', String(value))
      widthRange.setAttribute('aria-valuetext', `${value} px`)
      widthRangeValue.textContent = `${value} px`
      for (const [presetWidth, button] of widthPresetButtons) {
        button.setAttribute('aria-pressed', presetWidth === value ? 'true' : 'false')
      }
    }

    function applyHudWidth(raw, { syncNumber = true, persist = true } = {}) {
      const previous = normalizeHudWidthValue(state.hud?.config?.width)
      const value = normalizeHudWidthValue(raw, previous)
      if (syncNumber) widthField.input.value = String(value)
      syncHudWidthControls(value)
      if (syncNumber) setFieldError(widthField, '')
      mergeHudConfig({ width: value })
      updateOverlay()
      if (persist && previous !== value) {
        void persistHudPatch({ width: value }, () => {
          const restored = normalizeHudWidthValue(state.hud?.config?.width)
          widthField.input.value = String(restored)
          syncHudWidthControls(restored)
          updateOverlay()
        })
      }
      return value
    }

    function syncHudOpacityControls(value) {
      opacityRange.value = String(value)
      opacityRange.setAttribute('aria-valuenow', String(value))
      opacityRange.setAttribute('aria-valuetext', `${value}%`)
      opacityRangeValue.textContent = `${value}%`
    }

    function applyHudOpacity(raw, { syncNumber = true, persist = true } = {}) {
      const previous = normalizeHudOpacityValue(state.hud?.config?.backgroundOpacity)
      const value = normalizeHudOpacityValue(raw, previous)
      if (syncNumber) opacityField.input.value = String(value)
      syncHudOpacityControls(value)
      if (syncNumber) setFieldError(opacityField, '')
      mergeHudConfig({ backgroundOpacity: value })
      updateOverlay()
      if (persist && previous !== value) {
        void persistHudPatch({ backgroundOpacity: value }, () => {
          const restored = normalizeHudOpacityValue(state.hud?.config?.backgroundOpacity)
          opacityField.input.value = String(restored)
          syncHudOpacityControls(restored)
          updateOverlay()
        })
      }
      return value
    }

    widthField.input.addEventListener('input', () => {
      const raw = widthField.input.value
      if (raw === '') return
      const value = Number(raw)
      if (!Number.isFinite(value) || value < HUD_WIDTH_MIN || value > HUD_WIDTH_MAX) return
      applyHudWidth(value, { syncNumber: false, persist: true })
    })
    widthField.input.addEventListener('change', () => {
      const raw = widthField.input.value
      const value = Number(raw)
      if (raw === '' || !Number.isFinite(value) || value < HUD_WIDTH_MIN || value > HUD_WIDTH_MAX) {
        setFieldError(widthField, `A largura deve ficar entre ${HUD_WIDTH_MIN} e ${HUD_WIDTH_MAX} px.`)
        return
      }
      setFieldError(widthField, '')
      applyHudWidth(value, { syncNumber: true, persist: true })
    })
    widthRange.addEventListener('input', () =>
      applyHudWidth(Number(widthRange.value), { syncNumber: true, persist: true })
    )
    widthRange.addEventListener('change', () =>
      applyHudWidth(Number(widthRange.value), { syncNumber: true, persist: true })
    )
    opacityField.input.addEventListener('input', () => {
      const raw = opacityField.input.value
      if (raw === '') return
      const value = Number(raw)
      if (!Number.isFinite(value) || value < HUD_OPACITY_MIN || value > HUD_OPACITY_MAX) return
      applyHudOpacity(value, { syncNumber: false, persist: true })
    })
    opacityField.input.addEventListener('change', () => {
      const raw = opacityField.input.value
      const value = Number(raw)
      if (raw === '' || !Number.isFinite(value) || value < HUD_OPACITY_MIN || value > HUD_OPACITY_MAX) {
        setFieldError(opacityField, 'A opacidade deve ficar entre 0 e 100%.')
        return
      }
      setFieldError(opacityField, '')
      applyHudOpacity(value, { syncNumber: true, persist: true })
    })
    opacityRange.addEventListener('input', () =>
      applyHudOpacity(Number(opacityRange.value), { syncNumber: true, persist: true })
    )
    opacityRange.addEventListener('change', () =>
      applyHudOpacity(Number(opacityRange.value), { syncNumber: true, persist: true })
    )

    const scaleWrap = createEl(doc, 'div', 'kolnd-meu-pc__field')
    const scaleLabel = createEl(doc, 'label', 'kolnd-meu-pc__label', 'Escala')
    scaleLabel.htmlFor = 'kolnd-hud-scale'
    const scaleSelect = createEl(doc, 'select', 'kolnd-meu-pc__select')
    scaleSelect.id = 'kolnd-hud-scale'
    for (const scale of HUD_SCALES) {
      const option = createEl(doc, 'option', null, HUD_SCALE_LABELS[scale] ?? scale)
      option.value = scale
      if (scale === (config.scale ?? 'normal')) option.selected = true
      scaleSelect.append(option)
    }
    scaleSelect.value = HUD_SCALES.includes(config.scale) ? config.scale : 'normal'
    scaleSelect.addEventListener('change', () => {
      const previous = state.hud?.config?.scale ?? 'normal'
      const scale = HUD_SCALES.includes(scaleSelect.value) ? scaleSelect.value : 'normal'
      scaleSelect.value = scale
      mergeHudConfig({ scale })
      updateOverlay()
      if (scale !== previous) {
        void persistHudPatch({ scale }, () => {
          scaleSelect.value = state.hud?.config?.scale ?? 'normal'
          updateOverlay()
        })
      }
    })
    scaleWrap.append(scaleLabel, scaleSelect)

    const visibleField = createEl(doc, 'div', 'kolnd-meu-pc__field')
    const visibleLabel = createEl(doc, 'label', 'kolnd-meu-pc__label', 'Sobreposição')
    visibleLabel.htmlFor = 'kolnd-hud-visible'
    const visibleSelect = createEl(doc, 'select', 'kolnd-meu-pc__select')
    visibleSelect.id = 'kolnd-hud-visible'
    for (const [value, label] of [
      ['true', 'Visível'],
      ['false', 'Oculta']
    ]) {
      const option = createEl(doc, 'option', null, label)
      option.value = value
      if (String(Boolean(config.visible)) === value) option.selected = true
      visibleSelect.append(option)
    }
    visibleField.append(visibleLabel, visibleSelect)

    const currentItems = normalizeHudItems(config.items)
    const currentCategories = normalizeHudCategories(config.categories)
    const itemInputs = new Map()
    const categoryInputs = new Map()
    const cardsFieldset = createEl(doc, 'fieldset', 'kolnd-meu-pc__hud-cards')
    cardsFieldset.setAttribute(
      'aria-label',
      'Categorias e métricas exibidas na sobreposição'
    )
    cardsFieldset.append(
      createEl(
        doc,
        'legend',
        'kolnd-meu-pc__label',
        'Categorias e métricas exibidas na sobreposição'
      )
    )
    const cardsGrid = createEl(doc, 'div', 'kolnd-meu-pc__hud-cards-grid')
    for (const category of HUD_CATEGORIES) {
      const card = createEl(doc, 'section', 'kolnd-meu-pc__hud-card')
      card.setAttribute('data-hud-category-card', category.id)
      const cardHead = createEl(doc, 'div', 'kolnd-meu-pc__hud-card-head')
      const cardHeading = createEl(doc, 'div', 'kolnd-meu-pc__hud-card-heading')
      cardHeading.append(
        createEl(doc, 'h4', 'kolnd-meu-pc__hud-card-title', category.label),
        createEl(doc, 'p', 'kolnd-meu-pc__hud-card-desc', category.description)
      )
      const categoryId = `kolnd-hud-category-${category.id}`
      const categoryToggle = createEl(doc, 'label', 'kolnd-meu-pc__switch')
      categoryToggle.htmlFor = categoryId
      const categoryInput = createEl(doc, 'input', 'kolnd-meu-pc__switch-input')
      const lockedCategory = category.id === 'fps'
      categoryInput.type = 'checkbox'
      categoryInput.id = categoryId
      categoryInput.checked = lockedCategory ? true : currentCategories[category.id] === true
      categoryInput.setAttribute(
        'aria-label',
        lockedCategory
          ? `Categoria ${category.label} (${HUD_FPS_LOCK_HINT})`
          : `Ativar categoria ${category.label}`
      )
      categoryInput.setAttribute('data-hud-category', category.id)
      if (lockedCategory) {
        categoryInput.disabled = true
        categoryInput.setAttribute('data-hud-locked', 'true')
      }
      const categoryTrack = createEl(doc, 'span', 'kolnd-meu-pc__switch-track')
      categoryTrack.setAttribute('aria-hidden', 'true')
      categoryTrack.append(createEl(doc, 'span', 'kolnd-meu-pc__switch-thumb'))
      categoryToggle.append(categoryInput, categoryTrack)
      categoryInput.addEventListener('change', () => {
        if (lockedCategory) {
          categoryInput.checked = true
          return
        }
        const checked = Boolean(categoryInput.checked)
        const previousCategories = normalizeHudCategories(state.hud?.config?.categories)
        const nextCategories = collectHudCategories(categoryInputs)
        mergeHudConfig({ categories: nextCategories })
        syncHudCardState(card, checked)
        void persistHudPatch({ categories: { [category.id]: checked } }, () => {
          categoryInput.checked = previousCategories[category.id] === true
          mergeHudConfig({ categories: previousCategories })
          syncHudCardState(card, categoryInput.checked)
        })
      })
      categoryInputs.set(category.id, categoryInput)
      cardHead.append(cardHeading, categoryToggle)
      card.append(cardHead)

      const cardItems = createEl(doc, 'div', 'kolnd-meu-pc__hud-card-items')
      for (const item of HUD_ITEM_TOGGLES.filter((entry) => entry.category === category.id)) {
        const lockedItem = item.key === 'fps'
        const row = createEl(
          doc,
          'label',
          lockedItem
            ? 'kolnd-meu-pc__hud-toggle kolnd-meu-pc__hud-toggle--locked'
            : 'kolnd-meu-pc__hud-toggle'
        )
        const inputId = `kolnd-hud-item-${item.key.replace(/\./g, '-')}`
        row.htmlFor = inputId
        const textWrap = createEl(doc, 'span', 'kolnd-meu-pc__hud-toggle-text')
        const description = lockedItem ? HUD_FPS_LOCK_HINT : item.description
        textWrap.append(
          createEl(doc, 'span', 'kolnd-meu-pc__toggle-text', item.label),
          createEl(doc, 'span', 'kolnd-meu-pc__toggle-hint', description)
        )
        const input = createEl(doc, 'input', 'kolnd-meu-pc__switch-input')
        input.type = 'checkbox'
        input.id = inputId
        input.checked = lockedItem ? true : Boolean(currentItems[item.key])
        input.setAttribute(
          'aria-label',
          lockedItem ? `${item.label} (${HUD_FPS_LOCK_HINT})` : item.label
        )
        input.setAttribute('data-hud-item', item.key)
        if (lockedItem) {
          input.disabled = true
          input.setAttribute('data-hud-locked', 'true')
        }
        const track = createEl(doc, 'span', 'kolnd-meu-pc__switch-track')
        track.setAttribute('aria-hidden', 'true')
        track.append(createEl(doc, 'span', 'kolnd-meu-pc__switch-thumb'))
        input.addEventListener('change', () => {
          if (lockedItem) {
            input.checked = true
            return
          }
          const checked = Boolean(input.checked)
          const nextItems = collectHudItems(itemInputs)
          mergeHudConfig({ items: nextItems })
          void persistHudPatch({ items: { [item.key]: checked } })
        })
        itemInputs.set(item.key, input)
        row.append(textWrap, input, track)
        cardItems.append(row)
      }
      card.append(cardItems)
      syncHudCardState(card, currentCategories[category.id] === true)
      cardsGrid.append(card)
    }
    cardsFieldset.append(cardsGrid)

    form.append(
      shortcutField.wrap,
      shortcutRow,
      appearanceControls,
      scaleWrap,
      visibleField,
      cardsFieldset
    )

    const actions = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    const saveGroup = createButton({
      doc,
      label: 'Salvar configuração do HUD',
      variant: 'primary',
      onClick: async () => {
        const validation = validateHudForm({
          shortcut: shortcutField.input.value,
          visible: visibleSelect.value === 'true',
          width: widthField.input.value,
          scale: scaleSelect.value,
          backgroundOpacity: opacityField.input.value,
          items: collectHudItems(itemInputs),
          categories: collectHudCategories(categoryInputs)
        })
        setFieldError(shortcutField, validation.errors.shortcut)
        setFieldError(widthField, validation.errors.width)
        setFieldError(opacityField, validation.errors.backgroundOpacity)
        if (!validation.ok) {
          showToast('error', 'Revise os campos destacados do HUD.')
          return
        }
        try {
          await call('system_hud_config_set', { payload: validation.values })
          showToast('success', 'Configuração do HUD salva.')
          await loadHud()
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    const enableHotkey = createButton({
      doc,
      label: 'Ativar atalho global',
      variant: 'secondary',
      onClick: async () => {
        try {
          await call('system_hud_hotkey_enable')
          showToast('success', 'Atalho global ativado.')
          await loadHud()
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    const disableHotkey = createButton({
      doc,
      label: 'Desativar atalho global',
      variant: 'ghost',
      onClick: async () => {
        try {
          await call('system_hud_hotkey_disable')
          showToast('info', 'Atalho global desativado.')
          await loadHud()
        } catch (err) {
          showToast('error', errorMessage(err))
        }
      }
    })
    const overlayGroup = createButton({
      doc,
      label: state.hudOverlayVisible ? 'Ocultar sobreposição' : 'Mostrar sobreposição',
      variant: 'ghost',
      onClick: () => toggleHudOverlay()
    })
    actions.append(saveGroup, enableHotkey, disableHotkey, overlayGroup)
    if (captureRetryVisible) {
      const retryCaptureGroup = createButton({
        doc,
        label: state.hudActivateBusy
          ? 'Ativando captura…'
          : 'Tentar ativar captura de FPS',
        variant: 'secondary',
        onClick: () => activateHudCapture()
      })
      retryCaptureGroup.button.disabled = Boolean(state.hudActivateBusy)
      actions.append(retryCaptureGroup)
    }
    form.append(actions)
    form.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'A sobreposição é uma janela própria sempre no topo (canto superior esquerdo), sem foco e com clique atravessando. O FPS fica sempre ativo na sobreposição (frametime e processo são configuráveis). Ao iniciar a sobreposição, inclusive pelo atalho global, a captura de FPS é ativada automaticamente com um único pedido de permissão de administrador (sessão ETW). Se a permissão for cancelada ou falhar, use o botão "Tentar ativar captura de FPS". As informações marcadas são refletidas na sobreposição em tempo real e reaplicadas quando a janela é recriada.'
      )
    )
    panel.append(form)
    updateOverlay()
  }

  function collectHudItems(inputs) {
    const items = { ...HUD_DEFAULT_ITEMS }
    for (const [key, input] of inputs) {
      items[key] = Boolean(input.checked)
    }
    return items
  }

  function collectHudCategories(inputs) {
    const categories = { ...HUD_DEFAULT_CATEGORIES }
    for (const [id, input] of inputs) {
      categories[id] = Boolean(input.checked)
    }
    return categories
  }

  function mergeHudConfig(patch) {
    if (!state.hud) return
    const current = state.hud.config || {}
    const next = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) }
    next.items = normalizeHudItems(next.items)
    next.categories = normalizeHudCategories(next.categories)
    state.hud = { ...state.hud, config: next }
  }

  function syncHudCardState(card, enabled) {
    if (!card) return
    if (enabled) card.classList.remove('kolnd-meu-pc__hud-card--off')
    else card.classList.add('kolnd-meu-pc__hud-card--off')
    card.setAttribute('data-hud-category-enabled', enabled ? 'true' : 'false')
  }

  async function persistHudPatch(patch, onFailure) {
    try {
      const updated = await call('system_hud_config_set', { payload: patch })
      if (updated && typeof updated === 'object') mergeHudConfig(updated)
    } catch (err) {
      showToast('error', errorMessage(err))
      if (typeof onFailure === 'function') onFailure()
      try {
        if (state.hud) await loadHud()
      } catch {
        // mantém o último estado conhecido
      }
    }
  }

  async function activateHudCapture() {
    if (state.hudActivateBusy) return
    state.hudActivateBusy = true
    if (!state.destroyed && state.activeTab === 'hud') renderHud(panelOf('hud'))
    try {
      const result = await call('system_hud_fps_activate')
      if (result?.cancelled) {
        showToast('info', result?.error || 'Ativação da captura cancelada.')
      } else if (result?.ok) {
        if (result.reading) state.hudReading = result.reading
        showToast('success', 'Captura de FPS ativada.')
      } else {
        showToast('error', result?.error || 'Não foi possível ativar a captura de FPS.')
      }
      if (!state.destroyed) await loadHud()
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.hudActivateBusy = false
      if (!state.destroyed && state.activeTab === 'hud') renderHud(panelOf('hud'))
    }
  }

  function captureShortcut(field) {
    if (shortcutsCleanup) shortcutsCleanup()
    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cleanup()
        return
      }
      const accelerator = acceleratorFromKeyEvent(event)
      if (!accelerator) return
      event.preventDefault()
      event.stopPropagation()
      field.input.value = accelerator
      setFieldError(field, '')
      cleanup()
    }
    const cleanup = () => {
      doc.removeEventListener('keydown', onKeydown, true)
      shortcutsCleanup = null
    }
    doc.addEventListener('keydown', onKeydown, true)
    shortcutsCleanup = cleanup
    showToast('info', 'Pressione a combinação de teclas. Esc cancela.')
  }

  async function toggleHudOverlay() {
    if (state.hudBusy) return false
    state.hudBusy = true
    const nextVisible = !(state.hudOverlayVisible === true)
    try {
      const updated = await call('system_hud_config_set', { payload: { visible: nextVisible } })
      const patch = updated && typeof updated === 'object' ? updated : { visible: nextVisible }
      state.hudOverlayVisible = Boolean(patch.visible ?? nextVisible)
      if (state.hud) mergeHudConfig(patch)
      if (state.hudOverlayVisible) startHudOverlay()
      else stopHudOverlay()
    } catch (err) {
      showToast('error', errorMessage(err))
      state.hudOverlayVisible = Boolean(state.hud?.config?.visible)
      if (state.hudOverlayVisible) startHudOverlay()
      else stopHudOverlay()
    } finally {
      state.hudBusy = false
    }
    if (!state.destroyed && state.activeTab === 'hud') renderHud(panelOf('hud'))
    updateOverlay()
    return state.hudOverlayVisible
  }

  async function syncHudFromBackend() {
    try {
      const status = await call('system_hud_status')
      if (state.destroyed || !status || typeof status !== 'object') return
      state.hud = status
      state.hudOverlayVisible = Boolean(status.config?.visible)
      if (state.activeTab === 'hud') {
        if (state.hudOverlayVisible) startHudOverlay()
        else stopHudOverlay()
        renderHud(panelOf('hud'))
      }
      updateOverlay()
    } catch {
      // best-effort: o backend continua sendo a fonte de verdade
    }
  }

  function startHudOverlay() {
    updateOverlay()
    if (state.hudFpsTimer) return
    const poll = async () => {
      if (state.destroyed || !state.hudOverlayVisible) return
      try {
        const payload = await call('system_hud_fps')
        state.hudReading = payload?.reading ?? null
      } catch {
        state.hudReading = null
      }
      updateOverlay()
    }
    poll()
    state.hudFpsTimer = setInterval(poll, 1000)
  }

  function stopHudOverlay() {
    updateOverlay()
    if (state.hudFpsTimer) {
      clearInterval(state.hudFpsTimer)
      state.hudFpsTimer = null
    }
  }

  function setOverlayStyle(name, value) {
    if (!overlay.style) return
    if (typeof overlay.style.setProperty === 'function') overlay.style.setProperty(name, value)
    else overlay.style[name] = value
  }

  function updateOverlay() {
    const show = state.hudOverlayVisible === true && state.activeTab === 'hud'
    overlay.hidden = !show
    const config = state.hud?.config || {}
    const width = normalizeHudWidthValue(config.width)
    const opacity = normalizeHudOpacityValue(config.backgroundOpacity)
    const scale = HUD_SCALES.includes(config.scale) ? config.scale : 'normal'
    overlay.style.width = `${width}px`
    setOverlayStyle('--kolnd-hud-overlay-width', `${width}px`)
    setOverlayStyle('--kolnd-hud-overlay-opacity', String(opacity / 100))
    overlay.setAttribute('data-hud-width', String(width))
    overlay.setAttribute('data-hud-background-opacity', String(opacity))
    overlay.setAttribute('data-hud-scale', scale)
    const info = formatFpsReading(state.hudReading ?? state.hud?.fps)
    overlayTitle.textContent = info.value
    overlayDetail.textContent = info.detail
  }

  hudToggleUnlisten = listenTauriEvent(win, 'system:hud-toggle', () => {
    if (state.activeTab === 'hud' || state.hud) void syncHudFromBackend()
  })
  const displayRevertedUnlisten = listenTauriEvent(
    win,
    'system:display-reverted',
    handleDisplayRevertedEvent
  )
  if (typeof displayRevertedUnlisten === 'function') {
    destroyHandlers.push(displayRevertedUnlisten)
  }
  const speedProgressUnlisten = listenTauriEvent(win, 'system:speedtest-progress', (event) => {
    const progress = normalizeSpeedTestProgress(event?.payload ?? event)
    if (!progress) return
    if (!state.speedtest.running) return
    state.speedtest.progress = progress
    updateSpeedTestProgressNodes(progress)
  })
  if (typeof speedProgressUnlisten === 'function') {
    destroyHandlers.push(speedProgressUnlisten)
  }
  const ramAutoUnlisten = listenTauriEvent(win, 'system:ram-auto', (event) => {
    const status = applyRamAutoStatus(event?.payload ?? event)
    if (!status) return
    state.ramAuto.feedback = null
    state.ramAuto.feedbackMessage = ''
    const refs = state.ramAuto.refs
    if (refs?.field?.input && doc.activeElement !== refs.field.input) {
      refs.field.input.value = state.ramAuto.draftInterval
    }
    updateRamAutoNodes()
  })
  if (typeof ramAutoUnlisten === 'function') {
    destroyHandlers.push(ramAutoUnlisten)
  }
  const saudeWindowsProgressUnlisten = listenTauriEvent(
    win,
    'saude-windows:progress',
    (event) => {
      const payload =
        event && typeof event === 'object' && 'payload' in event ? event.payload : event
      const progress = normalizeHealthWindowsProgress(payload)
      if (!progress) return
      state.healthWindows = progress
      updateHealthWindowsNodes()
    }
  )
  if (typeof saudeWindowsProgressUnlisten === 'function') {
    destroyHandlers.push(saudeWindowsProgressUnlisten)
  }

  // ── API do controlador ─────────────────────────────────────────────────

  function mount(container) {
    const target = container ?? options.container
    if (target && typeof target.append === 'function') {
      if (root.parentNode !== target) target.append(root)
    }
  }

  async function start() {
    if (state.started) return
    state.started = true
    mount()
    selectTab(state.activeTab)
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    if (state.speedtest.running) {
      try {
        void call('system_speedtest_cancel').catch(() => {})
      } catch {
        // best-effort: o socket fecha junto com a janela
      }
    }
    state.speedtest.host = null
    state.speedtest.refs = null
    state.ramAuto.refs = null
    state.healthRefs = null
    stopMonitor()
    stopHudOverlay()
    stopVideoCountdown()
    stopPowerCountdown()
    state.videoPending = null
    if (shortcutsCleanup) shortcutsCleanup()
    if (hudToggleUnlisten) hudToggleUnlisten()
    for (const modal of Array.from(ownedModals)) {
      try {
        modal.destroy()
      } catch {
        // best-effort
      }
    }
    ownedModals.clear()
    if (activeErrorState && typeof activeErrorState.destroy === 'function') {
      try {
        activeErrorState.destroy()
      } catch {
        // best-effort
      }
    }
    if (ownToastRegion && typeof toastRegion.remove === 'function') toastRegion.remove()
    if (root.parentNode) root.parentNode.removeChild(root)
    for (const cleanup of destroyHandlers) cleanup()
    destroyHandlers = []
  }

  mount()

  return {
    getElement: () => root,
    mount,
    start,
    loadTab,
    reloadActiveTab,
    selectTab,
    getActiveTab: () => state.activeTab,
    destroy,
    toggleHudOverlay
  }
}
