import { describe, expect, it } from 'vitest'
import type {
  HwSnapshot,
  RamSnapshot,
  SaudeDisco,
  SaudeDiscosSnapshot,
  SaudeWindowsLastResult,
  SaudeWindowsProgress,
  WingetListResult
} from '../types'
import { computeSaudeOverview, piorStatus, resumoVisaoGeral } from './saudeVisaoGeral'

const AT = '2026-01-01T00:00:00.000Z'

function disco(overrides: Partial<SaudeDisco> = {}): SaudeDisco {
  return {
    id: '0',
    nome: 'Disco',
    tipo: 'ssd',
    saude: 'ok',
    saudeDetalhe: null,
    tamanhoBytes: { valor: null },
    desgaste: { valor: null },
    horasLigado: { valor: null },
    temperaturaC: { valor: null },
    errosLeitura: { valor: null },
    errosEscrita: { valor: null },
    volumes: [],
    ...overrides
  }
}

function discos(
  disks: SaudeDisco[],
  overrides: Partial<SaudeDiscosSnapshot> = {}
): SaudeDiscosSnapshot {
  return { supported: true, at: AT, source: 'basic', disks, ...overrides }
}

function windows(lastResult: SaudeWindowsLastResult | null): SaudeWindowsProgress {
  return {
    supported: true,
    running: false,
    stage: 'idle',
    percent: null,
    elapsedMs: null,
    cancelRequested: false,
    lastResult,
    logPath: null
  }
}

function ram(overrides: Partial<RamSnapshot> = {}): RamSnapshot {
  return {
    ok: true,
    totalBytes: 16,
    usedBytes: 8,
    usedPercent: 50,
    freeBytes: 8,
    availableBytes: null,
    cacheBytes: null,
    standbyBytes: null,
    committedBytes: null,
    topProcesses: [],
    source: 'os',
    ...overrides
  }
}

function hwmon(cpuTemp: number | null, gpuTemp: number | null): HwSnapshot {
  return { cpu: { tempC: cpuTemp }, gpu: { tempC: gpuTemp } } as unknown as HwSnapshot
}

function updates(overrides: Partial<WingetListResult> = {}): WingetListResult {
  return { ok: true, items: [], ...overrides }
}

const item = (
  input: Parameters<typeof computeSaudeOverview>[0],
  id: ReturnType<typeof computeSaudeOverview>['itens'][number]['id']
): ReturnType<typeof computeSaudeOverview>['itens'][number] =>
  computeSaudeOverview(input).itens.find((entry) => entry.id === id)!

describe('piorStatus', () => {
  it('escolhe o pior status definido', () => {
    expect(piorStatus(['bom', 'atencao', 'critico'])).toBe('critico')
    expect(piorStatus(['bom', 'atencao'])).toBe('atencao')
    expect(piorStatus(['bom'])).toBe('bom')
  })

  it('ignora desconhecido quando há algum status definido', () => {
    expect(piorStatus(['desconhecido', 'bom'])).toBe('bom')
    expect(piorStatus(['desconhecido', 'desconhecido', 'atencao'])).toBe('atencao')
  })

  it('retorna desconhecido quando nada foi definido', () => {
    expect(piorStatus(['desconhecido', 'desconhecido'])).toBe('desconhecido')
    expect(piorStatus([])).toBe('desconhecido')
  })
})

describe('computeSaudeOverview — geral', () => {
  it('usa o pior status entre os itens definidos', () => {
    const overview = computeSaudeOverview({
      discos: discos([disco()]),
      windows: windows({
        status: 'repair-needed',
        stage: 'sfc',
        at: AT,
        summary: 'reparo pendente'
      }),
      ram: ram({ usedPercent: 50 }),
      hwmon: hwmon(50, 50),
      updates: updates()
    })
    expect(overview.geral).toBe('critico')
  })

  it('ignora desconhecido quando existe item definido', () => {
    const overview = computeSaudeOverview({
      discos: null,
      windows: null,
      ram: ram({ usedPercent: 40 }),
      hwmon: null,
      updates: null
    })
    expect(overview.geral).toBe('bom')
  })

  it('fica desconhecido quando todas as fontes estão ausentes', () => {
    const overview = computeSaudeOverview({})
    expect(overview.geral).toBe('desconhecido')
    expect(overview.desconhecidos).toBe(5)
    expect(overview.parcial).toBe(false)
  })

  it('marca leitura parcial com 4 fontes desconhecidas e 1 ok', () => {
    const overview = computeSaudeOverview({
      discos: null,
      windows: null,
      ram: ram({ usedPercent: 40 }),
      hwmon: null,
      updates: null
    })
    expect(overview.geral).toBe('bom')
    expect(overview.desconhecidos).toBe(4)
    expect(overview.parcial).toBe(true)
  })
})

describe('resumoVisaoGeral', () => {
  const parcial = computeSaudeOverview({
    discos: null,
    windows: null,
    ram: ram({ usedPercent: 40 }),
    hwmon: null,
    updates: null
  })

  it('não mostra "Bom" verde cheio com 4 fontes desconhecidas e 1 ok', () => {
    expect(resumoVisaoGeral(parcial)).toMatchObject({
      label: 'Bom (parcial)',
      tone: 'warning'
    })
    expect(resumoVisaoGeral(parcial).descricao).toContain('4 fontes não puderam ser lidas')
  })

  it('mantém atenção e acrescenta o aviso de leitura parcial', () => {
    const overview = computeSaudeOverview({
      discos: null,
      windows: null,
      ram: ram({ usedPercent: 80 }),
      hwmon: null,
      updates: null
    })
    expect(overview.geral).toBe('atencao')
    expect(resumoVisaoGeral(overview)).toMatchObject({ label: 'Atenção', tone: 'warning' })
    expect(resumoVisaoGeral(overview).descricao).toContain('4 fontes não puderam ser lidas')
  })

  it('continua desconhecido quando nada foi lido', () => {
    expect(resumoVisaoGeral(computeSaudeOverview({}))).toMatchObject({
      label: 'Desconhecido',
      tone: 'neutral'
    })
  })
})

describe('discos', () => {
  it('sem dados, sem suporte ou sem discos vira desconhecido', () => {
    expect(item({ discos: null }, 'discos').status).toBe('desconhecido')
    expect(item({ discos: null }, 'discos').detalhe).toBe('ainda não lido')
    expect(item({ discos: discos([], { supported: false }) }, 'discos').status).toBe('desconhecido')
    expect(item({ discos: discos([]) }, 'discos').status).toBe('desconhecido')
  })

  it('usa o pior estado entre os discos e mostra a contagem', () => {
    const entry = item(
      {
        discos: discos([disco({ id: '0', saude: 'ok' }), disco({ id: '1', saude: 'atencao' })])
      },
      'discos'
    )
    expect(entry.status).toBe('atencao')
    expect(entry.detalhe).toBe('2 discos; 1 em atenção')
  })

  it('conta discos críticos no detalhe', () => {
    const entry = item(
      {
        discos: discos([disco({ id: '0', saude: 'ok' }), disco({ id: '1', saude: 'critico' })])
      },
      'discos'
    )
    expect(entry.status).toBe('critico')
    expect(entry.detalhe).toBe('2 discos; 1 crítico')
  })

  it('escala pelo desgaste: 80 vira atenção e 90 vira crítico', () => {
    expect(item({ discos: discos([disco({ desgaste: { valor: 79 } })]) }, 'discos').status).toBe(
      'bom'
    )
    expect(item({ discos: discos([disco({ desgaste: { valor: 80 } })]) }, 'discos').status).toBe(
      'atencao'
    )
    expect(item({ discos: discos([disco({ desgaste: { valor: 90 } })]) }, 'discos').status).toBe(
      'critico'
    )
  })
})

describe('integridade do Windows', () => {
  it('sem último resultado vira desconhecido', () => {
    expect(item({ windows: windows(null) }, 'integridade').status).toBe('desconhecido')
    expect(item({ windows: windows(null) }, 'integridade').detalhe).toBe('nunca verificado')
    expect(item({ windows: null }, 'integridade').status).toBe('desconhecido')
  })

  it('ok → bom', () => {
    const entry = item(
      { windows: windows({ status: 'ok', stage: 'sfc', at: AT, summary: 'tudo certo' }) },
      'integridade'
    )
    expect(entry.status).toBe('bom')
  })

  it('repaired → atenção com "reparos aplicados"', () => {
    const entry = item(
      { windows: windows({ status: 'repaired', stage: 'sfc', at: AT, summary: 'reparado' }) },
      'integridade'
    )
    expect(entry.status).toBe('atencao')
    expect(entry.detalhe).toBe('reparos aplicados')
  })

  it('repair-needed → crítico', () => {
    const entry = item(
      {
        windows: windows({
          status: 'repair-needed',
          stage: 'sfc',
          at: AT,
          summary: 'reparo pendente'
        })
      },
      'integridade'
    )
    expect(entry.status).toBe('critico')
  })

  it('failed e cancelled → atenção', () => {
    expect(
      item(
        { windows: windows({ status: 'failed', stage: 'sfc', at: AT, summary: 'falhou' }) },
        'integridade'
      ).status
    ).toBe('atencao')
    expect(
      item(
        { windows: windows({ status: 'cancelled', stage: 'sfc', at: AT, summary: 'cancelado' }) },
        'integridade'
      ).status
    ).toBe('atencao')
  })
})

describe('RAM', () => {
  it('75% vira atenção e 90% vira crítico', () => {
    expect(item({ ram: ram({ usedPercent: 74 }) }, 'ram').status).toBe('bom')
    expect(item({ ram: ram({ usedPercent: 75 }) }, 'ram').status).toBe('atencao')
    expect(item({ ram: ram({ usedPercent: 89 }) }, 'ram').status).toBe('atencao')
    expect(item({ ram: ram({ usedPercent: 90 }) }, 'ram').status).toBe('critico')
  })

  it('leitura com ok=false ou ausente vira desconhecido', () => {
    expect(item({ ram: ram({ ok: false }) }, 'ram').status).toBe('desconhecido')
    expect(item({ ram: null }, 'ram').status).toBe('desconhecido')
  })
})

describe('temperaturas', () => {
  it('75 °C vira atenção e 85 °C vira crítico', () => {
    expect(item({ hwmon: hwmon(74, 60) }, 'temperaturas').status).toBe('bom')
    expect(item({ hwmon: hwmon(75, 60) }, 'temperaturas').status).toBe('atencao')
    expect(item({ hwmon: hwmon(60, 85) }, 'temperaturas').status).toBe('critico')
  })

  it('considera a maior leitura disponível', () => {
    const entry = item({ hwmon: hwmon(60, 80) }, 'temperaturas')
    expect(entry.status).toBe('atencao')
    expect(entry.detalhe).toBe('CPU 60 °C · GPU 80 °C')
  })

  it('sem sensores vira desconhecido', () => {
    expect(item({ hwmon: null }, 'temperaturas').status).toBe('desconhecido')
    expect(item({ hwmon: hwmon(null, null) }, 'temperaturas').detalhe).toBe(
      'sensores indisponíveis'
    )
  })
})

describe('atualizações', () => {
  it('zero pendentes → bom', () => {
    const entry = item({ updates: updates({ items: [] }) }, 'atualizacoes')
    expect(entry.status).toBe('bom')
    expect(entry.detalhe).toBe('nenhuma atualização pendente')
  })

  it('N pendentes → atenção com a contagem', () => {
    const entry = item(
      {
        updates: updates({
          items: [
            { name: 'A', id: 'a', currentVersion: '1', availableVersion: '2' },
            { name: 'B', id: 'b', currentVersion: '1', availableVersion: '2' }
          ]
        })
      },
      'atualizacoes'
    )
    expect(entry.status).toBe('atencao')
    expect(entry.detalhe).toBe('2 pendentes')
  })

  it('erro ou winget ausente vira desconhecido', () => {
    expect(item({ updates: updates({ ok: false, error: 'falhou' }) }, 'atualizacoes').status).toBe(
      'desconhecido'
    )
    expect(item({ updates: updates({ wingetMissing: true }) }, 'atualizacoes').status).toBe(
      'desconhecido'
    )
    expect(item({ updates: null }, 'atualizacoes').status).toBe('desconhecido')
  })
})

describe('ações por item', () => {
  it('aponta para a seção ou aba correspondente', () => {
    const overview = computeSaudeOverview({})
    expect(overview.itens.find((entry) => entry.id === 'discos')?.acao).toEqual({
      type: 'section',
      target: 'discos'
    })
    expect(overview.itens.find((entry) => entry.id === 'integridade')?.acao).toEqual({
      type: 'section',
      target: 'integridade'
    })
    expect(overview.itens.find((entry) => entry.id === 'ram')?.acao).toEqual({
      type: 'section',
      target: 'memoria'
    })
    expect(overview.itens.find((entry) => entry.id === 'temperaturas')?.acao).toEqual({
      type: 'tab',
      target: 'monitor'
    })
    expect(overview.itens.find((entry) => entry.id === 'atualizacoes')?.acao).toEqual({
      type: 'section',
      target: 'atualizacoes'
    })
  })
})
