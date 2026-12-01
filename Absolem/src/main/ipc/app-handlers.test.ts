import { beforeEach, describe, expect, it, vi } from 'vitest'
import { join } from 'path'
import { IPC } from '../../shared/ipc'
import type { IpcContext } from './lifecycle'
import { trustedEvent } from './testing'

type Handler = (event: unknown, payload: unknown) => unknown

const state = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  autostart: { enabled: false, supported: true },
  setAutostart: vi.fn<(...args: unknown[]) => { success: boolean; error?: string }>(),
  showMainWindow: vi.fn<(...args: unknown[]) => void>(),
  shutdownApp: vi.fn<(...args: unknown[]) => void>(),
  relaunch: vi.fn<(...args: unknown[]) => void>(),
  openPath: vi.fn<(...args: unknown[]) => Promise<string>>(),
  getName: vi.fn(() => 'Absolem')
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler)
  },
  app: {
    getName: () => state.getName(),
    getVersion: () => '9.9.9',
    getPath: (name: string) => (name === 'logs' ? 'C:\\logs' : 'C:\\dados'),
    relaunch: (...args: unknown[]) => state.relaunch(...args)
  },
  shell: {
    openPath: (...args: unknown[]) => state.openPath(...args)
  }
}))

vi.mock('../autostart', () => ({
  getAutostart: () => state.autostart,
  setAutostart: (enabled: unknown) => state.setAutostart(enabled)
}))

vi.mock('../lifecycle', () => ({
  showMainWindow: (section: unknown) => state.showMainWindow(section)
}))

vi.mock('../shutdown', () => ({
  shutdownApp: (...args: unknown[]) => state.shutdownApp(...args)
}))

const { registerAppIpc } = await import('./app')

function context(): IpcContext {
  return {
    getMainWindow: () => null,
    getOverlayWindow: () => null,
    getStoreSnapshot: () => ({}) as never,
    isQuitting: () => false
  }
}

function invoke(channel: string, payload?: unknown): unknown {
  const handler = state.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler(trustedEvent(), payload)
}

beforeEach(() => {
  state.handlers.clear()
  state.autostart = { enabled: false, supported: true }
  state.setAutostart.mockReset().mockReturnValue({ success: true })
  state.showMainWindow.mockReset()
  state.shutdownApp.mockReset()
  state.relaunch.mockReset()
  state.openPath.mockReset().mockResolvedValue('')
  state.getName.mockReset().mockReturnValue('Absolem')
  registerAppIpc(context())
})

describe('IPC do app: informações e encerramento', () => {
  it('get-info converte exceção em erro e descreve payload sem lançar', () => {
    state.getName.mockImplementation(() => {
      throw new Error('sem nome')
    })
    expect(invoke(IPC.appGetInfo)).toEqual({
      ok: false,
      error: 'Falha ao ler informações do app: sem nome'
    })

    state.getName.mockReturnValue('Absolem')
    const result = invoke(IPC.appGetInfo, { valor: 1n })
    expect(result).toMatchObject({ ok: false })
    expect((result as { error: string }).error).toContain('Payload inválido')
  })

  it('quit e relaunch convertem falha do encerramento em erro', () => {
    state.shutdownApp.mockImplementation(() => {
      throw new Error('fila travada')
    })
    expect(invoke(IPC.appQuit)).toEqual({
      ok: false,
      error: 'Falha ao encerrar o app: fila travada'
    })

    state.shutdownApp.mockReset()
    state.relaunch.mockImplementation(() => {
      throw new Error('executável ausente')
    })
    expect(invoke(IPC.appRelaunch)).toEqual({
      ok: false,
      error: 'Falha ao reiniciar o Absolem: executável ausente'
    })
  })

  it('relaunch é idempotente depois do primeiro pedido', () => {
    expect(invoke(IPC.appRelaunch)).toEqual({ ok: true })
    expect(invoke(IPC.appRelaunch)).toEqual({ ok: true })
    expect(state.relaunch).toHaveBeenCalledTimes(1)
    expect(state.shutdownApp).toHaveBeenCalledTimes(1)
  })
})

describe('IPC do app: autostart', () => {
  it('get-autostart delega ao estado do SO', () => {
    state.autostart = { enabled: true, supported: true }
    expect(invoke(IPC.appGetAutostart)).toEqual({
      ok: true,
      state: { enabled: true, supported: true }
    })
    expect(invoke(IPC.appGetAutostart, { x: 1 })).toMatchObject({ ok: false })
  })

  it('set-autostart passa o booleano e propaga falha', () => {
    expect(invoke(IPC.appSetAutostart, { enabled: true })).toEqual({ ok: true })
    expect(state.setAutostart).toHaveBeenCalledWith(true)

    state.setAutostart.mockReturnValue({ success: false, error: 'registro negado' })
    expect(invoke(IPC.appSetAutostart, { enabled: false })).toEqual({
      ok: false,
      error: 'registro negado'
    })

    state.setAutostart.mockReturnValue({ success: false })
    expect(invoke(IPC.appSetAutostart, { enabled: false })).toEqual({
      ok: false,
      error: 'Falha ao atualizar a inicialização com o Windows.'
    })
  })

  it('set-autostart sem campo enabled passa undefined ao serviço', () => {
    invoke(IPC.appSetAutostart, 'sim')
    expect(state.setAutostart).toHaveBeenCalledWith(undefined)
  })
})

describe('IPC do app: configurações', () => {
  it('abre a seção pedida e aceita payload sem seção', () => {
    expect(invoke(IPC.settingsOpen, { section: 'voice' })).toEqual({ ok: true })
    expect(state.showMainWindow).toHaveBeenLastCalledWith('voice')

    expect(invoke(IPC.settingsOpen)).toEqual({ ok: true })
    expect(state.showMainWindow).toHaveBeenLastCalledWith(undefined)
  })

  it('recusa aba desconhecida antes de abrir a janela', () => {
    expect(invoke(IPC.settingsOpen, { section: 'hacker' })).toEqual({
      ok: false,
      error: 'Aba de configuração desconhecida.'
    })
    expect(state.showMainWindow).not.toHaveBeenCalled()
  })

  it('falha ao abrir a janela vira erro', () => {
    state.showMainWindow.mockImplementation(() => {
      throw new Error('janela quebrada')
    })
    expect(invoke(IPC.settingsOpen, { section: 'diagnostics' })).toEqual({
      ok: false,
      error: 'Falha ao abrir as configurações: janela quebrada'
    })
  })
})

describe('IPC do app: pastas', () => {
  it('abre apenas as pastas do enum fechado', async () => {
    expect(await invoke(IPC.appOpenFolder, { target: 'logs' })).toEqual({ ok: true })
    expect(state.openPath).toHaveBeenLastCalledWith('C:\\logs')

    expect(await invoke(IPC.appOpenFolder, { target: 'audit' })).toEqual({ ok: true })
    expect(state.openPath).toHaveBeenLastCalledWith(join('C:\\dados', 'audit'))

    expect(await invoke(IPC.appOpenFolder, { target: 'userData' })).toEqual({ ok: true })
    expect(state.openPath).toHaveBeenLastCalledWith('C:\\dados')
  })

  it('recusa destino fora do enum', async () => {
    for (const payload of [undefined, {}, { target: 'C:\\Windows' }, { target: 1 }]) {
      expect(await invoke(IPC.appOpenFolder, payload)).toEqual({
        ok: false,
        error: 'Pasta inválida para abrir.'
      })
    }
    expect(state.openPath).not.toHaveBeenCalled()
  })

  it('erro do shell e exceção viram mensagem legível', async () => {
    state.openPath.mockResolvedValue('acesso negado')
    expect(await invoke(IPC.appOpenFolder, { target: 'logs' })).toEqual({
      ok: false,
      error: 'Não foi possível abrir a pasta: acesso negado'
    })

    state.openPath.mockRejectedValue(new Error('shell indisponível'))
    expect(await invoke(IPC.appOpenFolder, { target: 'logs' })).toEqual({
      ok: false,
      error: 'Não foi possível abrir a pasta: shell indisponível'
    })
  })
})
