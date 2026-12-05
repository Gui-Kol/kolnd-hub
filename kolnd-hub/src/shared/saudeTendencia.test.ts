import { describe, expect, it } from 'vitest'
import {
  SAUDE_ALERTA_TIPOS,
  SAUDE_HISTORY_MAX_AGE_DAYS,
  SAUDE_HISTORY_MAX_SAMPLES,
  appendSaudeAmostra,
  avaliarSaudeAlertas,
  buildSerieDisco,
  buildSerieTemperatura,
  calcularFaixaY,
  construirPolilinha,
  descreverDias,
  hojeLocal,
  normalizeSaudeAlertas,
  normalizeSaudeAmostra,
  normalizeSaudeHistory,
  reduzirPontos,
  resumirSerie,
  type SaudeAmostra,
  type SaudeAlertasPrefs,
  type SaudePonto
} from './saudeTendencia'

const DIA = 24 * 60 * 60_000
const AGORA = new Date(2026, 11, 4, 12, 0, 0).getTime()

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function amostra(overrides: Partial<SaudeAmostra> = {}): SaudeAmostra {
  return {
    at: iso(AGORA),
    cpuTempC: null,
    gpuTempC: null,
    ramUsedPercent: null,
    discos: [],
    ...overrides
  }
}

function comDesgaste(desgaste: number | null, id = '0'): SaudeAmostra {
  return amostra({
    discos: [
      {
        id,
        saude: 'ok',
        desgaste,
        temperaturaC: null,
        volumes: []
      }
    ]
  })
}

function comLivre(livrePercent: number | null): SaudeAmostra {
  return amostra({
    discos: [
      {
        id: '0',
        saude: 'ok',
        desgaste: null,
        temperaturaC: null,
        volumes: [{ letra: 'C:', livrePercent }]
      }
    ]
  })
}

function prefsCom(estados: SaudeAlertasPrefs['estados'] = {}): SaudeAlertasPrefs {
  return { habilitado: true, estados }
}

describe('normalizeSaudeAmostra', () => {
  it('descarta entrada inválida e amostra sem `at` válido', () => {
    expect(normalizeSaudeAmostra(null)).toBeNull()
    expect(normalizeSaudeAmostra('texto')).toBeNull()
    expect(normalizeSaudeAmostra({})).toBeNull()
    expect(normalizeSaudeAmostra({ at: 'não é data' })).toBeNull()
    expect(normalizeSaudeAmostra({ at: '   ' })).toBeNull()
  })

  it('normaliza números, clampa percentuais e aceita string numérica', () => {
    const out = normalizeSaudeAmostra({
      at: iso(AGORA),
      cpuTempC: 70,
      gpuTempC: '80.5',
      ramUsedPercent: 130,
      discos: [
        {
          id: 3,
          saude: 'critico',
          desgaste: 140,
          temperaturaC: '45',
          volumes: [{ letra: 'c', livrePercent: -5 }]
        }
      ]
    })
    expect(out).not.toBeNull()
    expect(out?.cpuTempC).toBe(70)
    expect(out?.gpuTempC).toBe(80.5)
    expect(out?.ramUsedPercent).toBe(100)
    expect(out?.discos[0]).toMatchObject({
      id: '3',
      saude: 'critico',
      desgaste: 100,
      temperaturaC: 45,
      volumes: [{ letra: 'C:', livrePercent: 0 }]
    })
    // Valores ausentes continuam null — nunca 0/estimativa.
    expect(normalizeSaudeAmostra({ at: iso(AGORA) })?.cpuTempC).toBeNull()
  })

  it('não persiste nome, rótulo nem serial dos objetos de origem', () => {
    const out = normalizeSaudeAmostra({
      at: iso(AGORA),
      cpuTempC: 60,
      discos: [
        {
          id: '0',
          nome: 'Samsung SSD 990 PRO',
          serial: 'S6B0NL0T123456',
          rotulo: 'Windows',
          saude: 'ok',
          desgaste: 4,
          temperaturaC: 38,
          volumes: [{ letra: 'C:', rotulo: 'Windows', sistemaArquivos: 'NTFS', livrePercent: 44 }]
        }
      ]
    })
    const json = JSON.stringify(out)
    expect(json).not.toContain('Samsung')
    expect(json).not.toContain('S6B0NL0T123456')
    expect(json).not.toContain('Windows')
    expect(json).not.toContain('NTFS')
  })

  it('aplica os tetos de discos e de volumes por amostra', () => {
    const discos = Array.from({ length: 40 }, (_, index) => ({
      id: String(index),
      saude: 'ok',
      desgaste: 1,
      temperaturaC: null,
      volumes: Array.from({ length: 5 }, (_, volumeIndex) => ({
        letra: `${String.fromCharCode(65 + volumeIndex)}:`,
        livrePercent: 50
      }))
    }))
    const out = normalizeSaudeAmostra({ at: iso(AGORA), discos })
    expect(out?.discos).toHaveLength(16)
    const totalVolumes = out?.discos.reduce((total, disco) => total + disco.volumes.length, 0) ?? 0
    expect(totalVolumes).toBe(32)
  })
})

describe('normalizeSaudeHistory / appendSaudeAmostra', () => {
  it('entrada não-array vira [] e lixo é descartado sem lançar', () => {
    expect(normalizeSaudeHistory(null)).toEqual([])
    expect(normalizeSaudeHistory('x')).toEqual([])
    expect(normalizeSaudeHistory([null, 'x', {}, { at: 'ruim' }])).toEqual([])
  })

  it('deduplica por `at` e ordena do mais recente para o mais antigo', () => {
    const a = amostra({ at: iso(AGORA - 2 * 60_000), cpuTempC: 50 })
    const b = amostra({ at: iso(AGORA - 1 * 60_000), cpuTempC: 60 })
    const out = normalizeSaudeHistory([a, b, { ...b, cpuTempC: 99 }], AGORA)
    expect(out.map((item) => item.at)).toEqual([b.at, a.at])
    expect(out[0].cpuTempC).toBe(60)
  })

  it('poda por tempo (30 dias) e mantém exatamente o limite', () => {
    const exato = amostra({ at: iso(AGORA - SAUDE_HISTORY_MAX_AGE_DAYS * DIA) })
    const antigo = amostra({ at: iso(AGORA - (SAUDE_HISTORY_MAX_AGE_DAYS * DIA + 1)) })
    const out = normalizeSaudeHistory([exato, antigo], AGORA)
    expect(out).toHaveLength(1)
    expect(out[0].at).toBe(exato.at)
  })

  it('aplica o cap de 500 amostras', () => {
    const input = Array.from({ length: SAUDE_HISTORY_MAX_SAMPLES + 25 }, (_, index) =>
      amostra({ at: iso(AGORA - index * 60_000), cpuTempC: 50 })
    )
    const out = normalizeSaudeHistory(input, AGORA)
    expect(out).toHaveLength(SAUDE_HISTORY_MAX_SAMPLES)
    expect(out[0].at).toBe(iso(AGORA))
  })

  it('append insere no topo; inválida devolve o histórico normalizado', () => {
    const antiga = amostra({ at: iso(AGORA - 60_000) })
    const nova = amostra({ at: iso(AGORA), cpuTempC: 70 })
    const out = appendSaudeAmostra([antiga], nova, AGORA)
    expect(out[0]).toEqual(nova)
    expect(out).toHaveLength(2)

    expect(appendSaudeAmostra([antiga], { lixo: true }, AGORA)).toHaveLength(1)
    expect(appendSaudeAmostra(null, nova, AGORA)).toHaveLength(1)
  })

  it('append com a mesma `at` substitui pela amostra nova (dedupe)', () => {
    const antiga = amostra({ at: iso(AGORA), cpuTempC: 50 })
    const nova = amostra({ at: iso(AGORA), cpuTempC: 80 })
    const out = appendSaudeAmostra([antiga], nova, AGORA)
    expect(out).toHaveLength(1)
    expect(out[0].cpuTempC).toBe(80)
  })
})

describe('normalizeSaudeAlertas', () => {
  it('default desligado e só tipos conhecidos', () => {
    expect(normalizeSaudeAlertas(undefined)).toEqual({ habilitado: false, estados: {} })
    expect(normalizeSaudeAlertas('x')).toEqual({ habilitado: false, estados: {} })

    const out = normalizeSaudeAlertas({
      habilitado: 'sim',
      estados: {
        'cpu-temp-alta': { ativo: true, ultimoEnvio: '2026-12-04' },
        'tipo-inventado': { ativo: true, ultimoEnvio: '2026-12-04' },
        'gpu-temp-alta': { ativo: 1, ultimoEnvio: '04/12/2026' }
      }
    })
    expect(out.habilitado).toBe(false)
    expect(Object.keys(out.estados)).toEqual(['cpu-temp-alta', 'gpu-temp-alta'])
    expect(out.estados['cpu-temp-alta']).toEqual({ ativo: true, ultimoEnvio: '2026-12-04' })
    expect(out.estados['gpu-temp-alta']).toEqual({ ativo: false, ultimoEnvio: null })
  })

  it('todos os tipos fechados sobrevivem ao round-trip', () => {
    const estados = Object.fromEntries(
      SAUDE_ALERTA_TIPOS.map((tipo) => [tipo, { ativo: true, ultimoEnvio: '2026-12-04' }])
    )
    expect(Object.keys(normalizeSaudeAlertas({ habilitado: true, estados }).estados)).toHaveLength(
      SAUDE_ALERTA_TIPOS.length
    )
  })
})

describe('hojeLocal / descreverDias', () => {
  it('usa a data local', () => {
    expect(hojeLocal(new Date(2026, 0, 9, 23, 59))).toBe('2026-01-09')
    expect(hojeLocal(new Date(2026, 11, 4, 0, 1))).toBe('2026-12-04')
  })

  it('plural e singular de dias', () => {
    expect(descreverDias(0)).toBe('0 dias')
    expect(descreverDias(1)).toBe('1 dia')
    expect(descreverDias(1.4)).toBe('1 dia')
    expect(descreverDias(3)).toBe('3 dias')
  })
})

describe('avaliarSaudeAlertas — limites e histerese', () => {
  it('desligado não notifica nem muda estados', () => {
    const out = avaliarSaudeAlertas(amostra({ cpuTempC: 99 }), { habilitado: false }, AGORA)
    expect(out.notificar).toEqual([])
    expect(out.prefs.estados).toEqual({})
  })

  it('CPU: 85 exato entra, 84,9 não; rearma só abaixo de 80', () => {
    const entra = avaliarSaudeAlertas(amostra({ cpuTempC: 85 }), prefsCom(), AGORA)
    expect(entra.notificar).toEqual(['cpu-temp-alta'])
    expect(entra.prefs.estados['cpu-temp-alta']).toEqual({
      ativo: true,
      ultimoEnvio: hojeLocal(AGORA)
    })

    const abaixo = avaliarSaudeAlertas(amostra({ cpuTempC: 84.9 }), prefsCom(), AGORA)
    expect(abaixo.notificar).toEqual([])
    expect(abaixo.prefs.estados['cpu-temp-alta']?.ativo).toBe(false)

    const segurando = avaliarSaudeAlertas(
      amostra({ cpuTempC: 82 }),
      prefsCom({ 'cpu-temp-alta': { ativo: true, ultimoEnvio: null } }),
      AGORA
    )
    expect(segurando.prefs.estados['cpu-temp-alta']?.ativo).toBe(true)

    const rearma = avaliarSaudeAlertas(
      amostra({ cpuTempC: 79.9 }),
      prefsCom({ 'cpu-temp-alta': { ativo: true, ultimoEnvio: null } }),
      AGORA
    )
    expect(rearma.prefs.estados['cpu-temp-alta']).toEqual({ ativo: false, ultimoEnvio: null })
  })

  it('GPU usa os mesmos limites da CPU', () => {
    const out = avaliarSaudeAlertas(amostra({ gpuTempC: 85 }), prefsCom(), AGORA)
    expect(out.notificar).toEqual(['gpu-temp-alta'])
  })

  it('valor null não alarma e não rearma', () => {
    const estadoAtivo = { ativo: true, ultimoEnvio: '2026-12-01' }
    const out = avaliarSaudeAlertas(
      amostra({ cpuTempC: null }),
      prefsCom({ 'cpu-temp-alta': estadoAtivo }),
      AGORA
    )
    expect(out.notificar).toEqual([])
    expect(out.prefs.estados['cpu-temp-alta']).toEqual(estadoAtivo)
  })

  it('dedupe no mesmo dia e rearme no dia seguinte', () => {
    const dia1 = new Date(2026, 11, 4, 10, 0, 0).getTime()
    const dia2 = dia1 + DIA
    const primeiro = avaliarSaudeAlertas(amostra({ at: iso(dia1), cpuTempC: 85 }), prefsCom(), dia1)
    expect(primeiro.notificar).toEqual(['cpu-temp-alta'])

    const rearma1 = avaliarSaudeAlertas(
      amostra({ at: iso(dia1 + 60_000), cpuTempC: 70 }),
      primeiro.prefs,
      dia1 + 60_000
    )
    const repeteMesmoDia = avaliarSaudeAlertas(
      amostra({ at: iso(dia1 + 120_000), cpuTempC: 86 }),
      rearma1.prefs,
      dia1 + 120_000
    )
    expect(repeteMesmoDia.notificar).toEqual([])
    expect(repeteMesmoDia.prefs.estados['cpu-temp-alta']?.ativo).toBe(true)

    const rearma2 = avaliarSaudeAlertas(
      amostra({ at: iso(dia2), cpuTempC: 70 }),
      repeteMesmoDia.prefs,
      dia2
    )
    const proximoDia = avaliarSaudeAlertas(
      amostra({ at: iso(dia2 + 60_000), cpuTempC: 85 }),
      rearma2.prefs,
      dia2 + 60_000
    )
    expect(proximoDia.notificar).toEqual(['cpu-temp-alta'])
    expect(proximoDia.prefs.estados['cpu-temp-alta']?.ultimoEnvio).toBe(hojeLocal(dia2))
  })

  it('desgaste 79,9 não entra; 80 entra como alto', () => {
    expect(avaliarSaudeAlertas(comDesgaste(79.9), prefsCom(), AGORA).notificar).toEqual([])
    const alto = avaliarSaudeAlertas(comDesgaste(80), prefsCom(), AGORA)
    expect(alto.notificar).toEqual(['disco-desgaste-alto'])
  })

  it('89,9 continua alto; 90 vira crítico e suprime o alto no mesmo lote', () => {
    const quase = avaliarSaudeAlertas(comDesgaste(89.9), prefsCom(), AGORA)
    expect(quase.notificar).toEqual(['disco-desgaste-alto'])

    const critico = avaliarSaudeAlertas(comDesgaste(90), prefsCom(), AGORA)
    expect(critico.notificar).toEqual(['disco-desgaste-critico'])
    expect(critico.prefs.estados['disco-desgaste-alto']?.ativo).toBe(true)
    expect(critico.prefs.estados['disco-desgaste-alto']?.ultimoEnvio).toBe(hojeLocal(AGORA))
  })

  it('desgaste alto rearma abaixo de 75; crítico abaixo de 85', () => {
    const altoAtivo = prefsCom({ 'disco-desgaste-alto': { ativo: true, ultimoEnvio: null } })
    expect(
      avaliarSaudeAlertas(comDesgaste(75), altoAtivo, AGORA).prefs.estados['disco-desgaste-alto']
        ?.ativo
    ).toBe(true)
    expect(
      avaliarSaudeAlertas(comDesgaste(74.9), altoAtivo, AGORA).prefs.estados['disco-desgaste-alto']
        ?.ativo
    ).toBe(false)

    const criticoAtivo = prefsCom({
      'disco-desgaste-critico': { ativo: true, ultimoEnvio: null }
    })
    expect(
      avaliarSaudeAlertas(comDesgaste(85), criticoAtivo, AGORA).prefs.estados[
        'disco-desgaste-critico'
      ]?.ativo
    ).toBe(true)
    expect(
      avaliarSaudeAlertas(comDesgaste(84.9), criticoAtivo, AGORA).prefs.estados[
        'disco-desgaste-critico'
      ]?.ativo
    ).toBe(false)
  })

  it('usa o pior disco da amostra (máximo desgaste)', () => {
    const out = avaliarSaudeAlertas(
      amostra({
        discos: [
          { id: '0', saude: 'ok', desgaste: 10, temperaturaC: null, volumes: [] },
          { id: '1', saude: 'ok', desgaste: 91, temperaturaC: null, volumes: [] }
        ]
      }),
      prefsCom(),
      AGORA
    )
    expect(out.notificar).toEqual(['disco-desgaste-critico'])
  })

  it('disco livre: 9,9 entra, 10 não; rearma em 12', () => {
    expect(avaliarSaudeAlertas(comLivre(9.9), prefsCom(), AGORA).notificar).toEqual([
      'disco-livre-baixo'
    ])
    expect(avaliarSaudeAlertas(comLivre(10), prefsCom(), AGORA).notificar).toEqual([])

    const ativo = prefsCom({ 'disco-livre-baixo': { ativo: true, ultimoEnvio: null } })
    expect(
      avaliarSaudeAlertas(comLivre(11.9), ativo, AGORA).prefs.estados['disco-livre-baixo']?.ativo
    ).toBe(true)
    expect(
      avaliarSaudeAlertas(comLivre(12), ativo, AGORA).prefs.estados['disco-livre-baixo']
    ).toEqual({ ativo: false, ultimoEnvio: null })
  })

  it('sem volume/desgaste conhecido não alarma', () => {
    const semDados = amostra({
      discos: [
        {
          id: '0',
          saude: 'desconhecido',
          desgaste: null,
          temperaturaC: null,
          volumes: [{ letra: 'C:', livrePercent: null }]
        }
      ]
    })
    expect(avaliarSaudeAlertas(semDados, prefsCom(), AGORA).notificar).toEqual([])
  })

  it('agrega vários tipos no mesmo lote', () => {
    const out = avaliarSaudeAlertas(
      amostra({
        cpuTempC: 90,
        gpuTempC: 86,
        discos: [
          {
            id: '0',
            saude: 'ok',
            desgaste: 81,
            temperaturaC: null,
            volumes: [{ letra: 'C:', livrePercent: 5 }]
          }
        ]
      }),
      prefsCom(),
      AGORA
    )
    expect(out.notificar).toEqual([
      'cpu-temp-alta',
      'gpu-temp-alta',
      'disco-desgaste-alto',
      'disco-livre-baixo'
    ])
  })
})

describe('helpers de gráfico', () => {
  const p = (at: number, valor: number): SaudePonto => ({ at, valor })

  it('resumirSerie: 0, 1 e vários pontos', () => {
    expect(resumirSerie([])).toBeNull()
    expect(resumirSerie([p(1, 50)])).toEqual({
      minimo: 50,
      media: 50,
      maximo: 50,
      ultimo: 50,
      total: 1
    })
    expect(resumirSerie([p(1, 40), p(2, 60), p(3, 50)])).toEqual({
      minimo: 40,
      media: 50,
      maximo: 60,
      ultimo: 50,
      total: 3
    })
  })

  it('calcularFaixaY respeita limites fixos e adiciona folga', () => {
    expect(calcularFaixaY([])).toEqual({ min: 0, max: 100 })
    const faixa = calcularFaixaY([p(1, 50), p(2, 70)], { folga: 5 })
    expect(faixa).toEqual({ min: 45, max: 75 })
    expect(calcularFaixaY([p(1, 5), p(2, 99)], { minimo: 0, maximo: 100, folga: 10 })).toEqual({
      min: 0,
      max: 100
    })
  })

  it('construirPolilinha: vazio, um ponto (centro) e escala temporal real', () => {
    expect(construirPolilinha([], 100, 50, { min: 0, max: 100 })).toBe('')
    expect(construirPolilinha([p(10, 50)], 100, 50, { min: 0, max: 100 })).toBe('50.0,25.0')

    // O segundo ponto está a 1/4 do intervalo: x = 25, não metade por índice.
    const linha = construirPolilinha([p(0, 0), p(300, 100), p(400, 50)], 100, 50, {
      min: 0,
      max: 100
    })
    expect(linha).toBe('0.0,50.0 75.0,0.0 100.0,25.0')
  })

  it('reduzirPontos preserva primeiro/último e o teto', () => {
    const pontos = Array.from({ length: 100 }, (_, index) => p(index, index))
    const reduzidos = reduzirPontos(pontos, 12)
    expect(reduzidos).toHaveLength(12)
    expect(reduzidos[0]).toEqual(pontos[0])
    expect(reduzidos.at(-1)).toEqual(pontos.at(-1))
    expect(reduzirPontos(pontos, 0)).toEqual([])
    expect(reduzirPontos([], 5)).toEqual([])
  })

  it('buildSerieTemperatura ordena cronologicamente e ignora null', () => {
    const recente = amostra({ at: iso(AGORA), cpuTempC: 70, gpuTempC: null })
    const antiga = amostra({ at: iso(AGORA - 60_000), cpuTempC: 50, gpuTempC: 60 })
    const serie = buildSerieTemperatura([recente, antiga])
    expect(serie.cpu).toEqual([
      { at: Date.parse(antiga.at), valor: 50 },
      { at: Date.parse(recente.at), valor: 70 }
    ])
    expect(serie.gpu).toEqual([{ at: Date.parse(antiga.at), valor: 60 }])
  })

  it('buildSerieDisco filtra pelo id (nunca pelo nome)', () => {
    const historico = [
      amostra({
        at: iso(AGORA),
        discos: [
          { id: '0', saude: 'ok', desgaste: 10, temperaturaC: 35, volumes: [] },
          { id: '1', saude: 'ok', desgaste: 80, temperaturaC: 50, volumes: [] }
        ]
      }),
      amostra({
        at: iso(AGORA - 60_000),
        discos: [{ id: '0', saude: 'ok', desgaste: 8, temperaturaC: 33, volumes: [] }]
      })
    ]
    const serie = buildSerieDisco(historico, '0')
    expect(serie.desgaste).toEqual([
      { at: Date.parse(historico[1].at), valor: 8 },
      { at: Date.parse(historico[0].at), valor: 10 }
    ])
    expect(serie.temperatura.map((ponto) => ponto.valor)).toEqual([33, 35])
  })
})
