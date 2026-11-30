import { test, expect, _electron as electron } from '@playwright/test'
import { readFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import type { E2eContext } from './global-setup'
import { CHAT_PARTITION, CHAT_URL } from '../../src/shared/chat'

/**
 * Chat: o Go Live roda DENTRO do Hub em um `<webview>` de sessão própria.
 *
 * Cobre o caminho real (Electron de produção em `out/`): a página monta o
 * webview com a URL fixa, o main anexa um WebContents do tipo `webview` e o
 * guest termina de carregar. Depois da primeira visita o guest continua vivo
 * ao trocar de aba — mesmo WebContents, mesmo scroll —, e links externos
 * (`window.open`, `target=_blank` e link simples) abrem no navegador padrão
 * sem criar janela no Hub.
 *
 * Electron REAL, `userData` isolado e stubs no PATH — mesmo padrão de
 * navigation/smoke (o site depende de rede; tolerância de 45 s no carregamento).
 */
const CONTEXT_FILE =
  process.env.KOLDND_HUB_E2E_CONTEXT ?? join(tmpdir(), 'kolnd-hub-e2e-context.json')

const EXTERNAL_URL = 'https://example.com/kolnd-e2e'

function loadContext(): E2eContext {
  return JSON.parse(readFileSync(CONTEXT_FILE, 'utf8')) as E2eContext
}

test('chat: troca de aba preserva o guest (mesmo WebContents e scroll)', async () => {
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

    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })
    const chatRoot = window.getByTestId('chat-root')
    const webview = window.getByTestId('chat-webview')

    // 1) Topbar → Chat: página, item ativo e webview com a URL fixa.
    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()
    await expect(nav('Chat')).toHaveAttribute('aria-current', 'page')
    await expect(webview).toHaveAttribute('src', CHAT_URL)
    await expect(webview).toHaveAttribute('partition', CHAT_PARTITION)

    // 2) Main confirma um WebContents do tipo `webview` com o host do site,
    //    esperando o carregamento terminar (rede real, até 45 s).
    const guestReady = await electronApp.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
        if (guest && !guest.isLoading()) return true
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return false
    })
    expect(guestReady).toBe(true)

    // Marca a posição no container rolável real do site (html/body são
    // overflow:hidden; o scroll vive em um div interno). O atributo marca a
    // MESMA instância: se o guest fosse recriado, o marcador sumiria.
    const before = await electronApp.evaluate(async ({ webContents }) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
      if (!guest) return null
      const scrollTop = (await guest.executeJavaScript(`(() => {
        const scrollers = [...document.querySelectorAll('*')].filter(
          (el) => el.scrollHeight > el.clientHeight + 50
        )
        scrollers.sort(
          (a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight)
        )
        const target = scrollers[0]
        if (!target) return -1
        target.setAttribute('data-kolnd-e2e-scroller', '1')
        // Sem scroll anchoring: o redimensionamento do guest ao esconder a aba
        // não deve ajustar o offset por conta própria (queremos medir o app).
        target.style.overflowAnchor = 'none'
        target.scrollTop = 300
        return target.scrollTop
      })()`)) as number
      return { id: guest.id, url: guest.getURL(), scrollTop }
    })
    expect(before).not.toBeNull()
    expect(before!.scrollTop).toBeGreaterThan(0)
    expect(new URL(before!.url).hostname).toBe('golive.nemtudo.me')

    // 3) Sair para Ferramentas: a página some, mas o guest NÃO é destruído.
    await nav('Ferramentas').click()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()
    await expect(chatRoot).toBeHidden()
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'true')

    const away = await electronApp.evaluate(({ webContents }, guestId) => {
      const guests = webContents.getAllWebContents().filter((wc) => wc.getType() === 'webview')
      const guest = guests.find((wc) => wc.id === guestId)
      return {
        count: guests.length,
        alive: guest !== undefined && !guest.isDestroyed(),
        url: guest?.getURL() ?? null
      }
    }, before!.id)
    expect(away.count).toBe(1)
    expect(away.alive).toBe(true)
    expect(new URL(away.url as string).hostname).toBe('golive.nemtudo.me')

    // 4) Voltar ao Chat: MESMO WebContents, scroll preservado e guest visível
    //    com tamanho real (não foi redimensionado a 0×0).
    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'false')
    await expect(window.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible()

    const box = await webview.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.width).toBeGreaterThan(0)
    expect(box!.height).toBeGreaterThan(0)

    const after = await electronApp.evaluate(async ({ webContents }, guestId) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === guestId)
      if (!guest || guest.isDestroyed()) return null
      const scrollTop = (await guest.executeJavaScript(`(() => {
        const el = document.querySelector('[data-kolnd-e2e-scroller="1"]')
        return el ? el.scrollTop : -1
      })()`)) as number
      return { id: guest.id, url: guest.getURL(), scrollTop }
    }, before!.id)
    expect(after).not.toBeNull()
    expect(after?.id).toBe(before!.id)
    expect(after?.scrollTop).toBe(before!.scrollTop)
    expect(new URL(after!.url).hostname).toBe('golive.nemtudo.me')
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

test('chat: links externos abrem no navegador, sem popup no Hub', async () => {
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
    // Confirma que `shell.openExternal` é substituível no main (seam só do
    // teste: nenhum navegador real abre e o resto do fluxo fica igual).
    const descriptor = await electronApp.evaluate(({ shell }) => {
      const d = Object.getOwnPropertyDescriptor(shell, 'openExternal')
      return {
        isFunction: typeof shell.openExternal === 'function',
        writable: d?.writable ?? null,
        configurable: d?.configurable ?? null
      }
    })
    expect(descriptor.isFunction).toBe(true)
    expect(descriptor.writable === true || descriptor.configurable === true).toBe(true)

    await electronApp.evaluate(({ shell }) => {
      const store = globalThis as unknown as { __kolndE2eOpened?: string[] }
      store.__kolndE2eOpened = []
      ;(shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async (
        url: string
      ) => {
        store.__kolndE2eOpened?.push(url)
      }
    })

    const window = await electronApp.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const guestReady = await electronApp.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
        if (guest && !guest.isLoading()) return true
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return false
    })
    expect(guestReady).toBe(true)

    const trigger = async (action: 'window-open' | 'blank-link' | 'plain-link') =>
      electronApp.evaluate(async ({ webContents }, kind) => {
        const store = globalThis as unknown as { __kolndE2eOpened?: string[] }
        store.__kolndE2eOpened = []
        const all = webContents.getAllWebContents()
        const guest = all.find((wc) => wc.getType() === 'webview')
        if (!guest) return { error: 'guest ausente' }
        const windowsBefore = all.filter((wc) => wc.getType() === 'window').map((wc) => wc.id)
        const url = 'https://example.com/kolnd-e2e'

        if (kind === 'window-open') {
          await guest.executeJavaScript(
            `window.open(${JSON.stringify(url)}, '_blank') === null ? 'null' : 'window'`
          )
        } else if (kind === 'blank-link') {
          await guest.executeJavaScript(
            `(() => {
              const a = document.createElement('a')
              a.href = ${JSON.stringify(url)}
              a.target = '_blank'
              a.textContent = 'kolnd-e2e'
              document.body.appendChild(a)
              a.click()
              a.remove()
              return 'ok'
            })()`
          )
        } else {
          await guest.executeJavaScript(
            `(() => {
              const a = document.createElement('a')
              a.href = ${JSON.stringify(url)}
              a.textContent = 'kolnd-e2e'
              document.body.appendChild(a)
              a.click()
              a.remove()
              return 'ok'
            })()`
          )
        }

        await new Promise((resolve) => setTimeout(resolve, 1000))
        const after = webContents.getAllWebContents()
        return {
          opened: [...(store.__kolndE2eOpened ?? [])],
          windowsBefore,
          windowsAfter: after.filter((wc) => wc.getType() === 'window').map((wc) => wc.id),
          guestUrl: guest.isDestroyed() ? null : guest.getURL()
        }
      }, action)

    for (const action of ['window-open', 'blank-link', 'plain-link'] as const) {
      const result = (await trigger(action)) as {
        error?: string
        opened: string[]
        windowsBefore: number[]
        windowsAfter: number[]
        guestUrl: string | null
      }
      expect(result, action).not.toHaveProperty('error')
      expect(result.opened, action).toEqual([EXTERNAL_URL])
      expect(result.windowsAfter, action).toEqual(result.windowsBefore)
      expect(new URL(result.guestUrl as string).hostname, action).toBe('golive.nemtudo.me')
    }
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
