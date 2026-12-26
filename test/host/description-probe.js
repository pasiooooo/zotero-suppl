globalThis.HOST_RESULT = (async () => {
  const { assert, wait, config } = test;
  assert(test.report.status === "initial-native-passed" && Zotero.DataDirectory.dir === config.data
    && Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path === config.profile
    && app.version === config.version, "Wrong profile or package for the plugin manager test");
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const addon = await AddonManager.getAddonByID(app.id);
  const locale = Zotero.locale;
  const auto = /^zh/i.test(locale) ? "zh-CN" : "en-US";
  const override = auto === "en-US" ? "zh-CN" : "en-US";
  const read = dir => JSON.parse(Zotero.File.getContentsFromURL(
    addon.getResourceURI(`_locales/${dir}/messages.json`).spec)).pluginDescription.message;
  const texts = { "zh-CN": read("zh_CN"), "en-US": read("en") };
  const manager = () => [...Services.wm.getEnumerator("zotero:basicViewer")].find(
    viewer => viewer.viewerOriginalURI === "chrome://mozapps/content/extensions/aboutaddons.html");
  assert(!manager() && !Services.wm.getMostRecentWindow("zotero:pref"), "Close the plugin manager and settings first");
  const original = app.pref("language"), steps = [];
  let viewer, prefs;
  function choose(value) {
    const language = prefs.document.querySelector("#suppl-language");
    language.value = value;
    language.dispatchEvent(new prefs.Event("command", { bubbles: true }));
    assert(app.pref("language") === value, "Language choice did not persist");
  }
  async function open() {
    win.document.getElementById("menu_addons").doCommand();
    viewer = await wait(manager, "Plugin manager did not open", 10000);
  }
  async function check(name, expected) {
    const selector = `addon-card[addon-id="${app.id}"] .addon-description`;
    await wait(() => {
      const entry = viewer.document.querySelector("browser")?.contentDocument?.querySelector(selector);
      return entry?.getBoundingClientRect().height && entry.textContent === texts[expected] && entry;
    }, `Unexpected plugin card at ${name}, expected ${expected}, metadata: ${addon.description}`, 10000);
    assert(app.locale === expected && addon.description === texts[expected], "Wrong language at " + name);
    steps.push({ name, language: expected, description: addon.description });
  }
  try {
    await open();
    await check("startup", ["zh-CN", "en-US"].includes(original) ? original : auto);
    prefs = Zotero.Utilities.Internal.openPreferences(app.paneID);
    await wait(() => prefs.document.querySelector("#suppl-type-settings")?.children.length === 16,
      "Suppl preferences did not initialize", 15000);
    choose(override);
    await check("live override", override);
    viewer.close();
    await wait(() => !manager(), "Plugin manager did not close", 5000);
    await open();
    await check("reopen", override);
    choose(auto);
    await check("other explicit language", auto);
    choose(override);
    await check("override again", override);
    choose("auto");
    await check("follow Zotero", auto);
    return { status: "passed", locale, override, version: addon.version, steps };
  } finally {
    prefs?.close();
    viewer?.close();
    app.setLanguage(original ?? "auto");
    if (original === undefined) Zotero.Prefs.clear("extensions.zotero-suppl.language", true);
  }
})();
