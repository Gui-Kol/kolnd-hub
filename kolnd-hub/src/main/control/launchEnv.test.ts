import { describe, expect, it, vi } from 'vitest'
import { buildAbsolemLaunchEnv } from './launchEnv'

const ENV = {
  KOLND_HUB_CONTROL_PIPE: '\\\\.\\pipe\\kolnd-hub-control-teste',
  KOLND_HUB_CONTROL_TOKEN: 'a'.repeat(64)
}

describe('env de controle no launch', () => {
  it('injeta pipe e token apenas no Absolem que não está rodando', () => {
    const rotate = vi.fn(() => ENV)

    expect(buildAbsolemLaunchEnv('absolem', false, rotate)).toEqual(ENV)
    expect(rotate).toHaveBeenCalledTimes(1)
  })

  it('não rotaciona com o Absolem rodando nem entrega segredo a outro app', () => {
    const rotate = vi.fn(() => ENV)

    expect(buildAbsolemLaunchEnv('absolem', true, rotate)).toBeUndefined()
    expect(buildAbsolemLaunchEnv('kloud-games', false, rotate)).toBeUndefined()
    expect(rotate).not.toHaveBeenCalled()
  })

  it('sem servidor ativo o launch segue sem env de controle', () => {
    expect(buildAbsolemLaunchEnv('absolem', false, () => null)).toBeUndefined()
  })
})
