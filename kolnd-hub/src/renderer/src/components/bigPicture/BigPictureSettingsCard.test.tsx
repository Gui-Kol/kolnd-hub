// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { BigPictureMonitor, BigPicturePrefs } from '../../../../shared/bigPicture'
import { BigPictureSettingsCard, type BigPictureSettingsCardProps } from './BigPictureSettingsCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const capture = vi.hoisted(() => ({
  enabled: false,
  onCapture: null as ((index: number) => void) | null,
  connected: true,
  controllerName: 'Controle Xbox',
  padId: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)'
}))

const api = vi.hoisted(() => ({
  bigPictureGetPrefs: vi.fn(),
  bigPictureSetPrefs: vi.fn(),
  bigPictureGetMonitors: vi.fn()
}))

// O hook real depende da Gamepad API (rAF + navigator.getGamepads); aqui o
// teste controla o botão "pressionado" chamando o callback capturado.
vi.mock('../../hooks/useGamepadButtonCapture', () => ({
  useGamepadButtonCapture: ({
    enabled,
    onCapture
  }: {
    enabled: boolean
    onCapture: (index: number) => void
  }) => {
    capture.enabled = enabled
    capture.onCapture = onCapture
    return {
      connected: capture.connected,
      controllerName: capture.controllerName,
      padId: capture.padId
    }
  }
}))

const PRIMARY: BigPictureMonitor = {
  id: '1',
  label: 'Tela principal',
  primary: true,
  width: 1920,
  height: 1080
}
const SECONDARY: BigPictureMonitor = {
  id: '2',
  label: 'Tela lateral',
  primary: false,
  width: 2560,
  height: 1440
}

let container: HTMLDivElement
let root: Root
let currentPrefs: BigPicturePrefs

function render(overrides: Partial<BigPictureSettingsCardProps> = {}): void {
  act(() => {
    root.render(<BigPictureSettingsCard onEnter={vi.fn()} {...overrides} />)
  })
}

/** Deixa a carga inicial (microtask + IPCs resolvidas) terminar. */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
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

beforeEach(() => {
  vi.clearAllMocks()
  capture.enabled = false
  capture.onCapture = null
  capture.connected = true
  capture.controllerName = 'Controle Xbox'

  currentPrefs = { monitorId: '2', hudButton: 11, sounds: true }
  api.bigPictureGetPrefs.mockResolvedValue({ ...currentPrefs })
  api.bigPictureGetMonitors.mockResolvedValue([PRIMARY, SECONDARY])
  api.bigPictureSetPrefs.mockImplementation(
    async (
      patch: Partial<BigPicturePrefs>
    ): Promise<{ success: boolean; prefs: BigPicturePrefs }> => {
      currentPrefs = { ...currentPrefs, ...patch }
      return { success: true, prefs: { ...currentPrefs } }
    }
  )

  ;(window as unknown as { api: Record<string, unknown> }).api = {
    bigPictureGetPrefs: api.bigPictureGetPrefs,
    bigPictureSetPrefs: api.bigPictureSetPrefs,
    bigPictureGetMonitors: api.bigPictureGetMonitors
  }

  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
})

describe('BigPictureSettingsCard', () => {
  it('renderiza monitores, resolução, selo do principal e atalho atual', async () => {
    render()
    await flush()

    expect(container.textContent).toContain('Monitor principal (automático)')
    expect(container.textContent).toContain('Tela principal — 1920×1080 (Principal)')
    expect(container.textContent).toContain('Tela lateral — 2560×1440')
    expect(container.textContent).toContain('R3')

    const select = container.querySelector('select') as HTMLSelectElement
    expect(select.value).toBe('2')
  })

  it('troca o monitor e salva o id (automático = null)', async () => {
    render()
    await flush()

    const select = container.querySelector('select') as HTMLSelectElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(select, '')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()

    expect(api.bigPictureSetPrefs).toHaveBeenCalledWith({ monitorId: null })
  })

  it('captura um botão do controle e salva o índice', async () => {
    render()
    await flush()

    click(buttonByText('Alterar'))
    expect(capture.enabled).toBe(true)

    await act(async () => {
      capture.onCapture?.(0)
      await Promise.resolve()
    })
    await flush()

    expect(api.bigPictureSetPrefs).toHaveBeenCalledWith({ hudButton: 0 })
    expect(capture.enabled).toBe(false)
    expect(container.textContent).toContain('Salvo')
  })

  it('"Desativar" grava hudButton null', async () => {
    render()
    await flush()

    click(buttonByText('Desativar'))
    await flush()

    expect(api.bigPictureSetPrefs).toHaveBeenCalledWith({ hudButton: null })
  })

  it('alterna os sons e salva na hora', async () => {
    render()
    await flush()

    const toggle = container.querySelector('[role="switch"]') as HTMLButtonElement
    click(toggle)
    await flush()

    expect(api.bigPictureSetPrefs).toHaveBeenCalledWith({ sounds: false })
  })

  it('avisa quando o monitor salvo não está conectado', async () => {
    api.bigPictureGetPrefs.mockResolvedValue({ monitorId: '99', hudButton: 11, sounds: true })
    render()
    await flush()

    expect(container.textContent).toContain('O monitor salvo não está conectado')
    expect(container.textContent).toContain('Indisponível')
    const select = container.querySelector('select') as HTMLSelectElement
    expect(select.value).toBe('99')
  })

  it('o botão do rodapé chama onEnter', async () => {
    const onEnter = vi.fn()
    render({ onEnter })
    await flush()

    click(buttonByText('Abrir Big Picture'))

    expect(onEnter).toHaveBeenCalledTimes(1)
  })
})
