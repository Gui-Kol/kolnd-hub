import { describe, expect, it } from 'vitest'
import { layoutTreemap, type TreemapRect } from './treemap'

const W = 1000
const H = 600
const AREA = W * H
const EPS = 1e-6

function area(rect: TreemapRect): number {
  return rect.width * rect.height
}

function expectDentroDoQuadro(rects: TreemapRect[]): void {
  for (const rect of rects) {
    expect(rect.x).toBeGreaterThanOrEqual(-EPS)
    expect(rect.y).toBeGreaterThanOrEqual(-EPS)
    expect(rect.x + rect.width).toBeLessThanOrEqual(W + EPS)
    expect(rect.y + rect.height).toBeLessThanOrEqual(H + EPS)
  }
}

function expectSemSobreposicao(rects: TreemapRect[]): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i]
      const b = rects[j]
      const largura = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
      const altura = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
      const intersecao = largura > 0 && altura > 0 ? largura * altura : 0
      expect(intersecao).toBeLessThanOrEqual(EPS)
    }
  }
}

describe('layoutTreemap', () => {
  it('devolve [] para entrada vazia, total zero ou dimensões inválidas', () => {
    expect(layoutTreemap([], W, H)).toEqual([])
    expect(layoutTreemap([{ id: 'a', label: 'A', value: 0 }], W, H)).toEqual([])
    expect(
      layoutTreemap(
        [
          { id: 'a', label: 'A', value: -1 },
          { id: 'b', label: 'B', value: Number.NaN }
        ],
        W,
        H
      )
    ).toEqual([])
    expect(layoutTreemap([{ id: 'a', label: 'A', value: 1 }], 0, H)).toEqual([])
    expect(layoutTreemap([{ id: 'a', label: 'A', value: 1 }], W, -1)).toEqual([])
  })

  it('um item ocupa o quadro inteiro', () => {
    const rects = layoutTreemap([{ id: 'a', label: 'A', value: 5 }], W, H)
    expect(rects).toHaveLength(1)
    expect(rects[0]).toMatchObject({ id: 'a', label: 'A', value: 5, x: 0, y: 0 })
    expect(rects[0].width).toBeCloseTo(W, 9)
    expect(rects[0].height).toBeCloseTo(H, 9)
  })

  it('valores iguais geram áreas iguais e sem sobreposição', () => {
    const itens = [1, 2, 3, 4].map((n) => ({ id: `i${n}`, label: `Item ${n}`, value: 25 }))
    const rects = layoutTreemap(itens, W, H)
    expect(rects).toHaveLength(4)
    for (const rect of rects) expect(area(rect)).toBeCloseTo(AREA / 4, 6)
    expectDentroDoQuadro(rects)
    expectSemSobreposicao(rects)
  })

  it('valores muito desiguais preservam a proporção dentro da tolerância', () => {
    const itens = [
      { id: 'grande', label: 'Grande', value: 900_000 },
      { id: 'medio', label: 'Médio', value: 90_000 },
      { id: 'pequeno', label: 'Pequeno', value: 9_000 },
      { id: 'minimo', label: 'Mínimo', value: 1 }
    ]
    const total = itens.reduce((soma, item) => soma + item.value, 0)
    const rects = layoutTreemap(itens, W, H)
    expect(rects).toHaveLength(4)
    for (const rect of rects) {
      expect(Math.abs(area(rect) - (rect.value / total) * AREA)).toBeLessThanOrEqual(EPS * AREA)
    }
    expectDentroDoQuadro(rects)
    expectSemSobreposicao(rects)
  })

  it('descarta valores <= 0, ordena por valor e entrega um retângulo por item', () => {
    const rects = layoutTreemap(
      [
        { id: 'zero', label: 'Zero', value: 0 },
        { id: 'b', label: 'B', value: 10 },
        { id: 'a', label: 'A', value: 30 },
        { id: 'neg', label: 'Neg', value: -2 }
      ],
      W,
      H
    )
    expect(rects.map((rect) => rect.id)).toEqual(['a', 'b'])
    expect(rects[0].width * rects[0].height).toBeGreaterThan(rects[1].width * rects[1].height)
  })

  it('soma das áreas fecha o quadro e nada escapa dos limites', () => {
    const itens = Array.from({ length: 37 }, (_, i) => ({
      id: `p${i}`,
      label: `Pasta ${i}`,
      value: (i + 1) * 3.7
    }))
    const rects = layoutTreemap(itens, W, H)
    const soma = rects.reduce((total, rect) => total + area(rect), 0)
    expect(Math.abs(soma - AREA)).toBeLessThanOrEqual(EPS * AREA)
    expectDentroDoQuadro(rects)
    expectSemSobreposicao(rects)
  })

  it('é estável em empates (label/id) e não muta a entrada', () => {
    const itens = [
      { id: 'b', label: 'B', value: 10 },
      { id: 'a', label: 'A', value: 10 }
    ]
    const copia = JSON.parse(JSON.stringify(itens))
    const rects = layoutTreemap(itens, W, H)
    expect(rects.map((rect) => rect.id)).toEqual(['a', 'b'])
    expect(itens).toEqual(copia)
  })
})
