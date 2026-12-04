import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeSaudeWindowsLastResult,
  SFC_NOT_REPAIRED_CODE,
  SFC_REPAIRED_CODE
} from '../shared/saude-windows'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  rm: vi.fn(),
  getLastResult: vi.fn(),
  setLastResult: vi.fn(),
  lastResult: null as unknown
}))

vi.mock('child_process', () => ({ spawn: mocks.spawn }))
vi.mock('fs/promises', () => ({
  readFile: mocks.readFile,
  writeFile: mocks.writeFile,
  mkdir: mocks.mkdir,
  rm: mocks.rm
}))
vi.mock('./store', () => ({
  getSaudeWindowsLastResult: mocks.getLastResult,
  setSaudeWindowsLastResult: mocks.setLastResult
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
// runId determinístico: os testes montam o status.json com o mesmo token.
vi.mock('crypto', () => ({ randomUUID: () => 'run-teste-1' }))

interface FakeProc extends EventEmitter {
  pid: number
  stdout: EventEmitter
  stderr: EventEmitter
  kill: ReturnType<typeof vi.fn>
}

type Module = typeof import('./saude-windows')

let mod: Module
let children: FakeProc[]
let events: Array<{ running: boolean; stage: string; percent: number | null }>

function makeChild(pid: number): FakeProc {
  const proc = new EventEmitter() as FakeProc
  proc.pid = pid
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.kill = vi.fn()
  return proc
}

function statusJson(
  stage: string,
  percent: number | null,
  done: boolean,
  result: string | null
): string {
  return JSON.stringify({ runId: 'run-teste-1', stage, percent, done, result })
}

/** Deixa a cadeia assíncrona chegar ao próximo poll/spawn. */
const flush = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.clearAllMocks()
  children = []
  events = []
  mocks.lastResult = null
  mocks.getLastResult.mockImplementation(() => mocks.lastResult)
  mocks.setLastResult.mockImplementation((value: unknown) => {
    mocks.lastResult = value
    return { success: true }
  })
  mocks.readFile.mockRejectedValue(new Error('ENOENT'))
  mocks.rm.mockResolvedValue(undefined)
  mocks.mkdir.mockResolvedValue(undefined)
  mocks.writeFile.mockResolvedValue(undefined)
  mocks.spawn.mockImplementation(() => {
    const proc = makeChild(100 + children.length)
    children.push(proc)
    return proc
  })
  mod = await import('./saude-windows')
  mod.setSaudeWindowsSupportedForTests(true)
  mod.setSaudeWindowsProgressEmitter((progress) => {
    events.push({ running: progress.running, stage: progress.stage, percent: progress.percent })
  })
})

afterEach(() => {
  mod.setSaudeWindowsSupportedForTests(null)
  vi.useRealTimers()
})

describe('saude-windows — parser de percentual', () => {
  it('extrai somente o padrão ASCII de percentual', () => {
    expect(mod.parseSaudeWindowsPercent('Progresso: 42%')).toBe(42)
    expect(mod.parseSaudeWindowsPercent('[==== 100% ====]')).toBe(100)
    expect(mod.parseSaudeWindowsPercent('9,5% concluído')).toBe(9)
    expect(mod.parseSaudeWindowsPercent('10% ... 80%')).toBe(80)
    expect(mod.parseSaudeWindowsPercent('sem percentual aqui')).toBeNull()
    expect(mod.parseSaudeWindowsPercent('')).toBeNull()
  })

  it('prende valores fora da faixa em 0–100', () => {
    expect(mod.parseSaudeWindowsPercent('150%')).toBe(100)
    expect(mod.parseSaudeWindowsPercent('0%')).toBe(0)
  })
})

describe('saude-windows — parser do status.json', () => {
  it('aceita o formato completo do script', () => {
    expect(mod.parseSaudeWindowsStatus(statusJson('dism-restorehealth', 37, false, null))).toEqual({
      runId: 'run-teste-1',
      stage: 'dism-restorehealth',
      percent: 37,
      done: false,
      result: null
    })
  })

  it('aceita a sentinela final e normaliza o percentual', () => {
    expect(mod.parseSaudeWindowsStatus(statusJson('done', 150, true, 'repaired'))).toMatchObject({
      stage: 'done',
      percent: 100,
      done: true,
      result: 'repaired'
    })
  })

  it('descarta JSON inválido, estágio desconhecido e done sem resultado', () => {
    expect(mod.parseSaudeWindowsStatus('{')).toBeNull()
    expect(mod.parseSaudeWindowsStatus(statusJson('etapa-inventada', 10, false, null))).toBeNull()
    expect(mod.parseSaudeWindowsStatus(statusJson('done', 100, true, null))).toBeNull()
    expect(mod.parseSaudeWindowsStatus(JSON.stringify({ stage: 'sfc' }))).toBeNull()
  })
})

describe('saude-windows — script PowerShell', () => {
  const options = {
    runId: 'run-teste-1',
    statusDir: 'C:\\ProgramData\\Kolnd Hub\\saude',
    statusFile: 'C:\\ProgramData\\Kolnd Hub\\saude\\status.json',
    logFile: 'C:\\ProgramData\\Kolnd Hub\\saude\\ultimo.log',
    stopFlag: 'C:\\Users\\Teste\\AppData\\Local\\kolnd-hub\\saude\\stop.flag'
  }

  it('mantém a ordem DISM → SFC e nunca usa /ResetBase', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    const check = script.indexOf('/CheckHealth')
    const scan = script.indexOf('/ScanHealth')
    const restore = script.indexOf('/RestoreHealth')
    const sfc = script.indexOf('"sfc"')
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(scan)
    expect(scan).toBeLessThan(restore)
    expect(restore).toBeLessThan(sfc)
    expect(script).not.toContain('/ResetBase')
    expect(script).toContain('RESULT=')
    expect(script).toContain('"cancelled"')
  })

  it('protege a pasta com ACL por SIDs e lê o stop.flag', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    expect(script).toContain('icacls')
    expect(script).toContain('*S-1-5-32-544:(OI)(CI)F')
    expect(script).toContain('*S-1-5-32-545:(OI)(CI)RX')
    expect(script).toContain(options.stopFlag)
    expect(script).toContain('Test-Path -LiteralPath $stopFlag')
  })

  it('roda ScanHealth sempre e usa o HRESULT 0x800F081F como detector', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    // A chamada do ScanHealth é de primeiro nível (não está dentro de um `if`).
    const scanLine = script
      .split('\n')
      .find((line) => line.includes('Invoke-Stage "dism-scanhealth"'))
    expect(scanLine?.trim().startsWith('$code = Invoke-Stage')).toBe(true)
    expect(script).toContain('0x800F081F')
    expect(script).toContain('$scanCorrupt = ($scanCode -eq (To-UInt32 0x800F081F))')
    expect(script).toContain('if ($restoreOk -and $sfcOk) { $result = "repaired" }')
    expect(script).toContain('$result = "repair-needed"')
    expect(script).not.toContain('if ($repairable)')
  })

  it('não lê mais o registro Component Based Servicing nem Read-RepairFlags', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    expect(script).not.toContain('Component Based Servicing')
    expect(script).not.toContain('Read-RepairFlags')
    expect(script).not.toContain('Unserviceable')
    expect(script).not.toContain('Get-ItemProperty')
  })

  it('executa os estágios com System.Diagnostics.Process e loga o exit code de cada um', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    expect(script).toContain('System.Diagnostics.Process')
    expect(script).toContain('$p.ExitCode')
    for (const stage of ['checkhealth', 'scanhealth', 'restorehealth', 'sfc']) {
      expect(script).toContain(`${stage} exit=`)
    }
    // A partir daqui o único Start-Process é o do launcher UAC (outro script).
    expect(script).not.toContain('Start-Process')
    expect(script).not.toContain('.out.tmp')
    expect(script).not.toContain('.err.tmp')
  })

  it('decodifica UTF-16LE/OEM e trunca o log no início de cada execução', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    expect(script).toContain('function Decode-Output')
    expect(script).toContain('0xFF')
    expect(script).toContain('0xFE')
    expect(script).toContain('OEMCodePage')
    expect(script).toContain('ReadToEndAsync')
    expect(script).toContain('WriteAllText($log, "",')
  })

  it('classifica o SFC pelos códigos 1/2 gerados a partir das constantes', () => {
    const script = mod.buildSaudeWindowsInnerScript(options)
    expect(script).toContain(`$sfcRepaired = ($code -eq ${SFC_REPAIRED_CODE})`)
    expect(script).toContain(`$sfcNotRepaired = ($code -eq ${SFC_NOT_REPAIRED_CODE})`)
    expect(script).toContain('$sfcOk = ($sfcHealthy -or $sfcRepaired)')
    expect(script).toContain('elseif ($sfcRepaired) { $result = "repaired" }')
    expect(script).toContain('elseif ($sfcNotRepaired) { $result = "repair-needed" }')
  })

  it('o launcher usa um único UAC, apenas aspas simples e um -EncodedCommand', () => {
    const innerB64 = 'QUJDREVG'
    const launcher = mod.buildSaudeWindowsLauncher(innerB64)
    expect(launcher).toContain('-Verb RunAs')
    expect(launcher).toContain("'-EncodedCommand'")
    expect(launcher).toContain('1223')
    // Único Start-Process: o UAC do launcher (os estágios usam .NET Process).
    expect(launcher.split('Start-Process').length - 1).toBe(1)
    // Sem aspas duplas internas: o Node consegue envolver em aspas com segurança.
    expect(launcher).not.toContain('"')
    // O base64 do script interno aparece uma única vez.
    expect(launcher.indexOf(innerB64)).toBeGreaterThan(-1)
    expect(launcher.indexOf(innerB64)).toBe(launcher.lastIndexOf(innerB64))
  })

  it('o launcher do script atual cabe no limite do Windows sem recodificar o inner', () => {
    const inner = mod.buildSaudeWindowsInnerScript(options)
    const innerB64 = mod.encodePowerShellCommand(inner)
    const launcher = mod.buildSaudeWindowsLauncher(innerB64)
    expect(launcher.length).toBeLessThan(mod.SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH)
    // A dupla codificação antiga inexiste: o launcher é texto PowerShell, não base64.
    expect(launcher.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true)
    expect(launcher.indexOf(innerB64)).toBe(launcher.lastIndexOf(innerB64))
  })

  it('a guarda de tamanho rejeita um launcher acima do limite com erro claro', () => {
    const limit = mod.SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH
    expect(mod.checkSaudeWindowsLauncherLength('x'.repeat(limit))).toBeNull()
    expect(mod.checkSaudeWindowsLauncherLength('x'.repeat(limit + 1))).toBe(
      'O script de verificação ficou longo demais para o Windows; reduza o script.'
    )
  })

  it('codifica em UTF-16LE (round-trip)', () => {
    const script = "$x = 'usuário'\nWrite-Output $x"
    expect(Buffer.from(mod.encodePowerShellCommand(script), 'base64').toString('utf16le')).toBe(
      script
    )
  })
})

describe('saude-windows — orquestração', () => {
  it('inicia, acompanha estágios e persiste o resultado reparado', async () => {
    expect(mod.startSaudeWindows()).toEqual({ supported: true, ok: true })
    await flush()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    const args = mocks.spawn.mock.calls[0][1] as string[]
    // O launcher vai por -Command; -EncodedCommand só existe DENTRO do texto
    // do launcher (script interno), nunca como argv recodificado.
    expect(args.slice(0, 5)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command'
    ])
    expect(args).not.toContain('-EncodedCommand')
    const launcherArg = args[5]
    expect(launcherArg.startsWith("$ErrorActionPreference = 'Stop'")).toBe(true)
    expect(launcherArg).toContain("'-EncodedCommand'")
    expect(launcherArg).toContain('-Verb RunAs')

    mocks.readFile.mockResolvedValue(statusJson('dism-restorehealth', 40, false, null))
    await vi.advanceTimersByTimeAsync(1000)

    mocks.readFile.mockResolvedValue(statusJson('sfc', 70, false, null))
    await vi.advanceTimersByTimeAsync(1000)

    mocks.readFile.mockResolvedValue(statusJson('done', 100, true, 'repaired'))
    await vi.advanceTimersByTimeAsync(1000)
    await mod.waitForSaudeWindowsIdle()

    expect(mocks.setLastResult).toHaveBeenCalledWith({
      status: 'repaired',
      stage: 'sfc',
      at: expect.any(String),
      summary: 'A verificação encontrou e reparou arquivos do Windows.'
    })
    const finalStatus = mod.getSaudeWindowsStatus()
    expect(finalStatus.running).toBe(false)
    expect(finalStatus.stage).toBe('done')
    expect(finalStatus.lastResult).toMatchObject({ status: 'repaired', stage: 'sfc' })
    expect(events[0]).toMatchObject({ running: true, stage: 'starting' })
    expect(events[events.length - 1]).toMatchObject({ running: false, stage: 'done' })
  })

  it('UAC cancelado vira resultado cancelled com erro claro', async () => {
    mod.startSaudeWindows()
    await flush()

    children[0].emit('close', 1223)
    await vi.advanceTimersByTimeAsync(1000)
    await mod.waitForSaudeWindowsIdle()

    const status = mod.getSaudeWindowsStatus()
    expect(status.running).toBe(false)
    expect(status.cancelled).toBe(true)
    expect(status.error).toContain('UAC')
    expect(mocks.setLastResult).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'cancelled', stage: 'starting' })
    )
  })

  it('cancelamento grava stop.flag e o script conclui como cancelled', async () => {
    mod.startSaudeWindows()
    await flush()

    await expect(mod.cancelSaudeWindows()).resolves.toEqual({ ok: true })
    expect(mocks.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('stop.flag'),
      expect.any(String),
      'utf8'
    )
    expect(mod.getSaudeWindowsStatus().cancelRequested).toBe(true)

    mocks.readFile.mockResolvedValue(statusJson('done', 100, true, 'cancelled'))
    await vi.advanceTimersByTimeAsync(1000)
    await mod.waitForSaudeWindowsIdle()

    expect(mocks.lastResult).toMatchObject({ status: 'cancelled' })
    expect(mod.getSaudeWindowsStatus().cancelRequested).toBe(true)
  })

  it('recusa uma segunda execução simultânea', async () => {
    mod.startSaudeWindows()
    await flush()

    expect(mod.startSaudeWindows()).toEqual({
      supported: true,
      ok: false,
      error: 'Já existe uma verificação em andamento.'
    })

    children[0].emit('close', 1223)
    await vi.advanceTimersByTimeAsync(1000)
    await mod.waitForSaudeWindowsIdle()
  })

  it('não chama spawn quando o launcher passa do limite (ENAMETOOLONG)', async () => {
    const saved = process.env.ProgramData
    process.env.ProgramData = 'C:\\' + 'a'.repeat(40_000)
    try {
      expect(mod.startSaudeWindows()).toEqual({ supported: true, ok: true })
      await flush()
      await mod.waitForSaudeWindowsIdle()

      expect(mocks.spawn).not.toHaveBeenCalled()
      expect(mocks.lastResult).toMatchObject({ status: 'failed' })
      expect(mod.getSaudeWindowsStatus().error).toBe(
        'O script de verificação ficou longo demais para o Windows; reduza o script.'
      )
    } finally {
      if (saved === undefined) delete process.env.ProgramData
      else process.env.ProgramData = saved
    }
  })

  it('sem execução em andamento o cancelamento é recusado', async () => {
    await expect(mod.cancelSaudeWindows()).resolves.toEqual({
      ok: false,
      error: 'Nenhuma verificação em andamento.'
    })
  })

  it('fora do Windows não spawna nada e devolve supported: false', () => {
    mod.setSaudeWindowsSupportedForTests(false)
    expect(mod.startSaudeWindows()).toEqual({
      supported: false,
      ok: false,
      error: 'A Saúde do Windows está disponível apenas no Windows.'
    })
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(mod.getSaudeWindowsStatus().supported).toBe(false)
    expect(mod.getSaudeWindowsStatus().logPath).toBeNull()
  })

  it('falha sem sentinela final ao terminar com exit 1', async () => {
    mod.startSaudeWindows()
    await flush()

    children[0].emit('close', 1)
    await vi.advanceTimersByTimeAsync(1000)
    await mod.waitForSaudeWindowsIdle()

    expect(mocks.lastResult).toMatchObject({ status: 'failed' })
    expect(mod.getSaudeWindowsStatus().error).toContain('sem registrar um resultado')
  })
})

describe('classifySaudeWindowsResult — tabela final do script', () => {
  it('scan saudável + SFC 1 → repaired', () => {
    expect(
      mod.classifySaudeWindowsResult({
        scanCode: 0,
        restoreOk: false,
        sfcCode: SFC_REPAIRED_CODE
      })
    ).toBe('repaired')
  })

  it('scan saudável + SFC 2 → repair-needed', () => {
    expect(
      mod.classifySaudeWindowsResult({
        scanCode: 0,
        restoreOk: false,
        sfcCode: SFC_NOT_REPAIRED_CODE
      })
    ).toBe('repair-needed')
  })

  it('scan com corrupção + RestoreHealth ok + SFC 1 → repaired', () => {
    expect(
      mod.classifySaudeWindowsResult({
        scanCode: 0x800f081f,
        restoreOk: true,
        sfcCode: SFC_REPAIRED_CODE
      })
    ).toBe('repaired')
  })

  it('scan com corrupção + RestoreHealth falhou → repair-needed', () => {
    expect(
      mod.classifySaudeWindowsResult({
        scanCode: 0x800f081f,
        restoreOk: false,
        sfcCode: 0
      })
    ).toBe('repair-needed')
  })

  it('scan com falha inesperada → failed, mesmo com SFC 0', () => {
    expect(mod.classifySaudeWindowsResult({ scanCode: 1, restoreOk: true, sfcCode: 0 })).toBe(
      'failed'
    )
  })
})

describe('normalizeSaudeWindowsLastResult — chave do store', () => {
  it('aceita um resultado completo e corta o resumo', () => {
    const long = 'x'.repeat(400)
    expect(
      normalizeSaudeWindowsLastResult({
        status: 'repair-needed',
        stage: 'sfc',
        at: '2026-12-03T12:00:00.000Z',
        summary: long
      })
    ).toEqual({
      status: 'repair-needed',
      stage: 'sfc',
      at: '2026-12-03T12:00:00.000Z',
      summary: 'x'.repeat(240)
    })
  })

  it('descarta status/etapa inválidos e data não parseável', () => {
    expect(normalizeSaudeWindowsLastResult(null)).toBeNull()
    expect(
      normalizeSaudeWindowsLastResult({
        status: 'talvez',
        stage: 'sfc',
        at: '2026-01-01',
        summary: ''
      })
    ).toBeNull()
    expect(
      normalizeSaudeWindowsLastResult({
        status: 'ok',
        stage: 'nao-existe',
        at: '2026-01-01',
        summary: ''
      })
    ).toBeNull()
    expect(
      normalizeSaudeWindowsLastResult({ status: 'ok', stage: 'sfc', at: 'ontem', summary: '' })
    ).toBeNull()
  })
})
