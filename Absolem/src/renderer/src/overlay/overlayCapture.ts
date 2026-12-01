import type { CaptureRequestPush } from '../../../shared/screen'
import { createDomGrabFactories, grabFrame } from '../capture/grab'

/**
 * Atende um pedido de captura do main: tira o frame e devolve pelo IPC.
 * Erro nunca vira exceção para o chamador; volta como `ok: false`.
 */
export async function sendCaptureFrame(push: CaptureRequestPush): Promise<void> {
  try {
    const frame = await grabFrame(push.sourceId, createDomGrabFactories(), {
      lossless: push.lossless
    })
    await window.absolem.capture.sendFrame({
      requestId: push.requestId,
      ok: true,
      mime: frame.mime,
      data: frame.data,
      width: frame.width,
      height: frame.height
    })
  } catch (err) {
    await window.absolem.capture.sendFrame({
      requestId: push.requestId,
      ok: false,
      error: err instanceof Error ? err.message.slice(0, 300) : 'falha ao capturar a tela'
    })
  }
}
