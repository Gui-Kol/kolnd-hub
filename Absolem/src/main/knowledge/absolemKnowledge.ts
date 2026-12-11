import type { ToolEntry } from '../gemini/tools/internal'

/**
 * Base de autoconhecimento do Absolem (task 03).
 *
 * Fonte da verdade: `Absolem/README.md`, `Absolem/docs/memory.md`,
 * `Absolem/docs/consent-matrix.md`, `Absolem/docs/data-lifecycle.md`,
 * `Absolem/docs/wake-word.md` e as telas reais de Configurações. Nada aqui é
 * deduzido: recurso não documentado vira "não está documentado". Cada seção tem
 * `body` curto (≤ 600 caracteres) e o bloco do prompt vem de
 * `buildAbsolemOverview()`.
 *
 * A ferramenta `absolem_help` mora aqui (em vez de um arquivo próprio) para
 * manter o autoconhecimento e seu detalhe sob demanda no mesmo módulo.
 */

export const ABSOLEM_KNOWLEDGE_VERSION = '1.1.0'
export const ABSOLEM_KNOWLEDGE_LAST_UPDATED = '2026-12-10'

export interface AbsolemKnowledgeSection {
  readonly id: string
  readonly title: string
  readonly body: string
  /** Termos de busca (não vão para o modelo). */
  readonly keywords: readonly string[]
}

export interface AbsolemKnowledgeTopic {
  readonly id: string
  readonly title: string
}

export interface AbsolemKnowledgeTopicBody extends AbsolemKnowledgeTopic {
  readonly body: string
}

export interface AbsolemKnowledgeSearchResult {
  /** Seções que casaram com a busca (até `limit`), sem `keywords`. */
  readonly sections: AbsolemKnowledgeTopicBody[]
  /** Bloco compacto sempre presente no prompt. */
  readonly overview: string
  /** Todos os tópicos disponíveis — usado quando não há resultado. */
  readonly topics: readonly AbsolemKnowledgeTopic[]
}

export interface AbsolemKnowledgeSearchOptions {
  /** Quantidade máxima de seções devolvidas (padrão 2). */
  readonly limit?: number
}

/** Ordem fixa das 8 seções. */
export const ABSOLEM_KNOWLEDGE_SECTIONS: readonly AbsolemKnowledgeSection[] = [
  {
    id: 'voz',
    title: 'Voz',
    body:
      'Voz: ative com o clique no avatar ou o atalho global Control+Alt+Space (ajustável na aba Voz). ' +
      'O microfone só abre com consentimento; negar encerra a sessão. A sessão termina sozinha após 15 min ' +
      'por padrão (limite ajustável de 5 a 30 min na aba Voz) ou 20 s de silêncio; o barge-in interrompe a fala ' +
      'do Absolem. Não há wake word na v1: nada escuta antes do clique ou do atalho. Ocultar o overlay encerra ' +
      'a captura.',
    keywords: [
      'voz',
      'falar',
      'microfone',
      'escuta',
      'escutar',
      'ativar voz',
      'control+alt+space',
      'sessão',
      'sessao',
      'limite de sessão',
      'silencio',
      'silêncio',
      'barge-in',
      'wake word',
      'palavra de ativação',
      'voice',
      'microphone'
    ]
  },
  {
    id: 'memoria',
    title: 'Memória',
    body:
      'Memória: banco SQLite local (memory.sqlite + FTS5) em %APPDATA%\\absolem, com memórias ' +
      'fact/preference/profile/temporary, tags, confiança e fixação. A extração automática roda ao fim da ' +
      'sessão de voz e a cada 6 turnos, com confiança mínima 0,6 e até 400 caracteres por memória; turnos de ' +
      'voz só são gravados com a memória ligada. Na aba Memória, a "Memória em texto" (nota livre, até 16.000 ' +
      'caracteres) entra sempre no início da sessão. "Apagar tudo" exige digitar APAGAR TUDO e roda VACUUM; ' +
      'desligar a memória pausa sem apagar.',
    keywords: [
      'memória',
      'memoria',
      'lembrar',
      'lembra',
      'guardar',
      'nota',
      'nota livre',
      'memória em texto',
      'apagar memória',
      'apagar tudo',
      'esquecer',
      'sqlite',
      'memory',
      'memories',
      'preferência'
    ]
  },
  {
    id: 'visao',
    title: 'Visão de tela',
    body:
      'Visão de tela: na aba Permissões, o seletor "Política de captura" tem Desligada, Perguntar a cada ' +
      'captura e Ligada para o modo sob demanda (padrão). Em Perguntar, cada captura pede confirmação nativa; ' +
      'em Ligada, a captura sob demanda roda sem diálogo, sempre com indicador visível. A "Blocklist da visão de ' +
      'tela" bloqueia títulos/processos que contenham os termos, sem diferenciar maiúsculas. Capturas ficam só ' +
      'em memória: não há gravação, galeria ou histórico. O conteúdo da tela é entrada não confiável.',
    keywords: [
      'visão',
      'visao',
      'tela',
      'captura',
      'screenshot',
      'blocklist',
      'bloquear tela',
      'indicador',
      'perguntar',
      'modo sob demanda',
      'screen',
      'vision',
      'privacy screen'
    ]
  },
  {
    id: 'atalhos',
    title: 'Atalhos',
    body:
      'Atalhos: Control+Alt+A mostra ou oculta o overlay; Control+Alt+Space inicia a escuta por voz (padrão, ' +
      'ajustável na aba Voz); Control+Alt+P pausa ou retoma todas as ações. Shift+Insert liga/desliga o HUD do ' +
      'Kolnd Hub (não é do Absolem) e pode ser trocado na aba Monitor do Hub. Na bandeja, o clique esquerdo ' +
      'alterna o overlay e o direito abre Abrir Overlay, Configurações e Sair. Fechar a janela não encerra o ' +
      'Absolem; use Sair.',
    keywords: [
      'atalho',
      'atalhos',
      'teclado',
      'shortcut',
      'control+alt+a',
      'control+alt+p',
      'control+alt+space',
      'shift+insert',
      'hud',
      'bandeja',
      'tray',
      'overlay',
      'pausa'
    ]
  },
  {
    id: 'temas',
    title: 'Temas',
    body:
      'Temas: a aba Aparência concentra a personalização do avatar e da janela: presets, estilo (Clássico, ' +
      'Neon, Wireframe, Líquido), roupa, acessórios, partículas, posição e tamanho do overlay. "Exportar tema…" ' +
      'gera um JSON do tema vigente; a importação valida o arquivo antes de aplicar. A v1 não tem temas claros. ' +
      'O Kolnd Hub não tem seletor de tema documentado; a personalização visual documentada é a do Absolem.',
    keywords: [
      'tema',
      'temas',
      'aparência',
      'aparencia',
      'theme',
      'cores',
      'estilo',
      'preset',
      'avatar',
      'personalizar',
      'dark',
      'claro',
      'escuro'
    ]
  },
  {
    id: 'permissoes',
    title: 'Permissões',
    body:
      'Permissões: cada categoria (abrir/fechar programas, ler/gravar arquivos, energia, controlar janelas e ' +
      'interface, pesquisa web) tem três decisões: Permitir (executa sem perguntar), Perguntar (confirma a cada ' +
      'uso) e Negar (bloqueia). Instalações novas começam com as categorias liberadas; energia e UI Automation ' +
      'exigem confirmação explícita ao voltar para Permitir. A pausa global, no checkbox "Pausar todas as ações" ' +
      'ou em Control+Alt+P, vence qualquer categoria: a próxima ação é recusada antes da confirmação. Uma ação ' +
      'já confirmada termina.',
    keywords: [
      'permissão',
      'permissao',
      'permissões',
      'allow',
      'ask',
      'deny',
      'permitir',
      'perguntar',
      'negar',
      'pausa global',
      'pausar ações',
      'permissions',
      'consentimento',
      'uac'
    ]
  },
  {
    id: 'dados',
    title: 'Privacidade e dados',
    body:
      'Dados e privacidade: tudo fica em %APPDATA%\\absolem — config.json, memory.sqlite (+ WAL/SHM), ' +
      'secrets.bin, logs, audit e Crashpad. O banco de memória não é cifrado na v1; a proteção é a ACL do perfil ' +
      'do Windows. Só a chave do Gemini é cifrada, com safeStorage/DPAPI, em secrets.bin. Não há telemetria, ' +
      'analytics nem envio automático; crash reports são locais e o diagnóstico fica no PC. Nada vai ao Gemini ' +
      'antes de haver chave. Logs têm redação de segredos; a auditoria grava metadados, não conteúdo. Apagar não ' +
      'é garantia forense.',
    keywords: [
      'privacidade',
      'dados',
      'telemetria',
      'telemetry',
      'dpapi',
      'safestorage',
      'chave',
      'gemini',
      'secrets',
      'apagar dados',
      'local',
      'logs',
      'crashpad',
      'backup',
      'segurança'
    ]
  },
  {
    id: 'limites',
    title: 'Limites',
    body:
      'Limites: o Absolem roda só no Windows 10/11 x64, é atualizado junto com o Kolnd Hub e não tem ' +
      'instalador, versão ou updater próprios. Não há wake word, temas claros, marketplace, múltiplas conversas ' +
      'nem auto-update na v1. Com pedido do usuário, ele opera o Hub pelo controle local (páginas, apps/jogos, ' +
      'verificar atualização, Organizador); sem pedido, não age no Hub por conta própria. Em ' +
      'tela cheia exclusiva o overlay pode sumir. O executável pede UAC a cada abertura. O custo do Gemini é da ' +
      'conta Google do usuário e a extração de memória também usa o modelo.',
    keywords: [
      'limites',
      'limitações',
      'limitacoes',
      'não faz',
      'nao faz',
      'não pode',
      'nao pode',
      'wake word',
      'temas claros',
      'marketplace',
      'múltiplas conversas',
      'auto-update',
      'windows',
      'uac',
      'custo',
      'gemini'
    ]
  }
]

const STOPWORDS = new Set([
  'como',
  'onde',
  'que',
  'qual',
  'quais',
  'para',
  'por',
  'com',
  'sem',
  'uma',
  'um',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'o',
  'a',
  'os',
  'as',
  'e',
  'em',
  'no',
  'na',
  'ao',
  'aos',
  'eh',
  'faz',
  'sobre'
])

/**
 * Normaliza para busca: minúsculas, sem acentos e só letras/números/espaços.
 * Mesma regra da base do Hub, para consultas do usuário funcionarem igual.
 */
export function normalizeAbsolemText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** Tokens úteis da consulta (sem artigos/preposições comuns). */
export function absolemQueryTokens(query: string): string[] {
  return normalizeAbsolemText(query)
    .split(' ')
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
}

/** Bloco compacto do Absolem sempre presente no prompt de sistema. */
export function buildAbsolemOverview(): string {
  return [
    'Absolem (Windows): assistente de IA na área de trabalho, embutido no Kolnd Hub.',
    'Voz: ative pelo clique no avatar ou Control+Alt+Space; sessão padrão de 15 min (5–30 na aba Voz) e 20 s de silêncio encerram; sem wake word.',
    'Memória: SQLite local em %APPDATA%\\absolem, com extração automática e nota livre na aba Memória; "Apagar tudo" exige APAGAR TUDO.',
    'Visão de tela: Desligada, Perguntar ou Ligada, com blocklist e indicador; capturas só em memória.',
    'Permissões: Permitir/Perguntar/Negar por categoria e pausa global em Control+Alt+P.',
    'Atalhos: Control+Alt+A overlay, Control+Alt+Space voz e Control+Alt+P pausa; Shift+Insert é o HUD do Hub.',
    'Temas: aba Aparência; sem temas claros na v1.',
    'Dados: só a chave do Gemini é cifrada (DPAPI); sem telemetria.',
    'Regras: responda com os nomes exatos das abas; não invente recurso do Absolem; se não estiver nesta base, diga que não está documentado; não abra telas do Hub sem pedido — com pedido, use hub_control/organizer_*.'
  ].join('\n')
}

function scoreSection(section: AbsolemKnowledgeSection, tokens: readonly string[]): number {
  const title = normalizeAbsolemText(`${section.id} ${section.title}`)
  const keywords = normalizeAbsolemText(section.keywords.join(' '))
  const body = normalizeAbsolemText(section.body)
  let score = 0
  for (const token of tokens) {
    if (title.includes(token)) score += 4
    if (keywords.includes(token)) score += 4
    if (body.includes(token)) score += 1
  }
  return score
}

/**
 * Busca por tema com a mesma normalização da base do Hub. Devolve no máximo
 * `limit` seções (padrão 2) ordenadas por relevância; sem resultado, devolve
 * `sections: []` e a lista de tópicos para o modelo oferecer.
 */
export function searchAbsolemKnowledge(
  query: string,
  options: AbsolemKnowledgeSearchOptions = {}
): AbsolemKnowledgeSearchResult {
  const limit = Math.max(
    1,
    Math.min(ABSOLEM_KNOWLEDGE_SECTIONS.length, Math.trunc(options.limit ?? 2))
  )
  const topics = ABSOLEM_KNOWLEDGE_SECTIONS.map(({ id, title }) => ({ id, title }))
  const tokens = absolemQueryTokens(query)
  if (tokens.length === 0) {
    return { sections: [], overview: buildAbsolemOverview(), topics }
  }

  const ranked = ABSOLEM_KNOWLEDGE_SECTIONS.map((section, index) => ({
    section,
    index,
    score: scoreSection(section, tokens)
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)

  return {
    sections: ranked.map(({ section }) => ({
      id: section.id,
      title: section.title,
      body: section.body
    })),
    overview: buildAbsolemOverview(),
    topics
  }
}

export const ABSOLEM_HELP_TOOL_NAME = 'absolem_help'
export const ABSOLEM_HELP_MAX_SECTIONS = 2
export const ABSOLEM_HELP_MAX_SECTION_CHARS = 1_500

export interface AbsolemHelpResult {
  readonly sections: readonly AbsolemKnowledgeTopicBody[]
  readonly overview: string
  readonly knowledgeVersion: string
  readonly lastUpdated: string
  /** Presente somente quando nenhuma seção casou. */
  readonly topics?: readonly AbsolemKnowledgeTopic[]
}

function fitSections(matched: readonly AbsolemKnowledgeTopicBody[]): AbsolemKnowledgeTopicBody[] {
  const sections: AbsolemKnowledgeTopicBody[] = []
  let used = 0
  for (const section of matched) {
    if (sections.length >= ABSOLEM_HELP_MAX_SECTIONS) break
    const remaining = ABSOLEM_HELP_MAX_SECTION_CHARS - used
    if (remaining <= 0) break
    const body = section.body.length <= remaining ? section.body : section.body.slice(0, remaining)
    sections.push({ id: section.id, title: section.title, body })
    used += body.length
  }
  return sections
}

/**
 * Ferramenta `absolem_help`: detalhe sob demanda do autoconhecimento.
 *
 * O prompt já carrega `buildAbsolemOverview()`; esta ferramenta devolve no
 * máximo 2 seções (até 1.500 caracteres de corpo) para não inflar a resposta.
 * Sem resultado, devolve o overview e os tópicos disponíveis.
 */
export function createAbsolemKnowledgeTool(): ToolEntry {
  return {
    definition: {
      name: ABSOLEM_HELP_TOOL_NAME,
      description:
        'Consulta a base de autoconhecimento do Absolem (voz, memória, visão de tela, atalhos, ' +
        'temas, permissões, dados e limites) por tema. Devolve no máximo 2 seções.',
      parameters: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description:
              'Tema em texto, por exemplo "como ativar a voz", "apagar memória", "blocklist" ou "atalhos".',
            minLength: 1,
            maxLength: 120
          }
        },
        required: ['topic'],
        additionalProperties: false
      },
      sensitive: false,
      category: 'internal',
      timeoutMs: 5_000
    },
    handler: (args): AbsolemHelpResult => {
      const topic = typeof args.topic === 'string' ? args.topic.trim() : ''
      const result = searchAbsolemKnowledge(topic, { limit: ABSOLEM_HELP_MAX_SECTIONS })
      const sections = fitSections(result.sections)

      if (sections.length === 0) {
        return {
          sections,
          overview: result.overview,
          knowledgeVersion: ABSOLEM_KNOWLEDGE_VERSION,
          lastUpdated: ABSOLEM_KNOWLEDGE_LAST_UPDATED,
          topics: result.topics
        }
      }
      return {
        sections,
        overview: result.overview,
        knowledgeVersion: ABSOLEM_KNOWLEDGE_VERSION,
        lastUpdated: ABSOLEM_KNOWLEDGE_LAST_UPDATED
      }
    }
  }
}
