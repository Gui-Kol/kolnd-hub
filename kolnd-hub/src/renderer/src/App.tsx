import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle } from 'lucide-react'
import { useReducedMotion } from './lib/motion'
import { FocusModeProvider } from './lib/focusMode'
import { useFocusAutoExit } from './hooks/useFocusAutoExit'
import { useGameSuspension } from './hooks/useGameSuspension'
import { Button, Modal, Toast } from './components/ui'
import { Layout } from './components/Layout'
import { ChatUnreadProvider } from './components/Topbar'
import { BigPicture } from './components/bigPicture/BigPicture'
import type { BigPicturePhase } from './components/bigPicture/BigPicture'
import { Dashboard } from './components/Dashboard'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LoadingScreen } from './components/LoadingScreen'
import { apps as defaultApps } from './config/apps'
import type { ReleaseInfo, UpdateCheckResult } from '../../shared/updates'
import { DEFAULT_FOCUS_MODE, type FocusModeConfig } from '../../shared/shortcuts'
import { isValidBigPictureCapture } from '../../shared/bigPicture'
import { CHAT_UNREAD_MAX, CHAT_UNREAD_NONE, type ChatUnread } from '../../shared/chat'
import { isHubUiCommand, type SettingsSectionId } from '../../shared/hubControl'
import { USAGE_PAGES } from '../../shared/usage'
import {
  AppConfig,
  AppState,
  Page,
  SystemProcess,
  ImportanceLevel,
  StartupItem,
  StartupToggleResult,
  Game,
  IMPORTANCE_LABELS,
  SaudeOpenPayload
} from './types'
import { executableName, classifyImportance } from './lib/startup'
import { resolveAppState, withoutAppProcesses } from './lib/appState'
import {
  loadAppConfigs,
  saveAppConfigs,
  loadImportanceMap,
  loadAppSections,
  saveAppSections
} from './lib/hubConfig'
import type { AppSection } from '../../shared/sections'
import { once } from './lib/once'

// Code splitting: páginas fora da inicial viajam em chunks próprios, carregados
// só quando visitadas (o boot deixa de pagar Settings/Inicialização inteiros).
// Fallback `null`: nenhum spinner/texto novo — a transição de página existente
// continua idêntica.
const Settings = lazy(() => import('./components/Settings').then((m) => ({ default: m.Settings })))
const Inicializacao = lazy(() =>
  import('./components/Inicializacao').then((m) => ({ default: m.Inicializacao }))
)
const Biblioteca = lazy(() =>
  import('./components/Biblioteca').then((m) => ({ default: m.Biblioteca }))
)
const Chat = lazy(() => import('./components/Chat').then((m) => ({ default: m.Chat })))
const FirstRunInstall = lazy(() =>
  import('./components/FirstRunInstall').then((m) => ({ default: m.FirstRunInstall }))
)
const GlobalSearch = lazy(() =>
  import('./components/GlobalSearch').then((m) => ({ default: m.GlobalSearch }))
)
const UpdateBanner = lazy(() =>
  import('./components/UpdateBanner').then((m) => ({ default: m.UpdateBanner }))
)
const WhatsNewModal = lazy(() =>
  import('./components/WhatsNewModal').then((m) => ({ default: m.WhatsNewModal }))
)
// Board standalone do Organizador (task v1.4.5/05). A página do Absolem (task
// 04) embute o mesmo componente na aba Tarefas; esta rota permite abrir o
// quadro sozinho por URL (`#/organizador` ou `?page=organizador`).
const KanbanBoard = lazy(() =>
  import('./components/organizer/KanbanBoard').then((m) => ({ default: m.KanbanBoard }))
)

// Página do Absolem (task v1.4.5/04) — status, visão geral, tarefas (Kanban) e configurações.
const AbsolemPage = lazy(() =>
  import('./components/AbsolemPage').then((m) => ({ default: m.AbsolemPage }))
)

// Uma consulta por processo (StrictMode no dev monta o init duas vezes): o main
// paga WMI/PowerShell caro para o nome do PC e para a lista de inicialização.
const systemPcNameOnce = once(() => window.api.systemPcName())
const startupListOnce = once(() => window.api.startupList())

interface Notice {
  id: number
  text: string
  kind?: 'success' | 'error' | 'info'
}

/** Fases do Big Picture no App: `hidden` = shell normal. */
type BigPictureState = 'hidden' | BigPicturePhase

function isFirstRunFromQuery(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('first-run') === '1'
  } catch {
    return false
  }
}

/** `--bigpicture`: o main abre a janela com a query e o App pede a entrada. */
function isBigPictureFromQuery(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    return params.get('bigpicture') === '1'
  } catch {
    return false
  }
}

/**
 * Rota standalone do Kanban (task 05). A navegação principal continua por
 * `Page`; a task 04 é quem adiciona o menu do Absolem e embute o board. Aqui
 * aceitamos `#/organizador` e `?page=organizador` para abrir o quadro direto.
 */
function isOrganizerRoute(): boolean {
  try {
    const hash = window.location.hash.replace(/^#\/?/, '').toLocaleLowerCase('pt-BR')
    if (hash === 'organizador') return true
    const params = new URLSearchParams(window.location.search)
    return params.get('page') === 'organizador'
  } catch {
    return false
  }
}

/** O renderer não confia no IPC: valida o estado de foco antes de aplicar. */
function isFocusModeConfig(value: unknown): value is FocusModeConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const config = value as Record<string, unknown>
  return typeof config.ativo === 'boolean' && typeof config.sairNoFimDoJogo === 'boolean'
}

/**
 * Uma consulta por processo, compartilhada entre montagens (StrictMode dev
 * executa o efeito duas vezes; um GET só evita gastar rate limit do GitHub).
 */
let pendingUpdateCheck: Promise<UpdateCheckResult> | null = null
let pendingWhatsNew: Promise<{ release: ReleaseInfo | null }> | null = null

/** Apps padrão cujo ícone é extraído do próprio .exe (não o emoji do config). */
const DEFAULT_ICON_APP_IDS = new Set(['absolem', 'kloud-games'])

/** ID do Absolem — usado para filtrar da lista de ferramentas visíveis (Dashboard/busca)
 * mas mantendo o app lançável e com página própria. */
const ABSCOLEM_APP_ID = 'absolem'

/**
 * Verifica se um app deve aparecer na lista de ferramentas (Dashboard, busca global).
 * Absolem tem página dedicada — não aparece como "ferramenta", mas continua lançável.
 */
function isToolVisible(app: AppConfig): boolean {
  return app.id !== ABSCOLEM_APP_ID
}

/** Ícone já materializado (emoji do config não casa com este padrão). */
const DATA_ICON_PATTERN = /^data:image\//

function checkForUpdatesOnce(): Promise<UpdateCheckResult> {
  pendingUpdateCheck ??= Promise.resolve()
    .then(() => window.api.checkForUpdates())
    .catch((): UpdateCheckResult => ({
      ok: false,
      release: null,
      updateAvailable: false,
      canAutoInstall: false
    }))
  return pendingUpdateCheck
}

/**
 * Uma consulta por processo: o main decide se há novidades (versão instalada
 * mais nova que a última exibida) e devolve as notas. A promise é compartilhada
 * para o StrictMode do dev não pedir duas vezes nem duplicar o registro.
 */
function checkWhatsNewOnce(): Promise<{ release: ReleaseInfo | null }> {
  pendingWhatsNew ??= Promise.resolve()
    .then(() => window.api.whatsNew())
    .catch((): { release: ReleaseInfo | null } => ({ release: null }))
  return pendingWhatsNew
}

function App(): JSX.Element {
  // Toast de aviso decorativo vira fade curto com reduce (SO ou modo foco).
  const systemReduced = useReducedMotion()
  // Suspensão por jogo: usada só para adiar a checagem automática de atualização
  // na abertura (1×), nunca para repetir a checagem a cada retomada.
  const { loading: gameSuspensionLoading, suspended: gameSuspended } = useGameSuspension()
  const [currentPage, setCurrentPage] = useState<Page>('dashboard')
  // Rota standalone do Kanban (task 05): não altera o enum `Page` usado pela
  // navegação/topbar; qualquer clique de navegação normal fecha a rota.
  const [organizerRoute, setOrganizerRoute] = useState<boolean>(isOrganizerRoute)
  // Pedidos do controle local (task v1.4.5/03). `null` = nada pendente; o
  // componente consumidor avisa para limpar e um remount não reabre sozinho.
  const [settingsOpenRequest, setSettingsOpenRequest] = useState<{
    section: SettingsSectionId
    seq: number
  } | null>(null)
  const [libraryCanRunRequest, setLibraryCanRunRequest] = useState<number | null>(null)
  const [absolemTabRequest, setAbsolemTabRequest] = useState<{
    tab: 'overview' | 'tasks'
    seq: number
  } | null>(null)
  const [appStates, setAppStates] = useState<Record<string, AppState>>({})
  const [apps, setApps] = useState<AppConfig[]>(defaultApps)
  // `true` quando o store já respondeu (evita extrair ícone do default e ser
  // sobrescrito pela config salva logo em seguida).
  const [appsLoaded, setAppsLoaded] = useState(false)
  // Tabelas personalizadas da página Ferramentas (vazio até a leitura do store).
  const [sections, setSections] = useState<AppSection[]>([])
  const [notice, setNotice] = useState<Notice | null>(null)
  // Modo foco: espelho do main. Vale no shell inteiro (motion, badge, toasts)
  // e sobrevive ao reinício pelo electron-store.
  const [focusMode, setFocusMode] = useState<FocusModeConfig>(DEFAULT_FOCUS_MODE)
  // A loading screen só sai quando DOIS eventos ocorreram:
  //  1. os dados essenciais terminaram de carregar (perfil, inicialização, status);
  //  2. a animação de carregamento concluiu (evita que a tela suma num flash).
  const [dataReady, setDataReady] = useState(false)
  const [animationDone, setAnimationDone] = useState(false)
  const isLoading = !dataReady || !animationDone
  const handleLoadingReady = useCallback((): void => setAnimationDone(true), [])
  const [pcName, setPcName] = useState<string | null>(null)
  const [bgProcesses, setBgProcesses] = useState<SystemProcess[]>([])
  // Paradas em andamento (UI otimista): o card mostra "Parando…" e o botão
  // bloqueia novos cliques até o main confirmar. O ref evita disparar duas
  // paradas antes do próximo render.
  const [stoppingAppIds, setStoppingAppIds] = useState<ReadonlySet<string>>(() => new Set())
  const stoppingAppIdsRef = useRef<Set<string>>(new Set())
  const [startupItems, setStartupItems] = useState<StartupItem[]>([])
  const [startupImportance, setStartupImportance] = useState<Record<string, ImportanceLevel>>({})
  // Primeira leitura da inicialização ainda em andamento (lista cheia de
  // LoadingState em vez de "nenhum item").
  const [startupLoading, setStartupLoading] = useState(true)
  const [isFirstRun, setIsFirstRun] = useState<boolean>(isFirstRunFromQuery())
  const [exitModalOpen, setExitModalOpen] = useState<boolean>(false)
  // Atualização do app: release nova no GitHub (uma consulta por abertura) e
  // "adiar" só para esta sessão — a próxima abertura avisa de novo.
  const [updateInfo, setUpdateInfo] = useState<{
    release: ReleaseInfo
    canAutoInstall: boolean
  } | null>(null)
  const [updateDismissed, setUpdateDismissed] = useState(false)
  // "Novidades" da versão recém-instalada ou da última release (botão da barra
  // superior). Só a versão instalada é registrada no main; abrir manualmente não
  // marca nada como visto. Aparece uma vez, no centro da janela.
  const [whatsNewView, setWhatsNewView] = useState<{
    release: ReleaseInfo
    source: 'installed' | 'latest'
  } | null>(null)
  // Busca global (atalho "/"): overlay discreto com apps + jogos.
  const [searchOpen, setSearchOpen] = useState<boolean>(false)
  // Big Picture: overlay fixo sobre o shell. O Layout (e o <webview> do Chat)
  // continua montado atrás — sem display:none, preservando login/sala.
  const [bigPicture, setBigPicture] = useState<BigPictureState>('hidden')
  // Captura efêmera da janela para a desintegração de entrada. Vive só em
  // memória, é validada aqui (o renderer não confia no IPC) e some ao entrar
  // de fato no modo ou ao sair.
  const [bigPictureCapture, setBigPictureCapture] = useState<string | null>(null)
  // Chat (Go Live): monta na primeira visita e nunca desmonta — trocar de aba
  // esconde o guest em vez de destruí-lo, preservando login/posição no site.
  const [chatStarted, setChatStarted] = useState<boolean>(false)
  // Não lidas do Chat (só sessão): chegam do main pelo título do site, nunca
  // com o título em si. Zero ao abrir o Chat e ocultas enquanto ele está ativo.
  const [chatUnread, setChatUnread] = useState<ChatUnread>(CHAT_UNREAD_NONE)
  // Clique da notificação de saúde: { section, seq }. A `seq` força reaplicar a
  // seção mesmo quando o pedido é o mesmo de antes.
  const [saudeOpenRequest, setSaudeOpenRequest] = useState<{
    section: SaudeOpenPayload['section']
    seq: number
  } | null>(null)
  // Espelho síncrono da página atual para o callback IPC não depender do render.
  const currentPageRef = useRef<Page>(currentPage)
  // Espelhos do Big Picture: o callback de tela cheia precisa da fase atual sem
  // esperar um novo render, e o clique duplo na topbar não pode chamar o IPC 2×.
  const bigPictureRef = useRef<BigPictureState>('hidden')
  const bigPicturePendingRef = useRef(false)
  // Entrada automática por --bigpicture: a query é lida uma vez no mount e o
  // guard garante uma única chamada (StrictMode/re-renders não duplicam).
  const bigPictureFromCliRef = useRef(isBigPictureFromQuery())
  const bigPictureAutoEnterRef = useRef(false)
  // Wrapper do Layout: recebe inert/aria-hidden/pointer-events enquanto o
  // overlay está montado (o Layout em si nunca desmonta).
  const shellRef = useRef<HTMLDivElement | null>(null)
  // Garante que o autostart do Kloud Games seja avaliado uma única vez por
  // sessão (StrictMode invoca os efeitos duas vezes em dev).
  const kloudAutoLaunchTriedRef = useRef(false)
  // Checagem automática de atualização: 1× por abertura, adiada enquanto a
  // suspensão por jogo está ativa (a manual continua funcionando).
  const updateCheckStartedRef = useRef(false)
  const closeExitModal = useCallback((): void => setExitModalOpen(false), [])
  // Fechar o toast é estável (o primitivo <Toast/> gerencia o timer de 7 s;
  // identidade estável evita resetar o auto-dismiss a cada render do App).
  const closeNotice = useCallback((): void => setNotice(null), [])
  const focusActive = focusMode.ativo
  // `useReducedMotion` no topo já cobre o SO; somamos o foco estado local
  // porque o App fica ACIMA do provider que entrega o contexto às telas.
  const reduced = systemReduced || focusActive

  // Navegação: a primeira ida ao Chat monta o <webview>; depois disso ele nunca
  // desmonta — trocar de aba só alterna a visibilidade (preserva sessão/scroll).
  const navigate = useCallback((page: Page): void => {
    // Navegação normal sai da rota standalone do Kanban e limpa a marca da URL.
    setOrganizerRoute(false)
    if (window.location.hash.replace(/^#\/?/, '').toLocaleLowerCase('pt-BR') === 'organizador') {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    }
    if (page === 'chat') {
      setChatStarted(true)
      // Abrir o Chat marca as não lidas como vistas no Hub; o próximo título do
      // site reflete a leitura real. O contador nunca vai para o store.
      setChatUnread(CHAT_UNREAD_NONE)
    }
    currentPageRef.current = page
    setCurrentPage(page)
  }, [])

  // Rota standalone: acompanha mudanças de hash feitas fora do app (dev/web).
  useEffect(() => {
    const onRouteChange = (): void => setOrganizerRoute(isOrganizerRoute())
    window.addEventListener('hashchange', onRouteChange)
    return (): void => window.removeEventListener('hashchange', onRouteChange)
  }, [])

  // Consumo dos pedidos de UI: identidade estável para não repetir o efeito
  // do componente a cada render do App.
  const consumeSettingsOpen = useCallback((): void => setSettingsOpenRequest(null), [])
  const consumeLibraryCanRun = useCallback((): void => setLibraryCanRunRequest(null), [])
  const consumeAbsolemTab = useCallback((): void => setAbsolemTabRequest(null), [])

  // Mantém o espelho da fase para os callbacks IPC (tela cheia) sem depender
  // do render seguinte.
  useEffect(() => {
    bigPictureRef.current = bigPicture
  }, [bigPicture])

  // Entrada no Big Picture: valida o shell, fecha overlays que prenderiam o
  // foco atrás e só monta a transição depois que o main confirmou a tela cheia.
  const handleEnterBigPicture = useCallback(async (): Promise<void> => {
    if (isFirstRun || isLoading || exitModalOpen || searchOpen) return
    if (bigPictureRef.current !== 'hidden' || bigPicturePendingRef.current) return

    bigPicturePendingRef.current = true
    setSearchOpen(false)
    setExitModalOpen(false)

    try {
      const result = await window.api.bigPictureEnter()
      if (!result.ok) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível abrir o Big Picture: ${result.error ?? 'erro desconhecido'}`,
          kind: 'error'
        })
        return
      }
      setBigPictureCapture(
        isValidBigPictureCapture(result.captureDataUrl) ? result.captureDataUrl : null
      )
      setBigPicture('entering')
    } catch (err) {
      setNotice({
        id: Date.now(),
        text: `Não foi possível abrir o Big Picture: ${
          err instanceof Error ? err.message : String(err)
        }`,
        kind: 'error'
      })
    } finally {
      bigPicturePendingRef.current = false
    }
  }, [isFirstRun, isLoading, exitModalOpen, searchOpen])

  // Saída: idempotente — Esc repetido/B não relança a animação. A chamada ao
  // main só acontece depois que o shell avisa que a transição terminou.
  const handleExitBigPicture = useCallback((): void => {
    setBigPicture((current) =>
      current === 'hidden' || current === 'exiting' ? current : 'exiting'
    )
  }, [])

  const handleBigPictureEntered = useCallback((): void => {
    setBigPicture((current) => (current === 'entering' ? 'active' : current))
    // A captura não é descartada aqui: a saída v3 usa a MESMA tela do app como
    // textura A (B→A). Quem libera a memória é `handleBigPictureExited`.
  }, [])

  const handleBigPictureExited = useCallback((): void => {
    setBigPicture('hidden')
    setBigPictureCapture(null)
    // Restaura bounds/tela cheia no main; falha nunca prende a UI no overlay.
    void Promise.resolve()
      .then(() => window.api.bigPictureExit())
      .catch(() => undefined)
  }, [])

  // Saída pelo SO/Alt+Tab: o main avisa que a tela cheia caiu; a UI acompanha.
  useEffect(() => {
    const subscribe = window.api.onBigPictureFullscreenChanged
    if (typeof subscribe !== 'function') return
    return subscribe((event) => {
      if (event && event.active === false && bigPictureRef.current !== 'hidden') {
        handleExitBigPicture()
      }
    })
  }, [handleExitBigPicture])

  // Reabertura do renderer com a janela ainda em tela cheia (reload): reidrata
  // o modo em vez de mostrar o shell atrás de uma janela fullscreen órfã.
  useEffect(() => {
    const status = window.api.bigPictureStatus
    if (typeof status !== 'function') return
    let mounted = true
    status()
      .then((value) => {
        if (mounted && value?.active && bigPictureRef.current === 'hidden') {
          setBigPicture('entering')
        }
      })
      .catch(() => {
        // Sem status: o modo abre normalmente pelo botão.
      })
    return (): void => {
      mounted = false
    }
  }, [])

  // Modo foco: hidrata pelo IPC e acompanha as mudanças do main (atalho/UI).
  useEffect(() => {
    const api = window.api
    if (typeof api.focusGet !== 'function') return
    let mounted = true
    api
      .focusGet()
      .then((value) => {
        if (!mounted || !isFocusModeConfig(value)) return
        setFocusMode(value)
        if (value.ativo) setNotice(null)
      })
      .catch(() => undefined)

    const subscribe = api.onFocusChanged
    if (typeof subscribe !== 'function') {
      return (): void => {
        mounted = false
      }
    }
    const unsubscribe = subscribe((value) => {
      if (!mounted || !isFocusModeConfig(value)) return
      setFocusMode(value)
      // Ativar o foco limpa o toast pendente para ele não reaparecer ao desligar.
      if (value.ativo) setNotice(null)
    })
    return (): void => {
      mounted = false
      unsubscribe()
    }
  }, [])

  // Entrada no Big Picture pelo atalho global: o main já entrou em tela cheia
  // e só pede para montar o overlay. Não chamar `bigPictureEnter` de novo.
  useEffect(() => {
    const subscribe = window.api.onBigPictureEnterRequested
    if (typeof subscribe !== 'function') return
    return subscribe((event) => {
      if (isFirstRun || isLoading || bigPictureRef.current !== 'hidden') return
      setSearchOpen(false)
      setExitModalOpen(false)
      setBigPictureCapture(
        isValidBigPictureCapture(event?.captureDataUrl) ? event.captureDataUrl : null
      )
      setBigPicture('entering')
    })
  }, [isFirstRun, isLoading])

  // Cold start com --bigpicture: o main só passou a query; a entrada é pedida
  // UMA vez, depois que o shell carregou e fora do first-run (o próprio handler
  // ignora overlay já aberto/pendente, então a chamada é idempotente).
  useEffect(() => {
    if (!bigPictureFromCliRef.current || isFirstRun || isLoading) return
    if (bigPictureAutoEnterRef.current) return
    bigPictureAutoEnterRef.current = true
    void handleEnterBigPicture()
  }, [isFirstRun, isLoading, handleEnterBigPicture])

  // Shell inerte enquanto o overlay está montado. O foco vai para o overlay
  // ANTES do aria-hidden/inert (o Chromium reclama de foco em subtree oculta).
  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const active = bigPicture !== 'hidden'

    if (active) {
      const overlay = document.getElementById('big-picture-overlay')
      if (overlay instanceof HTMLElement && !overlay.contains(document.activeElement)) {
        overlay.focus({ preventScroll: true })
      }
    }

    const inertShell = shell as HTMLDivElement & { inert: boolean }
    inertShell.inert = active
    if (active) {
      shell.setAttribute('inert', '')
      shell.setAttribute('aria-hidden', 'true')
    } else {
      shell.removeAttribute('inert')
      shell.removeAttribute('aria-hidden')
    }
  }, [bigPicture])

  // Mantém o espelho da página atual para descartar não lidas enquanto o Chat
  // está aberto (o usuário já está olhando a página do site).
  useEffect(() => {
    currentPageRef.current = currentPage
  }, [currentPage])

  // Não lidas do Chat: o main manda só contagem/indicador. Valida o formato,
  // ignora enquanto o Chat está ativo e só re-renderiza quando o valor muda.
  useEffect(() => {
    // Preload antigo/incompleto (ex.: harness de teste) não pode derrubar o App.
    const subscribe = window.api.onChatUnread
    if (typeof subscribe !== 'function') return
    const unsubscribe = subscribe((payload) => {
      if (!payload || typeof payload.count !== 'number' || !Number.isFinite(payload.count)) return
      const next: ChatUnread = {
        count: Math.max(0, Math.min(CHAT_UNREAD_MAX, Math.trunc(payload.count))),
        hasUnread: payload.hasUnread === true
      }
      if (currentPageRef.current === 'chat') return
      setChatUnread((prev) =>
        prev.count === next.count && prev.hasUnread === next.hasUnread ? prev : next
      )
    })
    return unsubscribe
  }, [])

  // Clique da notificação de saúde: valida a seção (só 'visao'/'discos'),
  // incrementa a sequência e navega até Meu PC. `Inicializacao` ativa a aba
  // Saúde e `PcSaude` seleciona a seção pedida.
  useEffect(() => {
    const subscribe = window.api.onSaudeOpen
    if (typeof subscribe !== 'function') return
    const unsubscribe = subscribe((payload) => {
      const section = payload?.section
      if (section !== 'visao' && section !== 'discos') return
      setSaudeOpenRequest((prev) => ({ section, seq: (prev?.seq ?? 0) + 1 }))
      navigate('inicializacao')
    })
    return unsubscribe
  }, [navigate])

  // Registro de uso: uma chamada por troca de página. O ref evita evento
  // duplicado quando o StrictMode monta o efeito duas vezes no dev.
  const loggedPageViewRef = useRef<Page | null>(null)
  useEffect(() => {
    if (loggedPageViewRef.current === currentPage) return
    loggedPageViewRef.current = currentPage
    window.api.logPageView(currentPage).catch(() => {
      // Registro é best-effort: falha não afeta a navegação.
    })
  }, [currentPage])

  // Controle local (task v1.4.5/03): o main manda comandos de UI pelo preload.
  // O renderer não confia no IPC — `isHubUiCommand` fecha o enum de páginas e
  // rejeita `chat` antes de qualquer navegação (decisão de produto).
  // `settings.open` abre Configurações já na seção pedida; `library.canRun`
  // abre o modal I CAN RUN? pelo estado do componente, sem clique simulado.
  useEffect(() => {
    const subscribe = window.api.onHubUiCommand
    if (typeof subscribe !== 'function') return
    return subscribe((payload) => {
      if (!isHubUiCommand(payload)) return
      if (payload.kind === 'page.open') {
        if (payload.page === 'organizador') {
          setAbsolemTabRequest((prev) => ({ tab: 'tasks', seq: (prev?.seq ?? 0) + 1 }))
          navigate('absolem')
          return
        }
        navigate(payload.page)
        return
      }
      if (payload.kind === 'settings.open') {
        setSettingsOpenRequest((prev) => ({
          section: payload.section,
          seq: (prev?.seq ?? 0) + 1
        }))
        navigate('settings')
        return
      }
      setLibraryCanRunRequest((prev) => (prev ?? 0) + 1)
      navigate('biblioteca')
    })
  }, [navigate])

  // Reporte da página atual ao main (controle local, usado pelo `hub.status`):
  // só páginas da whitelist de uso e nunca `chat` (decisão de produto).
  // Best-effort como o logPageView: falha não afeta a navegação.
  useEffect(() => {
    const report = window.api.reportHubPage
    if (typeof report !== 'function') return
    if (currentPage === 'chat') return
    if (!(USAGE_PAGES as readonly string[]).includes(currentPage)) return
    report(currentPage).catch(() => {
      // Best-effort: o controle fica sem atualização, nada quebra.
    })
  }, [currentPage])

  // Aplica o caminho resolvido do KLOUD_GAMES.exe na config do app (e persiste),
  // para que abrir/fechar pelo Hub funcione sempre com o caminho real.
  const applyKloudGamesConfig = useCallback((exePath: string): void => {
    const dir = exePath.replace(/[\\/][^\\/]*$/, '')
    const command = `"${exePath}"`
    setApps((prev) => {
      const next = prev.map((a) => (a.id === 'kloud-games' ? { ...a, command, cwd: dir } : a))
      void saveAppConfigs(next)
      return next
    })
  }, [])

  // Load saved app configs (electron-store via IPC, com migração única do
  // legado localStorage e fallback para ele se o store estiver indisponível).
  useEffect(() => {
    let mounted = true
    loadAppConfigs()
      .then((saved) => {
        if (mounted) setApps(saved)
      })
      .catch(() => {
        // Ignora — mantém os defaults
      })
      .finally(() => {
        if (mounted) setAppsLoaded(true)
      })
    // Tabelas são opcionais: falha na leitura mantém a lista vazia (só grupos
    // fixos) e nunca impede a página Ferramentas de abrir.
    loadAppSections()
      .then((saved) => {
        if (mounted) setSections(saved)
      })
      .catch(() => {
        // Mantém []
      })
    return (): void => {
      mounted = false
    }
  }, [])

  // Ícones reais do Absolem e do Kloud Games: extraídos do .exe com o mesmo
  // pipeline da Biblioteca. Roda só depois da config carregada (senão o
  // `setApps` da leitura sobrescreveria o ícone) e só enquanto o app ainda
  // estiver com emoji — um ícone já resolvido nunca é re-extraído.
  useEffect(() => {
    if (!appsLoaded) return
    let mounted = true
    const pending = apps.filter(
      (app) => DEFAULT_ICON_APP_IDS.has(app.id) && !DATA_ICON_PATTERN.test(app.icon) && app.command
    )
    if (pending.length === 0) return

    for (const app of pending) {
      void window.api
        .previewAppIcon(app.command, app.cwd)
        .then((result) => {
          if (!mounted || !result?.success || !result.dataUrl) return
          const dataUrl = result.dataUrl
          setApps((prev) =>
            prev.map((item) =>
              item.id === app.id && !DATA_ICON_PATTERN.test(item.icon)
                ? { ...item, icon: dataUrl }
                : item
            )
          )
        })
        .catch(() => {
          // Sem ícone extraível/instalado: mantém o emoji padrão do card.
        })
    }

    return (): void => {
      mounted = false
    }
  }, [apps, appsLoaded])

  // Kloud Games: revalida os caminhos salvos em resources/programs/kloud-games
  // (kloud-games.paths.json) e ajusta a config do app para o caminho real do .exe.
  useEffect(() => {
    window.api
      .kloudGamesStatus()
      .then((status) => {
        if (status.exePath) applyKloudGamesConfig(status.exePath)
      })
      .catch(() => {
        // Sem status: mantém os defaults (%ProgramFiles%\KLOUD_GAMES).
      })
  }, [applyKloudGamesConfig])

  // Nome do computador (exibe na titlebar, no mega menu e na página de inicialização).
  // Carregado pelo `init()` abaixo — não há efeito dedicado duplicando a IPC.

  // Atualização do app: consulta a última release do GitHub a cada abertura.
  // Sem rede/GitHub fora, falha em silêncio (o Hub abre normal, só sem banner).
  // Durante a suspensão por jogo, adia a consulta automática; ao sair do jogo
  // ela roda UMA vez (o ref impede repetir a cada retomada).
  useEffect(() => {
    if (gameSuspensionLoading) return
    if (gameSuspended) return
    if (updateCheckStartedRef.current) return
    updateCheckStartedRef.current = true

    let mounted = true
    checkForUpdatesOnce()
      .then((result) => {
        if (!mounted) return
        if (result.ok && result.updateAvailable && result.release) {
          setUpdateInfo({ release: result.release, canAutoInstall: result.canAutoInstall })
        }
      })
      .catch(() => {
        // Verificação é opcional: nunca bloqueia nem vira toast.
      })
    return (): void => {
      mounted = false
    }
  }, [gameSuspensionLoading, gameSuspended])

  // "Novidades" depois de uma atualização: o main compara a versão instalada
  // com a última que já foi exibida e devolve as notas uma única vez. Sem rede
  // ou sem release correspondente, não atrapalha a abertura do Hub.
  useEffect(() => {
    let mounted = true
    checkWhatsNewOnce()
      .then((result) => {
        if (mounted && result.release) {
          setWhatsNewView({ release: result.release, source: 'installed' })
        }
      })
      .catch(() => {
        // Informativo e opcional: nunca vira toast nem bloqueia a UI.
      })
    return (): void => {
      mounted = false
    }
  }, [])

  // ── Itens de inicialização do PC ──────────────────────────────
  // `refresh: true` força uma releitura do main (ex.: após remover itens) e
  // também do mapa de importância; na montagem valem os snapshots do processo.
  const loadStartupItems = useCallback(async (refresh = false): Promise<void> => {
    setStartupLoading(true)
    try {
      let items: StartupItem[] = []
      try {
        items = await (refresh ? window.api.startupList() : startupListOnce())
      } catch (err) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível listar a inicialização: ${err instanceof Error ? err.message : String(err)}`
        })
      }
      setStartupItems(items)

      const map = await loadImportanceMap(refresh)

      const next: Record<string, ImportanceLevel> = {}
      for (const item of items) {
        next[item.id] = map[item.id] ?? classifyImportance(item)
      }
      setStartupImportance(next)
    } finally {
      setStartupLoading(false)
    }
  }, [])

  // ── Carregamento inicial (tela de loading) ────────────────────────
  // ÚNICA carga de montagem: mantém a tela de loading visível até que os dados
  // essenciais estejam disponíveis, sem efeitos paralelos repetindo as mesmas
  // leituras de IPC.
  useEffect(() => {
    let mounted = true

    const init = async (): Promise<void> => {
      await Promise.allSettled([
        // Perfil do sistema (nome do PC, usado na titlebar e inicialização).
        systemPcNameOnce().then((name) => {
          if (mounted) setPcName(name)
        }),
        // Status inicial de todos os apps gerenciados pelo Hub.
        window.api.getAllStatus().then((status) => {
          if (mounted) {
            setAppStates(status as Record<string, AppState>)
          }
        })
      ])

      if (mounted) setDataReady(true)

      // A lista de inicialização não é necessária para a primeira pintura:
      // carrega em segundo plano (a página Inicialização mostra o estado
      // vazio até ela chegar) em vez de segurar a LoadingScreen.
      void loadStartupItems()
    }

    void init()

    return (): void => {
      mounted = false
    }
  }, [loadStartupItems])

  // Status dos processos lançados pelo Hub é 100% orientado a eventos:
  // o main emite `status-change` em toda transição (ver onStatusChanged abaixo),
  // então o polling periódico de getAllStatus era redundante. O estado inicial
  // vem da carga em `init()`; o restante chega por eventos.

  // Autostart do Kloud Games (preferência em Configurações). Só é avaliado
  // depois da tela de carregamento, uma única vez e nunca durante a 1ª
  // execução (?first-run=1). Se o jogo já estiver em execução, não abre uma
  // segunda instância. Falhas são registradas e avisadas discretamente —
  // nunca bloqueiam o Hub.
  useEffect(() => {
    if (isLoading) return
    if (kloudAutoLaunchTriedRef.current) return
    if (isFirstRunFromQuery()) return
    kloudAutoLaunchTriedRef.current = true

    void (async () => {
      try {
        const enabled = await window.api.getLaunchKloudOnStart()
        if (!enabled) return

        const status = await window.api.kloudGamesStatus()
        if (status.running) return

        const result = await window.api.kloudGamesLaunch()
        if (!result.success) {
          console.error('[kloud-games] Falha ao iniciar automaticamente:', result.error)
          setNotice({
            id: Date.now(),
            text: `Não foi possível iniciar o Kloud Games automaticamente: ${result.error ?? 'erro desconhecido'}`
          })
        } else if (result.installedNow) {
          setNotice({ id: Date.now(), text: 'Kloud Games foi instalado e iniciado.' })
        }
      } catch (err) {
        console.error('[kloud-games] Erro ao iniciar automaticamente:', err)
        setNotice({
          id: Date.now(),
          text: 'Não foi possível iniciar o Kloud Games automaticamente. Você pode abri-lo pela aba Ferramentas.'
        })
      }
    })()
  }, [isLoading])

  // Processos do sistema em segundo plano: o main tem UM agendador (WMI a cada
  // 15 s com a janela visível, 60 s na bandeja). Antes este efeito tinha o
  // próprio setTimeout recursivo e consultava o WMI em paralelo à Biblioteca.
  // O badge "em segundo plano" usa o mesmo estado.
  useEffect(() => {
    let active = true
    const consumerId = 'app:background-processes'

    const unsubscribe = window.api.onProcessWatchUpdate((processes) => {
      if (active) setBgProcesses(processes)
    })

    const subscribe = (): void => {
      const intervalMs = document.visibilityState === 'visible' ? 15000 : 60000
      void window.api.startProcessWatch(consumerId, intervalMs).catch(() => {
        // Sem main: mantém o último retrato conhecido e não trava a UI.
      })
    }

    const onVisibility = (): void => {
      // Re-registrar o mesmo id atualiza o intervalo no agendador único.
      subscribe()
    }

    subscribe()
    document.addEventListener('visibilitychange', onVisibility)
    return (): void => {
      active = false
      document.removeEventListener('visibilitychange', onVisibility)
      unsubscribe()
      void window.api.stopProcessWatch(consumerId).catch(() => undefined)
    }
  }, [])

  // Listen for real-time status changes from main process
  useEffect(() => {
    const unsub = window.api.onStatusChanged((appId, status) => {
      setAppStates((prev) => ({
        ...prev,
        [appId]: { ...prev[appId], status: status as AppState['status'] }
      }))
    })
    return unsub
  }, [])

  // ── Itens de inicialização do PC ──────────────────────────────
  const handleRemoveStartup = useCallback(
    async (item: StartupItem): Promise<void> => {
      const result = await window.api.startupRemove(item)
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível remover da inicialização: ${result.error ?? 'erro desconhecido'}`
        })
        return
      }

      await loadStartupItems(true)
    },
    [loadStartupItems]
  )

  // Remove vários itens da inicialização em lote.
  const handleRemoveBatchStartup = useCallback(
    async (items: StartupItem[]): Promise<void> => {
      const result = await window.api.startupRemoveBatch(items)
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível remover alguns itens da inicialização: ${result.errors.join(', ')}`
        })
        return
      }
      await loadStartupItems(true)
    },
    [loadStartupItems]
  )

  // Verifica se um app configurado no Hub já está na inicialização do Windows.
  const isAppInStartup = useCallback((app: AppConfig, items: StartupItem[]): boolean => {
    const exe = executableName(app.command)
    if (!exe) return false
    return items.some(
      (item) => executableName(item.path) === exe || executableName(item.name) === exe
    )
  }, [])

  // Apps configurados no Hub que ainda não iniciam com o PC.
  const appsNotInStartup = useMemo(() => {
    return apps.filter((app) => !isAppInStartup(app, startupItems))
  }, [apps, startupItems, isAppInStartup])

  const handleAddStartup = useCallback(
    async (app: AppConfig): Promise<void> => {
      const result = await window.api.startupAdd({
        name: app.name,
        path: app.command
      })
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível adicionar "${app.name}" à inicialização: ${result.error ?? 'erro desconhecido'}`
        })
        return
      }
      await loadStartupItems(true)
    },
    [loadStartupItems]
  )

  // Adiciona vários apps à inicialização em lote.
  const handleAddBatchStartup = useCallback(
    async (apps: AppConfig[]): Promise<void> => {
      const result = await window.api.startupAddBatch(
        apps.map((a) => ({ name: a.name, path: a.command }))
      )
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível adicionar alguns apps à inicialização: ${result.errors.join(', ')}`
        })
        return
      }
      await loadStartupItems(true)
    },
    [loadStartupItems]
  )

  // Ativa/desativa via StartupApproved no main; a lista é relida para o status
  // exibido vir sempre da confirmação do Windows (nunca de UI otimista).
  const handleToggleStartup = useCallback(
    async (item: StartupItem, enabled: boolean): Promise<StartupToggleResult> => {
      const result = await window.api.startupToggle({ id: item.id, enabled })
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível ${enabled ? 'ativar' : 'desativar'} "${item.name}" na inicialização: ${result.error ?? 'erro desconhecido'}`
        })
        return result
      }
      await loadStartupItems(true)
      return result
    },
    [loadStartupItems]
  )

  // ── Estado efetivo de cada app ────────────────────────────────
  // Prioridade: parada em andamento > processo lançado pelo Hub > detectado
  // em segundo plano > parado (ver lib/appState.ts, testado à parte).
  const appEffectiveState = useCallback(
    (app: AppConfig): AppState =>
      resolveAppState({
        app,
        hubState: appStates[app.id],
        backgroundProcesses: bgProcesses,
        stopping: stoppingAppIds.has(app.id)
      }),
    [appStates, bgProcesses, stoppingAppIds]
  )

  const effectiveStates = useMemo(() => {
    const map: Record<string, AppState> = {}
    for (const app of apps) {
      map[app.id] = appEffectiveState(app)
    }
    return map
  }, [apps, appEffectiveState])

  const handleLaunch = useCallback(
    async (app: AppConfig): Promise<void> => {
      // Uma parada em andamento pode terminar depois do clique em "Iniciar"
      // (ex.: UAC do Kloud Games); nesse caso o launch é ignorado.
      if (stoppingAppIdsRef.current.has(app.id)) return

      // Kloud Games: procura o .exe; se não existir, abre o MSI embutido
      // para instalação e salva os caminhos detectados.
      if (app.id === 'kloud-games') {
        const result = await window.api.kloudGamesLaunch()
        if (!result.success) {
          setNotice({
            id: Date.now(),
            text: `Não foi possível iniciar ${app.name}: ${result.error ?? 'erro desconhecido'}`
          })
          return
        }
        if (result.exePath) applyKloudGamesConfig(result.exePath)
        if (result.installedNow) {
          setNotice({ id: Date.now(), text: 'Kloud Games foi instalado e iniciado.' })
        }
        return
      }

      const result = await window.api.launchApp(app.id, app.command, app.cwd, app.useShell)
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível iniciar ${app.name}: ${result.error ?? 'erro desconhecido'}`
        })
      }
    },
    [applyKloudGamesConfig]
  )

  const handleStop = useCallback(
    async (appId: string): Promise<void> => {
      // Segundo clique no "Parar" enquanto a primeira parada roda: não há o
      // que fazer (o main compartilha a operação, mas a UI não deve piscar).
      if (stoppingAppIdsRef.current.has(appId)) return

      stoppingAppIdsRef.current.add(appId)
      setStoppingAppIds(new Set(stoppingAppIdsRef.current))

      const app = apps.find((a) => a.id === appId)
      try {
        const result = await window.api.stopApp(appId, app?.command)
        if (!result.success) {
          setNotice({
            id: Date.now(),
            text: `Não foi possível parar o programa: ${result.error ?? 'erro desconhecido'}`
          })
          return
        }
        // O card volta a "Parado" na hora: o retrato de processos em segundo
        // plano só é atualizado a cada 15 s e ainda listaria o app encerrado,
        // fazendo o botão "Parar" parecer que não funcionou.
        setAppStates((prev) => ({
          ...prev,
          [appId]: { ...prev[appId], status: 'stopped', stopping: false }
        }))
        if (app) setBgProcesses((prev) => withoutAppProcesses(app, prev))
      } catch (err) {
        setNotice({
          id: Date.now(),
          text: `Erro ao parar o programa: ${err instanceof Error ? err.message : String(err)}`
        })
      } finally {
        stoppingAppIdsRef.current.delete(appId)
        setStoppingAppIds(new Set(stoppingAppIdsRef.current))
      }
    },
    [apps]
  )

  // Busca global: lançar um jogo pelo Enter/clique usa o mesmo caminho do
  // card da Biblioteca (`window.api.launchGame`), com aviso discreto no lugar
  // do toast local da grade (que não existe aqui).
  const handleLaunchGame = useCallback(async (game: Game): Promise<void> => {
    const result = await window.api.launchGame(game.id)
    if (!result.ok) {
      setNotice({
        id: Date.now(),
        text: `Não foi possível iniciar ${game.name}: ${result.error ?? 'erro desconhecido'}`,
        kind: 'error'
      })
      return
    }
    setNotice({
      id: Date.now(),
      text: result.focused
        ? `${game.name} já está aberto — trazendo a janela para frente.`
        : result.alreadyRunning
          ? `${game.name} já está em execução — aguarde a janela.`
          : `Iniciando ${game.name}…`,
      kind: 'info'
    })
  }, [])

  // Atalhos da busca global: fecham o overlay e delegam ao fluxo de launch.
  const handleSearchLaunchApp = useCallback(
    (app: AppConfig): void => {
      setSearchOpen(false)
      void handleLaunch(app)
    },
    [handleLaunch]
  )

  const handleSearchLaunchGame = useCallback(
    (game: Game): void => {
      setSearchOpen(false)
      void handleLaunchGame(game)
    },
    [handleLaunchGame]
  )

  // "/" abre a busca global — apenas fora de campos editáveis, sem modificadores,
  // com o overlay fechado.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== '/') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (searchOpen) return
      if (bigPicture !== 'hidden' || isFirstRun || isLoading || exitModalOpen) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          return
        }
      }
      event.preventDefault()
      setSearchOpen(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return (): void => window.removeEventListener('keydown', onKeyDown, true)
  }, [searchOpen, bigPicture, isFirstRun, isLoading, exitModalOpen])

  const handleSaveApps = useCallback((updatedApps: AppConfig[]): void => {
    setApps(updatedApps)
    void saveAppConfigs(updatedApps)
  }, [])

  // Tabelas personalizadas: estado otimista + persistência best-effort no store.
  const handleSaveSections = useCallback((next: AppSection[]): void => {
    setSections(next)
    void saveAppSections(next)
  }, [])

  // Programas de tabelas personalizadas entram/saem direto da lista de apps
  // (mesma gravação usada pelo Settings), preservando a ordem existente.
  const handleAddApp = useCallback((app: AppConfig): void => {
    setApps((prev) => {
      const next = [...prev, app]
      void saveAppConfigs(next)
      return next
    })
  }, [])

  const handleRemoveApp = useCallback((appId: string): void => {
    setApps((prev) => {
      const next = prev.filter((app) => app.id !== appId)
      void saveAppConfigs(next)
      return next
    })
  }, [])

  const handleRemoveSectionApps = useCallback((sectionId: string): void => {
    setApps((prev) => {
      const next = prev.filter((app) => app.category !== sectionId)
      if (next.length === prev.length) return prev
      void saveAppConfigs(next)
      return next
    })
  }, [])

  // Repassa o toast do App para a Zona de perigo (onToast opcional).
  const onToast = useCallback((msg: string, kind: 'success' | 'error' | 'info'): void => {
    setNotice({ id: Date.now(), text: msg, kind })
  }, [])

  // Botão "Novidades" da barra superior: consulta a release estável mais
  // recente na hora (não usa o resultado cacheado do boot) e abre o mesmo
  // modal. Sem release/rede, avisa por toast sem tirar o usuário da página.
  const handleOpenLatestRelease = useCallback((): void => {
    void (async () => {
      try {
        const result = await window.api.checkForUpdates()
        if (result.release) {
          setWhatsNewView({ release: result.release, source: 'latest' })
          return
        }
        setNotice({
          id: Date.now(),
          text: result.ok
            ? 'Ainda não há uma release publicada para mostrar.'
            : (result.error ?? 'Não foi possível carregar a descrição da última release.'),
          kind: 'error'
        })
      } catch (err) {
        setNotice({
          id: Date.now(),
          text: `Não foi possível carregar a descrição da última release: ${
            err instanceof Error ? err.message : String(err)
          }`,
          kind: 'error'
        })
      }
    })()
  }, [])

  // Solicita ao processo principal que encerre tudo (processos, servidores,
  // segundo plano) e feche o Hub completamente.
  const handleExit = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.shutdownHub()
      if (!result.success) {
        setNotice({
          id: Date.now(),
          text: result.error ?? 'Não foi possível encerrar o Hub completamente.'
        })
      }
    } catch (err) {
      setNotice({
        id: Date.now(),
        text: `Erro ao encerrar o Hub: ${err instanceof Error ? err.message : String(err)}`
      })
    }
  }, [])

  const saveDefaultAppConfigs = useCallback((): void => {
    setApps(defaultApps)
    void saveAppConfigs(defaultApps)
  }, [])

  // Auto-saída no fim do jogo: desliga o foco no main e confirma num toast curto
  // (o foco já estará desligado, então o toast aparece).
  const handleFocusAutoExit = useCallback((): void => {
    void window.api
      .focusSetActive(false)
      .then(() => {
        setNotice({
          id: Date.now(),
          text: 'Modo foco encerrado: o jogo terminou.',
          kind: 'info'
        })
      })
      .catch(() => undefined)
  }, [])

  useFocusAutoExit({
    ativo: focusActive,
    sairNoFimDoJogo: focusMode.sairNoFimDoJogo,
    onExit: handleFocusAutoExit
  })

  const runningCount = Object.values(effectiveStates).filter((s) => s.status === 'running').length

  // Com o Chat aberto o badge nunca aparece; ao sair, só volta se o site
  // publicar um novo valor de não lidas. No modo foco o valor entregue é zero
  // (o badge de "N ativos" é status operacional e permanece).
  const chatUnreadForUi = focusActive || currentPage === 'chat' ? CHAT_UNREAD_NONE : chatUnread

  // Toast de aviso/erro/sucesso — compartilhado entre o shell normal e a Zona
  // de perigo (via onToast). Mesmo canto inferior direito e 7 s do aviso
  // anterior, agora via primitivo <Toast/> (cores/ícones tokenizados). `kind`
  // ausente vira 'error' — mesmo tom vermelho de antes; `key` por id reinicia o
  // timer de 7 s e reanuncia a cada aviso novo.
  const noticeToast = !focusActive && notice && (
    <Toast
      key={notice.id}
      kind={notice.kind ?? 'error'}
      message={notice.text}
      onClose={closeNotice}
    />
  )

  return (
    <FocusModeProvider value={focusMode}>
      <>
        {/* ── Tela de primeira execução ─────────────────── */}
        {isFirstRun ? (
          <Suspense fallback={null}>
            <FirstRunInstall
              onComplete={() => {
                saveDefaultAppConfigs()
                setIsFirstRun(false)
                // Vai direto para o Hub: a animação da loading screen só faz
                // sentido na abertura do app, não após a primeira execução.
                setAnimationDone(true)
              }}
            />
          </Suspense>
        ) : isLoading ? (
          <LoadingScreen onReady={handleLoadingReady} />
        ) : (
          <>
            <ChatUnreadProvider value={chatUnreadForUi}>
              {/* Wrapper do shell: recebe inert/aria-hidden/pointer-events enquanto
                o Big Picture está aberto. O Layout (e o Chat) segue montado. */}
              <div
                ref={shellRef}
                className={`h-screen ${bigPicture !== 'hidden' ? 'pointer-events-none' : ''}`}
              >
                <Layout
                  currentPage={currentPage}
                  onNavigate={navigate}
                  runningCount={runningCount}
                  toolCount={apps.length}
                  fullBleed={currentPage === 'chat'}
                  pcName={pcName}
                  onExit={() => setExitModalOpen(true)}
                  onOpenSearch={() => setSearchOpen(true)}
                  onEnterBigPicture={handleEnterBigPicture}
                  onOpenLatestRelease={handleOpenLatestRelease}
                  updateBanner={
                    updateInfo && !updateDismissed ? (
                      <Suspense fallback={null}>
                        <UpdateBanner
                          release={updateInfo.release}
                          canAutoInstall={updateInfo.canAutoInstall}
                          onDismiss={() => setUpdateDismissed(true)}
                        />
                      </Suspense>
                    ) : null
                  }
                >
                  {/* ── Transição única de página (13.19): fade + slide ≤ 8 px, 200 ms,
                easing --ease-standard; uma camada por página. Com reduce: 0 ms.
                O <main> rolável vem do Layout; o wrapper anima só a troca. ── */}
                  {/* D7: o <webview> fica FORA do motion — transform no ancestral
                quebra a composição do guest. Ele monta na primeira visita e
                nunca desmonta: trocar de aba esconde o guest e preserva o
                lugar no site. As outras páginas seguem no AnimatePresence. */}
                  {chatStarted && (
                    <ErrorBoundary>
                      <Suspense fallback={null}>
                        <Chat active={currentPage === 'chat'} />
                      </Suspense>
                    </ErrorBoundary>
                  )}

                  {currentPage !== 'chat' && (
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={currentPage}
                        initial={{ opacity: 0, y: reduced ? 0 : 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: reduced ? 0 : -8 }}
                        transition={
                          reduced ? { duration: 0 } : { duration: 0.2, ease: [0.16, 1, 0.3, 1] }
                        }
                      >
                        {organizerRoute ? (
                          <ErrorBoundary>
                            <Suspense fallback={null}>
                              <KanbanBoard />
                            </Suspense>
                          </ErrorBoundary>
                        ) : currentPage === 'dashboard' ? (
                          <Dashboard
                            apps={apps.filter(isToolVisible)}
                            appStates={Object.fromEntries(
                              Object.entries(effectiveStates).filter(
                                ([id]) => id !== ABSCOLEM_APP_ID
                              )
                            )}
                            sections={sections}
                            onLaunch={handleLaunch}
                            onStop={handleStop}
                            onSaveSections={handleSaveSections}
                            onAddApp={handleAddApp}
                            onRemoveApp={handleRemoveApp}
                            onRemoveSectionApps={handleRemoveSectionApps}
                            onToast={onToast}
                            onOpenSettings={() => setCurrentPage('settings')}
                          />
                        ) : currentPage === 'inicializacao' ? (
                          <ErrorBoundary>
                            <Suspense fallback={null}>
                              <Inicializacao
                                pcName={pcName ?? ''}
                                items={startupItems}
                                importance={startupImportance}
                                labels={IMPORTANCE_LABELS}
                                onRemove={handleRemoveStartup}
                                onRemoveBatch={handleRemoveBatchStartup}
                                onAdd={handleAddStartup}
                                onAddBatch={handleAddBatchStartup}
                                onToggle={handleToggleStartup}
                                onReload={() => loadStartupItems(true)}
                                appsNotInStartup={appsNotInStartup}
                                loading={startupLoading}
                                saudeOpenRequest={saudeOpenRequest}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : currentPage === 'biblioteca' ? (
                          <ErrorBoundary>
                            <Suspense fallback={null}>
                              <Biblioteca
                                openCanRunRequest={libraryCanRunRequest}
                                onCanRunRequestConsumed={consumeLibraryCanRun}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : currentPage === 'absolem' ? (
                          <ErrorBoundary>
                            <Suspense fallback={null}>
                              <AbsolemPage
                                appState={appStates[ABSCOLEM_APP_ID] ?? { status: 'stopped' }}
                                onLaunch={() =>
                                  handleLaunch(apps.find((a) => a.id === ABSCOLEM_APP_ID)!)
                                }
                                onStop={() => handleStop(ABSCOLEM_APP_ID)}
                                openTabRequest={absolemTabRequest}
                                onOpenTabConsumed={consumeAbsolemTab}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : (
                          <Suspense fallback={null}>
                            <Settings
                              apps={apps}
                              sections={sections}
                              onSave={handleSaveApps}
                              onToast={onToast}
                              onEnterBigPicture={handleEnterBigPicture}
                              openSection={settingsOpenRequest}
                              onOpenSectionConsumed={consumeSettingsOpen}
                            />
                          </Suspense>
                        )}
                      </motion.div>
                    </AnimatePresence>
                  )}
                </Layout>
              </div>
            </ChatUnreadProvider>

            {/* ── Error toast ──────────────────────────────── */}
            {noticeToast}

            {/* ── Busca global (atalho "/") ───────────────── */}
            {searchOpen && (
              <Suspense fallback={null}>
                <GlobalSearch
                  apps={apps}
                  onClose={() => setSearchOpen(false)}
                  onLaunchApp={handleSearchLaunchApp}
                  onLaunchGame={handleSearchLaunchGame}
                />
              </Suspense>
            )}

            {/* ── Novidades da versão (após atualizar o Hub ou pelo botão) ── */}
            {whatsNewView && (
              <Suspense fallback={null}>
                <WhatsNewModal
                  release={whatsNewView.release}
                  source={whatsNewView.source}
                  onClose={() => setWhatsNewView(null)}
                />
              </Suspense>
            )}

            {/* Modal: confirmação de saída — Esc/backdrop/botões fecham (comportamento
              restaurado em 16/11/2026 após decisão do usuário). Textos intactos. */}
            {exitModalOpen && (
              <Modal
                title="Encerrar Kolnd Hub?"
                onClose={closeExitModal}
                closeLabel="Fechar confirmação de saída"
                footer={
                  <>
                    <Button variant="ghost" onClick={() => setExitModalOpen(false)}>
                      Não
                    </Button>
                    <Button variant="danger" onClick={handleExit}>
                      Sim, encerrar
                    </Button>
                  </>
                }
              >
                <div className="flex items-start gap-3">
                  <AlertTriangle
                    size={24}
                    className="mt-0.5 shrink-0 text-danger"
                    aria-hidden="true"
                  />
                  <p className="text-sm leading-relaxed text-ink-secondary">
                    Todos os programas e servidores iniciados pelo Hub serão fechados, incluindo o
                    que estiver rodando em segundo plano. Nada do Kolnd Hub permanecerá aberto.
                  </p>
                </div>
              </Modal>
            )}

            {/* ── Big Picture: overlay fixo, sibling do Layout ────────────── */}
            {bigPicture !== 'hidden' && (
              <BigPicture
                phase={bigPicture}
                onEntered={handleBigPictureEntered}
                onExited={handleBigPictureExited}
                onRequestExit={handleExitBigPicture}
                captureDataUrl={bigPictureCapture}
              />
            )}
          </>
        )}
      </>
    </FocusModeProvider>
  )
}

export default App
