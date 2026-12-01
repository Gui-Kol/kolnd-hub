import { describe, expect, it } from 'vitest'
import { createToolRegistry } from '../gemini/tools/registry'
import type { ToolHandler } from '../gemini/tools/internal'
import { registerActionTools } from '../actions/tools'
import {
  ABSOLEM_HELP_MAX_SECTION_CHARS,
  ABSOLEM_HELP_MAX_SECTIONS,
  ABSOLEM_HELP_TOOL_NAME,
  ABSOLEM_KNOWLEDGE_LAST_UPDATED,
  ABSOLEM_KNOWLEDGE_SECTIONS,
  ABSOLEM_KNOWLEDGE_VERSION,
  buildAbsolemOverview,
  createAbsolemKnowledgeTool,
  normalizeAbsolemText,
  searchAbsolemKnowledge,
  type AbsolemHelpResult
} from './absolemKnowledge'

const EXPECTED_IDS = [
  'voz',
  'memoria',
  'visao',
  'atalhos',
  'temas',
  'permissoes',
  'dados',
  'limites'
]

/** Duas consultas reais por seção, espelhando o teste de alcance do Hub. */
const REACH_QUERIES: Record<string, readonly [string, string]> = {
  voz: ['como ativar a voz', 'quanto tempo dura a sessão de voz'],
  memoria: ['o que a memória guarda', 'como apagar a memória'],
  visao: ['blocklist da visão de tela', 'confirmar captura de tela'],
  atalhos: ['shift insert hud', 'atalho de escuta'],
  temas: ['como mudar o tema', 'personalizar a aparência'],
  permissoes: ['allow ask deny', 'pausa global das ações'],
  dados: ['onde ficam meus dados', 'telemetria analytics'],
  limites: ['o que você não faz', 'limitações do absolem']
}

/** Blocos que `buildAbsolemOverview()` promete e a seção que os sustenta. */
const OVERVIEW_BLOCKS: Record<string, string> = {
  Voz: 'voz',
  Memória: 'memoria',
  'Visão de tela': 'visao',
  Permissões: 'permissoes',
  Atalhos: 'atalhos',
  Temas: 'temas',
  Dados: 'dados'
}

describe('autoconhecimento do Absolem', () => {
  it('tem versão 1.0.0, data de atualização e as 8 seções, sem id repetido', () => {
    expect(ABSOLEM_KNOWLEDGE_VERSION).toBe('1.0.0')
    expect(ABSOLEM_KNOWLEDGE_LAST_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(ABSOLEM_KNOWLEDGE_SECTIONS).toHaveLength(8)
    expect(ABSOLEM_KNOWLEDGE_SECTIONS.map((section) => section.id)).toEqual(EXPECTED_IDS)
    expect(new Set(ABSOLEM_KNOWLEDGE_SECTIONS.map((section) => section.id)).size).toBe(8)
  })

  it('mantém cada body com até 600 caracteres e a base inteira com até 8 KB', () => {
    for (const section of ABSOLEM_KNOWLEDGE_SECTIONS) {
      expect(section.body.length, `${section.id} tem body longo`).toBeLessThanOrEqual(600)
      expect(section.body.trim().length).toBeGreaterThan(0)
      expect(section.keywords.length).toBeGreaterThan(0)
    }
    const totalBytes = ABSOLEM_KNOWLEDGE_SECTIONS.reduce(
      (sum, section) => sum + Buffer.byteLength(section.body, 'utf8'),
      0
    )
    expect(totalBytes).toBeLessThanOrEqual(8 * 1024)
  })

  it('mantém o overview compacto em até 1.000 bytes', () => {
    const overview = buildAbsolemOverview()

    expect(Buffer.byteLength(overview, 'utf8')).toBeLessThanOrEqual(1_000)
    for (const label of [
      'Voz',
      'Memória',
      'Visão de tela',
      'Permissões',
      'Atalhos',
      'Temas',
      'Dados'
    ]) {
      expect(overview).toContain(label)
    }
    expect(overview).toContain('%APPDATA%\\absolem')
    expect(overview).toContain('não está documentado')
    expect(overview).toContain('não abra telas')
  })

  it('não contém segredo nem caminho pessoal', () => {
    const fullText = JSON.stringify(ABSOLEM_KNOWLEDGE_SECTIONS) + buildAbsolemOverview()
    expect(fullText).not.toContain('AIza')
    expect(fullText).not.toContain('C:\\Users\\')
    expect(fullText).not.toMatch(/api[_-]?key/i)
  })

  it('normaliza acentos e caixa na consulta', () => {
    expect(normalizeAbsolemText('Memória')).toBe('memoria')
    expect(normalizeAbsolemText('  VISÃO DE TELA  ')).toBe('visao de tela')
    expect(searchAbsolemKnowledge('memoria').sections[0]?.id).toBe('memoria')
  })

  it('acha voz, memória, visão e atalhos por consultas reais', () => {
    expect(searchAbsolemKnowledge('como ativar a voz').sections[0]?.id).toBe('voz')
    expect(searchAbsolemKnowledge('quanto tempo dura a sessão de voz').sections[0]?.id).toBe('voz')
    expect(searchAbsolemKnowledge('o que a memória guarda').sections[0]?.id).toBe('memoria')
    expect(searchAbsolemKnowledge('como apagar a memória').sections[0]?.id).toBe('memoria')
    expect(searchAbsolemKnowledge('blocklist da visão de tela').sections[0]?.id).toBe('visao')
    expect(searchAbsolemKnowledge('confirmar captura de tela').sections[0]?.id).toBe('visao')
    expect(searchAbsolemKnowledge('shift insert hud').sections[0]?.id).toBe('atalhos')
    expect(searchAbsolemKnowledge('atalho de escuta').sections[0]?.id).toBe('atalhos')
  })

  it('acha temas, permissões, dados e limites por consultas reais', () => {
    expect(searchAbsolemKnowledge('como mudar o tema').sections[0]?.id).toBe('temas')
    expect(searchAbsolemKnowledge('allow ask deny').sections[0]?.id).toBe('permissoes')
    expect(searchAbsolemKnowledge('pausa global das ações').sections[0]?.id).toBe('permissoes')
    expect(searchAbsolemKnowledge('onde ficam meus dados').sections[0]?.id).toBe('dados')
    expect(searchAbsolemKnowledge('telemetria analytics').sections[0]?.id).toBe('dados')
    expect(searchAbsolemKnowledge('o que você não faz').sections[0]?.id).toBe('limites')
    expect(searchAbsolemKnowledge('wake word').sections[0]?.id).toBe('voz')
  })

  it('encontra cada uma das 8 seções por pelo menos 2 consultas reais', () => {
    expect(Object.keys(REACH_QUERIES).sort()).toEqual([...EXPECTED_IDS].sort())
    for (const [id, queries] of Object.entries(REACH_QUERIES)) {
      for (const query of queries) {
        const result = searchAbsolemKnowledge(query, { limit: 4 })
        expect(
          result.sections.map((section) => section.id),
          `"${query}" deveria alcançar ${id}`
        ).toContain(id)
      }
    }
  })

  it('overview só cita blocos que têm seção correspondente', () => {
    const overview = buildAbsolemOverview()
    const ids = new Set(ABSOLEM_KNOWLEDGE_SECTIONS.map((section) => section.id))

    expect(Object.values(OVERVIEW_BLOCKS).sort()).toEqual(
      [...ids].filter((id) => id !== 'limites').sort()
    )
    for (const [label, id] of Object.entries(OVERVIEW_BLOCKS)) {
      const section = ABSOLEM_KNOWLEDGE_SECTIONS.find((entry) => entry.id === id)
      expect(overview).toContain(label)
      expect(section, `overview cita "${label}" sem seção ${id}`).toBeDefined()
      expect(`${section?.title} ${section?.body}`).toContain(label)
    }
  })

  it('sem resultado devolve overview e a lista com os 8 tópicos', () => {
    const result = searchAbsolemKnowledge('receita de bolo de cenoura')

    expect(result.sections).toEqual([])
    expect(result.overview).toBe(buildAbsolemOverview())
    expect(result.topics).toHaveLength(8)
    expect(result.topics.map((topic) => topic.title)).toContain('Visão de tela')
  })

  it('respeita o limite de seções', () => {
    expect(
      searchAbsolemKnowledge('voz memoria tela atalhos tema', { limit: 1 }).sections
    ).toHaveLength(1)
    expect(searchAbsolemKnowledge('absolem', { limit: 99 }).sections.length).toBeLessThanOrEqual(8)
  })
})

describe('ferramenta absolem_help', () => {
  function callAbsolemHelp(args: Record<string, unknown>): AbsolemHelpResult {
    return createAbsolemKnowledgeTool().handler(args) as AbsolemHelpResult
  }

  it('declara a definição: internal, não sensível, timeout de 5 s e topic 1–120', () => {
    const entry = createAbsolemKnowledgeTool()

    expect(entry.definition.name).toBe(ABSOLEM_HELP_TOOL_NAME)
    expect(entry.definition.category).toBe('internal')
    expect(entry.definition.sensitive).toBe(false)
    expect(entry.definition.timeoutMs).toBe(5_000)
    expect(entry.definition.parameters).toMatchObject({
      required: ['topic'],
      properties: {
        topic: { type: 'string', minLength: 1, maxLength: 120 }
      }
    })
  })

  it('devolve seções, overview, versão e data', () => {
    const result = callAbsolemHelp({ topic: 'como ativar a voz' })

    expect(result.sections[0]?.id).toBe('voz')
    expect(result.sections[0]?.body).toContain('Control+Alt+Space')
    expect(result.overview).toBe(buildAbsolemOverview())
    expect(result.knowledgeVersion).toBe(ABSOLEM_KNOWLEDGE_VERSION)
    expect(result.lastUpdated).toBe(ABSOLEM_KNOWLEDGE_LAST_UPDATED)
  })

  it('devolve no máximo 2 seções e até 1.500 caracteres de corpo', () => {
    const result = callAbsolemHelp({
      topic: 'voz memória tela atalhos tema permissões dados limites'
    })

    expect(result.sections.length).toBeGreaterThan(0)
    expect(result.sections.length).toBeLessThanOrEqual(ABSOLEM_HELP_MAX_SECTIONS)
    const chars = result.sections.reduce((sum, section) => sum + section.body.length, 0)
    expect(chars).toBeLessThanOrEqual(ABSOLEM_HELP_MAX_SECTION_CHARS)
  })

  it('sem resultado devolve overview e a lista de tópicos, sem seções', () => {
    const result = callAbsolemHelp({ topic: 'receita de bolo de cenoura' })

    expect(result.sections).toEqual([])
    expect(result.overview.length).toBeGreaterThan(0)
    expect(result.topics).toHaveLength(8)
    expect(result.topics?.map((topic) => topic.id)).toContain('permissoes')
  })

  it('registra no registry via registerActionTools', () => {
    const registry = createToolRegistry()
    const handlers = new Map<string, ToolHandler>()
    const entry = createAbsolemKnowledgeTool()

    const result = registerActionTools(registry, handlers, [entry])

    expect(result).toEqual({ ok: true, errors: [] })
    expect(registry.getTool('absolem_help')?.name).toBe('absolem_help')
    expect(handlers.get('absolem_help')).toBe(entry.handler)
    expect(registry.validateArguments('absolem_help', { topic: 'voz' }).ok).toBe(true)
    expect(registry.validateArguments('absolem_help', {}).ok).toBe(false)
  })
})
