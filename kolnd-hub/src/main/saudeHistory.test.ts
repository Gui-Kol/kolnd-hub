import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HwSnapshot } from '../shared/hwmon'
import type { SaudeDiscosSnapshot } from '../shared/saude-discos'
import type { SaudeAlertaTipo, SaudeAlertasPrefs, SaudeAmostra } from '../shared/saudeTendencia'

const mocks = vi.hoisted(() => ({
  appendSaudeHistorySample: vi.fn(),
  getSaudeAlertas: vi.fn(),
  setSaudeAlertasPrefs: vi.fn(),
  isAnyUninstallInProgress: vi.fn(() => false),
  isGameSuspended: vi.fn(() => false),
  recordSkippedWork: vi.fn(),
  collectHwSnapshot: vi.fn(),
  getSaudeDiscos: vi.fn()
}))

vi.mock('electron', () => ({}))
vi.mock('./store', () => ({
  appendSaudeHistorySample: mocks.appendSaudeHistorySample,
  getSaudeAlertas: mocks.getSaudeAlertas,
  setSaudeAlertasPrefs: mocks.setSaudeAlertasPrefs
}))
vi.mock('./uninstaller', () => ({
  isAnyUninstallInProgress: mocks.isAnyUninstallInProgress
}))
vi.mock('./gameSuspension', () => ({
  isGameSuspended: mocks.isGameSuspended,
  onGameSuspensionChange: vi.fn(() => () => undefined),
  recordSkippedWork: mocks.recordSkippedWork
}))
vi.mock('./hwmon', () => ({ collectHwSnapshot: mocks.collectHwSnapshot }))
vi.mock('./saude-discos', () => ({ getSaudeDiscos: mocks.getSaudeDiscos }))

import {
  amostraDeSnapshots,
  registrarSnapshotAdmin,
  resetSaudeHistorySamplerForTests,
  runSaudeSampleTick,
  startSaudeHistorySampler,
  stopSaudeHistorySampler
} from './saudeHistory'

const AGORA = new Date(2026, 11, 4, 12, 0, 0).getTime()

function hw(cpu = 60, gpu: number | null = 55): HwSnapshot {
  return {
    cpu: { tempC: cpu },
    gpu: { tempC: gpu },
    ram: { usedPercent: 42 }
  } as unknown as HwSnapshot
}

function snapshot(source: 'basic' | 'admin' = 'basic'): SaudeDiscosSnapshot {
  return {
    supported: true,
    at: new Date(AGORA).toISOString(),
    source,
    disks: [
      {
        id: '0',
        nome: 'Samsung SSD 990 PRO',
        tipo: 'nvme',
        saude: 'ok',
        saudeDetalhe: 'Healthy',
        tamanhoBytes: { valor: 1_000 },
        desgaste:
          source === 'admin' ? { valor: 12 } : { valor: null, motivo: 'requer administrador' },
        horasLigado: { valor: null, motivo: 'requer administrador' },
        temperaturaC:
          source === 'admin' ? { valor: 38 } : { valor: null, motivo: 'requer administrador' },
        errosLeitura: { valor: null },
        errosEscrita: { valor: null },
        volumes: [
          {
            letra: 'C:',
            rotulo: 'Windows',
            sistemaArquivos: 'NTFS',
            tamanhoBytes: { valor: 1_000 },
            livreBytes: { valor: 400 },
            livrePercent: { valor: 40 },
            tipoUnidade: 'Fixed'
          },
          {
            letra: null,
            rotulo: 'Sem letra',
            sistemaArquivos: 'NTFS',
            tamanhoBytes: { valor: 10 },
            livreBytes: { valor: 5 },
            livrePercent: { valor: 50 },
            tipoUnidade: 'Fixed'
          }
        ]
      }
    ]
  } as unknown as SaudeDiscosSnapshot
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isAnyUninstallInProgress.mockReturnValue(false)
  mocks.isGameSuspended.mockReturnValue(false)
  mocks.getSaudeAlertas.mockReturnValue({ habilitado: false, estados: {} })
  mocks.setSaudeAlertasPrefs.mockReturnValue(true)
  mocks.appendSaudeHistorySample.mockReturnValue(true)
  mocks.collectHwSnapshot.mockResolvedValue(hw())
  mocks.getSaudeDiscos.mockResolvedValue(snapshot('basic'))
})

afterEach(() => {
  resetSaudeHistorySamplerForTests()
  vi.clearAllMocks()
})

describe('amostraDeSnapshots', () => {
  it('copia só os campos permitidos (sem nome, rótulo, serial ou sistema de arquivos)', () => {
    const amostra = amostraDeSnapshots(hw(70, 61), snapshot('admin'), AGORA)
    expect(amostra).toMatchObject({
      at: new Date(AGORA).toISOString(),
      cpuTempC: 70,
      gpuTempC: 61,
      ramUsedPercent: 42
    })
    expect(amostra.discos[0]).toMatchObject({
      id: '0',
      saude: 'ok',
      desgaste: 12,
      temperaturaC: 38,
      volumes: [{ letra: 'C:', livrePercent: 40 }]
    })
    const json = JSON.stringify(amostra)
    expect(json).not.toContain('Samsung')
    expect(json).not.toContain('Windows')
    expect(json).not.toContain('NTFS')
    expect(json).not.toContain('Sem letra')
  })

  it('leitura básica mantém desgaste/temperatura nulos mesmo se vierem preenchidos', () => {
    const amostra = amostraDeSnapshots(hw(), snapshot('basic'), AGORA)
    expect(amostra.discos[0].desgaste).toBeNull()
    expect(amostra.discos[0].temperaturaC).toBeNull()
  })

  it('valores ausentes do hwmon continuam null (nunca 0)', () => {
    const amostra = amostraDeSnapshots(hw(60, null), snapshot('basic'), AGORA)
    expect(amostra.gpuTempC).toBeNull()
  })
})

describe('runSaudeSampleTick', () => {
  it('grava a amostra no caminho feliz', async () => {
    const append = vi.fn<(amostra: SaudeAmostra) => boolean>(() => true)
    expect(await runSaudeSampleTick({ append, now: () => AGORA })).toBe(true)
    expect(append).toHaveBeenCalledTimes(1)
    expect(append.mock.calls[0][0]).toMatchObject({ cpuTempC: 60, ramUsedPercent: 42 })
  })

  it('pula durante desinstalação sem coletar', async () => {
    mocks.isAnyUninstallInProgress.mockReturnValue(true)
    const append = vi.fn(() => true)
    expect(await runSaudeSampleTick({ append, now: () => AGORA })).toBe(false)
    expect(append).not.toHaveBeenCalled()
    expect(mocks.collectHwSnapshot).not.toHaveBeenCalled()
  })

  it('pula durante o jogo e registra o trabalho evitado', async () => {
    mocks.isGameSuspended.mockReturnValue(true)
    const append = vi.fn(() => true)
    expect(await runSaudeSampleTick({ append, now: () => AGORA })).toBe(false)
    expect(append).not.toHaveBeenCalled()
    expect(mocks.recordSkippedWork).toHaveBeenCalledWith('saude')
  })

  it('falha do hwmon descarta a amostra sem lançar', async () => {
    mocks.collectHwSnapshot.mockRejectedValue(new Error('sem driver'))
    const append = vi.fn(() => true)
    await expect(runSaudeSampleTick({ append, now: () => AGORA })).resolves.toBe(false)
    expect(append).not.toHaveBeenCalled()
  })

  it('falha dos discos também descarta a amostra', async () => {
    mocks.getSaudeDiscos.mockRejectedValue(new Error('powershell falhou'))
    const append = vi.fn(() => true)
    await expect(runSaudeSampleTick({ append, now: () => AGORA })).resolves.toBe(false)
    expect(append).not.toHaveBeenCalled()
  })

  it('alertas desligados não avaliam nem notificam', async () => {
    const save = vi.fn(() => true)
    const notify = vi.fn()
    await runSaudeSampleTick({ append: () => true, saveAlertPrefs: save, notify, now: () => AGORA })
    expect(save).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('alertas ligados: persiste o estado antes de notificar os tipos', async () => {
    mocks.collectHwSnapshot.mockResolvedValue(hw(90, 55))
    mocks.getSaudeAlertas.mockReturnValue({ habilitado: true, estados: {} })
    const save = vi.fn<(prefs: SaudeAlertasPrefs) => boolean>(() => true)
    const notify = vi.fn<(tipos: SaudeAlertaTipo[]) => void>()
    await runSaudeSampleTick({ append: () => true, saveAlertPrefs: save, notify, now: () => AGORA })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0]).toMatchObject({
      habilitado: true,
      estados: { 'cpu-temp-alta': { ativo: true } }
    })
    expect(notify).toHaveBeenCalledWith(['cpu-temp-alta'])
    // Ordem: o save acontece antes do notify.
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(notify.mock.invocationCallOrder[0])
  })

  it('se o save dos alertas falhar, não notifica', async () => {
    mocks.collectHwSnapshot.mockResolvedValue(hw(90, 55))
    mocks.getSaudeAlertas.mockReturnValue({ habilitado: true, estados: {} })
    const notify = vi.fn()
    await runSaudeSampleTick({
      append: () => true,
      saveAlertPrefs: () => false,
      notify,
      now: () => AGORA
    })
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('registrarSnapshotAdmin', () => {
  it('ignora leitura básica /UAC cancelado e grava só o snapshot admin', () => {
    const append = vi.fn<(amostra: SaudeAmostra) => boolean>(() => true)
    expect(registrarSnapshotAdmin(snapshot('basic'), { append, now: () => AGORA })).toBe(false)
    expect(append).not.toHaveBeenCalled()

    expect(registrarSnapshotAdmin(snapshot('admin'), { append, now: () => AGORA })).toBe(true)
    const amostra = append.mock.calls[0][0]
    expect(amostra.at).toBe(new Date(AGORA).toISOString())
    expect(amostra.cpuTempC).toBeNull()
    expect(amostra.discos[0]).toMatchObject({ id: '0', desgaste: 12, temperaturaC: 38 })
  })

  it('ignora snapshot com erro, não suportado ou sem `at`', () => {
    const append = vi.fn<(amostra: SaudeAmostra) => boolean>(() => true)
    expect(registrarSnapshotAdmin({ ...snapshot('admin'), error: 'cancelado' }, { append })).toBe(
      false
    )
    expect(registrarSnapshotAdmin({ ...snapshot('admin'), supported: false }, { append })).toBe(
      false
    )
    expect(registrarSnapshotAdmin({ ...snapshot('admin'), at: null }, { append })).toBe(false)
    expect(append).not.toHaveBeenCalled()
  })
})

describe('start/stop e retomada', () => {
  it('coleta no boot e novamente ao retomar do jogo; stop limpa o timer', async () => {
    const capturado: { listener: ((suspended: boolean) => void) | null } = { listener: null }
    const unsubscribe = vi.fn()
    const collectHw = vi.fn(async () => hw())
    const deps = {
      collectHw,
      getDiscos: async () => snapshot('basic'),
      append: () => true,
      now: () => AGORA,
      onGameSuspensionChange: (cb: (suspended: boolean) => void) => {
        capturado.listener = cb
        return unsubscribe
      }
    }

    startSaudeHistorySampler(deps)
    await flush()
    expect(collectHw).toHaveBeenCalledTimes(1)

    capturado.listener?.(true)
    await flush()
    expect(collectHw).toHaveBeenCalledTimes(1)

    capturado.listener?.(false)
    await flush()
    expect(collectHw).toHaveBeenCalledTimes(2)

    stopSaudeHistorySampler()
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('start é idempotente enquanto o timer está ativo', async () => {
    const collectHw = vi.fn(async () => hw())
    const deps = {
      collectHw,
      getDiscos: async () => snapshot('basic'),
      append: () => true,
      onGameSuspensionChange: () => () => undefined
    }
    startSaudeHistorySampler(deps)
    startSaudeHistorySampler(deps)
    await flush()
    expect(collectHw).toHaveBeenCalledTimes(1)
    stopSaudeHistorySampler()
  })
})
