import type { ToolEntry } from '../../gemini/tools/internal'
import type { ActionToolsEnv } from './env'
import { friendlyError } from './env'

/** Diagnóstico do Hub e do computador: processos, logs, config, sistema e rede. */
export function hubToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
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
    }
  ]
}
