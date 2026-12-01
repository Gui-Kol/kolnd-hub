import { describe, expect, it, vi } from 'vitest'
import {
  WINDOW_LIST_MAX,
  createWindowTools,
  parseFocusOutput,
  parseWindowList,
  validateFocusWindowInput,
  type WindowRunResult
} from './windowTools'

/**
 * Janelas (T3) com executor fake: nenhum processo real é listado ou focado.
 */

function createRun(result: WindowRunResult) {
  return vi.fn(async (_file: string, _args: string[], _timeout: number) => result)
}

describe('parseWindowList', () => {
  it('aceita array do ConvertTo-Json e ordena por título', () => {
    const stdout = JSON.stringify([
      { Id: 20, MainWindowTitle: 'Zeta' },
      { Id: 10, MainWindowTitle: 'Alfa' }
    ])

    expect(parseWindowList(stdout)).toEqual([
      { pid: 10, title: 'Alfa' },
      { pid: 20, title: 'Zeta' }
    ])
  })

  it('aceita objeto único e ignora entradas inválidas', () => {
    const single = JSON.stringify({ Id: 42, MainWindowTitle: '  Bloco de Notas  ' })
    expect(parseWindowList(single)).toEqual([{ pid: 42, title: 'Bloco de Notas' }])

    const mixed = JSON.stringify([
      { Id: 0, MainWindowTitle: 'sem pid' },
      { Id: 7, MainWindowTitle: '   ' },
      { id: 8, mainWindowTitle: 'aceita minúsculas' },
      { Id: 9, MainWindowTitle: 123 },
      'lixo'
    ])
    expect(parseWindowList(mixed)).toEqual([{ pid: 8, title: 'aceita minúsculas' }])
  })

  it('deduplica PID e limita a 100 janelas', () => {
    const items = Array.from({ length: WINDOW_LIST_MAX + 20 }, (_, index) => ({
      Id: index + 1,
      MainWindowTitle: `Janela ${String(index + 1).padStart(3, '0')}`
    }))
    items.push({ Id: 1, MainWindowTitle: 'Duplicada' })

    expect(parseWindowList(JSON.stringify(items))).toHaveLength(WINDOW_LIST_MAX)
  })

  it('saída vazia ou inválida devolve lista vazia', () => {
    expect(parseWindowList('')).toEqual([])
    expect(parseWindowList('não é json')).toEqual([])
  })
})

describe('validateFocusWindowInput', () => {
  it('prefere PID inteiro positivo', () => {
    expect(validateFocusWindowInput({ pid: 1234, title: 'ignorado' })).toEqual({
      mode: 'pid',
      pid: 1234
    })
  })

  it('recusa PID inválido', () => {
    for (const pid of [0, -1, 1.5, Number.NaN]) {
      expect(() => validateFocusWindowInput({ pid })).toThrow(/PID inválido/)
    }
  })

  it('aceita título exato e recusa vazio, longo ou com controle', () => {
    expect(validateFocusWindowInput({ title: '  Bloco de Notas  ' })).toEqual({
      mode: 'title',
      title: 'Bloco de Notas'
    })
    expect(() => validateFocusWindowInput({})).toThrow(/PID ou o título/)
    expect(() => validateFocusWindowInput({ title: '   ' })).toThrow(/PID ou o título/)
    expect(() => validateFocusWindowInput({ title: 'x'.repeat(201) })).toThrow(/longo demais/)
    expect(() => validateFocusWindowInput({ title: 'a\nb' })).toThrow(/inválido/)
  })
})

describe('createWindowTools', () => {
  it('lista chamando o PowerShell fixo e interpreta o JSON', async () => {
    const run = createRun({
      code: 0,
      stdout: JSON.stringify([{ Id: 5, MainWindowTitle: 'Editor' }])
    })
    const tools = createWindowTools({ run })

    await expect(tools.list()).resolves.toEqual([{ pid: 5, title: 'Editor' }])
    expect(run).toHaveBeenCalledTimes(1)
    const [file, args, timeout] = run.mock.calls[0]!
    expect(file).toBe('powershell.exe')
    expect(args).toContain('-Command')
    expect(timeout).toBe(15_000)
  })

  it('falha de execução na listagem vira erro claro', async () => {
    const tools = createWindowTools({ run: createRun({ code: 1, stdout: '' }) })

    await expect(tools.list()).rejects.toThrow(/não devolveu a lista/)
  })

  it('foca por PID sem interpolar texto livre', async () => {
    const run = createRun({ code: 0, stdout: '{"ok":true,"pid":99}' })
    const tools = createWindowTools({ run })

    await expect(tools.focus({ pid: 99, title: 'ignorado' })).resolves.toEqual({
      ok: true,
      pid: 99
    })
    const args = run.mock.calls[0]![1]
    expect(args).toContain('pid')
    expect(args).toContain('99')
    expect(args).not.toContain('ignorado')
  })

  it('foca por título como argumento e devolve ambíguo quando há duas janelas', async () => {
    const run = createRun({ code: 0, stdout: '{"ok":false,"reason":"ambiguous"}' })
    const tools = createWindowTools({ run })

    await expect(tools.focus({ title: 'Editor - nota.txt' })).resolves.toMatchObject({
      ok: false,
      reason: 'ambiguous'
    })
    const args = run.mock.calls[0]![1]
    expect(args).toContain('title')
    expect(args).toContain('Editor - nota.txt')
  })

  it('mapeia notfound e falha de foco', () => {
    expect(parseFocusOutput('{"ok":false,"reason":"notfound"}')).toMatchObject({
      ok: false,
      reason: 'notfound'
    })
    expect(parseFocusOutput('{"ok":false,"reason":"focus"}')).toMatchObject({
      ok: false,
      reason: 'focus'
    })
    expect(parseFocusOutput('sem json')).toMatchObject({ ok: false, reason: 'failed' })
  })
})
