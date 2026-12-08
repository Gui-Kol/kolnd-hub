import { spawn } from 'child_process'
import type { ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { mkdir, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { logger } from './logger'
import { getSaudeWindowsLastResult, setSaudeWindowsLastResult } from './store'
import {
  isSaudeWindowsResultStatus,
  isSaudeWindowsStage,
  normalizeSaudeWindowsPercent,
  SFC_NOT_REPAIRED_CODE,
  SFC_REPAIRED_CODE,
  type SaudeWindowsCancelResult,
  type SaudeWindowsLastResult,
  type SaudeWindowsProgress,
  type SaudeWindowsResultStatus,
  type SaudeWindowsStage,
  type SaudeWindowsStartResult
} from '../shared/saude-windows'

/**
 * Saúde do Windows — DISM (CheckHealth → ScanHealth → RestoreHealth) e depois
 * `sfc /scannow`, na ordem recomendada pela Microsoft.
 *
 * Decisões de arquitetura (ver task 01):
 * - O Hub é per-user (sem admin). Toda a sequência roda em UM processo
 *   PowerShell elevado via `Start-Process -Verb RunAs` + `-EncodedCommand`
 *   (nunca um .ps1 em pasta gravável).
 * - O processo elevado não tem stdout confiável para o Hub. Ele grava
 *   `%ProgramData%\Kolnd Hub\saude\status.json` (Usuários só leitura) e o main
 *   faz polling SOMENTE leitura com `fs/promises`, emitindo eventos IPC.
 * - Percentual é extraído apenas por regex ASCII `(\d{1,3})%`; nada de texto
 *   localizado. O resultado final é a sentinela `RESULT=...`/`result` gravada
 *   pelo script — nunca uma palavra da saída do DISM/SFC.
 * - Cancelamento só entre estágios (arquivo `stop.flag`); SFC não é cancelável.
 */

export const SAUDE_WINDOWS_POLL_INTERVAL_MS = 1000
export const SAUDE_WINDOWS_TIMEOUT_MS = 60 * 60_000
/**
 * Teto defensivo da linha de comando do Windows (~32.767 caracteres).
 * O launcher é passado por `-Command` (sem segunda codificação); acima disso
 * o spawn falharia com ENAMETOOLONG. Deixe margem para os demais argumentos.
 */
export const SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH = 30_000
export const SAUDE_WINDOWS_LOG_FILE_NAME = 'ultimo.log'
export const SAUDE_WINDOWS_STATUS_FILE_NAME = 'status.json'
export const SAUDE_WINDOWS_STOP_FILE_NAME = 'stop.flag'

/** Fora do Windows: suporte honesto antes de qualquer spawn. */
let supportedOverride: boolean | null = null

/** Hook exclusivo de teste: força o resultado do gate de plataforma. */
export function setSaudeWindowsSupportedForTests(value: boolean | null): void {
  supportedOverride = value
}

export function isSaudeWindowsSupported(): boolean {
  return supportedOverride ?? process.platform === 'win32'
}

function programDataDir(): string {
  const base = process.env.ProgramData || process.env.PROGRAMDATA || 'C:\\ProgramData'
  return join(base, 'Kolnd Hub', 'saude')
}

function localAppDataDir(): string {
  const base = process.env.LOCALAPPDATA || process.env.LocalAppData || ''
  return base ? join(base, 'kolnd-hub', 'saude') : ''
}

/** Pasta do status/log criada pelo script elevado (Usuários só leitura). */
export function saudeWindowsStatusDir(): string {
  return programDataDir()
}

export function saudeWindowsStatusPath(): string {
  return join(saudeWindowsStatusDir(), SAUDE_WINDOWS_STATUS_FILE_NAME)
}

export function saudeWindowsLogPath(): string {
  return join(saudeWindowsStatusDir(), SAUDE_WINDOWS_LOG_FILE_NAME)
}

/**
 * `stop.flag` fica em `%LOCALAPPDATA%\kolnd-hub\saude` (gravável pelo main).
 * O script elevado apenas lê; o main apaga antes de cada execução.
 */
export function saudeWindowsStopFlagPath(): string {
  const dir = localAppDataDir()
  return dir ? join(dir, SAUDE_WINDOWS_STOP_FILE_NAME) : ''
}

/** Estrutura interna do `status.json` gravado pelo script elevado. */
export interface SaudeWindowsStatusFile {
  /** Token da execução: impede aceitar um status antigo de outra sessão. */
  runId: string
  stage: SaudeWindowsStage
  percent: number | null
  done: boolean
  result: SaudeWindowsResultStatus | null
}

/**
 * Extrai o primeiro percentual ASCII de uma linha. Tolerante a idioma de
 * propósito: só os dígitos e o `%` importam. Valores acima de 100 são presos
 * em 100; ausência de percentual → null (nunca inventar).
 */
export function parseSaudeWindowsPercent(line: string): number | null {
  if (typeof line !== 'string') return null
  const matches = [...line.matchAll(/(\d{1,3})(?:[.,]\d+)?\s*%/g)]
  if (matches.length === 0) return null
  // Última ocorrência da linha: DISM/SFC podem reescrever o progresso com \r
  // na mesma linha lógica; a leitura mais recente é a que importa.
  const value = Number(matches[matches.length - 1][1])
  if (!Number.isFinite(value)) return null
  return Math.min(100, Math.max(0, value))
}

/**
 * Parse tolerante do `status.json`. Arquivo ausente/inválido → null (a UI
 * mostra o estágio como indeterminado). `done: true` sem resultado válido é
 * tratado como inválido — o script sempre grava a sentinela e o resultado
 * juntos.
 */
export function parseSaudeWindowsStatus(text: string): SaudeWindowsStatusFile | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const raw = data as Record<string, unknown>
  if (typeof raw.runId !== 'string' || !raw.runId.trim() || raw.runId.trim().length > 80) {
    return null
  }
  if (!isSaudeWindowsStage(raw.stage) || raw.stage === 'idle') return null
  const percent = normalizeSaudeWindowsPercent(raw.percent)
  const done = raw.done === true
  const result = isSaudeWindowsResultStatus(raw.result) ? raw.result : null
  if (done && !result) return null
  return { runId: raw.runId.trim(), stage: raw.stage, percent, done, result }
}

/** Codifica um script para `powershell.exe -EncodedCommand` (UTF-16LE/base64). */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/** Entrada da tabela de classificação final (mesma regra do script elevado). */
export interface SaudeWindowsClassificationInput {
  /** Exit code do ScanHealth como uint32: 0 saudável, 0x800F081F corrupção. */
  scanCode: number
  /** RestoreHealth terminou com 0/3010. */
  restoreOk: boolean
  /** Exit code do SFC: 0 íntegro, 1 reparado, 2 não reparado. */
  sfcCode: number
}

/**
 * Tabela pura da classificação final — espelha exatamente os `if` do script
 * elevado. Exportada para testes de regressão sem executar PowerShell/UAC.
 */
export function classifySaudeWindowsResult(
  input: SaudeWindowsClassificationInput
): SaudeWindowsResultStatus {
  const scan = input.scanCode >>> 0
  if (scan === 0) {
    if (input.sfcCode === 0) return 'ok'
    if (input.sfcCode === SFC_REPAIRED_CODE) return 'repaired'
    if (input.sfcCode === SFC_NOT_REPAIRED_CODE) return 'repair-needed'
    return 'failed'
  }
  if (scan === 0x800f081f) {
    const sfcOk = input.sfcCode === 0 || input.sfcCode === SFC_REPAIRED_CODE
    return input.restoreOk && sfcOk ? 'repaired' : 'repair-needed'
  }
  return 'failed'
}

/** Escapa um caminho para string single-quoted do PowerShell. */
export function escapePowerShellLiteral(value: string): string {
  return value.replace(/'/g, "''")
}

export interface SaudeWindowsScriptOptions {
  runId: string
  statusDir: string
  statusFile: string
  logFile: string
  stopFlag: string
}

/**
 * Script interno FIXO executado ELEVADO. Ele mesmo cria a pasta e aplica a
 * ACL (Administradores/SYSTEM = Full, Usuários = leitura). Grava o log
 * completo em `ultimo.log` e a sentinela `RESULT=...` no fim.
 */
export function buildSaudeWindowsInnerScript(options: SaudeWindowsScriptOptions): string {
  const q = (value: string): string => `'${escapePowerShellLiteral(value)}'`
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    `$runId = ${q(options.runId)}`,
    `$dir = ${q(options.statusDir)}`,
    `$status = ${q(options.statusFile)}`,
    `$log = ${q(options.logFile)}`,
    `$stopFlag = ${q(options.stopFlag)}`,
    'New-Item -ItemType Directory -Force -Path $dir | Out-Null',
    'icacls $dir /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" "*S-1-5-18:(OI)(CI)F" | Out-Null',
    'function Append-Log([string]$text) {',
    '  [System.IO.File]::AppendAllText($log, $text + "`r`n", (New-Object System.Text.UTF8Encoding($false)))',
    '}',
    'function Write-Status([string]$stage, $percent, [bool]$done, $result) {',
    '  $obj = [ordered]@{ runId = $runId; stage = $stage; percent = $percent; done = $done; result = $result }',
    '  $json = $obj | ConvertTo-Json -Compress',
    '  $tmp = $status + ".tmp"',
    '  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))',
    '  Move-Item -LiteralPath $tmp -Destination $status -Force',
    '}',
    'function Decode-Output([byte[]]$bytes) {',
    '  if ($null -eq $bytes -or $bytes.Length -eq 0) { return "" }',
    '  $enc = $null',
    '  if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) {',
    '    $enc = [System.Text.Encoding]::Unicode',
    '  } else {',
    '    $limit = [Math]::Min($bytes.Length, 512)',
    '    $zeros = 0',
    '    for ($i = 0; $i -lt $limit; $i++) { if ($bytes[$i] -eq 0) { $zeros++ } }',
    '    if ($limit -gt 0 -and ($zeros / $limit) -gt 0.25) {',
    '      $enc = [System.Text.Encoding]::Unicode',
    '    } else {',
    '      $enc = [System.Text.Encoding]::GetEncoding([System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)',
    '    }',
    '  }',
    '  return $enc.GetString($bytes).Replace([string][char]0xFEFF, "")',
    '}',
    'function Invoke-Stage([string]$stage, [string]$file, [string[]]$arguments) {',
    '  Write-Status $stage $null $false $null',
    '  Append-Log ("===== " + $stage + " =====")',
    '  $quoted = @()',
    "  foreach ($a in $arguments) { $quoted += ('\"' + $a + '\"') }",
    '  $psi = New-Object System.Diagnostics.ProcessStartInfo',
    '  $psi.FileName = $file',
    '  $psi.Arguments = ($quoted -join " ")',
    '  $psi.UseShellExecute = $false',
    '  $psi.CreateNoWindow = $true',
    '  $psi.RedirectStandardOutput = $true',
    '  $psi.RedirectStandardError = $true',
    '  $p = New-Object System.Diagnostics.Process',
    '  $p.StartInfo = $psi',
    '  $p.Start() | Out-Null',
    '  $errTask = $p.StandardError.ReadToEndAsync()',
    '  $buffer = New-Object byte[] 8192',
    '  $ms = New-Object System.IO.MemoryStream',
    '  $readTask = $null',
    '  $last = -1',
    '  while (-not $p.HasExited) {',
    '    if ($null -eq $readTask) { $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length) }',
    '    $completed = $false',
    '    try { $completed = $readTask.Wait(400) } catch { $completed = $true }',
    '    if ($completed) {',
    '      $n = 0',
    '      try { $n = $readTask.Result } catch { $n = 0 }',
    '      if ($n -gt 0) {',
    '        $ms.Write($buffer, 0, $n)',
    '        $text = Decode-Output $ms.ToArray()',
    '        $tail = $text',
    '        if ($tail.Length -gt 400) { $tail = $tail.Substring($tail.Length - 400) }',
    "        $pctMatches = [regex]::Matches($tail, '(\\d{1,3})(?:[.,]\\d+)?\\s*%')",
    '        if ($pctMatches.Count -gt 0) {',
    '          $v = [int]$pctMatches[$pctMatches.Count - 1].Groups[1].Value',
    '          if ($v -ge 0 -and $v -le 100 -and $v -gt $last) { $last = $v; Write-Status $stage $last $false $null }',
    '        }',
    '      } else { Start-Sleep -Milliseconds 400 }',
    '      $readTask = $null',
    '    }',
    '  }',
    '  if ($null -eq $readTask) { $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length) }',
    '  while ($true) {',
    '    $n = 0',
    '    try { $n = $readTask.Result } catch { $n = 0 }',
    '    if ($n -le 0) { break }',
    '    $ms.Write($buffer, 0, $n)',
    '    $readTask = $p.StandardOutput.BaseStream.ReadAsync($buffer, 0, $buffer.Length)',
    '  }',
    '  $p.WaitForExit()',
    '  $code = $p.ExitCode',
    '  $stdout = Decode-Output $ms.ToArray()',
    '  if ($stdout) { Append-Log $stdout }',
    '  $stderr = ""',
    '  try { $stderr = $errTask.Result } catch {}',
    '  if ($stderr) { Append-Log ($stderr.Replace([string][char]0, "")) }',
    '  $ms.Dispose()',
    '  $p.Dispose()',
    '  Write-Status $stage 100 $false $null',
    '  return $code',
    '}',
    'function To-UInt32([int]$value) {',
    '  return [uint32]([int64]$value -band [int64]4294967295)',
    '}',
    'function Finish([string]$stage, [string]$result) {',
    '  Write-Status "done" 100 $true $result',
    '  Append-Log ("RESULT=" + $result)',
    '}',
    'try { [System.IO.File]::WriteAllText($log, "", (New-Object System.Text.UTF8Encoding($false))) } catch {}',
    'Append-Log ("inicio " + (Get-Date).ToString("o") + " run=" + $runId)',
    'Write-Status "starting" $null $false $null',
    'try {',
    '  if (Test-Path -LiteralPath $stopFlag) { Finish "starting" "cancelled"; exit 0 }',
    '  $code = Invoke-Stage "dism-checkhealth" (Join-Path $env:WINDIR "System32\\Dism.exe") @("/Online","/Cleanup-Image","/CheckHealth")',
    '  Append-Log ("checkhealth exit=" + $code)',
    '  $restoreOk = $false',
    '  $sfcOk = $false',
    '  $result = "failed"',
    '  if (Test-Path -LiteralPath $stopFlag) { Finish "dism-scanhealth" "cancelled"; exit 0 }',
    '  $code = Invoke-Stage "dism-scanhealth" (Join-Path $env:WINDIR "System32\\Dism.exe") @("/Online","/Cleanup-Image","/ScanHealth")',
    '  $scanCode = To-UInt32 $code',
    '  $scanCorrupt = ($scanCode -eq (To-UInt32 0x800F081F))',
    '  Append-Log ("scanhealth exit=" + $scanCode)',
    '  if (Test-Path -LiteralPath $stopFlag) { Finish "dism-scanhealth" "cancelled"; exit 0 }',
    '  if ($scanCorrupt) {',
    '    if (Test-Path -LiteralPath $stopFlag) { Finish "dism-restorehealth" "cancelled"; exit 0 }',
    '    $code = Invoke-Stage "dism-restorehealth" (Join-Path $env:WINDIR "System32\\Dism.exe") @("/Online","/Cleanup-Image","/RestoreHealth")',
    '    $restoreOk = ($code -eq 0 -or $code -eq 3010)',
    '    Append-Log ("restorehealth exit=" + $code)',
    '    if (Test-Path -LiteralPath $stopFlag) { Finish "dism-restorehealth" "cancelled"; exit 0 }',
    '  }',
    '  if (Test-Path -LiteralPath $stopFlag) { Finish "sfc" "cancelled"; exit 0 }',
    '  $code = Invoke-Stage "sfc" (Join-Path $env:WINDIR "System32\\sfc.exe") @("/scannow")',
    '  Append-Log ("sfc exit=" + $code)',
    `  $sfcHealthy = ($code -eq 0)`,
    `  $sfcRepaired = ($code -eq ${SFC_REPAIRED_CODE})`,
    `  $sfcNotRepaired = ($code -eq ${SFC_NOT_REPAIRED_CODE})`,
    '  $sfcOk = ($sfcHealthy -or $sfcRepaired)',
    '  if (Test-Path -LiteralPath $stopFlag) { Finish "sfc" "cancelled"; exit 0 }',
    '  if ($scanCorrupt) {',
    '    if ($restoreOk -and $sfcOk) { $result = "repaired" } else { $result = "repair-needed" }',
    '  } elseif ($scanCode -eq 0) {',
    '    if ($sfcHealthy) { $result = "ok" }',
    '    elseif ($sfcRepaired) { $result = "repaired" }',
    '    elseif ($sfcNotRepaired) { $result = "repair-needed" }',
    '    else { $result = "failed" }',
    '  } else {',
    '    $result = "failed"',
    '  }',
    '  Finish "sfc" $result',
    '  exit 0',
    '} catch {',
    '  Append-Log ("ERRO: " + $_.Exception.Message)',
    '  Finish "done" "failed"',
    '  exit 1',
    '}'
  ].join('\n')
}

/**
 * Comando NÃO elevado: abre UM UAC e espera o script interno. Cancelamento do
 * UAC vira exit 1223 (ERROR_CANCELLED), traduzido pelo main como cancelado.
 *
 * Usa APENAS aspas simples: este texto é passado por `-Command` (um argv só) e
 * o Node o envolve em aspas duplas na linha de comando do Windows. O script
 * interno já vai codificado uma única vez em `-EncodedCommand`.
 */
export function buildSaudeWindowsLauncher(encodedInner: string): string {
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

/**
 * Guarda defensiva antes do spawn: o launcher não pode estourar o limite da
 * linha de comando do Windows. Devolve a mensagem pt-BR quando passar do teto
 * (ou null quando está dentro do limite).
 */
export function checkSaudeWindowsLauncherLength(launcher: string): string | null {
  if (launcher.length <= SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH) return null
  return 'O script de verificação ficou longo demais para o Windows; reduza o script.'
}

interface SaudeRuntimeState {
  running: boolean
  stage: SaudeWindowsStage
  percent: number | null
  startedAt: number | null
  cancelRequested: boolean
  lastWorkStage: SaudeWindowsStage
  error?: string
  cancelled?: boolean
}

function idleState(): SaudeRuntimeState {
  return {
    running: false,
    stage: 'idle',
    percent: null,
    startedAt: null,
    cancelRequested: false,
    lastWorkStage: 'starting'
  }
}

let state = idleState()
let currentRun: Promise<void> | null = null
let progressEmitter: (progress: SaudeWindowsProgress) => void = () => undefined

/** Registra o emissor de progresso (o módulo IPC injeta o `webContents.send`). */
export function setSaudeWindowsProgressEmitter(
  emitter: (progress: SaudeWindowsProgress) => void
): void {
  progressEmitter = emitter
}

function emitProgress(): void {
  try {
    progressEmitter(getSaudeWindowsStatus())
  } catch {
    // Falha ao emitir (janela fechando) nunca pode interromper a execução.
  }
}

/** Estado atual + último resultado persistido, sempre em formato validado. */
export function getSaudeWindowsStatus(): SaudeWindowsProgress {
  const supported = isSaudeWindowsSupported()
  return {
    supported,
    running: state.running,
    stage: state.stage,
    percent: state.percent,
    elapsedMs:
      state.running && state.startedAt !== null ? Math.max(0, Date.now() - state.startedAt) : null,
    cancelRequested: state.cancelRequested,
    lastResult: getSaudeWindowsLastResult(),
    logPath: supported ? saudeWindowsLogPath() : null,
    ...(state.error ? { error: state.error } : {}),
    ...(state.cancelled ? { cancelled: true } : {})
  }
}

/** Resumo curto e redigido — nunca a saída bruta do DISM/SFC. */
function summaryFor(result: SaudeWindowsResultStatus, uacCancelled: boolean): string {
  if (uacCancelled) {
    return 'A permissão de administrador (UAC) foi cancelada; nada foi alterado.'
  }
  switch (result) {
    case 'ok':
      return 'Nenhuma corrupção foi encontrada; o Windows está íntegro.'
    case 'repaired':
      return 'A verificação encontrou e reparou arquivos do Windows.'
    case 'repair-needed':
      return 'A verificação encontrou problemas que não puderam ser reparados. Consulte o log.'
    case 'failed':
      return 'A verificação não foi concluída. Consulte o log para detalhes.'
    case 'cancelled':
      return 'Verificação cancelada — o pedido foi aplicado entre as etapas.'
  }
}

function finalize(
  result: SaudeWindowsResultStatus,
  error: string | undefined,
  uacCancelled: boolean
): void {
  const lastResult: SaudeWindowsLastResult = {
    status: result,
    stage: state.lastWorkStage,
    at: new Date().toISOString(),
    summary: summaryFor(result, uacCancelled)
  }
  const saved = setSaudeWindowsLastResult(lastResult)
  if (!saved.success) {
    logger.warn('saude-windows', `não foi possível persistir o último resultado: ${saved.error}`)
  }
  state.running = false
  state.stage = 'done'
  state.percent = result === 'failed' ? null : 100
  state.startedAt = null
  state.error = error
  state.cancelled = uacCancelled
  logger.info('saude-windows', `verificação concluída: ${result}`)
  emitProgress()
}

function drain(stream: ChildProcess['stdout']): void {
  if (!stream) return
  if (typeof stream.resume === 'function') {
    stream.resume()
  } else {
    stream.on('data', () => undefined)
  }
}

async function readRunStatus(runId: string): Promise<SaudeWindowsStatusFile | null> {
  try {
    const text = await readFile(saudeWindowsStatusPath(), 'utf8')
    const parsed = parseSaudeWindowsStatus(text)
    return parsed && parsed.runId === runId ? parsed : null
  } catch {
    // Arquivo ainda não criado, ACL, JSON parcial: estágio indeterminado.
    return null
  }
}

interface FollowOutcome {
  result: SaudeWindowsResultStatus
  error?: string
  uacCancelled: boolean
}

async function followExecution(child: ChildProcess, runId: string): Promise<FollowOutcome> {
  let exited = false
  let exitCode: number | null = null
  let spawnError: string | undefined

  child.on('error', (err: Error) => {
    spawnError = err.message
    exited = true
  })
  child.on('close', (code: number | null) => {
    exitCode = code
    exited = true
  })
  drain(child.stdout)
  drain(child.stderr)

  const startedAt = state.startedAt ?? Date.now()
  let lastStatus: SaudeWindowsStatusFile | null = null

  while (true) {
    const elapsed = Date.now() - startedAt
    if (elapsed > SAUDE_WINDOWS_TIMEOUT_MS) break

    const parsed = await readRunStatus(runId)
    if (parsed) {
      lastStatus = parsed
      if (parsed.stage !== 'done') state.lastWorkStage = parsed.stage
      state.stage = parsed.stage
      state.percent = parsed.percent
      emitProgress()
      if (parsed.done && parsed.result) {
        return { result: parsed.result, uacCancelled: false }
      }
    }

    if (exited) {
      // O script grava a sentinela e sai logo em seguida: uma última leitura
      // evita perder um status que chegou entre o poll anterior e o close.
      const final = await readRunStatus(runId)
      if (final) {
        if (final.stage !== 'done') state.lastWorkStage = final.stage
        state.stage = final.stage
        state.percent = final.percent
        emitProgress()
        if (final.done && final.result) {
          return { result: final.result, uacCancelled: false }
        }
      }
      break
    }

    await new Promise<void>((resolve) => setTimeout(resolve, SAUDE_WINDOWS_POLL_INTERVAL_MS))
  }

  if (spawnError) {
    return {
      result: 'failed',
      error: `Não foi possível iniciar o PowerShell: ${spawnError}`,
      uacCancelled: false
    }
  }
  if (exitCode === 1223) {
    return {
      result: 'cancelled',
      error: 'A permissão de administrador (UAC) foi cancelada. Nada foi alterado.',
      uacCancelled: true
    }
  }
  if (Date.now() - startedAt > SAUDE_WINDOWS_TIMEOUT_MS) {
    return {
      result: 'failed',
      error:
        'A verificação demorou mais de 60 minutos e foi interrompida do lado do Hub. O Windows pode continuar o trabalho em segundo plano.',
      uacCancelled: false
    }
  }
  return {
    result: lastStatus?.done && lastStatus.result ? lastStatus.result : 'failed',
    error: lastStatus
      ? undefined
      : 'A verificação terminou sem registrar um resultado. Consulte o log.',
    uacCancelled: false
  }
}

async function executeRun(runId: string): Promise<void> {
  let outcome: FollowOutcome = { result: 'failed', uacCancelled: false }
  try {
    // Limpeza local SEMPRE possível (o main não escreve em ProgramData).
    const stopFlag = saudeWindowsStopFlagPath()
    if (stopFlag) {
      await rm(stopFlag, { force: true }).catch(() => undefined)
      await mkdir(localAppDataDir(), { recursive: true }).catch(() => undefined)
    }
    // Status antigo em ProgramData pode não ser apagável (Usuários só leitura);
    // o runId exclusivo impede que ele seja confundido com a execução atual.
    await rm(saudeWindowsStatusPath(), { force: true }).catch(() => undefined)

    const inner = buildSaudeWindowsInnerScript({
      runId,
      statusDir: saudeWindowsStatusDir(),
      statusFile: saudeWindowsStatusPath(),
      logFile: saudeWindowsLogPath(),
      stopFlag
    })
    const launcher = buildSaudeWindowsLauncher(encodePowerShellCommand(inner))
    const lengthError = checkSaudeWindowsLauncherLength(launcher)
    if (lengthError) {
      // Nunca chama spawn: no Windows a linha de comando estouraria com
      // ENAMETOOLONG. O erro sobe para a UI e o log guarda o tamanho real.
      logger.warn(
        'saude-windows',
        `launcher com ${launcher.length} caracteres excede o limite de ${SAUDE_WINDOWS_MAX_LAUNCHER_LENGTH}; spawn bloqueado`
      )
      outcome = { result: 'failed', error: lengthError, uacCancelled: false }
    } else {
      // O launcher vai por `-Command` (sem segunda codificação); só o script
      // interno usa `-EncodedCommand`, dentro do processo elevado.
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      logger.info('saude-windows', `execução iniciada (runId ${runId.slice(0, 8)})`)
      outcome = await followExecution(child, runId)
    }
  } catch (err) {
    outcome = {
      result: 'failed',
      error: `Não foi possível iniciar a verificação: ${err instanceof Error ? err.message : String(err)}`,
      uacCancelled: false
    }
  } finally {
    finalize(outcome.result, outcome.error, outcome.uacCancelled)
  }
}

/**
 * Inicia o fluxo completo. Retorna imediatamente (o progresso vai por evento);
 * uma única execução por vez. Fora do Windows devolve `supported: false`.
 */
export function startSaudeWindows(): SaudeWindowsStartResult {
  if (!isSaudeWindowsSupported()) {
    return {
      supported: false,
      ok: false,
      error: 'A Saúde do Windows está disponível apenas no Windows.'
    }
  }
  if (state.running) {
    return { supported: true, ok: false, error: 'Já existe uma verificação em andamento.' }
  }
  const runId = randomUUID()
  state = {
    running: true,
    stage: 'starting',
    percent: null,
    startedAt: Date.now(),
    cancelRequested: false,
    lastWorkStage: 'starting'
  }
  logger.info('saude-windows', 'verificação solicitada; aguardando UAC')
  emitProgress()
  currentRun = executeRun(runId).finally(() => {
    currentRun = null
  })
  return { supported: true, ok: true }
}

/**
 * Pede o cancelamento. O script elevado só lê o `stop.flag` ENTRE estágios —
 * DISM/SFC em andamento nunca são mortos no meio.
 */
export async function cancelSaudeWindows(): Promise<SaudeWindowsCancelResult> {
  if (!state.running) {
    return { ok: false, error: 'Nenhuma verificação em andamento.' }
  }
  if (state.cancelRequested) return { ok: true }

  const stopFlag = saudeWindowsStopFlagPath()
  if (!stopFlag) return { ok: false, error: 'Não foi possível localizar a pasta local do Hub.' }
  try {
    await mkdir(localAppDataDir(), { recursive: true })
    await writeFile(stopFlag, new Date().toISOString(), 'utf8')
    state.cancelRequested = true
    logger.info('saude-windows', 'cancelamento solicitado; será aplicado entre as etapas')
    emitProgress()
    return { ok: true }
  } catch {
    return { ok: false, error: 'Não foi possível gravar o pedido de cancelamento.' }
  }
}

/** Hook exclusivo de teste: aguarda a execução em andamento terminar. */
export function waitForSaudeWindowsIdle(): Promise<void> {
  return currentRun ?? Promise.resolve()
}
