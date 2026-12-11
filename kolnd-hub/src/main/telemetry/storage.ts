import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { TelemetryQueueAdapter } from './queue'
import type { TelemetryQueuedEvent } from '../../shared/telemetry'

const QUEUE_FILE = 'telemetry-queue.json'

/** Fila isolada do config store; nome fixo e diretório derivado pelo main, nunca pelo renderer. */
export class FileTelemetryQueueAdapter implements TelemetryQueueAdapter {
  async read(): Promise<unknown> {
    try {
      const raw = await readFile(join(app.getPath('userData'), QUEUE_FILE), 'utf8')
      if (raw.length > 600_000) return []
      return JSON.parse(raw) as unknown
    } catch {
      return []
    }
  }

  async write(items: TelemetryQueuedEvent[]): Promise<void> {
    const dir = app.getPath('userData')
    await mkdir(dir, { recursive: true })
    const data = JSON.stringify(items)
    if (data.length > 600_000) throw new Error('Fila telemétrica excedeu limite')
    const tempPath = join(dir, `${QUEUE_FILE}.tmp`)
    await writeFile(tempPath, data, { encoding: 'utf8', mode: 0o600 })
    await rename(tempPath, join(dir, QUEUE_FILE))
  }
}
