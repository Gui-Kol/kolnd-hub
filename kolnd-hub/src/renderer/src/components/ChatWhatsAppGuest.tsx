// Guest do WhatsApp Web dentro do Chat.
//
// A <webview> é criada imperativamente (partition/src antes do attach) e vive
// enquanto o recurso estiver habilitado. O host é PRÓPRIO: o Chat do Go Live
// remove todas as webviews do host dele ao recriar o guest, então reutilizar o
// mesmo nó apagaria o WhatsApp. O main cuida do título/não lidas e das
// permissões; aqui só exibimos o site oficial e tratamos carga/erro/mudo.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { AlertTriangle } from 'lucide-react'
import { Button, Card, Spinner } from './ui'
import {
  describeChatLoadError,
  WHATSAPP_PARTITION,
  WHATSAPP_URL,
  type ChatLoadError
} from '../../../shared/chat'

const LOAD_TIMEOUT_MS = 45_000

interface ChatWhatsAppGuestProps {
  /** `true` quando a aba do WhatsApp é a ativa no Chat. */
  active: boolean
  /** `true` silencia todo o áudio do guest (preferência persistida). */
  muted: boolean
  /** Encaminha tela cheia HTML para o Chat esconder cabeçalho/abas. */
  onFullscreenChange?: (active: boolean) => void
}

type WhatsAppFailure =
  | { kind: 'load'; title: string; message: string }
  | { kind: 'crash'; title: string; message: string }

const CRASH_FAILURE: WhatsAppFailure = {
  kind: 'crash',
  title: 'O WhatsApp parou de responder',
  message: 'A página do WhatsApp Web foi encerrada inesperadamente. Reinicie para voltar a usar.'
}

export function ChatWhatsAppGuest({
  active,
  muted,
  onFullscreenChange
}: ChatWhatsAppGuestProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<WebviewTag | null>(null)
  const loadTimerRef = useRef<number | null>(null)
  const navigationFailedRef = useRef(false)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<WhatsAppFailure | null>(null)
  const [unresponsive, setUnresponsive] = useState(false)
  const [viewVersion, setViewVersion] = useState(0)
  const htmlFullscreenRef = useRef(false)
  const mutedRef = useRef(muted)

  useEffect(() => {
    mutedRef.current = muted
    const view = viewRef.current
    if (!view) return
    try {
      view.setAudioMuted(muted)
    } catch {
      // Guest fora do DOM: o valor é aplicado de novo ao anexar.
    }
  }, [muted])

  useEffect(() => {
    if (!active) return
    // Ao mostrar a aba, reaplica o mudo escolhido.
    const view = viewRef.current
    if (!view) return
    try {
      view.setAudioMuted(mutedRef.current)
    } catch {
      // Guest fora do DOM: nada a fazer.
    }
  }, [active])

  const clearLoadTimer = useCallback((): void => {
    if (loadTimerRef.current !== null) {
      window.clearTimeout(loadTimerRef.current)
      loadTimerRef.current = null
    }
  }, [])

  const exitFullscreen = useCallback((): void => {
    htmlFullscreenRef.current = false
    onFullscreenChange?.(false)
    try {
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
    // Sem chamar a API de fullscreen da janela: o Electron já sai do
    // fullscreen nativo sozinho e o main normaliza a janela na saída do HTML
    // fullscreen.
  }, [onFullscreenChange])

  // Sair da aba com fullscreen ativo deixaria a janela presa; encerra antes.
  useEffect(() => {
    if (active || !htmlFullscreenRef.current) return
    exitFullscreen()
  }, [active, exitFullscreen])

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return

    host.querySelectorAll('webview').forEach((el) => el.remove())
    setLoading(true)
    setFailure(null)
    setUnresponsive(false)

    const view = document.createElement('webview') as WebviewTag
    view.setAttribute('data-testid', 'chat-whatsapp-webview')
    view.setAttribute('title', 'WhatsApp Web')
    view.setAttribute('aria-label', 'WhatsApp Web')
    view.setAttribute('partition', WHATSAPP_PARTITION)
    view.setAttribute('src', WHATSAPP_URL)
    view.setAttribute('allowpopups', '')
    view.className = 'h-full w-full'

    const startLoadTimer = (): void => {
      clearLoadTimer()
      loadTimerRef.current = window.setTimeout(() => {
        loadTimerRef.current = null
        setLoading(false)
        setFailure({
          kind: 'load',
          title: 'O WhatsApp Web demorou para responder',
          message: `A página não terminou de carregar em ${LOAD_TIMEOUT_MS / 1000} segundos. Verifique sua conexão e tente novamente.`
        })
        try {
          view.stop()
        } catch {
          // Guest fora do DOM: o erro já está visível.
        }
      }, LOAD_TIMEOUT_MS)
    }

    const showLoadFailure = (error: ChatLoadError): void => {
      clearLoadTimer()
      setLoading(false)
      setFailure({
        kind: 'load',
        title: 'Não foi possível abrir o WhatsApp Web',
        message: error.message
      })
    }

    const handleStartLoading = (): void => {
      navigationFailedRef.current = false
      setFailure((current) => (current?.kind === 'crash' ? current : null))
      setLoading(true)
      startLoadTimer()
    }
    const handleFinishLoad = (): void => {
      if (navigationFailedRef.current) return
      clearLoadTimer()
      setLoading(false)
      setFailure(null)
      setUnresponsive(false)
    }
    const handleStopLoading = (): void => {
      clearLoadTimer()
      setLoading(false)
    }
    const handleFailLoad = (event: Electron.DidFailLoadEvent): void => {
      const error = describeChatLoadError(
        event.errorCode,
        event.errorDescription,
        event.isMainFrame,
        'WhatsApp Web'
      )
      if (error.kind === 'aborted') return
      navigationFailedRef.current = true
      showLoadFailure(error)
    }
    const handleCrash = (): void => {
      clearLoadTimer()
      navigationFailedRef.current = true
      setLoading(false)
      setUnresponsive(false)
      setFailure(CRASH_FAILURE)
    }
    const handleEnterHtmlFullscreen = (): void => {
      htmlFullscreenRef.current = true
      onFullscreenChange?.(true)
      // Sem chamar a API de fullscreen da janela: o Electron já coloca a janela
      // em fullscreen nativo sozinho no HTML fullscreen do guest; o main guarda
      // o estado na entrada e normaliza a janela na saída.
    }
    const handleLeaveHtmlFullscreen = (): void => {
      htmlFullscreenRef.current = false
      onFullscreenChange?.(false)
      // Sem chamar a API de fullscreen da janela: ela sai do fullscreen nativo
      // sozinha e o main normaliza (maximizado/bounds + invalidate) no leave.
    }
    const genericView = view as HTMLElement
    const handleUnresponsive = (): void => setUnresponsive(true)
    const handleResponsive = (): void => setUnresponsive(false)

    view.addEventListener('did-start-loading', handleStartLoading)
    view.addEventListener('did-finish-load', handleFinishLoad)
    view.addEventListener('did-stop-loading', handleStopLoading)
    view.addEventListener('did-fail-load', handleFailLoad)
    view.addEventListener('crashed', handleCrash)
    view.addEventListener('render-process-gone', handleCrash)
    genericView.addEventListener('unresponsive', handleUnresponsive)
    genericView.addEventListener('responsive', handleResponsive)
    view.addEventListener('enter-html-full-screen', handleEnterHtmlFullscreen)
    view.addEventListener('leave-html-full-screen', handleLeaveHtmlFullscreen)

    viewRef.current = view
    host.appendChild(view)
    try {
      view.setAudioMuted(mutedRef.current)
    } catch {
      // WebContents ainda não anexado; o efeito de `muted` reaplica.
    }
    startLoadTimer()

    return () => {
      clearLoadTimer()
      view.removeEventListener('did-start-loading', handleStartLoading)
      view.removeEventListener('did-finish-load', handleFinishLoad)
      view.removeEventListener('did-stop-loading', handleStopLoading)
      view.removeEventListener('did-fail-load', handleFailLoad)
      view.removeEventListener('crashed', handleCrash)
      view.removeEventListener('render-process-gone', handleCrash)
      genericView.removeEventListener('unresponsive', handleUnresponsive)
      genericView.removeEventListener('responsive', handleResponsive)
      view.removeEventListener('enter-html-full-screen', handleEnterHtmlFullscreen)
      view.removeEventListener('leave-html-full-screen', handleLeaveHtmlFullscreen)
      if (htmlFullscreenRef.current) {
        htmlFullscreenRef.current = false
        onFullscreenChange?.(false)
        // Sem chamar a API de fullscreen da janela: ela é normalizada pelo
        // main no leave-html-full-screen do guest.
      }
      view.remove()
      viewRef.current = null
    }
  }, [clearLoadTimer, onFullscreenChange, viewVersion])

  const retryLoad = (): void => {
    navigationFailedRef.current = false
    setFailure(null)
    setLoading(true)
    const view = viewRef.current
    if (!view) {
      setViewVersion((version) => version + 1)
      return
    }
    try {
      view.reloadIgnoringCache()
    } catch {
      setViewVersion((version) => version + 1)
    }
  }

  const restart = (): void => {
    setFailure(null)
    setUnresponsive(false)
    setLoading(true)
    setViewVersion((version) => version + 1)
  }

  return (
    <div
      ref={hostRef}
      data-testid="chat-whatsapp-host"
      className="relative h-full w-full"
      aria-hidden={!active}
    >
      {failure && (
        <div
          role="alert"
          data-testid="chat-whatsapp-error"
          className="absolute inset-0 z-10 flex items-center justify-center bg-surface-1 p-6"
        >
          <Card className="flex w-full max-w-xl flex-col items-center gap-3 border-danger-border p-10 text-center">
            <AlertTriangle size={32} aria-hidden="true" className="text-danger" />
            <h3 className="text-sm font-semibold text-ink-primary">{failure.title}</h3>
            <p className="max-w-lg text-xs leading-relaxed text-ink-secondary">{failure.message}</p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              {failure.kind === 'crash' ? (
                <Button variant="secondary" data-testid="chat-whatsapp-restart" onClick={restart}>
                  Reiniciar WhatsApp
                </Button>
              ) : (
                <Button variant="secondary" data-testid="chat-whatsapp-retry" onClick={retryLoad}>
                  Tentar novamente
                </Button>
              )}
              <Button variant="ghost" data-testid="chat-whatsapp-recreate" onClick={restart}>
                Reiniciar WhatsApp
              </Button>
            </div>
          </Card>
        </div>
      )}

      {unresponsive && !failure && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chat-whatsapp-unresponsive"
          className="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-danger-border bg-danger-bg px-4 py-2 text-xs text-ink-secondary"
        >
          <span>O WhatsApp Web não está respondendo. Você pode reiniciá-lo sem fechar o Hub.</span>
          <Button size="sm" variant="ghost" onClick={restart}>
            Reiniciar WhatsApp
          </Button>
        </div>
      )}

      {loading && !failure && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="chat-whatsapp-loading"
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-surface-1"
        >
          <span aria-hidden="true">
            <Spinner size={28} label="Carregando o WhatsApp Web" />
          </span>
          <p className="text-sm text-ink-secondary">Carregando o WhatsApp Web…</p>
        </div>
      )}
    </div>
  )
}
