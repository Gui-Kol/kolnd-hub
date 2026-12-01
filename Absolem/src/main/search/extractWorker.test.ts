import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { EXTRACT_MAX_INPUT_BYTES } from './extractProtocol'
import { handleExtractRequest } from './extractWorker'

function fixture(name: string): string {
  return readFileSync(new URL(`../../../tests/fixtures/html/${name}`, import.meta.url), 'utf8')
}

describe('worker de extração (entry do utilityProcess)', () => {
  it('extrai a mesma página do extrator síncrono', () => {
    const response = handleExtractRequest({
      type: 'extract',
      id: 7,
      html: fixture('article.html'),
      url: 'https://example.test/satelites'
    })

    expect(response).toMatchObject({ type: 'extract-result', id: 7, ok: true })
    if (!response.ok) throw new Error('esperava sucesso')
    expect(response.page.title).toBe('Artigo sobre satélites')
    expect(response.page.text).toContain('Como os satélites ficam em órbita')
    expect(response.page.text).not.toContain('Links patrocinados')
    expect(response.page.chars).toBe(response.page.text.length)
  })

  it('extrai HTML grande (dentro do limite) já truncado', () => {
    // Blocos diferentes: `joinBlocks` remove repetições consecutivas de propósito.
    const paragraphs = Array.from(
      { length: 400 },
      (_, index) => `<p>Parágrafo ${index}: ${'conteúdo de teste '.repeat(20)}</p>`
    )
    const html = `<html><body><article>${paragraphs.join('')}</article></body></html>`
    const response = handleExtractRequest({ type: 'extract', id: 10, html })

    expect(response.ok).toBe(true)
    if (!response.ok) throw new Error('esperava sucesso')
    expect(response.page.truncated).toBe(true)
    expect(response.page.chars).toBeLessThanOrEqual(8_000)
  })

  it('limita o tamanho também no filho', () => {
    const response = handleExtractRequest({
      type: 'extract',
      id: 8,
      html: 'x'.repeat(EXTRACT_MAX_INPUT_BYTES + 1)
    })

    expect(response).toMatchObject({
      type: 'extract-result',
      id: 8,
      ok: false,
      error: { code: 'too-large' }
    })
  })

  it('recusa mensagem fora do contrato sem derrubar o processo', () => {
    expect(handleExtractRequest({ id: 9, html: '<p>x</p>' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
    expect(handleExtractRequest(null)).toMatchObject({
      ok: false,
      error: { code: 'invalid-request' }
    })
  })
})
