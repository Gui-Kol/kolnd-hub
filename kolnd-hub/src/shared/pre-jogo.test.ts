import { describe, expect, it } from 'vitest'
import type { DisplayDescriptor, DisplayInfo } from './display'
import {
  buildMonitorItems,
  buildVrrItem,
  evaluateDiskFree,
  evaluateDriverAge,
  evaluateGameMode,
  evaluateHags,
  evaluatePowerScheme,
  evaluateReboot,
  gameDriveFromExePath,
  isPreJogoSettingsKey,
  normalizePreJogoCheckParams,
  parsePowerSchemeGuid,
  parseRegDword,
  PRE_JOGO_DISK_FREE_MIN_PERCENT,
  PRE_JOGO_DRIVER_MAX_AGE_MONTHS,
  PRE_JOGO_POWER_SCHEME_GUIDS
} from './pre-jogo'

function display(overrides: Partial<DisplayDescriptor> = {}): DisplayDescriptor {
  return {
    id: '\\\\.\\DISPLAY1',
    name: 'Monitor 1',
    primary: true,
    width: 1920,
    height: 1080,
    refreshHz: 60,
    resolutions: [{ width: 1920, height: 1080, recommended: true, refreshRates: [165, 120, 60] }],
    scale: null,
    ...overrides
  }
}

function info(displays: DisplayDescriptor[] = [display()]): DisplayInfo {
  return { ok: true, displays }
}

describe('normalizePreJogoCheckParams', () => {
  it('aceita ausência, objeto vazio e parâmetros válidos', () => {
    expect(normalizePreJogoCheckParams(undefined)).toEqual({})
    expect(normalizePreJogoCheckParams({})).toEqual({})
    expect(normalizePreJogoCheckParams({ force: true })).toEqual({ force: true })
    expect(normalizePreJogoCheckParams({ gameId: '  jogo-1  ' })).toEqual({ gameId: 'jogo-1' })
    expect(normalizePreJogoCheckParams({ force: false, gameId: 'jogo-1' })).toEqual({
      force: false,
      gameId: 'jogo-1'
    })
  })

  it('recusa chave extra, tipo errado e valores fora da faixa', () => {
    expect(normalizePreJogoCheckParams({ extra: true })).toBeNull()
    expect(normalizePreJogoCheckParams({ force: 'sim' })).toBeNull()
    expect(normalizePreJogoCheckParams({ gameId: '' })).toBeNull()
    expect(normalizePreJogoCheckParams({ gameId: '   ' })).toBeNull()
    expect(normalizePreJogoCheckParams({ gameId: 42 })).toBeNull()
    expect(normalizePreJogoCheckParams({ gameId: 'x'.repeat(201) })).toBeNull()
  })

  it('recusa null, array e primitivos', () => {
    expect(normalizePreJogoCheckParams(null)).toBeNull()
    expect(normalizePreJogoCheckParams([])).toBeNull()
    expect(normalizePreJogoCheckParams('jogo')).toBeNull()
    expect(normalizePreJogoCheckParams(1)).toBeNull()
  })

  it('aceita gameId exatamente no limite', () => {
    const id = 'x'.repeat(200)
    expect(normalizePreJogoCheckParams({ gameId: id })).toEqual({ gameId: id })
  })
})

describe('isPreJogoSettingsKey', () => {
  it('aceita somente as chaves fixas conhecidas', () => {
    expect(isPreJogoSettingsKey('display')).toBe(true)
    expect(isPreJogoSettingsKey('armazenamento')).toBe(true)
    expect(isPreJogoSettingsKey('ms-settings:display')).toBe(false)
    expect(isPreJogoSettingsKey('DISPLAY')).toBe(false)
    expect(isPreJogoSettingsKey(null)).toBe(false)
  })
})

describe('parsePowerSchemeGuid', () => {
  it('lê só o GUID mesmo com texto localizado', () => {
    const stdout =
      'Esquema de Energia GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)\r\n'
    expect(parsePowerSchemeGuid(stdout)).toBe('381b4222-f694-41f0-9685-ff5bb260df2e')
  })

  it('normaliza para minúsculas e aceita saída sem rótulo', () => {
    expect(parsePowerSchemeGuid('8C5E7FDA-E8BF-4A96-9A85-A6E23A8C635C')).toBe(
      '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
    )
  })

  it('devolve null sem GUID ou com entrada inválida', () => {
    expect(parsePowerSchemeGuid('Power Scheme GUID: (Equilibrado)')).toBeNull()
    expect(parsePowerSchemeGuid('')).toBeNull()
    expect(parsePowerSchemeGuid(null)).toBeNull()
    expect(parsePowerSchemeGuid(42)).toBeNull()
  })
})

describe('parseRegDword', () => {
  const stdout = [
    'HKEY_CURRENT_USER\\Software\\Microsoft\\GameBar',
    '    AutoGameModeEnabled    REG_DWORD    0x1',
    ''
  ].join('\r\n')

  it('interpreta 0x0, 0x1 e 0x2', () => {
    expect(
      parseRegDword('    AutoGameModeEnabled    REG_DWORD    0x0\r\n', 'AutoGameModeEnabled')
    ).toBe(0)
    expect(parseRegDword(stdout, 'AutoGameModeEnabled')).toBe(1)
    expect(parseRegDword('    HwSchMode    REG_DWORD    0x2\r\n', 'HwSchMode')).toBe(2)
  })

  it('aceita decimal e não diferencia maiúsculas do nome do valor', () => {
    expect(
      parseRegDword('    AutoGameModeEnabled    REG_DWORD    1\r\n', 'autogamemodeenabled')
    ).toBe(1)
  })

  it('devolve null quando o valor está ausente ou tem outro tipo', () => {
    expect(parseRegDword(stdout, 'HwSchMode')).toBeNull()
    expect(
      parseRegDword('    AutoGameModeEnabled    REG_SZ    1\r\n', 'AutoGameModeEnabled')
    ).toBeNull()
    expect(parseRegDword('', 'AutoGameModeEnabled')).toBeNull()
    expect(parseRegDword(null, 'AutoGameModeEnabled')).toBeNull()
  })
})

describe('gameDriveFromExePath', () => {
  it('aceita caminhos absolutos com C:\\ e D:/', () => {
    expect(gameDriveFromExePath('C:\\Games\\Jogo\\jogo.exe')).toBe('C:')
    expect(gameDriveFromExePath('D:/Jogos/jogo.exe')).toBe('D:')
    expect(gameDriveFromExePath('C:\\')).toBe('C:')
    expect(gameDriveFromExePath('d:/')).toBe('D:')
  })

  it('rejeita UNC, caminho relativo, C:foo e entradas vazias', () => {
    expect(gameDriveFromExePath('\\\\servidor\\share\\jogo.exe')).toBeNull()
    expect(gameDriveFromExePath('Jogos\\jogo.exe')).toBeNull()
    expect(gameDriveFromExePath('C:jogo.exe')).toBeNull()
    expect(gameDriveFromExePath('C:')).toBeNull()
    expect(gameDriveFromExePath('')).toBeNull()
    expect(gameDriveFromExePath('   ')).toBeNull()
    expect(gameDriveFromExePath(null)).toBeNull()
  })
})

describe('buildMonitorItems', () => {
  it('marca ok quando a taxa atual é a máxima da resolução', () => {
    const items = buildMonitorItems(info([display({ refreshHz: 165 })]))
    expect(items).toHaveLength(1)
    expect(items[0].status).toBe('ok')
    expect(items[0].settings).toBe('display')
    expect(items[0].motivo).toContain('165 Hz')
  })

  it('marca atenção quando há taxa maior disponível', () => {
    const items = buildMonitorItems(info([display({ refreshHz: 60 })]))
    expect(items[0].status).toBe('atencao')
    expect(items[0].motivo).toContain('até 165 Hz')
  })

  it('cria um item por monitor, com status independentes', () => {
    const items = buildMonitorItems(
      info([
        display({ id: '\\\\.\\DISPLAY1', name: 'Principal', refreshHz: 165 }),
        display({
          id: '\\\\.\\DISPLAY2',
          name: 'Secundário',
          primary: false,
          refreshHz: 60,
          resolutions: [{ width: 2560, height: 1440, recommended: true, refreshRates: [144, 60] }],
          width: 2560,
          height: 1440
        })
      ])
    )
    expect(items.map((item) => item.status)).toEqual(['ok', 'atencao'])
    expect(items[0].titulo).toContain('Principal')
    expect(items[1].titulo).toContain('Secundário')
  })

  it('vira desconhecido quando a resolução atual não está na lista', () => {
    const items = buildMonitorItems(info([display({ width: 3840, height: 2160, refreshHz: 60 })]))
    expect(items[0].status).toBe('desconhecido')
    expect(items[0].motivo).toContain('taxa máxima')
  })

  it('vira desconhecido quando o probe falha', () => {
    const items = buildMonitorItems({ ok: false, displays: [], error: 'falha na leitura' })
    expect(items).toHaveLength(1)
    expect(items[0].status).toBe('desconhecido')
    expect(items[0].motivo).toBe('falha na leitura')
  })

  it('vira desconhecido quando não há monitores', () => {
    const items = buildMonitorItems({ ok: true, displays: [] })
    expect(items[0].status).toBe('desconhecido')
  })

  it('ignora taxas NaN/zero e não escreve "até NaN Hz"', () => {
    const nan = buildMonitorItems(
      info([
        display({
          refreshHz: 60,
          resolutions: [
            { width: 1920, height: 1080, recommended: true, refreshRates: [Number.NaN, 0] }
          ]
        })
      ])
    )
    expect(nan[0].status).toBe('desconhecido')
    expect(nan[0].motivo).not.toContain('NaN')

    const empty = buildMonitorItems(
      info([
        display({
          refreshHz: 60,
          resolutions: [{ width: 1920, height: 1080, recommended: true, refreshRates: [] }]
        })
      ])
    )
    expect(empty[0].status).toBe('desconhecido')
    expect(empty[0].motivo).not.toContain('NaN')
  })

  it('compara apenas as taxas válidas quando há mistura', () => {
    const items = buildMonitorItems(
      info([
        display({
          refreshHz: 165,
          resolutions: [
            { width: 1920, height: 1080, recommended: true, refreshRates: [Number.NaN, 165, 60] }
          ]
        })
      ])
    )
    expect(items[0].status).toBe('ok')
    expect(items[0].motivo).toContain('165 Hz')
  })
})

describe('evaluatePowerScheme', () => {
  it('atenção para Equilibrado e ok para Alto desempenho/Ultimate', () => {
    expect(evaluatePowerScheme(PRE_JOGO_POWER_SCHEME_GUIDS.balanced).status).toBe('atencao')
    expect(evaluatePowerScheme(PRE_JOGO_POWER_SCHEME_GUIDS.highPerformance).status).toBe('ok')
    expect(evaluatePowerScheme(PRE_JOGO_POWER_SCHEME_GUIDS.ultimate).status).toBe('ok')
  })

  it('desconhecido para GUID personalizado ou leitura nula', () => {
    expect(evaluatePowerScheme('00000000-0000-0000-0000-000000000000').status).toBe('desconhecido')
    expect(evaluatePowerScheme(null).status).toBe('desconhecido')
  })

  it('compara sem diferenciar maiúsculas', () => {
    expect(evaluatePowerScheme(PRE_JOGO_POWER_SCHEME_GUIDS.balanced.toUpperCase()).status).toBe(
      'atencao'
    )
  })

  it('Economia de energia vira atenção com motivo próprio', () => {
    const item = evaluatePowerScheme(PRE_JOGO_POWER_SCHEME_GUIDS.powerSaver)
    expect(item.status).toBe('atencao')
    expect(item.motivo).toContain('Economia de energia')
  })
})

describe('evaluateGameMode', () => {
  it('1 = ok, 0 = atenção, ausente/inesperado = desconhecido', () => {
    expect(evaluateGameMode(1).status).toBe('ok')
    expect(evaluateGameMode(0).status).toBe('atencao')
    expect(evaluateGameMode(null).status).toBe('desconhecido')
    expect(evaluateGameMode(3).status).toBe('desconhecido')
  })
})

describe('evaluateHags', () => {
  it('2 = ok, 1 = atenção, ausente/inesperado = desconhecido', () => {
    expect(evaluateHags(2).status).toBe('ok')
    expect(evaluateHags(1).status).toBe('atencao')
    expect(evaluateHags(null).status).toBe('desconhecido')
    expect(evaluateHags(0).status).toBe('desconhecido')
  })
})

describe('evaluateDriverAge', () => {
  const now = Date.UTC(2026, 11, 4) // 2026-12-04

  it('12 meses exatos ainda é ok', () => {
    const item = evaluateDriverAge('2025-12-04', now)
    expect(item.status).toBe('ok')
    expect(item.motivo).toContain('12 meses')
  })

  it('13 meses vira atenção', () => {
    expect(evaluateDriverAge('2025-11-04', now).status).toBe('atencao')
  })

  it('data ausente, inválida ou futura vira desconhecido', () => {
    expect(evaluateDriverAge(null, now).status).toBe('desconhecido')
    expect(evaluateDriverAge('2026-02-30', now).status).toBe('desconhecido')
    expect(evaluateDriverAge('data-qualquer', now).status).toBe('desconhecido')
    expect(evaluateDriverAge('2027-01-01', now).status).toBe('desconhecido')
    // Sem tolerância de 24 h: amanhã já é futuro.
    expect(evaluateDriverAge('2026-12-05', now).status).toBe('desconhecido')
  })

  it('a data de hoje não é tratada como futura', () => {
    const item = evaluateDriverAge('2026-12-04', now)
    expect(item.status).toBe('ok')
    expect(item.motivo).toContain('0 meses')
  })

  it('respeita o limite publicado', () => {
    expect(PRE_JOGO_DRIVER_MAX_AGE_MONTHS).toBe(12)
  })
})

describe('evaluateDiskFree', () => {
  const total = 1000 * 1024 * 1024 * 1024

  it('9% vira atenção, 10% e 11% ficam ok', () => {
    expect(
      evaluateDiskFree({ drive: 'C:', freeBytes: total * 0.09, totalBytes: total }).status
    ).toBe('atencao')
    expect(
      evaluateDiskFree({ drive: 'C:', freeBytes: total * 0.1, totalBytes: total }).status
    ).toBe('ok')
    expect(
      evaluateDiskFree({ drive: 'C:', freeBytes: total * 0.11, totalBytes: total }).status
    ).toBe('ok')
    expect(PRE_JOGO_DISK_FREE_MIN_PERCENT).toBe(10)
  })

  it('sem jogo selecionado ou volume ausente vira desconhecido', () => {
    expect(evaluateDiskFree({ drive: null, freeBytes: null, totalBytes: null }).status).toBe(
      'desconhecido'
    )
    const missing = evaluateDiskFree({ drive: 'D:', freeBytes: null, totalBytes: null })
    expect(missing.status).toBe('desconhecido')
    expect(missing.motivo).toContain('D:')
  })

  it('não divide por zero e não aceita números inválidos', () => {
    expect(evaluateDiskFree({ drive: 'C:', freeBytes: 1, totalBytes: 0 }).status).toBe(
      'desconhecido'
    )
    expect(evaluateDiskFree({ drive: 'C:', freeBytes: Number.NaN, totalBytes: total }).status).toBe(
      'desconhecido'
    )
  })

  it('livre maior que o total é leitura incoerente → desconhecido', () => {
    expect(evaluateDiskFree({ drive: 'C:', freeBytes: total + 1, totalBytes: total }).status).toBe(
      'desconhecido'
    )
  })

  it('9,99% não aparece como "10%" e usa vírgula no pt-BR', () => {
    const free = total * 0.0999
    const item = evaluateDiskFree({ drive: 'C:', freeBytes: free, totalBytes: total })
    expect(item.status).toBe('atencao')
    expect(item.motivo).not.toMatch(/\b10%/)
    expect(item.motivo).toContain('9,9%')
    expect(item.motivo).toContain('99,9 GB')
  })
})

describe('evaluateReboot', () => {
  it('qualquer fonte pendente vira atenção', () => {
    expect(
      evaluateReboot({ windowsUpdate: true, servicing: false, pendingRenames: false }).status
    ).toBe('atencao')
    expect(
      evaluateReboot({ windowsUpdate: false, servicing: true, pendingRenames: false }).status
    ).toBe('atencao')
    expect(
      evaluateReboot({ windowsUpdate: false, servicing: false, pendingRenames: true }).status
    ).toBe('atencao')
  })

  it('todas ausentes ficam ok', () => {
    expect(
      evaluateReboot({ windowsUpdate: false, servicing: false, pendingRenames: false }).status
    ).toBe('ok')
  })

  it('erro sem pendência confirmada vira desconhecido', () => {
    expect(
      evaluateReboot({ windowsUpdate: null, servicing: false, pendingRenames: false }).status
    ).toBe('desconhecido')
    expect(
      evaluateReboot({ windowsUpdate: true, servicing: null, pendingRenames: null }).status
    ).toBe('atencao')
  })

  it('campo ausente/undefined nunca vira ok', () => {
    const incomplete = {} as { windowsUpdate: boolean; servicing: boolean; pendingRenames: boolean }
    expect(evaluateReboot(incomplete).status).toBe('desconhecido')
    expect(
      evaluateReboot({
        windowsUpdate: false,
        servicing: undefined as unknown as boolean,
        pendingRenames: false
      }).status
    ).toBe('desconhecido')
  })
})

describe('buildVrrItem', () => {
  it('fica sempre desconhecido nesta versão, com motivo honesto', () => {
    const item = buildVrrItem()
    expect(item.status).toBe('desconhecido')
    expect(item.settings).toBe('graficos')
    expect(item.motivo).toContain('VRR/G-Sync')
  })
})
