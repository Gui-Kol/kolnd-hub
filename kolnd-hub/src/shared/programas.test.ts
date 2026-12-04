import { describe, expect, it } from 'vitest'
import {
  buildProgramas,
  computeProgramaId,
  extractMsiProductCode,
  isAbsoluteWindowsPath,
  isBlockedResidueName,
  isProtectedProgramName,
  isValidProgramaId,
  normalizeProgramName,
  parseProgramRegistryJson,
  parseWindowsCommandLine,
  resolveProgramaCommand,
  sha1Hex,
  validateResiduePath,
  type ProgramaRegistro
} from './programas'

const GUID = '{512A3D1B-BE16-401B-A0D1-59BBA3942FB8}'
const BASE = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'

function registryRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    PSChildName: GUID,
    DisplayName: '7-Zip 24.09 (x64)',
    DisplayVersion: '24.09',
    Publisher: 'Igor Pavlov',
    InstallLocation: 'C:\\Program Files\\7-Zip\\',
    UninstallString: '"C:\\Program Files\\7-Zip\\Uninstall.exe"',
    EstimatedSize: 5120,
    ...overrides
  }
}

function registro(overrides: Partial<ProgramaRegistro> = {}): ProgramaRegistro {
  return {
    keyPath: `${BASE}\\${GUID}`,
    displayName: 'App Exemplo',
    scope: 'machine',
    uninstallString: '"C:\\Program Files\\App\\uninstall.exe" /S',
    ...overrides
  }
}

describe('parseWindowsCommandLine', () => {
  it('separa exe e argumentos com aspas duplas', () => {
    expect(
      parseWindowsCommandLine('"C:\\Program Files\\App\\uninstall.exe" /S /foo="bar baz"')
    ).toEqual(['C:\\Program Files\\App\\uninstall.exe', '/S', '/foo=bar baz'])
  })

  it('mantém barras invertidas e aceita aspas sem argumentos', () => {
    expect(parseWindowsCommandLine('C:\\Apps\\un.exe /DIR="C:\\Meu App"')).toEqual([
      'C:\\Apps\\un.exe',
      '/DIR=C:\\Meu App'
    ])
  })

  it('devolve lista vazia para entrada vazia', () => {
    expect(parseWindowsCommandLine('')).toEqual([])
    expect(parseWindowsCommandLine('   ')).toEqual([])
  })
})

describe('extractMsiProductCode', () => {
  it('extrai /I e /X com GUID válido', () => {
    expect(extractMsiProductCode(`MsiExec.exe /I${GUID}`)).toBe(GUID)
    expect(extractMsiProductCode(`msiexec.exe /x ${GUID}`)).toBe(GUID)
  })

  it('recusa GUID malformado ou ausente', () => {
    expect(extractMsiProductCode('MsiExec.exe /I{123}')).toBeNull()
    expect(extractMsiProductCode('MsiExec.exe /qb')).toBeNull()
    expect(extractMsiProductCode('"C:\\App\\uninstall.exe"')).toBeNull()
  })
})

describe('resolveProgramaCommand', () => {
  it('aceita MSI com GUID estrito e normaliza o produto', () => {
    const result = resolveProgramaCommand(`MsiExec.exe /I${GUID}`)
    expect(result.supported).toBe(true)
    if (result.supported) {
      expect(result.command.kind).toBe('msi')
      if (result.command.kind === 'msi') {
        expect(result.command.productCode).toBe(GUID)
      }
    }
  })

  it('aceita EXE absoluto fora do Windows', () => {
    const result = resolveProgramaCommand('"C:\\Program Files\\App\\uninstall.exe" /S')
    expect(result.supported).toBe(true)
    if (result.supported) {
      expect(result.command.kind).toBe('exe')
      expect(result.command.args).toEqual(['/S'])
    }
  })

  it('bloqueia interpretadores e caminhos relativos', () => {
    expect(resolveProgramaCommand('cmd.exe /c del x').supported).toBe(false)
    expect(resolveProgramaCommand('powershell.exe -Command x').supported).toBe(false)
    expect(resolveProgramaCommand('wscript.exe script.vbs').supported).toBe(false)
    expect(resolveProgramaCommand('mshta.exe page.hta').supported).toBe(false)
    expect(resolveProgramaCommand('uninstall.exe /S').supported).toBe(false)
  })

  it('bloqueia executáveis da pasta do Windows', () => {
    expect(resolveProgramaCommand('"C:\\Windows\\System32\\rundll32.exe" foo').supported).toBe(
      false
    )
    expect(resolveProgramaCommand('"C:\\Windows\\notepad.exe"').supported).toBe(false)
  })

  it('recusa MSI sem GUID válido', () => {
    expect(resolveProgramaCommand('MsiExec.exe /I{123}').supported).toBe(false)
  })
})

describe('caminhos Windows', () => {
  it('reconhece caminhos absolutos e a pasta do Windows', () => {
    expect(isAbsoluteWindowsPath('C:\\App\\x.exe')).toBe(true)
    expect(isAbsoluteWindowsPath('\\\\server\\share\\x.exe')).toBe(true)
    expect(isAbsoluteWindowsPath('x.exe')).toBe(false)
    expect(isAbsoluteWindowsPath('%ProgramFiles%\\x.exe')).toBe(false)
  })
})

describe('parseProgramRegistryJson', () => {
  it('lê objeto único, calcula keyPath e converte EstimatedSize', () => {
    const entries = parseProgramRegistryJson(JSON.stringify(registryRow()), BASE, 'machine')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      keyPath: `${BASE}\\${GUID}`,
      displayName: '7-Zip 24.09 (x64)',
      displayVersion: '24.09',
      publisher: 'Igor Pavlov',
      estimatedSizeKb: 5120,
      scope: 'machine'
    })
  })

  it('aceita array, BOM e ignora JSON inválido', () => {
    const json = `\uFEFF${JSON.stringify([
      registryRow(),
      registryRow({ PSChildName: '{OUTRO}', DisplayName: 'Outro App' })
    ])}`
    expect(parseProgramRegistryJson(json, BASE, 'user')).toHaveLength(2)
    expect(parseProgramRegistryJson('{não é json', BASE, 'machine')).toEqual([])
    expect(parseProgramRegistryJson('', BASE, 'machine')).toEqual([])
  })

  it('filtra SystemComponent, ParentKeyName, ReleaseType e DisplayName vazio', () => {
    const rows = [
      registryRow(),
      registryRow({ PSChildName: '{A}', SystemComponent: 1 }),
      registryRow({ PSChildName: '{B}', ParentKeyName: 'Pai' }),
      registryRow({ PSChildName: '{C}', ReleaseType: 'Security Update' }),
      registryRow({ PSChildName: '{D}', ReleaseType: 'Hotfix' }),
      registryRow({ PSChildName: '{E}', DisplayName: '   ' })
    ]
    const entries = parseProgramRegistryJson(JSON.stringify(rows), BASE, 'machine')
    expect(entries.map((entry) => entry.keyPath)).toEqual([`${BASE}\\${GUID}`])
  })

  it('mantém entrada sem comando (o status é resolvido depois)', () => {
    const row = registryRow({ UninstallString: undefined, QuietUninstallString: undefined })
    const entries = parseProgramRegistryJson(JSON.stringify(row), BASE, 'machine')
    expect(entries[0].uninstallString).toBeUndefined()
  })
})

describe('buildProgramas', () => {
  it('marca sem desinstalador e não suportado', () => {
    const items = buildProgramas([
      registro({ keyPath: `${BASE}\\{A}`, displayName: 'Sem Comando', uninstallString: undefined }),
      registro({
        keyPath: `${BASE}\\{B}`,
        displayName: 'Bloqueado',
        uninstallString: 'cmd.exe /c del x'
      }),
      registro({ keyPath: `${BASE}\\{C}`, displayName: 'Normal' })
    ])
    const byName = new Map(items.map((item) => [item.name, item]))
    expect(byName.get('Sem Comando')?.status).toBe('no-uninstaller')
    expect(byName.get('Sem Comando')?.reason).toBeTruthy()
    expect(byName.get('Bloqueado')?.status).toBe('unsupported')
    expect(byName.get('Normal')?.status).toBe('ok')
    expect(byName.get('Normal')?.id).toMatch(/^[0-9a-f]{40}$/)
  })

  it('mescla duplicados por nome + editor e marca escopo both', () => {
    const machine = registro({
      keyPath: `${BASE}\\{M}`,
      displayName: 'Meu App',
      publisher: 'Editor',
      scope: 'machine'
    })
    const user = registro({
      keyPath: `HKCU:\\...\\{U}`,
      displayName: '  meu app ',
      publisher: 'EDITOR',
      scope: 'user'
    })
    const items = buildProgramas([machine, user])
    expect(items).toHaveLength(1)
    expect(items[0].scope).toBe('both')
    expect(items[0].id).toBe(computeProgramaId(machine.keyPath))
  })

  it('mantém itens de editores diferentes separados', () => {
    const items = buildProgramas([
      registro({ keyPath: `${BASE}\\{A}`, displayName: 'App', publisher: 'A' }),
      registro({ keyPath: `${BASE}\\{B}`, displayName: 'App', publisher: 'B' })
    ])
    expect(items).toHaveLength(2)
  })

  it('escolhe a melhor entrada do grupo e bloqueia Hub/Kloud', () => {
    const semComando = registro({
      keyPath: `${BASE}\\{A}`,
      displayName: 'Kolnd Hub',
      uninstallString: undefined
    })
    const comComando = registro({ keyPath: `${BASE}\\{B}`, displayName: 'Kolnd Hub' })
    const hub = buildProgramas([semComando, comComando])[0]
    expect(hub.id).toBe(computeProgramaId(comComando.keyPath))
    expect(hub.status).toBe('unsupported')

    expect(isProtectedProgramName('Kolnd Hub')).toBe(true)
    expect(isProtectedProgramName('Kloud Games')).toBe(true)
    expect(isProtectedProgramName('Notepad++')).toBe(false)
  })

  it('ordena por nome em pt-BR', () => {
    const items = buildProgramas([
      registro({ keyPath: `${BASE}\\{A}`, displayName: 'Zeta' }),
      registro({ keyPath: `${BASE}\\{B}`, displayName: 'Ácido' })
    ])
    expect(items.map((item) => item.name)).toEqual(['Ácido', 'Zeta'])
  })
})

describe('id opaco', () => {
  it('SHA-1 bate com o vetor conhecido', () => {
    expect(sha1Hex('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d')
    expect(sha1Hex('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709')
  })

  it('normaliza maiúsculas/barras e valida o formato', () => {
    expect(computeProgramaId('HKLM:\\Software\\X')).toBe(computeProgramaId('hklm:/software/x/'))
    expect(isValidProgramaId(computeProgramaId('x'))).toBe(true)
    expect(isValidProgramaId('xyz')).toBe(false)
    expect(isValidProgramaId('a'.repeat(65))).toBe(false)
    expect(isValidProgramaId(null)).toBe(false)
  })
})

describe('normalização de nome', () => {
  it('remove ™/®, espaços extras e caixa', () => {
    expect(normalizeProgramName('  Meu™   App® ')).toBe('meu app')
  })

  it('reconhece nomes de pastas protegidas', () => {
    expect(isBlockedResidueName('Microsoft')).toBe(true)
    expect(isBlockedResidueName('Common Files')).toBe(true)
    expect(isBlockedResidueName('MeuApp')).toBe(false)
  })
})

describe('validateResiduePath', () => {
  const roots = [
    'C:\\Users\\Teste\\AppData\\Roaming',
    'C:\\Users\\Teste\\AppData\\Local',
    'C:\\Users\\Teste\\AppData\\Local\\Programs',
    'C:\\ProgramData'
  ]

  it('aceita filho direto de uma raiz permitida', () => {
    expect(
      validateResiduePath('C:\\Users\\Teste\\AppData\\Local\\Programs\\MeuApp', roots)
    ).toEqual({
      ok: true
    })
    expect(validateResiduePath('C:\\ProgramData\\MeuApp', roots)).toEqual({ ok: true })
  })

  it('recusa a própria raiz, caminhos profundos e fora das raízes', () => {
    expect(validateResiduePath('C:\\Users\\Teste\\AppData\\Local', roots).ok).toBe(false)
    expect(validateResiduePath('C:\\Users\\Teste\\AppData\\Local\\MeuApp\\sub', roots).ok).toBe(
      false
    )
    expect(validateResiduePath('D:\\Fora\\MeuApp', roots).ok).toBe(false)
  })

  it('recusa pastas protegidas, caminhos relativos e segmentos ..', () => {
    expect(validateResiduePath('C:\\Users\\Teste\\AppData\\Local\\Microsoft', roots).ok).toBe(false)
    expect(validateResiduePath('C:\\Users\\Teste\\AppData\\Local\\Temp', roots).ok).toBe(false)
    expect(validateResiduePath('MeuApp', roots).ok).toBe(false)
    expect(validateResiduePath('C:\\Users\\Teste\\AppData\\Local\\..\\Roaming\\X', roots).ok).toBe(
      false
    )
  })
})
