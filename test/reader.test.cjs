"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Sequence = require("../addon/content/pdf-sequence.js");
require("../addon/content/model.js");
require("../addon/content/l10n.js");
const App = require("../addon/content/app.js");

class PagesMapper {
  #number = 0;
  get pagesNumber() { return this.#number; }
  set pagesNumber(number) { this.#number = number; }
  getPageId(number) { return number; }
  getPageNumber(number) { return number; }
}

class Page {
  #number;
  constructor(number, title) {
    this.#number = number;
    this.title = title;
    this.ref = { num: number, gen: 0 };
    this.rotate = title === "supplement" ? 90 : 0;
    this.view = title === "supplement" ? [0, 0, 420, 595] : [0, 0, 612, 792];
    this.renumbered = 0;
  }
  get pageNumber() { return this.#number; }
  set pageNumber(number) { this.#number = number; this.renumbered++; }
  get secret() { return this.#number; }
  getViewport() { return this.view; }
  getTextContent() { return { text: `${this.title} ${this.#number}` }; }
  render(params) { return { params, localPage: this.#number }; }
  async getAnnotations() {
    return [{ dest: "same-name" }, { dest: [this.ref, { name: "Fit" }] }];
  }
}

function documentFixture(title, numPages) {
  const doc = {
    title, numPages, pagesMapper: new PagesMapper(), destroyed: 0,
    pages: Array.from({ length: numPages }, (_, index) => new Page(index + 1, title)),
    getPage: async number => doc.pages[number - 1],
    getPageIndex: async ref => ref.num - 1,
    getDestination: async () => [{ num: 1, gen: 0 }, { name: "Fit" }],
    getDestinations: async () => ({ "same-name": [{ num: 1, gen: 0 }, { name: "Fit" }] }),
    getOptionalContentConfig: async ({ intent }) => ({ source: title, intent }),
    getPageData: async ({ pageIndex }) => ({
      chars: [{ c: "A", pageIndex }],
      overlays: [{
        position: { pageIndex }, destinationPosition: { pageIndex },
        references: [{ position: { pageIndex } }], sortIndex: `${String(pageIndex).padStart(5, "0")}|000012|00003`,
      }],
    }),
    getProcessedData: async () => ({
      pages: { 0: await doc.getPageData({ pageIndex: 0 }) }, pageLabels: ["i"],
    }),
    getPageLabels: async () => null,
    getPageLabels2: async () => ["i"],
    getOutline2: async () => [{ title: "Heading", location: { position: { pageIndex: 0 } }, items: [] }],
    getOutline: async () => [{ title: "Heading", dest: "same-name", items: [] }],
    getOpenAction: async () => ({ dest: "same-name" }),
    cleanup: async fonts => { doc.cleaned = fonts; },
    ordinaryMethod() { return this.title; },
  };
  doc.pagesMapper.pagesNumber = numPages;
  doc.loadingTask = { destroy: async () => { doc.destroyed++; } };
  return doc;
}

const sources = () => [
  { itemID: 1, key: "MAIN0001", title: "main", doc: documentFixture("main", 2) },
  { itemID: 2, key: "SUPP0001", title: "supplement", doc: documentFixture("supplement", 3) },
];

test("global page mapping preserves source-local positions and both ends of boundaries", () => {
  const map = new Sequence.SequenceMap(sources());
  assert.equal(map.numPages, 5);
  assert.equal(map.at(1).source.itemID, 1);
  assert.equal(map.at(1).pageIndex, 1);
  assert.equal(map.at(2).source.itemID, 2);
  assert.equal(map.at(2).pageIndex, 0);
  assert.equal(map.global(map.sources[1], 2), 4);
  for (const page of [-1, 5, 0.1, NaN, "2"]) assert.throws(() => map.at(page));
  const original = { position: { pageIndex: 0, rects: [[1, 2, 3, 4]] }, sortIndex: "00000|000012|00003", pageLabel: "i" };
  const displayed = Sequence.shiftPages(original, 2);
  assert.deepEqual(map.localAnnotation(displayed, 2).annotation, original);
  assert.equal(original.position.pageIndex, 0);
  assert.equal(displayed.pageLabel, "i");
  assert.throws(() => map.localAnnotation(displayed, 1), /moved between/);
});

test("single highlights across files are rejected before persistence; same-file multi-page highlights remain valid", () => {
  const map = new Sequence.SequenceMap(sources());
  const annotation = page => ({ position: { pageIndex: page, rects: [[0, 0, 1, 1]], nextPageRects: [[1, 1, 2, 2]] } });
  assert.equal(map.annotationSource(annotation(0)).itemID, 1);
  assert.throws(() => map.annotationSource(annotation(1)), /annotate each file separately/);
  assert.equal(map.annotationSource(annotation(2)).itemID, 2);
  assert.throws(() => map.annotationSource(annotation(4)), /Invalid continuous/);
  assert.throws(() => map.annotationSource({ position: { pageIndex: 0 }, sortIndex: "00002|000000|00000" }), /disagree/);
  assert.throws(() => Sequence.shiftSortIndex("00000|000000|00000", -1), /range/);
  assert.throws(() => Sequence.shiftSortIndex("broken", 1), /Invalid/);
  assert.throws(() => new Sequence.SequenceMap([{ numPages: 100001 }]), /Too many/);
});

test("composite uses an independent identity mapper and binds native page private fields", async () => {
  const input = sources();
  const composite = new Sequence.CompositeDocument(input);
  const page = await composite.getPage(3);
  assert.equal(composite.numPages, 5);
  assert.equal(composite.pagesMapper.pagesNumber, 5);
  assert.notEqual(composite.pagesMapper, input[0].doc.pagesMapper);
  assert.equal(input[0].doc.pagesMapper.pagesNumber, 2);
  assert.equal(input[1].doc.pagesMapper.pagesNumber, 3);
  assert.equal(page.pageNumber, 3);
  assert.equal(page._pageIndex, 2);
  assert.equal(page.secret, 1);
  assert.equal(page.getTextContent().text, "supplement 1");
  assert.equal(page.rotate, 90);
  assert.deepEqual(page.getViewport(), [0, 0, 420, 595]);
  assert.equal(input[1].doc.pages[0].pageNumber, 1);
  assert.throws(() => { page.pageNumber = 99; }, /renumbered/);
  assert.equal(input[1].doc.pages[0].renumbered, 0);
  const rendering = page.render({ intent: "print", optionalContentConfigPromise: Promise.resolve("main-config") });
  assert.deepEqual(await rendering.params.optionalContentConfigPromise, { source: "supplement", intent: "print" });
  assert.equal(rendering.localPage, 1);
  assert.equal(composite.ordinaryMethod(), "main");
});

test("same PDF object references and named destinations route to their own documents", async () => {
  const composite = new Sequence.CompositeDocument(sources());
  const main = await composite.getPage(1);
  const supplement = await composite.getPage(3);
  assert.deepEqual(main.ref, supplement.ref);
  assert.notEqual(main.ref, supplement.ref);
  assert.equal(await composite.getPageIndex(main.ref), 0);
  assert.equal(await composite.getPageIndex(supplement.ref), 2);
  assert.equal(composite.cachedPageNumber(supplement.ref), 3);
  await assert.rejects(composite.getPageIndex({ num: 1, gen: 0 }), /no source/);
  assert.deepEqual((await main.getAnnotations()).map(annotation => annotation.dest[0]), [0, 0]);
  assert.deepEqual((await supplement.getAnnotations()).map(annotation => annotation.dest[0]), [2, 2]);
  const named = await composite.getDestinations();
  assert.equal(named["MAIN0001::same-name"][0], 0);
  assert.equal(named["SUPP0001::same-name"][0], 2);
  assert.equal((await composite.getDestination("SUPP0001::same-name"))[0], 2);
  assert.equal((await composite.getOpenAction()).dest[0], 0);
});

test("Zotero 11 desktop link scans and text requests use local pages and return global positions", async () => {
  const input = sources();
  const composite = new Sequence.CompositeDocument(input);
  const doc = input[1].doc;
  doc.getPageDataWithLinks = async function ({ pageIndex, option }) {
    assert.equal(this, doc);
    assert.equal(pageIndex, 1);
    assert.equal(option, true);
    return { chars: [{ pageIndex }], parsedLinks: [{ position: { pageIndex }, destinationPosition: { pageIndex: 0 } }] };
  };
  const scan = { 0: { charCount: 1, overlays: [{ position: { pageIndex: 0 }, destinationPosition: { pageIndex: 1 } }] } };
  input[0].doc.getLegacyLinks = doc.getLegacyLinks = async () => scan;
  assert.deepEqual(await composite.getPageDataWithLinks({ pageIndex: 3, option: true }),
    { chars: [{ pageIndex: 3 }], parsedLinks: [{ position: { pageIndex: 3 }, destinationPosition: { pageIndex: 2 } }] });
  assert.deepEqual(await composite.getPageDataWithLinks({ pageIndex: 0 }), await input[0].doc.getPageData({ pageIndex: 0 }));
  const links = await composite.getLegacyLinks();
  assert.deepEqual(links[0], scan[0]);
  assert.deepEqual(links[2].overlays, [{ position: { pageIndex: 2 }, destinationPosition: { pageIndex: 3 } }]);
  assert.equal(scan[0].overlays[0].position.pageIndex, 0);
});

test("page text, processed references, outline and labels keep all global offsets", async () => {
  const input = sources();
  const composite = new Sequence.CompositeDocument(input);
  const page = await composite.getPageData({ pageIndex: 3 });
  assert.equal(page.chars[0].pageIndex, 3);
  assert.equal(page.overlays[0].destinationPosition.pageIndex, 3);
  assert.equal(page.overlays[0].references[0].position.pageIndex, 3);
  assert.equal(page.overlays[0].sortIndex, "00003|000012|00003");
  const processed = await composite.getProcessedData();
  assert.deepEqual(Object.keys(processed.pages), ["0", "2"]);
  assert.equal(processed.pages[2].overlays[0].references[0].position.pageIndex, 2);
  assert.deepEqual(processed.pageLabels, ["i", "2", "i", "2", "3"]);
  assert.deepEqual(await composite.getPageLabels(), ["1", "2", "1", "2", "3"]);
  assert.deepEqual(await composite.getPageLabels2(), ["i", "2", "i", "2", "3"]);
  const outline = await composite.getOutline(), outline2 = await composite.getOutline2();
  assert.equal(outline2[1].location.position.pageIndex, 2);
  assert.equal(outline2[1].items[0].location.dest, outline[1].items[0].dest);
  assert.equal((await composite.getDestination(outline2[1].items[0].location.dest))[0], 2);
  assert.equal((await input[1].doc.getPageData({ pageIndex: 1 })).chars[0].pageIndex, 1);
  assert.throws(() => composite.saveDocument(), /disabled/);
  assert.throws(() => composite.extractPages(), /disabled/);
  await composite.cleanup(true);
  assert.equal(input[0].doc.cleaned, true);
  assert.equal(input[1].doc.cleaned, true);
});

function emitter() {
  const listeners = new Map();
  return {
    on(name, listener) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); },
    off(name, listener) { listeners.get(name)?.delete(listener); },
    addEventListener(name, listener) { this.on(name, listener); },
    removeEventListener(name, listener) { this.off(name, listener); },
    emit(name, event) { for (const listener of listeners.get(name) || []) listener(event); },
  };
}

function windowFixture(main, extra, onNativeLoad = () => {}) {
  const win = emitter();
  const optionValues = new Map();
  const requests = [];
  win.PDFViewerApplicationOptions = { set: (key, value) => optionValues.set(key, value), getAll: () => ({ disableAutoFetch: false }) };
  win.pdfjsLib = { getDocument(params) {
    requests.push(params);
    const doc = extra[requests.length - 1];
    const task = doc.loadingTask;
    task.promise = Promise.resolve(doc);
    return task;
  } };
  const originalLoad = function (doc) { this.pdfDocument = doc; this.nativeLoads++; onNativeLoad(doc); };
  win.PDFViewerApplication = {
    initializedPromise: Promise.resolve(), eventBus: emitter(), nativeLoads: 0,
    load: originalLoad, pdfLoadingTask: main.loadingTask,
    pdfViewer: { _scrollMode: 0, _spreadMode: 0, pagesPromise: Promise.resolve(), getPageView() {} },
    save() { throw new Error("native PDF write invoked"); },
  };
  win.requests = requests;
  win.options = optionValues;
  return win;
}

test("iframe load waits for all sources and annotation preparation before one native composite load", async () => {
  const main = documentFixture("main", 2);
  const extra = documentFixture("supplement", 3);
  const win = windowFixture(main, [extra]);
  const app = win.PDFViewerApplication;
  const originalSave = app.save;
  const errors = [];
  const controller = Sequence.install(win, {
    sources: [{ key: "MAIN0001", itemID: 1 }, { key: "SUPP0001", itemID: 2, url: "zotero://attachment/supp" }],
    prepare(sources, done) {
      assert.equal(app.nativeLoads, 0);
      assert.deepEqual(sources.map(source => source.numPages), [2, 3]);
      queueMicrotask(done);
    },
    error: (message, fatal) => errors.push({ message, fatal }),
  });
  await app.load(main);
  assert.equal(app.nativeLoads, 1);
  assert.equal(app.pdfDocument.numPages, 5);
  assert.equal(win.requests[0].url, "zotero://attachment/supp");
  assert.equal(win.requests[0].isEvalSupported, false);
  for (const key of ["enableMerge", "enableSplitMerge", "enableScripting", "enableXfa"]) assert.equal(win.options.get(key), false);
  app.pdfViewer._scrollMode = 3;
  app.pdfViewer.scrollMode = 3;
  app.pdfViewer._spreadMode = 2;
  assert.equal(app.pdfViewer._scrollMode, 0);
  assert.equal(app.pdfViewer.scrollMode, 0);
  assert.equal(app.pdfViewer._spreadMode, 0);
  app.save();
  app.onSavePages();
  assert.equal(errors[0].fatal, false);
  await controller.composite.destroy();
  await controller.composite.destroy();
  await controller.dispose();
  await controller.dispose();
  assert.equal(main.destroyed, 1);
  assert.equal(extra.destroyed, 1);
  assert.equal(app.save, originalSave);
});

test("failed preparation never loads a partial view and releases every loading task", async () => {
  const main = documentFixture("main", 2);
  const extra = documentFixture("supplement", 3);
  const win = windowFixture(main, [extra]);
  const failures = [];
  const controller = Sequence.install(win, {
    sources: [{ key: "MAIN0001" }, { key: "SUPP0001", url: "zotero://attachment/supp" }],
    prepare(sources, done) { done("mapping rejected"); }, failed: message => failures.push(message),
  });
  await win.PDFViewerApplication.load(main);
  assert.equal(win.PDFViewerApplication.nativeLoads, 0);
  assert.deepEqual(failures, ["mapping rejected"]);
  await controller.dispose();
  assert.equal(main.destroyed, 1);
  assert.equal(extra.destroyed, 1);
});

test("disposing an iframe also destroys a main task still pending before load", async () => {
  const main = documentFixture("main", 2);
  const win = windowFixture(main, []);
  const controller = Sequence.install(win, { sources: [{ key: "MAIN0001" }], prepare: () => {} });
  await controller.dispose();
  assert.equal(main.destroyed, 1);
});

function hostFixture() {
  const items = new Map();
  const reports = [];
  const writes = [];
  const commits = [];
  const saves = [];
  const noteAnnotations = [];
  const readAloudErrors = [];
  const readAloudCalls = [];
  const notifications = [];
  let nextID = 20;
  const attachment = (id, key, role) => ({
    id, key, libraryID: 1, parentID: 100, parentItemID: 100, deleted: false,
    metadata: { materialId: `material-${id}`, role, current: true },
    isPDFAttachment: () => true, isEditable: () => true,
    getField: () => role.toLowerCase(),
    getFilePathAsync: async () => "E:/fixture/" + key + ".pdf",
    getAnnotations: () => Array.from(items.values()).filter(item => item.parentID === id && item.isAnnotation?.()),
    getAttachmentLastPageIndex() { return this.lastPage ?? 0; },
    setAttachmentLastPageIndex(page) { this.lastPage = page; },
    getAttachmentLastReadAloudPosition() { return this.lastReadAloudPosition ?? null; },
    async setAttachmentLastReadAloudPosition(position) { this.lastReadAloudPosition = structuredClone(position); },
  });
  const annotation = (id, key, parentID, pageIndex) => ({
    id, key, parentID, libraryID: 1,
    data: { id: key, position: { pageIndex, rects: [[1, 2, 3, 4]] }, sortIndex: `${String(pageIndex).padStart(5, "0")}|000000|00000`, type: "highlight", pageLabel: "i", text: "source text", color: "#ffff00" },
    isAnnotation: () => true, isEditable: () => true,
    async eraseTx() { items.delete(id); },
  });
  const main = attachment(1, "MAIN0001", "MAIN");
  const supplement = attachment(2, "SUPP0001", "SUPPLEMENT");
  for (const item of [main, supplement, annotation(11, "MAINANN1", 1, 0), annotation(12, "SUPPANN1", 2, 0)]) items.set(item.id, item);
  const outer = { document: emitter(), SupplPDFSequence: Sequence, Promise };
  const readerRealmResets = [];
  const manager = {
    _annotations: [], _unsavedAnnotations: new Map(), _savingInProgress: false,
    _onSave: async () => {}, _applyChanges(changes) {
      for (const [id, entry] of changes) this._unsavedAnnotations.set(id, entry);
    },
    _triggerSaving() {},
  };
  const internal = {
    _type: "pdf",
    _annotationManager: manager,
    _state: { primaryViewState: { pageIndex: 0, scale: "page-width" }, readOnly: false, readAloudState: { popupOpen: false } },
    _enableReadAloud: true,
    _readAloudManager: { active: false },
    _primaryView: {
      _iframe: { style: {} }, destroy() {},
      async setReadAloudState(state) { if (!state.popupOpen) this._readAloudJumpButton.hide(); },
    },
    disableSplitView() {},
    toggleReadAloudPopup(popupOpen) {
      if (!this._enableReadAloud) return;
      readAloudCalls.push(popupOpen);
      this._readAloudManager.active = false;
      this._state.readAloudState = { popupOpen };
      this._primaryView.setReadAloudState(this._state.readAloudState).catch(error => readAloudErrors.push(error.message));
    },
    async _setReadingMode() {},
    _updateState(state) { Object.assign(this._state, state); },
    setAnnotations(entries) {
      manager._annotations = manager._annotations.filter(entry => !entries.some(update => update.id === entry.id)).concat(entries);
    },
    unsetAnnotations(ids) { manager._annotations = manager._annotations.filter(entry => !ids.includes(entry.id)); },
    setReadOnly(value) { this._state.readOnly = value; }, setErrorMessage(message) { this.errorMessage = message; },
    reload() {
      const mainDoc = documentFixture("main", 2);
      const suppDoc = documentFixture("supplement", 3);
      const win = windowFixture(mainDoc, [suppDoc], doc => this.onNativeLoad?.(doc));
      const iframe = { style: {} };
      win.frameElement = iframe;
      this._primaryView = {
        _iframe: iframe, _iframeWindow: win, _viewState: this._state.primaryViewState,
        _pageLabelsPromise: this.labelsPromise || Promise.resolve(), destroy() {},
      };
      outer.document.emit("webviewerloaded", { detail: { source: win } });
      queueMicrotask(() => { void win.PDFViewerApplication.load(mainDoc); });
    },
  };
  const host = {
    itemID: 1, _instanceID: "reader-instance", _initPromise: Promise.resolve(), annotationItemIDs: [11],
    _internalReader: internal, _iframeWindow: outer,
    _window: { ZoteroContextPane: { activeEditor: { getCurrentInstance: () => ({ focus() {}, insertAnnotations: entries => noteAnnotations.push(entries) }) } } },
    async _getAnnotation(item) { return structuredClone(item.data); },
    async _setState(state) { host.mainState = structuredClone(state); },
    async _getState() { return { pageIndex: main.getAttachmentLastPageIndex(), scale: "page-width" }; },
    async reload() { internal.reload(); },
    uninit() { this._isUninitialized = true; },
    close() { this.uninit(); },
    _dataURLtoBlob(value) { return { image: value }; },
    setAnnotations() {}, transferFromPDF() { throw new Error("PDF transfer reached"); },
  };
  const zotero = {
    Items: {
      get: id => items.get(id), getAsync: async id => items.get(id),
      getByLibraryAndKey: (libraryID, key) => Array.from(items.values()).find(item => item.libraryID === libraryID && item.key === key),
    },
    API: { getLibraryPrefix: () => "library" },
    Annotations: {
      async saveFromJSON(attachment, json, options) {
        saves.push({ parentID: attachment.id, json: structuredClone(json), options });
        let item = zotero.Items.getByLibraryAndKey(attachment.libraryID, json.key);
        if (!item) { item = annotation(nextID++, json.key, attachment.id, json.position.pageIndex); items.set(item.id, item); }
        item.data = structuredClone(json);
        return item;
      },
      async saveCacheImage(item, blob) { item.image = blob; },
    },
    Notifier: { Queue: class {}, commit: async queue => commits.push(queue), trigger: (...args) => notifications.push(args) },
    Notes: { AUTO_SYNC_DELAY: 3000 },
    QuickCopy: {
      annotationsToNote: entries => ({ entries }), getNoteFormat: () => ({ mode: "export", id: "both" }),
      unserializeSetting: value => value,
      getContentFromItems: (items, format, callback) => callback({ string: `${format.id}\r\nlocal-pages` }, true),
    },
    Translators: { TRANSLATOR_ID_MARKDOWN_AND_RICH_TEXT: "both", TRANSLATOR_ID_NOTE_MARKDOWN: "markdown", TRANSLATOR_ID_NOTE_HTML: "html" },
    Promise: { delay: () => new Promise(resolve => setImmediate(resolve)) },
    logError: error => reports.push(error.message),
  };
  const context = {
    module: { exports: {} }, SupplPDFSequence: Sequence, SupplSDTSequence: require("../addon/content/sdt-sequence.js"),
    Zotero: zotero, Components: { utils: { waiveXrays: value => value, cloneInto: value => {
      if (value && typeof value === "object" && "outline" in value && value.outline === null) readerRealmResets.push(value);
      return value;
    } },
      interfaces: { nsISupportsPRBool: {}, nsIAppStartup: { eAttemptQuit: 1 } } },
    PathUtils: { join: path.win32.join, parent: path.win32.dirname },
    IOUtils: {
      readJSON: async () => { throw Object.assign(new Error("missing"), { name: "NotFoundError" }); },
      makeDirectory: async () => {}, writeJSON: async (file, value) => writes.push({ file, value: structuredClone(value) }),
    },
    Services: { obs: { addObserver() {}, removeObserver() {} }, startup: { quit() {} },
      scriptloader: { loadSubScript(uri, win) { assert.equal(uri, "chrome://zotero-suppl/content/pdf-sequence.js"); win.SupplPDFSequence = Sequence; } } },
    setTimeout, clearTimeout,
  };
  zotero.Utilities = { Internal: { quit: restart => context.Services.startup.quit(restart ? 3 : 1) } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../addon/content/reader.js"), "utf8"), context);
  const app = { dataDir: "E:\\mock-reader", metadata: item => item.metadata, report: message => reports.push(message),
    t: (message, args) => global.SupplL10n.t(message, args, "zh-CN"),
    fileErrors: new Map(), requireFiles: App.prototype.requireFiles };
  const service = new context.module.exports(app);
  return { service, host, main, supplement, items, manager, internal, saves, commits, writes, reports, noteAnnotations,
    readAloudErrors, readAloudCalls, notifications, annotation, zotero, readerRealmResets, io: context.IOUtils, services: context.Services };
}

function outlineFixture(internal) {
  const requests = [], nativeReload = internal.reload;
  const update = internal._updateState;
  internal._updateState = function (state) {
    update.call(this, state);
    if (this._state.outline === null) {
      assert.equal(this._state.primaryViewStats?.outlinePath, null, "Loading outline must clear the active bookmark path");
      assert.equal(this._state.secondaryViewStats?.outlinePath, null, "The secondary bookmark path must also be cleared");
    }
  };
  internal.reload = function () {
    nativeReload.call(this);
    const view = this._primaryView;
    view._outline = this._state.outline;
    view._onSetOutline = outline => { view._outline = outline; this._updateState({ outline }); };
    view._onSetOutline.apply = () => { throw new Error("Native outline callback cannot consume a privileged argument array"); };
    view.setSidebarView = async sidebar => {
      requests.push({ view, sidebar });
      if (sidebar === "outline" && !view._outline) {
        view._onSetOutline(await view._iframeWindow.PDFViewerApplication.pdfDocument.getOutline2());
      }
    };
  };
  return requests;
}

function textFixture(fixture) {
  const structure = (title, count) => ({ schemaVersion: "1.2.0", metadata: { processor: { type: "pdf", version: 14 } },
    catalog: { pages: Array.from({ length: count }, () => ({ rotation: 0, viewRect: [0, 0, 612, 792] })),
      outline: [{ title: "Heading", ref: [0] }] },
    content: [{ type: "paragraph", content: [{ type: "text", text: title,
      anchor: { pageRects: [[0, 1, 2, 3, 4]] } }] }] });
  const main = structure("main text", 2), supplement = structure("supplement text", 3);
  class Mapper { constructor(value) { this.structure = value; } }
  fixture.internal._loadSDT = async () => ({ structure: main, mapper: new Mapper(main) });
  fixture.zotero.SDT = { getReader: async id => ({ materialize: async () => id === 1 ? main : supplement }) };
  return { main, supplement };
}

test("attaching waits for queued secondary Reading Mode initialization before closing overlays, workers and the split", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  const outer = host._iframeWindow;
  Object.assign(host._window, emitter());
  outer.document.readyState = "interactive";
  outer.createReader = () => internal;
  host._iframe = { contentWindow: outer };
  const events = [];
  let resolveMode, resolveInitialized, renderRootReady = false;
  const initialized = new Promise(resolve => { resolveInitialized = resolve; });
  internal._readingModeQueue = new Promise(resolve => { resolveMode = resolve; }).then(() => {
    internal._secondarySDTView = { initializedPromise: initialized, destroy() {
      assert.equal(renderRootReady, true, "Native annotation render root must exist before unmount");
      events.push("overlay");
    } };
  });
  internal._secondaryView = { _iframeWindow: { PDFViewerApplication: { pdfLoadingTask: { async destroy() {
    assert.equal(internal._secondarySDTView, null, "Close the initialized text overlay before its PDF worker");
    events.push("worker");
  } } } } };
  internal._state.splitType = "horizontal";
  internal.disableSplitView = () => {
    internal._secondarySDTView?.destroy();
    internal._secondarySDTView = internal._secondaryView = null;
    internal._state.splitType = null;
    events.push("split");
  };
  internal._setReadingMode = async (primary, enabled) => {
    assert.equal(primary, false); assert.equal(enabled, false);
    internal._secondarySDTView.destroy();
    internal._secondarySDTView = null;
  };
  const opening = service.open(host, [main, supplement]);
  opening.catch(() => {});
  try {
    await new Promise(setImmediate); await new Promise(setImmediate);
    assert.deepEqual(events, [], "An outstanding native mode transition must finish before split cleanup");
    resolveMode(); await new Promise(setImmediate);
    assert.ok(internal._secondarySDTView);
    assert.deepEqual(events, [], "A created overlay must remain alive while its DOM is uninitialized");
    renderRootReady = true; resolveInitialized();
    await opening;
    assert.deepEqual(events, ["overlay", "worker", "split"]);
    assert.equal(internal._state.splitType, null);
  }
  finally {
    renderRootReady = true; resolveMode(); resolveInitialized();
    await opening.catch(() => {}); await service.shutdown();
  }
});

test("replacement keeps the old PDF iframe alive until its worker destruction finishes", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  let finishDestroy, destroys = 0, reloads = 0;
  const released = new Promise(resolve => { finishDestroy = resolve; });
  const oldView = internal._primaryView;
  oldView._iframeWindow = { PDFViewerApplication: { pdfLoadingTask: { destroy() {
    assert.equal(internal._primaryView, oldView, "The old iframe must survive while its asynchronous renderer is releasing");
    destroys++; return released;
  } } } };
  const nativeReload = internal.reload;
  internal.reload = function (...args) { reloads++; return nativeReload.apply(this, args); };
  const opening = service.open(host, [main, supplement]); opening.catch(() => {});
  try {
    await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(destroys, 1);
    assert.equal(reloads, 0, "Native reload must not remove an iframe whose worker is still releasing");
    finishDestroy();
    const session = await opening;
    assert.equal(reloads, 1); assert.notEqual(internal._primaryView, oldView);
    assert.equal(session.sequence.numPages, 5);
  }
  finally { finishDestroy(); await opening.catch(() => {}); await service.shutdown(); }
});

test("overlapping reload requests replace the iframe only for the newest generation", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  let reloads = 0, release;
  const nativeReload = internal.reload;
  internal.reload = function (...args) { reloads++; return nativeReload.apply(this, args); };
  const session = await service.open(host, [main, supplement]);
  const doc = [...session.controllers][0].composite.sources[1].doc;
  const destroy = doc.loadingTask.destroy, held = new Promise(resolve => { release = resolve; });
  doc.loadingTask.destroy = () => held.then(destroy);
  const first = internal.reload(), second = internal.reload();
  try {
    await new Promise(setImmediate);
    assert.equal(reloads, 1);
    release(); await Promise.all([first, second]); await session.ready;
    assert.equal(reloads, 2, "Only the newest pending reload may create the next native view");
    assert.equal(session.controllers.size, 1);
  }
  finally { release(); await Promise.allSettled([first, second]); await service.shutdown(); }
});

test("closing during annotation flush cancels a held reload before it creates another iframe", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  let reloads = 0, releaseWorker, releaseFlush;
  const nativeReload = internal.reload;
  internal.reload = function (...args) { reloads++; return nativeReload.apply(this, args); };
  const session = await service.open(host, [main, supplement]);
  const doc = [...session.controllers][0].composite.sources[1].doc;
  const destroy = doc.loadingTask.destroy, held = new Promise(resolve => { releaseWorker = resolve; });
  doc.loadingTask.destroy = () => held.then(destroy);
  const reloading = internal.reload();
  await new Promise(setImmediate);
  session.flush = () => new Promise(resolve => { releaseFlush = resolve; });
  const closing = session.close({ reload: false });
  try {
    assert.ok(session.closing); assert.equal(session.closed, undefined);
    releaseWorker(); await reloading;
    assert.equal(reloads, 1, "A closing session must not start another native PDF iframe");
  }
  finally { releaseWorker(); releaseFlush(); await closing; await service.shutdown(); }
});

test("a native reload exception rejects the current readiness and allows cleanup", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  let fail = false, timer;
  const nativeReload = internal.reload;
  internal.reload = function (...args) {
    if (fail) throw new Error("Native reload failed");
    return nativeReload.apply(this, args);
  };
  const session = await service.open(host, [main, supplement]);
  try {
    fail = true; await host.reload();
    await assert.rejects(Promise.race([session.ready, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Readiness remained pending")), 1000);
    })]), /Native reload failed/);
    assert.equal(session.pendingLoad, false);
    assert.equal(internal._state.readOnly, true);
  }
  finally { fail = false; clearTimeout(timer); await service.shutdown(); }
});

test("restoring the main PDF recreates a warm EchoRead outer document after preserving native source state", async () => {
  const { service, host, main, supplement, internal, zotero } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  zotero.Listening4Reading = {};
  const restored = { itemID: main.id, tabID: "restored-main" };
  service.reopenHost = async previous => {
    assert.equal(previous, host);
    assert.equal(service.sessions.size, 0);
    assert.equal(internal._state.readOnly, false);
    assert.equal(internal._state.primaryViewState.pageIndex, main.getAttachmentLastPageIndex());
    assert.ok(internal._annotationManager._annotations.every(annotation => annotation.id === "MAINANN1"));
    return restored;
  };
  await session.close();
  assert.equal(session.reopenedHost, restored);
  await service.shutdown();
});

test("EchoRead reload recreates the outer document once using normal continuous opening", async () => {
  const { service, host, main, supplement, internal, zotero } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  const documents = Array.from(session.controllers).flatMap(controller => controller.composite.sources.map(source => source.doc));
  internal._onChangeViewState({ pageIndex: 4, scale: "page-width" }, true);
  const replacement = { itemID: main.id, tabID: "new-tab" };
  let opens = 0, closes = 0;
  zotero.Listening4Reading = {};
  zotero.Reader = { _readers: [host], async open(id, location, options) {
    opens++;
    assert.equal(host._isUninitialized, true);
    assert.equal(id, main.id);
    assert.equal(options.supplSingle, undefined);
    assert.equal(options.tabIndex, 2);
    assert.equal(options.allowDuplicate, true);
    return replacement;
  } };
  host.tabID = "old-tab";
  host._window.Zotero_Tabs = { selectedID: host.tabID, _getTab: () => ({ tabIndex: 2 }) };
  const close = host.close;
  host.close = async () => { closes++; await close(); zotero.Reader._readers.splice(0, 1); };
  const reloading = host.reload();
  assert.equal(host.reload(), reloading);
  assert.equal(await reloading, replacement);
  assert.equal(session.reopenedHost, replacement);
  assert.equal(session.savedState.sourceKey, supplement.key);
  assert.equal(session.savedState.localPage, 2);
  assert.equal(opens, 1); assert.equal(closes, 1);
  assert.equal(service.sessions.size, 0);
  assert.ok(documents.every(document => document.destroyed === 1));
  await service.shutdown({ reload: false });
});

test("EchoRead reload keeps the current reader when a source is missing and permits a retry", async () => {
  const { service, host, main, supplement, zotero } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  zotero.Listening4Reading = {};
  let opens = 0;
  service.reopenHost = async () => { opens++; return { itemID: main.id }; };
  const path = supplement.getFilePathAsync;
  supplement.getFilePathAsync = async () => false;
  await assert.rejects(host.reload(), /文件缺失/);
  assert.equal(opens, 0); assert.equal(service.sessions.get(host), session);
  assert.notEqual(session.closed, true);
  supplement.getFilePathAsync = path;
  await host.reload(); assert.equal(opens, 1);
  await service.shutdown({ reload: false });
});

test("closing or quitting during EchoRead reload validation prevents another outer document", async () => {
  for (const route of ["close", "quit"]) {
    const { service, host, main, supplement, zotero } = hostFixture();
    const session = await service.open(host, [main, supplement]);
    zotero.Listening4Reading = {};
    let release;
    main.getFilePathAsync = () => new Promise(resolve => { release = resolve; });
    service.reopenHost = () => { throw new Error("Closed reader was reopened"); };
    const reloading = host.reload();
    if (route === "close") await session.close({ reload: false });
    else service.quitting = Promise.resolve();
    release("E:/fixture/MAIN0001.pdf");
    await assert.rejects(reloading, /closed during reload/);
    await service.shutdown({ reload: false });
  }
});

test("cancellation during native saving does not let EchoRead reload close or reopen another document", async () => {
  for (const route of ["quit", "inactive", "close"]) {
    const { service, host, main, supplement, manager, zotero } = hostFixture();
    const session = await service.open(host, [main, supplement]);
    zotero.Listening4Reading = {};
    let release, started, closes = 0, opens = 0;
    const saving = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    manager._triggerSaving = async () => { started(); await gate; manager._unsavedAnnotations.clear(); };
    zotero.Reader = { _readers: [host], async open() { opens++; return {}; } };
    const close = host.close;
    host.close = async () => { closes++; await close(); zotero.Reader._readers.splice(0, 1); };
    const reloading = host.reload();
    await saving;
    let closing;
    if (route === "quit") service.quitting = Promise.resolve();
    else if (route === "inactive") service.app.active = false;
    else closing = host.close();
    release();
    await assert.rejects(reloading, /closed during reload/);
    if (closing) await closing;
    assert.equal(opens, 0);
    assert.equal(closes, route === "close" ? 1 : 0);
    if (route !== "close") {
      assert.notEqual(host._isUninitialized, true);
      assert.notEqual(session.closed, true);
      assert.equal(service.sessions.get(host), session);
    }
    await service.shutdown({ reload: false });
  }
});

test("native aloud position saves to its own source even while the viewport shows another PDF and resumes globally", async () => {
  const { service, host, main, supplement, internal, writes, io } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  const position = { pageIndex: 3, rects: [[10, 20, 30, 40]] };
  internal._onChangeViewState({ pageIndex: 0, scale: "page-width", lastReadAloudPosition: position }, true);
  await session.flush();
  assert.equal(main.getAttachmentLastReadAloudPosition(), null);
  assert.deepEqual(supplement.getAttachmentLastReadAloudPosition(), { ...position, pageIndex: 1 });
  assert.ok(!("lastReadAloudPosition" in host.mainState));
  const saved = writes.at(-1).value;
  assert.equal(saved.sourceKey, main.key);
  assert.deepEqual(saved.readAloud, { sourceKey: supplement.key, position: { ...position, pageIndex: 1 } });
  await session.close({ reload: false });
  io.readJSON = async () => structuredClone(saved);
  const reopened = await service.open(host, [main, supplement]);
  assert.deepEqual(JSON.parse(JSON.stringify(internal._state.readAloudState.savedPosition)), position);
  assert.deepEqual(JSON.parse(JSON.stringify(internal._state.primaryViewState.lastReadAloudPosition)), position);
  assert.equal(internal._state.primaryViewState.pageIndex, 0);
  internal._onChangeViewState({ pageIndex: 0, lastReadAloudPosition: { pageIndex: 5 } }, true);
  assert.match(internal.errorMessage, /Invalid/);
  internal._onChangeViewState({ pageIndex: 2, lastReadAloudPosition: null }, true);
  await reopened.flush();
  assert.equal(supplement.getAttachmentLastReadAloudPosition(), null);
  assert.equal(main.getAttachmentLastReadAloudPosition(), null);
  await service.shutdown();
});

test("the session loads every source SDT and refuses a text catalog with a different PDF page count", async () => {
  const fixture = hostFixture(), { service, host, main, supplement, internal, zotero } = fixture;
  const text = textFixture(fixture);
  const session = await service.open(host, [main, supplement]);
  const result = await internal._loadSDT();
  assert.equal(result.structure.catalog.pages.length, 5);
  assert.equal(result.structure.content[1].content[0].anchor.pageRects[0][0], 2);
  assert.equal(result.mapper.structure, result.structure);
  await host.reload(); await session.ready;
  zotero.SDT.getReader = async () => ({ materialize: async () => text.main });
  await assert.rejects(internal._loadSDT(), /page counts disagree/);
  assert.equal(internal._sdt, null);
  await service.shutdown();
});

test("attaching waits for a native SDT load started on the original reader before installing the merged hook", async () => {
  const fixture = hostFixture(), { service, host, main, supplement, internal } = fixture;
  textFixture(fixture);
  const nativeLoad = internal._loadSDT;
  let finish;
  internal._sdtPromise = new Promise(resolve => { finish = resolve; }).then(async () => {
    internal._sdt = await nativeLoad();
    return internal._sdt;
  });
  const opening = service.open(host, [main, supplement]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(internal._loadSDT, nativeLoad);
  finish();
  await opening;
  const merged = await internal._loadSDT();
  assert.equal(merged.structure.content.length, 2);
  assert.equal(internal._sdt, merged);
  await service.shutdown();
});

test("closing a retained host waits for an already queued Reading Mode transition and removes its overlay", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  internal._setReadingMode = function (_primary, enabled) {
    this._readingModeQueue = Promise.resolve(this._readingModeQueue).then(() => {
      this._primarySDTView = enabled ? {} : null;
      this._state.primaryReadingModeEnabled = enabled;
    });
    return this._readingModeQueue;
  };
  void internal._setReadingMode(true, true);
  await session.close({ reload: false });
  assert.equal(session.closed, true);
  assert.equal(internal._primarySDTView, null);
  assert.equal(internal._state.primaryReadingModeEnabled, false);
  assert.equal(service.sessions.size, 0);
  await service.shutdown();
});

test("reload and close cancel pending native accessibility callbacks before releasing their PDF iframe", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  let cancelled = 0, scheduled = 0;
  const pending = () => { scheduled++; };
  pending.cancel = () => { cancelled++; };
  internal._primaryView.a11yRecordCurrentPage = pending;
  const old = internal._primaryView;
  await host.reload(); await session.ready;
  assert.equal(cancelled, 1);
  old.a11yRecordCurrentPage();
  assert.equal(scheduled, 0, "Late events on a discarded view must not schedule another callback");
  internal._primaryView.a11yRecordCurrentPage = pending;
  await session.close({ reload: false });
  assert.equal(cancelled, 2);
  internal._primaryView.a11yRecordCurrentPage();
  assert.equal(scheduled, 0);
  await service.shutdown();
});

test("new native readers defer early EchoRead warmup until the continuous view and SDT hook are ready", async () => {
  for (const initialState of ["loading", "interactive"]) {
  const fixture = hostFixture(), { service, host, main, supplement, internal } = fixture;
  textFixture(fixture);
  const outer = host._iframeWindow;
  Object.assign(host._window, emitter());
  outer.document.readyState = initialState;
  outer.createReader = () => internal;
  host._iframe = { contentWindow: outer };
  host._internalReader = host._iframeWindow = null;
  let initialized;
  host._initPromise = new Promise(resolve => { initialized = resolve; });
  const opening = service.open(host, [main, supplement]);
  outer.document.readyState = "interactive";
  host._window.emit("DOMContentLoaded", { target: outer.document });
  host._internalReader = outer.createReader();
  const warmed = host._internalReader._loadSDT();
  let completed = false;
  warmed.then(() => { completed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(completed, false);
  host._iframeWindow = outer;
  initialized();
  const session = await opening;
  const result = await warmed;
  assert.equal(result.structure.content.length, 2);
  assert.equal(result.structure.catalog.pages.length, 5);
  assert.equal(session.sequence.numPages, 5);
  await service.shutdown();
  }
});

test("a fresh native Reading Mode request can wait for merged text without blocking continuous attachment", async () => {
  const fixture = hostFixture(), { service, host, main, supplement, internal } = fixture;
  textFixture(fixture);
  const pages = [];
  internal._setReadingMode = function (primary, enabled) {
    const next = Promise.resolve(this._readingModeQueue).then(async () => {
      const baseView = this._primaryView;
      if (enabled) {
        const text = await this._loadSDT(); pages.push(text.structure.catalog.pages.length);
        baseView._iframe.style.visibility = "hidden";
        baseView._iframe.style.position = "absolute";
        this._primarySDTView = { initializedPromise: Promise.resolve() };
      }
      else this._primarySDTView = null;
      this._state.primaryReadingModeEnabled = enabled;
    });
    this._readingModeQueue = next.catch(() => {});
    return next;
  };
  const outer = host._iframeWindow;
  Object.assign(host._window, emitter()); outer.document.readyState = "loading";
  outer.createReader = () => internal; host._iframe = { contentWindow: outer };
  host._internalReader = host._iframeWindow = null;
  let initialized;
  host._initPromise = new Promise(resolve => { initialized = resolve; });
  const opening = service.open(host, [main, supplement]); opening.catch(() => {});
  outer.document.readyState = "interactive";
  host._window.emit("DOMContentLoaded", { target: outer.document });
  host._internalReader = outer.createReader();
  const oldIframe = internal._primaryView._iframe;
  const mode = internal._setReadingMode(true, true); mode.catch(() => {});
  await new Promise(setImmediate);
  assert.deepEqual(pages, [], "The early native request must wait for the merged structure");
  host._iframeWindow = outer; initialized();
  try {
    const session = await opening;
    await mode;
    assert.equal(session.sequence.numPages, 5);
    assert.deepEqual(pages, [5]);
    assert.equal(internal._state.primaryReadingModeEnabled, true);
    assert.notEqual(internal._primaryView._iframe, oldIframe);
    assert.deepEqual(oldIframe.style, {}, "An early transition must not capture the obsolete base PDF view");
    assert.equal(internal._primaryView._iframe.style.visibility, "hidden");
    assert.equal(internal._primaryView._iframe.style.position, "absolute");
  }
  finally { await service.shutdown(); }
});

test("warm EchoRead hosts flush native changes and reopen once at the same tab index before attaching", async () => {
  const fixture = hostFixture(), replacement = hostFixture();
  const { service, host, main, supplement, manager, zotero } = fixture;
  zotero.Listening4Reading = {};
  zotero.Reader = { _readers: [host] };
  host.tabID = "old-tab";
  host._title = "Paper";
  host._window.Zotero_Tabs = { selectedID: "another-tab", getTabInfo: () => ({ id: "another-tab" }),
    _getTab: id => { assert.equal(id, host.tabID); return { tabIndex: 1 }; } };
  manager._unsavedAnnotations.set("pending", {});
  let flushed = false, closed = false, opens = 0;
  manager._triggerSaving = async () => { flushed = true; manager._unsavedAnnotations.clear(); };
  host._flushState = async () => { assert.equal(flushed, true); };
  host.close = () => { assert.equal(flushed, true); closed = true; host.uninit(); zotero.Reader._readers.splice(0, 1); };
  const session = await service.open(host, [main, supplement], async (id, location, options) => {
    opens++;
    assert.equal(closed, true);
    assert.equal(id, main.id);
    assert.deepEqual(JSON.parse(JSON.stringify(location)), { pageIndex: 0 });
    assert.deepEqual(JSON.parse(JSON.stringify(options)), { title: "Paper", openInWindow: false,
      allowDuplicate: true, tabIndex: 1, openInBackground: true });
    assert.ok(Object.hasOwn(options, "tabID"));
    assert.equal(options.tabID, undefined, "The reopened native reader must override any closed tab ID");
    zotero.Reader._readers.push(replacement.host);
    return replacement.host;
  });
  assert.equal(opens, 1);
  assert.equal(session.host, replacement.host);
  assert.equal(session.sequence.numPages, 5);
  await service.shutdown({ reload: false });
});

function delayedReadingSettings(items) {
  const values = new Map(), rows = new Set(), statements = [], errors = [];
  let release, began;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { began = resolve; });
  for (const item of items) {
    item.getAttachmentLastPageIndex = () => values.get(item.id) ?? null;
    item.setAttachmentLastPageIndex = function (page) {
      const promise = (async () => {
        const current = this.getAttachmentLastPageIndex();
        if (current === page) return false;
        const insert = current === null;
        statements.push({ itemID: this.id, page, insert });
        began();
        await gate;
        if (insert && rows.has(this.id)) throw new Error("UNIQUE constraint failed: syncedSettings.setting, syncedSettings.libraryID");
        rows.add(this.id);
        values.set(this.id, page);
        return true;
      })();
      promise.catch(error => errors.push(error.message));
      return promise;
    };
  }
  return { values, statements, errors, started, release: () => release() };
}

test("continuous attach leaves closed read aloud alone until PDFView controls exist", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, readAloudErrors, readAloudCalls } = fixture;
  try {
    await service.open(host, [main, supplement]);
    assert.deepEqual(readAloudErrors, []);
    assert.deepEqual(readAloudCalls, []);
  }
  finally { await service.shutdown(); }
});

test("continuous attach still stops active read aloud in an already initialized PDFView", async () => {
  const { service, host, main, supplement, internal, readAloudCalls, readAloudErrors } = hostFixture();
  let hidden = 0;
  internal._primaryView._readAloudJumpButton = { hide() { hidden++; } };
  internal._state.readAloudState.popupOpen = true;
  internal._readAloudManager.active = true;
  try {
    await service.open(host, [main, supplement]);
    assert.equal(internal._readAloudManager.active, false);
    assert.equal(hidden, 1);
    assert.deepEqual(readAloudCalls, [false]);
    assert.deepEqual(readAloudErrors, []);
  }
  finally { await service.shutdown(); }
});

test("reading state writes serialize first settings inserts across reader sessions and shutdown waits", async () => {
  const fixture = hostFixture();
  const second = hostFixture();
  const { service, host, main, supplement } = fixture;
  const firstSession = await service.open(host, [main, supplement]);
  const secondSession = await service.open(second.host, [main, supplement]);
  const settings = delayedReadingSettings([main]);
  for (const native of [host, second.host]) {
    native._setState = async state => {
      // Zotero 10.0.7 Reader._setState calls this async setter without awaiting it.
      main.setAttachmentLastPageIndex(state.pageIndex);
      native.mainState = structuredClone(state);
    };
  }
  firstSession.setState({ pageIndex: 0, scale: "page-width" });
  secondSession.setState({ pageIndex: 1, scale: "page-width" });
  await settings.started;
  let finished = false;
  const closing = service.shutdown().then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  const waited = !finished;
  settings.release();
  await closing;
  assert.equal(waited, true, "Shutdown returned while synced settings were still being written");
  assert.equal(settings.statements.filter(statement => statement.insert).length, 1);
  assert.deepEqual(settings.errors, []);
  assert.equal(main.getAttachmentLastPageIndex(), 1);
  assert.equal(fixture.writes[fixture.writes.length - 1].value.localPage, 1);
  assert.equal(service.sessions.size, 0);
});

test("supplement reading positions await sequential source-local writes before flush completes", async () => {
  const { service, host, main, supplement } = hostFixture();
  const session = await service.open(host, [main, supplement]);
  const settings = delayedReadingSettings([supplement]);
  session.setState({ pageIndex: 2, scale: "page-width" });
  session.setState({ pageIndex: 3, scale: "page-width" });
  await settings.started;
  let finished = false;
  const flushing = session.flush().then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  const waited = !finished;
  settings.release();
  await flushing;
  try {
    assert.equal(waited, true, "Flush returned before the supplemental synced setting write completed");
    assert.equal(settings.statements.filter(statement => statement.insert).length, 1);
    assert.deepEqual(settings.errors, []);
    assert.equal(supplement.getAttachmentLastPageIndex(), 1);
    assert.equal(main.getAttachmentLastPageIndex(), 0);
  }
  finally { await service.shutdown(); }
});

test("native tab close retains the iframe until worker cleanup and captures the selected tab", async () => {
  const { service, host, main, supplement } = hostFixture();
  Object.assign(host._window, emitter());
  host.tabID = "managed-tab";
  let nativeClose;
  host._window.Zotero_Tabs = {
    selectedID: host.tabID,
    close(ids) {
      if (ids.includes("zotero-pane")) throw new Error("Cannot close the library tab");
      nativeClose = ids; host.uninit(); return ids;
    },
  };
  const originalClose = host._window.Zotero_Tabs.close;
  const session = await service.open(host, [main, supplement]);
  assert.throws(() => host._window.Zotero_Tabs.close([host.tabID, "zotero-pane"]), /library tab/);
  assert.equal(session.closed, undefined);
  const extra = Array.from(session.controllers)[0].composite.sources[1].doc.loadingTask;
  const destroy = extra.destroy;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  extra.destroy = async () => { await gate; return destroy(); };
  const closing = host._window.Zotero_Tabs.close("");
  host._window.Zotero_Tabs.selectedID = "other-tab";
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nativeClose, undefined);
  assert.equal(host._isUninitialized, undefined);
  release();
  await closing;
  assert.deepEqual(Array.from(nativeClose), ["managed-tab"]);
  assert.equal(host._isUninitialized, true);
  assert.equal(session.cleanupErrors.length, 0);
  await service.shutdown();
  assert.equal(host._window.Zotero_Tabs.close, originalClose);
});

test("Zotero 11 mixed tab close follows a moved continuous reader and releases both window hooks", async () => {
  const { service, host, main, supplement } = hostFixture(), first = host._window;
  Object.assign(first, emitter());
  const calls = [], second = emitter();
  const native = (ids, options) => calls.push([Array.from(ids), options]);
  first.Zotero_Tabs = { close: native, isLibraryTab: () => false };
  second.Zotero_Tabs = { close: native, isLibraryTab: id => id.startsWith("library-") };
  host.tabID = "original";
  host.moveToWindow = function (win) { this._window = win; return this.tabID = "moved"; };
  const move = host.moveToWindow;
  try {
    const session = await service.open(host, [main, supplement]);
    assert.equal(host.moveToWindow(second), "moved");
    first.Zotero_Tabs.close(["original"]);
    first.emit("unload", {});
    assert.equal(first.Zotero_Tabs.close, native);
    second.Zotero_Tabs.close(["library-1"]);
    assert.ok(!session.closed);
    const ids = ["library-2", "moved"], options = { skipHistory: true };
    const closing = second.Zotero_Tabs.close(ids, options);
    ids.length = 0;
    assert.equal(calls.length, 2);
    await closing;
    assert.ok(session.closed);
    assert.equal(host.moveToWindow, move);
    assert.deepEqual(calls[2], [["library-2", "moved"], options]);
    second.emit("unload", {});
    assert.equal(service.windowRestores.size, 0);
    assert.equal(second.Zotero_Tabs.close, native);
  } finally { await service.shutdown(); }
});

test("Zotero 11 reopens a pinned last reader in the same window without closing it", async () => {
  const { service, host, zotero } = hostFixture();
  host.tabID = "old";
  zotero.Reader = { _readers: [host] };
  const pins = [];
  host._window.Zotero_Tabs = { selectedID: "old", isLibraryTab: () => false,
    _getTab: () => ({ tabIndex: 0, tab: { pinned: true } }), setPinned: (...args) => pins.push(args),
    close(id, opts) {
      assert.equal(id, "old"); assert.ok(opts.skipHistory && opts.skipWindowClose);
      zotero.Reader._readers.pop();
    } };
  try {
    await service.reopenHost(host, async (id, location, options) => {
      assert.equal(options.window, host._window);
      assert.equal(options.tabIndex, 0);
      assert.equal(options.openInBackground, false);
      return { tabID: "new" };
    });
    assert.deepEqual(pins, [["new", true]]);
  } finally { await service.shutdown(); }
});

test("window close waits for cleanup and unregisters the native standalone reader exactly once", async () => {
  for (const route of ["script", "event", "repeat-host"]) {
    const { service, host, main, supplement } = hostFixture();
    Object.assign(host._window, emitter());
    let unregistered = 0;
    host._onClose = () => { unregistered++; };
    host._window.close = () => { host._window.closed = true; };
    host.close = function () { this.uninit(); this._window.close(); this._onClose(); };
    const session = await service.open(host, [main, supplement]);
    const task = Array.from(session.controllers)[0].composite.sources[1].doc.loadingTask;
    const destroy = task.destroy;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    task.destroy = async () => { await gate; return destroy(); };
    const closing = route === "script" ? host._window.close() : host.close();
    const repeated = route === "repeat-host" ? host.close() : null;
    if (route === "event") host._window.emit("close", { preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(host._window.closed, undefined);
    assert.equal(unregistered, 0);
    release(); await closing;
    await repeated;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(host._window.closed, true);
    assert.equal(host._isUninitialized, true);
    assert.equal(unregistered, 1);
    assert.equal(service.sessions.size, 0);
    await service.shutdown();
  }
});

test("disabling continuous reading restores the native main document while application shutdown does not reload", async () => {
  for (const reload of [true, false]) {
    const { service, host, main, supplement, internal } = hostFixture();
    let reloads = 0;
    const nativeReload = host.reload;
    host.reload = async function () { reloads++; return nativeReload.call(this); };
    const session = await service.open(host, [main, supplement]);
    assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 5);
    reloads = 0;
    await service.shutdown({ reload });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(session.closed, true);
    assert.equal(service.sessions.size, 0);
    assert.equal(reloads, reload ? 1 : 0);
    if (reload) assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 2);
  }
});

test("quit preparation finishes before renewed quit and keeps the reader usable if another observer cancels", async () => {
  const { service, host, main, supplement, internal, services } = hostFixture();
  let quits = 0, registrations = 0;
  const quitFlags = [];
  services.startup.quit = flags => { quitFlags.push(flags); quits++; };
  services.obs.addObserver = () => { registrations++; };
  const session = await service.open(host, [main, supplement]);
  const request = () => ({ data: false, QueryInterface() { return this; } });
  const task = Array.from(session.controllers)[0].composite.sources[1].doc.loadingTask;
  const destroy = task.destroy;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  task.destroy = async () => { await gate; return destroy(); };
  const extra = { ...supplement, id: 3, key: "ADDED001" };
  const metadata = service.app.metadata;
  service.app.metadata = item => item === extra
    ? { ...metadata(supplement), materialId: "00000000-0000-4000-8000-000000000003" } : metadata(item);
  const replacing = assert.rejects(service.open(host, [main, supplement, extra]), /closing for application quit/);
  const first = request();
  service.quitObserver.observe(first);
  assert.equal(first.data, true);
  const preparing = service.quitting;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(quits, 0);
  assert.equal(service.quitWatching, true);
  const repeated = request();
  service.quitObserver.observe(repeated);
  assert.equal(repeated.data, true);
  assert.equal(service.quitting, preparing);
  await assert.rejects(service.open({ ...host }, [main, supplement]), /closing for application quit/);
  assert.equal(service.sessions.size, 1);
  release();
  await preparing;
  await replacing;
  assert.equal(quits, 1);
  assert.equal(service.sessions.size, 0);
  assert.equal(service.quitWatching, false);
  assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 2);
  await service.open(host, [main, supplement]);
  assert.equal(registrations, 1);
  const cancelled = request(); cancelled.data = true;
  service.quitObserver.observe(cancelled);
  assert.equal(service.sessions.size, 1);
  assert.equal(quits, 1);
  service.quitObserver.observe(request(), "quit-application-requested", "restart");
  await service.quitting;
  assert.equal(quits, 2);
  assert.deepEqual(quitFlags, [1, 3]);
  await service.shutdown();
});

test("host annotation saves, deletes, note export and external notifications preserve supplemental parent and local page", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, internal, manager, saves, commits, items, noteAnnotations } = fixture;
  const session = await service.open(host, [main, supplement]);
  assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 5);
  assert.equal(manager._annotations.find(annotation => annotation.id === "SUPPANN1").position.pageIndex, 2);
  assert.notEqual(manager._onSave, undefined);
  assert.equal(manager._onSave, internal._onSaveAnnotations);
  const displayed = structuredClone(manager._annotations.find(annotation => annotation.id === "SUPPANN1"));
  displayed.comment = "saved in supplement";
  await manager._onSave([displayed]);
  assert.equal(saves[0].parentID, 2);
  assert.equal(saves[0].json.position.pageIndex, 0);
  assert.equal(saves[0].json.sortIndex, "00000|000000|00000");
  assert.equal(saves[0].options.notifierData.instanceID, host._instanceID);
  assert.equal(displayed.position.pageIndex, 2);
  assert.equal(commits.length, 1);
  internal._onAddToNote([displayed]);
  assert.equal(noteAnnotations[0][0].attachmentItemID, 2);
  assert.equal(noteAnnotations[0][0].position.pageIndex, 0);
  const transfer = new Map();
  internal._onSetDataTransferAnnotations({ setData: (type, data) => transfer.set(type, data) }, [displayed], false);
  assert.equal(JSON.parse(transfer.get("zotero/annotation"))[0].attachmentItemID, 2);
  assert.equal(JSON.parse(transfer.get("zotero/annotation"))[0].position.pageIndex, 0);
  assert.equal(transfer.get("text/plain"), "markdown\nlocal-pages");
  assert.equal(transfer.get("text/html"), "html\nlocal-pages");
  items.get(12).data.comment = "external update";
  await service.notify("modify", "item", [12], {});
  assert.equal(manager._annotations.find(annotation => annotation.id === "SUPPANN1").comment, "external update");
  assert.equal(manager._annotations.find(annotation => annotation.id === "SUPPANN1").position.pageIndex, 2);
  manager._annotations = manager._annotations.filter(annotation => annotation.id !== "SUPPANN1");
  await internal._onDeleteAnnotations(["SUPPANN1"]);
  assert.equal(items.has(12), false);
  assert.equal(session.annotationSources.get("SUPPANN1"), 2);
  await service.shutdown();
});

test("source validation rejects cross-file highlights and annotation reparenting while ordinary annotations stay editable", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, manager, internal, saves, items } = fixture;
  const session = await service.open(host, [main, supplement]);
  const across = { id: "NEW00001", position: { pageIndex: 1, rects: [[0, 0, 1, 1]], nextPageRects: [[1, 1, 2, 2]] } };
  assert.throws(() => manager._applyChanges(new Map([[across.id, across]])), /different PDFs/);
  assert.equal(manager._unsavedAnnotations.size, 0);
  assert.equal(internal._state.readOnly, false);
  internal.rotatePages();
  host.transferFromPDF();
  assert.equal(internal._state.readOnly, false);
  const moved = { ...manager._annotations.find(annotation => annotation.id === "SUPPANN1"), position: { pageIndex: 0 }, sortIndex: "00000|000000|00000" };
  assert.throws(() => manager._applyChanges(new Map([[moved.id, moved]])), /moved between/);
  items.get(12).parentID = 1;
  await assert.rejects(session.saveAnnotations([manager._annotations.find(annotation => annotation.id === "SUPPANN1")]), /does not belong/);
  assert.equal(saves.length, 0);
  await assert.rejects(session.deleteAnnotations(["SUPPANN1"]), /does not match/);
  assert.equal(items.has(12), true);
  await service.shutdown();
});

test("supplement reading state writes its source key and local page without changing the main last page", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, internal, writes } = fixture;
  const session = await service.open(host, [main, supplement]);
  internal._onChangeViewState({ pageIndex: 4, scale: "page-width", top: 10, scrollMode: 3 }, true);
  await session.writeState();
  assert.equal(supplement.getAttachmentLastPageIndex(), 2);
  assert.equal(main.getAttachmentLastPageIndex(), 0);
  assert.equal(host.mainState, undefined);
  assert.equal(writes[0].value.sourceKey, "SUPP0001");
  assert.equal(writes[0].value.localPage, 2);
  assert.equal(writes[0].value.viewState.pageIndex, 2);
  assert.equal(writes[0].value.viewState.scrollMode, 0);
  const documents = Array.from(session.controllers).map(controller => controller.composite.sources.map(source => source.doc)).flat();
  await service.shutdown();
  assert.equal(service.sessions.size, 0);
  assert.ok(documents.every(doc => doc.destroyed === 1));
  assert.equal(internal._state.primaryViewState.pageIndex, 0);
  assert.equal(managerFind(fixture, "MAINANN1").position.pageIndex, 0);
  assert.equal(managerFind(fixture, "SUPPANN1"), undefined);
});

function managerFind(fixture, key) { return fixture.manager._annotations.find(annotation => annotation.id === key); }

test("attaching to an existing reader flushes its main-local batch before replacing native callbacks", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, manager } = fixture;
  let nativeSaved;
  manager._unsavedAnnotations.set("MAINANN1", structuredClone(fixture.items.get(11).data));
  manager._onSave = async entries => {
    await new Promise(resolve => setTimeout(resolve, 5));
    nativeSaved = entries;
  };
  manager._triggerSaving = async function () {
    if (!this._unsavedAnnotations.size || this._savingInProgress) return;
    this._savingInProgress = true;
    const entries = Array.from(this._unsavedAnnotations.values());
    this._unsavedAnnotations.clear();
    await this._onSave(entries);
    this._savingInProgress = false;
  };
  await service.open(host, [main, supplement]);
  assert.equal(nativeSaved.length, 1);
  assert.equal(nativeSaved[0].position.pageIndex, 0);
  assert.equal(fixture.saves.length, 0);
  await service.shutdown();
});

test("continuous attachment waits for native PDF initialization before releasing a pending outline view", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  const document = documentFixture("main", 2), win = windowFixture(document, []);
  win.PDFViewerApplication.pdfDocument = document;
  let initialize;
  const initialized = new Promise(resolve => { initialize = resolve; });
  Object.assign(internal._primaryView, { initializedPromise: initialized, _iframeWindow: win });
  document.loadingTask.destroy = async () => { document.destroyed++; win.PDFViewerApplication.pdfDocument = null; };
  const errors = [];
  const outline = (async () => {
    await initialized;
    await win.PDFViewerApplication.initializedPromise;
    await win.PDFViewerApplication.pdfDocument.getOutline2();
  })().catch(error => errors.push(error.message));
  const opening = service.open(host, [main, supplement]);
  for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate);
  const destroyedBeforeInitialization = document.destroyed;
  initialize();
  await opening;
  await outline;
  await service.shutdown({ reload: false });
  assert.equal(destroyedBeforeInitialization, 0);
  assert.deepEqual(errors, []);
});

test("an already selected outline loads on the replacement PDF view without switching sidebar tabs", async () => {
  const { service, host, main, supplement, internal, readerRealmResets } = hostFixture();
  const stale = [{ title: "old main outline", items: [] }], requests = outlineFixture(internal);
  internal._state.sidebarView = "outline";
  internal._state.outline = stale;
  internal._state.primaryViewStats = { pageIndex: 0, outlinePath: [0] };
  internal._state.secondaryViewStats = { outlinePath: [0] };
  const firstView = internal._primaryView;
  firstView._onSetOutline = outline => { internal._state.outline = outline; };
  let statsCancelled = 0;
  firstView._onChangeViewStats = stats => { internal._state.primaryViewStats = stats; };
  firstView._onChangeViewStats.cancel = () => statsCancelled++;
  const session = await service.open(host, [main, supplement]);
  assert.equal(readerRealmResets.length, 1, "Initial outline reset must cross into the reader realm");
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].view, internal._primaryView);
  assert.equal(requests[0].sidebar, "outline");
  assert.deepEqual(Array.from(internal._state.outline, item => item.title), ["main", "supplement"]);
  firstView._onSetOutline(stale);
  firstView._onChangeViewStats({ outlinePath: [0] });
  assert.equal(statsCancelled, 1);
  assert.equal(internal._state.primaryViewStats.outlinePath, null);
  assert.equal(internal._state.primaryViewStats.pageIndex, 0);
  assert.equal(internal._state.outline.length, 2, "A late response from the discarded view cannot replace the composite outline");
  const previous = internal._primaryView;
  await host.reload(); await session.ready; await new Promise(setImmediate);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].view, internal._primaryView);
  previous._onSetOutline(stale);
  assert.deepEqual(Array.from(internal._state.outline, item => item.title), ["main", "supplement"]);
  await service.shutdown({ reload: false });
});

test("quitting from the outline accepts Zotero 11's synchronous setSidebarView after restoring MAIN", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  outlineFixture(internal);
  internal._state.sidebarView = "outline";
  const reload = internal.reload;
  let opened = 0;
  internal.reload = function () {
    reload.call(this);
    this._primaryView.setSidebarView = name => {
      assert.equal(name, "outline");
      opened++;
    };
  };
  await service.open(host, [main, supplement]);
  await service.shutdown({ reload: true });
  assert.equal(service.sessions.size, 0);
  assert.equal(opened, 2);
});

test("restoring MAIN reloads its original outline and ignores a discarded native view response", async () => {
  const { service, host, main, supplement, internal, readerRealmResets } = hostFixture();
  const requests = outlineFixture(internal);
  internal._state.sidebarView = "outline";
  const session = await service.open(host, [main, supplement]);
  await new Promise(setImmediate);
  assert.deepEqual(Array.from(internal._state.outline, item => item.title), ["main", "supplement"]);
  await session.close(); await new Promise(setImmediate);
  assert.equal(readerRealmResets.length, 2, "Restoring MAIN must clone its outline reset into the native reader realm");
  assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 2);
  assert.equal(requests.length, 2);
  assert.deepEqual(Array.from(internal._state.outline, item => item.title), ["Heading"]);
  const previous = internal._primaryView, outline = internal._state.outline;
  internal.reload();
  previous._onSetOutline([{ title: "late previous MAIN", items: [] }]);
  assert.equal(internal._state.outline, outline);
  await service.shutdown({ reload: false });
});

test("reload destroys old workers, loads a new composite and reopens at the saved source-local page", async () => {
  const fixture = hostFixture();
  const { service, host, main, supplement, internal, writes, io } = fixture;
  let session = await service.open(host, [main, supplement]);
  const oldDocuments = Array.from(session.controllers).flatMap(controller => controller.composite.sources.map(source => source.doc));
  internal._onChangeViewState({ pageIndex: 4, scale: "page-width" }, true);
  await session.writeState();
  await host.reload();
  await session.ready;
  assert.equal(internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages, 5);
  assert.equal(internal._primaryView._viewState.pageIndex, 4);
  assert.ok(oldDocuments.every(doc => doc.destroyed === 1));
  await session.close({ reload: false });
  io.readJSON = async () => writes[writes.length - 1].value;
  session = await service.open(host, [main, supplement]);
  assert.equal(internal._primaryView._viewState.pageIndex, 4);
  assert.equal(session.sequence.at(4).pageIndex, 2);
  assert.equal(main.getAttachmentLastPageIndex(), 0);
  await service.shutdown();
});

test("a failed native main open rejects sequence startup instead of leaving it pending", async () => {
  const main = documentFixture("main", 2);
  const win = windowFixture(main, []);
  const failures = [];
  win.PDFViewerApplication.open = async () => { throw new Error("Invalid main PDF"); };
  const controller = Sequence.install(win, {
    sources: [{ key: "MAIN0001" }], prepare() {}, failed: reason => failures.push(reason),
  });
  await assert.rejects(win.PDFViewerApplication.open(), /Invalid main PDF/);
  assert.deepEqual(failures, ["Invalid main PDF"]);
  await controller.dispose();
});

test("worker cleanup failures are reported after all independent tasks are attempted", async () => {
  const main = documentFixture("main", 2);
  const extra = documentFixture("supplement", 3);
  extra.loadingTask.destroy = async () => { extra.destroyed++; throw new Error("worker cleanup rejected"); };
  const win = windowFixture(main, [extra]);
  const controller = Sequence.install(win, {
    sources: [{ key: "MAIN0001" }, { key: "SUPP0001", url: "zotero://attachment/supp" }],
    prepare(sources, done) { done(); },
  });
  await win.PDFViewerApplication.load(main);
  await assert.rejects(controller.dispose(), /cleanup failed/);
  assert.equal(main.destroyed, 1);
  assert.equal(extra.destroyed, 1);
});

test("sequence readiness waits for source-local page labels before annotations can resume", async () => {
  const { service, host, main, supplement, internal } = hostFixture();
  let resolveLabels;
  internal.labelsPromise = new Promise(resolve => { resolveLabels = resolve; });
  const nativeLoaded = new Promise(resolve => { internal.onNativeLoad = resolve; });
  let ready = false;
  const opening = service.open(host, [main, supplement]).then(value => { ready = true; return value; });
  const document = await nativeLoaded;
  assert.equal(document.numPages, 5);
  assert.equal(ready, false);
  resolveLabels();
  await opening;
  assert.equal(ready, true);
  await service.shutdown();
});

test("service refuses historical PDFs, repeated material identities and a wrong main host", async () => {
  const { service, host, main, supplement } = hostFixture();
  supplement.metadata.current = false;
  await assert.rejects(service.open(host, [main, supplement]), /current attachments/);
  supplement.metadata.current = true;
  supplement.metadata.materialId = main.metadata.materialId;
  await assert.rejects(service.open(host, [main, supplement]), /conflicts/);
  supplement.metadata.materialId = "material-2";
  await assert.rejects(service.open({ itemID: 2 }, [main, supplement]), /main PDF first/);
});

function* missingSources() {
  for (const count of [2, 5]) for (let index = 0; index < count; index++) {
    const fixture = hostFixture(), { main, supplement } = fixture;
    const sources = [main, supplement];
    for (let id = 3; id <= count; id++) {
      sources.push({ ...supplement, id, key: `SUPP000${id}`, attachmentFilename: `file-${id}.pdf`,
        metadata: { ...supplement.metadata, materialId: `material-${id}` } });
    }
    yield { ...fixture, sources, item: sources[index] };
  }
}

test("R12: missing files reject before native initialization or replacing an existing continuous session", async () => {
  for (const { service, host, main, supplement, sources, item } of missingSources()) {
    const path = item.getFilePathAsync, init = host._initPromise;
    const missing = new RegExp("文件缺失.*" + (item.attachmentFilename || item.getField("title")));
    let reads = 0;
    Object.defineProperty(host, "_initPromise", { configurable: true, get() { reads++; return new Promise(() => {}); } });
    item.getFilePathAsync = async () => false;
    await assert.rejects(service.open(host, sources), missing);
    assert.equal(reads, 0); assert.equal(service.sessions.size, 0);
    Object.defineProperty(host, "_initPromise", { configurable: true, value: init });
    item.getFilePathAsync = path;
    const session = await service.open(host, [main, supplement]);
    item.getFilePathAsync = async () => false;
    await assert.rejects(service.open(host, sources), missing);
    assert.equal(service.sessions.get(host), session);
    assert.notEqual(session.closed, true);
    item.getFilePathAsync = path;
    await service.shutdown();
  }
});

test("R12: a fresh missing source cancels its early reader hook without waiting for native initialization", async () => {
  for (const { service, host, internal, sources, item } of missingSources()) {
    const outer = host._iframeWindow;
    Object.assign(host._window, emitter());
    outer.document.readyState = "interactive";
    const create = outer.createReader = () => internal;
    host._iframe = { contentWindow: outer };
    host._internalReader = host._iframeWindow = null;
    let reads = 0;
    Object.defineProperty(host, "_initPromise", { configurable: true, get() { reads++; return new Promise(() => {}); } });
    item.getFilePathAsync = async () => false;
    await assert.rejects(service.open(host, sources), /文件缺失/);
    assert.equal(reads, 0); assert.equal(service.sessions.size, 0);
    assert.equal(outer.createReader, create);
    await service.shutdown();
  }
});
