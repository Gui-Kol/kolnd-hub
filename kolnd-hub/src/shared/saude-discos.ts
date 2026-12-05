// Tipos e normalizadores puros da aba "Saúde dos discos" (Meu PC).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `saude-windows.ts`). Quem executa o PowerShell é o main; o
// renderer só formata o que recebe.
//
// Regra central: campo ausente/desconhecido NUNCA vira número inventado. O
// normalizador devolve `{ valor: null, motivo }` e a UI mostra "—" com o
// motivo técnico curto.

export type SaudeDiscoTipo = 'ssd' | 'hdd' | 'nvme' | 'desconhecido'

/** Chip de saúde: verde (ok), âmbar (atenção), vermelho (crítico), cinza (desconhecido). */
export type SaudeDiscoNivel = 'ok' | 'atencao' | 'critico' | 'desconhecido'

/** Origem da leitura: básica (sem UAC) ou elevada (UAC). */
export type SaudeDiscosOrigem = 'basic' | 'admin'

/** Valor de um campo com o motivo técnico quando indisponível. */
export interface SaudeDiscoValor<T> {
  valor: T | null
  motivo?: string
}

export interface SaudeDiscoVolume {
  /** Letra normalizada ("C:") ou null quando o volume não tem letra. */
  letra: string | null
  rotulo: string | null
  sistemaArquivos: string | null
  tamanhoBytes: SaudeDiscoValor<number>
  livreBytes: SaudeDiscoValor<number>
  /** Percentual livre 0–100 (arredondado) ou null com motivo. */
  livrePercent: SaudeDiscoValor<number>
  /** DriveType do Windows ("Fixed", "Removable", ...). */
  tipoUnidade: string | null
}

export interface SaudeDisco {
  /** DeviceId/Number do Windows — nunca número de série. */
  id: string
  nome: string
  tipo: SaudeDiscoTipo
  /** Motivo quando `tipo === 'desconhecido'`. */
  tipoMotivo?: string
  saude: SaudeDiscoNivel
  /** HealthStatus/OperationalStatus crus, em texto; null quando ausentes. */
  saudeDetalhe: string | null
  /** Motivo quando `saude === 'desconhecido'`. */
  saudeMotivo?: string
  tamanhoBytes: SaudeDiscoValor<number>
  desgaste: SaudeDiscoValor<number>
  horasLigado: SaudeDiscoValor<number>
  temperaturaC: SaudeDiscoValor<number>
  errosLeitura: SaudeDiscoValor<number>
  errosEscrita: SaudeDiscoValor<number>
  volumes: SaudeDiscoVolume[]
}

/** Retorno dos canais `saude-discos:get` e `saude-discos:refresh`. */
export interface SaudeDiscosSnapshot {
  /** false fora do Windows — a UI mostra o aviso e desabilita os botões. */
  supported: boolean
  /** ISO da leitura; null quando não houve leitura válida. */
  at: string | null
  source: SaudeDiscosOrigem
  disks: SaudeDisco[]
  /** Volumes sem letra associada a um disco físico (nunca descartados em silêncio). */
  volumesSemDisco?: SaudeDiscoVolume[]
  error?: string
}

/** Parâmetros aceitos por `saude-discos:get`. */
export interface SaudeDiscosGetParams {
  /** true = leitura elevada (UAC) com os contadores SMART. */
  elevated?: boolean
}

/** Entrada bruta do PowerShell (ou do snapshot elevado), sempre `unknown`. */
export interface SaudeDiscosRawData {
  physical?: unknown
  disks?: unknown
  volumes?: unknown
  reliability?: unknown
}

export interface SaudeDiscosNormalizeOptions {
  source: SaudeDiscosOrigem
}

export interface SaudeDiscosNormalized {
  disks: SaudeDisco[]
  /** Volumes que não puderam ser associados a um disco (ex.: sem letra). */
  volumesSemDisco: SaudeDiscoVolume[]
}

/** Teto defensivo de itens por lista — a saída do PowerShell nunca é confiável. */
export const SAUDE_DISCOS_MAX_DISKS = 64
export const SAUDE_DISCOS_MAX_VOLUMES = 128

const MAX_TEXT = 160
const MAX_ARQUIVOS = 40
const MAX_ROTULO = 80

/**
 * Valida os parâmetros de `saude-discos:get`. Aceita ausência de payload,
 * `{}` ou `{ elevated: boolean }`; qualquer chave extra ou tipo errado → null.
 */
export function normalizeSaudeDiscosGetParams(value: unknown): SaudeDiscosGetParams | null {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (key !== 'elevated') return null
  }
  if (raw.elevated !== undefined && typeof raw.elevated !== 'boolean') return null
  return raw.elevated === undefined ? {} : { elevated: raw.elevated }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value === undefined || value === null) return []
  return [value]
}

function asText(value: unknown, maxLength = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  return text.slice(0, maxLength)
}

function asKey(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, MAX_TEXT)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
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

function asBytes(value: unknown): number | null {
  const number = asNumber(value)
  if (number === null || number < 0) return null
  return Math.round(number)
}

function asPercent(value: unknown): number | null {
  const number = asNumber(value)
  if (number === null) return null
  return Math.min(100, Math.max(0, Math.round(number)))
}

function asNonNegativeInt(value: unknown): number | null {
  const number = asNumber(value)
  if (number === null || number < 0) return null
  return Math.round(number)
}

/** Normaliza uma letra de unidade do Windows ("C", "c:", " C ") para "C:". */
export function normalizeSaudeDiscoLetra(value: unknown): string | null {
  const text = asText(value, 8)
  if (!text) return null
  const match = text.toUpperCase().match(/^([A-Z]):?$/)
  return match ? `${match[1]}:` : null
}

/**
 * Classifica o tipo de mídia. NVMe vence MediaType porque o driver costuma
 * reportar "Unspecified"/"SSD" para NVMe; sem certeza, devolve desconhecido.
 */
export function classifySaudeDiscoTipo(
  mediaType: unknown,
  busType: unknown
): { tipo: SaudeDiscoTipo; motivo?: string } {
  const media = (asText(mediaType, MAX_ARQUIVOS) ?? '').toLowerCase()
  const bus = (asText(busType, MAX_ARQUIVOS) ?? '').toLowerCase()
  if (bus.includes('nvme')) return { tipo: 'nvme' }
  if (media.includes('ssd')) return { tipo: 'ssd' }
  if (media.includes('hdd')) return { tipo: 'hdd' }
  return { tipo: 'desconhecido', motivo: 'tipo de mídia não informado pelo driver' }
}

/**
 * Classifica a saúde operacional a partir de HealthStatus/OperationalStatus.
 * "Predictive Failure" é atenção; "Error"/"Unhealthy" é crítico. Qualquer
 * coisa não reconhecida fica desconhecida — nunca vira "saudável" por omissão.
 */
export function classifySaudeDisco(
  healthStatus: unknown,
  operationalStatus: unknown
): { nivel: SaudeDiscoNivel; detalhe: string | null; motivo?: string } {
  const health = asText(healthStatus, MAX_ARQUIVOS)
  const operationalText = Array.isArray(operationalStatus)
    ? operationalStatus
        .map((value) => asText(value, MAX_ARQUIVOS))
        .filter((value): value is string => value !== null)
        .join(', ')
    : asText(operationalStatus, MAX_ARQUIVOS)
  const operational = operationalText || null
  const combined = `${health ?? ''} ${operational ?? ''}`.toLowerCase()
  const detalhe = [health, operational].filter((value): value is string => !!value).join(' · ')

  let nivel: SaudeDiscoNivel = 'desconhecido'
  if (/predictive/.test(combined)) {
    nivel = 'atencao'
  } else if (/unhealthy|failed|failure|error|lost communication|no contact/.test(combined)) {
    nivel = 'critico'
  } else if (/warning|degraded|stressed/.test(combined)) {
    nivel = 'atencao'
  } else if (/healthy/.test(combined) || /(^|[^a-z])ok([^a-z]|$)/.test(combined)) {
    nivel = 'ok'
  }

  return {
    nivel,
    detalhe: detalhe || null,
    ...(nivel === 'desconhecido' ? { motivo: 'saúde não informada pelo driver' } : {})
  }
}

function missingValue<T>(motivo: string): SaudeDiscoValor<T> {
  return { valor: null, motivo }
}

function counterValue(
  counter: Record<string, unknown> | null,
  field: string,
  source: SaudeDiscosOrigem,
  fieldReason: string,
  normalize: (value: unknown) => number | null
): SaudeDiscoValor<number> {
  // Sem UAC não há contador de confiabilidade: o motivo honesto é o UAC.
  if (source === 'basic') return missingValue('requer administrador')
  if (!counter) return missingValue('contador de confiabilidade indisponível')
  const value = normalize(counter[field])
  return value === null ? missingValue(fieldReason) : { valor: value }
}

/** Fontes de horas ligado no snapshot elevado: contador e log SMART do NVMe. */
const HORAS_LIGADO_FIELDS = ['PowerOnHours', 'PowerOnHoursAlt'] as const

/**
 * Horas ligado tem duas fontes na leitura elevada: o
 * `Get-StorageReliabilityCounter` e o log SMART/Health do NVMe
 * (`PowerOnHoursAlt`, lido por IOCTL no mesmo script). O Windows costuma
 * devolver 0 no contador de NVMe mesmo quando o SMART tem o valor real, então
 * o primeiro positivo vence.
 *
 * Quando TODAS as fontes devolvem 0, aceitamos 0 só se não houver outro
 * contador de uso (desgaste/temperatura). Desgaste ou temperatura presentes
 * com 0 h é contradição → "não disponível" com motivo, nunca um 0 enganoso.
 */
function horasLigadoValue(
  counter: Record<string, unknown> | null,
  source: SaudeDiscosOrigem,
  fieldReason: string
): SaudeDiscoValor<number> {
  if (source === 'basic') return missingValue('requer administrador')
  if (!counter) return missingValue('contador de confiabilidade indisponível')

  const readings = HORAS_LIGADO_FIELDS.map((field) => asNonNegativeInt(counter[field])).filter(
    (value): value is number => value !== null
  )
  if (readings.length === 0) return missingValue(fieldReason)

  const positive = readings.find((value) => value > 0)
  if (positive !== undefined) return { valor: positive }

  const wear = asPercent(counter.Wear)
  const temperature = asNumber(counter.Temperature)
  if (wear !== null || temperature !== null) {
    return missingValue('horas ligado vieram 0, mas há desgaste/temperatura')
  }
  return { valor: 0 }
}

function normalizeVolume(record: Record<string, unknown>): SaudeDiscoVolume {
  const tamanho = asBytes(record.Size)
  const livre = asBytes(record.SizeRemaining)
  let livrePercent: SaudeDiscoValor<number>
  if (tamanho === null) {
    livrePercent = missingValue('tamanho do volume indisponível')
  } else if (tamanho <= 0) {
    livrePercent = missingValue('volume sem tamanho utilizável')
  } else if (livre === null) {
    livrePercent = missingValue('espaço livre não informado')
  } else {
    livrePercent = { valor: Math.min(100, Math.max(0, Math.round((livre / tamanho) * 100))) }
  }

  return {
    letra: normalizeSaudeDiscoLetra(record.DriveLetter),
    rotulo: asText(record.FileSystemLabel, MAX_ROTULO),
    sistemaArquivos: asText(record.FileSystem, MAX_ARQUIVOS),
    tamanhoBytes:
      tamanho === null ? missingValue('tamanho não informado pelo driver') : { valor: tamanho },
    livreBytes:
      livre === null ? missingValue('espaço livre não informado pelo driver') : { valor: livre },
    livrePercent,
    tipoUnidade: asText(record.DriveType, MAX_ARQUIVOS)
  }
}

function parseRecords(value: unknown, limit: number): Array<Record<string, unknown>> {
  return toArray(value)
    .slice(0, limit)
    .map(asRecord)
    .filter((record): record is Record<string, unknown> => record !== null)
}

function indexByKey(
  records: Array<Record<string, unknown>>,
  field: string
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  for (const record of records) {
    const key = asKey(record[field])
    if (key && !map.has(key)) map.set(key, record)
  }
  return map
}

/**
 * Normaliza a saída bruta do PowerShell (ou do snapshot elevado) em discos e
 * volumes prontos para a UI. Função pura — não toca em processo, disco ou rede.
 */
export function normalizeSaudeDiscosData(
  raw: unknown,
  options: SaudeDiscosNormalizeOptions
): SaudeDiscosNormalized {
  const source = options.source
  const record = asRecord(raw) ?? {}
  const physical = parseRecords(record.physical, SAUDE_DISCOS_MAX_DISKS)
  const diskRecords = parseRecords(record.disks, SAUDE_DISCOS_MAX_DISKS)
  const volumeRecords = parseRecords(record.volumes, SAUDE_DISCOS_MAX_VOLUMES)
  const reliability = parseRecords(record.reliability, SAUDE_DISCOS_MAX_DISKS)

  const diskByNumber = indexByKey(diskRecords, 'Number')
  const reliabilityByDeviceId = indexByKey(reliability, 'DeviceId')
  const volumes = volumeRecords.map(normalizeVolume)
  const usedLetters = new Set<string>()

  function attachVolumes(letters: Set<string>): SaudeDiscoVolume[] {
    if (letters.size === 0) return []
    const attached = volumes.filter((volume) => volume.letra !== null && letters.has(volume.letra))
    for (const volume of attached) {
      if (volume.letra) usedLetters.add(volume.letra)
    }
    return attached
  }

  const disks: SaudeDisco[] = []

  if (physical.length > 0) {
    physical.forEach((entry, index) => {
      const id = asKey(entry.DeviceId) ?? `disco-${index + 1}`
      const diskRecord = diskByNumber.get(id) ?? null
      const letters = new Set(
        toArray(diskRecord?.DriveLetters)
          .map((value) => normalizeSaudeDiscoLetra(value))
          .filter((value): value is string => value !== null)
      )
      const counter = reliabilityByDeviceId.get(id) ?? null
      const tipo = classifySaudeDiscoTipo(entry.MediaType, entry.BusType)
      const saude = classifySaudeDisco(
        entry.HealthStatus ?? diskRecord?.HealthStatus,
        entry.OperationalStatus ?? diskRecord?.OperationalStatus
      )
      const tamanho = asBytes(entry.Size) ?? asBytes(diskRecord?.Size)

      disks.push({
        id,
        nome:
          asText(entry.FriendlyName, MAX_TEXT) ??
          asText(diskRecord?.FriendlyName, MAX_TEXT) ??
          'Disco sem nome',
        tipo: tipo.tipo,
        ...(tipo.motivo ? { tipoMotivo: tipo.motivo } : {}),
        saude: saude.nivel,
        saudeDetalhe: saude.detalhe,
        ...(saude.motivo ? { saudeMotivo: saude.motivo } : {}),
        tamanhoBytes:
          tamanho === null ? missingValue('tamanho não informado pelo driver') : { valor: tamanho },
        desgaste: counterValue(counter, 'Wear', source, 'o driver não expõe desgaste', asPercent),
        horasLigado: horasLigadoValue(counter, source, 'o driver não expõe horas ligado'),
        temperaturaC: counterValue(
          counter,
          'Temperature',
          source,
          'o driver não expõe temperatura',
          asNumber
        ),
        errosLeitura: counterValue(
          counter,
          'ReadErrorsTotal',
          source,
          'o driver não expõe erros de leitura',
          asNonNegativeInt
        ),
        errosEscrita: counterValue(
          counter,
          'WriteErrorsTotal',
          source,
          'o driver não expõe erros de escrita',
          asNonNegativeInt
        ),
        volumes: attachVolumes(letters)
      })
    })
  } else {
    // Sem Get-PhysicalDisk (ex.: driver/Storage indisponível): ainda mostramos
    // o que Get-Disk entregou, com os campos de confiabilidade honestamente nulos.
    diskRecords.slice(0, SAUDE_DISCOS_MAX_DISKS).forEach((entry, index) => {
      const id = asKey(entry.Number) ?? `disco-${index + 1}`
      const letters = new Set(
        toArray(entry.DriveLetters)
          .map((value) => normalizeSaudeDiscoLetra(value))
          .filter((value): value is string => value !== null)
      )
      const saude = classifySaudeDisco(entry.HealthStatus, entry.OperationalStatus)
      const tamanho = asBytes(entry.Size)

      disks.push({
        id,
        nome: asText(entry.FriendlyName, MAX_TEXT) ?? 'Disco sem nome',
        tipo: 'desconhecido',
        tipoMotivo: 'tipo de mídia não informado pelo driver',
        saude: saude.nivel,
        saudeDetalhe: saude.detalhe,
        ...(saude.motivo ? { saudeMotivo: saude.motivo } : {}),
        tamanhoBytes:
          tamanho === null ? missingValue('tamanho não informado pelo driver') : { valor: tamanho },
        desgaste: counterValue(null, 'Wear', source, 'o driver não expõe desgaste', asPercent),
        horasLigado: horasLigadoValue(null, source, 'o driver não expõe horas ligado'),
        temperaturaC: counterValue(
          null,
          'Temperature',
          source,
          'o driver não expõe temperatura',
          asNumber
        ),
        errosLeitura: counterValue(
          null,
          'ReadErrorsTotal',
          source,
          'o driver não expõe erros de leitura',
          asNonNegativeInt
        ),
        errosEscrita: counterValue(
          null,
          'WriteErrorsTotal',
          source,
          'o driver não expõe erros de escrita',
          asNonNegativeInt
        ),
        volumes: attachVolumes(letters)
      })
    })
  }

  const volumesSemDisco = volumes.filter(
    (volume) => volume.letra === null || !usedLetters.has(volume.letra)
  )

  return { disks, volumesSemDisco }
}
