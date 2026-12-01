import type { ToolEntry } from '../../gemini/tools/internal'
import { argText } from '../../gemini/tools/args'
import type { FileOpInput } from '../fileOps'
import type { ActionToolsEnv } from './env'
import { fileOpsProperty, friendlyError } from './env'

/** Leitura/escrita de arquivos e plano de operações com desfazer. */
export function filesToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'search_files',
        description: 'Pesquisa arquivos por parte do nome dentro das pastas permitidas.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Parte do nome do arquivo.', maxLength: 100 },
            roots: {
              type: 'array',
              description: 'Pastas específicas dentro das permitidas (opcional).',
              items: { type: 'string', maxLength: 1024 }
            },
            maxResults: { type: 'integer', description: 'Máximo de resultados (até 200).' }
          },
          required: ['query'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'files.read',
        timeoutMs: 15_000
      },
      handler: async (args) =>
        env.search({
          query: argText(args.query),
          ...(Array.isArray(args.roots) ? { roots: args.roots.map(String) } : {}),
          ...(typeof args.maxResults === 'number' ? { maxResults: args.maxResults } : {})
        })
    },
    {
      definition: {
        name: 'read_file',
        description: 'Lê um arquivo de texto permitido (até 1 MB e 2.000 linhas).',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Caminho absoluto do arquivo.', maxLength: 1024 },
            maxBytes: { type: 'integer', description: 'Limite de bytes (máximo 1 MB).' }
          },
          required: ['path'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'files.read',
        timeoutMs: 10_000
      },
      handler: async (args) =>
        env.readFile({
          path: argText(args.path),
          ...(typeof args.maxBytes === 'number' ? { maxBytes: args.maxBytes } : {})
        })
    },
    {
      definition: {
        name: 'write_file',
        description:
          'Cria um arquivo de texto novo (UTF-8, até 1 MB) dentro das pastas permitidas. ' +
          'Não sobrescreve: se o arquivo já existir, recusa.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Caminho absoluto do arquivo novo.',
              maxLength: 1024
            },
            content: {
              type: 'string',
              description: 'Conteúdo do arquivo em texto.',
              maxLength: 1_048_576
            }
          },
          required: ['path', 'content'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'files.write',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        if (typeof args.content !== 'string') {
          throw new Error('Não consegui criar o arquivo: o conteúdo precisa ser texto.')
        }
        try {
          const result = await env.writeFile({
            path: argText(args.path),
            content: args.content
          })
          return { ...result, message: `Criei o arquivo ${result.path}.` }
        } catch (err) {
          throw friendlyError('criar o arquivo', err)
        }
      }
    },
    {
      definition: {
        name: 'list_directory',
        description:
          'Lista o nome e o tipo das até 200 entradas de uma pasta permitida, sem recursão.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Caminho absoluto da pasta.',
              maxLength: 1024
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'files.read',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        try {
          return await env.listDirectory({ path: argText(args.path) })
        } catch (err) {
          throw friendlyError('listar a pasta', err)
        }
      }
    },
    {
      definition: {
        name: 'plan_file_ops',
        description:
          'Monta o plano legível de mover/renomear/copiar/excluir (até 10 operações) sem executar.',
        parameters: {
          type: 'object',
          properties: { ops: fileOpsProperty() },
          required: ['ops'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        const ops = Array.isArray(args.ops) ? (args.ops as FileOpInput[]) : []
        if (!env.limiter.checkFileOps(ops.length)) {
          throw new Error('Máximo de 10 operações de arquivo por pedido.')
        }
        return env.planFileOps({ ops })
      }
    },
    {
      definition: {
        name: 'apply_file_ops',
        description: 'Executa o plano de arquivos e grava journal para desfazer.',
        parameters: {
          type: 'object',
          properties: { ops: fileOpsProperty() },
          required: ['ops'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'files.write',
        timeoutMs: 30_000
      },
      handler: async (args) => {
        const ops = Array.isArray(args.ops) ? (args.ops as FileOpInput[]) : []
        if (!env.limiter.checkFileOps(ops.length)) {
          throw new Error('Máximo de 10 operações de arquivo por pedido.')
        }
        const plan = await env.planFileOps({ ops })
        return env.applyFileOps(plan)
      }
    },
    {
      definition: {
        name: 'undo_file_op',
        description: 'Desfaz uma movimentação feita pelo assistente nas últimas 24 h.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Id do journal devolvido pela execução.',
              maxLength: 64
            }
          },
          required: ['id'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'files.write',
        timeoutMs: 15_000
      },
      handler: async (args) => env.undoFileOp(argText(args.id))
    }
  ]
}
