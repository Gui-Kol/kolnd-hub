// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { GameSuspensionPrefs, GameSuspensionStatus } from '../../../shared/gameSuspension'
import { useGameSuspension, type UseGameSuspensionResult } from './useGameSuspension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  change: null as null | ((status: GameSuspensionStatus) => void),
  unsubscribe: vi.fn()
}))

function status(overrides: Partial<GameSuspensionStatus> = {}): GameSuspensionStatus {
  return {
    prefs: { enabled: true, notifyOnEnter: false },
    suspended: false,
    since: null,
    gameCount: 0,
    skipped: { 'ram-auto': 0, saude: 0 },
    lastSession: null,
    ...overrides
  }
}

function installApi(): void {
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    getGameSuspension: mocks.get,
    setGameSuspension: mocks.set,
    onGameSuspensionChange: (callback: (value: GameSuspensionStatus) => void) => {
      mocks.change = callback
      return mocks.unsubscribe
    }
  }
}

let container: HTMLDivElement
let root: Root
let latest: UseGameSuspensionResult
let mounted: boolean

function Harness({
  onResult
}: {
  onResult: (result: UseGameSuspensionResult) => void
}): JSX.Element {
  const result = useGameSuspension()
  onResult(result)
  return <div>{result.suspended ? 'suspenso' : 'normal'}</div>
}

beforeEach(() => {
  mocks.get.mockReset()
  mocks.set.mockReset()
  mocks.unsubscribe.mockReset()
  mocks.change = null
  mocks.get.mockResolvedValue(status())
  mocks.set.mockResolvedValue({
    success: true,
    status: status({ prefs: { enabled: false, notifyOnEnter: false } })
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  mounted = true
})

afterEach(() => {
  if (mounted) act(() => root.unmount())
  container.remove()
  delete (window as unknown as { api?: unknown }).api
})

async function render(): Promise<void> {
  await act(async () => {
    root.render(<Harness onResult={(result) => (latest = result)} />)
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('useGameSuspension', () => {
  it('busca no mount, aplica o status e acompanha o evento', async () => {
    installApi()
    await render()

    expect(mocks.get).toHaveBeenCalledTimes(1)
    expect(latest.loading).toBe(false)
    expect(latest.suspended).toBe(false)
    expect(latest.status?.prefs.enabled).toBe(true)

    await act(async () => {
      mocks.change?.(status({ suspended: true, since: '2026-12-04T12:00:00.000Z' }))
    })
    expect(latest.suspended).toBe(true)
    expect(latest.error).toBeNull()
  })

  it('status inválido do evento não substitui o anterior e expõe erro', async () => {
    installApi()
    await render()
    const before = latest.status

    await act(async () => {
      mocks.change?.({ suspended: 'sim' } as unknown as GameSuspensionStatus)
    })
    expect(latest.status).toBe(before)
    expect(latest.error).toContain('inválido')
  })

  it('setPrefs chama o IPC, aplica o status devolvido e retorna sucesso', async () => {
    installApi()
    await render()

    const next: GameSuspensionPrefs = { enabled: false, notifyOnEnter: false }
    let ok = false
    await act(async () => {
      ok = await latest.setPrefs(next)
    })

    expect(mocks.set).toHaveBeenCalledWith(next)
    expect(ok).toBe(true)
    expect(latest.status?.prefs.enabled).toBe(false)
    expect(latest.error).toBeNull()
  })

  it('setPrefs com falha mantém o status anterior', async () => {
    installApi()
    await render()
    const before = latest.status
    mocks.set.mockResolvedValue({ success: false, error: 'disco cheio', status: status() })

    let ok = true
    await act(async () => {
      ok = await latest.setPrefs({ enabled: false, notifyOnEnter: false })
    })

    expect(ok).toBe(false)
    expect(latest.status).toBe(before)
    expect(latest.error).toBe('disco cheio')
  })

  it('sem a API termina loading em false e não quebra', async () => {
    await render()
    expect(latest.loading).toBe(false)
    expect(latest.status).toBeNull()
    expect(latest.suspended).toBe(false)
  })

  it('unmount remove a assinatura', async () => {
    installApi()
    await render()
    act(() => root.unmount())
    mounted = false
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1)
  })
})
