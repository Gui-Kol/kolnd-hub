import type { ToolEntry } from '../../gemini/tools/internal'
import type { ActionToolsEnv } from './env'
import { friendlyError } from './env'
import { executeHubControl } from '../../hubControl/actions'
import {
  CONTROL_PAGE_IDS,
  DESTRUCTIVE_HUB_CONTROL_ACTIONS,
  NON_DESTRUCTIVE_HUB_CONTROL_ACTIONS,
  SETTINGS_SECTION_IDS,
  type ControlAction
} from '../../../shared/hubControl'

/** Schema plano compartilhado pelas duas ferramentas de controle do Hub. */
function hubControlParameters(actions: readonly ControlAction[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        description: 'Ação do catálogo do Kolnd Hub.',
        enum: [...actions]
      },
      appId: {
        type: 'string',
        description: 'Id do app no Hub (app.launch/app.stop).',
        maxLength: 100
      },
      gameId: { type: 'string', description: 'Id do jogo (games.*).', maxLength: 100 },
      page: {
        type: 'string',
        description: 'Página do Hub (page.open). Chat nunca é aceito.',
        enum: [...CONTROL_PAGE_IDS]
      },
      section: {
        type: 'string',
        description: 'Seção de Configurações (settings.open).',
        enum: [...SETTINGS_SECTION_IDS]
      },
      displayId: { type: 'string', description: 'Id da tela (display.set).', maxLength: 100 },
      visible: { type: 'boolean', description: 'Visibilidade do HUD (hud.setVisible).' },
      ativo: { type: 'boolean', description: 'Liga/desliga o modo foco (focus.set).' },
      sairNoFimDoJogo: { type: 'boolean', description: 'Sai do foco ao terminar o jogo.' },
      minutos: {
        type: 'integer',
        description: 'Minutos até desligar (power.scheduleShutdown).',
        minimum: 1
      },
      releaseId: { type: 'integer', description: 'Id da release (updates.install).', minimum: 1 },
      width: { type: 'integer', description: 'Largura em pixels (display.set).', minimum: 1 },
      height: { type: 'integer', description: 'Altura em pixels (display.set).', minimum: 1 },
      refreshHz: { type: 'integer', description: 'Taxa de atualização (display.set).', minimum: 1 },
      percent: {
        type: 'integer',
        description: 'Escala em % (display.set).',
        minimum: 100,
        maximum: 500
      },
      mode: {
        type: 'string',
        description: 'Modo de ram.optimize ou display.set.',
        enum: ['trim', 'purge', 'resolution', 'scale']
      },
      payload: {
        type: 'object',
        description:
          'Objeto da ação organizer.* (prefira as ferramentas organizer_* dedicadas). Contratos: ' +
          'task.create {titulo, frenteId, descricao?, lista?, prioridade?, milestoneId?, prazoEm?, tags?, origem?} ' +
          '(prefira organizer_task_create, que aceita campos planos e resolve a frente ativa se omitida); ' +
          'task.update {id, versaoEsperada, patch}; task.move {id, lista, indice, versaoEsperada}; ' +
          'frente.create {nome, kind?, ativa?, wipLimit?, cor?}; frente.update {id, patch}; ' +
          'milestone.create {frenteId, titulo, status?, alvoEm?}; milestone.update {id, patch, confirmado?}; ' +
          '*.remove {id, confirmado: true}; plan.save {plano}; review.daily/weekly {revisao}.',
        additionalProperties: true
      }
    },
    required: ['action'],
    additionalProperties: false
  }
}

function hubControlEntry(
  env: ActionToolsEnv,
  name: 'hub_control' | 'hub_control_destructive',
  actions: readonly ControlAction[],
  sensitive: boolean
): ToolEntry {
  return {
    definition: {
      name,
      description:
        (sensitive
          ? 'Executa ações sensíveis no Kolnd Hub (parar app/jogo, liberar RAM, energia, ' +
            'instalar atualização, tela e remoções do organizador). Sempre passa pela confirmação do ' +
            'usuário. Nunca controla o Chat. Informe a ação e os parâmetros planos dela. '
          : 'Executa ações reversíveis no Kolnd Hub em nome do usuário: status, listar/iniciar ' +
            'apps, abrir páginas e seções, Big Picture, HUD, foco, RAM (leitura), biblioteca ' +
            '(I CAN RUN?), jogos, verificar atualização do Hub (updates.check, sem parâmetros) e ' +
            'organizador (consultar e criar/editar/mover tarefas, frentes e marcos; prefira as ' +
            'ferramentas organizer_* dedicadas). Nunca controla o Chat. ') +
        'Use o resultado ok/message como base da resposta; se indisponível, peça para abrir o ' +
        'Absolem pelo Kolnd Hub.',
      parameters: hubControlParameters(actions),
      sensitive,
      category: sensitive ? 'system.power' : 'internal',
      timeoutMs: 35_000
    },
    handler: (args) => executeHubControl(env.hubControl, args, actions)
  }
}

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
    hubControlEntry(env, 'hub_control', NON_DESTRUCTIVE_HUB_CONTROL_ACTIONS, false),
    hubControlEntry(env, 'hub_control_destructive', DESTRUCTIVE_HUB_CONTROL_ACTIONS, true),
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
