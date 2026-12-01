import { extractReadable } from './extract'
import {
  EXTRACT_MAX_INPUT_BYTES,
  type ExtractRequest,
  type ExtractResponse
} from './extractProtocol'

/**
 * Entry do `utilityProcess` de extração (task 10, item 10).
 *
 * Este arquivo é emitido como `out/main/extractWorker.js` pelo segundo input do
 * build do main. Ele é o único ponto de produção que executa o `linkedom` no
 * caminho de busca: recebe `{ id, html, url }`, extrai e responde com o mesmo
 * `ExtractedPage` de sempre. A main nunca espera o parser de forma síncrona.
 *
 * Rodar fora do Electron (vitest) é seguro: sem `process.parentPort` nenhum
 * listener é registrado e `handleExtractRequest` pode ser chamado diretamente.
 */

interface ParentPortLike {
  on(event: 'message', listener: (messageEvent: { data: unknown }) => void): unknown
  postMessage(message: unknown): void
}

function failure(id: number, code: string, message: string): ExtractResponse {
  return { type: 'extract-result', id, ok: false, error: { code, message } }
}

/**
 * Processa uma mensagem crua. Exportado para teste sem subir processo; valida
 * o formato e o tamanho de novo porque o filho não confia no pai.
 */
export function handleExtractRequest(value: unknown): ExtractResponse {
  if (!value || typeof value !== 'object')
    return failure(0, 'invalid-request', 'Mensagem inválida.')
  const request = value as Partial<ExtractRequest>
  const id = typeof request.id === 'number' ? request.id : 0
  if (request.type !== 'extract' || typeof request.html !== 'string') {
    return failure(id, 'invalid-request', 'Requisição de extração inválida.')
  }
  if (Buffer.byteLength(request.html, 'utf8') > EXTRACT_MAX_INPUT_BYTES) {
    return failure(id, 'too-large', 'HTML acima do limite de extração.')
  }
  const url = typeof request.url === 'string' ? request.url : undefined
  try {
    const page = extractReadable(request.html, url)
    return { type: 'extract-result', id, ok: true, page }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return failure(id, 'extraction-failed', message)
  }
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort

if (parentPort && typeof parentPort.on === 'function') {
  parentPort.on('message', (messageEvent) => {
    let response: ExtractResponse
    try {
      response = handleExtractRequest(messageEvent?.data)
    } catch (err) {
      // Falha inesperada fora da extração: ainda responde para a main não
      // depender do timeout. O processo segue vivo para a próxima requisição.
      const message = err instanceof Error ? err.message : String(err)
      response = failure(0, 'worker-failure', message)
    }
    parentPort.postMessage(response)
  })
}
