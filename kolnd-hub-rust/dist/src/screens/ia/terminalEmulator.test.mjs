// Testes de lógica pura do emulador de terminal VT/ANSI (Task 23).

import test from "node:test";
import assert from "node:assert/strict";

import {
  ANSI_16_COLORS,
  DEFAULT_STYLE,
  DEFAULT_STYLE_KEY,
  ansi256ToCss,
  applySgr,
  colorToCss,
  createDefaultModes,
  createTerminalEmulator,
  encodeMouseSequence,
  styleKeyOf,
} from "./terminalEmulator.mjs";

test("escreve texto, trata CR/LF e mantém o cursor", () => {
  const terminal = createTerminalEmulator({ cols: 10, rows: 3 });
  terminal.write("ola\r\nmundo");
  assert.equal(terminal.getLineText(0), "ola       ");
  assert.equal(terminal.getLineText(1), "mundo     ");
  assert.deepEqual(terminal.getCursor(), {
    x: 5,
    y: 1,
    visible: true,
    cols: 10,
    rows: 3,
  });
});

test("quebra linha ao passar da última coluna e rola ao encher a tela", () => {
  const terminal = createTerminalEmulator({ cols: 4, rows: 2, scrollback: 5 });
  terminal.write("abcdefghi");
  assert.deepEqual(
    terminal
      .getScrollback()
      .concat(terminal.getPlainText().split("\n"))
      .map((line) => line.trimEnd()),
    ["abcd", "efgh", "i"],
  );
  assert.equal(terminal.getCursor().y, 1);
});

test("CSI de cursor, limpeza de tela e de linha funcionam", () => {
  const terminal = createTerminalEmulator({ cols: 10, rows: 4 });
  terminal.write("linha1\r\nlinha2\r\nlinha3");
  terminal.write("\x1b[2;3H*");
  assert.equal(terminal.getLineText(1).slice(0, 3), "li*");
  terminal.write("\x1b[1;1H\x1b[K");
  assert.equal(terminal.getLineText(0).trim(), "");
  terminal.write("\x1b[2J");
  assert.equal(terminal.getPlainText().trim(), "");
  terminal.write("\x1b[3;2Hx\x1b[1K");
  assert.equal(terminal.getLineText(2).slice(0, 3), "   ");
});

test("SGR aplica cores 16/256/truecolor e flags nos runs", () => {
  const terminal = createTerminalEmulator({ cols: 40, rows: 2 });
  terminal.write(
    "\x1b[1;31mvermelho\x1b[0m normal \x1b[38;5;196mfundo? \x1b[48;2;1;2;3mfim",
  );
  const [line] = terminal.getScreenLines();
  const redRun = line.runs.find((run) => run.text.startsWith("vermelho"));
  assert.ok(redRun);
  assert.equal(redRun.style.fg, 1);
  assert.equal(redRun.style.bold, true);
  const normalRun = line.runs.find((run) => run.text.includes("normal"));
  assert.ok(normalRun);
  assert.equal(normalRun.style.bold, false);
  assert.equal(normalRun.style.fg, null);
  const paletteRun = line.runs.find((run) => run.text.includes("fundo?"));
  assert.ok(paletteRun);
  assert.equal(paletteRun.style.fg, 196);
  const trueRun = line.runs.find((run) => run.text.includes("fim"));
  assert.ok(trueRun);
  assert.equal(trueRun.style.bg, "#010203");
});

test("applySgr/colorToCss/ansi256ToCss cobrem a paleta xterm", () => {
  assert.deepEqual(applySgr(DEFAULT_STYLE, [0]), DEFAULT_STYLE);
  assert.deepEqual(applySgr(DEFAULT_STYLE, [1, 2, 3, 4, 7]), {
    fg: null,
    bg: null,
    bold: true,
    dim: true,
    italic: true,
    underline: true,
    inverse: true,
  });
  const reset = applySgr(applySgr(DEFAULT_STYLE, [1, 31, 44]), [22, 39, 49]);
  assert.equal(reset.bold, false);
  assert.equal(reset.fg, null);
  assert.equal(reset.bg, null);
  assert.equal(applySgr(DEFAULT_STYLE, [97]).fg, 15);
  assert.equal(applySgr(DEFAULT_STYLE, [107]).bg, 15);
  assert.equal(applySgr(DEFAULT_STYLE, [38, 2, 10, 20, 30]).fg, "#0a141e");
  assert.equal(applySgr(DEFAULT_STYLE, [48, 5, 0]).bg, 0);
  assert.equal(ansi256ToCss(0), ANSI_16_COLORS[0]);
  assert.equal(ansi256ToCss(15), ANSI_16_COLORS[15]);
  assert.equal(ansi256ToCss(16), "#000000");
  assert.equal(ansi256ToCss(196), "#ff0000");
  assert.equal(ansi256ToCss(231), "#ffffff");
  assert.equal(ansi256ToCss(232), "#080808");
  assert.equal(ansi256ToCss(255), "#eeeeee");
  assert.equal(ansi256ToCss(256), null);
  assert.equal(colorToCss(1), "#cd0000");
  assert.equal(colorToCss("#AABBCC"), "#aabbcc");
  assert.equal(colorToCss("red"), null);
  assert.equal(colorToCss(null), null);
  assert.equal(styleKeyOf(null), DEFAULT_STYLE_KEY);
});

test("tela alternativa preserva a tela principal ao sair", () => {
  const terminal = createTerminalEmulator({ cols: 10, rows: 2 });
  terminal.write("main");
  terminal.write("\x1b[?1049h");
  assert.equal(terminal.getPlainText().trim(), "");
  terminal.write("\x1b[?25lalt");
  assert.equal(terminal.getPlainText().trim(), "alt");
  assert.equal(terminal.getCursor().visible, false);
  terminal.write("\x1b[?1049l");
  assert.equal(terminal.getPlainText().trim(), "main");
  assert.equal(terminal.getCursor().visible, false);
  terminal.write("\x1b[?25h");
  assert.equal(terminal.getCursor().visible, true);
});

test("resize trunca, expande e limita o cursor", () => {
  const terminal = createTerminalEmulator({ cols: 10, rows: 2 });
  terminal.write("1234567890\r\nabcdef");
  terminal.write("\x1b[10G");
  const size = terminal.resize(4, 3);
  assert.deepEqual(size, { cols: 4, rows: 3 });
  assert.equal(terminal.getLineText(0), "1234");
  assert.equal(terminal.getLineText(1), "abcd");
  assert.equal(terminal.getLineText(2), "    ");
  const cursor = terminal.getCursor();
  assert.equal(cursor.x, 3);
  assert.equal(cursor.y, 1);
  terminal.resize(6, 2);
  assert.equal(terminal.getLineText(0), "1234  ");
  assert.equal(terminal.getLineText(1), "abcd  ");
});

test("OSC, escape de charset e sequências inválidas não corrompem o texto", () => {
  const terminal = createTerminalEmulator({ cols: 20, rows: 2 });
  terminal.write("\x1b]0;título\x07ok \x1b(Bbom \x1b[?1;2c\x1b[1;8H!");
  assert.equal(terminal.getLineText(0).trim(), "ok bom !");
});

test("caracteres UTF-16 (emoji) e tabulação avançam a coluna", () => {
  const terminal = createTerminalEmulator({ cols: 20, rows: 2 });
  terminal.write("\tA🚀B");
  assert.equal(terminal.getLineText(0).trimEnd(), "        A🚀B");
  assert.equal(terminal.getCursor().x, 11);
});

test("reset limpa tela, estilo e tela alternativa", () => {
  const terminal = createTerminalEmulator({ cols: 6, rows: 2 });
  terminal.write("\x1b[31mcor\x1b[?1049h\x1b[1malt\x1bc");
  assert.equal(terminal.getPlainText().trim(), "");
  const [line] = terminal.getScreenLines();
  assert.equal(line.runs[0].style.fg, null);
  assert.equal(line.runs[0].style.bold, false);
  assert.equal(terminal.getSize().cols, 6);
});

test("modos de mouse/colagem/foco: CSI ? h/l e reset", () => {
  const terminal = createTerminalEmulator({ cols: 10, rows: 3 });
  assert.deepEqual(terminal.getModes(), createDefaultModes());
  terminal.write(
    "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[?1004h",
  );
  assert.deepEqual(terminal.getModes(), {
    mouseX10: false,
    mouseNormal: true,
    mouseButton: true,
    mouseAny: true,
    mouseSgr: true,
    bracketedPaste: true,
    focusReporting: true,
  });
  assert.equal(terminal.focusReport(true), "\x1b[I");
  assert.equal(terminal.focusReport(false), "\x1b[O");
  terminal.write(
    "\x1b[?1004l\x1b[?2004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l",
  );
  assert.deepEqual(terminal.getModes(), createDefaultModes());
  assert.equal(terminal.focusReport(true), null);
  // Vários modos no mesmo CSI e reset (`ESC c`) também limpam os modos.
  terminal.write("\x1b[?1000;1006h\x1b[?1004h");
  assert.equal(terminal.getModes().mouseNormal, true);
  assert.equal(terminal.getModes().mouseSgr, true);
  assert.equal(terminal.getModes().focusReporting, true);
  terminal.write("\x1bc");
  assert.deepEqual(terminal.getModes(), createDefaultModes());
  assert.equal(terminal.focusReport(false), null);
});

test("encodeMouseSequence cobre SGR, legado X10 e filtros de modo", () => {
  const off = createDefaultModes();
  assert.equal(encodeMouseSequence(off, { type: "press", col: 1, row: 1 }), null);
  assert.equal(encodeMouseSequence(null, { type: "press", col: 1, row: 1 }), null);
  const sgr = {
    ...off,
    mouseNormal: true,
    mouseButton: true,
    mouseAny: true,
    mouseSgr: true,
  };
  assert.equal(
    encodeMouseSequence(sgr, { type: "press", button: 0, col: 3, row: 2 }),
    "\x1b[<0;3;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, {
      type: "press",
      button: 2,
      col: 3,
      row: 2,
      shift: true,
      ctrl: true,
    }),
    "\x1b[<22;3;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "release", button: 1, col: 4, row: 5 }),
    "\x1b[<1;4;5m",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "move", button: 0, col: 4, row: 2 }),
    "\x1b[<32;4;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "move", col: 5, row: 3, alt: true }),
    "\x1b[<43;5;3M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "wheel", wheel: "up", col: 3, row: 2 }),
    "\x1b[<64;3;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "wheel", wheel: "down", col: 3, row: 2 }),
    "\x1b[<65;3;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "wheel", wheel: "left", col: 3, row: 2 }),
    "\x1b[<66;3;2M",
  );
  assert.equal(
    encodeMouseSequence(sgr, { type: "wheel", wheel: "right", col: 3, row: 2 }),
    "\x1b[<67;3;2M",
  );
  // 1002 sem 1003: movimento só é reportado com botão pressionado.
  const drag = { ...off, mouseNormal: true, mouseButton: true, mouseSgr: true };
  assert.equal(encodeMouseSequence(drag, { type: "move", col: 2, row: 2 }), null);
  assert.equal(
    encodeMouseSequence(drag, { type: "move", button: 1, col: 2, row: 2 }),
    "\x1b[<33;2;2M",
  );
  // Legado X10: press/release (botão 3), roda e coordenadas limitadas a 223.
  const legacy = { ...off, mouseNormal: true };
  assert.equal(
    encodeMouseSequence(legacy, { type: "press", button: 0, col: 1, row: 1 }),
    "\x1b[M \x21\x21",
  );
  assert.equal(
    encodeMouseSequence(legacy, { type: "release", button: 0, col: 1, row: 1 }),
    "\x1b[M#\x21\x21",
  );
  assert.equal(
    encodeMouseSequence(legacy, {
      type: "wheel",
      wheel: "down",
      col: 223,
      row: 300,
    }),
    `\x1b[M${String.fromCharCode(97)}${String.fromCharCode(255)}${String.fromCharCode(255)}`,
  );
  // X10 sozinho (modo 9) não reporta soltar, roda nem movimento.
  const x10 = { ...off, mouseX10: true };
  assert.equal(encodeMouseSequence(x10, { type: "release", col: 1, row: 1 }), null);
  assert.equal(encodeMouseSequence(x10, { type: "wheel", wheel: "up", col: 1, row: 1 }), null);
  assert.equal(encodeMouseSequence(x10, { type: "move", col: 1, row: 1 }), null);
  assert.equal(
    encodeMouseSequence(x10, { type: "press", button: 0, col: 1, row: 1 }),
    "\x1b[M \x21\x21",
  );
  // Evento desconhecido/null não gera sequência.
  assert.equal(encodeMouseSequence(sgr, { type: "click", col: 1, row: 1 }), null);
  assert.equal(encodeMouseSequence(sgr, null), null);
});
