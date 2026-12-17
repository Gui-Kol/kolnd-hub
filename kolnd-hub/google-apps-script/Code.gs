/**
 * Kolnd Hub - endpoint de telemetria Google Apps Script.
 * Deployment Web App: executar como proprietário; acesso anônimo necessário.
 * Segredos e Spreadsheet ID são obtidos exclusivamente de Script Properties.
 */
const KH = Object.freeze({
  KEY_PROPERTY: 'KOLND_HUB_API_KEY',
  SHEET_PROPERTY: 'KOLND_HUB_SPREADSHEET_ID',
  BACKUP_FOLDER_PROPERTY: 'KOLND_HUB_BACKUP_FOLDER_ID',
  RETENTION_PROPERTY: 'KOLND_HUB_RETENTION_DIAS',
  MAX_BODY: 24 * 1024,
  MAX_BATCH: 10,
  MAX_TEXT: 240,
  MAX_STACK: 4000,
  MAX_FEEDBACK: 3000,
  MAX_AGE_MS: 7 * 24 * 60 * 60 * 1000,
  MAX_FUTURE_MS: 5 * 60 * 1000,
  ACTIONS: ['session_start', 'session_end', 'navigation', 'action'],
  AREAS: [
    'dashboard',
    'biblioteca',
    'monitor',
    'saude',
    'configuracoes',
    'organizador',
    'chat',
    'outro'
  ],
  EVENT_ACTIONS: ['open', 'close', 'start', 'stop', 'save', 'cancel', 'refresh', 'export', 'other'],
  ERROR_TYPES: ['uncaught', 'handled', 'operation'],
  ERROR_MESSAGES: [
    'operation_failed',
    'network_unavailable',
    'request_timeout',
    'invalid_response',
    'invalid_input',
    'unknown_error'
  ],
  FEEDBACK_CATEGORIES: ['sugestao', 'problema', 'elogio', 'outro'],
  CONFIG_KEYS: ['betaEnabled', 'message'],
  HEADERS: {
    Eventos: [
      'recebidoEm',
      'eventId',
      'installationId',
      'nomePc',
      'timestamp',
      'tipo',
      'area',
      'acao',
      'versao'
    ],
    Erros: [
      'recebidoEm',
      'eventId',
      'installationId',
      'nomePc',
      'timestamp',
      'tipo',
      'tela',
      'mensagem',
      'stack'
    ],
    Feedback: [
      'recebidoEm',
      'installationId',
      'nomePc',
      'timestamp',
      'categoria',
      'mensagem',
      'versao'
    ],
    Licencas: ['installationId', 'status', 'expiraEm', 'atualizadoEm', 'observacao'],
    Configuracoes: ['chave', 'valorJson', 'atualizadoEm'],
    Dashboard: ['Indicador', 'Valor']
  }
})

function doPost(e) {
  try {
    const raw =
      e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : ''
    if (!raw || raw.length > KH.MAX_BODY || Utilities.newBlob(raw).getBytes().length > KH.MAX_BODY)
      return response_(false, 'payload_invalido')
    let input
    try {
      input = JSON.parse(raw)
    } catch (_) {
      return response_(false, 'payload_invalido')
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return response_(false, 'payload_invalido')
    const suppliedKey = typeof input.key === 'string' ? input.key : ''
    const expectedKey = PropertiesService.getScriptProperties().getProperty(KH.KEY_PROPERTY) || ''
    if (
      expectedKey.length < 32 ||
      expectedKey.length > 256 ||
      suppliedKey.length > 256 ||
      !constantTimeEqual_(suppliedKey, expectedKey)
    ) {
      return response_(false, 'nao_autorizado')
    }
    const action = input.action
    const actionFields = {
      'config.get': [],
      'license.check': [],
      'event.batch': ['events'],
      'error.create': ['error'],
      'feedback.create': ['feedback']
    }
    if (!Object.prototype.hasOwnProperty.call(actionFields, action))
      return response_(false, 'acao_invalida')
    if (
      !hasOnlyKeys_(
        input,
        ['key', 'action', 'installationId', 'deviceName'].concat(actionFields[action])
      )
    )
      return response_(false, 'dados_invalidos')
    const book = openBook_()
    if (action === 'config.get') return getConfig_(book)
    if (action === 'license.check') return checkLicense_(book, input.installationId)
    if (action === 'event.batch') return writeEvents_(book, input)
    if (action === 'error.create') return writeError_(book, input)
    if (action === 'feedback.create') return writeFeedback_(book, input)
    return response_(false, 'acao_invalida')
  } catch (_) {
    // Não registrar corpo, chave, exceção ou conteúdo fornecido pelo cliente.
    return response_(false, 'falha_interna')
  }
}

function doGet() {
  return response_(false, 'use_post_json')
}

function openBook_() {
  const id = PropertiesService.getScriptProperties().getProperty(KH.SHEET_PROPERTY) || ''
  if (!/^[\w-]{20,}$/.test(id)) throw new Error('config')
  const book = SpreadsheetApp.openById(id)
  Object.keys(KH.HEADERS).forEach(function (name) {
    let sheet = book.getSheetByName(name)
    if (!sheet) sheet = book.insertSheet(name)
    const headers = KH.HEADERS[name]
    if (sheet.getLastRow() === 0) sheet.getRange(1, 1, 1, headers.length).setValues([headers])
  })
  return book
}

function headersMatch_(actual, expected) {
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) return false
  }
  for (let i = expected.length; i < actual.length; i++) {
    if (actual[i] !== '') return false
  }
  return true
}

function telemetrySheet_(book, name) {
  const sheet = book.getSheetByName(name)
  const headers = KH.HEADERS[name]
  const actual = sheet.getRange(1, 1, 1, headers.length).getValues()[0]
  // Nunca grava em posições presumidas quando a planilha ainda não foi migrada.
  if (!headersMatch_(actual, headers)) throw new Error('cabecalho_desatualizado')
  return sheet
}

function migrateTelemetryHeaders_(book) {
  const names = ['Eventos', 'Erros', 'Feedback']
  names.forEach(function (name) {
    const sheet = book.getSheetByName(name)
    const headers = KH.HEADERS[name]
    const actual = sheet.getRange(1, 1, 1, headers.length).getValues()[0]
    if (headersMatch_(actual, headers)) return
    const legacy = headers.filter(function (header) {
      return header !== 'nomePc'
    })
    if (!headersMatch_(actual, legacy)) throw new Error('cabecalho_invalido')
    const deviceColumn = headers.indexOf('nomePc') + 1
    sheet.insertColumns(deviceColumn, 1)
    sheet.getRange(1, deviceColumn).setValue('nomePc')
  })
}

function withLock_(callback) {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(5000)) return response_(false, 'ocupado')
  try {
    return callback()
  } finally {
    lock.releaseLock()
  }
}

function writeEvents_(book, input) {
  const installationId = validInstallation_(input.installationId)
  const deviceName = validDeviceName_(input.deviceName)
  if (
    !installationId ||
    !deviceName ||
    !Array.isArray(input.events) ||
    input.events.length < 1 ||
    input.events.length > KH.MAX_BATCH
  ) {
    return response_(false, 'dados_invalidos')
  }
  const now = Date.now()
  const rows = []
  const seen = {}
  let inputDuplicates = 0
  for (let i = 0; i < input.events.length; i++) {
    const item = input.events[i]
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !validId_(item.eventId) ||
      !hasOnlyKeys_(item, ['eventId', 'timestamp', 'type', 'area', 'action', 'version'])
    )
      return response_(false, 'evento_invalido')
    const eventId = item.eventId.toLowerCase()
    if (seen[eventId]) {
      inputDuplicates++
      continue
    }
    seen[eventId] = true
    const timestamp = validTimestamp_(item.timestamp, now)
    if (
      !timestamp ||
      KH.ACTIONS.indexOf(item.type) < 0 ||
      !validListedLabel_(item.area, KH.AREAS) ||
      !validListedLabel_(item.action, KH.EVENT_ACTIONS) ||
      !validVersion_(item.version)
    )
      return response_(false, 'evento_invalido')
    rows.push([
      new Date().toISOString(),
      eventId,
      installationId,
      deviceName,
      timestamp,
      item.type,
      item.area,
      item.action,
      item.version
    ])
  }
  const sheet = telemetrySheet_(book, 'Eventos')
  return withLock_(function () {
    const existing = existingIds_(
      sheet,
      rows.map(function (row) {
        return row[1]
      })
    )
    const fresh = rows.filter(function (row) {
      return !existing[row[1]]
    })
    if (fresh.length)
      sheet.getRange(sheet.getLastRow() + 1, 1, fresh.length, fresh[0].length).setValues(fresh)
    return response_(true, 'ok', {
      accepted: fresh.length,
      duplicates: inputDuplicates + rows.length - fresh.length
    })
  })
}

function writeError_(book, input) {
  const installationId = validInstallation_(input.installationId)
  const deviceName = validDeviceName_(input.deviceName)
  const item = input.error
  if (
    !installationId ||
    !deviceName ||
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    !validId_(item.eventId) ||
    !hasOnlyKeys_(item, ['eventId', 'timestamp', 'type', 'screen', 'message', 'stack']) ||
    (item.stack !== undefined && typeof item.stack !== 'string')
  )
    return response_(false, 'erro_invalido')
  const timestamp = validTimestamp_(item.timestamp, Date.now())
  if (
    !timestamp ||
    KH.ERROR_TYPES.indexOf(item.type) < 0 ||
    !validListedLabel_(item.screen, KH.AREAS) ||
    KH.ERROR_MESSAGES.indexOf(item.message) < 0
  )
    return response_(false, 'erro_invalido')
  const row = [
    new Date().toISOString(),
    item.eventId.toLowerCase(),
    installationId,
    deviceName,
    timestamp,
    item.type,
    item.screen,
    item.message,
    safeStack_(item.stack)
  ]
  const sheet = telemetrySheet_(book, 'Erros')
  return withLock_(function () {
    if (existingIds_(sheet, [row[1]])[row[1]]) return response_(true, 'duplicado', { accepted: 0 })
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row])
    return response_(true, 'ok', { accepted: 1 })
  })
}

function writeFeedback_(book, input) {
  const installationId = validInstallation_(input.installationId)
  const deviceName = validDeviceName_(input.deviceName)
  const item = input.feedback
  if (
    !installationId ||
    !deviceName ||
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item) ||
    !hasOnlyKeys_(item, ['timestamp', 'category', 'message', 'version'])
  )
    return response_(false, 'feedback_invalido')
  const timestamp = validTimestamp_(item.timestamp, Date.now())
  const message = safeMessage_(item.message, KH.MAX_FEEDBACK)
  if (
    !timestamp ||
    !message ||
    containsSensitive_(message) ||
    !validVersion_(item.version) ||
    KH.FEEDBACK_CATEGORIES.indexOf(item.category) < 0
  )
    return response_(false, 'feedback_invalido')
  const row = [
    new Date().toISOString(),
    installationId,
    deviceName,
    timestamp,
    item.category,
    message,
    item.version
  ]
  const sheet = telemetrySheet_(book, 'Feedback')
  return withLock_(function () {
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, row.length).setValues([row])
    return response_(true, 'ok', { accepted: 1 })
  })
}

function getConfig_(book) {
  const sheet = book.getSheetByName('Configuracoes')
  const values =
    sheet.getLastRow() > 1
      ? sheet.getRange(2, 1, Math.min(sheet.getLastRow() - 1, 100), 2).getValues()
      : []
  const config = {}
  values.forEach(function (row) {
    if (typeof row[0] !== 'string' || KH.CONFIG_KEYS.indexOf(row[0]) < 0) return
    try {
      const envelope = JSON.parse(String(row[1]))
      if (
        !envelope ||
        typeof envelope !== 'object' ||
        Array.isArray(envelope) ||
        !hasOnlyKeys_(envelope, ['value'])
      )
        return
      const value = envelope.value
      if (row[0] === 'betaEnabled' && typeof value === 'boolean') config.betaEnabled = value
      if (
        row[0] === 'message' &&
        typeof value === 'string' &&
        value.length <= 160 &&
        !/[<>]/.test(value) &&
        !containsSensitive_(value)
      )
        config.message = value
    } catch (_) {
      /* Configuração inválida falha fechada e não é registrada. */
    }
  })
  return response_(true, 'ok', { config: config })
}

function checkLicense_(book, rawId) {
  const installationId = validInstallation_(rawId)
  if (!installationId) return response_(false, 'installation_id_invalido')
  const sheet = book.getSheetByName('Licencas')
  const last = sheet.getLastRow()
  if (last < 2)
    return response_(true, 'ok', { license: { status: 'NAO_REGISTRADA', expiresAt: null } })
  const rows = sheet
    .getRange(2, 1, last - 1, 3)
    .getValues()
    .filter(function (row) {
      return row[0] === installationId
    })
  if (!rows.length)
    return response_(true, 'ok', { license: { status: 'NAO_REGISTRADA', expiresAt: null } })
  // GUID duplicado é inconsistência operacional: nunca escolher a concessão mais permissiva.
  if (rows.length > 1)
    return response_(true, 'ok', { license: { status: 'BLOQUEADO', expiresAt: null } })
  const row = rows[0]
  let status = ['ATIVO', 'SUSPENSO', 'BLOQUEADO'].indexOf(row[1]) >= 0 ? row[1] : 'BLOQUEADO'
  const expiry = row[2] ? new Date(row[2]) : null
  const validExpiry = expiry && isFinite(expiry.getTime())
  if (status === 'ATIVO' && expiry && (!validExpiry || expiry.getTime() <= Date.now()))
    status = 'EXPIRADO'
  return response_(true, 'ok', {
    license: { status: status, expiresAt: validExpiry ? expiry.toISOString() : null }
  })
}

function existingIds_(sheet, ids) {
  const found = {}
  if (!ids.length || sheet.getLastRow() < 2) return found
  // Busca apenas IDs recentes: reduz custo em cada lote; o cliente mantém lotes pequenos.
  const start = Math.max(2, sheet.getLastRow() - 4999)
  sheet
    .getRange(start, 2, sheet.getLastRow() - start + 1, 1)
    .getValues()
    .forEach(function (row) {
      if (ids.indexOf(row[0]) >= 0) found[row[0]] = true
    })
  return found
}

function validInstallation_(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : ''
}
function validId_(value) {
  return validInstallation_(value) !== ''
}
function validDeviceName_(value) {
  return typeof value === 'string' &&
    value.length <= 63 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/.test(value)
    ? value
    : ''
}
function hasOnlyKeys_(value, allowed) {
  return Object.keys(value).every(function (key) {
    return allowed.indexOf(key) >= 0
  })
}
function validListedLabel_(value, allowed) {
  return (
    typeof value === 'string' &&
    /^[a-z][a-z0-9_-]{0,31}$/.test(value) &&
    allowed.indexOf(value) >= 0
  )
}
function validVersion_(value) {
  return typeof value === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(value)
}
function containsSensitive_(value) {
  return (
    /(?:[a-z]:\\|\\\\|https?:\/\/|\b[^\s@]+@[^\s@]+\.[^\s@]+\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:[0-9a-f]{1,4}:){2,}[0-9a-f:]*\b|\b(?:token|password|senha|api[_ -]?key|authorization|bearer)\s*[:=]?(?:\s+\S+)?)/i.test(
      value
    ) ||
    /(?:^|\s)(?:\/(?:home|users|var|etc|tmp|opt)\/|--?[a-z][\w-]*=|(?:powershell|cmd|bash|sh)(?:\.exe)?\s)/i.test(
      value
    )
  )
}
function validTimestamp_(value, now) {
  if (
    typeof value !== 'string' ||
    value.length > 30 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)
  )
    return ''
  const parsed = Date.parse(value)
  return isFinite(parsed) && parsed >= now - KH.MAX_AGE_MS && parsed <= now + KH.MAX_FUTURE_MS
    ? new Date(parsed).toISOString()
    : ''
}
function safeMessage_(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) return ''
  const clean = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  // Google Sheets trata texto prefixado como fórmula; prefixa apóstrofo mesmo com espaços.
  return /^[=+\-@]/.test(clean) ? "'" + clean : clean
}
function safeStack_(value) {
  if (typeof value !== 'string') return ''
  const clean = value
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s)]+/g, '[caminho]')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g, '[email]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[ip]')
    .replace(
      /\b(?:token|password|senha|api[_ -]?key|authorization|bearer)\s*[:=]?\s*\S+/gi,
      '[segredo]'
    )
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, KH.MAX_STACK)
    .trim()
  if (containsSensitive_(clean)) return ''
  return /^[=+\-@]/.test(clean) ? "'" + clean : clean
}
function constantTimeEqual_(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
function response_(ok, code, extra) {
  const body = Object.assign({ ok: ok, code: code }, extra || {})
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(
    ContentService.MimeType.JSON
  )
}

/** Executar pelo editor na primeira implantação e após atualizar os cabeçalhos/Dashboard. */
function setupKolndHubSheets() {
  const book = openBook_()
  migrateTelemetryHeaders_(book)
  const dashboard = book.getSheetByName('Dashboard')
  if (!dashboard) throw new Error('dashboard_ausente')
  const dashboardRange = dashboard.getRange(1, 1, 80, 12)
  // A API expõe clearContent (singular); fallback cobre ambientes sem esse método.
  if (typeof dashboardRange.clearContent === 'function') {
    dashboardRange.clearContent()
  } else if (typeof dashboardRange.clear === 'function') {
    dashboardRange.clear()
  } else {
    throw new Error('dashboard_sem_limpeza')
  }
  dashboard.getCharts().forEach(function (chart) {
    const anchor = chart.getContainerInfo()
    if (anchor.getAnchorRow() <= 80 && anchor.getAnchorColumn() <= 12) dashboard.removeChart(chart)
  })

  dashboard.getRange(1, 1).setValue('Kolnd Hub — Telemetria')
  dashboard
    .getRange(2, 1)
    .setValue('Indicadores agregados; instalações e nomes de PC não são expostos nos gráficos.')
  dashboard.getRange(1, 1, 1, 12).setBackground('#17365D').setFontColor('#FFFFFF')
  dashboard.getRange(1, 1).setFontSize(16).setFontWeight('bold')
  dashboard.getRange(2, 1, 1, 12).setBackground('#E8F0FE').setFontColor('#44546A')
  dashboard.getRange(3, 1, 8, 2).setValues([
    ['Indicador', 'Valor'],
    ['Eventos recebidos', '=COUNTA(Eventos!$B$2:$B)'],
    ['Erros recebidos', '=COUNTA(Erros!$B$2:$B)'],
    ['Feedback recebido', '=COUNTA(Feedback!$A$2:$A)'],
    ['Instalações distintas', '=COUNTUNIQUE(Eventos!$C$2:$C,Erros!$C$2:$C,Feedback!$B$2:$B)'],
    ['PCs distintos identificados', '=COUNTUNIQUE(Eventos!$D$2:$D,Erros!$D$2:$D,Feedback!$C$2:$C)'],
    ['Último recebimento (UTC)', latestReceivedFormula_()],
    [
      'Registros sem nome do PC',
      '=COUNTIFS(Eventos!$B$2:$B,"<>",Eventos!$D$2:$D,"")+COUNTIFS(Erros!$B$2:$B,"<>",Erros!$D$2:$D,"")+COUNTIFS(Feedback!$A$2:$A,"<>",Feedback!$C$2:$C,"")'
    ]
  ])
  styleDashboardHeader_(dashboard.getRange(3, 1, 1, 2))
  dashboard.getRange(4, 2, 5, 1).setNumberFormat('0')
  dashboard.getRange(10, 2).setNumberFormat('0')

  writeDashboardDistribution_(dashboard, 3, 4, 'Tipo de evento', KH.ACTIONS, 'Eventos', 'B', 'F')
  writeDashboardDistribution_(dashboard, 3, 7, 'Área dos eventos', KH.AREAS, 'Eventos', 'B', 'G')
  writeDashboardDistribution_(
    dashboard,
    3,
    10,
    'Ação dos eventos',
    KH.EVENT_ACTIONS,
    'Eventos',
    'B',
    'H'
  )
  writeDashboardDistribution_(dashboard, 16, 4, 'Tipo de erro', KH.ERROR_TYPES, 'Erros', 'B', 'F')
  writeDashboardDistribution_(dashboard, 16, 7, 'Tela do erro', KH.AREAS, 'Erros', 'B', 'G')
  writeDashboardDistribution_(
    dashboard,
    16,
    10,
    'Categoria do feedback',
    KH.FEEDBACK_CATEGORIES,
    'Feedback',
    'A',
    'E'
  )

  insertDashboardChart_(
    dashboard,
    Charts.ChartType.COLUMN,
    'A3:B6',
    27,
    1,
    'Totais de registros',
    '#2F75B5'
  )
  insertDashboardChart_(
    dashboard,
    Charts.ChartType.BAR,
    'G3:H11',
    27,
    7,
    'Eventos por área',
    '#4472C4'
  )
  insertDashboardChart_(
    dashboard,
    Charts.ChartType.BAR,
    'J3:K12',
    45,
    1,
    'Eventos por ação',
    '#5B9BD5'
  )
  insertDashboardChart_(
    dashboard,
    Charts.ChartType.COLUMN,
    'D16:E19',
    45,
    7,
    'Erros por tipo',
    '#C00000'
  )
  insertDashboardChart_(
    dashboard,
    Charts.ChartType.BAR,
    'G16:H24',
    63,
    1,
    'Erros por tela',
    '#ED7D31'
  )
  insertDashboardChart_(
    dashboard,
    Charts.ChartType.PIE,
    'J16:K20',
    63,
    7,
    'Feedback por categoria',
    '#70AD47'
  )

  Object.keys(KH.HEADERS).forEach(function (name) {
    const sheet = book.getSheetByName(name)
    sheet.setFrozenRows(name === 'Dashboard' ? 3 : 1)
    if (name !== 'Dashboard') sheet.getRange(1, 1, 1, KH.HEADERS[name].length).setFontWeight('bold')
  })
  const widths = [220, 170, 24, 170, 100, 24, 170, 100, 24, 180, 100, 24]
  widths.forEach(function (width, index) {
    dashboard.setColumnWidth(index + 1, width)
  })
  dashboard.setRowHeight(1, 30)
  dashboard.setHiddenGridlines(true)
  return { ok: true }
}

function styleDashboardHeader_(range) {
  range.setBackground('#2F75B5').setFontColor('#FFFFFF').setFontWeight('bold')
}

function writeDashboardDistribution_(
  dashboard,
  row,
  column,
  title,
  labels,
  source,
  countColumn,
  valueColumn
) {
  const values = [[title, 'Quantidade']]
  labels.forEach(function (label) {
    values.push([label, ''])
  })
  dashboard.getRange(row, column, values.length, 2).setValues(values)
  const formulas = labels.map(function (_, index) {
    const criterion = dashboard.getRange(row + index + 1, column).getA1Notation()
    const countRange = source + '!$' + countColumn + '$2:$' + countColumn
    const valueRange = source + '!$' + valueColumn + '$2:$' + valueColumn
    return ['=IF(COUNTA(' + countRange + ')=0,"",COUNTIF(' + valueRange + ',' + criterion + '))']
  })
  dashboard.getRange(row + 1, column + 1, formulas.length, 1).setFormulas(formulas)
  styleDashboardHeader_(dashboard.getRange(row, column, 1, 2))
}

function latestReceivedFormula_() {
  const names = ['Eventos', 'Erros', 'Feedback']
  const counts = names.map(function (name) {
    return 'COUNTA(' + name + '!$A$2:$A)'
  })
  const latest = names.map(function (name) {
    return 'IFERROR(SORTN(' + name + '!$A$2:$A,1,0,1,FALSE),"")'
  })
  return '=IF(' + counts.join('+') + '=0,"Sem dados",SORTN({' + latest.join(';') + '},1,0,1,FALSE))'
}

function insertDashboardChart_(dashboard, type, rangeName, row, column, title, color) {
  const builder = dashboard
    .newChart()
    .setChartType(type)
    .addRange(dashboard.getRange(rangeName))
    .setNumHeaders(1)
    .setPosition(row, column, 0, 0)
    .setOption('title', title)
    .setOption('colors', [color])
    .setOption('width', 540)
    .setOption('height', 280)
    .setOption('backgroundColor', '#FFFFFF')
  builder.setOption(
    'legend',
    type === Charts.ChartType.PIE ? { position: 'right' } : { position: 'none' }
  )
  dashboard.insertChart(builder.build())
}

/** Limpeza limitada a 5.000 linhas por aba/execução; preserva licenças e configuração. */
function cleanupKolndHubOldRows() {
  const properties = PropertiesService.getScriptProperties()
  const retention = Number(properties.getProperty(KH.RETENTION_PROPERTY) || '90')
  if (!Number.isInteger(retention) || retention < 30 || retention > 365) throw new Error('config')
  const cutoff = Date.now() - retention * 24 * 60 * 60 * 1000
  const book = openBook_()
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(5000)) return { ok: false, code: 'ocupado' }
  try {
    const removed = { Eventos: 0, Erros: 0, Feedback: 0 }
    Object.keys(removed).forEach(function (name) {
      const sheet = book.getSheetByName(name)
      const count = Math.min(sheet.getLastRow() - 1, 5000)
      if (count <= 0) return
      const firstRow = sheet.getLastRow() - count + 1
      const values = sheet.getRange(firstRow, 1, count, 1).getValues()
      let oldest = -1
      let newest = -1
      function flushRows() {
        if (oldest < 0) return
        const total = newest - oldest + 1
        sheet.deleteRows(oldest, total)
        removed[name] += total
        oldest = -1
        newest = -1
      }
      for (let i = values.length - 1; i >= 0; i--) {
        const rowNumber = firstRow + i
        const receivedAt = Date.parse(String(values[i][0]))
        if (isFinite(receivedAt) && receivedAt < cutoff) {
          if (oldest < 0) {
            oldest = rowNumber
            newest = rowNumber
          } else if (rowNumber === oldest - 1) {
            oldest = rowNumber
          } else {
            flushRows()
            oldest = rowNumber
            newest = rowNumber
          }
        } else {
          flushRows()
        }
      }
      flushRows()
    })
    return { ok: true, removed: removed }
  } finally {
    lock.releaseLock()
  }
}

/** Cópia opcional em pasta controlada pelo proprietário; nunca registra IDs ou conteúdo. */
function backupKolndHubSpreadsheet() {
  const properties = PropertiesService.getScriptProperties()
  const folderId = properties.getProperty(KH.BACKUP_FOLDER_PROPERTY) || ''
  if (!folderId) return { ok: true, skipped: true }
  if (!/^[\w-]{10,}$/.test(folderId)) throw new Error('config')
  const book = openBook_()
  const folder = DriveApp.getFolderById(folderId)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const copy = DriveApp.getFileById(book.getId()).makeCopy(
    'Kolnd Hub telemetria - ' + stamp,
    folder
  )
  return { ok: true, created: !!copy }
}

/** Entrada única do gatilho diário: retenção primeiro, cópia depois. */
function maintenanceKolndHub() {
  const cleanup = cleanupKolndHubOldRows()
  if (!cleanup.ok) return cleanup
  const backup = backupKolndHubSpreadsheet()
  return { ok: true, cleanup: cleanup, backup: backup }
}

/** Execute uma vez no editor para instalar o gatilho; não cria duplicatas. */
function installKolndHubMaintenanceTrigger() {
  const exists = ScriptApp.getProjectTriggers().some(function (trigger) {
    return trigger.getHandlerFunction() === 'maintenanceKolndHub'
  })
  if (!exists) {
    ScriptApp.newTrigger('maintenanceKolndHub').timeBased().everyDays(1).atHour(3).create()
  }
  return { ok: true, installed: !exists }
}
