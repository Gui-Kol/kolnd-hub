import { describe, expect, it } from 'vitest'
import {
  calcularMediana,
  calcularPercentil,
  classificarAdaptadorVirtual,
  escolherAdaptadorPrincipal,
  escolherGateway,
  isValidIpv4,
  mesmosServidores,
  normalizeRedeDnsAdapters,
  normalizeRedeDnsApplyParams,
  normalizeRedeDnsBackup,
  normalizeRedeDnsPrefs,
  normalizeRedeDnsRoutes,
  parseRedeDnsAdaptersJson,
  parseRedeDnsPingJson,
  parseRedeDnsReadJson,
  parseRedeDnsRoutesJson,
  rankearDns,
  resumirRedeDnsCandidato,
  resumirRedeDnsPing,
  type RedeDnsResultado
} from './redeDns'

describe('isValidIpv4', () => {
  it('aceita IPv4 estrito e recusa o resto', () => {
    expect(isValidIpv4('1.1.1.1')).toBe(true)
    expect(isValidIpv4('255.255.255.255')).toBe(true)
    expect(isValidIpv4('0.0.0.0')).toBe(true)
    expect(isValidIpv4('256.1.1.1')).toBe(false)
    expect(isValidIpv4('1.1.1')).toBe(false)
    expect(isValidIpv4(' 1.1.1.1')).toBe(false)
    expect(isValidIpv4('1.1.1.1 ')).toBe(false)
    expect(isValidIpv4('2001:db8::1')).toBe(false)
    expect(isValidIpv4('example.com')).toBe(false)
    expect(isValidIpv4(123)).toBe(false)
  })
})

describe('adaptadores e adaptadores virtuais', () => {
  it('detecta ZeroTier, Hyper-V, VPN e loopback no alias/descrição', () => {
    expect(classificarAdaptadorVirtual('ZeroTier One [abc]', '').virtual).toBe(true)
    expect(classificarAdaptadorVirtual('vEthernet (Default Switch)', 'Hyper-V').virtual).toBe(true)
    expect(classificarAdaptadorVirtual('VPN Kloud', 'WireGuard Tunnel').virtual).toBe(true)
    expect(classificarAdaptadorVirtual('Loopback', '').virtual).toBe(true)
    expect(classificarAdaptadorVirtual('Ethernet', 'Intel I219-V').virtual).toBe(false)
    expect(classificarAdaptadorVirtual('Wi-Fi', 'Intel AX200').virtual).toBe(false)
  })

  it('normaliza objeto único, índice textual e descarta IP inválido', () => {
    const adapters = normalizeRedeDnsAdapters({
      InterfaceIndex: '12',
      InterfaceAlias: 'Ethernet',
      InterfaceDescription: 'Realtek',
      ServerAddresses: ['1.1.1.1', '2001:db8::1', 'não-é-ip', '8.8.8.8']
    })
    expect(adapters).toEqual([
      {
        index: 12,
        alias: 'Ethernet',
        descricao: 'Realtek',
        enderecos: ['1.1.1.1', '8.8.8.8'],
        virtual: false
      }
    ])
  })

  it('lista virtuais com motivo e mantém físico sem servidor (DHCP)', () => {
    const adapters = normalizeRedeDnsAdapters([
      {
        InterfaceIndex: 3,
        InterfaceAlias: 'ZeroTier One',
        InterfaceDescription: 'ZeroTier Virtual Port',
        ServerAddresses: []
      },
      {
        InterfaceIndex: 4,
        InterfaceAlias: 'Wi-Fi',
        InterfaceDescription: 'Intel AX200',
        ServerAddresses: []
      },
      { InterfaceIndex: 'x', InterfaceAlias: 'Inválido' },
      { InterfaceIndex: 4, InterfaceAlias: 'Duplicado' }
    ])

    expect(adapters).toHaveLength(2)
    expect(adapters[0].virtual).toBe(true)
    expect(adapters[1].virtual).toBe(false)
    expect(adapters[1].enderecos).toEqual([])
    expect(adapters[0].motivoIgnorado).toContain('ZeroTier')
  })

  it('parse tolerante aceita BOM e devolve null para lixo', () => {
    const json = '\uFEFF[{"InterfaceIndex":1,"InterfaceAlias":"Ethernet"}]'
    expect(parseRedeDnsAdaptersJson(json)).toHaveLength(1)
    expect(parseRedeDnsAdaptersJson('não é json')).toBeNull()
    expect(parseRedeDnsAdaptersJson('')).toBeNull()
  })
})

describe('rotas e gateway', () => {
  const routes = normalizeRedeDnsRoutes([
    {
      InterfaceIndex: 10,
      NextHop: '192.168.0.1',
      RouteMetric: '50',
      DestinationPrefix: '0.0.0.0/0'
    },
    { InterfaceIndex: 10, NextHop: '192.168.0.2', RouteMetric: 25, DestinationPrefix: '0.0.0.0/0' },
    { InterfaceIndex: 11, NextHop: '0.0.0.0', RouteMetric: 1, DestinationPrefix: '0.0.0.0/0' },
    { InterfaceIndex: 12, NextHop: '2001:db8::1', RouteMetric: 1, DestinationPrefix: '::/0' },
    { InterfaceIndex: 'x', NextHop: '10.0.0.1' }
  ])

  it('descarta next hop inválido/0.0.0.0 e normaliza métrica', () => {
    expect(routes).toHaveLength(2)
    expect(routes[0]).toMatchObject({ interfaceIndex: 10, nextHop: '192.168.0.1', metric: 50 })
    expect(routes[1]).toMatchObject({ interfaceIndex: 10, nextHop: '192.168.0.2', metric: 25 })
  })

  it('escolhe o gateway de menor métrica por interface', () => {
    expect(escolherGateway(routes, 10)).toBe('192.168.0.2')
    expect(escolherGateway(routes, 11)).toBeNull()
    expect(escolherGateway(routes, 99)).toBeNull()
  })

  it('prefere adaptador físico com gateway e ignora virtuais', () => {
    const adapters = normalizeRedeDnsAdapters([
      { InterfaceIndex: 2, InterfaceAlias: 'ZeroTier One', ServerAddresses: [] },
      { InterfaceIndex: 5, InterfaceAlias: 'Ethernet 2', ServerAddresses: ['1.1.1.1'] },
      { InterfaceIndex: 9, InterfaceAlias: 'Wi-Fi', ServerAddresses: ['8.8.8.8'] }
    ])
    const comGateway = normalizeRedeDnsRoutes([
      { InterfaceIndex: 9, NextHop: '192.168.1.1', RouteMetric: 10 }
    ])
    const principal = escolherAdaptadorPrincipal(adapters, comGateway)
    expect(principal?.index).toBe(9)
  })

  it('sem gateway, cai no menor índice físico', () => {
    const adapters = normalizeRedeDnsAdapters([
      { InterfaceIndex: 7, InterfaceAlias: 'Wi-Fi' },
      { InterfaceIndex: 4, InterfaceAlias: 'Ethernet' }
    ])
    expect(escolherAdaptadorPrincipal(adapters, [])?.index).toBe(4)
    expect(escolherAdaptadorPrincipal([], [])).toBeNull()
  })

  it('parse de rotas devolve null para lixo e aceita objeto único', () => {
    expect(parseRedeDnsRoutesJson('{')).toBeNull()
    const única = parseRedeDnsRoutesJson(
      JSON.stringify({ InterfaceIndex: 1, NextHop: '10.0.0.1', RouteMetric: 5 })
    )
    expect(única).toHaveLength(1)
  })

  it('parse combinado separa adapters/routes e aceita lista crua', () => {
    const combinado = parseRedeDnsReadJson(
      JSON.stringify({
        adapters: [{ InterfaceIndex: 1, InterfaceAlias: 'Ethernet' }],
        routes: [{ InterfaceIndex: 1, NextHop: '10.0.0.1', RouteMetric: 0 }]
      })
    )
    expect(combinado?.adapters).toHaveLength(1)
    expect(combinado?.routes).toHaveLength(1)

    const cru = parseRedeDnsReadJson(
      JSON.stringify([{ InterfaceIndex: 2, InterfaceAlias: 'Wi-Fi' }])
    )
    expect(cru?.adapters).toHaveLength(1)
    expect(cru?.routes).toEqual([])
    expect(parseRedeDnsReadJson('x')).toBeNull()
  })
})

describe('ping (gateway)', () => {
  it('usa propriedades, conta perda e calcula jitter', () => {
    const resumo = resumirRedeDnsPing([
      { StatusCode: 0, Latency: 10 },
      { Status: 'Success', ResponseTime: 20 },
      { Status: 'Timeout', Latency: null }
    ])
    expect(resumo.enviados).toBe(3)
    expect(resumo.recebidos).toBe(2)
    expect(resumo.perdaPercent).toBeCloseTo(33.3, 1)
    expect(resumo.latenciaMediaMs).toBe(15)
    expect(resumo.jitterMs).toBe(10)
  })

  it('sem amostras devolve tudo null e não inventa zero', () => {
    expect(resumirRedeDnsPing([])).toEqual({
      enviados: 0,
      recebidos: 0,
      perdaPercent: null,
      latenciaMediaMs: null,
      jitterMs: null
    })
    expect(parseRedeDnsPingJson('lixo')).toBeNull()
  })

  it('aceita objeto único e RoundtripTime (PS7)', () => {
    const resumo = parseRedeDnsPingJson(JSON.stringify({ Status: 'Success', RoundtripTime: 5 }))
    expect(resumo?.recebidos).toBe(1)
    expect(resumo?.perdaPercent).toBe(0)
    expect(resumo?.jitterMs).toBeNull()
  })
})

describe('mediana, percentil e ranking', () => {
  it('calcula mediana ímpar/par e p95 por posto mais próximo', () => {
    expect(calcularMediana([30, 10, 20])).toBe(20)
    expect(calcularMediana([10, 20, 30, 40])).toBe(25)
    expect(calcularMediana([])).toBeNull()
    expect(calcularPercentil([1, 2, 3, 4, 5, 6, 7, 8, 9], 0.95)).toBe(9)
    expect(calcularPercentil([50], 0.95)).toBe(50)
    expect(calcularPercentil([], 0.95)).toBeNull()
  })

  it('resume candidato com mediana/p95/sucesso', () => {
    const resultado = resumirRedeDnsCandidato({
      id: 'cloudflare',
      nome: 'Cloudflare',
      servidores: ['1.1.1.1', '1.0.0.1'],
      latenciasMs: [10, 20, 30],
      falhas: 1
    })
    expect(resultado.medianaMs).toBe(20)
    expect(resultado.p95Ms).toBe(30)
    expect(resultado.sucesso).toBe(0.75)
    expect(resultado.consultas).toBe(4)
  })

  it('ordena por sucesso e mediana, com falha total no fim', () => {
    const entrada: RedeDnsResultado[] = [
      {
        id: 'google',
        nome: 'Google',
        servidores: [],
        medianaMs: 50,
        p95Ms: 60,
        sucesso: 1,
        consultas: 9
      },
      {
        id: 'quad9',
        nome: 'Quad9',
        servidores: [],
        medianaMs: null,
        p95Ms: null,
        sucesso: 0,
        consultas: 9
      },
      {
        id: 'cloudflare',
        nome: 'Cloudflare',
        servidores: [],
        medianaMs: 20,
        p95Ms: 30,
        sucesso: 1,
        consultas: 9
      },
      {
        id: 'opendns',
        nome: 'OpenDNS',
        servidores: [],
        medianaMs: 5,
        p95Ms: 8,
        sucesso: 0.5,
        consultas: 9
      }
    ]
    const ranking = rankearDns(entrada)
    expect(ranking.resultados.map((r) => r.id)).toEqual([
      'cloudflare',
      'google',
      'opendns',
      'quad9'
    ])
    expect(ranking.melhor).toBe('cloudflare')
    // Entrada original não é mutada.
    expect(entrada[0].id).toBe('google')
  })

  it('empate de sucesso prioriza mediana menor e melhor ignora falha total', () => {
    const ranking = rankearDns([
      {
        id: 'google',
        nome: 'Google',
        servidores: [],
        medianaMs: 40,
        p95Ms: 50,
        sucesso: 1,
        consultas: 9
      },
      {
        id: 'cloudflare',
        nome: 'Cloudflare',
        servidores: [],
        medianaMs: 12,
        p95Ms: 20,
        sucesso: 1,
        consultas: 9
      }
    ])
    expect(ranking.resultados[0].id).toBe('cloudflare')
    expect(ranking.melhor).toBe('cloudflare')

    const todosFalharam = rankearDns([
      {
        id: 'atual',
        nome: 'Atual',
        servidores: [],
        medianaMs: null,
        p95Ms: null,
        sucesso: 0,
        consultas: 9
      }
    ])
    expect(todosFalharam.melhor).toBeNull()
  })
})

describe('aplicar: validação de parâmetros', () => {
  it('aceita somente { adapterIndex, servers } válidos e deduplica IPs', () => {
    expect(
      normalizeRedeDnsApplyParams({
        adapterIndex: 12,
        servers: ['1.1.1.1', '1.0.0.1', '1.1.1.1']
      })
    ).toEqual({ adapterIndex: 12, servers: ['1.1.1.1', '1.0.0.1'] })
  })

  it('recusa chaves extras, índice não inteiro e IP inválido', () => {
    expect(
      normalizeRedeDnsApplyParams({ adapterIndex: 1, servers: ['1.1.1.1'], extra: true })
    ).toBeNull()
    expect(normalizeRedeDnsApplyParams({ adapterIndex: '1', servers: ['1.1.1.1'] })).toBeNull()
    expect(normalizeRedeDnsApplyParams({ adapterIndex: 1.5, servers: ['1.1.1.1'] })).toBeNull()
    expect(normalizeRedeDnsApplyParams({ adapterIndex: 1, servers: ['não-é-ip'] })).toBeNull()
    expect(normalizeRedeDnsApplyParams({ adapterIndex: 1, servers: [] })).toBeNull()
    expect(normalizeRedeDnsApplyParams({ servers: ['1.1.1.1'] })).toBeNull()
    expect(normalizeRedeDnsApplyParams(null)).toBeNull()
  })

  it('respeita o teto de 4 servidores', () => {
    expect(
      normalizeRedeDnsApplyParams({
        adapterIndex: 2,
        servers: ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4']
      })
    ).not.toBeNull()
    expect(
      normalizeRedeDnsApplyParams({
        adapterIndex: 2,
        servers: ['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9']
      })
    ).toBeNull()
  })
})

describe('backup persistido (redeDns)', () => {
  const backupValido = {
    adapterIndex: 12,
    adapterAlias: 'Ethernet',
    servers: ['1.1.1.1', '1.0.0.1'],
    at: '2026-12-04T12:00:00.000Z'
  }

  it('normaliza backup completo e preserva automático (servers vazio)', () => {
    expect(normalizeRedeDnsBackup(backupValido)).toEqual(backupValido)
    expect(normalizeRedeDnsBackup({ ...backupValido, servers: [] })).toMatchObject({ servers: [] })
  })

  it('recusa backup com IP, índice ou data inválidos', () => {
    expect(normalizeRedeDnsBackup({ ...backupValido, servers: ['999.1.1.1'] })).toBeNull()
    expect(normalizeRedeDnsBackup({ ...backupValido, adapterIndex: '12' })).toBeNull()
    expect(normalizeRedeDnsBackup({ ...backupValido, at: 'ontem' })).toBeNull()
    expect(normalizeRedeDnsBackup(null)).toBeNull()
  })

  it('preenche alias ausente e o default não tem backup', () => {
    expect(normalizeRedeDnsBackup({ ...backupValido, adapterAlias: '' })?.adapterAlias).toBe(
      'Adaptador 12'
    )
    expect(normalizeRedeDnsPrefs(undefined)).toEqual({ backup: null })
    expect(normalizeRedeDnsPrefs({ backup: backupValido }).backup).toEqual(backupValido)
    expect(normalizeRedeDnsPrefs({ backup: { inválido: true } }).backup).toBeNull()
  })
})

describe('mesmosServidores', () => {
  it('compara conjuntos ignorando ordem e duplicatas', () => {
    expect(mesmosServidores(['1.1.1.1', '1.0.0.1'], ['1.0.0.1', '1.1.1.1', '1.1.1.1'])).toBe(true)
    expect(mesmosServidores(['1.1.1.1'], ['1.0.0.1'])).toBe(false)
    expect(mesmosServidores([], [])).toBe(true)
    expect(mesmosServidores(['1.1.1.1'], [])).toBe(false)
  })
})
