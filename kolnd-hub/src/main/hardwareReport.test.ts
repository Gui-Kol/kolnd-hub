import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GpuBenchmarkResult } from '../shared/benchmarkGpu'
import { HARDWARE_REPORT_NOTICE, type HardwareReportData } from '../shared/hardwareReport'
import type { HwSnapshot } from '../shared/hwmon'
import type { SaudeDisco, SaudeDiscosSnapshot } from '../shared/saude-discos'

/**
 * Testes do coletor do main e da composição das duas camadas de redação.
 *
 * Todo o hardware é simulado (nunca toca o PC real). A fixture injeta cada item
 * proibido em campos de texto que o relatório mostra — nome de disco, modelo de
 * GPU/CPU/placa, `summary` da saúde e `model` do benchmark — e prova que nada
 * aparece no TXT nem no JSON parseado.
 */

const mocks = vi.hoisted(() => ({
  collectHwSnapshot: vi.fn(),
  getSaudeDiscos: vi.fn(),
  getBenchmarkHistory: vi.fn(),
  getSaudeWindowsLastResult: vi.fn(),
  getVersion: vi.fn(() => '1.3.3-test')
}))

vi.mock('electron', () => ({ app: { getVersion: mocks.getVersion } }))
vi.mock('./hwmon', () => ({ collectHwSnapshot: mocks.collectHwSnapshot }))
vi.mock('./saude-discos', () => ({ getSaudeDiscos: mocks.getSaudeDiscos }))
vi.mock('./store', () => ({
  getBenchmarkHistory: mocks.getBenchmarkHistory,
  getSaudeWindowsLastResult: mocks.getSaudeWindowsLastResult,
  // Imports do `./diagnostic` (redactSecrets) — nunca chamados neste teste.
  getConfigSnapshot: vi.fn(),
  getLaunchKloudOnStart: vi.fn(),
  getStoredGames: vi.fn()
}))
vi.mock('./kloudGames', () => ({
  getKloudGamesInstallLogPath: () => '',
  getKloudGamesUninstallLogPath: () => ''
}))
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  return {
    ...actual,
    hostname: () => 'PC-FICTICIO',
    userInfo: () => ({ ...actual.userInfo(), username: 'Fulano' })
  }
})

import { buildHardwareReport, collectHardwareReportData } from './hardwareReport'

const FORBIDDEN = [
  'PC-FICTICIO',
  'Fulano',
  'Backup do João',
  'João',
  '192.168.0.42',
  '2001:db8::1',
  'AA:BB:CC:DD:EE:FF',
  'fulano@example.com',
  'C:\\Users\\Fulano\\segredo.txt',
  'tokem-super-secreto-123',
  'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY',
  '123e4567-e89b-12d3-a456-426614174000'
]

function makeSnapshot(): HwSnapshot {
  return {
    power: {
      cpuW: null,
      gpuW: null,
      totalMeasuredW: null,
      cpuEstimatedW: null,
      platformEstimatedW: null,
      totalEstimatedW: null
    },
    cpu: { model: 'Fallback CPU', usagePercent: null, clockMhz: null, tempC: null, watts: null },
    ram: {
      installedGb: 32,
      speedMhz: 3200,
      voltageV: null,
      usedGb: 8,
      usedPercent: 25
    },
    gpu: {
      model: 'Fallback GPU',
      vendor: 'nvidia',
      driverVersion: '31.0.15.3623',
      driverDate: '2024-01-01',
      usagePercent: null,
      coreClockMhz: null,
      memClockMhz: null,
      vramUsedMb: null,
      vramTotalMb: 12288,
      sharedMb: null,
      tempC: null,
      fanPercent: null,
      fanRpm: null,
      watts: null,
      powerLimitW: null
    },
    specs: {
      cpu: 'AMD Ryzen 7 5700X PC-FICTICIO',
      gpu: 'NVIDIA RTX 4070 2001:db8::1',
      ram: '32 GB DDR4 192.168.0.42',
      board: 'B550M DS3H Fulano'
    },
    sources: {
      driver: 'absent',
      cpu: 'unavailable',
      gpu: 'unavailable',
      platform: 'estimated',
      cpuTemp: 'unavailable',
      gpuUsage: 'unavailable',
      gpuTemp: 'unavailable'
    },
    capturedAt: '2026-12-04T12:00:00.000Z'
  }
}

function gpuResult(score: number): GpuBenchmarkResult {
  return {
    supported: true,
    renderer: 'RTX 4070',
    vendor: 'nvidia',
    metrics: { fillPixelsPerMs: 1, texelsPerMs: 1, trianglesPerMs: 1, drawCallsPerMs: 1 },
    score,
    samples: 3,
    durationMs: 1000
  }
}

function disk(overrides: Partial<SaudeDisco> = {}): SaudeDisco {
  return {
    id: 'disk-0-secret',
    nome: 'SSD Fulano C:\\Users\\Fulano\\segredo.txt',
    tipo: 'nvme',
    saude: 'ok',
    saudeDetalhe: 'OK',
    tamanhoBytes: { valor: 500_107_862_016 },
    desgaste: { valor: null, motivo: 'requer administrador' },
    horasLigado: { valor: null, motivo: 'requer administrador' },
    temperaturaC: { valor: null, motivo: 'requer administrador' },
    errosLeitura: { valor: null, motivo: 'requer administrador' },
    errosEscrita: { valor: null, motivo: 'requer administrador' },
    volumes: [
      {
        letra: 'C:',
        rotulo: 'Backup do João',
        sistemaArquivos: 'NTFS',
        tamanhoBytes: { valor: 100 },
        livreBytes: { valor: 45 },
        livrePercent: { valor: 45 },
        tipoUnidade: 'Fixed'
      }
    ],
    ...overrides
  }
}

function diskSnapshot(overrides: Partial<SaudeDiscosSnapshot> = {}): SaudeDiscosSnapshot {
  return {
    supported: true,
    at: '2026-12-04T12:00:00.000Z',
    source: 'basic',
    disks: [disk()],
    ...overrides
  }
}

function benchmarkEntry(overrides: Record<string, unknown> = {}): {
  id: string
  at: string
  single: number
  multi: number
  ratio: number
  cores: number
  model: string
  tests: Array<{ id: string; label: string; single: number; multi: number }>
  gpu: GpuBenchmarkResult
  profiles?: { games: number; ia: number; geral: number; components: never; missing: never[] }
} {
  return {
    id: 'bench-1',
    at: '2026-12-01T10:00:00.000Z',
    single: 620,
    multi: 5200,
    ratio: 8.4,
    cores: 8,
    model: 'AMD Ryzen 7 5700X PC-FICTICIO',
    tests: [
      { id: 'memory', label: 'Memória', single: 1, multi: 1200 },
      { id: 'aes', label: 'AES', single: 1, multi: 1000 }
    ],
    gpu: gpuResult(8400),
    ...overrides
  }
}

function collectStrings(value: unknown, output: string[]): void {
  if (typeof value === 'string') {
    output.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output)
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      output.push(key)
      collectStrings(item, output)
    }
  }
}

function expectNoForbidden(text: string, forbidden: string[]): void {
  for (const item of forbidden) {
    expect(text.toLowerCase()).not.toContain(item.toLowerCase())
  }
}

const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getVersion.mockReturnValue('1.3.3-test')
  mocks.collectHwSnapshot.mockResolvedValue(makeSnapshot())
  mocks.getSaudeDiscos.mockResolvedValue(diskSnapshot())
  mocks.getBenchmarkHistory.mockReturnValue([benchmarkEntry()])
  mocks.getSaudeWindowsLastResult.mockReturnValue({
    status: 'ok',
    stage: 'done',
    at: '2026-12-01T11:00:00.000Z',
    summary:
      'hostname: PC-FICTICIO · Authorization: Bearer tokem-super-secreto-123 · MAC AA:BB:CC:DD:EE:FF · product key ABCDE-FGHIJ-KLMNO-PQRST-UVWXY · GUID 123e4567-e89b-12d3-a456-426614174000 · e-mail fulano@example.com'
  })

  for (const key of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP']) {
    savedEnv[key] = process.env[key]
  }
  process.env.USERPROFILE = 'C:\\Users\\Fulano'
  process.env.APPDATA = 'C:\\Users\\Fulano\\AppData\\Roaming'
  process.env.LOCALAPPDATA = 'C:\\Users\\Fulano\\AppData\\Local'
  process.env.TEMP = 'C:\\Users\\Fulano\\AppData\\Local\\Temp'
})

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('collectHardwareReportData', () => {
  it('monta a whitelist com specs, discos, benchmark e saúde', async () => {
    const data = await collectHardwareReportData(50)

    expect(data.aviso).toBe(HARDWARE_REPORT_NOTICE)
    expect(data.geradoEm).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(data.hub.versao).toBe('1.3.3-test')
    expect(data.hwDisponivel).toBe(true)
    expect(data.hwMotivo).toBeNull()
    expect(data.cpu.modelo).toBe('AMD Ryzen 7 5700X PC-FICTICIO')
    expect(data.placaMae.modelo).toBe('B550M DS3H Fulano')
    expect(data.placaMae.bios).toBeNull()
    expect(data.placaMae.biosMotivo).toBe('não disponível nesta versão')
    expect(data.ram.instaladaGb).toBe(32)
    expect(data.ram.velocidadeMhz).toBe(3200)
    expect(data.gpu.vramTotalMb).toBe(12288)
    expect(data.gpu.driverVersion).toBe('31.0.15.3623')

    expect(data.discos.disponivel).toBe(true)
    expect(data.discos.itens).toHaveLength(1)
    expect(data.discos.itens[0].tipo).toBe('nvme')
    expect(data.discos.itens[0].tamanhoBytes).toBe(500_107_862_016)
    expect(data.discos.itens[0].desgaste).toBeNull()
    expect(data.discos.itens[0].motivos).toContain('não disponível (requer administrador)')
    expect(data.discos.itens[0].volumes[0]).toEqual({
      letra: 'C:',
      livrePercent: 45
    })

    expect(data.benchmark.total).toBe(1)
    expect(data.benchmark.ultimas[0].single).toBe(620)
    expect(data.benchmark.ultimas[0].gpu).toEqual({ score: 8400 })
    expect(data.benchmark.ultimas[0].profiles.games).toBeGreaterThan(0)
    expect(data.saude.windows?.status).toBe('ok')
  })

  it('não exporta o rótulo do volume e mantém letra/percentual legíveis', async () => {
    const data = await collectHardwareReportData(50)

    // O rótulo "Backup do João" existe na fonte (SaudeDisco), mas não no
    // contrato exportado: nem a chave, nem o valor, nem o nome do usuário.
    expect(data.discos.itens[0].volumes[0]).toEqual({ letra: 'C:', livrePercent: 45 })
    expect(data.discos.itens[0].volumes[0]).not.toHaveProperty('rotulo')

    const txt = buildHardwareReport('txt', data)
    const json = buildHardwareReport('json', data)
    expect(txt).not.toContain('Backup do João')
    expect(txt).not.toContain('João')
    expect(json).not.toContain('Backup do João')
    expect(json).not.toContain('João')

    // O restante do disco continua legível.
    expect(txt).toContain('SSD')
    expect(txt).toContain('C: — 45% livre')
    const parsed = JSON.parse(json) as HardwareReportData
    expect(parsed.discos.itens[0].volumes).toEqual([{ letra: 'C:', livrePercent: 45 }])
    expect(parsed.discos.itens[0].tipo).toBe('nvme')
  })

  it('não inclui DeviceId do disco nem o modelo do benchmark (fora da whitelist)', async () => {
    const data = await collectHardwareReportData(50)
    const serialized = JSON.stringify(data)
    expect(serialized).not.toContain('disk-0-secret')
    expect(serialized).not.toContain('"model"')
    expect(serialized).not.toContain('Fallback CPU')
  })

  it('usa o fallback do cpu.model quando specs.cpu falta', async () => {
    const snapshot = makeSnapshot()
    snapshot.specs.cpu = null
    snapshot.cpu.model = 'Fallback CPU 9990X'
    mocks.collectHwSnapshot.mockResolvedValue(snapshot)

    const data = await collectHardwareReportData(50)
    expect(data.cpu.modelo).toBe('Fallback CPU 9990X')
  })

  it('falha do monitor vira seção indisponível, sem derrubar o relatório', async () => {
    mocks.collectHwSnapshot.mockRejectedValue(new Error('falhou'))
    const data = await collectHardwareReportData(50)

    expect(data.hwDisponivel).toBe(false)
    expect(data.hwMotivo).toBe('indisponível')
    expect(data.cpu.modelo).toBeNull()
    expect(data.gpu.modelo).toBeNull()
    expect(data.placaMae.bios).toBeNull()
    expect(data.placaMae.biosMotivo).toBe('não disponível nesta versão')
    expect(data.discos.disponivel).toBe(true)
  })

  it('timeout do monitor vira "tempo esgotado"', async () => {
    mocks.collectHwSnapshot.mockReturnValue(new Promise(() => undefined))
    const data = await collectHardwareReportData(20)

    expect(data.hwDisponivel).toBe(false)
    expect(data.hwMotivo).toBe('tempo esgotado')
  })

  it('timeout da saúde dos discos vira seção indisponível', async () => {
    mocks.getSaudeDiscos.mockReturnValue(new Promise(() => undefined))
    const data = await collectHardwareReportData(20)

    expect(data.discos.disponivel).toBe(false)
    expect(data.discos.motivo).toBe('não disponível (tempo esgotado)')
    expect(data.discos.itens).toEqual([])
  })

  it('calcula perfis quando a execução antiga não tem profiles', async () => {
    mocks.getBenchmarkHistory.mockReturnValue([benchmarkEntry()])
    const data = await collectHardwareReportData(50)

    expect(data.benchmark.ultimas[0].profiles.games).toBeGreaterThan(0)
    expect(data.benchmark.ultimas[0].profiles.ia).toBeGreaterThan(0)
    expect(data.benchmark.ultimas[0].profiles.geral).toBeGreaterThan(0)
  })

  it('reaproveita profiles persistidos e limita a 5 execuções', async () => {
    const entries = Array.from({ length: 7 }, (_, index) =>
      benchmarkEntry({
        id: `bench-${index}`,
        profiles: {
          games: 900 - index,
          ia: 800 - index,
          geral: 850 - index,
          components: {} as never,
          missing: []
        }
      })
    )
    mocks.getBenchmarkHistory.mockReturnValue(entries)

    const data = await collectHardwareReportData(50)
    expect(data.benchmark.total).toBe(7)
    expect(data.benchmark.ultimas).toHaveLength(5)
    expect(data.benchmark.ultimas[0].profiles.games).toBe(900)
  })

  it('sem resultado da saúde do Windows devolve null', async () => {
    mocks.getSaudeWindowsLastResult.mockReturnValue(null)
    const data = await collectHardwareReportData(50)
    expect(data.saude.windows).toBeNull()
  })
})

describe('buildHardwareReport — duas camadas', () => {
  it('remove todos os dados proibidos do TXT e do JSON e mantém o relatório legível', async () => {
    const data = await collectHardwareReportData(50)
    const txt = buildHardwareReport('txt', data)
    const json = buildHardwareReport('json', data)

    expectNoForbidden(txt, FORBIDDEN)
    expectNoForbidden(json, FORBIDDEN)

    // JSON ainda é válido e nem chave nem valor carrega a fixture.
    const parsed = JSON.parse(json) as unknown
    const strings: string[] = []
    collectStrings(parsed, strings)
    expectNoForbidden(strings.join('\n'), FORBIDDEN)

    // Conteúdo útil permanece.
    expect(txt).toContain('AMD Ryzen 7 5700X')
    expect(txt).toContain('NVIDIA RTX 4070')
    expect(txt).toContain('B550M DS3H')
    expect(txt).toContain('SSD')
    expect(txt).toContain('## Benchmark')
    expect(txt).toContain(HARDWARE_REPORT_NOTICE)

    const report = JSON.parse(json) as HardwareReportData
    expect(report.cpu.modelo).toContain('AMD Ryzen 7 5700X')
    expect(report.gpu.modelo).toContain('NVIDIA RTX 4070')
    expect(report.discos.itens[0].tipo).toBe('nvme')
    expect(report.discos.itens[0].tamanhoBytes).toBe(500_107_862_016)
    expect(report.benchmark.ultimas[0].single).toBe(620)
    expect(report.saude.windows?.status).toBe('ok')
  })

  it('declara BIOS indisponível em vez de inventar', async () => {
    const data = await collectHardwareReportData(50)
    const txt = buildHardwareReport('txt', data)
    const json = JSON.parse(buildHardwareReport('json', data)) as HardwareReportData

    expect(txt).toContain('BIOS: não disponível nesta versão')
    expect(json.placaMae.bios).toBeNull()
    expect(json.placaMae.biosMotivo).toBe('não disponível nesta versão')
  })
})
