import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HwSnapshot } from '../shared/hwmon'
import type { SaudeDiscosSnapshot } from '../shared/saude-discos'
import { PRE_JOGO_POWER_SCHEME_GUIDS } from '../shared/pre-jogo'

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  openExternal: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  readDisplayInfo: vi.fn(),
  collectHwSnapshot: vi.fn(),
  getSaudeDiscos: vi.fn(),
  getStoredGames: vi.fn()
}))

vi.mock('child_process', () => ({ execFile: mocks.execFile }))
vi.mock('electron', () => ({ shell: { openExternal: mocks.openExternal } }))
vi.mock('./logger', () => ({
  logger: { info: mocks.logInfo, warn: mocks.logWarn, error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./displaySettings', () => ({ readDisplayInfo: mocks.readDisplayInfo }))
vi.mock('./hwmon', () => ({ collectHwSnapshot: mocks.collectHwSnapshot }))
vi.mock('./saude-discos', () => ({ getSaudeDiscos: mocks.getSaudeDiscos }))
vi.mock('./store', () => ({ getStoredGames: mocks.getStoredGames }))

import {
  checkPreJogo,
  clearPreJogoCacheForTests,
  getPreJogoCacheSizeForTests,
  openPreJogoSettings,
  PRE_JOGO_CACHE_MAX_ENTRIES,
  regValueHasData
} from './pre-jogo'
import type { PreJogoItem, PreJogoSnapshot } from '../shared/pre-jogo'

type ExecCallback = (error: { code?: number } | null, stdout?: string, stderr?: string) => void

interface ExecCall {
  file: string
  args: string[]
}

const calls: ExecCall[] = []
let pendingRenamesStdout = '    PendingFileRenameOperations    REG_MULTI_SZ\r\n'
let delayExec = false

function gameSnapshot(): SaudeDiscosSnapshot {
  return {
    supported: true,
    at: new Date().toISOString(),
    source: 'basic',
    disks: [
      {
        id: '0',
        nome: 'Disco',
        tipo: 'ssd',
        saude: 'ok',
        saudeDetalhe: null,
        tamanhoBytes: { valor: 1000 * 1024 ** 3 },
        desgaste: { valor: null },
        horasLigado: { valor: null },
        temperaturaC: { valor: null },
        errosLeitura: { valor: null },
        errosEscrita: { valor: null },
        volumes: [
          {
            letra: 'C:',
            rotulo: 'Sistema',
            sistemaArquivos: 'NTFS',
            tamanhoBytes: { valor: 1000 * 1024 ** 3 },
            livreBytes: { valor: 500 * 1024 ** 3 },
            livrePercent: { valor: 50 },
            tipoUnidade: 'Fixed'
          }
        ]
      }
    ]
  }
}

function installExecMock(): void {
  mocks.execFile.mockImplementation(
    (file: string, args: string[], _options: unknown, cb: ExecCallback) => {
      const respond = (): void => {
        calls.push({ file, args })
        if (file.toLowerCase().endsWith('powercfg.exe')) {
          cb(null, `Power Scheme GUID: ${PRE_JOGO_POWER_SCHEME_GUIDS.highPerformance}`)
          return
        }
        if (args[0] === 'query' && String(args[1] ?? '').includes('Session Manager')) {
          cb(null, pendingRenamesStdout)
          return
        }
        if (args.includes('AutoGameModeEnabled')) {
          cb(null, '    AutoGameModeEnabled    REG_DWORD    0x1\r\n')
          return
        }
        if (args.includes('HwSchMode')) {
          cb(null, '    HwSchMode    REG_DWORD    0x2\r\n')
          return
        }
        // Chaves de reinício ausentes: exit 1 no reg.exe.
        cb({ code: 1 })
      }
      if (delayExec) setTimeout(respond, 0)
      else respond()
    }
  )
}

function item(snapshot: PreJogoSnapshot, id: string): PreJogoItem {
  const found = snapshot.items.find((entry) => entry.id === id)
  if (!found) throw new Error(`Item ausente: ${id}`)
  return found
}

beforeEach(() => {
  calls.length = 0
  pendingRenamesStdout = '    PendingFileRenameOperations    REG_MULTI_SZ\r\n'
  delayExec = false
  clearPreJogoCacheForTests()
  vi.clearAllMocks()
  mocks.readDisplayInfo.mockResolvedValue({
    ok: true,
    displays: [
      {
        id: '\\\\.\\DISPLAY1',
        name: 'Monitor',
        primary: true,
        width: 1920,
        height: 1080,
        refreshHz: 165,
        resolutions: [{ width: 1920, height: 1080, recommended: true, refreshRates: [165, 60] }],
        scale: null
      }
    ]
  })
  mocks.collectHwSnapshot.mockResolvedValue({
    gpu: { model: 'GPU Teste', driverDate: '2026-11-07' }
  } as unknown as HwSnapshot)
  mocks.getSaudeDiscos.mockResolvedValue(gameSnapshot())
  mocks.getStoredGames.mockReturnValue([
    { id: 'g1', name: 'Jogo 1', exePath: 'C:\\Games\\Jogo 1\\game.exe' }
  ])
  mocks.openExternal.mockResolvedValue(undefined)
  installExecMock()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('regValueHasData', () => {
  it('exige o nome exato e continua procurando depois de um prefixo parecido', () => {
    const stdout = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager',
      '    PendingFileRenameOperationsBackup    REG_MULTI_SZ    \\??\\C:\\backup',
      '    PendingFileRenameOperations    REG_MULTI_SZ    \\??\\C:\\real',
      ''
    ].join('\r\n')
    expect(regValueHasData(stdout, 'PendingFileRenameOperations')).toBe(true)
  })

  it('não aceita o prefixo parecido sozinho nem valor vazio', () => {
    expect(
      regValueHasData(
        '    PendingFileRenameOperationsBackup    REG_MULTI_SZ    \\??\\C:\\backup\r\n',
        'PendingFileRenameOperations'
      )
    ).toBe(false)
    expect(
      regValueHasData(
        '    PendingFileRenameOperations    REG_MULTI_SZ\r\n',
        'PendingFileRenameOperations'
      )
    ).toBe(false)
  })
})

describe('checkPreJogo', () => {
  it('usa caminhos absolutos em System32 para powercfg e reg', async () => {
    await checkPreJogo({ force: true })
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) {
      expect(call.file).toMatch(/[\\/]System32[\\/](?:powercfg|reg)\.exe$/i)
    }
  })

  it('cacheia por gameId e force ignora o cache', async () => {
    const first = await checkPreJogo({})
    const countAfterFirst = calls.length
    const second = await checkPreJogo({})
    expect(second).toBe(first)
    expect(calls.length).toBe(countAfterFirst)

    await checkPreJogo({ force: true })
    expect(calls.length).toBeGreaterThan(countAfterFirst)
  })

  it('coalesce requisições em voo para o mesmo gameId', async () => {
    delayExec = true
    const [a, b] = await Promise.all([
      checkPreJogo({ gameId: 'g1' }),
      checkPreJogo({ gameId: 'g1' })
    ])
    expect(a).toBe(b)
    // Uma execução = powercfg + 5 consultas reg (com/sem jogo não muda).
    expect(calls).toHaveLength(6)
  })

  it('mantém o cache limitado e remove a entrada mais antiga (LRU)', async () => {
    expect(PRE_JOGO_CACHE_MAX_ENTRIES).toBeGreaterThanOrEqual(16)
    expect(PRE_JOGO_CACHE_MAX_ENTRIES).toBeLessThanOrEqual(32)

    for (let index = 1; index <= PRE_JOGO_CACHE_MAX_ENTRIES + 1; index += 1) {
      await checkPreJogo({ gameId: `g${index}` })
    }
    expect(getPreJogoCacheSizeForTests()).toBe(PRE_JOGO_CACHE_MAX_ENTRIES)

    // g1 foi o primeiro inserido e já saiu: pedir de novo executa os probes.
    const before = calls.length
    await checkPreJogo({ gameId: 'g1' })
    expect(calls.length).toBeGreaterThan(before)
  })

  it('lê o volume do jogo quando presente e marca espaço ok', async () => {
    const snapshot = await checkPreJogo({ gameId: 'g1', force: true })
    const disk = item(snapshot, 'disco')
    expect(disk.status).toBe('ok')
    expect(disk.motivo).toContain('C:')
    expect(disk.motivo).toContain('500,0 GB')
    expect(snapshot.game).toMatchObject({ id: 'g1', name: 'Jogo 1', drive: 'C:' })
  })

  it('volume ausente vira desconhecido, sem inventar espaço', async () => {
    const snapshotWithOtherDrive = gameSnapshot()
    snapshotWithOtherDrive.disks[0].volumes[0].letra = 'D:'
    mocks.getSaudeDiscos.mockResolvedValue(snapshotWithOtherDrive)

    const snapshot = await checkPreJogo({ gameId: 'g1', force: true })
    expect(item(snapshot, 'disco').status).toBe('desconhecido')
  })

  it('PendingFileRenameOperationsBackup antes do valor real não esconde a pendência', async () => {
    pendingRenamesStdout = [
      'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager',
      '    PendingFileRenameOperationsBackup    REG_MULTI_SZ    \\??\\C:\\backup',
      '    PendingFileRenameOperations    REG_MULTI_SZ    \\??\\C:\\real',
      ''
    ].join('\r\n')
    const snapshot = await checkPreJogo({ force: true })
    expect(item(snapshot, 'reinicio').status).toBe('atencao')
  })

  it('só o valor parecido sem dados deixa o reinício ok', async () => {
    pendingRenamesStdout = [
      '    PendingFileRenameOperationsBackup    REG_MULTI_SZ    \\??\\C:\\backup',
      ''
    ].join('\r\n')
    const snapshot = await checkPreJogo({ force: true })
    expect(item(snapshot, 'reinicio').status).toBe('ok')
  })
})

describe('openPreJogoSettings', () => {
  it('rejeita chave fora da whitelist sem abrir o Windows', async () => {
    await expect(openPreJogoSettings('invalida' as never)).resolves.toBe(false)
    expect(mocks.openExternal).not.toHaveBeenCalled()
  })

  it('abre a URI fixa da chave válida', async () => {
    await expect(openPreJogoSettings('display')).resolves.toBe(true)
    expect(mocks.openExternal).toHaveBeenCalledWith('ms-settings:display-advanced')
  })
})
