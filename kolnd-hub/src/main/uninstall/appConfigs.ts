/**
 * Configurações dos apps embutidos que vivem FORA de %APPDATA%\kolnd-hub.
 *
 * O Absolem grava em `%APPDATA%\absolem` (Electron `userData`: config,
 * memória SQLite, chave cifrada, logs e Crashpad). O Kloud Games grava em
 * `C:\Program Files\KLOUD_GAMES\config` (per-machine), em
 * `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` (config do serviço) e em
 * `%ProgramData%\KLOUD_GAMES` (undo do perfil NVIDIA). Nenhuma dessas pastas
 * é conhecida pelo desinstalador NSIS do Hub nem pelo MSI do Kloud Games, por
 * isso a remoção é feita aqui — item a item, tolerante a falhas e com trava de
 * nome (nunca apaga uma pasta que não seja a esperada).
 */
import { app } from 'electron'
import { existsSync, readdirSync, rmdirSync, rmSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'
import type { HubWipeResult } from './shared'

/** Nome esperado da pasta de dados do Absolem — trava de segurança do wipe. */
export const ABSOLEM_DATA_BASENAME = 'absolem'

/** Nome esperado das pastas de configuração do Kloud Games. */
export const KLOUD_GAMES_DATA_BASENAME = 'KLOUD_GAMES'

/** Pasta de dados do Absolem (Electron `userData`, fora da instalação do Hub). */
export function getAbsolemDataDir(): string {
  return join(app.getPath('appData'), ABSOLEM_DATA_BASENAME)
}

/**
 * Configurações do Kloud Games por usuário (podem ser apagadas sem UAC):
 * `%LOCALAPPDATA%\LizardByte\KLOUD_GAMES` (config do serviço) e
 * `%ProgramData%\KLOUD_GAMES` (undo do driver NVIDIA, quando existir).
 */
export function getKloudGamesPerUserConfigDirs(): string[] {
  const dirs: string[] = []
  const localAppData = process.env.LOCALAPPDATA || ''
  if (localAppData) dirs.push(join(localAppData, 'LizardByte', KLOUD_GAMES_DATA_BASENAME))
  const programData = process.env.ProgramData || process.env.PROGRAMDATA || ''
  if (programData) dirs.push(join(programData, KLOUD_GAMES_DATA_BASENAME))
  return dirs
}

/**
 * Configurações DENTRO da instalação per-machine
 * (`<Program Files>\KLOUD_GAMES\config`, incluindo `credentials`). Só um
 * processo elevado consegue apagá-las — o MSI não as conhece porque são
 * criadas em runtime.
 */
export function getKloudGamesInstallConfigDirs(): string[] {
  const dirs: string[] = []
  const programFiles = process.env.ProgramFiles || process.env.PROGRAMFILES || ''
  if (programFiles) {
    dirs.push(join(programFiles, KLOUD_GAMES_DATA_BASENAME, 'config'))
  }
  const programFilesX86 = process.env['ProgramFiles(x86)'] || process.env['PROGRAMFILES(X86)'] || ''
  if (programFilesX86) {
    dirs.push(join(programFilesX86, KLOUD_GAMES_DATA_BASENAME, 'config'))
  }
  return dirs
}

/** Todas as pastas de configuração do Kloud Games (instalação + por usuário). */
export function getKloudGamesConfigDirs(): string[] {
  return [...getKloudGamesInstallConfigDirs(), ...getKloudGamesPerUserConfigDirs()]
}

/**
 * Só apaga pastas que casam EXATAMENTE com o padrão oficial de instalação
 * per-machine do Kloud Games (`<drive>:\Program Files\KLOUD_GAMES` ou
 * `…\Program Files (x86)\KLOUD_GAMES`). Qualquer outro caminho é recusado —
 * a remoção manual nunca toca pastas fora do padrão. Exportada para testes.
 */
export function isProgramFilesKloudGamesDir(target: string): boolean {
  if (typeof target !== 'string') return false
  const normalized = resolve(target).replace(/[\\/]+$/, '')
  return /^[a-z]:\\program files( \(x86\))?\\kloud_games$/i.test(normalized)
}

/** Escapa um caminho para uso dentro de uma string single-quoted do PowerShell. */
export function escapePowerShellLiteral(value: string): string {
  return value.replace(/'/g, "''")
}

/**
 * Codifica um script para `powershell.exe -EncodedCommand` (UTF-16LE em
 * base64). Usado para elevar o script SEM gravar um `.ps1` em pasta gravável
 * pelo usuário — a regra do projeto é nunca deixar um artefato elevado onde o
 * usuário possa trocá-lo entre o UAC e a execução.
 */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/**
 * Trecho PowerShell que para o serviço KLOUD_GAMESsvc e encerra o app antes
 * de apagar as configurações. Precisa rodar ELEVADO: sem UAC, parar o
 * serviço e matar o processo do serviço falham (acesso negado) e o app é
 * reerguido no meio da desinstalação. `$svcWasRunning` guarda o estado
 * original (sem sobrescrever uma chamada anterior) para o chamador religar o
 * serviço quando o produto NÃO for removido (1638/erro/cancelamento).
 */
export function buildKloudGamesStopCommand(): string {
  return [
    "$svc = 'KLOUD_GAMESsvc'",
    'if ($null -eq $svcWasRunning) { $svcWasRunning = $false }',
    '$svcInfo = Get-Service -Name $svc -ErrorAction SilentlyContinue',
    'if ($null -ne $svcInfo) {',
    "  if ($svcInfo.Status -eq 'Running') { $svcWasRunning = $true }",
    '  sc.exe stop KLOUD_GAMESsvc | Out-Null',
    '  Stop-Service -Name $svc -Force -ErrorAction SilentlyContinue',
    '  for ($i = 0; $i -lt 20; $i++) {',
    '    $current = Get-Service -Name $svc -ErrorAction SilentlyContinue',
    "    if ($null -eq $current -or $current.Status -eq 'Stopped') { break }",
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '}',
    "foreach ($n in @('KLOUD_GAMES', 'KLOUD_GAMESsvc')) {",
    '  Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue',
    '}',
    'Start-Sleep -Milliseconds 500'
  ].join('\n')
}

/**
 * Script que apaga as configurações do Kloud Games com novas tentativas
 * (o serviço/app pode segurar arquivos por alguns instantes após o stop).
 *
 * Alvos: `<Program Files>\KLOUD_GAMES\config` (só caminhos que casam com o
 * padrão oficial, via `isProgramFilesKloudGamesDir`) e as pastas por usuário
 * de `getKloudGamesPerUserConfigDirs()` — todos escopados e deduplicados.
 * `stop` inclui antes o stop do serviço + kill do app.
 *
 * NUNCA eleva aqui (`-Verb RunAs`): este trecho é embutido no script que já
 * roda ELEVADO (`buildKloudGamesUninstallInnerScript`).
 */
export function buildKloudGamesConfigCleanupScript(stop: boolean): string {
  const targets: string[] = []
  const seen = new Set<string>()
  const add = (dir: string): void => {
    const key = dir.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    targets.push(dir)
  }
  for (const dir of getKloudGamesInstallConfigDirs()) {
    if (isProgramFilesKloudGamesDir(dirname(dir))) add(dir)
  }
  for (const dir of getKloudGamesPerUserConfigDirs()) add(dir)

  const lines: string[] = []
  if (stop) lines.push(buildKloudGamesStopCommand())
  lines.push(
    targets.length > 0
      ? `$targets = @(${targets.map((target) => `'${escapePowerShellLiteral(target)}'`).join(', ')})`
      : '$targets = @()'
  )
  lines.push('foreach ($t in $targets) {')
  lines.push('  if (-not (Test-Path -LiteralPath $t)) { continue }')
  lines.push('  for ($i = 0; $i -lt 15; $i++) {')
  lines.push('    try { Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction Stop } catch {}')
  lines.push('    if (-not (Test-Path -LiteralPath $t)) { break }')
  lines.push('    Start-Sleep -Milliseconds 400')
  lines.push('  }')
  lines.push('}')
  return lines.join('\n')
}

/**
 * Script que roda ELEVADO: para o serviço/app, desinstala pelo MSI e, só
 * quando o produto realmente saiu (0/3010/1641/1605/1612), apaga as
 * configurações — `config\` (incluindo `credentials`) e as pastas por
 * usuário — no MESMO processo elevado. Se o MSI não removeu o produto,
 * religa o serviço que estava rodando; nada é apagado (1638 preserva as
 * configurações da instalação ainda existente).
 *
 * Sem `-Verb RunAs`: quem chama já está elevado. A elevação acontece uma
 * única vez em `buildKloudGamesUninstallElevatedCommand`.
 */
export function buildKloudGamesUninstallInnerScript(productCode: string): string {
  const escapedGuid = escapePowerShellLiteral(productCode)
  return [
    buildKloudGamesStopCommand(),
    `$p = Start-Process msiexec.exe -Wait -PassThru -WindowStyle Hidden -ArgumentList '/x','"${escapedGuid}"','/qn','/norestart'`,
    'if ($null -eq $p) { exit 1 }',
    'if ($p.ExitCode -eq 0 -or $p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641 -or $p.ExitCode -eq 1605 -or $p.ExitCode -eq 1612) {',
    buildKloudGamesConfigCleanupScript(true),
    '} else {',
    "  if ($svcWasRunning) { Start-Service -Name 'KLOUD_GAMESsvc' -ErrorAction SilentlyContinue }",
    '}',
    'exit $p.ExitCode'
  ].join('\n')
}

/**
 * Comando executado pelo PowerShell NÃO elevado do Hub: um único UAC lança o
 * script inteiro (stop + msiexec + wipe) elevado via `-EncodedCommand`.
 *
 * A causa do bug corrigido: antes, `Start-Process msiexec.exe -Verb RunAs`
 * elevava SÓ o msiexec e o `Remove-Item` seguinte continuava no processo do
 * Hub (não elevado) — em Program Files ele falhava com acesso negado e o
 * `-ErrorAction SilentlyContinue` escondia o erro, deixando credenciais e
 * pareamentos para trás.
 */
export function buildKloudGamesUninstallElevatedCommand(productCode: string): string {
  const encoded = encodePowerShellCommand(buildKloudGamesUninstallInnerScript(productCode))
  return `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'; if ($null -eq $p) { exit 1 }; exit $p.ExitCode`
}

/**
 * Apaga o conteúdo de `targetDir` item a item, tolerando falhas individuais.
 *
 * Segurança: só opera quando o `basename` está em `expectedBasenames`
 * (case-insensitive). Qualquer outro alvo é recusado e nada é apagado — a
 * decisão de onde apagar fica sempre com o chamador (pasta resolvida a partir
 * de `app.getPath`/variáveis de ambiente oficiais).
 */
export function wipeConfigFolder(
  targetDir: string,
  expectedBasenames: readonly string[],
  log: (line: string) => void,
  prefix: string,
  onItem?: (item: string, ok: boolean, error?: string) => void
): HubWipeResult {
  const result: HubWipeResult = { inventory: [], deleted: [], errors: [] }

  const name = basename(join(targetDir, '.')).toLowerCase()
  const allowed = expectedBasenames.map((item) => item.toLowerCase())
  if (!allowed.includes(name)) {
    const message = `Recusando apagar pasta inesperada (esperado ${allowed.join(' ou ')}): ${targetDir}`
    log(`${prefix} ${message}\n`)
    result.errors.push({ item: targetDir, error: message })
    return result
  }

  let entries: string[]
  try {
    entries = readdirSync(targetDir).sort((a, b) =>
      a.localeCompare(b, 'en', { sensitivity: 'base' })
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (existsSync(targetDir)) {
      // Pasta existe mas não pôde ser lida (permissão/bloqueio).
      log(`${prefix} Não foi possível ler o inventário de ${targetDir}: ${message}\n`)
      result.errors.push({ item: targetDir, error: message })
    } else {
      log(`${prefix} ${targetDir} não existe — nada para apagar.\n`)
    }
    return result
  }

  result.inventory = entries
  log(
    `${prefix} Inventário de ${targetDir} (${entries.length} ${entries.length === 1 ? 'item' : 'itens'}): ${entries.join(', ') || '(pasta vazia)'}\n`
  )

  for (const entry of entries) {
    const target = join(targetDir, entry)
    try {
      rmSync(target, { recursive: true, force: true })
      result.deleted.push(entry)
      log(`${prefix} Apagado: ${target}\n`)
      onItem?.(entry, true)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      result.errors.push({ item: entry, error: message })
      log(`${prefix} Falha ao apagar ${target}: ${message}\n`)
      onItem?.(entry, false, message)
    }
  }

  // Se sobrou alguma coisa (falhas), a pasta permanece com esses itens; senão, remove a raiz.
  try {
    rmdirSync(targetDir)
  } catch {
    // Não vazia ou indisponível — os itens com falha ficam para o laudo.
  }

  return result
}
