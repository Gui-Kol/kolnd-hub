import { app, globalShortcut, ipcMain } from 'electron'
import type { IpcContext } from '../ipc/lifecycle'
import { logger } from '../logger'
import {
  acquireHwPolling,
  collectHwSnapshot,
  onHwSnapshot,
  releaseHwPolling,
  setHwPollingHudVisible
} from '../hwmon'
import {
  getHudConfig,
  getShortcutPrefs,
  setHudBackground,
  setHudItems,
  setHudShortcut,
  setHudSize,
  setHudVisible,
  setShortcutBinding
} from '../store'
import { toggleBigPicture } from '../bigPicture'
import { toggleFocusMode } from '../focusMode'
import { ensureFpsActivation, getCachedFpsReading, refreshFpsReading } from '../fps'
import type { HudFpsReading } from '../../shared/fps'
import {
  HUD_DEFAULT_BACKGROUND_OPACITY,
  HUD_DEFAULT_ITEMS,
  HUD_DEFAULT_SCALE,
  HUD_DEFAULT_SHORTCUT,
  HUD_DEFAULT_WIDTH,
  normalizeHudHeight,
  type HudConfig,
  type HudItemVisibility,
  type HudSize,
  type HudStatus,
  type HudUpdate
} from '../../shared/hud'
import { HUD_PUSH_MIN_INTERVAL_MS, type HwSnapshot } from '../../shared/hwmon'
import {
  findShortcutConflict,
  isShortcutAction,
  parseShortcutInput,
  SHORTCUT_ACTION_LABELS,
  type ShortcutAccelerators,
  type ShortcutAction,
  type ShortcutBindingStatus,
  type ShortcutsStatus,
  type ShortcutSetResult
} from '../../shared/shortcuts'
import {
  destroyHudWindow,
  getHudWindow,
  hideHudWindow,
  setHudHeight,
  setHudWidth,
  showHudWindow
} from './overlayWindow'

/**
 * Orquestração da sobreposição (HUD): atalho global, visibilidade e push de
 * dados. O atalho é a única entrada do HUD — a janela não recebe foco nem
 * clique, então tudo precisa funcionar estando o Hub em segundo plano.
 *
 * Dados: assina o polling do `hwmon` (refcount) e envia `hud:update` para a
 * janela do HUD. Assim a aba Monitor fechada não deixa a sobreposição vazia e
 * só existe um timer de sensores no app inteiro.
 */

const SHORTCUT_IN_USE_ERROR =
  'Não foi possível registrar o atalho — ele pode estar em uso por outro programa.'
const INVALID_SHORTCUT_ERROR = 'Atalho inválido. Use combinações como Ctrl+Alt+K.'

let shortcut: string | null = HUD_DEFAULT_SHORTCUT
let size: HudSize = { width: HUD_DEFAULT_WIDTH, scale: HUD_DEFAULT_SCALE }
let backgroundOpacity = HUD_DEFAULT_BACKGROUND_OPACITY
let items: HudItemVisibility = { ...HUD_DEFAULT_ITEMS }
let context: IpcContext | null = null
let registered = false
let registerError: string | undefined
// Ações auxiliares: o HUD continua dono do próprio `shortcut`; aqui ficam só
// o Big Picture e o modo foco, todos registrados pelo MESMO ponto (este módulo).
let bigPictureShortcut: string | null = null
let bigPictureRegistered = false
let bigPictureRegisterError: string | undefined
let focusShortcut: string | null = null
let focusRegistered = false
let focusRegisterError: string | undefined
let visible = false
let unsubscribeSnapshots: (() => void) | null = null
let pollingAcquired = false
/** Último push aceito (epoch ms); 0 = nenhum desde que o HUD abriu. */
let lastPushAt = 0

/**
 * Folga do throttle de 1 Hz: o `setInterval` do polling pode entregar o tick
 * alguns ms antes do segundo cheio; sem folga, com só o HUD ativo o push seria
 * descartado em ticks alternados e o HUD atualizaria a cada 2 s.
 */
const HUD_PUSH_JITTER_TOLERANCE_MS = 100

function assertNoArguments(args: unknown[]): void {
  if (args.length > 0) throw new Error('Requisição inválida.')
}

function currentStatus(): HudStatus {
  const config: HudConfig = {
    shortcut,
    visible,
    width: size.width,
    scale: size.scale,
    backgroundOpacity,
    items: { ...items }
  }
  const status: HudStatus = { config, registered }
  if (registerError) status.error = registerError
  return status
}

interface BindingState {
  accelerator: string | null
  registered: boolean
  error?: string
}

function getBinding(action: ShortcutAction): BindingState {
  if (action === 'hud') return { accelerator: shortcut, registered, error: registerError }
  if (action === 'bigPicture') {
    return {
      accelerator: bigPictureShortcut,
      registered: bigPictureRegistered,
      error: bigPictureRegisterError
    }
  }
  return { accelerator: focusShortcut, registered: focusRegistered, error: focusRegisterError }
}

function setBinding(
  action: ShortcutAction,
  accelerator: string | null,
  isRegistered: boolean,
  error?: string
): void {
  if (action === 'hud') {
    shortcut = accelerator
    registered = isRegistered
    registerError = error
    return
  }
  if (action === 'bigPicture') {
    bigPictureShortcut = accelerator
    bigPictureRegistered = isRegistered
    bigPictureRegisterError = error
    return
  }
  focusShortcut = accelerator
  focusRegistered = isRegistered
  focusRegisterError = error
}

function bindingStatus(
  accelerator: string | null,
  isRegistered: boolean,
  error?: string
): ShortcutBindingStatus {
  const status: ShortcutBindingStatus = { accelerator, registered: isRegistered }
  if (error) status.error = error
  return status
}

/** Estado das três ações (IPC `shortcuts:get`). */
function currentShortcutsStatus(): ShortcutsStatus {
  return {
    hud: bindingStatus(shortcut, registered, registerError),
    bigPicture: bindingStatus(bigPictureShortcut, bigPictureRegistered, bigPictureRegisterError),
    focus: bindingStatus(focusShortcut, focusRegistered, focusRegisterError)
  }
}

function getAccelerators(): ShortcutAccelerators {
  return { hud: shortcut, bigPicture: bigPictureShortcut, focus: focusShortcut }
}

/**
 * Monta o payload do push. A fonte única é a leitura do `hwmon`; o overlay só
 * recebe o snapshot, o tamanho vigente, o instante da captura e a leitura de
 * FPS (aditiva, pode ser omitida quando ainda não há medição).
 */
function buildHudUpdate(snapshot: HwSnapshot, fps: HudFpsReading | null): HudUpdate {
  const update: HudUpdate = {
    snapshot,
    size: { width: size.width, scale: size.scale },
    capturedAt: new Date().toISOString(),
    backgroundOpacity,
    items: { ...items }
  }
  if (fps) update.fps = fps
  return update
}

/**
 * Avisa a janela principal quando o HUD muda por fora da aba Monitor (atalho
 * global, IPC, restaurar ao abrir). Sem isso o switch "Mostrar sobreposição"
 * ficaria com estado velho enquanto o usuário usa o atalho.
 */
function broadcastStatus(): void {
  const window = context?.getMainWindow()
  if (!window || window.isDestroyed()) return
  try {
    window.webContents.send('hud:status', currentStatus())
  } catch {
    // Janela fechando entre a checagem e o envio: nada a fazer.
  }
}

/**
 * Push `hud:update` para a sobreposição. O ritmo é limitado a 1 Hz: snapshots
 * mais novos que `HUD_PUSH_MIN_INTERVAL_MS` são descartados (o próximo tick já
 * traz leitura fresca). `force` vale para o push explícito ao mostrar o HUD, que
 * não pode ser engolido por um envio recente.
 */
function sendHudUpdate(snapshot: HwSnapshot, force = false): void {
  const window = getHudWindow()
  if (!window || window.isDestroyed() || !window.isVisible()) return

  const now = Date.now()
  if (!force && now - lastPushAt < HUD_PUSH_MIN_INTERVAL_MS - HUD_PUSH_JITTER_TOLERANCE_MS) {
    return
  }

  try {
    window.webContents.send('hud:update', buildHudUpdate(snapshot, getCachedFpsReading()))
    lastPushAt = now
  } catch {
    // Janela fechando entre a checagem e o envio: o próximo tick não envia.
  }
}

/** Uma leitura imediata ao mostrar — o primeiro push não espera 1 s. */
async function pushHudUpdateNow(): Promise<void> {
  // Atualiza a leitura de FPS antes do primeiro envio; a falha não impede o
  // push dos sensores (o overlay cai em "—" com motivo).
  try {
    await refreshFpsReading()
  } catch (err) {
    logger.warn('hud', `leitura inicial de FPS falhou: ${String(err)}`)
  }
  try {
    sendHudUpdate(await collectHwSnapshot(), true)
  } catch (err) {
    logger.warn('hud', `leitura inicial da sobreposição falhou: ${String(err)}`)
  }
}

function startHudData(): void {
  if (unsubscribeSnapshots) return
  unsubscribeSnapshots = onHwSnapshot((snapshot) => sendHudUpdate(snapshot))
  if (!pollingAcquired) {
    pollingAcquired = true
    acquireHwPolling('hud')
  }
}

function stopHudData(): void {
  unsubscribeSnapshots?.()
  unsubscribeSnapshots = null
  lastPushAt = 0
  if (pollingAcquired) {
    pollingAcquired = false
    releaseHwPolling('hud')
  }
}

/** Aplica visibilidade: janela + polling + (opcionalmente) persistência. */
function applyVisible(next: boolean, persist: boolean): HudStatus {
  visible = next
  // O polling do hwmon só roda com alguém olhando: o HUD visível conta tanto
  // quanto a janela principal (a sobreposição funciona com o Hub na bandeja).
  setHwPollingHudVisible(next)

  if (next) {
    startHudData()
    // Largura persistida antes de exibir; a altura chega pelo `hud:report-size`
    // assim que o renderer mede o conteúdo.
    setHudWidth(size.width)
    const window = showHudWindow()
    // A janela pode estar carregando na primeira exibição: a leitura inicial
    // roda depois do load para o renderer já ter montado o listener.
    if (window.webContents.isLoading()) {
      window.webContents.once('did-finish-load', () => void pushHudUpdateNow())
    } else {
      void pushHudUpdateNow()
    }
  } else {
    hideHudWindow()
    stopHudData()
  }

  if (persist) {
    const result = setHudVisible(next)
    if (!result.success) logger.warn('hud', `falha ao salvar visibilidade: ${result.error}`)
  }

  broadcastStatus()
  return currentStatus()
}

function toggleHud(): HudStatus {
  return applyVisible(!visible, true)
}

/** Caminhos do controle local (task 03): mesma lógica do IPC, sem UAC. */
export function setHudVisibleFromControl(next: boolean): HudStatus {
  return applyVisible(next, true)
}

export function toggleHudFromControl(): HudStatus {
  return toggleHud()
}

/**
 * Caminho do ATALHO (D1): no máximo UMA ativação por sessão, em background.
 * Só este caminho pede UAC; `hud:set-visible` e `hud:toggle` por IPC nunca
 * pedem (é o que mantém o e2e sem elevação). Cancelar não bloqueia o toggle.
 */
function toggleHudFromShortcut(): void {
  ensureFpsActivation()
  toggleHud()
}

/** Callback executado quando o atalho global de cada ação dispara. */
function shortcutCallback(action: ShortcutAction): () => void {
  if (action === 'hud') return toggleHudFromShortcut
  if (action === 'bigPicture') {
    return () => {
      if (context) void toggleBigPicture(context)
    }
  }
  return () => {
    toggleFocusMode()
  }
}

/**
 * Único ponto do app que registra um atalho global (inclusive no rollback).
 * O `try` cobre o caso de o Electron lançar em vez de devolver `false`; a
 * mensagem amigável fica a cargo de quem chamou.
 */
function tryRegister(accelerator: string, action: ShortcutAction): boolean {
  try {
    return globalShortcut.register(accelerator, shortcutCallback(action))
  } catch (err) {
    logger.warn('hud', `registro do atalho lançou: ${err instanceof Error ? err.message : err}`)
    return false
  }
}

/**
 * Registra o atalho de UMA ação, desregistrando o anterior. Em falha (atalho
 * em uso), re-registra o anterior para o usuário não ficar sem nenhum atalho.
 * `null` desativa: desregistra e zera registro/erro sem ser tratado como falha.
 */
function registerShortcut(action: ShortcutAction, next: string | null): boolean {
  const current = getBinding(action)
  if (current.registered && next === current.accelerator) return true

  if (next === null) {
    if (current.registered && current.accelerator) {
      try {
        globalShortcut.unregister(current.accelerator)
      } catch {
        // O atalho anterior pode já ter sido liberado pelo SO.
      }
    }
    setBinding(action, null, false, undefined)
    logger.info('hud', `atalho de ${SHORTCUT_ACTION_LABELS[action]} desativado`)
    return true
  }

  const previous = current.accelerator
  const hadPrevious = current.registered
  if (hadPrevious && previous) {
    try {
      globalShortcut.unregister(previous)
    } catch {
      // O atalho anterior pode já ter sido liberado pelo SO.
    }
  }

  const ok = tryRegister(next, action)

  if (!ok) {
    setBinding(action, previous, false, SHORTCUT_IN_USE_ERROR)
    if (hadPrevious && previous) {
      const restored = tryRegister(previous, action)
      // Mantém a mensagem de falha mesmo quando o anterior voltou: quem chamou
      // pelo IPC precisa saber que o NOVO atalho não entrou.
      setBinding(action, previous, restored, SHORTCUT_IN_USE_ERROR)
    }
    return false
  }

  setBinding(action, next, true, undefined)
  logger.info('hud', `atalho global registrado (${SHORTCUT_ACTION_LABELS[action]}): ${next}`)
  return true
}

function conflictError(action: ShortcutAction): string {
  return `Este atalho já está em uso por ${SHORTCUT_ACTION_LABELS[action]}.`
}

/**
 * Valida + registra + persiste o atalho do HUD; devolve erro amigável quando
 * qualquer etapa falha. `null`/'' desativam o atalho de propósito.
 */
function applyShortcut(input: unknown): { success: boolean; status: HudStatus; error?: string } {
  const parsed = parseShortcutInput(input)
  if (!parsed.ok) {
    return { success: false, status: currentStatus(), error: INVALID_SHORTCUT_ERROR }
  }

  const candidate = parsed.value
  if (candidate) {
    const conflict = findShortcutConflict(candidate, getAccelerators(), 'hud')
    if (conflict) {
      return { success: false, status: currentStatus(), error: conflictError(conflict) }
    }
  }

  const previous = shortcut
  if (!registerShortcut('hud', candidate)) {
    return { success: false, status: currentStatus(), error: registerError }
  }

  const saved = setHudShortcut(candidate)
  if (!saved.success) {
    // Store e tela não podem divergir: desfaz o novo e devolve o anterior.
    registerShortcut('hud', previous)
    return {
      success: false,
      status: currentStatus(),
      error: saved.error ?? 'Não foi possível salvar o atalho.'
    }
  }

  return { success: true, status: currentStatus() }
}

/** Atalhos auxiliares (Big Picture e modo foco): conflito interno + rollback. */
function applyAuxShortcut(action: 'bigPicture' | 'focus', input: unknown): ShortcutSetResult {
  const parsed = parseShortcutInput(input)
  if (!parsed.ok) {
    return { success: false, status: currentShortcutsStatus(), error: INVALID_SHORTCUT_ERROR }
  }

  const candidate = parsed.value
  if (candidate) {
    const conflict = findShortcutConflict(candidate, getAccelerators(), action)
    if (conflict) {
      return { success: false, status: currentShortcutsStatus(), error: conflictError(conflict) }
    }
  }

  const previous = getBinding(action).accelerator
  if (!registerShortcut(action, candidate)) {
    return {
      success: false,
      status: currentShortcutsStatus(),
      error: getBinding(action).error ?? SHORTCUT_IN_USE_ERROR
    }
  }

  const saved = setShortcutBinding(action === 'bigPicture' ? 'bigPicture' : 'modoFoco', candidate)
  if (!saved.success) {
    registerShortcut(action, previous)
    return {
      success: false,
      status: currentShortcutsStatus(),
      error: saved.error ?? 'Não foi possível salvar o atalho.'
    }
  }

  return { success: true, status: currentShortcutsStatus() }
}

function applyActionShortcut(action: ShortcutAction, input: unknown): ShortcutSetResult {
  if (action === 'hud') {
    const result = applyShortcut(input)
    return {
      success: result.success,
      status: currentShortcutsStatus(),
      ...(result.error ? { error: result.error } : {})
    }
  }
  return applyAuxShortcut(action, input)
}

/** Estado atual (IPC `hud:get` e UI da aba Monitor). */
export function getHudStatus(): HudStatus {
  return currentStatus()
}

/** Registra os canais IPC, restaura a preferência e para tudo no quit. */
export function registerHudIpc(ctx: IpcContext): void {
  context = ctx
  const config = getHudConfig()
  const prefs = getShortcutPrefs()
  shortcut = config.shortcut
  bigPictureShortcut = prefs.bigPicture
  focusShortcut = prefs.modoFoco
  size = { width: config.width, scale: config.scale }
  backgroundOpacity = config.backgroundOpacity
  items = { ...config.items }
  setHudWidth(size.width)
  registered = false
  bigPictureRegistered = false
  focusRegistered = false
  registerError = undefined
  bigPictureRegisterError = undefined
  focusRegisterError = undefined

  // Um único dono de `globalShortcut`: HUD, Big Picture e modo foco passam
  // todos pelo mesmo `registerShortcut`/rollback.
  if (shortcut === null) {
    logger.info('hud', 'atalho da sobreposição desativado')
  } else if (!registerShortcut('hud', shortcut)) {
    logger.warn('hud', registerError ?? SHORTCUT_IN_USE_ERROR)
  }
  if (bigPictureShortcut === null) {
    logger.info('hud', 'atalho do Big Picture desativado')
  } else if (!registerShortcut('bigPicture', bigPictureShortcut)) {
    logger.warn('hud', bigPictureRegisterError ?? SHORTCUT_IN_USE_ERROR)
  }
  if (focusShortcut === null) {
    logger.info('hud', 'atalho do modo foco desativado')
  } else if (!registerShortcut('focus', focusShortcut)) {
    logger.warn('hud', focusRegisterError ?? SHORTCUT_IN_USE_ERROR)
  }
  if (config.visible) applyVisible(true, false)

  ipcMain.handle('hud:get', (_event, ...args: unknown[]): HudStatus => {
    assertNoArguments(args)
    return currentStatus()
  })

  ipcMain.handle(
    'hud:set-shortcut',
    (
      _event,
      value: unknown,
      ...args: unknown[]
    ): { success: boolean; status: HudStatus; error?: string } => {
      assertNoArguments(args)
      return applyShortcut(value)
    }
  )

  ipcMain.handle('hud:set-visible', (_event, value: unknown, ...args: unknown[]): HudStatus => {
    assertNoArguments(args)
    if (typeof value !== 'boolean') throw new Error('Requisição inválida.')
    return applyVisible(value, true)
  })

  ipcMain.handle('hud:toggle', (_event, ...args: unknown[]): HudStatus => {
    assertNoArguments(args)
    return toggleHud()
  })

  ipcMain.handle('shortcuts:get', (_event, ...args: unknown[]): ShortcutsStatus => {
    assertNoArguments(args)
    return currentShortcutsStatus()
  })

  ipcMain.handle(
    'shortcuts:set',
    (_event, action: unknown, value: unknown, ...args: unknown[]): ShortcutSetResult => {
      assertNoArguments(args)
      if (!isShortcutAction(action)) throw new Error('Requisição inválida.')
      return applyActionShortcut(action, value)
    }
  )

  ipcMain.handle(
    'hud:set-size',
    (
      _event,
      value: unknown,
      ...args: unknown[]
    ): { success: boolean; status: HudStatus; error?: string } => {
      assertNoArguments(args)
      const result = setHudSize(value)
      if (!result.success || !result.size) {
        return {
          success: false,
          status: currentStatus(),
          error: result.error ?? 'Não foi possível salvar o tamanho da sobreposição.'
        }
      }
      size = result.size
      setHudWidth(size.width)
      // Reenvia já com a nova escala; a altura é remedida pelo overlay.
      if (visible) void pushHudUpdateNow()
      return { success: true, status: currentStatus() }
    }
  )

  ipcMain.handle(
    'hud:set-background',
    (
      _event,
      value: unknown,
      ...args: unknown[]
    ): { success: boolean; status: HudStatus; error?: string } => {
      assertNoArguments(args)
      const result = setHudBackground(value)
      if (!result.success || result.opacity === undefined) {
        return {
          success: false,
          status: currentStatus(),
          error: result.error ?? 'Não foi possível salvar a opacidade do fundo.'
        }
      }
      backgroundOpacity = result.opacity
      broadcastStatus()
      // Janela aberta: reenvia na hora (force) para a opacidade mudar ao vivo.
      if (visible) void pushHudUpdateNow()
      return { success: true, status: currentStatus() }
    }
  )

  ipcMain.handle(
    'hud:set-items',
    (
      _event,
      value: unknown,
      ...args: unknown[]
    ): { success: boolean; status: HudStatus; error?: string } => {
      assertNoArguments(args)
      const result = setHudItems(value)
      if (!result.success || !result.items) {
        return {
          success: false,
          status: currentStatus(),
          error: result.error ?? 'Não foi possível salvar os itens da sobreposição.'
        }
      }
      items = { ...result.items }
      broadcastStatus()
      // A janela já está aberta: reenvia na hora (force) para o item sumir/aparecer.
      if (visible) void pushHudUpdateNow()
      return { success: true, status: currentStatus() }
    }
  )

  // Só a própria janela do HUD pode informar a altura do conteúdo: qualquer
  // outro renderer (XSS) não deve redimensionar a sobreposição.
  ipcMain.handle(
    'hud:report-size',
    (event, value: unknown, ...args: unknown[]): { height: number } => {
      assertNoArguments(args)
      const window = getHudWindow()
      if (!window || window.webContents !== event.sender) throw new Error('Requisição inválida.')
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('Requisição inválida.')
      }
      const height = (value as Record<string, unknown>).height
      if (typeof height !== 'number' || !Number.isFinite(height)) {
        throw new Error('Requisição inválida.')
      }
      return { height: setHudHeight(normalizeHudHeight(height)) }
    }
  )

  app.once('will-quit', shutdownHud)
}

/** Quit: sem atalho registrado sobrando e sem janela órfã. */
function shutdownHud(): void {
  stopHudData()
  destroyHudWindow()
  try {
    globalShortcut.unregisterAll()
  } catch {
    // Processo já saindo: o SO libera os atalhos de qualquer forma.
  }
  registered = false
  bigPictureRegistered = false
  focusRegistered = false
  registerError = undefined
  bigPictureRegisterError = undefined
  focusRegisterError = undefined
}

/** Apenas para testes: zera estado, assinatura e janela entre casos. */
export function resetHudForTests(): void {
  stopHudData()
  setHwPollingHudVisible(false)
  destroyHudWindow()
  context = null
  shortcut = HUD_DEFAULT_SHORTCUT
  bigPictureShortcut = null
  focusShortcut = null
  size = { width: HUD_DEFAULT_WIDTH, scale: HUD_DEFAULT_SCALE }
  backgroundOpacity = HUD_DEFAULT_BACKGROUND_OPACITY
  items = { ...HUD_DEFAULT_ITEMS }
  registered = false
  bigPictureRegistered = false
  focusRegistered = false
  registerError = undefined
  bigPictureRegisterError = undefined
  focusRegisterError = undefined
  visible = false
}
