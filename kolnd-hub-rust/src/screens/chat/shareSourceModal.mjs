// Modal seletor de fontes de tela/janela do Chat (Task 18).
//
// Reutiliza o Modal/focus trap da Task 11 (`../../components/modal.mjs`) e o
// Button da Task 09. O backend lista telas e janelas com miniaturas estáticas
// 320×180; este modal apenas exibe a lista normalizada, separa **Telas** e
// **Janelas**, pré-seleciona a primeira tela (foco inicial nela) e oferece o
// checkbox de áudio do sistema somente quando o loopback está disponível
// (Windows). Nada é capturado aqui: Cancelar/Esc/backdrop devolve
// `sourceId: null`; Compartilhar devolve apenas o id escolhido.
//
// Sem dependências e sem DOM no topo (helpers puros testados no Node em
// `shareSourceModal.test.mjs`). DOM montado só com createElement/textContent.

import { createModal } from '../../components/modal.mjs'

export const SHARE_MODAL_TITLE = 'Compartilhar tela'
export const SHARE_MODAL_DESCRIPTION = 'Escolha uma tela ou janela para compartilhar e confirme.'
export const SHARE_MODAL_EMPTY_ERROR = 'Nenhuma tela disponível para compartilhar.'
export const SHARE_MODAL_SCREENS_TITLE = 'Telas'
export const SHARE_MODAL_WINDOWS_TITLE = 'Janelas'
export const SHARE_MODAL_AUDIO_LABEL = 'Compartilhar áudio do sistema'
export const SHARE_MODAL_AUDIO_HINT =
  'Envia o som do PC junto com a tela. Desmarque para compartilhar só a imagem.'
export const SHARE_MAX_THUMBNAIL_CHARS = 512 * 1024
export const SHARE_MAX_ICON_CHARS = 128 * 1024

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `true` só para data URL de imagem dentro do limite (nunca URL externa). */
export function isSafeImageDataUrl(value, maxChars) {
  if (typeof value !== 'string') return false
  if (!value.startsWith('data:image/')) return false
  if (value.length > maxChars) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return false
  }
  return true
}

/**
 * Separa as fontes normalizadas em Telas e Janelas, preservando a ordem.
 *
 * @param {unknown} sources
 * @returns {{ screens: Array<Record<string, any>>, windows: Array<Record<string, any>> }}
 */
export function splitDisplaySources(sources) {
  const screens = []
  const windows = []
  if (!Array.isArray(sources)) return { screens, windows }
  for (const source of sources) {
    if (!isRecord(source) || typeof source.id !== 'string' || !source.id) continue
    if (source.isScreen === true) screens.push(source)
    else windows.push(source)
  }
  return { screens, windows }
}

/**
 * Preferência inicial: a primeira tela (equivale à tela primária) e, sem
 * telas, a primeira janela. Sem fontes devolve `null`.
 *
 * @param {unknown} sources
 * @returns {Record<string, any> | null}
 */
export function pickDefaultSource(sources) {
  if (!Array.isArray(sources)) return null
  const { screens, windows } = splitDisplaySources(sources)
  return screens[0] ?? windows[0] ?? null
}

/**
 * Próximo índice de um grupo de rádio (foco "roving") para setas/Home/End.
 * Devolve `null` para teclas não tratadas.
 *
 * @param {{ index?: unknown, count?: unknown, key?: unknown }} [options]
 * @returns {number | null}
 */
export function resolveRovingIndex(options = {}) {
  const { index, count, key } = options
  if (!Number.isInteger(count) || count <= 0) return null
  if (!Number.isInteger(index) || index < 0 || index >= count) return null
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count
  return null
}

/**
 * Monta a escolha do usuário para o backend: `sourceId: null` ao cancelar e
 * áudio só quando a fonte existe e o loopback está disponível.
 *
 * @param {{ sourceId?: unknown, audio?: unknown, audioAvailable?: unknown }} [options]
 * @returns {{ sourceId: string | null, audio: boolean }}
 */
export function buildShareChoice(options = {}) {
  const { sourceId, audio, audioAvailable } = options
  if (typeof sourceId !== 'string' || !sourceId) {
    return { sourceId: null, audio: false }
  }
  return {
    sourceId,
    audio: audioAvailable === true && audio === true
  }
}

/**
 * `true` só quando o pedido informa loopback disponível (Windows).
 *
 * @param {unknown} request
 */
export function shouldShowAudioOption(request) {
  return isRecord(request) && request.audioAvailable === true
}

function createEl(doc, tag, className, text) {
  const element = doc.createElement(tag)
  if (className) element.className = className
  if (typeof text === 'string') element.textContent = text
  return element
}

function createImage(doc, src, className) {
  const img = doc.createElement('img')
  img.className = className
  img.src = src
  img.alt = ''
  img.draggable = false
  return img
}

/**
 * Abre o seletor de fontes. Chame `open()` para montar; só uma das saídas
 * acontece: Cancelar/Esc/backdrop/X → `onCancel()`; Compartilhar → `onShare`
 * com `{ sourceId, audio }`.
 *
 * @param {{
 *   doc: Document,
 *   request: { requestId?: string, sources?: unknown, audioAvailable?: unknown, error?: unknown },
 *   onCancel?: () => void,
 *   onShare?: (choice: { sourceId: string, audio: boolean }) => void
 * }} options
 */
export function createShareSourceModal(options = {}) {
  const doc = options.doc ?? globalThis.document
  if (!doc) throw new TypeError('createShareSourceModal precisa de um document')

  const request = isRecord(options.request) ? options.request : {}
  const sources = Array.isArray(request.sources)
    ? request.sources.filter(
        (source) => isRecord(source) && typeof source.id === 'string' && source.id
      )
    : []
  const audioAvailable = shouldShowAudioOption(request)
  const empty = sources.length === 0
  const initial = pickDefaultSource(sources)
  const onCancel = typeof options.onCancel === 'function' ? options.onCancel : null
  const onShare = typeof options.onShare === 'function' ? options.onShare : null
  const { screens, windows } = splitDisplaySources(sources)

  let selectedId = initial ? initial.id : null
  let audio = audioAvailable
  let settled = false
  let destroyed = false
  let modal = null

  const sourceButtons = new Map()
  const groups = []
  let shareActionBtn = null

  const content = createEl(doc, 'div', 'kolnd-share-modal')
  content.dataset.shareModal = ''

  const errorMessage =
    typeof request.error === 'string' && request.error.trim()
      ? request.error.trim()
      : SHARE_MODAL_EMPTY_ERROR

  if (empty) {
    const emptyEl = createEl(doc, 'p', 'kolnd-share-modal__empty', errorMessage)
    emptyEl.setAttribute('role', 'alert')
    emptyEl.dataset.shareEmpty = ''
    content.append(emptyEl)
  } else {
    function updateGroupTabs(group) {
      const groupHasSelection = group.entries.some((entry) => entry.source.id === selectedId)
      group.entries.forEach((entry, index) => {
        const checked = entry.source.id === selectedId
        entry.button.setAttribute('aria-checked', checked ? 'true' : 'false')
        entry.button.tabIndex = checked || (!groupHasSelection && index === 0) ? 0 : -1
      })
    }

    function select(id) {
      if (typeof id !== 'string' || !id) return
      if (!sources.some((source) => source.id === id)) return
      selectedId = id
      for (const group of groups) updateGroupTabs(group)
      if (shareActionBtn) shareActionBtn.disabled = false
    }

    function buildSection(title, entries) {
      const section = createEl(doc, 'section', 'kolnd-share-modal__section')
      section.append(createEl(doc, 'h3', 'kolnd-share-modal__section-title', title))
      const radiogroup = createEl(doc, 'div', 'kolnd-share-modal__grid')
      radiogroup.setAttribute('role', 'radiogroup')
      radiogroup.setAttribute('aria-label', title)
      const group = { entries: [], radiogroup }

      entries.forEach((source, index) => {
        const button = createEl(doc, 'button', 'kolnd-share-source')
        button.type = 'button'
        button.setAttribute('role', 'radio')
        const accessibleName = source.name || (source.isScreen ? 'Tela' : 'Janela')
        button.setAttribute('aria-label', accessibleName)
        button.title = accessibleName
        button.dataset.shareSource = source.id
        if (initial && source.id === initial.id) {
          button.setAttribute('data-autofocus', 'true')
        }

        const thumb = createEl(doc, 'span', 'kolnd-share-source__thumb')
        if (isSafeImageDataUrl(source.thumbnailDataUrl, SHARE_MAX_THUMBNAIL_CHARS)) {
          thumb.append(createImage(doc, source.thumbnailDataUrl, 'kolnd-share-source__image'))
        } else {
          thumb.append(
            createEl(
              doc,
              'span',
              'kolnd-share-source__placeholder',
              source.isScreen ? 'Tela' : 'Janela'
            )
          )
        }
        button.append(thumb)

        const meta = createEl(doc, 'span', 'kolnd-share-source__meta')
        if (isSafeImageDataUrl(source.iconDataUrl, SHARE_MAX_ICON_CHARS)) {
          const icon = createImage(doc, source.iconDataUrl, 'kolnd-share-source__icon')
          icon.width = 16
          icon.height = 16
          meta.append(icon)
        } else {
          meta.append(
            createEl(doc, 'span', 'kolnd-share-source__kind', source.isScreen ? 'Tela' : 'Janela')
          )
        }
        const nameEl = createEl(
          doc,
          'span',
          'kolnd-share-source__name',
          source.name || (source.isScreen ? 'Tela' : 'Janela')
        )
        nameEl.title = nameEl.textContent
        meta.append(nameEl)
        button.append(meta)

        button.addEventListener('click', () => select(source.id))
        button.addEventListener('keydown', (event) => {
          if (!event || typeof event.key !== 'string') return
          const nextIndex = resolveRovingIndex({
            index,
            count: entries.length,
            key: event.key
          })
          if (nextIndex === null) return
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const nextSource = entries[nextIndex]
          select(nextSource.id)
          const nextButton = sourceButtons.get(nextSource.id)
          if (nextButton && typeof nextButton.focus === 'function') nextButton.focus()
        })

        sourceButtons.set(source.id, button)
        group.entries.push({ source, button })
        radiogroup.append(button)
      })

      groups.push(group)
      updateGroupTabs(group)
      section.append(radiogroup)
      content.append(section)
    }

    if (screens.length > 0) buildSection(SHARE_MODAL_SCREENS_TITLE, screens)
    if (windows.length > 0) buildSection(SHARE_MODAL_WINDOWS_TITLE, windows)
  }

  let audioInput = null
  if (!empty && audioAvailable) {
    const label = createEl(doc, 'label', 'kolnd-share-modal__audio')
    label.htmlFor = 'kolnd-share-audio'
    audioInput = doc.createElement('input')
    audioInput.type = 'checkbox'
    audioInput.id = 'kolnd-share-audio'
    audioInput.checked = audio
    audioInput.dataset.shareAudio = ''
    audioInput.setAttribute('aria-label', SHARE_MODAL_AUDIO_LABEL)
    audioInput.title = SHARE_MODAL_AUDIO_LABEL
    audioInput.addEventListener('change', () => {
      audio = Boolean(audioInput.checked)
    })
    const text = createEl(doc, 'span', 'kolnd-share-modal__audio-text')
    text.append(createEl(doc, 'span', 'kolnd-share-modal__audio-title', SHARE_MODAL_AUDIO_LABEL))
    text.append(createEl(doc, 'span', 'kolnd-share-modal__audio-hint', SHARE_MODAL_AUDIO_HINT))
    label.append(audioInput, text)
    content.append(label)
  }

  const actions = []
  if (empty) {
    actions.push({
      key: 'cancel',
      label: 'Fechar',
      variant: 'secondary',
      cancel: true,
      autofocus: true
    })
  } else {
    actions.push({
      key: 'cancel',
      label: 'Cancelar',
      variant: 'secondary',
      cancel: true
    })
    actions.push({
      key: 'share',
      label: 'Compartilhar',
      variant: 'primary',
      primary: true,
      disabled: !selectedId,
      closeOnClick: true,
      onClick: () => {
        if (!selectedId || settled) return false
        settled = true
        if (onShare) {
          onShare(buildShareChoice({ sourceId: selectedId, audio, audioAvailable }))
        }
        return true
      }
    })
  }

  let modalController = null
  modal = createModal({
    doc,
    title: SHARE_MODAL_TITLE,
    description: SHARE_MODAL_DESCRIPTION,
    className: 'kolnd-share-modal-panel',
    content,
    actions,
    initialFocus: 'primary',
    onClose: () => {
      if (!settled) {
        settled = true
        if (onCancel) onCancel()
      }
    }
  })
  modalController = modal

  // O botão Compartilhar só existe depois de `createModal`; fica referenciado
  // para habilitar/desabilitar conforme a seleção.
  shareActionBtn = typeof modal.getAction === 'function' ? modal.getAction('share') : null
  if (shareActionBtn && !empty) {
    shareActionBtn.disabled = !selectedId
  }

  function open() {
    if (destroyed) return false
    return modal.open()
  }

  function close(reason = 'programmatic') {
    return modal.close(reason)
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    modal.destroy()
  }

  function getSelectedSource() {
    return sources.find((source) => source.id === selectedId) ?? null
  }

  return {
    open,
    close,
    destroy,
    isOpen: () => modal.isOpen(),
    getElement: () => modal.getElement(),
    getPanel: () => modal.getPanel(),
    getSelectedSourceId: () => selectedId,
    getSelectedSource,
    isAudioChecked: () => audio,
    isAudioOptionShown: () => Boolean(audioInput),
    selectSource: (id) => {
      if (empty || typeof id !== 'string') return false
      if (!sources.some((source) => source.id === id)) return false
      selectedId = id
      for (const group of groups) {
        const groupHasSelection = group.entries.some((entry) => entry.source.id === selectedId)
        group.entries.forEach((entry, index) => {
          const checked = entry.source.id === selectedId
          entry.button.setAttribute('aria-checked', checked ? 'true' : 'false')
          entry.button.tabIndex = checked || (!groupHasSelection && index === 0) ? 0 : -1
        })
      }
      if (shareActionBtn) shareActionBtn.disabled = false
      return true
    },
    getShareAction: () => (modalController ? modalController.getAction('share') : null),
    getCancelAction: () => (modalController ? modalController.getAction('cancel') : null)
  }
}
