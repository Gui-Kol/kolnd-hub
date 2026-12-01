/**
 * Apps da Microsoft Store (MSIX/UWP) para o catálogo (task 08, T2).
 *
 * O WhatsApp instalado pela Store nao cria `.lnk` no Menu Iniciar, entao a
 * varredura de atalhos nunca o encontrava. `Get-StartApps` lista os apps
 * registrados com o AppID do pacote (AUMID), que e o identificador aceito por
 * `explorer.exe shell:AppsFolder\<AUMID>`.
 *
 * - o script e fixo, sem texto do modelo, e trafega por `-Command`/`-EncodedCommand`
 *   como os demais scripts da acao;
 * - a saida e JSON compacto (`ConvertTo-Json -Compress`) e o parser e puro:
 *   entrada ausente/invalida devolve lista vazia, nunca lanca;
 * - so entra AUMID de pacote (contem `!`): caminhos, GUIDs e protocolos do
 *   `Get-StartApps` NAO funcionam em `shell:AppsFolder\` e sao descartados.
 *
 * Funcoes puras (sem Electron) para poderem ser testadas isoladamente.
 */

import { join } from 'path'
import type { CatalogApp } from './appCatalog'

const MAX_NAME_LENGTH = 100
const MAX_AUMID_LENGTH = 200
/** AUMID de pacote: letras, digitos, ponto, sublinhado, `!` e hifen. */
const SAFE_AUMID = /^[A-Za-z0-9._!-]+$/

/** Script fixo: roda `Get-StartApps` e devolve `[{ name, aumid }]` compacto. */
export function buildStartAppsScript(): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '$out=@()',
    'foreach ($a in @(Get-StartApps)) {',
    '  $out += [pscustomobject]@{ name=[string]$a.Name; aumid=[string]$a.AppID }',
    '}',
    'ConvertTo-Json -Compress -Depth 4 -InputObject @($out)'
  ].join('\n')
}

function normalizeName(input: string): string {
  return input
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/**
 * Converte a saida JSON do `Get-StartApps` em apps de catalogo. Aceita objeto
 * unico ou array, ignora entradas invalidas e so mantem AUMID de pacote.
 */
export function parseStartAppsOutput(stdout: string): CatalogApp[] {
  if (typeof stdout !== 'string' || !stdout.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const items = Array.isArray(parsed) ? parsed : [parsed]
  const seen = new Set<string>()
  const apps: CatalogApp[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = item as Record<string, unknown>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const aumid = typeof raw.aumid === 'string' ? raw.aumid.trim() : ''
    if (!name || name.length > MAX_NAME_LENGTH) continue
    if (!aumid || aumid.length > MAX_AUMID_LENGTH) continue
    if (!aumid.includes('!') || aumid.includes('..') || !SAFE_AUMID.test(aumid)) continue
    const key = normalizeName(name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    apps.push({ name, kind: 'aumid', aumid })
  }
  return apps
}

/**
 * Caminhos cujo `mtime` muda quando apps da Store sao instalados/removidos.
 * `%LOCALAPPDATA%\Packages` recebe uma pasta por pacote instalado.
 */
export function storeSignaturePaths(localAppData: string | undefined): string[] {
  if (typeof localAppData !== 'string' || !localAppData.trim()) return []
  return [join(localAppData.trim(), 'Packages')]
}
