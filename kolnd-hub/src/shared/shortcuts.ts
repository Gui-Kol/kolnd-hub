// Tipos e normalizadores dos atalhos globais (HUD, Big Picture e modo foco).
//
// FRONTEIRA: puro e compartilhado pelos três processos. O `hud.shortcut`
// continua sendo a fonte do HUD; aqui vivem só as duas chaves auxiliares
// (`atalhos`) e o estado do modo foco (`modoFoco`). Nada de Electron aqui.

import { normalizeAccelerator } from './hud'

/** Ações que podem ter um atalho global — todas registradas em `main/hud`. */
export const SHORTCUT_ACTIONS = ['hud', 'bigPicture', 'focus'] as const
export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number]

/** `true` somente para uma ação conhecida (whitelist do IPC). */
export function isShortcutAction(input: unknown): input is ShortcutAction {
  return typeof input === 'string' && (SHORTCUT_ACTIONS as readonly string[]).includes(input)
}

/** Chaves de `atalhos` no store (o HUD continua em `hud.shortcut`). */
export const SHORTCUT_PREF_KEYS = ['bigPicture', 'modoFoco'] as const
export type ShortcutPrefKey = (typeof SHORTCUT_PREF_KEYS)[number]

/** `true` somente para uma chave auxiliar conhecida. */
export function isShortcutPrefKey(input: unknown): input is ShortcutPrefKey {
  return typeof input === 'string' && (SHORTCUT_PREF_KEYS as readonly string[]).includes(input)
}

/** Estado de uma ação: accelerator salvo + se está registrado agora. */
export interface ShortcutBindingStatus {
  /** `null` = desativado de propósito (não é falha). */
  accelerator: string | null
  registered: boolean
  /** Mensagem amigável quando o registro falhou (ex.: atalho em uso). */
  error?: string
}

export type ShortcutsStatus = Record<ShortcutAction, ShortcutBindingStatus>

/** Resultado do IPC `shortcuts:set`. */
export interface ShortcutSetResult {
  success: boolean
  status: ShortcutsStatus
  error?: string
}

/** Chave `atalhos` do electron-store (sem o HUD, que vive em `hud`). */
export interface ShortcutPrefs {
  bigPicture: string | null
  modoFoco: string | null
}

/** Chave `modoFoco` do electron-store. */
export interface FocusModeConfig {
  ativo: boolean
  /** Desliga o foco um ciclo (10 s) depois que o último jogo terminar. */
  sairNoFimDoJogo: boolean
}

/**
 * Defaults: as ações novas começam desligadas para não sequestrarem
 * combinações do sistema sem escolha explícita; a auto-saída nasce ligada,
 * mas só age depois que um jogo foi visto em execução durante o foco.
 */
export const DEFAULT_SHORTCUT_PREFS: ShortcutPrefs = { bigPicture: null, modoFoco: null }
export const DEFAULT_FOCUS_MODE: FocusModeConfig = { ativo: false, sairNoFimDoJogo: true }

/** Rótulos usados nas mensagens de conflito interno. */
export const SHORTCUT_ACTION_LABELS: Record<ShortcutAction, string> = {
  hud: 'HUD',
  bigPicture: 'Big Picture',
  focus: 'modo foco'
}

/** Mapa ação → accelerator; o chamador decide quais ações preencher. */
export type ShortcutAccelerators = Partial<Record<ShortcutAction, string | null>>

/** `null`/vazio = desativado; qualquer outro valor inválido também vira `null`. */
function normalizeBinding(input: unknown): string | null {
  if (input === null || input === '') return null
  return normalizeAccelerator(input)
}

/**
 * Normaliza a chave `atalhos`. Entrada não-objeto volta ao default; um
 * accelerator inválido vira `null` (desativado) — nunca derruba a leitura.
 */
export function normalizeShortcutPrefs(input: unknown): ShortcutPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ...DEFAULT_SHORTCUT_PREFS }
  }
  const raw = input as Record<string, unknown>
  return {
    bigPicture: normalizeBinding(raw.bigPicture),
    modoFoco: normalizeBinding(raw.modoFoco)
  }
}

/**
 * Normaliza a chave `modoFoco`. `ativo` só é `true` para boolean verdadeiro e
 * `sairNoFimDoJogo` só é `false` para boolean falso; o resto cai no default.
 */
export function normalizeFocusModeConfig(input: unknown): FocusModeConfig {
  const raw =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}
  return {
    ativo: raw.ativo === true,
    sairNoFimDoJogo: raw.sairNoFimDoJogo !== false
  }
}

export type ShortcutParseResult = { ok: true; value: string | null } | { ok: false }

/**
 * Separa "desativar" de "entrada inválida": `null` e string vazia são
 * desativação válida; accelerator válido vira a forma canônica; qualquer outro
 * tipo/formato é erro.
 */
export function parseShortcutInput(input: unknown): ShortcutParseResult {
  if (input === null) return { ok: true, value: null }
  if (typeof input !== 'string') return { ok: false }
  if (!input.trim()) return { ok: true, value: null }
  const normalized = normalizeAccelerator(input)
  if (!normalized) return { ok: false }
  return { ok: true, value: normalized }
}

function normalizedExisting(input: string | null | undefined): string | null {
  if (!input) return null
  return normalizeAccelerator(input)
}

/**
 * Devolve a OUTRA ação que já usa o mesmo accelerator (forma canônica) ou
 * `null`. `candidate` também é normalizado — `Ctrl+Alt+K` e `Control+Alt+K`
 * contam como o mesmo atalho.
 */
export function findShortcutConflict(
  candidate: unknown,
  current: ShortcutAccelerators,
  self: ShortcutAction
): ShortcutAction | null {
  const target = typeof candidate === 'string' ? normalizeAccelerator(candidate) : null
  if (!target) return null
  for (const action of SHORTCUT_ACTIONS) {
    if (action === self) continue
    if (normalizedExisting(current[action]) === target) return action
  }
  return null
}
