// Página Chat — o Go Live (golive.nemtudo.me) rodando dentro do Hub.
//
// O <webview> é criado imperativamente (e não via JSX) porque ele é um guest
// do Chromium: `partition` e `src` precisam estar definidos antes de anexar ao
// DOM. O componente fica montado enquanto o Hub está aberto; ao trocar de aba
// só a visibilidade muda (o guest não é destruído). Fora do `AnimatePresence`
// do App: transform/filter no ancestral quebram a composição do webview. O
// main valida o src e as permissões (src/main/chat.ts).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { ArrowLeft, Home, RotateCw } from 'lucide-react'
import { Button, ErrorState, Spinner } from './ui'
import { CHAT_PARTITION, CHAT_URL } from '../../../shared/chat'

interface ChatProps {
  /**
   * `false` mantém a página montada e escondida: sair do DOM destruiria o
   * guest e perderia login/posição no site ao voltar.
   */
  active: boolean
}

export function Chat({ active }: ChatProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<WebviewTag | null>(null)
  // Tamanho do guest na última vez ativo: ao esconder a página o guest não
  // pode crescer (o <main> perde o fullBleed), senão o site reajusta o scroll.
  const lastGuestSizeRef = useRef<{ width: number; height: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)

  const syncHistory = useCallback((): void => {
    try {
      setCanGoBack(viewRef.current?.canGoBack() ?? false)
    } catch {
      // Ainda não anexado ao DOM: o próximo evento de navegação atualiza.
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    // StrictMode monta/desmonta duas vezes no dev: remove qualquer guest
    // remanescente antes de criar o novo (evita webviews duplicados).
    host.querySelectorAll('webview').forEach((el) => el.remove())

    const view = document.createElement('webview') as WebviewTag
    view.setAttribute('data-testid', 'chat-webview')
    view.setAttribute('partition', CHAT_PARTITION)
    view.setAttribute('src', CHAT_URL)
    // `allowpopups` NÃO abre janela no Hub: o main nega todo popup e manda só
    // http/https/mailto para o navegador padrão (setWindowOpenHandler). Sem o
    // atributo, `window.open`/`target=_blank` são descartados antes do handler
    // e o link externo não abriria em lugar nenhum.
    view.setAttribute('allowpopups', '')
    view.className = 'h-full w-full'

    const handleStartLoading = (): void => {
      setLoading(true)
      setLoadError(null)
    }
    const handleStopLoading = (): void => {
      setLoading(false)
      syncHistory()
    }
    const handleNavigate = (): void => {
      syncHistory()
    }
    const handleFailLoad = (event: Electron.DidFailLoadEvent): void => {
      // -3 = ERR_ABORTED (navegação cancelada/substituída), não é falha real.
      if (event.errorCode === -3 || !event.isMainFrame) return
      setLoading(false)
      setLoadError('Não foi possível carregar o Go Live. Verifique sua conexão e tente novamente.')
    }

    view.addEventListener('did-start-loading', handleStartLoading)
    view.addEventListener('did-stop-loading', handleStopLoading)
    view.addEventListener('did-navigate', handleNavigate)
    view.addEventListener('did-navigate-in-page', handleNavigate)
    view.addEventListener('did-fail-load', handleFailLoad)

    viewRef.current = view
    host.appendChild(view)
    syncHistory()

    return () => {
      view.removeEventListener('did-start-loading', handleStartLoading)
      view.removeEventListener('did-stop-loading', handleStopLoading)
      view.removeEventListener('did-navigate', handleNavigate)
      view.removeEventListener('did-navigate-in-page', handleNavigate)
      view.removeEventListener('did-fail-load', handleFailLoad)
      view.remove()
      viewRef.current = null
    }
  }, [syncHistory])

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
  }, [active])

  const goBack = (): void => {
    const view = viewRef.current
    if (!view) return
    try {
      if (view.canGoBack()) view.goBack()
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  const reload = (): void => {
    try {
      viewRef.current?.reload()
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  const goHome = (): void => {
    try {
      void viewRef.current?.loadURL(CHAT_URL).catch(() => {})
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }

  // Inativo continua no DOM com tamanho real (visibility, não display:none):
  // o guest não é redimensionado a 0×0 nem para de compor. `absolute` tira do
  // fluxo para não interferir no layout/rolagem da página visível.
  const rootClassName = active
    ? 'flex h-full min-h-0 w-full flex-col'
    : 'pointer-events-none invisible absolute inset-0 flex h-full min-h-0 w-full flex-col'

  return (
    <div data-testid="chat-root" className={rootClassName} aria-hidden={!active}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-ink-primary">Chat</h1>
          <p className="text-xs text-ink-tertiary">Grupos e salas do Go Live</p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={goBack} disabled={!canGoBack}>
            <ArrowLeft size={14} aria-hidden="true" />
            Voltar
          </Button>
          <Button size="sm" variant="ghost" onClick={reload}>
            <RotateCw size={14} aria-hidden="true" />
            Recarregar
          </Button>
          <Button size="sm" variant="ghost" onClick={goHome}>
            <Home size={14} aria-hidden="true" />
            Início
          </Button>
        </div>
      </div>

      <div ref={hostRef} className="relative flex-1 min-h-0 w-full h-full">
        {loadError && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface-1 p-6">
            <ErrorState
              title="Não foi possível abrir o Chat"
              message={loadError}
              onRetry={reload}
            />
          </div>
        )}

        {loading && !loadError && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-surface-1">
            <Spinner size={28} label="Carregando o Go Live" />
            <p className="text-sm text-ink-secondary">Carregando o Go Live…</p>
          </div>
        )}
      </div>
    </div>
  )
}
