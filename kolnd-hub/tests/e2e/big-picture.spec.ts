import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { readFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import type { E2eContext } from './global-setup'

/**
 * Big Picture E2E (task 07, atualizado na task 08).
 *
 *   Abrir pela topbar → janela principal em tela cheia → overlay ativo →
 *   Esc abre o menu de opções → item "Sair do Big Picture" → overlay desmonta
 *   → janela volta ao estado anterior.
 *
 * Roda o Electron REAL (build em `out/`) com o mesmo isolamento do smoke:
 * `userData` temporário semeado no global setup e stubs no PATH. O contexto
 * E2E pode estar com a biblioteca vazia — o teste 1 aceita o estado vazio; o
 * teste 2 semeia dois jogos de mentira via `window.api.addGame` para exercitar
 * o carrossel e o launch sem abrir nada de verdade.
 *
 * Gamepad não é simulado: o Playwright não injeta eventos confiáveis da
 * Gamepad API no Electron, então a navegação por controle fica na checklist
 * manual (limitação documentada). O seletor nativo de arquivo ("Definir
 * banner…") também fica fora do E2E.
 */
const CONTEXT_FILE =
  process.env.KOLDND_HUB_E2E_CONTEXT ?? join(tmpdir(), 'kolnd-hub-e2e-context.json')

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

/** Abre o app e espera o Dashboard renderizar (janela visível). */
async function openHub(): Promise<{ electronApp: ElectronApplication; window: Page }> {
  const electronApp = await launchApp()
  const window = await electronApp.firstWindow()
  await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
    timeout: 45_000
  })
  return { electronApp, window }
}

/** Tela cheia da janela principal lida no processo main (não do DOM). */
async function isWindowFullScreen(electronApp: ElectronApplication): Promise<boolean> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const first = BrowserWindow.getAllWindows()[0]
    return first ? first.isFullScreen() : false
  })
}

/** Fecha o app pelo caminho do Playwright sem mascarar um teardown travado. */
async function closeApp(electronApp: ElectronApplication): Promise<void> {
  await electronApp.close().catch(() => {
    try {
      electronApp.process().kill()
    } catch {
      // processo já encerrado
    }
  })
}

/** Abre o Big Picture pela topbar e espera o overlay montar. */
async function openBigPicture(window: Page): Promise<void> {
  await window.getByRole('button', { name: 'Abrir Big Picture' }).click()
  await expect(window.locator('[data-testid="big-picture"]')).toBeVisible()
}

/** Pula a transição de entrada com uma tecla e espera o modo ficar ativo. */
async function skipEnterTransition(window: Page): Promise<void> {
  const overlay = window.locator('[data-testid="big-picture"]')
  await window.keyboard.press('Enter')
  await expect(overlay).toHaveAttribute('data-phase', 'active')
}

/**
 * Sai pelo menu de opções: Esc (ou Start no controle) ABRE o menu; o item
 * "Sair do Big Picture" conduz a saída. É o caminho oficial depois da task 08 —
 * Esc com o menu fechado não sai mais do modo.
 */
async function exitThroughOptionsMenu(window: Page): Promise<void> {
  const options = window.locator('[data-testid="big-picture-options"]')
  await window.keyboard.press('Escape')
  await expect(options).toBeVisible()
  await options.getByRole('button', { name: 'Sair do Big Picture' }).click()
  await expect(window.locator('[data-testid="big-picture"]')).toHaveCount(0)
}

test('abre em tela cheia, mostra a biblioteca (ou o estado vazio) e sair pelo menu restaura', async () => {
  const { electronApp, window } = await openHub()

  try {
    expect(await isWindowFullScreen(electronApp)).toBe(false)

    await openBigPicture(window)
    const overlay = window.getByRole('dialog', { name: 'Big Picture' })
    await expect(overlay).toBeVisible()

    // A tela cheia é pedida no main antes de montar o overlay; no Windows o
    // estado pode confirmar alguns instantes depois do clique.
    await expect.poll(() => isWindowFullScreen(electronApp), { timeout: 15_000 }).toBe(true)

    await skipEnterTransition(window)

    // Biblioteca do contexto E2E pode estar vazia: carrossel OU estado vazio.
    await expect(
      window
        .locator('[data-testid="big-picture-carousel"]')
        .or(window.getByText('Sua biblioteca está vazia'))
    ).toBeVisible()

    // Esc abre o menu; o item "Sair do Big Picture" desmonta o overlay e o
    // main restaura o estado anterior da janela.
    await exitThroughOptionsMenu(window)
    await expect.poll(() => isWindowFullScreen(electronApp), { timeout: 15_000 }).toBe(false)

    // O shell volta a existir e continua acessível (não ficou inert/oculto).
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()
  } finally {
    await closeApp(electronApp)
  }
})

test('carrossel: ArrowRight muda o foco e Enter não derruba o modo', async () => {
  const { electronApp, window } = await openHub()

  try {
    // Semeia dois jogos: exe inexistente de propósito — o teste não abre jogo
    // real, só prova que a navegação/lançamento não quebra o overlay.
    const games = await window.evaluate(async () => {
      const api = (
        window as unknown as {
          api: {
            getGames: () => Promise<Array<{ id: string }>>
            addGame: (game: {
              id: string
              name: string
              exePath: string
              origin: 'custom'
            }) => Promise<{ success: boolean; error?: string }>
          }
        }
      ).api
      const existing = await api.getGames()
      const wanted = [
        {
          id: 'e2e-big-picture-1',
          name: 'Jogo E2E Um',
          exePath: 'C:\\kolnd-hub-e2e\\jogo-um.exe',
          origin: 'custom' as const
        },
        {
          id: 'e2e-big-picture-2',
          name: 'Jogo E2E Dois',
          exePath: 'C:\\kolnd-hub-e2e\\jogo-dois.exe',
          origin: 'custom' as const
        }
      ]
      for (const game of wanted) {
        if (existing.some((item) => item.id === game.id)) continue
        const result = await api.addGame(game)
        // Reexecução no mesmo userData já tem o jogo: o id é o esperado.
        if (!result.success && !/já existe/i.test(result.error ?? '')) {
          throw new Error(result.error ?? 'falha ao semear jogo no E2E')
        }
      }
      return api.getGames()
    })
    expect(games.length).toBeGreaterThanOrEqual(2)

    await openBigPicture(window)
    await expect.poll(() => isWindowFullScreen(electronApp), { timeout: 15_000 }).toBe(true)
    await skipEnterTransition(window)

    const carousel = window.locator('[data-testid="big-picture-carousel"]')
    await expect(carousel).toBeVisible()

    // O jogo em foco é anunciado por aria-activedescendant; a seta direita
    // (mesma intenção do D-pad/analógico) muda o item.
    const initial = await carousel.getAttribute('aria-activedescendant')
    expect(initial).toBeTruthy()
    await window.keyboard.press('ArrowRight')
    await expect.poll(() => carousel.getAttribute('aria-activedescendant')).not.toBe(initial)
    await expect(window.getByRole('option', { selected: true })).toBeVisible()

    // Enter chama `games:launch` do jogo focado. O exe não existe, então o main
    // devolve erro e o overlay mostra o toast — sem desmontar o modo.
    await window.keyboard.press('Enter')
    await expect(window.getByText(/Não foi possível iniciar Jogo E2E/)).toBeVisible()
    const overlay = window.locator('[data-testid="big-picture"]')
    await expect(overlay).toBeVisible()
    await expect(overlay).toHaveAttribute('data-phase', 'active')

    await exitThroughOptionsMenu(window)
    await expect.poll(() => isWindowFullScreen(electronApp), { timeout: 15_000 }).toBe(false)
  } finally {
    await closeApp(electronApp)
  }
})
