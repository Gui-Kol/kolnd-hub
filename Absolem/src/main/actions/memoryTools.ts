import type { ToolEntry } from '../gemini/tools/internal'
import type { MemoryService } from '../ipc/memory'
import { getMemoryRuntime } from '../memory/instance'
import { containsSensitiveContent } from '../memory/extract'
import {
  MEMORY_CONTENT_MAX,
  MEMORY_TAGS_MAX,
  MEMORY_TAG_MAX,
  isMemoryKind,
  type MemoryKind
} from '../../shared/memory'

/**
 * Ferramentas de memória explícita (task 04/T2).
 *
 * `remember`/`search_memories` são leitura/escrita interna sem confirmação;
 * `forget` usa a categoria `memory.delete` (default `ask`), então o roteador
 * pede confirmação nativa antes de apagar. O serviço é resolvido a cada
 * chamada porque o banco pode estar indisponível na inicialização.
 */

export interface MemoryToolsDeps {
  /** Injeção de teste; em produção resolve o runtime compartilhado na hora. */
  getService?: () => MemoryService | null
}

const SEARCH_DEFAULT_LIMIT = 10
const SEARCH_MAX_LIMIT = 20
const MAX_QUERY_CHARS = 500

function friendlyError(action: string, err: unknown): Error {
  const message = (err instanceof Error ? err.message : String(err)).trim()
  if (message.startsWith('Não consegui')) return new Error(message)
  return new Error(`Não consegui ${action}: ${message || 'erro desconhecido.'}`)
}

function missingService(action: string): Error {
  return new Error(`Não consegui ${action}: a memória não está disponível agora.`)
}

function optionalKind(value: unknown): MemoryKind | undefined {
  if (value === undefined) return undefined
  if (!isMemoryKind(value)) {
    throw new Error('tipo de memória inválido (use fact, preference, profile ou temporary).')
  }
  return value
}

/** Tags com limite de 8 itens e 30 caracteres, sem duplicatas vazias. */
function parseTags(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('as tags devem ser uma lista de textos.')
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new Error('cada tag deve ser um texto.')
    const tag = item.trim().replace(/\s+/g, ' ')
    if (!tag) continue
    if (tag.length > MEMORY_TAG_MAX) {
      throw new Error(`cada tag deve ter no máximo ${MEMORY_TAG_MAX} caracteres.`)
    }
    const key = tag.toLocaleLowerCase('pt-BR')
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length > MEMORY_TAGS_MAX) {
      throw new Error(`use no máximo ${MEMORY_TAGS_MAX} tags.`)
    }
  }
  return tags
}

function normalizeContentForMatch(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR')
}

function searchLimit(value: unknown): number {
  if (value === undefined) return SEARCH_DEFAULT_LIMIT
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > SEARCH_MAX_LIMIT
  ) {
    throw new Error(`o limite deve ficar entre 1 e ${SEARCH_MAX_LIMIT}.`)
  }
  return value
}

export function createMemoryTools(deps: MemoryToolsDeps = {}): ToolEntry[] {
  const getService =
    deps.getService ?? ((): MemoryService | null => getMemoryRuntime()?.service ?? null)

  return [
    {
      definition: {
        name: 'remember',
        description:
          'Grava uma memória durável sobre o usuário quando ele pedir ("lembre disso"). ' +
          'Não registre senhas, chaves, tokens ou números de cartão.',
        parameters: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              description: 'Frase curta e autossuficiente a lembrar.',
              minLength: 1,
              maxLength: MEMORY_CONTENT_MAX
            },
            kind: {
              type: 'string',
              description: 'fact (padrão), preference, profile ou temporary.',
              enum: ['fact', 'preference', 'profile', 'temporary']
            },
            tags: {
              type: 'array',
              description: 'Até 8 tags curtas (30 caracteres cada).',
              maxItems: MEMORY_TAGS_MAX,
              items: { type: 'string', maxLength: MEMORY_TAG_MAX }
            }
          },
          required: ['content'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: (args) => {
        const service = getService()
        if (!service) throw missingService('lembrar')

        const content = typeof args.content === 'string' ? args.content.trim() : ''
        if (!content) throw new Error('Não consegui lembrar: o conteúdo está vazio.')
        if (content.length > MEMORY_CONTENT_MAX) {
          throw new Error(
            `Não consegui lembrar: o conteúdo passa de ${MEMORY_CONTENT_MAX} caracteres.`
          )
        }
        if (containsSensitiveContent(content)) {
          throw new Error(
            'Não consegui lembrar: isso parece conter senha, chave, token ou cartão; não registro segredos.'
          )
        }

        try {
          const kind = optionalKind(args.kind) ?? 'fact'
          const tags = parseTags(args.tags)
          const memory = service.create({
            kind,
            content,
            tags,
            confidence: 1,
            source: 'user'
          })
          return {
            id: memory.id,
            kind: memory.kind,
            content: memory.content,
            tags: memory.tags,
            message: 'Memória registrada.'
          }
        } catch (err) {
          throw friendlyError('lembrar', err)
        }
      }
    },
    {
      definition: {
        name: 'search_memories',
        description: 'Busca memórias já registradas por texto (leitura, sem alterar nada).',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Palavra ou assunto a procurar.',
              minLength: 1,
              maxLength: MAX_QUERY_CHARS
            },
            limit: {
              type: 'integer',
              description: `Máximo de resultados (1 a ${SEARCH_MAX_LIMIT}).`,
              minimum: 1,
              maximum: SEARCH_MAX_LIMIT
            }
          },
          required: ['query'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: (args) => {
        const service = getService()
        if (!service) throw missingService('buscar memórias')

        const query = typeof args.query === 'string' ? args.query.trim() : ''
        if (!query) throw new Error('Não consegui buscar memórias: informe o que procurar.')
        if (query.length > MAX_QUERY_CHARS) {
          throw new Error(
            `Não consegui buscar memórias: a busca passa de ${MAX_QUERY_CHARS} caracteres.`
          )
        }

        try {
          const limit = searchLimit(args.limit)
          const memories = service.search(query, limit).map((memory) => ({
            id: memory.id,
            kind: memory.kind,
            content: memory.content,
            tags: memory.tags,
            confidence: memory.confidence,
            pinned: memory.pinned
          }))
          return {
            memories,
            count: memories.length,
            message:
              memories.length === 0
                ? 'Nenhuma memória encontrada.'
                : `${memories.length} memória(s) encontrada(s).`
          }
        } catch (err) {
          throw friendlyError('buscar memórias', err)
        }
      }
    },
    {
      definition: {
        name: 'forget',
        description:
          'Apaga uma memória pelo id ou pelo conteúdo exato. Exige confirmação (categoria ' +
          'memory.delete). Informe id OU content, nunca os dois.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Id da memória devolvido por search_memories.',
              minLength: 1,
              maxLength: 100
            },
            content: {
              type: 'string',
              description: 'Conteúdo exato da memória, quando não se tem o id.',
              minLength: 1,
              maxLength: MEMORY_CONTENT_MAX
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'memory.delete',
        timeoutMs: 5_000
      },
      handler: (args) => {
        const service = getService()
        if (!service) throw missingService('esquecer')

        const id = typeof args.id === 'string' ? args.id.trim() : ''
        const content = typeof args.content === 'string' ? args.content.trim() : ''
        if (!id && !content) {
          throw new Error('Não consegui esquecer: informe o id ou o conteúdo da memória.')
        }
        if (id && content) {
          throw new Error('Não consegui esquecer: informe apenas um, id ou conteúdo.')
        }

        try {
          if (id) {
            const removed = service.remove(id)
            if (!removed) {
              throw new Error('memória não encontrada.')
            }
            return { id, message: 'Memória apagada.' }
          }

          const target = normalizeContentForMatch(content)
          const matches = service
            .list({ limit: 5000 })
            .memories.filter((memory) => normalizeContentForMatch(memory.content) === target)
          if (matches.length === 0) {
            throw new Error('nenhuma memória corresponde a esse conteúdo.')
          }
          if (matches.length > 1) {
            const candidates = matches
              .slice(0, 5)
              .map((memory) => `${memory.id} (${memory.content.slice(0, 80)})`)
              .join('; ')
            throw new Error(
              `${matches.length} memórias correspondem a esse conteúdo; use o id. Candidatos: ${candidates}`
            )
          }
          const memory = matches[0]
          if (!memory || !service.remove(memory.id)) {
            throw new Error('memória não encontrada.')
          }
          return { id: memory.id, content: memory.content, message: 'Memória apagada.' }
        } catch (err) {
          throw friendlyError('esquecer', err)
        }
      }
    }
  ]
}
