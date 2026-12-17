// Testes de fluxo de não lidas/badge/som do Chat (fake DOM/win): sound
// fallbacks e erros, listenTauriEvent, controlador (som automático, snapshot,
// listener com erro, destroy), getState/primeSound e helpers com bordas.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_PREFS_COMMANDS,
  CHAT_UNREAD_EVENT,
  CHAT_WHATSAPP_UNREAD_EVENT,
  createChatNotificationSound,
  createChatUnreadBadge,
  createChatUnreadController,
  isChatUrl,
  listenTauriEvent,
  normalizeChatLastPath
} from './chatNotifications.mjs'
import {
  createFakeDocument,
  createFakeWindow,
  flushPromises
} from '../../test/fakeDom.mjs'

test('bordas puras: isChatUrl/normalizeChatLastPath capturam URL malformada', () => {
  assert.equal(isChatUrl('https://['), false)
  assert.equal(isChatUrl('https://golive.nemtudo.me/rooms/1'), true)
  assert.equal(normalizeChatLastPath('https://['), '')
  assert.equal(normalizeChatLastPath('/sala/1'), '/sala/1')
})

test('listenTauriEvent cobre função síncrona, promessa, cancelamento e erros', async () => {
  let calls = 0
  const handlerCalls = []
  const syncWin = {
    __TAURI__: {
      event: {
        listen: (name, handler) => {
          assert.equal(name, 'chat:unread')
          assert.equal(typeof handler, 'function')
          return () => {
            calls += 1
          }
        }
      }
    }
  }
  const cancelSync = listenTauriEvent(syncWin, 'chat:unread', () => {})
  cancelSync()
  assert.equal(calls, 1)

  let resolveListen = null
  const asyncWin = {
    __TAURI__: {
      event: {
        listen: () =>
          new Promise((resolve) => {
            resolveListen = resolve
          })
      }
    }
  }
  const cancelAsync = listenTauriEvent(asyncWin, 'chat:unread', () => {})
  cancelAsync()
  resolveListen(() => {
    calls += 1
  })
  await flushPromises()
  assert.equal(calls, 2)

  const cancelledResolve = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: () =>
            new Promise((resolve) => {
              resolveListen = resolve
            })
        }
      }
    },
    'chat:unread',
    () => {}
  )
  cancelledResolve()
  resolveListen(() => {
    handlerCalls.push('late')
  })
  await flushPromises()
  assert.deepEqual(handlerCalls, ['late'])

  const invalidFn = listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.resolve('não-função') } } },
    'chat:unread',
    () => {}
  )
  await flushPromises()
  invalidFn()

  const rejected = listenTauriEvent(
    { __TAURI__: { event: { listen: () => Promise.reject(new Error('falha')) } } },
    'chat:unread',
    () => {}
  )
  await flushPromises()
  rejected()

  assert.equal(
    listenTauriEvent(
      {
        __TAURI__: {
          event: {
            listen: () => {
              throw new Error('sem evento')
            }
          }
        }
      },
      'chat:unread',
      () => {}
    ),
    null
  )
  const throwingUnlisten = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: () => () => {
            throw new Error('unlisten falhou')
          }
        }
      }
    },
    'chat:unread',
    () => {}
  )
  throwingUnlisten()
  assert.equal(listenTauriEvent({}, 'chat:unread', () => {}), null)
})

test('createChatNotificationSound: fallback <audio>, erros de player e destroy', () => {
  // Sem Audio no win, cria elemento <audio> via document.
  const doc = createFakeDocument()
  createFakeWindow(doc)
  const fallback = createChatNotificationSound({ win: {}, doc, src: 'local.wav', volume: 2 })
  assert.equal(fallback.getElement(), null)
  assert.equal(fallback.play(), false)
  const element = fallback.getElement()
  assert.ok(element)
  assert.equal(element.src, 'local.wav')
  assert.equal(element.preload, 'auto')
  assert.equal(element.volume, 1)
  assert.equal(fallback.prime(), false)
  fallback.destroy()
  assert.equal(fallback.getElement(), null)

  // Volume inválido cai no padrão 0.45.
  const invalidVolume = createChatNotificationSound({ win: {}, doc, volume: Number.NaN })
  assert.equal(invalidVolume.prime(), false)
  assert.equal(invalidVolume.getElement().volume, 0.45)
  invalidVolume.destroy()

  // Document createElement lançando => áudio nulo, métodos retornam false.
  const brokenDoc = {
    createElement: () => {
      throw new Error('sem áudio')
    }
  }
  const broken = createChatNotificationSound({ win: {}, doc: brokenDoc })
  assert.equal(broken.play(), false)
  assert.equal(broken.prime(), false)
  assert.equal(broken.getElement(), null)

  // Setter de preload lançando é tolerado.
  const badProps = {
    play: () => Promise.resolve(),
    pause: () => {},
    muted: false,
    currentTime: 0
  }
  Object.defineProperty(badProps, 'preload', {
    set() {
      throw new Error('preload bloqueado')
    }
  })
  const badPropsSound = createChatNotificationSound({
    win: {
      Audio: class {
        constructor() {
          return badProps
        }
      }
    }
  })
  assert.equal(badPropsSound.play(), true)
  assert.equal(badPropsSound.getElement(), badProps)
  badPropsSound.destroy()

  // currentTime lançando (ex.: player mínimo) não impede play/prime.
  const noCurrentTime = {
    muted: false,
    play: () => Promise.resolve(),
    pause: () => {}
  }
  Object.defineProperty(noCurrentTime, 'currentTime', {
    set() {
      throw new Error('currentTime somente leitura')
    }
  })
  const noCurrentTimeSound = createChatNotificationSound({
    win: {
      Audio: class {
        constructor() {
          return noCurrentTime
        }
      }
    }
  })
  assert.equal(noCurrentTimeSound.play(), true)
  assert.equal(noCurrentTimeSound.prime(), true)
  assert.equal(noCurrentTime.muted, false)
  // destroy com pause lançando é tolerado.
  noCurrentTime.pause = () => {
    throw new Error('pause falhou')
  }
  assert.doesNotThrow(() => noCurrentTimeSound.destroy())
  assert.equal(noCurrentTimeSound.getElement(), null)

  // play lançando: prime/play retornam false e engolem.
  const throwingPlayer = {
    muted: false,
    currentTime: 0,
    play() {
      throw new Error('autoplay bloqueado')
    }
  }
  const throwingSound = createChatNotificationSound({
    win: {
      Audio: class {
        constructor() {
          return throwingPlayer
        }
      }
    }
  })
  assert.equal(throwingSound.prime(), false)
  assert.equal(throwingSound.play(), false)
  throwingSound.destroy()
})

test('controlador: som automático (getSound), notify que lança, getState e primeSound', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const audioCalls = []
  win.Audio = class {
    constructor(src) {
      this.src = src
      this.muted = false
      this.currentTime = 0
      this.volume = 1
      audioCalls.push('new')
    }
    play() {
      audioCalls.push(['play', this.muted])
      return Promise.resolve()
    }
    pause() {
      audioCalls.push('pause')
    }
  }
  const unsubscribed = []
  const listeners = new Map()
  const listenEvent = (name, handler) => {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(handler)
    return () => unsubscribed.push(name)
  }
  let onChangeCalls = 0
  const controller = createChatUnreadController({
    win,
    doc,
    invoke: undefined,
    listenEvent,
    onUnreadChange: () => {
      onChangeCalls += 1
      throw new Error('callback da UI quebrou')
    }
  })
  await controller.start()
  assert.equal(controller.getState().destroyed, false)
  assert.deepEqual(controller.getState().partitions, ['golive', 'whatsapp'])

  // Receber não lida cria o player automaticamente (sem `sound` injetado).
  const next = controller.receive('golive', { count: 2, hasUnread: true })
  assert.deepEqual(next, { count: 2, hasUnread: true })
  assert.equal(onChangeCalls, 1)
  assert.equal(audioCalls.filter((entry) => entry === 'new').length, 1)
  assert.deepEqual(audioCalls.find((entry) => Array.isArray(entry)), ['play', false])

  // Segunda chamada reutiliza o mesmo player e toca de novo (aumento 2 -> 5).
  controller.receive('golive', { count: 5, hasUnread: true })
  assert.equal(audioCalls.filter((entry) => entry === 'new').length, 1)
  assert.equal(audioCalls.filter((entry) => Array.isArray(entry)).length, 2)

  // Prime do som e retorno do estado.
  assert.equal(controller.primeSound(), true)
  assert.equal(controller.getState().golive.count, 5)
  assert.equal(controller.getState().soundEnabled, true)
  assert.equal(controller.getState().pageActive, false)
  assert.equal(controller.getChatTabBadge().text, '5')
  assert.equal(controller.getChatTabAriaLabel(), 'Chat, 5 não lidas')
  assert.equal(controller.getUnread('golive').count, 5)

  controller.destroy()
  assert.equal(unsubscribed.length, 2)
  assert.equal(controller.getState().destroyed, true)
  assert.equal(controller.primeSound(), false)
  assert.equal(controller.receive('golive', { count: 9, hasUnread: true }), null)
  // Som automático foi destruído no destroy (pause).
  assert.equal(audioCalls.includes('pause'), true)
})

test('controlador: start tolera listener/invoke com erro, snapshot e destroy com unsubscribe lançando', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const controller = createChatUnreadController({
    win,
    doc,
    listenEvent: () => {
      throw new Error('sem barramento')
    },
    invoke: async (command) => {
      assert.equal(command, CHAT_PREFS_COMMANDS.unreadGet)
      throw new Error('snapshot indisponível')
    }
  })
  assert.equal(await controller.start(), true)
  assert.deepEqual(controller.getState().golive, { count: 0, hasUnread: false })

  // destroy com unsubscribe lançando não derruba.
  const controller2 = createChatUnreadController({
    win,
    doc,
    listenEvent: () => () => {
      throw new Error('unsubscribe falhou')
    },
    invoke: async () => ({
      success: true,
      data: {
        golive: { count: 3, hasUnread: true },
        whatsapp: { count: 0, hasUnread: false }
      }
    })
  })
  await controller2.start()
  assert.equal(controller2.getState().golive.count, 3)
  assert.doesNotThrow(() => controller2.destroy())
  assert.equal(controller2.getState().destroyed, true)

  // start após destroy retorna false.
  controller.destroy()
  assert.equal(await controller.start(), false)

  // Badge exige doc com createElement.
  assert.throws(() => createChatUnreadBadge({}), /doc/)
})

test('controlador via listenTauriEvent: eventos Tauri alimentam o estado', async () => {
  const doc = createFakeDocument()
  const win = createFakeWindow(doc)
  const handlers = new Map()
  win.__TAURI__ = {
    event: {
      listen: (name, handler) => {
        handlers.set(name, handler)
        return () => handlers.delete(name)
      }
    }
  }
  const plays = []
  const sound = { play: () => plays.push('play'), prime: () => true, destroy: () => {} }
  const controller = createChatUnreadController({
    win,
    doc,
    sound,
    invoke: async () => ({
      success: true,
      data: {
        golive: { count: 0, hasUnread: false },
        whatsapp: { count: 0, hasUnread: false }
      }
    })
  })
  await controller.start()
  assert.equal(typeof handlers.get(CHAT_UNREAD_EVENT), 'function')
  assert.equal(typeof handlers.get(CHAT_WHATSAPP_UNREAD_EVENT), 'function')
  handlers.get(CHAT_UNREAD_EVENT)({ payload: { count: 4, hasUnread: true } })
  handlers.get(CHAT_WHATSAPP_UNREAD_EVENT)({ count: 1, hasUnread: true })
  assert.equal(plays.length, 2)
  assert.deepEqual(controller.getUnread('golive'), { count: 4, hasUnread: true })
  assert.deepEqual(controller.getUnread('whatsapp'), { count: 1, hasUnread: true })
  controller.destroy()
  assert.equal(handlers.size, 0)
})
