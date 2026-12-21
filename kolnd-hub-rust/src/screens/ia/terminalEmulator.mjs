// Emulador de terminal VT/ANSI mínimo em vanilla ESM (Task 23).
//
// O backend Rust mantém o PTY real (ConPTY) e entrega a saída em chunks UTF-8
// com sequências de escape. Este módulo interpreta o subconjunto necessário
// para a TUI da OpenCode e do PowerShell: controle de cursor, limpeza de tela,
// cores SGR (16/256/truecolor), tela alternativa e rolagem.
//
// Sem dependências e sem DOM: é lógica pura testável em `node --test`.

export const DEFAULT_TERMINAL_COLS = 120;
export const DEFAULT_TERMINAL_ROWS = 30;

export const DEFAULT_STYLE = Object.freeze({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
});

export const DEFAULT_STYLE_KEY = "null|null|0|0|0|0|0";

/** Tabela padrão xterm para as 16 cores ANSI básicas. */
export const ANSI_16_COLORS = Object.freeze([
  "#000000",
  "#cd0000",
  "#00cd00",
  "#cdcd00",
  "#0000ee",
  "#cd00cd",
  "#00cdcd",
  "#e5e5e5",
  "#7f7f7f",
  "#ff0000",
  "#00ff00",
  "#ffff00",
  "#5c5cff",
  "#ff00ff",
  "#00ffff",
  "#ffffff",
]);

const CUBE_STEPS = Object.freeze([0, 95, 135, 175, 215, 255]);

/** Converte um índice 0–255 da paleta xterm em cor CSS hexadecimal. */
export function ansi256ToCss(index) {
  if (!Number.isInteger(index) || index < 0 || index > 255) return null;
  if (index < 16) return ANSI_16_COLORS[index];
  if (index < 232) {
    const value = index - 16;
    const red = CUBE_STEPS[Math.floor(value / 36)];
    const green = CUBE_STEPS[Math.floor((value % 36) / 6)];
    const blue = CUBE_STEPS[value % 6];
    return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  }
  const level = 8 + (index - 232) * 10;
  const hex = level.toString(16).padStart(2, "0");
  return `#${hex}${hex}${hex}`;
}

/** Resolve o valor de cor armazenado no estilo (`number` ou `#rrggbb`). */
export function colorToCss(value) {
  if (typeof value === "number") return ansi256ToCss(value);
  if (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value))
    return value.toLowerCase();
  return null;
}

function clampInteger(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Chave estável de um estilo (usada para agrupar runs iguais). */
export function styleKeyOf(style) {
  if (!style) return DEFAULT_STYLE_KEY;
  const flags = [
    style.bold ? 1 : 0,
    style.dim ? 1 : 0,
    style.italic ? 1 : 0,
    style.underline ? 1 : 0,
    style.inverse ? 1 : 0,
  ].join("|");
  return `${style.fg ?? "null"}|${style.bg ?? "null"}|${flags}`;
}

/** Modos privados (`CSI ? ... h/l`) relevantes para mouse, colagem e foco. */
export function createDefaultModes() {
  return {
    mouseX10: false,
    mouseNormal: false,
    mouseButton: false,
    mouseAny: false,
    mouseSgr: false,
    bracketedPaste: false,
    focusReporting: false,
  };
}

const MOUSE_SHIFT = 4;
const MOUSE_ALT = 8;
const MOUSE_CTRL = 16;

function mouseButtonNumber(button) {
  if (button === 1) return 1;
  if (button === 2) return 2;
  return 0;
}

/**
 * Codifica um evento de mouse conforme os modos ativos do terminal.
 *
 * `modes` usa os campos de `createDefaultModes()`; `event` aceita
 * `{ type: "press" | "release" | "move" | "wheel", button?, wheel?, col, row,
 * shift?, alt?, ctrl? }` com `col`/`row` em base 1. Devolve a sequência ou
 * `null` quando o modo ativo não pede esse evento (ex.: movimento sem botão
 * quando só o modo 1002 está ligado). SGR (1006) é o formato usado pela TUI
 * da OpenCode; sem ele, cai na codificação legada X10.
 */
export function encodeMouseSequence(modes, event) {
  if (!modes || !event) return null;
  const tracking =
    modes.mouseX10 === true ||
    modes.mouseNormal === true ||
    modes.mouseButton === true ||
    modes.mouseAny === true;
  if (!tracking) return null;
  const onlyX10 =
    modes.mouseX10 === true &&
    modes.mouseNormal !== true &&
    modes.mouseButton !== true &&
    modes.mouseAny !== true;
  const mods =
    (event.shift === true ? MOUSE_SHIFT : 0) +
    (event.alt === true ? MOUSE_ALT : 0) +
    (event.ctrl === true ? MOUSE_CTRL : 0);
  const col = clampInteger(Number(event.col), 1, 9999, 1);
  const row = clampInteger(Number(event.row), 1, 9999, 1);
  const type = event.type;
  let code = null;
  let release = false;
  if (type === "wheel") {
    if (onlyX10) return null;
    code =
      event.wheel === "down"
        ? 65
        : event.wheel === "left"
          ? 66
          : event.wheel === "right"
            ? 67
            : 64;
  } else if (type === "press") {
    code = mouseButtonNumber(event.button);
  } else if (type === "release") {
    if (onlyX10) return null;
    code = mouseButtonNumber(event.button);
    release = true;
  } else if (type === "move") {
    const hasButton =
      event.button === 0 || event.button === 1 || event.button === 2;
    if (hasButton) {
      if (modes.mouseButton !== true && modes.mouseAny !== true) return null;
      code = 32 + mouseButtonNumber(event.button);
    } else {
      if (modes.mouseAny !== true) return null;
      code = 35;
    }
  } else {
    return null;
  }
  if (modes.mouseSgr === true) {
    return `\x1b[<${code + mods};${col};${row}${release ? "m" : "M"}`;
  }
  // Codificação legada X10: coordenadas em 1 byte (máx. 223) e release = 3.
  const legacyCode = release ? 3 + mods : code + mods;
  const legacyCol = Math.min(223, col);
  const legacyRow = Math.min(223, row);
  return `\x1b[M${String.fromCharCode(32 + Math.min(255, legacyCode))}${String.fromCharCode(32 + legacyCol)}${String.fromCharCode(32 + legacyRow)}`;
}

/** Aplica parâmetros SGR (`ESC [ ... m`) a um estilo, devolvendo um novo objeto. */
export function applySgr(style, params) {
  const next = { ...(style ?? DEFAULT_STYLE) };
  const values = Array.isArray(params) && params.length > 0 ? params : [0];
  for (let index = 0; index < values.length; index += 1) {
    const code = values[index];
    if (code === 0) {
      Object.assign(next, DEFAULT_STYLE);
      continue;
    }
    if (code === 1) {
      next.bold = true;
      continue;
    }
    if (code === 2) {
      next.dim = true;
      continue;
    }
    if (code === 3) {
      next.italic = true;
      continue;
    }
    if (code === 4) {
      next.underline = true;
      continue;
    }
    if (code === 7) {
      next.inverse = true;
      continue;
    }
    if (code === 22) {
      next.bold = false;
      next.dim = false;
      continue;
    }
    if (code === 23) {
      next.italic = false;
      continue;
    }
    if (code === 24) {
      next.underline = false;
      continue;
    }
    if (code === 27) {
      next.inverse = false;
      continue;
    }
    if (code >= 30 && code <= 37) {
      next.fg = code - 30;
      continue;
    }
    if (code === 39) {
      next.fg = null;
      continue;
    }
    if (code >= 40 && code <= 47) {
      next.bg = code - 40;
      continue;
    }
    if (code === 49) {
      next.bg = null;
      continue;
    }
    if (code >= 90 && code <= 97) {
      next.fg = code - 90 + 8;
      continue;
    }
    if (code >= 100 && code <= 107) {
      next.bg = code - 100 + 8;
      continue;
    }
    if (code === 38 || code === 48) {
      const target = code === 38 ? "fg" : "bg";
      const mode = values[index + 1];
      if (mode === 5) {
        const paletteIndex = values[index + 2];
        if (
          Number.isInteger(paletteIndex) &&
          paletteIndex >= 0 &&
          paletteIndex <= 255
        ) {
          next[target] = paletteIndex;
        }
        index += 2;
      } else if (mode === 2) {
        const red = values[index + 2];
        const green = values[index + 3];
        const blue = values[index + 4];
        if (
          [red, green, blue].every(
            (part) => Number.isInteger(part) && part >= 0 && part <= 255,
          )
        ) {
          next[target] =
            `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
        }
        index += 4;
      }
    }
  }
  return next;
}

function blankCell() {
  return { ch: " ", style: DEFAULT_STYLE, key: DEFAULT_STYLE_KEY };
}

const EMPTY_CELL = Object.freeze(blankCell());

// `BCE` (background color erase, padrão do xterm): apagar células com uma
// cor de fundo ativa pinta os espaços apagados com esse fundo — a TUI da
// OpenCode depende disso para não deixar "buracos" no fundo dos painéis.
function styledBlankCell(style) {
  if (!style || style.bg === null || style.bg === undefined) return EMPTY_CELL;
  const eraseStyle = { ...DEFAULT_STYLE, bg: style.bg };
  return { ch: " ", style: eraseStyle, key: styleKeyOf(eraseStyle) };
}

function createBuffer(cols, rows) {
  return {
    cols,
    rows,
    lines: Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => EMPTY_CELL),
    ),
    cursorX: 0,
    cursorY: 0,
    savedX: 0,
    savedY: 0,
  };
}

function blankLine(cols) {
  return Array.from({ length: cols }, () => EMPTY_CELL);
}

/**
 * Cria um emulador de terminal.
 *
 * @param {{ cols?: number, rows?: number, scrollback?: number }} [options]
 */
export function createTerminalEmulator(options = {}) {
  const initialCols = clampInteger(
    options.cols,
    2,
    1000,
    DEFAULT_TERMINAL_COLS,
  );
  const initialRows = clampInteger(
    options.rows,
    1,
    1000,
    DEFAULT_TERMINAL_ROWS,
  );
  const scrollbackLimit = clampInteger(options.scrollback, 0, 10000, 0);

  const state = {
    cols: initialCols,
    rows: initialRows,
    main: createBuffer(initialCols, initialRows),
    alt: null,
    buffer: null,
    cursorVisible: true,
    style: DEFAULT_STYLE,
    styleKey: DEFAULT_STYLE_KEY,
    parser: "normal",
    csiBuffer: "",
    scrollback: [],
    disposed: false,
    modes: createDefaultModes(),
  };
  state.buffer = state.main;

  function activeBuffer() {
    return state.buffer ?? state.main;
  }

  function clearLine(line, cell = EMPTY_CELL) {
    for (let x = 0; x < line.length; x += 1) line[x] = cell;
  }

  function resetBuffer(buffer) {
    buffer.lines = Array.from({ length: buffer.rows }, () =>
      blankLine(buffer.cols),
    );
    buffer.cursorX = 0;
    buffer.cursorY = 0;
    buffer.savedX = 0;
    buffer.savedY = 0;
  }

  function pushScrollback(line) {
    if (scrollbackLimit <= 0) return;
    state.scrollback.push(line.slice());
    if (state.scrollback.length > scrollbackLimit) state.scrollback.shift();
  }

  function scrollUp(count) {
    const buffer = activeBuffer();
    const amount = Math.max(1, Math.min(buffer.rows, Math.trunc(count) || 1));
    for (let index = 0; index < amount; index += 1) {
      const removed = buffer.lines.shift();
      if (removed && state.alt === null) pushScrollback(removed);
      buffer.lines.push(blankLine(buffer.cols));
    }
  }

  function scrollDown(count) {
    const buffer = activeBuffer();
    const amount = Math.max(1, Math.min(buffer.rows, Math.trunc(count) || 1));
    for (let index = 0; index < amount; index += 1) {
      buffer.lines.pop();
      buffer.lines.unshift(blankLine(buffer.cols));
    }
  }

  function lineFeed() {
    const buffer = activeBuffer();
    if (buffer.cursorY + 1 < buffer.rows) {
      buffer.cursorY += 1;
    } else {
      scrollUp(1);
    }
  }

  function reverseIndex() {
    const buffer = activeBuffer();
    if (buffer.cursorY > 0) buffer.cursorY -= 1;
    else scrollDown(1);
  }

  function putChar(char) {
    const buffer = activeBuffer();
    if (buffer.cols <= 0 || buffer.rows <= 0) return;
    if (buffer.cursorX >= buffer.cols) {
      buffer.cursorX = 0;
      lineFeed();
    }
    if (buffer.cursorY >= buffer.rows) buffer.cursorY = buffer.rows - 1;
    buffer.lines[buffer.cursorY][buffer.cursorX] = {
      ch: char,
      style: state.style,
      key: state.styleKey,
    };
    // `cursorX === cols` significa quebra pendente: o próximo caractere
    // desce de linha antes de ser escrito (wrap do VT).
    buffer.cursorX += 1;
  }

  function updateStyle(nextStyle) {
    state.style = nextStyle;
    state.styleKey = styleKeyOf(nextStyle);
  }

  function eraseInDisplay(mode) {
    const buffer = activeBuffer();
    const eraseCell = styledBlankCell(state.style);
    if (mode === 0) {
      for (
        let x = Math.min(buffer.cursorX, buffer.cols - 1);
        x < buffer.cols;
        x += 1
      ) {
        if (x >= 0) buffer.lines[buffer.cursorY][x] = eraseCell;
      }
      for (let y = buffer.cursorY + 1; y < buffer.rows; y += 1)
        clearLine(buffer.lines[y], eraseCell);
    } else if (mode === 1) {
      for (let y = 0; y < buffer.cursorY; y += 1)
        clearLine(buffer.lines[y], eraseCell);
      for (let x = 0; x <= Math.min(buffer.cursorX, buffer.cols - 1); x += 1) {
        buffer.lines[buffer.cursorY][x] = eraseCell;
      }
    } else if (mode === 2 || mode === 3) {
      for (const line of buffer.lines) clearLine(line, eraseCell);
      if (mode === 3) state.scrollback.length = 0;
    }
  }

  function eraseInLine(mode) {
    const buffer = activeBuffer();
    const line = buffer.lines[buffer.cursorY];
    if (!line) return;
    const eraseCell = styledBlankCell(state.style);
    if (mode === 0) {
      for (let x = Math.max(0, buffer.cursorX); x < buffer.cols; x += 1)
        line[x] = eraseCell;
    } else if (mode === 1) {
      for (let x = 0; x <= Math.min(buffer.cursorX, buffer.cols - 1); x += 1)
        line[x] = eraseCell;
    } else if (mode === 2) {
      clearLine(line, eraseCell);
    }
  }

  function enterAltScreen() {
    if (state.alt) return;
    state.alt = createBuffer(state.cols, state.rows);
    state.buffer = state.alt;
  }

  function leaveAltScreen() {
    state.alt = null;
    state.buffer = state.main;
  }

  function executeCsi(raw, final) {
    const buffer = activeBuffer();
    let paramsText = raw;
    let privateMode = "";
    if (paramsText && "?>=!".includes(paramsText[0])) {
      privateMode = paramsText[0];
      paramsText = paramsText.slice(1);
    }
    // Divide em parâmetros; `:` vira `;` para aceitar truecolor no formato CSI.
    const parts = paramsText
      .replace(/:/g, ";")
      .split(";")
      .map((part) => {
        if (part === "") return 0;
        const parsed = Number.parseInt(part, 10);
        return Number.isFinite(parsed) ? parsed : 0;
      });
    const first = parts[0] ?? 0;

    if (privateMode === "?") {
      if (final === "h" || final === "l") {
        const set = final === "h";
        for (const mode of parts) {
          if (mode === 25) state.cursorVisible = set;
          else if (mode === 9) state.modes.mouseX10 = set;
          else if (mode === 1000) state.modes.mouseNormal = set;
          else if (mode === 1002) state.modes.mouseButton = set;
          else if (mode === 1003) state.modes.mouseAny = set;
          else if (mode === 1004) state.modes.focusReporting = set;
          else if (mode === 1006) state.modes.mouseSgr = set;
          else if (mode === 2004) state.modes.bracketedPaste = set;
          else if (mode === 1049) {
            if (set) enterAltScreen();
            else leaveAltScreen();
          } else if (mode === 1047) {
            if (set) enterAltScreen();
            else leaveAltScreen();
          } else if (mode === 1048) {
            if (set) {
              buffer.savedX = buffer.cursorX;
              buffer.savedY = buffer.cursorY;
            } else {
              buffer.cursorX = buffer.savedX;
              buffer.cursorY = buffer.savedY;
            }
          }
        }
      }
      return;
    }

    switch (final) {
      case "A":
        buffer.cursorY = Math.max(0, buffer.cursorY - (first || 1));
        break;
      case "B":
        buffer.cursorY = Math.min(
          buffer.rows - 1,
          buffer.cursorY + (first || 1),
        );
        break;
      case "C":
        buffer.cursorX = Math.min(
          buffer.cols - 1,
          buffer.cursorX + (first || 1),
        );
        break;
      case "D":
        buffer.cursorX = Math.max(0, buffer.cursorX - (first || 1));
        break;
      case "E":
        buffer.cursorY = Math.min(
          buffer.rows - 1,
          buffer.cursorY + (first || 1),
        );
        buffer.cursorX = 0;
        break;
      case "F":
        buffer.cursorY = Math.max(0, buffer.cursorY - (first || 1));
        buffer.cursorX = 0;
        break;
      case "G":
        buffer.cursorX = clampInteger((first || 1) - 1, 0, buffer.cols - 1, 0);
        break;
      case "d":
        buffer.cursorY = clampInteger((first || 1) - 1, 0, buffer.rows - 1, 0);
        break;
      case "H":
      case "f": {
        const row = (parts[0] || 1) - 1;
        const col = (parts[1] || 1) - 1;
        buffer.cursorY = clampInteger(row, 0, buffer.rows - 1, 0);
        buffer.cursorX = clampInteger(col, 0, buffer.cols - 1, 0);
        break;
      }
      case "J":
        eraseInDisplay(first);
        break;
      case "K":
        eraseInLine(first);
        break;
      case "m":
        updateStyle(applySgr(state.style, parts.length > 0 ? parts : [0]));
        break;
      case "s":
        buffer.savedX = buffer.cursorX;
        buffer.savedY = buffer.cursorY;
        break;
      case "u":
        buffer.cursorX = clampInteger(buffer.savedX, 0, buffer.cols - 1, 0);
        buffer.cursorY = clampInteger(buffer.savedY, 0, buffer.rows - 1, 0);
        break;
      case "S":
        scrollUp(first || 1);
        break;
      case "T":
        scrollDown(first || 1);
        break;
      case "L": {
        const count = Math.min(first || 1, buffer.rows - buffer.cursorY);
        for (let index = 0; index < count; index += 1) {
          buffer.lines.splice(buffer.cursorY, 0, blankLine(buffer.cols));
          buffer.lines.pop();
        }
        break;
      }
      case "M": {
        const count = Math.min(first || 1, buffer.rows - buffer.cursorY);
        for (let index = 0; index < count; index += 1) {
          buffer.lines.splice(buffer.cursorY, 1);
          buffer.lines.push(blankLine(buffer.cols));
        }
        break;
      }
      case "P": {
        const line = buffer.lines[buffer.cursorY];
        const count = Math.min(first || 1, buffer.cols - buffer.cursorX);
        const eraseCell = styledBlankCell(state.style);
        line.splice(
          buffer.cursorX,
          count,
          ...Array.from({ length: count }, () => eraseCell),
        );
        break;
      }
      case "@": {
        const line = buffer.lines[buffer.cursorY];
        const count = Math.min(first || 1, buffer.cols - buffer.cursorX);
        const eraseCell = styledBlankCell(state.style);
        line.splice(
          buffer.cursorX,
          0,
          ...Array.from({ length: count }, () => eraseCell),
        );
        line.length = buffer.cols;
        break;
      }
      case "X": {
        const line = buffer.lines[buffer.cursorY];
        const count = Math.min(first || 1, buffer.cols - buffer.cursorX);
        const eraseCell = styledBlankCell(state.style);
        for (let index = 0; index < count; index += 1) {
          line[buffer.cursorX + index] = eraseCell;
        }
        break;
      }
      default:
        break;
    }
  }

  function handleEscape(char) {
    if (char === "[") {
      state.parser = "csi";
      state.csiBuffer = "";
    } else if (char === "]") {
      state.parser = "osc";
    } else if (char === "7") {
      const buffer = activeBuffer();
      buffer.savedX = buffer.cursorX;
      buffer.savedY = buffer.cursorY;
      state.parser = "normal";
    } else if (char === "8") {
      const buffer = activeBuffer();
      buffer.cursorX = clampInteger(buffer.savedX, 0, buffer.cols - 1, 0);
      buffer.cursorY = clampInteger(buffer.savedY, 0, buffer.rows - 1, 0);
      state.parser = "normal";
    } else if (char === "D") {
      lineFeed();
      state.parser = "normal";
    } else if (char === "E") {
      lineFeed();
      activeBuffer().cursorX = 0;
      state.parser = "normal";
    } else if (char === "M") {
      reverseIndex();
      state.parser = "normal";
    } else if (char === "c") {
      reset();
    } else if (char === "(" || char === ")" || char === "*" || char === "+") {
      state.parser = "esc_skip";
    } else if (char === "P" || char === "^" || char === "_") {
      state.parser = "osc";
    } else {
      state.parser = "normal";
    }
  }

  function write(data) {
    if (state.disposed || typeof data !== "string" || data.length === 0) return;
    for (let index = 0; index < data.length; index += 1) {
      const char = data[index];
      if (state.parser === "normal") {
        if (char === "\x1b") {
          state.parser = "esc";
          continue;
        }
        if (char === "\r") {
          activeBuffer().cursorX = 0;
          continue;
        }
        if (char === "\n") {
          lineFeed();
          continue;
        }
        if (char === "\b") {
          const buffer = activeBuffer();
          buffer.cursorX = Math.max(0, buffer.cursorX - 1);
          continue;
        }
        if (char === "\t") {
          const buffer = activeBuffer();
          const next = Math.min(
            buffer.cols - 1,
            (Math.floor(buffer.cursorX / 8) + 1) * 8,
          );
          buffer.cursorX = next;
          continue;
        }
        if (char === "\x07" || char === "\x0b" || char === "\x0c") continue;
        const code = char.charCodeAt(0);
        if (code < 0x20 || code === 0x7f) continue;
        if (code >= 0xd800 && code <= 0xdbff && index + 1 < data.length) {
          const nextCode = data.charCodeAt(index + 1);
          if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
            index += 1;
            putChar(char + data[index]);
            continue;
          }
        }
        putChar(char);
      } else if (state.parser === "esc") {
        handleEscape(char);
      } else if (state.parser === "esc_skip") {
        state.parser = "normal";
      } else if (state.parser === "csi") {
        const code = char.charCodeAt(0);
        if (code >= 0x40 && code <= 0x7e) {
          executeCsi(state.csiBuffer, char);
          state.parser = "normal";
          state.csiBuffer = "";
        } else if (state.csiBuffer.length < 256) {
          state.csiBuffer += char;
        } else {
          state.parser = "normal";
          state.csiBuffer = "";
        }
      } else if (state.parser === "osc") {
        if (char === "\x07") state.parser = "normal";
        else if (char === "\x1b") state.parser = "osc_esc";
      } else if (state.parser === "osc_esc") {
        state.parser = char === "\\" ? "normal" : "osc";
      }
    }
  }

  function reset() {
    state.main = createBuffer(state.cols, state.rows);
    state.alt = null;
    state.buffer = state.main;
    state.cursorVisible = true;
    state.style = DEFAULT_STYLE;
    state.styleKey = DEFAULT_STYLE_KEY;
    state.parser = "normal";
    state.csiBuffer = "";
    state.scrollback.length = 0;
    state.modes = createDefaultModes();
  }

  function resize(cols, rows) {
    if (state.disposed) return getSize();
    const nextCols = clampInteger(cols, 2, 1000, state.cols);
    const nextRows = clampInteger(rows, 1, 1000, state.rows);
    if (nextCols === state.cols && nextRows === state.rows) return getSize();
    const buffers = [state.main].concat(state.alt ? [state.alt] : []);
    for (const buffer of buffers) {
      const nextLines = Array.from({ length: nextRows }, (_, y) => {
        const source = buffer.lines[y];
        if (!source) return blankLine(nextCols);
        if (source.length === nextCols) return source.slice();
        if (source.length > nextCols) return source.slice(0, nextCols);
        return source.concat(
          Array.from({ length: nextCols - source.length }, () => EMPTY_CELL),
        );
      });
      buffer.cols = nextCols;
      buffer.rows = nextRows;
      buffer.lines = nextLines;
      buffer.cursorX = clampInteger(buffer.cursorX, 0, nextCols - 1, 0);
      buffer.cursorY = clampInteger(buffer.cursorY, 0, nextRows - 1, 0);
      buffer.savedX = clampInteger(buffer.savedX, 0, nextCols - 1, 0);
      buffer.savedY = clampInteger(buffer.savedY, 0, nextRows - 1, 0);
    }
    state.cols = nextCols;
    state.rows = nextRows;
    return getSize();
  }

  function lineToRuns(line) {
    const runs = [];
    let current = null;
    for (const cell of line) {
      const ch = cell.ch.length > 0 ? cell.ch : " ";
      if (current && current.key === cell.key) {
        current.text += ch;
      } else {
        current = { text: ch, style: cell.style, key: cell.key };
        runs.push(current);
      }
    }
    return runs;
  }

  function getLineText(y) {
    const buffer = activeBuffer();
    const line = buffer.lines[y];
    if (!line) return "";
    return line.map((cell) => cell.ch).join("");
  }

  function getPlainText() {
    const buffer = activeBuffer();
    return buffer.lines
      .map((line) => line.map((cell) => cell.ch).join(""))
      .join("\n");
  }

  function getScreenLines() {
    const buffer = activeBuffer();
    return buffer.lines.map((line) => ({
      runs: lineToRuns(line),
      text: line.map((cell) => cell.ch).join(""),
    }));
  }

  function getCursor() {
    const buffer = activeBuffer();
    return {
      x: buffer.cursorX,
      y: buffer.cursorY,
      visible: state.cursorVisible,
      cols: buffer.cols,
      rows: buffer.rows,
    };
  }

  function getSize() {
    return { cols: state.cols, rows: state.rows };
  }

  function getScrollback() {
    return state.scrollback.map((line) => line.map((cell) => cell.ch).join(""));
  }

  function getModes() {
    return { ...state.modes };
  }

  /** Sequência de reporte de mouse para o evento, conforme os modos ativos. */
  function mouseReport(event) {
    return encodeMouseSequence(state.modes, event);
  }

  /** Sequência de foco (`CSI I`/`CSI O`) quando o modo 1004 está ativo. */
  function focusReport(focused) {
    if (!state.modes.focusReporting) return null;
    return focused === true ? "\x1b[I" : "\x1b[O";
  }

  function dispose() {
    state.disposed = true;
  }

  return {
    write,
    reset,
    resize,
    getSize,
    getCursor,
    getPlainText,
    getLineText,
    getScreenLines,
    getScrollback,
    getModes,
    mouseReport,
    focusReport,
    dispose,
  };
}
