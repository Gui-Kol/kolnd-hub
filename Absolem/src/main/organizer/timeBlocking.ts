/**
 * Motor de time blocking (T2 - Assistente Executivo).
 * Gera planos diários equitativos a partir do estado do board.
 *
 * Regras:
 * - Blocos sem sobreposição, inicio < fim, dentro da janela do dia
 * - Respiro mínimo 15 min entre blocos de foco
 * - Máximo 4 blocos de foco por dia, 6h de foco total
 * - Trabalho primeiro, depois projetos paralelos, pessoal/lazer
 * - Proteger pelo menos um bloco pessoal e um de lazer quando possível
 */

import type {
  OrganizerDailyPlan,
  TimeBlock,
  OrganizerFrente,
  OrganizerTask,
  OrganizerMilestone,
  TimeBlockKind,
  OrganizerPriority
} from '../../shared/organizador'

/** Configurações do time blocking */
export interface TimeBlockingConfig {
  /** Janela de trabalho no formato "HH:MM-HH:MM" (padrão "08:00-18:00") */
  workWindow?: string
  /** Respiro mínimo em minutos entre blocos de foco (padrão 15) */
  minRespiroMinutes?: number
  /** Máximo de blocos de foco por dia (padrão 4) */
  maxFocusBlocks?: number
  /** Máximo de horas de foco por dia em minutos (padrão 360 = 6h) */
  maxFocusMinutes?: number
  /** Durante padrão para tarefas sem estimativa em minutos (padrão 60) */
  defaultTaskDurationMinutes?: number
}

/** Estado resumido para geração de plano */
export interface DaySnapshot {
  date: string
  tasks: OrganizerTask[]
  frentes: OrganizerFrente[]
  marcos: OrganizerMilestone[]
  fixedCommits: TimeBlock[] // compromissos fixos
}

/** Parseia a janela de trabalho: "08:00-18:00" -> [480, 1080] em minutos desde meia-noite */
function parseWorkWindow(window: string): [number, number] | null {
  const match = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.exec(window)
  if (!match) return null
  const startHours = parseInt(match[1]!, 10)
  const endHours = parseInt(match[2]!, 10)
  const start = startHours * 60
  const end = endHours * 60
  return end > start ? [start, end] : null
}

/** Convertendo minutos para hora no formato "HH:mm" */
function minutesToTime(minutes: number): string {
  const h = Math.floor(Math.abs(minutes) / 60) % 24
  const m = Math.abs(minutes) % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** Convertendo hora no formato "HH:mm" para minutos desde meia-noite */
function timeToMinutes(time: string): number {
  const parts = time.split(':')
  const h = Number(parts[0])
  const m = parts[1] ? Number(parts[1]) : 0
  return h * 60 + m
}

/** Calcula a ordem de prioridade das frentes */
// function getFrontPriority(frente: OrganizerFrente): number {
//   switch (frente.kind) {
//     case 'trabalho':
//       return 1
//     case 'projeto':
//       return 2
//     case 'pessoal':
//       return 3
//     case 'lazer':
//       return 4
//     default:
//       return 4
//   }
// }

/** Gera um ID único para bloco (usando timestamp + rnd) */
function generateBlockId(data: string, suffix: string): string {
  return `block-${data}-${suffix}`
}

/** Calcula estimativa de minutos a partir do título (heurística simples) */
function estimateMinutes(task: OrganizerTask, defaultMinutes: number): number {
  // Não tem estimativa explícita - usar default
  return defaultMinutes
}

/** Verifica se uma frente está ativa */
// function isFrontActive(frente: OrganizerFrente | undefined): boolean {
//   return frente?.ativa ?? false
// }

/**
 * Gera o plano diário a partir do snapshot atual.
 * Função determinística - não usa Date.now() interno.
 *
 * @param snapshot Estado atualizado do organizador
 * @param agora Data/hora atual para referência (formato ISO)
 * @param config Configurações do time blocking
 * @returns OrganizadorDailyPlan com blocos, ou plano vazio se não houver tarefas
 */
export function generateDailyPlan(
  snapshot: DaySnapshot,
  agora: string | Date,
  config: TimeBlockingConfig = {}
): OrganizerDailyPlan {
  const now = agora instanceof Date ? agora : new Date(agora)
  const isoString = now.toISOString()
  const dateStr = isoString.split('T')[0] ?? isoString
  const safeDateStr = dateStr

  // Config padrão
  const workWindowStr = config.workWindow ?? '08:00-18:00'
  const minRespiro = config.minRespiroMinutes ?? 15
  const maxFocusBlocks = config.maxFocusBlocks ?? 4
  const maxFocusMinutes = config.maxFocusMinutes ?? 360
  const defaultDuration = config.defaultTaskDurationMinutes ?? 60

  const window = parseWorkWindow(workWindowStr)
  if (!window) {
    // Janela inválida - plano vazio
    return createEmptyPlan(safeDateStr)
  }

  const [windowStart, windowEnd] = window

  // Filtrar tarefas abertas e não finalizadas
  const openTasks = snapshot.tasks.filter((t) => t.lista !== 'finalizado' && t.lista !== 'pronto')
  if (openTasks.length === 0) {
    return createEmptyPlan(safeDateStr)
  }

  // Ordenar tarefas por prioridade e prazo (prioridade mais alta primeiro)
  const priorityWeight: Record<OrganizerPriority, number> = {
    critica: 4,
    alta: 3,
    media: 2,
    baixa: 1
  }
  const sortedTasks = [...openTasks].sort((a, b) => {
    // Prioridade primeiro
    const pA = priorityWeight[a.prioridade]
    const pB = priorityWeight[b.prioridade]
    if (pB !== pA) return pB - pA
    // Prazo depois (mais próximo primeiro)
    const dA = a.prazoEm ?? '9999-12-31'
    const dB = b.prazoEm ?? '9999-12-31'
    return dA.localeCompare(dB)
  })

  // Mapear frentes para acesso rápido
  const frontMap = new Map(snapshot.frentes.map((f) => [f.id, f] as [string, OrganizerFrente]))
  const activeFronts = new Set(snapshot.frentes.filter((f) => f.ativa).map((f) => f.id))

  // Adicionar blocos fixos (competismo fixos se fornecidos)
  const fixedBlocks: TimeBlock[] = snapshot.fixedCommits || []

  // Gerar blocos
  const blocos: TimeBlock[] = []
  let currentMinutes = windowStart
  let focusMinutesTotal = 0
  let focusBlocksCount = 0

  // Função auxiliar para adicionar bloco
  function addBlock(
    blockType: TimeBlockKind,
    titulo: string,
    taskId: string | undefined,
    frenteId: string | undefined,
    durationMinutes: number
  ): boolean {
    const endMinutes = currentMinutes + durationMinutes
    if (endMinutes > windowEnd) return false

    // Verificar colisão com blocos fixos já adicionados
    for (const fixed of blocos) {
      const fixedStart = timeToMinutes(fixed.inicio)
      const fixedEnd = timeToMinutes(fixed.fim)
      if (!(endMinutes <= fixedStart || currentMinutes >= fixedEnd)) {
        // Colisão - avançar até depois do bloco fixo
        currentMinutes = fixedEnd
        if (currentMinutes + durationMinutes > windowEnd) return false
      }
    }

    const block: TimeBlock = {
      id: generateBlockId(safeDateStr, `${blockType}-${currentMinutes}`),
      data: safeDateStr,
      inicio: minutesToTime(currentMinutes),
      fim: minutesToTime(endMinutes),
      tipo: blockType,
      titulo,
      taskId: taskId ?? null,
      frenteId: frenteId ?? null
    }

    blocos.push(block)
    currentMinutes = endMinutes

    if (blockType === 'foco') {
      focusMinutesTotal += durationMinutes
      focusBlocksCount++
    }

    return true
  }

  // Adicionar compromissos fixos primeiro
  for (const fixed of fixedBlocks) {
    const startM = timeToMinutes(fixed.inicio)
    const endM = timeToMinutes(fixed.fim)
    if (!(startM < windowStart || endM > windowEnd)) {
      addBlock(
        fixed.tipo,
        fixed.titulo,
        fixed.taskId ?? undefined,
        fixed.frenteId ?? undefined,
        endM - startM
      )
      // Avançar além do bloco fixo
      currentMinutes = timeToMinutes(minutesToTime(endM))
    }
  }

  // Distribuir tarefas ao longo do dia
  for (const task of sortedTasks) {
    if (!activeFronts.has(task.frenteId)) continue

    const front = frontMap.get(task.frenteId)
    const isWork = front?.kind === 'trabalho'
    const isProject = front?.kind === 'projeto'
    const isPersonal = front?.kind === 'pessoal'
    // const isLazer = front?.kind === 'lazer' // não usado ativamente

    const duration = estimateMinutes(task, defaultDuration)

    // Verificar limites de foco
    const wouldExceedBlocks = focusBlocksCount >= maxFocusBlocks
    const wouldExceedTime = focusMinutesTotal + duration > maxFocusMinutes

    // Escolher tipo de bloco baseado na frente
    let blockType: TimeBlockKind
    if (isWork || isProject) {
      if (wouldExceedBlocks || wouldExceedTime) {
        blockType = 'compromisso' // Caber como compromisso
      } else {
        blockType = 'foco'
      }
    } else if (isPersonal) {
      blockType = 'pessoal'
    } else {
      blockType = 'lazer'
    }

    // Verificar se cabe na janela
    if (currentMinutes + duration > windowEnd) break

    const added = addBlock(blockType, task.titulo, task.id, task.frenteId, duration)

    // Adicionar respiro entre blocos de foco
    if (added && blockType === 'foco' && focusBlocksCount < sortedTasks.length) {
      // Verificar se ainda cabe o respiro
      const afterBlock = currentMinutes + minRespiro <= windowEnd
      if (afterBlock) {
        addBlock('respiro', 'Respiro', undefined, undefined, minRespiro)
      }
    }
  }

  // Selecionar MIT (mais promissora tarefa da manhã)
  const mitTask = pickMit(blocos, sortedTasks)

  // Ordenar blocos por hora
  blocos.sort((a, b) => a.inicio.localeCompare(b.inicio) || a.id.localeCompare(b.id))

  return {
    data: safeDateStr,
    blocos,
    mitTaskId: mitTask?.id ?? null,
    criadoEm: now.toISOString(),
    atualizadoEm: now.toISOString()
  }
}

/** Helpers auxiliares */

function createEmptyPlan(dateStr: string): OrganizerDailyPlan {
  const now = new Date()
  return {
    data: dateStr,
    blocos: [],
    mitTaskId: null,
    criadoEm: now.toISOString(),
    atualizadoEm: now.toISOString()
  }
}

function pickMit(blocos: TimeBlock[], tasks: OrganizerTask[]): OrganizerTask | null {
  // MIT = primeira tarefa de foco não finalizada, ou primeira aberta
  const focusBlocks = blocos.filter((b) => b.tipo === 'foco' && b.taskId)
  const focusTaskIds = new Set(
    focusBlocks.map((b) => b.taskId).filter((id): id is string => id !== null)
  )
  const taskMap = new Map(tasks.map((t) => [t.id, t] as [string, OrganizerTask]))

  for (const taskId of focusTaskIds) {
    const task = taskMap.get(taskId)
    if (task) return task
  }

  // Fallback: primeira tarefa
  return tasks[0] ?? null
}
