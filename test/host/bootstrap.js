var hostScope;
function install() {}
function uninstall() {}
async function startup({ rootURI }) {
  await Promise.all([Zotero.initializationPromise, Zotero.uiReadyPromise, Zotero.unlockPromise]);
  const mainWindow = Zotero.getMainWindow();
  const timers = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  hostScope = { probeRoot: rootURI, Zotero, Services, Components, ChromeUtils, IOUtils, PathUtils,
    URL: mainWindow.URL, TextDecoder: mainWindow.TextDecoder, TextEncoder: mainWindow.TextEncoder,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout };
  hostScope.globalThis = hostScope;
  hostScope.config = JSON.parse(Zotero.File.getContentsFromURL(rootURI + "config.json"));
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "run.js", { target: hostScope, allowUnsafeURL: true });
  // Release addon startup before tests wait for plugins that query AddonManager.
  void hostScope.SupplHostTest.run().catch(error => Zotero.logError(error));
}
function shutdown() { hostScope?.SupplHostTest.stop(); }
