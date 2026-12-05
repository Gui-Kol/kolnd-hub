// Rótulos pt-BR dos botões por perfil, usados nas dicas e em Configurações.
// Puro — sem dependências de DOM.

import type { GamepadProfile } from './types'

/**
 * Nomes dos botões 0–16 por perfil. O índice 16 é o Guide/Home/PS, que a UI
 * pode exibir, mas nunca entra como atalho.
 */
const PROFILE_LABELS: Record<GamepadProfile, Record<number, string>> = {
  xbox: {
    0: 'A',
    1: 'B',
    2: 'X',
    3: 'Y',
    4: 'LB',
    5: 'RB',
    6: 'LT',
    7: 'RT',
    8: 'View',
    9: 'Menu',
    10: 'L3',
    11: 'R3',
    16: 'Guide'
  },
  playstation: {
    0: '✕',
    1: '○',
    2: '□',
    3: '△',
    4: 'L1',
    5: 'R1',
    6: 'L2',
    7: 'R2',
    8: 'Create',
    9: 'Options',
    10: 'L3',
    11: 'R3',
    16: 'Guide'
  },
  switch: {
    0: 'B',
    1: 'A',
    2: 'Y',
    3: 'X',
    4: 'L',
    5: 'R',
    6: 'ZL',
    7: 'ZR',
    8: '−',
    9: '+',
    10: 'L3',
    11: 'R3',
    16: 'Guide'
  },
  generic: {
    0: 'Botão 1',
    1: 'Botão 2',
    2: 'Botão 3',
    3: 'Botão 4',
    4: 'Botão 5',
    5: 'Botão 6',
    6: 'Botão 7',
    7: 'Botão 8',
    8: 'Botão 9',
    9: 'Botão 10',
    10: 'Botão 11',
    11: 'Botão 12',
    16: 'Guide'
  }
}

// D-pad é posicional e igual em todos os perfis (índices 12–15 do `standard`).
const DPAD_LABELS: Record<number, string> = {
  12: 'D-pad ↑',
  13: 'D-pad ↓',
  14: 'D-pad ←',
  15: 'D-pad →'
}

/**
 * Devolve o rótulo amigável do botão. Índices fora de 0–16 (ou não inteiros)
 * viram `—` para a UI nunca exibir um nome enganoso.
 */
export function buttonLabel(index: number, profile: GamepadProfile): string {
  if (!Number.isInteger(index) || index < 0 || index > 16) return '—'
  if (DPAD_LABELS[index]) return DPAD_LABELS[index]
  return PROFILE_LABELS[profile]?.[index] ?? `Botão ${index + 1}`
}
