// Tipos e lógica pura do checklist pré-jogo (Dashboard).
//
// FRONTEIRA: este arquivo não importa nada de `main/`, `preload/` ou
// `renderer/` — é a fonte única compartilhada pelos três processos (mesmo
// padrão de `display.ts`). Só regras puras: quem executa `powercfg`/`reg` e lê
// hardware/disco é o main.
//
// Regra central: ausência de leitura NUNCA vira `ok` por suposição. Todo item
// indefinido devolve `desconhecido` com um motivo curto em pt-BR.

import type { DisplayInfo } from './display'

export type PreJogoStatus = 'ok' | 'atencao' | 'desconhecido'

/** Chave fixa da tela nativa do Windows — nunca uma URI vinda do renderer. */
export type PreJogoSettingsKey =
  'display' | 'energia' | 'game-mode' | 'graficos' | 'windows-update' | 'armazenamento'

export interface PreJogoItem {
  id: string
  titulo: string
  status: PreJogoStatus
  motivo: string
  comoCorrigir: string
  /** Presente quando existe uma tela de Configurações do Windows para abrir. */
  settings?: PreJogoSettingsKey
}

/** Referência mínima do jogo selecionado — nunca carrega `exePath`. */
export interface PreJogoGameRef {
  id: string
  name: string
  /** Letra normalizada ("C:"), derivada do executável. */
  drive: string
}

export interface PreJogoSnapshot {
  /** false fora do Windows — a UI mostra o aviso e desabilita a verificação. */
  supported: boolean
  /** ISO da leitura; null quando não houve leitura válida. */
  at: string | null
  items: PreJogoItem[]
  game?: PreJogoGameRef
  error?: string
}

export interface PreJogoCheckParams {
  /** true = ignora o cache de 30 s ("Verificar de novo"). */
  force?: boolean
  /** Jogo da Biblioteca usado só para avaliar o espaço em disco. */
  gameId?: string
}

export const PRE_JOGO_CACHE_TTL_MS = 30_000
export const PRE_JOGO_DRIVER_MAX_AGE_MONTHS = 12
export const PRE_JOGO_DISK_FREE_MIN_PERCENT = 10
/** Mesmo limite de `GAME_ID_MAX_LENGTH` (`main/games/naming.ts`). */
export const PRE_JOGO_GAME_ID_MAX_LENGTH = 200

/**
 * GUIDs conhecidos dos planos de energia. O texto do `powercfg` muda com o
 * idioma; só o GUID é estável.
 */
export const PRE_JOGO_POWER_SCHEME_GUIDS = {
  powerSaver: 'a1841308-3541-4fab-bc81-f71556f20b4a',
  balanced: '381b4222-f694-41f0-9685-ff5bb260df2e',
  highPerformance: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c',
  ultimate: 'e9a42b02-d5df-448d-aa00-03f14749eb61'
} as const

export type PreJogoPowerSchemeId = keyof typeof PRE_JOGO_POWER_SCHEME_GUIDS

// Chaves de registro lidas em modo somente leitura pelo main.
export const PRE_JOGO_GAME_MODE_KEY = 'HKCU\\Software\\Microsoft\\GameBar'
export const PRE_JOGO_GAME_MODE_VALUE = 'AutoGameModeEnabled'
export const PRE_JOGO_HAGS_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers'
export const PRE_JOGO_HAGS_VALUE = 'HwSchMode'
export const PRE_JOGO_REBOOT_WINDOWS_UPDATE_KEY =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'
export const PRE_JOGO_REBOOT_SERVICING_KEY =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'
export const PRE_JOGO_REBOOT_PENDING_RENAMES_KEY =
  'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager'
export const PRE_JOGO_REBOOT_PENDING_RENAMES_VALUE = 'PendingFileRenameOperations'

export const PRE_JOGO_SETTINGS_KEYS: readonly PreJogoSettingsKey[] = [
  'display',
  'energia',
  'game-mode',
  'graficos',
  'windows-update',
  'armazenamento'
]

/** Whitelist usada pelo IPC antes de mapear a chave para `ms-settings:`. */
export function isPreJogoSettingsKey(value: unknown): value is PreJogoSettingsKey {
  return typeof value === 'string' && PRE_JOGO_SETTINGS_KEYS.includes(value as PreJogoSettingsKey)
}

/**
 * Valida os parâmetros de `pre-jogo:check`. Aceita ausência, `{}` ou apenas
 * `{ force?, gameId? }`; qualquer chave extra, tipo errado ou `gameId`
 * vazio/acima de 200 caracteres → null.
 */
export function normalizePreJogoCheckParams(value: unknown): PreJogoCheckParams | null {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (key !== 'force' && key !== 'gameId') return null
  }
  if (raw.force !== undefined && typeof raw.force !== 'boolean') return null

  let gameId: string | undefined
  if (raw.gameId !== undefined) {
    if (typeof raw.gameId !== 'string') return null
    const trimmed = raw.gameId.trim()
    if (!trimmed || trimmed.length > PRE_JOGO_GAME_ID_MAX_LENGTH) return null
    gameId = trimmed
  }

  return {
    ...(raw.force === undefined ? {} : { force: raw.force }),
    ...(gameId === undefined ? {} : { gameId })
  }
}

const GUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** Extrai só o GUID do `powercfg /getactivescheme` (ignora o texto localizado). */
export function parsePowerSchemeGuid(stdout: unknown): string | null {
  if (typeof stdout !== 'string') return null
  const match = GUID_PATTERN.exec(stdout)
  return match ? match[0].toLowerCase() : null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Lê um `REG_DWORD` da saída de `reg query`. Devolve null quando o valor não
 * aparece, o tipo é diferente ou o número está fora de 32 bits.
 */
export function parseRegDword(stdout: unknown, valueName: string): number | null {
  if (typeof stdout !== 'string' || !valueName) return null
  const pattern = new RegExp(
    `^\\s*${escapeRegExp(valueName)}\\s+REG_DWORD(?:_LITTLE_ENDIAN)?\\s+(0x[0-9a-fA-F]+|\\d+)\\s*$`,
    'mi'
  )
  const match = pattern.exec(stdout)
  if (!match) return null
  const raw = match[1]
  const parsed = /^0x/i.test(raw) ? Number.parseInt(raw, 16) : Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0xffffffff) return null
  return parsed
}

/**
 * Deriva a letra do disco de um caminho absoluto do Windows. Rejeita UNC,
 * caminhos relativos, `C:foo` (relativo à unidade) e entradas vazias.
 */
export function gameDriveFromExePath(exePath: unknown): string | null {
  if (typeof exePath !== 'string') return null
  const text = exePath.trim()
  if (!text || text.includes('\0')) return null
  const match = /^([A-Za-z]):[\\/]/.exec(text)
  return match ? `${match[1].toUpperCase()}:` : null
}

const MONITOR_AJUDA =
  'Abra Configurações > Sistema > Vídeo > Vídeo avançado e escolha a taxa máxima disponível para a resolução atual.'

function monitorItem(
  id: string,
  titulo: string,
  status: PreJogoStatus,
  motivo: string
): PreJogoItem {
  return {
    id,
    titulo,
    status,
    motivo,
    comoCorrigir: MONITOR_AJUDA,
    settings: 'display'
  }
}

/**
 * Um item por monitor: compara a taxa atual com a maior taxa aceita pela
 * resolução atual. Monitor sem a resolução na lista vira `desconhecido` — não
 * há como afirmar qual seria a taxa máxima.
 */
export function buildMonitorItems(info: DisplayInfo): PreJogoItem[] {
  if (!info.ok || info.displays.length === 0) {
    return [
      monitorItem(
        'monitor',
        'Taxa de atualização',
        'desconhecido',
        info.error?.trim() || 'O Windows não informou os monitores conectados.'
      )
    ]
  }

  return info.displays.map((display, index) => {
    const id = `monitor-${index + 1}`
    const name = display.name.trim() || `monitor ${index + 1}`
    const titulo = `Taxa de atualização — ${name}`
    const resolution = display.resolutions.find(
      (entry) => entry.width === display.width && entry.height === display.height
    )
    // Taxa inválida na lista não pode virar "até NaN Hz": só entram números
    // finitos e positivos; sem nenhum, a taxa máxima é desconhecida.
    const rates = (resolution?.refreshRates ?? []).filter(
      (rate): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate > 0
    )
    const maxHz = rates.length > 0 ? Math.max(...rates) : null
    const currentHz = display.refreshHz

    if (maxHz === null || !Number.isFinite(currentHz) || currentHz <= 0) {
      return monitorItem(
        id,
        titulo,
        'desconhecido',
        'O Windows não informou a taxa máxima desta resolução.'
      )
    }

    if (currentHz >= maxHz) {
      return monitorItem(
        id,
        titulo,
        'ok',
        `Está em ${currentHz} Hz, a taxa máxima de ${maxHz} Hz para ${display.width} × ${display.height}.`
      )
    }

    return monitorItem(
      id,
      titulo,
      'atencao',
      `Está em ${currentHz} Hz, mas esta resolução aceita até ${maxHz} Hz.`
    )
  })
}

export function evaluatePowerScheme(guid: string | null): PreJogoItem {
  const base = {
    id: 'energia',
    titulo: 'Plano de energia',
    comoCorrigir:
      'Abra Configurações > Sistema > Energia e escolha Alto desempenho ou Ultimate Performance.',
    settings: 'energia' as const
  }

  if (!guid) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'Não foi possível ler o plano de energia ativo.'
    }
  }

  const normalized = guid.toLowerCase()
  if (normalized === PRE_JOGO_POWER_SCHEME_GUIDS.powerSaver) {
    return {
      ...base,
      status: 'atencao',
      motivo: 'O plano Economia de energia reduz o desempenho em jogos.'
    }
  }
  if (normalized === PRE_JOGO_POWER_SCHEME_GUIDS.balanced) {
    return {
      ...base,
      status: 'atencao',
      motivo: 'O plano Equilibrado pode reduzir o desempenho em jogos.'
    }
  }
  if (normalized === PRE_JOGO_POWER_SCHEME_GUIDS.highPerformance) {
    return { ...base, status: 'ok', motivo: 'O plano Alto desempenho está ativo.' }
  }
  if (normalized === PRE_JOGO_POWER_SCHEME_GUIDS.ultimate) {
    return { ...base, status: 'ok', motivo: 'O plano Ultimate Performance está ativo.' }
  }
  return {
    ...base,
    status: 'desconhecido',
    motivo: 'Plano de energia personalizado (GUID não reconhecido).'
  }
}

export function evaluateGameMode(value: number | null): PreJogoItem {
  const base = {
    id: 'game-mode',
    titulo: 'Game Mode',
    comoCorrigir: 'Abra Configurações > Jogos > Game Mode e ligue o modo de jogo.',
    settings: 'game-mode' as const
  }

  if (value === 1) {
    return { ...base, status: 'ok', motivo: 'O Game Mode do Windows está ligado.' }
  }
  if (value === 0) {
    return { ...base, status: 'atencao', motivo: 'O Game Mode do Windows está desligado.' }
  }
  if (value === null) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'O Windows não gravou o estado do Game Mode; o padrão pode variar.'
    }
  }
  return {
    ...base,
    status: 'desconhecido',
    motivo: 'O Windows informou um valor inesperado para o Game Mode.'
  }
}

export function evaluateHags(value: number | null): PreJogoItem {
  const base = {
    id: 'hags',
    titulo: 'Agendamento de GPU (HAGS)',
    comoCorrigir:
      'Abra Configurações > Sistema > Vídeo > Elementos gráficos e ligue o agendamento de GPU acelerado por hardware.',
    settings: 'graficos' as const
  }

  if (value === 2) {
    return { ...base, status: 'ok', motivo: 'O HAGS está ligado.' }
  }
  if (value === 1) {
    return { ...base, status: 'atencao', motivo: 'O HAGS está desligado.' }
  }
  if (value === null) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'O Windows não informou o estado do HAGS.'
    }
  }
  return {
    ...base,
    status: 'desconhecido',
    motivo: 'O Windows informou um valor inesperado para o HAGS.'
  }
}

interface DateParts {
  year: number
  month: number
  day: number
}

function parseDriverDate(value: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

/**
 * Idade do driver em meses de calendário. Exatamente 12 meses ainda é `ok`;
 * acima disso vira `atencao`. Data ausente, inválida ou futura é `desconhecido`.
 */
export function evaluateDriverAge(driverDate: string | null, nowMs: number): PreJogoItem {
  const base = {
    id: 'driver',
    titulo: 'Driver de vídeo',
    comoCorrigir:
      'Atualize o driver de vídeo pelo aplicativo do fabricante ou pelo Windows Update.',
    settings: 'windows-update' as const
  }

  if (!driverDate) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'A data do driver de vídeo não foi informada.'
    }
  }
  const parts = parseDriverDate(driverDate)
  if (!parts || !Number.isFinite(nowMs)) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'A data do driver de vídeo é inválida.'
    }
  }

  const now = new Date(nowMs)
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const driverDay = Date.UTC(parts.year, parts.month - 1, parts.day)
  // Qualquer data futura é leitura inválida — sem tolerância de 24 h.
  if (driverDay > today) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'A data do driver de vídeo está no futuro.'
    }
  }

  let months = (now.getUTCFullYear() - parts.year) * 12 + (now.getUTCMonth() - (parts.month - 1))
  if (now.getUTCDate() < parts.day) months -= 1
  if (months < 0) months = 0

  if (months > PRE_JOGO_DRIVER_MAX_AGE_MONTHS) {
    return {
      ...base,
      status: 'atencao',
      motivo: `Driver de ${driverDate} com ${months} meses. Atualize para a versão mais recente.`
    }
  }
  return {
    ...base,
    status: 'ok',
    motivo: `Driver de ${driverDate} com ${months} meses.`
  }
}

export interface PreJogoDiskFreeInput {
  /** Letra normalizada ("C:") ou null quando nenhum jogo foi selecionado. */
  drive: string | null
  freeBytes: number | null
  totalBytes: number | null
}

function formatGb(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace('.', ',')} GB`
}

/**
 * Percentual com no máximo uma casa e **truncado**, nunca arredondado para
 * cima: 9,99% não pode aparecer como "10%" num item de atenção.
 */
function formatPercent(percent: number): string {
  const truncated = Math.floor(percent * 10) / 10
  return `${truncated.toFixed(1).replace('.', ',').replace(/,0$/, '')}%`
}

/**
 * Espaço livre no volume do jogo. Abaixo de 10% vira `atencao`; sem volume ou
 * sem os tamanhos informados vira `desconhecido`.
 */
export function evaluateDiskFree(input: PreJogoDiskFreeInput): PreJogoItem {
  const base = {
    id: 'disco',
    titulo: 'Espaço no disco',
    comoCorrigir: 'Libere espaço no disco do jogo ou escolha outro disco na instalação.',
    settings: 'armazenamento' as const
  }

  const drive = typeof input.drive === 'string' ? input.drive.trim() : ''
  if (!drive) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'Selecione um jogo para conferir o espaço no disco dele.'
    }
  }

  const free = input.freeBytes
  const total = input.totalBytes
  const valid =
    typeof free === 'number' &&
    Number.isFinite(free) &&
    free >= 0 &&
    typeof total === 'number' &&
    Number.isFinite(total) &&
    total > 0 &&
    free <= total
  if (!valid) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: `O Windows não informou o espaço livre do disco ${drive}.`
    }
  }

  const percent = (free / total) * 100
  const percentText = formatPercent(percent)
  if (percent < PRE_JOGO_DISK_FREE_MIN_PERCENT) {
    return {
      ...base,
      status: 'atencao',
      motivo: `O disco ${drive} tem ${formatGb(free)} livres (${percentText}).`
    }
  }
  return {
    ...base,
    status: 'ok',
    motivo: `O disco ${drive} tem ${formatGb(free)} livres (${percentText}).`
  }
}

export interface PreJogoRebootSources {
  /** true = fonte pendente; false = ausente/limpa; null = erro inesperado. */
  windowsUpdate: boolean | null
  servicing: boolean | null
  pendingRenames: boolean | null
}

/**
 * Reinício pendente por três fontes. Qualquer fonte pendente → `atencao`;
 * erro em qualquer fonte (sem pendência confirmada) → `desconhecido`.
 */
function isRebootSource(value: unknown): value is boolean | null {
  return value === true || value === false || value === null
}

export function evaluateReboot(sources: PreJogoRebootSources): PreJogoItem {
  const base = {
    id: 'reinicio',
    titulo: 'Reinício pendente',
    comoCorrigir: 'Conclua o reinício do Windows antes de jogar.',
    settings: 'windows-update' as const
  }

  // Campo ausente/undefined não é "sem pendência": qualquer fonte precisa ter
  // sido lida (true/false) ou declarada como erro (null) para não virar `ok`.
  if (
    !sources ||
    typeof sources !== 'object' ||
    !isRebootSource(sources.windowsUpdate) ||
    !isRebootSource(sources.servicing) ||
    !isRebootSource(sources.pendingRenames)
  ) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'Não foi possível confirmar se há reinício pendente.'
    }
  }

  if (
    sources.windowsUpdate === true ||
    sources.servicing === true ||
    sources.pendingRenames === true
  ) {
    return {
      ...base,
      status: 'atencao',
      motivo: 'O Windows tem uma atualização ou instalação aguardando reinício.'
    }
  }
  if (
    sources.windowsUpdate === null ||
    sources.servicing === null ||
    sources.pendingRenames === null
  ) {
    return {
      ...base,
      status: 'desconhecido',
      motivo: 'Não foi possível confirmar se há reinício pendente.'
    }
  }
  return { ...base, status: 'ok', motivo: 'Nenhum reinício pendente encontrado.' }
}

/**
 * VRR/G-Sync na v1: sempre `desconhecido`. O Windows não expõe o estado
 * efetivo de forma confiável sem ferramenta de terceiros; não prometemos
 * detecção até validar uma fonte read-only em Windows 10 e 11.
 */
export function buildVrrItem(): PreJogoItem {
  return {
    id: 'vrr',
    titulo: 'VRR / G-Sync',
    status: 'desconhecido',
    motivo:
      'O Windows não expõe o estado efetivo de VRR/G-Sync de forma confiável (detecção a confirmar).',
    comoCorrigir:
      'Confira VRR/G-Sync no painel da placa de vídeo ou nas Configurações de vídeo avançado.',
    settings: 'graficos'
  }
}
