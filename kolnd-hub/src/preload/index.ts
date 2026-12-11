import { contextBridge, ipcRenderer } from 'electron'

import type { DriverStatusInfo, HwSnapshot, InstallDriverResult } from '../shared/hwmon'
import type {
  DisplayConfirmResult,
  DisplayInfo,
  DisplayRevertedEvent,
  DisplaySetResult
} from '../shared/display'
import type { PowerActionResult, PowerScheduleStatus } from '../shared/power'
import type { StartupItem, StartupToggleRequest, StartupToggleResult } from '../shared/startup'
import type { HudItemVisibility, HudSize, HudStatus, HudUpdate } from '../shared/hud'
import type {
  FocusModeConfig,
  ShortcutAction,
  ShortcutsStatus,
  ShortcutSetResult
} from '../shared/shortcuts'
import type {
  BigPictureEnterRequestedEvent,
  BigPictureEnterResult,
  BigPictureFullscreenEvent,
  BigPictureMonitor,
  BigPicturePrefs,
  BigPicturePrefsResult
} from '../shared/bigPicture'
import type { FpsActivationResult, FpsStatusInfo } from '../shared/fps'
import type {
  UpdateCheckResult,
  UpdateInstallResult,
  UpdateProgress,
  WhatsNewResult
} from '../shared/updates'
import type { WingetUpgradeProgress } from '../shared/winget'
import type { RamAutoPrefs, RamCleanupEntry, RamOptimizeResult, RamSnapshot } from '../shared/ram'
import type { GameSuspensionPrefs, GameSuspensionStatus } from '../shared/gameSuspension'
import type {
  OrganizerDailyPlan,
  OrganizerDailyReview,
  OrganizerFrente,
  OrganizerFrenteInput,
  OrganizerFrenteUpdateInput,
  OrganizerMilestone,
  OrganizerMilestoneInput,
  OrganizerMilestoneUpdateInput,
  OrganizerRemovePayload,
  OrganizerState,
  OrganizerTask,
  OrganizerTaskCreateInput,
  OrganizerTaskMovePayload,
  OrganizerTaskUpdatePayload,
  OrganizerWeeklyReview
} from '../shared/organizador'
import type {
  SaudeWindowsCancelResult,
  SaudeWindowsProgress,
  SaudeWindowsStartResult
} from '../shared/saude-windows'
import type { SaudeDiscosGetParams, SaudeDiscosSnapshot } from '../shared/saude-discos'
import type { SaudeAlertasPrefs, SaudeAmostra, SaudeOpenPayload } from '../shared/saudeTendencia'
import type {
  AnaliseEspacoCancelResult,
  AnaliseEspacoOpenPathResult,
  AnaliseEspacoParams,
  AnaliseEspacoProgress,
  AnaliseEspacoStartResult
} from '../shared/analiseEspaco'
import type { HardwareReportExportResult, HardwareReportFormat } from '../shared/hardwareReport'
import type { PreJogoCheckParams, PreJogoSettingsKey, PreJogoSnapshot } from '../shared/pre-jogo'
import type {
  RedeDnsAcaoResultado,
  RedeDnsApplyParams,
  RedeDnsStatus,
  RedeDnsTeste
} from '../shared/redeDns'
import type { SpeedTestCancelResult, SpeedTestProgress, SpeedTestResult } from '../shared/speedTest'
import type {
  GameImportCancelResult,
  GameImportProgress,
  GameImportReport
} from '../shared/gameImport'
import type {
  ClearUsageResult,
  UsageExportResult,
  UsageLogPrefs,
  UsagePage,
  UsageReadOptions,
  UsageReadResult,
  UsageSummaryResult
} from '../shared/usage'
import type {
  PublicIpResult,
  RemoteActionResult,
  RemoteModeResult,
  RemoteStatus,
  ZeroTierPowerResult
} from '../shared/remote'
import type { ProntidaoCheckParams, ProntidaoSnapshot } from '../shared/prontidao-streaming'
import type {
  ChatDisplayRequestPayload,
  ChatDisplayResponsePayload,
  ChatUnread,
  WhatsAppPrefs,
  WhatsAppUnreadEvent
} from '../shared/chat'
import type { GpuBenchmarkInput, GpuBenchmarkResult } from '../shared/benchmarkGpu'
import type { BenchmarkProfileId, BenchmarkProfiles } from '../shared/benchmarkProfiles'
import type {
  ProgramaDeleteResiduesResult,
  ProgramaProgress,
  ProgramaUninstallResult,
  ProgramasListResult,
  ProgramasResiduesResult,
  ProgramasUninstallResult
} from '../shared/programas'
import type {
  GameCacheCleanResult,
  GameCachePreviewResult,
  GameCacheTargetId
} from '../shared/gameCaches'
import { HUB_PAGE_REPORT_CHANNEL, HUB_UI_COMMAND_EVENT, isHubUiCommand } from '../shared/hubControl'
import type { HubUiCommand } from '../shared/hubControl'
import {
  normalizeLicense,
  normalizePublicTelemetryPreferences,
  normalizeRemoteConfig,
  normalizeTelemetryError,
  normalizeTelemetryEvent,
  normalizeTelemetryFeedback,
  normalizeTelemetryOperationResult
} from '../shared/telemetry'
import type { RemoteLicenseStatus, RemoteTelemetryConfig } from '../shared/telemetry'

// Handler único do seletor de tela do Chat. O renderer chama `off` ao
// desmontar; trocar de assinatura remove a anterior para nunca duplicar.
let chatDisplayRequestHandler:
  ((_event: Electron.IpcRendererEvent, payload: ChatDisplayRequestPayload) => void) | null = null

async function invokeTelemetryOperation(
  channel: string,
  payload?: unknown
): Promise<{ success: boolean; error?: string }> {
  try {
    const result = normalizeTelemetryOperationResult(await ipcRenderer.invoke(channel, payload))
    return result ?? { success: false, error: 'Resposta inválida do processo principal.' }
  } catch {
    return { success: false, error: 'Telemetria local indisponível.' }
  }
}

const api = {
  // ── Sistema ─────────────────────────────────────
  systemPcName: (): Promise<string> => ipcRenderer.invoke('system:pc-name'),

  // Núcleos lógicos reais (`os.cpus().length` no main); null = desconhecido.
  systemCpuCores: (): Promise<number | null> => ipcRenderer.invoke('system:cpu-cores'),

  systemRunningProcesses: (): Promise<Array<{ name: string; id: number; path: string }>> =>
    ipcRenderer.invoke('system:running-processes'),

  // Agendador único de processos: o renderer pede o ritmo, o main consulta o
  // WMI no menor intervalo ativo e empurra o mesmo formato de systemRunningProcesses.
  startProcessWatch: (id: string, intervalMs: number): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('process-watch:start', { id, intervalMs }),

  stopProcessWatch: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('process-watch:stop', { id }),

  onProcessWatchUpdate: (
    callback: (processes: Array<{ name: string; id: number; path: string }>) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      processes: Array<{ name: string; id: number; path: string }>
    ): void => callback(processes)
    ipcRenderer.on('process-watch:update', handler)
    return () => ipcRenderer.removeListener('process-watch:update', handler)
  },

  // ── Kloud Games ─────────────────────────────────
  kloudGamesLaunch: (): Promise<{
    success: boolean
    error?: string
    exePath?: string
    cwd?: string
    installedNow?: boolean
  }> => ipcRenderer.invoke('kloud-games:launch'),

  kloudGamesStatus: (): Promise<{
    installed: boolean
    exePath: string | null
    msiPath: string | null
    dir: string
    running: boolean
  }> => ipcRenderer.invoke('kloud-games:status'),

  // ── Prontidão para streaming (Kloud Games) ──────
  // Somente leitura: o alvo (`gateway` ou IPv4 manual) não é persistido.
  prontidaoStreamingCheck: (params?: ProntidaoCheckParams): Promise<ProntidaoSnapshot> =>
    ipcRenderer.invoke('prontidao-streaming:check', params),

  // ── Acesso remoto (ZeroTier) ────────────────────
  remoteStatus: (): Promise<RemoteStatus> => ipcRenderer.invoke('remote:status'),

  remoteGetMode: (): Promise<boolean> => ipcRenderer.invoke('remote:get-mode'),

  remoteSetMode: (value: boolean): Promise<RemoteModeResult> =>
    ipcRenderer.invoke('remote:set-mode', value),

  remotePublicIp: (): Promise<PublicIpResult> => ipcRenderer.invoke('remote:public-ip'),

  remoteInstallZeroTier: (): Promise<RemoteActionResult> =>
    ipcRenderer.invoke('remote:install-zerotier'),

  remoteOpenZeroTier: (): Promise<RemoteActionResult> => ipcRenderer.invoke('remote:open-zerotier'),

  remoteSetZeroTierOpen: (value: boolean): Promise<ZeroTierPowerResult> =>
    ipcRenderer.invoke('remote:set-zerotier-open', value),

  remoteOpenKloudWeb: (): Promise<RemoteActionResult> =>
    ipcRenderer.invoke('remote:open-kloud-web'),

  remoteCopy: (text: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('remote:copy', text),

  // ── Atualizações do app (GitHub Releases) ────────
  // O renderer só recebe o que o main validou e devolve o ID da release.
  checkForUpdates: (): Promise<UpdateCheckResult> => ipcRenderer.invoke('updates:check'),

  whatsNew: (): Promise<WhatsNewResult> => ipcRenderer.invoke('updates:whats-new'),

  installUpdate: (releaseId: number): Promise<UpdateInstallResult> =>
    ipcRenderer.invoke('updates:install', releaseId),

  cancelUpdate: (): Promise<{ ok: boolean; cancelled: boolean }> =>
    ipcRenderer.invoke('updates:cancel'),

  onUpdateProgress: (callback: (progress: UpdateProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: UpdateProgress): void =>
      callback(progress)
    ipcRenderer.on('update:progress', handler)
    return () => ipcRenderer.removeListener('update:progress', handler)
  },

  // ── Telemetria remota (consentimento explícito) ──
  getTelemetryPreferences: async (): Promise<{
    enabled: boolean
    endpoint: string
    installationId: string
  } | null> => {
    try {
      return normalizePublicTelemetryPreferences(
        await ipcRenderer.invoke('telemetry:get-preferences')
      )
    } catch {
      return null
    }
  },

  setTelemetryPreferences: (patch: {
    enabled?: boolean
    endpoint?: string
    apiKey?: string
  }): Promise<{ success: boolean; error?: string }> =>
    invokeTelemetryOperation('telemetry:set-preferences', patch),

  clearTelemetryLocal: (): Promise<{ success: boolean; error?: string }> =>
    invokeTelemetryOperation('telemetry:clear-local'),

  enqueueTelemetryEvent: (event: unknown): Promise<{ success: boolean; error?: string }> => {
    const normalized = normalizeTelemetryEvent(event)
    return normalized
      ? invokeTelemetryOperation('telemetry:enqueue-event', normalized)
      : Promise.resolve({ success: false })
  },

  sendTelemetryError: (error: unknown): Promise<{ success: boolean; error?: string }> => {
    const normalized = normalizeTelemetryError(error)
    return normalized
      ? invokeTelemetryOperation('telemetry:send-error', normalized)
      : Promise.resolve({ success: false })
  },

  sendTelemetryFeedback: (feedback: unknown): Promise<{ success: boolean; error?: string }> => {
    const normalized = normalizeTelemetryFeedback(feedback)
    return normalized
      ? invokeTelemetryOperation('telemetry:send-feedback', normalized)
      : Promise.resolve({ success: false })
  },

  refreshTelemetryRemote: async (): Promise<{
    config: RemoteTelemetryConfig | null
    license: { status: RemoteLicenseStatus; expiresAt: string | null } | null
  }> => {
    const fallback = { config: null, license: null }
    try {
      const raw = await ipcRenderer.invoke('telemetry:refresh-remote')
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback
      const result = raw as Record<string, unknown>
      if (Object.keys(result).length !== 2 || !('config' in result) || !('license' in result))
        return fallback
      return {
        config: result.config === null ? null : normalizeRemoteConfig(result.config),
        license: result.license === null ? null : normalizeLicense(result.license)
      }
    } catch {
      return fallback
    }
  },

  // ── Preferências do Hub ───────────────────────────
  getLaunchKloudOnStart: (): Promise<boolean> => ipcRenderer.invoke('prefs:get'),

  setLaunchKloudOnStart: (value: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('prefs:set', value),

  getNotifyOnCrash: (): Promise<boolean> => ipcRenderer.invoke('prefs:get-notify'),

  setNotifyOnCrash: (value: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('prefs:set-notify', value),

  // Registro de uso local (preferências).
  getUsagePrefs: (): Promise<UsageLogPrefs> => ipcRenderer.invoke('prefs:get-usage-log'),

  setUsagePrefs: (prefs: UsageLogPrefs): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('prefs:set-usage-log', prefs),

  // ── Autostart do Hub no Windows (07-7.3) ─────────
  getHubAutostart: (): Promise<{ enabled: boolean; supported: boolean }> =>
    ipcRenderer.invoke('hub:getAutostart'),

  setHubAutostart: (value: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('hub:setAutostart', value),

  // ── App management ──────────────────────────────
  // Ícone real do .exe de um app padrão (Absolem/Kloud Games), resolvido no
  // main com as mesmas regras de caminho do launch.
  previewAppIcon: (
    command: string,
    cwd?: string
  ): Promise<{ success: boolean; dataUrl?: string; error?: string }> =>
    ipcRenderer.invoke('app:preview-icon', command, cwd),

  launchApp: (
    appId: string,
    command: string,
    cwd: string,
    useShell?: boolean
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('app:launch', appId, command, cwd, useShell),

  stopApp: (appId: string, command?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('app:stop', appId, command),

  getAppStatus: (
    appId: string
  ): Promise<{ status: string; startedAt?: string; logCount: number }> =>
    ipcRenderer.invoke('app:status', appId),

  getAllStatus: (): Promise<Record<string, { status: string; startedAt?: string }>> =>
    ipcRenderer.invoke('app:all-status'),

  getAppLogs: (appId: string): Promise<string> => ipcRenderer.invoke('app:logs', appId),

  // ── Validação de comando (Configurações) ───────────────
  validateCommand: (
    command: string,
    useShell?: boolean
  ): Promise<Array<{ level: 'error' | 'warning'; message: string }>> =>
    ipcRenderer.invoke('command:validate', command, useShell),

  // ── Window controls ─────────────────────────────
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('window:close'),
  // Tela cheia HTML do Chat (vídeo/chamada): o main só aceita booleano.
  setFullScreen: (value: boolean): Promise<void> =>
    ipcRenderer.invoke('window:set-full-screen', value),

  // ── Compartilhamento de tela do Chat ────────────
  // O main envia a lista normalizada; o renderer devolve só a escolha.
  // Devolve o unsubscribe (padrão dos demais `on*`) e também oferece `off`.
  onChatDisplayRequest: (callback: (payload: ChatDisplayRequestPayload) => void): (() => void) => {
    if (chatDisplayRequestHandler) {
      ipcRenderer.removeListener('chat:display-request', chatDisplayRequestHandler)
    }
    const handler = (_event: Electron.IpcRendererEvent, payload: ChatDisplayRequestPayload): void =>
      callback(payload)
    chatDisplayRequestHandler = handler
    ipcRenderer.on('chat:display-request', handler)
    return (): void => {
      ipcRenderer.removeListener('chat:display-request', handler)
      if (chatDisplayRequestHandler === handler) chatDisplayRequestHandler = null
    }
  },

  // Remove a assinatura ativa; o retorno booleano indica se havia handler.
  offChatDisplayRequest: (): boolean => {
    if (!chatDisplayRequestHandler) return false
    ipcRenderer.removeListener('chat:display-request', chatDisplayRequestHandler)
    chatDisplayRequestHandler = null
    return true
  },

  respondChatDisplayRequest: (payload: ChatDisplayResponsePayload): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('chat:respond-display-request', payload),

  // Não lidas do Chat: o main manda só contagem/indicador (nunca o título).
  onChatUnread: (callback: (unread: ChatUnread) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, unread: ChatUnread): void =>
      callback(unread)
    ipcRenderer.on('chat:unread', handler)
    return () => ipcRenderer.removeListener('chat:unread', handler)
  },

  // Não lidas do WhatsApp: contagem + `increased`/`focused`; nunca o título.
  onWhatsAppUnread: (callback: (event: WhatsAppUnreadEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: WhatsAppUnreadEvent): void =>
      callback(event)
    ipcRenderer.on('chat:whatsapp-unread', handler)
    return () => ipcRenderer.removeListener('chat:whatsapp-unread', handler)
  },

  // Última sala persistida, toggle do bloqueador e preferências do WhatsApp.
  getChatPreferences: (): Promise<{
    lastPath: string
    adBlock: boolean
    whatsapp: WhatsAppPrefs
  }> => ipcRenderer.invoke('chat:get-preferences'),

  // Bloqueador de anúncios só na sessão do Chat; contador só em memória.
  setChatAdBlock: (payload: { enabled: boolean }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('chat:set-adblock', payload),

  // Patch parcial estrito de `chatPrefs.whatsapp` (validado no main).
  setChatWhatsAppPrefs: (
    payload: Partial<WhatsAppPrefs>
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('chat:set-whatsapp-prefs', payload),

  getChatAdBlockStats: (): Promise<{ blocked: number }> => ipcRenderer.invoke('chat:adblock-stats'),

  // Limpa APENAS a partição `persist:golive` (cookies, cache e storage local).
  clearChatSession: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('chat:clear-session'),

  // ── Encerramento completo do Hub ────────────────
  shutdownHub: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('app:shutdown'),

  // ── Inicialização do PC (startup) ───────────────
  // O status vem do `StartupApproved` (main); itens da Store são somente leitura.
  startupList: (): Promise<StartupItem[]> => ipcRenderer.invoke('startup:list'),

  startupToggle: (payload: StartupToggleRequest): Promise<StartupToggleResult> =>
    ipcRenderer.invoke('startup:toggle', payload),

  startupRemove: (item: StartupItem): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('startup:remove', item),

  startupAdd: (item: {
    name: string
    path: string
  }): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('startup:add', item),

  startupRemoveBatch: (items: StartupItem[]): Promise<{ success: boolean; errors: string[] }> =>
    ipcRenderer.invoke('startup:removeBatch', items),

  startupAddBatch: (
    items: Array<{ name: string; path: string }>
  ): Promise<{ success: boolean; errors: string[] }> =>
    ipcRenderer.invoke('startup:addBatch', items),

  // ── Winget (Manutenção do PC) ───────────────────
  // Sem `force` = usa o cache de 10 min do main; `force: true` roda o winget de verdade.
  listUpgradableUpdates: (
    force?: boolean
  ): Promise<{
    ok: boolean
    items?: Array<{
      name: string
      id: string
      currentVersion: string
      availableVersion: string
    }>
    error?: string
    rawLog?: string
    wingetMissing?: boolean
    checkedAt?: string
    fromCache?: boolean
  }> =>
    force === undefined
      ? ipcRenderer.invoke('winget:list-upgrades')
      : ipcRenderer.invoke('winget:list-upgrades', { force }),

  upgradeOneUpdate: (id: string): Promise<{ ok: boolean; exitCode: number | null; log: string }> =>
    ipcRenderer.invoke('winget:upgrade-one', { id }),

  // Progresso do item em andamento. O unsubscribe é idempotente (chamar duas
  // vezes não remove outro handler nem quebra o cleanup do React StrictMode).
  onWingetUpgradeProgress: (callback: (progress: WingetUpgradeProgress) => void): (() => void) => {
    let active = true
    const handler = (_event: Electron.IpcRendererEvent, progress: WingetUpgradeProgress): void => {
      if (active) callback(progress)
    }
    ipcRenderer.on('winget:upgrade-progress', handler)
    return () => {
      if (!active) return
      active = false
      ipcRenderer.removeListener('winget:upgrade-progress', handler)
    }
  },

  killUpgrade: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('winget:kill-upgrade'),

  // ── Limpeza do PC (Manutenção) ───────────────────
  cleanTempFiles: (): Promise<{
    ok: boolean
    filesRemoved: number
    bytesFreed: number
    skippedLocked: number
    errors: number
    paths?: string[]
    error?: string
  }> => ipcRenderer.invoke('system:clean-temp'),

  // ── Caches de jogos (Meu PC → Saúde → Limpeza) ───
  // O renderer envia somente ids da allowlist — nunca caminho/raiz/appid.
  previewGameCaches: (): Promise<GameCachePreviewResult> =>
    ipcRenderer.invoke('game-caches:preview'),

  cleanGameCaches: (alvos: GameCacheTargetId[]): Promise<GameCacheCleanResult> =>
    ipcRenderer.invoke('game-caches:clean', { alvos }),

  // ── Saúde do Windows (Meu PC) ────────────────────
  // DISM (CheckHealth → ScanHealth → RestoreHealth) + `sfc /scannow`, com UAC
  // único e progresso por evento. Tipos canônicos em `src/shared/saude-windows.ts`.
  saudeWindowsStart: (): Promise<SaudeWindowsStartResult> =>
    ipcRenderer.invoke('saude-windows:start'),

  saudeWindowsStatus: (): Promise<SaudeWindowsProgress> =>
    ipcRenderer.invoke('saude-windows:status'),

  saudeWindowsCancel: (): Promise<SaudeWindowsCancelResult> =>
    ipcRenderer.invoke('saude-windows:cancel'),

  onSaudeWindowsProgress: (callback: (progress: SaudeWindowsProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: SaudeWindowsProgress): void =>
      callback(progress)
    ipcRenderer.on('saude-windows:progress', handler)
    return () => ipcRenderer.removeListener('saude-windows:progress', handler)
  },

  // ── Saúde dos discos (Meu PC) ────────────────────
  // Leitura básica sem UAC por padrão; `{ elevated: true }` abre UMA vez o UAC
  // para os contadores SMART. Tipos canônicos em `src/shared/saude-discos.ts`.
  saudeDiscosGet: (params?: SaudeDiscosGetParams): Promise<SaudeDiscosSnapshot> =>
    params === undefined
      ? ipcRenderer.invoke('saude-discos:get')
      : ipcRenderer.invoke('saude-discos:get', params),

  saudeDiscosRefresh: (): Promise<SaudeDiscosSnapshot> =>
    ipcRenderer.invoke('saude-discos:refresh'),

  // ── Tendência e alertas de saúde (Meu PC → Saúde) ──
  // Histórico local agregado (sem dado pessoal) e opt-in das notificações.
  saudeTendenciaGetHistory: (): Promise<SaudeAmostra[]> =>
    ipcRenderer.invoke('saude-tendencia:get-history'),

  saudeTendenciaClearHistory: (): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('saude-tendencia:clear-history'),

  saudeTendenciaGetAlertas: (): Promise<SaudeAlertasPrefs> =>
    ipcRenderer.invoke('saude-tendencia:get-alertas'),

  saudeTendenciaSetAlertas: (value: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('saude-tendencia:set-alertas', value),

  // Clique da notificação: o main manda a seção e o renderer abre Saúde nela.
  onSaudeOpen: (callback: (payload: SaudeOpenPayload) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: SaudeOpenPayload): void =>
      callback(payload)
    ipcRenderer.on('saude:open', handler)
    return () => ipcRenderer.removeListener('saude:open', handler)
  },

  // ── Análise de espaço (Meu PC → Saúde → Discos) ──
  // Varredura somente leitura; o progresso é um evento do main para a janela
  // que iniciou o `start`. Tipos canônicos em `src/shared/analiseEspaco.ts`.
  analiseEspacoStart: (params: AnaliseEspacoParams): Promise<AnaliseEspacoStartResult> =>
    ipcRenderer.invoke('analise-espaco:start', params),

  analiseEspacoCancel: (): Promise<AnaliseEspacoCancelResult> =>
    ipcRenderer.invoke('analise-espaco:cancel'),

  analiseEspacoOpenPath: (path: string): Promise<AnaliseEspacoOpenPathResult> =>
    ipcRenderer.invoke('analise-espaco:open-path', { path }),

  onAnaliseEspacoProgress: (callback: (progress: AnaliseEspacoProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: AnaliseEspacoProgress): void =>
      callback(progress)
    ipcRenderer.on('analise-espaco:progress', handler)
    return () => ipcRenderer.removeListener('analise-espaco:progress', handler)
  },

  // ── Checklist pré-jogo (Dashboard) ───────────────
  // Somente leitura: `check` pode usar cache de 30 s; `open-settings` recebe
  // apenas uma chave fixa e o main resolve a tela nativa. Tipos canônicos em
  // `src/shared/pre-jogo.ts`.
  preJogoCheck: (params?: PreJogoCheckParams): Promise<PreJogoSnapshot> =>
    params === undefined
      ? ipcRenderer.invoke('pre-jogo:check')
      : ipcRenderer.invoke('pre-jogo:check', params),

  preJogoOpenSettings: (key: PreJogoSettingsKey): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('pre-jogo:open-settings', key),

  // ── Rede e DNS (Meu PC) ──────────────────────────
  // Teste sem UAC em domínios neutros; aplicar/desfazer usam UM UAC. Tipos
  // canônicos em `src/shared/redeDns.ts`.
  redeDnsTest: (): Promise<RedeDnsTeste> => ipcRenderer.invoke('rede-dns:test'),

  redeDnsApply: (params: RedeDnsApplyParams): Promise<RedeDnsAcaoResultado> =>
    ipcRenderer.invoke('rede-dns:apply', params),

  redeDnsUndo: (): Promise<RedeDnsAcaoResultado> => ipcRenderer.invoke('rede-dns:undo'),

  redeDnsStatus: (): Promise<RedeDnsStatus> => ipcRenderer.invoke('rede-dns:status'),

  // ── Teste de velocidade (Meu PC → Saúde → Rede e DNS) ──
  // Só roda por ação explícita; o progresso chega por evento e o resultado
  // final resolve a própria Promise. Tipos em `src/shared/speedTest.ts`.
  speedTestStart: (): Promise<SpeedTestResult> => ipcRenderer.invoke('speedtest:start'),

  speedTestCancel: (): Promise<SpeedTestCancelResult> => ipcRenderer.invoke('speedtest:cancel'),

  onSpeedTestProgress: (callback: (progress: SpeedTestProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: SpeedTestProgress): void =>
      callback(progress)
    ipcRenderer.on('speedtest:progress', handler)
    return () => ipcRenderer.removeListener('speedtest:progress', handler)
  },

  // ── Memória do PC (Meu PC) ───────────────────────
  ramInfo: (): Promise<RamSnapshot> => ipcRenderer.invoke('ram:info'),

  optimizeRam: (): Promise<RamOptimizeResult> => ipcRenderer.invoke('ram:optimize'),

  purgeStandbyMemory: (): Promise<RamOptimizeResult> => ipcRenderer.invoke('ram:purge-standby'),

  getRamAutoPrefs: (): Promise<RamAutoPrefs> => ipcRenderer.invoke('ram:auto-get'),

  setRamAutoPrefs: (prefs: RamAutoPrefs): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('ram:auto-set', prefs),

  ramCleanupHistory: (): Promise<RamCleanupEntry[]> => ipcRenderer.invoke('ram:cleanup-history'),

  // ── Benchmark de CPU (Meu PC) ────────────────────
  // Tipos duplicados de propósito (main/preload/renderer não se importam).
  // A GPU medida no renderer vai como payload validado; sem ela, o argumento
  // nem é enviado (o main roda só a CPU).
  runBenchmark: (
    gpu?: GpuBenchmarkInput,
    profile?: BenchmarkProfileId
  ): Promise<
    | {
        ok: true
        cancelled?: boolean
        single: number
        multi: number
        ratio: number
        cores: number
        model: string
        threads: number
        durationMs: number
        tests: Array<{ id: string; label: string; single: number; multi: number }>
        /** Alguma carga continuou com spread > 25 % mesmo após a repetição. */
        unstable: boolean
        /** Resultado da GPU medido no renderer; `null` quando não enviado. */
        gpu: GpuBenchmarkResult | null
        /** Pontuação final indicativa por perfil (Games/IA/Geral), 0–1000. */
        profiles: BenchmarkProfiles
      }
    | { ok: false; cancelled?: boolean; error: string }
  > =>
    profile === undefined
      ? gpu === undefined
        ? ipcRenderer.invoke('benchmark:run')
        : ipcRenderer.invoke('benchmark:run', gpu)
      : ipcRenderer.invoke('benchmark:run', gpu, profile),

  cancelBenchmark: (): Promise<{ ok: boolean; cancelled: boolean }> =>
    ipcRenderer.invoke('benchmark:cancel'),

  benchmarkInfo: (): Promise<{ cores: number; model: string }> =>
    ipcRenderer.invoke('benchmark:info'),

  benchmarkHistory: (): Promise<
    Array<{
      id: string
      at: string
      single: number
      multi: number
      ratio: number
      cores: number
      model: string
      tests: Array<{ id: string; label: string; single: number; multi: number }>
      gpu?: GpuBenchmarkResult
      /** Perfis derivados da execução; ausente nas entradas antigas. */
      profiles?: BenchmarkProfiles
      /** Perfil exibido ao salvar; ausente nas entradas antigas. */
      profile?: BenchmarkProfileId
    }>
  > => ipcRenderer.invoke('benchmark:history'),

  clearBenchmarkHistory: (): Promise<{ success: boolean }> =>
    ipcRenderer.invoke('benchmark:history-clear'),

  onBenchmarkProgress: (
    callback: (progress: {
      phase: 'single' | 'multi'
      testId: string
      testLabel: string
      testIndex: number
      testCount: number
      percent: number
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: {
        phase: 'single' | 'multi'
        testId: string
        testLabel: string
        testIndex: number
        testCount: number
        percent: number
      }
    ): void => callback(progress)
    ipcRenderer.on('benchmark:progress', handler)
    return () => ipcRenderer.removeListener('benchmark:progress', handler)
  },

  startBenchmarkStress: (): Promise<{ ok: boolean; threads?: number; error?: string }> =>
    ipcRenderer.invoke('benchmark:stress-start'),

  stopBenchmarkStress: (): Promise<{
    ok: boolean
    elapsedMs?: number
    checksumOk?: boolean
    error?: string
  }> => ipcRenderer.invoke('benchmark:stress-stop'),

  // Sinal de vida para o watchdog do estresse (a interface chama a cada 2 s).
  ackBenchmarkStress: (): Promise<void> => ipcRenderer.invoke('benchmark:stress-ack'),

  onBenchmarkStressProgress: (
    callback: (progress: { elapsedMs: number; threads: number; checksumOk: boolean }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: { elapsedMs: number; threads: number; checksumOk: boolean }
    ): void => callback(progress)
    ipcRenderer.on('benchmark:stress-progress', handler)
    return () => ipcRenderer.removeListener('benchmark:stress-progress', handler)
  },

  // ── Monitor de hardware (Meu PC) ─────────────────
  // Tipos vêm de `src/shared/hwmon.ts` — sem duplicação entre processos.
  hwmonSnapshot: (): Promise<HwSnapshot> => ipcRenderer.invoke('hwmon:snapshot'),

  hwmonStart: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('hwmon:start'),

  hwmonStop: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('hwmon:stop'),

  hwmonDriverStatus: (): Promise<DriverStatusInfo> => ipcRenderer.invoke('hwmon:driver-status'),

  hwmonInstallDriver: (): Promise<InstallDriverResult> =>
    ipcRenderer.invoke('hwmon:install-driver'),

  hwmonGetInterval: (): Promise<{ intervalMs: number }> => ipcRenderer.invoke('hwmon:get-interval'),

  hwmonSetInterval: (ms: number): Promise<{ success: boolean; intervalMs: number }> =>
    ipcRenderer.invoke('hwmon:set-interval', ms),

  onHwMonitorUpdate: (callback: (snapshot: HwSnapshot) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: HwSnapshot): void =>
      callback(snapshot)
    ipcRenderer.on('hwmon:update', handler)
    return () => ipcRenderer.removeListener('hwmon:update', handler)
  },

  // ── Vídeo e energia (Meu PC) ─────────────────────
  // Tipos vêm de `src/shared/display.ts` — sem duplicação entre processos.
  getDisplayInfo: (): Promise<DisplayInfo> => ipcRenderer.invoke('display:get'),

  setDisplayResolution: (
    displayId: string,
    width: number,
    height: number,
    refreshHz: number
  ): Promise<DisplaySetResult> =>
    ipcRenderer.invoke('display:set-resolution', displayId, width, height, refreshHz),

  setDisplayScale: (displayId: string, percent: number): Promise<DisplaySetResult> =>
    ipcRenderer.invoke('display:set-scale', displayId, percent),

  confirmDisplayChange: (): Promise<DisplayConfirmResult> =>
    ipcRenderer.invoke('display:confirm-change'),

  revertDisplayChange: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('display:revert-change'),

  onDisplayReverted: (callback: (event: DisplayRevertedEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: DisplayRevertedEvent): void =>
      callback(payload)
    ipcRenderer.on('display:change-reverted', handler)
    return () => ipcRenderer.removeListener('display:change-reverted', handler)
  },

  // ── Desligamento programado (Vídeo e energia) ────
  // Tipos vêm de `src/shared/power.ts` — sem duplicação entre processos.
  getPowerSchedule: (): Promise<PowerScheduleStatus> => ipcRenderer.invoke('power:get-schedule'),

  scheduleShutdown: (minutes: number): Promise<PowerActionResult> =>
    ipcRenderer.invoke('power:schedule-shutdown', minutes),

  cancelShutdown: (): Promise<PowerActionResult> => ipcRenderer.invoke('power:cancel-shutdown'),

  // Desligamento imediato (item "Desligar o PC" do Big Picture): sem argumentos.
  shutdownPcNow: (): Promise<PowerActionResult> => ipcRenderer.invoke('power:shutdown-now'),

  // ── Sobreposição (HUD) ────────────────────────────
  // Tipos canônicos em `src/shared/hud.ts`.
  hudGet: (): Promise<HudStatus> => ipcRenderer.invoke('hud:get'),

  hudSetShortcut: (
    shortcut: string | null
  ): Promise<{ success: boolean; status: HudStatus; error?: string }> =>
    ipcRenderer.invoke('hud:set-shortcut', shortcut),

  hudSetVisible: (visible: boolean): Promise<HudStatus> =>
    ipcRenderer.invoke('hud:set-visible', visible),

  hudSetSize: (
    size: Partial<HudSize>
  ): Promise<{ success: boolean; status: HudStatus; error?: string }> =>
    ipcRenderer.invoke('hud:set-size', size),

  hudSetItems: (
    patch: Partial<HudItemVisibility>
  ): Promise<{ success: boolean; status: HudStatus; error?: string }> =>
    ipcRenderer.invoke('hud:set-items', patch),

  hudSetBackground: (
    opacity: number
  ): Promise<{ success: boolean; status: HudStatus; error?: string }> =>
    ipcRenderer.invoke('hud:set-background', opacity),

  hudReportSize: (height: number): Promise<{ height: number }> =>
    ipcRenderer.invoke('hud:report-size', { height }),

  onHudStatus: (callback: (status: HudStatus) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: HudStatus): void => callback(status)
    ipcRenderer.on('hud:status', handler)
    return () => ipcRenderer.removeListener('hud:status', handler)
  },

  hudToggle: (): Promise<HudStatus> => ipcRenderer.invoke('hud:toggle'),

  onHudUpdate: (callback: (update: HudUpdate) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, update: HudUpdate): void => callback(update)
    ipcRenderer.on('hud:update', handler)
    return () => ipcRenderer.removeListener('hud:update', handler)
  },

  // ── Atalhos globais (HUD, Big Picture e modo foco) ─
  // O atalho do HUD continua em `hud.shortcut`; `shortcuts:*` cobre as três
  // ações com conflito interno e devolve o status completo.
  shortcutsGet: (): Promise<ShortcutsStatus> => ipcRenderer.invoke('shortcuts:get'),

  shortcutsSet: (action: ShortcutAction, accelerator: string | null): Promise<ShortcutSetResult> =>
    ipcRenderer.invoke('shortcuts:set', action, accelerator),

  // ── Modo foco ────────────────────────────────────
  focusGet: (): Promise<FocusModeConfig> => ipcRenderer.invoke('focus:get'),

  focusSetActive: (active: boolean): Promise<FocusModeConfig> =>
    ipcRenderer.invoke('focus:set-active', active),

  focusSetAutoExit: (value: boolean): Promise<FocusModeConfig> =>
    ipcRenderer.invoke('focus:set-auto-exit', value),

  onFocusChanged: (callback: (config: FocusModeConfig) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, config: FocusModeConfig): void =>
      callback(config)
    ipcRenderer.on('focus:changed', handler)
    return () => ipcRenderer.removeListener('focus:changed', handler)
  },

  // ── Suspensão de tarefas durante o jogo ──────────
  getGameSuspension: (): Promise<GameSuspensionStatus> => ipcRenderer.invoke('game-suspension:get'),

  setGameSuspension: (
    prefs: GameSuspensionPrefs
  ): Promise<{ success: boolean; error?: string; status: GameSuspensionStatus }> =>
    ipcRenderer.invoke('game-suspension:set', prefs),

  onGameSuspensionChange: (callback: (status: GameSuspensionStatus) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: GameSuspensionStatus): void =>
      callback(status)
    ipcRenderer.on('game-suspension:change', handler)
    return () => ipcRenderer.removeListener('game-suspension:change', handler)
  },

  // ── Big Picture (tela cheia no monitor escolhido) ─
  // Tipos canônicos em `src/shared/bigPicture.ts`. `setPrefs` manda o objeto
  // cru: o main normaliza/valida antes de gravar no store.
  bigPictureGetPrefs: (): Promise<BigPicturePrefs> => ipcRenderer.invoke('bigPicture:get-prefs'),

  bigPictureSetPrefs: (prefs: Partial<BigPicturePrefs>): Promise<BigPicturePrefsResult> =>
    ipcRenderer.invoke('bigPicture:set-prefs', prefs),

  bigPictureGetMonitors: (): Promise<BigPictureMonitor[]> =>
    ipcRenderer.invoke('bigPicture:get-monitors'),

  bigPictureEnter: (): Promise<BigPictureEnterResult> => ipcRenderer.invoke('bigPicture:enter'),

  bigPictureExit: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('bigPicture:exit'),

  bigPictureStatus: (): Promise<{ active: boolean }> => ipcRenderer.invoke('bigPicture:status'),

  // Saída da tela cheia pelo SO (Esc/atalho do Windows) → o renderer desmonta
  // o overlay. O unsubscribe remove o MESMO handler.
  onBigPictureFullscreenChanged: (
    callback: (event: BigPictureFullscreenEvent) => void
  ): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, event: BigPictureFullscreenEvent): void =>
      callback(event)
    ipcRenderer.on('bigPicture:fullscreen-changed', handler)
    return () => ipcRenderer.removeListener('bigPicture:fullscreen-changed', handler)
  },

  // Entrada pelo atalho global: o main já está em tela cheia; o renderer só
  // precisa montar o overlay (não chamar `bigPictureEnter` de novo). A captura
  // viaja no evento porque este caminho não tem um `invoke` para devolver.
  onBigPictureEnterRequested: (
    callback: (event: BigPictureEnterRequestedEvent) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: BigPictureEnterRequestedEvent
    ): void => callback(payload)
    ipcRenderer.on('bigPicture:enter-requested', handler)
    return () => ipcRenderer.removeListener('bigPicture:enter-requested', handler)
  },

  // ── Faixa de FPS do HUD (selo/retry no Monitor) ──
  fpsStatus: (): Promise<FpsStatusInfo> => ipcRenderer.invoke('fps:status'),

  fpsActivate: (): Promise<FpsActivationResult> => ipcRenderer.invoke('fps:activate'),

  // ── Biblioteca de jogos ──────────────────────────
  getGames: (): Promise<
    Array<{
      id: string
      name: string
      exePath: string
      iconPath: string | null
      origin: 'steam' | 'epic' | 'minecraft' | 'custom'
      steamAppId?: number
      addedAt: string
      favorite?: boolean
      collections?: string[]
      playtimeSeconds?: number
      playtimeDays?: Record<string, number>
      lastPlayedAt?: string
      coverPath?: string | null
    }>
  > => ipcRenderer.invoke('games:get'),

  addGame: (game: {
    id: string
    name: string
    exePath: string
    iconPath?: string | null
    origin: 'steam' | 'epic' | 'minecraft' | 'custom'
    steamAppId?: number
    addedAt?: string
  }): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('games:add', game),

  updateGame: (
    id: string,
    patch: {
      name?: string
      exePath?: string
      iconPath?: string | null
      origin?: 'steam' | 'epic' | 'minecraft' | 'custom'
      steamAppId?: number | null
      favorite?: boolean
      collections?: string[]
      coverPath?: string | null
    }
  ): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('games:update', id, patch),

  getGameCollections: (): Promise<string[]> => ipcRenderer.invoke('games:collections'),

  createGameCollection: (
    name: string
  ): Promise<{ success: boolean; error?: string; collections?: string[] }> =>
    ipcRenderer.invoke('games:collection-create', name),

  removeGame: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('games:remove', id),

  removeGames: (ids: string[]): Promise<{ success: boolean; error?: string; removed?: string[] }> =>
    ipcRenderer.invoke('games:remove-many', ids),

  // Edição de jogos (T9)
  pickGameIcon: (): Promise<{
    success: boolean
    canceled?: boolean
    dataUrl?: string
    error?: string
  }> => ipcRenderer.invoke('games:pick-icon'),

  setGameIcon: (
    id: string,
    dataUrl: string
  ): Promise<{ success: boolean; iconPath?: string; error?: string }> =>
    ipcRenderer.invoke('games:set-icon', id, dataUrl),

  restoreGameIcon: (
    id: string,
    exePath?: string
  ): Promise<{ success: boolean; iconPath?: string; error?: string }> =>
    ipcRenderer.invoke('games:restore-exe-icon', id, exePath),

  previewGameIcon: (
    exePath: string
  ): Promise<{ success: boolean; dataUrl?: string; error?: string }> =>
    ipcRenderer.invoke('games:preview-exe-icon', exePath),

  checkGameExes: (exePaths: string[]): Promise<boolean[]> =>
    ipcRenderer.invoke('games:check-exes', exePaths),

  reloadGameIcons: (): Promise<{ checked: number; reloaded: number; failed: number }> =>
    ipcRenderer.invoke('games:reload-icons'),

  refreshGameIcons: (): Promise<{ checked: number; refreshed: number; failed: number }> =>
    ipcRenderer.invoke('games:refresh-icons'),

  launchGame: (
    id: string
  ): Promise<{
    ok: boolean
    error?: string
    focused?: boolean
    alreadyRunning?: boolean
  }> => ipcRenderer.invoke('games:launch', id),

  stopGame: (id: string): Promise<{ ok: boolean; error?: string; killed?: number }> =>
    ipcRenderer.invoke('games:stop', id),

  getRunningGames: (ids: string[]): Promise<{ ok: boolean; running: Record<string, boolean> }> =>
    ipcRenderer.invoke('games:running-map', ids),

  getGameIcon: (id: string): Promise<string | null> => ipcRenderer.invoke('games:get-icon', id),

  pickGameCover: (): Promise<{
    success: boolean
    canceled?: boolean
    dataUrl?: string
    error?: string
  }> => ipcRenderer.invoke('games:pick-cover'),

  setGameCover: (
    id: string,
    dataUrl: string
  ): Promise<{ success: boolean; coverPath?: string | null; error?: string }> =>
    ipcRenderer.invoke('games:set-cover', id, dataUrl),

  getGameCover: (id: string): Promise<string | null> => ipcRenderer.invoke('games:get-cover', id),

  // Banner online do jogo (fundo do Big Picture): data URL ou null.
  getGameBanner: (id: string): Promise<string | null> => ipcRenderer.invoke('games:get-banner', id),

  addCustomGame: (
    exePath: string
  ): Promise<{
    success: boolean
    id?: string
    name?: string
    error?: string
  }> => ipcRenderer.invoke('games:add-custom', exePath),

  // ── Busca de jogos (Steam + Epic Games + Minecraft Launcher) ──
  importGames: (): Promise<GameImportReport> => ipcRenderer.invoke('games:import-all'),
  // Progresso por fonte emitido pelo main enquanto a busca roda.
  onImportGamesProgress: (callback: (progress: GameImportProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: GameImportProgress): void =>
      callback(progress)
    ipcRenderer.on('games:import-progress', handler)
    return () => ipcRenderer.removeListener('games:import-progress', handler)
  },
  // Cancelamento cooperativo: o main termina a fonte atual e não inicia as próximas.
  cancelImportGames: (): Promise<GameImportCancelResult> =>
    ipcRenderer.invoke('games:import-cancel'),

  // ── Diálogos (Configurações) ────────────────────
  pickAppPath: (
    mode: 'file' | 'directory',
    currentValue?: string,
    dialogTitle?: string
  ): Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('dialog:pick-path', mode, currentValue, dialogTitle),

  // ── Shell ───────────────────────────────────────
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (path: string): Promise<void> => ipcRenderer.invoke('shell:openPath', path),
  // Cópia iniciada pelo usuário; o main valida string e o limite de 8 KB.
  copyText: (text: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('clipboard:write', text),
  // Abre `%APPDATA%/kolnd-hub/logs` no Explorer (05-5.7) — sem argumentos.
  openLogsFolder: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('app:open-logs-folder'),

  // Config persistente (electron-store). Fallback do renderer: localStorage
  // (usado se a IPC falhar ou o store estiver indisponível). Migração única
  // de localStorage→store acontece pela configMigrate.
  configGet: (): Promise<{
    apps: Array<Record<string, unknown>> | null
    startupImportance: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'> | null
    sections: Array<Record<string, unknown>>
  }> => ipcRenderer.invoke('config:get'),

  configSetApps: (
    apps: Array<Record<string, unknown>>
  ): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('config:setApps', apps),

  configSetSections: (
    sections: Array<Record<string, unknown>>
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('config:setSections', sections),

  configSetStartupImportance: (
    importance: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'>
  ): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('config:setStartupImportance', importance),

  configMigrate: (payload: {
    apps?: Array<Record<string, unknown>>
    startupImportance?: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'>
  }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('config:migrate', payload),

  // ── Organizador (tarefas, frentes, marcos, plano e revisões) ──
  // O main valida/normaliza tudo; a UI revalida o snapshot que chega por
  // `onOrganizadorChanged`. Escritas destrutivas exigem `confirmado: true`.
  organizadorGet: (): Promise<OrganizerState> => ipcRenderer.invoke('organizador:get'),

  organizadorCreateTask: (input: OrganizerTaskCreateInput): Promise<OrganizerTask> =>
    ipcRenderer.invoke('organizador:task:create', input),

  organizadorUpdateTask: (payload: OrganizerTaskUpdatePayload): Promise<OrganizerTask> =>
    ipcRenderer.invoke('organizador:task:update', payload),

  organizadorMoveTask: (payload: OrganizerTaskMovePayload): Promise<OrganizerTask> =>
    ipcRenderer.invoke('organizador:task:move', payload),

  organizadorRemoveTask: (payload: OrganizerRemovePayload): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('organizador:task:remove', payload),

  organizadorCreateFrente: (input: OrganizerFrenteInput): Promise<OrganizerFrente> =>
    ipcRenderer.invoke('organizador:frente:create', input),

  organizadorUpdateFrente: (payload: {
    id: string
    patch: OrganizerFrenteUpdateInput
  }): Promise<OrganizerFrente> => ipcRenderer.invoke('organizador:frente:update', payload),

  organizadorRemoveFrente: (payload: OrganizerRemovePayload): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('organizador:frente:remove', payload),

  organizadorCreateMilestone: (input: OrganizerMilestoneInput): Promise<OrganizerMilestone> =>
    ipcRenderer.invoke('organizador:milestone:create', input),

  organizadorUpdateMilestone: (payload: {
    id: string
    patch: OrganizerMilestoneUpdateInput
    confirmado?: boolean
  }): Promise<OrganizerMilestone> => ipcRenderer.invoke('organizador:milestone:update', payload),

  organizadorRemoveMilestone: (payload: OrganizerRemovePayload): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('organizador:milestone:remove', payload),

  organizadorSavePlan: (plano: OrganizerDailyPlan): Promise<OrganizerDailyPlan> =>
    ipcRenderer.invoke('organizador:plan:save', { plano }),

  organizadorSaveDailyReview: (revisao: OrganizerDailyReview): Promise<OrganizerDailyReview> =>
    ipcRenderer.invoke('organizador:review:daily/save', { revisao }),

  organizadorSaveWeeklyReview: (revisao: OrganizerWeeklyReview): Promise<OrganizerWeeklyReview> =>
    ipcRenderer.invoke('organizador:review:weekly/save', { revisao }),

  onOrganizadorChanged: (callback: (state: OrganizerState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: OrganizerState): void =>
      callback(state)
    ipcRenderer.on('organizador:changed', handler)
    return () => ipcRenderer.removeListener('organizador:changed', handler)
  },

  // ── Events from main process ────────────────────
  onStatusChanged: (callback: (appId: string, status: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, appId: string, status: string): void =>
      callback(appId, status)
    ipcRenderer.on('app:status-changed', handler)
    return () => ipcRenderer.removeListener('app:status-changed', handler)
  },

  onAppOutput: (callback: (appId: string, data: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, appId: string, data: string): void =>
      callback(appId, data)
    ipcRenderer.on('app:output', handler)
    return () => ipcRenderer.removeListener('app:output', handler)
  },

  // ── Controle local do Hub (task v1.4.5/03) ────────
  // Comando de UI main -> renderer: o preload e o renderer revalidam o enum
  // antes de agir (nunca confiam no IPC). O retorno remove o MESMO handler.
  onHubUiCommand: (callback: (command: HubUiCommand) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, command: unknown): void => {
      if (isHubUiCommand(command)) callback(command)
    }
    ipcRenderer.on(HUB_UI_COMMAND_EVENT, handler)
    return () => ipcRenderer.removeListener(HUB_UI_COMMAND_EVENT, handler)
  },

  // Página atual do renderer -> main (usada pelo `hub.status` do controle).
  reportHubPage: (page: UsagePage): Promise<{ success: boolean }> =>
    ipcRenderer.invoke(HUB_PAGE_REPORT_CHANNEL, page),

  // ── Primeira execução ───────────────────────────
  firstRunCheck: (): Promise<boolean> => ipcRenderer.invoke('firstRun:check'),
  firstRunMarkComplete: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('firstRun:markComplete'),
  firstRunStart: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('firstRun:start'),
  firstRunCancel: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('firstRun:cancel'),
  firstRunRetryKloudGames: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('firstRun:retry-kloud-games'),

  // ── Eventos da primeira execução ────────────────
  onFirstRunProgress: (
    callback: (data: {
      stepId: string
      status: 'running' | 'done' | 'error'
      progress: number
      message?: string
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        stepId: string
        status: 'running' | 'done' | 'error'
        progress: number
        message?: string
      }
    ): void => callback(data)
    ipcRenderer.on('firstRun:progress', handler)
    return () => ipcRenderer.removeListener('firstRun:progress', handler)
  },

  onFirstRunLog: (callback: (line: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, line: string): void => callback(line)
    ipcRenderer.on('firstRun:log', handler)
    return () => ipcRenderer.removeListener('firstRun:log', handler)
  },

  onFirstRunComplete: (
    callback: (result: { success: boolean; error?: string }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      result: { success: boolean; error?: string }
    ): void => callback(result)
    ipcRenderer.on('firstRun:complete', handler)
    return () => ipcRenderer.removeListener('firstRun:complete', handler)
  },

  // ── Diagnóstico ─────────────────────────────────
  exportDiagnostic: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('diagnostic:export'),

  // Relatório de hardware (TXT/JSON) — o caminho vem do diálogo nativo no main.
  exportHardwareReport: (format: HardwareReportFormat): Promise<HardwareReportExportResult> =>
    ipcRenderer.invoke('hardware-report:export', format),

  // ── Registro de uso local ───────────────────────
  readUsage: (options?: UsageReadOptions): Promise<UsageReadResult> =>
    ipcRenderer.invoke('usage:read', options ?? {}),

  getUsageSummary: (options?: UsageReadOptions): Promise<UsageSummaryResult> =>
    ipcRenderer.invoke('usage:summary', options ?? {}),

  exportUsage: (format: 'json' | 'csv'): Promise<UsageExportResult> =>
    ipcRenderer.invoke('usage:export', { format }),

  clearUsage: (): Promise<ClearUsageResult> => ipcRenderer.invoke('usage:clear'),

  logPageView: (page: UsagePage): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('usage:page-view', page),

  // ── Backup e restauração (07-7.6) ──────────────
  exportConfig: (): Promise<{
    success: boolean
    path?: string
    canceled?: boolean
    error?: string
  }> => ipcRenderer.invoke('config:export'),

  importConfigPreview: (): Promise<
    | {
        ok: true
        summary: { apps: number; games: number; sections: string[] }
        rejected: Array<{ section: string; error: string }>
      }
    | { ok: false; canceled: true }
    | { ok: false; errors: string[] }
  > => ipcRenderer.invoke('config:import', { mode: 'preview' }),

  importConfigApply: (): Promise<
    | {
        success: true
        applied: string[]
        failed: Array<{ section: string; error: string }>
        backupPath: string
      }
    | { success: false; error: string }
  > => ipcRenderer.invoke('config:import', { mode: 'apply' }),

  // ── Programas (Meu PC → Programas) ──────────────
  // O renderer só envia o id opaco; comando/argumentos nunca atravessam o IPC.
  programasList: (): Promise<ProgramasListResult> => ipcRenderer.invoke('programas:list'),

  programasUninstall: (payload: { ids: string[] }): Promise<ProgramasUninstallResult> =>
    ipcRenderer.invoke('programas:uninstall', payload),

  programasUninstallOne: (payload: {
    id: string
    elevated: boolean
  }): Promise<ProgramaUninstallResult> => ipcRenderer.invoke('programas:uninstall-one', payload),

  programasResidues: (payload: { id: string }): Promise<ProgramasResiduesResult> =>
    ipcRenderer.invoke('programas:residues', payload),

  programasDeleteResidues: (payload: { paths: string[] }): Promise<ProgramaDeleteResiduesResult> =>
    ipcRenderer.invoke('programas:delete-residues', payload),

  onProgramasProgress: (callback: (progress: ProgramaProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ProgramaProgress): void =>
      callback(progress)
    ipcRenderer.on('programas:progress', handler)
    return () => ipcRenderer.removeListener('programas:progress', handler)
  },

  // ── Desinstalação (Kloud Games e Hub) ────────────────────────
  getKloudGamesUninstallStatus: (): Promise<{
    ok: boolean
    detection?: {
      status: 'installed' | 'partial' | 'missing'
      exePath: string | null
      service: 'running' | 'stopped' | 'missing'
      entry: {
        productCode: string | null
        uninstallString: string
        displayName: string
        displayVersion?: string
        installLocation?: string
        publisher?: string
        scope: 'machine' | 'user' | 'both' | 'unknown'
      } | null
    }
    error?: string
  }> => ipcRenderer.invoke('uninstall:kloud-status'),

  uninstallKloudGames: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('uninstall:kloud-games'),

  uninstallKloudGamesOrphan: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('uninstall:kloud-orphan'),

  removeKloudGamesService: (): Promise<{
    success: boolean
    error?: string
    serviceStatus?: string
  }> => ipcRenderer.invoke('uninstall:remove-kloud-service'),

  getHubUninstallStatus: (): Promise<{
    available: boolean
    uninstallerPath: string | null
    isPackaged: boolean
  }> => ipcRenderer.invoke('uninstall:hub-status'),

  backupHubData: (): Promise<{ success: true; path: string } | { success: false; error: string }> =>
    ipcRenderer.invoke('uninstall:backup-data'),

  uninstallHub: (args: {
    wipeUserData?: boolean
    skipKloud?: boolean
    backupPath?: string | null
  }): Promise<{
    success: boolean
    paused?: boolean
    error?: string
    wipeErrors?: string[]
  }> => ipcRenderer.invoke('uninstall:hub', args),

  openHubLogsFolder: (): Promise<void> => ipcRenderer.invoke('uninstall:open-logs'),

  onUninstallProgress: (
    callback: (data: {
      stepId: string
      status: 'running' | 'done' | 'error'
      progress: number
      message?: string
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      data: {
        stepId: string
        status: 'running' | 'done' | 'error'
        progress: number
        message?: string
      }
    ): void => callback(data)
    ipcRenderer.on('uninstall:progress', handler)
    return () => ipcRenderer.removeListener('uninstall:progress', handler)
  },

  onUninstallLog: (callback: (line: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, line: string): void => callback(line)
    ipcRenderer.on('uninstall:log', handler)
    return () => ipcRenderer.removeListener('uninstall:log', handler)
  },

  onUninstallComplete: (
    callback: (result: {
      success: boolean
      error?: string
      report?: unknown
      paused?: boolean
      kloudError?: string
      stage?: string
      needsReboot?: boolean
      wipeErrors?: string[]
      cancelled?: boolean
      msiexecKind?: string
      orphanManual?: boolean
    }) => void
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      result: {
        success: boolean
        error?: string
        report?: unknown
        paused?: boolean
        kloudError?: string
        stage?: string
        needsReboot?: boolean
        wipeErrors?: string[]
        cancelled?: boolean
        msiexecKind?: string
        orphanManual?: boolean
      }
    ): void => callback(result)
    ipcRenderer.on('uninstall:complete', handler)
    return () => ipcRenderer.removeListener('uninstall:complete', handler)
  }
}

contextBridge.exposeInMainWorld('api', api)
