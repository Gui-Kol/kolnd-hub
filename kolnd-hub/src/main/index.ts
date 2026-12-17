// PRIMEIRO import: efeito colateral intencional — inicia o crashReporter local
// (uploadToServer: false) e registra os handlers de crash ANTES de qualquer
// outro módulo do main ser avaliado (ver src/main/crashReporting.ts).
import './crashReporting'
import { registerChildProcessCleanup } from './crashReporting'
import { app, shell, BrowserWindow, Tray, Menu, nativeImage, powerMonitor } from 'electron'
import { randomUUID } from 'node:crypto'
import { join, dirname } from 'path'
import { existsSync } from 'fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { ProcessManager, setBaseDir } from './processManager'
import { isFirstRun } from './firstRun'
import { registerSystemIpc } from './ipc/system'
import { registerSaudeWindowsIpc } from './ipc/saude-windows'
import { registerSaudeDiscosIpc } from './ipc/saude-discos'
import { registerSaudeTendenciaIpc } from './ipc/saudeTendencia'
import { mostrarAlertasSaude } from './saudeAlerts'
import { startSaudeHistorySampler, stopSaudeHistorySampler } from './saudeHistory'
import { registerAnaliseEspacoIpc } from './ipc/analiseEspaco'
import { registerPreJogoIpc } from './ipc/pre-jogo'
import { registerRedeDnsIpc } from './ipc/redeDns'
import { registerSpeedTestIpc } from './ipc/speedTest'
import { cancelSpeedTest } from './speedTest'
import { registerStartupIpc } from './ipc/startup'
import { registerLoginItemIpc } from './loginItem'
import { registerFirstRunIpc as registerFirstRunStatusIpc } from './ipc/firstRun'
import { registerFirstRunIpc as registerFirstRunInstallerIpc } from './firstRunInstaller'
import { registerConfigIpc, registerPrefsIpc, getConfigSnapshot, getUsageLogPrefs } from './store'
import { registerWingetIpc } from './wingetUpdater'
import { registerTempCleanerIpc } from './tempCleaner'
import { registerGameCachesIpc } from './ipc/gameCaches'
import { registerRamMonitorIpc } from './ramMonitor'
import { registerRamOptimizerIpc } from './ramOptimizer'
import { registerRamHistoryIpc } from './ramHistory'
import {
  registerRamAutoIpc,
  setRamAutoGamePaused,
  startRamAutoOptimizer,
  stopRamAutoOptimizer
} from './ramAutoOptimizer'
import { registerBenchmarkIpc } from './benchmark'
import {
  registerHwMonitorIpc,
  setHwPollingSystemSuspended,
  setHwPollingWindowVisible
} from './hwmon'
import { registerDisplayIpc } from './displaySettings'
import { registerPowerScheduleIpc } from './powerSchedule'
import { registerHudIpc } from './hud'
import { registerBigPictureIpc, toggleBigPicture } from './bigPicture'
import { registerFocusModeIpc } from './focusMode'
import { registerFpsIpc, startFpsCapture } from './fps'
import { registerUninstallIpc, isAnyUninstallInProgress } from './uninstaller'
import { registerGamesIpc, repairGameIconsIfNeeded, flushPlaytimeTracking } from './games'
import { registerCommandValidateIpc } from './commandValidate'
import { registerGameImportIpc } from './gameImport'
import { registerShellIpc, isAllowedExternalUrl } from './ipc/shell'
import { registerDialogIpc } from './ipc/dialog'
import { registerChatIpc } from './ipc/chat'
import { registerWindowIpc } from './ipc/window'
import { registerAppIpc } from './ipc/app'
import { registerKloudGamesIpc } from './ipc/kloudGames'
import { registerRemoteAccessIpc } from './ipc/remoteAccess'
import { registerProntidaoStreamingIpc } from './ipc/prontidaoStreaming'
import { registerUpdatesIpc } from './ipc/updates'
import { registerUninstallHubIpc } from './ipc/uninstall'
import { registerProgramasIpc } from './ipc/programas'
import { registerProcessEvents } from './ipc/processEvents'
import { registerProcessWatchIpc } from './ipc/processWatch'
import { registerGameSuspensionIpc } from './ipc/gameSuspension'
import { registerOrganizadorIpc } from './ipc/organizador'
import { registerHubPageReportIpc, startHubControl } from './control/register'
import { onGameSuspensionChange, startGameSuspension, stopGameSuspension } from './gameSuspension'
import { stopProcessWatch } from './processWatch'
import { registerDiagnosticIpc } from './ipc/diagnostic'
import { registerHardwareReportIpc } from './ipc/hardwareReport'
import { registerConfigTransferIpc } from './ipc/configTransfer'
import { registerUsageIpc } from './ipc/usage'
import { configureChatSession, configureWhatsAppSession, installChatGuards } from './chat'
import {
  appendUsageEvent,
  buildUsageEvent,
  setUsageEnabledProvider,
  setUsageRetentionProvider
} from './usageLog'
import type { IpcContext } from './ipc/lifecycle'
import { isQuitting, markQuitting } from './quitState'
import { logger } from './logger'
import { isEventLoopWatchdogEnabled, startEventLoopWatchdog } from './eventLoopWatchdog'
import { parseHubCliArgs } from './cliArgs'
import { enqueueTelemetryEvent, startTelemetry } from './telemetry'

/**
 * Hook de teste (E2E, task 04-4.1): isola o diretório userData (%APPDATA%\\kolnd-hub)
 * quando a env var `KOLDND_HUB_TEST_USERDATA` está definida (ex.: smoke do Playwright).
 * Deve rodar ANTES de qualquer `app.getPath('userData')` e de `app.whenReady()`.
 * Sem a env var não tem efeito algum — em produção o caminho padrão é usado.
 */
const testUserData = process.env.KOLDND_HUB_TEST_USERDATA
if (testUserData) {
  app.setPath('userData', testUserData)
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let stopEventLoopWatchdog: (() => void) | null = null
let stopGameSuspensionChange: (() => void) | null = null

// Registro de uso local (task logs-uso-detalhados): uma sessão por execução do
// Hub. O id é aleatório e nenhum dado sensível entra no arquivo.
const usageSessionId = randomUUID()
let usageSessionStartedAt: number | null = null
let usageSessionEnded = false

function startUsageSession(): void {
  usageSessionStartedAt = Date.now()
  appendUsageEvent(
    buildUsageEvent('session-start', { sessionId: usageSessionId, version: app.getVersion() })
  )
}

/** Fecha a sessão uma única vez (before-quit pode disparar mais de uma vez). */
function endUsageSession(): void {
  if (usageSessionEnded) return
  usageSessionEnded = true
  if (usageSessionStartedAt === null) return
  const durationSeconds = Math.max(0, Math.round((Date.now() - usageSessionStartedAt) / 1000))
  appendUsageEvent(buildUsageEvent('session-end', { sessionId: usageSessionId, durationSeconds }))
  void enqueueTelemetryEvent({
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    type: 'session_end',
    area: 'dashboard',
    action: 'close',
    version: app.getVersion()
  })
}
// Auto-restart (06-6.4) e log persistente (05-5.7): o ProcessManager NÃO importa
// o store — a preferência por app é resolvida aqui, via `getAppPrefs(appId)`, e
// injetada no launch. Default false nos dois (opt-in por app em
// Configurações → Gerenciador de títulos).
const processManager = new ProcessManager({
  getAppPrefs: (appId) => {
    const app = getConfigSnapshot().apps?.find((a) => a.id === appId)
    return {
      autoRestart: app?.autoRestart === true,
      persistLogs: app?.persistLogs === true
    }
  }
})

// Crash do main: os filhos do Hub (servidores, Kloud Games, ...) não podem ficar
// órfãos — o relançamento não os rastrearia e criaria uma segunda instância.
// O killAllSync roda de forma síncrona dentro do handler de uncaughtException.
registerChildProcessCleanup(() => processManager.killAllSync())

// Contexto compartilhado dos módulos IPC (ipc/*.ts): janela principal via
// getter (mainWindow é reassinado em createWindow) + o ProcessManager.
const ctx: IpcContext = {
  getMainWindow: () => mainWindow,
  processManager
}

// Instância única: o lock é pedido antes de qualquer bootstrap. Se outra
// instância já o segura, encerra imediatamente — sem criar janela/tray, sem
// registrar handlers de limpeza/desinstalação e sem tocar no disco.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (gotSingleInstanceLock) {
  app.on('second-instance', (_event, argv) => {
    // O parse é puro e barato; o handler nunca pode lançar (uma exceção aqui
    // derrubaria o processo inteiro). Toda a parte assíncrona fica no IIFE.
    const wantsBigPicture = parseHubCliArgs(argv).bigPicture
    void (async (): Promise<void> => {
      try {
        if (!mainWindow || mainWindow.isDestroyed()) {
          // Sem janela: recria já com a query `bigpicture=1` (o renderer entra
          // sozinho depois de carregar, sem depender do evento abaixo).
          createWindow(false, false, wantsBigPicture)
          return
        }
        const win = mainWindow
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
        if (!wantsBigPicture) return

        // Janela existente: normalmente o renderer já está montado e recebe o
        // evento. Se ainda estiver carregando (boot logo após o primeiro
        // clique), espera a carga; a reidratação por `bigPicture:status` cobre
        // o caso raro de o evento chegar antes da assinatura do React.
        await waitForWindowReady(win, false)
        const result = await toggleBigPicture(ctx)
        if (!result.ok) {
          logger.warn('bigPicture', `--bigpicture na segunda instância: ${result.error ?? 'falha'}`)
        }
      } catch (err) {
        logger.warn('bigPicture', 'falha ao abrir o Big Picture na segunda instância', err)
      }
    })()
  })
} else {
  app.quit()
}

/**
 * Espera a janela estar pronta para receber o evento do Big Picture. Janela
 * recém-criada também aguarda o primeiro `ready-to-show`; fechar/destruir
 * resolve para o handler nunca ficar pendurado esperando uma janela morta.
 */
function waitForWindowReady(win: BrowserWindow, waitForFirstShow: boolean): Promise<void> {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve()
  const loading = win.webContents.isLoadingMainFrame()
  let remaining = (waitForFirstShow ? 1 : 0) + (loading ? 1 : 0)
  if (remaining === 0) return Promise.resolve()

  return new Promise((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      resolve()
    }
    const settleOne = (): void => {
      remaining -= 1
      if (remaining <= 0) finish()
    }
    win.once('closed', finish)
    if (waitForFirstShow) win.once('ready-to-show', settleOne)
    if (loading) win.webContents.once('did-finish-load', settleOne)
  })
}

let postWindowWorkDone = false

/**
 * Reparo de ícones: fora do caminho crítico da janela. Roda uma vez por sessão,
 * depois de `ready-to-show`, mantendo os mesmos gates de versão/idempotência de
 * quando era aguardado antes de criar a janela.
 */
function runPostWindowWork(): void {
  if (postWindowWorkDone) return
  postWindowWorkDone = true
  logger.info('window', 'janela pronta: reparo de ícones em segundo plano')
  void repairGameIconsIfNeeded().then((repaired) => {
    logger.info('games', `reparo de ícones pós-abertura concluído (${repaired} regravado(s))`)
  })
}

function createWindow(
  isFirstRunMode = false,
  startHidden = false,
  startBigPicture = false
): BrowserWindow {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0a0a0f',
    // A mesma arte legível da bandeja também identifica a janela e a barra de tarefas.
    icon: trayIconPath(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Só a janela principal pode criar o <webview> do Chat; o guest recebe
      // `webviewTag: false` em `installChatGuards` (ver src/main/chat.ts).
      webviewTag: true
    }
  })

  // Valida o src, remove o preload e força isolamento/sandbox no guest.
  installChatGuards(mainWindow)

  // O polling do monitor só roda com alguém olhando: X para a bandeja oculta a
  // janela e pausa o timer (o HUD, se visível, mantém). `--hidden` nasce oculta
  // e o estado inicial precisa refletir isso — `show` só dispara ao aparecer.
  setHwPollingWindowVisible(false)
  mainWindow.on('show', () => setHwPollingWindowVisible(true))
  mainWindow.on('hide', () => setHwPollingWindowVisible(false))

  mainWindow.on('ready-to-show', () => {
    // --hidden (autostart do Hub no Windows): a janela fica viva e oculta —
    // a bandeja a exibe via "Abrir Kolnd Hub"/clique.
    if (!startHidden) mainWindow!.show()
    // Trabalho best-effort que não precisa estar no caminho da primeira
    // pintura (reparo de ícones) roda aqui, uma vez por sessão, DEPOIS que a
    // janela já está pronta.
    runPostWindowWork()
  })

  // X do title bar, Alt+F4 e o close do SO ocultam para a bandeja em vez de
  // encerrar. O fechamento real só passa quando o Sair explícito (Mais →
  // Encerrar Hub ou Sair da bandeja) marcou `isQuitting()`. O handler vive
  // AQUI (dentro de createWindow) porque em `whenReady` a janela ainda não
  // existe — era o bug que deixava o Alt+F4 sem interceptação.
  mainWindow.on('close', (event) => {
    if (isQuitting()) return
    event.preventDefault()
    // Desinstalação destrutiva: X/Alt+F4 fica inerte (não oculta, não encerra).
    if (isAnyUninstallInProgress()) return
    logger.info('window', 'janela ocultada para a bandeja')
    mainWindow?.hide()
  })

  // Desligamento/logoff do Windows: marca a saída antes de o close ser
  // interceptado, para não segurar o shutdown do SO.
  mainWindow.on('session-end', markQuitting)
  // `query-session-end` (Windows) existe no runtime do Electron, mas ainda não
  // está nas typings do Electron 28; registra via EventEmitter mínimo.
  ;(mainWindow as unknown as NodeJS.EventEmitter).on('query-session-end', markQuitting)

  // Diagnóstico de UI travada: o Chromium emite `unresponsive` quando o
  // renderer fica segundos sem processar o event loop (ex.: carga pesada de
  // CPU). Antes disso o sintoma só aparecia como "o Hub parou de funcionar"
  // sem nenhuma pista no log.
  mainWindow.on('unresponsive', () => {
    logger.warn('window', 'janela não respondeu (renderer ocupado)')
  })
  mainWindow.on('responsive', () => {
    logger.info('window', 'janela voltou a responder')
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url)) {
      shell.openExternal(details.url)
    } else {
      logger.warn('window', `setWindowOpenHandler: bloqueado esquema não permitido: ${details.url}`)
    }
    return { action: 'deny' }
  })

  // Bloqueia navegação in-window (clique em link, redirect, meta refresh,
  // injeção de script): a janela seguiria com o preload exposto no contexto
  // remoto. Em dev, permite apenas a origem do dev server (HMR do
  // electron-vite); em produção (loadFile), bloqueia tudo.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      try {
        if (new URL(url).origin === new URL(process.env['ELECTRON_RENDERER_URL']).origin) {
          return
        }
      } catch {
        // URL inválida: cai no bloqueio padrão abaixo.
      }
    }
    event.preventDefault()
    logger.warn('window', `will-navigate bloqueado: ${url}`)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL(process.env['ELECTRON_RENDERER_URL'])
    if (isFirstRunMode) url.searchParams.set('first-run', '1')
    // --bigpicture: o renderer lê a query e pede a entrada uma única vez,
    // depois que o shell terminou de carregar (ver App.tsx).
    if (startBigPicture) url.searchParams.set('bigpicture', '1')
    mainWindow.loadURL(url.toString())
  } else {
    const htmlPath = join(__dirname, '../renderer/index.html')
    const query: Record<string, string> = {}
    if (isFirstRunMode) query['first-run'] = '1'
    if (startBigPicture) query.bigpicture = '1'
    if (Object.keys(query).length > 0) {
      mainWindow.loadFile(htmlPath, { query })
    } else {
      mainWindow.loadFile(htmlPath)
    }
  }

  return mainWindow
}

/**
 * Caminho do ícone compartilhado pela janela/barra de tarefas e pela bandeja
 * (resources/tray-icon.png, 32×32, com variante HiDPI detectada pelo Electron).
 * Mesmo padrão de `getKloudGamesDir()`: resourcesPath em produção (o arquivo
 * chega à raiz de resources/ via extraResources no electron-builder.yml),
 * cwd/resources em dev.
 */
function trayIconPath(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'tray-icon.png')
  }
  return join(process.cwd(), 'resources', 'tray-icon.png')
}

/**
 * Mostra/foca a janela principal para a bandeja e o `activate`. Se a janela
 * foi destruída (não é o caminho normal — o X só oculta), recria para não
 * deixar o app vivo sem interface.
 */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = null
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/**
 * Bloqueio de tela e suspensão do PC: ninguém está olhando os números. O polling
 * do monitor para sem perder os consumidores e, ao voltar (`unlock-screen` /
 * `resume`), faz uma coleta imediata antes de reagendar. Idempotente — o Windows
 * pode emitir `unlock-screen` e `resume` juntos.
 */
function registerPowerMonitorWiring(): void {
  powerMonitor.on('lock-screen', () => setHwPollingSystemSuspended(true))
  powerMonitor.on('suspend', () => setHwPollingSystemSuspended(true))
  powerMonitor.on('unlock-screen', () => setHwPollingSystemSuspended(false))
  powerMonitor.on('resume', () => setHwPollingSystemSuspended(false))
}

function createTray(): void {
  // Ícone da bandeja como asset em disco (não mais blob base64 inline). Se o
  // arquivo não existir, usa imagem vazia + aviso no log — o app nunca cai
  // por causa do ícone.
  const iconPath = trayIconPath()
  let icon = nativeImage.createEmpty()
  if (existsSync(iconPath)) {
    icon = nativeImage.createFromPath(iconPath)
  } else {
    logger.warn('tray', `ícone da bandeja não encontrado em ${iconPath}; usando imagem vazia`)
  }

  tray = new Tray(icon)

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Abrir Kolnd Hub',
      click: (): void => {
        showMainWindow()
      }
    },
    { type: 'separator' },
    {
      label: 'Sair',
      click: async (): Promise<void> => {
        // Durante uma desinstalação destrutiva, o tray não encerra o app
        // (nem mata processos no meio do msiexec/wipe).
        if (isAnyUninstallInProgress()) return
        // Sair explícito: libera o close interceptado antes de encerrar.
        markQuitting()
        // Espera a saída real dos filhos (killAll tem deadline próprio, então
        // nunca trava o quit) e só então pede o quit ao Electron.
        await processManager.killAll()
        app.quit()
      }
    }
  ])

  tray.setToolTip('Kolnd Hub')
  tray.setContextMenu(contextMenu)
  tray.on('click', () => {
    showMainWindow()
  })
}

app.whenReady().then(async () => {
  // Sem o lock, o app já recebeu app.quit() e não faz bootstrap nenhum.
  if (!gotSingleInstanceLock) return
  electronApp.setAppUserModelId('com.kolnd.hub')

  // Guarda de regressão: detecta stalls do main (ex.: sync pesado em IPC) e
  // registra em `perf`. Desligado no app empacotado, salvo log em debug.
  stopEventLoopWatchdog = startEventLoopWatchdog({
    enabled: isEventLoopWatchdogEnabled(app.isPackaged)
  })

  // Relative paths in Settings resolve from the project root in dev and from
  // the installation directory once packaged (never from an inherited cwd).
  setBaseDir(is.dev ? process.cwd() : dirname(app.getPath('exe')))

  // Registra os canais IPC da tela de primeira execução.
  registerFirstRunInstallerIpc(() => mainWindow)

  // Registra os canais IPC da config persistente (electron-store).
  registerConfigIpc()

  // Registra os canais IPC das preferências do Hub (ex.: iniciar o Kloud Games junto).
  registerPrefsIpc()
  // Telemetria remota: opt-in e isolada do caminho crítico de inicialização.
  await startTelemetry(() => mainWindow)

  // Registro de uso local: a preferência (ligado/desligado + retenção) decide
  // se os eventos são gravados. Precisa estar pronto antes do session-start.
  setUsageEnabledProvider(() => getUsageLogPrefs().enabled)
  setUsageRetentionProvider(() => getUsageLogPrefs().retentionDays)
  startUsageSession()
  void enqueueTelemetryEvent({
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    type: 'session_start',
    area: 'dashboard',
    action: 'open',
    version: app.getVersion()
  })

  // Registra os canais IPC de exportação/importação da configuração (07-7.6).
  registerConfigTransferIpc(ctx)

  // Registra os canais IPC do autostart do próprio Hub no Windows (--hidden).
  registerLoginItemIpc()

  // Registra os canais IPC do winget (listagem de atualizações).
  registerWingetIpc()

  // Registra os canais IPC da limpeza de arquivos temporários.
  registerTempCleanerIpc()

  // Registra os canais IPC dos caches de jogos (Meu PC → Saúde → Limpeza).
  registerGameCachesIpc()

  // Registra o canal IPC do monitor de memória (aba Memória em Meu PC).
  registerRamMonitorIpc()

  // Registra os canais IPC das otimizações de memória por clique (working sets
  // sem UAC e standby list com UAC).
  registerRamOptimizerIpc()

  // Leitura do histórico das últimas limpezas de RAM (automáticas e manuais).
  registerRamHistoryIpc()

  // Registra a otimização automática de RAM (somente trim, sem UAC) e aplica
  // a preferência persistida — desligada por padrão.
  registerRamAutoIpc()
  startRamAutoOptimizer()

  // Registra os canais IPC do benchmark de CPU e do teste de estresse.
  registerBenchmarkIpc()

  // Registra os canais IPC do monitor de hardware (aba Monitor em Meu PC).
  registerHwMonitorIpc(ctx)

  // Suspensão do polling do monitor quando a tela bloqueia ou o PC suspende.
  registerPowerMonitorWiring()

  // Registra os canais IPC de escala/resolução de tela (aba Vídeo e energia em Meu PC).
  registerDisplayIpc(ctx)

  // Registra os canais IPC do desligamento programado (aba Vídeo e energia em
  // Meu PC): o timer é do Windows via shutdown.exe, vale com o Hub fechado.
  registerPowerScheduleIpc()

  // Registra os atalhos globais (HUD, Big Picture e modo foco) e os canais IPC
  // da sobreposição: janela transparente always-on-top. Restaura as
  // preferências persistidas; é o único dono de `globalShortcut`.
  registerHudIpc(ctx)

  // Registra o modo foco no main: estado persistido, IPC `focus:*` e o gate de
  // notificações. O atalho de foco usa o mesmo `ctx` do registro acima.
  registerFocusModeIpc(ctx)

  // Registra os canais IPC do Big Picture: tela cheia no monitor escolhido,
  // snapshot/restauração da janela e evento de saída da tela cheia pelo SO.
  registerBigPictureIpc(ctx)

  // Captura de FPS: heartbeat/leitura (Hub aberto) + canais `fps:*` do Monitor.
  // A tarefa elevada só é instalada no primeiro atalho (T5), nunca aqui.
  startFpsCapture()
  registerFpsIpc()

  // Registra os canais IPC da biblioteca de jogos.
  registerGamesIpc()

  // Registra o canal IPC único da busca de jogos (Steam + Epic + Minecraft).
  registerGameImportIpc()

  // Registra os canais IPC de validação de linha de comando (Configurações).
  registerCommandValidateIpc()

  // Registra os canais IPC de shell (abrir navegação externa/caminhos).
  registerShellIpc(ctx)

  // Registra os canais IPC de sistema (nome do PC, processos em execução).
  registerSystemIpc(ctx)

  // Registra os canais IPC da Saúde do Windows (DISM + SFC, UAC único).
  registerSaudeWindowsIpc(ctx)

  // Registra os canais IPC da Saúde dos discos (leitura básica + UAC opcional).
  registerSaudeDiscosIpc()

  // Canais IPC da Tendência de saúde (histórico + opt-in dos alertas).
  registerSaudeTendenciaIpc()

  // Amostrador único de saúde (30 min, com coleta no boot): usa o hwmon direto
  // e a leitura básica/cache admin dos discos — nunca abre UAC. Respeita a
  // desinstalação e a suspensão por jogo (coleta ao retomar). A notificação é
  // opt-in e agregada; o clique abre Meu PC → Saúde.
  startSaudeHistorySampler({
    notify: (tipos) =>
      mostrarAlertasSaude(tipos, () =>
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      )
  })

  // Registra a análise de espaço (varredura somente leitura em Saúde → Discos).
  registerAnaliseEspacoIpc()

  // Registra os canais IPC do checklist pré-jogo (somente leitura).
  registerPreJogoIpc()

  // Registra os canais IPC da Rede e DNS (teste neutro + aplicar/desfazer com UAC).
  registerRedeDnsIpc()

  // Teste de velocidade sob demanda (download/upload neutros; sem persistência).
  registerSpeedTestIpc(ctx)

  // Registra os canais IPC de inicialização do PC (startup).
  registerStartupIpc(ctx)

  // Registra os canais IPC de check/markComplete da primeira execução.
  registerFirstRunStatusIpc(ctx)

  // Registra os canais IPC de diálogos nativos (pick-path).
  registerDialogIpc(ctx)

  // Registra os canais IPC de controles de janela (minimize/maximize/close).
  registerWindowIpc(ctx)

  // Registra a resposta do seletor de compartilhamento de tela do Chat.
  registerChatIpc(ctx)

  // Registra os canais IPC de gestão de programas (launch/stop/status/logs/shutdown).
  registerAppIpc(ctx)

  // Registra os canais IPC do Kloud Games (launch/status).
  registerKloudGamesIpc(ctx)

  // Registra os canais IPC do acesso remoto (status/instalar/abrir/copiar).
  registerRemoteAccessIpc(ctx)

  // Registra o canal da prontidão para streaming (somente leitura, sem alvo persistido).
  registerProntidaoStreamingIpc(ctx)

  // Registra os canais IPC de atualização do app (GitHub Releases).
  registerUpdatesIpc(ctx)

  // Registra o canal IPC de desinstalação do próprio Hub (uninstall:hub).
  registerUninstallHubIpc(ctx)

  // Registra os canais da aba Programas (listar, desinstalar em lote/resíduos)
  // em Meu PC. Enumeram só o registro Uninstall e nunca aceitam comandos livres.
  registerProgramasIpc()

  // Reencaminha os eventos do ProcessManager para o renderer (status/output).
  registerProcessEvents(ctx)

  // Agendador único das consultas de processos (Dashboard/Biblioteca assinam).
  registerProcessWatchIpc(ctx)

  // Suspensão de tarefas durante o jogo: assina o MESMO snapshot do agendador
  // (sem segundo timer), respeita a preferência e expõe get/set no IPC.
  startGameSuspension(ctx)
  registerGameSuspensionIpc()

  // Organizador: CRUD, plano e revisões. A fonte da verdade é o store; toda
  // escrita publica `organizador:changed` para a UI/Absolem recarregarem.
  registerOrganizadorIpc(ctx)
  // Página atual para o `hub.status` do controle local (o renderer reporta).
  registerHubPageReportIpc()
  // Nas transições: pausa/retoma a limpeza automática de RAM e flusha o tempo
  // de jogo (nunca deixar segundos pendentes por causa da suspensão). FPS,
  // HUD, hwmon e playtime continuam; só o trabalho automático é evitado.
  stopGameSuspensionChange = onGameSuspensionChange((status) => {
    setRamAutoGamePaused(status.suspended)
    try {
      flushPlaytimeTracking()
    } catch (error) {
      logger.warn('games', 'Falha ao salvar tempo de jogo na transição de suspensão:', error)
    }
  })

  // Registra o canal IPC de exportação de diagnóstico (diagnostic:export).
  registerDiagnosticIpc(ctx)

  // Registra o canal IPC do relatório de hardware (TXT/JSON por diálogo nativo).
  registerHardwareReportIpc(ctx)

  // Registra os canais IPC do registro de uso local (ler/resumir/exportar/limpar).
  registerUsageIpc(ctx)

  // Registra os canais IPC de desinstalação (Kloud Games via msiexec + status do Hub).
  registerUninstallIpc(() => mainWindow)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Sessão do <webview> do Chat: permissões restritas à origem do site. Precisa
  // existir antes do primeiro attach (a janela é criada logo abaixo). O getter
  // da janela é usado só pelo seletor de compartilhamento de tela.
  configureChatSession(ctx.getMainWindow)
  // Sessão do WhatsApp Web: partição própria, permissões e downloads só na
  // origem exata. Nenhum cookie é compartilhado com `persist:golive`.
  configureWhatsAppSession(ctx.getMainWindow)

  const firstRun = isFirstRun()
  const cli = parseHubCliArgs(process.argv)
  // --hidden: o Windows lança o Hub com essa flag (args registrados no Run,
  // ver loginItem.ts) para subir direto para a bandeja. Ignorado na primeira
  // execução — o wizard de onboarding sempre aparece.
  // --bigpicture vence --hidden: a janela precisa aparecer para a tela cheia.
  const startHidden = cli.hidden && !firstRun && !cli.bigPicture
  // --bigpicture também é ignorado na primeira execução: o wizard de onboarding
  // é a única tela válida antes de completar o setup.
  const startBigPicture = cli.bigPicture && !firstRun
  if (startHidden) {
    logger.info('window', 'Iniciado com --hidden: janela oculta, apenas a bandeja')
  }
  if (startBigPicture) {
    logger.info('window', 'Iniciado com --bigpicture: abrindo direto no Big Picture')
  } else if (cli.bigPicture && firstRun) {
    logger.info('window', '--bigpicture ignorado na primeira execução')
  }

  // A janela abre JÁ: o reparo de ícones roda depois do `ready-to-show`
  // (ver runPostWindowWork), fora do caminho da primeira pintura.
  createWindow(firstRun, startHidden, startBigPicture)
  createTray()

  // Controle local do Absolem (task 03): só depois de a janela principal
  // existir. Falha no pipe não impede o Hub de funcionar — mas nunca fica
  // muda: o catch registra qualquer falha inesperada de subida do canal.
  void startHubControl(ctx).catch((err: unknown) => {
    logger.error(
      'control',
      'falha inesperada ao iniciar o controle local; o Hub segue sem o canal',
      err
    )
  })
})

// Handlers de ciclo de vida: só quando esta é a instância primária. No
// caminho de lock negado, app.quit() roda sem disparar before-quit/limpeza.
if (gotSingleInstanceLock) {
  app.on('window-all-closed', () => {
    // Don't quit — hide to system tray
  })

  app.on('before-quit', () => {
    // Fecha o app no meio de um teste de velocidade: derruba a transferência.
    cancelSpeedTest()
    // Cancela o timer da otimização automática antes de qualquer limpeza.
    stopRamAutoOptimizer()
    // Para o amostrador de saúde (timer + assinatura de suspensão por jogo).
    stopSaudeHistorySampler()
    // Desmonta a suspensão por jogo (consumidor/assinaturas) sem emitir
    // retomada — o app está saindo.
    stopGameSuspensionChange?.()
    stopGameSuspensionChange = null
    stopGameSuspension()
    // Qualquer app.quit() (Sair, OS, Playwright) libera o close real da janela.
    markQuitting()
    // Tempo de jogo pendente: flush síncrono no store. Durante a desinstalação
    // destrutiva NÃO grava (o fluxo pode estar apagando o userData; o
    // travamento do app continua intacto).
    if (!isAnyUninstallInProgress()) {
      try {
        flushPlaytimeTracking()
      } catch (err) {
        logger.warn('games', 'Falha ao salvar tempo de jogo na saída:', err)
      }
      // Sessão do registro de uso: duração total + fechamento (uma única vez).
      try {
        endUsageSession()
      } catch (err) {
        logger.warn('usageLog', 'Falha ao fechar a sessão de uso na saída:', err)
      }
    }
    // Aqui a opção mais simples e determinística é o kill SÍNCRONO: o quit do
    // Electron não espera promises e preventDefault + espera assíncrona poderia
    // prender a saída se um filho travasse. taskkill /T /F leva poucos ms e
    // garante que nenhum filho sobreviva ao Hub. O tray já esperou o killAll()
    // normal antes de chamar app.quit(); esta chamada cobre os demais caminhos.
    processManager.killAllSync()
  })

  app.on('will-quit', () => {
    // Para o timer único de processos: nenhuma consulta durante a saída.
    stopProcessWatch()
    // Para o watchdog do event loop (timer unref, mas sai limpo).
    stopEventLoopWatchdog?.()
    stopEventLoopWatchdog = null
  })

  app.on('activate', () => {
    // Janela oculta na bandeja → reexibe; sem janela → recria.
    showMainWindow()
  })
}
