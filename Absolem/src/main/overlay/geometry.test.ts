import { describe, expect, it } from 'vitest'
import { computeOverlayBounds, type OverlayBounds } from './geometry'

const workArea = { x: 0, y: 0, width: 1920, height: 1080 }
const size = { width: 320, height: 360 }

/** Todas as coordenadas do teste trabalham em DIPs, como o Electron. */
const POSITIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const

function expectInside(bounds: OverlayBounds, area: OverlayBounds): void {
  expect(bounds.x).toBeGreaterThanOrEqual(area.x)
  expect(bounds.y).toBeGreaterThanOrEqual(area.y)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width)
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height)
}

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
    const invalid = computeOverlayBounds(workArea, size, 'middle')
    const fallback = computeOverlayBounds(workArea, size, 'bottom-left')

    expect(invalid).toEqual(fallback)
  })
})

describe('geometria em múltiplos monitores e DPI', () => {
  it('1920x1080 a 100%: margem de 16 DIPs nos quatro cantos', () => {
    expect(computeOverlayBounds(workArea, size, 'bottom-left')).toEqual({
      x: 16,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(workArea, size, 'bottom-right')).toEqual({
      x: 1584,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(workArea, size, 'top-left')).toEqual({
      x: 16,
      y: 16,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(workArea, size, 'top-right')).toEqual({
      x: 1584,
      y: 16,
      width: 320,
      height: 360
    })
  })

  it('4K a 150% recebe a workArea em DIPs (2560x1440)', () => {
    const area = { x: 0, y: 0, width: 2560, height: 1440 }

    expect(computeOverlayBounds(area, size, 'bottom-right')).toEqual({
      x: 2224,
      y: 1064,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(area, size, 'top-left')).toEqual({
      x: 16,
      y: 16,
      width: 320,
      height: 360
    })
  })

  it('4K a 200% recebe 1920x1080 DIPs e não multiplica o tamanho do frame', () => {
    const area = { x: 0, y: 0, width: 1920, height: 1080 }

    expect(computeOverlayBounds(area, size, 'bottom-left')).toEqual({
      x: 16,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(area, size, 'bottom-right')).toEqual({
      x: 1584,
      y: 704,
      width: 320,
      height: 360
    })
  })

  it('125% (1536x864 DIPs) mantém a margem sem arredondar para cima', () => {
    const area = { x: 0, y: 0, width: 1536, height: 864 }

    expect(computeOverlayBounds(area, size, 'bottom-right')).toEqual({
      x: 1200,
      y: 488,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(area, size, 'top-left')).toEqual({
      x: 16,
      y: 16,
      width: 320,
      height: 360
    })
  })

  it('origem negativa: monitor à esquerda do primário', () => {
    const area = { x: -1920, y: 0, width: 1920, height: 1080 }

    expect(computeOverlayBounds(area, size, 'bottom-right')).toEqual({
      x: -336,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(area, size, 'top-left')).toEqual({
      x: -1904,
      y: 16,
      width: 320,
      height: 360
    })
  })

  it('origem negativa nos dois eixos: monitor acima e à esquerda', () => {
    const area = { x: -2560, y: -1440, width: 2560, height: 1440 }

    expect(computeOverlayBounds(area, size, 'bottom-left')).toEqual({
      x: -2544,
      y: -376,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(area, size, 'top-right')).toEqual({
      x: -336,
      y: -1424,
      width: 320,
      height: 360
    })
  })

  it('alturas diferentes e alinhamento vertical deslocado', () => {
    // 4K a 150% alinhado pela base com um primário 1920x1080.
    const above = { x: 1920, y: -360, width: 2560, height: 1440 }
    expect(computeOverlayBounds(above, size, 'bottom-left')).toEqual({
      x: 1936,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(above, size, 'top-right')).toEqual({
      x: 4144,
      y: -344,
      width: 320,
      height: 360
    })

    // Monitor menor alinhado abaixo do topo do primário.
    const below = { x: 1920, y: 200, width: 1920, height: 1080 }
    expect(computeOverlayBounds(below, size, 'top-left')).toEqual({
      x: 1936,
      y: 216,
      width: 320,
      height: 360
    })
    expect(computeOverlayBounds(below, size, 'bottom-right')).toEqual({
      x: 3504,
      y: 904,
      width: 320,
      height: 360
    })
  })

  it('clamp de metade fora da tela respeita a origem negativa', () => {
    const area = { x: -1920, y: 0, width: 1920, height: 1080 }

    // Empurrada para a esquerda: metade da bola fica fora da workArea.
    const left = computeOverlayBounds(area, size, 'bottom-left', 16, {
      offsetX: -5000,
      offsetY: -5000
    })
    expect(left).toEqual({ x: -2080, y: -180, width: 320, height: 360 })
    expect(left.x + left.width / 2).toBe(area.x)
    expect(left.y + left.height / 2).toBe(area.y)

    // Empurrada para a direita/baixo: espelha no limite oposto.
    const right = computeOverlayBounds(area, size, 'bottom-right', 16, {
      offsetX: 5000,
      offsetY: 5000
    })
    expect(right).toEqual({ x: -160, y: 900, width: 320, height: 360 })
    expect(right.x + right.width / 2).toBe(area.x + area.width)
    expect(right.y + right.height / 2).toBe(area.y + area.height)
  })

  it('clamp no monitor empilhado abaixo do primário usa a borda inferior do workArea', () => {
    const area = { x: 0, y: 1080, width: 1920, height: 1080 }

    const bounds = computeOverlayBounds(area, size, 'bottom-left', 16, {
      offsetX: 0,
      offsetY: 5000
    })
    expect(bounds.y).toBe(area.y + area.height - size.height + size.height / 2)
    expect(bounds.y + bounds.height / 2).toBe(area.y + area.height)
  })

  it('workArea menor que o overlay limita o frame e não aplica margem, mesmo com origem negativa', () => {
    const area = { x: -800, y: -600, width: 200, height: 150 }

    for (const position of POSITIONS) {
      expect(computeOverlayBounds(area, size, position)).toEqual({
        x: -800,
        y: -600,
        width: 200,
        height: 150
      })
    }
  })

  it('sem offset, os quatro cantos ficam dentro da workArea em qualquer combinação', () => {
    const areas = [
      { label: '1920x1080 @100%', area: { x: 0, y: 0, width: 1920, height: 1080 } },
      { label: '2560x1440 @150%', area: { x: 1920, y: 0, width: 2560, height: 1440 } },
      { label: '1920x1080 @200%', area: { x: 1920, y: 0, width: 1920, height: 1080 } },
      { label: '1536x864 @125%', area: { x: -1536, y: 0, width: 1536, height: 864 } },
      { label: 'negativo nos dois eixos', area: { x: -2560, y: -1440, width: 2560, height: 1440 } },
      { label: 'alturas diferentes', area: { x: 1920, y: -360, width: 2560, height: 1440 } }
    ]

    for (const { label, area } of areas) {
      for (const position of POSITIONS) {
        const bounds = computeOverlayBounds(area, size, position)
        expectInside(bounds, area)
        expect(bounds.width, `${label}/${position}: largura`).toBe(320)
        expect(bounds.height, `${label}/${position}: altura`).toBe(360)
      }
    }
  })
})
