// Mapeamento padrão e perfis de controle (índices do `mapping === 'standard'`).
// O Big Picture usa um mapa fixo: o único atalho configurável é o botão do HUD.

import type { GamepadButtonMapping, GamepadProfile } from './types'

/**
 * Índices do mapeamento `standard` da Gamepad API.
 * Guide/PS (16) fica de fora de propósito: muitos drivers não o expõem.
 */
export const STANDARD_MAPPING: GamepadButtonMapping = {
  confirm: 0,
  back: 1,
  tab_prev: 4,
  tab_next: 5,
  options: 8,
  menu: 9,
  stick_left: 10,
  stick_right: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15
}

/** Zona morta dos eixos do stick esquerdo (valor absoluto abaixo disso = parado). */
export const AXIS_DEADZONE = 0.5

export interface GamepadProfileInfo {
  /** Nome exibido na UI (Configurações/indicador de conexão). */
  label: string
  mapping: GamepadButtonMapping
}

/**
 * Mapa por perfil. Todos reutilizam os mesmos índices posicionais do padrão;
 * o perfil muda apenas os rótulos (`labels.ts`) e o nome amigável (`detect.ts`).
 * Cada perfil recebe uma cópia para que uma eventual mutação não vaze.
 */
export const GAMEPAD_PROFILES: Record<GamepadProfile, GamepadProfileInfo> = {
  xbox: { label: 'Xbox', mapping: { ...STANDARD_MAPPING } },
  playstation: { label: 'PlayStation', mapping: { ...STANDARD_MAPPING } },
  switch: { label: 'Nintendo Switch Pro', mapping: { ...STANDARD_MAPPING } },
  generic: { label: 'Genérico', mapping: { ...STANDARD_MAPPING } }
}
