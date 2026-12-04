// Tradução das ações semânticas do controle em intenções do Big Picture.
//
// O `useGamepad` entrega ações já normalizadas (D-pad/analógico já resolvidos e
// sem disparo duplo); aqui a decisão é puramente contextual: com o overlay de
// opções aberto, as direções verticais navegam os itens e confirmar ativa o
// item; fora dele, o carrossel navega/lança. Sem React/DOM — o shell só executa
// a intenção devolvida.

import { clampIndex } from './bigPicture'
import type { GamepadAction } from './gamepad/types'

export interface ControlsContext {
  /** `true` quando o overlay de opções está aberto. */
  optionsOpen: boolean
  /** Índice focado no carrossel (será preso aos limites). */
  index: number
  /** Tamanho atual da biblioteca. */
  length: number
}

export type BigPictureIntent =
  | { type: 'move'; delta: number }
  | { type: 'launch'; index: number }
  | { type: 'move-option'; delta: -1 | 1 }
  | { type: 'confirm-option' }
  /** Volta um nível no menu: cancela a confirmação pendente ou fecha o overlay. */
  | { type: 'back-options' }
  | { type: 'toggle-options' }
  | { type: 'toggle-hud' }
  | { type: 'exit' }
  | { type: 'none' }

const NONE: BigPictureIntent = { type: 'none' }

/**
 * Converte a ação do controle na intenção do shell.
 *
 * Regras fixas:
 * - `back` volta um nível no overlay aberto (cancelar confirmação ou fechar)
 *   antes de sair — B nunca pula um nível;
 * - `menu` alterna o overlay em qualquer estado;
 * - `options` (View/Share) alterna o HUD como cortesia (o atalho configurável
 *   continua sendo o principal);
 * - com o overlay aberto, D-pad/analógico em qualquer eixo navega os itens;
 * - com o overlay fechado, `left`/`right`/`tab_*` movem o carrossel.
 */
export function actionToIntent(action: GamepadAction, context: ControlsContext): BigPictureIntent {
  const { optionsOpen, index, length } = context
  const hasGames = Number.isFinite(length) && length > 0

  switch (action) {
    case 'left':
      if (optionsOpen) return { type: 'move-option', delta: -1 }
      return hasGames ? { type: 'move', delta: -1 } : NONE
    case 'right':
      if (optionsOpen) return { type: 'move-option', delta: 1 }
      return hasGames ? { type: 'move', delta: 1 } : NONE
    case 'tab_prev':
      return !optionsOpen && hasGames ? { type: 'move', delta: -5 } : NONE
    case 'tab_next':
      return !optionsOpen && hasGames ? { type: 'move', delta: 5 } : NONE
    case 'up':
      return optionsOpen ? { type: 'move-option', delta: -1 } : NONE
    case 'down':
      return optionsOpen ? { type: 'move-option', delta: 1 } : NONE
    case 'confirm':
      if (optionsOpen) return { type: 'confirm-option' }
      return hasGames ? { type: 'launch', index: clampIndex(index, length) } : NONE
    case 'back':
      return optionsOpen ? { type: 'back-options' } : { type: 'exit' }
    case 'menu':
      return { type: 'toggle-options' }
    case 'options':
      return { type: 'toggle-hud' }
    default:
      // stick_left/stick_right são cliques dos analógicos (L3/R3); o R3 ainda
      // chega duplicado como atalho do HUD e é tratado pelo hook.
      return NONE
  }
}
