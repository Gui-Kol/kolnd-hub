/**
 * Controles de mídia (task 05, T3).
 *
 * `play_pause|next|previous|stop` viram códigos VK e um script PowerShell com
 * `keybd_event`, sem dependência nova e sem interpolar texto do modelo: o
 * código inteiro vai como argumento (`$args[0]`). Módulo puro, com `run`
 * injetado; o executor real fica em `instance.ts`.
 */

export const MEDIA_ACTIONS = ['play_pause', 'next', 'previous', 'stop'] as const

export type MediaAction = (typeof MEDIA_ACTIONS)[number]

export const MEDIA_VK: Readonly<Record<MediaAction, number>> = Object.freeze({
  next: 0xb0,
  previous: 0xb1,
  stop: 0xb2,
  play_pause: 0xb3
})

const INVALID_MESSAGE = 'Ação de mídia inválida (play_pause, next, previous ou stop).'

export interface MediaRunResult {
  code: number
  stdout?: string
}

export interface MediaToolsDeps {
  run: (file: string, args: string[], timeoutMs: number) => Promise<MediaRunResult>
  powershell?: string
  timeoutMs?: number
}

export function isMediaAction(value: unknown): value is MediaAction {
  return typeof value === 'string' && (MEDIA_ACTIONS as readonly string[]).includes(value)
}

export function mediaKeyCode(value: unknown): number {
  if (!isMediaAction(value)) throw new Error(INVALID_MESSAGE)
  return MEDIA_VK[value]
}

const MEDIA_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class AbsolemMediaKeys {',
  '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
  '  public static void Press(byte key) {',
  '    keybd_event(key, 0, 0, UIntPtr.Zero);',
  '    keybd_event(key, 0, 2, UIntPtr.Zero);',
  '  }',
  '}',
  '"@',
  '[AbsolemMediaKeys]::Press([byte]$args[0])'
].join('\n')

/** Script fixo: o VK entra por `$args[0]`, nunca concatenado no texto. */
export function mediaScript(): string {
  return MEDIA_SCRIPT
}

export function createMediaControl(
  deps: MediaToolsDeps
): (action: unknown) => Promise<{ action: MediaAction }> {
  const powershell = deps.powershell ?? 'powershell.exe'
  const timeoutMs = deps.timeoutMs ?? 10_000

  return async (action) => {
    if (!isMediaAction(action)) throw new Error(INVALID_MESSAGE)
    const vk = MEDIA_VK[action]
    const result = await deps.run(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', MEDIA_SCRIPT, String(vk)],
      timeoutMs
    )
    if (result.code !== 0) {
      throw new Error(`O Windows recusou o comando de mídia (código ${result.code}).`)
    }
    return { action }
  }
}
