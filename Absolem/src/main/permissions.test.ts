import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionsConfig } from '../shared/config'
import {
  MICROPHONE_DENIED_MESSAGE,
  isMicrophoneGranted,
  setMicrophoneConsent,
  withMicrophoneConsent
} from './voice/consent'
import {
  createMediaPermissionHandlers,
  registerMediaPermissions,
  type PermissionCheckHandler,
  type PermissionRequestHandler,
  type PermissionSessionLike
} from './permissions'

/**
 * Gate de microfone: o Chromium só libera `media` para o overlay e só com
 * consentimento persistido. Estes testes exercitam os handlers diretamente,
 * sem Electron e sem `getUserMedia`.
 */

function createSession() {
  const state: {
    request: PermissionRequestHandler | null
    check: PermissionCheckHandler | null
  } = { request: null, check: null }
  const session: PermissionSessionLike = {
    setPermissionRequestHandler: (handler) => {
      state.request = handler
    },
    setPermissionCheckHandler: (handler) => {
      state.check = handler
    }
  }
  return { session, state }
}

describe('permissões de microfone', () => {
  let overlayContents: object
  let otherContents: object

  beforeEach(() => {
    overlayContents = {}
    otherContents = {}
  })

  it('media só é permitido para o webContents do overlay', () => {
    const { session, state } = createSession()
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => true
    })

    const allowed = vi.fn()
    state.request?.(overlayContents, 'media', allowed)
    expect(allowed).toHaveBeenCalledWith(true)

    allowed.mockClear()
    state.request?.(otherContents, 'media', allowed)
    expect(allowed).toHaveBeenCalledWith(false)

    allowed.mockClear()
    state.request?.(overlayContents, 'notifications', allowed)
    expect(allowed).toHaveBeenCalledWith(false)

    expect(state.check?.(overlayContents, 'media', '')).toBe(true)
    expect(state.check?.(otherContents, 'media', '')).toBe(false)
    expect(state.check?.(overlayContents, 'geolocation', '')).toBe(false)
  })

  it('consentimento negado bloqueia getUserMedia mesmo no overlay', () => {
    const { session, state } = createSession()
    let consent = false
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => consent
    })

    const handlers = createMediaPermissionHandlers({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => consent
    })
    const allowed = vi.fn()
    handlers.request(overlayContents, 'media', allowed)
    expect(allowed).toHaveBeenCalledWith(false)

    consent = true
    const allowedAfter = vi.fn()
    state.request?.(overlayContents, 'media', allowedAfter)
    expect(allowedAfter).toHaveBeenCalledWith(true)
    expect(MICROPHONE_DENIED_MESSAGE).toContain('texto')
  })

  it('consentimento é persistido preservando as demais permissões', () => {
    const data: PermissionsConfig = {
      microphone: false,
      paused: false,
      categories: {
        'apps.launch': 'ask',
        'apps.close': 'ask',
        'files.read': 'ask',
        'files.write': 'deny',
        'system.power': 'deny',
        'uia.control': 'deny',
        'web.search': 'allow',
        'memory.delete': 'ask',
        organizer: 'allow'
      }
    }
    const store = {
      read: () => ({ ...data }),
      write: (next: PermissionsConfig) => {
        Object.assign(data, next)
        return { success: true }
      }
    }

    expect(isMicrophoneGranted(store)).toBe(false)
    expect(setMicrophoneConsent(store, true)).toEqual({ ok: true })
    expect(data).toEqual(withMicrophoneConsent(data, true))
    expect(data.categories['files.write']).toBe('deny')
    expect(data.categories['web.search']).toBe('allow')
    expect(isMicrophoneGranted(store)).toBe(true)

    expect(setMicrophoneConsent(store, false)).toEqual({ ok: true })
    expect(isMicrophoneGranted(store)).toBe(false)

    const failing = {
      read: () => data,
      write: () => ({ success: false, error: 'disco cheio' })
    }
    expect(setMicrophoneConsent(failing, true)).toEqual({ ok: false, error: 'disco cheio' })
  })
})

/**
 * Captura de tela: no Electron novo o pedido chega como `display-capture`.
 * A regra precisa ser idêntica à de `media` e valer em request E check.
 */
describe('permissão display-capture (captura de tela)', () => {
  let overlayContents: object
  let otherContents: object

  beforeEach(() => {
    overlayContents = {}
    otherContents = {}
  })

  it('display-capture é permitido somente no overlay e com consentimento', () => {
    const { session, state } = createSession()
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => true
    })

    const allowed = vi.fn()
    state.request?.(overlayContents, 'display-capture', allowed)
    expect(allowed).toHaveBeenCalledWith(true)
    expect(state.check?.(overlayContents, 'display-capture', '')).toBe(true)

    allowed.mockClear()
    state.request?.(otherContents, 'display-capture', allowed)
    expect(allowed).toHaveBeenCalledWith(false)
    expect(state.check?.(otherContents, 'display-capture', '')).toBe(false)
  })

  it('display-capture é negado sem consentimento, mesmo no overlay', () => {
    const { session, state } = createSession()
    let consent = false
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => consent
    })

    const allowed = vi.fn()
    state.request?.(overlayContents, 'display-capture', allowed)
    expect(allowed).toHaveBeenCalledWith(false)
    expect(state.check?.(overlayContents, 'display-capture', '')).toBe(false)

    consent = true
    const allowedAfter = vi.fn()
    state.request?.(overlayContents, 'display-capture', allowedAfter)
    expect(allowedAfter).toHaveBeenCalledWith(true)
    expect(state.check?.(overlayContents, 'display-capture', '')).toBe(true)
  })

  it('media continua igual e permissão desconhecida segue negada', () => {
    const { session, state } = createSession()
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => true
    })

    const allowed = vi.fn()
    state.request?.(overlayContents, 'media', allowed)
    expect(allowed).toHaveBeenCalledWith(true)
    expect(state.check?.(overlayContents, 'media', '')).toBe(true)

    for (const permission of ['notifications', 'geolocation', 'screen-capture', 'audioCapture']) {
      allowed.mockClear()
      state.request?.(overlayContents, permission, allowed)
      expect(allowed).toHaveBeenCalledWith(false)
      expect(state.check?.(overlayContents, permission, '')).toBe(false)
    }
  })

  it('request e check concordam para toda a matriz de permissões', () => {
    const { session, state } = createSession()
    let consent = false
    registerMediaPermissions({
      session,
      isOverlayContents: (contents) => contents === overlayContents,
      hasConsent: () => consent
    })

    const cases: Array<{ contents: object; permission: string; expected: boolean }> = [
      { contents: overlayContents, permission: 'media', expected: true },
      { contents: overlayContents, permission: 'display-capture', expected: true },
      { contents: otherContents, permission: 'media', expected: false },
      { contents: otherContents, permission: 'display-capture', expected: false },
      { contents: overlayContents, permission: 'clipboard-read', expected: false },
      { contents: otherContents, permission: 'clipboard-read', expected: false }
    ]

    consent = true
    for (const { contents, permission, expected } of cases) {
      const allowed = vi.fn()
      state.request?.(contents, permission, allowed)
      expect(allowed).toHaveBeenCalledWith(expected)
      expect(state.check?.(contents, permission, '')).toBe(expected)
    }
  })
})
