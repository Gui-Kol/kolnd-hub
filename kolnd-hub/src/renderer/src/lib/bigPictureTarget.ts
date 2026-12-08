// Canvas-alvo fiel do Big Picture para a transição v3.
//
// Este módulo é puro/isolado: mede o DOM JÁ MONTADO do Big Picture (fundo,
// cards do carrossel e textos), produz uma especificação serializável e a
// converte em operações de desenho testáveis. Nada aqui captura a tela,
// persiste dados, grava logs ou depende de biblioteca externa — a task 03
// consome o canvas como textura B da animação.
//
// A medição é tolerante: DOM incompleto (sem carrossel/opções) devolve `null`
// para o chamador cair no fallback determinístico por constantes.

import {
  BIG_PICTURE_FAR_SCALE,
  BIG_PICTURE_FAR_Y,
  BIG_PICTURE_FOCUS_SIZE,
  BIG_PICTURE_NEIGHBOR_SCALE,
  BIG_PICTURE_NEIGHBOR_Y,
  BIG_PICTURE_SLOT_WIDTH,
  clampIndex,
  gameInitials
} from './bigPicture'

// Tokens de fallback (espelham `index.css`). Só são usados quando o CSS
// computado não está disponível (teste, DOM parcial ou antes do layout).
const DEFAULT_FONT_FAMILY = 'Inter, system-ui, -apple-system, sans-serif'
const DEFAULT_BG = '#0e141b'
const DEFAULT_SURFACE = '#1b2430'
const DEFAULT_SURFACE_ALT = '#222d3a'
const DEFAULT_INK_PRIMARY = '#e8eaed'
const DEFAULT_INK_SECONDARY = '#a8b3bd'
const DEFAULT_ACCENT = '#e2a33f'
const DEFAULT_ACCENT_MUTED = 'rgba(226, 163, 63, 0.12)'
const DEFAULT_ACCENT_BORDER = 'rgba(226, 163, 63, 0.32)'
const DEFAULT_BORDER_SUBTLE = 'rgba(255, 255, 255, 0.06)'
const DEFAULT_BORDER_STRONG = 'rgba(255, 255, 255, 0.1)'
const DEFAULT_RADIUS = 12

/** Padding interno do `GameArt` (`p-5`) em 1080p. */
const GAME_ART_PADDING = 20
/** Altura fixa da faixa do carrossel (`h-[330px]`). */
const CAROUSEL_HEIGHT = 330
/** Distância entre a faixa e o bloco de textos (`mt-6`). */
const TEXT_TOP_GAP = 24
/** Deslocamento do centro do carrossel em relação ao centro da viewport. */
const CAROUSEL_CENTER_OFFSET = 73
const TITLE_HEIGHT = 40
const TITLE_FONT_SIZE = 36
const TITLE_LINE_HEIGHT = 40
const META_GAP = 12
const META_HEIGHT = 20
const META_FONT_SIZE = 14
const BADGE_GAP = 20
const BADGE_HEIGHT = 30
const BADGE_WIDTH = 112
const BADGE_FONT_SIZE = 12
/** Largura máxima do título (`max-w-3xl`). */
const TITLE_MAX_WIDTH = 768
const TEXT_SIDE_MARGIN = 48

export interface TargetSize {
  width: number
  height: number
}

export interface TargetRect {
  x: number
  y: number
  width: number
  height: number
}

export interface TargetFont {
  family: string
  size: number
  weight: number
  color: string
  lineHeight: number
  letterSpacing: number
  /** `uppercase` já é aplicado ao texto na medição; guardado para diagnóstico. */
  textTransform: 'none' | 'uppercase'
}

export interface TargetPalette {
  background: string
  surface: string
  surfaceAlt: string
  inkPrimary: string
  inkSecondary: string
  accent: string
  accentMuted: string
  accentBorder: string
  borderSubtle: string
  borderStrong: string
}

export interface TargetBackground {
  /** Data URL da arte de fundo; `null` usa só a cor base. */
  src: string | null
  rect: TargetRect
  fit: 'cover' | 'contain'
  opacity: number
  blurPx: number
  color: string
}

export interface TargetCardIcon {
  src: string
  rect: TargetRect
}

export interface TargetCardInitials {
  text: string
  rect: TargetRect
  font: TargetFont
}

export interface TargetCard {
  /** Posição relativa ao foco (-2..+2); útil para ordenar/testar o layout. */
  offset: number
  rect: TargetRect
  radius: number
  borderWidth: number
  borderColor: string
  background: string
  opacity: number
  zIndex: number
  focused: boolean
  icon: TargetCardIcon | null
  initials: TargetCardInitials | null
}

export interface TargetTextBlock {
  text: string
  rect: TargetRect
  font: TargetFont
  align: 'left' | 'center'
  /** Quebra por palavra quando o texto medido não cabe (título). */
  wrap: boolean
}

export interface TargetBadge {
  text: string
  rect: TargetRect
  font: TargetFont
  background: string
  borderColor: string
  borderWidth: number
  radius: number
}

export interface BigPictureTargetSpec {
  viewport: TargetSize
  background: TargetBackground
  cards: TargetCard[]
  title: TargetTextBlock | null
  meta: TargetTextBlock | null
  badge: TargetBadge | null
  palette: TargetPalette
}

export interface TargetFillOp {
  kind: 'fill'
  rect: TargetRect
  color: string
  opacity: number
}

export interface TargetGradientStop {
  offset: number
  color: string
}

export interface TargetGradientOp {
  kind: 'gradient'
  type: 'linear' | 'radial'
  rect: TargetRect
  stops: TargetGradientStop[]
  /** Linear: pontos inicial/final. */
  from: { x: number; y: number }
  to: { x: number; y: number }
  /** Radial: centro e raio. */
  center: { x: number; y: number }
  radius: number
  opacity: number
}

export interface TargetImageOp {
  kind: 'image'
  src: string
  rect: TargetRect
  fit: 'cover' | 'contain'
  /** Raio do clip da própria imagem (cards). */
  radius: number
  /** Clip adicional (viewport para o fundo). */
  clip: TargetRect | null
  opacity: number
  blurPx: number
  /** Véu escuro somado à imagem (fallback de blur/dim). */
  dim: number
}

export interface TargetRectOp {
  kind: 'rect'
  rect: TargetRect
  radius: number
  fill: string | null
  stroke: string | null
  strokeWidth: number
  opacity: number
}

export interface TargetTextOp {
  kind: 'text'
  text: string
  rect: TargetRect
  font: TargetFont
  align: 'left' | 'center'
  wrap: boolean
  opacity: number
}

export type TargetDrawOp =
  TargetFillOp | TargetGradientOp | TargetImageOp | TargetRectOp | TargetTextOp

export interface TargetFallbackAssets {
  background?: string | null
  icons?: ReadonlyArray<string | null>
  names?: ReadonlyArray<string>
  focusIndex?: number
  title?: string
  meta?: string
  /** `false` esconde o selo "A JOGAR" (ex.: biblioteca vazia). */
  badge?: boolean
  palette?: Partial<TargetPalette>
}

export interface TargetRenderOptions {
  /** Imagens já decodificadas (teste/integrador); evita carregar `Image`. */
  images?: ReadonlyMap<string, CanvasImageSource>
  dpr?: number
}

const FALLBACK_PALETTE: TargetPalette = {
  background: DEFAULT_BG,
  surface: DEFAULT_SURFACE,
  surfaceAlt: DEFAULT_SURFACE_ALT,
  inkPrimary: DEFAULT_INK_PRIMARY,
  inkSecondary: DEFAULT_INK_SECONDARY,
  accent: DEFAULT_ACCENT,
  accentMuted: DEFAULT_ACCENT_MUTED,
  accentBorder: DEFAULT_ACCENT_BORDER,
  borderSubtle: DEFAULT_BORDER_SUBTLE,
  borderStrong: DEFAULT_BORDER_STRONG
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1)
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function numberFrom(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function integerFrom(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

function normalizeText(value: string | null | undefined): string {
  if (!value) return ''
  return value.replace(/\s+/g, ' ').trim()
}

function normalizeMeta(value: string | null | undefined): string {
  return normalizeText(value).replace(/\s*·\s*/g, ' · ')
}

function normalizeRect(value: TargetRect | null | undefined): TargetRect | null {
  if (!value) return null
  const x = finite(value.x, 0)
  const y = finite(value.y, 0)
  const width = finite(value.width, 0)
  const height = finite(value.height, 0)
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

function viewportRect(viewport: TargetSize): TargetRect {
  return { x: 0, y: 0, width: viewport.width, height: viewport.height }
}

function intersects(rect: TargetRect, viewport: TargetSize): boolean {
  return (
    rect.x + rect.width > 0 &&
    rect.y + rect.height > 0 &&
    rect.x < viewport.width &&
    rect.y < viewport.height
  )
}

function insetRect(rect: TargetRect, inset: number): TargetRect {
  const safe = Math.max(0, inset)
  const width = Math.max(0, rect.width - safe * 2)
  const height = Math.max(0, rect.height - safe * 2)
  return { x: rect.x + safe, y: rect.y + safe, width, height }
}

function isTransparent(color: string | null | undefined): boolean {
  if (!color) return true
  const value = color.trim().toLowerCase()
  if (value === 'transparent') return true
  return /^rgba?\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(value)
}

function applyTextTransform(value: string, transform: string | null | undefined): string {
  return transform === 'uppercase' ? value.toLocaleUpperCase('pt-BR') : value
}

// ── Leitura tolerante do DOM ────────────────────────────────────────────

interface DomContext {
  view: Window | null
  viewport: TargetSize
  palette: TargetPalette
}

function resolveView(root: ParentNode): Window | null {
  const candidate = root as unknown as {
    nodeType?: number
    ownerDocument?: Document | null
  }
  const doc =
    candidate.nodeType === 9 ? (root as unknown as Document) : (candidate.ownerDocument ?? null)
  if (doc?.defaultView) return doc.defaultView
  return typeof window !== 'undefined' ? window : null
}

function elementFrom(root: ParentNode): Element | null {
  const candidate = root as unknown as {
    getBoundingClientRect?: () => DOMRect
  }
  return typeof candidate.getBoundingClientRect === 'function' ? (root as unknown as Element) : null
}

function computedStyle(view: Window | null, element: Element): CSSStyleDeclaration | null {
  const source =
    view ??
    (element as unknown as { ownerDocument?: Document | null }).ownerDocument?.defaultView ??
    null
  if (!source || typeof source.getComputedStyle !== 'function') return null
  try {
    return source.getComputedStyle(element)
  } catch {
    return null
  }
}

function readRect(element: Element | null): TargetRect | null {
  if (!element) return null
  const get = (element as unknown as { getBoundingClientRect?: () => DOMRect })
    .getBoundingClientRect
  if (typeof get !== 'function') return null
  try {
    const rect = get.call(element)
    return normalizeRect({
      x: finite(rect.left, finite(rect.x, 0)),
      y: finite(rect.top, finite(rect.y, 0)),
      width: finite(rect.width, 0),
      height: finite(rect.height, 0)
    })
  } catch {
    return null
  }
}

function query(root: ParentNode, selector: string): Element | null {
  const fn = (root as unknown as { querySelector?: (value: string) => Element | null })
    .querySelector
  if (typeof fn !== 'function') return null
  try {
    return fn.call(root, selector)
  } catch {
    return null
  }
}

function queryAll(root: ParentNode, selector: string): Element[] {
  const fn = (root as unknown as { querySelectorAll?: (value: string) => ArrayLike<Element> })
    .querySelectorAll
  if (typeof fn !== 'function') return []
  try {
    return Array.from(fn.call(root, selector) ?? [])
  } catch {
    return []
  }
}

function attribute(element: Element, name: string): string | null {
  const fn = (element as unknown as { getAttribute?: (value: string) => string | null })
    .getAttribute
  if (typeof fn !== 'function') return null
  try {
    return fn.call(element, name)
  } catch {
    return null
  }
}

function resolveViewport(
  root: ParentNode,
  view: Window | null,
  rootElement: Element | null
): TargetSize | null {
  const rect = readRect(rootElement)
  if (rect) return { width: rect.width, height: rect.height }

  const width = finite(view?.innerWidth, 0)
  const height = finite(view?.innerHeight, 0)
  if (width > 0 && height > 0) return { width, height }

  const documentElement = view?.document?.documentElement ?? null
  const docRect = readRect(documentElement)
  if (docRect) return { width: docRect.width, height: docRect.height }
  return null
}

function readPalette(view: Window | null, rootElement: Element | null): TargetPalette {
  const styleElement = rootElement ?? view?.document?.documentElement ?? null
  const style = styleElement ? computedStyle(view, styleElement) : null
  const cssVar = (name: string, fallback: string): string => {
    if (!style) return fallback
    try {
      const value = style.getPropertyValue(name).trim()
      return value || fallback
    } catch {
      return fallback
    }
  }
  return {
    background: cssVar('--bg-base', DEFAULT_BG),
    surface: cssVar('--surface-2', DEFAULT_SURFACE),
    surfaceAlt: cssVar('--surface-3', DEFAULT_SURFACE_ALT),
    inkPrimary: cssVar('--text-primary', DEFAULT_INK_PRIMARY),
    inkSecondary: cssVar('--text-secondary', DEFAULT_INK_SECONDARY),
    accent: cssVar('--accent', DEFAULT_ACCENT),
    accentMuted: cssVar('--accent-muted', DEFAULT_ACCENT_MUTED),
    accentBorder: cssVar('--accent-border', DEFAULT_ACCENT_BORDER),
    borderSubtle: cssVar('--border-subtle', DEFAULT_BORDER_SUBTLE),
    borderStrong: cssVar('--border-strong', DEFAULT_BORDER_STRONG)
  }
}

function readFont(style: CSSStyleDeclaration | null, fallbackColor: string, scale = 1): TargetFont {
  const size = Math.max(1, numberFrom(style?.fontSize, 16) * scale)
  const rawLineHeight = style?.lineHeight ?? ''
  const lineHeight =
    !rawLineHeight || rawLineHeight === 'normal'
      ? size * 1.2
      : Math.max(1, numberFrom(rawLineHeight, size * 1.2) * scale)
  const weight = Math.round(numberFrom(style?.fontWeight, 400))
  return {
    family: style?.fontFamily?.trim() || DEFAULT_FONT_FAMILY,
    size,
    weight,
    color: style?.color?.trim() || fallbackColor,
    lineHeight,
    letterSpacing: numberFrom(style?.letterSpacing, 0) * scale,
    textTransform: style?.textTransform === 'uppercase' ? 'uppercase' : 'none'
  }
}

function parseBlur(filter: string | null | undefined): number {
  if (!filter) return 0
  const match = /blur\(\s*([\d.]+)px\s*\)/i.exec(filter)
  return match ? Math.max(0, numberFrom(match[1], 0)) : 0
}

function measureBackground(root: ParentNode, context: DomContext): TargetBackground {
  const element = query(root, '[data-testid="big-picture-background"]')
  const rect = readRect(element) ?? viewportRect(context.viewport)
  const style = element ? computedStyle(context.view, element) : null
  const hidden = style ? style.display === 'none' || style.visibility === 'hidden' : false
  const tag = (element as unknown as { tagName?: string } | null)?.tagName ?? ''
  const src = !hidden && tag.toUpperCase() === 'IMG' ? attribute(element as Element, 'src') : null
  return {
    src: src && src.trim() ? src : null,
    rect,
    fit: style?.objectFit === 'contain' ? 'contain' : 'cover',
    opacity: clamp01(numberFrom(style?.opacity, 1)),
    blurPx: parseBlur(style?.filter),
    color: context.palette.background
  }
}

function measureCard(option: Element, context: DomContext): TargetCard | null {
  const rect = readRect(option)
  if (!rect || !intersects(rect, context.viewport)) return null

  const style = computedStyle(context.view, option)
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return null

  // O `motion.div` em volta carrega a opacidade/zIndex da animação; o botão
  // medido já inclui o transform (posição/escala) do wrapper.
  const wrapper = (option as unknown as { parentElement?: Element | null }).parentElement ?? null
  const wrapperStyle = wrapper ? computedStyle(context.view, wrapper) : null
  const opacity = clamp01(numberFrom(wrapperStyle?.opacity ?? style?.opacity, 1))
  if (opacity <= 0.01) return null

  const zIndex = integerFrom(wrapperStyle?.zIndex ?? style?.zIndex, 0)
  const focused = attribute(option, 'aria-selected') === 'true'
  const scale = Math.max(0.01, rect.width / BIG_PICTURE_FOCUS_SIZE)
  const radius = Math.max(0, numberFrom(style?.borderTopLeftRadius, DEFAULT_RADIUS) * scale)
  const borderWidth = Math.max(0, numberFrom(style?.borderTopWidth, 2) * scale)
  const measuredBorder = style?.borderTopColor?.trim() || ''
  const borderColor = isTransparent(measuredBorder)
    ? focused
      ? context.palette.accentBorder
      : context.palette.borderSubtle
    : measuredBorder

  const image = query(option, 'img')
  const imageSrc = image ? attribute(image, 'src') : null
  const icon =
    image && imageSrc && imageSrc.trim()
      ? {
          src: imageSrc,
          rect: readRect(image) ?? insetRect(rect, GAME_ART_PADDING * scale)
        }
      : null

  // Sem ícone o `GameArt` desenha iniciais; o texto vem do DOM (nunca inventado).
  let initials: TargetCardInitials | null = null
  if (!icon) {
    const initialsElement = query(option, 'span')
    const text = normalizeText(initialsElement?.textContent)
    if (initialsElement && text) {
      const initialsStyle = computedStyle(context.view, initialsElement)
      initials = {
        text,
        rect: readRect(initialsElement) ?? rect,
        font: readFont(initialsStyle, context.palette.inkSecondary, scale)
      }
    }
  }

  const optionBackground = style?.backgroundColor ?? ''
  return {
    offset: Math.round(
      (rect.x + rect.width / 2 - context.viewport.width / 2) / BIG_PICTURE_SLOT_WIDTH
    ),
    rect,
    radius,
    borderWidth,
    borderColor,
    background: isTransparent(optionBackground)
      ? icon
        ? context.palette.surface
        : context.palette.surfaceAlt
      : optionBackground,
    opacity,
    zIndex,
    focused,
    icon,
    initials
  }
}

function measureText(
  element: Element | null,
  context: DomContext,
  options: { wrap: boolean; meta?: boolean }
): TargetTextBlock | null {
  if (!element) return null
  const rect = readRect(element)
  if (!rect) return null
  const raw = options.meta ? normalizeMeta(element.textContent) : normalizeText(element.textContent)
  if (!raw) return null

  const style = computedStyle(context.view, element)
  const transform = style?.textTransform
  return {
    text: applyTextTransform(raw, transform),
    rect,
    font: readFont(style, options.meta ? context.palette.inkSecondary : context.palette.inkPrimary),
    align: 'center',
    wrap: options.wrap
  }
}

function measureBadge(element: Element | null, context: DomContext): TargetBadge | null {
  if (!element) return null
  const rect = readRect(element)
  if (!rect) return null
  const raw = normalizeText(element.textContent)
  if (!raw) return null

  const style = computedStyle(context.view, element)
  const font = readFont(style, context.palette.accent)
  font.textTransform = style?.textTransform === 'uppercase' ? 'uppercase' : 'none'
  const background = style?.backgroundColor ?? ''
  const border = style?.borderTopColor ?? ''
  return {
    text: applyTextTransform(raw, font.textTransform),
    rect,
    font,
    background: isTransparent(background) ? context.palette.accentMuted : background,
    borderColor: isTransparent(border) ? context.palette.accentBorder : border,
    borderWidth: Math.max(0, numberFrom(style?.borderTopWidth, 1)),
    radius: Math.max(0, numberFrom(style?.borderTopLeftRadius, rect.height / 2))
  }
}

/**
 * Mede o Big Picture montado e devolve a especificação do canvas-alvo.
 *
 * Devolve `null` quando não há viewport válida ou nenhum card visível — nesse
 * caso o integrador usa `buildTargetSpecFromConstants` (fade/fallback). Campos
 * de texto ausentes são tolerados: o alvo simplesmente não os desenha.
 */
export function measureBigPictureTarget(root?: ParentNode): BigPictureTargetSpec | null {
  const scope = root ?? (typeof document !== 'undefined' ? document : null)
  if (!scope) return null

  const view = resolveView(scope)
  const rootElement = elementFrom(scope)
  const viewport = resolveViewport(scope, view, rootElement)
  if (!viewport) return null

  const palette = readPalette(view, rootElement)
  const carousel = query(scope, '[data-testid="big-picture-carousel"]')
  const optionScope = carousel ?? scope
  const optionElements = queryAll(optionScope, '[role="option"]')
  const context: DomContext = { view, viewport, palette }
  const cards = optionElements
    .map((option) => measureCard(option, context))
    .filter((card): card is TargetCard => card !== null)
  if (cards.length === 0) return null

  // O bloco de textos é irmão da faixa dentro da mesma coluna flex. Escopar
  // por ela evita pegar um `h2` do painel de opções, que pode estar montado.
  const carouselParent =
    (carousel as unknown as { parentElement?: Element | null } | null)?.parentElement ?? null
  const titleElement = query(carouselParent ?? scope, 'h2') ?? query(scope, 'h2')
  const textRow = (titleElement as unknown as { parentElement?: Element | null } | null)
    ?.parentElement
  const textBlock = (textRow as unknown as { parentElement?: Element | null } | null)?.parentElement
  const textScope = textBlock ?? scope
  const metaElement = query(textScope, 'p') ?? (carousel ? query(carousel, 'p') : null)
  const badgeElement = query(textScope, 'span[title]') ?? query(scope, 'span[title]')

  return {
    viewport,
    background: measureBackground(scope, context),
    cards,
    title: measureText(titleElement, context, { wrap: true }),
    meta: measureText(metaElement, context, { wrap: false, meta: true }),
    badge: measureBadge(badgeElement, context),
    palette
  }
}

// ── Fallback determinístico por constantes ──────────────────────────────

function fallbackText(
  text: string,
  rect: TargetRect,
  font: Omit<TargetFont, 'textTransform'>,
  wrap: boolean
): TargetTextBlock {
  return {
    text,
    rect,
    font: { ...font, textTransform: 'none' },
    align: 'center',
    wrap
  }
}

/**
 * Geometria do Big Picture sem DOM, a partir das constantes do carrossel.
 * `icons` segue a ordem da lista (o foco é `focusIndex`); `names` alimenta as
 * iniciais quando um item não tem ícone. Nenhum texto de jogo é inventado:
 * título/metadados só aparecem se forem passados.
 */
export function buildTargetSpecFromConstants(
  viewport: TargetSize,
  assets: TargetFallbackAssets = {}
): BigPictureTargetSpec {
  const width = positive(viewport?.width, 1920)
  const height = positive(viewport?.height, 1080)
  const size: TargetSize = { width, height }
  const palette: TargetPalette = { ...FALLBACK_PALETTE, ...assets.palette }
  const icons = assets.icons ?? []
  const names = assets.names ?? []
  const focusIndex = icons.length > 0 ? clampIndex(finite(assets.focusIndex, 0), icons.length) : 0
  const focusCenterX = width / 2
  const focusCenterY = Math.max(BIG_PICTURE_FOCUS_SIZE / 2, height / 2 - CAROUSEL_CENTER_OFFSET)

  const cards: TargetCard[] = []
  for (let index = 0; index < icons.length; index += 1) {
    const offset = index - focusIndex
    const distance = Math.abs(offset)
    if (distance > 2) continue

    const scale =
      distance === 0 ? 1 : distance === 1 ? BIG_PICTURE_NEIGHBOR_SCALE : BIG_PICTURE_FAR_SCALE
    const y = distance === 0 ? 0 : distance === 1 ? BIG_PICTURE_NEIGHBOR_Y : BIG_PICTURE_FAR_Y
    const opacity = distance === 0 ? 1 : distance === 1 ? 0.55 : 0.2
    const cardSize = BIG_PICTURE_FOCUS_SIZE * scale
    const centerX = focusCenterX + offset * BIG_PICTURE_SLOT_WIDTH
    const centerY = focusCenterY + y
    const rect: TargetRect = {
      x: centerX - cardSize / 2,
      y: centerY - cardSize / 2,
      width: cardSize,
      height: cardSize
    }
    const iconSrc = icons[index] ?? null
    const name = names[index] ?? ''
    const focused = distance === 0

    cards.push({
      offset,
      rect,
      radius: DEFAULT_RADIUS * scale,
      borderWidth: 2 * scale,
      borderColor: focused ? palette.accentBorder : palette.borderSubtle,
      background: iconSrc ? palette.surface : palette.surfaceAlt,
      opacity,
      zIndex: 10 - distance,
      focused,
      icon: iconSrc ? { src: iconSrc, rect: insetRect(rect, GAME_ART_PADDING * scale) } : null,
      initials:
        !iconSrc && name
          ? {
              text: gameInitials(name),
              rect,
              font: {
                family: DEFAULT_FONT_FAMILY,
                size: 48 * scale,
                weight: 900,
                color: palette.inkSecondary,
                lineHeight: 56 * scale,
                letterSpacing: -1.2 * scale,
                textTransform: 'none'
              }
            }
          : null
    })
  }

  const textTop = focusCenterY + CAROUSEL_HEIGHT / 2 + TEXT_TOP_GAP
  const titleWidth = Math.min(TITLE_MAX_WIDTH, Math.max(0, width - TEXT_SIDE_MARGIN))
  const title = assets.title
    ? fallbackText(
        assets.title,
        {
          x: (width - titleWidth) / 2,
          y: textTop,
          width: titleWidth,
          height: TITLE_HEIGHT
        },
        {
          family: DEFAULT_FONT_FAMILY,
          size: TITLE_FONT_SIZE,
          weight: 900,
          color: palette.inkPrimary,
          lineHeight: TITLE_LINE_HEIGHT,
          letterSpacing: -0.9
        },
        true
      )
    : null
  const meta =
    assets.meta && assets.meta.trim()
      ? fallbackText(
          assets.meta,
          {
            x: (width - titleWidth) / 2,
            y: textTop + TITLE_HEIGHT + META_GAP,
            width: titleWidth,
            height: META_HEIGHT
          },
          {
            family: DEFAULT_FONT_FAMILY,
            size: META_FONT_SIZE,
            weight: 400,
            color: palette.inkSecondary,
            lineHeight: META_HEIGHT,
            letterSpacing: 0
          },
          false
        )
      : null
  const showBadge = assets.badge !== false && (title !== null || cards.length > 0)
  const badge: TargetBadge | null = showBadge
    ? {
        text: 'A JOGAR',
        rect: {
          x: (width - BADGE_WIDTH) / 2,
          y: textTop + TITLE_HEIGHT + META_GAP + META_HEIGHT + BADGE_GAP,
          width: BADGE_WIDTH,
          height: BADGE_HEIGHT
        },
        font: {
          family: DEFAULT_FONT_FAMILY,
          size: BADGE_FONT_SIZE,
          weight: 700,
          color: palette.accent,
          lineHeight: BADGE_HEIGHT,
          letterSpacing: 0.6,
          textTransform: 'uppercase'
        },
        background: palette.accentMuted,
        borderColor: palette.accentBorder,
        borderWidth: 1,
        radius: BADGE_HEIGHT / 2
      }
    : null

  return {
    viewport: size,
    background: {
      src: assets.background ?? null,
      rect: viewportRect(size),
      fit: 'cover',
      opacity: assets.background ? 0.85 : 1,
      blurPx: assets.background ? 2 : 0,
      color: palette.background
    },
    cards,
    title,
    meta,
    badge,
    palette
  }
}

// ── Operações puras de desenho ──────────────────────────────────────────

function linearOverlay(viewport: TargetSize, color: string): TargetGradientOp {
  const rect = viewportRect(viewport)
  return {
    kind: 'gradient',
    type: 'linear',
    rect,
    from: { x: rect.x, y: rect.y + rect.height },
    to: { x: rect.x, y: rect.y },
    center: { x: rect.x, y: rect.y },
    radius: 0,
    stops: [
      { offset: 0.05, color },
      { offset: 0.6, color: 'transparent' },
      { offset: 1, color }
    ],
    opacity: 1
  }
}

function radialOverlay(viewport: TargetSize, color: string): TargetGradientOp {
  const rect = viewportRect(viewport)
  const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  return {
    kind: 'gradient',
    type: 'radial',
    rect,
    from: center,
    to: center,
    center,
    // Média geométrica dos raios: aproximação circular usada só quando o
    // ambiente não permite desenhar a elipse (sem translate/scale).
    radius: Math.sqrt((rect.width / 2) * (rect.height / 2)),
    stops: [
      { offset: 0.15, color: 'transparent' },
      { offset: 0.85, color }
    ],
    opacity: 1
  }
}

function textOp(block: TargetTextBlock, fallbackColor: string, opacity = 1): TargetTextOp | null {
  const rect = normalizeRect(block.rect)
  const text = normalizeText(block.text)
  if (!rect || !text) return null
  return {
    kind: 'text',
    text,
    rect,
    font: {
      ...block.font,
      family: block.font.family || DEFAULT_FONT_FAMILY,
      size: Math.max(1, finite(block.font.size, 16)),
      weight: Math.round(finite(block.font.weight, 400)),
      color: block.font.color || fallbackColor,
      lineHeight: Math.max(1, finite(block.font.lineHeight, 20)),
      letterSpacing: finite(block.font.letterSpacing, 0)
    },
    align: block.align === 'left' ? 'left' : 'center',
    wrap: block.wrap === true,
    opacity: clamp01(opacity)
  }
}

/**
 * Converte a especificação em operações de canvas puras (sem tocar em canvas).
 * A ordem é a da composição: fundo → gradientes de leitura → cards (do mais
 * distante ao foco) → textos. Cards fora da viewport são omitidos.
 */
export function buildTargetDrawOps(spec: BigPictureTargetSpec): TargetDrawOp[] {
  const width = Math.max(0, finite(spec?.viewport?.width, 0))
  const height = Math.max(0, finite(spec?.viewport?.height, 0))
  if (width <= 0 || height <= 0) return []
  const viewport: TargetSize = { width, height }
  const full = viewportRect(viewport)
  const palette: TargetPalette = { ...FALLBACK_PALETTE, ...(spec.palette ?? {}) }
  const ops: TargetDrawOp[] = [{ kind: 'fill', rect: full, color: palette.background, opacity: 1 }]

  const background = spec.background
  if (background?.src) {
    const rect = normalizeRect(background.rect) ?? full
    ops.push({
      kind: 'image',
      src: background.src,
      rect,
      fit: background.fit === 'contain' ? 'contain' : 'cover',
      radius: 0,
      clip: full,
      opacity: clamp01(finite(background.opacity, 1)),
      blurPx: Math.max(0, finite(background.blurPx, 0)),
      dim: 0
    })
  }

  const cards = Array.isArray(spec.cards)
    ? spec.cards.filter((card) => {
        const rect = normalizeRect(card.rect)
        return rect !== null && intersects(rect, viewport)
      })
    : []
  const hasBackground = Boolean(background?.src)
  if (hasBackground || cards.length > 0) {
    ops.push(linearOverlay(viewport, palette.background))
    ops.push(radialOverlay(viewport, palette.background))
  }

  const ordered = cards.slice().sort((a, b) => finite(a.zIndex, 0) - finite(b.zIndex, 0))
  for (const card of ordered) {
    const rect = normalizeRect(card.rect)
    if (!rect) continue
    const radius = Math.max(0, finite(card.radius, DEFAULT_RADIUS))
    const opacity = clamp01(finite(card.opacity, 1))
    const borderWidth = Math.max(0, finite(card.borderWidth, 0))
    const backgroundFill = card.background || palette.surface

    ops.push({
      kind: 'rect',
      rect,
      radius,
      fill: backgroundFill,
      stroke: null,
      strokeWidth: 0,
      opacity
    })

    if (card.icon?.src) {
      const iconRect = normalizeRect(card.icon.rect) ?? rect
      ops.push({
        kind: 'image',
        src: card.icon.src,
        rect: iconRect,
        fit: 'contain',
        radius,
        clip: rect,
        opacity,
        blurPx: 0,
        dim: 0
      })
    } else if (card.initials?.text) {
      const initials = textOp(
        {
          text: card.initials.text,
          rect: card.initials.rect,
          font: card.initials.font,
          align: 'center',
          wrap: false
        },
        palette.inkSecondary,
        opacity
      )
      if (initials) ops.push(initials)
    }

    if (borderWidth > 0) {
      ops.push({
        kind: 'rect',
        rect,
        radius,
        fill: null,
        stroke: card.borderColor || palette.borderSubtle,
        strokeWidth: borderWidth,
        opacity
      })
    }
  }

  if (spec.title) {
    const op = textOp(spec.title, palette.inkPrimary)
    if (op) ops.push(op)
  }
  if (spec.meta) {
    const op = textOp(spec.meta, palette.inkSecondary)
    if (op) ops.push(op)
  }
  if (spec.badge) {
    const rect = normalizeRect(spec.badge.rect)
    const text = normalizeText(spec.badge.text)
    if (rect && text) {
      ops.push({
        kind: 'rect',
        rect,
        radius: Math.max(0, finite(spec.badge.radius, rect.height / 2)),
        fill: spec.badge.background || palette.accentMuted,
        stroke: spec.badge.borderColor || palette.accentBorder,
        strokeWidth: Math.max(0, finite(spec.badge.borderWidth, 1)),
        opacity: 1
      })
      ops.push({
        kind: 'text',
        text,
        rect,
        font: {
          ...spec.badge.font,
          family: spec.badge.font.family || DEFAULT_FONT_FAMILY,
          size: Math.max(1, finite(spec.badge.font.size, BADGE_FONT_SIZE)),
          weight: Math.round(finite(spec.badge.font.weight, 700)),
          color: spec.badge.font.color || palette.accent,
          lineHeight: Math.max(1, finite(spec.badge.font.lineHeight, BADGE_HEIGHT)),
          letterSpacing: finite(spec.badge.font.letterSpacing, 0.6)
        },
        align: 'center',
        wrap: false,
        opacity: 1
      })
    }
  }

  return ops
}

// ── Desenho no canvas ──────────────────────────────────────────────────

function supportsFilter(ctx: CanvasRenderingContext2D): boolean {
  return 'filter' in (ctx as unknown as Record<string, unknown>)
}

function roundedPath(ctx: CanvasRenderingContext2D, rect: TargetRect, radius: number): void {
  const r = Math.max(0, Math.min(radius, rect.width / 2, rect.height / 2))
  ctx.beginPath()
  if (r <= 0) {
    if (typeof ctx.rect === 'function') ctx.rect(rect.x, rect.y, rect.width, rect.height)
    else ctx.moveTo(rect.x, rect.y)
    return
  }
  if (typeof ctx.arcTo !== 'function') {
    if (typeof ctx.rect === 'function') ctx.rect(rect.x, rect.y, rect.width, rect.height)
    return
  }
  ctx.moveTo(rect.x + r, rect.y)
  ctx.lineTo(rect.x + rect.width - r, rect.y)
  ctx.arcTo(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + r, r)
  ctx.lineTo(rect.x + rect.width, rect.y + rect.height - r)
  ctx.arcTo(
    rect.x + rect.width,
    rect.y + rect.height,
    rect.x + rect.width - r,
    rect.y + rect.height,
    r
  )
  ctx.lineTo(rect.x + r, rect.y + rect.height)
  ctx.arcTo(rect.x, rect.y + rect.height, rect.x, rect.y + rect.height - r, r)
  ctx.lineTo(rect.x, rect.y + r)
  ctx.arcTo(rect.x, rect.y, rect.x + r, rect.y, r)
  ctx.closePath()
}

function clipTo(ctx: CanvasRenderingContext2D, rect: TargetRect, radius: number): void {
  roundedPath(ctx, rect, radius)
  ctx.clip()
}

interface ImageSize {
  width: number
  height: number
}

function imageSize(image: CanvasImageSource): ImageSize | null {
  const candidate = image as unknown as {
    width?: number
    height?: number
    naturalWidth?: number
    naturalHeight?: number
    videoWidth?: number
    videoHeight?: number
  }
  const width =
    finite(candidate.naturalWidth, 0) ||
    finite(candidate.width, 0) ||
    finite(candidate.videoWidth, 0)
  const height =
    finite(candidate.naturalHeight, 0) ||
    finite(candidate.height, 0) ||
    finite(candidate.videoHeight, 0)
  return width > 0 && height > 0 ? { width, height } : null
}

interface ImageDrawBox {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}

function imageBox(
  rect: TargetRect,
  source: ImageSize | null,
  fit: 'cover' | 'contain'
): ImageDrawBox {
  if (!source) {
    return {
      sx: 0,
      sy: 0,
      sw: rect.width,
      sh: rect.height,
      dx: rect.x,
      dy: rect.y,
      dw: rect.width,
      dh: rect.height
    }
  }
  if (fit === 'cover') {
    const scale = Math.max(rect.width / source.width, rect.height / source.height)
    const sw = rect.width / scale
    const sh = rect.height / scale
    return {
      sx: (source.width - sw) / 2,
      sy: (source.height - sh) / 2,
      sw,
      sh,
      dx: rect.x,
      dy: rect.y,
      dw: rect.width,
      dh: rect.height
    }
  }
  const scale = Math.min(rect.width / source.width, rect.height / source.height)
  const dw = source.width * scale
  const dh = source.height * scale
  return {
    sx: 0,
    sy: 0,
    sw: source.width,
    sh: source.height,
    dx: rect.x + (rect.width - dw) / 2,
    dy: rect.y + (rect.height - dh) / 2,
    dw,
    dh
  }
}

function drawImageOp(
  op: TargetImageOp,
  ctx: CanvasRenderingContext2D,
  images?: ReadonlyMap<string, CanvasImageSource>
): void {
  const image = images?.get(op.src)
  const rect = normalizeRect(op.rect)
  if (!image || !rect) return

  const radius = Math.max(0, finite(op.radius, 0))
  const clipRect = normalizeRect(op.clip)
  const filter = supportsFilter(ctx)

  ctx.save()
  ctx.globalAlpha = clamp01(finite(op.opacity, 1))
  if (clipRect) clipTo(ctx, clipRect, radius)
  else if (radius > 0) clipTo(ctx, rect, radius)

  const box = imageBox(rect, imageSize(image), op.fit === 'contain' ? 'contain' : 'cover')
  if (filter && op.blurPx > 0) ctx.filter = `blur(${op.blurPx}px)`
  ctx.drawImage(image, box.sx, box.sy, box.sw, box.sh, box.dx, box.dy, box.dw, box.dh)
  if (filter && op.blurPx > 0) ctx.filter = 'none'

  // Sem `ctx.filter` (WebKit antigo/teste), compensa o blur com um véu escuro.
  // O alpha cresce com o raio, mas fica abaixo de 0,65 para não apagar a arte.
  if (!filter && op.blurPx > 0) {
    ctx.globalAlpha = Math.min(0.65, op.blurPx / 100)
    ctx.fillStyle = '#000'
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  }
  if (op.dim > 0) {
    ctx.globalAlpha = clamp01(op.dim)
    ctx.fillStyle = '#000'
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  }
  ctx.restore()
}

function drawGradientOp(op: TargetGradientOp, ctx: CanvasRenderingContext2D): void {
  const rect = normalizeRect(op.rect)
  if (!rect) return
  const createLinear = ctx.createLinearGradient
  const createRadial = ctx.createRadialGradient
  let gradient: CanvasGradient | null = null
  let transformedRadial = false

  ctx.save()
  ctx.globalAlpha = clamp01(finite(op.opacity, 1))
  try {
    if (op.type === 'radial' && typeof createRadial === 'function') {
      const rx = rect.width / 2
      const ry = rect.height / 2
      if (
        rx > 0 &&
        ry > 0 &&
        typeof ctx.translate === 'function' &&
        typeof ctx.scale === 'function'
      ) {
        // O gradiente radial do CSS é elíptico. Normalizar o espaço (raio 1 nas
        // bordas) reproduz os stops sem achatar o vinheta em círculo.
        ctx.translate(op.center.x, op.center.y)
        ctx.scale(rx, ry)
        gradient = createRadial.call(ctx, 0, 0, 0, 0, 0, 1)
        transformedRadial = true
      } else {
        gradient = createRadial.call(
          ctx,
          op.center.x,
          op.center.y,
          0,
          op.center.x,
          op.center.y,
          Math.max(0, finite(op.radius, 0))
        )
      }
    } else if (typeof createLinear === 'function') {
      gradient = createLinear.call(ctx, op.from.x, op.from.y, op.to.x, op.to.y)
    }
  } catch {
    gradient = null
  }

  if (gradient) {
    for (const stop of op.stops) {
      gradient.addColorStop(clamp01(finite(stop.offset, 0)), stop.color)
    }
    ctx.fillStyle = gradient
  } else {
    // Canvas sem gradiente (mock/ambiente exótico): usa a última cor sólida.
    ctx.fillStyle = op.stops[op.stops.length - 1]?.color ?? 'transparent'
  }
  if (transformedRadial) ctx.fillRect(-1, -1, 2, 2)
  else ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
  ctx.restore()
}

function drawRectOp(op: TargetRectOp, ctx: CanvasRenderingContext2D): void {
  const rect = normalizeRect(op.rect)
  if (!rect) return
  const radius = Math.max(0, finite(op.radius, 0))
  ctx.save()
  ctx.globalAlpha = clamp01(finite(op.opacity, 1))
  roundedPath(ctx, rect, radius)
  if (op.fill) {
    ctx.fillStyle = op.fill
    ctx.fill()
  }
  if (op.stroke && op.strokeWidth > 0) {
    ctx.strokeStyle = op.stroke
    ctx.lineWidth = op.strokeWidth
    ctx.stroke()
  }
  ctx.restore()
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!(maxWidth > 0) || typeof ctx.measureText !== 'function') return [text]
  const words = text.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    const metrics = ctx.measureText(candidate)
    if (!metrics || !Number.isFinite(metrics.width)) return [text]
    if (current && metrics.width > maxWidth) {
      lines.push(current)
      current = word
    } else {
      current = candidate
    }
  }
  if (current) lines.push(current)
  return lines.length > 0 ? lines : [text]
}

function drawTextOp(op: TargetTextOp, ctx: CanvasRenderingContext2D): void {
  const rect = normalizeRect(op.rect)
  const text = normalizeText(op.text)
  if (!rect || !text) return
  const font = op.font
  const size = Math.max(1, finite(font.size, 16))
  const weight = Math.round(finite(font.weight, 400))
  const family = font.family || DEFAULT_FONT_FAMILY
  const lineHeight = Math.max(1, finite(font.lineHeight, size * 1.2))
  const align = op.align === 'left' ? 'left' : 'center'

  ctx.save()
  ctx.globalAlpha = clamp01(finite(op.opacity, 1))
  ctx.fillStyle = font.color || DEFAULT_INK_PRIMARY
  ctx.font = `${weight} ${size}px ${family}`
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  const spaced = ctx as CanvasRenderingContext2D & { letterSpacing?: string }
  if (typeof spaced.letterSpacing === 'string' || 'letterSpacing' in spaced) {
    spaced.letterSpacing = `${finite(font.letterSpacing, 0)}px`
  }

  const lines = op.wrap ? wrapText(ctx, text, rect.width) : [text]
  const x = align === 'center' ? rect.x + rect.width / 2 : rect.x
  const firstY = rect.y + rect.height / 2 - ((lines.length - 1) * lineHeight) / 2
  lines.forEach((line, index) => {
    ctx.fillText(line, x, firstY + index * lineHeight)
  })
  ctx.restore()
}

/**
 * Desenha as operações no contexto 2D. `images` mapeia `src` → imagem já
 * decodificada; sem uma imagem, a operação é pulada (o fundo/card já desenhado
 * por baixo continua visível). `ctx.filter` é usado quando existe; quando não,
 * o blur vira um véu escuro proporcional.
 */
export function drawTargetCanvas(
  ops: readonly TargetDrawOp[],
  ctx: CanvasRenderingContext2D,
  images?: ReadonlyMap<string, CanvasImageSource>
): void {
  if (!ctx || !Array.isArray(ops)) return
  for (const op of ops) {
    switch (op.kind) {
      case 'fill': {
        const rect = normalizeRect(op.rect)
        if (!rect) break
        ctx.save()
        ctx.globalAlpha = clamp01(finite(op.opacity, 1))
        ctx.fillStyle = op.color || DEFAULT_BG
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
        ctx.restore()
        break
      }
      case 'gradient':
        drawGradientOp(op, ctx)
        break
      case 'image':
        drawImageOp(op, ctx, images)
        break
      case 'rect':
        drawRectOp(op, ctx)
        break
      case 'text':
        drawTextOp(op, ctx)
        break
      default:
        break
    }
  }
}

// ── Renderização completa (imagens inclusas) ────────────────────────────

function isDataUrl(src: string): boolean {
  return /^data:image\//i.test(src)
}

function loadImage(src: string, view: Window | null): Promise<CanvasImageSource | null> {
  // Só data URLs: uma `file://` contaminaria o canvas e quebraria a textura B.
  if (!isDataUrl(src)) return Promise.resolve(null)
  const ImageCtor =
    (view as unknown as { Image?: typeof Image } | null)?.Image ??
    (typeof Image !== 'undefined' ? Image : null)
  if (typeof ImageCtor !== 'function') return Promise.resolve(null)

  return new Promise((resolve) => {
    let settled = false
    const finish = (value: CanvasImageSource | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const image = new ImageCtor()
    image.decoding = 'async'
    image.onload = () => finish(image)
    image.onerror = () => finish(null)
    image.src = src
    // Uma arte corrompida nunca pode prender a transição.
    setTimeout(() => finish(null), 3000)
  })
}

async function loadTargetImages(
  spec: BigPictureTargetSpec,
  view: Window | null
): Promise<Map<string, CanvasImageSource>> {
  const sources = new Set<string>()
  if (spec.background?.src) sources.add(spec.background.src)
  for (const card of spec.cards ?? []) {
    if (card.icon?.src) sources.add(card.icon.src)
  }
  const images = new Map<string, CanvasImageSource>()
  await Promise.all(
    Array.from(sources).map(async (src) => {
      const image = await loadImage(src, view)
      if (image) images.set(src, image)
    })
  )
  return images
}

async function waitForFonts(): Promise<void> {
  if (typeof document === 'undefined') return
  const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts
  if (fonts?.ready) {
    try {
      await fonts.ready
    } catch {
      // Fonte indisponível: `drawTargetCanvas` usa o fallback do font stack.
    }
  }
}

/**
 * Monta o canvas-alvo completo: dimensiona pelo viewport × DPR, carrega as
 * imagens em data URL e desenha as operações. Devolve `false` se o contexto 2D
 * não existir (o chamador cai no fade). Nada é capturado ou persistido.
 */
export async function renderBigPictureTarget(
  spec: BigPictureTargetSpec,
  canvas: HTMLCanvasElement,
  options: TargetRenderOptions = {}
): Promise<boolean> {
  if (!canvas || typeof canvas.getContext !== 'function') return false

  let ctx: CanvasRenderingContext2D | null
  try {
    ctx = canvas.getContext('2d')
  } catch {
    return false
  }
  if (!ctx) return false

  await waitForFonts()

  const view = typeof window !== 'undefined' ? window : null
  const width = positive(spec?.viewport?.width, 1920)
  const height = positive(spec?.viewport?.height, 1080)
  const dpr = Math.max(1, finite(options.dpr ?? view?.devicePixelRatio, 1))
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)

  if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.imageSmoothingEnabled = true

  const ops = buildTargetDrawOps(spec)
  const images = options.images ?? (await loadTargetImages(spec, view))
  drawTargetCanvas(ops, ctx, images)
  return true
}
