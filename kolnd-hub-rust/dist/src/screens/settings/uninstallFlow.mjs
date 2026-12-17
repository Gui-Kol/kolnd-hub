// Fluxo visual da desinstalação (Task 16): zona de perigo da tela
// Configurações, modais de confirmação digitada, progresso/log ao vivo e laudo.
//
// Vanilla ESM sem dependências, mesmo padrão das Tasks 08–15. Nenhuma ação
// destrutiva acontece aqui sem confirmação digitada (`KLOUD_GAMES` /
// `Kolnd Hub`, case-insensitive); toda execução real é do backend Rust, que
// valida os argumentos (Task 04) e trava a UI/saída via `IpcFlowState`
// (`config:flow`/`uninstall:state`). Nenhum `innerHTML` e nenhuma telemetria.

import { createButton } from '../../components/button.mjs'

export const KLOUD_UNINSTALL_PHRASE = 'KLOUD_GAMES'
export const HUB_UNINSTALL_PHRASE = 'Kolnd Hub'

export const KLOUD_STEP_LABELS = Object.freeze({
  check: 'Verificando instalação…',
  kill: 'Encerrando o Kloud Games…',
  msiexec: 'Desinstalando o Kloud Games…',
  verify: 'Verificando a remoção…',
  cleanup: 'Limpando arquivos temporários…',
  done: 'Concluído'
})
export const KLOUD_STEP_ORDER = Object.freeze(Object.keys(KLOUD_STEP_LABELS))

export const HUB_STEP_LABELS = Object.freeze({
  kloud: 'Desinstalando o Kloud Games…',
  backup: 'Verificando o backup dos seus dados…',
  spawn: 'Iniciando o desinstalador do Kolnd Hub…',
  wipe: 'Apagando seus dados e as configurações do Absolem…',
  done: 'Concluído'
})
export const HUB_STEP_ORDER = Object.freeze(Object.keys(HUB_STEP_LABELS))

// ── Lógica pura (testada em `uninstallFlow.test.mjs`) ────────────────────

/** `true` quando o texto digitado confere com a frase (case-insensitive). */
export function matchesConfirmationPhrase(value, phrase) {
  if (typeof value !== 'string' || typeof phrase !== 'string') return false
  return value.trim().toLowerCase() === phrase.trim().toLowerCase()
}

/** Classifica detecção `partial` do Kloud Games como no contrato do backend. */
export function getKloudPartialKind(detection) {
  if (!detection || typeof detection !== 'object' || detection.status !== 'partial') return null
  if (detection.exePath) return 'exe-orphan'
  if (detection.entry) return 'registry-orphan'
  if (detection.service && detection.service !== 'missing') return 'service-orphan'
  return null
}

/** Texto amigável do estado do Kloud Games (instalado/parcial/ausente). */
export function describeKloudDetection(detection) {
  if (!detection || typeof detection !== 'object') return 'Status indisponível.'
  if (detection.status === 'installed') {
    const entry = detection.entry && typeof detection.entry === 'object' ? detection.entry : {}
    const location =
      typeof entry.installLocation === 'string' && entry.installLocation.trim()
        ? entry.installLocation.trim()
        : 'C:\\Program Files\\KLOUD_GAMES'
    const version =
      typeof entry.displayVersion === 'string' && entry.displayVersion.trim()
        ? entry.displayVersion.trim()
        : '—'
    const service =
      detection.service === 'running'
        ? 'rodando'
        : detection.service === 'stopped'
          ? 'parado'
          : 'não encontrado'
    return `Instalado em ${location} (versão ${version}) · serviço KLOUD_GAMESsvc: ${service}`
  }
  if (detection.status === 'partial')
    return describeKloudPartialKind(getKloudPartialKind(detection))
  if (detection.status === 'missing') return 'Não instalado.'
  return 'Status indisponível.'
}

/** Texto de uma instalação parcial do Kloud Games. */
export function describeKloudPartialKind(kind) {
  switch (kind) {
    case 'exe-orphan':
      return 'Instalação quebrada detectada (arquivos sem registro) — a remoção dos arquivos restantes é oferecida.'
    case 'registry-orphan':
      return 'Instalação quebrada detectada (registro sem o programa) — a desinstalação pelo registro será tentada.'
    case 'service-orphan':
      return 'Instalação quebrada detectada (só o serviço KLOUD_GAMESsvc restou) — remova o serviço.'
    default:
      return 'Instalação parcial detectada — a desinstalação tentará limpar o que for possível.'
  }
}

/** `true` quando o botão de desinstalar o Kloud Games pode habilitar. */
export function canUninstallKloud(detection) {
  if (!detection || typeof detection !== 'object') return false
  return detection.status === 'installed' || detection.status === 'partial'
}

/** `true` quando o desinstalador do Hub está disponível no app empacotado. */
export function canUninstallHub(status) {
  return Boolean(status && status.isPackaged === true && status.available === true)
}

/** Mensagem de bloqueio do fluxo do Hub (ou string vazia quando liberado). */
export function getHubGateMessage(status, loading = false) {
  if (loading) return 'Carregando status do desinstalador…'
  if (!status || typeof status !== 'object') return 'Status do desinstalador indisponível.'
  if (!status.isPackaged) {
    return 'Disponível apenas no app instalado — a desinstalação do Kolnd Hub só funciona no app empacotado.'
  }
  if (!status.available) {
    return 'Desinstalador não encontrado — desinstale pelo aplicativo Configurações do Windows → Aplicativos → Kolnd Hub.'
  }
  return ''
}

/** Monta o objeto estrito de `uninstall_hub` (nunca envia campos extras). */
export function buildHubUninstallArgs({
  confirmation = '',
  wipeUserData = false,
  skipKloud = false,
  backupPath = null
} = {}) {
  const backup = typeof backupPath === 'string' && backupPath.trim() ? backupPath.trim() : null
  return {
    confirmation: typeof confirmation === 'string' ? confirmation.trim() : '',
    wipeUserData: wipeUserData === true,
    skipKloud: skipKloud === true,
    backupPath: backup
  }
}

/** Payload de `uninstall_backup_data`: `null` ou `{ targetDir }` validado. */
export function buildBackupPayload(rawTarget) {
  const text = typeof rawTarget === 'string' ? rawTarget.trim() : ''
  return text ? { targetDir: text } : null
}

/** Normaliza um evento `uninstall:progress` (clamp 0–100). */
export function normalizeProgressEvent(payload) {
  const data = payload && typeof payload === 'object' ? payload : {}
  return {
    stepId: typeof data.stepId === 'string' ? data.stepId : '',
    status: typeof data.status === 'string' ? data.status : 'running',
    progress: Math.max(0, Math.min(100, Number(data.progress) || 0)),
    message: typeof data.message === 'string' ? data.message : null
  }
}

/** Normaliza o retorno/evento `uninstall:complete` do fluxo do Hub. */
export function normalizeHubOutcome(payload) {
  const data = payload && typeof payload === 'object' ? payload : {}
  return {
    success: data.success === true,
    spawned: data.spawned === true,
    paused: data.paused === true,
    error: typeof data.error === 'string' ? data.error : null,
    kloudError: typeof data.kloudError === 'string' ? data.kloudError : null,
    stage: typeof data.stage === 'string' ? data.stage : null,
    wipeErrors: Array.isArray(data.wipeErrors)
      ? data.wipeErrors.filter((item) => typeof item === 'string')
      : [],
    logPath: typeof data.logPath === 'string' ? data.logPath : null
  }
}

/** Normaliza o relatório do fluxo do Kloud Games. */
export function normalizeKloudReport(payload) {
  const data = payload && typeof payload === 'object' ? payload : {}
  const rawReport = data.report && typeof data.report === 'object' ? data.report : null
  const report = rawReport
    ? {
        exeGone: rawReport.exeGone === true,
        serviceGone: rawReport.serviceGone === true,
        registryGone: rawReport.registryGone === true,
        shortcutsGone: rawReport.shortcutsGone === true,
        tempCleaned: rawReport.tempCleaned === true,
        configGone: rawReport.configGone === true,
        remaining: Array.isArray(rawReport.remaining)
          ? rawReport.remaining.filter((item) => typeof item === 'string')
          : [],
        logPath: typeof rawReport.logPath === 'string' ? rawReport.logPath : ''
      }
    : null
  return {
    success: data.success === true,
    cancelled: data.cancelled === true,
    needsReboot: data.needsReboot === true,
    remaining: Array.isArray(data.remaining)
      ? data.remaining.filter((item) => typeof item === 'string')
      : [],
    logPath: typeof data.logPath === 'string' ? data.logPath : '',
    error: typeof data.error === 'string' ? data.error : null,
    stage: typeof data.stage === 'string' ? data.stage : null,
    msiexecKind: typeof data.msiexecKind === 'string' ? data.msiexecKind : null,
    report
  }
}

/** Lista de verificações do laudo pós-desinstalação do Kloud Games. */
export function kloudReportChecks(report) {
  const data = report && typeof report === 'object' ? report : {}
  return [
    { label: 'Executável KLOUD_GAMES.exe', ok: data.exeGone === true },
    { label: 'Serviço KLOUD_GAMESsvc', ok: data.serviceGone === true },
    { label: 'Registro de desinstalação', ok: data.registryGone === true },
    { label: 'Atalhos do Menu Iniciar', ok: data.shortcutsGone === true },
    { label: 'Arquivos temporários (%TEMP%\\KLOUD_GAMES)', ok: data.tempCleaned === true },
    {
      label:
        'Configurações (usuário, senha e dispositivos pareados) — config\\, %LOCALAPPDATA%\\LizardByte\\KLOUD_GAMES e %ProgramData%\\KLOUD_GAMES',
      ok: data.configGone === true
    }
  ]
}

// ── Helpers de DOM (sem innerHTML) ───────────────────────────────────────

function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function createTextField(doc, { id, label, value = '', placeholder, maxLength }) {
  const wrap = createEl(doc, 'div', 'kolnd-settings__field')
  const labelEl = createEl(doc, 'label', 'kolnd-settings__label', label)
  labelEl.htmlFor = id
  const input = createEl(doc, 'input', 'kolnd-settings__input')
  input.id = id
  input.type = 'text'
  input.value = value
  input.autocomplete = 'off'
  if (placeholder) input.placeholder = placeholder
  if (maxLength) input.maxLength = maxLength
  const error = createEl(doc, 'p', 'kolnd-settings__field-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  wrap.append(labelEl, input, error)
  return { wrap, input, error }
}

function setFieldError(field, message) {
  if (!field) return
  field.error.textContent = message ?? ''
  field.error.hidden = !message
  if (field.input) {
    if (message) field.input.setAttribute('aria-invalid', 'true')
    else field.input.removeAttribute('aria-invalid')
  }
}

function errorText(err) {
  const text = err && typeof err.message === 'string' ? err.message.trim() : ''
  return text || 'Não foi possível concluir a ação.'
}

function setButtonDisabled(groupOrButton, disabled) {
  if (!groupOrButton) return
  const button = groupOrButton.button ?? groupOrButton
  if ('disabled' in button) button.disabled = Boolean(disabled)
}

/** Painel de progresso/log ao vivo reutilizado pelos dois fluxos. */
function createRunningPanel({ doc, labels, order }) {
  const wrap = createEl(doc, 'div', 'kolnd-settings__uninstall-running')
  const statusText = createEl(doc, 'p', 'kolnd-settings__uninstall-status', 'Iniciando…')
  statusText.setAttribute('role', 'status')
  statusText.setAttribute('aria-live', 'polite')
  const stepsList = createEl(doc, 'ol', 'kolnd-settings__uninstall-steps')
  stepsList.setAttribute('aria-label', 'Etapas da desinstalação')
  const rows = new Map()
  order.forEach((id, index) => {
    const li = createEl(doc, 'li', 'kolnd-settings__uninstall-step')
    const marker = createEl(doc, 'span', 'kolnd-settings__uninstall-step-marker', String(index + 1))
    marker.setAttribute('aria-hidden', 'true')
    const label = createEl(doc, 'span', 'kolnd-settings__uninstall-step-label', labels[id] ?? id)
    li.append(marker, label)
    stepsList.append(li)
    rows.set(id, { li, marker })
  })
  const progressWrap = createEl(doc, 'div', 'kolnd-settings__progress')
  const progressBar = createEl(doc, 'div', 'kolnd-settings__progress-bar')
  progressBar.setAttribute('role', 'progressbar')
  progressBar.setAttribute('aria-valuemin', '0')
  progressBar.setAttribute('aria-valuemax', '100')
  progressBar.setAttribute('aria-valuenow', '0')
  const progressFill = createEl(doc, 'div', 'kolnd-settings__progress-fill')
  progressFill.style.width = '0%'
  progressBar.append(progressFill)
  const percent = createEl(doc, 'span', 'kolnd-settings__progress-value tnum', '0%')
  progressWrap.append(progressBar, percent)

  const logDetails = createEl(doc, 'details', 'kolnd-settings__uninstall-logs')
  const logSummary = createEl(
    doc,
    'summary',
    'kolnd-settings__uninstall-logs-summary',
    'Log ao vivo (0 linhas)'
  )
  const logBox = createEl(doc, 'div', 'kolnd-settings__uninstall-log', 'Aguardando log…')
  logDetails.append(logSummary, logBox)

  const warning = createEl(
    doc,
    'p',
    'kolnd-settings__warning',
    '⚠ Não feche a janela enquanto a desinstalação estiver em andamento.'
  )
  wrap.append(statusText, stepsList, progressWrap, logDetails, warning)

  let currentStep = null
  let logCount = 0
  const seen = new Set()

  return {
    element: wrap,
    update(event) {
      if (!event || !rows.has(event.stepId)) return
      const stepId = event.stepId
      seen.add(stepId)
      if (currentStep && currentStep !== stepId) {
        const previous = rows.get(currentStep)
        if (previous) previous.marker.textContent = '✓'
      }
      currentStep = stepId
      for (const [id, row] of rows) {
        const done = seen.has(id) && id !== stepId
        row.li.classList.toggle('kolnd-settings__uninstall-step--done', done)
        row.li.classList.toggle('kolnd-settings__uninstall-step--current', id === stepId)
      }
      const row = rows.get(stepId)
      if (row && event.status === 'done') row.marker.textContent = '✓'
      statusText.textContent = event.message || labels[stepId] || stepId
      const value = Math.max(0, Math.min(100, Number(event.progress) || 0))
      progressBar.setAttribute('aria-valuenow', String(value))
      progressFill.style.width = `${value}%`
      percent.textContent = `${value}%`
    },
    appendLog(line) {
      if (logCount === 0) logBox.textContent = ''
      logBox.append(createEl(doc, 'div', 'kolnd-settings__uninstall-log-line', line))
      logCount += 1
      while (logBox.childNodes && logBox.childNodes.length > 200) {
        logBox.removeChild(logBox.firstChild)
      }
      logSummary.textContent = `Log ao vivo (${logCount} linhas)`
    }
  }
}

// ── Controlador dos modais ───────────────────────────────────────────────

/**
 * Cria o fluxo de modais de desinstalação.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window | null,
 *   call: (command: string, args?: object) => Promise<any>,
 *   openModal: (options: object) => any,
 *   showToast?: (kind: string, message: string) => void,
 *   listenEvent?: (name: string, handler: (event: any) => void) => (() => void) | null,
 *   applyLocked?: (locked: boolean) => void,
 *   refreshLockStatus?: (options?: { render?: boolean }) => Promise<void>,
 *   onDismiss?: () => void,
 *   isLocked?: () => boolean
 * }} options
 */
export function createUninstallFlow(options = {}) {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null)
  if (!doc) throw new TypeError('createUninstallFlow precisa de um document')
  const call = options.call
  const openModal = options.openModal
  const showToast = typeof options.showToast === 'function' ? options.showToast : () => {}
  const listenEvent = typeof options.listenEvent === 'function' ? options.listenEvent : () => null
  const applyLocked = typeof options.applyLocked === 'function' ? options.applyLocked : () => {}
  const refreshLockStatus =
    typeof options.refreshLockStatus === 'function' ? options.refreshLockStatus : async () => {}
  const onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss : () => {}
  const isLocked = typeof options.isLocked === 'function' ? options.isLocked : () => false

  let active = null
  let destroyed = false

  function safeApplyLocked(value) {
    try {
      applyLocked(Boolean(value))
    } catch {
      // UI nunca derruba o fluxo
    }
  }

  function refreshLock() {
    try {
      const result = refreshLockStatus({ render: false })
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch {
      // status é defensivo
    }
  }

  function openLogs() {
    try {
      const result = call('uninstall_open_logs')
      if (result && typeof result.then === 'function') {
        result.then(
          () => {},
          (err) => showToast('error', errorText(err))
        )
      }
    } catch (err) {
      showToast('error', errorText(err))
    }
  }

  function clearListeners(session) {
    const cleanups = session.cleanups
    session.cleanups = []
    for (const cleanup of cleanups) {
      try {
        cleanup()
      } catch {
        // best-effort
      }
    }
  }

  function subscribe(session, name, handler) {
    const cleanup = listenEvent(name, handler)
    if (typeof cleanup === 'function') session.cleanups.push(cleanup)
  }

  function createSession() {
    if (active) {
      const previous = active
      active = null
      previous.dispose()
    }
    const session = {
      modal: null,
      cleanups: [],
      disposed: false,
      internalSwitch: false,
      dispose() {
        if (session.disposed) return
        session.disposed = true
        clearListeners(session)
        const modal = session.modal
        session.modal = null
        if (modal) {
          session.internalSwitch = true
          try {
            modal.destroy()
          } catch {
            // modal já removido
          }
          session.internalSwitch = false
        }
        if (active === session) active = null
      }
    }
    active = session
    return session
  }

  function setModal(session, modalOptions) {
    if (session.disposed) return null
    const previous = session.modal
    session.modal = null
    if (previous) {
      session.internalSwitch = true
      try {
        previous.close('phase-change')
      } catch {
        // modal já fechado
      }
      session.internalSwitch = false
    }
    const modal = openModal({
      ...modalOptions,
      onClose: (info) => {
        if (session.internalSwitch) return
        if (typeof modalOptions.onClose === 'function') modalOptions.onClose(info)
        session.modal = null
        session.dispose()
        if (!destroyed) onDismiss()
      }
    })
    session.modal = modal
    return modal
  }

  // ── Fluxo do Kloud Games ───────────────────────────────────────────────

  function openKloudModal(detection) {
    if (destroyed) return
    const session = createSession()

    function showConfirm(report = null) {
      let field = null
      let confirmBinding = null
      let busy = false
      const updateConfirm = () => {
        if (!field || !confirmBinding) return
        const ok =
          !busy &&
          matchesConfirmationPhrase(field.input.value, KLOUD_UNINSTALL_PHRASE) &&
          !isLocked()
        setButtonDisabled(confirmBinding, !ok)
        if (ok) setFieldError(field, '')
      }

      const content = []
      const statusText = createEl(
        doc,
        'p',
        'kolnd-settings__meta',
        describeKloudDetection(detection)
      )
      content.push(statusText)
      const intro = createEl(
        doc,
        'p',
        'kolnd-settings__note',
        'Serão removidos pelo desinstalador do Kloud Games:'
      )
      content.push(intro)
      const removals = createEl(doc, 'ul', 'kolnd-settings__uninstall-checks')
      for (const item of [
        'Programa e dados em C:\\Program Files\\KLOUD_GAMES — incluindo config\\ e credenciais (usuário, senha e dispositivos pareados)',
        'Configurações do serviço em %LOCALAPPDATA%\\LizardByte\\KLOUD_GAMES e %ProgramData%\\KLOUD_GAMES',
        'Serviço KLOUD_GAMESsvc, regras de firewall do Kloud Games, entrada do PATH e atalhos do Menu Iniciar'
      ]) {
        removals.append(createEl(doc, 'li', null, item))
      }
      content.push(removals)
      if (report && report.error) {
        content.push(createEl(doc, 'p', 'kolnd-settings__warning', `⚠ ${report.error}`))
      }
      field = createTextField(doc, {
        id: 'kolnd-uninstall-kloud-phrase',
        label: `Digite "${KLOUD_UNINSTALL_PHRASE}" para confirmar`,
        placeholder: KLOUD_UNINSTALL_PHRASE,
        maxLength: 40
      })
      field.input.addEventListener('input', () => {
        setFieldError(field, '')
        updateConfirm()
      })
      content.push(field.wrap)
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__meta',
          'Não diferencia maiúsculas/minúsculas. O MSI per-machine pede permissão (UAC).'
        )
      )

      const modal = setModal(session, {
        title: 'Desinstalar Kloud Games',
        description:
          'Digite KLOUD_GAMES para confirmar. A desinstalação é destrutiva e não pode ser desfeita.',
        destructive: true,
        content,
        actions: [
          { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
          {
            key: 'confirm',
            label: 'Desinstalar Kloud Games',
            variant: 'danger',
            primary: true,
            closeOnClick: false,
            disabled: true,
            onClick: () => {
              if (!field || busy) return false
              if (!matchesConfirmationPhrase(field.input.value, KLOUD_UNINSTALL_PHRASE)) {
                setFieldError(field, `Digite ${KLOUD_UNINSTALL_PHRASE} para confirmar.`)
                return false
              }
              busy = true
              updateConfirm()
              startRun(field.input.value)
              return false
            }
          }
        ]
      })
      confirmBinding = modal?.getAction?.('confirm') ?? null
      updateConfirm()
      if (field.input && typeof field.input.focus === 'function') field.input.focus()
    }

    function startRun(confirmation) {
      const state = { settled: false }
      const running = createRunningPanel({
        doc,
        labels: KLOUD_STEP_LABELS,
        order: KLOUD_STEP_ORDER
      })
      setModal(session, {
        title: 'Desinstalação em andamento',
        description: 'Desinstalação do Kloud Games',
        destructive: true,
        disableClose: true,
        content: [running.element]
      })
      clearListeners(session)
      subscribe(session, 'uninstall:progress', (event) => {
        running.update(normalizeProgressEvent(event?.payload))
      })
      subscribe(session, 'uninstall:log', (event) => {
        const line = typeof event?.payload === 'string' ? event.payload : ''
        if (line) running.appendLog(line)
      })
      subscribe(session, 'uninstall:complete', (event) => {
        if (state.settled) return
        finish(normalizeKloudReport(event?.payload))
      })

      safeApplyLocked(true)
      let promise
      try {
        promise = call('uninstall_kloud_games', { confirmation })
      } catch (err) {
        finish({
          success: false,
          cancelled: false,
          needsReboot: false,
          remaining: [],
          logPath: '',
          error: errorText(err),
          stage: null,
          msiexecKind: null,
          report: null
        })
        return
      }
      Promise.resolve(promise).then(
        (result) => {
          if (!state.settled) finish(normalizeKloudReport(result))
        },
        (err) => {
          if (!state.settled) {
            finish({
              success: false,
              cancelled: false,
              needsReboot: false,
              remaining: [],
              logPath: '',
              error: errorText(err),
              stage: null,
              msiexecKind: null,
              report: null
            })
          }
        }
      )

      function finish(report) {
        if (state.settled) return
        state.settled = true
        clearListeners(session)
        refreshLock()
        if (report.success) showDone(report)
        else showError(report)
      }
    }

    function showDone(report) {
      const content = []
      const remaining = report.remaining || []
      if (remaining.length > 0) {
        content.push(
          createEl(
            doc,
            'p',
            'kolnd-settings__note',
            'Alguns itens não puderam ser removidos automaticamente:'
          )
        )
        const list = createEl(doc, 'ul', 'kolnd-settings__uninstall-remaining')
        for (const item of remaining) list.append(createEl(doc, 'li', null, `⚠ ${item}`))
        content.push(list)
      } else {
        const list = createEl(doc, 'ul', 'kolnd-settings__uninstall-checks')
        for (const check of kloudReportChecks(report.report)) {
          const li = createEl(
            doc,
            'li',
            check.ok
              ? 'kolnd-settings__uninstall-check--ok'
              : 'kolnd-settings__uninstall-check--fail',
            `${check.ok ? '✓' : '⚠'} ${check.label}`
          )
          list.append(li)
        }
        content.push(list)
      }
      if (report.needsReboot) {
        content.push(
          createEl(doc, 'p', 'kolnd-settings__warning', '⚠ Reinicie o PC para concluir a remoção.')
        )
      }
      setModal(session, {
        title:
          remaining.length > 0
            ? 'Desinstalação concluída parcialmente'
            : 'Kloud Games desinstalado',
        description: 'Laudo da remoção',
        destructive: false,
        content,
        actions: [
          {
            key: 'logs',
            label: 'Abrir pasta de logs',
            variant: 'ghost',
            closeOnClick: false,
            onClick: () => {
              openLogs()
              return false
            }
          },
          {
            key: 'close',
            label: 'Concluir',
            variant: 'secondary',
            primary: true,
            closeOnClick: true
          }
        ]
      })
      showToast(
        remaining.length > 0 ? 'info' : 'success',
        remaining.length > 0
          ? 'Kloud Games desinstalado parcialmente. Alguns itens permaneceram.'
          : 'Kloud Games desinstalado.'
      )
    }

    function showError(report) {
      const neutral = report.msiexecKind === 'cancelled'
      const content = []
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__note',
          neutral
            ? 'Cancelado por você.'
            : report.error || 'Não foi possível desinstalar o Kloud Games.'
        )
      )
      if (report.stage === 'kill') {
        content.push(
          createEl(
            doc,
            'p',
            'kolnd-settings__warning',
            '⚠ Não foi possível encerrar o processo KLOUD_GAMES.exe automaticamente (as duas tentativas de taskkill falharam). Por isso o MSI não foi iniciado — nada foi removido. Feche-o pelo Gerenciador de Tarefas (Ctrl + Shift + Esc → Detalhes → KLOUD_GAMES.exe → Finalizar tarefa) e tente de novo.'
          )
        )
      }
      setModal(session, {
        title: neutral ? 'Cancelado por você.' : 'Falha ao desinstalar',
        description: 'Desinstalação do Kloud Games',
        destructive: false,
        content,
        actions: [
          {
            key: 'retry',
            label: 'Tentar novamente',
            variant: neutral ? 'secondary' : 'danger',
            primary: true,
            closeOnClick: false,
            onClick: () => {
              showConfirm(report)
              return false
            }
          },
          {
            key: 'logs',
            label: 'Abrir pasta de logs',
            variant: 'ghost',
            closeOnClick: false,
            onClick: () => {
              openLogs()
              return false
            }
          },
          {
            key: 'close',
            label: 'Fechar',
            variant: 'secondary',
            closeOnClick: true
          }
        ]
      })
      showToast(
        neutral ? 'info' : 'error',
        neutral
          ? 'Desinstalação cancelada.'
          : `Falha ao desinstalar o Kloud Games: ${report.error || 'erro desconhecido'}`
      )
    }

    showConfirm()
  }

  // ── Fluxo do Kolnd Hub ─────────────────────────────────────────────────

  function openHubModal(hubStatus) {
    if (destroyed) return
    const session = createSession()
    let flowParams = {
      confirmation: '',
      wipeUserData: false,
      skipKloud: false,
      backupPath: null
    }

    function showConfirm({ outcome = null } = {}) {
      let field = null
      let confirmBinding = null
      let busy = false
      let wipe = flowParams.wipeUserData
      let backupPath = flowParams.backupPath
      let backupState = backupPath ? 'done' : 'idle'
      let backupError = null
      let backupButton = null
      let backupStatus = null
      let backupPathNode = null
      let wipeList = null
      let modal = null

      const gateOk = canUninstallHub(hubStatus) && !isLocked()
      const updateConfirm = () => {
        if (!field || !confirmBinding) return
        const ok =
          !busy && gateOk && matchesConfirmationPhrase(field.input.value, HUB_UNINSTALL_PHRASE)
        setButtonDisabled(confirmBinding, !ok)
        if (ok) setFieldError(field, '')
      }

      const content = []
      const steps = createEl(doc, 'ol', 'kolnd-settings__uninstall-steps')
      for (const item of [
        'Kloud Games será desinstalado primeiro (se estiver instalado) — configurações e serviço são removidos. Se algo falhar, você decide se desinstala só o Hub.',
        'O desinstalador do Kolnd Hub remove a pasta de instalação, os atalhos e a entrada em Aplicativos (NSIS per-user, sem exigir administrador).',
        'Só se você escolher "apagar meus dados": %APPDATA%\\kolnd-hub e %APPDATA%\\absolem são apagados item a item (irreversível).'
      ]) {
        steps.append(createEl(doc, 'li', null, item))
      }
      content.push(steps)

      if (!gateOk) {
        content.push(
          createEl(doc, 'p', 'kolnd-settings__warning', `⚠ ${getHubGateMessage(hubStatus)}`)
        )
      }

      if (outcome && !outcome.success && !outcome.paused) {
        content.push(
          createEl(
            doc,
            'p',
            'kolnd-settings__warning',
            `⚠ ${outcome.error || 'Não foi possível desinstalar o Kolnd Hub.'}`
          )
        )
        if (outcome.wipeErrors.length > 0) {
          const wipeErrorsBox = createEl(doc, 'div', 'kolnd-settings__warning')
          wipeErrorsBox.append(
            createEl(
              doc,
              'p',
              null,
              `⚠ ${outcome.wipeErrors.length} ${
                outcome.wipeErrors.length === 1 ? 'item não pôde' : 'itens não puderam'
              } ser apagados — o restante foi removido normalmente.`
            )
          )
          const list = createEl(doc, 'ul', 'kolnd-settings__uninstall-remaining')
          for (const item of outcome.wipeErrors) list.append(createEl(doc, 'li', null, `• ${item}`))
          wipeErrorsBox.append(list)
          content.push(wipeErrorsBox)
        }
      }

      // ── Opções de dados ──────────────────────────────────────────────
      const dataBox = createEl(doc, 'div', 'kolnd-settings__uninstall-choice')
      const keepLabel = createEl(doc, 'label', 'kolnd-settings__choice')
      const keepInput = createEl(doc, 'input')
      keepInput.type = 'radio'
      keepInput.name = 'kolnd-hub-data'
      keepInput.checked = !wipe
      keepLabel.append(
        keepInput,
        createEl(
          doc,
          'span',
          null,
          'Manter meus dados e configurações (recomendado): %APPDATA%\\kolnd-hub e %APPDATA%\\absolem ficam intactos.'
        )
      )
      const wipeLabel = createEl(doc, 'label', 'kolnd-settings__choice')
      const wipeInput = createEl(doc, 'input')
      wipeInput.type = 'radio'
      wipeInput.name = 'kolnd-hub-data'
      wipeInput.checked = wipe
      wipeLabel.append(
        wipeInput,
        createEl(
          doc,
          'span',
          null,
          'Apagar também meus dados e configurações (irreversível): config.json, logs, ícones, %APPDATA%\\absolem e memória do Absolem.'
        )
      )
      wipeList = createEl(
        doc,
        'p',
        'kolnd-settings__warning',
        '⚠ O apagamento é irreversível. Só acontece depois de o desinstalador ser iniciado com sucesso.'
      )
      wipeList.hidden = !wipe
      const applyChoice = (next) => {
        wipe = Boolean(next)
        keepInput.checked = !wipe
        wipeInput.checked = wipe
        wipeList.hidden = !wipe
        flowParams.wipeUserData = wipe
      }
      keepInput.addEventListener('change', () => applyChoice(false))
      wipeInput.addEventListener('change', () => applyChoice(true))
      dataBox.append(keepLabel, wipeLabel, wipeList)
      content.push(dataBox)

      // ── Backup voluntário ────────────────────────────────────────────
      const backupBox = createEl(doc, 'div', 'kolnd-settings__uninstall-backup')
      const targetField = createTextField(doc, {
        id: 'kolnd-uninstall-backup-target',
        label: 'Pasta de destino do backup (opcional — em branco usa Documentos)',
        placeholder: 'C:\\Backups',
        maxLength: 1024
      })
      backupButton = createButton({
        doc,
        label: 'Fazer backup dos meus dados',
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          if (backupState === 'busy') return
          startBackup()
        }
      })
      backupStatus = createEl(doc, 'p', 'kolnd-settings__meta', '')
      backupPathNode = createEl(doc, 'p', 'kolnd-settings__meta tnum', '')
      backupStatus.hidden = backupState === 'idle'
      backupPathNode.hidden = backupState !== 'done'
      backupBox.append(targetField.wrap, backupButton, backupStatus, backupPathNode)
      content.push(backupBox)
      updateBackupUi()

      function updateBackupUi() {
        if (!backupButton || !backupStatus || !backupPathNode) return
        setButtonDisabled(backupButton, backupState === 'busy')
        backupStatus.hidden = backupState === 'idle' || backupState === 'done'
        backupPathNode.hidden = backupState !== 'done'
        if (backupState === 'busy') backupStatus.textContent = 'Fazendo backup…'
        else if (backupState === 'error')
          backupStatus.textContent = `⚠ ${backupError || 'Não foi possível fazer o backup dos dados.'}`
        else backupStatus.textContent = ''
        if (backupState === 'done' && backupPath) {
          backupPathNode.textContent = `✓ Backup salvo em: ${backupPath}`
        } else {
          backupPathNode.textContent = ''
        }
      }

      function startBackup() {
        backupState = 'busy'
        backupError = null
        updateBackupUi()
        let promise
        try {
          promise = call('uninstall_backup_data', {
            payload: buildBackupPayload(targetField.input.value)
          })
        } catch (err) {
          backupError = errorText(err)
          backupState = 'error'
          updateBackupUi()
          return
        }
        Promise.resolve(promise).then(
          (result) => {
            if (session.disposed || session.modal !== modal) return
            if (result && result.success) {
              backupPath = typeof result.path === 'string' ? result.path : null
              flowParams.backupPath = backupPath
              backupState = 'done'
            } else {
              backupError =
                (result && typeof result.error === 'string' && result.error) ||
                'Não foi possível fazer o backup dos dados.'
              backupState = 'error'
            }
            updateBackupUi()
          },
          (err) => {
            if (session.disposed || session.modal !== modal) return
            backupError = errorText(err)
            backupState = 'error'
            updateBackupUi()
          }
        )
      }

      field = createTextField(doc, {
        id: 'kolnd-uninstall-hub-phrase',
        label: `Digite "${HUB_UNINSTALL_PHRASE}" para confirmar`,
        value: flowParams.confirmation,
        placeholder: HUB_UNINSTALL_PHRASE,
        maxLength: 40
      })
      field.input.addEventListener('input', () => {
        flowParams.confirmation = field.input.value
        setFieldError(field, '')
        updateConfirm()
      })
      content.push(field.wrap)
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__meta',
          'Não diferencia maiúsculas/minúsculas. A interface fica travada durante todo o fluxo destrutivo.'
        )
      )

      modal = setModal(session, {
        title: 'Desinstalar o Kolnd Hub?',
        description:
          'Digite Kolnd Hub para confirmar. A desinstalação é destrutiva e não pode ser desfeita.',
        destructive: true,
        content,
        actions: [
          { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true },
          {
            key: 'confirm',
            label: 'Desinstalar Kolnd Hub',
            variant: 'danger',
            primary: true,
            closeOnClick: false,
            disabled: true,
            onClick: () => {
              if (!field || busy) return false
              if (!matchesConfirmationPhrase(field.input.value, HUB_UNINSTALL_PHRASE)) {
                setFieldError(field, `Digite ${HUB_UNINSTALL_PHRASE} para confirmar.`)
                return false
              }
              busy = true
              updateConfirm()
              flowParams = {
                confirmation: field.input.value,
                wipeUserData: wipe,
                skipKloud: false,
                backupPath
              }
              startHubRun(flowParams)
              return false
            }
          }
        ]
      })
      confirmBinding = modal?.getAction?.('confirm') ?? null
      updateConfirm()
      if (field.input && typeof field.input.focus === 'function') field.input.focus()
    }

    function startHubRun(params) {
      const state = { settled: false }
      const running = createRunningPanel({
        doc,
        labels: HUB_STEP_LABELS,
        order: HUB_STEP_ORDER
      })
      setModal(session, {
        title: 'Desinstalação em andamento',
        description: 'Desinstalação do Kolnd Hub',
        destructive: true,
        disableClose: true,
        content: [running.element]
      })
      clearListeners(session)
      subscribe(session, 'uninstall:progress', (event) => {
        const progress = normalizeProgressEvent(event?.payload)
        if (Object.prototype.hasOwnProperty.call(HUB_STEP_LABELS, progress.stepId)) {
          running.update(progress)
        }
      })
      subscribe(session, 'uninstall:log', (event) => {
        const line = typeof event?.payload === 'string' ? event.payload : ''
        if (line) running.appendLog(line)
      })
      subscribe(session, 'uninstall:complete', (event) => {
        if (state.settled) return
        finish(normalizeHubOutcome(event?.payload))
      })

      safeApplyLocked(true)
      let promise
      try {
        promise = call('uninstall_hub', { args: buildHubUninstallArgs(params) })
      } catch (err) {
        finish({ success: false, error: errorText(err) })
        return
      }
      Promise.resolve(promise).then(
        (result) => {
          if (!state.settled) finish(normalizeHubOutcome(result))
        },
        (err) => {
          if (!state.settled) {
            finish({
              success: false,
              spawned: false,
              paused: false,
              error: errorText(err),
              kloudError: null,
              stage: null,
              wipeErrors: [],
              logPath: null
            })
          }
        }
      )

      function finish(rawOutcome) {
        if (state.settled) return
        state.settled = true
        clearListeners(session)
        refreshLock()
        const outcome = normalizeHubOutcome(rawOutcome)
        if (outcome.paused) {
          showChoice(outcome)
        } else if (!outcome.success) {
          showToast(
            'error',
            `Falha ao desinstalar o Kolnd Hub: ${
              outcome.error || 'não foi possível concluir a desinstalação'
            }`
          )
          showConfirm({ outcome })
        } else {
          showHubDone(outcome)
        }
      }
    }

    function showChoice(outcome) {
      const content = []
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__note',
          `Não foi possível desinstalar o Kloud Games (motivo: ${
            outcome.kloudError || outcome.error || 'desconhecido'
          }). Deseja desinstalar apenas o Kolnd Hub mesmo assim?`
        )
      )
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__meta',
          `Sua escolha de dados (${
            flowParams.wipeUserData ? 'apagar tudo' : 'manter meus dados'
          }${flowParams.backupPath ? ', backup feito' : ''}) será mantida.`
        )
      )
      setModal(session, {
        title: 'Não foi possível desinstalar o Kloud Games',
        description: 'Escolha como continuar a desinstalação do Kolnd Hub',
        destructive: true,
        content,
        actions: [
          {
            key: 'hub-only',
            label: 'Desinstalar só o Hub',
            variant: 'danger',
            primary: true,
            closeOnClick: false,
            onClick: () => {
              flowParams = { ...flowParams, skipKloud: true }
              startHubRun(flowParams)
              return false
            }
          },
          { key: 'cancel', label: 'Cancelar', variant: 'secondary', cancel: true }
        ]
      })
    }

    function showHubDone(outcome) {
      const content = []
      content.push(
        createEl(
          doc,
          'p',
          'kolnd-settings__note',
          'O desinstalador do Kolnd Hub foi iniciado. O Hub vai encerrar para o desinstalador concluir — não feche a janela manualmente.'
        )
      )
      if (outcome.wipeErrors.length > 0) {
        content.push(
          createEl(
            doc,
            'p',
            'kolnd-settings__warning',
            `⚠ ${outcome.wipeErrors.length} ${
              outcome.wipeErrors.length === 1 ? 'item não pôde' : 'itens não puderam'
            } ser apagados (travados por outro programa/antivírus) — o restante foi removido normalmente. Detalhes no log.`
          )
        )
        const list = createEl(doc, 'ul', 'kolnd-settings__uninstall-remaining')
        for (const item of outcome.wipeErrors) list.append(createEl(doc, 'li', null, `• ${item}`))
        content.push(list)
      }
      setModal(session, {
        title: 'Desinstalador do Kolnd Hub iniciado',
        description: 'O Kolnd Hub vai encerrar para o desinstalador concluir',
        destructive: false,
        content,
        actions: [
          {
            key: 'logs',
            label: 'Abrir pasta de logs',
            variant: 'ghost',
            closeOnClick: false,
            onClick: () => {
              openLogs()
              return false
            }
          },
          {
            key: 'close',
            label: 'Fechar',
            variant: 'secondary',
            primary: true,
            closeOnClick: true
          }
        ]
      })
      showToast('success', 'Desinstalador do Kolnd Hub iniciado. O Hub vai encerrar.')
    }

    showConfirm()
  }

  return {
    openKloud: (detection) => openKloudModal(detection),
    openHub: (hubStatus) => openHubModal(hubStatus),
    destroy: () => {
      if (destroyed) return
      destroyed = true
      if (active) {
        const session = active
        active = null
        session.dispose()
      }
    }
  }
}
