// Cliente IPC do Absolem para o shell (Tauri 2).
//
// O shell injeta estes ganchos em `createIaPage` (`onLaunchAbsolem`/
// `onStopAbsolem`) e consulta `status()` ao abrir a aba IA. Tudo passa pelos
// comandos validados do backend Rust (`app_launch`, `app_stop`, `app_status`);
// o backend resolve o executável seguro do Absolem — o renderer só informa o
// appId fixo e os argumentos já validados por `app_validate_launch`.
//
// Zero dependências, sem telemetria: nenhuma chamada sai da máquina.

import {
  IA_ABSOLEM_APP_ID,
  normalizeAbsolemState,
  unwrapIpcResponse,
} from "./iaPage.mjs";

export const ABSOLEM_COMMANDS = Object.freeze({
  launch: "app_launch",
  stop: "app_stop",
  status: "app_status",
});

export const ABSOLEM_STATUSES = Object.freeze(["running", "stopped", "error"]);

export const ABSOLEM_CLIENT_TEXTS = Object.freeze({
  integrationMissing: "Integração com o aplicativo indisponível.",
  invalidArgs: "Argumentos inválidos para iniciar o Absolem.",
  invalidApp: "Aplicativo inválido.",
  invalidResponse: "Resposta inválida do aplicativo.",
});

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Valida o snapshot devolvido pelo backend (status conhecido e appId fixo). */
export function parseAbsolemSnapshot(value) {
  if (!isRecord(value)) return null;
  if (value.appId !== undefined && value.appId !== IA_ABSOLEM_APP_ID)
    return null;
  if (!ABSOLEM_STATUSES.includes(value.status)) return null;
  return normalizeAbsolemState(value);
}

/**
 * Cria o cliente do Absolem com `invoke` injetável (Tauri real ou fake nos
 * testes). Métodos devolvem o estado normalizado ou lançam `Error` com
 * mensagem segura (nunca ecoam o payload cru).
 */
export function createAbsolemClient(options = {}) {
  const invoke = typeof options.invoke === "function" ? options.invoke : null;

  async function request(command, args) {
    if (!invoke) throw new Error(ABSOLEM_CLIENT_TEXTS.integrationMissing);
    const response = await invoke(command, args);
    const data = unwrapIpcResponse(response);
    const state = parseAbsolemSnapshot(data);
    if (!state) throw new Error(ABSOLEM_CLIENT_TEXTS.invalidResponse);
    return state;
  }

  return {
    async launch(args) {
      if (!isRecord(args)) throw new Error(ABSOLEM_CLIENT_TEXTS.invalidArgs);
      return request(ABSOLEM_COMMANDS.launch, { args });
    },
    async stop(appId = IA_ABSOLEM_APP_ID) {
      if (typeof appId !== "string" || !appId.trim())
        throw new Error(ABSOLEM_CLIENT_TEXTS.invalidApp);
      return request(ABSOLEM_COMMANDS.stop, { appId });
    },
    async status(appId = IA_ABSOLEM_APP_ID) {
      if (typeof appId !== "string" || !appId.trim())
        throw new Error(ABSOLEM_CLIENT_TEXTS.invalidApp);
      return request(ABSOLEM_COMMANDS.status, { appId });
    },
  };
}
