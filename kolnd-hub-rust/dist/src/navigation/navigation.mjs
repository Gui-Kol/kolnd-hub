// Navegação principal do Kolnd Hub (Task 22).
//
// Fonte única de dados/rotas puras do frontend Rust/Tauri: topbar, mega menu,
// busca e continuidade do controle local (Absolem → Hub). A antiga página
// "Absolem" vira alias de "IA" + sub-aba Absolem; o contrato do controle
// (`page.open`) permanece o mesmo do Electron (CONTROL_PAGE_IDS inalterado).
//
// Sem dependências, sem DOM no topo (importável em Node para os testes puros)
// e sem telemetria.

import { IA_DEFAULT_TAB, IA_TAB_IDS, resolveIaTab } from '../screens/ia/iaPage.mjs'

// Ordem da topbar (mesma do Electron, com IA no lugar de Absolem).
export const MAIN_NAV_ITEMS = Object.freeze([
  Object.freeze({ id: 'biblioteca', label: 'Biblioteca' }),
  Object.freeze({ id: 'chat', label: 'Chat' }),
  Object.freeze({ id: 'inicializacao', label: 'Meu PC' }),
  Object.freeze({ id: 'ia', label: 'IA' }),
  Object.freeze({ id: 'settings', label: 'Configurações' })
])

export const MAIN_NAV_ITEM_IDS = Object.freeze(MAIN_NAV_ITEMS.map((item) => item.id))
export const MAIN_PAGE_IDS = Object.freeze([
  'dashboard',
  'biblioteca',
  'chat',
  'inicializacao',
  'ia',
  'organizador',
  'settings'
])

// Espelho de `CONTROL_PAGE_IDS` em `kolnd-hub/src/shared/hubControl.ts`.
// `'absolem'` e `'organizador'` continuam válidos no contrato; `'chat'` é
// proibido por decisão de produto (assim como no Electron).
export const CONTROL_PAGE_IDS = Object.freeze([
  'dashboard',
  'biblioteca',
  'inicializacao',
  'absolem',
  'organizador',
  'settings'
])

export const MEGA_MENU_NAV_ITEMS = Object.freeze([
  Object.freeze({
    id: 'dashboard',
    label: 'Ferramentas',
    description: 'Programas do ecossistema',
    icon: 'wrench',
    page: 'dashboard'
  }),
  Object.freeze({
    id: 'biblioteca',
    label: 'Biblioteca',
    description: 'Jogos instalados',
    icon: 'gamepad',
    page: 'biblioteca'
  }),
  Object.freeze({
    id: 'chat',
    label: 'Chat',
    description: 'Grupos e salas do Go Live',
    icon: 'messages',
    page: 'chat'
  }),
  Object.freeze({
    id: 'inicializacao',
    label: 'Meu PC',
    description: 'Manutenção e inicialização',
    icon: 'monitor',
    page: 'inicializacao'
  }),
  Object.freeze({
    id: 'ia',
    label: 'IA',
    description: 'Absolem e OpenCode',
    icon: 'bot',
    page: 'ia'
  }),
  Object.freeze({
    id: 'organizador',
    label: 'Organizador',
    description: 'Kanban, plano diário e revisões',
    icon: 'list-checks',
    page: 'organizador'
  }),
  Object.freeze({
    id: 'settings',
    label: 'Configurações',
    description: 'Comandos e diretórios',
    icon: 'settings',
    page: 'settings'
  })
])

export const SEARCH_TARGETS = Object.freeze([
  Object.freeze({
    kind: 'page',
    id: 'ia',
    label: 'IA',
    subtitle: 'Absolem e OpenCode',
    page: 'ia',
    iaTab: IA_DEFAULT_TAB,
    keywords: Object.freeze(['ia', 'absolem', 'opencode', 'inteligência artificial', 'assistente'])
  }),
  Object.freeze({
    kind: 'subtab',
    id: 'ia-absolem',
    label: 'Absolem',
    subtitle: 'IA · Assistente de IA',
    page: 'ia',
    iaTab: 'absolem',
    keywords: Object.freeze(['absolem', 'assistente', 'ia', 'avatar', 'voz'])
  }),
  Object.freeze({
    kind: 'subtab',
    id: 'ia-opencode',
    label: 'OpenCode',
    subtitle: 'IA · Terminal integrado (em breve)',
    page: 'ia',
    iaTab: 'opencode',
    keywords: Object.freeze(['opencode', 'kolnd-ia', 'terminal', 'powershell', 'ia'])
  }),
  Object.freeze({
    kind: 'page',
    id: 'biblioteca',
    label: 'Biblioteca',
    subtitle: 'Jogos instalados',
    page: 'biblioteca',
    iaTab: null,
    keywords: Object.freeze(['biblioteca', 'jogos', 'steam', 'epic', 'minecraft'])
  }),
  Object.freeze({
    kind: 'page',
    id: 'chat',
    label: 'Chat',
    subtitle: 'Go Live e WhatsApp Web',
    page: 'chat',
    iaTab: null,
    keywords: Object.freeze(['chat', 'golive', 'go live', 'whatsapp'])
  }),
  Object.freeze({
    kind: 'page',
    id: 'inicializacao',
    label: 'Meu PC',
    subtitle: 'Manutenção e inicialização',
    page: 'inicializacao',
    iaTab: null,
    keywords: Object.freeze(['meu pc', 'inicialização', 'manutenção', 'programas', 'saúde'])
  }),
  Object.freeze({
    kind: 'page',
    id: 'organizador',
    label: 'Organizador',
    subtitle: 'Kanban, plano diário e revisões',
    page: 'organizador',
    iaTab: null,
    keywords: Object.freeze([
      'organizador',
      'kanban',
      'tarefas',
      'frentes',
      'marcos',
      'plano diário',
      'revisões'
    ])
  }),
  Object.freeze({
    kind: 'page',
    id: 'dashboard',
    label: 'Ferramentas',
    subtitle: 'Programas do ecossistema',
    page: 'dashboard',
    iaTab: null,
    keywords: Object.freeze(['ferramentas', 'programas', 'dashboard'])
  }),
  Object.freeze({
    kind: 'page',
    id: 'settings',
    label: 'Configurações',
    subtitle: 'Comandos e diretórios',
    page: 'settings',
    iaTab: null,
    keywords: Object.freeze(['configurações', 'config', 'ajustes', 'atalhos'])
  })
])

// ── Lógica pura (testada em `navigation.test.mjs`) ───────────────────────

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Normaliza texto para busca: minúsculas, sem acentos e sem espaços nas pontas. */
export function normalizeNavigationText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** `true` quando o id pertence ao contrato `page.open` do controle local. */
export function isControlPage(value) {
  return typeof value === 'string' && CONTROL_PAGE_IDS.includes(value)
}

/** `true` para páginas principais reais da navegação (sem aliases). */
export function isMainPage(value) {
  return typeof value === 'string' && MAIN_PAGE_IDS.includes(value)
}

/**
 * Resolve uma página/alias para o destino canônico:
 * - `'absolem'` → `{ page: 'ia', iaTab: 'absolem' }`
 * - `'organizador'` → `{ page: 'organizador', iaTab: null }` (página própria)
 * - `'ia'` → `{ page: 'ia', iaTab: null }` (mantém a sub-aba atual)
 * - demais páginas principais → `{ page, iaTab: null, absolemTab: null }`
 */
export function resolvePageTarget(value) {
  if (typeof value !== 'string') return null
  const id = value.trim().toLowerCase()
  if (id === 'absolem') return { page: 'ia', iaTab: IA_DEFAULT_TAB, absolemTab: null }
  if (id === 'organizador') return { page: 'organizador', iaTab: null, absolemTab: null }
  if (id === 'ia') return { page: 'ia', iaTab: null, absolemTab: null }
  if (MAIN_PAGE_IDS.includes(id)) return { page: id, iaTab: null, absolemTab: null }
  return null
}

/**
 * Resolve um alvo de navegação (string de página ou objeto de busca/controle)
 * para `{ page, iaTab, absolemTab }`, validando a sub-aba de IA.
 */
export function resolveNavigationTarget(input) {
  if (typeof input === 'string') return resolvePageTarget(input)
  if (!isRecord(input)) return null
  const base = resolvePageTarget(input.page)
  if (!base) return null
  const hasRequestedIaTab = input.iaTab !== undefined && input.iaTab !== null && input.iaTab !== ''
  const iaTab = hasRequestedIaTab ? (resolveIaTab(input.iaTab) ?? IA_DEFAULT_TAB) : base.iaTab
  if (base.page === 'ia' && iaTab !== null && !IA_TAB_IDS.includes(iaTab)) return null
  const absolemTab =
    typeof input.absolemTab === 'string' && input.absolemTab ? input.absolemTab : base.absolemTab
  return { page: base.page, iaTab, absolemTab: absolemTab ?? null }
}

/**
 * Resolve um comando de controle local (`{ kind: 'page.open', page }`) para o
 * destino canônico no novo Hub. `'absolem'` cai em IA com a sub-aba Absolem;
 * `'organizador'` abre a página própria do Organizador; páginas inválidas ou
 * proibidas (`chat`) retornam `null`.
 */
export function resolveControlNavigation(payload) {
  if (!isRecord(payload) || payload.kind !== 'page.open') return null
  if (!isControlPage(payload.page)) return null
  return resolvePageTarget(payload.page)
}

function navigationSearchRank(target, label, query) {
  const labelText = normalizeNavigationText(label)
  if (labelText === query) return 0
  if (labelText.startsWith(query)) return 1
  if (labelText.includes(query)) return 2
  const subtitle = normalizeNavigationText(target.subtitle)
  if (subtitle.includes(query)) return 3
  const keywords = target.keywords ?? []
  if (keywords.some((keyword) => normalizeNavigationText(keyword).includes(query))) return 4
  return null
}

/**
 * Busca na navegação/páginas e sub-abas da IA (sem acento/caixa, substring
 * simples, prioridade para rótulo exato/início, ordem estável e limite de 8).
 * Query vazia retorna [].
 */
export function filterNavigationSearch(query, options = {}) {
  const q = normalizeNavigationText(query)
  if (!q) return []
  const requestedLimit = Number(options?.limit)
  const limit =
    Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 8) : 8
  const pcName =
    typeof options?.pcName === 'string' && options.pcName.trim() ? options.pcName.trim() : ''

  const scored = []
  SEARCH_TARGETS.forEach((target, index) => {
    const label = target.id === 'inicializacao' && pcName ? pcName : target.label
    const rank = navigationSearchRank(target, label, q)
    if (rank === null) return
    scored.push({ target, label, rank, index })
  })
  scored.sort((left, right) => left.rank - right.rank || left.index - right.index)
  return scored.slice(0, limit).map(({ target, label }) => ({ ...target, label }))
}

/** Mega menu com o nome real do PC na entrada Meu PC (quando fornecido). */
export function buildMegaMenuNavItems(options = {}) {
  const pcName =
    typeof options?.pcName === 'string' && options.pcName.trim() ? options.pcName.trim() : ''
  return MEGA_MENU_NAV_ITEMS.map((item) =>
    item.id === 'inicializacao' && pcName ? { ...item, label: pcName } : { ...item }
  )
}

function applyResolvedTarget(target, options = {}) {
  if (!target) return null
  const resolved = { ...target }
  if (typeof options.navigate === 'function') {
    options.navigate(resolved.page, {
      iaTab: resolved.iaTab,
      absolemTab: resolved.absolemTab,
      source: options.source ?? 'ui'
    })
  }
  if (
    resolved.page === 'ia' &&
    resolved.iaTab &&
    options.iaPage &&
    typeof options.iaPage.selectTab === 'function'
  ) {
    try {
      options.iaPage.selectTab(resolved.iaTab, { focus: false, source: options.source ?? 'ui' })
    } catch {
      // callback/controlador do shell nunca derruba a navegação
    }
  }
  return resolved
}

/**
 * Navega para um alvo (página, resultado de busca ou objeto `{ page, iaTab }`),
 * aplicando a sub-aba no controlador da página IA quando presente.
 */
export function navigateToTarget(input, options = {}) {
  const target = resolveNavigationTarget(input)
  if (!target) return null
  return applyResolvedTarget(target, options)
}

/**
 * Continuidade do controle local: um `page.open` para `'absolem'` navega para
 * IA e abre a sub-aba Absolem; `'organizador'` abre a página do Organizador.
 */
export function handleControlPageOpen(payload, options = {}) {
  const target = resolveControlNavigation(payload)
  if (!target) return null
  return applyResolvedTarget(target, { ...options, source: 'control' })
}
