/**
 * Guarda anti-dispersão (T3 - Assistente Executivo).
 * Impede novas frentes, tarefas e sobrecarga irreal.
 *
 * Regras:
 * 1. WIP por frente: no máximo 1 tarefa em `executando` (configurável 1–2);
 *    acima disso, bloquear novo "começar" e sugerir concluir/parar.
 * 2. Marco aberto manda: se a frente ativa tem marco aberto, não abrir nova
 *    frente/projeto antes de concluir ou congelar o marco.
 * 3. Sobrecarga irreal: se o plano do dia excede a capacidade, recusar e
 *    propor cortes por prioridade; nunca "espremer" tarefas.
 * 4. Respiro: não permitir blocos colados sem margem; não aceitar dia sem pausa.
 * 5. Tarefa travada: tarefa parada há > 7 dias exige decisão antes de voltar ao plano.
 */

import type {
  OrganizerState,
  OrganizerTask,
  OrganizerFrente,
  OrganizerMilestone,
  OrganizerPriority
} from '../../shared/organizador'

/** Resultado estruturado da verificação de dispersão */
export interface DispersionCheckResult {
  /** Se a ação é permitida */
  permitido: boolean
  /** Motivos da recusa (se negado) ou confirmações (se permitido) */
  motivos: string[]
  /** Sugestões de ação para resolver as restrições */
  sugestoes: string[]
}

/** Configuração do guarda anti-dispersão */
export interface DispersionGuardConfig {
  /** Máximo de tarefas em executando por frente (padrão 1) */
  wipPerFront?: number
  /** Limite máximo de tarefas em executando global */
  maxTotalRunning?: number
  /** Dias para considerar tarefa travada */
  staleDays?: number
  /** Horas máximas de foco por dia */
  maxFocusHours?: number
}

/** Prioridade numérica para ordenação */
const priorityWeight: Record<OrganizerPriority, number> = {
  baixa: 1,
  media: 2,
  alta: 3,
  critica: 4
}

/**
 * Verifica se é permitido criar uma nova frente.
 * Regra: uma frente só entra em "ativa" se tiver marco aberto e tempo alocado.
 */
export function checkNewFrente(
  frentes: OrganizerFrente[],
  marcos: OrganizerMilestone[],
  _config: DispersionGuardConfig = {}
): DispersionCheckResult {
  const motivos: string[] = []
  const sugestoes: string[] = []

  const openMilestones = marcos.filter((m) => m.status === 'aberto')

  if (openMilestones.length > 0) {
    motivos.push(`Existem ${openMilestones.length} marco(s) aberto(s).`)
    sugestoes.push('Conclua ou congele os marcos abertos antes de criar nova frente.')
  }

  const permitido = openMilestones.length === 0

  return {
    permitido,
    motivos,
    sugestoes
  }
}

/**
 * Verifica se é permitido mover ou criar uma tarefa em uma frente.
 * Regra: WIP por frente não pode exceder o limite.
 */
export function checkTaskInFrente(
  task: OrganizerTask,
  tasks: OrganizerTask[],
  frente: OrganizerFrente,
  config: DispersionGuardConfig = {}
): DispersionCheckResult {
  const motivos: string[] = []
  const sugestoes: string[] = []

  const wipPerFront = config.wipPerFront ?? 1
  const maxTotalRunning = config.maxTotalRunning ?? 3

  // Contar tarefas em executando nesta frente
  const runningInFront = tasks.filter(
    (t) => t.frenteId === frente.id && t.lista === 'executando'
  ).length

  // Contar total de tarefas em executando
  const totalRunning = tasks.filter((t) => t.lista === 'executando').length

  if (task.lista === 'executando' && runningInFront >= wipPerFront) {
    motivos.push(
      `Frente "${frente.nome}" já tem ${runningInFront} tarefa(s) em executando (limite: ${wipPerFront}).`
    )
    // Encontrar tarefas em executando para sugerir conclusão
    const runningTasks = tasks
      .filter((t) => t.frenteId === frente.id && t.lista === 'executando')
      .sort((a, b) => priorityWeight[a.prioridade] - priorityWeight[b.prioridade])
    if (runningTasks.length > 0) {
      sugestoes.push(
        `Conclua ou pause a tarefa "${runningTasks[0]!.titulo}" antes de iniciar nova.`
      )
    }
  }

  if (task.lista === 'executando' && totalRunning >= maxTotalRunning) {
    motivos.push(`Total de ${totalRunning} tarefa(s) em execução (limite: ${maxTotalRunning}).`)
    sugestoes.push('Pare uma tarefa antes de iniciar outra.')
  }

  const permitido =
    task.lista !== 'executando' || (runningInFront < wipPerFront && totalRunning < maxTotalRunning)

  return {
    permitido,
    motivos,
    sugestoes
  }
}

/**
 * Verifica se é permitido abrir uma nova frente/projeto.
 * Combina as regras de WIP e marcos abertos.
 */
export function checkOpenNewFront(
  frentes: OrganizerFrente[],
  marcos: OrganizerMilestone[],
  tasks: OrganizerTask[],
  config: DispersionGuardConfig = {}
): DispersionCheckResult {
  const motivos: string[] = []
  const sugestoes: string[] = []

  // Verificar marcos abertos
  const openMilestones = marcos.filter((m) => m.status === 'aberto')
  if (openMilestones.length > 0) {
    motivos.push(`Existem ${openMilestones.length} marco(s) aberto(s).`)
    sugestoes.push('Conclua ou congele os marcos abertos antes de criar nova frente.')
  }

  // Verificar WIP total
  const totalRunning = tasks.filter((t) => t.lista === 'executando').length
  const maxTotalRunning = config.maxTotalRunning ?? 3
  if (totalRunning >= maxTotalRunning) {
    motivos.push(`Total de ${totalRunning} tarefa(s) em execução (limite: ${maxTotalRunning}).`)
    sugestoes.push('Conclua alguma tarefa em execução antes de abrir nova frente.')
  }

  const permitido = openMilestones.length === 0 && totalRunning < maxTotalRunning

  return {
    permitido,
    motivos,
    sugestoes
  }
}

/**
 * Verifica se o plano do dia não excede a capacidade.
 * Regra: não pode criar plano irreal (mais de 8h de blocos, menos de 15min de respiro).
 */
export function checkDailyPlanCapacity(
  planBlocks: { tipo: string; duracaoMin: number }[],
  config: DispersionGuardConfig = {}
): DispersionCheckResult {
  const motivos: string[] = []
  const sugestoes: string[] = []

  const maxFocusHours = config.maxFocusHours ?? 6
  const maxFocusMinutes = maxFocusHours * 60

  // Calcular total de minutos
  const totalMinutes = planBlocks.reduce((sum, b) => sum + b.duracaoMin, 0)
  const focusMinutes = planBlocks
    .filter((b) => b.tipo === 'foco')
    .reduce((sum, b) => sum + b.duracaoMin, 0)

  // Verificar se excede 8h de trabalho
  if (totalMinutes > 8 * 60) {
    motivos.push(`Plano totaliza ${Math.round(totalMinutes / 60)}h, acima do dia útil de 8h.`)
    sugestoes.push('Remova tarefas menores ou adie para outro dia.')
  }

  // Verificar foco excessivo
  if (focusMinutes > maxFocusMinutes) {
    motivos.push(
      `Foco totaliza ${Math.round(focusMinutes / 60)}h, acima do limite de ${maxFocusHours}h.`
    )
    sugestoes.push('Converta tarefas de alta prioridade para compromisso ou adie tarefas menores.')
  }

  const permitido = totalMinutes <= 8 * 60 && focusMinutes <= maxFocusMinutes

  return {
    permitido,
    motivos,
    sugestoes
  }
}

/**
 * Verifica se uma tarefa travada (> 7 dias) precisa de decisão.
 * Retorna array com tarefas travadas e sugestões.
 */
export function checkStaleTasks(
  tasks: OrganizerTask[],
  agora: string | Date,
  config: DispersionGuardConfig = {}
): { staleTasks: OrganizerTask[]; motivos: string[]; sugestoes: string[][] } {
  const staleDays = config.staleDays ?? 7
  const staleMs = staleDays * 24 * 60 * 60 * 1_000
  const now = agora instanceof Date ? agora.getTime() : Date.parse(agora)

  const staleTasks: OrganizerTask[] = []
  const motivos: string[] = []
  const sugestoes: string[][] = []

  for (const task of tasks) {
    if (task.lista === 'finalizado' || task.lista === 'pronto') continue

    const movedAt = Date.parse(task.movidaEm)
    if (!Number.isFinite(movedAt)) continue

    const diasParada = Math.floor((now - movedAt) / staleMs)
    if (diasParada >= staleDays) {
      staleTasks.push(task)
      motivos.push(`Tarefa "${task.titulo}" está sem movimento há ${diasParada} dias.`)
      sugestoes.push([
        'Executar: retome agora',
        'Agendar: defina prazo',
        'Congelar: pause ou conclua parcialmente'
      ])
    }
  }

  return { staleTasks, motivos, sugestoes }
}

/**
 * Verifica se o dia possui respiro adequado entre blocos.
 */
export function checkDailyRespiro(
  blocks: { inicio: string; fim: string; tipo: string }[],
  minRespiroMinutes: number = 15
): DispersionCheckResult {
  const motivos: string[] = []
  const sugestoes: string[] = []

  if (blocks.length < 2) {
    return {
      permitido: true,
      motivos: [],
      sugestoes: ['Dia com apenas um bloco - suficiente respiro.']
    }
  }

  let hasRespiroIssue = false
  for (let i = 1; i < blocks.length; i++) {
    const prevEnd = blocks[i - 1]!.fim
    const currStart = blocks[i]!.inicio
    const gapMinutes = timeDiffMinutes(prevEnd, currStart)
    if (gapMinutes < minRespiroMinutes) {
      hasRespiroIssue = true
      break
    }
  }

  if (hasRespiroIssue) {
    motivos.push('Blocos muito próximos sem margem de respiro.')
    sugestoes.push('Adicione intervalos de 15 min entre blocos de foco.')
  }

  return {
    permitido: !hasRespiroIssue,
    motivos,
    sugestoes
  }
}

/** Helper: diferença em minutos entre dois horários */
function timeDiffMinutes(end: string, start: string): number {
  const endParts = end.split(':')
  const startParts = start.split(':')
  const endH = Number(endParts[0])
  const endM = endParts[1] ? Number(endParts[1]) : 0
  const startH = Number(startParts[0])
  const startM = startParts[1] ? Number(startParts[1]) : 0
  return endH * 60 + endM - (startH * 60 + startM)
}

/**
 * Verificação completa de dispersão.
 * Combina todas as regras para decidir se uma ação é permitida.
 */
export function checkDispersion(
  state: OrganizerState,
  action: 'novaFrente' | 'novaTarefa' | 'novoPlano' | 'qualquer',
  details?: {
    frenteId?: string
    taskId?: string
    blocks?: { tipo: string; duracaoMin: number }[]
  },
  config: DispersionGuardConfig = {}
): DispersionCheckResult {
  const allMotivos: string[] = []
  const allSugestoes: string[] = []

  // Verificar tarefas travadas
  const staleResult = checkStaleTasks(state.tarefas, new Date().toISOString(), config)
  if (staleResult.staleTasks.length > 0) {
    allMotivos.push(...staleResult.motivos)
    for (const sugestao of staleResult.sugestoes) {
      allSugestoes.push(...sugestao)
    }
  }

  if (action === 'novaFrente') {
    const result = checkOpenNewFront(state.frentes, state.marcos, state.tarefas, config)
    allMotivos.push(...result.motivos)
    allSugestoes.push(...result.sugestoes)
    return {
      permitido: result.permitido && staleResult.staleTasks.length === 0,
      motivos: allMotivos,
      sugestoes: allSugestoes
    }
  }

  if (action === 'novaTarefa' && details?.frenteId) {
    const frente = state.frentes.find((f) => f.id === details.frenteId)
    if (!frente) {
      return {
        permitido: false,
        motivos: ['Frente não encontrada.'],
        sugestoes: ['Selecione uma frente válida.']
      }
    }

    const task = state.tarefas.find((t) => t.id === details.taskId)
    if (task) {
      const result = checkTaskInFrente(task, state.tarefas, frente, config)
      allMotivos.push(...result.motivos)
      allSugestoes.push(...result.sugestoes)
    }

    // Verificar marcos abertos
    const openMilestones = state.marcos.filter(
      (m) => m.status === 'aberto' && m.frenteId !== details.frenteId
    )
    if (openMilestones.length > 0) {
      // Check if the task's frente already has an open milestone
      const frenteOpenMilestone = state.marcos.find(
        (m) => m.status === 'aberto' && m.frenteId === details.frenteId
      )
      if (!frenteOpenMilestone) {
        allMotivos.push('Outras frentes têm marcos abertos. Complete-os primeiro.')
        allSugestoes.push('Conclua os marcos de outras frentes antes de criar nova tarefa.')
      }
    }

    return {
      permitido: allMotivos.length === 0,
      motivos: allMotivos.length > 0 ? allMotivos : ['Tudo permitido.'],
      sugestoes: allSugestoes
    }
  }

  if (action === 'novoPlano' && details?.blocks) {
    const result = checkDailyPlanCapacity(details.blocks, config)
    allMotivos.push(...result.motivos)
    allSugestoes.push(...result.sugestoes)
    return {
      permitido: result.permitido && staleResult.staleTasks.length === 0,
      motivos: allMotivos,
      sugestoes: allSugestoes
    }
  }

  // Para "qualquer" - verificação completa
  const staleCheck = staleResult.staleTasks.length > 0
  const openMilestones = state.marcos.filter((m) => m.status === 'aberto')
  const totalRunning = state.tarefas.filter((t) => t.lista === 'executando').length

  if (staleCheck || openMilestones.length > 0 || totalRunning >= (config.maxTotalRunning ?? 3)) {
    if (staleCheck) {
      allMotivos.push(...staleResult.motivos)
      allSugestoes.push(...staleResult.sugestoes.flatMap((s) => s))
    }
    if (openMilestones.length > 0) {
      allMotivos.push(`Existem ${openMilestones.length} marco(s) aberto(s).`)
      allSugestoes.push('Conclua ou congele os marcos abertos.')
    }
    if (totalRunning >= (config.maxTotalRunning ?? 3)) {
      allMotivos.push(`Total de ${totalRunning} tarefa(s) em execução.`)
      allSugestoes.push('Pare uma tarefa antes de continuar.')
    }

    return {
      permitido: false,
      motivos: allMotivos,
      sugestoes: allSugestoes
    }
  }

  return {
    permitido: true,
    motivos: ['Tudo permitido.'],
    sugestoes: []
  }
}
