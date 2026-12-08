import { Notification } from 'electron'
import type { BrowserWindow } from 'electron'
import {
  avaliarSaudeAlertas,
  type SaudeAlertaTipo,
  type SaudeAmostra,
  type SaudeOpenPayload,
  type SaudeOpenSection
} from '../shared/saudeTendencia'
import { getSaudeAlertas, getSaudeHistory, setSaudeAlertasPrefs } from './store'
import { isAnyUninstallInProgress } from './uninstaller'
import { shouldSuppressHubNotification } from './focusMode'
import { logger } from './logger'

/**
 * Notificação nativa dos alertas de saúde (opt-in, default desligado).
 *
 * - Uma notificação AGREGADA por avaliação (vários tipos no mesmo corpo).
 * - Nunca durante desinstalação nem com modo foco ativo.
 * - Texto genérico pt-BR: sem nome de disco/PC/usuário/serial.
 * - Clique mostra/foca a janela e envia `saude:open` para o renderer.
 * - Falha de notificação é best-effort (nunca derruba o chamador).
 *
 * TODO(feature 9): a suspensão por jogo já é consultada pelo amostrador antes
 * de avaliar; se o gate de notificação ganhar estado compartilhado próprio,
 * consultar aqui também antes do `new Notification`.
 */

const LABEL_ALERTA: Record<SaudeAlertaTipo, string> = {
  'cpu-temp-alta': 'temperatura da CPU acima do limite',
  'gpu-temp-alta': 'temperatura da GPU acima do limite',
  'disco-desgaste-alto': 'desgaste alto em um disco',
  'disco-desgaste-critico': 'desgaste crítico em um disco',
  'disco-livre-baixo': 'pouco espaço livre em um volume'
}

export interface DeveNotificarSaudeInput {
  tipos: readonly SaudeAlertaTipo[]
  uninstallInProgress: boolean
  focusSuppressed: boolean
  supported: boolean
}

/** Gate puro antes do `new Notification` (testável sem Electron). */
export function deveNotificarSaude(input: DeveNotificarSaudeInput): boolean {
  return (
    input.tipos.length > 0 &&
    input.supported &&
    !input.uninstallInProgress &&
    !input.focusSuppressed
  )
}

/** Título/corpo agregados; nunca inclui nome de disco, PC, usuário ou serial. */
export function textoAlertaSaude(tipos: readonly SaudeAlertaTipo[]): {
  title: string
  body: string
} {
  const partes = tipos.map((tipo) => LABEL_ALERTA[tipo])
  return {
    title: 'Kolnd Hub — Saúde',
    body: `Atenção: ${partes.join('; ')}. Abra Meu PC → Saúde para ver os detalhes.`
  }
}

/** Qualquer alerta de disco leva à seção Discos; só CPU/GPU leva à Visão geral. */
export function secaoAlertaSaude(tipos: readonly SaudeAlertaTipo[]): SaudeOpenSection {
  return tipos.some((tipo) => tipo.startsWith('disco')) ? 'discos' : 'visao'
}

/** Janela mínima usada pelo clique (permite testar com um fake). */
export interface SaudeOpenWindow {
  show: () => void
  focus: () => void
  webContents: { send: (channel: string, payload: SaudeOpenPayload) => void }
}

/**
 * Ação do clique: mostra/foca a janela e pede ao renderer para abrir a seção.
 * Envio que falha (janela fechando) não pode derrubar o handler.
 */
export function abrirSaudeNoClique(
  tipos: readonly SaudeAlertaTipo[],
  win: SaudeOpenWindow | null
): void {
  if (!win) return
  win.show()
  win.focus()
  try {
    win.webContents.send('saude:open', { section: secaoAlertaSaude(tipos) })
  } catch {
    // Janela fechando entre o clique e o envio: nada a fazer.
  }
}

/**
 * Exibe a notificação agregada (se permitido). `getWindow` é injetado pelo
 * main para o clique conseguir focar a janela certa.
 */
export function mostrarAlertasSaude(
  tipos: readonly SaudeAlertaTipo[],
  getWindow?: () => BrowserWindow | null
): boolean {
  try {
    const supported = Notification.isSupported()
    if (
      !deveNotificarSaude({
        tipos,
        supported,
        uninstallInProgress: isAnyUninstallInProgress(),
        focusSuppressed: shouldSuppressHubNotification()
      })
    ) {
      return false
    }
    const { title, body } = textoAlertaSaude(tipos)
    const notification = new Notification({ title, body })
    notification.on('click', () => {
      abrirSaudeNoClique(tipos, getWindow?.() ?? null)
    })
    notification.show()
    // Só os tipos: nunca valores, nome de disco ou de PC.
    logger.info('saude', `notificação de saúde exibida (tipos=${tipos.join(',')})`)
    return true
  } catch (err) {
    logger.warn(
      'saude',
      `falha ao exibir notificação de saúde: ${err instanceof Error ? err.message : String(err)}`
    )
    return false
  }
}

export interface AvaliarAlertasAgoraDeps {
  getHistory?: () => SaudeAmostra[]
  getPrefs?: () => ReturnType<typeof getSaudeAlertas>
  savePrefs?: (prefs: ReturnType<typeof getSaudeAlertas>) => boolean
  notify?: (tipos: SaudeAlertaTipo[]) => void
  isUninstallInProgress?: () => boolean
  now?: () => number
  /** Janela máxima aceita para avaliar a amostra mais recente (60 min). */
  maxAgeMs?: number
}

/**
 * Avaliação imediata ao LIGAR os alertas: usa a amostra mais recente se ela for
 * recente (≤ 60 min), para o primeiro aviso não esperar os 30 min do timer.
 */
export function avaliarAlertasAgora(deps: AvaliarAlertasAgoraDeps = {}): boolean {
  const isUninstall = deps.isUninstallInProgress ?? isAnyUninstallInProgress
  if (isUninstall()) return false

  const getPrefs = deps.getPrefs ?? getSaudeAlertas
  const prefs = getPrefs()
  if (!prefs.habilitado) return false

  const getHistory = deps.getHistory ?? getSaudeHistory
  const recente = getHistory()[0]
  if (!recente) return false

  const now = deps.now ?? (() => Date.now())
  const at = now()
  const idade = at - Date.parse(recente.at)
  const maxAge = deps.maxAgeMs ?? 60 * 60_000
  if (!Number.isFinite(idade) || idade > maxAge || idade < -maxAge) return false

  const avaliacao = avaliarSaudeAlertas(recente, prefs, at)
  const save = deps.savePrefs ?? setSaudeAlertasPrefs
  // Persiste antes de notificar (mesma regra do amostrador).
  if (!save(avaliacao.prefs)) return false
  if (avaliacao.notificar.length === 0) return true
  const notify = deps.notify ?? (() => undefined)
  notify(avaliacao.notificar)
  logger.info('saude', `alertas de saúde (imediato): tipos=${avaliacao.notificar.join(',')}`)
  return true
}
