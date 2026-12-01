import { describe, expect, it } from 'vitest'
import { getSystemInfo, type SystemInfoDeps } from './systemInfo'

const TOTAL_MEMORY = 34_359_738_368
const FREE_MEMORY = 8_589_934_592

function deps(overrides: Partial<SystemInfoDeps> = {}): SystemInfoDeps {
  return {
    platform: 'win32',
    release: '10.0.26100',
    arch: 'x64',
    hostname: 'PC-KOLND',
    cpus: () => [
      { model: 'AMD Ryzen 7 5800X 8-Core Processor', speed: 3_800 },
      { model: 'AMD Ryzen 7 5800X 8-Core Processor', speed: 3_800 }
    ],
    totalmem: () => TOTAL_MEMORY,
    freemem: () => FREE_MEMORY,
    uptime: () => 123_456.9,
    statfs: async () => ({ bsize: 4_096, blocks: 1_000, bfree: 400, bavail: 300 }),
    diskRoots: ['C:\\'],
    listGpus: async () => [
      'NVIDIA GeForce RTX 4060',
      'NVIDIA GeForce RTX 4060',
      'Intel UHD Graphics 770'
    ],
    ...overrides
  }
}

describe('getSystemInfo', () => {
  it('retrata SO, CPU, memória, disco e GPU sem repetir modelos', async () => {
    const info = await getSystemInfo(deps())

    expect(info.os).toEqual({
      platform: 'win32',
      release: '10.0.26100',
      arch: 'x64',
      hostname: 'PC-KOLND'
    })
    expect(info.cpu).toEqual({
      model: 'AMD Ryzen 7 5800X 8-Core Processor',
      cores: 2,
      speedMHz: 3_800
    })
    expect(info.memory).toEqual({
      totalBytes: TOTAL_MEMORY,
      freeBytes: FREE_MEMORY,
      usedBytes: TOTAL_MEMORY - FREE_MEMORY
    })
    expect(info.uptimeSeconds).toBe(123_456)
    expect(info.disks).toEqual([{ mount: 'C:\\', totalBytes: 4_096_000, freeBytes: 1_228_800 }])
    expect(info.gpu).toEqual(['NVIDIA GeForce RTX 4060', 'Intel UHD Graphics 770'])
  })

  it('funciona sem statfs e com lista de GPU indisponível', async () => {
    const info = await getSystemInfo(
      deps({ statfs: undefined, listGpus: undefined, diskRoots: ['C:\\'] })
    )

    expect(info.disks).toEqual([])
    expect(info.gpu).toEqual([])
  })

  it('ignora falha de statfs e de GPU sem derrubar o diagnóstico', async () => {
    const info = await getSystemInfo(
      deps({
        statfs: async () => {
          throw new Error('sem permissão')
        },
        listGpus: async () => {
          throw new Error('timeout')
        }
      })
    )

    expect(info.disks).toEqual([])
    expect(info.gpu).toEqual([])
    expect(info.os.hostname).toBe('PC-KOLND')
  })

  it('lida com CPU ausente, memória inválida e uptime negativo', async () => {
    const info = await getSystemInfo(
      deps({
        cpus: () => [],
        totalmem: () => Number.NaN,
        freemem: () => -1,
        uptime: () => -5
      })
    )

    expect(info.cpu).toEqual({ model: 'desconhecido', cores: 0 })
    expect(info.memory).toEqual({ totalBytes: 0, freeBytes: 0, usedBytes: 0 })
    expect(info.uptimeSeconds).toBe(0)
  })
})
