// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'

const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
reactGlobal.IS_REACT_ACT_ENVIRONMENT = true

/** Filho que sempre falha no render, para exercitar a barreira. */
function Boom(): never {
  throw new Error('falha proposital')
}

let container: HTMLDivElement
let root: Root
let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  // O React registra o erro capturado no console em desenvolvimento; o spy
  // mantém o output do teste limpo e é restaurado no `afterEach`.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  consoleError.mockRestore()
})

describe('ErrorBoundary', () => {
  it('renderiza os filhos quando não há erro', () => {
    act(() => {
      root.render(
        <ErrorBoundary>
          <p>conteúdo normal</p>
        </ErrorBoundary>
      )
    })

    expect(container.textContent).toContain('conteúdo normal')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('ao falhar o filho mostra o fallback e registra o erro uma vez', () => {
    const logger = vi.fn<(message: string, detail: unknown) => void>()

    act(() => {
      root.render(
        <ErrorBoundary area="a janela de teste" logger={logger}>
          <Boom />
        </ErrorBoundary>
      )
    })

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(container.textContent).toContain('Algo deu errado')
    expect(container.textContent).toContain('a janela de teste')
    expect(container.textContent).toContain('falha proposital')
    expect(container.querySelector('button')?.textContent).toBe('Recarregar')

    expect(logger).toHaveBeenCalledTimes(1)
    const [message, detail] = logger.mock.calls[0] ?? []
    expect(message).toContain('a janela de teste')
    expect(detail).toMatchObject({
      error: { message: 'falha proposital' }
    })
  })

  it('sem logger injetado cai no console.error', () => {
    act(() => {
      root.render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      )
    })

    const registro = consoleError.mock.calls.find(([message]) =>
      String(message).includes('[renderer]')
    )
    expect(registro).toBeDefined()
  })

  it('um logger que lança não impede o fallback', () => {
    const logger = vi.fn(() => {
      throw new Error('logger quebrado')
    })

    expect(() => {
      act(() => {
        root.render(
          <ErrorBoundary logger={logger}>
            <Boom />
          </ErrorBoundary>
        )
      })
    }).not.toThrow()

    expect(container.querySelector('[role="alert"]')).not.toBeNull()
  })
})
