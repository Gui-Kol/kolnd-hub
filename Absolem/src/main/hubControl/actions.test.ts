import { describe, expect, it, vi } from 'vitest'
import { executeHubControl, hubResultMessage, parseHubControlArgs } from './actions'
import {
  NON_DESTRUCTIVE_HUB_CONTROL_ACTIONS,
  DESTRUCTIVE_HUB_CONTROL_ACTIONS,
  type ControlAction
} from '../../shared/hubControl'

const ALLOWED = NON_DESTRUCTIVE_HUB_CONTROL_ACTIONS

describe('parsing de hub_control', () => {
  it('monta params planos para page.open e settings.open', () => {
    expect(parseHubControlArgs({ action: 'page.open', page: 'biblioteca' }, ALLOWED)).toEqual({
      action: 'page.open',
      params: { page: 'biblioteca' }
    })
    expect(
      parseHubControlArgs({ action: 'settings.open', section: 'acesso-remoto' }, ALLOWED)
    ).toEqual({
      action: 'settings.open',
      params: { section: 'acesso-remoto' }
    })
  })

  it('valida ids e limites de energia/exibição antes de abrir a conexão', () => {
    expect(parseHubControlArgs({ action: 'app.launch', appId: ' absolem ' }, ALLOWED)).toEqual({
      action: 'app.launch',
      params: { appId: 'absolem' }
    })
    expect(() =>
      parseHubControlArgs(
        { action: 'power.scheduleShutdown', minutos: 0 },
        DESTRUCTIVE_HUB_CONTROL_ACTIONS
      )
    ).toThrow(/minutos/)
    expect(() =>
      parseHubControlArgs(
        { action: 'display.set', displayId: '1', mode: 'scale', percent: 99 },
        DESTRUCTIVE_HUB_CONTROL_ACTIONS
      )
    ).toThrow(/percent/)
  })

  it('repassa o objeto organizer sem inventar campos', () => {
    const payload = { id: 't1', title: 'Revisar', frente: 'f1' }
    expect(
      parseHubControlArgs({ action: 'organizer.task.create', payload }, [
        'organizer.task.create'
      ] as ControlAction[])
    ).toEqual({ action: 'organizer.task.create', params: payload })
  })

  it('recusa ação destrutiva na ferramenta não destrutiva e chave desconhecida', () => {
    expect(() => parseHubControlArgs({ action: 'power.shutdownNow' }, ALLOWED)).toThrow(/confirma/)
    expect(() =>
      parseHubControlArgs({ action: 'page.open', page: 'dashboard', appId: 'x' }, ALLOWED)
    ).toThrow(/não aceita/)
    expect(() => parseHubControlArgs({ action: 'page.open', page: 'chat' }, ALLOWED)).toThrow(
      /Página inválida/
    )
    expect(() => parseHubControlArgs({ action: 'app.launch' }, ALLOWED)).toThrow(/appId/)
  })

  it('aceita a lista destrutiva explícita', () => {
    expect(
      parseHubControlArgs({ action: 'power.cancel' }, DESTRUCTIVE_HUB_CONTROL_ACTIONS)
    ).toEqual({ action: 'power.cancel' })
  })
})

describe('execução de hub_control', () => {
  it('sem ambiente devolve indisponível e não chama execute', async () => {
    const execute = vi.fn()
    const result = await executeHubControl(
      { available: () => false, execute },
      { action: 'hub.status' },
      ALLOWED
    )

    expect(result).toMatchObject({ ok: false, code: 'unavailable' })
    expect(result.message).toContain('não está disponível')
    expect(result.message).toContain('não chegaram a este processo')
    expect(execute).not.toHaveBeenCalled()
  })

  it('devolve a mensagem do Hub quando houver e humaniza quando não', async () => {
    const execute = vi.fn(async () => ({
      ok: true as const,
      action: 'ram.optimize' as const,
      message: '',
      data: { freedMb: 512.4 }
    }))
    const result = await executeHubControl(
      { available: () => true, execute },
      { action: 'ram.optimize', mode: 'trim' },
      DESTRUCTIVE_HUB_CONTROL_ACTIONS
    )

    expect(result).toMatchObject({ ok: true, message: 'Liberei 512 MB de memória.' })
    expect(execute).toHaveBeenCalledWith('ram.optimize', { mode: 'trim' })
  })

  it('propaga falha do Hub sem inventar sucesso', async () => {
    const execute = vi.fn(async () => ({
      ok: false as const,
      action: 'page.open' as const,
      code: 'failed' as const,
      message: 'Não foi possível abrir a página.'
    }))
    const result = await executeHubControl(
      { available: () => true, execute },
      { action: 'page.open', page: 'dashboard' },
      ALLOWED
    )

    expect(result).toEqual({
      ok: false,
      action: 'page.open',
      code: 'failed',
      message: 'Não foi possível abrir a página.'
    })
  })

  it('arg inválido vira resultado ok:false, nunca exceção para o modelo', async () => {
    const execute = vi.fn()
    const result = await executeHubControl(
      { available: () => true, execute },
      { action: 'page.open', page: 'chat' },
      ALLOWED
    )

    expect(result).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(execute).not.toHaveBeenCalled()
  })

  it('humaniza Big Picture e foco', () => {
    expect(hubResultMessage('bigPicture.enter', { active: true })).toBe('Entrei no Big Picture.')
    expect(hubResultMessage('focus.set', { ativo: false })).toBe('Desliguei o modo foco.')
  })
})
