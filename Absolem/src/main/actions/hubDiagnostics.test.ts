import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

import { redactForLevel } from '../logger'
import {
  HUB_DATA_PATH_LABEL,
  HUB_LOG_MAX_BYTES,
  assertAllowedHubFile,
  getHubStatus,
  hubPaths,
  readHubConfigSummary,
  readHubLogTail,
  resolveAllowedHubFile,
  summarizeHubConfig
} from './hubDiagnostics'
import type { ProcessInfo } from './processes'

const APP_DATA = 'C:\\Users\\Ana\\AppData\\Roaming'

function process(name: string, pid: number): ProcessInfo {
  return { name, pid, sessionName: 'Console', memKB: 1_000 }
}

function statusDeps(
  overrides: {
    flag?: boolean
    processes?: ProcessInfo[]
    exists?: (path: string) => Promise<boolean>
  } = {}
) {
  return {
    hubVersion: '1.3.1',
    paths: hubPaths(APP_DATA),
    fs: {
      exists: overrides.exists ?? (async () => overrides.flag ?? false)
    },
    listProcesses: async () => overrides.processes ?? []
  }
}

describe('caminhos e allowlist do Hub', () => {
  it('deriva config, log e marcador de %APPDATA%', () => {
    const paths = hubPaths(APP_DATA)
    expect(paths.dataDir).toBe('C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub')
    expect(paths.logPath).toBe('C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\logs\\kolnd-hub.log')
    expect(paths.configPath).toBe('C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\config.json')
    expect(paths.firstRunFlagPath).toBe(
      'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\first-run-complete.flag'
    )
  })

  it('aceita somente o log e o config do Hub, sem diferenciar caixa ou barra', () => {
    const paths = hubPaths(APP_DATA)
    expect(resolveAllowedHubFile(paths, 'log')).toBe(paths.logPath)
    expect(resolveAllowedHubFile(paths, 'config')).toBe(paths.configPath)
    expect(assertAllowedHubFile(paths, paths.logPath.toUpperCase())).toBe(paths.logPath)
    expect(assertAllowedHubFile(paths, paths.configPath.replace(/\\/g, '/'))).toBe(paths.configPath)
  })

  it('recusa qualquer arquivo fora da allowlist', () => {
    const paths = hubPaths(APP_DATA)
    expect(() =>
      assertAllowedHubFile(paths, 'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\credentials.json')
    ).toThrow(/allowlist/)
    expect(() => assertAllowedHubFile(paths, paths.dataDir)).toThrow(/allowlist/)
    expect(() =>
      assertAllowedHubFile(
        paths,
        'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\logs\\usage-2026-11-30.jsonl'
      )
    ).toThrow(/allowlist/)
    expect(() =>
      assertAllowedHubFile(hubPaths('C:\\Users\\Outro\\AppData\\Roaming'), paths.configPath)
    ).toThrow(/allowlist/)
  })
})

describe('getHubStatus', () => {
  it('devolve versão, rótulo sem caminho pessoal e marcador presente', async () => {
    const status = await getHubStatus(statusDeps({ flag: true }))

    expect(status.version).toBe('1.3.1')
    expect(status.dataPath).toBe(HUB_DATA_PATH_LABEL)
    expect(status.dataPath).toBe('%APPDATA%\\kolnd-hub')
    expect(status.firstRunComplete).toBe(true)
    expect(status.running).toEqual({ absolem: false, kloudGames: false })
  })

  it('marca a primeira execução como pendente quando o flag não existe', async () => {
    const status = await getHubStatus(statusDeps({ flag: false }))
    expect(status.firstRunComplete).toBe(false)
  })

  it('reconhece Absolem e Kloud Games rodando e conta as instâncias', async () => {
    const status = await getHubStatus(
      statusDeps({
        flag: true,
        processes: [
          process('Absolem.exe', 10),
          process('absolem', 11),
          process('KLOUD_GAMES.exe', 12),
          process('notepad.exe', 13)
        ]
      })
    )

    expect(status.running).toEqual({ absolem: true, kloudGames: true })
    expect(status.processCounts).toEqual({ absolem: 2, kloudGames: 1 })
  })

  it('não confunde processos parecidos com os programas do Hub', async () => {
    const status = await getHubStatus(
      statusDeps({
        processes: [process('AbsolemHelper.exe', 21), process('not-kloud-games.exe', 22)]
      })
    )

    expect(status.running).toEqual({ absolem: false, kloudGames: false })
    expect(status.processCounts).toEqual({ absolem: 0, kloudGames: 0 })
  })

  it('consulta o marcador no caminho derivado de appData', async () => {
    const paths = hubPaths(APP_DATA)
    const seen: string[] = []
    await getHubStatus({
      ...statusDeps(),
      paths,
      fs: {
        exists: async (path) => {
          seen.push(path)
          return true
        }
      }
    })

    expect(seen).toEqual([paths.firstRunFlagPath])
  })
})

function logDeps(content: string) {
  return {
    fs: {
      exists: async () => true,
      stat: async () => ({ size: Buffer.byteLength(content, 'utf8') }),
      readTail: async (_path: string, maxBytes: number) =>
        Buffer.from(content, 'utf8').subarray(-maxBytes)
    },
    redact: (line: string) => redactForLevel('info', line)
  }
}

describe('readHubLogTail', () => {
  it('devolve as últimas 50 linhas por padrão e redige segredos/caminhos', async () => {
    const content = Array.from({ length: 80 }, (_, index) =>
      index === 79 ? 'C:\\Users\\Ana\\nota api_key=SEGREDO token=ABC123' : `linha ${index}`
    ).join('\n')

    const result = await readHubLogTail(logDeps(content), hubPaths(APP_DATA))

    expect(result.lines).toHaveLength(50)
    expect(result.lines[0]).toBe('linha 30')
    expect(result.count).toBe(50)
    expect(result.truncated).toBe(true)
    expect(result.path).toBe('%APPDATA%\\kolnd-hub\\logs\\kolnd-hub.log')
    expect(result.path).not.toContain('C:\\Users')
    const last = result.lines[result.lines.length - 1]
    expect(last).toContain('[redigido]')
    expect(last).not.toContain('Ana')
    expect(last).not.toContain('SEGREDO')
    expect(last).not.toContain('ABC123')
  })

  it('respeita a quantidade pedida e limita em 200 linhas', async () => {
    const content = Array.from({ length: 250 }, (_, index) => `linha ${index}`).join('\n')

    const ten = await readHubLogTail(logDeps(content), hubPaths(APP_DATA), { lines: 10 })
    expect(ten.lines).toHaveLength(10)
    expect(ten.lines[0]).toBe('linha 240')
    expect(ten.maxLines).toBe(10)

    const clamped = await readHubLogTail(logDeps(content), hubPaths(APP_DATA), { lines: 999 })
    expect(clamped.lines).toHaveLength(200)
    expect(clamped.lines[0]).toBe('linha 50')
    expect(clamped.truncated).toBe(true)
  })

  it('lê no máximo 64 KB do fim e descarta a primeira linha cortada', async () => {
    const content = Array.from(
      { length: 1_500 },
      (_, index) => `linha ${index} ${'x'.repeat(80)}`
    ).join('\n')
    expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(HUB_LOG_MAX_BYTES)

    const result = await readHubLogTail(logDeps(content), hubPaths(APP_DATA), { lines: 200 })

    expect(result.truncated).toBe(true)
    expect(result.maxBytes).toBe(HUB_LOG_MAX_BYTES)
    expect(result.lines).toHaveLength(200)
    for (const line of result.lines) {
      expect(line).toMatch(/^linha \d+ x+$/)
    }
  })

  it('recusa log ausente e caminho fora da allowlist', async () => {
    const paths = hubPaths(APP_DATA)
    await expect(
      readHubLogTail(
        {
          fs: {
            exists: async () => false,
            stat: async () => ({ size: 0 }),
            readTail: async () => Buffer.alloc(0)
          },
          redact: (line) => line
        },
        paths
      )
    ).rejects.toThrow(/ainda não existe/)

    await expect(
      readHubLogTail(logDeps('x'), paths, {
        path: 'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\credentials.json'
      })
    ).rejects.toThrow(/allowlist/)

    await expect(
      readHubLogTail(logDeps('x'), paths, {
        path: 'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\logs\\usage-2026-11-30.jsonl'
      })
    ).rejects.toThrow(/allowlist/)
  })
})

const SENSITIVE_CONFIG = {
  apps: [
    {
      id: 'kloud',
      name: 'Kloud Games',
      command: '"C:\\Program Files\\KLOUD_GAMES\\KLOUD_GAMES.exe"',
      cwd: 'C:\\Program Files\\KLOUD_GAMES',
      iconPath: 'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\game-icons\\kloud.png'
    },
    {
      id: 'evil',
      name: 'C:\\Users\\Ana\\segredo.exe',
      command: 'C:\\Users\\Ana\\segredo.exe'
    }
  ],
  games: [{ id: 'g1', name: 'Subnautica', exePath: 'C:\\Steam\\Subnautica.exe' }],
  gameCollections: [],
  benchmarkHistory: [],
  sections: [{ id: 'favoritos', title: 'Favoritos', body: 'conteúdo interno' }],
  launchKloudOnStart: true,
  notifyOnCrash: false,
  usageLog: { enabled: true, retentionDays: 30, path: 'C:\\Users\\Ana\\usage.jsonl' },
  ramAuto: { enabled: true, intervalMinutes: 10 },
  bigPicture: { sounds: true },
  hud: { visible: false, shortcut: 'Shift+Insert' },
  remoteAccess: { mode: false, lastPublicIp: '203.0.113.9' },
  gameIconsVersion: 3,
  hwmonIntervalMs: 500,
  __internal__: { migrations: { version: '1.3.1' } },
  token: 'SEGREDO',
  apiKey: 'CHAVE'
}

function configDeps(raw: string) {
  return {
    fs: {
      exists: async () => true,
      readText: async () => raw
    }
  }
}

describe('readHubConfigSummary', () => {
  it('devolve somente os campos seguros conhecidos, sem comandos/caminhos/tokens', async () => {
    const result = await readHubConfigSummary(
      configDeps(JSON.stringify(SENSITIVE_CONFIG)),
      hubPaths(APP_DATA)
    )

    expect(result).toEqual({
      path: '%APPDATA%\\kolnd-hub\\config.json',
      schemaVersion: '1.3.1',
      appCount: 1,
      apps: [{ id: 'kloud', name: 'Kloud Games' }],
      gameCount: 1,
      collectionCount: 0,
      benchmarkCount: 0,
      sections: [{ id: 'favoritos', title: 'Favoritos' }],
      preferences: {
        launchKloudOnStart: true,
        notifyOnCrash: false,
        usageLog: { enabled: true, retentionDays: 30 },
        ramAuto: { enabled: true, intervalMinutes: 10 },
        bigPicture: { sounds: true },
        hud: { visible: false },
        remoteAccess: { mode: false }
      },
      gameIconsVersion: 3,
      hwmonIntervalMs: 500
    })

    const serialized = JSON.stringify(result)
    for (const forbidden of [
      'command',
      'cwd',
      'iconPath',
      'exePath',
      'Program Files',
      'C:\\\\Users',
      'SEGREDO',
      'CHAVE',
      '203.0.113.9',
      'Shift+Insert',
      'conteúdo interno'
    ]) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('ignora tipos inesperados e campos desconhecidos sem lançar', () => {
    const summary = summarizeHubConfig({
      apps: 'não é array',
      games: null,
      sections: [{ title: 42 }, { title: 'Jogos' }],
      launchKloudOnStart: 'sim',
      usageLog: { enabled: 'sim', retentionDays: -1 },
      gameIconsVersion: 'três',
      __internal__: { migrations: { version: 'v1.3' } }
    })

    expect(summary).toEqual({
      path: '%APPDATA%\\kolnd-hub\\config.json',
      appCount: 0,
      apps: [],
      gameCount: 0,
      collectionCount: 0,
      benchmarkCount: 0,
      sections: [{ title: 'Jogos' }],
      preferences: {}
    })
  })

  it('recusa config ausente, JSON inválido e caminho fora da allowlist', async () => {
    const paths = hubPaths(APP_DATA)

    await expect(
      readHubConfigSummary({ fs: { exists: async () => false, readText: async () => '{}' } }, paths)
    ).rejects.toThrow(/ainda não existe/)

    await expect(readHubConfigSummary(configDeps('{quebrado'), paths)).rejects.toThrow(
      /JSON válido/
    )

    await expect(readHubConfigSummary(configDeps('[]'), paths)).rejects.toThrow(/objeto raiz/)

    await expect(
      readHubConfigSummary(configDeps('{}'), paths, {
        path: 'C:\\Users\\Ana\\AppData\\Roaming\\kolnd-hub\\credentials.json'
      })
    ).rejects.toThrow(/allowlist/)
  })
})
