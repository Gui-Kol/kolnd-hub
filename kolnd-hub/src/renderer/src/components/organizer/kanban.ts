// Helpers puros do Kanban do Organizador.
//
// Nada aqui toca DOM/Electron: a mesma regra usada na tela é verificada nos
// testes sem montar React. A ordenação respeita `ordem` densa e usa o `id`
// como desempate estável (mesma regra do contrato da task 00).
import {
  ORGANIZER_LIMITS,
  moveTask,
  normalizeOrganizerState,
  type OrganizerListId,
  type OrganizerPriority,
  type OrganizerState,
  type OrganizerTask
} from '../../../../shared/organizador'

export interface KanbanColumnDefinition {
  id: OrganizerListId
  titulo: string
  descricao: string
}

/** As únicas quatro listas do board, nesta ordem. */
export const KANBAN_COLUMNS: readonly KanbanColumnDefinition[] = [
  { id: 'backlog', titulo: 'Backlog', descricao: 'Ideias e tarefas ainda não iniciadas' },
  { id: 'executando', titulo: 'Executando', descricao: 'O que está em andamento agora' },
  { id: 'pronto', titulo: 'Pronto', descricao: 'Concluído, aguardando revisão' },
  { id: 'finalizado', titulo: 'Finalizado', descricao: 'Encerrado de verdade' }
]

export const PRIORITY_LABELS: Record<OrganizerPriority, string> = {
  baixa: 'Baixa',
  media: 'Média',
  alta: 'Alta',
  critica: 'Crítica'
}

export const PRIORITY_TONES: Record<
  OrganizerPriority,
  'neutral' | 'accent' | 'warning' | 'danger'
> = {
  baixa: 'neutral',
  media: 'accent',
  alta: 'warning',
  critica: 'danger'
}

export const FRENTE_KIND_LABELS = {
  trabalho: 'Trabalho',
  projeto: 'Projeto',
  pessoal: 'Pessoal',
  lazer: 'Lazer'
} as const

export const MILESTONE_STATUS_LABELS = {
  aberto: 'Aberto',
  concluido: 'Concluído',
  congelado: 'Congelado'
} as const

export interface KanbanFilter {
  texto: string
  frenteId: string
  prioridade: OrganizerPriority | 'todas'
}

export const EMPTY_KANBAN_FILTER: KanbanFilter = {
  texto: '',
  frenteId: 'todas',
  prioridade: 'todas'
}

export function hasActiveFilter(filter: KanbanFilter): boolean {
  return (
    filter.texto.trim().length > 0 || filter.frenteId !== 'todas' || filter.prioridade !== 'todas'
  )
}

/** Filtro de sessão do board: texto em título/descrição + frente + prioridade. */
export function filterOrganizerTasks(
  tasks: readonly OrganizerTask[],
  filter: KanbanFilter
): OrganizerTask[] {
  const needle = filter.texto.trim().toLocaleLowerCase('pt-BR')
  return tasks.filter((task) => {
    if (filter.frenteId !== 'todas' && task.frenteId !== filter.frenteId) return false
    if (filter.prioridade !== 'todas' && task.prioridade !== filter.prioridade) return false
    if (!needle) return true
    return (
      task.titulo.toLocaleLowerCase('pt-BR').includes(needle) ||
      task.descricao.toLocaleLowerCase('pt-BR').includes(needle)
    )
  })
}

export function sortTasksForList(tasks: readonly OrganizerTask[]): OrganizerTask[] {
  return [...tasks].sort((a, b) => a.ordem - b.ordem || a.id.localeCompare(b.id))
}

/** Agrupa e ordena as tarefas nas quatro colunas fixas. */
export function groupTasksByList(
  tasks: readonly OrganizerTask[]
): Record<OrganizerListId, OrganizerTask[]> {
  const groups: Record<OrganizerListId, OrganizerTask[]> = {
    backlog: [],
    executando: [],
    pronto: [],
    finalizado: []
  }
  for (const task of tasks) groups[task.lista].push(task)
  for (const coluna of KANBAN_COLUMNS) {
    groups[coluna.id] = sortTasksForList(groups[coluna.id])
  }
  return groups
}

export function clampDropIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) return length
  return Math.max(0, Math.min(length, Math.trunc(index)))
}

/** Metade inferior de um card insere depois dele; superior insere antes. */
export function dropIndexAtPointer(
  pointerY: number,
  cardTop: number,
  cardHeight: number,
  cardIndex: number
): number {
  return pointerY >= cardTop + cardHeight / 2 ? cardIndex + 1 : cardIndex
}

/**
 * Aplica o move local antes do IPC para o card não "pular" na tela. O índice
 * é limitado ao tamanho da lista de destino (sem contar a própria tarefa).
 */
export function moveTaskOptimistically(
  state: OrganizerState,
  taskId: string,
  lista: OrganizerListId,
  indice: number
): OrganizerState {
  const task = state.tarefas.find((item) => item.id === taskId)
  if (!task) throw new Error('Tarefa não encontrada.')
  const targetLength = state.tarefas.filter(
    (item) => item.lista === lista && item.id !== taskId
  ).length
  return {
    ...state,
    tarefas: moveTask(
      state.tarefas,
      taskId,
      lista,
      clampDropIndex(indice, targetLength),
      task.versao
    )
  }
}

/** Insere/atualiza uma tarefa e revalida o snapshot inteiro (renderer não confia no main). */
export function upsertTask(state: OrganizerState, task: OrganizerTask): OrganizerState {
  const exists = state.tarefas.some((item) => item.id === task.id)
  const tarefas = exists
    ? state.tarefas.map((item) => (item.id === task.id ? task : item))
    : [...state.tarefas, task]
  return normalizeOrganizerState({ ...state, tarefas })
}

export function removeTaskFromState(state: OrganizerState, taskId: string): OrganizerState {
  return normalizeOrganizerState({
    ...state,
    tarefas: state.tarefas.filter((task) => task.id !== taskId)
  })
}

/** Converte `YYYY-MM-DD` em `DD/MM/AAAA` sem criar `Date` (evita fuso). */
export function formatDateBr(value: string | null | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ''
  const [ano, mes, dia] = value.split('-')
  return `${dia}/${mes}/${ano}`
}

/** Tags digitadas como texto livre; respeita os mesmos limites do contrato. */
export function parseTags(input: string): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const raw of input.split(',')) {
    const tag = raw.trim().slice(0, ORGANIZER_LIMITS.tag)
    if (!tag) continue
    const key = tag.toLocaleLowerCase('pt-BR')
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= ORGANIZER_LIMITS.tags) break
  }
  return tags
}

export function serializeTags(tags: readonly string[]): string {
  return tags.join(', ')
}

/** Posições do menu "Mover para": início/fim de cada uma das quatro listas. */
export interface KanbanMoveTarget {
  value: string
  lista: OrganizerListId
  indice: 'inicio' | 'fim'
  label: string
}

export function buildMoveTargets(listaAtual: OrganizerListId): KanbanMoveTarget[] {
  const output: KanbanMoveTarget[] = []
  for (const coluna of KANBAN_COLUMNS) {
    for (const indice of ['inicio', 'fim'] as const) {
      if (coluna.id === listaAtual && indice === 'inicio') continue
      output.push({
        value: `${coluna.id}:${indice}`,
        lista: coluna.id,
        indice,
        label: `${coluna.titulo} — ${indice === 'inicio' ? 'início' : 'fim'}`
      })
    }
  }
  return output
}

export function parseMoveTarget(
  value: string
): { lista: OrganizerListId; indice: 'inicio' | 'fim' } | null {
  const [lista, indice] = value.split(':')
  if (!KANBAN_COLUMNS.some((coluna) => coluna.id === lista)) return null
  if (indice !== 'inicio' && indice !== 'fim') return null
  return { lista: lista as OrganizerListId, indice }
}
