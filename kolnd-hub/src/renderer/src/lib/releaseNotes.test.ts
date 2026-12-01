import { describe, expect, it } from 'vitest'
import { formatReleaseDate, parseReleaseNotes } from './releaseNotes'

describe('parseReleaseNotes', () => {
  it('devolve [] para entrada vazia/inválida', () => {
    expect(parseReleaseNotes('')).toEqual([])
    expect(parseReleaseNotes('   \n\n  ')).toEqual([])
    expect(parseReleaseNotes(null as unknown as string)).toEqual([])
  })

  it('separa títulos, itens e parágrafos', () => {
    const notes = [
      '## Alterado',
      '',
      '- **Fulano** mudou',
      '- Outra coisa',
      '',
      'Texto solto.'
    ].join('\n')
    expect(parseReleaseNotes(notes)).toEqual([
      { kind: 'heading', text: 'Alterado' },
      { kind: 'bullet', text: '**Fulano** mudou' },
      { kind: 'bullet', text: 'Outra coisa' },
      { kind: 'paragraph', text: 'Texto solto.' }
    ])
  })

  it('junta linhas consecutivas em um parágrafo e remove a marca de citação', () => {
    expect(parseReleaseNotes('primeira linha\n> segunda linha\n\noutro parágrafo')).toEqual([
      { kind: 'paragraph', text: 'primeira linha segunda linha' },
      { kind: 'paragraph', text: 'outro parágrafo' }
    ])
  })

  it('reconhece listas numeradas e separadores horizontais', () => {
    expect(parseReleaseNotes('1. primeiro\n2) segundo\n---\n')).toEqual([
      { kind: 'bullet', text: 'primeiro' },
      { kind: 'bullet', text: 'segundo' }
    ])
  })

  it('mantém blocos de código cercados', () => {
    expect(parseReleaseNotes('antes\n```\nlinha 1\nlinha 2\n```\ndepois')).toEqual([
      { kind: 'paragraph', text: 'antes' },
      { kind: 'code', text: 'linha 1\nlinha 2' },
      { kind: 'paragraph', text: 'depois' }
    ])
  })
})

describe('formatReleaseDate', () => {
  it('formata ISO em data longa pt-BR', () => {
    expect(formatReleaseDate('2026-11-30T12:00:00')).toBe('30 de novembro de 2026')
  })

  it('devolve null para ausente/inválida', () => {
    expect(formatReleaseDate(null)).toBeNull()
    expect(formatReleaseDate('')).toBeNull()
    expect(formatReleaseDate('não é data')).toBeNull()
  })
})
