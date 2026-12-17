import { describe, expect, it } from 'vitest'
import {
  buildSpeedTestUrl,
  calcularJanelaMedida,
  calcularMbps,
  calcularPercentual,
  formatarBytes,
  formatarMbps,
  isSpeedTestPhase,
  normalizeSpeedTestProgress,
  normalizeSpeedTestResult,
  SPEED_TEST_DOWNLOAD_CHUNK_BYTES,
  SPEED_TEST_MAX_BYTES,
  SPEED_TEST_UPLOAD_CHUNK_BYTES,
  type SpeedTestResult
} from './speedTest'

describe('buildSpeedTestUrl', () => {
  it('monta os endpoints neutros de download e upload', () => {
    expect(buildSpeedTestUrl('download', SPEED_TEST_DOWNLOAD_CHUNK_BYTES)).toBe(
      'https://speed.cloudflare.com/__down?bytes=26214400'
    )
    expect(buildSpeedTestUrl('upload', SPEED_TEST_UPLOAD_CHUNK_BYTES)).toBe(
      'https://speed.cloudflare.com/__up?bytes=10485760'
    )
  })

  it('recusa fase desconhecida, bytes inválidos e acima do teto', () => {
    expect(buildSpeedTestUrl('download', 0)).toBeNull()
    expect(buildSpeedTestUrl('download', -1)).toBeNull()
    expect(buildSpeedTestUrl('download', 1.5)).toBeNull()
    expect(buildSpeedTestUrl('download', SPEED_TEST_MAX_BYTES + 1)).toBeNull()
    expect(buildSpeedTestUrl('lateral', 1024)).toBeNull()
    expect(buildSpeedTestUrl(null, 1024)).toBeNull()
  })
})

describe('calcularMbps', () => {
  it('converte bytes/ms em Mbps e arredonda para 1 casa', () => {
    expect(calcularMbps(12_500_000, 1000)).toBe(100)
    expect(calcularMbps(1_000_000, 1000)).toBe(8)
    expect(calcularMbps(1_000_000, 3000)).toBe(2.7)
    expect(calcularMbps(22_500_000, 900)).toBe(200)
  })

  it('devolve null para amostra vazia ou inválida', () => {
    expect(calcularMbps(0, 1000)).toBeNull()
    expect(calcularMbps(1000, 0)).toBeNull()
    expect(calcularMbps(Number.NaN, 1000)).toBeNull()
    expect(calcularMbps(1000, Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('calcularJanelaMedida', () => {
  it('desconta bytes e tempo do aquecimento', () => {
    const janela = calcularJanelaMedida({
      bytesTotais: 25_000_000,
      bytesNoAquecimento: 2_500_000,
      iniciadoEmMs: 1000,
      aquecimentoEmMs: 2000,
      terminadoEmMs: 11_000
    })
    expect(janela).toEqual({ bytes: 22_500_000, duracaoMs: 9000 })
  })

  it('usa a fase inteira quando a amostra é curta (não chegou a 10%)', () => {
    const janela = calcularJanelaMedida({
      bytesTotais: 1_000_000,
      bytesNoAquecimento: null,
      iniciadoEmMs: 1000,
      aquecimentoEmMs: null,
      terminadoEmMs: 3000
    })
    expect(janela).toEqual({ bytes: 1_000_000, duracaoMs: 2000 })
  })

  it('devolve null quando não há bytes ou duração válida', () => {
    expect(
      calcularJanelaMedida({
        bytesTotais: 0,
        bytesNoAquecimento: null,
        iniciadoEmMs: 0,
        aquecimentoEmMs: null,
        terminadoEmMs: 100
      })
    ).toBeNull()
    expect(
      calcularJanelaMedida({
        bytesTotais: 1000,
        bytesNoAquecimento: null,
        iniciadoEmMs: 500,
        aquecimentoEmMs: null,
        terminadoEmMs: 500
      })
    ).toBeNull()
  })
})

describe('calcularPercentual e formatação', () => {
  it('prende o percentual entre 0 e 100', () => {
    expect(calcularPercentual(0, 100)).toBe(0)
    expect(calcularPercentual(50, 100)).toBe(50)
    expect(calcularPercentual(200, 100)).toBe(100)
    expect(calcularPercentual(10, 0)).toBe(0)
  })

  it('formata Mbps em pt-BR e usa em dash quando não há valor', () => {
    expect(formatarMbps(100)).toBe('100,0 Mbps')
    expect(formatarMbps(2.66)).toBe('2,7 Mbps')
    expect(formatarMbps(null)).toBe('—')
    expect(formatarMbps(-1)).toBe('—')
  })

  it('formata bytes em B/KB/MB', () => {
    expect(formatarBytes(0)).toBe('0 B')
    expect(formatarBytes(512)).toBe('512 B')
    expect(formatarBytes(1536)).toBe('1,5 KB')
    expect(formatarBytes(2.5 * 1024 * 1024)).toBe('2,5 MB')
  })
})

describe('validação de progresso e resultado do IPC', () => {
  it('reconhece as fases conhecidas', () => {
    expect(isSpeedTestPhase('download')).toBe(true)
    expect(isSpeedTestPhase('upload')).toBe(true)
    expect(isSpeedTestPhase('idle')).toBe(false)
  })

  it('normaliza um progresso válido e recusa campo quebrado', () => {
    expect(
      normalizeSpeedTestProgress({
        phase: 'download',
        bytes: 1200,
        totalMs: 2400,
        percent: 50,
        mbps: 12.34,
        elapsedMs: 890
      })
    ).toEqual({
      phase: 'download',
      bytes: 1200,
      totalMs: 2400,
      percent: 50,
      mbps: 12.34,
      elapsedMs: 890
    })

    expect(
      normalizeSpeedTestProgress({
        phase: 'download',
        bytes: 1200,
        totalMs: 0,
        percent: 50,
        mbps: 12.34,
        elapsedMs: 890
      })
    ).toBeNull()
    expect(normalizeSpeedTestProgress({ phase: 'download', mbps: 'rápido' })).toBeNull()
    expect(normalizeSpeedTestProgress(null)).toBeNull()
  })

  it('normaliza um resultado válido e recusa at/formato inválidos', () => {
    const valido: SpeedTestResult = {
      ok: true,
      at: '2026-12-05T12:00:00.000Z',
      downloadMbps: 250.4,
      uploadMbps: 120.2,
      downloadBytes: 22_500_000,
      uploadBytes: 9_000_000,
      downloadMs: 9000,
      uploadMs: 7000,
      latencyMs: 18,
      jitterMs: null
    }
    expect(normalizeSpeedTestResult(valido)).toEqual(valido)

    expect(normalizeSpeedTestResult({ ...valido, at: 'não é data' })).toBeNull()
    expect(normalizeSpeedTestResult({ ...valido, downloadBytes: 'muito' })).toBeNull()
    expect(normalizeSpeedTestResult({ ...valido, ok: 'sim' })).toBeNull()
    expect(normalizeSpeedTestResult(null)).toBeNull()
  })
})
