"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
global.SupplModel = require("../addon/content/model.js");
global.SupplL10n = require("../addon/content/l10n.js");
const App = require("../addon/content/app.js");

function fixture() {
  const installed = [], removed = [], scripts = [], errors = [], events = new Map();
  global.Zotero = {
    Reader: { _readers: [], registerEventListener(type, handler, id) {
      assert.equal(type, "renderToolbar"); assert.equal(id, "suppl-test"); events.set(type, handler);
    }, unregisterEventListener(type, handler) { assert.equal(events.get(type), handler); events.delete(type); } },
    logError: error => errors.push(error),
    File: { getContentsFromURL(uri) { assert.equal(uri, "file:///addon/content/outline.css"); return ".outline-view { color: blue; }"; } },
  };
  global.Services = { scriptloader: { loadSubScript(uri, outer) {
    scripts.push({ uri, outer });
    outer.SupplOutline = { install(internal, styleText) {
      installed.push({ internal, styleText }); return () => removed.push(internal);
    } };
  } } };
  global.Components = { utils: { cloneInto(options, outer, settings) {
    assert.ok(outer); assert.equal(settings.cloneFunctions, true);
    assert.equal(typeof options.getDepth, "function"); assert.equal(typeof options.getLabel, "function");
    return options;
  } } };
  const app = new App();
  Object.assign(app, { id: "suppl-test", rootURI: "file:///addon/" });
  function reader(type = "pdf") {
    const listeners = new Map(), outer = { document: {},
      addEventListener: (name, handler) => listeners.set(name, handler),
      removeEventListener: (name, handler) => { assert.equal(listeners.get(name), handler); listeners.delete(name); },
    };
    return { _type: type, _initPromise: Promise.resolve(), _iframeWindow: { wrappedJSObject: outer },
      _internalReader: {}, listeners, outer,
      uninit(...args) { this._isUninitialized = true; this.uninitArgs = args; return "native-uninit"; } };
  }
  return { app, reader, installed, removed, scripts, errors, events };
}

test("outline tracking covers existing and new PDF readers independently of material metadata", async () => {
  const { app, reader, installed, removed, scripts, errors, events } = fixture();
  const mainOnly = reader(), unmanaged = reader(), standalone = reader(), epub = reader("epub");
  Zotero.Reader._readers = [mainOnly, unmanaged, standalone, epub];
  app.startOutlineTracking();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(installed.length, 3);
  assert.equal(app.outlineReaders.size, 3);
  for (const { outer } of [mainOnly, unmanaged, standalone]) {
    assert.deepEqual(scripts.filter(script => script.outer === outer).map(script => script.uri),
      ["file:///addon/content/outline-titles.js", "file:///addon/content/outline.js"]);
  }
  assert.ok(installed.every(({ styleText }) => styleText === ".outline-view { color: blue; }"));
  await app.enhanceOutline(mainOnly);
  assert.equal(installed.length, 3, "the open and toolbar callbacks share one installation");
  const next = reader();
  events.get("renderToolbar")({ reader: next });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(installed.length, 4);
  // Child PDF iframe reloads must keep the outer Reader state wrapper alive.
  next.listeners.get("unload")({ target: {} });
  assert.ok(app.outlineReaders.has(next));
  next.listeners.get("unload")({ target: next.outer.document });
  assert.ok(!app.outlineReaders.has(next));
  assert.equal(removed.length, 1);
  await app.shutdown();
  assert.equal(removed.length, 4);
  assert.equal(app.outlineReaders.size, 0);
  assert.equal(events.size, 0);
  assert.deepEqual(errors, []);
});

test("disabled or closed readers never install a late outline controller", async () => {
  const { app, reader, installed, errors } = fixture();
  const pending = reader();
  let ready;
  pending._initPromise = new Promise(resolve => { ready = resolve; });
  const installation = app.enhanceOutline(pending);
  await app.shutdown();
  ready();
  await installation;
  assert.equal(installed.length, 0);
  assert.equal(app.outlineReaders.size, 0);
  const closed = reader();
  app.active = true;
  closed._isTabClosed = true;
  await app.enhanceOutline(closed);
  assert.equal(installed.length, 0);
  assert.equal(app.outlineReaders.size, 0);
  assert.deepEqual(errors, []);
});

test("outline installation failure clears tracking and leaves the native PDF usable", async () => {
  const { app, reader, installed, errors } = fixture();
  const pdf = reader();
  Services.scriptloader.loadSubScript = () => { throw new Error("outline load failed"); };
  await app.enhanceOutline(pdf);
  assert.equal(app.outlineReaders.size, 0);
  assert.equal(pdf.listeners.size, 0);
  assert.equal(installed.length, 0);
  assert.deepEqual(errors.map(error => error.message), ["outline load failed"]);
  assert.ok(pdf._internalReader, "an optional enhancer must not replace or close the native reader");
});

test("a stale initialization continuation cannot delete a newer installation for the same host", async () => {
  const { app, reader, installed } = fixture();
  const pdf = reader(); let ready;
  pdf._initPromise = new Promise(resolve => { ready = resolve; });
  const first = app.enhanceOutline(pdf), oldEntry = app.outlineReaders.get(pdf);
  app.forgetOutline(pdf);
  const second = app.enhanceOutline(pdf), current = app.outlineReaders.get(pdf);
  assert.notStrictEqual(oldEntry, current);
  ready(); await Promise.all([first, second]);
  assert.strictEqual(app.outlineReaders.get(pdf), current);
  assert.equal(installed.length, 1);
  await app.shutdown();
});

test("native uninit cancels pending initialization immediately and restores installed outlines without unload", async () => {
  const { app, reader, installed, removed } = fixture();
  const pending = reader(), nativeUninit = pending.uninit; let ready;
  pending._initPromise = new Promise(resolve => { ready = resolve; });
  const installation = app.enhanceOutline(pending);
  assert.equal(pending.uninit("closing"), "native-uninit");
  assert.deepEqual(pending.uninitArgs, ["closing"]);
  assert.equal(app.outlineReaders.size, 0);
  assert.strictEqual(pending.uninit, nativeUninit);
  ready(); await installation;
  assert.equal(installed.length, 0);
  const pdf = reader(); await app.enhanceOutline(pdf);
  assert.equal(pdf.uninit(), "native-uninit");
  assert.equal(removed.length, 1);
  assert.equal(pdf.listeners.size, 0);
  assert.equal(app.outlineReaders.size, 0);
});

test("an outline restore exception cannot retain the unload handler or native uninit wrapper", async () => {
  const { app, reader, errors } = fixture();
  const pdf = reader(), nativeUninit = pdf.uninit; await app.enhanceOutline(pdf);
  app.outlineReaders.get(pdf).restore = () => { throw new Error("restore failed"); };
  app.forgetOutline(pdf);
  assert.equal(pdf.listeners.size, 0);
  assert.equal(app.outlineReaders.size, 0);
  assert.strictEqual(pdf.uninit, nativeUninit);
  assert.deepEqual(errors.map(error => error.message), ["restore failed"]);
});

test("a reader already closed with unresolved initialization is skipped before tracking or patching", async () => {
  const { app, reader, installed } = fixture();
  for (const flag of ["_isUninitialized", "_isTabClosed"]) {
    const pdf = reader(), original = pdf.uninit;
    pdf[flag] = true; pdf._initPromise = new Promise(() => {});
    await app.enhanceOutline(pdf);
    assert.equal(app.outlineReaders.size, 0);
    assert.strictEqual(pdf.uninit, original);
  }
  assert.equal(installed.length, 0);
});
