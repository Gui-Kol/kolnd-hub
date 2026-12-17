/**
 * Env de controle local injetado no processo do Absolem (task v1.4.5/03).
 *
 * Regras:
 * - só o app `absolem` recebe pipe/token;
 * - só quando ele não está rodando: relançar um processo vivo com tokens novos
 *   invalidaria a conexão que ele já usa;
 * - sem servidor de controle ativo, `rotate()` devolve `null` e o launch
 *   continua normalmente sem env extra (o Absolem aberto fora do Hub fica sem
 *   controle, como esperado).
 */
export function buildAbsolemLaunchEnv(
  appId: string,
  running: boolean,
  rotate: () => Record<string, string> | null
): Record<string, string> | undefined {
  if (appId !== 'absolem' || running) return undefined
  return rotate() ?? undefined
}
