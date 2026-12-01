import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * Barreira de erro do renderer (item 17 do relatório).
 *
 * Sem barreira, qualquer exceção durante o render derruba a árvore inteira e a
 * janela do overlay (transparente) ou de Configurações fica em branco, sem
 * pista do que aconteceu. Aqui a falha é capturada, registrada no console (o
 * preload não expõe canal de log do renderer para o main) e trocada por um
 * cartão legível com um botão para recarregar a janela.
 *
 * O fallback usa as cores fixas do tema escuro porque ele também aparece na
 * rota do overlay, onde o `body` é transparente e `bg-surface-base/95` é o que
 * garante um fundo visível.
 */

export type RenderErrorLogger = (message: string, detail: unknown) => void

export interface ErrorBoundaryProps {
  children: ReactNode
  /** Nome curto da área na mensagem ("o overlay", "a janela de Configurações"). */
  area?: string
  /** Injetável nos testes; o padrão registra no console. */
  logger?: RenderErrorLogger
}

interface ErrorBoundaryState {
  error: Error | null
}

/** Logger padrão: nunca deixa o console indisponível derrubar o boundary. */
function logToConsole(message: string, detail: unknown): void {
  try {
    console.error(message, detail)
  } catch {
    // Console ausente/bloqueado: o fallback ainda precisa renderizar.
  }
}

/** Converte qualquer valor lançado em `Error`, sem depender do formato. */
function toError(value: unknown): Error {
  if (value instanceof Error) return value
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return new Error(text ? text.slice(0, 300) : 'Erro desconhecido')
  } catch {
    return new Error('Erro desconhecido')
  }
}

/** Detalhe curto exibido no cartão; nunca lança. */
function describeError(error: unknown): string | null {
  try {
    if (error instanceof Error && error.message.trim()) return error.message.slice(0, 300)
  } catch {
    // `message` hostil: sem detalhe, só a mensagem genérica.
  }
  return null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: toError(error) }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const logger = this.props.logger ?? logToConsole
    const area = this.props.area ?? 'esta tela'
    try {
      logger(`[renderer] erro de render em ${area}`, {
        error,
        componentStack: info.componentStack
      })
    } catch {
      // Um logger quebrado não pode impedir o fallback.
    }
  }

  private handleReload = (): void => {
    try {
      window.location.reload()
    } catch {
      // Sem `location` (contexto isolado): nada mais a fazer.
    }
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    const area = this.props.area ?? 'esta tela'
    const detail = describeError(error)

    return (
      <div
        role="alert"
        className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-surface-base/95 p-6 text-ink-primary"
      >
        <div className="w-full max-w-sm rounded-lg border border-red-400/40 bg-surface-1 p-5 shadow-lg">
          <h2 className="text-sm font-semibold">Algo deu errado</h2>
          <p className="mt-2 text-xs text-ink-secondary">
            Não foi possível desenhar {area}. O erro foi registrado no console; recarregue a janela
            para tentar de novo.
          </p>
          {detail ? <p className="mt-2 break-words text-xs text-red-300">{detail}</p> : null}
          <button
            type="button"
            onClick={this.handleReload}
            className="mt-4 rounded border border-surface-2 px-3 py-1.5 text-xs text-ink-secondary hover:border-accent hover:text-ink-primary"
          >
            Recarregar
          </button>
        </div>
      </div>
    )
  }
}
