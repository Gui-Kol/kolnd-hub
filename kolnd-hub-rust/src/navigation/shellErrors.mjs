// Tratamento genérico de falhas de inicialização das telas do shell.
//
// O shell cria as telas sob demanda (`createX`) e chama `start()`; uma falha
// síncrona na criação ou uma rejeição em `start()` não pode ficar silenciosa.
// Este módulo oferece:
//   - `describeShellPageError` / `shellPageErrorTitle`: mensagens pt-BR seguras;
//   - `createShellPageErrors`: substitui o conteúdo do host da página por um
//     `ErrorState` acessível (`role=alert`) com botão "Tentar novamente" e
//     limpa/descarta o erro antes de repetir a inicialização;
//   - `runShellScreenStart`: executa `screen.start()` (síncrono ou assíncrono)
//     e encaminha qualquer erro para `onFailure` sem unhandled rejection.
//
// Sem dependências além do componente base `ErrorState`; DOM só via APIs de
// createElement/textContent (sem innerHTML) e testável no Node com fake DOM.

import { createErrorState } from '../components/errorState.mjs'

export const SHELL_PAGE_LABELS = Object.freeze({
  biblioteca: 'Biblioteca',
  chat: 'Chat',
  inicializacao: 'Meu PC',
  ia: 'IA',
  organizador: 'Organizador',
  settings: 'Configurações'
})

export const SHELL_PAGE_ERROR_FALLBACK = 'Não foi possível carregar esta tela. Tente novamente.'

/** Mensagem pt-BR de uma falha de inicialização, sem vazar valores crus. */
export function describeShellPageError(error) {
  const text = error && typeof error.message === 'string' ? error.message.trim() : ''
  return text || SHELL_PAGE_ERROR_FALLBACK
}

/** Título acessível do estado de erro da página. */
export function shellPageErrorTitle(page) {
  const label = SHELL_PAGE_LABELS[page] ?? ''
  return label ? `Não foi possível carregar ${label}` : 'Não foi possível carregar esta tela'
}

/**
 * Controlador dos estados de erro por página do shell.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window | null,
 *   pageHosts?: Map<string, Element> | Record<string, Element>,
 *   showToast?: ((kind: string, message: string) => void) | null
 * }} [options]
 */
export function createShellPageErrors(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createShellPageErrors precisa de um document')
  const win = options.win ?? doc.defaultView ?? null
  const pageHosts = options.pageHosts ?? new Map()
  const showToast = typeof options.showToast === 'function' ? options.showToast : null
  const errors = new Map()

  function hostOf(page) {
    if (typeof pageHosts.get === 'function') return pageHosts.get(page) ?? null
    return pageHosts?.[page] ?? null
  }

  function clear(page) {
    const entry = errors.get(page)
    if (!entry) return false
    errors.delete(page)
    if (entry.controller && typeof entry.controller.destroy === 'function') {
      try {
        entry.controller.destroy()
      } catch {
        // best-effort
      }
    }
    if (entry.element && entry.element.parentNode) {
      entry.element.parentNode.removeChild(entry.element)
    }
    return true
  }

  function show(page, error, { onRetry = null, autoFocus = true } = {}) {
    clear(page)
    const message = describeShellPageError(error)
    const host = hostOf(page)
    if (!host || typeof host.replaceChildren !== 'function') {
      if (showToast) {
        try {
          showToast('error', `${shellPageErrorTitle(page)}: ${message}`)
        } catch {
          // feedback visual é best-effort
        }
      }
      return null
    }
    let controller = null
    const retry =
      typeof onRetry === 'function'
        ? () => {
            clear(page)
            return onRetry()
          }
        : null
    controller = createErrorState({
      doc,
      win,
      title: shellPageErrorTitle(page),
      message,
      onRetry: retry,
      autoFocus: autoFocus === true
    })
    const element = controller.getElement()
    host.replaceChildren(element)
    errors.set(page, { controller, element })
    return controller
  }

  function has(page) {
    return errors.has(page)
  }

  function getElement(page) {
    return errors.get(page)?.element ?? null
  }

  function destroy() {
    for (const page of Array.from(errors.keys())) clear(page)
  }

  return { show, clear, has, getElement, destroy }
}

/**
 * Inicia uma tela do shell sem silenciar falhas.
 *
 * @param {{
 *   screen?: { start?: () => unknown } | null,
 *   onStarted?: ((result: unknown) => unknown) | null,
 *   onFailure?: ((error: unknown) => unknown) | null
 * }} [options]
 */
export function runShellScreenStart(options = {}) {
  const { screen, onStarted, onFailure } = options
  const fail = (error) => {
    if (typeof onFailure === 'function') {
      try {
        return onFailure(error)
      } catch {
        return undefined
      }
    }
    return undefined
  }
  if (!screen || typeof screen.start !== 'function') {
    return Promise.resolve()
      .then(() => (typeof onStarted === 'function' ? onStarted() : undefined))
      .catch(fail)
  }
  return Promise.resolve()
    .then(() => screen.start())
    .then((result) => (typeof onStarted === 'function' ? onStarted(result) : result))
    .catch(fail)
}
