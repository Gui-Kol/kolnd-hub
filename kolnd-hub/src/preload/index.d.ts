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
import type { RemoteLicenseStatus, RemoteTelemetryConfig } from '../shared/telemetry'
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
import type { HubUiCommand } from '../shared/hubControl'

declare global {
  interface Window {
    api: {
      // ── Sistema ─────────────────────────────────────
      systemPcName: () => Promise<string>
      /** Núcleos lógicos reais (`os.cpus().length`); null = desconhecido. */
      systemCpuCores: () => Promise<number | null>
      systemRunningProcesses: () => Promise<Array<{ name: string; id: number; path: string }>>
      // Agendador único (push do main) — mesmo formato de systemRunningProcesses.
      startProcessWatch: (id: string, intervalMs: number) => Promise<{ ok: boolean }>
      stopProcessWatch: (id: string) => Promise<{ ok: boolean }>
      onProcessWatchUpdate: (
        callback: (processes: Array<{ name: string; id: number; path: string }>) => void
      ) => () => void

      // ── Kloud Games ─────────────────────────────────
      kloudGamesLaunch: () => Promise<{
        success: boolean
        error?: string
        exePath?: string
        cwd?: string
        installedNow?: boolean
      }>
      kloudGamesStatus: () => Promise<{
        installed: boolean
        exePath: string | null
        msiPath: string | null
        dir: string
        running: boolean
      }>

      // ── Prontidão para streaming (Kloud Games) ──────
      prontidaoStreamingCheck: (params?: ProntidaoCheckParams) => Promise<ProntidaoSnapshot>

      // ── Acesso remoto (ZeroTier) ────────────────────
      remoteStatus: () => Promise<RemoteStatus>
      remoteGetMode: () => Promise<boolean>
      remoteSetMode: (value: boolean) => Promise<RemoteModeResult>
      remotePublicIp: () => Promise<PublicIpResult>
      remoteInstallZeroTier: () => Promise<RemoteActionResult>
      remoteOpenZeroTier: () => Promise<RemoteActionResult>
      remoteSetZeroTierOpen: (value: boolean) => Promise<ZeroTierPowerResult>
      remoteOpenKloudWeb: () => Promise<RemoteActionResult>
      remoteCopy: (text: string) => Promise<{ success: boolean; error?: string }>

      // ── Atualizações do app (GitHub Releases) ────────
      checkForUpdates: () => Promise<UpdateCheckResult>
      whatsNew: () => Promise<WhatsNewResult>
      installUpdate: (releaseId: number) => Promise<UpdateInstallResult>
      cancelUpdate: () => Promise<{ ok: boolean; cancelled: boolean }>
      onUpdateProgress: (callback: (progress: UpdateProgress) => void) => () => void

      // ── Telemetria remota (consentimento explícito) ──
      getTelemetryPreferences: () => Promise<{
        enabled: boolean
        endpoint: string
        installationId: string
      } | null>
      setTelemetryPreferences: (patch: {
        enabled?: boolean
        endpoint?: string
        apiKey?: string
      }) => Promise<{ success: boolean; error?: string }>
      clearTelemetryLocal: () => Promise<{ success: boolean; error?: string }>
      enqueueTelemetryEvent: (event: unknown) => Promise<{ success: boolean; error?: string }>
      sendTelemetryError: (error: unknown) => Promise<{ success: boolean; error?: string }>
      sendTelemetryFeedback: (feedback: unknown) => Promise<{ success: boolean; error?: string }>
      refreshTelemetryRemote: () => Promise<{
        config: RemoteTelemetryConfig | null
        license: { status: RemoteLicenseStatus; expiresAt: string | null } | null
      }>

      // ── Preferências do Hub ───────────────────────────
      getLaunchKloudOnStart: () => Promise<boolean>
      setLaunchKloudOnStart: (value: boolean) => Promise<{ success: boolean; error?: string }>
      getNotifyOnCrash: () => Promise<boolean>
      setNotifyOnCrash: (value: boolean) => Promise<{ success: boolean; error?: string }>
      // Registro de uso local (preferências).
      getUsagePrefs: () => Promise<UsageLogPrefs>
      setUsagePrefs: (prefs: UsageLogPrefs) => Promise<{ success: boolean; error?: string }>
      // ── Autostart do Hub no Windows (07-7.3) ─────
      getHubAutostart: () => Promise<{ enabled: boolean; supported: boolean }>
      setHubAutostart: (value: boolean) => Promise<{ success: boolean; error?: string }>

      // ── App management ──────────────────────────────
      previewAppIcon: (
        command: string,
        cwd?: string
      ) => Promise<{ success: boolean; dataUrl?: string; error?: string }>

      launchApp: (
        appId: string,
        command: string,
        cwd: string,
        useShell?: boolean
      ) => Promise<{ success: boolean; error?: string }>
      stopApp: (appId: string, command?: string) => Promise<{ success: boolean; error?: string }>
      getAppStatus: (
        appId: string
      ) => Promise<{ status: string; startedAt?: string; logCount: number }>
      getAllStatus: () => Promise<Record<string, { status: string; startedAt?: string }>>
      getAppLogs: (appId: string) => Promise<string>

      // ── Validação de comando (Configurações) ───────────────
      validateCommand: (
        command: string,
        useShell?: boolean
      ) => Promise<Array<{ level: 'error' | 'warning'; message: string }>>

      // ── Encerramento completo do Hub ────────────────
      shutdownHub: () => Promise<{ success: boolean; error?: string }>

      // ── Window controls ─────────────────────────────
      minimizeWindow: () => Promise<void>
      maximizeWindow: () => Promise<void>
      closeWindow: () => Promise<void>
      /** Tela cheia HTML do Chat (vídeo/chamada); o main só aceita booleano. */
      setFullScreen: (value: boolean) => Promise<void>

      // ── Compartilhamento de tela do Chat ────────────
      /** Assina o pedido do main; a lista já vem normalizada (sem caminhos). */
      onChatDisplayRequest: (callback: (payload: ChatDisplayRequestPayload) => void) => () => void
      /** Remove a assinatura; `true` quando havia handler ativo. */
      offChatDisplayRequest: () => boolean
      /** Devolve só a escolha (`sourceId:null` = cancelou) ao main. */
      respondChatDisplayRequest: (payload: ChatDisplayResponsePayload) => Promise<{ ok: boolean }>
      /** Assina o contador de não lidas do Chat (só contagem/indicador, sem título). */
      onChatUnread: (callback: (unread: ChatUnread) => void) => () => void
      /** Assina o contador de não lidas do WhatsApp (contagem + increased/focused). */
      onWhatsAppUnread: (callback: (event: WhatsAppUnreadEvent) => void) => () => void
      /** Última sala, toggle do bloqueador e preferências do WhatsApp (validados no main). */
      getChatPreferences: () => Promise<{
        lastPath: string
        adBlock: boolean
        whatsapp: WhatsAppPrefs
      }>
      /** Liga/desliga o bloqueador só na sessão do Chat (persistido). */
      setChatAdBlock: (payload: {
        enabled: boolean
      }) => Promise<{ success: boolean; error?: string }>
      /** Patch parcial de `chatPrefs.whatsapp` (só booleanos, validado no main). */
      setChatWhatsAppPrefs: (
        payload: Partial<WhatsAppPrefs>
      ) => Promise<{ success: boolean; error?: string }>
      /** Contador agregado de bloqueios desta execução (só memória). */
      getChatAdBlockStats: () => Promise<{ blocked: number }>
      /** Limpa só a sessão/cache da partição do Chat e zera a última sala. */
      clearChatSession: () => Promise<{ ok: boolean; error?: string }>

      // ── Inicialização do PC (startup) ───────────────
      startupList: () => Promise<StartupItem[]>
      /** Ativa/desativa via `StartupApproved` (Run/pasta); UWP é somente leitura. */
      startupToggle: (payload: StartupToggleRequest) => Promise<StartupToggleResult>
      startupRemove: (item: StartupItem) => Promise<{ success: boolean; error?: string }>
      startupAdd: (item: {
        name: string
        path: string
      }) => Promise<{ success: boolean; error?: string }>
      startupRemoveBatch: (items: StartupItem[]) => Promise<{ success: boolean; errors: string[] }>
      startupAddBatch: (
        items: Array<{ name: string; path: string }>
      ) => Promise<{ success: boolean; errors: string[] }>

      // ── Winget (Manutenção do PC) ───────────────────
      // Sem `force` = cache de 10 min; `force: true` consulta o winget de verdade.
      listUpgradableUpdates: (force?: boolean) => Promise<{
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
      }>
      upgradeOneUpdate: (
        id: string
      ) => Promise<{ ok: boolean; exitCode: number | null; log: string }>
      /** Assina o progresso do item em andamento; unsubscribe idempotente. */
      onWingetUpgradeProgress: (callback: (progress: WingetUpgradeProgress) => void) => () => void
      killUpgrade: () => Promise<{ ok: boolean; error?: string }>

      // ── Limpeza do PC (Manutenção) ───────────────────
      cleanTempFiles: () => Promise<{
        ok: boolean
        filesRemoved: number
        bytesFreed: number
        skippedLocked: number
        errors: number
        paths?: string[]
        error?: string
      }>

      // ── Caches de jogos (Meu PC → Saúde → Limpeza) ───
      previewGameCaches: () => Promise<GameCachePreviewResult>
      cleanGameCaches: (alvos: GameCacheTargetId[]) => Promise<GameCacheCleanResult>

      // ── Saúde do Windows (Meu PC) ────────────────────
      // Tipos canônicos em `src/shared/saude-windows.ts`.
      saudeWindowsStart: () => Promise<SaudeWindowsStartResult>
      saudeWindowsStatus: () => Promise<SaudeWindowsProgress>
      saudeWindowsCancel: () => Promise<SaudeWindowsCancelResult>
      onSaudeWindowsProgress: (callback: (progress: SaudeWindowsProgress) => void) => () => void

      // ── Saúde dos discos (Meu PC) ────────────────────
      // Tipos canônicos em `src/shared/saude-discos.ts`; UAC só com `elevated: true`.
      saudeDiscosGet: (params?: SaudeDiscosGetParams) => Promise<SaudeDiscosSnapshot>
      saudeDiscosRefresh: () => Promise<SaudeDiscosSnapshot>

      // ── Tendência e alertas de saúde (Meu PC → Saúde) ──
      /** Histórico local agregado (sem dado pessoal); mais recente primeiro. */
      saudeTendenciaGetHistory: () => Promise<SaudeAmostra[]>
      saudeTendenciaClearHistory: () => Promise<{ success: boolean }>
      /** Opt-in das notificações (default desligado) + estado de dedupe. */
      saudeTendenciaGetAlertas: () => Promise<SaudeAlertasPrefs>
      saudeTendenciaSetAlertas: (value: boolean) => Promise<{ success: boolean; error?: string }>
      /** Clique da notificação nativa: abre Meu PC → Saúde na seção. */
      onSaudeOpen: (callback: (payload: SaudeOpenPayload) => void) => () => void

      // ── Análise de espaço (Meu PC → Saúde → Discos) ──
      // Varredura somente leitura; `open-path` só aceita caminhos da última raiz.
      analiseEspacoStart: (params: AnaliseEspacoParams) => Promise<AnaliseEspacoStartResult>
      analiseEspacoCancel: () => Promise<AnaliseEspacoCancelResult>
      analiseEspacoOpenPath: (path: string) => Promise<AnaliseEspacoOpenPathResult>
      onAnaliseEspacoProgress: (callback: (progress: AnaliseEspacoProgress) => void) => () => void

      // ── Checklist pré-jogo (Dashboard) ───────────────
      // Somente leitura; `openSettings` aceita só as chaves fixas do contrato.
      preJogoCheck: (params?: PreJogoCheckParams) => Promise<PreJogoSnapshot>
      preJogoOpenSettings: (key: PreJogoSettingsKey) => Promise<{ ok: boolean }>

      // ── Rede e DNS (Meu PC) ─────────────────────────
      // Tipos canônicos em `src/shared/redeDns.ts`; aplicar/desfazer usam UM UAC.
      redeDnsTest: () => Promise<RedeDnsTeste>
      redeDnsApply: (params: RedeDnsApplyParams) => Promise<RedeDnsAcaoResultado>
      redeDnsUndo: () => Promise<RedeDnsAcaoResultado>
      redeDnsStatus: () => Promise<RedeDnsStatus>

      // ── Teste de velocidade (Meu PC → Saúde → Rede e DNS) ──
      // Só roda por ação explícita; progresso por evento, resultado na Promise.
      speedTestStart: () => Promise<SpeedTestResult>
      speedTestCancel: () => Promise<SpeedTestCancelResult>
      onSpeedTestProgress: (callback: (progress: SpeedTestProgress) => void) => () => void

      // ── Memória do PC (Meu PC) ───────────────────────
      ramInfo: () => Promise<RamSnapshot>
      optimizeRam: () => Promise<RamOptimizeResult>
      purgeStandbyMemory: () => Promise<RamOptimizeResult>
      getRamAutoPrefs: () => Promise<RamAutoPrefs>
      setRamAutoPrefs: (prefs: RamAutoPrefs) => Promise<{ success: boolean; error?: string }>
      ramCleanupHistory: () => Promise<RamCleanupEntry[]>

      // ── Benchmark de CPU (Meu PC) ────────────────────
      // `gpu` é o payload medido no renderer; ausente = roda só a CPU.
      // `profile` só rotula o histórico (todos os perfis saem da mesma execução).
      runBenchmark: (
        gpu?: GpuBenchmarkInput,
        profile?: BenchmarkProfileId
      ) => Promise<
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
      >
      cancelBenchmark: () => Promise<{ ok: boolean; cancelled: boolean }>
      benchmarkInfo: () => Promise<{ cores: number; model: string }>
      benchmarkHistory: () => Promise<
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
      >
      clearBenchmarkHistory: () => Promise<{ success: boolean }>
      onBenchmarkProgress: (
        callback: (progress: {
          phase: 'single' | 'multi'
          testId: string
          testLabel: string
          testIndex: number
          testCount: number
          percent: number
        }) => void
      ) => () => void
      startBenchmarkStress: () => Promise<{ ok: boolean; threads?: number; error?: string }>
      stopBenchmarkStress: () => Promise<{
        ok: boolean
        elapsedMs?: number
        checksumOk?: boolean
        error?: string
      }>
      /** Sinal de vida para o watchdog do estresse (a interface chama a cada 2 s). */
      ackBenchmarkStress: () => Promise<void>
      onBenchmarkStressProgress: (
        callback: (progress: { elapsedMs: number; threads: number; checksumOk: boolean }) => void
      ) => () => void

      // ── Monitor de hardware (Meu PC) ─────────────────
      // Tipos canônicos em `src/shared/hwmon.ts`.
      hwmonSnapshot: () => Promise<HwSnapshot>
      hwmonStart: () => Promise<{ ok: boolean }>
      hwmonStop: () => Promise<{ ok: boolean }>
      hwmonDriverStatus: () => Promise<DriverStatusInfo>
      hwmonInstallDriver: () => Promise<InstallDriverResult>
      hwmonGetInterval: () => Promise<{ intervalMs: number }>
      hwmonSetInterval: (ms: number) => Promise<{ success: boolean; intervalMs: number }>
      onHwMonitorUpdate: (callback: (snapshot: HwSnapshot) => void) => () => void

      // ── Vídeo e energia (Meu PC) ─────────────────
      // Tipos canônicos em `src/shared/display.ts`.
      getDisplayInfo: () => Promise<DisplayInfo>
      setDisplayResolution: (
        displayId: string,
        width: number,
        height: number,
        refreshHz: number
      ) => Promise<DisplaySetResult>
      setDisplayScale: (displayId: string, percent: number) => Promise<DisplaySetResult>
      confirmDisplayChange: () => Promise<DisplayConfirmResult>
      revertDisplayChange: () => Promise<{ ok: boolean; error?: string }>
      onDisplayReverted: (callback: (event: DisplayRevertedEvent) => void) => () => void

      // ── Desligamento programado (Vídeo e energia) ───
      // Tipos canônicos em `src/shared/power.ts`.
      getPowerSchedule: () => Promise<PowerScheduleStatus>
      scheduleShutdown: (minutes: number) => Promise<PowerActionResult>
      cancelShutdown: () => Promise<PowerActionResult>
      /** Desligamento imediato (Big Picture): sem argumentos. */
      shutdownPcNow: () => Promise<PowerActionResult>

      // ── Sobreposição (HUD) ───────────────────────────
      // Tipos canônicos em `src/shared/hud.ts`.
      hudGet: () => Promise<HudStatus>
      hudSetShortcut: (
        shortcut: string | null
      ) => Promise<{ success: boolean; status: HudStatus; error?: string }>
      hudSetVisible: (visible: boolean) => Promise<HudStatus>
      hudSetSize: (
        size: Partial<HudSize>
      ) => Promise<{ success: boolean; status: HudStatus; error?: string }>
      hudSetItems: (
        patch: Partial<HudItemVisibility>
      ) => Promise<{ success: boolean; status: HudStatus; error?: string }>
      hudSetBackground: (
        opacity: number
      ) => Promise<{ success: boolean; status: HudStatus; error?: string }>
      hudReportSize: (height: number) => Promise<{ height: number }>
      onHudStatus: (callback: (status: HudStatus) => void) => () => void
      hudToggle: () => Promise<HudStatus>
      onHudUpdate: (callback: (update: HudUpdate) => void) => () => void

      // ── Atalhos globais (HUD, Big Picture e modo foco) ─
      shortcutsGet: () => Promise<ShortcutsStatus>
      shortcutsSet: (
        action: ShortcutAction,
        accelerator: string | null
      ) => Promise<ShortcutSetResult>

      // ── Modo foco ───────────────────────────────────
      focusGet: () => Promise<FocusModeConfig>
      focusSetActive: (active: boolean) => Promise<FocusModeConfig>
      focusSetAutoExit: (value: boolean) => Promise<FocusModeConfig>
      onFocusChanged: (callback: (config: FocusModeConfig) => void) => () => void

      // ── Suspensão de tarefas durante o jogo ──────────
      // Tipos canônicos em `src/shared/gameSuspension.ts`; o main valida e o
      // renderer revalida o status recebido.
      getGameSuspension: () => Promise<GameSuspensionStatus>
      setGameSuspension: (
        prefs: GameSuspensionPrefs
      ) => Promise<{ success: boolean; error?: string; status: GameSuspensionStatus }>
      onGameSuspensionChange: (callback: (status: GameSuspensionStatus) => void) => () => void

      // ── Big Picture (tela cheia no monitor escolhido) ─
      // Tipos canônicos em `src/shared/bigPicture.ts`; o main valida tudo.
      bigPictureGetPrefs: () => Promise<BigPicturePrefs>
      bigPictureSetPrefs: (prefs: Partial<BigPicturePrefs>) => Promise<BigPicturePrefsResult>
      bigPictureGetMonitors: () => Promise<BigPictureMonitor[]>
      bigPictureEnter: () => Promise<BigPictureEnterResult>
      bigPictureExit: () => Promise<{ ok: boolean }>
      bigPictureStatus: () => Promise<{ active: boolean }>
      onBigPictureFullscreenChanged: (
        callback: (event: BigPictureFullscreenEvent) => void
      ) => () => void
      onBigPictureEnterRequested: (
        callback: (event: BigPictureEnterRequestedEvent) => void
      ) => () => void

      // ── Faixa de FPS do HUD ──────────────────────────
      // Tipos canônicos em `src/shared/fps.ts`.
      fpsStatus: () => Promise<FpsStatusInfo>
      fpsActivate: () => Promise<FpsActivationResult>

      // ── Biblioteca de jogos ───────────────────────
      getGames: () => Promise<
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
      >
      addGame: (game: {
        id: string
        name: string
        exePath: string
        iconPath?: string | null
        origin: 'steam' | 'epic' | 'minecraft' | 'custom'
        steamAppId?: number
        addedAt?: string
      }) => Promise<{ success: boolean; error?: string }>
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
      ) => Promise<{ success: boolean; error?: string }>
      getGameCollections: () => Promise<string[]>
      createGameCollection: (
        name: string
      ) => Promise<{ success: boolean; error?: string; collections?: string[] }>
      removeGame: (id: string) => Promise<{ success: boolean; error?: string }>
      removeGames: (
        ids: string[]
      ) => Promise<{ success: boolean; error?: string; removed?: string[] }>
      // Edição de jogos (T9)
      pickGameIcon: () => Promise<{
        success: boolean
        canceled?: boolean
        dataUrl?: string
        error?: string
      }>
      setGameIcon: (
        id: string,
        dataUrl: string
      ) => Promise<{ success: boolean; iconPath?: string; error?: string }>
      restoreGameIcon: (
        id: string,
        exePath?: string
      ) => Promise<{ success: boolean; iconPath?: string; error?: string }>
      previewGameIcon: (
        exePath: string
      ) => Promise<{ success: boolean; dataUrl?: string; error?: string }>
      checkGameExes: (exePaths: string[]) => Promise<boolean[]>
      reloadGameIcons: () => Promise<{ checked: number; reloaded: number; failed: number }>
      refreshGameIcons: () => Promise<{ checked: number; refreshed: number; failed: number }>
      launchGame: (id: string) => Promise<{
        ok: boolean
        error?: string
        focused?: boolean
        alreadyRunning?: boolean
      }>
      stopGame: (id: string) => Promise<{ ok: boolean; error?: string; killed?: number }>
      getRunningGames: (ids: string[]) => Promise<{ ok: boolean; running: Record<string, boolean> }>
      getGameIcon: (id: string) => Promise<string | null>
      pickGameCover: () => Promise<{
        success: boolean
        canceled?: boolean
        dataUrl?: string
        error?: string
      }>
      setGameCover: (
        id: string,
        dataUrl: string
      ) => Promise<{ success: boolean; coverPath?: string | null; error?: string }>
      getGameCover: (id: string) => Promise<string | null>
      /** Banner online do jogo (fundo do Big Picture): data URL ou null. */
      getGameBanner: (id: string) => Promise<string | null>
      addCustomGame: (
        exePath: string
      ) => Promise<{ success: boolean; id?: string; name?: string; error?: string }>

      // ── Busca de jogos (Steam + Epic Games + Minecraft Launcher) ──
      importGames: () => Promise<GameImportReport>
      /** Progresso por fonte enquanto a busca roda; retorna o "off". */
      onImportGamesProgress: (callback: (progress: GameImportProgress) => void) => () => void
      /** Cancelamento cooperativo: para antes de iniciar a próxima fonte. */
      cancelImportGames: () => Promise<GameImportCancelResult>

      // ── Diálogos (Configurações) ────────────────────
      pickAppPath: (
        mode: 'file' | 'directory',
        currentValue?: string,
        dialogTitle?: string
      ) => Promise<{ success: boolean; path?: string; canceled?: boolean; error?: string }>

      // ── Shell ───────────────────────────────────────
      openExternal: (url: string) => Promise<void>
      openPath: (path: string) => Promise<void>
      /** Copia texto para a área de transferência (main valida string e ≤ 8 KB). */
      copyText: (text: string) => Promise<{ ok: boolean }>
      // Abre `%APPDATA%/kolnd-hub/logs` no Explorer (05-5.7) — sem argumentos.
      openLogsFolder: () => Promise<{ success: boolean; error?: string }>

      // Config persistente (electron-store)
      configGet: () => Promise<{
        apps: Array<Record<string, unknown>> | null
        startupImportance: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'> | null
        sections: Array<Record<string, unknown>>
      }>
      configSetApps: (
        apps: Array<Record<string, unknown>>
      ) => Promise<{ success: boolean; error?: string }>
      configSetSections: (
        sections: Array<Record<string, unknown>>
      ) => Promise<{ success: boolean; error?: string }>
      configSetStartupImportance: (
        importance: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'>
      ) => Promise<{ success: boolean; error?: string }>
      configMigrate: (payload: {
        apps?: Array<Record<string, unknown>>
        startupImportance?: Record<string, 'critico' | 'recomendado' | 'opcional' | 'inutil'>
      }) => Promise<{ success: boolean; error?: string }>

      // ── Organizador (tarefas, frentes, marcos, plano e revisões) ──
      // Tipos canônicos em `src/shared/organizador.ts`; o main valida e o
      // renderer revalida o snapshot recebido pelo evento.
      organizadorGet: () => Promise<OrganizerState>
      organizadorCreateTask: (input: OrganizerTaskCreateInput) => Promise<OrganizerTask>
      organizadorUpdateTask: (payload: OrganizerTaskUpdatePayload) => Promise<OrganizerTask>
      organizadorMoveTask: (payload: OrganizerTaskMovePayload) => Promise<OrganizerTask>
      organizadorRemoveTask: (payload: OrganizerRemovePayload) => Promise<{ ok: boolean }>
      organizadorCreateFrente: (input: OrganizerFrenteInput) => Promise<OrganizerFrente>
      organizadorUpdateFrente: (payload: {
        id: string
        patch: OrganizerFrenteUpdateInput
      }) => Promise<OrganizerFrente>
      organizadorRemoveFrente: (payload: OrganizerRemovePayload) => Promise<{ ok: boolean }>
      organizadorCreateMilestone: (input: OrganizerMilestoneInput) => Promise<OrganizerMilestone>
      organizadorUpdateMilestone: (payload: {
        id: string
        patch: OrganizerMilestoneUpdateInput
        confirmado?: boolean
      }) => Promise<OrganizerMilestone>
      organizadorRemoveMilestone: (payload: OrganizerRemovePayload) => Promise<{ ok: boolean }>
      organizadorSavePlan: (plano: OrganizerDailyPlan) => Promise<OrganizerDailyPlan>
      organizadorSaveDailyReview: (revisao: OrganizerDailyReview) => Promise<OrganizerDailyReview>
      organizadorSaveWeeklyReview: (
        revisao: OrganizerWeeklyReview
      ) => Promise<OrganizerWeeklyReview>
      onOrganizadorChanged: (callback: (state: OrganizerState) => void) => () => void

      // ── Events from main process ────────────────────
      onStatusChanged: (callback: (appId: string, status: string) => void) => () => void
      onAppOutput: (callback: (appId: string, data: string) => void) => () => void

      // ── Controle local do Hub (task v1.4.5/03) ──────
      /** Assina `hub:ui-command` (main -> renderer); devolve o unsubscribe. */
      onHubUiCommand: (callback: (command: HubUiCommand) => void) => () => void
      /** Reporta a página atual ao main (`hub:report-page`). */
      reportHubPage: (page: UsagePage) => Promise<{ success: boolean }>

      // ── Primeira execução ───────────────────────────
      firstRunCheck: () => Promise<boolean>
      firstRunMarkComplete: () => Promise<{ success: boolean; error?: string }>
      firstRunStart: () => Promise<{ success: boolean; error?: string }>
      firstRunCancel: () => Promise<{ success: boolean; error?: string }>
      firstRunRetryKloudGames: () => Promise<{ success: boolean; error?: string }>

      // ── Eventos da primeira execução ────────────────
      onFirstRunProgress: (
        callback: (data: {
          stepId: string
          status: 'running' | 'done' | 'error'
          progress: number
          message?: string
        }) => void
      ) => () => void
      onFirstRunLog: (callback: (line: string) => void) => () => void
      onFirstRunComplete: (
        callback: (result: { success: boolean; error?: string }) => void
      ) => () => void

      // ── Diagnóstico ─────────────────────────────────
      exportDiagnostic: () => Promise<{ success: boolean; error?: string }>
      exportHardwareReport: (format: HardwareReportFormat) => Promise<HardwareReportExportResult>

      // ── Registro de uso local ───────────────────────
      readUsage: (options?: UsageReadOptions) => Promise<UsageReadResult>
      getUsageSummary: (options?: UsageReadOptions) => Promise<UsageSummaryResult>
      exportUsage: (format: 'json' | 'csv') => Promise<UsageExportResult>
      clearUsage: () => Promise<ClearUsageResult>
      logPageView: (page: UsagePage) => Promise<{ success: boolean; error?: string }>

      // ── Backup e restauração (07-7.6) ──────────────
      exportConfig: () => Promise<{
        success: boolean
        path?: string
        canceled?: boolean
        error?: string
      }>
      importConfigPreview: () => Promise<
        | {
            ok: true
            summary: { apps: number; games: number; sections: string[] }
            rejected: Array<{ section: string; error: string }>
          }
        | { ok: false; canceled: true }
        | { ok: false; errors: string[] }
      >
      importConfigApply: () => Promise<
        | {
            success: true
            applied: string[]
            failed: Array<{ section: string; error: string }>
            backupPath: string
          }
        | { success: false; error: string }
      >

      // ── Programas (Meu PC → Programas) ──────────────
      // O renderer só envia o id opaco; comando/argumentos nunca atravessam o IPC.
      programasList: () => Promise<ProgramasListResult>
      programasUninstall: (payload: { ids: string[] }) => Promise<ProgramasUninstallResult>
      programasUninstallOne: (payload: {
        id: string
        elevated: boolean
      }) => Promise<ProgramaUninstallResult>
      programasResidues: (payload: { id: string }) => Promise<ProgramasResiduesResult>
      programasDeleteResidues: (payload: {
        paths: string[]
      }) => Promise<ProgramaDeleteResiduesResult>
      onProgramasProgress: (callback: (progress: ProgramaProgress) => void) => () => void

      // ── Desinstalação (Kloud Games e Hub) ────────────────────────
      getKloudGamesUninstallStatus: () => Promise<{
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
      }>
      uninstallKloudGames: () => Promise<{ success: boolean; error?: string }>
      uninstallKloudGamesOrphan: () => Promise<{ success: boolean; error?: string }>
      removeKloudGamesService: () => Promise<{
        success: boolean
        error?: string
        serviceStatus?: string
      }>
      getHubUninstallStatus: () => Promise<{
        available: boolean
        uninstallerPath: string | null
        isPackaged: boolean
      }>
      backupHubData: () => Promise<
        { success: true; path: string } | { success: false; error: string }
      >
      uninstallHub: (args: {
        wipeUserData?: boolean
        skipKloud?: boolean
        backupPath?: string | null
      }) => Promise<{
        success: boolean
        paused?: boolean
        error?: string
        wipeErrors?: string[]
      }>
      openHubLogsFolder: () => Promise<void>
      onUninstallProgress: (
        callback: (data: {
          stepId: string
          status: 'running' | 'done' | 'error'
          progress: number
          message?: string
        }) => void
      ) => () => void
      onUninstallLog: (callback: (line: string) => void) => () => void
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
      ) => () => void
    }
  }
}

export {}
