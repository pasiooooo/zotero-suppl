globalThis.HOST_RESULT = (async () => {
  const { assert, config, fixture } = test;
  assert(test.report.status === "initial-native-passed" && Zotero.DataDirectory.dir === config.data
    && Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path === config.profile, "Wrong isolated library");
  const { parent, main, supplement } = fixture;
  for (const scope of [null, { kind: "items", parentIDs: [parent.id, parent.id] }]) {
    const matches = (await app.getGlobalMaterials(scope)).filter(row => row.parentID === parent.id);
    const counts = matches[0]?.materialCounts;
    assert(matches.length === 1 && matches[0].materialCount === 3 && counts.MAIN === 1
      && counts.DATA === 1 && counts.SUPPLEMENT === 1 && !matches[0].conflicts.length, "Incorrect batch summary");
    assert(matches[0].year === "2026" && matches[0].title === parent.getField("title")
      && matches[0].creators === parent.getField("firstCreator"), "Missing parent data");
  }
  const sources = [];
  for (const item of [main, supplement]) {
    const structure = await (await Zotero.SDT.getReader(item.id, { isPriority: true })).materialize();
    assert(structure.catalog.pages.length === 2 && structure.content.length, "Incomplete native SDT");
    sources.push({ key: item.key, role: app.metadata(item).role, structure });
  }
  const sample = PathUtils.join(config.artifacts, "native");
  await IOUtils.makeDirectory(sample, { ignoreExisting: true });
  await IOUtils.writeJSON(PathUtils.join(sample, "sources.json"), sources);
  await IOUtils.copy(PathUtils.join(config.data, "storage", main.key, ".zotero-sdt-cache"), PathUtils.join(sample, "main.pack"));
  const view = test.session.internal._primaryView;
  const desktop = {};
  if (view._documentData) {
    for (const pageIndex of [2, 3]) {
      const data = await view._ensureBasicPageData(pageIndex);
      assert(data?.chars.length && data.chars.every(char => char.pageIndex === pageIndex),
        "Zotero PDF viewport missing supplemental characters at index " + pageIndex);
      desktop[pageIndex] = data.chars.length;
    }
    const semantic = await view.startSDT();
    assert(semantic?.pageCount === 4, "PDF view failed to integrate the merged SDT");
    const search = Components.utils.waiveXrays(await view._sdtIntegration.prepareSearch());
    assert(search?.structure.catalog.pages.length === 4, "Native search did not include both PDFs");
    // The repeating supplement header is excluded by Zotero's text extractor.
    const hits = Components.utils.waiveXrays(await search.searchIndex.search("Shared search token"));
    desktop.searchPages = Array.from(hits, hit => search.mapper.textNodeSpansToSourcePosition(hit.spans)?.pageIndex);
    assert(desktop.searchPages.join() === "0,1,2,3", "Unexpected native search pages: " + desktop.searchPages);
  }
  return { version: Zotero.version, processID: Services.appinfo.processID, summaries: 2, desktop,
    sources: sources.map(s => [s.key, s.role, s.structure.content.length, s.structure.catalog.pages.length]) };
})();
