import { Resolver } from 'dns/promises'
import { connect } from 'net'
import { logger } from './logger'
import { runPowerShell } from './hwmon/powershell'
import { getRedeDnsBackup, setRedeDnsBackup } from './store'
import {
  REDE_DNS_AMOSTRAS_POR_DOMINIO,
  REDE_DNS_CANDIDATOS_FIXOS,
  REDE_DNS_DOMINIOS_NEUTROS,
  calcularMediana,
  escolherAdaptadorPrincipal,
  escolherGateway,
  isValidIpv4,
  mesmosServidores,
  normalizeRedeDnsApplyParams,
  parseRedeDnsPingJson,
  parseRedeDnsReadJson,
  rankearDns,
  resumirRedeDnsCandidato,
  type RedeDnsAcaoResultado,
  type RedeDnsAdaptador,
  type RedeDnsApplyParams,
  type RedeDnsBackup,
  type RedeDnsConexao,
  type RedeDnsGateway,
  type RedeDnsInternet,
  type RedeDnsLeituraJson,
  type RedeDnsResultado,
  type RedeDnsStatus,
  type RedeDnsTeste
} from '../shared/redeDns'

/**
 * Rede e DNS — teste de conexão e otimização de DNS no main.
 *
 * Decisões (task 05, revisadas pelo gerente):
 * - leitura de adaptadores/rotas NÃO abre UAC (`Get-DnsClientServerAddress` /
 *   `Get-NetRoute` via PowerShell assíncrono, sem shell);
 * - teste de Internet usa TCP puro em Node (`net.connect`) para IPs neutros;
 *   teste de DNS usa `dns.promises.Resolver.setServers` só em domínios neutros;
 * - aplicar/desfazer usam UM `Start-Process -Verb RunAs -Wait -PassThru` com
 *   `-EncodedCommand` (UTF-16LE); índice e IPs são validados ANTES do script;
 * - backup do DNS anterior vai para o electron-store (`redeDns.backup`) antes
 *   de qualquer alteração; falha na elevação limpa o backup;
 * - adaptador virtual (ZeroTier/Hyper-V/VPN/loopback) nunca recebe DNS;
 * - nenhum domínio consultado pelo usuário é logado — só métricas agregadas.
 */

export const REDE_DNS_TEST_TIMEOUT_MS = 45_000
export const REDE_DNS_APPLY_TIMEOUT_MS = 30_000
export const REDE_DNS_READ_TIMEOUT_MS = 15_000
export const REDE_DNS_PING_TIMEOUT_MS = 12_000
export const REDE_DNS_TCP_TIMEOUT_MS = 1_500
export const REDE_DNS_DNS_TIMEOUT_MS = 2_000
/** Teto defensivo da linha de comando do Windows (~32.767 caracteres). */
export const REDE_DNS_MAX_LAUNCHER_LENGTH = 30_000
/** Endpoints neutros de conectividade TCP (IPs, nunca domínios do usuário). */
export const REDE_DNS_TCP_ALVOS = ['1.1.1.1', '8.8.8.8'] as const
/** Total de conexões TCP (alternando entre os dois endpoints neutros). */
const REDE_DNS_TCP_AMOSTRAS = 4

/** Hook exclusivo de teste: força o gate de plataforma. */
let supportedOverride: boolean | null = null

export function setRedeDnsSupportedForTests(value: boolean | null): void {
  supportedOverride = value
}

export function isRedeDnsSupported(): boolean {
  return supportedOverride ?? process.platform === 'win32'
}

/** Codifica um script para `powershell.exe -EncodedCommand` (UTF-16LE/base64). */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function scriptHeader(): string[] {
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$ProgressPreference = "SilentlyContinue"',
    'try {',
    '  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '  $OutputEncoding = [Console]::OutputEncoding',
    '} catch {}'
  ]
}

/** Script fixo de leitura (sem UAC): adaptadores IPv4 + rotas padrão. */
export function buildRedeDnsReadScript(): string {
  return [
    ...scriptHeader(),
    '$adapters = @(Get-DnsClientServerAddress -AddressFamily IPv4 | ForEach-Object {',
    '  [pscustomobject]@{ InterfaceIndex = $_.InterfaceIndex; InterfaceAlias = [string]$_.InterfaceAlias; InterfaceDescription = [string]$_.InterfaceDescription; ServerAddresses = @($_.ServerAddresses) }',
    '})',
    '$routes = @(Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | ForEach-Object {',
    '  [pscustomobject]@{ InterfaceIndex = $_.InterfaceIndex; NextHop = [string]$_.NextHop; RouteMetric = $_.RouteMetric; DestinationPrefix = [string]$_.DestinationPrefix }',
    '})',
    '[ordered]@{ adapters = @($adapters); routes = @($routes) } | ConvertTo-Json -Depth 4 -Compress'
  ].join('\n')
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Script fixo de ping do gateway. `Test-Connection -Count 4` é chamado UMA vez;
 * lê só propriedades (nunca texto localizado) e completa com Timeout até 4
 * entradas, para a perda não sumir quando o cmdlet omite respostas perdidas.
 */
export function buildRedeDnsPingScript(gateway: string): string | null {
  if (!isValidIpv4(gateway)) return null
  return [
    ...scriptHeader(),
    '$out = @()',
    `$respostas = @(Test-Connection -Target ${psQuote(gateway)} -Count 4 -ErrorAction SilentlyContinue)`,
    'foreach ($r in $respostas) {',
    '  if ($null -eq $r) { continue }',
    '  $lat = $null',
    '  if ($null -ne $r.Latency) { $lat = $r.Latency } elseif ($null -ne $r.ResponseTime) { $lat = $r.ResponseTime } elseif ($null -ne $r.RoundtripTime) { $lat = $r.RoundtripTime }',
    "  $status = ''",
    '  if ($null -ne $r.StatusCode) { $status = [string]$r.StatusCode } elseif ($null -ne $r.Status) { $status = [string]$r.Status }',
    '  $out += [pscustomobject]@{ Status = $status; Latency = $lat }',
    '}',
    "while ($out.Count -lt 4) { $out += [pscustomobject]@{ Status = 'Timeout'; Latency = $null } }",
    '$out | ConvertTo-Json -Depth 3 -Compress'
  ].join('\n')
}

export interface RedeDnsElevatedScriptOptions {
  adapterIndex: number
  servers: string[]
}

/**
 * Script interno FIXO executado elevado. Índice precisa ser inteiro e os IPs
 * IPv4 válidos — qualquer outra coisa devolve null (nada é montado). Lista
 * vazia de servidores restaura o automático (DHCP) com `-ResetServerAddresses`.
 */
export function buildRedeDnsElevatedScript(options: RedeDnsElevatedScriptOptions): string | null {
  if (!Number.isInteger(options.adapterIndex)) return null
  if (options.adapterIndex < 0 || options.adapterIndex > 100_000) return null
  if (!Array.isArray(options.servers)) return null

  const servers: string[] = []
  for (const server of options.servers) {
    if (!isValidIpv4(server)) return null
    if (!servers.includes(server)) servers.push(server)
  }
  if (servers.length > 4) return null

  if (servers.length === 0) {
    return [
      '$ErrorActionPreference = "Stop"',
      '$ProgressPreference = "SilentlyContinue"',
      `Set-DnsClientServerAddress -InterfaceIndex ${options.adapterIndex} -ResetServerAddresses -ErrorAction Stop`
    ].join('\n')
  }

  return [
    '$ErrorActionPreference = "Stop"',
    '$ProgressPreference = "SilentlyContinue"',
    `Set-DnsClientServerAddress -InterfaceIndex ${options.adapterIndex} -ServerAddresses @(${servers
      .map(psQuote)
      .join(',')}) -ErrorAction Stop`
  ].join('\n')
}

/**
 * Comando NÃO elevado que abre UM UAC e espera o script interno. O launcher é
 * passado por `-Command`; só o script interno vai por `-EncodedCommand`.
 * Só aspas simples: o Node envolve este argv em aspas duplas no Windows.
 */
export function buildRedeDnsLauncher(encodedInner: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "  $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','" +
      encodedInner +
      "'",
    '  if ($null -eq $p) { exit 1 }',
    '  exit $p.ExitCode',
    '} catch {',
    '  $code = 1',
    '  try { if ($_.Exception.NativeErrorCode -eq 1223) { $code = 1223 } } catch {}',
    '  exit $code',
    '}'
  ].join('\n')
}

/** Devolve a mensagem pt-BR quando o launcher passa do teto; null quando ok. */
export function checkRedeDnsLauncherLength(launcher: string): string | null {
  if (launcher.length <= REDE_DNS_MAX_LAUNCHER_LENGTH) return null
  return 'O script de DNS ficou longo demais para o Windows; a alteração foi cancelada.'
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function comTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(fallback)
    }, timeoutMs)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

interface LeituraRede {
  adapters: RedeDnsLeituraJson['adapters']
  routes: RedeDnsLeituraJson['routes']
}

/** Lê adaptadores + rotas padrão. Sem UAC; null quando o PowerShell falha. */
async function lerAdaptadoresERotas(
  timeoutMs = REDE_DNS_READ_TIMEOUT_MS
): Promise<LeituraRede | null> {
  const resultado = await runPowerShell(
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShellCommand(buildRedeDnsReadScript())
    ],
    timeoutMs
  )
  if (resultado.timedOut) {
    logger.warn('rede-dns', 'leitura de adaptadores excedeu o tempo limite')
    return null
  }
  const leitura = parseRedeDnsReadJson(resultado.stdout)
  if (!leitura) {
    logger.warn('rede-dns', 'leitura de adaptadores sem JSON válido')
    return null
  }
  return leitura
}

/**
 * Gateway IPv4 do adaptador físico principal — SOMENTE LEITURA.
 *
 * Reaproveita a leitura de adaptadores/rotas já existente, sem UAC e sem
 * aplicar/desfazer DNS. É usada pela prontidão de streaming como alvo padrão.
 * Qualquer falha devolve `null` (nunca um gateway inventado).
 */
export async function getGatewayLocal(
  timeoutMs = REDE_DNS_READ_TIMEOUT_MS
): Promise<string | null> {
  try {
    const leitura = await lerAdaptadoresERotas(timeoutMs)
    if (!leitura) return null
    const principal = escolherAdaptadorPrincipal(leitura.adapters, leitura.routes)
    if (!principal) return null
    const gateway = escolherGateway(leitura.routes, principal.index)
    return gateway !== null && isValidIpv4(gateway) ? gateway : null
  } catch {
    return null
  }
}

/** Ping do gateway via PowerShell; null quando não há script válido. */
async function medirGateway(gateway: string): Promise<RedeDnsGateway | null> {
  const script = buildRedeDnsPingScript(gateway)
  if (!script) return null

  const resultado = await runPowerShell(
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShellCommand(script)
    ],
    REDE_DNS_PING_TIMEOUT_MS
  )
  const resumo = resultado.timedOut ? null : parseRedeDnsPingJson(resultado.stdout)
  return {
    endereco: gateway,
    latenciaMs: resumo?.latenciaMediaMs ?? null,
    perdaPercent: resumo?.perdaPercent ?? null,
    jitterMs: resumo?.jitterMs ?? null
  }
}

function medirTcp(host: string, port: number, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const inicio = Date.now()
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let socket: ReturnType<typeof connect>
    try {
      socket = connect({ host, port })
    } catch {
      resolve(null)
      return
    }

    const finalizar = (valor: number | null): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      try {
        socket.destroy()
      } catch {
        // best-effort: o resultado já está decidido
      }
      resolve(valor)
    }

    timer = setTimeout(() => finalizar(null), timeoutMs)
    socket.setNoDelay(true)
    socket.once('connect', () => finalizar(Date.now() - inicio))
    socket.once('error', () => finalizar(null))
    socket.once('timeout', () => finalizar(null))
  })
}

/** TCP puro em IPs neutros: mediana das conexões bem-sucedidas + perda. */
async function medirInternet(): Promise<RedeDnsInternet> {
  // 4 tentativas no total, alternando os dois endpoints neutros.
  const alvos = Array.from(
    { length: REDE_DNS_TCP_AMOSTRAS },
    (_, index) => REDE_DNS_TCP_ALVOS[index % REDE_DNS_TCP_ALVOS.length]
  )
  const amostras = await Promise.all(
    alvos.map((alvo) => medirTcp(alvo, 443, REDE_DNS_TCP_TIMEOUT_MS))
  )
  const total = amostras.length
  const sucessos = amostras.filter((value): value is number => value !== null)
  if (total === 0) {
    return { latenciaMs: null, perdaPercent: null, amostras: 0 }
  }
  const mediana = calcularMediana(sucessos)
  return {
    latenciaMs: mediana === null ? null : round1(mediana),
    perdaPercent: round1(((total - sucessos.length) / total) * 100),
    amostras: total
  }
}

/** Uma consulta DNS com teto próprio; null = falha/timeout (nunca lança). */
async function medirConsultaDns(
  resolver: Resolver,
  dominio: string,
  timeoutMs: number
): Promise<number | null> {
  const inicio = Date.now()
  const resposta = await comTimeout(resolver.resolve4(dominio), timeoutMs, null)
  if (!resposta || !Array.isArray(resposta) || resposta.length === 0) return null
  return Date.now() - inicio
}

interface CandidatoMedicao {
  id: RedeDnsResultado['id']
  nome: string
  servidores: string[]
}

async function medirCandidatoDns(candidato: CandidatoMedicao): Promise<RedeDnsResultado> {
  const total = REDE_DNS_DOMINIOS_NEUTROS.length * REDE_DNS_AMOSTRAS_POR_DOMINIO
  const resolver = new Resolver()
  try {
    resolver.setServers(candidato.servidores)
  } catch {
    return resumirRedeDnsCandidato({
      id: candidato.id,
      nome: candidato.nome,
      servidores: candidato.servidores,
      latenciasMs: [],
      falhas: total
    })
  }

  const latencias: number[] = []
  let falhas = 0
  for (const dominio of REDE_DNS_DOMINIOS_NEUTROS) {
    for (let i = 0; i < REDE_DNS_AMOSTRAS_POR_DOMINIO; i += 1) {
      const latencia = await medirConsultaDns(resolver, dominio, REDE_DNS_DNS_TIMEOUT_MS)
      if (latencia === null) falhas += 1
      else latencias.push(latencia)
    }
  }
  return resumirRedeDnsCandidato({
    id: candidato.id,
    nome: candidato.nome,
    servidores: candidato.servidores,
    latenciasMs: latencias,
    falhas
  })
}

async function medirCandidatosDns(principal: RedeDnsAdaptador): Promise<RedeDnsResultado[]> {
  const candidatos: CandidatoMedicao[] = REDE_DNS_CANDIDATOS_FIXOS.map((candidato) => ({
    id: candidato.id,
    nome: candidato.nome,
    servidores: [...candidato.servidores]
  }))
  if (principal.enderecos.length > 0) {
    candidatos.push({
      id: 'atual',
      nome: 'DNS atual do adaptador',
      servidores: [...principal.enderecos]
    })
  }

  // Candidatos em paralelo; dentro de cada um as consultas são sequenciais para
  // a medição não competir consigo mesma.
  return Promise.all(candidatos.map((candidato) => medirCandidatoDns(candidato)))
}

function snapshotErroTeste(mensagem: string): RedeDnsTeste {
  return {
    supported: true,
    at: null,
    adapters: [],
    principal: null,
    conexao: null,
    ranking: [],
    melhor: null,
    error: mensagem
  }
}

async function executarTeste(): Promise<RedeDnsTeste> {
  const leitura = await lerAdaptadoresERotas()
  if (!leitura) {
    return snapshotErroTeste('Não foi possível ler os adaptadores de rede agora.')
  }

  const principal = escolherAdaptadorPrincipal(leitura.adapters, leitura.routes)
  if (!principal) {
    return {
      supported: true,
      at: new Date().toISOString(),
      adapters: leitura.adapters,
      principal: null,
      conexao: null,
      ranking: [],
      melhor: null,
      error: 'Nenhum adaptador de rede físico foi encontrado.'
    }
  }

  const gatewayEndereco = escolherGateway(leitura.routes, principal.index)
  const [gateway, internet, resultados] = await Promise.all([
    gatewayEndereco ? medirGateway(gatewayEndereco) : Promise.resolve(null),
    medirInternet(),
    medirCandidatosDns(principal)
  ])

  const ranking = rankearDns(resultados)
  const melhorResultado = ranking.resultados.find((item) => item.id === ranking.melhor) ?? null
  const conexao: RedeDnsConexao = {
    gateway,
    internet,
    dns: melhorResultado
      ? {
          provedor: melhorResultado.nome,
          medianaMs: melhorResultado.medianaMs,
          p95Ms: melhorResultado.p95Ms,
          sucesso: melhorResultado.sucesso,
          consultas: melhorResultado.consultas
        }
      : null
  }

  logger.info(
    'rede-dns',
    `teste concluído: ${leitura.adapters.filter((a) => !a.virtual).length} adaptador(es) físico(s), ` +
      `${resultados.filter((r) => r.sucesso > 0).length} resolvedor(es) com sucesso`
  )

  return {
    supported: true,
    at: new Date().toISOString(),
    adapters: leitura.adapters,
    principal: principal.index,
    conexao,
    ranking: ranking.resultados,
    melhor: ranking.melhor
  }
}

/** Teste completo (gateway + Internet + DNS) com teto global de ~45 s. */
export async function testarRedeDns(): Promise<RedeDnsTeste> {
  if (!isRedeDnsSupported()) {
    return {
      supported: false,
      at: null,
      adapters: [],
      principal: null,
      conexao: null,
      ranking: [],
      melhor: null
    }
  }
  return comTimeout(
    executarTeste(),
    REDE_DNS_TEST_TIMEOUT_MS,
    snapshotErroTeste('O teste de conexão demorou mais de 45 segundos e foi interrompido.')
  )
}

/** Status para a UI: backup + adaptadores (leitura rápida, sem UAC). */
export async function getRedeDnsStatus(): Promise<RedeDnsStatus> {
  const backup = getRedeDnsBackup()
  if (!isRedeDnsSupported()) {
    return { supported: false, at: null, adapters: [], backup }
  }
  const leitura = await lerAdaptadoresERotas()
  if (!leitura) {
    return {
      supported: true,
      at: null,
      adapters: [],
      backup,
      error: 'Não foi possível ler os adaptadores de rede agora.'
    }
  }
  return {
    supported: true,
    at: new Date().toISOString(),
    adapters: leitura.adapters,
    backup
  }
}

interface ResultadoElevado {
  ok: boolean
  error?: string
}

/** Executa o script elevado já validado (UM UAC). Nunca lança. */
async function executarScriptElevado(script: string): Promise<ResultadoElevado> {
  const launcher = buildRedeDnsLauncher(encodePowerShellCommand(script))
  const lengthError = checkRedeDnsLauncherLength(launcher)
  if (lengthError) return { ok: false, error: lengthError }

  const resultado = await runPowerShell(
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
    REDE_DNS_APPLY_TIMEOUT_MS
  )

  if (resultado.timedOut) {
    return {
      ok: false,
      error: 'A alteração de DNS demorou mais de 30 segundos e foi interrompida.'
    }
  }
  if (resultado.code === 1223) {
    return { ok: false, error: 'A permissão de administrador (UAC) foi cancelada.' }
  }
  if (resultado.code !== 0) {
    return {
      ok: false,
      error: `O Windows recusou a alteração de DNS (código ${resultado.code ?? 'desconhecido'}).`
    }
  }
  return { ok: true }
}

let aplicarEmAndamento = false
let desfazerEmAndamento = false

function falhaAplicar(mensagem: string): RedeDnsAcaoResultado {
  return { success: false, error: mensagem }
}

function limparBackup(): void {
  const resultado = setRedeDnsBackup(null)
  if (!resultado.success) {
    logger.warn('rede-dns', `não foi possível limpar o backup: ${resultado.error ?? 'erro'}`)
  }
}

/**
 * Aplica os servidores escolhidos em UM adaptador físico. O backup do DNS
 * anterior é gravado ANTES do UAC; falha/cancelamento limpa esse backup para
 * a UI não oferecer um desfazer de algo que não aconteceu.
 */
export async function aplicarRedeDns(input: RedeDnsApplyParams): Promise<RedeDnsAcaoResultado> {
  if (!isRedeDnsSupported())
    return falhaAplicar('A alteração de DNS só está disponível no Windows.')
  const params = normalizeRedeDnsApplyParams(input)
  if (!params) return falhaAplicar('Parâmetros inválidos para alterar o DNS.')
  if (aplicarEmAndamento || desfazerEmAndamento) {
    return falhaAplicar('Já existe uma alteração de DNS em andamento.')
  }

  aplicarEmAndamento = true
  try {
    const leitura = await lerAdaptadoresERotas()
    if (!leitura) return falhaAplicar('Não foi possível ler os adaptadores de rede agora.')
    const adapter = leitura.adapters.find((item) => item.index === params.adapterIndex)
    if (!adapter) return falhaAplicar('O adaptador escolhido não existe mais.')
    if (adapter.virtual) {
      return falhaAplicar(
        'Este adaptador é virtual (ZeroTier, Hyper-V ou VPN) e nunca recebe alteração de DNS.'
      )
    }

    const backup: RedeDnsBackup = {
      adapterIndex: adapter.index,
      adapterAlias: adapter.alias,
      servers: [...adapter.enderecos],
      at: new Date().toISOString()
    }
    const salvo = setRedeDnsBackup(backup)
    if (!salvo.success) {
      return falhaAplicar(
        `Não foi possível salvar o backup do DNS atual: ${salvo.error ?? 'erro desconhecido'}`
      )
    }

    const script = buildRedeDnsElevatedScript(params)
    if (!script) {
      limparBackup()
      return falhaAplicar('Parâmetros inválidos para montar a alteração de DNS.')
    }

    const elevado = await executarScriptElevado(script)
    if (!elevado.ok) {
      limparBackup()
      return falhaAplicar(elevado.error ?? 'Não foi possível alterar o DNS.')
    }

    const depois = await lerAdaptadoresERotas()
    const atual = depois?.adapters.find((item) => item.index === params.adapterIndex)
    if (!depois || !atual) {
      return {
        success: false,
        error:
          'O Windows aplicou a alteração, mas não foi possível reler o adaptador para confirmar. Use Desfazer se o DNS não estiver funcionando.',
        backup
      }
    }
    if (!mesmosServidores(atual.enderecos, params.servers)) {
      return {
        success: false,
        error:
          'O Windows não confirmou os servidores de DNS escolhidos. Use Desfazer para voltar à configuração anterior.',
        backup
      }
    }

    logger.info(
      'rede-dns',
      `DNS aplicado no adaptador ${adapter.index} (${params.servers.length} servidor(es))`
    )
    return { success: true, backup, servers: params.servers, at: new Date().toISOString() }
  } catch (err) {
    logger.warn(
      'rede-dns',
      `falha inesperada ao aplicar DNS: ${err instanceof Error ? err.message : String(err)}`
    )
    limparBackup()
    return falhaAplicar('Não foi possível concluir a alteração de DNS.')
  } finally {
    aplicarEmAndamento = false
  }
}

/**
 * Restaura o backup gravado (mesmo caminho elevado) e limpa `redeDns.backup`.
 * Backup com `servers: []` restaura o automático (DHCP) via ResetServerAddresses.
 */
export async function desfazerRedeDns(): Promise<RedeDnsAcaoResultado> {
  if (!isRedeDnsSupported())
    return falhaAplicar('A alteração de DNS só está disponível no Windows.')
  if (aplicarEmAndamento || desfazerEmAndamento) {
    return falhaAplicar('Já existe uma alteração de DNS em andamento.')
  }

  desfazerEmAndamento = true
  try {
    const backup = getRedeDnsBackup()
    if (!backup) return falhaAplicar('Não há alteração de DNS para desfazer.')

    const script = buildRedeDnsElevatedScript({
      adapterIndex: backup.adapterIndex,
      servers: backup.servers
    })
    if (!script) return falhaAplicar('O backup de DNS salvo está inválido.')

    const elevado = await executarScriptElevado(script)
    if (!elevado.ok) {
      return {
        success: false,
        error: elevado.error ?? 'Não foi possível restaurar o DNS anterior.',
        backup
      }
    }

    if (backup.servers.length > 0) {
      const depois = await lerAdaptadoresERotas()
      const atual = depois?.adapters.find((item) => item.index === backup.adapterIndex)
      if (!depois || !atual || !mesmosServidores(atual.enderecos, backup.servers)) {
        return {
          success: false,
          error:
            'O Windows não confirmou a restauração do DNS anterior. O backup foi mantido; tente Desfazer novamente.',
          backup
        }
      }
    }

    const limpo = setRedeDnsBackup(null)
    if (!limpo.success) {
      logger.warn('rede-dns', 'DNS restaurado, mas o backup não pôde ser limpo')
      return {
        success: true,
        error: 'O DNS foi restaurado, mas não foi possível limpar o backup salvo.',
        backup,
        servers: backup.servers
      }
    }

    logger.info(
      'rede-dns',
      `DNS anterior restaurado no adaptador ${backup.adapterIndex} (${backup.servers.length} servidor(es))`
    )
    return { success: true, backup: null, servers: backup.servers, at: new Date().toISOString() }
  } catch (err) {
    logger.warn(
      'rede-dns',
      `falha inesperada ao desfazer DNS: ${err instanceof Error ? err.message : String(err)}`
    )
    return falhaAplicar('Não foi possível concluir a restauração do DNS.')
  } finally {
    desfazerEmAndamento = false
  }
}
