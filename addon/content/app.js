(function () {
  "use strict";
  const M = globalThis.SupplModel;
  const L = globalThis.SupplL10n;
  function loadSubScript(url, target) {
    if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
      return Services.scriptloader.loadSubScriptWithOptions(url, { target, allowUnsafeURL: true });
    }
    return Services.scriptloader.loadSubScript(url, target);
  }

  class SupplApp {
    constructor() {
      this.active = true;
      this.cache = new WeakMap();
      this.errors = new Map();
      this.fileErrors = new Map();
      this.parentIDs = new Map();
      this.pendingItems = new Map();
      this.notificationDrain = Promise.resolve();
      this.queues = new Map();
      this.restores = [];
      this.windows = new Map();
      this.libraryViews = new Map();
      this.managerWindows = new Set();
      this.outlineReaders = new Map();
      this.model = M;
      this.ui = globalThis.SupplUI;
      this.mutating = 0;
    }

    async init(info) {
      Object.assign(this, info);
      this.dataDir = PathUtils.join(Zotero.DataDirectory.dir, "suppl");
      await IOUtils.makeDirectory(this.dataDir, { ignoreExisting: true });
      this.files = new globalThis.SupplFiles(this);
      this.reader = new globalThis.SupplReader(this);
      const addon = await this.refreshCompatibility();
      if (addon) {
        try { this.bindPluginDescription(addon); }
        catch (error) { Zotero.logError(error); }
      }
      const ids = await Zotero.DB.columnQueryAsync(
        "SELECT DISTINCT itemID FROM itemTags JOIN tags USING (tagID) WHERE tags.name LIKE ? OR tags.name LIKE ?",
        ["suppl/v1:%", "zotero-suppl:v1:%"]
      );
      for (const id of ids) {
        try {
          const item = await Zotero.Items.getAsync(id);
          if (item && !item.deleted && !this.isExcluded(item)) {
            const record = await this.readMetadata(item);
            if (record && item.isEditable() && this.setMetadata(item, record)) await item.saveTx();
          }
        } catch (error) { this.errors.set(id, this.t("标签迁移未保存：{reason}", { reason: this.t(error.message) })); Zotero.logError(error); }
      }
      this.installHooks();
      this.startOutlineTracking();
      this.observer = Zotero.Notifier.registerObserver({
        notify: (event, type, ids, extraData) => this.notify(event, type, ids, extraData)
      }, ["item"], "zotero-suppl");
      this.paneID = await Zotero.PreferencePanes.register({
        pluginID: this.id, id: "zotero-suppl-preferences", label: "Zotero Suppl",
        image: this.rootURI + "content/icon.svg",
        src: this.rootURI + "content/prefs.xhtml", scripts: [this.rootURI + "content/prefs.js"]
      });
      this.registerMenus();
      const treePref = Zotero.Prefs.registerObserver("extensions.zotero-suppl.collectionGuides", () => {
        for (const entry of this.libraryViews.values()) this.updateCollectionGuides(entry);
      }, true);
      this.restores.push(() => Zotero.Prefs.unregisterObserver(treePref));
      for (const win of Zotero.getMainWindows()) this.addWindow(win);
      this.ready = true;
    }

    pref(name, fallback) {
      const value = Zotero.Prefs.get("extensions.zotero-suppl." + name, true);
      return value === undefined ? fallback : value;
    }

    get locale() { return L.resolveLocale(this.pref("language", "auto"), Zotero, globalThis.Services); }

    get labels() { return Object.fromEntries(M.TYPES.map(type => [type.role, this.t(type.label)])); }

    t(message, args) { return L.t(message, args, this.locale); }

    localize(root) { L.localize(root, this.locale); }

    setLanguage(value) {
      if (!["auto", "en-US", "zh-CN"].includes(value)) throw new Error(this.t("不支持的界面语言"));
      Zotero.Prefs.set("extensions.zotero-suppl.language", value, true);
      for (const win of this.windows.keys()) this.updateToolbar(win);
      this.notifyManagers("suppl-language-changed");
      this.refreshOutlines();
      return value;
    }

    setOutlineDepth(value) {
      const depth = Number(value);
      if (!["number", "string"].includes(typeof value) || String(value).trim() === ""
        || !Number.isInteger(depth) || depth < 1 || depth > 20) throw new Error(this.t("请输入 1 到 20 的整数"));
      Zotero.Prefs.set("extensions.zotero-suppl.outlineDepth", depth, true);
      this.refreshOutlines();
      return depth;
    }

    refreshOutlines() {
      for (const entry of this.outlineReaders.values()) {
        try { entry.restore?.refresh?.(); } catch (error) { Zotero.logError(error); }
      }
    }

    setAutoExpandThreshold(value) {
      const count = Number(value);
      if (!["number", "string"].includes(typeof value) || String(value).trim() === ""
        || !Number.isInteger(count) || count < 0 || count > 1000) throw new Error(this.t("请输入 0 到 1000 的整数"));
      Zotero.Prefs.set("extensions.zotero-suppl.autoExpandThreshold", count, true);
      return count;
    }

    scopeLabel(scope) {
      if (!scope) return this.t("全局材料");
      if (scope.kind === "items") return scope.label === "当前目录" ? this.t("当前目录")
        : this.t("所选 {count} 个条目", { count: scope.parentIDs.length });
      const prefix = scope.kind === "collection" ? "目录：" : "资料库：";
      return this.t(prefix) + (scope.name || scope.label?.replace(prefix, "") || "");
    }

    updateToolbarButton(button) {
      if (!button) return;
      button.setAttribute("tooltiptext", this.t("左键：管理所选条目或目录；右键：全局材料 · Zotero Suppl"));
      button.setAttribute("aria-label", this.t("管理所选条目或目录，右键打开全局材料"));
    }

    updateToolbar(win) {
      this.updateToolbarButton(win.document?.getElementById("zotero-suppl-toolbar"));
      for (const entry of this.libraryViews.values()) {
        if (entry.win === win) this.updateToolbarButton(entry.button);
      }
    }

    suffixFor(role) { return M.normalizeSuffix(this.pref("suffix." + role, "")) || M.defaultSuffix(role); }

    setExcludePatterns(value) {
      M.parseExclusions(value);
      Zotero.Prefs.set("extensions.zotero-suppl.excludePatterns", value, true);
      this.notifyManagers();
      return value;
    }

    notifyManagers(event = "suppl-refresh-requested") {
      for (const win of this.managerWindows) if (!win.closed) win.dispatchEvent(new win.Event(event));
    }

    isExcluded(item) {
      const value = this.pref("excludePatterns", "");
      if (this.excludeRules?.value !== value) this.excludeRules = { value, patterns: M.parseExclusions(value) };
      return this.excludeRules.patterns.some(pattern => pattern.test(item.attachmentFilename || ""));
    }

    setSuffix(role, value) {
      M.defaultSuffix(role);
      const suffix = M.normalizeSuffix(value);
      Zotero.Prefs.set("extensions.zotero-suppl.suffix." + role, suffix, true);
      return suffix;
    }

    filenameFor(name, record) { return M.filenameFor(name, record, { suffix: this.suffixFor(record.role) }); }

    async rememberFilenameSuffix(item, record, result, suffix) {
      if (result !== true || !record) return result;
      suffix ??= this.suffixFor(record.role);
      if ((record.filenameSuffix ?? M.defaultSuffix(record.role)) === suffix) return result;
      const updated = { ...record };
      if (suffix === M.defaultSuffix(record.role)) delete updated.filenameSuffix;
      else updated.filenameSuffix = suffix;
      if (this.setMetadata(item, updated)) await item.saveTx();
      return result;
    }

    async citationKeyFor(parent) {
      await Zotero.Items.loadDataTypes([parent]);
      let key;
      try { key = parent.getField("citationKey"); } catch (_) {}
      if (!key) { try { key = Zotero.BetterBibTeX?.KeyManager?.get(parent.id)?.citationKey; } catch (_) {} }
      if (!key) {
        const extra = parent.getField("extra") || "";
        const keys = [...new Set([...extra.matchAll(/^(?:citation[ -]?key|bibtex):\s*(.+)$/gim)].map(match => match[1].trim()))];
        if (keys.length > 1) throw new Error(this.t("条目包含多个 citekey，请先修正 Citation Key"));
        key = keys[0];
      }
      if (typeof key !== "string" || !key.trim()) throw new Error(this.t("条目没有 citekey，请先在 Zotero 或 Better BibTeX 中设置 Citation Key"));
      return key.trim();
    }

    async requireFiles(items) {
      for (const item of items) {
        if (!await item.getFilePathAsync()) {
          const message = this.t("文件缺失：{filename}", { filename: item.attachmentFilename || item.getField("title") || item.key });
          this.fileErrors.set(item.id, message);
          throw new Error(message);
        }
        if (["zh-CN", "en-US"].some(locale => this.fileErrors.get(item.id)?.startsWith(L.t("文件缺失：{filename}", { filename: "" }, locale)))) this.fileErrors.delete(item.id);
      }
    }

    metadata(item) { return this.isExcluded(item) ? null : this.cache.get(item) || null; }

    cacheRecord(item, record) {
      if (record) this.cache.set(item, record);
      else this.cache.delete(item);
      if (record && item.id && item.parentID) this.parentIDs.set(item.id, item.parentID);
      else this.parentIDs.delete(item.id);
      return record;
    }

    async readMetadata(item) {
      await Zotero.Items.loadDataTypes([item]);
      return this.readLoadedMetadata(item);
    }

    readLoadedMetadata(item) {
      try {
        this.errors.delete(item.id);
        return this.cacheRecord(item, M.readMetadata(item.getTags()));
      } catch (error) {
        if (item.id) this.errors.set(item.id, error.message);
        else Zotero.logError(error);
        return this.cacheRecord(item, null);
      }
    }

    async attachmentsFor(parent, load = false) {
      await Zotero.Items.loadDataTypes([parent]);
      const children = (await Zotero.Items.getAsync(parent.getAttachments())).filter(item => item?.isFileAttachment());
      if (load && children.length) await Zotero.Items.loadDataTypes(children);
      return children.filter(item => this.isMaterialFile(item, parent.id));
    }

    isMaterialFile(item, parentID = item?.parentID) {
      return parentID && item?.parentID === parentID && !item.deleted && item.isFileAttachment() && !this.isExcluded(item);
    }

    requireMaterial(item, parentID) {
      if (!this.active) throw new Error(this.t("操作已取消"));
      if (!this.isMaterialFile(item, parentID)) throw new Error(this.t("来源附件已变化，请重新检查"));
      if (!item.isEditable()) throw new Error(this.t("当前文库无写入权限"));
      return item;
    }

    async recordsFor(parent) {
      return this.recordsFromLoaded(await this.attachmentsFor(parent, true));
    }

    recordsFromLoaded(items) {
      const records = [];
      for (const item of items) {
        const record = this.readLoadedMetadata(item);
        if (record) records.push({ ...record, itemID: item.id });
      }
      return records;
    }

    *managedRecords(parent, includeTrashed = false) {
      // Synchronous native hooks can run before Zotero loads childItems.
      const ids = parent._loaded?.childItems ? parent.getAttachments(includeTrashed) : this.parentIDs.keys();
      for (const id of ids) {
        if (!this.parentIDs.has(id)) continue;
        const child = Zotero.Items.get(id);
        if (child?.parentID !== parent.id || (!includeTrashed && child.deleted)) continue;
        const record = this.metadata(child);
        if (record) yield { ...record, itemID: id };
      }
    }

    uuid() { return Services.uuid.generateUUID().toString().slice(1, -1); }

    setMetadata(item, record) {
      const tag = M.encodeMetadata(record);
      const before = item.getTags();
      const tags = before.filter(t => !M.isClassificationTag(t.tag))
        .map(t => t.tag.startsWith("zotero-suppl:sha256:") ? { ...t, tag: t.tag.replace("zotero-suppl:", "suppl/").toLowerCase() } : t);
      tags.push({ tag, type: 1 });
      if (record.filenameSuffix !== undefined) tags.push({ tag: M.SUFFIX_TAG + M.encodeSuffix(M.normalizeSuffix(record.filenameSuffix)), type: 1 });
      if (record.role !== "MAIN") tags.push({ tag: "suppl/" + (record.role === "OTHER" ? "misc" : record.role.toLowerCase()), type: 1 });
      this.cacheRecord(item, { ...record });
      const changed = JSON.stringify(before) !== JSON.stringify(tags);
      if (changed) item.setTags(tags);
      return item.setField("title", M.titleFor(record)) || changed;
    }

    patch(object, name, factory) {
      const original = object[name];
      const replacement = factory(original);
      object[name] = replacement;
      this.restores.push(() => { if (object[name] === replacement) object[name] = original; });
    }

    // Zotero 11's openInWindow reuses an existing tab even with allowDuplicate.
    // Its new window loads through Reader.open again, without custom options.
    async openSingleWindow(itemID, location, { title, primaryViewState, secondViewState }) {
      const win = Zotero.openMainWindow({ readerTabState: { itemID, title, primaryViewState, secondViewState } });
      this.singleWindows.set(win, itemID);
      try {
        await new Promise(resolve => win.addEventListener("load", resolve, { once: true }));
        await win.ZoteroPane.loadedPromise;
        const tabs = win.Zotero_Tabs, id = tabs.getTabIDByItemID(itemID);
        await tabs.getLoadPromise(id);
        const reader = Zotero.Reader.getByTabID(id);
        if (reader && location) reader.navigate(location);
        return reader;
      } finally { this.singleWindows.delete(win); }
    }

    installHooks() {
      const app = this;
      this.patch(Zotero.Utilities.Internal, "quit", original => function (...args) {
        if (app.active) {
          // Zotero's internal quit bypasses the window quit-request notification.
          const request = Components.classes["@mozilla.org/supports-PRBool;1"].createInstance(Components.interfaces.nsISupportsPRBool);
          Services.obs.notifyObservers(request, "quit-application-requested", args[0] ? "restart" : null);
          if (request.data) return;
        }
        return original.apply(this, args);
      });
      const prototype = Zotero.Item.prototype;
      this.patch(prototype, "setField", original => function (field, value, loadIn) {
        const record = app.active && !loadIn && app.metadata(this);
        if (record && (field === "title" || field === Zotero.ItemFields.getID("title"))) value = M.titleFor(record);
        return original.call(this, field, value, loadIn);
      });
      this.patch(prototype, "fromJSON", original => function (...args) {
        if (!app.active || !args[0]?.tags) return original.apply(this, args);
        // Native fromJSON writes the incoming title through our setField hook.
        const previous = app.cache.get(this);
        if (previous) app.cache.delete(this);
        let result;
        try { result = original.apply(this, args); }
        catch (error) {
          if (previous) app.cache.set(this, previous);
          throw error;
        }
        if (this.isAttachment()) {
          try {
            const record = app.readLoadedMetadata(this);
            if (record && !app.isExcluded(this)) this.setField("title", M.titleFor(record));
          } catch (error) { Zotero.logError(error); }
        }
        return result;
      });
      this.patch(prototype, "renameAttachmentFile", original => async function (name, ...args) {
        const record = app.active && app.metadata(this);
        if (!record) return original.call(this, name, ...args);
        // Native saves must not start maintenance before the applied suffix is persisted.
        return app.mutate(async () => {
          let appliedSuffix;
          const parentID = this.parentID;
          const canWrite = () => app.active && app.isMaterialFile(this, parentID) && this.isEditable();
          const finish = result => result === true && canWrite()
            ? app.rememberFilenameSuffix(this, record, result, appliedSuffix) : result;
          try {
            appliedSuffix = app.suffixFor(record.role);
            const proposed = name, external = name !== this.attachmentFilename;
            name = M.filenameFor(proposed, record, { suffix: appliedSuffix, external });
            if (this.id && name !== this.attachmentFilename && await app.hasFileAliases(this)) {
              app.fileErrors.set(this.id, app.t("多个附件使用同一文件，已保留原路径；请先处理共享文件引用。"));
              return -2;
            }
            const options = typeof args[0] === "boolean"
              ? { overwrite: args[0], unique: args[1], updateTitle: false, out: {} } : args[0];
            if (options?.unique) {
              // Native unique names append the number after the marker; try canonical names atomically instead.
              const nativeOptions = { ...options, overwrite: false, unique: false };
              const rest = args.slice(typeof args[0] === "boolean" ? 2 : 1);
              let number = 1;
              while (true) {
                if (!canWrite()) return -2;
                const result = await original.call(this, name, nativeOptions, ...rest);
                if (result !== -1) return finish(result);
                name = M.filenameFor(proposed, record, { suffix: appliedSuffix, external, collision: ++number });
              }
            }
          } catch (error) { app.fileErrors.set(this.id, error.message); Zotero.logError(error); return -2; }
          return canWrite() ? finish(await original.call(this, name, ...args)) : -2;
        });
      });
      this.patch(Zotero.Attachments, "getFileBaseNameFromItem", original => function (item, options, ...rest) {
        if (app.active && options?.attachmentTitle && typeof options === "object" && item?.isRegularItem?.()) {
          for (const record of app.managedRecords(item, true)) {
            if (M.titleFor(record) !== options.attachmentTitle) continue;
            options = { ...options, attachmentTitle: "" };
            break;
          }
        }
        return original.call(this, item, options, ...rest);
      });
      this.patch(prototype, "getBestAttachment", original => async function (...args) {
        if (app.active && this.isRegularItem()) {
          const records = [...app.managedRecords(this)];
          if (records.some(record => record.role === "MAIN")) {
            const main = M.resolveMaterials(records).current.find(record => record.role === "MAIN");
            return main ? Zotero.Items.get(main.itemID) : null;
          }
        }
        return original.apply(this, args);
      });
      this.singleWindows = new WeakMap();
      this.patch(Zotero.Reader, "open", original => async function (...args) {
        const options = args[2];
        if (app.active && options?.supplSingle && options.openInWindow && Number.parseInt(Zotero.version, 10) >= 11) {
          return app.openSingleWindow(args[0], args[1], options);
        }
        const single = options?.supplSingle || (options?.window && app.singleWindows.get(options.window) === args[0]);
        const item = Zotero.Items.get(args[0]);
        const record = item && app.metadata(item);
        let ordered;
        const continuousMain = app.active && !single && app.pref("continuous", true) && record?.role === "MAIN" && record.current;
        if (continuousMain) {
          // Native Reader.open resolves its default owner at call time. Preserve
          // that window while metadata and missing-file checks are pending.
          if (!options?.window && !options?.openInWindow && Number.parseInt(Zotero.version, 10) >= 11) {
            args[2] = { ...options, window: Zotero.getMainWindow() };
          }
          try {
            const parent = Zotero.Items.get(item.parentID);
            const resolved = M.resolveMaterials(await app.recordsFor(parent));
            if (resolved.conflicts.length) throw new Error(app.t("材料版本存在冲突，请在附件管理中选择当前版本。"));
            const others = resolved.current.filter(r => r.role !== "MAIN")
              .sort((a, b) => (a.role === "SUPPLEMENT" ? -1 : 0) - (b.role === "SUPPLEMENT" ? -1 : 0)
                || a.role.localeCompare(b.role) || a.index - b.index)
              .map(r => Zotero.Items.get(r.itemID)).filter(child => child.isPDFAttachment());
            if (others.length) ordered = [item, ...others];
          } catch (error) { app.report(app.t("连续阅读未启用：{reason}", { reason: app.t(error.message) })); Zotero.logError(error); }
        }
        if (continuousMain) {
          try { await app.requireFiles(ordered || [item]); }
          catch (error) { app.report(error.message); throw error; }
        }
        let reader = await original.apply(this, args);
        if (reader && ordered) {
          try {
            const session = await app.reader.open(reader, ordered, (itemID, location, options) =>
              original.call(this, itemID, location, { ...args[2], ...options }));
            reader = session.host;
          } catch (error) { app.report(app.t("连续阅读未启用：{reason}", { reason: app.t(error.message) })); Zotero.logError(error); }
        }
        if (reader) void app.enhanceOutline(reader);
        return reader;
      });
    }

    startOutlineTracking() {
      this.outlineHandler = ({ reader }) => { void this.enhanceOutline(reader); };
      Zotero.Reader.registerEventListener("renderToolbar", this.outlineHandler, this.id);
      for (const reader of Zotero.Reader._readers) void this.enhanceOutline(reader);
    }

    async enhanceOutline(reader) {
      if (!this.active || reader?._type !== "pdf" || reader._isUninitialized || reader._isTabClosed || this.outlineReaders.has(reader)) return;
      const entry = { active: true };
      this.outlineReaders.set(reader, entry);
      try {
        const uninit = reader.uninit, descriptor = Object.getOwnPropertyDescriptor(reader, "uninit");
        const app = this;
        const wrappedUninit = function (...args) {
          app.forgetOutline(reader, entry);
          return Reflect.apply(uninit, this, args);
        };
        Object.defineProperty(reader, "uninit", { configurable: true, writable: true, value: wrappedUninit });
        entry.restoreUninit = () => {
          if (reader.uninit !== wrappedUninit) return;
          if (descriptor) Object.defineProperty(reader, "uninit", descriptor); else delete reader.uninit;
        };
        await reader._initPromise;
        if (this.outlineReaders.get(reader) !== entry) return;
        if (!this.active || !entry.active || reader._isUninitialized || reader._isTabClosed) {
          this.forgetOutline(reader, entry);
          return;
        }
        const outer = reader._iframeWindow?.wrappedJSObject;
        if (!outer || !reader._internalReader) {
          this.forgetOutline(reader, entry);
          return;
        }
        entry.outer = outer;
        entry.unload = event => {
          if (event.target === outer.document) this.forgetOutline(reader, entry);
        };
        outer.addEventListener("unload", entry.unload);
        // Reader state and React share this realm; load the enhancer alongside them.
        loadSubScript(this.rootURI + "content/outline-titles.js", outer);
        loadSubScript(this.rootURI + "content/outline.js", outer);
        this.outlineStyle ??= Zotero.File.getContentsFromURL(this.rootURI + "content/outline.css");
        const options = Components.utils.cloneInto({
          getDepth: () => this.pref("outlineDepth", 3), getLabel: message => this.t(message)
        }, outer, { cloneFunctions: true });
        entry.restore = outer.SupplOutline.install(reader._internalReader, this.outlineStyle, options);
      } catch (error) {
        this.forgetOutline(reader, entry);
        if (this.active) Zotero.logError(error);
      }
    }

    forgetOutline(reader, expected) {
      const entry = this.outlineReaders.get(reader);
      if (!entry || (expected && entry !== expected)) return;
      entry.active = false;
      this.outlineReaders.delete(reader);
      try { entry.restore?.(); } catch (error) { Zotero.logError(error); }
      try { entry.outer?.removeEventListener("unload", entry.unload); } catch (error) { Zotero.logError(error); }
      try { entry.restoreUninit?.(); } catch (error) { Zotero.logError(error); }
    }

    enqueue(parentID, task) {
      const next = (this.queues.get(parentID) || Promise.resolve()).catch(() => {}).then(task);
      this.queues.set(parentID, next);
      return next.finally(() => { if (this.queues.get(parentID) === next) this.queues.delete(parentID); });
    }

    async mutate(task) {
      this.mutating++;
      try { return await task(); } finally {
        this.mutating--;
        if (!this.mutating && this.pendingItems.size) {
          const changes = new Map(this.pendingItems);
          this.pendingItems.clear();
          this.notificationDrain = this.notificationDrain.catch(() => {}).then(() => this.processItems(changes));
          this.notificationDrain.catch(error => Zotero.logError(error));
        }
      }
    }

    async hasFileAliases(item) {
      const source = await item.getFilePathAsync();
      if (!source) return false;
      const identity = path => {
        const file = Zotero.File.pathToFile(path);
        file.normalize();
        const absolute = (file.isSymlink() ? file.target : file.path).replaceAll("\\", "/");
        return Zotero.isWin ? absolute.toLowerCase() : absolute;
      };
      const original = identity(source);
      const ids = await Zotero.DB.columnQueryAsync("SELECT itemID FROM itemAttachments WHERE linkMode = ?",
        [Zotero.Attachments.LINK_MODE_LINKED_FILE]);
      for (const id of ids) {
        if (id === item.id) continue;
        const candidate = await Zotero.Items.getAsync(id);
        if (!candidate || candidate.deleted) continue;
        const path = await candidate.getFilePathAsync();
        if (path && identity(path) === original) return true;
      }
      return false;
    }

    async restoreMetadata(items) {
      await Zotero.Tags.init();
      for (const item of items) {
        this.cache.delete(item);
        await item.reload(["primaryData", "itemData", "tags"], true);
        item._clearChanged();
        await this.readMetadata(item);
      }
    }

    async detectRole(item, roleHint, overwrite = false) {
      const old = overwrite && this.metadata(item);
      const title = item.getField("title");
      const input = { filename: old ? M.filenameFor(item.attachmentFilename, { ...old, numbered: false }, { suffix: "" })
        : item.attachmentFilename, title: old && title === M.titleFor(old) ? "" : title, contentType: item.attachmentContentType, roleHint };
      let role = M.classify(input);
      if (item.isPDFAttachment() && (overwrite || !role)) {
        if (!await item.getFilePathAsync()) {
          throw new Error(this.t("文件缺失；分类已保留"));
        }
        const text = await Zotero.PDFWorker.getFullText(item.id, 2, false);
        if (typeof text?.text !== "string" || !text.text.trim()) throw new Error(this.t("PDF 文字不可用，分类未更改"));
        const parent = item.parentID && await Zotero.Items.getAsync(item.parentID);
        if (parent) await Zotero.Items.loadDataTypes([parent]);
        role = M.classify({ ...input, text: text.text, parentTitle: parent?.getField("title") || "", parentDOI: parent?.getField("DOI") || "" });
      }
      return role;
    }

    async identifyAttachments(items) {
      const results = [];
      const selected = [...items].filter(item => this.isMaterialFile(item) && item.isPDFAttachment());
      for (const [item, parentID] of selected.map(item => [item, item.parentID])) {
        try {
          const role = await this.enqueue(parentID, () => this.mutate(async () => {
            this.requireMaterial(item, parentID);
            await this.readMetadata(item);
            if (this.errors.has(item.id)) throw new Error(this.errors.get(item.id));
            const detected = await this.detectRole(item, undefined, true);
            await this.changeRole(item, detected || "", parentID, true);
            return detected;
          }));
          results.push({ itemID: item.id, role });
        } catch (error) { results.push({ itemID: item.id, error: error.message }); }
      }
      this.notifyManagers();
      return results;
    }

    async manageParent(parent, force = false, classify = true) {
      return this.enqueue(parent.id, () => this.mutate(async () => {
        if (!this.active) return;
        const items = await this.attachmentsFor(parent, true);
        const records = this.recordsFromLoaded(items);
        const lastIndex = new Map();
        const failures = [];
        let legacy = {};
        const raw = Zotero.Prefs.get("extensions.zotassets.roleData", true);
        if (raw) {
          try { legacy = JSON.parse(raw); } catch (error) { Zotero.logError(error); }
        }
        for (const item of items) {
          if (!classify || !this.isMaterialFile(item, parent.id) || this.cache.has(item) || this.errors.has(item.id) || !item.isEditable()) continue;
          const hint = legacy[item.libraryID + ":" + item.key]?.role;
          let role;
          try { role = await this.detectRole(item, hint); }
          catch (error) {
            Zotero.logError(error);
            const message = this.t("{title}：{message}", { title: item.attachmentFilename, message: error.message });
            failures.push(message); this.report(message); continue;
          }
          if (!role || !this.isMaterialFile(item, parent.id) || (role === "MAIN" && records.some(r => r.role === role && r.current))) continue;
          const last = lastIndex.get(role);
          const index = last && last < Number.MAX_SAFE_INTEGER ? last + 1 : M.nextIndex(records, role);
          lastIndex.set(role, index);
          records.push({ materialId: this.uuid(), attachmentUid: this.uuid(), role, index,
            version: 1, current: true, numbered: false, itemID: item.id });
        }
        const conflicts = M.resolveMaterials(records).conflicts;
        const conflicted = new Set(conflicts.map(c => c.materialId));
        for (const record of M.numberMaterials(records)) {
          if (conflicted.has(record.materialId)) continue;
          const item = Zotero.Items.get(record.itemID);
          if (!this.active || !this.isMaterialFile(item, parent.id) || !item.isEditable()) continue;
          const changed = this.setMetadata(item, record);
          if (changed || item.hasChanged() || this.fileErrors.has(item.id) || !item.attachmentFilename
            || this.filenameFor(item.attachmentFilename, record) !== item.attachmentFilename) await this.applyRecord(item, record, changed);
        }
        return { failures };
      }));
    }

    async applyRecord(item, record, changed = this.setMetadata(item, record)) {
      const parentID = item.parentID;
      if (changed || item.hasChanged()) await item.saveTx();
      const path = await item.getFilePathAsync();
      if (!this.active || !this.isMaterialFile(item, parentID)) return;
      if (!item.isEditable()) throw new Error(this.t("当前文库无写入权限"));
      if (!path) { this.fileErrors.set(item.id, this.t("文件缺失；分类已保留")); return; }
      const appliedSuffix = this.suffixFor(record.role);
      const filename = M.filenameFor(PathUtils.filename(path), record, { suffix: appliedSuffix });
      this.fileErrors.delete(item.id);
      if (filename !== PathUtils.filename(path)) {
        const result = await item.renameAttachmentFile(PathUtils.filename(path), { overwrite: false, unique: true, updateTitle: false });
        if (result !== true && !this.fileErrors.has(item.id)) this.fileErrors.set(item.id,
          this.t("文件重命名失败（{result}），源文件未覆盖", { result }));
      }
      else await this.rememberFilenameSuffix(item, record, true, appliedSuffix);
    }

    async setRole(item, role) {
      const parentID = item.parentID;
      return this.enqueue(parentID, () => this.mutate(() => this.changeRole(item, role, parentID)));
    }

    async changeRole(item, role, parentID, maintain = false) {
      this.requireMaterial(item, parentID);
      if (role !== "" && !M.ROLES.includes(role)) throw new Error(this.t("未知材料类型"));
      const records = await this.recordsFor(Zotero.Items.get(parentID));
      this.requireMaterial(item, parentID);
      const old = this.cache.get(item);
      let next;
      if (role === "") {
        const tags = item.getTags(), remaining = tags.filter(tag => !M.isClassificationTag(tag.tag));
        const original = item.attachmentFilename;
        const originalTitle = item.getField("title");
        const filename = old ? M.filenameFor(original, { ...old, numbered: false }, { suffix: "" }) : original;
        if (filename !== original) {
          await this.requireFiles([item]);
          if (await this.hasFileAliases(item)) throw new Error(this.t("多个附件使用同一文件，已保留原路径；请先处理共享文件引用。"));
          this.requireMaterial(item, parentID);
        }
        this.cache.delete(item);
        let renamed = false, saving = false;
        try {
          if (filename !== original) {
            const result = await item.renameAttachmentFile(filename, { overwrite: false, unique: false, updateTitle: false });
            if (result !== true) throw new Error(this.t("文件重命名失败（{result}），源文件未覆盖", { result }));
            renamed = true;
          }
          this.requireMaterial(item, parentID);
          if (JSON.stringify(tags) !== JSON.stringify(remaining)) {
            saving = true; item.setTags(remaining);
            if (old && originalTitle === M.titleFor(old)) item.setField("title", filename);
            await item.saveTx();
          }
        } catch (error) {
          if (renamed) {
            try {
              this.requireMaterial(item, parentID);
              const result = await item.renameAttachmentFile(original, { overwrite: false, unique: false, updateTitle: false });
              if (result !== true) throw new Error(this.t("文件重命名失败（{result}），源文件未覆盖", { result }));
            } catch (rollbackError) { this.fileErrors.set(item.id, rollbackError.message); Zotero.logError(rollbackError); }
          }
          if (saving) await this.restoreMetadata([item]);
          else if (old) this.cache.set(item, old);
          throw error;
        }
        this.parentIDs.delete(item.id);
        this.errors.delete(item.id); this.fileErrors.delete(item.id);
        next = records.filter(record => record.itemID !== item.id);
      } else {
        if (role === "MAIN" && !item.isPDFAttachment()) throw new Error(this.t("正文必须是 PDF"));
        if (role === "MAIN" && records.some(r => r.role === "MAIN" && r.current && r.materialId !== old?.materialId)) {
          throw new Error(this.t("已有正文。请先调整原正文的材料类型。"));
        }
        const materialId = old?.materialId || this.uuid();
        const duplicateIndex = old && records.some(record => record.materialId !== old.materialId
          && record.role === role && record.index === old.index);
        const index = old?.role === role && !duplicateIndex ? old.index : M.nextIndex(records, role);
        const changed = old ? records.filter(r => r.materialId === materialId).map(r => ({ ...r, role, index })) : [{
          materialId, attachmentUid: this.uuid(), role, index, version: 1, current: true, numbered: false, itemID: item.id
        }];
        next = [...records.filter(r => r.materialId !== materialId), ...changed];
      }
      const previous = new Map(records.map(record => [record.itemID, record]));
      for (const record of M.numberMaterials(next)) {
        const saved = previous.get(record.itemID);
        if (!saved || M.encodeMetadata(saved) !== M.encodeMetadata(record) || (maintain && record.itemID === item.id)) {
          await this.applyRecord(this.requireMaterial(Zotero.Items.get(record.itemID), parentID), record);
        }
      }
    }

    async makeCurrent(item) {
      if (!item.isEditable()) throw new Error(this.t("当前文库无写入权限"));
      const parent = Zotero.Items.get(item.parentID);
      return this.enqueue(parent.id, () => this.mutate(async () => {
        const records = await this.recordsFor(parent);
        const chosen = this.metadata(this.requireMaterial(item, parent.id));
        if (!chosen) throw new Error(this.t("请先设置材料类型"));
        const group = records.filter(r => r.materialId === chosen.materialId);
        if (chosen.version !== Math.max(...group.map(r => r.version))) throw new Error(this.t("历史版本请单独阅读；当前版本须使用最新已保存版本"));
        const uids = new Set(group.map(r => r.attachmentUid));
        const versions = new Set(group.map(r => r.version));
        if (uids.size !== group.length || versions.size !== group.length) throw new Error(this.t("身份或版本号重复，须先处理重复附件"));
        const touched = [];
        try {
          await Zotero.DB.executeTransaction(async () => {
            for (const record of group) {
              const attachment = this.requireMaterial(Zotero.Items.get(record.itemID), parent.id);
              touched.push(attachment);
              this.setMetadata(attachment, { ...record, current: record.itemID === item.id });
              await attachment.save();
            }
          });
        } catch (error) { await this.restoreMetadata(touched); throw error; }
      }));
    }

    async notify(event, type, ids, extraData) {
      if (!this.active) return;
      try {
        await this.reader.notify(event, type, ids, extraData);
        if (type !== "item") return;
        const changes = new Map(ids.map(id => [id, event === "add"]));
        if (this.mutating) {
          for (const [id, added] of changes) this.pendingItems.set(id, this.pendingItems.get(id) || added);
          return;
        }
        await this.processItems(changes);
      } catch (error) { Zotero.logError(error); }
    }

    async processItems(changes) {
      if (!this.active) return;
      const parents = new Set();
      const imports = new Set();
      const classify = this.pref("autoProcessImports", false);
      for (const [id, added] of changes) {
        const item = Zotero.Items.get(id);
        const previous = this.parentIDs.get(id);
        if (previous && (item?.deleted || item?.parentID !== previous)) parents.add(previous);
        if (!item || item.deleted || !item.parentID) {
          if (item) this.cache.delete(item);
          this.parentIDs.delete(id);
          continue;
        }
        if (item.isAttachment() && !this.isExcluded(item)) {
          await this.readMetadata(item);
          if (this.metadata(item) || (added && classify)) parents.add(item.parentID);
          if (added && classify) imports.add(item.parentID);
        }
      }
      for (const id of parents) {
        const parent = Zotero.Items.get(id);
        if (parent && !parent.deleted) this.manageParent(parent, false, imports.has(id)).catch(error => Zotero.logError(error));
      }
    }

    parentsFor(items) {
      return [...new Set(items.map(item => item?.isRegularItem() ? item.id : item?.parentID).filter(Boolean))]
        .map(id => Zotero.Items.get(id)).filter(Boolean);
    }

    selectedParents(win = Zotero.getMainWindow?.(), view) {
      if (view) return this.parentsFor(view.itemsView?.getSelectedItems() || []);
      if (!win) return [];
      const reader = Zotero.Reader.getByTabID(win.Zotero_Tabs?.selectedID);
      if (reader) return this.parentsFor([Zotero.Items.get(reader.itemID)]);
      const pane = win.ZoteroPane;
      if (!pane || ("libraryView" in pane && !pane.libraryView)) return [];
      return this.parentsFor(pane.getSelectedItems());
    }

    openManager(parents = this.selectedParents(), win) {
      if (!parents.length) { this.report(this.t("请先选中论文或其附件。")); return; }
      const parentIDs = [...new Set(parents.map(item => item.id))].sort((a, b) => a - b);
      return this.openGlobalMaterials({ kind: "items", parentIDs, label: "所选 " + parentIDs.length + " 个条目" }, win);
    }

    trackWindow(win) {
      this.managerWindows.add(win);
      const keydown = event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        win.close();
      };
      const unload = event => {
        if (event.target?.documentURI === "about:blank" || event.target !== win.document) return;
        this.managerWindows.delete(win);
        win.removeEventListener("unload", unload);
        win.removeEventListener("keydown", keydown);
      };
      win.addEventListener("unload", unload);
      win.addEventListener("keydown", keydown);
      return win;
    }

    async getGlobalMaterials(scope = null) {
      let ids;
      if (!scope) ids = await Zotero.DB.columnQueryAsync(
        "SELECT DISTINCT parentItemID FROM itemAttachments WHERE parentItemID IS NOT NULL AND linkMode <> ?",
        [Zotero.Attachments.LINK_MODE_LINKED_URL]
      );
      else if (scope.kind === "items") {
        if (!Array.isArray(scope.parentIDs) || !scope.parentIDs.every(id => Number.isInteger(id) && id > 0)) throw new Error(this.t("所选条目范围无效"));
        ids = [...new Set(scope.parentIDs)];
      }
      else if (["collection", "library"].includes(scope.kind)) {
        if (!Number.isInteger(scope.libraryID) || !Zotero.Libraries.get(scope.libraryID)) throw new Error(this.t("所选资料库不可用"));
        const search = new Zotero.Search(); search.libraryID = scope.libraryID;
        search.addCondition("noChildren", "true");
        if (scope.kind === "collection") {
          const collection = Number.isInteger(scope.collectionID) && Zotero.Collections.get(scope.collectionID);
          if (!collection || collection.deleted || collection.libraryID !== scope.libraryID) throw new Error(this.t("所选目录已删除或不可用"));
          search.addCondition("collectionID", "is", scope.collectionID);
          if (scope.recursive) search.addCondition("recursive", "true");
        }
        ids = await search.search();
      }
      else throw new Error(this.t("附件管理范围无效"));
      if (!ids.length) return [];
      const parents = (await Zotero.Items.getAsync(ids)).filter(item => item && !item.deleted && item.isRegularItem());
      await Zotero.Items.loadDataTypes(parents, ["itemData", "childItems"]);
      const childIDs = [...new Set(parents.flatMap(parent => parent.getAttachments()))];
      const children = (await Zotero.Items.getAsync(childIDs)).filter(item => item?.isFileAttachment());
      if (children.length) await Zotero.Items.loadDataTypes(children, ["tags"]);
      // Zotero may return cached items first. Join on live IDs after the last await.
      const byParent = new Map(parents.map(parent => [parent.id, { parent, items: [] }]));
      for (const child of children) {
        if (this.isMaterialFile(child)) byParent.get(child.parentID)?.items.push(child);
      }
      const rows = [];
      for (const id of ids) {
        const entry = byParent.get(id);
        if (!entry || entry.parent.deleted || (!scope && !entry.items.length)) continue;
        const { parent, items } = entry;
        const records = this.recordsFromLoaded(items);
        const conflicts = M.resolveMaterials(records).conflicts;
        const conflicted = new Set(conflicts.map(conflict => conflict.materialId)), groups = new Map();
        for (const item of items) {
          if (this.errors.has(item.id)) conflicts.push({ materialId: String(item.id), reasons: [this.errors.get(item.id)] });
          const record = this.cache.get(item), role = record?.role || null;
          if (!groups.has(role)) groups.set(role, { role, count: 0, conflictCount: 0 });
          const group = groups.get(role); group.count++;
          if (conflicted.has(record?.materialId) || this.errors.has(item.id)) group.conflictCount++;
        }
        const materialGroups = [...groups.values()].sort((a, b) =>
          (a.role ? M.ROLES.indexOf(a.role) : M.ROLES.length) - (b.role ? M.ROLES.indexOf(b.role) : M.ROLES.length));
        rows.push({ parentID: parent.id, libraryID: parent.libraryID,
          libraryName: Zotero.Libraries.get(parent.libraryID).name,
          title: parent.getField("title"), creators: parent.getField("firstCreator"),
          year: parent.getField("date").match(/\d{4}/)?.[0] || "",
          materialGroups, materialTypes: materialGroups.map(group => group.role || "UNCLASSIFIED"),
          materialCount: items.length, unclassifiedCount: items.length - records.length,
          materialCounts: Object.fromEntries(materialGroups.map(group => [group.role || "UNCLASSIFIED", group.count])),
          conflicts, missingUnchecked: true });
      }
      return rows.sort((a, b) => a.libraryName.localeCompare(b.libraryName) || a.title.localeCompare(b.title));
    }

    async openCurrentMaterials(win = Zotero.getMainWindow(), view) {
      const parents = this.selectedParents(win, view);
      if (parents.length) {
        this.openManager(parents, win);
        return;
      }
      const pane = win?.ZoteroPane;
      const source = view || (pane && "libraryView" in pane ? pane.libraryView : pane);
      const rows = source?.getCollectionTreeRows() || [];
      if (rows.length > 1) throw new Error(this.t("请只选择一个目录，或先选中要管理的条目"));
      const row = rows[0];
      if (!row) throw new Error(this.t("请先选择条目或目录"));
      if (row.isCollection()) {
        this.openGlobalMaterials({ kind: "collection", collectionID: row.ref.id,
          libraryID: row.ref.libraryID, recursive: !!Zotero.Prefs.get("recursiveCollections"), label: "目录：" + row.ref.name }, win);
        return;
      }
      if (row.isLibrary(true)) {
        this.openGlobalMaterials({ kind: "library", libraryID: row.ref.libraryID,
          label: "资料库：" + Zotero.Libraries.get(row.ref.libraryID).name }, win);
        return;
      }
      const items = await row.getItems({ unfiltered: true });
      const parentIDs = [...new Set(items.map(item => item.isRegularItem() ? item.id : item.parentID).filter(Boolean))].sort((a, b) => a - b);
      if (!win.closed && view?.loaded !== false) this.openGlobalMaterials({ kind: "items", parentIDs, label: "当前目录" }, win);
    }

    openGlobalMaterials(scope = null, owner = Zotero.getMainWindow()) {
      const scopeKey = JSON.stringify(scope);
      const existing = Array.from(this.managerWindows).find(win => !win.closed
        && win.supplScopeKey === scopeKey);
      if (existing) { existing.focus(); return existing; }
      const win = owner.openDialog("chrome://zotero-suppl/content/library.xhtml", "_blank",
        "chrome,centerscreen,resizable,width=1140,height=700", this, scope);
      win.supplScopeKey = scopeKey;
      return this.trackWindow(win);
    }

    async exportParents(parents = this.selectedParents(), owner = Zotero.getMainWindow()) {
      if (!parents.length) throw new Error(this.t("请先选中论文或其附件"));
      const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
      const picker = new FilePicker();
      picker.init(owner, this.t("导出全部附件"), picker.modeGetFolder);
      if (await picker.show() !== picker.returnOK) return null;
      const result = await this.files.export(parents, picker.file);
      this.report(this.t("已导出 {copied} 个附件；缺失 {missing}，失败 {failed}。目录：{directory}",
        { copied: result.copied.length, missing: result.missing.length, failed: result.errors.length, directory: result.directory })
        + [...result.missing, ...result.errors].map(entry => this.t("；{filename}：{reason}",
          { filename: entry.filename || entry.parentKey || this.t("附件"), reason: this.t(entry.reason) })).join(""));
      return result;
    }

    registerMenus() {
      const iconURI = name => "chrome://zotero-suppl/content/" + (name === "plugin" ? "icon.svg" : "menu-" + name + ".svg");
      const showIcon = (context, name, submenu = false) => {
        const menu = context.menuElem, uri = iconURI(name);
        menu.classList.add(submenu ? "menu-iconic" : "menuitem-iconic");
        menu.setAttribute("image", uri);
        menu.style.listStyleImage = "url(" + uri + ")";
        menu.style.setProperty("--menuitem-icon", "url(" + uri + ")");
        menu.style.setProperty("-moz-context-properties", "fill, fill-opacity");
        menu.style.fill = "currentColor";
      };
      this.menuIDs = [];
      const owner = context => context?.menuElem?.ownerDocument?.defaultView;
      const parents = context => Array.isArray(context?.items)
        ? this.parentsFor(context.items) : this.selectedParents(owner(context));
      const readerFile = Number.parseInt(Zotero.version, 10) >= 11 ? "main/menubar/file" : "reader/menubar/file";
      for (const target of ["main/library/item", "main/menubar/tools", readerFile]) {
        const pdfSelection = context => target === "main/library/item" && context?.items?.length
          && context.items.every(item => item?.isFileAttachment() && item.isPDFAttachment()) ? context.items : null;
        const entry = (label, icon, command, { selection = true, pdfOnly = false } = {}) => ({ menuType: "menuitem", icon: iconURI(icon),
          onShowing: (_event, context) => {
            const pdfs = pdfSelection(context);
            context.setVisible?.(pdfOnly === Boolean(pdfs));
            context.menuElem.setAttribute("label", this.t(label));
            showIcon(context, icon);
            context.setEnabled(!selection || (pdfs ? pdfs.some(item => !this.isExcluded(item)
              && item.parentID && item.isEditable()) : parents(context).length > 0));
          },
          onCommand: async (_event, context) => {
            try {
              const items = pdfOnly ? pdfSelection(context)?.slice() : selection ? parents(context) : null;
              await command(items, owner(context));
            } catch (error) { this.report(error.message); }
          } });
        const menus = [entry("管理附件…", "manage", (items, win) => { this.openManager(items, win); }),
          entry("导出全部材料…", "export", (items, win) => this.exportParents(items, win)),
          entry("全局材料…", "library", (_, win) => { this.openGlobalMaterials(null, win); }, { selection: false })];
        if (target === "main/library/item") menus.push(entry("识别所选", "manage", async pdfs => {
          if (!pdfs) return;
          const results = await this.identifyAttachments(pdfs);
          this.report(this.t("识别完成：{classified} 个已分类，{unclassified} 个未分类，{failed} 个失败。", {
            classified: results.filter(result => result.role).length,
            unclassified: results.filter(result => !result.error && !result.role).length,
            failed: results.filter(result => result.error).length
          }) + results.filter(result => result.error).map(result => "\n" + result.error).join(""));
        }, { pdfOnly: true }));
        const id = "zotero-suppl-" + target.replaceAll("/", "-");
        const registeredID = Zotero.MenuManager.registerMenu({ menuID: id, pluginID: this.id, target, menus: [{
          menuType: "submenu", icon: iconURI("plugin"),
          ...(target === "main/menubar/file" ? { enableForTabTypes: ["reader/*"] } : {}),
          onShowing: (_event, context) => {
            context.menuElem.setAttribute("label", "Zotero Suppl");
            showIcon(context, "plugin", true);
          },
          menus
        }] });
        this.menuIDs.push(registeredID);
      }
    }

    createToolbarButton(win, toolbar, anchor, view) {
      const app = this, doc = win.document;
      if (!doc?.createXULElement || !toolbar) return null;
      const button = doc.createXULElement("toolbarbutton");
      if (!view || !doc.getElementById("zotero-suppl-toolbar")) button.id = "zotero-suppl-toolbar";
      button.classList.add("zotero-tb-button", "zotero-suppl-toolbar");
      const image = doc.createXULElement("image");
      image.style.listStyleImage = "url(" + this.rootURI + "content/icon.svg)";
      image.style.width = image.style.height = "18px";
      button.append(image);
      button.addEventListener("command", () => { void app.openCurrentMaterials(win, view).catch(error => app.report(error.message)); });
      button.addEventListener("contextmenu", event => {
        event.preventDefault(); event.stopPropagation();
        try { app.openGlobalMaterials(null, win); } catch (error) { app.report(error.message); }
      });
      toolbar.insertBefore(button, anchor?.parentNode === toolbar ? anchor.nextSibling : toolbar.firstElementChild);
      this.updateToolbarButton(button);
      return button;
    }

    updateCollectionGuides(entry) {
      try {
        if (this.active && this.pref("collectionGuides", true)) {
          entry.restoreTree ??= globalThis.SupplCollectionTree?.install(entry.tree, entry.libraryView);
        } else {
          entry.restoreTree?.();
          entry.restoreTree = null;
        }
      } catch (error) { Zotero.logError(error); }
    }

    addLibraryView(win, libraryView) {
      if (!this.active || !win || !libraryView || libraryView.loaded === false || this.libraryViews.has(libraryView)) return;
      const legacy = libraryView === win.ZoteroPane;
      const get = id => legacy ? win.document.querySelector("#" + id) : libraryView.getElement(id);
      const anchor = get("zotero-tb-note-add");
      const toolbar = get("zotero-items-toolbar") || (legacy && get("zotero-toolbar")) || anchor?.parentNode;
      const button = this.createToolbarButton(win, toolbar, anchor, legacy ? undefined : libraryView);
      const entry = { win, button, libraryView, tree: get("zotero-collections-tree") };
      this.libraryViews.set(libraryView, entry);
      this.updateCollectionGuides(entry);
    }

    removeLibraryView(_win, libraryView) {
      const entry = this.libraryViews.get(libraryView);
      this.libraryViews.delete(libraryView);
      entry?.button?.remove();
      entry?.restoreTree?.();
    }

    addWindow(win) {
      if (!this.active || !win.ZoteroPane || this.windows.has(win)) return;
      const app = this, original = win.ZoteroPane.viewItems;
      const wrapped = async function (items, ...args) {
        if (app.active && app.pref("autoClassify", true)) for (const item of items) {
          if (item.isRegularItem()) await app.manageParent(item);
        }
        return original.call(this, items, ...args);
      };
      win.ZoteroPane.viewItems = wrapped;
      const doc = win.document;
      if (Array.isArray(win.ZoteroPane.libraryViews)) {
        for (const view of win.ZoteroPane.libraryViews) {
          if (view?.loaded !== false) this.addLibraryView(win, view);
        }
      } else if (doc?.querySelector && doc.createXULElement) {
        this.addLibraryView(win, win.ZoteroPane);
      }
      this.windows.set(win, () => {
        if (win.ZoteroPane.viewItems === wrapped) win.ZoteroPane.viewItems = original;
        for (const [view, entry] of [...this.libraryViews.entries()]) {
          if (entry.win === win) this.removeLibraryView(win, view);
        }
      });
      this.updateToolbar(win);
    }

    removeWindow(win) { this.windows.get(win)?.(); this.windows.delete(win); }

    async refreshCompatibility() {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const addons = await AddonManager.getAddonsByTypes(["extension"]);
      this.attanger = addons.find(addon => /attanger/i.test(addon.name));
      return addons.find(addon => addon.id === this.id);
    }

    bindPluginDescription(addon) {
      // Gecko caches the host locale. Shadow only Suppl's inherited description while enabled.
      if (addon.id !== this.id || Object.hasOwn(addon, "description") || !Object.isExtensible(addon)) return;
      const read = dir => JSON.parse(Zotero.File.getContentsFromURL(
        this.rootURI + "_locales/" + dir + "/messages.json")).pluginDescription.message;
      const descriptions = { "zh-CN": read("zh_CN"), "en-US": read("en") };
      const description = () => descriptions[this.locale];
      const selector = `addon-card[addon-id="${this.id}"] .addon-description`;
      const refresh = () => {
        // Existing cards copy the description into a text node when they render.
        for (const viewer of Services.wm.getEnumerator("zotero:basicViewer")) {
          if (viewer.closed || viewer.viewerOriginalURI !== "chrome://mozapps/content/extensions/aboutaddons.html") continue;
          const doc = viewer.document?.querySelector("browser")?.contentDocument;
          if (doc?.documentURI !== viewer.viewerOriginalURI) continue;
          for (const node of doc.querySelectorAll(selector)) node.textContent = addon.description;
        }
      };
      Object.defineProperty(addon, "description", { configurable: true, get: description });
      this.restores.push(() => {
        if (Object.getOwnPropertyDescriptor(addon, "description")?.get !== description) return;
        delete addon.description;
        refresh();
      });
      const observer = Zotero.Prefs.registerObserver("extensions.zotero-suppl.language", refresh, true);
      this.restores.push(() => Zotero.Prefs.unregisterObserver(observer));
      refresh();
    }

    report(message) {
      message = this.t(message);
      Zotero.debug("[Suppl] " + message);
      const progress = new Zotero.ProgressWindow({ closeOnClick: true });
      progress.changeHeadline("Zotero Suppl");
      progress.addDescription(String(message).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])));
      progress.show();
      progress.startCloseTimer(12000);
    }

    async shutdown(options) {
      this.active = false;
      if (this.outlineHandler) Zotero.Reader.unregisterEventListener("renderToolbar", this.outlineHandler);
      for (const reader of this.outlineReaders.keys()) this.forgetOutline(reader);
      if (this.observer) Zotero.Notifier.unregisterObserver(this.observer);
      try { await this.reader?.shutdown(options); } catch (error) { Zotero.logError(error); }
      for (const win of this.managerWindows) win.close();
      for (const win of [...this.windows.keys()]) this.removeWindow(win);
      for (const view of this.libraryViews.keys()) this.removeLibraryView(null, view);
      for (const restore of this.restores.reverse()) restore();
      for (const id of this.menuIDs || []) Zotero.MenuManager.unregisterMenu(id);
      if (this.paneID) Zotero.PreferencePanes.unregister(this.paneID);
    }
  }

  globalThis.SupplApp = SupplApp;
  if (typeof module !== "undefined") module.exports = SupplApp;
})();
