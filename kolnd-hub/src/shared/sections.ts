/**
 * Tabelas personalizadas da página Ferramentas.
 *
 * Fonte única dos limites e da validação das seções: o main (store/IPC), o
 * preload e o renderer importam daqui para o formato nunca divergir. O ícone é
 * uma CHAVE de um conjunto fixo (não um emoji/nome de componente) porque o
 * renderer é quem sabe montar o componente lucide correspondente.
 */

/** Teto de tabelas personalizadas persistidas — evita config.json inflado. */
export const MAX_APP_SECTIONS = 20

/** Mesmo limite visual usado em outras etiquetas do Hub. */
export const MAX_SECTION_NAME_LENGTH = 32

/** Ícones disponíveis no seletor da tabela (mapeados em `sectionIcons.ts`). */
export const SECTION_ICON_KEYS = [
  'layers',
  'video',
  'music',
  'image',
  'code',
  'terminal',
  'gamepad',
  'monitor',
  'cloud',
  'server',
  'wrench',
  'briefcase',
  'book',
  'camera',
  'mic',
  'globe',
  'shield',
  'flask',
  'cpu',
  'palette',
  'download',
  'folder',
  'star',
  'zap',
  'sparkles',
  'radio',
  'tv',
  'headphones',
  'keyboard',
  'database'
] as const

export type SectionIconKey = (typeof SECTION_ICON_KEYS)[number]

/** Tabela personalizada exibida depois dos grupos fixos da página Ferramentas. */
export interface AppSection {
  id: string
  name: string
  icon: SectionIconKey
}

// O id precisa começar com `custom-` para nunca colidir com os grupos fixos
// (`ai|gaming|streaming|dev`) e para o store reconhecer a categoria como
// personalizada sem precisar consultar a lista de seções.
const CUSTOM_SECTION_ID = /^custom-[a-z0-9]{1,24}$/

export function isCustomSectionId(value: unknown): value is string {
  return typeof value === 'string' && CUSTOM_SECTION_ID.test(value)
}

function isSectionIconKey(value: unknown): value is SectionIconKey {
  return typeof value === 'string' && (SECTION_ICON_KEYS as readonly string[]).includes(value)
}

/**
 * Normaliza uma tabela vinda do disco/IPC.
 *
 * Id fora do padrão ou nome vazio/longo invalidam a entrada inteira (null);
 * um ícone desconhecido cai no padrão `layers` em vez de descartar a tabela —
 * uma chave editada à mão não deve fazer o usuário perder a tabela.
 */
export function normalizeAppSection(input: unknown): AppSection | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  if (!isCustomSectionId(raw.id)) return null
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name || name.length > MAX_SECTION_NAME_LENGTH) return null
  return {
    id: raw.id,
    name,
    icon: isSectionIconKey(raw.icon) ? raw.icon : 'layers'
  }
}

/** Normaliza a lista: descarta inválidas, deduplica por id e aplica o cap. */
export function normalizeAppSections(input: unknown): AppSection[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: AppSection[] = []
  for (const item of input) {
    const section = normalizeAppSection(item)
    if (!section || seen.has(section.id)) continue
    seen.add(section.id)
    out.push(section)
    if (out.length >= MAX_APP_SECTIONS) break
  }
  return out
}
