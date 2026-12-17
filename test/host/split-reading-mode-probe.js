globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Split Reading Mode probe requires the isolated fixture", 120000);
  test.assert(Zotero.DataDirectory.dir === test.config.data, "Wrong isolated library");
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const echo = await AddonManager.getAddonByID("listening4reading@local");
  const restoreEcho = !!echo?.isActive;
  const report = { hostVersion: Zotero.version, supplVersion: Zotero.Suppl.version, startedAt: new Date().toISOString(), status: "running", steps: [] };
  const reportPath = PathUtils.join(test.config.artifacts, "split-reading-mode-result.json");
  let host, proto, originalInitialize, releaseInitialize;
  async function step(name, action) {
    report.phase = name; await IOUtils.writeJSON(reportPath, report);
    const result = await action(); report.steps.push({ name, passed: true, result });
    await IOUtils.writeJSON(reportPath, report); return result;
  }
  try {
    await step("open the ordinary native main PDF without EchoRead recreation", async () => {
      if (restoreEcho) await echo.disable();
      test.assert(!Zotero.Listening4Reading, "EchoRead must be stopped for the retained native outer document test");
      host = await Zotero.Reader.open(test.fixture.main.id, null, { supplSingle: true, allowDuplicate: true });
      await host._initPromise;
      test.assert(!Zotero.Suppl.reader.sessions.get(host), "The initial PDF must use the ordinary native reader");
      const internal = Components.utils.waiveXrays(host._internalReader);
      await test.wait(() => internal._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer?.pagesCount === 2, "Native main PDF did not load");
      return { itemID: host.itemID, pages: 2, echoStopped: true };
    });
    const internal = Components.utils.waiveXrays(host._internalReader);
    const outer = Components.utils.waiveXrays(host._iframeWindow);
    await step("create an actual secondary native Reading Mode view", async () => {
      internal.toggleHorizontalSplit();
      await test.wait(() => internal._secondaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer?.pagesCount === 2, "Native split PDF did not initialize");
      await internal._setReadingMode(false, true);
      const view = internal._secondarySDTView;
      test.assert(view?.initializedPromise, "Native secondary SDT view is unavailable");
      await view.initializedPromise;
      for (proto = Object.getPrototypeOf(view); proto && !Object.hasOwn(proto, "_initialize"); proto = Object.getPrototypeOf(proto)) {}
      test.assert(proto && typeof proto._initialize === "function", "Native DOMView initialization seam is unavailable");
      originalInitialize = proto._initialize;
      await internal._setReadingMode(false, false);
      return { split: !!internal._state.splitType, nativeInitialization: true };
    });
    let opening, outcome;
    await step("hold native DOM initialization while entering continuous reading", async () => {
      const bridge = Components.utils.cloneInto({ ready(done) { releaseInitialize = done; } }, outer, { cloneFunctions: true });
      proto._initialize = outer.Function("initialize", "bridge", "return function () { const self = this, args = arguments; return new Promise(resolve => bridge.ready(() => resolve(initialize.apply(self, args)))); }")(originalInitialize, bridge);
      await internal._setReadingMode(false, true);
      const held = internal._secondarySDTView;
      test.assert(held && releaseInitialize && !held._annotationRenderRoot, "The actual native annotation root must still be uninitialized");
      const retainedOuter = host._iframeWindow;
      opening = Zotero.Suppl.reader.open(host, [test.fixture.main, test.fixture.supplement]);
      opening.then(value => { outcome = { value }; }, error => { outcome = { error }; });
      await Zotero.Promise.delay(250);
      test.assert(!outcome && internal._secondarySDTView === held && internal._secondaryView && !held._annotationRenderRoot,
        "Continuous attach destroyed the secondary Reading Mode before its initialization completed");
      releaseInitialize(); releaseInitialize = null;
      const session = await Promise.race([opening, Zotero.Promise.delay(15000).then(() => { throw new Error("Continuous attach did not finish after native initialization"); })]);
      test.assert(host._iframeWindow === retainedOuter, "The test must retain the existing native outer document");
      test.assert(session.sequence.numPages === 4 && !internal._secondarySDTView && !internal._state.splitType,
        "Continuous reading did not close the initialized overlay and disable the split view");
      return { initializationWasPending: true, preservedUntilReady: true, sameOuter: true, continuousPages: 4, overlayClosed: true, splitDisabled: true };
    });
    report.status = "passed";
  }
  catch (error) { report.status = "failed"; report.error = { message: error.message, stack: error.stack }; throw error; }
  finally {
    try { releaseInitialize?.(); if (proto && originalInitialize) proto._initialize = originalInitialize; }
    catch (error) { report.restoreError = error.message; }
    if (host && !host._isUninitialized) {
      report.phase = "close the retained native host";
      const session = Zotero.Suppl.reader.sessions.get(host);
      report.closeState = { pendingLoad: session?.pendingLoad, controllers: session?.controllers.size, closed: session?.closed };
      session?.releasing.then(() => { report.oldWorkersReleased = true; });
      session?.readerHook?.readingModeReady().then(() => { report.modeHookReady = true; });
      session?.internal?._readingModeQueue?.then(() => { report.nativeModeQueueReady = true; });
      if (session) {
        const flush = session.flush;
        session.flush = async function (...args) {
          report.closeStage = "flush"; await IOUtils.writeJSON(reportPath, report);
          const result = await flush.apply(this, args);
          report.closeStage = "flush completed"; await IOUtils.writeJSON(reportPath, report);
          return result;
        };
        const release = session.releaseViews;
        session.releaseViews = function () {
          report.closeStage = "release views";
          const result = release.call(this);
          this.releasing.then(() => { report.closeStage = "views released"; });
          return result;
        };
      }
      await IOUtils.writeJSON(reportPath, report);
      let timer;
      try {
        await Promise.race([host.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Native retained-host close did not finish within 15 seconds")), 15000); })]);
      }
      catch (error) { report.closeError = error.message; }
      finally { clearTimeout(timer); }
    }
    if (restoreEcho && !echo.isActive) await echo.enable();
    report.echoRestored = !restoreEcho || echo.isActive;
    if (report.restoreError || report.closeError || !report.echoRestored) report.status = "failed";
    report.finishedAt = new Date().toISOString();
    await IOUtils.writeJSON(reportPath, report);
  }
  return report;
})();
