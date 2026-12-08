// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { useBigPictureLibrary } from './useBigPictureLibrary'
import type { BigPictureLibrary } from './useBigPictureLibrary'
import type { Game } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const getGames = vi.fn()
const getGameIcon = vi.fn()
const getGameCover = vi.fn()
const getGameBanner = vi.fn()
const getRunningGames = vi.fn()
const onProcessWatchUpdate = vi.fn(() => vi.fn())
const startProcessWatch = vi.fn(async () => ({ ok: true }))
const stopProcessWatch = vi.fn(async () => ({ ok: true }))

function game(id: string): Game {
  return {
    id,
    name: `Jogo ${id}`,
    exePath: `C:\\jogos\\${id}.exe`,
    iconPath: null,
    origin: 'custom',
    addedAt: '2026-01-01T00:00:00.000Z'
  }
}

function Harness({ onResult }: { onResult: (library: BigPictureLibrary) => void }): ReactNode {
  const library = useBigPictureLibrary()
  onResult(library)
  return (
    <div>
      <output data-testid="games">{library.games.map((item) => item.id).join(',')}</output>
      <output data-testid="icons">{JSON.stringify(library.icons)}</output>
      <output data-testid="covers">{JSON.stringify(library.covers)}</output>
      <output data-testid="banners">{JSON.stringify(library.banners)}</output>
      <output data-testid="loading">{String(library.loading)}</output>
      <output data-testid="error">{library.error ?? ''}</output>
    </div>
  )
}

let container: HTMLDivElement
let root: Root
let latest: BigPictureLibrary
let mounted: boolean

function render(): void {
  act(() => {
    root.render(
      <Harness
        onResult={(library) => {
          latest = library
        }}
      />
    )
  })
}

function text(testId: string): string {
  return container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? ''
}

function parseIcons(): Record<string, string | null> {
  return JSON.parse(text('icons')) as Record<string, string | null>
}

function parseCovers(): Record<string, string | null> {
  return JSON.parse(text('covers')) as Record<string, string | null>
}

function parseBanners(): Record<string, string | null> {
  return JSON.parse(text('banners')) as Record<string, string | null>
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  getGames.mockReset()
  getGameIcon.mockReset()
  getGameCover.mockReset()
  getGameBanner.mockReset()
  getRunningGames.mockReset()
  getRunningGames.mockResolvedValue({ ok: true, running: {} })
  getGameIcon.mockResolvedValue(null)
  getGameCover.mockResolvedValue(null)
  getGameBanner.mockResolvedValue(null)
  onProcessWatchUpdate.mockReset()
  onProcessWatchUpdate.mockImplementation(() => vi.fn())
  startProcessWatch.mockClear()
  stopProcessWatch.mockClear()
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    getGames,
    getGameIcon,
    getGameCover,
    getGameBanner,
    getRunningGames,
    onProcessWatchUpdate,
    startProcessWatch,
    stopProcessWatch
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

describe('useBigPictureLibrary', () => {
  it('carrega a lista e pede os ícones dos jogos', async () => {
    getGames.mockResolvedValue([game('a'), game('b')])
    getGameIcon.mockImplementation(async (id: string) => `data:image/png;base64,${id}`)
    render()

    expect(text('loading')).toBe('true')
    await flush()

    expect(text('games')).toBe('a,b')
    expect(text('loading')).toBe('false')
    expect(getGameIcon).toHaveBeenCalledWith('a')
    expect(getGameIcon).toHaveBeenCalledWith('b')
    expect(parseIcons()).toEqual({
      a: 'data:image/png;base64,a',
      b: 'data:image/png;base64,b'
    })
  })

  it('ensureIcons é idempotente e não repete pedidos já cacheados', async () => {
    getGames.mockResolvedValue([game('a'), game('b')])
    getGameIcon.mockImplementation(async (id: string) => `data:image/png;base64,${id}`)
    render()
    await flush()
    const calls = getGameIcon.mock.calls.length

    await act(async () => {
      latest.ensureIcons(['a', 'a', 'b'])
    })
    await flush()

    expect(getGameIcon).toHaveBeenCalledTimes(calls)
  })

  it('tenta o ícone de novo após 1 s quando a primeira resposta é null', async () => {
    getGames.mockResolvedValue([game('a')])
    const icon = 'data:image/png;base64,retry'
    getGameIcon.mockResolvedValueOnce(null).mockResolvedValueOnce(icon)
    render()
    await flush()
    expect(getGameIcon).toHaveBeenCalledTimes(1)
    expect(parseIcons().a).toBeNull()

    await flush(1000)
    expect(getGameIcon).toHaveBeenCalledTimes(2)
    expect(parseIcons().a).toBe(icon)
  })

  it('limita o ícone a 3 retentativas (1 s, 2 s e 4 s)', async () => {
    getGames.mockResolvedValue([game('a')])
    getGameIcon.mockResolvedValue(null)
    render()
    await flush()
    expect(getGameIcon).toHaveBeenCalledTimes(1)

    await flush(1000)
    expect(getGameIcon).toHaveBeenCalledTimes(2)
    await flush(2000)
    expect(getGameIcon).toHaveBeenCalledTimes(3)
    await flush(4000)
    expect(getGameIcon).toHaveBeenCalledTimes(4)

    await flush(20000)
    expect(getGameIcon).toHaveBeenCalledTimes(4)
    expect(parseIcons().a).toBeNull()
  })

  it('busca a capa sob demanda e faz no máximo 1 retentativa', async () => {
    getGames.mockResolvedValue([game('a')])
    const cover = 'data:image/png;base64,capa'
    getGameCover.mockResolvedValueOnce(null).mockResolvedValueOnce(cover)
    render()
    await flush()
    expect(getGameCover).not.toHaveBeenCalled()

    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(1)

    await flush(1200)
    expect(getGameCover).toHaveBeenCalledTimes(2)
    expect(parseCovers().a).toBe(cover)
  })

  it('para a capa depois de uma retentativa, mesmo com null', async () => {
    getGames.mockResolvedValue([game('a')])
    getGameCover.mockResolvedValue(null)
    render()
    await flush()

    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(1)
    await flush(1200)
    expect(getGameCover).toHaveBeenCalledTimes(2)

    await flush(20000)
    expect(getGameCover).toHaveBeenCalledTimes(2)

    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(2)
    expect(parseCovers().a).toBeNull()
  })

  it('expõe erro em pt-BR quando a lista falha e reload recupera', async () => {
    getGames.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([game('a')])
    render()
    await flush()

    expect(text('error')).toBe('Não foi possível carregar sua biblioteca.')
    expect(text('loading')).toBe('false')
    expect(text('games')).toBe('')

    await act(async () => {
      await latest.reload()
    })
    await flush()

    expect(text('error')).toBe('')
    expect(text('games')).toBe('a')
  })

  it('ensureBanners busca o banner sob demanda e faz no máximo 1 retentativa', async () => {
    getGames.mockResolvedValue([game('a')])
    const banner = 'data:image/jpeg;base64,banner'
    getGameBanner.mockResolvedValueOnce(null).mockResolvedValueOnce(banner)
    render()
    await flush()
    expect(getGameBanner).not.toHaveBeenCalled()

    await act(async () => {
      latest.ensureBanners(['a'])
    })
    await flush()
    expect(getGameBanner).toHaveBeenCalledTimes(1)

    await flush(1200)
    expect(getGameBanner).toHaveBeenCalledTimes(2)
    expect(parseBanners().a).toBe(banner)
  })

  it('ensureBanners é idempotente e para depois de uma retentativa', async () => {
    getGames.mockResolvedValue([game('a')])
    getGameBanner.mockResolvedValue(null)
    render()
    await flush()

    await act(async () => {
      latest.ensureBanners(['a'])
    })
    await flush()
    expect(getGameBanner).toHaveBeenCalledTimes(1)
    await flush(1200)
    expect(getGameBanner).toHaveBeenCalledTimes(2)

    await flush(20000)
    expect(getGameBanner).toHaveBeenCalledTimes(2)

    await act(async () => {
      latest.ensureBanners(['a'])
    })
    await flush()
    expect(getGameBanner).toHaveBeenCalledTimes(2)
    expect(parseBanners().a).toBeNull()
  })

  it('descarta banner que não seja data:image/ (o renderer valida o main)', async () => {
    getGames.mockResolvedValue([game('a')])
    getGameBanner.mockResolvedValue('https://evil.example/banner.jpg')
    render()
    await flush()

    await act(async () => {
      latest.ensureBanners(['a'])
    })
    await flush()

    expect(parseBanners().a).toBeNull()
  })

  it('refreshCover invalida o cache e rebusca a capa do id', async () => {
    getGames.mockResolvedValue([game('a')])
    getGameCover.mockResolvedValueOnce('data:image/png;base64,antiga')
    render()
    await flush()

    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(1)
    expect(parseCovers().a).toBe('data:image/png;base64,antiga')

    // `ensureCovers` é idempotente: sem invalidar, nada muda.
    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(1)

    getGameCover.mockResolvedValueOnce('data:image/png;base64,nova')
    await act(async () => {
      latest.refreshCover('a')
    })
    await flush()

    expect(getGameCover).toHaveBeenCalledTimes(2)
    expect(parseCovers().a).toBe('data:image/png;base64,nova')
  })

  it('refreshCover descarta a resposta de capa que já estava em voo', async () => {
    getGames.mockResolvedValue([game('a')])
    let resolveStale: (value: string | null) => void = () => undefined
    getGameCover.mockReturnValueOnce(
      new Promise<string | null>((resolve) => {
        resolveStale = resolve
      })
    )
    render()
    await flush()

    await act(async () => {
      latest.ensureCovers(['a'])
    })
    await flush()
    expect(getGameCover).toHaveBeenCalledTimes(1)

    getGameCover.mockResolvedValueOnce('data:image/png;base64,nova')
    await act(async () => {
      latest.refreshCover('a')
    })
    await flush()
    expect(parseCovers().a).toBe('data:image/png;base64,nova')

    // A resposta velha chega por último: não pode devolver o fundo para a capa
    // anterior, nem agendar retentativa.
    await act(async () => {
      resolveStale('data:image/png;base64,antiga')
      await Promise.resolve()
    })
    await flush()

    expect(parseCovers().a).toBe('data:image/png;base64,nova')
    expect(getGameCover).toHaveBeenCalledTimes(2)
  })

  it('ignora a resposta da lista depois de desmontar', async () => {
    let resolveGames: (value: Game[]) => void = () => undefined
    getGames.mockReturnValue(
      new Promise<Game[]>((resolve) => {
        resolveGames = resolve
      })
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render()
    expect(text('loading')).toBe('true')
    // O carregamento começa no microtask do efeito; deixa o pedido em voo.
    await flush()
    expect(getGames).toHaveBeenCalledTimes(1)

    act(() => root.unmount())
    mounted = false
    await act(async () => {
      resolveGames([game('a')])
      await Promise.resolve()
    })

    expect(getGames).toHaveBeenCalledTimes(1)
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })
})
