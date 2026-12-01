import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverlayLayout } from '../../shared/config'
import {
  boundsForDisplay,
  computeBoundsForLayout,
  resetDisplaySelectionForTests,
  selectDisplay,
  watchDisplayChanges,
  type OverlayDisplay,
  type ScreenLike
} from './displays'
import type { OverlayBounds } from './geometry'

vi.mock('electron', () => ({ screen: {} }))

type Rect = OverlayBounds

const layout: OverlayLayout = {
  position: 'bottom-left',
  offsetX: 0,
  offsetY: 0,
  width: 320,
  height: 360
}

// Tamanhos já em DIPs, como o Electron devolve em `screen`. Um 4K a 150% tem
// 2560x1440 DIPs; a 200%, 1920x1080. Nenhuma função daqui multiplica por
// `scaleFactor`.
const FHD = { x: 0, y: 0, width: 1920, height: 1080 }
const UHD150 = { x: 1920, y: 0, width: 2560, height: 1440 }
const UHD200 = { x: 1920, y: 0, width: 1920, height: 1080 }

function makeDisplay(
  id: number | undefined,
  bounds: Rect,
  workArea: Rect = bounds,
  scaleFactor = 1
): OverlayDisplay {
  return {
    id,
    bounds: { ...bounds },
    workArea: { ...workArea },
    scaleFactor
  }
}

function layoutAt(position: OverlayLayout['position']): OverlayLayout {
  return { ...layout, position }
}

function intersectionArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

interface FakeScreen {
  api: ScreenLike
  displays: OverlayDisplay[]
  handlers: Map<string, Array<() => void>>
  emit: (event: string) => void
  remove: (id: number) => void
}

/**
 * Dublê de `screen` que imita o Electron: `getDisplayMatching` devolve o
 * display com a maior interseção (não o primeiro da lista) e a lista de
 * displays pode mudar entre chamadas, como em `display-removed`/métricas.
 */
function fakeScreen(initial: OverlayDisplay[], primary: OverlayDisplay): FakeScreen {
  const displays = [...initial]
  const handlers = new Map<string, Array<() => void>>()
  const api: ScreenLike = {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => primary,
    getDisplayMatching: (rect) => {
      let best: OverlayDisplay | null = null
      let bestArea = 0
      for (const item of displays) {
        const area = intersectionArea(rect, item.bounds)
        if (area > bestArea) {
          best = item
          bestArea = area
        }
      }
      return best ?? primary
    },
    getDisplayNearestPoint: (point) =>
      displays.find(
        (item) =>
          point.x >= item.bounds.x &&
          point.x < item.bounds.x + item.bounds.width &&
          point.y >= item.bounds.y &&
          point.y < item.bounds.y + item.bounds.height
      ) ?? primary,
    on: (event, listener) => {
      handlers.set(event, [...(handlers.get(event) ?? []), listener])
    },
    removeListener: (event, listener) => {
      handlers.set(
        event,
        (handlers.get(event) ?? []).filter((item) => item !== listener)
      )
    }
  }
  return {
    api,
    displays,
    handlers,
    emit: (event) => {
      for (const listener of handlers.get(event) ?? []) listener()
    },
    remove: (id) => {
      const index = displays.findIndex((item) => item.id === id)
      if (index >= 0) displays.splice(index, 1)
    }
  }
}

beforeEach(() => {
  resetDisplaySelectionForTests()
})

describe('displays do overlay', () => {
  it('monitor removido volta para o primário', () => {
    const primary = makeDisplay(1, FHD)
    const screen = fakeScreen([primary], primary)

    const chosen = selectDisplay(screen.api, { x: 2000, y: 100, width: 320, height: 360 })

    expect(chosen).toBe(primary)
  })

  it('métricas alteradas reposiciona', () => {
    const primary = makeDisplay(1, FHD)
    const screen = fakeScreen([primary], primary)
    const onChange = vi.fn()
    const stop = watchDisplayChanges(onChange, screen.api)

    expect(screen.handlers.get('display-metrics-changed')).toHaveLength(1)

    const before = computeBoundsForLayout(
      layout,
      { x: 0, y: 0, width: 320, height: 360 },
      screen.api
    )
    expect(before.y).toBe(704)

    primary.workArea = { x: 0, y: 0, width: 1280, height: 720 }
    screen.emit('display-metrics-changed')

    expect(onChange).toHaveBeenCalledTimes(1)
    const after = computeBoundsForLayout(
      layout,
      { x: 0, y: 330, width: 320, height: 360 },
      screen.api
    )
    expect(after).toEqual({ x: 16, y: 344, width: 320, height: 360 })

    stop()
    expect(screen.handlers.get('display-metrics-changed')).toHaveLength(0)
  })

  it('bounds ficam em DIPs (nenhuma multiplicação por scaleFactor)', () => {
    const primary = makeDisplay(1, { x: 0, y: 0, width: 1280, height: 720 }, undefined, 1.5)

    const bounds = boundsForDisplay(primary, layout)

    expect(bounds).toEqual({ x: 16, y: 344, width: 320, height: 360 })
    expect(bounds.x).not.toBe(16 * 1.5)
    expect(bounds.y).not.toBe(344 * 1.5)
  })
})

describe('múltiplos monitores', () => {
  it('dois monitores lado a lado: usa o display dos bounds anteriores', () => {
    const primary = makeDisplay(1, FHD)
    const right = makeDisplay(2, { x: 1920, y: 0, width: 1920, height: 1080 })
    const screen = fakeScreen([primary, right], primary)

    const previous = { x: 2200, y: 500, width: 320, height: 360 }
    expect(selectDisplay(screen.api, previous)).toBe(right)

    const bounds = computeBoundsForLayout(layoutAt('bottom-right'), previous, screen.api)
    expect(bounds).toEqual({ x: 3504, y: 704, width: 320, height: 360 })
  })

  it('origem negativa: monitor à esquerda é escolhido e posicionado em coordenadas negativas', () => {
    const primary = makeDisplay(1, FHD)
    const left = makeDisplay(2, { x: -1920, y: 0, width: 1920, height: 1080 })
    const screen = fakeScreen([primary, left], primary)

    const previous = { x: -1800, y: 300, width: 320, height: 360 }
    expect(selectDisplay(screen.api, previous)).toBe(left)

    expect(computeBoundsForLayout(layoutAt('bottom-left'), previous, screen.api)).toEqual({
      x: -1904,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeBoundsForLayout(layoutAt('top-right'), previous, screen.api)).toEqual({
      x: -336,
      y: 16,
      width: 320,
      height: 360
    })
  })

  it('alturas diferentes com alinhamento vertical deslocado', () => {
    const primary = makeDisplay(1, FHD)
    // 4K a 150% (2560x1440 DIPs) alinhado pela base com o primário.
    const tall = makeDisplay(2, { x: 1920, y: -360, width: 2560, height: 1440 })
    const screen = fakeScreen([primary, tall], primary)

    const previous = { x: 2200, y: -100, width: 320, height: 360 }
    expect(selectDisplay(screen.api, previous)).toBe(tall)

    expect(computeBoundsForLayout(layoutAt('bottom-left'), previous, screen.api)).toEqual({
      x: 1936,
      y: 704,
      width: 320,
      height: 360
    })
    expect(computeBoundsForLayout(layoutAt('top-right'), previous, screen.api)).toEqual({
      x: 4144,
      y: -344,
      width: 320,
      height: 360
    })
  })

  it('workArea menor que bounds (barra de tarefas) posiciona na área útil, não no bounds', () => {
    const primary = makeDisplay(
      1,
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 0, y: 0, width: 1920, height: 1032 }
    )
    const screen = fakeScreen([primary], primary)

    expect(computeBoundsForLayout(layoutAt('bottom-left'), null, screen.api)).toEqual({
      x: 16,
      y: 656,
      width: 320,
      height: 360
    })
    expect(computeBoundsForLayout(layoutAt('bottom-right'), null, screen.api)).toEqual({
      x: 1584,
      y: 656,
      width: 320,
      height: 360
    })
  })

  it('monitor removido de verdade continua caindo no primário mesmo com id lembrado', () => {
    const primary = makeDisplay(1, FHD)
    const right = makeDisplay(2, { x: 1920, y: 0, width: 1920, height: 1080 })
    const screen = fakeScreen([primary, right], primary)

    const previous = { x: 2200, y: 500, width: 320, height: 360 }
    expect(selectDisplay(screen.api, previous)).toBe(right)

    screen.remove(2)
    expect(selectDisplay(screen.api, previous)).toBe(primary)
    expect(computeBoundsForLayout(layoutAt('bottom-left'), previous, screen.api)).toEqual({
      x: 16,
      y: 704,
      width: 320,
      height: 360
    })
  })

  it('dublês sem id mantêm o fallback antigo para o primário', () => {
    const primary = makeDisplay(undefined, FHD)
    const right = makeDisplay(undefined, { x: 1920, y: 0, width: 1920, height: 1080 })
    const screen = fakeScreen([primary, right], primary)

    expect(selectDisplay(screen.api, { x: 2200, y: 500, width: 320, height: 360 })).toBe(right)
    expect(selectDisplay(screen.api, { x: 9000, y: 500, width: 320, height: 360 })).toBe(primary)
  })
})

describe('DPI em runtime', () => {
  it('escala 125% em monitor à esquerda não multiplica os DIPs por scaleFactor', () => {
    // 1920x1080 físicos a 125% viram 1536x864 DIPs.
    const left = makeDisplay(1, { x: -1536, y: 0, width: 1536, height: 864 }, undefined, 1.25)

    expect(boundsForDisplay(left, layoutAt('bottom-right'))).toEqual({
      x: -336,
      y: 488,
      width: 320,
      height: 360
    })
  })

  it('aumento de DPI que encolhe o monitor em DIPs mantém o display de origem', () => {
    const primary = makeDisplay(1, FHD)
    // 4K a 100% (3840x2160 DIPs) à direita do primário.
    const right = makeDisplay(2, { x: 1920, y: 0, width: 3840, height: 2160 }, undefined, 1)
    const screen = fakeScreen([primary, right], primary)

    const before = computeBoundsForLayout(
      layoutAt('bottom-right'),
      { x: 5000, y: 800, width: 320, height: 360 },
      screen.api
    )
    expect(before).toEqual({ x: 5424, y: 1784, width: 320, height: 360 })

    // 200%: o mesmo monitor passa a ter 1920x1080 DIPs. `before` não
    // intersecta mais nenhum display, mas o monitor continua conectado.
    right.bounds = { ...UHD200 }
    right.workArea = { ...UHD200 }
    right.scaleFactor = 2

    const after = computeBoundsForLayout(layoutAt('bottom-right'), before, screen.api)
    expect(after).toEqual({ x: 3504, y: 704, width: 320, height: 360 })
    expect(selectDisplay(screen.api, before)).toBe(right)
    expect(selectDisplay(screen.api, before)).not.toBe(primary)
  })

  it('aumento de DPI que ainda intersecta os bounds anteriores mantém o display', () => {
    const primary = makeDisplay(1, FHD)
    // 4K a 150% → 2560x1440 DIPs à direita.
    const right = makeDisplay(2, UHD150, undefined, 1.5)
    const screen = fakeScreen([primary, right], primary)

    const before = computeBoundsForLayout(
      layoutAt('bottom-left'),
      { x: 1936, y: 1064, width: 320, height: 360 },
      screen.api
    )
    expect(before).toEqual({ x: 1936, y: 1064, width: 320, height: 360 })

    // 200%: 1920x1080 DIPs; os bounds de cima ainda tocam o monitor.
    right.bounds = { ...UHD200 }
    right.workArea = { ...UHD200 }
    right.scaleFactor = 2

    const after = computeBoundsForLayout(layoutAt('bottom-left'), before, screen.api)
    expect(after).toEqual({ x: 1936, y: 704, width: 320, height: 360 })
  })

  it('evento métrica em outro monitor não rouba a seleção do display atual', () => {
    const primary = makeDisplay(1, FHD)
    const right = makeDisplay(2, { x: 1920, y: 0, width: 1920, height: 1080 })
    const screen = fakeScreen([primary, right], primary)
    const onChange = vi.fn()
    const stop = watchDisplayChanges(onChange, screen.api)

    const onRight = { x: 2200, y: 300, width: 320, height: 360 }
    expect(selectDisplay(screen.api, onRight)).toBe(right)

    // Barra de tarefas do primário mudou de altura; o right não mudou.
    primary.workArea = { x: 0, y: 0, width: 1920, height: 1040 }
    screen.emit('display-metrics-changed')
    expect(onChange).toHaveBeenCalledTimes(1)

    expect(selectDisplay(screen.api, onRight)).toBe(right)
    expect(computeBoundsForLayout(layoutAt('bottom-left'), onRight, screen.api)).toEqual({
      x: 1936,
      y: 704,
      width: 320,
      height: 360
    })
    stop()
  })
})

describe('observação de monitores', () => {
  it('assina os três eventos e a limpeza remove todos', () => {
    const primary = makeDisplay(1, FHD)
    const screen = fakeScreen([primary], primary)
    const onChange = vi.fn()
    const stop = watchDisplayChanges(onChange, screen.api)

    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
      expect(screen.handlers.get(event)).toHaveLength(1)
      screen.emit(event)
    }
    expect(onChange).toHaveBeenCalledTimes(3)

    stop()
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
      expect(screen.handlers.get(event)).toHaveLength(0)
    }
  })
})
