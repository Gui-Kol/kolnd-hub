import { describe, expect, it } from 'vitest'
import { formatBytes, formatDate, parseTagInput, readConfig } from './memoryPanelModel'
import { MEMORY_NOTE_MAX } from '../../../../shared/memory'

describe('memoryPanelModel', () => {
  it('parseTagInput limpa, deduplica e limita a 8 tags', () => {
    expect(parseTagInput(' a, b ,a,, c ')).toEqual(['a', 'b', 'c'])
    expect(parseTagInput('1,2,3,4,5,6,7,8,9')).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    expect(parseTagInput('')).toEqual([])
  })

  it('readConfig rejeita lixo e normaliza a nota', () => {
    expect(readConfig(null)).toBeNull()
    expect(readConfig([])).toBeNull()
    expect(readConfig('texto')).toBeNull()
    expect(readConfig({ note: 'x'.repeat(MEMORY_NOTE_MAX + 10) })).toEqual({
      enabled: true,
      autoExtract: true,
      lastConsolidationAt: null,
      note: 'x'.repeat(MEMORY_NOTE_MAX)
    })
    expect(readConfig({ enabled: false, autoExtract: false, lastConsolidationAt: 10 })).toEqual({
      enabled: false,
      autoExtract: false,
      lastConsolidationAt: 10,
      note: ''
    })
  })

  it('formatadores mantêm o texto da UI', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatDate(null)).toBe('—')
    expect(formatDate(0)).toBe('—')
  })
})
