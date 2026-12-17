// Testes de fluxo do modal seletor de fontes do Chat (fake DOM): seções
// Telas/Janelas, miniaturas/ícones, seleção por clique/teclado, áudio,
// Compartilhar/Cancelar/Esc/backdrop/X, vazio e destroy.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SHARE_MODAL_AUDIO_LABEL,
  SHARE_MODAL_EMPTY_ERROR,
  createShareSourceModal
} from './shareSourceModal.mjs'
import { createFakeDocument, createFakeWindow } from '../../test/fakeDom.mjs'

const THUMB = 'data:image/png;base64,AAAA'
const ICON = 'data:image/png;base64,BBBB'

const SOURCES = [
  {
    id: 'screen:0',
    name: 'Tela principal',
    isScreen: true,
    thumbnailDataUrl: THUMB,
    iconDataUrl: ICON,
    displayId: '0'
  },
  {
    id: 'screen:1',
    name: '',
    isScreen: true,
    thumbnailDataUrl: 'https://evil.example/x.png',
    iconDataUrl: null
  },
  {
    id: 'window:1',
    name: 'Janela A',
    isScreen: false,
    thumbnailDataUrl: null,
    iconDataUrl: ICON
  },
  {
    id: 'window:2',
    name: 'Janela B',
    isScreen: false,
    thumbnailDataUrl: THUMB,
    iconDataUrl: 'javascript:alert(1)'
  },
  { id: '', name: 'Sem id' },
  null
]

function createFixture(request, extra = {}) {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const cancels = []
  const shares = []
  const modal = createShareSourceModal({
    doc,
    request,
    onCancel: () => cancels.push(true),
    onShare: (choice) => shares.push(choice),
    ...extra
  })
  return { doc, modal, cancels, shares }
}

function sourceButton(modal, id) {
  return modal.getPanel().querySelector(`[data-share-source="${id}"]`)
}

test('createShareSourceModal exige document', () => {
  assert.throws(() => createShareSourceModal({}), TypeError)
})

test('pedido vazio mostra erro acessível, sem áudio/share e botão Fechar', () => {
  const { doc, modal, cancels } = createFixture({
    sources: [],
    audioAvailable: true,
    error: ' Nada disponível agora. '
  })
  assert.equal(modal.isOpen(), false)
  assert.equal(modal.open(), true)
  assert.equal(modal.isOpen(), true)
  const panel = modal.getPanel()
  assert.equal(panel.getAttribute('role'), 'dialog')
  assert.match(panel.className, /kolnd-share-modal-panel/)
  const empty = panel.querySelector('.kolnd-share-modal__empty')
  assert.ok(empty)
  assert.equal(empty.textContent, 'Nada disponível agora.')
  assert.equal(empty.getAttribute('role'), 'alert')
  assert.equal(modal.isAudioOptionShown(), false)
  assert.equal(modal.getSelectedSourceId(), null)
  assert.equal(modal.getSelectedSource(), null)
  assert.equal(modal.selectSource('screen:0'), false)
  assert.equal(modal.selectSource(null), false)
  assert.equal(modal.getShareAction(), null)
  const cancel = modal.getCancelAction()
  assert.ok(cancel)
  assert.match(cancel.textContent, /Fechar/)
  assert.equal(doc.activeElement, cancel)

  cancel.click()
  assert.equal(modal.isOpen(), false)
  assert.equal(cancels.length, 1)
  assert.equal(modal.close('depois'), false)

  // Pedido nulo/inválido cai na mesma tela vazia com mensagem padrão.
  const fallback = createFixture(null)
  assert.equal(fallback.modal.open(), true)
  assert.equal(
    fallback.modal.getPanel().querySelector('.kolnd-share-modal__empty').textContent,
    SHARE_MODAL_EMPTY_ERROR
  )
  fallback.modal.destroy()
  fallback.modal.destroy()
  assert.equal(fallback.modal.open(), false)
  assert.equal(fallback.cancels.length, 1)
})

test('lista Telas/Janelas com miniaturas, áudio e seleção por clique/teclado', () => {
  const { doc, modal, shares, cancels } = createFixture({
    requestId: 'display-1',
    sources: SOURCES,
    audioAvailable: true
  })
  modal.open()
  const panel = modal.getPanel()
  const titles = panel
    .querySelectorAll('.kolnd-share-modal__section-title')
    .map((node) => node.textContent)
  assert.deepEqual(titles, ['Telas', 'Janelas'])
  const groups = panel.querySelectorAll('.kolnd-share-modal__grid')
  assert.equal(groups.length, 2)
  assert.equal(groups[0].getAttribute('role'), 'radiogroup')
  assert.equal(groups[0].getAttribute('aria-label'), 'Telas')

  const screens = groups[0].querySelectorAll('[data-share-source]')
  const windows = groups[1].querySelectorAll('[data-share-source]')
  assert.equal(screens.length, 2)
  assert.equal(windows.length, 2)

  // Miniaturas e ícones: data URL válida vira <img>; inválida vira placeholder.
  const first = sourceButton(modal, 'screen:0')
  assert.equal(first.getAttribute('role'), 'radio')
  assert.equal(first.getAttribute('aria-label'), 'Tela principal')
  assert.equal(first.title, 'Tela principal')
  assert.equal(first.getAttribute('data-autofocus'), 'true')
  assert.equal(first.dataset.shareSource, 'screen:0')
  const thumb = first.querySelector('.kolnd-share-source__image')
  assert.ok(thumb)
  assert.equal(thumb.src, THUMB)
  assert.equal(thumb.alt, '')
  assert.equal(thumb.draggable, false)
  const icon = first.querySelector('.kolnd-share-source__icon')
  assert.ok(icon)
  assert.equal(icon.src, ICON)
  assert.equal(icon.width, 16)
  assert.equal(icon.height, 16)

  const second = sourceButton(modal, 'screen:1')
  assert.equal(second.getAttribute('aria-label'), 'Tela')
  assert.equal(second.querySelector('.kolnd-share-source__placeholder').textContent, 'Tela')
  assert.equal(second.querySelector('.kolnd-share-source__kind').textContent, 'Tela')
  assert.equal(second.querySelector('.kolnd-share-source__name').textContent, 'Tela')
  assert.equal(second.querySelector('.kolnd-share-source__name').title, 'Tela')

  const windowA = sourceButton(modal, 'window:1')
  assert.equal(windowA.querySelector('.kolnd-share-source__placeholder').textContent, 'Janela')
  assert.ok(windowA.querySelector('.kolnd-share-source__icon'))
  const windowB = sourceButton(modal, 'window:2')
  assert.ok(windowB.querySelector('.kolnd-share-source__image'))
  assert.equal(windowB.querySelector('.kolnd-share-source__kind').textContent, 'Janela')

  // Foco inicial na primeira tela (data-autofocus) e roving tabs por grupo.
  assert.equal(doc.activeElement, first)
  assert.equal(first.getAttribute('aria-checked'), 'true')
  assert.equal(first.tabIndex, 0)
  assert.equal(second.getAttribute('aria-checked'), 'false')
  assert.equal(second.tabIndex, -1)
  assert.equal(windowA.tabIndex, 0)
  assert.equal(windowB.tabIndex, -1)
  assert.equal(modal.getSelectedSourceId(), 'screen:0')
  assert.equal(modal.getSelectedSource().name, 'Tela principal')
  assert.equal(modal.getShareAction().disabled, false)

  // Checkbox de áudio do sistema (loopback) presente e marcado.
  const audio = panel.querySelector('[data-share-audio]')
  assert.ok(audio)
  assert.equal(modal.isAudioOptionShown(), true)
  assert.equal(audio.checked, true)
  assert.equal(modal.isAudioChecked(), true)
  assert.equal(audio.getAttribute('aria-label'), SHARE_MODAL_AUDIO_LABEL)
  assert.equal(audio.title, SHARE_MODAL_AUDIO_LABEL)
  assert.equal(panel.querySelector('.kolnd-share-modal__audio').htmlFor, 'kolnd-share-audio')
  audio.checked = false
  audio.dispatch('change')
  assert.equal(modal.isAudioChecked(), false)
  audio.checked = true
  audio.dispatch('change')
  assert.equal(modal.isAudioChecked(), true)

  // Clique seleciona a janela e atualiza aria-checked/tabIndex dos grupos.
  windowB.click()
  assert.equal(modal.getSelectedSourceId(), 'window:2')
  assert.equal(windowB.getAttribute('aria-checked'), 'true')
  assert.equal(windowB.tabIndex, 0)
  assert.equal(windowA.tabIndex, -1)
  assert.equal(first.getAttribute('aria-checked'), 'false')
  assert.equal(first.tabIndex, 0)
  assert.equal(second.tabIndex, -1)

  // Teclado no grupo de telas: setas/Home/End com foco "roving".
  first.dispatch('keydown')
  first.dispatch('keydown', { key: 'Enter' })
  assert.equal(modal.getSelectedSourceId(), 'window:2')
  const arrowRight = first.dispatch('keydown', { key: 'ArrowRight' })
  assert.equal(arrowRight.defaultPrevented, true)
  assert.equal(modal.getSelectedSourceId(), 'screen:1')
  assert.equal(doc.activeElement, second)
  second.dispatch('keydown', { key: 'Home' })
  assert.equal(modal.getSelectedSourceId(), 'screen:0')
  assert.equal(doc.activeElement, first)
  first.dispatch('keydown', { key: 'ArrowLeft' })
  assert.equal(modal.getSelectedSourceId(), 'screen:1')
  assert.equal(doc.activeElement, second)
  second.dispatch('keydown', { key: 'End' })
  assert.equal(modal.getSelectedSourceId(), 'screen:1')

  // selectSource programático valida entradas.
  assert.equal(modal.selectSource('window:1'), true)
  assert.equal(modal.getSelectedSourceId(), 'window:1')
  assert.equal(modal.selectSource('inexistente'), false)
  assert.equal(modal.selectSource(42), false)
  assert.equal(modal.selectSource(''), false)
  assert.equal(modal.selectSource('window:1'), true)

  // Compartilhar devolve fonte + áudio (checkbox marcado) e fecha sem cancelar.
  modal.getShareAction().click()
  assert.equal(shares.length, 1)
  assert.deepEqual(shares[0], { sourceId: 'window:1', audio: true })
  assert.equal(cancels.length, 0)
  assert.equal(modal.isOpen(), false)
  assert.equal(panel.parentNode === null || !modal.isOpen(), true)
  // Clique repetido depois de settled não chama onShare de novo.
  modal.getShareAction().click()
  assert.equal(shares.length, 1)

  modal.destroy()
  modal.destroy()
})

test('sem áudio e só janelas: checkbox ausente, padrão é a primeira janela e share sem áudio', () => {
  const { doc, modal, shares, cancels } = createFixture({
    requestId: 'display-2',
    sources: SOURCES.slice(2),
    audioAvailable: false
  })
  modal.open()
  const panel = modal.getPanel()
  assert.equal(panel.querySelectorAll('.kolnd-share-modal__section-title').length, 1)
  assert.equal(
    panel.querySelector('.kolnd-share-modal__section-title').textContent,
    'Janelas'
  )
  assert.equal(modal.isAudioOptionShown(), false)
  assert.equal(panel.querySelector('[data-share-audio]'), null)
  assert.equal(modal.isAudioChecked(), false)
  assert.equal(modal.getSelectedSourceId(), 'window:1')
  const share = modal.getShareAction()
  assert.equal(share.disabled, false)
  assert.equal(doc.activeElement, sourceButton(modal, 'window:1'))
  share.click()
  assert.deepEqual(shares, [{ sourceId: 'window:1', audio: false }])
  assert.equal(cancels.length, 0)
})

test('Cancelar, Esc, backdrop e X fecham chamando onCancel; modal destruído aberto também', () => {
  for (const action of ['cancel', 'escape', 'backdrop', 'close-button']) {
    const { doc, modal, cancels, shares } = createFixture({
      requestId: 'display-3',
      sources: SOURCES,
      audioAvailable: true
    })
    modal.open()
    if (action === 'cancel') modal.getCancelAction().click()
    else if (action === 'escape') doc.dispatchEvent('keydown', { key: 'Escape' })
    else if (action === 'backdrop') {
      modal.getElement().querySelector('.kolnd-modal__backdrop').click()
    } else modal.getPanel().querySelector('.kolnd-modal__close').click()
    assert.equal(modal.isOpen(), false, action)
    assert.equal(cancels.length, 1, action)
    assert.equal(shares.length, 0, action)
    modal.destroy()
  }

  // destroy com o modal aberto dispara onCancel uma vez; destroy depois é no-op.
  const openFixture = createFixture({ sources: SOURCES })
  openFixture.modal.open()
  openFixture.modal.destroy()
  assert.equal(openFixture.cancels.length, 1)
  openFixture.modal.destroy()
  assert.equal(openFixture.cancels.length, 1)
})

test('sem onShare: Compartilhar fecha mesmo assim', () => {
  const doc = createFakeDocument()
  createFakeWindow(doc)
  let cancels = 0
  const modal = createShareSourceModal({
    doc,
    request: { sources: SOURCES },
    onCancel: () => {
      cancels += 1
    }
  })
  modal.open()
  modal.getShareAction().click()
  assert.equal(modal.isOpen(), false)
  assert.equal(cancels, 0)
  modal.destroy()
})
