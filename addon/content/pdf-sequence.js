(function () {
  "use strict";

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function shiftSortIndex(value, offset) {
    if (!value) return value;
    if (typeof value !== "string" || !/^\d{5}\|/.test(value)) {
      throw new Error("Invalid PDF annotation sort index");
    }
    const page = Number(value.slice(0, 5)) + offset;
    if (!Number.isInteger(page) || page < 0 || page > 99999) {
      throw new Error("PDF annotation page exceeds the sort index range");
    }
    return String(page).padStart(5, "0") + value.slice(5);
  }

  function shiftPages(value, offset) {
    if (Array.isArray(value)) return value.map(entry => shiftPages(entry, offset));
    if (!value || typeof value !== "object") return value;
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === "pageIndex" && Number.isInteger(entry)) {
        result[key] = entry + offset;
      }
      else if (key === "sortIndex") {
        result[key] = shiftSortIndex(entry, offset);
      }
      else {
        result[key] = shiftPages(entry, offset);
      }
    }
    return result;
  }

  class SequenceMap {
    constructor(sources) {
      if (!Array.isArray(sources) || !sources.length) throw new Error("No PDF sources");
      let offset = 0;
      const identities = new Set();
      this.sources = sources.map(source => {
        const numPages = source.numPages ?? source.doc?.numPages;
        if (!Number.isInteger(numPages) || numPages < 1) throw new Error("Invalid PDF page count");
        if (source.key && identities.has(source.key)) throw new Error("Duplicate PDF source");
        identities.add(source.key);
        const result = { ...source, offset, numPages };
        offset += numPages;
        return result;
      });
      if (offset > 100000) throw new Error("Too many pages for Zotero annotation sort indexes");
      this.numPages = offset;
    }

    at(pageIndex) {
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.numPages) {
        throw new Error("Invalid continuous PDF page index");
      }
      const source = this.sources.find(source => pageIndex < source.offset + source.numPages);
      return { source, pageIndex: pageIndex - source.offset };
    }

    global(source, localPageIndex) {
      if (!Number.isInteger(localPageIndex) || localPageIndex < 0 || localPageIndex >= source.numPages) {
        throw new Error("Invalid source PDF page index");
      }
      return source.offset + localPageIndex;
    }

    annotationSource(annotation, expectedItemID) {
      const { source } = this.at(annotation?.position?.pageIndex);
      if (expectedItemID !== undefined && source.itemID !== expectedItemID) {
        throw new Error("Annotations cannot be moved between PDF attachments");
      }
      const visit = value => {
        if (!value || typeof value !== "object") return;
        if (Number.isInteger(value.pageIndex) && this.at(value.pageIndex).source !== source) {
          throw new Error("A single annotation cannot span different PDF attachments");
        }
        if (value.nextPageRects?.length && this.at(value.pageIndex + 1).source !== source) {
          // shortcut: a highlight across files is rejected; split it only with per-source text ranges.
          throw new Error("A single highlight cannot span different PDFs; annotate each file separately");
        }
        for (const entry of Object.values(value)) visit(entry);
      };
      visit(annotation.position);
      if (annotation.sortIndex && Number(annotation.sortIndex.slice(0, 5)) !== annotation.position.pageIndex) {
        throw new Error("Annotation page and sort index disagree");
      }
      return source;
    }

    localAnnotation(annotation, expectedItemID) {
      const source = this.annotationSource(annotation, expectedItemID);
      return { source, annotation: shiftPages(annotation, -source.offset) };
    }
  }

  class CompositeDocument {
    constructor(sources) {
      this.sequence = new SequenceMap(sources);
      this.sources = this.sequence.sources;
      this.numPages = this.sequence.numPages;
      this.pagesMapper = new this.sources[0].doc.pagesMapper.constructor();
      this.pagesMapper.pagesNumber = this.numPages;
      this._pages = new Map();
      this._refs = new WeakMap();
      this._pageRefs = new Map();
      this._destinations = new Map();
      this._pageIndexes = new Map();
      this._outlinePromise = null;
      this._outline2Promise = null;
      this._outlineDestinations = new Map();
      const main = this.sources[0].doc;
      return new Proxy(this, {
        get(target, key, receiver) {
          if (key in target) return Reflect.get(target, key, receiver);
          const value = Reflect.get(main, key, main);
          return typeof value === "function" ? value.bind(main) : value;
        },
      });
    }

    destination(source, destination) {
      if (!this._destinations.has(source)) this._destinations.set(source, new Map());
      const cache = this._destinations.get(source);
      if (!cache.has(destination)) {
        cache.set(destination, (async () => {
          let resolved = typeof destination === "string" ? await source.doc.getDestination(destination) : destination;
          if (!resolved) return null;
          if (!Array.isArray(resolved)) throw new Error("Invalid PDF destination");
          let localPage = resolved[0];
          if (localPage && typeof localPage === "object") localPage = await this.sourcePageIndex(source, localPage);
          return [this.sequence.global(source, localPage), ...clone(resolved.slice(1))];
        })().catch(error => { cache.delete(destination); throw error; }));
      }
      return cache.get(destination);
    }

    sourcePageIndex(source, ref) {
      if (!this._pageIndexes.has(source)) this._pageIndexes.set(source, new Map());
      const cache = this._pageIndexes.get(source);
      const key = Number.isInteger(ref.num) && Number.isInteger(ref.gen) ? `${ref.num}:${ref.gen}` : ref;
      if (!cache.has(key)) {
        cache.set(key, Promise.resolve().then(() => source.doc.getPageIndex(ref))
          .catch(error => { cache.delete(key); throw error; }));
      }
      return cache.get(key);
    }

    getPage(pageNumber) {
      if (this._pages.has(pageNumber)) return this._pages.get(pageNumber);
      const { source, pageIndex } = this.sequence.at(pageNumber - 1);
      const promise = source.doc.getPage(pageIndex + 1).then(page => {
        let ref = this._pageRefs.get(pageNumber);
        if (!ref && page.ref) {
          ref = { ...page.ref };
          this._refs.set(ref, { source, ref: page.ref, pageNumber });
          this._pageRefs.set(pageNumber, ref);
        }
        return new Proxy(page, {
          get: (target, key) => {
            if (key === "pageNumber") return pageNumber;
            if (key === "_pageIndex") return pageNumber - 1;
            if (key === "ref") return ref;
            if (key === "render") {
              return params => target.render({
                ...params,
                optionalContentConfigPromise: source.doc.getOptionalContentConfig({ intent: params.intent || "display" }),
              });
            }
            if (key === "getAnnotations") {
              return async params => Promise.all((await target.getAnnotations(params)).map(async annotation => {
                const result = shiftPages(annotation, source.offset);
                if (annotation.dest) result.dest = await this.destination(source, annotation.dest);
                return result;
              }));
            }
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, key, value) {
            if (key === "pageNumber" || key === "_pageIndex" || key === "ref") {
              throw new Error("Continuous PDF pages cannot be renumbered");
            }
            return Reflect.set(target, key, value, target);
          },
        });
      });
      this._pages.set(pageNumber, promise);
      promise.catch(() => this._pages.delete(pageNumber));
      return promise;
    }

    async getPageData(data) {
      const { source, pageIndex } = this.sequence.at(data.pageIndex);
      return shiftPages(await source.doc.getPageData({ ...data, pageIndex }), source.offset);
    }

    // Zotero 11's desktop viewer asks for link-aware text and a document-wide
    // link scan. Falling through the proxy would send both to the main PDF.
    async getPageDataWithLinks(data) {
      const { source, pageIndex } = this.sequence.at(data.pageIndex);
      if (!source.doc.getPageDataWithLinks) return this.getPageData(data);
      return shiftPages(await source.doc.getPageDataWithLinks({ ...data, pageIndex }), source.offset);
    }

    async getLegacyLinks() {
      const pages = {};
      await Promise.all(this.sources.map(async source => {
        let links;
        try { links = await source.doc.getLegacyLinks?.(); }
        catch (error) {
          // A cancelled scan during reload must not discard other PDFs' links.
          if (!source.doc.loadingTask?.destroyed) console.warn("Failed to detect PDF links for " + source.key, error);
          return;
        }
        for (const [page, value] of Object.entries(links || {})) {
          pages[this.sequence.global(source, Number(page))] = shiftPages(value, source.offset);
        }
      }));
      return pages;
    }

    async getProcessedData(data) {
      const results = await Promise.all(this.sources.map(source => source.doc.getProcessedData(data)));
      const pages = {};
      const pageLabels = [];
      results.forEach((result, index) => {
        const source = this.sources[index];
        for (const [page, value] of Object.entries(result?.pages || {})) {
          pages[this.sequence.global(source, Number(page))] = shiftPages(value, source.offset);
        }
        pageLabels.push(...this.labels(source, result?.pageLabels));
      });
      return { pages, pageLabels };
    }

    labels(source, labels) {
      return Array.from({ length: source.numPages }, (_, index) => labels?.[index] ?? String(index + 1));
    }

    async getPageLabels() {
      return (await Promise.all(this.sources.map(async source => this.labels(source, await source.doc.getPageLabels())))).flat();
    }

    async getPageLabels2(data) {
      return (await Promise.all(this.sources.map(async source => this.labels(source, await source.doc.getPageLabels2(data))))).flat();
    }

    getOutline2() {
      const locations = items => items.map(({ dest, items: children, ...fields }) => ({
        ...fields,
        location: { dest, ...(Array.isArray(dest) && Number.isInteger(dest[0])
          ? { position: { pageIndex: dest[0], rects: [[0, 0, 0, 0]] } } : {}) },
        items: locations(children || []),
      }));
      // Native getOutline2 scans up to 101 pages when no bookmarks exist.
      if (!this._outline2Promise) this._outline2Promise = this.getOutline().then(locations)
        .catch(error => { this._outline2Promise = null; throw error; });
      return this._outline2Promise;
    }

    outlineDestination(source, destination) {
      if (typeof destination === "string") return `${source.key}::${destination}`;
      if (Array.isArray(destination) && Number.isInteger(destination[0]) && destination[0] >= 0 && destination[0] < source.numPages) {
        return [source.offset + destination[0], ...clone(destination.slice(1))];
      }
      const token = `zotero-suppl:outline:${this._outlineDestinations.size}`;
      this._outlineDestinations.set(token, { source, destination: clone(destination) });
      return token;
    }

    outlineItems(source, items) {
      return (items || []).map(item => {
        const { items: children, ...fields } = item;
        const mapped = shiftPages(fields, source.offset);
        if (item.dest) mapped.dest = this.outlineDestination(source, item.dest);
        if (item.location?.dest) mapped.location.dest = this.outlineDestination(source, item.location.dest);
        mapped.items = this.outlineItems(source, children);
        return mapped;
      });
    }

    getOutline() {
      if (!this._outlinePromise) this._outlinePromise = Promise.all(this.sources.map(async source => ({
        title: source.title || source.key,
        supplGroup: true,
        dest: [source.offset, { name: "Fit" }],
        items: this.outlineItems(source, await source.doc.getOutline()),
      }))).catch(error => { this._outlinePromise = null; throw error; });
      return this._outlinePromise;
    }

    async getDestination(name) {
      try {
        const outlined = this._outlineDestinations.get(name);
        if (outlined) return await this.destination(outlined.source, outlined.destination);
        const source = this.sources.find(source => name.startsWith(`${source.key}::`)) || this.sources[0];
        const localName = name.startsWith(`${source.key}::`) ? name.slice(source.key.length + 2) : name;
        return await this.destination(source, localName);
      } catch (error) { globalThis.Zotero?.logError(error); return null; }
    }

    async getDestinations() {
      const result = {};
      for (const source of this.sources) {
        for (const [name, dest] of Object.entries(await source.doc.getDestinations() || {})) {
          const mapped = await this.destination(source, dest);
          result[`${source.key}::${name}`] = mapped;
          if (source === this.sources[0]) result[name] = mapped;
        }
      }
      return result;
    }

    async getPageIndex(ref) {
      const entry = this._refs.get(ref);
      if (!entry) throw new Error("A PDF page reference has no source attachment");
      return this.sequence.global(entry.source, await this.sourcePageIndex(entry.source, entry.ref));
    }

    cachedPageNumber(ref) {
      return this._refs.get(ref)?.pageNumber ?? null;
    }

    async getOpenAction() {
      const source = this.sources[0];
      const action = clone(await source.doc.getOpenAction());
      if (action?.dest) action.dest = await this.destination(source, action.dest);
      return action;
    }

    getPageLayout() { return Promise.resolve("SinglePage"); }
    getPageMode() { return Promise.resolve("UseNone"); }
    getJSActions() { return Promise.resolve(null); }
    hasJSActions() { return Promise.resolve(false); }
    getFieldObjects() { return Promise.resolve(null); }
    getCalculationOrderIds() { return Promise.resolve(null); }
    saveDocument() { throw new Error("PDF saving is disabled in continuous reading"); }
    extractPages() { throw new Error("PDF page editing is disabled in continuous reading"); }
    cleanup(keepFonts) { return Promise.all(this.sources.map(source => source.doc.cleanup(keepFonts))); }
    destroy() {
      if (!this._destroying) this._destroying = this._destroyAll
        ? this._destroyAll() : Promise.all(this.sources.map(source => source.doc.loadingTask.destroy()));
      return this._destroying;
    }
  }

  function replace(object, key, value, restore) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, writable: true, value });
    restore.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key]);
  }

  function deferReader(win, bridge) {
    const restore = [];
    let restoreSDT, created = false;
    const create = win.createReader;
    // Create arguments and promises in the reader window's realm for Gecko's permission checks.
    replace(win, "createReader", function (...args) {
      const reader = create.apply(this, args), undo = [];
      created = true;
      for (const key of ["_loadSDT", "_setReadingMode"]) {
        replace(reader, key, function (...args) {
          return new win.Promise((resolve, reject) => bridge.ready(error => {
            if (error) { reject(new Error(error)); return; }
            Promise.resolve(reader[key].apply(reader, args)).then(resolve, reject);
          }));
        }, undo);
      }
      restoreSDT = () => { for (const restore of undo.reverse()) restore(); };
      return reader;
    }, restore);
    return {
      get created() { return created; },
      restoreSDT() { restoreSDT?.(); restoreSDT = null; },
      restore() { this.restoreSDT(); for (const undo of restore.reverse()) undo(); },
    };
  }

  // The Zotero 11 PDF view reads blocks directly, independently of Reading
  // Mode. Expose the same merged snapshot to its page and search projections.
  function textReader(structure) {
    const { content, catalog, metadata, schemaVersion } = structure;
    return {
      header: { schemaVersion },
      index: { chunkBlockStarts: [0, content.length] },
      getMetadata: async () => metadata,
      getCatalog: async () => catalog,
      getTopLevelBlockCount: () => content.length,
      async getBlocks(start, end) {
        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || end < 0) return [];
        return content.slice(Math.max(0, start), end + 1);
      },
      materialize: async () => structure,
    };
  }

  function installReader(reader, bridge) {
    if (!reader?._annotationManager || !reader.reload || !reader._updateState) {
      throw new Error("Unsupported Zotero reader annotation interface");
    }
    const restore = [];
    const manager = reader._annotationManager;
    const request = (method, args) => new Promise((resolve, reject) => bridge[method](...args,
      error => error ? reject(new Error(error)) : resolve()));
    const save = annotations => request("save", [annotations]);
    replace(reader, "_onSaveAnnotations", save, restore);
    replace(manager, "_onSave", save, restore);
    replace(reader, "_onDeleteAnnotations", ids => request("delete", [ids]).catch(error => {
      reader.setErrorMessage(error.message);
    }), restore);
    replace(reader, "_onAddToNote", annotations => bridge.addToNote(annotations), restore);
    replace(reader, "_onSetDataTransferAnnotations", (...args) => bridge.dataTransfer(...args), restore);
    replace(reader, "_onChangeViewState", (...args) => bridge.state(...args), restore);
    const apply = manager._applyChanges;
    replace(manager, "_applyChanges", function (changes, ...args) {
      const error = bridge.validate(Array.from(changes));
      if (error) {
        reader.setErrorMessage(error);
        throw new Error(error);
      }
      return apply.call(this, changes, ...args);
    }, restore);
    const blocked = () => bridge.error("Continuous reading keeps original PDFs unchanged; page editing is disabled");
    for (const key of ["rotatePages", "deletePages", "_onRotatePages", "_onDeletePages"]) {
      replace(reader, key, blocked, restore);
    }
    const noSplit = () => bridge.error("Split view is unavailable in continuous reading");
    for (const key of ["toggleHorizontalSplit", "toggleVerticalSplit"]) replace(reader, key, noSplit, restore);
    const update = reader._updateState;
    replace(reader, "_updateState", function (state, ...args) {
      if (state.splitType) noSplit();
      return update.call(this, { ...state, ...(state.splitType ? { splitType: null } : {}) }, ...args);
    }, restore);
    const loadSDT = reader._loadSDT;
    const session = typeof reader._sdtDocumentSession?.getDocument === "function"
      && typeof reader._sdtDocumentSession.getReader === "function" ? reader._sdtDocumentSession : null;
    let sdtActive = true, sdtGeneration = 0, sdtPromise = null;
    if (typeof reader._createView === "function") {
      const createView = reader._createView;
      replace(reader, "_createView", function (...args) {
        const view = createView.apply(this, args);
        if (args[2]?.sdt || typeof view?.setSidebarView !== "function") return view;
        const current = () => sdtActive && reader._primaryView === view;
        // The lower-resolution SDT outline can arrive after the PDF bookmarks
        // and replace named destinations. Keep getOutline2 as the sole owner.
        if (typeof view._handleDocumentMetadata === "function") {
          const handle = view._handleDocumentMetadata;
          replace(view, "_handleDocumentMetadata", function ({ outline, ...metadata } = {}) {
            return handle.call(this, metadata);
          }, restore);
        }
        replace(view, "setSidebarView", async function (sidebarView) {
          if (!this._primary || sidebarView !== "outline" || this._outline) return;
          let app, document;
          try {
            await this.initializedPromise;
            if (!current()) return;
            app = this._iframeWindow?.PDFViewerApplication;
            await app?.initializedPromise;
            document = app?.pdfDocument;
            if (!current() || !document || this._outline) return;
            const outline = await document.getOutline2();
            if (current() && app.pdfDocument === document) this._onSetOutline(outline);
          }
          catch (error) {
            if (current() && (!document || app.pdfDocument === document)) bridge.error(error.message, false);
          }
        }, restore);
        return view;
      }, restore);
    }
    const readingMode = reader._setReadingMode;
    let modeActive = true, modeQueue = Promise.resolve(reader._readingModeQueue);
    replace(reader, "_setReadingMode", function (primary, enabled) {
      const next = modeQueue.then(async () => {
        if (!modeActive) throw new Error("Continuous Reading Mode hook has been restored");
        const key = primary ? "_primarySDTView" : "_secondarySDTView";
        // Native transitions finish before DOMView initialization; destroying it then loses its render root.
        if (!enabled) await this[key]?.initializedPromise;
        await readingMode.call(this, primary, enabled);
        if (enabled) await this[key]?.initializedPromise;
      });
      modeQueue = next.catch(() => {});
      return next;
    }, restore);
    // Native loading writes caches after awaits; isolate those writes from reload and restore.
    function nativeCache(sdt = null, promise = null) {
      const context = Object.create(reader);
      context._sdt = sdt;
      context._sdtPromise = promise;
      if (reader.getSDTReader) context.getSDTReader = reader.getSDTReader.bind(reader);
      return context;
    }
    let native = nativeCache(reader._sdt, reader._sdtPromise);
    replace(reader, "_sdt", null, restore);
    replace(reader, "_sdtPromise", null, restore);
    replace(reader, "_loadSDT", function () {
      if (!sdtActive) return Promise.reject(new Error("Continuous SDT hook has been restored"));
      if (!sdtPromise) {
        const generation = sdtGeneration, context = native;
        const current = () => sdtActive && generation === sdtGeneration;
        sdtPromise = (async () => {
          if (typeof loadSDT !== "function") throw new Error("Unsupported native SDT loader");
          const original = await (session ? session.getDocument() : loadSDT.call(context));
          if (!current()) throw new Error("Continuous SDT request became stale after reload or restore");
          if (!original?.mapper || typeof original.mapper.constructor !== "function") {
            context._sdt = context._sdtPromise = null;
            throw new Error("Native SDT position mapper unavailable");
          }
          const structure = await new Promise((resolve, reject) => bridge.loadSDT((value, errorText) => {
            if (errorText) reject(new Error(errorText));
            else if (!Array.isArray(value?.content) || !value.content.length
                || !Array.isArray(value?.catalog?.pages) || !value.catalog.pages.length) reject(new Error("Continuous SDT structure unavailable"));
            else resolve(value);
          }));
          if (!current()) throw new Error("Continuous SDT request became stale after reload or restore");
          reader._sdt = { structure, mapper: new original.mapper.constructor(structure) };
          return reader._sdt;
        })().catch(error => {
          if (current()) { sdtPromise = null; reader._sdt = reader._sdtPromise = null; }
          throw error;
        });
        reader._sdtPromise = sdtPromise;
      }
      return sdtPromise;
    }, restore);
    if (session) {
      const getDocument = reader._loadSDT;
      replace(reader, "_sdtDocumentSession", {
        getLoadedDocument: () => sdtActive ? reader._sdt : null,
        getDocument,
        getReader: async () => textReader((await getDocument()).structure),
        reset: () => session.reset(),
      }, restore);
    }
    const reload = reader.reload;
    replace(reader, "reload", function (...args) {
      const generation = ++sdtGeneration;
      sdtPromise = null;
      reader._sdt = reader._sdtPromise = null;
      native = nativeCache();
      return request("beforeReload", []).then(() => {
        if (!sdtActive || generation !== sdtGeneration) return;
        this._primaryView?.destroy();
        this._secondaryView?.destroy();
        return reload.apply(this, args);
      }).catch(error => { if (sdtActive && generation === sdtGeneration) bridge.error(error.message, true); });
    }, restore);
    return { readingModeReady() { return modeQueue; }, restore() {
      if (!sdtActive) return;
      modeActive = false;
      sdtActive = false;
      sdtGeneration++;
      for (const undo of restore.reverse()) undo();
    } };
  }

  function install(win, options) {
    const app = win.PDFViewerApplication;
    if (!app?.load || !win.pdfjsLib?.getDocument || !win.PDFViewerApplicationOptions) {
      throw new Error("Unsupported Zotero PDF.js loading interface");
    }
    const restore = [];
    const tasks = new Set();
    const destroyed = new WeakMap();
    let disposed = false;
    let active = null;
    let composite = null;
    const destroy = task => {
      if (!task) return Promise.resolve();
      if (!destroyed.has(task)) {
        try { destroyed.set(task, Promise.resolve(task.destroy())); }
        catch (error) { destroyed.set(task, Promise.reject(error)); }
      }
      return destroyed.get(task);
    };
    const error = (text, fatal = false) => options.error?.(String(text), fatal);
    const block = () => error("Continuous reading keeps original PDFs unchanged; PDF saving and page editing are disabled");
    for (const key of ["save", "download", "downloadOrSave", "onSavePages", "onSaveAndLoad", "rotatePages", "onPagesEdited", "requestPresentationMode"]) {
      replace(app, key, block, restore);
    }
    for (const [key, value] of Object.entries({
      enableMerge: false, enableSplitMerge: false, annotationEditorMode: -1,
      enableScripting: false, isEvalSupported: false, enableXfa: false,
      scrollModeOnLoad: 0, spreadModeOnLoad: 0,
    })) win.PDFViewerApplicationOptions.set(key, value);
    if (typeof app.open === "function") {
      const open = app.open;
      replace(app, "open", function (...args) {
        const result = open.apply(this, args);
        result?.catch(reason => {
          if (disposed) return;
          error(reason.message || reason, true);
          options.failed?.(String(reason.message || reason));
        });
        return result;
      }, restore);
    }

    const continuous = () => {
      if (disposed || !app.pdfViewer) return;
      const viewer = app.pdfViewer;
      for (const key of ["_scrollMode", "_spreadMode", "scrollMode", "spreadMode"]) {
        const descriptor = Object.getOwnPropertyDescriptor(viewer, key);
        Object.defineProperty(viewer, key, { configurable: true, get: () => 0, set() {} });
        restore.push(() => descriptor ? Object.defineProperty(viewer, key, descriptor) : delete viewer[key]);
      }
      viewer._updateScrollMode?.();
    };
    const originalLoad = app.load;
    replace(app, "load", async function (main) {
      const mainTask = app.pdfLoadingTask;
      if (disposed || mainTask !== main.loadingTask) return;
      active = mainTask;
      tasks.add(mainTask);
      const originalDestroy = mainTask.destroy.bind(mainTask);
      let destroying;
      mainTask.destroy = () => {
        if (!destroying) {
          if (active === mainTask) active = null;
          destroying = Promise.allSettled([
            originalDestroy(), ...Array.from(tasks).filter(task => task !== mainTask).map(destroy),
          ]).then(results => {
            const failed = results.find(result => result.status === "rejected");
            if (failed) throw failed.reason;
          });
        }
        return destroying;
      };
      try {
        const sources = [{ ...options.sources[0], doc: main }];
        const pending = options.sources.slice(1).map(source => {
          const task = win.pdfjsLib.getDocument({
            ...win.PDFViewerApplicationOptions.getAll(0x04),
            url: source.url, isEvalSupported: false, enableXfa: false,
          });
          tasks.add(task);
          let rejectPassword;
          const passwordRequired = new Promise((resolve, reject) => { rejectPassword = reject; });
          // shortcut: supplemental passwords need a per-source prompt before encrypted PDFs can join a sequence.
          task.onPassword = () => rejectPassword(new Error(`${source.title || source.key}: password required for this PDF`));
          return Promise.race([task.promise, passwordRequired]).then(doc => ({ ...source, doc }));
        });
        sources.push(...await Promise.all(pending));
        if (disposed || active !== mainTask) return;
        composite = new CompositeDocument(sources);
        composite._destroyAll = () => destroy(mainTask);
        const metadata = composite.sources.map(({ doc, ...source }) => source);
        await new Promise((resolve, reject) => options.prepare(metadata,
          message => message ? reject(new Error(message)) : resolve()));
        if (disposed || active !== mainTask) return;
        originalLoad.call(app, composite);
        options.loaded?.();
      }
      catch (reason) {
        if (disposed || active !== mainTask) return;
        error(reason.message || reason, true);
        options.failed?.(String(reason.message || reason));
        await Promise.allSettled(Array.from(tasks).map(destroy));
      }
    }, restore);

    const headings = () => {
      if (!composite || disposed) return;
      const viewer = app.pdfViewer;
      for (const source of composite.sources) {
        const page = viewer.getPageView(source.offset)?.div;
        if (!page || page.previousElementSibling?.classList.contains("suppl-document-label")) continue;
        const label = win.document.createElement("div");
        label.className = "suppl-document-label";
        label.setAttribute("role", "heading");
        label.setAttribute("aria-level", "2");
        label.textContent = source.title || source.key;
        label.style.cssText = "margin:16px auto 8px;padding:4px 12px;max-width:90%;color:CanvasText;font:600 13px system-ui;text-align:center";
        page.before(label);
      }
    };
    app.initializedPromise.then(() => {
      if (disposed) return;
      continuous();
      app.eventBus.on("pagesloaded", headings);
      restore.push(() => app.eventBus.off("pagesloaded", headings));
    }).catch(reason => options.failed?.(String(reason.message || reason)));
    const controller = {
      get composite() { return composite; },
      async dispose() {
        if (disposed) return;
        disposed = true;
        active = null;
        if (app.pdfLoadingTask) tasks.add(app.pdfLoadingTask);
        const results = await Promise.allSettled(Array.from(tasks).map(destroy));
        const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
        for (const undo of restore.reverse()) {
          try { undo(); }
          catch (error) { if (!String(error.message).includes("dead object")) failures.push(error); }
        }
        win.removeEventListener("unload", unload);
        if (failures.length) throw new AggregateError(failures, "Continuous PDF worker cleanup failed");
      },
    };
    const unload = () => { controller.dispose().catch(reason => error(reason.message || reason)); };
    win.addEventListener("unload", unload, { once: true });
    return controller;
  }

  const api = { clone, shiftSortIndex, shiftPages, SequenceMap, CompositeDocument, installReader, install, deferReader };
  globalThis.SupplPDFSequence = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
