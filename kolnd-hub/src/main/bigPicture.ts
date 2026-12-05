import { app, ipcMain, screen } from 'electron'
import type { BrowserWindow } from 'electron'
import { logger } from './logger'
import { isAnyUninstallInProgress } from './uninstaller'
import { getBigPicturePrefs, setBigPicturePrefs } from './store'
import type { IpcContext } from './ipc/lifecycle'
import {
  isValidBigPictureCapture,
  resolveBigPictureMonitor,
  type BigPictureEnterRequestedEvent,
  type BigPictureEnterResult,
  type BigPictureFullscreenEvent,
  type BigPictureMonitor,
  type BigPicturePrefsResult
} from '../shared/bigPicture'

/**
 * Big Picture: tela cheia no monitor configurado + snapshot/restauração da
 * janela principal (sem `BrowserWindow` nova).
 *
 * Separado do `window:set-full-screen` (tela cheia HTML do Chat): aqui o main
 * guarda bounds/maximizado/tela cheia ANTES de mexer na janela e restaura na
 * saída. O renderer nunca manda monitor/bounds — só pede entrar/sair; tudo é
 * resolvido e validado neste módulo.
 */

interface WindowSnapshot {
  bounds: { x: number; y: number; width: number; height: number }
  maximized: boolean
  fullScreen: boolean
}

const RESTORE_FALLBACK_MS = 1000

let active = false
let activeMonitorId: string | null = null
let snapshot: WindowSnapshot | null = null
let restoreTimer: ReturnType<typeof setTimeout> | null = null

// Restore pendente do último `exit`: uma nova entrada pode acontecer antes do
// `leave-full-screen` (ou do fallback de 1 s). O token/geração invalida o
// restore antigo para ele nunca sobrescrever os bounds da nova sessão.
let restoreToken = 0
let pendingRestore: (() => void) | null = null
let pendingRestoreWindow: BrowserWindow | null = null

// Janela em que os listeners de ciclo de vida já foram instalados. O registro
// dos IPCs acontece antes de `createWindow()`; por isso instalamos também no
// primeiro `enter` (quando a janela já existe).
let attachedWindow: BrowserWindow | null = null

function cancelPendingRestore(): void {
  restoreToken += 1
  if (restoreTimer) {
    clearTimeout(restoreTimer)
    restoreTimer = null
  }
  if (pendingRestoreWindow && pendingRestore) {
    pendingRestoreWindow.removeListener('leave-full-screen', pendingRestore)
  }
  pendingRestore = null
  pendingRestoreWindow = null
}

function clearState(): void {
  active = false
  activeMonitorId = null
  snapshot = null
  cancelPendingRestore()
}

function sendFullscreenChanged(win: BrowserWindow, event: BigPictureFullscreenEvent): void {
  if (win.isDestroyed()) return
  win.webContents.send('bigPicture:fullscreen-changed', event)
}

/**
 * Avisa o renderer para montar o overlay quando a entrada veio do atalho
 * global (o clique via IPC já monta pelo retorno do handler). Idempotente: o
 * App ignora o evento se o overlay já estiver visível. A captura acompanha o
 * evento porque o atalho não tem um `invoke` para devolver o resultado.
 */
function sendEnterRequested(win: BrowserWindow, captureDataUrl: string | null): void {
  if (win.isDestroyed()) return
  const event: BigPictureEnterRequestedEvent = { captureDataUrl }
  win.webContents.send('bigPicture:enter-requested', event)
}

/**
 * Captura a janela UMA vez, antes do fullscreen, para a desintegração em
 * partículas. Qualquer falha/estouro vira `null` (o renderer cai no fade) —
 * a entrada do Big Picture nunca pode ser bloqueada pela captura.
 */
async function captureWindowFrame(win: BrowserWindow): Promise<string | null> {
  try {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return null
    const image = await win.webContents.capturePage()
    if (win.isDestroyed() || image.isEmpty()) return null
    const dataUrl = image.toDataURL()
    return isValidBigPictureCapture(dataUrl) ? dataUrl : null
  } catch (err) {
    logger.warn('bigPicture', 'falha ao capturar a janela para a transição', err)
    return null
  }
}

/**
 * Instala os listeners de saída de tela cheia pelo SO e de destruição da
 * janela. Idempotente por janela: `registerBigPictureIpc` pode rodar antes de
 * `createWindow()` (contexto sem janela) e o `enter` completa depois.
 */
function attachWindowListeners(win: BrowserWindow): void {
  if (attachedWindow === win) return
  attachedWindow = win

  win.on('leave-full-screen', () => {
    // Saída pelo sistema (Esc/atalho do Windows). Quando é o nosso `exit`, o
    // estado já foi zerado antes do `setFullScreen(false)` e este handler é
    // ignorado — a restauração é feita pelo listener único do exit.
    if (!active) return
    if (win.isFullScreen()) return
    clearState()
    logger.info('bigPicture', 'saída da tela cheia detectada pelo sistema')
    sendFullscreenChanged(win, { active: false })
  })

  win.on('closed', () => {
    clearState()
    if (attachedWindow === win) attachedWindow = null
  })
}

function getDisplays(): Array<{
  id: number
  label: string
  bounds: { x: number; y: number; width: number; height: number }
  primary: boolean
}> {
  // O `Display` do Electron não expõe `primary`; o primário é o que
  // `screen.getPrimaryDisplay()` devolve. Derivamos o flag uma vez para a
  // ordenação e para o `resolveBigPictureMonitor`.
  const primaryId = screen.getPrimaryDisplay()?.id
  return screen.getAllDisplays().map((display) => ({
    ...display,
    primary: display.id === primaryId
  }))
}

function listBigPictureMonitors(): BigPictureMonitor[] {
  const displays = getDisplays().sort((a, b) => {
    if (a.primary !== b.primary) return a.primary ? -1 : 1
    if (a.bounds.x !== b.bounds.x) return a.bounds.x - b.bounds.x
    return a.bounds.y - b.bounds.y
  })
  return displays.map((display, index) => {
    const label =
      typeof display.label === 'string' && display.label.trim()
        ? display.label.trim()
        : `Monitor ${index + 1}`
    return {
      id: String(display.id),
      label,
      primary: display.primary === true,
      width: display.bounds.width,
      height: display.bounds.height
    }
  })
}

async function enterBigPicture(ctx: IpcContext): Promise<BigPictureEnterResult> {
  // Durante a desinstalação destrutiva a janela fica travada (mesma regra dos
  // controles de janela) — entrar em tela cheia esconderia o fluxo.
  if (isAnyUninstallInProgress()) {
    return { ok: false, error: 'Não é possível abrir o Big Picture durante a desinstalação.' }
  }

  const win = ctx.getMainWindow()
  if (!win) return { ok: false, error: 'Janela principal indisponível.' }

  // Já ativo: idempotente, sem sobrescrever o snapshot original.
  if (active) return { ok: true, monitorId: activeMonitorId ?? undefined }

  const monitor = resolveBigPictureMonitor(getDisplays(), getBigPicturePrefs().monitorId)
  if (!monitor) return { ok: false, error: 'Nenhum monitor disponível para o Big Picture.' }

  // Nova sessão invalida o restore pendente do exit anterior (inclusive o
  // listener de `leave-full-screen` e o timer de fallback).
  cancelPendingRestore()
  attachWindowListeners(win)

  // Captura ANTES de mexer na janela: depois do fullscreen a imagem já seria
  // da tela cheia, não do app no momento do clique. A promise pode demorar
  // alguns quadros; a falha vira null e o fluxo segue normalmente.
  const captureDataUrl = await captureWindowFrame(win)

  // A janela pode ter sido fechada durante a captura: nesse caso não há o que
  // posicionar e o renderer não deve montar o overlay órfão.
  if (win.isDestroyed()) return { ok: false, error: 'Janela principal indisponível.' }

  // O snapshot PRECISA ser tirado antes de unmaximize/setBounds/setFullScreen:
  // em Windows o fullscreen pode ser assíncrono e já teria perdido o estado
  // anterior se fosse lido depois.
  snapshot = {
    bounds: win.getBounds(),
    maximized: win.isMaximized(),
    fullScreen: win.isFullScreen()
  }

  if (snapshot.maximized) win.unmaximize()
  win.setBounds(monitor.bounds)
  win.setFullScreen(true)

  active = true
  activeMonitorId = String(monitor.id)
  sendEnterRequested(win, captureDataUrl)
  logger.info('bigPicture', `modo Big Picture ativado no monitor ${activeMonitorId}`)
  return { ok: true, monitorId: activeMonitorId, captureDataUrl }
}

/**
 * Entrada pelo atalho global: mesma validação/snapshot do IPC, sem duplicar o
 * fluxo. O evento `bigPicture:enter-requested` é o que faz o renderer montar
 * o overlay (o clique via IPC já o monta pelo retorno do handler).
 */
export async function toggleBigPicture(ctx: IpcContext): Promise<BigPictureEnterResult> {
  return enterBigPicture(ctx)
}

function exitBigPicture(ctx: IpcContext): { ok: boolean } {
  if (!active) return { ok: true }

  const win = ctx.getMainWindow()
  const saved = snapshot

  // Inativa antes do setFullScreen(false): o listener global de
  // `leave-full-screen` não deve emitir um segundo evento de saída.
  active = false
  activeMonitorId = null
  snapshot = null

  if (!win) return { ok: true }

  if (!saved) {
    cancelPendingRestore()
    win.setFullScreen(false)
    return { ok: true }
  }

  // Cancela qualquer restore anterior antes de agendar o novo; o token
  // capturado logo abaixo é o que valida a execução única.
  cancelPendingRestore()
  const token = restoreToken

  // O evento `leave-full-screen` pode chegar depois (ou não chegar, se a
  // janela for destruída); restaurar uma única vez é garantido pelos guards de
  // `restored` e de token (nova entrada cancela o restore antigo).
  let restored = false
  const finishRestore = (): void => {
    if (restored || token !== restoreToken) return
    restored = true
    if (restoreTimer) {
      clearTimeout(restoreTimer)
      restoreTimer = null
    }
    if (pendingRestoreWindow) {
      pendingRestoreWindow.removeListener('leave-full-screen', finishRestore)
      pendingRestoreWindow = null
    }
    if (pendingRestore === finishRestore) pendingRestore = null
    if (win.isDestroyed()) return
    if (saved.maximized) win.maximize()
    else win.setBounds(saved.bounds)
    if (saved.fullScreen) win.setFullScreen(true)
  }

  pendingRestore = finishRestore
  pendingRestoreWindow = win
  win.once('leave-full-screen', finishRestore)
  win.setFullScreen(false)
  restoreTimer = setTimeout(finishRestore, RESTORE_FALLBACK_MS)
  logger.info('bigPicture', 'modo Big Picture desativado')
  return { ok: true }
}

export function registerBigPictureIpc(ctx: IpcContext): void {
  const currentWindow = ctx.getMainWindow()
  if (currentWindow) attachWindowListeners(currentWindow)

  // Limpeza final: `leave-full-screen` pode não disparar se a janela morrer no
  // meio do caminho — o estado não pode sobreviver ao quit.
  app.once('will-quit', () => {
    clearState()
    attachedWindow = null
  })

  ipcMain.handle('bigPicture:get-prefs', () => getBigPicturePrefs())

  // O renderer não é confiável: o objeto cru passa pelo normalizador do store.
  ipcMain.handle('bigPicture:set-prefs', (_event, value: unknown): BigPicturePrefsResult =>
    setBigPicturePrefs(value)
  )

  ipcMain.handle('bigPicture:get-monitors', () => listBigPictureMonitors())

  ipcMain.handle('bigPicture:enter', () => enterBigPicture(ctx))

  ipcMain.handle('bigPicture:exit', () => exitBigPicture(ctx))

  ipcMain.handle('bigPicture:status', () => ({ active }))
}
