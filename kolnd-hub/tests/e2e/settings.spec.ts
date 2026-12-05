import { test, expect, _electron as electron } from '@playwright/test'
import { existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import type { E2eContext } from './global-setup'

/**
 * Configurações abre e responde: regressão do travamento causado pelo status
 * de desinstalação síncrono (`uninstall:kloud-status`). O status agora carrega
 * de forma assíncrona; a página não pode ficar presa em "Carregando status…".
 *
 * Electron REAL (build de produção em `out/`), com `userData` isolado e stubs
 * no PATH — mesmo padrão de `navigation.spec.ts`.
 */
const CONTEXT_FILE =
  process.env.KOLDND_HUB_E2E_CONTEXT ?? join(tmpdir(), 'kolnd-hub-e2e-context.json')

function loadContext(): E2eContext {
  return JSON.parse(readFileSync(CONTEXT_FILE, 'utf8')) as E2eContext
}

/** Maior stall do watchdog (`[perf] event loop travado por … ms`) já registrado. */
function maxPerfStallMs(userDataDir: string): number {
  const logPath = join(userDataDir, 'logs', 'kolnd-hub.log')
  if (!existsSync(logPath)) return 0
  const matches = readFileSync(logPath, 'utf8').matchAll(
    /\[perf\].*event loop travado por (\d+) ms/g
  )
  let max = 0
  for (const match of matches) {
    const value = Number(match[1])
    if (Number.isFinite(value) && value > max) max = value
  }
  return max
}

test('Configurações abre e o status carrega sem travar a UI', async () => {
  const ctx = loadContext()

  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })

  try {
    const window = await electronApp.firstWindow()

    // Shell abre no Dashboard.
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const menu = window.locator('#topbar-mais-menu')
    const mais = window.getByRole('button', { name: 'Mais', exact: true })
    const maxStallBefore = maxPerfStallMs(ctx.userDataDir)

    // Mega → Configurações.
    await mais.click()
    await expect(menu).toBeVisible()
    await menu.getByRole('button', { name: /Configurações/ }).click()
    await expect(window.getByRole('heading', { name: 'Configurações', exact: true })).toBeVisible()

    // A zona de perigo monta com o card do Kloud Games…
    await expect(
      window.getByRole('heading', { name: 'Desinstalar Kloud Games', exact: true })
    ).toBeVisible()

    // …e o status assíncrono termina (não fica preso no skeleton).
    await expect(window.getByText('Carregando status…')).toHaveCount(0, { timeout: 30_000 })

    // O watchdog não registrou nenhum stall relevante (> 700 ms) ao abrir
    // Configurações. O bug original bloqueava ~1 s; o limite ignora ruído
    // ocasional do SO sem deixar a regressão passar.
    expect(maxPerfStallMs(ctx.userDataDir)).toBeLessThan(700)
    expect(maxPerfStallMs(ctx.userDataDir)).toBeGreaterThanOrEqual(maxStallBefore)

    // A UI continua respondendo depois do carregamento.
    await mais.click()
    await expect(menu).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
  } finally {
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})
