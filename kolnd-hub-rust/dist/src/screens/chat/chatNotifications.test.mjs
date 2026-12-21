// Testes de lógica pura de não lidas, badge, som e lastPath do Chat (Task 19).
// Sem DOM real, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CHAT_LAST_PATH_MAX_LENGTH,
  CHAT_NOTIFICATION_SOUND_SRC,
  CHAT_PREFS_COMMANDS,
  CHAT_UNREAD_EVENT,
  CHAT_UNREAD_MAX,
  CHAT_UNREAD_NONE,
  CHAT_URL,
  CHAT_WHATSAPP_UNREAD_EVENT,
  applyChatUnreadAriaLabel,
  chatUnreadAriaLabel,
  createChatNotificationSound,
  createChatUnreadBadge,
  createChatUnreadController,
  didChatUnreadIncrease,
  formatChatUnreadBadge,
  goliveStartUrl,
  isChatUrl,
  normalizeChatLastPath,
  normalizeChatUnread,
  normalizeChatUnreadSnapshot,
  parseChatUnread,
  shouldPlayChatNotification,
  shouldShowChatUnreadBadge
} from './chatNotifications.mjs'

test('parseChatUnread lê (N), [N], bullets, N mensagens e nova mensagem', () => {
  assert.deepEqual(parseChatUnread('(3) Grupos | Go Live'), { count: 3, hasUnread: true })
  assert.deepEqual(parseChatUnread('[12] Grupos | Go Live'), { count: 12, hasUnread: true })
  assert.deepEqual(parseChatUnread('(7)Sala | Go Live'), { count: 7, hasUnread: true })
  assert.deepEqual(parseChatUnread('(99+) Grupos | Go Live'), { count: 99, hasUnread: true })
  assert.deepEqual(parseChatUnread('(150) Grupos | Go Live'), { count: 99, hasUnread: true })
  assert.deepEqual(parseChatUnread('(3) WhatsApp'), { count: 3, hasUnread: true })
  assert.deepEqual(parseChatUnread('(1) WhatsApp'), { count: 1, hasUnread: true })
  assert.deepEqual(parseChatUnread('(99+) WhatsApp'), { count: 99, hasUnread: true })

  for (const bullet of ['•', '*', '·', '●', '▪', '◦', '‣']) {
    assert.deepEqual(parseChatUnread(`${bullet} Grupos | Go Live`), { count: 0, hasUnread: true })
  }
  assert.deepEqual(parseChatUnread('3 mensagens | Go Live'), { count: 3, hasUnread: true })
  assert.deepEqual(parseChatUnread('1 mensagem | Go Live'), { count: 1, hasUnread: true })
  assert.deepEqual(parseChatUnread('150 mensagens | Go Live'), { count: 99, hasUnread: true })
  assert.deepEqual(parseChatUnread('Go Live — nova mensagem'), { count: 0, hasUnread: true })
  assert.deepEqual(parseChatUnread('Go Live — novas mensagens'), { count: 0, hasUnread: true })
})

test('parseChatUnread ignora títulos comuns e contadores zerados/inválidos', () => {
  for (const title of [
    '',
    '   ',
    null,
    undefined,
    42,
    'Grupos | Go Live',
    'Sala 3 | Go Live',
    'Go Live',
    'WhatsApp',
    '(0) WhatsApp',
    '(lixo) WhatsApp',
    '(12345) Sala',
    'Sala 3 mensageiro'
  ]) {
    assert.deepEqual(
      parseChatUnread(title),
      { count: 0, hasUnread: false },
      `titulo: ${String(title)}`
    )
  }
})

test('normalizeChatLastPath mantém só pathname válido do Go Live', () => {
  assert.equal(normalizeChatLastPath('/rooms/42'), '/rooms/42')
  assert.equal(normalizeChatLastPath('rooms/42'), '/rooms/42')
  assert.equal(normalizeChatLastPath('  /groups  '), '/groups')
  assert.equal(normalizeChatLastPath('https://golive.nemtudo.me/rooms/7?token=abc#top'), '/rooms/7')
  assert.equal(normalizeChatLastPath('https://GOLIVE.NEMTUDO.ME/sala/1#hash'), '/sala/1')
  assert.equal(normalizeChatLastPath('https://golive.nemtudo.me:443/rooms/1'), '/rooms/1')
  assert.equal(normalizeChatLastPath('/groups/../logout'), '')
})

test('normalizeChatLastPath recusa login/OAuth/convite, host errado e > 300 chars', () => {
  for (const raw of [
    '',
    '   ',
    null,
    42,
    '/',
    'https://golive.nemtudo.me/',
    'https://golive.nemtudo.me',
    'https://golive.nemtudo.me.evil.com/rooms/1',
    'https://evil.com/rooms/1',
    'https://apigolive.nemtudo.me/rooms/1',
    'https://discord.com/rooms/1',
    'http://golive.nemtudo.me/rooms/1',
    'https://golive.nemtudo.me:8443/rooms/1',
    'https://user:pass@golive.nemtudo.me/rooms/1',
    '//evil.com/rooms/1',
    'javascript:alert(1)',
    '?token=abc',
    '#hash',
    '/login',
    '/login/callback?code=123',
    '/oauth/authorize',
    '/oauth2',
    '/auth/discord',
    '/callback',
    '/logout',
    '/invite/abc123',
    '/LOGIN/',
    '/Invite/xyz',
    'https://golive.nemtudo.me/oauth?state=segredo'
  ]) {
    assert.equal(normalizeChatLastPath(raw), '', `entrada: ${String(raw)}`)
  }

  const path300 = `/${'a'.repeat(CHAT_LAST_PATH_MAX_LENGTH - 1)}`
  assert.equal(normalizeChatLastPath(path300), path300)
  const path301 = `/${'a'.repeat(CHAT_LAST_PATH_MAX_LENGTH)}`
  assert.equal(normalizeChatLastPath(path301), '')
})

test('goliveStartUrl e isChatUrl usam o host exato e caem em /groups', () => {
  assert.equal(goliveStartUrl('/rooms/42'), 'https://golive.nemtudo.me/rooms/42')
  assert.equal(
    goliveStartUrl('https://golive.nemtudo.me/rooms/42?x=1'),
    'https://golive.nemtudo.me/rooms/42'
  )
  assert.equal(goliveStartUrl(''), CHAT_URL)
  assert.equal(goliveStartUrl('/login'), CHAT_URL)
  assert.equal(goliveStartUrl('https://evil.com/rooms'), CHAT_URL)

  assert.equal(isChatUrl('https://golive.nemtudo.me/rooms/1'), true)
  assert.equal(isChatUrl('http://golive.nemtudo.me/rooms/1'), false)
  assert.equal(isChatUrl('https://golive.nemtudo.me:8443/rooms/1'), false)
  assert.equal(isChatUrl('https://golive.nemtudo.me.evil.com/'), false)
  assert.equal(isChatUrl(''), false)
})

test('formatChatUnreadBadge compacta ponto, número e 9+', () => {
  assert.equal(formatChatUnreadBadge(CHAT_UNREAD_NONE), null)
  assert.equal(formatChatUnreadBadge({ count: 0, hasUnread: false }), null)
  assert.equal(formatChatUnreadBadge(null), null)
  assert.deepEqual(formatChatUnreadBadge({ count: 0, hasUnread: true }), {
    kind: 'dot',
    text: '•'
  })
  assert.deepEqual(formatChatUnreadBadge({ count: 1, hasUnread: true }), {
    kind: 'count',
    text: '1'
  })
  assert.deepEqual(formatChatUnreadBadge({ count: 9, hasUnread: true }), {
    kind: 'count',
    text: '9'
  })
  assert.deepEqual(formatChatUnreadBadge({ count: 10, hasUnread: true }), {
    kind: 'count',
    text: '9+'
  })
  assert.deepEqual(formatChatUnreadBadge({ count: 99, hasUnread: true }), {
    kind: 'count',
    text: '9+'
  })
})

test('shouldShowChatUnreadBadge ignora enquanto a página Chat está ativa', () => {
  const unread = { count: 3, hasUnread: true }
  assert.equal(shouldShowChatUnreadBadge(unread), true)
  assert.equal(shouldShowChatUnreadBadge(unread, { pageActive: true }), false)
  assert.equal(shouldShowChatUnreadBadge(CHAT_UNREAD_NONE, { pageActive: false }), false)
})

test('chatUnreadAriaLabel descreve o contador sem expor o título', () => {
  assert.equal(chatUnreadAriaLabel(CHAT_UNREAD_NONE), undefined)
  assert.equal(chatUnreadAriaLabel({ count: 0, hasUnread: true }), 'Chat, mensagens não lidas')
  assert.equal(chatUnreadAriaLabel({ count: 1, hasUnread: true }), 'Chat, 1 não lida')
  assert.equal(chatUnreadAriaLabel({ count: 5, hasUnread: true }), 'Chat, 5 não lidas')
  assert.equal(
    chatUnreadAriaLabel({ count: 2, hasUnread: true }, 'WhatsApp'),
    'WhatsApp, 2 não lidas'
  )
})

test('normalizeChatUnread e snapshot rejeitam payload inválido', () => {
  assert.deepEqual(normalizeChatUnread({ count: 3, hasUnread: true }), {
    count: 3,
    hasUnread: true
  })
  assert.deepEqual(normalizeChatUnread({ count: 0, hasUnread: true }), {
    count: 0,
    hasUnread: true
  })
  assert.deepEqual(normalizeChatUnread({ count: 0, hasUnread: false }), CHAT_UNREAD_NONE)
  assert.deepEqual(normalizeChatUnread({ count: 3, hasUnread: false }), CHAT_UNREAD_NONE)
  for (const payload of [
    null,
    [],
    {},
    { count: -1, hasUnread: true },
    { count: 100, hasUnread: true },
    { count: Number.NaN, hasUnread: true },
    { count: '3', hasUnread: true },
    { count: 3, hasUnread: 'true' }
  ]) {
    assert.equal(normalizeChatUnread(payload), null, `payload: ${JSON.stringify(payload)}`)
  }

  assert.deepEqual(normalizeChatUnreadSnapshot(null), {
    golive: CHAT_UNREAD_NONE,
    whatsapp: CHAT_UNREAD_NONE
  })
  assert.deepEqual(
    normalizeChatUnreadSnapshot({
      golive: { count: 3, hasUnread: true },
      whatsapp: { count: 0, hasUnread: false }
    }),
    {
      golive: { count: 3, hasUnread: true },
      whatsapp: { count: 0, hasUnread: false }
    }
  )
})

test('didChatUnreadIncrease detecta aumento e nunca toca no valor igual/menor', () => {
  assert.equal(didChatUnreadIncrease(CHAT_UNREAD_NONE, { count: 3, hasUnread: true }), true)
  assert.equal(didChatUnreadIncrease(CHAT_UNREAD_NONE, CHAT_UNREAD_NONE), false)
  assert.equal(didChatUnreadIncrease(null, { count: 3, hasUnread: true }), true)
  assert.equal(
    didChatUnreadIncrease({ count: 3, hasUnread: true }, { count: 4, hasUnread: true }),
    true
  )
  assert.equal(
    didChatUnreadIncrease({ count: 3, hasUnread: true }, { count: 3, hasUnread: true }),
    false
  )
  assert.equal(
    didChatUnreadIncrease({ count: 3, hasUnread: true }, { count: 2, hasUnread: true }),
    false
  )
  assert.equal(
    didChatUnreadIncrease({ count: 0, hasUnread: true }, { count: 0, hasUnread: true }),
    false
  )
  assert.equal(didChatUnreadIncrease({ count: 3, hasUnread: true }, CHAT_UNREAD_NONE), false)
})

test('shouldPlayChatNotification respeita som, aumento e aba ativa', () => {
  const base = { increased: true, soundEnabled: true, pageActive: false, partitionActive: false }
  assert.equal(shouldPlayChatNotification(base), true)
  assert.equal(shouldPlayChatNotification({ ...base, increased: false }), false)
  assert.equal(shouldPlayChatNotification({ ...base, soundEnabled: false }), false)
  assert.equal(
    shouldPlayChatNotification({ ...base, pageActive: true, partitionActive: true }),
    false
  )
  // Página ativa em OUTRA aba (ex.: Go Live) ainda toca para o WhatsApp.
  assert.equal(
    shouldPlayChatNotification({ ...base, pageActive: true, partitionActive: false }),
    true
  )
})

test('applyChatUnreadAriaLabel atualiza o rótulo e preserva o base sem não lidas', () => {
  const attrs = new Map()
  const element = { setAttribute: (name, value) => attrs.set(name, value) }
  applyChatUnreadAriaLabel(element, { count: 3, hasUnread: true }, 'Chat')
  assert.equal(attrs.get('aria-label'), 'Chat, 3 não lidas')
  applyChatUnreadAriaLabel(element, CHAT_UNREAD_NONE, 'Chat')
  assert.equal(attrs.get('aria-label'), 'Chat')
})

test('createChatUnreadBadge renderiza ponto, número, 9+ e esconde com página ativa', () => {
  const created = []
  const doc = {
    createElement: (tag) => {
      const element = {
        tag,
        hidden: false,
        textContent: '',
        className: '',
        attrs: new Map(),
        setAttribute(name, value) {
          this.attrs.set(name, value)
        },
        removeAttribute(name) {
          this.attrs.delete(name)
        }
      }
      created.push(element)
      return element
    }
  }
  const badge = createChatUnreadBadge({ doc, className: 'kolnd-chat-tab-badge' })
  assert.equal(badge.element.hidden, true)
  assert.equal(badge.element.attrs.get('aria-hidden'), 'true')

  badge.update({ count: 0, hasUnread: true })
  assert.equal(badge.element.hidden, false)
  assert.equal(badge.element.textContent, '•')
  assert.equal(badge.element.attrs.get('data-unread-kind'), 'dot')
  assert.equal(badge.element.className, 'kolnd-chat-tab-badge kolnd-chat-tab-badge--dot')

  badge.update({ count: 9, hasUnread: true })
  assert.equal(badge.element.textContent, '9')
  assert.equal(badge.element.className, 'kolnd-chat-tab-badge kolnd-chat-tab-badge--count')

  badge.update({ count: 12, hasUnread: true })
  assert.equal(badge.element.textContent, '9+')

  // Página ativa ignora o badge.
  assert.equal(badge.update({ count: 12, hasUnread: true }, { pageActive: true }), null)
  assert.equal(badge.element.hidden, true)
  assert.equal(badge.element.textContent, '')
})

test('som local usa o WAV do app e falha em silêncio', () => {
  assert.match(CHAT_NOTIFICATION_SOUND_SRC, /assets\/sounds\/chat-notification\.wav$/)

  const calls = []
  class FakeAudio {
    constructor(src) {
      calls.push(['new', src])
      this.src = src
      this.muted = false
      this.currentTime = 5
      this.volume = 1
    }
    play() {
      calls.push(['play', this.muted])
      return Promise.resolve()
    }
    pause() {
      calls.push(['pause'])
    }
  }
  const sound = createChatNotificationSound({
    win: { Audio: FakeAudio },
    src: CHAT_NOTIFICATION_SOUND_SRC,
    volume: 0.5
  })
  assert.equal(sound.getSrc(), CHAT_NOTIFICATION_SOUND_SRC)
  assert.equal(sound.play(), true)
  assert.equal(sound.getElement().volume, 0.5)
  assert.equal(sound.getElement().currentTime, 0)
  assert.equal(sound.prime(), true)
  assert.equal(sound.getElement().muted, false)
  sound.destroy()
  assert.equal(sound.getElement(), null)
  assert.deepEqual(calls[0], ['new', CHAT_NOTIFICATION_SOUND_SRC])

  // Sem Audio e sem doc: nunca lança, só devolve false.
  const silent = createChatNotificationSound({ win: {}, doc: null })
  assert.equal(silent.play(), false)
  assert.equal(silent.prime(), false)
  assert.doesNotThrow(() => silent.destroy())
})

test('constantes dos comandos e eventos batem com o backend Rust', () => {
  assert.equal(CHAT_UNREAD_MAX, 99)
  assert.equal(CHAT_UNREAD_EVENT, 'chat:unread')
  assert.equal(CHAT_WHATSAPP_UNREAD_EVENT, 'chat:whatsapp-unread')
  assert.deepEqual(
    { ...CHAT_PREFS_COMMANDS },
    { prefsGet: 'chat_prefs_get', unreadGet: 'chat_unread_get' }
  )
})

test('controlador atualiza estado, badge, som e ignora payload inválido', async () => {
  const listeners = new Map()
  let unlistenCalls = 0
  const listenEvent = (name, handler) => {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(handler)
    return () => {
      unlistenCalls += 1
    }
  }
  const emit = (name, payload) => {
    for (const handler of listeners.get(name) ?? []) handler({ payload })
  }
  const plays = []
  const sound = { play: () => plays.push('play'), prime: () => true, destroy: () => {} }
  const invokeCalls = []
  const invoke = async (command) => {
    invokeCalls.push(command)
    if (command === 'chat_unread_get') {
      return {
        success: true,
        data: {
          golive: { count: 0, hasUnread: false },
          whatsapp: { count: 0, hasUnread: false }
        }
      }
    }
    return { success: false }
  }
  const changes = []
  const controller = createChatUnreadController({
    win: {},
    doc: null,
    invoke,
    listenEvent,
    sound,
    onUnreadChange: (snapshot, meta) => changes.push({ snapshot, meta })
  })

  await controller.start()
  changes.length = 0
  assert.ok(invokeCalls.includes('chat_unread_get'))
  assert.equal(controller.getTabBadge('golive'), null)
  assert.equal(controller.getChatTabBadge(), null)

  // Primeira não lida (0 → 3) toca som e aparece o badge.
  emit(CHAT_UNREAD_EVENT, { count: 3, hasUnread: true })
  assert.equal(plays.length, 1)
  assert.deepEqual(controller.getUnread('persist:golive'), { count: 3, hasUnread: true })
  assert.deepEqual(controller.getTabBadge('golive'), { kind: 'count', text: '3' })
  assert.deepEqual(controller.getChatTabBadge(), { kind: 'count', text: '3' })
  assert.equal(controller.getChatTabAriaLabel(), 'Chat, 3 não lidas')
  assert.equal(changes.length, 1)
  assert.equal(changes[0].meta.increased, true)

  // Mesmo valor não toca som nem notifica.
  emit(CHAT_UNREAD_EVENT, { count: 3, hasUnread: true })
  assert.equal(plays.length, 1)
  assert.equal(changes.length, 1)

  // Payload inválido é ignorado.
  emit(CHAT_UNREAD_EVENT, { count: 'x', hasUnread: true })
  emit(CHAT_UNREAD_EVENT, { count: 120, hasUnread: true })
  emit(CHAT_WHATSAPP_UNREAD_EVENT, null)
  assert.deepEqual(controller.getUnread('golive'), { count: 3, hasUnread: true })

  // Aumento do WhatsApp toca som e badge próprio.
  emit(CHAT_WHATSAPP_UNREAD_EVENT, { count: 12, hasUnread: true })
  assert.equal(plays.length, 2)
  assert.deepEqual(controller.getTabBadge('whatsapp'), { kind: 'count', text: '9+' })

  // Ponto sem número.
  emit(CHAT_UNREAD_EVENT, { count: 0, hasUnread: true })
  assert.deepEqual(controller.getTabBadge('golive'), { kind: 'dot', text: '•' })

  // Navegar para o Chat zera e ignora o badge externo.
  controller.setPageActive(true)
  assert.deepEqual(controller.getUnread('golive'), CHAT_UNREAD_NONE)
  assert.deepEqual(controller.getUnread('whatsapp'), CHAT_UNREAD_NONE)
  assert.equal(controller.getChatTabBadge(), null)
  assert.equal(controller.getChatTabAriaLabel(), 'Chat')

  // Com a página ativa na aba Go Live, evento do Go Live não toca som;
  // evento do WhatsApp (outra aba) ainda toca.
  controller.setActivePartition('golive')
  emit(CHAT_UNREAD_EVENT, { count: 2, hasUnread: true })
  assert.equal(plays.length, 2)
  emit(CHAT_WHATSAPP_UNREAD_EVENT, { count: 1, hasUnread: true })
  assert.equal(plays.length, 3)
  // Badge interno ainda reflete o evento (aba do WhatsApp), mas o badge
  // externo continua ignorado enquanto a página Chat está ativa.
  assert.deepEqual(controller.getTabBadge('whatsapp'), { kind: 'count', text: '1' })
  assert.equal(controller.getChatTabBadge(), null)

  // Som desligado não toca.
  controller.setSoundEnabled(false)
  emit(CHAT_UNREAD_EVENT, { count: 5, hasUnread: true })
  assert.equal(plays.length, 3)

  // Ao sair da página, o badge externo volta a mostrar o contador.
  controller.setPageActive(false)
  assert.deepEqual(controller.getChatTabBadge(), { kind: 'count', text: '5' })

  controller.destroy()
  assert.equal(unlistenCalls, 2)
  assert.equal(controller.receive('golive', { count: 9, hasUnread: true }), null)
})

test('controlador aceita snapshot inicial vindo do backend sem tocar som', async () => {
  const plays = []
  const sound = { play: () => plays.push('play'), prime: () => true, destroy: () => {} }
  const controller = createChatUnreadController({
    win: {},
    doc: null,
    listenEvent: null,
    sound,
    invoke: async () => ({
      success: true,
      data: {
        golive: { count: 4, hasUnread: true },
        whatsapp: { count: 0, hasUnread: true }
      }
    })
  })
  await controller.start()
  assert.deepEqual(controller.getUnread('golive'), { count: 4, hasUnread: true })
  assert.deepEqual(controller.getUnread('whatsapp'), { count: 0, hasUnread: true })
  assert.equal(plays.length, 0)
  assert.deepEqual(controller.getChatTabBadge(), { kind: 'count', text: '4' })
})
