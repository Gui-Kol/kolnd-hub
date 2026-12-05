import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SaudeAmostra } from '../shared/saudeTendencia'

const estado = vi.hoisted(() => ({
  instances: [] as Array<{
    options: { title?: string; body?: string }
    on: ReturnType<typeof vi.fn>
    show: ReturnType<typeof vi.fn>
  }>,
  supported: true,
  isAnyUninstallInProgress: vi.fn(() => false),
  shouldSuppressHubNotification: vi.fn(() => false)
}))

vi.mock('electron', () => ({
  Notification: class {
    static isSupported(): boolean {
      return estado.supported
    }
    options: { title?: string; body?: string }
    on = vi.fn()
    show = vi.fn()
    constructor(options: { title?: string; body?: string }) {
      this.options = options
      estado.instances.push(this)
    }
  }
}))
vi.mock('./uninstaller', () => ({
  isAnyUninstallInProgress: estado.isAnyUninstallInProgress
}))
vi.mock('./focusMode', () => ({
  shouldSuppressHubNotification: estado.shouldSuppressHubNotification
}))
vi.mock('./store', () => ({
  getSaudeAlertas: vi.fn(),
  getSaudeHistory: vi.fn(),
  setSaudeAlertasPrefs: vi.fn()
}))

import {
  abrirSaudeNoClique,
  avaliarAlertasAgora,
  deveNotificarSaude,
  mostrarAlertasSaude,
  secaoAlertaSaude,
  textoAlertaSaude
} from './saudeAlerts'

const AGORA = new Date(2026, 11, 4, 12, 0, 0).getTime()

function amostra(at = AGORA): SaudeAmostra {
  return {
    at: new Date(at).toISOString(),
    cpuTempC: 90,
    gpuTempC: null,
    ramUsedPercent: 40,
    discos: []
  }
}

function fakeWindow() {
  return {
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() }
  }
}

beforeEach(() => {
  estado.instances.length = 0
  estado.supported = true
  estado.isAnyUninstallInProgress.mockReturnValue(false)
  estado.shouldSuppressHubNotification.mockReturnValue(false)
  vi.clearAllMocks()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('deveNotificarSaude', () => {
  const base = {
    tipos: ['cpu-temp-alta'] as const,
    uninstallInProgress: false,
    focusSuppressed: false,
    supported: true
  }

  it('só notifica com tipo, suporte, sem desinstalação e sem foco', () => {
    expect(deveNotificarSaude({ ...base, tipos: [] })).toBe(false)
    expect(deveNotificarSaude({ ...base, uninstallInProgress: true })).toBe(false)
    expect(deveNotificarSaude({ ...base, focusSuppressed: true })).toBe(false)
    expect(deveNotificarSaude({ ...base, supported: false })).toBe(false)
    expect(deveNotificarSaude({ ...base })).toBe(true)
  })
})

describe('textoAlertaSaude / secaoAlertaSaude', () => {
  it('agrega os tipos no mesmo corpo, em pt-BR e sem dado pessoal', () => {
    const { title, body } = textoAlertaSaude([
      'cpu-temp-alta',
      'disco-desgaste-critico',
      'disco-livre-baixo'
    ])
    expect(title).toContain('Saúde')
    expect(body).toContain('CPU')
    expect(body).toContain('desgaste crítico')
    expect(body).toContain('pouco espaço livre')
    expect(body).not.toMatch(/serial|Samsung|Windows|usuário|IP/i)
  })

  it('disco leva a Discos; só CPU/GPU leva à Visão geral', () => {
    expect(secaoAlertaSaude(['cpu-temp-alta'])).toBe('visao')
    expect(secaoAlertaSaude(['gpu-temp-alta', 'cpu-temp-alta'])).toBe('visao')
    expect(secaoAlertaSaude(['disco-livre-baixo'])).toBe('discos')
    expect(secaoAlertaSaude(['cpu-temp-alta', 'disco-desgaste-alto'])).toBe('discos')
  })
})

describe('abrirSaudeNoClique', () => {
  it('mostra, foca e envia saude:open com a seção certa', () => {
    const win = fakeWindow()
    abrirSaudeNoClique(['disco-desgaste-alto'], win)
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
    expect(win.webContents.send).toHaveBeenCalledWith('saude:open', { section: 'discos' })

    const win2 = fakeWindow()
    abrirSaudeNoClique(['cpu-temp-alta'], win2)
    expect(win2.webContents.send).toHaveBeenCalledWith('saude:open', { section: 'visao' })
  })

  it('sem janela ou com envio falhando não lança', () => {
    expect(() => abrirSaudeNoClique(['cpu-temp-alta'], null)).not.toThrow()
    const win = fakeWindow()
    win.webContents.send.mockImplementation(() => {
      throw new Error('janela fechando')
    })
    expect(() => abrirSaudeNoClique(['cpu-temp-alta'], win)).not.toThrow()
  })
})

describe('mostrarAlertasSaude', () => {
  it('exibe uma notificação agregada e registra o clique', () => {
    const win = fakeWindow()
    expect(mostrarAlertasSaude(['cpu-temp-alta', 'gpu-temp-alta'], () => win as never)).toBe(true)
    expect(estado.instances).toHaveLength(1)
    expect(estado.instances[0].options.body).toContain('CPU')
    expect(estado.instances[0].options.body).toContain('GPU')

    const handler = estado.instances[0].on.mock.calls[0][1] as () => void
    handler()
    expect(win.webContents.send).toHaveBeenCalledWith('saude:open', { section: 'visao' })
  })

  it('não exibe durante desinstalação, foco ou sem suporte', () => {
    estado.isAnyUninstallInProgress.mockReturnValue(true)
    expect(mostrarAlertasSaude(['cpu-temp-alta'])).toBe(false)
    estado.isAnyUninstallInProgress.mockReturnValue(false)

    estado.shouldSuppressHubNotification.mockReturnValue(true)
    expect(mostrarAlertasSaude(['cpu-temp-alta'])).toBe(false)
    estado.shouldSuppressHubNotification.mockReturnValue(false)

    estado.supported = false
    expect(mostrarAlertasSaude(['cpu-temp-alta'])).toBe(false)
    expect(estado.instances).toHaveLength(0)
  })

  it('lista vazia não exibe nada', () => {
    expect(mostrarAlertasSaude([])).toBe(false)
    expect(estado.instances).toHaveLength(0)
  })
})

describe('avaliarAlertasAgora', () => {
  const prefs = { habilitado: true, estados: {} }

  it('retorna cedo em desinstalação, alertas desligados ou sem histórico', () => {
    expect(
      avaliarAlertasAgora({
        isUninstallInProgress: () => true,
        getPrefs: () => prefs,
        getHistory: () => [amostra()],
        now: () => AGORA
      })
    ).toBe(false)
    expect(
      avaliarAlertasAgora({
        getPrefs: () => ({ habilitado: false, estados: {} }),
        getHistory: () => [amostra()],
        now: () => AGORA
      })
    ).toBe(false)
    expect(
      avaliarAlertasAgora({ getPrefs: () => prefs, getHistory: () => [], now: () => AGORA })
    ).toBe(false)
  })

  it('ignora amostra mais velha que 60 minutos', () => {
    const save = vi.fn(() => true)
    const notify = vi.fn()
    expect(
      avaliarAlertasAgora({
        getPrefs: () => prefs,
        getHistory: () => [amostra(AGORA - 61 * 60_000)],
        savePrefs: save,
        notify,
        now: () => AGORA
      })
    ).toBe(false)
    expect(save).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('persiste o estado e notifica a condição da amostra recente', () => {
    const save = vi.fn(() => true)
    const notify = vi.fn()
    expect(
      avaliarAlertasAgora({
        getPrefs: () => prefs,
        getHistory: () => [amostra(AGORA - 5 * 60_000)],
        savePrefs: save,
        notify,
        now: () => AGORA
      })
    ).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(['cpu-temp-alta'])
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(notify.mock.invocationCallOrder[0])
  })

  it('se o save falhar, não notifica', () => {
    const notify = vi.fn()
    expect(
      avaliarAlertasAgora({
        getPrefs: () => prefs,
        getHistory: () => [amostra(AGORA - 60_000)],
        savePrefs: () => false,
        notify,
        now: () => AGORA
      })
    ).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  })
})
