// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type {
  OrganizerFrente,
  OrganizerMilestone,
  OrganizerState,
  OrganizerTask
} from '../../../../shared/organizador'
import { KanbanCard } from './KanbanCard'
import { KanbanColumn } from './KanbanColumn'
import { KanbanTaskModal } from './KanbanTaskModal'
import { KanbanManagePanel } from './KanbanManagePanel'
import { KanbanBoard } from './KanbanBoard'
import {
  EMPTY_KANBAN_FILTER,
  KANBAN_COLUMNS,
  buildMoveTargets,
  clampDropIndex,
  dropIndexAtPointer,
  filterOrganizerTasks,
  formatDateBr,
  groupTasksByList,
  moveTaskOptimistically,
  parseMoveTarget,
  parseTags,
  removeTaskFromState,
  upsertTask
} from './kanban'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AGORA = '2026-12-09T12:00:00.000Z'

const FRENTES: OrganizerFrente[] = [
  { id: 'f1', nome: 'NTT DATA', kind: 'trabalho', ativa: true, wipLimit: null, cor: null },
  { id: 'f2', nome: 'Pessoal', kind: 'pessoal', ativa: true, wipLimit: null, cor: null }
]

const MARCOS: OrganizerMilestone[] = [
  {
    id: 'm1',
    frenteId: 'f1',
    titulo: 'Entrega do trimestre',
    status: 'aberto',
    alvoEm: '2026-12-20',
    criadoEm: AGORA,
    atualizadoEm: AGORA
  }
]

function makeTask(overrides: Partial<OrganizerTask> = {}): OrganizerTask {
  return {
    id: 't1',
    titulo: 'Tarefa 1',
    descricao: 'Descrição da tarefa',
    lista: 'backlog',
    ordem: 0,
    frenteId: 'f1',
    prioridade: 'media',
    milestoneId: null,
    prazoEm: null,
    tags: [],
    origem: 'manual',
    versao: 1,
    movidaEm: AGORA,
    criadaEm: AGORA,
    atualizadaEm: AGORA,
    ...overrides
  }
}

function makeState(tarefas: OrganizerTask[] = [makeTask()]): OrganizerState {
  return {
    tarefas,
    frentes: FRENTES,
    marcos: MARCOS,
    planos: [],
    revisoesDiarias: [],
    revisoesSemanais: []
  }
}

let container: HTMLDivElement
let root: Root

function render(element: ReactElement): void {
  act(() => root.render(element))
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function click(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  setter?.call(element, value)
  act(() => {
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function setSelectValue(element: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
  setter?.call(element, value)
  act(() => {
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function submit(form: HTMLFormElement): void {
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

function buttonByText(text: string, scope: ParentNode = container): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
    item.textContent?.includes(text)
  )
  if (!button) throw new Error(`Botão "${text}" não encontrado`)
  return button
}

function setApi(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const api: Record<string, unknown> = {
    organizadorGet: vi.fn(async () => makeState()),
    onOrganizadorChanged: vi.fn(() => vi.fn()),
    organizadorCreateTask: vi.fn(async (input: Partial<OrganizerTask>) =>
      makeTask({ ...input, id: 't-new', versao: 1 })
    ),
    organizadorUpdateTask: vi.fn(async ({ patch }: { patch: Partial<OrganizerTask> }) =>
      makeTask({ ...patch })
    ),
    organizadorMoveTask: vi.fn(async ({ lista }: { lista: OrganizerTask['lista'] }) =>
      makeTask({ lista, versao: 2 })
    ),
    organizadorRemoveTask: vi.fn(async () => ({ ok: true })),
    organizadorCreateFrente: vi.fn(async (input: Partial<OrganizerFrente>) => ({
      ...FRENTES[0],
      ...input,
      id: 'f-new'
    })),
    organizadorUpdateFrente: vi.fn(async ({ patch }: { patch: Partial<OrganizerFrente> }) => ({
      ...FRENTES[0],
      ...patch
    })),
    organizadorRemoveFrente: vi.fn(async () => ({ ok: true })),
    organizadorCreateMilestone: vi.fn(async (input: Partial<OrganizerMilestone>) => ({
      ...MARCOS[0],
      ...input,
      id: 'm-new'
    })),
    organizadorUpdateMilestone: vi.fn(
      async ({ patch }: { patch: Partial<OrganizerMilestone> }) => ({
        ...MARCOS[0],
        ...patch
      })
    ),
    organizadorRemoveMilestone: vi.fn(async () => ({ ok: true })),
    ...overrides
  }
  ;(window as unknown as { api: Record<string, unknown> }).api = api
  return api
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
})

describe('helpers do Kanban', () => {
  it('filtra por texto no título e na descrição, sem diferenciar caixa', () => {
    const tasks = [
      makeTask({ id: 'a', titulo: 'Revisar contrato' }),
      makeTask({ id: 'b', titulo: 'Outra', descricao: 'Contrato do cliente' }),
      makeTask({ id: 'c', titulo: 'Comprar café' })
    ]
    const result = filterOrganizerTasks(tasks, { ...EMPTY_KANBAN_FILTER, texto: 'CONTRATO' })
    expect(result.map((task) => task.id)).toEqual(['a', 'b'])
  })

  it('combina filtro de frente e prioridade', () => {
    const tasks = [
      makeTask({ id: 'a', frenteId: 'f1', prioridade: 'alta' }),
      makeTask({ id: 'b', frenteId: 'f2', prioridade: 'alta' }),
      makeTask({ id: 'c', frenteId: 'f1', prioridade: 'baixa' })
    ]
    const result = filterOrganizerTasks(tasks, {
      texto: '',
      frenteId: 'f1',
      prioridade: 'alta'
    })
    expect(result.map((task) => task.id)).toEqual(['a'])
  })

  it('agrupa nas quatro listas respeitando ordem e desempate por id', () => {
    const tasks = [
      makeTask({ id: 'z', lista: 'pronto', ordem: 1 }),
      makeTask({ id: 'b', lista: 'backlog', ordem: 0 }),
      makeTask({ id: 'a', lista: 'backlog', ordem: 0 }),
      makeTask({ id: 'x', lista: 'backlog', ordem: 2 })
    ]
    const groups = groupTasksByList(tasks)
    expect(groups.backlog.map((task) => task.id)).toEqual(['a', 'b', 'x'])
    expect(groups.pronto.map((task) => task.id)).toEqual(['z'])
    expect(groups.executando).toEqual([])
    expect(groups.finalizado).toEqual([])
  })

  it('limita o índice de drop ao intervalo válido', () => {
    expect(clampDropIndex(-2, 3)).toBe(0)
    expect(clampDropIndex(9, 3)).toBe(3)
    expect(clampDropIndex(Number.NaN, 3)).toBe(3)
    expect(clampDropIndex(1.8, 3)).toBe(1)
  })

  it('insere antes ou depois conforme a metade do card', () => {
    expect(dropIndexAtPointer(112, 100, 20, 2)).toBe(3)
    expect(dropIndexAtPointer(101, 100, 20, 2)).toBe(2)
  })

  it('move de forma otimista dentro da mesma lista', () => {
    const tasks = [
      makeTask({ id: 'a', ordem: 0 }),
      makeTask({ id: 'b', ordem: 1 }),
      makeTask({ id: 'c', ordem: 2 })
    ]
    const next = moveTaskOptimistically(makeState(tasks), 'c', 'backlog', 0)
    expect(next.tarefas.map((task) => task.id)).toEqual(['c', 'a', 'b'])
    expect(next.tarefas.map((task) => task.ordem)).toEqual([0, 1, 2])
  })

  it('move de forma otimista para outra lista e incrementa a versão', () => {
    const next = moveTaskOptimistically(makeState(), 't1', 'executando', 0)
    const task = next.tarefas.find((item) => item.id === 't1')
    expect(task?.lista).toBe('executando')
    expect(task?.versao).toBe(2)
  })

  it('faz upsert de tarefa criada e revalida o snapshot', () => {
    const nova = makeTask({ id: 't2', titulo: 'Nova', ordem: 7 })
    const next = upsertTask(makeState(), nova)
    expect(next.tarefas.map((task) => task.id)).toEqual(['t1', 't2'])
    expect(next.tarefas.find((task) => task.id === 't2')?.ordem).toBe(1)
  })

  it('remove a tarefa e densifica a ordem da lista', () => {
    const state = makeState([
      makeTask({ id: 'a', ordem: 0 }),
      makeTask({ id: 'b', ordem: 1 }),
      makeTask({ id: 'c', ordem: 2 })
    ])
    const next = removeTaskFromState(state, 'b')
    expect(next.tarefas.map((task) => task.id)).toEqual(['a', 'c'])
    expect(next.tarefas.map((task) => task.ordem)).toEqual([0, 1])
  })

  it('interpreta etiquetas com deduplicação e limite', () => {
    expect(parseTags('Urgente, cliente, urgente, , ')).toEqual(['Urgente', 'cliente'])
    expect(parseTags('1,2,3,4,5,6,7,8,9')).toHaveLength(8)
  })

  it('formata datas civis em pt-BR sem criar Date', () => {
    expect(formatDateBr('2026-12-09')).toBe('09/12/2026')
    expect(formatDateBr(null)).toBe('')
    expect(formatDateBr('09/12/2026')).toBe('')
  })

  it('monta e interpreta os destinos do menu Mover para', () => {
    const targets = buildMoveTargets('backlog')
    expect(targets).toHaveLength(7)
    expect(targets.some((target) => target.value === 'backlog:inicio')).toBe(false)
    expect(parseMoveTarget('finalizado:fim')).toEqual({ lista: 'finalizado', indice: 'fim' })
    expect(parseMoveTarget('done:fim')).toBeNull()
    expect(parseMoveTarget('backlog:meio')).toBeNull()
  })
})

describe('KanbanCard', () => {
  it('mostra frente, prioridade, prazo, marco, selo Absolem e aviso de parada', () => {
    render(
      <KanbanCard
        task={makeTask({
          origem: 'absolem',
          prioridade: 'alta',
          prazoEm: '2026-12-20',
          milestoneId: 'm1',
          movidaEm: '2020-01-01T00:00:00.000Z'
        })}
        frente={FRENTES[0]}
        marco={MARCOS[0]}
        stale
        onEdit={vi.fn()}
        onRequestDelete={vi.fn()}
        onMove={vi.fn()}
        onDragStart={vi.fn()}
        onDragEnd={vi.fn()}
      />
    )

    expect(container.textContent).toContain('NTT DATA')
    expect(container.textContent).toContain('Alta')
    expect(container.textContent).toContain('20/12/2026')
    expect(container.textContent).toContain('Entrega do trimestre')
    expect(container.textContent).toContain('Absolem')
    expect(container.textContent).toContain('Parada há mais de 7 dias')
    expect(container.querySelector('[role="listitem"]')).not.toBeNull()
  })

  it('move para outra lista pelo seletor acessível', () => {
    const onMove = vi.fn()
    render(
      <KanbanCard
        task={makeTask()}
        frente={FRENTES[0]}
        onEdit={vi.fn()}
        onRequestDelete={vi.fn()}
        onMove={onMove}
        onDragStart={vi.fn()}
        onDragEnd={vi.fn()}
      />
    )

    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Mover tarefa Tarefa 1 para"]'
    )
    expect(select).not.toBeNull()
    setSelectValue(select as HTMLSelectElement, 'executando:inicio')
    expect(onMove).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1' }),
      'executando',
      'inicio'
    )
  })

  it('abre edição pelo título focável do card', () => {
    const onEdit = vi.fn()
    render(
      <KanbanCard
        task={makeTask()}
        onEdit={onEdit}
        onRequestDelete={vi.fn()}
        onMove={vi.fn()}
        onDragStart={vi.fn()}
        onDragEnd={vi.fn()}
      />
    )

    click(buttonByText('Tarefa 1'))
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))
  })

  it('abre edição e remoção pelos botões do card', () => {
    const onEdit = vi.fn()
    const onRequestDelete = vi.fn()
    render(
      <KanbanCard
        task={makeTask()}
        onEdit={onEdit}
        onRequestDelete={onRequestDelete}
        onMove={vi.fn()}
        onDragStart={vi.fn()}
        onDragEnd={vi.fn()}
      />
    )

    click(buttonByText('Editar'))
    click(buttonByText('Excluir'))
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))
    expect(onRequestDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))
  })
})

describe('KanbanColumn', () => {
  function renderColumn(overrides: Partial<Parameters<typeof KanbanColumn>[0]> = {}): void {
    const tasks = overrides.tasks ?? [makeTask()]
    render(
      <KanbanColumn
        coluna={KANBAN_COLUMNS[0]}
        tasks={tasks}
        allTasks={tasks}
        total={2}
        hasFilter
        frentes={FRENTES}
        marcos={MARCOS}
        onEdit={vi.fn()}
        onRequestDelete={vi.fn()}
        onMove={vi.fn()}
        onDropTask={vi.fn()}
        onCardDragStart={vi.fn()}
        onCardDragEnd={vi.fn()}
        {...overrides}
      />
    )
  }

  it('mostra o contador de filtro e a lista acessível', () => {
    renderColumn()
    expect(container.querySelector('[role="list"]')).not.toBeNull()
    expect(container.textContent).toContain('1 de 2')
  })

  it('mostra o estado vazio quando não tem tarefas', () => {
    renderColumn({ tasks: [], total: 0, hasFilter: false })
    expect(container.textContent).toContain('Nenhuma tarefa aqui')
  })

  it('entrega o id arrastado e o índice de destino ao soltar', () => {
    const onDropTask = vi.fn()
    renderColumn({ onDropTask, hasFilter: false })
    const section = container.querySelector('section') as HTMLElement
    const event = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { getData: () => string }
    }
    Object.defineProperty(event, 'dataTransfer', {
      value: { getData: () => 't1' }
    })
    act(() => {
      section.dispatchEvent(event)
    })
    // A tarefa arrastada sai da lista antes de calcular o índice.
    expect(onDropTask).toHaveBeenCalledWith('t1', 'backlog', 0)
  })

  it('traduz o índice filtrado para a posição na lista completa', () => {
    const onDropTask = vi.fn()
    const a = makeTask({ id: 'a', ordem: 0 })
    const b = makeTask({ id: 'b', ordem: 1 })
    const c = makeTask({ id: 'c', ordem: 2 })
    renderColumn({ tasks: [b], allTasks: [a, b, c], total: 3, onDropTask, hasFilter: false })
    const section = container.querySelector('section') as HTMLElement
    const event = new Event('drop', { bubbles: true, cancelable: true }) as Event & {
      dataTransfer: { getData: () => string }
    }
    Object.defineProperty(event, 'dataTransfer', { value: { getData: () => 'x' } })
    act(() => {
      section.dispatchEvent(event)
    })
    // Sem próximo visível, ancora depois de b, que é o índice 2 na lista cheia.
    expect(onDropTask).toHaveBeenCalledWith('x', 'backlog', 2)
  })
})

describe('KanbanTaskModal', () => {
  it('valida título obrigatório sem chamar o IPC', async () => {
    const onCreate = vi.fn(async () => undefined)
    render(
      <KanbanTaskModal
        listaInicial="backlog"
        frentes={FRENTES}
        marcos={MARCOS}
        onClose={vi.fn()}
        onCreate={onCreate}
        onUpdate={vi.fn(async () => undefined)}
      />
    )

    submit(container.querySelector('form') as HTMLFormElement)
    await flush()
    expect(container.textContent).toContain('Informe um título para a tarefa.')
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('cria a tarefa com os campos do contrato', async () => {
    const onCreate = vi.fn(async () => undefined)
    const onClose = vi.fn()
    render(
      <KanbanTaskModal
        listaInicial="executando"
        frentes={FRENTES}
        marcos={MARCOS}
        onClose={onClose}
        onCreate={onCreate}
        onUpdate={vi.fn(async () => undefined)}
      />
    )

    const titulo = container.querySelector<HTMLInputElement>(
      'input[placeholder="O que precisa ser feito?"]'
    )
    setInputValue(titulo as HTMLInputElement, 'Preparar relatório')
    const tags = container.querySelector<HTMLInputElement>('input[placeholder^="separadas"]')
    setInputValue(tags as HTMLInputElement, 'urgente, cliente')
    submit(container.querySelector('form') as HTMLFormElement)
    await flush()

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        titulo: 'Preparar relatório',
        lista: 'executando',
        frenteId: 'f1',
        origem: 'manual',
        tags: ['urgente', 'cliente']
      })
    )
    expect(onClose).toHaveBeenCalled()
  })

  it('edita a tarefa existente com a versão do card', async () => {
    const onUpdate = vi.fn(async () => undefined)
    const task = makeTask({ titulo: 'Antigo', versao: 4 })
    render(
      <KanbanTaskModal
        task={task}
        listaInicial={task.lista}
        frentes={FRENTES}
        marcos={MARCOS}
        onClose={vi.fn()}
        onCreate={vi.fn(async () => undefined)}
        onUpdate={onUpdate}
      />
    )

    const titulo = container.querySelector<HTMLInputElement>(
      'input[placeholder="O que precisa ser feito?"]'
    )
    expect(titulo?.value).toBe('Antigo')
    setInputValue(titulo as HTMLInputElement, 'Novo título')
    submit(container.querySelector('form') as HTMLFormElement)
    await flush()

    expect(onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1', versao: 4 }),
      expect.objectContaining({ titulo: 'Novo título' })
    )
  })
})

describe('KanbanManagePanel', () => {
  function renderPanel(overrides: Partial<Parameters<typeof KanbanManagePanel>[0]> = {}): void {
    render(
      <KanbanManagePanel
        frentes={FRENTES}
        marcos={MARCOS}
        onClose={vi.fn()}
        onCreateFrente={vi.fn(async () => undefined)}
        onUpdateFrente={vi.fn(async () => undefined)}
        onRemoveFrente={vi.fn(async () => undefined)}
        onCreateMilestone={vi.fn(async () => undefined)}
        onUpdateMilestone={vi.fn(async () => undefined)}
        onRemoveMilestone={vi.fn(async () => undefined)}
        {...overrides}
      />
    )
  }

  it('cria uma frente com nome e tipo', async () => {
    const onCreateFrente = vi.fn(async () => undefined)
    renderPanel({ onCreateFrente })
    const input = container.querySelector<HTMLInputElement>('input[placeholder="Nome da frente"]')
    setInputValue(input as HTMLInputElement, 'Estudos')
    const form = (input as HTMLInputElement).closest('form') as HTMLFormElement
    submit(form)
    await flush()
    expect(onCreateFrente).toHaveBeenCalledWith(
      expect.objectContaining({ nome: 'Estudos', kind: 'trabalho', ativa: true })
    )
  })

  it('cria um marco vinculado à frente escolhida', async () => {
    const onCreateMilestone = vi.fn(async () => undefined)
    renderPanel({ onCreateMilestone })
    const input = container.querySelector<HTMLInputElement>('input[placeholder="Título do marco"]')
    setInputValue(input as HTMLInputElement, 'Lançamento')
    submit((input as HTMLInputElement).closest('form') as HTMLFormElement)
    await flush()
    expect(onCreateMilestone).toHaveBeenCalledWith(
      expect.objectContaining({ titulo: 'Lançamento', frenteId: 'f1', alvoEm: null })
    )
  })
})

describe('KanbanBoard — carregamento e IPC', () => {
  it('carrega o snapshot e monta as quatro listas fixas', async () => {
    setApi()
    render(<KanbanBoard />)
    await flush()

    expect(container.textContent).toContain('Organizador')
    expect(container.textContent).toContain('Tarefa 1')
    for (const coluna of KANBAN_COLUMNS) expect(container.textContent).toContain(coluna.titulo)
  })

  it('mostra erro honesto e permite tentar novamente', async () => {
    const organizadorGet = vi
      .fn()
      .mockRejectedValueOnce(new Error('store indisponível'))
      .mockResolvedValueOnce(makeState())
    setApi({ organizadorGet })
    render(<KanbanBoard />)
    await flush()

    expect(container.textContent).toContain('Não foi possível carregar o Organizador')
    expect(container.textContent).toContain('store indisponível')

    click(buttonByText('Tentar novamente'))
    await flush()
    expect(container.textContent).toContain('Tarefa 1')
  })

  it('aplica um evento organizador:changed sem refresh manual', async () => {
    let emitir: ((state: OrganizerState) => void) | null = null
    setApi({
      onOrganizadorChanged: vi.fn((callback: (state: OrganizerState) => void) => {
        emitir = callback
        return vi.fn()
      })
    })
    render(<KanbanBoard />)
    await flush()

    act(() => {
      emitir?.(
        makeState([makeTask({ id: 'ext', titulo: 'Criada pelo Absolem', origem: 'absolem' })])
      )
    })
    expect(container.textContent).toContain('Criada pelo Absolem')
    expect(container.textContent).toContain('Absolem')
  })

  it('cria tarefa pelo modal e envia o payload validado', async () => {
    const api = setApi()
    render(<KanbanBoard />)
    await flush()

    click(buttonByText('Nova tarefa'))
    const titulo = container.querySelector<HTMLInputElement>(
      'input[placeholder="O que precisa ser feito?"]'
    )
    setInputValue(titulo as HTMLInputElement, 'Nova tarefa do board')
    submit(container.querySelector('form') as HTMLFormElement)
    await flush()

    expect(api.organizadorCreateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        titulo: 'Nova tarefa do board',
        lista: 'backlog',
        origem: 'manual'
      })
    )
  })

  it('move tarefa pelo menu do card e chama organizador:task:move', async () => {
    const api = setApi()
    render(<KanbanBoard />)
    await flush()

    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Mover tarefa Tarefa 1 para"]'
    )
    setSelectValue(select as HTMLSelectElement, 'executando:fim')
    await flush()

    expect(api.organizadorMoveTask).toHaveBeenCalledWith({
      id: 't1',
      lista: 'executando',
      indice: 0,
      versaoEsperada: 1
    })
    expect(container.textContent).toContain('movida para Executando')
  })

  it('exclui a tarefa somente depois da confirmação', async () => {
    const api = setApi()
    render(<KanbanBoard />)
    await flush()

    click(buttonByText('Excluir'))
    expect(container.textContent).toContain('Excluir tarefa?')
    click(buttonByText('Sim, excluir'))
    await flush()

    expect(api.organizadorRemoveTask).toHaveBeenCalledWith({ id: 't1', confirmado: true })
    expect(container.querySelector('[role="listitem"]')).toBeNull()
  })

  it('em conflito de versão, recarrega o snapshot e avisa', async () => {
    const organizadorGet = vi.fn(async () => makeState())
    const api = setApi({
      organizadorGet,
      organizadorMoveTask: vi.fn(async () => {
        throw new Error('A tarefa foi alterada por outra sessão. Recarregue e tente novamente.')
      })
    })
    render(<KanbanBoard />)
    await flush()

    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Mover tarefa Tarefa 1 para"]'
    )
    setSelectValue(select as HTMLSelectElement, 'pronto:fim')
    await flush()

    expect(api.organizadorMoveTask).toHaveBeenCalled()
    expect(organizadorGet).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain('Não foi possível mover a tarefa')
  })
})
