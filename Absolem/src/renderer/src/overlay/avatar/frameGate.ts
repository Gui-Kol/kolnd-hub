/**
 * Gate de taxa de quadros do avatar (item #12 do relatório técnico).
 *
 * O rAF dispara no refresh do monitor (144/165/240 Hz), mas a bola pulsante não
 * ganha nada acima de 60 fps — e, em repouso, 30 fps já é o teto útil. Em vez de
 * parar o rAF (perderíamos a retomada barata), todo vsync passa pelo gate: o
 * quadro cedo é descartado sem desenhar.
 *
 * A lógica é pura para poder ser testada sem DOM: o chamador guarda o marco
 * devolvido em `lastDrawMs` e reenvia a cada quadro.
 */

import type { AvatarState } from '../../../../shared/avatar'

/** Repouso: o pulso do idle é lento, 30 fps basta. */
export const IDLE_TARGET_FPS = 30

/** Estados animados (pulso por voz/pensamento): teto útil do produto. */
export const ACTIVE_TARGET_FPS = 60

/**
 * Folga do gate como fração do intervalo alvo. Evita que um monitor de 165 Hz
 * caia para ~27 fps por um quadro de diferença (1000/30 não é múltiplo do
 * vsync); o marco acumulado mantém a média no alvo.
 */
const GATE_TOLERANCE_RATIO = 0.1

/** Fator de intervalo a partir do qual tratamos o atraso como parada longa. */
const STALL_FACTOR = 2

/** Fps alvo do estado. `error` é estático e não chega a usar o gate. */
export function targetFpsForState(state: AvatarState): number {
  return state === 'idle' ? IDLE_TARGET_FPS : ACTIVE_TARGET_FPS
}

/** Intervalo mínimo entre quadros desenhados, em ms. */
export function frameIntervalMs(state: AvatarState): number {
  return 1000 / targetFpsForState(state)
}

export interface FrameGateDecision {
  /** `false` = descarta o quadro sem desenhar. */
  draw: boolean
  /** Marco a guardar para a próxima chamada (ms). */
  lastDrawMs: number
}

/**
 * Decide se o quadro atual deve ser desenhado.
 *
 * - Primeiro quadro (marco nulo) e relógio retrocedido desenham.
 * - Atraso maior que dois intervalos é tratado como parada longa: desenha e
 *   reancora no `now` para não soltar uma rajada de quadros atrasados.
 * - Caso normal: desenha quando o tempo desde o marco atinge o intervalo (com
 *   folga de 10%) e avança o marco pelo intervalo, não pelo `now`, para a média
 *   ficar exatamente no alvo mesmo em monitores de refresh ímpar.
 */
export function evaluateFrameGate(
  state: AvatarState,
  lastDrawMs: number | null,
  nowMs: number
): FrameGateDecision {
  const interval = frameIntervalMs(state)
  const now = Number.isFinite(nowMs) ? nowMs : 0
  const mark = lastDrawMs !== null && Number.isFinite(lastDrawMs) ? lastDrawMs : null

  if (mark === null || now < mark) {
    return { draw: true, lastDrawMs: now }
  }

  const elapsed = now - mark
  if (elapsed >= interval * STALL_FACTOR) {
    return { draw: true, lastDrawMs: now }
  }
  if (elapsed >= interval * (1 - GATE_TOLERANCE_RATIO)) {
    return { draw: true, lastDrawMs: mark + interval }
  }
  return { draw: false, lastDrawMs: mark }
}
