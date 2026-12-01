import type { ToolEntry, ToolHandler } from '../gemini/tools/internal'
import type { ToolRegistry } from '../gemini/tools/registry'
import type { AppCatalog } from './appCatalog'
import type { OpenFolderTarget } from './appTools'
import type { CloseProcessResult, ProcessInfo } from './processes'
import type { ReadFileInput, ReadFileResult } from './readFile'
import type { ListDirectoryResult, WriteFileResult } from './fileTools'
import type { SearchInput, SearchResult } from './search'
import type { ApplyFileOpsResult, FileOpInput, FilePlan } from './fileOps'
import type { SystemActions, SystemActionResult } from './system'
import type { FocusWindowResult, WindowInfo } from './windowTools'
import type { ClipboardReadResult } from './clipboardTools'
import type { HubConfigSummary, HubLogResult, HubStatus } from './hubDiagnostics'
import type { NetworkDiagnosis } from './networkDiagnostics'
import type { SystemInfo } from './systemInfo'
import { MEDIA_ACTIONS, isMediaAction, type MediaAction } from './mediaTools'
import {
  UIA_ROLES,
  type UiAutomation,
  type UiInvokeResult,
  type UiRole,
  type UiTreeResult
} from './uia'
import type { ActionLimiter } from '../audit/actions'
import { MAX_FETCH_URL_CHARS } from '../../shared/search'

/**
 * Ferramentas reais de controle do computador (task 08, T10).
 *
 * Cada entrada declara `category` (a permissão consultada pelo roteador da task
 * 05) e `sensitive` como metadado de risco. Com `allow`, a categoria executa
 * sem confirmação repetida; `ask` continua confirmando e `deny` bloqueando. Os
 * handlers só recebem argumentos já validados pelo schema e nunca aceitam
 * string de comando.
 */

export interface ProcessActions {
  list: () => Promise<ProcessInfo[]>
  close: (pid: number, force: boolean) => Promise<CloseProcessResult>
}

export interface ActionToolsEnv {
  catalog: AppCatalog
  /** Busca fuzzy no catálogo, sem acento/caixa (até 20 nomes). */
  searchApps: (query: string) => Promise<string[]>
  /** Abre o Explorer numa pasta ou revela um arquivo sob as raízes. */
  openFolder: (path: string) => Promise<OpenFolderTarget>
  processes: ProcessActions
  /** Versão do Hub, marcador da primeira execução e processos vivos. */
  hubStatus: () => Promise<HubStatus>
  /** Últimas linhas do log do Hub, já redigidas. */
  readHubLogs: (input: { lines?: number }) => Promise<HubLogResult>
  /** Resumo whitelisted do config.json do Hub, sem comandos nem caminhos. */
  readHubConfig: () => Promise<HubConfigSummary>
  /** SO, CPU, memória, discos e GPU (best-effort). */
  getSystemInfo: () => Promise<SystemInfo>
  /** TCP nas portas do Moonlight e ping com alvo validado. */
  diagnoseNetwork: (input: { target: string; ports?: number[] }) => Promise<NetworkDiagnosis>
  search: (input: SearchInput) => Promise<SearchResult>
  readFile: (input: ReadFileInput) => Promise<ReadFileResult>
  /** Cria um arquivo de texto novo; nunca sobrescreve. */
  writeFile: (input: { path: string; content: string }) => Promise<WriteFileResult>
  listDirectory: (input: { path: string }) => Promise<ListDirectoryResult>
  planFileOps: (input: { ops: FileOpInput[] }) => Promise<FilePlan>
  applyFileOps: (plan: FilePlan) => Promise<ApplyFileOpsResult>
  undoFileOp: (id: string) => Promise<{ ok: true; id: string; undone: number }>
  /** Abre um site http/https no navegador padrão (allowlist em `instance.ts`). */
  openUrl: (url: string) => Promise<{ url: string }>
  /** Pesquisa no YouTube e abre o vídeo direto (`watch?v=...`), nunca a busca. */
  openYoutube: (query: string) => Promise<{ url: string; title: string; videoId: string }>
  system: SystemActions
  uia: UiAutomation
  listWindows: () => Promise<WindowInfo[]>
  /** Foca por PID (preferido) ou por título exato/único. */
  focusWindow: (input: { pid?: number; title?: string }) => Promise<FocusWindowResult>
  readClipboard: () => Promise<ClipboardReadResult>
  writeClipboard: (text: string) => Promise<{ chars: number }>
  mediaControl: (action: MediaAction) => Promise<{ action: MediaAction }>
  limiter: ActionLimiter
}

function fileOpsProperty(): Record<string, unknown> {
  return {
    type: 'array',
    description: 'Operações (máximo 10) dentro das pastas permitidas.',
    minItems: 1,
    maxItems: 10,
    items: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: 'move, rename, copy ou delete (Lixeira).',
          enum: ['move', 'rename', 'copy', 'delete']
        },
        from: { type: 'string', description: 'Caminho absoluto de origem.', maxLength: 1024 },
        to: { type: 'string', description: 'Caminho absoluto de destino.', maxLength: 1024 }
      },
      required: ['kind', 'from'],
      additionalProperties: false
    }
  }
}

function actionResult(result: SystemActionResult): unknown {
  if (!result.ok) throw new Error(result.error)
  return result
}

/** Erro de ferramenta sempre em linguagem amigável, começando por "Não consegui". */
function friendlyError(action: string, err: unknown): Error {
  const message = (err instanceof Error ? err.message : String(err)).trim()
  if (message.startsWith('Não consegui')) return new Error(message)
  return new Error(`Não consegui ${action}: ${message}`)
}

function urlHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function shortTitle(title: string): string {
  const trimmed = title.trim()
  return trimmed.length <= 100 ? trimmed : `${trimmed.slice(0, 97)}...`
}

export function createActionToolEntries(env: ActionToolsEnv): ToolEntry[] {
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
        const result = await env.catalog.open(String(args.name ?? ''))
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
          const result = await env.openFolder(String(args.path ?? ''))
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
          result = await env.openUrl(String(args.url ?? ''))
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
    },
    {
      definition: {
        name: 'list_processes',
        description: 'Lista processos em execução (nome, PID, sessão e memória).',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: async () => ({ processes: await env.processes.list() })
    },
    {
      definition: {
        name: 'hub_status',
        description:
          'Mostra a versão do Kolnd Hub, o caminho de dados (%APPDATA%\\kolnd-hub), se a ' +
          'primeira execução já foi concluída e se Absolem e Kloud Games estão rodando. ' +
          'Somente leitura, sem abrir nada.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: async () => env.hubStatus()
    },
    {
      definition: {
        name: 'read_hub_logs',
        description:
          'Lê as últimas linhas do log do Kolnd Hub (%APPDATA%\\kolnd-hub\\logs\\kolnd-hub.log). ' +
          'Devolve 50 linhas por padrão (máximo 200), com chaves, tokens e caminhos pessoais ' +
          'redigidos. Somente leitura.',
        parameters: {
          type: 'object',
          properties: {
            lines: {
              type: 'integer',
              description: 'Quantidade de linhas do fim do log (1 a 200; padrão 50).',
              minimum: 1,
              maximum: 200
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'files.read',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        const lines = args.lines === undefined ? undefined : Number(args.lines)
        if (lines !== undefined && (!Number.isInteger(lines) || lines < 1 || lines > 200)) {
          throw new Error('A quantidade de linhas precisa ser um inteiro de 1 a 200.')
        }
        try {
          return await env.readHubLogs(lines === undefined ? {} : { lines })
        } catch (err) {
          throw friendlyError('ler os logs do Hub', err)
        }
      }
    },
    {
      definition: {
        name: 'read_hub_config',
        description:
          'Resume o config.json do Kolnd Hub somente com campos seguros conhecidos: versão do ' +
          'schema, apps (id e nome), contagens, seções por título e preferências booleanas. ' +
          'Nunca devolve comandos, caminhos, tokens ou o JSON cru.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'files.read',
        timeoutMs: 10_000
      },
      handler: async () => {
        try {
          return await env.readHubConfig()
        } catch (err) {
          throw friendlyError('ler a configuração do Hub', err)
        }
      }
    },
    {
      definition: {
        name: 'get_system_info',
        description:
          'Retrata o computador para diagnóstico: SO (plataforma, versão, arquitetura, ' +
          'hostname), CPUs e modelo, memória total/livre, tempo ligado, discos e GPU ' +
          '(best-effort). Somente leitura.',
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
      handler: async () => env.getSystemInfo()
    },
    {
      definition: {
        name: 'network_diagnose',
        description:
          'Testa a conectividade com um IP ou hostname: passa o ping e tenta TCP nas portas ' +
          'do Moonlight (47984, 47989 e 48010, ou só as informadas). Use para diagnosticar ' +
          'acesso remoto. Nunca aceita argumentos extras no alvo.',
        parameters: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              description: 'IPv4 ou hostname, por exemplo 192.168.1.10 ou meu-pc.local.',
              minLength: 1,
              maxLength: 253
            },
            ports: {
              type: 'array',
              description: 'Portas opcionais, no máximo as três do Moonlight.',
              maxItems: 3,
              // Gemini Live exige enum de strings; o handler converte com Number(port).
              items: { type: 'string', enum: ['47984', '47989', '48010'] }
            }
          },
          required: ['target'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        const target = typeof args.target === 'string' ? args.target.trim() : ''
        if (!target) throw new Error('Informe um IP ou hostname para diagnosticar.')
        let ports: number[] | undefined
        if (args.ports !== undefined) {
          if (!Array.isArray(args.ports)) {
            throw new Error('As portas precisam ser uma lista com 47984, 47989 e/ou 48010.')
          }
          ports = args.ports.map((port) => Number(port))
        }
        try {
          return await env.diagnoseNetwork({
            target,
            ...(ports !== undefined ? { ports } : {})
          })
        } catch (err) {
          throw friendlyError('diagnosticar a rede', err)
        }
      }
    },
    {
      definition: {
        name: 'close_process',
        description: 'Pede ao programa para fechar; quando solicitado, pode forçar o encerramento.',
        parameters: {
          type: 'object',
          properties: {
            pid: { type: 'integer', description: 'PID do processo.', minimum: 1 },
            force: {
              type: 'boolean',
              description: 'Forçar encerramento (/T /F) só depois de confirmação explícita.'
            }
          },
          required: ['pid'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'apps.close',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        const pid = Number(args.pid)
        const force = args.force === true
        const processName =
          (await env.processes
            .list()
            .then((processes) => processes.find((process) => process.pid === pid)?.name.trim())
            .catch(() => undefined)) ?? ''
        const label = processName || `processo ${pid}`
        const result = await env.processes.close(pid, force)
        if (!result.ok && result.reason !== 'still-running') {
          throw friendlyError(`fechar ${label}`, new Error(result.error))
        }
        if (!result.ok) {
          return {
            ...result,
            message: `Não consegui fechar ${label}: ${result.error}`
          }
        }
        return { ...result, message: `Fechei o ${label}.` }
      }
    },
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
          query: String(args.query ?? ''),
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
          path: String(args.path ?? ''),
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
            path: String(args.path ?? ''),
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
          return await env.listDirectory({ path: String(args.path ?? '') })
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
      handler: async (args) => env.undoFileOp(String(args.id ?? ''))
    },
    {
      definition: {
        name: 'lock_workstation',
        description: 'Bloqueia a estação de trabalho.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.lock())
    },
    {
      definition: {
        name: 'sleep_computer',
        description: 'Coloca o computador em suspensão.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.sleep())
    },
    {
      definition: {
        name: 'shutdown_computer',
        description: 'Agenda o desligamento em 60 s, com aviso e possibilidade de cancelar.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.shutdown())
    },
    {
      definition: {
        name: 'restart_computer',
        description: 'Agenda o reinício em 60 s, com aviso e possibilidade de cancelar.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.restart())
    },
    {
      definition: {
        name: 'cancel_shutdown',
        description: 'Cancela um desligamento ou reinício agendado.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 10_000
      },
      handler: async () => actionResult(await env.system.cancelShutdown())
    },
    {
      definition: {
        name: 'set_volume',
        description: 'Ajusta o volume (0-100) e confirma o efeito; pode não ser suportado.',
        parameters: {
          type: 'object',
          properties: {
            level: { type: 'integer', description: 'Volume de 0 a 100.', minimum: 0, maximum: 100 }
          },
          required: ['level'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 15_000
      },
      handler: async (args) => actionResult(await env.system.setVolume(Number(args.level)))
    },
    {
      definition: {
        name: 'set_brightness',
        description: 'Ajusta o brilho (0-100) e confirma o efeito; pode não ser suportado.',
        parameters: {
          type: 'object',
          properties: {
            level: { type: 'integer', description: 'Brilho de 0 a 100.', minimum: 0, maximum: 100 }
          },
          required: ['level'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'system.power',
        timeoutMs: 15_000
      },
      handler: async (args) => actionResult(await env.system.setBrightness(Number(args.level)))
    },
    {
      definition: {
        name: 'get_ui_tree',
        description: 'Lê a árvore de controles da janela em primeiro plano (UIAutomation, gated).',
        parameters: {
          type: 'object',
          properties: {
            maxNodes: { type: 'integer', description: 'Limite de nós (até 500).', minimum: 1 }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 20_000
      },
      handler: async (args): Promise<UiTreeResult> => {
        const result = await env.uia.getUiTree({
          ...(typeof args.maxNodes === 'number' ? { maxNodes: args.maxNodes } : {})
        })
        if (!result.ok) throw new Error(result.error)
        return result
      }
    },
    {
      definition: {
        name: 'invoke_element',
        description:
          'Aciona um elemento por nome e papel exatos (sem coordenada). Campo de senha é recusado.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Nome exato do elemento.', maxLength: 500 },
            role: {
              type: 'string',
              description: 'Papel do controle (button, edit, menu_item, ...).',
              maxLength: 32
            },
            windowTitle: {
              type: 'string',
              description: 'Título exato da janela (opcional).',
              maxLength: 200
            }
          },
          required: ['name', 'role'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 10_000
      },
      handler: async (args): Promise<UiInvokeResult> => {
        const role = String(args.role ?? '')
        if (!(UIA_ROLES as readonly string[]).includes(role)) {
          throw new Error('Papel (role) de UIAutomation inválido.')
        }
        if (!env.limiter.checkUia()) throw new Error('Aguarde 2 s entre ações de UIAutomation.')
        const result = await env.uia.invokeElement({
          name: String(args.name ?? ''),
          role: role as UiRole,
          ...(typeof args.windowTitle === 'string' ? { windowTitle: args.windowTitle } : {})
        })
        if (!result.ok) throw new Error(result.error)
        return result
      }
    },
    {
      definition: {
        name: 'list_windows',
        description:
          'Lista até 100 janelas de topo abertas, com PID e título, para escolher o foco.',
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
      handler: async () => ({ windows: await env.listWindows() })
    },
    {
      definition: {
        name: 'focus_window',
        description:
          'Traz uma janela para frente pelo PID (preferido) ou pelo título exato quando ' +
          'existe apenas uma janela com esse título.',
        parameters: {
          type: 'object',
          properties: {
            pid: {
              type: 'integer',
              description: 'PID da janela, como aparece em list_windows.',
              minimum: 1,
              maximum: 2_147_483_647
            },
            title: {
              type: 'string',
              description: 'Título exato e único da janela (fallback sem PID).',
              maxLength: 200
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: true,
        category: 'uia.control',
        timeoutMs: 15_000
      },
      handler: async (args) => {
        const pid = typeof args.pid === 'number' ? args.pid : undefined
        const title = typeof args.title === 'string' ? args.title : undefined
        if (pid === undefined && title === undefined) {
          throw new Error('Informe o PID ou o título da janela.')
        }
        if (!env.limiter.checkUia()) throw new Error('Aguarde 2 s entre ações de UIAutomation.')
        let result: FocusWindowResult
        try {
          result = await env.focusWindow({
            ...(pid !== undefined ? { pid } : {}),
            ...(title !== undefined ? { title } : {})
          })
        } catch (err) {
          throw friendlyError('focar a janela', err)
        }
        if (!result.ok) throw new Error(result.error)
        return { ok: true, pid: result.pid, message: 'Trouxe a janela para frente.' }
      }
    },
    {
      definition: {
        name: 'clipboard_read',
        description: 'Lê o texto da área de transferência (até 100.000 caracteres).',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: async () => {
        try {
          return await env.readClipboard()
        } catch (err) {
          throw friendlyError('ler a área de transferência', err)
        }
      }
    },
    {
      definition: {
        name: 'clipboard_write',
        description: 'Copia um texto para a área de transferência (até 100.000 caracteres).',
        parameters: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: 'Texto a copiar.',
              maxLength: 100_000
            }
          },
          required: ['text'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'internal',
        timeoutMs: 5_000
      },
      handler: async (args) => {
        if (typeof args.text !== 'string') {
          throw new Error('O texto da área de transferência precisa ser string.')
        }
        try {
          const result = await env.writeClipboard(args.text)
          return {
            ...result,
            message: 'Copiei o texto para a área de transferência.'
          }
        } catch (err) {
          throw friendlyError('copiar para a área de transferência', err)
        }
      }
    },
    {
      definition: {
        name: 'media_control',
        description: 'Controla o player atual: play_pause, next, previous ou stop.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Ação de mídia.',
              enum: [...MEDIA_ACTIONS]
            }
          },
          required: ['action'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'internal',
        timeoutMs: 10_000
      },
      handler: async (args) => {
        const action = args.action
        if (!isMediaAction(action)) {
          throw new Error('Ação de mídia inválida (play_pause, next, previous ou stop).')
        }
        try {
          const result = await env.mediaControl(action)
          return {
            ...result,
            message: `Enviei o comando de mídia ${action}.`
          }
        } catch (err) {
          throw friendlyError('controlar a mídia', err)
        }
      }
    }
  ]
}

export function registerActionTools(
  registry: ToolRegistry,
  handlers: Map<string, ToolHandler>,
  entries: ToolEntry[]
): { ok: boolean; errors: string[] } {
  const errors: string[] = []
  for (const entry of entries) {
    const result = registry.registerTool(entry.definition)
    if (!result.ok) {
      errors.push(result.error ?? `falha ao registrar ${entry.definition.name}`)
      continue
    }
    handlers.set(entry.definition.name, entry.handler)
  }
  return { ok: errors.length === 0, errors }
}
