// Testes de fluxo da página IA com fake DOM: lançamento/parada/estado do
// Absolem via ganchos do shell, eventos `app:status`, erros acessíveis,
// bloqueio de cliques duplicados e integração da sub-aba OpenCode.

import test from "node:test";
import assert from "node:assert/strict";

import {
  IA_ABSOLEM_TEXTS,
  createIaPage,
} from "./iaPage.mjs";

function classNamesOf(node) {
  return String(node.className || "")
    .split(/\s+/)
    .filter(Boolean);
}

class FakeNode {
  constructor(doc, tag, namespace = null) {
    this.ownerDocument = doc;
    this.nodeType = 1;
    this.tag = tag;
    this.tagName = String(tag).toUpperCase();
    this.namespace = namespace;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this._className = "";
    this._textContent = "";
    this.style = {};
    this.title = "";
    this.type = "";
    this.id = "";
    this.tabIndex = 0;
    this.hidden = false;
    this.disabled = false;
    this.listeners = new Map();
    this.focusCount = 0;
    this.scrollTop = 0;
    const node = this;
    this.dataset = new Proxy(
      {},
      {
        set(target, prop, value) {
          target[prop] = value;
          const attr = `data-${String(prop).replace(
            /[A-Z]/g,
            (char) => `-${char.toLowerCase()}`,
          )}`;
          node.attributes[attr] = String(value);
          return true;
        },
        deleteProperty(target, prop) {
          delete target[prop];
          const attr = `data-${String(prop).replace(
            /[A-Z]/g,
            (char) => `-${char.toLowerCase()}`,
          )}`;
          delete node.attributes[attr];
          return true;
        },
      },
    );
    this.classList = {
      add(...names) {
        const set = new Set(classNamesOf(node));
        for (const name of names) set.add(name);
        node.className = [...set].join(" ");
      },
      remove(...names) {
        const set = new Set(classNamesOf(node));
        for (const name of names) set.delete(name);
        node.className = [...set].join(" ");
      },
      contains(name) {
        return classNamesOf(node).includes(name);
      },
      toggle(name, force) {
        const has = classNamesOf(node).includes(name);
        const next = force === undefined ? !has : Boolean(force);
        if (next) node.classList.add(name);
        else node.classList.remove(name);
        return next;
      },
    };
  }

  get className() {
    return this._className;
  }

  set className(value) {
    this._className = String(value ?? "");
    this.attributes.class = this._className;
  }

  get textContent() {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join("");
    }
    return this._textContent;
  }

  set textContent(value) {
    this._textContent = String(value ?? "");
    for (const child of this.children) child.parentNode = null;
    this.children = [];
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "hidden") this.hidden = true;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name);
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      this.appendChild(node);
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }

  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parentNode = null;
    return node;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  matches(selector) {
    const trimmed = String(selector).trim();
    if (trimmed.startsWith(".")) {
      return classNamesOf(this).includes(trimmed.slice(1));
    }
    if (trimmed.startsWith("#")) {
      return this.id === trimmed.slice(1);
    }
    const attr = trimmed.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attr) {
      const [, name, value] = attr;
      if (!Object.prototype.hasOwnProperty.call(this.attributes, name))
        return false;
      return value === undefined ? true : this.attributes[name] === value;
    }
    return this.tagName.toLowerCase() === trimmed.toLowerCase();
  }

  walk(predicate, out = []) {
    for (const child of this.children) {
      if (predicate(child)) out.push(child);
      child.walk(predicate, out);
    }
    return out;
  }

  querySelectorAll(selector) {
    const parts = String(selector)
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    return this.walk((node) => parts.some((part) => node.matches(part)));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...extra,
    };
    for (const handler of [...(this.listeners.get(type) ?? [])]) {
      handler(event);
    }
    return event;
  }

  click() {
    return this.dispatch("click");
  }

  focus() {
    this.focusCount += 1;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  getBoundingClientRect() {
    if (classNamesOf(this).includes("kolnd-terminal")) {
      return { left: 0, top: 0, width: 1000, height: 420, right: 1000, bottom: 420 };
    }
    if (classNamesOf(this).includes("kolnd-terminal__measure")) {
      return { left: 0, top: 0, width: 80, height: 20, right: 80, bottom: 20 };
    }
    return { left: 0, top: 0, width: 200, height: 40, right: 200, bottom: 40 };
  }
}

function createFakeDocument() {
  const doc = {
    listeners: new Map(),
    activeElement: null,
    createElement(tag) {
      return new FakeNode(doc, tag);
    },
    createElementNS(namespace, tag) {
      return new FakeNode(doc, tag, namespace);
    },
    addEventListener(type, handler) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, []);
      doc.listeners.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = doc.listeners.get(type);
      if (!list) return;
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
  };
  doc.body = new FakeNode(doc, "body");
  return doc;
}

function createFakeWindow(doc) {
  const win = {
    listeners: new Map(),
    navigator: {
      clipboard: {
        writeText: async () => {},
      },
    },
    addEventListener(type, handler) {
      if (!win.listeners.has(type)) win.listeners.set(type, []);
      win.listeners.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = win.listeners.get(type);
      if (!list) return;
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
  };
  win.document = doc;
  return win;
}

function createEventBus() {
  const handlers = new Map();
  return {
    listenEvent(name, handler) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(handler);
      return () => handlers.get(name)?.delete(handler);
    },
    emit(name, payload) {
      for (const handler of [...(handlers.get(name) ?? [])]) {
        handler({ event: name, id: 1, payload });
      }
    },
    count(name) {
      return handlers.get(name)?.size ?? 0;
    },
  };
}

function createInvoke(overrides = {}) {
  const calls = [];
  const invoke = async (command, args) => {
    calls.push({ command, args });
    if (typeof overrides[command] === "function") {
      return overrides[command](args, calls);
    }
    if (command === "app_validate_launch") {
      const payload = args?.args ?? {};
      return {
        success: true,
        data: {
          appId: payload.appId,
          command: payload.command,
          cwd: payload.cwd,
        },
      };
    }
    if (command === "kolnd_ia_start") {
      return {
        success: true,
        data: {
          status: "ready",
          cols: 122,
          rows: 20,
          pid: 555,
          opencodeAvailable: true,
          logs: [],
          output: "PS C:\\Users\\teste> ",
        },
      };
    }
    return { success: true };
  };
  return { invoke, calls };
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function findButton(root, ariaLabel) {
  return (
    root
      .querySelectorAll("button")
      .find((button) => button.getAttribute("aria-label") === ariaLabel) ?? null
  );
}

function setupPage(options = {}) {
  const doc = createFakeDocument();
  const win = createFakeWindow(doc);
  const container = doc.createElement("div");
  const bus = options.bus ?? createEventBus();
  const overrides = options.invokeOverrides ?? {};
  const fixture = {
    launches: [],
    stops: [],
    launchImpl: options.launchImpl ?? null,
    stopImpl: options.stopImpl ?? null,
  };
  const { invoke, calls } = createInvoke(overrides);
  const page = createIaPage({
    doc,
    win,
    container: options.container === null ? null : container,
    invoke: options.invoke === null ? null : invoke,
    listenEvent:
      options.listenEvent === undefined ? bus.listenEvent : options.listenEvent,
    initialTab: options.initialTab,
    absolemState: options.absolemState ?? { status: "stopped" },
    absolemApp: options.absolemApp,
    onTabChange: options.onTabChange,
    onLaunchAbsolem:
      options.withLaunchHook === false
        ? null
        : async (args) => {
            fixture.launches.push(args);
            if (fixture.launchImpl) return fixture.launchImpl(args);
            return {
              status: "running",
              startedAt: "2026-12-17T12:00:00.000Z",
              source: "hub",
            };
          },
    onStopAbsolem:
      options.withStopHook === false
        ? null
        : async (appId) => {
            fixture.stops.push(appId);
            if (fixture.stopImpl) return fixture.stopImpl(appId);
            return { status: "stopped" };
          },
  });
  return { page, doc, win, container, bus, calls, fixture, root: page.getElement() };
}

test("página IA monta sub-aba Absolem acessível com estado inicial parado", () => {
  const { page, root, container, bus } = setupPage();
  assert.equal(root.parentNode, container);
  assert.equal(
    root.getAttribute("aria-labelledby"),
    root.querySelector(".kolnd-ia__title").id,
  );
  assert.equal(root.dataset.absolemStatus, "stopped");
  assert.equal(root.getAttribute("aria-busy"), "false");
  const status = root.querySelector(".kolnd-ia__status");
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Parado");
  const launch = findButton(root, "Iniciar Absolem");
  const stop = findButton(root, "Parar Absolem");
  assert.ok(launch);
  assert.ok(stop);
  assert.equal(launch.disabled, false);
  assert.equal(stop.parentNode.hidden, true);
  assert.equal(root.querySelector(".kolnd-ia__operation-error").hidden, true);
  assert.equal(root.querySelector(".kolnd-ia__state-error").hidden, true);
  assert.equal(bus.count("app:status"), 1);
  // O terminal só assina os eventos próprios quando a sub-aba é ativada.
  assert.equal(bus.count("kolnd-ia:data"), 0);
  page.destroy();
});

test("Iniciar valida no IPC, bloqueia clique duplicado e aplica o estado running", async () => {
  const pending = deferred();
  const { page, root, calls, fixture, bus } = setupPage({
    launchImpl: () => pending.promise,
  });
  const first = page.launchAbsolem();
  assert.equal(page.getState().launching, true);
  assert.equal(root.getAttribute("aria-busy"), "true");
  const launchButton = findButton(root, "Iniciar Absolem");
  assert.equal(launchButton.disabled, true);
  const second = await page.launchAbsolem();
  assert.equal(second, false);
  await flushPromises();
  assert.equal(fixture.launches.length, 1);
  assert.deepEqual(
    calls.map((call) => call.command),
    ["app_validate_launch"],
  );
  assert.deepEqual(calls[0].args, {
    args: {
      appId: "absolem",
      command: "Absolem.exe",
      cwd: "resources/programs/Absolem",
    },
  });
  pending.resolve({
    status: "running",
    startedAt: "2026-12-17T12:00:00.000Z",
    source: "hub",
  });
  assert.equal(await first, true);
  assert.equal(page.getState().launching, false);
  assert.equal(root.dataset.absolemStatus, "running");
  assert.equal(root.getAttribute("aria-busy"), "false");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Em execução");
  assert.equal(
    root.querySelectorAll(".kolnd-ia__detail-value")[1].textContent,
    "Lançado pelo Hub",
  );
  assert.equal(findButton(root, "Iniciar Absolem").parentNode.hidden, true);
  assert.equal(findButton(root, "Parar Absolem").parentNode.hidden, false);
  assert.equal(root.querySelector(".kolnd-ia__operation-error").hidden, true);
  assert.equal(root.querySelector(".kolnd-ia__live").textContent, "Absolem iniciado.");

  // Clique no botão Parar dispara o fluxo de parada.
  bus.emit("app:status", {
    appId: "absolem",
    status: "stopped",
  });
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Parado");
  assert.equal(root.querySelector(".kolnd-ia__details").hidden, true);
  page.destroy();
});

test("falha ao iniciar mostra erro acessível, mantém Parado e permite tentar de novo", async () => {
  const invokeOverrides = {
    app_validate_launch: async () => ({
      success: false,
      error: { code: "invalid_argument", message: "comando recusado" },
    }),
  };
  const { page, root, calls, fixture } = setupPage({ invokeOverrides });
  assert.equal(await page.launchAbsolem(), false);
  assert.equal(fixture.launches.length, 0);
  assert.equal(calls.length, 1);
  const errorEl = root.querySelector(".kolnd-ia__operation-error");
  assert.equal(errorEl.hidden, false);
  assert.equal(errorEl.getAttribute("role"), "alert");
  assert.equal(errorEl.textContent, "comando recusado");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Parado");
  assert.equal(findButton(root, "Iniciar Absolem").disabled, false);
  assert.equal(root.querySelector(".kolnd-ia__live").textContent, "comando recusado");

  // Segunda tentativa: a validação agora aceita e o lançamento conclui.
  invokeOverrides.app_validate_launch = async (args) => ({
    success: true,
    data: { ...args.args },
  });
  assert.equal(await page.launchAbsolem(), true);
  assert.equal(fixture.launches.length, 1);
  assert.equal(root.dataset.absolemStatus, "running");
  assert.equal(errorEl.hidden, true);
  page.destroy();
});

test("falha no gancho de lançamento exibe mensagem e reabilita o botão", async () => {
  const { page, root, fixture } = setupPage({
    launchImpl: async () => {
      throw new Error("O Absolem já está em execução.");
    },
  });
  assert.equal(await page.launchAbsolem(), false);
  assert.equal(fixture.launches.length, 1);
  const errorEl = root.querySelector(".kolnd-ia__operation-error");
  assert.equal(errorEl.hidden, false);
  assert.equal(errorEl.textContent, "O Absolem já está em execução.");
  const launch = findButton(root, "Iniciar Absolem");
  assert.equal(launch.disabled, false);
  assert.equal(root.getAttribute("aria-busy"), "false");

  // Próxima tentativa com sucesso limpa o erro.
  fixture.launchImpl = null;
  assert.equal(await page.launchAbsolem(), true);
  assert.equal(errorEl.hidden, true);
  assert.equal(errorEl.textContent, "");
  assert.equal(root.dataset.absolemStatus, "running");
  page.destroy();
});

test("validação local bloqueia app errado sem chamar IPC nem gancho", async () => {
  const { page, root, calls, fixture } = setupPage({
    absolemApp: { appId: "kloud-games", command: "x.exe", cwd: "" },
  });
  assert.equal(await page.launchAbsolem(), false);
  assert.equal(calls.length, 0);
  assert.equal(fixture.launches.length, 0);
  assert.match(
    root.querySelector(".kolnd-ia__operation-error").textContent,
    /Absolem/,
  );
  page.destroy();
});

test("sem gancho de lançamento ou invoke mostra erro de integração sem travar", async () => {
  const noHook = setupPage({ withLaunchHook: false });
  assert.equal(await noHook.page.launchAbsolem(), false);
  assert.match(
    noHook.root.querySelector(".kolnd-ia__operation-error").textContent,
    /indisponível/,
  );
  assert.equal(noHook.calls.length, 0);
  noHook.page.destroy();

  const noInvoke = setupPage({ invoke: null });
  assert.equal(await noInvoke.page.launchAbsolem(), false);
  assert.match(
    noInvoke.root.querySelector(".kolnd-ia__operation-error").textContent,
    /indisponível/,
  );
  assert.equal(noInvoke.fixture.launches.length, 0);
  noInvoke.page.destroy();
});

test("evento app:status atualiza estado, erro de processo e ignora payload inválido", () => {
  const { page, root, bus } = setupPage();
  bus.emit("app:status", {
    appId: "absolem",
    status: "running",
    startedAt: "2026-12-17T12:34:00.000Z",
    source: "hub",
  });
  assert.equal(page.getState().absolem.status, "running");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Em execução");
  assert.equal(root.querySelector(".kolnd-ia__details").hidden, false);

  bus.emit("app:status", { appId: "outro", status: "error" });
  assert.equal(page.getState().absolem.status, "running");

  bus.emit("app:status", { appId: "absolem", status: "desconhecido" });
  assert.equal(page.getState().absolem.status, "running");

  bus.emit("app:status", { appId: "absolem", status: "error" });
  assert.equal(page.getState().absolem.status, "error");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Erro");
  const stateError = root.querySelector(".kolnd-ia__state-error");
  assert.equal(stateError.hidden, false);
  assert.equal(stateError.textContent, IA_ABSOLEM_TEXTS.stateError);
  assert.equal(findButton(root, "Iniciar Absolem").parentNode.hidden, false);
  assert.equal(findButton(root, "Parar Absolem").parentNode.hidden, true);

  bus.emit("app:status", { appId: "absolem", status: "stopped" });
  assert.equal(page.getState().absolem.status, "stopped");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Parado");
  assert.equal(stateError.hidden, true);
  page.destroy();
});

test("Parar mostra estado Parando, bloqueia duplicidade e aplica o snapshot final", async () => {
  const pending = deferred();
  const { page, root, fixture } = setupPage({
    absolemState: {
      status: "running",
      startedAt: "2026-12-17T12:00:00.000Z",
      source: "hub",
    },
    stopImpl: () => pending.promise,
  });
  const first = page.stopAbsolem();
  assert.equal(page.getState().stopping, true);
  assert.equal(root.dataset.absolemStatus, "stopping");
  assert.equal(root.getAttribute("aria-busy"), "true");
  assert.equal(root.querySelector(".kolnd-ia__status-label").textContent, "Parando…");
  assert.equal(findButton(root, "Parar Absolem").disabled, true);
  assert.equal(await page.stopAbsolem(), false);
  await flushPromises();
  assert.deepEqual(fixture.stops, ["absolem"]);
  pending.resolve({ status: "stopped" });
  assert.equal(await first, true);
  assert.equal(page.getState().stopping, false);
  assert.equal(root.dataset.absolemStatus, "stopped");
  assert.equal(root.getAttribute("aria-busy"), "false");
  assert.equal(findButton(root, "Iniciar Absolem").parentNode.hidden, false);
  assert.equal(findButton(root, "Parar Absolem").parentNode.hidden, true);
  assert.equal(root.querySelector(".kolnd-ia__live").textContent, "Absolem parado.");

  // Sem sessão em execução, Parar é no-op.
  assert.equal(await page.stopAbsolem(), false);
  assert.equal(fixture.stops.length, 1);
  page.destroy();
});

test("falha ao parar mantém Em execução com erro acessível e permite tentar de novo", async () => {
  const { page, root, fixture } = setupPage({
    absolemState: { status: "running", source: "hub" },
    stopImpl: async () => {
      throw new Error("processo não confirmou a saída");
    },
  });
  assert.equal(await page.stopAbsolem(), false);
  assert.equal(fixture.stops.length, 1);
  assert.equal(root.dataset.absolemStatus, "running");
  assert.equal(root.getAttribute("aria-busy"), "false");
  const errorEl = root.querySelector(".kolnd-ia__operation-error");
  assert.equal(errorEl.hidden, false);
  assert.equal(errorEl.textContent, "processo não confirmou a saída");
  assert.equal(findButton(root, "Parar Absolem").disabled, false);

  fixture.stopImpl = async () => ({ status: "stopped" });
  assert.equal(await page.stopAbsolem(), true);
  assert.equal(errorEl.hidden, true);
  assert.equal(root.dataset.absolemStatus, "stopped");
  page.destroy();
});

test("Parar sem gancho mostra erro fixo sem alterar o estado", async () => {
  const { page, root } = setupPage({
    absolemState: { status: "running" },
    withStopHook: false,
  });
  assert.equal(await page.stopAbsolem(), false);
  assert.equal(root.dataset.absolemStatus, "running");
  assert.equal(
    root.querySelector(".kolnd-ia__operation-error").textContent,
    "Não foi possível encerrar o Absolem.",
  );
  page.destroy();
});

test("ganchos sem snapshot usam fallbacks seguros sem travar a UI", async () => {
  const { page, root, fixture } = setupPage({
    launchImpl: async () => undefined,
  });
  assert.equal(await page.launchAbsolem(), true);
  assert.equal(fixture.launches.length, 1);
  assert.equal(page.getState().absolem.status, "stopped");
  assert.equal(root.querySelector(".kolnd-ia__live").textContent, "Absolem iniciado.");
  assert.equal(root.querySelector(".kolnd-ia__operation-error").hidden, true);

  page.setAbsolemState({ status: "running", source: "hub" });
  fixture.stopImpl = async () => undefined;
  assert.equal(await page.stopAbsolem(), true);
  assert.equal(fixture.stops.length, 1);
  assert.equal(page.getState().absolem.status, "stopped");
  assert.equal(page.getState().absolem.startedAt, null);
  assert.equal(page.getState().absolem.source, null);
  assert.equal(root.querySelector(".kolnd-ia__live").textContent, "Absolem parado.");
  page.destroy();
});

test("sem barramento injetado usa fallback Tauri ausente sem erro", () => {
  const { page, root, fixture } = setupPage({ listenEvent: null });
  assert.equal(root.dataset.absolemStatus, "stopped");
  assert.equal(fixture.launches.length, 0);
  page.destroy();
});

test("event listen/cancel que lançam e callback de aba que falha não derrubam a página", () => {
  const throwingListen = setupPage({
    listenEvent: () => {
      throw new Error("sem barramento");
    },
  });
  assert.ok(throwingListen.root);
  assert.equal(throwingListen.page.getActiveTab(), "absolem");
  throwingListen.page.destroy();

  const throwingUnsubscribe = setupPage({
    listenEvent: (name, handler) => {
      if (name === "app:status") return () => {
        throw new Error("falha ao cancelar");
      };
      return () => {};
    },
    onTabChange: () => {
      throw new Error("callback quebrado");
    },
  });
  assert.equal(throwingUnsubscribe.page.selectTab("opencode"), true);
  assert.equal(throwingUnsubscribe.page.getActiveTab(), "opencode");
  expectNoThrow(() => throwingUnsubscribe.page.destroy());
  assert.equal(throwingUnsubscribe.page.selectTab("absolem"), false);
});

function expectNoThrow(action) {
  let error = null;
  try {
    action();
  } catch (caught) {
    error = caught;
  }
  assert.equal(error, null);
}

test("cliques reais nos botões Iniciar e Parar executam o ciclo completo", async () => {
  const { page, root } = setupPage();
  findButton(root, "Iniciar Absolem").click();
  await flushPromises();
  await flushPromises();
  assert.equal(page.getState().absolem.status, "running");
  assert.equal(root.dataset.absolemStatus, "running");
  findButton(root, "Parar Absolem").click();
  await flushPromises();
  await flushPromises();
  assert.equal(page.getState().absolem.status, "stopped");
  assert.equal(root.dataset.absolemStatus, "stopped");
  page.destroy();
});

test("start monta em container tardio, foca o título e abre OpenCode quando é a aba inicial", async () => {
  const { page, container, root } = setupPage({
    container: null,
    initialTab: "opencode",
  });
  assert.equal(root.parentNode, null);
  assert.equal(page.getActiveTab(), "opencode");
  await flushPromises();
  assert.equal(page.getOpencodeTerminal().getState().status, "ready");
  assert.equal(page.start(), true);
  assert.equal(root.parentNode, null);
  page.mount(container);
  assert.equal(root.parentNode, container);
  assert.equal(page.start(), true);
  assert.equal(page.focusHeading(), true);
  assert.equal(container.querySelector(".kolnd-ia__title").focusCount, 1);
  page.destroy();
  assert.equal(page.start(), false);
});

test("sub-aba OpenCode inicia o terminal uma vez e mantém a sessão ao alternar", async () => {
  const { page, root, calls, bus } = setupPage();
  const opencodeTab = root
    .querySelectorAll("button")
    .find((button) => button.dataset.iaTab === "opencode");
  assert.ok(opencodeTab);
  opencodeTab.click();
  await flushPromises();
  assert.equal(page.getActiveTab(), "opencode");
  const startCalls = calls.filter((call) => call.command === "kolnd_ia_start");
  assert.equal(startCalls.length, 1);
  assert.equal(typeof startCalls[0].args.args.cols, "number");
  assert.equal(typeof startCalls[0].args.args.rows, "number");
  assert.equal(page.getOpencodeTerminal().getState().status, "ready");
  assert.equal(root.querySelector(".kolnd-opencode").dataset.status, "ready");

  // Voltar para Absolem e retornar não encerra nem reinicia a sessão.
  const absolemTab = root
    .querySelectorAll("button")
    .find((button) => button.dataset.iaTab === "absolem");
  absolemTab.click();
  await flushPromises();
  opencodeTab.click();
  await flushPromises();
  assert.equal(
    calls.filter((call) => call.command === "kolnd_ia_start").length,
    1,
  );
  bus.emit("kolnd-ia:data", { data: "saida" });
  await flushPromises();
  assert.equal(page.getOpencodeTerminal().getState().status, "ready");

  page.destroy();
  assert.equal(root.parentNode, null);
  assert.equal(bus.count("app:status"), 0);
  assert.equal(bus.count("kolnd-ia:data"), 0);
  assert.equal(await page.launchAbsolem(), false);
});
