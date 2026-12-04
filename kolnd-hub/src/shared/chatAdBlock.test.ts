import { describe, expect, it } from 'vitest'
import {
  CHAT_AD_ALLOWLIST,
  CHAT_AD_BLOCKLIST,
  normalizeAdBlockDisabledOrigins,
  parseAdBlockToggle,
  shouldBlockChatRequest
} from './chatAdBlock'

const enabled = true

describe('shouldBlockChatRequest', () => {
  it('bloqueia domínio da lista e seus subdomínios', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net/pixel',
        resourceType: 'image',
        enabled
      })
    ).toBe(true)
    expect(
      shouldBlockChatRequest({
        url: 'https://ads.doubleclick.net/pixel.gif',
        resourceType: 'image',
        enabled
      })
    ).toBe(true)
    expect(
      shouldBlockChatRequest({
        url: 'https://static.criteo.net/js/ld.js',
        resourceType: 'script',
        enabled
      })
    ).toBe(true)
  })

  it('não bloqueia host parecido nem sufixo colado', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://notdoubleclick.net/pixel',
        resourceType: 'image',
        enabled
      })
    ).toBe(false)
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net.example.com/pixel',
        resourceType: 'image',
        enabled
      })
    ).toBe(false)
  })

  it('allowlist tem precedência e cobre subdomínios', () => {
    for (const host of CHAT_AD_ALLOWLIST) {
      expect(
        shouldBlockChatRequest({
          url: `https://${host}/ad`,
          resourceType: 'image',
          enabled
        })
      ).toBe(false)
      expect(
        shouldBlockChatRequest({
          url: `https://cdn.${host}/ad`,
          resourceType: 'image',
          enabled
        })
      ).toBe(false)
    }
  })

  it('normaliza hostname em maiúsculas', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://ADS.DOUBLECLICK.NET/pixel',
        resourceType: 'image',
        enabled
      })
    ).toBe(true)
    expect(
      shouldBlockChatRequest({
        url: 'https://DISCORD.COM/channels/@me',
        resourceType: 'xhr',
        enabled
      })
    ).toBe(false)
  })

  it('ignora URL inválida e esquema não http(s)', () => {
    for (const url of ['', 'não é url', 'javascript:alert(1)', 'data:image/png;base64,AA==']) {
      expect(shouldBlockChatRequest({ url, resourceType: 'image', enabled })).toBe(false)
    }
  })

  it('nunca bloqueia mainFrame nem webSocket', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net/',
        resourceType: 'mainFrame',
        enabled
      })
    ).toBe(false)
    expect(
      shouldBlockChatRequest({
        url: 'wss://doubleclick.net/socket',
        resourceType: 'webSocket',
        enabled
      })
    ).toBe(false)
    expect(
      shouldBlockChatRequest({
        url: 'wss://ads.doubleclick.net/socket',
        resourceType: 'other',
        enabled
      })
    ).toBe(false)
  })

  it('não faz nada com o bloqueador desligado', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net/pixel',
        resourceType: 'image',
        enabled: false
      })
    ).toBe(false)
  })

  it('não bloqueia IP literal (só hostnames da lista)', () => {
    expect(
      shouldBlockChatRequest({
        url: 'http://192.168.0.10/ads.js',
        resourceType: 'script',
        enabled
      })
    ).toBe(false)
    expect(
      shouldBlockChatRequest({
        url: 'http://[::1]/ads.js',
        resourceType: 'script',
        enabled
      })
    ).toBe(false)
  })

  it('bloqueia tipos de recurso de anúncio e aceita xhr/fetch', () => {
    for (const resourceType of [
      'image',
      'script',
      'stylesheet',
      'subFrame',
      'media',
      'other',
      'xhr',
      'fetch'
    ]) {
      expect(
        shouldBlockChatRequest({
          url: 'https://adnxs.com/req',
          resourceType,
          enabled
        })
      ).toBe(true)
    }
  })

  it('quando a origem da página está desativada, nada é bloqueado', () => {
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net/pixel',
        resourceType: 'image',
        enabled,
        disabledOrigins: ['https://golive.nemtudo.me'],
        pageOrigin: 'https://golive.nemtudo.me/sala'
      })
    ).toBe(false)
    expect(
      shouldBlockChatRequest({
        url: 'https://doubleclick.net/pixel',
        resourceType: 'image',
        enabled,
        disabledOrigins: ['outro.example.com'],
        pageOrigin: 'https://golive.nemtudo.me/sala'
      })
    ).toBe(true)
  })
})

describe('CHAT_AD_BLOCKLIST', () => {
  it('é curada, sem duplicatas e sem hosts de busca/CDN do site', () => {
    expect(CHAT_AD_BLOCKLIST.length).toBeGreaterThanOrEqual(40)
    expect(new Set(CHAT_AD_BLOCKLIST).size).toBe(CHAT_AD_BLOCKLIST.length)
    for (const host of ['bing.com', 'google.com', 'golive.nemtudo.me', 'discord.com']) {
      expect(CHAT_AD_BLOCKLIST).not.toContain(host)
    }
  })
})

describe('normalizeAdBlockDisabledOrigins', () => {
  it('aceita URL ou hostname, normaliza caixa e remove duplicatas', () => {
    expect(
      normalizeAdBlockDisabledOrigins([
        'https://Sala.Example.com/path',
        'sala.example.com',
        'http://outra.example.com:8080/x',
        123,
        ''
      ])
    ).toEqual(['sala.example.com', 'outra.example.com'])
  })

  it('devolve lista vazia para entrada inválida', () => {
    expect(normalizeAdBlockDisabledOrigins(null)).toEqual([])
    expect(normalizeAdBlockDisabledOrigins('golive.nemtudo.me')).toEqual([])
    expect(normalizeAdBlockDisabledOrigins(['javascript:alert(1)'])).toEqual([])
  })
})

describe('parseAdBlockToggle', () => {
  it('só desliga com false explícito; ausente/lixo mantém ligado', () => {
    expect(parseAdBlockToggle(false)).toBe(false)
    expect(parseAdBlockToggle(true)).toBe(true)
    expect(parseAdBlockToggle(undefined)).toBe(true)
    expect(parseAdBlockToggle('false')).toBe(true)
  })
})
