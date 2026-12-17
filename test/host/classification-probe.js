globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Initial fixture is not ready", 120000);
  const app = Zotero.Suppl;
  test.assert(Zotero.DataDirectory.dir === test.config.data && app.version === test.config.version, "Wrong isolated package");
  const path = PathUtils.join(test.config.artifacts, "classification-result.json");
  const result = { status: "running", startedAt: new Date().toISOString(), steps: [], version: app.version,
    hostVersion: Zotero.version, buildID: Services.appinfo.appBuildID,
    packageSHA256: await app.files.hash(PathUtils.join(test.config.profile, "extensions", app.id + ".xpi")) };
  const preferences = new Map(["autoClassify", "autoProcessImports"].map(name => [name, app.pref(name)]));
  const hosts = [], snapshots = [], reports = [], originalReport = app.report;
  app.report = message => reports.push(String(message));
  const persist = () => IOUtils.writeJSON(path, result);
  async function step(name, action) {
    result.phase = name; await persist();
    result.steps.push({ name, passed: true, evidence: await action() }); await persist();
  }
  async function parent(title = "Photoredox reactions in continuous flow") {
    const item = new Zotero.Item("journalArticle"); item.libraryID = Zotero.Libraries.userLibraryID;
    item.setField("title", title); item.setField("DOI", "10.5555/photoredox"); await item.saveTx(); return item;
  }
  async function attachment(parent, filename) {
    const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(test.config.fixtures, filename), parentItemID: parent.id });
    await item.loadAllData();
    snapshots.push({ id: item.id, hash: await app.files.hash(await item.getFilePathAsync()),
      annotations: JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) });
    return item;
  }
  try {
    Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", false, true);
    const article = await parent(), main = await attachment(article, "Identify_article.pdf");
    await step("identify an ordinary main PDF from native extracted paragraphs", async () => {
      const text = await Zotero.PDFWorker.getFullText(main.id, 2, false);
      test.assert(text.text.includes("ABSTRACT"), "Native fixture abstract was not extracted");
      const classification = await app.manageParent(article, true);
      test.assert(!classification.failures.length && app.metadata(main)?.role === "MAIN", "Ordinary main PDF was not identified");
      return { role: app.metadata(main).role, text: text.text };
    });
    await step("clear and forcibly reidentify the main PDF", async () => {
      await app.setRole(main, ""); test.assert(!app.metadata(main), "MAIN was not cleared");
      const classification = await app.identifyAttachments([main]);
      test.assert(classification[0].role === "MAIN" && app.metadata(main)?.role === "MAIN", "MAIN reidentification failed");
      return { role: classification[0].role };
    });
    await step("identify merged supplement and peer-review headings after clearing", async () => {
      const evidence = [];
      for (const [filename, role] of [["Identify_support.pdf", "SUPPLEMENT"], ["Identify_report.pdf", "PR"]]) {
        const item = await attachment(article, filename);
        await app.setRole(item, role); await app.setRole(item, "");
        const classification = await app.identifyAttachments([item]);
        test.assert(classification[0].role === role, "Merged material heading was not reidentified");
        evidence.push({ role: classification[0].role, text: (await Zotero.PDFWorker.getFullText(item.id, 2, false)).text });
      }
      return evidence;
    });
    await step("automatic parent opening identifies a plain main PDF", async () => {
      const article = await parent(), item = await attachment(article, "Identify_article.pdf");
      Zotero.Prefs.set("extensions.zotero-suppl.autoClassify", true, true);
      await win.ZoteroPane.viewItems([article]);
      await test.wait(() => app.metadata(item)?.role === "MAIN", "Opening did not identify MAIN");
      hosts.push(...Zotero.Reader._readers.filter(host => host.itemID === item.id));
      return { role: app.metadata(item).role };
    });
    await step("opt-in import identifies a plain main PDF", async () => {
      const article = await parent();
      Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", true, true);
      const item = await attachment(article, "Identify_article.pdf");
      await test.wait(() => app.metadata(item)?.role === "MAIN", "Import did not identify MAIN");
      Zotero.Prefs.set("extensions.zotero-suppl.autoProcessImports", false, true);
      return { role: app.metadata(item).role };
    });
    await step("real malformed PDF extraction reports failure while preserving other results", async () => {
      const article = await parent(), invalidPath = PathUtils.join(test.config.artifacts, "invalid-classification.pdf");
      await IOUtils.writeUTF8(invalidPath, "%PDF-1.7\ninvalid fixture\n%%EOF\n");
      const invalid = await Zotero.Attachments.importFromFile({ file: invalidPath, parentItemID: article.id });
      test.assert(invalid.isPDFAttachment(), "Malformed fixture was not imported as PDF");
      const data = await attachment(article, "measurements.csv");
      const classification = await app.manageParent(article, true);
      test.assert(classification.failures.length === 1 && !app.metadata(invalid), "Extraction failure was hidden");
      test.assert(app.metadata(data)?.role === "DATA", "A failed PDF blocked another attachment");
      test.assert(reports.length, "Extraction failure was not reported");
      return { failures: classification.failures, dataRole: app.metadata(data).role };
    });
    await step("PDF bytes and annotation identities remain unchanged", async () => {
      for (const snapshot of snapshots) {
        const item = Zotero.Items.get(snapshot.id);
        test.assert(await app.files.hash(await item.getFilePathAsync()) === snapshot.hash, "Source bytes changed");
        test.assert(JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) === snapshot.annotations, "Annotations changed");
      }
      return { sources: snapshots.length };
    });
    result.status = "passed";
  } catch (error) { result.status = "failed"; result.error = error.message; result.stack = error.stack; }
  finally {
    for (const host of hosts) if (!host._isUninitialized) await host.close();
    app.report = originalReport;
    for (const [name, value] of preferences) {
      if (value === undefined) Zotero.Prefs.clear("extensions.zotero-suppl." + name, true);
      else Zotero.Prefs.set("extensions.zotero-suppl." + name, value, true);
    }
    result.finishedAt = new Date().toISOString(); await persist();
  }
  return result;
})();
