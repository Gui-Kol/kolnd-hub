import type { GpuBenchmarkResult } from '../../shared/benchmarkGpu'
import type { BenchmarkProfileId, BenchmarkProfiles } from '../../shared/benchmarkProfiles'
import type { StartupItem } from '../../shared/startup'
export type {
  GameCacheCleanRequest,
  GameCacheCleanResult,
  GameCacheCleanTargetResult,
  GameCachePreviewResult,
  GameCacheTargetId,
  GameCacheTargetPreview,
  GameCacheUsage
} from '../../shared/gameCaches'
export type {
  BenchmarkComponentId,
  BenchmarkProfileId,
  BenchmarkProfiles
} from '../../shared/benchmarkProfiles'
export type { HardwareReportExportResult, HardwareReportFormat } from '../../shared/hardwareReport'

// Benchmark de GPU (medido no renderer) — fonte única em `src/shared/benchmarkGpu.ts`.
export type {
  GpuBenchmarkInput,
  GpuBenchmarkMetrics,
  GpuBenchmarkResult
} from '../../shared/benchmarkGpu'

export interface AppConfig {
  id: string
  name: string
  description: string
  icon: string
  color: string
  gradient: string
  command: string
  cwd: string
  /** Grupo fixo (`ai|gaming|streaming|dev`) ou id de uma tabela personalizada. */
  category: string
  tags: string[]
  url?: string
  /**
   * Como o comando é executado no main process.
   * true/ausente (padrão): via shell (cmd.exe) — preserva aspas e argumentos.
   * false: spawn com argv separado e shell desligado — sem interpretação de
   * shell (resistente a metacaracteres), recomendado para comandos simples.
   */
  useShell?: boolean
  /**
   * Reinício automático OPT-IN (task 06-6.4): se o processo cai sozinho, o Hub
   * relança com backoff 2s/5s/10s, até 3 tentativas a cada 10 minutos.
   * Ausente/false = comportamento padrão (sem reinício).
   */
  autoRestart?: boolean
  /**
   * Log persistente OPT-IN (task 05-5.7): grava stdout/stderr do processo em
   * `%APPDATA%\kolnd-hub\logs\<appId>.log` (rotação 1 MB → `<appId>.log.1`,
   * máx. 2 arquivos por app). Ausente/false = nada muda (ring buffer em RAM).
   */
  persistLogs?: boolean
}

export type AppStatus = 'running' | 'stopped' | 'error'

export interface AppState {
  status: AppStatus
  startedAt?: string
  source?: 'hub' | 'background'
  /**
   * Parada em andamento (estado só de UI): o card fecha na hora ao clicar em
   * "Parar" e mostra "Parando…" até o main confirmar o encerramento.
   */
  stopping?: boolean
}

export type Page = 'dashboard' | 'settings' | 'inicializacao' | 'biblioteca' | 'chat' | 'absolem'

// Tipos do monitor de hardware (Fase A) — fonte única em `src/shared/hwmon.ts`.
export type {
  DriverStatus,
  DriverStatusInfo,
  HwCpu,
  HwCpuTempSource,
  HwGpu,
  HwGpuTempSource,
  HwGpuUsageSource,
  HwGpuVendor,
  HwPower,
  HwPowerSourceCpu,
  HwPowerSourceGpu,
  HwRam,
  HwSnapshot,
  HwSources,
  HwSpecs,
  InstallDriverResult
} from '../../shared/hwmon'

// Tipos de escala/resolução de tela (aba Vídeo e energia em Meu PC) — `src/shared/display.ts`.
export type {
  DisplayChangeTicket,
  DisplayConfirmResult,
  DisplayDescriptor,
  DisplayInfo,
  DisplayMode,
  DisplayResolution,
  DisplayRevertedEvent,
  DisplayScaleInfo,
  DisplaySetResult
} from '../../shared/display'

// Desligamento programado (aba Vídeo e energia em Meu PC) — `src/shared/power.ts`.
export type { PowerActionResult, PowerScheduleStatus } from '../../shared/power'

// Saúde do Windows (aba Meu PC) — `src/shared/saude-windows.ts`.
export type {
  SaudeWindowsCancelResult,
  SaudeWindowsLastResult,
  SaudeWindowsProgress,
  SaudeWindowsResultStatus,
  SaudeWindowsStage,
  SaudeWindowsStartResult
} from '../../shared/saude-windows'

// Saúde dos discos (aba Meu PC) — `src/shared/saude-discos.ts`.
export type {
  SaudeDisco,
  SaudeDiscoNivel,
  SaudeDiscoTipo,
  SaudeDiscoValor,
  SaudeDiscoVolume,
  SaudeDiscosGetParams,
  SaudeDiscosOrigem,
  SaudeDiscosSnapshot
} from '../../shared/saude-discos'

// Tendência e alertas de saúde (aba Meu PC → Saúde) — `src/shared/saudeTendencia.ts`.
export type {
  SaudeAlertaEstado,
  SaudeAlertaTipo,
  SaudeAlertasPrefs,
  SaudeAmostra,
  SaudeAmostraDisco,
  SaudeAmostraVolume,
  SaudeOpenPayload,
  SaudeOpenSection,
  SaudePonto,
  SaudeSerieResumo
} from '../../shared/saudeTendencia'

// Análise de espaço (aba Meu PC → Saúde → Discos) — `src/shared/analiseEspaco.ts`.
export type {
  AnaliseEspacoArquivo,
  AnaliseEspacoCancelResult,
  AnaliseEspacoContagens,
  AnaliseEspacoLimites,
  AnaliseEspacoOpenPathResult,
  AnaliseEspacoParams,
  AnaliseEspacoPasta,
  AnaliseEspacoProgress,
  AnaliseEspacoResultado,
  AnaliseEspacoStartResult
} from '../../shared/analiseEspaco'

// Checklist pré-jogo (Dashboard) — `src/shared/pre-jogo.ts`.
export type {
  PreJogoCheckParams,
  PreJogoItem,
  PreJogoSettingsKey,
  PreJogoSnapshot,
  PreJogoStatus
} from '../../shared/pre-jogo'

// Prontidão para streaming do Kloud Games — `src/shared/prontidao-streaming.ts`.
export type {
  ProntidaoAlvo,
  ProntidaoCheckParams,
  ProntidaoGeral,
  ProntidaoItem,
  ProntidaoItemId,
  ProntidaoSnapshot,
  ProntidaoStatus
} from '../../shared/prontidao-streaming'

// Rede e DNS (aba Meu PC) — `src/shared/redeDns.ts`.
export type {
  RedeDnsAcaoResultado,
  RedeDnsAdaptador,
  RedeDnsApplyParams,
  RedeDnsBackup,
  RedeDnsConexao,
  RedeDnsDnsCard,
  RedeDnsGateway,
  RedeDnsInternet,
  RedeDnsPrefs,
  RedeDnsProvedorId,
  RedeDnsResultado,
  RedeDnsStatus,
  RedeDnsTeste
} from '../../shared/redeDns'

// Teste de velocidade (Meu PC → Saúde → Rede e DNS) — `src/shared/speedTest.ts`.
export type {
  SpeedTestCancelResult,
  SpeedTestPhase,
  SpeedTestProgress,
  SpeedTestResult
} from '../../shared/speedTest'

// Tipos da sobreposição (HUD) — fonte única em `src/shared/hud.ts`.
export type { HudConfig, HudScale, HudSize, HudStatus, HudUpdate } from '../../shared/hud'

// Atalhos globais e modo foco — fonte única em `src/shared/shortcuts.ts`.
export type {
  FocusModeConfig,
  ShortcutAction,
  ShortcutBindingStatus,
  ShortcutPrefs,
  ShortcutSetResult,
  ShortcutsStatus
} from '../../shared/shortcuts'

// Programas (aba Meu PC → Programas) — `src/shared/programas.ts`.
export type {
  ProgramaDeleteResiduesResult,
  ProgramaItem,
  ProgramaProgress,
  ProgramaProgressPhase,
  ProgramaResidue,
  ProgramaScope,
  ProgramaStatus,
  ProgramaUninstallResult,
  ProgramasListResult,
  ProgramasResiduesResult,
  ProgramasUninstallResult
} from '../../shared/programas'

// Faixa de FPS do HUD — fonte única em `src/shared/fps.ts`.
export type {
  FpsActivationResult,
  FpsPidSample,
  FpsSink,
  FpsStatusInfo,
  HudFpsReading,
  HudFpsReason,
  HudFpsState
} from '../../shared/fps'

// Suspensão de tarefas durante o jogo — fonte única em `src/shared/gameSuspension.ts`.
export type {
  GameSuspensionPrefs,
  GameSuspensionSession,
  GameSuspensionSkippedCounts,
  GameSuspensionSkippedKind,
  GameSuspensionStatus
} from '../../shared/gameSuspension'

export type GameOrigin = 'steam' | 'epic' | 'minecraft' | 'custom'

// Contratos da busca de jogos (Steam + Epic Games + Minecraft Launcher).
// Fonte única em `src/shared/gameImport.ts` — não duplicar aqui.
export type {
  GameImportCancelResult,
  GameImportProgress,
  GameImportReport,
  GameImportSourceId,
  GameSourceImportReport
} from '../../shared/gameImport'

/** Resultado da adição de um jogo personalizado (IPC `games:add-custom`). */
export interface AddCustomGameResult {
  success: boolean
  /** id determinístico (`custom-<hash>`) do jogo adicionado. */
  id?: string
  /** Nome formatado gravado na biblioteca (usado no aviso de confirmação). */
  name?: string
  /** Mensagem amigável em caso de falha. */
  error?: string
}

/** Jogo persistido na Biblioteca (electron-store, chave `games`). */
export interface Game {
  id: string
  name: string
  exePath: string
  /** Caminho absoluto do ícone cacheado; null = sem ícone (fallback visual). */
  iconPath: string | null
  origin: GameOrigin
  steamAppId?: number
  addedAt: string
  /** Marcado como favorito na Biblioteca. */
  favorite?: boolean
  /** Coleções do jogo (máx. 8 nomes, 1–24 chars cada). */
  collections?: string[]
  /** Total acumulado de tempo de jogo, em segundos. */
  playtimeSeconds?: number
  /** Segundos por dia local (`YYYY-MM-DD`), até 60 dias. */
  playtimeDays?: Record<string, number>
  /** ISO da última vez que o jogo foi aberto pelo Hub. */
  lastPlayedAt?: string
  /** Caminho absoluto da capa escolhida (dentro de `game-covers/`); null = sem capa. */
  coverPath?: string | null
}

export interface SystemProcess {
  name: string
  id: number
  path: string
}

/** Núcleos lógicos lidos do main (`os.cpus().length`); null = desconhecido. */
export type SystemCpuCores = number | null

export type ImportanceLevel = 'critico' | 'recomendado' | 'opcional' | 'inutil'

// Inicialização do PC — contrato canônico em `src/shared/startup.ts`.
export type {
  StartupApprovedEntry,
  StartupArch,
  StartupItem,
  StartupLocation,
  StartupOrigin,
  StartupScope,
  StartupStatus,
  StartupToggleRequest,
  StartupToggleResult
} from '../../shared/startup'

export interface WingetUpgradeItem {
  name: string
  id: string
  currentVersion: string
  availableVersion: string
}

export interface WingetListResult {
  ok: boolean
  items?: WingetUpgradeItem[]
  error?: string
  /** Primeiras linhas da saída do winget — diagnóstico de falha de parse. */
  rawLog?: string
  /** true quando o winget não está disponível/instalado no sistema. */
  wingetMissing?: boolean
  /** ISO da consulta real que produziu a lista (mesmo quando servida do cache). */
  checkedAt?: string
  /** true quando a lista veio do cache em memória (sem rodar o winget agora). */
  fromCache?: boolean
}

export interface WingetUpgradeResult {
  ok: boolean
  /** Código de saída; null quando o processo não pôde iniciar ou foi interrompido. */
  exitCode: number | null
  /** Últimas ~50 linhas da saída (stdout+stderr), para exibição como detalhe. */
  log: string
}

export interface WingetKillResult {
  ok: boolean
  error?: string
}

export interface CleanResult {
  ok: boolean
  /** Quantos arquivos foram removidos (pastas vazias antigas não entram na conta). */
  filesRemoved: number
  /** Espaço liberado em bytes (soma dos tamanhos dos arquivos removidos). */
  bytesFreed: number
  /** Itens ignorados por estarem em uso ou sem permissão (EPERM/EACCES/EBUSY). */
  skippedLocked: number
  /** Falhas inesperadas — nunca interrompem a limpeza. */
  errors: number
  /** Pastas efetivamente varridas (exibição opcional na interface). */
  paths?: string[]
  /** Mensagem amigável em caso de falha global (nunca um stack trace). */
  error?: string
}

/** Processo que mais consome memória física (working set). */
export interface RamProcessInfo {
  pid: number
  name: string
  workingSetBytes: number
}

/** Leitura pontual da memória do PC (aba Memória em Meu PC). */
export interface RamSnapshot {
  ok: boolean
  totalBytes: number
  usedBytes: number
  usedPercent: number
  freeBytes: number
  /** Disponível para novos processos; null na leitura básica do Node. */
  availableBytes: number | null
  /** Cache do sistema; null na leitura básica do Node. */
  cacheBytes: number | null
  /** Soma das listas standby; null na leitura básica do Node. */
  standbyBytes: number | null
  /** Commit total; null na leitura básica do Node. */
  committedBytes: number | null
  topProcesses: RamProcessInfo[]
  source: 'cim' | 'os'
  error?: string
}

/** Resultado das otimizações de memória (working sets ou standby list). */
export interface RamOptimizeResult {
  ok: boolean
  cancelled?: boolean
  mode: 'trim' | 'purge'
  freedBytes: number
  /** Memória disponível antes da limpeza; null se não foi lida. */
  beforeAvailableBytes: number | null
  /** Memória disponível depois da limpeza; null quando não houve leitura final. */
  afterAvailableBytes: number | null
  trimmedProcesses?: number
  skipped: number
  errors: number
  error?: string
}

/** Entrada do histórico das últimas limpezas de RAM (só métricas agregadas). */
export interface RamCleanupEntry {
  id: string
  at: string
  origin: 'auto' | 'manual'
  mode: 'trim' | 'purge'
  trigger: string
  ok: boolean
  cancelled?: boolean
  freedBytes: number
  beforeAvailableBytes: number | null
  afterAvailableBytes: number | null
  freedPercent: number | null
  error?: string
}

/** Preferências da otimização automática de RAM (somente trim, sem UAC). */
export interface RamAutoPrefs {
  enabled: boolean
  /** Intervalo entre execuções, em minutos (1–60). */
  intervalMinutes: number
}

/** Nota de uma carga do benchmark (MOps/s em cada fase). */
export interface BenchmarkTestScore {
  id: string
  label: string
  single: number
  multi: number
}

/** Resultado do benchmark de CPU (IPC `benchmark:run`). */
export type BenchmarkResult =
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
      tests: BenchmarkTestScore[]
      /** Alguma carga continuou com spread > 25 % mesmo após a repetição. */
      unstable: boolean
      /** Resultado da GPU medido no renderer; `null` quando não enviado. */
      gpu: GpuBenchmarkResult | null
      /** Pontuação final indicativa por perfil (Games/IA/Geral), 0–1000. */
      profiles: BenchmarkProfiles
    }
  | { ok: false; cancelled?: boolean; error: string }

/** Progresso do run: percentual global (0–100) considerando as duas fases. */
export interface BenchmarkProgress {
  phase: 'single' | 'multi'
  testId: string
  testLabel: string
  testIndex: number
  testCount: number
  percent: number
}

/** Execução persistida no histórico local (electron-store). */
export interface BenchmarkHistoryEntry {
  id: string
  at: string
  single: number
  multi: number
  ratio: number
  cores: number
  model: string
  tests: BenchmarkTestScore[]
  /** Nota de GPU (separada da CPU); ausente nas execuções antigas ou sem GPU. */
  gpu?: GpuBenchmarkResult
  /** Perfis derivados da execução; ausente nas entradas antigas. */
  profiles?: BenchmarkProfiles
  /** Perfil exibido ao salvar; ausente nas entradas antigas. */
  profile?: BenchmarkProfileId
}

/** Progresso do teste de estresse (evento `benchmark:stress-progress`). */
export interface StressProgress {
  elapsedMs: number
  threads: number
  checksumOk: boolean
}

/** Resultado da parada do teste de estresse (IPC `benchmark:stress-stop`). */
export interface StressResult {
  ok: boolean
  elapsedMs?: number
  checksumOk?: boolean
  error?: string
}

export const STARTUP_LOCATION_LABEL: Record<StartupItem['location'], string> = {
  registro: 'Registro',
  'pasta-inicializacao': 'Pasta de inicialização'
}

export const STARTUP_SCOPE_LABEL: Record<StartupItem['scope'], string> = {
  usuario: 'Usuário',
  sistema: 'Sistema'
}

export const STARTUP_ORIGIN_LABEL: Record<StartupItem['origin'], string> = {
  run: 'Registro (64 bits)',
  run32: 'Registro (32 bits)',
  'startup-folder': 'Pasta de inicialização',
  uwp: 'App da Store'
}

export const STARTUP_STATUS_LABEL: Record<StartupItem['status'], string> = {
  enabled: 'Ativado',
  disabled: 'Desativado'
}

export const IMPORTANCE_LEVELS: ImportanceLevel[] = ['critico', 'recomendado', 'opcional', 'inutil']

export const IMPORTANCE_LABELS: Record<
  ImportanceLevel,
  { label: string; subtitle: string; color: string; badge: string }
> = {
  critico: {
    label: 'CRITICO',
    subtitle: 'Sistema que precisa iniciar com o PC',
    color: '#EF4444',
    badge: 'bg-red-500/10 border-red-500/20 text-red-400'
  },
  recomendado: {
    label: 'Recomendado',
    subtitle: 'Ideal iniciar com o PC',
    color: '#F59E0B',
    badge: 'bg-amber-500/10 border-amber-500/20 text-amber-400'
  },
  opcional: {
    label: 'Opcional',
    subtitle: 'Sem grande diferença',
    color: '#3B82F6',
    badge: 'bg-blue-500/10 border-blue-500/20 text-blue-400'
  },
  inutil: {
    label: 'Inutil',
    subtitle: 'Melhor não iniciar com o PC',
    color: '#6B7280',
    badge: 'bg-slate-500/10 border-slate-500/20 text-slate-400'
  }
}
