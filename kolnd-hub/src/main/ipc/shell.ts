import { clipboard, ipcMain, shell } from 'electron'
import { resolvePath } from '../processManager'
import { logger } from '../logger'
import type { IpcContext } from './lifecycle'

/**
 * Allowlist de URLs para abrir no navegador externo.
 * https://http://mailto: são os únicos esquemas permitidos — bloqueia
 * file://, javascript:, data: e esquemas de protocolo arbitrários
 * (qualquer XSS no renderer viraria um `app:launch` arbitrário; esta
 * allowlist limita o que o renderer consegue alcançar por fora).
 */
export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const scheme = parsed.protocol.toLowerCase()
    return scheme === 'https:' || scheme === 'http:' || scheme === 'mailto:'
  } catch {
    return false
  }
}

export function registerShellIpc(_ctx: IpcContext): void {
  ipcMain.handle('shell:openExternal', (_event, url: unknown) => {
    if (typeof url !== 'string' || !isAllowedExternalUrl(url)) {
      // Nunca loga a URL crua: mesmo com o esquema recusado, ela pode carregar
      // query/hash sensível. O esquema (ou "desconhecido") basta para o diagnóstico.
      let scheme = 'desconhecido'
      if (typeof url === 'string') {
        try {
          scheme = new URL(url).protocol
        } catch {
          // Entrada que nem é URL: não há esquema a registrar.
        }
      }
      logger.warn('shell', `openExternal bloqueado (esquema não permitido: ${scheme})`)
      return
    }
    void shell.openExternal(url)
  })

  ipcMain.handle('shell:openPath', (_event, path: unknown) => {
    if (typeof path !== 'string' || path.trim().length === 0 || path.length > 1024) return
    // Settings may store relative paths (../Kloud Games) or %VAR% paths.
    void shell.openPath(resolvePath(path))
  })

  // Cópia iniciada pelo usuário (ex.: link da sala do Chat). O texto é
  // validado aqui; o log guarda só o tamanho, nunca o conteúdo — a URL pode
  // carregar convite ou token.
  ipcMain.handle('clipboard:write', (_event, text: unknown) => {
    if (typeof text !== 'string' || text.length > 8192) {
      logger.warn('shell', 'clipboard:write bloqueado: texto inválido ou acima de 8 KB')
      return { ok: false }
    }
    try {
      clipboard.writeText(text)
      logger.info('shell', `texto copiado para a área de transferência (${text.length} caracteres)`)
      return { ok: true }
    } catch (err: unknown) {
      logger.warn(
        'shell',
        `falha ao copiar para a área de transferência: ${
          err instanceof Error ? err.message : String(err)
        }`
      )
      return { ok: false }
    }
  })
}
