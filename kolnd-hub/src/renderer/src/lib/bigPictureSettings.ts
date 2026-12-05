// Helpers puros do card Big Picture em Configurações: opções do seletor de
// monitor e rótulo do atalho do HUD. Sem React/IPC — testados à parte.
//
// O id do monitor é o do Electron (string), nunca o id GDI de `display:get`;
// "automático" é representado por `null` no store, mas o <select> usa `''`
// porque todo <option> precisa de um valor string.

import { isValidHudButton, type BigPictureMonitor } from '../../../shared/bigPicture'
import { buttonLabel, type GamepadProfile } from './gamepad'

/** Opção do seletor de monitor, já com o texto que a UI exibe. */
export interface MonitorOption {
  value: string
  label: string
  /** `true` para a entrada "Monitor principal (automático)". */
  automatic: boolean
  /** `true` para o monitor primário do sistema. */
  primary: boolean
  /** `true` para o id salvo que não está conectado agora. */
  unavailable: boolean
}

export interface MonitorOptionsResult {
  options: MonitorOption[]
  /** O id salvo não está entre os monitores conectados. */
  savedMissing: boolean
}

const AUTOMATIC_LABEL = 'Monitor principal (automático)'
const UNAVAILABLE_LABEL = 'Indisponível (monitor salvo não conectado)'

/**
 * Monta as opções do seletor na ordem exibida: automático, monitores atuais e,
 * se o id salvo sumiu (monitor desconectado/driver mudou), uma opção
 * "Indisponível" — o valor salvo nunca é apagado sozinho.
 */
export function monitorOptions(
  monitors: readonly BigPictureMonitor[],
  savedId: string | null
): MonitorOptionsResult {
  const options: MonitorOption[] = [
    { value: '', label: AUTOMATIC_LABEL, automatic: true, primary: false, unavailable: false }
  ]

  for (const monitor of monitors) {
    const primary = monitor.primary ? ' (Principal)' : ''
    options.push({
      value: monitor.id,
      label: `${monitor.label} — ${monitor.width}×${monitor.height}${primary}`,
      automatic: false,
      primary: monitor.primary,
      unavailable: false
    })
  }

  const hasSavedId = typeof savedId === 'string' && savedId !== ''
  const savedMissing = hasSavedId && !monitors.some((monitor) => monitor.id === savedId)

  if (savedMissing && typeof savedId === 'string') {
    options.push({
      value: savedId,
      label: UNAVAILABLE_LABEL,
      automatic: false,
      primary: false,
      unavailable: true
    })
  }

  return { options, savedMissing }
}

/**
 * Rótulo do atalho do HUD. `null` (ou qualquer índice fora de 0–15) significa
 * desativado — o Guide/PS (16) nunca é um atalho válido.
 */
export function describeHudShortcut(hudButton: number | null, profile: GamepadProfile): string {
  if (hudButton === null || !isValidHudButton(hudButton)) return 'Desativado'
  return buttonLabel(hudButton, profile)
}
