import { dialog, ipcMain } from 'electron'
import { writeFile } from 'fs/promises'
import { logger } from '../logger'
import { buildHardwareReport, collectHardwareReportData } from '../hardwareReport'
import {
  hardwareReportFileName,
  normalizeHardwareReportFormat,
  type HardwareReportExportResult
} from '../../shared/hardwareReport'
import type { IpcContext } from './lifecycle'

/**
 * Exportação do relatório de hardware (Configurações → Diagnóstico).
 *
 * O renderer envia no máximo `'txt' | 'json'` (ou nada = TXT). O caminho vem
 * SEMPRE do diálogo nativo — nunca do renderer. Cancelar não cria arquivo.
 * A escrita é assíncrona (`fs/promises`) e o log nunca inclui o caminho ou o
 * conteúdo, que podem conter dados pessoais.
 */
export function registerHardwareReportIpc(ctx: IpcContext): void {
  ipcMain.handle(
    'hardware-report:export',
    async (_event, payload: unknown): Promise<HardwareReportExportResult> => {
      const format = normalizeHardwareReportFormat(payload)
      if (format === null) {
        return { success: false, error: 'Formato de relatório inválido.' }
      }

      try {
        const options: Electron.SaveDialogOptions = {
          title: 'Exportar relatório de hardware do Kolnd Hub',
          defaultPath: hardwareReportFileName(new Date(), format),
          filters:
            format === 'json'
              ? [{ name: 'JSON', extensions: ['json'] }]
              : [{ name: 'Texto', extensions: ['txt'] }]
        }
        const win = ctx.getMainWindow()
        const { canceled, filePath } = win
          ? await dialog.showSaveDialog(win, options)
          : await dialog.showSaveDialog(options)
        if (canceled || !filePath) return { success: false, canceled: true }

        const content = buildHardwareReport(format, await collectHardwareReportData())
        await writeFile(filePath, content, 'utf8')
        logger.info('hardwareReport', `Relatório de hardware exportado (${format.toUpperCase()})`)
        return { success: true, path: filePath }
      } catch {
        // Sem `err.message`: erros de fs podem carregar o caminho escolhido.
        logger.error('hardwareReport', 'Falha ao exportar relatório de hardware')
        return {
          success: false,
          error: 'Não foi possível exportar o relatório. Tente de novo.'
        }
      }
    }
  )
}
