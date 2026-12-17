import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcContext } from '../ipc/lifecycle'
import type { OrganizerState } from '../../shared/organizador'

const mocks = vi.hoisted(() => ({
  sendUiCommandToAbsolem: vi.fn(),
  launchApp: vi.fn(),
  getConfigSnapshot: vi.fn(),
  isStoreAvailable: vi.fn(() => true),
  isAnyUninstallInProgress: vi.fn(() => false),
  collectHwSnapshot: vi.fn(),
  getState: vi.fn<() => OrganizerState>()
}))

vi.mock('electron', () => {
  const mod = {
    app: { getVersion: () => '1.4.0', getPath: () => 'C:\\temp', once: vi.fn(), quit: vi.fn() },
    BrowserWindow: vi.fn(),
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1 }) },
    shell: { openPath: vi.fn() }
  }
  return { default: mod, ...mod }
})

vi.mock('../logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

vi.mock('../appUpdates', () => ({ checkForUpdate: vi.fn(), installUpdate: vi.fn() }))
vi.mock('../bigPicture', () => ({
  enterBigPicture: vi.fn(),
  exitBigPicture: vi.fn(),
  getBigPictureStatus: vi.fn(() => ({ active: false }))
}))
vi.mock('../displaySettings', () => ({
  confirmDisplayChange: vi.fn(),
  readDisplayInfo: vi.fn(),
  setDisplayResolution: vi.fn(),
  setDisplayScale: vi.fn()
}))
vi.mock('../focusMode', () => ({
  applyFocusAutoExit: vi.fn(),
  applyFocusModeActive: vi.fn(),
  getFocusModeStatus: vi.fn(() => ({ ativo: false, sairNoFimDoJogo: false }))
}))
vi.mock('../games', () => ({ getGames: vi.fn(() => []), launchGame: vi.fn(), stopGame: vi.fn() }))
vi.mock('../hud', () => ({
  getHudStatus: vi.fn(() => ({ config: { visible: false } })),
  setHudVisibleFromControl: vi.fn(),
  toggleHudFromControl: vi.fn()
}))
vi.mock('../powerSchedule', () => ({
  cancelShutdown: vi.fn(),
  scheduleShutdown: vi.fn(),
  shutdownNow: vi.fn()
}))
vi.mock('../ramMonitor', () => ({ collectRamSnapshot: vi.fn() }))
vi.mock('../ramOptimizer', () => ({ purgeStandbyMemory: vi.fn(), trimWorkingSets: vi.fn() }))

vi.mock('./uiCommandClient', () => ({
  sendUiCommandToAbsolem: mocks.sendUiCommandToAbsolem
}))

vi.mock('../appLifecycle', () => ({
  launchApp: mocks.launchApp,
  stopApp: vi.fn()
}))

vi.mock('../store', () => ({
  getConfigSnapshot: mocks.getConfigSnapshot,
  isStoreAvailable: mocks.isStoreAvailable
}))

vi.mock('../uninstaller', () => ({
  isAnyUninstallInProgress: mocks.isAnyUninstallInProgress
}))

vi.mock('../hwmon', () => ({
  collectHwSnapshot: mocks.collectHwSnapshot
}))

vi.mock('../ipc/organizador', () => ({
  createOrganizadorIpcDomain: () => ({
    getState: mocks.getState
  })
}))

import { createControlActions } from './actions'

function makeContext(absolemStatus: 'running' | 'stopped' = 'stopped'): IpcContext {
  return {
    getMainWindow: () => null,
    processManager: {
      getAllStatus: () => ({}),
      getStatus: () => ({ status: absolemStatus })
    }
  } as unknown as IpcContext
}

function makeOrganizerState(): OrganizerState {
  return {
    frentes: [
      { id: 'f1', nome: 'Trabalho', kind: 'trabalho', ativa: true },
      { id: 'f2', nome: 'Pessoal', kind: 'pessoal', ativa: true }
    ],
    marcos: [
      {
        id: 'm1',
        frenteId: 'f1',
        titulo: 'Marco 1',
        status: 'aberto',
        alvoEm: null,
        criadoEm: '2026-01-01T00:00:00.000Z',
        atualizadoEm: '2026-01-01T00:00:00.000Z'
      }
    ],
    tarefas: [
      {
        id: 't1',
        titulo: 'Tarefa 1',
        descricao: 'Descrição longa 1',
        lista: 'backlog',
        ordem: 0,
        frenteId: 'f1',
        prioridade: 'alta',
        milestoneId: 'm1',
        prazoEm: null,
        tags: ['api'],
        origem: 'manual',
        versao: 1,
        movidaEm: '2026-01-01T00:00:00.000Z',
        criadaEm: '2026-01-01T00:00:00.000Z',
        atualizadaEm: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 't2',
        titulo: 'Tarefa 2',
        descricao: 'Descrição longa 2',
        lista: 'executando',
        ordem: 0,
        frenteId: 'f1',
        prioridade: 'media',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'absolem',
        versao: 2,
        movidaEm: '2026-01-02T00:00:00.000Z',
        criadaEm: '2026-01-02T00:00:00.000Z',
        atualizadaEm: '2026-01-02T00:00:00.000Z'
      },
      {
        id: 't3',
        titulo: 'Tarefa 3',
        descricao: 'Descrição longa 3',
        lista: 'finalizado',
        ordem: 0,
        frenteId: 'f2',
        prioridade: 'baixa',
        milestoneId: null,
        prazoEm: null,
        tags: [],
        origem: 'manual',
        versao: 1,
        movidaEm: '2026-01-03T00:00:00.000Z',
        criadaEm: '2026-01-03T00:00:00.000Z',
        atualizadaEm: '2026-01-03T00:00:00.000Z'
      }
    ],
    planos: [
      {
        data: '2026-01-01',
        blocos: [],
        mitTaskId: null,
        criadoEm: '2026-01-01T00:00:00.000Z',
        atualizadoEm: '2026-01-01T00:00:00.000Z'
      }
    ],
    revisoesDiarias: [
      {
        data: '2026-01-01',
        planejadas: 2,
        concluidas: 1,
        taxaConclusao: 0.5,
        gargalos: [],
        mitProximoDiaTaskId: null,
        observacoes: '',
        criadoEm: '2026-01-01T00:00:00.000Z'
      }
    ],
    revisoesSemanais: [
      {
        semanaInicio: '2026-01-01',
        porFrente: [],
        tarefasTravadas: [],
        criadoEm: '2026-01-01T00:00:00.000Z'
      }
    ]
  }
}

describe('control actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.sendUiCommandToAbsolem.mockResolvedValue({ ok: true })
    mocks.launchApp.mockReturnValue({ success: true })
    mocks.getConfigSnapshot.mockReturnValue({
      apps: [{ id: 'absolem', name: 'Absolem', command: 'absolem.exe' }]
    })
    mocks.collectHwSnapshot.mockResolvedValue({ cpu: { tempC: 55 }, gpu: null })
    mocks.getState.mockReturnValue(makeOrganizerState())
  })

  it('não rotaciona tokens em comandos UI e rotaciona apenas no app.launch do Absolem', async () => {
    const nonRotatingEnv = { ABSOLEM_CONTROL_PIPE: 'pipe', ABSOLEM_CONTROL_TOKEN: 'tok-1' }
    const rotatedEnv = {
      KOLND_HUB_CONTROL_PIPE: 'hub-pipe',
      KOLND_HUB_CONTROL_TOKEN: 'tok-2',
      ABSOLEM_CONTROL_PIPE: 'pipe',
      ABSOLEM_CONTROL_TOKEN: 'tok-2'
    }
    const getAbsolemEnv = vi.fn(() => nonRotatingEnv)
    const rotateAbsolemEnv = vi.fn(() => rotatedEnv)

    const actions = createControlActions(makeContext('stopped'), {
      version: '1.4.0',
      getCurrentPage: () => 'dashboard',
      getAbsolemEnv,
      rotateAbsolemEnv
    })

    await actions.execute('page.open', { page: 'absolem' })
    await actions.execute('page.open', { page: 'organizador' })
    await actions.execute('settings.open', { section: 'atalhos' })
    await actions.execute('library.canRun')

    expect(getAbsolemEnv).toHaveBeenCalledTimes(4)
    expect(rotateAbsolemEnv).not.toHaveBeenCalled()

    await actions.execute('app.launch', { appId: 'absolem' })

    expect(rotateAbsolemEnv).toHaveBeenCalledTimes(1)
    expect(mocks.launchApp).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ appId: 'absolem', env: rotatedEnv })
    )
  })

  it('recusa page.open com página proibida', async () => {
    const actions = createControlActions(makeContext(), {
      version: '1.4.0',
      getCurrentPage: () => 'dashboard'
    })

    await expect(actions.execute('page.open', { page: 'chat' })).rejects.toThrow('Página inválida.')
  })

  it('hwmon.get retorna snapshot de hardware', async () => {
    const actions = createControlActions(makeContext(), {
      version: '1.4.0',
      getCurrentPage: () => 'dashboard'
    })

    const result = await actions.execute('hwmon.get')
    expect(result).toEqual({ cpu: { tempC: 55 }, gpu: null })
  })

  it('organizer.get mantém retrocompatibilidade sem params e suporta filtros/paginação/compact', async () => {
    const actions = createControlActions(makeContext(), {
      version: '1.4.0',
      getCurrentPage: () => 'dashboard'
    })

    const full = await actions.execute('organizer.get')
    expect(full).toEqual(makeOrganizerState())

    const filtered = (await actions.execute('organizer.get', {
      frenteId: 'f1',
      includeArchived: false,
      limit: 1,
      offset: 0,
      compact: true
    })) as OrganizerState & { totalTarefas: number; hasMore: boolean }

    expect(filtered.totalTarefas).toBe(2)
    expect(filtered.hasMore).toBe(true)
    expect(filtered.tarefas).toHaveLength(1)
    expect(filtered.tarefas[0].id).toBe('t1')
    expect(filtered.tarefas[0].descricao).toBe('')
    expect(filtered.planos).toEqual([])
    expect(filtered.revisoesDiarias).toEqual([])
    expect(filtered.revisoesSemanais).toEqual([])

    const page2 = (await actions.execute('organizer.get', {
      frenteId: 'f1',
      limit: 1,
      offset: 1
    })) as OrganizerState & { totalTarefas: number; hasMore: boolean }

    expect(page2.totalTarefas).toBe(2)
    expect(page2.hasMore).toBe(false)
    expect(page2.tarefas).toHaveLength(1)
    expect(page2.tarefas[0].id).toBe('t2')
    expect(page2.tarefas[0].descricao).toBe('Descrição longa 2')
  })

  it('organizer.get rejeita parâmetros inválidos', async () => {
    const actions = createControlActions(makeContext(), {
      version: '1.4.0',
      getCurrentPage: () => 'dashboard'
    })

    await expect(actions.execute('organizer.get', { limit: 0 })).rejects.toThrow(
      'Parâmetro limit inválido.'
    )
    await expect(actions.execute('organizer.get', { lista: 'invalida' })).rejects.toThrow(
      'Parâmetro lista inválido.'
    )
    await expect(actions.execute('organizer.get', { desconhecido: 1 })).rejects.toThrow(
      'Parâmetro não suportado: desconhecido.'
    )
  })
})
