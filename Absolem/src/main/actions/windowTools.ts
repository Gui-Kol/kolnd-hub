/**
 * Janelas de topo (task 05, T3).
 *
 * Lista por `Get-Process`/`MainWindowTitle` e foca por PID (preferido) ou por
 * título exato/único. O texto do título nunca é interpolado no script: ele vai
 * como argumento (`$args`) para o PowerShell, que usa `SetForegroundWindow`.
 * Nada aqui importa Electron; o executor é injetado.
 */

export const WINDOW_LIST_MAX = 100
export const WINDOW_TITLE_MAX = 200

export interface WindowInfo {
  pid: number
  title: string
}

export interface WindowRunResult {
  code: number
  stdout: string
  timedOut?: boolean
}

export interface WindowToolsDeps {
  run: (file: string, args: string[], timeoutMs: number) => Promise<WindowRunResult>
  powershell?: string
  timeoutMs?: number
}

export interface FocusWindowInput {
  pid?: number
  title?: string
}

export type FocusFailure = 'notfound' | 'ambiguous' | 'focus' | 'failed'

export type FocusWindowResult =
  { ok: true; pid: number } | { ok: false; reason: FocusFailure; error: string }

const MAX_PID = 2_147_483_647

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function readField(raw: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (key in raw) return raw[key]
  }
  return undefined
}

function validPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_PID
}

/** Aceita um objeto único ou o array devolvido por `ConvertTo-Json`. */
export function parseWindowList(stdout: string): WindowInfo[] {
  const text = typeof stdout === 'string' ? stdout.trim() : ''
  if (!text) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const seen = new Set<number>()
  const windows: WindowInfo[] = []

  for (const item of items) {
    if (!isRecord(item)) continue
    const pid = readField(item, 'Id', 'id', 'PID', 'pid')
    const rawTitle = readField(item, 'MainWindowTitle', 'mainWindowTitle', 'title')
    if (!validPid(pid) || typeof rawTitle !== 'string') continue
    const title = rawTitle.trim()
    if (!title || seen.has(pid)) continue
    seen.add(pid)
    windows.push({ pid, title: title.slice(0, WINDOW_TITLE_MAX) })
    if (windows.length >= WINDOW_LIST_MAX) break
  }

  return windows.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'))
}

/** Valida o alvo do foco; PID tem precedência sobre título. */
export function validateFocusWindowInput(
  input: FocusWindowInput
): { mode: 'pid'; pid: number } | { mode: 'title'; title: string } {
  if (isRecord(input) && input.pid !== undefined) {
    if (!validPid(input.pid)) throw new Error('PID inválido: use um inteiro positivo.')
    return { mode: 'pid', pid: input.pid }
  }
  const rawTitle = isRecord(input) && typeof input.title === 'string' ? input.title.trim() : ''
  if (!rawTitle) throw new Error('Informe o PID ou o título da janela.')
  if (rawTitle.length > WINDOW_TITLE_MAX) {
    throw new Error(`Título longo demais (máximo ${WINDOW_TITLE_MAX} caracteres).`)
  }
  if (hasControlChars(rawTitle)) throw new Error('Título de janela inválido.')
  return { mode: 'title', title: rawTitle }
}

export function parseFocusOutput(stdout: string): FocusWindowResult {
  const match = /\{[\s\S]*\}/.exec(typeof stdout === 'string' ? stdout : '')
  if (!match) {
    return { ok: false, reason: 'failed', error: 'Resposta inválida do Windows.' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(match[0])
  } catch {
    return { ok: false, reason: 'failed', error: 'Resposta inválida do Windows.' }
  }
  if (!isRecord(parsed)) {
    return { ok: false, reason: 'failed', error: 'Resposta inválida do Windows.' }
  }
  if (parsed.ok === true && validPid(parsed.pid)) {
    return { ok: true, pid: parsed.pid }
  }
  const reason = typeof parsed.reason === 'string' ? parsed.reason : 'failed'
  if (reason === 'notfound') {
    return { ok: false, reason, error: 'Não encontrei uma janela com esse PID/título.' }
  }
  if (reason === 'ambiguous') {
    return {
      ok: false,
      reason,
      error: 'Há mais de uma janela com esse título; use o PID.'
    }
  }
  if (reason === 'focus') {
    return {
      ok: false,
      reason,
      error: 'O Windows não permitiu trazer a janela para frente.'
    }
  }
  return { ok: false, reason: 'failed', error: 'Não consegui focar a janela.' }
}

const WINDOW_LIST_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$items=@(Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Trim().Length -gt 0 } | Select-Object -First 100 Id,MainWindowTitle)',
  "if ($items.Count -eq 0) { Write-Output '[]' }",
  'else { Write-Output (ConvertTo-Json -Compress -Depth 3 -InputObject @($items)) }'
].join('\n')

const WINDOW_FOCUS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class AbsolemWindowFocus {',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);',
  '}',
  '"@',
  '$mode=$args[0]',
  '$target=$args[1]',
  'if ($mode -eq "pid") {',
  '  $process=Get-Process -Id ([int]$target) -ErrorAction SilentlyContinue',
  '  $candidates=@()',
  '  if ($process -ne $null) { $candidates=@($process) }',
  '} else {',
  '  $candidates=@(Get-Process | Where-Object { $_.MainWindowTitle -eq $target })',
  '}',
  '$windows=@($candidates | Where-Object { $_.MainWindowHandle -ne 0 })',
  'if ($windows.Count -eq 0) { Write-Output \'{"ok":false,"reason":"notfound"}\'; exit 0 }',
  'if ($mode -eq "title" -and $windows.Count -gt 1) { Write-Output \'{"ok":false,"reason":"ambiguous"}\'; exit 0 }',
  '$window=$windows[0]',
  '[AbsolemWindowFocus]::ShowWindowAsync($window.MainWindowHandle, 9) | Out-Null',
  '$focused=[AbsolemWindowFocus]::SetForegroundWindow($window.MainWindowHandle)',
  'if ($focused) { Write-Output (\'{"ok":true,"pid":\' + $window.Id + \'}\') }',
  'else { Write-Output \'{"ok":false,"reason":"focus"}\' }'
].join('\n')

export function createWindowTools(deps: WindowToolsDeps): {
  list: () => Promise<WindowInfo[]>
  focus: (input: FocusWindowInput) => Promise<FocusWindowResult>
} {
  const powershell = deps.powershell ?? 'powershell.exe'
  const timeoutMs = deps.timeoutMs ?? 15_000

  return {
    list: async () => {
      const result = await deps.run(
        powershell,
        ['-NoProfile', '-NonInteractive', '-Command', WINDOW_LIST_SCRIPT],
        timeoutMs
      )
      if (result.code !== 0) {
        throw new Error(`O Windows não devolveu a lista de janelas (código ${result.code}).`)
      }
      return parseWindowList(result.stdout)
    },

    focus: async (input) => {
      const target = validateFocusWindowInput(input)
      const value = target.mode === 'pid' ? String(target.pid) : target.title
      const result = await deps.run(
        powershell,
        ['-NoProfile', '-NonInteractive', '-Command', WINDOW_FOCUS_SCRIPT, target.mode, value],
        timeoutMs
      )
      if (result.code !== 0) {
        return {
          ok: false,
          reason: 'failed',
          error: `O Windows recusou focar a janela (código ${result.code}).`
        }
      }
      return parseFocusOutput(result.stdout)
    }
  }
}
