// PRIMEIRO import: limpa `ELECTRON_RENDERER_URL` no app empacotado antes de
// qualquer janela ser criada (o Hub em dev exporta a URL DELE, e as janelas do
// Absolem acabavam carregando a página do Hub).
import './rendererEnv'
// Isola userData em smoke/teste antes de qualquer efeito colateral
// (crashReporter, logger, electron-store).
import './testUserData'
// Efeito colateral intencional: inicia o crashReporter local
// (uploadToServer: false) e registra os handlers de crash antes da avaliação de
// qualquer outro módulo do main.
import './crashReporting'
import { app, screen, Tray } from 'electron'
import { registerIpc } from './ipc'
import type { IpcContext } from './ipc'
import { setThemeFromRequest } from './ipc/theme'
import { isQuitting, markQuitting } from './quitState'
import { flushStore, getStoreSnapshot } from './store'
import { flushLogger, logger } from './logger'
import { startAbsolemSettingsFromEnv, stopAbsolemSettings } from './hubControl/settingsRuntime'
import { startAbsolemUiCommandFromEnv, stopAbsolemUiCommand } from './hubControl/uiCommandRuntime'
import { getUsageMeter, getGeminiEngine } from './gemini/instance'
import { getSearchRuntime } from './search/instance'
import { extractReadable } from './search/extract'
import { getActionsRuntime } from './actions/instance'
import { createTray } from './tray/tray'
import { isFirstRun, markFirstRunComplete } from './firstRun'
import { getMainWindow, showMainWindow } from './lifecycle'
import { shutdownApp } from './shutdown'
import { handleSecondInstance } from './singleInstance'
import { getOverlayWindow, isOverlayVisible } from './overlay/overlayWindow'
import {
  getOverlayStatus,
  initializeOverlay,
  showOverlay,
  toggleOverlay
} from './overlay/controller'
import { scheduleVisualCapture } from './visual/capture'

// O launcher pode nos iniciar com stdout/stderr ligados a um pipe e fechar
// esse pipe depois (o Hub em dev faz isso ao encerrar). Sem um listener de
// `error`, o `EPIPE: broken pipe, write` emitido pelo stream sobe como exceção
// não capturada e derruba o processo justo durante um `logger.info`. O handler
// vazio transforma a falha de escrita em silêncio: log em arquivo continua.
process.stdout.on('error', () => {})
process.stderr.on('error', () => {})

// Referência viva obrigatória: o GC do Node destrói o ícone da bandeja se a
// instância só existir em variável local.
let tray: Tray | null = null

// Sandbox do Chromium para TODOS os renderers. Precisa ser chamado antes de
// `app.whenReady`; as três janelas também declaram `sandbox:true` no
// webPreferences, mas esta chamada fecha a porta para uma janela futura que
// esqueça a flag. O preload usa só contextBridge/ipcRenderer, compatível com
// sandbox.
app.enableSandbox()

/**
 * Contexto dos módulos IPC. A janela é lida por getter (criada sob demanda em
 * lifecycle.ts) e o overlay agora devolve a janela real (task 02).
 */
const ctx: IpcContext = {
  getMainWindow,
  getOverlayWindow,
  getStoreSnapshot,
  isQuitting
}

/** Balão da bandeja; falha de plataforma nunca derruba o app. */
function showTrayBalloon(content: string): void {
  if (!tray) return
  try {
    tray.displayBalloon({ title: 'Absolem', content })
  } catch (err) {
    logger.warn('tray', 'falha ao exibir balão da bandeja', err)
  }
}

/**
 * "Configurações" abre a janela principal na rota `#settings`. A janela é a
 * mesma da fundação (task 00) e agora carrega a aba Aparência.
 */
function openSettings(): void {
  showMainWindow()
}

function requestQuit(): void {
  shutdownApp(ctx, 'tray')
}

// Instância única: o lock é pedido antes de qualquer bootstrap. Sem o lock a
// segunda instância encerra sem criar janela, sem IPC e sem tocar no disco.
const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    handleSecondInstance({
      showOverlay,
      notify: () => showTrayBalloon('Absolem já está em execução.'),
      isQuitting
    })
  })
} else {
  app.quit()
}

void app.whenReady().then(() => {
  // Lock negado: o app.quit() acima já encerra; nada de bootstrap.
  if (!gotSingleInstanceLock) return

  // Precisa vir antes da bandeja: displayBalloon depende do AppUserModelId.
  app.setAppUserModelId('com.kolnd.absolem')

  const hidden = process.argv.includes('--hidden')
  logger.info('lifecycle', `iniciando (${hidden ? '--hidden' : 'normal'})`)

  registerIpc(ctx)

  tray = createTray({
    showOverlay,
    toggleOverlay,
    openSettings,
    quit: requestQuit
  })
  logger.info('lifecycle', 'bandeja criada')
  // Energia sempre avisa por balão; a bandeja nasce depois do runtime de ações.
  getActionsRuntime()?.setNotifier(showTrayBalloon)

  // Controle local (task v1.4.5/03): sem os segredos do processo pai nada sobe.
  void startAbsolemSettingsFromEnv().catch((err: unknown) => {
    logger.warn('hubControl', 'falha ao iniciar o canal de configurações', err)
  })
  void startAbsolemUiCommandFromEnv().catch((err: unknown) => {
    logger.warn('hubControl', 'falha ao iniciar o canal de comandos UI', err)
  })

  // screen/globalShortcut exigem app pronto: o controlador só nasce aqui.
  // No harness visual o auto-hide por tela cheia é desligado: o ambiente de
  // captura pode ter uma janela fullscreen e esconderia o overlay no meio.
  initializeOverlay(
    ctx,
    process.env.ABSOLEM_VISUAL_DIR && !app.isPackaged ? { hideOnFullscreen: false } : {}
  )

  if (isFirstRun()) {
    logger.info('lifecycle', 'firstRun: true')
    showTrayBalloon('Absolem está na bandeja. Botão direito > Abrir Overlay.')
    // Primeira configuração sem chave: abre direto em "Chave e custo".
    if (!hidden && !getGeminiEngine().isConfigured()) {
      logger.info('lifecycle', 'firstRun: abrindo Configurações na aba Chave e custo')
      showMainWindow('key')
    }
    try {
      markFirstRunComplete()
    } catch (err) {
      logger.warn('firstRun', 'falha ao gravar a flag de primeira execução', err)
    }
  }

  // Smoke/harness de desenvolvimento (task 20): vive em `dev/smoke.ts`, só é
  // baixado quando `import.meta.env.DEV` é true e recebe as dependências do
  // boot por parâmetro. O build de produção substitui o teste por `false` e o
  // Rollup remove o ramo inteiro — nenhum timer de smoke é registrado.
  if (import.meta.env.DEV) {
    void import('./dev/smoke').then(({ runDevSmoke }) =>
      runDevSmoke({
        isPackaged: () => app.isPackaged,
        getPrimaryWorkArea: () => screen.getPrimaryDisplay().workArea,
        logger,
        getStoreSnapshot,
        getOverlayWindow,
        getMainWindow,
        isOverlayVisible,
        getOverlayStatus,
        extractReadable,
        getUsageMeter,
        isGeminiConfigured: () => getGeminiEngine().isConfigured(),
        setTheme: (input) => setThemeFromRequest(ctx, input),
        showMainWindow,
        showOverlay,
        clickTray: () => {
          tray?.emit('click')
        },
        requestQuit
      })
    )
  }
  // Evidência visual (task 23): só existe com ABSOLEM_VISUAL_DIR e fora do
  // empacotado. Reaproveita o mesmo showOverlay da bandeja.
  scheduleVisualCapture(ctx, requestQuit)
})

if (gotSingleInstanceLock) {
  // Fechar a janela não encerra o app: ele continua na bandeja.
  app.on('window-all-closed', () => {})

  // `before-quit` é síncrono, mas o log e o config são gravados em lote de
  // forma assíncrona. Na primeira passada seguramos a saída, esperamos os
  // flushes (com teto de 3 s para nunca travar o encerramento) e só então
  // deixamos o app sair — a segunda passada não é mais interceptada.
  let flushingBeforeQuit = false
  app.on('before-quit', (event) => {
    markQuitting()
    if (flushingBeforeQuit) return
    flushingBeforeQuit = true
    event.preventDefault()
    const timeout = new Promise<void>((resolve) => {
      setTimeout(resolve, 3000).unref()
    })
    void Promise.race([
      Promise.allSettled([flushLogger(), flushStore()]).then(() => undefined),
      timeout
    ]).finally(() => app.quit())
  })

  // Cache de páginas é só memória; ao sair, nada permanece.
  app.on('will-quit', () => {
    getSearchRuntime()?.shutdown()
    void stopAbsolemSettings()
    void stopAbsolemUiCommand()
  })

  app.on('activate', () => {
    showMainWindow()
  })
}
