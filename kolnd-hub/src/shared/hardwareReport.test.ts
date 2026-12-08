import { describe, expect, it } from 'vitest'
import {
  HARDWARE_REPORT_NOTICE,
  hardwareReportFileName,
  normalizeHardwareReportFormat,
  redactPersonalData,
  renderHardwareReportTxt,
  serializeHardwareReportJson,
  type HardwareReportData,
  type KnownPersonalData
} from './hardwareReport'

/**
 * Testes do contrato puro do relatório de hardware.
 *
 * A fixture mistura dados legíveis (CPU/GPU/disco/benchmark) com cada item
 * proibido. O TXT e o JSON passam por `redactPersonalData`; o JSON ainda é
 * parseado e varrido recursivamente para provar que nem chave nem valor
 * carregam dado pessoal.
 */

const FORBIDDEN = [
  'DESKTOP-SECRETO',
  'Fulano',
  '192.168.0.42',
  '2001:db8::1',
  'AA:BB:CC:DD:EE:FF',
  'fulano@example.com',
  'C:\\Users\\Fulano\\segredo.txt',
  'tokem-super-secreto-123',
  'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY',
  '123e4567-e89b-12d3-a456-426614174000'
]

const KNOWN: KnownPersonalData = {
  hostname: 'DESKTOP-SECRETO',
  username: 'Fulano',
  paths: ['C:\\Users\\Fulano', 'C:\\Users\\Fulano\\AppData\\Local\\Temp']
}

function fixture(): HardwareReportData {
  return {
    aviso: HARDWARE_REPORT_NOTICE,
    geradoEm: '2026-12-04T12:00:00.000Z',
    hub: { versao: '1.3.3-test' },
    hwDisponivel: true,
    hwMotivo: null,
    cpu: { modelo: 'AMD Ryzen 7 5700X DESKTOP-SECRETO' },
    placaMae: {
      modelo: 'B550M DS3H Fulano',
      bios: null,
      biosMotivo: 'não disponível nesta versão'
    },
    ram: { descricao: '32 GB DDR4 192.168.0.42', instaladaGb: 32, velocidadeMhz: 3200 },
    gpu: {
      modelo: 'NVIDIA RTX 4070 2001:db8::1',
      vendor: 'nvidia',
      vramTotalMb: 12288,
      driverVersion: '31.0.15.3623',
      driverDate: '2024-01-01'
    },
    discos: {
      disponivel: true,
      motivo: null,
      itens: [
        {
          nome: 'SSD Fulano C:\\Users\\Fulano\\segredo.txt',
          tipo: 'nvme',
          saude: 'ok',
          tamanhoBytes: 500_107_862_016,
          desgaste: 2,
          horasLigado: 1234,
          temperaturaC: 38,
          motivos: ['não disponível (requer administrador)'],
          volumes: [{ letra: 'C:', livrePercent: 45 }]
        }
      ]
    },
    benchmark: {
      total: 1,
      ultimas: [
        {
          at: '2026-12-01T10:00:00.000Z',
          single: 620,
          multi: 5200,
          ratio: 8.4,
          cores: 8,
          gpu: { score: 8400 },
          profiles: { games: 910, ia: 860, geral: 885 }
        }
      ]
    },
    saude: {
      windows: {
        status: 'ok',
        stage: 'done',
        at: '2026-12-01T11:00:00.000Z',
        summary:
          'hostname: DESKTOP-SECRETO · token: tokem-super-secreto-123 · MAC AA:BB:CC:DD:EE:FF · product key ABCDE-FGHIJ-KLMNO-PQRST-UVWXY · GUID 123e4567-e89b-12d3-a456-426614174000 · e-mail fulano@example.com'
      }
    }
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

describe('normalizeHardwareReportFormat', () => {
  it('aceita ausência como TXT e só txt/json como formatos válidos', () => {
    expect(normalizeHardwareReportFormat(undefined)).toBe('txt')
    expect(normalizeHardwareReportFormat(null)).toBe('txt')
    expect(normalizeHardwareReportFormat('txt')).toBe('txt')
    expect(normalizeHardwareReportFormat('json')).toBe('json')
    expect(normalizeHardwareReportFormat('pdf')).toBeNull()
    expect(normalizeHardwareReportFormat('')).toBeNull()
    expect(normalizeHardwareReportFormat({ format: 'txt' })).toBeNull()
    expect(normalizeHardwareReportFormat(1)).toBeNull()
  })
})

describe('hardwareReportFileName', () => {
  it('usa a data e nunca o nome do usuário', () => {
    const now = new Date(2026, 11, 4)
    expect(hardwareReportFileName(now, 'txt')).toBe('kolnd-hub-hardware-2026-12-04.txt')
    expect(hardwareReportFileName(now, 'json')).toBe('kolnd-hub-hardware-2026-12-04.json')
    expect(hardwareReportFileName(now, 'txt')).not.toContain('Fulano')
  })
})

describe('redactPersonalData', () => {
  it('remove caminhos, hostname/username, IPs, MAC, e-mail, GUID e product key', () => {
    const data = fixture()
    const txt = redactPersonalData(renderHardwareReportTxt(data), KNOWN)
    const json = redactPersonalData(serializeHardwareReportJson(data), KNOWN)

    for (const forbidden of FORBIDDEN) {
      expect(txt).not.toContain(forbidden)
      expect(json).not.toContain(forbidden)
    }

    // O JSON sanitizado continua parseável e nenhuma chave/valor guarda a fixture.
    const parsed = JSON.parse(json) as unknown
    const strings: string[] = []
    collectStrings(parsed, strings)
    for (const forbidden of FORBIDDEN) {
      expect(strings.some((value) => value.toLowerCase().includes(forbidden.toLowerCase()))).toBe(
        false
      )
    }
  })

  it('mantém o relatório legível (specs, disco e benchmark presentes)', () => {
    const data = fixture()
    const txt = redactPersonalData(renderHardwareReportTxt(data), KNOWN)
    const parsed = JSON.parse(
      redactPersonalData(serializeHardwareReportJson(data), KNOWN)
    ) as HardwareReportData

    expect(txt).toContain('AMD Ryzen 7 5700X')
    expect(txt).toContain('NVIDIA RTX 4070')
    expect(txt).toContain('B550M DS3H')
    expect(txt).toContain('SSD')
    expect(txt).toContain('C: — 45% livre')
    expect(txt).toContain('## Benchmark')
    expect(txt).toContain('Games=910')
    expect(txt).toContain('BIOS: não disponível nesta versão')

    expect(parsed.cpu.modelo).toContain('AMD Ryzen 7 5700X')
    expect(parsed.gpu.modelo).toContain('NVIDIA RTX 4070')
    expect(parsed.discos.itens[0].tipo).toBe('nvme')
    expect(parsed.discos.itens[0].tamanhoBytes).toBe(500_107_862_016)
    expect(parsed.discos.itens[0].volumes).toEqual([{ letra: 'C:', livrePercent: 45 }])
    expect(parsed.benchmark.ultimas[0].single).toBe(620)
    expect(parsed.benchmark.ultimas[0].profiles.games).toBe(910)
  })

  it('coloca o aviso de sanitização no topo do TXT e como primeira chave do JSON', () => {
    const data = fixture()
    const txt = renderHardwareReportTxt(data)
    const json = serializeHardwareReportJson(data)

    const lines = txt.split('\n')
    expect(lines[0]).toContain('Relatório de hardware')
    expect(lines[1]).toContain('Gerado em:')
    expect(txt).toContain(HARDWARE_REPORT_NOTICE)
    expect(txt.indexOf(HARDWARE_REPORT_NOTICE)).toBeLessThan(txt.indexOf('## Resumo do Hub'))

    const parsed = JSON.parse(json) as Record<string, unknown>
    expect(Object.keys(parsed)[0]).toBe('aviso')
    expect(parsed.aviso).toBe(HARDWARE_REPORT_NOTICE)
    expect(json.endsWith('\n')).toBe(true)
  })

  it('só redige IPv4 com octetos válidos e aceita IPv6 comprimido', () => {
    expect(redactPersonalData('ip 10.0.0.1', {})).toBe('ip [ip-redigido]')
    expect(redactPersonalData('versão 999.1.1.1', {})).toBe('versão 999.1.1.1')
    expect(redactPersonalData('ip fe80::1', {})).toBe('ip [ip-redigido]')
    expect(redactPersonalData('hora 12:30:45', {})).toBe('hora 12:30:45')
  })

  it('aceita JSON escapado sem quebrar a string', () => {
    const text = JSON.stringify({ caminho: 'C:\\Users\\Fulano\\AppData\\Local\\Temp\\x.txt' })
    const sanitized = redactPersonalData(text, {})
    expect(sanitized).not.toContain('Fulano')
    expect(() => JSON.parse(sanitized)).not.toThrow()
  })
})
