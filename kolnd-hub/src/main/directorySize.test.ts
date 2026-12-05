import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { measureDirectory } from './directorySize'

const created: string[] = []

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop()
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('measureDirectory', () => {
  it('soma arquivos em subpastas e conta os arquivos', async () => {
    const root = await tempDir('kolnd-size-')
    await mkdir(join(root, 'a', 'b'), { recursive: true })
    await writeFile(join(root, 'root.bin'), Buffer.alloc(10))
    await writeFile(join(root, 'a', 'one.bin'), Buffer.alloc(20))
    await writeFile(join(root, 'a', 'b', 'two.bin'), Buffer.alloc(30))

    const result = await measureDirectory(root)
    expect(result.sizeBytes).toBe(60)
    expect(result.fileCount).toBe(3)
    expect(result.truncated).toBe(false)
  })

  it('propaga truncated quando o teto de entradas é atingido', async () => {
    const root = await tempDir('kolnd-size-max-')
    await writeFile(join(root, 'a.bin'), Buffer.alloc(1))
    await writeFile(join(root, 'b.bin'), Buffer.alloc(1))

    const result = await measureDirectory(root, { maxEntries: 1 })
    expect(result.truncated).toBe(true)
    expect(result.fileCount).toBe(1)
  })

  it('marca truncated quando a profundidade máxima é atingida', async () => {
    const root = await tempDir('kolnd-size-depth-')
    await mkdir(join(root, 'a', 'b'), { recursive: true })
    await writeFile(join(root, 'a', 'b', 'deep.bin'), Buffer.alloc(5))

    const result = await measureDirectory(root, { maxDepth: 0 })
    expect(result.truncated).toBe(true)
  })

  it('diretório inexistente devolve medição vazia e truncated, sem lançar', async () => {
    const root = join(tmpdir(), `kolnd-size-missing-${Date.now()}`)
    const result = await measureDirectory(root)
    expect(result.sizeBytes).toBe(0)
    expect(result.fileCount).toBe(0)
    expect(result.truncated).toBe(true)
  })

  it('não segue symlink/junction quando o ambiente permite criá-lo', async () => {
    const root = await tempDir('kolnd-size-link-')
    const outside = await tempDir('kolnd-size-out-')
    await writeFile(join(outside, 'outside.bin'), Buffer.alloc(100))
    await writeFile(join(root, 'inside.bin'), Buffer.alloc(7))

    const linkPath = join(root, 'link-out')
    try {
      await symlink(outside, linkPath, 'junction')
    } catch {
      return // Windows sem permissão para criar link: cenário não aplicável.
    }

    const result = await measureDirectory(root)
    expect(result.sizeBytes).toBe(7)
    expect(result.fileCount).toBe(1)
  })
})
