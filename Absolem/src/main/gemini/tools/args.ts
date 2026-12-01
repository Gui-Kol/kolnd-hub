/**
 * Texto de um argumento de ferramenta.
 *
 * O schema declara `string`, mas a entrada vem do modelo e pode chegar com
 * qualquer tipo. A coerção é a histórica (`String(value ?? '')`), inclusive
 * para objetos (`[object Object]`), para não mudar o comportamento dos
 * handlers existentes.
 */
export function argText(value: unknown): string {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- coerção histórica de args não confiáveis
  return String(value ?? '')
}
