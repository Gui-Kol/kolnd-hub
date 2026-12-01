import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAT_DELTA_MAX_BUFFER_CHARS, CHAT_DELTA_WINDOW_MS, DeltaCoalescer } from './deltaCoalescer'

function collect(): { texts: string[]; coalescer: DeltaCoalescer } {
  const texts: string[] = []
  const coalescer = new DeltaCoalescer({ emit: (text) => texts.push(text) })
  return { texts, coalescer }
}

describe('DeltaCoalescer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('agrega os pedaços da mesma janela num único lote, na ordem', () => {
    const { texts, coalescer } = collect()
    const chunks = ['ol', 'á', ', ', 'mundo', '!']

    for (const chunk of chunks) coalescer.push(chunk)
    expect(texts).toEqual([])
    expect(coalescer.pendingChars).toBe(chunks.join('').length)

    vi.advanceTimersByTime(CHAT_DELTA_WINDOW_MS)
    expect(texts).toEqual([chunks.join('')])
    expect(coalescer.pendingChars).toBe(0)
  })

  it('usa janela fixa: um pedaço novo não posterga o envio', () => {
    const { texts, coalescer } = collect()

    coalescer.push('a')
    vi.advanceTimersByTime(40)
    coalescer.push('b')
    vi.advanceTimersByTime(10)

    expect(texts).toEqual(['ab'])
  })

  it('faz flush imediato ao atingir o teto de caracteres', () => {
    const texts: string[] = []
    const coalescer = new DeltaCoalescer({ emit: (text) => texts.push(text), maxBufferChars: 5 })

    coalescer.push('abc')
    coalescer.push('de')

    expect(texts).toEqual(['abcde'])
    expect(vi.getTimerCount()).toBe(0)

    coalescer.push('f')
    vi.advanceTimersByTime(CHAT_DELTA_WINDOW_MS)
    expect(texts).toEqual(['abcde', 'f'])
  })

  it('close entrega o pendente e ignora pushes seguintes', () => {
    const { texts, coalescer } = collect()

    coalescer.push('parcial')
    coalescer.close()
    coalescer.push('tarde demais')
    vi.advanceTimersByTime(500)

    expect(texts).toEqual(['parcial'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancel descarta o pendente e o timer sem emitir nada', () => {
    const { texts, coalescer } = collect()

    coalescer.push('descartado')
    coalescer.cancel()
    coalescer.flush()
    vi.advanceTimersByTime(500)

    expect(texts).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignora texto vazio e flush sem pendente', () => {
    const { texts, coalescer } = collect()

    coalescer.push('')
    coalescer.flush()
    vi.advanceTimersByTime(500)

    expect(texts).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reduz ~200 chunks a ~20 eventos sem perder texto', () => {
    const { texts, coalescer } = collect()
    const chunks = Array.from({ length: 200 }, (_, index) => String.fromCharCode(97 + (index % 26)))

    for (const chunk of chunks) {
      coalescer.push(chunk)
      vi.advanceTimersByTime(5)
    }
    coalescer.close()

    // Propriedade: join(pedaços) === join(eventos), na ordem original.
    expect(texts.join('')).toBe(chunks.join(''))
    // 10 pedaços por janela de 50 ms: 200 -> 20 eventos (90% de redução).
    expect(CHAT_DELTA_WINDOW_MS).toBe(50)
    expect(CHAT_DELTA_MAX_BUFFER_CHARS).toBe(512)
    expect(texts).toHaveLength(20)
    expect(texts.length / chunks.length).toBeLessThanOrEqual(0.1)
  })
})
