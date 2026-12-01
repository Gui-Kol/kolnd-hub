import { describe, expect, it, vi } from 'vitest'
import {
  MOONLIGHT_TCP_PORTS,
  NETWORK_PING_TIMEOUT_MS,
  NETWORK_TCP_TIMEOUT_MS,
  diagnoseNetwork,
  normalizeNetworkTarget,
  resolveNetworkPorts
} from './networkDiagnostics'

describe('normalizeNetworkTarget', () => {
  it('aceita IPv4 e hostnames e remove espaços externos', () => {
    expect(normalizeNetworkTarget('  192.168.1.10 ')).toBe('192.168.1.10')
    expect(normalizeNetworkTarget('meu-pc.local')).toBe('meu-pc.local')
    expect(normalizeNetworkTarget('PC-KOLND')).toBe('PC-KOLND')
  })

  it('recusa vazio, espaços, argumentos e formas inválidas', () => {
    for (const value of [
      '',
      '   ',
      '192.168.1.10 -t',
      'host;calc',
      'host&whoami',
      '-target',
      '999.1.1.1',
      'host..local',
      '.host',
      'host.',
      'host_name',
      'a'.repeat(254)
    ]) {
      expect(() => normalizeNetworkTarget(value)).toThrow()
    }
    expect(() => normalizeNetworkTarget(42)).toThrow(/Informe um IP/)
    expect(() => normalizeNetworkTarget('::1')).toThrow(/IPv6/)
  })
})

describe('resolveNetworkPorts', () => {
  it('usa as três portas do Moonlight por padrão e aceita subconjunto', () => {
    expect(resolveNetworkPorts(undefined)).toEqual([...MOONLIGHT_TCP_PORTS])
    expect(resolveNetworkPorts([])).toEqual([...MOONLIGHT_TCP_PORTS])
    expect(resolveNetworkPorts([47984])).toEqual([47984])
    expect(resolveNetworkPorts([48010, 47984, 48010])).toEqual([48010, 47984])
  })

  it('recusa porta fora da allowlist e lista acima de 3', () => {
    expect(() => resolveNetworkPorts([80])).toThrow(/Porta não permitida/)
    expect(() => resolveNetworkPorts(['47984'])).toThrow(/Porta não permitida/)
    expect(() => resolveNetworkPorts([47984.5])).toThrow(/Porta não permitida/)
    expect(() => resolveNetworkPorts([47984, 47989, 48010, 47984])).toThrow(/No máximo 3/)
    expect(() => resolveNetworkPorts('47984')).toThrow(/lista/)
  })
})

describe('diagnoseNetwork', () => {
  it('testa as três portas e o ping com timeouts curtos', async () => {
    const connect = vi.fn(async (_host: string, port: number, _timeoutMs: number) => port !== 47989)
    const ping = vi.fn(async () => true)

    const result = await diagnoseNetwork({ connect, ping }, { target: ' 192.168.1.10 ' })

    expect(result.target).toBe('192.168.1.10')
    expect(result.tcp).toEqual([
      { port: 47984, open: true },
      { port: 47989, open: false },
      { port: 48010, open: true }
    ])
    expect(result.openPorts).toEqual([47984, 48010])
    expect(result.ping).toEqual({ responded: true })
    expect(result.summary).toContain('ping respondeu')
    expect(result.summary).toContain('47984, 48010')
    expect(ping).toHaveBeenCalledWith('192.168.1.10', NETWORK_PING_TIMEOUT_MS)
    for (const call of connect.mock.calls) {
      expect(call[2]).toBe(NETWORK_TCP_TIMEOUT_MS)
    }
  })

  it('respeita portas pedidas e timeouts injetados', async () => {
    const connect = vi.fn(async () => true)
    const ping = vi.fn(async () => false)

    const result = await diagnoseNetwork(
      { connect, ping, tcpTimeoutMs: 500, pingTimeoutMs: 700 },
      { target: 'meu-pc.local', ports: [48010] }
    )

    expect(result.tcp).toEqual([{ port: 48010, open: true }])
    expect(result.ping).toEqual({ responded: false })
    expect(result.summary).toContain('sem resposta')
    expect(connect).toHaveBeenCalledWith('meu-pc.local', 48010, 500)
    expect(ping).toHaveBeenCalledWith('meu-pc.local', 700)
  })

  it('transforma erro de conexão em porta fechada e ping sem resposta', async () => {
    const result = await diagnoseNetwork(
      {
        connect: async () => {
          throw new Error('ECONNREFUSED')
        },
        ping: async () => {
          throw new Error('timeout')
        }
      },
      { target: '192.168.1.10', ports: [47984] }
    )

    expect(result.tcp).toEqual([{ port: 47984, open: false }])
    expect(result.openPorts).toEqual([])
    expect(result.ping).toEqual({ responded: false })
    expect(result.summary).toContain('nenhuma')
  })

  it('recusa alvo/porta inválidos antes de abrir socket ou executar ping', async () => {
    const connect = vi.fn(async () => true)
    const ping = vi.fn(async () => true)

    await expect(diagnoseNetwork({ connect, ping }, { target: '192.168.1.10 -t' })).rejects.toThrow(
      /espaços|Alvo inválido/
    )
    await expect(
      diagnoseNetwork({ connect, ping }, { target: 'host', ports: [80] })
    ).rejects.toThrow(/Porta não permitida/)
    expect(connect).not.toHaveBeenCalled()
    expect(ping).not.toHaveBeenCalled()
  })
})
