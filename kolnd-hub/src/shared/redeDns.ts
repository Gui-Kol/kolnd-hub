// Tipos e funções puras da aba "Rede e DNS" (Meu PC).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `saude-discos.ts`). Quem executa PowerShell/rede é o main; o
// renderer só formata o que recebe.
//
// Regras centrais:
// - adaptadores virtuais (ZeroTier, Hyper-V, VPN...) são apenas LISTADOS como
//   ignorados; nenhuma função daqui devolve `false` para eles por omissão;
// - domínio consultado é sempre neutro (constante abaixo) — nada do usuário
//   entra nem sai por aqui;
// - campo sem medição NUNCA vira número inventado: `null` + motivo na UI.

/** Teto de servidores DNS aceitos por adaptador (IPv4). */
export const REDE_DNS_MAX_SERVIDORES = 4
/** Teto defensivo de adaptadores listados — saída do PowerShell não é confiável. */
export const REDE_DNS_MAX_ADAPTADORES = 48

/** Domínios neutros usados só para medir tempo de resolução. */
export const REDE_DNS_DOMINIOS_NEUTROS = ['example.com', 'cloudflare.com', 'wikipedia.org'] as const

/** Amostras por domínio em cada candidato (3 × 3 domínios = 9 consultas). */
export const REDE_DNS_AMOSTRAS_POR_DOMINIO = 3

/** Identificador estável de um candidato a resolvedor. */
export type RedeDnsProvedorId = 'cloudflare' | 'google' | 'quad9' | 'opendns' | 'atual'

export interface RedeDnsCandidatoFixo {
  id: Exclude<RedeDnsProvedorId, 'atual'>
  nome: string
  servidores: readonly string[]
}

/** Candidatos públicos comparados com o DNS atual do adaptador. */
export const REDE_DNS_CANDIDATOS_FIXOS: readonly RedeDnsCandidatoFixo[] = [
  { id: 'cloudflare', nome: 'Cloudflare', servidores: ['1.1.1.1', '1.0.0.1'] },
  { id: 'google', nome: 'Google', servidores: ['8.8.8.8', '8.8.4.4'] },
  { id: 'quad9', nome: 'Quad9', servidores: ['9.9.9.9', '149.112.112.112'] },
  { id: 'opendns', nome: 'OpenDNS', servidores: ['208.67.222.222', '208.67.220.220'] }
]

/** Adaptador IPv4 lido de `Get-DnsClientServerAddress`. */
export interface RedeDnsAdaptador {
  /** InterfaceIndex do Windows — número inteiro, nunca texto livre. */
  index: number
  alias: string
  descricao: string
  /** Servidores IPv4 configurados; [] = automático (DHCP/sem estático). */
  enderecos: string[]
  /** true = ZeroTier/Hyper-V/VPN/loopback; nunca recebe alteração. */
  virtual: boolean
  /** Motivo curto exibido na UI quando `virtual === true`. */
  motivoIgnorado?: string
}

/** Rota padrão IPv4 (`0.0.0.0/0`). */
export interface RedeDnsRota {
  interfaceIndex: number
  nextHop: string
  metric: number
  destinationPrefix: string
}

/** Resumo de conectividade por ICMP (gateway). */
export interface RedeDnsPingResumo {
  enviados: number
  recebidos: number
  perdaPercent: number | null
  latenciaMediaMs: number | null
  jitterMs: number | null
}

/** Resultado medido de um candidato a resolvedor DNS. */
export interface RedeDnsResultado {
  id: RedeDnsProvedorId
  nome: string
  servidores: string[]
  /** Mediana das consultas bem-sucedidas; null quando nenhuma respondeu. */
  medianaMs: number | null
  /** Percentil 95 (nearest-rank) das consultas bem-sucedidas; null sem amostras. */
  p95Ms: number | null
  /** Taxa de sucesso 0–1 (bem-sucedidas / total de consultas). */
  sucesso: number
  /** Total de consultas disparadas (sucesso + falha). */
  consultas: number
}

export interface RedeDnsRanking {
  /** Ordenado: sucesso desc → mediana asc; falha total por último. */
  resultados: RedeDnsResultado[]
  /** Primeiro candidato com sucesso; null quando nenhum respondeu. */
  melhor: RedeDnsProvedorId | null
}

/** Card de gateway padrão. */
export interface RedeDnsGateway {
  endereco: string
  latenciaMs: number | null
  perdaPercent: number | null
  jitterMs: number | null
}

/** Card de conectividade TCP (endpoints neutros, sem HTTP). */
export interface RedeDnsInternet {
  latenciaMs: number | null
  perdaPercent: number | null
  amostras: number
}

/** Card de DNS: resumo do melhor candidato medido. */
export interface RedeDnsDnsCard {
  provedor: string
  medianaMs: number | null
  p95Ms: number | null
  sucesso: number
  consultas: number
}

export interface RedeDnsConexao {
  gateway: RedeDnsGateway | null
  internet: RedeDnsInternet
  dns: RedeDnsDnsCard | null
}

/** Retorno de `rede-dns:test`. */
export interface RedeDnsTeste {
  /** false fora do Windows — a UI mostra o aviso e desabilita os botões. */
  supported: boolean
  at: string | null
  adapters: RedeDnsAdaptador[]
  /** InterfaceIndex do adaptador físico principal (usado nos cards e no aplicar). */
  principal: number | null
  conexao: RedeDnsConexao | null
  ranking: RedeDnsResultado[]
  melhor: RedeDnsProvedorId | null
  error?: string
}

/** Backup local da configuração anterior do adaptador (chave `redeDns`). */
export interface RedeDnsBackup {
  adapterIndex: number
  adapterAlias: string
  /** [] = adaptador estava em automático (DHCP); desfazer faz ResetServerAddresses. */
  servers: string[]
  /** ISO de quando o backup foi feito. */
  at: string
}

export interface RedeDnsPrefs {
  backup: RedeDnsBackup | null
}

/** Parâmetros aceitos por `rede-dns:apply` (validados antes do PowerShell). */
export interface RedeDnsApplyParams {
  adapterIndex: number
  servers: string[]
}

/** Retorno de `rede-dns:status`. */
export interface RedeDnsStatus {
  supported: boolean
  at: string | null
  adapters: RedeDnsAdaptador[]
  backup: RedeDnsBackup | null
  error?: string
}

/** Retorno de `rede-dns:apply` e `rede-dns:undo`. */
export interface RedeDnsAcaoResultado {
  success: boolean
  error?: string
  backup?: RedeDnsBackup | null
  servers?: string[]
  at?: string | null
}

const MAX_TEXTO = 160
const MAX_JSON_CHARS = 2_000_000

/**
 * Adaptadores virtuais que NUNCA podem receber DNS: derrubariam o acesso
 * remoto (ZeroTier), o Hyper-V/Kloud Games ou uma VPN. A regex é aplicada no
 * alias + descrição, em minúsculas.
 */
const VIRTUAL_PATTERN = /zero[t ]?tier|hyper-v|vethernet|vpn|tailscale|wireguard|tap|loopback/i

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value === undefined || value === null) return []
  return [value]
}

function asText(value: unknown, maxLength = MAX_TEXTO): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  return text.slice(0, maxLength)
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return null
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asIndex(value: unknown): number | null {
  const number = asNumber(value)
  if (number === null || !Number.isInteger(number) || number < 0 || number > 100_000) return null
  return number
}

/** Índice do IPC/store: precisa ser número de verdade (nunca string numérica). */
function asStrictIndex(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100_000) {
    return null
  }
  return value
}

function asIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 40 || Number.isNaN(Date.parse(text))) return null
  return text
}

function parseJson(text: string): unknown | null {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_JSON_CHARS) return null
  try {
    // O PowerShell pode emitir BOM mesmo com UTF8Encoding($false).
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

/** IPv4 estrito: quatro octetos 0–255, sem espaços, sem prefixo/IPv6. */
export function isValidIpv4(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text !== value || !/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return false
  return text.split('.').every((part) => {
    const octet = Number(part)
    return Number.isInteger(octet) && octet >= 0 && octet <= 255
  })
}

/**
 * Classifica um adaptador como virtual a partir do alias/descrição. O motivo
 * é mostrado na UI; o main também usa o resultado para recusar o aplicar.
 */
export function classificarAdaptadorVirtual(
  alias: unknown,
  descricao: unknown
): { virtual: boolean; motivo?: string } {
  const texto = `${asText(alias) ?? ''} ${asText(descricao) ?? ''}`.trim()
  const match = VIRTUAL_PATTERN.exec(texto)
  if (!match) return { virtual: false }
  const token = match[0].toLowerCase()
  const rotulo = token === 'zerotier' ? 'ZeroTier' : token
  return { virtual: true, motivo: `adaptador virtual (${rotulo}) — ignorado` }
}

/**
 * Normaliza registros de `Get-DnsClientServerAddress -AddressFamily IPv4`.
 * Aceita objeto único ou lista; índice inválido/duplicado é descartado. Um
 * adaptador físico sem servidor estático continua na lista (enderecos: []).
 */
export function normalizeRedeDnsAdapters(raw: unknown): RedeDnsAdaptador[] {
  const registros = toArray(raw).slice(0, REDE_DNS_MAX_ADAPTADORES)
  const porIndice = new Map<number, RedeDnsAdaptador>()

  for (const item of registros) {
    const record = asRecord(item)
    if (!record) continue
    const index = asIndex(record.InterfaceIndex)
    if (index === null || porIndice.has(index)) continue

    const alias = asText(record.InterfaceAlias) ?? `Adaptador ${index}`
    const descricao = asText(record.InterfaceDescription) ?? ''
    const enderecos = Array.from(
      new Set(
        toArray(record.ServerAddresses)
          .map((value) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value): value is string => isValidIpv4(value))
      )
    ).slice(0, REDE_DNS_MAX_SERVIDORES)
    const virtual = classificarAdaptadorVirtual(alias, descricao)

    porIndice.set(index, {
      index,
      alias,
      descricao,
      enderecos,
      virtual: virtual.virtual,
      ...(virtual.motivo ? { motivoIgnorado: virtual.motivo } : {})
    })
  }

  return Array.from(porIndice.values()).sort((a, b) => a.index - b.index)
}

/** Parse tolerante do JSON de adaptadores (null quando o texto não é JSON). */
export function parseRedeDnsAdaptersJson(text: string): RedeDnsAdaptador[] | null {
  const data = parseJson(text)
  return data === null ? null : normalizeRedeDnsAdapters(data)
}

/**
 * Normaliza rotas padrão. Só entram `NextHop` IPv4 válido e diferente de
 * 0.0.0.0; rota sem interface numérica é descartada.
 */
export function normalizeRedeDnsRoutes(raw: unknown): RedeDnsRota[] {
  const out: RedeDnsRota[] = []
  for (const item of toArray(raw).slice(0, REDE_DNS_MAX_ADAPTADORES * 4)) {
    const record = asRecord(item)
    if (!record) continue
    const interfaceIndex = asIndex(record.InterfaceIndex)
    const nextHop = typeof record.NextHop === 'string' ? record.NextHop.trim() : ''
    if (interfaceIndex === null || !isValidIpv4(nextHop) || nextHop === '0.0.0.0') continue
    const metricRaw = asNumber(record.RouteMetric)
    out.push({
      interfaceIndex,
      nextHop,
      metric: metricRaw === null ? 0 : Math.max(0, Math.round(metricRaw)),
      destinationPrefix: asText(record.DestinationPrefix, 40) ?? '0.0.0.0/0'
    })
  }
  return out
}

/** Parse tolerante do JSON de rotas. */
export function parseRedeDnsRoutesJson(text: string): RedeDnsRota[] | null {
  const data = parseJson(text)
  return data === null ? null : normalizeRedeDnsRoutes(data)
}

export interface RedeDnsLeituraJson {
  adapters: RedeDnsAdaptador[]
  routes: RedeDnsRota[]
}

/**
 * Parse do JSON combinado `{ adapters, routes }` do script de leitura. Aceita
 * também adaptadores "crus" (sem envelope) por compatibilidade.
 */
export function parseRedeDnsReadJson(text: string): RedeDnsLeituraJson | null {
  const data = parseJson(text)
  if (data === null) return null
  const record = asRecord(data)
  if (record && ('adapters' in record || 'routes' in record)) {
    return {
      adapters: normalizeRedeDnsAdapters(record.adapters),
      routes: normalizeRedeDnsRoutes(record.routes)
    }
  }
  return { adapters: normalizeRedeDnsAdapters(data), routes: [] }
}

/** Gateway de menor métrica para o adaptador; null quando não há rota padrão. */
export function escolherGateway(
  routes: readonly RedeDnsRota[],
  interfaceIndex: number
): string | null {
  let melhor: RedeDnsRota | null = null
  for (const route of routes) {
    if (route.interfaceIndex !== interfaceIndex) continue
    if (!melhor || route.metric < melhor.metric) melhor = route
  }
  return melhor ? melhor.nextHop : null
}

/**
 * Adaptador físico principal: prefere um com gateway padrão; empate resolve
 * pelo menor InterfaceIndex (ordem estável do Windows).
 */
export function escolherAdaptadorPrincipal(
  adapters: readonly RedeDnsAdaptador[],
  routes: readonly RedeDnsRota[]
): RedeDnsAdaptador | null {
  const fisicos = adapters.filter((adapter) => !adapter.virtual)
  if (fisicos.length === 0) return null
  const comGateway = fisicos.filter((adapter) => escolherGateway(routes, adapter.index) !== null)
  const pool = comGateway.length > 0 ? comGateway : fisicos
  return pool.reduce((best, atual) => (atual.index < best.index ? atual : best))
}

/**
 * Resumo de `Test-Connection` a partir de propriedades (nunca do texto
 * localizado). Aceita `Latency` (PS7), `ResponseTime` (WMI/PS5) e
 * `RoundtripTime`; sucesso = StatusCode 0/Status "Success"/latência presente.
 */
export function resumirRedeDnsPing(raw: unknown): RedeDnsPingResumo {
  const itens = toArray(raw)
    .map(asRecord)
    .filter((item): item is Record<string, unknown> => item !== null)
    .slice(0, 16)
  const enviados = itens.length
  if (enviados === 0) {
    return { enviados: 0, recebidos: 0, perdaPercent: null, latenciaMediaMs: null, jitterMs: null }
  }

  const latencias: number[] = []
  for (const item of itens) {
    const statusRaw = item.StatusCode ?? item.Status
    const status =
      typeof statusRaw === 'string' || typeof statusRaw === 'number' ? String(statusRaw).trim() : ''
    const latencia =
      asNumber(item.Latency) ?? asNumber(item.ResponseTime) ?? asNumber(item.RoundtripTime)
    const statusOk = status === '0' || /^success$/i.test(status) || status === ''
    if (statusOk && latencia !== null && latencia >= 0) latencias.push(latencia)
  }

  const recebidos = latencias.length
  const perdaPercent = Math.round(((enviados - recebidos) / enviados) * 1000) / 10
  const latenciaMediaMs =
    recebidos === 0
      ? null
      : Math.round((latencias.reduce((sum, value) => sum + value, 0) / recebidos) * 10) / 10

  let jitterMs: number | null = null
  if (latencias.length >= 2) {
    let total = 0
    for (let i = 1; i < latencias.length; i += 1) {
      total += Math.abs(latencias[i] - latencias[i - 1])
    }
    jitterMs = Math.round((total / (latencias.length - 1)) * 10) / 10
  }

  return { enviados, recebidos, perdaPercent, latenciaMediaMs, jitterMs }
}

/** Parse tolerante do JSON do ping. */
export function parseRedeDnsPingJson(text: string): RedeDnsPingResumo | null {
  const data = parseJson(text)
  return data === null ? null : resumirRedeDnsPing(data)
}

/** Mediana de números finitos; null para lista vazia. Não muta a entrada. */
export function calcularMediana(valores: readonly number[]): number | null {
  const validos = valores.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (validos.length === 0) return null
  const meio = Math.floor(validos.length / 2)
  if (validos.length % 2 === 1) return validos[meio]
  return (validos[meio - 1] + validos[meio]) / 2
}

/**
 * Percentil por posto mais próximo (nearest-rank). `p` em 0–1; null quando a
 * lista está vazia. Com 9 amostras, p95 é a maior — honesto para um teste curto.
 */
export function calcularPercentil(valores: readonly number[], p: number): number | null {
  const validos = valores.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (validos.length === 0) return null
  const fração = Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0.95
  const posto = Math.max(1, Math.ceil(fração * validos.length))
  return validos[posto - 1]
}

export interface RedeDnsMedicaoCandidato {
  id: RedeDnsProvedorId
  nome: string
  servidores: string[]
  latenciasMs: number[]
  falhas: number
}

/** Transforma as amostras de um candidato em mediana/p95/sucesso. */
export function resumirRedeDnsCandidato(medicao: RedeDnsMedicaoCandidato): RedeDnsResultado {
  const latencias = medicao.latenciasMs.filter((value) => Number.isFinite(value) && value >= 0)
  const falhas = Number.isFinite(medicao.falhas) && medicao.falhas > 0 ? medicao.falhas : 0
  const consultas = latencias.length + falhas
  const mediana = calcularMediana(latencias)
  const p95 = calcularPercentil(latencias, 0.95)
  const sucesso = consultas === 0 ? 0 : Math.round((latencias.length / consultas) * 1000) / 1000

  return {
    id: medicao.id,
    nome: medicao.nome,
    servidores: medicao.servidores.slice(0, REDE_DNS_MAX_SERVIDORES),
    medianaMs: mediana === null ? null : Math.round(mediana * 10) / 10,
    p95Ms: p95 === null ? null : Math.round(p95 * 10) / 10,
    sucesso,
    consultas
  }
}

function candidatoFalhou(resultado: RedeDnsResultado): boolean {
  return resultado.sucesso <= 0 || resultado.medianaMs === null
}

/**
 * Ranking puro e determinístico: sucesso desc, mediana asc; candidatos com
 * falha total ficam por último. Empates preservam a ordem de entrada (sort
 * estável do JS). `melhor` é o primeiro com sucesso — nunca um falho.
 */
export function rankearDns(resultados: readonly RedeDnsResultado[]): RedeDnsRanking {
  const ordenados = [...resultados].sort((a, b) => {
    const falhaA = candidatoFalhou(a)
    const falhaB = candidatoFalhou(b)
    if (falhaA !== falhaB) return falhaA ? 1 : -1
    if (falhaA && falhaB) return 0
    if (b.sucesso !== a.sucesso) return b.sucesso - a.sucesso
    const medianaA = a.medianaMs ?? Number.POSITIVE_INFINITY
    const medianaB = b.medianaMs ?? Number.POSITIVE_INFINITY
    return medianaA - medianaB
  })
  const primeiro = ordenados.find((resultado) => !candidatoFalhou(resultado))
  return { resultados: ordenados, melhor: primeiro ? primeiro.id : null }
}

/** Dois conjuntos de servidores DNS são iguais (ordem e duplicatas ignoradas). */
export function mesmosServidores(a: readonly string[], b: readonly string[]): boolean {
  const normalizar = (lista: readonly string[]): string[] =>
    Array.from(new Set(lista.map((value) => value.trim()).filter(Boolean))).sort()
  const left = normalizar(a)
  const right = normalizar(b)
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/**
 * Valida `{ adapterIndex, servers }` do IPC de aplicar. Chaves desconhecidas,
 * tipos errados, IP inválido ou lista vazia/maior que 4 → null (nada executa).
 */
export function normalizeRedeDnsApplyParams(value: unknown): RedeDnsApplyParams | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (key !== 'adapterIndex' && key !== 'servers') return null
  }
  const adapterIndex = asStrictIndex(raw.adapterIndex)
  if (adapterIndex === null) return null
  if (!Array.isArray(raw.servers)) return null

  const servers: string[] = []
  for (const item of raw.servers) {
    if (!isValidIpv4(item)) return null
    if (!servers.includes(item)) servers.push(item)
  }
  if (servers.length === 0 || servers.length > REDE_DNS_MAX_SERVIDORES) return null
  return { adapterIndex, servers }
}

/** Backup vazio/ausente → null; qualquer campo inválido invalida o objeto. */
export function normalizeRedeDnsBackup(input: unknown): RedeDnsBackup | null {
  if (input === null || input === undefined) return null
  const record = asRecord(input)
  if (!record) return null
  const adapterIndex = asStrictIndex(record.adapterIndex)
  const at = asIsoTimestamp(record.at)
  if (adapterIndex === null || !at || !Array.isArray(record.servers)) return null

  const servers: string[] = []
  for (const item of record.servers) {
    if (!isValidIpv4(item)) return null
    if (!servers.includes(item)) servers.push(item)
  }
  if (servers.length > REDE_DNS_MAX_SERVIDORES) return null

  return {
    adapterIndex,
    adapterAlias: asText(record.adapterAlias) ?? `Adaptador ${adapterIndex}`,
    servers,
    at
  }
}

/** Default da chave `redeDns` — nenhum backup (nada foi alterado). */
export function defaultRedeDnsPrefs(): RedeDnsPrefs {
  return { backup: null }
}

/** Normaliza a chave persistida; entrada inválida nunca derruba a leitura. */
export function normalizeRedeDnsPrefs(input: unknown): RedeDnsPrefs {
  const record = asRecord(input)
  if (!record) return defaultRedeDnsPrefs()
  return { backup: normalizeRedeDnsBackup(record.backup) }
}
