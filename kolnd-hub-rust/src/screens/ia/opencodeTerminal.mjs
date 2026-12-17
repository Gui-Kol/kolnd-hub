// Terminal integrado OpenCode / Kolnd-IA (Task 23).
//
// Controlador vanilla ESM sem dependências para a sub-aba OpenCode: conversa
// com o backend Rust via IPC (`kolnd_ia_start/write/resize/stop/state_get`),
// recebe a saída do PTY em tempo real (`kolnd-ia:data`), mostra estados
// (`starting`/`ready`/`error`/`stopped`), redimensiona com `ResizePseudoConsole`
// e exibe o painel de logs internos (`kolnd-ia:log`).
//
// Nenhum conteúdo digitado é logado e nada sai da máquina. O emulador de tela
// é local (`terminalEmulator.mjs`, sem xterm.js nem npm/bundler), mantendo a
// decisão de zero dependências do frontend do monorepo.

import { createButton, setButtonDisabled } from "../../components/button.mjs";
import { createTerminalEmulator, colorToCss } from "./terminalEmulator.mjs";

export const OPENCODE_COMMANDS = Object.freeze({
  start: "kolnd_ia_start",
  write: "kolnd_ia_write",
  resize: "kolnd_ia_resize",
  stop: "kolnd_ia_stop",
  stateGet: "kolnd_ia_state_get",
});

export const OPENCODE_EVENTS = Object.freeze({
  data: "kolnd-ia:data",
  status: "kolnd-ia:status",
  exit: "kolnd-ia:exit",
  log: "kolnd-ia:log",
});

export const OPENCODE_STATUSES = Object.freeze([
  "starting",
  "ready",
  "error",
  "stopped",
]);
export const OPENCODE_DEFAULT_COLS = 120;
export const OPENCODE_DEFAULT_ROWS = 30;
export const OPENCODE_MIN_COLS = 20;
export const OPENCODE_MAX_COLS = 500;
export const OPENCODE_MIN_ROWS = 5;
export const OPENCODE_MAX_ROWS = 200;
export const OPENCODE_MAX_LOGS = 1000;
export const OPENCODE_MAX_RENDERED_LOGS = 200;
export const OPENCODE_INPUT_CHUNK_CHARS = 4096;

export const OPENCODE_TEXTS = Object.freeze({
  title: "OpenCode",
  subtitle: "Terminal integrado (PowerShell)",
  starting: "Iniciando terminal…",
  ready: "OpenCode pronta",
  error: "Erro no terminal",
  stopped: "Parado",
  start: "Iniciar",
  stop: "Parar",
  retry: "Tentar novamente",
  logsToggle: "Logs",
  logsTitle: "Logs em tempo real",
  copyLogs: "Copiar logs",
  clearLogs: "Limpar logs",
  emptyLogs: "Nenhum log ainda.",
  errorFallback: "Não foi possível iniciar o terminal OpenCode.",
  startError: "Não foi possível iniciar o terminal OpenCode.",
  stopError: "Não foi possível encerrar o terminal OpenCode.",
  resizeError: "Não foi possível redimensionar o terminal.",
  integrationMissing: "Integração com o aplicativo indisponível.",
  invalidResponse: "Resposta inválida do aplicativo.",
  invalidAction: "Não foi possível concluir a ação.",
  terminalLabel: "Terminal interativo OpenCode (PowerShell)",
  copiedLogs: "Logs copiados.",
  clearedLogs: "Logs limpos.",
  started: "Terminal iniciado.",
  stoppedAnnounce: "Terminal parado.",
  retrying: "Reiniciando terminal…",
  logsHidden: "Painel de logs oculto.",
  logsShown: "Painel de logs exibido.",
});

const TONE_BY_STATUS = Object.freeze({
  starting: "warning",
  ready: "success",
  error: "danger",
  stopped: "neutral",
});

const LOG_LEVEL_LABELS = Object.freeze({
  info: "INFO",
  warn: "AVISO",
  error: "ERRO",
});

const DEFAULT_FG = "#d8e0e8";
const DEFAULT_BG = "#05080c";
// Padding horizontal/vertical de `.kolnd-terminal` em `opencodeTerminal.css`
// (12px × 2 e 10px × 2): medimos a área útil para calcular colunas/linhas.
const TERMINAL_PADDING_X = 24;
const TERMINAL_PADDING_Y = 20;

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function cleanText(value, fallback = null, maxLength = 500) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.length > maxLength
    ? `${trimmed.slice(0, maxLength - 1)}…`
    : trimmed;
}

// ── Lógica pura (testada em `opencodeTerminal.test.mjs`) ──────────────────

export function normalizeTerminalStatusPayload(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.status !== "string" || !OPENCODE_STATUSES.includes(raw.status))
    return null;
  const message = cleanText(raw.message, null);
  const pid =
    isFiniteNumber(raw.pid) && raw.pid > 0 ? Math.trunc(raw.pid) : null;
  const opencodeAvailable =
    typeof raw.opencodeAvailable === "boolean" ? raw.opencodeAvailable : null;
  return { status: raw.status, message, pid, opencodeAvailable };
}

export function normalizeTerminalDataPayload(raw) {
  if (typeof raw === "string") return raw;
  if (isRecord(raw) && typeof raw.data === "string") return raw.data;
  return null;
}

export function normalizeTerminalLogEntry(raw) {
  if (!isRecord(raw)) return null;
  const message = cleanText(raw.message, null, 2000);
  if (!message) return null;
  const level =
    typeof raw.level === "string" && raw.level in LOG_LEVEL_LABELS
      ? raw.level
      : "info";
  const timestamp = cleanText(raw.timestamp, "", 64);
  return { timestamp, level, message };
}

export function normalizeTerminalSnapshot(raw) {
  if (!isRecord(raw)) return null;
  const status =
    typeof raw.status === "string" && OPENCODE_STATUSES.includes(raw.status)
      ? raw.status
      : "stopped";
  const cols =
    Number.isInteger(raw.cols) && raw.cols >= 2 && raw.cols <= 500
      ? raw.cols
      : OPENCODE_DEFAULT_COLS;
  const rows =
    Number.isInteger(raw.rows) && raw.rows >= 1 && raw.rows <= 200
      ? raw.rows
      : OPENCODE_DEFAULT_ROWS;
  const pid =
    isFiniteNumber(raw.pid) && raw.pid > 0 ? Math.trunc(raw.pid) : null;
  const opencodeAvailable =
    typeof raw.opencodeAvailable === "boolean" ? raw.opencodeAvailable : null;
  const message = cleanText(raw.message, null);
  const logs = Array.isArray(raw.logs)
    ? raw.logs
        .map(normalizeTerminalLogEntry)
        .filter(Boolean)
        .slice(-OPENCODE_MAX_LOGS)
    : [];
  const output = typeof raw.output === "string" ? raw.output : "";
  return { status, cols, rows, pid, opencodeAvailable, message, logs, output };
}

/** Extrai o `payload` de um evento Tauri 2 ou devolve o valor direto. */
export function extractEventPayload(event) {
  if (isRecord(event) && "payload" in event) return event.payload;
  return event;
}

/** Valida o envelope `IpcResponse` e devolve `data` ou lança `Error`. */
export function unwrapIpcData(
  response,
  fallback = OPENCODE_TEXTS.invalidAction,
) {
  if (!isRecord(response)) throw new Error(OPENCODE_TEXTS.invalidResponse);
  if (response.success !== true) {
    const message = cleanText(response.error?.message, fallback);
    throw new Error(message);
  }
  return response.data;
}

/** Estado visual/ações derivados do status atual do terminal. */
export function resolveTerminalView(raw) {
  const status =
    typeof raw === "string"
      ? OPENCODE_STATUSES.includes(raw)
        ? raw
        : "stopped"
      : isRecord(raw) &&
          typeof raw.status === "string" &&
          OPENCODE_STATUSES.includes(raw.status)
        ? raw.status
        : "stopped";
  const message = isRecord(raw) ? cleanText(raw.message, null) : null;
  const labels = {
    starting: OPENCODE_TEXTS.starting,
    ready: OPENCODE_TEXTS.ready,
    error: OPENCODE_TEXTS.error,
    stopped: OPENCODE_TEXTS.stopped,
  };
  return {
    statusId: status,
    label: labels[status],
    tone: TONE_BY_STATUS[status],
    canStart: status === "stopped" || status === "error",
    canStop: status !== "stopped",
    showStop: status !== "stopped",
    showRetry: status === "error",
    showBanner: status === "error",
    busy: status === "starting",
    message,
  };
}

/** Calcula colunas/linhas a partir do tamanho em pixels da área do terminal. */
export function fitTerminalDimensions(options = {}) {
  const {
    width,
    height,
    charWidth,
    lineHeight,
    minCols = OPENCODE_MIN_COLS,
    maxCols = OPENCODE_MAX_COLS,
    minRows = OPENCODE_MIN_ROWS,
    maxRows = OPENCODE_MAX_ROWS,
    fallbackCols = OPENCODE_DEFAULT_COLS,
    fallbackRows = OPENCODE_DEFAULT_ROWS,
  } = options;
  const fallbackColsClamped = Math.min(
    maxCols,
    Math.max(minCols, Math.trunc(fallbackCols)),
  );
  const fallbackRowsClamped = Math.min(
    maxRows,
    Math.max(minRows, Math.trunc(fallbackRows)),
  );
  if (
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    !isFiniteNumber(charWidth) ||
    !isFiniteNumber(lineHeight) ||
    width <= 0 ||
    height <= 0 ||
    charWidth <= 0 ||
    lineHeight <= 0
  ) {
    return { cols: fallbackColsClamped, rows: fallbackRowsClamped };
  }
  const rawCols = Math.floor(width / charWidth);
  const rawRows = Math.floor(height / lineHeight);
  return {
    cols: Math.min(maxCols, Math.max(minCols, rawCols)),
    rows: Math.min(maxRows, Math.max(minRows, rawRows)),
  };
}

/** Converte uma tecla de teclado em bytes de entrada do terminal. */
export function keyEventToInput(event) {
  if (!isRecord(event) || typeof event.key !== "string") return null;
  if (
    event.isComposing === true ||
    event.key === "Process" ||
    event.key === "Dead"
  )
    return null;
  const key = event.key;
  const ctrl = event.ctrlKey === true;
  const alt = event.altKey === true;
  const meta = event.metaKey === true;

  if (key === "Tab" && event.shiftKey === true) return "\x1b[Z";

  const named = {
    Enter: "\r",
    Backspace: "\x7f",
    Tab: "\t",
    Escape: "\x1b",
    ArrowUp: "\x1b[A",
    ArrowDown: "\x1b[B",
    ArrowRight: "\x1b[C",
    ArrowLeft: "\x1b[D",
    Home: "\x1b[H",
    End: "\x1b[F",
    Insert: "\x1b[2~",
    Delete: "\x1b[3~",
    PageUp: "\x1b[5~",
    PageDown: "\x1b[6~",
    F1: "\x1bOP",
    F2: "\x1bOQ",
    F3: "\x1bOR",
    F4: "\x1bOS",
    F5: "\x1b[15~",
    F6: "\x1b[17~",
    F7: "\x1b[18~",
    F8: "\x1b[19~",
    F9: "\x1b[20~",
    F10: "\x1b[21~",
    F11: "\x1b[23~",
    F12: "\x1b[24~",
  };
  if (Object.prototype.hasOwnProperty.call(named, key)) {
    const sequence = named[key];
    return alt && !ctrl && !meta ? `\x1b${sequence}` : sequence;
  }

  if (key.length !== 1) return null;
  if (meta) return null;
  if (ctrl) {
    const upper = key.toUpperCase();
    const code = upper.charCodeAt(0);
    if (code >= 65 && code <= 90) return String.fromCharCode(code - 64);
    if (key === " ") return "\x00";
    if (key === "[") return "\x1b";
    if (key === "\\") return "\x1c";
    if (key === "]") return "\x1d";
    return null;
  }
  return alt ? `\x1b${key}` : key;
}

/** Normaliza texto colado (quebras de linha viram CR, sem NUL). */
export function normalizePasteText(text) {
  if (typeof text !== "string") return "";
  return text.replace(/\r\n|\r|\n/g, "\r").replace(/\u0000/g, "");
}

/** Quebra um texto em chunks respeitando o limite e sem partir pares UTF-16. */
export function chunkInputText(text, maxChars = OPENCODE_INPUT_CHUNK_CHARS) {
  if (typeof text !== "string" || text.length === 0) return [];
  const limit =
    isFiniteNumber(maxChars) && maxChars > 0 ? Math.trunc(maxChars) : 4096;
  const chunks = [];
  let index = 0;
  while (index < text.length) {
    let end = Math.min(text.length, index + limit);
    if (end < text.length) {
      const lastCode = text.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
        // Se o limite é 1 e o texto começa com um par substituto, mantém o
        // par inteiro (nunca corta um code point ao meio).
        if (end === index) {
          const codePoint = text.codePointAt(index);
          end = index + (codePoint !== undefined && codePoint > 0xffff ? 2 : 1);
          end = Math.min(text.length, end);
        }
      }
    }
    chunks.push(text.slice(index, end));
    index = end;
  }
  return chunks;
}

export function formatLogTime(timestamp) {
  if (typeof timestamp !== "string" || !timestamp.trim()) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatLogLevel(level) {
  return LOG_LEVEL_LABELS[level] ?? LOG_LEVEL_LABELS.info;
}

export function formatLogsForCopy(logs) {
  if (!Array.isArray(logs)) return "";
  return logs
    .map((entry) => {
      const normalized = normalizeTerminalLogEntry(entry);
      if (!normalized) return "";
      const time = normalized.timestamp ? `${normalized.timestamp} ` : "";
      return `${time}[${formatLogLevel(normalized.level)}] ${normalized.message}`;
    })
    .filter(Boolean)
    .join("\n");
}

/** Resolve o `invoke` do Tauri 2 (com ou sem `withGlobalTauri`). */
export function createTauriInvoke(win) {
  const globalTauri = win?.__TAURI__;
  if (globalTauri && typeof globalTauri.core?.invoke === "function") {
    return (command, args) => globalTauri.core.invoke(command, args);
  }
  const internals = win?.__TAURI_INTERNALS__;
  if (internals && typeof internals.invoke === "function") {
    return (command, args) => internals.invoke(command, args);
  }
  return null;
}

/** Inscreve em um evento Tauri 2 quando disponível; devolve cancelar ou `null`. */
export function listenTauriEvent(win, name, handler) {
  const listen = win?.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return null;
  let unlisten = null;
  let cancelled = false;
  try {
    const pending = listen.call(win.__TAURI__.event, name, handler);
    if (pending && typeof pending.then === "function") {
      pending
        .then((fn) => {
          if (typeof fn !== "function") return;
          if (cancelled) fn();
          else unlisten = fn;
        })
        .catch(() => {});
    } else if (typeof pending === "function") {
      unlisten = pending;
    }
  } catch {
    return null;
  }
  return () => {
    cancelled = true;
    if (typeof unlisten === "function") {
      try {
        unlisten();
      } catch {
        // best-effort
      }
      unlisten = null;
    }
  };
}

function applyRunStyle(span, style) {
  const customFg = colorToCss(style?.fg);
  const customBg = colorToCss(style?.bg);
  let foreground = customFg ?? DEFAULT_FG;
  let background = customBg ?? DEFAULT_BG;
  if (style?.inverse) {
    const swap = foreground;
    foreground = background;
    background = swap;
  }
  span.style.color = foreground;
  if (customBg || style?.inverse) span.style.backgroundColor = background;
  if (style?.bold) span.style.fontWeight = "700";
  if (style?.dim) span.style.opacity = "0.72";
  if (style?.italic) span.style.fontStyle = "italic";
  if (style?.underline) span.style.textDecoration = "underline";
}

let nextOpenCodeTerminalId = 0;

/**
 * Cria o componente do terminal OpenCode (sub-aba OpenCode da página IA).
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   container?: Element | null,
 *   invoke?: ((command: string, args?: object) => Promise<any>) | null,
 *   listenEvent?: ((name: string, handler: (event: any) => void) => (() => void) | null) | null,
 *   initialCols?: number,
 *   initialRows?: number,
 *   autoStart?: boolean
 * }} [options]
 */
export function createOpenCodeTerminal(options = {}) {
  const doc =
    options.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc)
    throw new TypeError("createOpenCodeTerminal precisa de um document");
  const win =
    options.win ??
    doc.defaultView ??
    (typeof window !== "undefined" ? window : null);
  const invoke =
    typeof options.invoke === "function"
      ? options.invoke
      : createTauriInvoke(win);
  const listenEvent =
    typeof options.listenEvent === "function" ? options.listenEvent : null;
  const componentId = ++nextOpenCodeTerminalId;
  const emulator = createTerminalEmulator({
    cols: options.initialCols ?? OPENCODE_DEFAULT_COLS,
    rows: options.initialRows ?? OPENCODE_DEFAULT_ROWS,
  });

  const state = {
    status: "stopped",
    message: null,
    pid: null,
    opencodeAvailable: null,
    operationError: null,
    busy: false,
    logs: [],
    logsOpen: true,
    cols: emulator.getSize().cols,
    rows: emulator.getSize().rows,
    lastSentCols: 0,
    lastSentRows: 0,
    receivedOutput: false,
    subscribed: false,
    activated: false,
    active: false,
    startedOnce: false,
    destroyed: false,
    announceStatus: "",
    resizeTimer: null,
    resizeObserver: null,
    rowCache: [],
  };

  let root = null;
  let headingEl = null;
  let statusBadge = null;
  let statusLabel = null;
  let liveRegion = null;
  let errorBanner = null;
  let errorText = null;
  let startGroup = null;
  let stopGroup = null;
  let retryGroup = null;
  let logsToggleGroup = null;
  let logPanel = null;
  let logList = null;
  let copyLogsGroup = null;
  let clearLogsGroup = null;
  let surface = null;
  let measureEl = null;
  let rowsHost = null;
  let rowEls = [];
  let renderScheduled = false;
  let unsubscribers = [];

  function createEl(tag, className, text) {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (typeof text === "string") element.textContent = text;
    return element;
  }

  function clearChildren(element) {
    if (!element) return;
    while (element.firstChild) element.removeChild(element.firstChild);
  }

  function announce(message) {
    if (!liveRegion) return;
    const text = typeof message === "string" ? message : "";
    liveRegion.textContent = "";
    if (text) liveRegion.textContent = text;
  }

  function reportError(message) {
    state.operationError = cleanText(
      message,
      OPENCODE_TEXTS.invalidAction,
      500,
    );
    syncView();
  }

  function clearOperationError() {
    if (state.operationError === null) return;
    state.operationError = null;
  }

  function errorMessageFrom(error, fallback) {
    if (error && typeof error.message === "string" && error.message.trim()) {
      return cleanText(error.message, fallback, 500);
    }
    return fallback;
  }

  function subscribeAll() {
    if (state.subscribed) return;
    state.subscribed = true;
    const subscribe =
      listenEvent ??
      ((name, handler) => (win ? listenTauriEvent(win, name, handler) : null));
    const entries = [
      [
        OPENCODE_EVENTS.data,
        (event) => {
          const data = normalizeTerminalDataPayload(extractEventPayload(event));
          if (data === null) return;
          state.receivedOutput = true;
          emulator.write(data);
          scheduleRender();
        },
      ],
      [
        OPENCODE_EVENTS.status,
        (event) => applyStatusPayload(extractEventPayload(event)),
      ],
      [
        OPENCODE_EVENTS.log,
        (event) => {
          const entry = normalizeTerminalLogEntry(extractEventPayload(event));
          if (!entry) return;
          appendLog(entry);
        },
      ],
      [
        OPENCODE_EVENTS.exit,
        () => {
          // O evento `status` (stopped) chega em seguida; nada extra a fazer.
        },
      ],
    ];
    for (const [name, handler] of entries) {
      try {
        const unsubscribe = subscribe(name, handler);
        if (typeof unsubscribe === "function") unsubscribers.push(unsubscribe);
      } catch {
        // sem barramento de eventos: estado degrada para respostas IPC
      }
    }
  }

  function unsubscribeAll() {
    for (const unsubscribe of unsubscribers) {
      try {
        unsubscribe();
      } catch {
        // best-effort
      }
    }
    unsubscribers = [];
    state.subscribed = false;
  }

  function applyStatusPayload(raw) {
    const normalized = normalizeTerminalStatusPayload(raw);
    if (!normalized) return;
    state.status = normalized.status;
    state.message = normalized.message;
    if (normalized.pid !== null) state.pid = normalized.pid;
    else if (normalized.status === "stopped") state.pid = null;
    if (normalized.opencodeAvailable !== null) {
      state.opencodeAvailable = normalized.opencodeAvailable;
    }
    state.busy = normalized.status === "starting";
    if (normalized.status === "stopped") state.startedOnce = false;
    clearOperationError();
    syncView();
    announceStatus(normalized.status, normalized.message);
  }

  function announceStatus(status, message) {
    let text = "";
    if (status === "starting") text = OPENCODE_TEXTS.starting;
    else if (status === "ready") text = OPENCODE_TEXTS.ready;
    else if (status === "error") text = message || OPENCODE_TEXTS.errorFallback;
    else if (status === "stopped") text = OPENCODE_TEXTS.stoppedAnnounce;
    const key = `${status}|${text}`;
    if (key === state.announceStatus) return;
    state.announceStatus = key;
    if (text) announce(text);
  }

  function logKey(entry) {
    return `${entry.timestamp}|${entry.level}|${entry.message}`;
  }

  function appendLog(entry, { dedupe = true } = {}) {
    if (dedupe) {
      const key = logKey(entry);
      const recent = state.logs.slice(-50);
      if (recent.some((existing) => logKey(existing) === key)) return;
    }
    state.logs.push(entry);
    if (state.logs.length > OPENCODE_MAX_LOGS) {
      state.logs.splice(0, state.logs.length - OPENCODE_MAX_LOGS);
    }
    renderLogs();
  }

  function renderLogs() {
    if (!logList) return;
    clearChildren(logList);
    const recent = state.logs.slice(-OPENCODE_MAX_RENDERED_LOGS);
    if (recent.length === 0) {
      const empty = createEl(
        "li",
        "kolnd-opencode__log-empty",
        OPENCODE_TEXTS.emptyLogs,
      );
      logList.append(empty);
    } else {
      for (const entry of recent) {
        const item = createEl("li", "kolnd-opencode__log-item");
        item.dataset.level = entry.level;
        const timeText = formatLogTime(entry.timestamp);
        if (timeText) {
          const time = createEl(
            "time",
            "kolnd-opencode__log-time tnum",
            timeText,
          );
          time.dateTime = entry.timestamp;
          item.append(time);
        }
        item.append(
          createEl(
            "span",
            "kolnd-opencode__log-level",
            formatLogLevel(entry.level),
          ),
        );
        item.append(
          createEl("span", "kolnd-opencode__log-message", entry.message),
        );
        logList.append(item);
      }
    }
    if (typeof logList.scrollHeight === "number") {
      logList.scrollTop = logList.scrollHeight;
    }
  }

  function syncView() {
    if (!root || state.destroyed) return;
    const view = resolveTerminalView({
      status: state.status,
      message: state.message,
    });
    root.dataset.status = view.statusId;
    if (statusBadge) {
      statusBadge.dataset.status = view.statusId;
      statusBadge.setAttribute(
        "aria-label",
        `Status do terminal: ${view.label}`,
      );
    }
    if (statusLabel) statusLabel.textContent = view.label;
    if (startGroup) startGroup.hidden = view.statusId !== "stopped";
    if (stopGroup) stopGroup.hidden = !view.showStop;
    if (retryGroup)
      retryGroup.hidden = !(view.showRetry || Boolean(state.operationError));
    setButtonDisabled(startGroup, state.busy);
    setButtonDisabled(stopGroup, state.busy);
    setButtonDisabled(retryGroup, state.busy);
    const showError = view.showBanner || Boolean(state.operationError);
    if (errorBanner) {
      errorBanner.hidden = !showError;
      if (errorText) {
        errorText.textContent = showError
          ? state.operationError || view.message || OPENCODE_TEXTS.errorFallback
          : "";
      }
    }
    if (logPanel) logPanel.hidden = !state.logsOpen;
    if (logsToggleGroup) {
      const button = logsToggleGroup.button;
      if (button) {
        button.setAttribute("aria-expanded", state.logsOpen ? "true" : "false");
        if (logPanel && logPanel.id)
          button.setAttribute("aria-controls", logPanel.id);
      }
    }
  }

  function measureMetrics() {
    if (!surface || !measureEl) return null;
    try {
      const rect = surface.getBoundingClientRect();
      const charRect = measureEl.getBoundingClientRect();
      const width = rect.width - TERMINAL_PADDING_X;
      const height = rect.height - TERMINAL_PADDING_Y;
      if (!width || width <= 0 || !height || height <= 0) return null;
      const charWidth = charRect.width > 0 ? charRect.width / 10 : 8.4;
      const lineHeight = charRect.height > 0 ? charRect.height : 18.5;
      return { width, height, charWidth, lineHeight };
    } catch {
      return null;
    }
  }

  function syncDimensions() {
    const metrics = measureMetrics();
    if (!metrics) return false;
    const dims = fitTerminalDimensions({
      ...metrics,
      fallbackCols: state.cols,
      fallbackRows: state.rows,
    });
    if (dims.cols === state.cols && dims.rows === state.rows) return false;
    state.cols = dims.cols;
    state.rows = dims.rows;
    emulator.resize(dims.cols, dims.rows);
    state.rowCache = [];
    scheduleRender();
    const canResize = state.startedOnce && state.status !== "stopped";
    if (
      canResize &&
      (dims.cols !== state.lastSentCols || dims.rows !== state.lastSentRows) &&
      typeof invoke === "function"
    ) {
      state.lastSentCols = dims.cols;
      state.lastSentRows = dims.rows;
      try {
        void Promise.resolve(
          invoke(OPENCODE_COMMANDS.resize, {
            args: { cols: dims.cols, rows: dims.rows },
          }),
        ).catch(() => {});
      } catch {
        // best-effort
      }
    }
    return true;
  }

  function scheduleResize() {
    if (state.destroyed) return;
    if (state.resizeTimer !== null) return;
    const timeout =
      win && typeof win.setTimeout === "function" ? win.setTimeout : setTimeout;
    state.resizeTimer = timeout(() => {
      state.resizeTimer = null;
      if (state.destroyed) return;
      syncDimensions();
    }, 120);
  }

  function applySnapshot(raw, { replayOutput = true } = {}) {
    const snapshot = normalizeTerminalSnapshot(raw);
    if (!snapshot) throw new Error(OPENCODE_TEXTS.invalidResponse);
    state.status = snapshot.status;
    state.message = snapshot.message;
    state.pid = snapshot.pid;
    state.opencodeAvailable = snapshot.opencodeAvailable;
    state.busy = snapshot.status === "starting";
    state.logs = snapshot.logs.slice();
    renderLogs();
    if (replayOutput && !state.receivedOutput && snapshot.output) {
      state.receivedOutput = true;
      emulator.write(snapshot.output);
    }
    if (state.status === "stopped") state.startedOnce = false;
    syncView();
    scheduleRender();
  }

  function scheduleRender() {
    if (state.destroyed || !rowsHost) return;
    if (renderScheduled) return;
    renderScheduled = true;
    const raf =
      win && typeof win.requestAnimationFrame === "function"
        ? (callback) => win.requestAnimationFrame(callback)
        : (callback) => {
            callback();
          };
    raf(() => {
      renderScheduled = false;
      if (!state.destroyed) renderNow();
    });
  }

  function renderNow() {
    if (!rowsHost) return;
    const lines = emulator.getScreenLines();
    while (rowEls.length < lines.length) {
      const rowEl = createEl("div", "kolnd-terminal__row");
      rowsHost.append(rowEl);
      rowEls.push(rowEl);
    }
    while (rowEls.length > lines.length) {
      const rowEl = rowEls.pop();
      if (rowEl && rowEl.parentNode) rowEl.parentNode.removeChild(rowEl);
    }
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const signature = line.runs
        .map((run) => `${run.key}\u0001${run.text}`)
        .join("\u0002");
      if (state.rowCache[index] === signature) continue;
      state.rowCache[index] = signature;
      const rowEl = rowEls[index];
      clearChildren(rowEl);
      for (const run of line.runs) {
        const span = createEl("span", "kolnd-terminal__run", run.text);
        applyRunStyle(span, run.style);
        rowEl.append(span);
      }
    }
    if (surface)
      surface.dataset.cursorVisible = emulator.getCursor().visible
        ? "true"
        : "false";
  }

  async function startSession() {
    if (state.destroyed || state.busy) return false;
    state.busy = true;
    clearOperationError();
    syncView();
    announce(OPENCODE_TEXTS.starting);
    try {
      if (typeof invoke !== "function")
        throw new Error(OPENCODE_TEXTS.integrationMissing);
      syncDimensions();
      const response = await invoke(OPENCODE_COMMANDS.start, {
        args: { cols: state.cols, rows: state.rows },
      });
      const snapshot = unwrapIpcData(response, OPENCODE_TEXTS.startError);
      if (state.destroyed) return false;
      applySnapshot(snapshot, { replayOutput: true });
      state.startedOnce = snapshot?.status !== "stopped";
      state.lastSentCols = state.cols;
      state.lastSentRows = state.rows;
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.busy = false;
        if (state.status === "stopped") state.status = "error";
        reportError(errorMessageFrom(error, OPENCODE_TEXTS.startError));
      }
      return false;
    }
  }

  async function stopSession() {
    if (state.destroyed) return false;
    state.busy = true;
    clearOperationError();
    syncView();
    try {
      if (typeof invoke !== "function")
        throw new Error(OPENCODE_TEXTS.integrationMissing);
      const response = await invoke(OPENCODE_COMMANDS.stop);
      const snapshot = unwrapIpcData(response, OPENCODE_TEXTS.stopError);
      if (state.destroyed) return false;
      applySnapshot(snapshot, { replayOutput: false });
      state.startedOnce = false;
      state.lastSentCols = 0;
      state.lastSentRows = 0;
      announce(OPENCODE_TEXTS.stoppedAnnounce);
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.busy = false;
        reportError(errorMessageFrom(error, OPENCODE_TEXTS.stopError));
      }
      return false;
    }
  }

  async function restartSession() {
    if (state.destroyed || state.busy) return false;
    state.busy = true;
    clearOperationError();
    syncView();
    announce(OPENCODE_TEXTS.retrying);
    try {
      if (typeof invoke !== "function")
        throw new Error(OPENCODE_TEXTS.integrationMissing);
      try {
        await invoke(OPENCODE_COMMANDS.stop);
      } catch {
        // segue para o start mesmo se o stop falhar (idempotente no backend)
      }
      emulator.reset();
      state.receivedOutput = false;
      state.lastSentCols = 0;
      state.lastSentRows = 0;
      state.rowCache = [];
      scheduleRender();
      syncDimensions();
      const response = await invoke(OPENCODE_COMMANDS.start, {
        args: { cols: state.cols, rows: state.rows },
      });
      const snapshot = unwrapIpcData(response, OPENCODE_TEXTS.startError);
      if (state.destroyed) return false;
      applySnapshot(snapshot, { replayOutput: true });
      state.startedOnce = snapshot?.status !== "stopped";
      state.lastSentCols = state.cols;
      state.lastSentRows = state.rows;
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.busy = false;
        state.status = "error";
        reportError(errorMessageFrom(error, OPENCODE_TEXTS.startError));
      }
      return false;
    }
  }

  function writeInputRaw(text) {
    if (typeof text !== "string" || text.length === 0) return;
    if (state.destroyed || state.status === "stopped") return;
    if (typeof invoke !== "function") return;
    try {
      void Promise.resolve(
        invoke(OPENCODE_COMMANDS.write, { data: text }),
      ).catch(() => {});
    } catch {
      // best-effort: não mostra banner por tecla
    }
  }

  function sendInput(text) {
    for (const chunk of chunkInputText(text)) {
      writeInputRaw(chunk);
    }
  }

  function onKeyDown(event) {
    if (state.destroyed) return;
    const input = keyEventToInput(event);
    if (input === null) return;
    event.preventDefault();
    if (state.status === "stopped") return;
    writeInputRaw(input);
  }

  function onPaste(event) {
    if (state.destroyed) return;
    const clipboard = event && event.clipboardData;
    if (!clipboard || typeof clipboard.getData !== "function") return;
    const text = normalizePasteText(
      clipboard.getData("text/plain") || clipboard.getData("text"),
    );
    if (!text) return;
    event.preventDefault();
    sendInput(text);
  }

  function toggleLogs() {
    if (state.destroyed) return state.logsOpen;
    state.logsOpen = !state.logsOpen;
    syncView();
    announce(
      state.logsOpen ? OPENCODE_TEXTS.logsShown : OPENCODE_TEXTS.logsHidden,
    );
    return state.logsOpen;
  }

  function clearLogsLocal() {
    if (state.destroyed) return;
    state.logs = [];
    renderLogs();
    announce(OPENCODE_TEXTS.clearedLogs);
  }

  async function copyLogs() {
    if (state.destroyed) return false;
    const text = formatLogsForCopy(state.logs);
    if (!text) return false;
    try {
      const clipboard = win?.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") return false;
      await clipboard.writeText(text);
      announce(OPENCODE_TEXTS.copiedLogs);
      return true;
    } catch {
      return false;
    }
  }

  function focus() {
    if (state.destroyed || !surface || typeof surface.focus !== "function")
      return false;
    try {
      surface.focus();
      return true;
    } catch {
      return false;
    }
  }

  function buildDom() {
    root = createEl("section", "kolnd-opencode surface-card");
    root.dataset.opencodeTerminal = String(componentId);
    const headingId = `kolnd-opencode-heading-${componentId}`;
    root.setAttribute("aria-labelledby", headingId);

    const header = createEl("header", "kolnd-opencode__header");
    const headingWrap = createEl("div", "kolnd-opencode__heading");
    headingEl = createEl("h2", "kolnd-opencode__title", OPENCODE_TEXTS.title);
    headingEl.id = headingId;
    const subtitle = createEl(
      "p",
      "kolnd-opencode__subtitle",
      OPENCODE_TEXTS.subtitle,
    );
    headingWrap.append(headingEl, subtitle);

    statusBadge = createEl("span", "kolnd-opencode__status");
    statusBadge.setAttribute("role", "status");
    statusBadge.setAttribute("aria-live", "polite");
    const statusDot = createEl("span", "kolnd-opencode__status-dot");
    statusDot.setAttribute("aria-hidden", "true");
    statusLabel = createEl(
      "span",
      "kolnd-opencode__status-label",
      OPENCODE_TEXTS.stopped,
    );
    statusBadge.append(statusDot, statusLabel);

    const actions = createEl("div", "kolnd-opencode__actions");
    startGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.start,
      variant: "primary",
      size: "sm",
      ariaLabel: "Iniciar terminal OpenCode",
      onClick: () => {
        void startSession();
      },
    });
    stopGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.stop,
      variant: "danger",
      size: "sm",
      ariaLabel: "Parar terminal OpenCode",
      onClick: () => {
        void stopSession();
      },
    });
    retryGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.retry,
      variant: "secondary",
      size: "sm",
      ariaLabel: "Tentar novamente iniciar terminal OpenCode",
      onClick: () => {
        if (state.status === "stopped") void startSession();
        else void restartSession();
      },
    });
    logsToggleGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.logsToggle,
      variant: "secondary",
      size: "sm",
      ariaLabel: "Mostrar ou ocultar logs do terminal",
      onClick: () => toggleLogs(),
    });
    if (logsToggleGroup.button) {
      logsToggleGroup.button.setAttribute("aria-expanded", "true");
      logsToggleGroup.button.setAttribute(
        "aria-controls",
        `kolnd-opencode-logs-${componentId}`,
      );
    }
    actions.append(startGroup, stopGroup, retryGroup, logsToggleGroup);
    header.append(headingWrap, statusBadge, actions);

    liveRegion = createEl("p", "kolnd-opencode__live sr-only");
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");

    errorBanner = createEl("div", "kolnd-opencode__error");
    errorBanner.setAttribute("role", "alert");
    errorBanner.hidden = true;
    errorText = createEl("p", "kolnd-opencode__error-text");
    errorBanner.append(errorText);

    const terminalWrap = createEl("div", "kolnd-opencode__terminal");
    surface = createEl("div", "kolnd-terminal");
    surface.tabIndex = 0;
    surface.setAttribute("role", "group");
    surface.setAttribute("aria-label", OPENCODE_TEXTS.terminalLabel);
    measureEl = createEl("span", "kolnd-terminal__measure", "MMMMMMMMMM");
    measureEl.setAttribute("aria-hidden", "true");
    rowsHost = createEl("div", "kolnd-terminal__rows");
    rowsHost.setAttribute("aria-hidden", "false");
    surface.append(measureEl, rowsHost);
    surface.addEventListener("keydown", onKeyDown);
    surface.addEventListener("paste", onPaste);
    surface.addEventListener("click", () => focus());
    terminalWrap.append(surface);

    logPanel = createEl("section", "kolnd-opencode__logs");
    logPanel.id = `kolnd-opencode-logs-${componentId}`;
    logPanel.setAttribute("aria-label", OPENCODE_TEXTS.logsTitle);
    const logsHeader = createEl("div", "kolnd-opencode__logs-header");
    logsHeader.append(
      createEl("h3", "kolnd-opencode__logs-title", OPENCODE_TEXTS.logsTitle),
    );
    const logsActions = createEl("div", "kolnd-opencode__logs-actions");
    copyLogsGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.copyLogs,
      variant: "ghost",
      size: "sm",
      ariaLabel: "Copiar logs do terminal",
      onClick: () => {
        void copyLogs();
      },
    });
    clearLogsGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.clearLogs,
      variant: "ghost",
      size: "sm",
      ariaLabel: "Limpar logs exibidos do terminal",
      onClick: () => clearLogsLocal(),
    });
    logsActions.append(copyLogsGroup, clearLogsGroup);
    logsHeader.append(logsActions);
    logList = createEl("ol", "kolnd-opencode__log-list");
    logList.tabIndex = 0;
    logList.setAttribute("aria-label", OPENCODE_TEXTS.logsTitle);
    logPanel.append(logsHeader, logList);

    root.append(header, liveRegion, errorBanner, terminalWrap, logPanel);
    syncView();
    renderLogs();
    if (options.container && typeof options.container.append === "function") {
      options.container.append(root);
    }
    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("resize", scheduleResize);
    }
    const ResizeObserverCtor =
      win?.ResizeObserver ??
      (typeof ResizeObserver !== "undefined" ? ResizeObserver : null);
    if (typeof ResizeObserverCtor === "function") {
      try {
        state.resizeObserver = new ResizeObserverCtor(() => scheduleResize());
        state.resizeObserver.observe(terminalWrap);
      } catch {
        state.resizeObserver = null;
      }
    }
  }

  buildDom();

  function mount(container) {
    const target = container ?? options.container;
    if (
      target &&
      typeof target.append === "function" &&
      root &&
      root.parentNode !== target
    ) {
      target.append(root);
    }
  }

  async function activate() {
    if (state.destroyed) return false;
    state.active = true;
    subscribeAll();
    const firstActivation = !state.activated;
    state.activated = true;
    if (firstActivation) {
      const started = await startSession();
      if (firstActivation && started && !state.destroyed) focus();
      return started;
    }
    syncDimensions();
    return true;
  }

  function deactivate() {
    state.active = false;
    return true;
  }

  function destroy({ stopSession: shouldStop = true } = {}) {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.resizeTimer !== null) {
      const clear =
        win && typeof win.clearTimeout === "function"
          ? win.clearTimeout
          : clearTimeout;
      clear(state.resizeTimer);
      state.resizeTimer = null;
    }
    if (state.resizeObserver) {
      try {
        state.resizeObserver.disconnect();
      } catch {
        // best-effort
      }
      state.resizeObserver = null;
    }
    if (win && typeof win.removeEventListener === "function") {
      win.removeEventListener("resize", scheduleResize);
    }
    if (surface) {
      surface.removeEventListener("keydown", onKeyDown);
      surface.removeEventListener("paste", onPaste);
    }
    unsubscribeAll();
    if (shouldStop && state.startedOnce && typeof invoke === "function") {
      try {
        void Promise.resolve(invoke(OPENCODE_COMMANDS.stop)).catch(() => {});
      } catch {
        // best-effort
      }
    }
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    headingEl = null;
    statusBadge = null;
    statusLabel = null;
    liveRegion = null;
    errorBanner = null;
    errorText = null;
    startGroup = null;
    stopGroup = null;
    retryGroup = null;
    logsToggleGroup = null;
    logPanel = null;
    logList = null;
    copyLogsGroup = null;
    clearLogsGroup = null;
    surface = null;
    measureEl = null;
    rowsHost = null;
    rowEls = [];
    emulator.dispose();
  }

  return {
    getElement: () => root,
    mount,
    activate,
    deactivate,
    startSession,
    stopSession,
    restartSession,
    toggleLogs,
    clearLogsLocal,
    copyLogs,
    focus,
    getEmulator: () => emulator,
    getState: () => ({
      status: state.status,
      message: state.message,
      pid: state.pid,
      opencodeAvailable: state.opencodeAvailable,
      operationError: state.operationError,
      busy: state.busy,
      logs: state.logs.map((entry) => ({ ...entry })),
      logsOpen: state.logsOpen,
      cols: state.cols,
      rows: state.rows,
      activated: state.activated,
      active: state.active,
      startedOnce: state.startedOnce,
    }),
    destroy,
  };
}
