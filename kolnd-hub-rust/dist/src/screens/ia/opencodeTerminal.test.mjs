// Testes de lógica pura do terminal OpenCode / Kolnd-IA (Task 23).

import test from "node:test";
import assert from "node:assert/strict";

import {
  OPENCODE_COMMANDS,
  OPENCODE_DEFAULT_COMMAND,
  OPENCODE_DEFAULT_COLS,
  OPENCODE_DEFAULT_ROWS,
  OPENCODE_EVENTS,
  OPENCODE_STATUSES,
  OPENCODE_TEXTS,
  chunkInputText,
  createTauriInvoke,
  extractEventPayload,
  fitTerminalDimensions,
  formatCwdDisplay,
  formatLogLevel,
  formatLogTime,
  formatLogsForCopy,
  keyEventToInput,
  listenTauriEvent,
  normalizeCwdPayload,
  normalizePasteText,
  normalizePickCwdResult,
  normalizeTerminalDataPayload,
  normalizeTerminalLogEntry,
  normalizeTerminalSnapshot,
  normalizeTerminalStatusPayload,
  normalizeStartupPayload,
  validateStartupForm,
  resolveFullscreenControl,
  resolveTerminalView,
  unwrapIpcData,
} from "./opencodeTerminal.mjs";

test("contrato fixo de comandos, eventos e textos", () => {
  assert.deepEqual(OPENCODE_COMMANDS, {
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
  assert.deepEqual(OPENCODE_EVENTS, {
    data: "kolnd-ia:data",
    status: "kolnd-ia:status",
    exit: "kolnd-ia:exit",
    log: "kolnd-ia:log",
  });
  assert.deepEqual(
    [...OPENCODE_STATUSES],
    ["starting", "ready", "error", "stopped"],
  );
  assert.equal(OPENCODE_DEFAULT_COMMAND, "opencode.cmd");
  assert.equal(OPENCODE_TEXTS.title, "OpenCode");
  assert.match(OPENCODE_TEXTS.start, /PowerShell/);
  assert.match(OPENCODE_TEXTS.start, /OpenCode/);
  assert.match(OPENCODE_TEXTS.startAria, /opencode\.cmd/);
  assert.match(OPENCODE_TEXTS.commandAria, /opencode\.cmd/);
  assert.equal(OPENCODE_TEXTS.commandPrefix, "Comando padrão: ");
});

test("normalizeStartupPayload e validateStartupForm espelham o backend", () => {
  assert.deepEqual(
    normalizeStartupPayload({ api: "a/b", startup: "ok", extra: 1 }),
    { api: "a/b", startup: "ok" },
  );
  assert.deepEqual(normalizeStartupPayload({ api: "", startup: "" }), {
    api: "",
    startup: "",
  });
  assert.equal(normalizeStartupPayload({ api: 1, startup: "" }), null);
  assert.equal(normalizeStartupPayload({ api: "a/b" }), null);
  assert.equal(normalizeStartupPayload(null), null);

  assert.deepEqual(validateStartupForm("  coarena/modelo  ", "  ok  "), {
    ok: true,
    error: null,
    field: null,
    values: { api: "coarena/modelo", startup: "ok" },
  });
  assert.equal(validateStartupForm("", "").ok, true);
  assert.equal(validateStartupForm('{"model":"a/b"}', "").ok, true);
  for (const invalid of [
    "modelo invalido",
    "modelo\"x",
    "-flag",
    "https://api.example/v1",
    "[1,2]",
    "{invalido",
    "{\"model\":\"a\\u0000b\"}",
    "!!!",
  ]) {
    const result = validateStartupForm(invalid, "");
    assert.equal(result.ok, false, `API inválida aceita: ${invalid}`);
    assert.equal(result.field, "api");
  }
  assert.equal(validateStartupForm(123, null).ok, true);
  assert.equal(validateStartupForm("a".repeat(2001), "").ok, false);
  assert.equal(validateStartupForm("a".repeat(201), "").ok, false);
  const longJson = `{"x":"${"a".repeat(2000)}"}`
  assert.equal(validateStartupForm(longJson, "").ok, false);
  const longCode = "a".repeat(1001);
  assert.equal(validateStartupForm("", longCode).ok, false);
  assert.equal(validateStartupForm("", longCode).field, "startup");
  assert.equal(validateStartupForm("", "linha\nquebrada").ok, false);
  assert.equal(validateStartupForm("", "linha\nquebrada").field, "startup");
  assert.equal(validateStartupForm("", "tab\there").ok, false);
  assert.equal(validateStartupForm("a/b", "  ").values.startup, "");
});

test("normalizeTerminalStatusPayload valida tipo e limites", () => {
  assert.deepEqual(normalizeTerminalStatusPayload({ status: "ready" }), {
    status: "ready",
    message: null,
    pid: null,
    opencodeAvailable: null,
  });
  assert.deepEqual(
    normalizeTerminalStatusPayload({
      status: "error",
      message: "  aviso  ",
      pid: 12.9,
      opencodeAvailable: false,
    }),
    { status: "error", message: "aviso", pid: 12, opencodeAvailable: false },
  );
  assert.equal(normalizeTerminalStatusPayload({ status: "outro" }), null);
  assert.equal(normalizeTerminalStatusPayload(null), null);
  assert.equal(normalizeTerminalStatusPayload("ready"), null);
});

test("normalizeTerminalDataPayload aceita string ou { data }", () => {
  assert.equal(normalizeTerminalDataPayload("abc"), "abc");
  assert.equal(normalizeTerminalDataPayload({ data: "xyz" }), "xyz");
  assert.equal(normalizeTerminalDataPayload({ data: 1 }), null);
  assert.equal(normalizeTerminalDataPayload(null), null);
  assert.equal(extractEventPayload({ payload: { data: "k" } }).data, "k");
  assert.equal(extractEventPayload({ data: "k" }).data, "k");
});

test("normalizeTerminalLogEntry e formatação de logs", () => {
  assert.deepEqual(
    normalizeTerminalLogEntry({
      timestamp: "2026-12-16T12:34:56.000Z",
      level: "warn",
      message: " aviso ",
    }),
    { timestamp: "2026-12-16T12:34:56.000Z", level: "warn", message: "aviso" },
  );
  assert.deepEqual(
    normalizeTerminalLogEntry({ level: "lixo", message: "ok" }),
    {
      timestamp: "",
      level: "info",
      message: "ok",
    },
  );
  assert.equal(normalizeTerminalLogEntry({ message: "   " }), null);
  assert.equal(normalizeTerminalLogEntry(null), null);
  assert.equal(formatLogLevel("warn"), "AVISO");
  assert.equal(formatLogLevel("error"), "ERRO");
  assert.equal(formatLogLevel("x"), "INFO");
  assert.match(
    formatLogTime("2026-12-16T12:34:56.000Z"),
    /^\d{2}:\d{2}:\d{2}$/,
  );
  assert.equal(formatLogTime("inválido"), "");
  const copy = formatLogsForCopy([
    { timestamp: "2026-12-16T12:00:00.000Z", level: "info", message: "um" },
    { message: "dois" },
  ]);
  assert.match(copy, /\[INFO\] um/);
  assert.match(copy, /\[INFO\] dois/);
  assert.equal(formatLogsForCopy(null), "");
});

test("normalizeTerminalSnapshot aplica defaults seguros", () => {
  const snapshot = normalizeTerminalSnapshot({
    status: "ready",
    cols: 100,
    rows: 40,
    pid: 5,
    opencodeAvailable: true,
    message: null,
    logs: [{ message: "ok" }, { message: "" }],
    output: "> ",
  });
  assert.deepEqual(snapshot, {
    status: "ready",
    cols: 100,
    rows: 40,
    pid: 5,
    opencodeAvailable: true,
    message: null,
    logs: [{ timestamp: "", level: "info", message: "ok" }],
    output: "> ",
  });
  const fallback = normalizeTerminalSnapshot({
    status: "x",
    cols: 1,
    rows: 999,
    pid: -1,
  });
  assert.equal(fallback.status, "stopped");
  assert.equal(fallback.cols, OPENCODE_DEFAULT_COLS);
  assert.equal(fallback.rows, OPENCODE_DEFAULT_ROWS);
  assert.equal(fallback.pid, null);
  assert.equal(fallback.output, "");
  assert.equal(normalizeTerminalSnapshot(null), null);
});

test("unwrapIpcData valida o envelope e lança mensagem segura", () => {
  assert.deepEqual(unwrapIpcData({ success: true, data: { a: 1 } }), { a: 1 });
  assert.throws(() => unwrapIpcData(null), /Resposta inválida/);
  assert.throws(
    () => unwrapIpcData({ success: false, error: {} }),
    /Não foi possível concluir/,
  );
  assert.throws(
    () => unwrapIpcData({ success: false, error: { message: "falha local" } }),
    /falha local/,
  );
});

test("resolveTerminalView define rótulo, tom e ações por status", () => {
  const expected = {
    starting: {
      label: OPENCODE_TEXTS.starting,
      tone: "warning",
      canStop: true,
    },
    ready: { label: OPENCODE_TEXTS.ready, tone: "success", canStop: true },
    error: { label: OPENCODE_TEXTS.error, tone: "danger", showRetry: true },
    stopped: { label: OPENCODE_TEXTS.stopped, tone: "neutral", canStart: true },
  };
  for (const [status, fields] of Object.entries(expected)) {
    const view = resolveTerminalView({ status, message: "m" });
    assert.equal(view.statusId, status);
    for (const [key, value] of Object.entries(fields))
      assert.equal(view[key], value);
    assert.equal(view.message, "m");
  }
  const ready = resolveTerminalView("ready");
  assert.equal(ready.canStart, false);
  assert.equal(ready.showRetry, false);
  assert.equal(ready.showBanner, false);
  const error = resolveTerminalView({
    status: "error",
    message: "opencode ausente",
  });
  assert.equal(error.showBanner, true);
  assert.equal(error.canStart, true);
  assert.equal(error.canStop, true);
  const stopped = resolveTerminalView(null);
  assert.equal(stopped.statusId, "stopped");
  assert.equal(stopped.showStop, false);
});

test("fitTerminalDimensions calcula colunas/linhas e aplica clamp/fallback", () => {
  assert.deepEqual(
    fitTerminalDimensions({
      width: 800,
      height: 420,
      charWidth: 8,
      lineHeight: 20,
    }),
    { cols: 100, rows: 21 },
  );
  assert.deepEqual(
    fitTerminalDimensions({
      width: 10,
      height: 10,
      charWidth: 8,
      lineHeight: 20,
    }),
    { cols: 20, rows: 5 },
  );
  assert.deepEqual(
    fitTerminalDimensions({
      width: 99999,
      height: 99999,
      charWidth: 1,
      lineHeight: 1,
    }),
    { cols: 500, rows: 200 },
  );
  assert.deepEqual(
    fitTerminalDimensions({
      width: 0,
      height: 0,
      charWidth: 8,
      lineHeight: 20,
      fallbackCols: 111,
      fallbackRows: 33,
    }),
    { cols: 111, rows: 33 },
  );
  assert.deepEqual(fitTerminalDimensions(), {
    cols: OPENCODE_DEFAULT_COLS,
    rows: OPENCODE_DEFAULT_ROWS,
  });
});

test("keyEventToInput mapeia teclas, setas, Ctrl e Alt", () => {
  assert.equal(keyEventToInput({ key: "a" }), "a");
  assert.equal(keyEventToInput({ key: "Enter" }), "\r");
  assert.equal(keyEventToInput({ key: "Backspace" }), "\x7f");
  assert.equal(keyEventToInput({ key: "Tab" }), "\t");
  assert.equal(keyEventToInput({ key: "Tab", shiftKey: true }), "\x1b[Z");
  assert.equal(keyEventToInput({ key: "Escape" }), "\x1b");
  assert.equal(keyEventToInput({ key: "ArrowUp" }), "\x1b[A");
  assert.equal(keyEventToInput({ key: "ArrowDown" }), "\x1b[B");
  assert.equal(keyEventToInput({ key: "ArrowRight" }), "\x1b[C");
  assert.equal(keyEventToInput({ key: "ArrowLeft" }), "\x1b[D");
  assert.equal(keyEventToInput({ key: "PageUp" }), "\x1b[5~");
  assert.equal(keyEventToInput({ key: "F5" }), "\x1b[15~");
  assert.equal(keyEventToInput({ key: "c", ctrlKey: true }), "\x03");
  assert.equal(keyEventToInput({ key: "D", ctrlKey: true }), "\x04");
  assert.equal(keyEventToInput({ key: " ", ctrlKey: true }), "\x00");
  assert.equal(keyEventToInput({ key: "x", altKey: true }), "\x1bx");
  assert.equal(keyEventToInput({ key: "ArrowUp", altKey: true }), "\x1b\x1b[A");
  assert.equal(keyEventToInput({ key: "a", metaKey: true }), null);
  // Ctrl+V fica para o evento nativo de colagem (sem enviar 0x16).
  assert.equal(keyEventToInput({ key: "v", ctrlKey: true }), null);
  assert.equal(keyEventToInput({ key: "V", ctrlKey: true, shiftKey: true }), null);
  assert.equal(keyEventToInput({ key: "Process" }), null);
  assert.equal(keyEventToInput({ key: "a", isComposing: true }), null);
  assert.equal(keyEventToInput({ key: "Dead" }), null);
  assert.equal(keyEventToInput(null), null);
});

test("normalizePasteText e chunkInputText preservam conteúdo e limites", () => {
  assert.equal(normalizePasteText("a\r\nb\nc\rd"), "a\rb\rc\rd");
  assert.equal(normalizePasteText("a\u0000b"), "ab");
  assert.equal(normalizePasteText(12), "");
  assert.deepEqual(chunkInputText("abcdef", 4), ["abcd", "ef"]);
  assert.deepEqual(chunkInputText("", 4), []);
  assert.deepEqual(chunkInputText("😀😀", 1), ["😀", "😀"]);
  assert.deepEqual(chunkInputText("abc", 0), ["abc"]);
});

test("helpers do Tauri 2 aceitam invoke/listen injetados e ausentes", () => {
  const calls = [];
  const globalInvoke = createTauriInvoke({
    __TAURI__: {
      core: {
        invoke: async (command, args) => (calls.push([command, args]), "ok"),
      },
    },
  });
  assert.equal(typeof globalInvoke, "function");
  const internalInvoke = createTauriInvoke({
    __TAURI_INTERNALS__: { invoke: async () => 42 },
  });
  assert.equal(typeof internalInvoke, "function");
  assert.equal(createTauriInvoke({}), null);

  let received = null;
  const unsubscribe = listenTauriEvent(
    {
      __TAURI__: {
        event: {
          listen: (name, handler) => {
            received = name;
            handler({ payload: { data: "oi" } });
            return () => {};
          },
        },
      },
    },
    "kolnd-ia:data",
    (event) => {
      assert.equal(event.payload.data, "oi");
    },
  );
  assert.equal(received, "kolnd-ia:data");
  assert.equal(typeof unsubscribe, "function");
  assert.equal(
    listenTauriEvent({}, "x", () => {}),
    null,
  );
});

test("normalizeCwdPayload/normalizePickCwdResult validam pasta e cancelamento", () => {
  assert.equal(normalizeCwdPayload(null), null);
  assert.equal(normalizeCwdPayload("C:\\\\Pasta"), null);
  assert.equal(normalizeCwdPayload({ cwd: 1, isDefault: true }), null);
  assert.equal(normalizeCwdPayload({ cwd: "C:\\\\Pasta" }), null);
  assert.deepEqual(
    normalizeCwdPayload({
      cwd: "  C:\\\\Pasta ção  ",
      defaultCwd: "  C:\\\\Users\\\\x  ",
      isDefault: false,
      warning: "  Aviso  ",
    }),
    {
      cwd: "C:\\\\Pasta ção",
      defaultCwd: "C:\\\\Users\\\\x",
      isDefault: false,
      warning: "Aviso",
    },
  );
  assert.deepEqual(
    normalizeCwdPayload({
      cwd: "C:\\\\Users\\\\x",
      isDefault: true,
      warning: "   ",
    }),
    {
      cwd: "C:\\\\Users\\\\x",
      defaultCwd: "",
      isDefault: true,
      warning: null,
    },
  );
  assert.equal(normalizePickCwdResult(null), null);
  assert.equal(normalizePickCwdResult({ cwd: "C:\\\\x", isDefault: true }), null);
  assert.equal(
    normalizePickCwdResult({ canceled: "nao", cwd: "C:\\\\x", isDefault: true }),
    null,
  );
  assert.equal(normalizePickCwdResult({ canceled: false, cwd: 1, isDefault: true }), null);
  assert.deepEqual(
    normalizePickCwdResult({
      canceled: true,
      cwd: "C:\\\\Users\\\\x",
      defaultCwd: "C:\\\\Users\\\\x",
      isDefault: true,
    }),
    {
      canceled: true,
      state: {
        cwd: "C:\\\\Users\\\\x",
        defaultCwd: "C:\\\\Users\\\\x",
        isDefault: true,
        warning: null,
      },
    },
  );
});

test("formatCwdDisplay e resolveFullscreenControl tem fallbacks acessiveis", () => {
  assert.equal(formatCwdDisplay("  C:\\\\Pasta  "), "C:\\\\Pasta");
  assert.equal(formatCwdDisplay(""), OPENCODE_TEXTS.cwdUnknown);
  assert.equal(formatCwdDisplay("   "), OPENCODE_TEXTS.cwdUnknown);
  assert.equal(formatCwdDisplay(null), OPENCODE_TEXTS.cwdUnknown);
  assert.equal(formatCwdDisplay(42), OPENCODE_TEXTS.cwdUnknown);

  const enter = resolveFullscreenControl(false);
  assert.equal(enter.label, OPENCODE_TEXTS.fullscreenEnter);
  assert.equal(enter.ariaLabel, OPENCODE_TEXTS.fullscreenEnterLabel);
  assert.match(enter.title, /F11/);
  const exit = resolveFullscreenControl(true);
  assert.equal(exit.label, OPENCODE_TEXTS.fullscreenExit);
  assert.equal(exit.ariaLabel, OPENCODE_TEXTS.fullscreenExitLabel);
  assert.match(exit.title, /Esc/);
});
