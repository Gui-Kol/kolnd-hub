import { describe, expect, it } from 'vitest'
import {
  HUB_KNOWLEDGE_SECTIONS,
  HUB_KNOWLEDGE_VERSION,
  buildHubOverview,
  normalizeHubText,
  searchHubKnowledge
} from './hubKnowledge'

const EXPECTED_IDS = [
  'visao-geral',
  'ferramentas',
  'biblioteca',
  'meu-pc',
  'hud',
  'acesso-remoto',
  'primeira-execucao',
  'configuracoes',
  'desinstalacao',
  'privacidade-seguranca',
  'problemas-comuns',
  'limites',
  'chat',
  'notificacoes-titulos',
  'registro-diagnostico',
  'backup-restauracao',
  'temas',
  'atalhos-requisitos',
  'instalacao-atualizacao',
  'organizador'
]

/** Duas consultas reais por seção, cobrindo os temas adicionados na task 03. */
const REACH_QUERIES: Record<string, readonly [string, string]> = {
  'visao-geral': ['o que é o kolnd hub', 'páginas do hub'],
  ferramentas: ['iniciar e parar programas', 'card do absolem'],
  biblioteca: ['adicionar jogo', 'steam epic minecraft'],
  'meu-pc': ['aba memória ram', 'atualizações winget'],
  hud: ['hud no jogo', 'fps do jogo'],
  'acesso-remoto': ['zerotier moonlight', 'jogar fora de casa'],
  'primeira-execucao': ['primeira execução', 'instalar o kloud games'],
  configuracoes: ['salvar alterações', 'configurações do hub'],
  desinstalacao: ['desinstalar o kolnd hub', 'apagar meus dados'],
  'privacidade-seguranca': ['telemetria do hub', 'onde fica a chave gemini'],
  'problemas-comuns': ['diretório não encontrado', 'solução de problema'],
  limites: ['limitações do absolem', 'limites do absolem'],
  chat: ['go live discord', 'chat não carrega'],
  'notificacoes-titulos': ['notificação de programa parou', 'gerenciador de títulos logs'],
  'registro-diagnostico': ['registro de uso', 'copiar diagnóstico'],
  'backup-restauracao': ['backup e restauração', 'importar configuração'],
  temas: ['mudar o tema do hub', 'temas claros'],
  'atalhos-requisitos': ['requisitos do windows', 'atalhos de teclado'],
  'instalacao-atualizacao': ['instalador nsis', 'nova atualização disponível'],
  organizador: ['kanban tarefas frentes', 'plano do dia organizador']
}

/** Telas/extras que `buildHubOverview()` promete e a seção que os sustenta. */
const OVERVIEW_SECTIONS: Record<string, string> = {
  Ferramentas: 'ferramentas',
  Biblioteca: 'biblioteca',
  Chat: 'chat',
  'Meu PC': 'meu-pc',
  Configurações: 'configuracoes',
  Organizador: 'organizador',
  HUD: 'hud',
  'acesso remoto': 'acesso-remoto'
}

/** Sub-abas de Meu PC citadas no overview. */
const MEU_PC_TABS = [
  'Inicialização',
  'Tela',
  'Atualizações',
  'Limpeza',
  'Memória',
  'Benchmark',
  'Monitor'
]

describe('base de conhecimento do Kolnd Hub', () => {
  it('tem versão 1.5.0 e as 20 seções obrigatórias, sem id repetido', () => {
    expect(HUB_KNOWLEDGE_VERSION).toBe('1.5.0')
    expect(HUB_KNOWLEDGE_SECTIONS).toHaveLength(20)
    expect(HUB_KNOWLEDGE_SECTIONS.map((section) => section.id)).toEqual(EXPECTED_IDS)
    expect(new Set(HUB_KNOWLEDGE_SECTIONS.map((section) => section.id)).size).toBe(20)
  })

  it('mantém cada body com até 600 caracteres e a base inteira com até 12 KB', () => {
    for (const section of HUB_KNOWLEDGE_SECTIONS) {
      expect(section.body.length, `${section.id} tem body longo`).toBeLessThanOrEqual(600)
      expect(section.body.trim().length).toBeGreaterThan(0)
    }
    const totalBytes = HUB_KNOWLEDGE_SECTIONS.reduce(
      (sum, section) => sum + Buffer.byteLength(section.body, 'utf8'),
      0
    )
    // O limite subiu de 8 KB para 12 KB na task 03 para acomodar as 7 seções
    // novas (Chat, notificações/títulos, registro/diagnóstico, backup, temas,
    // atalhos/requisitos e instalação/atualização), ainda com body ≤ 600.
    expect(totalBytes).toBeLessThanOrEqual(12 * 1024)
  })

  it('não contém segredo nem caminho pessoal', () => {
    const fullText = JSON.stringify(HUB_KNOWLEDGE_SECTIONS) + buildHubOverview()
    expect(fullText).not.toContain('AIza')
    expect(fullText).not.toContain('C:\\Users\\')
    expect(fullText).not.toMatch(/api[_-]?key/i)
  })

  it('resume as telas e as regras no bloco compacto', () => {
    const overview = buildHubOverview()
    for (const label of ['Ferramentas', 'Biblioteca', 'Chat', 'Meu PC', 'Configurações', 'HUD']) {
      expect(overview).toContain(label)
    }
    expect(overview).toContain('%APPDATA%\\kolnd-hub')
    expect(overview).toContain('%APPDATA%\\absolem')
    expect(overview).toContain('não está documentado')
    expect(overview).toContain('não abra telas')
    expect(overview).toContain('updates.check')
    expect(overview).toContain('criar tarefa no backlog')
    expect(overview).toContain('Suas capacidades no Hub')
    expect(Buffer.byteLength(overview, 'utf8')).toBeLessThanOrEqual(1800)
  })

  it('normaliza acentos e caixa na consulta', () => {
    expect(normalizeHubText('Configurações')).toBe('configuracoes')
    expect(normalizeHubText('  HUD  ')).toBe('hud')
    expect(searchHubKnowledge('configuracoes').sections[0]?.id).toBe('configuracoes')
  })

  it('acha como instalar o Kloud Games na primeira execução', () => {
    const result = searchHubKnowledge('como instalar o Kloud Games')
    expect(result.sections[0]?.id).toBe('primeira-execucao')
    expect(result.sections.length).toBeLessThanOrEqual(2)
  })

  it('entende a conjugação "como instalo" e a frase do teste manual', () => {
    expect(searchHubKnowledge('como instalo o Kloud Games?').sections[0]?.id).toBe(
      'primeira-execucao'
    )
    expect(searchHubKnowledge('como desinstalo o Hub sem perder meus dados?').sections[0]?.id).toBe(
      'desinstalacao'
    )
  })

  it('acha onde fica o HUD', () => {
    const result = searchHubKnowledge('onde fica o HUD')
    expect(result.sections[0]?.id).toBe('hud')
  })

  it('roteia "verificar atualização do Hub" e "criar tarefa no backlog" para as seções certas', () => {
    expect(searchHubKnowledge('verificar atualização do Hub').sections[0]?.id).toBe(
      'instalacao-atualizacao'
    )
    expect(searchHubKnowledge('criar tarefa no backlog').sections[0]?.id).toBe('organizador')
    expect(searchHubKnowledge('nova tarefa no organizador').sections[0]?.id).toBe('organizador')
    expect(
      searchHubKnowledge('o que você pode fazer no Hub').sections.map((section) => section.id)
    ).toContain('limites')
  })

  it('acha desinstalação, biblioteca, Meu PC e ZeroTier', () => {
    expect(searchHubKnowledge('desinstalar').sections[0]?.id).toBe('desinstalacao')
    expect(searchHubKnowledge('biblioteca').sections[0]?.id).toBe('biblioteca')
    expect(searchHubKnowledge('meu pc').sections[0]?.id).toBe('meu-pc')
    expect(searchHubKnowledge('zerotier').sections[0]?.id).toBe('acesso-remoto')
  })

  it('sem resultado devolve overview e a lista com os 20 tópicos', () => {
    const result = searchHubKnowledge('receita de bolo de cenoura')
    expect(result.sections).toEqual([])
    expect(result.overview).toBe(buildHubOverview())
    expect(result.topics).toHaveLength(20)
    expect(result.topics.map((topic) => topic.title)).toContain('HUD')
  })

  it('overview só cita telas e blocos com seção correspondente', () => {
    const overview = buildHubOverview()

    for (const [label, id] of Object.entries(OVERVIEW_SECTIONS)) {
      const section = HUB_KNOWLEDGE_SECTIONS.find((entry) => entry.id === id)
      expect(overview).toContain(label)
      expect(section, `overview cita "${label}" sem seção ${id}`).toBeDefined()
      expect(`${section?.title} ${section?.body}`.toLowerCase()).toContain(label.toLowerCase())
    }

    const meuPc = HUB_KNOWLEDGE_SECTIONS.find((section) => section.id === 'meu-pc')
    for (const tab of MEU_PC_TABS) {
      expect(overview).toContain(tab)
      expect(meuPc?.body, `Meu PC não documenta a aba ${tab}`).toContain(tab)
    }

    const ferramentas = HUB_KNOWLEDGE_SECTIONS.find((section) => section.id === 'ferramentas')
    expect(ferramentas?.body).toContain('Absolem')
    expect(ferramentas?.body).toContain('Kloud Games')
  })

  it('encontra cada seção por pelo menos 2 consultas reais', () => {
    expect(Object.keys(REACH_QUERIES).sort()).toEqual([...EXPECTED_IDS].sort())
    for (const [id, queries] of Object.entries(REACH_QUERIES)) {
      for (const query of queries) {
        const result = searchHubKnowledge(query, { limit: 4 })
        expect(
          result.sections.map((section) => section.id),
          `"${query}" deveria alcançar ${id}`
        ).toContain(id)
      }
    }
  })

  it('respeita o limite de seções', () => {
    const result = searchHubKnowledge('hub kloud games biblioteca', { limit: 1 })
    expect(result.sections).toHaveLength(1)
    expect(searchHubKnowledge('hub', { limit: 99 }).sections.length).toBeLessThanOrEqual(20)
  })
})
