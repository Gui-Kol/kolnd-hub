import { ipcMain, session } from 'electron'
import { CHAT_PARTITION } from '../../shared/chat'
import { respondChatDisplayRequest } from '../chat'
import { logger } from '../logger'
import { getChatPrefs, setChatLastPath } from '../store'
import type { IpcContext } from './lifecycle'

/**
 * Só a janela principal pode ler/limpar a sessão do Chat: o guest não tem
 * preload nem `window.api`, mas qualquer outro WebContents do Hub também não
 * deve conseguir apagar os cookies da partição `persist:golive`.
 */
function isMainWindowSender(ctx: IpcContext, senderId: number): boolean {
  const mainWindow = ctx.getMainWindow()
  return mainWindow !== null && !mainWindow.isDestroyed() && senderId === mainWindow.webContents.id
}

async function clearChatSession(): Promise<{ ok: boolean; error?: string }> {
  try {
    const chatSession = session.fromPartition(CHAT_PARTITION)
    // Sem opções: cookies, localStorage, IndexedDB, service workers etc. da
    // PARTIÇÃO DO CHAT. Nenhuma outra partição/sessão do Hub é tocada.
    await chatSession.clearStorageData()
    await chatSession.clearCache()
  } catch (err: unknown) {
    logger.error(
      'chat',
      `falha ao limpar a sessão do Chat: ${err instanceof Error ? err.message : String(err)}`
    )
    return { ok: false, error: 'Não foi possível limpar a sessão do Chat. Tente novamente.' }
  }

  // Zera o caminho mesmo se o store estiver indisponível: a sessão já foi
  // limpa e o próximo boot deve cair em /groups, não em uma sala antiga.
  if (!setChatLastPath('').success) {
    logger.warn('chat', 'sessão do Chat limpa, mas o caminho da última sala não foi zerado')
  }
  logger.info('chat', 'sessão e cache do Chat limpos')
  return { ok: true }
}

/**
 * IPC do Chat (Go Live): seletor de tela, preferências (última sala) e limpeza
 * da sessão. O renderer nunca envia caminho na leitura; na limpeza não há
 * argumento. Tudo restrito à janela principal.
 */
export function registerChatIpc(ctx: IpcContext): void {
  ipcMain.handle('chat:respond-display-request', (event, payload: unknown) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn(
        'chat',
        'resposta de compartilhamento de tela recusada: remetente não é a janela principal'
      )
      return { ok: false }
    }

    return { ok: respondChatDisplayRequest(payload) }
  })

  ipcMain.handle('chat:get-preferences', (event) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn('chat', 'leitura da última sala recusada: remetente não é a janela principal')
      return { lastPath: '' }
    }
    return getChatPrefs()
  })

  ipcMain.handle('chat:clear-session', async (event) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn('chat', 'limpeza de sessão recusada: remetente não é a janela principal')
      return { ok: false, error: 'Operação não permitida.' }
    }
    return clearChatSession()
  })
}
