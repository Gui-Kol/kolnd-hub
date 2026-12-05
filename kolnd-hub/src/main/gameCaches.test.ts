import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fsMock = vi.hoisted(() => ({
  readdir: vi.fn(),
  lstat: vi.fn(),
  unlink: vi.fn(),
  rmdir: vi.fn()
}))
const directorySizeMock = vi.hoisted(() => ({ measureDirectory: vi.fn() }))
const steamMock = vi.hoisted(() => ({
  findSteamRootAsync: vi.fn(),
  findSteamLibrariesAsync: vi.fn()
}))
const gamesMock = vi.hoisted(() => ({ getGames: vi.fn() }))
const launchMock = vi.hoisted(() => ({ runningGamesMap: vi.fn() }))
const ipcMock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))

// Nenhum arquivo real é tocado: fs/promises é 100% simulado.
vi.mock('fs/promises', () => fsMock)
vi.mock('./directorySize', () => directorySizeMock)
vi.mock('./steamScanner', () => steamMock)
vi.mock('./games', () => gamesMock)
vi.mock('./games/launch', () => launchMock)
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcMock.handlers.set(channel, handler)
    }
  }
}))

import { cleanGameCaches, previewGameCaches } from './gameCaches'
import { registerGameCachesIpc } from './ipc/gameCaches'

const LOCAL_APPDATA = 'C:\\Users\\u\\AppData\\Local'
const USER_PROFILE = 'C:\\Users\\u'
const D3D_ROOT = `${LOCAL_APPDATA}\\D3DSCache`
const STEAM_ROOT = 'C:\\Steam'
const STEAM_LIBRARY = 'C:\\SteamLibrary'
const STEAM_CACHE = `${STEAM_LIBRARY}\\steamapps\\shadercache`

type Kind = 'file' | 'dir' | 'link' | 'other'

function dirent(
  name: string,
  kind: Kind
): {
  name: string
  isDirectory: () => boolean
  isFile: () => boolean
  isSymbolicLink: () => boolean
} {
  return {
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => kind === 'link'
  }
}

function errno(code: string): Error {
  return Object.assign(new Error(code), { code })
}

interface StatInfo {
  directory?: boolean
  symlink?: boolean
  size?: number
}

/** Configura lstat/readdir a partir de mapas caminho → informação. */
function setup(options: {
  stats?: Record<string, StatInfo | string>
  listing?: Record<string, ReturnType<typeof dirent>[] | string>
}): void {
  const stats = options.stats ?? {}
  const listing = options.listing ?? {}

  fsMock.lstat.mockImplementation(async (path: string) => {
    const info = stats[path]
    if (info === undefined) throw errno('ENOENT')
    if (typeof info === 'string') throw errno(info)
    return {
      isDirectory: () => info.directory ?? false,
      isSymbolicLink: () => info.symlink ?? false,
      isFile: () => !(info.directory ?? false) && !(info.symlink ?? false),
      size: info.size ?? 0
    }
  })

  fsMock.readdir.mockImplementation((path: string) => {
    const value = listing[path]
    if (value === undefined) throw errno('ENOENT')
    if (typeof value === 'string') throw errno(value)
    return Promise.resolve(value)
  })
}

const originalEnv = {
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  USERPROFILE: process.env.USERPROFILE
}

beforeEach(() => {
  process.env.LOCALAPPDATA = LOCAL_APPDATA
  process.env.USERPROFILE = USER_PROFILE
  fsMock.readdir.mockReset()
  fsMock.lstat.mockReset()
  fsMock.unlink.mockReset().mockResolvedValue(undefined)
  fsMock.rmdir.mockReset().mockResolvedValue(undefined)
  directorySizeMock.measureDirectory
    .mockReset()
    .mockResolvedValue({ sizeBytes: 0, fileCount: 0, truncated: false })
  steamMock.findSteamRootAsync.mockReset().mockResolvedValue(null)
  steamMock.findSteamLibrariesAsync.mockReset().mockResolvedValue([])
  gamesMock.getGames.mockReset().mockReturnValue([])
  launchMock.runningGamesMap.mockReset().mockResolvedValue({ ok: true, running: {} })
  ipcMock.handlers.clear()
})

afterEach(() => {
  if (originalEnv.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA
  else process.env.LOCALAPPDATA = originalEnv.LOCALAPPDATA
  if (originalEnv.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = originalEnv.USERPROFILE
})

type FakeDirent = ReturnType<typeof dirent>

function setupD3d(
  entries: FakeDirent[] = [],
  extra: { stats?: Record<string, StatInfo>; listing?: Record<string, FakeDirent[]> } = {}
): void {
  setup({
    stats: { [D3D_ROOT]: { directory: true }, ...(extra.stats ?? {}) },
    listing: { [D3D_ROOT]: entries, ...(extra.listing ?? {}) }
  })
}

describe('previewGameCaches', () => {
  it('mede o cache de driver e devolve caminho seguro, tamanho, arquivos e truncated', async () => {
    setupD3d([])
    directorySizeMock.measureDirectory.mockResolvedValue({
      sizeBytes: 123,
      fileCount: 4,
      truncated: true
    })

    const result = await previewGameCaches()
    expect(result.ok).toBe(true)
    const d3d = result.targets.find((target) => target.id === 'd3d')
    expect(d3d).toMatchObject({
      paths: ['%LOCALAPPDATA%\\D3DSCache'],
      sizeBytes: 123,
      fileCount: 4,
      truncated: true,
      acessivel: true,
      podeLimpar: true,
      emUso: 'nao-verificado'
    })
    expect(d3d?.motivo).toBeUndefined()

    const nvidia = result.targets.find((target) => target.id === 'nvidia-dx')
    expect(nvidia?.acessivel).toBe(false)
    expect(nvidia?.podeLimpar).toBe(false)
    expect(nvidia?.motivo).toContain('não encontrada')

    const steam = result.targets.find((target) => target.id === 'steam-shadercache')
    expect(steam?.motivo).toContain('Steam não encontrada')
  })

  it('sem %LOCALAPPDATA% recusa os drivers com motivo, sem lançar', async () => {
    delete process.env.LOCALAPPDATA
    const result = await previewGameCaches()
    expect(result.ok).toBe(true)
    for (const id of ['d3d', 'nvidia-dx', 'nvidia-gl', 'amd-dx'] as const) {
      const target = result.targets.find((entry) => entry.id === id)
      expect(target?.acessivel).toBe(false)
      expect(target?.podeLimpar).toBe(false)
      expect(target?.paths).toEqual([])
      expect(target?.motivo).toContain('%LOCALAPPDATA%')
    }
  })

  it('recusa raiz que é symlink/junction', async () => {
    setup({ stats: { [D3D_ROOT]: { directory: true, symlink: true } } })
    const result = await previewGameCaches()
    const d3d = result.targets.find((target) => target.id === 'd3d')
    expect(d3d?.acessivel).toBe(false)
    expect(d3d?.podeLimpar).toBe(false)
    expect(d3d?.motivo).toContain('link')
    expect(directorySizeMock.measureDirectory).not.toHaveBeenCalled()
  })

  it('Steam: com jogo rodando fica emUso=sim, podeLimpar=false e consulta processos uma vez', async () => {
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([STEAM_LIBRARY])
    const appDir = `${STEAM_CACHE}\\440`
    setup({
      stats: {
        [STEAM_CACHE]: { directory: true },
        [appDir]: { directory: true }
      },
      listing: {
        [STEAM_CACHE]: [
          dirent('440', 'dir'),
          dirent('temp', 'dir'),
          dirent('999', 'link'),
          dirent('0', 'dir')
        ],
        [appDir]: []
      }
    })
    directorySizeMock.measureDirectory.mockResolvedValue({
      sizeBytes: 50,
      fileCount: 2,
      truncated: false
    })
    gamesMock.getGames.mockReturnValue([{ id: 'game-1' }])
    launchMock.runningGamesMap.mockResolvedValue({ ok: true, running: { 'game-1': true } })

    const result = await previewGameCaches()
    const steam = result.targets.find((target) => target.id === 'steam-shadercache')
    expect(steam).toMatchObject({
      acessivel: true,
      emUso: 'sim',
      podeLimpar: false,
      appIds: [440],
      paths: [STEAM_CACHE]
    })
    expect(steam?.motivo).toContain('Feche os jogos')
    expect(launchMock.runningGamesMap).toHaveBeenCalledTimes(1)
    expect(launchMock.runningGamesMap).toHaveBeenCalledWith(['game-1'])
  })

  it('Steam: falha da listagem de processos fica nao-verificado e não libera limpeza', async () => {
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([STEAM_LIBRARY])
    const appDir = `${STEAM_CACHE}\\440`
    setup({
      stats: { [STEAM_CACHE]: { directory: true }, [appDir]: { directory: true } },
      listing: { [STEAM_CACHE]: [dirent('440', 'dir')], [appDir]: [] }
    })
    gamesMock.getGames.mockReturnValue([{ id: 'game-1' }])
    launchMock.runningGamesMap.mockResolvedValue({ ok: false, running: {} })

    const result = await previewGameCaches()
    const steam = result.targets.find((target) => target.id === 'steam-shadercache')
    expect(steam?.emUso).toBe('nao-verificado')
    expect(steam?.podeLimpar).toBe(false)
    expect(steam?.motivo).toContain('Não foi possível verificar')
  })

  it('Steam: sem appids numéricos não libera limpeza', async () => {
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([STEAM_LIBRARY])
    setup({
      stats: { [STEAM_CACHE]: { directory: true } },
      listing: { [STEAM_CACHE]: [dirent('temp', 'dir')] }
    })

    const result = await previewGameCaches()
    const steam = result.targets.find((target) => target.id === 'steam-shadercache')
    expect(steam?.acessivel).toBe(true)
    expect(steam?.emUso).toBe('nao')
    expect(steam?.podeLimpar).toBe(false)
    expect(steam?.motivo).toContain('Nenhum cache')
  })

  it('Steam: sem bibliotecas fica inacessível, sem exceção', async () => {
    setup({ stats: {} })
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([])
    const result = await previewGameCaches()
    const steam = result.targets.find((target) => target.id === 'steam-shadercache')
    expect(steam?.acessivel).toBe(false)
    expect(steam?.motivo).toContain('Nenhuma biblioteca')
  })
})

describe('cleanGameCaches', () => {
  it('remove arquivos e subpastas vazias, preserva a raiz e soma os contadores', async () => {
    const sub = `${D3D_ROOT}\\sub`
    setupD3d(
      [
        dirent('a.bin', 'file'),
        dirent('sub', 'dir'),
        dirent('link', 'link'),
        dirent('b.bin', 'file')
      ],
      {
        stats: {
          [`${D3D_ROOT}\\a.bin`]: { size: 10 },
          [`${D3D_ROOT}\\b.bin`]: { size: 20 },
          [sub]: { directory: true },
          [`${sub}\\c.bin`]: { size: 30 }
        }
      }
    )
    // `sub` precisa listar o arquivo interno.
    fsMock.readdir.mockImplementation((path: string) => {
      if (path === D3D_ROOT) {
        return Promise.resolve([
          dirent('a.bin', 'file'),
          dirent('sub', 'dir'),
          dirent('link', 'link'),
          dirent('b.bin', 'file')
        ])
      }
      if (path === sub) return Promise.resolve([dirent('c.bin', 'file')])
      throw errno('ENOENT')
    })

    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]).toMatchObject({
      id: 'd3d',
      arquivos: 3,
      bytes: 60,
      pulados: 0,
      erros: 0
    })
    expect(result.targets[0].motivo).toBeUndefined()
    expect(result).toMatchObject({ arquivos: 3, bytes: 60 })

    expect(fsMock.unlink).toHaveBeenCalledWith(`${D3D_ROOT}\\a.bin`)
    expect(fsMock.unlink).toHaveBeenCalledWith(`${D3D_ROOT}\\b.bin`)
    expect(fsMock.unlink).toHaveBeenCalledWith(`${sub}\\c.bin`)
    expect(fsMock.unlink).not.toHaveBeenCalledWith(`${D3D_ROOT}\\link`)
    expect(fsMock.rmdir).toHaveBeenCalledWith(sub)
    expect(fsMock.rmdir).not.toHaveBeenCalledWith(D3D_ROOT)
  })

  it('conta travado/sem permissão em pulados e falha inesperada em erros', async () => {
    const locked = `${D3D_ROOT}\\locked.bin`
    const broken = `${D3D_ROOT}\\broken.bin`
    const okFile = `${D3D_ROOT}\\ok.bin`
    setupD3d(
      [dirent('locked.bin', 'file'), dirent('broken.bin', 'file'), dirent('ok.bin', 'file')],
      {
        stats: {
          [locked]: { size: 1 },
          [broken]: { size: 2 },
          [okFile]: { size: 5 }
        }
      }
    )
    fsMock.unlink.mockImplementation(async (path: string) => {
      if (path === locked) throw errno('EPERM')
      if (path === broken) throw errno('EIO')
      return undefined
    })

    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0]).toMatchObject({
      arquivos: 1,
      bytes: 5,
      pulados: 1,
      erros: 1
    })
    expect(result.targets[0].motivo).toContain('em uso ou sem permissão')
    expect(result.targets[0].motivo).toContain('falha')
  })

  it('quando todos estão travados devolve ok=true com motivo e nada removido', async () => {
    setupD3d([dirent('a.bin', 'file'), dirent('b.bin', 'file')], {
      stats: {
        [`${D3D_ROOT}\\a.bin`]: { size: 1 },
        [`${D3D_ROOT}\\b.bin`]: { size: 1 }
      }
    })
    fsMock.unlink.mockRejectedValue(errno('EACCES'))

    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0]).toMatchObject({ arquivos: 0, pulados: 2, erros: 0 })
    expect(result.targets[0].motivo).toContain('mantidos')
  })

  it('ignora symlink dentro da raiz', async () => {
    setupD3d([dirent('link', 'link')])
    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(fsMock.unlink).not.toHaveBeenCalled()
    expect(fsMock.rmdir).not.toHaveBeenCalled()
  })

  it('recusa a limpeza do Steam com jogo rodando, sem apagar nada', async () => {
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([STEAM_LIBRARY])
    const appDir = `${STEAM_CACHE}\\440`
    setup({
      stats: { [STEAM_CACHE]: { directory: true }, [appDir]: { directory: true } },
      listing: { [STEAM_CACHE]: [dirent('440', 'dir')], [appDir]: [dirent('shader.bin', 'file')] }
    })
    gamesMock.getGames.mockReturnValue([{ id: 'game-1' }])
    launchMock.runningGamesMap.mockResolvedValue({ ok: true, running: { 'game-1': true } })

    const result = await cleanGameCaches({ alvos: ['steam-shadercache'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0]).toMatchObject({ arquivos: 0, bytes: 0 })
    expect(result.targets[0].motivo).toContain('Feche os jogos')
    expect(fsMock.unlink).not.toHaveBeenCalled()
    expect(fsMock.rmdir).not.toHaveBeenCalled()
  })

  it('Steam: limpa só appids numéricos, remove o diretório do appid e preserva a raiz', async () => {
    steamMock.findSteamRootAsync.mockResolvedValue(STEAM_ROOT)
    steamMock.findSteamLibrariesAsync.mockResolvedValue([STEAM_LIBRARY])
    const appDir = `${STEAM_CACHE}\\440`
    const tempDir = `${STEAM_CACHE}\\temp`
    setup({
      stats: {
        [STEAM_CACHE]: { directory: true },
        [appDir]: { directory: true },
        [`${appDir}\\shader.bin`]: { size: 42 }
      },
      listing: {
        [STEAM_CACHE]: [dirent('440', 'dir'), dirent('temp', 'dir')],
        [appDir]: [dirent('shader.bin', 'file')]
      }
    })

    const result = await cleanGameCaches({ alvos: ['steam-shadercache'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0]).toMatchObject({ arquivos: 1, bytes: 42, erros: 0 })
    expect(fsMock.unlink).toHaveBeenCalledWith(`${appDir}\\shader.bin`)
    expect(fsMock.rmdir).toHaveBeenCalledWith(appDir)
    expect(fsMock.rmdir).not.toHaveBeenCalledWith(tempDir)
    expect(fsMock.rmdir).not.toHaveBeenCalledWith(STEAM_CACHE)
  })

  it('raiz que sumiu no meio vira erro contabilizado, sem abortar o resultado', async () => {
    let rootReads = 0
    fsMock.lstat.mockImplementation(async (path: string) => {
      if (path === D3D_ROOT) {
        return {
          isDirectory: () => true,
          isSymbolicLink: () => false,
          isFile: () => false,
          size: 0
        }
      }
      throw errno('ENOENT')
    })
    fsMock.readdir.mockImplementation((path: string) => {
      if (path === D3D_ROOT) {
        rootReads += 1
        if (rootReads > 1) throw errno('ENOENT')
        return Promise.resolve([])
      }
      throw errno('ENOENT')
    })

    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0].erros).toBe(1)
    expect(result.targets[0].motivo).toContain('falha')
  })

  it('raiz symlink/junction é recusada na limpeza', async () => {
    setup({ stats: { [D3D_ROOT]: { directory: true, symlink: true } } })
    const result = await cleanGameCaches({ alvos: ['d3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets[0]).toMatchObject({ arquivos: 0, bytes: 0 })
    expect(result.targets[0].motivo).toContain('link')
    expect(fsMock.unlink).not.toHaveBeenCalled()
  })

  it('recusa request inválido sem tocar no fs e sem ecoar caminho injetado', async () => {
    const injected = 'C:\\Users\\alguem\\AppData\\Local\\D3DSCache'

    const extraKey = await cleanGameCaches({ alvos: ['d3d'], caminho: injected })
    expect(extraKey.ok).toBe(false)
    expect(extraKey.targets).toEqual([])
    expect(extraKey.error).not.toContain('alguem')

    const unknown = await cleanGameCaches({ alvos: [injected] })
    expect(unknown.ok).toBe(false)
    expect(unknown.error).not.toContain('D3DSCache')

    expect((await cleanGameCaches({ alvos: [] })).ok).toBe(false)
    expect((await cleanGameCaches(null)).ok).toBe(false)
    expect(fsMock.unlink).not.toHaveBeenCalled()
    expect(fsMock.rmdir).not.toHaveBeenCalled()
  })

  it('deduplica ids repetidos e limpa só uma vez', async () => {
    setupD3d([])
    const result = await cleanGameCaches({ alvos: ['d3d', 'd3d'] })
    expect(result.ok).toBe(true)
    expect(result.targets).toHaveLength(1)
  })
})

describe('registerGameCachesIpc', () => {
  it('registra preview/clean e recusa argumentos extras', async () => {
    registerGameCachesIpc()
    expect(ipcMock.handlers.has('game-caches:preview')).toBe(true)
    expect(ipcMock.handlers.has('game-caches:clean')).toBe(true)

    setup({ stats: {} })
    const preview = (await ipcMock.handlers.get('game-caches:preview')?.({}, 'extra')) as {
      ok: boolean
    }
    expect(preview.ok).toBe(false)

    const clean = (await ipcMock.handlers.get('game-caches:clean')?.(
      {},
      { alvos: ['d3d'] },
      'x'
    )) as {
      ok: boolean
    }
    expect(clean.ok).toBe(false)
  })

  it('clean com payload inválido devolve erro genérico', async () => {
    registerGameCachesIpc()
    const handler = ipcMock.handlers.get('game-caches:clean')
    const result = (await handler?.({}, { alvos: ['C:\\Windows'] })) as {
      ok: boolean
      error?: string
    }
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('Windows')
  })
})
