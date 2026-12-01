import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReleaseInfo } from '../shared/updates'

const state = vi.hoisted(() => ({
  version: '1.3.2',
  firstRun: false,
  storeAvailable: true,
  seen: null as string | null
}))

const mocks = vi.hoisted(() => ({
  fetchReleaseForVersion: vi.fn(),
  getWhatsNewSeenVersion: vi.fn(),
  setWhatsNewSeenVersion: vi.fn(),
  isStoreAvailable: vi.fn(),
  isFirstRun: vi.fn()
}))

vi.mock('electron', () => ({ app: { getVersion: () => state.version } }))
vi.mock('./appUpdates', () => ({ fetchReleaseForVersion: mocks.fetchReleaseForVersion }))
vi.mock('./firstRun', () => ({ isFirstRun: mocks.isFirstRun }))
vi.mock('./store', () => ({
  getWhatsNewSeenVersion: mocks.getWhatsNewSeenVersion,
  setWhatsNewSeenVersion: mocks.setWhatsNewSeenVersion,
  isStoreAvailable: mocks.isStoreAvailable
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { takeWhatsNew } from './whatsNew'

function releaseInfo(overrides: Partial<ReleaseInfo> = {}): ReleaseInfo {
  return {
    id: 42,
    tag: 'v1.3.2',
    name: 'Kolnd Hub 1.3.2',
    pageUrl: 'https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.3.2',
    publishedAt: '2026-11-30T12:00:00Z',
    notes: '## Alterado\n\n- **Novidade**: algo mudou',
    installer: null,
    ...overrides
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  delete process.env.KOLDND_HUB_TEST_USERDATA
  delete process.env.KOLND_HUB_FORCE_WHATS_NEW
  state.version = '1.3.2'
  state.firstRun = false
  state.storeAvailable = true
  state.seen = null

  mocks.isStoreAvailable.mockImplementation(() => state.storeAvailable)
  mocks.isFirstRun.mockImplementation(() => state.firstRun)
  mocks.getWhatsNewSeenVersion.mockImplementation(() => state.seen)
  mocks.setWhatsNewSeenVersion.mockImplementation((value: string) => {
    state.seen = value
    return { success: true }
  })
  mocks.fetchReleaseForVersion.mockResolvedValue(releaseInfo())
})

describe('takeWhatsNew', () => {
  it('E2E desliga a consulta e o modal', async () => {
    process.env.KOLDND_HUB_TEST_USERDATA = 'C:\\temp\\e2e'
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
  })

  it('sem store confiável não tenta mostrar novidades', async () => {
    state.storeAvailable = false
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
  })

  it('primeira execução registra a versão em silêncio', async () => {
    state.firstRun = true
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('instalação existente sem versão registrada mostra as notas uma vez', async () => {
    const release = releaseInfo()
    mocks.fetchReleaseForVersion.mockResolvedValue(release)

    await expect(takeWhatsNew()).resolves.toEqual({ release })
    expect(mocks.fetchReleaseForVersion).toHaveBeenCalledWith('1.3.2')
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('versão mais nova que a última exibida busca as notas da versão instalada', async () => {
    state.seen = '1.3.1'
    await takeWhatsNew()
    expect(mocks.fetchReleaseForVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('mesma versão não repete a consulta nem regrava o valor', async () => {
    state.seen = '1.3.2'
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
    expect(mocks.setWhatsNewSeenVersion).not.toHaveBeenCalled()
  })

  it('tag com "v" já vista é normalizada sem nova consulta', async () => {
    state.seen = 'v1.3.2'
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('downgrade não anuncia, mas normaliza a versão registrada', async () => {
    state.version = '1.3.1'
    state.seen = '1.3.2'
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.fetchReleaseForVersion).not.toHaveBeenCalled()
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.1')
  })

  it('release sem descrição registra a versão e não abre modal vazio', async () => {
    state.seen = '1.3.1'
    mocks.fetchReleaseForVersion.mockResolvedValue(releaseInfo({ notes: '   ' }))
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('release não encontrada registra a versão para não repetir a consulta', async () => {
    state.seen = '1.3.1'
    mocks.fetchReleaseForVersion.mockResolvedValue(null)
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.setWhatsNewSeenVersion).toHaveBeenCalledWith('1.3.2')
  })

  it('falha de rede não consome o anúncio (tenta de novo na próxima abertura)', async () => {
    state.seen = '1.3.1'
    mocks.fetchReleaseForVersion.mockRejectedValue(new Error('sem rede'))
    await expect(takeWhatsNew()).resolves.toEqual({ release: null })
    expect(mocks.setWhatsNewSeenVersion).not.toHaveBeenCalled()
  })

  it('KOLND_HUB_FORCE_WHATS_NEW força a consulta mesmo com a versão já vista', async () => {
    process.env.KOLND_HUB_FORCE_WHATS_NEW = '1'
    state.seen = '1.3.2'
    const release = releaseInfo()
    mocks.fetchReleaseForVersion.mockResolvedValue(release)
    await expect(takeWhatsNew()).resolves.toEqual({ release })
    expect(mocks.fetchReleaseForVersion).toHaveBeenCalledWith('1.3.2')
  })
})
