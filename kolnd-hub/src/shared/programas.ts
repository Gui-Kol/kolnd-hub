// Contratos e lógica pura da aba **Programas** (Meu PC → Programas).
//
// FRONTEIRA: importável por `main/`, `preload/` e `renderer/`. Este arquivo NÃO
// pode importar `electron`, `fs` ou qualquer módulo de plataforma: tudo aqui é
// determinístico e testável sem tocar no registro/processos. O main é quem
// consulta o registro, executa desinstaladores e apaga resíduos.
//
// Segurança em primeiro lugar: o renderer recebe apenas `id` opaco (SHA-1 do
// caminho da chave do registro) + metadados de exibição. Comando de
// desinstalação e argumentos NUNCA atravessam o IPC.

export type ProgramaScope = 'machine' | 'user' | 'both'

/**
 * `ok` = tem comando de desinstalação suportado;
 * `no-uninstaller` = entrada do registro sem UninstallString/QuietUninstallString;
 * `unsupported` = comando presente, mas recusado pela allowlist (cmd/powershell,
 * caminho relativo, executável do Windows etc.).
 */
export type ProgramaStatus = 'ok' | 'no-uninstaller' | 'unsupported'

/** Item exibido na lista da aba Programas (sem comando nem caminho de chave). */
export interface ProgramaItem {
  /** SHA-1 hex do caminho da chave do registro — id opaco usado pelo IPC. */
  id: string
  name: string
  publisher?: string
  version?: string
  installLocation?: string
  /** EstimatedSize do registro (KB) convertido para bytes. */
  estimatedSizeBytes?: number
  scope: ProgramaScope
  status: ProgramaStatus
  /** Motivo em pt-BR quando status !== 'ok'. */
  reason?: string
}

/**
 * Entrada bruta do registro Uninstall (uso interno do main). Não é enviada ao
 * renderer: `keyPath` permite recalcular o id e re-resolver a entrada antes de
 * executar qualquer desinstalação.
 */
export interface ProgramaRegistro {
  /** Caminho completo e canônico da chave (ex.: `HKLM:\...\Uninstall\{GUID}`). */
  keyPath: string
  displayName: string
  displayVersion?: string
  publisher?: string
  installLocation?: string
  uninstallString?: string
  quietUninstallString?: string
  estimatedSizeKb?: number
  scope: 'machine' | 'user'
}

/** Resultado de `programas:list`. */
export type ProgramasListResult = { ok: true; items: ProgramaItem[] } | { ok: false; error: string }

/** Fase do progresso por item (evento `programas:progress`). */
export type ProgramaProgressPhase = 'running' | 'done' | 'error' | 'needsAdmin'

export interface ProgramaProgress {
  id: string
  phase: ProgramaProgressPhase
  exitCode?: number
  error?: string
}

/** Resultado da desinstalação de um item. */
export interface ProgramaUninstallResult {
  id: string
  name: string
  ok: boolean
  /** true quando o EXE exige elevação e a UI deve oferecer "Executar como administrador". */
  needsAdmin: boolean
  exitCode: number | null
  /** Reinício necessário para concluir (códigos 3010/1641). */
  needsReboot?: boolean
  error?: string
  /** Saída limitada do desinstalador (laudo do item). */
  detail?: string
}

export interface ProgramasUninstallResult {
  ok: boolean
  results: ProgramaUninstallResult[]
  error?: string
}

/** Candidato de resíduo (pasta) encontrado para um programa. */
export interface ProgramaResidue {
  path: string
  /** Tamanho medido em bytes; null quando não foi possível medir. */
  sizeBytes: number | null
  /** true quando a medição parou no limite de tempo/profundidade. */
  truncated: boolean
}

export type ProgramasResiduesResult =
  { ok: true; id: string; name: string; residues: ProgramaResidue[] } | { ok: false; error: string }

export interface ProgramaDeleteResiduesResult {
  ok: boolean
  deleted: string[]
  errors: Array<{ path: string; error: string }>
  error?: string
}

/** Comando de desinstalação já validado (uso exclusivo do main). */
export type ProgramaComando =
  | { kind: 'msi'; exe: string; args: string[]; productCode: string }
  | { kind: 'exe'; exe: string; args: string[] }

export type ProgramaComandoResultado =
  { supported: true; command: ProgramaComando } | { supported: false; reason: string }

/** Executáveis que nunca podem ser chamados como desinstaladores (interpretadores de script). */
const BLOCKED_EXE_BASENAMES = new Set([
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe'
])

/** GUID canônico de produto MSI — 8-4-4-4-12 dígitos hexadecimais. */
const MSI_GUID_PATTERN =
  /\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}/

/** Id opaco: SHA-1 hex com até 64 caracteres (na prática, 40). */
const PROGRAMA_ID_PATTERN = /^[0-9a-f]{1,64}$/i

/** Pastas que jamais podem ser apagadas como resíduo. */
export const RESIDUE_BLOCKED_BASENAMES = [
  'microsoft',
  'windows',
  'temp',
  'programs',
  'common files'
] as const

/** Marcas próprias que nunca podem ser desinstaladas por esta aba. */
const PROTECTED_BRANDS = ['kolnd', 'kloud']

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return undefined
}

/** `true` para o valor 1 (número ou string) usado por SystemComponent. */
function isTruthyFlag(value: unknown): boolean {
  return value === 1 || value === '1' || value === true
}

/** Nome do executável (Windows) sem dependência de `node:path`. */
export function windowsBasename(value: string): string {
  const normalized = value.replace(/\//g, '\\')
  const index = normalized.lastIndexOf('\\')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

/**
 * Tokeniza uma linha de comando no padrão do Windows (aspas duplas, barras e
 * espaços). Devolve os tokens sem as aspas — o chamador usa `execFile` com argv
 * separado, nunca uma string de shell.
 */
export function parseWindowsCommandLine(raw: string): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return []

  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  let hasToken = false
  let backslashes = 0

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]

    if (char === '\\') {
      backslashes += 1
      continue
    }

    if (char === '"') {
      if (backslashes > 0) {
        current += '\\'.repeat(Math.floor(backslashes / 2))
        if (backslashes % 2 === 1) current += '"'
        else inQuotes = !inQuotes
        backslashes = 0
        hasToken = true
      } else {
        inQuotes = !inQuotes
        hasToken = true
      }
      continue
    }

    if (backslashes > 0) {
      current += '\\'.repeat(backslashes)
      backslashes = 0
    }

    if (!inQuotes && (char === ' ' || char === '\t')) {
      if (hasToken || current.length > 0) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    current += char
    hasToken = true
  }

  if (backslashes > 0) current += '\\'.repeat(backslashes)
  if (hasToken || current.length > 0) tokens.push(current)
  return tokens
}

/** `true` quando o caminho é absoluto no Windows (`C:\...` ou `\\servidor\share\...`). */
export function isAbsoluteWindowsPath(value: string): boolean {
  if (typeof value !== 'string') return false
  const normalized = value.replace(/\//g, '\\')
  return /^[a-zA-Z]:\\/.test(normalized) || /^\\\\[^\\]+\\[^\\]+/.test(normalized)
}

/** `true` quando o caminho está sob a pasta do Windows (C:\Windows\...). */
export function isUnderWindowsDirectory(value: string): boolean {
  const normalized = value.replace(/\//g, '\\')
  return /^[a-zA-Z]:\\windows(?:\\|$)/i.test(normalized)
}

/**
 * Extrai o ProductCode de `/I{GUID}` ou `/X{GUID}` (regex estrita). Retorna o
 * GUID em maiúsculas ou null quando não há um código de produto válido.
 */
export function extractMsiProductCode(raw: string): string | null {
  const tokens = parseWindowsCommandLine(raw)
  for (let index = 1; index < tokens.length; index += 1) {
    const match = /^\/[ix](.*)$/i.exec(tokens[index])
    if (!match) continue
    const inline = match[1].trim()
    const candidate = inline.length > 0 ? inline : (tokens[index + 1] ?? '')
    const guid = MSI_GUID_PATTERN.exec(candidate)
    if (guid) return guid[0].toUpperCase()
  }
  return null
}

/**
 * Resolve e valida o comando de desinstalação. Regras:
 * - msiexec só é aceito com um GUID `/I` ou `/X` válido (executado depois como
 *   `msiexec /x {GUID} /qn /norestart`);
 * - EXE precisa ser caminho absoluto, não pode ser um interpretador de script
 *   e não pode viver em `C:\Windows` (System32/SysWOW64);
 * - nada de shell: o resultado é sempre `{ exe, args[] }`.
 */
export function resolveProgramaCommand(raw: string | undefined): ProgramaComandoResultado {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { supported: false, reason: 'Sem comando de desinstalação.' }

  const tokens = parseWindowsCommandLine(text)
  if (tokens.length === 0 || !tokens[0]) {
    return { supported: false, reason: 'Comando de desinstalação vazio.' }
  }

  const exe = tokens[0]
  const args = tokens.slice(1)
  const base = windowsBasename(exe).toLowerCase()

  if (base === 'msiexec' || base === 'msiexec.exe') {
    const productCode = extractMsiProductCode(text)
    if (!productCode) {
      return {
        supported: false,
        reason: 'Comando MSI sem um código de produto (/I{GUID} ou /X{GUID}) válido.'
      }
    }
    return { supported: true, command: { kind: 'msi', exe, args, productCode } }
  }

  if (BLOCKED_EXE_BASENAMES.has(base)) {
    return {
      supported: false,
      reason: `Desinstalador não suportado (${base}): scripts e interpretadores são bloqueados.`
    }
  }

  if (!isAbsoluteWindowsPath(exe)) {
    return {
      supported: false,
      reason: 'O caminho do desinstalador não é absoluto — comando não suportado.'
    }
  }

  if (isUnderWindowsDirectory(exe)) {
    return {
      supported: false,
      reason: 'Executável da pasta do Windows bloqueado por segurança.'
    }
  }

  return { supported: true, command: { kind: 'exe', exe, args } }
}

/** Normaliza o caminho da chave do registro (case-insensitive, barras consistentes). */
export function normalizeRegistryKeyPath(keyPath: string): string {
  return keyPath.trim().replace(/\//g, '\\').replace(/\\+/g, '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * SHA-1 síncrono e puro (UTF-8) — usado só para o id opaco. Implementação local
 * para manter `shared/` livre de módulos de plataforma (o renderer importa este
 * arquivo apenas por tipos, mas o teste roda em Node sem depender de `crypto`).
 */
export function sha1Hex(text: string): string {
  const message = new TextEncoder().encode(text)
  const bitLength = message.length * 8

  // Padding: 0x80 + zeros até 56 mod 64 + 8 bytes (64 bits) de comprimento.
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64
  const bytes = new Uint8Array(paddedLength)
  bytes.set(message)
  bytes[message.length] = 0x80

  const view = new DataView(bytes.buffer)
  const highBits = Math.floor(bitLength / 0x100000000)
  const lowBits = bitLength >>> 0
  view.setUint32(paddedLength - 8, highBits)
  view.setUint32(paddedLength - 4, lowBits)

  const words = new Uint32Array(80)
  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0

  const rotateLeft = (value: number, bits: number): number =>
    ((value << bits) | (value >>> (32 - bits))) >>> 0

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4)
    }
    for (let index = 16; index < 80; index += 1) {
      const value = words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16]
      words[index] = rotateLeft(value, 1)
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let index = 0; index < 80; index += 1) {
      let f: number
      let k: number
      if (index < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (index < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = (rotateLeft(a, 5) + f + e + k + words[index]) >>> 0
      e = d
      d = c
      c = rotateLeft(b, 30)
      b = a
      a = temp
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }

  return [h0, h1, h2, h3, h4].map((word) => word.toString(16).padStart(8, '0')).join('')
}

/** Id opaco determinístico de uma entrada do registro. */
export function computeProgramaId(keyPath: string): string {
  return sha1Hex(normalizeRegistryKeyPath(keyPath))
}

/** Valida o id opaco recebido do renderer (hex, até 64 caracteres). */
export function isValidProgramaId(value: unknown): value is string {
  return typeof value === 'string' && PROGRAMA_ID_PATTERN.test(value)
}

/** Normaliza nome de app/pasta para comparação (sem ™/®, espaços extras e caixa). */
export function normalizeProgramName(value: string): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** `true` quando o nome pertence ao próprio Hub/Kloud Games (nunca desinstalar). */
export function isProtectedProgramName(name: string): boolean {
  const normalized = normalizeProgramName(name).replace(/[^a-z0-9]/g, '')
  if (!normalized) return false
  return PROTECTED_BRANDS.some((brand) => normalized.includes(brand))
}

function normalizeGroupKey(displayName: string, publisher: string | undefined): string {
  return `${normalizeProgramName(displayName)}\u0000${normalizeProgramName(publisher ?? '')}`
}

function evaluateEntry(entry: ProgramaRegistro): {
  status: ProgramaStatus
  reason?: string
} {
  const command = entry.uninstallString ?? entry.quietUninstallString
  if (!command) {
    return { status: 'no-uninstaller', reason: 'Entrada sem desinstalador no registro.' }
  }
  const resolved = resolveProgramaCommand(command)
  if (!resolved.supported) return { status: 'unsupported', reason: resolved.reason }
  return { status: 'ok' }
}

function statusRank(status: ProgramaStatus): number {
  if (status === 'ok') return 0
  if (status === 'unsupported') return 1
  return 2
}

/**
 * Parse tolerante da saída de `Get-ItemProperty ... | ConvertTo-Json -Compress`
 * de uma hive Uninstall. `basePath` é a chave-pai (ex.:
 * `HKLM:\SOFTWARE\...\Uninstall`) e `PSChildName` completa o caminho.
 *
 * Filtros aplicados aqui: DisplayName vazio, SystemComponent=1, ParentKeyName
 * presente (atualizações-filhas) e ReleaseType de update/hotfix. Entradas sem
 * comando continuam na lista como `no-uninstaller` (decisão de produto).
 */
export function parseProgramRegistryJson(
  json: string,
  basePath: string,
  scope: 'machine' | 'user'
): ProgramaRegistro[] {
  const raw = (json ?? '').replace(/^\uFEFF/, '').trim()
  if (!raw) return []

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  const items = Array.isArray(parsed) ? parsed : [parsed]
  const base = basePath.replace(/\\+$/, '')
  const entries: ProgramaRegistro[] = []

  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>

    const displayName = stringOrUndefined(record.DisplayName)
    if (!displayName) continue
    if (isTruthyFlag(record.SystemComponent)) continue

    const parentKeyName = stringOrUndefined(record.ParentKeyName)
    if (parentKeyName) continue

    const releaseType = stringOrUndefined(record.ReleaseType)
    if (releaseType && /update|hotfix/i.test(releaseType)) continue

    const childName = stringOrUndefined(record.PSChildName)
    if (!childName || /[\\/]/.test(childName) || childName === '.' || childName === '..') continue

    const uninstallString = stringOrUndefined(record.UninstallString)
    const quietUninstallString = stringOrUndefined(record.QuietUninstallString)
    const estimatedSizeKb = numberOrUndefined(record.EstimatedSize)

    const entry: ProgramaRegistro = {
      keyPath: `${base}\\${childName}`,
      displayName,
      scope
    }
    const displayVersion = stringOrUndefined(record.DisplayVersion)
    const publisher = stringOrUndefined(record.Publisher)
    const installLocation = stringOrUndefined(record.InstallLocation)
    if (displayVersion) entry.displayVersion = displayVersion
    if (publisher) entry.publisher = publisher
    if (installLocation) entry.installLocation = installLocation
    if (uninstallString) entry.uninstallString = uninstallString
    if (quietUninstallString) entry.quietUninstallString = quietUninstallString
    if (estimatedSizeKb !== undefined) entry.estimatedSizeKb = estimatedSizeKb

    entries.push(entry)
  }

  return entries
}

/**
 * Mescla entradas por DisplayName + Publisher (case-insensitive, sem ™/®),
 * marcando `both` quando o mesmo produto aparece em machine e user. A entrada
 * representante é a primeira com status mais permissivo (ok > unsupported >
 * sem desinstalador), preservando a ordem de coleta (HKLM 64, HKLM 32,
 * HKCU 64, HKCU 32).
 */
export function buildProgramas(entries: ProgramaRegistro[]): ProgramaItem[] {
  interface Group {
    representative: ProgramaRegistro
    representativeStatus: ProgramaStatus
    representativeReason?: string
    machine: boolean
    user: boolean
  }

  const groups = new Map<string, Group>()

  for (const entry of entries) {
    const status = evaluateEntry(entry)
    const key = normalizeGroupKey(entry.displayName, entry.publisher)
    const existing = groups.get(key)

    if (!existing) {
      groups.set(key, {
        representative: entry,
        representativeStatus: status.status,
        representativeReason: status.reason,
        machine: entry.scope === 'machine',
        user: entry.scope === 'user'
      })
      continue
    }

    existing.machine = existing.machine || entry.scope === 'machine'
    existing.user = existing.user || entry.scope === 'user'
    if (statusRank(status.status) < statusRank(existing.representativeStatus)) {
      existing.representative = entry
      existing.representativeStatus = status.status
      existing.representativeReason = status.reason
    }
  }

  const items: ProgramaItem[] = []
  for (const group of groups.values()) {
    const entry = group.representative
    const protectedProgram = isProtectedProgramName(entry.displayName)

    let status: ProgramaStatus = group.representativeStatus
    let reason = group.representativeReason
    if (protectedProgram) {
      status = 'unsupported'
      reason = 'Componente do próprio Kolnd Hub/Kloud Games — protegido por segurança.'
    }

    const scope: ProgramaScope =
      group.machine && group.user ? 'both' : group.machine ? 'machine' : 'user'

    const item: ProgramaItem = {
      id: computeProgramaId(entry.keyPath),
      name: entry.displayName,
      scope,
      status
    }
    if (entry.publisher) item.publisher = entry.publisher
    if (entry.displayVersion) item.version = entry.displayVersion
    if (entry.installLocation) item.installLocation = entry.installLocation
    if (entry.estimatedSizeKb !== undefined) {
      item.estimatedSizeBytes = Math.round(entry.estimatedSizeKb * 1024)
    }
    if (reason) item.reason = reason

    items.push(item)
  }

  return items.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }))
}

/** Normaliza caminho Windows para comparação (sem barra final, minúsculo). */
export function normalizeWindowsPathForCompare(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/\\+/g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** `true` quando o nome da pasta está na lista de pastas protegidas. */
export function isBlockedResidueName(name: string): boolean {
  const normalized = normalizeProgramName(name)
  return (RESIDUE_BLOCKED_BASENAMES as readonly string[]).includes(normalized)
}

export type ResiduePathValidation = { ok: true } | { ok: false; reason: string }

/**
 * Valida um caminho de resíduo antes de qualquer exclusão:
 * - absoluto no Windows e sem `.`/`..`;
 * - não pode ser a própria raiz;
 * - precisa ser filho DIRETO de uma das raízes permitidas;
 * - basename fora da lista Microsoft/Windows/Temp/Programs/Common Files.
 *
 * `roots` deve conter caminhos já resolvidos e absolutos (o main usa
 * `app.getPath`/variáveis de ambiente e `path.resolve`).
 */
export function validateResiduePath(
  target: string,
  roots: readonly string[]
): ResiduePathValidation {
  if (typeof target !== 'string' || target.trim().length === 0) {
    return { ok: false, reason: 'Caminho vazio.' }
  }

  const normalized = normalizeWindowsPathForCompare(target)
  if (!isAbsoluteWindowsPath(normalized)) {
    return { ok: false, reason: 'O caminho do resíduo precisa ser absoluto.' }
  }

  const parts = normalized.split('\\')
  if (parts.some((part) => part === '.' || part === '..')) {
    return { ok: false, reason: 'O caminho contém segmentos inválidos (./..).' }
  }

  const base = parts[parts.length - 1]
  if (!base) return { ok: false, reason: 'Caminho sem nome de pasta.' }
  if (isBlockedResidueName(base)) {
    return { ok: false, reason: `Pasta protegida (${base}) — não pode ser apagada.` }
  }

  let matchedRoot = false
  for (const root of roots) {
    const normalizedRoot = normalizeWindowsPathForCompare(root)
    if (!normalizedRoot) continue
    if (normalized === normalizedRoot) {
      return { ok: false, reason: 'A própria raiz permitida não pode ser apagada.' }
    }
    if (!normalized.startsWith(`${normalizedRoot}\\`)) continue

    matchedRoot = true
    const relative = normalized.slice(normalizedRoot.length + 1)
    if (relative.length > 0 && !relative.includes('\\')) return { ok: true }
  }

  return matchedRoot
    ? { ok: false, reason: 'Só pastas diretamente dentro das raízes permitidas.' }
    : { ok: false, reason: 'Caminho fora das raízes permitidas.' }
}
