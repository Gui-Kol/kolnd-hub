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
  Object.freeze({ id: 'biblioteca', label: 'Biblioteca', icon: 'gamepad' }),
  Object.freeze({ id: 'chat', label: 'Chat', icon: 'chat' }),
  Object.freeze({ id: 'inicializacao', label: 'Meu PC', icon: 'monitor' }),
  Object.freeze({ id: 'ia', label: 'IA', icon: 'bot' }),
  Object.freeze({ id: 'settings', label: 'Configurações', icon: 'settings' })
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

// Sub-entradas agrupadas sob a seção "IA" do mega menu (menu de IA do
// Absolem). O Organizador deixou de ser item de nível superior na topbar e no
// mega menu principal, mas mantém a página própria (`#page-organizador`), os
// canais IPC `organizador_*` e o destino de navegação canônico `organizador`.
export const IA_SUBMENU_LABEL = 'IA do Absolem'
export const IA_SUBMENU_ITEMS = Object.freeze([
  Object.freeze({
    id: 'organizador',
    label: 'Organizador',
    description: 'Kanban, plano diário e revisões',
    icon: 'kanban',
    page: 'organizador',
    iaTab: null,
    absolemTab: null
  })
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
    page: 'ia',
    children: IA_SUBMENU_ITEMS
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
    subtitle: 'IA · Kanban, plano diário e revisões',
    page: 'organizador',
    iaTab: null,
    keywords: Object.freeze([
      'organizador',
      'ia',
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

// ── Ícones SVG inline locais (traço 24×24, sem requisição externa) ──────
// Formas puras (dados) consumidas por `createNavIcon` em topbar/megaMenu.
export const NAV_ICONS = Object.freeze({
  gamepad: Object.freeze([
    ['path', { d: 'M17.3 5H6.7A4 4 0 0 0 2.7 8.6C2.6 9.2 2 14.4 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.4-1.4a2 2 0 0 1 1.4-.6h4.4a2 2 0 0 1 1.4.6L17 17c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.6-.6-6.8-.7-7.4A4 4 0 0 0 17.3 5Z' }],
    ['path', { d: 'M6 12h4M8 10v4M15 11h.01M18 13h.01' }]
  ]),
  chat: Object.freeze([
    ['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z' }],
    ['path', { d: 'M8 9h8M8 13h5' }]
  ]),
  messages: Object.freeze([
    ['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z' }],
    ['path', { d: 'M8 9h8M8 13h5' }]
  ]),
  monitor: Object.freeze([
    ['rect', { x: '2', y: '3', width: '20', height: '14', rx: '2' }],
    ['path', { d: 'M8 21h8M12 17v4' }]
  ]),
  bot: Object.freeze([
    ['rect', { x: '3', y: '10', width: '18', height: '10', rx: '2' }],
    ['circle', { cx: '12', cy: '5', r: '2' }],
    ['path', { d: 'M12 7v3M8 14h.01M16 14h.01' }]
  ]),
  settings: Object.freeze([
    ['path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }],
    ['circle', { cx: '12', cy: '12', r: '3' }]
  ]),
  kanban: Object.freeze([
    ['rect', { x: '3', y: '3', width: '7', height: '18', rx: '1.5' }],
    ['rect', { x: '14', y: '3', width: '7', height: '12', rx: '1.5' }]
  ]),
  checklist: Object.freeze([
    ['path', { d: 'm3 7 2 2 4-4M3 17l2 2 4-4M13 6h8M13 12h8M13 18h8' }]
  ]),
  wrench: Object.freeze([
    ['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }]
  ]),
  search: Object.freeze([
    ['circle', { cx: '11', cy: '11', r: '7' }],
    ['path', { d: 'm21 21-4.3-4.3' }]
  ]),
  ellipsis: Object.freeze([
    ['path', { d: 'M5 12h.01M12 12h.01M19 12h.01', 'stroke-width': '2.6' }]
  ]),
  expand: Object.freeze([
    ['path', { d: 'M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3' }]
  ]),
  power: Object.freeze([
    ['path', { d: 'M12 2v10' }],
    ['path', { d: 'M18.4 6.6a9 9 0 1 1-12.8 0' }]
  ])
})

// Aliases dos ids usados no mega menu / ações.
const NAV_ICON_ALIASES = Object.freeze({
  'list-checks': 'checklist',
  exit: 'power'
})

/**
 * Cria um ícone SVG de navegação (decorativo, `aria-hidden`) via
 * `createElementNS` — nenhum `innerHTML` e nenhuma requisição externa.
 * Cai no ícone de monitor para ids desconhecidos.
 */
export function createNavIcon(doc, iconId, className = 'kolnd-nav-icon') {
  const key = NAV_ICON_ALIASES[iconId] ?? iconId
  const shapes = NAV_ICONS[key] ?? NAV_ICONS.monitor
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  for (const [tag, attrs] of shapes) {
    const shape = doc.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value)
    svg.append(shape)
  }
  return svg
}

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
 * - `'organizador'` → `{ page: 'organizador', iaTab: null }` (página própria,
 *   acessível em IA > Organizador no mega menu)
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

/** Sub-itens do menu de IA do Absolem (hoje: Organizador). */
export function buildIaSubmenuItems() {
  return IA_SUBMENU_ITEMS.map((item) => ({ ...item }))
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
