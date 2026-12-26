"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const content = path.join(__dirname, "../addon/content");
const prefsScript = fs.readFileSync(path.join(content, "prefs.js"), "utf8");
const markup = fs.readFileSync(path.join(content, "prefs.xhtml"), "utf8");
const Model = require("../addon/content/model.js");
const UI = require("../addon/content/ui.js");
const L = require("../addon/content/l10n.js");

class Node {
  constructor(tag) {
    this.tag = tag; this.children = []; this.attributes = {}; this.handlers = {};
    const classes = new Set();
    this.classList = { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) };
    this.style = { setProperty(name, value) { this[name] = value; } };
  }
  append(...nodes) { for (const node of nodes) node.parentNode = this; this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  insertBefore(node, reference) { node.parentNode = this; this.children.splice(reference ? this.children.indexOf(reference) : this.children.length, 0, node); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(node => node !== this); this.removed = true; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  querySelectorAll(selector) {
    const keys = selector.split(",").map(value => /^\[([^\]]+)\]$/.exec(value)?.[1]);
    return this.children.flatMap(node => [...(keys.some(key => key && node.getAttribute(key) !== null) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, handler) { this.handlers[name] = handler; }
}

function appFixture() {
  const registrations = [];
  const Zotero = {
    locale: "zh-CN", Prefs: { get: () => undefined, registerObserver(key, callback, global) {
      assert.equal(key, "extensions.zotero-suppl.collectionGuides");
      assert.equal(global, true);
      return callback;
    }, unregisterObserver() {} },
    DataDirectory: { dir: "/data" }, DB: { columnQueryAsync: async () => [] },
    Reader: { _readers: [], registerEventListener() {} },
    Notifier: { registerObserver: () => 1 }, getMainWindows: () => [],
    PreferencePanes: { register: async options => { registrations.push(options); return options.id; } }
  };
  const scope = vm.createContext({ Zotero, SupplModel: Model, SupplL10n: L,
    SupplFiles: class {}, SupplReader: class {},
    PathUtils: { join: (...parts) => parts.join("/") },
    IOUtils: { async makeDirectory() {} } });
  vm.runInContext(fs.readFileSync(path.join(content, "app.js"), "utf8"), scope);
  const app = new scope.SupplApp();
  return { app, scope, Zotero, registrations };
}

test("preferences keep common choices visible and disclose filename rules with keyboard-accessible summaries", () => {
  const advanced = [...markup.matchAll(/<html:details\b[^>]*>([\s\S]+?)<\/html:details>/g)].map(match => match[1]);
  assert.equal(advanced.length, 2);
  for (const group of advanced) {
    assert.match(group, /<html:summary\b/);
    assert.doesNotMatch(group, /data-suppl-(?:pref|number)=/);
  }
  assert.ok(advanced.some(group => group.includes('id="suppl-type-settings"')));
  assert.ok(advanced.some(group => group.includes('id="suppl-exclude-patterns"')));
  assert.match(markup, /aria-describedby="[^"]*suppl-exclude-feedback/);
});

test("preferences expose no material update controls or handlers", () => {
  assert.doesNotMatch(markup + prefsScript, /dailyUpdates|updateIntervalDays|suppl-update-options|setUpdateCheckingEnabled|setUpdateIntervalDays/);
});

test("preference scripts wait for the native fragment load and keep import processing opt-in", async () => {
  assert.match(markup, /<html:textarea\b[^>]*id="suppl-exclude-patterns"/);
  assert.match(markup, /<menulist\b[^>]*\bid="suppl-language"/);
  assert.deepEqual([...markup.matchAll(/<menuitem\b[^>]*\bvalue="([^"]+)"/g)].map(([, value]) => value),
    ["auto", "en-US", "zh-CN"], "Language choices use Zotero's native popup");
  const hideMainHelp = "隐藏只有正文的条目。其他类型和未分类附件仍显示，识别失败的条目保留到重试成功。";
  assert.match(markup, new RegExp(hideMainHelp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(L.t(hideMainHelp, undefined, "en-US"),
    "Hide items with only the main paper. Other types and unclassified files stay visible, as do failed items until a retry succeeds.");
  const prefReads = [], prefWrites = [], documentListeners = new Set(), prefObservers = [], paneObserverIDs = [];
  const registerObserver = (key, callback, global) => {
    assert.equal(key, "extensions.zotero-suppl.hideMainOnly"); assert.equal(global, true);
    const id = Symbol(key); prefObservers.push({ id, callback }); paneObserverIDs.push(id); return id;
  };
  const unregisterObserver = id => {
    const index = prefObservers.findIndex(observer => observer.id === id);
    if (index !== -1) prefObservers.splice(index, 1);
  };
  const notifyObservers = value => { for (const observer of prefObservers) observer.callback(value); };
  const earlierObserverID = Symbol("earlier panel");
  prefObservers.push({ id: earlierObserverID, callback() {} });
  let laterObserverCalls = 0;
  const checkboxes = [...markup.matchAll(/<checkbox[^>]*data-suppl-pref="([^"]+)"/g)]
    .map(([, name]) => {
      const node = Object.assign(new Node("checkbox"), { name, checked: undefined });
      node.setAttribute("data-suppl-pref", name); return node;
    });
  const numbers = [...markup.matchAll(/<html:input[^>]*data-suppl-number="([^"]+)"/g)].map(([, name]) => {
    const node = new Node("input"); node.setAttribute("data-suppl-number", name); return node;
  });
  let root;
  const typeBody = new Node("tbody"), status = new Node("p"), language = new Node("menulist"), exclusions = new Node("textarea");
  const stored = new Map();
  const app = { pref(name, fallback) { prefReads.push([name, fallback]); return stored.get(name) ?? fallback; },
    model: Model, ui: UI,
    restores: [],
    get locale() { return L.resolveLocale(stored.get("language"), { locale: "zh-CN" }); },
    get labels() { return Object.fromEntries(Model.TYPES.map(type => [type.role, this.t(type.label)])); },
    t(message, args) { return L.t(message, args, this.locale); },
    localize(target) { L.localize(target, this.locale); },
    setLanguage(value) { assert.ok(["auto", "en-US", "zh-CN"].includes(value)); stored.set("language", value); },
    setAutoExpandThreshold(value) {
      if (Number(value) < 0) throw new Error("invalid threshold");
      stored.set("autoExpandThreshold", Number(value)); return Number(value);
    },
    setOutlineDepth(value) {
      const depth = Number(value);
      if (!Number.isInteger(depth) || depth < 1 || depth > 20) throw new Error("invalid depth");
      stored.set("outlineDepth", depth); return depth;
    },
    setExcludePatterns(value) { Model.parseExclusions(value); stored.set("excludePatterns", value); return value; },
    setSuffix(role, value) { const normalized = Model.normalizeSuffix(value); stored.set("suffix." + role, normalized); return normalized; },
    refreshCompatibility() { assert.fail("Preferences must not gate on other plugins"); } };
  const document = {
    createElementNS(namespace, tag) { return new Node(tag); },
    getElementById(id) { return id === "zotero-suppl-prefs" ? root : null; },
    addEventListener(type, listener, capture) { assert.equal(type, "load"); assert.equal(capture, true); documentListeners.add(listener); },
    removeEventListener(type, listener, capture) { assert.equal(type, "load"); assert.equal(capture, true); documentListeners.delete(listener); }
  };
  vm.runInNewContext(prefsScript, { document, Zotero: { Suppl: app,
    Prefs: {
      set(key, value, global) {
        prefWrites.push([key, value, global]); stored.set(key.split(".").at(-1), value);
        if (key.endsWith(".hideMainOnly")) notifyObservers(value);
      },
      registerObserver,
      unregisterObserver
    } } });
  assert.equal(checkboxes.filter(checkbox => checkbox.name === "autoProcessImports").length, 1);
  assert.equal(checkboxes.filter(checkbox => checkbox.name === "hideMainOnly").length, 1);
  assert.equal(prefReads.length, 0, "Scripts run before the native preference fragment exists");
  for (const listener of documentListeners) listener({ target: { id: "unrelated-pane" } });
  assert.equal(prefReads.length, 0);
  root = Object.assign(new Node("vbox"), { id: "zotero-suppl-prefs",
    querySelector: selector => selector === "#suppl-type-settings" ? typeBody : selector === "#suppl-language" ? language
      : selector === "#suppl-exclude-patterns" ? exclusions
        : selector === '[data-suppl-pref="hideMainOnly"]' ? checkboxes.find(checkbox => checkbox.name === "hideMainOnly") : status });
  let closed = false;
  const keys = {};
  let visible = true;
  root.isConnected = true; root.getClientRects = () => visible ? [{}] : [];
  root.ownerDocument = { defaultView: { close() { closed = true; }, addEventListener: (type, listener) => { keys[type] = listener; } } };
  root.append(...checkboxes, ...numbers, typeBody, status, language, exclusions);
  for (const listener of documentListeners) listener({ target: root });
  assert.equal(documentListeners.size, 0);
  const paneObserverID = paneObserverIDs.at(-1);
  const laterObserverID = Symbol("later panel");
  prefObservers.push({ id: laterObserverID, callback() { laterObserverCalls++; } });
  const imports = checkboxes.find(checkbox => checkbox.name === "autoProcessImports");
  assert.equal(imports.checked, false);
  assert.deepEqual(numbers.map(node => node.getAttribute("data-suppl-number")), ["outlineDepth", "autoExpandThreshold"]);
  assert.equal(exclusions.value, "");
  exclusions.value = "MinerU.*\\.zip$"; exclusions.handlers.change();
  assert.equal(stored.get("excludePatterns"), exclusions.value);
  exclusions.value = "["; exclusions.handlers.input();
  assert.equal(exclusions.getAttribute("aria-invalid"), "true");
  exclusions.handlers.change();
  assert.equal(stored.get("excludePatterns"), "MinerU.*\\.zip$");
  assert.match(status.textContent, /1/);
  exclusions.value = "^draft"; exclusions.handlers.input();
  assert.equal(exclusions.getAttribute("aria-invalid"), null);
  const threshold = numbers.find(node => node.getAttribute("data-suppl-number") === "autoExpandThreshold");
  const depth = numbers.find(node => node.getAttribute("data-suppl-number") === "outlineDepth");
  const hideMainOnly = checkboxes.find(checkbox => checkbox.name === "hideMainOnly");
  assert.equal(String(threshold.value), "5"); assert.equal(String(depth.value), "3");
  assert.equal(hideMainOnly.checked, false, "Hide MAIN-only entries is off by default");
  threshold.value = "2"; threshold.handlers.change(); assert.equal(stored.get("autoExpandThreshold"), 2);
  threshold.value = "-1"; threshold.handlers.change();
  assert.equal(threshold.getAttribute("aria-invalid"), "true"); assert.equal(stored.get("autoExpandThreshold"), 2);
  depth.value = "4"; depth.handlers.change(); assert.equal(stored.get("outlineDepth"), 4);
  depth.value = "21"; depth.handlers.change();
  assert.equal(depth.getAttribute("aria-invalid"), "true"); assert.equal(stored.get("outlineDepth"), 4);
  hideMainOnly.checked = true; hideMainOnly.handlers.command();
  assert.equal(stored.get("hideMainOnly"), true);
  assert.deepEqual(prefWrites.at(-1), ["extensions.zotero-suppl.hideMainOnly", true, true]);
  stored.set("hideMainOnly", true);
  notifyObservers(false);
  assert.equal(hideMainOnly.checked, false, "The settings checkbox follows the shared native preference");
  root.isConnected = false;
  laterObserverCalls = 0;
  notifyObservers(true);
  assert.equal(laterObserverCalls, 1, "A later observer in the native array still receives the current update");
  await Promise.resolve();
  assert.equal(prefObservers.some(observer => observer.id === paneObserverID), false,
    "The detached pane observer unregisters after the current native array iteration");
  for (const restore of app.restores) restore();
  assert.equal(prefObservers.some(observer => observer.id === paneObserverID), false, "Plugin shutdown cleanup is safe after pane detachment");
  assert.deepEqual(prefReads.find(([name]) => name === "autoProcessImports"), ["autoProcessImports", false]);
  assert.equal(checkboxes.find(checkbox => checkbox.name === "autoClassify").checked, true);
  imports.checked = true;
  imports.handlers.command();
  imports.checked = false;
  imports.handlers.command();
  assert.deepEqual(prefWrites.filter(([key]) => key.endsWith(".autoProcessImports")), [["extensions.zotero-suppl.autoProcessImports", true, true],
    ["extensions.zotero-suppl.autoProcessImports", false, true]]);
  stored.set("autoProcessImports", true);
  root.isConnected = true;
  vm.runInNewContext(prefsScript, { document, Zotero: { Suppl: app, Prefs: {
    registerObserver,
    unregisterObserver
  } } });
  for (const listener of documentListeners) listener({ target: root });
  assert.equal(imports.checked, true, "Reopening the pane preserves the user's enabled setting");
  assert.equal(exclusions.value, "MinerU.*\\.zip$", "Reopening preserves saved exclusion rules");
  assert.equal(typeBody.children.length, Model.TYPES.length, "Reopening displays each supported type once");
  assert.deepEqual(typeBody.querySelectorAll("[data-suffix-role]").map(input => input.getAttribute("data-suffix-role")), Model.ROLES,
    "Settings use the same common-use priority as the material type editors");
  assert.equal(String(threshold.value), "2"); assert.equal(String(depth.value), "4");
  const restoreCount = app.restores.length;
  const reopenedObserverID = paneObserverIDs.at(-1);
  assert.equal(keys.unload, undefined, "Observer cleanup does not depend on the preference window unload");
  const paneUnload = root.handlers.unload;
  assert.equal(typeof paneUnload, "function", "The native fragment container receives the unload listener");
  paneUnload();
  root.sandboxNuked = true;
  assert.equal(prefObservers.some(observer => observer.id === reopenedObserverID), false,
    "The pane's synthetic unload unregisters before its sandbox is destroyed");
  assert.equal(app.restores.length, restoreCount - 1, "Normal unload removes its cleanup closure from app.restores");
  vm.runInNewContext(prefsScript, { document, Zotero: { Suppl: app, Prefs: {
    registerObserver,
    unregisterObserver
  } } });
  for (const listener of documentListeners) listener({ target: root });
  assert.equal(prefObservers.some(observer => observer.id === paneObserverIDs.at(-1)), true, "A pane can register a fresh observer after reopening");
  const shutdownRestoreCount = app.restores.length;
  app.active = false;
  app.restores.at(-1)();
  assert.equal(prefObservers.some(observer => observer.id === paneObserverIDs.at(-1)), false, "Shutdown cleanup unregisters even when the app is inactive");
  assert.equal(app.restores.length, shutdownRestoreCount, "Shutdown cleanup does not mutate the array being iterated");
  const row = typeBody.children.find(node => node.children[1].children[0].attributes["data-suffix-role"] === "SUPPLEMENT");
  const suffix = row.children[1].children[0];
  assert.equal(suffix.placeholder, "_SUPPLEMENT");
  assert.equal(suffix.value, "");
  suffix.value = "_SM"; suffix.handlers.change();
  assert.equal(stored.get("suffix.SUPPLEMENT"), "_SM");
  suffix.value = "../invalid"; suffix.handlers.change();
  assert.equal(stored.get("suffix.SUPPLEMENT"), "_SM", "Invalid suffix does not replace the stored preference");
  assert.equal(suffix.attributes["aria-invalid"], "true");
  const miscRow = typeBody.children.find(node => node.children[1].children[0].attributes["data-suffix-role"] === "OTHER");
  const miscSuffix = miscRow.children[1].children[0];
  assert.equal(miscSuffix.placeholder, "_MISC");
  assert.equal(miscRow.children[0].children[0].children[1].textContent, "杂项");
  miscSuffix.value = "_CUSTOM"; miscSuffix.handlers.change();
  assert.equal(stored.get("suffix.OTHER"), "_CUSTOM");
  assert.doesNotMatch(markup, /zotero-suppl-open-manager/);
  assert.doesNotMatch(markup, /zotero-suppl-disable-zotassets|data-suppl-pref=".*[Cc]ompat/);
  assert.equal(language.value, "auto");
  suffix.value = "_DRAFT"; suffix.handlers.input();
  exclusions.value = "^pending"; exclusions.handlers.input();
  threshold.value = "7"; threshold.handlers.input(); depth.value = "6"; depth.handlers.input();
  const title = row.children[0].children[0].children[1];
  language.value = "en-US"; language.handlers.command();
  assert.equal(stored.get("language"), "en-US");
  assert.equal(title.textContent, "Supplement");
  assert.equal(suffix.value, "_DRAFT", "Language switching preserves the uncommitted suffix");
  assert.equal(exclusions.value, "^pending", "Language switching preserves uncommitted exclusion rules");
  assert.equal(threshold.value, "7"); assert.equal(depth.value, "6");
  assert.equal(stored.get("autoExpandThreshold"), 2); assert.equal(stored.get("outlineDepth"), 4);
  assert.equal(stored.get("suffix.SUPPLEMENT"), "_SM");
  assert.equal(suffix.attributes["aria-label"], "Filename suffix for Supplement");
  assert.equal(root.attributes.lang, "en-US");
  language.value = "auto"; language.handlers.command();
  assert.equal(title.textContent, "补充材料");
  assert.equal(suffix.value, "_DRAFT");
  assert.equal(root.attributes.lang, "zh-CN");
  keys.keydown({ key: "Escape", isComposing: true, preventDefault() { assert.fail("Composition keeps native handling"); } });
  assert.equal(closed, false);
  visible = false;
  keys.keydown({ key: "Escape", preventDefault() { assert.fail("Other preference panes keep native keyboard handling"); } });
  assert.equal(closed, false); visible = true;
  let prevented = false;
  keys.keydown({ key: "Escape", preventDefault() { prevented = true; } });
  assert.ok(closed && prevented);
  assert.equal(stored.get("suffix.SUPPLEMENT"), "_SM", "Escape does not submit the pending suffix");
});

function preferencePane(initial, unrelatedLoads) {
  const { app, Zotero } = appFixture(), prefix = "extensions.zotero-suppl.";
  const root = new Node("vbox"), win = new Node("window"), loads = new Set(), observers = new Set();
  const values = new Map([[prefix + "language", initial]]), writes = [], events = [];
  app.ui = UI;
  app.managerWindows.add({ Event: class { constructor(type) { this.type = type; } }, dispatchEvent: event => events.push(event.type) });
  const document = {
    addEventListener(type, listener, capture) { assert.deepEqual([type, capture], ["load", true]); loads.add(listener); },
    removeEventListener(_type, listener) { loads.delete(listener); },
    createElementNS: (_ns, tag) => new Node(tag)
  };
  vm.runInNewContext(prefsScript, { document, Zotero });
  const load = target => { for (const listener of loads) listener({ target }); };
  for (let i = 0; i < unrelatedLoads; i++) load({ id: `other-${i}` });
  assert.equal(loads.size, 1);
  Zotero.Suppl = app;
  Zotero.Prefs = {
    get: key => values.get(key),
    set(key, value, global) { writes.push([key, value, global]); values.set(key, value); },
    registerObserver(_key, callback) { observers.add(callback); return callback; },
    unregisterObserver: callback => observers.delete(callback)
  };
  root.id = "zotero-suppl-prefs"; root.ownerDocument = { defaultView: win }; root.isConnected = true;
  for (const [, tag, attrs] of markup.matchAll(/<(menulist|menuitem|checkbox|html:input|html:textarea|html:div|html:tbody|html:p)\b([^>]*)>/g)) {
    const node = new Node(tag);
    for (const [, key, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(key, value);
    root.append(node);
  }
  const byID = id => root.children.find(node => node.getAttribute("id") === id);
  root.querySelector = selector => selector.startsWith("#") ? byID(selector.slice(1))
    : root.children.find(node => selector === `[data-suppl-pref="${node.getAttribute("data-suppl-pref")}"]`);
  load(root); load(root);
  assert.deepEqual([loads.size, observers.size, writes.length], [0, 1, 0]);
  return { root, win, byID, prefix, writes, events, observers };
}

test("native load and command sequences apply one language change, preserve drafts and respect Esc handling", () => {
  for (const [delay, initial] of ["auto", "zh-CN", "en-US", "unsupported"].entries()) {
    const { root, win, byID, prefix, writes, events, observers } = preferencePane(initial, delay);
    const menu = byID("suppl-language"), draft = byID("suppl-exclude-patterns");
    assert.equal(menu.getAttribute("native"), "true");
    assert.equal(menu.value, initial === "unsupported" ? "auto" : initial);
    draft.value = "^pending"; draft.handlers.input();
    for (const choice of ["en-US", "zh-CN", "auto", "en-US"]) {
      menu.value = choice;
      menu.handlers.change?.(); menu.handlers.input?.();
      assert.deepEqual(writes, [], choice);
      menu.handlers.command();
      assert.deepEqual(writes.splice(0), [[prefix + "language", choice, true]], choice);
      assert.deepEqual(events.splice(0), ["suppl-language-changed"], choice);
      assert.equal(root.getAttribute("lang"), choice === "auto" ? "zh-CN" : choice);
      assert.deepEqual(root.children.filter(node => node.tag === "menuitem").map(node => node.getAttribute("label")),
        [choice === "en-US" ? "Follow Zotero" : "跟随 Zotero", "English", "简体中文"]);
      assert.equal(draft.value, "^pending");
    }
    menu.value = "unsupported"; menu.handlers.command();
    assert.equal(menu.value, "en-US");
    for (const [connected, visible] of [[false, true], [true, false], [true, true]]) {
      root.isConnected = connected; root.getClientRects = () => visible ? [{}] : [];
      for (const flags of [{ key: "Enter" }, { defaultPrevented: true }, { isComposing: true }, {}]) {
        const actions = []; win.close = () => actions.push("close");
        win.handlers.keydown({ key: "Escape", ...flags, preventDefault: () => actions.push("prevent") });
        assert.deepEqual(actions, connected && visible && !Object.keys(flags).length ? ["prevent", "close"] : [], JSON.stringify(flags));
      }
    }
    root.handlers.unload();
    assert.deepEqual([observers.size, writes.length, events.length], [0, 0, 0]);
  }
});

test("preference inputs validate while typing and commit only valid changes through the app setters", () => {
  const { root, byID, prefix, writes, events } = preferencePane("auto", 0);
  for (const checkbox of root.querySelectorAll("[data-suppl-pref]")) {
    const name = checkbox.getAttribute("data-suppl-pref");
    assert.equal(checkbox.checked, !["autoProcessImports", "hideMainOnly"].includes(name), name);
    for (const checked of [!checkbox.checked, checkbox.checked]) {
      checkbox.checked = checked; checkbox.handlers.change?.();
      assert.deepEqual(writes, [], name);
      checkbox.handlers.command();
      assert.deepEqual(writes.splice(0), [[prefix + name, checked, true]], name);
    }
  }
  for (const node of root.querySelectorAll("[data-suppl-number]")) {
    const name = node.getAttribute("data-suppl-number");
    const min = +node.getAttribute("min"), max = +node.getAttribute("max");
    for (const [value, valid] of [[min, true], [min - 1, false], ["", false], [1.25, false], [max + 1, false], [max, true]]) {
      const context = `${name}=${value}`;
      node.value = String(value); node.handlers.input();
      assert.equal(node.getAttribute("aria-invalid"), valid ? null : "true", context);
      assert.deepEqual(writes, [], context);
      node.handlers.change();
      assert.deepEqual(writes.splice(0), valid ? [[prefix + name, value, true]] : [], context);
    }
  }
  const rules = byID("suppl-exclude-patterns");
  for (const line of ["^draft", "[", "(", "\\.tmp$", ""]) {
    const valid = !["[", "("].includes(line);
    rules.value = `MinerU.*\\.zip$\n${line}\n^temp`; rules.handlers.input();
    assert.equal(rules.getAttribute("aria-invalid"), valid ? null : "true", line);
    assert.deepEqual(writes, []);
    rules.handlers.change();
    assert.deepEqual(writes.splice(0), valid ? [[prefix + "excludePatterns", rules.value, true]] : [], line);
    assert.deepEqual(events.splice(0), valid ? ["suppl-refresh-requested"] : [], line);
  }
  root.handlers.unload();
});

test("validation appears next to each field and follows the language without saving invalid drafts", () => {
  const { byID, writes } = preferencePane("zh-CN", 0);
  const rules = byID("suppl-exclude-patterns"), depth = byID("suppl-outline-depth");
  const rulesMessage = byID("suppl-exclude-feedback"), depthMessage = byID("suppl-depth-feedback");
  rules.value = "^temp\n["; rules.handlers.input();
  depth.value = "21"; depth.handlers.input();
  assert.match(rulesMessage.textContent, /第 2 行/);
  assert.match(depthMessage.textContent, /1 到 20/);
  assert.deepEqual(writes, []);
  const language = byID("suppl-language");
  language.value = "en-US"; language.handlers.command();
  assert.match(rulesMessage.textContent, /line 2/i);
  assert.match(depthMessage.textContent, /1 to 20/);
  depth.value = "3"; depth.handlers.input();
  assert.equal(depthMessage.textContent, "");
  assert.match(rulesMessage.textContent, /line 2/i);
  rules.value = "^temp"; rules.handlers.input();
  assert.equal(rulesMessage.textContent, "");
  assert.equal(writes.length, 1);
});

test("startup refreshes compatibility and registers the packaged menus for parent items and PDFs", async () => {
  const { app, Zotero, registrations } = appFixture();
  const menus = [];
  Zotero.MenuManager = { registerMenu(options) { menus.push(options); return "opaque-" + menus.length; } };
  let compatibilityRefreshes = 0;
  app.refreshCompatibility = async () => { compatibilityRefreshes++; };
  app.installHooks = () => {};
  await app.init({ id: "suppl@example.test", rootURI: "file:///plugin/", version: "test" });
  assert.equal(compatibilityRefreshes, 1);
  assert.equal(registrations[0].image, "file:///plugin/content/icon.svg");
  assert.equal(registrations[0].src, "file:///plugin/content/prefs.xhtml");
  assert.equal(registrations[0].scripts[0], "file:///plugin/content/prefs.js");
  assert.ok(fs.existsSync(path.join(content, "icon.svg")));
  assert.deepEqual(menus.map(menu => menu.target).sort(), ["main/library/item", "main/menubar/tools", "reader/menubar/file"]);
  const parent = { id: 1, isRegularItem: () => true, isFileAttachment: () => false };
  const pdf = { parentID: parent.id, attachmentFilename: "paper.pdf", isFileAttachment: () => true, isPDFAttachment: () => true, isEditable: () => true };
  Zotero.Items = { get: id => id === parent.id ? parent : null };
  app.selectedParents = () => assert.fail("Native menu items must take precedence");
  for (const { target, menus: [submenu] } of menus) {
    assert.equal(submenu.icon, "chrome://zotero-suppl/content/icon.svg");
    for (const entry of submenu.menus) assert.match(entry.icon, /^chrome:\/\/zotero-suppl\/content\/menu-(manage|export|library)\.svg$/);
    const visibleEntries = item => {
      const entries = [];
      for (const entry of submenu.menus) {
        const menuElem = new Node("menuitem");
        let visible = true, enabled = true;
        entry.onShowing(null, { items: [item], menuElem,
          setVisible(value) { visible = value; }, setEnabled(value) { enabled = value; } });
        if (visible) {
          assert.ok(enabled, target);
          assert.equal(menuElem.getAttribute("image"), entry.icon);
          entries.push([menuElem.getAttribute("label"), path.basename(entry.icon)]);
        }
      }
      return entries;
    };
    assert.equal(submenu.menus.length, target === "main/library/item" ? 4 : 3, target);
    assert.deepEqual(visibleEntries(parent), [["管理附件…", "menu-manage.svg"], ["导出全部材料…", "menu-export.svg"],
      ["全局材料…", "menu-library.svg"]], target);
    if (target === "main/library/item") assert.deepEqual(visibleEntries(pdf), [["识别所选", "menu-manage.svg"]]);
  }
});

test("compatibility refresh only finds the retained attachment mover and never disables plugins", async () => {
  const { app, scope } = appFixture();
  const mover = { name: "Zotero Attanger", isActive: true, version: "1.5.6" };
  scope.ChromeUtils = { importESModule: () => ({ AddonManager: { async getAddonsByTypes(types) {
    assert.equal(types[0], "extension");
    return [{ name: "ZotAssets", isActive: true, disable() { assert.fail("Must not disable user plugins"); } }, mover];
  } } }) };
  await app.refreshCompatibility();
  assert.equal(app.attanger, mover);
  assert.equal(app.zotassetsActive, undefined);
  assert.equal(app.zotassets, undefined);
});

test("the native plugin card follows Suppl's stored language, live changes and cleanup", async () => {
  const { app, scope, Zotero } = appFixture();
  app.id = "suppl@example.test";
  app.rootURI = path.join(content, "..") + path.sep;
  const addon = Object.create({ get description() { return "host default"; } });
  addon.id = app.id;
  const card = {}, uri = "chrome://mozapps/content/extensions/aboutaddons.html";
  const doc = { documentURI: uri, querySelectorAll(selector) {
    assert.equal(selector, `addon-card[addon-id="${app.id}"] .addon-description`);
    return [card];
  } };
  const manager = { viewerOriginalURI: uri, document: { querySelector: () => ({ contentDocument: doc }) } };
  const other = { viewerOriginalURI: "about:blank", get document() { assert.fail("Unrelated viewer"); } };
  scope.Services = { wm: { getEnumerator: () => [other, manager] } };
  Zotero.File = { getContentsFromURL: file => fs.readFileSync(file, "utf8") };
  let preference = "en-US", observer;
  Zotero.Prefs = {
    get: () => preference,
    set(_key, value) { preference = value; observer?.(); },
    registerObserver(key, callback, global) {
      assert.equal(key, "extensions.zotero-suppl.language");
      assert.equal(global, true);
      observer = callback;
      return callback;
    },
    unregisterObserver(callback) { assert.equal(callback, observer); observer = null; }
  };
  app.bindPluginDescription(addon);
  assert.match(card.textContent, /Classify/);
  assert.equal(card.textContent, addon.description);
  app.setLanguage("auto");
  assert.match(card.textContent, /分类/);
  Zotero.locale = "en-US";
  app.setLanguage("zh-CN");
  assert.match(addon.description, /分类/);
  app.setLanguage("auto");
  assert.match(card.textContent, /Classify/);
  await app.shutdown();
  assert.equal(observer, null);
  assert.equal(Object.hasOwn(addon, "description"), false);
  assert.equal(card.textContent, "host default");
});

test("startup does not migrate or rename regex-excluded legacy attachments", async () => {
  const { app, Zotero } = appFixture();
  const record = { materialId: "11111111-1111-4111-8111-000000000001",
    attachmentUid: "22222222-2222-4222-8222-000000000001", role: "OTHER", index: 1,
    version: 1, current: true, numbered: false };
  let writes = 0;
  const item = { id: 1, parentID: 9, deleted: false, attachmentFilename: "MinerU cache.zip",
    getTags: () => [{ tag: Model.encodeMetadata(record).replace("suppl/", "zotero-suppl:") }],
    isEditable: () => true, setTags() { writes++; }, setField() { writes++; return true; }, async saveTx() { writes++; } };
  Zotero.Prefs.get = key => key === "extensions.zotero-suppl.excludePatterns" ? "MinerU.*\\.zip$" : undefined;
  Zotero.Items = { getAsync: async () => item, loadDataTypes: async () => {} };
  Zotero.DB.columnQueryAsync = async () => [item.id];
  Zotero.logError = error => assert.fail(error.message);
  app.refreshCompatibility = async () => {};
  app.installHooks = app.registerMenus = () => {};
  await app.init({ id: "suppl@example.test", rootURI: "file:///plugin/", version: "test" });
  assert.equal(app.ready, true);
  assert.equal(writes, 0);
});

for (const failed of [1, 2]) test(`legacy migration failure at ${failed} does not block other saves, preferences or startup`, async () => {
  const { app, Zotero } = appFixture();
  const saved = [], errors = [];
  const records = [1, 2].map(id => ({ materialId: "11111111-1111-1111-1111-111111111111",
    attachmentUid: "22222222-2222-2222-2222-" + String(id).padStart(12, "0"), role: "SUPPLEMENT", index: id,
    version: 1, current: true, numbered: true }));
  const items = records.map((record, index) => ({ id: index + 1, parentID: 9, deleted: false,
    tags: [{ tag: Model.encodeMetadata(record).replace("suppl/", "zotero-suppl:").replace(":supplement:", ":SUPPLEMENT:") }],
    getTags() { return this.tags; }, setTags(tags) { this.tags = tags; }, isEditable: () => true,
    setField: () => true, async saveTx() { if (this.id === failed) throw new Error("save failed"); saved.push(this.id); } }));
  Zotero.Items = { getAsync: async id => items.find(item => item.id === id), loadDataTypes: async () => {} };
  Zotero.DB.columnQueryAsync = async () => [1, 2];
  Zotero.logError = error => errors.push(error.message);
  app.refreshCompatibility = async () => {};
  let hooks = 0;
  app.installHooks = () => hooks++;
  app.registerMenus = () => {};
  await app.init({ id: "suppl@example.test", rootURI: "file:///plugin/", version: "test" });
  assert.equal(app.ready, true); assert.equal(hooks, 1);
  assert.deepEqual(saved, [3 - failed]); assert.deepEqual(errors, ["save failed"]);
  assert.match(app.errors.get(failed), /标签迁移未保存/);
  for (let index = 0; index < items.length; index++) assert.deepEqual(Model.readMetadata(items[index].tags), records[index]);
});

test("the main toolbar SVG opens the current scope on command and global on contextmenu, then removes its entry", async () => {
  const { app } = appFixture();
  const toolbar = new Node("toolbar"), anchor = new Node("button"); toolbar.append(anchor);
  const original = () => "native-view";
  const window = { ZoteroPane: { viewItems: original }, document: {
    querySelector: selector => selector === "#zotero-tb-note-add" ? anchor : selector === "#zotero-items-toolbar" ? toolbar : null,
    getElementById: id => toolbar.children.find(node => node.id === id),
    createXULElement: tag => Object.assign(new Node(tag), { style: {} })
  } };
  let opened = 0, contextual = 0; app.rootURI = "file:///plugin/"; app.openGlobalMaterials = () => opened++;
  app.openCurrentMaterials = async target => { assert.equal(target, window); contextual++; };
  app.addWindow(window); app.addWindow(window);
  const buttons = toolbar.children.filter(node => node.id === "zotero-suppl-toolbar");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].children[0].style.listStyleImage, "url(file:///plugin/content/icon.svg)");
  assert.match(buttons[0].attributes["aria-label"], /所选条目或目录.*右键.*全局/);
  buttons[0].handlers.command(); await Promise.resolve(); assert.equal(contextual, 1); assert.equal(opened, 0);
  let prevented = false, stopped = false;
  buttons[0].handlers.contextmenu({ preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(opened, 1); assert.ok(prevented && stopped);
  app.removeWindow(window);
  assert.equal(window.ZoteroPane.viewItems, original);
  assert.ok(!toolbar.children.some(node => node.id === "zotero-suppl-toolbar"));
});
