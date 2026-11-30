import type { OverlayLayout, OverlayPosition } from '../../shared/config'
import { OVERLAY_MARGIN, OVERLAY_OFFSCREEN_RATIO } from '../../shared/overlay'
import type { OverlayBounds } from './geometry'

/**
 * Geometria pura do arrasto do avatar.
 *
 * O main amostra o cursor real em DIPs (`screen.getCursorScreenPoint`) e
 * acompanha em ~16 ms, movendo a janela para que o ponto agarrado continue sob
 * o ponteiro. A bola pode ficar até metade para fora da área de trabalho do
 * monitor; o ponto mandado pelo renderer é só fallback. Nenhuma função daqui
 * depende de Electron, para poder ser testada sem janela.
 */

/**
 * Limita o retângulo à área de trabalho, sem mudar o tamanho. Pelo menos
 * `OVERLAY_OFFSCREEN_RATIO` do frame continua dentro da área; o restante pode
 * ficar para fora, permitindo encostar a bola na borda.
 */
export function clampBoundsToArea(bounds: OverlayBounds, area: OverlayBounds): OverlayBounds {
  const width = Math.max(1, Math.min(bounds.width, area.width))
  const height = Math.max(1, Math.min(bounds.height, area.height))
  const halfWidth = width * OVERLAY_OFFSCREEN_RATIO
  const halfHeight = height * OVERLAY_OFFSCREEN_RATIO
  const minX = area.x - halfWidth
  const maxX = area.x + area.width - width + halfWidth
  const minY = area.y - halfHeight
  const maxY = area.y + area.height - height + halfHeight
  return {
    x: Math.min(Math.max(bounds.x, minX), maxX),
    y: Math.min(Math.max(bounds.y, minY), maxY),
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
