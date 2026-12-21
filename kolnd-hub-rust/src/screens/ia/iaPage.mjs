// Página IA do Kolnd Hub (Task 22) — sub-abas Absolem e OpenCode.
//
// Vanilla ESM sem dependências (mesma decisão das Tasks 08–21), consumindo os
// componentes base (Button) e os tokens do tema. A aba principal IA substitui o
// antigo item "Absolem" da navegação: a sub-aba Absolem apenas hospeda a
// entrada/visualização do aplicativo separado (sem mudar seu comportamento) e a
// sub-aba OpenCode hospeda o terminal integrado (Task 23: `opencodeTerminal.mjs`).
//
// Lançamento do Absolem: o frontend NUNCA executa um comando por conta própria.
// Ele monta `{ appId, command, cwd }`, valida localmente os mesmos limites do
// backend e chama o IPC `app_validate_launch` (Task 04) antes de delegar a
// execução ao gancho `onLaunchAbsolem` do shell. Nenhuma telemetria e nenhuma
// requisição externa: tudo é local.

import { createButton, setButtonDisabled } from "../../components/button.mjs";
import {
  createOpenCodeTerminal,
  listenTauriEvent,
} from "./opencodeTerminal.mjs";

export const IA_PAGE_CLASS = "kolnd-ia";
export const IA_TAB_IDS = Object.freeze(["absolem", "opencode"]);
export const IA_DEFAULT_TAB = "absolem";
export const IA_ABSOLEM_APP_ID = "absolem";

export const IA_TABS = Object.freeze([
  Object.freeze({
    id: "absolem",
    label: "Absolem",
    description: "Assistente de IA",
  }),
  Object.freeze({
    id: "opencode",
    label: "OpenCode",
    description: "Terminal integrado",
  }),
]);

// Nomes dos comandos Tauri (equivalentes aos canais `app:*` do Electron; o
// Tauri não aceita `:` no nome do comando). A validação local + IPC
// `app_validate_launch` precede o gancho do shell, que chama `app_launch` no
// backend Rust (o backend resolve o executável seguro do Absolem).
export const IA_COMMANDS = Object.freeze({
  validateLaunch: "app_validate_launch",
});

// Evento emitido pelo backend a cada transição de estado do Absolem.
export const IA_ABSOLEM_EVENTS = Object.freeze({
  status: "app:status",
});

export const IA_ABSOLEM_DEFAULTS = Object.freeze({
  appId: IA_ABSOLEM_APP_ID,
  command: "Absolem.exe",
  cwd: "resources/programs/Absolem",
});

// Limites espelhados de `src-tauri/src/ipc/validation.rs` (Task 04).
export const IA_LAUNCH_LIMITS = Object.freeze({
  appId: 100,
  command: 4096,
  cwd: 1024,
});

export const IA_ABSOLEM_TEXTS = Object.freeze({
  title: "Absolem",
  subtitle: "Assistente de IA",
  description: "Avatar holográfico, voz em tempo real, memória local e Gemini.",
  separateAppNote:
    "O Absolem abre como aplicativo separado e mantém exatamente o mesmo comportamento de antes.",
  stateError:
    "O Absolem encerrou inesperadamente. Verifique os logs em Configurações → Logs.",
});

export const IA_OPENCODE_TEXTS = Object.freeze({
  title: "OpenCode",
  subtitle: "Terminal integrado (PowerShell)",
});

export const IA_ABSOLEM_STATUS = Object.freeze({
  running: Object.freeze({
    id: "running",
    label: "Em execução",
    tone: "success",
  }),
  stopping: Object.freeze({
    id: "stopping",
    label: "Parando…",
    tone: "warning",
  }),
  error: Object.freeze({ id: "error", label: "Erro", tone: "danger" }),
  stopped: Object.freeze({ id: "stopped", label: "Parado", tone: "neutral" }),
});

// ── Lógica pura (testada em `iaPage.test.mjs`) ────────────────────────────

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Tamanho em bytes UTF-8 (mesma conta que `String::len` do backend Rust). */
export function utf8ByteLength(value) {
  return new TextEncoder().encode(String(value ?? "")).length;
}

/** Resolve uma sub-aba válida (`absolem`/`opencode`) ou `null`. */
export function resolveIaTab(value) {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  return IA_TAB_IDS.includes(id) ? id : null;
}

/** Normaliza a sub-aba; valores ausentes/inválidos caem em `absolem`. */
export function normalizeIaTab(value) {
  return resolveIaTab(value) ?? IA_DEFAULT_TAB;
}

/** Informações da sub-aba pelo id (ou `null`). */
export function getIaTab(value) {
  const id = resolveIaTab(value);
  return id ? (IA_TABS.find((tab) => tab.id === id) ?? null) : null;
}

/** Rótulo acessível da barra de sub-abas. */
export function iaTabAriaLabel(tab) {
  const entry = typeof tab === "string" ? getIaTab(tab) : tab;
  if (!entry) return "Seção de IA";
  return entry.description
    ? `${entry.label} — ${entry.description}`
    : entry.label;
}

/** Navegação por setas/Home/End entre as sub-abas (foco "roving"). */
export function resolveIaTabNavigation(key, index, count = IA_TAB_IDS.length) {
  if (!Number.isInteger(count) || count <= 0) return null;
  if (!Number.isInteger(index) || index < 0 || index >= count) return null;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Normaliza o estado do processo Absolem vindo do shell. */
export function normalizeAbsolemState(input) {
  const raw = isRecord(input) ? input : {};
  const status =
    raw.status === "running" ||
    raw.status === "error" ||
    raw.status === "stopped"
      ? raw.status
      : "stopped";
  const startedAt =
    typeof raw.startedAt === "string" && raw.startedAt.trim()
      ? raw.startedAt.trim()
      : null;
  const source =
    raw.source === "background" || raw.source === "hub" ? raw.source : null;
  return {
    status,
    startedAt,
    source,
    stopping: raw.stopping === true,
  };
}

/** Extrai o `payload` de um evento Tauri 2 ou devolve o valor direto. */
export function extractIaEventPayload(event) {
  if (isRecord(event) && "payload" in event) return event.payload;
  return event;
}

/**
 * Converte um snapshot/evento do backend em estado normalizado do Absolem, ou
 * `null` quando o payload não é um estado conhecido (nunca reseta a UI por
 * engano com resposta de outro formato).
 */
export function extractAbsolemState(value) {
  if (!isRecord(value)) return null;
  if (value.appId !== undefined && value.appId !== IA_ABSOLEM_APP_ID)
    return null;
  if (
    value.status !== "running" &&
    value.status !== "error" &&
    value.status !== "stopped"
  ) {
    return null;
  }
  return normalizeAbsolemState(value);
}

/** Estado visual/ações da entrada Absolem a partir do estado do processo. */
export function resolveAbsolemStatus(input) {
  const state = normalizeAbsolemState(input);
  if (state.stopping) {
    return {
      ...IA_ABSOLEM_STATUS.stopping,
      rawStatus: state.status,
      running: false,
      stopping: true,
      canLaunch: false,
      canStop: false,
      showStop: true,
    };
  }
  if (state.status === "running") {
    return {
      ...IA_ABSOLEM_STATUS.running,
      rawStatus: state.status,
      running: true,
      stopping: false,
      canLaunch: false,
      canStop: true,
      showStop: true,
    };
  }
  if (state.status === "error") {
    return {
      ...IA_ABSOLEM_STATUS.error,
      rawStatus: state.status,
      running: false,
      stopping: false,
      canLaunch: true,
      canStop: false,
      showStop: false,
    };
  }
  return {
    ...IA_ABSOLEM_STATUS.stopped,
    rawStatus: state.status,
    running: false,
    stopping: false,
    canLaunch: true,
    canStop: false,
    showStop: false,
  };
}

/** Texto de origem exibido no card do Absolem (mesma regra do Electron). */
export function absolemOriginLabel(source) {
  return source === "background"
    ? "Inicialização automática"
    : "Lançado pelo Hub";
}

/** Horário local curto (HH:mm) de `startedAt`; vazio se inválido. */
export function formatAbsolemStartedAt(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/**
 * Monta/valida os argumentos de `app_validate_launch` para o Absolem,
 * espelhando os limites e o objeto estrito do backend (Task 04).
 */
export function buildAbsolemLaunchArgs(input = {}) {
  const raw = isRecord(input) ? input : {};
  const appId =
    typeof raw.appId === "string" ? raw.appId.trim() : IA_ABSOLEM_APP_ID;
  const command =
    typeof raw.command === "string"
      ? raw.command.trim()
      : String(IA_ABSOLEM_DEFAULTS.command);
  const rawCwd = raw.cwd;
  const cwd =
    rawCwd === undefined || rawCwd === null
      ? String(IA_ABSOLEM_DEFAULTS.cwd)
      : typeof rawCwd === "string"
        ? rawCwd.trim()
        : null;

  const errors = {};
  if (!appId) errors.appId = "Identificador do aplicativo vazio.";
  else if (appId !== IA_ABSOLEM_APP_ID) {
    errors.appId = "A aba IA só pode iniciar o aplicativo Absolem.";
  } else if (utf8ByteLength(appId) > IA_LAUNCH_LIMITS.appId) {
    errors.appId = "Identificador do aplicativo longo demais.";
  }
  if (!command) errors.command = "Comando do Absolem não configurado.";
  else if (utf8ByteLength(command) > IA_LAUNCH_LIMITS.command) {
    errors.command = "Comando do Absolem longo demais.";
  }
  if (cwd === null) errors.cwd = "Diretório de trabalho inválido.";
  else if (utf8ByteLength(cwd) > IA_LAUNCH_LIMITS.cwd) {
    errors.cwd = "Diretório de trabalho longo demais.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, args: { appId, command, cwd } };
}

/** Valida a resposta estruturada do IPC: devolve `data` ou lança `Error`. */
export function unwrapIpcResponse(response) {
  if (!isRecord(response)) {
    throw new Error("Resposta inválida do aplicativo.");
  }
  if (response.success !== true) {
    const message =
      typeof response.error?.message === "string" &&
      response.error.message.trim()
        ? response.error.message
        : "Não foi possível concluir a ação.";
    throw new Error(message);
  }
  return response.data;
}

/** Valida os argumentos devolvidos por `app_validate_launch` (camelCase). */
export function parseValidatedLaunchArgs(value) {
  if (!isRecord(value)) return null;
  const appId = typeof value.appId === "string" ? value.appId.trim() : "";
  const command = typeof value.command === "string" ? value.command.trim() : "";
  const cwd = typeof value.cwd === "string" ? value.cwd.trim() : "";
  if (appId !== IA_ABSOLEM_APP_ID) return null;
  if (!command || utf8ByteLength(command) > IA_LAUNCH_LIMITS.command)
    return null;
  if (utf8ByteLength(cwd) > IA_LAUNCH_LIMITS.cwd) return null;
  return { appId, command, cwd };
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

export function firstErrorText(
  errors,
  fallback = "Não foi possível concluir a ação.",
) {
  if (!isRecord(errors)) return fallback;
  for (const value of Object.values(errors)) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return fallback;
}

/**
 * Fluxo puro de lançamento validado do Absolem: monta os argumentos, chama
 * `app_validate_launch` (Task 04), valida a resposta e só então executa o
 * gancho de lançamento do shell. Devolve `{ ok, args? , error? }`.
 */
export async function validateAndLaunchAbsolem(options = {}) {
  const built = buildAbsolemLaunchArgs(options.app ?? IA_ABSOLEM_DEFAULTS);
  if (!built.ok) return { ok: false, error: firstErrorText(built.errors) };
  if (typeof options.invoke !== "function") {
    return { ok: false, error: "Integração com o aplicativo indisponível." };
  }
  if (typeof options.onLaunch !== "function") {
    return {
      ok: false,
      error: "Integração de lançamento do Absolem indisponível.",
    };
  }
  try {
    const response = await options.invoke(IA_COMMANDS.validateLaunch, {
      args: built.args,
    });
    const validated = parseValidatedLaunchArgs(unwrapIpcResponse(response));
    if (!validated)
      return { ok: false, error: "Resposta inválida do aplicativo." };
    const launchResult = await options.onLaunch(validated);
    return { ok: true, args: validated, result: launchResult };
  } catch (error) {
    const message =
      error && typeof error.message === "string" && error.message.trim()
        ? error.message.trim()
        : "Não foi possível iniciar o Absolem.";
    return { ok: false, error: message };
  }
}

// ── Controlador da página ─────────────────────────────────────────────────

let nextIaPageId = 0;

/**
 * Cria a página IA com as sub-abas Absolem e OpenCode.
 *
 * @param {{
 *   doc?: Document,
 *   win?: Window,
 *   container?: Element | null,
 *   invoke?: ((command: string, args?: object) => Promise<any>) | null,
 *   listenEvent?: ((name: string, handler: (event: any) => void) => (() => void) | null) | null,
 *   initialTab?: 'absolem' | 'opencode' | string,
 *   absolemState?: { status?: string, startedAt?: string | null, source?: string | null, stopping?: boolean },
 *   absolemApp?: { appId?: string, command?: string, cwd?: string },
 *   onLaunchAbsolem?: ((args: { appId: string, command: string, cwd: string }) => any) | null,
 *   onStopAbsolem?: ((appId: string) => any) | null,
 *   onTabChange?: ((tab: 'absolem' | 'opencode') => void) | null,
 *   title?: string
 * }} [options]
 */
export function createIaPage(options = {}) {
  const doc =
    options.doc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) throw new TypeError("createIaPage precisa de um document");
  const win =
    options.win ??
    doc.defaultView ??
    (typeof window !== "undefined" ? window : null);
  const invoke =
    typeof options.invoke === "function"
      ? options.invoke
      : createTauriInvoke(win);

  const pageId = ++nextIaPageId;
  const state = {
    activeTab: normalizeIaTab(options.initialTab),
    absolem: normalizeAbsolemState(options.absolemState),
    absolemApp: {
      ...IA_ABSOLEM_DEFAULTS,
      ...(isRecord(options.absolemApp) ? options.absolemApp : {}),
    },
    launching: false,
    stopping: false,
    lastError: null,
    destroyed: false,
  };

  const tabButtons = new Map();
  const panels = new Map();
  let root = null;
  let tablist = null;
  let headingEl = null;
  let liveRegion = null;
  let statusBadge = null;
  let statusLabel = null;
  let detailsEl = null;
  let startedAtEl = null;
  let originEl = null;
  let stateErrorEl = null;
  let operationErrorEl = null;
  let launchGroup = null;
  let stopGroup = null;
  let absolemPanel = null;
  let opencodePanel = null;
  let opencodeTerminal = null;
  let unsubscribeAbsolem = null;

  function createEl(tag, className, text) {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (typeof text === "string") element.textContent = text;
    return element;
  }

  function announce(message) {
    if (!liveRegion) return;
    const text = typeof message === "string" ? message : "";
    liveRegion.textContent = "";
    if (text) liveRegion.textContent = text;
  }

  function showOperationError(message) {
    state.lastError = message;
    if (operationErrorEl) {
      operationErrorEl.textContent = message || "";
      operationErrorEl.hidden = !message;
    }
    if (message) announce(message);
  }

  function clearOperationError() {
    if (state.lastError === null && operationErrorEl?.hidden !== false) return;
    state.lastError = null;
    if (operationErrorEl) {
      operationErrorEl.textContent = "";
      operationErrorEl.hidden = true;
    }
  }

  function syncTabs() {
    for (const tab of IA_TABS) {
      const button = tabButtons.get(tab.id);
      const panel = panels.get(tab.id);
      const active = tab.id === state.activeTab;
      if (button) {
        button.setAttribute("aria-selected", active ? "true" : "false");
        button.tabIndex = active ? 0 : -1;
        button.classList.toggle("kolnd-ia__tab--active", active);
      }
      if (panel) {
        panel.hidden = !active;
        panel.dataset.active = active ? "true" : "false";
      }
    }
  }

  function subscribeAbsolemEvents() {
    if (unsubscribeAbsolem || state.destroyed) return;
    const listen =
      typeof options.listenEvent === "function"
        ? options.listenEvent
        : win
          ? (name, handler) => listenTauriEvent(win, name, handler)
          : null;
    if (typeof listen !== "function") return;
    try {
      const unsubscribe = listen(IA_ABSOLEM_EVENTS.status, (event) => {
        if (state.destroyed) return;
        const next = extractAbsolemState(extractIaEventPayload(event));
        if (next) setAbsolemState(next);
      });
      if (typeof unsubscribe === "function") unsubscribeAbsolem = unsubscribe;
    } catch {
      unsubscribeAbsolem = null;
    }
  }

  function unsubscribeAbsolemEvents() {
    if (typeof unsubscribeAbsolem !== "function") return;
    try {
      unsubscribeAbsolem();
    } catch {
      // best-effort: nunca derruba a tela ao destruir
    }
    unsubscribeAbsolem = null;
  }

  function syncAbsolem() {
    if (!root || state.destroyed) return;
    const status = resolveAbsolemStatus({
      ...state.absolem,
      stopping: state.absolem.stopping || state.stopping,
    });
    root.dataset.absolemStatus = status.id;
    root.setAttribute(
      "aria-busy",
      state.launching || state.stopping ? "true" : "false",
    );
    if (statusBadge) statusBadge.dataset.status = status.id;
    if (statusLabel) statusLabel.textContent = status.label;

    if (launchGroup) {
      launchGroup.hidden = status.showStop;
      setButtonDisabled(
        launchGroup,
        state.launching || state.stopping || !status.canLaunch,
      );
    }
    if (stopGroup) {
      stopGroup.hidden = !status.showStop;
      setButtonDisabled(
        stopGroup,
        status.stopping || state.stopping || state.launching,
      );
    }

    const started = formatAbsolemStartedAt(state.absolem.startedAt);
    if (detailsEl && startedAtEl && originEl) {
      const showDetails =
        state.absolem.status === "running" && Boolean(started);
      detailsEl.hidden = !showDetails;
      startedAtEl.textContent = started;
      originEl.textContent = absolemOriginLabel(state.absolem.source);
    }

    if (stateErrorEl) {
      const showStateError =
        state.absolem.status === "error" && !status.stopping;
      stateErrorEl.hidden = !showStateError;
      stateErrorEl.textContent = showStateError
        ? IA_ABSOLEM_TEXTS.stateError
        : "";
    }

    if (operationErrorEl) {
      operationErrorEl.textContent = state.lastError ?? "";
      operationErrorEl.hidden = !state.lastError;
    }
  }

  function selectTab(value, selectOptions = {}) {
    if (state.destroyed) return false;
    const tab = resolveIaTab(value);
    if (!tab) return false;
    const previous = state.activeTab;
    state.activeTab = tab;
    syncTabs();
    if (selectOptions.focus === true) {
      const button = tabButtons.get(tab);
      if (button && typeof button.focus === "function") button.focus();
    }
    if (previous !== tab) {
      if (tab === "opencode" && opencodeTerminal) {
        void opencodeTerminal.activate();
      } else if (previous === "opencode" && opencodeTerminal) {
        opencodeTerminal.deactivate();
      }
      if (typeof options.onTabChange === "function") {
        try {
          options.onTabChange(tab);
        } catch {
          // callback do shell nunca derruba a tela
        }
      }
    }
    return true;
  }

  function onTabKeyDown(event, tabId) {
    if (!event || typeof event.key !== "string") return;
    const index = IA_TAB_IDS.indexOf(tabId);
    const nextIndex = resolveIaTabNavigation(
      event.key,
      index,
      IA_TAB_IDS.length,
    );
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = IA_TAB_IDS[nextIndex];
    selectTab(nextTab, { focus: true });
  }

  async function launchAbsolem() {
    if (state.destroyed || state.launching || state.stopping) return false;
    const status = resolveAbsolemStatus(state.absolem);
    if (!status.canLaunch) return false;

    state.launching = true;
    clearOperationError();
    syncAbsolem();
    announce("Iniciando Absolem…");
    try {
      // Validação obrigatória via IPC (Task 04) antes de qualquer execução.
      const result = await validateAndLaunchAbsolem({
        invoke,
        app: state.absolemApp,
        onLaunch: options.onLaunchAbsolem,
      });
      if (!result.ok) {
        if (!state.destroyed) showOperationError(result.error);
        return false;
      }
      if (!state.destroyed) {
        const next = extractAbsolemState(result.result);
        if (next) {
          setAbsolemState(next);
        } else {
          clearOperationError();
        }
        announce("Absolem iniciado.");
      }
      return true;
    } finally {
      state.launching = false;
      if (!state.destroyed) syncAbsolem();
    }
  }

  async function stopAbsolem() {
    if (state.destroyed || state.launching || state.stopping) return false;
    const status = resolveAbsolemStatus(state.absolem);
    if (!status.canStop) return false;
    if (typeof options.onStopAbsolem !== "function") {
      showOperationError("Não foi possível encerrar o Absolem.");
      return false;
    }

    state.stopping = true;
    clearOperationError();
    syncAbsolem();
    announce("Parando Absolem…");
    try {
      const stopped = await options.onStopAbsolem(IA_ABSOLEM_APP_ID);
      if (!state.destroyed) {
        const next = extractAbsolemState(stopped);
        setAbsolemState(
          next ?? {
            ...state.absolem,
            status: "stopped",
            startedAt: null,
            source: null,
          },
        );
        announce("Absolem parado.");
      }
      return true;
    } catch (error) {
      if (!state.destroyed) {
        const message =
          error && typeof error.message === "string" && error.message.trim()
            ? error.message.trim()
            : "Não foi possível encerrar o Absolem.";
        showOperationError(message);
      }
      return false;
    } finally {
      state.stopping = false;
      if (!state.destroyed) syncAbsolem();
    }
  }

  function setAbsolemState(nextState) {
    if (state.destroyed) return false;
    state.absolem = normalizeAbsolemState(nextState);
    clearOperationError();
    syncAbsolem();
    return true;
  }

  function buildAbsolemPanel() {
    const panel = createEl("div", "kolnd-ia__panel kolnd-ia__panel--absolem");
    panel.id = `kolnd-ia-panel-${pageId}-absolem`;
    panel.dataset.iaPanel = "absolem";
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", `kolnd-ia-tab-${pageId}-absolem`);

    const card = createEl("section", "kolnd-ia__card surface-card");
    card.setAttribute("aria-labelledby", `kolnd-ia-absolem-title-${pageId}`);

    const top = createEl("div", "kolnd-ia__absolem-top");
    const identity = createEl("div", "kolnd-ia__absolem-identity");
    const emblem = createEl("div", "kolnd-ia__emblem");
    emblem.setAttribute("aria-hidden", "true");
    emblem.append(createEl("span", "kolnd-ia__emblem-letter", "A"));
    const identityText = createEl("div", "kolnd-ia__absolem-text");
    const title = createEl(
      "h2",
      "kolnd-ia__absolem-title",
      IA_ABSOLEM_TEXTS.title,
    );
    title.id = `kolnd-ia-absolem-title-${pageId}`;
    const subtitle = createEl(
      "p",
      "kolnd-ia__absolem-subtitle",
      IA_ABSOLEM_TEXTS.subtitle,
    );
    const description = createEl(
      "p",
      "kolnd-ia__absolem-description",
      IA_ABSOLEM_TEXTS.description,
    );
    identityText.append(title, subtitle, description);
    identity.append(emblem, identityText);

    const statusWrap = createEl("div", "kolnd-ia__absolem-status");
    const statusPrefix = createEl("span", "kolnd-ia__status-prefix", "Status:");
    statusBadge = createEl("span", "kolnd-ia__status");
    statusBadge.setAttribute("role", "status");
    statusBadge.setAttribute("aria-live", "polite");
    const statusDot = createEl("span", "kolnd-ia__status-dot");
    statusDot.setAttribute("aria-hidden", "true");
    statusLabel = createEl("span", "kolnd-ia__status-label");
    statusBadge.append(statusDot, statusLabel);
    statusWrap.append(statusPrefix, statusBadge);
    top.append(identity, statusWrap);

    const actions = createEl("div", "kolnd-ia__actions");
    launchGroup = createButton({
      doc,
      label: "Iniciar",
      variant: "primary",
      size: "sm",
      ariaLabel: "Iniciar Absolem",
      onClick: () => {
        void launchAbsolem();
      },
    });
    launchGroup.classList.add("kolnd-ia__action");
    stopGroup = createButton({
      doc,
      label: "Parar",
      variant: "danger",
      size: "sm",
      ariaLabel: "Parar Absolem",
      onClick: () => {
        void stopAbsolem();
      },
    });
    stopGroup.classList.add("kolnd-ia__action");
    actions.append(launchGroup, stopGroup);

    detailsEl = createEl("div", "kolnd-ia__details");
    const startedAtWrap = createEl("p", "kolnd-ia__detail");
    startedAtWrap.append(
      createEl("span", "kolnd-ia__detail-label", "Iniciado em: "),
    );
    startedAtEl = createEl("span", "kolnd-ia__detail-value tnum");
    startedAtWrap.append(startedAtEl);
    const originWrap = createEl("p", "kolnd-ia__detail");
    originWrap.append(createEl("span", "kolnd-ia__detail-label", "Origem: "));
    originEl = createEl("span", "kolnd-ia__detail-value");
    originWrap.append(originEl);
    detailsEl.append(startedAtWrap, originWrap);

    stateErrorEl = createEl("p", "kolnd-ia__state-error");
    stateErrorEl.setAttribute("role", "alert");
    stateErrorEl.hidden = true;

    operationErrorEl = createEl("p", "kolnd-ia__operation-error");
    operationErrorEl.setAttribute("role", "alert");
    operationErrorEl.hidden = true;

    const note = createEl(
      "p",
      "kolnd-ia__note",
      IA_ABSOLEM_TEXTS.separateAppNote,
    );

    card.append(top, actions, detailsEl, stateErrorEl, operationErrorEl, note);
    panel.append(card);
    return panel;
  }

  function buildOpencodePanel() {
    const panel = createEl("div", "kolnd-ia__panel kolnd-ia__panel--opencode");
    panel.id = `kolnd-ia-panel-${pageId}-opencode`;
    panel.dataset.iaPanel = "opencode";
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", `kolnd-ia-tab-${pageId}-opencode`);

    opencodeTerminal = createOpenCodeTerminal({
      doc,
      win,
      invoke,
      listenEvent:
        typeof options.listenEvent === "function" ? options.listenEvent : null,
    });
    const terminalElement = opencodeTerminal.getElement();
    if (terminalElement) panel.append(terminalElement);
    return panel;
  }

  function buildDom() {
    root = createEl("section", IA_PAGE_CLASS);
    root.dataset.iaPage = String(pageId);
    const headingId = `kolnd-ia-heading-${pageId}`;
    root.setAttribute("aria-labelledby", headingId);

    const header = createEl("header", "kolnd-ia__header");
    const headingWrap = createEl("div", "kolnd-ia__heading");
    headingEl = createEl("h1", "kolnd-ia__title", options.title ?? "IA");
    headingEl.id = headingId;
    headingEl.tabIndex = -1;
    const subtitle = createEl(
      "p",
      "kolnd-ia__subtitle",
      "Absolem e OpenCode reunidos em um só lugar, com os dados sempre no seu PC.",
    );
    headingWrap.append(headingEl, subtitle);
    header.append(headingWrap);

    tablist = createEl("div", "kolnd-ia__tabs");
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", "Seções de IA");
    for (const tab of IA_TABS) {
      const button = createEl("button", "kolnd-ia__tab");
      button.type = "button";
      button.id = `kolnd-ia-tab-${pageId}-${tab.id}`;
      button.dataset.iaTab = tab.id;
      button.setAttribute("role", "tab");
      button.setAttribute(
        "aria-controls",
        `kolnd-ia-panel-${pageId}-${tab.id}`,
      );
      button.setAttribute("aria-label", iaTabAriaLabel(tab));
      button.title = iaTabAriaLabel(tab);
      button.append(createEl("span", "kolnd-ia__tab-label", tab.label));
      button.addEventListener("click", () =>
        selectTab(tab.id, { focus: true }),
      );
      button.addEventListener("keydown", (event) =>
        onTabKeyDown(event, tab.id),
      );
      tabButtons.set(tab.id, button);
      tablist.append(button);
    }

    liveRegion = createEl("p", "kolnd-ia__live sr-only");
    liveRegion.setAttribute("role", "status");
    liveRegion.setAttribute("aria-live", "polite");
    liveRegion.setAttribute("aria-atomic", "true");

    const panelsHost = createEl("div", "kolnd-ia__panels");
    absolemPanel = buildAbsolemPanel();
    opencodePanel = buildOpencodePanel();
    panels.set("absolem", absolemPanel);
    panels.set("opencode", opencodePanel);
    panelsHost.append(absolemPanel, opencodePanel);

    root.append(header, tablist, liveRegion, panelsHost);
    syncTabs();
    syncAbsolem();
    subscribeAbsolemEvents();
    if (options.container && typeof options.container.append === "function") {
      options.container.append(root);
    }
    if (state.activeTab === "opencode" && opencodeTerminal) {
      void opencodeTerminal.activate();
    }
  }

  buildDom();

  function mount(container) {
    const target = container ?? options.container;
    if (
      target &&
      typeof target.append === "function" &&
      root.parentNode !== target
    ) {
      target.append(root);
    }
  }

  function start() {
    if (state.destroyed) return false;
    mount();
    return true;
  }

  function focusHeading() {
    if (!headingEl || typeof headingEl.focus !== "function") return false;
    try {
      headingEl.focus();
      return true;
    } catch {
      return false;
    }
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    unsubscribeAbsolemEvents();
    if (opencodeTerminal) {
      const terminal = opencodeTerminal;
      opencodeTerminal = null;
      terminal.destroy();
    }
    tabButtons.clear();
    panels.clear();
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    tablist = null;
    headingEl = null;
    liveRegion = null;
    statusBadge = null;
    statusLabel = null;
    detailsEl = null;
    startedAtEl = null;
    originEl = null;
    stateErrorEl = null;
    operationErrorEl = null;
    launchGroup = null;
    stopGroup = null;
    absolemPanel = null;
    opencodePanel = null;
  }

  return {
    getElement: () => root,
    mount,
    start,
    selectTab,
    getActiveTab: () => state.activeTab,
    openAbsolemTab: (selectOptions) => selectTab("absolem", selectOptions),
    openOpencodeTab: (selectOptions) => selectTab("opencode", selectOptions),
    launchAbsolem,
    stopAbsolem,
    setAbsolemState,
    getOpencodeTerminal: () => opencodeTerminal,
    focusHeading,
    getState: () => ({
      activeTab: state.activeTab,
      absolem: { ...state.absolem },
      launching: state.launching,
      stopping: state.stopping,
      lastError: state.lastError,
    }),
    destroy,
  };
}
