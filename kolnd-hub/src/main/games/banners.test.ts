import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getStoredGames: vi.fn(),
  fetchSteamBanner: vi.fn()
}))

vi.mock('../store', () => ({ getStoredGames: mocks.getStoredGames }))
vi.mock('./iconOnline', () => ({ fetchSteamBanner: mocks.fetchSteamBanner }))
vi.mock('../logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { getGameBannerAsync } from './banners'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getStoredGames.mockReturnValue([])
  mocks.fetchSteamBanner.mockResolvedValue(null)
})

describe('getGameBannerAsync', () => {
  it('recusa id inválido sem tocar na rede', async () => {
    for (const id of [null, undefined, 42, '', '   ', '../etc']) {
      await expect(getGameBannerAsync(id)).resolves.toBeNull()
    }
    expect(mocks.fetchSteamBanner).not.toHaveBeenCalled()
  })

  it('devolve null quando o jogo não existe', async () => {
    mocks.getStoredGames.mockReturnValue([{ id: 'outro', steamAppId: 10 }])

    await expect(getGameBannerAsync('g1')).resolves.toBeNull()
    expect(mocks.fetchSteamBanner).not.toHaveBeenCalled()
  })

  it('devolve null sem tocar na rede quando não há steamAppId inteiro > 0', async () => {
    const invalid = [
      { id: 'g1' },
      { id: 'g1', steamAppId: 0 },
      { id: 'g1', steamAppId: -5 },
      { id: 'g1', steamAppId: 1.5 },
      { id: 'g1', steamAppId: '10' }
    ]
    for (const game of invalid) {
      mocks.getStoredGames.mockReturnValue([game])
      await expect(getGameBannerAsync('g1')).resolves.toBeNull()
    }
    expect(mocks.fetchSteamBanner).not.toHaveBeenCalled()
  })

  it('devolve data URL a partir do banner da Steam', async () => {
    mocks.getStoredGames.mockReturnValue([{ id: 'g1', steamAppId: 1962700 }])
    mocks.fetchSteamBanner.mockResolvedValue({
      buffer: Buffer.from('HERO'),
      ext: '.jpg',
      source: 'steam-cdn',
      url: 'https://cdn.cloudflare.steamstatic.com/steam/apps/1962700/library_hero.jpg'
    })

    const result = await getGameBannerAsync('g1')

    expect(mocks.fetchSteamBanner).toHaveBeenCalledWith(1962700)
    expect(result).toBe(`data:image/jpeg;base64,${Buffer.from('HERO').toString('base64')}`)
    expect(result?.startsWith('data:image/')).toBe(true)
  })

  it('devolve null quando a fonte online não entrega arte válida', async () => {
    mocks.getStoredGames.mockReturnValue([{ id: 'g1', steamAppId: 10 }])
    mocks.fetchSteamBanner.mockResolvedValue(null)

    await expect(getGameBannerAsync('g1')).resolves.toBeNull()
  })

  it('não lança quando a busca online falha', async () => {
    mocks.getStoredGames.mockReturnValue([{ id: 'g1', steamAppId: 10 }])
    mocks.fetchSteamBanner.mockRejectedValue(new Error('sem rede'))

    await expect(getGameBannerAsync('g1')).resolves.toBeNull()
  })
})
