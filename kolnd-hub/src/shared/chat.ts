// Fonte única da página Chat (Go Live embutido via <webview>).
//
// FRONTEIRA: este arquivo não importa `electron` — main e renderer usam estas
// constantes e a classificação pura é testável em vitest node. O site é de
// terceiros: a allowlist existe para o Hub carregar SÓ ele no guest e para
// nunca transformar a navegação do site em navegação do Hub.

export const CHAT_URL = 'https://golive.nemtudo.me/groups'
export const CHAT_HOST = 'golive.nemtudo.me'
export const CHAT_PARTITION = 'persist:golive'

// Segundo guest do Chat: o WhatsApp Web oficial, em uma partição própria. Nada
// de API não oficial/automação: o Hub só exibe o site e lê o contador do título.
export const WHATSAPP_URL = 'https://web.whatsapp.com/'
export const WHATSAPP_HOST = 'web.whatsapp.com'
export const WHATSAPP_PARTITION = 'persist:whatsapp'

/** Maior versão usada no UA do WhatsApp quando o Chromium embutido não informa. */
export const WHATSAPP_UA_FALLBACK_CHROME_MAJOR = 120

/**
 * Maior versão do Chromium embutido exposta em `process.versions.chrome`.
 * Só a parte numérica importa; qualquer valor sem uma versão maior positiva
 * cai no fallback.
 */
function parseChromeMajor(chromeVersion: unknown): number {
  if (typeof chromeVersion !== 'string') return WHATSAPP_UA_FALLBACK_CHROME_MAJOR

  const match = /^\s*(\d{1,4})(?:\.|$)/.exec(chromeVersion)
  if (!match) return WHATSAPP_UA_FALLBACK_CHROME_MAJOR

  const major = Number(match[1])
  return Number.isInteger(major) && major > 0 ? major : WHATSAPP_UA_FALLBACK_CHROME_MAJOR
}

/**
 * UA de Chrome "puro" para o WhatsApp Web no Windows.
 *
 * O UA padrão do Electron carrega `Electron/<versão>` e o WhatsApp o recusa
 * ("só funciona no Chrome 100 ou posterior"). A maior versão vem do Chromium
 * embutido para o UA continuar coerente com o motor real; nada de identificar
 * o Hub (`KolndHub`) nem o Electron.
 */
export function buildWhatsAppUserAgent(chromeVersion: unknown): string {
  const major = parseChromeMajor(chromeVersion)
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

/** Teto do caminho persistido da última sala (config.json não infla). */
export const CHAT_LAST_PATH_MAX_LENGTH = 300

/**
 * Primeiros segmentos que NUNCA são persistidos como última sala: login/OAuth
 * e convites podem carregar fluxo sensível (e às vezes token na query). O
 * caminho é comparado pelo primeiro segmento, sem diferenciar caixa.
 */
const CHAT_LAST_PATH_BLOCKED_SEGMENTS = new Set([
  'oauth',
  'oauth2',
  'auth',
  'callback',
  'login',
  'logout',
  'invite'
])

/**
 * Normaliza o caminho da última sala do Chat para persistir no store local.
 *
 * Aceita só string, resolve URL/base contra `https://golive.nemtudo.me` e exige
 * https no host EXATO do site (sem subdomínio nem porta alternativa). Devolve
 * somente o `pathname`, sempre começando com `/`, sem query/hash — um convite
 * ou `state` do OAuth nunca vai para o disco. Caminhos de login/OAuth/convite,
 * a raiz, o vazio e qualquer coisa acima de 300 caracteres viram `''`.
 */
export function normalizeChatLastPath(raw: unknown): string {
  if (typeof raw !== 'string') return ''

  const value = raw.trim()
  if (!value) return ''

  let url: URL
  try {
    url = new URL(value, `https://${CHAT_HOST}`)
  } catch {
    return ''
  }

  if (url.protocol !== 'https:' || url.hostname !== CHAT_HOST || url.port !== '') return ''

  const pathname = url.pathname
  if (!pathname.startsWith('/') || pathname === '/') return ''
  if (pathname.length > CHAT_LAST_PATH_MAX_LENGTH) return ''

  const firstSegment = pathname.split('/')[1]?.toLowerCase() ?? ''
  if (CHAT_LAST_PATH_BLOCKED_SEGMENTS.has(firstSegment)) return ''

  return pathname
}

/**
 * Hosts do login (OAuth do Discord) por onde a página passa sozinha durante
 * "Continuar com Discord": a API própria inicia o fluxo e o Discord autoriza,
 * voltando para o callback da API e então para `golive.nemtudo.me`. Sem eles a
 * navegação é mandada para o navegador externo e o login nunca volta para o
 * webview (o cookie/sessão fica no outro navegador).
 */
export const CHAT_LOGIN_HOSTS = ['apigolive.nemtudo.me', 'discord.com'] as const

/** Hosts que podem navegar DENTRO do guest (site + login). */
export const CHAT_NAVIGATION_HOSTS: readonly string[] = [CHAT_HOST, ...CHAT_LOGIN_HOSTS]

function parseHttpsUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    // `port` vazio cobre a porta padrão (443); porta explícita diferente falha.
    return url.protocol === 'https:' && url.port === '' ? url : null
  } catch {
    return null
  }
}

/**
 * `true` só para https no host exato do Go Live (sem subdomínio nem porta
 * alternativa). Vale para o `src` do `<webview>` e para permissões de mídia —
 * é a origem do site, não a do login. `http:`, `javascript:`, `data:`, `file:`
 * e hosts parecidos (`golive.nemtudo.me.evil.com`) ficam de fora.
 */
export function isChatUrl(raw: string): boolean {
  return parseHttpsUrl(raw)?.hostname === CHAT_HOST
}

/**
 * `true` só para https no host exato do WhatsApp Web (sem subdomínio nem porta
 * alternativa). Vale para o `src` do `<webview>` e para permissões — hosts
 * estáticos (`static.whatsapp.net`, `mmg.whatsapp.net`) ficam de fora.
 */
export function isWhatsAppUrl(raw: string): boolean {
  return parseHttpsUrl(raw)?.hostname === WHATSAPP_HOST
}

/**
 * Decide o guest do Chat a partir do `src` pedido pelo renderer. `null` para
 * qualquer coisa fora das duas origens oficiais: o `will-attach-webview` usa
 * esta função para bloquear e para forçar a partição certa.
 */
export function chatGuestKindForUrl(raw: string): 'golive' | 'whatsapp' | null {
  if (isChatUrl(raw)) return 'golive'
  if (isWhatsAppUrl(raw)) return 'whatsapp'
  return null
}

/**
 * Permissões que o Go Live pode pedir. A lista só é consultada junto de
 * `isChatUrl`: nenhuma delas vale para o login, para o Discord ou para outro
 * host. `notifications` entra porque o site usa notificações nativas; o usuário
 * ainda pode negar no próprio site.
 */
export const CHAT_ALLOWED_PERMISSIONS: readonly string[] = [
  'media',
  'display-capture',
  'fullscreen',
  'clipboard-sanitized-write',
  'notifications'
]

const CHAT_ALLOWED_PERMISSION_SET = new Set(CHAT_ALLOWED_PERMISSIONS)

/**
 * Política pura de permissões da partição do Chat: `true` só para uma permissão
 * da allowlist pedida pela origem EXATA do site (https em `golive.nemtudo.me`).
 * Origem ausente, login/OAuth (`apigolive.nemtudo.me`, `discord.com`), outros
 * hosts e esquemas perigosos são negados. O chamador decide como logar.
 */
export function isChatPermissionAllowed(
  permission: string,
  origin: string | null | undefined
): boolean {
  if (typeof permission !== 'string' || !CHAT_ALLOWED_PERMISSION_SET.has(permission)) return false
  return typeof origin === 'string' && isChatUrl(origin)
}

/**
 * Permissões do WhatsApp Web. Sem `display-capture`: o WhatsApp não compartilha
 * tela pelo Hub. A lista só vale para a origem exata `https://web.whatsapp.com`.
 */
export const WHATSAPP_ALLOWED_PERMISSIONS: readonly string[] = [
  'media',
  'fullscreen',
  'clipboard-sanitized-write',
  'notifications'
]

const WHATSAPP_ALLOWED_PERMISSION_SET = new Set(WHATSAPP_ALLOWED_PERMISSIONS)

/** Política pura de permissões da partição do WhatsApp (origem exata). */
export function isWhatsAppPermissionAllowed(
  permission: string,
  origin: string | null | undefined
): boolean {
  if (typeof permission !== 'string' || !WHATSAPP_ALLOWED_PERMISSION_SET.has(permission)) {
    return false
  }
  return typeof origin === 'string' && isWhatsAppUrl(origin)
}

/** Estado de não lidas exibido no item Chat (nunca inclui o título do site). */
export interface ChatUnread {
  /**
   * Contagem explícita do título. `0` com `hasUnread: true` significa “há algo
   * novo, mas sem número” (prefixo `•`/`*` ou “nova mensagem”) e vira um ponto.
   */
  count: number
  hasUnread: boolean
}

/** Teto do contador; a UI ainda compacta acima de 9 para `9+`. */
export const CHAT_UNREAD_MAX = 99

/** Estado limpo, reutilizado pelo renderer e pelo main. Nunca mutado. */
export const CHAT_UNREAD_NONE: ChatUnread = { count: 0, hasUnread: false }

const CHAT_UNREAD_PREFIX = /^(?:\(\s*(\d{1,4})\s*\+?\s*\)|\[\s*(\d{1,4})\s*\+?\s*\])/
const CHAT_UNREAD_BULLET = /^[•*·●▪◦‣]/
const CHAT_UNREAD_MESSAGE_COUNT = /(\d{1,4})\s+mensage(?:m|ns)\b/i
const CHAT_UNREAD_NEW_MESSAGE = /\bnovas?\s+mensage(?:m|ns)\b/i

function unreadWithCount(rawCount: string | undefined): ChatUnread {
  const count = Number(rawCount)
  if (!Number.isFinite(count) || count <= 0) return { count: 0, hasUnread: false }
  return { count: Math.min(count, CHAT_UNREAD_MAX), hasUnread: true }
}

/**
 * Lê o indicador de não lidas a partir do título do Go Live. Puro e tolerante:
 * aceita `(N) …`, `[N] …`, `• …`/`* …`, `N mensagens` e “nova mensagem”; ignora
 * títulos comuns como `Grupos | Go Live` e números no meio do título (ex.:
 * `Sala 3 | Go Live`). Devolve no máximo 99 e nunca o título em si.
 */
export function parseChatUnread(title: unknown): ChatUnread {
  if (typeof title !== 'string') return { count: 0, hasUnread: false }

  const value = title.trim()
  if (!value) return { count: 0, hasUnread: false }

  const prefix = CHAT_UNREAD_PREFIX.exec(value)
  if (prefix) return unreadWithCount(prefix[1] ?? prefix[2])

  if (CHAT_UNREAD_BULLET.test(value)) return { count: 0, hasUnread: true }

  const messageCount = CHAT_UNREAD_MESSAGE_COUNT.exec(value)
  if (messageCount) return unreadWithCount(messageCount[1])

  if (CHAT_UNREAD_NEW_MESSAGE.test(value)) return { count: 0, hasUnread: true }

  return { count: 0, hasUnread: false }
}

/** Rótulo acessível do item Chat; `undefined` quando não há não lidas. */
export function chatUnreadAriaLabel(unread: ChatUnread): string | undefined {
  if (!unread.hasUnread) return undefined
  if (unread.count <= 0) return 'Chat, mensagens não lidas'
  return `Chat, ${unread.count} não lida${unread.count === 1 ? '' : 's'}`
}

/** Preferências do WhatsApp Web persistidas em `chatPrefs.whatsapp`. */
export interface WhatsAppPrefs {
  /** `true` depois da primeira ativação pelo menu; lazy até lá. */
  enabled: boolean
  /** Som curto do Hub quando o contador de não lidas aumenta. */
  sound: boolean
  /** Silencia o áudio do guest e o som do Hub (o badge continua). */
  muted: boolean
}

/** Defaults: desligado, som ligado e sem mudo. Nunca mutado. */
export const WHATSAPP_PREFS_DEFAULT: WhatsAppPrefs = {
  enabled: false,
  sound: true,
  muted: false
}

/**
 * Normaliza `chatPrefs.whatsapp` lido do disco ou do IPC. Tolerante de
 * propósito: `enabled`/`muted` só ligam com `true` explícito; `sound` só
 * desliga com `false` explícito; qualquer lixo cai no default. Chaves extras
 * são ignoradas e um config editado à mão nunca derruba o app.
 */
export function normalizeWhatsAppPrefs(input: unknown): WhatsAppPrefs {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ...WHATSAPP_PREFS_DEFAULT }
  }
  const record = input as Record<string, unknown>
  return {
    enabled: record.enabled === true,
    sound: record.sound !== false,
    muted: record.muted === true
  }
}

/** Evento de não lidas do WhatsApp publicado pelo main para o renderer. */
export interface WhatsAppUnreadEvent extends ChatUnread {
  /** `true` só quando a contagem aumentou em relação ao último título. */
  increased: boolean
  /** `true` quando o guest do WhatsApp estava focado no momento do evento. */
  focused: boolean
}

/**
 * `true` quando a não lida do WhatsApp aumentou. O primeiro título depois do
 * attach (`previous === null`) é baseline e nunca conta como aumento; contagem
 * igual ou menor também não.
 */
export function didWhatsAppUnreadIncrease(previous: ChatUnread | null, next: ChatUnread): boolean {
  if (previous === null) return false
  return next.count > previous.count
}

/**
 * Decide se o som curto do WhatsApp deve tocar. Nunca com o recurso desligado,
 * sem som, no mudo ou sem aumento. Também não toca com a aba do WhatsApp
 * visível **e** o guest focado: o usuário já está olhando a conversa.
 */
export function shouldPlayWhatsAppNotification(input: {
  increased: boolean
  enabled: boolean
  sound: boolean
  muted: boolean
  tabVisible: boolean
  guestFocused: boolean
}): boolean {
  if (!input.enabled || !input.sound || input.muted || !input.increased) return false
  if (input.tabVisible && input.guestFocused) return false
  return true
}

/** `true` para https nos hosts do site e do login (navegação interna do guest). */
export function isChatNavigationUrl(raw: string): boolean {
  const url = parseHttpsUrl(raw)
  return url !== null && CHAT_NAVIGATION_HOSTS.includes(url.hostname)
}

export type ChatNavigation = 'allow' | 'external' | 'block'

/**
 * Decide o destino de uma navegação disparada pelo site:
 * - `allow`: continua dentro do guest (https nos hosts do site/login);
 * - `external`: abre no navegador do sistema (http/https/mailto de outro host);
 * - `block`: esquema perigoso/desconhecido ou URL inválida.
 */
export function classifyChatNavigation(raw: string): ChatNavigation {
  if (isChatNavigationUrl(raw)) return 'allow'

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'block'
  }

  const protocol = url.protocol.toLowerCase()
  if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') return 'external'
  return 'block'
}

/**
 * Navegação do WhatsApp: só `https://web.whatsapp.com` fica no guest; qualquer
 * outro host http/https/mailto abre no navegador padrão; o resto é bloqueado.
 */
export function classifyWhatsAppNavigation(raw: string): ChatNavigation {
  if (isWhatsAppUrl(raw)) return 'allow'

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'block'
  }

  const protocol = url.protocol.toLowerCase()
  if (protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:') return 'external'
  return 'block'
}

/**
 * Prefixos de primeiro segmento que indicam uma sala ativa no site (não a
 * listagem). `/rooms` sozinho é a lista; `/rooms/<id>` é uma sala. `/watch`,
 * `/stream` e `/cam` só existem com id. `/room` entra como alias conservador.
 */
const CHAT_ROOM_PREFIXES = new Set(['rooms', 'room', 'watch', 'stream', 'cam'])

/**
 * `true` quando o caminho é de uma sala ativa (chamada/vídeo), e não de uma
 * listagem. Puro e sem depender do host/esquema: o renderer passa só o
 * `pathname` do guest.
 *
 * Conservador de propósito: exige um id no segundo segmento (`/rooms`, `/rooms/`,
 * `/groups` e `/groups/rooms` são listagem) e rejeita `.`/`..`/vazio. Se o site
 * mudar as rotas, o pior caso é deixar de confirmar — nunca bloquear a
 * navegação normal do site (esta função só alimenta o diálogo do Hub).
 */
export function isChatRoomPath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false

  // `pathname` normalmente não traz query/hash; cortar por segurança caso o
  // chamador passe uma URL inteira ou um caminho colado.
  const pathOnly = pathname.split(/[?#]/, 1)[0].trim()
  if (!pathOnly.startsWith('/')) return false

  const segments = pathOnly.split('/').filter(Boolean)
  if (segments.length < 2) return false
  if (segments.some((segment) => segment === '.' || segment === '..')) return false
  return CHAT_ROOM_PREFIXES.has(segments[0])
}

/**
 * Decide se uma ação do cabeçalho (Recarregar/Início/Voltar) precisa de
 * confirmação antes de derrubar uma chamada em andamento.
 *
 * - `pathname`: caminho atual do guest (`new URL(guest.getURL()).pathname`);
 * - `mediaActive`: sinal de mídia ativa no guest (`view.isCurrentlyAudible()`);
 * - `dismissed`: usuário marcou "Não perguntar nesta sessão" e confirmou.
 *
 * `isCurrentlyAudible()` pode ser `false` com o usuário mudo/silêncio total;
 * por isso o caminho de sala é o sinal primário. Nenhum dos dois é usado para
 * bloquear navegação do site — só para abrir o diálogo do Hub.
 */
export function shouldConfirmChatExit({
  pathname,
  mediaActive,
  dismissed
}: {
  pathname: string
  mediaActive: boolean
  dismissed: boolean
}): boolean {
  if (dismissed) return false
  return isChatRoomPath(pathname) || mediaActive
}

export type ChatPopupDecision = 'guest' | 'external' | 'block'

/**
 * Decide o destino de um `window.open`/`target="_blank"` disparado pelo site:
 * - `guest`: o próprio webview navega (site e hosts de login/OAuth) — nenhuma
 *   janela nova é criada no Hub;
 * - `external`: abre no navegador padrão (http/https/mailto de outro host);
 * - `block`: esquema perigoso, URL vazia ou `about:blank` — nunca navega às
 *   cegas nem abre janela.
 */
export function resolveChatPopup(raw: string): ChatPopupDecision {
  if (isChatNavigationUrl(raw)) return 'guest'
  if (classifyChatNavigation(raw) === 'external') return 'external'
  return 'block'
}

/** Popup do WhatsApp: interno navega o guest, externo abre fora, resto bloqueia. */
export function resolveWhatsAppPopup(raw: string): ChatPopupDecision {
  if (isWhatsAppUrl(raw)) return 'guest'
  if (classifyWhatsAppNavigation(raw) === 'external') return 'external'
  return 'block'
}

/**
 * Redige uma URL para log: esquema (quando http/https) + host + path, sem
 * query/hash (convites e o `state` do OAuth podem carregar token), sem
 * usuário/senha e com limite de ~200 caracteres. Entrada inválida vira
 * `<url inválida>`.
 */
export function redactChatUrl(raw: string): string {
  let hostPath: string
  try {
    const url = new URL(raw)
    const scheme = url.protocol === 'https:' || url.protocol === 'http:' ? `${url.protocol}//` : ''
    hostPath = `${scheme}${url.host}${url.pathname}`
  } catch {
    return '<url inválida>'
  }
  return hostPath.length > 200 ? `${hostPath.slice(0, 199)}…` : hostPath
}

/** Limite de tamanho (bytes) para copiar um link do guest. */
export const CHAT_CONTEXT_MENU_MAX_LINK_BYTES = 4096

/** Quantidade máxima de sugestões de ortografia exibidas no menu. */
export const CHAT_CONTEXT_MENU_MAX_SUGGESTIONS = 4

/**
 * Parâmetros mínimos do evento `context-menu` do guest usados pelo menu do
 * Hub. Deliberadamente não importa o tipo do Electron: `shared/` não conhece
 * `electron` e o modelo precisa rodar no vitest node.
 */
export interface ChatContextMenuParams {
  isEditable?: boolean
  selectionText?: string
  linkURL?: string
  misspelledWord?: string
  dictionarySuggestions?: readonly string[]
  editFlags?: {
    canCopy?: boolean
    canPaste?: boolean
    canSelectAll?: boolean
  }
}

export interface ChatContextMenuOptions {
  /** `true` só em build não empacotado com `KOLND_HUB_LOG_LEVEL=debug`. */
  allowInspectElement?: boolean
}

export type ChatContextMenuItemId =
  | 'copy'
  | 'paste'
  | 'selectAll'
  | 'copyLink'
  | 'openLink'
  | 'addToDictionary'
  | 'inspectElement'
  | `spelling:${number}`

export interface ChatContextMenuItem {
  id: ChatContextMenuItemId
  label: string
  enabled: boolean
}

/** `true` para link http/https/mailto válido e dentro do limite de 4 KB. */
export function isCopyableChatLink(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return false
  const decision = classifyChatNavigation(raw)
  if (decision !== 'allow' && decision !== 'external') return false
  // 4 KB em bytes (URLs longas demais não entram nem no clipboard nem no log).
  return new TextEncoder().encode(raw).length <= CHAT_CONTEXT_MENU_MAX_LINK_BYTES
}

/**
 * Monta os itens do menu de contexto do Chat a partir do que o guest informa.
 *
 * Só entram ações seguras e contextuais: sugestões de ortografia, copiar/colar/
 * selecionar tudo, copiar link e — apenas para link externo — abrir no
 * navegador padrão. Não existe download, execução nem abrir link interno no
 * navegador. "Inspecionar elemento" é opcional e só aparece em
 * desenvolvimento com log em `debug`. A ordem segue os grupos usados pelo
 * handler para inserir separadores.
 */
export function buildChatContextMenuModel(
  params: ChatContextMenuParams,
  options: ChatContextMenuOptions = {}
): ChatContextMenuItem[] {
  const items: ChatContextMenuItem[] = []
  const flags = params.editFlags ?? {}

  const misspelledWord =
    typeof params.misspelledWord === 'string' ? params.misspelledWord.trim() : ''
  if (misspelledWord) {
    const suggestions = Array.isArray(params.dictionarySuggestions)
      ? params.dictionarySuggestions
      : []
    let added = 0
    for (
      let index = 0;
      index < suggestions.length && added < CHAT_CONTEXT_MENU_MAX_SUGGESTIONS;
      index += 1
    ) {
      const suggestion = suggestions[index]
      if (typeof suggestion !== 'string') continue
      const label = suggestion.trim()
      if (!label) continue
      // O índice é o da lista original: o handler usa `params.dictionarySuggestions[index]`.
      items.push({ id: `spelling:${index}`, label, enabled: true })
      added += 1
    }
    items.push({ id: 'addToDictionary', label: 'Adicionar ao dicionário', enabled: true })
  }

  const selectionText = typeof params.selectionText === 'string' ? params.selectionText : ''
  if (selectionText.length > 0 && flags.canCopy !== false) {
    items.push({ id: 'copy', label: 'Copiar', enabled: true })
  }

  if (params.isEditable === true && flags.canPaste !== false) {
    items.push({ id: 'paste', label: 'Colar', enabled: true })
  }

  if (flags.canSelectAll !== false) {
    items.push({ id: 'selectAll', label: 'Selecionar tudo', enabled: true })
  }

  const linkURL = typeof params.linkURL === 'string' ? params.linkURL : ''
  if (isCopyableChatLink(linkURL)) {
    items.push({ id: 'copyLink', label: 'Copiar link', enabled: true })
    // Só link externo vira "Abrir no navegador"; link do site/login é interno.
    if (classifyChatNavigation(linkURL) === 'external') {
      items.push({ id: 'openLink', label: 'Abrir link no navegador', enabled: true })
    }
  }

  if (options.allowInspectElement === true) {
    items.push({ id: 'inspectElement', label: 'Inspecionar elemento', enabled: true })
  }

  return items
}

// ── Downloads (arquivos compartilhados no Chat) ─────────────────────────────
//
// O site é de terceiros e pode disparar um download sem gesto do usuário. Por
// isso nada é salvo automaticamente: o main pausa o item, valida nome/tamanho/
// esquema e só continua depois de uma confirmação explícita, com o caminho
// escolhido no diálogo do sistema. Estas peças são puras para rodar no vitest
// node — nada aqui importa `electron` nem grava em disco.

/** Teto de tamanho para um download do Chat (200 MB). */
export const CHAT_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024

/** Limite de caracteres do nome exibido/sugerido ao usuário. */
export const CHAT_DOWNLOAD_MAX_NAME_LENGTH = 120

/**
 * Tempo máximo para o usuário responder ao diálogo de confirmação/salvar.
 * Sem isso, fechar o diálogo de forma anormal poderia deixar o item pausado
 * para sempre. Passado o prazo, o download é cancelado.
 */
export const CHAT_DOWNLOAD_DECISION_TIMEOUT_MS = 2 * 60_000

/**
 * Nomes reservados do Windows. Bloqueados com ou sem extensão (`CON`,
 * `CON.txt`, `con.tar.gz`): o sistema não cria o arquivo e o usuário ficaria
 * com um erro sem explicação.
 */
const CHAT_DOWNLOAD_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9'
])

/** Remove espaços/pontos no fim: o Windows não aceita esses nomes. */
function stripChatDownloadTrailing(value: string): string {
  return value.replace(/[ .]+$/u, '')
}

/** Remove caracteres de controle (C0 e DEL) sem depender de regex de controle. */
function stripChatDownloadControlChars(value: string): string {
  let result = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) continue
    result += char
  }
  return result
}

/** `true` só para http/https (downloads `blob:`/`data:`/`file:` são cancelados). */
export function isChatDownloadUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * `true` para http/https ou para `blob:` cuja origem seja exatamente
 * `https://web.whatsapp.com`. O WhatsApp entrega mídia como `blob:`; blob de
 * outra origem, `data:` e `file:` continuam recusados.
 */
export function isWhatsAppDownloadUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') return true
  return url.protocol === 'blob:' && url.origin === `https://${WHATSAPP_HOST}`
}

/**
 * Sanitiza o nome sugerido por um download do site. Nunca devolve caminho:
 * usa só o último segmento (`../evil.exe` → `evil.exe`, `C:\x\y` → `y`),
 * remove caracteres de controle e `<>:"|?*`, tira espaços/pontos do fim,
 * recusa nomes reservados do Windows e limita a 120 caracteres preservando a
 * extensão quando possível. Devolve `null` para vazio/inválido — o chamador
 * cancela o download em vez de inventar um nome.
 */
export function sanitizeChatDownloadName(name: unknown): string | null {
  if (typeof name !== 'string') return null

  // Separa por `\` e `/` e fica com o último segmento: nenhum diretório do
  // nome original sobrevive, então `..`/`C:` não viram parte do arquivo.
  const segment = name.split(/[\\/]/u).pop() ?? ''
  let cleaned = stripChatDownloadTrailing(
    stripChatDownloadControlChars(segment).replace(/[<>:"|?*]/gu, '')
  )
  if (!cleaned.trim()) return null

  // Extensão só conta se for curta e não for o próprio nome (`.bashrc`).
  const dot = cleaned.lastIndexOf('.')
  const extension = dot > 0 && cleaned.length - dot <= 32 ? cleaned.slice(dot) : ''

  if (cleaned.length > CHAT_DOWNLOAD_MAX_NAME_LENGTH) {
    const stem = extension ? cleaned.slice(0, -extension.length) : cleaned
    const keep = Math.max(1, CHAT_DOWNLOAD_MAX_NAME_LENGTH - extension.length)
    cleaned = stripChatDownloadTrailing(stem.slice(0, keep)) + extension
  }

  cleaned = stripChatDownloadTrailing(cleaned)
  if (!cleaned) return null

  // Reservado vale para o nome-base, antes da primeira extensão.
  const base = cleaned.split('.', 1)[0].trim().toUpperCase()
  if (!base || CHAT_DOWNLOAD_RESERVED_NAMES.has(base)) return null

  return cleaned
}

/** Motivo de recusa de um download do Chat. */
export type ChatDownloadRejection = 'url' | 'name' | 'size'

export type ChatDownloadValidation =
  { ok: true; name: string; totalBytes: number } | { ok: false; reason: ChatDownloadRejection }

/**
 * Valida URL, nome e tamanho de um download antes de qualquer diálogo:
 * - URL só http/https (`blob:`/`data:`/`file:` cancelam);
 * - nome passa por `sanitizeChatDownloadName` e nunca carrega diretório;
 * - `totalBytes` negativo (exceto `-1`, que o Electron usa para
 *   desconhecido), não finito ou acima de 200 MB cancela.
 */
export function validateChatDownload(input: {
  url: unknown
  name: unknown
  totalBytes: unknown
}): ChatDownloadValidation {
  if (typeof input.url !== 'string' || !isChatDownloadUrl(input.url)) {
    return { ok: false, reason: 'url' }
  }

  const name = sanitizeChatDownloadName(input.name)
  if (!name) return { ok: false, reason: 'name' }

  const totalBytes = input.totalBytes
  if (
    typeof totalBytes !== 'number' ||
    !Number.isFinite(totalBytes) ||
    totalBytes < -1 ||
    totalBytes > CHAT_DOWNLOAD_MAX_BYTES
  ) {
    return { ok: false, reason: 'size' }
  }

  return { ok: true, name, totalBytes }
}

/**
 * Validação de download do WhatsApp: mesma política de nome/tamanho do Chat,
 * aceitando `blob:` só quando a origem é exata do WhatsApp.
 */
export function validateWhatsAppDownload(input: {
  url: unknown
  name: unknown
  totalBytes: unknown
}): ChatDownloadValidation {
  if (typeof input.url !== 'string' || !isWhatsAppDownloadUrl(input.url)) {
    return { ok: false, reason: 'url' }
  }

  const name = sanitizeChatDownloadName(input.name)
  if (!name) return { ok: false, reason: 'name' }

  const totalBytes = input.totalBytes
  if (
    typeof totalBytes !== 'number' ||
    !Number.isFinite(totalBytes) ||
    totalBytes < -1 ||
    totalBytes > CHAT_DOWNLOAD_MAX_BYTES
  ) {
    return { ok: false, reason: 'size' }
  }

  return { ok: true, name, totalBytes }
}

/** Tamanho legível em pt-BR; `-1` (desconhecido no Electron) vira texto. */
export function formatChatDownloadSize(totalBytes: number): string {
  if (!Number.isFinite(totalBytes) || totalBytes < 0) return 'tamanho desconhecido'
  if (totalBytes === 0) return '0 B'

  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = totalBytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const formatted = unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace('.', ',')
  return `${formatted} ${units[unit]}`
}

export type ChatDownloadFlowResult = 'saved' | 'cancelled' | 'rejected'

export interface ChatDownloadFlowOutcome {
  result: ChatDownloadFlowResult
  /** Preenchido só quando `result === 'rejected'`. */
  reason?: ChatDownloadRejection
}

/** Operações do `DownloadItem` usadas pelo fluxo (stubbáveis em teste). */
export interface ChatDownloadFlowPorts {
  pause(): void
  cancel(): void
  resume(): void
  setSavePath(path: string): void
  /** Registra o handler de `done`; chamado antes de `resume()`. */
  watchDone(handler: (state: string) => void): void
}

export interface ChatDownloadFlowOptions {
  url: unknown
  filename: unknown
  totalBytes: unknown
  ports: ChatDownloadFlowPorts
  /** Confirmação explícita; `false` = cancelar. */
  confirmSave(info: { name: string; size: string }): Promise<boolean>
  /** Diálogo do sistema; `null` = cancelar. */
  choosePath(defaultName: string): Promise<string | null>
  /** Mensagem ao usuário para URL/nome/tamanho recusados. */
  onRejected?(reason: ChatDownloadRejection): void
  /** Chamado depois de validar (para log sanitizado do main). */
  onValidated?(info: { name: string; totalBytes: number }): void
  onSaved(name: string): void
  onError(message: string): void
  decisionTimeoutMs?: number
  /**
   * Validador de URL/nome/tamanho. Default `validateChatDownload` (http/https).
   * O WhatsApp passa `validateWhatsAppDownload` para aceitar `blob:` da própria
   * origem sem duplicar a orquestração.
   */
  validate?: (input: { url: unknown; name: unknown; totalBytes: unknown }) => ChatDownloadValidation
}

/** Resolve com o fallback ao estourar o prazo ou falhar o diálogo. */
function withChatDownloadTimeout<T>(
  pending: Promise<T>,
  timeoutMs: number,
  fallback: () => T
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return pending

  return new Promise<T>((resolve) => {
    let settled = false
    const finish = (value: T): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(fallback()), timeoutMs)
    // Em teste/shutdown o timer não deve segurar o processo.
    const unref = (timer as { unref?: () => void }).unref
    if (typeof unref === 'function') unref.call(timer)

    pending.then(finish, () => finish(fallback()))
  })
}

/**
 * Orquestra um download do Chat: pausa o item, valida, pede confirmação e o
 * caminho no diálogo do sistema, e só então define o destino e retoma. Se
 * qualquer etapa falhar/cancelar, cancela o item — nada é salvo sem escolha
 * explícita. O timeout evita um item pausado para sempre se o diálogo sumir
 * (janela fechada, por exemplo).
 */
export async function runChatDownloadFlow(
  options: ChatDownloadFlowOptions
): Promise<ChatDownloadFlowOutcome> {
  const { ports } = options

  try {
    ports.pause()
  } catch {
    return { result: 'cancelled' }
  }

  const safeCancel = (): void => {
    try {
      ports.cancel()
    } catch {
      // Item já destruído: não há o que cancelar.
    }
  }

  const validation = (options.validate ?? validateChatDownload)({
    url: options.url,
    name: options.filename,
    totalBytes: options.totalBytes
  })
  if (!validation.ok) {
    options.onRejected?.(validation.reason)
    safeCancel()
    return { result: 'rejected', reason: validation.reason }
  }

  options.onValidated?.({ name: validation.name, totalBytes: validation.totalBytes })

  const timeoutMs = options.decisionTimeoutMs ?? CHAT_DOWNLOAD_DECISION_TIMEOUT_MS
  const name = validation.name
  const size = formatChatDownloadSize(validation.totalBytes)

  const confirmed = await withChatDownloadTimeout(
    options.confirmSave({ name, size }).catch(() => false),
    timeoutMs,
    () => false
  )
  if (!confirmed) {
    safeCancel()
    return { result: 'cancelled' }
  }

  const filePath = await withChatDownloadTimeout(
    options.choosePath(name).catch(() => null),
    timeoutMs,
    () => null
  )
  if (!filePath) {
    safeCancel()
    return { result: 'cancelled' }
  }

  try {
    ports.setSavePath(filePath)
    ports.watchDone((state) => {
      if (state === 'completed') {
        options.onSaved(name)
      } else if (state === 'interrupted') {
        options.onError('O download foi interrompido antes de terminar.')
      } else {
        options.onError('O download não foi concluído.')
      }
    })
    ports.resume()
  } catch {
    safeCancel()
    return { result: 'cancelled' }
  }

  return { result: 'saved' }
}

export type ChatLoadErrorKind =
  'offline' | 'dns' | 'timeout' | 'refused' | 'cert' | 'blocked' | 'unknown' | 'aborted'

export interface ChatLoadError {
  kind: ChatLoadErrorKind
  /** Mensagem curta e acionável em pt-BR (não inclui a URL). */
  message: string
  /** `false` quando repetir a mesma navegação não tem chance de resolver. */
  retryable: boolean
}

const OFFLINE_ERROR: ChatLoadError = {
  kind: 'offline',
  message: 'Você está sem conexão. Verifique sua rede e tente novamente.',
  retryable: true
}
const DNS_ERROR: ChatLoadError = {
  kind: 'dns',
  message:
    'Não foi possível encontrar o Go Live. Verifique sua conexão ou o DNS e tente novamente.',
  retryable: true
}
const TIMEOUT_ERROR: ChatLoadError = {
  kind: 'timeout',
  message: 'O Go Live demorou para responder. Verifique sua conexão e tente novamente.',
  retryable: true
}
const REFUSED_ERROR: ChatLoadError = {
  kind: 'refused',
  message: 'O servidor do Go Live recusou a conexão. Tente novamente em instantes.',
  retryable: true
}
const CERT_ERROR: ChatLoadError = {
  kind: 'cert',
  message:
    'Não foi possível validar o certificado de segurança do Go Live. Verifique a data e a hora do Windows ou abra no navegador.',
  retryable: false
}
const BLOCKED_ERROR: ChatLoadError = {
  kind: 'blocked',
  message:
    'O acesso ao Go Live foi bloqueado (extensão, antivírus ou política da rede). Tente novamente ou abra no navegador.',
  retryable: false
}
const UNKNOWN_ERROR: ChatLoadError = {
  kind: 'unknown',
  message: 'Não foi possível carregar o Go Live. Verifique sua conexão e tente novamente.',
  retryable: true
}
const ABORTED_ERROR: ChatLoadError = {
  kind: 'aborted',
  message: 'O carregamento anterior foi cancelado.',
  retryable: false
}
const SUBFRAME_ERROR: ChatLoadError = {
  kind: 'aborted',
  message: 'Um recurso da página não carregou; o Chat continua disponível.',
  retryable: false
}

/**
 * Traduz `did-fail-load` em um estado visível e acionável.
 *
 * Só a página principal interessa para a tela de erro: falha de iframe/recurso
 * (`isMainFrame: false`) não deve cobrir o Chat. O `errorDescription` cobre
 * códigos que o Chromium mudou de nome/valor entre versões; o código continua
 * sendo a fonte primária. Códigos fora da tabela caem em `unknown`.
 */
// ── Compartilhamento de tela (getDisplayMedia) ──────────────────────────────
//
// O main lista telas/janelas e guarda um pedido pendente; o renderer mostra o
// seletor e devolve apenas o id escolhido. Estas peças são puras para rodar no
// vitest node: nada aqui importa `electron` nem inicia captura.

/** Teto de fontes exibidas no seletor (thumbnails de janelas podem ser pesadas). */
export const CHAT_DISPLAY_MAX_SOURCES = 50

/** Tamanho máximo das miniaturas pedidas ao `desktopCapturer`. */
export const CHAT_DISPLAY_THUMBNAIL_WIDTH = 320
export const CHAT_DISPLAY_THUMBNAIL_HEIGHT = 180

/** Limite de segurança para um data URL de miniatura (~512 KB). */
export const CHAT_DISPLAY_MAX_THUMBNAIL_CHARS = 512 * 1024

/** Se o renderer não responder, o pedido é cancelado nesse prazo. */
export const CHAT_DISPLAY_REQUEST_TIMEOUT_MS = 30_000

/** Limites de tamanho dos campos aceitos na resposta do renderer. */
export const CHAT_DISPLAY_MAX_REQUEST_ID = 200
export const CHAT_DISPLAY_MAX_SOURCE_ID = 256
export const CHAT_DISPLAY_MAX_SOURCE_NAME = 120

/**
 * Fonte já normalizada para o seletor. Só dados seguros: id opaco do
 * `desktopCapturer`, nome visível e miniatura `data:image/…`; nenhum caminho,
 * URL externa ou objeto nativo do Electron atravessa o IPC.
 */
export interface ChatDisplaySource {
  id: string
  name: string
  thumbnailDataUrl: string | null
  /** Id do display (só para telas; ajuda a distinguir monitores). */
  displayId?: string
  isScreen: boolean
}

/** Pedido enviado do main para o renderer (`chat:display-request`). */
export interface ChatDisplayRequestPayload {
  requestId: string
  sources: ChatDisplaySource[]
  /** `true` quando o loopback de áudio do sistema está disponível (Windows). */
  audioAvailable: boolean
  /** Mensagem curta quando a lista não pôde ser obtida. */
  error?: string
}

/** Resposta do renderer (`chat:respond-display-request`). */
export interface ChatDisplayResponsePayload {
  requestId: string
  /** `null` = cancelou; caso contrário, id de uma fonte da lista atual. */
  sourceId: string | null
  audio: boolean
}

/** Dados mínimos de um pedido pendente usados na validação. */
export interface ChatDisplayPendingInfo {
  requestId: string
  sourceIds: readonly string[]
}

export type ChatDisplayResponseReason = 'shape' | 'requestId' | 'notPending' | 'sourceId' | 'audio'

export type ChatDisplayResponseValidation =
  | { ok: true; requestId: string; sourceId: string | null; audio: boolean }
  | { ok: false; reason: ChatDisplayResponseReason }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normaliza e limita as fontes do `desktopCapturer` antes de enviá-las ao
 * renderer. Descarta ids inválidos/duplicados, miniaturas que não são
 * `data:image/…`, caminhos/URLs e o excedente acima de 50. Nunca lança.
 */
export function normalizeChatDisplaySources(input: unknown): ChatDisplaySource[] {
  if (!Array.isArray(input)) return []

  const result: ChatDisplaySource[] = []
  const seen = new Set<string>()

  for (const item of input) {
    if (result.length >= CHAT_DISPLAY_MAX_SOURCES) break
    if (!isPlainRecord(item)) continue

    const rawId = typeof item.id === 'string' ? item.id.trim() : ''
    if (!rawId || rawId.length > CHAT_DISPLAY_MAX_SOURCE_ID || seen.has(rawId)) continue

    const isScreen =
      typeof item.isScreen === 'boolean' ? item.isScreen : rawId.startsWith('screen:')
    const rawName = typeof item.name === 'string' ? item.name.trim() : ''
    const name = rawName
      ? rawName.length > CHAT_DISPLAY_MAX_SOURCE_NAME
        ? `${rawName.slice(0, CHAT_DISPLAY_MAX_SOURCE_NAME - 1)}…`
        : rawName
      : isScreen
        ? 'Tela'
        : 'Janela'

    const rawThumb = typeof item.thumbnailDataUrl === 'string' ? item.thumbnailDataUrl : ''
    const thumbnailDataUrl =
      rawThumb.startsWith('data:image/') && rawThumb.length <= CHAT_DISPLAY_MAX_THUMBNAIL_CHARS
        ? rawThumb
        : null

    const rawDisplayId = typeof item.displayId === 'string' ? item.displayId.trim() : ''
    const displayId =
      isScreen && rawDisplayId.length > 0 && rawDisplayId.length <= 64 ? rawDisplayId : undefined

    const source: ChatDisplaySource = { id: rawId, name, thumbnailDataUrl, isScreen }
    if (displayId) source.displayId = displayId

    result.push(source)
    seen.add(rawId)
  }

  return result
}

/**
 * Valida a resposta do renderer sem confiar em nada: formato, tamanho,
 * `requestId` pendente, `sourceId` da lista capturada no pedido atual e
 * `audio` booleano. `getPending` devolve `null` para pedido expirado.
 */
export function validateChatDisplayResponse(
  payload: unknown,
  getPending: (requestId: string) => ChatDisplayPendingInfo | null
): ChatDisplayResponseValidation {
  if (!isPlainRecord(payload)) return { ok: false, reason: 'shape' }

  const requestId = payload.requestId
  if (
    typeof requestId !== 'string' ||
    requestId.length === 0 ||
    requestId.length > CHAT_DISPLAY_MAX_REQUEST_ID
  ) {
    return { ok: false, reason: 'requestId' }
  }

  const pending = getPending(requestId)
  if (!pending || pending.requestId !== requestId) return { ok: false, reason: 'notPending' }

  const audio = payload.audio
  if (typeof audio !== 'boolean') return { ok: false, reason: 'audio' }

  const sourceId = payload.sourceId
  if (sourceId === null) return { ok: true, requestId, sourceId: null, audio }

  if (
    typeof sourceId !== 'string' ||
    sourceId.length === 0 ||
    sourceId.length > CHAT_DISPLAY_MAX_SOURCE_ID ||
    !pending.sourceIds.includes(sourceId)
  ) {
    return { ok: false, reason: 'sourceId' }
  }

  return { ok: true, requestId, sourceId, audio }
}

export type ChatDisplayRequestResolution<TVideo> =
  { kind: 'video'; video: TVideo; audio: boolean } | { kind: 'cancel' }

export interface ChatDisplayRequestCreateOptions<TVideo> {
  requestId: string
  sources: ReadonlyMap<string, TVideo>
  callback: (resolution: ChatDisplayRequestResolution<TVideo>) => void
  timeoutMs?: number
  onTimeout?: (requestId: string) => void
}

interface ChatDisplayRegistryEntry<TVideo> {
  requestId: string
  createdAt: number
  sourceIds: readonly string[]
  sources: ReadonlyMap<string, TVideo>
  timer: ReturnType<typeof setTimeout>
  callback: (resolution: ChatDisplayRequestResolution<TVideo>) => void
  settled: boolean
}

/**
 * Mapa de pedidos de compartilhamento de tela pendentes. Garante que o
 * callback final é chamado **uma única vez** em todos os caminhos (resposta,
 * cancelamento, falha ou timeout de 30 s) e que a entrada sai do mapa junto.
 */
export class ChatDisplayRequestRegistry<TVideo> {
  private readonly entries = new Map<string, ChatDisplayRegistryEntry<TVideo>>()

  get pendingCount(): number {
    return this.entries.size
  }

  create(options: ChatDisplayRequestCreateOptions<TVideo>): boolean {
    if (this.entries.has(options.requestId)) return false

    const timeoutMs = options.timeoutMs ?? CHAT_DISPLAY_REQUEST_TIMEOUT_MS
    const timer = setTimeout(() => {
      const entry = this.entries.get(options.requestId)
      if (!entry) return
      this.entries.delete(options.requestId)
      entry.settled = true
      options.onTimeout?.(options.requestId)
      entry.callback({ kind: 'cancel' })
    }, timeoutMs)
    // Em teste (e em um eventual shutdown) o timer não deve segurar o processo.
    const unref = (timer as { unref?: () => void }).unref
    if (typeof unref === 'function') unref.call(timer)

    this.entries.set(options.requestId, {
      requestId: options.requestId,
      createdAt: Date.now(),
      sourceIds: [...options.sources.keys()],
      sources: options.sources,
      timer,
      callback: options.callback,
      settled: false
    })
    return true
  }

  pendingInfo(requestId: string): ChatDisplayPendingInfo | null {
    const entry = this.entries.get(requestId)
    if (!entry) return null
    return { requestId: entry.requestId, sourceIds: entry.sourceIds }
  }

  /** Resolve o pedido com a fonte escolhida ou com `sourceId:null` (cancelou). */
  respond(requestId: string, sourceId: string | null, audio: boolean): 'ok' | 'unknown' {
    const entry = this.entries.get(requestId)
    if (!entry) return 'unknown'

    if (sourceId === null) {
      this.finish(entry, { kind: 'cancel' })
      return 'ok'
    }

    if (!entry.sources.has(sourceId)) return 'unknown'
    const video = entry.sources.get(sourceId) as TVideo
    this.finish(entry, { kind: 'video', video, audio })
    return 'ok'
  }

  /** Cancela um pedido existente (ex.: falha ao enviar o seletor). */
  fail(requestId: string): boolean {
    const entry = this.entries.get(requestId)
    if (!entry) return false
    this.finish(entry, { kind: 'cancel' })
    return true
  }

  /** Limpa timers e entradas sem chamar callbacks (shutdown/desmonte). */
  clear(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.timer)
    this.entries.clear()
  }

  private finish(
    entry: ChatDisplayRegistryEntry<TVideo>,
    resolution: ChatDisplayRequestResolution<TVideo>
  ): void {
    if (entry.settled) return
    entry.settled = true
    clearTimeout(entry.timer)
    this.entries.delete(entry.requestId)
    entry.callback(resolution)
  }
}

export function describeChatLoadError(
  errorCode: number,
  errorDescription: string,
  isMainFrame: boolean,
  site = 'Go Live'
): ChatLoadError {
  const error = describeChatLoadErrorCore(errorCode, errorDescription, isMainFrame)
  if (site === 'Go Live' || !error.message.includes('Go Live')) return error
  return { ...error, message: error.message.split('Go Live').join(site) }
}

function describeChatLoadErrorCore(
  errorCode: number,
  errorDescription: string,
  isMainFrame: boolean
): ChatLoadError {
  if (!isMainFrame) return SUBFRAME_ERROR

  switch (errorCode) {
    case -106:
      return OFFLINE_ERROR
    case -105:
      return DNS_ERROR
    case -118:
    case -7:
      return TIMEOUT_ERROR
    case -102:
      return REFUSED_ERROR
    case -200:
    case -201:
    case -202:
    case -207:
      return CERT_ERROR
    case -3:
      return ABORTED_ERROR
    case -20:
      return BLOCKED_ERROR
    default:
      break
  }

  // Fallback por nome: o Chromium pode devolver um código novo para a mesma
  // família de falha. A descrição nunca aparece na mensagem ao usuário.
  const description = errorDescription.toUpperCase()
  if (description.includes('ERR_INTERNET_DISCONNECTED')) return OFFLINE_ERROR
  if (description.includes('ERR_NAME_NOT_RESOLVED')) return DNS_ERROR
  if (description.includes('ERR_')) {
    if (description.includes('TIMED_OUT')) return TIMEOUT_ERROR
    if (description.includes('CONNECTION_REFUSED')) return REFUSED_ERROR
    if (description.includes('CERT_')) return CERT_ERROR
    if (description.includes('BLOCKED_BY_CLIENT')) return BLOCKED_ERROR
    if (description.includes('ABORTED')) return ABORTED_ERROR
  }
  return UNKNOWN_ERROR
}
