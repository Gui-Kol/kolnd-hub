// Bloqueador de anúncios da sessão do Chat (Go Live).
//
// FRONTEIRA: este módulo não importa `electron` — é lógica pura, testável no
// vitest node e usada pelo main em `configureChatSession`. A lista é curada e
// embutida no bundle (sem dependência npm, sem licença de terceiros): casamos
// pelo SUFIXO do hostname, então `ads.example.com` cobre subdomínios. A
// allowlist tem precedência total e existe para nunca quebrar Discord, Go Live,
// OAuth, áudio, vídeo ou downloads do Chat. Nenhuma URL/domínio visitado é
// persistido: o main só mantém um contador agregado em memória.
import { CHAT_HOST } from './chat'

/**
 * Domínios de anúncio/rastreamento conhecidos. Só entram domínios cujo único
 * papel é anúncio/tracking — buscadores, CDNs, tag managers e hosts do próprio
 * site ficam de fora para não arriscar funcionalidade do Go Live.
 */
export const CHAT_AD_BLOCKLIST: readonly string[] = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'amazon-adsystem.com',
  'scorecardresearch.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'adsrvr.org',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'moatads.com',
  'adcolony.com',
  'applovin.com',
  'chartboost.com',
  'inmobi.com',
  'smartadserver.com',
  'adform.net',
  'adsafeprotected.com',
  'adroll.com',
  'bidswitch.net',
  'contextweb.com',
  'exponential.com',
  'gumgum.com',
  'indexexchange.com',
  'media.net',
  'mgid.com',
  'nativeads.com',
  'quantserve.com',
  'serving-sys.com',
  'sharethrough.com',
  'spotxchange.com',
  'teads.tv',
  'triplelift.com',
  'yieldmo.com',
  'zemanta.com',
  '33across.com',
  'bluekai.com',
  'demdex.net',
  'everesttech.net',
  'krxd.net',
  'rlcdn.com',
  'tapad.com',
  'tribalfusion.com'
]

/**
 * Hosts que NUNCA são bloqueados, mesmo que algum domínio da lista seja
 * parecido. Cobre o site, o login/OAuth do Discord, captcha e serviços de
 * status. O matcher também trata subdomínios como permitidos (ex.:
 * `cdn.discordapp.com`), o que preserva áudio/vídeo/anexos do Chat.
 */
export const CHAT_AD_ALLOWLIST: readonly string[] = [
  CHAT_HOST,
  'apigolive.nemtudo.me',
  'discord.com',
  'discordapp.com',
  'discordapp.net',
  'discord.gg',
  'discord.media',
  'discordstatus.com',
  'hcaptcha.com',
  'recaptcha.net'
]

const CHAT_AD_BLOCKLIST_SET = new Set(CHAT_AD_BLOCKLIST)
const CHAT_AD_ALLOWLIST_SET = new Set(CHAT_AD_ALLOWLIST)

/**
 * Tipos de recurso que podem ser cancelados. `mainFrame` e `webSocket` nunca
 * entram: derrubar a página ou o socket do site quebraria o Chat. `xhr` é o
 * nome que o Electron usa para XMLHttpRequest; `xmlhttprequest`/`fetch` ficam
 * aceitos por compatibilidade com chamadas/testes futuros.
 */
const CHAT_AD_BLOCKED_RESOURCE_TYPES = new Set([
  'image',
  'script',
  'stylesheet',
  'subFrame',
  'media',
  'other',
  'xhr',
  'xmlhttprequest',
  'fetch'
])

/** `true` para IPv4/IPv6 literais — não bloqueamos IPs (só hostnames conhecidos). */
function isIpHostname(hostname: string): boolean {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true
  const parts = hostname.split('.')
  if (parts.length !== 4) return false
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** Casamento por sufixo de hostname: `example.com` cobre `a.example.com`. */
function matchesHost(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

function hostnameFromUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Normaliza a lista de origens onde o usuário desativou o bloqueador. Aceita
 * strings com ou sem esquema (`https://sala.example.com`, `sala.example.com`)
 * e devolve só hostnames minúsculos, sem duplicatas. Valores inválidos são
 * descartados. Serve de gancho para a futura opção "desativar neste site";
 * nada é persistido nesta task.
 */
export function normalizeAdBlockDisabledOrigins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []

  const result: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (!value) continue

    let hostname: string
    try {
      const parsed = new URL(value.includes('://') ? value : `https://${value}`)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
      hostname = parsed.hostname.toLowerCase()
    } catch {
      continue
    }

    if (!hostname || seen.has(hostname)) continue
    seen.add(hostname)
    result.push(hostname)
  }
  return result
}

/**
 * `true` só quando o valor persistido explicitamente diz "desligado". Qualquer
 * outro valor (ausente, lixo, instalação antiga) mantém o padrão ligado.
 */
export function parseAdBlockToggle(raw: unknown): boolean {
  return raw !== false
}

export interface ChatAdBlockRequest {
  url: string
  resourceType: string
  enabled: boolean
  /** Origens (hostnames ou URLs) onde o bloqueador foi desativado. */
  disabledOrigins?: readonly string[]
  /** Origem da página do guest; se estiver desativada, nada é bloqueado. */
  pageOrigin?: string
}

/**
 * Decide se uma requisição da sessão do Chat deve ser cancelada. Puro e
 * tolerante: URL inválida/não http(s), `mainFrame`, `webSocket`, IP literal,
 * host da allowlist (inclusive subdomínios) e bloqueador desligado devolvem
 * `false`. O bloqueio é sempre por sufixo do hostname da lista curada.
 */
export function shouldBlockChatRequest(input: ChatAdBlockRequest): boolean {
  if (!input || input.enabled !== true) return false
  if (typeof input.resourceType !== 'string') return false
  if (!CHAT_AD_BLOCKED_RESOURCE_TYPES.has(input.resourceType)) return false

  const hostname = hostnameFromUrl(input.url)
  if (!hostname || isIpHostname(hostname)) return false

  // Allowlist de primeira classe: site, login, Discord, captcha e subdomínios.
  if (CHAT_AD_ALLOWLIST_SET.has(hostname)) return false
  for (const allowed of CHAT_AD_ALLOWLIST_SET) {
    if (matchesHost(hostname, allowed)) return false
  }

  // "Desativar neste site": a origem da página dispensada não bloqueia nada.
  if (input.disabledOrigins && input.disabledOrigins.length > 0) {
    const pageHost = hostnameFromUrl(input.pageOrigin ?? '')
    if (pageHost) {
      const disabled = normalizeAdBlockDisabledOrigins(input.disabledOrigins)
      if (disabled.includes(pageHost)) return false
    }
  }

  for (const blocked of CHAT_AD_BLOCKLIST_SET) {
    if (matchesHost(hostname, blocked)) return true
  }
  return false
}
