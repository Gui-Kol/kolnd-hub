import { app, clipboard, dialog, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import {
  access,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  statfs,
  unlink,
  writeFile
} from 'fs/promises'
import { connect } from 'net'
import * as os from 'os'
import { join } from 'path'
import type { ActionToolsEnv } from './tools'
import type { AuditContext, AuditEvent, ToolCallResult } from '../gemini/tools/router'
import { createLoggerAudit, routeToolCall } from '../gemini/tools/router'
import { createToolRegistry, type ToolRegistry } from '../gemini/tools/registry'
import {
  createDialogConfirmation,
  type ConfirmationDialogOptions
} from '../gemini/tools/confirmation'
import { createInternalTools, type ToolHandler } from '../gemini/tools/internal'
import { createHubKnowledgeTool } from '../knowledge/hubTool'
import { createAbsolemKnowledgeTool } from '../knowledge/absolemKnowledge'
import { createHubControlClient } from '../hubControl/client'
import type { GeminiFunctionCall } from '../gemini/transport'
import type { IpcContext } from '../ipc/lifecycle'
import { logger, redactForLevel } from '../logger'
import { registerShutdownHook } from '../shutdown'
import { getStoreSnapshot, setRoutines, setStoreValue } from '../store'
import { parseAllowedExternalUrl } from '../../shared/search'
import {
  createActionAuditWriter,
  createActionLimiter,
  createActionPermissionGate,
  hashActionArgs,
  sanitizeSafeArgs,
  setPaused,
  type PermissionStoreLike
} from '../audit/actions'
import {
  createRoutineScheduler,
  type RoutineAuditEvent,
  type RoutineScheduler
} from '../routines/scheduler'
import {
  createAppCatalog,
  OPEN_APP_VERIFY_TIMEOUT_MS,
  type CatalogApp,
  type ShortcutResolution
} from './appCatalog'
import { batchShortcutPaths, buildShortcutResolveScript, encodePowerShell } from './shortcutResolve'
import { buildStartAppsScript, parseStartAppsOutput, storeSignaturePaths } from './storeApps'
import { resolveOpenFolderTarget, searchAppNames } from './appTools'
import { createWindowTools } from './windowTools'
import {
  readClipboard as readClipboardText,
  writeClipboard as writeClipboardText
} from './clipboardTools'
import { createMediaControl } from './mediaTools'
import { closeProcess, listProcesses, parseTasklistCsv } from './processes'
import { searchFiles, defaultSearchRoots } from './search'
import { readTextFile } from './readFile'
import { listDirectory as listDirectoryEntries, writeTextFile } from './fileTools'
import { applyFileOps, planFileOps, undoFileOp } from './fileOps'
import { createSystemActions } from './system'
import { createUiAutomation } from './uia'
import {
  getHubStatus,
  hubPaths as resolveHubPaths,
  readHubConfigSummary,
  readHubLogTail
} from './hubDiagnostics'
import { getSystemInfo } from './systemInfo'
import { diagnoseNetwork } from './networkDiagnostics'
import { resolveHubVersion } from '../../shared/version'
import { createActionToolEntries, registerActionTools } from './tools'
import { createRoutineTools } from './routineTools'
import { createMemoryTools } from './memoryTools'
import { registerPauseShortcut, unregisterPauseShortcut } from './shortcut'
import { resolveYoutubeVideo, youtubeSearchQueryFromUrl } from '../youtube/search'

/**
 * Composição de produção das ações (task 08, T10).
 *
 * Só este arquivo liga as implementações ao Electron: `execFile`/`spawn` com
 * `shell:false`, `dialog`, `shell.trashItem`, store, logger e o balão da
 * bandeja. Os testes montam cada módulo com fakes e nunca chegam aqui.
 */

interface CommandResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

const MAX_EXEC_BUFFER = 2 * 1024 * 1024
/** Só o basename `.exe` do alvo entra no filtro do `tasklist`; nunca texto livre. */
const TASKLIST_IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]*\.exe$/i
const MAX_TASKLIST_IMAGE_LENGTH = 120

function runCommand(file: string, args: string[], timeoutMs = 30_000): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: MAX_EXEC_BUFFER,
        shell: false
      },
      (err, stdout, stderr) => {
        const error = err as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null
        const code =
          err === null
            ? 0
            : typeof error?.code === 'number'
              ? error.code
              : typeof error?.code === 'string'
                ? Number.parseInt(error.code, 10) || 1
                : 1
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: error?.killed === true
        })
      }
    )
  })
}

async function readPrefix(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** Lê no máximo `maxBytes` do fim do arquivo (tail real, sem carregar tudo). */
async function readSuffix(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    const length = Math.min(Math.max(0, info.size), maxBytes)
    const position = Math.max(0, info.size - length)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, position)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** GPU best-effort: script fixo, sem texto do modelo; erro vira lista vazia. */
async function listVideoControllers(): Promise<string[]> {
  const result = await runCommand(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'
    ],
    10_000
  )
  if (result.code !== 0) return []
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 5)
}

/** TCP connect com timeout curto; qualquer erro é "porta fechada". */
function tcpConnect(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

/** `ping.exe` com o alvo já validado como argumento separado. */
async function pingHost(host: string, timeoutMs: number): Promise<boolean> {
  const result = await runCommand(
    'ping.exe',
    ['-n', '1', '-w', String(timeoutMs), host],
    timeoutMs + 2_000
  )
  return result.code === 0 && !result.timedOut
}

function systemDiskRoots(): string[] {
  const drive = (process.env.SystemDrive ?? '').trim()
  return /^[A-Za-z]:$/.test(drive) ? [`${drive}\\`] : ['C:\\']
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** Normaliza a saída JSON do resolver: objeto único ou array. */
function parseResolvedShortcuts(stdout: string): ShortcutResolution[] {
  if (!stdout.trim()) return []
  try {
    const parsed: unknown = JSON.parse(stdout)
    const items = Array.isArray(parsed) ? parsed : [parsed]
    return items.filter(
      (item): item is ShortcutResolution =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).path === 'string' &&
        typeof (item as Record<string, unknown>).target === 'string'
    )
  } catch {
    return []
  }
}

export interface ActionsRuntime {
  registry: ToolRegistry
  handlers: Map<string, ToolHandler>
  scheduler: RoutineScheduler
  route: (call: GeminiFunctionCall) => Promise<ToolCallResult>
  setNotifier: (notify: (message: string) => void) => void
}

let runtime: ActionsRuntime | null = null

function startMenuDirs(): string[] {
  const dirs: string[] = []
  if (process.env.ProgramData) {
    dirs.push(join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
  }
  if (process.env.APPDATA) {
    dirs.push(join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
  }
  return dirs
}

/**
 * Apps conhecidos do Windows (task 29): o Menu Iniciar desta máquina não tem
 * atalho para o Bloco de Notas e `Get-StartApps` também não o lista. O catálogo
 * mescla estes nomes fixos e abre por `spawn`, sem verificar PID (o processo
 * pode delegar a outra instância e sair).
 */
export function knownWindowsApps(): CatalogApp[] {
  const root = process.env.SystemRoot?.trim() || 'C:\\Windows'
  const notepad = join(root, 'System32', 'notepad.exe')
  return [
    { name: 'Bloco de Notas', kind: 'known', target: notepad },
    { name: 'Notepad', kind: 'known', target: notepad },
    { name: 'Calculadora', kind: 'known', target: 'calc.exe' },
    { name: 'Paint', kind: 'known', target: 'mspaint.exe' }
  ]
}

function userPath(name: 'documents' | 'desktop' | 'downloads' | 'home'): string {
  try {
    return app.getPath(name)
  } catch {
    return ''
  }
}

export function createActionsRuntime(ctx: IpcContext): ActionsRuntime {
  const userData = app.getPath('userData')
  const roots = defaultSearchRoots({
    documents: userPath('documents'),
    desktop: userPath('desktop'),
    downloads: userPath('downloads')
  }).filter(Boolean)
  const auditDir = join(userData, 'audit')
  const auditWriter = createActionAuditWriter({ dir: auditDir })
  const limiter = createActionLimiter({ now: () => Date.now() })
  const hub = resolveHubPaths(app.getPath('appData'))

  const permissionStore: PermissionStoreLike = {
    read: () => getStoreSnapshot().permissions,
    write: (next) => setStoreValue('permissions', next)
  }
  const getPermission = createActionPermissionGate(permissionStore)

  let notifier: (message: string) => void = (message) => logger.info('actions', message)

  const catalog = createAppCatalog({
    cachePath: join(userData, 'app-catalog.json'),
    startMenuDirs: startMenuDirs(),
    knownApps: knownWindowsApps(),
    // Apps da Store (MSIX/UWP) que não têm `.lnk` no Menu Iniciar (ex.: WhatsApp).
    // Script fixo via `-EncodedCommand`: nada de texto do modelo em comando.
    listStoreApps: async () => {
      const result = await runCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encodePowerShell(buildStartAppsScript())
        ],
        30_000
      )
      if (result.code !== 0) return []
      return parseStartAppsOutput(result.stdout)
    },
    signaturePaths: storeSignaturePaths(process.env.LOCALAPPDATA),
    fs: { readdir, stat, readFile, writeFile, mkdir },
    resolveShortcuts: async (paths) => {
      // `-EncodedCommand` (base64 UTF-16LE) com os caminhos embutidos no script:
      // com `-Command` os paths não chegavam a `$args` e o catálogo ficava vazio.
      // O catálogo real tem >100 atalhos e a linha de comando do Windows tem
      // limite de 32k caracteres: divide em lotes que cabem no limite.
      const resolved: ShortcutResolution[] = []
      for (const batch of batchShortcutPaths(paths)) {
        const script = buildShortcutResolveScript(batch)
        const result = await runCommand('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encodePowerShell(script)
        ])
        resolved.push(...parseResolvedShortcuts(result.stdout))
      }
      return resolved
    },
    spawn: (file, args, options) => spawn(file, args, options),
    verifyTimeoutMs: OPEN_APP_VERIFY_TIMEOUT_MS,
    findRunning: async (imageName) => {
      const image = typeof imageName === 'string' ? imageName.trim() : ''
      if (!image || image.length > MAX_TASKLIST_IMAGE_LENGTH) return false
      if (!TASKLIST_IMAGE_NAME.test(image)) return false
      const result = await runCommand(
        'tasklist.exe',
        ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'],
        15_000
      )
      if (result.code !== 0) return false
      const expected = image.toLowerCase()
      return parseTasklistCsv(result.stdout).some(
        (process) => process.name.toLowerCase() === expected
      )
    },
    isProcessAlive: async (pid) => {
      const result = await runCommand(
        'tasklist.exe',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        15_000
      )
      if (result.code !== 0) return false
      return parseTasklistCsv(result.stdout).some((process) => process.pid === pid)
    }
  })

  const processes = {
    list: () => listProcesses({ run: runCommand }),
    close: (pid: number, force: boolean) =>
      closeProcess({ run: runCommand, wait: (ms) => new Promise((r) => setTimeout(r, ms)) }, pid, {
        force
      })
  }

  const system = createSystemActions({
    run: runCommand,
    getPermission: () => getPermission('system.power'),
    notify: (message) => notifier(message)
  })

  const uia = createUiAutomation({
    runScript: async (script, args, timeoutMs) => {
      const result = await runCommand(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script, ...args],
        timeoutMs + 2_000
      )
      return { stdout: result.stdout, timedOut: result.timedOut }
    },
    getPermission: () => getPermission('uia.control')
  })

  const windowTools = createWindowTools({ run: runCommand })
  const mediaControl = createMediaControl({ run: runCommand })

  /**
   * Confirmação sempre visível (task 29): o overlay é sempre-no-topo e não
   * focável, então nunca serve de pai. Usa a janela principal quando ela está
   * visível (não minimizada); caso contrário abre sem pai. Enquanto o diálogo
   * está aberto, o overlay desce um nível para não cobri-lo, e o
   * `screen-saver` é reaplicado ao final.
   */
  const dialogOptions = async (
    options: ConfirmationDialogOptions
  ): Promise<{ response: number }> => {
    const overlay = ctx.getOverlayWindow()
    const overlayReady = Boolean(overlay && !overlay.isDestroyed())
    if (overlayReady && overlay) {
      try {
        overlay.setAlwaysOnTop(false)
      } catch {
        // Janela fechando entre a checagem e a chamada.
      }
    }
    try {
      const main = ctx.getMainWindow()
      if (main && !main.isDestroyed() && main.isVisible() && !main.isMinimized()) {
        return await dialog.showMessageBox(main, options)
      }
      return await dialog.showMessageBox(options)
    } finally {
      if (overlayReady && overlay) {
        try {
          overlay.setAlwaysOnTop(true, 'screen-saver')
        } catch {
          // Janela fechando: não há o que restaurar.
        }
      }
    }
  }
  const confirm = createDialogConfirmation(
    { showMessageBox: (_window, options) => dialogOptions(options) },
    () => ctx.getMainWindow()
  )

  /**
   * Resolve a busca e abre somente o vídeo (`watch?v=...`). Reutilizado pelo
   * `open_url` quando o modelo ainda passa uma URL de resultados do YouTube.
   */
  const openYoutubeQuery = async (
    query: string
  ): Promise<{ url: string; title: string; videoId: string }> => {
    // A busca é resolvida antes de abrir: o usuário vai direto ao vídeo e
    // nunca à página de resultados. Sem resultado, o erro sobe para o modelo.
    const video = await resolveYoutubeVideo(query)
    const allowed = parseAllowedExternalUrl(video.url)
    if (!allowed || !/^https:\/\/www\.youtube\.com\/watch\?v=/.test(allowed)) {
      throw new Error('O YouTube devolveu um link de vídeo inválido.')
    }
    await shell.openExternal(allowed)
    const shortTitle = video.title.length > 80 ? `${video.title.slice(0, 77)}...` : video.title
    logger.info('actions', `YouTube: ${video.videoId} "${shortTitle}"`)
    return { url: allowed, title: video.title, videoId: video.videoId }
  }

  const env: ActionToolsEnv = {
    catalog,
    searchApps: async (query) => searchAppNames(await catalog.listNames(), query),
    openFolder: async (path) => {
      const target = await resolveOpenFolderTarget({ fs: { realpath, lstat }, roots }, { path })
      if (target.kind === 'file') {
        shell.showItemInFolder(target.path)
      } else {
        const error = await shell.openPath(target.path)
        if (error) throw new Error(error)
      }
      return target
    },
    processes,
    hubStatus: () =>
      getHubStatus({
        hubVersion: resolveHubVersion(process.env, app.getVersion()),
        paths: hub,
        fs: { exists },
        listProcesses: processes.list
      }),
    readHubLogs: (input) =>
      readHubLogTail(
        {
          fs: { exists, stat, readTail: readSuffix },
          redact: (line) => redactForLevel('info', line)
        },
        hub,
        input
      ),
    readHubConfig: () =>
      readHubConfigSummary({ fs: { exists, readText: (path) => readFile(path, 'utf8') } }, hub),
    hubControl: (() => {
      const client = createHubControlClient({ logger })
      return {
        available: client.isAvailable,
        execute: (action: Parameters<typeof client.request>[0], params?: Record<string, unknown>) =>
          client.request(action, params)
      }
    })(),
    getSystemInfo: () =>
      getSystemInfo({
        platform: process.platform,
        release: os.release(),
        arch: process.arch,
        hostname: os.hostname(),
        cpus: () => os.cpus(),
        totalmem: () => os.totalmem(),
        freemem: () => os.freemem(),
        uptime: () => os.uptime(),
        ...(typeof statfs === 'function'
          ? {
              statfs: async (path: string) => {
                const stats = await statfs(path)
                return {
                  bsize: Number(stats.bsize),
                  blocks: Number(stats.blocks),
                  bfree: Number(stats.bfree),
                  bavail: Number(stats.bavail)
                }
              }
            }
          : {}),
        diskRoots: systemDiskRoots(),
        listGpus: listVideoControllers
      }),
    diagnoseNetwork: (input) => diagnoseNetwork({ connect: tcpConnect, ping: pingHost }, input),
    search: (input) => searchFiles({ fs: { readdir }, allowedRoots: roots }, input),
    readFile: (input) =>
      readTextFile(
        {
          fs: { realpath, stat, readPrefix },
          roots
        },
        input
      ),
    writeFile: (input) =>
      writeTextFile({ fs: { realpath, lstat, writeFile, readdir }, roots }, input),
    listDirectory: (input) =>
      listDirectoryEntries({ fs: { realpath, lstat, writeFile, readdir }, roots }, input),
    planFileOps: (input) =>
      planFileOps(
        {
          fs: {
            realpath,
            lstat,
            stat,
            exists,
            rename,
            copyFile,
            readFile,
            writeFile,
            mkdir,
            unlink
          },
          roots,
          journalDir: join(userData, 'file-ops'),
          trashItem: (path) => shell.trashItem(path)
        },
        input
      ),
    applyFileOps: (plan) =>
      applyFileOps(
        {
          fs: {
            realpath,
            lstat,
            stat,
            exists,
            rename,
            copyFile,
            readFile,
            writeFile,
            mkdir,
            unlink
          },
          roots,
          journalDir: join(userData, 'file-ops'),
          trashItem: (path) => shell.trashItem(path),
          uuid: randomUUID
        },
        plan
      ),
    undoFileOp: (id) =>
      undoFileOp(
        {
          fs: {
            realpath,
            lstat,
            stat,
            exists,
            rename,
            copyFile,
            readFile,
            writeFile,
            mkdir,
            unlink
          },
          roots,
          journalDir: join(userData, 'file-ops'),
          trashItem: (path) => shell.trashItem(path)
        },
        id
      ),
    openUrl: async (url) => {
      // Mesma allowlist do IPC de pesquisa: só http/https, sem credenciais.
      const allowed = parseAllowedExternalUrl(url)
      if (!allowed) throw new Error('Apenas links http ou https podem ser abertos.')
      const searchQuery = youtubeSearchQueryFromUrl(allowed)
      if (searchQuery) {
        // Sem fallback para a busca: o pedido vira o vídeo direto.
        const video = await openYoutubeQuery(searchQuery)
        return { url: video.url }
      }
      await shell.openExternal(allowed)
      return { url: allowed }
    },
    openYoutube: openYoutubeQuery,
    system,
    uia,
    listWindows: () => windowTools.list(),
    focusWindow: (input) => windowTools.focus(input),
    readClipboard: () => Promise.resolve(readClipboardText(clipboard)),
    writeClipboard: (text) => Promise.resolve(writeClipboardText(clipboard, text)),
    mediaControl: (action) => mediaControl(action),
    limiter
  }

  const registry = createToolRegistry()
  const handlers = new Map<string, ToolHandler>()
  // Ferramentas internas da task 05 (hora atual), da task 35 (base do Kolnd
  // Hub) e da task 03 (autoconhecimento do Absolem): leitura sem efeito, útil
  // para provar o loop modelo → ferramenta → modelo sem tocar no computador.
  for (const entry of [
    ...createInternalTools({ now: () => new Date() }),
    createHubKnowledgeTool({ env: process.env }),
    createAbsolemKnowledgeTool()
  ]) {
    const registered = registry.registerTool(entry.definition)
    if (registered.ok) handlers.set(entry.definition.name, entry.handler)
  }
  const registration = registerActionTools(registry, handlers, [
    ...createActionToolEntries(env),
    ...createRoutineTools({
      registry,
      getRoutines: () => getStoreSnapshot().routines,
      setRoutines
    }),
    ...createMemoryTools()
  ])
  for (const error of registration.errors) logger.error('actions', `registro recusado: ${error}`)

  const loggerAudit = createLoggerAudit(logger)
  const audit = (event: AuditEvent, context?: AuditContext): void => {
    loggerAudit(event)
    auditWriter.write({
      at: event.at,
      tool: event.tool,
      category: context?.category ?? '',
      argsHash: event.argsHash,
      safeArgs: context?.safeArgs ?? {},
      decision: event.decision,
      ok: event.ok,
      durationMs: event.durationMs
    })
  }

  const route = (call: GeminiFunctionCall): Promise<ToolCallResult> =>
    routeToolCall(
      {
        registry,
        getHandler: (name) => handlers.get(name) ?? null,
        getPermission,
        confirm,
        audit
      },
      call
    )

  const routineConfirm = async (
    routine: { action: { tool: string; args?: Record<string, unknown> } },
    action: { tool: string; args?: Record<string, unknown> }
  ): Promise<boolean> => {
    const tool = registry.getTool(action.tool)
    if (!tool) return false
    return confirm({ tool, args: action.args ?? {} })
  }

  const scheduler = createRoutineScheduler({
    getRoutines: () => getStoreSnapshot().routines,
    execute: async (action) => {
      const result = await route({ name: action.tool, args: action.args ?? {} })
      if (!result.ok) return { ok: false, error: result.error.message }
      return { ok: true }
    },
    isSensitive: (toolName) => {
      const tool = registry.getTool(toolName)
      if (!tool || tool.sensitive !== true) return false
      return getPermission(tool.category) !== 'allow'
    },
    confirm: routineConfirm,
    audit: (event: RoutineAuditEvent) => {
      auditWriter.write({
        at: event.at,
        tool: event.tool,
        category: 'routine',
        argsHash: hashActionArgs(event),
        safeArgs: sanitizeSafeArgs({ id: event.routineId }),
        decision: event.decision,
        ok: event.ok,
        durationMs: event.durationMs
      })
    }
  })
  scheduler.start()

  const togglePause = (): void => {
    const current = getStoreSnapshot().permissions.paused
    const next = !current
    const result = setPaused(permissionStore, next)
    if (!result.ok) {
      logger.warn('actions', `falha ao alternar a pausa: ${result.error ?? 'desconhecida'}`)
      return
    }
    notifier(next ? 'Ações pausadas.' : 'Ações reativadas.')
  }
  registerPauseShortcut(togglePause)

  registerShutdownHook('actions', () => {
    scheduler.stop()
    unregisterPauseShortcut()
  })

  return {
    registry,
    handlers,
    scheduler,
    route,
    setNotifier: (next) => {
      notifier = next
    }
  }
}

export function ensureActionsRuntime(ctx: IpcContext): ActionsRuntime {
  if (!runtime) runtime = createActionsRuntime(ctx)
  return runtime
}

export function getActionsRuntime(): ActionsRuntime | null {
  return runtime
}

export function setActionsRuntimeForTests(next: ActionsRuntime | null): void {
  runtime = next
}
