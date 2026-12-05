import { ipcMain } from 'electron'
import {
  clearSaudeHistory,
  getSaudeAlertas,
  getSaudeHistory,
  setSaudeAlertasHabilitado
} from '../store'
import { avaliarAlertasAgora } from '../saudeAlerts'

/**
 * Canais IPC da "Tendência e alertas de saúde".
 *
 * Leitura/limpeza não aceitam argumentos; `set-alertas` aceita EXATAMENTE um
 * booleano. Qualquer argumento extra/inválido é recusado antes de tocar no
 * store (o renderer pode estar comprometido).
 */
function assertNoArguments(args: unknown[]): void {
  if (args.length > 0) throw new Error('Requisição inválida: argumentos demais.')
}

export function registerSaudeTendenciaIpc(): void {
  ipcMain.handle('saude-tendencia:get-history', (_event, ...args: unknown[]) => {
    assertNoArguments(args)
    return getSaudeHistory()
  })

  ipcMain.handle('saude-tendencia:clear-history', (_event, ...args: unknown[]) => {
    assertNoArguments(args)
    return { success: clearSaudeHistory() }
  })

  ipcMain.handle('saude-tendencia:get-alertas', (_event, ...args: unknown[]) => {
    assertNoArguments(args)
    return getSaudeAlertas()
  })

  ipcMain.handle('saude-tendencia:set-alertas', (_event, value: unknown, ...args: unknown[]) => {
    assertNoArguments(args)
    if (typeof value !== 'boolean') {
      throw new Error('Requisição inválida: use true ou false para os alertas de saúde.')
    }
    const result = setSaudeAlertasHabilitado(value)
    // Ao ligar, avalia já a amostra mais recente (se recente) para o primeiro
    // aviso não esperar o próximo tick de 30 min.
    if (result.success && value) {
      try {
        avaliarAlertasAgora()
      } catch {
        // Avaliação imediata é best-effort: o timer cobre o próximo ciclo.
      }
    }
    return result
  })
}
