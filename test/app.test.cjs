"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
global.SupplModel = require("../addon/content/model.js");
global.SupplL10n = require("../addon/content/l10n.js");
const App = require("../addon/content/app.js");

function fixture(openReader = async () => ({}), importFromFile) {
  const items = new Map();
  const prefs = new Map();
  const quitCalls = [];
  class Item {
    constructor(id, parentID, regular = false) {
      Object.assign(this, { id, parentID, regular, libraryID: 1, tags: [], fields: { title: "PDF" },
        dirty: false, calls: [], attachmentFilename: "Paper.pdf", attachmentPath: "C:/files/Paper.pdf", linked: false,
        loaded: new Set(["primaryData", "tags", "itemData"]) });
      items.set(id, this);
    }
    isAttachment() { return !this.regular; }
    isRegularItem() { return this.regular; }
    isFileAttachment() { return !this.regular; }
    isPDFAttachment() { return false; }
    isLinkedFileAttachment() { return this.linked; }
    isEditable() { return true; }
    setField(field, value, loadIn) {
      this.calls.push([field, value, loadIn]);
      const key = field === 12 ? "title" : field;
      const changed = this.fields[key] !== value;
      this.fields[key] = value;
      if (changed && !loadIn) this.dirty = true;
      return changed;
    }
    getTags() { return this.tags; }
    getField(field) { return this.fields[field] || ""; }
    setTags(tags) { this.tags = tags; this.dirty = true; }
    hasChanged() { return this.dirty; }
    fromJSON(json) { this.tags = json.tags; this.setField("title", json.title); return "original-return"; }
    async renameAttachmentFile(...args) {
      this.renameArgs = args;
      if (this.nativeRename) return this.nativeRename(...args);
      const result = this.renameResult ?? true;
      if (result === true) this.attachmentFilename = args[0];
      return result;
    }
    async getBestAttachment() { this.bestCalls = (this.bestCalls || 0) + 1; return "native-best"; }
    async getFilePathAsync() { return "C:/files/" + this.attachmentFilename; }
    getAttachments() {
      assert.ok(this.loaded.has("childItems"), "childItems must be loaded");
      return [...items.values()].filter(item => item.parentID === this.id).map(item => item.id);
    }
    getAnnotations() {
      assert.ok(this.loaded.has("childItems"), "childItems must be loaded");
      return this.annotations || [];
    }
    async loadDataType(type) {
      if (type === "primaryData" && this.dbAttachmentPath !== undefined) this.attachmentPath = this.dbAttachmentPath;
      if (type === "tags" && this.dbTags) this.tags = JSON.parse(JSON.stringify(this.dbTags));
      if (type === "itemData" && this.dbTitle !== undefined) this.fields.title = this.dbTitle;
      this.loaded.add(type);
    }
    async loadAllData() {
      for (const type of ["primaryData", "tags", "itemData", "childItems"]) await this.loadDataType(type);
    }
    async saveTx() {
      this.saved = (this.saved || 0) + 1;
      this.dbTags = JSON.parse(JSON.stringify(this.tags)); this.dbTitle = this.fields.title;
      this.dbAttachmentPath = this.attachmentPath;
      this.dirty = false; return this.id;
    }
    async save(options) { return this.saveTx(options); }
    async reload(types, unchanged) {
      this.reloadArgs = [types, unchanged]; this.tags = JSON.parse(JSON.stringify(this.dbTags || []));
      this.fields.title = this.dbTitle || "PDF";
    }
    _clearChanged() { this.dirty = false; }
  }
  global.Zotero = { Item, isWin: true, locale: "zh-CN", ItemFields: { getID: () => 12 },
    Prefs: { get: key => prefs.get(key), set: (key, value) => prefs.set(key, value) },
    Libraries: { get: id => ({ name: "Library " + id }) },
    Items: {
      get: id => items.get(id), getAsync: async id => Array.isArray(id) ? id.map(key => items.get(key)) : items.get(id),
      async loadDataTypes(objects, types = ["primaryData", "tags", "itemData", "childItems"]) {
        for (const type of types) for (const item of objects) {
          if (!item.loaded.has(type)) await item.loadDataType(type);
        }
      }
    },
    File: { pathToFile: value => ({ path: value, normalize() {}, isSymlink: () => false }) },
    DB: { columnQueryAsync: async () => [10] }, Tags: { init: async () => {} }, Reader: { open: openReader },
    Attachments: { LINK_MODE_LINKED_FILE: 2, LINK_MODE_LINKED_URL: 3, importFromFile,
      getFileBaseNameFromItem: (_item, options) => "Paper - " + options.attachmentTitle },
    Utilities: { Internal: { quit(...args) { quitCalls.push({ receiver: this, args }); return "native-quit"; } } },
    logError: () => {}, MenuManager: { unregisterMenu() {} }, PreferencePanes: { unregister() {} } };
  global.PathUtils = { filename: value => path.posix.basename(value) };
  const nativeQuit = Zotero.Utilities.Internal.quit;
  const app = new App();
  app.uuid = () => randomUUID();
  app.installHooks();
  const parent = new Item(1, null, true), item = new Item(10, 1);
  const record = { materialId: randomUUID(), attachmentUid: randomUUID(), role: "SUPPLEMENT",
    index: 1, version: 1, current: true, numbered: true };
  app.cache.set(item, record); app.parentIDs.set(item.id, parent.id);
  return { app, parent, item, record, Item, items, quitCalls, nativeQuit };
}

test("internal quit sends a cancellable request and preserves restart arguments, native receiver and restoration", async () => {
  const { app, quitCalls, nativeQuit } = fixture();
  let cancel = true;
  const requests = [];
  global.Components = { interfaces: { nsISupportsPRBool: {} }, classes: {
    "@mozilla.org/supports-PRBool;1": { createInstance: () => ({ data: false }) },
  } };
  global.Services = { obs: { notifyObservers(subject, topic, data) {
    assert.equal(topic, "quit-application-requested"); requests.push(data); subject.data = cancel;
  } } };
  try {
    assert.equal(Zotero.Utilities.Internal.quit(true), undefined);
    assert.equal(quitCalls.length, 0);
    cancel = false;
    assert.equal(Zotero.Utilities.Internal.quit(true, "retained"), "native-quit");
    assert.deepEqual(quitCalls[0].args, [true, "retained"]);
    assert.equal(quitCalls[0].receiver, Zotero.Utilities.Internal);
    assert.equal(Zotero.Utilities.Internal.quit(), "native-quit");
    assert.deepEqual(requests, ["restart", "restart", null]);
  }
  finally { await app.shutdown(); }
  assert.equal(Zotero.Utilities.Internal.quit, nativeQuit);
});

test("menu cleanup uses the opaque keys returned by the native registration API", async () => {
  const { app } = fixture();
  const registered = [], removed = [];
  Zotero.MenuManager.registerMenu = options => {
    const key = "native-key-" + registered.length;
    assert.notEqual(options.menuID, key);
    registered.push(key);
    return key;
  };
  Zotero.MenuManager.unregisterMenu = key => removed.push(key);
  app.registerMenus();
  await app.shutdown();
  assert.equal(registered.length, 3);
  assert.deepEqual(removed, registered);
});

test("menu actions open chrome windows without promise inspection and report action failures", async () => {
  const { app } = fixture();
  const registrations = [], opened = [], errors = [];
  Zotero.MenuManager.registerMenu = options => { registrations.push(options); return options.menuID; };
  const window = { get then() { throw new Error("Chrome Window.then must not be read"); } };
  app.openManager = () => { opened.push("manage"); return window; };
  app.openGlobalMaterials = () => { opened.push("library"); return window; };
  app.report = message => errors.push(message);
  app.registerMenus();
  const entries = registrations[0].menus[0].menus;
  try {
    await entries[0].onCommand();
    await entries[2].onCommand();
    assert.deepEqual(opened, ["manage", "library"]);
    assert.deepEqual(errors, []);
    app.exportParents = async () => { throw new Error("Export failed"); };
    await entries[1].onCommand();
    app.openManager = () => { throw new Error("Window failed"); };
    await entries[0].onCommand();
    assert.deepEqual(errors, ["Export failed", "Window failed"]);
  } finally { await app.shutdown(); }
});

test("all parent menus use the plugin SVG while child icons, language and selection state stay independent", async () => {
  const { app, parent } = fixture();
  const menus = [];
  Zotero.MenuManager.registerMenu = options => { menus.push(options); return options.menuID; };
  app.selectedParents = () => [parent];
  const menuNode = () => {
    const attributes = new Map(), classes = new Set();
    return { attributes, classList: { add: name => classes.add(name), contains: name => classes.has(name) },
      setAttribute: (name, value) => attributes.set(name, value), style: { setProperty(name, value) { this[name] = value; } } };
  };
  try {
    app.registerMenus();
    assert.deepEqual(menus.map(registration => registration.target), ["main/library/item", "main/menubar/tools", "reader/menubar/file"]);
    for (const registration of menus) {
      const submenu = registration.menus[0], parentNode = menuNode();
      assert.equal(submenu.icon, "chrome://zotero-suppl/content/icon.svg");
      submenu.onShowing(null, { menuElem: parentNode });
      assert.equal(parentNode.attributes.get("label"), "Zotero Suppl");
      assert.equal(parentNode.attributes.get("image"), submenu.icon);
      assert.equal(parentNode.style.listStyleImage, "url(" + submenu.icon + ")");
      assert.ok(parentNode.classList.contains("menu-iconic"));
      assert.equal(submenu.menus.length, registration.target === "main/library/item" ? 4 : 3);
      for (const [index, entry] of submenu.menus.entries()) {
        const node = menuNode();
        let enabled;
        entry.onShowing(null, { menuElem: node, setEnabled: value => { enabled = value; } });
        const icon = ["manage", "export", "library", "manage"][index];
        assert.equal(entry.icon, "chrome://zotero-suppl/content/menu-" + icon + ".svg");
        assert.equal(node.attributes.get("image"), entry.icon);
        assert.equal(node.style.listStyleImage, "url(" + entry.icon + ")");
        assert.ok(node.classList.contains("menuitem-iconic"));
        assert.equal(enabled, true);
      }
    }
    app.selectedParents = () => [];
    for (const registration of menus) {
      for (const [index, entry] of registration.menus[0].menus.entries()) {
        let enabled;
        entry.onShowing(null, { menuElem: menuNode(), setEnabled: value => { enabled = value; } });
        assert.equal(enabled, index === 2);
      }
    }
    const node = menuNode(), entry = menus[0].menus[0].menus[0];
    app.setLanguage("en-US");
    entry.onShowing(null, { menuElem: node, setEnabled() {} });
    assert.equal(node.attributes.get("label"), "Manage attachments…");
    app.setLanguage("zh-CN");
    entry.onShowing(null, { menuElem: node, setEnabled() {} });
    assert.equal(node.attributes.get("label"), "管理附件…");
  } finally { await app.shutdown(); }
});

test("Zotero 11 menus use the originating window and native selection even when the global pane differs", async () => {
  const { app, parent, item, Item } = fixture(), menus = [], actions = [];
  const other = new Item(2, null, true), win = { ZoteroPane: { libraryView: null } };
  Zotero.version = "11.0";
  Zotero.MenuManager.registerMenu = menu => menus.push(menu);
  Zotero.getMainWindow = () => assert.fail("A menu with native context must not use the global window");
  const menuElem = { ownerDocument: { defaultView: win }, setAttribute() {}, classList: { add() {} }, style: { setProperty() {} } };
  app.openManager = (parents, owner) => actions.push(["manage", parents, owner]);
  app.exportParents = (parents, owner) => actions.push(["export", parents, owner]);
  app.openGlobalMaterials = (scope, owner) => actions.push(["global", scope, owner]);
  try {
    app.registerMenus();
    assert.equal(menus[2].target, "main/menubar/file");
    assert.deepEqual(menus[2].menus[0].enableForTabTypes, ["reader/*"]);
    for (const menu of menus) {
      const [manage, exp, all] = menu.menus[0].menus;
      let enabled;
      const context = { items: [], menuElem, setEnabled: value => { enabled = value; } };
      manage.onShowing(null, context);
      assert.equal(enabled, false);
      context.items.push(item, parent);
      manage.onShowing(null, context);
      assert.equal(enabled, true);
      const pending = manage.onCommand(null, context);
      context.items.splice(0, 2, other);
      await pending;
      await exp.onCommand(null, context);
      await all.onCommand(null, context);
      assert.deepEqual(actions.splice(0), [["manage", [parent], win], ["export", [other], win], ["global", null, win]]);
    }
  } finally { await app.shutdown(); }
});

test("Zotero 11 continuous opens keep the original window during file checks without overriding explicit windows", async () => {
  const opened = [], first = {}, second = {};
  let active = first;
  const { app, item, record } = fixture(async (_id, _location, options) => { opened.push(options.window); });
  Zotero.version = "11.0";
  Zotero.getMainWindow = () => active;
  app.setMetadata(item, { ...record, role: "MAIN", numbered: false });
  app.recordsFor = async () => [];
  app.requireFiles = async () => { active = second; };
  try {
    const options = Object.freeze({ allowDuplicate: true });
    await Zotero.Reader.open(item.id, null, options);
    await Zotero.Reader.open(item.id, null, { window: first });
    await Zotero.Reader.open(item.id);
    assert.strictEqual(opened[0], first);
    assert.strictEqual(opened[1], first);
    assert.strictEqual(opened[2], second);
  } finally { await app.shutdown(); }
});

test("Zotero 11 read separately bypasses continuous reading only in the new window's own tab load", async () => {
  const native = { itemID: 10 }, opened = [];
  const { app, item, record } = fixture(async (id, _, options) => { opened.push(options.window); return native; });
  app.setMetadata(item, { ...record, role: "MAIN", numbered: false });
  Zotero.version = "11.0";
  app.enhanceOutline = () => {};
  app.requireFiles = async () => { throw new Error("No continuous sources"); };
  app.report = () => {};
  const win = { addEventListener(type, handler) { assert.equal(type, "load"); queueMicrotask(handler); }, ZoteroPane: {},
    Zotero_Tabs: { getTabIDByItemID: id => id === item.id ? "single" : null,
      getLoadPromise: tabID => Zotero.Reader.open(item.id, null, { tabID, window: win }) } };
  Zotero.openMainWindow = ({ readerTabState }) => { assert.equal(readerTabState.itemID, item.id); return win; };
  Zotero.Reader.getByTabID = id => id === "single" ? native : null;
  try {
    const opening = Zotero.Reader.open(item.id, null, { supplSingle: true, openInWindow: true, allowDuplicate: true });
    await assert.rejects(Zotero.Reader.open(item.id, null, { window: {} }), /No continuous sources/);
    assert.equal(await opening, native);
    assert.deepEqual(opened, [win]);
    await assert.rejects(Zotero.Reader.open(item.id, null, { window: win }), /No continuous sources/);
  } finally { await app.shutdown(); }
});

test("language switching updates the toolbar and open windows without changing metadata, filenames or scope", async () => {
  const { app, item, record } = fixture();
  app.setMetadata(item, record);
  const before = JSON.stringify({ tags: item.tags, filename: item.attachmentFilename, title: item.getField("title"), record: app.metadata(item) });
  const attributes = new Map(), events = [];
  const main = { document: { getElementById: () => ({ setAttribute: (name, value) => attributes.set(name, value) }) } };
  app.windows.set(main, () => {});
  const live = { closed: false, Event: class { constructor(type) { this.type = type; } },
    dispatchEvent: event => events.push(event.type), close() { this.closed = true; } };
  const closed = { closed: true, dispatchEvent() { assert.fail("Do not dispatch to a closed window"); }, close() {} };
  app.managerWindows.add(live); app.managerWindows.add(closed);
  const scope = { kind: "items", parentIDs: [1, 2], label: "所选 2 个条目" }, key = JSON.stringify(scope);
  try {
    assert.equal(app.pref("language", "auto"), "auto");
    assert.equal(app.setLanguage("en-US"), "en-US");
    assert.equal(app.pref("language", "auto"), "en-US");
    assert.equal(app.labels.MAIN, "Main");
    assert.equal(app.scopeLabel(scope), "Selected items: 2");
    assert.match(attributes.get("tooltiptext"), /Left click.*right click/);
    assert.deepEqual(events, ["suppl-language-changed"]);
    assert.throws(() => app.setLanguage("javascript:en-US"), /Unsupported interface language/);
    assert.equal(app.pref("language", "auto"), "en-US");
    app.setLanguage("auto");
    assert.equal(app.labels.MAIN, "正文");
    assert.equal(app.scopeLabel(scope), "所选 2 个条目");
    assert.equal(JSON.stringify(scope), key);
    assert.equal(JSON.stringify({ tags: item.tags, filename: item.attachmentFilename, title: item.getField("title"), record: app.metadata(item) }), before);
  } finally { await app.shutdown(); }
});

test("Esc closes tracked material windows and unload removes the handler while IME and handled Esc keep the window open", async () => {
  const { app } = fixture(), listeners = new Map();
  const window = { closed: false, document: { documentURI: "chrome://zotero-suppl/content/library.xhtml" },
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: name => listeners.delete(name),
    close() { this.closed = true; listeners.get("unload")({ target: this.document }); } };
  try {
    app.trackWindow(window);
    const escape = listeners.get("keydown");
    for (const event of [{ key: "Enter" }, { key: "Escape", isComposing: true }, { key: "Escape", defaultPrevented: true }]) {
      escape({ ...event, preventDefault() { assert.fail("This key must retain native handling"); } });
    }
    assert.equal(window.closed, false);
    let prevented = false;
    escape({ key: "Escape", preventDefault() { prevented = true; } });
    assert.ok(prevented && window.closed);
    assert.equal(app.managerWindows.has(window), false);
    assert.equal(listeners.has("keydown"), false);
  } finally { await app.shutdown(); }
});

test("custom suffix preferences take effect on rename and migrate only automatic attachment tags", async () => {
  const { app, item } = fixture();
  const before = { ...app.metadata(item) };
  try {
    item.tags = [{ tag: SupplModel.encodeMetadata(before).replace("suppl/", "zotero-suppl:").replace(":supplement:", ":SUPPLEMENT:") },
      { tag: "材料：补充材料" }, { tag: "zotero-suppl:sha256:" + "a".repeat(64) }, { tag: "Keep This User Tag" }, { tag: "材料：用户自定义" }];
    app.setMetadata(item, before);
    assert.ok(item.getTags().some(tag => tag.tag === "suppl/supplement"));
    assert.ok(item.getTags().some(tag => tag.tag === "suppl/sha256:" + "a".repeat(64)));
    assert.ok(item.getTags().some(tag => tag.tag === "Keep This User Tag"));
    assert.ok(item.getTags().some(tag => tag.tag === "材料：用户自定义"));
    assert.ok(item.getTags().filter(tag => tag.tag.startsWith("suppl/")).every(tag => tag.tag === tag.tag.toLowerCase()));
    assert.ok(!item.getTags().some(tag => tag.tag === "材料：补充材料" || tag.tag.startsWith("zotero-suppl:")));
    app.setSuffix("SUPPLEMENT", "_SM");
    await item.renameAttachmentFile("Paper.pdf");
    assert.match(item.attachmentFilename, /_SM(?:-01)?\.pdf$/);
    assert.equal(SupplModel.readMetadata(item.getTags()).filenameSuffix, "_SM");
    app.setSuffix("SUPPLEMENT", "");
    await item.renameAttachmentFile(item.attachmentFilename);
    assert.match(item.attachmentFilename, /_SUPPLEMENT(?:-01)?\.pdf$/);
    assert.equal(SupplModel.readMetadata(item.getTags()).filenameSuffix, undefined);
    assert.equal(app.metadata(item).attachmentUid, before.attachmentUid);
  } finally { await app.shutdown(); }
});

test("citekey lookup uses native data then readonly BBT then a unique legacy Extra key", async () => {
  const { app, items } = fixture();
  const parent = items.get(1);
  try {
    parent.fields.citationKey = "Native2026";
    Zotero.BetterBibTeX = { KeyManager: { get() { assert.fail("Native key must take precedence"); } } };
    assert.equal(await app.citationKeyFor(parent), "Native2026");
    parent.fields.citationKey = "";
    Zotero.BetterBibTeX.KeyManager.get = id => ({ citationKey: "BBT" + id });
    assert.equal(await app.citationKeyFor(parent), "BBT1");
    delete Zotero.BetterBibTeX;
    parent.fields.extra = "Citation-Key: Legacy2026";
    assert.equal(await app.citationKeyFor(parent), "Legacy2026");
    parent.fields.extra += "\nBibtex: Other2026";
    await assert.rejects(app.citationKeyFor(parent), /多个 citekey/);
    parent.fields.extra = "";
    await assert.rejects(app.citationKeyFor(parent), /没有 citekey/);
  } finally { await app.shutdown(); }
});

test("custom suffixes format once and remember the generated suffix when preferences change during native rename", async () => {
  const { app, item, record } = fixture();
  try {
    item.attachmentFilename = "Loss.pdf";
    app.setSuffix("SUPPLEMENT", "s");
    await app.applyRecord(item, record);
    assert.equal(item.attachmentFilename, "Losss-01.pdf");
    assert.equal(app.metadata(item).filenameSuffix, "s");
    app.setSuffix("SUPPLEMENT", "_SM");
    let finish;
    item.nativeRename = name => new Promise(resolve => { finish = () => { item.attachmentFilename = name; resolve(true); }; });
    const rename = item.renameAttachmentFile("Fresh.pdf");
    for (let turn = 0; turn < 20 && !finish; turn++) await Promise.resolve();
    assert.equal(typeof finish, "function", "The native rename reached its test gate");
    app.setSuffix("SUPPLEMENT", "_SI");
    finish(); await rename;
    assert.equal(item.attachmentFilename, "Fresh_SM-01.pdf");
    assert.equal(app.metadata(item).filenameSuffix, "_SM");
    delete item.nativeRename;
    await item.renameAttachmentFile(item.attachmentFilename);
    assert.equal(item.attachmentFilename, "Fresh_SI-01.pdf");
    assert.equal(app.metadata(item).filenameSuffix, "_SI");
    const tried = [];
    item.nativeRename = name => { tried.push(name); if (tried.length === 1) return -1; item.attachmentFilename = name; return true; };
    await item.renameAttachmentFile("Changed.pdf", { unique: true });
    assert.deepEqual(tried, ["Changed_SI-01.pdf", "Changed 2_SI-01.pdf"]);
  } finally { await app.shutdown(); }
});

test("hooks leave native importFromFile, its arguments, promises and caller notifications untouched", async () => {
  const calls = [], commits = [];
  let result;
  function native(...args) { calls.push({ receiver: this, args }); return result; }
  const { app, item } = fixture(undefined, native);
  const receiver = Zotero.Attachments;
  Zotero.Notifier = { commit: async queue => commits.push(queue) };
  try {
    assert.equal(receiver.importFromFile, native);
    for (const saveOptions of [undefined, Object.freeze({ skipSelect: true, notifierQueue: {} })]) {
      const input = Object.freeze({ file: "C:/files/Paper.pdf", saveOptions });
      result = Promise.resolve(item);
      const imported = receiver.importFromFile(input, "extra");
      assert.equal(imported, result);
      assert.equal(await imported, item);
      assert.equal(calls.at(-1).receiver, receiver);
      assert.equal(calls.at(-1).args[0], input);
      assert.equal(calls.at(-1).args[1], "extra");
    }
    const failure = new Error("native import failed");
    result = Promise.reject(failure);
    await assert.rejects(receiver.importFromFile({ file: "bad.pdf" }), error => error === failure);
    assert.equal(calls.length, 3);
    assert.deepEqual(commits, []);
    assert.deepEqual(item.calls, []);
    assert.equal(item.saved, undefined);
  } finally { await app.shutdown(); }
  assert.equal(receiver.importFromFile, native);
});

test("native rename notifications wait until the applied suffix is persisted before maintenance reads the item", async () => {
  const { app, item } = fixture();
  const seen = [], save = item.saveTx;
  app.reader = { notify: async () => {}, shutdown: async () => {} };
  app.processItems = async changes => { if (changes.has(item.id)) seen.push((await app.readMetadata(item)).filenameSuffix); };
  item.saveTx = async () => { const result = await save.call(item); await app.notify("modify", "item", [item.id]); return result; };
  item.nativeRename = async name => { item.attachmentFilename = name; await item.saveTx(); return true; };
  try {
    app.setSuffix("SUPPLEMENT", "_SM");
    await item.renameAttachmentFile("External.pdf"); await app.notificationDrain;
    assert.equal(item.attachmentFilename, "External_SM-01.pdf");
    assert.deepEqual(seen, ["_SM"]);
    assert.equal(app.metadata(item).filenameSuffix, "_SM");
    assert.equal(app.mutating, 0);
  } finally { await app.shutdown(); }
});

test("missing continuous sources reject before native open while explicit single-file requests keep native behavior", async () => {
  const { app, item, record, parent, Item } = fixture();
  for (const restore of app.restores.splice(0).reverse()) restore();
  let native = 0, sequences = 0;
  Zotero.Reader.open = async () => { native++; return { itemID: item.id }; };
  app.reader = { open: async host => { sequences++; return { host }; }, shutdown: async () => {} };
  app.report = () => {};
  app.installHooks();
  const supplement = new Item(11, parent.id);
  item.isPDFAttachment = supplement.isPDFAttachment = () => true;
  app.setMetadata(item, { ...record, role: "MAIN" });
  app.setMetadata(supplement, { ...record, materialId: app.uuid(), attachmentUid: app.uuid() });
  await item.saveTx(); await supplement.saveTx();
  const mainPath = item.getFilePathAsync, supplementPath = supplement.getFilePathAsync;
  try {
    item.getFilePathAsync = async () => false;
    await assert.rejects(Zotero.Reader.open(item.id), /文件缺失/);
    assert.equal(native, 0); assert.equal(sequences, 0);
    assert.match(app.fileErrors.get(item.id), /Paper\.pdf/);
    item.getFilePathAsync = mainPath;
    supplement.getFilePathAsync = async () => false;
    await assert.rejects(Zotero.Reader.open(item.id), /文件缺失/);
    assert.equal(native, 0); assert.equal(sequences, 0);
    supplement.getFilePathAsync = supplementPath;
    await Zotero.Reader.open(item.id);
    assert.equal(native, 1); assert.equal(sequences, 1);
    assert.equal(app.fileErrors.has(item.id), false); assert.equal(app.fileErrors.has(supplement.id), false);
    item.getFilePathAsync = async () => false;
    await Zotero.Reader.open(item.id, null, { supplSingle: true });
    assert.equal(native, 2); assert.equal(sequences, 1);
  } finally { await app.shutdown(); }
});

test("title writes are synchronous, preserve native return values and bypass loadIn", async () => {
  const { app, item } = fixture();
  try {
    assert.equal(item.setField("title", "Attanger filename.pdf"), true);
    assert.equal(item.fields.title, "supplement-01");
    assert.equal(item.setField(12, "Other.pdf"), false);
    item.setField("title", "Database original title", true);
    assert.equal(item.fields.title, "Database original title");
    assert.deepEqual(item.calls.at(-1), ["title", "Database original title", true]);
  } finally { await app.shutdown(); }
});

test("rename preserves options and errors, adds exactly one marker", async () => {
  const { app, item } = fixture();
  try {
    const options = { overwrite: false, unique: false, out: {} };
    item.renameResult = -1;
    assert.equal(await item.renameAttachmentFile("Changed.pdf", options, "legacy"), -1);
    assert.equal(item.renameArgs[0], "Changed_SUPPLEMENT-01.pdf");
    assert.strictEqual(item.renameArgs[1], options);
    assert.equal(item.renameArgs[2], "legacy");
    item.renameResult = true;
    await item.renameAttachmentFile(item.renameArgs[0], options);
    assert.equal(item.renameArgs[0], "Changed_SUPPLEMENT-01.pdf");
  } finally { await app.shutdown(); }
});

test("unique native renames keep collision numbers before the marker without overwriting or losing out", async () => {
  const { app, item } = fixture();
  try {
    const options = { overwrite: true, unique: true, updateTitle: true, out: {} };
    const occupied = new Set(["Changed_SUPPLEMENT-01.pdf", "Changed 2_SUPPLEMENT-01.pdf"]), tried = [];
    item.nativeRename = async (name, nativeOptions, rest) => {
      tried.push(name);
      assert.equal(nativeOptions.overwrite, false);
      assert.equal(nativeOptions.unique, false);
      assert.equal(nativeOptions.updateTitle, true);
      assert.strictEqual(nativeOptions.out, options.out);
      assert.equal(rest, "legacy");
      if (occupied.has(name)) return -1;
      item.attachmentFilename = name; occupied.add(name);
      nativeOptions.out.titleUpdated = true;
      return true;
    };
    assert.equal(await item.renameAttachmentFile("Changed.pdf", options, "legacy"), true);
    assert.deepEqual(tried, ["Changed_SUPPLEMENT-01.pdf", "Changed 2_SUPPLEMENT-01.pdf", "Changed 3_SUPPLEMENT-01.pdf"]);
    assert.equal(item.attachmentFilename, "Changed 3_SUPPLEMENT-01.pdf");
    assert.equal(occupied.size, 3);
    assert.equal(options.unique, true);
    assert.equal(options.overwrite, true);
    assert.equal(options.out.titleUpdated, true);
    item.nativeRename = async () => -2;
    assert.equal(await item.renameAttachmentFile("Other.pdf", options), -2);
  } finally { await app.shutdown(); }
});

test("legacy boolean unique arguments retain native collision behavior and the final marker", async () => {
  const { app, item } = fixture();
  try {
    let calls = 0;
    item.nativeRename = async (name, options) => {
      assert.equal(options.overwrite, false);
      assert.equal(options.unique, false);
      if (!calls++) return -1;
      item.attachmentFilename = name;
      return true;
    };
    assert.equal(await item.renameAttachmentFile("Legacy.pdf", false, true), true);
    assert.equal(item.attachmentFilename, "Legacy 2_SUPPLEMENT-01.pdf");
  } finally { await app.shutdown(); }
});

test("resolved linked aliases with different Windows case are not renamed out from under another attachment", async () => {
  const { app, item, Item } = fixture();
  try {
    item.linked = true;
    const alias = new Item(11, 1); alias.attachmentFilename = "paper.pdf";
    Zotero.DB.columnQueryAsync = async () => [10, 11];
    assert.equal(await item.renameAttachmentFile("Changed.pdf"), -2);
    assert.equal(item.renameArgs, undefined);
  } finally { await app.shutdown(); }
});

test("metadata refresh retains file-operation failures and never adds parent tags", async () => {
  const { app, item, parent, record } = fixture();
  try {
    app.setMetadata(item, record); await item.saveTx();
    app.fileErrors.set(item.id, "Rename refused; target exists");
    await app.readMetadata(item);
    assert.equal(app.fileErrors.get(item.id), "Rename refused; target exists");
    assert.deepEqual(parent.tags, []);
  } finally { await app.shutdown(); }
});

test("metadata reads between import saves preserve the pending path, title and tags", async () => {
  const { app, item, record } = fixture();
  try {
    item.attachmentPath = "";
    await item.saveTx();
    const importedPath = "C:/storage/10/Imported.pdf";
    const pendingRecord = { ...record, version: 2, current: false };
    item.attachmentPath = importedPath;
    app.setMetadata(item, pendingRecord);
    const metadata = await app.readMetadata(item);
    assert.equal(item.attachmentPath, importedPath);
    assert.equal(item.getField("title"), SupplModel.titleFor(pendingRecord));
    assert.deepEqual(metadata, pendingRecord);
    assert.equal(item.hasChanged(), true);
    await item.saveTx();
    assert.equal(item.dbAttachmentPath, importedPath);
    assert.deepEqual(SupplModel.readMetadata(item.dbTags), pendingRecord);
  } finally { await app.shutdown(); }
});

test("loading a parent's attachments preserves its unsaved item data", async () => {
  const { app, parent, item } = fixture();
  try {
    parent.setField("title", "Saved title");
    await parent.saveTx();
    parent.setField("title", "Pending title");
    assert.deepEqual(await app.attachmentsFor(parent), [item]);
    assert.equal(parent.getField("title"), "Pending title");
    assert.equal(parent.hasChanged(), true);
  } finally { await app.shutdown(); }
});

test("material reads load cold tags, item data and child items without reloading attachment primary data", async () => {
  const { app, parent, item, record } = fixture();
  try {
    parent.setField("title", "Parent title");
    await parent.saveTx();
    parent.fields.title = "Not loaded";
    parent.loaded.delete("itemData");
    app.setMetadata(item, record);
    await item.saveTx();
    item.tags = [];
    item.fields.title = "Not loaded";
    item.loaded.delete("tags");
    item.loaded.delete("itemData");
    item.attachmentPath = "C:/storage/10/Pending.pdf";
    item.annotations = [101];
    const records = await app.recordsFor(parent);
    assert.deepEqual(records, [{ ...record, itemID: item.id }]);
    assert.equal(item.getField("title"), SupplModel.titleFor(record));
    assert.equal(item.attachmentPath, "C:/storage/10/Pending.pdf");
    assert.deepEqual(item.getAnnotations(), [101]);
    assert.equal(parent.getField("title"), "Parent title");
  } finally { await app.shutdown(); }
});

test("another parent's notification survives a held mutation", async () => {
  const { app, Item } = fixture();
  try {
    Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", true);
    const otherParent = new Item(2, null, true), added = new Item(20, 2);
    app.reader = { notify: async () => {}, shutdown: async () => {} };
    const managed = []; app.manageParent = async parent => { managed.push(parent.id); };
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const held = app.mutate(() => gate);
    await app.notify("add", "item", [added.id], {});
    assert.equal(managed.length, 0);
    release(); await held; await app.notificationDrain;
    assert.deepEqual(managed, [otherParent.id]);
  } finally { await app.shutdown(); }
});

test("import processing defaults off and enabling it affects added attachments", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    const added = new Item(20, parent.id), calls = [];
    app.manageParent = async (...args) => { calls.push(args); };
    await app.processItems([[added.id, true]]);
    assert.deepEqual(calls, []);
    app.setMetadata(item, record);
    await app.processItems([[item.id, false]]);
    assert.deepEqual(calls, [[parent, false, false]], "Managed metadata maintenance remains enabled");
    Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", true);
    await app.processItems([[added.id, true]]);
    assert.deepEqual(calls.at(-1), [parent, false, true]);
    calls.length = 0;
    await app.processItems([[added.id, false]]);
    assert.deepEqual(calls, [], "Unmanaged edits are not new imports");
  } finally { await app.shutdown(); }
});

test("managed maintenance leaves imported siblings untouched without gating on ZotAssets", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.setMetadata(item, record);
    const added = new Item(20, parent.id);
    added.attachmentFilename = "measurements.csv";
    const applied = [];
    app.applyRecord = async target => { applied.push(target.id); };
    app.zotassetsActive = true;
    await app.manageParent(parent, false, false);
    assert.deepEqual(applied, [item.id]);
    assert.deepEqual(added.getTags(), []);
    assert.equal(added.attachmentFilename, "measurements.csv");
    await app.manageParent(parent, true);
    assert.ok(applied.includes(added.id), "An explicit scan still discovers the new sibling");
  } finally { await app.shutdown(); }
});

test("manual type changes touch only the material and siblings whose numbering actually changes", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.setMetadata(item, record);
    const supplement = new Item(20, parent.id), data = new Item(21, parent.id), code = new Item(22, parent.id);
    for (const [target, role, index, numbered] of [[supplement, "SUPPLEMENT", 2, true], [data, "DATA", 1, false], [code, "CODE", 1, false]]) {
      target.attachmentFilename = "File" + target.id + ".pdf";
      app.setMetadata(target, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role, index, numbered });
    }
    code.getFilePathAsync = () => assert.fail("Unrelated types must not perform file I/O");
    const before = JSON.stringify(code.getTags()), applied = [], applyRecord = app.applyRecord.bind(app);
    app.applyRecord = async (target, metadata) => { applied.push(target.id); await applyRecord(target, metadata); };
    await app.setRole(item, "DATA");
    assert.deepEqual(new Set(applied), new Set([item.id, supplement.id, data.id]));
    assert.equal(app.metadata(supplement).numbered, false);
    assert.equal(app.metadata(data).numbered, true);
    assert.equal(app.metadata(item).numbered, true);
    assert.equal(JSON.stringify(code.getTags()), before);
    applied.length = 0;
    await app.setRole(item, "DATA");
    assert.deepEqual(applied, [], "Selecting the saved type does no file I/O");
  } finally { await app.shutdown(); }
});

test("a type save's native notifications do not recheck unrelated canonical files during maintenance", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.reader = { notify: async () => {}, shutdown: async () => {} };
    item.attachmentFilename = "Paper_SUPPLEMENT.pdf";
    app.setMetadata(item, { ...record, numbered: false }); await item.saveTx();
    const code = new Item(20, parent.id);
    code.attachmentFilename = "Paper_CODE.py";
    app.setMetadata(code, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role: "CODE", numbered: false });
    await code.saveTx();
    let fileReads = 0;
    code.getFilePathAsync = async () => { fileReads++; return "C:/files/Paper_CODE.py"; };
    const save = item.saveTx.bind(item);
    item.saveTx = async () => { await save(); await app.notify("modify", "item", [item.id], {}); };
    await app.setRole(item, "DATA"); await app.notificationDrain;
    await app.queues.get(parent.id);
    assert.equal(fileReads, 0);
    assert.equal(app.metadata(item).role, "DATA");
  } finally { await app.shutdown(); }
});

test("clearing an attachment's type removes managed filename and title markers while preserving URL, checksums, user tags and other versions", async () => {
  for (const count of [0, 1, 4]) for (const numbered of [false, true]) await checkClearedAttachment(count, numbered);
});

async function checkClearedAttachment(count, numbered) {
  const { app, parent, item, record, Item } = fixture();
  try {
    item.attachmentFilename = numbered ? "Paper_SM-01.pdf" : "Paper_SM.pdf";
    item.fields.url = "https://example.test/material.pdf";
    item.tags = [{ tag: "my-label", type: 0 }, { tag: "zotero-suppl:sha256:" + "a".repeat(64), type: 1 }];
    app.setMetadata(item, { ...record, filenameSuffix: "_SM", version: count + 1, numbered });
    const history = Array.from({ length: count }, (_, i) => {
      const prior = new Item(20 + i, parent.id);
      app.setMetadata(prior, { ...record, attachmentUid: randomUUID(), current: false, version: i + 1, numbered: false });
      return [prior, JSON.stringify(prior.getTags())];
    });
    await app.setRole(item, "");
    assert.equal(app.metadata(item), null);
    assert.equal(SupplModel.readMetadata(item.getTags()), null);
    assert.equal(item.attachmentFilename, "Paper.pdf");
    assert.deepEqual(item.renameArgs, ["Paper.pdf", { overwrite: false, unique: false, updateTitle: false }]);
    assert.equal(item.getField("title"), "Paper.pdf");
    assert.equal(item.getField("url"), "https://example.test/material.pdf");
    assert.deepEqual(item.getTags(), [{ tag: "my-label", type: 0 }, { tag: "suppl/sha256:" + "a".repeat(64), type: 1 }]);
    for (const [prior, tags] of history) assert.equal(JSON.stringify(prior.getTags()), tags);
    assert.equal(app.parentIDs.has(item.id), false);
    const remaining = await app.recordsFor(parent);
    assert.equal(remaining.length, count);
    const { current, conflicts } = SupplModel.resolveMaterials(remaining);
    assert.deepEqual(current, []);
    assert.deepEqual(conflicts.map(c => c.reasons), count ? [["no-current"]] : []);
  } finally { await app.shutdown(); }
}

test("a failed classification clear restores the persisted tags and metadata", async () => {
  const { app, item, record } = fixture();
  try {
    item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
    app.setMetadata(item, record); await item.saveTx();
    const tags = JSON.stringify(item.getTags());
    item.saveTx = async () => { throw new Error("clear save failed"); };
    await assert.rejects(app.setRole(item, ""), /clear save failed/);
    assert.equal(JSON.stringify(item.getTags()), tags);
    assert.deepEqual(app.metadata(item), record);
    assert.equal(app.parentIDs.get(item.id), item.parentID);
    assert.equal(item.attachmentFilename, "Paper_SUPPLEMENT-01.pdf");
  } finally { await app.shutdown(); }
});

test("manual clearing cannot immediately reclassify through sibling save notifications with import processing enabled", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", true);
    app.reader = { notify: async () => {}, shutdown: async () => {} };
    app.setMetadata(item, record);
    const other = new Item(20, parent.id);
    app.setMetadata(other, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), index: 2 });
    const save = other.saveTx.bind(other), scans = [];
    other.saveTx = async () => { await save(); await app.notify("modify", "item", [other.id], {}); };
    app.manageParent = async (...args) => { scans.push(args); };
    await app.setRole(item, ""); await app.notificationDrain;
    assert.equal(app.metadata(item), null);
    assert.deepEqual(scans, [[parent, false, false]]);
  } finally { await app.shutdown(); }
});

test("classification clearing refuses collisions, missing sources and shared file aliases without losing metadata", async () => {
  for (const problem of ["collision", "missing", "alias"]) {
    const { app, item, record } = fixture();
    try {
      item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
      app.setMetadata(item, record); await item.saveTx();
      const tags = JSON.stringify(item.getTags());
      if (problem === "collision") item.renameResult = -1;
      if (problem === "missing") item.getFilePathAsync = async () => false;
      if (problem === "alias") app.hasFileAliases = async () => true;
      await assert.rejects(app.setRole(item, ""));
      assert.equal(item.attachmentFilename, "Paper_SUPPLEMENT-01.pdf", problem);
      assert.equal(JSON.stringify(item.getTags()), tags, problem);
      assert.deepEqual(app.metadata(item), record, problem);
    } finally { await app.shutdown(); }
  }
});

test("PDF overwrite identification ignores generated type evidence, preserves identity and leaves siblings alone", async () => {
  for (const previousRole of ["SUPPLEMENT", "OTHER", "PR", "MAIN"]) {
    const { app, item, record, parent, Item } = fixture();
    try {
      const previous = { ...record, role: previousRole, numbered: false, version: 3, filenameSuffix: "_CUSTOM" };
      item.attachmentFilename = "Paper_CUSTOM.pdf";
      item.isPDFAttachment = () => true;
      app.setMetadata(item, previous); await item.saveTx();
      const sibling = new Item(20, parent.id);
      sibling.attachmentFilename = "data.csv";
      const calls = [];
      Zotero.PDFWorker = { getFullText: async (...args) => { calls.push(args); return { text: "Peer Review File\nReviewer comments" }; } };
      await app.identifyAttachments([item]);
      assert.deepEqual(calls, [[item.id, 2, false]], previousRole);
      const expected = { ...previous, role: "PR" }; delete expected.filenameSuffix;
      assert.deepEqual(await app.readMetadata(item), expected, previousRole);
      assert.equal(item.attachmentFilename, "Paper_PR.pdf", previousRole);
      assert.equal(app.metadata(sibling), null);
      assert.equal(sibling.saved, undefined);
    } finally { await app.shutdown(); }
  }
});

test("PDF overwrite clears an unknown classification but preserves saved types on extraction failure", async () => {
  for (const fails of [false, true]) {
    const { app, item, record } = fixture();
    try {
      item.isPDFAttachment = () => true;
      item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
      app.setMetadata(item, record); await item.saveTx();
      Zotero.PDFWorker = { getFullText: async () => {
        if (fails) throw new Error("PDF extraction failed");
        return { text: "Not enough evidence" };
      } };
      const results = await app.identifyAttachments([item]);
      if (fails) {
        assert.match(results[0].error, /PDF extraction failed/);
        assert.deepEqual(app.metadata(item), record);
        assert.equal(item.attachmentFilename, "Paper_SUPPLEMENT-01.pdf");
      } else {
        assert.equal(results[0].role, null);
        assert.equal(app.metadata(item), null);
        assert.equal(item.attachmentFilename, "Paper.pdf");
        assert.equal(item.getField("title"), "Paper.pdf");
        await app.identifyAttachments([item]);
        assert.equal(app.metadata(item), null, "The old generated title must not restore the previous type");
      }
    } finally { await app.shutdown(); }
  }
});

test("classification clearing keeps a user-supplied title and restores generated titles on save failure", async () => {
  for (const fails of [false, true]) {
    const { app, item, record } = fixture();
    try {
      item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
      app.setMetadata(item, record);
      if (!fails) item.fields.title = "My descriptive title";
      await item.saveTx();
      const title = item.getField("title");
      if (fails) {
        item.saveTx = async () => { throw new Error("save failed"); };
        await assert.rejects(app.setRole(item, ""), /save failed/);
      } else await app.setRole(item, "");
      assert.equal(item.getField("title"), title);
    } finally { await app.shutdown(); }
  }
});

test("PDF overwrite excludes ignored and noneditable files and records independent failures", async () => {
  const { app, item, record, parent, Item } = fixture();
  try {
    const ignored = new Item(20, parent.id), locked = new Item(21, parent.id), plain = new Item(22, parent.id);
    for (const target of [item, ignored, locked]) target.isPDFAttachment = () => true;
    locked.isEditable = () => false;
    app.setExcludePatterns("^Ignored"); ignored.attachmentFilename = "Ignored.pdf";
    app.setMetadata(item, record); item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
    Zotero.PDFWorker = { getFullText: async id => { assert.equal(id, item.id); return { text: "Peer Review File" }; } };
    const results = await app.identifyAttachments([locked, ignored, plain, item]);
    assert.equal(results.length, 2);
    assert.match(results[0].error, /权限/);
    assert.equal(results[1].role, "PR");
    assert.equal(ignored.saved, undefined); assert.equal(locked.saved, undefined); assert.equal(plain.saved, undefined);
  } finally { await app.shutdown(); }
});

test("PDF overwrite waits for earlier parent edits and keeps real descriptive title evidence", async () => {
  const { app, item, record, parent } = fixture();
  try {
    item.isPDFAttachment = () => true;
    app.setMetadata(item, record); await item.saveTx();
    let release, extracted = 0;
    const earlier = app.enqueue(parent.id, () => new Promise(resolve => { release = resolve; }));
    await Promise.resolve();
    Zotero.PDFWorker = { getFullText: async () => { extracted++; return { text: "No distinctive heading" }; } };
    const pending = app.identifyAttachments([item]);
    await Promise.resolve();
    assert.equal(extracted, 0);
    app.setMetadata(item, { ...record, role: "OTHER", numbered: false });
    item.attachmentFilename = "Paper_MISC.pdf";
    item.fields.title = "Peer Review";
    await item.saveTx();
    release(); await earlier;
    const results = await pending;
    assert.equal(results[0].role, "PR");
    assert.equal(extracted, 1);
    assert.equal(item.attachmentFilename, "Paper_PR.pdf");
  } finally { await app.shutdown(); }
});

test("failed clear rollback never overwrites a newly occupied original filename and retains an actionable file error", async () => {
  const { app, item, record } = fixture();
  try {
    item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
    app.setMetadata(item, record); await item.saveTx();
    const attempts = [];
    item.nativeRename = async (name, options) => {
      attempts.push([name, options.overwrite]);
      if (attempts.length === 1) { item.attachmentFilename = name; return true; }
      return -1;
    };
    item.saveTx = async () => { throw new Error("metadata save failed"); };
    await assert.rejects(app.setRole(item, ""), /metadata save failed/);
    assert.deepEqual(attempts, [["Paper.pdf", false], ["Paper_SUPPLEMENT-01.pdf", false]]);
    assert.equal(item.attachmentFilename, "Paper.pdf");
    assert.deepEqual(app.metadata(item), record);
    assert.match(app.fileErrors.get(item.id), /-1/);
  } finally { await app.shutdown(); }
});

test("PDF-only library menus expose only overwrite identification using the native context selection", async () => {
  const { app, item, parent, Item } = fixture(), registrations = [];
  try {
    item.isPDFAttachment = () => true;
    const other = new Item(20, parent.id); other.isPDFAttachment = () => true;
    Zotero.MenuManager.registerMenu = options => { registrations.push(options); return options.menuID; };
    app.selectedParents = () => assert.fail("PDF context must not use the active reader selection");
    const identified = [], reports = [];
    app.identifyAttachments = async items => { identified.push(items); return [{ role: "PR" }]; };
    app.openManager = () => assert.fail("PDF actions must not open the parent management panel");
    app.report = message => reports.push(message);
    app.registerMenus();
    const entries = registrations[0].menus[0].menus;
    const nativeContext = { items: [item, other], menuElem: { classList: { add() {} }, setAttribute() {},
      style: { setProperty() {} } }, setEnabled() {} };
    const visible = [];
    for (const entry of entries) {
      entry.onShowing(null, { ...nativeContext, setVisible(value) { if (value) visible.push(entry); } });
    }
    assert.deepEqual(visible, [entries[3]]);
    const command = visible[0].onCommand(null, nativeContext);
    nativeContext.items.length = 0;
    await command;
    assert.deepEqual(identified, [[item, other]]);
    assert.equal(reports.length, 1);
    assert.match(reports[0], /识别完成/);
    app.selectedParents = () => [parent];
    for (const selection of [[parent], [parent, item], []]) {
      const shown = [];
      for (const entry of entries) entry.onShowing(null, { ...nativeContext, items: selection,
        setVisible(value) { if (value) shown.push(entry); } });
      assert.deepEqual(shown, entries.slice(0, 3));
    }
  } finally { await app.shutdown(); }
});

test("repeated explicit identification skips saved types rather than overriding them from filename or PDF text", async () => {
  const { app, parent, item, record } = fixture();
  try {
    item.attachmentFilename = "measurements.csv";
    item.isPDFAttachment = () => true;
    const manual = { ...record, role: "OTHER", numbered: false };
    app.setMetadata(item, manual);
    Zotero.PDFWorker = { getFullText: () => assert.fail("Classified files must not be scanned again") };
    await app.manageParent(parent, true); await app.manageParent(parent, true);
    assert.deepEqual(await app.readMetadata(item), manual);
  } finally { await app.shutdown(); }
});

async function checkMainReidentification(title, doi, text) {
  const { app, parent, item } = fixture();
  try {
    app.cache.delete(item); item.isPDFAttachment = () => true;
    parent.fields.title = title;
    if (doi) parent.fields.DOI = doi;
    let extracted = 0;
    Zotero.PDFWorker = { getFullText: async () => { extracted++; return { text }; } };
    const managed = await app.manageParent(parent, true);
    assert.equal(app.metadata(item)?.role, "MAIN", title);
    assert.deepEqual(managed.failures, []);
    await app.setRole(item, "");
    assert.equal(app.metadata(item), null);
    const results = await app.identifyAttachments([item]);
    assert.equal(results[0].role, "MAIN");
    assert.equal(app.metadata(item)?.role, "MAIN");
    assert.equal(extracted, 2);
  } finally { await app.shutdown(); }
}

test("a main PDF can be automatically identified and reidentified after clearing its saved type", async () => {
  const title = "Measuring light patterns with a continuous-flow test rig";
  for (const label of ["ABSTRACT", "Abstract", "摘要"]) {
    await checkMainReidentification(title, "", `${title} Authors ${label}: We report reaction optimization. Introduction`);
  }
});

test("clearing a supplement does not prevent fresh paragraph-based identification", async () => {
  const { app, item, record } = fixture();
  try {
    item.isPDFAttachment = () => true; item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
    app.setMetadata(item, record); await item.saveTx(); await app.setRole(item, "");
    Zotero.PDFWorker = { getFullText: async () => ({ text: "Supporting Information Photoredox reaction optimization Authors Experimental methods" }) };
    const results = await app.identifyAttachments([item]);
    assert.equal(results[0].role, "SUPPLEMENT");
    assert.equal(app.metadata(item)?.role, "SUPPLEMENT");
  } finally { await app.shutdown(); }
});

test("unlabeled main PDFs reach automatic management and forced reidentification", async () => {
  for (const [title, doi] of [
    ["Tracking Reflections Across a Glass-Liquid Boundary in a Model Chamber", "10.5555/FixtureLetters.120.001234"],
    ["Foldable sensor-grid prototypes", "10.5555/fixture.2020.115"],
  ]) {
    for (const prefix of ["DOI: ", "https://doi.org/"]) {
      await checkMainReidentification(title, doi, `${title}\nAuthors\nWe report experimental results.\n${prefix}${doi}`);
    }
  }
});

test("parent identification reports extraction failures while classifying other attachments and retrying", async () => {
  const { app, parent, item, Item } = fixture();
  try {
    app.cache.delete(item); item.isPDFAttachment = () => true;
    const data = new Item(20, parent.id); data.attachmentFilename = "measurements.csv";
    const reports = []; app.report = message => reports.push(message);
    Zotero.PDFWorker = { getFullText: async () => { throw new Error("PDF extraction unavailable"); } };
    const result = await app.manageParent(parent, true);
    assert.equal(result?.failures.length, 1);
    assert.match(result.failures[0], /Paper.pdf.*PDF extraction unavailable/);
    assert.equal(app.metadata(item), null); assert.equal(app.metadata(data)?.role, "DATA");
    assert.match(reports.join("\n"), /PDF extraction unavailable/);
    Zotero.PDFWorker = { getFullText: async () => ({ text: "Supporting Information Experimental methods" }) };
    assert.equal((await app.manageParent(parent, true)).failures.length, 0);
    assert.equal(app.metadata(item)?.role, "SUPPLEMENT");
  } finally { await app.shutdown(); }
});

test("empty or invalid extracted text cannot clear an existing type during forced identification", async () => {
  for (const text of [null, {}, { text: "  \n " }]) {
    const { app, item, record } = fixture();
    try {
      item.isPDFAttachment = () => true; app.setMetadata(item, record); await item.saveTx();
      Zotero.PDFWorker = { getFullText: async () => text };
      const results = await app.identifyAttachments([item]);
      assert.ok(results[0].error);
      assert.deepEqual(app.metadata(item), record);
    } finally { await app.shutdown(); }
  }
});

test("unclassified MISC PDFs inspect two pages for Peer Review File and receive PR instead of MAIN or OTHER", async () => {
  const { app, parent, item } = fixture();
  try {
    app.cache.delete(item);
    item.isPDFAttachment = () => true;
    item.attachmentContentType = "application/pdf";
    item.attachmentFilename = "Yu et al._2024_Role of critical stress in quantifying the magnitude of fluid-injection triggered earthquakes_MISC.pdf";
    item.fields.title = "misc";
    const extracted = [];
    Zotero.PDFWorker = { getFullText: async (...args) => {
      extracted.push(args);
      return { text: Array(14).fill("License and anonymous peer reviewer attribution.").join("\n") + "\nPeer Review File\nRole of Critical Stress" };
    } };
    await app.manageParent(parent, true);
    assert.deepEqual(extracted, [[item.id, 2, false]]);
    assert.equal(app.metadata(item).role, "PR");
    assert.equal(item.getField("title"), "pr");
    assert.match(item.attachmentFilename, /_PR\.pdf$/);
    assert.doesNotMatch(item.attachmentFilename, /_MISC/);
    await app.manageParent(parent, true);
    assert.equal(extracted.length, 1, "Saved classifications are not re-extracted");
  } finally { await app.shutdown(); }
});

test("failed PDF extraction and existing saved MISC roles are not overwritten by the PR fallback", async () => {
  for (const saved of [false, true]) {
    const { app, parent, item, record } = fixture();
    try {
      app.cache.delete(item);
      item.isPDFAttachment = () => true;
      item.attachmentFilename = "Paper_MISC.pdf";
      if (saved) app.setMetadata(item, { ...record, role: "OTHER", numbered: false });
      app.report = () => {};
      let calls = 0;
      Zotero.PDFWorker = { getFullText: async () => { calls++; throw new Error("PDF extraction unavailable"); } };
      await app.manageParent(parent, true);
      assert.equal(app.metadata(item)?.role || null, saved ? "OTHER" : null);
      assert.equal(calls, saved ? 0 : 1);
    } finally { await app.shutdown(); }
  }
});

test("trash and permanent deletion restore the surviving filename and title without changing its identity or slot", async () => {
  for (const event of ["trash", "delete"]) for (const count of [1, 2, 5]) {
    const { app, parent, item, record, Item, items } = fixture();
    try {
      app.reader = { notify: async () => {}, shutdown: async () => {} };
      const survivors = Array.from({ length: count }, (_, i) => {
        const source = i ? new Item(10 + i, parent.id) : item;
        const prior = { ...record, version: i + 1, current: i + 1 === count,
          attachmentUid: i ? randomUUID() : record.attachmentUid };
        const stem = i ? `Revision${i}` : "Paper";
        source.attachmentFilename = stem + "_SUPPLEMENT-01.pdf";
        app.setMetadata(source, prior);
        return { source, stem, prior };
      });
      const extra = new Item(20, parent.id);
      app.setMetadata(extra, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), index: 2 });
      await app.readMetadata(extra);
      if (event === "trash") extra.deleted = true;
      else items.delete(extra.id);
      await app.notify(event, "item", [extra.id], {});
      await app.queues.get(parent.id);
      for (const { source, stem, prior } of survivors) {
        assert.equal(source.attachmentFilename, stem + "_SUPPLEMENT.pdf", `${event}, ${count} versions`);
        assert.equal(source.getField("title"), prior.current ? "supplement" : `supplement (v${prior.version})`);
        assert.deepEqual(await app.readMetadata(source), { ...prior, numbered: false });
      }
    } finally { await app.shutdown(); }
  }
});

test("excluded filenames are not classified, counted or rewritten and invalid rules preserve the setting", async () => {
  const { app, parent, item, Item } = fixture();
  try {
    const cache = new Item(20, parent.id);
    cache.attachmentFilename = "[LLM for Zotero] MinerU cache example.zip";
    const other = new Item(21, parent.id);
    other.attachmentFilename = "archive.zip";
    item.attachmentFilename = "data.csv";
    let refreshed = 0;
    const window = { close() { this.closed = true; }, Event: class { constructor(type) { this.type = type; } }, dispatchEvent(event) {
      assert.equal(event.type, "suppl-refresh-requested"); refreshed++;
    } };
    app.managerWindows.add(window);
    assert.equal(app.setExcludePatterns("MinerU.*\\.zip$"), "MinerU.*\\.zip$");
    assert.equal(refreshed, 1);
    assert.throws(() => app.setExcludePatterns("["));
    assert.equal(app.pref("excludePatterns"), "MinerU.*\\.zip$");
    await app.manageParent(parent);
    assert.deepEqual(cache.getTags(), []);
    assert.equal(cache.getField("title"), "PDF");
    assert.equal(cache.attachmentFilename, "[LLM for Zotero] MinerU cache example.zip");
    assert.deepEqual((await app.attachmentsFor(parent)).map(value => value.id), [item.id, other.id]);
    const scope = { kind: "items", parentIDs: [parent.id] };
    const rows = await app.getGlobalMaterials(scope);
    assert.equal(rows[0].materialCount, 2);
    assert.equal(rows[0].unclassifiedCount, 1);
    assert.deepEqual(rows[0].materialCounts, { DATA: 1, UNCLASSIFIED: 1 });
    app.setExcludePatterns("");
    assert.equal((await app.getGlobalMaterials(scope))[0].unclassifiedCount, 2);
  } finally { await app.shutdown(); }
});

test("excluded classified PDFs stay untouched and remaining unknown PDFs are not guessed as MAIN", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.cache.delete(item);
    item.isPDFAttachment = () => true;
    Zotero.PDFWorker = { getFullText: async () => ({ text: "Ordinary paper" }) };
    const excluded = new Item(20, parent.id);
    excluded.isPDFAttachment = () => true;
    excluded.attachmentFilename = "ignore.pdf";
    app.setMetadata(excluded, record);
    const tags = JSON.stringify(excluded.getTags());
    app.setExcludePatterns("^ignore\\.pdf$");
    await app.manageParent(parent);
    assert.equal(app.metadata(item), null);
    assert.equal(app.metadata(excluded), null);
    assert.equal(JSON.stringify(excluded.getTags()), tags);
    assert.equal(excluded.attachmentFilename, "ignore.pdf");
    excluded.setField("title", "User title");
    assert.equal(excluded.getField("title"), "User title");
    assert.equal(excluded.fromJSON({ tags: JSON.parse(tags), title: "Imported title" }), "original-return");
    assert.equal(excluded.getField("title"), "Imported title", "Excluded copies keep their incoming title");
    app.setExcludePatterns("");
    assert.equal(app.metadata(excluded).materialId, record.materialId);
  } finally { await app.shutdown(); }
});

test("opt-in imports remain independent of automatic classification when opening a parent", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.setMetadata(item, record);
    const data = new Item(20, parent.id);
    data.attachmentFilename = "observations.csv";
    Zotero.Prefs.set("extensions.zotero-suppl.autoClassify", false);
    Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", true);
    const applied = [];
    app.applyRecord = async (target, metadata) => { applied.push([target.id, metadata.role]); };
    await app.processItems([[data.id, true]]);
    await app.queues.get(parent.id);
    assert.ok(applied.some(([id, role]) => id === data.id && role === "DATA"));
    let scans = 0, opened = 0;
    app.manageParent = async () => { scans++; };
    const win = { ZoteroPane: { async viewItems() { opened++; } } };
    app.addWindow(win);
    await win.ZoteroPane.viewItems([parent]);
    assert.equal(scans, 0);
    assert.equal(opened, 1);
    Zotero.Prefs.set("extensions.zotero-suppl.autoClassify", true);
    await win.ZoteroPane.viewItems([parent]);
    assert.equal(scans, 1);
    assert.equal(opened, 2);
  } finally { await app.shutdown(); }
});

test("global materials list reads every library and preserves MAIN-only parents without modifying files or tags", async () => {
  const { app, parent, item, record, Item, items } = fixture();
  try {
    app.setMetadata(item, record);
    const main = new Item(11, parent.id);
    main.isPDFAttachment = () => true;
    app.setMetadata(main, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role: "MAIN", numbered: false });
    new Item(13, parent.id).attachmentFilename = "new-data.csv";
    const loneParent = new Item(2, null, true), lonePDF = new Item(21, loneParent.id);
    lonePDF.isPDFAttachment = () => true;
    const otherParent = new Item(3, null, true), data = new Item(31, otherParent.id);
    otherParent.libraryID = data.libraryID = 2;
    data.attachmentFilename = "observations.csv";
    const ambiguousParent = new Item(4, null, true);
    for (const id of [41, 42]) new Item(id, ambiguousParent.id).isPDFAttachment = () => true;
    const deletedParent = new Item(5, null, true);
    deletedParent.deleted = true;
    new Item(51, deletedParent.id).attachmentFilename = "ignored.csv";
    new Item(12, parent.id).deleted = true;
    parent.fields = { title: "A paper", firstCreator: "Smith", date: "2024-03" };
    parent.dirty = true;
    Zotero.DB.columnQueryAsync = async (sql, parameters) => {
      assert.match(sql, /DISTINCT parentItemID/);
      assert.deepEqual(parameters, [Zotero.Attachments.LINK_MODE_LINKED_URL]);
      return [1, 2, 3, 4, 5];
    };
    app.applyRecord = () => assert.fail("Browsing must not rename or assign material metadata");
    for (const target of items.values()) target.getFilePathAsync = () => assert.fail("Collapsed summary must not check every file");
    const before = [...items.values()].map(target => [target.id, JSON.stringify(target.getTags()), target.attachmentFilename]);
    const rows = await app.getGlobalMaterials();
    assert.deepEqual(rows.map(row => row.parentID), [1, 2, 4, 3]);
    assert.deepEqual(rows[0], { parentID: 1, libraryID: 1, libraryName: "Library 1", title: "A paper",
      creators: "Smith", year: "2024", materialTypes: ["MAIN", "SUPPLEMENT", "UNCLASSIFIED"],
      materialCounts: { MAIN: 1, SUPPLEMENT: 1, UNCLASSIFIED: 1 }, materialCount: 3,
      materialGroups: [{ role: "MAIN", count: 1, conflictCount: 0 }, { role: "SUPPLEMENT", count: 1, conflictCount: 0 },
        { role: null, count: 1, conflictCount: 0 }],
      unclassifiedCount: 1, conflicts: [], missingUnchecked: true });
    assert.deepEqual(rows[2].materialTypes, ["UNCLASSIFIED"]);
    assert.equal(rows[2].materialCount, 2);
    assert.equal(rows[2].unclassifiedCount, 2);
    assert.deepEqual(rows[2].materialGroups, [{ role: null, count: 2, conflictCount: 0 }]);
    assert.deepEqual(rows[1].materialGroups, [{ role: null, count: 1, conflictCount: 0 }], "A single unclassified PDF must be visible");
    assert.deepEqual(rows[3].materialTypes, ["UNCLASSIFIED"], "Filename hints must not be shown as saved classifications");
    app.setMetadata(lonePDF, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role: "MAIN", numbered: false });
    const classifiedRows = await app.getGlobalMaterials();
    assert.deepEqual(classifiedRows.map(row => row.parentID), [1, 2, 4, 3], "The panel must receive MAIN-only rows for its optional filter");
    assert.deepEqual(classifiedRows[1].materialTypes, ["MAIN"]);
    const savedTags = JSON.stringify(lonePDF.getTags());
    assert.equal(savedTags.includes("main"), true);
    before.find(row => row[0] === lonePDF.id)[1] = savedTags;
    assert.equal(parent.hasChanged(), true);
    assert.deepEqual([...items.values()].map(target => [target.id, JSON.stringify(target.getTags()), target.attachmentFilename]), before);
  } finally { await app.shutdown(); }
});

test("material summary counts historical versions and marks saved role conflicts without guessing unclassified files", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    const main = new Item(11, parent.id), history = new Item(12, parent.id), duplicate = new Item(13, parent.id);
    for (const [target, metadata] of [[main, { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role: "MAIN", numbered: false }],
      [item, record], [history, { ...record, attachmentUid: randomUUID(), current: false, version: 1 }],
      [duplicate, { ...record, attachmentUid: randomUUID(), version: 2 }]]) app.setMetadata(target, metadata);
    const unknown = new Item(14, parent.id); unknown.attachmentFilename = "data.csv";
    Zotero.DB.columnQueryAsync = async () => [parent.id];
    const row = (await app.getGlobalMaterials())[0];
    assert.equal(row.materialCount, 5);
    assert.deepEqual(row.materialGroups, [{ role: "MAIN", count: 1, conflictCount: 0 },
      { role: "SUPPLEMENT", count: 3, conflictCount: 3 }, { role: null, count: 1, conflictCount: 0 }]);
    assert.equal(row.unclassifiedCount, 1);
    assert.ok(row.conflicts.some(conflict => conflict.reasons.includes("multiple-current")));
    assert.equal(app.metadata(unknown), null);
  } finally { await app.shutdown(); }
});

test("scoped materials include single MAIN and empty selected parents without querying unrelated libraries", async () => {
  const { app, parent, item, record, Item } = fixture();
  try {
    app.setMetadata(item, { ...record, role: "MAIN" });
    const empty = new Item(2, null, true), other = new Item(3, null, true);
    new Item(31, other.id).attachmentFilename = "unrelated.csv";
    Zotero.DB.columnQueryAsync = () => assert.fail("Selected item scope must not run a global query");
    const rows = await app.getGlobalMaterials({ kind: "items", parentIDs: [parent.id, empty.id, parent.id], label: "selection" });
    assert.deepEqual(rows.map(row => row.parentID), [parent.id, empty.id]);
    assert.equal(rows[0].materialGroups[0].role, "MAIN");
    assert.equal(rows[1].materialCount, 0);
    assert.deepEqual(await app.getGlobalMaterials({ kind: "items", parentIDs: [] }), []);
    await assert.rejects(app.getGlobalMaterials({ kind: "items", parentIDs: ["1"] }), /范围无效/);
    await assert.rejects(app.getGlobalMaterials({ kind: "unknown" }), /范围无效/);
  } finally { await app.shutdown(); }
});

test("collection and library scope use native searches and reject removed or cross-library collections", async () => {
  const { app, parent, item, Item } = fixture();
  try {
    const searches = [], collection = { id: 8, libraryID: 1, deleted: false };
    Zotero.Collections = { get: id => id === collection.id && collection };
    Zotero.Search = class {
      constructor() { this.conditions = []; searches.push(this); }
      addCondition(...args) { this.conditions.push(args); }
      async search() { return [parent.id, item.id]; }
    };
    Zotero.DB.columnQueryAsync = () => assert.fail("A collection search must not become global");
    const scope = { kind: "collection", collectionID: 8, libraryID: 1, recursive: true };
    assert.deepEqual((await app.getGlobalMaterials(scope)).map(row => row.parentID), [parent.id]);
    assert.equal(searches[0].libraryID, 1);
    assert.deepEqual(searches[0].conditions, [["noChildren", "true"], ["collectionID", "is", 8], ["recursive", "true"]]);
    await app.getGlobalMaterials({ kind: "library", libraryID: 1 });
    assert.deepEqual(searches[1].conditions, [["noChildren", "true"]]);
    collection.deleted = true; await assert.rejects(app.getGlobalMaterials(scope), /目录已删除/);
    collection.deleted = false; collection.libraryID = 2;
    await assert.rejects(app.getGlobalMaterials(scope), /目录已删除/);
  } finally { await app.shutdown(); }
});

test("unknown single PDFs remain unclassified while explicitly marked MAIN-only parents remain available", async () => {
  const { app, Item } = fixture();
  try {
    const mainParent = new Item(2, null, true), main = new Item(21, mainParent.id), dataParent = new Item(3, null, true), data = new Item(31, dataParent.id);
    main.isPDFAttachment = () => true; data.attachmentFilename = "data.csv";
    Zotero.PDFWorker = { getFullText: async () => ({ text: "Unrecognized document" }) };
    Zotero.DB.columnQueryAsync = async () => [mainParent.id, dataParent.id];
    assert.equal((await app.getGlobalMaterials()).length, 2);
    await app.manageParent(mainParent, true); await app.manageParent(dataParent, true);
    assert.equal(app.metadata(main), null); assert.equal(app.metadata(data).role, "DATA");
    main.attachmentFilename = "Paper_MAIN.pdf";
    await app.manageParent(mainParent, true);
    assert.equal(app.metadata(main).role, "MAIN");
    assert.deepEqual((await app.getGlobalMaterials()).map(row => row.parentID), [mainParent.id, dataParent.id]);
    assert.equal((await app.getGlobalMaterials({ kind: "items", parentIDs: [mainParent.id] }))[0].materialGroups[0].role, "MAIN");
  } finally { await app.shutdown(); }
});

test("the current toolbar scope prefers selected parents, then the collection, then the selected library", async () => {
  const { app, parent } = fixture();
  try {
    const scopes = []; const chromeWindow = {};
    Object.defineProperty(chromeWindow, "then", { get() { assert.fail("The current-scope action must not resolve a chrome Window as a thenable"); } });
    app.openGlobalMaterials = scope => { scopes.push(scope); return chromeWindow; };
    let selection = [parent], tree = { isCollection: () => true, ref: { id: 8, libraryID: 2, name: "Scope collection" } };
    app.selectedParents = () => selection;
    const win = { ZoteroPane: { getCollectionTreeRows: () => tree ? [tree] : [] } };
    await app.openCurrentMaterials(win);
    assert.deepEqual(scopes[0].parentIDs, [parent.id]); assert.equal(scopes[0].kind, "items");
    selection = []; Zotero.Prefs.set("recursiveCollections", true); await app.openCurrentMaterials(win);
    assert.deepEqual(scopes[1], { kind: "collection", collectionID: 8, libraryID: 2, recursive: true, label: "目录：Scope collection" });
    tree = { isCollection: () => false, isLibrary: () => true, ref: { libraryID: 2 } }; await app.openCurrentMaterials(win);
    assert.equal(scopes[2].kind, "library"); assert.equal(scopes[2].libraryID, 2);
    tree = null; await assert.rejects(app.openCurrentMaterials(win), /先选择/);
    win.ZoteroPane.getCollectionTreeRows = () => [{}, {}];
    await assert.rejects(app.openCurrentMaterials(win), /只选择一个目录/);
  } finally { await app.shutdown(); }
});

test("material windows keep their loaded document, ignore initial blank unload and reuse the global panel without navigation", async () => {
  const { app, parent } = fixture();
  const opened = [];
  Zotero.getMainWindow = () => ({ openDialog(uri, name, features, appArg, scope) {
    assert.equal(name, "_blank");
    const listeners = new Map();
    const win = { document: { documentURI: "about:blank" }, closed: false, focused: 0,
      addEventListener: (type, handler) => listeners.set(type, handler),
      removeEventListener: type => listeners.delete(type),
      focus() { this.focused++; },
      unload(document) { listeners.get("unload")?.({ target: document }); },
      close() { this.unload(this.document); this.closed = true; } };
    opened.push({ uri, win, scope }); return win;
  } });
  try {
    const manager = app.openManager([parent]);
    manager.unload(manager.document);
    assert.equal(app.managerWindows.has(manager), true);
    manager.document = { documentURI: opened[0].uri };
    manager.unload({ documentURI: "chrome://subframe" });
    assert.equal(app.managerWindows.has(manager), true);
    const library = app.openGlobalMaterials();
    assert.equal(app.openGlobalMaterials(), library, "A second toolbar activation must reuse an initializing panel");
    library.unload(library.document);
    library.document = { documentURI: opened[1].uri };
    assert.equal(app.openGlobalMaterials(), library);
    assert.equal(opened.length, 2);
    assert.equal(library.focused, 2);
    assert.equal(opened[0].uri, "chrome://zotero-suppl/content/library.xhtml", "The old manager uses the unified panel");
    const scope = { kind: "items", parentIDs: [parent.id], label: "所选 1 个条目" };
    const contextual = app.openGlobalMaterials(scope);
    assert.equal(app.openGlobalMaterials(scope), contextual, "Scoped panels also reuse before DOMContentLoaded");
    assert.equal(contextual, manager, "The same selected-item scope reuses the unified manager");
    assert.equal(opened.length, 2);
    assert.notEqual(contextual, library);
    assert.equal(app.openGlobalMaterials(scope), contextual);
    assert.equal(app.openGlobalMaterials(), library, "Right-click global must not reuse a scoped window");
    manager.close();
    assert.equal(app.managerWindows.has(manager), false);
  } finally { await app.shutdown(); }
  assert.equal(app.managerWindows.size, 0);
});

test("the management auto-expand threshold persists and rejects invalid values without changing the preference", async () => {
  const { app } = fixture();
  try {
    assert.equal(app.pref("autoExpandThreshold", 5), 5);
    assert.equal(app.setAutoExpandThreshold("0"), 0);
    assert.equal(app.pref("autoExpandThreshold"), 0);
    assert.equal(app.setAutoExpandThreshold(8), 8);
    for (const value of ["", "1.5", -1, 1001, false, NaN]) assert.throws(() => app.setAutoExpandThreshold(value));
    assert.equal(app.pref("autoExpandThreshold"), 8);
  } finally { await app.shutdown(); }
});

test("outline depth is independent, validates integers and refreshes live reader controls", async () => {
  const { app } = fixture(); let refreshes = 0;
  app.outlineReaders.set({}, { restore: Object.assign(() => {}, { refresh: () => { refreshes++; } }) });
  assert.equal(app.pref("outlineDepth", 3), 3);
  assert.equal(app.setOutlineDepth("2"), 2); assert.equal(app.pref("outlineDepth"), 2); assert.equal(refreshes, 1);
  assert.equal(app.pref("autoExpandThreshold", 5), 5);
  for (const value of ["", "1.5", 0, 21, false, NaN]) assert.throws(() => app.setOutlineDepth(value));
  assert.equal(app.pref("outlineDepth"), 2); assert.equal(refreshes, 1);
  app.setLanguage("en-US"); assert.equal(refreshes, 2); await app.shutdown();
});

test("Misc migrates readable Other tags and titles without changing material identity or parent tags", async () => {
  const { app, item, parent, record } = fixture();
  const misc = { ...record, role: "OTHER" };
  item.tags = [{ tag: SupplModel.encodeMetadata(misc), type: 1 }, { tag: "材料：其他" },
    { tag: "材料：杂项" }, { tag: "suppl/other", type: 1 }, { tag: "suppl/MISC", type: 1 }, { tag: "Keep User Tag" }];
  app.setMetadata(item, misc);
  assert.deepEqual(SupplModel.readMetadata(item.tags), misc);
  assert.equal(item.tags.filter(tag => tag.tag === "suppl/misc").length, 1);
  assert.ok(!item.tags.some(tag => ["材料：其他", "材料：杂项", "suppl/other", "suppl/MISC"].includes(tag.tag)));
  assert.ok(item.tags.some(tag => tag.tag === "Keep User Tag")); assert.deepEqual(parent.tags, []);
  assert.equal(item.getField("title"), SupplModel.titleFor(misc)); assert.match(item.getField("title"), /^misc/);
  assert.equal(app.filenameFor("Paper_OTHER.pdf", misc), "Paper_MISC-01.pdf");
  app.setSuffix("OTHER", "_ARCHIVE"); assert.equal(app.filenameFor("Paper_MISC.pdf", misc), "Paper_ARCHIVE-01.pdf");
  await app.shutdown();
});

test("toolbar left command opens the captured context while contextmenu opens global and stops the popup", async () => {
  const { app } = fixture();
  try {
    const handlers = new Map(), attributes = new Map(), calls = [], toolbar = { insertBefore() {} };
    const button = { id: "", classList: { add() {} }, setAttribute: (name, value) => attributes.set(name, value),
      append() {}, addEventListener: (type, handler) => handlers.set(type, handler), remove() {} };
    const doc = { querySelector: selector => selector === "#zotero-items-toolbar" ? toolbar : null,
      getElementById: id => id === button.id ? button : null,
      createXULElement: tag => tag === "toolbarbutton" ? button : { style: {} } };
    const win = { document: doc, ZoteroPane: { async viewItems() {} } };
    app.openCurrentMaterials = async source => calls.push(["context", source]);
    app.openGlobalMaterials = () => calls.push(["global"]);
    app.addWindow(win);
    handlers.get("command")(); await new Promise(setImmediate);
    let prevented = false, stopped = false;
    handlers.get("contextmenu")({ preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    assert.deepEqual(calls, [["context", win], ["global"]]);
    assert.ok(prevented && stopped);
    assert.match(attributes.get("tooltiptext"), /左键.*右键/);
  } finally { await app.shutdown(); }
});

test("Zotero 11 toolbars use their own library view and survive tab unload, recreation and window teardown", async () => {
  const { app, parent, item, Item } = fixture(), other = new Item(2, null, true), buttons = [], calls = [];
  Zotero.Reader.getByTabID = id => id === "reader" ? { itemID: item.id } : null;
  const makeView = selected => ({ loaded: true, itemsView: { getSelectedItems: () => selected },
    getElement: id => id === "zotero-items-toolbar" ? { insertBefore: button => buttons.push(button) } : null,
    getCollectionTreeRows: () => [{ isCollection: () => true, ref: { libraryID: 1, id: 77, name: "Scoped" } }] });
  const doc = { getElementById: id => buttons.find(b => b.id === id && !b.removed),
    createXULElement: () => ({ style: {}, append() {}, classList: { add() {} }, setAttribute(k, v) { this[k] = v; },
      addEventListener(k, f) { this[k] = f; }, remove() { this.removed = true; } }) };
  const original = async () => {}, pane = { libraryViews: [], libraryView: null, viewItems: original,
    getSelectedItems: () => assert.fail("Wrong view") };
  const win = { document: doc, ZoteroPane: pane, Zotero_Tabs: { selectedID: "note" } };
  const a = makeView([item, parent]), b = makeView([other]);
  app.openGlobalMaterials = (scope, owner) => { assert.equal(owner, win); calls.push(scope.parentIDs || scope.collectionID); };
  try {
    app.addWindow(win);
    assert.equal(buttons.length, 0);
    assert.deepEqual(app.selectedParents(win), []);
    win.Zotero_Tabs.selectedID = "reader";
    assert.deepEqual(app.selectedParents(win), [parent]);
    app.addLibraryView(win, a); app.addLibraryView(win, b); app.addLibraryView(win, a);
    assert.equal(buttons.length, 2);
    buttons[0].command(); buttons[1].command();
    app.setLanguage("en-US");
    assert.ok(buttons.every(b => b.tooltiptext.startsWith("Left click: manage") && b["aria-label"].startsWith("Manage")));
    app.removeLibraryView(win, a);
    assert.ok(buttons[0].removed && !buttons[1].removed);
    app.addLibraryView(win, makeView([])); buttons[2].command();
    assert.deepEqual(calls, [[1], [2], 77]);
    app.removeWindow(win);
    assert.equal(pane.viewItems, original);
    assert.ok(buttons.every(b => b.removed));
    assert.equal(app.libraryViews.size, 0);
  } finally { await app.shutdown(); }
});

test("manual classification waits for an attachment's pending filename mutation", async () => {
  const { app, parent, item, record } = fixture();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    app.setMetadata(item, record);
    await item.saveTx();
    item.nativeRename = async name => {
      item.attachmentFilename = name;
      item.attachmentPath = "C:/files/" + name;
      await gate;
      await item.saveTx();
      return true;
    };
    const renaming = app.enqueue(parent.id, () => item.renameAttachmentFile("Renamed.pdf"));
    await new Promise(setImmediate);
    assert.equal(item.attachmentFilename, "Renamed_SUPPLEMENT-01.pdf");
    const saved = app.setRole(item, "DATA");
    await new Promise(setImmediate);
    assert.equal(item.saved, 1);
    assert.deepEqual(app.metadata(item), record);
    release();
    assert.equal(await renaming, true);
    await saved;
    assert.equal(item.dbAttachmentPath, "C:/files/Renamed_DATA.pdf");
    assert.equal(SupplModel.readMetadata(item.dbTags).role, "DATA");
    assert.equal(item.attachmentFilename, "Renamed_DATA.pdf");
  } finally { release(); await app.shutdown(); }
});

function transactionalFixture(context) {
  const { app, items } = context;
  app.recordsFor = async () => [...items.values()].filter(item => !item.regular && app.metadata(item))
    .map(item => ({ ...app.metadata(item), itemID: item.id }));
  Zotero.DB.columnQueryAsync = async () => [];
  Zotero.DB.executeTransaction = async task => {
    const snapshot = [...items.values()].map(item => [item, JSON.parse(JSON.stringify(item.dbTags || [])), item.dbTitle]);
    try { return await task(); }
    catch (error) {
      for (const [item, tags, title] of snapshot) { item.dbTags = tags; item.dbTitle = title; }
      throw error;
    }
  };
}

for (const failed of [0, 1]) test(`conflict resolution rolls back failure at write ${failed + 1} and permits retry`, async () => {
  const context = fixture(), { app, item, record, Item } = context;
  try {
    transactionalFixture(context);
    app.setMetadata(item, record); await item.saveTx();
    const newer = new Item(11, 1);
    app.setMetadata(newer, { ...record, attachmentUid: randomUUID(), version: 2, current: true });
    await newer.saveTx();
    const target = [item, newer][failed], originalSave = target.save;
    target.save = async () => { throw new Error("Injected current failure"); };
    await assert.rejects(app.makeCurrent(newer), /Injected current failure/);
    for (const [index, child] of [item, newer].entries()) {
      assert.equal(SupplModel.readMetadata(child.dbTags).current, true);
      assert.deepEqual(child.getTags(), child.dbTags);
      assert.equal(child.getField("title"), child.dbTitle);
      assert.equal(app.metadata(child).current, true);
      assert.equal(child.hasChanged(), false);
      assert.deepEqual(child.reloadArgs, index <= failed ? [["primaryData", "itemData", "tags"], true] : undefined);
    }
    target.save = originalSave;
    await app.makeCurrent(newer);
    assert.equal(app.metadata(item).current, false);
    assert.equal(app.metadata(newer).current, true);
    assert.equal(SupplModel.readMetadata(item.dbTags).current, false);
    assert.equal(SupplModel.readMetadata(newer.dbTags).current, true);
  } finally { await app.shutdown(); }
});

test("an explicit renumber action repairs a duplicate slot without changing the other material", async () => {
  const context = fixture(), { app, item, record, Item } = context;
  try {
    transactionalFixture(context);
    app.setMetadata(item, record); await item.saveTx();
    const other = new Item(11, 1);
    other.attachmentFilename = "Separate.pdf";
    app.setMetadata(other, { ...record, materialId: randomUUID(), attachmentUid: randomUUID() });
    await other.saveTx();
    await app.setRole(item, "SUPPLEMENT");
    assert.equal(app.metadata(item).index, 2);
    assert.equal(app.metadata(other).index, 1);
    assert.equal(app.metadata(item).numbered, true);
    assert.equal(SupplModel.resolveMaterials(await app.recordsFor({})).conflicts.length, 0);
  } finally { await app.shutdown(); }
});

test("stored/linked JSON copies preserve metadata before subsequent Attanger title writes", async () => {
  const { app, record, Item } = fixture();
  try {
    const converted = new Item(11, 1);
    assert.equal(converted.fromJSON({ title: "full-filename.pdf", tags: [{ tag: SupplModel.encodeMetadata(record) }] }), "original-return");
    assert.equal(app.metadata(converted).attachmentUid, record.attachmentUid);
    assert.equal(converted.fields.title, "supplement-01");
    converted.setField("title", "Attanger title.pdf");
    assert.equal(converted.fields.title, "supplement-01");
  } finally { await app.shutdown(); }
});

test("best attachment and formatting work without loading parent childItems", async () => {
  const { app, parent, item, record } = fixture();
  try {
    parent.getAttachments = () => { throw new Error("childItems not loaded"); };
    assert.equal(Zotero.Attachments.getFileBaseNameFromItem(parent, { attachmentTitle: "supplement-01" }), "Paper - ");
    app.cache.set(item, { ...record, role: "MAIN", numbered: false });
    assert.strictEqual(await parent.getBestAttachment(), item);
    assert.equal(parent.bestCalls, undefined);
    app.cache.delete(item);
    assert.equal(await parent.getBestAttachment(), "native-best");
  } finally { await app.shutdown(); }
});

test("classification metadata is saved even when filename and second setMetadata call are unchanged", async () => {
  const { app, item, record } = fixture();
  try {
    const main = { ...record, role: "MAIN", numbered: false };
    app.setMetadata(item, main);
    assert.equal(item.dirty, true);
    await app.applyRecord(item, main);
    assert.equal(item.saved, 1);
    assert.equal(item.fields.title, "main");
    assert.equal(item.renameArgs, undefined);
    await app.applyRecord(item, main);
    assert.equal(item.saved, 1);
  } finally { await app.shutdown(); }
});

test("PDF open reaches outline enhancement for unmanaged, MAIN-only and continuous-off attachments", async () => {
  const native = { _type: "pdf" }, calls = [], enhanced = [];
  const { app, item, record } = fixture(async (...args) => { calls.push(args); return native; });
  app.enhanceOutline = async reader => enhanced.push(reader);
  app.requireFiles = async () => {};
  try {
    app.cache.delete(item);
    assert.strictEqual(await Zotero.Reader.open(item.id), native);
    const main = { ...record, role: "MAIN" };
    app.cache.set(item, main);
    app.recordsFor = async () => [main];
    assert.strictEqual(await Zotero.Reader.open(item.id), native);
    Zotero.Prefs.set("extensions.zotero-suppl.continuous", false, true);
    assert.strictEqual(await Zotero.Reader.open(item.id, { pageIndex: 2 }, { supplSingle: true }), native);
    assert.equal(calls.length, 3);
    assert.deepEqual(enhanced, [native, native, native]);
    assert.deepEqual(calls[2], [item.id, { pageIndex: 2 }, { supplSingle: true }]);
  } finally { await app.shutdown(); }
});

test("a continuous reader rebuilt around a new outer host gets outline enhancement on the returned host", async () => {
  const native = { _type: "pdf" }, reopened = { _type: "pdf" }, enhanced = [];
  const { app, parent, item, record, Item } = fixture(async () => native);
  const supplement = new Item(11, parent.id);
  supplement.isPDFAttachment = () => true;
  const main = { ...record, role: "MAIN" };
  const other = { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), itemID: supplement.id };
  app.cache.set(item, main);
  app.recordsFor = async () => [main, other];
  app.requireFiles = async () => {};
  app.enhanceOutline = async reader => enhanced.push(reader);
  app.reader = { async open(host, ordered) {
    assert.strictEqual(host, native); assert.deepEqual(ordered, [item, supplement]);
    return { host: reopened };
  } };
  try {
    assert.strictEqual(await Zotero.Reader.open(item.id), reopened);
    assert.deepEqual(enhanced, [reopened]);
  } finally { await app.shutdown(); }
});

test("A1: loaded parent hooks inspect only its own attachments, cold parents keep native fallback", async () => {
  for (const loaded of [true, false]) for (const n of [1, 64]) {
    const { app, item, Item, parent, record } = fixture();
    try {
      app.setMetadata(item, record);
      const other = new Item(2, null, true);
      for (let i = 0; i < n; i++) app.setMetadata(new Item(20 + i, other.id), { ...record, role: "MAIN" });
      const main = new Item(11, parent.id);
      app.setMetadata(main, { ...record, role: "MAIN", materialId: randomUUID(), attachmentUid: randomUUID() });
      parent._loaded = { childItems: loaded };
      if (loaded) parent.loaded.add("childItems");
      const get = Zotero.Items.get, seen = new Set();
      Zotero.Items.get = id => { seen.add(id); return get(id); };
      const name = () => Zotero.Attachments.getFileBaseNameFromItem(parent, { attachmentTitle: "main" });
      assert.equal(await parent.getBestAttachment(), main);
      assert.equal(name(), "Paper - ");
      if (loaded) assert.deepEqual([...seen].sort(), [10, 11]);
      app.setMetadata(item, { ...record, role: "MAIN" });
      assert.equal(await parent.getBestAttachment(), null);
      item.deleted = true;
      assert.equal(await parent.getBestAttachment(), main);
      app.setExcludePatterns("^Paper");
      assert.equal(await parent.getBestAttachment(), "native-best");
      app.setExcludePatterns("");
      item.parentID = main.parentID = other.id;
      assert.equal(await parent.getBestAttachment(), "native-best");
      assert.equal(name(), "Paper - main");
      assert.equal(parent.loaded.has("childItems"), loaded);
    } finally { await app.shutdown(); }
  }
});

test("A2: batch allocation matches successive nextIndex calls and an unchanged retry performs no writes", async () => {
  for (const count of [1, 7, 53]) for (const gap of [0, 12]) {
    const { app, parent, item, Item, record } = fixture();
    try {
      Zotero.DB.columnQueryAsync = async () => [];
      const seed = { ...record, role: "DATA", index: gap + 1, version: 2 };
      const old = { ...seed, version: 1, current: false, attachmentUid: randomUUID() };
      app.setMetadata(item, seed);
      app.setMetadata(new Item(11, 1), old);
      const expected = [seed, old], fresh = [];
      for (let i = 0; i < count; i++) {
        const child = new Item(i + 20, 1), [ext, role] = [["csv", "DATA"], ["bib", "BIB"], ["png", "FIGURE"]][i % 3];
        child.attachmentFilename = `sample${i}.${ext}`;
        const index = SupplModel.nextIndex(expected, role);
        expected.push({ ...record, role, index });
        fresh.push({ child, role, index });
      }
      let reads = 0;
      const children = parent.getAttachments.bind(parent);
      parent.getAttachments = () => { reads++; return children(); };
      assert.deepEqual((await app.manageParent(parent)).failures, []);
      for (const { child, role, index } of fresh) {
        const stored = SupplModel.readMetadata(child.dbTags);
        assert.deepEqual([stored.role, stored.index, child.saved], [role, index, 1]);
      }
      assert.equal(reads, 1);
      await app.manageParent(parent);
      for (const { child } of fresh) assert.equal(child.saved, 1);
    } finally { await app.shutdown(); }
  }
});

test("A3: nested notifications preserve every add, classify only opted-in imports and drain once per parent", async () => {
  for (const enabled of [true, false]) for (let mask = 0; mask < 16; mask++) {
    const { app, item, record, Item } = fixture(), calls = [];
    try {
      app.reader = { async notify() {}, async shutdown() {} };
      Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", enabled);
      app.setMetadata(item, record);
      new Item(2, null, true);
      new Item(20, 2);
      app.manageParent = async (parent, force, classify) => { calls.push([parent.id, classify]); };
      await app.mutate(async () => {
        for (let i = 0; i < 4; i++) await app.mutate(() => app.notify(mask & (1 << i) ? "add" : "modify", "item", [i % 2 ? 20 : 10]));
        assert.deepEqual(calls, []);
      });
      await app.notificationDrain;
      const expected = [[1, enabled && !!(mask & 5)]];
      if (enabled && (mask & 10)) expected.push([2, true]);
      assert.deepEqual(calls, expected);
      assert.equal(app.pendingItems.size, 0);
    } finally { await app.shutdown(); }
  }
});

test("A4: forced PDF identification isolates failures, preserves the old identity and retries only the failed file", async () => {
  for (const failure of [null, "\f \n", 42, Error("worker")]) for (const first of [true, false]) {
    const { app, record, item, Item } = fixture(), good = new Item(11, 1);
    try {
      Zotero.DB.columnQueryAsync = async () => [];
      for (const child of [item, good]) child.isPDFAttachment = () => true;
      item.attachmentFilename = "old_MISC.pdf";
      app.setMetadata(item, { ...record, role: "OTHER", numbered: false });
      await item.saveTx();
      const before = JSON.stringify(item.dbTags);
      Zotero.PDFWorker = { async getFullText(id, pages) {
        assert.equal(pages, 2);
        if (id === item.id && failure instanceof Error) throw failure;
        return { text: id === item.id ? failure : "Peer Review\nFile" };
      } };
      const results = await app.identifyAttachments(first ? [item, good] : [good, item]);
      assert.ok(results[+!first].error);
      assert.equal(JSON.stringify(item.dbTags), before);
      assert.equal(item.attachmentFilename, "old_MISC.pdf");
      assert.equal(SupplModel.readMetadata(good.dbTags).role, "PR");
      const saves = good.saved;
      Zotero.PDFWorker.getFullText = async () => ({ text: "Cover\fSupplementary Information" });
      assert.equal((await app.identifyAttachments([item]))[0].role, "SUPPLEMENT");
      const after = SupplModel.readMetadata(item.dbTags);
      assert.deepEqual([after.materialId, after.attachmentUid, good.saved], [record.materialId, record.attachmentUid, saves]);
    } finally { await app.shutdown(); }
  }
});

test("A5: a failed classification clear rolls back and a retry preserves the URL and historical checksum", async () => {
  for (const role of ["SUPPLEMENT", "OTHER", "DATA", "PR"]) for (const numbered of [false, true]) {
    const { app, record, item } = fixture();
    try {
      const saved = { ...record, role, numbered, index: 17, filenameSuffix: "_Ω+" };
      item.attachmentFilename = SupplModel.filenameFor("paper.pdf", saved, { suffix: saved.filenameSuffix });
      item.fields.url = "https://example.org/source";
      item.setTags([{ tag: "keep" }, { tag: "zotero-suppl:sha256:" + "a".repeat(64), type: 1 }]);
      app.setMetadata(item, saved);
      await item.saveTx();
      const before = [item.attachmentFilename, item.fields.title, JSON.stringify(item.dbTags)];
      const save = item.saveTx;
      item.saveTx = async () => { throw Error("offline"); };
      await assert.rejects(app.setRole(item, ""), /offline/);
      assert.equal(item.fields.url, "https://example.org/source");
      assert.deepEqual([item.attachmentFilename, item.fields.title, JSON.stringify(item.getTags())], before);
      assert.deepEqual(app.metadata(item), saved);
      item.saveTx = save;
      await app.setRole(item, "");
      assert.equal(item.fields.url, "https://example.org/source");
      assert.equal(app.metadata(item), null);
      assert.deepEqual(item.getTags(), item.dbTags);
      assert.deepEqual(item.getTags().map(t => t.tag), ["keep", "suppl/sha256:" + "a".repeat(64)]);
      assert.equal(item.attachmentFilename, "paper.pdf");
    } finally { await app.shutdown(); }
  }
});

test("A6: all context subsets expose only compatible actions and release the native registration keys", async () => {
  for (const locale of ["en-US", "zh-CN", "de-DE"]) {
    const { app, item, parent, Item } = fixture(), menus = [], removed = [];
    const pool = [item, new Item(11, 1), parent, new Item(12, 1)];
    for (const pdf of pool.slice(0, 2)) pdf.isPDFAttachment = () => true;
    Zotero.locale = locale;
    Zotero.MenuManager.registerMenu = menu => `opaque-${menus.push(menu)}`;
    Zotero.MenuManager.unregisterMenu = key => removed.push(key);
    app.selectedParents = () => [parent];
    try {
      app.registerMenus();
      for (const { menus: [root] } of menus) assert.match(root.icon, /\/icon\.svg$/);
      for (let mask = 0; mask < 16; mask++) {
        const items = pool.filter((_, i) => mask & (1 << i)), shown = [];
        for (const [i, entry] of menus[0].menus[0].menus.entries()) {
          entry.onShowing(null, { items, setEnabled() {}, setVisible: v => { if (v) shown.push(i); },
            menuElem: { setAttribute() {}, classList: { add() {} }, style: { setProperty() {} } } });
        }
        assert.deepEqual(shown, mask > 0 && mask < 4 ? [3] : [0, 1, 2]);
      }
    } finally { await app.shutdown(); }
    assert.deepEqual(removed, ["opaque-1", "opaque-2", "opaque-3"]);
  }
});

test("A8: an exhausted role index aborts the entire allocation before the first write", async () => {
  for (const remaining of [0, 1, 3]) {
    const { app, parent, item, Item, record } = fixture();
    try {
      app.setMetadata(item, { ...record, role: "DATA", index: Number.MAX_SAFE_INTEGER - remaining });
      const children = Array.from({ length: remaining + 1 }, (_, i) => new Item(20 + i, parent.id));
      for (const child of children) child.attachmentFilename = "data.csv";
      await assert.rejects(app.manageParent(parent), /index exceeds the safe integer limit/);
      for (const child of [item, ...children]) assert.equal(child.saved || 0, 0);
    } finally { await app.shutdown(); }
  }
});

test("A9: dotted suffixes keep external extensions and native collision numbers through unclassification", async () => {
  for (const ext of ["", ".csv", ".pdf"]) for (const suffix of [".csv", "_custom.name"]) {
    const { app, item, record } = fixture();
    try {
      const data = { ...record, role: "DATA", numbered: false, filenameSuffix: suffix };
      app.setSuffix("DATA", suffix);
      item.attachmentFilename = "old" + suffix + ext;
      app.setMetadata(item, data);
      const tried = [];
      item.nativeRename = name => {
        tried.push(name);
        if (tried.length < 3) return -1;
        item.attachmentFilename = name; return true;
      };
      assert.equal(await item.renameAttachmentFile("new" + ext, { unique: true }), true);
      assert.deepEqual(tried, ["new", "new 2", "new 3"].map(stem => stem + suffix + ext));
      await app.setRole(item, "");
      assert.equal(item.attachmentFilename, "new 3" + ext);
    } finally { await app.shutdown(); }
  }
});

test("A10: moving or detaching managed files refreshes both affected parents and drops stale lookup entries", async () => {
  for (const target of [2, null]) for (const invalid of [false, true]) {
    const { app, item, Item, record, parent } = fixture(), affected = [];
    try {
      new Item(2, null, true);
      app.setMetadata(item, { ...record, role: "MAIN" });
      app.manageParent = async parent => { affected.push(parent.id); };
      item.parentID = target;
      if (invalid) item.setTags([{ tag: "suppl/v1:broken" }]);
      await app.processItems(new Map([[item.id, false]]));
      assert.deepEqual(affected, target && !invalid ? [parent.id, target] : [parent.id]);
      assert.equal(app.parentIDs.has(item.id), !!target && !invalid);
      assert.equal(app.parentIDs.get(item.id), target && !invalid ? target : undefined);
      assert.equal(await parent.getBestAttachment(), "native-best");
    } finally { await app.shutdown(); }
  }
});

test("A11: each sibling set loads together and dirty tags win over persisted data", async () => {
  for (const count of [1, 3, 64]) {
    const { app, item, record, parent, Item } = fixture();
    try {
      const children = Array.from({ length: count }, (_, i) => i ? new Item(10 + i, parent.id) : item);
      for (const child of children) {
        app.setMetadata(child, { ...record, index: child.id });
        await child.saveTx();
        if (child.id % 2) child.loaded.delete("tags");
        else app.setMetadata(child, { ...record, index: child.id + count });
      }
      const calls = [], load = Zotero.Items.loadDataTypes;
      Zotero.Items.loadDataTypes = (items, ...args) => { calls.push(items.map(i => i.id)); return load(items, ...args); };
      const records = await app.recordsFor(parent);
      assert.deepEqual(records.map(r => r.index), children.map(c => c.id % 2 ? c.id : c.id + count));
      assert.deepEqual(calls, [[parent.id], children.map(c => c.id)]);
    } finally { await app.shutdown(); }
  }
});

test("A12: summaries join batched host results by live parent even after a move, missing ID or reordered load", async () => {
  for (const count of [2, 7, 80]) for (const destination of [1, 2, null, 999]) {
    const { app, parent, Item, item: moved, record } = fixture();
    try {
      const ids = [parent.id, new Item(2, null, true).id];
      for (let i = 2; i < count; i++) ids.push(new Item(100 + i, null, true).id);
      app.setMetadata(moved, record);
      await moved.saveTx();
      app.setMetadata(moved, { ...record, role: "DATA" });
      const { getAsync, loadDataTypes } = Zotero.Items;
      let gets = 0, loads = 0;
      Zotero.Items.getAsync = async keys => {
        gets++;
        const result = await getAsync(keys);
        return Array.isArray(keys) ? result.filter(Boolean).reverse() : result;
      };
      Zotero.Items.loadDataTypes = async (batch, ...args) => {
        loads++;
        await loadDataTypes(batch, ...args);
        if (batch.includes(moved)) moved.parentID = destination;
      };
      const rows = await app.getGlobalMaterials({ kind: "items", parentIDs: [777, ...ids, 1] });
      assert.deepEqual(rows.map(row => row.parentID), ids);
      for (const row of rows) assert.deepEqual(row.materialCounts, row.parentID === destination ? { DATA: 1 } : {});
      assert.deepEqual([gets, loads, moved.saved], [2, 2, 1]);
    } finally { await app.shutdown(); }
  }
});

test("A13: formatting a non-parent never invokes the host child-list API", async () => {
  for (const loaded of [true, false]) {
    const { app, item } = fixture();
    try {
      item._loaded = { childItems: loaded };
      item.getAttachments = () => assert.fail("attachment has no child list");
      assert.equal(Zotero.Attachments.getFileBaseNameFromItem(item, { attachmentTitle: "main" }), "Paper - main");
    } finally { await app.shutdown(); }
  }
});

for (const operation of ["summary", "read", "manage", "identify", "assign"]) {
  for (const event of ["exclude", "trash", "move", "detach"]) {
    test(`A14: ${operation} respects ${event} while awaiting the host`, async () => {
      const { app, item, parent, record, Item } = fixture();
      try {
        new Item(2, null, true);
        item.isPDFAttachment = () => true;
        if (operation === "read") app.setMetadata(item, record);
        const before = JSON.stringify([item.tags, item.fields, item.attachmentFilename]);
        let triggered = false;
        const change = () => {
          triggered = true;
          if (event === "exclude") app.setExcludePatterns("^Paper");
          else if (event === "trash") item.deleted = true;
          else item.parentID = event === "move" ? 2 : null;
        };
        const load = Zotero.Items.loadDataTypes;
        Zotero.Items.loadDataTypes = async (items, ...args) => {
          await load(items, ...args);
          if (items.includes(item) && !["manage", "identify"].includes(operation)) change();
        };
        Zotero.PDFWorker = { async getFullText() { change(); return { text: "Peer Review File" }; } };
        if (operation === "summary") {
          const [row] = await app.getGlobalMaterials({ kind: "items", parentIDs: [parent.id] });
          assert.equal(row.materialCount, 0, event);
        } else if (operation === "read") assert.deepEqual(await app.recordsFor(parent), [], event);
        else if (operation === "manage") await app.manageParent(parent);
        else if (operation === "identify") assert.match((await app.identifyAttachments([item]))[0].error, /来源附件已变化/, event);
        else await assert.rejects(app.setRole(item, "DATA"), /来源附件已变化/);
        assert.ok(triggered, event);
        assert.equal(JSON.stringify([item.tags, item.fields, item.attachmentFilename]), before, event);
        assert.equal(item.saved || 0, 0, event);
      } finally { await app.shutdown(); }
    });
  }
}

test("A15: queued actions and delayed sibling writes cannot follow an attachment to a different parent", async () => {
  for (const stage of ["queue", "sibling", "path"]) {
    const { app, parent, item, Item } = fixture();
    try {
      new Item(2, null, true);
      item.attachmentFilename = "first.csv";
      if (stage === "queue") {
        const writing = app.setRole(item, "DATA");
        item.parentID = 2;
        await assert.rejects(writing, /来源附件已变化/);
        assert.equal(item.saved, undefined);
      } else if (stage === "sibling") {
        const other = new Item(11, 1), save = item.saveTx.bind(item);
        other.attachmentFilename = "second.csv";
        item.saveTx = async () => { other.parentID = 2; return save(); };
        await app.manageParent(parent);
        assert.equal(item.saved, 1);
        assert.deepEqual([other.saved, other.tags, other.attachmentFilename], [undefined, [], "second.csv"]);
      } else {
        item.getFilePathAsync = async () => { item.parentID = 2; return "C:/files/first.csv"; };
        await app.manageParent(parent);
        assert.equal(item.saved, 1);
        assert.equal(item.attachmentFilename, "first.csv");
      }
    } finally { await app.shutdown(); }
  }
});

for (const change of ["move", "trash", "exclude", "readonly"]) {
  test(`A16: queued classification rejects ${change} without reloading untouched fields`, async () => {
    const { app, item, record, Item } = fixture();
    try {
      new Item(2, null, true);
      app.setMetadata(item, record);
      await item.saveTx();
      item.setTags([...item.tags, { tag: "pending" }]);
      const pending = app.setRole(item, "DATA");
      if (change === "move") item.parentID = 2;
      if (change === "trash") item.deleted = true;
      if (change === "exclude") app.setExcludePatterns("^Paper");
      if (change === "readonly") item.isEditable = () => false;
      await assert.rejects(pending, change === "readonly" ? /权限/ : /来源附件已变化/);
      assert.equal(item.saved, 1);
      assert.equal(item.reloadArgs, undefined);
      assert.deepEqual(SupplModel.readMetadata(item.tags), record);
      assert.deepEqual(item.tags, [...item.dbTags, { tag: "pending" }]);
      assert.equal(item.hasChanged(), true);
      assert.equal(item.dbTags.some(tag => tag.tag === "pending"), false);
    } finally { await app.shutdown(); }
  });
}

test("A18: permissions lost while awaiting a path prevent delayed renames", async () => {
  for (const role of ["", "DATA"]) {
    const { app, item, record } = fixture();
    try {
      item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
      app.setMetadata(item, record);
      await item.saveTx();
      item.getFilePathAsync = async () => { item.isEditable = () => false; return item.attachmentPath; };
      await assert.rejects(app.setRole(item, role), /权限/);
      assert.equal(item.renameArgs, undefined);
      assert.equal(item.attachmentFilename, "Paper_SUPPLEMENT-01.pdf");
      assert.equal(app.metadata(item).role, role || record.role);
    } finally { await app.shutdown(); }
  }
});

for (const action of ["add", "replace", "remove", "broken", "excluded", "unsaved", "throw"]) {
  test(`A19: JSON ${action} keeps title, cache and parent lookup consistent`, async () => {
    for (const loaded of [false, true]) {
      const { app, parent, item, record, Item } = fixture();
      try {
        app.setMetadata(item, record);
        const previous = app.metadata(item);
        parent._loaded = { childItems: loaded };
        if (loaded) parent.loaded.add("childItems");
        const child = action === "add" ? new Item(11, 1) : action === "unsaved" ? new Item(undefined, 1) : item;
        const main = { ...record, materialId: randomUUID(), attachmentUid: randomUUID(), role: "MAIN", numbered: false };
        const tags = action === "remove" ? [] : [{ tag: action === "broken" ? "suppl/v1:bad" : SupplModel.encodeMetadata(main) }];
        if (action === "throw") {
          assert.throws(() => child.fromJSON({ tags, get title() { throw new Error("native failure"); } }), /native failure/);
          assert.equal(app.metadata(child), previous);
          assert.equal(app.parentIDs.get(child.id), parent.id);
          continue;
        }
        if (action === "excluded") app.setExcludePatterns("^Paper");
        assert.equal(child.fromJSON({ tags, title: "From host" }), "original-return");
        const valid = !["remove", "broken"].includes(action);
        assert.equal(child.fields.title, valid && action !== "excluded" ? "main" : "From host");
        if (action === "excluded") {
          assert.equal(app.metadata(child), null);
          app.setExcludePatterns("");
        }
        const indexed = valid && !!child.id;
        assert.equal(app.metadata(child)?.attachmentUid, valid ? main.attachmentUid : undefined);
        assert.equal(await parent.getBestAttachment(), indexed ? child : "native-best");
        assert.equal(Zotero.Attachments.getFileBaseNameFromItem(parent, { attachmentTitle: "main" }), indexed ? "Paper - " : "Paper - main");
        assert.equal(app.parentIDs.get(child.id), indexed ? parent.id : undefined);
      } finally { await app.shutdown(); }
    }
  });
}

for (const stage of ["aliases", "retry", "done", "clear"]) {
  test(`A20: a change during ${stage} stops further native rename and suffix writes`, async () => {
    for (const event of ["move", "readonly", "trash", "exclude"]) {
      const { app, item, record } = fixture();
      try {
        app.setMetadata(item, record);
        app.setSuffix(record.role, "_new");
        const change = () => {
          if (event === "move") item.parentID = 2;
          if (event === "readonly") item.isEditable = () => false;
          if (event === "trash") item.deleted = true;
          if (event === "exclude") app.setExcludePatterns("^Paper");
        };
        let calls = 0;
        app.hasFileAliases = async () => { if (stage === "aliases") change(); return false; };
        item.nativeRename = async name => {
          calls++;
          if (stage === "retry" && calls === 1) { change(); return -1; }
          item.attachmentFilename = name;
          if (stage === "done" || stage === "clear") change();
          return true;
        };
        if (stage === "clear") {
          item.attachmentFilename = "Paper_SUPPLEMENT-01.pdf";
          await assert.rejects(app.setRole(item, ""), /来源附件已变化|权限/);
          assert.equal(item.attachmentFilename, "Paper.pdf", event);
        } else {
          const result = await item.renameAttachmentFile("Paper.pdf", { unique: stage === "retry" });
          assert.equal(result, stage === "done" ? true : -2, event);
        }
        assert.equal(calls, Number(stage !== "aliases"), event);
        assert.equal(item.saved || 0, 0, event);
        assert.equal(SupplModel.readMetadata(item.tags).filenameSuffix, undefined);
      } finally { await app.shutdown(); }
    }
  });
}

test("A21: a failed conflict repair leaves every untouched sibling's unsaved tags intact", async () => {
  for (const failure of [0, 1, 2]) {
    const context = fixture(), { app, item, record, Item } = context;
    try {
      transactionalFixture(context);
      const versions = [item, new Item(11, 1), new Item(12, 1)];
      for (const [i, child] of versions.entries()) {
        app.setMetadata(child, { ...record, attachmentUid: randomUUID(), version: i + 1 });
        await child.saveTx();
      }
      versions[failure].save = async () => {
        for (const other of versions.slice(failure + 1)) other.setTags([...other.tags, { tag: "pending" }]);
        throw new Error("stop repair");
      };
      await assert.rejects(app.makeCurrent(versions[2]), /stop repair/);
      for (const [i, child] of versions.entries()) {
        assert.equal(SupplModel.readMetadata(child.dbTags).current, true);
        assert.equal(app.metadata(child).current, true);
        assert.equal(child.tags.some(t => t.tag === "pending"), i > failure);
        assert.equal(child.hasChanged(), i > failure);
      }
    } finally { await app.shutdown(); }
  }
});

test("A22: identify-selected captures all parent IDs before the first PDF extraction", async () => {
  for (const destination of [2, null]) {
    const { app, item, Item } = fixture();
    try {
      new Item(2, null, true);
      const later = new Item(11, 1), reads = [];
      item.isPDFAttachment = later.isPDFAttachment = () => true;
      Zotero.PDFWorker = { getFullText: async id => {
        reads.push(id); later.parentID = destination; return { text: "Peer Review File" };
      } };
      const results = await app.identifyAttachments([item, later]);
      assert.equal(results[0].role, "PR");
      assert.match(results[1]?.error || "", /来源附件已变化/);
      assert.deepEqual(reads, [item.id]);
      assert.deepEqual(later.tags, []);
      assert.equal(later.saved || 0, 0);
    } finally { await app.shutdown(); }
  }
});

test("A23: a failed classification save leaves the next task queued for the same parent", async () => {
  const { app, item, parent, record } = fixture();
  let failSave, releaseNext;
  const tail = new Promise(resolve => { releaseNext = resolve; });
  try {
    app.setMetadata(item, record);
    await item.saveTx();
    item.saveTx = () => new Promise((_, reject) => { failSave = reject; });
    const attempt = app.setRole(item, "");
    await new Promise(setImmediate);
    assert.equal(typeof failSave, "function");
    let ran = false;
    const next = app.enqueue(parent.id, () => {
      ran = true;
      assert.deepEqual(app.metadata(item), record);
      return tail;
    });
    const pending = app.queues.get(parent.id);
    assert.ok(pending);
    await new Promise(setImmediate);
    assert.equal(ran, false);
    failSave(Error("offline"));
    await assert.rejects(attempt, /offline/);
    assert.deepEqual(app.metadata(item), record);
    assert.equal(app.queues.get(parent.id), pending);
    releaseNext("continued");
    assert.equal(await next, "continued");
    assert.equal(ran, true);
    assert.equal(app.queues.has(parent.id), false);
  } finally { releaseNext(); await app.shutdown(); }
});
