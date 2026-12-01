import { screen } from 'electron'
import type { BrowserWindow } from 'electron'
import type { OverlayConfig, OverlayLayout } from '../../shared/config'
import { IPC } from '../../shared/ipc'
import type { OverlayStatus, OverlayStatusResult, SimpleResult } from '../../shared/ipc'
import {
  isOverlayPosition,
  normalizeAccelerator,
  normalizeOverlayLayout
} from '../../shared/overlay'
import {
  OVERLAY_HEIGHT_MAX,
  OVERLAY_HEIGHT_MIN,
  OVERLAY_WIDTH_MAX,
  OVERLAY_WIDTH_MIN
} from '../../shared/overlay'
import type { IpcContext } from '../ipc/lifecycle'
import { logger } from '../logger'
import { registerShutdownHook } from '../shutdown'
import { getStoreValue, setStoreValue } from '../store'
import { currentScreen, watchDisplayChanges } from './displays'
import { clampBoundsToArea, layoutPatchFromBounds } from './dragging'
import { getForegroundWindow, shouldHideForFullscreen } from './foreground'
import { isInteractive, setInteractive } from './interactive'
import {
  destroyOverlayWindow,
  getOverlayLayout,
  getOverlayWindow,
  hideOverlayWindow,
  isOverlayVisible,
  moveOverlayWindowTo,
  reapplyOverlayBounds,
  setOverlayLayout,
  showOverlayWindow
} from './overlayWindow'
import { getShortcutStatus, registerOverlayShortcut } from './shortcut'
import { emitOverlayShown } from '../voice/overlayEvents'

/**
 * Controlador do overlay: visibilidade, persistência, atalho global, push de
 * status e auto-hide em tela cheia.
 *
 * Regras de segurança:
 * - o overlay começa oculto; só aparece por ação explícita, atalho ou pela
 *   preferência persistida (`overlay.visible`), exceto no autostart `--hidden`;
 * - hide/show sempre resetam o estado interativo (a janela volta a deixar o
 *   clique atravessar);
 * - auto-hide por tela cheia NÃO persiste `visible:false`: ao sair do
 *   fullscreen o overlay volta e, se o usuário escondeu de propósito, o
 *   watcher já foi parado.
 */

/**
 * Intervalo da sondagem de tela cheia.
 *
 * Cada leitura custa um processo PowerShell, então o padrão é folgado (5 s):
 * o auto-hide tolera alguns segundos de atraso e o custo cai à metade em
 * relação ao valor antigo de 2 s. A sonda só existe com `hideOnFullscreen`
 * ligado e com o overlay na tela (ou auto-oculto aguardando o fim da tela
 * cheia); com o overlay escondido pelo usuário o timer nem é criado.
 */
export const FULLSCREEN_POLL_MS = 5000

let context: IpcContext | null = null
// Task 29: sem auto-hide por padrão; o overlay fica sempre visível e por cima.
let hideOnFullscreen = false
let autoHidden = false
/** Intervalo efetivo; `initializeOverlay` pode sobrescrever (testes). */
let fullscreenPollMs = FULLSCREEN_POLL_MS
let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollBusy = false
let stopDisplayWatch: (() => void) | null = null
let initialized = false
let inputModeTimer: ReturnType<typeof setTimeout> | null = null
/** Janela que já recebeu o gancho de `show` (evita listener duplicado). */
let bridgedWindow: BrowserWindow | null = null
/** Encerramento em curso: nenhuma sonda nova pode ser agendada. */
let shuttingDown = false

/** Intervalo do loop que acompanha o cursor real durante o arrasto. */
export const DRAG_FOLLOW_MS = 16

/**
 * Arrasto em curso: deslocamento entre o cursor e o canto da janela, tamanho
 * pinado no início (não relido a cada move) e último ponto aplicado.
 */
interface DragSession {
  offsetX: number
  offsetY: number
  width: number
  height: number
  point: { x: number; y: number }
  timer: ReturnType<typeof setInterval> | null
}

let dragSession: DragSession | null = null

/** Encerra a sessão de arrasto e o loop de acompanhamento, se houver. */
function cancelDragSession(): void {
  if (dragSession?.timer) clearInterval(dragSession.timer)
  dragSession = null
}

/** Tempo sem digitação antes de o overlay voltar a não focável. */
export const OVERLAY_INPUT_IDLE_MS = 30_000

function currentConfig(): OverlayConfig {
  const snapshot = context?.getStoreSnapshot()
  return snapshot ? snapshot.overlay : (getStoreValue('overlay') as OverlayConfig)
}

function persistOverlay(patch: Partial<OverlayConfig>): void {
  const result = setStoreValue('overlay', { ...currentConfig(), ...patch })
  if (!result.success) {
    logger.warn('overlay', `falha ao persistir a configuração: ${result.error ?? 'desconhecida'}`)
  }
}

/** Status atual para o IPC e para o push `overlay:status-changed`. */
export function getOverlayStatus(): OverlayStatus {
  return {
    visible: isOverlayVisible(),
    interactive: isInteractive(),
    autoHidden,
    layout: getOverlayLayout(),
    shortcut: getShortcutStatus(),
    hideOnFullscreen
  }
}

function pushTo(window: BrowserWindow | null, status: OverlayStatus): void {
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send(IPC.overlayStatusChanged, status)
  } catch {
    // Janela fechando entre a checagem e o envio: o próximo evento reenvia.
  }
}

function broadcastStatus(): OverlayStatus {
  const status = getOverlayStatus()
  pushTo(getOverlayWindow(), status)
  pushTo(context?.getMainWindow() ?? null, status)
  return status
}

/**
 * Vale sondar agora? Exige a opção ligada e o overlay na tela.
 *
 * `autoHidden` também mantém a sonda viva: com a janela escondida pelo
 * auto-hide é justamente a sondagem que descobre o fim da tela cheia. Usuário
 * escondeu de propósito = não há o que monitorar.
 */
function shouldWatchFullscreen(): boolean {
  return !shuttingDown && hideOnFullscreen && (isOverlayVisible() || autoHidden)
}

/**
 * Reagenda uma leitura. É `setTimeout` recursivo (não `setInterval`) para que
 * nunca existam duas sondas ao mesmo tempo: a próxima só é agendada depois que
 * a anterior termina.
 */
function scheduleFullscreenPoll(): void {
  if (pollTimer || !shouldWatchFullscreen()) return
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollForeground()
  }, fullscreenPollMs)
  // Não segura o processo vivo sozinho; o app já roda por outras janelas.
  ;(pollTimer as unknown as { unref?: () => void }).unref?.()
}

/** Liga (ou mantém) a sonda de tela cheia, se houver o que monitorar. */
function startFullscreenWatch(): void {
  if (!shouldWatchFullscreen()) return
  bridgeOverlayShowEvent()
  scheduleFullscreenPoll()
}

/** Cancela a sonda pendente. Idempotente e seguro em qualquer estado. */
function stopFullscreenWatch(): void {
  if (!pollTimer) return
  clearTimeout(pollTimer)
  pollTimer = null
}

/**
 * Liga a sonda a qualquer exibição da janela, inclusive as que não passam por
 * este controlador (voz e captura chamam `showOverlayWindow` diretamente).
 */
function bridgeOverlayShowEvent(): void {
  const window = getOverlayWindow()
  if (!window || window === bridgedWindow) return
  if (typeof window.on !== 'function') return
  bridgedWindow = window
  window.on('show', () => {
    startFullscreenWatch()
  })
  if (typeof window.once === 'function') {
    window.once('closed', () => {
      if (bridgedWindow === window) bridgedWindow = null
      // Sem janela não há overlay para reexibir: o auto-hide perde o sentido.
      autoHidden = false
      stopFullscreenWatch()
    })
  }
}

/**
 * Sonda assíncrona (PowerShell com timeout). Falha/JSON inválido = `null`:
 * nunca oculta por leitura ruim. A própria janela do Absolem é ignorada.
 */
async function pollForeground(): Promise<void> {
  if (pollBusy) return
  if (!shouldWatchFullscreen()) {
    stopFullscreenWatch()
    return
  }

  pollBusy = true
  try {
    const foreground = await getForegroundWindow()
    // Rechecagem depois do `await`: o usuário pode ter escondido o overlay (ou
    // o app pode estar encerrando) enquanto o PowerShell ainda rodava.
    if (!foreground || !shouldWatchFullscreen()) return

    const monitorBounds = screen.getDisplayMatching(foreground.bounds).bounds
    const fullscreen = shouldHideForFullscreen(foreground, monitorBounds, process.pid)

    if (fullscreen && !autoHidden) {
      autoHidden = true
      cancelDragSession()
      hideOverlayWindow()
      logger.info('overlay', 'ocultada automaticamente (tela cheia)')
      broadcastStatus()
    } else if (!fullscreen && autoHidden) {
      autoHidden = false
      showOverlayWindow()
      logger.info('overlay', 'reexibida ao sair da tela cheia')
      broadcastStatus()
    }
  } catch (err) {
    logger.warn('overlay', 'falha ao consultar a janela em primeiro plano', err)
  } finally {
    pollBusy = false
    // Reagenda só no fim: uma leitura lenta nunca empilha processos.
    scheduleFullscreenPoll()
  }
}

function applyVisible(next: boolean, persist: boolean): OverlayStatus {
  const wasVisible = isOverlayVisible()
  // Texto/foco nunca sobrevivem a esconder/mostrar o overlay.
  deactivateOverlayInputMode()
  if (next) {
    autoHidden = false
    showOverlayWindow()
    startFullscreenWatch()
    // Só a transição oculto → visível dispara a saudação; reaplicar o layout
    // ou já estar visível não fala de novo.
    if (!wasVisible) emitOverlayShown()
  } else {
    autoHidden = false
    cancelDragSession()
    hideOverlayWindow()
    stopFullscreenWatch()
  }

  if (persist) persistOverlay({ visible: next })
  return broadcastStatus()
}

/** Mostra o overlay (não rouba foco: a janela usa `showInactive`). */
export function showOverlay(persist = true): OverlayStatus {
  return applyVisible(true, persist)
}

/** Oculta por ação do usuário (atalho, bandeja ou IPC). */
export function hideOverlay(): OverlayStatus {
  return applyVisible(false, true)
}

export function toggleOverlay(): OverlayStatus {
  return isOverlayVisible() ? hideOverlay() : showOverlay()
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const LAYOUT_KEYS = ['position', 'offsetX', 'offsetY', 'width', 'height'] as const

/** Valida e aplica um patch de layout; persiste o resultado normalizado. */
export function setOverlayLayoutFromRequest(
  input: unknown,
  options: { persist?: boolean } = {}
): OverlayStatusResult {
  if (!isPlainRecord(input)) {
    return { ok: false, error: 'Payload inválido para overlay:set-layout.' }
  }

  for (const key of Object.keys(input)) {
    if (!(LAYOUT_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: `Campo desconhecido em overlay:set-layout: ${key}` }
    }
    const value = input[key]
    if (key === 'position') {
      if (typeof value !== 'string' || !isOverlayPosition(value)) {
        return { ok: false, error: 'Posição do overlay inválida.' }
      }
    } else if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `Valor inválido em overlay:set-layout: ${key}` }
    } else if (key === 'width' && (value < OVERLAY_WIDTH_MIN || value > OVERLAY_WIDTH_MAX)) {
      return {
        ok: false,
        error: `Largura fora da faixa ${OVERLAY_WIDTH_MIN}..${OVERLAY_WIDTH_MAX}.`
      }
    } else if (key === 'height' && (value < OVERLAY_HEIGHT_MIN || value > OVERLAY_HEIGHT_MAX)) {
      return {
        ok: false,
        error: `Altura fora da faixa ${OVERLAY_HEIGHT_MIN}..${OVERLAY_HEIGHT_MAX}.`
      }
    }
  }

  const merged: OverlayLayout = normalizeOverlayLayout({ ...getOverlayLayout(), ...input })
  const applied = setOverlayLayout(merged)
  if (options.persist !== false) persistOverlay(applied)
  return { ok: true, status: broadcastStatus() }
}

/** Valida e aplica `{ interactive: boolean }`. */
export function setOverlayInteractiveFromRequest(input: unknown): OverlayStatusResult {
  if (!isPlainRecord(input) || typeof input.interactive !== 'boolean') {
    return { ok: false, error: 'Payload inválido para overlay:set-interactive.' }
  }

  setInteractive(input.interactive)
  logger.info('overlay', `interativo: ${input.interactive ? 'sim' : 'não'}`)
  return { ok: true, status: broadcastStatus() }
}

function dragPointFromInput(input: unknown): { x: number; y: number } | null {
  if (!isPlainRecord(input)) return null
  if (typeof input.x !== 'number' || !Number.isFinite(input.x)) return null
  if (typeof input.y !== 'number' || !Number.isFinite(input.y)) return null
  return { x: input.x, y: input.y }
}

/**
 * Prefere o cursor real do main (`screen.getCursorScreenPoint`, em DIPs) e cai
 * no ponto informado pelo renderer quando a plataforma não expõe a leitura
 * (ou devolve algo inválido). É o que elimina o atraso de `pointermove`.
 */
function cursorDragPoint(
  fallback: { x: number; y: number } | null
): { x: number; y: number } | null {
  try {
    const cursor = currentScreen().getCursorScreenPoint?.()
    if (
      cursor &&
      typeof cursor.x === 'number' &&
      typeof cursor.y === 'number' &&
      Number.isFinite(cursor.x) &&
      Number.isFinite(cursor.y)
    ) {
      return { x: cursor.x, y: cursor.y }
    }
  } catch {
    // Plataforma/serviço de tela indisponível: usa o fallback.
  }
  return fallback
}

function hasCursorSampling(): boolean {
  return typeof currentScreen().getCursorScreenPoint === 'function'
}

/**
 * Converte o cursor para a posição da janela mantendo o ponto agarrado sob o
 * ponteiro. O tamanho vem da sessão (pinado no início do arrasto) e o retângulo
 * é limitado à área de trabalho do monitor do cursor: a bola pode ficar até
 * metade para fora da tela, mas nunca desaparece por completo.
 */
function applyDragPoint(point: { x: number; y: number }): void {
  const session = dragSession
  if (!session) return
  const window = getOverlayWindow()
  if (!window) {
    cancelDragSession()
    return
  }

  session.point = point
  const desired = {
    x: Math.round(point.x - session.offsetX),
    y: Math.round(point.y - session.offsetY),
    width: session.width,
    height: session.height
  }
  const display = currentScreen().getDisplayNearestPoint(point)
  const next = clampBoundsToArea(desired, display.workArea)
  // O loop de acompanhamento roda a ~60 Hz; sem esta comparação, um cursor
  // parado (ou já no limite da tela) chamaria `setBounds` à toa.
  const current = window.getBounds()
  if (
    current.x === next.x &&
    current.y === next.y &&
    current.width === next.width &&
    current.height === next.height
  ) {
    return
  }
  moveOverlayWindowTo(next)
}

/**
 * `overlay:drag-start`: ancora o arrasto no ponto pressionado. O cursor real do
 * main vence o input; com ele disponível, um loop de ~16 ms reposiciona a janela
 * sem depender da entrega de `pointermove` do renderer.
 */
export function beginOverlayDragFromRequest(input: unknown): SimpleResult {
  const inputPoint = dragPointFromInput(input)
  if (!inputPoint) return { ok: false, error: 'Ponto inválido para overlay:drag-start.' }

  const window = getOverlayWindow()
  if (!window) return { ok: false, error: 'Overlay indisponível.' }

  cancelDragSession()
  const bounds = window.getBounds()
  const anchor = cursorDragPoint(inputPoint) ?? inputPoint
  const session: DragSession = {
    offsetX: anchor.x - bounds.x,
    offsetY: anchor.y - bounds.y,
    width: bounds.width,
    height: bounds.height,
    point: anchor,
    timer: null
  }
  dragSession = session

  if (hasCursorSampling()) {
    session.timer = setInterval(() => {
      if (dragSession !== session) return
      const cursor = cursorDragPoint(null)
      if (cursor) applyDragPoint(cursor)
    }, DRAG_FOLLOW_MS)
    ;(session.timer as unknown as { unref?: () => void }).unref?.()
  }
  return { ok: true }
}

/**
 * `overlay:drag-move`: alta frequência, sem resposta e sem log por evento. Com
 * cursor do main disponível, lê o ponteiro de verdade; o input é só fallback.
 */
export function moveOverlayDragFromRequest(input: unknown): void {
  if (!dragSession) return
  const point = cursorDragPoint(dragPointFromInput(input))
  if (point) applyDragPoint(point)
}

/**
 * `overlay:drag-end`: para o loop, aplica o ponto final (cursor do main primeiro,
 * input como fallback), converte os bounds de volta para `position` + offsets e
 * persiste. A posição final mantém pelo menos metade da bola dentro da tela.
 */
export function endOverlayDragFromRequest(input: unknown): OverlayStatusResult {
  const session = dragSession
  const window = getOverlayWindow()
  if (!session || !window) {
    cancelDragSession()
    return { ok: true, status: getOverlayStatus() }
  }

  const point = cursorDragPoint(dragPointFromInput(input)) ?? session.point
  applyDragPoint(point)
  cancelDragSession()

  const bounds = window.getBounds()
  const area = currentScreen().getDisplayNearestPoint(point).workArea
  const patch = layoutPatchFromBounds(bounds, area, getOverlayLayout().position)
  logger.info('overlay', `posição arrastada: ${bounds.x},${bounds.y}`)
  return setOverlayLayoutFromRequest(patch)
}

/**
 * `overlay:set-shortcut`: aplica o atalho na hora (re-registra o global) e só
 * persiste quando o SO aceitou. Em conflito devolve erro e preserva o anterior:
 * `registerOverlayShortcut` re-registra o atalho que já funcionava.
 */
export function setOverlayShortcutFromRequest(input: unknown): OverlayStatusResult {
  if (!isPlainRecord(input) || typeof input.shortcut !== 'string') {
    return { ok: false, error: 'Payload inválido para overlay:set-shortcut.' }
  }
  const normalized = normalizeAccelerator(input.shortcut)
  if (!normalized) {
    return { ok: false, error: 'Atalho inválido: use ao menos um modificador e uma tecla.' }
  }

  const status = registerOverlayShortcut(normalized, () => {
    toggleOverlay()
  })
  if (!status.registered || status.accelerator !== normalized) {
    return {
      ok: false,
      error: 'Atalho em uso por outro aplicativo. O atalho anterior foi mantido.'
    }
  }

  persistOverlay({ shortcut: normalized })
  logger.info('overlay', `atalho atualizado: ${normalized}`)
  return { ok: true, status: broadcastStatus() }
}

/**
 * `overlay:set-input-mode`: o overlay nasce `focusable:false` para nunca roubar
 * foco. Só enquanto o campo de texto está em uso ele vira focável; Esc, fechar
 * o balão, esconder o overlay ou 30 s sem digitação devolvem o estado original.
 */
export function setOverlayInputModeFromRequest(input: unknown): SimpleResult {
  if (!isPlainRecord(input) || typeof input.active !== 'boolean') {
    return { ok: false, error: 'Payload inválido para overlay:set-input-mode.' }
  }
  if (!input.active) {
    deactivateOverlayInputMode()
    return { ok: true }
  }
  const window = getOverlayWindow()
  if (!window) return { ok: false, error: 'Overlay indisponível.' }
  try {
    setInteractive(true)
    window.setFocusable(true)
    viewWindowFocus(window)
    if (inputModeTimer) clearTimeout(inputModeTimer)
    inputModeTimer = setTimeout(() => {
      inputModeTimer = null
      deactivateOverlayInputMode()
    }, OVERLAY_INPUT_IDLE_MS)
  } catch (err) {
    logger.warn('overlay', 'falha ao ativar o modo de entrada', err)
    return { ok: false, error: 'Falha ao ativar o campo de texto.' }
  }
  return { ok: true }
}

/** Devolve o overlay ao estado não focável e não interativo. */
export function deactivateOverlayInputMode(): void {
  if (inputModeTimer) {
    clearTimeout(inputModeTimer)
    inputModeTimer = null
  }
  const window = getOverlayWindow()
  if (!window) {
    setInteractive(false)
    return
  }
  try {
    if (window.isFocused()) window.blur()
    window.setFocusable(false)
  } catch {
    // Janela em processo de fechamento.
  }
  setInteractive(false)
}

function viewWindowFocus(window: BrowserWindow): void {
  if (!window.isVisible()) window.showInactive()
  window.focus()
}

/**
 * Inicializa no `whenReady` (screen/globalShortcut exigem app pronto):
 * aplica o layout persistido, registra o atalho, observa monitores, instala o
 * gancho de encerramento e reexibe se a preferência mandar.
 */
export function initializeOverlay(
  ctx: IpcContext,
  options: { hideOnFullscreen?: boolean; fullscreenPollMs?: number } = {}
): void {
  if (initialized) return
  initialized = true

  context = ctx
  const config = ctx.getStoreSnapshot().overlay
  // O harness visual (task 23) desliga o auto-hide para a tela cheia do
  // ambiente de teste não interromper a captura. Em produção o option não é
  // passado e a preferência persistida continua mandando.
  hideOnFullscreen = options.hideOnFullscreen ?? config.hideOnFullscreen
  fullscreenPollMs = options.fullscreenPollMs ?? FULLSCREEN_POLL_MS
  shuttingDown = false
  setOverlayLayout(config)

  registerOverlayShortcut(config.shortcut, () => {
    toggleOverlay()
  })

  stopDisplayWatch = watchDisplayChanges(() => {
    reapplyOverlayBounds()
    broadcastStatus()
  })

  registerShutdownHook('overlay', shutdownOverlay)

  if (config.visible && !process.argv.includes('--hidden')) {
    applyVisible(true, false)
  }
}

/** Encerramento: para timers, solta os monitores e destrói a janela. */
export function shutdownOverlay(): void {
  // Antes de qualquer limpeza: uma sonda em andamento não pode reagendar nem
  // recriar a janela depois do encerramento.
  shuttingDown = true
  stopFullscreenWatch()
  deactivateOverlayInputMode()
  cancelDragSession()
  stopDisplayWatch?.()
  stopDisplayWatch = null
  bridgedWindow = null
  fullscreenPollMs = FULLSCREEN_POLL_MS
  autoHidden = false
  destroyOverlayWindow()
}

/** Hook exclusivo de teste: zera estado e timers. */
export function resetOverlayControllerForTests(): void {
  stopFullscreenWatch()
  if (inputModeTimer) clearTimeout(inputModeTimer)
  inputModeTimer = null
  stopDisplayWatch?.()
  stopDisplayWatch = null
  context = null
  hideOnFullscreen = false
  autoHidden = false
  pollBusy = false
  bridgedWindow = null
  fullscreenPollMs = FULLSCREEN_POLL_MS
  shuttingDown = false
  cancelDragSession()
  initialized = false
}
