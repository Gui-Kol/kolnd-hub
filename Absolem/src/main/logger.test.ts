import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const state = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir }
}))

import {
  flushLogger,
  logger,
  redactForLevel,
  rotateIfNeeded,
  setLogMaxBytesForTests,
  setLogPathForTests
} from './logger'

const SECRET = 'super-secret-value'

function readLines(path: string): string[] {
  return readFileSync(path, 'utf8').trimEnd().split('\n')
}

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'absolem-logger-'))
  setLogPathForTests(null)
  setLogMaxBytesForTests(null)
})

afterEach(async () => {
  // Fecha o stream antes de remover o diretório (no Windows um fd aberto trava).
  await flushLogger()
  setLogPathForTests(null)
  setLogMaxBytesForTests(null)
  rmSync(state.dir, { recursive: true, force: true })
})

describe('logger do main', () => {
  it('redige api_key em info e grava de forma assíncrona', async () => {
    const logPath = join(state.dir, 'absolem.log')
    setLogPathForTests(logPath)

    // A escrita não acontece na mesma tick: só enfileira.
    logger.info('teste', `api_key=${SECRET}`)
    logger.info('teste', `authorization: Bearer ${SECRET}`)
    expect(existsSync(logPath)).toBe(false)

    await flushLogger()

    const written = readFileSync(logPath, 'utf8')
    expect(written).not.toContain(SECRET)
    expect(written).toContain('[redigido]')
    expect(redactForLevel('info', `api_key=${SECRET}`)).toBe('api_key=[redigido]')
  })

  it('também redige em debug', () => {
    const text = `api_key=${SECRET}`
    expect(redactForLevel('debug', text)).toBe('api_key=[redigido]')
    expect(redactForLevel('debug', 'https://privado.example/a?token=x')).toBe('[redigido]')
  })

  it('preserva a ordem e drena a fila inteira no flush', async () => {
    const logPath = join(state.dir, 'absolem.log')
    setLogPathForTests(logPath)

    for (let i = 0; i < 500; i += 1) logger.info('teste', `linha ${i}`)
    await flushLogger()

    const lines = readLines(logPath)
    expect(lines).toHaveLength(500)
    expect(lines[0]).toContain('linha 0')
    expect(lines[499]).toContain('linha 499')
  })

  it('rotaciona o que o logger escreveu e reabre o arquivo atual', async () => {
    const logPath = join(state.dir, 'absolem.log')
    setLogPathForTests(logPath)
    setLogMaxBytesForTests(1024)

    for (let i = 0; i < 260; i += 1) logger.info('teste', `x${'y'.repeat(40)} ${i}`)
    await flushLogger()

    expect(existsSync(join(state.dir, 'absolem.1.log'))).toBe(true)
    expect(existsSync(logPath)).toBe(true)
    // O restante foi para o arquivo recém-aberto (não para o rotacionado).
    expect(readLines(logPath).length).toBeGreaterThan(0)
    expect(readLines(logPath).length).toBeLessThan(100)
    expect(readLines(join(state.dir, 'absolem.1.log')).length).toBeGreaterThanOrEqual(200)
  })

  it('rotaciona ao passar do limite', () => {
    const logPath = join(state.dir, 'absolem.log')
    writeFileSync(logPath, 'x'.repeat(2048), 'utf8')

    rotateIfNeeded(logPath, 1024, 2)

    expect(existsSync(logPath)).toBe(false)
    expect(existsSync(join(state.dir, 'absolem.1.log'))).toBe(true)

    writeFileSync(logPath, 'y'.repeat(2048), 'utf8')
    rotateIfNeeded(logPath, 1024, 2)

    expect(existsSync(join(state.dir, 'absolem.1.log'))).toBe(true)
    expect(existsSync(join(state.dir, 'absolem.2.log'))).toBe(true)
    expect(readFileSync(join(state.dir, 'absolem.1.log'), 'utf8')).toBe('y'.repeat(2048))
  })

  it('flush fecha o descritor (rename permitido no Windows)', async () => {
    const logPath = join(state.dir, 'absolem.log')
    setLogPathForTests(logPath)

    logger.info('teste', 'conteúdo antes do shutdown')
    await flushLogger()

    expect(() => renameSync(logPath, join(state.dir, 'absolem.movido.log'))).not.toThrow()
    expect(readFileSync(join(state.dir, 'absolem.movido.log'), 'utf8')).toContain(
      'conteúdo antes do shutdown'
    )
  })

  it('volta a escrever depois do flush', async () => {
    const logPath = join(state.dir, 'absolem.log')
    setLogPathForTests(logPath)

    logger.info('teste', 'primeira')
    await flushLogger()
    logger.info('teste', 'depois do flush')
    await flushLogger()

    const written = readFileSync(logPath, 'utf8')
    expect(written).toContain('primeira')
    expect(written).toContain('depois do flush')
  })

  it('falha de escrita não lança nem trava o flush', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // O caminho de log fica "dentro" de um arquivo comum: mkdirSync falha.
      const blocker = join(state.dir, 'bloqueador')
      writeFileSync(blocker, 'nao sou diretorio', 'utf8')
      setLogPathForTests(join(blocker, 'logs', 'absolem.log'))

      expect(() => logger.info('teste', 'mensagem')).not.toThrow()
      expect(() => logger.error('teste', 'mensagem de erro')).not.toThrow()
      await expect(flushLogger()).resolves.toBeUndefined()
      // Degradou para console uma única vez, sem loop de erro.
      expect(errorSpy).toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})
