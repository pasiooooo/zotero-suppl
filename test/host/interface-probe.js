globalThis.HOST_RESULT = (async () => {
  const { assert, wait, config } = test;
  assert(test.report.status === "initial-native-passed" && Zotero.DataDirectory.dir === config.data
    && Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path === config.profile
    && app.active && app.version === config.version, "Wrong profile or package for UI test");
  const packageSHA256 = await app.files.hash(PathUtils.join(config.profile, "extensions", app.id + ".xpi"));
  assert(packageSHA256 === await app.files.hash(PathUtils.join(config.root, "dist", `zotero-suppl-${config.version}.xpi`)),
    "Installed package differs from the build");
  assert(!app.managerWindows.size && !Services.wm.getMostRecentWindow("zotero:pref"), "UI test needs its own windows");
  const prefix = "extensions.zotero-suppl.";
  const saved = new Map(["language", "collectionGuides", "autoProcessImports", "outlineDepth", "excludePatterns", "suffix.SUPPLEMENT"]
    .map(name => [name, Services.prefs.prefHasUserValue(prefix + name) ? app.pref(name) : undefined]));
  const parent = new Zotero.Item("journalArticle");
  const result = { packageSHA256, hostVersion: Zotero.version, screenshots: [], layouts: [] };
  let manager, prefs;
  async function snapshot(window, name) {
    const w = Components.utils.waiveXrays(window);
    await Zotero.Promise.delay(200);
    const canvas = w.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = w.innerWidth; canvas.height = w.innerHeight;
    const bitmap = await w.docShell.browsingContext.currentWindowGlobal.drawSnapshot(
      new w.DOMRect(0, 0, canvas.width, canvas.height), 1, "#ffffff");
    canvas.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
    await IOUtils.write(PathUtils.join(config.artifacts, name + ".png"),
      Uint8Array.from(w.atob(canvas.toDataURL().split(",")[1]), char => char.charCodeAt(0)));
    result.screenshots.push(name);
  }
  async function checkSwitchStates(win, switches, scheme) {
    // A synthetic pointerover alone does not activate Zotero's :hover artwork.
    const inspector = win.InspectorUtils;
    const image = node => win.getComputedStyle(node.querySelector(".checkbox-check")).backgroundImage;
    const idle = switches.map(image);
    const changed = [];
    try {
      for (const state of [":hover", ":active"]) {
        for (const node of switches) inspector.addPseudoClassLock(node, state);
        if (state === ":hover") await snapshot(win, scheme === "light" ? "preferences-hover" : "preferences-hover-dark");
        switches.forEach((node, i) => {
          const current = image(node);
          if (current !== idle[i] || current === "none" || current.includes("url(")) {
            changed.push(`${node.getAttribute("data-suppl-pref")} ${state} ${current}`);
          }
        });
      }
      assert(!changed.length, `Switch thumb replaced in ${scheme} mode: ${changed.join(", ")}`);
    } finally {
      for (const node of switches) {
        inspector.removePseudoClassLock(node, ":active");
        inspector.removePseudoClassLock(node, ":hover");
      }
    }
  }
  async function captureThemes(win, name, switches) {
    const context = win.docShell.browsingContext;
    const original = context.prefersColorSchemeOverride;
    try {
      for (const scheme of ["light", "dark"]) {
        context.prefersColorSchemeOverride = scheme;
        await wait(() => win.matchMedia(`(prefers-color-scheme: ${scheme})`).matches, `Missing ${scheme} theme`, 3000);
        await snapshot(win, scheme === "light" ? name : name + "-dark");
        if (switches && !win.matchMedia("(forced-colors: active)").matches) await checkSwitchStates(win, switches, scheme);
      }
    } finally {
      context.prefersColorSchemeOverride = original;
    }
  }
  function checkFilters() {
    for (const id of ["library", "type"]) {
      const select = managerNode("#" + id), bounds = select.getBoundingClientRect();
      const arrow = select.nextElementSibling?.querySelector("svg")?.getBoundingClientRect();
      assert(arrow && arrow.width >= 10 && arrow.left >= bounds.right - 28 && arrow.right <= bounds.right
        && manager.document.elementFromPoint(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2) === select,
        `Missing or obstructed filter arrow for ${id}`);
    }
  }
  function measure(node, name) {
    const width = node.clientWidth, scroll = node.scrollWidth;
    assert(width > 0 && scroll <= width + 1, `${name} overflow: ${scroll} / ${width}`);
    result.layouts.push({ name, width, scroll });
  }
  const managerNode = selector => manager.document.querySelector(selector);
  const rows = () => [...manager.document.querySelectorAll("tr[data-attachment-id]")];
  const escape = target => target.dispatchEvent(new manager.KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true,
  }));
  async function hover(target) {
    const tip = managerNode("#suppl-tip");
    target.dispatchEvent(new manager.PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await wait(() => !tip.hidden && tip.textContent === target.dataset.tip,
      "Missing native window tooltip for " + (target.id || target.textContent) + " " + target.dataset.tip, 5000);
    const bounds = tip.getBoundingClientRect();
    assert(bounds.left >= 0 && bounds.right <= manager.innerWidth && bounds.top >= 0 && bounds.bottom <= manager.innerHeight,
      "Tooltip extends outside the manager");
  }
  try {
    app.setLanguage("zh-CN");
    Zotero.Prefs.set(prefix + "autoProcessImports", false, true);
    const title = "Tracing changes in coastal wetlands with long-term satellite observations";
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", title); parent.setField("date", "2025");
    parent.setCreators([{ creatorType: "author", firstName: "Alex", lastName: "Rivera" }]);
    await parent.saveTx();
    for (const [role, file] of [["MAIN", "Paper.pdf"], ["SUPPLEMENT", "Paper_supplementary.pdf"],
      ["PR", "Paper_supplementary_updated.pdf"], ["DATA", "measurements.csv"]]) {
      const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(config.fixtures, file), parentItemID: parent.id });
      const filename = role === "DATA" ? "Wetland observations.csv" : `Rivera_2025_${title}.pdf`;
      assert(await item.renameAttachmentFile(filename) === true, "Could not prepare synthetic filenames");
      await app.setRole(item, role);
    }
    await app.notificationDrain; await app.queues.get(parent.id);
    manager = app.openManager([parent]);
    await wait(() => rows().length === 4 && !managerNode("#expand-all").disabled, "Attachments did not appear", 15000);
    await captureThemes(manager, "manager");
    checkFilters();
    measure(managerNode(".suppl-page"), "manager");
    result.rowHeights = rows().map(row => row.offsetHeight);
    assert(manager.document.querySelectorAll(".suppl-inline-types th").length === 3 && !managerNode(".suppl-version")
      && rows().every(row => row.cells.length === 3), "Unexpected version column or badge");
    const endings = rows().map(row => row.querySelector(".suppl-ending")?.textContent);
    assert(endings.includes("_SUPPLEMENT.pdf") && endings.includes("_PR.pdf"), "Missing distinguishing filename suffixes");
    const read = managerNode('[data-action="read"]');
    assert(read.textContent.includes("单独阅读") && manager.document.querySelectorAll('[data-action="read"]').length === 3,
      "Expected three labelled PDF actions");
    await hover(read); await snapshot(manager, "manager-tip");
    assert(!escape(read) && managerNode("#suppl-tip").hidden && !manager.closed, "First Escape must only dismiss the tooltip");
    const all = managerNode("#select-all"); all.click();
    const locate = managerNode("#locate");
    assert(locate.disabled, "Locate should require one selection");
    await hover(locate); escape(locate); all.click();
    const expand = managerNode("#expand-all"); expand.click();
    await wait(() => !rows().length && expand.dataset.mode === "expand-all" && !expand.disabled, "Collapse all failed", 4000);
    expand.click();
    await wait(() => rows().length === 4 && expand.dataset.mode === "collapse-all", "Expand all failed", 4000);
    const originalWidth = manager.outerWidth;
    manager.resizeTo(520, manager.outerHeight);
    await wait(() => manager.innerWidth <= 700, "Could not narrow the manager", 4000);
    await snapshot(manager, "manager-narrow");
    checkFilters();
    measure(managerNode(".suppl-page"), "narrow manager"); measure(managerNode(".suppl-inline-attachments"), "narrow attachments");
    assert(rows().every(row => row.querySelector("select").offsetWidth > 80), "Narrow role selector is unusable");
    manager.resizeTo(originalWidth, manager.outerHeight);
    await wait(() => manager.innerWidth > 700, "Could not restore manager size", 4000);

    prefs = Zotero.Utilities.Internal.openPreferences(app.paneID);
    const field = selector => prefs.document.querySelector(selector);
    const input = (node, value, save = false) => {
      node.value = value; node.dispatchEvent(new prefs.Event("input", { bubbles: true }));
      if (save) node.dispatchEvent(new prefs.Event("change", { bubbles: true }));
    };
    await wait(() => field(".suppl-settings")?.offsetWidth && field("#suppl-type-settings")?.children.length === 16,
      "Preference pane did not initialize", 15000);
    prefs.resizeTo(980, Math.min(960, prefs.screen.availHeight));
    const switches = [...prefs.document.querySelectorAll(".suppl-settings [data-suppl-pref]")];
    assert(switches.length === 5, "Expected five native switches");
    assert(switches.some(node => node.checked) && switches.some(node => !node.checked), "Need both switch states");
    await captureThemes(prefs, "preferences", switches); measure(field(".suppl-settings"), "preferences");
    const numberRight = field("#suppl-outline-depth").getBoundingClientRect().right;
    result.switches = switches.map(node => {
      const name = node.getAttribute("data-suppl-pref");
      const row = node.closest(".suppl-option").getBoundingClientRect();
      const track = node.querySelector(".checkbox-check").getBoundingClientRect();
      const inset = row.right - track.right;
      const centerDelta = (track.top + track.bottom - row.top - row.bottom) / 2;
      const edgeDelta = numberRight - track.right;
      assert(Math.abs(inset - 15) <= 2 && Math.abs(centerDelta) <= 2 && Math.abs(edgeDelta) <= 2,
        `${name} misaligned: inset ${inset}, center offset ${centerDelta}, right offset ${edgeDelta}`);
      return { name, inset, centerDelta, edgeDelta };
    });
    const guides = field('[data-suppl-pref="collectionGuides"]');
    const tree = win.ZoteroPane.libraryView?.getElement("zotero-collections-tree") || win.document.getElementById("zotero-collections-tree");
    assert(guides.checked && tree.hasAttribute("data-suppl-collection-tree"), "Collection guides not enabled by default");
    guides.click();
    await wait(() => !tree.hasAttribute("data-suppl-collection-tree") && !tree.querySelector("[data-suppl-tree-line]"),
      "Collection guides remained after disabling");
    guides.click();
    await wait(() => tree.hasAttribute("data-suppl-collection-tree"), "Collection guides did not return");
    const auto = field('[data-suppl-pref="autoProcessImports"]');
    auto.click(); assert(app.pref("autoProcessImports") === true, "Native switch did not save");
    auto.click(); assert(app.pref("autoProcessImports") === false, "Native switch did not revert");
    const rules = [...prefs.document.querySelectorAll(".suppl-settings details")];
    assert(rules.length === 2 && !rules.some(group => group.open), "Expected collapsed file rules");
    const toggle = index => rules[index].querySelector("summary").click();
    toggle(0);
    const suffix = field('[data-suffix-role="SUPPLEMENT"]');
    input(suffix, "_SM");
    assert(rules[0].open && !rules[1].open && suffix.closest("tr").querySelector("code").textContent === "Paper_SM.pdf",
      "Filename preview did not update");
    rules[0].scrollIntoView(); await snapshot(prefs, "preferences-suffixes");
    measure(field(".suppl-settings"), "expanded preferences");
    toggle(0); toggle(1);
    const depth = field("#suppl-outline-depth"), exclude = field("#suppl-exclude-patterns");
    const oldDepth = app.pref("outlineDepth"), oldPatterns = app.pref("excludePatterns");
    input(depth, "21", true); input(exclude, "^draft\n[", true);
    assert(!rules[0].open && rules[1].open && app.pref("outlineDepth") === oldDepth && app.pref("excludePatterns") === oldPatterns
      && field("#suppl-exclude-feedback").textContent.includes("第 2 行"), "Invalid settings were saved or not explained");
    const language = field("#suppl-language");
    language.value = "en-US"; language.dispatchEvent(new prefs.Event("command", { bubbles: true }));
    await wait(() => managerNode('[data-action="read"]')?.textContent.includes("Read separately"), "Manager did not follow language", 4000);
    assert(exclude.value === "^draft\n[" && depth.value === "21" && suffix.value === "_SM"
      && field("#suppl-exclude-feedback").textContent.includes("line 2"), "Localized drafts or validation were lost");
    input(depth, "4", true);
    assert(app.pref("outlineDepth") === 4 && exclude.getAttribute("aria-invalid") === "true", "Field validation is not independent");
    rules[1].scrollIntoView(); await snapshot(prefs, "preferences-errors");
    await snapshot(manager, "manager-en");
    escape(managerNode("#search"));
    await wait(() => manager.closed, "Escape with no tooltip did not close the manager", 3000);
    return { ...result, status: "passed" };
  } finally {
    for (const window of [prefs, manager]) if (window && !window.closed) window.close();
    app.setLanguage(saved.get("language") || "auto");
    for (const [name, value] of saved) {
      if (value === undefined) Zotero.Prefs.clear(prefix + name, true);
      else Zotero.Prefs.set(prefix + name, value, true);
    }
    if (parent.id) await parent.eraseTx();
  }
})();
