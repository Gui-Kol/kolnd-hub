import { describe, expect, it } from 'vitest'
import { parseHubCliArgs } from './cliArgs'

describe('parseHubCliArgs', () => {
  it('sem flags não ativa nada', () => {
    expect(parseHubCliArgs(['kolnd-hub.exe'])).toEqual({ hidden: false, bigPicture: false })
  })

  it('só --hidden ativa hidden', () => {
    expect(parseHubCliArgs(['kolnd-hub.exe', '--hidden'])).toEqual({
      hidden: true,
      bigPicture: false
    })
  })

  it('só --bigpicture ativa bigPicture', () => {
    expect(parseHubCliArgs(['kolnd-hub.exe', '--bigpicture'])).toEqual({
      hidden: false,
      bigPicture: true
    })
  })

  it('as duas flags ativam as duas', () => {
    expect(parseHubCliArgs(['kolnd-hub.exe', '--hidden', '--bigpicture'])).toEqual({
      hidden: true,
      bigPicture: true
    })
  })

  it('flag repetida continua ativando uma única vez', () => {
    expect(
      parseHubCliArgs(['kolnd-hub.exe', '--hidden', '--hidden', '--bigpicture', '--bigpicture'])
    ).toEqual({ hidden: true, bigPicture: true })
  })

  it('comparação exata: --hidden=false e lixo não ativam nada', () => {
    expect(parseHubCliArgs(['kolnd-hub.exe', '--hidden=false', '--bigpicture=1', 'lixo'])).toEqual({
      hidden: false,
      bigPicture: false
    })
  })
})
