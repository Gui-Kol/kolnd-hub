import { app, ipcMain } from 'electron'
import { HUB_PAGE_REPORT_CHANNEL } from '../../shared/hubControl'
import { USAGE_PAGES, type UsagePage } from '../../shared/usage'
import type { IpcContext } from '../ipc/lifecycle'
import { logger } from '../logger'
import { isAnyUninstallInProgress } from '../uninstaller'
import { createControlActions } from './actions'
import {
  controlEnvRecord,
  createControlSessionSecrets,
  rotateControlTokens,
  type ControlSessionSecrets
} from './session'
import { startControlServer, type ControlServerHandle } from './server'

/**
 * Composição do controle local no main do Hub.
 *
 * O servidor nasce depois de a janela existir, morre no `will-quit` e nunca
 * inicia durante uma desinstalação destrutiva. Se o named pipe falhar (nome em
 * uso/permissão), o Hub continua exatamente como antes: só o controle fica
 * indisponível e o Absolem reporta isso na ferramenta.
 */

let session: ControlSessionSecrets | null = null
let server: ControlServerHandle | null = null
let starting: Promise<void> | null = null
let stopping = false
let currentPage: UsagePage = 'dashboard'

/** Env atual para o filho Absolem; null quando o servidor não subiu. */
export function getHubControlEnv(): Record<string, string> | null {
  return session && server ? controlEnvRecord(session) : null
}

/**
 * Rotaciona os dois tokens preservando os nomes dos pipes. Chamado antes de
 * cada launch/relançamento do Absolem (T5). Sem servidor ativo, não há env.
 */
export function rotateHubControlSession(): Record<string, string> | null {
  if (!session || !server) {
    logger.warn('control', 'launch do Absolem sem env de controle: servidor local não está ativo')
    return null
  }
  session = rotateControlTokens(session)
  server.updateToken(session.hubToken)
  // Diagnóstico do launch (sem valores): confirma no log do Hub que o env foi
  // montado para o filho. Se o filho for elevado (UAC), o Windows pode
  // descartar esse env mesmo assim — o log [hubControl] do Absolem mostra.
  logger.info('control', 'tokens de controle rotacionados para o launch do Absolem')
  return controlEnvRecord(session)
}

/** Canal renderer -> main com a página atual (usado por `hub.status`). */
export function registerHubPageReportIpc(): void {
  ipcMain.handle(HUB_PAGE_REPORT_CHANNEL, (_event, page: unknown) => {
    if (typeof page === 'string' && (USAGE_PAGES as readonly string[]).includes(page)) {
      currentPage = page as UsagePage
    }
    return { success: true }
  })
}

export async function startHubControl(ctx: IpcContext): Promise<void> {
  if (isAnyUninstallInProgress()) {
    logger.info('control', 'desinstalação em andamento: controle local não iniciado')
    return
  }
  if (server) return
  if (starting) {
    await starting
    return
  }

  starting = (async () => {
    session = createControlSessionSecrets()
    const actions = createControlActions(ctx, {
      version: app.getVersion(),
      getCurrentPage: () => currentPage,
      getAbsolemEnv: getHubControlEnv,
      rotateAbsolemEnv: rotateHubControlSession
    })

    const handle = await startControlServer({
      pipeName: session.hubPipe,
      token: session.hubToken,
      version: app.getVersion(),
      execute: actions.execute,
      logger
    })

    if (!handle) {
      session = null
      logger.warn('control', 'controle local indisponível; o Hub segue normalmente')
      return
    }
    if (stopping) {
      await handle.close()
      session = null
      return
    }
    server = handle
    logger.info('control', 'controle local pronto para o Absolem')
  })()

  try {
    await starting
  } finally {
    starting = null
  }
}

export async function stopHubControl(): Promise<void> {
  stopping = true
  const handle = server
  server = null
  session = null
  await handle?.close()
}

app.once('will-quit', () => {
  void stopHubControl()
})
