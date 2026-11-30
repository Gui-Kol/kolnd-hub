import { describe, expect, it } from 'vitest'
import { GEMINI_API_KEY_URL, geminiKeySteps } from './geminiKey'

describe('guia da chave do Gemini', () => {
  it('aponta para o AI Studio por https (allowlist do shell:openExternal)', () => {
    expect(GEMINI_API_KEY_URL).toBe('https://aistudio.google.com/api-keys')
    expect(new URL(GEMINI_API_KEY_URL).protocol).toBe('https:')
  })

  it('passo a passo tem ao menos cinco passos, sem duplicatas', () => {
    expect(geminiKeySteps.length).toBeGreaterThanOrEqual(5)
    // A lista renderiza com `key={step}`; duplicata quebraria o React.
    expect(new Set(geminiKeySteps).size).toBe(geminiKeySteps.length)
  })
})
