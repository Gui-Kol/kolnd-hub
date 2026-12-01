/**
 * Área de transferência (task 05, T3).
 *
 * Módulo puro: recebe um objeto com `readText`/`writeText` (o `clipboard` do
 * Electron é ligado em `instance.ts`). Leitura trunca em 100.000 caracteres;
 * escrita recusa acima do limite em vez de cortar o texto do usuário.
 */

export const CLIPBOARD_MAX_CHARS = 100_000

export interface ClipboardLike {
  readText: () => string
  writeText: (text: string) => void
}

export interface ClipboardReadResult {
  text: string
  chars: number
  truncated: boolean
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function readClipboard(clipboard: ClipboardLike): ClipboardReadResult {
  let raw: unknown
  try {
    raw = clipboard.readText()
  } catch (err) {
    throw new Error(`Falha ao ler a área de transferência: ${errorMessage(err)}`, { cause: err })
  }
  const text = typeof raw === 'string' ? raw : ''
  const truncated = text.length > CLIPBOARD_MAX_CHARS
  const clipped = truncated ? text.slice(0, CLIPBOARD_MAX_CHARS) : text
  return { text: clipped, chars: clipped.length, truncated }
}

export function writeClipboard(clipboard: ClipboardLike, text: unknown): { chars: number } {
  if (typeof text !== 'string') {
    throw new Error('O texto da área de transferência precisa ser string.')
  }
  if (text.length > CLIPBOARD_MAX_CHARS) {
    throw new Error(`O texto excede o limite de ${CLIPBOARD_MAX_CHARS} caracteres.`)
  }
  try {
    clipboard.writeText(text)
  } catch (err) {
    throw new Error(`Falha ao escrever na área de transferência: ${errorMessage(err)}`, {
      cause: err
    })
  }
  return { chars: text.length }
}
