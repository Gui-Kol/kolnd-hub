// Tela Dashboard / Biblioteca de jogos do Kolnd Hub (Task 12).
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–11), consumindo os
// componentes base (Button, Modal, Toast, ErrorState, SearchInput) e os tokens
// do tema. O backend é acessado por `invoke` injetável (Tauri em produção ou
// mock no preview/testes): todo comando devolve `{ success, data?, error? }` e
// o renderer nunca confia no formato sem validar.
//
// Recursos: lista com busca/filtros, favoritos, coleções, ícones/capas em
// data URL (servidos pelo backend só de dentro de `game-icons`), importação
// Steam/Epic/Minecraft, cadastro/edição manual, iniciar/encerrar jogo, tempo de
// jogo e "I CAN RUN?" local. Sem telemetria e sem requisições externas.

import { createButton, setButtonDisabled } from '../../components/button.mjs'
import { createModal } from '../../components/modal.mjs'
import { createSearchInput } from '../../components/searchInput.mjs'
import { createToast, createToastRegion } from '../../components/toast.mjs'
import { createErrorState } from '../../components/errorState.mjs'

export const LIBRARY_CLASS = 'kolnd-library'
export const MAX_GAME_NAME_LENGTH = 120
export const MAX_EXE_PATH_LENGTH = 1024
export const MAX_COLLECTION_NAME_LENGTH = 24
export const MAX_GAME_COLLECTIONS = 8
export const ICON_MAX_BYTES = 4 * 1024 * 1024
export const COVER_MAX_BYTES = 8 * 1024 * 1024

export const GAME_ORIGINS = Object.freeze(['steam', 'epic', 'minecraft', 'custom'])

export const ORIGIN_LABELS = Object.freeze({
  steam: 'Steam',
  epic: 'Epic Games',
  minecraft: 'Minecraft',
  custom: 'Personalizado'
})

export const VERDICT_INFO = Object.freeze({
  recommended: Object.freeze({
    label: 'Roda nos requisitos recomendados',
    tone: 'success'
  }),
  minimum: Object.freeze({
    label: 'Roda nos requisitos mínimos',
    tone: 'warning'
  }),
  unsupported: Object.freeze({
    label: 'Não atende aos requisitos mínimos',
    tone: 'danger'
  }),
  unknown: Object.freeze({
    label: 'Dados insuficientes para avaliar',
    tone: 'neutral'
  })
})

/** Aviso exibido no modal de "I CAN RUN?" (mesmo texto do Electron). */
export const AVISO_REQUISITOS =
  'Dados indicativos e aproximados, mantidos localmente pelo Kolnd Hub. Não substituem os requisitos oficiais do jogo — confira a loja ou o fabricante antes de comprar.'

/** Nível de compatibilidade por tiers (mesmo vocabulário do Electron). */
export const COMPAT_LEVEL_INFO = Object.freeze({
  'nao-roda': Object.freeze({
    label: 'Não roda',
    tone: 'danger',
    description: 'O PC fica abaixo dos requisitos mínimos informados para este jogo.'
  }),
  minimo: Object.freeze({
    label: 'Mínimo',
    tone: 'warning',
    description: 'O PC atende o mínimo, mas não chega ao preset recomendado.'
  }),
  recomendado: Object.freeze({
    label: 'Recomendado',
    tone: 'success',
    description: 'O PC atende os requisitos recomendados para este jogo.'
  }),
  ultra: Object.freeze({
    label: 'Ultra',
    tone: 'accent',
    description: 'Há folga de CPU/GPU para jogar acima do preset recomendado.'
  })
})

export const COMPAT_CONFIDENCE_INFO = Object.freeze({
  alta: Object.freeze({ label: 'Confiança alta', tone: 'success' }),
  media: Object.freeze({ label: 'Confiança média', tone: 'neutral' }),
  baixa: Object.freeze({ label: 'Confiança baixa', tone: 'warning' })
})

export const COMPAT_BOTTLENECK_LABELS = Object.freeze({
  cpu: 'CPU',
  gpu: 'GPU',
  vram: 'VRAM',
  ram: 'RAM',
  storage: 'Armazenamento'
})

export const CAN_RUN_SOURCE_LABELS = Object.freeze({
  custom: 'Requisitos informados manualmente.',
  catalog: 'Requisitos do catálogo local do Hub.',
  generic: 'Estimativa genérica (jogo fora do catálogo local).',
  none: 'Jogo não encontrado na base local do Hub.'
})

// ── Lógica pura (testada em `libraryScreen.test.mjs`) ─────────────────────

/** Normaliza texto para busca: minúsculas, sem acentos e sem espaços nas pontas. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** Tamanho em bytes UTF-8 (mesma conta do limite do backend). */
export function utf8ByteLength(value) {
  return new TextEncoder().encode(String(value ?? '')).length
}

/** Quantidade de pontos de código (mesma conta de chars do backend). */
export function charLength(value) {
  return Array.from(String(value ?? '')).length
}

/** Tempo de jogo legível em pt-BR. */
export function formatPlaytime(seconds) {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return 'Sem tempo registrado'
  const whole = Math.floor(total)
  if (whole < 60) return 'Menos de 1 min'
  const minutes = Math.floor(whole / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`
}

function localDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function startOfLocalWeek(now) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const daysSinceMonday = (start.getDay() + 6) % 7
  start.setDate(start.getDate() - daysSinceMonday)
  return start
}

function plural(value, singular, pluralForm) {
  return `${value} ${value === 1 ? singular : pluralForm}`
}

/** Total da semana corrente (segunda 00:00 local até hoje), em segundos. */
export function weekPlaytimeSeconds(days, now = new Date()) {
  if (!days || typeof days !== 'object') return 0
  const startKey = localDateKey(startOfLocalWeek(now))
  const todayKey = localDateKey(now)
  let total = 0
  for (const [key, seconds] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
    if (key < startKey || key > todayKey) continue
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) continue
    total += seconds
  }
  return total
}

/** "Última vez" em tempo relativo ("agora", "há 2 h", "há 3 dias", ...). */
export function formatLastPlayed(iso, now = new Date()) {
  if (typeof iso !== 'string' || !iso.trim()) return ''
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ''
  const diffSeconds = Math.max(0, Math.floor((now.getTime() - at) / 1000))
  if (diffSeconds < 60) return 'agora'
  const minutes = Math.floor(diffSeconds / 60)
  if (minutes < 60) return `há ${plural(minutes, 'min', 'min')}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `há ${plural(hours, 'h', 'h')}`
  const days = Math.floor(hours / 24)
  if (days < 7) return `há ${plural(days, 'dia', 'dias')}`
  if (days < 30) return `há ${plural(Math.floor(days / 7), 'semana', 'semanas')}`
  if (days < 365) return `há ${plural(Math.floor(days / 30), 'mês', 'meses')}`
  return `há ${plural(Math.floor(days / 365), 'ano', 'anos')}`
}

/** Estatísticas exibidas no card (total · semana · última vez), como no Electron. */
export function gameStatsLines(game, now = new Date()) {
  const total = Number(game?.playtimeSeconds) || 0
  const week = weekPlaytimeSeconds(game?.playtimeDays, now)
  const last = formatLastPlayed(game?.lastPlayedAt, now)
  const lines = []
  if (total > 0) lines.push(`${formatPlaytime(total)} no total`)
  if (week > 0) lines.push(`${formatPlaytime(week)} nesta semana`)
  if (last) lines.push(last)
  return lines
}

/** Rótulo pt-BR da origem do jogo. */
export function formatOriginLabel(origin) {
  return ORIGIN_LABELS[origin] ?? ORIGIN_LABELS.custom
}

/** Iniciais (até 2 letras) usadas no fallback visual do card. */
export function gameInitials(name) {
  const letters = []
  const tokens = String(name ?? '')
    .trim()
    .split(/[^\p{L}\p{N}]+/u)
  for (const token of tokens) {
    if (!token) continue
    letters.push(token[0].toUpperCase())
    if (letters.length >= 2) break
  }
  return letters.length > 0 ? letters.join('') : '?'
}

/** Coleções distintas presentes nos jogos, ordenadas em pt-BR. */
export function collectGameCollections(games) {
  const seen = new Map()
  const list = Array.isArray(games) ? games : []
  for (const game of list) {
    const tags = Array.isArray(game?.collections) ? game.collections : []
    for (const raw of tags) {
      const trimmed = String(raw ?? '').trim()
      if (!trimmed) continue
      const key = normalizeSearchText(trimmed)
      if (!seen.has(key)) seen.set(key, trimmed)
    }
  }
  return Array.from(seen.values()).sort((left, right) =>
    left.localeCompare(right, 'pt-BR', { sensitivity: 'base' })
  )
}

/** Filtra por busca/favoritos/coleção e ordena favoritos primeiro, depois nome. */
export function filterAndSortGames(games, filters = {}) {
  const list = Array.isArray(games) ? games : []
  const query = normalizeSearchText(filters.query)
  const onlyFavorites = Boolean(filters.onlyFavorites)
  const collection = filters.collection ? normalizeSearchText(filters.collection) : ''

  const matches = list.filter((game) => {
    if (!game || typeof game !== 'object') return false
    if (onlyFavorites && game.favorite !== true) return false
    const tags = Array.isArray(game.collections) ? game.collections : []
    if (collection && !tags.some((tag) => normalizeSearchText(tag) === collection)) return false
    if (query) {
      const haystack = [game.name, ...tags].map(normalizeSearchText).join(' ')
      if (!haystack.includes(query)) return false
    }
    return true
  })

  return matches.sort((left, right) => {
    const favLeft = left.favorite === true ? 0 : 1
    const favRight = right.favorite === true ? 0 : 1
    if (favLeft !== favRight) return favLeft - favRight
    const byName = String(left.name ?? '').localeCompare(String(right.name ?? ''), 'pt-BR', {
      sensitivity: 'base'
    })
    if (byName !== 0) return byName
    return String(left.id ?? '').localeCompare(String(right.id ?? ''))
  })
}

/** Converte "Ação, RPG, acao" em lista única preservando a escrita. */
export function parseCollectionsText(text) {
  const out = []
  const seen = new Set()
  for (const part of String(text ?? '').split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const key = normalizeSearchText(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/** Valida o formulário de cadastro/edição de jogo (mesmos limites do IPC). */
export function validateGameForm(input = {}) {
  const errors = {}
  const name = String(input.name ?? '').trim()
  if (!name) errors.name = 'Informe o nome do jogo.'
  else if (utf8ByteLength(name) > MAX_GAME_NAME_LENGTH)
    errors.name = `O nome deve ter até ${MAX_GAME_NAME_LENGTH} caracteres.`

  const exePath = String(input.exePath ?? '').trim()
  if (!exePath) errors.exePath = 'Informe o caminho do executável.'
  else if (utf8ByteLength(exePath) > MAX_EXE_PATH_LENGTH)
    errors.exePath = `O caminho deve ter até ${MAX_EXE_PATH_LENGTH} bytes.`

  const collections = parseCollectionsText(input.collectionsText)
  if (collections.length > MAX_GAME_COLLECTIONS)
    errors.collectionsText = `Use no máximo ${MAX_GAME_COLLECTIONS} coleções.`
  else if (collections.some((tag) => charLength(tag) > MAX_COLLECTION_NAME_LENGTH))
    errors.collectionsText = `Cada coleção deve ter até ${MAX_COLLECTION_NAME_LENGTH} caracteres.`

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values: { name, exePath, collections }
  }
}

/** Informação visual do veredito de "I CAN RUN?". */
export function verdictInfo(verdict) {
  return VERDICT_INFO[verdict] ?? VERDICT_INFO.unknown
}

/** Rótulo pt-BR do status de um check de requisito. */
export function checkStatusLabel(status) {
  if (status === 'pass') return 'OK'
  if (status === 'fail') return 'Não atende'
  return 'Não detectado'
}

/** Resumo pt-BR do relatório de importação (Steam/Epic/Minecraft). */
export function summarizeImportReport(report) {
  const imported = Number(report?.imported) || 0
  const sources = Array.isArray(report?.sources) ? report.sources : []
  const already = sources.reduce(
    (total, source) => total + (Number(source?.alreadyInLibrary) || 0),
    0
  )
  const errors = sources.reduce(
    (total, source) => total + (Array.isArray(source?.errors) ? source.errors.length : 0),
    0
  )
  if (imported > 0) {
    let text =
      imported === 1
        ? '1 jogo adicionado à biblioteca.'
        : `${imported} jogos adicionados à biblioteca.`
    if (already > 0) {
      text +=
        already === 1 ? ' 1 já estava na biblioteca.' : ` ${already} já estavam na biblioteca.`
    }
    if (errors > 0) {
      text += errors === 1 ? ' 1 erro durante a busca.' : ` ${errors} erros durante a busca.`
    }
    return text
  }
  if (already > 0) return 'Todos os jogos encontrados já estão na biblioteca.'
  if (errors > 0) return 'A busca terminou com erros e nenhum jogo novo foi adicionado.'
  return 'Nenhum jogo novo encontrado.'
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

/** Rótulo, tom e descrição do nível de compatibilidade por tiers. */
export function compatLevelDisplay(compatibility, source = '') {
  if (!compatibility || typeof compatibility !== 'object') return null
  const level = typeof compatibility.level === 'string' ? compatibility.level : ''
  const info = COMPAT_LEVEL_INFO[level]
  if (!info) {
    return Object.freeze({
      level,
      label: level || 'Sem avaliação',
      tone: 'neutral',
      description: '',
      preset: typeof compatibility.preset === 'string' ? compatibility.preset : '',
      indeterminate: false
    })
  }
  const indeterminate = compatibility.indeterminate === true
  const generic = source === 'generic'
  const label = indeterminate
    ? level === 'nao-roda'
      ? 'Não confirmado'
      : `${info.label} (parcial)`
    : generic
      ? `${info.label} (estimativa)`
      : info.label
  return Object.freeze({
    level,
    label,
    tone: indeterminate || generic ? 'warning' : info.tone,
    description: indeterminate
      ? 'Faltam dados de hardware para confirmar o resultado. As linhas marcadas como “Desconhecido” não contam como aprovadas — nada foi inventado.'
      : info.description,
    preset: typeof compatibility.preset === 'string' ? compatibility.preset : '',
    indeterminate
  })
}

/** Situação de um componente na tabela requisitos × hardware. */
export function componentStatus(component) {
  if (component?.meetsMin === false) return { label: 'Abaixo do mínimo', tone: 'danger' }
  if (component?.meetsRecommended === false) {
    return { label: 'Abaixo do recomendado', tone: 'warning' }
  }
  if (component?.unknown) return { label: 'Desconhecido', tone: 'neutral' }
  return { label: 'Atende', tone: 'success' }
}

/** Título e descrição do gargalo provável (mesmas regras do Electron). */
export function bottleneckInfo(result) {
  if (result?.indeterminate) {
    return {
      title: 'Não foi possível identificar o gargalo',
      description: 'Faltam dados de hardware para confirmar qual componente limita o desempenho.'
    }
  }
  const id = typeof result?.bottleneck === 'string' ? result.bottleneck : ''
  if (!id) {
    return {
      title: 'Nenhum gargalo identificado',
      description: 'Todos os componentes têm folga para o preset recomendado.'
    }
  }
  const label = COMPAT_BOTTLENECK_LABELS[id] ?? id.toUpperCase()
  let description = 'Este é o componente com menor folga em relação ao preset recomendado.'
  if (result?.level === 'nao-roda') {
    description = 'Este componente está abaixo do mínimo exigido pelo jogo.'
  } else if (result?.level === 'minimo') {
    description = 'Este componente impede alcançar o preset recomendado.'
  }
  return { title: `Gargalo provável: ${label}`, description }
}

/** Linhas legíveis do hardware detectado para o modal de "I CAN RUN?". */
export function hardwareLines(hardware = {}) {
  const lines = []
  if (hardware?.cpuName) {
    const extras = []
    if (hardware.cpuCores) extras.push(`${hardware.cpuCores} núcleos`)
    if (hardware.cpuGhz) extras.push(`${hardware.cpuGhz} GHz`)
    lines.push(`CPU: ${hardware.cpuName}${extras.length ? ` (${extras.join(' • ')})` : ''}`)
  }
  if (hardware?.gpuName) {
    const vram = hardware.gpuVramMb ? ` (${hardware.gpuVramMb} MB de VRAM)` : ''
    lines.push(`GPU: ${hardware.gpuName}${vram}`)
  }
  if (hardware?.ramMb) lines.push(`RAM: ${hardware.ramMb} MB`)
  return lines
}

// ── Helpers de DOM (sem innerHTML) ────────────────────────────────────────

const SVG_NS = 'http://www.w3.org/2000/svg'

function createSvgIcon(doc, kind, filled = false) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('fill', kind === 'star' && filled ? 'currentColor' : 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.setAttribute('class', 'kolnd-library__svg-icon')
  const addPath = (d, extra = {}) => {
    const path = doc.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    for (const [name, value] of Object.entries(extra)) path.setAttribute(name, value)
    svg.append(path)
  }
  if (kind === 'star') {
    addPath('M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9 6.8 19.6l1-5.8L3.6 9.7l5.8-.8z')
  } else if (kind === 'pencil') {
    addPath('M4 20l4.2-1 10.3-10.3-3.2-3.2L5 15.8 4 20z')
    addPath('M13.7 5.5l3.2 3.2')
  } else if (kind === 'trash') {
    addPath('M4 7h16')
    addPath('M9.5 7V4.5h5V7')
    addPath('M6.5 7l.8 12.5h9.4L17.5 7')
    addPath('M10 11v5')
    addPath('M14 11v5')
  } else if (kind === 'gauge') {
    addPath('M5 16a7 7 0 1 1 14 0')
    addPath('M12 14l4.2-4')
    const dot = doc.createElementNS(SVG_NS, 'circle')
    dot.setAttribute('cx', '12')
    dot.setAttribute('cy', '14')
    dot.setAttribute('r', '1.4')
    dot.setAttribute('fill', 'currentColor')
    dot.setAttribute('stroke', 'none')
    svg.append(dot)
  }
  return svg
}

function createIconButton(doc, options = {}) {
  const { icon, label, title, className = '', pressed, disabled = false, onClick } = options
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = ['kolnd-library__icon-btn', className].filter(Boolean).join(' ')
  button.setAttribute('aria-label', label)
  if (title) button.title = title
  if (pressed !== undefined) button.setAttribute('aria-pressed', pressed ? 'true' : 'false')
  if (disabled) button.disabled = true
  button.append(createSvgIcon(doc, icon, pressed === true))
  if (typeof onClick === 'function') button.addEventListener('click', onClick)
  return button
}

function createPill(doc, text, tone = 'neutral') {
  return createEl(doc, 'span', `kolnd-library__pill kolnd-library__pill--${tone}`, text)
}

function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function createField(doc, { id, label, value = '', placeholder = '', maxLength }) {
  const wrap = createEl(doc, 'div', 'kolnd-library__field')
  const labelEl = createEl(doc, 'label', 'kolnd-library__label', label)
  labelEl.htmlFor = id
  const input = createEl(doc, 'input', 'kolnd-library__input')
  input.id = id
  input.type = 'text'
  input.value = value
  input.placeholder = placeholder
  input.autocomplete = 'off'
  if (maxLength) input.maxLength = maxLength
  const error = createEl(doc, 'p', 'kolnd-library__field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  wrap.append(labelEl, input, error)
  return { wrap, input, error }
}

function readFileAsDataUrl(win, file) {
  return new Promise((resolve, reject) => {
    const Reader = win?.FileReader ?? globalThis.FileReader
    if (typeof Reader !== 'function') {
      reject(new Error('Leitura de arquivos indisponível.'))
      return
    }
    const reader = new Reader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem escolhida.'))
    reader.readAsDataURL(file)
  })
}

// ── Controlador da tela ───────────────────────────────────────────────────

/**
 * Cria a tela Biblioteca/Dashboard.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   invoke?: ((command: string, args?: object) => Promise<any>) | null,
 *   container?: Element | null,
 *   toastRegion?: Element | null,
 *   title?: string
 * }} [options]
 */
export function createLibraryScreen(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createLibraryScreen precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)

  const state = {
    games: [],
    icons: new Map(),
    covers: new Map(),
    failedIcons: new Set(),
    failedCovers: new Set(),
    running: new Set(),
    loading: true,
    error: null,
    query: '',
    onlyFavorites: false,
    activeCollection: null,
    importing: false,
    busyIds: new Set(),
    canRunCatalog: null
  }

  const cardUpdaters = new Map()
  const ownedModals = new Set()
  let activeErrorState = null
  let destroyed = false
  let modalCounter = 0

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
    createToast({ doc, win, container: toastRegion, kind, message, duration: 4000 })
  }

  // ── Estrutura base ─────────────────────────────────────────────────────

  const root = createEl(doc, 'section', LIBRARY_CLASS)
  root.setAttribute('aria-labelledby', 'kolnd-library-title')

  const header = createEl(doc, 'header', 'kolnd-library__header')
  const headingWrap = createEl(doc, 'div', 'kolnd-library__heading')
  const titleEl = createEl(
    doc,
    'h1',
    'kolnd-library__title',
    options.title ?? 'Biblioteca de jogos'
  )
  titleEl.id = 'kolnd-library-title'
  const subtitle = createEl(
    doc,
    'p',
    'kolnd-library__subtitle',
    'Seus jogos locais da Steam, Epic Games, Minecraft e executáveis personalizados.'
  )
  headingWrap.append(titleEl, subtitle)

  const headerActions = createEl(doc, 'div', 'kolnd-library__header-actions')

  const canRunHeader = createButton({
    doc,
    label: 'I CAN RUN?',
    variant: 'secondary',
    icon: createSvgIcon(doc, 'gauge'),
    title: 'Ver se este PC roda um jogo',
    ariaLabel: 'I CAN RUN? — testar compatibilidade de um jogo',
    helpId: 'library.can-run',
    helpTitle: 'I CAN RUN? — compatibilidade do jogo',
    onClick: () => openCanRunModal(null)
  })
  canRunHeader.button.dataset.libraryAction = 'can-run-header'

  const importGroup = createButton({
    doc,
    label: 'Buscar jogos instalados',
    variant: 'primary',
    helpId: 'library.add',
    helpTitle: 'Importar jogos instalados',
    onClick: () => handleImport()
  })
  const addGroup = createButton({
    doc,
    label: 'Adicionar jogo',
    variant: 'secondary',
    onClick: () => openGameFormModal(null)
  })
  const refreshGroup = createButton({
    doc,
    label: 'Atualizar',
    variant: 'ghost',
    onClick: () => load()
  })
  headerActions.append(canRunHeader, importGroup, addGroup, refreshGroup)
  header.append(headingWrap, headerActions)

  const toolbar = createEl(doc, 'div', 'kolnd-library__toolbar')
  const search = createSearchInput({
    doc,
    win,
    label: 'Buscar jogos',
    placeholder: 'Nome ou coleção…',
    onInput: (value) => {
      state.query = value
      renderGrid()
      updateCount()
    }
  })
  const searchWrap = createEl(doc, 'div', 'kolnd-library__search')
  searchWrap.append(search.getElement())

  const filters = createEl(doc, 'div', 'kolnd-library__filters')
  const favoriteFilter = createButton({
    doc,
    label: 'Favoritos',
    variant: 'ghost',
    size: 'sm',
    helpId: 'library.favorite',
    helpTitle: 'Mostrar somente favoritos',
    onClick: () => {
      state.onlyFavorites = !state.onlyFavorites
      syncFilterButtons()
      renderGrid()
      updateCount()
    }
  })
  favoriteFilter.button.setAttribute('aria-pressed', 'false')
  filters.append(favoriteFilter)

  const collectionChips = createEl(doc, 'div', 'kolnd-library__collections')
  collectionChips.setAttribute('role', 'group')
  collectionChips.setAttribute('aria-label', 'Filtrar por coleção')
  filters.append(collectionChips)

  const countEl = createEl(doc, 'p', 'kolnd-library__count tnum')
  countEl.setAttribute('aria-live', 'polite')

  toolbar.append(searchWrap, filters, countEl)

  const statusMount = createEl(doc, 'div', 'kolnd-library__status')
  const grid = createEl(doc, 'ul', 'kolnd-library__grid')
  grid.setAttribute('aria-label', 'Jogos da biblioteca')

  root.append(header, toolbar, statusMount, grid)
  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  // ── Renderização ───────────────────────────────────────────────────────

  function isFavorite(game) {
    return game?.favorite === true
  }

  function upsertGame(saved) {
    if (!saved || typeof saved !== 'object') return
    const index = state.games.findIndex((game) => game.id === saved.id)
    if (index === -1) state.games.push(saved)
    else state.games[index] = saved
  }

  function replaceGameMedia(game) {
    if (!game) return
    const updater = cardUpdaters.get(game.id)
    // Reconsulta as mídias do jogo em background; o card atualiza sozinho.
    if (game.iconPath) {
      call('games_get_icon', { id: game.id })
        .then((url) => {
          if (destroyed) return
          state.failedIcons.delete(game.id)
          if (url) state.icons.set(game.id, url)
          else state.icons.delete(game.id)
          cardUpdaters.get(game.id)?.()
        })
        .catch(() => {})
    } else {
      state.icons.delete(game.id)
      state.failedIcons.delete(game.id)
      updater?.()
    }
    if (game.coverPath) {
      call('games_get_cover', { id: game.id })
        .then((url) => {
          if (destroyed) return
          state.failedCovers.delete(game.id)
          if (url) state.covers.set(game.id, url)
          else state.covers.delete(game.id)
          cardUpdaters.get(game.id)?.()
        })
        .catch(() => {})
    } else {
      state.covers.delete(game.id)
      state.failedCovers.delete(game.id)
      updater?.()
    }
  }

  function currentFilters() {
    return {
      query: state.query,
      onlyFavorites: state.onlyFavorites,
      collection: state.activeCollection
    }
  }

  function updateCount() {
    if (state.loading) {
      countEl.textContent = 'Carregando…'
      return
    }
    if (state.error) {
      countEl.textContent = ''
      return
    }
    const total = state.games.length
    const visible = filterAndSortGames(state.games, currentFilters()).length
    if (total === 0) countEl.textContent = 'Nenhum jogo na biblioteca'
    else if (visible === total) countEl.textContent = total === 1 ? '1 jogo' : `${total} jogos`
    else countEl.textContent = `${visible} de ${total} ${total === 1 ? 'jogo' : 'jogos'}`
  }

  function syncFilterButtons() {
    favoriteFilter.button.setAttribute('aria-pressed', String(state.onlyFavorites))
    favoriteFilter.button.dataset.active = String(state.onlyFavorites)
  }

  function renderCollections() {
    collectionChips.replaceChildren()
    const collections = collectGameCollections(state.games)
    if (
      state.activeCollection &&
      !collections.some(
        (name) => normalizeSearchText(name) === normalizeSearchText(state.activeCollection)
      )
    ) {
      state.activeCollection = null
    }
    if (collections.length === 0) {
      collectionChips.hidden = true
      return
    }
    collectionChips.hidden = false
    for (const name of collections) {
      const active =
        state.activeCollection !== null &&
        normalizeSearchText(state.activeCollection) === normalizeSearchText(name)
      const group = createButton({
        doc,
        label: name,
        variant: active ? 'primary' : 'ghost',
        size: 'sm',
        onClick: () => {
          state.activeCollection = active ? null : name
          renderCollections()
          renderGrid()
          updateCount()
        }
      })
      group.button.setAttribute('aria-pressed', String(active))
      collectionChips.append(group)
    }
  }

  function renderStatus() {
    if (activeErrorState) {
      activeErrorState.destroy()
      activeErrorState = null
    }
    statusMount.replaceChildren()
    if (!state.error) {
      statusMount.hidden = true
      return
    }
    statusMount.hidden = false
    activeErrorState = createErrorState({
      doc,
      win,
      title: 'Não foi possível carregar sua biblioteca.',
      message: state.error,
      retryLabel: 'Tentar novamente',
      onRetry: () => load(),
      autoFocus: false
    })
    statusMount.append(activeErrorState.getElement())
  }

  function updateMediaInto(figure, game) {
    figure.replaceChildren()
    const cover = state.failedCovers.has(game.id) ? null : state.covers.get(game.id)
    const icon = state.failedIcons.has(game.id) ? null : state.icons.get(game.id)
    if (cover) {
      figure.className = 'kolnd-library__media kolnd-library__media--cover'
      const img = createEl(doc, 'img', 'kolnd-library__cover')
      img.src = cover
      img.alt = `Capa de ${game.name}`
      img.loading = 'lazy'
      img.draggable = false
      img.addEventListener('error', () => {
        state.failedCovers.add(game.id)
        updateMediaInto(figure, game)
      })
      figure.append(img)
      return
    }
    if (icon) {
      figure.className = 'kolnd-library__media kolnd-library__media--icon'
      const img = createEl(doc, 'img', 'kolnd-library__icon')
      img.src = icon
      img.alt = `Ícone de ${game.name}`
      img.loading = 'lazy'
      img.draggable = false
      img.addEventListener('error', () => {
        state.failedIcons.add(game.id)
        updateMediaInto(figure, game)
      })
      figure.append(img)
      return
    }
    figure.className = 'kolnd-library__media kolnd-library__media--fallback'
    const initials = createEl(doc, 'span', 'kolnd-library__initials', gameInitials(game.name))
    initials.setAttribute('aria-hidden', 'true')
    figure.append(initials)
  }

  function buildCard(game) {
    const li = createEl(doc, 'li', 'kolnd-library__card surface-card')
    li.dataset.gameId = game.id

    const cardTop = createEl(doc, 'div', 'kolnd-library__card-top')
    const busy = state.busyIds.has(game.id)
    const favorite = isFavorite(game)
    const fav = createIconButton(doc, {
      icon: 'star',
      pressed: favorite,
      label: favorite
        ? `Remover ${game.name} dos favoritos`
        : `Adicionar ${game.name} aos favoritos`,
      title: favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos',
      className: 'kolnd-library__icon-btn--favorite',
      disabled: busy,
      onClick: () => toggleFavorite(game)
    })
    fav.dataset.libraryAction = 'favorite'
    const edit = createIconButton(doc, {
      icon: 'pencil',
      label: `Editar ${game.name}`,
      title: 'Editar jogo',
      onClick: () => openGameFormModal(game)
    })
    edit.dataset.libraryAction = 'edit'
    const remove = createIconButton(doc, {
      icon: 'trash',
      label: `Remover ${game.name} da biblioteca`,
      title: 'Remover da biblioteca',
      className: 'kolnd-library__icon-btn--danger',
      onClick: () => confirmRemove(game)
    })
    remove.dataset.libraryAction = 'remove'
    const cardTopGroup = createEl(doc, 'div', 'kolnd-library__card-top-group')
    cardTopGroup.append(edit, remove)
    cardTop.append(fav, cardTopGroup)

    const figure = createEl(doc, 'div', 'kolnd-library__media')
    const updateMedia = () => updateMediaInto(figure, game)
    updateMedia()

    const body = createEl(doc, 'div', 'kolnd-library__card-body')
    const title = createEl(doc, 'h2', 'kolnd-library__game-title', game.name)
    title.title = game.name
    body.append(title)

    const stats = gameStatsLines(game)
    if (stats.length > 0) {
      const statsEl = createEl(doc, 'p', 'kolnd-library__stats tnum', stats.join(' · '))
      statsEl.title = stats.join(' · ')
      body.append(statsEl)
    }

    const running = state.running.has(game.id)
    const meta = createEl(doc, 'div', 'kolnd-library__meta')
    const origin = createEl(
      doc,
      'span',
      `kolnd-library__badge kolnd-library__badge--${GAME_ORIGINS.includes(game.origin) ? game.origin : 'custom'}`,
      formatOriginLabel(game.origin)
    )
    meta.append(origin)
    if (running) {
      const runningBadge = createEl(
        doc,
        'span',
        'kolnd-library__badge kolnd-library__badge--running'
      )
      runningBadge.title = 'O jogo está aberto (processo detectado)'
      runningBadge.append(
        createEl(doc, 'span', 'kolnd-library__running-dot'),
        doc.createTextNode('Em execução')
      )
      meta.append(runningBadge)
    }
    body.append(meta)

    const tags = Array.isArray(game.collections) ? game.collections : []
    if (tags.length > 0) {
      const tagsWrap = createEl(doc, 'div', 'kolnd-library__tags')
      for (const tag of tags) {
        tagsWrap.append(createEl(doc, 'span', 'kolnd-library__tag', tag))
      }
      body.append(tagsWrap)
    }

    const actions = createEl(doc, 'div', 'kolnd-library__card-actions')
    const launch = createButton({
      doc,
      label: running ? 'Encerrar' : 'Iniciar',
      variant: running ? 'danger' : 'primary',
      size: 'sm',
      title: running ? `Encerrar ${game.name}` : `Iniciar ${game.name}`,
      helpId: 'library.launch',
      helpTitle: running ? 'Encerrar jogo' : 'Iniciar jogo',
      disabled: busy,
      onClick: () => handleLaunch(game)
    })
    launch.button.dataset.libraryAction = 'launch'
    launch.button.setAttribute(
      'aria-label',
      running ? `Encerrar ${game.name}` : `Iniciar ${game.name}`
    )

    const canRun = createButton({
      doc,
      label: 'I CAN RUN?',
      variant: 'secondary',
      size: 'sm',
      title: `Ver se este PC roda ${game.name}`,
      ariaLabel: `I CAN RUN? para ${game.name}`,
      onClick: () => openCanRunModal(game)
    })
    canRun.button.dataset.libraryAction = 'can-run'

    actions.append(launch, canRun)
    body.append(actions)
    li.append(cardTop, figure, body)
    cardUpdaters.set(game.id, updateMedia)
    return li
  }

  function renderGrid() {
    cardUpdaters.clear()
    grid.replaceChildren()
    if (state.loading) {
      const li = createEl(doc, 'li', 'kolnd-library__placeholder', 'Carregando biblioteca…')
      grid.append(li)
      return
    }
    if (state.error) return
    const games = filterAndSortGames(state.games, currentFilters())
    if (games.length === 0) {
      const empty = createEl(doc, 'li', 'kolnd-library__empty surface-card')
      if (state.games.length === 0) {
        empty.append(
          createEl(doc, 'strong', null, 'Sua biblioteca está vazia.'),
          createEl(
            doc,
            'span',
            null,
            'Use "Buscar jogos instalados" para importar da Steam, Epic Games e Minecraft Launcher, ou adicione um executável manualmente.'
          )
        )
      } else {
        empty.append(
          createEl(doc, 'strong', null, 'Nenhum jogo encontrado.'),
          createEl(doc, 'span', null, 'Ajuste a busca ou limpe os filtros selecionados.')
        )
      }
      grid.append(empty)
      return
    }
    for (const game of games) grid.append(buildCard(game))
  }

  function renderAll() {
    syncFilterButtons()
    renderCollections()
    renderStatus()
    renderGrid()
    updateCount()
  }

  // ── Carregamento ───────────────────────────────────────────────────────

  async function loadMedia() {
    const games = state.games.slice()
    await Promise.allSettled(
      games.map(async (game) => {
        if (destroyed) return
        if (game.iconPath && !state.icons.has(game.id)) {
          try {
            const url = await call('games_get_icon', { id: game.id })
            if (!destroyed && url) {
              state.failedIcons.delete(game.id)
              state.icons.set(game.id, url)
              cardUpdaters.get(game.id)?.()
            }
          } catch {
            // Ícone é opcional: o card cai no fallback visual.
          }
        }
        if (game.coverPath && !state.covers.has(game.id)) {
          try {
            const url = await call('games_get_cover', { id: game.id })
            if (!destroyed && url) {
              state.failedCovers.delete(game.id)
              state.covers.set(game.id, url)
              cardUpdaters.get(game.id)?.()
            }
          } catch {
            // Capa é opcional: o card cai no ícone/fallback.
          }
        }
      })
    )
  }

  async function load() {
    if (destroyed) return
    state.loading = true
    state.error = null
    renderStatus()
    renderGrid()
    updateCount()
    try {
      const [games, runningList] = await Promise.all([
        call('games_get'),
        call('games_running').catch(() => [])
      ])
      if (destroyed) return
      state.games = Array.isArray(games) ? games : []
      state.running = new Set(
        (Array.isArray(runningList) ? runningList : [])
          .map((item) => item?.id)
          .filter((id) => typeof id === 'string')
      )
      state.loading = false
      renderAll()
      void loadMedia()
    } catch (err) {
      if (destroyed) return
      state.loading = false
      state.error = errorMessage(err)
      renderAll()
    }
  }

  async function reloadGames() {
    const games = await call('games_get')
    if (destroyed) return
    state.games = Array.isArray(games) ? games : []
    renderAll()
    void loadMedia()
  }

  // ── Ações ──────────────────────────────────────────────────────────────

  async function toggleFavorite(game) {
    if (state.busyIds.has(game.id)) return
    state.busyIds.add(game.id)
    try {
      const saved = await call('games_update', {
        id: game.id,
        patch: { favorite: !isFavorite(game) }
      })
      upsertGame(saved)
      renderGrid()
      updateCount()
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.busyIds.delete(game.id)
    }
  }

  async function handleLaunch(game) {
    if (state.busyIds.has(game.id)) return
    state.busyIds.add(game.id)
    renderGrid()
    try {
      if (state.running.has(game.id)) {
        const result = await call('games_stop', { id: game.id })
        state.running.delete(game.id)
        if (result?.stopped) {
          const extra = result.playtimeSeconds
            ? ` Tempo registrado: ${formatPlaytime(result.playtimeSeconds)}.`
            : ''
          showToast('success', `Jogo encerrado.${extra}`)
        } else {
          showToast('info', 'O jogo já não estava em execução.')
        }
        await reloadGames()
      } else {
        const result = await call('games_launch', { id: game.id })
        state.running.add(game.id)
        showToast('success', result?.alreadyRunning ? 'O jogo já está aberto.' : 'Jogo iniciado.')
      }
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.busyIds.delete(game.id)
      if (!destroyed) {
        renderGrid()
        updateCount()
      }
    }
  }

  async function handleImport() {
    if (state.importing) return
    state.importing = true
    setButtonDisabled(importGroup, true)
    importGroup.button.textContent = 'Buscando jogos…'
    try {
      const report = await call('games_import_source', { source: 'all' })
      const imported = Number(report?.imported) || 0
      showToast(imported > 0 ? 'success' : 'info', summarizeImportReport(report))
      await reloadGames()
    } catch (err) {
      showToast('error', errorMessage(err))
    } finally {
      state.importing = false
      setButtonDisabled(importGroup, false)
      importGroup.button.textContent = 'Buscar jogos instalados'
      if (!destroyed) syncFilterButtons()
    }
  }

  // ── Modais ─────────────────────────────────────────────────────────────

  function trackModal(modalOptions) {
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

  function showFieldError(field, message) {
    field.error.textContent = message ?? ''
    field.error.hidden = !message
    field.input.setAttribute('aria-invalid', message ? 'true' : 'false')
  }

  function openGameFormModal(existing = null) {
    const isEdit = Boolean(existing)
    modalCounter += 1
    const suffix = `form-${modalCounter}`
    const form = createEl(doc, 'div', 'kolnd-library__form')
    const nameField = createField(doc, {
      id: `kolnd-game-name-${suffix}`,
      label: 'Nome do jogo',
      value: existing?.name ?? '',
      placeholder: 'Ex.: Meu jogo',
      maxLength: MAX_GAME_NAME_LENGTH
    })
    const exeField = createField(doc, {
      id: `kolnd-game-exe-${suffix}`,
      label: 'Caminho do executável',
      value: existing?.exePath ?? '',
      placeholder: 'C:\\Jogos\\MeuJogo\\game.exe',
      maxLength: MAX_EXE_PATH_LENGTH
    })
    const collectionsField = createField(doc, {
      id: `kolnd-game-collections-${suffix}`,
      label: 'Coleções (separadas por vírgula)',
      value: (Array.isArray(existing?.collections) ? existing.collections : []).join(', '),
      placeholder: 'Ação, RPG',
      maxLength: 400
    })

    const favoriteWrap = createEl(doc, 'label', 'kolnd-library__check')
    const favoriteInput = createEl(doc, 'input')
    favoriteInput.type = 'checkbox'
    favoriteInput.checked = existing?.favorite === true
    favoriteWrap.append(favoriteInput, doc.createTextNode(' Favorito'))

    const formError = createEl(doc, 'p', 'kolnd-library__form-error')
    formError.setAttribute('role', 'alert')
    formError.hidden = true

    let pendingIconDataUrl = null
    let pendingCoverDataUrl = null
    const mediaFields = []

    if (isEdit) {
      const mediaWrap = createEl(doc, 'div', 'kolnd-library__media-fields')
      const makeFileField = (label, accept, maxBytes) => {
        const wrap = createEl(doc, 'div', 'kolnd-library__field')
        const labelEl = createEl(doc, 'label', 'kolnd-library__label', label)
        const input = createEl(doc, 'input', 'kolnd-library__file')
        input.type = 'file'
        input.accept = accept
        const hint = createEl(doc, 'p', 'kolnd-library__field-hint', 'PNG, JPG ou WebP.')
        wrap.append(labelEl, input, hint)
        return { wrap, input, hint, maxBytes }
      }
      const iconFile = makeFileField(
        'Trocar ícone (opcional)',
        'image/png,image/jpeg,image/webp',
        ICON_MAX_BYTES
      )
      const coverFile = makeFileField(
        'Trocar capa (opcional)',
        'image/png,image/jpeg,image/webp',
        COVER_MAX_BYTES
      )
      const wireFile = (field, setPending, tooBigMessage) => {
        field.input.addEventListener('change', async () => {
          const file = field.input.files?.[0]
          if (!file) return
          if (file.size > field.maxBytes) {
            field.hint.textContent = tooBigMessage
            field.input.value = ''
            return
          }
          try {
            const dataUrl = await readFileAsDataUrl(win, file)
            setPending(dataUrl || null)
            field.hint.textContent = `Selecionado: ${file.name}`
          } catch (err) {
            field.hint.textContent = errorMessage(err)
            field.input.value = ''
          }
        })
      }
      wireFile(
        iconFile,
        (value) => {
          pendingIconDataUrl = value
        },
        'A imagem é muito grande (máx. 4 MB).'
      )
      wireFile(
        coverFile,
        (value) => {
          pendingCoverDataUrl = value
        },
        'A imagem é muito grande (máx. 8 MB).'
      )
      mediaFields.push(iconFile.wrap, coverFile.wrap)
    }

    form.append(
      nameField.wrap,
      exeField.wrap,
      collectionsField.wrap,
      favoriteWrap,
      ...mediaFields,
      formError
    )

    let modal = null
    let saving = false

    const save = async () => {
      const validation = validateGameForm({
        name: nameField.input.value,
        exePath: exeField.input.value,
        collectionsText: collectionsField.input.value
      })
      showFieldError(nameField, validation.errors.name)
      showFieldError(exeField, validation.errors.exePath)
      showFieldError(collectionsField, validation.errors.collectionsText)
      formError.hidden = true
      if (!validation.ok) {
        const firstInvalid = [nameField, exeField, collectionsField].find(
          (field) => !field.error.hidden
        )
        firstInvalid?.input.focus()
        return false
      }
      const { name, exePath, collections } = validation.values
      const favorite = favoriteInput.checked
      try {
        let saved
        if (isEdit) {
          saved = await call('games_update', {
            id: existing.id,
            patch: { name, exePath, collections, favorite }
          })
          if (pendingIconDataUrl) {
            saved = await call('games_set_icon', { id: existing.id, dataUrl: pendingIconDataUrl })
          }
          if (pendingCoverDataUrl) {
            saved = await call('games_set_cover', { id: existing.id, dataUrl: pendingCoverDataUrl })
          }
        } else {
          saved = await call('games_add', {
            input: { name, exePath, collections, favorite }
          })
        }
        upsertGame(saved)
        modal?.close('save')
        showToast('success', isEdit ? 'Jogo atualizado.' : 'Jogo adicionado à biblioteca.')
        renderAll()
        replaceGameMedia(saved)
      } catch (err) {
        formError.textContent = errorMessage(err)
        formError.hidden = false
      }
      return true
    }

    modal = trackModal({
      title: isEdit ? 'Editar jogo' : 'Adicionar jogo',
      description: isEdit
        ? 'Altere nome, executável, coleções e mídia do jogo.'
        : 'Cadastre um executável manualmente. O Hub não baixa jogos.',
      content: form,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'save',
          label: 'Salvar',
          variant: 'primary',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            if (saving) return false
            saving = true
            try {
              await save()
            } finally {
              saving = false
            }
            return false
          }
        }
      ]
    })
    const firstInput = nameField.input
    if (firstInput && typeof firstInput.focus === 'function') firstInput.focus()
  }

  function confirmRemove(game) {
    let removing = false
    let modal = null
    modal = trackModal({
      title: 'Remover jogo',
      description: 'O jogo sai do Hub, mas os arquivos no PC não são apagados.',
      destructive: true,
      content: `Remover "${game.name}" da sua biblioteca?`,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
        {
          key: 'remove',
          label: 'Remover',
          variant: 'danger',
          primary: true,
          closeOnClick: false,
          onClick: async () => {
            if (removing) return false
            removing = true
            try {
              await call('games_remove', { id: game.id })
              state.games = state.games.filter((item) => item.id !== game.id)
              state.icons.delete(game.id)
              state.covers.delete(game.id)
              state.failedIcons.delete(game.id)
              state.failedCovers.delete(game.id)
              state.running.delete(game.id)
              modal?.close('removed')
              showToast('success', 'Jogo removido da biblioteca.')
              renderAll()
            } catch (err) {
              showToast('error', errorMessage(err))
            } finally {
              removing = false
            }
            return false
          }
        }
      ]
    })
  }

  function buildCanRunContent(result) {
    const wrap = createEl(doc, 'div', 'kolnd-library__canrun-result')
    const compatibility =
      result?.compatibility && typeof result.compatibility === 'object'
        ? result.compatibility
        : null
    const display = compatLevelDisplay(compatibility, result?.source)
    const legacy = verdictInfo(result?.verdict)
    const tone = display?.tone ?? legacy.tone
    const verdict = createEl(
      doc,
      'p',
      `kolnd-library__verdict kolnd-library__verdict--${tone}`,
      display?.label ?? legacy.label
    )
    wrap.append(verdict)
    if (display) {
      const badges = createEl(doc, 'div', 'kolnd-library__verdict-row')
      const preset = compatibility?.indeterminate ? 'não confirmado' : display.preset || '—'
      badges.append(createPill(doc, `Preset: ${preset}`, 'neutral'))
      const confidence = COMPAT_CONFIDENCE_INFO[compatibility?.confidence]
      if (confidence) badges.append(createPill(doc, confidence.label, confidence.tone))
      wrap.append(badges)
      if (display.description) {
        wrap.append(createEl(doc, 'p', 'kolnd-library__summary', display.description))
      }
    } else if (result?.summary) {
      wrap.append(createEl(doc, 'p', 'kolnd-library__summary', result.summary))
    }

    const sourceText = CAN_RUN_SOURCE_LABELS[result?.source]
    if (sourceText) wrap.append(createEl(doc, 'p', 'kolnd-library__hint', sourceText))

    const hwLines = hardwareLines(result?.hardware)
    if (hwLines.length > 0) {
      const hw = createEl(doc, 'section', 'kolnd-library__canrun-section')
      hw.append(createEl(doc, 'h3', 'kolnd-library__section-title', 'Seu PC'))
      const list = createEl(doc, 'ul', 'kolnd-library__hw-list')
      for (const line of hwLines) list.append(createEl(doc, 'li', null, line))
      hw.append(list)
      wrap.append(hw)
    }

    const addLegacyChecks = (title, checks) => {
      if (!Array.isArray(checks) || checks.length === 0) return
      const section = createEl(doc, 'section', 'kolnd-library__canrun-section')
      section.append(createEl(doc, 'h3', 'kolnd-library__section-title', title))
      const scroll = createEl(doc, 'div', 'kolnd-library__table-wrap')
      const table = createEl(doc, 'table', 'kolnd-library__checks')
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of ['Requisito', 'Mínimo', 'Seu PC', 'Status']) {
        const th = createEl(doc, 'th', null, label)
        th.scope = 'col'
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      for (const check of checks) {
        const row = doc.createElement('tr')
        row.dataset.status = check.status
        row.append(
          createEl(doc, 'td', null, check.label),
          createEl(doc, 'td', null, check.required),
          createEl(doc, 'td', null, check.detected),
          createEl(doc, 'td', null, checkStatusLabel(check.status))
        )
        tbody.append(row)
      }
      table.append(thead, tbody)
      scroll.append(table)
      section.append(scroll)
      wrap.append(section)
    }

    const components = Array.isArray(compatibility?.components) ? compatibility.components : []
    if (compatibility && components.length > 0) {
      const section = createEl(doc, 'section', 'kolnd-library__canrun-section')
      section.append(
        createEl(doc, 'h3', 'kolnd-library__section-title', 'Requisitos do jogo × seu PC')
      )
      const scroll = createEl(doc, 'div', 'kolnd-library__table-wrap')
      const table = createEl(doc, 'table', 'kolnd-library__checks kolnd-library__checks--compat')
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const label of ['Componente', 'Mínimo', 'Recomendado', 'Seu PC', 'Situação']) {
        const th = createEl(doc, 'th', null, label)
        th.scope = 'col'
        headRow.append(th)
      }
      thead.append(headRow)
      const tbody = doc.createElement('tbody')
      for (const item of components) {
        const status = componentStatus(item)
        const row = doc.createElement('tr')
        row.dataset.status = status.tone
        const nameCell = createEl(doc, 'th', 'kolnd-library__component-name', item.label)
        nameCell.scope = 'row'
        const statusCell = createEl(doc, 'td')
        statusCell.append(createPill(doc, status.label, status.tone))
        row.append(
          nameCell,
          createEl(doc, 'td', null, item.min),
          createEl(doc, 'td', null, item.recommended),
          createEl(doc, 'td', null, item.actual),
          statusCell
        )
        tbody.append(row)
      }
      table.append(thead, tbody)
      scroll.append(table)
      section.append(scroll)
      wrap.append(section)

      const info = bottleneckInfo(compatibility)
      const box = createEl(doc, 'section', 'kolnd-library__bottleneck')
      box.append(
        createEl(doc, 'p', 'kolnd-library__bottleneck-title', info.title),
        createEl(doc, 'p', 'kolnd-library__bottleneck-desc', info.description)
      )
      wrap.append(box)
    } else {
      addLegacyChecks('Requisitos mínimos', result?.minimumChecks)
      addLegacyChecks('Requisitos recomendados', result?.recommendedChecks)
    }

    if (result?.requirements?.notes) {
      wrap.append(createEl(doc, 'p', 'kolnd-library__hint', result.requirements.notes))
    }
    wrap.append(createEl(doc, 'p', 'kolnd-library__hint', AVISO_REQUISITOS))
    return wrap
  }

  function ensureCanRunCatalog() {
    if (Array.isArray(state.canRunCatalog)) return Promise.resolve(state.canRunCatalog)
    return call('games_can_run_catalog')
      .then((names) => {
        state.canRunCatalog = Array.isArray(names)
          ? names.filter((name) => typeof name === 'string')
          : []
        return state.canRunCatalog
      })
      .catch(() => {
        state.canRunCatalog = []
        return state.canRunCatalog
      })
  }

  function openCanRunModal(initialGame = null) {
    modalCounter += 1
    const suffix = `canrun-${modalCounter}`
    const wrap = createEl(doc, 'div', 'kolnd-library__canrun')

    const form = createEl(doc, 'div', 'kolnd-library__canrun-form')
    const field = createEl(doc, 'div', 'kolnd-library__canrun-field')
    const labelEl = createEl(doc, 'label', 'kolnd-library__label', 'Nome do jogo')
    const inputId = `kolnd-canrun-game-${suffix}`
    labelEl.htmlFor = inputId
    const input = createEl(doc, 'input', 'kolnd-library__input')
    input.id = inputId
    input.type = 'text'
    input.placeholder = 'Ex.: Cyberpunk 2077, GTA 5, Minecraft'
    input.autocomplete = 'off'
    input.maxLength = MAX_GAME_NAME_LENGTH
    input.setAttribute('data-autofocus', 'true')
    const listId = `kolnd-canrun-list-${suffix}`
    input.setAttribute('list', listId)
    const datalist = createEl(doc, 'datalist')
    datalist.id = listId
    const hintId = `kolnd-canrun-hint-${suffix}`
    input.setAttribute('aria-describedby', hintId)
    const hint = createEl(
      doc,
      'p',
      'kolnd-library__hint',
      'A busca é feita só na base local do Hub — o nome do jogo não é enviado para nenhum serviço.'
    )
    hint.id = hintId
    field.append(labelEl, input, datalist, hint)

    const analyzeGroup = createButton({
      doc,
      label: 'Analisar',
      variant: 'primary',
      size: 'md',
      onClick: () => analyzeFromInput()
    })
    analyzeGroup.button.dataset.libraryAction = 'can-run-analyze'
    form.append(field, analyzeGroup)

    const suggestions = createEl(doc, 'div', 'kolnd-library__canrun-suggestions')
    suggestions.setAttribute('role', 'group')
    suggestions.setAttribute('aria-label', 'Jogos da sua biblioteca')
    const resultMount = createEl(doc, 'div', 'kolnd-library__canrun-result-mount')
    resultMount.setAttribute('aria-live', 'polite')
    resultMount.setAttribute('aria-busy', 'false')
    wrap.append(form, suggestions, resultMount)

    let closed = false
    let requestSeq = 0
    let lastRequest = null

    function populateDatalist(names) {
      datalist.replaceChildren()
      const seen = new Set()
      const add = (value) => {
        const text = String(value ?? '').trim()
        if (!text) return
        const key = normalizeSearchText(text)
        if (seen.has(key)) return
        seen.add(key)
        const option = createEl(doc, 'option')
        option.value = text
        datalist.append(option)
      }
      for (const game of state.games) add(game.name)
      for (const name of names) add(name)
    }

    function renderSuggestions() {
      suggestions.replaceChildren()
      const matches = filterAndSortGames(state.games, { query: input.value }).slice(0, 8)
      if (matches.length === 0) {
        suggestions.hidden = true
        return
      }
      suggestions.hidden = false
      suggestions.append(
        createEl(doc, 'span', 'kolnd-library__suggestions-label', 'Da sua biblioteca:')
      )
      for (const game of matches) {
        const group = createButton({
          doc,
          label: game.name,
          variant: 'ghost',
          size: 'sm',
          onClick: () => {
            input.value = game.name
            evaluateCanRun({ gameId: game.id, name: game.name })
          }
        })
        group.button.dataset.libraryAction = 'can-run-suggestion'
        group.button.dataset.gameId = game.id
        suggestions.append(group)
      }
    }

    function showLoading() {
      resultMount.setAttribute('aria-busy', 'true')
      const loading = createEl(
        doc,
        'p',
        'kolnd-library__canrun-loading',
        'Analisando requisitos e hardware deste PC…'
      )
      loading.setAttribute('role', 'status')
      resultMount.replaceChildren(loading)
    }

    function showInlineError(message, retry) {
      resultMount.setAttribute('aria-busy', 'false')
      const box = createEl(doc, 'div', 'kolnd-library__canrun-error')
      box.setAttribute('role', 'alert')
      box.append(createEl(doc, 'p', 'kolnd-library__canrun-error-text', message))
      if (typeof retry === 'function') {
        const retryGroup = createButton({
          doc,
          label: 'Tentar novamente',
          variant: 'secondary',
          size: 'sm',
          onClick: () => retry()
        })
        retryGroup.button.dataset.libraryAction = 'can-run-retry'
        box.append(retryGroup)
      }
      resultMount.replaceChildren(box)
    }

    async function evaluateCanRun(request) {
      if (closed) return
      lastRequest = request
      const seq = ++requestSeq
      showLoading()
      try {
        const args = request.gameId
          ? { id: request.gameId, requirements: null }
          : { name: request.name, requirements: null }
        const result = await call('games_can_run', args)
        if (closed || seq !== requestSeq) return
        resultMount.setAttribute('aria-busy', 'false')
        resultMount.replaceChildren(buildCanRunContent(result))
      } catch (err) {
        if (closed || seq !== requestSeq) return
        showInlineError(errorMessage(err), () => evaluateCanRun(request))
      }
    }

    function analyzeFromInput() {
      const raw = input.value.trim()
      if (!raw) {
        showInlineError('Digite o nome de um jogo ou escolha um da sua biblioteca.')
        if (typeof input.focus === 'function') input.focus()
        return
      }
      const normalized = normalizeSearchText(raw)
      const exact = state.games.find((game) => normalizeSearchText(game.name) === normalized)
      if (exact) {
        evaluateCanRun({ gameId: exact.id, name: exact.name })
        return
      }
      const libraryMatches = filterAndSortGames(state.games, { query: raw })
      if (libraryMatches.length === 1) {
        evaluateCanRun({ gameId: libraryMatches[0].id, name: libraryMatches[0].name })
        return
      }
      evaluateCanRun({ name: raw })
    }

    input.addEventListener('input', () => {
      renderSuggestions()
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        analyzeFromInput()
      }
    })

    let modal = null
    modal = trackModal({
      title: initialGame ? `I CAN RUN? — ${initialGame.name}` : 'I CAN RUN?',
      description:
        'Comparação local entre os requisitos do jogo e o hardware deste PC. Nada é enviado para a internet.',
      className: 'kolnd-library__canrun-modal',
      content: wrap,
      actions: [{ key: 'close', label: 'Fechar', variant: 'secondary', cancel: true }],
      onClose: () => {
        closed = true
        requestSeq += 1
      }
    })

    populateDatalist(state.canRunCatalog ?? [])
    ensureCanRunCatalog().then((names) => {
      if (!closed) populateDatalist(names)
    })
    if (initialGame) {
      input.value = initialGame.name
      renderSuggestions()
      evaluateCanRun({ gameId: initialGame.id, name: initialGame.name })
    } else {
      renderSuggestions()
    }
    void modal
  }

  // ── Ciclo de vida ──────────────────────────────────────────────────────

  function destroy() {
    if (destroyed) return
    destroyed = true
    for (const modal of Array.from(ownedModals)) modal.destroy()
    ownedModals.clear()
    if (activeErrorState) {
      activeErrorState.destroy()
      activeErrorState = null
    }
    search.destroy()
    if (typeof root.remove === 'function') root.remove()
    if (ownToastRegion && typeof toastRegion.remove === 'function') toastRegion.remove()
    cardUpdaters.clear()
  }

  void load()

  return {
    getElement: () => root,
    load,
    refresh: load,
    destroy
  }
}
