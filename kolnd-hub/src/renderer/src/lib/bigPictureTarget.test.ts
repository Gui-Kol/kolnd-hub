import { describe, expect, it } from 'vitest'
import {
  buildTargetDrawOps,
  buildTargetSpecFromConstants,
  drawTargetCanvas,
  measureBigPictureTarget,
  renderBigPictureTarget,
  type BigPictureTargetSpec,
  type TargetCard
} from './bigPictureTarget'

// Elementos/canvas falsos: o teste roda em `environment: 'node'` e não toca em
// DOM real. Cada fake responde só ao que o módulo lê (rect, computed style,
// querySelector/querySelectorAll e atributos).

interface RectInit {
  x?: number
  y?: number
  width?: number
  height?: number
}

type StyleInit = Record<string, string>

interface FakeView {
  innerWidth: number
  innerHeight: number
  devicePixelRatio: number
  getComputedStyle?: (element: Element) => CSSStyleDeclaration
  document?: { documentElement: FakeElement | null }
}

interface ElementInit {
  tagName?: string
  rect?: RectInit
  style?: StyleInit
  text?: string
  attrs?: Record<string, string>
  queries?: Record<string, FakeElement>
  allQueries?: Record<string, FakeElement[]>
}

function makeStyle(values: StyleInit = {}): CSSStyleDeclaration {
  const data: StyleInit = {
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    zIndex: 'auto',
    ...values
  }
  return {
    ...data,
    getPropertyValue: (name: string): string => data[name] ?? ''
  } as unknown as CSSStyleDeclaration
}

class FakeElement {
  tagName: string
  textContent: string
  style: CSSStyleDeclaration
  parentElement: FakeElement | null = null
  ownerDocument: Document
  private rect: Required<RectInit>
  private attrs: Record<string, string>
  private queries: Record<string, FakeElement>
  private allQueries: Record<string, FakeElement[]>

  constructor(init: ElementInit, doc: Document) {
    this.tagName = init.tagName ?? 'DIV'
    this.textContent = init.text ?? ''
    this.style = makeStyle(init.style)
    this.ownerDocument = doc
    this.attrs = init.attrs ?? {}
    this.queries = init.queries ?? {}
    this.allQueries = init.allQueries ?? {}
    const rect = init.rect ?? {}
    this.rect = {
      x: rect.x ?? 0,
      y: rect.y ?? 0,
      width: rect.width ?? 100,
      height: rect.height ?? 100
    }
  }

  getBoundingClientRect(): DOMRect {
    const { x, y, width, height } = this.rect
    return {
      x,
      y,
      width,
      height,
      top: y,
      left: x,
      right: x + width,
      bottom: y + height,
      toJSON: () => ({})
    } as DOMRect
  }

  querySelector(selector: string): Element | null {
    const element = this.queries[selector] ?? this.allQueries[selector]?.[0] ?? null
    return element as unknown as Element | null
  }

  querySelectorAll(selector: string): Element[] {
    const list = this.allQueries[selector]
    if (list) return list as unknown as Element[]
    const single = this.queries[selector]
    return single ? ([single] as unknown as Element[]) : []
  }

  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null
  }
}

function makeView(): FakeView {
  return {
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    getComputedStyle: (element: Element) => (element as unknown as FakeElement).style
  }
}

const PALETTE_STYLE: StyleInit = {
  '--bg-base': '#0e141b',
  '--surface-2': '#1b2430',
  '--surface-3': '#222d3a',
  '--text-primary': '#e8eaed',
  '--text-secondary': '#a8b3bd',
  '--accent': '#e2a33f',
  '--accent-muted': 'rgba(226, 163, 63, 0.12)',
  '--accent-border': 'rgba(226, 163, 63, 0.32)',
  '--border-subtle': 'rgba(255, 255, 255, 0.06)',
  '--border-strong': 'rgba(255, 255, 255, 0.1)'
}

const BG_SRC = 'data:image/png;base64,YmFja2dyb3VuZA=='
const ICON_FOCUS = 'data:image/png;base64,ZG9t'
const ICON_LEFT = 'data:image/png;base64,bGVmdA=='

function buildMeasuredFixture() {
  const view = makeView()
  const doc = { defaultView: view } as unknown as Document
  const make = (init: ElementInit): FakeElement => new FakeElement(init, doc)

  const background = make({
    tagName: 'IMG',
    rect: { x: -19, y: -10.5, width: 1958.4, height: 1101.6 },
    attrs: { src: BG_SRC },
    style: { opacity: '0.85', filter: 'blur(2px)', objectFit: 'cover' }
  })

  const focusIcon = make({
    tagName: 'IMG',
    rect: { x: 848, y: 352, width: 224, height: 224 },
    attrs: { src: ICON_FOCUS }
  })
  const focusOption = make({
    rect: { x: 828, y: 332, width: 264, height: 264 },
    attrs: { 'aria-selected': 'true' },
    style: {
      borderTopLeftRadius: '12px',
      borderTopWidth: '2px',
      borderTopColor: 'rgba(226, 163, 63, 0.32)',
      backgroundColor: 'rgba(0, 0, 0, 0)'
    },
    queries: { img: focusIcon }
  })
  const focusWrapper = make({ style: { opacity: '1', zIndex: '10' } })
  focusOption.parentElement = focusWrapper

  const leftIcon = make({
    tagName: 'IMG',
    rect: { x: 534, y: 415, width: 140, height: 140 },
    attrs: { src: ICON_LEFT }
  })
  const leftOption = make({
    rect: { x: 521.5, y: 402.5, width: 165, height: 165 },
    attrs: { 'aria-selected': 'false' },
    style: {
      borderTopLeftRadius: '12px',
      borderTopWidth: '2px',
      borderTopColor: 'rgba(255, 255, 255, 0.06)'
    },
    queries: { img: leftIcon }
  })
  const leftWrapper = make({ style: { opacity: '0.55', zIndex: '9' } })
  leftOption.parentElement = leftWrapper

  const offscreenOption = make({
    rect: { x: 2200, y: 332, width: 264, height: 264 },
    attrs: { 'aria-selected': 'false' }
  })
  offscreenOption.parentElement = make({ style: { opacity: '1', zIndex: '8' } })

  const hiddenOption = make({
    rect: { x: 100, y: 100, width: 264, height: 264 },
    style: { visibility: 'hidden' }
  })
  hiddenOption.parentElement = make({ style: { opacity: '1', zIndex: '8' } })

  const carousel = make({
    rect: { x: 0, y: 302, width: 1920, height: 330 },
    allQueries: {
      '[role="option"]': [focusOption, leftOption, offscreenOption, hiddenOption]
    }
  })

  const title = make({
    tagName: 'H2',
    rect: { x: 600, y: 656, width: 720, height: 40 },
    text: 'Jogo Teste',
    style: {
      fontSize: '36px',
      fontWeight: '900',
      color: '#e8eaed',
      fontFamily: 'Inter',
      lineHeight: '40px',
      letterSpacing: '-0.9px',
      textTransform: 'none'
    }
  })
  const meta = make({
    tagName: 'P',
    rect: { x: 700, y: 708, width: 520, height: 20 },
    text: 'Steam· 2h no total',
    style: {
      fontSize: '14px',
      fontWeight: '400',
      color: '#a8b3bd',
      fontFamily: 'Inter',
      lineHeight: '20px',
      letterSpacing: 'normal'
    }
  })
  const badge = make({
    tagName: 'SPAN',
    rect: { x: 904, y: 748, width: 112, height: 30 },
    text: 'A Jogar',
    attrs: { title: 'Enter ou clique no centro para jogar' },
    style: {
      fontSize: '12px',
      fontWeight: '700',
      color: '#e2a33f',
      fontFamily: 'Inter',
      lineHeight: '16px',
      letterSpacing: '0.6px',
      textTransform: 'uppercase',
      backgroundColor: 'rgba(226, 163, 63, 0.12)',
      borderTopColor: 'rgba(226, 163, 63, 0.32)',
      borderTopWidth: '1px',
      borderTopLeftRadius: '9999px'
    }
  })
  const block = make({
    queries: { p: meta, 'span[title]': badge }
  })
  const row = make({})
  title.parentElement = row
  row.parentElement = block

  const root = make({
    rect: { x: 0, y: 0, width: 1920, height: 1080 },
    style: PALETTE_STYLE,
    queries: {
      '[data-testid="big-picture-background"]': background,
      '[data-testid="big-picture-carousel"]': carousel,
      h2: title,
      'span[title]': badge
    }
  })
  view.document = { documentElement: root }

  return { root, background, focusOption, leftOption, carousel, title, meta, badge, view }
}

function cardByOffset(spec: BigPictureTargetSpec, offset: number): TargetCard {
  const card = spec.cards.find((candidate) => candidate.offset === offset)
  if (!card) throw new Error(`card ${offset} ausente`)
  return card
}

describe('measureBigPictureTarget', () => {
  it('mede fundo, cards visíveis e textos do DOM montado', () => {
    const { root } = buildMeasuredFixture()
    const spec = measureBigPictureTarget(root as unknown as ParentNode)

    expect(spec).not.toBeNull()
    expect(spec?.viewport).toEqual({ width: 1920, height: 1080 })
    expect(spec?.background).toMatchObject({
      src: BG_SRC,
      fit: 'cover',
      opacity: 0.85,
      blurPx: 2,
      color: '#0e141b'
    })
    // Offscreen e `visibility: hidden` ficam fora.
    expect(spec?.cards).toHaveLength(2)

    const focus = cardByOffset(spec as BigPictureTargetSpec, 0)
    expect(focus).toMatchObject({
      focused: true,
      zIndex: 10,
      opacity: 1,
      radius: 12,
      borderWidth: 2,
      borderColor: 'rgba(226, 163, 63, 0.32)'
    })
    expect(focus.icon).toEqual({
      src: ICON_FOCUS,
      rect: { x: 848, y: 352, width: 224, height: 224 }
    })

    const left = cardByOffset(spec as BigPictureTargetSpec, -1)
    expect(left.focused).toBe(false)
    expect(left.opacity).toBe(0.55)
    expect(left.zIndex).toBe(9)
    expect(left.radius).toBeCloseTo(7.5, 5)
    expect(left.borderWidth).toBeCloseTo(1.25, 5)
    expect(left.icon?.src).toBe(ICON_LEFT)

    expect(spec?.title).toMatchObject({
      text: 'Jogo Teste',
      align: 'center',
      wrap: true
    })
    expect(spec?.title?.font).toMatchObject({
      size: 36,
      weight: 900,
      color: '#e8eaed',
      lineHeight: 40
    })
    expect(spec?.meta?.text).toBe('Steam · 2h no total')
    expect(spec?.meta?.font.color).toBe('#a8b3bd')
    expect(spec?.badge?.text).toBe('A JOGAR')
    expect(spec?.badge?.background).toBe('rgba(226, 163, 63, 0.12)')
    expect(spec?.badge?.borderColor).toBe('rgba(226, 163, 63, 0.32)')
  })

  it('mede iniciais quando o card não tem ícone', () => {
    const view = makeView()
    const doc = { defaultView: view } as unknown as Document
    const make = (init: ElementInit): FakeElement => new FakeElement(init, doc)

    const initials = make({
      tagName: 'SPAN',
      rect: { x: 900, y: 440, width: 120, height: 60 },
      text: 'HA',
      style: {
        fontSize: '48px',
        fontWeight: '900',
        color: '#a8b3bd',
        fontFamily: 'Inter',
        lineHeight: '56px'
      }
    })
    const option = make({
      rect: { x: 828, y: 332, width: 264, height: 264 },
      attrs: { 'aria-selected': 'true' },
      style: { borderTopColor: 'rgba(226, 163, 63, 0.32)', borderTopWidth: '2px' },
      queries: { span: initials }
    })
    option.parentElement = make({ style: { opacity: '1', zIndex: '10' } })
    const carousel = make({
      allQueries: { '[role="option"]': [option] }
    })
    const root = make({
      rect: { x: 0, y: 0, width: 1920, height: 1080 },
      style: PALETTE_STYLE,
      queries: { '[data-testid="big-picture-carousel"]': carousel }
    })

    const spec = measureBigPictureTarget(root as unknown as ParentNode)
    expect(spec?.cards).toHaveLength(1)
    expect(spec?.cards[0].icon).toBeNull()
    expect(spec?.cards[0].initials).toMatchObject({
      text: 'HA',
      rect: { x: 900, y: 440, width: 120, height: 60 }
    })
    expect(spec?.cards[0].initials?.font.size).toBe(48)
  })

  it('tolera DOM parcial devolvendo null (sem carrossel/opções/viewport)', () => {
    const view = makeView()
    const doc = { defaultView: view } as unknown as Document
    const make = (init: ElementInit): FakeElement => new FakeElement(init, doc)
    const root = make({
      rect: { x: 0, y: 0, width: 1920, height: 1080 },
      queries: {}
    })

    expect(measureBigPictureTarget(root as unknown as ParentNode)).toBeNull()
    expect(measureBigPictureTarget({} as ParentNode)).toBeNull()
    // Sem `document` no ambiente node, o default também é null.
    expect(measureBigPictureTarget()).toBeNull()
  })

  it('funciona sem getComputedStyle, caindo nos tokens/fallbacks', () => {
    const view: FakeView = { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1 }
    const doc = { defaultView: view } as unknown as Document
    const make = (init: ElementInit): FakeElement => new FakeElement(init, doc)

    const option = make({
      rect: { x: 828, y: 332, width: 264, height: 264 },
      attrs: { 'aria-selected': 'true' }
    })
    option.parentElement = make({})
    const carousel = make({ allQueries: { '[role="option"]': [option] } })
    const title = make({
      tagName: 'H2',
      rect: { x: 600, y: 656, width: 720, height: 40 },
      text: 'Jogo'
    })
    const root = make({
      rect: { x: 0, y: 0, width: 1920, height: 1080 },
      queries: { '[data-testid="big-picture-carousel"]': carousel, h2: title }
    })

    const spec = measureBigPictureTarget(root as unknown as ParentNode)
    expect(spec).not.toBeNull()
    expect(spec?.cards).toHaveLength(1)
    expect(spec?.cards[0].borderColor).toBe('rgba(226, 163, 63, 0.32)')
    expect(spec?.title?.font.size).toBe(16)
    expect(spec?.background.src).toBeNull()
  })
})

describe('buildTargetSpecFromConstants', () => {
  const icons = [
    'data:image/png;base64,Mg==',
    'data:image/png;base64,MQ==',
    'data:image/png;base64,MA==',
    'data:image/png;base64,MQ==',
    'data:image/png;base64,Mg=='
  ]
  const names = ['Dois', 'Um', 'Foco', 'Um', 'Dois']

  it('desenha 5 cards com foco central e escalas/opacidades do carrossel em 1080p', () => {
    const spec = buildTargetSpecFromConstants(
      { width: 1920, height: 1080 },
      { background: BG_SRC, icons, names, focusIndex: 2, title: 'Foco', meta: 'Steam' }
    )

    expect(spec.viewport).toEqual({ width: 1920, height: 1080 })
    expect(spec.cards).toHaveLength(5)
    expect(spec.background).toMatchObject({ src: BG_SRC, fit: 'cover', opacity: 0.85, blurPx: 2 })

    const focus = cardByOffset(spec, 0)
    expect(focus.rect).toEqual({ x: 828, y: 335, width: 264, height: 264 })
    expect(focus.zIndex).toBe(10)
    expect(focus.opacity).toBe(1)
    expect(focus.borderColor).toBe('rgba(226, 163, 63, 0.32)')

    const left = cardByOffset(spec, -1)
    expect(left.rect.width).toBe(165)
    expect(left.rect.x + left.rect.width / 2).toBeCloseTo(604, 5)
    expect(left.rect.y + left.rect.height / 2).toBeCloseTo(485, 5)
    expect(left.opacity).toBe(0.55)
    expect(left.zIndex).toBe(9)

    const far = cardByOffset(spec, -2)
    expect(far.rect.width).toBe(132)
    expect(far.rect.x + far.rect.width / 2).toBeCloseTo(248, 5)
    expect(far.rect.y + far.rect.height / 2).toBeCloseTo(491, 5)
    expect(far.opacity).toBe(0.2)
    expect(far.zIndex).toBe(8)

    expect(spec.title?.text).toBe('Foco')
    expect(spec.meta?.text).toBe('Steam')
    expect(spec.badge?.text).toBe('A JOGAR')
  })

  it('mantém o foco centralizado em 1440p e 4K', () => {
    for (const viewport of [
      { width: 2560, height: 1440 },
      { width: 3840, height: 2160 }
    ]) {
      const spec = buildTargetSpecFromConstants(viewport, { icons, focusIndex: 2 })
      const focus = cardByOffset(spec, 0)
      expect(focus.rect.x + focus.rect.width / 2).toBeCloseTo(viewport.width / 2, 5)
      expect(focus.rect.y + focus.rect.height / 2).toBeCloseTo(viewport.height / 2 - 73, 5)
      expect(cardByOffset(spec, 1).rect.x + 82.5).toBeCloseTo(viewport.width / 2 + 356, 5)
    }
  })

  it('lista vazia não inventa cards nem textos e mantém a viewport válida', () => {
    const spec = buildTargetSpecFromConstants({ width: 1920, height: 1080 })
    expect(spec.cards).toEqual([])
    expect(spec.title).toBeNull()
    expect(spec.meta).toBeNull()
    expect(spec.badge).toBeNull()
    expect(spec.background.src).toBeNull()
    expect(buildTargetDrawOps(spec)).toHaveLength(1)
  })

  it('viewport inválida cai em 1080p sem NaN', () => {
    const spec = buildTargetSpecFromConstants({ width: Number.NaN, height: -1 }, { icons })
    expect(spec.viewport).toEqual({ width: 1920, height: 1080 })
    for (const card of spec.cards) {
      for (const value of [
        card.rect.x,
        card.rect.y,
        card.rect.width,
        card.rect.height,
        card.radius,
        card.opacity
      ]) {
        expect(Number.isFinite(value)).toBe(true)
      }
    }
  })
})

describe('buildTargetDrawOps', () => {
  const icons = [
    'data:image/png;base64,Mg==',
    'data:image/png;base64,MQ==',
    'data:image/png;base64,MA==',
    'data:image/png;base64,MQ==',
    'data:image/png;base64,Mg=='
  ]

  function specFor(width: number, height: number): BigPictureTargetSpec {
    return buildTargetSpecFromConstants(
      { width, height },
      { background: BG_SRC, icons, focusIndex: 2, title: 'Foco', meta: 'Steam' }
    )
  }

  it('ordena fundo, gradientes, cards (distante → foco) e textos', () => {
    const ops = buildTargetDrawOps(specFor(1920, 1080))

    expect(ops[0]).toMatchObject({ kind: 'fill', color: '#0e141b' })
    expect(ops[1]).toMatchObject({ kind: 'image', src: BG_SRC, fit: 'cover', blurPx: 2 })
    expect(ops[2]).toMatchObject({ kind: 'gradient', type: 'linear' })
    expect(ops[3]).toMatchObject({ kind: 'gradient', type: 'radial' })

    const iconSrcs = ops
      .filter((op) => op.kind === 'image' && op.src !== BG_SRC)
      .map((op) => (op.kind === 'image' ? op.src : ''))
    // zIndex 8 (-2, +2), 9 (-1, +1), 10 (foco).
    expect(iconSrcs).toEqual([
      'data:image/png;base64,Mg==',
      'data:image/png;base64,Mg==',
      'data:image/png;base64,MQ==',
      'data:image/png;base64,MQ==',
      'data:image/png;base64,MA=='
    ])

    const textOps = ops.filter((op) => op.kind === 'text')
    expect(textOps.map((op) => (op.kind === 'text' ? op.text : ''))).toEqual([
      'Foco',
      'Steam',
      'A JOGAR'
    ])
    expect(ops[ops.length - 1]).toMatchObject({ kind: 'text', text: 'A JOGAR' })
  })

  it('recorta o fundo na viewport e usa acento na borda do foco', () => {
    const ops = buildTargetDrawOps(specFor(1920, 1080))
    const background = ops[1]
    expect(background).toMatchObject({
      kind: 'image',
      clip: { x: 0, y: 0, width: 1920, height: 1080 }
    })

    const accentBorders = ops.filter(
      (op) => op.kind === 'rect' && op.stroke === 'rgba(226, 163, 63, 0.32)' && op.strokeWidth === 2
    )
    expect(accentBorders).toHaveLength(1)
  })

  it('omite cards fora da viewport estreita', () => {
    const spec = specFor(800, 600)
    expect(spec.cards).toHaveLength(5)
    const ops = buildTargetDrawOps(spec)
    const cardImages = ops.filter((op) => op.kind === 'image' && op.src !== BG_SRC)
    // ±2 caem fora de 800px; só -1, foco e +1 aparecem.
    expect(cardImages).toHaveLength(3)

    const narrow = buildTargetSpecFromConstants(
      { width: 800, height: 600 },
      { icons: ['data:image/png;base64,YQ=='], focusIndex: 0 }
    )
    narrow.cards.push({
      ...narrow.cards[0],
      offset: 5,
      rect: { x: 2000, y: 0, width: 100, height: 100 }
    })
    const narrowOps = buildTargetDrawOps(narrow)
    expect(
      narrowOps.filter((op) => op.kind === 'image' && op.src.startsWith('data:'))
    ).toHaveLength(1)
  })

  it('não vaza NaN/Infinity e devolve [] para viewport inválida', () => {
    expect(buildTargetDrawOps({} as BigPictureTargetSpec)).toEqual([])
    expect(
      buildTargetDrawOps({ ...specFor(1920, 1080), viewport: { width: Number.NaN, height: 0 } })
    ).toEqual([])

    const ops = buildTargetDrawOps(specFor(1920, 1080))
    for (const op of ops) {
      const values =
        op.kind === 'text'
          ? [op.rect.x, op.rect.y, op.rect.width, op.rect.height, op.font.size, op.opacity]
          : op.kind === 'gradient'
            ? [op.rect.x, op.rect.y, op.rect.width, op.rect.height, op.radius, op.opacity]
            : op.kind === 'image'
              ? [op.rect.x, op.rect.y, op.rect.width, op.rect.height, op.opacity, op.blurPx]
              : [op.rect.x, op.rect.y, op.rect.width, op.rect.height, op.opacity]
      for (const value of values) expect(Number.isFinite(value)).toBe(true)
    }
  })
})

interface RecordedCall {
  name: string
  args: unknown[]
  alpha?: number
  fill?: string
  stroke?: string
  font?: string
  align?: string
  filter?: string
}

function makeGradient(calls: RecordedCall[]): CanvasGradient {
  return {
    addColorStop: (offset: number, color: string): void => {
      calls.push({ name: 'addColorStop', args: [offset, color] })
    }
  } as unknown as CanvasGradient
}

function createMockContext(options: { filter?: boolean } = {}) {
  const calls: RecordedCall[] = []
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    save: () => calls.push({ name: 'save', args: [] }),
    restore: () => calls.push({ name: 'restore', args: [] }),
    beginPath: () => calls.push({ name: 'beginPath', args: [] }),
    moveTo: (...args: unknown[]) => calls.push({ name: 'moveTo', args }),
    lineTo: (...args: unknown[]) => calls.push({ name: 'lineTo', args }),
    arcTo: (...args: unknown[]) => calls.push({ name: 'arcTo', args }),
    closePath: () => calls.push({ name: 'closePath', args: [] }),
    rect: (...args: unknown[]) => calls.push({ name: 'rect', args }),
    clip: () => calls.push({ name: 'clip', args: [] }),
    fill: () =>
      calls.push({
        name: 'fill',
        args: [],
        fill: ctx.fillStyle as string,
        alpha: ctx.globalAlpha as number
      }),
    stroke: () =>
      calls.push({
        name: 'stroke',
        args: [],
        stroke: ctx.strokeStyle as string,
        alpha: ctx.globalAlpha as number
      }),
    fillRect: (...args: unknown[]) =>
      calls.push({
        name: 'fillRect',
        args,
        fill: ctx.fillStyle as string,
        alpha: ctx.globalAlpha as number
      }),
    drawImage: (...args: unknown[]) =>
      calls.push({
        name: 'drawImage',
        args,
        alpha: ctx.globalAlpha as number,
        filter: ctx.filter as string | undefined
      }),
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ name: 'createLinearGradient', args })
      return makeGradient(calls)
    },
    createRadialGradient: (...args: unknown[]) => {
      calls.push({ name: 'createRadialGradient', args })
      return makeGradient(calls)
    },
    measureText: (text: string) => ({ width: text.length * 7 }) as TextMetrics,
    fillText: (...args: unknown[]) =>
      calls.push({
        name: 'fillText',
        args,
        font: ctx.font as string,
        fill: ctx.fillStyle as string,
        align: ctx.textAlign as string,
        alpha: ctx.globalAlpha as number
      }),
    setTransform: (...args: unknown[]) => calls.push({ name: 'setTransform', args })
  }
  if (options.filter) ctx.filter = 'none'
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

function buildDrawFixture() {
  const spec = buildTargetSpecFromConstants(
    { width: 1920, height: 1080 },
    {
      background: BG_SRC,
      icons: ['data:image/png;base64,bGVmdA==', ICON_FOCUS, 'data:image/png;base64,cmlnaHQ='],
      focusIndex: 1,
      title: 'Jogo',
      meta: 'Steam'
    }
  )
  const images = new Map<string, CanvasImageSource>()
  images.set(BG_SRC, { width: 960, height: 540, name: 'bg' } as unknown as CanvasImageSource)
  images.set('data:image/png;base64,bGVmdA==', {
    width: 100,
    height: 100,
    name: 'left'
  } as unknown as CanvasImageSource)
  images.set(ICON_FOCUS, { width: 100, height: 100, name: 'focus' } as unknown as CanvasImageSource)
  images.set('data:image/png;base64,cmlnaHQ=', {
    width: 100,
    height: 100,
    name: 'right'
  } as unknown as CanvasImageSource)
  return { spec, images }
}

describe('drawTargetCanvas', () => {
  it('aplica blur via ctx.filter e recorta o fundo antes de desenhar', () => {
    const { spec, images } = buildDrawFixture()
    const { ctx, calls } = createMockContext({ filter: true })
    drawTargetCanvas(buildTargetDrawOps(spec), ctx, images)

    const clipIndex = calls.findIndex((call) => call.name === 'clip')
    const backgroundIndex = calls.findIndex(
      (call) => call.name === 'drawImage' && (call.args[0] as { name?: string }).name === 'bg'
    )
    expect(clipIndex).toBeGreaterThan(-1)
    expect(backgroundIndex).toBeGreaterThan(clipIndex)

    const background = calls[backgroundIndex]
    expect(background.alpha).toBeCloseTo(0.85, 5)
    expect(background.filter).toBe('blur(2px)')
    // O próximo desenho do fundo (gradiente) não herda o filtro.
    const after = calls.slice(backgroundIndex + 1)
    expect(after.some((call) => call.name === 'fillRect' && call.filter === undefined)).toBe(true)
  })

  it('sem ctx.filter compensa o blur com véu escuro', () => {
    const { spec, images } = buildDrawFixture()
    const { ctx, calls } = createMockContext()
    drawTargetCanvas(buildTargetDrawOps(spec), ctx, images)

    const backgroundIndex = calls.findIndex(
      (call) => call.name === 'drawImage' && (call.args[0] as { name?: string }).name === 'bg'
    )
    expect(backgroundIndex).toBeGreaterThan(-1)
    const veil = calls
      .slice(backgroundIndex + 1)
      .find((call) => call.name === 'fillRect' && call.fill === '#000')
    expect(veil).toBeDefined()
    expect(veil?.alpha).toBeCloseTo(0.02, 5)
  })

  it('desenha cards na ordem distante → foco, com opacidade/escala/coords certas', () => {
    const { spec, images } = buildDrawFixture()
    const { ctx, calls } = createMockContext()
    drawTargetCanvas(buildTargetDrawOps(spec), ctx, images)

    const cardDraws = calls.filter(
      (call) => call.name === 'drawImage' && (call.args[0] as { name?: string }).name !== 'bg'
    )
    expect(cardDraws.map((call) => (call.args[0] as { name?: string }).name)).toEqual([
      'left',
      'right',
      'focus'
    ])
    expect(cardDraws[0].alpha).toBeCloseTo(0.55, 5)
    expect(cardDraws[1].alpha).toBeCloseTo(0.55, 5)
    expect(cardDraws[2].alpha).toBe(1)

    // Foco: centro (960, 467), card 264, padding 20 → ícone em (848, 355).
    const focusBox = cardDraws[2].args.slice(5) as number[]
    expect(focusBox[0]).toBeCloseTo(848, 5)
    expect(focusBox[1]).toBeCloseTo(355, 5)
    expect(focusBox[2]).toBeCloseTo(224, 5)
    expect(focusBox[3]).toBeCloseTo(224, 5)
    // Vizinho: card 165, padding 12,5 → ícone de 140 px.
    const leftBox = cardDraws[0].args.slice(5) as number[]
    expect(leftBox[0]).toBeCloseTo(534, 5)
    expect(leftBox[1]).toBeCloseTo(415, 5)
    expect(leftBox[2]).toBeCloseTo(140, 5)
    expect(leftBox[3]).toBeCloseTo(140, 5)

    // Cada card é recortado com arredondamento (arcTo) antes da imagem.
    const arcTos = calls.filter((call) => call.name === 'arcTo')
    expect(arcTos.length).toBeGreaterThanOrEqual(3)
  })

  it('desenha textos com fonte/cor/alinhamento medidos e selo em maiúsculas', () => {
    const { spec, images } = buildDrawFixture()
    const { ctx, calls } = createMockContext()
    drawTargetCanvas(buildTargetDrawOps(spec), ctx, images)

    const title = calls.find((call) => call.name === 'fillText' && call.args[0] === 'Jogo')
    expect(title).toBeDefined()
    expect(title?.font).toContain('900 36px')
    expect(title?.fill).toBe('#e8eaed')
    expect(title?.align).toBe('center')

    const meta = calls.find((call) => call.name === 'fillText' && call.args[0] === 'Steam')
    expect(meta?.font).toContain('400 14px')
    expect(meta?.fill).toBe('#a8b3bd')

    const badge = calls.find((call) => call.name === 'fillText' && call.args[0] === 'A JOGAR')
    expect(badge).toBeDefined()
    expect(badge?.font).toContain('700 12px')
    expect(badge?.fill).toBe('#e2a33f')

    // O retângulo do selo é desenhado antes do texto.
    const pillIndex = calls.findIndex((call) => call.name === 'fill' && call.alpha === 1)
    const badgeIndex = calls.findIndex(
      (call) => call.name === 'fillText' && call.args[0] === 'A JOGAR'
    )
    expect(pillIndex).toBeGreaterThan(-1)
    expect(badgeIndex).toBeGreaterThan(pillIndex)
  })

  it('não lança para lista vazia ou imagem ausente', () => {
    const { ctx } = createMockContext()
    expect(() => drawTargetCanvas([], ctx)).not.toThrow()

    const { spec } = buildDrawFixture()
    expect(() => drawTargetCanvas(buildTargetDrawOps(spec), ctx)).not.toThrow()
  })
})

describe('renderBigPictureTarget', () => {
  it('dimensiona o canvas por DPR e desenha as operações', async () => {
    const { spec } = buildDrawFixture()
    const { ctx, calls } = createMockContext()
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx
    } as unknown as HTMLCanvasElement

    const ok = await renderBigPictureTarget(spec, canvas, { images: new Map(), dpr: 2 })
    expect(ok).toBe(true)
    expect(canvas.width).toBe(3840)
    expect(canvas.height).toBe(2160)
    expect(calls[0]).toMatchObject({ name: 'setTransform', args: [2, 0, 0, 2, 0, 0] })
    expect(calls.some((call) => call.name === 'fillRect')).toBe(true)
  })

  it('devolve false quando não há contexto 2D', async () => {
    const { spec } = buildDrawFixture()
    const withoutContext = {
      width: 0,
      height: 0,
      getContext: () => null
    } as unknown as HTMLCanvasElement
    expect(await renderBigPictureTarget(spec, withoutContext)).toBe(false)

    const throwing = {
      width: 0,
      height: 0,
      getContext: () => {
        throw new Error('sem canvas')
      }
    } as unknown as HTMLCanvasElement
    expect(await renderBigPictureTarget(spec, throwing)).toBe(false)
  })
})
