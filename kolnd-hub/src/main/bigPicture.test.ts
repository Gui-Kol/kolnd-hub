import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getBigPicturePrefs: vi.fn(),
  setBigPicturePrefs: vi.fn(),
  isAnyUninstallInProgress: vi.fn(() => false),
  appOnce: vi.fn(),
  displays: [] as Array<{
    id: number | string
    label: string
    primary: boolean
    bounds: { x: number; y: number; width: number; height: number }
  }>
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  screen: {
    getAllDisplays: () => mocks.displays,
    getPrimaryDisplay: () => mocks.displays.find((display) => display.primary) ?? undefined
  },
  app: { once: mocks.appOnce }
}))
vi.mock('./store', () => ({
  getBigPicturePrefs: mocks.getBigPicturePrefs,
  setBigPicturePrefs: mocks.setBigPicturePrefs
}))
vi.mock('./uninstaller', () => ({
  isAnyUninstallInProgress: mocks.isAnyUninstallInProgress
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { registerBigPictureIpc, toggleBigPicture } from './bigPicture'
import type { IpcContext } from './ipc/lifecycle'
import {
  BIG_PICTURE_CAPTURE_JPEG_QUALITY,
  BIG_PICTURE_CAPTURE_MAX_BYTES,
  BIG_PICTURE_CAPTURE_TIMEOUT_MS
} from '../shared/bigPicture'

const CAPTURE_JPEG = Buffer.from('captura-jpeg')
const CAPTURE_DATA_URL = `data:image/jpeg;base64,${CAPTURE_JPEG.toString('base64')}`
const PNG_DATA_URL = 'data:image/png;base64,Y2FwdHVyYQ=='
const CAPTURE_WIDTH = 1000
const CAPTURE_HEIGHT = 700

interface FakeImage {
  isEmpty: () => boolean
  toDataURL: () => string
  toJPEG: (quality?: number) => Buffer
  getSize: () => { width: number; height: number }
}

function createImage(overrides: Partial<FakeImage> = {}): FakeImage {
  return {
    isEmpty: () => false,
    toDataURL: () => PNG_DATA_URL,
    toJPEG: vi.fn(() => CAPTURE_JPEG),
    getSize: () => ({ width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT }),
    ...overrides
  }
}

class FakeWindow extends EventEmitter {
  bounds = { x: 40, y: 50, width: 1000, height: 700 }
  maximized = false
  fullScreen = false
  destroyed = false
  webContents = {
    send: vi.fn(),
    isDestroyed: vi.fn(() => false),
    capturePage: vi.fn<() => Promise<FakeImage>>(async () => createImage())
  }
  getBounds = vi.fn(() => ({ ...this.bounds }))
  isMaximized = vi.fn(() => this.maximized)
  isFullScreen = vi.fn(() => this.fullScreen)
  isDestroyed = vi.fn(() => this.destroyed)
  unmaximize = vi.fn(() => {
    this.maximized = false
  })
  maximize = vi.fn(() => {
    this.maximized = true
  })
  setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => {
    this.bounds = { ...bounds }
  })
  setFullScreen = vi.fn((value: boolean) => {
    this.fullScreen = value
  })
}

const PRIMARY = {
  id: 20,
  label: '  Principal  ',
  primary: true,
  bounds: { x: 0, y: 0, width: 2560, height: 1440 }
}
const LEFT = {
  id: 30,
  label: 'Esquerda',
  primary: false,
  bounds: { x: -1080, y: 0, width: 1080, height: 1920 }
}
const RIGHT = {
  id: 10,
  label: '',
  primary: false,
  bounds: { x: 1920, y: 0, width: 1920, height: 1080 }
}

const CAPTURE_FIELDS = {
  captureDataUrl: CAPTURE_DATA_URL,
  captureWidth: CAPTURE_WIDTH,
  captureHeight: CAPTURE_HEIGHT
}
const NO_CAPTURE_FIELDS = {
  captureDataUrl: null,
  captureWidth: null,
  captureHeight: null
}

let current: FakeWindow
let previous: FakeWindow | null = null

const ctx = { getMainWindow: () => current as never } as unknown as IpcContext

function call(channel: string, ...args: unknown[]): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return handler({}, ...args)
}

beforeEach(() => {
  if (previous) previous.emit('closed')
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.isAnyUninstallInProgress.mockReturnValue(false)
  mocks.getBigPicturePrefs.mockReturnValue({ monitorId: null, hudButton: 11, sounds: true })
  mocks.setBigPicturePrefs.mockImplementation((value: unknown) => ({
    success: true,
    prefs: value
  }))
  mocks.displays = [
    { ...RIGHT, bounds: { ...RIGHT.bounds } },
    { ...PRIMARY, bounds: { ...PRIMARY.bounds } },
    { ...LEFT, bounds: { ...LEFT.bounds } }
  ]
  current = new FakeWindow()
  previous = current
  registerBigPictureIpc(ctx)
})

describe('prefs e monitores', () => {
  it('get-prefs devolve o normalizador do store', () => {
    const prefs = { monitorId: '20', hudButton: 4, sounds: false }
    mocks.getBigPicturePrefs.mockReturnValue(prefs)
    expect(call('bigPicture:get-prefs')).toEqual(prefs)
  })

  it('set-prefs encaminha o objeto cru ao store (main valida)', () => {
    const raw = { monitorId: 'lixo', hudButton: 99 }
    call('bigPicture:set-prefs', raw)
    expect(mocks.setBigPicturePrefs).toHaveBeenCalledWith(raw)
  })

  it('get-monitors mapeia id/label/resolução, primário primeiro e depois x/y', () => {
    expect(call('bigPicture:get-monitors')).toEqual([
      { id: '20', label: 'Principal', primary: true, width: 2560, height: 1440 },
      { id: '30', label: 'Esquerda', primary: false, width: 1080, height: 1920 },
      { id: '10', label: 'Monitor 3', primary: false, width: 1920, height: 1080 }
    ])
  })
})

describe('bigPicture:enter', () => {
  it('captura em JPEG q92 com dimensões, uma vez antes do fullscreen', async () => {
    const order: string[] = []
    const toJPEG = vi.fn(() => CAPTURE_JPEG)
    current.webContents.capturePage.mockImplementationOnce(async () => {
      order.push('capture')
      return createImage({ toJPEG })
    })
    current.setFullScreen.mockImplementation((value: boolean) => {
      if (value) order.push('fullscreen')
      current.fullScreen = value
    })

    const result = await call('bigPicture:enter')

    expect(result).toEqual({ ok: true, monitorId: '20', ...CAPTURE_FIELDS })
    expect(order).toEqual(['capture', 'fullscreen'])
    expect(current.webContents.capturePage).toHaveBeenCalledTimes(1)
    expect(toJPEG).toHaveBeenCalledWith(BIG_PICTURE_CAPTURE_JPEG_QUALITY)
    expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:enter-requested', {
      ...CAPTURE_FIELDS
    })
  })

  it('salva o snapshot antes e posiciona a janela no monitor configurado', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '30', hudButton: 11, sounds: true })
    const original = { ...current.bounds }

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '30',
      ...CAPTURE_FIELDS
    })

    expect(current.setBounds).toHaveBeenCalledWith(LEFT.bounds)
    expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
    expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:enter-requested', {
      ...CAPTURE_FIELDS
    })
    expect(call('bigPicture:status')).toEqual({ active: true })

    // Exit restaura o snapshot tirado ANTES de setBounds.
    call('bigPicture:exit')
    current.emit('leave-full-screen')
    expect(current.setBounds).toHaveBeenLastCalledWith(original)
    expect(call('bigPicture:status')).toEqual({ active: false })
  })

  it('sem monitor configurado usa o primário', async () => {
    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...CAPTURE_FIELDS
    })
    expect(current.setBounds).toHaveBeenCalledWith(PRIMARY.bounds)
  })

  it('falha de captura vira null e nunca bloqueia a entrada', async () => {
    current.webContents.capturePage.mockRejectedValueOnce(new Error('sem compositor'))

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...NO_CAPTURE_FIELDS
    })
    expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
    expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:enter-requested', {
      ...NO_CAPTURE_FIELDS
    })
  })

  it('captura lenta (>220 ms) estoura o orçamento e entra sem imagem', async () => {
    vi.useFakeTimers()
    try {
      current.webContents.capturePage.mockImplementationOnce(() => new Promise(() => {}))

      const pending = call('bigPicture:enter') as Promise<unknown>
      await vi.advanceTimersByTimeAsync(BIG_PICTURE_CAPTURE_TIMEOUT_MS)
      const result = await pending

      expect(result).toEqual({ ok: true, monitorId: '20', ...NO_CAPTURE_FIELDS })
      expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
      expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:enter-requested', {
        ...NO_CAPTURE_FIELDS
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('imagem vazia cai em null e a entrada segue', async () => {
    current.webContents.capturePage.mockResolvedValueOnce(createImage({ isEmpty: () => true }))

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...NO_CAPTURE_FIELDS
    })
    expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
  })

  it('JPEG acima de 4 MB cai no PNG de fallback', async () => {
    const toDataURL = vi.fn(() => PNG_DATA_URL)
    const image = createImage({
      toJPEG: vi.fn(() => Buffer.alloc(BIG_PICTURE_CAPTURE_MAX_BYTES)),
      toDataURL
    })
    current.webContents.capturePage.mockResolvedValueOnce(image)

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      captureDataUrl: PNG_DATA_URL,
      captureWidth: CAPTURE_WIDTH,
      captureHeight: CAPTURE_HEIGHT
    })
    expect(toDataURL).toHaveBeenCalledTimes(1)
  })

  it('toJPEG lançando cai no PNG de fallback', async () => {
    const toDataURL = vi.fn(() => PNG_DATA_URL)
    const image = createImage({
      toJPEG: vi.fn(() => {
        throw new Error('encoder indisponível')
      }),
      toDataURL
    })
    current.webContents.capturePage.mockResolvedValueOnce(image)

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      captureDataUrl: PNG_DATA_URL,
      captureWidth: CAPTURE_WIDTH,
      captureHeight: CAPTURE_HEIGHT
    })
    expect(toDataURL).toHaveBeenCalledTimes(1)
  })

  it('sem formato válido (JPEG acima do teto e PNG inválido) cai em null', async () => {
    current.webContents.capturePage.mockResolvedValueOnce(
      createImage({
        toJPEG: () => Buffer.alloc(BIG_PICTURE_CAPTURE_MAX_BYTES),
        toDataURL: () => 'data:image/webp;base64,YWJj'
      })
    )
    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...NO_CAPTURE_FIELDS
    })
  })

  it('dimensões ausentes/inválidas ficam null sem derrubar a captura', async () => {
    current.webContents.capturePage.mockResolvedValueOnce(
      createImage({ getSize: () => ({ width: 0, height: Number.NaN }) })
    )
    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      captureDataUrl: CAPTURE_DATA_URL,
      captureWidth: null,
      captureHeight: null
    })
  })

  it('já ativo é idempotente e não sobrescreve o snapshot', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '30', hudButton: 11, sounds: true })
    await call('bigPicture:enter')
    expect(current.getBounds).toHaveBeenCalledTimes(1)
    expect(current.webContents.capturePage).toHaveBeenCalledTimes(1)

    expect(await call('bigPicture:enter')).toEqual({ ok: true, monitorId: '30' })
    expect(current.getBounds).toHaveBeenCalledTimes(1)
    expect(current.setBounds).toHaveBeenCalledTimes(1)
    expect(current.webContents.capturePage).toHaveBeenCalledTimes(1)
    // Entrada repetida (handler ou atalho) não pode duplicar o evento de montagem.
    expect(
      current.webContents.send.mock.calls.filter(
        ([channel]) => channel === 'bigPicture:enter-requested'
      )
    ).toHaveLength(1)
  })

  it('exit não retém a captura: a próxima entrada captura de novo', async () => {
    await call('bigPicture:enter')
    call('bigPicture:exit')
    current.emit('leave-full-screen')

    const freshJpeg = Buffer.from('captura-nova')
    current.webContents.capturePage.mockResolvedValueOnce(createImage({ toJPEG: () => freshJpeg }))
    const result = (await call('bigPicture:enter')) as Record<string, unknown>

    expect(current.webContents.capturePage).toHaveBeenCalledTimes(2)
    expect(result).toEqual({
      ok: true,
      monitorId: '20',
      captureDataUrl: `data:image/jpeg;base64,${freshJpeg.toString('base64')}`,
      captureWidth: CAPTURE_WIDTH,
      captureHeight: CAPTURE_HEIGHT
    })
  })

  it('falha de captura não contamina a próxima entrada', async () => {
    current.webContents.capturePage.mockRejectedValueOnce(new Error('falhou'))
    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...NO_CAPTURE_FIELDS
    })

    call('bigPicture:exit')
    current.emit('leave-full-screen')

    expect(await call('bigPicture:enter')).toEqual({
      ok: true,
      monitorId: '20',
      ...CAPTURE_FIELDS
    })
  })

  it('toggleBigPicture (atalho global) passa pela mesma entrada e avisa o renderer', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })

    expect(await toggleBigPicture(ctx as never)).toEqual({
      ok: true,
      monitorId: '20',
      ...CAPTURE_FIELDS
    })
    expect(current.setBounds).toHaveBeenCalledWith(PRIMARY.bounds)
    expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
    expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:enter-requested', {
      ...CAPTURE_FIELDS
    })
  })

  it('o atalho recebe os mesmos campos do retorno do IPC', async () => {
    const viaIpc = await call('bigPicture:enter')
    call('bigPicture:exit')
    current.emit('leave-full-screen')
    current.webContents.send.mockClear()

    const viaShortcut = await toggleBigPicture(ctx as never)

    const event = current.webContents.send.mock.calls.find(
      ([channel]) => channel === 'bigPicture:enter-requested'
    )?.[1]
    expect(viaShortcut).toEqual(viaIpc)
    expect(event).toEqual({
      captureDataUrl: CAPTURE_DATA_URL,
      captureWidth: CAPTURE_WIDTH,
      captureHeight: CAPTURE_HEIGHT
    })
  })

  it('durante desinstalação falha sem tocar na janela', async () => {
    mocks.isAnyUninstallInProgress.mockReturnValue(true)
    expect(await call('bigPicture:enter')).toEqual({
      ok: false,
      error: 'Não é possível abrir o Big Picture durante a desinstalação.'
    })
    expect(current.getBounds).not.toHaveBeenCalled()
    expect(current.setFullScreen).not.toHaveBeenCalled()
    expect(current.webContents.capturePage).not.toHaveBeenCalled()
  })

  it('sem janela devolve erro', async () => {
    current = null as unknown as FakeWindow
    expect(await call('bigPicture:enter')).toEqual({
      ok: false,
      error: 'Janela principal indisponível.'
    })
  })

  it('sem monitores devolve erro', async () => {
    mocks.displays = []
    expect(await call('bigPicture:enter')).toEqual({
      ok: false,
      error: 'Nenhum monitor disponível para o Big Picture.'
    })
  })
})

describe('bigPicture:exit', () => {
  it('restaura maximizado no leave-full-screen', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
    current.maximized = true
    await call('bigPicture:enter')
    current.maximize.mockClear()
    current.setBounds.mockClear()

    expect(call('bigPicture:exit')).toEqual({ ok: true })
    expect(current.setFullScreen).toHaveBeenLastCalledWith(false)
    current.emit('leave-full-screen')

    expect(current.maximize).toHaveBeenCalledTimes(1)
    expect(current.setBounds).not.toHaveBeenCalled()
  })

  it('restaura bounds quando não estava maximizado', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
    const original = { ...current.bounds }
    await call('bigPicture:enter')
    current.setBounds.mockClear()

    call('bigPicture:exit')
    current.emit('leave-full-screen')

    expect(current.setBounds).toHaveBeenCalledWith(original)
  })

  it('reaplica a tela cheia anterior (HTML do Chat)', async () => {
    current.fullScreen = true
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
    await call('bigPicture:enter')
    current.setFullScreen.mockClear()

    call('bigPicture:exit')
    current.emit('leave-full-screen')
    expect(current.setFullScreen).toHaveBeenCalledTimes(2)
    expect(current.setFullScreen).toHaveBeenLastCalledWith(true)
  })

  it('fallback de 1 s restaura mesmo sem evento e executa uma vez', async () => {
    vi.useFakeTimers()
    try {
      mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
      const original = { ...current.bounds }
      await call('bigPicture:enter')
      call('bigPicture:exit')

      vi.advanceTimersByTime(1000)
      expect(current.setBounds).toHaveBeenLastCalledWith(original)

      // Evento tardio é ignorado (guard de execução única).
      current.setBounds.mockClear()
      current.emit('leave-full-screen')
      expect(current.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('nova entrada antes do restore cancela o restore antigo', async () => {
    vi.useFakeTimers()
    try {
      mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
      const original = { ...current.bounds }

      await call('bigPicture:enter')
      call('bigPicture:exit')

      // Reentra antes do leave-full-screen/fallback de 1 s.
      expect(await call('bigPicture:enter')).toEqual({
        ok: true,
        monitorId: '20',
        ...CAPTURE_FIELDS
      })
      const sessionBounds = { ...current.bounds }
      current.setBounds.mockClear()

      // O timer da sessão anterior não pode restaurar os bounds antigos.
      vi.advanceTimersByTime(1000)
      expect(current.setBounds).not.toHaveBeenCalled()
      expect(current.bounds).toEqual(sessionBounds)
      expect(current.bounds).not.toEqual(original)
      expect(call('bigPicture:status')).toEqual({ active: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('inativo é no-op', () => {
    expect(call('bigPicture:exit')).toEqual({ ok: true })
    expect(current.setFullScreen).not.toHaveBeenCalled()
  })
})

describe('saída de tela cheia pelo SO', () => {
  it('emite bigPicture:fullscreen-changed com active=false', async () => {
    mocks.getBigPicturePrefs.mockReturnValue({ monitorId: '20', hudButton: 11, sounds: true })
    await call('bigPicture:enter')

    current.fullScreen = false
    current.emit('leave-full-screen')

    expect(current.webContents.send).toHaveBeenCalledWith('bigPicture:fullscreen-changed', {
      active: false
    })
    expect(call('bigPicture:status')).toEqual({ active: false })
  })

  it('não emite quando a janela ainda está em tela cheia', async () => {
    await call('bigPicture:enter')
    current.webContents.send.mockClear()
    current.fullScreen = true
    current.emit('leave-full-screen')
    expect(current.webContents.send).not.toHaveBeenCalled()
  })

  it('closed limpa o estado; will-quit também', async () => {
    await call('bigPicture:enter')
    current.emit('closed')
    expect(call('bigPicture:status')).toEqual({ active: false })

    await call('bigPicture:enter')
    const willQuit = mocks.appOnce.mock.calls
      .filter((entry) => entry[0] === 'will-quit')
      .at(-1)?.[1] as (() => void) | undefined
    expect(willQuit).toBeTypeOf('function')
    willQuit?.()
    expect(call('bigPicture:status')).toEqual({ active: false })
  })
})
