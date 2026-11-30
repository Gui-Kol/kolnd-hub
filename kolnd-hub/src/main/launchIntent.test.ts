import { describe, expect, it } from 'vitest'
import { parseLaunchIntent } from './launchIntent'

const EXE = 'C:\\Program Files\\Kolnd Hub\\Kolnd Hub.exe'

describe('parseLaunchIntent', () => {
  it('reconhece a URL do Big Picture', () => {
    expect(parseLaunchIntent([EXE, 'kolnd-hub://big-picture'])).toBe('big-picture')
    expect(parseLaunchIntent(['kolnd-hub://big-picture/'])).toBe('big-picture')
  })

  it('é case-insensitive no esquema e no host', () => {
    expect(parseLaunchIntent(['KOLND-HUB://BIG-PICTURE'])).toBe('big-picture')
    expect(parseLaunchIntent([EXE, 'Kolnd-Hub://Big-Picture/'])).toBe('big-picture')
  })

  it('reconhece o alias --big-picture', () => {
    expect(parseLaunchIntent([EXE, '--big-picture'])).toBe('big-picture')
    expect(parseLaunchIntent(['--hidden', '--big-picture'])).toBe('big-picture')
  })

  it('devolve null sem intenção', () => {
    expect(parseLaunchIntent([])).toBeNull()
    expect(parseLaunchIntent([EXE])).toBeNull()
    expect(parseLaunchIntent([EXE, '--hidden'])).toBeNull()
  })

  it('rejeita URLs com host, caminho, query ou credenciais diferentes', () => {
    const invalids = [
      'kolnd-hub://',
      'kolnd-hub://outro',
      'kolnd-hub://big-picture/extra',
      'kolnd-hub://big-picture//',
      'kolnd-hub://big-picture?x=1',
      'kolnd-hub://big-picture#x',
      'kolnd-hub://user@big-picture',
      'kolnd-hub://user:senha@big-picture',
      'kolnd-hub://big-picture:8080',
      'outro://big-picture',
      'https://big-picture',
      'kolnd-hub:big-picture',
      'kolnd-hub:/big-picture'
    ]
    for (const value of invalids) {
      expect(parseLaunchIntent([value])).toBeNull()
    }
  })

  it('não aceita variações de caixa no alias de linha de comando', () => {
    expect(parseLaunchIntent(['--BIG-PICTURE'])).toBeNull()
    expect(parseLaunchIntent(['--Big-Picture'])).toBeNull()
    expect(parseLaunchIntent(['big-picture'])).toBeNull()
  })
})
