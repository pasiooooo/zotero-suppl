"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const Model = require("../addon/content/model.js");
const L10n = require("../addon/content/l10n.js");
const { filterRows, stateFor, stateBadges } = require("../addon/content/library.js");

const rows = [
  { parentID: 1, libraryID: 1, libraryName: "我的文库", title: "Fluid Injection", creators: "Alice Smith", year: "2024",
    materialTypes: ["MAIN", "SUPPLEMENT", "UNCLASSIFIED"], materialCount: 3, unclassifiedCount: 1,
    materialGroups: [{ role: "MAIN", count: 1, conflictCount: 0 }, { role: "SUPPLEMENT", count: 1, conflictCount: 0 },
      { role: null, count: 1, conflictCount: 0 }], conflicts: [], missingCount: 0 },
  { parentID: 2, libraryID: 2, libraryName: "课题组", title: "Rock ＭＥＣＨＡＮＩＣＳ", creators: "李明", year: "2025",
    materialTypes: ["CODE"], materialCount: 2, unclassifiedCount: 0,
    materialGroups: [{ role: "CODE", count: 2, conflictCount: 1 }],
    conflicts: [{ materialId: "x", reasons: ["multiple-current"] }], missingCount: 1 },
  { parentID: 3, libraryID: 2, libraryName: "课题组", title: "正文", creators: "李明", materialTypes: ["MAIN"], materialCount: 1,
    materialGroups: [{ role: "MAIN", count: 1, conflictCount: 0 }], unclassifiedCount: 0, conflicts: [] }
];
const emptyRow = { ...rows[0], parentID: 4, title: "Empty entry", materialCount: 0, materialTypes: [],
  materialGroups: [], unclassifiedCount: 0, conflicts: [] };
const unknownOnlyRow = { ...rows[0], parentID: 5, title: "Unclassified entry", materialCount: 1,
  materialTypes: ["UNCLASSIFIED"], materialGroups: [{ role: null, count: 1, conflictCount: 0 }],
  unclassifiedCount: 1, conflicts: [] };

test("material filters preserve backend MAIN-only rows and filter title, authors, library and type without changing rows", () => {
  const before = JSON.stringify(rows);
  assert.deepEqual(filterRows(rows).map(row => row.parentID), [1, 2, 3]);
  assert.deepEqual(filterRows(rows, { query: "  INJECTION smith " }).map(row => row.parentID), [1]);
  assert.deepEqual(filterRows(rows, { query: "mechanics 李明" }).map(row => row.parentID), [2]);
  assert.deepEqual(filterRows(rows, { libraryID: "2", type: "CODE", query: "rock" }).map(row => row.parentID), [2]);
  assert.deepEqual(filterRows(rows, { libraryID: "1", type: "CODE" }), []);
  assert.deepEqual(filterRows(rows, { query: "<script>" }), []);
  assert.deepEqual(filterRows(rows, { type: "MAIN" }).map(row => row.parentID), [1, 3]);
  assert.deepEqual(filterRows(rows, { type: "UNCLASSIFIED" }).map(row => row.parentID), [1]);
  assert.deepEqual(filterRows(rows, { type: "DATA" }), [], "A filename hint was treated as a saved material type");
  assert.deepEqual(filterRows([...rows, emptyRow]).map(row => row.parentID), [1, 2, 3, 4]);
  const noConflictCode = { ...rows[1], conflicts: [] };
  const mainConflict = { ...rows[2], parentID: 6, conflicts: [{ materialId: "main-error", reasons: ["multiple-current"] }] };
  assert.deepEqual(filterRows([rows[0], noConflictCode, rows[2], emptyRow, unknownOnlyRow, mainConflict],
    { hideMainOnly: true }).map(row => row.parentID), [1, 2, 5],
  "Mixed and unknown rows remain visible; MAIN-only and empty rows are hidden regardless of conflict badges");
  assert.deepEqual(filterRows([mainConflict], { hideMainOnly: true, failedParentIDs: new Set([6]) }).map(row => row.parentID), [6],
    "A transient failed parent remains visible until the next successful classification");
  assert.deepEqual(filterRows(rows, { type: "MAIN", hideMainOnly: true }).map(row => row.parentID), [1],
    "Type and hide-MAIN filters intersect using each parent's complete material set");
  assert.deepEqual(filterRows(rows, { type: "CODE", hideMainOnly: true }).map(row => row.parentID), [2],
    "A non-MAIN type keeps its value and remains visible under the hide-MAIN filter");
  assert.equal(JSON.stringify(rows), before);
});

test("combined filters intersect independently, with failures exempt only from hiding MAIN-only rows", () => {
  const input = [emptyRow, rows[2], rows[0], unknownOnlyRow, rows[1]], before = structuredClone(input);
  const all = [4, 3, 1, 5, 2];
  for (const [query, matches] of [["", all], ["李明", [2, 3]], ["  李明  mechanics ", [2]], ["Ｓｍｉｔｈ", [1, 4, 5]]]) {
    for (const [libraryID, library] of [["", all], ["1", [1, 4, 5]], [2, [2, 3]]]) {
      for (const [type, typed] of [["", all], ["MAIN", [1, 3]], ["UNCLASSIFIED", [1, 5]], ["CODE", [2]], ["DATA", []]]) {
        for (const [hideMainOnly, failed, eligible] of [[false, [], all], [true, [], [1, 2, 5]], [true, [3], [1, 2, 3, 5]]]) {
          const options = { query, libraryID, type, hideMainOnly, failedParentIDs: new Set(failed) };
          const expected = all.filter(id => [matches, library, typed, eligible].every(ids => ids.includes(id)));
          assert.deepEqual(filterRows(input, options).map(row => row.parentID), expected, JSON.stringify({ ...options, failed }));
        }
      }
    }
  }
  assert.deepEqual(input, before);
});

test("material state reports conflicts and missing files, and distinguishes unchecked existence", () => {
  assert.equal(stateFor({ ...rows[0], unclassifiedCount: 0 }), "无冲突 · 本地文件齐全");
  assert.equal(stateFor(rows[1]), "冲突：同一材料有多个当前版本；缺失 1 个文件");
  assert.equal(stateFor({ ...rows[0], unclassifiedCount: 0, missingCount: undefined }), "文件存在性尚未检查");
  assert.equal(stateFor({ ...rows[0], unclassifiedCount: 0, missingUnchecked: true }), "文件存在性尚未检查");
  assert.equal(stateFor({ ...rows[0], unclassifiedCount: 0, conflicts: ["duplicate-role-index", "duplicate-role-index"] }), "冲突：材料编号重复");
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function panel(initialRows = rows, scope, locale = "zh-CN", settings = { autoExpandThreshold: 0 }) {
  let document, focusedWindow = "library";
  let language = locale;
  class Node {
    constructor(tag) {
      this.tag = tag; this.children = []; this.events = {}; this.attributes = {}; this.dataset = {};
      this.disabled = false; this._text = ""; this._value = "";
      this.checked = false; this.indeterminate = false;
      this.classes = new Set();
      this.classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
        contains: name => this.classes.has(name) };
    }
    get className() { return [...this.classes].join(" "); }
    set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text + this.children.map(node => node.textContent).join(""); }
    set textContent(value) { this._text = String(value); this.replaceChildren(); }
    get value() { return this._value; }
    set value(value) { this._value = String(value); }
    get disabled() { return this._disabled; }
    set disabled(value) {
      this._disabled = Boolean(value);
      if (this._disabled && document?.activeElement === this) document.activeElement = root;
    }
    append(node) { node.parentNode = this; this.children.push(node); }
    replaceChildren(...children) {
      for (const node of this.children) {
        if (document && node.contains(document.activeElement)) document.activeElement = root;
        node.parentNode = null;
      }
      this.children = []; children.forEach(node => this.append(node));
    }
    contains(node) { for (; node; node = node.parentNode) if (node === this) return true; return false; }
    get isConnected() { return root.contains(this); }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === "class") this.className = value;
      if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())] = String(value);
    }
    getAttribute(name) {
      if (name.startsWith("data-")) return this.dataset[name.slice(5).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())] ?? null;
      return this.attributes[name] ?? this[name] ?? null;
    }
    addEventListener(type, listener) { (this.events[type] ||= []).push(listener); }
    async dispatch(type, options = {}) {
      const event = { type, target: this, stopped: false, ...options, stopPropagation() { this.stopped = true; }, preventDefault() {} };
      for (let node = this; node; node = node.parentNode) {
        event.currentTarget = node;
        for (const listener of node.events[type] || []) await listener(event);
        if (event.stopped) break;
      }
    }
    async activate() {
      if (this.disabled) return false;
      if (this.tag === "input" && this.type === "checkbox") { this.checked = !this.checked; this.indeterminate = false; }
      await this.dispatch("click");
      if (this.tag === "input" && this.type === "checkbox") await this.dispatch("change");
      return true;
    }
    async userChange(value, event = "change") { if (this.disabled) return false; this.value = value; await this.dispatch(event); return true; }
    async userCheck(value) { if (this.disabled) return false; this.checked = Boolean(value); this.indeterminate = false; await this.dispatch("change"); return true; }
    matches(selector) {
      if (selector.includes(",")) return selector.split(",").some(part => this.matches(part.trim()));
      const tag = selector.match(/^[\w-]+/)?.[0];
      if (tag && tag !== this.tag) return false;
      for (const match of selector.matchAll(/\.([\w-]+)/g)) if (!this.classes.has(match[1])) return false;
      for (const match of selector.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]+)["']?)?\]/g)) {
        const value = this.getAttribute(match[1]);
        if (value == null || (match[2] !== undefined && String(value) !== match[2])) return false;
      }
      return true;
    }
    querySelectorAll(selector) {
      return this.children.flatMap(node => [...(selector.split(",").some(part => node.matches(part.trim())) ? [node] : []),
        ...node.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (selector.split(",").some(part => node.matches(part.trim()))) return node;
      }
      return null;
    }
    focus() {
      if (this.disabled || !root.contains(this)) return;
      this.focused = true; document.activeElement = this; focusedWindow = "library";
    }
  }
  const controls = Object.fromEntries(["scope-title", "scope-label", "search", "library", "type", "hide-main-only", "refresh", "locate", "expand-all", "classify-selected", "export-selected", "select-all", "selection-count", "status", "materials"]
    .map(id => [id, new Node(["search", "select-all", "hide-main-only"].includes(id) ? "input" : ["library", "type"].includes(id) ? "select"
      : id === "materials" ? "tbody" : ["status", "scope-label"].includes(id) ? "p" : id === "scope-title" ? "h1" : id === "selection-count" ? "span" : "button")]));
  const root = new Node("main"); Object.entries(controls).forEach(([id, node]) => { if (id !== "select-all") root.append(node); });
  const headerSelection = new Node("label"); headerSelection.className = "suppl-selection";
  controls["select-all"].type = "checkbox"; headerSelection.append(controls["select-all"]); root.append(headerSelection);
  for (const [id, message] of Object.entries({ "classify-selected": "识别所选", "export-selected": "导出所选附件", locate: "定位" })) {
    const text = new Node("span"); text.setAttribute("data-suppl-l10n", message); text.textContent = message; controls[id].append(text);
  }
  controls.search.setAttribute("data-suppl-l10n-placeholder", "检索标题或作者");
  controls.search.setAttribute("data-suppl-l10n-aria-label", "检索标题或作者");
  const calls = { queries: 0, scopes: [], managers: [], locations: [], focused: 0, loads: [], metadata: [], files: [], roles: [], classifications: [],
    exports: [], readers: [], current: [] };
  let currentRows = structuredClone(initialRows), queryError = settings.initialQueryError ? new Error("读取失败") : null;
  let queryHold, loadHold, roleHold, roleError, classifyHold, exportHold;
  let exportResult = { directory: "C:/export", copied: [{ itemKey: "A" }], missing: [], errors: [] };
  const available = new Map(initialRows.map(row => [row.parentID, true]));
  const parents = new Map(initialRows.map(row => [row.parentID, { id: row.parentID, deleted: false, editable: row.parentID !== 2,
    isRegularItem: () => true, isEditable() { return this.editable; } }]));
  const loadErrors = new Map(), metadataErrors = new Map(), fileErrors = new Map(), classifyErrors = new Map();
  function attachment(id, parentID, filename, role, current = true) {
    return { id, parentID, attachmentFilename: filename, editable: parentID === 1, missing: id === 21,
      record: role ? { materialId: randomUUID(), attachmentUid: randomUUID(), role, index: 1,
        version: current ? 2 : 1, current, numbered: role !== "MAIN" } : null, hint: filename.endsWith(".csv") ? "DATA" : null,
      fields: { title: role?.toLowerCase() || "unclassified" }, getField(field) {
        if (field === "title" && metadataErrors.has(id)) throw new Error("Attachment item data is not loaded");
        return this.fields[field] || "";
      },
      isEditable() { return this.editable; },
      isPDFAttachment() { return this.attachmentFilename.endsWith(".pdf"); },
      async getFilePathAsync() { calls.files.push(id); if (fileErrors.has(id)) throw fileErrors.get(id); return this.missing ? false : "C:/fixture/" + this.attachmentFilename; } };
  }
  const attachments = new Map([[1, [attachment(11, 1, "main.pdf", "MAIN"), attachment(12, 1, "supplement.pdf", "SUPPLEMENT"),
    attachment(13, 1, "data.csv", null)]], [2, [attachment(21, 2, "code.zip", "CODE"), attachment(22, 2, "history.zip", "CODE", false)]],
    [3, [attachment(31, 3, "main-only.pdf", "MAIN")]]]);
  attachments.get(2)[1].record.materialId = attachments.get(2)[0].record.materialId;
  function savedRole(item, role) {
    if (role) {
      item.record = { ...(item.record || { materialId: randomUUID(), attachmentUid: randomUUID(), version: 1, current: true }), role,
        index: Model.nextIndex((attachments.get(item.parentID) || []).filter(other => other !== item && other.record).map(other => other.record), role),
        numbered: role !== "MAIN" };
      const dot = item.attachmentFilename.lastIndexOf(".");
      item.attachmentFilename = item.attachmentFilename.slice(0, dot) + "_" + role + item.attachmentFilename.slice(dot);
      item.fields.title = role.toLowerCase();
    } else item.record = null;
    const row = currentRows.find(row => row.parentID === item.parentID);
    const materials = attachments.get(item.parentID), previousGroups = row.materialGroups;
    row.materialGroups = [...Object.keys(app.labels), null].map(role => ({ role,
      count: materials.filter(item => (item.record?.role || null) === role).length,
      conflictCount: previousGroups.find(group => group.role === role)?.conflictCount || 0 })).filter(group => group.count);
    row.materialTypes = row.materialGroups.map(group => group.role || "UNCLASSIFIED");
    row.materialCounts = Object.fromEntries(row.materialGroups.map(group => [group.role || "UNCLASSIFIED", group.count]));
    row.materialCount = materials.length; row.unclassifiedCount = materials.filter(item => !item.record).length;
  }
  const app = {
    model: Model,
    pref(key, fallback) { return settings[key] ?? fallback; },
    ui: { icon(doc, name) { const node = doc.createElementNS("http://www.w3.org/2000/svg", "svg"); node.setAttribute("data-icon", name); return node; }, roleIcon: role => (role || "OTHER").toLowerCase() },
    get labels() { return Object.fromEntries(Model.TYPES.map(({ role, label }) => [role, this.t(label)])); },
    t(message, args) { return L10n.t(message, args, language); },
    localize(target) { L10n.localize(target, language); },
    scopeLabel(value) {
      if (!value) return this.t("全局材料");
      if (value.kind === "items") return this.t("所选 {count} 个条目", { count: value.parentIDs.length });
      const prefix = value.kind === "collection" ? "目录：" : "资料库：";
      return this.t(prefix) + (value.name || value.label.replace(prefix, ""));
    },
    errors: new Map(), fileErrors: new Map(),
    async getGlobalMaterials(requestedScope) {
      calls.queries++; calls.scopes.push(requestedScope);
      if (queryHold) { const held = queryHold; queryHold = null; held.entered.resolve(); await held.release.promise; }
      if (queryError) throw queryError;
      const result = currentRows.filter(row => requestedScope?.kind === "items" ? requestedScope.parentIDs.includes(row.parentID)
        : requestedScope?.kind === "library" ? row.libraryID === requestedScope.libraryID
          : requestedScope?.kind === "collection" ? row.libraryID === requestedScope.libraryID && row.collectionID === requestedScope.collectionID
            : row.materialCount > 0);
      return structuredClone(result);
    },
    async attachmentsFor(parent) {
      calls.loads.push(parent.id);
      if (loadHold?.id === parent.id) { const held = loadHold; loadHold = null; held.entered.resolve(); await held.release.promise; }
      if (loadErrors.has(parent.id)) throw loadErrors.get(parent.id);
      return attachments.get(parent.id) || [];
    },
    async readMetadata(item) { calls.metadata.push(item.id); if (metadataErrors.has(item.id)) throw metadataErrors.get(item.id); return item.record ? { ...item.record } : null; },
    openManager(parents) { calls.managers.push(parents); throw new Error("Global editing must not open another window"); },
    async manageParent(parent, force) {
      calls.classifications.push([parent.id, force]);
      if (classifyHold?.id === parent.id) { const held = classifyHold; classifyHold = null; held.entered.resolve(); await held.release.promise; }
      if (!parent.isEditable()) throw new Error("只读文库");
      const failure = classifyErrors.get(parent.id);
      if (failure?.persisted) {
        const item = (attachments.get(parent.id) || []).find(item => !item.record);
        if (item) savedRole(item, failure.persisted);
      }
      if (failure) throw failure.error;
      for (const item of attachments.get(parent.id) || []) if (!item.record && item.hint && item.isEditable()) savedRole(item, item.hint);
    },
    async setRole(item, role) {
      calls.roles.push([item.id, role]);
      if (roleHold) { const held = roleHold; roleHold = null; held.entered.resolve(); await held.release.promise; }
      if (!item.isEditable()) throw new Error("只读文库");
      if (roleError) { if (roleError.persisted) savedRole(item, roleError.persisted); throw roleError.error; }
      savedRole(item, role);
    },
    async exportParents(selectedParents) {
      calls.exports.push(Array.from(selectedParents, parent => parent.id));
      if (exportHold) { const held = exportHold; exportHold = null; held.entered.resolve(); await held.release.promise; }
      return exportResult;
    },
    async makeCurrent(item) {
      calls.current.push(item.id);
      for (const other of attachments.get(item.parentID)) if (other.record?.materialId === item.record.materialId) other.record.current = other === item;
    }
  };
  const preferenceObservers = settings.preferenceObservers || new Set(), preferenceWrites = [];
  const main = { ZoteroPane: { async selectItem(...args) { calls.locations.push(args); } },
    focus() { calls.focused++; focusedWindow = "main"; } };
  let loaded;
  document = {
    activeElement: root, body: root, documentElement: root, hasFocus: () => focusedWindow === "library",
    getElementById: id => controls[id], createElementNS: (_namespace, tag) => new Node(tag),
    querySelectorAll: selector => root.querySelectorAll(selector)
  };
  const events = {};
  const Zotero = { Prefs: {
    set(key, value, global) {
      preferenceWrites.push([key, value, global]); settings.hideMainOnly = value;
      for (const observer of preferenceObservers) observer(value);
    },
    registerObserver(key, callback, global) { assert.equal(key, "extensions.zotero-suppl.hideMainOnly"); assert.equal(global, true); preferenceObservers.add(callback); return callback; },
    unregisterObserver(callback) { preferenceObservers.delete(callback); }
  }, Items: { getAsync: async id => available.get(id) ? parents.get(id) : null }, getMainWindow: () => main,
    Reader: { async open(...args) { calls.readers.push(args); } } };
  const window = { arguments: [app, scope], closed: false, Event: class { constructor(type) { this.type = type; } }, opener: { Zotero, ZoteroPane: main.ZoteroPane,
    }, addEventListener: (type, handler) => { (events[type] ||= []).push(handler); if (type === "DOMContentLoaded") loaded = handler; },
    dispatchEvent: event => Promise.all((events[event.type] || []).map(handler => handler(event))) };
  vm.runInNewContext(fs.readFileSync(require.resolve("../addon/content/library.js"), "utf8"), { window, document });
  await loaded();
  const parentRow = id => controls.materials.children.find(row => row.classList.contains("suppl-parent-row") && row.dataset.parentId === String(id));
  const detailRow = id => controls.materials.children.find(row => row.classList.contains("suppl-detail-row") && row.dataset.parentId === String(id));
  return { controls, calls, app, window, document, attachments, parents, parentRow, detailRow, newAttachment: attachment, Zotero,
    preferenceObservers, preferenceWrites,
    setLocale(value) { language = value; return window.dispatchEvent({ type: "suppl-language-changed" }); },
    checkbox: id => parentRow(id)?.querySelector('input[type="checkbox"]'),
    disclosure: id => parentRow(id).querySelector("button"),
    editor: id => controls.materials.querySelectorAll("tr").find(row => row.dataset.attachmentId === String(id))?.querySelector("select"),
    action: (id, key) => controls.materials.querySelectorAll("tr").find(row => row.dataset.attachmentId === String(id))?.querySelector('button[data-action="' + key + '"]'),
    setRows(value) { currentRows = structuredClone(value); }, unavailable(id = 1) { available.set(id, false); },
    failQuery() { queryError = new Error("读取失败"); }, allowQuery() { queryError = null; },
    failLoad(id) { loadErrors.set(id, new Error("附件读取失败")); }, allowLoad(id) { loadErrors.delete(id); },
    failMetadata(id) { metadataErrors.set(id, new Error("材料记录读取失败")); }, failFile(id) { fileErrors.set(id, new Error("文件检查失败")); },
    failRole(persisted) { roleError = { error: new Error("类型保存失败"), persisted }; },
    failClassify(id, persisted) { classifyErrors.set(id, { error: new Error("条目 " + id + " 识别失败"), persisted }); },
    allowClassify(id) { classifyErrors.delete(id); },
    holdClassify(id) { const held = { id, entered: deferred(), release: deferred() }; classifyHold = held; return held; },
    holdLoad(id) { const held = { id, entered: deferred(), release: deferred() }; loadHold = held; return held; },
    holdRole() { roleHold = { entered: deferred(), release: deferred() }; return roleHold; },
    holdExport() { exportHold = { entered: deferred(), release: deferred() }; return exportHold; },
    setExportResult(value) { exportResult = value; },
    holdQuery() { queryHold = { entered: deferred(), release: deferred() }; return queryHold; } };
}

test("every scoped selection survives expansion and refresh, with partial failures retained only until retry", async () => {
  const ids = [2, 3, 1], data = ids.map(id => ({ ...rows[id - 1], libraryID: 9, libraryName: "Group", collectionID: 7 }));
  const scopes = [{ kind: "items", parentIDs: [1, 2, 3] }, { kind: "library", libraryID: 9, name: "Group" },
    { kind: "collection", libraryID: 9, collectionID: 7, recursive: true, name: "Collection" }];
  for (const scope of scopes) for (let mask = 0; mask < 8; mask++) {
    const p = await panel([...data, unknownOnlyRow], structuredClone(scope)), { controls, calls } = p;
    p.attachments.get(1)[2] = p.newAttachment(13, 1, "pending.pdf", null);
    const selected = ids.filter((_, index) => mask & (1 << index)), context = `${scope.kind} ${mask}`;
    const check = (visible, chosen) => {
      const header = controls["select-all"], count = chosen.length;
      assert.deepEqual(controls.materials.querySelectorAll(".suppl-parent-row").map(row => +row.dataset.parentId), visible, context);
      assert.deepEqual(visible.filter(id => p.checkbox(id).checked), chosen, context);
      assert.deepEqual([header.checked, header.indeterminate, controls.locate.disabled],
        [count === visible.length, count > 0 && count < visible.length, count !== 1], context);
      for (const action of ["classify-selected", "export-selected"]) assert.equal(controls[action].disabled, !count, context);
    };
    check(ids, ids);
    for (const id of ids) if (!selected.includes(id)) await p.checkbox(id).activate();
    await controls["expand-all"].activate();
    assert.deepEqual(calls.loads, ids, context);
    await controls["expand-all"].activate();
    await controls.refresh.activate();
    check(ids, selected);
    await controls["export-selected"].activate();
    assert.deepEqual(calls.exports, mask ? [selected] : [], context);

    const manage = p.app.manageParent;
    p.failClassify(3);
    p.app.manageParent = async (parent, force) => {
      await manage(parent, force);
      return { failures: parent.id === 1 ? ["pending.pdf failed"] : [] };
    };
    await controls["classify-selected"].activate();
    const writes = selected.filter(id => id !== 2).map(id => [id, true]);
    assert.deepEqual(calls.classifications, writes, context);
    if (mask) assert.ok(controls.status.textContent.includes(`失败 ${writes.length} 项`), context);
    assert.equal(controls.status.textContent.includes("pending.pdf failed"), selected.includes(1), context);
    await controls["hide-main-only"].userCheck(true);
    check(selected.includes(3) ? ids : [2, 1], selected);
    p.app.manageParent = manage; p.allowClassify(3);
    p.attachments.get(1)[2].hint = "DATA";
    if (writes.length) await controls["classify-selected"].activate();
    const retained = selected.filter(id => id !== 3);
    check([2, 1], retained);
    await controls["hide-main-only"].userCheck(false);
    await controls.refresh.activate();
    check(ids, retained);
    assert.deepEqual(calls.classifications, [...writes, ...writes], context);
    for (const query of calls.scopes) assert.deepEqual(query, scope, context);
  }
});

test("inline edits reload the saved value and coalesce menu refreshes without losing other drafts or focus", async () => {
  const scope = { kind: "items", parentIDs: [1, 2, 3] }, edited = { kind: "items", parentIDs: [1] };
  for (const requested of ["DATA", ""]) {
    for (const outcome of ["saved", "rejected", "partly saved"]) for (const refreshes of [0, 3]) {
      const p = await panel(rows, structuredClone(scope), "zh-CN", { autoExpandThreshold: 3 });
      const previous = p.editor(12).value, context = `role ${requested || "unclassified"} ${outcome} ${refreshes}`;
      await p.disclosure(3).activate();
      p.editor(13).value = "CODE";
      const persisted = outcome === "partly saved" ? "OTHER" : undefined;
      if (outcome !== "saved") p.failRole(persisted);
      const held = p.holdRole();
      p.editor(12).focus();
      const saving = p.editor(12).userChange(requested);
      await held.entered.promise;
      assert.ok(p.document.querySelectorAll("button, input, select").every(node => node.disabled), context);
      p.Zotero.Prefs.set("extensions.zotero-suppl.hideMainOnly", true, true);
      await p.setLocale("en-US");
      for (let i = 0; i < refreshes; i++) await p.window.dispatchEvent({ type: "suppl-refresh-requested" });
      assert.equal(p.calls.queries, 1, context);
      held.release.resolve(); await saving;

      assert.deepEqual(p.calls.roles, [[12, requested]], context);
      assert.deepEqual(structuredClone(p.calls.scopes), refreshes ? [scope, edited, scope] : [scope, edited], context);
      assert.deepEqual(p.calls.loads, refreshes ? [1, 2, 3, 1, 1, 2] : [1, 2, 3, 1], context);
      assert.equal(p.editor(12).value, outcome === "saved" ? requested : persisted ?? previous, context);
      assert.ok(p.document.activeElement === p.editor(12), context);
      assert.equal(p.editor(13).value, "CODE", context);
      assert.equal(p.controls["classify-selected"].textContent, "Identify selected", context);
      assert.ok(!p.parentRow(3) && p.editor(21).disabled, context);
    }
  }
});

test("attachment type editors follow the shared role priority with Unclassified first and Misc last", async () => {
  const fixture = await panel();
  await fixture.controls.refresh.activate();
  await fixture.disclosure(1).activate();
  assert.deepEqual(fixture.editor(11).children.map(option => option.value), ["", ...Model.ROLES]);
  assert.equal(fixture.editor(11).children.at(-1).value, "OTHER");
});

test("hide MAIN-only preference syncs panels and intersects with type filters", async () => {
  const scopedRows = [...rows, emptyRow, unknownOnlyRow];
  const scope = { kind: "items", parentIDs: scopedRows.map(row => row.parentID) };
  const settings = { autoExpandThreshold: 0, hideMainOnly: true, preferenceObservers: new Set() };
  const first = await panel(scopedRows, scope, "zh-CN", settings);
  const second = await panel(scopedRows, scope, "zh-CN", settings);
  let firstRenders = 0, secondRenders = 0;
  const firstReplaceChildren = first.controls.materials.replaceChildren.bind(first.controls.materials);
  const secondReplaceChildren = second.controls.materials.replaceChildren.bind(second.controls.materials);
  first.controls.materials.replaceChildren = (...nodes) => { firstRenders++; return firstReplaceChildren(...nodes); };
  second.controls.materials.replaceChildren = (...nodes) => { secondRenders++; return secondReplaceChildren(...nodes); };
  assert.equal(first.controls["hide-main-only"].checked, true);
  assert.equal(first.parentRow(1) !== undefined, true, "A MAIN plus supplement and unknown stays visible");
  assert.equal(first.parentRow(2) !== undefined, true, "Non-MAIN history material stays visible");
  assert.equal(first.parentRow(3), undefined, "A recognized MAIN-only parent is hidden");
  assert.equal(first.parentRow(4), undefined, "A parent with no attachments is excluded while the filter is on");
  assert.equal(first.parentRow(5) !== undefined, true, "An unclassified-only parent is retained");
  assert.deepEqual(first.controls.type.children.map(option => option.value), ["", "UNCLASSIFIED", "MAIN", "SUPPLEMENT", "CODE"],
    "Type choices still come from all fetched rows");

  first.controls.type.value = "MAIN";
  await first.controls.type.dispatch("change");
  assert.deepEqual(first.controls.materials.children.filter(row => row.classList.contains("suppl-parent-row"))
    .map(row => Number(row.dataset.parentId)), [1], "MAIN selection intersects with the parent-level filter");
  first.controls.type.value = "CODE";
  await first.controls.type.dispatch("change");
  assert.deepEqual(first.controls.materials.children.filter(row => row.classList.contains("suppl-parent-row"))
    .map(row => Number(row.dataset.parentId)), [2]);

  firstRenders = 0; secondRenders = 0;
  await first.controls["hide-main-only"].userCheck(false);
  assert.equal(firstRenders, 1, "The native preference observer redraws the initiating panel once");
  assert.equal(secondRenders, 1, "The native preference observer redraws each other open panel once");
  assert.equal(second.controls["hide-main-only"].checked, false, "A native preference update synchronizes another open panel");
  assert.equal(second.parentRow(3) !== undefined, true, "The newly shown MAIN-only parent is rendered in every open panel");
  assert.deepEqual(first.preferenceWrites.at(-1), ["extensions.zotero-suppl.hideMainOnly", false, true]);
  assert.equal(first.controls.type.value, "CODE", "Changing the preference preserves the independent type filter");

  await second.window.dispatchEvent({ type: "unload" });
  assert.equal(settings.preferenceObservers.size, 1, "Closing a panel unregisters only its native preference observer");
});

test("unclassified and unchecked badges have different icons and independent accessible explanations", () => {
  for (const unclassifiedCount of [0, 1, 2]) for (const conflicts of [[], rows[1].conflicts]) {
    for (const [missingCount, missingUnchecked] of [[0, false], [1, false], [undefined, false], [0, true], [1, true]]) {
      const row = { ...rows[0], unclassifiedCount, conflicts, missingCount, missingUnchecked };
      const badges = stateBadges(row);
      const expected = [unclassifiedCount && "unclassified", conflicts.length && "conflict",
        missingCount && "missing", (missingUnchecked || missingCount === undefined) && "unchecked"].filter(Boolean);
      assert.deepEqual(badges.map(b => b.name), expected.length ? expected : ["check"]);
      assert.equal(badges.map(b => b.label).join("；"), stateFor(row));
      const pending = badges.find(b => b.name === "unclassified");
      if (pending) assert.deepEqual([pending.count, pending.label], [unclassifiedCount, `待识别 ${unclassifiedCount} 个附件`]);
      if (expected.includes("unchecked")) assert.equal(badges.at(-1).label, "文件存在性尚未检查");
    }
  }
});

test("the overview shows red unclassified counts while unknown file existence does not add a pending badge", async () => {
  const fixture = await panel([{ ...rows[0], missingCount: undefined, missingUnchecked: true }, ...rows.slice(1)]);
  const state = fixture.parentRow(1).children[3];
  const unknown = state.querySelector(".unclassified");
  assert.equal(unknown.querySelector("svg").getAttribute("data-icon"), "unclassified");
  assert.match(unknown.getAttribute("aria-label"), /未分类 1 个附件/);
  assert.equal(unknown.title, unknown.getAttribute("aria-label"));
  assert.equal(state.querySelector(".unchecked"), undefined);
  assert.equal(state.querySelector(".check"), undefined);
  assert.equal(fixture.calls.files.length, 0);
});

test("browsing keeps native checkboxes and SVG selection states without forcing mouse focus or reading every file", async () => {
  const fixture = await panel();
  assert.equal(fixture.calls.queries, 1);
  assert.deepEqual(fixture.calls.loads, []);
  assert.deepEqual(fixture.calls.metadata, []);
  assert.deepEqual(fixture.calls.files, []);
  assert.match(fixture.controls.status.textContent, /显示 3 \/ 3 个条目.*6 个附件/);
  assert.doesNotMatch(fixture.controls.status.textContent, /历史版本/);
  assert.equal(fixture.controls["selection-count"].textContent, "已选 0 项");
  const row = fixture.parentRow(1), label = row.querySelector("label"), checkbox = label.querySelector("input");
  assert.equal(label.className, "suppl-selection");
  assert.equal(checkbox.type, "checkbox");
  assert.notEqual(checkbox.getAttribute("tabindex"), "-1");
  assert.ok(label.querySelector(".suppl-selection-empty"));
  assert.ok(label.querySelector(".suppl-selection-checked"));
  fixture.controls.search.focus();
  await row.dispatch("click");
  assert.equal(checkbox.checked, true);
  assert.notEqual(checkbox.focused, true);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
  await fixture.disclosure(1).activate();
  assert.deepEqual(fixture.calls.loads, [1]);
  assert.deepEqual(fixture.calls.files, [11, 12, 13]);
  assert.equal(fixture.calls.managers.length, 0);
  assert.equal(fixture.editor(11).value, "MAIN");
  assert.equal(fixture.editor(13).value, "");
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  assert.equal(fixture.disclosure(1).getAttribute("aria-controls"), fixture.detailRow(1).querySelector("div").id);
  assert.match(fixture.detailRow(1).textContent, /main\.pdf/);
  assert.equal(fixture.calls.roles.length, 0);
  assert.notEqual(fixture.parentRow(1).querySelector("input").focused, true);
});

test("a focused disclosure survives held expansion, direct collapse and cached reopening", async () => {
  const fixture = await panel(), original = fixture.disclosure(1);
  original.focus();
  const held = fixture.holdLoad(1), pending = original.activate();
  await held.entered.promise;
  assert.equal(original.disabled, true);
  assert.equal(fixture.document.activeElement === original, false);
  held.release.resolve(); await pending;
  assert.notEqual(fixture.disclosure(1), original);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  assert.equal(fixture.disclosure(1).disabled, false);
  assert.equal(fixture.document.body.contains(original), false);
  assert.notEqual(fixture.parentRow(1).querySelector("input").focused, true);
  await fixture.disclosure(1).activate();
  assert.equal(fixture.detailRow(1), undefined);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  await fixture.disclosure(1).activate();
  assert.ok(fixture.detailRow(1));
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  assert.deepEqual(fixture.calls.loads, [1]);
});

test("refresh restores each focused row control after replacing the table", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  for (const control of [() => fixture.disclosure(1), () => fixture.parentRow(1).querySelector("input"), () => fixture.editor(12)]) {
    const previous = control(); previous.focus();
    await fixture.controls.refresh.activate();
    assert.notEqual(control(), previous);
    assert.equal(fixture.document.body.contains(previous), false);
    assert.equal(fixture.document.activeElement === control(), true);
    assert.equal(control().disabled, false);
  }
});

test("focus falls back to the parent disclosure or search when its editor cannot survive refresh", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.editor(12).focus();
  fixture.attachments.get(1).find(item => item.id === 12).editable = false;
  await fixture.controls.refresh.activate();
  assert.equal(fixture.editor(12).disabled, true);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  fixture.editor(13).focus();
  fixture.attachments.set(1, fixture.attachments.get(1).filter(item => item.id !== 13));
  await fixture.controls.refresh.activate();
  assert.equal(fixture.editor(13), undefined);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  fixture.setRows([rows[1]]);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.parentRow(1), undefined);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
});

test("a type change that removes its last material parent gives keyboard focus to search", async () => {
  const fixture = await panel(rows, undefined, "zh-CN", { hideMainOnly: true, autoExpandThreshold: 0 });
  await fixture.disclosure(1).activate();
  fixture.attachments.set(1, fixture.attachments.get(1).filter(item => item.id === 12));
  fixture.editor(12).focus();
  await fixture.editor(12).userChange("MAIN");
  assert.equal(fixture.parentRow(1), undefined);
  assert.equal(fixture.editor(12), undefined);
  assert.equal(fixture.controls["classify-selected"].disabled, true);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
});

test("locating a parent keeps the explicit main-window focus handoff and restores focus on failure", async () => {
  const fixture = await panel();
  const checkbox = fixture.checkbox(1);
  checkbox.focus(); await checkbox.userCheck(true);
  await fixture.controls.locate.activate();
  assert.equal(fixture.calls.focused, 1);
  assert.equal(fixture.document.hasFocus(), false, "Row focus restoration stole focus back from the main window");
  checkbox.focus(); fixture.unavailable();
  await fixture.controls.locate.activate();
  assert.equal(fixture.calls.focused, 1);
  assert.equal(fixture.document.hasFocus(), true);
  assert.equal(fixture.document.activeElement === checkbox, true);
  assert.match(fixture.controls.status.textContent, /条目已删除或不可用/);
});

test("a focused refresh button keeps its keyboard entry point through held reads and failures", async () => {
  const fixture = await panel(), refresh = fixture.controls.refresh;
  refresh.focus();
  const held = fixture.holdQuery(), pending = refresh.activate();
  await held.entered.promise;
  assert.equal(refresh.disabled, true);
  assert.equal(fixture.document.activeElement === refresh, false);
  held.release.resolve(); await pending;
  assert.equal(refresh.disabled, false);
  assert.equal(fixture.document.activeElement === refresh, true);
  fixture.failQuery();
  await fixture.document.activeElement.activate();
  assert.equal(fixture.controls.status.textContent, "读取失败");
  assert.equal(fixture.controls["selection-count"].textContent, "已选 0 项");
  assert.equal(fixture.document.activeElement === refresh, true);
  fixture.allowQuery();
  await fixture.document.activeElement.activate();
  assert.match(fixture.controls.status.textContent, /显示 3 \/ 3 个条目/);
  assert.equal(fixture.document.activeElement === refresh, true);
});

test("a focused locate button transfers focus on success and keeps the button on failure", async () => {
  const fixture = await panel(), locate = fixture.controls.locate;
  await fixture.checkbox(1).userCheck(true);
  locate.focus();
  await locate.activate();
  assert.equal(fixture.calls.focused, 1);
  assert.equal(fixture.document.hasFocus(), false, "Toolbar focus restoration stole the main-window handoff");
  locate.focus(); fixture.unavailable();
  await locate.activate();
  assert.equal(fixture.calls.focused, 1);
  assert.equal(fixture.document.hasFocus(), true);
  assert.equal(fixture.document.activeElement === locate, true);
  assert.equal(locate.disabled, false);
  assert.match(fixture.controls.status.textContent, /条目已删除或不可用/);
});

test("stable toolbar inputs and selects retain focus when a refresh disables and reenables them", async () => {
  const fixture = await panel();
  for (const name of ["search", "library", "type"]) {
    const control = fixture.controls[name]; control.focus();
    await fixture.controls.refresh.activate();
    assert.equal(control.isConnected, true);
    assert.equal(control.disabled, false);
    assert.equal(fixture.document.activeElement === control, true, name + " lost keyboard focus");
  }
  await fixture.checkbox(1).userCheck(true);
  fixture.controls["classify-selected"].focus(); fixture.setRows([rows[1]]);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.controls["classify-selected"].disabled, true);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
});

test("selection skips detail rows and expansion survives filtering and refresh without opening another window", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  await fixture.checkbox(2).userCheck(true);
  assert.equal(fixture.parentRow(2).querySelector("input").checked, true);
  assert.equal(fixture.parentRow(1).querySelector("input").checked, false);
  await fixture.controls.locate.activate();
  assert.equal(fixture.calls.locations[0][0], 2);
  assert.equal(fixture.calls.locations[0][1].inLibraryRoot, true);
  await fixture.controls.library.userChange("2");
  assert.equal(fixture.parentRow(1), undefined);
  assert.equal(fixture.detailRow(1), undefined);
  assert.deepEqual(fixture.calls.loads, [1]);
  await fixture.controls.refresh.activate();
  assert.deepEqual(fixture.calls.loads, [1, 1]);
  await fixture.controls.library.userChange("");
  assert.ok(fixture.detailRow(1));
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  await fixture.disclosure(1).activate();
  assert.equal(fixture.detailRow(1), undefined);
  await fixture.disclosure(1).activate();
  assert.deepEqual(fixture.calls.loads, [1, 1], "Reopening a cached detail repeated file reads");
  assert.equal(fixture.calls.managers.length + fixture.calls.roles.length, 0);
});

test("held lazy expansion locks filters and editors, ignores repeated requests and respects a filtered-out parent", async () => {
  const fixture = await panel();
  const held = fixture.holdLoad(1), button = fixture.disclosure(1);
  const pending = button.dispatch("click");
  await held.entered.promise;
  for (const control of fixture.document.querySelectorAll("button,input,select")) assert.equal(control.disabled, true);
  assert.equal(fixture.controls.materials.getAttribute("aria-busy"), "true");
  await button.dispatch("click");
  await fixture.controls["expand-all"].dispatch("click");
  fixture.controls.library.value = "2";
  await fixture.controls.library.dispatch("change");
  assert.deepEqual(fixture.calls.loads, [1]);
  assert.ok(fixture.detailRow(1));
  held.release.resolve();
  await pending;
  assert.equal(fixture.parentRow(1), undefined);
  assert.equal(fixture.controls["classify-selected"].disabled, true);
  await fixture.controls.library.userChange("");
  assert.ok(fixture.detailRow(1));
  assert.equal(fixture.editor(12).value, "SUPPLEMENT");
  assert.deepEqual(fixture.calls.loads, [1]);
});

test("detail load failures stay expanded and can retry without classifying or renaming attachments", async () => {
  const fixture = await panel();
  fixture.failLoad(1);
  fixture.disclosure(1).focus();
  await fixture.disclosure(1).activate();
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  assert.match(fixture.detailRow(1).textContent, /附件读取失败/);
  assert.equal(fixture.editor(12), undefined);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  fixture.allowLoad(1);
  const retry = fixture.detailRow(1).querySelector("button"); retry.focus();
  await retry.activate();
  assert.equal(fixture.editor(12).value, "SUPPLEMENT");
  assert.equal(fixture.document.body.contains(retry), false);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  assert.deepEqual(fixture.calls.loads, [1, 1]);
  assert.equal(fixture.calls.roles.length + fixture.calls.managers.length, 0);
});

test("a focused retry keeps repeated failed reads on retry and falls back only after success", async () => {
  const fixture = await panel();
  fixture.failLoad(1);
  await fixture.disclosure(1).activate();
  const retry = fixture.detailRow(1).querySelector("button"); retry.focus();
  const held = fixture.holdLoad(1), pending = retry.activate();
  await held.entered.promise;
  assert.equal(retry.disabled, true);
  assert.equal(fixture.document.activeElement === retry, false);
  held.release.resolve(); await pending;
  const next = fixture.detailRow(1).querySelector("button");
  assert.equal(retry.isConnected, false);
  assert.equal(next.disabled, false);
  assert.equal(fixture.document.activeElement === next, true);
  await fixture.document.activeElement.activate();
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  assert.match(fixture.controls.status.textContent, /附件读取失败/);
  assert.equal(fixture.document.activeElement === fixture.detailRow(1).querySelector("button"), true);
  assert.deepEqual(fixture.calls.loads, [1, 1, 1]);
  fixture.allowLoad(1);
  await fixture.document.activeElement.activate();
  assert.equal(fixture.editor(12).value, "SUPPLEMENT");
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  assert.deepEqual(fixture.calls.loads, [1, 1, 1, 1]);
});

test("one metadata or file inspection failure does not omit other attachments or claim all files were checked", async () => {
  const fixture = await panel();
  fixture.failMetadata(12); fixture.failFile(13);
  await fixture.disclosure(1).activate();
  assert.ok(fixture.editor(11)); assert.ok(fixture.editor(12)); assert.ok(fixture.editor(13));
  const damaged = fixture.controls.materials.querySelectorAll("tr").find(row => row.dataset.attachmentId === "12");
  assert.match(damaged.querySelector(".conflict").getAttribute("aria-label"), /材料记录读取失败/);
  assert.match(fixture.detailRow(1).textContent, /文件检查失败/);
  assert.ok(fixture.parentRow(1).querySelectorAll(".suppl-file-status").some(warning => /文件检查失败/.test(warning.title)));
  assert.equal(fixture.calls.roles.length, 0);
});

test("saving a role uses the existing app action and refreshes real filenames and types while staying expanded", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.editor(12).focus();
  const held = fixture.holdRole();
  const pending = fixture.editor(12).userChange("CODE");
  await held.entered.promise;
  for (const control of fixture.document.querySelectorAll("button,input,select")) assert.equal(control.disabled, true);
  assert.equal(await fixture.editor(13).userChange("DATA"), false);
  held.release.resolve();
  await pending;
  assert.deepEqual(fixture.calls.roles, [[12, "CODE"]]);
  assert.equal(fixture.editor(12).value, "CODE");
  assert.equal(fixture.editor(12).disabled, false);
  assert.equal(fixture.document.activeElement === fixture.editor(12), true);
  assert.match(fixture.detailRow(1).textContent, /supplement_CODE\.pdf/);
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  assert.deepEqual(fixture.calls.loads, [1, 1]);
  assert.equal(fixture.calls.managers.length, 0);
});

test("a failed role save rereads actual saved state instead of retaining or force-saving the requested value", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.failRole("DATA");
  fixture.editor(12).focus();
  await fixture.editor(12).userChange("CODE");
  assert.equal(fixture.controls.status.textContent, "类型保存失败");
  assert.equal(fixture.controls["selection-count"].textContent, "已选 0 项");
  assert.equal(fixture.editor(12).value, "DATA");
  assert.match(fixture.detailRow(1).textContent, /supplement_DATA\.pdf/);
  assert.deepEqual(fixture.calls.roles, [[12, "CODE"]]);
  assert.equal(fixture.editor(12).disabled, false);
  assert.equal(fixture.document.activeElement === fixture.editor(12), true);
});

test("a summary refresh failure after saving still restores real detail data and allows a later refresh", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.failQuery();
  fixture.editor(12).focus();
  await fixture.editor(12).userChange("CODE");
  assert.equal(fixture.controls.status.textContent, "读取失败");
  assert.equal(fixture.controls["selection-count"].textContent, "已选 0 项");
  assert.equal(fixture.editor(12).value, "CODE");
  assert.equal(fixture.document.activeElement === fixture.editor(12), true);
  assert.ok(fixture.detailRow(1));
  fixture.allowQuery();
  await fixture.controls.refresh.activate();
  assert.equal(fixture.editor(12).value, "CODE");
  assert.equal(fixture.document.activeElement === fixture.editor(12), true);
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
});

test("readonly detail selects stay disabled after refresh and cannot call a write action", async () => {
  const fixture = await panel();
  await fixture.disclosure(2).activate();
  assert.equal(fixture.editor(21).dataset.readonly, "true");
  assert.equal(fixture.editor(21).disabled, true);
  assert.equal(await fixture.editor(21).userChange("DATA"), false);
  fixture.editor(21).value = "DATA";
  await fixture.editor(21).dispatch("change");
  assert.equal(fixture.editor(21).value, "CODE");
  const held = fixture.holdQuery(), pending = fixture.controls.refresh.dispatch("click");
  await held.entered.promise;
  assert.equal(fixture.editor(21).disabled, true);
  held.release.resolve(); await pending;
  assert.equal(fixture.editor(21).disabled, true);
  assert.equal(fixture.editor(22).disabled, true);
  assert.equal(fixture.calls.roles.length, 0);
  assert.deepEqual(fixture.calls.loads, [2, 2]);
});

test("removed parents and refresh failures remain retryable without secondary windows or stale selection", async () => {
  const fixture = await panel();
  await fixture.checkbox(1).userCheck(true);
  fixture.unavailable();
  await fixture.disclosure(1).activate();
  assert.match(fixture.controls.status.textContent, /条目已删除或不可用/);
  fixture.failQuery();
  await fixture.controls.refresh.activate();
  assert.equal(fixture.controls.status.textContent, "读取失败");
  assert.equal(fixture.controls["selection-count"].textContent, "已选 1 项");
  assert.ok(fixture.parentRow(1));
  assert.equal(fixture.controls.refresh.disabled, false);
  assert.equal(fixture.controls.materials.getAttribute("aria-busy"), "false");
  fixture.allowQuery(); fixture.setRows([]);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.controls.materials.children.length, 0);
  assert.equal(fixture.controls.locate.disabled, true);
  assert.equal(fixture.controls["classify-selected"].disabled, true);
  assert.equal(fixture.calls.managers.length, 0);
});

test("v022 uses four columns, saved MAIN and red unknown groups without pending overview badges", async () => {
  const fixture = await panel(), first = fixture.parentRow(1);
  assert.equal(first.children.length, 4);
  const main = first.querySelector('.suppl-material-group[data-role="MAIN"]');
  const unknown = first.querySelector('.suppl-material-group[data-role="UNCLASSIFIED"]');
  assert.ok(main); assert.ok(unknown);
  assert.equal(main.classList.contains("classified"), true);
  assert.equal(unknown.classList.contains("unclassified"), true);
  assert.equal(unknown.classList.contains("classified"), false);
  assert.equal(main.querySelector(".suppl-group-label").textContent, "正文");
  assert.equal(main.querySelector(".suppl-group-count").textContent, "1");
  assert.equal(unknown.querySelector(".suppl-group-label").textContent, "未分类");
  assert.match(main.getAttribute("aria-label"), /已分类/);
  assert.match(unknown.title, /未分类/);
  assert.equal(first.querySelector(".unchecked"), undefined);
  assert.equal(first.querySelector(".check"), undefined);
  assert.equal(fixture.parentRow(2).querySelector('.suppl-material-group[data-role="CODE"]').querySelector(".suppl-group-count").textContent, "2");
  assert.equal(fixture.calls.files.length, 0);
});

test("v022 checkboxes multi-select, header mixed state and visible selection pruning", async () => {
  const fixture = await panel();
  assert.ok(fixture.checkbox(1)); assert.equal(fixture.checkbox(1).type, "checkbox");
  await fixture.checkbox(1).activate();
  assert.equal(fixture.controls["select-all"].indeterminate, true);
  assert.equal(fixture.controls.locate.disabled, false);
  await fixture.checkbox(2).activate();
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, true);
  assert.equal(fixture.controls["select-all"].indeterminate, true);
  await fixture.checkbox(3).activate();
  assert.equal(fixture.controls["select-all"].checked, true);
  assert.equal(fixture.controls["select-all"].indeterminate, false);
  assert.equal(fixture.controls.locate.disabled, true);
  assert.match(fixture.controls["selection-count"].textContent, /已选 3 项/);
  await fixture.controls["select-all"].activate();
  assert.equal(fixture.checkbox(1).checked, false); assert.equal(fixture.checkbox(2).checked, false);
  assert.equal(fixture.checkbox(3).checked, false);
  fixture.controls.search.focus();
  await fixture.parentRow(1).dispatch("click");
  await fixture.parentRow(2).dispatch("click", { ctrlKey: true });
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, true);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
  await fixture.controls.library.userChange("1");
  assert.equal(fixture.parentRow(2), undefined);
  assert.equal(fixture.controls["select-all"].checked, true);
  assert.match(fixture.controls["selection-count"].textContent, /已选 1 项/);
  fixture.setRows([]);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.controls["select-all"].disabled, true);
  assert.equal(fixture.controls["select-all"].indeterminate, false);
  assert.equal(fixture.controls["classify-selected"].disabled, true);
  assert.match(fixture.controls["selection-count"].textContent, /已选 0 项/);
});

test("v022 row shift ranges and meta toggles use the visible order without moving focus", async () => {
  const third = { ...rows[2], title: "Third code", materialTypes: ["CODE"],
    materialGroups: [{ role: "CODE", count: 1, conflictCount: 0 }] };
  const fixture = await panel([rows[0], rows[1], third]);
  fixture.controls.search.focus();
  await fixture.parentRow(1).dispatch("click");
  await fixture.parentRow(3).dispatch("click", { shiftKey: true });
  assert.deepEqual([1, 2, 3].map(id => fixture.checkbox(id).checked), [true, true, true]);
  await fixture.parentRow(2).dispatch("click", { metaKey: true });
  assert.deepEqual([1, 2, 3].map(id => fixture.checkbox(id).checked), [true, false, true]);
  await fixture.parentRow(3).dispatch("click");
  assert.deepEqual([1, 2, 3].map(id => fixture.checkbox(id).checked), [false, false, true]);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
});

test("v022 the focused header checkbox survives a busy refresh with its selection and mixed state intact", async () => {
  const fixture = await panel(), header = fixture.controls["select-all"];
  header.focus(); await header.activate();
  await fixture.checkbox(2).userCheck(false);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.document.activeElement === header, true);
  assert.equal(header.checked, false); assert.equal(header.indeterminate, true);
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, false);
});

test("v022 expand-all scopes to visible parents, preserves selection and reuses cached details", async () => {
  const fixture = await panel(), button = fixture.controls["expand-all"];
  await fixture.controls.library.userChange("1");
  button.focus(); await button.activate();
  assert.ok(fixture.detailRow(1)); assert.equal(fixture.detailRow(2), undefined);
  assert.equal(fixture.detailRow(1).children[0].colSpan, 4);
  assert.equal(fixture.checkbox(1).checked, false);
  assert.match(button.textContent, /折叠全部/);
  assert.equal(fixture.document.activeElement === button, true);
  await button.activate();
  assert.equal(fixture.detailRow(1), undefined);
  await button.activate();
  assert.deepEqual(fixture.calls.loads, [1]);
  await fixture.controls.library.userChange("");
  await button.activate();
  assert.ok(fixture.detailRow(1)); assert.ok(fixture.detailRow(2));
  assert.deepEqual(fixture.calls.loads, [1, 2, 3]);
  assert.equal(fixture.editor(21).disabled, true);
  assert.equal(fixture.calls.classifications.length, 0);
});

test("v022 classify-selected uses the existing parent action, skips readonly and leaves stored roles intact", async () => {
  const fixture = await panel(), classify = fixture.controls["classify-selected"];
  assert.equal(await classify.activate(), false);
  await fixture.controls["select-all"].activate();
  const previous = JSON.stringify(fixture.attachments.get(1).slice(0, 2).map(item => [item.record, item.attachmentFilename]));
  classify.focus(); await classify.activate();
  assert.deepEqual(fixture.calls.classifications, [[1, true], [3, true]]);
  assert.equal(JSON.stringify(fixture.attachments.get(1).slice(0, 2).map(item => [item.record, item.attachmentFilename])), previous);
  assert.equal(fixture.attachments.get(1)[2].record.role, "DATA");
  assert.equal(fixture.calls.roles.length, 0);
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, true);
  assert.ok(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="DATA"].classified'));
  assert.equal(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="UNCLASSIFIED"]'), undefined);
  assert.match(fixture.controls.status.textContent, /已处理 2 项；未分类 0 个附件；跳过 1 项；失败 0 项/);
  assert.equal(fixture.document.activeElement === classify, true);
});

test("v022 batch classification continues after failure and reports ambiguous attachments without claiming full success", async () => {
  const fixture = await panel(), button = fixture.controls["classify-selected"];
  fixture.parents.get(2).editable = true;
  fixture.attachments.get(2).forEach(item => { item.editable = true; });
  await fixture.controls["select-all"].activate();
  fixture.failClassify(1); button.focus(); await button.activate();
  assert.deepEqual(fixture.calls.classifications, [[1, true], [2, true], [3, true]]);
  assert.equal(fixture.checkbox(1).checked, true);
  assert.equal(fixture.checkbox(2).checked, true);
  assert.match(fixture.controls.status.textContent, /已处理 2 项；未分类 1 个附件；跳过 0 项；失败 1 项/);
  assert.match(fixture.controls.status.textContent, /条目 1 识别失败/);
  assert.equal(fixture.document.activeElement === button, true);
  fixture.allowClassify(1);
  const unknown = fixture.attachments.get(1)[2]; unknown.hint = null; unknown.attachmentFilename = "ambiguous.bin";
  await button.activate();
  assert.equal(unknown.record, null);
  assert.match(fixture.controls.status.textContent, /已处理 3 项；未分类 1 个附件；跳过 0 项；失败 0 项/);
  assert.ok(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="UNCLASSIFIED"].unclassified'));
  assert.doesNotMatch(fixture.controls.status.textContent, /全部识别成功|全部成功/);
});

test("v022 a hidden failed item clears only its type filter and keeps the failed selection", async () => {
  const second = { ...rows[1], materialTypes: ["CODE", "UNCLASSIFIED"], unclassifiedCount: 1, conflicts: [],
    materialGroups: [{ role: "CODE", count: 1, conflictCount: 0 }, { role: null, count: 1, conflictCount: 0 }] };
  const fixture = await panel([rows[0], second]);
  fixture.attachments.get(2)[1].record = null;
  await fixture.controls.type.userChange("UNCLASSIFIED");
  await fixture.checkbox(1).userCheck(true);
  fixture.failClassify(1, "DATA");
  fixture.controls["classify-selected"].focus(); await fixture.controls["classify-selected"].activate();
  assert.equal(fixture.controls.type.value, "");
  assert.equal(fixture.controls.library.value, ""); assert.equal(fixture.controls.search.value, "");
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, false);
  assert.deepEqual(fixture.calls.classifications, [[1, true]]);
  assert.ok(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="DATA"].classified'));
  assert.match(fixture.controls.status.textContent, /为保留失败项已清除类型筛选/);
  assert.match(fixture.controls.status.textContent, /失败 1 项/);
});

test("hide MAIN-only does not clear type filters or replace a hidden batch failure status", async () => {
  const scope = { kind: "items", parentIDs: [3] };
  const fixture = await panel([rows[2]], scope, "zh-CN", { autoExpandThreshold: 0, hideMainOnly: false });
  await fixture.controls.type.userChange("MAIN");
  await fixture.checkbox(3).userCheck(true);
  fixture.failClassify(3);
  const held = fixture.holdClassify(3);
  const classification = fixture.controls["classify-selected"].activate();
  await held.entered.promise;
  fixture.Zotero.Prefs.set("extensions.zotero-suppl.hideMainOnly", true, true);
  held.release.resolve();
  await classification;
  assert.equal(fixture.controls.type.value, "MAIN", "A failure hidden by the parent-level preference does not clear the type selection");
  assert.equal(fixture.controls["hide-main-only"].checked, true);
  assert.ok(fixture.parentRow(3), "A failed parent stays visible until its classification succeeds");
  assert.match(fixture.controls.status.textContent, /失败 1 项/);
  assert.match(fixture.controls["selection-count"].textContent, /1 项/);
});

test("partial attachment extraction failures are visible in the manager instead of reporting success", async () => {
  const messages = ["Paper.pdf", "Extra.pdf", "Third.pdf"].map(name => `${name}: PDF extraction unavailable`);
  for (let mask = 0; mask < 8; mask++) {
    const fixture = await panel(), { status, "classify-selected": classify } = fixture.controls;
    const manage = fixture.app.manageParent.bind(fixture.app);
    const failures = messages.filter((_, i) => mask & (1 << i));
    fixture.app.manageParent = async (...args) => {
      await manage(...args);
      return { failures };
    };
    await fixture.checkbox(1).userCheck(true);
    await classify.activate();
    assert.ok(status.textContent.includes(mask ? "已处理 0 项" : "已处理 1 项"), status.textContent);
    assert.ok(status.textContent.includes(mask ? "失败 1 项" : "失败 0 项"), status.textContent);
    for (const message of messages) assert.equal(status.textContent.includes(message), failures.includes(message), message);
    assert.ok(fixture.checkbox(1).checked && !classify.disabled);
    fixture.app.manageParent = manage;
    await classify.activate();
    assert.match(status.textContent, /已处理 1 项.*失败 0 项/);
    assert.doesNotMatch(status.textContent, /PDF extraction unavailable/);
  }
});

test("a failed single-unknown to MAIN classification stays actionable until retry succeeds", async () => {
  const unknown = { ...rows[0], materialCount: 1, materialTypes: ["UNCLASSIFIED"], unclassifiedCount: 1,
    materialGroups: [{ role: null, count: 1, conflictCount: 0 }], conflicts: [] };
  const scope = { kind: "items", parentIDs: [1] };
  const fixture = await panel([unknown], scope, "zh-CN", { autoExpandThreshold: 0, hideMainOnly: true });
  fixture.attachments.set(1, [fixture.attachments.get(1)[2]]);
  fixture.attachments.get(1)[0].hint = "MAIN";
  await fixture.controls.type.userChange("UNCLASSIFIED");
  await fixture.checkbox(1).userCheck(true);
  fixture.failClassify(1, "MAIN");
  await fixture.controls["classify-selected"].activate();
  assert.equal(fixture.controls.type.value, "", "The existing type recovery clears a filter that now excludes the failed parent");
  assert.ok(fixture.parentRow(1), "The temporary failed-parent exception keeps the MAIN-only failure visible");
  assert.match(fixture.controls["selection-count"].textContent, /1 项/);
  assert.match(fixture.controls.status.textContent, /失败 1 项/);

  fixture.allowClassify(1);
  await fixture.controls["classify-selected"].activate();
  assert.equal(fixture.parentRow(1), undefined, "After success the temporary exception is removed and MAIN-only is hidden");
  assert.match(fixture.controls["selection-count"].textContent, /0 项/);
});

test("v022 failures removed from the candidate list explain why selection cannot be retained", async () => {
  const first = { ...rows[0], materialCount: 1, materialTypes: ["UNCLASSIFIED"],
    materialGroups: [{ role: null, count: 1, conflictCount: 0 }] };
  const fixture = await panel([first]);
  fixture.attachments.set(1, [fixture.attachments.get(1)[2]]);
  await fixture.checkbox(1).userCheck(true);
  fixture.failClassify(1);
  const held = fixture.holdClassify(1), button = fixture.controls["classify-selected"];
  button.focus(); const pending = button.activate();
  await held.entered.promise; fixture.setRows([]); held.release.resolve(); await pending;
  assert.equal(fixture.parentRow(1), undefined);
  assert.match(fixture.controls.status.textContent, /失败项已从材料列表消失，无法保持选中：Fluid Injection/);
  assert.match(fixture.controls["selection-count"].textContent, /已选 0 项/);
  assert.equal(fixture.document.activeElement === fixture.controls.search, true);
});

test("v022 held classification snapshots its selected parents and keeps readonly editors disabled", async () => {
  const third = { ...rows[2], title: "Third code", materialTypes: ["CODE"],
    materialGroups: [{ role: "CODE", count: 1, conflictCount: 0 }] };
  const fixture = await panel([rows[0], rows[1], third]);
  fixture.attachments.set(3, [fixture.newAttachment(31, 3, "third.js", "CODE")]);
  await fixture.controls["expand-all"].activate();
  await fixture.checkbox(1).userCheck(true); await fixture.checkbox(2).userCheck(true);
  const held = fixture.holdClassify(1), button = fixture.controls["classify-selected"];
  button.focus(); const pending = button.activate(); await held.entered.promise;
  for (const control of fixture.document.querySelectorAll("button,input,select")) assert.equal(control.disabled, true);
  assert.equal(await fixture.checkbox(3).userCheck(true), false);
  fixture.checkbox(3).checked = true; await fixture.checkbox(3).dispatch("change");
  await fixture.parentRow(3).dispatch("click", { ctrlKey: true });
  held.release.resolve(); await pending;
  assert.deepEqual(fixture.calls.classifications, [[1, true]]);
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, true);
  assert.equal(fixture.checkbox(3).checked, false);
  assert.equal(fixture.controls["select-all"].indeterminate, true);
  assert.equal(fixture.editor(21).disabled, true);
  assert.equal(fixture.document.activeElement === button, true);
});

test("v022 a batch summary read failure rereads expanded real metadata and remains refreshable", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate(); await fixture.checkbox(1).userCheck(true);
  fixture.failQuery();
  fixture.controls["classify-selected"].focus(); await fixture.controls["classify-selected"].activate();
  assert.equal(fixture.editor(13).value, "DATA");
  assert.match(fixture.controls.status.textContent, /未分类状态未能刷新/);
  assert.match(fixture.controls.status.textContent, /刷新失败：读取失败/);
  assert.equal(fixture.checkbox(1).checked, true);
  assert.equal(fixture.document.activeElement === fixture.controls["classify-selected"], true);
  fixture.allowQuery(); await fixture.controls.refresh.activate();
  assert.ok(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="DATA"].classified'));
});

test("v022 expand-all continues after one failed parent and cached retry stays per parent", async () => {
  const fixture = await panel(), button = fixture.controls["expand-all"];
  fixture.failLoad(1); button.focus(); await button.activate();
  assert.match(fixture.detailRow(1).textContent, /附件读取失败/);
  assert.equal(fixture.editor(21).value, "CODE");
  assert.deepEqual(fixture.calls.loads, [1, 2, 3]);
  assert.equal(fixture.document.activeElement === button, true);
  assert.equal(fixture.calls.classifications.length, 0);
  await button.activate(); fixture.allowLoad(1); await button.activate();
  assert.equal(fixture.editor(12).value, "SUPPLEMENT");
  assert.deepEqual(fixture.calls.loads, [1, 2, 3, 1]);
});

test("scope: global rows include MAIN by default and keep unknown files when hiding MAIN", async () => {
  const unknown = { ...rows[0], materialCount: 1, materialTypes: ["UNCLASSIFIED"],
    materialGroups: [{ role: null, count: 1, conflictCount: 0 }] };
  const csv = { ...unknown, parentID: 2, title: "Single CSV", libraryID: 2, libraryName: "课题组" };
  const fixture = await panel([unknown, csv, rows[2], emptyRow]);
  assert.ok(fixture.parentRow(1)); assert.ok(fixture.parentRow(2));
  assert.ok(fixture.parentRow(3)); assert.equal(fixture.parentRow(4), undefined);
  await fixture.controls["hide-main-only"].userCheck(true);
  assert.ok(fixture.parentRow(1)); assert.ok(fixture.parentRow(2));
  assert.equal(fixture.parentRow(3), undefined);
  await fixture.controls["hide-main-only"].userCheck(false);
  assert.ok(fixture.parentRow(3)); assert.equal(fixture.calls.queries, 1);
  assert.equal(fixture.controls["scope-title"].textContent, "全局材料");
  assert.equal(fixture.controls["scope-label"].textContent, "展开条目即可调整附件类型。");
  assert.equal(fixture.calls.scopes[0], null);
  assert.equal(fixture.checkbox(1).checked, false);
  assert.equal(fixture.calls.files.length + fixture.calls.classifications.length, 0);
});

test("scope: items preselect MAIN and empty parents once and keep the original query scope through refresh", async () => {
  const scope = Object.freeze({ kind: "items", parentIDs: Object.freeze([3, 4]), label: "所选 2 个条目" });
  const fixture = await panel([...rows, emptyRow], scope);
  assert.equal(fixture.parentRow(1) === undefined, true); assert.equal(fixture.parentRow(2) === undefined, true);
  assert.ok(fixture.parentRow(3).querySelector('.suppl-material-group[data-role="MAIN"].classified'));
  assert.match(fixture.parentRow(4).textContent, /无附件/);
  assert.equal(fixture.checkbox(3).checked, true); assert.equal(fixture.checkbox(4).checked, true);
  assert.equal(fixture.controls["select-all"].checked, true);
  assert.equal(fixture.controls["scope-title"].textContent, "附件管理");
  assert.equal(fixture.controls["scope-label"].textContent, scope.label);
  assert.match(fixture.document.title, /附件管理/);
  assert.equal(fixture.calls.classifications.length, 0);
  const header = fixture.controls["select-all"]; header.focus(); await header.activate();
  fixture.window.arguments[1] = { kind: "library", libraryID: 1, label: "其它资料库" };
  await fixture.controls.refresh.activate();
  assert.equal(fixture.checkbox(3).checked, false); assert.equal(fixture.checkbox(4).checked, false);
  assert.equal(fixture.document.activeElement === header, true);
  assert.equal(fixture.controls["scope-label"].textContent, scope.label);
  assert.equal(fixture.calls.scopes.every(value => value === scope), true);
  await header.activate(); await fixture.controls["classify-selected"].activate();
  assert.deepEqual(fixture.calls.classifications, [[3, true], [4, true]]);
  assert.ok(fixture.parentRow(3)); assert.ok(fixture.parentRow(4));
  assert.equal(fixture.calls.scopes.every(value => value === scope), true);
});

test("scope: library contexts preselect their own rows and never broaden classification or refresh to another library", async () => {
  const scope = { kind: "library", libraryID: 1, label: "资料库：我的文库" };
  const fixture = await panel([...rows, emptyRow], scope);
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(4).checked, true);
  assert.equal(fixture.parentRow(2) === undefined, true); assert.equal(fixture.parentRow(3) === undefined, true);
  assert.equal(fixture.controls["scope-label"].textContent, scope.label);
  assert.equal(fixture.calls.classifications.length, 0);
  await fixture.controls["classify-selected"].activate();
  assert.deepEqual(fixture.calls.classifications, [[1, true], [4, true]]);
  await fixture.controls.refresh.activate();
  assert.equal(fixture.calls.scopes.every(value => value === scope), true);
  assert.equal(fixture.parentRow(2) === undefined, true); assert.equal(fixture.parentRow(3) === undefined, true);
});

test("scope: collection contexts preserve their recursive query and user selection reductions", async () => {
  const scope = { kind: "collection", collectionID: 42, libraryID: 2, recursive: true, label: "目录：目标目录" };
  const fixture = await panel(rows.map(row => ({ ...row, collectionID: 42 })), scope);
  assert.equal(fixture.parentRow(1) === undefined, true);
  assert.equal(fixture.checkbox(2).checked, true); assert.equal(fixture.checkbox(3).checked, true);
  assert.equal(fixture.calls.classifications.length, 0);
  await fixture.checkbox(2).userCheck(false);
  fixture.controls["classify-selected"].focus(); await fixture.controls["classify-selected"].activate();
  assert.deepEqual(fixture.calls.classifications, [[3, true]]);
  assert.equal(fixture.checkbox(2).checked, false);
  assert.equal(fixture.calls.scopes.every(value => value === scope && value.recursive), true);
  assert.equal(fixture.controls["scope-label"].textContent, scope.label);
});

test("scope: a newly identified single MAIN stays visible until the global filter is enabled", async () => {
  const first = { ...rows[0], materialCount: 1, materialTypes: ["UNCLASSIFIED"],
    materialGroups: [{ role: null, count: 1, conflictCount: 0 }] };
  const fixture = await panel([first]);
  const item = fixture.newAttachment(14, 1, "single.pdf", null); item.hint = "MAIN";
  fixture.attachments.set(1, [item]);
  assert.ok(fixture.parentRow(1));
  await fixture.controls["select-all"].activate(); await fixture.controls["classify-selected"].activate();
  assert.deepEqual(fixture.calls.classifications, [[1, true]]);
  assert.equal(item.record.role, "MAIN");
  assert.ok(fixture.parentRow(1));
  await fixture.controls["hide-main-only"].userCheck(true);
  assert.equal(fixture.parentRow(1), undefined);
  assert.equal(fixture.calls.scopes.every(value => value === null), true);
});

test("scope: failed type-filter recovery queries and reselects only parents in the captured items scope", async () => {
  const second = { ...rows[1], materialTypes: ["CODE", "UNCLASSIFIED"], unclassifiedCount: 1, conflicts: [],
    materialGroups: [{ role: "CODE", count: 1, conflictCount: 0 }, { role: null, count: 1, conflictCount: 0 }] };
  const scope = { kind: "items", parentIDs: [1, 2], label: "所选 2 个条目" };
  const fixture = await panel([rows[0], second, rows[2], emptyRow], scope);
  await fixture.checkbox(2).userCheck(false);
  await fixture.controls.type.userChange("UNCLASSIFIED");
  fixture.failClassify(1, "DATA"); await fixture.controls["classify-selected"].activate();
  assert.equal(fixture.controls.type.value, "");
  assert.equal(fixture.checkbox(1).checked, true); assert.equal(fixture.checkbox(2).checked, false);
  assert.equal(fixture.parentRow(3) === undefined, true); assert.equal(fixture.parentRow(4) === undefined, true);
  assert.deepEqual(fixture.calls.classifications, [[1, true]]);
  assert.equal(fixture.calls.scopes.every(value => value === scope), true);
  assert.match(fixture.controls.status.textContent, /为保留失败项已清除类型筛选/);
});

test("manual type edits refresh only their parent without re-reading other expanded attachments", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate(); await fixture.disclosure(2).activate();
  const loads = fixture.calls.loads.length, files = fixture.calls.files.length;
  await fixture.editor(12).userChange("CODE");
  assert.deepEqual(fixture.calls.loads.slice(loads), [1]);
  assert.deepEqual(fixture.calls.files.slice(files), [11, 12, 13]);
  assert.equal(fixture.calls.scopes.at(-1).kind, "items");
  assert.deepEqual([...fixture.calls.scopes.at(-1).parentIDs], [1]);
  assert.equal(fixture.editor(12).value, "CODE");
  assert.ok(fixture.detailRow(2));
});

test("the Unclassified type option clears an attachment and keeps the editor usable", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.editor(12).focus();
  await fixture.editor(12).userChange("");
  assert.deepEqual(fixture.calls.roles, [[12, ""]]);
  assert.equal(fixture.editor(12).value, "");
  assert.equal(fixture.editor(12).disabled, false);
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  assert.equal(fixture.attachments.get(1)[1].record, null);
  assert.ok(fixture.parentRow(1).querySelector('.suppl-material-group[data-role="UNCLASSIFIED"]'));
});

test("language: library switches labels without losing scope, filters, selection, expansion, draft or focus", async () => {
  const scope = { kind: "items", parentIDs: [1, 2], label: "所选 2 个条目" };
  const fixture = await panel(rows, scope);
  await fixture.disclosure(1).activate();
  await fixture.controls.library.userChange("1");
  await fixture.controls.search.userChange("Fluid", "input");
  fixture.editor(13).value = "DATA"; fixture.editor(13).focus();
  const queries = fixture.calls.queries, files = fixture.calls.files.length;
  await fixture.setLocale("en-US");
  assert.equal(fixture.controls["scope-title"].textContent, "Attachment manager");
  assert.equal(fixture.controls["scope-label"].textContent, "Selected items: 2");
  assert.equal(fixture.controls.locate.textContent, fixture.app.t("定位"));
  assert.equal(fixture.controls.search.getAttribute("placeholder"), fixture.app.t("检索标题或作者"));
  assert.equal(fixture.controls.search.value, "Fluid"); assert.equal(fixture.controls.library.value, "1");
  assert.equal(fixture.checkbox(1).checked, true);
  assert.equal(fixture.disclosure(1).getAttribute("aria-expanded"), "true");
  assert.equal(fixture.editor(13).value, "DATA");
  assert.equal(fixture.document.activeElement === fixture.editor(13), true);
  assert.equal(fixture.calls.queries, queries); assert.equal(fixture.calls.files.length, files);
  assert.equal(fixture.calls.roles.length + fixture.calls.classifications.length, 0);
  await fixture.setLocale("zh-CN");
  assert.equal(fixture.controls["scope-title"].textContent, "附件管理");
  assert.equal(fixture.editor(13).value, "DATA");
  assert.equal(fixture.document.activeElement === fixture.editor(13), true);
});

test("language: a held library save defers redraw and keeps another unsubmitted type value", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  fixture.editor(13).value = "DATA"; fixture.editor(12).focus();
  const held = fixture.holdRole(), pending = fixture.editor(12).userChange("CODE");
  await held.entered.promise; await fixture.setLocale("en-US");
  assert.equal(fixture.controls["scope-title"].textContent, "全局材料");
  for (const control of fixture.document.querySelectorAll("button,input,select")) assert.equal(control.disabled, true);
  held.release.resolve(); await pending;
  assert.equal(fixture.controls["scope-title"].textContent, "All materials");
  assert.equal(fixture.editor(12).value, "CODE"); assert.equal(fixture.editor(13).value, "DATA");
  assert.equal(fixture.document.activeElement === fixture.editor(12), true);
  assert.deepEqual(fixture.calls.roles, [[12, "CODE"]]);
  assert.equal(fixture.calls.queries, 2);
});

test("language: closed library windows let a started save finish without refreshing or changing UI", async () => {
  const fixture = await panel();
  await fixture.disclosure(1).activate();
  const held = fixture.holdRole(), pending = fixture.editor(12).userChange("CODE");
  await held.entered.promise;
  const status = fixture.controls.status.textContent, queries = fixture.calls.queries;
  fixture.window.closed = true; await fixture.setLocale("en-US");
  fixture.document.querySelectorAll = () => assert.fail("Closed window UI was accessed");
  held.release.resolve(); await pending;
  assert.equal(fixture.attachments.get(1)[1].record.role, "CODE");
  assert.equal(fixture.calls.queries, queries);
  assert.equal(fixture.controls.status.textContent, status);
});

test("language: pure badges accept an English translator while their default remains Chinese", () => {
  const translator = (message, args) => L10n.t(message, args, "en-US");
  const state = { ...rows[0], unclassifiedCount: 2, missingCount: 1, missingUnchecked: false };
  assert.equal(stateFor(state, translator), "Attachments to identify: 2; Missing files: 1");
  assert.match(stateFor(state), /待识别 2 个附件/);
  assert.deepEqual(stateBadges(state, translator).map(badge => badge.name), ["unclassified", "missing"]);
  assert.doesNotMatch(stateBadges(state, translator)[0].label, /待识别/);
});

test("unified: the default small scope opens attachments once without changing selection or starting write actions", async () => {
  const fixture = await panel(rows, undefined, "zh-CN", {});
  assert.deepEqual(fixture.calls.loads, [1, 2, 3]);
  assert.ok(fixture.detailRow(1)); assert.ok(fixture.detailRow(2));
  assert.equal(fixture.checkbox(1).checked, false);
  assert.equal(fixture.calls.roles.length + fixture.calls.classifications.length + fixture.calls.current.length + fixture.calls.exports.length, 0);
  await fixture.disclosure(1).activate();
  await fixture.controls.type.userChange("CODE");
  await fixture.controls.type.userChange("");
  await fixture.controls.refresh.activate();
  await fixture.setLocale("en-US");
  assert.equal(fixture.detailRow(1), undefined, "A later redraw reopened the user's collapsed parent");
  assert.ok(fixture.detailRow(2));
});

test("unified: auto expansion obeys zero, the inclusive custom threshold and large scope lazy reads", async () => {
  for (const threshold of [0, 1, 2, 3]) {
    const fixture = await panel(rows, undefined, "zh-CN", { autoExpandThreshold: threshold });
    assert.deepEqual(fixture.calls.loads, threshold === 3 ? [1, 2, 3] : []);
    if (threshold === 1) {
      await fixture.controls.type.userChange("CODE");
      assert.equal(fixture.detailRow(2), undefined, "Filtering down to one parent retriggered auto expansion");
    }
  }
  const many = Array.from({ length: 6 }, (_, index) => ({ ...rows[0], parentID: index + 1 }));
  const fixture = await panel(many, undefined, "zh-CN", {});
  assert.equal(fixture.calls.loads.length + fixture.calls.files.length, 0);
  const failed = await panel(rows, undefined, "zh-CN", { autoExpandThreshold: 5, initialQueryError: true });
  assert.equal(failed.calls.loads.length, 0);
  failed.allowQuery(); await failed.controls.refresh.activate();
  assert.deepEqual(failed.calls.loads, [1, 2, 3], "An unsuccessful initial read consumed the automatic expansion");
});

test("ordinary files show their distinct endings, localized actions and help without version or success noise", async () => {
  const fixture = await panel();
  const filename = "Methods_" + "分析".repeat(65) + "_SUPPLEMENT.pdf";
  fixture.attachments.get(1)[1].attachmentFilename = filename;
  await fixture.disclosure(1).activate();
  const detail = () => fixture.detailRow(1);
  assert.equal(detail().querySelector(".suppl-version"), undefined);
  assert.doesNotMatch(detail().textContent, /当前|历史|v\d/);
  assert.deepEqual(detail().querySelectorAll("th").map(node => node.textContent), ["附件", "材料类型", "操作"]);
  assert.equal(detail().querySelector(".suppl-chip.check"), undefined);
  const file = detail().querySelectorAll(".suppl-filename")[1];
  assert.equal(file.textContent, filename);
  assert.ok(file.dataset.tip.includes(filename));
  assert.equal(file.querySelector(".suppl-ending").textContent, "_SUPPLEMENT.pdf");
  assert.equal(fixture.action(12, "read").textContent, "单独阅读");
  assert.match(fixture.action(12, "read").dataset.tip, /新窗口/);
  assert.ok(fixture.action(12, "read").getAttribute("aria-label").includes(filename));
  assert.match(fixture.editor(12).dataset.tip, /保存/);
  await fixture.setLocale("en-US");
  assert.equal(fixture.action(12, "read").textContent, "Read separately");
  assert.match(fixture.action(12, "read").dataset.tip, /new window/);
  assert.match(fixture.controls.locate.dataset.tip, /one item/);
  assert.equal(fixture.action(13, "read"), undefined);
});

test("unified: expanded attachments keep version history and standalone reading without material update controls", async () => {
  const fixture = await panel();
  const current = fixture.attachments.get(1)[1], history = fixture.newAttachment(14, 1, "history.pdf", "SUPPLEMENT", false);
  history.record.materialId = current.record.materialId; fixture.attachments.get(1).push(history);
  await fixture.disclosure(1).activate();
  const headers = fixture.detailRow(1).querySelectorAll("th").map(node => node.textContent);
  assert.deepEqual(headers, ["附件", "材料类型", "操作"]);
  assert.equal(fixture.detailRow(1).querySelectorAll(".suppl-version").length, 2);
  for (const row of fixture.detailRow(1).querySelectorAll("tr").filter(row => row.dataset.attachmentId)) {
    assert.equal(row.children.length, headers.length);
    assert.equal(row.querySelector("input"), undefined);
    assert.equal(fixture.action(row.dataset.attachmentId, "save"), undefined);
  }
  assert.match(fixture.detailRow(1).textContent, /当前.*v2/);
  assert.match(fixture.detailRow(1).textContent, /历史.*v1/);
  assert.equal(fixture.action(history.id, "current"), undefined, "An older version could be promoted over the latest version");
  await fixture.action(history.id, "read").activate();
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.calls.readers[0])), [history.id, null, { openInWindow: true, allowDuplicate: true, supplSingle: true }]);
  assert.equal(fixture.calls.managers.length, 0);
});

test("unified: type drafts survive language changes, refresh, collapse and a sibling's save failure", async () => {
  const fixture = await panel(); await fixture.disclosure(1).activate();
  fixture.editor(12).value = ""; fixture.editor(13).value = "DATA"; fixture.editor(12).focus();
  const drafts = () => [fixture.editor(12).value, fixture.editor(13).value];
  const reads = fixture.calls.queries;
  await fixture.setLocale("en-US");
  assert.deepEqual(drafts(), ["", "DATA"]);
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  assert.equal(fixture.calls.queries, reads);
  await fixture.controls.refresh.activate();
  assert.deepEqual(drafts(), ["", "DATA"]);
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  await fixture.disclosure(1).activate();
  assert.equal(fixture.document.activeElement, fixture.disclosure(1));
  await fixture.disclosure(1).activate();
  assert.deepEqual(drafts(), ["", "DATA"]);
  assert.equal(fixture.calls.roles.length, 0);
  fixture.editor(12).focus();
  await fixture.editor(12).userChange("");
  assert.equal(fixture.attachments.get(1)[1].record, null);
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  fixture.failRole("OTHER");
  await fixture.editor(12).userChange("CODE");
  assert.match(fixture.controls.status.textContent, /类型保存失败/);
  assert.deepEqual(drafts(), ["OTHER", "DATA"]);
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  assert.deepEqual(fixture.calls.roles, [[12, ""], [12, "CODE"]]);
});

test("unified: export captures the selected parents, locks selection and includes readonly items", async () => {
  const scope = { kind: "items", parentIDs: [1, 2], label: "所选 2 个条目" };
  const fixture = await panel(rows, scope);
  await fixture.checkbox(2).userCheck(false);
  const button = fixture.controls["export-selected"];
  assert.equal(button.disabled, false);
  button.focus();
  const held = fixture.holdExport(), pending = button.activate();
  await held.entered.promise;
  for (const control of fixture.document.querySelectorAll("button,input,select")) assert.equal(control.disabled, true);
  fixture.checkbox(2).checked = true; await fixture.checkbox(2).dispatch("change");
  await button.dispatch("click");
  held.release.resolve(); await pending;
  assert.equal(fixture.checkbox(2).checked, false);
  assert.equal(fixture.document.activeElement, button);
  assert.deepEqual(fixture.calls.exports, [[1]]);
  assert.equal(fixture.calls.scopes.every(value => value === scope), true);
  await fixture.checkbox(1).userCheck(false); await fixture.checkbox(2).userCheck(true);
  fixture.setExportResult({ directory: "C:/export", copied: [], missing: [{ itemKey: "B" }], errors: [] });
  await button.activate();
  assert.deepEqual(fixture.calls.exports, [[1], [2]]);
  assert.match(fixture.controls.status.textContent, /已导出 0 个附件；缺失 1，失败 0。目录：C:\/export/);
  await fixture.checkbox(2).userCheck(false);
  assert.equal(button.disabled, true);
  assert.equal(await button.activate(), false);
  assert.deepEqual(fixture.calls.exports, [[1], [2]]);
});

test("unified: readonly type and version controls stay disabled across held exports and language changes", async () => {
  const fixture = await panel();
  fixture.attachments.get(2)[0].record.current = false;
  await fixture.disclosure(2).activate(); await fixture.checkbox(2).userCheck(true);
  assert.equal(fixture.editor(21).disabled, true); assert.equal(fixture.action(21, "current").disabled, true);
  const held = fixture.holdExport(), pending = fixture.controls["export-selected"].activate();
  await held.entered.promise; await fixture.setLocale("en-US");
  held.release.resolve(); await pending;
  assert.deepEqual(fixture.calls.exports, [[2]]);
  assert.equal(fixture.controls["export-selected"].textContent, "Export selected attachments");
  assert.equal(fixture.editor(21).disabled, true);
  assert.equal(fixture.action(21, "current").disabled, true);
  assert.equal(await fixture.editor(21).userChange("DATA"), false);
  fixture.editor(21).value = "DATA";
  await fixture.editor(21).dispatch("change"); await fixture.action(21, "current").dispatch("click");
  assert.equal(fixture.editor(21).value, "CODE");
  assert.equal(fixture.calls.roles.length + fixture.calls.current.length, 0);
});

test("unified: expansion checks local files and refresh clears missing warnings when a file returns", async () => {
  const fixture = await panel([{ ...rows[1], missingCount: undefined, missingUnchecked: true }]);
  const warnings = () => fixture.parentRow(2).querySelectorAll(".suppl-file-status").map(node => node.title);
  assert.deepEqual(fixture.calls.files, []);
  assert.ok(!warnings().includes("缺失 1 个文件"));
  await fixture.disclosure(2).activate();
  assert.deepEqual(fixture.calls.files, [21, 22]);
  assert.equal(fixture.detailRow(2).querySelector(".missing").getAttribute("aria-label"), "缺失 1 个文件");
  assert.ok(warnings().includes("缺失 1 个文件"));
  fixture.attachments.get(2)[0].missing = false;
  await fixture.controls.refresh.activate();
  assert.deepEqual(fixture.calls.files, [21, 22, 21, 22]);
  assert.equal(fixture.detailRow(2).querySelector(".missing"), undefined);
  assert.ok(!warnings().includes("缺失 1 个文件"));
});

test("unified: current-version repair and renumber actions use real conflict eligibility without guessing a version", async () => {
  const fixture = await panel();
  const current = fixture.attachments.get(1)[1], history = fixture.newAttachment(14, 1, "history.pdf", "SUPPLEMENT", false);
  history.record.materialId = current.record.materialId; current.record.current = false;
  fixture.attachments.get(1).push(history);
  await fixture.disclosure(1).activate();
  fixture.action(current.id, "current").focus(); await fixture.action(current.id, "current").activate();
  assert.deepEqual(fixture.calls.current, [current.id]); assert.equal(current.record.current, true); assert.equal(history.record.current, false);
  assert.equal(fixture.document.activeElement === fixture.disclosure(1), true);
  history.record.current = true; await fixture.controls.refresh.activate();
  assert.match(fixture.detailRow(1).textContent, /同一材料有多个当前版本/);
  await fixture.action(current.id, "current").activate();
  assert.equal(history.record.current, false);
  const copy = fixture.newAttachment(15, 1, "different-material.pdf", "SUPPLEMENT"); fixture.attachments.get(1).push(copy);
  await fixture.controls.refresh.activate();
  assert.ok(fixture.action(current.id, "renumber"));
  await fixture.action(current.id, "renumber").activate();
  assert.deepEqual(fixture.calls.roles.at(-1), [current.id, "SUPPLEMENT"]);
});

test("refresh requests: idle window events use the normal refresh action and preserve an editor draft and focus", async () => {
  const fixture = await panel(); await fixture.disclosure(1).activate();
  await fixture.checkbox(1).userCheck(true);
  fixture.editor(12).value = "CODE"; fixture.editor(12).focus();
  fixture.setRows(rows.map(row => row.parentID === 1 ? { ...row, title: "Fluid Updated" } : row));
  const queries = fixture.calls.queries;
  await fixture.window.dispatchEvent(new fixture.window.Event("suppl-refresh-requested"));
  assert.equal(fixture.calls.queries, queries + 1);
  assert.match(fixture.parentRow(1).textContent, /Fluid Updated/);
  assert.equal(fixture.editor(12).value, "CODE");
  assert.equal(fixture.document.activeElement, fixture.editor(12));
  assert.equal(fixture.checkbox(1).checked, true); assert.ok(fixture.detailRow(1));
  assert.equal(fixture.calls.roles.length, 0);
});

test("refresh requests: repeated events during held export merge into one read after the action with language and drafts intact", async () => {
  const fixture = await panel(); await fixture.disclosure(1).activate();
  await fixture.checkbox(1).userCheck(true);
  await fixture.controls.search.userChange("Fluid", "input");
  fixture.editor(12).value = ""; fixture.editor(13).value = "DATA"; fixture.editor(12).focus();
  const queries = fixture.calls.queries, held = fixture.holdExport(), pending = fixture.controls["export-selected"].activate();
  await held.entered.promise;
  for (let index = 0; index < 3; index++) await fixture.window.dispatchEvent(new fixture.window.Event("suppl-refresh-requested"));
  await fixture.setLocale("en-US");
  assert.equal(fixture.calls.queries, queries, "A refresh ran while the export action was held");
  assert.equal(fixture.controls.refresh.disabled, true);
  fixture.setRows(rows.map(row => row.parentID === 1 ? { ...row, title: "Fluid Refreshed" } : row));
  held.release.resolve(); await pending;
  assert.equal(fixture.calls.queries, queries + 1, "Queued refresh requests were lost or caused repeated reads");
  assert.match(fixture.parentRow(1).textContent, /Fluid Refreshed/);
  assert.equal(fixture.controls["scope-title"].textContent, "All materials");
  assert.equal(fixture.controls.search.value, "Fluid"); assert.equal(fixture.checkbox(1).checked, true);
  assert.ok(fixture.detailRow(1)); assert.equal(fixture.editor(12).value, "");
  assert.equal(fixture.editor(13).value, "DATA"); assert.equal(fixture.document.activeElement, fixture.editor(12));
  assert.equal(fixture.controls.refresh.disabled, false);
  assert.deepEqual(fixture.calls.exports, [[1]]);
  assert.equal(fixture.calls.roles.length + fixture.calls.classifications.length + fixture.calls.current.length, 0);
});

test("refresh requests: closing a held export discards pending and later events without reading or touching destroyed UI", async () => {
  const fixture = await panel(); await fixture.checkbox(1).userCheck(true);
  const queries = fixture.calls.queries, held = fixture.holdExport(), pending = fixture.controls["export-selected"].activate();
  await held.entered.promise;
  await fixture.window.dispatchEvent(new fixture.window.Event("suppl-refresh-requested"));
  fixture.window.closed = true;
  fixture.document.querySelectorAll = () => assert.fail("Closed window UI was accessed");
  await fixture.window.dispatchEvent(new fixture.window.Event("suppl-refresh-requested"));
  held.release.resolve(); await pending;
  assert.equal(fixture.calls.queries, queries);
  assert.deepEqual(fixture.calls.exports, [[1]]);
});

test("the global window exposes batch actions, a header checkbox and four overview columns", () => {
  const markup = fs.readFileSync(require.resolve("../addon/content/library.xhtml"), "utf8");
  assert.match(markup, /此窗口只管理打开时选定的范围/);
  assert.match(markup, /id="scope-label"/);
  assert.match(markup, /展开条目.*调整附件类型/);
  assert.match(markup, /role="tooltip"/);
  assert.match(markup, /id="expand-all"[^>]*>[^]*展开全部/);
  assert.match(markup, /id="classify-selected"[^>]*>[^]*识别所选/);
  assert.doesNotMatch(markup, /check-selected|检查所选更新/);
  assert.match(markup, /id="export-selected"[^>]*>[^]*导出所选附件/);
  assert.match(markup, /id="select-all" type="checkbox"/);
  assert.equal((markup.match(/<html:th scope="col"/g) || []).length, 4);
  assert.doesNotMatch(markup, /id="manage"/);
  assert.doesNotMatch(fs.readFileSync(require.resolve("../addon/content/library.js"), "utf8"), /app\.openManager\s*\(/);
});
