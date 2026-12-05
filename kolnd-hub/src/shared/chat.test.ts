import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildChatContextMenuModel,
  buildWhatsAppUserAgent,
  CHAT_ALLOWED_PERMISSIONS,
  CHAT_CONTEXT_MENU_MAX_LINK_BYTES,
  CHAT_DISPLAY_MAX_REQUEST_ID,
  CHAT_DISPLAY_MAX_SOURCES,
  CHAT_DISPLAY_REQUEST_TIMEOUT_MS,
  CHAT_DISPLAY_THUMBNAIL_HEIGHT,
  CHAT_DISPLAY_THUMBNAIL_WIDTH,
  CHAT_DOWNLOAD_DECISION_TIMEOUT_MS,
  CHAT_DOWNLOAD_MAX_BYTES,
  CHAT_DOWNLOAD_MAX_NAME_LENGTH,
  CHAT_HOST,
  CHAT_LAST_PATH_MAX_LENGTH,
  CHAT_LOGIN_HOSTS,
  CHAT_UNREAD_MAX,
  CHAT_URL,
  ChatDisplayRequestRegistry,
  chatUnreadAriaLabel,
  chatGuestKindForUrl,
  classifyChatNavigation,
  classifyWhatsAppNavigation,
  describeChatLoadError,
  didWhatsAppUnreadIncrease,
  formatChatDownloadSize,
  isChatDownloadUrl,
  isChatNavigationUrl,
  isChatPermissionAllowed,
  isChatRoomPath,
  isChatUrl,
  isCopyableChatLink,
  isWhatsAppDownloadUrl,
  isWhatsAppPermissionAllowed,
  isWhatsAppUrl,
  normalizeChatDisplaySources,
  normalizeChatLastPath,
  normalizeWhatsAppPrefs,
  parseChatUnread,
  redactChatUrl,
  resolveChatPopup,
  resolveWhatsAppPopup,
  runChatDownloadFlow,
  sanitizeChatDownloadName,
  shouldConfirmChatExit,
  shouldPlayWhatsAppNotification,
  validateChatDisplayResponse,
  validateChatDownload,
  validateWhatsAppDownload,
  WHATSAPP_ALLOWED_PERMISSIONS,
  WHATSAPP_HOST,
  WHATSAPP_PARTITION,
  WHATSAPP_PREFS_DEFAULT,
  WHATSAPP_UA_FALLBACK_CHROME_MAJOR,
  WHATSAPP_URL
} from './chat'

// URL real do fluxo de login (observada no log do app em 26/11/2026).
const OAUTH_START =
  'https://apigolive.nemtudo.me/auth/oauth/discord/start?returnTo=https%3A%2F%2Fgolive.nemtudo.me%2F'
const DISCORD_AUTHORIZE =
  'https://discord.com/oauth2/authorize?client_id=1&redirect_uri=https%3A%2F%2Fapigolive.nemtudo.me%2Fauth%2Foauth%2Fdiscord%2Fcallback&response_type=code&scope=identify'

describe('isChatUrl', () => {
  it('aceita a URL base e a mesma URL com path/query', () => {
    expect(CHAT_URL).toBe('https://golive.nemtudo.me/groups')
    expect(isChatUrl(CHAT_URL)).toBe(true)
    expect(isChatUrl('https://golive.nemtudo.me')).toBe(true)
    expect(isChatUrl('https://golive.nemtudo.me/groups/123?tab=voz#sala')).toBe(true)
  })

  it('aceita o host em maiúsculas (URL normaliza)', () => {
    expect(isChatUrl('HTTPS://GOLIVE.NEMTUDO.ME/groups')).toBe(true)
  })

  it('rejeita http, subdomínio, host parecido e porta alternativa', () => {
    expect(isChatUrl('http://golive.nemtudo.me/groups')).toBe(false)
    expect(isChatUrl('https://app.golive.nemtudo.me/groups')).toBe(false)
    expect(isChatUrl('https://golive.nemtudo.me.evil.com/groups')).toBe(false)
    expect(isChatUrl('https://evil.golive.nemtudo.me/groups')).toBe(false)
    expect(isChatUrl('https://golive.nemtudo.me:8443/groups')).toBe(false)
  })

  it('rejeita esquemas perigosos, vazio e lixo', () => {
    expect(isChatUrl('javascript:alert(1)')).toBe(false)
    expect(isChatUrl('data:text/html,<h1>x</h1>')).toBe(false)
    expect(isChatUrl('file:///C:/Windows/System32/calc.exe')).toBe(false)
    expect(isChatUrl('')).toBe(false)
    expect(isChatUrl('   ')).toBe(false)
    expect(isChatUrl('não é uma url')).toBe(false)
  })

  it('não confunde a API/oauth nem o Discord com a origem do site', () => {
    expect(isChatUrl(OAUTH_START)).toBe(false)
    expect(isChatUrl(DISCORD_AUTHORIZE)).toBe(false)
    expect(CHAT_HOST).toBe('golive.nemtudo.me')
  })
})

describe('normalizeChatLastPath', () => {
  it('devolve só o pathname de URL/relativo do site', () => {
    expect(normalizeChatLastPath(CHAT_URL)).toBe('/groups')
    expect(normalizeChatLastPath('https://golive.nemtudo.me/rooms/abc')).toBe('/rooms/abc')
    expect(normalizeChatLastPath('/rooms/abc')).toBe('/rooms/abc')
    expect(normalizeChatLastPath('rooms/abc')).toBe('/rooms/abc')
    expect(normalizeChatLastPath('  https://golive.nemtudo.me/rooms/abc/  ')).toBe('/rooms/abc/')
  })

  it('remove query/hash (token, convite e state nunca vão para o disco)', () => {
    expect(normalizeChatLastPath('https://golive.nemtudo.me/rooms/abc?token=segredo#topo')).toBe(
      '/rooms/abc'
    )
    expect(normalizeChatLastPath('/rooms/abc?convite=123#topo')).toBe('/rooms/abc')
    expect(normalizeChatLastPath('https://golive.nemtudo.me/groups?x=1#y')).toBe('/groups')
  })

  it('rejeita host errado, http, subdomínio, porta alternativa e esquemas', () => {
    expect(normalizeChatLastPath('https://example.com/rooms/abc')).toBe('')
    expect(normalizeChatLastPath('https://app.golive.nemtudo.me/rooms/abc')).toBe('')
    expect(normalizeChatLastPath('https://golive.nemtudo.me.evil.com/rooms/abc')).toBe('')
    expect(normalizeChatLastPath('http://golive.nemtudo.me/rooms/abc')).toBe('')
    expect(normalizeChatLastPath('https://golive.nemtudo.me:8443/rooms/abc')).toBe('')
    expect(normalizeChatLastPath('javascript:alert(1)')).toBe('')
    expect(normalizeChatLastPath('data:text/html,<h1>x</h1>')).toBe('')
    expect(normalizeChatLastPath('//evil.com/rooms/abc')).toBe('')
  })

  it('rejeita vazio, raiz e caminho acima de 300 caracteres', () => {
    for (const value of [
      '',
      '   ',
      '/',
      'https://golive.nemtudo.me',
      'https://golive.nemtudo.me?x=1',
      'https://golive.nemtudo.me#y'
    ]) {
      expect(normalizeChatLastPath(value), JSON.stringify(value)).toBe('')
    }

    const prefix = '/rooms/'
    const atLimit = `${prefix}${'a'.repeat(CHAT_LAST_PATH_MAX_LENGTH - prefix.length)}`
    expect(atLimit).toHaveLength(CHAT_LAST_PATH_MAX_LENGTH)
    expect(normalizeChatLastPath(atLimit)).toBe(atLimit)
    expect(normalizeChatLastPath(`${atLimit}a`)).toBe('')
  })

  it('rejeita fluxos de login/OAuth/convite como último caminho', () => {
    for (const pathname of [
      '/oauth',
      '/oauth/abc',
      '/oauth2',
      '/oauth2/authorize',
      '/auth',
      '/auth/oauth/discord/start',
      '/callback',
      '/login',
      '/logout',
      '/invite',
      '/invite/abc',
      '/LOGIN'
    ]) {
      expect(normalizeChatLastPath(pathname), pathname).toBe('')
    }
  })

  it('tolera só string e devolve vazio para qualquer outro tipo', () => {
    for (const value of [null, undefined, 42, { path: '/rooms/abc' }, ['/rooms/abc']]) {
      expect(normalizeChatLastPath(value)).toBe('')
    }
  })
})

describe('isChatPermissionAllowed', () => {
  it('expõe exatamente as permissões usadas pelo site, incluindo notifications', () => {
    expect([...CHAT_ALLOWED_PERMISSIONS].sort()).toEqual(
      [
        'clipboard-sanitized-write',
        'display-capture',
        'fullscreen',
        'media',
        'notifications'
      ].sort()
    )
  })

  it('concede cada permissão da allowlist só para a origem exata do Go Live', () => {
    for (const permission of CHAT_ALLOWED_PERMISSIONS) {
      expect(isChatPermissionAllowed(permission, 'https://golive.nemtudo.me'), permission).toBe(
        true
      )
      expect(isChatPermissionAllowed(permission, 'https://golive.nemtudo.me/'), permission).toBe(
        true
      )
      expect(
        isChatPermissionAllowed(permission, 'https://golive.nemtudo.me/groups'),
        permission
      ).toBe(true)
    }
  })

  it('nega notifications para login, Discord, outros hosts e origem ausente', () => {
    expect(isChatPermissionAllowed('notifications', 'https://apigolive.nemtudo.me')).toBe(false)
    expect(isChatPermissionAllowed('notifications', 'https://discord.com')).toBe(false)
    expect(
      isChatPermissionAllowed('notifications', 'https://discord.com/oauth2/authorize?client_id=1')
    ).toBe(false)
    expect(isChatPermissionAllowed('notifications', 'https://example.com')).toBe(false)
    expect(isChatPermissionAllowed('notifications', 'http://golive.nemtudo.me')).toBe(false)
    expect(isChatPermissionAllowed('notifications', 'https://app.golive.nemtudo.me')).toBe(false)
    expect(isChatPermissionAllowed('notifications', 'https://golive.nemtudo.me.evil.com')).toBe(
      false
    )
    expect(isChatPermissionAllowed('notifications', undefined)).toBe(false)
    expect(isChatPermissionAllowed('notifications', null)).toBe(false)
    expect(isChatPermissionAllowed('notifications', '')).toBe(false)
  })

  it('nega TODAS as permissões da allowlist em login, Discord, outros hosts e origem ausente', () => {
    const deniedOrigins: Array<string | null | undefined> = [
      'https://apigolive.nemtudo.me',
      'https://apigolive.nemtudo.me/auth/oauth/discord/start',
      'https://discord.com',
      'https://discord.com/oauth2/authorize?client_id=1',
      'https://example.com',
      'http://golive.nemtudo.me',
      'https://app.golive.nemtudo.me',
      'https://golive.nemtudo.me.evil.com',
      'https://evil.golive.nemtudo.me',
      'https://golive.nemtudo.me:8443',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'file:///C:/Windows/System32/calc.exe',
      undefined,
      null,
      ''
    ]

    for (const permission of CHAT_ALLOWED_PERMISSIONS) {
      for (const origin of deniedOrigins) {
        expect(
          isChatPermissionAllowed(permission, origin),
          `${permission} @ ${String(origin)}`
        ).toBe(false)
      }
    }
  })

  it('nega permissões fora da allowlist mesmo na origem do site', () => {
    for (const permission of ['geolocation', 'camera', 'microphone', 'openExternal', '']) {
      expect(isChatPermissionAllowed(permission, 'https://golive.nemtudo.me'), permission).toBe(
        false
      )
    }
  })
})

describe('parseChatUnread', () => {
  it('lê (N) e [N] no início do título', () => {
    expect(parseChatUnread('(3) Grupos | Go Live')).toEqual({ count: 3, hasUnread: true })
    expect(parseChatUnread('[12] Grupos | Go Live')).toEqual({ count: 12, hasUnread: true })
    expect(parseChatUnread('(7)Sala | Go Live')).toEqual({ count: 7, hasUnread: true })
    expect(parseChatUnread('(99+) Grupos | Go Live')).toEqual({ count: 99, hasUnread: true })
  })

  it('marca bullet no início como não lida sem número', () => {
    expect(parseChatUnread('• Grupos | Go Live')).toEqual({ count: 0, hasUnread: true })
    expect(parseChatUnread('* Grupos | Go Live')).toEqual({ count: 0, hasUnread: true })
    expect(parseChatUnread('● Sala | Go Live')).toEqual({ count: 0, hasUnread: true })
  })

  it('lê “N mensagens” e “nova mensagem”', () => {
    expect(parseChatUnread('3 mensagens | Go Live')).toEqual({ count: 3, hasUnread: true })
    expect(parseChatUnread('1 mensagem | Go Live')).toEqual({ count: 1, hasUnread: true })
    expect(parseChatUnread('Go Live — nova mensagem')).toEqual({ count: 0, hasUnread: true })
    expect(parseChatUnread('Go Live — novas mensagens')).toEqual({ count: 0, hasUnread: true })
  })

  it('limita a contagem a 99', () => {
    expect(parseChatUnread('(150) Grupos | Go Live')).toEqual({
      count: CHAT_UNREAD_MAX,
      hasUnread: true
    })
    expect(CHAT_UNREAD_MAX).toBe(99)
  })

  it('não confunde títulos comuns com não lidas', () => {
    for (const title of [
      'Grupos | Go Live',
      'Sala 3 | Go Live',
      'Go Live',
      '',
      '   ',
      'mensagens',
      '(0) Grupos | Go Live',
      '[0] Grupos | Go Live'
    ]) {
      expect(parseChatUnread(title), title).toEqual({ count: 0, hasUnread: false })
    }
  })

  it('tolera valores que não são string', () => {
    for (const title of [null, undefined, 3, { count: 3 }, ['(3)']]) {
      expect(parseChatUnread(title)).toEqual({ count: 0, hasUnread: false })
    }
  })
})

describe('chatUnreadAriaLabel', () => {
  it('não rotula nada quando não há não lidas', () => {
    expect(chatUnreadAriaLabel({ count: 0, hasUnread: false })).toBeUndefined()
  })

  it('usa plural/singular para contagem e rótulo genérico para indicador sem número', () => {
    expect(chatUnreadAriaLabel({ count: 3, hasUnread: true })).toBe('Chat, 3 não lidas')
    expect(chatUnreadAriaLabel({ count: 1, hasUnread: true })).toBe('Chat, 1 não lida')
    expect(chatUnreadAriaLabel({ count: 0, hasUnread: true })).toBe('Chat, mensagens não lidas')
  })
})

describe('isChatNavigationUrl', () => {
  it('aceita o site e os hosts do login (https)', () => {
    expect(isChatNavigationUrl(CHAT_URL)).toBe(true)
    expect(isChatNavigationUrl(OAUTH_START)).toBe(true)
    expect(isChatNavigationUrl(DISCORD_AUTHORIZE)).toBe(true)
    expect(isChatNavigationUrl('https://discord.com/login?redirect_to=%2Foauth2%2Fauthorize')).toBe(
      true
    )
    expect(CHAT_LOGIN_HOSTS).toEqual(['apigolive.nemtudo.me', 'discord.com'])
  })

  it('rejeita http, subdomínio, host parecido e porta alternativa', () => {
    expect(isChatNavigationUrl('http://apigolive.nemtudo.me/auth')).toBe(false)
    expect(isChatNavigationUrl('https://evil.discord.com/oauth2/authorize')).toBe(false)
    expect(isChatNavigationUrl('https://discord.com.evil.com/oauth2/authorize')).toBe(false)
    expect(isChatNavigationUrl('https://apigolive.nemtudo.me:8443/auth')).toBe(false)
    expect(isChatNavigationUrl('https://golive.nemtudo.me.evil.com/')).toBe(false)
  })
})

describe('classifyChatNavigation', () => {
  it('permite o site e o fluxo de login do Discord dentro do guest', () => {
    expect(classifyChatNavigation(CHAT_URL)).toBe('allow')
    expect(classifyChatNavigation('https://golive.nemtudo.me/sala')).toBe('allow')
    expect(classifyChatNavigation(OAUTH_START)).toBe('allow')
    expect(classifyChatNavigation(DISCORD_AUTHORIZE)).toBe('allow')
  })

  it('manda http/https/mailto de outro host para o navegador', () => {
    expect(classifyChatNavigation('https://discord.gg/nemtudo')).toBe('external')
    expect(classifyChatNavigation('http://example.com')).toBe('external')
    expect(classifyChatNavigation('mailto:contato@nemtudo.me')).toBe('external')
    expect(classifyChatNavigation('http://golive.nemtudo.me/groups')).toBe('external')
    expect(classifyChatNavigation('https://evil.discord.com/oauth2/authorize')).toBe('external')
  })

  it('bloqueia esquemas perigosos e entradas inválidas', () => {
    expect(classifyChatNavigation('javascript:alert(1)')).toBe('block')
    expect(classifyChatNavigation('data:text/html,<h1>x</h1>')).toBe('block')
    expect(classifyChatNavigation('file:///C:/Windows')).toBe('block')
    expect(classifyChatNavigation('')).toBe('block')
    expect(classifyChatNavigation('lixo')).toBe('block')
  })
})

describe('isChatRoomPath', () => {
  it('aceita salas de voz/vídeo com id', () => {
    expect(isChatRoomPath('/rooms/kolnd-e2e')).toBe(true)
    expect(isChatRoomPath('/room/abc')).toBe(true)
    expect(isChatRoomPath('/watch/123')).toBe(true)
    expect(isChatRoomPath('/stream/xyz')).toBe(true)
    expect(isChatRoomPath('/cam/42')).toBe(true)
    // Subcaminho dentro da sala continua sendo a mesma chamada.
    expect(isChatRoomPath('/rooms/abc/chat')).toBe(true)
  })

  it('não confunde listagens com sala', () => {
    expect(isChatRoomPath('/rooms')).toBe(false)
    expect(isChatRoomPath('/rooms/')).toBe(false)
    expect(isChatRoomPath('/room')).toBe(false)
    expect(isChatRoomPath('/watch')).toBe(false)
    expect(isChatRoomPath('/stream')).toBe(false)
    expect(isChatRoomPath('/cam')).toBe(false)
    expect(isChatRoomPath('/groups')).toBe(false)
    expect(isChatRoomPath('/groups/rooms')).toBe(false)
    expect(isChatRoomPath('/groups/rooms/abc')).toBe(false)
  })

  it('rejeita vazio, raiz, lixo, caminho relativo e traversal', () => {
    expect(isChatRoomPath('')).toBe(false)
    expect(isChatRoomPath('/')).toBe(false)
    expect(isChatRoomPath('   ')).toBe(false)
    expect(isChatRoomPath('rooms/abc')).toBe(false)
    expect(isChatRoomPath('não é um caminho')).toBe(false)
    expect(isChatRoomPath('/%2e%2e')).toBe(false)
    expect(isChatRoomPath('/%2e%2e/rooms/abc')).toBe(false)
    expect(isChatRoomPath('/rooms/..')).toBe(false)
    expect(isChatRoomPath('/rooms/.')).toBe(false)
  })

  it('ignora query/hash e diferenças inofensivas de barra', () => {
    expect(isChatRoomPath('/rooms/abc?convite=1#topo')).toBe(true)
    // `/rooms//` não tem id: continua listagem.
    expect(isChatRoomPath('/rooms//')).toBe(false)
  })
})

describe('shouldConfirmChatExit', () => {
  it('confirma em sala mesmo sem mídia audível', () => {
    expect(
      shouldConfirmChatExit({ pathname: '/rooms/kolnd-e2e', mediaActive: false, dismissed: false })
    ).toBe(true)
  })

  it('confirma quando há mídia ativa mesmo fora de sala', () => {
    expect(
      shouldConfirmChatExit({ pathname: '/groups', mediaActive: true, dismissed: false })
    ).toBe(true)
  })

  it('não confirma em listagem sem mídia', () => {
    expect(
      shouldConfirmChatExit({ pathname: '/groups', mediaActive: false, dismissed: false })
    ).toBe(false)
    expect(
      shouldConfirmChatExit({ pathname: '/rooms', mediaActive: false, dismissed: false })
    ).toBe(false)
  })

  it('"Não perguntar nesta sessão" desliga a confirmação em qualquer caso', () => {
    expect(
      shouldConfirmChatExit({ pathname: '/rooms/kolnd-e2e', mediaActive: true, dismissed: true })
    ).toBe(false)
    expect(shouldConfirmChatExit({ pathname: '/groups', mediaActive: true, dismissed: true })).toBe(
      false
    )
  })
})

describe('resolveChatPopup', () => {
  it('navega o próprio guest para o site e para o login/OAuth', () => {
    expect(resolveChatPopup(CHAT_URL)).toBe('guest')
    expect(resolveChatPopup(`${CHAT_URL}/rooms`)).toBe('guest')
    expect(resolveChatPopup('https://golive.nemtudo.me/sala?convite=abc#topo')).toBe('guest')
    expect(resolveChatPopup(OAUTH_START)).toBe('guest')
    expect(resolveChatPopup(DISCORD_AUTHORIZE)).toBe('guest')
    expect(resolveChatPopup('https://discord.com/login')).toBe('guest')
  })

  it('manda para o navegador só http/https/mailto de fora da allowlist', () => {
    expect(resolveChatPopup('https://example.com/kolnd-e2e')).toBe('external')
    expect(resolveChatPopup('https://discord.gg/nemtudo')).toBe('external')
    expect(resolveChatPopup('mailto:contato@nemtudo.me')).toBe('external')
    // Host interno em http não entra na allowlist https; vira link externo.
    expect(resolveChatPopup('http://golive.nemtudo.me/groups')).toBe('external')
    expect(resolveChatPopup('http://discord.com/oauth2/authorize')).toBe('external')
  })

  it('bloqueia esquemas perigosos, vazio e about:blank', () => {
    expect(resolveChatPopup('javascript:alert(1)')).toBe('block')
    expect(resolveChatPopup('data:text/html,<h1>x</h1>')).toBe('block')
    expect(resolveChatPopup('file:///C:/Windows')).toBe('block')
    expect(resolveChatPopup('')).toBe('block')
    expect(resolveChatPopup('about:blank')).toBe('block')
    expect(resolveChatPopup('lixo')).toBe('block')
  })
})

describe('isCopyableChatLink', () => {
  it('aceita links internos e externos http/https/mailto', () => {
    expect(isCopyableChatLink(CHAT_URL)).toBe(true)
    expect(isCopyableChatLink('https://golive.nemtudo.me/rooms/abc?convite=1#topo')).toBe(true)
    expect(isCopyableChatLink(OAUTH_START)).toBe(true)
    expect(isCopyableChatLink(DISCORD_AUTHORIZE)).toBe(true)
    expect(isCopyableChatLink('https://example.com/kolnd-e2e')).toBe(true)
    expect(isCopyableChatLink('http://example.com/kolnd-e2e')).toBe(true)
    expect(isCopyableChatLink('mailto:contato@nemtudo.me')).toBe(true)
  })

  it('recusa esquemas perigosos, vazio, lixo e tipos não string', () => {
    for (const raw of [
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'file:///C:/Windows',
      '',
      '   ',
      'não é uma url'
    ]) {
      expect(isCopyableChatLink(raw), JSON.stringify(raw)).toBe(false)
    }
  })

  it('limita a 4 KB em bytes (não em caracteres)', () => {
    const prefix = 'https://example.com/'
    const atLimit = `${prefix}${'a'.repeat(CHAT_CONTEXT_MENU_MAX_LINK_BYTES - prefix.length)}`
    expect(new TextEncoder().encode(atLimit).length).toBe(CHAT_CONTEXT_MENU_MAX_LINK_BYTES)
    expect(isCopyableChatLink(atLimit)).toBe(true)
    expect(isCopyableChatLink(`${atLimit}a`)).toBe(false)

    // Cada `é` ocupa 2 bytes em UTF-8: 2.049 caracteres já passam de 4 KB.
    const unicode = `${prefix}${'é'.repeat(
      Math.ceil((CHAT_CONTEXT_MENU_MAX_LINK_BYTES - prefix.length) / 2) + 1
    )}`
    expect(new TextEncoder().encode(unicode).length).toBeGreaterThan(
      CHAT_CONTEXT_MENU_MAX_LINK_BYTES
    )
    expect(isCopyableChatLink(unicode)).toBe(false)
  })
})

describe('buildChatContextMenuModel', () => {
  const ids = (items: ReturnType<typeof buildChatContextMenuModel>) => items.map((item) => item.id)
  const labels = (items: ReturnType<typeof buildChatContextMenuModel>) =>
    items.map((item) => item.label)

  it('não oferece Colar em página não editável e oferece só quando editável e canPaste', () => {
    expect(ids(buildChatContextMenuModel({ isEditable: false }))).not.toContain('paste')
    expect(
      ids(buildChatContextMenuModel({ isEditable: true, editFlags: { canPaste: true } }))
    ).toContain('paste')
    expect(
      ids(buildChatContextMenuModel({ isEditable: true, editFlags: { canPaste: false } }))
    ).not.toContain('paste')
  })

  it('oferece Copiar só com seleção e canCopy', () => {
    expect(ids(buildChatContextMenuModel({ selectionText: '' }))).not.toContain('copy')
    expect(ids(buildChatContextMenuModel({ selectionText: 'texto' }))).toContain('copy')
    expect(
      ids(
        buildChatContextMenuModel({
          selectionText: 'texto',
          editFlags: { canCopy: false }
        })
      )
    ).not.toContain('copy')
  })

  it('oferece Selecionar tudo por padrão e respeita canSelectAll', () => {
    expect(ids(buildChatContextMenuModel({}))).toEqual(['selectAll'])
    expect(ids(buildChatContextMenuModel({ editFlags: { canSelectAll: false } }))).not.toContain(
      'selectAll'
    )
  })

  it('link externo oferece Copiar link e Abrir link no navegador', () => {
    const items = buildChatContextMenuModel({ linkURL: 'https://example.com/kolnd-e2e' })
    expect(ids(items)).toContain('copyLink')
    expect(ids(items)).toContain('openLink')
    expect(labels(items)).toContain('Abrir link no navegador')
  })

  it('link do site/login (allow) oferece Copiar link, mas nunca Abrir link no navegador', () => {
    for (const linkURL of [
      CHAT_URL,
      'https://golive.nemtudo.me/rooms/kolnd-e2e',
      'https://discord.com/oauth2/authorize?client_id=1'
    ]) {
      const items = buildChatContextMenuModel({ linkURL })
      expect(ids(items), linkURL).toContain('copyLink')
      expect(ids(items), linkURL).not.toContain('openLink')
    }
  })

  it('não oferece nada de link para javascript:, data:, vazio ou inválido', () => {
    for (const linkURL of [
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'file:///C:/Windows',
      '',
      'não é uma url'
    ]) {
      const items = buildChatContextMenuModel({ linkURL })
      expect(ids(items), linkURL).not.toContain('copyLink')
      expect(ids(items), linkURL).not.toContain('openLink')
    }
  })

  it('limita o link a 4 KB e não oferece copiar nem abrir acima do limite', () => {
    const tooLong = `https://example.com/${'a'.repeat(CHAT_CONTEXT_MENU_MAX_LINK_BYTES)}`
    const items = buildChatContextMenuModel({ linkURL: tooLong })
    expect(ids(items)).not.toContain('copyLink')
    expect(ids(items)).not.toContain('openLink')
  })

  it('palavra errada oferece no máximo 4 sugestões e Adicionar ao dicionário', () => {
    const items = buildChatContextMenuModel({
      misspelledWord: 'ortografia',
      dictionarySuggestions: ['ortografia', 'ortográfica', 'ortografar', 'ortografado', 'extra']
    })
    const spelling = items.filter((item) => item.id.startsWith('spelling:'))
    expect(spelling).toHaveLength(4)
    expect(spelling.map((item) => item.label)).toEqual([
      'ortografia',
      'ortográfica',
      'ortografar',
      'ortografado'
    ])
    expect(ids(items)).toContain('addToDictionary')
  })

  it('sem misspelledWord não mostra sugestões nem Adicionar ao dicionário', () => {
    const items = buildChatContextMenuModel({
      dictionarySuggestions: ['ortografia']
    })
    expect(items.some((item) => item.id.startsWith('spelling:'))).toBe(false)
    expect(ids(items)).not.toContain('addToDictionary')
  })

  it('Inspecionar elemento só aparece quando a opção é permitida', () => {
    expect(ids(buildChatContextMenuModel({}))).not.toContain('inspectElement')
    expect(ids(buildChatContextMenuModel({}, { allowInspectElement: true }))).toContain(
      'inspectElement'
    )
  })

  it('todos os itens retornados estão habilitados e não expõem ações perigosas', () => {
    const items = buildChatContextMenuModel(
      {
        isEditable: true,
        selectionText: 'texto',
        linkURL: 'https://example.com/kolnd-e2e',
        misspelledWord: 'errada',
        dictionarySuggestions: ['errada'],
        editFlags: { canCopy: true, canPaste: true, canSelectAll: true }
      },
      { allowInspectElement: true }
    )
    expect(items.every((item) => item.enabled)).toBe(true)
    const safeIds = new Set([
      'copy',
      'paste',
      'selectAll',
      'copyLink',
      'openLink',
      'addToDictionary',
      'inspectElement'
    ])
    for (const item of items) {
      expect(
        safeIds.has(item.id) || item.id.startsWith('spelling:'),
        `ação inesperada: ${item.id}`
      ).toBe(true)
    }
    expect(labels(items)).not.toContain('Baixar arquivo')
    expect(labels(items)).not.toContain('Salvar imagem')
    expect(labels(items)).not.toContain('Executar')
  })
})

describe('redactChatUrl', () => {
  it('devolve só origem + caminho de uma sala, sem query/hash', () => {
    // Critério da task 13: token na query e hash nunca chegam ao log.
    expect(redactChatUrl('https://golive.nemtudo.me/sala?token=abc#x')).toBe(
      'https://golive.nemtudo.me/sala'
    )
  })

  it('remove query e hash de URL do site (convite/token não vazam)', () => {
    expect(
      redactChatUrl('https://golive.nemtudo.me/groups/sala-1?convite=abc123&token=segredo#topo')
    ).toBe('https://golive.nemtudo.me/groups/sala-1')
    expect(redactChatUrl('https://golive.nemtudo.me/groups?x=1#y')).toBe(
      'https://golive.nemtudo.me/groups'
    )
  })

  it('remove o state do OAuth do Discord e credenciais embutidas', () => {
    expect(redactChatUrl(DISCORD_AUTHORIZE)).toBe('https://discord.com/oauth2/authorize')
    expect(redactChatUrl(OAUTH_START)).toBe('https://apigolive.nemtudo.me/auth/oauth/discord/start')
    expect(redactChatUrl('https://usuario:senha@golive.nemtudo.me/groups?token=x')).toBe(
      'https://golive.nemtudo.me/groups'
    )
  })

  it('devolve origem + path quando não há query/hash', () => {
    expect(redactChatUrl(CHAT_URL)).toBe('https://golive.nemtudo.me/groups')
    expect(redactChatUrl('https://golive.nemtudo.me')).toBe('https://golive.nemtudo.me/')
  })

  it('não inventa esquema para protocolos que não são http/https', () => {
    // `mailto:` não é uma URL de navegação; loga só o endereço, sem prefixo falso.
    expect(redactChatUrl('mailto:contato@nemtudo.me')).toBe('contato@nemtudo.me')
  })

  it('nunca deixa query/hash na saída para uma tabela de entradas adversariais', () => {
    const inputs = [
      'https://golive.nemtudo.me/sala?token=abc#x',
      'https://golive.nemtudo.me/groups?convite=1#topo',
      OAUTH_START,
      DISCORD_AUTHORIZE,
      'http://example.com/a?b=c#d'
    ]
    for (const input of inputs) {
      const redacted = redactChatUrl(input)
      expect(redacted, input).not.toContain('?')
      expect(redacted, input).not.toContain('#')
      expect(redacted, input).not.toContain('token')
      expect(redacted, input).not.toContain('convite')
    }
  })

  it('limita o tamanho a ~200 caracteres', () => {
    const long = `https://golive.nemtudo.me/groups/${'a'.repeat(500)}?token=segredo`
    const redacted = redactChatUrl(long)
    expect(redacted.length).toBeLessThanOrEqual(200)
    expect(redacted.endsWith('…')).toBe(true)
    expect(redacted).not.toContain('segredo')
  })

  it('usa marcador para entrada inválida ou vazia', () => {
    expect(redactChatUrl('')).toBe('<url inválida>')
    expect(redactChatUrl('não é uma url')).toBe('<url inválida>')
  })
})

describe('sanitizeChatDownloadName', () => {
  it('usa só o último segmento e bloqueia path traversal', () => {
    expect(sanitizeChatDownloadName('../evil.exe')).toBe('evil.exe')
    expect(sanitizeChatDownloadName('..\\evil.exe')).toBe('evil.exe')
    expect(sanitizeChatDownloadName('C:\\x\\y')).toBe('y')
    expect(sanitizeChatDownloadName('/tmp/relatorio.pdf')).toBe('relatorio.pdf')
    expect(sanitizeChatDownloadName('pasta/sub/pasta.zip')).toBe('pasta.zip')
  })

  it('recusa nomes vazios, só pontos ou só caracteres proibidos', () => {
    for (const name of ['', '   ', '.', '..', '/', '\\', '///', '...', '<>:"|?*']) {
      expect(sanitizeChatDownloadName(name), JSON.stringify(name)).toBeNull()
    }
  })

  it('remove caracteres de controle e proibidos no Windows', () => {
    expect(sanitizeChatDownloadName('re\u0000la\u001ftório?.pdf')).toBe('relatório.pdf')
    expect(sanitizeChatDownloadName('a<b>c:d"e|f?g*h.txt')).toBe('abcdefgh.txt')
  })

  it('bloqueia nomes reservados do Windows com ou sem extensão', () => {
    for (const name of [
      'CON',
      'con',
      'CON.txt',
      'con.tar.gz',
      'PRN.log',
      'AUX',
      'NUL.txt',
      'COM1',
      'com9.txt',
      'LPT1.doc',
      'lpt9'
    ]) {
      expect(sanitizeChatDownloadName(name), name).toBeNull()
    }
    // Fora da faixa reservada e prefixos parecidos continuam válidos.
    expect(sanitizeChatDownloadName('COM10.txt')).toBe('COM10.txt')
    expect(sanitizeChatDownloadName('CONTRATO.pdf')).toBe('CONTRATO.pdf')
    expect(sanitizeChatDownloadName('console.log')).toBe('console.log')
  })

  it('remove espaços e pontos no fim', () => {
    expect(sanitizeChatDownloadName('relatorio.pdf. . ')).toBe('relatorio.pdf')
    expect(sanitizeChatDownloadName('pasta . ')).toBe('pasta')
    // Depois de limpar, um nome que vira reservado também é recusado.
    expect(sanitizeChatDownloadName('CON.')).toBeNull()
  })

  it('limita a 120 caracteres preservando a extensão', () => {
    const longName = `${'a'.repeat(300)}.pdf`
    const sanitized = sanitizeChatDownloadName(longName)
    expect(sanitized).not.toBeNull()
    expect(sanitized!.length).toBe(CHAT_DOWNLOAD_MAX_NAME_LENGTH)
    expect(sanitized!.endsWith('.pdf')).toBe(true)
    expect(sanitized!.startsWith('aaa')).toBe(true)
  })

  it('preserva unicode e nomes normais', () => {
    expect(sanitizeChatDownloadName('relatório-ção 2026.pdf')).toBe('relatório-ção 2026.pdf')
    expect(sanitizeChatDownloadName('foto 🎮.png')).toBe('foto 🎮.png')
    expect(sanitizeChatDownloadName('arquivo.zip')).toBe('arquivo.zip')
  })

  it('devolve null para entrada que não é string', () => {
    for (const value of [null, undefined, 42, {}, ['x']]) {
      expect(sanitizeChatDownloadName(value)).toBeNull()
    }
  })
})

describe('isChatDownloadUrl', () => {
  it('aceita só http e https', () => {
    expect(isChatDownloadUrl('https://cdn.exemplo.com/arquivo.zip')).toBe(true)
    expect(isChatDownloadUrl('http://exemplo.com/arquivo.zip')).toBe(true)
  })

  it('recusa blob, data, file, mailto, javascript e lixo', () => {
    for (const url of [
      'blob:https://golive.nemtudo.me/abc',
      'data:application/octet-stream;base64,AAAA',
      'file:///C:/Windows/System32/calc.exe',
      'mailto:contato@nemtudo.me',
      'javascript:alert(1)',
      '',
      'lixo'
    ]) {
      expect(isChatDownloadUrl(url), url).toBe(false)
    }
  })
})

describe('validateChatDownload', () => {
  it('aceita http/https e devolve o nome sanitizado', () => {
    expect(
      validateChatDownload({
        url: 'https://cdn.exemplo.com/arquivo',
        name: '../relatório?.pdf',
        totalBytes: 1024
      })
    ).toEqual({ ok: true, name: 'relatório.pdf', totalBytes: 1024 })
  })

  it('aceita tamanho desconhecido (-1), mas recusa outros negativos e não finitos', () => {
    expect(validateChatDownload({ url: 'https://x.com/a', name: 'a.zip', totalBytes: -1 })).toEqual(
      { ok: true, name: 'a.zip', totalBytes: -1 }
    )

    for (const totalBytes of [-2, Number.NaN, Number.POSITIVE_INFINITY, '10', null]) {
      expect(
        validateChatDownload({ url: 'https://x.com/a', name: 'a.zip', totalBytes }),
        String(totalBytes)
      ).toEqual({ ok: false, reason: 'size' })
    }
  })

  it('recusa acima de 200 MB e aceita exatamente o limite', () => {
    expect(CHAT_DOWNLOAD_MAX_BYTES).toBe(200 * 1024 * 1024)
    expect(
      validateChatDownload({
        url: 'https://x.com/a',
        name: 'a.zip',
        totalBytes: CHAT_DOWNLOAD_MAX_BYTES
      }).ok
    ).toBe(true)
    expect(
      validateChatDownload({
        url: 'https://x.com/a',
        name: 'a.zip',
        totalBytes: CHAT_DOWNLOAD_MAX_BYTES + 1
      })
    ).toEqual({ ok: false, reason: 'size' })
  })

  it('recusa URL inválida e nome inválido', () => {
    for (const url of ['blob:https://x/1', 'data:text/plain,x', 'file:///C:/x', '']) {
      expect(validateChatDownload({ url, name: 'a.zip', totalBytes: 1 }), url).toEqual({
        ok: false,
        reason: 'url'
      })
    }
    for (const name of ['', '..', 'CON.txt', 'COM1']) {
      expect(validateChatDownload({ url: 'https://x.com/a', name, totalBytes: 1 }), name).toEqual({
        ok: false,
        reason: 'name'
      })
    }
  })
})

describe('formatChatDownloadSize', () => {
  it('formata bytes, KB e MB em pt-BR', () => {
    expect(formatChatDownloadSize(0)).toBe('0 B')
    expect(formatChatDownloadSize(512)).toBe('512 B')
    expect(formatChatDownloadSize(1024)).toBe('1,0 KB')
    expect(formatChatDownloadSize(1536)).toBe('1,5 KB')
    expect(formatChatDownloadSize(200 * 1024 * 1024)).toBe('200,0 MB')
  })

  it('usa texto para tamanho desconhecido', () => {
    expect(formatChatDownloadSize(-1)).toBe('tamanho desconhecido')
    expect(formatChatDownloadSize(Number.NaN)).toBe('tamanho desconhecido')
  })
})

describe('runChatDownloadFlow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  interface Harness {
    ports: {
      pause: ReturnType<typeof vi.fn>
      cancel: ReturnType<typeof vi.fn>
      resume: ReturnType<typeof vi.fn>
      setSavePath: ReturnType<typeof vi.fn>
      watchDone: ReturnType<typeof vi.fn>
    }
    calls: string[]
    onSaved: ReturnType<typeof vi.fn>
    onError: ReturnType<typeof vi.fn>
    onRejected: ReturnType<typeof vi.fn>
    onValidated: ReturnType<typeof vi.fn>
    triggerDone: (state: string) => void
  }

  function createHarness(): Harness {
    const calls: string[] = []
    let doneHandler: ((state: string) => void) | null = null
    return {
      calls,
      ports: {
        pause: vi.fn(() => calls.push('pause')),
        cancel: vi.fn(() => calls.push('cancel')),
        resume: vi.fn(() => calls.push('resume')),
        setSavePath: vi.fn((path: string) => calls.push(`setSavePath:${path}`)),
        watchDone: vi.fn((handler: (state: string) => void) => {
          doneHandler = handler
        })
      },
      onSaved: vi.fn(),
      onError: vi.fn(),
      onRejected: vi.fn(),
      onValidated: vi.fn(),
      triggerDone: (state: string) => doneHandler?.(state)
    }
  }

  const base = (harness: Harness) => ({
    url: 'https://cdn.exemplo.com/arquivo.pdf',
    filename: 'arquivo.pdf',
    totalBytes: 1024,
    ports: harness.ports,
    confirmSave: vi.fn(async (): Promise<boolean> => true),
    choosePath: vi.fn(async (): Promise<string | null> => 'C:/Users/teste/arquivo.pdf'),
    onRejected: harness.onRejected,
    onValidated: harness.onValidated,
    onSaved: harness.onSaved,
    onError: harness.onError,
    decisionTimeoutMs: undefined as number | undefined
  })

  it('cancelar a confirmação cancela o item e não define caminho nem retoma', async () => {
    const harness = createHarness()
    const options = base(harness)
    options.confirmSave.mockResolvedValue(false)

    const result = await runChatDownloadFlow(options)

    expect(result).toEqual({ result: 'cancelled' })
    expect(harness.calls).toEqual(['pause', 'cancel'])
    expect(options.choosePath).not.toHaveBeenCalled()
    expect(harness.ports.setSavePath).not.toHaveBeenCalled()
    expect(harness.ports.resume).not.toHaveBeenCalled()
    expect(harness.onSaved).not.toHaveBeenCalled()
  })

  it('confirmar define o caminho escolhido e retoma; done completed avisa salvo', async () => {
    const harness = createHarness()
    const options = base(harness)

    const result = await runChatDownloadFlow(options)

    expect(result).toEqual({ result: 'saved' })
    expect(options.confirmSave).toHaveBeenCalledWith({ name: 'arquivo.pdf', size: '1,0 KB' })
    expect(options.choosePath).toHaveBeenCalledWith('arquivo.pdf')
    expect(harness.calls).toEqual(['pause', 'setSavePath:C:/Users/teste/arquivo.pdf', 'resume'])
    expect(harness.ports.watchDone).toHaveBeenCalledTimes(1)
    expect(harness.onSaved).not.toHaveBeenCalled()

    harness.triggerDone('completed')
    expect(harness.onSaved).toHaveBeenCalledWith('arquivo.pdf')
    expect(harness.onError).not.toHaveBeenCalled()
  })

  it('cancelar o diálogo de salvar cancela o item sem definir caminho', async () => {
    const harness = createHarness()
    const options = base(harness)
    options.choosePath.mockResolvedValue(null)

    const result = await runChatDownloadFlow(options)

    expect(result).toEqual({ result: 'cancelled' })
    expect(harness.calls).toEqual(['pause', 'cancel'])
    expect(harness.ports.setSavePath).not.toHaveBeenCalled()
    expect(harness.ports.resume).not.toHaveBeenCalled()
  })

  it('nome inválido cancela sem pedir confirmação', async () => {
    const harness = createHarness()
    const options = base(harness)
    options.filename = 'CON.txt'

    const result = await runChatDownloadFlow(options)

    expect(result).toEqual({ result: 'rejected', reason: 'name' })
    expect(harness.calls).toEqual(['pause', 'cancel'])
    expect(harness.onRejected).toHaveBeenCalledWith('name')
    expect(options.confirmSave).not.toHaveBeenCalled()
    expect(options.choosePath).not.toHaveBeenCalled()
  })

  it('URL blob/data/file e tamanho acima do limite cancelam com motivo', async () => {
    const scenarios = [
      { url: 'blob:https://golive.nemtudo.me/abc', totalBytes: 1, reason: 'url' },
      { url: 'data:application/octet-stream;base64,AA', totalBytes: 1, reason: 'url' },
      { url: 'file:///C:/x', totalBytes: 1, reason: 'url' },
      {
        url: 'https://cdn.exemplo.com/a',
        totalBytes: CHAT_DOWNLOAD_MAX_BYTES + 1,
        reason: 'size'
      }
    ] as const

    for (const scenario of scenarios) {
      const harness = createHarness()
      const options = base(harness)
      options.url = scenario.url
      options.totalBytes = scenario.totalBytes

      const result = await runChatDownloadFlow(options)
      expect(result, scenario.url).toEqual({ result: 'rejected', reason: scenario.reason })
      expect(harness.calls, scenario.url).toEqual(['pause', 'cancel'])
      expect(harness.onRejected, scenario.url).toHaveBeenCalledWith(scenario.reason)
      expect(options.confirmSave, scenario.url).not.toHaveBeenCalled()
    }
  })

  it('tamanho desconhecido (-1) segue o fluxo normal', async () => {
    const harness = createHarness()
    const options = base(harness)
    options.totalBytes = -1

    const result = await runChatDownloadFlow(options)

    expect(result).toEqual({ result: 'saved' })
    expect(options.confirmSave).toHaveBeenCalledWith({
      name: 'arquivo.pdf',
      size: 'tamanho desconhecido'
    })
  })

  it('falha/interrupção depois de retomar mostram mensagem de erro', async () => {
    for (const state of ['interrupted', 'cancelled']) {
      const harness = createHarness()
      const result = await runChatDownloadFlow(base(harness))
      expect(result.result).toBe('saved')

      harness.triggerDone(state)
      expect(harness.onError, state).toHaveBeenCalledTimes(1)
      expect(harness.onSaved, state).not.toHaveBeenCalled()
    }
  })

  it('erro no diálogo de confirmação ou no setSavePath cancela em vez de pausar para sempre', async () => {
    const confirmHarness = createHarness()
    const confirmOptions = base(confirmHarness)
    confirmOptions.confirmSave.mockRejectedValue(new Error('janela fechada'))
    expect(await runChatDownloadFlow(confirmOptions)).toEqual({ result: 'cancelled' })
    expect(confirmHarness.calls).toEqual(['pause', 'cancel'])

    const saveHarness = createHarness()
    const saveOptions = base(saveHarness)
    saveHarness.ports.setSavePath.mockImplementation(() => {
      throw new Error('sem permissão')
    })
    expect(await runChatDownloadFlow(saveOptions)).toEqual({ result: 'cancelled' })
    expect(saveHarness.ports.cancel).toHaveBeenCalledTimes(1)
    expect(saveHarness.ports.resume).not.toHaveBeenCalled()
  })

  it('sem resposta do diálogo, o timeout cancela o item', async () => {
    vi.useFakeTimers()
    const harness = createHarness()
    const options = base(harness)
    options.confirmSave.mockReturnValue(new Promise<boolean>(() => undefined))
    options.decisionTimeoutMs = 1000

    const pending = runChatDownloadFlow(options)
    await vi.advanceTimersByTimeAsync(999)
    expect(harness.calls).toEqual(['pause'])

    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({ result: 'cancelled' })
    expect(harness.calls).toEqual(['pause', 'cancel'])
    expect(CHAT_DOWNLOAD_DECISION_TIMEOUT_MS).toBeGreaterThan(0)
  })
})

describe('describeChatLoadError', () => {
  const cases = [
    { code: -106, description: 'ERR_INTERNET_DISCONNECTED', kind: 'offline' },
    { code: -105, description: 'ERR_NAME_NOT_RESOLVED', kind: 'dns' },
    { code: -118, description: 'ERR_CONNECTION_TIMED_OUT', kind: 'timeout' },
    { code: -7, description: 'ERR_TIMED_OUT', kind: 'timeout' },
    { code: -102, description: 'ERR_CONNECTION_REFUSED', kind: 'refused' },
    { code: -200, description: 'ERR_CERT_COMMON_NAME_INVALID', kind: 'cert' },
    { code: -201, description: 'ERR_CERT_DATE_INVALID', kind: 'cert' },
    { code: -202, description: 'ERR_CERT_AUTHORITY_INVALID', kind: 'cert' },
    { code: -3, description: 'ERR_ABORTED', kind: 'aborted' },
    { code: -20, description: 'ERR_BLOCKED_BY_CLIENT', kind: 'blocked' },
    { code: -999, description: 'ERR_DESCONHECIDO', kind: 'unknown' }
  ] as const

  it('mapeia cada código para o tipo e uma mensagem em pt-BR', () => {
    for (const entry of cases) {
      const error = describeChatLoadError(entry.code, entry.description, true)
      expect(error.kind, entry.description).toBe(entry.kind)
      expect(error.message.length, entry.description).toBeGreaterThan(10)
      expect(error.message, entry.description).not.toMatch(/ERR_|https?:\/\//)
    }
  })

  it('mantém mensagens distintas para offline, dns, timeout, refused, cert e blocked', () => {
    const representatives = [-106, -105, -118, -102, -201, -20]
    const messages = representatives.map(
      (code) =>
        describeChatLoadError(
          code,
          cases.find((entry) => entry.code === code)?.description ?? '',
          true
        ).message
    )
    expect(new Set(messages).size).toBe(messages.length)
  })

  it('só marca como repetível o que uma nova tentativa pode resolver', () => {
    expect(describeChatLoadError(-106, 'ERR_INTERNET_DISCONNECTED', true).retryable).toBe(true)
    expect(describeChatLoadError(-105, 'ERR_NAME_NOT_RESOLVED', true).retryable).toBe(true)
    expect(describeChatLoadError(-118, 'ERR_CONNECTION_TIMED_OUT', true).retryable).toBe(true)
    expect(describeChatLoadError(-102, 'ERR_CONNECTION_REFUSED', true).retryable).toBe(true)
    expect(describeChatLoadError(-999, 'ERR_DESCONHECIDO', true).retryable).toBe(true)
    expect(describeChatLoadError(-201, 'ERR_CERT_DATE_INVALID', true).retryable).toBe(false)
    expect(describeChatLoadError(-20, 'ERR_BLOCKED_BY_CLIENT', true).retryable).toBe(false)
    expect(describeChatLoadError(-3, 'ERR_ABORTED', true).retryable).toBe(false)
  })

  it('ignora falha de subframe (não cobre o Chat por um recurso isolado)', () => {
    const error = describeChatLoadError(-106, 'ERR_INTERNET_DISCONNECTED', false)
    expect(error.kind).toBe('aborted')
    expect(error.retryable).toBe(false)
  })

  it('usa a descrição quando o código não está na tabela', () => {
    expect(describeChatLoadError(-4242, 'ERR_NAME_NOT_RESOLVED', true).kind).toBe('dns')
    expect(describeChatLoadError(-4243, 'ERR_CERT_AUTHORITY_INVALID', true).kind).toBe('cert')
    expect(describeChatLoadError(-4244, 'ERR_CONNECTION_REFUSED', true).kind).toBe('refused')
  })
})

describe('normalizeChatDisplaySources', () => {
  it('mantém id, nome, miniatura data:image, displayId de tela e isScreen', () => {
    const sources = normalizeChatDisplaySources([
      {
        id: 'screen:0:0',
        name: 'Tela inteira',
        thumbnailDataUrl: 'data:image/png;base64,AAAA',
        displayId: '123',
        isScreen: true
      },
      {
        id: 'window:1:0',
        name: 'Janela de teste',
        thumbnailDataUrl: 'data:image/png;base64,BBBB',
        displayId: '',
        isScreen: false
      }
    ])

    expect(sources).toEqual([
      {
        id: 'screen:0:0',
        name: 'Tela inteira',
        thumbnailDataUrl: 'data:image/png;base64,AAAA',
        displayId: '123',
        isScreen: true
      },
      {
        id: 'window:1:0',
        name: 'Janela de teste',
        thumbnailDataUrl: 'data:image/png;base64,BBBB',
        isScreen: false
      }
    ])
  })

  it('descarta miniatura que não é data:image (caminho/URL não vaza)', () => {
    const sources = normalizeChatDisplaySources([
      { id: 'window:1:0', name: 'x', thumbnailDataUrl: 'file:///C:/segredo.png', isScreen: false },
      { id: 'window:2:0', name: 'y', thumbnailDataUrl: 'https://evil/x.png', isScreen: false },
      { id: 'window:3:0', name: 'z', thumbnailDataUrl: 'data:text/html,oi', isScreen: false }
    ])
    expect(sources.map((source) => source.thumbnailDataUrl)).toEqual([null, null, null])
    expect(JSON.stringify(sources)).not.toContain('file:')
    expect(JSON.stringify(sources)).not.toContain('https://')
  })

  it('remove ids vazios/duplicados e limita a 50 fontes', () => {
    const raw = Array.from({ length: 80 }, (_, index) => ({
      id: `window:${index}:0`,
      name: `Janela ${index}`,
      isScreen: false
    }))
    raw.push({ id: '', name: 'vazia', isScreen: false } as (typeof raw)[number])
    raw.push(raw[0])

    const sources = normalizeChatDisplaySources(raw)
    expect(sources).toHaveLength(CHAT_DISPLAY_MAX_SOURCES)
    expect(new Set(sources.map((source) => source.id)).size).toBe(CHAT_DISPLAY_MAX_SOURCES)
  })

  it('usa nome padrão, deriva isScreen pelo id e corta nomes longos', () => {
    const [screen, window] = normalizeChatDisplaySources([
      { id: 'screen:1:0', name: '' },
      { id: 'window:1:0', name: 'a'.repeat(300) }
    ])
    expect(screen.name).toBe('Tela')
    expect(screen.isScreen).toBe(true)
    expect(window.name.endsWith('…')).toBe(true)
    expect(window.name.length).toBeLessThanOrEqual(120)
  })

  it('devolve lista vazia para entrada inválida', () => {
    expect(normalizeChatDisplaySources(null)).toEqual([])
    expect(normalizeChatDisplaySources({})).toEqual([])
    expect(normalizeChatDisplaySources('x')).toEqual([])
    expect(normalizeChatDisplaySources([null, 1, 'x'])).toEqual([])
  })

  it('expõe as dimensões de miniatura 320×180', () => {
    expect(CHAT_DISPLAY_THUMBNAIL_WIDTH).toBe(320)
    expect(CHAT_DISPLAY_THUMBNAIL_HEIGHT).toBe(180)
  })
})

describe('ChatDisplayRequestRegistry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resolve com a fonte escolhida e chama o callback uma única vez', () => {
    const registry = new ChatDisplayRequestRegistry<{ id: string }>()
    const calls: Array<{ kind: string; video?: { id: string }; audio?: boolean }> = []
    const video = { id: 'screen:0:0' }
    const sources = new Map([['screen:0:0', video]])

    expect(
      registry.create({
        requestId: 'p1',
        sources,
        callback: (resolution) => calls.push(resolution as { kind: string })
      })
    ).toBe(true)
    expect(registry.pendingCount).toBe(1)
    expect(registry.pendingInfo('p1')).toEqual({ requestId: 'p1', sourceIds: ['screen:0:0'] })

    expect(registry.respond('p1', 'screen:0:0', true)).toBe('ok')
    expect(registry.pendingCount).toBe(0)
    expect(calls).toEqual([{ kind: 'video', video, audio: true }])

    // Resposta repetida não chama o callback de novo.
    expect(registry.respond('p1', 'screen:0:0', false)).toBe('unknown')
    expect(calls).toHaveLength(1)
  })

  it('cancela com sourceId null', () => {
    const registry = new ChatDisplayRequestRegistry<string>()
    const calls: string[] = []
    registry.create({
      requestId: 'p2',
      sources: new Map([['screen:0:0', 'video']]),
      callback: (resolution) => calls.push(resolution.kind)
    })
    expect(registry.respond('p2', null, false)).toBe('ok')
    expect(calls).toEqual(['cancel'])
  })

  it('não aceita fonte fora do mapa do pedido atual', () => {
    const registry = new ChatDisplayRequestRegistry<string>()
    const calls: string[] = []
    registry.create({
      requestId: 'p3',
      sources: new Map([['screen:0:0', 'video']]),
      callback: (resolution) => calls.push(resolution.kind)
    })
    expect(registry.respond('p3', 'screen:9:9', false)).toBe('unknown')
    expect(registry.pendingCount).toBe(1)
    expect(calls).toEqual([])
  })

  it('expira em 30 s (ou no timeout informado) e limpa o mapa', () => {
    vi.useFakeTimers()
    const registry = new ChatDisplayRequestRegistry<string>()
    const calls: string[] = []
    const timedOut: string[] = []

    expect(CHAT_DISPLAY_REQUEST_TIMEOUT_MS).toBe(30_000)
    registry.create({
      requestId: 'p4',
      sources: new Map([['screen:0:0', 'video']]),
      timeoutMs: CHAT_DISPLAY_REQUEST_TIMEOUT_MS,
      onTimeout: (id) => timedOut.push(id),
      callback: (resolution) => calls.push(resolution.kind)
    })
    vi.advanceTimersByTime(CHAT_DISPLAY_REQUEST_TIMEOUT_MS - 1)
    expect(calls).toEqual([])
    expect(registry.pendingCount).toBe(1)

    vi.advanceTimersByTime(1)
    expect(calls).toEqual(['cancel'])
    expect(timedOut).toEqual(['p4'])
    expect(registry.pendingCount).toBe(0)

    // Timeout não pode chamar duas vezes nem sobrescrever uma resposta tardia.
    expect(registry.respond('p4', null, false)).toBe('unknown')
    expect(calls).toEqual(['cancel'])
  })

  it('clear limpa timers sem chamar callbacks', () => {
    vi.useFakeTimers()
    const registry = new ChatDisplayRequestRegistry<string>()
    const calls: string[] = []
    registry.create({
      requestId: 'p5',
      sources: new Map([['screen:0:0', 'video']]),
      timeoutMs: 1000,
      callback: (resolution) => calls.push(resolution.kind)
    })
    registry.clear()
    vi.advanceTimersByTime(5000)
    expect(calls).toEqual([])
    expect(registry.pendingCount).toBe(0)
  })
})

describe('validateChatDisplayResponse', () => {
  const pending = { requestId: 'req-1', sourceIds: ['screen:0:0', 'window:1:0'] }
  const lookup = (requestId: string) => (requestId === pending.requestId ? pending : null)

  it('aceita cancelamento e fonte existente com áudio booleano', () => {
    expect(
      validateChatDisplayResponse({ requestId: 'req-1', sourceId: null, audio: false }, lookup)
    ).toEqual({ ok: true, requestId: 'req-1', sourceId: null, audio: false })

    expect(
      validateChatDisplayResponse(
        { requestId: 'req-1', sourceId: 'screen:0:0', audio: true },
        lookup
      )
    ).toEqual({ ok: true, requestId: 'req-1', sourceId: 'screen:0:0', audio: true })
  })

  it('rejeita payload que não é objeto, array, null e vazio', () => {
    for (const payload of [null, undefined, 'x', 1, [], true]) {
      expect(validateChatDisplayResponse(payload, lookup)).toEqual({
        ok: false,
        reason: 'shape'
      })
    }
  })

  it('rejeita requestId inválido, longo, ausente ou não pendente', () => {
    expect(validateChatDisplayResponse({ sourceId: null, audio: false }, lookup)).toEqual({
      ok: false,
      reason: 'requestId'
    })
    expect(
      validateChatDisplayResponse(
        {
          requestId: 'x'.repeat(CHAT_DISPLAY_MAX_REQUEST_ID + 1),
          sourceId: null,
          audio: false
        },
        lookup
      )
    ).toEqual({ ok: false, reason: 'requestId' })
    expect(
      validateChatDisplayResponse({ requestId: 'req-2', sourceId: null, audio: false }, lookup)
    ).toEqual({ ok: false, reason: 'notPending' })
  })

  it('rejeita fonte fora da lista capturada no pedido atual', () => {
    for (const sourceId of ['screen:9:9', '', 'x'.repeat(300), 42]) {
      expect(
        validateChatDisplayResponse({ requestId: 'req-1', sourceId, audio: false }, lookup)
      ).toEqual({ ok: false, reason: 'sourceId' })
    }
  })

  it('rejeita audio que não é booleano', () => {
    for (const audio of ['true', 1, 0, null, undefined]) {
      expect(
        validateChatDisplayResponse({ requestId: 'req-1', sourceId: null, audio }, lookup)
      ).toEqual({ ok: false, reason: 'audio' })
    }
  })
})

// ── WhatsApp Web no Chat ────────────────────────────────────────────────────

describe('WhatsApp: constantes e URLs', () => {
  it('expõe URL, host e partição oficiais', () => {
    expect(WHATSAPP_URL).toBe('https://web.whatsapp.com/')
    expect(WHATSAPP_HOST).toBe('web.whatsapp.com')
    expect(WHATSAPP_PARTITION).toBe('persist:whatsapp')
  })

  it('isWhatsAppUrl só aceita https no host exato, sem porta', () => {
    expect(isWhatsAppUrl('https://web.whatsapp.com/')).toBe(true)
    expect(isWhatsAppUrl('https://web.whatsapp.com')).toBe(true)
    expect(isWhatsAppUrl('http://web.whatsapp.com/')).toBe(false)
    expect(isWhatsAppUrl('https://web.whatsapp.com:8443/')).toBe(false)
    expect(isWhatsAppUrl('https://web.whatsapp.com.evil.com/')).toBe(false)
    expect(isWhatsAppUrl('https://static.whatsapp.net/')).toBe(false)
    expect(isWhatsAppUrl('javascript:alert(1)')).toBe(false)
    expect(isWhatsAppUrl('')).toBe(false)
  })

  it('chatGuestKindForUrl decide o guest e bloqueia o resto', () => {
    expect(chatGuestKindForUrl(CHAT_URL)).toBe('golive')
    expect(chatGuestKindForUrl('https://golive.nemtudo.me/rooms/1')).toBe('golive')
    expect(chatGuestKindForUrl(WHATSAPP_URL)).toBe('whatsapp')
    expect(chatGuestKindForUrl('https://web.whatsapp.com/some/path')).toBe('whatsapp')
    expect(chatGuestKindForUrl('https://evil.com/')).toBeNull()
    expect(chatGuestKindForUrl('https://web.whatsapp.com.evil.com/')).toBeNull()
    expect(chatGuestKindForUrl('http://web.whatsapp.com/')).toBeNull()
    expect(chatGuestKindForUrl('')).toBeNull()
  })
})

describe('buildWhatsAppUserAgent', () => {
  it('usa a maior versão do Chromium embutido e não expõe Electron/KolndHub', () => {
    const ua = buildWhatsAppUserAgent('128.0.6613.186')
    expect(ua).toContain('Chrome/128.0.0.0')
    expect(ua).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    )
    expect(ua).not.toContain('Electron')
    expect(ua).not.toContain('KolndHub')
  })

  it('aceita espaços, versão só com a maior parte e ignora o resto', () => {
    expect(buildWhatsAppUserAgent(' 120.0.6099.109 ')).toContain('Chrome/120.0.0.0')
    expect(buildWhatsAppUserAgent('131')).toContain('Chrome/131.0.0.0')
  })

  it('usa 120 para versão inválida, vazia ou de outro tipo', () => {
    expect(WHATSAPP_UA_FALLBACK_CHROME_MAJOR).toBe(120)
    for (const value of ['', '   ', 'abc', '0.0.0.0', '-120', '120abc']) {
      expect(buildWhatsAppUserAgent(value), JSON.stringify(value)).toContain('Chrome/120.0.0.0')
    }
    for (const value of [null, undefined, 120, {}, ['120.1']]) {
      expect(buildWhatsAppUserAgent(value)).toContain('Chrome/120.0.0.0')
    }
  })
})

describe('WhatsApp: permissões', () => {
  it('só a allowlist do WhatsApp vale na origem exata', () => {
    expect(WHATSAPP_ALLOWED_PERMISSIONS).toEqual([
      'media',
      'fullscreen',
      'clipboard-sanitized-write',
      'notifications'
    ])
    for (const permission of WHATSAPP_ALLOWED_PERMISSIONS) {
      expect(isWhatsAppPermissionAllowed(permission, 'https://web.whatsapp.com')).toBe(true)
    }
    expect(isWhatsAppPermissionAllowed('display-capture', 'https://web.whatsapp.com')).toBe(false)
    expect(isWhatsAppPermissionAllowed('media', 'https://web.whatsapp.com.evil.com')).toBe(false)
    expect(isWhatsAppPermissionAllowed('media', 'https://static.whatsapp.net')).toBe(false)
    expect(isWhatsAppPermissionAllowed('media', 'http://web.whatsapp.com')).toBe(false)
    expect(isWhatsAppPermissionAllowed('media', null)).toBe(false)
    expect(isWhatsAppPermissionAllowed('geolocation', 'https://web.whatsapp.com')).toBe(false)
  })
})

describe('WhatsApp: navegação e popup', () => {
  it('classifica navegação interna, externa e bloqueada', () => {
    expect(classifyWhatsAppNavigation('https://web.whatsapp.com/')).toBe('allow')
    expect(classifyWhatsAppNavigation('https://web.whatsapp.com/chat/abc')).toBe('allow')
    expect(classifyWhatsAppNavigation('https://www.whatsapp.com/help')).toBe('external')
    expect(classifyWhatsAppNavigation('mailto:suporte@exemplo.com')).toBe('external')
    expect(classifyWhatsAppNavigation('http://web.whatsapp.com/')).toBe('external')
    expect(classifyWhatsAppNavigation('javascript:alert(1)')).toBe('block')
    expect(classifyWhatsAppNavigation('about:blank')).toBe('block')
    expect(classifyWhatsAppNavigation('')).toBe('block')
  })

  it('resolve popup interno no guest, externo fora e perigoso bloqueado', () => {
    expect(resolveWhatsAppPopup('https://web.whatsapp.com/')).toBe('guest')
    expect(resolveWhatsAppPopup('https://example.com/')).toBe('external')
    expect(resolveWhatsAppPopup('mailto:x@example.com')).toBe('external')
    expect(resolveWhatsAppPopup('javascript:alert(1)')).toBe('block')
    expect(resolveWhatsAppPopup('')).toBe('block')
  })
})

describe('WhatsApp: downloads', () => {
  it('aceita http/https e blob da origem exata do WhatsApp', () => {
    expect(isWhatsAppDownloadUrl('https://mmg.whatsapp.net/arquivo')).toBe(true)
    expect(isWhatsAppDownloadUrl('http://exemplo.com/x')).toBe(true)
    expect(isWhatsAppDownloadUrl('blob:https://web.whatsapp.com/abc-123')).toBe(true)
    expect(isWhatsAppDownloadUrl('blob:https://evil.com/abc-123')).toBe(false)
    expect(isWhatsAppDownloadUrl('data:text/plain;base64,AAAA')).toBe(false)
    expect(isWhatsAppDownloadUrl('file:///C:/x.txt')).toBe(false)
    expect(isWhatsAppDownloadUrl('não é url')).toBe(false)
  })

  it('validateWhatsAppDownload aceita blob do WhatsApp e recusa o resto', () => {
    expect(
      validateWhatsAppDownload({
        url: 'blob:https://web.whatsapp.com/abc',
        name: 'foto.jpg',
        totalBytes: 2048
      })
    ).toEqual({ ok: true, name: 'foto.jpg', totalBytes: 2048 })
    expect(
      validateWhatsAppDownload({
        url: 'blob:https://evil.com/abc',
        name: 'foto.jpg',
        totalBytes: 2048
      })
    ).toEqual({ ok: false, reason: 'url' })
    expect(
      validateWhatsAppDownload({ url: 'data:text/plain,abc', name: 'x.txt', totalBytes: 1 })
    ).toEqual({ ok: false, reason: 'url' })
    expect(
      validateWhatsAppDownload({
        url: 'https://mmg.whatsapp.net/x',
        name: 'CON.txt',
        totalBytes: 1
      })
    ).toEqual({ ok: false, reason: 'name' })
    expect(
      validateWhatsAppDownload({
        url: 'https://mmg.whatsapp.net/x',
        name: 'x.bin',
        totalBytes: CHAT_DOWNLOAD_MAX_BYTES + 1
      })
    ).toEqual({ ok: false, reason: 'size' })
  })
})

describe('WhatsApp: preferências', () => {
  it('default é desligado, com som e sem mudo', () => {
    expect(WHATSAPP_PREFS_DEFAULT).toEqual({ enabled: false, sound: true, muted: false })
  })

  it('normaliza lixo e tolera chaves extras', () => {
    expect(normalizeWhatsAppPrefs(undefined)).toEqual(WHATSAPP_PREFS_DEFAULT)
    expect(normalizeWhatsAppPrefs(null)).toEqual(WHATSAPP_PREFS_DEFAULT)
    expect(normalizeWhatsAppPrefs('sim')).toEqual(WHATSAPP_PREFS_DEFAULT)
    expect(normalizeWhatsAppPrefs([])).toEqual(WHATSAPP_PREFS_DEFAULT)
    expect(normalizeWhatsAppPrefs({ enabled: 'true', sound: 'false', muted: 1 })).toEqual(
      WHATSAPP_PREFS_DEFAULT
    )
    expect(
      normalizeWhatsAppPrefs({ enabled: true, sound: false, muted: true, extra: 'ignorado' })
    ).toEqual({ enabled: true, sound: false, muted: true })
  })

  it('enabled/muted só ligam com true explícito; sound só desliga com false', () => {
    expect(normalizeWhatsAppPrefs({ enabled: 1, muted: 'true', sound: 0 })).toEqual(
      WHATSAPP_PREFS_DEFAULT
    )
    expect(normalizeWhatsAppPrefs({ sound: false })).toEqual({
      enabled: false,
      sound: false,
      muted: false
    })
  })
})

describe('WhatsApp: não lidas', () => {
  it('parseChatUnread já aceita o contador do WhatsApp', () => {
    expect(parseChatUnread('(3) WhatsApp')).toEqual({ count: 3, hasUnread: true })
    expect(parseChatUnread('(1) WhatsApp')).toEqual({ count: 1, hasUnread: true })
    expect(parseChatUnread('(99+) WhatsApp')).toEqual({ count: 99, hasUnread: true })
    expect(parseChatUnread('(0) WhatsApp')).toEqual({ count: 0, hasUnread: false })
    expect(parseChatUnread('WhatsApp')).toEqual({ count: 0, hasUnread: false })
    expect(parseChatUnread('(lixo) WhatsApp')).toEqual({ count: 0, hasUnread: false })
  })

  it('didWhatsAppUnreadIncrease trata o primeiro título como baseline', () => {
    expect(didWhatsAppUnreadIncrease(null, { count: 3, hasUnread: true })).toBe(false)
    expect(
      didWhatsAppUnreadIncrease({ count: 0, hasUnread: false }, { count: 3, hasUnread: true })
    ).toBe(true)
    expect(
      didWhatsAppUnreadIncrease({ count: 3, hasUnread: true }, { count: 5, hasUnread: true })
    ).toBe(true)
    expect(
      didWhatsAppUnreadIncrease({ count: 5, hasUnread: true }, { count: 3, hasUnread: true })
    ).toBe(false)
    expect(
      didWhatsAppUnreadIncrease({ count: 3, hasUnread: true }, { count: 3, hasUnread: true })
    ).toBe(false)
    expect(
      didWhatsAppUnreadIncrease({ count: 0, hasUnread: true }, { count: 0, hasUnread: true })
    ).toBe(false)
  })

  it('shouldPlayWhatsAppNotification respeita som, mudo, visível e foco', () => {
    const base = {
      increased: true,
      enabled: true,
      sound: true,
      muted: false,
      tabVisible: false,
      guestFocused: false
    }
    expect(shouldPlayWhatsAppNotification(base)).toBe(true)
    expect(shouldPlayWhatsAppNotification({ ...base, tabVisible: true })).toBe(true)
    expect(shouldPlayWhatsAppNotification({ ...base, tabVisible: true, guestFocused: true })).toBe(
      false
    )
    expect(shouldPlayWhatsAppNotification({ ...base, guestFocused: true })).toBe(true)
    expect(shouldPlayWhatsAppNotification({ ...base, muted: true })).toBe(false)
    expect(shouldPlayWhatsAppNotification({ ...base, sound: false })).toBe(false)
    expect(shouldPlayWhatsAppNotification({ ...base, enabled: false })).toBe(false)
    expect(shouldPlayWhatsAppNotification({ ...base, increased: false })).toBe(false)
  })
})

describe('describeChatLoadError com site alternativo', () => {
  it('mantém o texto do Go Live por padrão', () => {
    expect(describeChatLoadError(-105, 'ERR_NAME_NOT_RESOLVED', true).message).toContain('Go Live')
  })

  it('troca o nome do site sem mudar o tipo/repetível', () => {
    const error = describeChatLoadError(-105, 'ERR_NAME_NOT_RESOLVED', true, 'WhatsApp Web')
    expect(error.kind).toBe('dns')
    expect(error.retryable).toBe(true)
    expect(error.message).toContain('WhatsApp Web')
    expect(error.message).not.toContain('Go Live')
  })

  it('não altera a mensagem de subframe (sem nome de site)', () => {
    const error = describeChatLoadError(-3, 'ERR_ABORTED', false, 'WhatsApp Web')
    expect(error.message).toBe('Um recurso da página não carregou; o Chat continua disponível.')
  })
})

describe('runChatDownloadFlow com validador do WhatsApp', () => {
  it('aceita blob do WhatsApp pelo validador injetado', async () => {
    const ports = {
      pause: vi.fn(),
      cancel: vi.fn(),
      resume: vi.fn(),
      setSavePath: vi.fn(),
      watchDone: vi.fn()
    }
    const onValidated = vi.fn()
    const result = await runChatDownloadFlow({
      url: 'blob:https://web.whatsapp.com/abc',
      filename: 'foto.jpg',
      totalBytes: 2048,
      ports,
      validate: validateWhatsAppDownload,
      confirmSave: async () => true,
      choosePath: async () => 'C:/Users/teste/foto.jpg',
      onValidated,
      onSaved: vi.fn(),
      onError: vi.fn()
    })
    expect(result).toEqual({ result: 'saved' })
    expect(onValidated).toHaveBeenCalledWith({ name: 'foto.jpg', totalBytes: 2048 })
    expect(ports.resume).toHaveBeenCalled()
  })

  it('continua recusando blob de outra origem no fluxo do WhatsApp', async () => {
    const ports = {
      pause: vi.fn(),
      cancel: vi.fn(),
      resume: vi.fn(),
      setSavePath: vi.fn(),
      watchDone: vi.fn()
    }
    const result = await runChatDownloadFlow({
      url: 'blob:https://evil.com/abc',
      filename: 'foto.jpg',
      totalBytes: 2048,
      ports,
      validate: validateWhatsAppDownload,
      confirmSave: async () => true,
      choosePath: async () => 'C:/x',
      onSaved: vi.fn(),
      onError: vi.fn()
    })
    expect(result).toEqual({ result: 'rejected', reason: 'url' })
    expect(ports.cancel).toHaveBeenCalled()
    expect(ports.resume).not.toHaveBeenCalled()
  })
})
