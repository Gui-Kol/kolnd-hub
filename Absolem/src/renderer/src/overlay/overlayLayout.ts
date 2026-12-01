import type { OverlayLayout } from '../../../shared/config'

/**
 * `overlay:status-changed` chega a cada show/hide com o mesmo layout; comparar
 * evita re-renderizar a casca (e o balão) à toa.
 */
export function sameOverlayLayout(a: OverlayLayout, b: OverlayLayout): boolean {
  return (
    a.position === b.position &&
    a.offsetX === b.offsetX &&
    a.offsetY === b.offsetY &&
    a.width === b.width &&
    a.height === b.height
  )
}
