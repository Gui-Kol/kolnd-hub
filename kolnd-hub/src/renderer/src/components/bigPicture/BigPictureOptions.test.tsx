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
        onRequestExit={vi.fn()}
        {...overrides}
      />
    )
  })
}

function optionIds(): Array<string | null> {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-option-id]')).map((node) =>
    node.getAttribute('data-option-id')
  )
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

const BASE_PREFS = { monitorId: null, hudButton: 11, sounds: true }
const MONITORS = [
  { id: '1', label: 'Tela principal', primary: true, width: 1920, height: 1080 },
  { id: '2', label: 'Tela lateral', primary: false, width: 2560, height: 1440 }
]

/** Mock do preload com os três IPCs usados pelo submenu. */
function setApi(overrides: Record<string, unknown> = {}): void {
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    bigPictureGetPrefs: vi.fn(async () => ({ ...BASE_PREFS })),
    bigPictureGetMonitors: vi.fn(async () => MONITORS),
    bigPictureSetPrefs: vi.fn(async (patch: Partial<typeof BASE_PREFS>) => ({
      success: true,
      prefs: { ...BASE_PREFS, ...patch }
    })),
    ...overrides
  }
}

/** Deixa os Promises do carregamento/salvamento assentarem dentro de act(). */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function openSettings(): Promise<void> {
  click(buttonByText('Configurações do Big Picture'))
  await flush()
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
})

describe('BigPictureOptions', () => {
  it('mostra os itens base e o estado atual do HUD', () => {
    render()

    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.textContent).toContain('Continuar')
    expect(container.textContent).toContain('HUD: desligado')
    expect(container.textContent).toContain('Configurações do Big Picture')
    expect(container.textContent).toContain('Sair do Big Picture')
    expect(optionIds()).toEqual([
      'continue',
      'hud',
      'settings',
      'define-banner',
      'exit',
      'shutdown-pc',
      'close-hub'
    ])
  })

  it('documenta que o banner é a mesma capa da Biblioteca', () => {
    render()

    expect(container.textContent).toContain('Definir banner…')
    expect(container.textContent).toContain('É a mesma capa da Biblioteca')
  })

  it('só oferece Remover capa/banner quando o jogo em foco tem capa', () => {
    render({ hasCover: true })
    expect(optionIds()).toContain('remove-banner')
    expect(container.textContent).toContain('Remover capa/banner')
    expect(container.textContent).toContain('Remove também a capa da Biblioteca')

    render({ hasCover: false })
    expect(optionIds()).not.toContain('remove-banner')
    expect(container.textContent).not.toContain('Remover capa/banner')
  })

  it('clique em Definir banner chama o callback e mantém o overlay aberto', () => {
    const onClose = vi.fn()
    const onDefineBanner = vi.fn()
    render({ onClose, onDefineBanner })

    click(buttonByText('Definir banner…'))

    expect(onDefineBanner).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Remover capa/banner confirma dentro do menu antes de chamar o callback', () => {
    const onClose = vi.fn()
    const onRemoveBanner = vi.fn()
    render({ hasCover: true, onClose, onRemoveBanner })

    click(buttonByText('Remover capa/banner'))

    // Avisa o alcance e não chama nada antes da confirmação.
    expect(onRemoveBanner).not.toHaveBeenCalled()
    expect(container.textContent).toContain('A capa da Biblioteca deste jogo também será apagada')
    expect(optionIds()).toEqual(['confirm', 'cancel'])
    expect(document.activeElement).toBe(buttonByText('Não, voltar'))

    click(buttonByText('Não, voltar'))
    expect(onRemoveBanner).not.toHaveBeenCalled()
    expect(optionIds()).toContain('remove-banner')

    click(buttonByText('Remover capa/banner'))
    click(buttonByText('Sim, remover capa/banner'))

    expect(onRemoveBanner).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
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

  it('Configurações abre o submenu interno sem fechar o overlay nem sair do modo', async () => {
    setApi()
    const onClose = vi.fn()
    const onRequestExit = vi.fn()
    render({ onClose, onRequestExit })

    await openSettings()

    expect(optionIds()).toEqual([
      'settings-monitor',
      'settings-hud-button',
      'settings-sounds',
      'settings-back'
    ])
    expect(container.textContent).toContain('Monitor')
    expect(onClose).not.toHaveBeenCalled()
    expect(onRequestExit).not.toHaveBeenCalled()
  })

  it('mostra os valores atuais de monitor, atalho e sons', async () => {
    setApi({
      bigPictureGetPrefs: vi.fn(async () => ({ monitorId: '2', hudButton: 12, sounds: false }))
    })
    render()

    await openSettings()

    expect(container.textContent).toContain('Tela lateral — 2560×1440')
    expect(container.textContent).toContain('D-pad ↑')
    expect(container.textContent).toContain('Desligados')
  })

  it('cicla o monitor e aplica via bigPicture:set-prefs', async () => {
    const setPrefs = vi.fn(async (patch: Partial<typeof BASE_PREFS>) => ({
      success: true,
      prefs: { ...BASE_PREFS, ...patch }
    }))
    setApi({ bigPictureSetPrefs: setPrefs })
    render()

    await openSettings()
    click(buttonByText('Monitor'))
    await flush()

    expect(setPrefs).toHaveBeenCalledWith({ monitorId: '1' })
    expect(container.textContent).toContain('Tela principal — 1920×1080 (Principal)')
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Ajuste salvo.')
  })

  it('cicla o botão do HUD e alterna os sons', async () => {
    let current = { ...BASE_PREFS }
    const setPrefs = vi.fn(async (patch: Partial<typeof BASE_PREFS>) => {
      current = { ...current, ...patch }
      return { success: true, prefs: { ...current } }
    })
    setApi({ bigPictureSetPrefs: setPrefs })
    render()

    await openSettings()

    click(buttonByText('Botão do HUD'))
    await flush()
    expect(setPrefs).toHaveBeenLastCalledWith({ hudButton: 12 })
    expect(container.textContent).toContain('D-pad ↑')

    click(buttonByText('Sons'))
    await flush()
    expect(setPrefs).toHaveBeenLastCalledWith({ sounds: false })
    expect(container.textContent).toContain('Desligados')
  })

  it('falha ao salvar mostra o erro no próprio submenu e mantém a tela', async () => {
    const setPrefs = vi.fn(async () => ({
      success: false,
      prefs: { ...BASE_PREFS },
      error: 'disco cheio'
    }))
    setApi({ bigPictureSetPrefs: setPrefs })
    render()

    await openSettings()
    click(buttonByText('Sons'))
    await flush()

    expect(container.querySelector('[role="status"]')?.textContent).toContain('disco cheio')
    expect(optionIds()).toEqual([
      'settings-monitor',
      'settings-hud-button',
      'settings-sounds',
      'settings-back'
    ])
  })

  it('Voltar retorna ao menu principal sem fechar o overlay', async () => {
    setApi()
    const onClose = vi.fn()
    render({ onClose })

    await openSettings()
    click(buttonByText('Voltar'))

    expect(optionIds()).toContain('continue')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Esc/B no submenu volta ao menu e só fecha no nível principal', async () => {
    setApi()
    const onClose = vi.fn()
    render({ onClose })

    await openSettings()
    press(document.activeElement as Element, 'Escape')
    expect(optionIds()).toContain('continue')
    expect(onClose).not.toHaveBeenCalled()

    press(document.activeElement as Element, 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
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

  it('←/→ e A/D também movem o foco entre os itens', () => {
    render()

    press(buttonByText('Continuar'), 'ArrowRight')
    expect(document.activeElement).toBe(buttonByText('HUD: desligado'))

    press(document.activeElement as HTMLElement, 'd')
    expect(document.activeElement).toBe(buttonByText('Configurações do Big Picture'))

    press(document.activeElement as HTMLElement, 'ArrowLeft')
    expect(document.activeElement).toBe(buttonByText('HUD: desligado'))

    press(document.activeElement as HTMLElement, 'a')
    expect(document.activeElement).toBe(buttonByText('Continuar'))
  })

  it('Desligar o PC confirma dentro do menu antes de chamar o callback', () => {
    const onShutdownPc = vi.fn()
    const onClose = vi.fn()
    render({ onShutdownPc, onClose })

    click(buttonByText('Desligar o PC'))

    expect(onShutdownPc).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Desligar o PC agora?')
    expect(optionIds()).toEqual(['confirm', 'cancel'])
    // A confirmação nasce no "Não, voltar" (opção segura).
    expect(document.activeElement).toBe(buttonByText('Não, voltar'))

    click(buttonByText('Sim, desligar o PC'))
    expect(onShutdownPc).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Esc na confirmação cancela sem fechar o overlay', () => {
    const onShutdownPc = vi.fn()
    const onClose = vi.fn()
    render({ onShutdownPc, onClose })

    click(buttonByText('Desligar o PC'))
    press(document.activeElement as Element, 'Escape')

    expect(onClose).not.toHaveBeenCalled()
    expect(onShutdownPc).not.toHaveBeenCalled()
    expect(optionIds()).toContain('continue')
  })

  it('Fechar o Kolnd Hub confirma dentro do menu antes de chamar o callback', () => {
    const onCloseHub = vi.fn()
    render({ onCloseHub })

    click(buttonByText('Fechar o Kolnd Hub'))
    expect(onCloseHub).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Fechar o Kolnd Hub?')

    click(buttonByText('Não, voltar'))
    expect(onCloseHub).not.toHaveBeenCalled()

    click(buttonByText('Fechar o Kolnd Hub'))
    click(buttonByText('Sim, fechar o Kolnd Hub'))
    expect(onCloseHub).toHaveBeenCalledTimes(1)
  })
})
