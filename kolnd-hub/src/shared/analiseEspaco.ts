// Tipos, limites e funções puras da "Análise de espaço" (Meu PC → Saúde → Discos).
//
// FRONTEIRA: este arquivo não importa `main/`, `preload/` nem `renderer/`.
// Ele é a fonte única compartilhada pelos três processos, no mesmo padrão de
// `saude-discos.ts`/`programas.ts`. A varredura mora no main; aqui só existem
// validação de caminho, classificação de volume e as listas top N.
//
// Regras centrais:
// - caminho de análise é absoluto, sem `..` e limitado a 4096 caracteres;
// - comparação de raiz é feita com prefixo + separador (C:\Foo != C:\Foobar);
// - volume desconhecido NUNCA vira exigência de confirmação (sem bloqueio falso).

import type { SaudeDiscoVolume } from './saude-discos'

export const ANALISE_MAX_DEPTH = 12
export const ANALISE_MAX_ENTRIES = 250_000
export const ANALISE_TIME_BUDGET_MS = 60_000
export const ANALISE_TOP_PASTAS = 20
export const ANALISE_TOP_ARQUIVOS = 20
export const ANALISE_PROGRESS_THROTTLE_MS = 150
export const ANALISE_YIELD_EVERY_ENTRIES = 500
export const ANALISE_MAX_PATH_LENGTH = 4096

/** Pastas que nunca são varridas (comparação por basename, case-insensitive). */
export const ANALISE_PASTAS_PULADAS = [
  'windows',
  '$recycle.bin',
  'system volume information'
] as const

export interface AnaliseEspacoParams {
  path: string
  confirmarVolumeEspecial?: boolean
}

export interface AnaliseEspacoLimites {
  tempo: boolean
  entradas: boolean
  profundidade: boolean
}

export interface AnaliseEspacoProgress {
  runId: string
  entradas: number
  pastas: number
  arquivos: number
  bytes: number
  semAcesso: number
  pastasIgnoradas: number
  symlinksIgnorados: number
  decorridoMs: number
  limites: AnaliseEspacoLimites
}

export interface AnaliseEspacoPasta {
  caminho: string
  nome: string
  bytes: number
  /** true quando o tamanho acumulado é parcial (limite/cancelamento). */
  parcial?: boolean
}

export interface AnaliseEspacoArquivo {
  caminho: string
  nome: string
  bytes: number
}

export interface AnaliseEspacoContagens {
  entradas: number
  pastas: number
  arquivos: number
  semAcesso: number
  pastasIgnoradas: number
  symlinksIgnorados: number
}

export interface AnaliseEspacoResultado {
  raiz: string
  runId: string
  at: string
  duracaoMs: number
  totalBytes: number
  pastas: AnaliseEspacoPasta[]
  arquivos: AnaliseEspacoArquivo[]
  /** Total menos as pastas exibidas; inclui arquivos diretos e pastas fora do top. */
  outrosBytes: number
  contagens: AnaliseEspacoContagens
  limites: AnaliseEspacoLimites
  cancelado: boolean
  parcial: boolean
  error?: string
  /** Só o scanner preenche: a raiz exige confirmação e nada foi varrido. */
  requerConfirmacao?: boolean
}

export interface AnaliseEspacoStartResult {
  ok: boolean
  requerConfirmacao?: boolean
  resultado?: AnaliseEspacoResultado
  error?: string
}

export interface AnaliseEspacoCancelResult {
  ok: boolean
  cancelado: boolean
}

export interface AnaliseEspacoOpenPathResult {
  ok: boolean
  error?: string
}

const PASTAS_PULADAS = new Set<string>(ANALISE_PASTAS_PULADAS)

/** Normaliza separadores e remove o `\` final, exceto na raiz de unidade. */
export function normalizeCaminhoAnalise(input: string): string {
  if (typeof input !== 'string') return ''
  let text = input.trim().replace(/\//g, '\\')
  if (!text) return ''

  const driveRoot = /^[A-Za-z]:\\+$/.test(text)
  const leading = text.match(/^\\+/)?.[0].length ?? 0
  if (leading >= 2) {
    const rest = text.slice(leading).replace(/\\{2,}/g, '\\')
    text = `\\\\${rest}`
  } else {
    text = text.replace(/\\{2,}/g, '\\')
  }

  if (driveRoot) return `${text.slice(0, 2)}\\`
  const trimmed = text.replace(/\\+$/, '')
  return trimmed || text
}

/** Aceita `C:\...` e UNC `\\servidor\compartilhamento...`. */
export function isCaminhoAbsolutoAnalise(input: string): boolean {
  const text = normalizeCaminhoAnalise(input)
  if (!text) return false
  if (/^[A-Za-z]:\\/.test(text)) return true
  return /^\\\\[^\\]+\\[^\\]+/.test(text)
}

/** `true` quando `caminho` é a própria raiz ou está sob ela (prefixo + separador). */
export function isCaminhoDentroDaRaiz(caminho: string, raiz: string): boolean {
  // Defesa em profundidade: `..` nunca é resolvido por prefixo de texto.
  if (temSegmentoProibido(caminho) || temSegmentoProibido(raiz)) return false
  const alvo = normalizeCaminhoAnalise(caminho).toLowerCase()
  const base = normalizeCaminhoAnalise(raiz).toLowerCase()
  if (!alvo || !base) return false
  if (alvo === base) return true
  const prefixo = base.endsWith('\\') ? base : `${base}\\`
  return alvo.startsWith(prefixo)
}

/** Pastas protegidas: `Windows`, `$Recycle.Bin`, `System Volume Information`. */
export function devePularPasta(nome: string): boolean {
  const partes = nome.split(/[\\/]+/).filter(Boolean)
  const base = partes[partes.length - 1] ?? ''
  return PASTAS_PULADAS.has(base.trim().toLowerCase())
}

/** Letra de unidade de um caminho (`C:\...` → `C:`), ou null. */
export function letraDaRaiz(raiz: string): string | null {
  const match = normalizeCaminhoAnalise(raiz).match(/^([A-Za-z]):/)
  return match ? `${match[1].toUpperCase()}:` : null
}

/** UNC ou volume com DriveType `Network` → `'rede'`; `Removable` → `'removivel'`. */
export function classifyRaizEspecial(
  raiz: string,
  volumes: SaudeDiscoVolume[]
): 'rede' | 'removivel' | null {
  const normalizado = normalizeCaminhoAnalise(raiz)
  if (normalizado.startsWith('\\\\')) return 'rede'

  const letra = letraDaRaiz(normalizado)
  if (!letra) return null
  const volume = volumes.find((item) => item.letra?.toUpperCase() === letra)
  const tipo = volume?.tipoUnidade?.trim().toLowerCase()
  if (!tipo) return null
  if (tipo === 'network') return 'rede'
  if (tipo === 'removable') return 'removivel'
  return null
}

function ordenarPastas(lista: AnaliseEspacoPasta[]): AnaliseEspacoPasta[] {
  return [...lista].sort((a, b) => {
    if (b.bytes !== a.bytes) return b.bytes - a.bytes
    return a.caminho.localeCompare(b.caminho, 'pt-BR')
  })
}

/**
 * Mescla listas de pastas mantendo no máximo `limite` itens (bytes desc).
 * Deduplica por caminho normalizado; em empate de caminho vence o maior valor.
 */
export function mesclarTopPastas(
  atual: AnaliseEspacoPasta[],
  novos: AnaliseEspacoPasta[],
  limite: number = ANALISE_TOP_PASTAS
): AnaliseEspacoPasta[] {
  if (!Number.isFinite(limite) || limite <= 0) return []
  const porCaminho = new Map<string, AnaliseEspacoPasta>()
  for (const pasta of [...atual, ...novos]) {
    if (!Number.isFinite(pasta.bytes) || pasta.bytes < 0) continue
    const chave = normalizeCaminhoAnalise(pasta.caminho).toLowerCase()
    if (!chave) continue
    const existente = porCaminho.get(chave)
    if (!existente || pasta.bytes > existente.bytes) porCaminho.set(chave, pasta)
  }
  return ordenarPastas([...porCaminho.values()]).slice(0, limite)
}

function ordenarArquivos(lista: AnaliseEspacoArquivo[]): AnaliseEspacoArquivo[] {
  return [...lista].sort((a, b) => {
    if (b.bytes !== a.bytes) return b.bytes - a.bytes
    return a.caminho.localeCompare(b.caminho, 'pt-BR')
  })
}

/** Insere um arquivo na lista fixa ordenada, sem crescer além de `limite`. */
export function inserirTopArquivo(
  atual: AnaliseEspacoArquivo[],
  item: AnaliseEspacoArquivo,
  limite: number = ANALISE_TOP_ARQUIVOS
): AnaliseEspacoArquivo[] {
  if (!Number.isFinite(limite) || limite <= 0) return []
  if (!Number.isFinite(item.bytes) || item.bytes < 0) return atual
  const chave = normalizeCaminhoAnalise(item.caminho).toLowerCase()
  if (!chave) return atual

  const porCaminho = new Map<string, AnaliseEspacoArquivo>()
  for (const arquivo of [...atual, item]) {
    const atualChave = normalizeCaminhoAnalise(arquivo.caminho).toLowerCase()
    if (!atualChave) continue
    const existente = porCaminho.get(atualChave)
    if (!existente || arquivo.bytes > existente.bytes) porCaminho.set(atualChave, arquivo)
  }
  return ordenarArquivos([...porCaminho.values()]).slice(0, limite)
}

function temSegmentoProibido(text: string): boolean {
  return text.split(/[\\/]+/).some((segmento) => {
    if (segmento === '') return false
    // Win32 ignora espaços/pontos finais; `.. ` e `...` viram `.`/`..` na prática.
    const limpo = segmento.replace(/[ .]+$/g, '')
    return limpo === '' || limpo === '.' || limpo === '..'
  })
}

/**
 * Valida o payload de `analise-espaco:start`. Aceita apenas um objeto com
 * `path` (absoluto, ≤ 4096, sem controles/`.`/`..`) e `confirmarVolumeEspecial`
 * opcional (boolean). Qualquer chave extra ou tipo errado → null.
 */
export function normalizeAnaliseEspacoParams(value: unknown): AnaliseEspacoParams | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (key !== 'path' && key !== 'confirmarVolumeEspecial') return null
  }
  if (typeof raw.path !== 'string') return null
  if (raw.path.length === 0 || raw.path.length > ANALISE_MAX_PATH_LENGTH) return null
  if (raw.path.includes('\u0000') || raw.path.includes('\r') || raw.path.includes('\n')) {
    return null
  }
  if (temSegmentoProibido(raw.path)) return null
  if (!isCaminhoAbsolutoAnalise(raw.path)) return null

  const path = normalizeCaminhoAnalise(raw.path)
  if (!path || path.length > ANALISE_MAX_PATH_LENGTH) return null
  if (temSegmentoProibido(path)) return null

  if (
    raw.confirmarVolumeEspecial !== undefined &&
    typeof raw.confirmarVolumeEspecial !== 'boolean'
  ) {
    return null
  }

  return raw.confirmarVolumeEspecial === undefined
    ? { path }
    : { path, confirmarVolumeEspecial: raw.confirmarVolumeEspecial }
}
