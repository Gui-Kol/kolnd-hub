// Testes de fluxo do emulador VT/ANSI: SGR, rolagem/scrollback, apagamento,
// tela alternativa, cursor, CSI/ESC, resize, reset e dispose.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applySgr,
  createTerminalEmulator
} from './terminalEmulator.mjs'

test('SGR desliga itálico, sublinhado e inverso e preserva o estilo entre células', () => {
  const emulator = createTerminalEmulator({ cols: 12, rows: 2 })
  emulator.write('\x1b[1;2;3;4;7mA\x1b[23;24;27mB')
  const runs = emulator.getScreenLines()[0].runs
  assert.equal(runs[0].text, 'A')
  assert.equal(runs[0].style.italic, true)
  assert.equal(runs[0].style.underline, true)
  assert.equal(runs[0].style.inverse, true)
  assert.equal(runs[0].style.bold, true)
  assert.equal(runs[1].text.startsWith('B'), true)
  assert.equal(runs[1].style.italic, false)
  assert.equal(runs[1].style.underline, false)
  assert.equal(runs[1].style.inverse, false)
  assert.equal(runs[1].style.bold, true)

  const reset = applySgr(runs[0].style, [0])
  assert.equal(reset.bold, false)
})

test('rola para baixo (CSI T e reverse index) e para cima com scrollback', () => {
  const emulator = createTerminalEmulator({ cols: 5, rows: 3, scrollback: 2 })
  emulator.write('L1\r\nL2\r\nL3')
  emulator.write('\x1b[T')
  assert.equal(emulator.getLineText(0).trim(), '')
  assert.equal(emulator.getLineText(1).trim(), 'L1')
  assert.equal(emulator.getLineText(2).trim(), 'L2')

  // ESC M no topo insere linha em branco (scrollDown).
  emulator.write('\x1b[H\x1bM')
  assert.equal(emulator.getLineText(0).trim(), '')
  assert.equal(emulator.getLineText(1).trim(), '')
  assert.equal(emulator.getLineText(2).trim(), 'L1')

  // ESC M com cursor no meio só sobe uma linha.
  emulator.write('\x1b[2;1H\x1bM')
  assert.equal(emulator.getCursor().y, 0)

  // Scrollback via line feed além da última linha e limite de 2.
  const scroll = createTerminalEmulator({ cols: 4, rows: 2, scrollback: 2 })
  scroll.write('AAAA\r\nBBBB\r\nCCCC\r\nDDDD')
  assert.deepEqual(scroll.getScrollback(), ['AAAA', 'BBBB'])
  // CSI S rola para cima e o limite do scrollback descarta a linha mais antiga.
  scroll.write('\x1b[S')
  assert.deepEqual(scroll.getScrollback(), ['BBBB', 'CCCC'])
  // Tela alternativa não empilha scrollback.
  const alt = createTerminalEmulator({ cols: 4, rows: 2, scrollback: 2 })
  alt.write('\x1b[?1049hAAA\r\nBBB\r\nCCC')
  assert.equal(alt.getScrollback().length, 0)
})

test('apagamento: display (0/1/2/3) e linha (0/1/2)', () => {
  const make = () => {
    const emulator = createTerminalEmulator({ cols: 4, rows: 3, scrollback: 2 })
    emulator.write('abcd\r\nefgh\r\nijkl')
    return emulator
  }

  const mode0 = make()
  mode0.write('\x1b[2;3H\x1b[0J')
  assert.equal(mode0.getLineText(0), 'abcd')
  assert.equal(mode0.getLineText(1), 'ef  ')
  assert.equal(mode0.getLineText(2), '    ')

  const mode1 = make()
  mode1.write('\x1b[2;3H\x1b[1J')
  assert.equal(mode1.getLineText(0), '    ')
  assert.equal(mode1.getLineText(1), '   h')
  assert.equal(mode1.getLineText(2), 'ijkl')

  const mode2 = make()
  mode2.write('\x1b[2J')
  assert.equal(mode2.getPlainText().trim(), '')

  const mode3 = make()
  mode3.write('\x1b[3J')
  assert.equal(mode3.getPlainText().trim(), '')
  assert.deepEqual(mode3.getScrollback(), [])

  const line0 = make()
  line0.write('\x1b[2;2H\x1b[0K')
  assert.equal(line0.getLineText(1), 'e   ')
  const line1 = make()
  line1.write('\x1b[2;2H\x1b[1K')
  assert.equal(line1.getLineText(1), '  gh')
  const line2 = make()
  line2.write('\x1b[1;1H\x1b[2K')
  assert.equal(line2.getLineText(0), '    ')
  assert.equal(line2.getLineText(1), 'efgh')
})

test('modos privados: cursor, tela alternativa (1047/1049) e save/restore 1048', () => {
  const emulator = createTerminalEmulator({ cols: 4, rows: 2 })
  emulator.write('MAIN')
  emulator.write('\x1b[?25l')
  assert.equal(emulator.getCursor().visible, false)
  emulator.write('\x1b[?25h')
  assert.equal(emulator.getCursor().visible, true)

  emulator.write('\x1b[?1047hALT')
  assert.equal(emulator.getLineText(0).trim(), 'ALT')
  emulator.write('\x1b[?1047l')
  assert.equal(emulator.getLineText(0).trim(), 'MAIN')

  emulator.write('\x1b[?1049hX')
  assert.equal(emulator.getLineText(0).startsWith('X'), true)
  emulator.write('\x1b[?1049l')
  assert.equal(emulator.getLineText(0).trim(), 'MAIN')

  // 1048 salva/restaura cursor.
  emulator.write('\x1b[2;1H\x1b[?1048h\x1b[1;1H\x1b[?1048l')
  assert.equal(emulator.getCursor().y, 1)
  // Modo privado com final desconhecido é ignorado.
  emulator.write('\x1b[?25m')

  // Entrar de novo na tela alternativa já ativa é no-op.
  emulator.write('\x1b[?1049h\x1b[?1049h')
  emulator.write('\x1b[?1049l')
  assert.equal(emulator.getLineText(0).trim(), 'MAIN')
})

test('CSI de cursor: A B C D E F G d H f s u', () => {
  const emulator = createTerminalEmulator({ cols: 6, rows: 4 })
  emulator.write('hello')
  let cursor = emulator.getCursor()
  assert.equal(cursor.x, 5)
  assert.equal(cursor.y, 0)

  emulator.write('\x1b[2A')
  assert.equal(emulator.getCursor().y, 0)
  emulator.write('\x1b[2B')
  assert.equal(emulator.getCursor().y, 2)
  emulator.write('\x1b[2C')
  assert.equal(emulator.getCursor().x, 5)
  emulator.write('\x1b[3D')
  assert.equal(emulator.getCursor().x, 2)
  emulator.write('\x1b[1E')
  assert.equal(emulator.getCursor().y, 3)
  assert.equal(emulator.getCursor().x, 0)
  emulator.write('\x1b[2F')
  assert.equal(emulator.getCursor().y, 1)
  assert.equal(emulator.getCursor().x, 0)
  emulator.write('\x1b[999B')
  assert.equal(emulator.getCursor().y, 3)
  emulator.write('\x1b[4G')
  assert.equal(emulator.getCursor().x, 3)
  emulator.write('\x1b[2d')
  assert.equal(emulator.getCursor().y, 1)
  emulator.write('\x1b[3;5H')
  assert.equal(emulator.getCursor().y, 2)
  assert.equal(emulator.getCursor().x, 4)
  emulator.write('\x1b[1;1f')
  assert.equal(emulator.getCursor().y, 0)
  assert.equal(emulator.getCursor().x, 0)
  emulator.write('\x1b[s')
  emulator.write('\x1b[3;3H')
  emulator.write('\x1b[u')
  assert.deepEqual(
    { x: emulator.getCursor().x, y: emulator.getCursor().y },
    { x: 0, y: 0 }
  )
})

test('CSI de edição: L M P @ X S T e final desconhecido', () => {
  const make = () => {
    const emulator = createTerminalEmulator({ cols: 5, rows: 3 })
    emulator.write('abcde\r\nfghij\r\nklmno')
    return emulator
  }

  const insertLine = make()
  insertLine.write('\x1b[2;1H\x1b[1L')
  assert.equal(insertLine.getLineText(0), 'abcde')
  assert.equal(insertLine.getLineText(1), '     ')
  assert.equal(insertLine.getLineText(2), 'fghij')

  const deleteLine = make()
  deleteLine.write('\x1b[2;1H\x1b[1M')
  assert.equal(deleteLine.getLineText(1), 'klmno')
  assert.equal(deleteLine.getLineText(2), '     ')

  const deleteChars = make()
  deleteChars.write('\x1b[2;3H\x1b[2P')
  assert.equal(deleteChars.getLineText(1), 'fg  j')

  const insertChars = make()
  insertChars.write('\x1b[2;3H\x1b[2@')
  assert.equal(insertChars.getLineText(1), 'fg  h')

  const eraseChars = make()
  eraseChars.write('\x1b[2;2H\x1b[2X')
  assert.equal(eraseChars.getLineText(1), 'f  ij')

  const scroll = make()
  scroll.write('\x1b[S')
  assert.equal(scroll.getLineText(0), 'fghij')
  scroll.write('\x1b[2T')
  scroll.write('\x1b[9;9H\x1b[99z')
  assert.equal(scroll.getCursor().y, 2)
  assert.equal(scroll.getCursor().x, 4)
})

test('ESC: save/restore 7/8, D, E, M, P/^/_, ( skip e reset c', () => {
  const emulator = createTerminalEmulator({ cols: 6, rows: 3 })
  emulator.write('ab\x1b7')
  emulator.write('\r\nx\x1b8Z')
  assert.equal(emulator.getLineText(0).startsWith('abZ'), true)

  // ESC D (index) e ESC E (próxima linha no início).
  const index = createTerminalEmulator({ cols: 4, rows: 3 })
  index.write('A\x1bD')
  assert.equal(index.getCursor().y, 1)
  index.write('\x1bE')
  assert.equal(index.getCursor().y, 2)
  assert.equal(index.getCursor().x, 0)
  index.write('\x1bE')
  assert.equal(index.getCursor().y, 2)
  assert.equal(index.getLineText(0).trim(), '')

  // ESC P inicia OSC (termina em BEL) e ESC ( skip ignora o char de charset.
  index.write('\x1bPignore me\x07\x1b(Bok')
  assert.equal(index.getLineText(2).startsWith('ok'), true)
  index.write('\x1b^ignored\x07\x1b_ignored\x1b\\')
  index.write('\x1bZ!')
  assert.equal(index.getLineText(2).includes('!'), true)

  // ESC c reseta (cursor visível, estilo e buffer principal).
  index.write('\x1b[2;1H\x1b[?25l\x1b[31mR\x1b[?1049hALT\x1bc')
  assert.equal(index.getCursor().visible, true)
  assert.equal(index.getCursor().x, 0)
  assert.equal(index.getCursor().y, 0)
  assert.equal(index.getPlainText().trim(), '')
})

test('backspace, tab, wrap pendente, resize (normal/alt), reset e dispose', () => {
  const emulator = createTerminalEmulator({ cols: 4, rows: 2 })
  emulator.write('ab\bC')
  assert.equal(emulator.getLineText(0).startsWith('aC'), true)
  // Wrap pendente: escrever além das colunas desce de linha.
  emulator.write('DEFG')
  assert.equal(emulator.getLineText(0).startsWith('aCDE'), true)
  assert.equal(emulator.getLineText(1).startsWith('F'), true)
  // Tab avança para o próximo múltiplo de 8 limitado às colunas.
  emulator.write('\x1b[1;1H\x1b[2A\t')
  assert.equal(emulator.getCursor().x, 3)
  // ESC M no topo insere linha (com cursor já no topo).
  emulator.write('\x1b[H\x1bM')
  assert.equal(emulator.getLineText(0).trim(), '')

  // Resize: cresce e encolhe linhas/colunas; mesmo tamanho é no-op.
  const resized = createTerminalEmulator({ cols: 4, rows: 2 })
  resized.write('abcd\r\nefgh')
  resized.write('\x1b[?1049hALT')
  const same = resized.resize(4, 2)
  assert.deepEqual(same, { cols: 4, rows: 2 })
  assert.deepEqual(resized.resize(6, 3), { cols: 6, rows: 3 })
  assert.deepEqual(resized.getSize(), { cols: 6, rows: 3 })
  assert.equal(resized.getLineText(0).startsWith('ALT'), true)
  resized.write('\x1b[?1049l')
  assert.equal(resized.getLineText(0), 'abcd  ')
  assert.equal(resized.getLineText(2), '      ')
  assert.deepEqual(resized.resize(2, 1), { cols: 2, rows: 1 })
  assert.equal(resized.getLineText(0), 'ab')
  assert.equal(resized.getLineText(1), '')
  // Valores inválidos caem no fallback (tamanho atual).
  assert.deepEqual(resized.resize('x', null), { cols: 2, rows: 1 })

  // Reset limpa buffer e estilo; dispose ignora write/resize.
  resized.write('\x1b[1;1H\x1b[31mZZ')
  resized.reset()
  assert.equal(resized.getPlainText().trim(), '')
  assert.equal(resized.getCursor().x, 0)
  resized.dispose()
  resized.write('depois do dispose')
  assert.equal(resized.getPlainText().trim(), '')
  assert.deepEqual(resized.resize(10, 10), { cols: 2, rows: 1 })

  // write inválido/vazio é no-op.
  const idle = createTerminalEmulator()
  idle.write(null)
  idle.write('')
  idle.write(42)
  assert.deepEqual(idle.getSize(), { cols: 120, rows: 30 })
})

test('linha longa de CSI é descartada com segurança e OSC ESC \\ volta ao normal', () => {
  const emulator = createTerminalEmulator({ cols: 4, rows: 2 })
  emulator.write('\x1b[' + '1'.repeat(300) + 'm')
  emulator.write('\x1b[2J\x1b[H')
  emulator.write('\x1b]0;titulo\x1b\\OK')
  assert.equal(emulator.getLineText(0).startsWith('OK'), true)
  assert.equal(emulator.getLineText(1).trim(), '')
})

test('linhas vazias de run com texto e scrollback preservado', () => {
  const emulator = createTerminalEmulator({ cols: 3, rows: 2, scrollback: 5 })
  emulator.write('abc\r\ndef\r\nghi')
  assert.equal(emulator.getScrollback()[0], 'abc')
  assert.equal(emulator.getPlainText().split('\n').length, 2)
  assert.deepEqual(emulator.getCursor(), { x: 3, y: 1, visible: true, cols: 3, rows: 2 })
})

test('BCE: apagar com fundo ativo pinta espacos com o fundo e reset limpa', () => {
  const emulator = createTerminalEmulator({ cols: 4, rows: 2 })
  emulator.write('\x1b[44mAB\x1b[K')
  let line = emulator.getScreenLines()[0]
  assert.equal(line.text, 'AB  ')
  assert.equal(line.runs[0].style.bg, 4)
  assert.equal(line.runs.every((run) => run.style.bg === 4), true)

  emulator.write('\x1b[0m\r\n\x1b[2;4H\x1b[41mX\x1b[2D\x1b[1K')
  line = emulator.getScreenLines()[1]
  assert.equal(line.text, '   X')
  assert.equal(line.runs[0].style.bg, 1)
  assert.equal(line.runs[0].text, '   X')

  // ED 2 e operacoes de caractere (X/P/@) tambem usam o fundo atual.
  emulator.write('\x1b[2J')
  const screen = emulator.getScreenLines()
  assert.equal(screen.every((row) => row.runs.every((run) => run.style.bg === 1)), true)

  const chars = createTerminalEmulator({ cols: 5, rows: 1 })
  chars.write('\x1b[42mabcde\x1b[2;1H\x1b[X')
  assert.equal(chars.getScreenLines()[0].text, ' bcde')
  assert.equal(chars.getScreenLines()[0].runs[0].style.bg, 2)
  // P/@ preenchem as células afetadas com espaço de fundo 2.
  chars.write('\x1b[3G\x1b[P')
  assert.equal(chars.getScreenLines()[0].text, ' b de')
  assert.equal(chars.getScreenLines()[0].runs.every((run) => run.style.bg === 2), true)
  chars.write('\x1b[2G\x1b[@')
  assert.equal(chars.getScreenLines()[0].text, '  b d')
  assert.equal(chars.getScreenLines()[0].runs.every((run) => run.style.bg === 2), true)

  // Sem fundo ativo, apagar volta a celula padrao (sem estilo).
  chars.write('\x1b[0m\x1b[2J')
  assert.equal(chars.getScreenLines()[0].runs.every((run) => run.style.bg === null), true)
})
