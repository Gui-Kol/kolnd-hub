// Testes do cliente IPC do Absolem para o shell (comandos app_launch/app_stop/
// app_status e validação defensiva das respostas do backend).

import test from "node:test";
import assert from "node:assert/strict";

import {
  ABSOLEM_CLIENT_TEXTS,
  ABSOLEM_COMMANDS,
  ABSOLEM_STATUSES,
  createAbsolemClient,
  parseAbsolemSnapshot,
} from "./absolemClient.mjs";

test("contrato de comandos e estados do cliente Absolem", () => {
  assert.deepEqual(ABSOLEM_COMMANDS, {
    launch: "app_launch",
    stop: "app_stop",
    status: "app_status",
  });
  assert.deepEqual([...ABSOLEM_STATUSES], ["running", "stopped", "error"]);
  assert.match(ABSOLEM_CLIENT_TEXTS.integrationMissing, /indisponível/);
});

test("parseAbsolemSnapshot aceita apenas estados conhecidos e appId absolem", () => {
  assert.deepEqual(
    parseAbsolemSnapshot({
      appId: "absolem",
      status: "running",
      startedAt: " 2026-12-17T12:00:00.000Z ",
      source: "hub",
      pid: 123,
      message: null,
    }),
    {
      status: "running",
      startedAt: "2026-12-17T12:00:00.000Z",
      source: "hub",
      stopping: false,
    },
  );
  assert.deepEqual(parseAbsolemSnapshot({ status: "stopped" }), {
    status: "stopped",
    startedAt: null,
    source: null,
    stopping: false,
  });
  assert.deepEqual(
    parseAbsolemSnapshot({
      appId: "absolem",
      status: "error",
      source: "background",
    }),
    {
      status: "error",
      startedAt: null,
      source: "background",
      stopping: false,
    },
  );
  for (const invalid of [
    null,
    undefined,
    "running",
    [],
    { status: "starting" },
    { status: "running", appId: "kloud-games" },
    { appId: "absolem" },
  ]) {
    assert.equal(parseAbsolemSnapshot(invalid), null);
  }
});

test("launch chama app_launch com args validados e devolve estado normalizado", async () => {
  const calls = [];
  const client = createAbsolemClient({
    invoke: async (command, args) => {
      calls.push([command, args]);
      return {
        success: true,
        data: {
          appId: "absolem",
          status: "running",
          startedAt: "2026-12-17T12:00:00.000Z",
          source: "hub",
          pid: 99,
        },
      };
    },
  });
  const args = {
    appId: "absolem",
    command: "Absolem.exe",
    cwd: "resources/programs/Absolem",
  };
  const state = await client.launch(args);
  assert.deepEqual(calls, [["app_launch", { args }]]);
  assert.equal(state.status, "running");
  assert.equal(state.source, "hub");
});

test("stop e status usam appId absolem por padrão e propagam o informado", async () => {
  const calls = [];
  const client = createAbsolemClient({
    invoke: async (command, args) => {
      calls.push([command, args]);
      return {
        success: true,
        data: { appId: "absolem", status: "stopped" },
      };
    },
  });
  assert.equal((await client.stop()).status, "stopped");
  assert.equal((await client.status()).status, "stopped");
  assert.equal((await client.stop("absolem")).status, "stopped");
  assert.deepEqual(calls, [
    ["app_stop", { appId: "absolem" }],
    ["app_status", { appId: "absolem" }],
    ["app_stop", { appId: "absolem" }],
  ]);
});

test("cliente valida integração, argumentos e respostas sem ecoar payload", async () => {
  const missing = createAbsolemClient();
  await assert.rejects(
    () => missing.launch({ appId: "absolem" }),
    /Integração com o aplicativo indisponível/,
  );
  await assert.rejects(() => missing.status(), /indisponível/);

  let invoked = 0;
  const failing = createAbsolemClient({
    invoke: async () => {
      invoked += 1;
      return {
        success: false,
        error: { code: "busy", message: "O Absolem já está em execução." },
      };
    },
  });
  await assert.rejects(() => failing.launch(null), /Argumentos inválidos/);
  await assert.rejects(() => failing.launch([]), /Argumentos inválidos/);
  await assert.rejects(() => failing.stop(""), /Aplicativo inválido/);
  await assert.rejects(() => failing.stop(42), /Aplicativo inválido/);
  await assert.rejects(() => failing.status(null), /Aplicativo inválido/);
  assert.equal(invoked, 0);

  await assert.rejects(
    () => failing.launch({ appId: "absolem", command: "Absolem.exe" }),
    /já está em execução/,
  );
  assert.equal(invoked, 1);

  const invalid = createAbsolemClient({
    invoke: async () => ({ success: true, data: { status: "outro" } }),
  });
  await assert.rejects(() => invalid.status(), /Resposta inválida/);

  const throwing = createAbsolemClient({
    invoke: async () => {
      throw new Error("falha de transporte");
    },
  });
  await assert.rejects(() => throwing.status(), /falha de transporte/);
});
