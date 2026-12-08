import { ipcMain, session } from 'electron'
import { CHAT_PARTITION, WHATSAPP_PREFS_DEFAULT, type WhatsAppPrefs } from '../../shared/chat'
import {
  getChatAdBlockStats,
  resetChatAdBlockStats,
  respondChatDisplayRequest,
  setChatAdBlock
} from '../chat'
import { logger } from '../logger'
import { getChatPrefs, setChatLastPath, setChatWhatsAppPrefs } from '../store'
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
  resetChatAdBlockStats()
  logger.info('chat', 'sessão e cache do Chat limpos')
  return { ok: true }
}

/**
 * Valida `{ enabled: boolean }` sem aceitar chaves extras: o renderer pode
 * estar comprometido e o payload nunca atravessa direto para o store.
 */
function parseAdBlockPayload(payload: unknown): { ok: true; enabled: boolean } | { ok: false } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false }
  const record = payload as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 1 || keys[0] !== 'enabled') return { ok: false }
  if (typeof record.enabled !== 'boolean') return { ok: false }
  return { ok: true, enabled: record.enabled }
}

/**
 * Valida um patch parcial de `chatPrefs.whatsapp`: só `enabled`/`sound`/`muted`,
 * todos booleanos, ao menos uma chave e nenhuma chave desconhecida.
 */
function parseWhatsAppPrefsPayload(
  payload: unknown
): { ok: true; patch: Partial<WhatsAppPrefs> } | { ok: false } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false }
  const record = payload as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0) return { ok: false }

  const patch: Partial<WhatsAppPrefs> = {}
  for (const key of keys) {
    if (key !== 'enabled' && key !== 'sound' && key !== 'muted') return { ok: false }
    const value = record[key]
    if (typeof value !== 'boolean') return { ok: false }
    patch[key] = value
  }
  return { ok: true, patch }
}

/**
 * IPC do Chat (Go Live): seletor de tela, preferências (última sala e
 * bloqueador de anúncios), contador agregado e limpeza da sessão. O renderer
 * nunca envia caminho na leitura; na limpeza não há argumento. Tudo restrito à
 * janela principal.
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
      return { lastPath: '', adBlock: true, whatsapp: { ...WHATSAPP_PREFS_DEFAULT } }
    }
    return getChatPrefs()
  })

  ipcMain.handle('chat:set-adblock', (event, payload: unknown) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn('chat', 'alteração do bloqueador recusada: remetente não é a janela principal')
      return { success: false, error: 'Operação não permitida.' }
    }
    const parsed = parseAdBlockPayload(payload)
    if (!parsed.ok) {
      logger.warn('chat', 'alteração do bloqueador recusada: payload inválido')
      return { success: false, error: 'Valor inválido para o bloqueador de anúncios.' }
    }
    return setChatAdBlock(parsed.enabled)
  })

  ipcMain.handle('chat:set-whatsapp-prefs', (event, payload: unknown) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn(
        'chat',
        'alteração das preferências do WhatsApp recusada: remetente não é a janela principal'
      )
      return { success: false, error: 'Operação não permitida.' }
    }
    const parsed = parseWhatsAppPrefsPayload(payload)
    if (!parsed.ok) {
      logger.warn('chat', 'alteração das preferências do WhatsApp recusada: payload inválido')
      return { success: false, error: 'Preferências do WhatsApp inválidas.' }
    }
    return setChatWhatsAppPrefs(parsed.patch)
  })

  // Só o contador agregado e em memória; nenhuma URL/domínio sai daqui.
  ipcMain.handle('chat:adblock-stats', (event) => {
    if (!isMainWindowSender(ctx, event.sender.id)) return { blocked: 0 }
    return getChatAdBlockStats()
  })

  ipcMain.handle('chat:clear-session', async (event) => {
    if (!isMainWindowSender(ctx, event.sender.id)) {
      logger.warn('chat', 'limpeza de sessão recusada: remetente não é a janela principal')
      return { ok: false, error: 'Operação não permitida.' }
    }
    return clearChatSession()
  })
}
