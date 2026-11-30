import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  previewExeIcon: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => 'C:\\fake\\userdata' } }))
vi.mock('./games', () => ({ previewExeIcon: mocks.previewExeIcon }))

import { previewAppIcon } from './appIcon'
import { setBaseDir } from './processManager'

const DATA_URL = 'data:image/png;base64,AAAA'

beforeEach(() => {
  vi.clearAllMocks()
  setBaseDir('C:\\hub')
  mocks.previewExeIcon.mockResolvedValue({ success: true, dataUrl: DATA_URL })
})

describe('previewAppIcon — validação dos argumentos', () => {
  it('comando de tipo errado/vazio/longo demais é recusado', async () => {
    expect(await previewAppIcon(null)).toEqual({
      success: false,
      error: 'Comando inválido para extrair o ícone.'
    })
    expect(await previewAppIcon('   ')).toEqual({
      success: false,
      error: 'Comando vazio ou longo demais.'
    })
    expect(await previewAppIcon('x'.repeat(4097))).toEqual({
      success: false,
      error: 'Comando vazio ou longo demais.'
    })
    expect(mocks.previewExeIcon).not.toHaveBeenCalled()
  })

  it('cwd de tipo errado ou longo demais é recusado', async () => {
    expect(await previewAppIcon('app.exe', 42)).toEqual({
      success: false,
      error: 'Diretório de trabalho inválido.'
    })
    expect(await previewAppIcon('app.exe', 'x'.repeat(1025))).toEqual({
      success: false,
      error: 'Diretório de trabalho inválido.'
    })
    expect(mocks.previewExeIcon).not.toHaveBeenCalled()
  })

  it('comando sem executável .exe não toca no pipeline de ícones', async () => {
    expect(await previewAppIcon('C:\\Apps\\app.bat')).toEqual({
      success: false,
      error: 'O comando não aponta para um arquivo .exe.'
    })
    expect(await previewAppIcon('"C:\\Program Files\\App\\app.exe" --flag')).toMatchObject({
      success: true
    })
    expect(mocks.previewExeIcon).toHaveBeenCalledWith('C:\\Program Files\\App\\app.exe')
  })
})

describe('previewAppIcon — resolução de caminho', () => {
  it('comando relativo resolve contra o cwd (caso do Absolem)', async () => {
    await previewAppIcon('Absolem.exe', 'resources\\programs\\Absolem')
    expect(mocks.previewExeIcon).toHaveBeenCalledWith(
      join('C:\\hub', 'resources', 'programs', 'Absolem', 'Absolem.exe')
    )
  })

  it('sem cwd resolve contra a base do Hub', async () => {
    await previewAppIcon('run.exe')
    expect(mocks.previewExeIcon).toHaveBeenCalledWith(join('C:\\hub', 'run.exe'))
  })

  it('expande %VAR% e mantém caminho absoluto (caso do Kloud Games)', async () => {
    process.env.KOLND_TEST_APP_DIR = 'C:\\Program Files\\KLOUD_GAMES'
    try {
      await previewAppIcon('"%KOLND_TEST_APP_DIR%\\KLOUD_GAMES.exe"')
    } finally {
      delete process.env.KOLND_TEST_APP_DIR
    }
    expect(mocks.previewExeIcon).toHaveBeenCalledWith(
      'C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe'
    )
  })

  it('repassa o resultado/erro do pipeline da Biblioteca', async () => {
    mocks.previewExeIcon.mockResolvedValueOnce({
      success: false,
      error: 'Executável não encontrado: C:\\hub\\run.exe'
    })
    expect(await previewAppIcon('run.exe')).toEqual({
      success: false,
      error: 'Executável não encontrado: C:\\hub\\run.exe'
    })
  })
})
