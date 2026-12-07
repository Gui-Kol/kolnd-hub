// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { Game } from '../../types'
import { GameCard, type GameCardProps } from './GameCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// O StopGameButton real lê window.api ao encerrar; aqui ele é irrelevante para
// a semântica do card e é trocado por um nó inerte.
vi.mock('./StopGameButton', () => ({
  StopGameButton: () => <span data-testid="stop-game" />
}))

const game: Game = {
  id: 'game-1',
  name: 'Celeste',
  exePath: 'C:\\Games\\Celeste\\Celeste.exe',
  iconPath: null,
  origin: 'custom',
  addedAt: '2026-01-01T00:00:00.000Z'
}

let container: HTMLDivElement
let root: Root

function render(overrides: Partial<GameCardProps> = {}): void {
  act(() => {
    root.render(
      <GameCard
        game={game}
        icon={null}
        cover={null}
        running={false}
        exeMissing={false}
        onLaunch={vi.fn()}
        onEdit={vi.fn()}
        onToggleFavorite={vi.fn()}
        onStopped={vi.fn()}
        {...overrides}
      />
    )
  })
}

/** Botões aninhados são HTML inválido e quebram a navegação por teclado. */
function nestedButtons(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter((button) => {
    const parent = button.parentElement
    return parent !== null && parent.closest('button') !== null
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

describe('GameCard', () => {
  it('no modo seleção usa um único overlay e não aninha botões', () => {
    const onToggleSelect = vi.fn()
    render({ selectable: true, selected: false, onToggleSelect })

    expect(nestedButtons()).toEqual([])

    const overlay = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Selecionar Celeste"]'
    )
    expect(overlay).not.toBeNull()
    expect(overlay?.type).toBe('button')
    expect(overlay?.getAttribute('aria-pressed')).toBe('false')

    act(() => overlay?.click())
    expect(onToggleSelect).toHaveBeenCalledWith(game)
  })

  it('no modo normal favorito e editar são botões reais', () => {
    const onToggleFavorite = vi.fn()
    const onEdit = vi.fn()
    render({ onToggleFavorite, onEdit })

    expect(nestedButtons()).toEqual([])

    const favorite = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Adicionar Celeste aos favoritos"]'
    )
    const edit = container.querySelector<HTMLButtonElement>('button[aria-label="Editar Celeste"]')
    expect(favorite?.tagName).toBe('BUTTON')
    expect(favorite?.type).toBe('button')
    expect(edit?.tagName).toBe('BUTTON')
    expect(edit?.type).toBe('button')

    act(() => favorite?.click())
    expect(onToggleFavorite).toHaveBeenCalledWith(game)

    act(() => edit?.click())
    expect(onEdit).toHaveBeenCalledWith(game)
  })

  it('no modo normal o overlay inicia o jogo pelo atalho do card', () => {
    const onLaunch = vi.fn()
    render({ onLaunch })

    const overlay = container.querySelector<HTMLButtonElement>('button[aria-label="Jogar Celeste"]')
    expect(overlay).not.toBeNull()

    act(() => overlay?.click())
    expect(onLaunch).toHaveBeenCalledWith(game)
  })
})
