/**
 * Cobrança diária (T4 - Assistente Executivo).
 * Comparar plano do dia com o estado real do board.
 *
 * Calcula: planejadas, concluídas, taxa de conclusão, tarefas movidas de volta,
 * tarefas sem movimento, WIP estourado, prazos vencidos.
 * Aponta gargalos concretos a partir de dados reais.
 * Sugerir a MIT do dia seguinte.
 */

import type { OrganizerState, OrganizerDailyReview, OrganizerTask } from '../../shared/organizador'
import { isOrganizerDate } from '../../shared/organizador'

/** Resultado da análise de revisão diária */
export interface DailyReviewAnalysis {
  data: string
  planejadas: number
  concluidas: number
  taxaConclusao: number
  gargalos: string[]
  tarefasMovidasVoltar: string[]
  tarefasSemMovimento: string[]
  wipEstourado: boolean
  prazosVencidos: string[]
  mitProximoDiaTaskId: string | null
  observacoes: string
}

/**
 * Gera a revisão do dia comparando plano com execução.
 * @param state Estado atual do organizador
 * @param data Date string do dia a revisar (formato YYYY-MM-DD)
 * @param config Configurações adicionais
 */
export function generateDailyReview(
  state: OrganizerState,
  data: string,
  config?: {
    prazoBufferDays?: number
  }
): OrganizerDailyReview {
  const analysis = analyzeDailyExecution(state, data, config)

  return {
    data: analysis.data,
    planejadas: analysis.planejadas,
    concluidas: analysis.concluidas,
    taxaConclusao: analysis.taxaConclusao,
    gargalos: analysis.gargalos,
    mitProximoDiaTaskId: analysis.mitProximoDiaTaskId,
    observacoes: analysis.observacoes,
    criadoEm: new Date().toISOString()
  }
}

/**
 * Análise detalhada da execução do dia.
 */
export function analyzeDailyExecution(
  state: OrganizerState,
  data: string,
  config?: { prazoBufferDays?: number }
): DailyReviewAnalysis {
  const prazoBuffer = config?.prazoBufferDays ?? 0
  const now = Date.now()

  // Encontrar plano do dia
  const plan = state.planos.find((p) => p.data === data)

  // Contar tarefas planejadas (blocos com taskId)
  const plannedTasks =
    plan?.blocos
      .filter((b) => b.taskId)
      .map((b) => b.taskId as string)
      .filter(Boolean) ?? []

  // Encontrar tarefas concluídas no dia (status finalizado/pronto com data de atualização na mesma data)
  const completedTasks = state.tarefas.filter((t) => {
    if (t.lista !== 'finalizado' && t.lista !== 'pronto') return false
    if (!t.atualizadaEm) return false
    return t.atualizadaEm.startsWith(data)
  })

  const planejadas = plannedTasks.length
  const concluidas = completedTasks.length

  // Taxa de conclusão
  const taxaConclusao = planejadas > 0 ? Math.min(1, concluidas / planejadas) : 0

  // Tarefas planejadas que não foram concluídas
  const incompletePlanned = plannedTasks.filter((id) => !completedTasks.some((t) => t.id === id))

  // Tarefas movidas de volta (executando -> backlog/pronto)
  const movedBack = incompletePlanned.filter((id) => !completedTasks.some((t) => t.id === id))

  // Tarefas sem movimento por mais de 7 dias
  const staleTasks: string[] = []
  const staleMs = 7 * 24 * 60 * 60 * 1_000
  for (const task of state.tarefas) {
    if (task.lista === 'finalizado' || task.lista === 'pronto') continue
    const lastMoved = Date.parse(task.movidaEm)
    if (!Number.isFinite(lastMoved)) continue
    const daysIdle = (now - lastMoved) / staleMs
    if (daysIdle >= 7) {
      staleTasks.push(`${task.titulo} (${Math.floor(daysIdle)} dias sem movimento)`)
    }
  }

  // WIP estourado (mais de 1 em executando por frente)
  let wipEstourado = false
  const wipGargalos: string[] = []
  const tasksByFront: Record<string, OrganizerTask[]> = {}
  for (const task of state.tarefas.filter((t) => t.lista === 'executando')) {
    if (!tasksByFront[task.frenteId]) tasksByFront[task.frenteId] = []
    const arr = tasksByFront[task.frenteId]!
    arr.push(task)
  }
  for (const [frontId, tasks] of Object.entries(tasksByFront)) {
    if (tasks.length > 1) {
      wipEstourado = true
      const front = state.frentes.find((f) => f.id === frontId)
      wipGargalos.push(
        `${front?.nome ?? frontId}: ${tasks.length} tarefas em executando (${tasks.map((t) => t.titulo).join(', ')})`
      )
    }
  }

  // Tarefas com prazo vencido
  const prazosVencidos: string[] = []
  const bufferMs = prazoBuffer * 24 * 60 * 60 * 1_000
  for (const task of state.tarefas) {
    if (!task.prazoEm) continue
    if (task.lista === 'finalizado' || task.lista === 'pronto') continue
    const deadline = Date.parse(task.prazoEm)
    if (!Number.isFinite(deadline)) continue
    if (now + bufferMs >= deadline) {
      prazosVencidos.push(`${task.titulo} (prazo: ${task.prazoEm})`)
    }
  }

  // Gargalos identificados
  const gargalos: string[] = []
  if (wipEstourado) {
    gargalos.push(...wipGargalos)
  }
  if (staleTasks.length > 0) {
    gargalos.push(...staleTasks.map((t) => `Travado: ${t}`))
  }
  if (prazosVencidos.length > 0) {
    gargalos.push(...prazosVencidos.map((t) => `Prazo vencido: ${t}`))
  }
  if (movedBack.length > 0 && movedBack.length < planejadas) {
    gargalos.push(`Replanejamento: ${movedBack.length} tarefas não concluídas`)
  }

  // Sugerir MIT do dia seguinte
  const mitTask = pickNextMit(state, wipEstourado ? undefined : wipGargalos)

  // Observações
  const observacoes = !plan
    ? 'Nenhum plano diário encontrado para este dia.'
    : gargalos.length === 0
      ? concluidas === planejadas
        ? 'Dia bem estruturado: todas as tarefas planejadas concluídas.'
        : `Planejamento real: ${concluidas}/${planejadas} concluídas (${Math.round(taxaConclusao * 100)}%).`
      : `Encontrados ${gargalos.length} ponto(s) a revisar.`

  return {
    data,
    planejadas,
    concluidas,
    taxaConclusao,
    gargalos,
    tarefasMovidasVoltar: movedBack,
    tarefasSemMovimento: staleTasks,
    wipEstourado,
    prazosVencidos,
    mitProximoDiaTaskId: mitTask?.id ?? null,
    observacoes
  }
}

/**
 * Seleciona a MIT do dia seguinte baseada em prioridade, marco aberto e prazo.
 */
function pickNextMit(
  state: OrganizerState,
  blockedGargalos: string[] | undefined
): OrganizerTask | null {
  // Se há gargalos de WIP, priorizar resolução
  if (blockedGargalos && blockedGargalos.length > 0) {
    const wipTasks = state.tarefas.filter((t) => t.lista === 'executando')
    const byPriority = [...wipTasks].sort(
      (a, b) => priorityWeight[b.prioridade] - priorityWeight[a.prioridade]
    )
    if (byPriority.length > 0) return byPriority[0]!
  }

  // MIT padrão: primeira tarefa de foco não finalizada com prioridade alta
  const activeFrentes = new Set(state.frentes.filter((f) => f.ativa).map((f) => f.id))
  const openMilestones = new Set(state.marcos.filter((m) => m.status === 'aberto').map((m) => m.id))

  const candidates = state.tarefas
    .filter(
      (t) => t.lista !== 'finalizado' && t.lista !== 'pronto' && activeFrentes.has(t.frenteId)
    )
    .sort((a, b) => {
      // Prioridade primeiro
      const pDiff = priorityWeight[b.prioridade] - priorityWeight[a.prioridade]
      if (pDiff !== 0) return pDiff

      // Marco aberto depois
      const aHasMilestone = a.milestoneId && openMilestones.has(a.milestoneId)
      const bHasMilestone = b.milestoneId && openMilestones.has(b.milestoneId)
      if (aHasMilestone !== bHasMilestone) return bHasMilestone ? 1 : -1

      // Prazo mais próximo
      const aDeadline = a.prazoEm ?? '9999-12-31'
      const bDeadline = b.prazoEm ?? '9999-12-31'
      return aDeadline.localeCompare(bDeadline)
    })

  return candidates[0] ?? null
}

/** Prioridade numérica */
const priorityWeight: Record<'baixa' | 'media' | 'alta' | 'critica', number> = {
  baixa: 1,
  media: 2,
  alta: 3,
  critica: 4
}

/**
 * Verifica se a data é válida para revisão.
 */
export function isValidReviewDate(data: string): boolean {
  return isOrganizerDate(data)
}
