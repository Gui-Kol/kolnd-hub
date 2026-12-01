import { isIP } from 'net'

/**
 * Diagnóstico de rede para o Moonlight (task 06).
 *
 * O alvo vem do modelo e é hostil: só IPv4 ou hostname, sem espaços, sem
 * argumentos e com tamanho limitado. As portas são restritas às três do
 * Moonlight. `connect`/`ping` são injetados; produção usa `net.connect` e
 * `execFile('ping.exe', [...])` com o alvo como argumento separado — nunca
 * texto livre concatenado num comando.
 */

export const MOONLIGHT_TCP_PORTS = [47984, 47989, 48010] as const

export const NETWORK_TCP_TIMEOUT_MS = 1_500
export const NETWORK_PING_TIMEOUT_MS = 3_000
export const NETWORK_MAX_TARGET_LENGTH = 253

const HOST_LABEL = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)$/
const IPV4_SHAPE = /^\d{1,3}(?:\.\d{1,3}){3}$/
const INVALID_TARGET =
  'Alvo inválido: use um IPv4 ou hostname com apenas letras, números, ponto e hífen.'

/** Valida e normaliza o alvo antes de qualquer socket/comando. */
export function normalizeNetworkTarget(value: unknown): string {
  const target = typeof value === 'string' ? value.trim() : ''
  if (!target) throw new Error('Informe um IP ou hostname para diagnosticar.')
  if (target.length > NETWORK_MAX_TARGET_LENGTH) {
    throw new Error(`O alvo é longo demais (máximo ${NETWORK_MAX_TARGET_LENGTH} caracteres).`)
  }
  if (/\s/.test(target)) throw new Error('O alvo não pode conter espaços.')
  if (target.startsWith('-')) throw new Error(INVALID_TARGET)

  if (isIP(target) === 4) return target
  if (IPV4_SHAPE.test(target)) throw new Error('Endereço IPv4 inválido.')
  if (isIP(target) === 6) {
    throw new Error('Use um IPv4 ou hostname: IPv6 não é suportado neste diagnóstico.')
  }

  if (
    !/^[A-Za-z0-9.-]+$/.test(target) ||
    target.startsWith('.') ||
    target.endsWith('.') ||
    target.includes('..')
  ) {
    throw new Error(INVALID_TARGET)
  }
  if (!target.split('.').every((label) => HOST_LABEL.test(label))) {
    throw new Error(INVALID_TARGET)
  }
  return target
}

/** Lista opcional de portas, limitada estritamente às três do Moonlight. */
export function resolveNetworkPorts(value: unknown): number[] {
  if (value === undefined || value === null) return [...MOONLIGHT_TCP_PORTS]
  if (!Array.isArray(value)) {
    throw new Error('As portas precisam ser uma lista com 47984, 47989 e/ou 48010.')
  }
  if (value.length === 0) return [...MOONLIGHT_TCP_PORTS]
  if (value.length > MOONLIGHT_TCP_PORTS.length) {
    throw new Error('No máximo 3 portas: 47984, 47989 e 48010.')
  }

  const ports: number[] = []
  for (const item of value) {
    if (
      typeof item !== 'number' ||
      !Number.isInteger(item) ||
      !(MOONLIGHT_TCP_PORTS as readonly number[]).includes(item)
    ) {
      throw new Error('Porta não permitida. Use 47984, 47989 ou 48010.')
    }
    if (!ports.includes(item)) ports.push(item)
  }
  return ports
}

function clampTimeout(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(10_000, Math.max(100, Math.trunc(value)))
}

export interface NetworkDeps {
  /** `true` somente quando o TCP conectou dentro do timeout. */
  connect: (host: string, port: number, timeoutMs: number) => Promise<boolean>
  /** `true` quando o ping respondeu. */
  ping: (host: string, timeoutMs: number) => Promise<boolean>
  tcpTimeoutMs?: number
  pingTimeoutMs?: number
}

export interface NetworkDiagnosisInput {
  target: unknown
  ports?: unknown
}

export interface NetworkPortResult {
  port: number
  open: boolean
}

export interface NetworkDiagnosis {
  target: string
  tcp: NetworkPortResult[]
  openPorts: number[]
  ping: { responded: boolean }
  summary: string
}

/** Testa as portas do Moonlight e o ping, sempre com alvo validado. */
export async function diagnoseNetwork(
  deps: NetworkDeps,
  input: NetworkDiagnosisInput
): Promise<NetworkDiagnosis> {
  const target = normalizeNetworkTarget(input.target)
  const ports = resolveNetworkPorts(input.ports)
  const tcpTimeoutMs = clampTimeout(deps.tcpTimeoutMs, NETWORK_TCP_TIMEOUT_MS)
  const pingTimeoutMs = clampTimeout(deps.pingTimeoutMs, NETWORK_PING_TIMEOUT_MS)

  const [tcp, responded] = await Promise.all([
    Promise.all(
      ports.map(async (port) => {
        try {
          return { port, open: (await deps.connect(target, port, tcpTimeoutMs)) === true }
        } catch {
          return { port, open: false }
        }
      })
    ),
    deps
      .ping(target, pingTimeoutMs)
      .then((ok) => ok === true)
      .catch(() => false)
  ])

  const openPorts = tcp.filter((entry) => entry.open).map((entry) => entry.port)
  const portLabel = openPorts.length > 0 ? openPorts.join(', ') : 'nenhuma'
  return {
    target,
    tcp,
    openPorts,
    ping: { responded },
    summary:
      `Alvo ${target}: ping ${responded ? 'respondeu' : 'sem resposta'}; ` +
      `portas TCP abertas do Moonlight: ${portLabel}.`
  }
}
