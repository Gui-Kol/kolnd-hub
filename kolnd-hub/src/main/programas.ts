// Aba **Programas** (Meu PC → Programas): enumeração e desinstalação em lote.
//
// Segurança:
// - enumeração assíncrona (execFile, sem execFileSync/spawnSync e sem shell);
// - o renderer só manda o id opaco (SHA-1 do caminho da chave). Antes de
//   executar, re-lê o registro e re-resolve id → entrada;
// - MSI sempre elevado via PowerShell `-EncodedCommand` (um UAC por item);
// - EXE tenta sem elevação e, se falhar por acesso/740, devolve `needsAdmin`
//   (a UI oferece o retry elevado — nunca repetimos sozinhos);
// - Hub/Kloud Games sempre bloqueados, assim como interpretadores de script e
//   executáveis da pasta do Windows.
import { execFile } from 'child_process'
import type { WebContents } from 'electron'
import { escapePowerShellLiteral, encodePowerShellCommand } from './uninstall/appConfigs'
import { logger } from './logger'
import {
  buildProgramas,
  computeProgramaId,
  isProtectedProgramName,
  parseProgramRegistryJson,
  resolveProgramaCommand,
  type ProgramaComando,
  type ProgramaItem,
  type ProgramaProgress,
  type ProgramaRegistro,
  type ProgramaUninstallResult,
  type ProgramasListResult,
  type ProgramasUninstallResult
} from '../shared/programas'

/** Tempo máximo de uma consulta ao registro (4 hives em paralelo). */
const LIST_TIMEOUT_MS = 30_000
/** Tempo máximo por item desinstalado (desinstaladores reais podem demorar). */
const ITEM_TIMEOUT_MS = 10 * 60_000
/** Teto de saída guardada no laudo de cada item. */
const OUTPUT_LIMIT = 8_000
const MAX_BUFFER = 8 * 1024 * 1024

interface Hive {
  psPath: string
  scope: 'machine' | 'user'
}

/** As quatro hives Uninstall (HKLM/HKCU, 64 e 32 bits). */
const UNINSTALL_HIVES: readonly Hive[] = [
  {
    psPath: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    scope: 'machine'
  },
  {
    psPath: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    scope: 'machine'
  },
  {
    psPath: 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    scope: 'user'
  },
  {
    psPath: 'HKCU:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    scope: 'user'
  }
]

interface ExecCapture {
  /** Código de saída; null quando o processo não iniciou ou foi morto por timeout. */
  code: number | null
  stdout: string
  stderr: string
  error?: NodeJS.ErrnoException
  timedOut: boolean
}

/** Executa um processo sem shell (argv separado) e captura stdout/stderr. */
function execCapture(exe: string, args: string[], timeoutMs: number): Promise<ExecCapture> {
  return new Promise((resolvePromise) => {
    let settled = false
    execFile(
      exe,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_BUFFER, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (settled) return
        settled = true
        const nodeError = (error ?? undefined) as
          (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | undefined
        const timedOut = Boolean(
          nodeError && (nodeError.killed === true || nodeError.signal === 'SIGTERM')
        )
        const numericCode =
          nodeError && typeof nodeError.code === 'number' ? nodeError.code : nodeError ? null : 0
        resolvePromise({
          code: numericCode,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error: nodeError,
          timedOut
        })
      }
    )
  })
}

function limitOutput(run: ExecCapture): string | undefined {
  const text = [run.stdout, run.stderr]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n')
  if (!text) return undefined
  return text.length > OUTPUT_LIMIT ? text.slice(text.length - OUTPUT_LIMIT) : text
}

function isElevationFailure(run: ExecCapture): boolean {
  if (!run.error) return false
  const code: unknown = run.error.code
  if (code === 'EACCES' || code === 'EPERM' || code === 740 || code === '740') return true
  const text = `${run.error.message} ${run.stderr}`.toLowerCase()
  return (
    text.includes('740') ||
    text.includes('elevation') ||
    text.includes('requires elevation') ||
    text.includes('access is denied') ||
    text.includes('acesso negado')
  )
}

function isUacDenied(run: ExecCapture): boolean {
  const text = `${run.stderr} ${run.error?.message ?? ''}`.toLowerCase()
  return (
    text.includes('canceled by the user') ||
    text.includes('cancelled by the user') ||
    text.includes('cancelado pelo usuário') ||
    text.includes('cancelada pelo usuário') ||
    text.includes('0x800704c7')
  )
}

function describeExitCode(code: number | null): string {
  switch (code) {
    case 1602:
      return 'Cancelado por você.'
    case 1605:
    case 1612:
      return 'O programa já não estava instalado — nada foi removido.'
    case 1618:
    case 1500:
      return 'Outra instalação do Windows está em andamento. Aguarde e tente de novo.'
    case 1625:
      return 'Esta máquina bloqueia desinstalações por política de grupo.'
    case 1603:
      return 'O Windows não conseguiu desinstalar (código 1603).'
    case 1641:
    case 3010:
      return 'Reinicie o PC para concluir a remoção.'
    case 1223:
      return 'Você recusou a permissão (UAC). Nada foi removido.'
    default:
      return code === null
        ? 'A desinstalação terminou sem um código de saída conhecido.'
        : `A desinstalação terminou com um código inesperado (${code}).`
  }
}

/** Consulta uma hive e transforma o JSON em entradas tolerantes (falha → lista vazia). */
async function queryHive(hive: Hive): Promise<{ ok: boolean; entries: ProgramaRegistro[] }> {
  // PSChildName é necessário para o id opaco (caminho completo da chave).
  const command =
    `Get-ItemProperty '${escapePowerShellLiteral(hive.psPath)}\\*' -ErrorAction SilentlyContinue | ` +
    'Select-Object PSChildName,DisplayName,DisplayVersion,Publisher,InstallLocation,' +
    'UninstallString,QuietUninstallString,EstimatedSize,SystemComponent,ParentKeyName,' +
    'ReleaseType | ConvertTo-Json -Compress'
  const run = await execCapture(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    LIST_TIMEOUT_MS
  )

  if (run.timedOut) {
    logger.warn('programas', `consulta ao registro expirou: ${hive.psPath}`)
    return { ok: false, entries: [] }
  }
  if (run.error && run.stdout.trim().length === 0) {
    logger.warn('programas', `falha ao consultar ${hive.psPath}:`, run.error.message)
    return { ok: false, entries: [] }
  }

  return {
    ok: true,
    entries: parseProgramRegistryJson(run.stdout, hive.psPath, hive.scope)
  }
}

interface Snapshot {
  entries: ProgramaRegistro[]
  failures: number
}

/**
 * Cache em memória (nunca em disco) das entradas já vistas na sessão. Serve
 * para procurar resíduos de um app que acabou de ser desinstalado — depois da
 * remoção a chave sai do registro, mas o nome/editor continuam necessários para
 * casar pastas. Chave = id opaco; o comando jamais é reutilizado daqui.
 */
const programaEntryCache = new Map<string, ProgramaRegistro>()
const PROGRAMA_ENTRY_CACHE_LIMIT = 1000

function rememberEntries(entries: ProgramaRegistro[]): void {
  for (const entry of entries) {
    programaEntryCache.set(computeProgramaId(entry.keyPath), entry)
  }
  while (programaEntryCache.size > PROGRAMA_ENTRY_CACHE_LIMIT) {
    const oldest = programaEntryCache.keys().next().value
    if (oldest === undefined) break
    programaEntryCache.delete(oldest)
  }
}

/** Lê as quatro hives em paralelo; devolve também quantas falharam. */
async function collectRegistroEntries(): Promise<Snapshot> {
  const results = await Promise.all(UNINSTALL_HIVES.map((hive) => queryHive(hive)))
  const entries: ProgramaRegistro[] = []
  let failures = 0
  for (const result of results) {
    if (!result.ok) failures += 1
    entries.push(...result.entries)
  }
  if (entries.length > 0) rememberEntries(entries)
  return { entries, failures }
}

function registryUnavailableError(): string {
  return 'Não foi possível ler o registro de programas instalados. Tente novamente em alguns instantes.'
}

/** Lista os programas instalados (enumeração somente leitura, assíncrona). */
export async function listProgramas(): Promise<ProgramasListResult> {
  try {
    const snapshot = await collectRegistroEntries()
    if (snapshot.failures === UNINSTALL_HIVES.length) {
      return { ok: false, error: registryUnavailableError() }
    }
    if (snapshot.failures > 0) {
      logger.warn(
        'programas',
        `${snapshot.failures} de ${UNINSTALL_HIVES.length} hives do registro não puderam ser lidas`
      )
    }
    return { ok: true, items: buildProgramas(snapshot.entries) }
  } catch (err) {
    logger.warn('programas', 'listProgramas falhou:', err instanceof Error ? err.message : err)
    return { ok: false, error: registryUnavailableError() }
  }
}

export type ProgramaResolvido =
  | { ok: true; entry: ProgramaRegistro; item: ProgramaItem; command: ProgramaComando }
  | { ok: false; error: string }

function findEntryById(entries: ProgramaRegistro[], id: string): ProgramaRegistro | undefined {
  const target = id.toLowerCase()
  return entries.find((entry) => computeProgramaId(entry.keyPath) === target)
}

function resolveEntry(
  entry: ProgramaRegistro
): { ok: true; item: ProgramaItem; command: ProgramaComando } | { ok: false; error: string } {
  const item = buildProgramas([entry])[0]
  if (!item) {
    return { ok: false, error: 'Não foi possível montar os dados do programa.' }
  }
  if (isProtectedProgramName(entry.displayName)) {
    return {
      ok: false,
      error: 'Kolnd Hub e Kloud Games são protegidos e não podem ser desinstalados por aqui.'
    }
  }
  if (item.status === 'no-uninstaller') {
    return { ok: false, error: 'Este programa não tem um desinstalador no registro.' }
  }
  if (item.status === 'unsupported') {
    return {
      ok: false,
      error: item.reason ?? 'O desinstalador deste programa não é suportado.'
    }
  }

  const commandString = entry.uninstallString ?? entry.quietUninstallString
  const resolved = resolveProgramaCommand(commandString)
  if (!resolved.supported) return { ok: false, error: resolved.reason }
  return { ok: true, item, command: resolved.command }
}

export type ProgramaEntradaResolvida =
  { ok: true; entry: ProgramaRegistro; item: ProgramaItem } | { ok: false; error: string }

/**
 * Re-lê o registro e resolve um id opaco para a entrada + item de exibição.
 * Não exige comando de desinstalação (usada pela busca de resíduos).
 *
 * `allowCached`: só a busca de resíduos pode usar o cache em memória, para
 * continuar enxergando o nome/editor de um app que já saiu do registro. A
 * desinstalação NUNCA usa cache (re-lê o registro e re-resolve o comando).
 */
export async function resolveProgramaEntryById(
  id: string,
  allowCached = false
): Promise<ProgramaEntradaResolvida> {
  let snapshot: Snapshot
  try {
    snapshot = await collectRegistroEntries()
  } catch (err) {
    logger.warn(
      'programas',
      'resolveProgramaEntryById: falha ao ler o registro:',
      err instanceof Error ? err.message : err
    )
    if (!allowCached) return { ok: false, error: registryUnavailableError() }
    snapshot = { entries: [], failures: UNINSTALL_HIVES.length }
  }

  if (snapshot.failures === UNINSTALL_HIVES.length && !allowCached) {
    return { ok: false, error: registryUnavailableError() }
  }

  const normalizedId = id.toLowerCase()
  const entry =
    findEntryById(snapshot.entries, normalizedId) ??
    (allowCached ? programaEntryCache.get(normalizedId) : undefined)
  if (!entry) {
    return {
      ok: false,
      error: 'Programa não encontrado no registro. Ele pode ter sido removido ou atualizado.'
    }
  }

  if (isProtectedProgramName(entry.displayName)) {
    return {
      ok: false,
      error: 'Kolnd Hub e Kloud Games são protegidos e não podem ser alterados por aqui.'
    }
  }

  const item = buildProgramas([entry])[0]
  if (!item) {
    return { ok: false, error: 'Não foi possível montar os dados do programa.' }
  }
  return { ok: true, entry, item }
}

/**
 * Re-lê o registro e resolve um id opaco, incluindo o comando validado.
 * Usada pela desinstalação (o renderer nunca envia comando/argumentos).
 */
export async function resolveProgramaById(id: string): Promise<ProgramaResolvido> {
  const base = await resolveProgramaEntryById(id)
  if (!base.ok) return base

  const resolved = resolveEntry(base.entry)
  if (!resolved.ok) return resolved
  return { ok: true, entry: base.entry, item: base.item, command: resolved.command }
}

/** Monta o script que roda ELEVADO (o próprio PowerShell já elevado) e devolve o código. */
function buildElevatedRunner(innerScript: string): string {
  const encoded = encodePowerShellCommand(innerScript)
  return (
    `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden ` +
    `-ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; ` +
    'if ($null -eq $p) { exit 1 }; exit $p.ExitCode'
  )
}

async function runElevatedScript(innerScript: string): Promise<ExecCapture> {
  return execCapture(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', buildElevatedRunner(innerScript)],
    ITEM_TIMEOUT_MS
  )
}

async function runElevatedMsi(productCode: string): Promise<ExecCapture> {
  const guid = escapePowerShellLiteral(productCode)
  const script = [
    `$p = Start-Process msiexec.exe -Wait -PassThru -WindowStyle Hidden -ArgumentList '/x','"${guid}"','/qn','/norestart'`,
    'if ($null -eq $p) { exit 1 }',
    'exit $p.ExitCode'
  ].join('\n')
  return runElevatedScript(script)
}

async function runElevatedExe(exe: string, args: string[]): Promise<ExecCapture> {
  const argumentList =
    args.length > 0
      ? ` -ArgumentList @(${args.map((arg) => `'${escapePowerShellLiteral(arg)}'`).join(', ')})`
      : ''
  const script = [
    `$p = Start-Process -FilePath '${escapePowerShellLiteral(exe)}'${argumentList} -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
    'if ($null -eq $p) { exit 1 }',
    'exit $p.ExitCode'
  ].join('\n')
  return runElevatedScript(script)
}

interface ExecutedResult {
  ok: boolean
  needsAdmin: boolean
  exitCode: number | null
  needsReboot?: boolean
  error?: string
  detail?: string
}

function resultFromRun(run: ExecCapture, kind: 'msi' | 'exe'): ExecutedResult {
  const detail = limitOutput(run)

  if (run.timedOut) {
    return {
      ok: false,
      needsAdmin: false,
      exitCode: null,
      error: 'A desinstalação excedeu o tempo limite de 10 minutos.',
      detail
    }
  }

  if (isElevationFailure(run)) {
    return {
      ok: false,
      needsAdmin: true,
      exitCode: null,
      error: 'O desinstalador precisa de permissão de administrador.',
      detail
    }
  }

  if (isUacDenied(run)) {
    return {
      ok: false,
      needsAdmin: false,
      exitCode: run.code,
      error: 'Você recusou a permissão (UAC). Nada foi removido.',
      detail
    }
  }

  const successCodes = kind === 'msi' ? [0, 1605, 1612, 3010, 1641] : [0, 3010, 1641]
  const ok = run.code !== null && successCodes.includes(run.code)
  const needsReboot = run.code === 3010 || run.code === 1641
  const error = ok
    ? undefined
    : run.error && run.code === null
      ? run.error.message
      : describeExitCode(run.code)

  const result: ExecutedResult = {
    ok,
    needsAdmin: false,
    exitCode: run.code,
    error,
    detail
  }
  if (needsReboot) result.needsReboot = true
  return result
}

async function executePrograma(
  program: Extract<ProgramaResolvido, { ok: true }>,
  elevated: boolean
): Promise<ProgramaUninstallResult> {
  const { entry, item, command } = program
  let executed: ExecutedResult

  if (command.kind === 'msi') {
    // MSI sempre elevado (um UAC por item); o flag `elevated` não muda isso.
    const run = await runElevatedMsi(command.productCode)
    executed = resultFromRun(run, 'msi')
  } else if (elevated) {
    const run = await runElevatedExe(command.exe, command.args)
    executed = resultFromRun(run, 'exe')
  } else {
    const run = await execCapture(command.exe, command.args, ITEM_TIMEOUT_MS)
    executed = resultFromRun(run, 'exe')
    // Sem retry automático: a UI decide se chama `elevated: true`.
  }

  const result: ProgramaUninstallResult = {
    id: item.id,
    name: entry.displayName,
    ok: executed.ok,
    needsAdmin: executed.needsAdmin,
    exitCode: executed.exitCode
  }
  if (executed.needsReboot) result.needsReboot = true
  if (executed.error) result.error = executed.error
  if (executed.detail) result.detail = executed.detail
  return result
}

function errorResult(id: string, name: string, error: string): ProgramaUninstallResult {
  return { id, name, ok: false, needsAdmin: false, exitCode: null, error }
}

function emitProgress(
  emit: (progress: ProgramaProgress) => void,
  result: ProgramaUninstallResult
): void {
  const progress: ProgramaProgress = {
    id: result.id,
    phase: result.needsAdmin ? 'needsAdmin' : result.ok ? 'done' : 'error'
  }
  if (result.exitCode !== null) progress.exitCode = result.exitCode
  if (result.error) progress.error = result.error
  emit(progress)
}

/** Executa vários ids em sequência (nunca em paralelo), com progresso por item. */
export async function runProgramasUninstall(
  ids: string[],
  emit: (progress: ProgramaProgress) => void
): Promise<ProgramasUninstallResult> {
  let snapshot: Snapshot
  try {
    snapshot = await collectRegistroEntries()
  } catch (err) {
    logger.warn(
      'programas',
      'runProgramasUninstall: falha ao ler o registro:',
      err instanceof Error ? err.message : err
    )
    return { ok: false, results: [], error: registryUnavailableError() }
  }

  if (snapshot.failures === UNINSTALL_HIVES.length) {
    return { ok: false, results: [], error: registryUnavailableError() }
  }

  const results: ProgramaUninstallResult[] = []
  for (const id of ids) {
    const normalized = id.toLowerCase()
    emit({ id: normalized, phase: 'running' })

    const entry = findEntryById(snapshot.entries, normalized)
    if (!entry) {
      const result = errorResult(
        normalized,
        '',
        'Programa não encontrado no registro. Ele pode ter sido removido ou atualizado.'
      )
      emitProgress(emit, result)
      results.push(result)
      continue
    }

    const resolved = resolveEntry(entry)
    if (!resolved.ok) {
      const result = errorResult(normalized, entry.displayName, resolved.error)
      emitProgress(emit, result)
      results.push(result)
      continue
    }

    const result = await executePrograma(
      { ok: true, entry, item: { ...resolved.item, id: normalized }, command: resolved.command },
      false
    )
    emitProgress(emit, result)
    results.push(result)
  }

  return { ok: results.every((result) => result.ok), results }
}

/** Executa um único id; `elevated` força a elevação do EXE (MSI já é sempre elevado). */
export async function runProgramaUninstallOne(
  id: string,
  elevated: boolean,
  emit: (progress: ProgramaProgress) => void
): Promise<ProgramaUninstallResult> {
  const normalized = id.toLowerCase()
  emit({ id: normalized, phase: 'running' })

  const program = await resolveProgramaById(normalized)
  if (!program.ok) {
    const result = errorResult(normalized, '', program.error)
    emitProgress(emit, result)
    return result
  }

  const result = await executePrograma(
    { ...program, item: { ...program.item, id: normalized } },
    elevated
  )
  emitProgress(emit, result)
  return result
}

/** Cria o emissor de progresso para a janela que pediu a operação. */
export function programProgressEmitter(
  sender: WebContents | undefined
): (progress: ProgramaProgress) => void {
  return (progress) => {
    if (!sender || sender.isDestroyed()) return
    try {
      sender.send('programas:progress', progress)
    } catch {
      // Janela destruída entre isDestroyed() e send — progresso é informativo.
    }
  }
}
