// Guardas do `<webview>` da página Chat (Go Live).
//
// O site é de terceiros: roda na própria partição (`persist:golive`), com
// preload removido e Node desligado, e só a origem `golive.nemtudo.me` recebe
// permissões de mídia/tela. Navegação para fora do site vai para o navegador
// do sistema; esquemas desconhecidos são bloqueados. Nada disso expõe
// `window.api` ao guest — ele é outro WebContents, sem preload do Hub.
import { randomUUID } from 'node:crypto'
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  Menu,
  session,
  shell,
  type ContextMenuParams,
  type DesktopCapturerSource,
  type DownloadItem,
  type Event as ElectronEvent,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import {
  buildChatContextMenuModel,
  CHAT_DISPLAY_REQUEST_TIMEOUT_MS,
  CHAT_DISPLAY_THUMBNAIL_HEIGHT,
  CHAT_DISPLAY_THUMBNAIL_WIDTH,
  CHAT_DOWNLOAD_MAX_BYTES,
  CHAT_PARTITION,
  ChatDisplayRequestRegistry,
  CHAT_UNREAD_NONE,
  classifyChatNavigation,
  formatChatDownloadSize,
  isChatPermissionAllowed,
  isChatUrl,
  isCopyableChatLink,
  normalizeChatDisplaySources,
  normalizeChatLastPath,
  parseChatUnread,
  redactChatUrl,
  resolveChatPopup,
  runChatDownloadFlow,
  validateChatDisplayResponse,
  type ChatDisplayRequestPayload,
  type ChatContextMenuItemId,
  type ChatDownloadRejection,
  type ChatUnread
} from '../shared/chat'
import { shouldBlockChatRequest } from '../shared/chatAdBlock'
import { isAllowedExternalUrl } from './ipc/shell'
import { logger } from './logger'
import { getChatPrefs, setChatAdBlock as setChatAdBlockPreference, setChatLastPath } from './store'

let chatSessionConfigured = false

/**
 * Estado vivo do bloqueador de anúncios do Chat. Lido de `chatPrefs` ao
 * configurar a sessão; o handler consulta a cada requisição. O contador é só
 * agregado e em memória: nunca vai ao disco nem guarda URL/domínio visitado.
 */
let chatAdBlockEnabled = true
let chatAdBlockBlocked = 0

/** Contador agregado de requisições bloqueadas nesta execução do Hub. */
export function getChatAdBlockStats(): { blocked: number } {
  return { blocked: chatAdBlockBlocked }
}

/** Zera o contador (limpeza da sessão/recriação do guest não acumula lixo). */
export function resetChatAdBlockStats(): void {
  chatAdBlockBlocked = 0
}

/**
 * Persiste o toggle e atualiza o estado lido pelo `webRequest`. Em caso de
 * falha do store o estado em memória não muda: o que a UI mostra continua
 * sendo o que o bloqueador realmente aplica.
 */
export function setChatAdBlock(enabled: boolean): { success: boolean; error?: string } {
  const result = setChatAdBlockPreference(enabled)
  if (result.success) chatAdBlockEnabled = enabled
  return result
}

/**
 * Pedidos de compartilhamento de tela aguardando resposta do renderer. O
 * callback do Electron só pode ser chamado uma vez; o registry garante isso e
 * limpa a entrada no timeout, no cancelamento e na escolha da fonte.
 */
const pendingDisplayRequests = new ChatDisplayRequestRegistry<DesktopCapturerSource>()

/**
 * Último valor de não lidas publicado para o renderer. O main só reenvia
 * quando a contagem/indicador muda; o título (que pode conter nome de grupo ou
 * canal) nunca atravessa o IPC nem vai para o log.
 */
let lastPublishedChatUnread: ChatUnread = CHAT_UNREAD_NONE

function publishChatUnread(window: BrowserWindow, next: ChatUnread): void {
  if (
    next.count === lastPublishedChatUnread.count &&
    next.hasUnread === lastPublishedChatUnread.hasUnread
  ) {
    return
  }
  try {
    window.webContents.send('chat:unread', next)
    lastPublishedChatUnread = next
  } catch (err: unknown) {
    logger.warn(
      'chat',
      `falha ao atualizar o contador de não lidas: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

/** Loopback de áudio do sistema só existe no Windows (Electron 28). */
function isDisplayAudioAvailable(): boolean {
  return process.platform === 'win32'
}

/** `true` quando a origem requisitante é exatamente o Go Live (https). */
function isChatOrigin(raw: string | undefined | null): boolean {
  return typeof raw === 'string' && isChatUrl(raw)
}

// A política pura (`isChatPermissionAllowed`) fica em `shared/chat.ts` e é
// testada separadamente: allowlist + origem exata do site, nada mais.

// ── Downloads do Chat ───────────────────────────────────────────────────────
//
// Nada é salvo automaticamente: o item é pausado, validado no main e só
// continua depois de uma confirmação explícita, com o caminho escolhido no
// diálogo do sistema. Nome/tamanho podem ir para o log; URL e caminho completo
// nunca.

/** Usa a janela principal validada (ou a focada, se a principal sumiu). */
function resolveChatDownloadWindow(
  getMainWindow: () => BrowserWindow | null
): BrowserWindow | null {
  const main = getMainWindow()
  if (main && !main.isDestroyed()) return main

  const focused = BrowserWindow.getFocusedWindow()
  return focused && !focused.isDestroyed() ? focused : null
}

/** Lê uma propriedade do `DownloadItem` sem deixar exceção escapar do evento. */
function readChatDownloadValue<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

/** Mensagem em pt-BR para o motivo da recusa (sem URL/caminho). */
function describeChatDownloadRejection(reason: ChatDownloadRejection): string {
  switch (reason) {
    case 'url':
      return 'O arquivo veio de um endereço não permitido. O Chat só salva downloads http ou https.'
    case 'name':
      return 'O nome do arquivo é inválido ou reservado pelo Windows. O download foi bloqueado.'
    case 'size':
      return `O arquivo passa do limite de ${formatChatDownloadSize(CHAT_DOWNLOAD_MAX_BYTES)}.`
  }
}

/** Mensagem nativa no main; nunca abre o arquivo nem mostra o caminho completo. */
function showChatDownloadMessage(
  window: BrowserWindow,
  type: 'info' | 'warning' | 'error',
  message: string,
  detail: string
): void {
  if (window.isDestroyed()) return
  void dialog
    .showMessageBox(window, {
      type,
      message,
      detail,
      buttons: ['OK'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    .catch((err: unknown) => {
      logger.warn(
        'chat',
        `falha ao mostrar mensagem de download: ${err instanceof Error ? err.message : String(err)}`
      )
    })
}

/**
 * Fluxo de um download disparado pelo guest. Pausa antes de qualquer diálogo,
 * valida esquema/nome/tamanho e pede confirmação + caminho ao usuário. Sem
 * janela para confirmar, o download é cancelado; o fluxo tem timeout para não
 * deixar o item pausado para sempre.
 */
function handleChatDownload(item: DownloadItem, getMainWindow: () => BrowserWindow | null): void {
  const window = resolveChatDownloadWindow(getMainWindow)
  if (!window) {
    try {
      item.cancel()
    } catch {
      // Item já destruído: não há o que cancelar.
    }
    logger.warn('chat', 'download cancelado: sem janela principal para confirmar')
    return
  }

  const rawUrl = readChatDownloadValue(() => item.getURL(), '')
  const filename = readChatDownloadValue(() => item.getFilename(), '')
  const totalBytes = readChatDownloadValue(() => item.getTotalBytes(), -1)

  void runChatDownloadFlow({
    // `isAllowedExternalUrl` é a allowlist do Hub; o fluxo ainda exige
    // http/https, então `mailto:` e esquemas internos do guest também caem.
    url: isAllowedExternalUrl(rawUrl) ? rawUrl : '',
    filename,
    totalBytes,
    ports: {
      pause: () => item.pause(),
      cancel: () => item.cancel(),
      resume: () => item.resume(),
      setSavePath: (filePath) => item.setSavePath(filePath),
      watchDone: (handler) => item.once('done', (_event, state) => handler(state))
    },
    confirmSave: async ({ name, size }) => {
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Download do Chat',
        message: 'O Chat quer salvar este arquivo. Confiar?',
        detail: `${name}\nTamanho: ${size}`,
        buttons: ['Salvar…', 'Cancelar'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      })
      return result.response === 0
    },
    choosePath: async (defaultName) => {
      const result = await dialog.showSaveDialog(window, {
        title: 'Salvar arquivo do Chat',
        defaultPath: defaultName,
        buttonLabel: 'Salvar',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      })
      return result.canceled || !result.filePath ? null : result.filePath
    },
    onRejected: (reason) => {
      logger.info('chat', `download bloqueado (motivo: ${reason})`)
      showChatDownloadMessage(
        window,
        'warning',
        'Download bloqueado',
        describeChatDownloadRejection(reason)
      )
    },
    onValidated: ({ name, totalBytes: size }) => {
      logger.info(
        'chat',
        `download aguardando confirmação: ${name} (${formatChatDownloadSize(size)})`
      )
    },
    onSaved: (name) => {
      logger.info('chat', `download concluído: ${name}`)
      showChatDownloadMessage(
        window,
        'info',
        'Arquivo salvo',
        `"${name}" foi salvo no local escolhido.`
      )
    },
    onError: (message) => {
      logger.warn('chat', `download não concluído: ${message}`)
      showChatDownloadMessage(window, 'error', 'Não foi possível salvar o arquivo', message)
    }
  })
}

/**
 * Configura a sessão da partição do Chat: permissões restritas à origem do
 * site, compartilhamento de tela pela tela primária e downloads somente com
 * confirmação explícita. Idempotente — o bootstrap chama uma vez, mas chamadas
 * repetidas não re-registram handlers.
 */
export function configureChatSession(getMainWindow: () => BrowserWindow | null): void {
  if (chatSessionConfigured) return
  chatSessionConfigured = true

  const chatSession = session.fromPartition(CHAT_PARTITION)

  // Bloqueador de anúncios: registrado SÓ nesta sessão (`persist:golive`), então
  // nenhuma outra aba/sessão do Hub é afetada. A allowlist do matcher protege
  // site/login/Discord/OAuth; `mainFrame` e `webSocket` nunca são cancelados.
  chatAdBlockEnabled = getChatPrefs().adBlock
  chatSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      let cancel = false
      try {
        cancel = shouldBlockChatRequest({
          url: details.url,
          resourceType: details.resourceType,
          enabled: chatAdBlockEnabled
        })
      } catch {
        // Qualquer falha inesperada libera a requisição: o bloqueador nunca
        // pode derrubar o Chat (`cancel` continua `false`).
      }
      if (cancel) chatAdBlockBlocked += 1
      callback(cancel ? { cancel: true } : {})
    }
  )
  logger.info(
    'chat',
    `bloqueador de anúncios ${chatAdBlockEnabled ? 'ligado' : 'desligado'} na sessão do Chat`
  )

  chatSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = details.securityOrigin ?? details.requestingUrl
    const granted = isChatPermissionAllowed(permission, origin)
    if (!granted) {
      logger.info(
        'chat',
        `permissão negada: ${permission} (${origin ? redactChatUrl(origin) : 'origem desconhecida'})`
      )
    }
    callback(granted)
  })

  chatSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const granted = isChatPermissionAllowed(permission, requestingOrigin)
    if (!granted) {
      logger.info(
        'chat',
        `permissão negada (check): ${permission} (${
          requestingOrigin ? redactChatUrl(requestingOrigin) : 'origem desconhecida'
        })`
      )
    }
    return granted
  })

  // Ortografia em pt-BR no guest (sublinhado + sugestões do menu de contexto).
  // O Electron 28 já embarca o dicionário; se o idioma não estiver disponível
  // nesta instalação, mantém o padrão e apenas loga — nada é baixado em runtime.
  try {
    chatSession.setSpellCheckerEnabled(true)
    if (chatSession.availableSpellCheckerLanguages.includes('pt-BR')) {
      chatSession.setSpellCheckerLanguages(['pt-BR'])
      logger.info('chat', 'ortografia do Chat configurada para pt-BR')
    } else {
      logger.warn(
        'chat',
        'ortografia pt-BR indisponível nesta instalação do Electron; mantendo o idioma padrão'
      )
    }
  } catch (err: unknown) {
    logger.warn(
      'chat',
      `falha ao configurar ortografia pt-BR: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  // getDisplayMedia: lista telas/janelas e abre o seletor do Hub. Nada é
  // capturado antes da escolha explícita; o callback fica pendente até a
  // resposta do renderer ou o timeout de 30 s. Nunca loga nome/título de
  // janela — só a contagem por tipo.
  chatSession.setDisplayMediaRequestHandler((request, callback) => {
    if (!isChatOrigin(request.securityOrigin)) {
      logger.info(
        'chat',
        `compartilhamento de tela negado para ${
          request.securityOrigin ? redactChatUrl(request.securityOrigin) : 'origem desconhecida'
        }`
      )
      callback({})
      return
    }

    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed()) {
      logger.warn('chat', 'compartilhamento de tela sem janela principal para abrir o seletor')
      callback({})
      return
    }

    // O seletor é um modal do renderer: garante a janela à vista antes de
    // enviar o pedido (pode estar minimizada ou oculta na bandeja).
    const revealSelector = (): void => {
      try {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      } catch {
        // Janela destruída entre a checagem e o foco: o callback resolve abaixo.
      }
    }

    const sendRequest = (payload: ChatDisplayRequestPayload): boolean => {
      try {
        mainWindow.webContents.send('chat:display-request', payload)
        revealSelector()
        return true
      } catch (err: unknown) {
        logger.warn(
          'chat',
          `falha ao enviar o seletor de tela: ${err instanceof Error ? err.message : String(err)}`
        )
        return false
      }
    }

    const sendUnavailable = (message: string): void => {
      sendRequest({
        requestId: randomUUID(),
        sources: [],
        audioAvailable: isDisplayAudioAvailable(),
        error: message
      })
    }

    void desktopCapturer
      .getSources({
        types: ['screen', 'window'],
        thumbnailSize: {
          width: CHAT_DISPLAY_THUMBNAIL_WIDTH,
          height: CHAT_DISPLAY_THUMBNAIL_HEIGHT
        },
        fetchWindowIcons: true
      })
      .then((sources) => {
        const byId = new Map<string, DesktopCapturerSource>()
        for (const source of sources) {
          if (!byId.has(source.id)) byId.set(source.id, source)
        }

        const normalized = normalizeChatDisplaySources(
          sources.map((source) => ({
            id: source.id,
            name: source.name,
            thumbnailDataUrl:
              source.thumbnail && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : null,
            displayId: source.display_id || undefined,
            isScreen: source.id.startsWith('screen:')
          }))
        )

        // Só a lista normalizada (e limitada a 50) pode virar fonte do pedido.
        const allowedSources = new Map<string, DesktopCapturerSource>()
        for (const source of normalized) {
          const captured = byId.get(source.id)
          if (captured) allowedSources.set(source.id, captured)
        }

        const screenCount = normalized.filter((source) => source.isScreen).length
        const windowCount = normalized.length - screenCount
        logger.info(
          'chat',
          `seletor de tela: ${screenCount} tela(s) e ${windowCount} janela(s) disponíveis`
        )

        if (allowedSources.size === 0) {
          callback({})
          sendUnavailable('Nenhuma tela ou janela disponível para compartilhar.')
          return
        }

        const requestId = randomUUID()
        const created = pendingDisplayRequests.create({
          requestId,
          sources: allowedSources,
          callback: (resolution) => {
            if (resolution.kind === 'cancel') {
              try {
                callback({})
              } catch {
                // Sessão já encerrada: não há o que resolver.
              }
              return
            }

            const video = resolution.video
            if (resolution.audio) {
              try {
                callback({ video, audio: 'loopback' })
                return
              } catch {
                logger.info('chat', 'áudio de loopback indisponível; compartilhando tela sem áudio')
              }
            }
            try {
              callback({ video })
            } catch (err: unknown) {
              logger.warn(
                'chat',
                `falha ao iniciar o compartilhamento de tela: ${
                  err instanceof Error ? err.message : String(err)
                }`
              )
            }
          },
          onTimeout: () => {
            logger.warn(
              'chat',
              `seletor de tela sem resposta em ${CHAT_DISPLAY_REQUEST_TIMEOUT_MS / 1000} s; pedido cancelado`
            )
          }
        })

        if (!created) {
          callback({})
          return
        }

        const payload: ChatDisplayRequestPayload = {
          requestId,
          sources: normalized,
          audioAvailable: isDisplayAudioAvailable()
        }
        if (!sendRequest(payload)) pendingDisplayRequests.fail(requestId)
      })
      .catch((err: unknown) => {
        logger.warn(
          'chat',
          `falha ao listar telas e janelas: ${err instanceof Error ? err.message : String(err)}`
        )
        callback({})
        sendUnavailable('Não foi possível listar telas e janelas. Tente novamente.')
      })
  })

  // Nada é cancelado de imediato nem salvo sem perguntar: o fluxo pausa o
  // item, valida e só retoma depois da confirmação e do caminho escolhidos.
  chatSession.on('will-download', (_event, item) => {
    handleChatDownload(item, getMainWindow)
  })
}

/**
 * Resposta do renderer ao seletor de tela. Valida tudo de novo no main e
 * devolve `true` só quando um pedido pendente foi resolvido. Nunca aceita
 * `sourceId` fora da lista capturada no pedido atual.
 */
export function respondChatDisplayRequest(payload: unknown): boolean {
  const validation = validateChatDisplayResponse(payload, (requestId) =>
    pendingDisplayRequests.pendingInfo(requestId)
  )
  if (!validation.ok) {
    logger.info('chat', `resposta de compartilhamento de tela ignorada (${validation.reason})`)
    return false
  }

  if (validation.sourceId === null) {
    const result = pendingDisplayRequests.respond(validation.requestId, null, false)
    if (result === 'ok') logger.info('chat', 'compartilhamento de tela cancelado pelo usuário')
    return result === 'ok'
  }

  const result = pendingDisplayRequests.respond(
    validation.requestId,
    validation.sourceId,
    validation.audio
  )
  if (result === 'ok') {
    logger.info(
      'chat',
      `compartilhamento de tela iniciado (áudio do sistema: ${validation.audio ? 'sim' : 'não'})`
    )
  }
  return result === 'ok'
}

/** Abre no navegador do sistema só esquemas que o Hub já permite. */
function openExternal(url: string): void {
  if (isAllowedExternalUrl(url)) {
    logger.info('chat', `link externo aberto no navegador: ${redactChatUrl(url)}`)
    void shell.openExternal(url)
    return
  }
  logger.warn('chat', `link externo bloqueado (esquema não permitido): ${redactChatUrl(url)}`)
}

/** Navegação/redirect do guest: allowlist do site, externo no navegador, resto barrado. */
function handleGuestNavigation(event: ElectronEvent, url: string): void {
  const decision = classifyChatNavigation(url)
  if (decision === 'allow') return

  event.preventDefault()
  if (decision === 'external') {
    openExternal(url)
    return
  }
  logger.warn('chat', `navegação bloqueada: ${redactChatUrl(url)}`)
}

/** "Inspecionar elemento" só em dev e com log em debug; nunca no app empacotado. */
function isInspectElementAllowed(): boolean {
  return !app.isPackaged && (process.env.KOLND_HUB_LOG_LEVEL ?? '').trim().toLowerCase() === 'debug'
}

/** Agrupa os itens para o handler inserir separadores na ordem do menu. */
function contextMenuGroup(id: ChatContextMenuItemId): number {
  if (id === 'addToDictionary' || id.startsWith('spelling:')) return 0
  if (id === 'copy' || id === 'paste' || id === 'selectAll') return 1
  if (id === 'copyLink' || id === 'openLink') return 2
  return 3
}

/**
 * Copia o link no main (nunca no guest) depois de validar esquema e tamanho.
 * Loga só host + path: query/hash podem carregar convite ou token.
 */
function copyChatLink(raw: string): void {
  if (!isCopyableChatLink(raw)) {
    logger.warn(
      'chat',
      'copiar link bloqueado: URL inválida, esquema não permitido ou acima de 4 KB'
    )
    return
  }
  try {
    clipboard.writeText(raw)
    logger.info('chat', `link copiado: ${redactChatUrl(raw)}`)
  } catch (err: unknown) {
    logger.warn('chat', `falha ao copiar link: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * Executa a ação escolhida no menu usando só APIs do WebContents/Electron.
 * Nada aqui interpreta JavaScript, caminhos ou comandos vindos de `params`.
 */
function runChatContextMenuAction(
  guest: WebContents,
  params: ContextMenuParams,
  id: ChatContextMenuItemId
): void {
  switch (id) {
    case 'copy':
      guest.copy()
      return
    case 'paste':
      guest.paste()
      return
    case 'selectAll':
      guest.selectAll()
      return
    case 'copyLink':
      copyChatLink(params.linkURL)
      return
    case 'openLink':
      // Reconfere a classificação: link interno (site/login) nunca abre fora.
      if (classifyChatNavigation(params.linkURL) === 'external') {
        openExternal(params.linkURL)
      }
      return
    case 'addToDictionary':
      // O dicionário personalizado pertence à sessão do guest, não ao WebContents.
      if (params.misspelledWord) {
        guest.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      }
      return
    case 'inspectElement':
      if (isInspectElementAllowed()) {
        guest.inspectElement(params.x, params.y)
      }
      return
    default: {
      if (!id.startsWith('spelling:')) return
      const index = Number(id.slice('spelling:'.length))
      const suggestion = params.dictionarySuggestions[index]
      if (typeof suggestion === 'string' && suggestion.length > 0) {
        guest.replaceMisspelling(suggestion)
      }
    }
  }
}

/** Monta e abre o menu de contexto do guest. Fecha sem foco preso na janela do Hub. */
function showChatContextMenu(guest: WebContents, params: ContextMenuParams): void {
  const items = buildChatContextMenuModel(params, {
    allowInspectElement: isInspectElementAllowed()
  })
  if (items.length === 0) return

  const template: MenuItemConstructorOptions[] = []
  let lastGroup = -1
  for (const item of items) {
    const group = contextMenuGroup(item.id)
    if (lastGroup !== -1 && group !== lastGroup) {
      template.push({ type: 'separator' })
    }
    lastGroup = group
    template.push({
      label: item.label,
      enabled: item.enabled,
      click: () => runChatContextMenuAction(guest, params, item.id)
    })
  }

  const menu = Menu.buildFromTemplate(template)
  menu.popup({ window: BrowserWindow.fromWebContents(guest) ?? undefined })
}

/**
 * Endurece o `<webview>` anexado à janela principal: valida o `src`, remove o
 * preload e força isolamento/sandbox no guest. `webviewTag` fica `false` no
 * guest para impedir webviews aninhados.
 */
export function installChatGuards(window: BrowserWindow): void {
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!isChatUrl(params.src)) {
      event.preventDefault()
      logger.warn('chat', `webview bloqueado (src fora da allowlist): ${redactChatUrl(params.src)}`)
      return
    }

    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.webviewTag = false
    webPreferences.nodeIntegrationInSubFrames = false
    webPreferences.allowRunningInsecureContent = false
    // Chamada de voz/vídeo em segundo plano: sem isso o Chromium estrangula
    // timers e requestAnimationFrame do guest quando a janela do Hub fica
    // oculta na bandeja (ou minimizada) e o site pode marcar o usuário como
    // ausente. Afeta só o guest do Chat; as demais flags de segurança ficam.
    webPreferences.backgroundThrottling = false

    params.partition = CHAT_PARTITION
    // `allowpopups` fica: o Chromium só entrega `window.open`/`target=_blank`
    // ao `setWindowOpenHandler` (did-attach) quando o guest permite popups.
    // O handler nega TODA janela — só abre a URL externa no navegador padrão.
  })

  window.webContents.on('did-attach-webview', (_event, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      // Nenhuma janela é criada no Hub: `deny` em todos os caminhos. Popup do
      // site/login navega o próprio guest; URL externa vai ao navegador padrão;
      // esquema perigoso, vazio ou `about:blank` é bloqueado.
      const decision = resolveChatPopup(url)
      if (decision === 'guest') {
        void guest.loadURL(url).catch((err: unknown) => {
          // Só o código: a mensagem do Chromium pode repetir a URL com query.
          const code =
            err instanceof Error && 'code' in err && typeof err.code === 'string'
              ? err.code
              : 'erro'
          logger.warn('chat', `falha ao navegar popup interno (${code})`)
        })
      } else if (decision === 'external') {
        openExternal(url)
      } else {
        logger.info('chat', `popup bloqueado: ${redactChatUrl(url)}`)
      }
      return { action: 'deny' }
    })

    // Última sala: grava só o pathname do site, sem query/hash (convite/token
    // nunca vão ao disco) e só quando o caminho muda. `did-navigate-in-page`
    // dispara muito em SPA; o valor em memória evita escrever a cada
    // micro-navegação. Login/OAuth viram `''` no normalizador e são ignorados
    // aqui — não apagam a última sala válida.
    let lastSavedChatPath = ''
    const rememberChatPath = (url: string): void => {
      if (!isChatUrl(url)) return
      const lastPath = normalizeChatLastPath(url)
      if (!lastPath || lastPath === lastSavedChatPath) return
      lastSavedChatPath = lastPath
      if (!setChatLastPath(lastPath).success) {
        logger.warn('chat', 'falha ao salvar a última sala do Chat')
      }
    }
    guest.on('did-navigate', (_event, url) => rememberChatPath(url))
    // `did-navigate-in-page` também dispara em subframes; só a página principal
    // do site representa a sala em que o usuário está.
    guest.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) rememberChatPath(url)
    })

    // Sincroniza o renderer ao anexar um guest novo/recreado (ex.: após crash):
    // se o valor anterior era diferente de zero, ele é limpo no Hub.
    publishChatUnread(window, CHAT_UNREAD_NONE)

    // Não lidas vêm do título do site. Só o resultado numérico/booleano sai
    // daqui; o título em si nunca é repassado nem logado.
    guest.on('page-title-updated', (_event, title) => {
      publishChatUnread(window, parseChatUnread(title))
    })

    guest.on('will-navigate', (event, url) => handleGuestNavigation(event, url))
    guest.on('will-redirect', (event, url) => handleGuestNavigation(event, url))

    // Menu de contexto nativo do Chat. O `<webview>` não tem menu padrão do
    // Electron; este handler só monta ações seguras (copiar/colar/selecionar,
    // copiar link, abrir link externo e ortografia) e nunca executa JS do site.
    guest.on('context-menu', (_event, params) => showChatContextMenu(guest, params))

    // Tela cheia HTML (vídeo/chamada): o renderer ajusta o layout; o main
    // acompanha o estado para tratar Esc com o foco DENTRO do guest. Como a
    // superfície do webview fullscreen cobre o HTML do Hub, o botão de saída
    // visível é o controle nativo do próprio site; Esc continua funcionando.
    let guestHtmlFullscreen = false
    guest.on('enter-html-full-screen', () => {
      guestHtmlFullscreen = true
    })
    guest.on('leave-html-full-screen', () => {
      guestHtmlFullscreen = false
    })
    guest.on('before-input-event', (event, input) => {
      // Fora do fullscreen o atalho não é interceptado: Esc segue normal.
      if (!guestHtmlFullscreen || input.type !== 'keyDown' || input.key !== 'Escape') return
      event.preventDefault()
      void guest
        .executeJavaScript('document.exitFullscreen().catch(() => undefined)')
        .catch(() => undefined)
      window.setFullScreen(false)
    })

    // Diagnóstico de crash/travamento do guest: só motivo/código — nunca
    // conteúdo da página, URL ou título (a URL pode carregar convite/token).
    guest.on('render-process-gone', (_event, details) => {
      logger.warn(
        'chat',
        `processo do guest encerrado (motivo: ${details.reason}, código: ${details.exitCode})`
      )
    })
    guest.on('unresponsive', () => {
      logger.warn('chat', 'guest parou de responder (unresponsive)')
    })
    guest.on('responsive', () => {
      logger.info('chat', 'guest voltou a responder (responsive)')
    })
  })
}
