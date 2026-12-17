// Ícone "?" de ajuda contextual (Task 09).
//
// SVG inline (sem requisição externa e sem dependência): o glifo é decorativo
// porque o botão de ajuda ao lado fornece o nome acessível (`aria-label`).
// O traço usa `currentColor` para herdar a cor de texto do gatilho (token do
// tema) em hover/focus/estado normal.

const SVG_NS = 'http://www.w3.org/2000/svg'

export const HELP_ICON_ATTRIBUTES = Object.freeze({
  class: 'kolnd-help-icon',
  viewBox: '0 0 16 16',
  width: '12',
  height: '12',
  fill: 'none',
  'aria-hidden': 'true',
  focusable: 'false'
})

// Peças do desenho: anel + interrogação + ponto. Mantidas como dados para que
// o markup estático e o nó DOM criado por `createHelpIcon` nunca divirjam.
const HELP_ICON_PARTS = Object.freeze([
  ['circle', { cx: '8', cy: '8', r: '6.5', stroke: 'currentColor', 'stroke-width': '1.5' }],
  [
    'path',
    {
      d: 'M6.1 6.1a1.9 1.9 0 1 1 2.7 1.7c-.5.3-.8.7-.8 1.3',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round'
    }
  ],
  ['circle', { cx: '8', cy: '11.4', r: '.9', fill: 'currentColor' }]
])

function serializeAttributes(attributes) {
  return Object.entries(attributes)
    .map(([name, value]) => `${name}="${value}"`)
    .join(' ')
}

/** Markup do SVG pronto para templates estáticos (nunca use com texto dinâmico). */
export const HELP_ICON_SVG = `<svg ${serializeAttributes(HELP_ICON_ATTRIBUTES)}>${HELP_ICON_PARTS.map(
  ([tag, attributes]) => `<${tag} ${serializeAttributes(attributes)}/>`
).join('')}</svg>`

/**
 * Cria o ícone "?" como nó DOM (sem `innerHTML`, para manter CSP estrita viável).
 *
 * @param {Document} [doc] Documento de destino; padrão `globalThis.document`.
 * @returns {SVGSVGElement}
 */
export function createHelpIcon(doc = globalThis.document) {
  if (!doc) throw new TypeError('createHelpIcon precisa de um document')
  const svg = doc.createElementNS(SVG_NS, 'svg')
  for (const [name, value] of Object.entries(HELP_ICON_ATTRIBUTES)) {
    svg.setAttribute(name, value)
  }
  for (const [tag, attributes] of HELP_ICON_PARTS) {
    const part = doc.createElementNS(SVG_NS, tag)
    for (const [name, value] of Object.entries(attributes)) {
      part.setAttribute(name, value)
    }
    svg.append(part)
  }
  return svg
}
