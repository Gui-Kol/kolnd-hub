import { describe, expect, it } from 'vitest'
import { buildStartAppsScript, parseStartAppsOutput, storeSignaturePaths } from './storeApps'

/**
 * Fixture copiada do formato real de `Get-StartApps` (ja convertido pelo script
 * para `{ name, aumid }`): pacotes da Store, caminhos, GUIDs e protocolos.
 */
const REAL_SAMPLE = JSON.stringify([
  {
    name: 'WhatsApp',
    aumid: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'
  },
  {
    name: 'Calculadora',
    aumid: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'
  },
  {
    name: 'Acesso por Voz',
    aumid: '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\voiceaccess.exe'
  },
  {
    name: 'Riot Client',
    aumid: 'C:\\Riot Games\\Riot Client\\RiotClientServices.exe'
  },
  {
    name: 'Steam',
    aumid: 'steam://rungameid/2406770'
  },
  {
    name: 'WinRAR',
    aumid: '{6D809377-6AF0-444B-8957-A3773F02200E}\\WinRAR\\Rar.txt'
  }
])

describe('apps da Microsoft Store', () => {
  it('monta um script fixo que usa Get-StartApps e JSON compacto', () => {
    const script = buildStartAppsScript()
    expect(script).toContain('Get-StartApps')
    expect(script).toContain('ConvertTo-Json')
    expect(script).toContain('-Compress')
  })

  it('extrai apenas AUMID de pacote e ignora caminhos, GUIDs e protocolos', () => {
    const apps = parseStartAppsOutput(REAL_SAMPLE)

    expect(apps).toEqual([
      { name: 'WhatsApp', kind: 'aumid', aumid: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
      {
        name: 'Calculadora',
        kind: 'aumid',
        aumid: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'
      }
    ])
  })

  it('aceita objeto unico, sem array', () => {
    const apps = parseStartAppsOutput(
      JSON.stringify({ name: 'WhatsApp', aumid: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' })
    )
    expect(apps).toHaveLength(1)
    expect(apps[0]?.name).toBe('WhatsApp')
  })

  it('JSON ausente, vazio ou quebrado devolve lista vazia sem lancar', () => {
    expect(parseStartAppsOutput('')).toEqual([])
    expect(parseStartAppsOutput('   ')).toEqual([])
    expect(parseStartAppsOutput('{nao e json')).toEqual([])
    expect(parseStartAppsOutput('null')).toEqual([])
  })

  it('descarta entradas sem nome, nome longo, sem aumid ou aumid longo', () => {
    const apps = parseStartAppsOutput(
      JSON.stringify([
        { name: '', aumid: 'Pacote_a!App' },
        { name: '   ', aumid: 'Pacote_b!App' },
        { name: 'x'.repeat(101), aumid: 'Pacote_c!App' },
        { name: 'SemAumid', aumid: '' },
        { name: 'AumidLongo', aumid: `${'a'.repeat(200)}!App` },
        { name: 'SemExclamacao', aumid: 'Pacote_sem_aumid' },
        { name: 'ComTravessia', aumid: 'Pacote..x!App' },
        { name: 'ComBarra', aumid: 'Pacote/sub!App' }
      ])
    )
    expect(apps).toEqual([])
  })

  it('deduplica por nome sem acento e sem caixa (a primeira entrada vale)', () => {
    const apps = parseStartAppsOutput(
      JSON.stringify([
        { name: 'Maquina', aumid: 'Pacote_a!App' },
        { name: 'máquina', aumid: 'Pacote_b!App' },
        { name: 'MÁQUINA', aumid: 'Pacote_c!App' },
        { name: 'Outro', aumid: 'Pacote_d!App' }
      ])
    )
    expect(apps).toEqual([
      { name: 'Maquina', kind: 'aumid', aumid: 'Pacote_a!App' },
      { name: 'Outro', kind: 'aumid', aumid: 'Pacote_d!App' }
    ])
  })

  it('apara espacos do nome e do aumid', () => {
    const apps = parseStartAppsOutput(
      JSON.stringify([
        { name: '  WhatsApp  ', aumid: '  5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App  ' }
      ])
    )
    expect(apps).toEqual([
      { name: 'WhatsApp', kind: 'aumid', aumid: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' }
    ])
  })

  it('ignora itens nulos ou que nao sao objeto', () => {
    expect(parseStartAppsOutput(JSON.stringify([null, 42, 'texto', []]))).toEqual([])
  })

  it('devolve o caminho de Packages quando LOCALAPPDATA existe', () => {
    expect(storeSignaturePaths('C:\\Users\\Teste\\AppData\\Local')).toEqual([
      'C:\\Users\\Teste\\AppData\\Local\\Packages'
    ])
  })

  it('sem LOCALAPPDATA nao devolve caminho de assinatura', () => {
    expect(storeSignaturePaths(undefined)).toEqual([])
    expect(storeSignaturePaths('')).toEqual([])
    expect(storeSignaturePaths('   ')).toEqual([])
  })
})
