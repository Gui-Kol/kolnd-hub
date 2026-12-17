// Testes de lógica pura do banner de atualização (Task 15) — sem DOM, via `node --test`.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_INSTALLER_BYTES,
  UPDATE_BANNER_CLASS,
  UPDATE_PHASES,
  UPDATE_PROGRESS_EVENT,
  clampPercent,
  createTauriInvoke,
  formatBannerDetail,
  formatUpdateSize,
  isReleaseInstallable,
  listenTauriEvent,
  normalizeCheckResult,
  normalizeProgress,
  primaryActionLabel,
  releaseInstallBlocker,
  shouldShowBanner,
  unwrapIpcResponse,
  validateInstallResult,
  validateReleaseAsset,
  validateReleaseInfo
} from './updateBanner.mjs'

const RELEASE_URL = 'https://github.com/Gui-Kol/kolnd-hub/releases/tag/v1.5.0'
const SETUP_URL =
  'https://github.com/Gui-Kol/kolnd-hub/releases/download/v1.5.0/Kolnd.Hub.Setup.1.5.0.exe'
const DIGEST = `sha256:${'a'.repeat(64)}`

function makeRelease(overrides = {}) {
  return {
    id: 123,
    tag: 'v1.5.0',
    name: 'Kolnd Hub v1.5.0',
    pageUrl: RELEASE_URL,
    publishedAt: '2026-12-16T10:00:00Z',
    notes: 'Notas da versão',
    installer: {
      name: 'Kolnd.Hub.Setup.1.5.0.exe',
      size: 1024 * 1024 * 300,
      downloadUrl: SETUP_URL,
      digest: DIGEST
    },
    ...overrides
  }
}

test('constantes do banner seguem o contrato do backend', () => {
  assert.equal(UPDATE_BANNER_CLASS, 'kolnd-update-banner')
  assert.equal(UPDATE_PROGRESS_EVENT, 'update:progress')
  assert.deepEqual([...UPDATE_PHASES], ['idle', 'downloading', 'installing', 'error'])
  assert.equal(MAX_INSTALLER_BYTES, 800 * 1024 * 1024)
})

test('unwrapIpcResponse devolve data ou lança mensagem do backend', () => {
  assert.deepEqual(unwrapIpcResponse({ success: true, data: { ok: true } }), { ok: true })
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: { message: 'Release inválida.' } }),
    /Release inválida\./
  )
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: { message: '  ' } }),
    /Não foi possível concluir a ação\./
  )
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/)
})

test('createTauriInvoke encontra as duas superfícies do Tauri 2', () => {
  const calls = []
  const viaGlobal = createTauriInvoke({
    __TAURI__: { core: { invoke: (cmd, args) => calls.push(['global', cmd, args]) } }
  })
  viaGlobal('updates_check')
  assert.deepEqual(calls, [['global', 'updates_check', undefined]])

  const viaInternals = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: (cmd, args) => calls.push(['internals', cmd, args]) }
  })
  viaInternals('updates_install', { releaseId: 1 })
  assert.deepEqual(calls[1], ['internals', 'updates_install', { releaseId: 1 }])
  assert.equal(createTauriInvoke({}), null)
  assert.equal(createTauriInvoke(null), null)
})

test('validateReleaseInfo aceita release completa e normaliza campos', () => {
  const parsed = validateReleaseInfo(makeRelease())
  assert.equal(parsed.id, 123)
  assert.equal(parsed.tag, 'v1.5.0')
  assert.equal(parsed.pageUrl, RELEASE_URL)
  assert.equal(parsed.installer.digest, DIGEST)

  const minimal = validateReleaseInfo(
    makeRelease({ name: '  ', publishedAt: 42, notes: null, installer: null })
  )
  assert.equal(minimal.name, 'v1.5.0')
  assert.equal(minimal.publishedAt, null)
  assert.equal(minimal.notes, '')
  assert.equal(minimal.installer, null)
})

test('validateReleaseInfo rejeita id, tag, página ou formato inválidos', () => {
  assert.equal(validateReleaseInfo(null), null)
  assert.equal(validateReleaseInfo('texto'), null)
  assert.equal(validateReleaseInfo(makeRelease({ id: 0 })), null)
  assert.equal(validateReleaseInfo(makeRelease({ id: 1.5 })), null)
  assert.equal(validateReleaseInfo(makeRelease({ tag: '   ' })), null)
  assert.equal(validateReleaseInfo(makeRelease({ tag: 'x'.repeat(65) })), null)
  assert.equal(
    validateReleaseInfo(makeRelease({ pageUrl: RELEASE_URL.replace('https:', 'http:') })),
    null
  )
  assert.equal(
    validateReleaseInfo(makeRelease({ pageUrl: 'https://github.com/outro/repo/releases/tag/v1' })),
    null
  )
})

test('validateReleaseAsset exige URL do GitHub, tamanho e digest válidos', () => {
  const asset = validateReleaseAsset({
    name: 'setup.exe',
    size: 100,
    downloadUrl: SETUP_URL,
    digest: DIGEST.toUpperCase()
  })
  assert.equal(asset.digest, DIGEST)
  assert.equal(asset.size, 100)

  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      size: 100,
      downloadUrl: 'https://objects.githubusercontent.com/abc/setup.exe',
      digest: null
    }).digest,
    null
  )
  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      size: 100,
      downloadUrl: 'https://evil.example/setup.exe',
      digest: null
    }),
    null
  )
  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      size: MAX_INSTALLER_BYTES + 1,
      downloadUrl: SETUP_URL,
      digest: null
    }),
    null
  )
  assert.equal(
    validateReleaseAsset({
      name: 'setup.exe',
      size: 100,
      downloadUrl: SETUP_URL,
      digest: 'md5:abc'
    }).digest,
    null
  )
  assert.equal(validateReleaseAsset(null), null)
  assert.equal(
    validateReleaseAsset({
      name: '   ',
      size: 100,
      downloadUrl: SETUP_URL,
      digest: null
    }),
    null
  )
})

test('normalizeCheckResult valida o resultado de updates_check', () => {
  const valid = normalizeCheckResult({
    ok: true,
    release: makeRelease(),
    updateAvailable: true,
    canAutoInstall: true
  })
  assert.equal(valid.ok, true)
  assert.equal(valid.updateAvailable, true)
  assert.equal(valid.canAutoInstall, true)
  assert.equal(valid.error, null)

  assert.deepEqual(
    normalizeCheckResult({
      ok: true,
      release: null,
      updateAvailable: false,
      canAutoInstall: false
    }),
    {
      ok: true,
      release: null,
      updateAvailable: false,
      canAutoInstall: false,
      error: null
    }
  )
  assert.equal(
    normalizeCheckResult({
      ok: true,
      release: { id: 0 },
      updateAvailable: true,
      canAutoInstall: true
    }),
    null
  )
  assert.equal(normalizeCheckResult({ ok: true }), null)
  assert.equal(normalizeCheckResult(null), null)
  assert.equal(normalizeCheckResult('texto'), null)
})

test('validateInstallResult normaliza resultado de updates_install', () => {
  assert.deepEqual(
    validateInstallResult({
      ok: true,
      action: 'installer',
      cancelled: false
    }),
    { ok: true, action: 'installer', pageUrl: undefined, cancelled: false, error: undefined }
  )
  assert.equal(
    validateInstallResult({
      ok: false,
      cancelled: true,
      error: 'Download da atualização cancelado.'
    }).cancelled,
    true
  )
  assert.equal(
    validateInstallResult({ ok: false, action: 'page', pageUrl: RELEASE_URL }).action,
    'page'
  )
  assert.equal(validateInstallResult({ ok: false, action: 'outro' }).action, undefined)
  assert.equal(validateInstallResult({}), null)
  assert.equal(validateInstallResult(null), null)
})

test('releaseInstallBlocker e isReleaseInstallable espelham o backend', () => {
  const ready = validateReleaseInfo(makeRelease())
  assert.equal(releaseInstallBlocker(ready), null)
  assert.equal(isReleaseInstallable(true, ready), true)
  assert.equal(isReleaseInstallable(false, ready), false)

  const noHash = validateReleaseInfo(
    makeRelease({ installer: { ...makeRelease().installer, digest: null } })
  )
  assert.match(releaseInstallBlocker(noHash), /SHA-256/)
  assert.equal(isReleaseInstallable(true, noHash), false)

  const noInstaller = validateReleaseInfo(makeRelease({ installer: null }))
  assert.match(releaseInstallBlocker(noInstaller), /instalador/)
  assert.equal(isReleaseInstallable(true, noInstaller), false)
  assert.match(releaseInstallBlocker(null), /instalador/)
})

test('shouldShowBanner cobre sucesso, versão não nova e "Depois"', () => {
  const result = normalizeCheckResult({
    ok: true,
    release: makeRelease(),
    updateAvailable: true,
    canAutoInstall: true
  })
  assert.equal(shouldShowBanner(result, false), true)
  assert.equal(shouldShowBanner(result, true), false)
  assert.equal(shouldShowBanner({ ...result, ok: false }, false), false)
  assert.equal(shouldShowBanner({ ...result, updateAvailable: false }, false), false)
  assert.equal(shouldShowBanner({ ...result, release: null }, false), false)
  assert.equal(shouldShowBanner(null, false), false)
})

test('formatUpdateSize formata MB legíveis e ignora valores inválidos', () => {
  assert.equal(formatUpdateSize(0), '')
  assert.equal(formatUpdateSize(-1), '')
  assert.equal(formatUpdateSize(NaN), '')
  assert.equal(formatUpdateSize(1024 * 1024), '1.0 MB')
  assert.equal(formatUpdateSize(12.34 * 1024 * 1024), '12.3 MB')
  assert.equal(formatUpdateSize(100 * 1024 * 1024), '100 MB')
  assert.equal(formatUpdateSize(300 * 1024 * 1024), '300 MB')
})

test('clampPercent e normalizeProgress validam o evento update:progress', () => {
  assert.equal(clampPercent(-5), 0)
  assert.equal(clampPercent(42.6), 43)
  assert.equal(clampPercent(150), 100)
  assert.equal(clampPercent('x'), 0)

  assert.deepEqual(normalizeProgress({ received: 10, bytesTotal: 100, percent: 10 }), {
    received: 10,
    bytesTotal: 100,
    percent: 10
  })
  assert.equal(normalizeProgress({ received: 10 }), null)
  assert.equal(normalizeProgress({ received: -1, bytesTotal: 100, percent: 0 }), null)
  assert.equal(normalizeProgress(null), null)
  assert.equal(normalizeProgress({ received: 1, bytesTotal: 0, percent: 200 }).percent, 100)
})

test('formatBannerDetail descreve cada fase do banner', () => {
  assert.equal(
    formatBannerDetail({
      phase: 'downloading',
      progress: { received: 10, bytesTotal: 300 * 1024 * 1024, percent: 42 }
    }),
    'Baixando instalador (300 MB)… 42%'
  )
  assert.equal(
    formatBannerDetail({
      phase: 'downloading',
      progress: { received: 10, bytesTotal: 0, percent: 10 }
    }),
    'Baixando instalador… 10%'
  )
  assert.match(formatBannerDetail({ phase: 'installing' }), /Instalador aberto/)
  assert.equal(formatBannerDetail({ phase: 'error', error: 'Falha qualquer.' }), 'Falha qualquer.')
  assert.equal(formatBannerDetail({ phase: 'error' }), 'Falha ao baixar a atualização.')
  assert.match(formatBannerDetail({ phase: 'idle', canInstallNow: true }), /Baixe e instale/)
  assert.equal(formatBannerDetail({ phase: 'idle', blocker: 'Sem hash.' }), 'Sem hash.')
  assert.match(
    formatBannerDetail({ phase: 'idle', canInstallNow: false }),
    /build não pode se atualizar/
  )
})

test('primaryActionLabel acompanha a fase e a instalação automática', () => {
  assert.equal(primaryActionLabel({ phase: 'idle', canInstallNow: true }), 'Atualizar agora')
  assert.equal(
    primaryActionLabel({ phase: 'idle', canInstallNow: false }),
    'Abrir página do release'
  )
  assert.equal(
    primaryActionLabel({ phase: 'downloading', progress: { percent: 42 } }),
    'Baixando… 42%'
  )
  assert.equal(primaryActionLabel({ phase: 'downloading' }), 'Baixando… 0%')
  assert.equal(primaryActionLabel({ phase: 'installing' }), 'Instalando…')
  assert.equal(primaryActionLabel({ phase: 'error' }), 'Tentar novamente')
})

test('listenTauriEvent inscreve e cancela o listener do Tauri', async () => {
  let unlistenCalls = 0
  let handler = null
  const win = {
    __TAURI__: {
      event: {
        listen: (name, callback) => {
          assert.equal(name, 'update:progress')
          handler = callback
          return () => {
            unlistenCalls += 1
          }
        }
      }
    }
  }
  const received = []
  const unsubscribe = listenTauriEvent(win, 'update:progress', (event) => received.push(event))
  handler({ payload: { received: 1, bytesTotal: 2, percent: 50 } })
  assert.equal(received.length, 1)
  unsubscribe()
  assert.equal(unlistenCalls, 1)

  // Superfície assíncrona (promise que devolve unlisten).
  let asyncUnlisten = 0
  let resolveListen = null
  const asyncWin = {
    __TAURI__: {
      event: {
        listen: () =>
          new Promise((resolve) => {
            resolveListen = resolve
          })
      }
    }
  }
  const cancel = listenTauriEvent(asyncWin, 'update:progress', () => {})
  cancel()
  resolveListen(() => {
    asyncUnlisten += 1
  })
  await Promise.resolve()
  assert.equal(asyncUnlisten, 1)

  assert.equal(
    listenTauriEvent({}, 'update:progress', () => {}),
    null
  )
  assert.equal(
    listenTauriEvent(null, 'update:progress', () => {}),
    null
  )
})
