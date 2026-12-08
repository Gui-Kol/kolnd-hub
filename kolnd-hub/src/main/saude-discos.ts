import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { logger } from './logger'
import {
  normalizeSaudeDiscosData,
  type SaudeDiscosGetParams,
  type SaudeDiscosOrigem,
  type SaudeDiscosSnapshot
} from '../shared/saude-discos'

/**
 * Saúde dos discos — leitura operacional via PowerShell.
 *
 * Decisões (task 02, revisadas pelo gerente):
 * - SEM persistência: nada vai para o electron-store/config.json. O cache é só
 *   em memória (60 s) e some ao fechar o Hub.
 * - A leitura básica NÃO abre UAC: `Get-PhysicalDisk`/`Get-Disk`/`Get-Volume`
 *   via spawn assíncrono (`-EncodedCommand`, sem shell).
 * - A leitura elevada é opcional e explícita: UM `Start-Process -Verb RunAs`,
 *   script curto por `-EncodedCommand`, snapshot atômico em
 *   `%ProgramData%\Kolnd Hub\saude-discos` com ACL por SID. O main gera um
 *   `runId` novo e REJEITA snapshot de outra execução.
 * - Campo ausente nunca vira número: o normalizador devolve motivo técnico.
 */

export const SAUDE_DISCOS_CACHE_TTL_MS = 60_000
export const SAUDE_DISCOS_BASIC_TIMEOUT_MS = 20_000
export const SAUDE_DISCOS_ADMIN_TIMEOUT_MS = 60_000
/** Teto defensivo da linha de comando do Windows (~32.767 caracteres). */
export const SAUDE_DISCOS_MAX_LAUNCHER_LENGTH = 30_000
/** Snapshot maior que isso é descartado antes do JSON.parse. */
export const SAUDE_DISCOS_SNAPSHOT_MAX_CHARS = 2_000_000
export const SAUDE_DISCOS_SNAPSHOT_FILE_NAME = 'snapshot.json'

/** Hook exclusivo de teste: força o gate de plataforma. */
let supportedOverride: boolean | null = null

export function setSaudeDiscosSupportedForTests(value: boolean | null): void {
  supportedOverride = value
}

export function isSaudeDiscosSupported(): boolean {
  return supportedOverride ?? process.platform === 'win32'
}

function programDataBase(): string {
  const base = process.env.ProgramData || process.env.PROGRAMDATA || 'C:\\ProgramData'
  return join(base, 'Kolnd Hub', 'saude-discos')
}

/** Pasta escrita apenas pelo script elevado (Usuários só leitura). */
export function saudeDiscosDir(): string {
  return programDataBase()
}

export function saudeDiscosSnapshotPath(): string {
  return join(saudeDiscosDir(), SAUDE_DISCOS_SNAPSHOT_FILE_NAME)
}

/** Codifica um script para `powershell.exe -EncodedCommand` (UTF-16LE/base64). */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export interface SaudeDiscosCache {
  get(): SaudeDiscosSnapshot | null
  set(snapshot: SaudeDiscosSnapshot): void
  clear(): void
}

/**
 * Cache em memória com TTL injetável. `now` existe só para testes; em produção
 * o relógio é o `Date.now`. Não persiste nada em disco.
 */
export function createSaudeDiscosCache(
  ttlMs: number = SAUDE_DISCOS_CACHE_TTL_MS,
  now: () => number = Date.now
): SaudeDiscosCache {
  let entry: { snapshot: SaudeDiscosSnapshot; storedAt: number } | null = null
  return {
    get(): SaudeDiscosSnapshot | null {
      if (!entry) return null
      if (now() - entry.storedAt >= ttlMs) {
        entry = null
        return null
      }
      return entry.snapshot
    },
    set(snapshot: SaudeDiscosSnapshot): void {
      entry = { snapshot, storedAt: now() }
    },
    clear(): void {
      entry = null
    }
  }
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

/**
 * Coleta comum aos dois níveis. `DriveLetters` vem de `Get-Partition` apenas
 * para associar cada volume ao disco físico correto na UI — é a única forma de
 * mapear MSFT_Volume → MSFT_Disk sem inventar associação por tamanho.
 */
function storageCollectionLines(): string[] {
  return [
    '$physicalObjects = @(Get-PhysicalDisk)',
    '$physical = @($physicalObjects | ForEach-Object {',
    '  [pscustomobject]@{ DeviceId = [string]$_.DeviceId; FriendlyName = [string]$_.FriendlyName; MediaType = [string]$_.MediaType; BusType = [string]$_.BusType; HealthStatus = [string]$_.HealthStatus; OperationalStatus = [string]$_.OperationalStatus; Size = $_.Size }',
    '})',
    '$disks = @(Get-Disk | ForEach-Object {',
    '  $d = $_',
    '  $letters = @()',
    '  try { $letters = @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Where-Object { $null -ne $_.DriveLetter } | ForEach-Object { [string]$_.DriveLetter }) } catch {}',
    '  [pscustomobject]@{ Number = $d.Number; FriendlyName = [string]$d.FriendlyName; HealthStatus = [string]$d.HealthStatus; OperationalStatus = [string]$d.OperationalStatus; Size = $d.Size; DriveLetters = @($letters) }',
    '})',
    '$volumes = @(Get-Volume | ForEach-Object {',
    '  [pscustomobject]@{ DriveLetter = $(if ($null -ne $_.DriveLetter) { [string]$_.DriveLetter } else { $null }); FileSystemLabel = [string]$_.FileSystemLabel; FileSystem = [string]$_.FileSystem; Size = $_.Size; SizeRemaining = $_.SizeRemaining; DriveType = [string]$_.DriveType }',
    '})'
  ]
}

/** Comando básico (sem UAC): JSON compacto no stdout. */
export function buildSaudeDiscosBasicScript(): string {
  return [
    ...scriptHeader(),
    ...storageCollectionLines(),
    '[ordered]@{ physical = @($physical); disks = @($disks); volumes = @($volumes); reliability = @() } | ConvertTo-Json -Depth 6 -Compress'
  ].join('\n')
}

export interface SaudeDiscosElevatedScriptOptions {
  runId: string
  snapshotFile: string
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Leitor NVMe do log SMART/Health (log page 0x02) por `DeviceIoControl`.
 * `Get-StorageReliabilityCounter.PowerOnHours` devolve 0 em vários NVMe do
 * Windows; o log SMART continua com o valor real. O tipo é compilado em
 * memória pelo Add-Type — nada é gravado em pasta do usuário e roda no mesmo
 * UAC do script elevado. Bytes 128..143 do log são as horas ligado (LE).
 */
const NVME_SMART_TYPE = String.raw`
using System;
using System.Runtime.InteropServices;
public static class NvmeSmart {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle handle, uint code, IntPtr input, int inputSize, IntPtr output, int outputSize, out int returned, IntPtr overlapped);
  private static long Query(Microsoft.Win32.SafeHandles.SafeFileHandle handle, uint property) {
    var input = Marshal.AllocHGlobal(48);
    var output = Marshal.AllocHGlobal(560);
    try {
      for (var i = 0; i < 48; i++) Marshal.WriteByte(input, i, 0);
      Marshal.WriteInt32(input, 0, (int)property);
      Marshal.WriteInt32(input, 4, 0);
      Marshal.WriteInt32(input, 8, 3);
      Marshal.WriteInt32(input, 12, 2);
      Marshal.WriteInt32(input, 16, 2);
      Marshal.WriteInt32(input, 20, 0);
      Marshal.WriteInt32(input, 24, 40);
      Marshal.WriteInt32(input, 28, 512);
      int returned;
      if (!DeviceIoControl(handle, 0x2D1400u, input, 48, output, 560, out returned, IntPtr.Zero)) return -1;
      var offset = 8 + Marshal.ReadInt32(output, 24);
      if (offset < 48 || offset > 424) return -1;
      var hours = (ulong)Marshal.ReadInt64(output, offset + 128);
      return hours > 0x7FFFFFFF ? -1 : (long)hours;
    } finally {
      Marshal.FreeHGlobal(input);
      Marshal.FreeHGlobal(output);
    }
  }
  public static long Hours(int number) {
    var path = @"\\.\PhysicalDrive" + number;
    var handle = CreateFile(path, 0x80u, 3u, IntPtr.Zero, 3u, 0u, IntPtr.Zero);
    if (handle.IsInvalid) return -1;
    try {
      var best = -1L;
      for (var property = 49u; property <= 50u; property++) {
        var hours = Query(handle, property);
        if (hours > best) best = hours;
      }
      return best;
    } finally {
      handle.Dispose();
    }
  }
}
`.trim()

/**
 * Script interno FIXO executado elevado. Cria a pasta com ACL por SID,
 * inclui `Get-StorageReliabilityCounter` por disco, tenta o log SMART do NVMe
 * como fonte alternativa para horas ligado e grava o snapshot com escrita
 * atômica (`.tmp` + `Move-Item`), UTF-8 sem BOM.
 */
export function buildSaudeDiscosElevatedScript(options: SaudeDiscosElevatedScriptOptions): string {
  return [
    ...scriptHeader(),
    `$runId = ${psQuote(options.runId)}`,
    `$snapshot = ${psQuote(options.snapshotFile)}`,
    '$dir = Split-Path -Parent $snapshot',
    'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
    'icacls $dir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" "*S-1-5-18:(OI)(CI)F" | Out-Null',
    ...storageCollectionLines(),
    // Add-Type pode falhar em Windows sem compilador/CAS; nesse caso a leitura
    // elevada segue só com o contador e o normalizador decide honestamente.
    '$nvmeReady = $true',
    'try {',
    "  Add-Type -TypeDefinition @'",
    ...NVME_SMART_TYPE.split('\n'),
    "'@",
    '} catch { $nvmeReady = $false }',
    '$reliability = @()',
    'foreach ($p in $physicalObjects) {',
    '  $c = $null',
    '  try { $c = Get-StorageReliabilityCounter -PhysicalDisk $p -ErrorAction SilentlyContinue } catch {}',
    '  $alt = $null',
    "  if ($nvmeReady -and ([string]$p.BusType) -eq 'NVMe') {",
    '    try {',
    '      $hours = [NvmeSmart]::Hours([int]$p.DeviceId)',
    '      if ($hours -ge 0) { $alt = $hours }',
    '    } catch {}',
    '  }',
    '  if ($null -ne $c -or $null -ne $alt) {',
    '    $wear = $null; $power = $null; $temp = $null; $readErrors = $null; $writeErrors = $null',
    '    if ($null -ne $c) {',
    '      $wear = $c.Wear; $power = $c.PowerOnHours; $temp = $c.Temperature; $readErrors = $c.ReadErrorsTotal; $writeErrors = $c.WriteErrorsTotal',
    '    }',
    '    $reliability += [pscustomobject]@{ DeviceId = [string]$p.DeviceId; Wear = $wear; PowerOnHours = $power; PowerOnHoursAlt = $alt; Temperature = $temp; ReadErrorsTotal = $readErrors; WriteErrorsTotal = $writeErrors }',
    '  }',
    '}',
    '$obj = [ordered]@{ runId = $runId; at = (Get-Date).ToString("o"); physical = @($physical); disks = @($disks); volumes = @($volumes); reliability = @($reliability) }',
    '$json = $obj | ConvertTo-Json -Depth 6 -Compress',
    '$tmp = $snapshot + ".tmp"',
    '[System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))',
    'Move-Item -LiteralPath $tmp -Destination $snapshot -Force'
  ].join('\n')
}

/**
 * Comando NÃO elevado que abre UM UAC e espera o script interno. O launcher é
 * passado por `-Command`; só o script interno vai por `-EncodedCommand`.
 * Só aspas simples: o Node envolve este argv em aspas duplas no Windows.
 */
export function buildSaudeDiscosLauncher(encodedInner: string): string {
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
export function checkSaudeDiscosLauncherLength(launcher: string): string | null {
  if (launcher.length <= SAUDE_DISCOS_MAX_LAUNCHER_LENGTH) return null
  return 'O script de leitura dos discos ficou longo demais para o Windows; a leitura foi cancelada.'
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  if (typeof text !== 'string' || !text.trim() || text.length > SAUDE_DISCOS_SNAPSHOT_MAX_CHARS) {
    return null
  }
  // PowerShell pode emitir BOM mesmo com UTF8Encoding($false); o JSON.parse
  // não aceita o caractere antes do `{`.
  const normalized = text.replace(/^\uFEFF/, '').trim()
  let data: unknown
  try {
    data = JSON.parse(normalized)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return data as Record<string, unknown>
}

/** Parse tolerante do JSON básico do PowerShell. */
export function parseSaudeDiscosJson(text: string): Record<string, unknown> | null {
  return parseJsonObject(text)
}

export interface SaudeDiscosSnapshotFile {
  runId: string
  at: string
  data: Record<string, unknown>
}

/**
 * Parse do snapshot elevado. Só aceita o `runId` gerado por ESTA execução —
 * um arquivo antigo em ProgramData nunca é confundido com a leitura atual.
 */
export function parseSaudeDiscosSnapshot(
  text: string,
  expectedRunId: string
): SaudeDiscosSnapshotFile | null {
  if (typeof expectedRunId !== 'string' || !expectedRunId.trim()) return null
  const data = parseJsonObject(text)
  if (!data) return null
  const runId = typeof data.runId === 'string' ? data.runId.trim() : ''
  if (!runId || runId.length > 80 || runId !== expectedRunId) return null
  const at = typeof data.at === 'string' ? data.at.trim() : ''
  if (!at || at.length > 40 || Number.isNaN(Date.parse(at))) return null
  return { runId, at, data }
}

function unsupportedSnapshot(): SaudeDiscosSnapshot {
  return { supported: false, at: null, source: 'basic', disks: [] }
}

function snapshotFromData(
  data: unknown,
  source: SaudeDiscosOrigem,
  at: string
): SaudeDiscosSnapshot {
  const normalized = normalizeSaudeDiscosData(data, { source })
  return {
    supported: true,
    at,
    source,
    disks: normalized.disks,
    ...(normalized.volumesSemDisco.length > 0
      ? { volumesSemDisco: normalized.volumesSemDisco }
      : {})
  }
}

const cache = createSaudeDiscosCache()
let basicInFlight: Promise<SaudeDiscosSnapshot> | null = null
let adminInFlight: Promise<SaudeDiscosSnapshot> | null = null

interface BasicRunResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
}

/**
 * Spawn assíncrono do PowerShell básico. `setEncoding('utf8')` preserva
 * caracteres multibyte entre chunks (nomes com acento não viram lixo).
 */
function runPowerShellEncoded(script: string, timeoutMs: number): Promise<BasicRunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          encodePowerShellCommand(script)
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
    } catch (err) {
      resolve({
        stdout,
        stderr: err instanceof Error ? err.message : String(err),
        code: null,
        timedOut: false
      })
      return
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < SAUDE_DISCOS_SNAPSHOT_MAX_CHARS) stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk
    })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // best-effort: o resultado vira timeout de qualquer forma
      }
      resolve({ stdout, stderr, code: null, timedOut: true })
    }, timeoutMs)

    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        code: null,
        timedOut: false
      })
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr, code: code ?? null, timedOut: false })
    })
  })
}

async function readBasicSnapshot(): Promise<SaudeDiscosSnapshot> {
  logger.info('saude-discos', 'leitura básica iniciada (sem UAC)')
  try {
    const result = await runPowerShellEncoded(
      buildSaudeDiscosBasicScript(),
      SAUDE_DISCOS_BASIC_TIMEOUT_MS
    )
    if (result.timedOut) {
      logger.warn('saude-discos', 'leitura básica excedeu o tempo limite')
      return {
        supported: true,
        at: null,
        source: 'basic',
        disks: [],
        error: 'A leitura dos discos demorou mais de 20 segundos e foi interrompida.'
      }
    }
    const data = parseSaudeDiscosJson(result.stdout)
    if (!data) {
      logger.warn(
        'saude-discos',
        `leitura básica sem JSON válido (código ${result.code ?? 'nulo'})`
      )
      return {
        supported: true,
        at: null,
        source: 'basic',
        disks: [],
        error: 'Não foi possível ler as informações dos discos agora.'
      }
    }
    const snapshot = snapshotFromData(data, 'basic', new Date().toISOString())
    logger.info('saude-discos', `leitura básica concluída: ${snapshot.disks.length} disco(s)`)
    return snapshot
  } catch (err) {
    logger.warn(
      'saude-discos',
      `falha inesperada na leitura básica: ${err instanceof Error ? err.message : String(err)}`
    )
    return {
      supported: true,
      at: null,
      source: 'basic',
      disks: [],
      error: 'Não foi possível ler as informações dos discos agora.'
    }
  }
}

function readBasicCached(force: boolean): Promise<SaudeDiscosSnapshot> {
  if (!force) {
    const cached = cache.get()
    if (cached && cached.supported) return Promise.resolve(cached)
    if (basicInFlight) return basicInFlight
  }
  const run = readBasicSnapshot().then((snapshot) => {
    if (snapshot.supported && !snapshot.error) cache.set(snapshot)
    return snapshot
  })
  basicInFlight = run
  void run.then(
    () => {
      if (basicInFlight === run) basicInFlight = null
    },
    () => {
      if (basicInFlight === run) basicInFlight = null
    }
  )
  return run
}

interface LauncherResult {
  code: number | null
  timedOut: boolean
  error?: string
}

function runPowerShellLauncher(launcher: string): Promise<LauncherResult> {
  return new Promise((resolve) => {
    let settled = false
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
    } catch (err) {
      resolve({
        code: null,
        timedOut: false,
        error: err instanceof Error ? err.message : String(err)
      })
      return
    }

    // O processo elevado não tem stdout confiável para o Hub; drenar evita
    // bloquear o pipe enquanto o UAC/snapshot acontece.
    child.stdout?.resume()
    child.stderr?.resume()

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        // best-effort: o snapshot tem runId e será descartado se não bater
      }
      resolve({ code: null, timedOut: true })
    }, SAUDE_DISCOS_ADMIN_TIMEOUT_MS)

    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: null, timedOut: false, error: err.message })
    })

    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, timedOut: false })
    })
  })
}

/** Falha na elevação não esconde a leitura básica: devolve o básico + erro. */
async function withBasicFallback(message: string): Promise<SaudeDiscosSnapshot> {
  const basic = await readBasicCached(false)
  return { ...basic, error: basic.error ? `${message} ${basic.error}` : message }
}

async function readElevatedSnapshot(): Promise<SaudeDiscosSnapshot> {
  const runId = randomUUID()
  const snapshotFile = saudeDiscosSnapshotPath()
  try {
    const inner = buildSaudeDiscosElevatedScript({ runId, snapshotFile })
    const launcher = buildSaudeDiscosLauncher(encodePowerShellCommand(inner))
    const lengthError = checkSaudeDiscosLauncherLength(launcher)
    if (lengthError) {
      logger.warn(
        'saude-discos',
        `launcher com ${launcher.length} caracteres excede o limite de ${SAUDE_DISCOS_MAX_LAUNCHER_LENGTH}; spawn bloqueado`
      )
      return withBasicFallback(lengthError)
    }

    logger.info('saude-discos', `leitura elevada solicitada (runId ${runId.slice(0, 8)})`)
    const result = await runPowerShellLauncher(launcher)

    if (result.timedOut) {
      return withBasicFallback(
        'A leitura com administrador demorou mais de 60 segundos e foi interrompida.'
      )
    }
    if (result.error) {
      return withBasicFallback(`Não foi possível abrir o PowerShell elevado: ${result.error}`)
    }
    if (result.code === 1223) {
      return withBasicFallback(
        'A permissão de administrador (UAC) foi cancelada; os detalhes elevados não foram lidos.'
      )
    }
    if (result.code !== 0) {
      return withBasicFallback(
        `A leitura elevada terminou com código ${result.code ?? 'desconhecido'}; os detalhes não foram lidos.`
      )
    }

    let text: string
    try {
      text = await readFile(snapshotFile, 'utf8')
    } catch {
      return withBasicFallback(
        'O snapshot elevado não foi gravado no ProgramData; os detalhes não estão disponíveis.'
      )
    }

    const parsed = parseSaudeDiscosSnapshot(text, runId)
    if (!parsed) {
      logger.warn('saude-discos', 'snapshot elevado inválido ou de outro runId; descartado')
      return withBasicFallback(
        'O snapshot elevado não corresponde a esta execução; os detalhes foram descartados.'
      )
    }

    const snapshot = snapshotFromData(parsed.data, 'admin', parsed.at)
    logger.info('saude-discos', `leitura elevada concluída: ${snapshot.disks.length} disco(s)`)
    return snapshot
  } catch (err) {
    logger.warn(
      'saude-discos',
      `falha inesperada na leitura elevada: ${err instanceof Error ? err.message : String(err)}`
    )
    return withBasicFallback('Não foi possível concluir a leitura com administrador.')
  }
}

function startAdminRead(): Promise<SaudeDiscosSnapshot> {
  if (adminInFlight) return adminInFlight
  const run = readElevatedSnapshot().then((snapshot) => {
    if (snapshot.supported && snapshot.source === 'admin' && !snapshot.error) cache.set(snapshot)
    return snapshot
  })
  adminInFlight = run
  void run.then(
    () => {
      if (adminInFlight === run) adminInFlight = null
    },
    () => {
      if (adminInFlight === run) adminInFlight = null
    }
  )
  return run
}

/**
 * Leitura para a UI. Sem `elevated`, usa o cache de 60 s ou a leitura básica.
 * Com `elevated: true`, só reaproveita cache se ele já for de origem admin;
 * caso contrário abre o UAC uma única vez.
 */
export async function getSaudeDiscos(
  params: SaudeDiscosGetParams = {}
): Promise<SaudeDiscosSnapshot> {
  if (!isSaudeDiscosSupported()) return unsupportedSnapshot()
  const elevated = params.elevated === true
  const cached = cache.get()
  if (cached && cached.supported && (!elevated || cached.source === 'admin')) return cached
  if (elevated) return startAdminRead()
  return readBasicCached(false)
}

/** Botão "Atualizar": ignora o TTL e faz uma leitura básica nova. */
export async function refreshSaudeDiscos(): Promise<SaudeDiscosSnapshot> {
  if (!isSaudeDiscosSupported()) return unsupportedSnapshot()
  cache.clear()
  return readBasicCached(true)
}
