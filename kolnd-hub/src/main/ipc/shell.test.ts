import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  openExternal: vi.fn(() => Promise.resolve()),
  openPath: vi.fn(() => Promise.resolve('')),
  writeText: vi.fn(),
  resolvePath: vi.fn((path: string) => path),
  logInfo: vi.fn(),
  logWarn: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  },
  shell: { openExternal: mocks.openExternal, openPath: mocks.openPath },
  clipboard: { writeText: mocks.writeText }
}))
vi.mock('../processManager', () => ({ resolvePath: mocks.resolvePath }))
vi.mock('../logger', () => ({
  logger: { info: mocks.logInfo, warn: mocks.logWarn, error: vi.fn(), debug: vi.fn() }
}))

import { isAllowedExternalUrl, registerShellIpc } from './shell'
import type { IpcContext } from './lifecycle'

const ctx = {} as IpcContext

function call(channel: string, ...args: unknown[]): unknown {
  const handler = mocks.handlers.get(channel)
  if (!handler) throw new Error(`Handler ausente: ${channel}`)
  return handler({}, ...args)
}

beforeEach(() => {
  mocks.handlers.clear()
  vi.clearAllMocks()
  mocks.openExternal.mockResolvedValue(undefined)
  registerShellIpc(ctx)
})

describe('isAllowedExternalUrl', () => {
  it('aceita https, http e mailto (qualquer caixa)', () => {
    expect(isAllowedExternalUrl('https://exemplo.com')).toBe(true)
    expect(isAllowedExternalUrl('HTTP://exemplo.com')).toBe(true)
    expect(isAllowedExternalUrl('mailto:suporte@exemplo.com')).toBe(true)
  })

  it('bloqueia esquemas perigosos ou desconhecidos', () => {
    expect(isAllowedExternalUrl('file:///C:/Windows')).toBe(false)
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalUrl('data:text/html,x')).toBe(false)
    expect(isAllowedExternalUrl('ftp://exemplo.com')).toBe(false)
    expect(isAllowedExternalUrl('steam://run/123')).toBe(false)
  })

  it('URL inválida → false', () => {
    expect(isAllowedExternalUrl('')).toBe(false)
    expect(isAllowedExternalUrl('não é url')).toBe(false)
  })
})

describe('shell:openExternal', () => {
  it('abre URLs permitidas', () => {
    call('shell:openExternal', 'https://exemplo.com')
    expect(mocks.openExternal).toHaveBeenCalledWith('https://exemplo.com')
    expect(mocks.logWarn).not.toHaveBeenCalled()
  })

  it('bloqueia não-string e esquemas fora da allowlist', () => {
    call('shell:openExternal', 42)
    call('shell:openExternal', 'file:///C:/secret.txt')
    expect(mocks.openExternal).not.toHaveBeenCalled()
    expect(mocks.logWarn).toHaveBeenCalledTimes(2)
  })
})

describe('shell:openPath', () => {
  it('resolve e abre caminhos válidos', () => {
    mocks.resolvePath.mockReturnValueOnce('C:\\resolvido')
    call('shell:openPath', '%APPDATA%\\kolnd-hub')
    expect(mocks.resolvePath).toHaveBeenCalledWith('%APPDATA%\\kolnd-hub')
    expect(mocks.openPath).toHaveBeenCalledWith('C:\\resolvido')
  })

  it('ignora não-string, vazio e caminho longo demais', () => {
    call('shell:openPath', null)
    call('shell:openPath', '   ')
    call('shell:openPath', 'x'.repeat(1025))
    expect(mocks.openPath).not.toHaveBeenCalled()
  })
})

describe('clipboard:write', () => {
  it('copia texto válido e loga só o tamanho', () => {
    const text = 'https://golive.nemtudo.me/rooms/1?convite=segredo'
    expect(call('clipboard:write', text)).toEqual({ ok: true })
    expect(mocks.writeText).toHaveBeenCalledWith(text)
    expect(mocks.logInfo).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(mocks.logInfo.mock.calls)).not.toContain('segredo')
  })

  it('aceita até 8192 caracteres', () => {
    const text = 'x'.repeat(8192)
    expect(call('clipboard:write', text)).toEqual({ ok: true })
    expect(mocks.writeText).toHaveBeenCalledWith(text)
  })

  it('recusa não-string e texto acima de 8 KB', () => {
    expect(call('clipboard:write', 42)).toEqual({ ok: false })
    expect(call('clipboard:write', 'x'.repeat(8193))).toEqual({ ok: false })
    expect(mocks.writeText).not.toHaveBeenCalled()
    expect(mocks.logWarn).toHaveBeenCalledTimes(2)
  })

  it('devolve ok:false quando o clipboard falha', () => {
    mocks.writeText.mockImplementationOnce(() => {
      throw new Error('clipboard ocupado')
    })
    expect(call('clipboard:write', 'texto')).toEqual({ ok: false })
    expect(mocks.logWarn).toHaveBeenCalledTimes(1)
  })
})
