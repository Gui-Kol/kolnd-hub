import type { AppConfig, AppState, SystemProcess } from '../types'
import { matchesProcess } from './startup'

/**
 * Resolve o estado exibido no card de uma ferramenta.
 *
 * Prioridade:
 *  1. parada em andamento (`stopping`): o clique em "Parar" fecha o card na
 *     hora, sem esperar o `app:stop` nem o retrato de processos (que só chega
 *     a cada 15 s e ainda listaria o processo antigo);
 *  2. processo lançado pelo Hub (`running`);
 *  3. processo detectado em segundo plano;
 *  4. último estado conhecido (ou `stopped`).
 *
 * Puro para poder ser testado sem DOM/Electron.
 */
export function resolveAppState(input: {
  app: AppConfig
  hubState: AppState | undefined
  backgroundProcesses: SystemProcess[]
  stopping: boolean
}): AppState {
  const { app, hubState, backgroundProcesses, stopping } = input
  if (stopping) return { status: 'stopped', stopping: true }
  if (hubState?.status === 'running') return { ...hubState, source: 'hub' }
  if (backgroundProcesses.some((proc) => matchesProcess(app, proc))) {
    return { status: 'running', source: 'background' }
  }
  return hubState ?? { status: 'stopped' }
}

/**
 * Remove do retrato os processos do app que acabou de ser encerrado.
 *
 * Sem isso o card voltaria a "Executando" logo depois da parada: o retrato de
 * processos em segundo plano é atualizado a cada 15 s e o `appStates` recém-
 * marcado como `stopped` perderia para a entrada antiga do app na lista.
 */
export function withoutAppProcesses(app: AppConfig, processes: SystemProcess[]): SystemProcess[] {
  return processes.filter((proc) => !matchesProcess(app, proc))
}
