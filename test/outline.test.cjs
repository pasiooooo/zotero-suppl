"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const Outline = require("../addon/content/outline.js");
const Sequence = require("../addon/content/pdf-sequence.js");

function heading(title, pageIndex, y, items = []) {
  return { title, items, expanded: false, location: { position: { pageIndex,
    ...(y === undefined ? {} : { rects: [[0, y, 0, y]] }) } } };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(setImmediate);

// Native OutlineView clearActive/setActive: reader.js 34731-34760, frozen local reference.
function clearActive(items) {
  for (const item of items || []) { item.active = false; if (item.items) clearActive(item.items); }
}
function setActive(outline, path) {
  let items = outline;
  for (let i = 0; i < path.length; i++) {
    const item = items?.[path[i]];
    if (!item) return;
    if (!item.expanded || i === path.length - 1) { item.active = true; return; }
    items = item.items || [];
  }
}
function needsActivation(outline, path) {
  let items = outline;
  for (let i = 0; i < path.length; i++) {
    const item = items?.[path[i]];
    if (!item) return false;
    if (!item.expanded || i === path.length - 1) return !!item.active;
    items = item.items || [];
  }
  return false;
}

function nativeSearch(items, query) {
  let containsActive = false;
  for (const item of items) {
    if (!query) {
      if ("expandedBak" in item) {
        if (item.expandedBak !== undefined) item.expanded = item.expandedBak; else delete item.expanded;
      }
      delete item.matched; delete item.childMatched; delete item.expandedBak;
      if (item.items?.length && nativeSearch(item.items, query)) { item.expanded = true; containsActive = true; }
      if (item.active) containsActive = true;
    } else {
      item.matched = item.title.toLowerCase().includes(query.toLowerCase()); item.childMatched = false;
      item.expandedBak = "expandedBak" in item ? item.expandedBak : item.expanded;
      if (item.items?.length) {
        delete item.expanded; nativeSearch(item.items, query);
        if (item.items.some(child => child.matched || child.childMatched)) { item.childMatched = true; item.expanded = true; }
      }
    }
  }
  return containsActive;
}

function readerFor(outline, { pageIndex = 0, top, secondaryPage = 5, resolve } = {}) {
  const calls = [], activations = [], originalResult = {};
  const makeView = (pageIndex, top) => ({ _iframeWindow: { PDFViewerApplication: {
    pdfDocument: {}, pdfViewer: { _location: { pageNumber: pageIndex + 1, top } }
  } }, _getPositionFromDestination: resolve });
  let renderedPath;
  const prototype = { _updateState(state, ...args) {
    calls.push({ receiver: this, state, args });
    this._state = { ...this._state, ...state };
    const key = this._state.primary ? "primaryViewStats" : "secondaryViewStats";
    const path = this._state[key]?.outlinePath;
    if (path !== renderedPath) {
      renderedPath = path;
      if (path && !needsActivation(this._state.outline, path)) {
        clearActive(this._state.outline); setActive(this._state.outline, path); activations.push([...path]);
        this._updateState({ outline: [...(this._state.outline || [])] });
      }
    }
    return originalResult;
  } };
  const reader = Object.assign(Object.create(prototype), {
    _type: "pdf", _lastViewPrimary: true,
    _state: { primary: true, outline, outlineQuery: "", primaryViewStats: { pageIndex }, secondaryViewStats: { pageIndex: secondaryPage },
      primaryViewState: { pageIndex, top }, secondaryViewState: { pageIndex: secondaryPage } },
    _primaryView: makeView(pageIndex, top), _secondaryView: makeView(secondaryPage)
  });
  return { reader, calls, activations, originalResult, prototype,
    move(pageIndex, top, primary = true, extra = {}) {
      const view = primary ? reader._primaryView : reader._secondaryView;
      view._iframeWindow.PDFViewerApplication.pdfViewer._location = { pageNumber: pageIndex + 1, top };
      return reader._updateState({ [primary ? "primaryViewStats" : "secondaryViewStats"]: { pageIndex, outlinePath: [0], ...extra } });
    }
  };
}

function toolbarFor(outline, { getDepth = () => 3, getLabel, styles = "" } = {}) {
  class Element {
    constructor(name) { this.name = name; this.attributes = new Map(); this.children = []; this.handlers = {}; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name); }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    append(child) { child.remove(); child.parentNode = this; this.children.push(child); }
    replaceChildren(...children) { for (const child of [...this.children]) child.remove(); for (const child of children) this.append(child); }
    remove() { if (this.parentNode) this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    after(node) { node.remove(); node.parentNode = this.parentNode; this.parentNode.children.splice(this.parentNode.children.indexOf(this) + 1, 0, node); }
  }
  const end = new Element("end"), head = new Element("head");
  let search = new Element("search"), observer;
  end.append(search);
  const document = { head, body: new Element("body"), querySelector: () => search,
    createElement: name => new Element(name), createElementNS: (_namespace, name) => new Element(name) };
  const scope = { document, MutationObserver: class {
    constructor(callback) { this.callback = callback; observer = this; }
    observe() {}
    disconnect() { this.disconnected = true; }
  } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../addon/content/outline.js"), "utf8"), scope);
  const fixture = readerFor(outline, { top: 900 });
  const restore = scope.SupplOutline.install(fixture.reader, styles, { getDepth, getLabel });
  return { fixture, restore, end, head, observer, get button() { return end.children[1]; },
    unmount() { search.remove(); search = null; observer.callback(); },
    remount() { search = new Element("search"); end.append(search); observer.callback(); } };
}

function textView(catalog, positions, { content = [], blocks = [], ranges = new Map() } = {}) {
  const window = { scrollY: 0, innerHeight: 200 }, reads = { ids: 0, blocks: 0, ranges: 0 };
  const elements = new Map(Object.entries(positions).map(([id, [top, height = 20]]) => [id, {
    dataset: { refPath: id.slice(4) }, getBoundingClientRect: () => ({ top: top - window.scrollY, height }),
  }]));
  const document = { body: { scrollHeight: 2000 }, scrollingElement: { scrollHeight: 2000 },
    getElementById(id) { reads.ids++; return elements.get(id); },
    querySelectorAll() { reads.blocks++; return blocks.map(id => elements.get(id)); },
  };
  return { _structure: { catalog: { outline: catalog, pages: [{}, {}] }, content }, _iframeWindow: window, _iframeDocument: document,
    toDisplayedRange(position) { reads.ranges++; return ranges.get(position.pageIndex); }, reads, elements };
}

test("Reading Mode follows text headings on the same PDF page and preserves manual collapse until text actually moves", () => {
  const catalog = [{ title: "Overview", ref: [0], children: [{ title: "Section", ref: [1], children: [{ title: "Detail", ref: [2] }] }] },
    { title: "Later", ref: [3] }];
  const outline = [{ title: "Overview", location: { href: "#sdt-0" }, items: [{ title: "Section", location: { href: "#sdt-1" },
    items: [{ title: "Detail", location: { href: "#sdt-2" } }] }] }, { title: "Later", location: { href: "#sdt-3" } }];
  const fixture = readerFor(outline, { top: 900 }), reader = fixture.reader;
  const view = textView(catalog, { "sdt-0": [0], "sdt-1": [80], "sdt-2": [100], "sdt-3": [400] });
  reader._primarySDTView = view; view._iframeWindow.scrollY = 120;
  const restore = Outline.install(reader, "", { getDepth: () => 1 });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0, 0]);
  assert.ok(outline[0].expanded && outline[0].items[0].expanded);
  outline[0].expanded = false; reader._updateState({ outline: [...reader._state.outline] });
  const lookups = view.reads.ids;
  for (let i = 0; i < 20; i++) reader._updateState({ primaryViewStats: { pageIndex: 0 } });
  assert.equal(view.reads.ids, lookups); assert.equal(outline[0].expanded, false);
  view._iframeWindow.scrollY = 125; reader._updateState({ primaryViewStats: { pageIndex: 0 } });
  assert.equal(outline[0].expanded, true);
  view._iframeWindow.scrollY = 410; reader._updateState({ primaryViewStats: { pageIndex: 0 } });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [1]);
  restore();
});

test("Reading Mode restores native source bookmarks, follows within crops, and supplies native scroll coordinates without changing source data", () => {
  const catalog = [{ title: "Overview", target: { position: { pageIndex: 0, rect: [10, 600, 10, 600] } },
    children: [{ title: "Detail", target: { position: { pageIndex: 0, rect: [10, 400, 10, 400] } } }] }];
  const before = JSON.stringify(catalog), outline = [{ title: "Overview", location: {}, items: [{ title: "Detail", location: {} }] }];
  const fixture = readerFor(outline), reader = fixture.reader;
  const view = textView(catalog, { "sdt-0": [0, 600] }, { content: [{ anchor: { pageRects: [[0, 0, 0, 100, 600]] } }], blocks: ["sdt-0"] });
  reader._primarySDTView = view; view._iframeWindow.scrollY = 210;
  const restore = Outline.install(reader);
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]);
  assert.deepEqual(outline[0].items[0].location.position, { pageIndex: 0, rects: [[10, 400, 10, 400]] });
  assert.deepEqual(outline[0].items[0].location.scrollCoords, [0, 200]);
  const scans = view.reads.blocks;
  reader._updateState({ primaryViewStats: { pageIndex: 0 } }); assert.equal(view.reads.blocks, scans);
  assert.equal(JSON.stringify(catalog), before);
  restore();
});

test("Reading Mode focus, native search restoration, reload and PDF return use each pane's actual view", () => {
  const catalog = [{ title: "Parent", ref: [0], children: [{ title: "Child", ref: [1] }] }, { title: "Later", ref: [2] }];
  const outline = [{ title: "Parent", location: { href: "#sdt-0" }, items: [{ title: "Child", location: { href: "#sdt-1" } }] },
    { title: "Later", location: { href: "#sdt-2" } }];
  const fixture = readerFor(outline), reader = fixture.reader;
  const primary = textView(catalog, { "sdt-0": [0], "sdt-1": [100], "sdt-2": [600] });
  const secondary = textView(catalog, { "sdt-0": [0], "sdt-1": [100], "sdt-2": [600] });
  reader._primarySDTView = primary; reader._secondarySDTView = secondary;
  primary._iframeWindow.scrollY = 110; secondary._iframeWindow.scrollY = 610;
  const restore = Outline.install(reader, "", { getDepth: () => 1 });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]);
  reader._updateState({ primary: false }); assert.deepEqual(reader._state.secondaryViewStats.outlinePath, [1]);
  const frozen = reader._state.secondaryViewStats.outlinePath;
  reader._updateState({ outlineQuery: "child" }); nativeSearch(outline, "child"); reader._updateState({ outline: [...outline] });
  secondary._iframeWindow.scrollY = 110; reader._updateState({ secondaryViewStats: { pageIndex: 0 } });
  assert.equal(reader._state.secondaryViewStats.outlinePath, frozen);
  reader._updateState({ outlineQuery: "" }); nativeSearch(outline, ""); reader._updateState({ outline: [...outline] });
  assert.deepEqual(reader._state.secondaryViewStats.outlinePath, [0, 0]);
  const rebuilt = textView(catalog, { "sdt-0": [0], "sdt-1": [100], "sdt-2": [150] });
  reader._secondarySDTView = rebuilt; rebuilt._iframeWindow.scrollY = 160;
  reader._updateState({ secondaryViewStats: { pageIndex: 0 } }); assert.deepEqual(reader._state.secondaryViewStats.outlinePath, [1]);
  reader._primarySDTView = null; reader._secondarySDTView = null;
  reader._updateState({ primary: true, outline: [heading("PDF", 0, 800, [heading("PDF child", 0, 700)])] });
  fixture.move(0, 650); assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]);
  restore();
});

test("Reading Mode synthetic material groups do not consume the configured PDF depth", () => {
  const catalog = [{ title: "main", ref: [0], supplGroup: true, children: [{ title: "Chapter", ref: [1], children: [{ title: "Section", ref: [2] }] }] }];
  const outline = [{ title: "main", location: { href: "#sdt-0" }, items: [{ title: "Chapter", location: { href: "#sdt-1" },
    items: [{ title: "Section", location: { href: "#sdt-2" } }] }] }];
  const fixture = readerFor(outline), reader = fixture.reader;
  reader._primarySDTView = textView(catalog, { "sdt-0": [0], "sdt-1": [200], "sdt-2": [400] });
  const restore = Outline.install(reader, "", { getDepth: () => 1 });
  assert.equal(outline[0].supplGroup, true); assert.equal(outline[0].expanded, true); assert.equal(outline[0].items[0].expanded, false);
  restore();
});

test("a mixed PDF and Reading Mode split restores the focused pane's outline and native destinations", () => {
  const pdf = [heading("PDF chapter", 0, 800, [heading("PDF section", 0, 700)])];
  const text = [{ title: "Text chapter", location: { href: "#sdt-0" }, items: [{ title: "Text section", location: { href: "#sdt-1" } }] }];
  const catalog = [{ title: "Text chapter", ref: [0], children: [{ title: "Text section", ref: [1] }] }];
  const fixture = readerFor(pdf, { top: 650 }), reader = fixture.reader, restore = Outline.install(reader);
  reader._baseViewOutline = pdf;
  reader._secondarySDTView = textView(catalog, { "sdt-0": [0], "sdt-1": [100] });
  reader._secondarySDTView._iframeWindow.scrollY = 110;
  reader._updateState({ outline: text }); assert.equal(reader._state.outline[0], pdf[0]);
  reader._updateState({ primary: false }); assert.equal(reader._state.outline[0], text[0]);
  assert.deepEqual(reader._state.secondaryViewStats.outlinePath, [0, 0]);
  reader._updateState({ outlineQuery: "section" }); nativeSearch(text, "section"); reader._updateState({ outline: [...text] });
  reader._updateState({ primary: true }); assert.equal(reader._state.outline[0], text[0], "Searching switched the corpus before native restoration");
  reader._updateState({ outlineQuery: "" }); nativeSearch(text, ""); reader._updateState({ outline: [...text] });
  assert.equal(reader._state.outline[0], pdf[0]); assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]);
  reader._updateState({ primary: false }); assert.equal(reader._state.outline[0], text[0]);
  restore();
});

test("the end of a reflowed document follows its last heading even when it cannot reach the viewport top", () => {
  const catalog = [0, 1, 2].map(index => ({ title: "Section " + index, ref: [index] }));
  const outline = catalog.map((item, i) => ({ title: item.title, location: { href: "#sdt-" + i } }));
  const fixture = readerFor(outline), reader = fixture.reader;
  const view = textView(catalog, { "sdt-0": [0], "sdt-1": [800], "sdt-2": [1850] });
  reader._primarySDTView = view; view._iframeWindow.scrollY = 1800;
  const restore = Outline.install(reader);
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [2]);
  view._iframeWindow.scrollY = 1500; reader._updateState({ primaryViewStats: {} });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [1]);
  view._iframeWindow.innerHeight = 500; reader._updateState({ primaryViewStats: {} });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [2]);
  view._iframeWindow.scrollY = 0; view._iframeWindow.innerHeight = 2100; reader._updateState({ primaryViewStats: {} });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0], "An unscrolled short document jumped to its last heading");
  restore();
});

test("missing or malformed text anchors and destroyed views preserve the native reader without resolving links", () => {
  const outline = [{ title: "Missing", location: { href: "#sdt-404" } },
    { title: "Remote", location: { href: "https://example.test/" } }, { title: "Malformed", location: { href: {} } }];
  const fixture = readerFor(outline), reader = fixture.reader;
  const view = textView([], {}); reader._primarySDTView = view;
  const restore = Outline.install(reader);
  assert.equal(reader._state.primaryViewStats.outlinePath, null);
  view._destroyed = true; view._iframeDocument.getElementById = () => { throw new Error("Dead document access"); };
  assert.doesNotThrow(() => reader._updateState({ primaryViewStats: {} }));
  restore();
});

test("background Reading Mode layouts cannot replace the focused pane's bookmark jump coordinates", () => {
  const catalog = [{ title: "Bookmark", target: { position: { pageIndex: 0, rect: [10, 400, 10, 400] } } }];
  const outline = [{ title: "Bookmark", location: {} }], fixture = readerFor(outline), reader = fixture.reader;
  const content = [{ anchor: { pageRects: [[0, 0, 0, 100, 600]] } }];
  reader._primarySDTView = textView(catalog, { "sdt-0": [0, 600] }, { content, blocks: ["sdt-0"] });
  reader._secondarySDTView = textView(catalog, { "sdt-0": [0, 1200] }, { content, blocks: ["sdt-0"] });
  const restore = Outline.install(reader);
  assert.deepEqual(outline[0].location.scrollCoords, [0, 200]);
  reader._updateState({ primary: false }); assert.deepEqual(outline[0].location.scrollCoords, [0, 400]);
  reader._updateState({ primary: true }); assert.deepEqual(outline[0].location.scrollCoords, [0, 200]);
  restore();
});

test("collapse uses the visible text position even before delayed native scroll stats arrive", () => {
  const outline = [{ title: "Parent", location: { href: "#sdt-0" }, items: [{ title: "Child", location: { href: "#sdt-1" } }] }];
  const catalog = [{ title: "Parent", ref: [0], children: [{ title: "Child", ref: [1] }] }];
  const ui = toolbarFor(outline), reader = ui.fixture.reader;
  const view = textView(catalog, { "sdt-0": [0], "sdt-1": [100] }); reader._primarySDTView = view;
  reader._updateState({ primaryViewStats: { pageIndex: 0 } });
  view._iframeWindow.scrollY = 110;
  ui.button.handlers.click();
  assert.equal(outline[0].expanded, false, "Delayed scroll stats reopened the user's collapse");
  assert.equal(ui.button.getAttribute("data-state"), "collapsed");
  reader._updateState({ primaryViewStats: { pageIndex: 0 } }); assert.equal(outline[0].expanded, false);
  ui.restore();
});

test("a native outline arrow records the visible text position without undoing its manual collapse", () => {
  const outline = [{ title: "Parent", location: { href: "#sdt-0" }, items: [{ title: "Child", location: { href: "#sdt-1" } }] }];
  const catalog = [{ title: "Parent", ref: [0], children: [{ title: "Child", ref: [1] }] }];
  const fixture = readerFor(outline), reader = fixture.reader;
  const view = textView(catalog, { "sdt-0": [0], "sdt-1": [100] }); reader._primarySDTView = view;
  const restore = Outline.install(reader);
  view._iframeWindow.scrollY = 110; outline[0].expanded = false;
  reader._updateState({ outline: [...outline] }); assert.equal(outline[0].expanded, false);
  reader._updateState({ primaryViewStats: { pageIndex: 0 } }); assert.equal(outline[0].expanded, false);
  view._iframeWindow.scrollY = 120; reader._updateState({ primaryViewStats: { pageIndex: 0 } });
  assert.equal(outline[0].expanded, true);
  restore();
});

test("index uses a deeper same-page heading and handles missing, cyclic and invalid positions", () => {
  const leaf = heading("Nested", 0), child = heading("Section", 0, undefined, [leaf]);
  const root = heading("Chapter", 0, undefined, [child]);
  const tree = [root, { title: "URL only", items: [], url: "https://example.invalid/" }, heading("Future", 9)];
  const index = Outline.buildIndex(tree);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0 }), [0, 0, 0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 9 }), [2]);
  assert.equal(Outline.findPath(index, { pageIndex: -1 }), null);
  assert.equal(Outline.findPath(index, { pageIndex: NaN }), null);
  assert.equal(Outline.findPath(Outline.buildIndex(null), { pageIndex: 0 }), null);
  leaf.items.push(root);
  assert.equal(Outline.buildIndex(tree).entries.length, 5);
});

test("indexed PDF Y positions follow the latest passed heading instead of jumping below the viewport", () => {
  const outline = [heading("Start", 0, 800, [heading("Upper", 0, 700), heading("Lower", 0, 300)]), heading("Next", 1, 700)];
  const index = Outline.buildIndex(outline);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 760 }), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 650 }), [0, 0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 250 }), [0, 1]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 800 }), [0, 1]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 650 }), [1]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 20 }), [1]);
  assert.equal(Outline.findPath(Outline.buildIndex([heading("Later", 3)]), { pageIndex: 0 }), null);
});

test("current position uses matching live PDF coordinates and never another page's saved top", () => {
  const view = { _iframeWindow: { PDFViewerApplication: { pdfViewer: { _location: { pageNumber: 4, top: 650 } } } } };
  assert.deepEqual(Outline.currentPosition({ pageIndex: 3 }, { pageIndex: 3, top: 700 }, view), { pageIndex: 3, y: 650 });
  assert.deepEqual(Outline.currentPosition({ pageIndex: 2 }, { pageIndex: 2, top: 600 }, view), { pageIndex: 2, y: 600 });
  assert.deepEqual(Outline.currentPosition({ pageIndex: 2 }, { pageIndex: 1, top: 900 }, view), { pageIndex: 2, y: undefined });
  assert.deepEqual(Outline.currentPosition({ position: { pageIndex: 2, rects: [[0, 300, 10, 400]] } }, null, view), { pageIndex: 2, y: 400 });
  assert.equal(Outline.currentPosition({}, null), null);
});

test("continuous PDF tracking follows a rounded viewport top even when the next page is more visible", () => {
  const viewer = { scrollMode: 0, spreadMode: 0, _location: { pageNumber: 6, top: 61 } };
  const view = { _iframeWindow: { PDFViewerApplication: { pdfViewer: viewer } } };
  const stats = { pageIndex: 6 }, delayed = { pageIndex: 6, top: 420 };
  const index = Outline.buildIndex([heading("Before", 5, 641), heading("End of page", 5, 60.45), heading("Next", 6, 500)]);
  const live = Outline.currentPosition(stats, delayed, view);
  assert.deepEqual(live, { pageIndex: 5, y: 61 });
  assert.deepEqual(Outline.findPath(index, live), [1]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 5, y: 60.8 }), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 6, y: 501 }), [1]);
  assert.deepEqual(Outline.currentPosition({ ...stats, top: 160 }, delayed, view), { pageIndex: 6, y: 160 });
  viewer.spreadMode = 1;
  assert.deepEqual(Outline.currentPosition(stats, delayed, view), { pageIndex: 6, y: 420 });
  viewer.spreadMode = 0; viewer.scrollMode = 1;
  assert.deepEqual(Outline.currentPosition(stats, delayed, view), { pageIndex: 6, y: 420 });
});

test("a disjoint right column does not take over halfway down the left column", () => {
  const section = (x, y) => ({ items: [], location: { position: { pageIndex: 1, rects: [[x, y - 9, x + 175, y]] } } });
  const index = Outline.buildIndex([section(40, 676.6), section(40, 240.4), section(320, 356), section(320, 331), heading("Next", 2, 580)]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 339 }), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 241 }), [1]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 339 }, [2]), [2]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 220 }, [2]), [3]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 1, y: 450 }, [3]), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 2, y: 732 }), [3]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 2, y: 501 }), [4]);
  const below = Outline.buildIndex([section(40, 200), section(320, 400), section(40, 90)]);
  assert.deepEqual(Outline.findPath(below, { pageIndex: 1, y: 88 }), [2]);
  assert.deepEqual(Outline.findPath(below, { pageIndex: 1, y: 88 }, [1]), [2]);
});

test("mouse and keyboard picks survive intermediate stats, retarget immediately and release on scroll or user input", () => {
  const handlers = new Map(), document = {
    addEventListener: (type, handler) => handlers.set(type, handler),
    removeEventListener: type => handlers.delete(type)
  }, scope = { document };
  vm.runInNewContext(fs.readFileSync(require.resolve("../addon/content/outline.js"), "utf8"), scope);
  const tree = [heading("First", 0, 700), heading("Middle", 0, 400), heading("Last", 0, 120)];
  const { reader, move } = readerFor(tree, { top: 650 });
  const view = reader._primaryView, viewer = view._iframeWindow.PDFViewerApplication.pdfViewer;
  const container = viewer.container = Object.assign(new EventTarget(), { scrollTop: 0, scrollLeft: 0 });
  view._iframeWindow = Object.assign(new EventTarget(), view._iframeWindow);
  const listeners = new Set();
  for (const target of [document, container, view._iframeWindow]) {
    for (const method of ["addEventListener", "removeEventListener"]) {
      const original = target[method].bind(target);
      target[method] = (name, callback, opts) => {
        if (method === "addEventListener") listeners.add(callback); else listeners.delete(callback);
        return original(name, callback, opts);
      };
    }
  }
  const attributes = new Map();
  const outline = Object.assign(new EventTarget(), {
    isConnected: true,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name)
  });
  const keyboardPath = () => attributes.has("data-suppl-outline-keyboard");
  const restore = scope.SupplOutline.install(reader);
  const path = () => reader._state.primaryViewStats.outlinePath;
  const pick = (index, key) => {
    const target = { closest: selector => selector === (key ? "#outlineView" : "#outlineView .title") ? outline : null };
    const event = { type: key ? "keydown" : "pointerdown", key, target, eventPhase: 1 };
    handlers.get(event.type)(event);
    clearActive(tree); tree[index].active = true;
    reader._updateState({ outline: [...tree] });
    event.eventPhase = 0;
  };
  pick(2);
  assert.equal(keyboardPath(), false);
  const selected = path();
  assert.equal(selected[0], 2);
  for (const top of [610, 530, 395, 305, 185]) {
    move(0, top); assert.strictEqual(path(), selected); assert.equal(tree[2].active, true);
  }
  pick(1, "ArrowUp");
  assert.equal(keyboardPath(), true);
  outline.dispatchEvent(new Event("pointerover"));
  assert.equal(keyboardPath(), true, "scrolling past a parked pointer must not take over");
  move(0, 150); assert.equal(path()[0], 1, "the new pick must supersede the old destination");
  container.scrollTop = 325; container.dispatchEvent(new Event("scrollend"));
  move(0, 401); assert.equal(path()[0], 1);
  container.scrollTop += 400; move(0, 119); assert.equal(path()[0], 2);
  pick(0); move(0, 199); assert.equal(path()[0], 0);
  assert.equal(keyboardPath(), false);
  view._iframeWindow.dispatchEvent(new Event("wheel"));
  move(0, 302); assert.equal(path()[0], 1);
  const steady = path();
  move(0, 245); assert.strictEqual(path(), steady, "scrolling within a heading should not re-run the native activation effect");
  pick(1);
  handlers.get("pointerdown")({ type: "pointerdown", target: { closest: () => null } });
  move(0, 100); assert.equal(path()[0], 2, "a toolbar page jump should also cancel a no-op selection");
  pick(0, "ArrowUp");
  outline.dispatchEvent(new Event("pointermove"));
  assert.equal(keyboardPath(), false);
  pick(1, "ArrowDown");
  assert.equal(keyboardPath(), true);
  outline.dispatchEvent(new Event("focusout"));
  assert.equal(keyboardPath(), false);
  reader._updateState({ outlineQuery: "last" });
  nativeSearch(tree, "last"); reader._updateState({ outline: [...tree] });
  move(0, 90);
  reader._updateState({ outlineQuery: "" });
  nativeSearch(tree, ""); reader._updateState({ outline: [...tree] });
  assert.equal(path()[0], 2, "clearing a search must not revive the previous keyboard destination");
  pick(0, "ArrowUp");
  reader._updateState({ outline: [heading("Other", 0, 500), heading("New", 0, 360)] });
  assert.equal(path()[0], 1, "a replaced document must not inherit an in-flight pick");
  restore();
  assert.equal(keyboardPath(), false);
  assert.equal(listeners.size, 0);
});

test("install expands ancestors before the native update and keeps receiver, extra arguments, result and source stats", () => {
  const leaf = heading("Leaf", 0, 700), child = heading("Child", 0, 750, [leaf]), parent = heading("Parent", 0, 800, [child]);
  const fixture = readerFor([parent], { top: 650 }), restore = Outline.install(fixture.reader);
  assert.equal(parent.expanded, true); assert.equal(child.expanded, true); assert.equal(leaf.active, true);
  const patch = { primaryViewStats: { pageIndex: 0, outlinePath: [0], canCopy: true } }, extra = { nativeArgument: true };
  const result = fixture.reader._updateState(patch, true, extra);
  assert.equal(result, fixture.originalResult);
  const call = fixture.calls.at(-1);
  assert.equal(call.receiver, fixture.reader); assert.deepEqual(call.args, [true, extra]);
  assert.equal(call.state.primaryViewStats.canCopy, true); assert.deepEqual(patch.primaryViewStats.outlinePath, [0]);
  assert.deepEqual(fixture.reader._state.primaryViewStats.outlinePath, [0, 0, 0]);
  restore(); assert.equal(Object.hasOwn(fixture.reader, "_updateState"), false);
});

test("repeat stats reuse the index and path while a manual collapse survives until a real position change", () => {
  let locationReads = 0;
  const child = heading("Child", 0, 700), position = child.location;
  Object.defineProperty(child, "location", { get() { locationReads++; return position; } });
  const parent = heading("Parent", 0, 800, [child]);
  const fixture = readerFor([parent], { top: 650 }), restore = Outline.install(fixture.reader);
  const reads = locationReads, path = fixture.reader._state.primaryViewStats.outlinePath;
  for (let i = 0; i < 100; i++) fixture.move(0, 650);
  assert.equal(locationReads, reads, "Scroll stats walked the outline again");
  assert.equal(fixture.reader._state.primaryViewStats.outlinePath, path);
  parent.expanded = false; fixture.reader._updateState({ outline: [...fixture.reader._state.outline] });
  for (let i = 0; i < 5; i++) fixture.move(0, 650);
  assert.equal(parent.expanded, false);
  fixture.move(0, 640); assert.equal(parent.expanded, true);
  restore();
});

test("native search freezes path and expansion through its two-stage clear, then follows the new position", () => {
  const first = heading("First", 0, 800, [heading("First child", 0, 700)]);
  const second = heading("Second", 1, 800, [heading("Second child", 1, 700)]);
  const unrelated = heading("Other", 9, 800, [heading("Search target", 9, 700)]);
  const fixture = readerFor([first, second, unrelated], { top: 650 }), reader = fixture.reader;
  const restore = Outline.install(reader, "", { getDepth: () => 1 }), frozen = reader._state.primaryViewStats.outlinePath;
  reader._updateState({ outlineQuery: "target" }); nativeSearch(reader._state.outline, "target"); reader._updateState({ outline: [...reader._state.outline] });
  fixture.move(1, 650);
  assert.equal(reader._state.primaryViewStats.outlinePath, frozen);
  assert.notEqual(second.expanded, true); assert.equal(second.expandedBak, false);
  reader._updateState({ outlineQuery: "" }); fixture.move(1, 640);
  assert.equal(reader._state.primaryViewStats.outlinePath, frozen, "Query clear ran before native expandedBak restoration");
  assert.notEqual(second.expanded, true); assert.equal("expandedBak" in second, true);
  nativeSearch(reader._state.outline, ""); reader._updateState({ outline: [...reader._state.outline] });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [1, 0]); assert.equal(second.expanded, true);
  assert.equal(second.items[0].active, true); assert.equal(unrelated.expanded, false);
  assert.equal("expandedBak" in second, false); assert.equal("matched" in unrelated, false);
  restore();
});

test("inactive secondary stats do not expand another section and native primary focus selects the displayed path", () => {
  const first = heading("First", 0, undefined, [heading("Child", 0)]), second = heading("Second", 5, undefined, [heading("Child 2", 5)]);
  const fixture = readerFor([first, second]), reader = fixture.reader, restore = Outline.install(reader);
  second.expanded = false; reader._updateState({ outline: [...reader._state.outline] });
  const primaryPath = reader._state.primaryViewStats.outlinePath;
  fixture.move(5, undefined, false);
  assert.equal(reader._state.primaryViewStats.outlinePath, primaryPath); assert.equal(second.expanded, false);
  reader._lastViewPrimary = true; reader._updateState({ primary: false });
  assert.deepEqual(reader._state.secondaryViewStats.outlinePath, [1, 0]); assert.equal(second.expanded, true);
  assert.equal(second.items[0].active, true); restore();
});

test("named and composite destinations resolve once in their PDF view realm and update the native path", async () => {
  const pending = deferred(), calls = [];
  const child = { title: "Composite child", items: [], location: { dest: "suppl:1:section" } };
  const nested = { title: "Nested", items: [{ title: "Same destination", items: [], location: { dest: "suppl:1:section" } }], location: { dest: "suppl:1:section" } };
  const parent = heading("Material", 0, undefined, [child, nested]);
  const fixture = readerFor([parent], { top: 650, resolve(dest) { calls.push({ receiver: this, dest }); return pending.promise; } });
  const restore = Outline.install(fixture.reader); await flush();
  assert.equal(calls.length, 1); assert.equal(calls[0].receiver, fixture.reader._primaryView);
  for (let i = 0; i < 20; i++) fixture.move(0, 650);
  assert.equal(calls.length, 1);
  pending.resolve({ pageIndex: 0, x: 12, y: 700 }); await flush();
  assert.deepEqual(fixture.reader._state.primaryViewStats.outlinePath, [0, 1, 0]);
  assert.equal(nested.expanded, true); assert.equal(nested.items[0].active, true);
  assert.equal(child.location.position, undefined, "Destination caching rewrote the native outline data");
  fixture.move(0, 600); await flush(); assert.equal(calls.length, 1); restore();
});

test("real CompositeDocument getOutline2 placeholders keep the page fast path and use XYZ or one-time native Fit coordinates", async () => {
  const raw = [{ title: "main", dest: [0, { name: "Fit" }], items: [
    { title: "Methods", dest: [0, { name: "XYZ" }, 0, 700, null], items: [
      { title: "Subheading", dest: [0, { name: "XYZ" }, 0, 650, null], items: [] }
    ] },
    { title: "Null Y", dest: [1, { name: "XYZ" }, 0, null, null], items: [] },
    { title: "Actual zero Y", dest: [0, { name: "XYZ" }, 0, 0, null], items: [] }
  ] }];
  const outline = await Sequence.CompositeDocument.prototype.getOutline2.call({ getOutline: async () => raw });
  assert.deepEqual(outline[0].location.position.rects, [[0, 0, 0, 0]]);
  const index = Outline.buildIndex(outline);
  assert.equal(index.entries[0].position.pageIndex, 0); assert.equal(index.entries[0].position.y, undefined);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 750 }), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 680 }), [0, 0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 600 }), [0, 0, 0]);
  assert.equal(index.entries.find(entry => entry.item.title === "Actual zero Y").position.y, 0);
  const calls = [];
  const fixture = readerFor(outline, { top: 680, resolve(dest) {
    calls.push(dest); return Promise.resolve({ pageIndex: dest[0], x: 0, y: 800 });
  } });
  const restore = Outline.install(fixture.reader); await flush();
  assert.deepEqual(fixture.reader._state.primaryViewStats.outlinePath, [0, 0]);
  assert.equal(calls.length, 2); assert.ok(calls.some(dest => dest[1].name === "Fit"));
  assert.ok(calls.some(dest => dest[1].name === "XYZ" && dest[3] === null));
  for (let i = 0; i < 10; i++) fixture.move(0, 600);
  await flush(); assert.equal(calls.length, 2);
  assert.deepEqual(outline[0].location.position.rects, [[0, 0, 0, 0]], "Following changed CompositeDocument's original metadata");
  restore();
});

test("a replaced outline ignores old destination results and an empty or asynchronously arriving outline is safe", async () => {
  const pending = new Map([["old", deferred()], ["new", deferred()]]), calls = [];
  const fixture = readerFor(null, { resolve(dest) { calls.push(dest); return pending.get(dest).promise; } });
  const reader = fixture.reader, restore = Outline.install(reader);
  assert.equal(reader._state.primaryViewStats.outlinePath, null);
  const old = heading("Old", 0, undefined, [{ title: "Old dest", items: [], location: { dest: "old" } }]);
  reader._updateState({ outline: [old] }); await flush();
  const fresh = heading("New", 0, undefined, [{ title: "New dest", items: [], location: { dest: "new" } }]);
  reader._updateState({ outline: [fresh] }); await flush();
  pending.get("old").resolve({ pageIndex: 99, y: 600 }); await flush();
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0]);
  pending.get("new").resolve({ pageIndex: 0, y: 600 }); await flush();
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]); assert.deepEqual(calls, ["old", "new"]);
  reader._updateState({ outline: [] }); assert.equal(reader._state.primaryViewStats.outlinePath, null);
  restore();
});

test("a destination completed during native search is cached without activation and resumes only after outline restoration", async () => {
  const pending = deferred(), parent = heading("Parent", 0, undefined,
    [{ title: "Search target", items: [], location: { dest: "resolve-me" } }]);
  const fixture = readerFor([parent], { top: 650, resolve: () => pending.promise }), reader = fixture.reader;
  const restore = Outline.install(reader); await flush();
  reader._updateState({ outlineQuery: "target" }); nativeSearch(reader._state.outline, "target"); reader._updateState({ outline: [...reader._state.outline] });
  const frozen = reader._state.primaryViewStats.outlinePath, calls = fixture.calls.length;
  pending.resolve({ pageIndex: 0, x: 0, y: 700 }); await flush();
  assert.equal(fixture.calls.length, calls, "Destination resolution rerendered the search");
  assert.equal(reader._state.primaryViewStats.outlinePath, frozen);
  reader._updateState({ outlineQuery: "" }); fixture.move(0, 650);
  assert.equal(reader._state.primaryViewStats.outlinePath, frozen);
  nativeSearch(reader._state.outline, ""); reader._updateState({ outline: [...reader._state.outline] });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]); assert.equal(parent.items[0].active, true);
  restore();
});

test("restore before a queued destination begins avoids native resolver work and all later updates", async () => {
  let resolves = 0;
  const parent = heading("Parent", 0, undefined, [{ title: "Queued", items: [], location: { dest: "queued" } }]);
  const fixture = readerFor([parent], { resolve() { resolves++; return Promise.resolve({ pageIndex: 0, y: 700 }); } });
  const restore = Outline.install(fixture.reader), calls = fixture.calls.length;
  restore(); await flush();
  assert.equal(resolves, 0); assert.equal(fixture.calls.length, calls);
});

test("same-array child replacement and PDF view reload rebuild paths without reusing another document's destinations", async () => {
  let calls = 0;
  const parent = heading("Parent", 0, undefined, [heading("Old child", 0)]);
  const fixture = readerFor([parent], { resolve() { calls++; return Promise.resolve({ pageIndex: 0, y: 700 }); } });
  const reader = fixture.reader, restore = Outline.install(reader);
  parent.items[0] = heading("Replacement", 3);
  reader._updateState({ outline: reader._state.outline });
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0]);
  parent.items[0] = { title: "New named child", items: [], location: { dest: "same-name" } };
  reader._updateState({ outline: reader._state.outline }); await flush(); assert.equal(calls, 1);
  reader._primaryView._iframeWindow.PDFViewerApplication.pdfDocument = {};
  fixture.move(0); await flush(); assert.equal(calls, 2);
  restore();
});

test("restore cancels pending destinations and removes only the owned stylesheet while respecting wrappers installed later", async () => {
  const styleNodes = [], removed = [];
  const document = { head: { append(node) { styleNodes.push(node); } }, createElement(tag) {
    return { tag, attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, remove() { removed.push(this); } };
  } };
  const scope = { document }; vm.runInNewContext(fs.readFileSync(require.resolve("../addon/content/outline.js"), "utf8"), scope);
  const pending = deferred(), parent = heading("Parent", 0, undefined, [{ title: "Unresolved", items: [], location: { dest: "later" } }]);
  const fixture = readerFor([parent], { resolve: () => pending.promise }), reader = fixture.reader;
  const css = ".outline-view .children { border-inline-start: 1px solid gray; }";
  const restore = scope.SupplOutline.install(reader, css);
  assert.equal(scope.SupplOutline.install(reader, "same.css"), restore); assert.equal(styleNodes.length, 1);
  assert.equal(styleNodes[0].tag, "style"); assert.equal(styleNodes[0].textContent, css);
  const ours = reader._updateState, later = function (...args) { return Reflect.apply(ours, this, args); };
  reader._updateState = later; await flush(); restore(); restore();
  assert.equal(reader._updateState, later); assert.deepEqual(removed, [styleNodes[0]]);
  const before = fixture.calls.length; pending.resolve({ pageIndex: 0, y: 700 }); await flush();
  assert.equal(fixture.calls.length, before, "Destination completion updated a restored reader");
  parent.expanded = false; fixture.move(0); assert.equal(parent.expanded, false);
});

test("the margin above the first heading retains its section and later positions choose deeper headings", () => {
  const outline = [heading("Overview", 0, 728, [heading("Introduction", 0, 612, [heading("Details", 0, 432)])])];
  const index = Outline.buildIndex(outline);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 792 }), [0]);
  assert.deepEqual(Outline.findPath(index, { pageIndex: 0, y: 400 }), [0, 0, 0]);
});

test("native exceptions, own descriptors and foreign receivers are preserved by install and restore", () => {
  const reader = { _type: "pdf", _state: { outline: [], primaryViewStats: {} } }, error = new Error("native failure");
  let fail = false;
  const original = function (state) { if (fail) throw error; return this === reader ? state : "foreign"; };
  Object.defineProperty(reader, "_updateState", { value: original, writable: true, configurable: true, enumerable: false });
  const descriptor = Object.getOwnPropertyDescriptor(reader, "_updateState"), restore = Outline.install(reader);
  assert.equal(reader._updateState.call({}, {}), "foreign"); fail = true;
  assert.throws(() => reader._updateState({}), caught => caught === error);
  restore(); assert.deepEqual(Object.getOwnPropertyDescriptor(reader, "_updateState"), descriptor);
  assert.equal(Outline.install({ _type: "epub" })(), undefined);
});

test("a native-only valid path is retained and can change on the same page without fabricated positions", () => {
  const tree = [{ title: "Ref heading", items: [{ title: "One", items: [] }, { title: "Two", items: [] }] }];
  const fixture = readerFor(tree), reader = fixture.reader;
  reader._state.primaryViewStats.outlinePath = [0, 0]; const restore = Outline.install(reader);
  assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 0]);
  fixture.move(0, undefined, true, { outlinePath: [0, 1] }); assert.deepEqual(reader._state.primaryViewStats.outlinePath, [0, 1]);
  fixture.move(0, undefined, true, { outlinePath: [99] }); assert.equal(reader._state.primaryViewStats.outlinePath, null);
  restore();
});

test("outline styling uses native nodes, logical guide lines and reduced-motion and forced-colors rules", () => {
  const css = fs.readFileSync(require.resolve("../addon/content/outline.css"), "utf8");
  assert.match(css, /\.outline-view[^]*\.item\.active[^]*\.title/);
  assert.doesNotMatch(css, /font-weight\s*:/, "Changing the active path must not reflow titles");
  assert.match(css, /:has\(> \.children \.item\.active\)/);
  assert.match(css, /border-inline-start/); assert.match(css, /inset-inline-start/);
  assert.match(css, /prefers-reduced-motion/); assert.match(css, /forced-colors/);
  assert.doesNotMatch(css, /display\s*:\s*none|pointer-events\s*:\s*none[^}]*\.title/);
});

test("default depth exposes three PDF levels and live configuration preserves later manual collapse", () => {
  const fifth = heading("Level 5", 4, 800), fourth = heading("Level 4", 3, 800, [fifth]);
  const third = heading("Level 3", 2, 800, [fourth]), second = heading("Level 2", 1, 800, [third]);
  const chapter = heading("Level 1", 0, 800, [second]);
  let depth = 3;
  const fixture = readerFor([chapter], { top: 900 });
  const restore = Outline.install(fixture.reader, "", { getDepth: () => depth });
  assert.equal(chapter.expanded, true); assert.equal(second.expanded, true); assert.equal(third.expanded, false);
  assert.equal(fourth.expanded, false);
  depth = 2; restore.refresh();
  assert.equal(chapter.expanded, true); assert.equal(second.expanded, false);
  chapter.expanded = false; fixture.reader._updateState({ outline: [...fixture.reader._state.outline] }); restore.refresh();
  assert.equal(chapter.expanded, false, "A same-depth refresh reopened a manual collapse");
  fixture.move(3, 750);
  assert.equal(chapter.expanded, true); assert.equal(third.expanded, true, "Reading movement still follows a deeper heading");
  restore();
});

test("only explicitly marked material groups are excluded from expansion depth in both sequence APIs", async () => {
  const third = heading("Three", 2, 800, [heading("Four", 3, 800, [heading("Five", 4, 800)])]);
  const chapter = heading("main", 0, 800, [heading("Two", 1, 800, [third])]);
  const group = { title: "Renamed material", supplGroup: true, items: [chapter] };
  const index = Outline.buildIndex([group]);
  assert.deepEqual(index.entries.map(entry => entry.depth), [0, 1, 2, 3, 4, 5]);
  Outline.expandToDepth(index, 3);
  assert.equal(group.expanded, true); assert.equal(chapter.expanded, true); assert.equal(third.expanded, false);
  Outline.expandToDepth(index, Infinity); assert.ok(index.entries.filter(entry => entry.childCount).every(entry => entry.item.expanded));
  Outline.expandToDepth(index, 1);
  assert.equal(group.expanded, true); assert.equal(chapter.expanded, false, "A native heading called main still counts as level 1");
  const mapped = await Sequence.CompositeDocument.prototype.getOutline2.call({ getOutline: async () => [group] });
  assert.equal(mapped[0].supplGroup, true);
});

test("toggle derives its state from expandable branches after defaults, manual changes and depth updates", () => {
  const leaf = heading("Leaf", 2); leaf.expanded = false;
  const child = heading("Child", 1, undefined, [leaf]);
  const root = heading("Root", 0, undefined, [child]);
  const toolbar = toolbarFor([root]);
  const button = toolbar.button;
  assert.equal(root.expanded, true); assert.equal(child.expanded, true);
  assert.equal(button.getAttribute("data-state"), "expanded", "A shallow tree fully opened by the default depth shows collapse");
  assert.equal(button.getAttribute("title"), "收起至一级");
  button.handlers.click();
  assert.equal(child.expanded, false); assert.equal(button.getAttribute("data-state"), "collapsed");
  assert.equal(button.getAttribute("title"), "展开全部目录");
  button.handlers.click();
  assert.equal(child.expanded, true); assert.equal(button.getAttribute("data-state"), "expanded");

  root.expanded = false;
  toolbar.fixture.reader._updateState({ outline: [...toolbar.fixture.reader._state.outline] });
  assert.equal(button.getAttribute("data-state"), "collapsed", "A manual branch collapse is reflected");
  button.handlers.click();
  assert.equal(root.expanded, true); assert.equal(button.getAttribute("data-state"), "expanded", "The next action expands from the actual state");
  toolbar.restore();

  let depth = 3;
  const third = heading("Third", 2, undefined, [heading("Leaf 2", 3)]);
  const second = heading("Second", 1, undefined, [third]);
  const chapter = heading("Chapter", 0, undefined, [second]);
  const depthToolbar = toolbarFor([chapter], { getDepth: () => depth });
  assert.equal(depthToolbar.button.getAttribute("data-state"), "collapsed");
  depth = 4; depthToolbar.restore.refresh();
  assert.equal(third.expanded, true); assert.equal(depthToolbar.button.getAttribute("data-state"), "expanded");
  depth = 1; depthToolbar.restore.refresh();
  assert.equal(chapter.expanded, false); assert.equal(second.expanded, false); assert.equal(third.expanded, false);
  assert.equal(depthToolbar.button.getAttribute("data-state"), "collapsed", "A depth change to level one restores the expand action");
  depthToolbar.button.handlers.click();
  assert.equal(third.expanded, true); assert.equal(depthToolbar.button.getAttribute("data-state"), "expanded");
  depthToolbar.restore();
});

test("synthetic groups participate in actual state and leaf-only outlines disable the toggle", () => {
  const leaf = heading("Leaf", 3); leaf.expanded = true;
  const chapter = heading("Chapter", 1, undefined, [heading("Section", 2, undefined, [leaf])]);
  const group = { title: "main", items: [chapter], expanded: true, supplGroup: true };
  const toolbar = toolbarFor([group], { getDepth: () => 1 });
  assert.equal(group.expanded, true); assert.equal(chapter.expanded, false);
  assert.equal(toolbar.button.getAttribute("data-state"), "collapsed", "Expanded groups do not conceal collapsed PDF branches");
  group.expanded = false;
  toolbar.fixture.reader._updateState({ outline: [...toolbar.fixture.reader._state.outline] });
  assert.equal(toolbar.button.getAttribute("data-state"), "collapsed", "A manually collapsed material group shows expand");
  toolbar.button.handlers.click();
  assert.equal(group.expanded, true); assert.equal(chapter.expanded, true);
  assert.equal(toolbar.button.getAttribute("data-state"), "expanded");
  toolbar.button.handlers.click();
  assert.equal(group.expanded, true, "Collapsing to PDF level one leaves the synthetic group open");
  assert.equal(chapter.expanded, false); assert.equal(toolbar.button.getAttribute("data-state"), "collapsed");
  toolbar.restore();

  const flatLeaf = heading("Leaf only", 0); flatLeaf.expanded = true;
  const flat = toolbarFor([flatLeaf]);
  assert.equal(flat.button.disabled, true, "A leaf's expanded property does not make the toggle actionable");
  flat.restore();

  const groupLeaf = { title: "main", items: [heading("PDF leaf", 0)], expanded: true, supplGroup: true };
  const groupedFlat = toolbarFor([groupLeaf]);
  assert.equal(groupedFlat.button.disabled, true, "A material group with only PDF leaves has no actionable branch");
  assert.equal(groupedFlat.button.getAttribute("data-state"), "collapsed", "Disabled leaf-only outlines retain the expand state");
  assert.equal(groupedFlat.button.getAttribute("title"), "展开全部目录");
  groupedFlat.restore();
});

test("sidebar toggle alternates all/level-one, survives sidebar remount and releases its observer", () => {
  const third = heading("Three", 2, 800, [heading("Four", 3, 800, [heading("Five", 4, 800)])]);
  const chapter = heading("One", 0, 800, [heading("Two", 1, 800, [third])]);
  const toolbar = toolbarFor([chapter], { styles: "tree styles", getLabel: message => "localized:" + message });
  const { fixture, restore, end, head, observer } = toolbar;
  let button = toolbar.button;
  const foldedIcon = button.children[0].children[0].getAttribute("d");
  assert.equal(button.getAttribute("title"), "localized:展开全部目录");
  assert.equal(button.getAttribute("data-state"), "collapsed");
  button.handlers.click(); assert.equal(button.getAttribute("data-state"), "expanded");
  assert.equal(third.items[0].expanded, true); assert.notEqual(button.children[0].children[0].getAttribute("d"), foldedIcon);
  button.handlers.click(); assert.equal(button.getAttribute("data-state"), "collapsed"); assert.equal(chapter.expanded, false);
  fixture.move(0, 900); assert.equal(chapter.expanded, false, "Repeated stats did not respect the toggle collapse");
  fixture.reader._updateState({ outlineQuery: "Four" }); assert.equal(button.disabled, true);
  fixture.reader._updateState({ outlineQuery: "", outline: [...fixture.reader._state.outline] }); assert.equal(button.disabled, false);
  toolbar.unmount(); assert.equal(end.children.length, 0);
  toolbar.remount(); button = toolbar.button;
  assert.equal(button.id, "suppl-outline-toggle"); assert.equal(button.getAttribute("data-state"), "collapsed");
  restore(); assert.equal(observer.disconnected, true); assert.equal(end.children.length, 1); assert.equal(head.children.length, 0);
});
