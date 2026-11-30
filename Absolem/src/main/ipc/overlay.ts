import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import type { IpcError, OverlayStatusResult, SimpleResult } from '../../shared/ipc'
import {
  beginOverlayDragFromRequest,
  deactivateOverlayInputMode,
  endOverlayDragFromRequest,
  getOverlayStatus,
  hideOverlay,
  moveOverlayDragFromRequest,
  setOverlayInputModeFromRequest,
  setOverlayInteractiveFromRequest,
  setOverlayLayoutFromRequest,
  setOverlayShortcutFromRequest,
  showOverlay,
  toggleOverlay
} from '../overlay/controller'
import type { IpcContext } from './lifecycle'

/** Payload de canal sem argumentos: só `undefined`/`null` são aceitos. */
function isVoidPayload(value: unknown): boolean {
  return value === undefined || value === null
}

function failure(error: string): IpcError {
  return { ok: false, error }
}

function describe(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function voidChannel(
  channel: string,
  action: () => OverlayStatusResult
): (event: unknown, payload: unknown) => OverlayStatusResult {
  return (_event, payload) => {
    if (!isVoidPayload(payload)) {
      return failure(`Payload inválido para ${channel}: ${describe(payload)}`)
    }
    try {
      return action()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${channel}: ${message}`)
    }
  }
}

/**
 * Canais do overlay. Todo handler recebe `unknown`, valida e devolve
 * `{ ok, status }`; a mudança também é empurrada em `overlay:status-changed`
 * pelo controlador.
 */
export function registerOverlayIpc(ctx?: IpcContext): void {
  /** Só a janela do overlay pode arrastar a si mesma. */
  function isOverlaySender(event: { sender?: unknown }): boolean {
    if (!ctx) return true
    const overlay = ctx.getOverlayWindow()
    return Boolean(overlay && !overlay.isDestroyed() && overlay.webContents === event.sender)
  }

  ipcMain.handle(
    IPC.overlayShow,
    voidChannel(IPC.overlayShow, () => ({ ok: true, status: showOverlay() }))
  )
  ipcMain.handle(
    IPC.overlayHide,
    voidChannel(IPC.overlayHide, () => ({ ok: true, status: hideOverlay() }))
  )
  ipcMain.handle(
    IPC.overlayToggle,
    voidChannel(IPC.overlayToggle, () => ({ ok: true, status: toggleOverlay() }))
  )
  ipcMain.handle(
    IPC.overlayStatus,
    voidChannel(IPC.overlayStatus, () => ({ ok: true, status: getOverlayStatus() }))
  )

  ipcMain.handle(IPC.overlaySetLayout, (_event, payload: unknown): OverlayStatusResult => {
    try {
      return setOverlayLayoutFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlaySetLayout}: ${message}`)
    }
  })

  ipcMain.handle(IPC.overlaySetInteractive, (_event, payload: unknown): OverlayStatusResult => {
    try {
      return setOverlayInteractiveFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlaySetInteractive}: ${message}`)
    }
  })

  ipcMain.handle(IPC.overlaySetShortcut, (_event, payload: unknown): OverlayStatusResult => {
    try {
      return setOverlayShortcutFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlaySetShortcut}: ${message}`)
    }
  })

  // Arrasto: início e fim usam invoke; o movimento é fire-and-forget para não
  // criar centenas de promises por segundo.
  ipcMain.handle(IPC.overlayDragStart, (event, payload: unknown): SimpleResult => {
    if (!isOverlaySender(event)) return failure('Apenas o overlay pode ser arrastado.')
    try {
      return beginOverlayDragFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlayDragStart}: ${message}`)
    }
  })

  ipcMain.on(IPC.overlayDragMove, (event, payload: unknown) => {
    if (!isOverlaySender(event)) return
    try {
      moveOverlayDragFromRequest(payload)
    } catch {
      // Evento de alta frequência: um ponto ruim é descartado, o próximo vem.
    }
  })

  ipcMain.handle(IPC.overlayDragEnd, (event, payload: unknown): OverlayStatusResult => {
    if (!isOverlaySender(event)) return failure('Apenas o overlay pode ser arrastado.')
    try {
      return endOverlayDragFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlayDragEnd}: ${message}`)
    }
  })

  // Foco temporário do campo de texto: só a janela do overlay pode pedir.
  ipcMain.handle(IPC.overlaySetInputMode, (event, payload: unknown): SimpleResult => {
    if (!isOverlaySender(event)) return failure('Apenas o overlay pode ativar o campo de texto.')
    try {
      return setOverlayInputModeFromRequest(payload)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return failure(`Falha em ${IPC.overlaySetInputMode}: ${message}`)
    }
  })
}

/** Usado pelo encerramento (shutdown) e pelo painel de configurações. */
export { deactivateOverlayInputMode }
