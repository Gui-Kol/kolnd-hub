import type { OverlayLayout, OverlayPosition } from '../../shared/config'
import { OVERLAY_MARGIN } from '../../shared/overlay'
import type { OverlayBounds } from './geometry'

/**
 * Geometria pura do arrasto do avatar.
 *
 * O main amostra o cursor real em DIPs (`screen.getCursorScreenPoint`) e
 * acompanha em ~16 ms, movendo a janela para que o ponto agarrado continue sob
 * o ponteiro, mas sempre inteira dentro da área de trabalho do monitor. O ponto
 * mandado pelo renderer é só fallback. Nenhuma função daqui depende de
 * Electron, para poder ser testada sem janela.
 */

/** Limita o retângulo à área de trabalho, sem nunca mudar o tamanho. */
export function clampBoundsToArea(bounds: OverlayBounds, area: OverlayBounds): OverlayBounds {
  const width = Math.max(1, Math.min(bounds.width, area.width))
  const height = Math.max(1, Math.min(bounds.height, area.height))
  const maxX = area.x + Math.max(0, area.width - width)
  const maxY = area.y + Math.max(0, area.height - height)
  return {
    x: Math.min(Math.max(bounds.x, area.x), maxX),
    y: Math.min(Math.max(bounds.y, area.y), maxY),
    width,
    height
  }
}

function anchoredX(area: OverlayBounds, width: number, position: OverlayPosition): number {
  return position === 'bottom-right' || position === 'top-right'
    ? area.x + area.width - width - OVERLAY_MARGIN
    : area.x + OVERLAY_MARGIN
}

function anchoredY(area: OverlayBounds, height: number, position: OverlayPosition): number {
  return position === 'bottom-left' || position === 'bottom-right'
    ? area.y + area.height - height - OVERLAY_MARGIN
    : area.y + OVERLAY_MARGIN
}

/**
 * Converte a posição final da janela de volta para o layout persistido,
 * mantendo o canto escolhido pelo usuário. `normalizeOverlayLayout` limita os
 * offsets depois, mas aqui eles já estão dentro da tela.
 */
export function layoutPatchFromBounds(
  bounds: OverlayBounds,
  area: OverlayBounds,
  position: OverlayPosition
): Pick<OverlayLayout, 'position' | 'offsetX' | 'offsetY'> {
  return {
    position,
    offsetX: bounds.x - anchoredX(area, bounds.width, position),
    offsetY: bounds.y - anchoredY(area, bounds.height, position)
  }
}
