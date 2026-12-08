import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { readFileSync, rmSync } from 'fs'
import { createServer } from 'http'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import type { E2eContext } from './global-setup'
import { CHAT_NAVIGATION_HOSTS, CHAT_PARTITION, CHAT_URL } from '../../src/shared/chat'
import { WHATSAPP_PARTITION, WHATSAPP_URL } from '../../src/shared/chat'

/** URL real do fluxo de login (mesma observada no log do app em 26/11/2026). */
const OAUTH_START =
  'https://apigolive.nemtudo.me/auth/oauth/discord/start?returnTo=https%3A%2F%2Fgolive.nemtudo.me%2F'
const DISCORD_AUTHORIZE =
  'https://discord.com/oauth2/authorize?client_id=1&redirect_uri=https%3A%2F%2Fapigolive.nemtudo.me%2Fauth%2Foauth%2Fdiscord%2Fcallback&response_type=code&scope=identify'

/** Caminho do log do main para o `userData` isolado do E2E. */
function chatLogPath(ctx: E2eContext): string {
  return join(ctx.userDataDir, 'logs', 'kolnd-hub.log')
}

/** Lê o log a partir do offset informado e devolve o novo offset (best-effort). */
function readChatLogSince(ctx: E2eContext, offset: number): { text: string; offset: number } {
  try {
    const content = readFileSync(chatLogPath(ctx), 'utf8')
    return { text: content.slice(offset), offset: content.length }
  } catch {
    return { text: '', offset }
  }
}

/** Espera o guest do Chat terminar de carregar e devolve id/URL (ou null). */
async function waitForChatGuest(
  electronApp: ElectronApplication,
  options: {
    kind?: 'golive' | 'whatsapp'
    excludeId?: number
    timeoutMs?: number
  } = {}
): Promise<{ id: number; url: string } | null> {
  const host =
    options.kind === 'whatsapp' ? 'https://web.whatsapp.com' : 'https://golive.nemtudo.me'
  const deadline = Date.now() + (options.timeoutMs ?? 45_000)
  while (Date.now() < deadline) {
    const guest = await electronApp.evaluate(
      ({ webContents }, args) => {
        const [excludeId, expectedHost] = args as [number, string]
        const found = webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getType() === 'webview' &&
              wc.id !== excludeId &&
              !wc.isDestroyed() &&
              !wc.isLoading() &&
              wc.getURL().startsWith(expectedHost)
          )
        return found ? { id: found.id, url: found.getURL() } : null
      },
      [options.excludeId ?? -1, host] as [number, string]
    )
    if (guest) return guest
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

/** Espera uma linha aparecer no log do main a partir do offset (best-effort). */
async function waitForChatLog(
  ctx: E2eContext,
  offset: number,
  needle: string,
  timeoutMs = 10_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let text = ''
  while (Date.now() < deadline) {
    text = readChatLogSince(ctx, offset).text
    if (text.includes(needle)) return text
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return text
}

/**
 * Chat: o Go Live roda DENTRO do Hub em um `<webview>` de sessão própria.
 *
 * Matriz por comportamento (todos no Electron real, `userData` isolado e stubs
 * no PATH; o site depende de rede e cada teste fecha o app no `finally`):
 * 1. persistência entre abas (mesmo WebContents, scroll e segurança do guest);
 * 2. links externos (`window.open`, `target=_blank` e link simples);
 * 3. popup interno/OAuth navega o guest, externo abre no navegador, perigoso bloqueia;
 * 4. segundo plano (aba inativa, janela oculta/minimizada, timers e sem bleed);
 * 5. offline com emulação de rede, tela de erro e recuperação por Tentar novamente;
 * 6. crash do guest (`forcefullyCrashRenderer`) e Reiniciar Chat;
 * 7. tela cheia HTML (entrar, sair por `exitFullscreen` e por Esc);
 * 8. confirmação de ações destrutivas (Recarregar/Início/Voltar/Avançar);
 * 9. seletor de compartilhamento de tela (listar, cancelar e escolher);
 * 10. menu de contexto e ações de link;
 * 11. badge de não lidas (aparece, limpa e volta a zero);
 * 12. download com confirmação, caminho escolhido e cancelamento sem gravar;
 * 13. avançar/voltar acompanhando o histórico SPA;
 * 14. zoom, mudo, copiar link e título do cabeçalho;
 * 15. última sala restaurada após relançar (sem query/hash no config.json);
 * 16. limpar sessão (só a partição do Chat) e recriação do guest.
 *
 * Tolerância de 45 s no carregamento real; timeout global do Playwright em 90 s.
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
    // T1: o guest tem nome acessível explícito, sem `role="application"`.
    await expect(webview).toHaveAttribute('title', 'Chat do Go Live')
    await expect(webview).toHaveAttribute('aria-label', 'Chat do Go Live')

    // 2) Main confirma um WebContents do tipo `webview` com o host do site,
    //    esperando o carregamento terminar (rede real, até 45 s).
    const guestReady = await electronApp.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        const guest = webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
          )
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
      const guest = webContents
        .getAllWebContents()
        .find(
          (wc) => wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
        )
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
    //    A ocultação é opacidade ~0 + pointer-events-none + inert — nunca
    //    visibility/display:none, que poderiam marcar a página do site como
    //    oculta e congelar áudio/timers.
    await nav('Ferramentas').click()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'true')
    const hiddenStyles = await chatRoot.evaluate((el) => {
      const cs = getComputedStyle(el)
      return {
        visibility: cs.visibility,
        opacity: Number(cs.opacity),
        pointerEvents: cs.pointerEvents,
        inert: (el as HTMLElement & { inert: boolean }).inert
      }
    })
    expect(hiddenStyles.visibility).toBe('visible')
    expect(hiddenStyles.opacity).toBeLessThan(0.01)
    expect(hiddenStyles.pointerEvents).toBe('none')
    expect(hiddenStyles.inert).toBe(true)

    const away = await electronApp.evaluate(({ webContents }, guestId) => {
      const guests = webContents
        .getAllWebContents()
        .filter(
          (wc) => wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
        )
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
        const guest = webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
          )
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

test('chat: interno/OAuth navegam o guest, externo abre no navegador e perigoso é bloqueado', async () => {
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
    // Stub de `shell.openExternal`: nenhum navegador real abre e o console
    // registra para cada caso se o externo seria encaminhado.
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
        const guest = webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
          )
        if (guest && !guest.isLoading()) return true
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return false
    })
    expect(guestReady).toBe(true)

    const cases = [
      { name: 'site-interno', url: `${CHAT_URL}/rooms` },
      { name: 'oauth-apigolive', url: OAUTH_START },
      { name: 'oauth-discord', url: DISCORD_AUTHORIZE },
      { name: 'externo', url: EXTERNAL_URL },
      { name: 'javascript', url: 'javascript:alert(1)' },
      { name: 'data', url: 'data:text/html,<h1>kolnd</h1>' }
    ] as const

    let logOffset = readChatLogSince(ctx, 0).offset
    const inventory: Array<{
      caso: string
      url: string
      openExternal: string[]
      janelasAntes: number[]
      janelasDepois: number[]
      guestUrl: string | null
      popupBloqueado: boolean
    }> = []

    for (const entry of cases) {
      // Cada caso começa da página inicial do site: se o caso anterior tiver
      // navegado o guest, volta para a base antes de disparar o próximo.
      await electronApp.evaluate(async ({ webContents }, baseUrl) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
        if (!guest) return false
        if (guest.getURL() !== baseUrl) {
          await guest.loadURL(baseUrl).catch(() => undefined)
        }
        const deadline = Date.now() + 45_000
        while (guest.isLoading() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return true
      }, CHAT_URL)

      const result = await electronApp.evaluate(async ({ webContents }, url) => {
        const store = globalThis as unknown as { __kolndE2eOpened?: string[] }
        store.__kolndE2eOpened = []
        const all = webContents.getAllWebContents()
        const guest = all.find((wc) => wc.getType() === 'webview')
        if (!guest) return { error: 'guest ausente' }
        const windowsBefore = all.filter((wc) => wc.getType() === 'window').map((wc) => wc.id)

        await guest.executeJavaScript(
          `window.open(${JSON.stringify(url)}, '_blank') === null ? 'null' : 'window'`
        )

        await new Promise((resolve) => setTimeout(resolve, 1000))
        const after = webContents.getAllWebContents()
        return {
          opened: [...(store.__kolndE2eOpened ?? [])],
          windowsBefore,
          windowsAfter: after.filter((wc) => wc.getType() === 'window').map((wc) => wc.id),
          guestUrl: guest.isDestroyed() ? null : guest.getURL()
        }
      }, entry.url)

      expect(result, entry.name).not.toHaveProperty('error')
      const typed = result as {
        opened: string[]
        windowsBefore: number[]
        windowsAfter: number[]
        guestUrl: string | null
      }

      const log = readChatLogSince(ctx, logOffset)
      logOffset = log.offset
      const popupBloqueado = log.text.split('\n').some((line) => line.includes('popup bloqueado'))

      const guestUrl = typed.guestUrl ?? ''
      const guest = guestUrl ? new URL(guestUrl) : null

      // Prova o caminho de cada caso: interno/OAuth navega o próprio guest,
      // externo só chama `shell.openExternal` e perigoso é bloqueado.
      if (entry.name === 'site-interno') {
        expect(typed.opened, entry.name).toEqual([])
        expect(guest?.hostname, entry.name).toBe('golive.nemtudo.me')
        expect(guest?.pathname, entry.name).toBe('/groups/rooms')
        expect(popupBloqueado, entry.name).toBe(false)
      } else if (entry.name === 'oauth-apigolive') {
        // O start da API redireciona para o Discord; ambos são hosts de login.
        expect(typed.opened, entry.name).toEqual([])
        expect(CHAT_NAVIGATION_HOSTS, entry.name).toContain(guest?.hostname)
        expect(guestUrl, entry.name).not.toBe(CHAT_URL)
      } else if (entry.name === 'oauth-discord') {
        expect(typed.opened, entry.name).toEqual([])
        expect(guest?.hostname, entry.name).toBe('discord.com')
        expect(guest?.pathname, entry.name).toBe('/oauth2/authorize')
      } else if (entry.name === 'externo') {
        expect(typed.opened, entry.name).toEqual([EXTERNAL_URL])
        expect(guest?.hostname, entry.name).toBe('golive.nemtudo.me')
        expect(guest?.pathname, entry.name).toBe('/groups')
      } else {
        // `javascript:` e `data:` não abrem, não navegam e deixam o guest intacto.
        expect(typed.opened, entry.name).toEqual([])
        expect(guest?.hostname, entry.name).toBe('golive.nemtudo.me')
        expect(guest?.pathname, entry.name).toBe('/groups')
        expect(popupBloqueado, entry.name).toBe(true)
      }

      inventory.push({
        caso: entry.name,
        url: entry.url,
        openExternal: typed.opened,
        janelasAntes: typed.windowsBefore,
        janelasDepois: typed.windowsAfter,
        // Só host + path: o redirect do OAuth carrega `state` (token) na query.
        guestUrl: guest ? `${guest.origin}${guest.pathname}` : null,
        popupBloqueado
      })

      // Invariante que vale antes e depois da mudança: nenhum popup/janela
      // nova é criada no Hub, seja qual for a decisão.
      expect(typed.windowsAfter, entry.name).toEqual(typed.windowsBefore)
    }

    // Inventário visível na saída do Playwright: URL, openExternal, janelas,
    // URL final do guest e se o main registrou "popup bloqueado".
    console.log('[chat-e2e-inventario]', JSON.stringify(inventory, null, 2))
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

test('chat: guest inativo continua visível para o site e com timers rodando', async () => {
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

    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()

    const guestReady = await electronApp.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        const guest = webContents
          .getAllWebContents()
          .find(
            (wc) =>
              wc.getType() === 'webview' && wc.getURL().startsWith('https://golive.nemtudo.me')
          )
        if (guest && !guest.isLoading()) return true
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return false
    })
    expect(guestReady).toBe(true)

    // Guarda o id: todas as leituras seguintes precisam ser no MESMO guest.
    const guestId = await electronApp.evaluate(({ webContents }) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
      return guest ? guest.id : -1
    })
    expect(guestId).toBeGreaterThan(0)
    const webview = window.getByTestId('chat-webview')

    // Sanidade: com o Chat ativo a página do site enxerga o documento visível.
    const activeVisibility = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      return guest ? ((await guest.executeJavaScript('document.visibilityState')) as string) : null
    }, guestId)
    expect(activeVisibility).toBe('visible')

    // Marca o scroll no container rolável real do site. O atributo marca a
    // MESMA instância: se o guest fosse recriado, o marcador sumiria.
    const before = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return null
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
        target.style.overflowAnchor = 'none'
        target.scrollTop = 300
        return target.scrollTop
      })()`)) as number
      return { id: guest.id, url: guest.getURL(), scrollTop }
    }, guestId)
    expect(before).not.toBeNull()
    expect(before!.scrollTop).toBeGreaterThan(0)

    // T3: o main aplicou `backgroundThrottling: false` sem relaxar nenhuma
    // flag de segurança do guest (preload removido, sandbox/isolamento).
    const prefs = await electronApp.evaluate(({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      const p = guest?.getLastWebPreferences()
      if (!guest || !p) return null
      return {
        backgroundThrottling: guest.getBackgroundThrottling(),
        sandbox: p.sandbox,
        contextIsolation: p.contextIsolation,
        nodeIntegration: p.nodeIntegration,
        webviewTag: p.webviewTag,
        nodeIntegrationInSubFrames: p.nodeIntegrationInSubFrames,
        allowRunningInsecureContent: p.allowRunningInsecureContent,
        preload: p.preload ?? null
      }
    }, guestId)
    expect(prefs).not.toBeNull()
    expect(prefs).toMatchObject({
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      nodeIntegrationInSubFrames: false,
      allowRunningInsecureContent: false,
      preload: null
    })

    // Com o Chat inativo, mede o que o site vê: Page Visibility e um timer de
    // 100 ms durante ~650 ms. Também registra a técnica de ocultação no Hub
    // (T1: `visibility: hidden`; T2: opacidade ~0 + inert).
    await nav('Ferramentas').click()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'true')

    // Scroll preservado já com a aba inativa (antes de mexer na janela).
    const inactiveScroll = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return null
      return (await guest.executeJavaScript(`(() => {
        const el = document.querySelector('[data-kolnd-e2e-scroller="1"]')
        return el ? el.scrollTop : -1
      })()`)) as number
    }, guestId)
    expect(inactiveScroll).toBe(before!.scrollTop)

    const hiddenStyles = await chatRoot.evaluate((el) => {
      const cs = getComputedStyle(el)
      return {
        visibility: cs.visibility,
        opacity: Number(cs.opacity),
        pointerEvents: cs.pointerEvents,
        inert: (el as HTMLElement & { inert: boolean }).inert
      }
    })

    // O guest continua com tamanho real (não é 0×0) enquanto a aba está oculta.
    const inactiveBox = await webview.boundingBox()
    expect(inactiveBox).not.toBeNull()
    expect(inactiveBox!.width).toBeGreaterThan(0)
    expect(inactiveBox!.height).toBeGreaterThan(0)

    const runTimer = async (id: number): Promise<number | null> =>
      electronApp.evaluate(async ({ webContents }, guestId) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === guestId)
        if (!guest || guest.isDestroyed()) return null
        await guest.executeJavaScript(`(() => {
          if (window.__kolndE2eTickTimer) clearInterval(window.__kolndE2eTickTimer)
          window.__kolndE2eTicks = 0
          window.__kolndE2eTickTimer = setInterval(() => { window.__kolndE2eTicks += 1 }, 100)
          return true
        })()`)
        await new Promise((resolve) => setTimeout(resolve, 650))
        const ticks = (await guest.executeJavaScript('window.__kolndE2eTicks')) as number
        await guest.executeJavaScript('clearInterval(window.__kolndE2eTickTimer)')
        return ticks
      }, id)

    const idleVisibility = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      return guest ? ((await guest.executeJavaScript('document.visibilityState')) as string) : null
    }, guestId)
    const idleTicks = await runTimer(guestId)

    // Nenhum pixel do guest na área central da página visível: o clique cai
    // no conteúdo da aba ativa, não no webview escondido.
    const hit = await window.evaluate(() => {
      const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
      return {
        tag: el?.tagName ?? null,
        inChat: el ? el.closest('[data-testid="chat-root"]') !== null : false
      }
    })

    // Tab percorre a aba ativa e não entra no webview inativo (`inert`).
    const focusTrail: string[] = []
    for (let i = 0; i < 12; i += 1) {
      await window.keyboard.press('Tab')
      focusTrail.push(
        await window.evaluate(() => {
          const el = document.activeElement as HTMLElement | null
          if (!el) return 'none'
          const inChat = el.closest('[data-testid="chat-root"]') !== null
          return `${el.tagName}${inChat ? ':chat' : ''}`
        })
      )
    }

    // Janela oculta para a bandeja e minimizada: o timer do guest continua
    // avançando (`backgroundThrottling: false`). A Page Visibility fica
    // `hidden` nesses estados — limitação do Chromium, registrada no log.
    const withWindowState = async (
      action: 'hide' | 'minimize'
    ): Promise<{ visibilityState: string | null; ticks: number | null } | null> =>
      electronApp.evaluate(
        async ({ webContents, BrowserWindow }, args) => {
          const [guestId, action] = args as [number, 'hide' | 'minimize']
          const guest = webContents.getAllWebContents().find((wc) => wc.id === guestId)
          const win = BrowserWindow.getAllWindows()[0]
          if (!guest || guest.isDestroyed() || !win) return null
          if (action === 'hide') {
            win.hide()
          } else {
            win.show()
            win.minimize()
          }
          await new Promise((resolve) => setTimeout(resolve, 500))
          const visibilityState = (await guest.executeJavaScript(
            'document.visibilityState'
          )) as string
          await guest.executeJavaScript(`(() => {
            if (window.__kolndE2eTickTimer) clearInterval(window.__kolndE2eTickTimer)
            window.__kolndE2eTicks = 0
            window.__kolndE2eTickTimer = setInterval(() => { window.__kolndE2eTicks += 1 }, 100)
            return true
          })()`)
          await new Promise((resolve) => setTimeout(resolve, 650))
          const ticks = (await guest.executeJavaScript('window.__kolndE2eTicks')) as number
          await guest.executeJavaScript('clearInterval(window.__kolndE2eTickTimer)')
          win.restore()
          win.show()
          win.focus()
          await new Promise((resolve) => setTimeout(resolve, 300))
          return { visibilityState, ticks }
        },
        [guestId, action] as [number, 'hide' | 'minimize']
      )

    const hiddenWindow = await withWindowState('hide')
    const minimizedWindow = await withWindowState('minimize')

    console.log(
      '[chat-e2e-segundo-plano]',
      JSON.stringify({
        fase: 'aba inativa (T2: opacidade / T3: backgroundThrottling)',
        hub: hiddenStyles,
        idleVisibility,
        idleTicks,
        hit,
        focusTrail,
        prefs,
        hiddenWindow,
        minimizedWindow
      })
    )
    expect(idleTicks).not.toBeNull()
    // T1 registrou o estado antigo (`visibility: hidden`, opacidade 1, sem
    // inert). Nesta versão do Electron 28 a ocultação por CSS não chegou a
    // alterar a Page Visibility do guest; a T2 troca a técnica para opacidade
    // quase zero + inert e mantém as garantias abaixo como regressão.
    expect(hiddenStyles.visibility).toBe('visible')
    expect(hiddenStyles.opacity).toBeLessThan(0.01)
    expect(hiddenStyles.pointerEvents).toBe('none')
    expect(hiddenStyles.inert).toBe(true)
    expect(idleVisibility).toBe('visible')
    expect(idleTicks).toBeGreaterThan(1)
    expect(hit.inChat).toBe(false)
    expect(hit.tag).not.toBe('WEBVIEW')
    expect(focusTrail.some((entry) => entry.includes(':chat') || entry.startsWith('WEBVIEW'))).toBe(
      false
    )

    expect(hiddenWindow).not.toBeNull()
    expect(hiddenWindow!.visibilityState).toBe('hidden')
    expect(hiddenWindow!.ticks).toBeGreaterThan(1)
    expect(minimizedWindow).not.toBeNull()
    expect(minimizedWindow!.visibilityState).toBe('hidden')
    expect(minimizedWindow!.ticks).toBeGreaterThan(1)

    // Voltar ao Chat: MESMO WebContents, scroll preservado, tamanho real e
    // inert desligado (a página volta a receber mouse/teclado).
    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'false')
    // T3: ao voltar pelo menu, o foco vai ao cabeçalho (nunca ao guest).
    await expect(window.getByRole('heading', { name: 'Chat', exact: true })).toBeFocused()
    const activeInert = await chatRoot.evaluate(
      (el) => (el as HTMLElement & { inert: boolean }).inert
    )
    expect(activeInert).toBe(false)

    const activeBox = await webview.boundingBox()
    expect(activeBox).not.toBeNull()
    expect(activeBox!.width).toBeGreaterThan(0)
    expect(activeBox!.height).toBeGreaterThan(0)

    const after = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return null
      const scrollTop = (await guest.executeJavaScript(`(() => {
        const el = document.querySelector('[data-kolnd-e2e-scroller="1"]')
        return el ? el.scrollTop : -1
      })()`)) as number
      return { id: guest.id, url: guest.getURL(), scrollTop }
    }, guestId)
    expect(after).not.toBeNull()
    expect(after!.id).toBe(before!.id)
    // O minimize/restore da janela pode fazer o próprio site reclampar o
    // scroll (o viewport do SO muda); a preservação exata na troca de aba é
    // provada acima e no teste de persistência. Aqui basta não zerar.
    expect(after!.scrollTop).toBeGreaterThan(0)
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

test('chat: offline avisa, falha sem loop e recupera com Tentar novamente', async () => {
  const ctx = loadContext()

  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })

  let guestId = -1

  try {
    // Stub de `shell.openExternal` para provar o botão "Abrir no navegador".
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

    // T2: o overlay de carregamento tem role="status". Observa o DOM antes da
    // primeira visita, quando o Chat monta já em `loading`.
    await window.evaluate(() => {
      const store = window as unknown as {
        __kolndLoadingRole?: string
        __kolndLoadingObserver?: MutationObserver
      }
      const read = (): string | null =>
        document.querySelector('[data-testid="chat-loading"]')?.getAttribute('role') ?? null
      const immediate = read()
      if (immediate) {
        store.__kolndLoadingRole = immediate
        return
      }
      const observer = new MutationObserver(() => {
        const role = read()
        if (!role) return
        store.__kolndLoadingRole = role
        observer.disconnect()
      })
      store.__kolndLoadingObserver = observer
      observer.observe(document.body, { childList: true, subtree: true })
    })

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    await expect
      .poll(() =>
        window.evaluate(() => {
          const store = window as unknown as { __kolndLoadingRole?: string }
          return store.__kolndLoadingRole ?? null
        })
      )
      .toBe('status')

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    guestId = loaded!.id

    // O site registra service worker e cache: sem limpá-los o reload "offline"
    // continuaria servindo a página do cache e o teste não provaria a falha.
    // O userData é isolado do E2E; limpar aqui não toca no app real.
    await electronApp.evaluate(
      async ({ webContents, session }, args) => {
        const [id, partition] = args as [number, string]
        const chatSession = session.fromPartition(partition)
        await chatSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
        await chatSession.clearCache()
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest) return
        // Desregistra na página também: o cache do service worker sobrevive ao
        // clearStorageData em alguns casos e mascararia a falha de rede.
        await guest.executeJavaScript(`(async () => {
          const regs = await navigator.serviceWorker.getRegistrations()
          await Promise.all(regs.map((registration) => registration.unregister()))
          const keys = await caches.keys()
          await Promise.all(keys.map((key) => caches.delete(key)))
        })()`)
      },
      [guestId, CHAT_PARTITION] as [number, string]
    )

    // Emulação offline: a API de sessão do Electron 28 é um no-op conhecido
    // (electron#21250). Em vez de depender dela, desligamos o cache do guest e
    // usamos Network.emulateNetworkConditions no próprio target (mesmo efeito
    // do DevTools "Offline"). Só o guest é afetado; o `finally` desanexa o
    // debugger e restaura a rede.
    const offlineEnabled = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return false
      try {
        guest.debugger.attach('1.3')
        await guest.debugger.sendCommand('Network.enable')
        await guest.debugger.sendCommand('Network.setCacheDisabled', { cacheDisabled: true })
        await guest.debugger.sendCommand('Network.emulateNetworkConditions', {
          offline: true,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1
        })
        return true
      } catch {
        if (guest.debugger.isAttached()) guest.debugger.detach()
        return false
      }
    }, guestId)
    expect(offlineEnabled).toBe(true)

    // O aviso do Hub é alimentado pelos eventos do próprio renderer (a
    // emulação acima atinge o guest, não a janela principal).
    await window.evaluate(() => window.dispatchEvent(new Event('offline')))
    const offlineBanner = window.getByTestId('chat-offline')
    await expect(offlineBanner).toBeVisible()
    await expect(offlineBanner).toHaveAttribute('role', 'status')

    await window.getByRole('button', { name: 'Recarregar' }).click()

    const error = window.getByTestId('chat-error')
    await expect(error).toBeVisible({ timeout: 30_000 })
    await expect(error).toHaveAttribute('role', 'alert')
    await expect(window.getByTestId('chat-retry')).toBeVisible()
    // O foco vai para a ação de recuperação quando o erro aparece.
    await expect(window.getByTestId('chat-retry')).toBeFocused()
    await expect(error).toContainText('Não foi possível abrir o Chat')
    await expect(error).toContainText('sem conexão')

    // Sem loop: a tela de erro continua visível depois do intervalo de retry.
    await window.waitForTimeout(2_000)
    await expect(error).toBeVisible()

    // T5: o botão secundário abre exatamente a URL fixa (stub do main).
    await window.getByTestId('chat-open-browser').click()
    await expect
      .poll(() =>
        electronApp.evaluate(() => {
          const store = globalThis as unknown as { __kolndE2eOpened?: string[] }
          return store.__kolndE2eOpened ?? []
        })
      )
      .toEqual([CHAT_URL])

    // Rede de volta: o erro NÃO recarrega sozinho; o usuário decide.
    await electronApp.evaluate(({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (guest && guest.debugger.isAttached()) guest.debugger.detach()
    }, guestId)
    await window.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(offlineBanner).toBeHidden()
    await expect(error).toBeVisible()

    await window.getByTestId('chat-retry').click()
    await expect(error).toBeHidden({ timeout: 45_000 })

    const recovered = await waitForChatGuest(electronApp)
    expect(recovered).not.toBeNull()
    expect(recovered!.id).toBe(loaded!.id)
    expect(new URL(recovered!.url).hostname).toBe('golive.nemtudo.me')
  } finally {
    await electronApp
      .evaluate(({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (guest && !guest.isDestroyed() && guest.debugger.isAttached()) {
          guest.debugger.detach()
        }
      }, guestId)
      .catch(() => undefined)
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})

test('chat: tela cheia HTML ocupa a janela e sai com exitFullscreen e Esc do main', async () => {
  const ctx = loadContext()

  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })

  let guestId = -1

  try {
    const window = await electronApp.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })
    const chatRoot = window.getByTestId('chat-root')
    const webview = window.getByTestId('chat-webview')
    const chatHeading = window.getByRole('heading', { name: 'Chat', exact: true })

    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    guestId = loaded!.id

    // O guest é a mesma instância do início ao fim: nada de recriar o webview
    // ao entrar/sair da tela cheia. O marcador some se a página recarregar.
    await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return
      await guest.executeJavaScript(
        `document.documentElement.setAttribute('data-kolnd-e2e-fullscreen', '1')`
      )
    }, guestId)

    const isFullScreen = (): Promise<boolean> =>
      electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        return win ? win.isFullScreen() : false
      })

    const guestHasFullscreenElement = (): Promise<boolean | null> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        return (await guest.executeJavaScript('document.fullscreenElement !== null')) as boolean
      }, guestId)

    const requestGuestFullscreen = (): Promise<boolean> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return false
        return (await guest.executeJavaScript(
          'document.documentElement.requestFullscreen().then(() => true).catch(() => false)',
          true
        )) as boolean
      }, guestId)

    const exitGuestFullscreen = (): Promise<boolean> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return false
        return (await guest.executeJavaScript(
          'document.exitFullscreen().then(() => true).catch(() => false)',
          true
        )) as boolean
      }, guestId)

    const boxesMatch = async (
      expected: { width: number; height: number } | null
    ): Promise<boolean> => {
      const box = await webview.boundingBox()
      if (!box || !expected) return false
      return (
        Math.abs(box.width - expected.width) <= 2 && Math.abs(box.height - expected.height) <= 2
      )
    }

    expect(await isFullScreen()).toBe(false)
    const normalBox = await webview.boundingBox()
    expect(normalBox).not.toBeNull()
    const normalViewport = await window.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight
    }))
    // Fora do fullscreen o guest divide a janela com a moldura do Hub.
    expect(normalBox!.height).toBeLessThan(normalViewport.height)

    // 1) Entrar pelo guest (gesto do usuário): a janela vai para fullscreen,
    //    o cabeçalho do Hub some e o webview cobre a viewport inteira.
    expect(await requestGuestFullscreen()).toBe(true)
    await expect.poll(isFullScreen, { timeout: 20_000 }).toBe(true)
    await expect(chatHeading).toBeHidden()
    await expect.poll(guestHasFullscreenElement, { timeout: 20_000 }).toBe(true)
    await expect
      .poll(
        async () => {
          const box = await webview.boundingBox()
          if (!box) return false
          const viewport = await window.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight
          }))
          return (
            Math.abs(box.width - viewport.width) <= 2 && Math.abs(box.height - viewport.height) <= 2
          )
        },
        { timeout: 20_000 }
      )
      .toBe(true)

    // 2) `document.exitFullscreen()` no guest restaura a janela, o cabeçalho e
    //    o bounding box original — sem recriar o guest.
    expect(await exitGuestFullscreen()).toBe(true)
    await expect.poll(isFullScreen, { timeout: 20_000 }).toBe(false)
    await expect(chatHeading).toBeVisible()
    await expect.poll(() => boxesMatch(normalBox), { timeout: 20_000 }).toBe(true)

    // 3) Esc com o foco no guest: o main intercepta o keydown em
    //    `before-input-event`, sai do fullscreen HTML e devolve a janela.
    expect(await requestGuestFullscreen()).toBe(true)
    await expect.poll(isFullScreen, { timeout: 20_000 }).toBe(true)
    await expect(chatHeading).toBeHidden()
    await expect.poll(guestHasFullscreenElement, { timeout: 20_000 }).toBe(true)
    const sentEscape = await electronApp.evaluate(({ BrowserWindow, webContents }, id) => {
      const win = BrowserWindow.getAllWindows()[0]
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!win || !guest || guest.isDestroyed()) return false
      win.focus()
      guest.focus()
      guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
      return true
    }, guestId)
    expect(sentEscape).toBe(true)
    await expect.poll(isFullScreen, { timeout: 20_000 }).toBe(false)
    await expect(chatHeading).toBeVisible()
    await expect.poll(guestHasFullscreenElement, { timeout: 20_000 }).toBe(false)
    await expect.poll(() => boxesMatch(normalBox), { timeout: 20_000 }).toBe(true)

    const after = await electronApp.evaluate(async ({ webContents }, id) => {
      const all = webContents.getAllWebContents()
      const guest = all.find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return null
      const marker = (await guest.executeJavaScript(
        `document.documentElement.getAttribute('data-kolnd-e2e-fullscreen')`
      )) as string | null
      return {
        id: guest.id,
        url: guest.getURL(),
        marker,
        guestCount: all.filter((wc) => wc.getType() === 'webview' && !wc.isDestroyed()).length,
        windowCount: all.filter((wc) => wc.getType() === 'window' && !wc.isDestroyed()).length
      }
    }, guestId)
    expect(after).not.toBeNull()
    expect(after!.id).toBe(guestId)
    expect(after!.marker).toBe('1')
    expect(after!.guestCount).toBe(1)
    expect(after!.windowCount).toBe(1)
    expect(new URL(after!.url).hostname).toBe('golive.nemtudo.me')
    await expect(chatRoot).toHaveAttribute('aria-hidden', 'false')
  } finally {
    // Nunca deixa a janela do teste presa em fullscreen, mesmo em falha.
    await electronApp
      .evaluate(async ({ BrowserWindow, webContents }, id) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win?.isFullScreen()) win.setFullScreen(false)
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (guest && !guest.isDestroyed()) {
          await guest.executeJavaScript(
            `document.fullscreenElement && document.exitFullscreen
              ? document.exitFullscreen().catch(() => undefined)
              : undefined`
          )
        }
      }, guestId)
      .catch(() => undefined)
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})

test('chat: ações destrutivas confirmam sala, cancelam e executam reload/início', async () => {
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

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const guestId = loaded!.id

    /** Roda JS no guest do Chat (mesmo WebContents até uma recriação real). */
    const guestEval = <T>(script: string): Promise<T | null> =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, js] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return null
          try {
            return (await guest.executeJavaScript(js)) as unknown
          } catch {
            return null
          }
        },
        [guestId, script] as [number, string]
      ) as Promise<T | null>

    const guestPath = async (): Promise<string | null> => {
      const url = await guestEval<string>('window.location.href')
      if (!url) return null
      try {
        return new URL(url).pathname
      } catch {
        return null
      }
    }

    /**
     * Simula uma sala no guest (a SPA aceita pushState sem recarregar).
     *
     * O router do site pode "corrigir" uma rota desconhecida de volta para
     * `/groups` via History API enquanto o modal está aberto. Para o teste
     * provar só o comportamento do Hub, congelamos `pushState`/`replaceState`
     * depois da nossa escrita; o `loadURL` do Hub (Início) não passa por eles.
     * Depois de um reload real o documento novo não tem o patch.
     */
    const pushRoom = (): Promise<boolean | null> =>
      guestEval<boolean>(
        `(() => {
          if (!window.__kolndE2ePushState) {
            window.__kolndE2ePushState = history.pushState.bind(history)
            window.__kolndE2eReplaceState = history.replaceState.bind(history)
            window.__kolndE2eFreezeRoom = false
            history.pushState = function (state, title, url) {
              if (window.__kolndE2eFreezeRoom) return
              return window.__kolndE2ePushState(state, title, url)
            }
            history.replaceState = function (state, title, url) {
              if (window.__kolndE2eFreezeRoom) return
              return window.__kolndE2eReplaceState(state, title, url)
            }
          }
          window.__kolndE2eFreezeRoom = false
          window.__kolndE2ePushState({}, '', '/rooms/kolnd-e2e')
          window.__kolndE2eFreezeRoom = true
          window.__kolndReloadMarker = 1
          return true
        })()`
      )

    const markerGone = (): Promise<boolean | null> =>
      guestEval<boolean>('(window.__kolndReloadMarker ?? null) === null')

    // 1) Em /rooms/<id>: Recarregar abre o modal do Hub sem tocar no guest.
    expect(await pushRoom()).toBe(true)
    await expect.poll(guestPath).toBe('/rooms/kolnd-e2e')

    const reloadButton = window.getByRole('button', { name: 'Recarregar', exact: true })
    const homeButton = window.getByRole('button', { name: 'Início', exact: true })
    const dialog = window.getByTestId('chat-exit-confirm')
    const cancelButton = window.getByTestId('chat-exit-cancel')
    const confirmButton = window.getByTestId('chat-exit-confirm-action')

    await reloadButton.click()
    await expect(dialog).toBeVisible()
    // T5: nome/descrição vinculados ao diálogo e checkbox com label associado.
    const dialogRole = window.getByRole('dialog')
    await expect(dialogRole).toHaveAttribute('aria-labelledby', /.+/)
    await expect(dialogRole).toHaveAttribute('aria-describedby', 'chat-exit-description')
    await expect(
      window.getByRole('checkbox', { name: /Não perguntar nesta sessão/ })
    ).not.toBeChecked()
    // Foco inicial na ação segura, como nos demais modais destrutivos.
    await expect(cancelButton).toBeFocused()
    expect(await guestPath()).toBe('/rooms/kolnd-e2e')
    expect(await guestEval<number>('window.__kolndReloadMarker')).toBe(1)

    // Esc fecha e devolve o foco ao botão de origem, sem recarregar.
    await window.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(reloadButton).toBeFocused()
    expect(await guestPath()).toBe('/rooms/kolnd-e2e')
    expect(await guestEval<number>('window.__kolndReloadMarker')).toBe(1)

    // 2) Cancelar não altera URL, marcador nem o WebContents do guest.
    await reloadButton.click()
    await expect(dialog).toBeVisible()
    await cancelButton.click()
    await expect(dialog).toBeHidden()
    await expect(reloadButton).toBeFocused()
    expect(await guestPath()).toBe('/rooms/kolnd-e2e')
    const sameGuest = await electronApp.evaluate(({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      return (
        guest !== undefined && !guest.isDestroyed() && guest.getURL().includes('/rooms/kolnd-e2e')
      )
    }, guestId)
    expect(sameGuest).toBe(true)
    expect(await guestEval<number>('window.__kolndReloadMarker')).toBe(1)

    // 3) Confirmar executa o reload real: o documento novo perde o marcador.
    await reloadButton.click()
    await expect(dialog).toBeVisible()
    await confirmButton.click()
    await expect(dialog).toBeHidden()
    await expect.poll(markerGone, { timeout: 45_000 }).toBe(true)

    // 4) Início também confirma e, ao confirmar, leva o guest a /groups.
    const reloaded = await waitForChatGuest(electronApp, { timeoutMs: 45_000 })
    expect(reloaded).not.toBeNull()
    expect(reloaded!.id).toBe(guestId)
    expect(await pushRoom()).toBe(true)
    await expect.poll(guestPath).toBe('/rooms/kolnd-e2e')

    await homeButton.click()
    await expect(dialog).toBeVisible()
    await expect(cancelButton).toBeFocused()
    await confirmButton.click()
    await expect(dialog).toBeHidden()
    await expect.poll(guestPath, { timeout: 45_000 }).toBe('/groups')

    // 5) Em /groups não há sala: Recarregar não pede confirmação.
    await waitForChatGuest(electronApp, { timeoutMs: 45_000 })
    expect(await guestEval<boolean>(`(window.__kolndNoConfirmMarker = 1) === 1`)).toBe(true)
    await reloadButton.click()
    await expect(dialog).toBeHidden()
    await expect
      .poll(() => guestEval<boolean>('(window.__kolndNoConfirmMarker ?? null) === null'), {
        timeout: 45_000
      })
      .toBe(true)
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

test('chat: crash do guest mostra erro e Reiniciar Chat cria outro WebContents', async () => {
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

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const logOffset = readChatLogSince(ctx, 0).offset

    const crashed = await electronApp.evaluate(({ webContents }, guestId) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === guestId)
      if (!guest || guest.isDestroyed()) return false
      guest.forcefullyCrashRenderer()
      return true
    }, loaded!.id)
    expect(crashed).toBe(true)

    const error = window.getByTestId('chat-error')
    await expect(error).toBeVisible({ timeout: 30_000 })
    await expect(error).toContainText('O Chat parou de responder')
    await expect(window.getByTestId('chat-restart')).toBeVisible()
    await expect(window.getByTestId('chat-restart')).toHaveText('Reiniciar Chat')

    // T4: o main registra motivo/código, sem conteúdo da página.
    const log = await waitForChatLog(ctx, logOffset, 'processo do guest encerrado')
    expect(log).toMatch(/processo do guest encerrado \(motivo: [a-z-]+, código: -?\d+\)/)

    await window.getByTestId('chat-restart').click()
    await expect(error).toBeHidden()

    // Reiniciar recria o <webview>: id novo, carregando a mesma URL/sessão.
    const recreated = await waitForChatGuest(electronApp, { excludeId: loaded!.id })
    expect(recreated).not.toBeNull()
    expect(recreated!.id).not.toBe(loaded!.id)
    expect(new URL(recreated!.url).hostname).toBe('golive.nemtudo.me')

    const guestCount = await electronApp.evaluate(({ webContents }) => {
      return webContents
        .getAllWebContents()
        .filter((wc) => wc.getType() === 'webview' && !wc.isDestroyed()).length
    })
    expect(guestCount).toBe(1)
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

test('chat: seletor de tela lista fontes, cancela e compartilha a escolhida', async () => {
  const ctx = loadContext()

  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })

  let guestId = -1

  try {
    const window = await electronApp.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })
    const chatRoot = window.getByTestId('chat-root')

    await nav('Chat').click()
    await expect(chatRoot).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    guestId = loaded!.id

    // Seam opcional: se `desktopCapturer.getSources` for substituível no main,
    // registra as opções pedidas sem trocar as fontes reais (o fluxo de captura
    // continua funcionando). Se não for, o teste segue só com o comportamento.
    const capturerDescriptor = await electronApp.evaluate(({ desktopCapturer }) => {
      const descriptor = Object.getOwnPropertyDescriptor(desktopCapturer, 'getSources')
      return {
        writable: descriptor?.writable ?? null,
        configurable: descriptor?.configurable ?? null
      }
    })
    let canStubCapturer = false
    if (capturerDescriptor.writable === true || capturerDescriptor.configurable === true) {
      try {
        await electronApp.evaluate(({ desktopCapturer }) => {
          const store = globalThis as unknown as { __kolndCapturerOptions?: unknown[] }
          store.__kolndCapturerOptions = []
          const original = desktopCapturer.getSources.bind(desktopCapturer)
          Object.defineProperty(desktopCapturer, 'getSources', {
            configurable: true,
            writable: true,
            value: async (options: Parameters<typeof desktopCapturer.getSources>[0]) => {
              store.__kolndCapturerOptions?.push(options)
              return original(options)
            }
          })
        })
        canStubCapturer = true
      } catch {
        canStubCapturer = false
      }
    }

    /** Dispara getDisplayMedia no guest com gesto de usuário e guarda o resultado. */
    const triggerGetDisplayMedia = (): Promise<boolean> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return false
        await guest.executeJavaScript(
          `(() => {
              window.__kolndDisplayResult = null
              window.__kolndDisplayStream = null
              navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
                .then((stream) => {
                  window.__kolndDisplayStream = stream
                  const track = stream.getVideoTracks()[0]
                  const settings = track ? track.getSettings() : null
                  window.__kolndDisplayResult = {
                    ok: true,
                    tracks: stream.getTracks().map((item) => item.kind),
                    displaySurface:
                      settings && settings.displaySurface ? settings.displaySurface : null
                  }
                })
                .catch((error) => {
                  window.__kolndDisplayResult = {
                    ok: false,
                    name: error && error.name ? error.name : 'Error'
                  }
                })
              return true
            })()`,
          true
        )
        return true
      }, guestId)

    interface DisplayResult {
      ok: boolean
      tracks?: string[]
      displaySurface?: string | null
      name?: string
    }

    const readDisplayResult = (): Promise<DisplayResult | null> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        return (await guest.executeJavaScript(
          'window.__kolndDisplayResult'
        )) as DisplayResult | null
      }, guestId)

    const stopGuestCapture = (): Promise<boolean> =>
      electronApp.evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return false
        return (await guest.executeJavaScript(`(() => {
            const stream = window.__kolndDisplayStream
            if (stream) stream.getTracks().forEach((track) => track.stop())
            window.__kolndDisplayStream = null
            return true
          })()`)) as boolean
      }, guestId)

    const modal = window.getByTestId('chat-share-modal')
    const screenTiles = window.locator('[data-testid^="chat-share-source-screen:"]')
    const windowTiles = window.locator('[data-testid^="chat-share-source-window:"]')

    // 1) Cancelar: o modal lista telas reais, já com a primeira tela
    //    selecionada, e cancelar nega a captura (getDisplayMedia rejeita).
    expect(await triggerGetDisplayMedia()).toBe(true)
    await expect(modal).toBeVisible({ timeout: 30_000 })
    await expect(
      window.getByRole('heading', { name: 'Compartilhar tela', exact: true })
    ).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Telas', exact: true })).toBeVisible()
    expect(await screenTiles.count()).toBeGreaterThan(0)
    await expect(screenTiles.first()).toHaveAttribute('aria-checked', 'true')
    await expect(screenTiles.first()).toBeFocused()
    await expect(window.getByRole('dialog')).toHaveAttribute(
      'aria-describedby',
      'chat-share-description'
    )

    // T5: foco "roving" no radiogroup — só a fonte marcada entra no Tab; as
    // setas movem seleção e foco, e Enter/Espaço continuam selecionando.
    const screenTabIndexes = await screenTiles.evaluateAll((els) =>
      els.map((el) => el.getAttribute('tabindex'))
    )
    expect(screenTabIndexes[0]).toBe('0')
    expect(screenTabIndexes.slice(1).every((value) => value === '-1')).toBe(true)
    if ((await screenTiles.count()) > 1) {
      const firstLabel = await screenTiles.first().getAttribute('aria-label')
      await window.keyboard.press('ArrowRight')
      await expect(screenTiles.first()).toHaveAttribute('aria-checked', 'false')
      await expect(screenTiles.nth(1)).toHaveAttribute('aria-checked', 'true')
      await expect(screenTiles.nth(1)).toBeFocused()
      const focusedLabel = await window.evaluate(() =>
        document.activeElement?.getAttribute('aria-label')
      )
      expect(focusedLabel).not.toBe(firstLabel)
    }

    // Resposta inválida (pedido inexistente) não resolve o pedido pendente.
    const invalidResponse = await window.evaluate(async () => {
      const api = (
        window as unknown as {
          api: { respondChatDisplayRequest: (payload: unknown) => Promise<unknown> }
        }
      ).api
      return api.respondChatDisplayRequest({
        requestId: 'pedido-inexistente',
        sourceId: 'screen:0:0',
        audio: false
      })
    })
    expect(invalidResponse).toEqual({ ok: false })
    await expect(modal).toBeVisible()

    // Esc fecha, nega a captura e devolve o foco para fora do diálogo.
    await window.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect.poll(readDisplayResult, { timeout: 15_000 }).toMatchObject({ ok: false })
    expect(
      await window.evaluate(() => document.activeElement?.closest('[role="dialog"]') === null)
    ).toBe(true)

    // Cancelar pelo botão também nega a captura e fecha.
    expect(await triggerGetDisplayMedia()).toBe(true)
    await expect(modal).toBeVisible({ timeout: 30_000 })
    await window.getByTestId('chat-share-cancel').click()
    await expect(modal).toBeHidden()
    await expect.poll(readDisplayResult, { timeout: 15_000 }).toMatchObject({ ok: false })

    // 2) Escolher (preferindo uma janela, quando existir) e compartilhar sem
    //    áudio: o callback do main recebe a fonte escolhida e a captura inicia.
    expect(await triggerGetDisplayMedia()).toBe(true)
    await expect(modal).toBeVisible({ timeout: 30_000 })

    const hasWindowSources = (await windowTiles.count()) > 0
    if (hasWindowSources) {
      await expect(window.getByRole('heading', { name: 'Janelas', exact: true })).toBeVisible()
    }
    const targetTile = hasWindowSources ? windowTiles.first() : screenTiles.last()
    const targetTestId = await targetTile.getAttribute('data-testid')
    expect(targetTestId).toBeTruthy()
    const chosenId = (targetTestId ?? '').replace('chat-share-source-', '')
    expect(chosenId).toMatch(/^(screen|window):/)

    if ((await targetTile.getAttribute('aria-checked')) !== 'true') {
      await targetTile.click()
    }
    await expect(targetTile).toHaveAttribute('aria-checked', 'true')

    const audioCheckbox = window.getByTestId('chat-share-audio')
    if (await audioCheckbox.isVisible()) {
      if (await audioCheckbox.isChecked()) await audioCheckbox.uncheck()
    }

    await window.getByTestId('chat-share-confirm').click()
    await expect(modal).toBeHidden()
    await expect.poll(readDisplayResult, { timeout: 30_000 }).toMatchObject({ ok: true })

    const shared = await readDisplayResult()
    expect(shared?.tracks).toContain('video')
    // Quando o Chromium informa a superfície, a fonte escolhida precisa bater.
    if (shared?.displaySurface) {
      expect(shared.displaySurface).toBe(chosenId.startsWith('window:') ? 'window' : 'monitor')
    }

    if (canStubCapturer) {
      const options = await electronApp.evaluate(() => {
        const store = globalThis as unknown as { __kolndCapturerOptions?: unknown[] }
        return store.__kolndCapturerOptions ?? []
      })
      expect(options.length).toBeGreaterThan(0)
      expect(options[0]).toMatchObject({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: true
      })
    }

    await stopGuestCapture()
  } finally {
    await electronApp
      .evaluate(async ({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return false
        return (await guest.executeJavaScript(`(() => {
            const stream = window.__kolndDisplayStream
            if (stream) stream.getTracks().forEach((track) => track.stop())
            window.__kolndDisplayStream = null
            return true
          })()`)) as boolean
      }, guestId)
      .catch(() => undefined)
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})

test('chat: menu de contexto monta itens seguros e ações de link funcionam', async () => {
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
    // Stub de `shell.openExternal`: prova a ação sem abrir navegador real.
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

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()

    // Ortografia habilitada; pt-BR só é exigido quando o dicionário está
    // disponível nesta instalação do Electron (nada é baixado em runtime).
    const spell = await electronApp.evaluate(({ session }, partition) => {
      const chatSession = session.fromPartition(partition)
      return {
        enabled: chatSession.isSpellCheckerEnabled(),
        active: chatSession.getSpellCheckerLanguages(),
        available: chatSession.availableSpellCheckerLanguages
      }
    }, CHAT_PARTITION)
    expect(spell.enabled).toBe(true)
    if (spell.available.includes('pt-BR')) {
      expect(spell.active).toContain('pt-BR')
    }

    /**
     * Emite `context-menu` no guest e stubba `Menu.buildFromTemplate` para
     * capturar o template e o `popup({ window })` sem abrir menu nativo (não
     * observável pelo Playwright). Devolve os labels e o id da janela.
     */
    const triggerMenu = (params: unknown) =>
      electronApp.evaluate(async ({ webContents, Menu }, rawParams) => {
        const store = globalThis as unknown as {
          __kolndE2eMenuTemplate?: Array<{
            label?: string
            type?: string
            click?: () => void
          }>
          __kolndE2eMenuPopup?: { window?: { id?: number } } | undefined
        }
        const originalBuild = Menu.buildFromTemplate
        ;(
          Menu as unknown as { buildFromTemplate: (template: unknown[]) => unknown }
        ).buildFromTemplate = (template: unknown[]) => {
          store.__kolndE2eMenuTemplate = template as Array<{
            label?: string
            type?: string
            click?: () => void
          }>
          return {
            popup: (options: { window?: { id?: number } } | undefined) => {
              store.__kolndE2eMenuPopup = options
            }
          }
        }
        try {
          const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
          if (!guest) return { error: 'guest ausente' }
          guest.emit('context-menu', {}, rawParams)
          await new Promise((resolve) => setTimeout(resolve, 50))
          const template = store.__kolndE2eMenuTemplate ?? []
          return {
            labels: template
              .filter((item) => item.type !== 'separator')
              .map((item) => item.label ?? ''),
            popupWindowId: store.__kolndE2eMenuPopup?.window?.id ?? null
          }
        } finally {
          ;(Menu as unknown as { buildFromTemplate: typeof originalBuild }).buildFromTemplate =
            originalBuild
        }
      }, params)

    const clickMenuAction = (label: string) =>
      electronApp.evaluate((_, actionLabel) => {
        const store = globalThis as unknown as {
          __kolndE2eMenuTemplate?: Array<{ label?: string; click?: () => void }>
        }
        const item = (store.__kolndE2eMenuTemplate ?? []).find(
          (entry) => entry.label === actionLabel
        )
        if (!item?.click) return false
        item.click()
        return true
      }, label)

    const externalUrl = 'https://example.com/kolnd-e2e/contexto?token=segredo'
    const external = (await triggerMenu({
      isEditable: true,
      selectionText: 'texto selecionado',
      linkURL: externalUrl,
      misspelledWord: 'ortografia',
      dictionarySuggestions: ['ortografia', 'ortográfica', 'ortografar', 'ortografado', 'extra'],
      editFlags: { canCopy: true, canPaste: true, canSelectAll: true }
    })) as { labels?: string[]; popupWindowId?: number | null; error?: string }
    expect(external).not.toHaveProperty('error')
    const externalLabels = external.labels ?? []
    expect(externalLabels).toEqual(
      expect.arrayContaining([
        'Copiar',
        'Colar',
        'Selecionar tudo',
        'Copiar link',
        'Abrir link no navegador',
        'Adicionar ao dicionário',
        'ortografia',
        'ortográfica',
        'ortografar',
        'ortografado'
      ])
    )
    expect(externalLabels).not.toContain('extra')
    expect(externalLabels).not.toContain('Inspecionar elemento')
    expect(external.popupWindowId ?? 0).toBeGreaterThan(0)

    // Copiar link usa o clipboard do main e loga só host + path (sem token).
    const logOffset = readChatLogSince(ctx, 0).offset
    expect(await clickMenuAction('Copiar link')).toBe(true)
    const copiedLog = readChatLogSince(ctx, logOffset).text
    expect(copiedLog).toContain('link copiado: https://example.com/kolnd-e2e/contexto')
    expect(copiedLog).not.toContain('segredo')

    // Abrir link externo chama `shell.openExternal` com a URL original.
    expect(await clickMenuAction('Abrir link no navegador')).toBe(true)
    await expect
      .poll(() =>
        electronApp.evaluate(() => {
          const store = globalThis as unknown as { __kolndE2eOpened?: string[] }
          return store.__kolndE2eOpened ?? []
        })
      )
      .toEqual([externalUrl])

    // Link do próprio site: copia, mas nunca oferece abrir no navegador.
    const internal = (await triggerMenu({
      isEditable: false,
      selectionText: '',
      linkURL: `${CHAT_URL}/rooms/kolnd-e2e`,
      editFlags: { canCopy: false, canPaste: false, canSelectAll: true }
    })) as { labels?: string[]; error?: string }
    expect(internal).not.toHaveProperty('error')
    const internalLabels = internal.labels ?? []
    expect(internalLabels).toContain('Copiar link')
    expect(internalLabels).not.toContain('Abrir link no navegador')
    expect(internalLabels).not.toContain('Colar')

    // Esquema perigoso não oferece nenhuma ação de link.
    const dangerous = (await triggerMenu({
      linkURL: 'javascript:alert(1)'
    })) as { labels?: string[]; error?: string }
    expect(dangerous).not.toHaveProperty('error')
    const dangerousLabels = dangerous.labels ?? []
    expect(dangerousLabels).not.toContain('Copiar link')
    expect(dangerousLabels).not.toContain('Abrir link no navegador')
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

test('chat: não lidas do título mostram o badge, abrir o Chat limpa e voltar a zero esconde', async () => {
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
    const chatNav = nav('Chat')

    // O guest precisa existir para o E2E mudar o título pelo mesmo caminho do
    // site (`page-title-updated` no main).
    await chatNav.click()
    await expect(window.getByTestId('chat-root')).toBeVisible()
    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const guestId = loaded!.id

    // A SPA do Go Live também gerencia `document.title` e pode reescrevê-lo no
    // mesmo tick, engolindo a mudança antes do evento chegar ao main. O teste
    // congela o setter no guest; as transições abaixo continuam sendo feitas
    // por `document.title = ...`, que é o que o site usa em produção.
    const lockedTitle = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return false
      try {
        return (await guest.executeJavaScript(`(() => {
            const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'title')
            if (!desc || !desc.get || !desc.set) return false
            window.__kolndE2eTitle = document.title
            Object.defineProperty(document, 'title', {
              configurable: true,
              get() { return desc.get.call(this) },
              set(value) {
                if (value !== window.__kolndE2eTitle) return
                desc.set.call(this, value)
              }
            })
            return true
          })()`)) as boolean
      } catch {
        return false
      }
    }, guestId)
    expect(lockedTitle).toBe(true)

    const setGuestTitle = (title: string): Promise<boolean> =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, nextTitle] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return false
          try {
            await guest.executeJavaScript(
              `(() => {
                window.__kolndE2eTitle = ${JSON.stringify(nextTitle)}
                document.title = window.__kolndE2eTitle
                return document.title
              })()`
            )
            return true
          } catch {
            return false
          }
        },
        [guestId, title] as [number, string]
      )

    // Chat ativo não mostra badge; volta para Ferramentas para receber o título.
    await nav('Ferramentas').click()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()

    // Cada tentativa alterna por um título neutro antes do alvo: garante um
    // novo `page-title-updated` mesmo se a primeira mudança chegar enquanto o
    // App ainda está saindo da página Chat.
    let titleGeneration = 0
    const applyTitleOnce = async (title: string): Promise<void> => {
      titleGeneration += 1
      await setGuestTitle(`Go Live ${titleGeneration}`)
      await setGuestTitle(title)
    }

    // O site pode reescrever o próprio título a qualquer momento (a SPA gerencia
    // `document.title`). Cada espera reaplica o título de teste até o Hub
    // processar o evento, evitando depender de uma janela de tempo curta.
    await expect
      .poll(
        async () => {
          await applyTitleOnce('(3) Grupos | Go Live')
          return {
            label: await chatNav.getAttribute('aria-label'),
            badge: await chatNav
              .getByTestId('chat-unread-badge')
              .textContent()
              .catch(() => null)
          }
        },
        { timeout: 15_000 }
      )
      .toEqual({ label: 'Chat, 3 não lidas', badge: '3' })
    // O número/ponto do badge é decorativo; o nome acessível vem do botão.
    await expect(chatNav.getByTestId('chat-unread-badge')).toHaveAttribute('aria-hidden', 'true')

    // O mega menu usa o mesmo estado e o mesmo rótulo acessível.
    await window.getByRole('button', { name: /^Mais$/ }).click()
    const menu = window.locator('#topbar-mais-menu')
    const chatMenuItem = menu.locator('button', { hasText: 'Chat' })
    await expect
      .poll(
        async () => {
          await applyTitleOnce('(3) Grupos | Go Live')
          // Leitura atômica: label e badge precisam vir do MESMO render. Duas
          // chamadas separadas podem pegar o título neutro do próprio poll no
          // meio (label nulo) e o alvo já aplicado no badge.
          return chatMenuItem.evaluate((el) => ({
            label: el.getAttribute('aria-label'),
            badge: el.querySelector('[data-testid="chat-unread-badge"]')?.textContent ?? null
          }))
        },
        { timeout: 15_000 }
      )
      .toEqual({ label: 'Chat, 3 não lidas', badge: '3' })
    await window.getByRole('button', { name: /^Mais$/ }).click()

    // Abrir o Chat limpa o badge imediatamente.
    await chatNav.click()
    await expect(window.getByTestId('chat-root')).toBeVisible()
    await expect(chatNav).toHaveAttribute('aria-current', 'page')
    await expect(chatNav.getByTestId('chat-unread-badge')).toHaveCount(0)

    // Novo título com contagem aparece de novo; ao voltar para zero some.
    await nav('Ferramentas').click()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible()
    await expect
      .poll(
        async () => {
          await applyTitleOnce('(7) Grupos | Go Live')
          return {
            label: await chatNav.getAttribute('aria-label'),
            badge: await chatNav
              .getByTestId('chat-unread-badge')
              .textContent()
              .catch(() => null)
          }
        },
        { timeout: 15_000 }
      )
      .toEqual({ label: 'Chat, 7 não lidas', badge: '7' })

    await expect
      .poll(
        async () => {
          await applyTitleOnce('Grupos | Go Live')
          return await chatNav.getAttribute('aria-label')
        },
        { timeout: 15_000 }
      )
      .toBeNull()
    await expect(chatNav.getByTestId('chat-unread-badge')).toHaveCount(0)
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

test('chat: download só salva após confirmação, usa o caminho escolhido e cancelar não grava', async () => {
  const ctx = loadContext()

  // Servidor local (HTTP) para um download previsível, sem depender de um
  // arquivo específico do site. O guest é https, mas o download é iniciado
  // pelo main via `downloadURL`, então não é bloqueado como mixed content.
  const downloadBody = 'conteudo-kolnd-e2e'
  const server = createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Content-Length': Buffer.byteLength(downloadBody),
      'Content-Disposition': 'attachment; filename="relatorio.txt"'
    })
    response.end(downloadBody)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  expect(port).toBeGreaterThan(0)
  const downloadUrl = `http://127.0.0.1:${port}/relatorio.txt`

  const savedPath = join(ctx.userDataDir, 'kolnd-e2e-download.txt')
  rmSync(savedPath, { force: true })

  const electronApp = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
      PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
    }
  })

  try {
    // Stub dos diálogos nativos: nenhuma janela do sistema abre e o teste
    // controla a resposta (0 = Salvar, 1 = Cancelar) e o caminho escolhido.
    await electronApp.evaluate(
      ({ dialog }, config) => {
        const store = globalThis as unknown as {
          __kolndE2eDownloadDialog?: {
            confirmResponse: number
            savePath: string
            messages: Array<{ message?: string; detail?: string; type?: string }>
            saveDialogs: Array<{ defaultPath?: string }>
          }
        }
        const state: NonNullable<typeof store.__kolndE2eDownloadDialog> = {
          confirmResponse: 0,
          savePath: config.savePath,
          messages: [],
          saveDialogs: []
        }
        store.__kolndE2eDownloadDialog = state

        ;(
          dialog as unknown as {
            showMessageBox: (
              windowOrOptions: unknown,
              maybeOptions?: unknown
            ) => Promise<{ response: number; checkboxChecked: boolean }>
          }
        ).showMessageBox = async (windowOrOptions: unknown, maybeOptions?: unknown) => {
          const options = (maybeOptions ?? windowOrOptions) as {
            message?: string
            detail?: string
            type?: string
          }
          state.messages.push({
            message: options?.message,
            detail: options?.detail,
            type: options?.type
          })
          return { response: state.confirmResponse, checkboxChecked: false }
        }

        ;(
          dialog as unknown as {
            showSaveDialog: (
              windowOrOptions: unknown,
              maybeOptions?: unknown
            ) => Promise<{ canceled: boolean; filePath?: string }>
          }
        ).showSaveDialog = async (windowOrOptions: unknown, maybeOptions?: unknown) => {
          const options = (maybeOptions ?? windowOrOptions) as { defaultPath?: string }
          state.saveDialogs.push({ defaultPath: options?.defaultPath })
          // O caminho escolhido é o do teste; o main só pode usar este.
          return { canceled: false, filePath: state.savePath }
        }
      },
      { savePath: savedPath }
    )

    // Registra o ciclo de vida real de cada item (o handler do app continua).
    await electronApp.evaluate(({ session }, partition) => {
      const store = globalThis as unknown as {
        __kolndE2eDownloads?: Array<{ url: string; state: string }>
      }
      store.__kolndE2eDownloads = []
      session.fromPartition(partition).on('will-download', (_event, item) => {
        const entry = { url: item.getURL(), state: 'started' }
        store.__kolndE2eDownloads?.push(entry)
        item.once('done', (_doneEvent, state) => {
          entry.state = state
        })
      })
    }, CHAT_PARTITION)

    const window = await electronApp.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })
    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()

    const triggerDownload = (url: string): Promise<boolean> =>
      electronApp.evaluate(async ({ webContents }, downloadUrl) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.getType() === 'webview')
        if (!guest || guest.isDestroyed()) return false
        try {
          guest.downloadURL(downloadUrl)
          return true
        } catch {
          return false
        }
      }, url)

    const readDialogState = (): Promise<{
      confirmResponse: number
      messages: Array<{ message?: string; detail?: string; type?: string }>
      saveDialogs: Array<{ defaultPath?: string }>
    }> =>
      electronApp.evaluate(() => {
        const store = globalThis as unknown as {
          __kolndE2eDownloadDialog?: {
            confirmResponse: number
            messages: Array<{ message?: string; detail?: string; type?: string }>
            saveDialogs: Array<{ defaultPath?: string }>
          }
        }
        const state = store.__kolndE2eDownloadDialog
        return {
          confirmResponse: state?.confirmResponse ?? 0,
          messages: state?.messages ?? [],
          saveDialogs: state?.saveDialogs ?? []
        }
      })

    const readDownloadStates = (): Promise<string[]> =>
      electronApp.evaluate(() => {
        const store = globalThis as unknown as {
          __kolndE2eDownloads?: Array<{ url: string; state: string }>
        }
        return (store.__kolndE2eDownloads ?? []).map((entry) => entry.state)
      })

    // 1) Confirmar + escolher caminho: o arquivo é salvo exatamente ali.
    expect(await triggerDownload(downloadUrl)).toBe(true)
    await expect
      .poll(
        () => {
          try {
            return readFileSync(savedPath, 'utf8')
          } catch {
            return null
          }
        },
        { timeout: 30_000 }
      )
      .toBe(downloadBody)

    await expect
      .poll(
        async () => {
          const state = await readDialogState()
          return state.messages.some((entry) => entry.message === 'Arquivo salvo')
        },
        { timeout: 15_000 }
      )
      .toBe(true)

    const saved = await readDialogState()
    expect(
      saved.messages.some((entry) => entry.message === 'O Chat quer salvar este arquivo. Confiar?')
    ).toBe(true)
    expect(saved.saveDialogs).toEqual([{ defaultPath: 'relatorio.txt' }])
    expect(saved.messages.some((entry) => entry.message === 'Arquivo salvo')).toBe(true)
    expect(saved.messages.find((entry) => entry.message === 'Arquivo salvo')?.detail).toContain(
      'relatorio.txt'
    )

    // 2) Cancelar a confirmação: nenhum caminho novo é definido e o item
    //    termina cancelado; o arquivo anterior não é sobrescrito.
    await electronApp.evaluate(() => {
      const store = globalThis as unknown as {
        __kolndE2eDownloadDialog?: { confirmResponse: number }
      }
      if (store.__kolndE2eDownloadDialog) store.__kolndE2eDownloadDialog.confirmResponse = 1
    })
    expect(await triggerDownload(downloadUrl)).toBe(true)

    await expect
      .poll(
        async () => {
          const states = await readDownloadStates()
          return states.length >= 2 ? states : null
        },
        { timeout: 30_000 }
      )
      .toEqual(['completed', 'cancelled'])

    const cancelled = await readDialogState()
    expect(cancelled.saveDialogs).toHaveLength(1)
    expect(readFileSync(savedPath, 'utf8')).toBe(downloadBody)

    // Logs só com nome sanitizado e tamanho — nunca a URL/caminho do arquivo.
    const log = readChatLogSince(ctx, 0).text
    expect(log).toContain('download aguardando confirmação: relatorio.txt')
    expect(log).toContain('download concluído: relatorio.txt')
    expect(log).not.toContain('127.0.0.1')
    expect(log).not.toContain(savedPath)
  } finally {
    rmSync(savedPath, { force: true })
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})

test('chat: avançar e voltar acompanham o histórico do guest (pushState)', async () => {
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

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const guestId = loaded!.id

    /** Roda JS no guest do Chat (mesmo WebContents até uma recriação real). */
    const guestEval = <T>(script: string): Promise<T | null> =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, js] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return null
          try {
            // `userGesture: true`: a intervenção de histórico do Chromium ignora
            // entradas de `pushState` criadas sem interação do usuário (o teste
            // não clica no site antes de empurrar as rotas).
            return (await guest.executeJavaScript(js, true)) as unknown
          } catch {
            return null
          }
        },
        [guestId, script] as [number, string]
      ) as Promise<T | null>

    const guestPath = async (): Promise<string | null> => {
      const url = await guestEval<string>('window.location.href')
      if (!url) return null
      try {
        return new URL(url).pathname
      } catch {
        return null
      }
    }

    // Duas entradas de histórico sem reload. Depois de escrever, congela
    // `pushState`/`replaceState` para o router da SPA não "corrigir" a rota e
    // mascarar o estado de Voltar/Avançar medido no Hub.
    const pushStates = (): Promise<boolean | null> =>
      guestEval<boolean>(
        `(() => {
          if (!window.__kolndE2eForward) {
            window.__kolndE2eForward = {
              push: history.pushState.bind(history),
              replace: history.replaceState.bind(history),
              frozen: false
            }
            history.pushState = function (state, title, url) {
              if (window.__kolndE2eForward.frozen) return
              return window.__kolndE2eForward.push(state, title, url)
            }
            history.replaceState = function (state, title, url) {
              if (window.__kolndE2eForward.frozen) return
              return window.__kolndE2eForward.replace(state, title, url)
            }
          }
          window.__kolndE2eForward.frozen = false
          window.__kolndE2eForward.push({}, '', '/groups/e2e-a')
          window.__kolndE2eForward.push({}, '', '/groups/e2e-b')
          window.__kolndE2eForward.frozen = true
          return true
        })()`
      )

    expect(await pushStates()).toBe(true)
    await expect.poll(guestPath).toBe('/groups/e2e-b')

    const backButton = window.getByRole('button', { name: 'Voltar', exact: true })
    const forwardButton = window.getByRole('button', { name: 'Avançar', exact: true })

    // No topo do histórico só Voltar está disponível.
    await expect(backButton).toBeEnabled()
    await expect(forwardButton).toBeDisabled()

    await backButton.click()
    await expect.poll(guestPath).toBe('/groups/e2e-a')
    // `did-navigate-in-page` atualiza o estado: agora dá para avançar.
    await expect(forwardButton).toBeEnabled()

    await forwardButton.click()
    await expect.poll(guestPath).toBe('/groups/e2e-b')
    await expect(backButton).toBeEnabled()
    await expect(forwardButton).toBeDisabled()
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

test('chat: zoom, mudo e link do cabeçalho refletem no guest', async () => {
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

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const guestId = loaded!.id

    const readGuest = <T>(read: string): Promise<T | null> =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, expression] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return null
          try {
            // `true` = contexto de gesto do usuário (mesmo caminho do clique real).
            return (await guest.executeJavaScript(expression, true)) as unknown
          } catch {
            return null
          }
        },
        [guestId, read] as [number, string]
      ) as Promise<T | null>

    const guestZoom = async (): Promise<number | null> => {
      const factor = await electronApp.evaluate(({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        return guest.getZoomFactor()
      }, guestId)
      return typeof factor === 'number' ? Math.round(factor * 10) / 10 : null
    }

    const zoomOut = window.getByTestId('chat-zoom-out')
    const zoomReset = window.getByTestId('chat-zoom-reset')
    const zoomIn = window.getByTestId('chat-zoom-in')

    // T4: ordem de Tab do cabeçalho (DOM) e nomes acessíveis dos controles.
    const headerOrder = await window
      .getByTestId('chat-header')
      .evaluate((el) =>
        Array.from(el.querySelectorAll('button')).map(
          (button) => button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''
        )
      )
    expect(headerOrder).toEqual([
      'Voltar',
      'Avançar',
      'Recarregar',
      'Início',
      'Diminuir zoom',
      'Zoom atual: 100%. Restaurar para 100%',
      'Aumentar zoom',
      'Silenciar todo o áudio do Chat',
      'Copiar link da sala',
      'Mais opções do Chat'
    ])

    // Estado inicial: 100% e o guest acompanha.
    await expect(zoomReset).toHaveText('100%')
    await expect.poll(guestZoom).toBe(1)

    await zoomIn.click()
    await expect(zoomReset).toHaveText('110%')
    await expect(zoomReset).toHaveAttribute('aria-label', 'Zoom atual: 110%. Restaurar para 100%')
    await expect(window.getByTestId('chat-live-status')).toHaveText('Zoom 110%')
    await expect.poll(guestZoom).toBe(1.1)

    await zoomIn.click()
    await expect(zoomReset).toHaveText('120%')
    await expect.poll(guestZoom).toBe(1.2)

    await zoomOut.click()
    await expect(zoomReset).toHaveText('110%')
    await expect.poll(guestZoom).toBe(1.1)

    // O próprio percentual é o botão de reset.
    await zoomReset.click()
    await expect(zoomReset).toHaveText('100%')
    await expect.poll(guestZoom).toBe(1)

    // Mudo do guest: alterna o áudio de todo o WebContents e o aria acompanha.
    const guestMuted = (): Promise<boolean | null> =>
      electronApp.evaluate(({ webContents }, id) => {
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        return guest.isAudioMuted()
      }, guestId)

    const muteButton = window.getByTestId('chat-mute')
    await expect(muteButton).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(guestMuted).toBe(false)

    await muteButton.click()
    await expect(muteButton).toHaveAttribute('aria-pressed', 'true')
    await expect(muteButton).toHaveAttribute('aria-label', 'Ativar o áudio do Chat')
    await expect(window.getByTestId('chat-live-status')).toHaveText('Áudio silenciado')
    await expect.poll(guestMuted).toBe(true)

    await muteButton.click()
    await expect(muteButton).toHaveAttribute('aria-pressed', 'false')
    await expect(muteButton).toHaveAttribute('aria-label', 'Silenciar todo o áudio do Chat')
    await expect(window.getByTestId('chat-live-status')).toHaveText('Áudio ativado')
    await expect.poll(guestMuted).toBe(false)

    // Copiar link usa o clipboard do main com a URL atual do guest.
    const clipboardDescriptor = await electronApp.evaluate(({ clipboard }) => {
      const descriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText')
      return {
        writable: descriptor?.writable ?? null,
        configurable: descriptor?.configurable ?? null
      }
    })
    const canStubClipboard =
      clipboardDescriptor.writable === true || clipboardDescriptor.configurable === true
    if (canStubClipboard) {
      await electronApp.evaluate(({ clipboard }) => {
        const store = globalThis as unknown as { __kolndE2eCopied?: string[] }
        store.__kolndE2eCopied = []
        ;(clipboard as unknown as { writeText: (text: string) => void }).writeText = (
          text: string
        ) => {
          store.__kolndE2eCopied?.push(text)
        }
      })
    }

    const roomHref = await readGuest<string>(
      `(() => {
        if (!window.__kolndE2eCopyLink) {
          window.__kolndE2eCopyLink = {
            push: history.pushState.bind(history),
            replace: history.replaceState.bind(history),
            frozen: false
          }
          history.pushState = function (state, title, url) {
            if (window.__kolndE2eCopyLink.frozen) return
            return window.__kolndE2eCopyLink.push(state, title, url)
          }
          history.replaceState = function (state, title, url) {
            if (window.__kolndE2eCopyLink.frozen) return
            return window.__kolndE2eCopyLink.replace(state, title, url)
          }
        }
        window.__kolndE2eCopyLink.frozen = false
        window.__kolndE2eCopyLink.push({}, '', '/rooms/kolnd-e2e-link?convite=segredo')
        window.__kolndE2eCopyLink.frozen = true
        return window.location.href
      })()`
    )
    expect(roomHref).toContain('/rooms/kolnd-e2e-link?convite=segredo')

    const logOffset = readChatLogSince(ctx, 0).offset
    await window.getByTestId('chat-copy-link').click()
    await expect(window.getByTestId('chat-link-status')).toHaveText('Link copiado')
    await expect(window.getByTestId('chat-live-status')).toHaveText('Link copiado')

    const copied = await electronApp.evaluate(({ clipboard }) => {
      const store = globalThis as unknown as { __kolndE2eCopied?: string[] }
      return store.__kolndE2eCopied ?? clipboard.readText()
    })
    const copiedList = Array.isArray(copied) ? copied : [copied]
    expect(copiedList.some((text) => text.includes('/rooms/kolnd-e2e-link?convite=segredo'))).toBe(
      true
    )

    // O log confirma a cópia sem vazar a URL completa (query pode ter convite).
    const copiedLog = await waitForChatLog(ctx, logOffset, 'texto copiado')
    expect(copiedLog).toContain('texto copiado')
    expect(copiedLog).not.toContain('segredo')
    expect(copiedLog).not.toContain('convite=')

    // Feedback transitório: some sozinho depois de ~2 s.
    await expect(window.getByTestId('chat-link-status')).toBeHidden({ timeout: 5_000 })

    // Título do guest: `| Go Live` sai, o texto limpo vai para o subtítulo.
    const roomTitleLabel = window.getByTestId('chat-room-title')
    await expect
      .poll(
        async () => {
          await readGuest<boolean>(`(document.title = 'Sala X | Go Live', true)`)
          return await roomTitleLabel.textContent()
        },
        { timeout: 15_000 }
      )
      .toBe('Sala X')

    // Título que só tem o sufixo volta ao fallback do Hub.
    await expect
      .poll(
        async () => {
          await readGuest<boolean>(`(document.title = '  | Go Live', true)`)
          return await roomTitleLabel.textContent()
        },
        { timeout: 15_000 }
      )
      .toBe('Grupos e salas do Go Live')

    // Limite de 80 caracteres (79 + reticências).
    const longTitle = `Sala ${'x'.repeat(120)}`
    await expect
      .poll(
        async () => {
          await readGuest<boolean>(
            `(document.title = ${JSON.stringify(`${longTitle} | Go Live`)}, true)`
          )
          return await roomTitleLabel.textContent()
        },
        { timeout: 15_000 }
      )
      .toHaveLength(80)
    expect((await roomTitleLabel.textContent())?.endsWith('…')).toBe(true)

    // Layout: em 900 px os primários ficam só com ícone e nada estoura; em
    // 1280 px os textos aparecem sem overflow horizontal.
    const resizeWindow = (width: number): Promise<boolean> =>
      electronApp.evaluate(({ BrowserWindow }, nextWidth) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (!win) return false
        win.setSize(nextWidth, 800)
        return true
      }, width)

    const headerFits = (): Promise<boolean> =>
      window.getByTestId('chat-header').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)

    const documentFits = (): Promise<boolean> =>
      window.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
      )

    expect(await resizeWindow(900)).toBe(true)
    await expect.poll(() => window.evaluate(() => window.innerWidth)).toBeLessThan(1024)
    await expect
      .poll(() =>
        window.getByRole('button', { name: 'Voltar', exact: true }).locator('span').isVisible()
      )
      .toBe(false)
    expect(await headerFits()).toBe(true)
    expect(await documentFits()).toBe(true)

    expect(await resizeWindow(1280)).toBe(true)
    await expect.poll(() => window.evaluate(() => window.innerWidth)).toBeGreaterThanOrEqual(1024)
    await expect(
      window.getByRole('button', { name: 'Voltar', exact: true }).locator('span')
    ).toBeVisible()
    expect(await headerFits()).toBe(true)
    expect(await documentFits()).toBe(true)

    // Sem conteúdo extra no guest para as próximas etapas deste teste.
    expect(await readGuest<number>('history.length')).toBeGreaterThan(0)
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

test('chat: reabre na última sala (sem query/hash) após relançar o app', async () => {
  const ctx = loadContext()
  const launchApp = (): Promise<ElectronApplication> =>
    electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        KOLDND_HUB_TEST_USERDATA: ctx.userDataDir,
        PATH: `${ctx.stubsDir}${delimiter}${process.env.PATH ?? ''}`
      }
    })
  const closeApp = async (app: ElectronApplication): Promise<void> => {
    await app.close().catch(() => {
      try {
        app.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }

  const roomPath = '/rooms/kolnd-e2e-restore'
  const roomUrlWithToken = `${roomPath}?token=segredo#topo`

  // 1) Navega para uma sala com query/hash e confirma que só o pathname foi
  //    para o config.json (convite/token nunca persistem).
  const first = await launchApp()
  try {
    const window = await first.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })

    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(first)
    expect(loaded).not.toBeNull()

    // Mesma técnica dos outros testes: depois do nosso pushState, congela
    // pushState/replaceState para o router da SPA não "corrigir" a rota antes
    // de o main gravar o caminho.
    const pushed = await first.evaluate(
      async ({ webContents }, args) => {
        const [id, target] = args as [number, string]
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        try {
          return (await guest.executeJavaScript(
            `(() => {
              const key = '__kolndE2eLastPathRestore'
              if (!window[key]) {
                window[key] = {
                  push: history.pushState.bind(history),
                  replace: history.replaceState.bind(history),
                  frozen: false
                }
                history.pushState = function (state, title, url) {
                  if (window[key].frozen) return
                  return window[key].push(state, title, url)
                }
                history.replaceState = function (state, title, url) {
                  if (window[key].frozen) return
                  return window[key].replace(state, title, url)
                }
              }
              window[key].frozen = false
              window[key].push({}, '', ${JSON.stringify(target)})
              window[key].frozen = true
              return window.location.pathname
            })()`,
            true
          )) as string
        } catch {
          return null
        }
      },
      [loaded!.id, roomUrlWithToken] as [number, string]
    )
    expect(pushed).toBe(roomPath)

    await expect
      .poll(async () =>
        window.evaluate(() => {
          const api = (
            window as unknown as {
              api: { getChatPreferences: () => Promise<{ lastPath: string }> }
            }
          ).api
          return api.getChatPreferences()
        })
      )
      .toMatchObject({ lastPath: roomPath })

    const config = readFileSync(join(ctx.userDataDir, 'config.json'), 'utf8')
    expect(config).toContain('"chatPrefs"')
    expect(config).toContain(`"lastPath": "${roomPath}"`)
    expect(config).not.toContain('segredo')
    expect(config).not.toContain('token=')
    expect(config).not.toContain('#topo')
  } finally {
    await closeApp(first)
  }

  // 2) Relança com o MESMO userData: o <webview> já nasce no caminho salvo.
  const second = await launchApp()
  try {
    const window = await second.firstWindow()
    await expect(window.getByRole('heading', { name: 'Ferramentas' })).toBeVisible({
      timeout: 45_000
    })

    const nav = (label: string) =>
      window.locator('nav[aria-label="Navegação principal"] button', { hasText: label })
    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const webview = window.getByTestId('chat-webview')
    await expect(webview).toHaveAttribute('src', `https://golive.nemtudo.me${roomPath}`)
    await expect(webview).toHaveAttribute('partition', CHAT_PARTITION)

    // O guest real termina de carregar nesse caminho (a SPA pode redirecionar
    // uma rota inexistente depois; o `src` restaurado é a prova do Hub).
    const loaded = await waitForChatGuest(second)
    expect(loaded).not.toBeNull()
    expect(new URL(loaded!.url).hostname).toBe('golive.nemtudo.me')
  } finally {
    await closeApp(second)
  }
})

test('chat: limpar sessão apaga só a partição do Chat, zera a última sala e recarrega', async () => {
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
    await nav('Chat').click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const loaded = await waitForChatGuest(electronApp)
    expect(loaded).not.toBeNull()
    const guestId = loaded!.id

    /** Marca cookie/storage de teste na partição do Chat e no Hub. */
    const seedSession = (storageKey: string): Promise<{ chat: number } | { error: string }> =>
      electronApp.evaluate(
        async ({ session, webContents }, args) => {
          const [id, partition, key] = args as [number, string, string]
          const chatSession = session.fromPartition(partition)
          await chatSession.cookies.set({
            url: 'https://golive.nemtudo.me/',
            name: 'kolnd-e2e-chat-cookie',
            value: '1'
          })
          await session.defaultSession.cookies.set({
            url: 'https://example.com/',
            name: 'kolnd-e2e-hub-cookie',
            value: '1'
          })
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return { error: 'guest ausente' }
          await guest.executeJavaScript(`localStorage.setItem(${JSON.stringify(key)}, '1')`)
          return { chat: (await chatSession.cookies.get({ name: 'kolnd-e2e-chat-cookie' })).length }
        },
        [guestId, CHAT_PARTITION, storageKey] as [number, string, string]
      )

    const cookieState = (): Promise<{ chat: number; hub: number }> =>
      electronApp.evaluate(async ({ session }, partition) => {
        const chatSession = session.fromPartition(partition)
        return {
          chat: (await chatSession.cookies.get({ name: 'kolnd-e2e-chat-cookie' })).length,
          hub: (await session.defaultSession.cookies.get({ name: 'kolnd-e2e-hub-cookie' })).length
        }
      }, CHAT_PARTITION)

    /** Empurra uma rota de sala (SPA) e espera o main persistir o pathname. */
    const pushRoom = async (path: string): Promise<void> => {
      const expectedPath = path.split(/[?#]/, 1)[0]
      const pushed = await electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, target] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return null
          try {
            return (await guest.executeJavaScript(
              `(() => {
                const key = '__kolndE2eLastPathClear'
                if (!window[key]) {
                  window[key] = {
                    push: history.pushState.bind(history),
                    replace: history.replaceState.bind(history),
                    frozen: false
                  }
                  history.pushState = function (state, title, url) {
                    if (window[key].frozen) return
                    return window[key].push(state, title, url)
                  }
                  history.replaceState = function (state, title, url) {
                    if (window[key].frozen) return
                    return window[key].replace(state, title, url)
                  }
                }
                window[key].frozen = false
                window[key].push({}, '', ${JSON.stringify(target)})
                window[key].frozen = true
                return window.location.pathname
              })()`,
              true
            )) as string
          } catch {
            return null
          }
        },
        [guestId, path] as [number, string]
      )
      expect(pushed).toBe(expectedPath)
      await expect
        .poll(async () =>
          window.evaluate(() => {
            const api = (
              window as unknown as {
                api: { getChatPreferences: () => Promise<{ lastPath: string }> }
              }
            ).api
            return api.getChatPreferences()
          })
        )
        .toMatchObject({ lastPath: expectedPath })
    }

    const openClearModal = async (): Promise<void> => {
      await window.getByTestId('chat-options-toggle').click()
      await expect(window.getByTestId('chat-options-menu')).toBeVisible()
      await window.getByTestId('chat-options-clear-session').click()
      await expect(window.getByTestId('chat-clear-session-modal')).toBeVisible()
    }

    // 1) Semeia estado e caminho; o item Abrir no navegador aparece no menu.
    expect(await seedSession('kolnd-e2e-chat-storage')).toEqual({ chat: 1 })
    await pushRoom('/rooms/kolnd-e2e-clear?token=segredo#topo')

    await window.getByTestId('chat-options-toggle').click()
    const menu = window.getByTestId('chat-options-menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Abrir no navegador' })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: 'Limpar sessão do Chat' })).toBeVisible()

    // 2) Cancelar não limpa nada (cookie/storage/caminho intactos).
    await menu.getByRole('menuitem', { name: 'Limpar sessão do Chat' }).click()
    const modal = window.getByTestId('chat-clear-session-modal')
    await expect(modal).toBeVisible()
    await expect(window.getByRole('dialog')).toHaveAttribute(
      'aria-describedby',
      'chat-clear-description'
    )
    await expect(window.getByTestId('chat-clear-session-cancel')).toBeFocused()
    await window.getByTestId('chat-clear-session-cancel').click()
    await expect(modal).toBeHidden()
    await expect.poll(cookieState).toEqual({ chat: 1, hub: 1 })

    // Esc também fecha e devolve o foco ao botão que abriu o menu (o item do
    // menu some antes do modal; o foco volta ao "Mais opções").
    await openClearModal()
    await expect(modal).toBeVisible()
    await window.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await expect(window.getByTestId('chat-options-toggle')).toBeFocused()
    await expect.poll(cookieState).toEqual({ chat: 1, hub: 1 })

    // 3) IPC direto: limpa a partição e zera `lastPath` sem depender do reload
    //    do renderer (prova determinística do store).
    const directClear = await window.evaluate(async () => {
      const api = (
        window as unknown as {
          api: {
            clearChatSession: () => Promise<{ ok: boolean; error?: string }>
            getChatPreferences: () => Promise<{ lastPath: string }>
          }
        }
      ).api
      const result = await api.clearChatSession()
      const preferences = await api.getChatPreferences()
      return { result, preferences }
    })
    expect(directClear.result).toEqual({ ok: true })
    expect(directClear.preferences).toMatchObject({ lastPath: '' })
    await expect.poll(cookieState).toEqual({ chat: 0, hub: 1 })

    // 4) Re-semeia e limpa pelo modal: a UI mostra "Limpando…", recria o
    //    <webview> em CHAT_URL e os cookies do Chat somem — os do Hub ficam.
    expect(await seedSession('kolnd-e2e-chat-storage')).toEqual({ chat: 1 })
    const uiRoom = '/rooms/kolnd-e2e-clear-ui'
    await pushRoom(uiRoom)

    await openClearModal()
    const confirm = window.getByTestId('chat-clear-session-confirm')
    await confirm.click()
    await expect(modal).toBeHidden({ timeout: 30_000 })
    await expect(window.getByTestId('chat-webview')).toHaveAttribute('src', CHAT_URL)
    await expect.poll(cookieState, { timeout: 30_000 }).toEqual({ chat: 0, hub: 1 })

    // O guest recriado não herda o localStorage de teste da partição limpa.
    const recreated = await waitForChatGuest(electronApp)
    expect(recreated).not.toBeNull()
    const stored = await electronApp.evaluate(
      async ({ webContents }, args) => {
        const [id, key] = args as [number, string]
        const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
        if (!guest || guest.isDestroyed()) return null
        return (await guest.executeJavaScript(`localStorage.getItem(${JSON.stringify(key)})`)) as
          string | null
      },
      [recreated!.id, 'kolnd-e2e-chat-storage'] as [number, string]
    )
    expect(stored).toBeNull()
  } finally {
    await electronApp
      .evaluate(({ session }) => {
        const chatSession = session.fromPartition(CHAT_PARTITION)
        const hubSession = session.defaultSession
        return Promise.all([
          chatSession.cookies.remove('https://golive.nemtudo.me/', 'kolnd-e2e-chat-cookie'),
          hubSession.cookies.remove('https://example.com/', 'kolnd-e2e-hub-cookie')
        ])
      })
      .catch(() => undefined)
    await electronApp.close().catch(() => {
      try {
        electronApp.process().kill()
      } catch {
        // processo já encerrado
      }
    })
  }
})

test('chat: WhatsApp Web abre em aba própria, mantém os dois guests e não mistura badges', async () => {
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
    const chatNav = nav('Chat')
    await chatNav.click()
    await expect(window.getByTestId('chat-root')).toBeVisible()

    const golive = await waitForChatGuest(electronApp, { kind: 'golive' })
    expect(golive).not.toBeNull()

    // 1) Menu → WhatsApp Web: barra de abas aparece e abre a aba do WhatsApp.
    await window.getByTestId('chat-options-toggle').click()
    await window.getByTestId('chat-options-whatsapp').click()
    await expect(window.getByTestId('chat-tabbar')).toBeVisible()
    await expect(window.getByTestId('chat-tab-whatsapp')).toHaveAttribute('aria-selected', 'true')
    // O menu de checkboxes fica aberto; fecha para não cobrir as abas.
    await window.keyboard.press('Escape')

    // O guest do WhatsApp nasce com a partição e a URL oficiais, e tem nome
    // acessível próprio (não reutiliza o host do Go Live).
    const whatsAppView = window.getByTestId('chat-whatsapp-webview')
    await expect(whatsAppView).toHaveAttribute('partition', WHATSAPP_PARTITION)
    await expect(whatsAppView).toHaveAttribute('src', WHATSAPP_URL)
    await expect(whatsAppView).toHaveAttribute('title', 'WhatsApp Web')
    await expect(whatsAppView).toHaveAttribute('aria-label', 'WhatsApp Web')

    /** Espera um guest da partição pedida aparecer e devolve o id. */
    const guestIdForPartition = async (partition: string): Promise<number | null> => {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        const id = await electronApp.evaluate(({ webContents, session }, target) => {
          const targetSession = session.fromPartition(target)
          const found = webContents
            .getAllWebContents()
            .find(
              (wc) =>
                wc.getType() === 'webview' && !wc.isDestroyed() && wc.session === targetSession
            )
          return found?.id ?? null
        }, partition)
        if (id !== null) return id
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      return null
    }

    const goliveId = await guestIdForPartition(CHAT_PARTITION)
    const whatsappId = await guestIdForPartition(WHATSAPP_PARTITION)
    expect(goliveId).not.toBeNull()
    expect(whatsappId).not.toBeNull()

    // 2) Alternar abas não recria nenhum dos dois WebContents.
    await window.getByTestId('chat-tab-golive').click()
    await expect(window.getByTestId('chat-tab-golive')).toHaveAttribute('aria-selected', 'true')
    await expect(window.getByTestId('chat-golive-panel')).toHaveAttribute('aria-hidden', 'false')
    await expect(window.getByTestId('chat-whatsapp-panel')).toHaveAttribute('aria-hidden', 'true')
    await window.getByTestId('chat-tab-whatsapp').click()
    await expect(window.getByTestId('chat-tab-whatsapp')).toHaveAttribute('aria-selected', 'true')

    const alive = await electronApp.evaluate(
      ({ webContents }, ids) => {
        const [goliveGuestId, whatsappGuestId] = ids as [number, number]
        const guests = webContents
          .getAllWebContents()
          .filter((wc) => wc.getType() === 'webview' && !wc.isDestroyed())
        const has = (id: number): boolean => guests.some((wc) => wc.id === id)
        return {
          count: guests.length,
          goliveAlive: has(goliveGuestId),
          whatsappAlive: has(whatsappGuestId)
        }
      },
      [goliveId!, whatsappId!] as [number, number]
    )
    expect(alive).toEqual({ count: 2, goliveAlive: true, whatsappAlive: true })

    // 3) Título do WhatsApp vira badge NA ABA; o badge do Go Live (topbar) não
    //    muda. Mesma injeção do teste de não lidas do Go Live.
    const lockedTitle = await electronApp.evaluate(async ({ webContents }, id) => {
      const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
      if (!guest || guest.isDestroyed()) return false
      try {
        return (await guest.executeJavaScript(`(() => {
            const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'title')
            if (!desc || !desc.get || !desc.set) return false
            window.__kolndE2eTitle = document.title
            Object.defineProperty(document, 'title', {
              configurable: true,
              get() { return desc.get.call(this) },
              set(value) {
                if (value !== window.__kolndE2eTitle) return
                desc.set.call(this, value)
              }
            })
            return true
          })()`)) as boolean
      } catch {
        return false
      }
    }, whatsappId!)
    expect(lockedTitle).toBe(true)

    const setWhatsAppTitle = (title: string): Promise<boolean> =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const [id, nextTitle] = args as [number, string]
          const guest = webContents.getAllWebContents().find((wc) => wc.id === id)
          if (!guest || guest.isDestroyed()) return false
          try {
            await guest.executeJavaScript(
              `(() => {
                window.__kolndE2eTitle = ${JSON.stringify(nextTitle)}
                document.title = window.__kolndE2eTitle
                return document.title
              })()`
            )
            return true
          } catch {
            return false
          }
        },
        [whatsappId!, title] as [number, string]
      )

    await expect
      .poll(
        async () => {
          await setWhatsAppTitle('(3) WhatsApp')
          return await window
            .getByTestId('chat-whatsapp-tab-badge')
            .textContent()
            .catch(() => null)
        },
        { timeout: 15_000 }
      )
      .toBe('3')
    // O contador do WhatsApp nunca vai para o badge do item Chat na topbar.
    expect(await chatNav.getAttribute('aria-label')).toBeNull()
    await expect(chatNav.getByTestId('chat-unread-badge')).toHaveCount(0)

    // 4) Desligar no menu remove o guest do WhatsApp e volta para o Go Live.
    await window.getByTestId('chat-options-toggle').click()
    await window.getByTestId('chat-options-whatsapp').click()
    await expect(window.getByTestId('chat-tabbar')).toHaveCount(0)
    await expect(window.getByTestId('chat-whatsapp-webview')).toHaveCount(0)
    await expect(window.getByTestId('chat-tab-golive')).toHaveCount(0)
    await expect(window.getByTestId('chat-webview')).toBeVisible()
    await expect(window.getByTestId('chat-golive-panel')).toHaveAttribute('aria-hidden', 'false')
    await window.keyboard.press('Escape')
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
