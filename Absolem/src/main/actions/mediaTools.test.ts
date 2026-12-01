import { describe, expect, it, vi } from 'vitest'
import {
  MEDIA_ACTIONS,
  MEDIA_VK,
  createMediaControl,
  isMediaAction,
  mediaKeyCode,
  mediaScript,
  type MediaRunResult
} from './mediaTools'

/**
 * Mídia (T3) com executor fake: nenhuma tecla real é enviada.
 */

function createRun(result: MediaRunResult = { code: 0 }) {
  return vi.fn(async (_file: string, _args: string[], _timeout: number) => result)
}

describe('enum de mídia', () => {
  it('aceita somente as quatro ações previstas', () => {
    for (const action of MEDIA_ACTIONS) expect(isMediaAction(action)).toBe(true)
    expect(isMediaAction('mute')).toBe(false)
    expect(isMediaAction(1)).toBe(false)
    expect(isMediaAction(undefined)).toBe(false)
  })

  it('mapeia VK codes e recusa ação inválida', () => {
    expect(mediaKeyCode('play_pause')).toBe(0xb3)
    expect(mediaKeyCode('next')).toBe(0xb0)
    expect(mediaKeyCode('previous')).toBe(0xb1)
    expect(mediaKeyCode('stop')).toBe(0xb2)
    expect(MEDIA_VK.play_pause).toBe(0xb3)
    expect(() => mediaKeyCode('mute')).toThrow(/inválida/)
  })

  it('script usa keybd_event e recebe o VK por argumento', () => {
    const script = mediaScript()
    expect(script).toContain('keybd_event')
    expect(script).toContain('$args[0]')
    expect(script).not.toContain('play_pause')
  })
})

describe('createMediaControl', () => {
  it('chama o PowerShell com o VK como argumento e devolve a ação', async () => {
    const run = createRun()
    const control = createMediaControl({ run })

    await expect(control('next')).resolves.toEqual({ action: 'next' })
    const [file, args, timeout] = run.mock.calls[0]!
    expect(file).toBe('powershell.exe')
    expect(args).toContain(String(0xb0))
    expect(timeout).toBe(10_000)
  })

  it('recusa ação inválida antes de executar', async () => {
    const run = createRun()
    const control = createMediaControl({ run })

    await expect(control('mute')).rejects.toThrow(/inválida/)
    expect(run).not.toHaveBeenCalled()
  })

  it('código de saída diferente de zero vira erro claro', async () => {
    const control = createMediaControl({ run: createRun({ code: 1 }) })

    await expect(control('stop')).rejects.toThrow(/recusou o comando de mídia/)
  })
})
