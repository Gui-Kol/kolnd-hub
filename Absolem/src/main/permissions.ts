/**
 * Permissões de mídia do Chromium (task 06, gate de microfone).
 *
 * Regras fechadas:
 * - só `media` e `display-capture` são liberados; qualquer outra permissão é negada;
 * - os dois só valem para o `webContents` da janela do overlay;
 * - os dois só valem com o consentimento de mídia persistido.
 *
 * `media` cobre câmera/microfone (`getUserMedia`). Nas versões recentes do
 * Chromium a captura de tela (`getDisplayMedia` ou `getUserMedia` com
 * `chromeMediaSource: 'desktop'`) é reportada como `display-capture`; em
 * versões antigas (Electron 28) ela ainda chega como `media`. Por isso os dois
 * compartilham exatamente a mesma regra, em request E check.
 *
 * Decisão de consentimento: captura de tela reusa `hasConsent`
 * (`permissions.microphone`), sem campo novo em `permissions`. O consentimento
 * específico da tela continua sendo o diálogo de confirmação + o modo em
 * `privacy.screen`; este gate só impede que outro `webContents` peça a
 * permissão ao Chromium. Não há UI nova.
 *
 * O módulo não importa `electron`: o `session` real é injetado pela composição
 * de produção (`voice/instance.ts`), o que mantém o teste em Node puro.
 */

export interface PermissionDetailsLike {
  mediaTypes?: string[]
  requestingUrl?: string
}

export type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (allowed: boolean) => void,
  details?: PermissionDetailsLike
) => void

export type PermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
  details?: PermissionDetailsLike
) => boolean

export interface PermissionSessionLike {
  setPermissionRequestHandler: (handler: PermissionRequestHandler | null) => void
  setPermissionCheckHandler: (handler: PermissionCheckHandler | null) => void
}

export interface MediaPermissionOptions {
  session: PermissionSessionLike
  /** `true` somente para o `webContents` vivo da janela do overlay. */
  isOverlayContents: (contents: unknown) => boolean
  /** Lido a cada pedido: revogar o consentimento vale imediatamente. */
  hasConsent: () => boolean
}

/**
 * `media`: câmera/microfone. `display-capture`: captura de tela (Electron novo).
 * Ambos usam o mesmo consentimento e o mesmo gate de `webContents`.
 */
export const MEDIA_PERMISSIONS = ['media', 'display-capture'] as const

export type MediaPermission = (typeof MEDIA_PERMISSIONS)[number]

function isMediaPermission(permission: string): permission is MediaPermission {
  return (MEDIA_PERMISSIONS as readonly string[]).includes(permission)
}

/** Regra única: permissão de mídia + overlay + consentimento. */
function allowsMediaPermission(
  options: MediaPermissionOptions,
  contents: unknown,
  permission: string
): boolean {
  return (
    isMediaPermission(permission) && options.isOverlayContents(contents) && options.hasConsent()
  )
}

export function createMediaPermissionHandlers(options: MediaPermissionOptions): {
  request: PermissionRequestHandler
  check: PermissionCheckHandler
} {
  return {
    request: (_contents, permission, callback) => {
      callback(allowsMediaPermission(options, _contents, permission))
    },
    check: (contents, permission) => allowsMediaPermission(options, contents, permission)
  }
}

/**
 * Instala os dois handlers e devolve um `cleanup` idempotente (teste/recarga).
 */
export function registerMediaPermissions(options: MediaPermissionOptions): () => void {
  const handlers = createMediaPermissionHandlers(options)
  options.session.setPermissionRequestHandler(handlers.request)
  options.session.setPermissionCheckHandler(handlers.check)
  let cleaned = false
  return () => {
    if (cleaned) return
    cleaned = true
    options.session.setPermissionRequestHandler(null)
    options.session.setPermissionCheckHandler(null)
  }
}
