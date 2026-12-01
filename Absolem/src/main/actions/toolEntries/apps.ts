import type { ToolEntry } from '../../gemini/tools/internal'
import { argText } from '../../gemini/tools/args'
import { MAX_FETCH_URL_CHARS } from '../../../shared/search'
import type { ActionToolsEnv } from './env'
import { friendlyError, shortTitle, urlHost } from './env'

/** Abertura de aplicativos, pastas, sites e vídeos do YouTube. */
export function appsToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'list_apps',
        description: 'Lista os nomes de aplicativos instalados disponíveis para abrir.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 15_000
      },
      handler: async () => ({ apps: await env.catalog.listNames() })
    },
    {
      definition: {
        name: 'open_app',
        description:
          'Abre um aplicativo pelo nome exato do catálogo de programas instalados e espera ' +
          'até 10 s o processo aparecer; só retorna depois de confirmar que ele abriu.',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Nome do aplicativo como aparece em list_apps.',
              maxLength: 100
            }
          },
          required: ['name'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'apps.launch',
        timeoutMs: 20_000
      },
      handler: async (args) => {
        if (!env.limiter.checkAppLaunch()) {
          throw new Error(
            'Não consegui abrir o aplicativo: limite de 5 aberturas por minuto atingido.'
          )
        }
        const result = await env.catalog.open(argText(args.name))
        if (!result.ok) throw friendlyError('abrir o aplicativo', new Error(result.error))
        return {
          app: result.app.name,
          pid: result.pid,
          verified: result.verified,
          message: result.message,
          ...(result.alreadyRunning ? { alreadyRunning: true } : {})
        }
      }
    },
    {
      definition: {
        name: 'search_apps',
        description:
          'Busca aplicativos no catálogo por parte do nome, sem diferenciar acento ou ' +
          'maiúsculas, e devolve até 20 nomes. Use antes de open_app quando não souber o nome exato.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Parte do nome do aplicativo.',
              minLength: 1,
              maxLength: 100
            }
          },
          required: ['query'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : ''
        if (!query || query.length > 100) {
          throw new Error('A busca precisa ter de 1 a 100 caracteres.')
        }
        return { apps: await env.searchApps(query) }
      }
    },
    {
      definition: {
        name: 'open_folder',
        description:
          'Abre o Explorer numa pasta permitida ou revela um arquivo no Explorer, ' +
          'quando o caminho existe e está dentro das pastas permitidas.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Caminho absoluto da pasta ou do arquivo.',
              maxLength: 1024
            }
          },
          required: ['path'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'apps.launch',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        try {
          const result = await env.openFolder(argText(args.path))
          return {
            ...result,
            message:
              result.kind === 'file'
                ? `Revelei o arquivo ${result.path} no Explorer.`
                : `Abri a pasta ${result.path} no Explorer.`
          }
        } catch (err) {
          throw friendlyError('abrir a pasta', err)
        }
      }
    },
    {
      definition: {
        name: 'open_url',
        description:
          'Abre um site ou uma URL direta http/https no navegador padrão do usuário. ' +
          'Para pesquisar e abrir vídeos ou episódios no YouTube, use open_youtube.',
        parameters: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              description: 'URL completa http ou https (ex.: https://www.youtube.com).',
              maxLength: MAX_FETCH_URL_CHARS
            }
          },
          required: ['url'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'web.search',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        let result: { url: string }
        try {
          result = await env.openUrl(argText(args.url))
        } catch (err) {
          throw friendlyError('abrir o site', err)
        }
        return {
          url: result.url,
          message: `Abri o site ${urlHost(result.url)} no navegador.`
        }
      }
    },
    {
      definition: {
        name: 'open_youtube',
        description:
          'Pesquisa no YouTube e abre o vídeo direto no navegador padrão. Use para pedidos ' +
          'de vídeo ou episódio (ex.: "abre o episódio 400 de casa automática"); a busca é ' +
          'resolvida e abre o watch?v=... em vez da página de resultados.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Busca em texto, por exemplo "episódio 400 casa automática".',
              minLength: 1,
              maxLength: 200
            }
          },
          required: ['query'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'web.search',
        timeoutMs: 20_000
      },
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : ''
        if (!query || query.length > 200) {
          throw new Error('Não consegui abrir o vídeo: a busca deve ter de 1 a 200 caracteres.')
        }
        let result: { url: string; title: string; videoId: string }
        try {
          result = await env.openYoutube(query)
        } catch (err) {
          throw friendlyError('abrir o vídeo', err)
        }
        return {
          url: result.url,
          title: result.title,
          videoId: result.videoId,
          message: `Abri o vídeo "${shortTitle(result.title || query)}" no navegador.`
        }
      }
    }
  ]
}
