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
  return { version: Zotero.version, processID: Services.appinfo.processID, summaries: 2,
    sources: sources.map(s => [s.key, s.role, s.structure.content.length, s.structure.catalog.pages.length]) };
})();
