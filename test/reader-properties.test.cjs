"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const PDF = require("../addon/content/pdf-sequence.js");
const SDT = require("../addon/content/sdt-sequence.js");
const Outline = require("../addon/content/outline.js");
const range = n => Array.from({ length: n }, (_, i) => i);
const turn = () => new Promise(setImmediate);
const script = file => new vm.Script(fs.readFileSync(require.resolve(`../addon/content/${file}.js`), "utf8"), { filename: file + ".js" });

// Each example starts from its own seed. Oracle pages are enumerated in attachment order.
function property(name, check, count = 32) {
  test(name, async () => {
    for (const i of range(count)) {
      let seed = 144114733 ^ Math.imul(i, 0x9e3779b9);
      const pick = n => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
      const sources = range(2 + i % 5).map(j => ({ key: `ATT0000${j}`, itemID: j + 1, numPages: 1 + pick(7) }));
      const pages = sources.flatMap(s => range(s.numPages).map(local => ({ ...s, local })));
      try { await check({ i, pick, sources, pages }); }
      catch (cause) { throw new Error(`case ${i}, pages [${sources.map(s => s.numPages)}]`, { cause }); }
    }
  });
}

property("R1 | every PDF page and nested annotation round-trips only to its owner", ({ sources, pages, pick }) => {
  const map = new PDF.SequenceMap(sources);
  const sort = n => `${String(n).padStart(5, "0")}|000001|00000`;
  for (const [global, { itemID, local, numPages }] of pages.entries()) {
    const { source, pageIndex } = map.at(global);
    assert.deepEqual([source.itemID, pageIndex, map.global(source, local)], [itemID, local, global]);
    const other = pick(numPages), offset = global - local;
    const input = { sortIndex: sort(local), position: { pageIndex: local, spans: [{ pageIndex: other }] } };
    const before = structuredClone(input), mapped = PDF.shiftPages(input, offset);
    assert.equal(mapped.sortIndex, sort(global));
    assert.equal(mapped.position.spans[0].pageIndex, offset + other);
    assert.deepEqual(map.localAnnotation(mapped, itemID).annotation, before);
    assert.deepEqual(input, before);
    assert.throws(() => map.localAnnotation(mapped, itemID + 1), /moved/);
    mapped.position.nextPageRects = [[1, 2, 3, 4]];
    if (local + 1 < numPages) assert.equal(map.annotationSource(mapped), source);
    else assert.throws(() => map.localAnnotation(mapped), /span|index/);
    delete mapped.position.nextPageRects;
    mapped.position.spans[0].pageIndex = offset ? offset - 1 : numPages;
    assert.throws(() => map.annotationSource(mapped), /span/);
  }
  for (const bad of [-1, pages.length, 0.5, "0", null, NaN]) assert.throws(() => map.at(bad), /index/);
  assert.throws(() => new PDF.SequenceMap([...sources, sources[0]]), /Duplicate/);
  assert.throws(() => new PDF.SequenceMap([...sources, { numPages: 100001 - pages.length }]), /Too many/);
});

property("R2 | empty and nested bookmarks share lazy, source-local lookups", async ({ i, sources, pick }) => {
  let reads = 0, names = 0, refs = 0, scans = 0, offset = 0;
  const docs = sources.map(({ numPages }, j) => {
    const ref = { num: 7, gen: 0 }, target = pick(numPages);
    const bookmarks = i % 4 && j % 2 === i % 2 ? [{ title: "x", dest: "same", items: [
      { dest: [ref, { name: "Fit" }] }, { dest: [target, { name: "XYZ" }, 0, 300] }] }] : i % 2 ? null : [];
    const scan = () => { scans++; return []; };
    return { target, bookmarks, pagesMapper: {}, getOutline() { reads++; return bookmarks; },
      getOutline2: scan, getPage: scan, getPageData: scan, getProcessedData: scan,
      getDestination(name) { names++; assert.equal(name, "same"); return [ref, { name: "Fit" }]; },
      getPageIndex() { refs++; return target; } };
  });
  const pdf = new PDF.CompositeDocument(sources.map((s, j) => ({ ...s, doc: docs[j] })));
  const [raw, outline, again] = await Promise.all([pdf.getOutline(), pdf.getOutline2(), pdf.getOutline2()]);
  assert.equal(outline, again);
  assert.deepEqual([reads, names, refs, scans, outline.length], [sources.length, 0, 0, 0, sources.length]);
  let populated = 0;
  for (const [j, { numPages, key }] of sources.entries()) {
    const group = outline[j], { target, bookmarks } = docs[j];
    assert.deepEqual([group.title, group.supplGroup, group.location.position.pageIndex, raw[j].dest[0]], [key, true, offset, offset]);
    if (bookmarks?.length) {
      populated++;
      const { location, items } = group.items[0];
      const results = await Promise.all([location.dest, items[0].location.dest, location.dest].map(d => pdf.getDestination(d)));
      assert.deepEqual(results.map(d => d[0]), Array(3).fill(offset + target));
      assert.equal(items[1].location.position.pageIndex, offset + target);
    } else assert.deepEqual(group.items, []);
    offset += numPages;
  }
  assert.deepEqual([reads, names, refs, scans], [sources.length, populated, populated, 0]);
});

property("R3 | SDT block refs, crops, text maps and bookmark targets have independent offsets", ({ sources, pick }) => {
  const parts = sources.map(s => {
    const n = s.numPages, k = n + 1 + pick(3), last = k - 1;
    const content = range(k).map(j => ({ content: [{ text: "文A", refs: [[last, 0]], backRefs: [[0]],
      anchor: { pageRects: [[j % n, 0, 0, 30, 90]], textMap: JSON.stringify([[0, j % n, 1, 2, 3, 4, [1, 2]]]) } }] }));
    return { ...s, structure: { schemaVersion: "1.2.0", metadata: { processor: { type: "pdf" } }, content,
      catalog: { pages: range(n).map(j => ({ rotation: pick(4) * 90, contentRange: [[j, 0, 0], [j, 0, 2]] })),
        outline: [{ title: "root", ref: [last, 0], children: [{ title: "detail", target: { position: { pageIndex: n - 1, rect: [1, 2, 3, 4] } } }] }] } } };
  });
  const before = structuredClone(parts), merged = SDT.mergeSources(parts);
  let block = 0, page = 0;
  for (const [j, { numPages: n, structure }] of parts.entries()) {
    const k = structure.content.length, group = merged.catalog.outline[j], child = group.children[0];
    assert.deepEqual([group.supplGroup, group.ref, child.ref, child.children[0].target.position.pageIndex],
      [true, [block], [block + k - 1, 0], page + n - 1]);
    for (const b of range(k)) {
      const node = merged.content[block + b].content[0], p = page + b % n;
      assert.deepEqual([node.refs, node.backRefs], [[[block + k - 1, 0]], [[block]]]);
      assert.deepEqual(node.anchor.pageRects, [[p, 0, 0, 30, 90]]);
      assert.deepEqual(JSON.parse(node.anchor.textMap), [[0, p, 1, 2, 3, 4, [1, 2]]]);
      if (b < n) assert.deepEqual(merged.catalog.pages[p], { rotation: structure.catalog.pages[b].rotation,
        contentRange: [[block + b, 0, 0], [block + b, 0, 2]] });
    }
    block += k; page += n;
  }
  assert.deepEqual([merged.content.length, merged.catalog.pages.length], [block, page]);
  assert.deepEqual(parts, before);
  const broken = parts[pick(parts.length)], node = broken.structure.content[0].content[0];
  node.ref = [broken.structure.content.length];
  assert.throws(() => SDT.mergeSources(parts), /content reference out of bounds/);
  delete node.ref;
  node.anchor.pageRects[0][0] = broken.numPages;
  assert.throws(() => SDT.mergeSources(parts), /page index out of bounds/);
});

function reader(outline) {
  return { _type: "pdf", _state: { outline }, _annotationManager: { _applyChanges() {} },
    _updateState(state) { Object.assign(this._state, state); }, reload() {} };
}

const outlineScript = script("outline");
property("R4 | actual branch state, depth, search and indexed PDF positions", ({ i, sources, pick }) => {
  const branches = [], anchors = [], grouped = i % 2 === 0;
  const tree = sources.map((s, j) => {
    const height = i % 7 ? 1 + pick(6) : 1;
    const root = { title: s.key, supplGroup: grouped, items: [] };
    let node = root, path = [j];
    for (let depth = grouped ? 0 : 1; depth <= height; depth++) {
      const pageIndex = pick(5), y = 100 * pick(6);
      node.location = pick(2) ? { dest: [pageIndex, { name: "FitH" }, y] } : { position: { pageIndex, rects: [[0, y - 1, 1, y]] } };
      anchors.push({ path, pageIndex, y });
      if (depth < height) {
        branches.push({ node, depth });
        node = node.items[0] = { items: [] }; path = [...path, 0];
      }
    }
    return root;
  });
  const element = () => ({ setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; },
    addEventListener(k, fn) { this[k] = fn; }, append(child) { this.child = child; },
    replaceChildren(child) { this.child = child; }, remove() { this.removed = true; } });
  let button, depth = [1, 2, 3, 20, 0, 21][i % 6];
  const search = { after(el) { button = el; } }, context = { document: { querySelector: () => search, createElement: element, createElementNS: element } };
  outlineScript.runInNewContext(context);
  const r = reader(tree), native = r._updateState, restore = context.SupplOutline.install(r, "", { getDepth: () => depth });
  const enabled = branches.some(b => b.depth > 0);
  const icons = new Map();
  for (const branch of branches) assert.equal(branch.node.expanded, branch.depth < (depth > 0 && depth <= 20 ? depth : 3));
  for (const step of range(5)) {
    if (step === 1 && branches.length) branches[pick(branches.length)].node.expanded = false;
    if (step === 3) depth = 1 + pick(4);
    r._updateState({ outline: [...tree] });
    const full = enabled && branches.every(b => b.node.expanded);
    assert.equal(button.disabled, !enabled);
    assert.equal(button["aria-pressed"], String(full));
    assert.equal(button["aria-label"], full ? "收起至一级" : "展开全部目录");
    assert.equal(button.title, button["aria-label"]);
    assert.equal(button["data-state"], full ? "expanded" : "collapsed");
    const path = button.child.child.d;
    assert.ok(path);
    if (icons.has(full)) assert.equal(path, icons.get(full));
    assert.notEqual(path, icons.get(!full));
    icons.set(full, path);
    button.click();
    if (enabled) for (const b of branches) assert.equal(b.node.expanded, !full || !b.depth);
  }
  // A linear scan in reading order also breaks exact ties by depth and then document order.
  anchors.sort((a, b) => a.pageIndex - b.pageIndex || b.y - a.y || a.path.length - b.path.length);
  const move = (pageIndex, top) => r._updateState({ primaryViewStats: { pageIndex, top } });
  for (const { pageIndex, y } of anchors) {
    const top = y - pick(150);
    move(pageIndex, top);
    const expected = anchors.findLast(a => a.pageIndex < pageIndex || (a.pageIndex === pageIndex && a.y >= top));
    assert.deepEqual([...r._state.primaryViewStats.outlinePath], expected.path);
  }
  const held = r._state.primaryViewStats.outlinePath;
  r._updateState({ outlineQuery: "x" }); move(0, 0);
  assert.equal(button.disabled, true);
  r._updateState({ outlineQuery: "" }); move(9, 0);
  assert.equal(r._state.primaryViewStats.outlinePath, held);
  r._updateState({ outline: [...tree] });
  assert.deepEqual([...r._state.primaryViewStats.outlinePath], anchors.at(-1).path);
  restore(); assert.equal(button.removed, true); assert.equal(r._updateState, native);
});

property("R5 | mixed focus, missing SDT refs, manual collapse and per-document crop coordinates", ({ pick, i }) => {
  const height = 4 * (60 + pick(100)), page = pick(4), offset = pick(50);
  const target = y => ({ position: { pageIndex: page, rect: [1, y, 2, y] } });
  const catalog = { pages: range(4), outline: [{ title: "A", target: target(400), children: [{ title: "B", target: target(100) }] }] };
  const before = structuredClone(catalog), child = { title: "B" }, text = [{ title: "A", items: [child] }];
  const r = reader(text), window = { scrollY: 0 };
  let scans = 0;
  const layout = top => ({ querySelectorAll() { scans++; return [{ dataset: { refPath: "0" },
    getBoundingClientRect: () => ({ top: top - window.scrollY, height }) }]; } });
  r._baseViewOutline = [{ title: "PDF", location: { dest: [page, { name: "Fit" }] } }];
  r._state.primary = false;
  r._secondarySDTView = { _iframeDocument: layout(offset), _iframeWindow: window,
    _structure: { catalog, content: [{ anchor: { pageRects: [[page, 0, 0, 100, 400]] } }] } };
  const restore = Outline.install(r, "", { getDepth: () => 1 });
  const move = () => r._updateState({ secondaryViewStats: { pageIndex: page } });
  const jump = offset + height * 0.75;
  assert.deepEqual(child.location.scrollCoords, [0, jump]);
  window.scrollY = jump; move();
  assert.deepEqual(r._state.secondaryViewStats.outlinePath, [0, 0]);
  assert.equal(text[0].expanded, true);
  if (i % 2) window.scrollY++; // a scroll event can still be queued when the arrow is clicked
  text[0].expanded = false; r._updateState({ outline: [...text] });
  for (let j = 0; j < 3 + i; j++) move();
  assert.equal(text[0].expanded, false); assert.equal(scans, 1);
  window.scrollY++; move(); assert.equal(text[0].expanded, true);
  r._updateState({ primary: true, primaryViewStats: { pageIndex: page } });
  assert.equal(r._state.outline[0], r._baseViewOutline[0]);
  r._secondarySDTView._iframeDocument = layout(offset + 10); move();
  assert.deepEqual(child.location.scrollCoords, [0, jump]);
  r._updateState({ primary: false });
  assert.equal(r._state.outline[0], text[0]);
  assert.deepEqual(child.location.scrollCoords, [0, jump + 10]);
  assert.deepEqual(catalog, before); restore();
});

property("R6 | view / PDF.js / outline waits × replace / detach / restore / current × resolve / reject", async ({ i, sources }) => {
  const stage = i % 3, action = ["replace", "detach", "restore", "current"][Math.floor(i / 3) % 4], fail = i >= 12;
  const gate = Promise.withResolvers(), errors = [], applied = [], r = reader();
  let calls = 0;
  const app = { initializedPromise: stage === 1 ? gate.promise : undefined, pdfDocument: {
    getOutline2() { calls++; return stage === 2 && calls === 1 ? gate.promise : sources; } } };
  async function native() {
    await this.initializedPromise; await app.initializedPromise;
    this._onSetOutline(await app.pdfDocument.getOutline2());
  }
  r._createView = () => ({ _primary: true, initializedPromise: !stage ? gate.promise : undefined,
    _iframeWindow: { PDFViewerApplication: app }, setSidebarView: native, _onSetOutline: data => applied.push(data) });
  const hook = PDF.installReader(r, { error: (...args) => errors.push(args) });
  const view = r._primaryView = r._createView(true), request = view.setSidebarView("outline");
  await turn();
  assert.equal(calls, Number(stage === 2));
  if (action === "replace") r._primaryView = r._createView(true);
  if (action === "detach") app.pdfDocument = null;
  if (action === "restore") hook.restore();
  if (fail) gate.reject(new Error("temporary")); else gate.resolve(sources);
  await request;
  const current = action === "current";
  // Initialization failures belong to the active view until it has captured a document.
  assert.deepEqual(errors, fail && (current || action === "detach" && stage < 2) ? [["temporary", false]] : []);
  if (current && fail) {
    view.initializedPromise = app.initializedPromise = Promise.resolve();
    await view.setSidebarView("outline");
  }
  assert.deepEqual(applied, current ? [sources] : []);
  assert.equal(calls, current ? 1 + Number(stage === 2 && fail) : Number(stage === 2));
  hook.restore(); assert.equal(view.setSidebarView, native);
}, 24);

property("R7 | pending native or merged SDT cannot replace a newer generation or restored caches", async ({ i, sources, pick }) => {
  const r = reader(), wait = Promise.withResolvers(), merging = i % 2, restore = i & 2;
  class Mapper { constructor(structure) { this.structure = structure; } }
  const old = { mapper: new Mapper() }, merged = { content: sources, catalog: { pages: sources } };
  let native = 0, bridge = 0, reloads = 0;
  r._sdt = old;
  r._loadSDT = async function () { if (++native === 1 && !merging) await wait.promise; return this._sdt = old; };
  r.reload = () => reloads++;
  const original = r._loadSDT, queue = [];
  const hook = PDF.installReader(r, { beforeReload(done) { queue.push(done); },
    loadSDT(done) { if (++bridge === 1 && merging) wait.promise.then(() => done(merged)); else done(merged); } });
  const pending = r._loadSDT(), stale = assert.rejects(pending, /stale/);
  for (const _ of sources) assert.equal(r._loadSDT(), pending);
  await turn(); assert.deepEqual([native, bridge], [1, merging]);
  const reload = sources.map(() => r.reload());
  if (restore) hook.restore();
  while (queue.length) queue.splice(pick(queue.length), 1)[0]();
  await Promise.all(reload); assert.equal(reloads, restore ? 0 : 1);
  const active = restore ? old : await r._loadSDT();
  if (!restore) assert.equal(active.mapper.structure, merged);
  wait.resolve(); await stale;
  assert.equal(r._sdt, active); assert.equal(bridge, merging + Number(!restore));
  hook.restore(); assert.equal(r._sdt, old); assert.equal(r._loadSDT, original);
}, 16);

// Only the host, PDF.js tasks and persistence are simulated. Real webviewerloaded hooks
// install the composite on each reload and revert to a native MAIN view on shutdown.
const readerScript = script("reader");
require("../addon/content/model.js");
require("../addon/content/l10n.js");
const App = require("../addon/content/app.js");
function hostFor(sources, savedState) {
  const tasks = [], writes = [], errors = [], r = reader(["initial"]), outer = { document: new EventTarget() };
  const items = sources.map(({ itemID: id, key }) => ({ id, key, libraryID: 1, parentID: 7,
    isPDFAttachment: () => true, getAnnotations: () => [], getField: () => key, getFilePathAsync: () => key,
    getAttachmentLastPageIndex() { return this.page; }, setAttachmentLastPageIndex(p) { this.page = p; },
    getAttachmentLastReadAloudPosition() { return this.audio; }, setAttachmentLastReadAloudPosition(p) { this.audio = p; } }));
  const context = { SupplPDFSequence: PDF, SupplSDTSequence: SDT, setTimeout() {}, clearTimeout() {},
    Zotero: { Items: { get: id => items.find(item => item.id === id) }, Promise: { delay() {} }, Notifier: { trigger() {} },
      API: { getLibraryPrefix: () => "library" }, logError: e => errors.push(e) },
    Components: { utils: { waiveXrays: v => v, cloneInto: v => v } }, PathUtils: { join: () => "memory", parent() {} },
    IOUtils: { readJSON: () => structuredClone(savedState), makeDirectory() {}, writeJSON(_, value) { writes.push(structuredClone(value)); } },
    Services: { obs: { addObserver() {}, removeObserver() {} }, scriptloader: { loadSubScript(_, w) { w.SupplPDFSequence = PDF; } } } };
  readerScript.runInNewContext(context);
  const service = new context.SupplReader({ report() {}, requireFiles: App.prototype.requireFiles, fileErrors: new Map(), t: () => "missing",
    metadata: ({ id }) => ({ role: id === 1 ? "MAIN" : "SUPPLEMENT", current: true, materialId: id }) });
  const host = { itemID: 1, _internalReader: r, _iframeWindow: outer, _getState() {}, _setState() {}, reload: () => r.reload() };
  Object.assign(r._annotationManager, { _triggerSaving() {}, _unsavedAnnotations: new Map() });
  Object.assign(r._state, { sidebarView: "outline", readAloudState: {}, primaryViewStats: { outlinePath: [2] } });
  Object.assign(r, { disableSplitView() {}, setAnnotations() {}, unsetAnnotations() {}, setReadOnly() {},
    setErrorMessage(e) { errors.push(e); }, _createView(win) {
      return { _iframe: win.frameElement, _iframeWindow: win, _primary: true, destroy() {},
        _onSetOutline(outline) { r._updateState({ outline }); },
        async setSidebarView() { this._onSetOutline(await win.PDFViewerApplication.pdfDocument.getOutline2()); } };
    }, reload() {
      const docs = sources.map(({ numPages }) => {
        const loadingTask = { count: 0, destroy() { this.count++; return this.wait; } };
        return { numPages, loadingTask, pagesMapper: {}, getOutline: () => [], getOutline2: () => ["MAIN"] };
      });
      const main = docs[0], app = { initializedPromise: Promise.resolve(), pdfLoadingTask: main.loadingTask,
        pdfViewer: {}, eventBus: { on() {}, off() {} }, load(doc) { this.pdfDocument = doc; } };
      let next = 1;
      const win = Object.assign(new EventTarget(), { frameElement: {}, PDFViewerApplication: app,
        PDFViewerApplicationOptions: { getAll() {}, set() {} }, pdfjsLib: { getDocument() {
          const doc = docs[next++]; tasks.push(doc.loadingTask);
          doc.loadingTask.promise = Promise.resolve(doc); return doc.loadingTask;
        } } });
      r._primaryView = r._createView(win);
      outer.document.dispatchEvent(new CustomEvent("webviewerloaded", { detail: { source: win } }));
      tasks.push(main.loadingTask);
      return app.load(main);
    } });
  return { service, host, items, r, tasks, writes, errors, zotero: context.Zotero };
}

property("R8 | initial barriers, automatic outline, local state, reload and MAIN restoration", async ({ i, sources, pages, pick }) => {
  const { service, host, items, r, tasks, writes, errors } = hostFor(sources);
  const init = Promise.withResolvers(), app = Promise.withResolvers(), worker = Promise.withResolvers();
  await r.reload();
  const original = r._primaryView, native = r.reload;
  original.initializedPromise = init.promise;
  original._iframeWindow.PDFViewerApplication.initializedPromise = app.promise;
  const opening = service.open(host, items);
  await turn(); assert.equal(tasks[0].count, 0);
  const first = i % 2 ? init : app, second = i % 2 ? app : init;
  first.resolve(); await turn(); assert.equal(tasks[0].count, 0);
  second.resolve(); const session = await opening; await turn();
  const titles = () => Array.from(r._state.outline, g => g.title);
  assert.deepEqual(titles(), items.map(item => item.key));
  assert.equal(r._state.primaryViewStats.outlinePath, null);
  const missing = items[pick(items.length)], path = missing.getFilePathAsync;
  missing.getFilePathAsync = () => false;
  await assert.rejects(service.open(host, items), /missing/);
  missing.getFilePathAsync = path;
  assert.equal(service.sessions.get(host), session);
  const index = pick(pages.length), audio = pages[index].itemID === 1 ? pages.length - 1 : 0;
  r._onChangeViewState({ pageIndex: index, lastReadAloudPosition: { pageIndex: audio } }, true);
  await session.flush();
  const state = writes.at(-1);
  assert.deepEqual([state.sourceKey, state.localPage, state.readAloud.sourceKey, state.readAloud.position.pageIndex],
    [pages[index].key, pages[index].local, pages[audio].key, pages[audio].local]);
  const old = r._primaryView;
  tasks[1 + pick(sources.length)].wait = worker.promise;
  const reloading = host.reload(); await turn();
  assert.equal(r._primaryView, old); assert.ok(tasks.every(t => t.count === 1));
  worker.resolve(); await reloading; await session.ready; await turn();
  old._onSetOutline(["late"]);
  assert.deepEqual(titles(), items.map(item => item.key));
  assert.equal(r._state.primaryViewState.pageIndex, index);
  assert.equal(r._state.primaryViewState.lastReadAloudPosition.pageIndex, audio);
  const last = r._primaryView;
  await service.shutdown(); await turn(); last._onSetOutline(["late"]);
  assert.deepEqual(r._state.outline, ["MAIN"]);
  assert.equal(r.reload, native); assert.equal(service.sessions.size, 0);
  assert.deepEqual(tasks.map(t => t.count), [...Array(1 + 2 * sources.length).fill(1), 0]);
  assert.deepEqual(errors, []);
}, 12);

property("R9 | EchoRead reloads coalesce and wait for queued Reading Mode renders or cancel on disable", async ({ sources, i, pick }) => {
  const { service, host, items, r, tasks, zotero, errors } = hostFor(sources);
  const rendered = Promise.withResolvers(), saving = Promise.withResolvers(), events = [], primary = Boolean(i % 2);
  const key = primary ? "_primarySDTView" : "_secondarySDTView", cancel = Boolean(i & 2);
  r._setReadingMode = (pane, enabled) => {
    assert.equal(pane, primary); events.push(enabled);
    r[key] = enabled ? { initializedPromise: rendered.promise } : null;
  };
  const tabIndex = pick(8);
  host.tabID = "reader";
  host._window = { Zotero_Tabs: { selectedID: host.tabID, _getTab: () => ({ tabIndex }) } };
  host.close = () => { events.push("close"); zotero.Reader._readers.length = 0; };
  host._flushState = () => saving.promise;
  await r.reload(); await service.open(host, items);
  zotero.Listening4Reading = {};
  zotero.Reader = { _readers: [host], open(id, _, options) { events.push([id, options.tabIndex]); } };
  const sequence = range(1 + 2 * sources.length).map(j => j % 2 === 0);
  const transitions = sequence.map(enable => r._setReadingMode(primary, enable));
  const pending = host.reload(); assert.equal(host.reload(), pending);
  await turn(); assert.deepEqual(events, [true]);
  if (cancel) service.app.active = false;
  saving.resolve();
  if (cancel) await assert.rejects(pending, /closed during reload/);
  await turn(); assert.deepEqual(events, [true]);
  assert.ok(tasks.slice(1).every(task => task.count === 0));
  rendered.resolve(); await Promise.all(transitions);
  if (!cancel) await pending;
  await service.shutdown({ reload: false });
  assert.deepEqual(events, [...sequence, false, ...(cancel ? [] : ["close", [items[0].id, tabIndex]])]);
  assert.ok(tasks.every(task => task.count === 1)); assert.deepEqual(errors, []);
}, 12);

property("R10 | named destinations resolve once per document and stop updating after disposal", async ({ i, sources }) => {
  const pending = Promise.withResolvers(), app = { pdfDocument: {} }, reload = i % 2;
  const r = reader(sources.map(() => ({ location: { dest: "same" } })));
  let calls = 0, updates = 0;
  r._updateState = state => { updates++; Object.assign(r._state, state); };
  r._primaryView = { _iframeWindow: { PDFViewerApplication: app },
    _getPositionFromDestination() { return ++calls === 1 ? pending.promise : { pageIndex: 0, y: 300 }; } };
  const restore = Outline.install(r);
  for (const _ of sources) r._updateState({ primaryViewStats: { pageIndex: 1 } });
  await turn(); assert.equal(calls, 1);
  if (reload) {
    app.pdfDocument = {}; restore.refresh(); await turn();
    assert.deepEqual(r._state.primaryViewStats.outlinePath, [sources.length - 1]);
  } else restore();
  const before = updates;
  if (i & 2) pending.reject(new Error("discarded PDF")); else pending.resolve({ pageIndex: 2 });
  await turn(); assert.deepEqual([calls, updates], [1 + reload, before]); restore();
}, 12);

test("R11: scrolling a fully resolved outline never scans for missing destinations again", () => {
  const context = vm.createContext({ scans: 0 });
  vm.runInContext(`const filter = Array.prototype.filter;
    Array.prototype.filter = function (...args) {
      if (this[0]?.item && this[0]?.path) scans += this.length;
      return filter.apply(this, args);
    };`, context);
  script("outline").runInContext(context);
  for (const size of [2, 257]) {
    const r = reader(range(size).map(pageIndex => ({ location: { position: { pageIndex } } })));
    r._primaryView = { _getPositionFromDestination() { assert.fail("no destinations"); } };
    const restore = context.SupplOutline.install(r), before = context.scans;
    for (const pageIndex of range(size)) {
      r._updateState({ primaryViewStats: { pageIndex } });
      assert.equal(r._state.primaryViewStats.outlinePath[0], pageIndex);
    }
    restore();
    assert.equal(context.scans, before);
  }
});

property("R13: shutdown drains pending positions and reopening follows the source keys after offsets change", async ({ i, sources, pages, pick }) => {
  const { service, host, items, r, writes, errors } = hostFor(sources);
  await r.reload(); await service.open(host, items);
  const gate = Promise.withResolvers(), last = new Map();
  items[0].setAttachmentLastPageIndex = async p => { await gate.promise; items[0].page = p; };
  const view = i % 2 ? pages.length - 1 : pick(pages.length);
  const audio = pages[view].itemID === 1 ? pages.length - 1 : 0;
  for (const index of [0, ...range(sources.length).map(() => pick(pages.length)), view]) {
    r._onChangeViewState({ pageIndex: index, lastReadAloudPosition: { pageIndex: audio } }, true);
    last.set(pages[index].key, pages[index].local);
  }
  const closing = service.shutdown({ reload: Boolean(i & 2) });
  await turn();
  assert.deepEqual([service.sessions.size, writes.length], [1, 0]);
  gate.resolve(); await closing;
  assert.deepEqual([service.sessions.size, errors], [0, []]);
  for (const item of items) assert.equal(item.page, last.get(item.key));
  const state = writes.at(-1);
  assert.deepEqual([state.sourceKey, state.localPage, state.viewState.pageIndex, state.readAloud.sourceKey, state.readAloud.position.pageIndex],
    [pages[view].key, pages[view].local, pages[view].local, pages[audio].key, pages[audio].local]);
  const reordered = [{ ...sources[0], numPages: sources[0].numPages + 1 }, ...sources.slice(1).reverse()];
  const order = reordered.flatMap(s => range(s.numPages).map(local => `${s.key}:${local}`));
  const locate = index => order.indexOf(`${pages[index].key}:${pages[index].local}`);
  const next = hostFor(reordered, state);
  await next.r.reload(); await next.service.open(next.host, next.items);
  const restored = next.r._state.primaryViewState;
  assert.deepEqual([restored.pageIndex, restored.lastReadAloudPosition.pageIndex], [locate(view), locate(audio)]);
  await next.service.shutdown({ reload: false });
  assert.deepEqual(next.errors, []);
}, 20);
