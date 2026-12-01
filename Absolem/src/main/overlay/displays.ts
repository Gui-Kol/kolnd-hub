import { screen } from 'electron'
import type { OverlayLayout } from '../../shared/config'
import { OVERLAY_MARGIN } from '../../shared/overlay'
import { computeOverlayBounds, type OverlayBounds } from './geometry'

/**
 * Resolução de monitor do overlay.
 *
 * Tudo aqui trabalha em DIPs — exatamente o espaço de `screen.workArea`,
 * `display.bounds` e `BrowserWindow.setBounds`. NÃO multiplicar por
 * `scaleFactor`: isso converteria para pixels físicos e cortaria o overlay em
 * telas com escala > 100%.
 */

export interface OverlayDisplay {
  bounds: OverlayBounds
  workArea: OverlayBounds
  scaleFactor: number
  /**
   * `Display.id` do Electron. É estável entre mudanças de métrica do mesmo
   * monitor (DPI, resolução, barra de tarefas), mas pode faltar em dublês
   * antigos de teste — por isso é opcional.
   */
  id?: number
}

/** Subconjunto de `Electron.Screen` usado pelo módulo (injetável em teste). */
export interface ScreenLike {
  getAllDisplays(): OverlayDisplay[]
  getPrimaryDisplay(): OverlayDisplay
  getDisplayMatching(rect: OverlayBounds): OverlayDisplay
  getDisplayNearestPoint(point: { x: number; y: number }): OverlayDisplay
  /** Opcional: mocks antigos não expõem; o arrasto cai no ponto do renderer. */
  getCursorScreenPoint?(): { x: number; y: number }
  on(event: string, listener: () => void): void
  removeListener(event: string, listener: () => void): void
}

export const DISPLAY_EVENTS = [
  'display-added',
  'display-removed',
  'display-metrics-changed'
] as const

/** `screen` real do Electron; só deve ser chamado depois de `whenReady`. */
export function currentScreen(): ScreenLike {
  return screen
}

function intersects(a: OverlayBounds, b: OverlayBounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/**
 * Último monitor escolhido, por `Display.id`.
 *
 * `display-metrics-changed` pode encolher o retângulo do monitor em DIPs
 * (100% → 200% num 4K, por exemplo). Os bounds anteriores então deixam de
 * intersectar QUALQUER display mesmo com o monitor ainda conectado; sem esta
 * memória o seletor cairia no primário e o overlay pularia de tela. O id só
 * decide quando nada intersecta: monitor removido de verdade não está mais na
 * lista e continua voltando ao primário.
 */
let lastDisplayId: number | undefined

function rememberDisplay(display: OverlayDisplay): OverlayDisplay {
  if (typeof display.id === 'number' && Number.isFinite(display.id)) {
    lastDisplayId = display.id
  }
  return display
}

/** Hook de teste: esquece o último monitor escolhido. */
export function resetDisplaySelectionForTests(): void {
  lastDisplayId = undefined
}

/**
 * Escolhe o monitor da posição anterior.
 *
 * `getDisplayMatching` do Electron devolve o monitor mais próximo mesmo quando
 * o retângulo está fora de todos (monitor removido). Por isso primeiro
 * verificamos se os bounds anteriores ainda intersectam algum display; se não,
 * a posição persistida não existe mais e voltamos ao primário — a não ser que
 * o monitor continue presente com outro tamanho em DIPs (mudança de DPI em
 * runtime), caso em que ele é mantido.
 */
export function selectDisplay(
  screenApi: Pick<ScreenLike, 'getAllDisplays' | 'getPrimaryDisplay' | 'getDisplayMatching'>,
  previousBounds: OverlayBounds | null
): OverlayDisplay {
  const primary = screenApi.getPrimaryDisplay()
  if (!previousBounds) return rememberDisplay(primary)

  const displays = screenApi.getAllDisplays()
  const stillExists = displays.some((display) => intersects(previousBounds, display.bounds))
  if (!stillExists) {
    const remembered =
      lastDisplayId === undefined
        ? undefined
        : displays.find((display) => display.id === lastDisplayId)
    return rememberDisplay(remembered ?? primary)
  }

  try {
    return rememberDisplay(screenApi.getDisplayMatching(previousBounds))
  } catch {
    return rememberDisplay(primary)
  }
}

/** Bounds do layout dentro da workArea de um display, em DIPs. */
export function boundsForDisplay(display: OverlayDisplay, layout: OverlayLayout): OverlayBounds {
  return computeOverlayBounds(
    display.workArea,
    { width: layout.width, height: layout.height },
    layout.position,
    OVERLAY_MARGIN,
    { offsetX: layout.offsetX, offsetY: layout.offsetY }
  )
}

/** Bounds para o monitor que contém `previousBounds` (ou o primário). */
export function computeBoundsForLayout(
  layout: OverlayLayout,
  previousBounds: OverlayBounds | null,
  screenApi: ScreenLike = currentScreen()
): OverlayBounds {
  return boundsForDisplay(selectDisplay(screenApi, previousBounds), layout)
}

/**
 * Recalcula o overlay quando monitores entram, saem ou mudam de métrica.
 * Devolve a função de limpeza usada no encerramento.
 */
export function watchDisplayChanges(
  onChange: () => void,
  screenApi: ScreenLike = currentScreen()
): () => void {
  const listener = () => onChange()
  for (const event of DISPLAY_EVENTS) screenApi.on(event, listener)
  return () => {
    for (const event of DISPLAY_EVENTS) screenApi.removeListener(event, listener)
  }
}
