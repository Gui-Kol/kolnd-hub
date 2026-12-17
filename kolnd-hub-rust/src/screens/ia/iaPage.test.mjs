// Testes de lógica pura da página IA (Task 22: sub-abas e launcher validado).

import test from "node:test";
import assert from "node:assert/strict";

import {
  IA_ABSOLEM_DEFAULTS,
  IA_ABSOLEM_EVENTS,
  IA_ABSOLEM_TEXTS,
  IA_DEFAULT_TAB,
  IA_OPENCODE_TEXTS,
  IA_TABS,
  IA_TAB_IDS,
  absolemOriginLabel,
  buildAbsolemLaunchArgs,
  createTauriInvoke,
  extractAbsolemState,
  extractIaEventPayload,
  firstErrorText,
  formatAbsolemStartedAt,
  getIaTab,
  iaTabAriaLabel,
  normalizeAbsolemState,
  normalizeIaTab,
  parseValidatedLaunchArgs,
  resolveAbsolemStatus,
  resolveIaTab,
  resolveIaTabNavigation,
  unwrapIpcResponse,
  utf8ByteLength,
  validateAndLaunchAbsolem,
} from "./iaPage.mjs";

test("sub-abas da IA seguem a ordem Absolem e OpenCode", () => {
  assert.deepEqual(IA_TAB_IDS, ["absolem", "opencode"]);
  assert.deepEqual(
    IA_TABS.map((tab) => tab.id),
    ["absolem", "opencode"],
  );
  assert.equal(IA_TABS[0].label, "Absolem");
  assert.equal(IA_TABS[1].label, "OpenCode");
  assert.equal(IA_TABS[1].description, "Terminal integrado");
  assert.equal(IA_DEFAULT_TAB, "absolem");
  assert.equal(IA_OPENCODE_TEXTS.title, "OpenCode");
  assert.equal(IA_OPENCODE_TEXTS.subtitle, "Terminal integrado (PowerShell)");
  assert.equal(IA_ABSOLEM_TEXTS.title, "Absolem");
});

test("resolveIaTab/normalizeIaTab aceitam apenas absolem e opencode", () => {
  assert.equal(resolveIaTab("absolem"), "absolem");
  assert.equal(resolveIaTab(" OPENCODE "), "opencode");
  assert.equal(resolveIaTab("kolnd-ia"), null);
  assert.equal(resolveIaTab(null), null);
  assert.equal(normalizeIaTab("opencode"), "opencode");
  assert.equal(normalizeIaTab("lixo"), "absolem");
  assert.equal(normalizeIaTab(undefined), "absolem");
  assert.equal(getIaTab("opencode").label, "OpenCode");
  assert.equal(getIaTab("lixo"), null);
  assert.equal(iaTabAriaLabel("absolem"), "Absolem — Assistente de IA");
  assert.equal(iaTabAriaLabel("opencode"), "OpenCode — Terminal integrado");
});

test("resolveIaTabNavigation cobre setas, Home e End", () => {
  assert.equal(resolveIaTabNavigation("ArrowRight", 0, 2), 1);
  assert.equal(resolveIaTabNavigation("ArrowRight", 1, 2), 0);
  assert.equal(resolveIaTabNavigation("ArrowLeft", 0, 2), 1);
  assert.equal(resolveIaTabNavigation("Home", 1, 2), 0);
  assert.equal(resolveIaTabNavigation("End", 0, 2), 1);
  assert.equal(resolveIaTabNavigation("Tab", 0, 2), null);
  assert.equal(resolveIaTabNavigation("ArrowRight", 9, 2), null);
});

test("normalizeAbsolemState sanitiza o estado do processo", () => {
  assert.deepEqual(normalizeAbsolemState(null), {
    status: "stopped",
    startedAt: null,
    source: null,
    stopping: false,
  });
  assert.deepEqual(
    normalizeAbsolemState({
      status: "running",
      startedAt: "2026-12-16T12:00:00.000Z",
      source: "background",
      stopping: true,
    }),
    {
      status: "running",
      startedAt: "2026-12-16T12:00:00.000Z",
      source: "background",
      stopping: true,
    },
  );
  assert.deepEqual(
    normalizeAbsolemState({ status: "outro", source: "x", stopping: "sim" }),
    {
      status: "stopped",
      startedAt: null,
      source: null,
      stopping: false,
    },
  );
});

test("resolveAbsolemStatus define rótulo, tom e ações por estado", () => {
  const running = resolveAbsolemStatus({ status: "running" });
  assert.equal(running.id, "running");
  assert.equal(running.label, "Em execução");
  assert.equal(running.tone, "success");
  assert.equal(running.canLaunch, false);
  assert.equal(running.canStop, true);
  assert.equal(running.showStop, true);

  const stopping = resolveAbsolemStatus({ status: "running", stopping: true });
  assert.equal(stopping.id, "stopping");
  assert.equal(stopping.label, "Parando…");
  assert.equal(stopping.tone, "warning");
  assert.equal(stopping.canStop, false);
  assert.equal(stopping.showStop, true);

  const error = resolveAbsolemStatus({ status: "error" });
  assert.equal(error.id, "error");
  assert.equal(error.label, "Erro");
  assert.equal(error.tone, "danger");
  assert.equal(error.canLaunch, true);
  assert.equal(error.showStop, false);

  const stopped = resolveAbsolemStatus({ status: "stopped" });
  assert.equal(stopped.id, "stopped");
  assert.equal(stopped.label, "Parado");
  assert.equal(stopped.tone, "neutral");
  assert.equal(stopped.canLaunch, true);
  assert.equal(stopped.canStop, false);
});

test("origem e horário de início seguem o padrão pt-BR", () => {
  assert.equal(absolemOriginLabel("background"), "Inicialização automática");
  assert.equal(absolemOriginLabel("hub"), "Lançado pelo Hub");
  assert.equal(absolemOriginLabel(null), "Lançado pelo Hub");
  assert.equal(formatAbsolemStartedAt(""), "");
  assert.equal(formatAbsolemStartedAt("não é data"), "");
  const formatted = formatAbsolemStartedAt("2026-12-16T12:34:00.000Z");
  assert.match(formatted, /^\d{2}:\d{2}$/);
});

test("buildAbsolemLaunchArgs valida limites e objeto estrito do backend", () => {
  const ok = buildAbsolemLaunchArgs();
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.args, {
    appId: "absolem",
    command: "Absolem.exe",
    cwd: "resources/programs/Absolem",
  });
  assert.equal(utf8ByteLength("ção"), 5);

  const custom = buildAbsolemLaunchArgs({
    appId: "absolem",
    command: " C:\\Absolem.exe ",
    cwd: null,
  });
  assert.deepEqual(custom, {
    ok: true,
    args: {
      appId: "absolem",
      command: "C:\\Absolem.exe",
      cwd: IA_ABSOLEM_DEFAULTS.cwd,
    },
  });

  const wrongApp = buildAbsolemLaunchArgs({
    appId: "kloud-games",
    command: "x.exe",
  });
  assert.equal(wrongApp.ok, false);
  assert.match(wrongApp.errors.appId, /Absolem/);

  const emptyCommand = buildAbsolemLaunchArgs({ command: "   " });
  assert.equal(emptyCommand.ok, false);
  assert.match(emptyCommand.errors.command, /não configurado/);

  const longCommand = buildAbsolemLaunchArgs({ command: "a".repeat(4097) });
  assert.equal(longCommand.ok, false);
  assert.match(longCommand.errors.command, /longo demais/);

  const badCwd = buildAbsolemLaunchArgs({ cwd: 123 });
  assert.equal(badCwd.ok, false);
  assert.match(badCwd.errors.cwd, /inválido/);

  const longCwd = buildAbsolemLaunchArgs({ cwd: "a".repeat(1025) });
  assert.equal(longCwd.ok, false);
  assert.match(longCwd.errors.cwd, /longo demais/);

  assert.equal(firstErrorText({}), "Não foi possível concluir a ação.");
  assert.equal(firstErrorText({ a: "primeiro erro" }), "primeiro erro");
});

test("unwrapIpcResponse e parseValidatedLaunchArgs validam a resposta", () => {
  assert.deepEqual(unwrapIpcResponse({ success: true, data: 7 }), 7);
  assert.throws(() => unwrapIpcResponse(null), /Resposta inválida/);
  assert.throws(
    () => unwrapIpcResponse({ success: false, error: {} }),
    /Não foi possível/,
  );
  assert.throws(
    () =>
      unwrapIpcResponse({ success: false, error: { message: "Falha local" } }),
    /Falha local/,
  );
  assert.deepEqual(
    parseValidatedLaunchArgs({
      appId: "absolem",
      command: "Absolem.exe",
      cwd: "",
    }),
    { appId: "absolem", command: "Absolem.exe", cwd: "" },
  );
  assert.equal(parseValidatedLaunchArgs(null), null);
  assert.equal(
    parseValidatedLaunchArgs({ appId: "outro", command: "x" }),
    null,
  );
  assert.equal(
    parseValidatedLaunchArgs({ appId: "absolem", command: "" }),
    null,
  );
  assert.equal(
    parseValidatedLaunchArgs({ appId: "absolem", command: "a".repeat(4097) }),
    null,
  );
});

test("createTauriInvoke resolve as duas pontas do Tauri 2", () => {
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
});

test("validateAndLaunchAbsolem valida no IPC antes de lançar", async () => {
  const calls = [];
  const launched = [];
  const result = await validateAndLaunchAbsolem({
    app: {
      appId: "absolem",
      command: "Absolem.exe",
      cwd: "resources/programs/Absolem",
    },
    invoke: async (command, args) => {
      calls.push([command, args]);
      return { success: true, data: { ...args.args } };
    },
    onLaunch: async (args) => {
      launched.push(args);
      return { status: "running", source: "hub" };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.result, { status: "running", source: "hub" });
  assert.deepEqual(calls, [
    [
      "app_validate_launch",
      {
        args: {
          appId: "absolem",
          command: "Absolem.exe",
          cwd: "resources/programs/Absolem",
        },
      },
    ],
  ]);
  assert.deepEqual(launched, [
    {
      appId: "absolem",
      command: "Absolem.exe",
      cwd: "resources/programs/Absolem",
    },
  ]);
});

test("extractAbsolemState valida evento/snapshot do backend sem resetar por engano", () => {
  assert.equal(IA_ABSOLEM_EVENTS.status, "app:status");
  assert.deepEqual(
    extractIaEventPayload({
      event: "app:status",
      id: 1,
      payload: { appId: "absolem", status: "running" },
    }),
    { appId: "absolem", status: "running" },
  );
  assert.equal(extractIaEventPayload("direto"), "direto");

  assert.deepEqual(
    extractAbsolemState({
      appId: "absolem",
      status: "running",
      startedAt: "2026-12-17T12:00:00.000Z",
      source: "hub",
      pid: 10,
    }),
    {
      status: "running",
      startedAt: "2026-12-17T12:00:00.000Z",
      source: "hub",
      stopping: false,
    },
  );
  assert.deepEqual(extractAbsolemState({ status: "stopped" }), {
    status: "stopped",
    startedAt: null,
    source: null,
    stopping: false,
  });
  for (const invalid of [
    null,
    "running",
    { status: "desconhecido" },
    { appId: "outro", status: "running" },
    { appId: "absolem" },
    { success: true },
  ]) {
    assert.equal(extractAbsolemState(invalid), null);
  }
});

test("validateAndLaunchAbsolem bloqueia o lançamento em falha e não ecoa valores", async () => {
  const launched = [];
  const rejected = await validateAndLaunchAbsolem({
    invoke: async () => ({
      success: false,
      error: { message: "comando recusado" },
    }),
    onLaunch: async (args) => launched.push(args),
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, "comando recusado");
  assert.equal(launched.length, 0);

  const invalidResponse = await validateAndLaunchAbsolem({
    invoke: async () => ({
      success: true,
      data: { appId: "outro", command: "x" },
    }),
    onLaunch: async (args) => launched.push(args),
  });
  assert.equal(invalidResponse.ok, false);
  assert.match(invalidResponse.error, /Resposta inválida/);
  assert.equal(launched.length, 0);

  let invoked = false;
  const invalidArgs = await validateAndLaunchAbsolem({
    app: { appId: "kloud-games", command: "x.exe" },
    invoke: async () => {
      invoked = true;
      return { success: true };
    },
    onLaunch: async (args) => launched.push(args),
  });
  assert.equal(invalidArgs.ok, false);
  assert.equal(invoked, false);
  assert.equal(launched.length, 0);

  const noIntegration = await validateAndLaunchAbsolem({
    invoke: async () => ({ success: true }),
    onLaunch: null,
  });
  assert.equal(noIntegration.ok, false);
  assert.match(noIntegration.error, /indisponível/);
});
