import { app } from 'electron'
import { invalidateKloudGamesRunningCache, stopKloudGamesElevated } from './kloudGames'
import { killProcessesForCommand } from './processKiller'
import type { IpcContext } from './ipc/lifecycle'
import type { StopResult } from './processManager'

/**
 * Ciclo de vida canônico de apps gerenciados pelo Hub.
 *
 * Existe para o IPC do renderer e o controle local do Absolem usarem o mesmo
 * caminho: nada de duplicar fallback de encerramento ou o env do Absolem (a
 * versão do produto e, a partir da task 03/T5, os segredos do controle).
 */
export interface LaunchAppInput {
  appId: string
  command: string
  cwd: string
  useShell?: boolean
  /** Env adicional (controle local); o env base do processo é preservado. */
  env?: Record<string, string>
}

export function launchApp(
  ctx: IpcContext,
  input: LaunchAppInput
): { success: boolean; error?: string } {
  // O Absolem não tem versão própria: a Hub informa a versão do produto no
  // launch e o Absolem a exibe na aba Sobre/diagnóstico. O processManager já
  // mescla `process.env`, então só as variáveis novas entram aqui.
  const env: Record<string, string> = {
    ...(input.appId === 'absolem' ? { ABSOLEM_HUB_VERSION: app.getVersion() } : {}),
    ...input.env
  }
  return ctx.processManager.launch(input.appId, input.command, input.cwd, {
    shell: input.useShell !== false,
    ...(Object.keys(env).length > 0 ? { env } : {})
  })
}

/**
 * Encerra um app gerenciado. O Kloud Games abre elevado e não é rastreado pelo
 * ProcessManager: tenta o taskkill elevado e, por último, o fallback por nome
 * (quando o processo não está elevado). Demais apps usam o fallback por
 * comando quando o processo ficou órfão de uma sessão anterior.
 */
export async function stopApp(
  ctx: IpcContext,
  appId: string,
  command?: string
): Promise<StopResult> {
  const result = await ctx.processManager.stop(appId)
  if (appId === 'kloud-games') {
    invalidateKloudGamesRunningCache()
    if (!result.success) {
      const elevated = await stopKloudGamesElevated()
      if (elevated.success) return elevated
      if (command) {
        const fallback = await killProcessesForCommand(command)
        if (fallback.success) return fallback
      }
      return elevated
    }
    return result
  }
  if (result.success || !command) return result
  return killProcessesForCommand(command)
}
