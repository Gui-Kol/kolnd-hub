import { execFile, spawn } from 'child_process'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import { hostname } from 'os'
import { logger } from './logger'
import {
  buildApprovedBytes,
  mergeStartupApproved,
  parseUwpState,
  psSingleQuote,
  validateStartupToggle,
  type StartupApprovedEntry,
  type StartupItem,
  type StartupLocation,
  type StartupOrigin,
  type StartupScope,
  type StartupStatus,
  type StartupToggleResult
} from '../shared/startup'

// Reexporta o contrato canônico (`src/shared/startup.ts`) para os módulos do
// main que já importavam os tipos daqui.
export type {
  StartupApprovedEntry,
  StartupArch,
  StartupItem,
  StartupLocation,
  StartupOrigin,
  StartupScope,
  StartupStatus,
  StartupToggleRequest,
  StartupToggleResult
} from '../shared/startup'

export interface RunningProcess {
  name: string
  id: number
  path: string
}

/* ── PowerShell scripts ──────────────────────────────────────────── */

/* Itens de inicialização: chaves Run de 64 e 32 bits (HKCU e HKLM). */
const REG_LIST_SCRIPT = `
$items = @()
$paths = @(
  @{ path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; scope = 'usuario'; origin = 'run'; arch = '64' },
  @{ path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; scope = 'sistema'; origin = 'run'; arch = '64' },
  @{ path = 'HKCU:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; scope = 'usuario'; origin = 'run32'; arch = '32' },
  @{ path = 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; scope = 'sistema'; origin = 'run32'; arch = '32' }
)
foreach ($entry in $paths) {
  if (Test-Path $entry.path) {
    $key = Get-Item -Path $entry.path
    foreach ($name in $key.GetValueNames()) {
      $items += [pscustomobject]@{
        name = [string]$name
        path = [string]($key.GetValue($name))
        location = 'registro'
        scope = $entry.scope
        origin = $entry.origin
        arch = $entry.arch
        approvedName = [string]$name
      }
    }
  }
}
if ($items.Count -eq 0) { @() | ConvertTo-Json -Depth 2 } else { $items | ConvertTo-Json -Depth 2 }
`

/* Itens de inicialização: pastas de Inicialização (usuário e sistema). */
const FOLDER_LIST_SCRIPT = `
$items = @()
$shell = New-Object -ComObject WScript.Shell
$folders = @(
  @{ path = [Environment]::GetFolderPath('Startup'); scope = 'usuario' },
  @{ path = [Environment]::GetFolderPath('CommonStartup'); scope = 'sistema' }
)
foreach ($f in $folders) {
  if (Test-Path $f.path) {
    Get-ChildItem -Path $f.path -File | Where-Object { $_.Extension -eq '.lnk' -or $_.Extension -eq '.exe' } | ForEach-Object {
      $target = $_.FullName
      try { $sc = $shell.CreateShortcut($_.FullName); if ($sc.TargetPath) { $target = $sc.TargetPath } } catch {}
      $items += [pscustomobject]@{
        name = [string]$_.BaseName
        path = [string]$target
        location = 'pasta-inicializacao'
        scope = $f.scope
        origin = 'startup-folder'
        arch = $null
        approvedName = [string]$_.Name
      }
    }
  }
}
if ($items.Count -eq 0) { @() | ConvertTo-Json -Depth 2 } else { $items | ConvertTo-Json -Depth 2 }
`

/* Status dos itens: valores REG_BINARY de StartupApproved/Run, Run32 e StartupFolder.
 * O binário é devolvido em base64 (o primeiro byte ímpar = desabilitado). */
const APPROVED_LIST_SCRIPT = `
$items = @()
$paths = @(
  @{ path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; scope = 'usuario'; origin = 'run' },
  @{ path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; scope = 'sistema'; origin = 'run' },
  @{ path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'; scope = 'usuario'; origin = 'run32' },
  @{ path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'; scope = 'sistema'; origin = 'run32' },
  @{ path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'; scope = 'usuario'; origin = 'startup-folder' },
  @{ path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'; scope = 'sistema'; origin = 'startup-folder' }
)
foreach ($entry in $paths) {
  if (Test-Path $entry.path) {
    $key = Get-Item -Path $entry.path
    foreach ($name in $key.GetValueNames()) {
      $value = $key.GetValue($name)
      if ($value -is [byte[]]) {
        $items += [pscustomobject]@{
          origin = $entry.origin
          scope = $entry.scope
          name = [string]$name
          value = [Convert]::ToBase64String($value)
        }
      }
    }
  }
}
if ($items.Count -eq 0) { @() | ConvertTo-Json -Depth 3 } else { $items | ConvertTo-Json -Depth 3 }
`

/* Tarefas de inicialização de apps empacotados/Store (somente leitura).
 * Layout observado: SystemAppData\<PackageFamily>\<TaskId> com o DWORD `State`.
 * A estrutura alternativa com um nó `StartupTasks` também é aceita, sem
 * inventar dados quando o formato não bate. */
const UWP_LIST_SCRIPT = `
$script:items = @()
function Add-StartupTask($family, $taskId, $state) {
  if ($null -eq $state -or [string]::IsNullOrWhiteSpace([string]$taskId)) { return }
  $script:items += [pscustomobject]@{
    packageFamily = [string]$family
    taskId = [string]$taskId
    state = [int]$state
  }
}
function Read-TaskContainer($family, $container) {
  $key = Get-Item -Path $container.PSPath
  if ($null -eq $key) { return }
  $meta = @('State', 'TaskId', 'DisplayName')
  $containerState = $key.GetValue('State')
  $explicitId = [string]$key.GetValue('TaskId')
  if ($null -ne $containerState -and -not [string]::IsNullOrWhiteSpace($explicitId)) {
    Add-StartupTask $family $explicitId $containerState
  }
  foreach ($name in $key.GetValueNames()) {
    if ($meta -contains $name) { continue }
    $value = $key.GetValue($name)
    if ($value -is [int] -or $value -is [long]) { Add-StartupTask $family $name $value }
  }
  foreach ($sub in Get-ChildItem -Path $key.PSPath) {
    if (-not $sub.PSIsContainer) { continue }
    $subKey = Get-Item -Path $sub.PSPath
    $subState = $subKey.GetValue('State')
    if ($null -ne $subState) { Add-StartupTask $family $sub.PSChildName $subState }
  }
}
$base = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData'
if (Test-Path $base) {
  foreach ($pkg in Get-ChildItem -Path $base) {
    if (-not $pkg.PSIsContainer) { continue }
    $family = [string]$pkg.PSChildName
    foreach ($child in Get-ChildItem -Path $pkg.PSPath) {
      if (-not $child.PSIsContainer) { continue }
      $childKey = Get-Item -Path $child.PSPath
      if ($child.PSChildName -eq 'StartupTasks') {
        Read-TaskContainer $family $child
        continue
      }
      $state = $childKey.GetValue('State')
      if ($null -ne $state) {
        Add-StartupTask $family $child.PSChildName $state
        continue
      }
      foreach ($grand in Get-ChildItem -Path $child.PSPath) {
        if (-not $grand.PSIsContainer) { continue }
        if ($grand.PSChildName -eq 'StartupTasks') { Read-TaskContainer $family $grand }
      }
    }
  }
}
if ($script:items.Count -eq 0) { @() | ConvertTo-Json -Depth 3 } else { $script:items | ConvertTo-Json -Depth 3 }
`

/* Processos em execução no sistema — consultado pelo helper persistente.
 * `Get-CimInstance Win32_Process` devolve os mesmos campos (Name/ProcessId/
 * ExecutablePath) numa única consulta WMI: com anti-cheat ativo, o antigo
 * `Get-Process … Path` abria handle em cada processo e levava ~5 s. */
const PROCESS_HELPER_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq 'quit') { break }
  $proc = Get-CimInstance Win32_Process | Select-Object Name, ProcessId, ExecutablePath
  $json = ConvertTo-Json -InputObject @($proc) -Compress -Depth 2
  [Console]::Out.WriteLine('KOLND-RESULT ' + $json)
  [Console]::Out.Flush()
}
`

/** Converte a saída JSON do PowerShell em array tolerante (objeto único → [obj]). */
function jsonArray(out: string): unknown[] {
  if (!out) return []
  try {
    const parsed = JSON.parse(out)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

/** Igual ao antigo `ps()` síncrono, mas sem bloquear o event loop do main. */
function psAsync(script: string, extraEnv: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-STA', '-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        maxBuffer: 100 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, ...extraEnv }
      },
      (err, stdout) => {
        if (err) reject(err)
        else resolve(String(stdout).trim())
      }
    )
  })
}

/** Lista tudo que está configurado para iniciar com o Windows. */
export async function listStartupItems(): Promise<StartupItem[]> {
  // Run 64/32, pastas, StartupApproved e tarefas da Store são independentes:
  // as quatro consultas rodam em paralelo, fora da thread do main.
  const [regOut, folderOut, approvedOut, uwpOut] = await Promise.all([
    psAsync(REG_LIST_SCRIPT),
    psAsync(FOLDER_LIST_SCRIPT),
    psAsync(APPROVED_LIST_SCRIPT),
    psAsync(UWP_LIST_SCRIPT)
  ])

  // Merge por id: uma entrada repetida (ex.: descoberta por dois caminhos) não
  // duplica a linha na UI.
  const byId = new Map<string, StartupItem>()
  const add = (item: StartupItem): void => {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }

  for (const it of jsonArray(regOut)) {
    const row = it as Record<string, unknown>
    const name = String(row.name ?? '')
    const scope = row.scope === 'sistema' ? 'sistema' : 'usuario'
    const origin = row.origin === 'run32' ? 'run32' : 'run'
    add({
      id: `${origin === 'run32' ? 'registro32' : 'registro'}:${scope}:${name}`,
      name,
      path: String(row.path ?? ''),
      location: 'registro',
      scope,
      status: 'enabled',
      origin,
      arch: row.arch === '32' ? '32' : '64',
      editable: true,
      approvedName: String(row.approvedName ?? name)
    })
  }

  for (const it of jsonArray(folderOut)) {
    const row = it as Record<string, unknown>
    const name = String(row.name ?? '')
    const scope = row.scope === 'sistema' ? 'sistema' : 'usuario'
    add({
      id: `pasta:${scope}:${name}`,
      name,
      path: String(row.path ?? ''),
      location: 'pasta-inicializacao',
      scope,
      status: 'enabled',
      origin: 'startup-folder',
      arch: null,
      editable: true,
      approvedName: String(row.approvedName ?? name)
    })
  }

  for (const it of jsonArray(uwpOut)) {
    const row = it as Record<string, unknown>
    const family = String(row.packageFamily ?? '')
    const taskId = String(row.taskId ?? '')
    if (!family || !taskId) continue
    add({
      id: `uwp:${family}:${taskId}`,
      name: taskId,
      path: '',
      location: 'registro',
      scope: 'usuario',
      status: parseUwpState(row.state),
      origin: 'uwp',
      arch: null,
      editable: false,
      detail: `Pacote ${family}. Ative/desative em Configurações > Apps > Inicialização.`
    })
  }

  const approved: StartupApprovedEntry[] = []
  for (const it of jsonArray(approvedOut)) {
    const row = it as Record<string, unknown>
    const origin = row.origin
    if (origin !== 'run' && origin !== 'run32' && origin !== 'startup-folder') continue
    const name = String(row.name ?? '')
    if (!name) continue
    approved.push({
      origin,
      scope: row.scope === 'sistema' ? 'sistema' : 'usuario',
      name,
      value: String(row.value ?? '')
    })
  }

  return mergeStartupApproved([...byId.values()], approved)
}

/* ── Ativar/desativar via StartupApproved (reversível) ───────────── */

const APPROVED_KEY_BY_ORIGIN: Record<Exclude<StartupOrigin, 'uwp'>, string> = {
  run: 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
  run32: 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32',
  'startup-folder':
    'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'
}

/**
 * Script fixo de gravação: cria a chave se faltar e grava os 12 bytes
 * (0x02 liga / 0x03 desliga) sem jamais remover o valor Run ou o atalho.
 */
export function buildStartupApprovedWriteScript(params: {
  scope: StartupScope
  origin: Exclude<StartupOrigin, 'uwp'>
  name: string
  enabled: boolean
}): string {
  const hive = params.scope === 'usuario' ? 'HKCU:' : 'HKLM:'
  const key = `${hive}\\${APPROVED_KEY_BY_ORIGIN[params.origin]}`
  const bytes = Array.from(buildApprovedBytes(params.enabled)).join(',')
  return [
    "$ErrorActionPreference = 'Stop'",
    `$key = ${psSingleQuote(key)}`,
    `$name = ${psSingleQuote(params.name)}`,
    `$bytes = [byte[]]@(${bytes})`,
    'if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }',
    'New-ItemProperty -Path $key -Name $name -PropertyType Binary -Value $bytes -Force | Out-Null',
    'exit 0'
  ].join('\n')
}

/** Roda um script elevado via `-EncodedCommand` com um único UAC (-Wait). */
function runElevatedPowerShell(script: string): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const launcher = [
    `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand', ${psSingleQuote(encoded)}) -Verb RunAs -Wait -PassThru`,
    'if ($null -eq $p) { exit 1 }',
    'exit $p.ExitCode'
  ].join('\n')
  return psAsync(launcher)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Ativa/desativa um item de Run/pasta gravando em `StartupApproved`.
 * Relê a lista antes (valida id/editable/origem) e depois (confirma o status).
 */
export async function toggleStartupItem(payload: unknown): Promise<StartupToggleResult> {
  const parsed = validateStartupToggle(payload)
  if (!parsed.ok) return { success: false, error: parsed.error }
  const { id, enabled } = parsed.value

  let before: StartupItem[]
  try {
    before = await listStartupItems()
  } catch (err) {
    return { success: false, error: errorMessage(err) }
  }

  const item = before.find((candidate) => candidate.id === id)
  if (!item) {
    return {
      success: false,
      error: 'Item de inicialização não encontrado. Atualize a lista e tente novamente.'
    }
  }
  if (!item.editable || item.origin === 'uwp') {
    return {
      success: false,
      error:
        'Itens da Store são somente leitura. Ative/desative em Configurações > Apps > Inicialização.'
    }
  }

  const origin = item.origin
  const name = item.approvedName ?? item.name
  if (!name) {
    return { success: false, error: 'O item não possui um nome de valor válido.' }
  }

  try {
    const script = buildStartupApprovedWriteScript({
      scope: item.scope,
      origin,
      name,
      enabled
    })
    // HKCU não pede UAC; HKLM grava em processo elevado (um UAC por clique).
    if (item.scope === 'sistema') await runElevatedPowerShell(script)
    else await psAsync(script)
  } catch (err) {
    return { success: false, error: errorMessage(err) }
  }

  let after: StartupItem[]
  try {
    after = await listStartupItems()
  } catch (err) {
    return {
      success: false,
      error: `A alteração foi gravada, mas não foi possível confirmar o novo status: ${errorMessage(err)}`
    }
  }

  const updated = after.find((candidate) => candidate.id === id)
  if (!updated) {
    return { success: false, error: 'Item não encontrado após a alteração.' }
  }
  const expected: StartupStatus = enabled ? 'enabled' : 'disabled'
  if (updated.status !== expected) {
    return {
      success: false,
      status: updated.status,
      error: 'O Windows não confirmou a alteração do status. Tente novamente.'
    }
  }

  return { success: true, status: updated.status }
}

/* ── Processos em execução: helper persistente + cache ───────────── */

const PROCESS_RESULT_PREFIX = 'KOLND-RESULT '
/* Consulta travada nunca pode prender o chamador: estoura, mata o helper e a
 * próxima chamada cria um novo processo. */
const PROCESS_HELPER_TIMEOUT_MS = 15_000
/* Cache curto: chamadas repetidas (StrictMode, várias janelas) não duplicam
 * consulta. O TTL é o mínimo exigido pela task (5 s). */
const PROCESS_LIST_TTL_MS = 5000

export type ProcessListRunner = () => Promise<string>

let processHelper: ChildProcessWithoutNullStreams | null = null
let helperBuffer = ''
let pendingResult: {
  resolve: (out: string) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
} | null = null
let processCache: { at: number; items: RunningProcess[] } | null = null
let processInflight: Promise<RunningProcess[]> | null = null

function rejectPending(error: Error): void {
  if (!pendingResult) return
  const { reject, timer } = pendingResult
  pendingResult = null
  clearTimeout(timer)
  reject(error)
}

function flushHelperBuffer(): void {
  let index = helperBuffer.indexOf('\n')
  while (index !== -1) {
    const line = helperBuffer.slice(0, index).replace(/\r$/, '')
    helperBuffer = helperBuffer.slice(index + 1)
    if (line.startsWith(PROCESS_RESULT_PREFIX) && pendingResult) {
      const { resolve, timer } = pendingResult
      pendingResult = null
      clearTimeout(timer)
      resolve(line.slice(PROCESS_RESULT_PREFIX.length))
    }
    index = helperBuffer.indexOf('\n')
  }
}

function ensureHelper(): ChildProcessWithoutNullStreams {
  if (processHelper) return processHelper

  // UM powershell.exe por sessão: elimina o spawn periódico que tirava o foco
  // do jogo em fullscreen (H2). O processo morre sozinho quando o stdin fecha
  // (quit/crash do main), então nunca vira órfão.
  const child = spawn(
    'powershell.exe',
    ['-STA', '-NoProfile', '-NonInteractive', '-Command', PROCESS_HELPER_SCRIPT],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  child.stdout.setEncoding('utf8')
  helperBuffer = ''
  child.stdout.on('data', (chunk: string) => {
    helperBuffer += chunk
    flushHelperBuffer()
  })
  // stderr precisa ser consumido para o pipe nunca encher (erros do WMI não
  // interessam: a resposta vem pelo prefixo KOLND-RESULT).
  child.stderr.on('data', () => undefined)
  // EPIPE no quit é esperado: o app está fechando e o helper encerra junto.
  child.stdin.on('error', () => undefined)
  child.on('error', () => {
    if (processHelper === child) {
      processHelper = null
      helperBuffer = ''
    }
    rejectPending(new Error('falha ao iniciar o helper de processos'))
  })
  child.on('exit', () => {
    if (processHelper === child) {
      processHelper = null
      helperBuffer = ''
    }
    rejectPending(new Error('helper de processos encerrou'))
  })
  processHelper = child
  return child
}

function stopHelper(): void {
  rejectPending(new Error('helper de processos encerrado'))
  const child = processHelper
  processHelper = null
  helperBuffer = ''
  if (!child) return
  try {
    child.stdin.end()
  } catch {
    // pipe já fechado
  }
  try {
    child.kill()
  } catch {
    // processo já saiu
  }
}

function runProcessListScript(): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = ensureHelper()
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }
    if (pendingResult) {
      reject(new Error('consulta de processos já em andamento'))
      return
    }
    const timer = setTimeout(() => {
      rejectPending(new Error('timeout na consulta de processos'))
      stopHelper()
    }, PROCESS_HELPER_TIMEOUT_MS)
    pendingResult = { resolve, reject, timer }
    child.stdin.write('processes\n')
  })
}

function parseRunningProcesses(out: string): RunningProcess[] {
  return jsonArray(out).map((it) => {
    const row = it as Record<string, unknown>
    return {
      // `Win32_Process.Name` traz o sufixo `.exe`; o contrato antigo (e o
      // `matchesProcess`) trabalhava com o nome sem extensão, como o
      // `ProcessName` do Get-Process.
      name: String(row.Name ?? '').replace(/\.exe$/i, ''),
      id: Number(row.ProcessId ?? 0),
      path: String(row.ExecutablePath ?? '')
    }
  })
}

/** Lista processos em execução no sistema (para detecção de segundo plano). */
export async function listRunningProcesses(
  runner: ProcessListRunner = runProcessListScript
): Promise<RunningProcess[]> {
  if (processCache && Date.now() - processCache.at < PROCESS_LIST_TTL_MS) {
    return processCache.items
  }
  // No máximo UMA consulta em voo: chamadas concorrentes compartilham a Promise.
  if (processInflight) return processInflight

  processInflight = (async (): Promise<RunningProcess[]> => {
    // Instrumentação de diagnóstico: o `debug` é o caminho normal (custo zero
    // em info). KOLDND_HUB_TRACE_PROCESSES=1 grava a mesma marca em info para
    // contar as consultas WMI reais em execuções de medição no Windows.
    logger.debug('startup', 'consulta de processos (WMI)')
    if (process.env.KOLDND_HUB_TRACE_PROCESSES === '1') {
      logger.info('startup', 'consulta de processos (WMI)')
    }
    const items = parseRunningProcesses(await runner())
    processCache = { at: Date.now(), items }
    return items
  })().finally(() => {
    processInflight = null
  })

  return processInflight
}

/** Estado limpo entre testes (cache + helper) — não usar em produção. */
export function resetProcessListForTests(): void {
  processCache = null
  processInflight = null
  stopHelper()
}

/** Remove um item da inicialização (valor de registro ou atalho da pasta). */
export async function removeStartupItem(item: {
  location: StartupLocation
  scope: StartupScope
  name: string
  origin?: StartupOrigin
}): Promise<{ success: boolean; error?: string }> {
  // Tarefas da Store são somente leitura: o Hub nunca altera o State delas.
  if (item.origin === 'uwp') {
    return {
      success: false,
      error:
        'Itens da Store são somente leitura. Ative/desative em Configurações > Apps > Inicialização.'
    }
  }

  try {
    if (item.location === 'registro') {
      const runKey =
        item.origin === 'run32'
          ? 'Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'
          : 'Software\\Microsoft\\Windows\\CurrentVersion\\Run'
      await psAsync(
        `$ErrorActionPreference = 'SilentlyContinue'\n$name = $env:KOLND_STARTUP_NAME\nforeach ($path in 'HKCU:\\${runKey}', 'HKLM:\\${runKey}') { if (Test-Path $path) { try { Remove-ItemProperty -Path $path -Name $name -ErrorAction Stop } catch {} } }\nexit 0`,
        { KOLND_STARTUP_NAME: item.name }
      )
    } else {
      await psAsync(
        `$ErrorActionPreference = 'SilentlyContinue'\n$name = $env:KOLND_STARTUP_NAME\nforeach ($f in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) { if (Test-Path $f) { Get-ChildItem -Path $f -File | Where-Object { $_.BaseName -eq $name -and ($_.Extension -eq '.lnk' -or $_.Extension -eq '.exe') } | ForEach-Object { try { Remove-Item $_.FullName -Force -ErrorAction Stop } catch {} } } }\nexit 0`,
        { KOLND_STARTUP_NAME: item.name }
      )
    }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Remove vários itens da inicialização em lote (sequencial, preserva a ordem). */
export async function removeStartupItemsBatch(
  items: Array<{
    location: StartupLocation
    scope: StartupScope
    name: string
    origin?: StartupOrigin
  }>
): Promise<{ success: boolean; errors: string[] }> {
  const errors: string[] = []
  let ok = true
  for (const item of items) {
    const result = await removeStartupItem(item)
    if (!result.success) {
      ok = false
      errors.push(`${item.name}: ${result.error ?? 'erro desconhecido'}`)
    }
  }
  return { success: ok, errors }
}

/** Adiciona um item à inicialização (chave de registro Run do usuário atual). */
export async function addStartupItem(item: {
  name: string
  path: string
}): Promise<{ success: boolean; error?: string }> {
  try {
    await psAsync(
      `$ErrorActionPreference = 'SilentlyContinue'\n$name = $env:KOLND_STARTUP_NAME\n$value = $env:KOLND_STARTUP_PATH\n$reg = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'\nif (-not (Test-Path $reg)) { New-Item -Path $reg -Force | Out-Null }\ntry { New-ItemProperty -Path $reg -Name $name -Value $value -PropertyType String -Force -ErrorAction Stop } catch { Set-ItemProperty -Path $reg -Name $name -Value $value -ErrorAction Stop }\nexit 0`,
      { KOLND_STARTUP_NAME: item.name, KOLND_STARTUP_PATH: item.path }
    )
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Adiciona vários itens à inicialização em lote (sequencial, preserva a ordem). */
export async function addStartupItemsBatch(items: Array<{ name: string; path: string }>): Promise<{
  success: boolean
  errors: string[]
}> {
  const errors: string[] = []
  let ok = true
  for (const item of items) {
    const result = await addStartupItem(item)
    if (!result.success) {
      ok = false
      errors.push(`${item.name}: ${result.error ?? 'erro desconhecido'}`)
    }
  }
  return { success: ok, errors }
}

/** Nome do computador (ex.: DESKTOP-ABC123). */
export function getPcName(): string {
  return hostname()
}
