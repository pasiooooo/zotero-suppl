globalThis.HOST_RESULT = (async () => {
  const normalize = path => path.replaceAll("\\", "/").toLowerCase(), config = test.config;
  test.assert(normalize(Zotero.DataDirectory.dir) === normalize(config.data), "Missing-file probe requires the isolated data directory");
  const { main, supplement } = test.fixture;
  const prior = app.pref("continuous", true);
  Zotero.Prefs.set("extensions.zotero-suppl.continuous", true, true);
  const result = { status: "running", hostVersion: Zotero.version, platformVersion: Services.appinfo.platformVersion,
    startedAt: new Date().toISOString(), steps: [] };
  try {
    for (const item of [main, supplement]) {
      const path = await item.getFilePathAsync();
      test.assert(path && normalize(path).startsWith(normalize(config.data) + "/"), "Refusing to remove a source outside the isolated fixture data");
      const bytes = await IOUtils.read(path), hash = await app.files.hash(path);
      const readers = Zotero.Reader._readers.length, sessions = app.reader.sessions.size, start = Date.now();
      let message;
      try {
        await IOUtils.remove(path);
        test.assert(await item.getFilePathAsync() === false, "The native getter did not identify the missing file");
        try { await Zotero.Reader.open(main.id, null, { allowDuplicate: true }); }
        catch (error) { message = error.message; }
        test.assert(message?.includes("文件缺失") && message.includes(item.attachmentFilename), "Missing source did not reject with its filename");
        test.assert(Zotero.Reader._readers.length === readers && app.reader.sessions.size === sessions,
          "Missing source created or replaced a native reader/session");
        result.steps.push({ role: app.metadata(item).role, passed: true, durationMs: Date.now() - start, rejected: message, noReaderCreated: true });
      } finally { await IOUtils.write(path, bytes); }
      test.assert(await app.files.hash(await item.getFilePathAsync()) === hash, "Missing-file acceptance did not restore the original bytes");
    }
    await app.requireFiles([main, supplement]);
    result.status = "passed"; result.finishedAt = new Date().toISOString();
    await IOUtils.writeJSON(PathUtils.join(config.artifacts, "missing-source-result.json"), result);
    return result;
  } catch (error) {
    result.status = "failed"; result.error = { message: error.message, stack: error.stack };
    await IOUtils.writeJSON(PathUtils.join(config.artifacts, "missing-source-result.json"), result); throw error;
  } finally { Zotero.Prefs.set("extensions.zotero-suppl.continuous", prior, true); }
})();
