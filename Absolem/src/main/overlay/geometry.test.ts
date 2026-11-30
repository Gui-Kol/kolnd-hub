import { describe, expect, it } from 'vitest'
import type { OverlayPosition } from '../../shared/config'
import { computeOverlayBounds } from './geometry'

const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
const size = { width: 320, height: 360 }

describe('computeOverlayBounds', () => {
  it('bottom-left aplica margem em x e y', () => {
    expect(computeOverlayBounds(workArea, size, 'bottom-left')).toEqual({
      x: 16,
      y: 704,
      width: 320,
      height: 360
    })
  })

  it('bottom-right encosta na borda direita', () => {
    const bounds = computeOverlayBounds(workArea, size, 'bottom-right')

    expect(bounds.x + bounds.width).toBe(workArea.width - 16)
    expect(bounds.y).toBe(704)
  })

  it('tamanho maior que a workArea é limitado', () => {
    const smallArea = { x: 10, y: 20, width: 800, height: 600 }
    const bounds = computeOverlayBounds(smallArea, { width: 2000, height: 2000 }, 'bottom-left')

    expect(bounds).toEqual({ x: 10, y: 20, width: 800, height: 600 })
  })

  it('offset extremo deixa no máximo metade da bola fora da tela', () => {
    const bounds = computeOverlayBounds(workArea, size, 'bottom-left', 16, {
      offsetX: -1000,
      offsetY: -1000
    })

    expect(bounds).toEqual({ x: -160, y: -180, width: 320, height: 360 })
    // Metade do frame continua dentro da área de trabalho.
    expect(bounds.x + bounds.width / 2).toBe(workArea.x)
    expect(bounds.y + bounds.height / 2).toBe(workArea.y)
  })

  it('offset extremo no canto oposto também mantém metade visível', () => {
    const bounds = computeOverlayBounds(workArea, size, 'bottom-right', 16, {
      offsetX: 5000,
      offsetY: 5000
    })

    expect(bounds).toEqual({ x: 1760, y: 900, width: 320, height: 360 })
    expect(bounds.x + bounds.width / 2).toBe(workArea.width)
    expect(bounds.y + bounds.height / 2).toBe(workArea.height)
  })

  it('posição inválida cai em bottom-left', () => {
    const invalid = computeOverlayBounds(workArea, size, 'middle' as OverlayPosition)
    const fallback = computeOverlayBounds(workArea, size, 'bottom-left')

    expect(invalid).toEqual(fallback)
  })
})
