// Titlebar custom do Kolnd Hub (Tauri 2, janela sem decorações nativas).
//
// Vanilla ESM sem dependências; DOM montado via createElement/createElementNS
// (sem innerHTML). A barra tem 40 px, marca âmbar + "Kolnd Hub", região
// arrastável (mousedown esquerdo → `window_start_dragging`; duplo clique →
// alternar maximizar) e controles Minimizar, Maximizar/Restaurar e Fechar.
// Os comandos de janela vivem no backend (`src-tauri/src/window.rs`); Fechar
// passa pelo `CloseRequested` existente, que oculta a janela para a bandeja.

export const TITLEBAR_CLASS = 'kolnd-titlebar'

export const TITLEBAR_COMMANDS = Object.freeze({
  minimize: 'window_minimize',
  toggleMaximize: 'window_toggle_maximize',
  startDragging: 'window_start_dragging',
  close: 'window_close'
})

export const TITLEBAR_LABELS = Object.freeze({
  minimize: 'Minimizar',
  maximize: 'Maximizar',
  restore: 'Restaurar',
  close: 'Fechar',
  controls: 'Controles da janela'
})

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Rótulo acessível do botão de maximizar/restaurar. */
export function resolveMaximizeLabel(maximized) {
  return maximized === true ? TITLEBAR_LABELS.restore : TITLEBAR_LABELS.maximize
}

/**
 * Resolve o `invoke` do Tauri: prefere `__TAURI__.core.invoke` e cai em
 * `__TAURI_INTERNALS__.invoke`. Devolve `null` fora do runtime Tauri.
 */
export function resolveTitlebarInvoke(win) {
  const globalTauri = win?.__TAURI__
  if (globalTauri && typeof globalTauri.core?.invoke === 'function') {
    return (command, args) => Promise.resolve(globalTauri.core.invoke(command, args))
  }
  const internals = win?.__TAURI_INTERNALS__
  if (internals && typeof internals.invoke === 'function') {
    return (command, args) => Promise.resolve(internals.invoke(command, args))
  }
  return null
}

/**
 * Interpreta a resposta de `window_toggle_maximize` (`IpcResponse<bool>` ou
 * booleano cru). Em falha/resposta inválida mantém o estado atual.
 */
export function resolveMaximizeState(result, current = false) {
  const fallback = current === true
  if (typeof result === 'boolean') return result
  if (result && typeof result === 'object') {
    if (result.success === false) return fallback
    if (typeof result.data === 'boolean') return result.data
  }
  return fallback
}

function createStrokePath(doc, d) {
  const path = doc.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', d)
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.5')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  return path
}

function createSvgIcon(doc, kind) {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'kolnd-titlebar__icon')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', kind === 'brand' ? '13' : '12')
  svg.setAttribute('height', kind === 'brand' ? '13' : '12')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')

  if (kind === 'brand') {
    const bolt = doc.createElementNS(SVG_NS, 'path')
    bolt.setAttribute('d', 'M9.2 1.5 3.4 8.8h3.9l-.9 5.7 5.9-7.6H8.4l.8-5.4Z')
    bolt.setAttribute('fill', 'currentColor')
    svg.append(bolt)
    return svg
  }

  if (kind === 'minimize') {
    svg.append(createStrokePath(doc, 'M3 8h10'))
    return svg
  }

  if (kind === 'restore') {
    const back = createStrokePath(doc, 'M3 10.5V4.5A1.5 1.5 0 0 1 4.5 3h6')
    const front = doc.createElementNS(SVG_NS, 'rect')
    front.setAttribute('x', '5')
    front.setAttribute('y', '5')
    front.setAttribute('width', '8')
    front.setAttribute('height', '8')
    front.setAttribute('rx', '1.5')
    front.setAttribute('stroke', 'currentColor')
    front.setAttribute('stroke-width', '1.5')
    svg.append(back, front)
    return svg
  }

  if (kind === 'close') {
    svg.append(createStrokePath(doc, 'M4 4l8 8M12 4l-8 8'))
    return svg
  }

  const square = doc.createElementNS(SVG_NS, 'rect')
  square.setAttribute('x', '3')
  square.setAttribute('y', '3')
  square.setAttribute('width', '10')
  square.setAttribute('height', '10')
  square.setAttribute('rx', '1.5')
  square.setAttribute('stroke', 'currentColor')
  square.setAttribute('stroke-width', '1.5')
  svg.append(square)
  return svg
}

function createWindowButton(doc, action, label, iconKind) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = `kolnd-titlebar__control kolnd-titlebar__control--${action}`
  button.dataset.windowAction = action
  button.setAttribute('aria-label', label)
  button.title = label
  button.append(createSvgIcon(doc, iconKind))
  return button
}

/**
 * Cria a titlebar custom com controles da janela.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window | null,
 *   container?: { append?: (node: unknown) => void } | null,
 *   invoke?: ((command: string, args?: unknown) => unknown) | null,
 *   appName?: string,
 *   maximized?: boolean,
 *   onError?: ((error: unknown) => void) | null
 * }} [options]
 */
export function createTitlebar(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createTitlebar precisa de um document')
  const win = options.win ?? (typeof window !== 'undefined' ? window : null)
  const invoke = typeof options.invoke === 'function' ? options.invoke : resolveTitlebarInvoke(win)

  const state = {
    maximized: options.maximized === true,
    destroyed: false
  }
  const listeners = []

  const root = doc.createElement('header')
  root.className = TITLEBAR_CLASS
  root.dataset.kolndTitlebar = ''
  root.setAttribute('aria-label', 'Barra de título do Kolnd Hub')

  const dragRegion = doc.createElement('div')
  dragRegion.className = 'kolnd-titlebar__drag'
  dragRegion.dataset.titlebarDragRegion = ''

  const brand = doc.createElement('span')
  brand.className = 'kolnd-titlebar__brand'
  brand.setAttribute('aria-hidden', 'true')
  brand.append(createSvgIcon(doc, 'brand'))

  const title = doc.createElement('span')
  title.className = 'kolnd-titlebar__title'
  title.textContent =
    typeof options.appName === 'string' && options.appName.trim()
      ? options.appName.trim()
      : 'Kolnd Hub'
  dragRegion.append(brand, title)

  const controls = doc.createElement('div')
  controls.className = 'kolnd-titlebar__controls'
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', TITLEBAR_LABELS.controls)

  const minimizeButton = createWindowButton(doc, 'minimize', TITLEBAR_LABELS.minimize, 'minimize')
  const maximizeButton = createWindowButton(
    doc,
    'maximize',
    resolveMaximizeLabel(state.maximized),
    state.maximized ? 'restore' : 'maximize'
  )
  const closeButton = createWindowButton(doc, 'close', TITLEBAR_LABELS.close, 'close')
  controls.append(minimizeButton, maximizeButton, closeButton)
  root.append(dragRegion, controls)

  function reportError(error) {
    if (typeof options.onError === 'function') {
      try {
        options.onError(error)
      } catch {
        // callback de erro é best-effort; nunca derruba a titlebar
      }
    }
  }

  function callCommand(command, args) {
    if (state.destroyed || typeof invoke !== 'function') return Promise.resolve(null)
    try {
      return Promise.resolve(invoke(command, args)).catch((error) => {
        reportError(error)
        return null
      })
    } catch (error) {
      reportError(error)
      return Promise.resolve(null)
    }
  }

  function setMaximized(value) {
    if (state.destroyed) return
    state.maximized = value === true
    const label = resolveMaximizeLabel(state.maximized)
    maximizeButton.setAttribute('aria-label', label)
    maximizeButton.title = label
    maximizeButton.dataset.maximized = state.maximized ? 'true' : 'false'
    root.dataset.maximized = state.maximized ? 'true' : 'false'
    maximizeButton.replaceChildren(createSvgIcon(doc, state.maximized ? 'restore' : 'maximize'))
  }

  function requestToggleMaximize() {
    return callCommand(TITLEBAR_COMMANDS.toggleMaximize).then((result) => {
      if (state.destroyed) return state.maximized
      const next = resolveMaximizeState(result, state.maximized)
      if (next !== state.maximized) setMaximized(next)
      return state.maximized
    })
  }

  function addListener(target, type, handler) {
    target.addEventListener(type, handler)
    listeners.push(() => target.removeEventListener(type, handler))
  }

  addListener(minimizeButton, 'click', () => {
    void callCommand(TITLEBAR_COMMANDS.minimize)
  })
  addListener(maximizeButton, 'click', () => {
    void requestToggleMaximize()
  })
  addListener(closeButton, 'click', () => {
    // Fechar passa pelo fluxo do backend (CloseRequested → oculta para bandeja).
    void callCommand(TITLEBAR_COMMANDS.close)
  })
  addListener(dragRegion, 'mousedown', (event) => {
    const button = typeof event?.button === 'number' ? event.button : 0
    if (button !== 0) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    if (event.detail === 2) {
      void requestToggleMaximize()
      return
    }
    void callCommand(TITLEBAR_COMMANDS.startDragging)
  })

  function getElement() {
    return root
  }

  function getState() {
    return { maximized: state.maximized, destroyed: state.destroyed }
  }

  function destroy() {
    if (state.destroyed) return
    state.destroyed = true
    for (const remove of listeners) remove()
    listeners.length = 0
    if (root.parentNode) root.parentNode.removeChild(root)
  }

  setMaximized(state.maximized)
  if (options.container && typeof options.container.append === 'function') {
    options.container.append(root)
  }

  return {
    getElement,
    getState,
    setMaximized,
    destroy
  }
}
