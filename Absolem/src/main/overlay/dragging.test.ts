import { describe, expect, it } from 'vitest'
import { clampBoundsToArea, layoutPatchFromBounds } from './dragging'

const area = { x: 0, y: 0, width: 1920, height: 1080 }

describe('arrasto do overlay', () => {
  it('deixa no máximo metade da janela fora da área de trabalho', () => {
    expect(clampBoundsToArea({ x: -40, y: 2000, width: 320, height: 360 }, area)).toEqual({
      x: -40,
      y: 900,
      width: 320,
      height: 360
    })
    expect(clampBoundsToArea({ x: 1900, y: -10, width: 320, height: 360 }, area)).toEqual({
      x: 1760,
      y: -10,
      width: 320,
      height: 360
    })
    expect(clampBoundsToArea({ x: -9999, y: 9999, width: 320, height: 360 }, area)).toEqual({
      x: -160,
      y: 900,
      width: 320,
      height: 360
    })
  })

  it('área menor que a janela usa o tamanho disponível', () => {
    expect(
      clampBoundsToArea(
        { x: 10, y: 10, width: 800, height: 900 },
        { x: 0, y: 0, width: 640, height: 480 }
      )
    ).toEqual({ x: 10, y: 10, width: 640, height: 480 })
  })

  it('converte os bounds de volta para canto + offsets', () => {
    const patch = layoutPatchFromBounds(
      { x: 100, y: 200, width: 320, height: 360 },
      area,
      'top-left'
    )
    expect(patch).toEqual({ position: 'top-left', offsetX: 84, offsetY: 184 })

    expect(
      layoutPatchFromBounds({ x: 100, y: 200, width: 320, height: 360 }, area, 'bottom-right')
    ).toEqual({ position: 'bottom-right', offsetX: 100 - 1584, offsetY: 200 - 704 })
  })

  it('ida e volta reproduz a mesma posição', () => {
    const bounds = { x: 640, y: 300, width: 320, height: 360 }
    const patch = layoutPatchFromBounds(bounds, area, 'bottom-left')
    const margin = 16
    const reconstructed = {
      x: area.x + margin + patch.offsetX,
      y: area.y + area.height - bounds.height - margin + patch.offsetY
    }
    expect(reconstructed).toEqual({ x: bounds.x, y: bounds.y })
  })
})
