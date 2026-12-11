import { app, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { normalizeTelemetryEvent, type TelemetryPreferences } from '../../shared/telemetry'
import { logger } from '../logger'
import { getTelemetryPreferences, setTelemetryPreferences } from '../store'
import { TelemetryClient } from './client'
import { TelemetryQueue } from './queue'
import { FileTelemetryQueueAdapter } from './storage'
import { registerTelemetryIpc } from './ipc'

const queue = new TelemetryQueue(new FileTelemetryQueueAdapter())
let client: TelemetryClient | null = null
let timer: NodeJS.Timeout | null = null

/**
 * Caminho do arquivo de defaults de telemetria (`kolnd-hub/configs.txt`).
 * Fonte apenas: não é versionado (gitignored) e nunca é lido pelo
 * renderer/preload. A chave de API nunca atravessa para o front-end.
 */
const CONFIG_FILE = resolve(__dirname, '../../configs.txt')

interface TelemetryFileDefaults {
  endpoint: string
  apiKey: string
}

/**
 * Lê os defaults de endpoint/apiKey do arquivo de configuração local.
 * Formato simples `chave=valor`; linhas em branco e comentários (#) são
 * ignorados. Retorna null quando o arquivo está ausente ou incompleto —
 * neste caso a telemetria começa desativada até o usuário configurar
 * manualmente pela UI.
 */
async function loadTelemetryDefaults(): Promise<TelemetryFileDefaults | null> {
  try {
    const raw = await readFile(CONFIG_FILE, 'utf8')
    const values: Record<string, string> = {}
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      const value = trimmed.slice(eq + 1).trim()
      if (key) values[key] = value
    }
    if (!values.endpoint || !values.apiKey) return null
    logger.info('telemetry', 'defaults de endpoint/apiKey carregados de configs.txt')
    return { endpoint: values.endpoint, apiKey: values.apiKey }
  } catch {
    logger.warn('telemetry', 'configs.txt não lido; endpoint/apiKey permanecem sem default')
    return null
  }
}

async function ensureInstallationId(): Promise<void> {
  const existing = getTelemetryPreferences()
  const defaults = await loadTelemetryDefaults()

  let changed = false
  let next: TelemetryPreferences = { ...existing }

  // 1. Sempre garantir installationId (gerar se não houver).
  if (!next.installationId) {
    next = { ...next, installationId: randomUUID() }
    changed = true
  }

  // 2. Sempre carregar defaults do configs.txt. Quando endpoint ou apiKey
  //    estiverem vazios no store, aplicar os defaults do arquivo mantendo
  //    o `enabled` atual (o usuário controla o toggle via IPC; normalize
  //    só libera enabled=true quando endpoint+apiKey+installationId estão
  //    preenchidos).
  if (defaults) {
    if (next.endpoint === '' && defaults.endpoint) {
      next = { ...next, endpoint: defaults.endpoint }
      changed = true
    }
    if (next.apiKey === '' && defaults.apiKey) {
      next = { ...next, apiKey: defaults.apiKey }
      changed = true
    }
  }

  // 3. Salvar apenas se algo mudou.
  if (changed) {
    setTelemetryPreferences(next)
    logger.info('telemetry', 'instalação registrada e defaults aplicados ao store')
  }
}

function flush(): void {
  const current = getTelemetryPreferences()
  if (!current.enabled || !client) return
  // Um lote por minuto: recuperação offline sem drenar o backlog em rajada.
  void queue
    .flush((items) => client?.sendEvents(items) ?? Promise.resolve(false), true)
    .catch(() => undefined)
    .then((sent: number | undefined) => {
      if (sent !== undefined && sent > 0) {
        logger.info('telemetry', `flush: ${sent} evento(s) enviado(s) ao endpoint remoto`)
      }
    })
}

export async function startTelemetry(getMainWindow: () => BrowserWindow | null): Promise<void> {
  try {
    await ensureInstallationId()
    client = new TelemetryClient(getTelemetryPreferences)
    registerTelemetryIpc(client, queue, getMainWindow)
    logger.info('telemetry', 'telemetria inicializada (client, IPC, timer de flush)')
    timer = setInterval(flush, 60_000)
    timer.unref()
    flush()
    app.on('before-quit', stopTelemetry)
  } catch {
    logger.warn('telemetry', 'inicialização opcional indisponível; Hub continuará offline')
  }
}

export function stopTelemetry(): void {
  if (timer) clearInterval(timer)
  timer = null
  client = null
}

export async function enqueueTelemetryEvent(value: unknown): Promise<void> {
  try {
    if (!getTelemetryPreferences().enabled) {
      logger.info('telemetry', 'enqueueTelemetryEvent ignorado: telemetria desabilitada')
      return
    }
    const event = normalizeTelemetryEvent(value)
    if (event) await queue.enqueue(event)
  } catch {
    // Falha de disco não pode impedir uma ação ou encerramento do Hub.
  }
}
