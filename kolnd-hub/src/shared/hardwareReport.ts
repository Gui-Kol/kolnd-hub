// Relatório de hardware exportável — contrato puro e compartilhado.
//
// FRONTEIRA: este arquivo não importa `main/`, `electron`, `fs` nem `store`.
// É a fonte única dos tipos usados pelo main (coletor/IPC), pelo preload e pelo
// renderer. Toda a montagem e a redação de dados pessoais ficam aqui para serem
// testadas sem plataforma — o main só coleta os dados já normalizados.
//
// Regra central: o relatório é uma WHITELIST de campos conhecidos. Nada de
// logs, comandos, URLs, nomes de jogos, caminhos do usuário ou o store inteiro.

export type HardwareReportFormat = 'txt' | 'json'

/** Aviso obrigatório, no topo do TXT e no campo `aviso` do JSON. */
export const HARDWARE_REPORT_NOTICE =
  'Relatório sanitizado: dados pessoais (nome do PC, usuário, caminhos, IP, MAC, e-mail, GUID e chaves) foram removidos. Nada foi enviado para fora deste PC.'

/**
 * Volume sem rótulo: o nome escolhido pelo usuário ("Backup do João") é dado
 * pessoal fora da redação e nunca entra no relatório exportado. Letra e
 * percentual livre bastam para identificar o volume.
 */
export interface HardwareReportVolume {
  letra: string | null
  livrePercent: number | null
}

/**
 * Disco físico sem número de série/DeviceId: `motivos` reúne os campos que só
 * existem na leitura com administrador (desgaste/temperatura/horas ligado).
 */
export interface HardwareReportDisk {
  nome: string
  tipo: string
  saude: string
  tamanhoBytes: number | null
  desgaste: number | null
  horasLigado: number | null
  temperaturaC: number | null
  motivos: string[]
  volumes: HardwareReportVolume[]
}

export interface HardwareReportBenchmarkEntry {
  at: string
  single: number
  multi: number
  ratio: number
  cores: number
  /** Nota de GPU da execução; `null` quando não houve medição válida. */
  gpu: { score: number } | null
  profiles: { games: number; ia: number; geral: number }
}

export interface HardwareReportWindowsHealth {
  status: string
  stage: string
  at: string
  summary: string
}

export interface HardwareReportData {
  aviso: string
  geradoEm: string
  hub: { versao: string }
  hwDisponivel: boolean
  hwMotivo: string | null
  cpu: { modelo: string | null }
  placaMae: { modelo: string | null; bios: string | null; biosMotivo: string | null }
  ram: { descricao: string | null; instaladaGb: number | null; velocidadeMhz: number | null }
  gpu: {
    modelo: string | null
    vendor: string | null
    vramTotalMb: number | null
    driverVersion: string | null
    driverDate: string | null
  }
  discos: { disponivel: boolean; motivo: string | null; itens: HardwareReportDisk[] }
  benchmark: { total: number; ultimas: HardwareReportBenchmarkEntry[] }
  saude: { windows: HardwareReportWindowsHealth | null }
}

/** Resultado do IPC `hardware-report:export` (sem caminho vindo do renderer). */
export interface HardwareReportExportResult {
  success: boolean
  path?: string
  canceled?: boolean
  error?: string
}

/**
 * Formato aceito pelo IPC: ausente/`null` → TXT; só `'txt'`/`'json'` passam.
 * Qualquer outro valor → `null` (o handler recusa sem abrir o diálogo).
 */
export function normalizeHardwareReportFormat(value: unknown): HardwareReportFormat | null {
  if (value === undefined || value === null) return 'txt'
  if (value === 'txt' || value === 'json') return value
  return null
}

/** Nome sugerido sem nome de usuário: `kolnd-hub-hardware-AAAA-MM-DD.ext`. */
export function hardwareReportFileName(now: Date, format: HardwareReportFormat): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return `kolnd-hub-hardware-${date}.${format}`
}

function textOr(value: string | null, fallback = 'não disponível'): string {
  return value && value.trim() ? value : fallback
}

function numberOr(value: number | null, suffix = ''): string {
  return value === null || !Number.isFinite(value) ? 'não disponível' : `${value}${suffix}`
}

function bytesOr(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return 'não disponível'
  const gb = value / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  const mb = value / 1024 ** 2
  if (mb >= 1) return `${mb.toFixed(0)} MB`
  return `${value} bytes`
}

function percentOr(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${value}%`
}

/** Renderiza o relatório em texto pt-BR, com o aviso de sanitização no topo. */
export function renderHardwareReportTxt(data: HardwareReportData): string {
  const lines: string[] = []
  lines.push('Kolnd Hub — Relatório de hardware')
  lines.push(`Gerado em: ${data.geradoEm}`)
  lines.push('')
  lines.push(HARDWARE_REPORT_NOTICE)
  lines.push('')

  lines.push('## Resumo do Hub')
  lines.push(`Versão do Kolnd Hub: ${textOr(data.hub.versao)}`)
  if (data.hwDisponivel) {
    lines.push('Hardware: disponível')
  } else {
    lines.push(`Hardware: não disponível (${data.hwMotivo ?? 'motivo desconhecido'})`)
  }
  lines.push('')

  lines.push('## Processador')
  lines.push(`Modelo: ${textOr(data.cpu.modelo)}`)
  lines.push('')

  lines.push('## Placa-mãe / BIOS')
  lines.push(`Placa-mãe: ${textOr(data.placaMae.modelo)}`)
  lines.push(`BIOS: ${textOr(data.placaMae.bios, data.placaMae.biosMotivo ?? 'não disponível')}`)
  lines.push('')

  lines.push('## Memória RAM')
  lines.push(`Descrição: ${textOr(data.ram.descricao)}`)
  lines.push(`Instalada: ${numberOr(data.ram.instaladaGb, ' GB')}`)
  lines.push(`Velocidade: ${numberOr(data.ram.velocidadeMhz, ' MHz')}`)
  lines.push('')

  lines.push('## GPU')
  lines.push(`Modelo: ${textOr(data.gpu.modelo)}`)
  lines.push(`Fabricante: ${textOr(data.gpu.vendor)}`)
  lines.push(`VRAM: ${numberOr(data.gpu.vramTotalMb, ' MB')}`)
  const driver = data.gpu.driverVersion
  const driverDate = data.gpu.driverDate
  lines.push(
    `Driver: ${
      driver || driverDate
        ? `${textOr(driver)}${driverDate ? ` (${driverDate})` : ''}`
        : 'não disponível'
    }`
  )
  lines.push('')

  lines.push('## Discos')
  if (!data.discos.disponivel) {
    lines.push(`Discos: não disponível (${data.discos.motivo ?? 'motivo desconhecido'})`)
  } else if (data.discos.itens.length === 0) {
    lines.push('Nenhum disco físico informado.')
  } else {
    data.discos.itens.forEach((disk, index) => {
      lines.push(`${index + 1}. ${textOr(disk.nome)} (${disk.tipo}, saúde: ${disk.saude})`)
      lines.push(`   Tamanho: ${bytesOr(disk.tamanhoBytes)}`)
      lines.push(`   Desgaste: ${numberOr(disk.desgaste, '%')}`)
      lines.push(`   Horas ligado: ${numberOr(disk.horasLigado, ' h')}`)
      lines.push(`   Temperatura: ${numberOr(disk.temperaturaC, ' °C')}`)
      if (disk.volumes.length > 0) {
        const volumes = disk.volumes
          .map((volume) => {
            const letra = volume.letra ?? 'sem letra'
            return `${letra} — ${percentOr(volume.livrePercent)} livre`
          })
          .join('; ')
        lines.push(`   Volumes: ${volumes}`)
      }
      if (disk.motivos.length > 0) {
        lines.push(`   Observações: ${disk.motivos.join('; ')}`)
      }
    })
  }
  lines.push('')

  lines.push('## Benchmark')
  if (data.benchmark.ultimas.length === 0) {
    lines.push('Nenhuma execução registrada.')
  } else {
    lines.push(
      `Execuções registradas: ${data.benchmark.total} (exibindo as ${data.benchmark.ultimas.length} mais recentes)`
    )
    data.benchmark.ultimas.forEach((entry) => {
      const gpu = entry.gpu ? String(entry.gpu.score) : 'não medida'
      lines.push(
        `- ${entry.at}: single=${entry.single}, multi=${entry.multi}, ratio=${entry.ratio}, cores=${entry.cores}`
      )
      lines.push(
        `  GPU: ${gpu} · Perfis: Games=${entry.profiles.games}, IA=${entry.profiles.ia}, Geral=${entry.profiles.geral}`
      )
    })
  }
  lines.push('')

  lines.push('## Saúde do Windows')
  if (!data.saude.windows) {
    lines.push('Nenhum resultado registrado.')
  } else {
    const saude = data.saude.windows
    lines.push(`Status: ${saude.status}`)
    lines.push(`Estágio: ${saude.stage}`)
    lines.push(`Em: ${saude.at}`)
    lines.push(`Resumo: ${saude.summary}`)
  }

  return `${lines.join('\n')}\n`
}

/**
 * Serializa o JSON com `aviso` como primeira chave, formatado e com quebra de
 * linha final. `aviso` é sempre o texto canônico (não o que veio no objeto).
 */
export function serializeHardwareReportJson(data: HardwareReportData): string {
  const ordered: Record<string, unknown> = { aviso: HARDWARE_REPORT_NOTICE }
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'aviso') ordered[key] = value
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

/** Dados pessoais conhecidos do ambiente, usados apenas para remoção. */
export interface KnownPersonalData {
  hostname?: string
  username?: string
  paths?: string[]
}

const REDACTED = '[redigido]'
const PATH_REDACTED = '[caminho-pessoal]'
const EMAIL_REDACTED = '[email-redigido]'
const IP_REDACTED = '[ip-redigido]'
const MAC_REDACTED = '[mac-redigido]'
const GUID_REDACTED = '[guid-redigido]'

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function replaceLiteral(text: string, value: string, replacement: string): string {
  return text.replace(new RegExp(escapeRegExp(value), 'gi'), replacement)
}

/**
 * Caminhos de perfil do usuário, em texto e no JSON escapado (`\\`).
 * Consome até espaço/aspas/vírgula/chave/colchete — o suficiente para apagar a
 * parte identificável sem quebrar a string JSON (o resto continua legível).
 */
const DRIVE_USERS_PATH_RE = /\b[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}[^\s"',;{}[\]]*/gi

/** IPv4 candidato; os octetos são validados (0–255) no callback. */
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g

/** Candidato a IPv6 (hex + `:`) — validado por `isValidIpv6` antes de trocar. */
const IPV6_CANDIDATE_RE = /(?<![0-9A-Za-z:.])([0-9A-Fa-f:]{2,45})(?![0-9A-Za-z:.])/g

/** MAC com `:` ou `-` (6 pares hex); o IPv6 já foi tratado antes. */
const MAC_RE = /(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f])/g

const EMAIL_RE = /[\w.%+\-[\]]+@[\w.-]+\.[A-Za-z]{2,}/g

const GUID_RE = /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g

/** Product key no formato Windows (5 grupos de 5 caracteres). */
const PRODUCT_KEY_RE = /\b(?:[A-Z0-9]{5}-){4}[A-Z0-9]{5}\b/gi

/**
 * Rótulos que identificam o valor seguinte (`hostname:`, `serial=`,
 * `product key:`…). Cobre também segredos por defesa em profundidade — a
 * primeira camada (`redactSecrets`) continua sendo aplicada no main.
 */
const SENSITIVE_LABEL_RE =
  /(\b(?:hostname|computer\s+name|nome\s+do\s+pc|username|nome\s+de\s+usu[aá]rio|serial(?:\s+number)?|machineguid|product\s+key|chave\s+do\s+produto|token|api[-_\s]?key|secret|senha|password|passwd|pwd)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}{]+)/gi

function isHexGroup(value: string): boolean {
  return /^[0-9A-Fa-f]{1,4}$/.test(value)
}

/** IPv6 completo (8 grupos) ou comprimido com `::`; nunca inventa match. */
function isValidIpv6(candidate: string): boolean {
  if (!candidate.includes(':') || !/^[0-9A-Fa-f:]+$/.test(candidate)) return false
  if (candidate.includes('::')) {
    if (candidate.indexOf('::') !== candidate.lastIndexOf('::')) return false
    const [head, tail] = candidate.split('::')
    const groups = [...(head ? head.split(':') : []), ...(tail ? tail.split(':') : [])]
    if (groups.length === 0 || groups.length >= 8) return false
    return groups.every(isHexGroup)
  }
  const groups = candidate.split(':')
  return groups.length === 8 && groups.every(isHexGroup)
}

function isValidIpv4(candidate: string): boolean {
  const octets = candidate.split('.')
  if (octets.length !== 4) return false
  return octets.every((octet) => {
    if (!/^\d{1,3}$/.test(octet)) return false
    const value = Number(octet)
    return value >= 0 && value <= 255
  })
}

/**
 * Segunda camada de redação: remove dados pessoais do texto já renderizado
 * (TXT) ou serializado (JSON). Pura, sem Electron/fs. Valores conhecidos são
 * aplicados de forma case-insensitive; placeholders não têm aspas nem quebras
 * para o JSON continuar válido.
 */
export function redactPersonalData(text: string, known: KnownPersonalData = {}): string {
  if (!text) return text
  let output = text

  // 1. Caminhos `C:\Users\…` (texto e JSON escapado) antes do username.
  output = output.replace(DRIVE_USERS_PATH_RE, PATH_REDACTED)

  // 2. Caminhos conhecidos (USERPROFILE/APPDATA/LOCALAPPDATA/TEMP), maiores primeiro.
  const paths = (known.paths ?? [])
    .map((path) => path.trim())
    .filter((path) => path.length >= 3)
    .sort((a, b) => b.length - a.length)
  for (const path of paths) {
    output = replaceLiteral(output, path, PATH_REDACTED)
    const escaped = path.replace(/\\/g, '\\\\')
    if (escaped !== path) output = replaceLiteral(output, escaped, PATH_REDACTED)
  }

  // 3. Hostname/username exatos (valores curtos demais destruiriam o texto).
  for (const value of [known.hostname, known.username]) {
    const trimmed = value?.trim()
    if (!trimmed || trimmed.length < 3) continue
    const pattern = new RegExp(`(?<![\\w])${escapeRegExp(trimmed)}(?![\\w])`, 'gi')
    output = output.replace(pattern, REDACTED)
  }

  // 4. IPv4 válido (octetos 0–255).
  output = output.replace(IPV4_RE, (match) => (isValidIpv4(match) ? IP_REDACTED : match))

  // 5. IPv6 completo/comprimido — valida antes para não estragar horas/versões.
  output = output.replace(IPV6_CANDIDATE_RE, (match) => (isValidIpv6(match) ? IP_REDACTED : match))

  // 6. MAC.
  output = output.replace(MAC_RE, MAC_REDACTED)

  // 7. E-mail.
  output = output.replace(EMAIL_RE, EMAIL_REDACTED)

  // 8. GUID.
  output = output.replace(GUID_RE, GUID_REDACTED)

  // 9. Product key.
  output = output.replace(PRODUCT_KEY_RE, REDACTED)

  // 10. Rótulos (`hostname:`, `serial=`, `product key:`...) + valor.
  output = output.replace(SENSITIVE_LABEL_RE, `$1${REDACTED}`)

  return output
}
