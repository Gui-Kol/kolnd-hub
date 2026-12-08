import { describe, expect, it, vi } from 'vitest'
import {
  classifySaudeDisco,
  classifySaudeDiscoTipo,
  normalizeSaudeDiscoLetra,
  normalizeSaudeDiscosData,
  normalizeSaudeDiscosGetParams
} from '../shared/saude-discos'
import {
  buildSaudeDiscosBasicScript,
  buildSaudeDiscosElevatedScript,
  buildSaudeDiscosLauncher,
  checkSaudeDiscosLauncherLength,
  createSaudeDiscosCache,
  encodePowerShellCommand,
  parseSaudeDiscosJson,
  parseSaudeDiscosSnapshot,
  SAUDE_DISCOS_MAX_LAUNCHER_LENGTH,
  SAUDE_DISCOS_SNAPSHOT_MAX_CHARS
} from './saude-discos'

vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

const SNAPSHOT = {
  physical: [
    {
      DeviceId: '0',
      FriendlyName: 'Samsung SSD 990',
      MediaType: 'SSD',
      BusType: 'NVMe',
      HealthStatus: 'Healthy',
      OperationalStatus: 'OK',
      Size: 1_000_000_000_000
    },
    {
      DeviceId: '1',
      FriendlyName: 'HDD Backup',
      MediaType: 'HDD',
      BusType: 'SATA',
      HealthStatus: 'Warning',
      OperationalStatus: 'Predictive Failure',
      Size: 2_000_000_000_000
    }
  ],
  disks: [
    {
      Number: 0,
      FriendlyName: 'Samsung',
      HealthStatus: 'Healthy',
      OperationalStatus: 'OK',
      Size: 1_000_000_000_000,
      DriveLetters: ['C']
    },
    {
      Number: 1,
      FriendlyName: 'Backup',
      HealthStatus: 'Warning',
      OperationalStatus: 'Predictive Failure',
      Size: 2_000_000_000_000,
      DriveLetters: ['D']
    }
  ],
  volumes: [
    {
      DriveLetter: 'C',
      FileSystemLabel: 'Sistema',
      FileSystem: 'NTFS',
      Size: 1000,
      SizeRemaining: 250,
      DriveType: 'Fixed'
    },
    {
      DriveLetter: 'D',
      FileSystemLabel: 'Dados',
      FileSystem: 'NTFS',
      Size: 2000,
      SizeRemaining: 500,
      DriveType: 'Fixed'
    },
    {
      DriveLetter: null,
      FileSystemLabel: 'Sem letra',
      FileSystem: 'NTFS',
      Size: 500,
      SizeRemaining: 100,
      DriveType: 'Fixed'
    }
  ],
  reliability: [
    {
      DeviceId: '0',
      Wear: 3,
      PowerOnHours: 1234.4,
      Temperature: 38,
      ReadErrorsTotal: 0,
      WriteErrorsTotal: 2
    },
    {
      DeviceId: '1',
      Wear: null,
      PowerOnHours: 999,
      Temperature: 'não numérico',
      ReadErrorsTotal: 1,
      WriteErrorsTotal: 0
    }
  ]
}

describe('saude-discos — classificação de tipo e saúde', () => {
  it('prioriza NVMe no BusType, mas reconhece SSD/HDD pelo MediaType', () => {
    expect(classifySaudeDiscoTipo('SSD', 'NVMe').tipo).toBe('nvme')
    expect(classifySaudeDiscoTipo('Unspecified', 'NVMe').tipo).toBe('nvme')
    expect(classifySaudeDiscoTipo('SSD', 'SATA').tipo).toBe('ssd')
    expect(classifySaudeDiscoTipo('HDD', 'SATA').tipo).toBe('hdd')
  })

  it('devolve desconhecido com motivo quando o driver não informa o tipo', () => {
    expect(classifySaudeDiscoTipo('Unspecified', 'Unknown')).toEqual({
      tipo: 'desconhecido',
      motivo: 'tipo de mídia não informado pelo driver'
    })
    expect(classifySaudeDiscoTipo(undefined, undefined).tipo).toBe('desconhecido')
  })

  it('mapeia HealthStatus/OperationalStatus sem inventar saúde', () => {
    expect(classifySaudeDisco('Healthy', 'OK').nivel).toBe('ok')
    expect(classifySaudeDisco('Warning', 'Predictive Failure').nivel).toBe('atencao')
    expect(classifySaudeDisco('Unhealthy', 'Error').nivel).toBe('critico')
    expect(classifySaudeDisco('Unknown', 'Unknown')).toMatchObject({
      nivel: 'desconhecido',
      motivo: 'saúde não informada pelo driver'
    })
    expect(classifySaudeDisco(null, null).nivel).toBe('desconhecido')
  })

  it('aceita OperationalStatus como lista e monta o detalhe', () => {
    expect(classifySaudeDisco('Healthy', ['OK', 'In Service'])).toMatchObject({
      nivel: 'ok',
      detalhe: 'Healthy · OK, In Service'
    })
  })
})

describe('saude-discos — normalização de volumes', () => {
  it('normaliza letra e calcula o percentual livre', () => {
    expect(normalizeSaudeDiscoLetra('c')).toBe('C:')
    expect(normalizeSaudeDiscoLetra('D:')).toBe('D:')
    expect(normalizeSaudeDiscoLetra('')).toBeNull()
    expect(normalizeSaudeDiscoLetra('CC')).toBeNull()
  })

  it('associa volumes ao disco pela letra e não descarta o volume sem letra', () => {
    const result = normalizeSaudeDiscosData(SNAPSHOT, { source: 'admin' })
    expect(result.disks).toHaveLength(2)
    expect(result.disks[0].volumes).toHaveLength(1)
    expect(result.disks[0].volumes[0]).toMatchObject({
      letra: 'C:',
      rotulo: 'Sistema',
      sistemaArquivos: 'NTFS',
      tamanhoBytes: { valor: 1000 },
      livreBytes: { valor: 250 },
      livrePercent: { valor: 25 }
    })
    expect(result.volumesSemDisco).toHaveLength(1)
    expect(result.volumesSemDisco?.[0].letra).toBeNull()
    expect(result.volumesSemDisco?.[0].livrePercent.valor).toBe(20)
  })
})

describe('saude-discos — leitura básica (sem UAC)', () => {
  const result = normalizeSaudeDiscosData(SNAPSHOT, { source: 'basic' })

  it('mostra tipo, saúde e tamanho mesmo sem administrador', () => {
    expect(result.disks[0]).toMatchObject({
      id: '0',
      nome: 'Samsung SSD 990',
      tipo: 'nvme',
      saude: 'ok',
      tamanhoBytes: { valor: 1_000_000_000_000 }
    })
    expect(result.disks[1].tipo).toBe('hdd')
    expect(result.disks[1].saude).toBe('atencao')
  })

  it('marca os contadores SMART como "requer administrador"', () => {
    for (const field of [
      result.disks[0].desgaste,
      result.disks[0].horasLigado,
      result.disks[0].temperaturaC,
      result.disks[0].errosLeitura,
      result.disks[0].errosEscrita
    ]) {
      expect(field).toEqual({ valor: null, motivo: 'requer administrador' })
    }
  })
})

describe('saude-discos — leitura elevada (contadores SMART)', () => {
  const result = normalizeSaudeDiscosData(SNAPSHOT, { source: 'admin' })

  it('mapeia desgaste, horas, temperatura e erros por DeviceId', () => {
    expect(result.disks[0].desgaste).toEqual({ valor: 3 })
    expect(result.disks[0].horasLigado).toEqual({ valor: 1234 })
    expect(result.disks[0].temperaturaC).toEqual({ valor: 38 })
    expect(result.disks[0].errosLeitura).toEqual({ valor: 0 })
    expect(result.disks[0].errosEscrita).toEqual({ valor: 2 })
  })

  it('campo ausente/ inválido vira "—" com motivo, sem inventar número', () => {
    expect(result.disks[1].desgaste).toEqual({
      valor: null,
      motivo: 'o driver não expõe desgaste'
    })
    expect(result.disks[1].temperaturaC).toEqual({
      valor: null,
      motivo: 'o driver não expõe temperatura'
    })
    expect(result.disks[1].horasLigado).toEqual({ valor: 999 })
  })

  it('sem contador de confiabilidade, o motivo é explícito', () => {
    const fallback = normalizeSaudeDiscosData(
      { physical: [{ DeviceId: '0', FriendlyName: 'Disco', Size: 10 }] },
      { source: 'admin' }
    )
    expect(fallback.disks[0].desgaste).toEqual({
      valor: null,
      motivo: 'contador de confiabilidade indisponível'
    })
  })

  it('Get-Disk sem Get-PhysicalDisk continua honesto', () => {
    const fallback = normalizeSaudeDiscosData(
      {
        disks: [
          {
            Number: 0,
            FriendlyName: 'Disco lógico',
            HealthStatus: 'Healthy',
            OperationalStatus: 'OK',
            Size: 100,
            DriveLetters: ['C']
          }
        ],
        volumes: [{ DriveLetter: 'C', Size: 100, SizeRemaining: 40 }]
      },
      { source: 'admin' }
    )
    expect(fallback.disks[0]).toMatchObject({
      id: '0',
      nome: 'Disco lógico',
      tipo: 'desconhecido',
      saude: 'ok',
      tipoMotivo: 'tipo de mídia não informado pelo driver'
    })
    expect(fallback.disks[0].volumes[0].livrePercent).toEqual({ valor: 40 })
  })

  it('não transforma texto inválido em tamanho', () => {
    const weird = normalizeSaudeDiscosData(
      { physical: [{ DeviceId: 0, FriendlyName: 'X', Size: 'muito grande' }] },
      { source: 'basic' }
    )
    expect(weird.disks[0].tamanhoBytes).toEqual({
      valor: null,
      motivo: 'tamanho não informado pelo driver'
    })
    expect(weird.disks[0].id).toBe('0')
  })
})

describe('saude-discos — horas ligado e fonte alternativa (NVMe SMART)', () => {
  function horas(reliability: Record<string, unknown>) {
    return normalizeSaudeDiscosData(
      {
        physical: [
          {
            DeviceId: '0',
            FriendlyName: 'NVMe',
            MediaType: 'SSD',
            BusType: 'NVMe',
            HealthStatus: 'Healthy',
            OperationalStatus: 'OK',
            Size: 100
          }
        ],
        reliability: [{ DeviceId: '0', ...reliability }]
      },
      { source: 'admin' }
    ).disks[0].horasLigado
  }

  it('usa o log SMART do NVMe quando o contador de confiabilidade devolve 0', () => {
    expect(horas({ Wear: 2, Temperature: 38, PowerOnHours: 0, PowerOnHoursAlt: 4321 })).toEqual({
      valor: 4321
    })
  })

  it('aceita o alternativo mesmo sem o contador de confiabilidade', () => {
    expect(horas({ PowerOnHoursAlt: '777' })).toEqual({ valor: 777 })
  })

  it('0 suspeito (desgaste/temperatura presentes) vira "não disponível"', () => {
    expect(horas({ Wear: 4, Temperature: 40, PowerOnHours: 0, PowerOnHoursAlt: 0 })).toEqual({
      valor: null,
      motivo: 'horas ligado vieram 0, mas há desgaste/temperatura'
    })
    expect(horas({ Wear: 4, PowerOnHours: 0 })).toEqual({
      valor: null,
      motivo: 'horas ligado vieram 0, mas há desgaste/temperatura'
    })
  })

  it('0 legítimo sem outros contadores de uso é aceito', () => {
    expect(horas({ PowerOnHours: 0, PowerOnHoursAlt: 0 })).toEqual({ valor: 0 })
  })

  it('todas as fontes ausentes continuam "não disponível"', () => {
    expect(horas({ Wear: 1 })).toEqual({
      valor: null,
      motivo: 'o driver não expõe horas ligado'
    })
  })
})

describe('saude-discos — cache em memória', () => {
  it('respeita o TTL injetável e limpa ao expirar', () => {
    let now = 1000
    const cache = createSaudeDiscosCache(60_000, () => now)
    const snapshot = { supported: true, at: null, source: 'basic' as const, disks: [] }

    expect(cache.get()).toBeNull()
    cache.set(snapshot)
    expect(cache.get()).toBe(snapshot)

    now += 59_999
    expect(cache.get()).toBe(snapshot)

    now += 1
    expect(cache.get()).toBeNull()
  })

  it('clear() descarta o valor antes do TTL', () => {
    const cache = createSaudeDiscosCache(60_000, () => 0)
    const snapshot = { supported: true, at: null, source: 'admin' as const, disks: [] }
    cache.set(snapshot)
    cache.clear()
    expect(cache.get()).toBeNull()
  })
})

describe('saude-discos — snapshot elevado e runId', () => {
  const base = {
    runId: 'run-abc',
    at: '2026-12-03T12:00:00.000Z',
    physical: [],
    disks: [],
    volumes: [],
    reliability: []
  }

  it('aceita apenas o runId gerado por esta execução', () => {
    expect(parseSaudeDiscosSnapshot(JSON.stringify(base), 'run-abc')?.runId).toBe('run-abc')
    expect(parseSaudeDiscosSnapshot(JSON.stringify(base), 'run-outro')).toBeNull()
  })

  it('rejeita snapshot sem runId, com data inválida ou JSON quebrado', () => {
    expect(parseSaudeDiscosSnapshot(JSON.stringify({ ...base, runId: '' }), 'run-abc')).toBeNull()
    expect(parseSaudeDiscosSnapshot(JSON.stringify({ ...base, at: 'ontem' }), 'run-abc')).toBeNull()
    expect(parseSaudeDiscosSnapshot('{', 'run-abc')).toBeNull()
    expect(parseSaudeDiscosSnapshot('[]', 'run-abc')).toBeNull()
    expect(parseSaudeDiscosSnapshot('', 'run-abc')).toBeNull()
  })

  it('recusa snapshot acima do teto antes do JSON.parse', () => {
    expect(
      parseSaudeDiscosSnapshot('x'.repeat(SAUDE_DISCOS_SNAPSHOT_MAX_CHARS + 1), 'run-abc')
    ).toBe(null)
  })

  it('parse do JSON básico também é tolerante', () => {
    expect(parseSaudeDiscosJson('{"physical":[]}')).toEqual({ physical: [] })
    expect(parseSaudeDiscosJson('nada')).toBeNull()
  })

  it('o parser do snapshot aceita o campo alternativo de horas ligado', () => {
    const text = JSON.stringify({
      runId: 'run-alt',
      at: '2026-12-05T12:00:00.000Z',
      physical: [{ DeviceId: '0', FriendlyName: 'NVMe', Size: 100 }],
      reliability: [{ DeviceId: '0', PowerOnHours: 0, PowerOnHoursAlt: 9876 }]
    })
    const parsed = parseSaudeDiscosSnapshot(text, 'run-alt')
    expect(parsed).not.toBeNull()
    const normalized = normalizeSaudeDiscosData(parsed?.data, { source: 'admin' })
    expect(normalized.disks[0].horasLigado).toEqual({ valor: 9876 })
  })
})

describe('saude-discos — parâmetros do IPC', () => {
  it('aceita ausência, objeto vazio e elevated booleano', () => {
    expect(normalizeSaudeDiscosGetParams(undefined)).toEqual({})
    expect(normalizeSaudeDiscosGetParams({})).toEqual({})
    expect(normalizeSaudeDiscosGetParams({ elevated: true })).toEqual({ elevated: true })
    expect(normalizeSaudeDiscosGetParams({ elevated: false })).toEqual({ elevated: false })
  })

  it('recusa chave extra, tipo errado e payload não-objeto', () => {
    expect(normalizeSaudeDiscosGetParams({ elevated: 'sim' })).toBeNull()
    expect(normalizeSaudeDiscosGetParams({ elevated: true, extra: 1 })).toBeNull()
    expect(normalizeSaudeDiscosGetParams([])).toBeNull()
    expect(normalizeSaudeDiscosGetParams(null)).toBeNull()
    expect(normalizeSaudeDiscosGetParams('elevated')).toBeNull()
  })
})

describe('saude-discos — scripts e launcher', () => {
  it('o script básico não inclui o contador de confiabilidade', () => {
    const script = buildSaudeDiscosBasicScript()
    expect(script).toContain('Get-PhysicalDisk')
    expect(script).toContain('Get-Disk')
    expect(script).toContain('Get-Volume')
    expect(script).toContain('Get-Partition')
    expect(script).not.toContain('Get-StorageReliabilityCounter')
    expect(script).toContain('ConvertTo-Json')
  })

  it('serializa enums como texto (ConvertTo-Json não vira número)', () => {
    const script = buildSaudeDiscosBasicScript()
    expect(script).toContain('MediaType = [string]')
    expect(script).toContain('HealthStatus = [string]')
    expect(script).toContain('OperationalStatus = [string]')
  })

  it('o script elevado grava snapshot atômico com ACL e runId', () => {
    const script = buildSaudeDiscosElevatedScript({
      runId: 'run-123',
      snapshotFile: 'C:\\ProgramData\\Kolnd Hub\\saude-discos\\snapshot.json'
    })
    expect(script).toContain('Get-StorageReliabilityCounter')
    expect(script).toContain('PowerOnHours')
    expect(script).toContain('PowerOnHoursAlt')
    expect(script).toContain('NvmeSmart')
    expect(script).toContain('PhysicalDrive')
    expect(script).toContain('Add-Type')
    expect(script).toContain('ReadErrorsTotal')
    expect(script).toContain('WriteErrorsTotal')
    expect(script).toContain('run-123')
    expect(script).toContain('S-1-5-32-545')
    expect(script).toContain('UTF8Encoding($false)')
    expect(script).toContain('Move-Item')
  })

  it('codifica o script em UTF-16LE/base64', () => {
    const encoded = encodePowerShellCommand('Olá')
    expect(encoded).toBe(Buffer.from('Olá', 'utf16le').toString('base64'))
  })

  it('bloqueia launcher acima do teto da linha de comando', () => {
    expect(checkSaudeDiscosLauncherLength('curto')).toBeNull()
    expect(
      checkSaudeDiscosLauncherLength('x'.repeat(SAUDE_DISCOS_MAX_LAUNCHER_LENGTH + 1))
    ).toContain('longo demais')
  })

  it('o launcher pede UAC uma única vez e traduz o cancelamento (1223)', () => {
    const launcher = buildSaudeDiscosLauncher('QUJD')
    expect(launcher).toContain('Start-Process powershell.exe -Verb RunAs')
    expect(launcher).toContain('1223')
    expect(launcher).toContain('QUJD')
  })

  it('o launcher real do script elevado cabe no limite da linha de comando', () => {
    const inner = buildSaudeDiscosElevatedScript({
      runId: 'run-123',
      snapshotFile: 'C:\\ProgramData\\Kolnd Hub\\saude-discos\\snapshot.json'
    })
    expect(
      checkSaudeDiscosLauncherLength(buildSaudeDiscosLauncher(encodePowerShellCommand(inner)))
    ).toBeNull()
  })
})
