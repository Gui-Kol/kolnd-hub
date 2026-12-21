import { HUB_CONTROL_ENV_KEYS, ABSOLEM_CONTROL_PIPE_PREFIX } from '../../shared/hubControl'
import { getMainWindow } from '../lifecycle'
import { logger } from '../logger'
import { startAbsolemUiCommandServer, type AbsolemUiCommandServerHandle } from './uiCommandServer'

/**
 * Ligação do servidor de comandos UI ao processo real (task v1.4.5/03, T2).
 *
 * Só sobe quando o Hub lançou este Absolem com `ABSOLEM_CONTROL_PIPE` e
 * `ABSOLEM_CONTROL_TOKEN`. Fora desse fluxo não existe pipe, porta nem token:
 * o app aberto direto continua sem expor configuração alguma.
 */

let uiCommandServer: AbsolemUiCommandServerHandle | null = null

export function startAbsolemUiCommandFromEnv(): Promise<void> {
  const pipeName = process.env[HUB_CONTROL_ENV_KEYS.absolemPipe]?.trim() ?? ''
  const token = process.env[HUB_CONTROL_ENV_KEYS.absolemToken]?.trim() ?? ''
  if (
    !pipeName ||
    !token ||
    !pipeName.startsWith(ABSOLEM_CONTROL_PIPE_PREFIX) ||
    token.length > 256
  ) {
    // Diagnóstico de boot (sem valores): mesmo silêncio que confundiu o
    // diagnóstico ao vivo — o canal reverso nem tentou subir.
    logger.warn(
      'hubControl',
      'canal de comandos UI não iniciado: ABSOLEM_CONTROL_PIPE/TOKEN ausentes ou inválidos ' +
        'neste processo (fora do launch do Hub ou env descartado na elevação UAC)'
    )
    return Promise.resolve()
  }

  return startAbsolemUiCommandServer({
    pipeName,
    token,
    deps: { getMainWindow },
    logger
  })
    .then((handle) => {
      if (handle) {
        uiCommandServer = handle
        logger.info('hubControl', 'canal de comandos UI pronto para o Hub')
      }
    })
    .catch((err: unknown) => {
      logger.warn('hubControl', 'falha ao iniciar o canal de comandos UI', err)
    })
}

export function stopAbsolemUiCommand(): Promise<void> {
  const handle = uiCommandServer
  uiCommandServer = null
  return handle?.close() ?? Promise.resolve()
}
