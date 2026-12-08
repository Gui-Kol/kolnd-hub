// Tipos canônicos da suspensão de tarefas do Hub durante o jogo.
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `ram.ts`/`hwmon.ts`). Só a preferência é persistida; o estado da
// sessão (suspenso, contadores, última sessão) vive em memória no main.

/** Trabalho automático que pode ser evitado durante o jogo. */
export type GameSuspensionSkippedKind = 'ram-auto' | 'saude'

/** Contadores de trabalho evitado na sessão atual (e na última). */
export interface GameSuspensionSkippedCounts {
  'ram-auto': number
  saude: number
}

/** Preferência persistida: ligar a suspensão e o aviso de entrada (opt-in). */
export interface GameSuspensionPrefs {
  enabled: boolean
  notifyOnEnter: boolean
}

/** Resumo em memória da última sessão de suspensão encerrada. */
export interface GameSuspensionSession {
  startedAt: string
  endedAt: string
  skipped: GameSuspensionSkippedCounts
}

/**
 * Status completo entregue ao main/renderer. `suspended` é o estado atual;
 * `since` só existe enquanto suspenso; `lastSession` é o último resumo.
 */
export interface GameSuspensionStatus {
  prefs: GameSuspensionPrefs
  suspended: boolean
  since: string | null
  gameCount: number
  skipped: GameSuspensionSkippedCounts
  lastSession: GameSuspensionSession | null
}

/** Lista fixa das origens contadas (evita objeto com chave livre). */
export const GAME_SUSPENSION_SKIPPED_KINDS: readonly GameSuspensionSkippedKind[] = [
  'ram-auto',
  'saude'
]

/** Default desligado: ligar muda o ritmo de jobs e exige opt-in explícito. */
export function defaultGameSuspensionPrefs(): GameSuspensionPrefs {
  return { enabled: false, notifyOnEnter: false }
}

/** Contadores zerados (novo objeto a cada chamada). */
export function defaultGameSuspensionSkipped(): GameSuspensionSkippedCounts {
  return { 'ram-auto': 0, saude: 0 }
}

/**
 * Normaliza as preferências lidas do disco ou vindas do IPC.
 *
 * Só `=== true` liga (texto/1/ausente viram `false`) e entrada que não é
 * objeto volta ao default. Um config.json editado à mão nunca impede o app de
 * abrir.
 */
export function normalizeGameSuspensionPrefs(input: unknown): GameSuspensionPrefs {
  const defaults = defaultGameSuspensionPrefs()
  if (!input || typeof input !== 'object' || Array.isArray(input)) return defaults
  const raw = input as Record<string, unknown>
  return {
    enabled: raw.enabled === true,
    notifyOnEnter: raw.notifyOnEnter === true
  }
}

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** Valida um placar de trabalho evitado (as duas chaves, finitas e >= 0). */
function isSkippedCounts(value: unknown): value is GameSuspensionSkippedCounts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const counts = value as Record<string, unknown>
  return GAME_SUSPENSION_SKIPPED_KINDS.every((kind) => isCounter(counts[kind]))
}

/**
 * Valida o status vindo do main antes de o renderer confiar nele.
 *
 * Rejeita formas erradas em qualquer campo, inclusive `lastSession` com datas
 * que não são string ou contadores inválidos. Não valida o conteúdo das datas
 * (o renderer só as exibe); o importante é nunca quebrar a UI com lixo.
 */
export function isGameSuspensionStatus(value: unknown): value is GameSuspensionStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const status = value as Record<string, unknown>

  const prefs = status.prefs
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return false
  const rawPrefs = prefs as Record<string, unknown>
  if (typeof rawPrefs.enabled !== 'boolean' || typeof rawPrefs.notifyOnEnter !== 'boolean') {
    return false
  }

  if (typeof status.suspended !== 'boolean') return false
  if (status.since !== null && typeof status.since !== 'string') return false
  if (
    typeof status.gameCount !== 'number' ||
    !Number.isInteger(status.gameCount) ||
    status.gameCount < 0
  ) {
    return false
  }
  if (!isSkippedCounts(status.skipped)) return false

  if (status.lastSession !== null) {
    const session = status.lastSession
    if (!session || typeof session !== 'object' || Array.isArray(session)) return false
    const rawSession = session as Record<string, unknown>
    if (typeof rawSession.startedAt !== 'string' || typeof rawSession.endedAt !== 'string') {
      return false
    }
    if (!isSkippedCounts(rawSession.skipped)) return false
  }

  return true
}
