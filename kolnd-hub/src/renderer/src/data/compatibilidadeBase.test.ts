import { describe, expect, it } from 'vitest'
import { matchGames } from '../../../shared/compatibilidade'
import { AVISO_REQUISITOS, DB_VERSION, JOGOS_REQUISITOS } from './jogosRequisitos'

describe('base local de requisitos', () => {
  it('é versionada, tem pelo menos 20 jogos e ids únicos', () => {
    expect(JOGOS_REQUISITOS.version).toBe(DB_VERSION)
    expect(JOGOS_REQUISITOS.jogos.length).toBeGreaterThanOrEqual(20)
    const ids = JOGOS_REQUISITOS.jogos.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('traz o aviso de dados indicativos', () => {
    expect(AVISO_REQUISITOS).toContain('indicativos')
    expect(AVISO_REQUISITOS).toContain('Não substituem')
  })

  it('todas as entradas têm tiers válidos e mínimo ≤ recomendado', () => {
    for (const item of JOGOS_REQUISITOS.jogos) {
      expect(item.nome.trim().length).toBeGreaterThan(0)
      expect(Array.isArray(item.aliases)).toBe(true)
      for (const requisitos of [item.minimo, item.recomendado]) {
        expect(requisitos.cpu.tier).toBeGreaterThanOrEqual(1)
        expect(requisitos.cpu.tier).toBeLessThanOrEqual(10)
        expect(requisitos.cpu.cores).toBeGreaterThan(0)
        expect(requisitos.gpu.tier).toBeGreaterThanOrEqual(1)
        expect(requisitos.gpu.tier).toBeLessThanOrEqual(10)
        expect(requisitos.gpu.vramGb).toBeGreaterThan(0)
        expect(requisitos.ramGb).toBeGreaterThan(0)
        expect(requisitos.storageGb).toBeGreaterThan(0)
      }
      expect(item.minimo.cpu.tier).toBeLessThanOrEqual(item.recomendado.cpu.tier)
      expect(item.minimo.cpu.cores).toBeLessThanOrEqual(item.recomendado.cpu.cores)
      expect(item.minimo.gpu.tier).toBeLessThanOrEqual(item.recomendado.gpu.tier)
      expect(item.minimo.gpu.vramGb).toBeLessThanOrEqual(item.recomendado.gpu.vramGb)
      expect(item.minimo.ramGb).toBeLessThanOrEqual(item.recomendado.ramGb)
      expect(item.minimo.storageGb).toBeLessThanOrEqual(item.recomendado.storageGb)
    }
  })

  it('encontra jogos conhecidos por nome e alias', () => {
    expect(matchGames('Cyberpunk 2077', JOGOS_REQUISITOS)[0]?.id).toBe('cyberpunk-2077')
    expect(matchGames('RDR2', JOGOS_REQUISITOS)[0]?.id).toBe('red-dead-redemption-2')
    expect(matchGames('GTA 5', JOGOS_REQUISITOS)[0]?.id).toBe('grand-theft-auto-v')
  })
})
