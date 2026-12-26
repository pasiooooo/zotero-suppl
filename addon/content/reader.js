(function () {
  "use strict";

  const SEQUENCE_URI = "chrome://zotero-suppl/content/pdf-sequence.js";
  function loadSubScript(url, target) {
    if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
      return Services.scriptloader.loadSubScriptWithOptions(url, { target, allowUnsafeURL: true });
    }
    return Services.scriptloader.loadSubScript(url, target);
  }
  const errorText = error => error?.message || String(error);
  const plain = value => JSON.parse(JSON.stringify(Components.utils.waiveXrays(value)));

  function patch(object, key, value, undo) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, { configurable: true, writable: true, value });
    undo.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key]);
  }

  async function flushAnnotations(manager, session) {
    const skip = manager._skipAnnotationSavingDebounce;
    manager._skipAnnotationSavingDebounce = true;
    try {
      for (let pass = 0; pass < 10; pass++) {
        await manager._triggerSaving();
        if (session) await session.annotationQueue;
        await Zotero.Promise.delay(0);
        if (!manager._unsavedAnnotations.size && !manager._savingInProgress) return;
      }
      if (!session) throw new Error("Unsaved annotations prevent restarting the reader");
    }
    finally { manager._skipAnnotationSavingDebounce = skip; }
  }

  class ReaderSession {
    constructor(service, host, items, sources) {
      this.service = service;
      this.app = service.app;
      this.host = host;
      this.items = items;
      this.sources = sources;
      this.undo = [];
      this.controllers = new Set();
      this.annotationSources = new Map();
      this.annotationItems = new Map();
      this.annotationQueue = Promise.resolve();
      this.stateQueue = Promise.resolve();
      this.releasing = Promise.resolve();
      this.cleanupErrors = [];
      this.statePath = PathUtils.join(this.app.dataDir, "reader", `${items[0].libraryID}-${items[0].key}.json`);
      this.loadGeneration = 0;
      this.attached = new Promise(resolve => { this.resolveAttached = resolve; });
      this.beginLoad();
    }

    beginLoad() {
      if (this.pendingLoad) this.rejectReady(new Error("Continuous PDF reader reloaded"));
      this.pendingLoad = true;
      this.loadGeneration++;
      this.ready = new Promise((resolve, reject) => {
        this.resolveReady = resolve;
        this.rejectReady = reject;
      });
      this.ready.catch(() => {});
    }

    into(value, win = this.outer) {
      return Components.utils.cloneInto(value, win);
    }

    error(error, readOnly = false) {
      const message = errorText(error);
      this.app.report(message);
      try {
        this.internal.setErrorMessage(message);
        if (readOnly) this.internal.setReadOnly(true);
        clearTimeout(this.errorTimeout);
        this.errorTimeout = setTimeout(() => {
          try { this.internal.setErrorMessage(null); }
          catch (error) { Zotero.logError(error); }
        }, 7000);
      }
      catch (error) { Zotero.logError(error); }
      return message;
    }

    enqueue(operation, done) {
      this.annotationQueue = this.annotationQueue.then(operation, operation);
      this.annotationQueue.then(() => done?.(), error => done?.(errorText(error)));
    }

    async attach(filesChecked = false) {
      // Zotero 11 moves the live reader, not just its document state, to another window.
      const move = this.host.moveToWindow;
      if (typeof move === "function") {
        patch(this.host, "moveToWindow", (...args) => {
          const id = move.apply(this.host, args);
          this.service.watchWindow(this.host._window);
          return id;
        }, this.undo);
      }
      const onLoad = event => {
        if (!this.host._iframe?.contentWindow || event.target !== this.host._iframe.contentWindow.document) return;
        const outer = this.host._iframe.contentWindow.wrappedJSObject || this.host._iframe.contentWindow;
        const create = outer.createReader;
        if (typeof create !== "function" || this.restoreEarlySDT || this.readerHook) return;
        loadSubScript(SEQUENCE_URI, outer);
        const bridge = Components.utils.cloneInto({ ready: done => this.attached.then(() =>
          done(this.closed ? "Continuous reader closed before loading text" : null)) }, outer, { cloneFunctions: true });
        const hook = outer.SupplPDFSequence.deferReader(outer, bridge);
        this.earlyReaderHook = hook;
        this.restoreEarlySDT = () => { hook.restoreSDT(); this.restoreEarlySDT = null; };
        this.undo.push(() => hook.restore());
        this.host._window.removeEventListener("DOMContentLoaded", onLoad, true);
      };
      if (this.host._window?.addEventListener) {
        this.host._window.addEventListener("DOMContentLoaded", onLoad, true);
        this.undo.push(() => this.host._window.removeEventListener("DOMContentLoaded", onLoad, true));
        const document = this.host._iframe?.contentWindow?.document;
        if (document && document.readyState !== "loading") onLoad({ target: document });
      }
      if (!filesChecked) await this.app.requireFiles(this.items);
      await this.host._initPromise;
      if (this.closed || this.host._isUninitialized || !this.host._internalReader || !this.host._iframeWindow) {
        throw new Error("Zotero native PDF reader is not initialized");
      }
      this.outer = this.host._iframeWindow.wrappedJSObject || this.host._iframeWindow;
      this.internal = Components.utils.waiveXrays(this.host._internalReader);
      this.originalReadOnly = this.internal._state.readOnly;
      if (this.internal._type !== "pdf" || !this.internal._annotationManager?._applyChanges || !this.internal._primaryView?._iframe) {
        throw new Error("Zotero continuous PDF reader requires the Zotero 10.0.7 reader interfaces");
      }
      await this.internal._primaryView.initializedPromise;
      await this.internal._primaryView._iframeWindow?.PDFViewerApplication?.initializedPromise;
      if (this.closed || this.host._isUninitialized) throw new Error("Continuous reader closed while initializing PDF");
      this.wasFrozen = !!this.internal._state.freeze;
      this.internal.freeze?.();
      await this.flush();
      try {
        this.savedState = await IOUtils.readJSON(this.statePath);
      }
      catch (error) {
        if (error.name !== "NotFoundError") Zotero.logError(error);
      }
      if (this.internal._state.readAloudState?.popupOpen || this.internal._readAloudManager?.active) {
        this.internal.toggleReadAloudPopup(false);
      }
      this.restoreEarlySDT?.();
      // A native load started before our hook still writes to the real reader; let it settle first.
      if (this.internal._sdtPromise) await this.internal._sdtPromise;
      if (this.closed || this.host._isUninitialized) throw new Error("Continuous reader closed while preparing text");
      // A fresh reader's early mode request is waiting for our own text bridge.
      if (!this.earlyReaderHook?.created) await this.internal._readingModeQueue;
      await this.internal._primarySDTView?.initializedPromise;
      await this.internal._secondarySDTView?.initializedPromise;
      if (this.closed || this.host._isUninitialized) throw new Error("Continuous reader closed while preparing text");
      if (this.internal._primarySDTView) await this.internal._setReadingMode(true, false);
      if (this.internal._secondarySDTView) await this.internal._setReadingMode(false, false);
      const secondaryTask = this.internal._secondaryView?._iframeWindow?.PDFViewerApplication?.pdfLoadingTask;
      if (secondaryTask) await secondaryTask.destroy();
      this.internal.disableSplitView();
      this.installReaderHooks(this.outer, this.internal);
      patch(this.host, "setAnnotations", async items => this.setAnnotations(items), this.undo);
      patch(this.host, "transferFromPDF", () => {
        this.error("Continuous reading keeps original PDFs unchanged; transferring PDF annotations is disabled");
      }, this.undo);
      const close = this.host.close;
      patch(this.host, "close", async (...args) => {
        try { await this.close({ reload: false }); }
        catch (error) { Zotero.logError(error); }
        if (this.host._isUninitialized) return;
        return close.apply(this.host, args);
      }, this.undo);
      const uninit = this.host.uninit;
      patch(this.host, "uninit", (...args) => {
        this.releaseViews();
        void this.close({ reload: false }).catch(error => Zotero.logError(error));
        return uninit.apply(this.host, args);
      }, this.undo);
      // Install hooks before reload so the new view starts with source-global caches.
      await this.host.reload();
      await this.ready;
      this.resolveAttached();
      const reload = this.host.reload;
      let reopening;
      patch(this.host, "reload", (...args) => {
        if (!Zotero.Listening4Reading) return reload.apply(this.host, args);
        if (!reopening) reopening = (async () => {
          const beforeClose = () => {
            if (this.closed || this.closing || this.service.quitting || this.app.active === false) throw new Error("Continuous reader closed during reload");
          };
          await this.app.requireFiles(this.items);
          beforeClose();
          // EchoRead retains PDF windows until its outer document unloads.
          this.reopenedHost = await this.service.reopenHost(this.host, (...args) => {
            if (this.service.quitting || this.app.active === false) throw new Error("Continuous reader closed during reload");
            return Zotero.Reader.open(...args);
          }, beforeClose);
          return this.reopenedHost;
        })().catch(error => { reopening = null; throw error; });
        return reopening;
      }, this.undo);
      this.app.report(`Continuous PDF reading: ${this.sources.length} attachments, ${this.sequence.numPages} pages`);
      return this;
    }

    installReaderHooks(outer, internal) {
      this.outer = outer;
      this.internal = Components.utils.waiveXrays(internal);
      loadSubScript(SEQUENCE_URI, this.outer);
      const bridge = Components.utils.cloneInto({
        save: (annotations, done) => {
          const input = plain(annotations);
          this.enqueue(() => this.saveAnnotations(input), done);
        },
        delete: (ids, done) => {
          const input = plain(ids);
          this.enqueue(() => this.deleteAnnotations(input), done);
        },
        validate: changes => {
          try {
            const sources = [];
            for (const [id, annotation] of plain(changes)) {
              if (!annotation) continue;
              const source = this.sequence.annotationSource(annotation, this.annotationSources.get(id));
              sources.push([id, source.itemID]);
            }
            for (const [id, itemID] of sources) this.annotationSources.set(id, itemID);
            return null;
          }
          catch (error) { return this.error(error); }
        },
        addToNote: annotations => {
          try { this.addToNote(plain(annotations)); }
          catch (error) { this.error(error); }
        },
        dataTransfer: (dataTransfer, annotations, fromText) => {
          try { this.dataTransfer(dataTransfer, plain(annotations), fromText); }
          catch (error) { this.error(error); }
        },
        state: (state, primary) => {
          if (primary && state && this.sequence && !this.closed) {
            try { this.setState(plain(state)); }
            catch (error) { this.error(error); }
          }
        },
        error: (text, fatal) => {
          if (fatal && (this.closed || this.closing)) return;
          this.error(text, fatal);
          if (fatal) { this.pendingLoad = false; this.rejectReady(new Error(text)); }
        },
        loadSDT: done => {
          this.loadSDT().then(structure => done(this.into(structure), null), error => done(null, errorText(error)));
        },
        beforeReload: done => {
          this.beginLoad();
          const generation = this.loadGeneration;
          this.internal.freeze?.();
          const release = async () => {
            await this.readerHook?.readingModeReady();
            await this.internal._readingModeQueue;
            await this.internal._primarySDTView?.initializedPromise;
            await this.internal._secondarySDTView?.initializedPromise;
            if (this.internal._primarySDTView) await this.internal._setReadingMode(true, false);
            if (this.internal._secondarySDTView) await this.internal._setReadingMode(false, false);
            this.releaseViews();
            await this.releasing;
            if (this.closed || this.closing || this.host._isUninitialized) throw new Error("Continuous reader closed during reload");
            if (generation !== this.loadGeneration) throw new Error("Continuous reader reload was replaced");
            this.clearOutline();
          };
          release().then(() => done(), error => {
            if (generation === this.loadGeneration && !this.closed && !this.closing) this.rejectReady(error);
            done(errorText(error));
          });
        },
      }, this.outer, { cloneFunctions: true });
      this.readerHook = this.outer.SupplPDFSequence.installReader(this.internal, bridge);
      const onViewer = event => {
        try {
          const detail = Components.utils.waiveXrays(event.detail);
          const win = detail.source?.wrappedJSObject || detail.source;
          if (win?.frameElement !== this.internal._primaryView?._iframe || this.closed) return;
          this.installIframe(win);
        }
        catch (error) {
          this.error(error, true);
          this.rejectReady(error);
        }
      };
      this.outer.document.addEventListener("webviewerloaded", onViewer, true);
      this.undo.push(() => this.outer.document.removeEventListener("webviewerloaded", onViewer, true));
    }

    async loadSDT() {
      await this.attached;
      if (this.closed) throw new Error("Continuous reader closed before loading text");
      const sources = await Promise.all(this.sources.map(async source => {
        const reader = await Zotero.SDT.getReader(source.itemID, { isPriority: true });
        if (!reader) throw new Error(`${source.title}: structured text is unavailable`);
        const structure = await reader.materialize();
        const pages = this.sequence.sources.find(entry => entry.itemID === source.itemID).numPages;
        if (structure.catalog?.pages?.length !== pages) throw new Error(`${source.title}: text and PDF page counts disagree`);
        return { ...source, structure };
      }));
      if (this.closed) throw new Error("Continuous reader closed while loading text");
      return globalThis.SupplSDTSequence.mergeSources(sources);
    }

    installIframe(win) {
      loadSubScript(SEQUENCE_URI, win);
      const generation = this.loadGeneration;
      const options = Components.utils.cloneInto({
        sources: this.sources,
        prepare: (sources, done) => {
          this.prepare(plain(sources), generation).then(() => done(), error => done(errorText(error)));
        },
        loaded: () => { void this.finishLoad(win, generation); },
        failed: message => {
          if (generation === this.loadGeneration) this.rejectReady(new Error(message));
        },
        error: (message, fatal) => { this.error(message, fatal); },
      }, win, { cloneFunctions: true });
      this.controllers.add(win.SupplPDFSequence.install(win, options));
    }

    async finishLoad(win, generation) {
      try {
        await Promise.all([
          win.PDFViewerApplication.pdfViewer.pagesPromise,
          this.internal._primaryView._pageLabelsPromise,
        ]);
        if (this.closed || generation !== this.loadGeneration) return;
        if (!this.wasFrozen) this.internal.unfreeze?.();
        this.pendingLoad = false;
        this.resolveReady(this);
        if (this.internal._state.sidebarView === "outline") {
          Promise.resolve(this.internal._primaryView.setSidebarView("outline")).catch(error => {
            if (!this.closed && generation === this.loadGeneration) this.error(error);
          });
        }
      }
      catch (error) {
        if (generation === this.loadGeneration) this.rejectReady(error);
      }
    }

    clearOutline() {
      this.internal._updateState(this.into({ outline: null,
        primaryViewStats: { ...this.internal._state.primaryViewStats, outlinePath: null },
        secondaryViewStats: { ...this.internal._state.secondaryViewStats, outlinePath: null },
      }));
    }

    releaseViews() {
      const controllers = Array.from(this.controllers);
      this.controllers.clear();
      let current;
      try {
        for (const view of [this.internal?._primaryView, this.internal?._secondaryView]) {
          if (view) {
            view._onSetOutline = () => {};
            view._onChangeViewStats?.cancel?.();
            view._onChangeViewStats = () => {};
          }
          for (const [name, handler] of Object.entries(view || {})) {
            if (name.startsWith("a11y") && typeof handler === "function") {
              handler.cancel?.();
              view[name] = () => {};
            }
          }
        }
        current = this.internal?._primaryView?._iframeWindow?.PDFViewerApplication;
      }
      catch (error) { if (!errorText(error).includes("dead object")) Zotero.logError(error); }
      if (!controllers.length && current?.pdfLoadingTask) {
        this.releasing = Promise.allSettled([this.releasing, current.pdfLoadingTask.destroy()]);
      }
      else {
        this.releasing = Promise.allSettled([this.releasing, ...controllers.map(controller => {
          try { return controller.dispose(); }
          catch (error) { Zotero.logError(error); return Promise.reject(error); }
        })]);
      }
      this.releasing.then(results => {
        for (const result of results) {
          if (result.status !== "rejected") continue;
          this.cleanupErrors.push(errorText(result.reason));
          Zotero.logError(result.reason);
        }
      });
    }

    async prepare(sources, generation) {
      if (this.closed || generation !== this.loadGeneration || sources.length !== this.sources.length
        || sources.some((source, index) => source.itemID !== this.sources[index].itemID || source.key !== this.sources[index].key)) {
        throw new Error("Continuous PDF sources changed while loading");
      }
      const sequence = new SupplPDFSequence.SequenceMap(sources);
      const annotations = [];
      for (const item of this.items) {
        const source = sequence.sources.find(source => source.itemID === item.id);
        for (const annotationItem of item.getAnnotations()) {
          const existingSource = this.annotationSources.get(annotationItem.key);
          if (existingSource !== undefined && existingSource !== item.id) {
            throw new Error("Annotation keys collide across source PDF attachments");
          }
          this.annotationSources.set(annotationItem.key, item.id);
          this.annotationItems.set(annotationItem.id, annotationItem.key);
          const annotation = await this.host._getAnnotation(annotationItem);
          if (annotation) {
            const mapped = SupplPDFSequence.shiftPages(annotation, source.offset);
            sequence.annotationSource(mapped, item.id);
            annotations.push(mapped);
          }
        }
      }
      if (this.closed || generation !== this.loadGeneration) throw new Error("Continuous PDF load was replaced");
      this.sequence = sequence;
      this.internal.setAnnotations(this.into(annotations));
      let state = plain(this.internal._state.primaryViewState || { pageIndex: 0, scale: "page-width" });
      const savedSource = this.sequence.sources.find(source => source.key === this.savedState?.sourceKey);
      if (savedSource && Number.isInteger(this.savedState.localPage)
        && this.savedState.localPage >= 0 && this.savedState.localPage < savedSource.numPages) {
        state = {
          ...this.savedState.viewState,
          pageIndex: this.sequence.global(savedSource, this.savedState.localPage),
        };
      }
      if (!Number.isInteger(state.pageIndex) || state.pageIndex < 0 || state.pageIndex >= this.sequence.numPages) state.pageIndex = 0;
      delete state.lastReadAloudPosition;
      const readAloud = this.savedState?.readAloud || { sourceKey: this.items[0].key,
        position: this.items[0].getAttachmentLastReadAloudPosition?.() };
      const readSource = this.sequence.sources.find(source => source.key === readAloud.sourceKey);
      if (readSource && readAloud.position != null) {
        try {
          const position = SupplPDFSequence.shiftPages(readAloud.position, readSource.offset);
          this.sequence.annotationSource({ position }, readSource.itemID);
          state.lastReadAloudPosition = position;
        }
        catch (error) { Zotero.logError(error); }
      }
      if (this.internal._state.readAloudState) {
        this.internal._state.readAloudState.savedPosition = this.into(state.lastReadAloudPosition ?? null);
      }
      state.scrollMode = state.spreadMode = 0;
      this.internal._state.primaryViewState = this.into(state);
      this.internal._primaryView._viewState = this.into(state);
    }

    async setAnnotations(items) {
      if (!this.sequence) await this.ready;
      if (this.closed) return;
      const annotations = [];
      for (const item of items) {
        const source = this.sequence.sources.find(source => source.itemID === item.parentID);
        if (!source || !item.isAnnotation()) continue;
        const previous = this.annotationSources.get(item.key);
        if (previous !== undefined && previous !== source.itemID) throw new Error("Annotation source changed externally");
        this.annotationSources.set(item.key, source.itemID);
        this.annotationItems.set(item.id, item.key);
        const annotation = await this.host._getAnnotation(item);
        if (annotation) {
          const mapped = SupplPDFSequence.shiftPages(annotation, source.offset);
          this.sequence.annotationSource(mapped, source.itemID);
          annotations.push(mapped);
        }
      }
      if (annotations.length) this.internal.setAnnotations(this.into(annotations));
    }

    localize(annotations) {
      return annotations.map(annotation => {
        const result = this.sequence.localAnnotation(annotation, this.annotationSources.get(annotation.id));
        return { ...result.annotation, attachmentItemID: result.source.itemID };
      });
    }

    async saveAnnotations(annotations) {
      const queue = new Zotero.Notifier.Queue();
      try {
        const localized = annotations.map(annotation => this.sequence.localAnnotation(annotation,
          this.annotationSources.get(annotation.id)));
        for (const { source, annotation } of localized) {
          const attachment = Zotero.Items.get(source.itemID);
          if (!attachment || attachment.deleted) throw new Error("Source PDF attachment no longer exists");
          annotation.key = annotation.id;
          const item = Zotero.Items.getByLibraryAndKey(attachment.libraryID, annotation.key);
          if (item && (!item.isAnnotation() || item.parentID !== attachment.id)) {
            throw new Error("Annotation does not belong to its source PDF attachment");
          }
          if (annotation.image && item && !item.isEditable()) {
            await Zotero.Annotations.saveCacheImage(item, this.host._dataURLtoBlob(annotation.image));
          }
          else {
            if (!attachment.isEditable() || (item && !item.isEditable())) throw new Error("Source PDF annotation is read-only");
            delete annotation.authorName;
            const options = { notifierQueue: queue, notifierData: { instanceID: this.host._instanceID } };
            if (annotation.onlyTextOrComment) options.notifierData.autoSyncDelay = Zotero.Notes.AUTO_SYNC_DELAY;
            const saved = await Zotero.Annotations.saveFromJSON(attachment, annotation, options);
            this.annotationSources.set(saved.key, attachment.id);
            this.annotationItems.set(saved.id, saved.key);
            if (annotation.image) await Zotero.Annotations.saveCacheImage(saved, this.host._dataURLtoBlob(annotation.image));
          }
        }
      }
      catch (error) {
        this.saveFailed = true;
        this.error(error, true);
        throw error;
      }
      finally {
        await Zotero.Notifier.commit(queue);
      }
    }

    async deleteAnnotations(keys) {
      const queue = new Zotero.Notifier.Queue();
      try {
        for (const key of keys) {
          const sourceID = this.annotationSources.get(key);
          if (sourceID === undefined) throw new Error("Annotation deletion has no source PDF attachment");
          const attachment = Zotero.Items.get(sourceID);
          if (!attachment) throw new Error("Source PDF attachment no longer exists");
          const item = Zotero.Items.getByLibraryAndKey(attachment.libraryID, key);
          if (!item) continue;
          if (!item.isAnnotation() || item.parentID !== sourceID) throw new Error("Annotation deletion source does not match its parent");
          if (!item.isEditable()) throw new Error("Source PDF annotation is read-only");
          await item.eraseTx({ notifierQueue: queue });
          this.annotationItems.delete(item.id);
          this.host.annotationItemIDs = this.host.annotationItemIDs.filter(id => id !== item.id);
          // Keep the source tombstone: Zotero undo can recreate an annotation after its database item is gone.
        }
      }
      catch (error) {
        this.error(error);
        throw error;
      }
      finally {
        await Zotero.Notifier.commit(queue);
      }
    }

    addToNote(annotations) {
      const localized = this.localize(annotations);
      const editor = this.host._window.ZoteroContextPane?.activeEditor?.getCurrentInstance();
      if (editor) {
        editor.focus();
        editor.insertAnnotations(localized);
      }
    }

    dataTransfer(dataTransfer, annotations, fromText) {
      const localized = this.localize(annotations);
      dataTransfer.setData("zotero/annotation", JSON.stringify(localized));
      if (fromText) return;
      const items = [Zotero.QuickCopy.annotationsToNote(localized)];
      const format = Zotero.QuickCopy.unserializeSetting(Zotero.QuickCopy.getNoteFormat());
      if (format.mode !== "export") return;
      const translators = Zotero.Translators;
      if (format.id === translators.TRANSLATOR_ID_MARKDOWN_AND_RICH_TEXT) {
        const markdown = { mode: "export", id: translators.TRANSLATOR_ID_NOTE_MARKDOWN, options: format.markdownOptions };
        const html = { mode: "export", id: translators.TRANSLATOR_ID_NOTE_HTML, options: format.htmlOptions };
        Zotero.QuickCopy.getContentFromItems(items, markdown, (result, worked) => {
          if (!worked) return;
          Zotero.QuickCopy.getContentFromItems(items, html, (rich, worked) => {
            if (!worked) return;
            dataTransfer.setData("text/plain", result.string.replace(/\r\n/g, "\n"));
            dataTransfer.setData("text/html", rich.string.replace(/\r\n/g, "\n"));
          });
        });
      }
      else {
        Zotero.QuickCopy.getContentFromItems(items, format, (result, worked) => {
          if (!worked) return;
          let text = result.string.replace(/\r\n/g, "\n");
          if (format.id === translators.TRANSLATOR_ID_NOTE_HTML) {
            text = new this.host._window.DOMParser().parseFromString(text, "text/html").body.innerHTML;
          }
          dataTransfer.setData("text/plain", text);
        });
      }
    }

    setState(state) {
      const { source, pageIndex } = this.sequence.at(state.pageIndex);
      const local = SupplPDFSequence.shiftPages(state, -source.offset);
      delete local.lastReadAloudPosition;
      local.scrollMode = local.spreadMode = 0;
      const item = Zotero.Items.get(source.itemID);
      if (!item) return;
      let readAloud = this.savedState?.readAloud;
      if ("lastReadAloudPosition" in state) {
        if (state.lastReadAloudPosition != null) {
          const readSource = this.sequence.annotationSource({ position: state.lastReadAloudPosition });
          readAloud = { sourceKey: readSource.key,
            position: SupplPDFSequence.shiftPages(state.lastReadAloudPosition, -readSource.offset) };
        }
        else readAloud = { sourceKey: readAloud?.sourceKey || source.key, position: null };
      }
      const readSource = readAloud && this.sequence.sources.find(entry => entry.key === readAloud.sourceKey);
      const readItem = readSource && Zotero.Items.get(readSource.itemID);
      this.stateQueue = this.service.queueState(async () => {
        if (readItem && JSON.stringify(readItem.getAttachmentLastReadAloudPosition()) !== JSON.stringify(readAloud.position)) {
          await readItem.setAttachmentLastReadAloudPosition(readAloud.position);
        }
        const changed = item.getAttachmentLastPageIndex() !== pageIndex;
        await item.setAttachmentLastPageIndex(pageIndex);
        // Native _setState repeats this setter without awaiting; the completed write makes that call a no-op.
        if (source.itemID === this.host.itemID) await this.host._setState(local);
        else if (changed) await Zotero.Notifier.trigger("pageChange", "file", source.itemID);
      }).catch(error => this.error(error));
      this.savedState = { sourceKey: source.key, localPage: pageIndex, viewState: local, ...(readAloud ? { readAloud } : {}) };
      clearTimeout(this.stateTimeout);
      this.stateTimeout = setTimeout(() => { void this.writeState(); }, 2000);
    }

    async writeState() {
      clearTimeout(this.stateTimeout);
      this.stateTimeout = null;
      const state = this.savedState;
      if (!state || this.closed) return;
      this.stateQueue = this.service.queueState(async () => {
        await IOUtils.makeDirectory(PathUtils.parent(this.statePath), { ignoreExisting: true });
        await IOUtils.writeJSON(this.statePath, state);
      }).catch(error => this.error(error));
      await this.stateQueue;
    }

    async flush() {
      const manager = this.internal?._annotationManager;
      if (manager) await flushAnnotations(manager, this);
      await this.writeState();
    }

    close(options = {}) {
      if (!this.closing) this.closing = this._close(options);
      return this.closing;
    }

    async _close({ reload = true } = {}) {
      this.internal?.freeze?.();
      if (this.internal?._readAloudManager?.active || this.internal?._state.readAloudState?.popupOpen) {
        this.internal.toggleReadAloudPopup(false);
      }
      try { await this.flush(); }
      catch (error) { Zotero.logError(error); }
      clearTimeout(this.errorTimeout);
      clearTimeout(this.stateTimeout);
      this.closed = true;
      this.resolveAttached();
      this.rejectReady(new Error("Continuous PDF reader closed"));
      await this.readerHook?.readingModeReady();
      await this.internal?._readingModeQueue;
      await this.internal?._primarySDTView?.initializedPromise;
      await this.internal?._secondarySDTView?.initializedPromise;
      if (this.internal?._primarySDTView) await this.internal._setReadingMode(true, false);
      if (this.internal?._secondarySDTView) await this.internal._setReadingMode(false, false);
      this.releaseViews();
      await this.releasing;
      try { this.readerHook?.restore(); }
      catch (error) { Zotero.logError(error); }
      for (const undo of this.undo.reverse()) {
        try { undo(); }
        catch (error) { Zotero.logError(error); }
      }
      this.service.sessions.delete(this.host);
      if (this.internal && !this.host._isUninitialized) {
        const annotations = [];
        for (const item of this.items[0].getAnnotations()) {
          const annotation = await this.host._getAnnotation(item);
          if (annotation) annotations.push(annotation);
        }
        this.internal.unsetAnnotations(this.into(Array.from(this.annotationSources.keys())));
        this.internal.setAnnotations(this.into(annotations));
        const state = await this.host._getState() || { pageIndex: 0, scale: "page-width" };
        this.internal._state.primaryViewState = this.into(state);
        if (this.internal._state.readAloudState) {
          this.internal._state.readAloudState.savedPosition = this.into(state.lastReadAloudPosition ?? null);
        }
        this.internal._readAloudSegments = null;
        if (!this.saveFailed) this.internal.setReadOnly(this.originalReadOnly);
        if (!this.wasFrozen) this.internal.unfreeze?.();
        if (reload) {
          if (Zotero.Listening4Reading) this.reopenedHost = await this.service.reopenHost(this.host);
          else {
            this.clearOutline();
            await this.host.reload();
            const host = this.host, internal = this.internal, view = internal._primaryView;
            if (!host._isUninitialized && internal._state.sidebarView === "outline") {
              const onSetOutline = view._onSetOutline;
              view._onSetOutline = outline => {
                if (!host._isUninitialized && internal._primaryView === view) return onSetOutline(outline);
              };
              // Zotero 11's native PDF view returns void. Older views can return a promise.
              Promise.resolve(view.setSidebarView("outline")).catch(error => {
                if (!host._isUninitialized && internal._primaryView === view) Zotero.logError(error);
              });
            }
          }
        }
      }
    }
  }

  class SupplReader {
    constructor(app) {
      this.app = app;
      this.sessions = new Map();
      this.stateQueue = Promise.resolve();
      this.windowRestores = new Map();
      this.quitObserver = { observe: (subject, _topic, data) => {
        const request = subject.QueryInterface(Components.interfaces.nsISupportsPRBool);
        if (request.data || (!this.quitting && !this.sessions.size)) return;
        request.data = true;
        if (this.quitting) return;
        // Finish while iframes are alive; a later observer may still cancel the renewed quit.
        this.quitting = this.shutdown({ reload: true }).then(() => {
          this.quitting = null;
          Zotero.Utilities.Internal.quit(data === "restart");
        }, error => { this.quitting = null; this.app.report(error.message); Zotero.logError(error); });
      } };
      Services.obs.addObserver(this.quitObserver, "quit-application-requested");
      this.quitWatching = true;
    }

    queueState(operation) {
      const pending = this.stateQueue.then(operation, operation);
      this.stateQueue = pending.catch(error => Zotero.logError(error));
      return pending;
    }

    watchWindow(win) {
      if (!this.quitWatching) {
        Services.obs.addObserver(this.quitObserver, "quit-application-requested");
        this.quitWatching = true;
      }
      if (!win?.addEventListener || this.windowRestores.has(win)) return;
      const undo = [], sessions = () => Array.from(this.sessions.values()).filter(session => session.host._window === win);
      const finish = async selected => {
        const results = await Promise.allSettled(selected.map(session => session.close({ reload: false })));
        for (const result of results) if (result.status === "rejected") Zotero.logError(result.reason);
      };
      const close = win.close;
      const finishWindow = async (selected, args) => {
        await finish(selected);
        const standalone = selected.find(session => Object.hasOwn(session.host, "_onClose"))?.host;
        // ReaderWindow.close also unregisters it; Window.close alone leaves a dead reader in the host list.
        if (standalone) {
          if (!standalone._isUninitialized) return standalone.close();
          return;
        }
        return close.apply(win, args);
      };
      if (typeof win.close === "function") {
        patch(win, "close", (...args) => {
          const selected = sessions();
          if (!selected.length) return close.apply(win, args);
          return finishWindow(selected, args);
        }, undo);
      }
      const tabs = win.Zotero_Tabs;
      if (tabs) {
        const close = tabs.close;
        patch(tabs, "close", (ids, ...args) => {
          const targets = Array.isArray(ids) ? ids.slice() : [ids || tabs.selectedID];
          // Zotero 10 rejects any batch containing its library tab synchronously.
          if (!tabs.isLibraryTab && targets.includes("zotero-pane")) return close.call(tabs, ids, ...args);
          const selected = sessions().filter(session => targets.includes(session.host.tabID));
          if (!selected.length) return close.call(tabs, ids, ...args);
          return finish(selected).then(() => close.call(tabs, targets, ...args));
        }, undo);
      }
      const onClose = event => {
        const selected = sessions();
        if (!selected.length) return;
        event.preventDefault();
        void finishWindow(selected, []);
      };
      win.addEventListener("close", onClose);
      undo.push(() => win.removeEventListener("close", onClose));
      const unload = () => {
        this.windowRestores.delete(win);
        for (const restore of undo.reverse()) restore();
      };
      win.addEventListener("unload", unload, { once: true });
      undo.push(() => win.removeEventListener("unload", unload));
      this.windowRestores.set(win, undo);
    }

    async reopenHost(host, openNative, beforeClose) {
      const internal = Components.utils.waiveXrays(host._internalReader), manager = internal._annotationManager;
      await flushAnnotations(manager);
      await host._flushState?.();
      beforeClose?.();
      const win = host._window, tabs = win.Zotero_Tabs;
      const tab = host.tabID && tabs._getTab(host.tabID);
      const multiWindow = host.tabID && typeof tabs.isLibraryTab === "function";
      const options = { title: host._title, tabID: undefined, openInWindow: !host.tabID, allowDuplicate: true,
        ...(multiWindow ? { window: win } : {}),
        ...(tab ? { tabIndex: tab.tabIndex, openInBackground: tabs.selectedID !== host.tabID } : {}) };
      const location = { pageIndex: internal._state.primaryViewState?.pageIndex || 0 };
      const itemID = host.itemID;
      if (multiWindow) {
        // Removing the last reader tab would otherwise close the window we need to reuse.
        await tabs.close(host.tabID, { skipWindowClose: true, skipHistory: true });
      } else await host.close();
      for (let pass = 0; pass < 250 && Zotero.Reader._readers.includes(host); pass++) await Zotero.Promise.delay(20);
      if (Zotero.Reader._readers.includes(host)) throw new Error("The previous reader did not close");
      const open = openNative || ((itemID, location, options) => Zotero.Reader.open(itemID, location, { ...options, supplSingle: true }));
      const replacement = await open(itemID, location, options);
      if (multiWindow && tab.tab?.pinned && replacement?.tabID) tabs.setPinned(replacement.tabID, true);
      return replacement;
    }

    async open(hostReader, orderedItems, openNative) {
      if (!Array.isArray(orderedItems) || orderedItems.length < 2) throw new Error("Continuous reading requires at least two PDFs");
      const main = orderedItems[0];
      const identities = new Set();
      const materials = new Set();
      const parentID = main.parentItemID || main.parentID;
      if (!parentID || hostReader.itemID !== main.id) throw new Error("Continuous reader must open the main PDF first");
      const sources = [];
      for (const item of orderedItems) {
        const metadata = this.app.metadata(item);
        if (!item.isPDFAttachment() || item.deleted || !metadata?.current
          || (item.parentItemID || item.parentID) !== parentID || item.libraryID !== main.libraryID) {
          throw new Error("Continuous PDF sources must be current attachments of the same parent item");
        }
        if (item === main && metadata.role !== "MAIN") throw new Error("The first continuous PDF must be main");
        if (!/^[A-Z0-9]{8}$/.test(item.key) || identities.has(item.id) || materials.has(metadata.materialId)) {
          throw new Error("Continuous PDF source identity or current version conflicts");
        }
        identities.add(item.id);
        materials.add(metadata.materialId);
        sources.push({
          itemID: item.id, key: item.key, libraryID: item.libraryID,
          title: item.getField("title") || item.key,
          url: `zotero://attachment/${Zotero.API.getLibraryPrefix(item.libraryID)}/items/${item.key}/`,
        });
      }
      const existing = this.sessions.get(hostReader);
      const filesChecked = !!existing || !!hostReader._internalReader;
      if (filesChecked) await this.app.requireFiles(orderedItems);
      if (existing && existing.sources.map(source => source.itemID).join() === sources.map(source => source.itemID).join()) {
        return existing.ready;
      }
      const restart = !!Zotero.Listening4Reading && !!hostReader._internalReader;
      if (existing) await existing.close({ reload: !restart });
      if (this.quitting) throw new Error("Continuous reader is closing for application quit");
      // EchoRead caches the document for the lifetime of the outer reader document.
      if (restart) hostReader = await this.reopenHost(hostReader, openNative);
      const session = new ReaderSession(this, hostReader, orderedItems, sources);
      this.sessions.set(hostReader, session);
      this.watchWindow(hostReader._window);
      try { return await session.attach(filesChecked); }
      catch (error) {
        if (session.internal) session.error(error, true); else this.app.report(errorText(error));
        await session.close();
        throw error;
      }
    }

    async notify(event, type, ids, extraData = {}) {
      if (type !== "item") return;
      extraData ||= {};
      for (const session of Array.from(this.sessions.values())) {
        if (session.closed) continue;
        if (["delete", "trash"].includes(event) && session.items.some(item => ids.includes(item.id)
          || ids.includes(item.parentItemID || item.parentID))) {
          session.host.close();
          continue;
        }
        if (event === "delete" || event === "trash") {
          const keys = ids.map(id => session.annotationItems.get(id) || extraData[id]?.key)
            .filter(key => key && session.annotationSources.has(key));
          if (keys.length) session.internal.unsetAnnotations(session.into(keys));
          for (const id of ids) session.annotationItems.delete(id);
        }
        else if (event === "add" || event === "modify") {
          const affected = [];
          for (const id of ids) {
            if (extraData[id]?.instanceID === session.host._instanceID) continue;
            const item = await Zotero.Items.getAsync(id);
            if (item?.isAnnotation() && item.parentID !== session.host.itemID
              && session.items.some(source => source.id === item.parentID)) affected.push(item);
          }
          if (affected.length) await session.setAnnotations(affected);
        }
      }
    }

    async shutdown({ reload = true } = {}) {
      await Promise.all(Array.from(this.sessions.values()).map(session => session.close({ reload })));
      await this.stateQueue;
      if (this.quitWatching) {
        Services.obs.removeObserver(this.quitObserver, "quit-application-requested");
        this.quitWatching = false;
      }
      for (const undo of this.windowRestores.values()) for (const restore of undo.reverse()) restore();
      this.windowRestores.clear();
    }
  }

  globalThis.SupplReader = SupplReader;
  if (typeof module !== "undefined" && module.exports) module.exports = SupplReader;
})();
