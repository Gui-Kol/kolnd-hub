// Testes de fluxo do controlador do Organizador com fake DOM e invoke fake
// (sem DOM real): carregamento/erro/retry, quadro/filtros/abas, CRUD de
// tarefas/frentes/marcos, plano diário, revisões, evento `organizador:changed`
// e limpeza ao destruir.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  attachFakeTauri,
  createFakeDocument,
  createFakeEventBus,
  createFakeWindow,
  findAll,
  findButtonByText,
  flushPromises,
  textOf
} from '../../test/fakeDom.mjs'
import {
  defaultOrganizerState,
  isOrganizerList,
  moveTask,
  normalizeOrganizerDailyReview,
  normalizeOrganizerPlan,
  normalizeOrganizerState,
  normalizeOrganizerWeeklyReview
} from './organizadorModel.mjs'
import { createOrganizadorScreen } from './organizador.mjs'

const NOW = '2026-12-08T10:00:00.000Z'
const OLD = '2020-01-01T00:00:00.000Z'

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function ok(data) {
  return { success: true, data }
}

function fail(message, code = 'invalid_argument') {
  return { success: false, error: { code, message } }
}

function createServer(initial = defaultOrganizerState()) {
  let state = normalizeOrganizerState(initial)
  let seq = 0
  const calls = []
  const failures = new Map()

  function nextId(prefix) {
    seq += 1
    return `${prefix}-${seq}`
  }

  const commands = {
    organizador_get: () => ok(clone(state)),
    organizador_task_create: (args) => {
      const payload = args?.payload ?? {}
      const id = nextId('task')
      const lista = isOrganizerList(payload.lista) ? payload.lista : 'backlog'
      const ordem = state.tarefas.filter((task) => task.lista === lista).length
      const created = {
        id,
        titulo: payload.titulo,
        descricao: payload.descricao ?? '',
        lista,
        ordem,
        frenteId: payload.frenteId,
        prioridade: payload.prioridade ?? 'media',
        milestoneId: payload.milestoneId ?? null,
        prazoEm: payload.prazoEm ?? null,
        tags: payload.tags ?? [],
        origem: payload.origem ?? 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
      state = normalizeOrganizerState({ ...state, tarefas: [...state.tarefas, created] })
      return ok(clone(state.tarefas.find((task) => task.id === id)))
    },
    organizador_task_update: (args) => {
      const { id, patch = {}, versaoEsperada } = args?.payload ?? {}
      const current = state.tarefas.find((task) => task.id === id)
      if (!current) return fail('Tarefa não encontrada.')
      if (current.versao !== versaoEsperada) {
        return fail('A tarefa foi alterada por outra sessão. Recarregue e tente novamente.')
      }
      const updated = {
        ...current,
        ...patch,
        id,
        versao: current.versao + 1,
        atualizadaEm: NOW
      }
      state = normalizeOrganizerState({
        ...state,
        tarefas: state.tarefas.map((task) => (task.id === id ? updated : task))
      })
      return ok(clone(state.tarefas.find((task) => task.id === id)))
    },
    organizador_task_move: (args) => {
      const { id, lista, indice, versaoEsperada } = args?.payload ?? {}
      try {
        const tasks = moveTask(state.tarefas, id, lista, indice, versaoEsperada)
        state = normalizeOrganizerState({ ...state, tarefas: tasks })
        return ok(clone(state.tarefas.find((task) => task.id === id)))
      } catch (error) {
        return fail(error.message)
      }
    },
    organizador_task_remove: (args) => {
      const id = args?.payload?.id
      if (!state.tarefas.some((task) => task.id === id)) return fail('Tarefa não encontrada.')
      state = normalizeOrganizerState({
        ...state,
        tarefas: state.tarefas.filter((task) => task.id !== id)
      })
      return ok({ ok: true })
    },
    organizador_frente_create: (args) => {
      const payload = args?.payload ?? {}
      const id = nextId('frente')
      const created = {
        id,
        nome: payload.nome,
        kind: payload.kind ?? 'pessoal',
        ativa: payload.ativa ?? true,
        wipLimit: payload.wipLimit ?? null,
        cor: payload.cor ?? null
      }
      state = normalizeOrganizerState({ ...state, frentes: [...state.frentes, created] })
      return ok(clone(state.frentes.find((frente) => frente.id === id)))
    },
    organizador_frente_update: (args) => {
      const { id, patch = {} } = args?.payload ?? {}
      const current = state.frentes.find((frente) => frente.id === id)
      if (!current) return fail('Frente não encontrada.')
      const updated = { ...current }
      for (const key of ['nome', 'kind', 'ativa', 'wipLimit', 'cor']) {
        if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== undefined) {
          updated[key] = patch[key]
        }
      }
      state = normalizeOrganizerState({
        ...state,
        frentes: state.frentes.map((frente) => (frente.id === id ? updated : frente))
      })
      return ok(clone(state.frentes.find((frente) => frente.id === id)))
    },
    organizador_frente_remove: (args) => {
      const id = args?.payload?.id
      if (!state.frentes.some((frente) => frente.id === id)) return fail('Frente não encontrada.')
      if (state.tarefas.some((task) => task.frenteId === id)) {
        return fail('A frente ainda tem tarefas; mova-as antes de remover.')
      }
      if (state.marcos.some((marco) => marco.frenteId === id)) {
        return fail('A frente ainda tem marcos; remova-os antes de remover.')
      }
      state = normalizeOrganizerState({
        ...state,
        frentes: state.frentes.filter((frente) => frente.id !== id)
      })
      return ok({ ok: true })
    },
    organizador_milestone_create: (args) => {
      const payload = args?.payload ?? {}
      const id = nextId('marco')
      const created = {
        id,
        frenteId: payload.frenteId,
        titulo: payload.titulo,
        status: payload.status ?? 'aberto',
        alvoEm: payload.alvoEm ?? null,
        criadoEm: NOW,
        atualizadoEm: NOW
      }
      state = normalizeOrganizerState({ ...state, marcos: [...state.marcos, created] })
      return ok(clone(state.marcos.find((marco) => marco.id === id)))
    },
    organizador_milestone_update: (args) => {
      const { id, patch = {}, confirmado } = args?.payload ?? {}
      const current = state.marcos.find((marco) => marco.id === id)
      if (!current) return fail('Marco não encontrado.')
      if (patch.status === 'congelado' && current.status !== 'congelado' && confirmado !== true) {
        return fail('Congelar marco exige confirmação explícita.')
      }
      const updated = { ...current, ...patch, id, atualizadoEm: NOW }
      state = normalizeOrganizerState({
        ...state,
        marcos: state.marcos.map((marco) => (marco.id === id ? updated : marco))
      })
      return ok(clone(state.marcos.find((marco) => marco.id === id)))
    },
    organizador_milestone_remove: (args) => {
      const id = args?.payload?.id
      if (!state.marcos.some((marco) => marco.id === id)) return fail('Marco não encontrado.')
      state = normalizeOrganizerState({
        ...state,
        marcos: state.marcos.filter((marco) => marco.id !== id),
        tarefas: state.tarefas.map((task) =>
          task.milestoneId === id ? { ...task, milestoneId: null } : task
        )
      })
      return ok({ ok: true })
    },
    organizador_plan_save: (args) => {
      const normalized = normalizeOrganizerPlan(args?.payload?.plano)
      if (!normalized) return fail('Plano diário inválido.')
      const existing = state.planos.find((plan) => plan.data === normalized.data)
      const saved = {
        ...normalized,
        criadoEm: existing?.criadoEm ?? NOW,
        atualizadoEm: NOW
      }
      state = normalizeOrganizerState({
        ...state,
        planos: [...state.planos.filter((plan) => plan.data !== saved.data), saved]
      })
      return ok(clone(state.planos.find((plan) => plan.data === saved.data)))
    },
    organizador_review_daily_save: (args) => {
      const normalized = normalizeOrganizerDailyReview(args?.payload?.revisao)
      if (!normalized) return fail('Revisão diária inválida.')
      const existing = state.revisoesDiarias.find((review) => review.data === normalized.data)
      const saved = { ...normalized, criadoEm: existing?.criadoEm ?? NOW }
      state = normalizeOrganizerState({
        ...state,
        revisoesDiarias: [
          ...state.revisoesDiarias.filter((review) => review.data !== saved.data),
          saved
        ]
      })
      return ok(clone(state.revisoesDiarias.find((review) => review.data === saved.data)))
    },
    organizador_review_weekly_save: (args) => {
      const normalized = normalizeOrganizerWeeklyReview(args?.payload?.revisao)
      if (!normalized) return fail('Revisão semanal inválida.')
      const existing = state.revisoesSemanais.find(
        (review) => review.semanaInicio === normalized.semanaInicio
      )
      const saved = { ...normalized, criadoEm: existing?.criadoEm ?? NOW }
      state = normalizeOrganizerState({
        ...state,
        revisoesSemanais: [
          ...state.revisoesSemanais.filter((review) => review.semanaInicio !== saved.semanaInicio),
          saved
        ]
      })
      return ok(
        clone(state.revisoesSemanais.find((review) => review.semanaInicio === saved.semanaInicio))
      )
    }
  }

  async function invoke(command, args) {
    calls.push({ command, args: clone(args ?? null) })
    if (failures.has(command)) {
      const entry = failures.get(command)
      return typeof entry === 'function' ? entry(args, state) : entry
    }
    const handler = commands[command]
    if (!handler) return fail('Comando não implementado no teste.')
    return handler(args)
  }

  return {
    invoke,
    calls,
    get state() {
      return state
    },
    setState(next) {
      state = normalizeOrganizerState(next)
    },
    fail(command, response) {
      failures.set(command, response)
    },
    clearFail(command) {
      failures.delete(command)
    },
    callsOf(command) {
      return calls.filter((call) => call.command === command)
    }
  }
}

function setupScreen(options = {}) {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  const server = createServer(options.initial)
  attachFakeTauri(win, { invoke: server.invoke, bus })
  const screen = createOrganizadorScreen({
    doc,
    win,
    container: doc.body,
    today: options.today ?? '2026-12-08'
  })
  return { doc, win, bus, server, screen }
}

function field(doc, name) {
  return doc.querySelector(`[data-field="${name}"]`)
}

function byRole(doc, role) {
  return doc.querySelector(`[data-role="${role}"]`)
}

function byAria(doc, label) {
  return doc.querySelector(`[aria-label="${label}"]`)
}

function modalRoot(doc) {
  return doc.querySelector('.kolnd-modal')
}

async function startLoaded(setup) {
  await setup.screen.start()
  await flushPromises()
  return setup
}

test('carrega o estado, renderiza o quadro e aplica filtros e abas', async () => {
  const initial = {
    ...defaultOrganizerState(),
    tarefas: [
      {
        id: 'task-a',
        titulo: 'Relatório',
        descricao: 'Texto',
        lista: 'backlog',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'alta',
        milestoneId: 'marco-1',
        prazoEm: '2026-12-20',
        tags: ['Casa'],
        origem: 'absolem',
        versao: 1,
        movidaEm: OLD,
        criadaEm: NOW,
        atualizadaEm: NOW
      },
      {
        id: 'task-b',
        titulo: 'Outro',
        descricao: '',
        lista: 'pronto',
        ordem: 0,
        frenteId: 'frente-lazer',
        prioridade: 'baixa',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
    ],
    frentes: [
      {
        id: 'frente-trabalho',
        nome: 'Trabalho',
        kind: 'trabalho',
        ativa: true,
        wipLimit: null,
        cor: '#112233'
      },
      {
        id: 'frente-lazer',
        nome: 'Lazer',
        kind: 'lazer',
        ativa: true,
        wipLimit: null,
        cor: 'invalida'
      }
    ],
    marcos: [
      {
        id: 'marco-1',
        frenteId: 'frente-trabalho',
        titulo: 'Entrega',
        status: 'aberto',
        alvoEm: '2026-12-20',
        criadoEm: NOW,
        atualizadoEm: NOW
      }
    ]
  }
  const setup = setupScreen({ initial })
  const { doc, bus, server, screen } = setup
  const pending = screen.start()
  assert.match(textOf(doc.querySelector('.kolnd-organizer__loading')), /Carregando/)
  await pending
  await flushPromises()

  assert.equal(server.callsOf('organizador_get').length, 1)
  assert.equal(screen.getState().loading, false)
  assert.equal(screen.getElement().parentNode, doc.body)
  assert.equal(doc.querySelectorAll('[data-kanban-column]').length, 4)
  assert.equal(doc.querySelectorAll('[data-task-id]').length, 2)
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Relatório/)
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Absolem/)
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Parada há mais de 7 dias/)
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Marco: Entrega/)
  assert.equal(textOf(doc.querySelector('[data-kanban-count="backlog"]')), '1')

  const filterText = field(doc, 'filter-texto')
  filterText.value = 'relatório'
  filterText.dispatch('input')
  assert.equal(doc.querySelectorAll('[data-task-id]').length, 1)
  assert.equal(doc.querySelector('.kolnd-organizer__notice').children.length, 0)
  assert.equal(textOf(doc.querySelector('[data-kanban-count="backlog"]')), '1 de 1')
  assert.match(textOf(doc.querySelector('.kolnd-organizer__empty-hint')), /Ajuste os filtros/)
  const clear = findButtonByText(screen.getElement(), 'Limpar filtros')
  assert.ok(clear)
  clear.click()
  assert.equal(doc.querySelectorAll('[data-task-id]').length, 2)

  const filterFrente = field(doc, 'filter-frente')
  filterFrente.value = 'frente-lazer'
  filterFrente.dispatch('change')
  assert.equal(doc.querySelectorAll('[data-task-id]').length, 1)
  const filterPrioridade = field(doc, 'filter-prioridade')
  filterPrioridade.value = 'alta'
  filterPrioridade.dispatch('change')
  assert.equal(doc.querySelectorAll('[data-task-id]').length, 0)
  assert.match(textOf(doc.querySelector('.kolnd-organizer__empty-hint')), /Ajuste os filtros/)
  findButtonByText(screen.getElement(), 'Limpar filtros').click()

  const planTab = doc.querySelector('[data-organizer-tab="plan"]')
  planTab.click()
  assert.equal(screen.getActiveTab(), 'plan')
  assert.equal(planTab.getAttribute('aria-selected'), 'true')
  assert.ok(field(doc, 'plan-date'))
  const reviewsTab = doc.querySelector('[data-organizer-tab="reviews"]')
  reviewsTab.click()
  assert.equal(screen.getActiveTab(), 'reviews')
  assert.ok(field(doc, 'daily-date'))
  assert.ok(field(doc, 'weekly-date'))
  assert.equal(screen.selectTab('board'), true)
  assert.equal(screen.selectTab('inexistente'), false)

  const updated = {
    ...server.state,
    tarefas: [{ ...server.state.tarefas[0], titulo: 'Evento novo' }]
  }
  server.setState(updated)
  bus.emit('organizador:changed', clone(server.state))
  await flushPromises()
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Evento novo/)
  bus.emit('organizador:changed', { tarefas: 'quebrado' })
  assert.match(textOf(doc.querySelector('[data-task-id="task-a"]')), /Evento novo/)

  screen.destroy()
  assert.equal(doc.querySelector('.kolnd-organizer'), null)
  screen.destroy()
})

test('erro de carregamento mostra ErrorState e retry recupera', async () => {
  const setup = setupScreen()
  const { doc, server, screen } = setup
  server.fail('organizador_get', fail('Backend fora do ar.'))
  await screen.start()
  await flushPromises()
  const alert = doc.querySelector('.kolnd-error-state')
  assert.ok(alert)
  assert.match(textOf(alert), /Backend fora do ar\./)
  server.fail('organizador_get', ok({ tarefas: 'quebrado' }))
  assert.equal(await screen.refresh(), null)
  assert.match(textOf(doc.querySelector('.kolnd-error-state')), /dados inválidos/i)
  assert.equal(screen.openTaskModal() === null, true)
  assert.equal(screen.openManageModal() === null, true)
  server.clearFail('organizador_get')
  findButtonByText(doc.querySelector('.kolnd-error-state'), 'Tentar novamente').click()
  await flushPromises()
  assert.equal(doc.querySelector('.kolnd-error-state') === null, true)
  assert.ok(doc.querySelector('[data-kanban-column]'))
  screen.destroy()
})

test('sem invoke mostra erro de integração e sem frentes mostra aviso', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const screen = createOrganizadorScreen({ doc, win, container: doc.body, today: '2026-12-08' })
  await screen.start()
  await flushPromises()
  assert.match(textOf(doc.querySelector('.kolnd-error-state')), /indisponível/i)
  screen.destroy()

  const setup = setupScreen({
    initial: { ...defaultOrganizerState(), frentes: [] }
  })
  await startLoaded(setup)
  assert.match(textOf(setup.doc.querySelector('.kolnd-organizer__warning')), /Cadastre uma frente/)
  assert.equal(setup.doc.querySelector('[data-banner]')?.hidden, undefined)
  const newTask = findButtonByText(setup.screen.getElement(), 'Nova tarefa')
  assert.equal(newTask.disabled, true)
  findButtonByText(setup.screen.getElement(), 'Cadastrar frente').click()
  assert.ok(modalRoot(setup.doc))
  setup.screen.destroy()
})

test('cria, edita, move e exclui tarefas com validação e conflito', async () => {
  const setup = setupScreen()
  const { doc, server, screen } = await startLoaded(setup)

  // Criar com validação local.
  findButtonByText(screen.getElement(), 'Nova tarefa').click()
  const modal = modalRoot(doc)
  assert.ok(modal)
  findButtonByText(modal, 'Criar tarefa').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'task-form-error')), /Informe um título/)
  field(doc, 'task-titulo').value = 'Tarefa nova'
  field(doc, 'task-descricao').value = '  Detalhe  '
  field(doc, 'task-frente').value = 'frente-trabalho'
  field(doc, 'task-prioridade').value = 'alta'
  field(doc, 'task-lista').value = 'executando'
  field(doc, 'task-prazo').value = '2026-12-20'
  field(doc, 'task-tags').value = 'Casa, casa, Trabalho'
  findButtonByText(modal, 'Criar tarefa').click()
  await flushPromises()
  assert.equal(modalRoot(doc), null)
  assert.equal(server.callsOf('organizador_task_create').length, 1)
  const createPayload = server.callsOf('organizador_task_create')[0].args.payload
  assert.equal(createPayload.lista, 'executando')
  assert.deepEqual(createPayload.tags, ['Casa', 'Trabalho'])
  assert.equal(createPayload.origem, 'manual')
  const created = server.state.tarefas[0]
  assert.equal(created.titulo, 'Tarefa nova')
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /criada em Executando/)

  // Prazo inválido e cancelamento.
  findButtonByText(screen.getElement(), 'Nova tarefa').click()
  field(doc, 'task-titulo').value = 'Outra'
  field(doc, 'task-prazo').value = '2026-02-30'
  findButtonByText(modalRoot(doc), 'Criar tarefa').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'task-form-error')), /Prazo inválido/)
  findButtonByText(modalRoot(doc), 'Cancelar').click()
  await flushPromises()
  assert.equal(modalRoot(doc), null)

  // Editar: trocar frente limpa o marco; salvar atualiza versão.
  const marcoCreated = await server.invoke('organizador_milestone_create', {
    payload: { frenteId: 'frente-trabalho', titulo: 'Marco A' }
  })
  server.setState({
    ...server.state,
    marcos: [...server.state.marcos, marcoCreated.data]
  })
  await screen.refresh()
  field(doc, 'filter-texto').value = ''
  field(doc, 'filter-texto').dispatch('input')
  const card = doc.querySelector('[data-task-id]')
  findAll(
    card,
    (node) => node.tagName === 'BUTTON' && textOf(node).trim() === 'Tarefa nova'
  )[0].click()
  const editModal = modalRoot(doc)
  const marcoSelect = field(doc, 'task-marco')
  marcoSelect.value = marcoCreated.data.id
  field(doc, 'task-frente').value = 'frente-trabalho'
  field(doc, 'task-frente').dispatch('change')
  assert.equal(field(doc, 'task-marco').value, '')
  field(doc, 'task-titulo').value = 'Tarefa revisada'
  field(doc, 'task-marco').value = marcoCreated.data.id
  findButtonByText(editModal, 'Salvar alterações').click()
  await flushPromises()
  assert.equal(modalRoot(doc), null)
  const updatePayload = server.callsOf('organizador_task_update')[0].args.payload
  assert.equal(updatePayload.versaoEsperada, 1)
  assert.equal(updatePayload.patch.milestoneId, marcoCreated.data.id)
  assert.equal(server.state.tarefas[0].versao, 2)
  assert.equal(server.state.tarefas[0].titulo, 'Tarefa revisada')

  // Erro genérico de edição permanece no modal com mensagem inline.
  findAll(
    doc.querySelector('[data-task-id]'),
    (node) => node.tagName === 'BUTTON' && textOf(node).trim() === 'Tarefa revisada'
  )[0].click()
  const errorModal = modalRoot(doc)
  field(doc, 'task-titulo').value = 'Tentativa'
  server.fail('organizador_task_update', fail('Falha simulada no salvamento.'))
  findButtonByText(errorModal, 'Salvar alterações').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'task-form-error')), /Falha simulada/)
  assert.ok(modalRoot(doc))
  server.clearFail('organizador_task_update')

  // Conflito: recarrega, notifica e reabre com a versão fresca.
  server.setState({
    ...server.state,
    tarefas: server.state.tarefas.map((task) => ({
      ...task,
      versao: 9,
      titulo: 'Alterada por outra sessão'
    }))
  })
  findButtonByText(errorModal, 'Salvar alterações').click()
  await flushPromises()
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /mudou/)
  assert.ok(modalRoot(doc))
  assert.equal(field(doc, 'task-titulo').value, 'Alterada por outra sessão')
  findButtonByText(modalRoot(doc), 'Cancelar').click()
  await flushPromises()

  // Mover pelo seletor (mesma lista e WIP warning) e por drag/drop.
  await server.invoke('organizador_task_create', {
    payload: { titulo: 'Já em andamento', frenteId: 'frente-trabalho', lista: 'executando' }
  })
  await screen.refresh()
  const moveSelect = field(doc, `move-${server.state.tarefas[0].id}`)
  moveSelect.value = 'executando:inicio'
  moveSelect.dispatch('change')
  await flushPromises()
  assert.equal(server.callsOf('organizador_task_move').length, 1)
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /movida para Executando/)
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /Atenção/)
  moveSelect.value = 'invalido'
  moveSelect.dispatch('change')
  assert.equal(server.callsOf('organizador_task_move').length, 1)

  server.fail('organizador_task_move', fail('Conflito de movimento.'))
  const moveSelectAgain = field(doc, `move-${server.state.tarefas[0].id}`)
  moveSelectAgain.value = 'pronto:fim'
  moveSelectAgain.dispatch('change')
  await flushPromises()
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /Não foi possível mover/)
  server.clearFail('organizador_task_move')

  const transfer = {
    data: {},
    setData(type, value) {
      this.data[type] = value
    },
    getData(type) {
      return this.data[type] ?? ''
    }
  }
  const cardEl = doc.querySelector(`[data-task-id="${server.state.tarefas[0].id}"]`)
  cardEl.dispatch('dragstart', { dataTransfer: transfer })
  assert.equal(transfer.data['text/plain'], server.state.tarefas[0].id)
  const colunaBacklog = doc.querySelector('[data-kanban-column="backlog"]')
  colunaBacklog.dispatch('drop', { dataTransfer: { getData: () => '' } })
  colunaBacklog.dispatch('drop', { dataTransfer: transfer })
  await flushPromises()
  assert.equal(
    server.state.tarefas.find((task) => task.titulo === 'Alterada por outra sessão').lista,
    'backlog'
  )
  assert.equal(
    server.state.tarefas.find((task) => task.titulo === 'Alterada por outra sessão').versao,
    11
  )
  cardEl.dispatch('dragstart', {})

  // Excluir: cancelar, erro e confirmar.
  const taskId = server.state.tarefas[0].id
  assert.ok(server.state.tarefas.length >= 2)
  findAll(
    doc.querySelector(`[data-task-id="${taskId}"]`),
    (node) => node.tagName === 'BUTTON' && textOf(node).trim() === 'Excluir'
  )[0].click()
  const deleteModal = modalRoot(doc)
  assert.match(textOf(deleteModal), /Excluir tarefa\?/)
  findButtonByText(deleteModal, 'Cancelar').click()
  await flushPromises()
  assert.equal(modalRoot(doc), null)
  findAll(
    doc.querySelector(`[data-task-id="${taskId}"]`),
    (node) => node.tagName === 'BUTTON' && textOf(node).trim() === 'Excluir'
  )[0].click()
  server.fail('organizador_task_remove', fail('Não deu para excluir.'))
  findButtonByText(modalRoot(doc), 'Sim, excluir').click()
  await flushPromises()
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /Não foi possível excluir/)
  assert.ok(modalRoot(doc))
  server.clearFail('organizador_task_remove')
  findButtonByText(modalRoot(doc), 'Sim, excluir').click()
  await flushPromises()
  assert.equal(modalRoot(doc) === null, true)
  assert.equal(
    server.state.tarefas.some((task) => task.id === taskId),
    false
  )
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /excluída/)
})

test('gerencia frentes e marcos pelo modal', async () => {
  const initial = {
    ...defaultOrganizerState(),
    tarefas: [
      {
        id: 'task-a',
        titulo: 'Tarefa',
        descricao: '',
        lista: 'backlog',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
    ]
  }
  const setup = setupScreen({ initial })
  const { doc, server, screen } = await startLoaded(setup)
  findButtonByText(screen.getElement(), 'Frentes e marcos').click()
  const modal = modalRoot(doc)
  assert.ok(modal)

  // Nova frente: validação local, criação e edição.
  byAria(doc, 'Adicionar frente').click()
  assert.match(textOf(byRole(doc, 'manage-error')), /nome da frente/)
  field(doc, 'new-frente-nome').value = 'Estudos'
  field(doc, 'new-frente-kind').value = 'projeto'
  byAria(doc, 'Adicionar frente').click()
  await flushPromises()
  const frente = server.state.frentes.find((item) => item.nome === 'Estudos')
  assert.ok(frente)
  assert.match(textOf(doc.querySelector('.kolnd-organizer__sr-status')), /Frente "Estudos" criada/)

  byAria(doc, 'Editar frente Estudos').click()
  field(doc, `manage-frente-nome-${frente.id}`).value = ' '
  byAria(doc, 'Salvar frente Estudos').click()
  assert.match(textOf(byRole(doc, 'manage-error')), /nome da frente/)
  field(doc, `manage-frente-nome-${frente.id}`).value = 'Estudos 2'
  field(doc, `manage-frente-kind-${frente.id}`).value = 'pessoal'
  byAria(doc, 'Salvar frente Estudos').click()
  await flushPromises()
  assert.equal(server.state.frentes.find((item) => item.id === frente.id).nome, 'Estudos 2')

  byAria(doc, 'Editar frente Estudos 2').click()
  byAria(doc, 'Cancelar edição da frente Estudos 2').click()
  assert.equal(field(doc, `manage-frente-nome-${frente.id}`), null)

  byAria(doc, 'Desativar frente Estudos 2').click()
  await flushPromises()
  assert.equal(server.state.frentes.find((item) => item.id === frente.id).ativa, false)
  byAria(doc, 'Ativar frente Estudos 2').click()
  await flushPromises()
  assert.equal(server.state.frentes.find((item) => item.id === frente.id).ativa, true)

  // Remoção: confirmação inline, erro (frente com tarefas) e sucesso.
  byAria(doc, 'Remover frente NTT DATA').click()
  byAria(doc, 'Confirmar remoção da frente NTT DATA').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'manage-error')), /ainda tem tarefas/)
  byAria(doc, 'Remover frente Estudos 2').click()
  byAria(doc, 'Cancelar remoção da frente Estudos 2').click()
  byAria(doc, 'Remover frente Estudos 2').click()
  byAria(doc, 'Confirmar remoção da frente Estudos 2').click()
  await flushPromises()
  assert.equal(
    server.state.frentes.some((item) => item.nome === 'Estudos 2'),
    false
  )

  // Marcos: validação local, criação, edição (congelar exige confirmado), erro e remoção.
  byAria(doc, 'Adicionar marco').click()
  assert.match(textOf(byRole(doc, 'manage-error')), /título do marco/)
  field(doc, 'new-marco-frente').value = 'frente-trabalho'
  field(doc, 'new-marco-titulo').value = 'Entrega'
  field(doc, 'new-marco-alvo').value = '2026-12-20'
  byAria(doc, 'Adicionar marco').click()
  await flushPromises()
  const marco = server.state.marcos.find((item) => item.titulo === 'Entrega')
  assert.ok(marco)
  assert.equal(marco.alvoEm, '2026-12-20')

  byAria(doc, 'Editar marco Entrega').click()
  field(doc, `manage-marco-titulo-${marco.id}`).value = ''
  byAria(doc, 'Salvar marco Entrega').click()
  assert.match(textOf(byRole(doc, 'manage-error')), /título do marco/)
  field(doc, `manage-marco-titulo-${marco.id}`).value = 'Entrega final'
  field(doc, `manage-marco-status-${marco.id}`).value = 'congelado'
  field(doc, `manage-marco-alvo-${marco.id}`).value = '2026-12-31'
  byAria(doc, 'Salvar marco Entrega').click()
  await flushPromises()
  const updateCall = server.callsOf('organizador_milestone_update')[0].args.payload
  assert.equal(updateCall.confirmado, true)
  assert.equal(server.state.marcos.find((item) => item.id === marco.id).status, 'congelado')
  assert.match(
    textOf(doc.querySelector('.kolnd-organizer__sr-status')),
    /Marco "Entrega final" salvo/
  )

  byAria(doc, 'Editar marco Entrega final').click()
  byAria(doc, 'Cancelar edição do marco Entrega final').click()

  byAria(doc, 'Remover marco Entrega final').click()
  byAria(doc, 'Cancelar remoção do marco Entrega final').click()
  byAria(doc, 'Remover marco Entrega final').click()
  server.fail('organizador_milestone_remove', fail('Marco em uso.'))
  byAria(doc, 'Confirmar remoção do marco Entrega final').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'manage-error')), /Marco em uso/)
  server.clearFail('organizador_milestone_remove')
  byAria(doc, 'Confirmar remoção do marco Entrega final').click()
  await flushPromises()
  assert.equal(server.state.marcos.length, 0)

  // Erro de remoção de frente também aparece no modal.
  server.fail('organizador_frente_remove', fail('Frente bloqueada.'))
  byAria(doc, 'Remover frente Lazer').click()
  byAria(doc, 'Confirmar remoção da frente Lazer').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'manage-error')), /Frente bloqueada/)
  server.clearFail('organizador_frente_remove')

  findButtonByText(modal, 'Fechar').click()
  await flushPromises()
  assert.equal(modalRoot(doc), null)
  assert.equal(screen.openManageModal() !== null, true) // snapshot carregado
  screen.destroy()
})

test('plano do dia: valida, adiciona/remove blocos, salva e trata erro', async () => {
  const initial = {
    ...defaultOrganizerState(),
    tarefas: [
      {
        id: 'task-a',
        titulo: 'Tarefa A',
        descricao: '',
        lista: 'backlog',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
    ]
  }
  const setup = setupScreen({ initial, today: '2026-12-08' })
  const { doc, server, screen } = await startLoaded(setup)
  doc.querySelector('[data-organizer-tab="plan"]').click()
  assert.equal(field(doc, 'plan-date').value, '2026-12-08')

  // Validações do formulário de bloco.
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /título/)
  field(doc, 'block-titulo').value = 'Foco'
  field(doc, 'block-inicio').value = '25:00'
  field(doc, 'block-fim').value = '10:00'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Horário inválido/)
  field(doc, 'block-inicio').value = '10:00'
  field(doc, 'block-fim').value = '09:00'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Horário inválido/)
  field(doc, 'block-inicio').value = '09:00'
  field(doc, 'block-fim').value = '10:00'
  field(doc, 'block-tipo').value = 'invalido'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Tipo de bloco inválido/)

  field(doc, 'block-titulo').value = 'Foco'
  field(doc, 'block-tipo').value = 'foco'
  field(doc, 'block-task').value = 'task-a'
  field(doc, 'block-frente').value = 'frente-trabalho'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.match(textOf(doc.querySelector('.kolnd-organizer__plan-block')), /09:00–10:00/)
  assert.match(textOf(doc.querySelector('.kolnd-organizer__plan-block')), /Tarefa: Tarefa A/)
  const mit = field(doc, 'plan-mit')
  mit.value = 'task-a'
  mit.dispatch('change')

  // Sobreposição detectada na validação local do plano.
  field(doc, 'block-titulo').value = 'Sobreposto'
  field(doc, 'block-inicio').value = '09:30'
  field(doc, 'block-fim').value = '10:30'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  findButtonByText(screen.getElement(), 'Salvar plano do dia').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Plano diário inválido/)
  assert.equal(server.callsOf('organizador_plan_save').length, 0)

  // Remover o bloco sobreposto e salvar de verdade.
  byAria(doc, 'Remover bloco Sobreposto').click()
  findButtonByText(screen.getElement(), 'Salvar plano do dia').click()
  await flushPromises()
  const payload = server.callsOf('organizador_plan_save')[0].args.payload
  assert.equal(payload.plano.data, '2026-12-08')
  assert.equal(payload.plano.mitTaskId, 'task-a')
  assert.equal(payload.plano.blocos.length, 1)
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Plano diário salvo/)
  assert.equal(server.state.planos.length, 1)
  assert.equal(screen.getState().planBlocks.length, 1)

  // Troca de data carrega outro dia (vazio) e descarta rascunho anterior.
  const dateInput = field(doc, 'plan-date')
  dateInput.value = '2026-12-09'
  dateInput.dispatch('change')
  assert.equal(screen.getState().planDate, '2026-12-09')
  assert.match(textOf(doc.querySelector('.kolnd-organizer__manage-empty')), /Nenhum bloco/)
  dateInput.value = 'data-invalida'
  dateInput.dispatch('change')
  assert.equal(screen.getState().planDate, '2026-12-08')

  findButtonByText(screen.getElement(), 'Salvar plano do dia').click()
  await flushPromises()
  server.fail('organizador_plan_save', fail('Disco cheio.'))
  findButtonByText(screen.getElement(), 'Salvar plano do dia').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'plan-feedback')), /Disco cheio/)
  server.clearFail('organizador_plan_save')

  // Adicionar bloco sem tarefa/frente e remover todos.
  field(doc, 'block-titulo').value = 'Respiro'
  field(doc, 'block-inicio').value = '11:00'
  field(doc, 'block-fim').value = '11:30'
  field(doc, 'block-tipo').value = 'respiro'
  findButtonByText(screen.getElement(), 'Adicionar bloco').click()
  assert.equal(screen.getState().planBlocks.length, 2)
  byAria(doc, 'Remover bloco Respiro').click()
  assert.equal(screen.getState().planBlocks.length, 1)
  screen.destroy()
})

test('revisões: salva diária e semanal, valida e trata erros', async () => {
  const initial = {
    ...defaultOrganizerState(),
    tarefas: [
      {
        id: 'task-a',
        titulo: 'Parada',
        descricao: '',
        lista: 'executando',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: OLD,
        criadaEm: NOW,
        atualizadaEm: NOW
      },
      {
        id: 'task-b',
        titulo: 'Concluída',
        descricao: '',
        lista: 'finalizado',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
    ]
  }
  const setup = setupScreen({ initial, today: '2026-12-08' })
  const { doc, server, screen } = await startLoaded(setup)
  doc.querySelector('[data-organizer-tab="reviews"]').click()
  assert.equal(field(doc, 'daily-date').value, '2026-12-08')
  assert.equal(field(doc, 'weekly-date').value, '2026-12-07')

  // Revisão diária: validação, preenchimento e salvo.
  field(doc, 'daily-planejadas').value = 'abc'
  findButtonByText(screen.getElement(), 'Salvar revisão diária').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'daily-feedback')), /contagens inteiras/)
  field(doc, 'daily-planejadas').value = '4'
  field(doc, 'daily-concluidas').value = '3'
  field(doc, 'daily-gargalos').value = 'contexto, tempo'
  field(doc, 'daily-mit').value = 'task-a'
  field(doc, 'daily-observacoes').value = '  Bom dia  '
  findButtonByText(screen.getElement(), 'Salvar revisão diária').click()
  await flushPromises()
  const dailyCall = server.callsOf('organizador_review_daily_save')[0].args.payload
  assert.equal(dailyCall.revisao.data, '2026-12-08')
  assert.equal(dailyCall.revisao.planejadas, 4)
  assert.deepEqual(dailyCall.revisao.gargalos, ['contexto', 'tempo'])
  assert.equal(dailyCall.revisao.mitProximoDiaTaskId, 'task-a')
  assert.match(textOf(byRole(doc, 'daily-feedback')), /Revisão diária salva/)
  assert.equal(server.state.revisoesDiarias.length, 1)

  // Erro do backend na revisão diária.
  server.fail('organizador_review_daily_save', fail('Sem permissão.'))
  findButtonByText(screen.getElement(), 'Salvar revisão diária').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'daily-feedback')), /Sem permissão/)
  server.clearFail('organizador_review_daily_save')

  // Trocar a data recarrega/salva por outra data e limpa feedback.
  const dailyDate = field(doc, 'daily-date')
  dailyDate.value = '2026-12-07'
  dailyDate.dispatch('change')
  assert.equal(screen.getState().dailyDate, '2026-12-07')
  assert.equal(byRole(doc, 'daily-feedback').hidden, true)
  dailyDate.value = 'invalida'
  dailyDate.dispatch('change')
  assert.equal(screen.getState().dailyDate, '2026-12-08')
  dailyDate.value = '2026-12-08'
  dailyDate.dispatch('change')
  assert.equal(field(doc, 'daily-planejadas').value, '4')

  // Revisão semanal: sugestões por frente, validação e tarefa parada.
  const weeklyRow = field(doc, 'weekly-concluidas-frente-trabalho')
  assert.equal(weeklyRow.value, '1')
  assert.equal(field(doc, 'weekly-abertas-frente-trabalho').value, '1')
  const decision = field(doc, 'weekly-decisao-task-a')
  assert.ok(decision)
  decision.value = 'agendar'
  field(doc, 'weekly-concluidas-frente-trabalho').value = 'x'
  findButtonByText(screen.getElement(), 'Salvar revisão semanal').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'weekly-feedback')), /contagens inteiras/)
  assert.equal(server.callsOf('organizador_review_weekly_save').length, 0)
  field(doc, 'weekly-concluidas-frente-trabalho').value = '1'
  findButtonByText(screen.getElement(), 'Salvar revisão semanal').click()
  await flushPromises()
  const weeklyCall = server.callsOf('organizador_review_weekly_save')[0].args.payload.revisao
  assert.equal(weeklyCall.semanaInicio, '2026-12-07')
  assert.deepEqual(weeklyCall.tarefasTravadas, [
    { taskId: 'task-a', diasParada: weeklyCall.tarefasTravadas[0].diasParada, decisao: 'agendar' }
  ])
  assert.match(textOf(byRole(doc, 'weekly-feedback')), /Revisão semanal salva/)
  assert.equal(server.state.revisoesSemanais.length, 1)

  server.fail('organizador_review_weekly_save', fail('Semana bloqueada.'))
  findButtonByText(screen.getElement(), 'Salvar revisão semanal').click()
  await flushPromises()
  assert.match(textOf(byRole(doc, 'weekly-feedback')), /Semana bloqueada/)
  server.clearFail('organizador_review_weekly_save')

  const weeklyDate = field(doc, 'weekly-date')
  weeklyDate.value = '2026-11-30'
  weeklyDate.dispatch('change')
  assert.equal(screen.getState().weeklyDate, '2026-11-30')
  weeklyDate.value = 'x'
  weeklyDate.dispatch('change')
  assert.equal(screen.getState().weeklyDate, '2026-12-08')

  screen.destroy()
})

test('supports listenEvent injetado e limpa modais/toasts ao destruir', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const bus = createFakeEventBus()
  const server = createServer()
  const screen = createOrganizadorScreen({
    doc,
    win,
    container: doc.body,
    today: '2026-12-08',
    invoke: server.invoke,
    listenEvent: (name, handler) => bus.listen(name, handler)
  })
  await screen.start()
  await flushPromises()
  assert.equal(bus.count('organizador:changed'), 1)
  const updated = {
    ...server.state,
    tarefas: [
      {
        id: 'task-z',
        titulo: 'Via evento',
        descricao: '',
        lista: 'backlog',
        ordem: 0,
        frenteId: 'frente-trabalho',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: NOW,
        criadaEm: NOW,
        atualizadaEm: NOW
      }
    ]
  }
  server.setState(updated)
  bus.emit('organizador:changed', clone(server.state))
  await flushPromises()
  assert.match(textOf(doc.querySelector('[data-kanban-column="backlog"]')), /Via evento/)

  // Modal aberto é destruído no destroy e a tela some do DOM.
  findButtonByText(screen.getElement(), 'Nova tarefa').click()
  assert.ok(modalRoot(doc))
  screen.destroy()
  assert.equal(doc.querySelector('.kolnd-organizer'), null)
  assert.equal(doc.querySelector('.kolnd-modal'), null)
  assert.equal(await screen.refresh(), null)
  assert.equal(screen.start() instanceof Promise, true)
  await flushPromises()
})
