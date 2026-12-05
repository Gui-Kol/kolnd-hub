// Máquina pura de repetição ao segurar um botão/direção.
//
// Regra do Big Picture: o primeiro toque dispara na hora (borda); se o botão
// continuar pressionado, repete após 380 ms e depois a cada 110 ms. Soltar
// zera o estado; um pad novo começa com um tracker novo (nada de "preso").

/** Tempo segurando antes da primeira repetição. */
export const REPEAT_DELAY_MS = 380

/** Intervalo entre repetições depois do delay inicial. */
export const REPEAT_INTERVAL_MS = 110

export interface RepeatTracker {
  /** Se o botão/direção estava pressionado no último tick. */
  down: boolean
  /** Instante da transição para pressionado (borda). */
  pressedAt: number
  /** Instante do último disparo (borda ou repetição). */
  lastFiredAt: number
}

/** Cria um tracker em repouso (equivalente a um pad recém-conectado). */
export function createRepeatTracker(): RepeatTracker {
  return { down: false, pressedAt: 0, lastFiredAt: 0 }
}

/**
 * Atualiza o tracker e informa se a ação deve disparar neste tick.
 *
 * `repeat` só é verdadeiro para direções; ações de borda
 * (confirm/back/menu/options/tab_*) chamam com `false` e nunca repetem.
 * O tracker é mutado no lugar para o chamador manter um único objeto por ação.
 */
export function shouldFire(
  tracker: RepeatTracker,
  down: boolean,
  now: number,
  repeat: boolean
): boolean {
  if (!down) {
    // Soltura: volta ao repouso. O próximo toque dispara como borda.
    tracker.down = false
    return false
  }

  if (!tracker.down) {
    // Borda: dispara imediatamente e marca o início da contagem do delay.
    tracker.down = true
    tracker.pressedAt = now
    tracker.lastFiredAt = now
    return true
  }

  // Segurando: só repete se a ação permitir e os dois relógios venceram.
  if (
    repeat &&
    now - tracker.pressedAt >= REPEAT_DELAY_MS &&
    now - tracker.lastFiredAt >= REPEAT_INTERVAL_MS
  ) {
    tracker.lastFiredAt = now
    return true
  }

  return false
}
