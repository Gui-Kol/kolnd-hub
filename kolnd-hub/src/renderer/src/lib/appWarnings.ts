/**
 * Avisos de UI por app (ex.: "ainda em desenvolvimento"). Fica só no renderer:
 * não persiste no store nem passa pelo IPC — é rótulo de tela, não configuração.
 * Hoje não há avisos: todos os apps estão funcionais. O mecanismo do badge "!"
 * continua no card para quando algum app voltar a precisar do rótulo.
 */
export const APP_WARNINGS: Record<string, string> = {}

/** Mensagem de aviso do app, ou `null` quando não há aviso. */
export function appWarning(id: string): string | null {
  return APP_WARNINGS[id] ?? null
}
