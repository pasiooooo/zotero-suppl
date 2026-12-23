(function () {
  "use strict";
  const report = { host: "Zotero", version: Zotero.version, steps: [], status: "starting" };
  const reportPath = PathUtils.join(config.artifacts, "report.json");
  const samePath = (a, b) => a.replaceAll("\\", "/").toLowerCase() === b.replaceAll("\\", "/").toLowerCase();
  let pollTimer, stopped = false, probeHash;
  function assert(condition, message) { if (!condition) throw new Error(message); }
  async function persist() { await IOUtils.writeJSON(reportPath, report); }
  async function wait(test, message, timeout = 60000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const value = await test();
      if (value) return value;
      await Zotero.Promise.delay(100);
    }
    throw new Error(message);
  }
  async function step(name, action) {
    report.phase = name; await persist();
    const result = await action();
    const summary = result instanceof Zotero.Item ? { id: result.id, key: result.key }
      : result?._internalReader ? { itemID: result.itemID, tabID: result.tabID } : result;
    report.steps.push({ name, passed: true, result: summary }); await persist();
    return result;
  }

  async function run() {
    report.profile = Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path;
    report.dataDirectory = Zotero.DataDirectory.dir;
    assert(samePath(report.profile, config.profile), "Wrong profile; native test aborted before creating records");
    assert(samePath(report.dataDirectory, config.data), "Wrong data directory; native test aborted before creating records");
    await IOUtils.makeDirectory(config.artifacts, { ignoreExisting: true });
    await persist();
    Zotero.SupplHostTest = { report, assert, wait, config, step, persist };
    try {
      await wait(() => Zotero.Suppl?.ready, "Production addon startup did not finish", 120000);
      await Zotero.Libraries.get(Zotero.Libraries.userLibraryID).waitForDataLoad("item");
      const app = Zotero.Suppl, model = app.model;
      const parent = await step("create isolated fixture", async () => {
        const item = new Zotero.Item("journalArticle");
        item.libraryID = Zotero.Libraries.userLibraryID;
        item.setField("title", "Zotero Suppl native fixture");
        item.setField("date", "2026");
        item.setCreators([{ creatorType: "author", firstName: "Native", lastName: "Fixture" }]);
        item.addTag("fixture-parent-tag");
        await item.saveTx();
        return item;
      });
      const main = await Zotero.Attachments.importFromFile({ file: PathUtils.join(config.fixtures, "Paper.pdf"), parentItemID: parent.id });
      const supplement = await Zotero.Attachments.importFromFile({ file: PathUtils.join(config.fixtures, "Paper_supplementary.pdf"), parentItemID: parent.id });
      const data = await Zotero.Attachments.importFromFile({ file: PathUtils.join(config.fixtures, "measurements.csv"), parentItemID: parent.id });
      Zotero.SupplHostTest.fixture = { parent, main, supplement, data };
      const before = {};
      for (const item of [main, supplement, data]) before[item.id] = await app.files.hash(await item.getFilePathAsync());
      await step("classify, persist and preserve parent tags", async () => {
        await app.setRole(main, "MAIN");
        await app.manageParent(parent, true);
        if (app.queues.get(parent.id)) await app.queues.get(parent.id);
        const records = await app.recordsFor(parent);
        assert(records.length === 3, "All three files must have managed metadata");
        assert(app.metadata(main).role === "MAIN", "Main PDF classification failed");
        assert(app.metadata(supplement).role === "SUPPLEMENT", "Supplement classification failed");
        assert(app.metadata(data).role === "DATA", "CSV classification failed");
        assert((await parent.getBestAttachment()).id === main.id, "Best attachment did not select main");
        assert(main.getField("title") === "main", "Main title is not short");
        assert(!/_MAIN/i.test(main.attachmentFilename), "Main filename has a marker");
        assert(/_SUPPLEMENT(?:-\d+)?\.pdf$/i.test(supplement.attachmentFilename), "Supplement filename marker missing");
        await parent.reload(["tags"], true);
        assert(parent.getTags().length === 1 && parent.hasTag("fixture-parent-tag"), "Parent tags changed");
        for (const item of [main, supplement, data]) {
          await item.reload(["itemData", "tags"], true); item._clearChanged();
          assert(model.readMetadata(item.getTags()), "Managed metadata was not saved to SQLite");
          assert(await app.files.hash(await item.getFilePathAsync()) === before[item.id], "Source bytes changed while classifying");
        }
        return records;
      });
      await step("native rename and Title write preserve markers", async () => {
        assert(await supplement.renameAttachmentFile("NativeRenamed.pdf", { overwrite: false, unique: false }) === true, "Rename failed");
        supplement.setField("title", "Attanger would set this full filename.pdf"); await supplement.saveTx();
        assert(supplement.getField("title") === model.titleFor(app.metadata(supplement)), "Title marker was lost");
        assert(/_SUPPLEMENT(?:-\d+)?\.pdf$/i.test(supplement.attachmentFilename), "Rename marker was lost");
        return { filename: supplement.attachmentFilename, title: supplement.getField("title") };
      });
      const reader = await step("open native continuous reader", async () => {
        const host = await Zotero.Reader.open(main.id);
        const session = app.reader.sessions.get(host);
        assert(session, "No continuous ReaderSession; inspect native startup errors");
        await session.ready;
        Zotero.SupplHostTest.reader = host;
        Zotero.SupplHostTest.session = session;
        return host;
      });
      await step("one native viewport contains the main/supplement boundary", async () => {
        const session = app.reader.sessions.get(reader);
        const controller = [...session.controllers][0];
        assert(controller?.composite?.numPages === 4, "Virtual document must contain four pages");
        const rawWindow = session.internal._primaryView._iframeWindow;
        const iframe = rawWindow.wrappedJSObject || rawWindow;
        const viewer = iframe.PDFViewerApplication.pdfViewer;
        assert(viewer.pagesCount === 4, "Native PDFViewer page count mismatch");
        viewer.currentScaleValue = "0.5";
        viewer.scrollMode = viewer.spreadMode = 0;
        const a = viewer.getPageView(1), b = viewer.getPageView(2);
        viewer.container.scrollTop = a.div.offsetTop - 8;
        viewer.update();
        await wait(() => a.canvas && b.canvas && a.renderingState === 3 && b.renderingState === 3,
          "Boundary page canvases did not finish rendering");
        const viewport = viewer.container.getBoundingClientRect();
        const mainRect = a.div.getBoundingClientRect(), supplementRect = b.div.getBoundingClientRect();
        assert(a.div.parentNode === b.div.parentNode, "Pages do not share one native viewer");
        assert(mainRect.bottom > viewport.top && mainRect.top < viewport.bottom, "Main last page is outside viewport");
        assert(supplementRect.bottom > viewport.top && supplementRect.top < viewport.bottom, "Supplement first page is outside viewport");
        const pageData = await controller.composite.getPageData(Components.utils.cloneInto({ pageIndex: 2 }, iframe));
        assert(pageData.chars?.length > 0, "Supplement text extraction is empty");
        assert(pageData.chars.every(char => char.pageIndex === 2), "Native supplemental text chars are not globally mapped");
        return { totalPages: viewer.pagesCount, viewport: plainRect(viewport), mainLast: plainRect(mainRect),
          supplementFirst: plainRect(supplementRect), chars: pageData.chars.length };
      });
      assert(app.version === config.version, "Unexpected package version");
      report.status = "initial-native-passed";
      await persist();
      void poll();
    } catch (error) {
      report.status = "failed"; report.error = { message: error.message, stack: error.stack };
      Zotero.logError(error); await persist();
    }
  }

  function plainRect(rect) { return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom }; }

  async function poll() {
    if (stopped) return;
    try {
      const path = PathUtils.join(config.artifacts, "probe.js");
      if (await IOUtils.exists(path)) {
        const hash = await IOUtils.computeHexDigest(path, "sha256");
        if (hash !== probeHash) {
          probeHash = hash;
          const mainWindow = Zotero.getMainWindow();
          const scope = { Zotero, Services, Components, ChromeUtils, IOUtils, PathUtils,
            app: Zotero.Suppl, test: Zotero.SupplHostTest, win: Zotero.getMainWindow(),
            URL: mainWindow.URL, TextDecoder: mainWindow.TextDecoder, TextEncoder: mainWindow.TextEncoder,
            setTimeout, clearTimeout };
          scope.globalThis = scope;
          try {
            // The file on disk only selects a bundled probe. Never execute its contents.
            const name = config.probes[hash];
            assert(name, "Unrecognized host probe");
            Services.scriptloader.loadSubScriptWithOptions(probeRoot + "probes/" + name,
              { target: scope, ignoreCache: true, allowUnsafeURL: true });
            const value = await scope.HOST_RESULT;
            await IOUtils.writeJSON(PathUtils.join(config.artifacts, "probe-result.json"), { ok: true, value });
          } catch (error) {
            await IOUtils.writeJSON(PathUtils.join(config.artifacts, "probe-result.json"),
              { ok: false, message: error.message, stack: error.stack });
          }
        }
      }
    } catch (error) { Zotero.logError(error); }
    if (!stopped) pollTimer = setTimeout(poll, 500);
  }

  globalThis.SupplHostTest = { run, stop() { stopped = true; clearTimeout(pollTimer); } };
})();
