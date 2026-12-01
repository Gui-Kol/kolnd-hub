import { describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_MAX_CHARS,
  readClipboard,
  writeClipboard,
  type ClipboardLike
} from './clipboardTools'

/**
 * Área de transferência (T3) com objeto fake: nada toca o clipboard real.
 */

function createClipboard(text = ''): ClipboardLike & {
  readText: ReturnType<typeof vi.fn>
  writeText: ReturnType<typeof vi.fn>
} {
  return {
    readText: vi.fn(() => text),
    writeText: vi.fn()
  }
}

describe('clipboard_read', () => {
  it('devolve o texto e a contagem de caracteres', () => {
    expect(readClipboard(createClipboard('olá'))).toEqual({
      text: 'olá',
      chars: 3,
      truncated: false
    })
  })

  it('trunca em 100.000 caracteres', () => {
    const result = readClipboard(createClipboard('a'.repeat(CLIPBOARD_MAX_CHARS + 10)))

    expect(result.truncated).toBe(true)
    expect(result.chars).toBe(CLIPBOARD_MAX_CHARS)
    expect(result.text).toHaveLength(CLIPBOARD_MAX_CHARS)
  })

  it('erro de leitura vira erro claro', () => {
    const clipboard: ClipboardLike = {
      readText: () => {
        throw new Error('acesso negado')
      },
      writeText: () => undefined
    }

    expect(() => readClipboard(clipboard)).toThrow(/Falha ao ler.*acesso negado/)
  })
})

describe('clipboard_write', () => {
  it('escreve o texto exato e devolve a contagem', () => {
    const clipboard = createClipboard()

    expect(writeClipboard(clipboard, 'copiar isto')).toEqual({ chars: 11 })
    expect(clipboard.writeText).toHaveBeenCalledWith('copiar isto')
  })

  it('recusa acima de 100.000 caracteres sem escrever', () => {
    const clipboard = createClipboard()

    expect(() => writeClipboard(clipboard, 'a'.repeat(CLIPBOARD_MAX_CHARS + 1))).toThrow(
      /excede o limite/
    )
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })

  it('recusa valor que não é texto', () => {
    const clipboard = createClipboard()

    expect(() => writeClipboard(clipboard, 123)).toThrow(/precisa ser string/)
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })
})
