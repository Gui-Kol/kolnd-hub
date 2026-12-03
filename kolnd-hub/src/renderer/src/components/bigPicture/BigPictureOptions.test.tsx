// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { BigPictureOptions } from './BigPictureOptions'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

function render(overrides: Partial<Parameters<typeof BigPictureOptions>[0]> = {}): void {
  act(() => {
    root.render(
      <BigPictureOptions
        hudVisible={false}
        onClose={vi.fn()}
        onToggleHud={vi.fn()}
        onOpenSettings={vi.fn()}
        onRequestExit={vi.fn()}
        {...overrides}
      />
    )
  })
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
    item.textContent?.includes(text)
  )
  if (!button) throw new Error(`Botão "${text}" não encontrado`)
  return button
}

function click(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function press(element: Element, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('BigPictureOptions', () => {
  it('mostra os quatro itens e o estado atual do HUD', () => {
    render()

    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.textContent).toContain('Continuar')
    expect(container.textContent).toContain('HUD: desligado')
    expect(container.textContent).toContain('Configurações do Big Picture')
    expect(container.textContent).toContain('Sair do Big Picture')
  })

  it('reflete o HUD ligado quando a prop muda', () => {
    render({ hudVisible: true })

    expect(container.textContent).toContain('HUD: ligado')
    expect(container.textContent).not.toContain('HUD: desligado')
  })

  it('clique em Sair fecha o overlay e pede a saída', () => {
    const onClose = vi.fn()
    const onRequestExit = vi.fn()
    render({ onClose, onRequestExit })

    click(buttonByText('Sair do Big Picture'))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onRequestExit).toHaveBeenCalledTimes(1)
  })

  it('clique em Configurações fecha antes de abrir a página', () => {
    const onClose = vi.fn()
    const onOpenSettings = vi.fn()
    render({ onClose, onOpenSettings })

    click(buttonByText('Configurações do Big Picture'))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('clique na linha do HUD alterna e mantém o overlay aberto', () => {
    const onClose = vi.fn()
    const onToggleHud = vi.fn()
    render({ onClose, onToggleHud })

    click(buttonByText('HUD: desligado'))

    expect(onToggleHud).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Esc fecha o overlay', () => {
    const onClose = vi.fn()
    render({ onClose })

    press(document.activeElement as Element, 'Escape')

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('↑/↓ movem o foco entre os itens', () => {
    render()

    const first = buttonByText('Continuar')
    expect(document.activeElement).toBe(first)

    press(first, 'ArrowDown')
    expect(document.activeElement).toBe(buttonByText('HUD: desligado'))

    press(document.activeElement as HTMLElement, 'ArrowUp')
    expect(document.activeElement).toBe(first)
  })
})
