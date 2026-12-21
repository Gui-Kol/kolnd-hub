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
  cwdGet: "kolnd_ia_cwd_get",
  pickCwd: "kolnd_ia_pick_cwd",
  resetCwd: "kolnd_ia_cwd_reset",
  fullscreen: "kolnd_ia_fullscreen_set",
  startupGet: "kolnd_ia_startup_get",
  setStartup: "kolnd_ia_set_startup",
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
// Comando padrão executado no PowerShell ao abrir o terminal (o mesmo usado
// pelo backend em `kolnd_ia/bridge.rs::OPENCODE_COMMAND` no Windows).
export const OPENCODE_DEFAULT_COMMAND = "opencode.cmd";

export const OPENCODE_TEXTS = Object.freeze({
  title: "OpenCode",
  subtitle: "Terminal integrado (PowerShell)",
  starting: "Iniciando terminal…",
  ready: "OpenCode pronta",
  error: "Erro no terminal",
  stopped: "Parado",
  start: "Abrir PowerShell com OpenCode",
  startAria: "Abrir PowerShell com OpenCode (executa opencode.cmd)",
  startTitle:
    "Abre o PowerShell executando o OpenCode (comando padrão: opencode.cmd)",
  commandPrefix: "Comando padrão: ",
  commandAria: "Comando padrão para abrir o OpenCode: opencode.cmd",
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
  fullscreenEnter: "Tela cheia",
  fullscreenExit: "Sair da tela cheia",
  fullscreenEnterLabel: "Entrar em tela cheia",
  fullscreenExitLabel: "Sair da tela cheia",
  fullscreenEntered: "Tela cheia ativada.",
  fullscreenExited: "Tela cheia encerrada.",
  cwdLabel: "Pasta de trabalho",
  cwdChoose: "Escolher local",
  cwdChooseLabel: "Escolher pasta de trabalho do OpenCode",
  cwdReset: "Restaurar padrão",
  cwdResetLabel: "Restaurar pasta de trabalho padrão",
  cwdChoosing: "Aguardando seleção de pasta…",
  cwdCanceled: "Seleção de pasta cancelada.",
  cwdChanged: "Pasta de trabalho alterada.",
  cwdChangedPending:
    "Pasta de trabalho alterada. Reinicie o terminal para usar a nova pasta.",
  cwdResetDone: "Pasta de trabalho padrão restaurada.",
  cwdResetDonePending:
    "Pasta de trabalho padrão restaurada. Reinicie o terminal para usar a nova pasta.",
  cwdRestart: "Reiniciar agora",
  cwdRestartLabel:
    "Reiniciar o terminal para aplicar a nova pasta de trabalho",
  cwdError: "Não foi possível alterar a pasta de trabalho.",
  cwdUnknown: "Pasta padrão do usuário",
  restart: "Reiniciar",
  restartLabel: "Reiniciar terminal OpenCode",
  startupTitle: "Início do OpenCode",
  startupApiLabel: "API do OpenCode",
  startupApiPlaceholder: "provedor/modelo ou {\"model\":\"...\"}",
  startupApiAria: "API do OpenCode (modelo ou configuração JSON)",
  startupCodeLabel: "Código executado ao iniciar",
  startupCodePlaceholder: "ex.: $env:FOO='bar'",
  startupCodeAria: "Código ou comando executado ao iniciar o terminal",
  startupHint:
    "A API é aplicada pelo ambiente do OpenCode (OPENCODE_CONFIG_CONTENT), sem alterar sua configuração global; com API definida, o OpenCode inicia com servidor privado (--standalone) para aplicar essa configuração. O código roda no PowerShell antes de abrir o OpenCode, em linha única.",
  startupSave: "Salvar inicialização",
  startupSaveAria: "Salvar API e código de início do OpenCode",
  startupSaving: "Salvando…",
  startupSaved: "Preferências de início salvas.",
  startupChangedPending:
    "Preferências de início alteradas. Reinicie o terminal para aplicar.",
  startupRestartAria: "Reiniciar o terminal para aplicar as preferências de início",
  startupError: "Não foi possível salvar as preferências de início.",
  startupInvalidApi:
    "API do OpenCode inválida. Use provedor/modelo ou um objeto JSON de configuração.",
  startupInvalidCode:
    "O comando de início deve ser uma linha única, sem caracteres de controle.",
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
const TERMINAL_PAD_LEFT = 12;
const TERMINAL_PAD_TOP = 10;
// Fallback quando a medição real ainda não rodou (Consolas 13px no Windows).
const FALLBACK_CHAR_WIDTH = 7.15;
const FALLBACK_CELL_HEIGHT = 15;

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

/** Valida o estado de pasta de trabalho vindo do backend (camelCase). */
export function normalizeCwdPayload(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.cwd !== "string") return null;
  if (typeof raw.isDefault !== "boolean") return null;
  const defaultCwd =
    typeof raw.defaultCwd === "string" ? raw.defaultCwd.trim() : "";
  return {
    cwd: raw.cwd.trim(),
    defaultCwd,
    isDefault: raw.isDefault,
    warning: cleanText(raw.warning, null),
  };
}

/** Valida o resultado de `kolnd_ia_pick_cwd` (campo `canceled` + estado). */
export function normalizePickCwdResult(raw) {
  if (!isRecord(raw) || typeof raw.canceled !== "boolean") return null;
  const state = normalizeCwdPayload(raw);
  if (!state) return null;
  return { canceled: raw.canceled, state };
}

/** Texto visível da pasta atual (nunca vazio). */
export function formatCwdDisplay(cwd) {
  if (typeof cwd !== "string") return OPENCODE_TEXTS.cwdUnknown;
  const trimmed = cwd.trim();
  return trimmed || OPENCODE_TEXTS.cwdUnknown;
}

export const OPENCODE_STARTUP_API_MAX = 2000;
export const OPENCODE_STARTUP_MODEL_MAX = 200;
export const OPENCODE_STARTUP_CODE_MAX = 1000;

/** Valida o payload de `kolnd_ia_startup_get`/`set_startup`. */
export function normalizeStartupPayload(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.api !== "string" || typeof raw.startup !== "string") {
    return null;
  }
  return { api: raw.api, startup: raw.startup };
}

function hasDisallowedControl(value) {
  if (typeof value === "string") {
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
  }
  if (Array.isArray(value)) return value.some(hasDisallowedControl);
  if (value && typeof value === "object") {
    return Object.entries(value).some(
      ([key, entry]) => hasDisallowedControl(key) || hasDisallowedControl(entry),
    );
  }
  return false;
}

/**
 * Valida API e código de início espelhando as regras do backend (mesmos
 * limites e formato; nunca executa nada — só valida o formulário local).
 */
export function validateStartupForm(apiInput, startupInput) {
  const api = typeof apiInput === "string" ? apiInput.trim() : "";
  const startup = typeof startupInput === "string" ? startupInput.trim() : "";
  let error = null;
  let field = null;
  if (api) {
    if (api.length > OPENCODE_STARTUP_API_MAX) {
      error = "A API do OpenCode é longa demais.";
      field = "api";
    } else if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(api)) {
      error = OPENCODE_TEXTS.startupInvalidApi;
      field = "api";
    } else if (api.startsWith("{")) {
      try {
        const parsed = JSON.parse(api);
        if (
          !parsed ||
          typeof parsed !== "object" ||
          Array.isArray(parsed) ||
          hasDisallowedControl(parsed)
        ) {
          throw new Error("objeto esperado");
        }
      } catch {
        error = OPENCODE_TEXTS.startupInvalidApi;
        field = "api";
      }
    } else if (api.length > OPENCODE_STARTUP_MODEL_MAX) {
      error = "A API do OpenCode é longa demais.";
      field = "api";
    } else if (
      api.startsWith("-") ||
      api.includes("://") ||
      /\s/.test(api) ||
      !/[A-Za-z0-9]/.test(api) ||
      !/^[\p{L}\p{N}_\-.:/@#+]+$/u.test(api)
    ) {
      error = OPENCODE_TEXTS.startupInvalidApi;
      field = "api";
    }
  }
  if (!error && startup) {
    if (startup.length > OPENCODE_STARTUP_CODE_MAX) {
      error = "O comando de início é longo demais.";
      field = "startup";
    } else if (/[\u0000-\u001f]/.test(startup)) {
      error = OPENCODE_TEXTS.startupInvalidCode;
      field = "startup";
    }
  }
  return { ok: !error, error, field, values: { api, startup } };
}

/** Rótulo/nome acessível/título do botão de tela cheia conforme o estado. */
export function resolveFullscreenControl(active) {
  return active === true
    ? {
        label: OPENCODE_TEXTS.fullscreenExit,
        ariaLabel: OPENCODE_TEXTS.fullscreenExitLabel,
        title: `${OPENCODE_TEXTS.fullscreenExit} (Esc)`,
      }
    : {
        label: OPENCODE_TEXTS.fullscreenEnter,
        ariaLabel: OPENCODE_TEXTS.fullscreenEnterLabel,
        title: `${OPENCODE_TEXTS.fullscreenEnter} (F11)`,
      };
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
    // Ctrl+V é tratado pelo evento nativo `paste` (que se adapta ao modo de
    // colagem com bracketed paste); não envia o caractere de controle 0x16.
    if (key === "v" || key === "V") return null;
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
    cellWidth: FALLBACK_CHAR_WIDTH,
    cellHeight: FALLBACK_CELL_HEIGHT,
    pressedMouseButton: null,
    lastMouseCell: null,
    cwd: { cwd: "", defaultCwd: "", isDefault: true, warning: null },
    cwdLoaded: false,
    cwdBusy: false,
    cwdFeedback: null,
    cwdPendingRestart: false,
    startup: { api: "", startup: "" },
    startupLoaded: false,
    startupBusy: false,
    startupFeedback: null,
    startupPendingRestart: false,
    fullscreen: false,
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
  let restartGroup = null;
  let logsToggleGroup = null;
  let fullscreenGroup = null;
  let cwdPathEl = null;
  let cwdFeedbackEl = null;
  let cwdFeedbackText = null;
  let startupApiInput = null;
  let startupCodeInput = null;
  let startupFeedbackEl = null;
  let startupFeedbackText = null;
  let startupRestartGroup = null;
  let startupSaveGroup = null;
  let chooseCwdGroup = null;
  let resetCwdGroup = null;
  let restartCwdGroup = null;
  let logPanel = null;
  let logList = null;
  let copyLogsGroup = null;
  let clearLogsGroup = null;
  let surface = null;
  let measureEl = null;
  let rowsHost = null;
  let cursorEl = null;
  let rowEls = [];
  let renderScheduled = false;
  let unsubscribers = [];
  let fullscreenHome = null;
  let fullscreenShell = null;
  let shellWasInert = false;
  let shellAriaHiddenPrev = null;
  let terminalWrap = null;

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
    if (normalized.status === "stopped") {
      state.startedOnce = false;
      state.pressedMouseButton = null;
      state.lastMouseCell = null;
      clearCwdPendingAfterStart();
      clearStartupPendingAfterStart();
    }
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
    if (restartGroup) {
      restartGroup.hidden = view.statusId === "stopped";
      setButtonDisabled(restartGroup, state.busy);
    }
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
    syncCwdView();
    syncStartupView();
  }

  function measureMetrics() {
    if (!surface || !measureEl) return null;
    try {
      const rect = surface.getBoundingClientRect();
      const charRect = measureEl.getBoundingClientRect();
      const width = rect.width - TERMINAL_PADDING_X;
      const height = rect.height - TERMINAL_PADDING_Y;
      if (!width || width <= 0 || !height || height <= 0) return null;
      const charWidth =
        charRect.width > 0 ? charRect.width / 10 : FALLBACK_CHAR_WIDTH;
      // `charRect.height` de um span inline é a caixa de conteúdo da fonte
      // (ascent + descent): é exatamente a altura da grade que os glifos de
      // bloco (█▀▄) e as cores de fundo precisam para não deixar faixas.
      const lineHeight =
        charRect.height > 0 ? charRect.height : FALLBACK_CELL_HEIGHT;
      state.cellWidth = charWidth;
      state.cellHeight = lineHeight;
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
    const cellHeight = state.cellHeight;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const rowEl = rowEls[index];
      if (rowEl) {
        rowEl.style.height = `${cellHeight}px`;
        rowEl.style.lineHeight = `${cellHeight}px`;
      }
      const signature = line.runs
        .map((run) => `${run.key}\u0001${run.text}`)
        .join("\u0002");
      if (state.rowCache[index] === signature) continue;
      state.rowCache[index] = signature;
      clearChildren(rowEl);
      for (const run of line.runs) {
        const span = createEl("span", "kolnd-terminal__run", run.text);
        applyRunStyle(span, run.style);
        rowEl.append(span);
      }
    }
    const cursor = emulator.getCursor();
    if (surface)
      surface.dataset.cursorVisible = cursor.visible ? "true" : "false";
    updateCursor(cursor);
  }

  function updateCursor(cursor) {
    if (!cursorEl) return;
    const show = Boolean(cursor?.visible) && state.status !== "stopped";
    cursorEl.hidden = !show;
    if (!show) return;
    const maxX = Math.max(0, (cursor.cols ?? 1) - 1);
    const maxY = Math.max(0, (cursor.rows ?? 1) - 1);
    const x = Math.min(Math.max(0, cursor.x ?? 0), maxX);
    const y = Math.min(Math.max(0, cursor.y ?? 0), maxY);
    cursorEl.style.left = `${TERMINAL_PAD_LEFT + x * state.cellWidth}px`;
    cursorEl.style.top = `${TERMINAL_PAD_TOP + y * state.cellHeight}px`;
    cursorEl.style.width = `${state.cellWidth}px`;
    cursorEl.style.height = `${state.cellHeight}px`;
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
      if (!state.startedOnce) {
        // Sessão anterior encerrada: começa com a tela limpa para o replay do
        // snapshot não se misturar ao conteúdo antigo (ex.: Parar → Iniciar).
        emulator.reset();
        state.receivedOutput = false;
        state.rowCache = [];
        state.pressedMouseButton = null;
        state.lastMouseCell = null;
        scheduleRender();
      }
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
      clearCwdPendingAfterStart();
      clearStartupPendingAfterStart();
      if (state.active && state.status !== "stopped") focus();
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
      state.pressedMouseButton = null;
      state.lastMouseCell = null;
      clearCwdPendingAfterStart();
      clearStartupPendingAfterStart();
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
      state.pressedMouseButton = null;
      state.lastMouseCell = null;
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
      clearCwdPendingAfterStart();
      clearStartupPendingAfterStart();
      if (state.active && state.status !== "stopped") focus();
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

  function mouseCellFromEvent(event) {
    if (!surface || !event) return null;
    if (!isFiniteNumber(event.clientX) || !isFiniteNumber(event.clientY)) {
      return null;
    }
    let rect = null;
    try {
      rect = surface.getBoundingClientRect();
    } catch {
      rect = null;
    }
    if (!rect) return null;
    const x = (event.clientX - rect.left - TERMINAL_PAD_LEFT) / state.cellWidth;
    const y = (event.clientY - rect.top - TERMINAL_PAD_TOP) / state.cellHeight;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const col = Math.min(state.cols, Math.max(1, Math.floor(x) + 1));
    const row = Math.min(state.rows, Math.max(1, Math.floor(y) + 1));
    return { col, row };
  }

  function mouseModifiersFromEvent(event) {
    return {
      shift: event?.shiftKey === true,
      alt: event?.altKey === true,
      ctrl: event?.ctrlKey === true,
    };
  }

  function sendMouseReport(report) {
    if (typeof report !== "string" || report.length === 0) return false;
    if (state.destroyed || state.status === "stopped") return false;
    writeInputRaw(report);
    return true;
  }

  function onMouseDown(event) {
    if (state.destroyed || !event) return;
    const cell = mouseCellFromEvent(event);
    if (!cell) return;
    const button = event.button === 1 ? 1 : event.button === 2 ? 2 : 0;
    const report = emulator.mouseReport({
      type: "press",
      button,
      ...cell,
      ...mouseModifiersFromEvent(event),
    });
    if (!report) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    state.pressedMouseButton = button;
    state.lastMouseCell = `${button}|${cell.col},${cell.row}`;
    focus();
    sendMouseReport(report);
  }

  function onMouseMove(event) {
    if (state.destroyed || !event) return;
    const cell = mouseCellFromEvent(event);
    if (!cell) return;
    const pressed = state.pressedMouseButton;
    const key = `${pressed ?? "-"}|${cell.col},${cell.row}`;
    if (key === state.lastMouseCell) return;
    const report = emulator.mouseReport({
      type: "move",
      button: pressed ?? undefined,
      ...cell,
      ...mouseModifiersFromEvent(event),
    });
    if (!report) return;
    state.lastMouseCell = key;
    sendMouseReport(report);
  }

  function onMouseUp(event) {
    if (state.destroyed || !event) return;
    const pressed = state.pressedMouseButton;
    if (pressed === null) return;
    const cell = mouseCellFromEvent(event) ?? { col: 1, row: 1 };
    const report = emulator.mouseReport({
      type: "release",
      button: pressed,
      ...cell,
      ...mouseModifiersFromEvent(event),
    });
    state.pressedMouseButton = null;
    state.lastMouseCell = null;
    if (!report) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    sendMouseReport(report);
  }

  function onWheel(event) {
    if (state.destroyed || !event) return;
    const cell = mouseCellFromEvent(event);
    if (!cell) return;
    const deltaY = isFiniteNumber(event.deltaY) ? event.deltaY : 0;
    const deltaX = isFiniteNumber(event.deltaX) ? event.deltaX : 0;
    let wheel = null;
    if (deltaY !== 0) wheel = deltaY > 0 ? "down" : "up";
    else if (deltaX !== 0) wheel = deltaX > 0 ? "right" : "left";
    if (!wheel) return;
    const report = emulator.mouseReport({
      type: "wheel",
      wheel,
      ...cell,
      ...mouseModifiersFromEvent(event),
    });
    if (!report) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    sendMouseReport(report);
  }

  function onContextMenu(event) {
    if (state.destroyed || !event) return;
    const modes = emulator.getModes();
    const reporting =
      modes.mouseX10 || modes.mouseNormal || modes.mouseButton || modes.mouseAny;
    if (!reporting) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
  }

  function onSurfaceFocus() {
    if (state.destroyed || state.status === "stopped") return;
    const report = emulator.focusReport(true);
    if (report) writeInputRaw(report);
  }

  function onSurfaceBlur() {
    if (state.destroyed || state.status === "stopped") return;
    const report = emulator.focusReport(false);
    if (report) writeInputRaw(report);
  }

  function onKeyDown(event) {
    if (state.destroyed) return;
    // F11 alterna a tela cheia do terminal; em tela cheia, Esc sai dela (em
    // vez de mandar o ESC para a TUI). stopPropagation evita o handler do
    // contêiner tratar a mesma tecla duas vezes.
    if (event && event.key === "F11") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      toggleFullscreen();
      return;
    }
    if (state.fullscreen && event && event.key === "Escape") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      exitFullscreen();
      return;
    }
    const input = keyEventToInput(event);
    if (input === null) return;
    event.preventDefault();
    if (state.status === "stopped") return;
    writeInputRaw(input);
  }

  function onRootKeyDown(event) {
    if (state.destroyed || !event || typeof event.key !== "string") return;
    if (event.key === "F11") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      toggleFullscreen();
      return;
    }
    if (state.fullscreen && event.key === "Escape") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      exitFullscreen();
    }
  }

  function onFullscreenDocumentKey(event) {
    if (
      state.destroyed ||
      !state.fullscreen ||
      !event ||
      typeof event.key !== "string"
    )
      return;
    if (event.key === "F11") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      toggleFullscreen();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      exitFullscreen();
    }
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
    // Bracketed paste (`CSI ? 2004 h`): a TUI recebe o texto como uma colagem
    // única em vez de interpretar cada quebra de linha como Enter.
    if (emulator.getModes().bracketedPaste === true) {
      writeInputRaw("\x1b[200~");
      sendInput(text);
      writeInputRaw("\x1b[201~");
      return;
    }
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

  function isWithin(element, target) {
    if (!element || !target) return false;
    return (
      typeof element.contains === "function" && element.contains(target) === true
    );
  }

  function onDocumentClick(event) {
    if (state.destroyed || !surface) return;
    const target = event?.target ?? null;
    if (!target) return;
    // Clique dentro da área do terminal foca a superfície do terminal.
    if (isWithin(terminalWrap ?? surface, target)) {
      if (doc.activeElement !== surface) focus();
      return;
    }
    // Clique em outro controle do próprio bloco OpenCode (cabeçalho, logs,
    // inicialização) não devolve o foco ao Hub nem rouba o foco do controle.
    if (!isWithin(root, target)) {
      // Clique fora da área do terminal (no Hub): se o terminal ainda era o
      // elemento ativo, solta o foco. Elementos focáveis clicados fora já
      // recebem o foco do próprio navegador antes do evento de clique.
      if (doc.activeElement !== surface) return;
      if (typeof surface.blur !== "function") return;
      try {
        surface.blur();
      } catch {
        // best-effort: falha ao soltar o foco nunca derruba a tela
      }
    }
  }

  // ── Pasta de trabalho configurável ──────────────────────────────────────

  function syncCwdView() {
    if (!cwdPathEl && !cwdFeedbackEl && !chooseCwdGroup) return;
    if (root && !state.destroyed) {
      root.dataset.cwdState = state.cwd.isDefault ? "default" : "custom";
    }
    const display = formatCwdDisplay(state.cwd.cwd);
    if (cwdPathEl) {
      cwdPathEl.textContent = display;
      cwdPathEl.title = display;
      cwdPathEl.setAttribute("aria-label", `Pasta de trabalho: ${display}`);
    }
    if (resetCwdGroup) resetCwdGroup.hidden = state.cwd.isDefault;
    setButtonDisabled(chooseCwdGroup, state.cwdBusy);
    setButtonDisabled(resetCwdGroup, state.cwdBusy);
    if (restartCwdGroup) {
      restartCwdGroup.hidden = !state.cwdPendingRestart;
      setButtonDisabled(restartCwdGroup, state.cwdBusy || state.busy);
    }
    let tone = state.cwdFeedback?.tone ?? null;
    let text = state.cwdFeedback?.text ?? "";
    if (!text && state.cwd.warning) {
      tone = "warning";
      text = state.cwd.warning;
    }
    if (cwdFeedbackEl && cwdFeedbackText) {
      cwdFeedbackText.textContent = text;
      if (tone) cwdFeedbackEl.dataset.tone = tone;
      else delete cwdFeedbackEl.dataset.tone;
      cwdFeedbackEl.setAttribute("role", tone === "error" ? "alert" : "status");
      cwdFeedbackEl.hidden = !text;
    }
  }

  function setCwdFeedback(tone, text) {
    state.cwdFeedback = text ? { tone, text } : null;
    syncCwdView();
  }

  function adoptCwdState(raw) {
    const normalized = normalizeCwdPayload(raw);
    if (!normalized) return null;
    const previous = state.cwd.cwd;
    const running = state.startedOnce && state.status !== "stopped";
    state.cwd = normalized;
    state.cwdLoaded = true;
    const changed = normalized.cwd !== previous;
    if (running && changed) state.cwdPendingRestart = true;
    if (!running) state.cwdPendingRestart = false;
    syncCwdView();
    return {
      changed,
      running,
      pending: state.cwdPendingRestart,
      state: normalized,
    };
  }

  function clearCwdPendingAfterStart() {
    const wasPending = state.cwdPendingRestart;
    state.cwdPendingRestart = false;
    if (wasPending && state.cwdFeedback) {
      const text = state.cwdFeedback.text;
      if (
        text === OPENCODE_TEXTS.cwdChangedPending ||
        text === OPENCODE_TEXTS.cwdResetDonePending
      ) {
        state.cwdFeedback = null;
      }
    }
    syncCwdView();
  }

  async function refreshCwd() {
    if (state.destroyed || typeof invoke !== "function") return null;
    try {
      const response = await invoke(OPENCODE_COMMANDS.cwdGet);
      if (state.destroyed) return null;
      const payload = unwrapIpcData(response, OPENCODE_TEXTS.cwdError);
      const adopted = adoptCwdState(payload);
      return adopted ? adopted.state : null;
    } catch {
      // Falha ao consultar a pasta não impede o terminal de iniciar.
      return null;
    }
  }

  async function chooseCwd() {
    if (state.destroyed || state.cwdBusy) return false;
    if (typeof invoke !== "function") {
      setCwdFeedback("error", OPENCODE_TEXTS.integrationMissing);
      return false;
    }
    state.cwdBusy = true;
    setCwdFeedback("info", OPENCODE_TEXTS.cwdChoosing);
    try {
      const response = await invoke(OPENCODE_COMMANDS.pickCwd);
      if (state.destroyed) return false;
      const result = normalizePickCwdResult(
        unwrapIpcData(response, OPENCODE_TEXTS.cwdError),
      );
      state.cwdBusy = false;
      if (!result) {
        setCwdFeedback("error", OPENCODE_TEXTS.invalidResponse);
        return false;
      }
      const adopted = adoptCwdState(result.state);
      if (!adopted) {
        setCwdFeedback("error", OPENCODE_TEXTS.invalidResponse);
        return false;
      }
      if (result.canceled) {
        setCwdFeedback("info", OPENCODE_TEXTS.cwdCanceled);
        announce(OPENCODE_TEXTS.cwdCanceled);
        return false;
      }
      if (adopted.pending) {
        setCwdFeedback("warning", OPENCODE_TEXTS.cwdChangedPending);
      } else {
        setCwdFeedback("success", OPENCODE_TEXTS.cwdChanged);
      }
      announce(OPENCODE_TEXTS.cwdChanged);
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.cwdBusy = false;
        setCwdFeedback("error", errorMessageFrom(error, OPENCODE_TEXTS.cwdError));
      }
      return false;
    }
  }

  async function resetCwd() {
    if (state.destroyed || state.cwdBusy) return false;
    if (typeof invoke !== "function") {
      setCwdFeedback("error", OPENCODE_TEXTS.integrationMissing);
      return false;
    }
    state.cwdBusy = true;
    syncCwdView();
    try {
      const response = await invoke(OPENCODE_COMMANDS.resetCwd);
      if (state.destroyed) return false;
      const payload = unwrapIpcData(response, OPENCODE_TEXTS.cwdError);
      state.cwdBusy = false;
      const adopted = adoptCwdState(payload);
      if (!adopted) {
        setCwdFeedback("error", OPENCODE_TEXTS.invalidResponse);
        return false;
      }
      if (adopted.pending) {
        setCwdFeedback("warning", OPENCODE_TEXTS.cwdResetDonePending);
      } else {
        setCwdFeedback("success", OPENCODE_TEXTS.cwdResetDone);
      }
      announce(OPENCODE_TEXTS.cwdResetDone);
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.cwdBusy = false;
        setCwdFeedback("error", errorMessageFrom(error, OPENCODE_TEXTS.cwdError));
      }
      return false;
    }
  }

  function restartForCwd() {
    return restartSession();
  }

  // ── API e código executados ao iniciar o OpenCode ──────────────────────────

  function syncStartupInputs() {
    if (startupApiInput) startupApiInput.value = state.startup.api;
    if (startupCodeInput) startupCodeInput.value = state.startup.startup;
  }

  function syncStartupView() {
    if (!startupApiInput && !startupFeedbackEl && !startupSaveGroup) return;
    setButtonDisabled(startupSaveGroup, state.startupBusy);
    if (startupRestartGroup) {
      startupRestartGroup.hidden = !state.startupPendingRestart;
      setButtonDisabled(startupRestartGroup, state.startupBusy || state.busy);
    }
    const feedback = state.startupFeedback;
    if (startupFeedbackEl && startupFeedbackText) {
      startupFeedbackText.textContent = feedback?.text ?? "";
      if (feedback?.tone) startupFeedbackEl.dataset.tone = feedback.tone;
      else delete startupFeedbackEl.dataset.tone;
      startupFeedbackEl.setAttribute(
        "role",
        feedback?.tone === "error" ? "alert" : "status",
      );
      startupFeedbackEl.hidden = !feedback?.text;
    }
  }

  function setStartupFeedback(tone, text) {
    state.startupFeedback = text ? { tone, text } : null;
    syncStartupView();
  }

  function adoptStartupState(raw) {
    const normalized = normalizeStartupPayload(raw);
    if (!normalized) return null;
    const previous = state.startup;
    const running = state.startedOnce && state.status !== "stopped";
    state.startup = normalized;
    state.startupLoaded = true;
    const changed =
      normalized.api !== previous.api || normalized.startup !== previous.startup;
    if (running && changed) state.startupPendingRestart = true;
    if (!running) state.startupPendingRestart = false;
    syncStartupInputs();
    syncStartupView();
    return {
      changed,
      running,
      pending: state.startupPendingRestart,
      state: normalized,
    };
  }

  function clearStartupPendingAfterStart() {
    const wasPending = state.startupPendingRestart;
    state.startupPendingRestart = false;
    if (
      wasPending &&
      state.startupFeedback?.text === OPENCODE_TEXTS.startupChangedPending
    ) {
      state.startupFeedback = null;
    }
    syncStartupView();
  }

  async function refreshStartup() {
    if (state.destroyed || typeof invoke !== "function") return null;
    try {
      const response = await invoke(OPENCODE_COMMANDS.startupGet);
      if (state.destroyed) return null;
      const payload = unwrapIpcData(response, OPENCODE_TEXTS.startupError);
      const adopted = adoptStartupState(payload);
      return adopted ? adopted.state : null;
    } catch {
      // Falha ao consultar não impede o terminal de iniciar.
      return null;
    }
  }

  async function saveStartup() {
    if (state.destroyed || state.startupBusy) return false;
    if (typeof invoke !== "function") {
      setStartupFeedback("error", OPENCODE_TEXTS.integrationMissing);
      return false;
    }
    const validation = validateStartupForm(
      startupApiInput?.value ?? state.startup.api,
      startupCodeInput?.value ?? state.startup.startup,
    );
    if (!validation.ok) {
      setStartupFeedback("error", validation.error || OPENCODE_TEXTS.startupError);
      return false;
    }
    state.startupBusy = true;
    setStartupFeedback("info", OPENCODE_TEXTS.startupSaving);
    try {
      const response = await invoke(OPENCODE_COMMANDS.setStartup, {
        args: validation.values,
      });
      if (state.destroyed) return false;
      state.startupBusy = false;
      const payload = normalizeStartupPayload(
        unwrapIpcData(response, OPENCODE_TEXTS.startupError),
      );
      if (!payload) {
        setStartupFeedback("error", OPENCODE_TEXTS.invalidResponse);
        return false;
      }
      const adopted = adoptStartupState(payload);
      if (!adopted) {
        setStartupFeedback("error", OPENCODE_TEXTS.invalidResponse);
        return false;
      }
      if (adopted.pending) {
        setStartupFeedback("warning", OPENCODE_TEXTS.startupChangedPending);
      } else {
        setStartupFeedback("success", OPENCODE_TEXTS.startupSaved);
      }
      announce(OPENCODE_TEXTS.startupSaved);
      return true;
    } catch (error) {
      if (!state.destroyed) {
        state.startupBusy = false;
        setStartupFeedback(
          "error",
          errorMessageFrom(error, OPENCODE_TEXTS.startupError),
        );
      }
      return false;
    }
  }

  function restartForStartup() {
    return restartSession();
  }

  // ── Tela cheia do terminal (overlay + janela via backend) ────────────────

  function findShellElement() {
    try {
      return typeof doc.querySelector === "function"
        ? doc.querySelector("#app")
        : null;
    } catch {
      return null;
    }
  }

  function applyShellInertForFullscreen(active) {
    if (active) {
      const shell = findShellElement();
      fullscreenShell = shell;
      if (shell) {
        shellWasInert =
          typeof shell.hasAttribute === "function"
            ? shell.hasAttribute("inert")
            : false;
        shellAriaHiddenPrev =
          typeof shell.getAttribute === "function"
            ? shell.getAttribute("aria-hidden")
            : null;
        shell.setAttribute("inert", "");
        shell.setAttribute("aria-hidden", "true");
      }
      return;
    }
    if (fullscreenShell) {
      if (!shellWasInert) fullscreenShell.removeAttribute("inert");
      if (shellAriaHiddenPrev === null)
        fullscreenShell.removeAttribute("aria-hidden");
      else
        fullscreenShell.setAttribute("aria-hidden", shellAriaHiddenPrev);
    }
    fullscreenShell = null;
    shellWasInert = false;
    shellAriaHiddenPrev = null;
  }

  function updateFullscreenControl() {
    if (!root) return;
    root.dataset.fullscreen = state.fullscreen ? "true" : "false";
    const button = fullscreenGroup?.button;
    if (!button) return;
    const control = resolveFullscreenControl(state.fullscreen);
    const labelEl =
      typeof button.querySelector === "function"
        ? button.querySelector(".kolnd-btn-label")
        : null;
    if (labelEl) labelEl.textContent = control.label;
    else button.textContent = control.label;
    button.setAttribute("aria-label", control.ariaLabel);
    button.title = control.title;
  }

  function notifyWindowFullscreen(active) {
    if (typeof invoke !== "function") return;
    try {
      void Promise.resolve(
        invoke(OPENCODE_COMMANDS.fullscreen, {
          args: { active: active === true },
        }),
      ).catch(() => {});
    } catch {
      // o overlay de tela cheia continua funcional mesmo sem a janela real
    }
  }

  function resizeAfterFullscreenChange() {
    syncDimensions();
    scheduleResize();
  }

  function leaveFullscreenDom() {
    doc.removeEventListener("keydown", onFullscreenDocumentKey, true);
    if (root) {
      root.classList.remove("kolnd-opencode--fullscreen");
      const home = fullscreenHome;
      fullscreenHome = null;
      if (home && home.parent) {
        if (
          typeof home.parent.insertBefore === "function" &&
          home.nextSibling &&
          home.nextSibling.parentNode === home.parent
        ) {
          home.parent.insertBefore(root, home.nextSibling);
        } else if (typeof home.parent.append === "function") {
          home.parent.append(root);
        }
      } else if (
        home &&
        !home.parent &&
        root.parentNode &&
        typeof root.remove === "function"
      ) {
        root.remove();
      }
    }
    fullscreenHome = null;
    applyShellInertForFullscreen(false);
    updateFullscreenControl();
  }

  function enterFullscreen() {
    if (state.destroyed || !root || state.fullscreen) return false;
    const parent = root.parentNode;
    const nextSibling = root.nextSibling ?? null;
    fullscreenHome = { parent, nextSibling };
    state.fullscreen = true;
    root.classList.add("kolnd-opencode--fullscreen");
    if (doc.body && doc.body !== root.parentNode) doc.body.append(root);
    applyShellInertForFullscreen(true);
    updateFullscreenControl();
    doc.addEventListener("keydown", onFullscreenDocumentKey, true);
    notifyWindowFullscreen(true);
    resizeAfterFullscreenChange();
    focus();
    announce(OPENCODE_TEXTS.fullscreenEntered);
    return true;
  }

  function closeFullscreen(options = {}) {
    const {
      focusTerminal = true,
      shouldAnnounce = true,
      notify = true,
    } = options;
    if (state.destroyed || !state.fullscreen) return false;
    state.fullscreen = false;
    leaveFullscreenDom();
    if (notify) notifyWindowFullscreen(false);
    resizeAfterFullscreenChange();
    if (focusTerminal) focus();
    if (shouldAnnounce) announce(OPENCODE_TEXTS.fullscreenExited);
    return true;
  }

  function exitFullscreen() {
    return closeFullscreen();
  }

  function toggleFullscreen() {
    if (state.destroyed) return false;
    return state.fullscreen ? closeFullscreen() : enterFullscreen();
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
    const commandNote = createEl("p", "kolnd-opencode__command");
    commandNote.append(
      createEl(
        "span",
        "kolnd-opencode__command-prefix",
        OPENCODE_TEXTS.commandPrefix,
      ),
      createEl(
        "code",
        "kolnd-opencode__command-code",
        OPENCODE_DEFAULT_COMMAND,
      ),
    );
    commandNote.setAttribute("aria-label", OPENCODE_TEXTS.commandAria);
    headingWrap.append(headingEl, subtitle, commandNote);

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
      ariaLabel: OPENCODE_TEXTS.startAria,
      onClick: () => {
        void startSession();
      },
    });
    if (startGroup.button) {
      startGroup.button.dataset.opencodeAction = "open-powershell";
      startGroup.button.title = OPENCODE_TEXTS.startTitle;
    }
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
    restartGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.restart,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.restartLabel,
      onClick: () => {
        void restartSession();
      },
    });
    if (restartGroup.button) {
      restartGroup.button.dataset.opencodeAction = "restart";
    }
    restartGroup.hidden = true;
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
    fullscreenGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.fullscreenEnter,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.fullscreenEnterLabel,
      onClick: () => toggleFullscreen(),
    });
    if (fullscreenGroup.button) {
      fullscreenGroup.button.dataset.opencodeAction = "fullscreen";
    }
    actions.append(
      startGroup,
      stopGroup,
      retryGroup,
      restartGroup,
      logsToggleGroup,
      fullscreenGroup,
    );
    header.append(headingWrap, statusBadge, actions);

    const workspace = createEl("div", "kolnd-opencode__workspace");
    workspace.setAttribute("role", "group");
    workspace.setAttribute("aria-label", OPENCODE_TEXTS.cwdLabel);
    const cwdLabel = createEl(
      "span",
      "kolnd-opencode__workspace-label",
      OPENCODE_TEXTS.cwdLabel,
    );
    cwdPathEl = createEl(
      "span",
      "kolnd-opencode__cwd-path",
      OPENCODE_TEXTS.cwdUnknown,
    );
    const cwdActions = createEl("div", "kolnd-opencode__cwd-actions");
    chooseCwdGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.cwdChoose,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.cwdChooseLabel,
      onClick: () => {
        void chooseCwd();
      },
    });
    if (chooseCwdGroup.button) {
      chooseCwdGroup.button.dataset.opencodeAction = "choose-cwd";
    }
    resetCwdGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.cwdReset,
      variant: "ghost",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.cwdResetLabel,
      onClick: () => {
        void resetCwd();
      },
    });
    if (resetCwdGroup.button) {
      resetCwdGroup.button.dataset.opencodeAction = "reset-cwd";
    }
    cwdActions.append(chooseCwdGroup, resetCwdGroup);
    cwdFeedbackEl = createEl("div", "kolnd-opencode__cwd-feedback");
    cwdFeedbackEl.setAttribute("role", "status");
    cwdFeedbackEl.setAttribute("aria-live", "polite");
    cwdFeedbackEl.setAttribute("aria-atomic", "true");
    cwdFeedbackEl.hidden = true;
    cwdFeedbackText = createEl("span", "kolnd-opencode__cwd-feedback-text");
    restartCwdGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.cwdRestart,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.cwdRestartLabel,
      onClick: () => {
        void restartForCwd();
      },
    });
    if (restartCwdGroup.button) {
      restartCwdGroup.button.dataset.opencodeAction = "restart-cwd";
    }
    restartCwdGroup.hidden = true;
    cwdFeedbackEl.append(cwdFeedbackText, restartCwdGroup);
    workspace.append(cwdLabel, cwdPathEl, cwdActions, cwdFeedbackEl);

    const startupPanel = createEl(
      "section",
      "kolnd-opencode__startup",
    );
    startupPanel.setAttribute("aria-label", OPENCODE_TEXTS.startupTitle);
    startupPanel.append(
      createEl("h3", "kolnd-opencode__startup-title", OPENCODE_TEXTS.startupTitle),
      createEl("p", "kolnd-opencode__startup-hint", OPENCODE_TEXTS.startupHint),
    );
    const apiField = createEl("label", "kolnd-opencode__field");
    apiField.htmlFor = `kolnd-opencode-api-${componentId}`;
    apiField.append(
      createEl("span", "kolnd-opencode__field-label", OPENCODE_TEXTS.startupApiLabel),
    );
    startupApiInput = createEl("input", "kolnd-opencode__input");
    startupApiInput.id = `kolnd-opencode-api-${componentId}`;
    startupApiInput.type = "text";
    startupApiInput.placeholder = OPENCODE_TEXTS.startupApiPlaceholder;
    startupApiInput.autocomplete = "off";
    startupApiInput.spellcheck = false;
    startupApiInput.setAttribute("aria-label", OPENCODE_TEXTS.startupApiAria);
    startupApiInput.addEventListener("input", () => {
      if (state.startupFeedback?.tone === "error") setStartupFeedback(null, "");
    });
    apiField.append(startupApiInput);
    const codeField = createEl("label", "kolnd-opencode__field");
    codeField.htmlFor = `kolnd-opencode-startup-${componentId}`;
    codeField.append(
      createEl("span", "kolnd-opencode__field-label", OPENCODE_TEXTS.startupCodeLabel),
    );
    startupCodeInput = createEl("input", "kolnd-opencode__input");
    startupCodeInput.id = `kolnd-opencode-startup-${componentId}`;
    startupCodeInput.type = "text";
    startupCodeInput.placeholder = OPENCODE_TEXTS.startupCodePlaceholder;
    startupCodeInput.autocomplete = "off";
    startupCodeInput.spellcheck = false;
    startupCodeInput.setAttribute("aria-label", OPENCODE_TEXTS.startupCodeAria);
    startupCodeInput.addEventListener("input", () => {
      if (state.startupFeedback?.tone === "error") setStartupFeedback(null, "");
    });
    codeField.append(startupCodeInput);
    const startupActions = createEl("div", "kolnd-opencode__startup-actions");
    startupSaveGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.startupSave,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.startupSaveAria,
      onClick: () => {
        void saveStartup();
      },
    });
    if (startupSaveGroup.button) {
      startupSaveGroup.button.dataset.opencodeAction = "save-startup";
    }
    startupFeedbackEl = createEl("div", "kolnd-opencode__startup-feedback");
    startupFeedbackEl.setAttribute("role", "status");
    startupFeedbackEl.setAttribute("aria-live", "polite");
    startupFeedbackEl.setAttribute("aria-atomic", "true");
    startupFeedbackEl.hidden = true;
    startupFeedbackText = createEl(
      "span",
      "kolnd-opencode__startup-feedback-text",
    );
    startupRestartGroup = createButton({
      doc,
      label: OPENCODE_TEXTS.cwdRestart,
      variant: "secondary",
      size: "sm",
      ariaLabel: OPENCODE_TEXTS.startupRestartAria,
      onClick: () => {
        void restartForStartup();
      },
    });
    if (startupRestartGroup.button) {
      startupRestartGroup.button.dataset.opencodeAction = "restart-startup";
    }
    startupRestartGroup.hidden = true;
    startupFeedbackEl.append(startupFeedbackText, startupRestartGroup);
    startupActions.append(startupSaveGroup, startupFeedbackEl);
    startupPanel.append(apiField, codeField, startupActions);

    liveRegion = createEl("p", "kolnd-opencode__live sr-only");
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");

    errorBanner = createEl("div", "kolnd-opencode__error");
    errorBanner.setAttribute("role", "alert");
    errorBanner.hidden = true;
    errorText = createEl("p", "kolnd-opencode__error-text");
    errorBanner.append(errorText);

    terminalWrap = createEl("div", "kolnd-opencode__terminal");
    surface = createEl("div", "kolnd-terminal");
    surface.tabIndex = 0;
    surface.setAttribute("role", "group");
    surface.setAttribute("aria-label", OPENCODE_TEXTS.terminalLabel);
    measureEl = createEl("span", "kolnd-terminal__measure", "MMMMMMMMMM");
    measureEl.setAttribute("aria-hidden", "true");
    rowsHost = createEl("div", "kolnd-terminal__rows");
    rowsHost.setAttribute("aria-hidden", "false");
    cursorEl = createEl("div", "kolnd-terminal__cursor");
    cursorEl.setAttribute("aria-hidden", "true");
    cursorEl.hidden = true;
    surface.append(measureEl, rowsHost, cursorEl);
    surface.addEventListener("keydown", onKeyDown);
    surface.addEventListener("paste", onPaste);
    surface.addEventListener("mousedown", onMouseDown);
    surface.addEventListener("mousemove", onMouseMove);
    surface.addEventListener("mouseup", onMouseUp);
    surface.addEventListener("wheel", onWheel);
    surface.addEventListener("contextmenu", onContextMenu);
    surface.addEventListener("focus", onSurfaceFocus);
    surface.addEventListener("blur", onSurfaceBlur);
    surface.addEventListener("click", () => focus());
    root.addEventListener("keydown", onRootKeyDown);
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("click", onDocumentClick);
    }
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

    root.append(
      header,
      workspace,
      startupPanel,
      liveRegion,
      errorBanner,
      terminalWrap,
      logPanel,
    );
    updateFullscreenControl();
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
      await refreshCwd();
      if (state.destroyed) return false;
      await refreshStartup();
      if (state.destroyed) return false;
      const started = await startSession();
      if (firstActivation && started && !state.destroyed) focus();
      return started;
    }
    syncDimensions();
    return true;
  }

  function deactivate() {
    state.active = false;
    if (state.fullscreen) {
      closeFullscreen({
        focusTerminal: false,
        shouldAnnounce: false,
        notify: true,
      });
    }
    return true;
  }

  function destroy({ stopSession: shouldStop = true } = {}) {
    if (state.destroyed) return;
    const wasFullscreen = state.fullscreen;
    state.destroyed = true;
    if (wasFullscreen) {
      state.fullscreen = false;
      leaveFullscreenDom();
      notifyWindowFullscreen(false);
    }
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
      surface.removeEventListener("mousedown", onMouseDown);
      surface.removeEventListener("mousemove", onMouseMove);
      surface.removeEventListener("mouseup", onMouseUp);
      surface.removeEventListener("wheel", onWheel);
      surface.removeEventListener("contextmenu", onContextMenu);
      surface.removeEventListener("focus", onSurfaceFocus);
      surface.removeEventListener("blur", onSurfaceBlur);
    }
    if (root) root.removeEventListener("keydown", onRootKeyDown);
    if (typeof doc.removeEventListener === "function") {
      doc.removeEventListener("click", onDocumentClick);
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
    restartGroup = null;
    logsToggleGroup = null;
    fullscreenGroup = null;
    cwdPathEl = null;
    cwdFeedbackEl = null;
    cwdFeedbackText = null;
    startupApiInput = null;
    startupCodeInput = null;
    startupFeedbackEl = null;
    startupFeedbackText = null;
    startupRestartGroup = null;
    startupSaveGroup = null;
    chooseCwdGroup = null;
    resetCwdGroup = null;
    restartCwdGroup = null;
    logPanel = null;
    logList = null;
    copyLogsGroup = null;
    clearLogsGroup = null;
    terminalWrap = null;
    surface = null;
    measureEl = null;
    rowsHost = null;
    cursorEl = null;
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
    refreshCwd,
    chooseCwd,
    resetCwd,
    restartForCwd,
    refreshStartup,
    saveStartup,
    restartForStartup,
    enterFullscreen,
    exitFullscreen,
    toggleFullscreen,
    isFullscreen: () => state.fullscreen,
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
      cwd: { ...state.cwd },
      cwdLoaded: state.cwdLoaded,
      cwdBusy: state.cwdBusy,
      cwdPendingRestart: state.cwdPendingRestart,
      cwdFeedback: state.cwdFeedback ? { ...state.cwdFeedback } : null,
      startup: { ...state.startup },
      startupLoaded: state.startupLoaded,
      startupBusy: state.startupBusy,
      startupPendingRestart: state.startupPendingRestart,
      startupFeedback: state.startupFeedback
        ? { ...state.startupFeedback }
        : null,
      fullscreen: state.fullscreen,
      defaultCommand: OPENCODE_DEFAULT_COMMAND,
      cellWidth: state.cellWidth,
      cellHeight: state.cellHeight,
    }),
    destroy,
  };
}
