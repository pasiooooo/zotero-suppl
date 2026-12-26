globalThis.HOST_RESULT = (async () => {
  const { assert, wait, config, fixture, reader } = test;
  assert(test.report.status === "initial-native-passed" && Zotero.DataDirectory.dir === config.data
    && Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path === config.profile, "Wrong isolated library");
  const tabs = win.Zotero_Tabs, pane = win.ZoteroPane;
  assert(tabs.isLibraryTab && pane.libraryView, "Requires Zotero 11 with a library tab");
  const first = pane.libraryView, otherID = tabs.addLibraryTab();
  const toolbarButtons = view => view.getElement("zotero-items-toolbar").querySelectorAll(".zotero-suppl-toolbar");
  let target, duplicate;
  try {
    const other = await pane.waitForLibraryView(otherID);
    await wait(() => app.libraryViews.has(other), "New library toolbar missing");
    assert(other !== first && toolbarButtons(first).length === 1 && toolbarButtons(other).length === 1,
      "Each library view needs exactly one button");
    await other.selectItems([fixture.parent.id], { inLibraryRoot: true });
    assert(app.selectedParents(win, other)[0]?.id === fixture.parent.id, "Wrong toolbar selection");
    tabs.select(reader.tabID);
    tabs.close(otherID);
    await wait(() => !app.libraryViews.has(other), "Closed library view retained");
    assert(toolbarButtons(first).length === 1, "Closing another library removed the first toolbar");

    const single = await Zotero.Reader.open(fixture.main.id, null, { openInWindow: true, allowDuplicate: true, supplSingle: true });
    assert(single && single !== reader && single._window !== win, "Single-file request reused the continuous reader");
    target = single._window;
    assert(!target.ZoteroPane.libraryView && !app.reader.sessions.has(single), "Single-file window joined the sequence");
    const internal = Components.utils.waiveXrays(single._internalReader);
    await wait(() => internal._primaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer?.pagesCount === 2,
      "Single-file window did not render the two original pages");
    assert(app.selectedParents(target)[0]?.id === fixture.parent.id, "Reader-only window lost its parent");

    duplicate = await Zotero.Reader.open(fixture.main.id, null, { window: win, allowDuplicate: true });
    const session = app.reader.sessions.get(duplicate);
    assert(session && session.sequence.numPages === 4, "Missing continuous duplicate");
    const moved = await tabs.moveToWindow(duplicate.tabID, target);
    assert(moved && duplicate.tabID === moved && app.reader.sessions.get(duplicate) === session,
      "Moving the continuous tab lost its session");
    const targetTabs = target.Zotero_Tabs, libraryID = targetTabs.addLibraryTab();
    const library = await target.ZoteroPane.waitForLibraryView(libraryID);
    const tree = library.getElement("zotero-collections-tree");
    await wait(() => tree.hasAttribute("data-suppl-collection-tree"), "Second window has no collection guides");
    await targetTabs.close([libraryID, moved]);
    assert(!tree.hasAttribute("data-suppl-collection-tree"), "Closed second-window library retained collection hooks");
    assert(session.closed && !session.cleanupErrors.length && !app.reader.sessions.has(duplicate), "Mixed tab cleanup failed");
    assert(app.reader.sessions.get(reader) === test.session && !test.session.closed, "Source window was affected");
    target.close();
    await wait(() => target.closed && !app.reader.windowRestores.has(target) && !app.windows.has(target), "Window hooks retained");
    return { libraryViews: 2, singlePages: 2, continuousPages: 4, movedAndClosed: true };
  } finally {
    if (pane.getLibraryView(otherID)) tabs.close(otherID);
    if (duplicate && app.reader.sessions.has(duplicate)) await duplicate.close();
    if (target && !target.closed) target.close();
    tabs.select(reader.tabID);
  }
})();
