import type { ToolEntry } from '../../gemini/tools/internal'
import type { ActionToolsEnv } from './env'
import { friendlyError } from './env'
import { executeHubControl } from '../../hubControl/actions'
import { HUB_CONTROL_ACTIONS } from '../../../shared/hubControl'
import {
  isOrganizerDate,
  ORGANIZER_LIMITS,
  type OrganizerState,
  type OrganizerTaskUpdateInput,
  type TimeBlock
} from '../../../shared/organizador'
import { generateDailyPlan, type DaySnapshot } from '../../organizer/timeBlocking'
import { generateDailyReview } from '../../organizer/dailyReview'
import { generateWeeklyReview } from '../../organizer/weeklyReview'
import { checkDispersion } from '../../organizer/dispersionGuard'

const ORGANIZER_ACTIONS = HUB_CONTROL_ACTIONS.filter((a) => a.startsWith('organizer.'))

/** Tools for accessing organizer data via Hub control bridge (T6) */
export function organizerToolEntries(env: ActionToolsEnv): ToolEntry[] {
  return [
    {
      definition: {
        name: 'organizer_status',
        description:
          'Resumo do board: frentes ativas, tarefas por status, plano do dia, MIT e pendências. ' +
          'Use para verificação rápida do estado atual do Organizador.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (_args: Record<string, unknown>) => {
        try {
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return { ok: false, message: result.message || 'Falha ao obter status do Organizador.' }
          }
          const data = result.data as OrganizerState | undefined
          if (!data) {
            return {
              ok: true,
              frentes: 0,
              tarefas: 0,
              message: 'Nenhum dado do Organizador disponível.'
            }
          }
          const frentesAtivas = data.frentes.filter((f) => f.ativa).length
          const tarefasAbertas = data.tarefas.filter(
            (t) => t.lista !== 'finalizado' && t.lista !== 'pronto'
          ).length
          const todayStr = new Date().toISOString().split('T')[0] ?? ''
          const planoHoje = data.planos.find((p) => p.data === todayStr)
          return {
            ok: true,
            frentesAtivas,
            tarefasAbertas,
            planoDoDia: planoHoje ?? null,
            message: `${frentesAtivas} frentes ativas, ${tarefasAbertas} tarefas abertas.`
          }
        } catch (err) {
          throw friendlyError('obter status do Organizador', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_task_list',
        description:
          'Lista tarefas filtrando por lista (backlog, executando, pronto, finalizado), frente ou atraso. ' +
          'Use para encontrar tarefas específicas ou verificar o board.',
        parameters: {
          type: 'object',
          properties: {
            lista: {
              type: 'string',
              description: 'Lista para filtrar: backlog, executando, pronto, finalizado.'
            },
            frenteId: { type: 'string', description: 'ID da frente para filtrar.' },
            atrasado: {
              type: 'boolean',
              description: 'Mostrar apenas tarefas com atraso (prazo vencido).'
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 10_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return { ok: false, message: result.message || 'Falha ao listar tarefas.' }
          }
          const data = result.data as OrganizerState | undefined
          if (!data) return { ok: true, tarefas: [], message: 'Nenhuma tarefa encontrada.' }

          let tarefas = [...data.tarefas]

          const lista = typeof args.lista === 'string' ? args.lista : undefined
          const frenteId = typeof args.frenteId === 'string' ? args.frenteId : undefined
          const atrasado = args.atrasado === true

          if (lista) {
            tarefas = tarefas.filter((t) => t.lista === lista)
          }
          if (frenteId) {
            tarefas = tarefas.filter((t) => t.frenteId === frenteId)
          }
          if (atrasado) {
            const now = Date.now()
            tarefas = tarefas.filter(
              (t) =>
                t.prazoEm &&
                Date.parse(t.prazoEm) < now &&
                t.lista !== 'finalizado' &&
                t.lista !== 'pronto'
            )
          }

          return {
            ok: true,
            tarefas,
            count: tarefas.length,
            message: `Encontrei ${tarefas.length} tarefas.`
          }
        } catch (err) {
          throw friendlyError('listar tarefas', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_task_create',
        description:
          'Cria uma nova tarefa no Organizador (por padrão na lista backlog). Informe titulo e, ' +
          'opcionalmente, frenteId, lista, prioridade, milestoneId, prazoEm, descricao e tags. ' +
          'Se omitir frenteId, a ferramenta usa a primeira frente ativa do Organizador — nunca ' +
          'invente um id: para escolher outra frente, liste com organizer_list_frentes primeiro. ' +
          'Aceita também o formato legado { payload: { titulo, frenteId, ... } }.',
        parameters: {
          type: 'object',
          properties: {
            titulo: {
              type: 'string',
              description: 'Título da tarefa.',
              minLength: 1,
              maxLength: ORGANIZER_LIMITS.titulo
            },
            frenteId: {
              type: 'string',
              description:
                'ID da frente onde a tarefa será criada. Se omitido, usa a primeira frente ativa.',
              minLength: 1,
              maxLength: ORGANIZER_LIMITS.id
            },
            descricao: {
              type: 'string',
              description: 'Descrição opcional.',
              maxLength: ORGANIZER_LIMITS.descricao
            },
            lista: {
              type: 'string',
              description:
                'Lista inicial: backlog (padrão do Hub), executando, pronto, finalizado.',
              enum: ['backlog', 'executando', 'pronto', 'finalizado']
            },
            prioridade: {
              type: 'string',
              description: 'Prioridade: baixa, media, alta, critica.',
              enum: ['baixa', 'media', 'alta', 'critica']
            },
            milestoneId: {
              type: 'string',
              description: 'ID do marco opcional.',
              minLength: 1,
              maxLength: ORGANIZER_LIMITS.id
            },
            prazoEm: {
              type: 'string',
              description: 'Prazo opcional no formato YYYY-MM-DD.'
            },
            tags: {
              type: 'array',
              description: 'Tags opcionais.',
              items: { type: 'string' },
              maxItems: ORGANIZER_LIMITS.tags
            },
            payload: {
              type: 'object',
              description:
                'Formato legado: objeto com titulo/frenteId/... aninhados. Prefira os campos planos.',
              additionalProperties: true
            }
          },
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          // Campos planos têm prioridade; `payload` aninhado é o formato legado.
          const legacy =
            args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
              ? (args.payload as Record<string, unknown>)
              : {}
          const payload: Record<string, unknown> = {}
          for (const key of [
            'titulo',
            'frenteId',
            'descricao',
            'lista',
            'prioridade',
            'milestoneId',
            'prazoEm',
            'tags'
          ] as const) {
            const value = args[key] !== undefined ? args[key] : legacy[key]
            if (value !== undefined) payload[key] = value
          }

          const titulo = typeof payload.titulo === 'string' ? payload.titulo.trim() : ''
          if (!titulo || titulo.length > ORGANIZER_LIMITS.titulo) {
            return {
              ok: false,
              message: `Informe o título da tarefa (1 a ${ORGANIZER_LIMITS.titulo} caracteres).`
            }
          }
          payload.titulo = titulo

          const frenteId = typeof payload.frenteId === 'string' ? payload.frenteId.trim() : ''
          if (
            payload.frenteId !== undefined &&
            (!frenteId || frenteId.length > ORGANIZER_LIMITS.id)
          ) {
            return { ok: false, message: 'Frente inválida. Informe um frenteId válido.' }
          }

          if (
            payload.tags !== undefined &&
            (!Array.isArray(payload.tags) ||
              payload.tags.length > ORGANIZER_LIMITS.tags ||
              payload.tags.some(
                (tag) =>
                  typeof tag !== 'string' || !tag.trim() || tag.trim().length > ORGANIZER_LIMITS.tag
              ))
          ) {
            return { ok: false, message: 'Tags inválidas (máximo 8 tags curtas).' }
          }

          if (payload.prazoEm !== undefined && payload.prazoEm !== null) {
            if (!isOrganizerDate(payload.prazoEm)) {
              return { ok: false, message: 'Prazo inválido. Use o formato YYYY-MM-DD.' }
            }
          }

          // Sem frenteId o Hub recusa a criação: resolve pela primeira frente
          // ativa em vez de mandar o modelo inventar um id que ele não conhece.
          let resolvedFrenteId = frenteId
          if (!resolvedFrenteId) {
            const state = await executeHubControl(
              env.hubControl,
              { action: 'organizer.get' },
              ORGANIZER_ACTIONS
            )
            if (!state.ok) {
              return {
                ok: false,
                message:
                  state.message ||
                  'Não consegui listar as frentes do Organizador. Informe o frenteId ou crie a tarefa pelo Kolnd Hub.'
              }
            }
            const frentes =
              (state.data as { frentes?: Array<{ id?: unknown; ativa?: unknown }> } | undefined)
                ?.frentes ?? []
            const chosen = frentes.find(
              (frente) =>
                frente.ativa !== false && typeof frente.id === 'string' && frente.id.trim()
            )
            if (!chosen || typeof chosen.id !== 'string') {
              return {
                ok: false,
                message:
                  'Nenhuma frente ativa no Organizador. Crie uma frente com organizer_frente_create antes de criar a tarefa.'
              }
            }
            resolvedFrenteId = chosen.id.trim()
          }
          payload.frenteId = resolvedFrenteId
          payload.origem = 'absolem'

          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.task.create', payload },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            frenteId: resolvedFrenteId,
            message:
              result.message ||
              (result.ok ? 'Tarefa criada com sucesso.' : 'Falha ao criar tarefa.')
          }
        } catch (err) {
          throw friendlyError('criar tarefa', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_task_update',
        description:
          'Atualiza campos de uma tarefa existente no Organizador. Forneça o id da tarefa, os campos a atualizar e a versão atual.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID da tarefa a atualizar.',
              minLength: 1,
              maxLength: 100
            },
            patch: {
              type: 'object',
              description: 'Campos a atualizar',
              properties: {
                titulo: {
                  type: 'string',
                  description: 'Novo título.',
                  minLength: 1,
                  maxLength: 160
                },
                descricao: { type: 'string', description: 'Nova descrição.', maxLength: 4000 },
                frenteId: {
                  type: 'string',
                  description: 'Novo ID de frente.',
                  minLength: 1,
                  maxLength: 100
                },
                prioridade: {
                  type: 'string',
                  description: 'Nova prioridade.',
                  enum: ['baixa', 'media', 'alta', 'critica']
                },
                milestoneId: {
                  type: 'string',
                  description: 'Novo ID de marco (ou "null" para remover o vínculo).',
                  minLength: 1,
                  maxLength: 100
                },
                prazoEm: {
                  type: 'string',
                  description: 'Novo prazo no formato YYYY-MM-DD (ou "null" para limpar).'
                },
                tags: {
                  type: 'array',
                  description: 'Novas tags.',
                  items: { type: 'string' },
                  maxItems: 8
                }
              },
              additionalProperties: false
            },
            versao: {
              type: 'integer',
              description: 'Versão esperada para concorrência otimista.',
              minimum: 1
            }
          },
          required: ['id', 'patch', 'versao'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          const versao = typeof args.versao === 'number' ? args.versao : 0
          const rawPatch = args.patch
          if (
            !id ||
            versao <= 0 ||
            !rawPatch ||
            typeof rawPatch !== 'object' ||
            Array.isArray(rawPatch)
          ) {
            return { ok: false, message: 'Parâmetros inválidos.' }
          }
          const patch = { ...(rawPatch as Record<string, unknown>) }
          if (patch.milestoneId === 'null' || patch.milestoneId === '') {
            patch.milestoneId = null
          }
          if (patch.prazoEm === 'null' || patch.prazoEm === '') {
            patch.prazoEm = null
          } else if (
            patch.prazoEm !== undefined &&
            patch.prazoEm !== null &&
            !isOrganizerDate(patch.prazoEm)
          ) {
            return { ok: false, message: 'Prazo inválido. Use o formato YYYY-MM-DD ou "null".' }
          }
          const result = await executeHubControl(
            env.hubControl,
            {
              action: 'organizer.task.update',
              payload: { id, patch: patch as OrganizerTaskUpdateInput, versaoEsperada: versao }
            },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message:
              result.message || (result.ok ? 'Tarefa atualizada.' : 'Falha ao atualizar tarefa.')
          }
        } catch (err) {
          throw friendlyError('atualizar tarefa', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_task_move',
        description:
          'Move uma tarefa entre as listas (backlog, executando, pronto, finalizado). Forneça id, nova lista e versão.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID da tarefa a mover.',
              minLength: 1,
              maxLength: 100
            },
            lista: {
              type: 'string',
              description: 'Lista de destino.',
              enum: ['backlog', 'executando', 'pronto', 'finalizado']
            },
            indice: { type: 'integer', description: 'Índice de posição na lista.', minimum: 0 },
            versao: {
              type: 'integer',
              description: 'Versão esperada para concorrência otimista.',
              minimum: 1
            }
          },
          required: ['id', 'lista', 'versao'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id : ''
          const versao = typeof args.versao === 'number' ? args.versao : 0
          const lista =
            typeof args.lista === 'string' &&
            ['backlog', 'executando', 'pronto', 'finalizado'].includes(args.lista)
              ? (args.lista as 'backlog' | 'executando' | 'pronto' | 'finalizado')
              : 'backlog'
          const indice = typeof args.indice === 'number' ? Math.max(0, args.indice) : 0
          if (!id || versao <= 0) {
            return { ok: false, message: 'Parâmetros inválidos.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            {
              action: 'organizer.task.move',
              payload: { id, lista, indice, versaoEsperada: versao }
            },
            ORGANIZER_ACTIONS
          )
          return { ok: result.ok, message: result.message || 'Tarefa movida com sucesso.' }
        } catch (err) {
          throw friendlyError('mover tarefa', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_plan_day',
        description:
          'Gera e salva o plano diário de time blocking no Kolnd Hub. O plano equilibra tarefas, compromissos e respiro.',
        parameters: {
          type: 'object',
          properties: {
            data: {
              type: 'string',
              description: 'Data para o plano no formato YYYY-MM-DD.'
            },
            janela: {
              type: 'string',
              description: 'Janela de trabalho no formato HH:MM-HH:MM (ex: 08:00-18:00).'
            }
          },
          required: ['data'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 20_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const data = typeof args.data === 'string' ? args.data.trim() : ''
          const janela = typeof args.janela === 'string' ? args.janela.trim() : undefined
          if (!isOrganizerDate(data)) {
            return { ok: false, message: 'Data inválida. Use o formato YYYY-MM-DD.' }
          }
          if (janela !== undefined && !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(janela)) {
            return { ok: false, message: 'Janela inválida. Use o formato HH:MM-HH:MM.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return {
              ok: false,
              message: result.message || 'Falha ao obter dados para gerar plano.'
            }
          }
          const state = result.data as OrganizerState | undefined
          if (!state) {
            return { ok: false, plano: null, message: 'Nenhum dado suficiente para gerar plano.' }
          }

          const snapshot: DaySnapshot = {
            date: data,
            tasks: state.tarefas,
            frentes: state.frentes,
            marcos: state.marcos,
            fixedCommits: [] as TimeBlock[]
          }

          const plano = generateDailyPlan(snapshot, data, { workWindow: janela })
          const saveResult = await executeHubControl(
            env.hubControl,
            { action: 'organizer.plan.save', payload: { plano } },
            ORGANIZER_ACTIONS
          )
          if (!saveResult.ok) {
            return {
              ok: false,
              message: saveResult.message || 'Falha ao salvar o plano do dia no Hub.'
            }
          }
          return {
            ok: true,
            plano: saveResult.data ?? plano,
            message: `Plano do dia ${data} salvo com ${plano.blocos.length} blocos.`
          }
        } catch (err) {
          throw friendlyError('gerar plano do dia', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_guard_check',
        description:
          'Verifica se uma nova frente, tarefa ou plano é permitido conforme as regras anti-dispersão. ' +
          'Retorna se está permitido e sugestões para resolver restrições.',
        parameters: {
          type: 'object',
          properties: {
            acao: {
              type: 'string',
              description: 'Tipo de ação: novaFrente, novaTarefa, novoPlano.',
              enum: ['novaFrente', 'novaTarefa', 'novoPlano', 'qualquer']
            }
          },
          required: ['acao'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 10_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const acao =
            typeof args.acao === 'string' &&
            ['novaFrente', 'novaTarefa', 'novoPlano', 'qualquer'].includes(args.acao)
              ? (args.acao as 'novaFrente' | 'novaTarefa' | 'novoPlano' | 'qualquer')
              : 'qualquer'
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return { ok: false, message: result.message || 'Falha ao verificar restrições.' }
          }
          const data = result.data as OrganizerState | undefined
          if (!data) {
            return { ok: true, permitido: true, motivos: [], sugestoes: [] }
          }
          const check = checkDispersion(data, acao)
          return { ok: true, ...check }
        } catch (err) {
          throw friendlyError('verificar restrições', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_review_day',
        description:
          'Gera e salva a revisão do dia no Kolnd Hub comparando plano com execução. Calcula taxa de conclusão, gargalos e sugere a MIT do dia seguinte.',
        parameters: {
          type: 'object',
          properties: {
            data: {
              type: 'string',
              description: 'Data da revisão no formato YYYY-MM-DD.'
            }
          },
          required: ['data'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const data = typeof args.data === 'string' ? args.data.trim() : ''
          if (!isOrganizerDate(data)) {
            return { ok: false, message: 'Data inválida. Use o formato YYYY-MM-DD.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return { ok: false, message: result.message || 'Falha ao obter dados para revisão.' }
          }
          const state = result.data as OrganizerState | undefined
          if (!state) {
            return { ok: false, revisao: null, message: 'Nenhuma revisão possível sem dados.' }
          }

          const revisao = generateDailyReview(state, data)
          const saveResult = await executeHubControl(
            env.hubControl,
            { action: 'organizer.review.daily', payload: { revisao } },
            ORGANIZER_ACTIONS
          )
          if (!saveResult.ok) {
            return {
              ok: false,
              message: saveResult.message || 'Falha ao salvar a revisão diária no Hub.'
            }
          }
          return {
            ok: true,
            revisao: saveResult.data ?? revisao,
            message: `Revisão do dia ${data} salva. Taxa de conclusão: ${(revisao.taxaConclusao * 100).toFixed(0)}%.`
          }
        } catch (err) {
          throw friendlyError('gerar revisão do dia', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_review_week',
        description:
          'Gera e salva a revisão semanal do board no Kolnd Hub. Lista tarefas travadas e propõe até 3 decisões (executar, agendar, congelar).',
        parameters: {
          type: 'object',
          properties: {
            semanaInicio: {
              type: 'string',
              description: 'Início da semana no formato YYYY-MM-DD.'
            }
          },
          required: ['semanaInicio'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 20_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const semanaInicio = typeof args.semanaInicio === 'string' ? args.semanaInicio.trim() : ''
          if (!isOrganizerDate(semanaInicio)) {
            return {
              ok: false,
              message: 'Data de início da semana inválida. Use o formato YYYY-MM-DD.'
            }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return {
              ok: false,
              message: result.message || 'Falha ao obter dados para revisão semanal.'
            }
          }
          const state = result.data as OrganizerState | undefined
          if (!state) {
            return {
              ok: false,
              revisao: null,
              message: 'Nenhuma revisão semanal possível sem dados.'
            }
          }

          const revisao = generateWeeklyReview(state, semanaInicio)
          const saveResult = await executeHubControl(
            env.hubControl,
            { action: 'organizer.review.weekly', payload: { revisao } },
            ORGANIZER_ACTIONS
          )
          if (!saveResult.ok) {
            return {
              ok: false,
              message: saveResult.message || 'Falha ao salvar a revisão semanal no Hub.'
            }
          }
          return {
            ok: true,
            revisao: saveResult.data ?? revisao,
            message: `Revisão semanal de ${semanaInicio} salva com ${revisao.tarefasTravadas.length} tarefas travadas.`
          }
        } catch (err) {
          throw friendlyError('gerar revisão semanal', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_list_frentes',
        description:
          'Lista todos os frentes (backlog, trabalho, projeto, pessoal, lazer) do Organizador. ' +
          'Cada frente tem id, nome, kind, ativa e opcionalmente wipLimit e cor. Use para planejar ' +
          'tarefas por categoria ou verificar progresso por projeto.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async () => {
        try {
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return {
              ok: false,
              message: result.message || 'Falha ao obter dados do Organizador.'
            }
          }
          const data = result.data as { frentes?: unknown[] } | undefined
          const frentes = data?.frentes ?? []
          return {
            ok: true,
            frentes,
            count: frentes.length,
            message: `Encontrei ${frentes.length} frentes no Organizador.`
          }
        } catch (err) {
          throw friendlyError('listar frentes', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_list_marcos',
        description:
          'Lista todos os marcos (milestones) do Organizador com status aberto/concluido/congelado. ' +
          'Cada marco tem id, titulo, status, frenteId, alvoEm (data opcional). Use para verificar ' +
          'progresso de projetos ou frentes ativas.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async () => {
        try {
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return {
              ok: false,
              message: result.message || 'Falha ao obter dados do Organizador.'
            }
          }
          const data = result.data as { marcos?: unknown[] } | undefined
          const marcos = data?.marcos ?? []
          const marcosTyped = marcos as Array<{ status?: string }>
          const abertos = marcosTyped.filter((m) => m.status === 'aberto')
          const concluidos = marcosTyped.filter((m) => m.status === 'concluido')
          const congelados = marcosTyped.filter((m) => m.status === 'congelado')
          return {
            ok: true,
            marcos,
            count: marcos.length,
            abertos: abertos.length,
            concluidos: concluidos.length,
            congelados: congelados.length,
            message: `Encontrei ${marcos.length} marcos (${abertos.length} abertos, ${concluidos.length} concluídos).`
          }
        } catch (err) {
          throw friendlyError('listar marcos', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_get_state',
        description:
          'Obtém o estado completo do Organizador: tarefas, frentes, marcos, planos e revisões. ' +
          'Use para análise completa ou sincronização com Absolem.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 20_000
      },
      handler: async () => {
        try {
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.get' },
            ORGANIZER_ACTIONS
          )
          if (!result.ok) {
            return {
              ok: false,
              message: result.message || 'Falha ao obter dados do Organizador.'
            }
          }
          return {
            ok: true,
            data: result.data,
            message: 'Estado completo do Organizador obtido.'
          }
        } catch (err) {
          throw friendlyError('obter estado do Organizador', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_task_remove',
        description:
          'Remove permanentemente uma tarefa do Organizador. Ação destrutiva que exige confirmação do usuário.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID da tarefa a remover.',
              minLength: 1,
              maxLength: 100
            }
          },
          required: ['id'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (!id) {
            return { ok: false, message: 'Informe o ID da tarefa.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.task.remove', payload: { id, confirmado: true } },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message: result.message || (result.ok ? 'Tarefa removida.' : 'Falha ao remover tarefa.')
          }
        } catch (err) {
          throw friendlyError('remover tarefa', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_frente_create',
        description:
          'Cria uma nova frente (categoria/projeto) no Organizador. Forneça nome e opcionalmente kind, ativa, wipLimit e cor (#RRGGBB).',
        parameters: {
          type: 'object',
          properties: {
            nome: {
              type: 'string',
              description: 'Nome da frente.',
              minLength: 1,
              maxLength: 60
            },
            kind: {
              type: 'string',
              description: 'Tipo da frente: backlog, trabalho, projeto, pessoal ou lazer.',
              enum: ['backlog', 'trabalho', 'projeto', 'pessoal', 'lazer']
            },
            ativa: {
              type: 'boolean',
              description: 'Se a frente começa ativa (padrão true).'
            },
            wipLimit: {
              type: 'integer',
              description: 'Limite WIP opcional (inteiro positivo).',
              minimum: 1
            },
            cor: {
              type: 'string',
              description: 'Cor hexadecimal opcional no formato #RRGGBB.'
            }
          },
          required: ['nome'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const nome = typeof args.nome === 'string' ? args.nome.trim() : ''
          if (!nome) {
            return { ok: false, message: 'Nome da frente é obrigatório.' }
          }
          const payload: Record<string, unknown> = { nome }
          if (args.kind !== undefined) payload.kind = args.kind
          if (args.ativa !== undefined) payload.ativa = args.ativa
          if (args.wipLimit !== undefined) payload.wipLimit = args.wipLimit
          if (args.cor !== undefined) {
            if (typeof args.cor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(args.cor.trim())) {
              return { ok: false, message: 'Cor inválida. Use o formato #RRGGBB.' }
            }
            payload.cor = args.cor.trim()
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.frente.create', payload },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message:
              result.message ||
              (result.ok ? 'Frente criada com sucesso.' : 'Falha ao criar frente.')
          }
        } catch (err) {
          throw friendlyError('criar frente', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_frente_update',
        description:
          'Atualiza uma frente existente no Organizador (nome, kind, ativa, wipLimit ou cor).',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID da frente a atualizar.',
              minLength: 1,
              maxLength: 100
            },
            patch: {
              type: 'object',
              description: 'Campos da frente a atualizar.',
              properties: {
                nome: {
                  type: 'string',
                  description: 'Novo nome da frente.',
                  minLength: 1,
                  maxLength: 60
                },
                kind: {
                  type: 'string',
                  description: 'Novo tipo: backlog, trabalho, projeto, pessoal ou lazer.',
                  enum: ['backlog', 'trabalho', 'projeto', 'pessoal', 'lazer']
                },
                ativa: {
                  type: 'boolean',
                  description: 'Ativa ou inativa.'
                },
                wipLimit: {
                  type: 'integer',
                  description: 'Novo limite WIP (inteiro >= 1; use 0 para remover o limite).',
                  minimum: 0
                },
                cor: {
                  type: 'string',
                  description: 'Nova cor hexadecimal #RRGGBB (ou "null" para limpar).'
                }
              },
              additionalProperties: false
            }
          },
          required: ['id', 'patch'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          const rawPatch = args.patch
          if (!id || !rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
            return { ok: false, message: 'Parâmetros inválidos.' }
          }
          const patch = { ...(rawPatch as Record<string, unknown>) }
          if (patch.wipLimit === 0) {
            patch.wipLimit = null
          }
          if (patch.cor === 'null' || patch.cor === '') {
            patch.cor = null
          } else if (patch.cor !== undefined && patch.cor !== null) {
            if (typeof patch.cor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(patch.cor.trim())) {
              return { ok: false, message: 'Cor inválida. Use o formato #RRGGBB ou "null".' }
            }
            patch.cor = patch.cor.trim()
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.frente.update', payload: { id, patch } },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message:
              result.message ||
              (result.ok ? 'Frente atualizada com sucesso.' : 'Falha ao atualizar frente.')
          }
        } catch (err) {
          throw friendlyError('atualizar frente', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_frente_remove',
        description:
          'Remove permanentemente uma frente do Organizador. Ação destrutiva que exige confirmação do usuário.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID da frente a remover.',
              minLength: 1,
              maxLength: 100
            }
          },
          required: ['id'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (!id) {
            return { ok: false, message: 'Informe o ID da frente.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.frente.remove', payload: { id, confirmado: true } },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message: result.message || (result.ok ? 'Frente removida.' : 'Falha ao remover frente.')
          }
        } catch (err) {
          throw friendlyError('remover frente', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_milestone_create',
        description: 'Cria um novo marco (milestone) vinculado a uma frente no Organizador.',
        parameters: {
          type: 'object',
          properties: {
            frenteId: {
              type: 'string',
              description: 'ID da frente dona do marco.',
              minLength: 1,
              maxLength: 100
            },
            titulo: {
              type: 'string',
              description: 'Título do marco.',
              minLength: 1,
              maxLength: 160
            },
            status: {
              type: 'string',
              description: 'Status inicial: aberto (padrão), concluido ou congelado.',
              enum: ['aberto', 'concluido', 'congelado']
            },
            alvoEm: {
              type: 'string',
              description: 'Data-alvo opcional no formato YYYY-MM-DD.'
            }
          },
          required: ['frenteId', 'titulo'],
          additionalProperties: false
        },
        sensitive: false,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const frenteId = typeof args.frenteId === 'string' ? args.frenteId.trim() : ''
          const titulo = typeof args.titulo === 'string' ? args.titulo.trim() : ''
          if (!frenteId || !titulo) {
            return { ok: false, message: 'Informe frenteId e titulo do marco.' }
          }
          const payload: Record<string, unknown> = { frenteId, titulo }
          if (args.status !== undefined) payload.status = args.status
          if (args.alvoEm !== undefined && args.alvoEm !== null) {
            if (!isOrganizerDate(args.alvoEm)) {
              return { ok: false, message: 'Data-alvo inválida. Use o formato YYYY-MM-DD.' }
            }
            payload.alvoEm = args.alvoEm
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.milestone.create', payload },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message:
              result.message || (result.ok ? 'Marco criado com sucesso.' : 'Falha ao criar marco.')
          }
        } catch (err) {
          throw friendlyError('criar marco', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_milestone_update',
        description:
          'Atualiza um marco existente no Organizador (título, frenteId, status ou alvoEm). Exige confirmação ao concluir ou congelar.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID do marco a atualizar.',
              minLength: 1,
              maxLength: 100
            },
            patch: {
              type: 'object',
              description: 'Campos do marco a atualizar.',
              properties: {
                frenteId: {
                  type: 'string',
                  description: 'Novo ID de frente.',
                  minLength: 1,
                  maxLength: 100
                },
                titulo: {
                  type: 'string',
                  description: 'Novo título do marco.',
                  minLength: 1,
                  maxLength: 160
                },
                status: {
                  type: 'string',
                  description: 'Novo status: aberto, concluido ou congelado.',
                  enum: ['aberto', 'concluido', 'congelado']
                },
                alvoEm: {
                  type: 'string',
                  description: 'Nova data-alvo no formato YYYY-MM-DD (ou "null" para limpar).'
                }
              },
              additionalProperties: false
            },
            confirmado: {
              type: 'boolean',
              description: 'Confirmação explícita (necessária para concluir ou congelar).'
            }
          },
          required: ['id', 'patch'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          const rawPatch = args.patch
          if (!id || !rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
            return { ok: false, message: 'Parâmetros inválidos.' }
          }
          const patch = { ...(rawPatch as Record<string, unknown>) }
          if (patch.alvoEm === 'null' || patch.alvoEm === '') {
            patch.alvoEm = null
          } else if (
            patch.alvoEm !== undefined &&
            patch.alvoEm !== null &&
            !isOrganizerDate(patch.alvoEm)
          ) {
            return { ok: false, message: 'Data-alvo inválida. Use o formato YYYY-MM-DD ou "null".' }
          }
          const confirmado = args.confirmado === true ? true : undefined
          const result = await executeHubControl(
            env.hubControl,
            {
              action: 'organizer.milestone.update',
              payload: confirmado ? { id, patch, confirmado } : { id, patch }
            },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message:
              result.message ||
              (result.ok ? 'Marco atualizado com sucesso.' : 'Falha ao atualizar marco.')
          }
        } catch (err) {
          throw friendlyError('atualizar marco', err)
        }
      }
    },
    {
      definition: {
        name: 'organizer_milestone_remove',
        description:
          'Remove permanentemente um marco do Organizador. Ação destrutiva que exige confirmação do usuário.',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'ID do marco a remover.',
              minLength: 1,
              maxLength: 100
            }
          },
          required: ['id'],
          additionalProperties: false
        },
        sensitive: true,
        category: 'organizer',
        timeoutMs: 15_000
      },
      handler: async (args: Record<string, unknown>) => {
        try {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (!id) {
            return { ok: false, message: 'Informe o ID do marco.' }
          }
          const result = await executeHubControl(
            env.hubControl,
            { action: 'organizer.milestone.remove', payload: { id, confirmado: true } },
            ORGANIZER_ACTIONS
          )
          return {
            ok: result.ok,
            data: result.data,
            message: result.message || (result.ok ? 'Marco removido.' : 'Falha ao remover marco.')
          }
        } catch (err) {
          throw friendlyError('remover marco', err)
        }
      }
    }
  ]
}
