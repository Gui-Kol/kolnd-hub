/**
 * Smoke de desenvolvimento.
 *
 * Este módulo reúne os harnesses que antes viviam no fim de `index.ts`:
 * o ciclo da bandeja/overlay (`ABSOLEM_SMOKE=1`) e o `memory:stats` do app
 * empacotado (`ABSOLEM_MEMORY_SMOKE=1`). Ele não importa nada do boot: todas as
 * dependências chegam por parâmetro em `DevSmokeDeps`, então o build de
 * produção consegue remover o módulo inteiro sem arrastar a lógica real.
 *
 * `index.ts` só chama `runDevSmoke` sob `import.meta.env.DEV` e via
 * `import()` dinâmico. Em produção (build) nenhum timer daqui é registrado.
 */

/** Janela mínima usada pelo smoke (main ou overlay). */
interface SmokeWindow {
  isDestroyed(): boolean
  getBounds(): unknown
  webContents: {
    executeJavaScript(code: string): Promise<unknown>
  }
}

/** Dependências emprestadas do boot; nenhuma é importada de lado. */
export interface DevSmokeDeps {
  isPackaged(): boolean
  getPrimaryWorkArea(): unknown
  logger: {
    info(scope: string, message: unknown, ...args: unknown[]): void
    warn(scope: string, message: unknown, ...args: unknown[]): void
    error(scope: string, message: unknown, ...args: unknown[]): void
  }
  getStoreSnapshot(): {
    theme: { presetId: string; primaryColor: string }
  }
  getOverlayWindow(): SmokeWindow | null
  getMainWindow(): SmokeWindow | null
  isOverlayVisible(): boolean
  getOverlayStatus(): { autoHidden: boolean }
  extractReadable(html: string): { title: string; text: string; chars: number }
  getUsageMeter(): {
    snapshot(): unknown
    record(amounts: { input: number; output: number }): unknown
  }
  isGeminiConfigured(): boolean
  setTheme(input: unknown): unknown
  showMainWindow(): void
  showOverlay(): void
  /** Simula o clique esquerdo da bandeja (a instância vive no boot). */
  clickTray(): void
  requestQuit(): void
}

/** Loga visibilidade e bounds reais do overlay no smoke. */
function logOverlaySmoke(deps: DevSmokeDeps, label: string): void {
  const window = deps.getOverlayWindow()
  const status = deps.getOverlayStatus()
  const bounds = window && !window.isDestroyed() ? window.getBounds() : null
  deps.logger.info('lifecycle', `smoke: overlay ${label}`, {
    visible: deps.isOverlayVisible(),
    autoHidden: status.autoHidden,
    window: window !== null,
    bounds
  })
}

/**
 * Smoke de runtime (dev/teste): prova o ciclo oculto -> visível -> oculto pelo
 * clique da bandeja e encerra. Só roda com ABSOLEM_SMOKE=1 e fora do app
 * empacotado; em produção a env var não existe e o build instalado nunca entra
 * neste caminho.
 */
function scheduleSmoke(deps: DevSmokeDeps): void {
  if (deps.isPackaged() || process.env.ABSOLEM_SMOKE !== '1') return
  let themeSentAt = 0
  setTimeout(() => {
    deps.logger.info('lifecycle', 'smoke: estado no boot')
    deps.logger.info('lifecycle', 'smoke: workArea primária', deps.getPrimaryWorkArea())
    deps.logger.info('lifecycle', 'smoke: tema persistido no boot', {
      presetId: deps.getStoreSnapshot().theme.presetId,
      primaryColor: deps.getStoreSnapshot().theme.primaryColor
    })
    logOverlaySmoke(deps, 'boot')
  }, 400)
  setTimeout(() => {
    // Prova que o parser (linkedom bundlado) roda no Node 18 do Electron 28,
    // inclusive o motor de seletores (css-select é declarado para Node 20+).
    try {
      const page = deps.extractReadable(
        '<html><head><title>Smoke</title></head><body><article><h1>Título</h1><p>Texto extraído.</p></article><script>ignorar()</script></body></html>'
      )
      deps.logger.info('lifecycle', 'smoke: extractReadable', {
        title: page.title,
        chars: page.chars,
        hasText: page.text.includes('Texto extraído.')
      })
    } catch (err) {
      deps.logger.error('lifecycle', 'smoke: extractReadable falhou', err)
    }
  }, 450)
  setTimeout(() => {
    // Prova a persistência de `usage`: no segundo smoke com o mesmo
    // ABSOLEM_TEST_USERDATA, `before` já traz os tokens do primeiro.
    const before = deps.getUsageMeter().snapshot()
    const after = deps.getUsageMeter().record({ input: 3, output: 2 })
    deps.logger.info('lifecycle', 'smoke: usage (boot -> record)', { before, after })
  }, 500)
  setTimeout(() => {
    deps.logger.info('lifecycle', 'smoke: simulando clique esquerdo na bandeja')
    deps.clickTray()
    logOverlaySmoke(deps, 'após clique 1')
  }, 1000)
  setTimeout(() => {
    logOverlaySmoke(deps, 'aberto')
  }, 1400)
  setTimeout(() => {
    // Prova o push `theme:changed` sem gravar no config de teste.
    themeSentAt = Date.now()
    const result = deps.setTheme({
      theme: { presetId: 'custom', primaryColor: '#22d3ee' },
      persist: false
    })
    deps.logger.info('lifecycle', 'smoke: theme:set', result)
  }, 1600)
  setTimeout(() => {
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler o tema')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(() => ({
          presetId: document.querySelector('[data-theme-preset]')?.getAttribute('data-theme-preset') ?? '',
          receivedAt: Number(document.documentElement.dataset.themeReceivedAt ?? 0)
        }))()`
      )
      .then((info: unknown) => {
        const received = info as { presetId?: unknown; receivedAt?: unknown }
        const presetId = typeof received.presetId === 'string' ? received.presetId : ''
        const receivedAt = typeof received.receivedAt === 'number' ? received.receivedAt : 0
        deps.logger.info('lifecycle', 'smoke: theme:changed no overlay', {
          presetId,
          applied: presetId === 'custom',
          latencyMs: receivedAt > 0 && themeSentAt > 0 ? receivedAt - themeSentAt : -1
        })
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao ler o tema do overlay', err)
      })
  }, 2000)
  setTimeout(() => {
    // Persistência real no userData temporário: uma segunda execução do smoke
    // com o mesmo ABSOLEM_TEST_USERDATA deve logar `jade` no boot.
    const result = deps.setTheme({
      theme: { presetId: 'jade', primaryColor: '#10b981' }
    })
    deps.logger.info('lifecycle', 'smoke: tema persistido', result)
  }, 2100)
  setTimeout(() => {
    // Prova os canais do motor sem chave e sem rede: `gemini:status` lê o
    // estado local; `diagnostics:gemini` devolve metadados (nunca a chave).
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler gemini:status')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(async () => ({
          status: await window.absolem.gemini.status(),
          diagnostics: await window.absolem.diagnostics.gemini()
        }))()`
      )
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: gemini:status + diagnostics:gemini', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao ler gemini:status', err)
      })
  }, 2450)
  setTimeout(() => {
    // Voz sem chave: `voice:status` responde localmente e `voice:start` vira
    // `error`/auth sem abrir microfone nem rede. Com chave configurada o smoke
    // nunca inicia captura (o teste manual cobre o caminho real).
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler voice:status')
      return
    }
    const configured = deps.isGeminiConfigured()
    const script = configured
      ? `(async () => ({ status: await window.absolem.voice.status(), start: 'ignorado (chave configurada)' }))()`
      : `(async () => ({ status: await window.absolem.voice.status(), start: await window.absolem.voice.start(), after: await window.absolem.voice.status() }))()`
    void window.webContents
      .executeJavaScript(script)
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: voice:status + voice:start sem chave', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao exercitar a voz', err)
      })
  }, 2500)
  setTimeout(() => {
    deps.logger.info('lifecycle', 'smoke: abrindo Configurações (rota #settings)')
    deps.showMainWindow()
  }, 2200)
  setTimeout(() => {
    const window = deps.getMainWindow()
    if (!window || window.isDestroyed()) {
      deps.logger.warn('lifecycle', 'smoke: janela de Configurações ausente')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(() => {
          const controls = Array.from(document.querySelectorAll('input, select'))
          const labelled = controls.filter((el) => el.id && document.querySelector('label[for="' + el.id + '"]'))
          return {
            hash: location.hash,
            title: document.querySelector('h1')?.textContent ?? '',
            primaryColor: document.querySelector('#appearance-primary-color') !== null,
            controls: controls.length,
            labelled: labelled.length
          }
        })()`
      )
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: Configurações carregada', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao ler a janela de Configurações', err)
      })
  }, 2700)
  setTimeout(() => {
    // Visão de tela: com o default `privacy.screen.mode = 'off'`, o status
    // aparece, mas `capture:ask` e `capture:region` são recusados sem capturar
    // e sem abrir janela de seleção. O teste manual cobre os modos ligados.
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler capture:status')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(async () => ({
          status: await window.absolem.capture.status(),
          ask: await window.absolem.capture.ask({ requestId: 'smoke-capture', kind: 'screen', question: 'olha minha tela' }),
          region: await window.absolem.capture.region()
        }))()`
      )
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: capture:status + recusas em modo off', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao exercitar a visão de tela', err)
      })
  }, 2950)
  setTimeout(() => {
    // Ações: prova os defaults (system.power=deny), a pausa alternando e que
    // nenhuma ferramenta de ação é chamada por este smoke.
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler permissions:get')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(async () => {
          const before = await window.absolem.permissions.get()
          const statusBefore = await window.absolem.actions.status()
          const pauseOn = await window.absolem.actions.pause(true)
          const during = await window.absolem.actions.status()
          const pauseOff = await window.absolem.actions.pause(false)
          const after = await window.absolem.actions.status()
          return { before, statusBefore, pauseOn, during, pauseOff, after }
        })()`
      )
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: permissions:get + actions:pause/status', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao exercitar permissões/pausa', err)
      })
  }, 3200)
  setTimeout(() => {
    // Pesquisa na internet: default ligado, `search:status` responde e, com
    // `web.enabled=false`, as duas ferramentas somem do registro. Restaura no
    // fim para não deixar o userData de teste desligado.
    const window = deps.getOverlayWindow()
    if (!window) {
      deps.logger.warn('lifecycle', 'smoke: overlay ausente ao ler search:status')
      return
    }
    void window.webContents
      .executeJavaScript(
        `(async () => {
          const before = await window.absolem.search.status()
          const disabled = await window.absolem.storeSet('web', { enabled: false })
          const off = await window.absolem.search.status()
          const restored = await window.absolem.storeSet('web', { enabled: true })
          const after = await window.absolem.search.status()
          const cache = await window.absolem.search.clearCache()
          return { before, disabled, off, restored, after, cache }
        })()`
      )
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: search:status ligado/desligado', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha ao exercitar search:status', err)
      })
  }, 3350)
  setTimeout(() => {
    deps.logger.info('lifecycle', 'smoke: simulando segundo clique (fechar)')
    deps.clickTray()
    logOverlaySmoke(deps, 'após clique 2')
  }, 3450)
  setTimeout(() => {
    logOverlaySmoke(deps, 'oculto')
  }, 3750)
  setTimeout(() => {
    deps.logger.info('lifecycle', 'smoke: solicitando encerramento')
    deps.requestQuit()
  }, 4100)
}

/**
 * Smoke do app empacotado: prova que o módulo nativo do SQLite carrega e que
 * `memory:stats` responde no renderer (preload + IPC + banco). Só roda com
 * `ABSOLEM_MEMORY_SMOKE=1`; não existe em produção.
 */
function scheduleMemorySmoke(deps: DevSmokeDeps): void {
  if (process.env.ABSOLEM_MEMORY_SMOKE !== '1') return
  let attempts = 0
  const run = (): void => {
    attempts += 1
    const window = deps.getOverlayWindow()
    if (!window || window.isDestroyed()) {
      if (attempts === 1) deps.showOverlay()
      if (attempts < 20) {
        setTimeout(run, 250)
        return
      }
      deps.logger.warn('lifecycle', 'smoke: overlay ausente para memory:stats')
      deps.requestQuit()
      return
    }
    void window.webContents
      .executeJavaScript('window.absolem.memory.stats()')
      .then((info: unknown) => {
        deps.logger.info('lifecycle', 'smoke: memory:stats', info)
      })
      .catch((err: unknown) => {
        deps.logger.warn('lifecycle', 'smoke: falha em memory:stats', err)
      })
      .finally(() => {
        setTimeout(() => deps.requestQuit(), 400)
      })
  }
  setTimeout(run, 1200)
}

/** Entrada única do harness de desenvolvimento; chamada só sob `DEV`. */
export function runDevSmoke(deps: DevSmokeDeps): void {
  scheduleSmoke(deps)
  scheduleMemorySmoke(deps)
}
