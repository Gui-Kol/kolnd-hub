// Parser mínimo das notas de release do GitHub (Markdown).
//
// O corpo da release é escrito à mão (ou copiado do CHANGELOG) e não vale puxar
// um renderizador de Markdown inteiro só para o modal de novidades. Aqui só os
// blocos que aparecem de verdade viram estruturas tipadas; o resto é texto.
// Nada de HTML: o renderer monta os elementos React, então uma nota maliciosa
// nunca vira markup executável.

export type ReleaseNoteBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'bullet'; text: string }
  | { kind: 'code'; text: string }

/** Teto de blocos para uma nota fora do normal não inflar o DOM. */
const MAX_BLOCKS = 200

const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/
const BULLET_PATTERN = /^(?:[-*+]|\d+[.)])\s+(.*)$/
const HORIZONTAL_RULE_PATTERN = /^([-*_])\1{2,}$/

/**
 * Converte as notas em blocos simples: títulos (`#`), parágrafos, itens de
 * lista (`-`, `*`, `1.`) e blocos de código ( cercas ``` ).
 *
 * Linhas consecutivas sem marcação viram um único parágrafo (Markdown quebra
 * linhas com um espaço). Linhas em branco separam parágrafos. Entrada vazia ou
 * inválida devolve `[]`.
 */
export function parseReleaseNotes(source: string): ReleaseNoteBlock[] {
  if (typeof source !== 'string' || !source.trim()) return []

  const blocks: ReleaseNoteBlock[] = []
  let paragraph: string[] = []
  let code: string[] | null = null

  const flushParagraph = (): void => {
    const text = paragraph.join(' ').trim()
    if (text) blocks.push({ kind: 'paragraph', text })
    paragraph = []
  }

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd()

    if (/^```/.test(line.trim())) {
      if (code === null) {
        flushParagraph()
        code = []
      } else {
        if (code.length > 0) blocks.push({ kind: 'code', text: code.join('\n') })
        code = null
      }
      continue
    }

    if (code !== null) {
      code.push(rawLine)
      continue
    }

    const trimmed = line.trim()
    if (!trimmed) {
      flushParagraph()
      continue
    }

    if (HORIZONTAL_RULE_PATTERN.test(trimmed)) {
      flushParagraph()
      continue
    }

    const heading = HEADING_PATTERN.exec(trimmed)
    if (heading) {
      flushParagraph()
      const text = heading[2].trim()
      if (text) blocks.push({ kind: 'heading', text })
      continue
    }

    const bullet = BULLET_PATTERN.exec(trimmed)
    if (bullet) {
      flushParagraph()
      const text = bullet[1].trim()
      if (text) blocks.push({ kind: 'bullet', text })
      continue
    }

    // Citação (`>`) perde o marcador e entra no parágrafo corrente.
    paragraph.push(trimmed.replace(/^>\s?/, ''))
  }

  flushParagraph()
  if (code !== null && code.length > 0) blocks.push({ kind: 'code', text: code.join('\n') })

  return blocks.slice(0, MAX_BLOCKS)
}

/**
 * Data da publicação no formato longo pt-BR (ex.: "30 de novembro de 2026").
 * `null`/inválida devolve `null` — o modal simplesmente omite a linha.
 */
export function formatReleaseDate(publishedAt: string | null): string | null {
  if (!publishedAt) return null
  const date = new Date(publishedAt)
  if (Number.isNaN(date.getTime())) return null
  try {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long' }).format(date)
  } catch {
    return null
  }
}
