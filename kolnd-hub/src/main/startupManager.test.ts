import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileSyncMock, execFileMock, spawnMock } = vi.hoisted(() => ({
  execFileSyncMock: vi.fn(),
  execFileMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('child_process', () => ({
  execFile: execFileMock,
  execFileSync: execFileSyncMock,
  spawn: spawnMock
}))

import {
  listStartupItems,
  listRunningProcesses,
  resetProcessListForTests,
  removeStartupItem,
  addStartupItem,
  removeStartupItemsBatch,
  addStartupItemsBatch,
  toggleStartupItem,
  buildStartupApprovedWriteScript,
  getPcName
} from './startupManager'

const REG_OUTPUT_ARRAY = JSON.stringify([
  { name: 'OneDrive', path: 'C:\\OneDrive\\OneDrive.exe', location: 'registro', scope: 'usuario' },
  { name: 'Kolnd Hub', path: 'C:\\Kolnd Hub\\hub.exe', location: 'registro', scope: 'sistema' }
])

const REG_OUTPUT_SINGLE = JSON.stringify({
  name: 'Kolnd Hub',
  path: 'C:\\Kolnd Hub\\hub.exe',
  location: 'registro',
  scope: 'usuario'
})

const PROC_OUTPUT = JSON.stringify([
  { Name: 'steam.exe', ProcessId: 123, ExecutablePath: 'C:\\Steam\\steam.exe' },
  { Name: 'explorer.exe', ProcessId: 456, ExecutablePath: 'C:\\Windows\\explorer.exe' }
])

beforeEach(() => {
  execFileSyncMock.mockReset()
  execFileMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * `listStartupItems` roda as 4 consultas em paralelo via `execFile`: roteia a
 * saída pelo conteúdo do script, sem depender da ordem.
 */
function mockExecFileOutputs(
  regOut: string,
  folderOut: string,
  approvedOut = '[]',
  uwpOut = '[]'
): void {
  execFileMock.mockImplementation(
    (
      _cmd: string,
      args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void
    ) => {
      const script = String(args[4] ?? '')
      if (script.includes('StartupApproved')) cb(null, approvedOut, '')
      else if (script.includes('WScript.Shell')) cb(null, folderOut, '')
      else if (script.includes('AppModel')) cb(null, uwpOut, '')
      else cb(null, regOut, '')
      return {}
    }
  )
}

const base64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64')

/** Faz o `execFile` responder sucesso/erro (callback) para add/remove. */
function mockExecFileResult(options: { error?: Error; stdout?: string } = {}): void {
  execFileMock.mockImplementation(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      cb: (err: Error | null, stdout: string, stderr: string) => void
    ) => {
      cb(options.error ?? null, options.stdout ?? 'ok', '')
      return {}
    }
  )
}

describe('listStartupItems', () => {
  it('saída em array do PowerShell → lista de itens (registro + pasta)', async () => {
    mockExecFileOutputs(
      REG_OUTPUT_ARRAY,
      JSON.stringify([
        {
          name: 'Atalho',
          path: 'C:\\Atalho\\atalho.exe',
          location: 'pasta-inicializacao',
          scope: 'usuario'
        }
      ])
    )
    const items = await listStartupItems()
    expect(items).toHaveLength(3)
    // Ordem preservada: registro primeiro, pasta depois.
    expect(items[0]).toMatchObject({
      id: 'registro:usuario:OneDrive',
      name: 'OneDrive',
      path: 'C:\\OneDrive\\OneDrive.exe',
      location: 'registro',
      scope: 'usuario'
    })
    expect(items[1].scope).toBe('sistema')
    expect(items[2]).toMatchObject({
      id: 'pasta:usuario:Atalho',
      location: 'pasta-inicializacao',
      origin: 'startup-folder',
      approvedName: 'Atalho'
    })
    expect(items.every((entry) => entry.status === 'enabled')).toBe(true)
    // Assíncrono: 4 execFile em paralelo, nenhum execFileSync bloqueando o main.
    expect(execFileMock).toHaveBeenCalledTimes(4)
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('objeto único (uma entrada) é embrulhado em array', async () => {
    mockExecFileOutputs(REG_OUTPUT_SINGLE, '[]')
    const items = await listStartupItems()
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('Kolnd Hub')
  })

  it('saída vazia/JSON inválido → [] (não lança)', async () => {
    mockExecFileOutputs('', 'não é json')
    expect(await listStartupItems()).toEqual([])
  })
})

describe('listStartupItems — Run32, StartupApproved e UWP', () => {
  it('distingue Run32 e aplica o status do StartupApproved por origem/escopo', async () => {
    mockExecFileOutputs(
      JSON.stringify([
        {
          name: 'OneDrive',
          path: 'C:\\OneDrive\\OneDrive.exe',
          scope: 'usuario',
          origin: 'run',
          arch: '64',
          approvedName: 'OneDrive'
        },
        {
          name: 'App32',
          path: 'C:\\App32\\app.exe',
          scope: 'usuario',
          origin: 'run32',
          arch: '32',
          approvedName: 'App32'
        }
      ]),
      JSON.stringify([
        {
          name: 'Atalho',
          path: 'C:\\Atalho\\atalho.exe',
          scope: 'usuario',
          origin: 'startup-folder',
          approvedName: 'Atalho.lnk'
        }
      ]),
      JSON.stringify([
        { origin: 'run', scope: 'usuario', name: 'OneDrive', value: base64([0x03, 0, 0]) },
        { origin: 'run32', scope: 'usuario', name: 'App32', value: base64([0x02, 0, 0]) },
        {
          origin: 'startup-folder',
          scope: 'usuario',
          name: 'Atalho.lnk',
          value: base64([0x03, 0, 0])
        }
      ])
    )

    const items = await listStartupItems()
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({ id: 'registro:usuario:OneDrive', status: 'disabled' })
    expect(items[1]).toMatchObject({
      id: 'registro32:usuario:App32',
      origin: 'run32',
      arch: '32',
      status: 'enabled'
    })
    expect(items[2]).toMatchObject({ origin: 'startup-folder', status: 'disabled' })
  })

  it('lista tarefas UWP como somente leitura com o State mapeado', async () => {
    mockExecFileOutputs(
      '[]',
      '[]',
      '[]',
      JSON.stringify([
        { packageFamily: 'Pacote_abc', taskId: 'TaskOn', state: 2 },
        { packageFamily: 'Pacote_abc', taskId: 'TaskOff', state: 1 }
      ])
    )

    const items = await listStartupItems()
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'uwp:Pacote_abc:TaskOn',
      origin: 'uwp',
      editable: false,
      status: 'enabled'
    })
    expect(items[1]).toMatchObject({ id: 'uwp:Pacote_abc:TaskOff', status: 'disabled' })
    expect(items[0].detail).toContain('Configurações > Apps > Inicialização')
  })
})

describe('listRunningProcesses', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetProcessListForTests()
  })

  it('runner injetado: devolve {name,id,path} sem execFileSync/spawn reais', async () => {
    const runner = vi.fn(async () => PROC_OUTPUT)
    const procs = await listRunningProcesses(runner)
    expect(procs).toEqual([
      { name: 'steam', id: 123, path: 'C:\\Steam\\steam.exe' },
      { name: 'explorer', id: 456, path: 'C:\\Windows\\explorer.exe' }
    ])
    expect(runner).toHaveBeenCalledTimes(1)
    expect(execFileSyncMock).not.toHaveBeenCalled()
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('mantém UMA consulta em voo com chamadas concorrentes', async () => {
    let release: (out: string) => void = () => undefined
    const runner = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        })
    )

    const first = listRunningProcesses(runner)
    const second = listRunningProcesses(runner)
    expect(runner).toHaveBeenCalledTimes(1)

    release(PROC_OUTPUT)
    await expect(first).resolves.toHaveLength(2)
    await expect(second).resolves.toHaveLength(2)
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('cache com TTL: chamadas repetidas dentro de 5 s não consultam de novo', async () => {
    const runner = vi.fn(async () => PROC_OUTPUT)

    const first = await listRunningProcesses(runner)
    expect(runner).toHaveBeenCalledTimes(1)

    const second = await listRunningProcesses(runner)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)

    vi.advanceTimersByTime(5001)
    await listRunningProcesses(runner)
    expect(runner).toHaveBeenCalledTimes(2)
  })

  it('JSON inválido → []', async () => {
    const procs = await listRunningProcesses(async () => '{quebrado')
    expect(procs).toEqual([])
  })
})

describe('removeStartupItem / addStartupItem', () => {
  it('remove do registro chama powershell com o nome via env', async () => {
    mockExecFileResult()
    const res = await removeStartupItem({
      location: 'registro',
      scope: 'usuario',
      name: 'Kolnd Hub'
    })
    expect(res.success).toBe(true)
    const [cmd, args, opts] = execFileMock.mock.lastCall as [
      string,
      string[],
      { env: Record<string, string> }
    ]
    expect(cmd).toBe('powershell.exe')
    expect(args[4]).toContain('Remove-ItemProperty')
    expect(opts.env.KOLND_STARTUP_NAME).toBe('Kolnd Hub')
  })

  it('remove da pasta de inicialização filtra por BaseName', async () => {
    mockExecFileResult()
    const res = await removeStartupItem({
      location: 'pasta-inicializacao',
      scope: 'usuario',
      name: 'Atalho'
    })
    expect(res.success).toBe(true)
    const [, args] = execFileMock.mock.lastCall as [
      string,
      string[],
      { env: Record<string, string> }
    ]
    expect(args[4]).toContain('BaseName -eq')
  })

  it('falha no powershell → {success: false, error}', async () => {
    mockExecFileResult({ error: new Error('acesso negado') })
    const res = await removeStartupItem({
      location: 'registro',
      scope: 'usuario',
      name: 'X'
    })
    expect(res.success).toBe(false)
    expect(res.error).toContain('acesso negado')
  })

  it('remove da Run32 usa a chave WOW6432Node', async () => {
    mockExecFileResult()
    const res = await removeStartupItem({
      location: 'registro',
      scope: 'usuario',
      name: 'App32',
      origin: 'run32'
    })
    expect(res.success).toBe(true)
    const [, args] = execFileMock.mock.lastCall as [
      string,
      string[],
      { env: Record<string, string> }
    ]
    expect(args[4]).toContain('WOW6432Node')
    expect(args[4]).toContain('Remove-ItemProperty')
  })

  it('remove de item UWP é recusado sem tocar no PowerShell', async () => {
    const res = await removeStartupItem({
      location: 'registro',
      scope: 'usuario',
      name: 'Task',
      origin: 'uwp'
    })
    expect(res.success).toBe(false)
    expect(res.error).toContain('somente leitura')
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('addStartupItem grava a chave Run do usuário', async () => {
    mockExecFileResult()
    const res = await addStartupItem({ name: 'App', path: 'C:\\App\\app.exe' })
    expect(res.success).toBe(true)
    const [, args, opts] = execFileMock.mock.lastCall as [
      string,
      string[],
      { env: Record<string, string> }
    ]
    expect(args[4]).toContain('New-ItemProperty')
    expect(opts.env.KOLND_STARTUP_NAME).toBe('App')
    expect(opts.env.KOLND_STARTUP_PATH).toBe('C:\\App\\app.exe')
  })
})

describe('batch operations', () => {
  it('removeStartupItemsBatch agrega erros e continua', async () => {
    let call = 0
    execFileMock.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void
      ) => {
        call += 1
        if (call === 2) cb(new Error('falhou item 2'), '', '')
        else cb(null, 'ok', '')
        return {}
      }
    )
    const res = await removeStartupItemsBatch([
      { location: 'registro', scope: 'usuario', name: 'A' },
      { location: 'registro', scope: 'usuario', name: 'B' },
      { location: 'registro', scope: 'usuario', name: 'C' }
    ])
    expect(res.success).toBe(false)
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]).toContain('B')
  })

  it('addStartupItemsBatch bem-sucedido → success true, sem erros', async () => {
    mockExecFileResult()
    const res = await addStartupItemsBatch([
      { name: 'A', path: 'C:\\A\\a.exe' },
      { name: 'B', path: 'C:\\B\\b.exe' }
    ])
    expect(res.success).toBe(true)
    expect(res.errors).toEqual([])
  })
})

describe('toggleStartupItem', () => {
  const RUN_APP = JSON.stringify([
    {
      name: 'App',
      path: 'C:\\App\\app.exe',
      scope: 'usuario',
      origin: 'run',
      arch: '64',
      approvedName: 'App'
    }
  ])
  const RUN_APP_SYSTEM = JSON.stringify([
    {
      name: 'App',
      path: 'C:\\App\\app.exe',
      scope: 'sistema',
      origin: 'run',
      arch: '64',
      approvedName: 'App'
    }
  ])
  const APPROVED_DISABLED = JSON.stringify([
    { origin: 'run', scope: 'usuario', name: 'App', value: base64([0x03, 0, 0]) }
  ])
  const APPROVED_DISABLED_SYSTEM = JSON.stringify([
    { origin: 'run', scope: 'sistema', name: 'App', value: base64([0x03, 0, 0]) }
  ])

  /** Lista + escrita no mesmo mock: depois do write a releitura já vê o novo status. */
  function mockToggleWorld(options: {
    run?: string
    approvedBefore?: string
    approvedAfter?: string
    uwp?: string
  }): void {
    let written = false
    execFileMock.mockImplementation(
      (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void
      ) => {
        const script = String(args[4] ?? '')
        if (script.includes('Start-Process') && script.includes('RunAs')) {
          written = true
          cb(null, '', '')
          return {}
        }
        if (script.includes('New-ItemProperty') && script.includes('StartupApproved')) {
          written = true
          cb(null, '', '')
          return {}
        }
        if (script.includes('StartupApproved')) {
          cb(null, written ? (options.approvedAfter ?? '[]') : (options.approvedBefore ?? '[]'), '')
          return {}
        }
        if (script.includes('WScript.Shell')) {
          cb(null, '[]', '')
          return {}
        }
        if (script.includes('AppModel')) {
          cb(null, options.uwp ?? '[]', '')
          return {}
        }
        cb(null, options.run ?? '[]', '')
        return {}
      }
    )
  }

  function writtenScripts(): string[] {
    return execFileMock.mock.calls
      .map((call) => String((call[1] as string[])[4] ?? ''))
      .filter(
        (script) =>
          (script.includes('New-ItemProperty') && script.includes('StartupApproved')) ||
          (script.includes('Start-Process') && script.includes('RunAs'))
      )
  }

  it('recusa id desconhecido sem escrever no registro', async () => {
    mockToggleWorld({ run: RUN_APP })
    const res = await toggleStartupItem({ id: 'registro:usuario:NaoExiste', enabled: false })
    expect(res.success).toBe(false)
    expect(res.error).toContain('não encontrado')
    expect(writtenScripts()).toHaveLength(0)
  })

  it('recusa item UWP (somente leitura) e orienta Configurações', async () => {
    mockToggleWorld({
      uwp: JSON.stringify([{ packageFamily: 'Pacote_abc', taskId: 'Task', state: 2 }])
    })
    const res = await toggleStartupItem({ id: 'uwp:Pacote_abc:Task', enabled: false })
    expect(res.success).toBe(false)
    expect(res.error).toContain('Configurações > Apps > Inicialização')
    expect(writtenScripts()).toHaveLength(0)
  })

  it('HKCU: grava 0x03 em StartupApproved e confirma o novo status', async () => {
    mockToggleWorld({ run: RUN_APP, approvedAfter: APPROVED_DISABLED })
    const res = await toggleStartupItem({ id: 'registro:usuario:App', enabled: false })

    expect(res).toEqual({ success: true, status: 'disabled' })
    const [script] = writtenScripts()
    expect(script).toContain('New-ItemProperty')
    expect(script).toContain('[byte[]]@(3,0,0,0,0,0,0,0,0,0,0,0)')
    expect(script).toContain("$name = 'App'")
    expect(script).toContain('StartupApproved')
    expect(script).not.toContain('Start-Process')
  })

  it('HKLM: usa um único UAC com -EncodedCommand e confirma o status', async () => {
    mockToggleWorld({ run: RUN_APP_SYSTEM, approvedAfter: APPROVED_DISABLED_SYSTEM })
    const res = await toggleStartupItem({ id: 'registro:sistema:App', enabled: false })

    expect(res).toEqual({ success: true, status: 'disabled' })
    const [launcher] = writtenScripts()
    expect(launcher).toContain('Start-Process')
    expect(launcher).toContain('-Verb RunAs')
    expect(launcher).toContain('-EncodedCommand')
    expect(launcher).not.toContain('New-ItemProperty')
  })

  it('payload inválido (chave extra) é recusado antes de listar', async () => {
    mockToggleWorld({ run: RUN_APP })
    const res = await toggleStartupItem({
      id: 'registro:usuario:App',
      enabled: true,
      extra: 'x'
    })
    expect(res.success).toBe(false)
    expect(execFileMock).not.toHaveBeenCalled()
  })

  it('script de escrita escapa o nome como literal single-quoted', () => {
    const script = buildStartupApprovedWriteScript({
      scope: 'usuario',
      origin: 'run32',
      name: "O'Brien",
      enabled: true
    })
    expect(script).toContain("$name = 'O''Brien'")
    expect(script).toContain('StartupApproved\\Run32')
    expect(script).toContain('[byte[]]@(2,0,0,0,0,0,0,0,0,0,0,0)')
  })
})

describe('getPcName', () => {
  it('devolve o nome do computador (string não vazia)', () => {
    const name = getPcName()
    expect(typeof name).toBe('string')
    expect(name.length).toBeGreaterThan(0)
  })
})
