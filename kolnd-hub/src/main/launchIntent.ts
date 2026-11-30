/**
 * Intenções de abertura recebidas pela linha de comando.
 *
 * O Kloud Games cadastra o Hub como aplicativo padrão (`apps.json`) apontando
 * para `kolnd-hub://big-picture`. O Windows entrega essa URL como argumento da
 * segunda instância (o esquema é registrado pelo instalador NSIS via
 * `protocols` no electron-builder). `--big-picture` é o alias usado em testes
 * e no desenvolvimento.
 *
 * Módulo puro de propósito: sem Electron, sem I/O — a decisão de quando
 * mostrar/notificar fica em `index.ts`.
 */

/** Intenção reconhecida; `null` = abertura normal. */
export type LaunchIntent = 'big-picture' | null

/** Alias de linha de comando aceito além do deep link. */
export const BIG_PICTURE_FLAG = '--big-picture'

/**
 * URL de deep link aceita: esquema `kolnd-hub`, host `big-picture`, sem porta,
 * credenciais, caminho extra, query ou hash. Uma `/` final é tolerada porque
 * alguns navegadores/handlers a acrescentam.
 */
function isBigPictureUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    // Não é URL (ex.: caminho do executável ou flag): não é intenção.
    return false
  }
  return (
    url.protocol === 'kolnd-hub:' &&
    // Esquemas não especiais preservam a caixa do host no parser; o esquema
    // já vem normalizado em minúsculas.
    url.host.toLowerCase() === 'big-picture' &&
    (url.pathname === '' || url.pathname === '/') &&
    url.search === '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === '' &&
    url.port === ''
  )
}

/**
 * Procura a intenção em qualquer posição de `argv` (o Electron coloca o
 * caminho do executável primeiro e a segunda instância anexa os argumentos).
 * Esquema/host são case-insensitive (o parser de URL normaliza); o alias
 * `--big-picture` é literal.
 */
export function parseLaunchIntent(argv: readonly string[]): LaunchIntent {
  for (const arg of argv) {
    if (arg === BIG_PICTURE_FLAG || isBigPictureUrl(arg)) return 'big-picture'
  }
  return null
}
