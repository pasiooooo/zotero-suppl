globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Initial fixture is not ready", 120000);
  const app = Zotero.Suppl;
  test.assert(Zotero.DataDirectory.dir === test.config.data && app.version === test.config.version, "Wrong isolated package");
  const path = PathUtils.join(test.config.artifacts, "outline-race-result.json");
  const result = { status: "running", startedAt: new Date().toISOString(), steps: [], version: app.version,
    hostVersion: Zotero.version, buildID: Services.appinfo.appBuildID,
    packageSHA256: await app.files.hash(PathUtils.join(test.config.profile, "extensions", app.id + ".xpi")) };
  const lastSidebarTab = Zotero.Prefs.get("reader.lastSidebarTab"), errors = [], hosts = [];
  const listener = { observe(message) {
    if (message instanceof Components.interfaces.nsIScriptError && /getOutline2|setSidebarView/.test(message.message)) errors.push(message.message);
  } };
  const persist = () => IOUtils.writeJSON(path, result);
  async function bounded(promise, label) {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label)), 30000);
    })]); }
    finally { clearTimeout(timer); }
  }
  async function step(name, action) {
    result.phase = name; await persist();
    const evidence = await action(); result.steps.push({ name, evidence }); await persist();
  }
  const parent = new Zotero.Item("journalArticle"); parent.libraryID = Zotero.Libraries.userLibraryID;
  parent.setField("title", "Bookmark-free PDF outline race fixture"); await parent.saveTx();
  const items = [];
  for (const [name, role] of [["NoOutline_main.pdf", "MAIN"], ["NoOutline_supplement.pdf", "SUPPLEMENT"]]) {
    const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(test.config.fixtures, name), parentItemID: parent.id });
    await app.setRole(item, role); items.push(item);
  }
  const snapshots = await Promise.all(items.map(async item => ({ id: item.id,
    sha256: await app.files.hash(await item.getFilePathAsync()), tags: JSON.stringify(item.getTags()),
    annotations: JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) })));
  Services.console.registerListener(listener);
  try {
    if (!test.reader._isUninitialized) await bounded(test.reader.close(), "Initial reader close stalled");
    Zotero.Prefs.set("reader.lastSidebarTab", "outline");
    for (let attempt = 0; attempt < 4; attempt++) {
      let host;
      await step(`bookmark-free open ${attempt + 1}`, async () => {
        host = await bounded(Zotero.Reader.open(items[0].id), "Bookmark-free open stalled"); hosts.push(host);
        const session = app.reader.sessions.get(host);
        test.assert(session, "No continuous session");
        await bounded(session.ready, "Continuous initialization stalled");
        const view = session.internal._primaryView, document = view._iframeWindow.PDFViewerApplication.pdfDocument;
        for (const source of document.sources) test.assert(!(await source.doc.getOutline())?.length, "Fixture has bookmarks");
        test.assert(session.internal._state.sidebarView === "outline", "Outline was not selected before open");
        await test.wait(() => session.internal._state.outline?.length === 2, "Attachment groups did not load");
        test.assert(session.internal._state.outline.every(item => !item.items?.length), "Bookmark-free outline inferred headings");
        return { pages: document.numPages, groups: Array.from(session.internal._state.outline, item => item.title) };
      });
      await step(`bookmark-free reload ${attempt + 1}`, async () => {
        const session = app.reader.sessions.get(host), previous = session.internal._primaryView;
        await bounded(host.reload(), "Reload stalled");
        await bounded(session.ready, "Reload initialization stalled");
        await test.wait(() => session.internal._state.outline?.length === 2, "Reload groups did not load");
        test.assert(previous !== session.internal._primaryView, "View was not replaced");
        await bounded(previous.setSidebarView("outline"), "Discarded view outline request stalled");
        return { pages: session.internal._primaryView._iframeWindow.PDFViewerApplication.pdfDocument.numPages };
      });
      await bounded(host.close(), "Bookmark-free close stalled");
    }
    await step("source files, tags, annotations and console remain unchanged", async () => {
      for (const snapshot of snapshots) {
        const item = Zotero.Items.get(snapshot.id);
        test.assert(await app.files.hash(await item.getFilePathAsync()) === snapshot.sha256, "Source bytes changed");
        test.assert(JSON.stringify(item.getTags()) === snapshot.tags, "Tags changed");
        test.assert(JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) === snapshot.annotations, "Annotations changed");
      }
      test.assert(!errors.length, errors.join("\n"));
      return { sourceCount: snapshots.length, outlineErrors: errors };
    });
    result.status = "passed";
  }
  catch (error) { result.status = "failed"; result.error = error.message; result.stack = error.stack; throw error; }
  finally {
    for (const host of hosts) if (!host._isUninitialized) await bounded(host.close(), "Probe cleanup stalled");
    Services.console.unregisterListener(listener);
    if (lastSidebarTab === undefined) Zotero.Prefs.clear("reader.lastSidebarTab");
    else Zotero.Prefs.set("reader.lastSidebarTab", lastSidebarTab);
    result.finishedAt = new Date().toISOString(); await persist();
  }
  return result;
})();
