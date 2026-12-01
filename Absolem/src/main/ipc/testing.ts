import type { IpcEventLike } from '../security/ipcGuard'

/**
 * Eventos sintéticos usados pelos testes de IPC (sem Electron real).
 *
 * O guard exige `senderFrame` da origem do app. Estes helpers deixam explícito
 * que o teste está simulando o renderer empacotado — ou uma chamada recusada.
 */

export const TEST_RENDERER_URL = 'file:///C:/Absolem/out/renderer/index.html'

export function trustedEvent(url: string = TEST_RENDERER_URL): IpcEventLike {
  return { senderFrame: { url } }
}

export function untrustedEvent(): IpcEventLike {
  return {}
}
