// Página Chat — o Go Live (golive.nemtudo.me) rodando dentro do Hub.
//
// O <webview> é criado imperativamente (e não via JSX) porque ele é um guest
// do Chromium: `partition` e `src` precisam estar definidos antes de anexar ao
// DOM. O componente fica montado enquanto o Hub está aberto; ao trocar de aba
// só a visibilidade muda (o guest não é destruído). Fora do `AnimatePresence`
// do App: transform/filter no ancestral quebram a composição do webview. O
// main valida o src e as permissões (src/main/chat.ts).
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Copy,
  ExternalLink,
  Home,
  Minus,
  Plus,
  RotateCw,
  Volume2,
  VolumeX,
  WifiOff
} from 'lucide-react'
import { Button, Card, IconButton, Spinner } from './ui'
import { ChatClearSessionModal } from './ChatClearSessionModal'
import { ChatExitConfirmModal, type ChatExitAction } from './ChatExitConfirmModal'
import { ChatOptionsMenu } from './ChatOptionsMenu'
import { ChatScreenShareModal } from './ChatScreenShareModal'
import { ChatTabBar, type ChatTab } from './ChatTabBar'
import { ChatWhatsAppGuest } from './ChatWhatsAppGuest'
import { playWhatsAppNotification, primeNotificationAudio } from '../lib/sfx'
import {
  CHAT_HOST,
  CHAT_PARTITION,
  CHAT_UNREAD_NONE,
  CHAT_URL,
  describeChatLoadError,
  isChatNavigationUrl,
  isChatUrl,
  normalizeChatLastPath,
  normalizeWhatsAppPrefs,
  shouldConfirmChatExit,
  shouldPlayWhatsAppNotification,
  WHATSAPP_PREFS_DEFAULT,
  type ChatDisplayRequestPayload,
  type ChatLoadError,
  type ChatUnread,
  type WhatsAppPrefs
} from '../../../shared/chat'

/** Tempo máximo de uma navegação; generoso para rede lenta, mas finito. */
const LOAD_TIMEOUT_MS = 45_000
/** Intervalo entre as duas recargas automáticas de uma falha repetível. */
const AUTO_RETRY_DELAY_MS = 1_500
/** Teto rígido de recargas automáticas: nunca vira loop. */
const MAX_AUTO_RETRIES = 2
/** Zoom do guest: faixa e passo do cabeçalho; não é persistido no store. */
const ZOOM_MIN = 0.5
const ZOOM_MAX = 2
const ZOOM_STEP = 0.1

/** Normaliza para uma casa decimal dentro da faixa aceita. */
function normalizeZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))
  return Math.round(clamped * 10) / 10
}

/** Subtópico padrão quando o site não informa um título útil. */
const CHAT_TITLE_FALLBACK = 'Grupos e salas do Go Live'
const CHAT_TITLE_MAX_LENGTH = 80

/** Sanitiza o contador agregado vindo do main: inteiro >= 0, senão 0. */
function normalizeAdBlockBlocked(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.floor(raw)
}

/**
 * Limpa o título do guest para o subtítulo: remove o sufixo `| Go Live`,
 * normaliza espaços e limita a 80 caracteres (com reticências). O título é
 * só de exibição — nunca vai para o store nem para o log.
 */
function cleanChatRoomTitle(raw: string): string {
  const cleaned = raw
    .replace(/\s*\|\s*Go Live\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return CHAT_TITLE_FALLBACK
  return cleaned.length > CHAT_TITLE_MAX_LENGTH
    ? `${cleaned.slice(0, CHAT_TITLE_MAX_LENGTH - 1)}…`
    : cleaned
}

interface ChatProps {
  /**
   * `false` mantém a página montada e escondida: sair do DOM destruiria o
   * guest e perderia login/posição no site ao voltar.
   */
  active: boolean
}

/** Falha que ocupa a área do guest. `load` permite recarregar; `crash` recria. */
type ChatFailure =
  | { kind: 'load'; title: string; message: string }
  | { kind: 'crash'; title: string; message: string }

const CRASH_FAILURE: ChatFailure = {
  kind: 'crash',
  title: 'O Chat parou de responder',
  message:
    'A página do Go Live foi encerrada inesperadamente. Reinicie o Chat para voltar a usar a sala.'
}

export function Chat({ active }: ChatProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<WebviewTag | null>(null)
  // Nome acessível do guest e vínculo do cabeçalho com a área do site. IDs
  // únicos evitam colisão se o Chat for remontado em dev (StrictMode).
  const titleId = useId()
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  // Espelho de `active`: só a transição inativo → ativo devolve o foco ao
  // cabeçalho (nunca ao guest, que não pode roubar o foco do site).
  const wasActiveRef = useRef(active)
  // Tamanho do guest na última vez ativo: ao esconder a página o guest não
  // pode crescer (o <main> perde o fullBleed), senão o site reajusta o scroll.
  const lastGuestSizeRef = useRef<{ width: number; height: number } | null>(null)
  const loadTimerRef = useRef<number | null>(null)
  const retryTimerRef = useRef<number | null>(null)
  const autoRetriesRef = useRef(0)
  // `did-fail-load` é seguido de `did-finish-load` da página de erro do
  // Chromium; esse "finish" não pode apagar a falha nem reabrir os retries.
  const navigationFailedRef = useRef(false)
  const loadingRef = useRef(true)
  const offlineRef = useRef(!navigator.onLine)
  const onlineRecoveryRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<ChatFailure | null>(null)
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [unresponsive, setUnresponsive] = useState(false)
  // Recriar o <webview> é a única recuperação de um renderer morto: mudar a
  // chave derruba o guest antigo (cleanup) e monta um novo com a mesma sessão.
  const [viewVersion, setViewVersion] = useState(0)
  // URL inicial do guest: `null` enquanto o main ainda não devolveu a última
  // sala. O <webview> só é criado depois da leitura — o `src` já nasce certo.
  const [initialSrc, setInitialSrc] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  // Zoom/mudo/título são só desta sessão: nada vai para o store.
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(false)
  // Título limpo da página do guest (`page-title-updated`), só para exibição.
  const [roomTitle, setRoomTitle] = useState(CHAT_TITLE_FALLBACK)
  // Feedback transitório de "Link copiado"; o timer é só do componente.
  const [linkStatus, setLinkStatus] = useState<'copied' | 'error' | null>(null)
  const linkStatusTimerRef = useRef<number | null>(null)
  // Região viva curta para transições que não têm texto visível próprio
  // (zoom, mudo e cópia de link). O `id` força um novo anúncio mesmo quando a
  // mensagem se repete; nada é anunciado só por re-render.
  const [announcement, setAnnouncement] = useState<{ id: number; text: string } | null>(null)
  const announcementIdRef = useRef(0)
  // Foco da ação de recuperação quando o erro aparece (nunca no loading).
  const errorActionRef = useRef<HTMLButtonElement | null>(null)
  const failureRef = useRef<ChatFailure | null>(null)
  // Tela cheia HTML pedida pelo site (vídeo/chamada): o guest sai do layout do
  // Hub e passa a cobrir a janela inteira. O estado é só desta sessão.
  const [htmlFullscreen, setHtmlFullscreen] = useState(false)
  // Espelho síncrono para cleanup/handlers não dependerem do render atual.
  const htmlFullscreenRef = useRef(false)
  // Confirmação de ações que derrubam a sala (T3). `exitDismissedRef` é só
  // desta sessão — nunca vai para o store; some ao fechar o Hub.
  const [exitConfirm, setExitConfirm] = useState<ChatExitAction | null>(null)
  const exitDismissedRef = useRef(false)
  const exitTriggerRef = useRef<HTMLButtonElement | null>(null)
  // Pedido de getDisplayMedia vindo do main: o modal só aparece depois que o
  // site pediu para compartilhar; nada é capturado sem a escolha do usuário.
  const [displayRequest, setDisplayRequest] = useState<ChatDisplayRequestPayload | null>(null)
  // Limpeza da sessão/cache do Chat: modal próprio, estado "Limpando…" e trava
  // síncrona contra duplo clique. Nada aqui apaga outras partições do Hub.
  const [clearSessionOpen, setClearSessionOpen] = useState(false)
  const [clearingSession, setClearingSession] = useState(false)
  const [clearSessionError, setClearSessionError] = useState<string | null>(null)
  const clearingSessionRef = useRef(false)
  // Bloqueador de anúncios: preferência persistida e contador agregado em
  // memória. A UI nunca recebe URL/domínio — só o número de bloqueios.
  const [adBlockEnabled, setAdBlockEnabled] = useState(true)
  const [adBlockBlocked, setAdBlockBlocked] = useState(0)
  // WhatsApp Web: segundo guest, lazy até a primeira ativação. As preferências
  // são persistidas em `chatPrefs.whatsapp`; o não lido vem só do contador do
  // título (nunca o título/conteúdo).
  const [activeTab, setActiveTab] = useState<ChatTab>('golive')
  const [whatsAppEnabled, setWhatsAppEnabled] = useState(false)
  const [whatsAppPrefs, setWhatsAppPrefs] = useState<WhatsAppPrefs>({
    ...WHATSAPP_PREFS_DEFAULT
  })
  const [whatsAppUnread, setWhatsAppUnread] = useState<ChatUnread>(CHAT_UNREAD_NONE)
  const [whatsAppFullscreen, setWhatsAppFullscreen] = useState(false)
  const golivePanelRef = useRef<HTMLDivElement | null>(null)
  const whatsappPanelRef = useRef<HTMLDivElement | null>(null)
  const activeRef = useRef(active)
  const activeTabRef = useRef<ChatTab>('golive')
  const whatsAppEnabledRef = useRef(false)
  const whatsAppPrefsRef = useRef<WhatsAppPrefs>({ ...WHATSAPP_PREFS_DEFAULT })

  const syncHistory = useCallback((): void => {
    try {
      const view = viewRef.current
      setCanGoBack(view?.canGoBack() ?? false)
      setCanGoForward(view?.canGoForward() ?? false)
    } catch {
      // Ainda não anexado ao DOM: o próximo evento de navegação atualiza.
    }
  }, [])

  /**
   * Lê o zoom efetivo do guest ao navegar. Se o Chromium tiver resetado o
   * valor no meio da navegação, reaplica a intenção atual em vez de perder o
   * zoom escolhido pelo usuário.
   */
  const syncZoomFromGuest = useCallback((): void => {
    const view = viewRef.current
    if (!view) return
    try {
      const actual = normalizeZoom(view.getZoomFactor())
      if (Math.abs(actual - zoomRef.current) > 0.001) {
        view.setZoomFactor(zoomRef.current)
        return
      }
      setZoom(actual)
    } catch {
      // Guest fora do DOM: o estado local continua sendo a intenção.
    }
  }, [])

  /** Publica uma mensagem curta na região viva; cada chamada é um anúncio. */
  const announce = useCallback((text: string): void => {
    announcementIdRef.current += 1
    setAnnouncement({ id: announcementIdRef.current, text })
  }, [])

  const applyZoom = useCallback(
    (next: number): void => {
      const value = normalizeZoom(next)
      zoomRef.current = value
      setZoom(value)
      announce(`Zoom ${Math.round(value * 100)}%`)
      try {
        viewRef.current?.setZoomFactor(value)
      } catch {
        // Guest fora do DOM: o valor é aplicado de novo quando ele retornar.
      }
    },
    [announce]
  )

  /** Mudo do guest: silencia TODO o áudio da sala, não o microfone do site. */
  const syncAudioMuted = useCallback((): void => {
    const view = viewRef.current
    if (!view) return
    try {
      const actual = view.isAudioMuted()
      mutedRef.current = actual
      setMuted(actual)
    } catch {
      // Guest fora do DOM: o estado local continua sendo a intenção.
    }
  }, [])

  const toggleMute = (): void => {
    const view = viewRef.current
    if (!view) return
    const next = !mutedRef.current
    try {
      view.setAudioMuted(next)
      // Confirma no guest: um WebContents morto não aplica a mudança.
      const applied = view.isAudioMuted()
      mutedRef.current = applied
      setMuted(applied)
      announce(applied ? 'Áudio silenciado' : 'Áudio ativado')
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  const showLinkStatus = useCallback(
    (status: 'copied' | 'error'): void => {
      setLinkStatus(status)
      announce(status === 'copied' ? 'Link copiado' : 'Falha ao copiar o link')
      if (linkStatusTimerRef.current !== null) {
        window.clearTimeout(linkStatusTimerRef.current)
      }
      linkStatusTimerRef.current = window.setTimeout(() => {
        linkStatusTimerRef.current = null
        setLinkStatus(null)
      }, 2_000)
    },
    [announce]
  )

  /**
   * Copia a URL atual do guest pelo main. Só https do site/login passa na
   * allowlist; a URL completa (que pode ter convite/token) nunca vai ao log —
   * o main registra apenas o tamanho do texto copiado.
   */
  const copyRoomLink = (): void => {
    const view = viewRef.current
    if (!view) return
    let url: string
    try {
      url = view.getURL()
    } catch {
      showLinkStatus('error')
      return
    }
    if (!isChatUrl(url) || !isChatNavigationUrl(url)) {
      showLinkStatus('error')
      return
    }
    void window.api
      .copyText(url)
      .then((result) => showLinkStatus(result.ok ? 'copied' : 'error'))
      .catch(() => showLinkStatus('error'))
  }

  const clearLoadTimer = useCallback((): void => {
    if (loadTimerRef.current !== null) {
      window.clearTimeout(loadTimerRef.current)
      loadTimerRef.current = null
    }
  }, [])

  const clearRetryTimer = useCallback((): void => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const startLoadTimer = useCallback((): void => {
    clearLoadTimer()
    loadTimerRef.current = window.setTimeout(() => {
      loadTimerRef.current = null
      setLoading(false)
      setFailure({
        kind: 'load',
        title: 'O Go Live demorou para responder',
        message: `A página não terminou de carregar em ${LOAD_TIMEOUT_MS / 1000} segundos. Verifique sua conexão e tente novamente.`
      })
      try {
        viewRef.current?.stop()
      } catch {
        // Guest fora do DOM: o erro já está visível e o retry recria/recarrega.
      }
    }, LOAD_TIMEOUT_MS)
  }, [clearLoadTimer])

  useEffect(() => {
    loadingRef.current = loading
  }, [loading])

  // Espelhos síncronos usados pelo handler de não lidas (assinado uma vez).
  useEffect(() => {
    activeRef.current = active
  }, [active])
  useEffect(() => {
    activeTabRef.current = activeTab
  }, [activeTab])
  useEffect(() => {
    whatsAppEnabledRef.current = whatsAppEnabled
  }, [whatsAppEnabled])
  useEffect(() => {
    whatsAppPrefsRef.current = whatsAppPrefs
  }, [whatsAppPrefs])

  // Erro visível: o foco vai para a ação de recuperação (Tentar novamente ou
  // Reiniciar Chat). Só na transição para o erro e com o Chat ativo — um
  // carregamento normal nunca move o foco do site.
  useEffect(() => {
    const previous = failureRef.current
    failureRef.current = failure
    if (!failure || previous === failure || !active) return
    const frame = window.requestAnimationFrame(() => {
      const action = errorActionRef.current
      if (action?.isConnected) action.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [failure, active])

  // `aria-describedby` dos modais do Chat: o `Modal` compartilhado já expõe o
  // título (`aria-labelledby`), mas não um slot de descrição. Cada modal marca
  // seu texto principal com `data-chat-modal-description`; aqui só ligamos o
  // ID ao diálogo aberto, sem criar um segundo padrão de modal.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const dialog = root.querySelector<HTMLElement>('[role="dialog"]')
    const description = dialog?.querySelector<HTMLElement>('[data-chat-modal-description]')
    const descriptionId = description?.id
    if (!dialog || !descriptionId) return
    dialog.setAttribute('aria-describedby', descriptionId)
    return () => dialog.removeAttribute('aria-describedby')
  }, [exitConfirm, clearSessionOpen, displayRequest])

  useEffect(() => {
    htmlFullscreenRef.current = htmlFullscreen
  }, [htmlFullscreen])

  // Assina o pedido do seletor de tela. O main guarda o callback pendente; a
  // resposta daqui só leva `requestId`, `sourceId` e `audio`. O `off` no
  // cleanup evita handler órfão quando o Chat é remontado (StrictMode/dev).
  useEffect(() => {
    window.api.onChatDisplayRequest((payload) => setDisplayRequest(payload))
    return () => {
      window.api.offChatDisplayRequest()
    }
  }, [])

  // Não lidas do WhatsApp: assina uma vez (o Chat fica montado). O payload é
  // revalidado; qualquer evento inválido é ignorado sem derrubar o Chat. O
  // título/conteúdo nunca chega aqui — só contagem/increased/focused.
  useEffect(() => {
    const off = window.api.onWhatsAppUnread((payload) => {
      if (!payload || typeof payload !== 'object') return
      const count = payload.count
      if (typeof count !== 'number' || !Number.isFinite(count) || count < 0 || count > 99) return
      if (typeof payload.hasUnread !== 'boolean') return
      if (typeof payload.increased !== 'boolean') return
      if (typeof payload.focused !== 'boolean') return

      setWhatsAppUnread({ count: Math.floor(count), hasUnread: payload.hasUnread })
      const prefs = whatsAppPrefsRef.current
      const tabVisible = activeRef.current && activeTabRef.current === 'whatsapp'
      if (
        shouldPlayWhatsAppNotification({
          increased: payload.increased,
          enabled: whatsAppEnabledRef.current,
          sound: prefs.sound,
          muted: prefs.muted,
          tabVisible,
          guestFocused: payload.focused
        })
      ) {
        playWhatsAppNotification()
      }
    })
    return off
  }, [])

  // O aviso "Link copiado" some sozinho; o timer não sobrevive ao desmonte.
  useEffect(
    () => () => {
      if (linkStatusTimerRef.current !== null) {
        window.clearTimeout(linkStatusTimerRef.current)
        linkStatusTimerRef.current = null
      }
    },
    []
  )

  /**
   * Saída segura da tela cheia: pede ao guest para sair do fullscreen HTML e
   * limpa o estado local, nesta ordem. Chamado pela troca de aba, pelo
   * desmonte/cleanup e por Esc com o foco no Hub; o `leave-html-full-screen`
   * do guest dispara a normalização da janela no main. O Esc com o foco no
   * guest é tratado no main (`before-input-event`).
   * Não chamamos a API de fullscreen da janela (`window.api`) aqui: o
   * Electron já sai do fullscreen nativo sozinho e o main normaliza a janela
   * na saída — a chamada duplicada deixava o caption não cliente
   * inconsistente e os cliques mapeados ~40 px acima do elemento.
   */
  const exitHtmlFullscreen = useCallback((): void => {
    htmlFullscreenRef.current = false
    setHtmlFullscreen(false)
    try {
      // `catch` no guest: se a página não estiver em fullscreen, a chamada
      // rejeita sem consequência; o estado do Hub já foi restaurado.
      void viewRef.current
        ?.executeJavaScript(
          `document.fullscreenElement && document.exitFullscreen
            ? document.exitFullscreen().catch(() => undefined)
            : undefined`
        )
        .catch(() => undefined)
    } catch {
      // Guest fora do DOM: o main normaliza a janela pelo leave-html-full-screen.
    }
  }, [])

  // Última sala: o main devolve só o pathname já normalizado. Revalidamos no
  // renderer (defesa em profundidade) e montamos o `src` ANTES de criar o
  // <webview>; qualquer valor inválido/ausente cai na URL inicial do site. O
  // mesmo retorno traz o toggle do bloqueador (ligado por padrão).
  useEffect(() => {
    let cancelled = false
    void window.api
      .getChatPreferences()
      .then((prefs) => {
        if (cancelled) return
        const lastPath = normalizeChatLastPath(prefs?.lastPath)
        const restored = lastPath ? `https://${CHAT_HOST}${lastPath}` : CHAT_URL
        setInitialSrc(isChatUrl(restored) ? restored : CHAT_URL)
        setAdBlockEnabled(prefs?.adBlock !== false)
        const whatsapp = normalizeWhatsAppPrefs(prefs?.whatsapp)
        setWhatsAppEnabled(whatsapp.enabled)
        setWhatsAppPrefs(whatsapp)
      })
      .catch(() => {
        if (!cancelled) setInitialSrc(CHAT_URL)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Contador de bloqueios é só desta execução do Hub (memória do main). Falha
  // ou valor estranho viram 0; o menu esconde o número nesse caso.
  useEffect(() => {
    let cancelled = false
    void window.api
      .getChatAdBlockStats()
      .then((stats) => {
        if (cancelled) return
        setAdBlockBlocked(normalizeAdBlockBlocked(stats?.blocked))
      })
      .catch(() => {
        // Contador acessório: não impede o Chat de abrir.
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !initialSrc) return

    // StrictMode monta/desmonta duas vezes no dev: remove qualquer guest
    // remanescente antes de criar o novo (evita webviews duplicados).
    host.querySelectorAll('webview').forEach((el) => el.remove())
    // Guest novo começa sem título até o site emitir `page-title-updated`.
    setRoomTitle(CHAT_TITLE_FALLBACK)

    const view = document.createElement('webview') as WebviewTag
    view.setAttribute('data-testid', 'chat-webview')
    // Nome acessível do conteúdo embutido: sem isso o leitor de tela anuncia
    // apenas um quadro sem contexto. `role="application"` NÃO é usado — ele
    // prenderia o leitor dentro do guest do site.
    view.setAttribute('title', 'Chat do Go Live')
    view.setAttribute('aria-label', 'Chat do Go Live')
    view.setAttribute('partition', CHAT_PARTITION)
    view.setAttribute('src', initialSrc)
    // `allowpopups` NÃO abre janela no Hub: o main nega todo popup e manda só
    // http/https/mailto para o navegador padrão (setWindowOpenHandler). Sem o
    // atributo, `window.open`/`target=_blank` são descartados antes do handler
    // e o link externo não abriria em lugar nenhum.
    view.setAttribute('allowpopups', '')
    view.className = 'h-full w-full'

    const showLoadFailure = (error: ChatLoadError): void => {
      clearLoadTimer()
      clearRetryTimer()
      setLoading(false)
      setFailure({ kind: 'load', title: 'Não foi possível abrir o Chat', message: error.message })
    }

    const handleStartLoading = (): void => {
      navigationFailedRef.current = false
      setLoading(true)
      setFailure((current) => (current?.kind === 'crash' ? current : null))
      startLoadTimer()
    }
    const handleFinishLoad = (): void => {
      if (navigationFailedRef.current) return
      // Só o carregamento concluído zera o contador: uma falha seguida de
      // `did-stop-loading` não pode reabrir as recargas automáticas.
      autoRetriesRef.current = 0
      clearLoadTimer()
      clearRetryTimer()
      setLoading(false)
      setFailure(null)
      setUnresponsive(false)
      syncHistory()
      syncZoomFromGuest()
    }
    const handleStopLoading = (): void => {
      clearLoadTimer()
      // Durante o intervalo entre recargas automáticas o overlay continua
      // visível; só encerra o "Carregando…" quando não há retry pendente.
      if (retryTimerRef.current === null) setLoading(false)
      syncHistory()
      syncZoomFromGuest()
    }
    const handleNavigate = (): void => {
      syncHistory()
      syncZoomFromGuest()
    }
    const handleFailLoad = (event: Electron.DidFailLoadEvent): void => {
      const error = describeChatLoadError(
        event.errorCode,
        event.errorDescription,
        event.isMainFrame
      )
      // -3 = ERR_ABORTED (navegação cancelada/substituída/iframe), não é falha
      // real da página principal e não deve cobrir o Chat.
      if (error.kind === 'aborted') return
      navigationFailedRef.current = true

      clearLoadTimer()
      if (!error.retryable || autoRetriesRef.current >= MAX_AUTO_RETRIES) {
        showLoadFailure(error)
        return
      }

      autoRetriesRef.current += 1
      setLoading(true)
      setFailure(null)
      clearRetryTimer()
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null
        // Garante um teto finito mesmo se a recarga não emitir eventos.
        startLoadTimer()
        try {
          // Sem cache: uma cópia antiga não pode mascarar a falha de rede que
          // acabou de acontecer (senão o retry "carrega" e o erro some).
          view.reloadIgnoringCache()
        } catch {
          showLoadFailure(error)
        }
      }, AUTO_RETRY_DELAY_MS)
    }
    const handleCrash = (): void => {
      navigationFailedRef.current = true
      clearLoadTimer()
      clearRetryTimer()
      autoRetriesRef.current = 0
      setLoading(false)
      setUnresponsive(false)
      setFailure(CRASH_FAILURE)
    }
    const handleUnresponsive = (): void => {
      setUnresponsive(true)
    }
    const handleResponsive = (): void => {
      setUnresponsive(false)
    }
    const handleRenderProcessGone = (): void => {
      handleCrash()
    }
    // Título da sala: só o texto limpo e limitado entra no subtítulo; mudanças
    // repetidas com o mesmo resultado não re-renderizam.
    const handleTitleUpdated = (event: Electron.PageTitleUpdatedEvent): void => {
      const next = cleanChatRoomTitle(event.title)
      setRoomTitle((current) => (current === next ? current : next))
    }
    // Tela cheia HTML do guest (vídeo/chamada): o Electron coloca a janela em
    // fullscreen sozinho; aqui só trocamos o layout para o guest ocupar tudo e
    // escondemos a moldura do Hub. `leave` devolve o layout original.
    const handleEnterHtmlFullscreen = (): void => {
      htmlFullscreenRef.current = true
      setHtmlFullscreen(true)
      // Sem chamar a API de fullscreen da janela: o Electron já coloca a janela
      // em fullscreen nativo sozinho no HTML fullscreen do guest, e o main
      // guarda o estado da janela na entrada e normaliza na saída — chamar de
      // novo duplicaria o caminho e quebraria o restore do caption não cliente.
    }
    const handleLeaveHtmlFullscreen = (): void => {
      // Esc no guest (ou `document.exitFullscreen`) encerra o fullscreen HTML;
      // a janela volta ao tamanho normal pelo main (normalização no
      // `leave-html-full-screen`), junto com o layout do Hub.
      htmlFullscreenRef.current = false
      setHtmlFullscreen(false)
    }

    view.addEventListener('did-start-loading', handleStartLoading)
    view.addEventListener('did-stop-loading', handleStopLoading)
    view.addEventListener('did-finish-load', handleFinishLoad)
    view.addEventListener('did-navigate', handleNavigate)
    view.addEventListener('did-navigate-in-page', handleNavigate)
    view.addEventListener('did-fail-load', handleFailLoad)
    view.addEventListener('page-title-updated', handleTitleUpdated)
    view.addEventListener('crashed', handleCrash)
    view.addEventListener('render-process-gone', handleRenderProcessGone)
    // `unresponsive`/`responsive` não estão na tipagem do WebviewTag no
    // Electron 28; o elemento herda `addEventListener` do HTMLElement e os
    // emite em runtime. Se não emitir, o crash continua coberto acima.
    const genericView = view as HTMLElement
    genericView.addEventListener('unresponsive', handleUnresponsive)
    genericView.addEventListener('responsive', handleResponsive)
    view.addEventListener('enter-html-full-screen', handleEnterHtmlFullscreen)
    view.addEventListener('leave-html-full-screen', handleLeaveHtmlFullscreen)

    viewRef.current = view
    host.appendChild(view)
    syncHistory()
    syncZoomFromGuest()
    syncAudioMuted()

    return () => {
      clearLoadTimer()
      clearRetryTimer()
      view.removeEventListener('did-start-loading', handleStartLoading)
      view.removeEventListener('did-stop-loading', handleStopLoading)
      view.removeEventListener('did-finish-load', handleFinishLoad)
      view.removeEventListener('did-navigate', handleNavigate)
      view.removeEventListener('did-navigate-in-page', handleNavigate)
      view.removeEventListener('did-fail-load', handleFailLoad)
      view.removeEventListener('page-title-updated', handleTitleUpdated)
      view.removeEventListener('crashed', handleCrash)
      view.removeEventListener('render-process-gone', handleRenderProcessGone)
      genericView.removeEventListener('unresponsive', handleUnresponsive)
      genericView.removeEventListener('responsive', handleResponsive)
      view.removeEventListener('enter-html-full-screen', handleEnterHtmlFullscreen)
      view.removeEventListener('leave-html-full-screen', handleLeaveHtmlFullscreen)
      // Guest recriado/removido: o layout volta ao normal; não deixamos o
      // estado de tela cheia preso a um webview que não existe mais. A janela
      // é normalizada pelo main no `leave-html-full-screen`, sem chamar a API
      // de fullscreen da janela.
      if (htmlFullscreenRef.current) {
        htmlFullscreenRef.current = false
        setHtmlFullscreen(false)
      }
      view.remove()
      viewRef.current = null
    }
  }, [
    syncHistory,
    syncZoomFromGuest,
    syncAudioMuted,
    initialSrc,
    viewVersion,
    startLoadTimer,
    clearLoadTimer,
    clearRetryTimer
  ])

  // T3 — offline/online. O aviso é uma faixa não bloqueante; uma página que
  // já terminou de carregar nunca é recarregada por um evento tardio. A única
  // recarga automática é para um carregamento que ficou preso offline.
  useEffect(() => {
    const handleOffline = (): void => {
      offlineRef.current = true
      onlineRecoveryRef.current = false
      setOffline(true)
    }
    const handleOnline = (): void => {
      const wasOffline = offlineRef.current
      offlineRef.current = false
      setOffline(false)
      if (!wasOffline || onlineRecoveryRef.current || !loadingRef.current) return
      onlineRecoveryRef.current = true
      startLoadTimer()
      try {
        // Recuperação de um carregamento preso: sem cache para não "voltar"
        // só com a cópia antiga da página.
        viewRef.current?.reloadIgnoringCache()
      } catch {
        // Guest fora do DOM: o usuário ainda pode usar "Tentar novamente".
      }
    }
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    return () => {
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [startLoadTimer])

  // Enquanto ativo, lembra o tamanho real do guest (inclui redimensionar a
  // janela). Não depende de `active` na recriação do webview: só observa.
  useEffect(() => {
    if (!active) return
    const host = hostRef.current
    if (!host) return
    const remember = (): void => {
      lastGuestSizeRef.current = { width: host.clientWidth, height: host.clientHeight }
    }
    remember()
    const observer = new ResizeObserver(remember)
    observer.observe(host)
    return () => observer.disconnect()
  }, [active])

  // Ao esconder, congela o tamanho do guest na última medida ativa. Sem isso
  // ele cresce (o <main> deixa de ser fullBleed) e o site pode clampar o
  // scroll; ao voltar, removemos o tamanho inline e ele volta a ocupar tudo.
  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (active) {
      view.style.removeProperty('width')
      view.style.removeProperty('height')
      return
    }
    const size = lastGuestSizeRef.current
    if (!size) return
    view.style.width = `${size.width}px`
    view.style.height = `${size.height}px`
  }, [active, viewVersion])

  // `inert` no host inativo: com opacidade quase zero o guest continuaria
  // focável por Tab e receberia teclado. O React 18 não tipa `inert` como
  // prop; aplica direto no DOM. Inativo continua `aria-hidden`.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    ;(root as HTMLElement & { inert: boolean }).inert = !active
  }, [active])

  // Painel inativo (aba ou página) fica fora do Tab/teclado. O guest continua
  // montado e do tamanho real; só opacidade/pointer-events/inert mudam.
  useEffect(() => {
    const golive = golivePanelRef.current
    if (golive) {
      ;(golive as HTMLElement & { inert: boolean }).inert = !active || activeTab !== 'golive'
    }
    const whatsapp = whatsappPanelRef.current
    if (whatsapp) {
      ;(whatsapp as HTMLElement & { inert: boolean }).inert = !active || activeTab !== 'whatsapp'
    }
  }, [active, activeTab, whatsAppEnabled])

  // Sair da aba do Go Live com tela cheia HTML aberta sairia do fullscreen com
  // o layout errado; encerra antes de esconder. O guest segue montado.
  useEffect(() => {
    if (activeTab === 'golive') return
    if (!htmlFullscreenRef.current) return
    exitHtmlFullscreen()
  }, [activeTab, exitHtmlFullscreen])

  // Ao voltar para o Chat (ex.: item do menu), o foco vai para o `<h1>` do
  // cabeçalho. O guest NÃO é focado automaticamente: ele retoma o teclado
  // quando o usuário clicar nele, sem roubar o foco de quem veio da topbar.
  useEffect(() => {
    const wasActive = wasActiveRef.current
    wasActiveRef.current = active
    if (!active || wasActive) return
    // Entrar no Chat é um gesto do usuário: aproveita para destravar o áudio do
    // aviso de WhatsApp antes do primeiro título.
    primeNotificationAudio()
    const frame = window.requestAnimationFrame(() => {
      if (headingRef.current?.isConnected) headingRef.current.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [active])

  // Trocar de aba com a tela cheia aberta sairia do fullscreen com o layout
  // errado (o root fica `fixed`); encerra antes de esconder. O guest continua
  // montado e a chamada segue em segundo plano.
  useEffect(() => {
    if (active) return
    if (!htmlFullscreenRef.current) return
    exitHtmlFullscreen()
  }, [active, exitHtmlFullscreen])

  // Esc com o foco no Hub (fora do guest) também sai. Com o foco dentro do
  // guest, o Chromium trata o Esc nativamente e emite `leave-html-full-screen`.
  useEffect(() => {
    if (!htmlFullscreen) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      exitHtmlFullscreen()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [htmlFullscreen, exitHtmlFullscreen])

  const goBack = (): void => {
    const view = viewRef.current
    if (!view) return
    try {
      if (view.canGoBack()) view.goBack()
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  /**
   * Avançar só usa o histórico interno do guest. O destino não é previsível
   * sem navegar, então o clique passa pela mesma confirmação do Voltar quando
   * o caminho atual é de sala.
   */
  const goForward = (): void => {
    const view = viewRef.current
    if (!view) return
    try {
      if (view.canGoForward()) view.goForward()
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  const retryLoad = useCallback((): void => {
    autoRetriesRef.current = 0
    setFailure(null)
    setLoading(true)
    const view = viewRef.current
    if (!view) {
      setViewVersion((version) => version + 1)
      return
    }
    startLoadTimer()
    try {
      // "Tentar novamente"/"Recarregar" é uma tentativa de recuperação: ignora
      // o cache para realmente buscar a página na rede.
      view.reloadIgnoringCache()
    } catch {
      setViewVersion((version) => version + 1)
    }
  }, [startLoadTimer])

  const restartChat = useCallback((): void => {
    autoRetriesRef.current = 0
    setFailure(null)
    setUnresponsive(false)
    setLoading(true)
    setViewVersion((version) => version + 1)
  }, [])

  const reload = (): void => {
    // Depois de um crash o WebContents está morto: recriar é a única saída.
    if (failure?.kind === 'crash') {
      restartChat()
      return
    }
    retryLoad()
  }

  const goHome = (): void => {
    if (failure?.kind === 'crash') {
      restartChat()
      return
    }
    autoRetriesRef.current = 0
    setFailure(null)
    setLoading(true)
    startLoadTimer()
    try {
      void viewRef.current?.loadURL(CHAT_URL).catch(() => {
        setViewVersion((version) => version + 1)
      })
    } catch {
      // Guest fora do DOM: recria e deixa o efeito carregar o src fixo.
      setViewVersion((version) => version + 1)
    }
  }

  /** Caminho atual do guest lido na hora do clique (a SPA muda sem reload). */
  const currentChatPathname = (): string => {
    try {
      return new URL(viewRef.current?.getURL() ?? '').pathname
    } catch {
      return ''
    }
  }

  /**
   * Sinal de mídia disponível sem IPC novo: `isCurrentlyAudible()` é `false`
   * com o usuário mudo ou silêncio total, então ele só reforça a heurística de
   * caminho — nunca é usado sozinho para provar que há chamada.
   */
  const isChatMediaActive = (): boolean => {
    try {
      return viewRef.current?.isCurrentlyAudible() ?? false
    } catch {
      return false
    }
  }

  /** Devolve o foco ao botão do cabeçalho que abriu o diálogo. */
  const restoreExitFocus = (): void => {
    const trigger = exitTriggerRef.current
    if (!trigger) return
    window.setTimeout(() => {
      if (trigger.isConnected) trigger.focus()
    }, 0)
  }

  const performExitAction = (action: ChatExitAction): void => {
    if (action === 'reload') {
      reload()
    } else if (action === 'home') {
      goHome()
    } else if (action === 'forward') {
      goForward()
    } else {
      goBack()
    }
  }

  /**
   * Ponto único dos botões de navegação: pergunta só quando o caminho é de
   * sala ou há áudio ativo. "Voltar" e "Avançar" não têm como prever o destino
   * sem navegar; quando o caminho atual é sala, confirmam preventivamente.
   * Sempre lê URL/mídia no clique, sem depender de eventos da SPA.
   */
  const requestExit = (action: ChatExitAction, trigger: HTMLButtonElement): void => {
    exitTriggerRef.current = trigger
    const needsConfirmation = shouldConfirmChatExit({
      pathname: currentChatPathname(),
      mediaActive: isChatMediaActive(),
      dismissed: exitDismissedRef.current
    })
    if (!needsConfirmation) {
      performExitAction(action)
      return
    }
    setExitConfirm(action)
  }

  const cancelExit = (): void => {
    setExitConfirm(null)
    restoreExitFocus()
  }

  const confirmExit = (dontAskAgain: boolean): void => {
    const action = exitConfirm
    if (!action) return
    if (dontAskAgain) exitDismissedRef.current = true
    setExitConfirm(null)
    performExitAction(action)
    restoreExitFocus()
  }

  /** Cancela ou confirma o pedido pendente; o modal fecha antes da IPC. */
  const respondDisplayRequest = useCallback(
    (sourceId: string | null, audio: boolean): void => {
      const request = displayRequest
      setDisplayRequest(null)
      if (!request) return
      void window.api
        .respondChatDisplayRequest({ requestId: request.requestId, sourceId, audio })
        .catch(() => undefined)
    },
    [displayRequest]
  )

  const cancelDisplayShare = (): void => respondDisplayRequest(null, false)

  const confirmDisplayShare = (sourceId: string, audio: boolean): void => {
    respondDisplayRequest(sourceId, audio)
  }

  const openInBrowser = (): void => {
    // Revalida no renderer mesmo sendo uma constante: o main já aplica a
    // allowlist de esquemas e nenhuma outra URL é enviada por este caminho.
    if (!isChatUrl(CHAT_URL)) return
    void window.api.openExternal(CHAT_URL)
  }

  const requestClearSession = (): void => {
    setClearSessionError(null)
    setClearSessionOpen(true)
  }

  const cancelClearSession = (): void => {
    // Enquanto o main limpa a partição, o modal não pode ser fechado.
    if (clearingSessionRef.current) return
    setClearSessionOpen(false)
    setClearSessionError(null)
  }

  /**
   * Limpa APENAS a sessão/cache do Chat no main e recria o guest em CHAT_URL.
   * O caminho da última sala é zerado pelo main; a recriação garante que o
   * próximo boot (e o próprio Chat) volte para `/groups`, sem cookies antigos.
   */
  const confirmClearSession = async (): Promise<void> => {
    if (clearingSessionRef.current) return
    clearingSessionRef.current = true
    setClearingSession(true)
    setClearSessionError(null)
    try {
      const result = await window.api.clearChatSession()
      if (!result?.ok) {
        setClearSessionError(
          result?.error ?? 'Não foi possível limpar a sessão do Chat. Tente novamente.'
        )
        return
      }

      setClearSessionOpen(false)
      autoRetriesRef.current = 0
      setFailure(null)
      setUnresponsive(false)
      setLoading(true)
      // `initialSrc` + `viewVersion` recriam o <webview> já apontando para a
      // URL inicial; não reutiliza o guest com a sessão recém-apagada.
      setInitialSrc(CHAT_URL)
      setViewVersion((version) => version + 1)
    } catch {
      setClearSessionError('Não foi possível limpar a sessão do Chat. Tente novamente.')
    } finally {
      clearingSessionRef.current = false
      setClearingSession(false)
    }
  }

  /**
   * Liga/desliga o bloqueador só na sessão do Chat. O main persiste a
   * preferência e mantém o contador em memória; em caso de falha a UI volta ao
   * estado anterior para não mostrar um valor que o bloqueador não aplica.
   */
  const toggleAdBlock = useCallback(
    async (enabled: boolean): Promise<void> => {
      setAdBlockEnabled(enabled)
      try {
        const result = await window.api.setChatAdBlock({ enabled })
        if (!result?.success) {
          setAdBlockEnabled(!enabled)
          announce('Não foi possível alterar o bloqueador de anúncios')
          return
        }
        announce(enabled ? 'Bloqueador de anúncios ligado' : 'Bloqueador de anúncios desligado')
      } catch {
        setAdBlockEnabled(!enabled)
        announce('Não foi possível alterar o bloqueador de anúncios')
        return
      }

      try {
        const stats = await window.api.getChatAdBlockStats()
        setAdBlockBlocked(normalizeAdBlockBlocked(stats?.blocked))
      } catch {
        // O toggle já foi aplicado; o contador se atualiza na próxima abertura.
      }
    },
    [announce]
  )

  /**
   * Liga/desliga o WhatsApp Web. Ligar mostra as abas, faz o prime do áudio
   * (gesto) e abre a aba do WhatsApp; desligar volta ao Go Live, limpa o badge
   * e desmonta o guest (cookies continuam na partição). Persistência otimista:
   * falha do store volta ao estado anterior e anuncia.
   */
  const toggleWhatsApp = useCallback(
    async (enabled: boolean): Promise<void> => {
      const previousTab = activeTabRef.current
      setWhatsAppEnabled(enabled)
      if (enabled) {
        primeNotificationAudio()
        setActiveTab('whatsapp')
      } else {
        setActiveTab('golive')
        setWhatsAppUnread(CHAT_UNREAD_NONE)
        setWhatsAppFullscreen(false)
      }
      try {
        const result = await window.api.setChatWhatsAppPrefs({ enabled })
        if (!result?.success) {
          setWhatsAppEnabled(!enabled)
          setActiveTab(previousTab)
          announce('Não foi possível alterar o WhatsApp Web')
          return
        }
        announce(enabled ? 'WhatsApp Web ligado' : 'WhatsApp Web desligado')
      } catch {
        setWhatsAppEnabled(!enabled)
        setActiveTab(previousTab)
        announce('Não foi possível alterar o WhatsApp Web')
      }
    },
    [announce]
  )

  /** Som de notificação do WhatsApp (persistido; independe do Big Picture). */
  const toggleWhatsAppSound = useCallback(
    async (enabled: boolean): Promise<void> => {
      const previous = whatsAppPrefsRef.current
      setWhatsAppPrefs({ ...previous, sound: enabled })
      try {
        const result = await window.api.setChatWhatsAppPrefs({ sound: enabled })
        if (!result?.success) {
          setWhatsAppPrefs(previous)
          announce('Não foi possível alterar o som do WhatsApp')
          return
        }
        announce(enabled ? 'Som do WhatsApp ligado' : 'Som do WhatsApp desligado')
      } catch {
        setWhatsAppPrefs(previous)
        announce('Não foi possível alterar o som do WhatsApp')
      }
    },
    [announce]
  )

  /** Silencia o áudio do guest e o som do Hub; o badge continua. */
  const toggleWhatsAppMuted = useCallback(
    async (enabled: boolean): Promise<void> => {
      const previous = whatsAppPrefsRef.current
      setWhatsAppPrefs({ ...previous, muted: enabled })
      try {
        const result = await window.api.setChatWhatsAppPrefs({ muted: enabled })
        if (!result?.success) {
          setWhatsAppPrefs(previous)
          announce('Não foi possível alterar o silêncio do WhatsApp')
          return
        }
        announce(enabled ? 'WhatsApp silenciado' : 'Áudio do WhatsApp ativado')
      } catch {
        setWhatsAppPrefs(previous)
        announce('Não foi possível alterar o silêncio do WhatsApp')
      }
    },
    [announce]
  )

  const selectTab = useCallback((tab: ChatTab): void => {
    if (tab === 'whatsapp') primeNotificationAudio()
    setActiveTab(tab)
  }, [])

  const handleWhatsAppFullscreenChange = useCallback((value: boolean): void => {
    setWhatsAppFullscreen(value)
  }, [])

  // Inativo continua no DOM com tamanho real e opacidade quase zero (nunca
  // `display:none`/`visibility:hidden`/`content-visibility:hidden` nem fora do
  // DOM): o guest não é redimensionado a 0×0 nem deixa de compor, e o site
  // não enxerga a página como oculta. `absolute` tira do fluxo para não
  // interferir no layout/rolagem da página visível; `pointer-events-none` e
  // `inert` (no efeito acima) bloqueiam mouse/teclado. Opacidade 0.001 (e não
  // 0) mantém o layer composto pelo Chromium.
  const zoomPercent = Math.round(zoom * 100)
  const fullscreenActive = htmlFullscreen || whatsAppFullscreen
  const rootClassName = !active
    ? 'pointer-events-none absolute inset-0 flex h-full min-h-0 w-full flex-col opacity-[0.001]'
    : fullscreenActive
      ? 'fixed inset-0 z-[200] flex min-h-0 w-full flex-col bg-black'
      : 'flex h-full min-h-0 w-full flex-col'

  /** Painel de guest: o inativo mantém tamanho real, só sai de foco/ponteiro. */
  const guestPanelClassName = (tab: ChatTab): string =>
    activeTab === tab
      ? 'absolute inset-0 h-full w-full'
      : 'pointer-events-none absolute inset-0 h-full w-full opacity-[0.001]'
  const activeSubtitle = activeTab === 'whatsapp' ? 'WhatsApp Web' : roomTitle

  return (
    <div ref={rootRef} data-testid="chat-root" className={rootClassName} aria-hidden={!active}>
      {!htmlFullscreen && (
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-3 py-2.5 sm:px-4 sm:py-3"
          data-testid="chat-header"
        >
          <div className="min-w-0 flex-1">
            <h1
              id={titleId}
              ref={headingRef}
              tabIndex={-1}
              className="text-sm font-semibold text-ink-primary"
            >
              Chat
            </h1>
            <p
              className="truncate text-xs text-ink-tertiary"
              data-testid="chat-room-title"
              title={activeSubtitle}
            >
              {activeSubtitle}
            </p>
          </div>
          {/* Primários com texto em ≥1280 px; abaixo disso só o ícone, sempre
              com aria-label/title. Nada quebra linha nem cria overflow. */}
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {activeTab === 'golive' && (
              <>
                <div
                  className="flex items-center gap-0.5"
                  role="group"
                  aria-label="Navegação do Chat"
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Voltar"
                    title="Voltar"
                    onClick={(event) => requestExit('back', event.currentTarget)}
                    disabled={!canGoBack}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span className="hidden lg:inline">Voltar</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Avançar"
                    title="Avançar"
                    onClick={(event) => requestExit('forward', event.currentTarget)}
                    disabled={!canGoForward}
                  >
                    <ArrowRight size={14} aria-hidden="true" />
                    <span className="hidden lg:inline">Avançar</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Recarregar"
                    title="Recarregar"
                    onClick={(event) => requestExit('reload', event.currentTarget)}
                  >
                    <RotateCw size={14} aria-hidden="true" />
                    <span className="hidden lg:inline">Recarregar</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Início"
                    title="Início"
                    onClick={(event) => requestExit('home', event.currentTarget)}
                  >
                    <Home size={14} aria-hidden="true" />
                    <span className="hidden lg:inline">Início</span>
                  </Button>
                </div>
                <span className="h-5 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />
                <div
                  className="flex items-center gap-0.5"
                  role="group"
                  aria-label="Controles do Chat"
                >
                  <div
                    className="flex items-center gap-0.5"
                    role="group"
                    aria-label="Zoom do Chat"
                    data-testid="chat-zoom-controls"
                  >
                    <IconButton
                      size="sm"
                      aria-label="Diminuir zoom"
                      title="Diminuir zoom"
                      data-testid="chat-zoom-out"
                      onClick={() => applyZoom(zoomRef.current - ZOOM_STEP)}
                      disabled={zoom <= ZOOM_MIN}
                    >
                      <Minus size={14} aria-hidden="true" />
                    </IconButton>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-w-[3.25rem] px-1.5 text-[11px] normal-case tracking-normal"
                      aria-label={`Zoom atual: ${zoomPercent}%. Restaurar para 100%`}
                      title={`Zoom atual: ${zoomPercent}%. Restaurar para 100%`}
                      data-testid="chat-zoom-reset"
                      onClick={() => applyZoom(1)}
                    >
                      {zoomPercent}%
                    </Button>
                    <IconButton
                      size="sm"
                      aria-label="Aumentar zoom"
                      title="Aumentar zoom"
                      data-testid="chat-zoom-in"
                      onClick={() => applyZoom(zoomRef.current + ZOOM_STEP)}
                      disabled={zoom >= ZOOM_MAX}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </IconButton>
                  </div>
                  <IconButton
                    size="sm"
                    aria-label={muted ? 'Ativar o áudio do Chat' : 'Silenciar todo o áudio do Chat'}
                    title={
                      muted
                        ? 'Ativar o áudio do Chat'
                        : 'Silenciar todo o áudio do Chat (não é o microfone do site)'
                    }
                    aria-pressed={muted}
                    data-testid="chat-mute"
                    onClick={toggleMute}
                  >
                    {muted ? (
                      <VolumeX size={14} aria-hidden="true" />
                    ) : (
                      <Volume2 size={14} aria-hidden="true" />
                    )}
                  </IconButton>
                  <IconButton
                    size="sm"
                    aria-label="Copiar link da sala"
                    title="Copiar link da sala"
                    data-testid="chat-copy-link"
                    onClick={copyRoomLink}
                  >
                    <Copy size={14} aria-hidden="true" />
                  </IconButton>
                  {linkStatus && (
                    <span
                      data-testid="chat-link-status"
                      className="whitespace-nowrap text-[10px] text-ink-tertiary"
                    >
                      {linkStatus === 'copied' ? 'Link copiado' : 'Falha ao copiar o link'}
                    </span>
                  )}
                </div>
              </>
            )}
            <ChatOptionsMenu
              disabled={clearingSession}
              adBlockEnabled={adBlockEnabled}
              adBlockBlocked={adBlockBlocked}
              whatsAppEnabled={whatsAppEnabled}
              whatsAppSound={whatsAppPrefs.sound}
              whatsAppMuted={whatsAppPrefs.muted}
              onToggleAdBlock={toggleAdBlock}
              onToggleWhatsApp={toggleWhatsApp}
              onToggleWhatsAppSound={toggleWhatsAppSound}
              onToggleWhatsAppMuted={toggleWhatsAppMuted}
              onOpenInBrowser={openInBrowser}
              onClearSession={requestClearSession}
            />
          </div>
        </div>
      )}

      {whatsAppEnabled && !fullscreenActive && (
        <ChatTabBar activeTab={activeTab} onSelect={selectTab} whatsAppUnread={whatsAppUnread} />
      )}

      {/* Região viva única e curta: anuncia só transições de zoom, mudo e
          cópia de link, sem repetir o conteúdo a cada render. */}
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="chat-live-status"
        className="sr-only"
      >
        {announcement?.text ?? ''}
      </span>

      {!fullscreenActive && offline && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chat-offline"
          className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-surface-sunken px-4 py-2 text-xs text-ink-secondary"
        >
          <WifiOff size={14} aria-hidden="true" />
          Você está sem conexão. O Chat tentará reconectar quando a rede voltar.
        </div>
      )}

      {!fullscreenActive && unresponsive && !failure && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chat-unresponsive"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-bg px-4 py-2 text-xs text-ink-secondary"
        >
          <span>O Chat não está respondendo. Você pode reiniciá-lo sem fechar o Hub.</span>
          <Button size="sm" variant="ghost" onClick={restartChat}>
            Reiniciar Chat
          </Button>
        </div>
      )}

      <div className="relative flex-1 min-h-0 w-full h-full">
        <div
          ref={golivePanelRef}
          id="chat-golive-panel"
          role={whatsAppEnabled ? 'tabpanel' : 'region'}
          aria-labelledby={whatsAppEnabled ? 'chat-tab-golive' : titleId}
          aria-hidden={!active || activeTab !== 'golive'}
          data-testid="chat-golive-panel"
          className={guestPanelClassName('golive')}
        >
          <div
            ref={hostRef}
            role="region"
            aria-labelledby={fullscreenActive ? undefined : titleId}
            aria-label={fullscreenActive ? 'Chat do Go Live' : undefined}
            data-testid="chat-guest-host"
            className="relative h-full w-full"
          >
            {failure && (
              <div
                role="alert"
                data-testid="chat-error"
                className="absolute inset-0 z-10 flex items-center justify-center bg-surface-1 p-6"
              >
                <Card className="flex w-full max-w-xl flex-col items-center gap-3 border-danger-border p-10 text-center">
                  <AlertTriangle size={32} aria-hidden="true" className="text-danger" />
                  <h3 className="text-sm font-semibold text-ink-primary">{failure.title}</h3>
                  <p className="max-w-lg text-xs leading-relaxed text-ink-secondary">
                    {failure.message}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                    {failure.kind === 'crash' ? (
                      <Button
                        ref={errorActionRef}
                        variant="secondary"
                        data-testid="chat-restart"
                        onClick={restartChat}
                      >
                        Reiniciar Chat
                      </Button>
                    ) : (
                      <Button
                        ref={errorActionRef}
                        variant="secondary"
                        data-testid="chat-retry"
                        onClick={retryLoad}
                      >
                        Tentar novamente
                      </Button>
                    )}
                    <Button variant="ghost" data-testid="chat-open-browser" onClick={openInBrowser}>
                      <ExternalLink size={14} aria-hidden="true" />
                      Abrir no navegador
                    </Button>
                  </div>
                </Card>
              </div>
            )}

            {loading && !failure && (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                data-testid="chat-loading"
                className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-surface-1"
              >
                {/* O status externo anuncia o texto; o spinner não duplica o anúncio. */}
                <span aria-hidden="true">
                  <Spinner size={28} label="Carregando o Go Live" />
                </span>
                <p className="text-sm text-ink-secondary">Carregando o Go Live…</p>
              </div>
            )}
          </div>
        </div>

        {whatsAppEnabled && (
          <div
            ref={whatsappPanelRef}
            id="chat-whatsapp-panel"
            role="tabpanel"
            aria-labelledby="chat-tab-whatsapp"
            aria-hidden={!active || activeTab !== 'whatsapp'}
            data-testid="chat-whatsapp-panel"
            className={guestPanelClassName('whatsapp')}
          >
            <ChatWhatsAppGuest
              active={active && activeTab === 'whatsapp'}
              muted={whatsAppPrefs.muted}
              onFullscreenChange={handleWhatsAppFullscreenChange}
            />
          </div>
        )}
      </div>

      {/* Irmão do host: abrir/fechar o diálogo não recria nem desmonta o
          <webview>; a chamada continua viva atrás do modal. */}
      {exitConfirm && (
        <ChatExitConfirmModal action={exitConfirm} onCancel={cancelExit} onConfirm={confirmExit} />
      )}

      {/* Limpeza da sessão: irmão do host, então confirmar não desmonta o
          <webview> antes da hora; ao concluir, o próprio estado recria o guest. */}
      {clearSessionOpen && (
        <ChatClearSessionModal
          busy={clearingSession}
          error={clearSessionError}
          onCancel={cancelClearSession}
          onConfirm={() => {
            void confirmClearSession()
          }}
        />
      )}

      {/* Seletor de compartilhamento de tela: irmão do host, não recria o
          <webview>. A chave por pedido garante seleção/áudio novos a cada
          getDisplayMedia, mesmo se o anterior ainda estiver aberto. */}
      {displayRequest && (
        <ChatScreenShareModal
          key={displayRequest.requestId}
          request={displayRequest}
          onCancel={cancelDisplayShare}
          onShare={confirmDisplayShare}
        />
      )}
    </div>
  )
}
