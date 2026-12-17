// Tela Configurações do Kolnd Hub (Task 14).
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–13), consumindo os
// componentes base (Button, Modal, Toast, ErrorState) e os tokens do tema.
// Seções: Geral, Atalhos, Registro de uso e Zona de perigo.
//
// Todo comando IPC devolve `{ success, data?, error? }`; o renderer valida o
// formato antes de usar. Nenhum uso de `innerHTML`, nenhuma requisição externa
// e nenhuma telemetria: o registro de uso vive só no disco local do usuário.

import { createButton } from '../../components/button.mjs'
import { createModal } from '../../components/modal.mjs'
import { createToast, createToastRegion } from '../../components/toast.mjs'
import { createErrorState } from '../../components/errorState.mjs'
import { canUninstallHub, createUninstallFlow, getHubGateMessage } from './uninstallFlow.mjs'

export const SETTINGS_CLASS = 'kolnd-settings'
export const UNINSTALL_PHRASE = 'Kolnd Hub'
export const USAGE_RETENTION_OPTIONS = Object.freeze([7, 30, 90])
export const USAGE_RETENTION_DEFAULT = 30
export const THEMES = Object.freeze(['dark'])
export const LANGUAGES = Object.freeze(['pt-BR'])
export const USAGE_EVENT_TYPES = Object.freeze([
  'session-start',
  'session-end',
  'page-view',
  'app-launch',
  'app-stop',
  'game-launch',
  'action'
])
export const USAGE_EVENT_TYPE_LABELS = Object.freeze({
  'session-start': 'Sessão iniciada',
  'session-end': 'Sessão encerrada',
  'page-view': 'Página aberta',
  'app-launch': 'App aberto',
  'app-stop': 'App fechado',
  'game-launch': 'Jogo iniciado',
  action: 'Ação'
})
export const USAGE_PAGES = Object.freeze([
  'dashboard',
  'settings',
  'inicializacao',
  'biblioteca',
  'chat',
  'absolem'
])
export const USAGE_PAGE_LABELS = Object.freeze({
  dashboard: 'Dashboard',
  settings: 'Configurações',
  inicializacao: 'Inicialização',
  biblioteca: 'Biblioteca',
  chat: 'Chat',
  absolem: 'Absolem'
})
export const SHORTCUT_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'hud',
    label: 'HUD',
    description: 'Abrir ou ocultar a sobreposição de FPS.',
    helpId: 'shortcut.hud'
  }),
  Object.freeze({
    id: 'bigPicture',
    label: 'Big Picture',
    description: 'Abrir ou fechar o modo Big Picture.',
    helpId: 'shortcut.big-picture'
  })
])
export const SHORTCUT_ACTION_LABELS = Object.freeze({
  hud: 'HUD',
  bigPicture: 'Big Picture'
})
export const TABS = Object.freeze([
  Object.freeze({ id: 'general', label: 'Geral' }),
  Object.freeze({ id: 'shortcuts', label: 'Atalhos' }),
  Object.freeze({ id: 'usage', label: 'Registro de uso' }),
  Object.freeze({ id: 'danger', label: 'Zona de perigo' })
])

// ── Lógica pura (testada em `settingsScreen.test.mjs`) ────────────────────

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

/**
 * Separa "desativar" de "entrada inválida": `null`, `''` e só espaços
 * desativam sem erro; accelerator válido vira a forma canônica.
 */
export function parseShortcutInput(input) {
  if (input === null) return { ok: true, value: null }
  if (typeof input !== 'string') {
    return { ok: false, error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.' }
  }
  const trimmed = input.trim()
  if (!trimmed) return { ok: true, value: null }
  const normalized = normalizeAccelerator(trimmed)
  if (!normalized) {
    return { ok: false, error: 'Atalho inválido. Use combinações como Ctrl+Alt+K.' }
  }
  return { ok: true, value: normalized }
}

/** Devolve a OUTRA ação que usa o mesmo accelerator canônico ou `null`. */
export function findShortcutConflict(candidate, status, selfAction) {
  const target = normalizeAccelerator(candidate)
  if (!target) return null
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === selfAction) continue
    const current = status?.[action.id]?.accelerator
    if (normalizeAccelerator(current) === target) return action.id
  }
  return null
}

/** Mensagem de conflito interno entre atalhos. */
export function conflictMessage(actionId) {
  return `Este atalho já está em uso por ${SHORTCUT_ACTION_LABELS[actionId] ?? actionId}.`
}

/** Valida preferências gerais espelhando as allowlists do backend. */
export function validateGeneralPreferences(input = {}) {
  const errors = {}
  const theme = typeof input.theme === 'string' ? input.theme : ''
  if (!THEMES.includes(theme)) errors.theme = 'Tema inválido.'
  const language = typeof input.language === 'string' ? input.language : ''
  if (!LANGUAGES.includes(language)) errors.language = 'Idioma inválido.'
  const values = { theme, language }
  for (const key of ['notifyOnCrash', 'startWithWindows']) {
    if (typeof input[key] !== 'boolean') errors[key] = 'Valor inválido.'
    else values[key] = input[key]
  }
  return { ok: Object.keys(errors).length === 0, errors, values }
}

/** Valida o formulário do registro de uso (retenção ∈ {7, 30, 90}). */
export function validateUsageLogForm(input = {}) {
  const errors = {}
  const enabled = input.enabled
  if (typeof enabled !== 'boolean') errors.enabled = 'Valor inválido.'
  const retentionDays = Number(input.retentionDays)
  if (!USAGE_RETENTION_OPTIONS.includes(retentionDays)) {
    errors.retentionDays = 'Retenção inválida: use 7, 30 ou 90 dias.'
  }
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values: { enabled, retentionDays }
  }
}

/** `true` quando o texto digitado confere com `Kolnd Hub` (case-insensitive). */
export function matchesUninstallPhrase(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === UNINSTALL_PHRASE.toLowerCase()
}

/** Habilita a ação destrutiva somente com frase correta e UI desbloqueada. */
export function isUninstallActionEnabled({ phrase, locked = false, busy = false } = {}) {
  return matchesUninstallPhrase(phrase) && !locked && !busy
}

/** Duração em pt-BR (segundos → s/min/h). */
export function formatUsageDuration(seconds) {
  const total = Math.floor(Number(seconds))
  if (!Number.isFinite(total) || total <= 0) return '0 s'
  if (total < 60) return `${total} s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

/** Data/hora ISO exibida de forma curta (`YYYY-MM-DD HH:mm:ss`). */
export function formatUsageTimestamp(ts) {
  const text = String(ts ?? '')
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(text)
  return match ? `${match[1]} ${match[2]}` : text
}

/** Descrição pt-BR de um evento do registro de uso. */
export function describeUsageEvent(event) {
  if (!event || typeof event !== 'object') return 'Evento inválido'
  const label = USAGE_EVENT_TYPE_LABELS[event.type] ?? event.type ?? 'Evento'
  switch (event.type) {
    case 'page-view':
      return `${label}: ${USAGE_PAGE_LABELS[event.page] ?? event.page ?? '—'}`
    case 'session-start':
      return event.version ? `${label} (v${event.version})` : label
    case 'session-end':
      return `${label} (${formatUsageDuration(event.durationSeconds)})`
    case 'app-launch':
    case 'app-stop':
      return `${label}: ${event.name || event.appId || '—'}`
    case 'game-launch':
      return `${label}: ${event.name || event.gameId || '—'}`
    case 'action': {
      const actionLabel =
        event.action === 'config-export'
          ? 'Exportar configuração'
          : event.action === 'config-import'
            ? 'Importar configuração'
            : event.action || '—'
      return `${label}: ${actionLabel}`
    }
    default:
      return label
  }
}

/** `true` para `AAAA-MM-DD` com data real no calendário. */
export function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

/** Monta o payload de filtros do registro de uso (só campos válidos). */
export function buildUsageFilters(input = {}) {
  const errors = {}
  const payload = {}
  const from = typeof input.from === 'string' ? input.from.trim() : ''
  if (from) {
    if (!isDateKey(from)) errors.from = 'Use o formato AAAA-MM-DD.'
    else payload.from = from
  }
  const to = typeof input.to === 'string' ? input.to.trim() : ''
  if (to) {
    if (!isDateKey(to)) errors.to = 'Use o formato AAAA-MM-DD.'
    else payload.to = to
  }
  if (payload.from && payload.to && payload.from > payload.to) {
    errors.to = 'A data final deve ser igual ou posterior à inicial.'
  }
  const type = typeof input.type === 'string' ? input.type.trim() : ''
  if (type) {
    if (!USAGE_EVENT_TYPES.includes(type)) errors.type = 'Tipo de evento inválido.'
    else payload.type = type
  }
  const page = typeof input.page === 'string' ? input.page.trim() : ''
  if (page) {
    if (!USAGE_PAGES.includes(page)) errors.page = 'Página inválida.'
    else payload.page = page
  }
  return { ok: Object.keys(errors).length === 0, errors, payload }
}

/** Estado do selo de um atalho (rótulo + tom visual). */
export function shortcutStatusBadge(binding) {
  if (!binding || typeof binding !== 'object') return { label: 'Desativado', tone: 'neutral' }
  if (binding.error) return { label: 'Falha no registro', tone: 'warning' }
  if (!binding.accelerator) return { label: 'Desativado', tone: 'neutral' }
  if (binding.registered) return { label: 'Registrado', tone: 'success' }
  return { label: 'Inativo', tone: 'warning' }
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
  return createEl(doc, 'span', `kolnd-settings__badge kolnd-settings__badge--${tone}`, text)
}

const SVG_NS = 'http://www.w3.org/2000/svg'
// Ícones decorativos (traço) da identidade visual das Configurações. São
// criados via createElementNS (sem innerHTML) e sempre `aria-hidden`.
const SETTINGS_ICON_SHAPES = Object.freeze({
  general: [
    ['path', { d: 'M2.5 4.25h11M2.5 8h11M2.5 11.75h11' }],
    ['circle', { cx: '5.5', cy: '4.25', r: '1.5' }],
    ['circle', { cx: '10.5', cy: '8', r: '1.5' }],
    ['circle', { cx: '6.5', cy: '11.75', r: '1.5' }]
  ],
  shortcuts: [
    ['rect', { x: '1.5', y: '4', width: '13', height: '8', rx: '2' }],
    ['path', { d: 'M4.5 7h1M7.5 7h1M10.5 7h1M5.5 9.5h5' }]
  ],
  usage: [['path', { d: 'M2.5 13V7.5M6 13V3.5M9.5 13V6M13 13V4.5' }]],
  danger: [
    ['path', { d: 'M8 2.3 14.2 13H1.8L8 2.3Z' }],
    ['path', { d: 'M8 6.1v3.3M8 11.4v.2' }]
  ],
  appearance: [
    ['circle', { cx: '8', cy: '8', r: '5.5' }],
    ['path', { d: 'M8 2.5v11M2.5 8h11' }]
  ],
  startup: [
    ['path', { d: 'M8 2.2v4.4' }],
    ['path', { d: 'M5.1 4.4a4.8 4.8 0 1 0 5.8 0' }]
  ],
  filter: [['path', { d: 'M2.5 4h11l-4.2 4.8v4.4l-2.6-1.3V8.8L2.5 4Z' }]],
  events: [
    ['rect', { x: '2.5', y: '3', width: '11', height: '10.5', rx: '2' }],
    ['path', { d: 'M2.5 6.2h11M5.5 1.8v2.4M10.5 1.8v2.4' }]
  ],
  privacy: [
    ['path', { d: 'M8 2.2 13 4v4.1c0 3-2.1 4.9-5 5.7-2.9-.8-5-2.7-5-5.7V4l5-1.8Z' }],
    ['path', { d: 'M5.8 8.1 7.3 9.6l3-3.1' }]
  ],
  refresh: [
    ['path', { d: 'M13 8a5 5 0 1 1-1.5-3.6' }],
    ['path', { d: 'M13 2.8v2.8h-2.8' }]
  ]
})

function createSettingsIcon(doc, kind, className = 'kolnd-settings__icon') {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.5')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const shapes = SETTINGS_ICON_SHAPES[kind] ?? SETTINGS_ICON_SHAPES.general
  for (const [tag, attrs] of shapes) {
    const shape = doc.createElementNS(SVG_NS, tag)
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value)
    svg.append(shape)
  }
  return svg
}

function createSectionHead(doc, { icon, title, description, tone = 'accent', level = 'h2' }) {
  const head = createEl(doc, 'div', 'kolnd-settings__card-head')
  const iconTile = createEl(
    doc,
    'span',
    `kolnd-settings__card-icon kolnd-settings__card-icon--${tone}`
  )
  iconTile.append(createSettingsIcon(doc, icon))
  const text = createEl(doc, 'div', 'kolnd-settings__card-heading')
  text.append(createEl(doc, level, 'kolnd-settings__section-title', title))
  if (description) text.append(createEl(doc, 'p', 'kolnd-settings__note', description))
  head.append(iconTile, text)
  return head
}

function buttonLabelElement(group) {
  const button = group?.button
  if (!button || typeof button.querySelector !== 'function') return null
  return button.querySelector('.kolnd-btn-label')
}

function setButtonBusy(group, busy, busyLabel = 'Salvando…') {
  const button = group?.button
  if (!button) return
  button.disabled = Boolean(busy)
  button.setAttribute('aria-busy', busy ? 'true' : 'false')
  if (group.dataset) group.dataset.busy = busy ? 'true' : 'false'
  const labelEl = buttonLabelElement(group)
  if (labelEl) {
    if (busy) {
      if (!labelEl.dataset) labelEl.dataset = {}
      if (!labelEl.dataset.idleLabel) labelEl.dataset.idleLabel = labelEl.textContent
      labelEl.textContent = busyLabel
    } else if (labelEl.dataset?.idleLabel) {
      labelEl.textContent = labelEl.dataset.idleLabel
    }
  }
}

function createInfoCard(doc, label, value, detail) {
  const card = createEl(doc, 'div', 'kolnd-settings__stat surface-card')
  card.append(createEl(doc, 'span', 'kolnd-settings__stat-label', label))
  card.append(createEl(doc, 'strong', 'kolnd-settings__stat-value tnum', value))
  if (detail) card.append(createEl(doc, 'span', 'kolnd-settings__stat-detail', detail))
  return card
}

function createTextField(doc, { id, label, value = '', type = 'text', placeholder, maxLength }) {
  const wrap = createEl(doc, 'div', 'kolnd-settings__field')
  const labelEl = createEl(doc, 'label', 'kolnd-settings__label', label)
  labelEl.htmlFor = id
  const input = createEl(doc, 'input', 'kolnd-settings__input')
  input.id = id
  input.type = type
  input.value = value
  if (placeholder) input.placeholder = placeholder
  if (maxLength) input.maxLength = maxLength
  if (type === 'text') input.autocomplete = 'off'
  const error = createEl(doc, 'p', 'kolnd-settings__field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  if (id) {
    error.id = `${id}-error`
    input.setAttribute('aria-describedby', error.id)
  }
  wrap.append(labelEl, input, error)
  return { wrap, input, error }
}

function createSelectField(doc, { id, label, options, value }) {
  const wrap = createEl(doc, 'div', 'kolnd-settings__field')
  const labelEl = createEl(doc, 'label', 'kolnd-settings__label', label)
  labelEl.htmlFor = id
  const selectWrap = createEl(doc, 'div', 'kolnd-settings__select-wrap')
  const select = createEl(doc, 'select', 'kolnd-settings__select')
  select.id = id
  for (const option of options) {
    const optionEl = createEl(doc, 'option', null, option.label)
    optionEl.value = option.value
    if (String(option.value) === String(value)) optionEl.selected = true
    select.append(optionEl)
  }
  selectWrap.append(select)
  wrap.append(labelEl, selectWrap)
  return { wrap, select }
}

function createToggle(doc, { id, label, description, checked, disabled = false, onChange }) {
  const wrap = createEl(doc, 'div', 'kolnd-settings__toggle')
  const input = createEl(doc, 'input', 'kolnd-settings__checkbox')
  input.id = id
  input.type = 'checkbox'
  input.checked = Boolean(checked)
  input.disabled = Boolean(disabled)
  const textWrap = createEl(doc, 'div', 'kolnd-settings__toggle-text')
  const labelEl = createEl(doc, 'label', 'kolnd-settings__toggle-label', label)
  labelEl.htmlFor = id
  textWrap.append(labelEl)
  if (description) {
    const desc = createEl(doc, 'span', 'kolnd-settings__toggle-desc', description)
    desc.id = `${id}-desc`
    input.setAttribute('aria-describedby', desc.id)
    textWrap.append(desc)
  }
  if (typeof onChange === 'function') {
    input.addEventListener('change', () => onChange(input.checked))
  }
  // Ordem visual: texto à esquerda, switch (checkbox nativo estilizado) à direita.
  wrap.append(textWrap, input)
  return { wrap, input, setDisabled: (value) => (input.disabled = Boolean(value)) }
}

function setFieldError(field, message) {
  if (!field) return
  field.error.textContent = message ?? ''
  field.error.hidden = !message
  if (field.input) {
    if (message) field.input.setAttribute('aria-invalid', 'true')
    else field.input.removeAttribute('aria-invalid')
  }
}

function applyButtonDisabled(group, disabled) {
  if (group?.button) group.button.disabled = Boolean(disabled)
}

// ── Controlador da tela ───────────────────────────────────────────────────

/**
 * Cria a tela Configurações.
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
export function createSettingsScreen(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createSettingsScreen precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)

  const state = {
    activeTab: 'general',
    started: false,
    destroyed: false,
    locked: false,
    general: null,
    shortcuts: null,
    usagePrefs: null,
    usageSummary: null,
    usageEvents: [],
    usageFilters: { from: '', to: '', type: '', page: '' },
    hubStatus: null,
    hubStatusOk: false
  }

  const ownedModals = new Set()
  const destroyHandlers = []
  let activeErrorState = null
  let shortcutCaptureCleanup = null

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

  function showPanelLoading(panel, tabId) {
    clearNode(panel)
    setPanelBusy(panel, true)
    const tabLabel = TABS.find((tab) => tab.id === tabId)?.label ?? 'Configurações'
    const loading = createEl(doc, 'p', 'kolnd-settings__loading', `Carregando ${tabLabel}…`)
    loading.setAttribute('role', 'status')
    loading.setAttribute('aria-live', 'polite')
    panel.append(loading)
  }

  function showPanelError(panel, message, retry) {
    clearNode(panel)
    setPanelBusy(panel, false)
    const stateNode = createErrorState({
      doc,
      title: 'Não foi possível carregar Configurações',
      message,
      onRetry: retry,
      autoFocus: false
    })
    activeErrorState = stateNode
    panel.append(stateNode.getElement())
  }

  // Fluxo de desinstalação (Task 16): modais de confirmação digitada,
  // progresso/log, laudo e travamento via `config:flow`/`uninstall:state`.
  const uninstallFlow = createUninstallFlow({
    doc,
    win,
    call,
    openModal,
    showToast,
    listenEvent: (name, handler) => listenTauriEvent(win, name, handler),
    applyLocked,
    refreshLockStatus: (opts) => refreshLockStatus(opts),
    onDismiss: () => {
      if (state.destroyed) return
      if (state.activeTab === 'danger') loadTab('danger')
      else refreshLockStatus({ render: false })
    },
    isLocked: () => state.locked
  })

  // ── Estrutura base ─────────────────────────────────────────────────────

  const root = createEl(doc, 'section', SETTINGS_CLASS)
  root.setAttribute('aria-labelledby', 'kolnd-settings-title')

  const header = createEl(doc, 'header', 'kolnd-settings__header')
  const hero = createEl(doc, 'div', 'kolnd-settings__hero')
  const heroIcon = createEl(doc, 'span', 'kolnd-settings__hero-icon')
  heroIcon.setAttribute('aria-hidden', 'true')
  heroIcon.append(
    createSettingsIcon(doc, 'general', 'kolnd-settings__icon kolnd-settings__icon--lg')
  )
  const headingWrap = createEl(doc, 'div', 'kolnd-settings__heading')
  const eyebrow = createEl(doc, 'p', 'kolnd-settings__eyebrow', 'Kolnd Hub · Preferências')
  const titleEl = createEl(doc, 'h1', 'kolnd-settings__title', options.title ?? 'Configurações')
  titleEl.id = 'kolnd-settings-title'
  const subtitle = createEl(
    doc,
    'p',
    'kolnd-settings__subtitle',
    'Preferências do Hub, atalhos globais, registro de uso local e zona de perigo. Tudo fica na sua máquina.'
  )
  headingWrap.append(eyebrow, titleEl, subtitle)
  hero.append(heroIcon, headingWrap)
  const headerActions = createEl(doc, 'div', 'kolnd-settings__header-actions')
  const refreshGroup = createButton({
    doc,
    label: 'Atualizar',
    variant: 'secondary',
    helpId: 'screen.settings',
    helpTitle: 'Configurações',
    onClick: () => reloadActiveTab()
  })
  headerActions.append(refreshGroup)
  header.append(hero, headerActions)

  const lockBanner = createEl(
    doc,
    'div',
    'kolnd-settings__lock-banner',
    'Desinstalação em andamento. As configurações ficam travadas até o término do processo.'
  )
  lockBanner.setAttribute('role', 'status')
  lockBanner.hidden = true

  const tabList = createEl(doc, 'div', 'kolnd-settings__tabs')
  tabList.setAttribute('role', 'tablist')
  tabList.setAttribute('aria-label', 'Seções de Configurações')
  const tabButtons = new Map()
  for (const tab of TABS) {
    const dangerTab = tab.id === 'danger'
    const className = dangerTab
      ? 'kolnd-settings__tab kolnd-settings__tab--danger'
      : 'kolnd-settings__tab'
    const button = createEl(doc, 'button', className)
    button.type = 'button'
    button.id = `kolnd-settings-tab-${tab.id}`
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', `kolnd-settings-panel-${tab.id}`)
    button.setAttribute('aria-selected', 'false')
    button.tabIndex = -1
    button.append(
      createSettingsIcon(doc, tab.id),
      createEl(doc, 'span', 'kolnd-settings__tab-label', tab.label)
    )
    button.addEventListener('click', () => selectTab(tab.id))
    button.addEventListener('keydown', (event) => handleTabKeydown(event, tab.id))
    tabList.append(button)
    tabButtons.set(tab.id, button)
  }

  const panelHost = createEl(doc, 'div', 'kolnd-settings__panels')
  const panels = new Map()
  for (const tab of TABS) {
    const panel = createEl(doc, 'div', 'kolnd-settings__panel')
    panel.id = `kolnd-settings-panel-${tab.id}`
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', `kolnd-settings-tab-${tab.id}`)
    panel.hidden = true
    panelHost.append(panel)
    panels.set(tab.id, panel)
  }

  root.append(header, lockBanner, tabList, panelHost)

  // ── Navegação ──────────────────────────────────────────────────────────

  function panelOf(tabId) {
    return panels.get(tabId)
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
    const next = TABS[nextIndex]
    selectTab(next.id)
    tabButtons.get(next.id)?.focus()
  }

  function syncTabSelection(tabId) {
    for (const tab of TABS) {
      const button = tabButtons.get(tab.id)
      const panel = panels.get(tab.id)
      const active = tab.id === tabId
      button.setAttribute('aria-selected', active ? 'true' : 'false')
      button.tabIndex = active ? 0 : -1
      button.disabled = state.locked && !active
      panel.hidden = !active
      button.classList.toggle('kolnd-settings__tab--active', active)
    }
  }

  function selectTab(tabId, { force = false } = {}) {
    if (state.destroyed) return
    if (!TABS.some((tab) => tab.id === tabId)) return
    const previous = state.activeTab
    state.activeTab = tabId
    syncTabSelection(tabId)
    if (force || previous !== tabId) loadTab(tabId)
  }

  async function loadDangerStatuses() {
    const [hubResult] = await Promise.allSettled([call('uninstall_hub_status')])
    state.hubStatusOk = hubResult.status === 'fulfilled'
    state.hubStatus = state.hubStatusOk ? hubResult.value : null
  }

  async function loadTab(tabId) {
    const panel = panelOf(tabId)
    if (!panel || state.destroyed) return
    showPanelLoading(panel, tabId)
    try {
      if (tabId === 'general') {
        state.general = await call('config_general_get')
        if (state.general?.usageLog) state.usagePrefs = state.general.usageLog
        renderGeneral(panel)
      } else if (tabId === 'shortcuts') {
        state.shortcuts = await call('shortcuts_get')
        renderShortcuts(panel)
      } else if (tabId === 'usage') {
        const filters = buildUsageFilters(state.usageFilters)
        const payload = filters.ok ? filters.payload : {}
        const [prefs, summary, events] = await Promise.all([
          call('prefs_get_usage_log'),
          call('usage_summary', { payload }),
          call('usage_read', { payload: { ...payload, limit: 300 } })
        ])
        state.usagePrefs = prefs
        state.usageSummary = summary
        state.usageEvents = Array.isArray(events) ? events : []
        renderUsage(panel)
      } else if (tabId === 'danger') {
        await refreshLockStatus({ render: false })
        await loadDangerStatuses()
        renderDanger(panel)
      }
      setPanelBusy(panel, false)
    } catch (err) {
      showPanelError(panel, errorMessage(err), () => loadTab(tabId))
    }
  }

  function reloadActiveTab() {
    selectTab(state.activeTab, { force: true })
  }

  function renderActiveTab() {
    const active = state.activeTab
    const panel = panelOf(active)
    if (!panel) return
    setPanelBusy(panel, false)
    if (active === 'general' && state.general) renderGeneral(panel)
    else if (active === 'shortcuts' && state.shortcuts) renderShortcuts(panel)
    else if (active === 'usage' && state.usagePrefs) renderUsage(panel)
    else if (active === 'danger') renderDanger(panel)
  }

  // ── Bloqueio da UI durante fluxo destrutivo ────────────────────────────

  function applyLocked(locked) {
    const next = Boolean(locked)
    const changed = state.locked !== next
    state.locked = next
    root.dataset.locked = next ? 'true' : 'false'
    root.setAttribute('aria-busy', next ? 'true' : 'false')
    lockBanner.hidden = !next
    applyButtonDisabled(refreshGroup, next)
    for (const tab of TABS) {
      const button = tabButtons.get(tab.id)
      if (button) button.disabled = next && tab.id !== state.activeTab
    }
    if (changed) renderActiveTab()
  }

  async function refreshLockStatus({ render = true } = {}) {
    try {
      const status = await call('config_flow_status')
      applyLocked(Boolean(status?.locked))
    } catch {
      // status é defensivo: falha de leitura não derruba a tela
    }
    if (render && state.activeTab === 'danger') renderDanger(panelOf('danger'))
  }

  // ── Seção Geral ────────────────────────────────────────────────────────

  function renderGeneral(panel) {
    clearNode(panel)
    const settings = state.general || {}

    const appearanceCard = createEl(doc, 'div', 'kolnd-settings__card surface-card')
    appearanceCard.append(
      createSectionHead(doc, {
        icon: 'appearance',
        title: 'Aparência e idioma',
        description: 'O tema escuro com acento âmbar e o português do Brasil são o padrão do Hub.'
      })
    )
    const themeField = createSelectField(doc, {
      id: 'kolnd-settings-theme',
      label: 'Tema',
      value: settings.theme ?? 'dark',
      options: [{ value: 'dark', label: 'Escuro (padrão)' }]
    })
    const languageField = createSelectField(doc, {
      id: 'kolnd-settings-language',
      label: 'Idioma',
      value: settings.language ?? 'pt-BR',
      options: [{ value: 'pt-BR', label: 'Português do Brasil' }]
    })
    themeField.select.disabled = state.locked
    languageField.select.disabled = state.locked
    const appearanceGrid = createEl(doc, 'div', 'kolnd-settings__field-grid')
    appearanceGrid.append(themeField.wrap, languageField.wrap)
    appearanceCard.append(appearanceGrid)

    const startupCard = createEl(doc, 'div', 'kolnd-settings__card surface-card')
    startupCard.append(
      createSectionHead(doc, {
        icon: 'startup',
        title: 'Inicialização e avisos',
        description: 'Controle como o Hub se comporta ao entrar no Windows e ao encontrar um erro.'
      })
    )
    const notifyToggle = createToggle(doc, {
      id: 'kolnd-settings-notify-crash',
      label: 'Avisar quando o Hub travar',
      description:
        'Exibe um aviso local se o Hub encerrar por erro. Nada é enviado para fora da máquina.',
      checked: settings.notifyOnCrash !== false,
      disabled: state.locked
    })
    const autostartSupported = settings.autostartSupported !== false
    const autostartToggle = createToggle(doc, {
      id: 'kolnd-settings-autostart',
      label: 'Iniciar com o Windows',
      description: autostartSupported
        ? 'Inicia o Hub oculto na bandeja quando o usuário entrar no Windows.'
        : 'Disponível apenas no app instalado no Windows.',
      checked: settings.startWithWindows === true,
      disabled: state.locked || !autostartSupported
    })
    const toggleList = createEl(doc, 'div', 'kolnd-settings__toggle-list')
    toggleList.append(notifyToggle.wrap, autostartToggle.wrap)
    startupCard.append(toggleList)

    const saveGroup = createButton({
      doc,
      label: 'Salvar preferências',
      variant: 'primary',
      helpId: 'screen.settings',
      helpTitle: 'Salvar preferências',
      onClick: async () => {
        const validation = validateGeneralPreferences({
          theme: themeField.select.value,
          language: languageField.select.value,
          notifyOnCrash: notifyToggle.input.checked,
          startWithWindows: autostartToggle.input.checked
        })
        if (!validation.ok) {
          showToast('error', 'Revise as preferências destacadas.')
          return
        }
        setButtonBusy(saveGroup, true)
        try {
          state.general = await call('config_general_set', { patch: validation.values })
          if (state.general?.usageLog) state.usagePrefs = state.general.usageLog
          showToast('success', 'Preferências salvas.')
          renderGeneral(panel)
        } catch (err) {
          showToast('error', errorMessage(err))
        } finally {
          setButtonBusy(saveGroup, false)
          applyButtonDisabled(saveGroup, state.locked)
        }
      }
    })
    applyButtonDisabled(saveGroup, state.locked)
    const actionsCard = createEl(
      doc,
      'div',
      'kolnd-settings__card kolnd-settings__card--actions surface-card'
    )
    const actionsRow = createEl(doc, 'div', 'kolnd-settings__actions-row')
    actionsRow.append(
      createEl(
        doc,
        'p',
        'kolnd-settings__meta',
        'As preferências valem só para este usuário e ficam salvas no disco local.'
      )
    )
    const actions = createEl(doc, 'div', 'kolnd-settings__toolbar')
    actions.append(saveGroup)
    actionsRow.append(actions)
    actionsCard.append(actionsRow)

    panel.append(appearanceCard, startupCard, actionsCard)
  }

  // ── Seção Atalhos ──────────────────────────────────────────────────────

  function stopShortcutCapture() {
    if (shortcutCaptureCleanup) {
      shortcutCaptureCleanup()
      shortcutCaptureCleanup = null
    }
  }

  function startShortcutCapture(field, actionLabel) {
    stopShortcutCapture()
    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        stopShortcutCapture()
        return
      }
      const accelerator = acceleratorFromKeyEvent(event)
      if (!accelerator) return
      event.preventDefault()
      event.stopPropagation()
      field.input.value = accelerator
      setFieldError(field, '')
      stopShortcutCapture()
    }
    const cleanup = () => {
      doc.removeEventListener('keydown', onKeydown, true)
      shortcutCaptureCleanup = null
    }
    doc.addEventListener('keydown', onKeydown, true)
    shortcutCaptureCleanup = cleanup
    showToast('info', `Pressione a combinação para ${actionLabel}. Esc cancela.`)
  }

  async function saveShortcut(action, acceleratorValue, field, panel) {
    if (state.locked) return
    try {
      const result = await call('shortcuts_set', { action, accelerator: acceleratorValue })
      if (result?.status) state.shortcuts = result.status
      if (result?.success) {
        setFieldError(field, '')
        showToast('success', 'Atalho atualizado.')
      } else {
        const message = result?.error || 'Não foi possível salvar o atalho.'
        setFieldError(field, message)
        showToast('error', message)
      }
      renderShortcuts(panel)
    } catch (err) {
      const message = errorMessage(err)
      setFieldError(field, message)
      showToast('error', message)
    }
  }

  function renderShortcuts(panel) {
    clearNode(panel)
    const intro = createEl(doc, 'p', 'kolnd-settings__intro', '')
    intro.append(
      createEl(
        doc,
        'span',
        'kolnd-settings__intro-text',
        'Atalhos globais funcionam com o Hub em segundo plano. Deixe em branco ou use "Desativar" para desligar um atalho; combinações inválidas ou já usadas por outro programa são recusadas sem alterar o atalho atual.'
      )
    )
    panel.append(intro)
    const status = state.shortcuts || {}
    for (const action of SHORTCUT_ACTIONS) {
      const binding = status[action.id] ?? { accelerator: null, registered: false }
      const card = createEl(doc, 'div', 'kolnd-settings__card surface-card')
      const head = createEl(doc, 'div', 'kolnd-settings__item-head')
      const titleWrap = createEl(doc, 'div', 'kolnd-settings__item-title-wrap')
      const titleRow = createEl(doc, 'div', 'kolnd-settings__item-title-row')
      const iconTile = createEl(
        doc,
        'span',
        'kolnd-settings__card-icon kolnd-settings__card-icon--accent'
      )
      iconTile.setAttribute('aria-hidden', 'true')
      iconTile.append(createSettingsIcon(doc, action.id === 'hud' ? 'usage' : 'shortcuts'))
      titleRow.append(iconTile, createEl(doc, 'h2', 'kolnd-settings__section-title', action.label))
      titleWrap.append(titleRow)
      titleWrap.append(createEl(doc, 'p', 'kolnd-settings__note', action.description))
      head.append(titleWrap)
      const badgeInfo = shortcutStatusBadge(binding)
      head.append(createBadge(doc, badgeInfo.label, badgeInfo.tone))
      card.append(head)

      const currentText = binding.accelerator
        ? `Atalho atual: ${formatAcceleratorLabel(binding.accelerator)}`
        : 'Atalho atual: desativado'
      const currentBox = createEl(doc, 'div', 'kolnd-settings__shortcut-current')
      currentBox.append(createEl(doc, 'span', 'kolnd-settings__shortcut-value', currentText))
      if (binding.accelerator) {
        currentBox.append(
          createEl(
            doc,
            'span',
            'kolnd-settings__meta',
            binding.registered ? 'Ativo neste Windows' : 'Não registrado no Windows'
          )
        )
      }
      card.append(currentBox)
      if (binding.error) {
        card.append(createEl(doc, 'p', 'kolnd-settings__warning', binding.error))
      }

      const field = createTextField(doc, {
        id: `kolnd-shortcut-${action.id}`,
        label: `Atalho de ${action.label} (ex.: Ctrl+Alt+K)`,
        value: binding.accelerator ?? '',
        placeholder: 'Ctrl+Alt+K',
        maxLength: 64
      })
      field.input.disabled = state.locked
      const captureGroup = createButton({
        doc,
        label: 'Capturar',
        variant: 'secondary',
        size: 'sm',
        onClick: () => startShortcutCapture(field, action.label)
      })
      const recordGroup = createButton({
        doc,
        label: 'Gravar atalho',
        variant: 'primary',
        size: 'sm',
        helpId: action.helpId,
        helpTitle: `Atalho de ${action.label}`,
        onClick: () => {
          const parsed = parseShortcutInput(field.input.value)
          if (!parsed.ok) {
            setFieldError(field, parsed.error)
            return
          }
          if (parsed.value) {
            const conflict = findShortcutConflict(parsed.value, state.shortcuts, action.id)
            if (conflict) {
              setFieldError(field, conflictMessage(conflict))
              return
            }
          }
          saveShortcut(action.id, parsed.value, field, panel)
        }
      })
      const disableGroup = createButton({
        doc,
        label: 'Desativar',
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          field.input.value = ''
          setFieldError(field, '')
          saveShortcut(action.id, null, field, panel)
        }
      })
      applyButtonDisabled(captureGroup, state.locked)
      applyButtonDisabled(recordGroup, state.locked)
      applyButtonDisabled(disableGroup, state.locked)
      const toolbar = createEl(
        doc,
        'div',
        'kolnd-settings__toolbar kolnd-settings__toolbar--shortcut'
      )
      toolbar.append(field.wrap, captureGroup, recordGroup, disableGroup)
      card.append(toolbar)
      panel.append(card)
    }
  }

  // ── Seção Registro de uso ──────────────────────────────────────────────

  async function saveUsagePrefs(prefs, panel, saveGroup = null) {
    if (state.locked) return
    const validation = validateUsageLogForm(prefs)
    if (!validation.ok) {
      showToast(
        'error',
        validation.errors.retentionDays || validation.errors.enabled || 'Revise as preferências.'
      )
      return
    }
    if (saveGroup) setButtonBusy(saveGroup, true)
    try {
      state.usagePrefs = await call('prefs_set_usage_log', { value: validation.values })
      showToast('success', 'Preferências do registro de uso salvas.')
      renderUsage(panel)
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      if (saveGroup) {
        setButtonBusy(saveGroup, false)
        applyButtonDisabled(saveGroup, state.locked)
      }
    }
  }

  async function exportUsage(format) {
    if (state.locked) return
    try {
      const result = await call('usage_export', { payload: { format } })
      if (result?.canceled) {
        showToast('info', 'Exportação cancelada.')
      } else if (result?.success) {
        showToast('success', `Registro exportado para ${result.path ?? 'o arquivo escolhido'}.`)
      } else {
        showToast('error', result?.error || 'Não foi possível exportar o registro de uso.')
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    }
  }

  function confirmClearUsage() {
    if (state.locked) return
    openModal({
      title: 'Limpar registro de uso?',
      description:
        'Apaga todos os arquivos usage-AAAA-MM-DD.jsonl do registro de uso local. O log do Hub (kolnd-hub.log) não é tocado.',
      destructive: true,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'clear',
          label: 'Limpar registro',
          variant: 'danger',
          primary: true,
          closeOnClick: true,
          onClick: async () => {
            try {
              const result = await call('usage_clear')
              if (result?.success) {
                showToast(
                  'success',
                  result.removed === 1
                    ? '1 arquivo do registro de uso apagado.'
                    : `${Number(result.removed) || 0} arquivos do registro de uso apagados.`
                )
                await loadTab('usage')
              } else {
                showToast('error', result?.error || 'Não foi possível limpar o registro de uso.')
              }
            } catch (err) {
              showToast('error', errorMessage(err))
            }
            return true
          }
        }
      ]
    })
  }

  function renderUsage(panel) {
    clearNode(panel)
    const prefs = state.usagePrefs || {
      enabled: true,
      retentionDays: USAGE_RETENTION_DEFAULT
    }
    const summary = state.usageSummary || null
    const events = Array.isArray(state.usageEvents) ? state.usageEvents : []

    // Preferências do registro
    const prefsCard = createEl(doc, 'div', 'kolnd-settings__card surface-card')
    prefsCard.append(
      createSectionHead(doc, {
        icon: 'privacy',
        title: 'Preferências do registro',
        description:
          'Registro local e opcional: só ids, nomes exibidos, página e duração ficam em %APPDATA%\\kolnd-hub\\logs. Nada sai da máquina.'
      })
    )
    const enabledToggle = createToggle(doc, {
      id: 'kolnd-settings-usage-enabled',
      label: 'Registrar uso local',
      description: 'Liga/desliga a gravação dos eventos de uso.',
      checked: prefs.enabled !== false,
      disabled: state.locked
    })
    const retentionField = createSelectField(doc, {
      id: 'kolnd-settings-usage-retention',
      label: 'Retenção',
      value: String(prefs.retentionDays ?? USAGE_RETENTION_DEFAULT),
      options: USAGE_RETENTION_OPTIONS.map((days) => ({
        value: String(days),
        label: `${days} dias`
      }))
    })
    retentionField.select.disabled = state.locked
    const savePrefsGroup = createButton({
      doc,
      label: 'Salvar preferências do registro',
      variant: 'primary',
      size: 'sm',
      helpId: 'general.usage-log',
      helpTitle: 'Registro de uso local',
      onClick: () =>
        saveUsagePrefs(
          {
            enabled: enabledToggle.input.checked,
            retentionDays: Number(retentionField.select.value)
          },
          panel,
          savePrefsGroup
        )
    })
    applyButtonDisabled(savePrefsGroup, state.locked)
    const prefsToolbar = createEl(
      doc,
      'div',
      'kolnd-settings__toolbar kolnd-settings__toolbar--prefs'
    )
    prefsToolbar.append(enabledToggle.wrap, retentionField.wrap, savePrefsGroup)
    prefsCard.append(prefsToolbar)
    panel.append(prefsCard)

    // Resumo
    const summarySection = createEl(doc, 'div', 'kolnd-settings__section')
    const summaryHead = createEl(doc, 'div', 'kolnd-settings__section-head')
    summaryHead.append(
      createEl(doc, 'h2', 'kolnd-settings__section-title', 'Resumo'),
      createEl(
        doc,
        'p',
        'kolnd-settings__note',
        'Visão geral do período selecionado nos filtros abaixo.'
      )
    )
    summarySection.append(summaryHead)
    if (!summary) {
      summarySection.append(createEl(doc, 'p', 'kolnd-settings__empty', 'Sem resumo disponível.'))
    } else {
      const stats = createEl(doc, 'div', 'kolnd-settings__stats')
      stats.append(
        createInfoCard(doc, 'Sessões', String(Number(summary.totalSessions) || 0)),
        createInfoCard(
          doc,
          'Tempo total',
          formatUsageDuration(summary.totalSeconds),
          'Soma dos encerramentos de sessão'
        ),
        createInfoCard(doc, 'Eventos no período', String(events.length))
      )
      summarySection.append(stats)

      const topApps = Array.isArray(summary.topApps) ? summary.topApps : []
      const topGames = Array.isArray(summary.topGames) ? summary.topGames : []
      if (topApps.length > 0 || topGames.length > 0) {
        const lists = createEl(doc, 'div', 'kolnd-settings__two-col')
        if (topApps.length > 0) {
          const appsBox = createEl(doc, 'div', 'kolnd-settings__subcard surface-card')
          appsBox.append(createEl(doc, 'h3', 'kolnd-settings__subtitle', 'Apps mais abertos'))
          const list = createEl(doc, 'ul', 'kolnd-settings__list')
          for (const item of topApps.slice(0, 10)) {
            const li = createEl(doc, 'li', 'kolnd-settings__list-row')
            li.append(
              createEl(doc, 'span', 'kolnd-settings__list-main', item.name || item.id),
              createEl(doc, 'span', 'kolnd-settings__list-meta tnum', `${item.launches}x`)
            )
            list.append(li)
          }
          appsBox.append(list)
          lists.append(appsBox)
        }
        if (topGames.length > 0) {
          const gamesBox = createEl(doc, 'div', 'kolnd-settings__subcard surface-card')
          gamesBox.append(createEl(doc, 'h3', 'kolnd-settings__subtitle', 'Jogos mais iniciados'))
          const list = createEl(doc, 'ul', 'kolnd-settings__list')
          for (const item of topGames.slice(0, 10)) {
            const li = createEl(doc, 'li', 'kolnd-settings__list-row')
            li.append(
              createEl(doc, 'span', 'kolnd-settings__list-main', item.name || item.id),
              createEl(doc, 'span', 'kolnd-settings__list-meta tnum', `${item.launches}x`)
            )
            list.append(li)
          }
          gamesBox.append(list)
          lists.append(gamesBox)
        }
        summarySection.append(lists)
      }

      const pageViews = summary.pageViews || {}
      const pagesList = createEl(doc, 'ul', 'kolnd-settings__list kolnd-settings__list--compact')
      for (const page of USAGE_PAGES) {
        const li = createEl(doc, 'li', 'kolnd-settings__list-row')
        li.append(
          createEl(doc, 'span', 'kolnd-settings__list-main', USAGE_PAGE_LABELS[page] ?? page),
          createEl(
            doc,
            'span',
            'kolnd-settings__list-meta tnum',
            String(Number(pageViews[page]) || 0)
          )
        )
        pagesList.append(li)
      }
      summarySection.append(
        createEl(doc, 'h3', 'kolnd-settings__subtitle', 'Visualizações por página'),
        pagesList
      )

      const byDay = Array.isArray(summary.byDay) ? summary.byDay : []
      if (byDay.length > 0) {
        const daysList = createEl(doc, 'ul', 'kolnd-settings__list kolnd-settings__list--compact')
        for (const day of byDay.slice(0, 10)) {
          const li = createEl(doc, 'li', 'kolnd-settings__list-row')
          li.append(
            createEl(doc, 'span', 'kolnd-settings__list-main tnum', day.date),
            createEl(
              doc,
              'span',
              'kolnd-settings__list-meta tnum',
              `${day.events} eventos • ${formatUsageDuration(day.seconds)}`
            )
          )
          daysList.append(li)
        }
        summarySection.append(
          createEl(doc, 'h3', 'kolnd-settings__subtitle', 'Últimos dias'),
          daysList
        )
      }
    }
    panel.append(summarySection)

    // Filtros e ações
    const filtersCard = createEl(doc, 'div', 'kolnd-settings__card surface-card')
    filtersCard.append(
      createSectionHead(doc, {
        icon: 'filter',
        title: 'Filtrar e exportar',
        description:
          'Refine por período, tipo de evento ou página e exporte o recorte em JSON ou CSV.'
      })
    )
    const fromField = createTextField(doc, {
      id: 'kolnd-settings-usage-from',
      label: 'De (AAAA-MM-DD)',
      value: state.usageFilters.from,
      placeholder: '2026-01-01',
      maxLength: 10
    })
    const toField = createTextField(doc, {
      id: 'kolnd-settings-usage-to',
      label: 'Até (AAAA-MM-DD)',
      value: state.usageFilters.to,
      placeholder: '2026-12-31',
      maxLength: 10
    })
    const typeField = createSelectField(doc, {
      id: 'kolnd-settings-usage-type',
      label: 'Tipo de evento',
      value: state.usageFilters.type,
      options: [
        { value: '', label: 'Todos' },
        ...USAGE_EVENT_TYPES.map((type) => ({
          value: type,
          label: USAGE_EVENT_TYPE_LABELS[type] ?? type
        }))
      ]
    })
    const pageField = createSelectField(doc, {
      id: 'kolnd-settings-usage-page',
      label: 'Página',
      value: state.usageFilters.page,
      options: [
        { value: '', label: 'Todas' },
        ...USAGE_PAGES.map((page) => ({
          value: page,
          label: USAGE_PAGE_LABELS[page] ?? page
        }))
      ]
    })
    for (const control of [fromField.input, toField.input, typeField.select, pageField.select]) {
      control.disabled = state.locked
    }
    const applyFilters = createButton({
      doc,
      label: 'Aplicar filtros',
      variant: 'primary',
      size: 'sm',
      onClick: () => {
        const candidate = {
          from: fromField.input.value,
          to: toField.input.value,
          type: typeField.select.value,
          page: pageField.select.value
        }
        const validation = buildUsageFilters(candidate)
        setFieldError(fromField, validation.errors.from)
        setFieldError(toField, validation.errors.to)
        if (!validation.ok) {
          showToast('error', 'Revise os filtros do registro.')
          return
        }
        state.usageFilters = candidate
        loadTab('usage')
      }
    })
    const clearFilters = createButton({
      doc,
      label: 'Limpar filtros',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        state.usageFilters = { from: '', to: '', type: '', page: '' }
        loadTab('usage')
      }
    })
    const fieldGrid = createEl(
      doc,
      'div',
      'kolnd-settings__field-grid kolnd-settings__field-grid--filters'
    )
    fieldGrid.append(fromField.wrap, toField.wrap, typeField.wrap, pageField.wrap)
    const filterToolbar = createEl(doc, 'div', 'kolnd-settings__toolbar')
    filterToolbar.append(applyFilters, clearFilters)
    filtersCard.append(fieldGrid, filterToolbar)

    const exportJson = createButton({
      doc,
      label: 'Exportar JSON',
      variant: 'secondary',
      size: 'sm',
      helpId: 'settings.usage.export',
      helpTitle: 'Exportar registro de uso',
      onClick: () => exportUsage('json')
    })
    const exportCsv = createButton({
      doc,
      label: 'Exportar CSV',
      variant: 'secondary',
      size: 'sm',
      onClick: () => exportUsage('csv')
    })
    const clearGroup = createButton({
      doc,
      label: 'Limpar histórico',
      variant: 'danger',
      size: 'sm',
      helpId: 'settings.usage.clear',
      helpTitle: 'Limpar registro de uso',
      onClick: () => confirmClearUsage()
    })
    applyButtonDisabled(applyFilters, state.locked)
    applyButtonDisabled(clearFilters, state.locked)
    applyButtonDisabled(exportJson, state.locked)
    applyButtonDisabled(exportCsv, state.locked)
    applyButtonDisabled(clearGroup, state.locked)
    const actionsToolbar = createEl(doc, 'div', 'kolnd-settings__toolbar')
    actionsToolbar.append(exportJson, exportCsv, clearGroup)
    filtersCard.append(actionsToolbar)
    panel.append(filtersCard)

    // Lista de eventos
    const eventsCard = createEl(doc, 'div', 'kolnd-settings__card surface-card')
    eventsCard.append(
      createSectionHead(doc, {
        icon: 'events',
        title: `Eventos (${events.length}${events.length === 300 ? '+' : ''})`,
        description: 'Eventos mais recentes do registro local, com data/hora e descrição.'
      })
    )
    if (events.length === 0) {
      eventsCard.append(
        createEl(doc, 'p', 'kolnd-settings__empty', 'Nenhum evento registrado para o período.')
      )
    } else {
      const list = createEl(doc, 'ul', 'kolnd-settings__list')
      for (const event of events) {
        const li = createEl(doc, 'li', 'kolnd-settings__event-row')
        li.append(
          createEl(doc, 'span', 'kolnd-settings__list-meta tnum', formatUsageTimestamp(event.ts)),
          createEl(doc, 'span', 'kolnd-settings__list-main', describeUsageEvent(event))
        )
        list.append(li)
      }
      eventsCard.append(list)
      if (events.length >= 300) {
        eventsCard.append(
          createEl(doc, 'p', 'kolnd-settings__meta', 'Mostrando os 300 eventos mais recentes.')
        )
      }
    }
    panel.append(eventsCard)
  }

  // ── Seção Zona de perigo ───────────────────────────────────────────────

  async function reloadDangerStatuses() {
    if (state.locked) return
    await loadDangerStatuses()
    if (state.activeTab === 'danger') renderDanger(panelOf('danger'))
  }

  function renderDanger(panel) {
    clearNode(panel)
    const card = createEl(
      doc,
      'div',
      'kolnd-settings__card kolnd-settings__danger-card surface-card'
    )
    const dangerHead = createEl(doc, 'div', 'kolnd-settings__card-head')
    const dangerIcon = createEl(
      doc,
      'span',
      'kolnd-settings__card-icon kolnd-settings__card-icon--danger'
    )
    dangerIcon.setAttribute('aria-hidden', 'true')
    dangerIcon.append(createSettingsIcon(doc, 'danger'))
    const dangerHeading = createEl(doc, 'div', 'kolnd-settings__card-heading')
    dangerHeading.append(
      createEl(doc, 'h2', 'kolnd-settings__section-title', 'Zona de perigo'),
      createEl(
        doc,
        'p',
        'kolnd-settings__note',
        'Ações irreversíveis de manutenção do aplicativo. Leia com atenção antes de continuar.'
      )
    )
    dangerHead.append(dangerIcon, dangerHeading)
    card.append(dangerHead)
    card.append(
      createEl(
        doc,
        'p',
        'kolnd-settings__warning',
        'As ações desta seção são destrutivas. Elas exigem confirmação digitada (Kolnd Hub) e travam a interface durante o fluxo.'
      )
    )
    const refreshGroup = createButton({
      doc,
      label: 'Atualizar status',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        void reloadDangerStatuses()
      }
    })
    applyButtonDisabled(refreshGroup, state.locked)
    const refreshBar = createEl(doc, 'div', 'kolnd-settings__toolbar')
    refreshBar.append(refreshGroup)
    card.append(refreshBar)

    // ── Kolnd Hub ────────────────────────────────────────────────────
    const hubCard = createEl(
      doc,
      'div',
      'kolnd-settings__subcard surface-card kolnd-settings__danger-card kolnd-settings__danger-item'
    )
    const hubHead = createEl(doc, 'div', 'kolnd-settings__item-head')
    const hubTitleWrap = createEl(doc, 'div', 'kolnd-settings__item-title-wrap')
    hubTitleWrap.append(
      createEl(doc, 'h3', 'kolnd-settings__subtitle', 'Desinstalar Kolnd Hub'),
      createEl(
        doc,
        'p',
        'kolnd-settings__note',
        'Remove o Kolnd Hub do PC; as configurações do Absolem e seus dados seguem a sua escolha de dados.'
      )
    )
    const hubStatusText = !state.hubStatusOk
      ? 'Status indisponível.'
      : !state.hubStatus?.isPackaged
        ? 'Disponível apenas no app instalado'
        : state.hubStatus?.available
          ? 'Disponível no app instalado'
          : 'Desinstalador não encontrado'
    const hubAvailable = state.hubStatusOk && canUninstallHub(state.hubStatus)
    const hubBadge = createBadge(
      doc,
      hubAvailable ? 'Disponível' : 'Indisponível',
      hubAvailable ? 'danger' : 'neutral'
    )
    hubHead.append(hubTitleWrap, hubBadge)
    hubCard.append(hubHead)
    hubCard.append(createEl(doc, 'p', 'kolnd-settings__meta', hubStatusText))
    if (state.hubStatusOk && !canUninstallHub(state.hubStatus)) {
      hubCard.append(
        createEl(doc, 'p', 'kolnd-settings__warning', `⚠ ${getHubGateMessage(state.hubStatus)}`)
      )
    }
    const hubEnabled = !state.locked && hubAvailable
    const hubGroup = createButton({
      doc,
      label: 'Desinstalar Kolnd Hub',
      variant: 'danger',
      helpId: 'uninstall.hub',
      helpTitle: 'Desinstalar Kolnd Hub',
      onClick: () => {
        if (hubEnabled) uninstallFlow.openHub(state.hubStatus)
      }
    })
    applyButtonDisabled(hubGroup, !hubEnabled)
    const hubToolbar = createEl(doc, 'div', 'kolnd-settings__toolbar')
    hubToolbar.append(hubGroup)
    hubCard.append(hubToolbar)

    const status = createEl(
      doc,
      'p',
      'kolnd-settings__meta kolnd-settings__danger-status',
      state.locked
        ? 'Interface travada: desinstalação em andamento.'
        : 'Interface liberada: nenhum fluxo destrutivo em andamento.'
    )
    card.append(hubCard, status)
    panel.append(card)
  }

  // ── Eventos IPC ────────────────────────────────────────────────────────

  const shortcutsListener = listenTauriEvent(win, 'shortcuts:changed', (event) => {
    const payload = event?.payload
    if (!payload || typeof payload !== 'object') return
    state.shortcuts = payload
    if (state.activeTab === 'shortcuts') renderShortcuts(panelOf('shortcuts'))
  })
  if (typeof shortcutsListener === 'function') destroyHandlers.push(shortcutsListener)

  const flowListener = listenTauriEvent(win, 'config:flow', (event) => {
    const payload = event?.payload
    if (payload && typeof payload === 'object' && typeof payload.locked === 'boolean') {
      applyLocked(payload.locked)
    } else {
      refreshLockStatus({ render: false })
    }
  })
  if (typeof flowListener === 'function') destroyHandlers.push(flowListener)

  const uninstallListener = listenTauriEvent(win, 'uninstall:state', () => {
    refreshLockStatus({ render: false })
  })
  if (typeof uninstallListener === 'function') destroyHandlers.push(uninstallListener)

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
    // Mostra a aba ativa com um placeholder acessível imediatamente; antes o
    // `await refreshLockStatus` deixava o painel vazio enquanto o IPC não
    // respondia. O carregamento de dados continua depois do status do fluxo.
    syncTabSelection(state.activeTab)
    showPanelLoading(panelOf(state.activeTab), state.activeTab)
    await refreshLockStatus({ render: false })
    if (state.destroyed) return
    selectTab(state.activeTab, { force: true })
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    stopShortcutCapture()
    uninstallFlow.destroy()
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
    for (const cleanup of destroyHandlers) {
      try {
        cleanup()
      } catch {
        // best-effort
      }
    }
    destroyHandlers.length = 0
  }

  mount()

  return {
    getElement: () => root,
    mount,
    start,
    selectTab,
    loadTab,
    reloadActiveTab,
    getActiveTab: () => state.activeTab,
    getState: () => state,
    applyLocked,
    setLocked: applyLocked,
    refreshLockStatus,
    isLocked: () => state.locked,
    destroy
  }
}
