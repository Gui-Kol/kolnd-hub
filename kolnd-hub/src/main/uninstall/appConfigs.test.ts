import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\fake\\Roaming' }
}))

import {
  buildKloudGamesConfigCleanupScript,
  buildKloudGamesStopCommand,
  buildKloudGamesUninstallElevatedCommand,
  buildKloudGamesUninstallInnerScript,
  encodePowerShellCommand,
  escapePowerShellLiteral,
  getAbsolemDataDir,
  getKloudGamesInstallConfigDirs,
  getKloudGamesPerUserConfigDirs,
  isProgramFilesKloudGamesDir,
  wipeConfigFolder
} from './appConfigs'

const PRODUCT_CODE = '{512A3D1B-BE16-401B-A0D1-59BBA3942FB8}'

/** `-EncodedCommand` do comando externo (PowerShell não elevado). */
function encodedCommandOf(command: string): string {
  const match = /-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(command)
  if (!match) throw new Error(`Sem -EncodedCommand no comando: ${command.slice(0, 120)}`)
  return match[1]
}

function decode(encoded: string): string {
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

describe('appConfigs — caminhos', () => {
  it('userData do Absolem fica em %APPDATA%\\absolem', () => {
    expect(getAbsolemDataDir()).toBe('C:\\fake\\Roaming\\absolem')
  })

  it('configurações per-user do Kloud Games incluem serviço e ProgramData', () => {
    const saved = {
      local: process.env.LOCALAPPDATA,
      programData: process.env.ProgramData
    }
    process.env.LOCALAPPDATA = 'C:\\Users\\Teste\\AppData\\Local'
    process.env.ProgramData = 'C:\\ProgramData'
    try {
      expect(getKloudGamesPerUserConfigDirs()).toEqual([
        'C:\\Users\\Teste\\AppData\\Local\\LizardByte\\KLOUD_GAMES',
        'C:\\ProgramData\\KLOUD_GAMES'
      ])
    } finally {
      process.env.LOCALAPPDATA = saved.local
      process.env.ProgramData = saved.programData
    }
  })

  it('configurações da instalação apontam para Program Files (x86 também)', () => {
    const saved = {
      programFiles: process.env.ProgramFiles,
      programFilesX86: process.env['ProgramFiles(x86)']
    }
    process.env.ProgramFiles = 'C:\\Program Files'
    process.env['ProgramFiles(x86)'] = 'C:\\Program Files (x86)'
    try {
      expect(getKloudGamesInstallConfigDirs()).toEqual([
        'C:\\Program Files\\KLOUD_GAMES\\config',
        'C:\\Program Files (x86)\\KLOUD_GAMES\\config'
      ])
    } finally {
      process.env.ProgramFiles = saved.programFiles
      process.env['ProgramFiles(x86)'] = saved.programFilesX86
    }
  })

  it('escapa aspas simples para string PowerShell', () => {
    expect(escapePowerShellLiteral("C:\\Pasta d'Água\\config")).toBe("C:\\Pasta d''Água\\config")
  })
})

describe('appConfigs — guarda de Program Files', () => {
  it.each([
    ['C:\\Program Files\\KLOUD_GAMES', true],
    ['c:\\program files\\kloud_games\\', true],
    ['C:\\Program Files\\KLOUD_GAMES\\', true],
    ['C:\\Program Files (x86)\\KLOUD_GAMES', true],
    ['D:\\Program Files\\KLOUD_GAMES', true],
    ['C:\\Program Files', false],
    ['C:\\Program Files\\KLOUD_GAMES\\config', false],
    ['C:\\Program Files\\KLOUD_GAMES-2', false],
    ['C:\\Windows\\System32', false],
    ['C:\\Users\\Teste\\KLOUD_GAMES', false],
    ['\\\\servidor\\share\\KLOUD_GAMES', false],
    ['', false]
  ] as Array<[string, boolean]>)('%s → %s', (input, expected) => {
    expect(isProgramFilesKloudGamesDir(input)).toBe(expected)
  })
})

describe('appConfigs — comandos PowerShell do Kloud Games', () => {
  const savedEnv = { ...process.env }

  beforeEach(() => {
    process.env.LOCALAPPDATA = join(tmpdir(), "app-configs-teste d'Água", 'Local')
    process.env.ProgramData = join(tmpdir(), 'app-configs-teste-pd', 'ProgramData')
    process.env.ProgramFiles = 'C:\\Program Files'
    process.env['ProgramFiles(x86)'] = 'C:\\Program Files (x86)'
  })

  afterEach(() => {
    process.env = savedEnv
  })

  it('codifica e decodifica o script em UTF-16LE (round-trip)', () => {
    const script = "$x = 'usuário d''Água'\nStart-Sleep -Milliseconds 1"
    expect(decode(encodePowerShellCommand(script))).toBe(script)
  })

  it('stop: para o serviço e encerra os processos, com espera', () => {
    const script = buildKloudGamesStopCommand()
    expect(script).toContain('sc.exe stop KLOUD_GAMESsvc')
    expect(script).toContain('Stop-Service -Name $svc -Force')
    expect(script).toContain('Stop-Process -Force')
    expect(script).toContain('Start-Sleep -Milliseconds 500')
    expect(script).toContain('$svcWasRunning')
    expect(script).not.toContain('-Verb RunAs')
  })

  it('wipe sem stop: Remove-Item com retentativas e paths escapados', () => {
    const script = buildKloudGamesConfigCleanupScript(false)
    expect(script).toContain('Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction Stop')
    expect(script).toContain('$i -lt 15')
    expect(script).toContain('Start-Sleep -Milliseconds 400')
    expect(script).toContain('C:\\Program Files\\KLOUD_GAMES\\config')
    expect(script).toContain('C:\\Program Files (x86)\\KLOUD_GAMES\\config')
    expect(script).toContain('LizardByte\\KLOUD_GAMES')
    expect(script).toContain("d''Água")
    expect(script).not.toContain('sc.exe stop')
    expect(script).not.toContain('-Verb RunAs')
  })

  it('wipe com stop inclui parar o serviço', () => {
    expect(buildKloudGamesConfigCleanupScript(true)).toContain('sc.exe stop KLOUD_GAMESsvc')
  })

  it('inner roda msiexec /x silencioso e apaga configs, sem elevar de novo', () => {
    const inner = buildKloudGamesUninstallInnerScript(PRODUCT_CODE)
    expect(inner).toContain('msiexec.exe')
    expect(inner).toContain("'/x'")
    expect(inner).toContain(`'"${PRODUCT_CODE}"'`)
    expect(inner).toContain("'/qn'")
    expect(inner).toContain('sc.exe stop KLOUD_GAMESsvc')
    expect(inner).toContain('Remove-Item -LiteralPath $t')
    expect(inner).toContain("Start-Service -Name 'KLOUD_GAMESsvc'")
    expect(inner).toContain('exit $p.ExitCode')
    expect(inner).not.toContain('-Verb RunAs')
  })

  it('elevado: um único UAC com -EncodedCommand do inner', () => {
    const command = buildKloudGamesUninstallElevatedCommand(PRODUCT_CODE)
    expect(command).toContain('Start-Process powershell.exe -Verb RunAs')
    expect(command).toContain('-EncodedCommand')
    expect(command).not.toContain('msiexec.exe')
    expect(decode(encodedCommandOf(command))).toBe(
      buildKloudGamesUninstallInnerScript(PRODUCT_CODE)
    )
  })
})

describe('appConfigs — wipeConfigFolder', () => {
  let base: string

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'app-configs-test-'))
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('apaga o conteúdo item a item e remove a raiz vazia', () => {
    const target = join(base, 'absolem')
    mkdirSync(join(target, 'logs'), { recursive: true })
    writeFileSync(join(target, 'config.json'), '{}')
    writeFileSync(join(target, 'logs', 'absolem.log'), 'log')

    const logs: string[] = []
    const result = wipeConfigFolder(target, ['absolem'], (line) => logs.push(line), '[teste]')

    expect(result.errors).toEqual([])
    expect(result.deleted.sort()).toEqual(['config.json', 'logs'])
    expect(result.inventory.sort()).toEqual(['config.json', 'logs'])
    expect(existsSync(target)).toBe(false)
    expect(logs.join('')).toContain('[teste] Inventário')
  })

  it('recusa apagar pasta com nome inesperado (trava de basename)', () => {
    const target = join(base, 'outra-coisa')
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'importante.txt'), 'não apague')

    const result = wipeConfigFolder(target, ['absolem'], () => {}, '[teste]')

    expect(result.errors).toHaveLength(1)
    expect(result.deleted).toEqual([])
    expect(readFileSync(join(target, 'importante.txt'), 'utf8')).toBe('não apague')
  })

  it('pasta inexistente é idempotente e não gera erro', () => {
    const result = wipeConfigFolder(join(base, 'absolem'), ['absolem'], () => {}, '[teste]')
    expect(result.errors).toEqual([])
    expect(result.deleted).toEqual([])
  })
})
