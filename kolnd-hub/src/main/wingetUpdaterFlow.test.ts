import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WingetUpgradeProgress } from '../shared/winget'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawn: vi.fn(),
  treeKill: vi.fn(),
  isWingetAvailable: vi.fn(() => true),
  logInfo: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    }
  }
}))
vi.mock('child_process', () => ({ spawn: mocks.spawn }))
vi.mock('tree-kill', () => ({ default: mocks.treeKill, __esModule: true }))
vi.mock('./silentInstaller', () => ({ isWingetAvailable: mocks.isWingetAvailable }))
vi.mock('./logger', () => ({
  logger: { info: mocks.logInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

interface FakeProc extends EventEmitter {
  pid?: number
  stdout: EventEmitter
  stderr: EventEmitter
  kill: ReturnType<typeof vi.fn>
}

type Module = typeof import('./wingetUpdater')

let mod: Module
let children: FakeProc[]

function makeChild(pid: number): FakeProc {
  const proc = new EventEmitter() as FakeProc
  proc.pid = pid
  proc.stdout = new EventEmitter()
  proc.stderr = new EventEmitter()
  proc.kill = vi.fn()
  return proc
}

function finish(proc: FakeProc, output: string, code: number | null = 0): void {
  if (output) proc.stdout.emit('data', Buffer.from(output))
  proc.emit('close', code)
}

/** Deixa a cadeia assíncrona do updater chegar ao próximo spawn. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const TABLE = [
  'Name    Id       Version   Available   Source',
  '----------------------------------------------',
  'App     A.B.App  1.0.0     2.0.0       winget',
  'Outro   C.D.App  3.0       4.0         winget',
  '16 upgrades available.'
].join('\n')

const JSON_UPGRADES = JSON.stringify([
  {
    PackageIdentifier: 'A.B.App',
    PackageName: 'App',
    Version: '1.0.0',
    AvailableVersion: '2.0.0'
  }
])

/** O Kloud Games se disfarça com o id do Sunshine oficial — só o nome o denuncia. */
const JSON_WITH_KLOUD = JSON.stringify([
  {
    PackageIdentifier: 'LizardByte.Sunshine',
    PackageName: 'KLOUD_GAMES',
    Version: '0.0.0-d509f229-dirty',
    AvailableVersion: '2026.914.233613'
  },
  {
    PackageIdentifier: 'Git.Git',
    PackageName: 'Git',
    Version: '2.55.0',
    AvailableVersion: '2.56.0'
  }
])

const TABLE_WITH_KLOUD = [
  'Name        Id                   Version   Available   Source',
  '-------------------------------------------------------------',
  'KLOUD_GAMES LizardByte.Sunshine  0.0.0     2026.914    winget',
  'Git         Git.Git              2.55.0    2.56.0      winget',
  '16 upgrades available.'
].join('\n')

beforeEach(async () => {
  vi.resetModules()
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.handlers.clear()
  mocks.spawn.mockReset()
  mocks.treeKill.mockReset()
  mocks.isWingetAvailable.mockReturnValue(true)
  children = []
  // Cada spawn cria um filho controlável e o deixa disponível em `children`.
  mocks.spawn.mockImplementation(() => {
    const proc = makeChild(100 + children.length)
    children.push(proc)
    return proc
  })
  mod = await import('./wingetUpdater')
})

describe('listUpgradable — suporte a JSON', () => {
  it('detecta --output json na primeira chamada e cacheia para as próximas', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], JSON_UPGRADES)
    await expect(promise).resolves.toEqual([
      { name: 'App', id: 'A.B.App', currentVersion: '1.0.0', availableVersion: '2.0.0' }
    ])

    const secondPromise = mod.listUpgradable()
    finish(children[1], '[]')
    await expect(secondPromise).resolves.toEqual([])

    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    expect(mocks.spawn.mock.calls[0][1]).toContain('--output')
  })

  it('JSON inválido depois do probe vira WingetParseError', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], JSON_UPGRADES)
    await promise

    const secondPromise = mod.listUpgradable()
    finish(children[1], 'não é json')
    await expect(secondPromise).rejects.toBeInstanceOf(mod.WingetParseError)
  })

  it('probe sem JSON cai para a tabela posicional', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], 'error: argument --output não reconhecido', 1)
    await tick()

    finish(children[1], TABLE)
    const items = await promise
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      name: 'App',
      id: 'A.B.App',
      currentVersion: '1.0.0',
      availableVersion: '2.0.0'
    })
  })

  it('tabela degenerada com --accept-* refaz sem as flags e cacheia a decisão', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], 'sem json', 1)
    await tick()

    finish(children[1], 'Multiple installed packages found matching input criteria. Please refine.')
    await tick() // deixa o catch disparar o fallback

    finish(children[2], TABLE)
    await expect(promise).resolves.toHaveLength(2)

    expect(mocks.spawn.mock.calls[2][1]).toEqual(['upgrade'])
    expect(mocks.logInfo).toHaveBeenCalledWith(
      'winget',
      expect.stringContaining('tentando sem as flags')
    )

    // Cacheado: a próxima listagem usa direto `upgrade` (sem --accept-*).
    const next = mod.listUpgradable()
    finish(children[3], TABLE)
    await expect(next).resolves.toHaveLength(2)
    expect(mocks.spawn.mock.calls[3][1]).toEqual(['upgrade'])
  })

  it('fallback sem as flags também falhando propaga o erro de parse', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], 'sem json', 1)
    await tick()

    finish(children[1], 'Multiple installed packages found')
    await tick()

    finish(children[2], 'continua ilegível')
    await expect(promise).rejects.toBeInstanceOf(mod.WingetParseError)
  })

  it('timeout do winget vira erro amigável', async () => {
    vi.useFakeTimers()
    const promise = mod.listUpgradable()
    const expectation = expect(promise).rejects.toThrow('demorou demais')
    await vi.advanceTimersByTimeAsync(180_000)
    await expectation
    expect(children[0].kill).toHaveBeenCalled()
  })
})

describe('listUpgradable — filtro de marcas próprias', () => {
  it('some com o Kloud Games no caminho JSON e mantém os apps normais', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], JSON_WITH_KLOUD)

    await expect(promise).resolves.toEqual([
      { name: 'Git', id: 'Git.Git', currentVersion: '2.55.0', availableVersion: '2.56.0' }
    ])
    expect(mocks.logInfo).toHaveBeenCalledWith(
      'winget',
      expect.stringContaining('LizardByte.Sunshine')
    )
  })

  it('some com o Kloud Games no parse da tabela', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], 'sem json', 1)
    await tick()

    finish(children[1], TABLE_WITH_KLOUD)
    const items = await promise
    expect(items).toEqual([
      { name: 'Git', id: 'Git.Git', currentVersion: '2.55.0', availableVersion: '2.56.0' }
    ])
  })

  it('some com o Kloud Games também no fallback sem --accept-*', async () => {
    const promise = mod.listUpgradable()
    finish(children[0], 'sem json', 1)
    await tick()

    finish(children[1], 'Multiple installed packages found matching input criteria. Please refine.')
    await tick()

    finish(children[2], TABLE_WITH_KLOUD)
    await expect(promise).resolves.toHaveLength(1)
    expect(mocks.spawn.mock.calls[2][1]).toEqual(['upgrade'])
  })
})

describe('upgradeOne', () => {
  it('sucesso junta stdout e stderr e devolve o log', async () => {
    const promise = mod.upgradeOne('A.B.App')
    children[0].stdout.emit('data', 'baixando\n')
    children[0].stderr.emit('data', 'aviso\n')
    children[0].emit('close', 0)

    await expect(promise).resolves.toEqual({
      ok: true,
      exitCode: 0,
      log: 'baixando\naviso'
    })
  })

  it('código diferente de zero → ok=false com o log', async () => {
    const promise = mod.upgradeOne('A.B.App')
    children[0].stdout.emit('data', 'falhou')
    children[0].emit('close', 5)
    await expect(promise).resolves.toEqual({ ok: false, exitCode: 5, log: 'falhou' })
  })

  it('erro do processo inclui a mensagem no log', async () => {
    const promise = mod.upgradeOne('A.B.App')
    children[0].stdout.emit('data', 'parcial')
    children[0].emit('error', new Error('EACCES'))
    await expect(promise).resolves.toEqual({
      ok: false,
      exitCode: null,
      log: 'parcial\nEACCES'
    })
  })

  it('erro antes de qualquer saída usa só a mensagem', async () => {
    const promise = mod.upgradeOne('A.B.App')
    children[0].emit('error', new Error('ENOENT'))
    await expect(promise).resolves.toMatchObject({ log: 'ENOENT' })
  })

  it('spawn lançando vira resultado de erro', async () => {
    mocks.spawn.mockImplementationOnce(() => {
      throw new Error('spawn falhou')
    })
    await expect(mod.upgradeOne('A.B.App')).resolves.toEqual({
      ok: false,
      exitCode: null,
      log: 'Error: spawn falhou'
    })
  })

  it('só uma atualização por vez', async () => {
    const first = mod.upgradeOne('A.B.App')
    await expect(mod.upgradeOne('C.D.App')).resolves.toEqual({
      ok: false,
      exitCode: null,
      log: 'Já existe uma atualização em andamento.'
    })
    children[0].emit('close', 0)
    await first
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
})

describe('upgradeOne — progresso', () => {
  it('emite starting, working por percentual e done no sucesso', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const events: WingetUpgradeProgress[] = []
    const promise = mod.upgradeOne('A.B.App', (progress) => events.push(progress))

    vi.advanceTimersByTime(150)
    children[0].stdout.emit('data', 'Baixando 10%')
    children[0].stdout.emit('data', 'Baixando 10%') // mesmo inteiro: não repete
    vi.advanceTimersByTime(150)
    children[0].stderr.emit('data', 'Instalando 40%')
    children[0].emit('close', 0)
    await promise

    expect(events.map((event) => [event.phase, event.percent])).toEqual([
      ['starting', null],
      ['working', 10],
      ['working', 40],
      ['done', 100]
    ])
    expect(events[0].elapsedMs).toBe(0)
    expect(events[2].elapsedMs).toBeGreaterThanOrEqual(300)
  })

  it('faz throttle: ignora mudança de inteiro dentro de 100 ms', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const events: WingetUpgradeProgress[] = []
    const promise = mod.upgradeOne('A.B.App', (progress) => events.push(progress))

    vi.advanceTimersByTime(150)
    children[0].stdout.emit('data', '10%')
    vi.advanceTimersByTime(50)
    children[0].stdout.emit('data', '20%') // < 100 ms desde o último evento
    vi.advanceTimersByTime(60)
    children[0].stdout.emit('data', '20%') // já passou do intervalo: emite 20
    children[0].emit('close', 0)
    await promise

    expect(events.map((event) => event.percent)).toEqual([null, 10, 20, 100])
  })

  it('emite error no close com código diferente de zero e sem percentual inventado', async () => {
    const events: WingetUpgradeProgress[] = []
    const promise = mod.upgradeOne('A.B.App', (progress) => events.push(progress))
    children[0].stdout.emit('data', 'falhou sem progresso')
    children[0].emit('close', 1)
    await expect(promise).resolves.toMatchObject({ ok: false, exitCode: 1 })

    expect(events.map((event) => [event.phase, event.percent])).toEqual([
      ['starting', null],
      ['error', null]
    ])
  })

  it('emite error quando o processo nem inicia e não quebra sem callback', async () => {
    mocks.spawn.mockImplementationOnce(() => {
      throw new Error('spawn falhou')
    })
    const events: WingetUpgradeProgress[] = []
    await expect(
      mod.upgradeOne('A.B.App', (progress) => events.push(progress))
    ).resolves.toMatchObject({ ok: false })

    expect(events).toEqual([
      { id: 'A.B.App', percent: null, phase: 'error', elapsedMs: expect.any(Number) }
    ])

    const withoutCallback = mod.upgradeOne('A.B.App')
    children[0].emit('close', 0)
    await expect(withoutCallback).resolves.toMatchObject({ ok: true })
  })
})

describe('killUpgrade', () => {
  it('sem atualização em andamento → erro', () => {
    expect(mod.killUpgrade()).toEqual({
      ok: false,
      error: 'Nenhuma atualização em andamento.'
    })
  })

  it('mata a árvore com SIGTERM e escala para SIGKILL em caso de erro', () => {
    const pending = mod.upgradeOne('A.B.App')
    void pending

    mocks.treeKill.mockImplementationOnce(
      (_pid: number, _signal: string, cb: (err?: Error) => void) => cb(new Error('falhou'))
    )
    expect(mod.killUpgrade()).toEqual({ ok: true })
    expect(mocks.treeKill).toHaveBeenCalledWith(100, 'SIGTERM', expect.any(Function))
    expect(mocks.treeKill).toHaveBeenCalledWith(100, 'SIGKILL', expect.any(Function))

    children[0].emit('close', 0)
  })

  it('treeKill lançando vira erro', () => {
    const pending = mod.upgradeOne('A.B.App')
    void pending

    mocks.treeKill.mockImplementationOnce(() => {
      throw new Error('sem permissão')
    })
    expect(mod.killUpgrade()).toEqual({ ok: false, error: 'sem permissão' })
    children[0].emit('close', 0)
  })
})

describe('registerWingetIpc', () => {
  function call(channel: string, payload?: unknown): unknown {
    const handler = mocks.handlers.get(channel)
    if (!handler) throw new Error(`Handler ausente: ${channel}`)
    return payload === undefined ? handler({}) : handler({}, payload)
  }

  it('winget:list-upgrades informa quando o winget não existe', async () => {
    mod.registerWingetIpc()
    mocks.isWingetAvailable.mockReturnValue(false)
    await expect(call('winget:list-upgrades')).resolves.toMatchObject({
      ok: false,
      wingetMissing: true
    })
  })

  it('winget:list-upgrades devolve itens e erros de parse com rawLog', async () => {
    mod.registerWingetIpc()
    const list = call('winget:list-upgrades') as Promise<unknown>
    finish(children[0], JSON_UPGRADES)
    await expect(list).resolves.toMatchObject({ ok: true, items: [{ id: 'A.B.App' }] })

    // A primeira resposta ficou no cache; `force` prova que o erro vem da consulta real.
    const failing = call('winget:list-upgrades', { force: true }) as Promise<unknown>
    finish(children[1], 'saída estranha')
    await expect(failing).resolves.toMatchObject({
      ok: false,
      rawLog: 'saída estranha'
    })
  })

  it('winget:upgrade-one valida o id', async () => {
    mod.registerWingetIpc()
    for (const payload of [null, {}, { id: '' }, { id: '  ' }, { id: 'a\nb' }, { id: 5 }]) {
      await expect(call('winget:upgrade-one', payload)).resolves.toEqual({
        ok: false,
        exitCode: null,
        log: 'ID de pacote inválido.'
      })
    }
    await expect(call('winget:upgrade-one', { id: 'x'.repeat(263) })).resolves.toMatchObject({
      ok: false
    })
  })

  it('winget:upgrade-one avisa quando o winget não existe', async () => {
    mod.registerWingetIpc()
    mocks.isWingetAvailable.mockReturnValue(false)
    await expect(call('winget:upgrade-one', { id: 'A.B.App' })).resolves.toMatchObject({
      ok: false,
      exitCode: null,
      log: expect.stringContaining('winget')
    })
  })

  it('winget:upgrade-one atualiza um pacote válido', async () => {
    mod.registerWingetIpc()
    const promise = call('winget:upgrade-one', { id: ' A.B.App ' }) as Promise<unknown>
    children[0].stdout.emit('data', 'ok')
    children[0].emit('close', 0)
    await expect(promise).resolves.toEqual({ ok: true, exitCode: 0, log: 'ok' })
    expect(mocks.spawn).toHaveBeenCalledWith(
      'winget',
      expect.arrayContaining(['--id', 'A.B.App', '--exact']),
      expect.any(Object)
    )
  })

  it('winget:upgrade-one envia o progresso pelo sender do invoke', async () => {
    mod.registerWingetIpc()
    const send = vi.fn()
    const handler = mocks.handlers.get('winget:upgrade-one') as (
      event: unknown,
      payload: unknown
    ) => Promise<unknown>
    const promise = handler({ sender: { isDestroyed: () => false, send } }, { id: 'A.B.App' })
    children[0].stdout.emit('data', 'Progresso: 30%')
    children[0].emit('close', 0)
    await expect(promise).resolves.toMatchObject({ ok: true })

    expect(send).toHaveBeenCalledWith(
      'winget:upgrade-progress',
      expect.objectContaining({ id: 'A.B.App', percent: 100, phase: 'done' })
    )
  })

  it('winget:upgrade-one não envia progresso com o sender destruído', async () => {
    mod.registerWingetIpc()
    const send = vi.fn()
    const handler = mocks.handlers.get('winget:upgrade-one') as (
      event: unknown,
      payload: unknown
    ) => Promise<unknown>
    const promise = handler({ sender: { isDestroyed: () => true, send } }, { id: 'A.B.App' })
    children[0].stdout.emit('data', '30%')
    children[0].emit('close', 0)
    await expect(promise).resolves.toMatchObject({ ok: true })
    expect(send).not.toHaveBeenCalled()
  })

  it('winget:kill-upgrade reflete o cancelamento', () => {
    mod.registerWingetIpc()
    expect(call('winget:kill-upgrade')).toEqual({
      ok: false,
      error: 'Nenhuma atualização em andamento.'
    })
  })

  it('cache hit não chama isWingetAvailable nem roda o winget de novo', async () => {
    mod.registerWingetIpc()
    const first = call('winget:list-upgrades') as Promise<unknown>
    finish(children[0], JSON_UPGRADES)
    await expect(first).resolves.toMatchObject({
      ok: true,
      fromCache: false,
      items: [{ id: 'A.B.App' }]
    })
    expect(mocks.isWingetAvailable).toHaveBeenCalledTimes(1)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)

    await expect(call('winget:list-upgrades')).resolves.toMatchObject({
      ok: true,
      fromCache: true,
      items: [{ id: 'A.B.App' }]
    })
    expect(mocks.isWingetAvailable).toHaveBeenCalledTimes(1)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('{ force: true } ignora o cache', async () => {
    mod.registerWingetIpc()
    const first = call('winget:list-upgrades') as Promise<unknown>
    finish(children[0], JSON_UPGRADES)
    await first

    const forced = call('winget:list-upgrades', { force: true }) as Promise<unknown>
    finish(children[1], '[]')
    await expect(forced).resolves.toMatchObject({ ok: true, fromCache: false, items: [] })
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
  })

  it('valida o argumento opcional (objeto apenas com force booleano)', async () => {
    mod.registerWingetIpc()
    for (const payload of [null, [], 'sim', 1, { force: 'sim' }, { foo: true }]) {
      await expect(call('winget:list-upgrades', payload)).resolves.toMatchObject({
        ok: false,
        error: expect.stringContaining('inválido')
      })
    }

    const handler = mocks.handlers.get('winget:list-upgrades') as (
      event: unknown,
      payload?: unknown,
      ...rest: unknown[]
    ) => Promise<unknown>
    await expect(handler({}, undefined, 'extra')).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('inválido')
    })
    expect(mocks.spawn).not.toHaveBeenCalled()
  })
})

describe('listUpgradableCached — cache curto no main', () => {
  it('duas chamadas em menos de 10 min executam o winget uma vez', async () => {
    const first = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)
    await expect(first).resolves.toMatchObject({
      fromCache: false,
      items: [{ id: 'A.B.App' }]
    })

    const cached = await mod.listUpgradableCached()
    expect(cached.fromCache).toBe(true)
    expect(cached.items).toEqual([
      { name: 'App', id: 'A.B.App', currentVersion: '1.0.0', availableVersion: '2.0.0' }
    ])
    expect(Number.isNaN(Date.parse(cached.checkedAt))).toBe(false)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('após o TTL de 10 min executa de novo', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      const first = mod.listUpgradableCached()
      finish(children[0], JSON_UPGRADES)
      await first

      now.mockReturnValue(1_000_000 + mod.WINGET_LIST_CACHE_TTL_MS - 1)
      await expect(mod.listUpgradableCached()).resolves.toMatchObject({ fromCache: true })
      expect(mocks.spawn).toHaveBeenCalledTimes(1)

      now.mockReturnValue(1_000_000 + mod.WINGET_LIST_CACHE_TTL_MS)
      const second = mod.listUpgradableCached()
      finish(children[1], '[]')
      await expect(second).resolves.toMatchObject({ fromCache: false, items: [] })
      expect(mocks.spawn).toHaveBeenCalledTimes(2)
    } finally {
      now.mockRestore()
    }
  })

  it('force ignora o cache', async () => {
    const first = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)
    await first

    const forced = mod.listUpgradableCached(true)
    finish(children[1], '[]')
    await expect(forced).resolves.toMatchObject({ fromCache: false, items: [] })
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
  })

  it('invalidação explícita força nova consulta', async () => {
    const first = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)
    await first

    mod.invalidateUpgradableCache()

    const next = mod.listUpgradableCached()
    finish(children[1], '[]')
    await expect(next).resolves.toMatchObject({ fromCache: false, items: [] })
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
  })

  it('chamadas concorrentes compartilham uma única execução', async () => {
    const a = mod.listUpgradableCached()
    const b = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)

    const [resultA, resultB] = await Promise.all([a, b])
    expect(resultA.items).toEqual(resultB.items)
    expect(resultA.fromCache).toBe(false)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('erro não é cacheado: a próxima chamada tenta de novo', async () => {
    const first = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)
    await first
    mod.invalidateUpgradableCache()

    const failing = mod.listUpgradableCached()
    finish(children[1], 'não é json')
    await expect(failing).rejects.toBeInstanceOf(mod.WingetParseError)

    const retry = mod.listUpgradableCached()
    finish(children[2], '[]')
    await expect(retry).resolves.toMatchObject({ fromCache: false, items: [] })
    expect(mocks.spawn).toHaveBeenCalledTimes(3)
  })

  it('sucesso de upgradeOne invalida o cache', async () => {
    const list = mod.listUpgradableCached()
    finish(children[0], JSON_UPGRADES)
    await list

    const upgrade = mod.upgradeOne('A.B.App')
    children[1].emit('close', 0)
    await expect(upgrade).resolves.toMatchObject({ ok: true })

    const next = mod.listUpgradableCached()
    finish(children[2], '[]')
    await expect(next).resolves.toMatchObject({ fromCache: false, items: [] })
    expect(mocks.spawn).toHaveBeenCalledTimes(3)
  })
})
