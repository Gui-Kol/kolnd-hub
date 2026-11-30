import { isAbsolute, resolve } from 'path'
import { splitCommandLine } from './commandLine'
import { expandPath, resolvePath } from './processManager'

/**
 * Ícone real de um programa gerenciado pelo Hub.
 *
 * O comando salvo pode ser relativo (o Absolem usa `Absolem.exe` com
 * `cwd = resources/programs/Absolem`) ou trazer `%VAR%`/aspas (o Kloud Games
 * usa `"%ProgramFiles%\KLOUD_GAMES\KLOUD_GAMES.exe"`). Resolvemos a primeira
 * parte do comando com as mesmas regras do lançamento (`expandPath` +
 * `resolvePath`) antes de delegar a extração embutida no .exe.
 */

export interface PreviewAppIconResult {
  success: boolean
  dataUrl?: string
  error?: string
}

/** Comando vindo do renderer é validado antes de tocar em qualquer caminho. */
export async function previewAppIcon(
  commandInput: unknown,
  cwdInput?: unknown
): Promise<PreviewAppIconResult> {
  if (typeof commandInput !== 'string') {
    return { success: false, error: 'Comando inválido para extrair o ícone.' }
  }
  const command = commandInput.trim()
  if (!command || command.length > 4096) {
    return { success: false, error: 'Comando vazio ou longo demais.' }
  }
  if (cwdInput !== undefined && (typeof cwdInput !== 'string' || cwdInput.length > 1024)) {
    return { success: false, error: 'Diretório de trabalho inválido.' }
  }

  // O primeiro token é o executável; o restante são argumentos (não usados aqui).
  const executable = splitCommandLine(command)[0]
  if (!executable) {
    return { success: false, error: 'O comando não contém um executável.' }
  }
  if (!/\.exe$/i.test(executable)) {
    return { success: false, error: 'O comando não aponta para um arquivo .exe.' }
  }

  const expanded = expandPath(executable)
  const cwd = typeof cwdInput === 'string' ? cwdInput.trim() : ''
  // `resolvePath('.')` devolve a base do Hub (raiz do projeto em dev, pasta de
  // instalação em produção) — mesmo referencial usado no launch.
  const baseDir = cwd ? resolvePath(cwd) : resolvePath('.')
  const exePath = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded)

  // Import dinâmico: o pipeline de ícones da Biblioteca carrega sharp/fs e não
  // precisa entrar no grafo de módulos de quem só registra os canais IPC.
  const { previewExeIcon } = await import('./games')
  return previewExeIcon(exePath)
}
