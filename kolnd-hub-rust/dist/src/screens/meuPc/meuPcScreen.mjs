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
  Object.freeze({ id: 'network', label: 'Rede/DNS' }),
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
export const HUD_DEFAULT_BACKGROUND_OPACITY = 60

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
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values: {
      shortcut,
      visible,
      width: Math.round(width / HUD_WIDTH_STEP) * HUD_WIDTH_STEP,
      scale,
      backgroundOpacity: Math.round(opacity / 5) * 5
    }
  }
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

function createInfoCard(doc, label, value, detail) {
  const card = createEl(doc, 'div', 'kolnd-meu-pc__stat surface-card')
  card.append(createEl(doc, 'span', 'kolnd-meu-pc__stat-label', label))
  card.append(createEl(doc, 'strong', 'kolnd-meu-pc__stat-value tnum', value))
  if (detail) card.append(createEl(doc, 'span', 'kolnd-meu-pc__stat-detail', detail))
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
    winget: null,
    wingetBusyId: null,
    wingetRunning: false,
    wingetCancelRequested: false,
    wingetOutcomes: {},
    wingetSummary: null,
    wingetTotal: 0,
    wingetDone: 0,
    network: null,
    speedtest: {
      confirming: false,
      running: false,
      cancelling: false,
      progress: null,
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
    monitor: { running: false, intervalMs: 500, snapshot: null, error: null },
    hud: null,
    hudOverlayVisible: false,
    hudReading: null,
    hudFpsTimer: null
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
    for (const item of items) {
      if (counts[item.importance] !== undefined) counts[item.importance] += 1
    }
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(doc, 'Programas na inicialização', String(items.length)),
      createInfoCard(doc, 'Críticos', String(counts.critico)),
      createInfoCard(doc, 'Recomendados', String(counts.recomendado)),
      createInfoCard(doc, 'Opcionais/Inúteis', String(counts.opcional + counts.inutil))
    )
    panel.append(stats)
    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Ativar/desativar grava o status em StartupApproved (somente itens do usuário). Itens do sistema são somente leitura. A importância fica salva localmente.'
      )
    )
    if (items.length === 0) {
      panel.append(
        createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhum programa de inicialização encontrado.')
      )
      return
    }
    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
    for (const item of items) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
      head.append(createEl(doc, 'strong', 'kolnd-meu-pc__item-title', item.name || 'Item'))
      const status = item.status === 'enabled' ? 'Ativado' : 'Desativado'
      head.append(createBadge(doc, status, item.status === 'enabled' ? 'success' : 'neutral'))
      head.append(createBadge(doc, importanceLabel(item.importance), item.importance))
      if (item.importanceSource === 'manual') head.append(createBadge(doc, 'Manual', 'accent'))
      if (item.scope === 'sistema') head.append(createBadge(doc, 'Sistema', 'warning'))
      li.append(head)
      if (item.command) {
        const command = createEl(doc, 'code', 'kolnd-meu-pc__code', item.command)
        li.append(command)
      }
      const metaParts = []
      metaParts.push(
        item.location === 'pasta-inicializacao' ? 'Pasta de Inicialização' : 'Registro'
      )
      if (item.arch) metaParts.push(`${item.arch} bits`)
      if (item.detail) metaParts.push(item.detail)
      if (metaParts.length)
        li.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', metaParts.join(' • ')))

      const actions = createEl(doc, 'div', 'kolnd-meu-pc__item-actions')
      const toggleGroup = createButton({
        doc,
        label: item.status === 'enabled' ? 'Desativar' : 'Ativar',
        variant: item.status === 'enabled' ? 'subtle-danger' : 'secondary',
        size: 'sm',
        onClick: () => toggleStartupItem(item)
      })
      if (!item.editable) {
        toggleGroup.button.disabled = true
        toggleGroup.button.title = 'Itens do sistema exigem permissão de administrador.'
      }
      actions.append(toggleGroup)

      const selectId = `kolnd-startup-importance-${encodeURIComponent(item.id).slice(0, 48)}`
      const label = createEl(doc, 'label', 'kolnd-meu-pc__inline-label', 'Importância')
      label.htmlFor = selectId
      const select = createEl(doc, 'select', 'kolnd-meu-pc__select')
      select.id = selectId
      for (const level of IMPORTANCE_LEVELS) {
        const option = createEl(doc, 'option', null, importanceLabel(level))
        option.value = level
        if (level === item.importance) option.selected = true
        select.append(option)
      }
      select.addEventListener('change', () => setStartupImportance(item, select.value))
      actions.append(label, select)
      li.append(actions)
      list.append(li)
    }
    panel.append(list)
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
    } catch (err) {
      showToast('error', errorMessage(err))
    }
  }

  async function setStartupImportance(item, importance) {
    try {
      await call('system_startup_set_importance', { payload: { id: item.id, importance } })
      showToast('success', `Importância definida como ${importanceLabel(importance)}.`)
      await loadStartup()
    } catch (err) {
      showToast('error', errorMessage(err))
    }
  }

  // ── Vídeo e energia ────────────────────────────────────────────────────

  async function loadVideo() {
    const panel = panelOf('video')
    state.video = await call('system_video_get')
    state.videoBusy = false
    renderVideo(panel)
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
    try {
      state.winget = await call('system_winget_list', { force: Boolean(force) })
    } finally {
      state.wingetBusyId = null
      state.wingetRunning = false
    }
    renderWinget(panel)
  }

  function renderWinget(panel) {
    clearNode(panel)
    const result = state.winget || {}
    const items = Array.isArray(result.items) ? result.items : []
    const running = Boolean(state.wingetRunning)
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
      upgradeAllGroup.button.disabled = running || Boolean(state.wingetBusyId)
      headBar.append(upgradeAllGroup)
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

    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
    for (const item of items) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
      head.append(createEl(doc, 'strong', 'kolnd-meu-pc__item-title', item.name || item.id))
      const outcome = state.wingetOutcomes?.[item.id]
      const busy = state.wingetBusyId === item.id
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
      upgradeGroup.button.disabled = Boolean(state.wingetBusyId) || running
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
    if (state.wingetRunning || state.wingetBusyId) return
    const current = state.winget || {}
    const items = Array.isArray(current.items) ? current.items : []
    if (items.length === 0) return
    state.wingetRunning = true
    state.wingetCancelRequested = false
    state.wingetSummary = null
    state.wingetTotal = items.length
    state.wingetDone = 0
    state.wingetOutcomes = Object.fromEntries(
      items.map((item) => [item.id, { status: 'aguardando' }])
    )
    renderWinget(panelOf('winget'))

    let okCount = 0
    let errorCount = 0
    let cancelledCount = 0
    for (const item of items) {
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
    state.wingetSummary = { text: `Fila concluída: ${parts.join(', ')}.`, tone }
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

  // ── Rede/DNS ───────────────────────────────────────────────────────────

  async function loadNetwork() {
    const panel = panelOf('network')
    state.network = await call('system_network_get')
    renderNetwork(panel)
  }

  function renderNetwork(panel) {
    clearNode(panel)
    const adapters = Array.isArray(state.network?.adapters) ? state.network.adapters : []
    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Leitura apenas: servidores DNS e adaptadores vêm do Windows e não são alterados aqui.'
      )
    )
    const speedHost = createEl(doc, 'div', 'kolnd-meu-pc__speedtest-host')
    state.speedtest.host = speedHost
    renderSpeedTest(speedHost)
    panel.append(speedHost)
    if (adapters.length === 0) {
      panel.append(
        createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhum adaptador de rede ativo foi encontrado.')
      )
      return
    }
    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
    for (const adapter of adapters) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
      head.append(createEl(doc, 'strong', 'kolnd-meu-pc__item-title', adapter.name || 'Adaptador'))
      head.append(
        createBadge(
          doc,
          adapter.dhcpEnabled ? 'DHCP' : 'Manual',
          adapter.dhcpEnabled ? 'accent' : 'neutral'
        )
      )
      li.append(head)
      const dns = Array.isArray(adapter.dnsServers) ? adapter.dnsServers : []
      const chips = createEl(doc, 'div', 'kolnd-meu-pc__chips')
      if (dns.length === 0)
        chips.append(createEl(doc, 'span', 'kolnd-meu-pc__meta', 'Nenhum servidor DNS informado'))
      else for (const server of dns) chips.append(createBadge(doc, server, 'neutral'))
      li.append(chips)
      list.append(li)
    }
    panel.append(list)
  }

  function updateSpeedTestProgressNodes(progress) {
    const refs = state.speedtest.refs
    if (!refs || !refs.statusEl) return
    const current = progress ?? state.speedtest.progress
    if (!current) {
      refs.statusEl.textContent = 'Conectando ao servidor neutro…'
      if (refs.progressEl) {
        refs.progressEl.value = 0
        refs.progressEl.setAttribute('aria-valuenow', '0')
        refs.progressEl.setAttribute('aria-label', 'Progresso do download')
      }
      if (refs.detailEl) {
        refs.detailEl.textContent =
          'O primeiro ~20% do tempo é descartado como aquecimento; nada é salvo.'
      }
      return
    }
    const phaseLabel = current.phase === 'upload' ? 'Enviando' : 'Baixando'
    refs.statusEl.textContent = `${phaseLabel}… ${current.percent}% · ${formatSpeedTestMbps(current.mbps)}`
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
  }

  function renderSpeedTest(host) {
    if (!host) return
    clearNode(host)
    const st = state.speedtest
    const card = createEl(doc, 'section', 'kolnd-meu-pc__speedtest surface-card')
    card.setAttribute('aria-label', 'Teste de velocidade da conexão')
    card.setAttribute('aria-busy', st.running ? 'true' : 'false')
    const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
    head.append(createEl(doc, 'h3', 'kolnd-meu-pc__section-title', 'Velocidade da conexão'))
    head.append(createBadge(doc, 'Sob demanda', 'accent'))
    card.append(head)
    card.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Download e upload em Mbps, com aquecimento descartado e possibilidade de cancelar. Só roda quando você confirma; nenhum dado pessoal é enviado ou salvo.'
      )
    )

    if (st.running) {
      const wrap = createEl(doc, 'div', 'kolnd-meu-pc__speedtest-running')
      const status = createEl(
        doc,
        'p',
        'kolnd-meu-pc__speedtest-status',
        'Conectando ao servidor neutro…'
      )
      status.setAttribute('role', 'status')
      status.setAttribute('aria-live', 'polite')
      const progress = createEl(doc, 'progress', 'kolnd-meu-pc__progress')
      progress.max = 100
      progress.value = 0
      progress.setAttribute('role', 'progressbar')
      progress.setAttribute('aria-valuemin', '0')
      progress.setAttribute('aria-valuemax', '100')
      progress.setAttribute('aria-valuenow', '0')
      progress.setAttribute('aria-label', 'Progresso do download')
      const detail = createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta',
        'O primeiro ~20% do tempo é descartado como aquecimento; nada é salvo.'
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
      wrap.append(status, progress, detail, cancelGroup)
      card.append(wrap)
      st.refs = {
        statusEl: status,
        progressEl: progress,
        detailEl: detail,
        cancelButton: cancelGroup.button
      }
      updateSpeedTestProgressNodes(st.progress)
    } else {
      st.refs = null
      if (st.confirming) {
        const confirmWrap = createEl(doc, 'div', 'kolnd-meu-pc__speedtest-confirm')
        confirmWrap.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__note',
            'O teste baixa e envia bytes anônimos por cerca de 10 s (download ~5 s, upload ~4 s) para um servidor neutro (Cloudflare Speed). Nenhum dado pessoal é enviado ou salvo; o resultado não é gravado em disco.'
          )
        )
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
        confirmWrap.append(startGroup, dismissGroup)
        card.append(confirmWrap)
      } else {
        const hasOutcome = Boolean(st.result || st.error || st.notice)
        const testGroup = createButton({
          doc,
          label: hasOutcome ? 'Testar novamente' : 'Testar conexão',
          variant: 'secondary',
          onClick: () => {
            if (state.speedtest.running) return
            state.speedtest.confirming = true
            state.speedtest.error = null
            state.speedtest.notice = null
            renderSpeedTest(host)
          }
        })
        card.append(testGroup)
        card.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__meta',
            'Download por ~5 s e upload por ~4 s, com o primeiro trecho descartado como aquecimento. Em conexões rápidas o teste pode passar de dezenas de MB.'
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
      if (result && (result.downloadMbps !== null || result.uploadMbps !== null)) {
        const results = createEl(doc, 'div', 'kolnd-meu-pc__stats kolnd-meu-pc__speedtest-results')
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
          createInfoCard(
            doc,
            'Latência',
            formatSpeedTestLatency(result.latencyMs),
            'TTFB do download'
          )
        )
        card.append(results)
        card.append(
          createEl(
            doc,
            'p',
            'kolnd-meu-pc__meta',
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
    st.progress = null
    st.result = null
    st.error = null
    st.notice = null
    renderSpeedTest(host)
    try {
      const raw = await call('system_speedtest_start')
      if (state.destroyed) return
      const result = normalizeSpeedTestResult(raw)
      st.running = false
      st.cancelling = false
      st.progress = null
      st.refs = null
      if (!result) {
        st.result = null
        st.error = 'O teste de velocidade respondeu em um formato inesperado.'
      } else {
        st.result = result
        if (result.cancelled) {
          st.notice = 'Teste de velocidade cancelado; nenhum resultado foi salvo.'
        } else if (!result.ok) {
          st.error = result.error || 'O teste de velocidade não foi concluído.'
        }
      }
      renderSpeedTestIfCurrent(host)
    } catch (err) {
      if (state.destroyed) return
      st.running = false
      st.cancelling = false
      st.progress = null
      st.refs = null
      st.result = null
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
    state.programs = await call('system_programs_get')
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
      const payload = elevated ? { id: program.id, elevated: true } : { id: program.id }
      const result = await call('system_programs_uninstall', { payload })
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
        state.programs = await call('system_programs_get')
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
    state.health = await call('system_health_history')
    renderHealth(panel)
  }

  function renderHealth(panel) {
    clearNode(panel)
    const history = Array.isArray(state.health) ? state.health : []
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
    const bar = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    bar.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Histórico local com até 500 amostras / 30 dias. Somente métricas agregadas (RAM, disco e temperaturas quando disponíveis); nenhum dado pessoal é gravado.'
      ),
      collectGroup
    )
    panel.append(bar)
    if (history.length === 0) {
      panel.append(
        createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhuma amostra de saúde registrada ainda.')
      )
      return
    }
    const latest = history[0]
    const volume = Array.isArray(latest.discos?.[0]?.volumes) ? latest.discos[0].volumes[0] : null
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(
        doc,
        'RAM em uso',
        formatPercent(latest.ramUsedPercent, 1),
        latest.at ? formatTimestamp(latest.at) : undefined
      ),
      createInfoCard(
        doc,
        volume ? `Disco ${volume.letra} livre` : 'Disco do sistema',
        volume ? formatPercent(volume.livrePercent, 1) : '—',
        'Volume do sistema'
      ),
      createInfoCard(doc, 'Amostras no histórico', String(history.length)),
      createInfoCard(
        doc,
        'Temperaturas',
        latest.cpuTempC != null || latest.gpuTempC != null ? 'Disponíveis' : '—',
        'Leituras térmicas exigem sensores locais'
      )
    )
    panel.append(stats)
    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list kolnd-meu-pc__list--compact')
    for (const sample of history.slice(0, MAX_HEALTH_SAMPLES_RENDER)) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__file-row')
      li.append(createEl(doc, 'span', 'kolnd-meu-pc__file-name', formatTimestamp(sample.at)))
      const disk = sample.discos?.[0]?.volumes?.[0]
      const parts = [`RAM ${formatPercent(sample.ramUsedPercent, 1)}`]
      if (disk) parts.push(`disco ${disk.letra} ${formatPercent(disk.livrePercent, 1)} livre`)
      li.append(createEl(doc, 'span', 'kolnd-meu-pc__file-size', parts.join(' • ')))
      list.append(li)
    }
    panel.append(list)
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
    const purgeGroup = createButton({
      doc,
      label: 'Limpar memória standby (UAC)',
      variant: 'secondary',
      onClick: () => confirmRamPurge()
    })
    actions.append(optimizeGroup, purgeGroup)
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

  function confirmRamPurge() {
    openModal({
      title: 'Limpar memória standby?',
      description:
        'O Windows pedirá permissão de administrador (UAC). Nenhum programa é fechado; se você cancelar, nada é alterado.',
      content: [
        createEl(
          doc,
          'p',
          'kolnd-meu-pc__meta',
          'A limpeza da standby list é uma operação avançada do Windows. A otimização de working sets não exige administrador.'
        )
      ],
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'purge',
          label: 'Solicitar elevação',
          variant: 'primary',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            try {
              const result = await call('system_ram_purge')
              showToast(
                result?.ok ? 'success' : result?.cancelled ? 'info' : 'error',
                describeRamOptimize(result)
              )
              await loadRam()
            } catch (err) {
              showToast('error', errorMessage(err))
            }
            return true
          }
        }
      ]
    })
  }

  // ── Benchmark CPU/GPU ──────────────────────────────────────────────────

  async function loadBenchmark() {
    const panel = panelOf('benchmark')
    state.benchmark = await call('system_benchmark_results')
    renderBenchmark(panel)
  }

  function renderBenchmark(panel) {
    clearNode(panel)
    const entries = Array.isArray(state.benchmark) ? state.benchmark : []
    const bar = createEl(doc, 'div', 'kolnd-meu-pc__toolbar')
    const cpuGroup = createButton({
      doc,
      label: 'Executar benchmark de CPU',
      variant: 'primary',
      onClick: async () => {
        const original = cpuGroup.button.textContent
        cpuGroup.button.disabled = true
        cpuGroup.button.textContent = 'Medindo CPU…'
        try {
          const outcome = await call('system_benchmark_cpu', { payload: {} })
          state.benchmark = Array.isArray(outcome?.entries) ? outcome.entries : state.benchmark
          showToast('success', `CPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
          renderBenchmark(panel)
        } catch (err) {
          showToast('error', errorMessage(err))
          cpuGroup.button.disabled = false
          cpuGroup.button.textContent = original
        }
      }
    })
    const gpuGroup = createButton({
      doc,
      label: 'Executar benchmark de GPU (WebGL)',
      variant: 'secondary',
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
          showToast('success', `GPU: ${formatBenchmarkScore(outcome?.entry?.score)} pontos.`)
          renderBenchmark(panel)
        } catch (err) {
          showToast('error', errorMessage(err))
          gpuGroup.button.disabled = false
          gpuGroup.button.textContent = 'Executar benchmark de GPU (WebGL)'
        }
      }
    })
    bar.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__note',
        'Testes locais e determinísticos; resultados salvos apenas neste PC (últimos 20).'
      ),
      cpuGroup,
      gpuGroup
    )
    panel.append(bar)
    if (entries.length === 0) {
      panel.append(
        createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Nenhum resultado de benchmark salvo ainda.')
      )
      return
    }
    const list = createEl(doc, 'ul', 'kolnd-meu-pc__list')
    for (const entry of entries) {
      const li = createEl(doc, 'li', 'kolnd-meu-pc__item surface-card')
      const head = createEl(doc, 'div', 'kolnd-meu-pc__item-head')
      head.append(
        createEl(
          doc,
          'strong',
          'kolnd-meu-pc__item-title',
          `${entry.kind === 'gpu' ? 'GPU' : 'CPU'} — ${formatBenchmarkScore(entry.score)} pontos`
        )
      )
      head.append(
        createBadge(
          doc,
          entry.kind === 'gpu' ? 'GPU' : 'CPU',
          entry.kind === 'gpu' ? 'accent' : 'success'
        )
      )
      li.append(head)
      const parts = []
      if (entry.threads) parts.push(`${entry.threads} thread(s)`)
      if (entry.cpuModel) parts.push(entry.cpuModel)
      if (entry.gpuModel) parts.push(entry.gpuModel)
      if (entry.capturedAt) parts.push(formatTimestamp(entry.capturedAt))
      li.append(createEl(doc, 'p', 'kolnd-meu-pc__meta', parts.join(' • ')))
      list.append(li)
    }
    panel.append(list)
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
        state.monitor.snapshot = await call('system_hwmon_sample')
      } catch (err) {
        state.monitor.error = errorMessage(err)
      }
    }
    renderMonitor(panel)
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
        renderMonitor(panel)
      }
    })
    controls.append(intervalLabel, intervalSelect, startGroup, sampleGroup)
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
    }
    if (!snapshot) {
      panel.append(createEl(doc, 'p', 'kolnd-meu-pc__empty', 'Sem amostra do monitor ainda.'))
      return
    }
    const stats = createEl(doc, 'div', 'kolnd-meu-pc__stats')
    stats.append(
      createInfoCard(
        doc,
        'CPU',
        formatPercent(snapshot.cpuUsagePercent, 1),
        snapshot.cpuModel || 'Modelo não detectado'
      ),
      createInfoCard(
        doc,
        'RAM',
        formatPercent(snapshot.ramUsedPercent, 1),
        `${formatBytes(snapshot.ramUsedBytes)} de ${formatBytes(snapshot.ramTotalBytes)}`
      ),
      createInfoCard(
        doc,
        'Disco do sistema livre',
        formatPercent(snapshot.systemDiskFreePercent, 1)
      ),
      createInfoCard(doc, 'GPU', snapshot.gpuModel || 'Não detectada')
    )
    panel.append(stats)
    panel.append(
      createEl(
        doc,
        'p',
        'kolnd-meu-pc__meta',
        `Última amostra: ${formatTimestamp(snapshot.capturedAt)}`
      )
    )
  }

  async function sampleOnce() {
    try {
      const snapshot = await call('system_hwmon_sample')
      state.monitor.snapshot = snapshot
      state.monitor.error = null
    } catch (err) {
      state.monitor.error = errorMessage(err)
    }
  }

  async function startMonitor() {
    const monitor = state.monitor
    if (monitor.running) return
    monitor.running = true
    monitor.error = null
    try {
      await call('system_hwmon_start', { payload: { intervalMs: monitor.intervalMs } })
    } catch {
      // fallback: polling local abaixo
    }
    monitorUnlisten = listenTauriEvent(win, 'system:hwmon', (event) => {
      const snapshot = event?.payload
      if (snapshot && typeof snapshot === 'object') {
        monitor.snapshot = snapshot
        monitor.error = null
        renderMonitorIfActive()
      }
    })
    if (!monitorUnlisten) {
      if (monitorTimer) clearInterval(monitorTimer)
      monitorTimer = setInterval(
        async () => {
          if (state.destroyed || !monitor.running) return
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
    if (state.activeTab === 'monitor') renderMonitor(panelOf('monitor'))
  }

  // ── HUD FPS (PresentMon embarcado) ─────────────────────────────────────

  async function loadHud() {
    const panel = panelOf('hud')
    state.hud = await call('system_hud_status')
    state.hudOverlayVisible = Boolean(state.hud?.config?.visible)
    renderHud(panel)
    if (state.hudOverlayVisible) startHudOverlay()
    else stopHudOverlay()
  }

  function renderHud(panel) {
    clearNode(panel)
    const status = state.hud || {}
    const config = status.config || {}
    const engineOk = Boolean(status.engineBundled)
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
        `Largura ${config.width ?? HUD_DEFAULT_WIDTH} px • ${HUD_SCALE_LABELS[config.scale] ?? 'Normal'}`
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
      value: String(config.width ?? HUD_DEFAULT_WIDTH),
      min: HUD_WIDTH_MIN,
      max: HUD_WIDTH_MAX,
      step: HUD_WIDTH_STEP
    })
    const opacityField = createField(doc, {
      id: 'kolnd-hud-opacity',
      label: 'Opacidade do fundo (0–100%)',
      type: 'number',
      value: String(config.backgroundOpacity ?? HUD_DEFAULT_BACKGROUND_OPACITY),
      min: 0,
      max: 100,
      step: 5
    })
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

    form.append(
      shortcutField.wrap,
      shortcutRow,
      widthField.wrap,
      scaleWrap,
      opacityField.wrap,
      visibleField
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
          backgroundOpacity: opacityField.input.value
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
    form.append(actions)
    panel.append(form)
    updateOverlay()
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

  function toggleHudOverlay() {
    state.hudOverlayVisible = !state.hudOverlayVisible
    if (state.hudOverlayVisible) startHudOverlay()
    else stopHudOverlay()
    updateOverlay()
    renderHud(panelOf('hud'))
  }

  function startHudOverlay() {
    overlay.hidden = false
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
    overlay.hidden = true
    if (state.hudFpsTimer) {
      clearInterval(state.hudFpsTimer)
      state.hudFpsTimer = null
    }
  }

  function updateOverlay() {
    overlay.hidden = !state.hudOverlayVisible
    const info = formatFpsReading(state.hudReading ?? state.hud?.fps)
    overlayTitle.textContent = info.value
    overlayDetail.textContent = info.detail
  }

  hudToggleUnlisten = listenTauriEvent(win, 'system:hud-toggle', () => {
    if (state.activeTab === 'hud' || state.hud) toggleHudOverlay()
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
    stopMonitor()
    stopHudOverlay()
    stopVideoCountdown()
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
