import { describe, expect, it } from 'vitest'
import {
  GAME_CACHE_TARGET_IDS,
  GAME_CACHE_TARGET_LABELS,
  aggregateGameCacheCleanTotals,
  isGameCacheTargetId,
  isPathInsideRoot,
  isSteamCacheAppId,
  normalizeGameCacheCleanRequest,
  toDisplayPath
} from './gameCaches'

describe('allowlist de caches de jogos', () => {
  it('expõe exatamente os cinco ids aprovados, com rótulo para cada um', () => {
    expect(GAME_CACHE_TARGET_IDS).toEqual([
      'd3d',
      'nvidia-dx',
      'nvidia-gl',
      'amd-dx',
      'steam-shadercache'
    ])
    for (const id of GAME_CACHE_TARGET_IDS) {
      expect(GAME_CACHE_TARGET_LABELS[id]).toBeTruthy()
    }
  })

  it('aceita somente ids da allowlist', () => {
    expect(isGameCacheTargetId('d3d')).toBe(true)
    expect(isGameCacheTargetId('steam-shadercache')).toBe(true)
    expect(isGameCacheTargetId('d3d2')).toBe(false)
    expect(isGameCacheTargetId('C:\\Windows\\Temp')).toBe(false)
    expect(isGameCacheTargetId(null)).toBe(false)
    expect(isGameCacheTargetId({ id: 'd3d' })).toBe(false)
  })
})

describe('normalizeGameCacheCleanRequest', () => {
  it('aceita { alvos } com ids válidos e deduplica mantendo a ordem', () => {
    expect(normalizeGameCacheCleanRequest({ alvos: ['d3d', 'nvidia-dx', 'd3d'] })).toEqual({
      ok: true,
      alvos: ['d3d', 'nvidia-dx']
    })
  })

  it('recusa lista vazia, acima de cinco itens e tipos errados', () => {
    expect(normalizeGameCacheCleanRequest({ alvos: [] }).ok).toBe(false)
    expect(
      normalizeGameCacheCleanRequest({
        alvos: ['d3d', 'nvidia-dx', 'nvidia-gl', 'amd-dx', 'steam-shadercache', 'd3d']
      }).ok
    ).toBe(false)
    expect(normalizeGameCacheCleanRequest({ alvos: 'd3d' }).ok).toBe(false)
    expect(normalizeGameCacheCleanRequest({ alvos: [1, 'd3d'] }).ok).toBe(false)
    expect(normalizeGameCacheCleanRequest(['d3d']).ok).toBe(false)
    expect(normalizeGameCacheCleanRequest(null).ok).toBe(false)
  })

  it('recusa chave extra e id desconhecido sem ecoar o valor recebido', () => {
    const injectedPath = 'C:\\Users\\alguem\\AppData\\Local\\D3DSCache'
    const extraKey = normalizeGameCacheCleanRequest({ alvos: ['d3d'], caminho: injectedPath })
    expect(extraKey.ok).toBe(false)
    if (!extraKey.ok) expect(extraKey.error).not.toContain('alguem')

    const unknown = normalizeGameCacheCleanRequest({ alvos: [injectedPath] })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.error).not.toContain('C:\\Users')
      expect(unknown.error).not.toContain('D3DSCache')
    }
  })
})

describe('isPathInsideRoot', () => {
  it('aceita filho real e rejeita a própria raiz', () => {
    expect(isPathInsideRoot('C:\\foo\\bar', 'C:\\foo')).toBe(true)
    expect(isPathInsideRoot('C:\\foo', 'C:\\foo')).toBe(false)
  })

  it('rejeita irmão com prefixo parecido e segmentos . ou ..', () => {
    expect(isPathInsideRoot('C:\\foo2\\bar', 'C:\\foo')).toBe(false)
    expect(isPathInsideRoot('C:\\foo\\..\\Windows', 'C:\\foo')).toBe(false)
    expect(isPathInsideRoot('C:\\foo\\.\\bar', 'C:\\foo')).toBe(false)
  })

  it('normaliza caixa e separador no padrão Windows', () => {
    expect(isPathInsideRoot('c:/foo/BAR', 'C:\\Foo')).toBe(true)
  })

  it('não aceita caminhos relativos ou vazios', () => {
    expect(isPathInsideRoot('foo\\bar', 'foo')).toBe(false)
    expect(isPathInsideRoot('', 'C:\\foo')).toBe(false)
  })
})

describe('isSteamCacheAppId', () => {
  it('aceita somente inteiros positivos de até dez dígitos', () => {
    expect(isSteamCacheAppId('440')).toBe(true)
    expect(isSteamCacheAppId('9999999999')).toBe(true)
    expect(isSteamCacheAppId('001')).toBe(true)
  })

  it('recusa nomes especiais, zero, negativos, frações e longos demais', () => {
    expect(isSteamCacheAppId('abc')).toBe(false)
    expect(isSteamCacheAppId('0')).toBe(false)
    expect(isSteamCacheAppId('-1')).toBe(false)
    expect(isSteamCacheAppId('1/2')).toBe(false)
    expect(isSteamCacheAppId('..')).toBe(false)
    expect(isSteamCacheAppId('12345678901')).toBe(false)
  })
})

describe('toDisplayPath', () => {
  const localAppData = 'C:\\Users\\Tiffo\\AppData\\Local'
  const userProfile = 'C:\\Users\\Tiffo'

  it('troca %LOCALAPPDATA% e %USERPROFILE% por marcadores', () => {
    expect(toDisplayPath(`${localAppData}\\NVIDIA\\DXCache`, { localAppData, userProfile })).toBe(
      '%LOCALAPPDATA%\\NVIDIA\\DXCache'
    )
    expect(toDisplayPath('C:\\Users\\Tiffo\\SteamLibrary', { localAppData, userProfile })).toBe(
      '%USERPROFILE%\\SteamLibrary'
    )
  })

  it('prefere %LOCALAPPDATA% quando o caminho está sob o perfil', () => {
    expect(toDisplayPath(localAppData, { localAppData, userProfile })).toBe('%LOCALAPPDATA%')
    expect(toDisplayPath(`${userProfile}\\Documents`, { localAppData, userProfile })).toBe(
      '%USERPROFILE%\\Documents'
    )
  })

  it('não altera caminhos fora dos prefixos conhecidos', () => {
    expect(toDisplayPath('D:\\SteamLibrary\\steamapps', { localAppData, userProfile })).toBe(
      'D:\\SteamLibrary\\steamapps'
    )
    expect(toDisplayPath('C:\\qualquer', {})).toBe('C:\\qualquer')
  })
})

describe('aggregateGameCacheCleanTotals', () => {
  it('soma bytes, arquivos, pulados e erros de todos os alvos', () => {
    expect(
      aggregateGameCacheCleanTotals([
        { id: 'd3d', label: 'D3D', bytes: 10, arquivos: 2, pulados: 1, erros: 0 },
        { id: 'amd-dx', label: 'AMD', bytes: 5, arquivos: 1, pulados: 0, erros: 1 }
      ])
    ).toEqual({ bytes: 15, arquivos: 3, pulados: 1, erros: 1 })
  })
})
