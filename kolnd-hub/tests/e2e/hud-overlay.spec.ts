import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import type { E2eContext } from './global-setup'
import {
  FPS_LONG_PROCESS_DISPLAY,
  removeFpsSink,
  seedFpsSink,
  startFpsSinkLoop
} from './fps-fixture'

/**
 * Sobreposição (HUD) no Electron real.
 *
 * Verifica o caminho completo: atalho global registrado, janela transparente
 * always-on-top criada sem foco, HUD sem título no canto superior esquerdo,
 * largura configurável + altura automática e todas as seções.
 *
 * O teste NUNCA depende de UAC nem instala driver/tarefa: lê o snapshot nativo
 * do `hwmon` (CPU/RAM sempre disponíveis).
 */
const CONTEXT_FILE =
  process.env.KOLDND_HUB_E2E_CONTEXT ?? join(tmpdir(), 'kolnd-hub-e2e-context.json')

const TEST_SHORTCUT = 'Control+Alt+Shift+F11'
const ALT_TEST_SHORTCUT = 'Control+Alt+Shift+F12'

function loadContext(): E2eContext {
  return JSON.parse(readFileSync(CONTEXT_FILE, 'utf8')) as E2eContext
}

async function launchApp(): Promise<ElectronApplication> {
  const ctx = loadContext()
  return electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })
}

async function openMonitorTab(window: Page): Promise<void> {
  await window.getByRole('button', { name: 'Meu PC' }).click()
  await expect(window.getByText('Manutenção e inicialização do seu PC')).toBeVisible({
    timeout: 15_000
  })
  await window.getByRole('tab', { name: 'Monitor' }).click()
  await expect(window.getByTestId('hud-settings')).toBeVisible({ timeout: 15_000 })
}

/** Aguarda a janela `#hud` existir entre as janelas do app. */
async function waitForHudPage(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const hud = app.windows().find((page) => page.url().includes('#hud'))
    if (hud) return hud
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('janela da sobreposição (#hud) não abriu')
}

interface HudWindowInfo {
  visible: boolean
  alwaysOnTop: boolean
  focusable: boolean
  focused: boolean
  bounds: { x: number; y: number; width: number; height: number }
  workArea: { x: number; y: number; width: number; height: number }
}

async function hudWindowInfo(app: ElectronApplication): Promise<HudWindowInfo | null> {
  return app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('#hud')
    )
    if (!window) return null
    return {
      visible: window.isVisible(),
      alwaysOnTop: window.isAlwaysOnTop(),
      focusable: window.isFocusable(),
      focused: window.isFocused(),
      bounds: window.getBounds(),
      workArea: screen.getPrimaryDisplay().workArea
    }
  })
}

async function shortcutState(
  app: ElectronApplication,
  accelerators: string[]
): Promise<Record<string, boolean>> {
  return app.evaluate(({ globalShortcut }, list) => {
    const out: Record<string, boolean> = {}
    for (const accelerator of list) out[accelerator] = globalShortcut.isRegistered(accelerator)
    return out
  }, accelerators)
}

interface HudLayoutSnapshot {
  /** Elementos cujo conteúdo é mais largo que a própria caixa. */
  overflow: string[]
  /** Nós de VALOR (`dd`/rótulos) que saem do painel ou ficam meio cortados. */
  outside: string[]
  /** Rodapé (hora da última atualização) fora da janela — permitido em tela baixa. */
  outsideChrome: string[]
  /** Valores inteiramente abaixo da janela (físico quando o conteúdo excede a tela). */
  belowFold: string[]
  cpuX: number
  gpuX: number
  contentHeight: number
  /** Tamanho computado do uso de CPU — prova que a escala já foi aplicada. */
  cpuUsageFontPx: number
}

/**
 * Inspeciona o layout renderizado da sobreposição dentro do `#hud`.
 *
 * Devolve listas legíveis (com retângulos/medidas) para que uma falha mostre
 * exatamente qual nó cortou número ou vazou do painel — não só "falhou".
 *
 * A janela nunca é maior que a área de trabalho (D7'): quando o conteúdo passa
 * do teto da tela, o que está inteiramente abaixo da borda é físico e esperado
 * (`belowFold`); o que continua sendo defeito é número fora do painel na
 * horizontal ou cruzando a borda (meio visível) — isso entra em `outside`.
 */
async function inspectHudLayout(hud: Page): Promise<HudLayoutSnapshot | null> {
  return hud.evaluate(() => {
    const overlay = document.querySelector('[data-testid="hud-overlay"]')
    if (!(overlay instanceof HTMLElement)) return null
    const panel = overlay.getBoundingClientRect()
    const elements = Array.from(overlay.querySelectorAll('*'))

    const describe = (element: Element): string => {
      const testId = element.getAttribute('data-testid')
      const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 32)
      return `${element.tagName.toLowerCase()}${testId ? `[${testId}]` : ''} "${text}"`
    }

    const overflow = elements
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map(
        (element) =>
          `${describe(element)} scroll=${element.scrollWidth} client=${element.clientWidth}`
      )

    // Só quem tem text node próprio conta: `dd` (valor + unidade), rótulos e
    // unidades. Um contêiner herda o texto dos filhos e não revela corte.
    const textOwners = elements.filter((element) =>
      Array.from(element.childNodes).some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0
      )
    )

    const contentOverflows = panel.height > window.innerHeight + 1
    const footer = document.querySelector('[data-testid="hud-updated"]')?.parentElement ?? null

    const issueOf = (element: Element): 'ok' | 'below' | 'cut' => {
      const rect = element.getBoundingClientRect()
      const horizontal =
        rect.left < panel.left - 0.5 ||
        rect.right > panel.right + 0.5 ||
        rect.right > window.innerWidth
      if (horizontal) return 'cut'
      if (rect.bottom <= window.innerHeight + 0.5) return 'ok'
      if (rect.top > window.innerHeight) return 'below'
      return 'cut'
    }

    const detailOf = (element: Element): string => {
      const rect = element.getBoundingClientRect()
      return (
        `${describe(element)} left=${rect.left.toFixed(1)} right=${rect.right.toFixed(1)}` +
        ` top=${rect.top.toFixed(1)} bottom=${rect.bottom.toFixed(1)}` +
        ` painel=${panel.left.toFixed(1)}–${panel.right.toFixed(1)}` +
        ` janela=${window.innerWidth}×${window.innerHeight}`
      )
    }

    const chromeNodes = footer ? textOwners.filter((element) => footer.contains(element)) : []
    const valueNodes = textOwners.filter((element) => !chromeNodes.includes(element))

    const isViolation = (issue: 'ok' | 'below' | 'cut'): boolean =>
      issue === 'cut' || (issue === 'below' && !contentOverflows)

    const outside = valueNodes.filter((element) => isViolation(issueOf(element))).map(detailOf)
    const belowFold = valueNodes.filter((element) => issueOf(element) === 'below').map(detailOf)
    const outsideChrome = chromeNodes
      .filter((element) => isViolation(issueOf(element)))
      .map(detailOf)

    const xOf = (testId: string): number | null => {
      const element = document.querySelector(`[data-testid="${testId}"]`)
      return element ? element.getBoundingClientRect().x : null
    }
    const cpuX = xOf('hud-cpu')
    const gpuX = xOf('hud-gpu')
    if (cpuX === null || gpuX === null) return null

    // A escala também chega por push; a fonte do uso de CPU é a prova barata de
    // que o renderer já aplicou o tamanho novo (sem isso o screenshot pode sair
    // velho). O valor de CPU sempre existe (— quando indisponível).
    const cpuUsage = document.querySelector('[data-testid="hud-cpu-usage"]')
    const cpuUsageFontPx = cpuUsage ? Number.parseFloat(getComputedStyle(cpuUsage).fontSize) : 0

    return {
      overflow,
      outside,
      outsideChrome,
      belowFold,
      cpuX,
      gpuX,
      contentHeight: panel.height,
      cpuUsageFontPx
    }
  })
}

test('sobreposição (HUD): sem título, canto superior esquerdo e tamanho automático', async () => {
  test.setTimeout(300_000)
  const ctx = loadContext()
  const stopSink = startFpsSinkLoop(ctx.userDataDir)
  const app = await launchApp()

  try {
    const window = await app.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })
    await openMonitorTab(window)

    // Seção de configuração visível. O userData do E2E é compartilhado entre
    // execuções; o botão "Restaurar padrão" valida o fluxo e, se o padrão
    // estiver ocupado na máquina, o app precisa avisar SEM ficar sem atalho.
    await expect(window.getByTestId('hud-visible-switch')).toBeVisible()
    await expect(window.getByTestId('hud-settings')).toContainText(/borderless/i)
    await window.getByTestId('hud-shortcut-reset').click()
    await expect(window.getByTestId('hud-shortcut-reset')).toBeEnabled()

    const afterReset = await window.evaluate(() => window.api.hudGet())
    if (afterReset.registered && afterReset.config.shortcut === 'Shift+Insert') {
      await expect(window.getByTestId('hud-shortcut-value')).toHaveText('Shift + Insert')
      await expect(window.getByTestId('hud-status')).toHaveText('atalho registrado')
    } else {
      // Padrão em uso por outro programa (na máquina de dev pode ser o próprio
      // Hub aberto): a UI precisa avisar. Sem atalho anterior, ficar sem
      // registro é o resultado honesto — o teste segue para trocar na mão.
      await expect(window.getByTestId('hud-error')).toContainText(/em uso/i)
      console.log(
        `[e2e/hud] padrão indisponível nesta máquina - atalho=${afterReset.config.shortcut}` +
          ` registrado=${afterReset.registered}`
      )
    }

    // Configuração de tamanho na UI (T4): largura, escala e restaurar.
    await expect(window.getByTestId('hud-width-select')).toBeVisible()
    await expect(window.getByTestId('hud-position')).toContainText(/canto superior esquerdo/i)

    // (a) IPC cria a janela visível (nunca `show()`).
    await window.evaluate(() => window.api.hudSetVisible(true))
    const hud = await waitForHudPage(app)
    await expect(hud.getByTestId('hud-overlay')).toBeVisible({ timeout: 30_000 })

    // (b) Sem título ("KOLND HUB · MONITOR") e com todas as seções.
    const overlayText = await hud.getByTestId('hud-overlay').innerText()
    expect(overlayText.toLowerCase()).not.toContain('kolnd hub')
    for (const testId of ['hud-cpu', 'hud-gpu', 'hud-ram', 'hud-energy']) {
      await expect(hud.getByTestId(testId)).toBeVisible()
    }

    // (b1) Um único fundo translúcido no painel (padrão 60%): sem borda, com
    // contorno escuro e uma cor própria por seção.
    const overlayStyle = await hud.evaluate(() => {
      const overlay = document.querySelector('[data-testid="hud-overlay"]')
      const value = document.querySelector('[data-testid="hud-cpu-usage"]')
      if (!(overlay instanceof HTMLElement) || !(value instanceof HTMLElement)) return null
      const root = getComputedStyle(overlay)
      const colorOf = (testId: string): string | null => {
        const element = document.querySelector(`[data-testid="${testId}"]`)
        return element instanceof HTMLElement ? getComputedStyle(element).color : null
      }
      return {
        backgroundColor: root.backgroundColor,
        borderTopWidth: root.borderTopWidth,
        textShadow: getComputedStyle(value).textShadow,
        colors: [
          colorOf('hud-cpu-usage'),
          colorOf('hud-gpu-usage'),
          colorOf('hud-ram-usage'),
          colorOf('hud-energy-total')
        ]
      }
    })
    expect(overlayStyle, 'estilo computado do HUD').not.toBeNull()
    expect(overlayStyle!.backgroundColor).toBe('rgba(8, 12, 17, 0.6)')
    expect(overlayStyle!.borderTopWidth).toBe('0px')
    expect(overlayStyle!.textShadow).not.toBe('none')
    const sectionColors = overlayStyle!.colors
    expect(sectionColors.every((color) => typeof color === 'string')).toBe(true)
    expect(new Set(sectionColors).size).toBe(4)
    expect(sectionColors).not.toContain('rgb(255, 255, 255)')
    console.log(
      `[e2e/hud] cores: cpu=${sectionColors[0]} gpu=${sectionColors[1]} ` +
        `ram=${sectionColors[2]} energia=${sectionColors[3]}`
    )

    // (b1b) Opacidade do fundo via IPC: 0% transparente, 100% opaco e 60% padrão.
    await expect(window.getByTestId('hud-background-opacity')).toHaveValue('60')
    await expect(window.getByTestId('hud-background-opacity-value')).toHaveText('60%')

    const setZero = await window.evaluate(() => window.api.hudSetBackground(0))
    expect(setZero.success).toBe(true)
    await expect
      .poll(
        () =>
          hud.evaluate(() => {
            const overlay = document.querySelector('[data-testid="hud-overlay"]')
            return overlay instanceof HTMLElement ? getComputedStyle(overlay).backgroundColor : ''
          }),
        { timeout: 15_000, intervals: [200] }
      )
      .toBe('rgba(0, 0, 0, 0)')

    const setFull = await window.evaluate(() => window.api.hudSetBackground(100))
    expect(setFull.success).toBe(true)
    await expect
      .poll(
        () =>
          hud.evaluate(() => {
            const overlay = document.querySelector('[data-testid="hud-overlay"]')
            return overlay instanceof HTMLElement ? getComputedStyle(overlay).backgroundColor : ''
          }),
        { timeout: 15_000, intervals: [200] }
      )
      .toBe('rgb(8, 12, 17)')

    const setDefault = await window.evaluate(() => window.api.hudSetBackground(60))
    expect(setDefault.success).toBe(true)
    await expect
      .poll(
        () =>
          hud.evaluate(() => {
            const overlay = document.querySelector('[data-testid="hud-overlay"]')
            return overlay instanceof HTMLElement ? getComputedStyle(overlay).backgroundColor : ''
          }),
        { timeout: 15_000, intervals: [200] }
      )
      .toBe('rgba(8, 12, 17, 0.6)')
    await expect(window.getByTestId('hud-background-opacity-value')).toHaveText('60%')
    console.log(
      '[e2e/hud] fundo: 0%=rgba(0, 0, 0, 0) · 100%=rgb(8, 12, 17) · 60%=rgba(8, 12, 17, 0.6)'
    )

    // (b2) Chave mestra por grupo: liga/desliga todos os itens, com estado misto
    // quando só parte está ligada. Um item individual também reflete no grupo.
    await window.getByTestId('hud-items-reset').click()
    const cpuGroup = window.getByTestId('hud-group-cpu')
    const cpuSection = hud.getByTestId('hud-cpu')
    const cpuTemp = hud.getByTestId('hud-cpu-temp')
    await expect(cpuGroup).toHaveAttribute('aria-checked', 'true')
    await expect(window.getByTestId('hud-item-cpu-temp')).toHaveAttribute('aria-checked', 'true')
    await expect(cpuSection).toBeVisible()
    await expect(cpuTemp).toBeVisible()

    // Grupo ligado → desliga tudo; a seção CPU some do overlay.
    await cpuGroup.click()
    await expect(cpuSection).toHaveCount(0, { timeout: 15_000 })
    await expect(cpuGroup).toHaveAttribute('aria-checked', 'false')

    // Grupo desligado → liga tudo de volta.
    await cpuGroup.click()
    await expect(cpuSection).toBeVisible({ timeout: 15_000 })
    await expect(cpuGroup).toHaveAttribute('aria-checked', 'true')
    await expect(cpuTemp).toBeVisible({ timeout: 15_000 })

    // Um único item desligado deixa o grupo em estado misto.
    await window.getByTestId('hud-item-cpu-temp').click()
    await expect(cpuGroup).toHaveAttribute('aria-checked', 'mixed')
    await expect(cpuTemp).toHaveCount(0, { timeout: 15_000 })

    // Clicar no grupo misto religa todos os itens do grupo.
    await cpuGroup.click()
    await expect(cpuGroup).toHaveAttribute('aria-checked', 'true')
    await expect(cpuTemp).toBeVisible({ timeout: 15_000 })

    // (b3) Faixa de FPS semeada pelo fixture: número vivo + frametime + nome
    // longo (sem `.exe`). Nada de elevação: o sink de teste é um arquivo.
    await expect(hud.getByTestId('hud-fps')).toBeVisible()
    await expect(hud.getByTestId('hud-fps-value')).toHaveText('144')
    await expect(hud.getByTestId('hud-fps-frametime')).toContainText('6,9')
    await expect(hud.getByTestId('hud-fps-process')).toHaveText(FPS_LONG_PROCESS_DISPLAY)
    await expect(hud.getByTestId('hud-fps-state')).toHaveText('ao vivo')

    // (b4) D3: Hub em primeiro plano = "—" + instrução, nunca o FPS do Hub.
    stopSink()
    const mainPid = await app.evaluate(() => process.pid)
    seedFpsSink(ctx.userDataDir, { foregroundPid: mainPid, foregroundName: 'electron.exe' })
    await expect
      .poll(async () => hud.getByTestId('hud-fps-value').innerText(), {
        timeout: 20_000,
        intervals: [300]
      })
      .toBe('—')
    await expect(hud.getByTestId('hud-fps-state')).toContainText('Abra o jogo e volte a apertar')
    await expect(hud.getByTestId('hud-fps-process')).toHaveText('—')

    // (b5) Sink velho (> 3 s) = "—" com motivo, sem repetir o último número.
    seedFpsSink(ctx.userDataDir, { timestamp: new Date(Date.now() - 10_000).toISOString() })
    await expect
      .poll(async () => hud.getByTestId('hud-fps-state').innerText(), {
        timeout: 20_000,
        intervals: [300]
      })
      .toContain('Sem leitura recente')
    await expect(hud.getByTestId('hud-fps-value')).toHaveText('—')

    // (b6) Sem sink = "—" (motivo varia com a tarefa instalada; nunca número).
    removeFpsSink(ctx.userDataDir)
    await expect
      .poll(async () => hud.getByTestId('hud-fps-value').innerText(), {
        timeout: 20_000,
        intervals: [300]
      })
      .toBe('—')
    // Vcore é uma métrica da seção CPU; com o agente elevado ativo vem um
    // número com 3 casas, sem ele vem "—" (nunca uma estimativa).
    const cpuVoltage = hud.getByTestId('hud-cpu-voltage')
    await expect(cpuVoltage).toBeVisible()
    const cpuVoltageText = await cpuVoltage.innerText()
    expect(cpuVoltageText).toMatch(/^(\d+,\d{3}\s*V|—\s*V)$/)

    const info = await hudWindowInfo(app)
    expect(info, 'janela do HUD não encontrada no main').not.toBeNull()
    expect(info!.visible).toBe(true)
    expect(info!.alwaysOnTop).toBe(true)
    expect(info!.focusable).toBe(false)
    expect(info!.focused).toBe(false)

    // (c) Canto superior ESQUERDO (margem 12), largura padrão 300 e altura
    // automática (medida do conteúdo, longe dos 240 fixos antigos).
    expect(info!.bounds.x).toBe(info!.workArea.x + 12)
    expect(info!.bounds.y).toBe(info!.workArea.y + 12)
    expect(info!.bounds.x - info!.workArea.x).toBeLessThanOrEqual(16)
    expect(info!.bounds.y - info!.workArea.y).toBeLessThanOrEqual(16)
    expect(info!.bounds.width).toBe(300)
    expect(info!.bounds.height).toBeGreaterThanOrEqual(120)
    expect(info!.bounds.height).toBeLessThanOrEqual(900)

    const contentHeight = await hud.evaluate(
      () =>
        document.querySelector('[data-testid="hud-overlay"]')?.getBoundingClientRect().height ?? 0
    )
    expect(Math.abs(info!.bounds.height - contentHeight)).toBeLessThanOrEqual(2)
    // D7': a janela nunca passa da área de trabalho; em 300/normal o conteúdo
    // também precisa caber inteiro (Vcore incluído) na área útil menos margens.
    expect(info!.bounds.height).toBeLessThanOrEqual(info!.workArea.height)
    expect(contentHeight).toBeLessThanOrEqual(info!.workArea.height - 24)

    // (d) Métricas vivas: CPU e RAM chegam pelo push (nunca um painel vazio).
    await expect(hud.getByTestId('hud-cpu-usage')).not.toHaveText('—')
    await expect(hud.getByTestId('hud-ram')).not.toHaveText('—')

    // Se o Monitor desta máquina já decodificou Vcore, o HUD precisa receber o
    // mesmo valor vivo pelo push (não é um campo fixo nem estimativa).
    const monitorVoltageText = await window.getByTestId('hw-cpu-voltage').innerText()
    if (/\d+,\d{3}/.test(monitorVoltageText)) {
      await expect
        .poll(async () => hud.getByTestId('hud-cpu-voltage').innerText(), {
          timeout: 20_000,
          intervals: [500]
        })
        .toMatch(/\d+,\d{3}/)
    }
    const cpuVoltageLive = await hud.getByTestId('hud-cpu-voltage').innerText()

    console.log(
      `[e2e/hud] visível · alwaysOnTop=${info!.alwaysOnTop} · focusable=${info!.focusable}` +
        ` · bounds=${info!.bounds.width}×${info!.bounds.height}@${info!.bounds.x},${info!.bounds.y}` +
        ` · conteúdo=${contentHeight}px` +
        ` · vcore=${cpuVoltageLive} (monitor=${monitorVoltageText})`
    )

    // (e) Largura configurável via IPC: janela acompanha na hora.
    const resized = await window.evaluate(() => window.api.hudSetSize({ width: 420 }))
    expect(resized.success).toBe(true)
    expect(resized.status.config.width).toBe(420)
    await expect
      .poll(async () => (await hudWindowInfo(app))?.bounds.width ?? 0, {
        timeout: 10_000,
        intervals: [200]
      })
      .toBe(420)

    // Escala também persiste e não corta: a altura é remedida após a mudança.
    const scaled = await window.evaluate(() => window.api.hudSetSize({ scale: 'grande' }))
    expect(scaled.success).toBe(true)
    expect(scaled.status.config.scale).toBe('grande')
    await expect
      .poll(
        async () => {
          const current = await hudWindowInfo(app)
          const height = await hud.evaluate(
            () =>
              document.querySelector('[data-testid="hud-overlay"]')?.getBoundingClientRect()
                .height ?? 0
          )
          return current ? Math.abs(current.bounds.height - height) : 999
        },
        { timeout: 10_000, intervals: [300] }
      )
      .toBeLessThanOrEqual(2)

    // "Restaurar tamanho padrão" volta para 300 px / normal pela UI.
    await window.getByTestId('hud-size-reset').click()
    await expect
      .poll(async () => (await hudWindowInfo(app))?.bounds.width ?? 0, {
        timeout: 10_000,
        intervals: [200]
      })
      .toBe(300)
    const restored = await window.evaluate(() => window.api.hudGet())
    expect(restored.config.scale).toBe('normal')

    // (g) Ocultar pelo IPC esconde a janela.
    await window.evaluate(() => window.api.hudSetVisible(false))
    await expect
      .poll(async () => (await hudWindowInfo(app))?.visible ?? false, {
        timeout: 20_000,
        intervals: [250]
      })
      .toBe(false)

    // Configuração pela UI: switch mostra e esconde (respostas atualizam o estado).
    await window.getByTestId('hud-visible-switch').click()
    await expect
      .poll(async () => (await hudWindowInfo(app))?.visible ?? false, {
        timeout: 20_000,
        intervals: [250]
      })
      .toBe(true)
    await window.getByTestId('hud-visible-switch').click()
    await expect
      .poll(async () => (await hudWindowInfo(app))?.visible ?? false, {
        timeout: 20_000,
        intervals: [250]
      })
      .toBe(false)

    // (h) Gravador da UI troca o atalho: o antigo é desregistrado e o novo entra.
    const current = await window.evaluate(() => window.api.hudGet())
    const currentShortcut = current.config.shortcut
    const targetShortcut = currentShortcut === TEST_SHORTCUT ? ALT_TEST_SHORTCUT : TEST_SHORTCUT
    const targetLabel =
      targetShortcut === TEST_SHORTCUT ? 'Ctrl + Alt + Shift + F11' : 'Ctrl + Alt + Shift + F12'

    await window.getByTestId('hud-shortcut-record').click()
    await window.keyboard.press(targetShortcut)
    await expect(window.getByTestId('hud-shortcut-value')).toHaveText(targetLabel)

    await expect
      .poll(async () => shortcutState(app, [currentShortcut, targetShortcut]), {
        timeout: 15_000,
        intervals: [250]
      })
      .toEqual({ [currentShortcut]: false, [targetShortcut]: true })

    // (i) Encerrar o app não deixa atalho nem janela órfãos: reabrir registra o
    // atalho e o tamanho persistidos (se o processo anterior segurasse o hotkey,
    // falharia).
    await app.close()
    await new Promise((resolve) => setTimeout(resolve, 1500))

    const reopened = await launchApp()
    try {
      const main = await reopened.firstWindow()
      await expect(main.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
        timeout: 45_000
      })
      const status = await main.evaluate(() => window.api.hudGet())
      expect(status.config.shortcut).toBe(targetShortcut)
      expect(status.config.visible).toBe(false)
      expect(status.config.width).toBe(300)
      expect(status.config.scale).toBe('normal')
      expect(status.registered).toBe(true)
      expect(reopened.windows().filter((page) => page.url().includes('#hud'))).toHaveLength(0)
      console.log(
        `[e2e/hud] reabertura: atalho=${status.config.shortcut} registrado=${status.registered}` +
          ` visível=${status.config.visible} tamanho=${status.config.width}px/${status.config.scale}`
      )

      // Devolve o padrão para as próximas execuções não herdarem o atalho de teste.
      await main.evaluate(() => window.api.hudSetShortcut('Shift+Insert'))
    } finally {
      await reopened.close().catch(() => undefined)
    }
  } finally {
    stopSink()
    removeFpsSink(ctx.userDataDir)
    await app.close().catch(() => {
      try {
        app.process().kill()
      } catch {
        // já encerrado
      }
    })
  }
})

/**
 * Regressão de layout (D1–D4): nenhum número cortado e nada vazando do painel
 * em 180–560 px, nas três escalas. Em 180 px os valores invadiam os rótulos e a
 * coluna direita era cortada; em 300 px `2.235/8.151 MB` e `810 MHz` saíam da
 * janela. Salva um screenshot por combinação em `out/hud-fix/` (ignorado pelo
 * git) para revisão visual.
 */
test('sobreposição (HUD): 1/2 colunas e nenhum corte de 180 a 560 px', async () => {
  test.setTimeout(300_000)
  const shotsDir = join(__dirname, '..', '..', 'out', 'hud-fix')
  mkdirSync(shotsDir, { recursive: true })

  const app = await launchApp()
  let mainWindow: Page | null = null
  const ctx = loadContext()
  const stopSink = startFpsSinkLoop(ctx.userDataDir)

  try {
    const window = await app.firstWindow()
    mainWindow = window
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    await window.evaluate(() => window.api.hudSetVisible(true))
    const hud = await waitForHudPage(app)
    await expect(hud.getByTestId('hud-overlay')).toBeVisible({ timeout: 30_000 })

    // Larguras onde o layout já falhou + D1' (180–290 → 1 coluna, 300–560 →
    // 2 colunas: o padrão 300 precisa ser o layout compacto para caber em 720p).
    const matrix = [
      { width: 180, scale: 'normal' },
      { width: 300, scale: 'normal' },
      { width: 300, scale: 'grande' },
      { width: 340, scale: 'grande' },
      { width: 560, scale: 'grande' }
    ] as const

    for (const { width, scale } of matrix) {
      const resized = await window.evaluate((size) => window.api.hudSetSize(size), {
        width,
        scale
      })
      expect(resized.success, `hudSetSize ${width}px/${scale}`).toBe(true)

      // A janela acompanha a largura configurada e a altura é
      // `min(conteúdo, área útil)` (D7': nunca maior que a área de trabalho).
      await expect
        .poll(
          async () => {
            const info = await hudWindowInfo(app)
            if (!info || info.bounds.width !== width) return 999
            const content = await hud.evaluate(
              () =>
                document.querySelector('[data-testid="hud-overlay"]')?.getBoundingClientRect()
                  .height ?? 0
            )
            const expected = Math.min(content, info.workArea.height - 24)
            return Math.abs(info.bounds.height - expected)
          },
          { timeout: 15_000, intervals: [200] }
        )
        .toBeLessThanOrEqual(2)

      // O grid usa a largura do último push (~1 Hz); espera a coluna esperada.
      const stacked = width < 300
      const expectedCpuUsageFontPx = scale === 'grande' ? 20 : scale === 'normal' ? 17 : 15
      await expect
        .poll(
          async () => {
            const current = await inspectHudLayout(hud)
            if (!current) return false
            const sameX = Math.abs(current.cpuX - current.gpuX) <= 0.5
            const scaleApplied = Math.abs(current.cpuUsageFontPx - expectedCpuUsageFontPx) <= 0.5
            return (stacked ? sameX : !sameX) && scaleApplied
          },
          { timeout: 15_000, intervals: [200] }
        )
        .toBe(true)

      // (a) nenhum elemento com conteúdo mais largo que a caixa; (b) nenhum
      // valor fora do painel/janela — em tela baixa o que fica inteiramente
      // abaixo da janela é físico (D9) e só o rodapé pode sobrar.
      const layout = await inspectHudLayout(hud)
      expect(layout, `layout do HUD em ${width}px/${scale}`).not.toBeNull()
      expect(layout!.overflow, `overflow em ${width}px/${scale}`).toEqual([])

      const info = await hudWindowInfo(app)
      expect(info, 'janela do HUD não encontrada no main').not.toBeNull()
      const availableHeight = info!.workArea.height - 24
      const fits = layout!.contentHeight <= availableHeight + 0.5
      if (fits) {
        expect(layout!.outside, `fora do painel em ${width}px/${scale}`).toEqual([])
        expect(layout!.outsideChrome, `rodapé fora da janela em ${width}px/${scale}`).toEqual([])
      } else {
        // Caso físico (tela baixa): a janela é menor que o conteúdo por D7'.
        console.log(
          `[e2e/hud] conteúdo ${layout!.contentHeight.toFixed(1)} > área útil ` +
            `${availableHeight}: rodapé fora da janela (esperado)` +
            (layout!.belowFold.length > 0
              ? ` · ${layout!.belowFold.length} nó(s) de valor abaixo da dobra`
              : '')
        )
        // Nada meio visível/cortado na horizontal: valores ficam no painel.
        expect(layout!.outside, `número cortado em ${width}px/${scale}`).toEqual([])
      }

      // (d) altura da janela = min(conteúdo, área útil) (±2 px).
      expect(info!.bounds.width).toBe(width)
      const expectedHeight = Math.min(layout!.contentHeight, availableHeight)
      expect(Math.abs(info!.bounds.height - expectedHeight)).toBeLessThanOrEqual(2)

      await hud.screenshot({ path: join(shotsDir, `hud-${width}-${scale}.png`) })
      console.log(
        `[e2e/hud] layout ${width}px/${scale}: ${stacked ? 1 : 2} coluna(s)` +
          ` · cpu.x=${layout!.cpuX.toFixed(1)} · gpu.x=${layout!.gpuX.toFixed(1)}` +
          ` · janela=${info!.bounds.width}×${info!.bounds.height}` +
          ` · conteúdo=${layout!.contentHeight.toFixed(1)}px` +
          ` · área útil=${availableHeight}`
      )
    }
  } finally {
    stopSink()
    removeFpsSink(ctx.userDataDir)
    // D10: restaura o padrão e oculta o HUD mesmo em falha — o userData é
    // compartilhado e `hud.visible=true` contaminaria o próximo teste.
    if (mainWindow) {
      await mainWindow
        .evaluate(() => window.api.hudSetSize({ width: 300, scale: 'normal' }))
        .catch(() => undefined)
      await mainWindow.evaluate(() => window.api.hudSetVisible(false)).catch(() => undefined)
    }
    await app.close().catch(() => {
      try {
        app.process().kill()
      } catch {
        // já encerrado
      }
    })
  }
})
