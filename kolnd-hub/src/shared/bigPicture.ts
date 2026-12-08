// Tipos e lógica pura do modo Big Picture (tela cheia + monitor + atalho do HUD).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `hud.ts` e `power.ts`). O main valida o que vem do renderer e o
// renderer só consome o que o main normalizou; nada aqui toca Electron/DOM/Node.

/** Preferências persistidas na chave `bigPicture` do electron-store. */
export interface BigPicturePrefs {
  /** Id do display do Electron como string; null = monitor principal. */
  monitorId: string | null
  /** Índice do botão do controle que alterna o HUD (0–15); null = desativado. */
  hudButton: number | null
  /** Se os efeitos sonoros do modo estão ligados. */
  sounds: boolean
}

/** Monitor devolvido pelo IPC `bigPicture:get-monitors`. */
export interface BigPictureMonitor {
  id: string
  label: string
  primary: boolean
  width: number
  height: number
}

/**
 * Teto da captura usada na transição de entrada (data URL JPEG/PNG em
 * base64). A imagem é efêmera: só viaja main → renderer nesta chamada e não é
 * persistida nem enviada para fora. Acima do teto, a transição cai no fade.
 */
export const BIG_PICTURE_CAPTURE_MAX_BYTES = 4 * 1024 * 1024

/**
 * Orçamento de tempo da captura. Estourou? A entrada segue sem imagem — a
 * abertura nunca pode esperar o compositor. 220 ms cobre o primeiro frame na
 * maioria das máquinas sem somar um atraso perceptível.
 */
export const BIG_PICTURE_CAPTURE_TIMEOUT_MS = 220

/** Qualidade do JPEG da captura: menor que PNG e sem perda visível na grade. */
export const BIG_PICTURE_CAPTURE_JPEG_QUALITY = 92

/**
 * Maior dimensão aceita nos metadados. Generoso para 4K com DPR 2 (7680) e
 * ainda barra valores absurdos vindos de um main/renderer comprometido.
 */
export const BIG_PICTURE_CAPTURE_MAX_DIMENSION = 16384

// JPEG é o formato preferido (payload ~5–10× menor); PNG fica como fallback
// quando o `toJPEG` falha. Ambos são base64 em data URL — sem arquivo em disco.
const CAPTURE_DATA_URL_PATTERN = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * Valida a captura recebida do main (o renderer não confia no que chega por
 * IPC). Aceita somente PNG/JPEG em data URL base64, não-vazia e dentro do
 * teto de tamanho.
 */
export function isValidBigPictureCapture(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= BIG_PICTURE_CAPTURE_MAX_BYTES &&
    CAPTURE_DATA_URL_PATTERN.test(value)
  )
}

/** Dimensão em pixels da captura: inteiro positivo dentro do teto. */
export function isValidBigPictureCaptureDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= BIG_PICTURE_CAPTURE_MAX_DIMENSION
  )
}

/**
 * Captura pronta para a transição. As dimensões são opcionais: quando a
 * origem não as informa, o render cai no `naturalWidth` da imagem
 * (comportamento antigo). O data URL nunca é gravado nem logado.
 */
export interface BigPictureCapture {
  dataUrl: string
  width?: number | null
  height?: number | null
}

/** Resultado de `bigPicture:enter`. */
export interface BigPictureEnterResult {
  ok: boolean
  monitorId?: string
  error?: string
  /** Captura da janela antes do fullscreen; null quando indisponível. */
  captureDataUrl?: string | null
  /** Dimensões da captura (pixels); null/ausente quando desconhecidas. */
  captureWidth?: number | null
  captureHeight?: number | null
}

/** Payload do push `bigPicture:enter-requested` (entrada pelo atalho global). */
export interface BigPictureEnterRequestedEvent {
  /** Captura da janela antes do fullscreen; null quando indisponível. */
  captureDataUrl: string | null
  /** Dimensões da captura (pixels); null/ausente quando desconhecidas. */
  captureWidth?: number | null
  captureHeight?: number | null
}

/** Resultado de `bigPicture:get-prefs` / `bigPicture:set-prefs`. */
export interface BigPicturePrefsResult {
  success: boolean
  prefs: BigPicturePrefs
  error?: string
}

/** Payload do push `bigPicture:fullscreen-changed`. */
export interface BigPictureFullscreenEvent {
  active: boolean
}

/** Atalho padrão do HUD: R3 (índice 11 do mapeamento `standard`). */
export const BIG_PICTURE_DEFAULT_HUD_BUTTON = 11

/** Maior índice válido: o Guide/PS (16) não é usado (muitos drivers não expõem). */
export const BIG_PICTURE_MAX_HUD_BUTTON = 15

export const BIG_PICTURE_DEFAULT_PREFS: BigPicturePrefs = {
  monitorId: null,
  hudButton: BIG_PICTURE_DEFAULT_HUD_BUTTON,
  sounds: true
}

// O id do display vira string no store. Aceitamos só dígitos com sinal opcional
// (ids numéricos do Electron) e um teto de tamanho — qualquer outra coisa é
// tratada como "monitor não configurado" para o fallback para o primário.
const MONITOR_ID_PATTERN = /^-?\d{1,20}$/
const MONITOR_ID_MAX_LENGTH = 32

/** `true` somente para inteiro 0–15 (whitelist do botão do HUD). */
export function isValidHudButton(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= BIG_PICTURE_MAX_HUD_BUTTON
  )
}

/**
 * Normaliza o objeto persistido/lido do renderer. Entrada não-objeto volta ao
 * default; cada campo inválido é corrigido isoladamente, sem derrubar os
 * demais. O formato antigo (`{ sounds: false }`) preserva o som e preenche o
 * resto com os defaults.
 */
export function normalizeBigPictureConfig(input: unknown): BigPicturePrefs {
  const raw =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}

  const rawMonitorId = raw.monitorId
  const monitorId =
    typeof rawMonitorId === 'string' &&
    rawMonitorId.length <= MONITOR_ID_MAX_LENGTH &&
    MONITOR_ID_PATTERN.test(rawMonitorId)
      ? rawMonitorId
      : null

  // `null` explícito desliga o atalho; qualquer número fora da faixa ou de
  // outro tipo volta ao default (nunca deixa um índice inválido chegar ao
  // controle).
  const rawHudButton = raw.hudButton
  const hudButton =
    rawHudButton === null
      ? null
      : isValidHudButton(rawHudButton)
        ? rawHudButton
        : BIG_PICTURE_DEFAULT_HUD_BUTTON

  const sounds = typeof raw.sounds === 'boolean' ? raw.sounds : true

  return { monitorId, hudButton, sounds }
}

/**
 * Resolve o monitor pedido: id preferido → primário → primeiro da lista.
 * Lista vazia (sem displays) → null. O fallback para o primário é obrigatório
 * porque o id do display pode mudar entre sessões (driver/porta).
 */
export function resolveBigPictureMonitor<T extends { id: number | string; primary: boolean }>(
  displays: readonly T[],
  preferredId: string | null
): T | null {
  if (preferredId !== null) {
    const preferred = displays.find((display) => String(display.id) === preferredId)
    if (preferred) return preferred
  }
  return displays.find((display) => display.primary) ?? displays[0] ?? null
}
