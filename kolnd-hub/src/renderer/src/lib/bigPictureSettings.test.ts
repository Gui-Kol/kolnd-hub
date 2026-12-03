import { describe, expect, it } from 'vitest'
import type { BigPictureMonitor } from '../../../shared/bigPicture'
import { buttonLabel } from './gamepad'
import { describeHudShortcut, monitorOptions } from './bigPictureSettings'

const PRIMARY: BigPictureMonitor = {
  id: '1',
  label: 'Tela principal',
  primary: true,
  width: 1920,
  height: 1080
}

const SECONDARY: BigPictureMonitor = {
  id: '2',
  label: 'Tela lateral',
  primary: false,
  width: 2560,
  height: 1440
}

describe('monitorOptions', () => {
  it('lista vazia oferece só o automático', () => {
    const { options, savedMissing } = monitorOptions([], null)

    expect(savedMissing).toBe(false)
    expect(options).toHaveLength(1)
    expect(options[0]).toMatchObject({
      value: '',
      label: 'Monitor principal (automático)',
      automatic: true,
      primary: false,
      unavailable: false
    })
  })

  it('marca o monitor primário com resolução e selo', () => {
    const { options, savedMissing } = monitorOptions([PRIMARY, SECONDARY], '2')

    expect(savedMissing).toBe(false)
    expect(options.map((option) => option.value)).toEqual(['', '1', '2'])
    expect(options[1].label).toContain('1920×1080')
    expect(options[1].label).toContain('(Principal)')
    expect(options[1].primary).toBe(true)
    expect(options[2].label).toContain('2560×1440')
    expect(options[2].label).not.toContain('(Principal)')
    expect(options[2].primary).toBe(false)
  })

  it('mantém o id salvo como "Indisponível" quando o monitor sumiu', () => {
    const { options, savedMissing } = monitorOptions([SECONDARY], '99')

    expect(savedMissing).toBe(true)
    const saved = options.find((option) => option.value === '99')
    expect(saved).toBeDefined()
    expect(saved?.unavailable).toBe(true)
    expect(saved?.label).toContain('Indisponível')
    // O automático continua disponível para o usuário voltar ao principal.
    expect(options[0].value).toBe('')
  })
})

describe('describeHudShortcut', () => {
  it('null vira "Desativado"', () => {
    expect(describeHudShortcut(null, 'xbox')).toBe('Desativado')
  })

  it('aceita todos os índices 0–15 com o rótulo do perfil', () => {
    for (let index = 0; index <= 15; index++) {
      expect(describeHudShortcut(index, 'xbox')).toBe(buttonLabel(index, 'xbox'))
    }
    expect(describeHudShortcut(11, 'xbox')).toBe('R3')
  })

  it('Guide/PS (16) e índices inválidos ficam desativados', () => {
    expect(describeHudShortcut(16, 'xbox')).toBe('Desativado')
    expect(describeHudShortcut(-1, 'xbox')).toBe('Desativado')
    expect(describeHudShortcut(1.5, 'xbox')).toBe('Desativado')
  })
})
