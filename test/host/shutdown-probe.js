globalThis.HOST_RESULT = (async () => {
  test.assert(Zotero.DataDirectory.dir === test.config.data, "Wrong isolated library");
  const route = globalThis.HOST_QUIT_ROUTE || "menu";
  test.assert(["menu", "internal"].includes(route), "Unknown native quit route");
  const resultPath = PathUtils.join(test.config.artifacts, `shutdown-${route}-result.json`);
  const packageSHA256 = await IOUtils.computeHexDigest(PathUtils.join(test.config.profile, "extensions", app.id + ".xpi"), "sha256");
  const host = await Zotero.Reader.open(test.fixture.main.id);
  const session = app.reader.sessions.get(host);
  test.assert(session, "App shutdown must exercise an active continuous reader");
  await session.ready;
  const raw = session.internal._primaryView._iframeWindow;
  const iframe = raw.wrappedJSObject || raw;
  const viewer = iframe.PDFViewerApplication.pdfViewer;
  viewer.currentScaleValue = "page-width";
  viewer.currentPageNumber = 4; viewer.update();
  await test.wait(() => session.savedState?.sourceKey === test.fixture.supplement.key && session.savedState.localPage === 1,
    "Supplemental reading state was not source-local before quit");
  await session.stateQueue;
  const expectedReadingState = { sourceKey: session.savedState.sourceKey, localPage: session.savedState.localPage };
  const sourceIDs = [test.fixture.main.id, test.fixture.supplement.id];
  const annotationRows = await Zotero.DB.queryAsync("SELECT itemID,parentItemID,type,text,comment,color,pageLabel,sortIndex,position FROM itemAnnotations WHERE parentItemID IN (?,?) ORDER BY itemID", sourceIDs);
  const tagRows = await Zotero.DB.queryAsync("SELECT IT.itemID,T.name,IT.type FROM itemTags IT JOIN tags T USING(tagID) WHERE IT.itemID IN (?,?) ORDER BY IT.itemID,T.name", sourceIDs);
  const files = [];
  for (const item of [test.fixture.main, test.fixture.supplement]) {
    const path = await item.getFilePathAsync();
    files.push({ itemID: item.id, path, sha256: await IOUtils.computeHexDigest(path, "sha256") });
  }
  await IOUtils.writeJSON(PathUtils.join(test.config.artifacts, `shutdown-${route}-before.json`), {
    version: app.version, packageSHA256, mainKey: test.fixture.main.key, expectedReadingState, sourceIDs, files,
    annotations: annotationRows.map(row => ({ itemID: row.itemID, parentItemID: row.parentItemID, type: row.type,
      text: row.text, comment: row.comment, color: row.color, pageLabel: row.pageLabel, sortIndex: row.sortIndex, position: row.position })),
    tags: tagRows.map(row => ({ itemID: row.itemID, name: row.name, type: row.type })),
  });
  const before = app.reader.sessions.size;
  const stages = [], readerShutdown = app.reader.shutdown;
  app.reader.shutdown = async function (options) {
    const stage = { reload: options?.reload ?? true, continuousSessions: this.sessions.size, completed: false };
    stages.push(stage);
    Zotero.debug("[SupplHost] quit cleanup " + JSON.stringify(stage));
    const value = await readerShutdown.call(this, options);
    stage.completed = true;
    return value;
  };
  const errors = [], nativeLogError = Zotero.logError;
  Zotero.logError = function (error, ...args) {
    errors.push({ message: String(error), origin: error.fileName || "", stack: error.stack || "" });
    return nativeLogError.call(this, error, ...args);
  };
  const original = app.shutdown;
  app.shutdown = async function (...args) {
    const prepared = stages.some(stage => stage.reload && stage.continuousSessions > 0 && stage.completed);
    try {
      await original.apply(this, args);
      const baselineUnloadErrors = errors.filter(error => error.message.includes('window2 is null') && (error.origin + error.stack).includes('/zoteroattanger.js'));
      const unexpectedErrors = errors.filter(error => !baselineUnloadErrors.includes(error));
      await IOUtils.writeJSON(resultPath, { status: prepared && !unexpectedErrors.length && !session.cleanupErrors.length && !this.reader.sessions.size ? "passed" : "failed", hostVersion: Zotero.version,
        version: app.version, packageSHA256,
        startedWithContinuousSessions: before, remainingSessions: this.reader.sessions.size,
        preparedBeforeShutdown: prepared, stages, errors, baselineUnloadErrors, unexpectedErrors, workerErrors: session.cleanupErrors,
        expectedReadingState, completedAt: new Date().toISOString(), route, shutdownReason: "APP_SHUTDOWN" });
    } catch (error) {
      await IOUtils.writeJSON(resultPath, { status: "failed", message: error.message, stack: error.stack });
      throw error;
    }
  };
  await IOUtils.writeJSON(PathUtils.join(test.config.artifacts, `shutdown-${route}-request.json`),
    { requestedAt: new Date().toISOString(), version: app.version, packageSHA256, before, itemID: host.itemID, processID: Services.appinfo.processID, route });
  const command = win.document.getElementById("cmd_quitApplication");
  if (route === "menu") test.assert(command?.doCommand, "Native menu quit command is unavailable");
  setTimeout(() => route === "menu" ? command.doCommand() : Zotero.Utilities.Internal.quit(), 1000);
  return { quitting: true, continuousSessions: before, route };
})();
