globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Initial native viewport verification did not finish", 120000);
  const { main, supplement, parent } = test.fixture;
  const session = test.session, host = test.reader;
  await session.ready;
  const original = {};
  for (const item of [main, supplement]) original[item.id] = await app.files.hash(await item.getFilePathAsync());
  const make = (pageIndex, type = "highlight") => ({
    id: Zotero.Utilities.generateObjectKey(), type, color: "#ffd400", text: "Native source text",
    comment: "source ownership test", pageLabel: String(pageIndex < 2 ? pageIndex + 1 : pageIndex - 1),
    sortIndex: String(pageIndex).padStart(5, "0") + "|000010|00000", tags: [],
    position: { pageIndex, rects: [[35, 340, 170, 365]] },
  });
  const mainAnnotation = make(1), suppAnnotation = make(2), image = make(3, "image");
  const canvas = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
  canvas.width = canvas.height = 8;
  const context = canvas.getContext("2d"); context.fillStyle = "#20547a"; context.fillRect(0, 0, 8, 8);
  image.image = canvas.toDataURL("image/png");
  const get = key => Zotero.Items.getByLibraryAndKey(parent.libraryID, key);
  await test.step("annotation: save on both sources and cache an image", async () => {
    await session.saveAnnotations([mainAnnotation, suppAnnotation, image]);
    const expected = [[mainAnnotation, main, 1], [suppAnnotation, supplement, 0], [image, supplement, 1]];
    const result = [];
    for (const [json, attachment, pageIndex] of expected) {
      const item = get(json.id);
      await item.reload(["primaryData", "annotation", "annotationDeferred"], true);
      test.assert(item.parentID === attachment.id, "Annotation has the wrong attachment parent");
      test.assert(JSON.parse(item.annotationPosition).pageIndex === pageIndex, "Annotation has the wrong local page index");
      result.push({ id: item.id, key: item.key, parentID: item.parentID, pageIndex });
    }
    test.assert(await Zotero.Annotations.hasCacheImage(get(image.id)), "Image cache is missing");
    return result;
  });
  await test.step("annotation: update and delete preserve source routing", async () => {
    await session.saveAnnotations([{ ...suppAnnotation, comment: "updated on supplementary source", onlyTextOrComment: true }]);
    const saved = get(suppAnnotation.id);
    await saved.reload(["annotation", "annotationDeferred"], true);
    test.assert(saved.parentID === supplement.id && saved.annotationComment === "updated on supplementary source", "Supplement update was misrouted");
    await session.deleteAnnotations([mainAnnotation.id]);
    test.assert(!get(mainAnnotation.id), "Deleted main annotation remains in the item cache");
    return { updatedID: saved.id, parentID: saved.parentID, deletedKey: mainAnnotation.id };
  });
  await test.step("annotation: copy and note use the source attachment and local page", async () => {
    const transfer = new Map();
    session.dataTransfer({ setData: (type, value) => transfer.set(type, value) }, [suppAnnotation], false);
    const json = JSON.parse(transfer.get("zotero/annotation"))[0];
    test.assert(json.attachmentItemID === supplement.id && json.position.pageIndex === 0, "Copied source/page is wrong");
    const note = Zotero.QuickCopy.annotationsToNote(session.localize([suppAnnotation]));
    const html = note.getNote();
    test.assert(html.includes(supplement.key) && html.includes(suppAnnotation.id), "Note citation loses the source or annotation key");
    return { attachmentItemID: json.attachmentItemID, localPageIndex: json.position.pageIndex, noteHTML: html };
  });
  await test.step("annotation: close and reopen both original PDFs separately", async () => {
    await IOUtils.writeJSON(PathUtils.join(test.config.artifacts, "close-progress.json"), { stage: "before-cleanup", controllers: session.controllers.size });
    const closing = host.close();
    await Promise.race([closing, Zotero.Promise.delay(20000).then(() => { throw new Error("Native reader close did not finish cleanup"); })]);
    await IOUtils.writeJSON(PathUtils.join(test.config.artifacts, "close-progress.json"), { stage: "cleanup-complete", closed: session.closed, errors: session.cleanupErrors });
    await test.wait(() => session.closed, "Continuous session did not close");
    const result = [];
    for (const item of [main, supplement]) {
      const single = await Zotero.Reader.open(item.id, null, { openInWindow: true, allowDuplicate: true, supplSingle: true });
      await single._initPromise;
      test.assert(!app.reader.sessions.get(single), "Single reading unexpectedly joined PDFs");
      const internal = Components.utils.waiveXrays(single._internalReader);
      await test.wait(() => internal?._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer?.pagesCount === 2,
        "Original standalone PDF did not render two pages");
      const ids = item.getAnnotations().map(annotation => annotation.key);
      test.assert(item.id !== supplement.id || (ids.includes(suppAnnotation.id) && ids.includes(image.id)), "Supplement annotations were lost after reopening");
      test.assert(await app.files.hash(await item.getFilePathAsync()) === original[item.id], "Source PDF bytes changed");
      result.push({ itemID: item.id, pages: 2, annotations: ids, hash: original[item.id] });
      single.close();
    }
    test.assert(session.cleanupErrors.length === 0, "Continuous worker cleanup failed");
    return result;
  });
  await test.step("annotation: native tab and window close finish continuous worker cleanup", async () => {
    const tab = await Zotero.Reader.open(main.id);
    const tabSession = app.reader.sessions.get(tab);
    await tabSession.ready;
    await Promise.race([tab._window.Zotero_Tabs.close(tab.tabID), Zotero.Promise.delay(20000).then(() => { throw new Error("Native tab close did not finish"); })]);
    test.assert(tabSession.closed && tabSession.cleanupErrors.length === 0, "Native tab cleanup failed");
    const windowReader = await Zotero.Reader.open(main.id, null, { openInWindow: true, allowDuplicate: true });
    const windowSession = app.reader.sessions.get(windowReader);
    await windowSession.ready;
    windowReader._window.close();
    await test.wait(() => windowSession.closed && windowReader._window.closed, "Native window close did not finish", 20000);
    await windowSession.closing;
    test.assert(windowSession.cleanupErrors.length === 0, "Native window cleanup failed");
    test.assert(!Zotero.Reader._readers.includes(windowReader), "Closed standalone reader remains registered");
    const reopened = await Zotero.Reader.open(main.id);
    await app.reader.sessions.get(reopened).ready;
    await reopened.close();
    return { tabClosed: true, windowClosed: true, windowUnregistered: true, reopenedAfterWindowClose: true, workerErrors: [] };
  });
  const result = { status: "passed", supplementaryHighlight: suppAnnotation.id, supplementaryImage: image.id,
    parentID: parent.id, mainID: main.id, supplementID: supplement.id, sourceHashes: original };
  await IOUtils.writeJSON(PathUtils.join(test.config.artifacts, "annotations-result.json"), result);
  return result;
})();
