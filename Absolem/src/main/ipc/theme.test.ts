import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AbsolemConfig } from '../../shared/config'
import { IPC } from '../../shared/ipc'
import { defaultTheme, type ThemeConfig } from '../../shared/theme'
import { buildThemeExportFile } from '../theme-io'
import type { IpcContext } from './lifecycle'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

interface FakeWindow {
  destroyed: boolean
  sent: Array<{ channel: string; payload: unknown }>
  isDestroyed: () => boolean
  webContents: { send: (channel: string, payload: unknown) => void }
}

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  stat: vi.fn<(...args: unknown[]) => Promise<{ size: number }>>(),
  readFile: vi.fn<(...args: unknown[]) => Promise<string>>(),
  writeFile: vi.fn<(...args: unknown[]) => Promise<void>>(),
  setStoreValue: vi.fn<(...args: unknown[]) => unknown>(),
  showSaveDialog:
    vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePath?: string }>>(),
  showOpenDialog:
    vi.fn<(...args: unknown[]) => Promise<{ canceled: boolean; filePaths?: string[] }>>(),
  theme: null as ThemeConfig | null,
  overlayWindow: null as FakeWindow | null,
  mainWindow: null as FakeWindow | null,
  throwOnSend: false
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler)
  },
  dialog: {
    showSaveDialog: (...args: unknown[]) => state.showSaveDialog(...args),
    showOpenDialog: (...args: unknown[]) => state.showOpenDialog(...args)
  }
}))

vi.mock('fs/promises', () => ({
  stat: (...args: unknown[]) => state.stat(...args),
  readFile: (...args: unknown[]) => state.readFile(...args),
  writeFile: (...args: unknown[]) => state.writeFile(...args)
}))

vi.mock('../store', () => ({
  setStoreValue: (key: string, value: unknown) => state.setStoreValue(key, value)
}))

const theme = await import('./theme')

function makeWindow(): FakeWindow {
  const window: FakeWindow = {
    destroyed: false,
    sent: [],
    isDestroyed: () => window.destroyed,
    webContents: {
      send: (channel, payload) => {
        if (state.throwOnSend) throw new Error('janela fechando')
        window.sent.push({ channel, payload })
      }
    }
  }
  return window
}

function context(): IpcContext {
  return {
    getMainWindow: () => state.mainWindow as never,
    getOverlayWindow: () => state.overlayWindow as never,
    getStoreSnapshot: () => ({ theme: state.theme }) as unknown as AbsolemConfig,
    isQuitting: () => false
  }
}

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

function exportFile(): string {
  return JSON.stringify(buildThemeExportFile(defaultTheme()))
}

beforeEach(() => {
  state.handlers.clear()
  state.stat.mockReset().mockResolvedValue({ size: 128 })
  state.readFile.mockReset().mockResolvedValue(exportFile())
  state.writeFile.mockReset().mockResolvedValue(undefined)
  state.setStoreValue.mockReset().mockReturnValue({ success: true })
  state.showSaveDialog.mockReset().mockResolvedValue({ canceled: false, filePath: 'C:\\tema.json' })
  state.showOpenDialog
    .mockReset()
    .mockResolvedValue({ canceled: false, filePaths: ['C:\\tema.json'] })
  state.theme = defaultTheme()
  state.overlayWindow = null
  state.mainWindow = null
  state.throwOnSend = false
  theme.registerThemeIpc(context())
})

describe('IPC do tema', () => {
  it('theme:get devolve o tema normalizado do store', () => {
    state.theme = { ...defaultTheme(), primaryColor: '#ff0000' }
    const result = invoke(IPC.themeGet) as { ok: true; theme: { primaryColor: string } }
    expect(result.ok).toBe(true)
    expect(result.theme.primaryColor).toBe('#ff0000')
  })

  it('theme:set persiste e empurra o push ao overlay', () => {
    const window = makeWindow()
    state.overlayWindow = window

    const result = invoke(IPC.themeSet, { theme: { primaryColor: '#22c55e' } })

    expect(result).toEqual({ ok: true })
    expect(state.setStoreValue).toHaveBeenCalledWith(
      'theme',
      expect.objectContaining({ primaryColor: '#22c55e' })
    )
    expect(window.sent).toEqual([
      {
        channel: IPC.themeChanged,
        payload: expect.objectContaining({ primaryColor: '#22c55e' }) as ThemeConfig
      }
    ])
  })

  it('theme:set com persist:false não grava mas empurra a prévia', () => {
    const window = makeWindow()
    state.overlayWindow = window

    expect(invoke(IPC.themeSet, { theme: { scale: 1.2 }, persist: false })).toEqual({ ok: true })
    expect(state.setStoreValue).not.toHaveBeenCalled()
    expect(window.sent).toHaveLength(1)
  })

  it('theme:set recusa payload inválido', () => {
    for (const payload of [
      undefined,
      null,
      'tema',
      {},
      { theme: 'x' },
      { theme: {}, persist: 'sim' }
    ]) {
      expect(invoke(IPC.themeSet, payload)).toMatchObject({ ok: false })
    }
    expect(state.setStoreValue).not.toHaveBeenCalled()
  })

  it('theme:set propaga falha de gravação sem empurrar push', () => {
    const window = makeWindow()
    state.overlayWindow = window
    state.setStoreValue.mockReturnValue({ success: false, error: 'disco cheio' })

    expect(invoke(IPC.themeSet, { theme: { primaryColor: '#000000' } })).toEqual({
      ok: false,
      error: 'disco cheio'
    })
    expect(window.sent).toHaveLength(0)
  })

  it('theme:set usa mensagem padrão quando a gravação falha sem motivo', () => {
    state.setStoreValue.mockReturnValue({ success: false })
    expect(invoke(IPC.themeSet, { theme: {} })).toEqual({
      ok: false,
      error: 'Falha ao salvar o tema.'
    })
  })

  it('push de tema não quebra com janela destruída ou fechando', () => {
    const window = makeWindow()
    state.overlayWindow = window
    window.destroyed = true
    expect(invoke(IPC.themeSet, { theme: {}, persist: false })).toEqual({ ok: true })
    expect(window.sent).toHaveLength(0)

    window.destroyed = false
    state.throwOnSend = true
    expect(invoke(IPC.themeSet, { theme: {}, persist: false })).toEqual({ ok: true })
  })

  it('theme:export recusa payload e usa o diálogo sem janela pai', async () => {
    expect(await invoke(IPC.themeExport, { extra: true })).toMatchObject({ ok: false })

    const result = await invoke(IPC.themeExport)
    expect(result).toEqual({ ok: true, canceled: false, filePath: 'C:\\tema.json' })
    expect(state.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'absolem-tema.json' })
    )
    expect(state.writeFile).toHaveBeenCalledWith(
      'C:\\tema.json',
      expect.stringContaining('"app": "absolem"'),
      'utf8'
    )
  })

  it('theme:export usa a janela principal como pai quando existe', async () => {
    const main = makeWindow()
    state.mainWindow = main

    await invoke(IPC.themeExport)

    expect(state.showSaveDialog).toHaveBeenCalledWith(main, expect.any(Object))
  })

  it('theme:export trata cancelamento, destino ausente e falha de escrita', async () => {
    state.showSaveDialog.mockResolvedValue({ canceled: true })
    expect(await invoke(IPC.themeExport)).toEqual({ ok: true, canceled: true })

    state.showSaveDialog.mockResolvedValue({ canceled: false })
    expect(await invoke(IPC.themeExport)).toEqual({
      ok: false,
      error: 'Nenhum arquivo de destino foi escolhido.'
    })

    state.showSaveDialog.mockResolvedValue({ canceled: false, filePath: 'C:\\tema.json' })
    state.writeFile.mockRejectedValue(new Error('sem permissão'))
    expect(await invoke(IPC.themeExport)).toEqual({
      ok: false,
      error: 'Falha ao exportar o tema: sem permissão'
    })
  })

  it('theme:import aplica o tema válido e persiste', async () => {
    const window = makeWindow()
    state.overlayWindow = window

    const result = (await invoke(IPC.themeImport)) as {
      ok: true
      canceled: boolean
      warnings: string[]
    }

    expect(result.ok).toBe(true)
    expect(result.canceled).toBe(false)
    expect(state.showOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({ properties: ['openFile'] })
    )
    expect(state.setStoreValue).toHaveBeenCalledWith('theme', expect.objectContaining({}))
    expect(window.sent[0]?.channel).toBe(IPC.themeChanged)
  })

  it('theme:import recusa payload e arquivo grande', async () => {
    expect(await invoke(IPC.themeImport, [1])).toMatchObject({ ok: false })

    state.stat.mockResolvedValue({ size: 65 * 1024 })
    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'O arquivo de tema passa de 64 KB e não foi importado.'
    })
    expect(state.writeFile).not.toHaveBeenCalled()
  })

  it('theme:import trata cancelamento, JSON inválido e arquivo de outro app', async () => {
    state.showOpenDialog.mockResolvedValue({ canceled: true })
    expect(await invoke(IPC.themeImport)).toEqual({ ok: true, canceled: true, warnings: [] })

    state.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [] })
    expect(await invoke(IPC.themeImport)).toMatchObject({ ok: false })

    state.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ['C:\\tema.json'] })
    state.readFile.mockResolvedValue('{ não é json')
    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'O arquivo não contém JSON válido.'
    })

    state.readFile.mockResolvedValue('[]')
    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'O arquivo não contém um objeto de tema.'
    })

    state.readFile.mockResolvedValue(JSON.stringify({ app: 'outro', kind: 'theme', theme: {} }))
    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'O arquivo não é um tema do Absolem.'
    })
  })

  it('theme:import não aplica quando a persistência falha', async () => {
    state.setStoreValue.mockReturnValue({ success: false, error: 'disco cheio' })

    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'Falha ao aplicar o tema importado: disco cheio'
    })
  })

  it('theme:import de arquivo cru (sem metadados) também é aceito', async () => {
    state.readFile.mockResolvedValue(JSON.stringify({ primaryColor: '#123456' }))

    const result = (await invoke(IPC.themeImport)) as {
      ok: true
      theme: { primaryColor: string }
    }
    expect(result.theme.primaryColor).toBe('#123456')
  })

  it('theme:import engole falha de leitura em mensagem única', async () => {
    state.stat.mockRejectedValue(new Error('sumiu'))
    expect(await invoke(IPC.themeImport)).toEqual({
      ok: false,
      error: 'Falha ao importar o tema: sumiu'
    })
  })
})
