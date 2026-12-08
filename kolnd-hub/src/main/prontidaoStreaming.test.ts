import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runPowerShell: vi.fn(),
  runPowerShellCommand: vi.fn()
}))

vi.mock('./hwmon/powershell', () => ({
  runPowerShell: mocks.runPowerShell,
  runPowerShellCommand: mocks.runPowerShellCommand
}))
vi.mock('./logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./store', () => ({
  getRemoteAccessPrefs: () => ({}),
  getRemoteMode: () => false,
  setRemoteMode: vi.fn(),
  setRemotePublicIp: vi.fn()
}))
vi.mock('./remoteAccess', () => ({ probeTcp: vi.fn() }))
vi.mock('./kloudGames', () => ({
  isKloudGamesRunning: vi.fn(async () => true),
  getKloudGamesStatus: vi.fn()
}))
vi.mock('./hwmon', () => ({ collectHwSnapshot: vi.fn() }))
vi.mock('./saude-discos', () => ({ getSaudeDiscos: vi.fn() }))

import { logger } from './logger'
import { getGatewayLocal } from './redeDns'
import {
  PRONTIDAO_SERVICE_SCRIPT,
  checkProntidao,
  type ProntidaoDeps,
  type ProntidaoHardware
} from './prontidaoStreaming'
import {
  PRONTIDAO_TCP_PORTS,
  type ProntidaoAlvo,
  type ProntidaoRedeResumo
} from '../shared/prontidao-streaming'

const HARDWARE: ProntidaoHardware = {
  gpuVendor: 'nvidia',
  gpuModel: 'GeForce RTX 4070',
  vramTotalMb: 12_288,
  cpuTempC: 60,
  gpuTempC: 70
}

function redeSaudavel(): ProntidaoRedeResumo {
  return {
    enviados: 4,
    recebidos: 4,
    perdaPercent: 0,
    latenciaMediaMs: 10,
    jitterMs: 2
  }
}

function deps(overrides: Partial<ProntidaoDeps> = {}): ProntidaoDeps {
  return {
    readServiceState: async () => 'running',
    readProcess: async () => true,
    readTcpPorts: async () => [...PRONTIDAO_TCP_PORTS],
    readHardware: async () => HARDWARE,
    readDiskFree: async () => 50,
    measureNetwork: async () => redeSaudavel(),
    ...overrides
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('PRONTIDAO_SERVICE_SCRIPT', () => {
  it('só lê o serviço, devolve MISSING ou o estado por código e não altera nada', () => {
    expect(PRONTIDAO_SERVICE_SCRIPT).toContain("Get-Service -Name 'KLOUD_GAMESsvc'")
    expect(PRONTIDAO_SERVICE_SCRIPT).toContain('"MISSING"')
    expect(PRONTIDAO_SERVICE_SCRIPT).toContain('[int]$s.Status')
    expect(PRONTIDAO_SERVICE_SCRIPT).not.toMatch(
      /Stop-Service|Start-Service|Set-Service|RunAs|sc\.exe/i
    )
  })
})

describe('checkProntidao', () => {
  it('sucesso completo devolve todos os itens, encoder inferido e selo honesto', async () => {
    const snapshot = await checkProntidao(undefined, deps())

    expect(snapshot.supported).toBe(process.platform === 'win32')
    expect(snapshot.at).not.toBeNull()
    expect(snapshot.alvoTipo).toBe('gateway')
    expect(snapshot.encoder?.tipo).toBe('NVENC')
    expect(snapshot.bitrate).toHaveLength(3)
    expect(snapshot.itens.map((entry) => entry.id)).toEqual([
      'servico',
      'processo',
      'portas_tcp',
      'portas_udp',
      'encoder',
      'rede',
      'disco',
      'temperatura'
    ])
    expect(snapshot.itens.find((entry) => entry.id === 'servico')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'processo')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'portas_tcp')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'rede')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'disco')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'temperatura')?.status).toBe('ok')
    // UDP é sempre não verificado, mas é informativo (limitação permanente):
    // não pode impedir o selo "pronto" quando tudo o que dá para verificar está ok.
    const udp = snapshot.itens.find((entry) => entry.id === 'portas_udp')
    expect(udp?.status).toBe('nao_verificado')
    expect(udp?.informativo).toBe(true)
    expect(snapshot.geral).toBe('pronto')
  })

  it('parâmetro inválido devolve erro sem rodar nenhuma sonda', async () => {
    const readServiceState = vi.fn(async () => 'running' as const)
    const readProcess = vi.fn(async () => true)
    const readTcpPorts = vi.fn(async () => [])
    const readHardware = vi.fn(async () => null)
    const readDiskFree = vi.fn(async () => null)
    const measureNetwork = vi.fn(async () => null)

    const snapshot = await checkProntidao(
      { alvo: { tipo: 'manual', ip: 'example.com' } },
      { readServiceState, readProcess, readTcpPorts, readHardware, readDiskFree, measureNetwork }
    )

    expect(snapshot.error).toBeTruthy()
    expect(snapshot.at).toBeNull()
    expect(snapshot.itens).toEqual([])
    expect(snapshot.geral).toBe('atencao')
    expect(snapshot.encoder).toBeNull()
    for (const fake of [
      readServiceState,
      readProcess,
      readTcpPorts,
      readHardware,
      readDiskFree,
      measureNetwork
    ]) {
      expect(fake).not.toHaveBeenCalled()
    }
  })

  it('serviço ausente vira atenção com instrução de reinstalar pelo Hub', async () => {
    const snapshot = await checkProntidao(
      undefined,
      deps({ readServiceState: async () => 'missing' })
    )
    const item = snapshot.itens.find((entry) => entry.id === 'servico')
    expect(item?.status).toBe('atencao')
    expect(item?.acao).toContain('Instale ou reinstale o Kloud Games pelo Hub')
  })

  it('todas as portas fechadas viram atenção, nunca não pronto', async () => {
    const snapshot = await checkProntidao(undefined, deps({ readTcpPorts: async () => [] }))
    const item = snapshot.itens.find((entry) => entry.id === 'portas_tcp')
    expect(item?.status).toBe('atencao')
    expect(snapshot.geral).toBe('atencao')
  })

  it('hardware nulo deixa encoder e temperatura não verificados sem derrubar o resto', async () => {
    const snapshot = await checkProntidao(undefined, deps({ readHardware: async () => null }))
    expect(snapshot.itens.find((entry) => entry.id === 'encoder')?.status).toBe('nao_verificado')
    expect(snapshot.itens.find((entry) => entry.id === 'temperatura')?.status).toBe(
      'nao_verificado'
    )
    expect(snapshot.encoder).toBeNull()
    expect(snapshot.itens.find((entry) => entry.id === 'servico')?.status).toBe('ok')
  })

  it('uma sonda rejeitada não derruba as demais', async () => {
    const snapshot = await checkProntidao(
      undefined,
      deps({
        readHardware: async () => {
          throw new Error('sem driver')
        },
        readProcess: async () => {
          throw new Error('tasklist falhou')
        },
        readDiskFree: async () => {
          throw new Error('disco falhou')
        }
      })
    )

    expect(snapshot.itens.find((entry) => entry.id === 'encoder')?.status).toBe('nao_verificado')
    expect(snapshot.itens.find((entry) => entry.id === 'temperatura')?.status).toBe(
      'nao_verificado'
    )
    expect(snapshot.itens.find((entry) => entry.id === 'processo')?.status).toBe('nao_verificado')
    expect(snapshot.itens.find((entry) => entry.id === 'disco')?.status).toBe('nao_verificado')
    expect(snapshot.itens.find((entry) => entry.id === 'servico')?.status).toBe('ok')
    expect(snapshot.itens.find((entry) => entry.id === 'portas_tcp')?.status).toBe('ok')
  })

  it('ping sem resposta é não verificado, não conclusão de rede ruim', async () => {
    const snapshot = await checkProntidao(
      undefined,
      deps({
        measureNetwork: async () => ({
          enviados: 4,
          recebidos: 0,
          perdaPercent: 100,
          latenciaMediaMs: null,
          jitterMs: null
        })
      })
    )
    const item = snapshot.itens.find((entry) => entry.id === 'rede')
    expect(item?.status).toBe('nao_verificado')
    expect(item?.motivo).toContain('bloqueio de ping')
  })

  it('gateway nulo deixa rede não verificada e preserva o tipo de alvo', async () => {
    const snapshot = await checkProntidao(
      { alvo: { tipo: 'gateway' } },
      deps({ measureNetwork: async () => null })
    )
    expect(snapshot.alvoTipo).toBe('gateway')
    expect(snapshot.itens.find((entry) => entry.id === 'rede')?.status).toBe('nao_verificado')
  })

  it('temperatura crítica deixa o selo geral não pronto', async () => {
    const snapshot = await checkProntidao(
      undefined,
      deps({
        readHardware: async () => ({ ...HARDWARE, cpuTempC: 96 })
      })
    )
    expect(snapshot.itens.find((entry) => entry.id === 'temperatura')?.status).toBe('nao_pronto')
    expect(snapshot.geral).toBe('nao_pronto')
  })

  it('alvo manual chega ao probe, mas o IP não aparece no snapshot nem no log', async () => {
    const ip = '192.168.1.77'
    const alvos: ProntidaoAlvo[] = []
    const snapshot = await checkProntidao(
      { alvo: { tipo: 'manual', ip } },
      deps({
        measureNetwork: async (alvo) => {
          alvos.push(alvo)
          return redeSaudavel()
        }
      })
    )

    expect(alvos).toEqual([{ tipo: 'manual', ip }])
    expect(snapshot.alvoTipo).toBe('manual')
    expect(JSON.stringify(snapshot)).not.toContain(ip)
    expect(snapshot.itens.some((entry) => entry.motivo.includes(ip))).toBe(false)

    const loggerMock = vi.mocked(logger)
    const logged = JSON.stringify([
      ...loggerMock.info.mock.calls,
      ...loggerMock.warn.mock.calls,
      ...loggerMock.error.mock.calls,
      ...loggerMock.debug.mock.calls
    ])
    expect(logged).not.toContain(ip)
  })

  it('IP manual inválido nem chega ao probe quando injetado direto', async () => {
    const measureNetwork = vi.fn(async () => redeSaudavel())
    const snapshot = await checkProntidao(
      { alvo: { tipo: 'manual', ip: '2001:db8::1' } },
      deps({ measureNetwork })
    )
    expect(snapshot.error).toBeTruthy()
    expect(measureNetwork).not.toHaveBeenCalled()
  })
})

describe('getGatewayLocal', () => {
  it('reaproveita a leitura de adaptadores/rotas e devolve o gateway IPv4', async () => {
    mocks.runPowerShell.mockResolvedValue({
      stdout: JSON.stringify({
        adapters: [
          {
            InterfaceIndex: 5,
            InterfaceAlias: 'Ethernet',
            InterfaceDescription: 'Realtek',
            ServerAddresses: []
          }
        ],
        routes: [
          {
            InterfaceIndex: 5,
            NextHop: '192.168.0.1',
            RouteMetric: 10,
            DestinationPrefix: '0.0.0.0/0'
          }
        ]
      }),
      stderr: '',
      code: 0,
      timedOut: false
    })

    await expect(getGatewayLocal(1234)).resolves.toBe('192.168.0.1')
    expect(mocks.runPowerShell).toHaveBeenCalledTimes(1)
    expect(mocks.runPowerShell.mock.calls[0][1]).toBe(1234)
  })

  it('falha/timeout ou gateway inválido devolve null', async () => {
    mocks.runPowerShell.mockResolvedValueOnce({
      stdout: '',
      stderr: '',
      code: null,
      timedOut: true
    })
    await expect(getGatewayLocal()).resolves.toBeNull()

    mocks.runPowerShell.mockResolvedValueOnce({
      stdout: JSON.stringify({
        adapters: [
          {
            InterfaceIndex: 7,
            InterfaceAlias: 'Wi-Fi',
            InterfaceDescription: 'Intel',
            ServerAddresses: []
          }
        ],
        routes: [
          {
            InterfaceIndex: 7,
            NextHop: '0.0.0.0',
            RouteMetric: 5,
            DestinationPrefix: '0.0.0.0/0'
          }
        ]
      }),
      stderr: '',
      code: 0,
      timedOut: false
    })
    await expect(getGatewayLocal()).resolves.toBeNull()
  })
})
