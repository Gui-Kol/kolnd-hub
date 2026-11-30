// Tipos e lógica pura do desligamento programado (aba Vídeo e energia em Meu PC).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `display.ts`). Só regras puras: quem executa `shutdown.exe` é o
// main, e o renderer só formata o que recebe.

/** Faixa aceita pela UI e pelo main: 1 minuto a 24 horas. */
export const MIN_SHUTDOWN_MINUTES = 1
export const MAX_SHUTDOWN_MINUTES = 1440

export interface PowerScheduleStatus {
  active: boolean
  /** Instante (epoch ms) em que o Windows vai desligar; null quando inativo. */
  shutdownAt: number | null
  /** Segundos restantes arredondados para cima; null quando inativo. */
  secondsRemaining: number | null
}

export interface PowerActionResult {
  ok: boolean
  error?: string
  status: PowerScheduleStatus
}

/**
 * Segundos até o deadline, arredondados para cima e nunca negativos.
 *
 * `null` = sem agendamento (ou deadline inválida vinda de um arquivo editado
 * à mão). O `ceil` evita mostrar "0 s" enquanto o Windows ainda não desligou.
 */
export function remainingSeconds(shutdownAt: number | null, now: number): number | null {
  if (shutdownAt === null) return null
  if (!Number.isFinite(shutdownAt) || !Number.isFinite(now)) return null
  return Math.max(0, Math.ceil((shutdownAt - now) / 1000))
}

/**
 * Texto curto da contagem: `2 h 59 min`, `2 h`, `45 min`, `1 min`.
 *
 * Arredonda para cima em minutos para nunca anunciar "0 min" com o PC ainda
 * ligado por alguns segundos.
 */
export function formatRemaining(seconds: number): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0
  const totalMinutes = Math.ceil(totalSeconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0 && minutes > 0) return `${hours} h ${minutes} min`
  if (hours > 0) return `${hours} h`
  return `${minutes} min`
}

/** `HH:MM` no fuso local, 24 h. Data inválida → `--:--`. */
export function formatClockTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return '--:--'
  const date = new Date(epochMs)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/**
 * Converte horas + minutos da UI no total de minutos do `shutdown.exe`.
 *
 * Ambos precisam ser inteiros e estar na faixa dos campos (0–24 h e 0–59 min);
 * o total precisa cair em 1–1440. Qualquer outra combinação → `null` (a UI
 * mostra a mensagem de faixa e o main recusa antes de tocar no Windows).
 */
export function normalizeShutdownMinutes(hours: unknown, minutes: unknown): number | null {
  if (typeof hours !== 'number' || !Number.isInteger(hours)) return null
  if (typeof minutes !== 'number' || !Number.isInteger(minutes)) return null
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null
  const total = hours * 60 + minutes
  if (total < MIN_SHUTDOWN_MINUTES || total > MAX_SHUTDOWN_MINUTES) return null
  return total
}
