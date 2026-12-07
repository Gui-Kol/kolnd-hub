/**
 * Formata bytes em KB/MB/GB para o usuário final, em pt-BR.
 *
 * A interface é toda pt-BR, então o separador decimal precisa ser vírgula
 * ("1,50 GB"). Por isso usamos Intl.NumberFormat em vez de toFixed — toFixed
 * sempre emite ponto e destoaria do restante do app. As unidades param no GB:
 * 1 TB aparece como "1.024,00 GB" em vez de introduzir uma unidade nova.
 */

const KB_FORMATTER = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 })
const MB_FORMATTER = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
})
const GB_FORMATTER = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})

export function formatBytes(bytes: number | null | undefined, fallback = '0 MB'): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return fallback
  }
  const gb = 1024 ** 3
  const mb = 1024 ** 2
  const kb = 1024
  if (bytes >= gb) return `${GB_FORMATTER.format(bytes / gb)} GB`
  if (bytes >= mb) return `${MB_FORMATTER.format(bytes / mb)} MB`
  const kbValue = Math.max(1, Math.round(bytes / kb))
  return `${KB_FORMATTER.format(kbValue)} KB`
}
