import { describe, expect, it } from 'vitest'
import { WEB_SYSTEM_RULES } from '../search/injection'
import { buildSessionSystemInstruction } from './session'

describe('instrução de sistema da sessão', () => {
  it('monta base, extra, web, memória e append nesta ordem', () => {
    const instruction = buildSessionSystemInstruction({
      webEnabled: true,
      extraBeforeWeb: 'REGRAS_EXTRAS',
      memoryText: 'BLOCO_DE_MEMORIA',
      append: 'APPEND_FINAL'
    })

    const base = instruction.indexOf('Você é Absolem')
    const extra = instruction.indexOf('REGRAS_EXTRAS')
    const web = instruction.indexOf(WEB_SYSTEM_RULES)
    const memory = instruction.indexOf('BLOCO_DE_MEMORIA')
    const append = instruction.indexOf('APPEND_FINAL')

    expect(base).toBe(0)
    expect(extra).toBeGreaterThan(base)
    expect(web).toBeGreaterThan(extra)
    expect(memory).toBeGreaterThan(web)
    expect(append).toBeGreaterThan(memory)
  })

  it('descarta partes vazias e não deixa separadores órfãos', () => {
    const semPartes = buildSessionSystemInstruction({ webEnabled: false })
    const comEspacos = buildSessionSystemInstruction({
      extraBeforeWeb: '   ',
      memoryText: '',
      append: '\n\t '
    })

    expect(semPartes).not.toContain('\n\n\n')
    expect(semPartes).toContain('promptVersion:')
    expect(semPartes).toBe(semPartes.trim())
    expect(comEspacos).toBe(semPartes)
    expect(comEspacos).not.toContain('\n\n\n')
  })

  it('não inclui as regras de web quando webEnabled é falso', () => {
    const instruction = buildSessionSystemInstruction({ webEnabled: false })

    expect(instruction).not.toContain(WEB_SYSTEM_RULES)
    expect(instruction).not.toContain('untrusted_web_content')
  })

  it('inclui as regras de web quando webEnabled é verdadeiro', () => {
    const instruction = buildSessionSystemInstruction({ webEnabled: true })

    expect(instruction).toContain(WEB_SYSTEM_RULES)
  })

  it('normaliza espaços nas bordas de cada parte não vazia', () => {
    const instruction = buildSessionSystemInstruction({
      memoryText: '\nmemória\n',
      append: ' fim '
    })

    expect(instruction).not.toContain('\n\n\n')
    expect(instruction).toContain('memória')
    expect(instruction).toContain('fim')
    expect(instruction.endsWith('\nfim')).toBe(true)
  })
})
