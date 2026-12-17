/**
 * Revisão macro semanal (T5 - Assistente Executivo).
 * Auditar projetos e forçar decisão sobre tarefas travadas há mais de 7 dias.
 *
 * Por frente: concluídas, abertas, marcos abertos, progresso percebido.
 * Listar tarefas travadas e exigir decisão: executar, agendar ou congelar.
 */

import type {
  OrganizerState,
  OrganizerWeeklyReview,
  OrganizerWeeklyReviewFront,
  OrganizerWeeklyStaleTask,
  OrganizerTask,
  OrganizerFrente,
  OrganizerMilestone,
  StaleDecision
} from '../../shared/organizador'
import { isOrganizerDate } from '../../shared/organizador'

/** Resultado da análise de revisão semanal */
export interface WeeklyReviewAnalysis {
  semanaInicio: string
  porFrente: OrganizerWeeklyReviewFront[]
  tarefasTravadas: OrganizerWeeklyStaleTask[]
  criadoEm: string
}

/** Decisão para tarefa travada */
export interface StaleTaskDecision {
  taskId: string
  decisao: StaleDecision
  justificativa?: string
}

/** Configuração da revisão semanal */
export interface WeeklyReviewConfig {
  staleDays?: number
  maxDecisoesPorRevisao?: number
}

/**
 * Gera a revisão semanal.
 * @param state Estado atual do organizador
 * @param semanaInicio Data de início da semana (formato YYYY-MM-DD)
 * @param config Configurações adicionais
 */
export function generateWeeklyReview(
  state: OrganizerState,
  semanaInicio: string,
  config: WeeklyReviewConfig = {}
): OrganizerWeeklyReview {
  const analysis = analyzeWeeklyState(state, semanaInicio, config)

  return {
    semanaInicio: analysis.semanaInicio,
    porFrente: analysis.porFrente,
    tarefasTravadas: analysis.tarefasTravadas,
    criadoEm: new Date().toISOString()
  }
}

/**
 * Análise detalhada do estado semanal.
 */
export function analyzeWeeklyState(
  state: OrganizerState,
  semanaInicio: string,
  config: WeeklyReviewConfig = {}
): WeeklyReviewAnalysis {
  const staleDays = config.staleDays ?? 7
  // const maxDecisoes = config.maxDecisoesPorRevisao ?? 3  // não usado ativamente

  // Calcular fim da semana (7 dias depois)
  const fimSemana = new Date(semanaInicio)
  fimSemana.setDate(fimSemana.getDate() + 7)
  // const fimStr = fimSemana.toISOString().split('T')[0]  // não usado

  // Análise por frente
  const porFrente: OrganizerWeeklyReviewFront[] = []

  for (const frente of state.frentes) {
    if (!frente.ativa) continue

    const frenteTasks = state.tarefas.filter((t) => t.frenteId === frente.id)
    const concluidas = frenteTasks.filter(
      (t) => t.lista === 'finalizado' || t.lista === 'pronto'
    ).length
    const abertas = frenteTasks.filter(
      (t) => t.lista !== 'finalizado' && t.lista !== 'pronto'
    ).length

    const marcosAbertos = state.marcos.filter(
      (m) => m.frenteId === frente.id && m.status === 'aberto'
    ).length

    porFrente.push({
      frenteId: frente.id,
      concluidas,
      abertas,
      marcosAbertos
    })
  }

  // Tarefas travadas (> 7 dias sem movimento)
  const now = Date.now()
  const staleMs = staleDays * 24 * 60 * 60 * 1_000

  const tarefasTravadas: OrganizerWeeklyStaleTask[] = []

  for (const task of state.tarefas) {
    if (task.lista === 'finalizado' || task.lista === 'pronto') continue

    const lastMoved = Date.parse(task.movidaEm)
    if (!Number.isFinite(lastMoved)) continue

    const diasParada = Math.floor((now - lastMoved) / staleMs)

    if (diasParada >= staleDays) {
      tarefasTravadas.push({
        taskId: task.id,
        diasParada: diasParada,
        decisao: null
      })
    }
  }

  // Limitar número de tarefas
  const limit = Math.min(tarefasTravadas.length, 50)

  return {
    semanaInicio,
    porFrente,
    tarefasTravadas: tarefasTravadas.slice(0, limit),
    criadoEm: new Date().toISOString()
  }
}

/**
 * Propõe até 3 decisões práticas para tarefas travadas.
 * Prioriza tarefas de alta prioridade e em frentes com marcos abertos.
 */
export function proposeStaleDecisions(
  state: OrganizerState,
  revisoesAnteriores: OrganizerWeeklyReview[],
  maxDecisoes: number = 3
): { taskId: string; decisao: StaleDecision; razon: string }[] {
  const staleDays = 7
  const staleMs = staleDays * 24 * 60 * 60 * 1_000
  const now = Date.now()

  // Encontrar tarefas travadas não resolvidas
  const revisoesIds = new Set(
    revisoesAnteriores.flatMap((r) => r.tarefasTravadas.map((t) => t.taskId))
  )
  revisoesIds.forEach((id) => id) // just to use the variable

  const travadas = state.tarefas
    .filter((t) => {
      if (t.lista === 'finalizado' || t.lista === 'pronto') return false
      const lastMoved = Date.parse(t.movidaEm)
      if (!Number.isFinite(lastMoved)) return false
      const dias = Math.floor((now - lastMoved) / staleMs)
      return dias >= staleDays && !revisoesIds.has(t.id)
    })
    .sort((a, b) => priorityWeight[b.prioridade] - priorityWeight[a.prioridade])

  const result: { taskId: string; decisao: StaleDecision; razon: string }[] = []

  for (const task of travadas) {
    if (result.length >= maxDecisoes) break

    const frente = state.frentes.find((f) => f.id === task.frenteId)
    const openMilestone = state.marcos.find(
      (m) => m.frenteId === task.frenteId && m.status === 'aberto'
    )

    // Decidir e gerar razão
    const decisao = decideStaleTask(task, openMilestone, frente, staleMs, now)
    const razon = generateStaleReason(task, openMilestone, frente, staleMs, now)

    result.push({ taskId: task.id, decisao, razon })
  }

  return result
}

function decideStaleTask(
  task: OrganizerTask,
  openMilestone: OrganizerMilestone | undefined,
  frente: OrganizerFrente | undefined,
  staleMs: number,
  now: number
): StaleDecision {
  if (openMilestone) return 'executar'
  if (task.prioridade === 'critica') return 'executar'
  if (!task.prazoEm) return 'agendar'

  const deadline = Date.parse(task.prazoEm)
  const diasRestantes = deadline ? Math.ceil((deadline - now) / staleMs) : null
  if (diasRestantes !== null && diasRestantes <= 0) return 'executar'

  return 'agendar'
}

function generateStaleReason(
  task: OrganizerTask,
  openMilestone: OrganizerMilestone | undefined,
  frente: OrganizerFrente | undefined,
  staleMs: number,
  now: number
): string {
  if (openMilestone) {
    return `Frente "${frente?.nome ?? 'desconhecida'}" tem marco aberto "${openMilestone.titulo}".`
  }
  if (task.prioridade === 'critica') return 'Tarefa de prioridade crítica.'
  if (!task.prazoEm) return 'Sem prazo definido. Defina uma data para prosseguir.'

  const deadline = Date.parse(task.prazoEm)
  const diasRestantes = deadline ? Math.ceil((deadline - now) / staleMs) : null
  if (diasRestantes !== null && diasRestantes <= 0) {
    return `Prazo vencido há ${Math.abs(diasRestantes)} dias.`
  }
  return 'Defina prazo para prosseguir.'
}

/** Prioridade numérica */
const priorityWeight: Record<'baixa' | 'media' | 'alta' | 'critica', number> = {
  baixa: 1,
  media: 2,
  alta: 3,
  critica: 4
}

/**
 * Verifica se a data é válida para início de semana.
 */
export function isValidWeekStart(data: string): boolean {
  return isOrganizerDate(data)
}

/**
 * Verifica se uma revisão já tem decisão registrada para uma tarefa travada.
 */
export function hasStaleDecision(revisao: OrganizerWeeklyReview, taskId: string): boolean {
  const task = revisao.tarefasTravadas.find((t) => t.taskId === taskId)
  return task?.decisao !== null
}

/**
 * Aplica uma decisão a uma tarefa travada.
 * Atualiza o estado com a decisão registrada.
 */
export function applyStaleDecision(
  state: OrganizerState,
  taskId: string,
  decisao: StaleDecision
): OrganizerState {
  // Encontrar a revisão mais recente
  const latestReview = state.revisoesSemanais[state.revisoesSemanais.length - 1]

  if (!latestReview) {
    // Criar nova revisão se não existir
    return state
  }

  // Atualizar a tarefa travada com a decisão
  const updatedTravadas = latestReview.tarefasTravadas.map((t) =>
    t.taskId === taskId ? { ...t, decisao } : t
  )

  const updatedReview = {
    ...latestReview,
    tarefasTravadas: updatedTravadas
  }

  const updatedRevisoes = [...state.revisoesSemanais.slice(0, -1), updatedReview]

  return {
    ...state,
    revisoesSemanais: updatedRevisoes
  }
}

/**
 * Obtém o progresso percebido de uma frente.
 * Retorna descrição qualitativa baseada em dados reais.
 */
export function getFrontProgress(
  frente: OrganizerFrente,
  tasks: OrganizerTask[],
  milestones: OrganizerMilestone[]
): string {
  const frenteTasks = tasks.filter((t) => t.frenteId === frente.id)
  const total = frenteTasks.length
  const concluidas = frenteTasks.filter(
    (t) => t.lista === 'finalizado' || t.lista === 'pronto'
  ).length

  const frenteMilestones = milestones.filter((m) => m.frenteId === frente.id)
  const marcosConcluidos = frenteMilestones.filter((m) => m.status === 'concluido').length
  const marcosAbertos = frenteMilestones.filter((m) => m.status === 'aberto').length

  if (total === 0 && frenteMilestones.length === 0) {
    return 'Sem atividade registrada.'
  }

  if (total > 0) {
    const pct = total > 0 ? Math.round((concluidas / total) * 100) : 0
    const milestoneInfo = marcosAbertos > 0 ? ` Marco aberto: ${marcosAbertos}` : ''
    return `${pct}% concluídas (${concluidas}/${total})${milestoneInfo}`
  }

  return `${marcosConcluidos}/${frenteMilestones.length} marcos concluídos`
}
