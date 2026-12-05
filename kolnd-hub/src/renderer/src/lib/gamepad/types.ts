// Tipos da camada pura de gamepad do Big Picture.
// Nada de Electron/IPC/DOM aqui — só contratos consumidos pelo hook e pela UI.

/** Família de layout do controle, usada para rótulos e nome amigável. */
export type GamepadProfile = 'xbox' | 'playstation' | 'switch' | 'generic'

/** Ações semânticas expostas para a navegação do Big Picture. */
export type GamepadAction =
  | 'confirm'
  | 'back'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'menu'
  | 'options'
  | 'tab_prev'
  | 'tab_next'
  | 'stick_left'
  | 'stick_right'

/**
 * Índice de botão da Gamepad API para cada ação.
 * `null` significa ação sem botão físico (o stick esquerdo também alimenta as
 * direções por eixo, independentemente deste mapa).
 */
export type GamepadButtonMapping = Record<GamepadAction, number | null>
