var supplScope;
var chromeHandle;

function install() {}
function uninstall() {}

async function startup({ id, version, rootURI }) {
  await Promise.all([Zotero.initializationPromise, Zotero.uiReadyPromise, Zotero.unlockPromise]);
  const mainWindow = Zotero.getMainWindow();
  const timers = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  supplScope = { Zotero, Services, Components, ChromeUtils, IOUtils, PathUtils,
    console: mainWindow.console, URL: mainWindow.URL,
    TextDecoder: mainWindow.TextDecoder, TextEncoder: mainWindow.TextEncoder,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout };
  supplScope.globalThis = supplScope;
  const startupService = Components.classes["@mozilla.org/addons/addon-manager-startup;1"]
    .getService(Components.interfaces.amIAddonManagerStartup);
  chromeHandle = startupService.registerChrome(Services.io.newURI(rootURI + "manifest.json"), [
    ["content", "zotero-suppl", rootURI + "content/"]
  ]);
  try {
    for (const script of ["model", "l10n", "ui", "files", "pdf-sequence", "sdt-sequence", "reader", "collection-tree", "app"]) {
      const url = rootURI + "content/" + script + ".js";
      if (typeof Services.scriptloader.loadSubScriptWithOptions === "function") {
        Services.scriptloader.loadSubScriptWithOptions(url, { target: supplScope, allowUnsafeURL: true });
      } else {
        Services.scriptloader.loadSubScript(url, supplScope);
      }
    }
    Zotero.Suppl = new supplScope.SupplApp();
    await Zotero.Suppl.init({ id, version, rootURI });
  } catch (error) {
    Zotero.logError(error);
    await shutdown();
    throw error;
  }
}

function onMainWindowLoad({ window }) {
  Zotero.Suppl?.addWindow(window);
}

function onMainWindowUnload({ window }) {
  Zotero.Suppl?.removeWindow(window);
}

function onLibraryViewLoad({ window, libraryView }) {
  Zotero.Suppl?.addLibraryView(window, libraryView);
}

function onLibraryViewUnload({ window, libraryView }) {
  Zotero.Suppl?.removeLibraryView(window, libraryView);
}

async function shutdown(_data, reason) {
  await Zotero.Suppl?.shutdown({ reload: reason !== APP_SHUTDOWN });
  delete Zotero.Suppl;
  chromeHandle?.destruct();
  chromeHandle = null;
  supplScope = null;
}
