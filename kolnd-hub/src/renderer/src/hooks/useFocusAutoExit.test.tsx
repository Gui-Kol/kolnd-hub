// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { Game } from '../types'

const mocks = vi.hoisted(() => ({ useGamesRunning: vi.fn() }))

vi.mock('./useGamesRunning', () => ({
  useGamesRunning: mocks.useGamesRunning
}))

import { useFocusAutoExit } from './useFocusAutoExit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const getGames = vi.fn()
const getRunningGames = vi.fn()

function game(id: string): Game {
  return {
    id,
    name: id,
    exePath: `C:\\jogos\\${id}.exe`,
    iconPath: null,
    origin: 'custom',
    addedAt: '2026-01-01T00:00:00.000Z'
  } as Game
}

let runningIds = new Set<string>()
let onExit: ReturnType<typeof vi.fn>
let container: HTMLDivElement
let root: Root
let mounted: boolean

function Harness({
  ativo,
  sairNoFimDoJogo,
  onExit: exit
}: {
  ativo: boolean
  sairNoFimDoJogo: boolean
  onExit: () => void
}): null {
  useFocusAutoExit({ ativo, sairNoFimDoJogo, onExit: exit })
  return null
}

function render(ativo = true, sairNoFimDoJogo = true): void {
  act(() =>
    root.render(<Harness ativo={ativo} sairNoFimDoJogo={sairNoFimDoJogo} onExit={onExit} />)
  )
}

/** Assenta a leitura assíncrona de `getGames` e os efeitos. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  runningIds = new Set()
  mocks.useGamesRunning.mockReset()
  mocks.useGamesRunning.mockImplementation(() => ({
    runningIds,
    refresh: async () => undefined
  }))
  getGames.mockReset().mockResolvedValue([game('a')])
  getRunningGames.mockReset().mockResolvedValue({ ok: true, running: {} })
  onExit = vi.fn()
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    getGames,
    getRunningGames
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  mounted = true
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
  vi.useRealTimers()
})

describe('useFocusAutoExit', () => {
  it('foco desligado ou auto-saída desligada não lê jogos nem assina', async () => {
    render(false, true)
    await settle()
    expect(getGames).not.toHaveBeenCalled()
    expect(mocks.useGamesRunning).toHaveBeenLastCalledWith([], {
      consumerId: 'focus:auto-exit',
      enabled: false
    })

    render(true, false)
    await settle()
    expect(getGames).not.toHaveBeenCalled()
  })

  it('com foco + auto-saída carrega a lista e assina o agendador existente', async () => {
    render(true, true)
    await settle()
    expect(getGames).toHaveBeenCalledTimes(1)
    expect(mocks.useGamesRunning).toHaveBeenLastCalledWith([game('a')], {
      consumerId: 'focus:auto-exit',
      enabled: true
    })
  })

  it('só desliga depois de ter visto jogo, um ciclo de 10 s e a reconferência', async () => {
    render(true, true)
    await settle()

    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    expect(onExit).not.toHaveBeenCalled()

    runningIds = new Set()
    render(true, true)
    await settle()
    expect(onExit).not.toHaveBeenCalled()

    await advance(9_999)
    expect(getRunningGames).not.toHaveBeenCalled()
    await advance(1)
    expect(getRunningGames).toHaveBeenCalledWith(['a'])
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('não desliga se outro jogo aparecer na reconferência', async () => {
    render(true, true)
    await settle()
    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    runningIds = new Set()
    render(true, true)
    await settle()

    getRunningGames.mockResolvedValue({ ok: true, running: { a: true } })
    await advance(10_000)
    expect(onExit).not.toHaveBeenCalled()
  })

  it('cancela a confirmação quando um jogo volta antes dos 10 s', async () => {
    render(true, true)
    await settle()
    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    runningIds = new Set()
    render(true, true)
    await settle()

    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    await advance(10_000)
    expect(getRunningGames).not.toHaveBeenCalled()
    expect(onExit).not.toHaveBeenCalled()
  })

  it('desligar o foco ou desmontar cancela o timer pendente', async () => {
    render(true, true)
    await settle()
    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    runningIds = new Set()
    render(true, true)
    await settle()

    render(false, true)
    await settle()
    await advance(10_000)
    expect(onExit).not.toHaveBeenCalled()

    render(true, true)
    await settle()
    runningIds = new Set(['a'])
    render(true, true)
    await settle()
    runningIds = new Set()
    render(true, true)
    await settle()

    act(() => root.unmount())
    mounted = false
    await advance(10_000)
    expect(onExit).not.toHaveBeenCalled()
  })
})
