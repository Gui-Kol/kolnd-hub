// Detecção pura de "qual botão foi pressionado agora" para a captura do atalho.
// Compara o estado anterior com o atual: só conta a transição para pressionado,
// o que evita capturar um botão que já estava segurado ao abrir a captura.

/** Maior índice capturável: o Guide/PS (16) não vira atalho. */
export const CAPTURE_MAX_BUTTON = 15

/**
 * Devolve o primeiro botão (0–15) que passou de solto para pressionado.
 * `previous` pode ser menor que `current` — índices ausentes contam como soltos.
 */
export function firstPressedButton(
  previous: readonly boolean[],
  current: readonly boolean[]
): number | null {
  const limit = Math.min(current.length, CAPTURE_MAX_BUTTON + 1)
  for (let i = 0; i < limit; i++) {
    if (current[i] && !previous[i]) return i
  }
  return null
}
