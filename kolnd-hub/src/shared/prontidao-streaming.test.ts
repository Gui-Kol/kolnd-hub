import { describe, expect, it } from 'vitest'
import type { DisplayDescriptor } from './display'
import type { ProntidaoItem } from './prontidao-streaming'
import {
  PRONTIDAO_BITRATE_REFERENCIA,
  PRONTIDAO_TCP_PORTS,
  avaliarDisco,
  avaliarDisplayStreaming,
  avaliarEncoder,
  avaliarPortasTcp,
  avaliarPortasUdp,
  avaliarProcesso,
  avaliarRede,
  avaliarServico,
  avaliarTemperaturas,
  comporSnapshot,
  inferGpuEncoder,
  normalizeProntidaoCheckParams,
  parseServiceStatusOutput,
  resumirProntidao
} from './prontidao-streaming'

function display(partial: Partial<DisplayDescriptor> = {}): DisplayDescriptor {
  const width = partial.width ?? 1920
  const height = partial.height ?? 1080
  return {
    id: '\\\\.\\DISPLAY1',
    name: 'Monitor',
    primary: true,
    width,
    height,
    refreshHz: 60,
    resolutions: [{ width, height, recommended: true, refreshRates: [60] }],
    scale: null,
    ...partial
  }
}

function statusItem(status: ProntidaoItem['status'], informativo = false): ProntidaoItem {
  return {
    id: 'servico',
    titulo: 'Teste',
    status,
    motivo: 'teste',
    ...(informativo ? { informativo: true } : {})
  }
}

describe('parseServiceStatusOutput', () => {
  it('mapeia os códigos 1–7 sem depender do rótulo localizado', () => {
    expect(parseServiceStatusOutput('1')).toBe('stopped')
    expect(parseServiceStatusOutput('2')).toBe('starting')
    expect(parseServiceStatusOutput('3')).toBe('stopping')
    expect(parseServiceStatusOutput('4')).toBe('running')
    expect(parseServiceStatusOutput('5')).toBe('continuing')
    expect(parseServiceStatusOutput('6')).toBe('pausing')
    expect(parseServiceStatusOutput('7')).toBe('paused')
  })

  it('reconhece MISSING e ignora BOM/espaços ao redor', () => {
    expect(parseServiceStatusOutput('MISSING')).toBe('missing')
    expect(parseServiceStatusOutput('  \uFEFFMISSING\r\n')).toBe('missing')
    expect(parseServiceStatusOutput(' 4 \n')).toBe('running')
  })

  it('nunca cai em falso positivo com texto localizado ou lixo', () => {
    expect(parseServiceStatusOutput('RUNNING')).toBe('unknown')
    expect(parseServiceStatusOutput('STOPPED')).toBe('unknown')
    expect(parseServiceStatusOutput('')).toBe('unknown')
    expect(parseServiceStatusOutput('   ')).toBe('unknown')
    expect(parseServiceStatusOutput('8')).toBe('unknown')
    expect(parseServiceStatusOutput('0')).toBe('unknown')
    expect(parseServiceStatusOutput('4; algo')).toBe('unknown')
    expect(parseServiceStatusOutput(null as unknown as string)).toBe('unknown')
  })
})

describe('normalizeProntidaoCheckParams', () => {
  it('aceita ausência de parâmetro e objeto vazio', () => {
    expect(normalizeProntidaoCheckParams(undefined)).toEqual({})
    expect(normalizeProntidaoCheckParams({})).toEqual({})
    expect(normalizeProntidaoCheckParams({ alvo: undefined })).toEqual({})
  })

  it('aceita gateway e IPv4 manual válidos', () => {
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'gateway' } })).toEqual({
      alvo: { tipo: 'gateway' }
    })
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '192.168.0.10' } })).toEqual(
      {
        alvo: { tipo: 'manual', ip: '192.168.0.10' }
      }
    )
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '1.1.1.1' } })).toEqual({
      alvo: { tipo: 'manual', ip: '1.1.1.1' }
    })
  })

  it('recusa chaves extras no objeto e no alvo', () => {
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'gateway' }, extra: true })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'gateway', ip: '1.2.3.4' } })).toBeNull()
    expect(
      normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '1.2.3.4', porta: 1 } })
    ).toBeNull()
  })

  it('recusa IPv6, hostname, CIDR, texto livre, vazio e não-IPv4', () => {
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '::1' } })).toBeNull()
    expect(
      normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: 'example.com' } })
    ).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '1.2.3.4/24' } })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '1.2.3.4 ' } })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '' } })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '999.1.1.1' } })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'manual' } })).toBeNull()
    expect(
      normalizeProntidaoCheckParams({ alvo: { tipo: 'manual', ip: '1234567890123456' } })
    ).toBeNull()
  })

  it('recusa objetos de formato estranho', () => {
    expect(normalizeProntidaoCheckParams(null)).toBeNull()
    expect(normalizeProntidaoCheckParams([])).toBeNull()
    expect(normalizeProntidaoCheckParams('gateway')).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: null })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: 'gateway' })).toBeNull()
    expect(normalizeProntidaoCheckParams({ alvo: { tipo: 'outro' } })).toBeNull()
  })
})

describe('inferGpuEncoder', () => {
  it('infere NVENC/AMF/QSV pelo fabricante e sempre marca A CONFIRMAR', () => {
    expect(inferGpuEncoder('nvidia').tipo).toBe('NVENC')
    expect(inferGpuEncoder('amd').tipo).toBe('AMF')
    expect(inferGpuEncoder('intel').tipo).toBe('QSV')
    for (const vendor of ['nvidia', 'amd', 'intel'] as const) {
      const inferencia = inferGpuEncoder(vendor)
      expect(inferencia.inferido).toBe(true)
      expect(inferencia.nota).toContain('inferência')
      expect(inferencia.nota).toContain('A CONFIRMAR')
    }
  })

  it('não inventa encoder para other/ausente', () => {
    for (const vendor of ['other', null, undefined] as const) {
      const inferencia = inferGpuEncoder(vendor)
      expect(inferencia.tipo).toBeNull()
      expect(inferencia.inferido).toBe(false)
      expect(inferencia.nota).not.toContain('A CONFIRMAR')
    }
  })
})

describe('avaliarServico', () => {
  it('running é ok', () => {
    expect(avaliarServico('running').status).toBe('ok')
  })

  it('MISSING é atenção com instrução de instalar/reinstalar pelo Hub', () => {
    const result = avaliarServico('missing')
    expect(result.status).toBe('atencao')
    expect(result.motivo).toContain('não foi encontrado')
    expect(result.acao).toContain('Instale ou reinstale o Kloud Games pelo Hub')
  })

  it('estados conhecidos que não estão rodando são atenção', () => {
    for (const estado of [
      'stopped',
      'starting',
      'stopping',
      'continuing',
      'pausing',
      'paused'
    ] as const) {
      expect(avaliarServico(estado).status).toBe('atencao')
    }
  })

  it('falha de leitura é nao_verificado, nunca ok', () => {
    const result = avaliarServico('unknown')
    expect(result.status).toBe('nao_verificado')
    expect(result.motivo).toContain('Não foi possível ler')
  })
})

describe('avaliarProcesso', () => {
  it('processo aberto é ok e fechado é atenção com ação de abrir', () => {
    expect(avaliarProcesso(true).status).toBe('ok')
    const fechado = avaliarProcesso(false)
    expect(fechado.status).toBe('atencao')
    expect(fechado.acao).toContain('Abra o Kloud Games')
  })
})

describe('avaliarPortasTcp', () => {
  it('3/3 abertas é ok', () => {
    expect(avaliarPortasTcp([...PRONTIDAO_TCP_PORTS]).status).toBe('ok')
  })

  it('1–2 abertas é atenção', () => {
    expect(avaliarPortasTcp([PRONTIDAO_TCP_PORTS[0]]).status).toBe('atencao')
    const parcial = avaliarPortasTcp([PRONTIDAO_TCP_PORTS[0], PRONTIDAO_TCP_PORTS[1]])
    expect(parcial.status).toBe('atencao')
    expect(parcial.motivo).toContain('2 de 3')
  })

  it('0 abertas é atenção (nunca nao_pronto só por porta)', () => {
    const result = avaliarPortasTcp([])
    expect(result.status).toBe('atencao')
    expect(result.motivo).toContain('firewall')
  })

  it('ignora portas fora do contrato e duplicatas', () => {
    const result = avaliarPortasTcp([PRONTIDAO_TCP_PORTS[0], PRONTIDAO_TCP_PORTS[0], 1234, 65535])
    expect(result.status).toBe('atencao')
    expect(result.motivo).toContain('1 de 3')
  })
})

describe('avaliarPortasUdp', () => {
  it('é sempre nao_verificado, informativo e explica a limitação', () => {
    const result = avaliarPortasUdp()
    expect(result.id).toBe('portas_udp')
    expect(result.status).toBe('nao_verificado')
    expect(result.informativo).toBe(true)
    expect(result.motivo).toContain('UDP não se conecta')
    expect(result.motivo).toContain('47998–48002')
  })
})

describe('avaliarEncoder', () => {
  it('GPU NVIDIA/AMD/Intel gera inferência ok', () => {
    for (const vendor of ['nvidia', 'amd', 'intel'] as const) {
      const result = avaliarEncoder({ vendor })
      expect(result.status).toBe('ok')
      expect(result.motivo).toContain('inferência')
      expect(result.motivo).toContain('A CONFIRMAR')
    }
  })

  it('GPU other é atenção e GPU ausente é nao_verificado', () => {
    expect(avaliarEncoder({ vendor: 'other' }).status).toBe('atencao')
    expect(avaliarEncoder({ vendor: null }).status).toBe('nao_verificado')
    expect(avaliarEncoder(null).status).toBe('nao_verificado')
  })
})

describe('avaliarRede', () => {
  it('sem resumo/amostras é nao_verificado', () => {
    expect(avaliarRede(null).status).toBe('nao_verificado')
    expect(
      avaliarRede({
        enviados: 0,
        recebidos: 0,
        perdaPercent: null,
        latenciaMediaMs: null,
        jitterMs: null
      }).status
    ).toBe('nao_verificado')
  })

  it('nenhuma resposta é nao_verificado (bloqueio de ICMP, não rede ruim)', () => {
    const result = avaliarRede({
      enviados: 4,
      recebidos: 0,
      perdaPercent: 100,
      latenciaMediaMs: null,
      jitterMs: null
    })
    expect(result.status).toBe('nao_verificado')
    expect(result.motivo).toContain('bloqueio de ping')
  })

  it('respostas saudáveis são ok', () => {
    const result = avaliarRede({
      enviados: 4,
      recebidos: 4,
      perdaPercent: 0,
      latenciaMediaMs: 12,
      jitterMs: 2
    })
    expect(result.status).toBe('ok')
  })

  it('latência alta, jitter alto e perda viram atenção', () => {
    expect(
      avaliarRede({
        enviados: 4,
        recebidos: 4,
        perdaPercent: 0,
        latenciaMediaMs: 31,
        jitterMs: 2
      }).status
    ).toBe('atencao')
    expect(
      avaliarRede({
        enviados: 4,
        recebidos: 4,
        perdaPercent: 0,
        latenciaMediaMs: 10,
        jitterMs: 11
      }).status
    ).toBe('atencao')
    expect(
      avaliarRede({
        enviados: 4,
        recebidos: 4,
        perdaPercent: 1,
        latenciaMediaMs: 10,
        jitterMs: 2
      }).status
    ).toBe('atencao')
  })

  it('jitter nulo com uma amostra não invalida a leitura de latência', () => {
    const result = avaliarRede({
      enviados: 4,
      recebidos: 1,
      perdaPercent: 75,
      latenciaMediaMs: 12,
      jitterMs: null
    })
    // Perda de 75% já é atenção; o importante é não virar ok nem nao_verificado.
    expect(result.status).toBe('atencao')
  })

  it('jitter e perda nulos não inventam atenção quando a latência está boa', () => {
    const result = avaliarRede({
      enviados: 4,
      recebidos: 4,
      perdaPercent: null,
      latenciaMediaMs: 12,
      jitterMs: null
    })
    expect(result.status).toBe('ok')
  })

  it('respostas sem latência válida é nao_verificado', () => {
    expect(
      avaliarRede({
        enviados: 4,
        recebidos: 4,
        perdaPercent: 0,
        latenciaMediaMs: null,
        jitterMs: 2
      }).status
    ).toBe('nao_verificado')
  })
})

describe('avaliarDisplayStreaming', () => {
  it('1080p60 no máximo da resolução é ok', () => {
    expect(avaliarDisplayStreaming([display()]).status).toBe('ok')
  })

  it('60 Hz quando a resolução aceita 165 Hz é atenção', () => {
    const result = avaliarDisplayStreaming([
      display({
        refreshHz: 60,
        resolutions: [{ width: 1920, height: 1080, recommended: true, refreshRates: [165, 60] }]
      })
    ])
    expect(result.status).toBe('atencao')
    expect(result.motivo).toContain('165 Hz')
  })

  it('1440p e 4K no máximo são ok', () => {
    expect(
      avaliarDisplayStreaming([
        display({
          width: 2560,
          height: 1440,
          refreshHz: 144,
          resolutions: [{ width: 2560, height: 1440, recommended: true, refreshRates: [144, 60] }]
        })
      ]).status
    ).toBe('ok')
    expect(
      avaliarDisplayStreaming([
        display({
          width: 3840,
          height: 2160,
          refreshHz: 60,
          resolutions: [{ width: 3840, height: 2160, recommended: true, refreshRates: [60] }]
        })
      ]).status
    ).toBe('ok')
  })

  it('sem monitor, sem resolução correspondente ou taxa inválida é nao_verificado', () => {
    expect(avaliarDisplayStreaming([]).status).toBe('nao_verificado')
    expect(avaliarDisplayStreaming(null).status).toBe('nao_verificado')
    expect(
      avaliarDisplayStreaming([
        display({
          width: 1920,
          height: 1080,
          resolutions: [{ width: 1280, height: 720, recommended: true, refreshRates: [60] }]
        })
      ]).status
    ).toBe('nao_verificado')
    expect(avaliarDisplayStreaming([display({ refreshHz: 0 })]).status).toBe('nao_verificado')
  })

  it('usa o primeiro monitor quando nenhum está marcado como primário', () => {
    const result = avaliarDisplayStreaming([display({ primary: false })])
    expect(result.status).toBe('ok')
  })
})

describe('avaliarDisco', () => {
  it('livre ausente é nao_verificado', () => {
    expect(avaliarDisco(null).status).toBe('nao_verificado')
    expect(avaliarDisco(undefined).status).toBe('nao_verificado')
    expect(avaliarDisco(Number.NaN).status).toBe('nao_verificado')
  })

  it('9% é atenção e 10% é ok', () => {
    expect(avaliarDisco(9).status).toBe('atencao')
    expect(avaliarDisco(10).status).toBe('ok')
  })
})

describe('avaliarTemperaturas', () => {
  it('sem leitura em nenhum sensor é nao_verificado', () => {
    expect(avaliarTemperaturas(null, null).status).toBe('nao_verificado')
    expect(avaliarTemperaturas(undefined, undefined).status).toBe('nao_verificado')
  })

  it('84 °C é ok, 85 °C é atenção e 95 °C é não pronto', () => {
    expect(avaliarTemperaturas(84, 84).status).toBe('ok')
    expect(avaliarTemperaturas(85, 80).status).toBe('atencao')
    expect(avaliarTemperaturas(95, 70).status).toBe('nao_pronto')
  })

  it('avalia o maior sensor mesmo quando o outro está ausente', () => {
    expect(avaliarTemperaturas(null, 96).status).toBe('nao_pronto')
    expect(avaliarTemperaturas(70, null).status).toBe('ok')
    expect(avaliarTemperaturas(null, 90).status).toBe('atencao')
  })
})

describe('resumirProntidao', () => {
  it('só todos ok gera pronto', () => {
    expect(resumirProntidao([statusItem('ok'), statusItem('ok')])).toBe('pronto')
  })

  it('atenção e não verificado (não informativo) viram atenção', () => {
    expect(resumirProntidao([statusItem('ok'), statusItem('atencao')])).toBe('atencao')
    expect(resumirProntidao([statusItem('ok'), statusItem('nao_verificado')])).toBe('atencao')
  })

  it('item informativo não altera o selo: todos ok + UDP informativo = pronto', () => {
    expect(resumirProntidao([statusItem('ok'), statusItem('nao_verificado', true)])).toBe('pronto')
  })

  it('informativo sozinho é pronto, mas lista vazia continua atenção', () => {
    expect(resumirProntidao([statusItem('nao_verificado', true)])).toBe('pronto')
    expect(resumirProntidao([])).toBe('atencao')
  })

  it('não pronto domina qualquer combinação', () => {
    expect(
      resumirProntidao([
        statusItem('ok'),
        statusItem('atencao'),
        statusItem('nao_verificado'),
        statusItem('nao_pronto'),
        statusItem('nao_verificado', true)
      ])
    ).toBe('nao_pronto')
  })

  it('lista vazia não é pronto', () => {
    expect(resumirProntidao([])).toBe('atencao')
  })
})

describe('comporSnapshot', () => {
  it('recalcula o selo, mantém os itens e inclui a tabela indicativa', () => {
    const snapshot = comporSnapshot({
      supported: true,
      at: '2026-12-04T12:00:00.000Z',
      itens: [statusItem('ok'), statusItem('nao_verificado')],
      alvoTipo: 'gateway',
      encoder: inferGpuEncoder('nvidia'),
      error: 'aviso'
    })
    expect(snapshot.geral).toBe('atencao')
    expect(snapshot.itens).toHaveLength(2)
    expect(snapshot.at).toBe('2026-12-04T12:00:00.000Z')
    expect(snapshot.alvoTipo).toBe('gateway')
    expect(snapshot.encoder?.tipo).toBe('NVENC')
    expect(snapshot.bitrate).toHaveLength(3)
    expect(snapshot.error).toBe('aviso')
  })

  it('sem itens fica atenção e sem data fica null', () => {
    const snapshot = comporSnapshot({ supported: false, itens: [] })
    expect(snapshot.geral).toBe('atencao')
    expect(snapshot.at).toBeNull()
    expect(snapshot.alvoTipo).toBeNull()
    expect(snapshot.encoder).toBeNull()
  })
})

describe('tabela de bitrate', () => {
  it('tem as três faixas indicativas e valores crescentes', () => {
    expect(PRONTIDAO_BITRATE_REFERENCIA.map((faixa) => faixa.id)).toEqual([
      '1080p60',
      '1440p60',
      '4k60'
    ])
    expect(PRONTIDAO_BITRATE_REFERENCIA).toMatchObject([
      { rotulo: '1080p60', minimoMbps: 10, maximoMbps: 20 },
      { rotulo: '1440p60', minimoMbps: 20, maximoMbps: 35 },
      { rotulo: '4K60', minimoMbps: 40, maximoMbps: 80 }
    ])
  })

  it('exporta as mesmas portas TCP do acesso remoto', () => {
    expect(PRONTIDAO_TCP_PORTS).toEqual([47984, 47989, 48010])
  })
})
