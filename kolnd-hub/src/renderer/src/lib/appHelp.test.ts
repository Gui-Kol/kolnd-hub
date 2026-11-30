import { describe, it, expect } from 'vitest'
import type { AppConfig } from '../types'
import { appHelpTips } from './appHelp'

/** App mínimo válido; cada teste ajusta só o que importa para as dicas. */
function makeApp(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    id: 'app-custom',
    name: 'Programa de teste',
    description: 'Descrição do programa de teste.',
    icon: '🧪',
    color: '#00AAFF',
    gradient: 'from-sky-500 to-blue-600',
    command: 'programa.exe',
    cwd: '.',
    category: 'dev',
    tags: ['teste'],
    ...overrides
  }
}

describe('appHelpTips', () => {
  it('Absolem recebe as dicas base + específicas (4)', () => {
    const tips = appHelpTips(makeApp({ id: 'absolem', name: 'Absolem' }))
    expect(tips).toHaveLength(4)
    expect(tips).toEqual([
      'Clique em Iniciar para abrir Absolem pelo Hub — o mesmo botão encerra o programa.',
      'Clique no card para ver o comando, a pasta e a saída do programa.',
      'A chave do Gemini é gratuita e gerada no Google AI Studio — use o atalho Obter API Key do card e siga o passo a passo da seção Chave do Gemini.',
      'Peça para ele olhar a tela quando precisar de ajuda com o que está vendo.'
    ])
  })

  it('Kloud Games recebe as dicas base + específicas (4)', () => {
    const tips = appHelpTips(makeApp({ id: 'kloud-games', name: 'Kloud Games' }))
    expect(tips).toHaveLength(4)
    expect(tips).toEqual([
      'Clique em Iniciar para abrir Kloud Games pelo Hub — o mesmo botão encerra o programa.',
      'Clique no card para ver o comando, a pasta e a saída do programa.',
      'Pareie o Moonlight com este PC pelo endereço exibido no card.',
      'Ative o Modo remoto para jogar de fora da sua rede local (ZeroTier).'
    ])
  })

  it('app custom com URL recebe base + dica de navegador (3)', () => {
    const tips = appHelpTips(makeApp({ name: 'Painel', url: 'http://localhost:3000' }))
    expect(tips).toHaveLength(3)
    expect(tips[2]).toBe(
      'Com o programa aberto, use Abrir no navegador para acessar a interface web.'
    )
  })

  it('app sem URL e id desconhecido recebe só as dicas base (2)', () => {
    const tips = appHelpTips(makeApp())
    expect(tips).toHaveLength(2)
    expect(tips).toEqual([
      'Clique em Iniciar para abrir Programa de teste pelo Hub — o mesmo botão encerra o programa.',
      'Clique no card para ver o comando, a pasta e a saída do programa.'
    ])
  })
})
