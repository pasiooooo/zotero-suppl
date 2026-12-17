globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Initial native fixture is not ready", 120000);
  const configuration = test.config;
  const normalize = path => Zotero.isWin ? path.replaceAll("\\", "/").toLowerCase() : path;
  test.assert(normalize(Zotero.DataDirectory.dir) === normalize(configuration.data),
    "Metadata probe requires the isolated data directory");
  test.assert(normalize(Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path) === normalize(configuration.profile),
    "Metadata probe requires the isolated profile");
  test.assert(app === Zotero.Suppl && app.active, "Metadata probe requires the active production addon");

  const originalPath = PathUtils.join(configuration.fixtures, "Paper_supplementary.pdf");
  const secondPath = PathUtils.join(configuration.fixtures, "Paper_supplementary_updated.pdf");
  const baseline = await app.files.hash(originalPath), secondHash = await app.files.hash(secondPath);
  test.assert(baseline !== secondHash, "The two local PDF fixtures must differ");
  const parent = new Zotero.Item("journalArticle");
  parent.libraryID = Zotero.Libraries.userLibraryID;
  parent.setField("title", "Zotero Suppl native rollback fixture");
  await parent.saveTx();
  const main = await Zotero.Attachments.importFromFile({ file: PathUtils.join(configuration.fixtures, "Paper.pdf"), parentItemID: parent.id });
  const old = await Zotero.Attachments.importFromFile({ file: originalPath, parentItemID: parent.id });
  const peer = await Zotero.Attachments.importFromFile({ file: originalPath, parentItemID: parent.id });
  // Distinct native URL fields model pre-existing attachment data. Neither is requested.
  const oldURL = "https://example.invalid/v1.pdf", secondURL = "https://example.invalid/v2.pdf";
  await Zotero.Items.loadDataTypes([old]);
  old.setField("url", oldURL);
  await old.saveTx();
  await app.setRole(main, "MAIN");
  await app.manageParent(parent, true);
  await app.notificationDrain;
  await app.queues.get(parent.id);
  const initial = await app.recordsFor(parent), oldRecord = app.model.readMetadata(old.getTags());
  test.assert(initial.length === 3 && !app.model.resolveMaterials(initial).conflicts.length, "Initial classification failed");
  test.assert(oldRecord?.role === "SUPPLEMENT" && oldRecord.version === 1 && oldRecord.current && oldRecord.numbered,
    "Expected a numbered current supplement before adding its history");

  async function annotationSnapshot(item) {
    await item.reload(["childItems"], true);
    const result = [];
    for (const annotation of item.getAnnotations(true)) {
      await annotation.reload(["primaryData", "annotation", "annotationDeferred", "tags"], true);
      result.push({ id: annotation.id, parentID: annotation.parentID, deleted: annotation.deleted,
        data: await Zotero.Annotations.toJSON(annotation) });
    }
    return result.sort((a, b) => a.id - b.id);
  }
  const annotation = await Zotero.Annotations.saveFromJSON(old, {
    key: Zotero.DataObjectUtilities.generateKey(), type: "highlight", text: "Version one annotation",
    comment: "Must remain on the old attachment", color: "#ffd400", pageLabel: "1",
    sortIndex: "00000|000000|00000", position: { pageIndex: 0, rects: [[20, 20, 100, 35]] },
    tags: [{ name: "metadata-fixture-annotation" }],
  });
  const annotations = await annotationSnapshot(old);
  test.assert(annotations.length === 1 && annotations[0].id === annotation.id, "Original annotation was not saved");

  // Reproduce a library with two saved versions and a stale current flag on version one.
  const secondRecord = { ...oldRecord, attachmentUid: app.uuid().toLowerCase(), version: 2, current: false };
  const created = await app.enqueue(parent.id, () => app.mutate(async () => {
    const item = await Zotero.Attachments.importFromFile({ file: secondPath, parentItemID: parent.id });
    await Zotero.Items.loadDataTypes([item]);
    item.setField("url", secondURL);
    app.setMetadata(item, secondRecord);
    await item.saveTx();
    return item;
  }));
  await app.notificationDrain;
  await app.queues.get(parent.id);
  test.assert(created.id !== old.id && secondRecord.attachmentUid !== oldRecord.attachmentUid,
    "The two versions require distinct attachments and UIDs");

  async function checkVersions(current) {
    for (const [item, record, hash, url] of [[old, oldRecord, baseline, oldURL], [created, secondRecord, secondHash, secondURL]]) {
      const expected = { ...record, current: item.id === current.id };
      const matches = actual => actual && Object.keys(expected).every(field => actual[field] === expected[field]);
      test.assert(!item.hasChanged(), "Explicit selection left a dirty item " + item.id);
      test.assert(matches(app.metadata(item)), "Explicit selection cache mismatch for item " + item.id);
      await item.reload(["primaryData", "itemData", "tags"], true);
      item._clearChanged();
      test.assert(matches(app.model.readMetadata(item.getTags())), "Explicit selection SQLite mismatch for item " + item.id);
      test.assert(item.getField("title") === app.model.titleFor(expected), "Title or material number changed for item " + item.id);
      test.assert(item.getField("url") === url, "Existing URL changed for item " + item.id);
      test.assert(await app.files.hash(await item.getFilePathAsync()) === hash, "PDF contents changed for item " + item.id);
    }
    test.assert(JSON.stringify(await annotationSnapshot(old)) === JSON.stringify(annotations), "Old annotation changed or moved");
    test.assert(!(await annotationSnapshot(created)).length, "Old annotations were copied to version two");
    const records = await app.recordsFor(parent);
    test.assert(records.length === 4 && [main, old, peer, created].every(item => records.some(record => record.itemID === item.id)),
      "The set of managed attachments changed");
    const resolved = app.model.resolveMaterials(records);
    if (current === old) {
      test.assert(resolved.conflicts.length === 1 && resolved.conflicts[0].materialId === oldRecord.materialId
        && resolved.conflicts[0].reasons.join() === "stale-current", "Expected only a stale current conflict");
    } else {
      test.assert(!resolved.conflicts.length && resolved.current.some(record => record.itemID === created.id),
        "Explicit selection did not resolve the conflict");
    }
  }

  await checkVersions(old);
  const originalSave = Zotero.Item.prototype.save;
  let injected = false, failure;
  Zotero.Item.prototype.save = function (...args) {
    if (this.id === created.id && app.metadata(this)?.current) {
      injected = true;
      throw new Error("Native explicit current failure");
    }
    return originalSave.apply(this, args);
  };
  try { await app.makeCurrent(created); }
  catch (error) { failure = error.message; }
  finally { Zotero.Item.prototype.save = originalSave; }
  await test.step("metadata: failed explicit current selection is recoverable", async () => {
    test.assert(injected && failure?.includes("Native explicit current"), "Explicit selection failure was not injected");
    await checkVersions(old);
    await app.makeCurrent(created);
    test.assert(!app.metadata(old).current && app.metadata(created).current, "Explicit current retry failed");
    await app.notificationDrain;
    await app.queues.get(parent.id);
    await checkVersions(created);
    test.assert(await app.files.hash(originalPath) === baseline && await app.files.hash(secondPath) === secondHash,
      "The original PDF fixtures changed");
    return { oldID: old.id, selectedID: created.id, failedSelection: failure, retryPassed: true };
  });
  const result = { status: "passed", parentID: parent.id, oldID: old.id, newID: created.id, hash: baseline, secondHash,
    annotationID: annotation.id, urlsPreserved: true };
  await IOUtils.writeJSON(PathUtils.join(configuration.artifacts, "metadata-result.json"), result);
  return result;
})();
