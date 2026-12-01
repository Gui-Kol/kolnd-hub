/**
 * Informações do sistema para diagnóstico (task 06).
 *
 * Módulo puro: `os`, `fs.statfs` e a consulta de GPU são injetados. A GPU é
 * best-effort (`Get-CimInstance Win32_VideoController` no `instance.ts`); sem
 * resposta, a lista volta vazia em vez de inventar um modelo. Nada aqui altera
 * o computador.
 */

export interface SystemStatFs {
  bsize: number
  blocks: number
  bfree: number
  bavail: number
}

export interface SystemDiskInfo {
  mount: string
  totalBytes: number
  freeBytes: number
}

export interface SystemInfo {
  os: {
    platform: string
    release: string
    arch: string
    hostname: string
  }
  cpu: {
    model: string
    cores: number
    speedMHz?: number
  }
  memory: {
    totalBytes: number
    freeBytes: number
    usedBytes: number
  }
  uptimeSeconds: number
  disks: SystemDiskInfo[]
  gpu: string[]
}

export interface SystemInfoDeps {
  platform: string
  release: string
  arch: string
  hostname: string
  cpus: () => ReadonlyArray<{ model: string; speed: number }>
  totalmem: () => number
  freemem: () => number
  uptime: () => number
  /** Indisponível em runtime antigo: a lista de discos fica vazia. */
  statfs?: (path: string) => Promise<SystemStatFs>
  diskRoots?: string[]
  /** Best-effort; erro/timeout vira lista vazia. */
  listGpus?: () => Promise<string[]>
}

const MAX_GPUS = 5

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

async function readDisks(deps: SystemInfoDeps): Promise<SystemDiskInfo[]> {
  const roots = deps.diskRoots ?? []
  if (!deps.statfs || roots.length === 0) return []

  const disks: SystemDiskInfo[] = []
  for (const mount of roots) {
    try {
      const stats = await deps.statfs(mount)
      const totalBytes = nonNegative(stats.bsize * stats.blocks)
      const freeBytes = nonNegative(stats.bsize * stats.bavail)
      if (totalBytes > 0) disks.push({ mount, totalBytes, freeBytes })
    } catch {
      // Disco removido/sem permissão: segue com os demais.
    }
  }
  return disks
}

async function readGpus(deps: SystemInfoDeps): Promise<string[]> {
  if (!deps.listGpus) return []
  try {
    const names = (await deps.listGpus())
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
    return [...new Set(names)].slice(0, MAX_GPUS)
  } catch {
    return []
  }
}

/** Retrato somente leitura do SO, CPU, memória, discos e GPU. */
export async function getSystemInfo(deps: SystemInfoDeps): Promise<SystemInfo> {
  const cpus = deps.cpus()
  const totalBytes = nonNegative(deps.totalmem())
  const freeBytes = nonNegative(deps.freemem())
  const first = cpus[0]
  const speed =
    first && Number.isFinite(first.speed) && first.speed > 0 ? Math.round(first.speed) : undefined

  const [disks, gpu] = await Promise.all([readDisks(deps), readGpus(deps)])

  return {
    os: {
      platform: deps.platform,
      release: deps.release,
      arch: deps.arch,
      hostname: deps.hostname
    },
    cpu: {
      model: first?.model?.trim() || 'desconhecido',
      cores: cpus.length,
      ...(speed !== undefined ? { speedMHz: speed } : {})
    },
    memory: {
      totalBytes,
      freeBytes,
      usedBytes: Math.max(0, totalBytes - freeBytes)
    },
    uptimeSeconds: Math.max(0, Math.floor(deps.uptime())),
    disks,
    gpu
  }
}
