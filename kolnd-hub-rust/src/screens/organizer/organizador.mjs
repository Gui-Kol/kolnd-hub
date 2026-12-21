// Tela Organizador (Kanban) do Kolnd Hub em vanilla ESM zero-dep.
//
// Paridade com `kolnd-hub/src/renderer/src/components/organizer/*` + os canais
// `organizador:*` do main: quadro com quatro listas fixas (Backlog, Executando,
// Pronto, Finalizado), CRUD de tarefas/frentes/marcos, plano diário e revisões
// diária/semanal. O estado vem do backend Rust (`organizador_get`) e é
// atualizado pelo evento `organizador:changed` (emitido depois de cada escrita
// bem-sucedida); o renderer revalida o snapshot antes de usar.
//
// Regras: DOM montado só com createElement/textContent (sem innerHTML), nenhuma
// requisição externa, nenhuma telemetria e nenhum dado no log. O `invoke` e o
// listener de eventos são injetáveis para testes/preview.
//
// Arquivos: `organizadorModel.mjs` (regras puras/normalizadores), este
// controlador, `organizador.css`, testes em `organizador.test.mjs` (puro) e
// `organizadorFlow.test.mjs` (fake DOM), preview e README.

import { createButton } from '../../components/button.mjs'
import { createModal } from '../../components/modal.mjs'
import { createToast, createToastRegion } from '../../components/toast.mjs'
import { createErrorState } from '../../components/errorState.mjs'
import {
  EMPTY_KANBAN_FILTER,
  FRENTE_KIND_LABELS,
  KANBAN_COLUMNS,
  MILESTONE_STATUS_LABELS,
  ORGANIZER_LIMITS,
  PRIORITY_LABELS,
  STALE_DECISION_LABELS,
  TIME_BLOCK_KIND_LABELS,
  buildMoveTargets,
  buildWeeklySuggestions,
  collectStaleTasks,
  filterOrganizerTasks,
  formatDateBr,
  groupTasksByList,
  hasActiveFilter,
  isConflictError,
  isFrenteKind,
  isHexColor,
  isMilestoneStatus,
  isOrganizerDate,
  isOrganizerList,
  isOrganizerPriority,
  isStale,
  isTimeBlockKind,
  moveTaskOptimistically,
  normalizeOrganizerPlan,
  normalizeOrganizerState,
  parseGargalos,
  parseMoveTarget,
  parseTags,
  readOrganizerEvent,
  readOrganizerSnapshot,
  removeTaskFromState,
  serializeTags,
  todayLocalDate,
  upsertTask,
  validateDailyReviewDraft,
  validateTaskForm,
  validateWeeklyReviewDraft,
  weekStartDate
} from './organizadorModel.mjs'

export const ORGANIZER_CLASS = 'kolnd-organizer'

export const ORGANIZER_COMMANDS = Object.freeze({
  get: 'organizador_get',
  createTask: 'organizador_task_create',
  updateTask: 'organizador_task_update',
  moveTask: 'organizador_task_move',
  removeTask: 'organizador_task_remove',
  createFrente: 'organizador_frente_create',
  updateFrente: 'organizador_frente_update',
  removeFrente: 'organizador_frente_remove',
  createMilestone: 'organizador_milestone_create',
  updateMilestone: 'organizador_milestone_update',
  removeMilestone: 'organizador_milestone_remove',
  savePlan: 'organizador_plan_save',
  saveDailyReview: 'organizador_review_daily_save',
  saveWeeklyReview: 'organizador_review_weekly_save'
})

export const ORGANIZER_EVENTS = Object.freeze({
  changed: 'organizador:changed'
})

export const ORGANIZER_TABS = Object.freeze([
  Object.freeze({ id: 'board', label: 'Quadro' }),
  Object.freeze({ id: 'plan', label: 'Plano do dia' }),
  Object.freeze({ id: 'reviews', label: 'Revisões' })
])

export const ORGANIZER_TAB_IDS = Object.freeze(ORGANIZER_TABS.map((tab) => tab.id))

export const ORGANIZER_TEXTS = Object.freeze({
  title: 'Organizador',
  subtitle:
    'Quatro listas fixas: Backlog, Executando, Pronto e Finalizado. Arraste os cards ou use “Mover para…” no card.',
  loading: 'Carregando tarefas…',
  loadErrorTitle: 'Não foi possível carregar o Organizador',
  invalidSnapshot: 'O Organizador devolveu dados inválidos.',
  noFronts: 'Cadastre uma frente para poder criar tarefas no Organizador.',
  newTask: 'Nova tarefa',
  manage: 'Frentes e marcos'
})

let organizerSequence = 0

// ── Utilitários puros de apoio ao controlador ─────────────────────────────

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

export function parseCountValue(value) {
  const text = String(value ?? '').trim()
  if (!/^\d+$/.test(text)) return Number.NaN
  return Number(text)
}

export function planFeedbackMessage(success) {
  return success
    ? 'Plano diário salvo.'
    : 'Plano diário inválido. Verifique horários, títulos e sobreposições.'
}

// ── Helpers de DOM (sem innerHTML) ────────────────────────────────────────

function createEl(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className) element.className = className
  if (text !== undefined && text !== null) element.textContent = String(text)
  return element
}

function createOption(doc, value, label) {
  const option = doc.createElement('option')
  option.value = value
  option.textContent = label
  return option
}

function createInput(doc, options = {}) {
  const input = doc.createElement('input')
  input.type = options.type ?? 'text'
  input.className = options.className ?? 'kolnd-organizer__input'
  if (options.field) input.dataset.field = options.field
  if (options.value !== undefined && options.value !== null) input.value = String(options.value)
  if (options.placeholder) input.placeholder = options.placeholder
  if (options.maxLength) input.maxLength = options.maxLength
  if (options.ariaLabel) input.setAttribute('aria-label', options.ariaLabel)
  if (typeof options.onInput === 'function') {
    input.addEventListener('input', options.onInput)
    input.addEventListener('change', options.onInput)
  }
  if (typeof options.onChange === 'function' && typeof options.onInput !== 'function') {
    input.addEventListener('change', options.onChange)
  }
  return input
}

function createTextarea(doc, options = {}) {
  const textarea = doc.createElement('textarea')
  textarea.className = options.className ?? 'kolnd-organizer__textarea'
  if (options.field) textarea.dataset.field = options.field
  if (options.value !== undefined && options.value !== null) textarea.value = String(options.value)
  if (options.placeholder) textarea.placeholder = options.placeholder
  if (options.maxLength) textarea.maxLength = options.maxLength
  if (options.rows) textarea.rows = options.rows
  if (options.ariaLabel) textarea.setAttribute('aria-label', options.ariaLabel)
  return textarea
}

function createSelect(doc, options = {}) {
  const select = doc.createElement('select')
  select.className = options.className ?? 'kolnd-organizer__select'
  if (options.field) select.dataset.field = options.field
  if (options.ariaLabel) select.setAttribute('aria-label', options.ariaLabel)
  const list = Array.isArray(options.options) ? options.options : []
  for (const entry of list) {
    select.append(createOption(doc, entry.value, entry.label))
  }
  select.value = options.value === undefined || options.value === null ? '' : String(options.value)
  if (typeof options.onChange === 'function') select.addEventListener('change', options.onChange)
  return select
}

function createField(doc, { id, label, control }) {
  const wrap = createEl(doc, 'div', 'kolnd-organizer__field')
  const labelEl = createEl(doc, 'label', 'kolnd-organizer__label', label)
  labelEl.htmlFor = id
  control.id = id
  wrap.append(labelEl, control)
  return wrap
}

function makeButton(doc, options = {}) {
  const group = createButton({
    doc,
    label: options.label,
    ariaLabel: options.ariaLabel,
    title: options.title,
    variant: options.variant ?? 'secondary',
    size: options.size ?? 'sm',
    type: options.type ?? 'button',
    className: options.className ?? 'kolnd-organizer__btn',
    disabled: Boolean(options.disabled),
    onClick: options.onClick ?? null
  })
  return group
}

function setFeedback(el, kind, text) {
  if (!el) return
  const message = typeof text === 'string' ? text.trim() : ''
  el.hidden = !message
  el.className = `kolnd-organizer__feedback kolnd-organizer__feedback--${kind}`
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status')
  el.textContent = message
}

function listLabel(lista) {
  return KANBAN_COLUMNS.find((coluna) => coluna.id === lista)?.titulo ?? lista
}

// ── Controlador da tela ───────────────────────────────────────────────────

/**
 * @param {{
 *   doc?: Document,
 *   win?: Window | null,
 *   container?: Element | null,
 *   invoke?: ((command: string, args?: unknown) => Promise<unknown>) | null,
 *   listenEvent?: ((name: string, handler: (event: unknown) => void) => unknown) | null,
 *   today?: string,
 *   title?: string
 * }} [options]
 */
export function createOrganizadorScreen(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createOrganizadorScreen precisa de um document')
  const win = options.win ?? doc.defaultView ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : createTauriInvoke(win)
  const today = isOrganizerDate(options.today) ? options.today : todayLocalDate()
  organizerSequence += 1
  const idPrefix = `kolnd-organizer-${organizerSequence}`

  const state = {
    snapshot: null,
    loading: true,
    loadError: null,
    filter: { ...EMPTY_KANBAN_FILTER },
    activeTab: 'board',
    planDate: today,
    planBlocksDate: null,
    planBlocks: [],
    planMitTaskId: '',
    planFeedback: { kind: 'status', text: '' },
    dailyDate: today,
    dailyFeedback: { kind: 'status', text: '' },
    weeklyDate: weekStartDate(today) ?? today,
    weeklyFeedback: { kind: 'status', text: '' },
    destroyed: false
  }

  let activeError = null
  let toastRegionOwn = false
  let toastRegion = null
  let unlisten = null
  let taskModal = null
  let deleteModal = null
  let manageModal = null
  let manageSectionsHost = null
  let manageErrorEl = null
  let manageUi = createManageUi()
  let planHost = null
  let dailyFormHost = null
  let weeklyFormHost = null
  let filterTextInput = null
  let filterFrenteSelect = null
  let filterPrioridadeSelect = null
  let clearFiltersButton = null
  let newTaskButton = null
  let noticeHost = null
  let boardHost = null
  let statusRegion = null
  const ownedModals = new Set()

  function createManageUi() {
    return {
      editingFrenteId: null,
      confirmFrenteId: null,
      editingMarcoId: null,
      confirmMarcoId: null,
      error: null
    }
  }

  function ensureToastRegion() {
    if (toastRegion) return toastRegion
    if (options.toastRegion) {
      toastRegion = options.toastRegion
      toastRegionOwn = false
    } else {
      toastRegion = createToastRegion({ doc, container: doc.body ?? doc.documentElement })
      toastRegionOwn = true
    }
    return toastRegion
  }

  function notify(kind, message) {
    if (state.destroyed) return
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text) return
    if (statusRegion) statusRegion.textContent = text
    try {
      createToast({
        doc,
        win,
        container: ensureToastRegion(),
        kind,
        message: text,
        duration: 4000
      })
    } catch {
      // feedback visual é best-effort; o status acessível já foi atualizado
    }
  }

  function announce(text) {
    if (statusRegion) statusRegion.textContent = String(text ?? '')
  }

  async function call(command, args) {
    if (!invoke) throw new Error('Integração com o aplicativo indisponível.')
    return unwrapIpcResponse(
      args === undefined ? await invoke(command) : await invoke(command, args)
    )
  }

  function errorMessage(error) {
    const text = error && typeof error.message === 'string' ? error.message.trim() : ''
    return text || 'Não foi possível concluir a ação.'
  }

  function openModal(modalOptions) {
    let modal = null
    modal = createModal({
      doc,
      win,
      ...modalOptions,
      onClose: (info) => {
        ownedModals.delete(modal)
        try {
          modal.destroy()
        } catch {
          // best-effort
        }
        if (typeof modalOptions.onClose === 'function') modalOptions.onClose(info)
      }
    })
    ownedModals.add(modal)
    modal.open()
    return modal
  }

  // ── Snapshot/filtros ────────────────────────────────────────────────────

  function syncFilterControls() {
    if (!filterTextInput) return
    if (filterTextInput.value !== state.filter.texto) filterTextInput.value = state.filter.texto
    const frentes = state.snapshot?.frentes ?? []
    const options = [createOption(doc, 'todas', 'Todas as frentes')]
    for (const frente of frentes) {
      options.push(createOption(doc, frente.id, frente.nome))
    }
    filterFrenteSelect.replaceChildren(...options)
    const frenteValue =
      state.filter.frenteId === 'todas' ||
      frentes.some((frente) => frente.id === state.filter.frenteId)
        ? state.filter.frenteId
        : 'todas'
    if (frenteValue !== state.filter.frenteId) state.filter.frenteId = frenteValue
    filterFrenteSelect.value = frenteValue
    filterPrioridadeSelect.value = state.filter.prioridade
    clearFiltersButton.hidden = !hasActiveFilter(state.filter)
    if (newTaskButton) {
      newTaskButton.disabled = !state.snapshot || state.snapshot.frentes.length === 0
    }
  }

  function syncPlanDraftFromSnapshot() {
    const plan = state.snapshot?.planos.find((item) => item.data === state.planDate) ?? null
    state.planBlocks = plan ? plan.blocos.map((block) => ({ ...block })) : []
    state.planMitTaskId = plan?.mitTaskId ?? ''
    state.planBlocksDate = state.planDate
  }

  function applySnapshot(next) {
    state.snapshot = next
    state.loading = false
    state.loadError = null
    if (state.planBlocksDate !== state.planDate) syncPlanDraftFromSnapshot()
    renderBoard()
    syncFilterControls()
    if (manageModal && manageSectionsHost) renderManageContent()
  }

  function handleChangedEvent(event) {
    if (state.destroyed) return
    const next = readOrganizerEvent(event)
    if (!next) return
    state.snapshot = next
    state.loading = false
    state.loadError = null
    if (state.planBlocksDate !== state.planDate) syncPlanDraftFromSnapshot()
    renderBoard()
    syncFilterControls()
    if (manageModal && manageSectionsHost) renderManageContent()
  }

  async function refresh() {
    if (state.destroyed) return null
    state.loading = true
    state.loadError = null
    renderBoard()
    try {
      const raw = await call(ORGANIZER_COMMANDS.get)
      const next = readOrganizerSnapshot(raw)
      if (!next) throw new Error(ORGANIZER_TEXTS.invalidSnapshot)
      if (state.destroyed) return null
      applySnapshot(next)
      return next
    } catch (error) {
      if (state.destroyed) return null
      state.loading = false
      state.loadError = errorMessage(error)
      renderBoard()
      return null
    } finally {
      if (!state.destroyed) {
        state.loading = false
        renderBoard()
        syncFilterControls()
      }
    }
  }

  // ── Quadro Kanban ───────────────────────────────────────────────────────

  function renderBoard() {
    if (state.destroyed) return
    if (activeError) {
      try {
        activeError.destroy()
      } catch {
        // best-effort
      }
      activeError = null
    }
    noticeHost.replaceChildren()
    boardHost.replaceChildren()

    if (state.loading && !state.snapshot) {
      boardHost.append(createEl(doc, 'p', 'kolnd-organizer__loading', ORGANIZER_TEXTS.loading))
      syncFilterControls()
      return
    }
    if (state.loadError && !state.snapshot) {
      activeError = createErrorState({
        doc,
        win,
        title: ORGANIZER_TEXTS.loadErrorTitle,
        message: state.loadError,
        onRetry: () => {
          void refresh()
        }
      })
      boardHost.append(activeError.getElement())
      syncFilterControls()
      return
    }
    const snapshot = state.snapshot
    if (!snapshot) {
      syncFilterControls()
      return
    }

    if (snapshot.frentes.length === 0) {
      const warning = createEl(doc, 'div', 'kolnd-organizer__warning')
      warning.append(createEl(doc, 'p', 'kolnd-organizer__warning-text', ORGANIZER_TEXTS.noFronts))
      const register = makeButton(doc, {
        label: 'Cadastrar frente',
        variant: 'secondary',
        onClick: () => openManageModal()
      })
      warning.append(register)
      noticeHost.append(warning)
    }

    const groups = groupTasksByList(snapshot.tarefas)
    const filteredTasks = filterOrganizerTasks(snapshot.tarefas, state.filter)
    const filteredGroups = groupTasksByList(filteredTasks)
    const activeFilter = hasActiveFilter(state.filter)

    for (const coluna of KANBAN_COLUMNS) {
      const tasks = filteredGroups[coluna.id]
      const total = groups[coluna.id].length
      const section = createEl(doc, 'section', 'kolnd-organizer__column')
      section.dataset.kanbanColumn = coluna.id
      const headingId = `${idPrefix}-col-${coluna.id}`
      section.setAttribute('aria-labelledby', headingId)

      const header = createEl(doc, 'header', 'kolnd-organizer__column-header')
      const headingWrap = createEl(doc, 'div', 'kolnd-organizer__column-heading')
      const heading = createEl(doc, 'h2', 'kolnd-organizer__column-title', coluna.titulo)
      heading.id = headingId
      headingWrap.append(
        heading,
        createEl(doc, 'p', 'kolnd-organizer__column-desc', coluna.descricao)
      )
      const counter = activeFilter ? `${tasks.length} de ${total}` : String(total)
      const count = createEl(doc, 'span', 'kolnd-organizer__count', counter)
      count.dataset.kanbanCount = coluna.id
      count.setAttribute('aria-label', `${counter} tarefa${counter === '1' ? '' : 's'}`)
      header.append(headingWrap, count)
      section.append(header)

      const body = createEl(doc, 'div', 'kolnd-organizer__column-body')
      body.setAttribute('role', 'list')
      body.setAttribute('aria-label', `Tarefas em ${coluna.titulo}`)
      if (tasks.length === 0) {
        const empty = createEl(doc, 'div', 'kolnd-organizer__empty')
        empty.append(createEl(doc, 'p', 'kolnd-organizer__empty-text', 'Nenhuma tarefa aqui'))
        if (activeFilter && total > 0) {
          empty.append(
            createEl(
              doc,
              'p',
              'kolnd-organizer__empty-hint',
              'Ajuste os filtros para ver as demais.'
            )
          )
        }
        body.append(empty)
      } else {
        for (const task of tasks) {
          body.append(createCard(task, snapshot))
        }
      }
      section.append(body)

      section.addEventListener('dragover', (event) => {
        if (typeof event.preventDefault === 'function') event.preventDefault()
      })
      section.addEventListener('drop', (event) => {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        const transfer = event.dataTransfer
        const taskId =
          transfer && typeof transfer.getData === 'function' ? transfer.getData('text/plain') : ''
        if (!taskId) return
        const dragged = state.snapshot?.tarefas.find((task) => task.id === taskId)
        if (!dragged) return
        const targetCount = (state.snapshot?.tarefas ?? []).filter(
          (item) => item.lista === coluna.id && item.id !== taskId
        ).length
        void moveTaskTo(dragged, coluna.id, targetCount)
      })

      boardHost.append(section)
    }
  }

  function createCard(task, snapshot) {
    const frente = snapshot.frentes.find((item) => item.id === task.frenteId)
    const marco = task.milestoneId
      ? snapshot.marcos.find((item) => item.id === task.milestoneId)
      : null
    const stale = isStale(task, Date.now())
    const card = createEl(doc, 'article', 'kolnd-organizer__card')
    card.dataset.taskId = task.id
    card.dataset.kanbanCard = task.id
    card.setAttribute('role', 'listitem')
    card.setAttribute(
      'aria-label',
      `${task.titulo} — ${PRIORITY_LABELS[task.prioridade] ?? task.prioridade}${
        stale ? ' — parada há mais de 7 dias' : ''
      }`
    )
    card.draggable = true
    card.addEventListener('dragstart', (event) => {
      if (event.dataTransfer && typeof event.dataTransfer.setData === 'function') {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', task.id)
      }
    })

    const titleId = `${idPrefix}-task-${task.id}`
    const title = createEl(doc, 'h3', 'kolnd-organizer__card-heading')
    title.id = titleId
    card.setAttribute('aria-labelledby', titleId)
    const titleButton = createEl(doc, 'button', 'kolnd-organizer__card-title', task.titulo)
    titleButton.type = 'button'
    titleButton.addEventListener('click', () => openTaskModal({ task }))
    title.append(titleButton)

    const head = createEl(doc, 'div', 'kolnd-organizer__card-head')
    head.append(title)
    card.append(head)

    const descricao = task.descricao.trim()
    if (descricao) {
      card.append(createEl(doc, 'p', 'kolnd-organizer__card-desc', descricao))
    }

    const meta = createEl(doc, 'div', 'kolnd-organizer__card-meta')
    if (frente) {
      const badge = createEl(doc, 'span', 'kolnd-organizer__badge kolnd-organizer__badge--neutral')
      if (frente.cor && isHexColor(frente.cor)) {
        const dot = createEl(doc, 'span', 'kolnd-organizer__color-dot')
        dot.setAttribute('aria-hidden', 'true')
        dot.style.backgroundColor = frente.cor
        badge.append(dot)
      }
      badge.append(createEl(doc, 'span', null, frente.nome))
      meta.append(badge)
    }
    const priorityBadge = createEl(
      doc,
      'span',
      `kolnd-organizer__badge kolnd-organizer__badge--${task.prioridade}`
    )
    priorityBadge.textContent = PRIORITY_LABELS[task.prioridade] ?? task.prioridade
    meta.append(priorityBadge)
    const prazo = formatDateBr(task.prazoEm)
    if (prazo) {
      meta.append(
        createEl(doc, 'span', 'kolnd-organizer__badge kolnd-organizer__badge--neutral', prazo)
      )
    }
    if (task.origem === 'absolem') {
      meta.append(
        createEl(doc, 'span', 'kolnd-organizer__badge kolnd-organizer__badge--absolem', 'Absolem')
      )
    }
    card.append(meta)

    if (marco) {
      const marcoEl = createEl(
        doc,
        'p',
        'kolnd-organizer__card-milestone',
        `Marco: ${marco.titulo}`
      )
      marcoEl.title = marco.titulo
      card.append(marcoEl)
    }
    if (stale) {
      card.append(createEl(doc, 'p', 'kolnd-organizer__card-stale', 'Parada há mais de 7 dias'))
    }
    if (task.tags.length > 0) {
      const tags = createEl(doc, 'ul', 'kolnd-organizer__tags')
      tags.setAttribute('aria-label', 'Etiquetas')
      for (const tag of task.tags) {
        tags.append(createEl(doc, 'li', 'kolnd-organizer__tag', tag))
      }
      card.append(tags)
    }

    const actions = createEl(doc, 'div', 'kolnd-organizer__card-actions')
    const editButton = makeButton(doc, {
      label: 'Editar',
      variant: 'ghost',
      ariaLabel: `Editar tarefa ${task.titulo}`,
      onClick: () => openTaskModal({ task })
    })
    const deleteButton = makeButton(doc, {
      label: 'Excluir',
      variant: 'subtle-danger',
      ariaLabel: `Excluir tarefa ${task.titulo}`,
      onClick: () => openDeleteTaskModal(task)
    })
    const moveSelect = createSelect(doc, {
      field: `move-${task.id}`,
      className: 'kolnd-organizer__select kolnd-organizer__move-select',
      ariaLabel: `Mover tarefa ${task.titulo} para`,
      options: [
        { value: '', label: 'Mover para…' },
        ...buildMoveTargets(task.lista).map((target) => ({
          value: target.value,
          label: target.label
        }))
      ],
      value: '',
      onChange: (event) => {
        const target = parseMoveTarget(event.target.value)
        moveSelect.value = ''
        if (!target) return
        const current = state.snapshot
        if (!current) return
        const quantity = current.tarefas.filter(
          (item) => item.lista === target.lista && item.id !== task.id
        ).length
        void moveTaskTo(task, target.lista, target.indice === 'inicio' ? 0 : quantity)
      }
    })
    actions.append(editButton, deleteButton, moveSelect)
    card.append(actions)
    return card
  }

  async function moveTaskTo(task, lista, indice) {
    if (state.destroyed) return
    const current = state.snapshot
    if (!current) return
    const frente = current.frentes.find((item) => item.id === task.frenteId)
    const limite = frente?.wipLimit ?? 1
    const emExecutando = current.tarefas.filter(
      (item) => item.lista === 'executando' && item.frenteId === task.frenteId
    ).length
    const totalNoDestino =
      lista === 'executando' ? emExecutando + (task.lista === 'executando' ? 0 : 1) : 0
    const avisoWip =
      lista === 'executando' && totalNoDestino > limite
        ? ` Atenção: ${frente?.nome ?? 'a frente'} já tem ${totalNoDestino} tarefas em Executando.`
        : ''

    try {
      const optimistic = moveTaskOptimistically(current, task.id, lista, indice)
      state.snapshot = optimistic
      renderBoard()
    } catch (error) {
      notify('error', errorMessage(error))
      return
    }

    try {
      const moved = await call(ORGANIZER_COMMANDS.moveTask, {
        payload: {
          id: task.id,
          lista,
          indice,
          versaoEsperada: task.versao
        }
      })
      if (state.destroyed) return
      if (state.snapshot) {
        state.snapshot = upsertTask(state.snapshot, moved)
        renderBoard()
        syncFilterControls()
      }
      notify(
        avisoWip ? 'info' : 'success',
        `Tarefa "${task.titulo}" movida para ${listLabel(lista)}.${avisoWip}`
      )
    } catch (error) {
      if (state.destroyed) return
      notify('error', `Não foi possível mover a tarefa: ${errorMessage(error)}`)
      await refresh()
    }
  }

  // ── Modal de tarefa (criar/editar) ──────────────────────────────────────

  function openTaskModal({ task = null, listaInicial = 'backlog' } = {}) {
    const snapshot = state.snapshot
    if (!snapshot) return null
    const editing = task !== null && task !== undefined
    const frentes = snapshot.frentes
    const marcos = snapshot.marcos
    const suffix = `${idPrefix}-task-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const form = createEl(doc, 'div', 'kolnd-organizer__form')
    const errorEl = createEl(doc, 'p', 'kolnd-organizer__form-error')
    errorEl.dataset.role = 'task-form-error'
    errorEl.hidden = true
    errorEl.setAttribute('role', 'alert')

    const tituloInput = createInput(doc, {
      field: 'task-titulo',
      value: editing ? task.titulo : '',
      maxLength: ORGANIZER_LIMITS.titulo,
      placeholder: 'O que precisa ser feito?',
      ariaLabel: 'Título'
    })
    const descricaoInput = createTextarea(doc, {
      field: 'task-descricao',
      value: editing ? task.descricao : '',
      maxLength: ORGANIZER_LIMITS.descricao,
      placeholder: 'Detalhes, contexto ou critério de conclusão',
      rows: 3,
      ariaLabel: 'Descrição'
    })
    const frenteSelect = createSelect(doc, {
      field: 'task-frente',
      className: 'kolnd-organizer__select',
      ariaLabel: 'Frente',
      options: frentes.map((frente) => ({ value: frente.id, label: frente.nome })),
      value: editing ? task.frenteId : (frentes[0]?.id ?? '')
    })
    const prioridadeSelect = createSelect(doc, {
      field: 'task-prioridade',
      className: 'kolnd-organizer__select',
      ariaLabel: 'Prioridade',
      options: Object.keys(PRIORITY_LABELS).map((value) => ({
        value,
        label: PRIORITY_LABELS[value]
      })),
      value: editing ? task.prioridade : 'media'
    })
    let listaSelect = null
    if (!editing) {
      listaSelect = createSelect(doc, {
        field: 'task-lista',
        className: 'kolnd-organizer__select',
        ariaLabel: 'Lista inicial',
        options: KANBAN_COLUMNS.map((coluna) => ({ value: coluna.id, label: coluna.titulo })),
        value: isOrganizerList(listaInicial) ? listaInicial : 'backlog'
      })
    }
    const prazoInput = createInput(doc, {
      field: 'task-prazo',
      type: 'date',
      value: editing ? (task.prazoEm ?? '') : '',
      ariaLabel: 'Prazo'
    })
    const marcoSelect = createSelect(doc, {
      field: 'task-marco',
      className: 'kolnd-organizer__select',
      ariaLabel: 'Marco',
      options: [],
      value: ''
    })

    function fillMarcoOptions(frenteId, selectedId) {
      const options = [{ value: '', label: 'Sem marco' }]
      for (const marco of marcos.filter((item) => item.frenteId === frenteId)) {
        options.push({ value: marco.id, label: marco.titulo })
      }
      marcoSelect.replaceChildren(
        ...options.map((entry) => createOption(doc, entry.value, entry.label))
      )
      marcoSelect.value =
        selectedId && marcos.some((item) => item.id === selectedId && item.frenteId === frenteId)
          ? selectedId
          : ''
    }
    fillMarcoOptions(frenteSelect.value, editing ? (task.milestoneId ?? '') : '')
    frenteSelect.addEventListener('change', () => {
      fillMarcoOptions(frenteSelect.value, '')
    })

    const tagsInput = createInput(doc, {
      field: 'task-tags',
      value: editing ? serializeTags(task.tags) : '',
      placeholder: 'separadas por vírgula (máx. 8)',
      ariaLabel: 'Etiquetas'
    })

    form.append(
      errorEl,
      createField(doc, { id: `${suffix}-titulo`, label: 'Título *', control: tituloInput }),
      createField(doc, { id: `${suffix}-descricao`, label: 'Descrição', control: descricaoInput })
    )
    const grid = createEl(doc, 'div', 'kolnd-organizer__grid')
    grid.append(
      createField(doc, { id: `${suffix}-frente`, label: 'Frente *', control: frenteSelect }),
      createField(doc, {
        id: `${suffix}-prioridade`,
        label: 'Prioridade',
        control: prioridadeSelect
      })
    )
    if (listaSelect) {
      grid.append(
        createField(doc, { id: `${suffix}-lista`, label: 'Lista inicial', control: listaSelect })
      )
    }
    grid.append(
      createField(doc, { id: `${suffix}-prazo`, label: 'Prazo', control: prazoInput }),
      createField(doc, { id: `${suffix}-marco`, label: 'Marco', control: marcoSelect }),
      createField(doc, { id: `${suffix}-tags`, label: 'Etiquetas', control: tagsInput })
    )
    form.append(grid)

    let saving = false
    function showError(message) {
      errorEl.textContent = message ?? ''
      errorEl.hidden = !message
    }

    const modal = openModal({
      title: editing ? 'Editar tarefa' : 'Nova tarefa',
      className: 'kolnd-organizer__task-modal',
      content: form,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'ghost', cancel: true },
        {
          key: 'save',
          label: editing ? 'Salvar alterações' : 'Criar tarefa',
          variant: 'primary',
          closeOnClick: false,
          onClick: async () => {
            if (saving) return false
            const titulo = tituloInput.value.trim()
            const descricao = descricaoInput.value
            const frenteId = frenteSelect.value
            const prioridade = prioridadeSelect.value
            const prazoEm = prazoInput.value
            const milestoneId = marcoSelect.value
            const problema = validateTaskForm(
              { titulo, descricao, frenteId, prazoEm, milestoneId },
              frentes,
              marcos
            )
            if (problema) {
              showError(problema)
              return false
            }
            showError('')
            saving = true
            const actionButton = modal.getAction('save')
            if (actionButton) actionButton.disabled = true
            try {
              if (editing) {
                const saved = await call(ORGANIZER_COMMANDS.updateTask, {
                  payload: {
                    id: task.id,
                    patch: {
                      titulo: titulo,
                      descricao: descricao.trim(),
                      frenteId,
                      prioridade: isOrganizerPriority(prioridade) ? prioridade : 'media',
                      prazoEm: prazoEm || null,
                      milestoneId: milestoneId || null,
                      tags: parseTags(tagsInput.value)
                    },
                    versaoEsperada: task.versao
                  }
                })
                if (state.destroyed) return false
                if (state.snapshot) {
                  state.snapshot = upsertTask(state.snapshot, saved)
                  renderBoard()
                  syncFilterControls()
                }
                notify('success', `Tarefa "${saved.titulo}" salva.`)
                if (taskModal === modal) taskModal = null
                modal.close()
                return false
              }
              const lista = listaSelect?.value ?? listaInicial
              const created = await call(ORGANIZER_COMMANDS.createTask, {
                payload: {
                  titulo,
                  descricao: descricao.trim(),
                  frenteId,
                  prioridade: isOrganizerPriority(prioridade) ? prioridade : 'media',
                  lista: isOrganizerList(lista) ? lista : 'backlog',
                  prazoEm: prazoEm || null,
                  milestoneId: milestoneId || null,
                  tags: parseTags(tagsInput.value),
                  origem: 'manual'
                }
              })
              if (state.destroyed) return false
              if (state.snapshot) {
                state.snapshot = upsertTask(state.snapshot, created)
                renderBoard()
                syncFilterControls()
              }
              notify('success', `Tarefa "${created.titulo}" criada em ${listLabel(created.lista)}.`)
              if (taskModal === modal) taskModal = null
              modal.close()
              return false
            } catch (error) {
              if (state.destroyed) return false
              if (editing && isConflictError(error)) {
                await refresh()
                const fresh = state.snapshot?.tarefas.find((item) => item.id === task.id) ?? null
                if (fresh) {
                  if (taskModal === modal) taskModal = null
                  modal.close()
                  notify('error', 'A tarefa mudou; revise antes de salvar.')
                  openTaskModal({ task: fresh, listaInicial: fresh.lista })
                  return false
                }
              }
              showError(errorMessage(error))
              return false
            } finally {
              saving = false
              const button = modal.getAction('save')
              if (button) button.disabled = false
            }
          }
        }
      ],
      onClose: () => {
        if (taskModal === modal) taskModal = null
      }
    })
    taskModal = modal
    return modal
  }

  function openDeleteTaskModal(task) {
    const content = createEl(doc, 'div', 'kolnd-organizer__confirm')
    const paragraph = createEl(doc, 'p', 'kolnd-organizer__confirm-text')
    const strong = createEl(doc, 'strong', null, task.titulo)
    paragraph.append(
      doc.createTextNode('A tarefa '),
      strong,
      doc.createTextNode(' será removida do quadro. Esta ação não pode ser desfeita.')
    )
    content.append(paragraph)
    let busy = false
    const modal = openModal({
      title: 'Excluir tarefa?',
      destructive: true,
      content,
      actions: [
        { key: 'cancel', label: 'Cancelar', variant: 'ghost', cancel: true },
        {
          key: 'confirm',
          label: 'Sim, excluir',
          variant: 'danger',
          closeOnClick: false,
          onClick: async () => {
            if (busy) return false
            busy = true
            const actionButton = modal.getAction('confirm')
            if (actionButton) actionButton.disabled = true
            try {
              await call(ORGANIZER_COMMANDS.removeTask, {
                payload: { id: task.id, confirmado: true }
              })
              if (state.destroyed) return false
              if (state.snapshot) {
                state.snapshot = removeTaskFromState(state.snapshot, task.id)
                renderBoard()
                syncFilterControls()
              }
              notify('success', `Tarefa "${task.titulo}" excluída.`)
              if (deleteModal === modal) deleteModal = null
              modal.close()
              return false
            } catch (error) {
              if (!state.destroyed) {
                notify('error', `Não foi possível excluir a tarefa: ${errorMessage(error)}`)
              }
              return false
            } finally {
              busy = false
              const button = modal.getAction('confirm')
              if (button) button.disabled = false
            }
          }
        }
      ],
      onClose: () => {
        if (deleteModal === modal) deleteModal = null
      }
    })
    deleteModal = modal
    return modal
  }

  // ── Modal de frentes e marcos ───────────────────────────────────────────

  function updateSnapshotEntities(mutator) {
    if (!state.snapshot) return
    state.snapshot = normalizeOrganizerState(mutator(state.snapshot))
    renderBoard()
    syncFilterControls()
  }

  async function runManageAction(action) {
    manageUi.error = null
    try {
      await action()
      if (manageSectionsHost) renderManageContent()
      renderBoard()
      syncFilterControls()
    } catch (error) {
      manageUi.error = errorMessage(error)
      if (manageSectionsHost) renderManageContent()
    }
  }

  function openManageModal() {
    if (!state.snapshot) return null
    manageUi = createManageUi()
    const content = createEl(doc, 'div', 'kolnd-organizer__manage')
    content.append(
      createEl(
        doc,
        'p',
        'kolnd-organizer__manage-intro',
        'Frentes agrupam tarefas e marcos no Organizador. Remover uma frente só é permitido quando ela não tem tarefas ou marcos.'
      )
    )
    manageErrorEl = createEl(doc, 'p', 'kolnd-organizer__form-error')
    manageErrorEl.dataset.role = 'manage-error'
    manageErrorEl.hidden = true
    manageErrorEl.setAttribute('role', 'alert')
    manageSectionsHost = createEl(doc, 'div', 'kolnd-organizer__manage-sections')
    content.append(manageErrorEl, manageSectionsHost)
    const modal = openModal({
      title: 'Frentes e marcos',
      className: 'kolnd-organizer__manage-modal',
      content,
      actions: [{ key: 'close', label: 'Fechar', variant: 'secondary', cancel: true }],
      onClose: () => {
        if (manageModal === modal) {
          manageModal = null
          manageSectionsHost = null
          manageErrorEl = null
          manageUi = createManageUi()
        }
      }
    })
    manageModal = modal
    renderManageContent()
    return modal
  }

  function renderManageContent() {
    if (!manageSectionsHost || !manageErrorEl || !state.snapshot) return
    manageErrorEl.textContent = manageUi.error ?? ''
    manageErrorEl.hidden = !manageUi.error
    manageErrorEl.setAttribute('role', 'alert')
    manageSectionsHost.replaceChildren()

    const snapshot = state.snapshot
    const frentes = snapshot.frentes
    const marcos = snapshot.marcos

    // ── Frentes ──
    const frentesSection = createEl(doc, 'section', 'kolnd-organizer__manage-section')
    const frentesTitle = createEl(doc, 'h3', 'kolnd-organizer__manage-title', 'Frentes')
    frentesSection.append(frentesTitle)
    const frentesList = createEl(doc, 'ul', 'kolnd-organizer__manage-list')
    frentesList.setAttribute('aria-label', 'Frentes cadastradas')
    for (const frente of frentes) {
      const item = createEl(doc, 'li', 'kolnd-organizer__manage-item')
      item.dataset.frenteId = frente.id
      if (manageUi.editingFrenteId === frente.id) {
        const row = createEl(doc, 'div', 'kolnd-organizer__manage-row')
        const nameInput = createInput(doc, {
          field: `manage-frente-nome-${frente.id}`,
          value: frente.nome,
          maxLength: ORGANIZER_LIMITS.nomeFrente,
          ariaLabel: `Nome da frente ${frente.nome}`
        })
        const kindSelect = createSelect(doc, {
          field: `manage-frente-kind-${frente.id}`,
          ariaLabel: `Tipo da frente ${frente.nome}`,
          options: Object.keys(FRENTE_KIND_LABELS).map((kind) => ({
            value: kind,
            label: FRENTE_KIND_LABELS[kind]
          })),
          value: frente.kind
        })
        const save = makeButton(doc, {
          label: 'Salvar',
          variant: 'primary',
          ariaLabel: `Salvar frente ${frente.nome}`,
          onClick: () => {
            const nome = nameInput.value.trim()
            if (!nome) {
              manageUi.error = 'Informe o nome da frente.'
              renderManageContent()
              return
            }
            const kind = isFrenteKind(kindSelect.value) ? kindSelect.value : frente.kind
            void runManageAction(async () => {
              const updated = await call(ORGANIZER_COMMANDS.updateFrente, {
                payload: { id: frente.id, patch: { nome, kind } }
              })
              updateSnapshotEntities((snap) => ({
                ...snap,
                frentes: snap.frentes.map((entry) => (entry.id === frente.id ? updated : entry))
              }))
              manageUi.editingFrenteId = null
              notify('success', `Frente "${updated.nome}" salva.`)
            })
          }
        })
        const cancel = makeButton(doc, {
          label: 'Cancelar',
          variant: 'ghost',
          ariaLabel: `Cancelar edição da frente ${frente.nome}`,
          onClick: () => {
            manageUi.editingFrenteId = null
            renderManageContent()
          }
        })
        row.append(nameInput, kindSelect, save, cancel)
        item.append(row)
      } else {
        const row = createEl(
          doc,
          'div',
          'kolnd-organizer__manage-row kolnd-organizer__manage-row--between'
        )
        const info = createEl(doc, 'div', 'kolnd-organizer__manage-info')
        info.append(createEl(doc, 'span', 'kolnd-organizer__manage-name', frente.nome))
        info.append(
          createEl(
            doc,
            'span',
            'kolnd-organizer__badge kolnd-organizer__badge--neutral',
            FRENTE_KIND_LABELS[frente.kind] ?? frente.kind
          )
        )
        if (!frente.ativa) {
          info.append(
            createEl(
              doc,
              'span',
              'kolnd-organizer__badge kolnd-organizer__badge--warning',
              'Inativa'
            )
          )
        }
        const controls = createEl(doc, 'div', 'kolnd-organizer__manage-controls')
        const edit = makeButton(doc, {
          label: 'Editar',
          variant: 'ghost',
          ariaLabel: `Editar frente ${frente.nome}`,
          onClick: () => {
            manageUi.editingFrenteId = frente.id
            renderManageContent()
          }
        })
        const toggle = makeButton(doc, {
          label: frente.ativa ? 'Desativar' : 'Ativar',
          variant: 'ghost',
          ariaLabel: `${frente.ativa ? 'Desativar' : 'Ativar'} frente ${frente.nome}`,
          onClick: () => {
            void runManageAction(async () => {
              const updated = await call(ORGANIZER_COMMANDS.updateFrente, {
                payload: { id: frente.id, patch: { ativa: !frente.ativa } }
              })
              updateSnapshotEntities((snap) => ({
                ...snap,
                frentes: snap.frentes.map((entry) => (entry.id === frente.id ? updated : entry))
              }))
              notify('success', `Frente "${updated.nome}" salva.`)
            })
          }
        })
        controls.append(edit, toggle)
        if (manageUi.confirmFrenteId === frente.id) {
          const confirm = makeButton(doc, {
            label: 'Confirmar',
            variant: 'danger',
            ariaLabel: `Confirmar remoção da frente ${frente.nome}`,
            onClick: () => {
              void runManageAction(async () => {
                await call(ORGANIZER_COMMANDS.removeFrente, {
                  payload: { id: frente.id, confirmado: true }
                })
                updateSnapshotEntities((snap) => ({
                  ...snap,
                  frentes: snap.frentes.filter((entry) => entry.id !== frente.id)
                }))
                manageUi.confirmFrenteId = null
                notify('success', `Frente "${frente.nome}" removida.`)
              })
            }
          })
          const cancel = makeButton(doc, {
            label: 'Cancelar',
            variant: 'ghost',
            ariaLabel: `Cancelar remoção da frente ${frente.nome}`,
            onClick: () => {
              manageUi.confirmFrenteId = null
              renderManageContent()
            }
          })
          controls.append(confirm, cancel)
        } else {
          const remove = makeButton(doc, {
            label: 'Remover',
            variant: 'subtle-danger',
            ariaLabel: `Remover frente ${frente.nome}`,
            onClick: () => {
              manageUi.confirmFrenteId = frente.id
              renderManageContent()
            }
          })
          controls.append(remove)
        }
        row.append(info, controls)
        item.append(row)
      }
      frentesList.append(item)
    }
    frentesSection.append(frentesList)

    const newFrenteForm = createEl(doc, 'div', 'kolnd-organizer__manage-row')
    const newFrenteName = createInput(doc, {
      field: 'new-frente-nome',
      placeholder: 'Nome da frente',
      maxLength: ORGANIZER_LIMITS.nomeFrente,
      ariaLabel: 'Nova frente'
    })
    const newFrenteKind = createSelect(doc, {
      field: 'new-frente-kind',
      ariaLabel: 'Tipo da nova frente',
      options: Object.keys(FRENTE_KIND_LABELS).map((kind) => ({
        value: kind,
        label: FRENTE_KIND_LABELS[kind]
      })),
      value: 'trabalho'
    })
    const addFrente = makeButton(doc, {
      label: 'Adicionar',
      variant: 'secondary',
      ariaLabel: 'Adicionar frente',
      onClick: () => {
        const nome = newFrenteName.value.trim()
        if (!nome) {
          manageUi.error = 'Informe o nome da frente.'
          renderManageContent()
          return
        }
        const kind = isFrenteKind(newFrenteKind.value) ? newFrenteKind.value : 'trabalho'
        void runManageAction(async () => {
          const criada = await call(ORGANIZER_COMMANDS.createFrente, {
            payload: { nome, kind, ativa: true }
          })
          updateSnapshotEntities((snap) => ({
            ...snap,
            frentes: [...snap.frentes, criada]
          }))
          notify('success', `Frente "${criada.nome}" criada.`)
        })
      }
    })
    newFrenteForm.append(newFrenteName, newFrenteKind, addFrente)
    frentesSection.append(newFrenteForm)
    manageSectionsHost.append(frentesSection)

    // ── Marcos ──
    const marcosSection = createEl(doc, 'section', 'kolnd-organizer__manage-section')
    marcosSection.append(createEl(doc, 'h3', 'kolnd-organizer__manage-title', 'Marcos'))
    if (marcos.length === 0) {
      marcosSection.append(
        createEl(doc, 'p', 'kolnd-organizer__manage-empty', 'Nenhum marco cadastrado.')
      )
    } else {
      const marcosList = createEl(doc, 'ul', 'kolnd-organizer__manage-list')
      marcosList.setAttribute('aria-label', 'Marcos cadastrados')
      for (const marco of marcos) {
        const frente = frentes.find((entry) => entry.id === marco.frenteId)
        const item = createEl(doc, 'li', 'kolnd-organizer__manage-item')
        item.dataset.milestoneId = marco.id
        if (manageUi.editingMarcoId === marco.id) {
          const row = createEl(doc, 'div', 'kolnd-organizer__manage-row')
          const titleInput = createInput(doc, {
            field: `manage-marco-titulo-${marco.id}`,
            value: marco.titulo,
            maxLength: ORGANIZER_LIMITS.titulo,
            ariaLabel: `Título do marco ${marco.titulo}`
          })
          const statusSelect = createSelect(doc, {
            field: `manage-marco-status-${marco.id}`,
            ariaLabel: `Status do marco ${marco.titulo}`,
            options: Object.keys(MILESTONE_STATUS_LABELS).map((status) => ({
              value: status,
              label: MILESTONE_STATUS_LABELS[status]
            })),
            value: marco.status
          })
          const dateInput = createInput(doc, {
            field: `manage-marco-alvo-${marco.id}`,
            type: 'date',
            value: marco.alvoEm ?? '',
            ariaLabel: `Data-alvo do marco ${marco.titulo}`
          })
          const save = makeButton(doc, {
            label: 'Salvar',
            variant: 'primary',
            ariaLabel: `Salvar marco ${marco.titulo}`,
            onClick: () => {
              const titulo = titleInput.value.trim()
              if (!titulo) {
                manageUi.error = 'Informe o título do marco.'
                renderManageContent()
                return
              }
              const status = isMilestoneStatus(statusSelect.value)
                ? statusSelect.value
                : marco.status
              const alvoEm = dateInput.value || null
              void runManageAction(async () => {
                const updated = await call(ORGANIZER_COMMANDS.updateMilestone, {
                  payload: {
                    id: marco.id,
                    patch: { titulo, status, alvoEm },
                    confirmado: status === 'congelado' ? true : undefined
                  }
                })
                updateSnapshotEntities((snap) => ({
                  ...snap,
                  marcos: snap.marcos.map((entry) => (entry.id === marco.id ? updated : entry))
                }))
                manageUi.editingMarcoId = null
                notify('success', `Marco "${updated.titulo}" salvo.`)
              })
            }
          })
          const cancel = makeButton(doc, {
            label: 'Cancelar',
            variant: 'ghost',
            ariaLabel: `Cancelar edição do marco ${marco.titulo}`,
            onClick: () => {
              manageUi.editingMarcoId = null
              renderManageContent()
            }
          })
          row.append(titleInput, statusSelect, dateInput, save, cancel)
          item.append(row)
        } else {
          const row = createEl(
            doc,
            'div',
            'kolnd-organizer__manage-row kolnd-organizer__manage-row--between'
          )
          const info = createEl(doc, 'div', 'kolnd-organizer__manage-info')
          info.append(createEl(doc, 'span', 'kolnd-organizer__manage-name', marco.titulo))
          info.append(
            createEl(
              doc,
              'span',
              'kolnd-organizer__badge kolnd-organizer__badge--neutral',
              frente?.nome ?? 'Frente removida'
            )
          )
          info.append(
            createEl(
              doc,
              'span',
              `kolnd-organizer__badge kolnd-organizer__badge--${
                marco.status === 'concluido' ? 'success' : 'neutral'
              }`,
              MILESTONE_STATUS_LABELS[marco.status] ?? marco.status
            )
          )
          if (marco.alvoEm) {
            info.append(
              createEl(doc, 'span', 'kolnd-organizer__card-milestone', formatDateBr(marco.alvoEm))
            )
          }
          const controls = createEl(doc, 'div', 'kolnd-organizer__manage-controls')
          const edit = makeButton(doc, {
            label: 'Editar',
            variant: 'ghost',
            ariaLabel: `Editar marco ${marco.titulo}`,
            onClick: () => {
              manageUi.editingMarcoId = marco.id
              renderManageContent()
            }
          })
          controls.append(edit)
          if (manageUi.confirmMarcoId === marco.id) {
            const confirm = makeButton(doc, {
              label: 'Confirmar',
              variant: 'danger',
              ariaLabel: `Confirmar remoção do marco ${marco.titulo}`,
              onClick: () => {
                void runManageAction(async () => {
                  await call(ORGANIZER_COMMANDS.removeMilestone, {
                    payload: { id: marco.id, confirmado: true }
                  })
                  updateSnapshotEntities((snap) => ({
                    ...snap,
                    marcos: snap.marcos.filter((entry) => entry.id !== marco.id)
                  }))
                  manageUi.confirmMarcoId = null
                  notify('success', `Marco "${marco.titulo}" removido.`)
                })
              }
            })
            const cancel = makeButton(doc, {
              label: 'Cancelar',
              variant: 'ghost',
              ariaLabel: `Cancelar remoção do marco ${marco.titulo}`,
              onClick: () => {
                manageUi.confirmMarcoId = null
                renderManageContent()
              }
            })
            controls.append(confirm, cancel)
          } else {
            const remove = makeButton(doc, {
              label: 'Remover',
              variant: 'subtle-danger',
              ariaLabel: `Remover marco ${marco.titulo}`,
              onClick: () => {
                manageUi.confirmMarcoId = marco.id
                renderManageContent()
              }
            })
            controls.append(remove)
          }
          row.append(info, controls)
          item.append(row)
        }
        marcosList.append(item)
      }
      marcosSection.append(marcosList)
    }

    const newMarcoForm = createEl(doc, 'div', 'kolnd-organizer__manage-row')
    const newMarcoFrente = createSelect(doc, {
      field: 'new-marco-frente',
      ariaLabel: 'Frente do novo marco',
      options: frentes.map((frente) => ({ value: frente.id, label: frente.nome })),
      value: frentes[0]?.id ?? ''
    })
    const newMarcoTitle = createInput(doc, {
      field: 'new-marco-titulo',
      placeholder: 'Título do marco',
      maxLength: ORGANIZER_LIMITS.titulo,
      ariaLabel: 'Novo marco'
    })
    const newMarcoDate = createInput(doc, {
      field: 'new-marco-alvo',
      type: 'date',
      ariaLabel: 'Data-alvo do novo marco'
    })
    const addMarco = makeButton(doc, {
      label: 'Adicionar',
      variant: 'secondary',
      ariaLabel: 'Adicionar marco',
      disabled: frentes.length === 0,
      onClick: () => {
        const titulo = newMarcoTitle.value.trim()
        if (!titulo) {
          manageUi.error = 'Informe o título do marco.'
          renderManageContent()
          return
        }
        if (!newMarcoFrente.value) {
          manageUi.error = 'Escolha uma frente para o marco.'
          renderManageContent()
          return
        }
        void runManageAction(async () => {
          const criado = await call(ORGANIZER_COMMANDS.createMilestone, {
            payload: {
              frenteId: newMarcoFrente.value,
              titulo,
              alvoEm: newMarcoDate.value || null
            }
          })
          updateSnapshotEntities((snap) => ({
            ...snap,
            marcos: [...snap.marcos, criado]
          }))
          notify('success', `Marco "${criado.titulo}" criado.`)
        })
      }
    })
    newMarcoForm.append(newMarcoFrente, newMarcoTitle, newMarcoDate, addMarco)
    marcosSection.append(newMarcoForm)
    manageSectionsHost.append(marcosSection)
  }

  // ── Aba Plano do dia ────────────────────────────────────────────────────

  function setPlanDate(value) {
    state.planDate = isOrganizerDate(value) ? value : today
    syncPlanDraftFromSnapshot()
    state.planFeedback = { kind: 'status', text: '' }
    renderPlanPanel()
  }

  function addPlanBlock(refs, feedback) {
    const titulo = refs.titulo.value.trim()
    const inicio = refs.inicio.value.trim()
    const fim = refs.fim.value.trim()
    const tipo = refs.tipo.value
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/
    const fail = (message) => {
      state.planFeedback = { kind: 'error', text: message }
      setFeedback(feedback, 'error', message)
    }
    if (!titulo || titulo.length > ORGANIZER_LIMITS.titulo) {
      fail('Informe um título para o bloco.')
      return
    }
    if (!timePattern.test(inicio) || !timePattern.test(fim) || inicio >= fim) {
      fail('Horário inválido: use HH:MM com início antes do fim.')
      return
    }
    if (!isTimeBlockKind(tipo)) {
      fail('Tipo de bloco inválido.')
      return
    }
    const id = `bloco-${Date.now().toString(36)}-${state.planBlocks.length + 1}`
    state.planBlocks.push({
      id,
      data: state.planDate,
      inicio,
      fim,
      tipo,
      titulo,
      taskId: refs.task.value || null,
      frenteId: refs.frente.value || null
    })
    state.planFeedback = { kind: 'status', text: '' }
    renderPlanPanel()
  }

  async function savePlan(existingPlan) {
    const plan = {
      data: state.planDate,
      blocos: state.planBlocks.map((block) => ({ ...block })),
      mitTaskId: state.planMitTaskId || null,
      criadoEm: existingPlan?.criadoEm ?? '',
      atualizadoEm: existingPlan?.atualizadoEm ?? ''
    }
    const normalized = normalizeOrganizerPlan(plan)
    if (!normalized) {
      state.planFeedback = { kind: 'error', text: planFeedbackMessage(false) }
      renderPlanPanel()
      return
    }
    try {
      const saved = await call(ORGANIZER_COMMANDS.savePlan, { payload: { plano: normalized } })
      if (state.destroyed) return
      state.planBlocks = saved.blocos.map((block) => ({ ...block }))
      state.planBlocksDate = state.planDate
      state.planMitTaskId = saved.mitTaskId ?? ''
      if (state.snapshot) {
        state.snapshot = normalizeOrganizerState({
          ...state.snapshot,
          planos: [...state.snapshot.planos.filter((item) => item.data !== saved.data), saved]
        })
      }
      state.planFeedback = { kind: 'status', text: planFeedbackMessage(true) }
      renderPlanPanel()
      renderBoard()
    } catch (error) {
      state.planFeedback = { kind: 'error', text: errorMessage(error) }
      renderPlanPanel()
    }
  }

  function renderPlanPanel() {
    if (!planHost) return
    planHost.replaceChildren()
    const snapshot = state.snapshot
    const existingPlan = snapshot?.planos.find((item) => item.data === state.planDate) ?? null
    const wrapper = createEl(doc, 'div', 'kolnd-organizer__panel-inner')

    const dateInput = createInput(doc, {
      field: 'plan-date',
      type: 'date',
      value: state.planDate,
      ariaLabel: 'Data do plano'
    })
    dateInput.addEventListener('change', () => setPlanDate(dateInput.value))
    const headerRow = createEl(doc, 'div', 'kolnd-organizer__panel-row')
    headerRow.append(
      createField(doc, {
        id: `${idPrefix}-plan-date`,
        label: 'Data do plano',
        control: dateInput
      })
    )
    const mitSelect = createSelect(doc, {
      field: 'plan-mit',
      ariaLabel: 'Tarefa mais importante do dia (MIT)',
      options: [
        { value: '', label: 'Sem MIT' },
        ...(snapshot?.tarefas ?? []).map((task) => ({
          value: task.id,
          label: `${task.titulo} (${listLabel(task.lista)})`
        }))
      ],
      value: state.planMitTaskId
    })
    mitSelect.addEventListener('change', () => {
      state.planMitTaskId = mitSelect.value
    })
    headerRow.append(
      createField(doc, {
        id: `${idPrefix}-plan-mit`,
        label: 'MIT (tarefa mais importante do dia)',
        control: mitSelect
      })
    )
    wrapper.append(headerRow)

    wrapper.append(createEl(doc, 'h2', 'kolnd-organizer__panel-title', 'Blocos do dia'))
    if (state.planBlocks.length === 0) {
      wrapper.append(
        createEl(doc, 'p', 'kolnd-organizer__manage-empty', 'Nenhum bloco adicionado.')
      )
    } else {
      const list = createEl(doc, 'ul', 'kolnd-organizer__plan-blocks')
      list.setAttribute('aria-label', 'Blocos do plano')
      state.planBlocks.forEach((block, index) => {
        const item = createEl(doc, 'li', 'kolnd-organizer__plan-block')
        item.dataset.blockId = block.id
        const task = snapshot?.tarefas.find((entry) => entry.id === block.taskId)
        const frente = snapshot?.frentes.find((entry) => entry.id === block.frenteId)
        const details = [
          `${block.inicio}–${block.fim}`,
          block.titulo,
          TIME_BLOCK_KIND_LABELS[block.tipo] ?? block.tipo
        ]
        if (task) details.push(`Tarefa: ${task.titulo}`)
        if (frente) details.push(`Frente: ${frente.nome}`)
        item.append(createEl(doc, 'span', 'kolnd-organizer__plan-block-text', details.join(' · ')))
        const remove = makeButton(doc, {
          label: 'Remover',
          variant: 'ghost',
          ariaLabel: `Remover bloco ${block.titulo}`,
          onClick: () => {
            state.planBlocks.splice(index, 1)
            renderPlanPanel()
          }
        })
        item.append(remove)
        list.append(item)
      })
      wrapper.append(list)
    }

    const feedback = createEl(doc, 'p', 'kolnd-organizer__feedback')
    feedback.dataset.role = 'plan-feedback'
    setFeedback(feedback, state.planFeedback.kind, state.planFeedback.text)

    const blockForm = createEl(doc, 'div', 'kolnd-organizer__plan-form')
    const tituloInput = createInput(doc, {
      field: 'block-titulo',
      placeholder: 'Título do bloco',
      maxLength: ORGANIZER_LIMITS.titulo,
      ariaLabel: 'Título do bloco'
    })
    const inicioInput = createInput(doc, {
      field: 'block-inicio',
      type: 'time',
      placeholder: 'HH:MM',
      ariaLabel: 'Início do bloco'
    })
    const fimInput = createInput(doc, {
      field: 'block-fim',
      type: 'time',
      placeholder: 'HH:MM',
      ariaLabel: 'Fim do bloco'
    })
    const tipoSelect = createSelect(doc, {
      field: 'block-tipo',
      ariaLabel: 'Tipo do bloco',
      options: Object.keys(TIME_BLOCK_KIND_LABELS).map((value) => ({
        value,
        label: TIME_BLOCK_KIND_LABELS[value]
      })),
      value: 'foco'
    })
    const taskSelect = createSelect(doc, {
      field: 'block-task',
      ariaLabel: 'Tarefa vinculada ao bloco',
      options: [
        { value: '', label: 'Sem tarefa' },
        ...(snapshot?.tarefas ?? []).map((task) => ({ value: task.id, label: task.titulo }))
      ],
      value: ''
    })
    const frenteSelect = createSelect(doc, {
      field: 'block-frente',
      ariaLabel: 'Frente vinculada ao bloco',
      options: [
        { value: '', label: 'Sem frente' },
        ...(snapshot?.frentes ?? []).map((frente) => ({ value: frente.id, label: frente.nome }))
      ],
      value: ''
    })
    const addBlock = makeButton(doc, {
      label: 'Adicionar bloco',
      variant: 'secondary',
      onClick: () =>
        addPlanBlock(
          {
            titulo: tituloInput,
            inicio: inicioInput,
            fim: fimInput,
            tipo: tipoSelect,
            task: taskSelect,
            frente: frenteSelect
          },
          feedback
        )
    })
    blockForm.append(
      tituloInput,
      inicioInput,
      fimInput,
      tipoSelect,
      taskSelect,
      frenteSelect,
      addBlock
    )
    wrapper.append(blockForm, feedback)

    const saveButton = makeButton(doc, {
      label: 'Salvar plano do dia',
      variant: 'primary',
      size: 'md',
      onClick: () => {
        void savePlan(existingPlan)
      }
    })
    wrapper.append(saveButton)
    planHost.append(wrapper)
  }

  // ── Aba Revisões ────────────────────────────────────────────────────────

  function renderReviewsPanel() {
    if (!dailyFormHost || !weeklyFormHost) return
    renderDailyForm()
    renderWeeklyForm()
  }

  function renderDailyForm() {
    dailyFormHost.replaceChildren()
    const snapshot = state.snapshot
    const existing =
      snapshot?.revisoesDiarias.find((review) => review.data === state.dailyDate) ?? null
    const form = createEl(doc, 'div', 'kolnd-organizer__panel-inner')
    form.append(createEl(doc, 'h2', 'kolnd-organizer__panel-title', 'Revisão diária'))
    const grid = createEl(doc, 'div', 'kolnd-organizer__grid')
    const dateInput = createInput(doc, {
      field: 'daily-date',
      type: 'date',
      value: state.dailyDate,
      ariaLabel: 'Data da revisão diária'
    })
    dateInput.addEventListener('change', () => {
      state.dailyDate = isOrganizerDate(dateInput.value) ? dateInput.value : today
      state.dailyFeedback = { kind: 'status', text: '' }
      renderDailyForm()
    })
    const planejadasInput = createInput(doc, {
      field: 'daily-planejadas',
      type: 'number',
      value: existing ? String(existing.planejadas) : '0',
      ariaLabel: 'Tarefas planejadas'
    })
    const concluidasInput = createInput(doc, {
      field: 'daily-concluidas',
      type: 'number',
      value: existing ? String(existing.concluidas) : '0',
      ariaLabel: 'Tarefas concluídas'
    })
    const gargalosInput = createInput(doc, {
      field: 'daily-gargalos',
      value: existing ? existing.gargalos.join(', ') : '',
      placeholder: 'separados por vírgula',
      ariaLabel: 'Gargalos'
    })
    const mitSelect = createSelect(doc, {
      field: 'daily-mit',
      ariaLabel: 'MIT do próximo dia',
      options: [
        { value: '', label: 'Sem MIT' },
        ...(snapshot?.tarefas ?? []).map((task) => ({ value: task.id, label: task.titulo }))
      ],
      value: existing?.mitProximoDiaTaskId ?? ''
    })
    const observacoesInput = createTextarea(doc, {
      field: 'daily-observacoes',
      value: existing?.observacoes ?? '',
      rows: 3,
      placeholder: 'Observações do dia',
      ariaLabel: 'Observações'
    })
    grid.append(
      createField(doc, { id: `${idPrefix}-daily-date`, label: 'Data', control: dateInput }),
      createField(doc, {
        id: `${idPrefix}-daily-planejadas`,
        label: 'Planejadas',
        control: planejadasInput
      }),
      createField(doc, {
        id: `${idPrefix}-daily-concluidas`,
        label: 'Concluídas',
        control: concluidasInput
      }),
      createField(doc, {
        id: `${idPrefix}-daily-mit`,
        label: 'MIT do próximo dia',
        control: mitSelect
      }),
      createField(doc, {
        id: `${idPrefix}-daily-gargalos`,
        label: 'Gargalos',
        control: gargalosInput
      })
    )
    form.append(grid)
    form.append(
      createField(doc, {
        id: `${idPrefix}-daily-observacoes`,
        label: 'Observações',
        control: observacoesInput
      })
    )
    const feedback = createEl(doc, 'p', 'kolnd-organizer__feedback')
    feedback.dataset.role = 'daily-feedback'
    setFeedback(feedback, state.dailyFeedback.kind, state.dailyFeedback.text)
    const saveButton = makeButton(doc, {
      label: 'Salvar revisão diária',
      variant: 'primary',
      size: 'md',
      onClick: () => {
        void saveDailyReview({
          planejadasInput,
          concluidasInput,
          gargalosInput,
          mitSelect,
          observacoesInput,
          feedback
        })
      }
    })
    form.append(feedback, saveButton)
    dailyFormHost.append(form)
  }

  async function saveDailyReview(refs) {
    const draft = {
      data: state.dailyDate,
      planejadas: parseCountValue(refs.planejadasInput.value),
      concluidas: parseCountValue(refs.concluidasInput.value),
      gargalos: parseGargalos(refs.gargalosInput.value),
      mitProximoDiaTaskId: refs.mitSelect.value || null,
      observacoes: refs.observacoesInput.value
    }
    const problema = validateDailyReviewDraft(draft)
    if (problema) {
      state.dailyFeedback = { kind: 'error', text: problema }
      setFeedback(refs.feedback, 'error', problema)
      return
    }
    try {
      const saved = await call(ORGANIZER_COMMANDS.saveDailyReview, {
        payload: { revisao: draft }
      })
      if (state.destroyed) return
      if (state.snapshot) {
        state.snapshot = normalizeOrganizerState({
          ...state.snapshot,
          revisoesDiarias: [
            ...state.snapshot.revisoesDiarias.filter((item) => item.data !== saved.data),
            saved
          ]
        })
      }
      state.dailyFeedback = { kind: 'status', text: 'Revisão diária salva.' }
      setFeedback(refs.feedback, 'status', state.dailyFeedback.text)
    } catch (error) {
      state.dailyFeedback = { kind: 'error', text: errorMessage(error) }
      setFeedback(refs.feedback, 'error', state.dailyFeedback.text)
    }
  }

  function weeklyRowsFor(existing, snapshot) {
    const suggested = buildWeeklySuggestions(snapshot)
    const byFrente = new Map((existing?.porFrente ?? []).map((row) => [row.frenteId, row]))
    return suggested.map((row) => byFrente.get(row.frenteId) ?? row)
  }

  function renderWeeklyForm() {
    weeklyFormHost.replaceChildren()
    const snapshot = state.snapshot
    userWeeklyRefs = { rows: [], stale: [] }
    const existing =
      snapshot?.revisoesSemanais.find((review) => review.semanaInicio === state.weeklyDate) ?? null
    const form = createEl(doc, 'div', 'kolnd-organizer__panel-inner')
    form.append(createEl(doc, 'h2', 'kolnd-organizer__panel-title', 'Revisão semanal'))
    const dateInput = createInput(doc, {
      field: 'weekly-date',
      type: 'date',
      value: state.weeklyDate,
      ariaLabel: 'Início da semana'
    })
    dateInput.addEventListener('change', () => {
      state.weeklyDate = isOrganizerDate(dateInput.value) ? dateInput.value : today
      state.weeklyFeedback = { kind: 'status', text: '' }
      renderWeeklyForm()
    })
    form.append(
      createField(doc, {
        id: `${idPrefix}-weekly-date`,
        label: 'Início da semana',
        control: dateInput
      })
    )

    const rows = weeklyRowsFor(existing, snapshot)
    const rowsHost = createEl(doc, 'div', 'kolnd-organizer__weekly-rows')
    for (const row of rows) {
      const frente = snapshot?.frentes.find((entry) => entry.id === row.frenteId)
      const rowEl = createEl(doc, 'div', 'kolnd-organizer__weekly-row')
      rowEl.append(
        createEl(doc, 'span', 'kolnd-organizer__manage-name', frente?.nome ?? row.frenteId)
      )
      const metrics = {}
      for (const [key, label] of [
        ['concluidas', 'Concluídas'],
        ['abertas', 'Abertas'],
        ['marcosAbertos', 'Marcos abertos']
      ]) {
        const input = createInput(doc, {
          field: `weekly-${key}-${row.frenteId}`,
          type: 'number',
          value: String(row[key] ?? 0),
          ariaLabel: `${label} da frente ${frente?.nome ?? row.frenteId}`
        })
        metrics[key] = input
        rowEl.append(
          createField(doc, {
            id: `${idPrefix}-weekly-${key}-${row.frenteId}`,
            label,
            control: input
          })
        )
      }
      rowsHost.append(rowEl)
      userWeeklyRefs.rows.push({ frenteId: row.frenteId, metrics })
    }
    form.append(rowsHost)

    const stale = collectStaleTasks(snapshot, Date.now())
    const staleHost = createEl(doc, 'div', 'kolnd-organizer__weekly-stale')
    staleHost.append(createEl(doc, 'h3', 'kolnd-organizer__manage-title', 'Tarefas paradas'))
    if (stale.length === 0) {
      staleHost.append(
        createEl(
          doc,
          'p',
          'kolnd-organizer__manage-empty',
          'Nenhuma tarefa parada há mais de 7 dias.'
        )
      )
    } else {
      const existingDecisions = new Map(
        (existing?.tarefasTravadas ?? []).map((item) => [item.taskId, item.decisao])
      )
      for (const item of stale) {
        const rowEl = createEl(doc, 'div', 'kolnd-organizer__weekly-stale-row')
        rowEl.append(
          createEl(
            doc,
            'span',
            'kolnd-organizer__manage-name',
            `${item.titulo} · ${item.diasParada} dia(s)`
          )
        )
        const decisionSelect = createSelect(doc, {
          field: `weekly-decisao-${item.taskId}`,
          ariaLabel: `Decisão para ${item.titulo}`,
          options: [
            { value: '', label: 'Sem decisão' },
            ...Object.keys(STALE_DECISION_LABELS).map((value) => ({
              value,
              label: STALE_DECISION_LABELS[value]
            }))
          ],
          value: existingDecisions.get(item.taskId) ?? ''
        })
        rowEl.append(decisionSelect)
        staleHost.append(rowEl)
        userWeeklyRefs.stale.push({ ...item, decisionSelect })
      }
    }
    form.append(staleHost)

    const feedback = createEl(doc, 'p', 'kolnd-organizer__feedback')
    feedback.dataset.role = 'weekly-feedback'
    setFeedback(feedback, state.weeklyFeedback.kind, state.weeklyFeedback.text)
    const saveButton = makeButton(doc, {
      label: 'Salvar revisão semanal',
      variant: 'primary',
      size: 'md',
      onClick: () => {
        void saveWeeklyReview(feedback)
      }
    })
    form.append(feedback, saveButton)
    weeklyFormHost.append(form)
  }

  let userWeeklyRefs = { rows: [], stale: [] }

  async function saveWeeklyReview(feedback) {
    const draft = {
      semanaInicio: state.weeklyDate,
      porFrente: userWeeklyRefs.rows.map((row) => ({
        frenteId: row.frenteId,
        concluidas: parseCountValue(row.metrics.concluidas.value),
        abertas: parseCountValue(row.metrics.abertas.value),
        marcosAbertos: parseCountValue(row.metrics.marcosAbertos.value)
      })),
      tarefasTravadas: userWeeklyRefs.stale.map((item) => ({
        taskId: item.taskId,
        diasParada: item.diasParada,
        decisao: item.decisionSelect.value || null
      }))
    }
    const problema = validateWeeklyReviewDraft(draft)
    if (problema) {
      state.weeklyFeedback = { kind: 'error', text: problema }
      setFeedback(feedback, 'error', problema)
      return
    }
    try {
      const saved = await call(ORGANIZER_COMMANDS.saveWeeklyReview, {
        payload: { revisao: draft }
      })
      if (state.destroyed) return
      if (state.snapshot) {
        state.snapshot = normalizeOrganizerState({
          ...state.snapshot,
          revisoesSemanais: [
            ...state.snapshot.revisoesSemanais.filter(
              (item) => item.semanaInicio !== saved.semanaInicio
            ),
            saved
          ]
        })
      }
      state.weeklyFeedback = { kind: 'status', text: 'Revisão semanal salva.' }
      setFeedback(feedback, 'status', state.weeklyFeedback.text)
    } catch (error) {
      state.weeklyFeedback = { kind: 'error', text: errorMessage(error) }
      setFeedback(feedback, 'error', state.weeklyFeedback.text)
    }
  }

  // ── Estrutura/anéis da tela ─────────────────────────────────────────────

  const root = createEl(doc, 'section', ORGANIZER_CLASS)
  root.setAttribute('aria-labelledby', `${idPrefix}-title`)

  const header = createEl(doc, 'header', 'kolnd-organizer__header')
  const headingWrap = createEl(doc, 'div', 'kolnd-organizer__heading')
  const titleEl = createEl(
    doc,
    'h1',
    'kolnd-organizer__title',
    options.title ?? ORGANIZER_TEXTS.title
  )
  titleEl.id = `${idPrefix}-title`
  headingWrap.append(
    titleEl,
    createEl(doc, 'p', 'kolnd-organizer__subtitle', ORGANIZER_TEXTS.subtitle)
  )
  const headerActions = createEl(doc, 'div', 'kolnd-organizer__header-actions')
  const manageButton = makeButton(doc, {
    label: ORGANIZER_TEXTS.manage,
    variant: 'secondary',
    size: 'md',
    onClick: () => openManageModal()
  })
  const newTaskGroup = makeButton(doc, {
    label: ORGANIZER_TEXTS.newTask,
    variant: 'primary',
    size: 'md',
    onClick: () => openTaskModal({ listaInicial: 'backlog' })
  })
  newTaskButton = newTaskGroup.button
  headerActions.append(manageButton, newTaskGroup)
  header.append(headingWrap, headerActions)
  root.append(header)

  const tabsBar = createEl(doc, 'div', 'kolnd-organizer__tabs')
  tabsBar.setAttribute('role', 'tablist')
  tabsBar.setAttribute('aria-label', 'Seções do Organizador')
  const tabButtons = new Map()
  for (const tab of ORGANIZER_TABS) {
    const tabButton = createEl(doc, 'button', 'kolnd-organizer__tab', tab.label)
    tabButton.type = 'button'
    tabButton.id = `${idPrefix}-tab-${tab.id}`
    tabButton.dataset.organizerTab = tab.id
    tabButton.setAttribute('role', 'tab')
    tabButton.setAttribute('aria-controls', `${idPrefix}-panel-${tab.id}`)
    tabButton.addEventListener('click', () => selectTab(tab.id))
    tabButtons.set(tab.id, tabButton)
    tabsBar.append(tabButton)
  }
  root.append(tabsBar)

  const panelsHost = createEl(doc, 'div', 'kolnd-organizer__panels')
  const boardPanel = createEl(doc, 'div', 'kolnd-organizer__panel')
  boardPanel.id = `${idPrefix}-panel-board`
  boardPanel.setAttribute('role', 'tabpanel')
  boardPanel.setAttribute('aria-labelledby', `${idPrefix}-tab-board`)
  boardPanel.dataset.organizerPanel = 'board'

  noticeHost = createEl(doc, 'div', 'kolnd-organizer__notice')
  boardPanel.append(noticeHost)

  const filterBar = createEl(doc, 'div', 'kolnd-organizer__filters')
  filterBar.setAttribute('role', 'search')
  filterBar.setAttribute('aria-label', 'Filtros do quadro')
  filterTextInput = createInput(doc, {
    field: 'filter-texto',
    placeholder: 'Título ou descrição',
    ariaLabel: 'Buscar tarefas'
  })
  filterTextInput.addEventListener('input', () => {
    state.filter = { ...state.filter, texto: filterTextInput.value }
    boardPanel.dataset.filterActive = String(hasActiveFilter(state.filter))
    renderBoard()
    syncFilterControls()
  })
  filterFrenteSelect = createSelect(doc, {
    field: 'filter-frente',
    ariaLabel: 'Filtrar por frente',
    options: [{ value: 'todas', label: 'Todas as frentes' }],
    value: 'todas'
  })
  filterFrenteSelect.addEventListener('change', () => {
    state.filter = { ...state.filter, frenteId: filterFrenteSelect.value }
    renderBoard()
    syncFilterControls()
  })
  filterPrioridadeSelect = createSelect(doc, {
    field: 'filter-prioridade',
    ariaLabel: 'Filtrar por prioridade',
    options: [
      { value: 'todas', label: 'Todas' },
      ...Object.keys(PRIORITY_LABELS).map((value) => ({
        value,
        label: PRIORITY_LABELS[value]
      }))
    ],
    value: 'todas'
  })
  filterPrioridadeSelect.addEventListener('change', () => {
    state.filter = { ...state.filter, prioridade: filterPrioridadeSelect.value }
    renderBoard()
    syncFilterControls()
  })
  clearFiltersButton = makeButton(doc, {
    label: 'Limpar filtros',
    variant: 'ghost',
    onClick: () => {
      state.filter = { ...EMPTY_KANBAN_FILTER }
      filterTextInput.value = ''
      renderBoard()
      syncFilterControls()
    }
  })
  clearFiltersButton.hidden = true
  filterBar.append(filterTextInput, filterFrenteSelect, filterPrioridadeSelect, clearFiltersButton)
  boardPanel.append(filterBar)

  boardHost = createEl(doc, 'div', 'kolnd-organizer__board')
  boardHost.setAttribute('role', 'region')
  boardHost.setAttribute('aria-label', 'Quadro Kanban do Organizador')
  boardPanel.append(boardHost)
  panelsHost.append(boardPanel)

  const planPanelEl = createEl(doc, 'div', 'kolnd-organizer__panel')
  planPanelEl.id = `${idPrefix}-panel-plan`
  planPanelEl.setAttribute('role', 'tabpanel')
  planPanelEl.setAttribute('aria-labelledby', `${idPrefix}-tab-plan`)
  planPanelEl.dataset.organizerPanel = 'plan'
  planPanelEl.hidden = true
  planHost = createEl(doc, 'div', 'kolnd-organizer__panel-host')
  planPanelEl.append(planHost)
  panelsHost.append(planPanelEl)

  const reviewsPanelEl = createEl(doc, 'div', 'kolnd-organizer__panel')
  reviewsPanelEl.id = `${idPrefix}-panel-reviews`
  reviewsPanelEl.setAttribute('role', 'tabpanel')
  reviewsPanelEl.setAttribute('aria-labelledby', `${idPrefix}-tab-reviews`)
  reviewsPanelEl.dataset.organizerPanel = 'reviews'
  reviewsPanelEl.hidden = true
  dailyFormHost = createEl(doc, 'div', 'kolnd-organizer__daily-host')
  weeklyFormHost = createEl(doc, 'div', 'kolnd-organizer__weekly-host')
  reviewsPanelEl.append(dailyFormHost, weeklyFormHost)
  panelsHost.append(reviewsPanelEl)
  root.append(panelsHost)

  statusRegion = createEl(doc, 'div', 'kolnd-organizer__sr-status')
  statusRegion.setAttribute('role', 'status')
  statusRegion.setAttribute('aria-live', 'polite')
  statusRegion.setAttribute('aria-atomic', 'true')
  root.append(statusRegion)

  const panelsById = {
    board: boardPanel,
    plan: planPanelEl,
    reviews: reviewsPanelEl
  }

  function selectTab(tabId) {
    if (state.destroyed) return false
    const id = typeof tabId === 'string' && ORGANIZER_TAB_IDS.includes(tabId) ? tabId : null
    if (!id) return false
    state.activeTab = id
    for (const tab of ORGANIZER_TABS) {
      const active = tab.id === id
      const button = tabButtons.get(tab.id)
      if (button) {
        button.setAttribute('aria-selected', active ? 'true' : 'false')
        button.classList.toggle('kolnd-organizer__tab--active', active)
        button.tabIndex = active ? 0 : -1
      }
      const panel = panelsById[tab.id]
      if (panel) panel.hidden = !active
    }
    if (id === 'plan') {
      if (state.planBlocksDate !== state.planDate) syncPlanDraftFromSnapshot()
      renderPlanPanel()
    } else if (id === 'reviews') {
      renderReviewsPanel()
    } else {
      renderBoard()
    }
    return true
  }

  function start() {
    if (state.destroyed) return Promise.resolve(null)
    if (!unlisten) {
      const handler = (event) => handleChangedEvent(event)
      if (typeof options.listenEvent === 'function') {
        let pending = null
        try {
          pending = options.listenEvent(ORGANIZER_EVENTS.changed, handler)
        } catch {
          pending = null
        }
        if (pending && typeof pending.then === 'function') {
          pending
            .then((fn) => {
              if (typeof fn !== 'function') return
              if (state.destroyed) {
                try {
                  fn()
                } catch {
                  // best-effort
                }
              } else {
                unlisten = fn
              }
            })
            .catch(() => {})
        } else if (typeof pending === 'function') {
          unlisten = pending
        }
      } else {
        unlisten = listenTauriEvent(win, ORGANIZER_EVENTS.changed, handler)
      }
    }
    return refresh()
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    if (typeof unlisten === 'function') {
      try {
        unlisten()
      } catch {
        // best-effort
      }
      unlisten = null
    }
    for (const modal of Array.from(ownedModals)) {
      try {
        modal.destroy()
      } catch {
        // best-effort
      }
    }
    ownedModals.clear()
    taskModal = null
    deleteModal = null
    manageModal = null
    if (activeError) {
      try {
        activeError.destroy()
      } catch {
        // best-effort
      }
      activeError = null
    }
    if (toastRegionOwn && toastRegion && typeof toastRegion.remove === 'function') {
      toastRegion.remove()
    }
    toastRegion = null
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  selectTab('board')
  syncFilterControls()
  renderBoard()

  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  return {
    getElement: () => root,
    start,
    refresh,
    reload: refresh,
    selectTab,
    getActiveTab: () => state.activeTab,
    getState: () => state,
    openTaskModal,
    openManageModal,
    destroy
  }
}
