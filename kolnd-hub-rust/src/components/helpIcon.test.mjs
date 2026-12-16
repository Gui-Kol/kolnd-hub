// Testes do ícone "?" de ajuda contextual (Task 09) — sem DOM real.
import test from 'node:test'
import assert from 'node:assert/strict'

import { HELP_ICON_ATTRIBUTES, HELP_ICON_SVG, createHelpIcon } from './helpIcon.mjs'

test('markup do "?" é SVG inline decorativo e acessível', () => {
  assert.ok(HELP_ICON_SVG.startsWith('<svg '))
  assert.ok(HELP_ICON_SVG.endsWith('</svg>'))
  assert.match(HELP_ICON_SVG, /aria-hidden="true"/)
  assert.match(HELP_ICON_SVG, /focusable="false"/)
  assert.match(HELP_ICON_SVG, /viewBox="0 0 16 16"/)
  assert.match(HELP_ICON_SVG, /currentColor/)
  assert.match(HELP_ICON_SVG, /<circle /)
  assert.match(HELP_ICON_SVG, /<path /)
})

test('atributos do ícone são somente os esperados', () => {
  assert.deepEqual(Object.keys(HELP_ICON_ATTRIBUTES), [
    'class',
    'viewBox',
    'width',
    'height',
    'fill',
    'aria-hidden',
    'focusable'
  ])
  assert.equal(HELP_ICON_ATTRIBUTES.class, 'kolnd-help-icon')
})

test('createHelpIcon monta SVG e três peças via DOM', () => {
  const created = []
  const fakeDocument = {
    createElementNS(namespace, tag) {
      const node = {
        namespace,
        tag,
        attributes: {},
        children: [],
        setAttribute(name, value) {
          this.attributes[name] = value
        },
        append(...children) {
          this.children.push(...children)
        }
      }
      created.push(node)
      return node
    }
  }

  const svg = createHelpIcon(fakeDocument)
  assert.equal(svg.namespace, 'http://www.w3.org/2000/svg')
  assert.equal(svg.tag, 'svg')
  assert.equal(svg.attributes.class, 'kolnd-help-icon')
  assert.equal(svg.attributes['aria-hidden'], 'true')
  assert.equal(svg.attributes.focusable, 'false')
  assert.equal(svg.children.length, 3)
  assert.deepEqual(
    svg.children.map((child) => child.tag),
    ['circle', 'path', 'circle']
  )
  assert.equal(
    svg.children.every((child) => child.namespace === 'http://www.w3.org/2000/svg'),
    true
  )
  assert.equal(svg.children[0].attributes.stroke, 'currentColor')
  assert.equal(svg.children[1].attributes['stroke-linecap'], 'round')
  assert.equal(svg.children[2].attributes.fill, 'currentColor')
  assert.equal(created.length, 4)
})

test('createHelpIcon exige document', () => {
  assert.throws(() => createHelpIcon(null), TypeError)
})
