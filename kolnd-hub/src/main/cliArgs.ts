/**
 * Flags de linha de comando do Hub.
 *
 * Módulo puro (sem Electron) para o parse ser testável isolado: o `index.ts`
 * consome o resultado no bootstrap e no `second-instance`. A comparação é
 * exata de token — `--hidden=false` ou lixo na linha de comando não ativa nada.
 */
export interface HubCliArgs {
  hidden: boolean
  bigPicture: boolean
}

export function parseHubCliArgs(argv: readonly string[]): HubCliArgs {
  return {
    hidden: argv.includes('--hidden'),
    bigPicture: argv.includes('--bigpicture')
  }
}
