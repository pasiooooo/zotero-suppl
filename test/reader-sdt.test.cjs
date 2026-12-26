"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { inflateRawSync } = require("node:zlib");
const Sequence = require("../addon/content/pdf-sequence.js");
const { mergeSources } = require("../addon/content/sdt-sequence.js");

const gate = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(setImmediate);
class Mapper { constructor(structure) { this.structure = structure; } }
const main = { content: [{ text: "main" }], catalog: { pages: [{}] } };
const merged = { content: [{ text: "main" }, { text: "supplement" }], catalog: { pages: [{}, {}] } };

function fixture() {
  const calls = { native: 0, getters: 0, bridge: [], reloads: 0, errors: [], mode: [], aloud: [] };
  const reader = {
    _annotationManager: { _applyChanges() {} }, _state: {}, _enableReadAloud: true,
    _primaryView: { destroy() {} },
    _updateState(state) { Object.assign(this._state, state); }, setErrorMessage() {}, reload() { calls.reloads++; },
    _setReadingMode(...args) { calls.mode.push(args); },
    toggleReadAloudPopup(...args) { calls.aloud.push(args); }, startReadAloudAtPosition() {},
    async getSDTReader() { assert.equal(this, reader); calls.getters++; return { materialize: async () => main }; },
    async _loadSDT() {
      calls.native++;
      if (this._sdt) return this._sdt;
      if (!this._sdtPromise) this._sdtPromise = (async () => {
        const pack = await this.getSDTReader();
        const structure = await pack.materialize();
        return this._sdt = { structure, mapper: new Mapper(structure) };
      })();
      return this._sdtPromise;
    }
  };
  const bridge = {
    validate: () => null, error: error => calls.errors.push(error), beforeReload(done) { done(); },
    loadSDT(done) { calls.bridge.push(done); }
  };
  return { reader, bridge, calls };
}

test("pending native sidebar requests ignore released PDFs and later outline responses from replaced views", async () => {
  for (const stage of ["view", "application", "outline"]) {
    const { reader, bridge, calls } = fixture();
    const pending = gate(), outlines = [];
    let documentRequests = 0;
    const document = { getOutline2() { documentRequests++; return stage === "outline" ? pending.promise : Promise.resolve([]); } };
    const app = { initializedPromise: stage === "application" ? pending.promise : Promise.resolve(), pdfDocument: document };
    reader._createView = () => ({
      _primary: true, _outline: null,
      initializedPromise: stage === "view" ? pending.promise : Promise.resolve(),
      _iframeWindow: { PDFViewerApplication: app },
      _onSetOutline: outline => outlines.push(outline),
      async setSidebarView(sidebar) {
        if (sidebar !== "outline" || this._outline) return;
        await this.initializedPromise;
        await app.initializedPromise;
        this._onSetOutline(await app.pdfDocument.getOutline2());
      },
    });
    const create = reader._createView, hook = Sequence.installReader(reader, bridge);
    const view = reader._primaryView = reader._createView(true);
    const request = view.setSidebarView("outline");
    await flush();
    reader._primaryView = {};
    app.pdfDocument = null;
    pending.resolve([{ title: "discarded", items: [] }]);
    let error;
    try { await request; } catch (reason) { error = reason; }
    hook.restore();
    assert.equal(error, undefined, stage);
    assert.deepEqual(outlines, [], stage);
    assert.equal(documentRequests, stage === "outline" ? 1 : 0, stage);
    assert.deepEqual(calls.errors, [], stage);
    assert.equal(reader._createView, create);
  }
});

test("sidebar outline failures are reported without an unhandled rejection and remain retryable", async () => {
  const { reader, bridge, calls } = fixture();
  const outlines = [];
  let fail = true;
  const app = { initializedPromise: Promise.resolve(), pdfDocument: { async getOutline2() {
    if (fail) throw new Error("bad outline");
    return [];
  } } };
  reader._createView = () => ({
    _primary: true, _outline: null, initializedPromise: Promise.resolve(),
    _iframeWindow: { PDFViewerApplication: app },
    _onSetOutline: outline => outlines.push(outline),
    async setSidebarView() { this._onSetOutline(await app.pdfDocument.getOutline2()); },
  });
  const hook = Sequence.installReader(reader, bridge);
  const view = reader._primaryView = reader._createView(true);
  let error;
  try { await view.setSidebarView("outline"); } catch (reason) { error = reason; }
  fail = false;
  await view.setSidebarView("outline");
  hook.restore();
  assert.equal(error, undefined);
  assert.deepEqual(calls.errors, ["bad outline"]);
  assert.deepEqual(outlines, [[]]);
});

test("continuous SDT deduplicates native and bridge loads, reuses the original mapper and leaves Reading Mode/aloud enabled", async () => {
  const { reader, bridge, calls } = fixture();
  const mode = reader._setReadingMode, popup = reader.toggleReadAloudPopup, start = reader.startReadAloudAtPosition;
  const hook = Sequence.installReader(reader, bridge);
  assert.equal(reader.toggleReadAloudPopup, popup);
  assert.equal(reader.startReadAloudAtPosition, start);
  assert.equal(reader._enableReadAloud, true);
  const first = reader._loadSDT(), second = reader._loadSDT();
  assert.equal(first, second);
  assert.equal(reader._sdtPromise, first);
  await flush();
  assert.equal(calls.native, 1);
  assert.equal(calls.getters, 1);
  assert.equal(calls.bridge.length, 1);
  assert.equal(reader._sdt, null, "native main-only SDT must stay in its isolated cache");
  calls.bridge[0](merged);
  const result = await first;
  assert.equal(result.structure, merged);
  assert.ok(result.mapper instanceof Mapper);
  assert.equal(result.mapper.structure, merged);
  assert.equal(reader._sdt, result);
  assert.equal(await reader._loadSDT(), result);
  await reader._setReadingMode(true, true); reader.toggleReadAloudPopup(true);
  assert.deepEqual(calls.mode, [[true, true]]);
  assert.deepEqual(calls.aloud, [[true]]);
  reader.rotatePages(); reader.toggleHorizontalSplit();
  assert.equal(calls.errors.length, 2, "page editing and split restrictions remain");
  hook.restore();
  assert.equal(reader._setReadingMode, mode);
});

test("Zotero 11 PDF panes, native search and Reading Mode share one scoped document session", async () => {
  const { reader, bridge, calls } = fixture();
  const original = reader._sdtDocumentSession = {
    async getDocument() { calls.native++; return { structure: main, mapper: new Mapper(main) }; },
    async getReader() { throw new Error("Do not project only the main PDF"); },
    reset() { calls.resets = (calls.resets || 0) + 1; }
  };
  reader._loadSDT = () => reader._sdtDocumentSession.getDocument();
  reader.reload = () => reader._sdtDocumentSession.reset();
  const hook = Sequence.installReader(reader, bridge);
  const session = reader._sdtDocumentSession;
  const projection = session.getReader(), reading = reader._loadSDT();
  assert.equal(session.getLoadedDocument(), null);
  await flush();
  assert.equal(calls.native, 1);
  assert.equal(calls.bridge.length, 1);
  const structure = { ...merged, schemaVersion: "1.2.0", metadata: { processor: { type: "pdf" } } };
  calls.bridge[0](structure);
  const pack = await projection;
  assert.equal(pack.header.schemaVersion, structure.schemaVersion);
  assert.equal(await pack.getCatalog(), structure.catalog);
  assert.equal(await pack.getMetadata(), structure.metadata);
  assert.equal(pack.getTopLevelBlockCount(), 2);
  assert.deepEqual(pack.index.chunkBlockStarts, [0, 2]);
  assert.deepEqual(await pack.getBlocks(1, 1), [structure.content[1]]);
  assert.deepEqual(await pack.getBlocks(0, -2), []);
  assert.deepEqual(await pack.getBlocks(-1, 9), structure.content);
  assert.equal(await pack.materialize(), (await reading).structure);
  assert.equal(session.getLoadedDocument(), await session.getDocument());
  await reader.reload();
  assert.equal(calls.resets, 1);
  assert.equal(session.getLoadedDocument(), null);
  hook.restore();
  assert.equal(reader._sdtDocumentSession, original);
  await assert.rejects(session.getReader(), /restored/);
});

test("continuous Reading Mode preserves rapid transition order and waits for native render initialization", async () => {
  const { reader, bridge } = fixture();
  const initialized = gate(), transitions = [];
  let ready = false;
  reader._setReadingMode = function (primary, enabled) {
    this._readingModeQueue = Promise.resolve(this._readingModeQueue).then(() => {
      transitions.push(enabled);
      if (enabled) this._primarySDTView = { initializedPromise: initialized.promise };
      else {
        assert.equal(ready, true, "Native destroy must run after its annotation render root exists");
        this._primarySDTView = null;
      }
    });
    return this._readingModeQueue;
  };
  const nativeMode = reader._setReadingMode, hook = Sequence.installReader(reader, bridge);
  const on = reader._setReadingMode(true, true), off = reader._setReadingMode(true, false);
  await flush();
  assert.deepEqual(transitions, [true]);
  let settled = false;
  hook.readingModeReady().then(() => { settled = true; });
  await flush(); assert.equal(settled, false);
  ready = true; initialized.resolve();
  await Promise.all([on, off]); await hook.readingModeReady();
  assert.deepEqual(transitions, [true, false]);
  assert.equal(reader._primarySDTView, null);
  hook.restore(); assert.equal(reader._setReadingMode, nativeMode);
});

test("attach waits for pending secondary Reading Mode initialization before closing overlays and disabling split", async () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../addon/content/reader.js"), "utf8");
  const context = vm.createContext({
    PathUtils: path.posix, IOUtils: { readJSON: async () => null },
    Components: { utils: { waiveXrays: value => value } }
  });
  vm.runInContext(source.replace("globalThis.SupplReader = SupplReader;", "globalThis.ReaderSession = ReaderSession;"), context);
  const initialized = gate(), events = [];
  const overlay = (name, ready) => {
    const view = {
      destroy() { this._annotationRenderRoot.unmount(); }
    };
    view.initializedPromise = ready.then(() => {
      view._annotationRenderRoot = { unmount() { events.push(`${name} overlay destroyed`); } };
    });
    return view;
  };
  const primary = overlay("primary", Promise.resolve()), secondary = overlay("secondary", initialized.promise);
  const internal = {
    _type: "pdf", _state: { splitType: "vertical", primaryReadingModeEnabled: true, secondaryReadingModeEnabled: true },
    _annotationManager: { _applyChanges() {} }, _primaryView: { _iframe: {} },
    _primarySDTView: primary, _secondarySDTView: secondary,
    _secondaryView: {
      _iframeWindow: { PDFViewerApplication: { pdfLoadingTask: { async destroy() { events.push("secondary PDF destroyed"); } } } },
      destroy() { events.push("secondary base destroyed"); }
    },
    _setReadingMode(isPrimary, enabled) {
      assert.equal(enabled, false);
      this._readingModeQueue = Promise.resolve(this._readingModeQueue).then(() => {
        const key = isPrimary ? "_primarySDTView" : "_secondarySDTView";
        this[key].destroy(); this[key] = null;
        this._state[isPrimary ? "primaryReadingModeEnabled" : "secondaryReadingModeEnabled"] = false;
      });
      return this._readingModeQueue;
    },
    disableSplitView() {
      events.push("split disabled");
      // Native _updateState destroys an existing SDT overlay before destroying its base PDF view.
      this._secondarySDTView?.destroy(); this._secondarySDTView = null;
      this._secondaryView.destroy(); this._secondaryView = null; this._state.splitType = null;
    }
  };
  const host = { _initPromise: Promise.resolve(), _internalReader: internal, _iframeWindow: {},
    close() {}, uninit() {}, async reload() { events.push("native reload"); session.resolveReady(); } };
  const session = new context.ReaderSession({ app: { dataDir: "isolated", report() {} } }, host,
    [{ libraryID: 1, key: "MAIN0001" }], [{}, {}]);
  session.flush = async () => {};
  session.sequence = { numPages: 4 };
  session.installReaderHooks = () => { events.push("hooks installed"); };
  let completed = false, failure;
  assert.equal(secondary._annotationRenderRoot, undefined, "Secondary DOM render root does not exist yet");
  const attaching = session.attach(true).then(() => { completed = true; }, error => { failure = error; });
  await flush();
  assert.equal(failure, undefined, "Attach must not call native destroy while the secondary render root is absent");
  assert.equal(completed, false);
  assert.deepEqual(events, [], "No overlay, PDF task or split view may be destroyed before secondary initialization");
  assert.equal(internal._state.splitType, "vertical");
  assert.equal(internal._secondaryView !== null, true);
  initialized.resolve(); await attaching;
  assert.equal(failure, undefined); assert.equal(completed, true);
  assert.deepEqual(events, ["primary overlay destroyed", "secondary overlay destroyed", "secondary PDF destroyed",
    "split disabled", "secondary base destroyed", "hooks installed", "native reload"]);
  assert.equal(internal._primarySDTView, null); assert.equal(internal._secondarySDTView, null);
  assert.equal(internal._state.primaryReadingModeEnabled, false); assert.equal(internal._state.secondaryReadingModeEnabled, false);
  assert.equal(internal._secondaryView, null); assert.equal(internal._state.splitType, null);
});

test("continuous SDT failure clears only the failed merged cache and retries without returning main-only data", async () => {
  const { reader, bridge, calls } = fixture();
  const hook = Sequence.installReader(reader, bridge);
  const first = reader._loadSDT(), failed = assert.rejects(first, /supplement unavailable/);
  await flush(); calls.bridge[0](null, "supplement unavailable"); await failed;
  assert.equal(reader._sdt, null); assert.equal(reader._sdtPromise, null);
  const retry = reader._loadSDT(); await flush();
  assert.equal(calls.getters, 1, "successful native main materialization remains reusable");
  calls.bridge[1](merged);
  assert.equal((await retry).structure, merged);
  hook.restore();
});

test("a null native mapper is a retryable failure and never asks the bridge for main-only success", async () => {
  const { reader, bridge, calls } = fixture();
  let available = false;
  reader._loadSDT = async function () { return available ? { structure: main, mapper: new Mapper(main) } : null; };
  const hook = Sequence.installReader(reader, bridge);
  await assert.rejects(reader._loadSDT(), /mapper unavailable/);
  assert.equal(calls.bridge.length, 0); assert.equal(reader._sdtPromise, null);
  available = true;
  const retry = reader._loadSDT(); await flush(); calls.bridge[0](merged);
  assert.equal((await retry).structure, merged);
  hook.restore();
});

test("reload invalidates pending bridge work and allows a new SDT generation without late cache writes", async () => {
  const { reader, bridge, calls } = fixture();
  const hook = Sequence.installReader(reader, bridge);
  const old = reader._loadSDT(), stale = assert.rejects(old, /stale/);
  await flush();
  reader.reload();
  const next = reader._loadSDT(); await flush();
  const fresh = structuredClone(merged);
  calls.bridge[1](fresh); const result = await next;
  calls.bridge[0](merged); await stale;
  assert.equal(reader._sdt, result); assert.equal(reader._sdt.structure, fresh);
  assert.equal(reader._sdtPromise, next);
  assert.equal(calls.getters, 2); assert.equal(calls.reloads, 1);
  hook.restore();
});

test("native materialization that finishes after reload cannot overwrite the new merged SDT cache", async () => {
  const { reader, bridge, calls } = fixture(), slow = gate();
  reader.getSDTReader = async function () {
    assert.equal(this, reader); calls.getters++;
    return { materialize: () => calls.getters === 1 ? slow.promise : Promise.resolve(main) };
  };
  const hook = Sequence.installReader(reader, bridge);
  const old = reader._loadSDT(), stale = assert.rejects(old, /stale/);
  await flush(); reader.reload();
  const next = reader._loadSDT(); await flush();
  assert.equal(calls.bridge.length, 1, "only the fresh generation may ask for merged content");
  calls.bridge[0](merged); const result = await next;
  slow.resolve(main); await stale;
  assert.equal(reader._sdt, result); assert.equal(reader._sdtPromise, next);
  assert.equal(calls.bridge.length, 1);
  hook.restore();
});

test("an empty or absent merged structure rejects explicitly without caching native main-only SDT", async () => {
  for (const value of [null, { content: [], catalog: { pages: [] } }]) {
    const { reader, bridge, calls } = fixture();
    const hook = Sequence.installReader(reader, bridge);
    const loading = reader._loadSDT(), failed = assert.rejects(loading, /structure unavailable/);
    await flush(); calls.bridge[0](value); await failed;
    assert.equal(reader._sdt, null); assert.equal(reader._sdtPromise, null);
    hook.restore();
  }
});

test("restore returns native caches and methods, including when a native or bridge request finishes late", async () => {
  for (const pendingNative of [false, true]) {
    const { reader, bridge, calls } = fixture();
    const originalLoader = reader._loadSDT;
    const original = { structure: main, mapper: new Mapper(main) }, originalPromise = Promise.resolve(original);
    reader._sdt = original; reader._sdtPromise = originalPromise;
    const slow = gate();
    if (pendingNative) {
      reader._sdt = null; reader._sdtPromise = null;
      reader.getSDTReader = async function () { assert.equal(this, reader); return { materialize: () => slow.promise }; };
    }
    const descriptors = ["_sdt", "_sdtPromise", "_loadSDT"].map(key => [key, Object.getOwnPropertyDescriptor(reader, key)]);
    const hook = Sequence.installReader(reader, bridge);
    const loading = reader._loadSDT(), stale = assert.rejects(loading, /stale/);
    await flush();
    hook.restore(); hook.restore();
    if (pendingNative) slow.resolve(main); else calls.bridge[0](merged);
    await stale;
    for (const [key, descriptor] of descriptors) assert.deepEqual(Object.getOwnPropertyDescriptor(reader, key), descriptor);
    assert.equal(reader._loadSDT, originalLoader);
    assert.notEqual(reader._sdt?.structure, merged);
  }
});

function documents() {
  class PagesMapper {}
  const calls = { outlines: 0, processed: 0, destinations: 0, pageIndexes: 0 };
  const outline = [{ title: "Chapter", dest: "chapter", items: [{ title: "Child", dest: "chapter", items: [] }] }];
  const processed = [{ title: "Chapter", location: { dest: "chapter", position: { pageIndex: 0 } },
    items: [{ title: "Child", location: { position: { pageIndex: 1 } }, items: [] }] }];
  const sources = ["MAIN0001", "SUPP0001"].map((key, i) => ({ key, title: i ? "supplement" : "main", numPages: 2, doc: {
    pagesMapper: new PagesMapper(),
    async getOutline() { calls.outlines++; return structuredClone(outline); },
    async getOutline2() { calls.processed++; return structuredClone(processed); },
    async getDestination() { calls.destinations++; return [{ num: 1, gen: 0 }, { name: "Fit" }]; },
    async getPageIndex() { calls.pageIndexes++; return 0; },
    async getPage(number) { return { ref: { num: number, gen: 0 } }; }
  } }));
  return { calls, sources, outline, processed };
}

test("both outline APIs share raw outline loading and defer source page reference parsing until navigation", async () => {
  const { calls, sources, outline, processed } = documents(), composite = new Sequence.CompositeDocument(sources);
  const ordinary = composite.getOutline(), ordinaryAgain = composite.getOutline();
  const advanced = composite.getOutline2(), advancedAgain = composite.getOutline2();
  assert.equal(ordinary, ordinaryAgain); assert.equal(advanced, advancedAgain);
  const [tree, tree2] = await Promise.all([ordinary, advanced]);
  assert.equal(calls.outlines, 2); assert.equal(calls.processed, 0);
  assert.equal(calls.destinations, 0); assert.equal(calls.pageIndexes, 0);
  assert.equal(tree[1].items[0].items[0].title, "Child");
  assert.equal(tree[1].items[0].items[0].dest, "SUPP0001::chapter");
  assert.equal(tree2[1].items[0].location.dest, "SUPP0001::chapter");
  assert.equal(tree2[1].items[0].items[0].location.dest, "SUPP0001::chapter");
  assert.equal((await composite.getDestination(tree2[1].items[0].location.dest))[0], 2);
  assert.equal((await composite.getDestination(tree[1].items[0].items[0].dest))[0], 2);
  assert.equal(calls.destinations, 1); assert.equal(calls.pageIndexes, 1);
  const page = await composite.getPage(3);
  assert.equal(await composite.getPageIndex(page.ref), 2);
  assert.equal(calls.pageIndexes, 1, "equivalent ref objects reuse the source-local page index");
  assert.equal(await composite.getOutline(), tree); assert.equal(await composite.getOutline2(), tree2);
  assert.equal(calls.outlines, 2); assert.equal(calls.processed, 0);
  assert.equal(outline[0].dest, "chapter"); assert.equal(processed[0].location.position.pageIndex, 0);
});

test("a bad bookmark does not delay the outline and its failed navigation can retry", async () => {
  const { sources, calls } = documents(), composite = new Sequence.CompositeDocument(sources);
  let fail = true;
  sources[1].doc.getDestination = async () => { calls.destinations++; if (fail) throw new Error("destination unavailable"); return [{ num: 1, gen: 0 }, { name: "Fit" }]; };
  const tree = await composite.getOutline();
  assert.equal(tree[1].items[0].dest, "SUPP0001::chapter");
  assert.equal(calls.destinations, 0);
  assert.equal(await composite.getDestination(tree[1].items[0].dest), null);
  fail = false;
  assert.equal((await composite.getDestination(tree[1].items[0].dest))[0], 2);
  assert.equal(calls.destinations, 2);
  assert.equal(await composite.getOutline(), tree);
  assert.equal(calls.outlines, 2);
});

test("bookmark-free PDFs keep navigable attachment groups without native inferred outlines or text scans", async () => {
  const { sources, calls } = documents();
  for (const source of sources) {
    source.doc.getOutline = async () => { calls.outlines++; return null; };
    source.doc.getOutline2 = () => assert.fail("Bookmark-free PDFs must not infer headings");
    source.doc.getPageData = () => assert.fail("Bookmark-free outlines must not scan text");
  }
  const composite = new Sequence.CompositeDocument(sources), outline = await composite.getOutline2();
  assert.deepEqual(outline.map(item => item.title), sources.map(source => source.title));
  assert.deepEqual(outline.map(item => item.items), [[], []]);
  assert.deepEqual(outline.map(item => item.location.position.pageIndex), [0, 2]);
  assert.equal(calls.outlines, 2);
});

test("large multi-PDF outlines render one group per file without text scanning or eager destination lookup", async () => {
  const { sources, calls } = documents();
  const originals = sources.map((source, index) => {
    const tree = Array.from({ length: 500 }, (_, i) => ({ title: "Section " + i,
      dest: i % 2 ? "chapter" : [{ num: 1, gen: 0 }, { name: "Fit" }],
      items: [{ title: "Nested", dest: [1, { name: "Fit" }], items: [] }] }));
    source.doc.getOutline = async () => { calls.outlines++; return tree; };
    source.doc.getOutline2 = () => assert.fail("Native inferred outlines scan body text");
    source.doc.getPageData = () => assert.fail("Outline loading must not extract PDF text");
    return structuredClone(tree);
  });
  const composite = new Sequence.CompositeDocument(sources);
  const tree = await composite.getOutline2();
  assert.equal(tree.length, 2); assert.equal(tree[0].items.length, 500);
  assert.equal(tree[1].items[0].items[0].title, "Nested");
  assert.equal(tree[1].items[0].items[0].location.position.pageIndex, 3);
  assert.equal(calls.outlines, 2); assert.equal(calls.destinations, 0); assert.equal(calls.pageIndexes, 0);
  assert.equal((await composite.getDestination(tree[1].items[0].location.dest))[0], 2);
  assert.equal(calls.pageIndexes, 1);
  assert.deepEqual(await sources[0].doc.getOutline(), originals[0], "Raw source trees stay unchanged");
});

const { reference, nativeFixtures, packPath, parserPath, nativeContext } = require("./native-sdt.cjs");

test("actual native SDT methods run through the isolated context with real pack parsing, mapper and Reading Mode", {
  skip: [reference, nativeFixtures, packPath, parserPath].some(file => !fs.existsSync(file)) && "local native reader/SDT evidence cache is unavailable"
}, async () => {
  const parser = require(parserPath), bytes = fs.readFileSync(packPath);
  const context = nativeContext({
    reader_openStructuredDocumentTextPack: parser.openStructuredDocumentTextPack,
    openStructuredDocumentTextPack: parser.openStructuredDocumentTextPack,
    SDT_PACK_VERSION: parser.SDT_PACK_VERSION, SDT_SCHEMA_VERSION: parser.SDT_SCHEMA_VERSION,
    pako_default: () => ({ inflateRaw: inflateRawSync }),
    version_SDT_PACK_VERSION: parser.SDT_PACK_VERSION, version_SDT_SCHEMA_VERSION: parser.SDT_SCHEMA_VERSION,
    defines_SDT_ANNOTATION_TYPES: ["highlight", "underline", "note"]
  }, slice => "const createPositionMapper = structure => new PDFPositionMapper(structure);\n"
    + "const create_position_mapper_createPositionMapper = createPositionMapper;\n"
    + "class NativeReader {\n"
    + slice("  async getSDTReader() {", "  async _requestReadAloudSegments() {")
    + slice("  _setReadingMode(primary, enabled) {", "  _getSourceAnnotationMeta(position) {")
    + "}\nglobalThis.NativeReader = NativeReader;");
  const { reader, bridge, calls } = fixture();
  Object.setPrototypeOf(reader, context.NativeReader.prototype);
  delete reader.getSDTReader; delete reader._loadSDT; delete reader._setReadingMode;
  reader._getSDTPack = async function ({ onProgress }) {
    assert.equal(this, reader); calls.native++; onProgress(100);
    return { ok: true, bytes, packVersion: 1, schemaMajorVersion: 1 };
  };
  const filters = [];
  reader._annotationManager.setFilter = value => filters.push(value);
  reader._state.tool = { type: "pointer" };
  reader._primaryView._iframe = { style: {} };
  reader._createView = () => ({ _iframe: { remove() {} }, destroy() {} });
  const structures = JSON.parse(fs.readFileSync(nativeFixtures, "utf8"));
  const structure = mergeSources(structures);
  bridge.loadSDT = done => done(structure);
  const hook = Sequence.installReader(reader, bridge);
  const sdt = await reader._loadSDT();
  const expected = { start: [4, 0, 0], end: [4, 0, 10] };
  const position = sdt.mapper.sdtToSourcePosition(expected);
  assert.equal(position.pageIndex, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(sdt.mapper.sourceToSDTPosition(position))), expected);
  await reader._setReadingMode(true, true);
  assert.equal(reader._state.primaryReadingModeEnabled, true);
  assert.ok(reader._primarySDTView);
  await reader._setReadingMode(true, false);
  assert.equal(reader._state.primaryReadingModeEnabled, false);
  assert.equal(calls.native, 1);
  assert.equal(reader._state.sdtProgress, null);
  assert.equal(filters.length, 2);
  hook.restore();
  assert.equal(reader._sdt, undefined); assert.equal(reader._sdtPromise, undefined);
});
