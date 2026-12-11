import type { AppCatalog } from '../appCatalog'
import type { OpenFolderTarget } from '../appTools'
import type { CloseProcessResult, ProcessInfo } from '../processes'
import type { ReadFileInput, ReadFileResult } from '../readFile'
import type { ListDirectoryResult, WriteFileResult } from '../fileTools'
import type { SearchInput, SearchResult } from '../search'
import type { ApplyFileOpsResult, FileOpInput, FilePlan } from '../fileOps'
import type { SystemActions, SystemActionResult } from '../system'
import type { FocusWindowResult, WindowInfo } from '../windowTools'
import type { ClipboardReadResult } from '../clipboardTools'
import type { HubConfigSummary, HubLogResult, HubStatus } from '../hubDiagnostics'
import type { NetworkDiagnosis } from '../networkDiagnostics'
import type { SystemInfo } from '../systemInfo'
import type { MediaAction } from '../mediaTools'
import type { UiAutomation } from '../uia'
import type { ActionLimiter } from '../../audit/actions'
import type { HubControlEnv } from '../../hubControl/actions'

/**
 * Ferramentas reais de controle do computador (task 08, T10).
 *
 * Cada entrada declara `category` (a permissão consultada pelo roteador da task
 * 05) e `sensitive` como metadado de risco. Com `allow`, a categoria executa
 * sem confirmação repetida; `ask` continua confirmando e `deny` bloqueando. Os
 * handlers só recebem argumentos já validados pelo schema e nunca aceitam
 * string de comando.
 *
 * Este módulo reúne o ambiente injetado e os auxiliares compartilhados pelas
 * entradas agrupadas por domínio em `./apps`, `./hub`, `./files`, `./power`,
 * `./ui` e `./media`.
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
  /** Canal local de ações no Hub (task v1.4.5/03); indisponível sem o env. */
  hubControl: HubControlEnv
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

export function fileOpsProperty(): Record<string, unknown> {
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

export function actionResult(result: SystemActionResult): unknown {
  if (!result.ok) throw new Error(result.error)
  return result
}

/** Erro de ferramenta sempre em linguagem amigável, começando por "Não consegui". */
export function friendlyError(action: string, err: unknown): Error {
  const message = (err instanceof Error ? err.message : String(err)).trim()
  if (message.startsWith('Não consegui')) return new Error(message)
  return new Error(`Não consegui ${action}: ${message}`)
}

export function urlHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function shortTitle(title: string): string {
  const trimmed = title.trim()
  return trimmed.length <= 100 ? trimmed : `${trimmed.slice(0, 97)}...`
}
