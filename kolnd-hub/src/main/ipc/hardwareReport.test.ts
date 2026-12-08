import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HardwareReportData, HardwareReportExportResult } from '../../shared/hardwareReport'

/**
 * Testes do handler `hardware-report:export`.
 *
 * `electron`, `fs/promises` e o coletor são simulados: o handler nunca toca o
 * hardware real. O caminho de escrita só pode vir do diálogo nativo; formato
 * inválido não abre diálogo e cancelamento não grava arquivo.
 */

const mocks = vi.hoisted(() => ({
  handler: null as
    null | ((event: unknown, payload: unknown) => Promise<HardwareReportExportResult>),
  showSaveDialog: vi.fn(),
  writeFile: vi.fn(),
  collect: vi.fn(),
  build: vi.fn(),
  info: vi.fn(),
  error: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (_channel: string, handler: typeof mocks.handler): void => {
      mocks.handler = handler
    }
  },
  dialog: { showSaveDialog: mocks.showSaveDialog }
}))
vi.mock('fs/promises', () => ({ writeFile: mocks.writeFile }))
vi.mock('../hardwareReport', () => ({
  buildHardwareReport: mocks.build,
  collectHardwareReportData: mocks.collect
}))
vi.mock('../logger', () => ({ logger: { info: mocks.info, error: mocks.error } }))

import { registerHardwareReportIpc } from './hardwareReport'

const ctx = {
  getMainWindow: () => null,
  processManager: null as never
}

beforeAll(() => {
  registerHardwareReportIpc(ctx)
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.collect.mockResolvedValue({} as HardwareReportData)
  mocks.build.mockReturnValue('conteudo ja sanitizado')
  mocks.writeFile.mockResolvedValue(undefined)
  mocks.showSaveDialog.mockResolvedValue({
    canceled: false,
    filePath: 'C:\\Saida\\relatorio.txt'
  })
})

async function invoke(payload: unknown): Promise<HardwareReportExportResult> {
  if (!mocks.handler) throw new Error('handler não registrado')
  return mocks.handler({}, payload)
}

describe('registerHardwareReportIpc', () => {
  it('registra o canal hardware-report:export', () => {
    expect(mocks.handler).not.toBeNull()
  })

  it('recusa formato inválido sem abrir o diálogo', async () => {
    const result = await invoke('pdf')

    expect(result).toEqual({ success: false, error: 'Formato de relatório inválido.' })
    expect(mocks.showSaveDialog).not.toHaveBeenCalled()
    expect(mocks.collect).not.toHaveBeenCalled()
    expect(mocks.writeFile).not.toHaveBeenCalled()
  })

  it('trata ausência de formato como TXT', async () => {
    await invoke(undefined)

    expect(mocks.showSaveDialog).toHaveBeenCalledTimes(1)
    const options = mocks.showSaveDialog.mock.calls[0][0] as Electron.SaveDialogOptions
    expect(options.defaultPath).toMatch(/^kolnd-hub-hardware-\d{4}-\d{2}-\d{2}\.txt$/)
    expect(options.filters).toEqual([{ name: 'Texto', extensions: ['txt'] }])
  })

  it('usa o filtro JSON quando o formato é json', async () => {
    mocks.showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: 'C:\\Saida\\relatorio.json'
    })
    await invoke('json')

    const options = mocks.showSaveDialog.mock.calls[0][0] as Electron.SaveDialogOptions
    expect(options.defaultPath).toMatch(/^kolnd-hub-hardware-\d{4}-\d{2}-\d{2}\.json$/)
    expect(options.filters).toEqual([{ name: 'JSON', extensions: ['json'] }])
    expect(mocks.build).toHaveBeenCalledWith('json', expect.any(Object))
  })

  it('cancelar não grava arquivo nem monta o relatório', async () => {
    mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined })

    const result = await invoke('txt')

    expect(result).toEqual({ success: false, canceled: true })
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.build).not.toHaveBeenCalled()
  })

  it('grava apenas no caminho devolvido pelo diálogo e retorna sucesso', async () => {
    const result = await invoke('txt')

    expect(result).toEqual({ success: true, path: 'C:\\Saida\\relatorio.txt' })
    expect(mocks.writeFile).toHaveBeenCalledTimes(1)
    expect(mocks.writeFile).toHaveBeenCalledWith(
      'C:\\Saida\\relatorio.txt',
      'conteudo ja sanitizado',
      'utf8'
    )
  })

  it('erro de escrita vira mensagem genérica sem vazar o caminho', async () => {
    mocks.writeFile.mockRejectedValue(new Error("EACCES: open 'C:\\Users\\Fulano\\x.txt'"))

    const result = await invoke('txt')

    expect(result).toEqual({
      success: false,
      error: 'Não foi possível exportar o relatório. Tente de novo.'
    })
    const logged = mocks.error.mock.calls.flat().join(' ')
    expect(logged).not.toContain('C:\\Users')
    expect(logged).not.toContain('Fulano')
  })

  it('nunca loga o caminho escolhido no sucesso', async () => {
    await invoke('txt')

    const logged = mocks.info.mock.calls.flat().join(' ')
    expect(logged).toContain('TXT')
    expect(logged).not.toContain('Saida')
    expect(logged).not.toContain('relatorio.txt')
  })
})
