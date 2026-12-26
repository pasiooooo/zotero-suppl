globalThis.HOST_RESULT = (async () => {
  await test.wait(() => test.report.status === "initial-native-passed", "Initial isolated fixture is not ready", 120000);
  const app = Zotero.Suppl;
  test.assert(Zotero.DataDirectory.dir === test.config.data && app.version === test.config.version, "Wrong isolated package");
  const path = PathUtils.join(test.config.artifacts, "outline-result.json");
  const result = { status: "running", version: app.version, startedAt: new Date().toISOString(), steps: [],
    packageSHA256: await app.files.hash(PathUtils.join(test.config.profile, "extensions", app.id + ".xpi")),
    hostVersion: Zotero.version, buildID: Services.appinfo.appBuildID, platformVersion: Services.appinfo.platformVersion };
  const hosts = [], snapshots = [], prefix = "extensions.zotero-suppl.";
  const preferences = new Map(["continuous", "autoProcessImports", "autoClassify"].map(name => [name, app.pref(name)]));
  const lastSidebarTab = Zotero.Prefs.get("reader.lastSidebarTab");
  const persist = () => IOUtils.writeJSON(path, result);
  async function bounded(promise, label, timeout = 30000) {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), timeout); })]); }
    finally { clearTimeout(timer); }
  }
  const step = async (name, action) => {
    result.phase = name; await persist();
    const evidence = await action(); result.steps.push({ name, passed: true, evidence }); await persist(); return evidence;
  };
  const nodes = outline => {
    const result = [];
    for (const item of outline || []) result.push(item, ...nodes(item.items));
    return result;
  };
  const activeTitle = host => host._iframeWindow.wrappedJSObject.document.querySelector(".outline-view .item.active .title")?.textContent.trim();
  const point = view => view._iframeWindow.PDFViewerApplication.pdfViewer._location;
  async function create(title, files, roles) {
    let parent;
    if (title) {
      parent = new Zotero.Item("journalArticle"); parent.libraryID = Zotero.Libraries.userLibraryID;
      parent.setField("title", title); await parent.saveTx();
    }
    const items = [];
    for (let i = 0; i < files.length; i++) {
      const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(test.config.fixtures, files[i]), parentItemID: parent?.id });
      if (roles?.[i]) await Zotero.Suppl.setRole(item, roles[i]);
      await item.loadAllData();
      items.push(item);
      snapshots.push({ id: item.id, path: await item.getFilePathAsync(), title: item.getField("title"), tags: JSON.stringify(item.getTags()),
        sha256: await app.files.hash(await item.getFilePathAsync()), annotations: JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) });
    }
    return { parent, items };
  }
  async function open(item, options) {
    const host = await bounded(Zotero.Reader.open(item.id, null, options), "Owned PDF open exceeded 60 seconds", 60000); hosts.push(host);
    await bounded(host._initPromise, "Owned PDF initialization exceeded 30 seconds");
    await test.wait(() => Zotero.Suppl.outlineReaders.get(host)?.restore, "PDF outline enhancer did not install", 20000);
    const outer = host._iframeWindow.wrappedJSObject;
    await test.wait(() => outer.document.getElementById("sidebarToggle"), "Native sidebar toggle did not render", 20000);
    if (!host._internalReader._state.sidebarOpen) outer.document.getElementById("sidebarToggle").click();
    await test.wait(() => outer.document.getElementById("viewOutline"), "Native outline tab did not render", 20000);
    outer.document.getElementById("viewOutline").click();
    await test.wait(() => host._internalReader._state.outline?.length && host._iframeWindow.wrappedJSObject.document.querySelector(".outline-view"), "Native outline did not render", 30000);
    return host;
  }
  async function scroll(host, pageIndex, y, title, view = host._internalReader._primaryView) {
    // Zotero can display the outline before PDF.js finishes restoring the initial
    // position. Its second navigation after pagesPromise would undo our scroll.
    await bounded(view.initializedPromise, "PDF view failed to restore its initial state");
    const viewer = view._iframeWindow.PDFViewerApplication.pdfViewer;
    viewer.currentScaleValue = "2";
    const target = view._iframeWindow.wrappedJSObject || view._iframeWindow;
    viewer.scrollPageIntoView(Components.utils.cloneInto({ pageNumber: pageIndex + 1,
      destArray: [pageIndex, { name: "XYZ" }, 54, y, null], allowNegativeOffset: true }, target));
    viewer.update();
    const key = view === host._internalReader._secondaryView ? "secondaryViewStats" : "primaryViewStats";
    try {
      await test.wait(() => point(view)?.pageNumber === pageIndex + 1 && Math.abs(point(view).top - y) <= 3
        && host._internalReader._state[key]?.pageIndex === pageIndex && (!title || activeTitle(host) === title),
        "Reading position did not activate " + (title || "the expected page"), 20000);
    } catch (error) {
      result.scrollDiagnostic = { requested: { pageIndex, y, title }, location: { ...point(view) }, key,
        primary: host._internalReader._state.primary, activeTitle: activeTitle(host),
        primaryStats: JSON.parse(JSON.stringify(host._internalReader._state.primaryViewStats)),
        secondaryStats: JSON.parse(JSON.stringify(host._internalReader._state.secondaryViewStats)) };
      await persist(); throw error;
    }
    await Zotero.Promise.delay(250);
    return { title: activeTitle(host), pageNumber: point(view).pageNumber, top: point(view).top };
  }
  async function search(host, query) {
    const outer = host._iframeWindow.wrappedJSObject;
    const input = outer.document.querySelector(".sidebar-toolbar input");
    test.assert(input, "Native outline search field is missing");
    outer.document.querySelector(".sidebar-toolbar .magnifier").click();
    outer.eval(`(() => {
      const input = document.querySelector('.sidebar-toolbar input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await test.wait(() => host._internalReader._state.outlineQuery === query, "Native search input did not update its query", 10000);
  }
  async function screenshot(host, name) {
    const outer = Components.utils.waiveXrays(host._window || win), canvas = outer.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    canvas.width = outer.innerWidth; canvas.height = outer.innerHeight;
    const bitmap = await outer.docShell.browsingContext.currentWindowGlobal.drawSnapshot(new outer.DOMRect(0, 0, canvas.width, canvas.height), 1, "#ffffff");
    canvas.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
    const target = PathUtils.join(test.config.artifacts, name + ".png");
    await IOUtils.write(target, Uint8Array.from(outer.atob(canvas.toDataURL("image/png").split(",")[1]), char => char.charCodeAt(0))); return target;
  }
  function lockHover(tree) {
    // DOM mouseover alone does not activate CSS :hover. Include the same
    // ancestor chain Gecko would hover, and release all locks on failure.
    const locks = [];
    return target => {
      while (locks.length) win.InspectorUtils.removePseudoClassLock(locks.pop(), ":hover");
      for (let node = target; node && node !== tree; node = node.parentElement) {
        win.InspectorUtils.addPseudoClassLock(node, ":hover");
        locks.push(node);
      }
    };
  }
  async function checkKeyboard(host) {
    const outer = host._iframeWindow.wrappedJSObject, tree = outer.document.getElementById("outlineView");
    const width = tree.style.width, hover = lockHover(tree), names = [];
    const row = name => tree.querySelector('li[aria-label="' + name + '"] > .item');
    const css = (node, pseudo) => outer.getComputedStyle(node, pseudo);
    const move = (target, delta = 0) => {
      if (typeof win.synthesizeMouseEvent !== "function") {
        hover(target);
        target.dispatchEvent(new outer.PointerEvent("pointermove", Components.utils.cloneInto({ bubbles: true, movementX: 2 }, outer)));
        return;
      }
      const box = target.querySelector(".title").getBoundingClientRect();
      win.synthesizeMouseEvent("mousemove", box.x + box.width / 2 + delta + outer.mozInnerScreenX - win.mozInnerScreenX,
        box.y + box.height / 2 + outer.mozInnerScreenY - win.mozInnerScreenY, {
          identifier: win.windowUtils.DEFAULT_MOUSE_POINTER_ID, button: 0, clickCount: 0,
          modifiers: 0, inputSource: win.MouseEvent.MOZ_SOURCE_MOUSE
        }, { isDOMEventSynthesized: true });
    };
    const layout = () => [...tree.querySelectorAll(".title")].map(title => {
      const box = title.getBoundingClientRect();
      return [css(title).fontWeight, box.width, box.height, box.top - tree.getBoundingClientRect().top];
    });
    const checkPath = target => {
      for (const item of tree.querySelectorAll(".item")) {
        const li = item.parentElement, onPath = li.contains(target);
        const elbow = parseFloat(css(item, "::before").borderBlockEndWidth) > 1;
        const out = parseFloat(css(item, "::after").borderInlineStartWidth) > 1;
        const rail = parseFloat(css(li, "::before").borderInlineStartWidth) > 1;
        const nested = !!li.closest(".children");
        const precedes = !!(li.compareDocumentPosition(target) & outer.Node.DOCUMENT_POSITION_FOLLOWING);
        test.assert(elbow === (nested && onPath) && out === (onPath && item !== target)
          && rail === (nested && !onPath && li.parentElement.contains(target) && precedes),
          "Wrong path to " + target.textContent + " at " + item.textContent + " " + JSON.stringify({
            elbow, out, rail, keyboard: tree.hasAttribute("data-suppl-outline-keyboard"), hovered: li.matches(":hover")
          }));
      }
    };
    try {
      tree.style.width = "139px";
      tree.focus();
      const original = layout(), parked = row("Analysis workflow");
      move(parked);
      checkPath(parked);
      const press = async (key, title) => {
        const init = Components.utils.cloneInto({ key, code: key, bubbles: true, cancelable: true }, outer);
        tree.dispatchEvent(new outer.KeyboardEvent("keydown", init));
        await test.wait(() => activeTitle(host) === title, "Keyboard failed to select " + title, 4000);
        test.assert(JSON.stringify(layout()) === JSON.stringify(original), "Selection reflowed the outline at " + title);
        checkPath(row(title));
        names.push(title);
      };
      await press("ArrowUp", "Main introduction");
      await press("ArrowDown", "Main motivation");
      await Zotero.Promise.delay(350);
      checkPath(row("Main motivation"));
      const image = await screenshot(host, "pdf-outline-keyboard");
      move(parked, 3);
      checkPath(parked);
      test.assert(activeTitle(host) === "Main motivation", "Pointer movement changed the selected heading");
      await press("ArrowDown", "Main methods");
      await press("ArrowDown", "Study region");
      await press("ArrowDown", "Sampling details");
      move(row("Main motivation"));
      await press("ArrowDown", "Analysis workflow");
      await Zotero.Promise.delay(450);
      checkPath(row("Analysis workflow"));
      tree.blur();
      checkPath(row("Main motivation"));
      return { names, layout: original, pointerResumed: true, image };
    } finally {
      hover(null);
      tree.style.width = width;
    }
  }
  async function checkGuides(host) {
    const w = Components.utils.waiveXrays(win), reader = host._internalReader, outer = host._iframeWindow.wrappedJSObject;
    const doc = outer.document, tree = doc.querySelector(".outline-view"), scale = w.devicePixelRatio;
    const dir = tree.getAttribute("dir"), width = tree.style.width, scheme = reader._state.colorScheme;
    const row = name => tree.querySelector('li[aria-label="' + name + '"] > .item');
    const root = row("Main overview"), branch = row("Main introduction"), leaf = row("Main motivation");
    const checked = [], hover = lockHover(tree), clicks = [];
    const before = { ...point(reader._primaryView) };
    const dx = outer.mozInnerScreenX - w.mozInnerScreenX, dy = outer.mozInnerScreenY - w.mozInnerScreenY;
    async function capture(name, active = null) {
      await Zotero.Promise.delay(120);
      const rect = tree.getBoundingClientRect();
      const left = Math.floor(dx + rect.x), top = Math.floor(dy + rect.y);
      const bounds = new w.DOMRect(left, top, Math.ceil(rect.width), Math.ceil(rect.height));
      const canvas = w.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = Math.round(bounds.width * scale); canvas.height = Math.round(bounds.height * scale);
      const bitmap = await w.docShell.browsingContext.currentWindowGlobal.drawSnapshot(bounds, scale, "#ffffff");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0); bitmap.close();
      await IOUtils.write(PathUtils.join(test.config.artifacts, name + ".png"),
        Uint8Array.from(w.atob(canvas.toDataURL().split(",")[1]), char => char.charCodeAt(0)));
      if (active === null || w.matchMedia("(forced-colors: active)").matches) return;

      // Use the actual SVG edges and row centers, independent of the
      // plugin's offsets. Require a connected path at device resolution.
      const sign = outer.getComputedStyle(tree).direction === "rtl" ? -1 : 1;
      const center = node => Math.round((node.top + node.height / 2 + dy - top) * scale);
      const [a, b] = [root, branch].map(node => {
        const icon = node.querySelector(".toggle svg").getBoundingClientRect();
        const x = Math.round(((sign > 0 ? icon.left : icon.right) + dx - left) * scale) - (sign < 0 ? 1 : 0);
        return { x, y: center(icon) };
      });
      const end = center(leaf.getBoundingClientRect()), span = (b.x - a.x) * sign;
      test.assert(Math.abs(span - 16 * scale) < 1.1, name + " changed native indentation");
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const ink = (x, y) => {
        const i = 4 * (y * canvas.width + x);
        if (active) return pixels[i + 2] - pixels[i] > 70;
        return Math.abs(pixels[i] - pixels[4 * (y * canvas.width + 2)]) > 12;
      };
      const stem = a.x - sign * Math.round(4 * scale);
      const limit = span + Math.round(23 * scale);
      const queue = [-1, 0, 1].map(x => [x, a.y + Math.round(2 * scale)]);
      const seen = new Set();
      let reached = false;
      while (queue.length) {
        const [i, y] = queue.pop(), key = y * canvas.width + i;
        if (i < -2 || i > limit || y < a.y - 2 || y > end + 3 || seen.has(key) || !ink(stem + sign * i, y)) continue;
        seen.add(key);
        if (i === limit && Math.abs(y - end) <= 2 * scale) reached = true;
        queue.push([i - 1, y], [i + 1, y], [i, y - 1], [i, y + 1]);
      }
      test.assert(reached, name + " disconnected near the arrow " + JSON.stringify({ a, b, end, scale, visited: seen.size }));
      for (const { x, y } of [a, b]) {
        for (let i = 1; i <= Math.floor(2 * scale); i++) for (let j = -4; j <= 4; j++) {
          test.assert(!ink(x - sign * i, y + j), name + " painted in the arrow margin");
        }
      }
      for (const [x, y] of [[stem, b.y], [stem + sign * span, end]]) {
        for (let i = -1; i <= 1; i++) test.assert(!ink(x + i, y + Math.round(4 * scale)), name + " left a trailing rail");
      }
      checked.push({ name, span, visited: seen.size });
    }
    const css = (node, pseudo) => outer.getComputedStyle(node, pseudo);
    const toggle = async expanded => {
      const arrow = branch.querySelector(".toggle"), bounds = arrow.getBoundingClientRect();
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      const target = doc.elementFromPoint(x, y);
      test.assert(target?.closest(".toggle") === arrow, "Guide intercepted an outline arrow click");
      const onClick = event => {
        clicks.push({ element: event.target.localName, trusted: event.isTrusted, expanded });
      };
      // Options objects from the privileged scope lose their properties in
      // the reader realm. Explicitly detach instead of relying on once.
      arrow.addEventListener("click", onClick, true);
      try {
        if (typeof win.synthesizeMouseEvent === "function") {
          for (const type of ["mousemove", "mousedown", "mouseup"]) {
            win.synthesizeMouseEvent(type, x + dx, y + dy, {
              identifier: win.windowUtils.DEFAULT_MOUSE_POINTER_ID, button: 0, clickCount: 1,
              modifiers: 0, inputSource: win.MouseEvent.MOZ_SOURCE_MOUSE
            }, { isDOMEventSynthesized: true });
          }
        } else arrow.click();
        await test.wait(() => branch.classList.contains("expanded") === expanded && !!row("Main motivation") === expanded,
          "Native arrow did not toggle the correct branch", 5000);
      } finally { arrow.removeEventListener("click", onClick, true); }
      test.assert((css(branch, "::after").content !== "none") === expanded, "Wrong outgoing line after toggling");
    };
    try {
      for (const theme of ["light", "dark"]) {
        reader.setColorScheme(theme);
        test.assert(doc.documentElement.dataset.colorScheme === theme, "Missing reader theme " + theme);
        const name = theme === "light" ? "pdf-outline" : "pdf-outline-dark";
        hover(null); await capture(name + "-idle", false);
        hover(leaf); await capture(name, true);
      }
      tree.setAttribute("dir", "rtl");
      test.assert(parseFloat(css(branch, "::after").borderRightWidth) > 0, "RTL outline did not mirror");
      await capture("pdf-outline-rtl", true);
      tree.setAttribute("dir", "ltr"); reader.setColorScheme("light");
      tree.style.width = "139px";
      test.assert(branch.getBoundingClientRect().height > root.getBoundingClientRect().height, "Heading did not wrap");
      await capture("pdf-outline-wrap", true);
      tree.style.width = width;
      hover(row("Analysis workflow"));
      await capture("pdf-outline-sibling");
      const preceding = row("Study region");
      test.assert(css(preceding.parentElement, "::before").borderInlineStartColor === css(row("Analysis workflow"), "::before").borderBlockEndColor
        && css(preceding, "::before").borderBlockEndColor !== css(preceding.parentElement, "::before").borderInlineStartColor,
        "Hover highlighted a sibling branch or missed its through line");
      hover(null);
      await toggle(false); await capture("pdf-outline-collapsed"); await toggle(true);
      test.assert(clicks.length === 2 && (typeof win.synthesizeMouseEvent !== "function" || clicks.every(c => c.trusted)),
        "Unexpected outline arrow clicks " + JSON.stringify(clicks));
      const after = point(reader._primaryView);
      test.assert(activeTitle(host) === "Main motivation" && after.pageNumber === before.pageNumber && after.top === before.top,
        "Hover or arrow clicks changed the current heading or reading position");
      return { scale, checked, wrapped: true, sibling: true, clicks, pageNumber: after.pageNumber, top: after.top };
    } finally {
      hover(null); tree.style.width = width;
      if (dir === null) tree.removeAttribute("dir"); else tree.setAttribute("dir", dir);
      reader.setColorScheme(scheme);
    }
  }
  try {
    for (const name of ["autoProcessImports", "autoClassify"]) Zotero.Prefs.set(prefix + name, false, true);
    const onlyMain = await create("Outline MAIN-only fixture", ["Outline_main.pdf"], ["MAIN"]);
    const mainHost = await open(onlyMain.items[0]);
    await step("MAIN-only: same-page deep heading follows with expanded ancestors and guide lines", async () => {
      const position = await scroll(mainHost, 0, 400, "Main motivation");
      const outline = mainHost._internalReader._state.outline;
      test.assert(outline[0].expanded && outline[0].items[0].expanded, "Deep active heading ancestors stayed collapsed");
      const outer = mainHost._iframeWindow.wrappedJSObject;
      const title = outer.document.querySelector(".outline-view .item.active .title");
      const guides = [...outer.document.querySelectorAll(".outline-view .item")].filter(node =>
        parseFloat(outer.getComputedStyle(node, "::after").borderInlineStartWidth) > 0);
      result.styleDiagnostic = { fontWeight: outer.getComputedStyle(title).fontWeight,
        guides: guides.map(node => ({ border: outer.getComputedStyle(node, "::after").borderInlineStartWidth, title: node.textContent.trim() })),
        styles: [...outer.document.querySelectorAll("[data-suppl-outline-style]")].map(node => ({ href: node.href, sheet: !!node.sheet })) };
      await persist();
      test.assert(guides.length >= 2 && [...outer.document.querySelectorAll(".outline-view .title")]
        .every(node => outer.getComputedStyle(node).fontWeight === "400")
        && parseFloat(outer.getComputedStyle(title).outlineWidth) > 1, "Missing guides, regular titles or visible selection ring");
      return { ...position, expandedDepth: 2, guideLines: guides.length, screenshot: await screenshot(mainHost, "v026-outline-main") };
    });
    await step("continuous outline guides, hover paths, wrapped headings and native arrow clicks", () => checkGuides(mainHost));
    await step("native collapse remains stable for repeat stats and expands after a real scroll", async () => {
      const outer = mainHost._iframeWindow.wrappedJSObject;
      const title = [...outer.document.querySelectorAll(".outline-view .title")].find(node => node.textContent.trim() === "Main overview");
      title.closest(".item").querySelector(".toggle").click();
      await test.wait(() => !mainHost._internalReader._state.outline[0].expanded, "Native collapse did not run");
      for (let i = 0; i < 20; i++) mainHost._internalReader._primaryView._updateViewStats();
      await Zotero.Promise.delay(250);
      test.assert(!mainHost._internalReader._state.outline[0].expanded, "Repeat stats reopened a manual collapse");
      await scroll(mainHost, 0, 380, "Main motivation");
      test.assert(mainHost._internalReader._state.outline[0].expanded, "Real reading movement did not restore the path");
      return { repeats: 20, manualCollapsePreserved: true, movementRestored: true };
    });
    await step("keyboard follows one branch without reflow, then hands back to the pointer", () => checkKeyboard(mainHost));
    await step("native outline search keeps ancestor context, pauses follow and resumes when cleared", async () => {
      await search(mainHost, "Main overview");
      const outer = mainHost._iframeWindow.wrappedJSObject;
      await test.wait(() => outer.document.querySelectorAll(".outline-view .item").length === 1, "Search did not hide descendants");
      const only = outer.document.querySelector(".outline-view .item");
      test.assert(only.textContent.trim() === "Main overview" && !only.querySelector(".toggle svg")
        && outer.getComputedStyle(only, "::after").content === "none", "Search left an orphaned line or arrow");
      await search(mainHost, "SAMPLING");
      await test.wait(() => nodes(mainHost._internalReader._state.outline).some(node => node.title === "Sampling details" && node.matched), "Deep search match did not appear");
      const frozen = JSON.stringify(mainHost._internalReader._state.primaryViewStats.outlinePath);
      await scroll(mainHost, 3, 700);
      test.assert(JSON.stringify(mainHost._internalReader._state.primaryViewStats.outlinePath) === frozen, "Scrolling disrupted the search path");
      const methods = nodes(mainHost._internalReader._state.outline).find(node => node.title === "Main methods");
      test.assert(methods.childMatched && methods.expanded, "Search lost the matching ancestor");
      await search(mainHost, "");
      await test.wait(() => activeTitle(mainHost) === "Main results" && !nodes(mainHost._internalReader._state.outline).some(node => "expandedBak" in node), "Clearing search did not resume current-page follow");
      return { caseInsensitive: true, ancestorContext: true, followPaused: true, resumedTitle: activeTitle(mainHost) };
    });
    await step("unmanaged and standalone PDFs receive the same outline behavior", async () => {
      const unmanaged = await create("Unmanaged outline fixture", ["Outline_main.pdf"]);
      const standalone = await create(null, ["Outline_main.pdf"]);
      const titles = [];
      for (const item of [unmanaged.items[0], standalone.items[0]]) {
        test.assert(!Zotero.Suppl.metadata(item), "Unmanaged coverage was accidentally classified");
        const host = await open(item); titles.push(await scroll(host, 0, 570, "Main introduction"));
      }
      return { unmanaged: true, standalone: true, positions: titles };
    });
    const pair = await create("Continuous outline fixture", ["Outline_main.pdf", "Outline_supplement.pdf"], ["MAIN", "SUPPLEMENT"]);
    await step("continuous disabled: a managed MAIN with other PDFs retains native outline follow", async () => {
      Zotero.Prefs.set(prefix + "continuous", false, true);
      const host = await open(pair.items[0]);
      test.assert(!Zotero.Suppl.reader.sessions.has(host) && host._internalReader._state.outline[0].title === "Main overview", "Continuous-off reader did not retain the source outline");
      const position = await scroll(host, 1, 400, "Sampling details"); await bounded(host.close(), "Continuous-off reader close exceeded 15 seconds", 15000);
      await test.wait(() => !Zotero.Suppl.outlineReaders.has(host), "Closed source reader retained outline tracking", 10000);
      return { ...position, nativeSourceOutline: true };
    });
    Zotero.Prefs.set(prefix + "continuous", true, true);
    let continuousHost = await open(pair.items[0]);
    let session = Zotero.Suppl.reader.sessions.get(continuousHost);
    test.assert(session, "Multi-PDF continuous reader was not created"); await bounded(session.ready, "Continuous reader readiness exceeded 30 seconds");
    await step("continuous outline follows same-page children, source boundaries and named destinations", async () => {
      const roots = continuousHost._internalReader._state.outline;
      test.assert(roots.length === 2 && roots[0].title === "main" && roots[1].title === "supplement", "Continuous outline added more than one group level");
      const main = await scroll(continuousHost, 0, 400, "Main motivation");
      const table = await scroll(continuousHost, 4, 380, "Table one details");
      const named = await scroll(continuousHost, 5, 700, "Supplement validation");
      test.assert(roots[1].expanded, "Supplement ancestor did not expand at the source boundary");
      return { roots: Array.from(roots, node => node.title), main, table, named, pages: session.sequence.numPages };
    });
    await step("view reload rebuilds destination tracking and keeps the outline visible", async () => {
      const before = session.internal._primaryView;
      const reloaded = await bounded(continuousHost.reload(), "Continuous reload exceeded 60 seconds", 60000);
      if (reloaded?._internalReader) continuousHost = reloaded;
      session = Zotero.Suppl.reader.sessions.get(continuousHost) || session;
      if (!hosts.includes(continuousHost)) hosts.push(continuousHost);
      await bounded(session.ready, "Reloaded continuous reader readiness exceeded 30 seconds");
      await test.wait(() => session.internal._state.outline?.length === 2 && continuousHost._iframeWindow.wrappedJSObject.document.querySelector(".outline-view .item"), "Reload left the outline spinner visible", 30000);
      test.assert(session.internal._primaryView !== before, "Reload did not replace the PDF view");
      const position = await scroll(continuousHost, 4, 380, "Table one details");
      return { viewRecreated: true, outlineDisplayed: true, ...position, screenshot: await screenshot(continuousHost, "v026-outline-continuous") };
    });
    await step("split view follows the focused PDF pane and ignores background pane updates", async () => {
      win.Zotero_Tabs.select(mainHost.tabID);
      await test.wait(() => !mainHost._iframeWindow.wrappedJSObject.document.hidden, "MAIN-only tab did not become active", 10000);
      const internal = mainHost._internalReader;
      internal.toggleHorizontalSplit(true);
      await test.wait(() => internal._secondaryView?._iframeWindow?.PDFViewerApplication?.pdfDocument, "Native secondary PDF did not initialize", 30000);
      await bounded(internal._secondaryView.initializedPromise, "Native secondary view state did not finish initializing");
      internal.focusView(false);
      const secondary = await scroll(mainHost, 1, 400, "Sampling details", internal._secondaryView);
      internal._primaryView._updateViewStats();
      await Zotero.Promise.delay(250);
      test.assert(activeTitle(mainHost) === "Sampling details", "Background primary stats stole the focused outline");
      internal.focusView(true); internal._primaryView._updateViewStats();
      await test.wait(() => activeTitle(mainHost) === "Main results", "Primary focus did not restore its outline path");
      internal.disableSplitView(); return { secondary, backgroundIgnored: true, primaryRestored: true };
    });
    await step("guide lines use logical direction and stay visible in dark colors", async () => {
      await scroll(mainHost, 0, 400, "Main motivation");
      const outer = mainHost._iframeWindow.wrappedJSObject, html = outer.document.documentElement;
      const tree = outer.document.querySelector(".outline-view");
      const before = tree.getAttribute("dir"), scheme = mainHost._internalReader._state.colorScheme;
      try {
        tree.setAttribute("dir", "rtl"); mainHost._internalReader.setColorScheme("dark");
        const guide = outer.document.querySelector(".outline-view .item.expanded");
        test.assert(parseFloat(outer.getComputedStyle(guide, "::after").borderRightWidth) > 0, "RTL guide did not move to the logical start edge");
        test.assert(html.dataset.colorScheme === "dark", "Native dark theme did not apply");
        return { logicalBorder: true, colorScheme: html.dataset.colorScheme, screenshot: await screenshot(mainHost, "v026-outline-rtl-dark") };
      } finally { if (before === null) tree.removeAttribute("dir"); else tree.setAttribute("dir", before); mainHost._internalReader.setColorScheme(scheme); }
    });
    await bounded(continuousHost.close(), "Continuous reader close exceeded 15 seconds", 15000);
    await test.wait(() => !Zotero.Suppl.outlineReaders.has(continuousHost), "Closed continuous reader retained outline tracking", 10000);
    await step("real disable removes the enhancer and re-enable installs on an existing MAIN-only reader", async () => {
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      const addon = await AddonManager.getAddonByID(app.id);
      const outer = mainHost._iframeWindow.wrappedJSObject, oldApp = Zotero.Suppl;
      const tree = win.ZoteroPane.libraryView?.getElement("zotero-collections-tree") || win.document.getElementById("zotero-collections-tree");
      test.assert(tree.hasAttribute("data-suppl-collection-tree"), "Classification tree not attached before disable");
      test.assert(outer.document.querySelector("[data-suppl-outline-style]"), "Enhancer stylesheet was missing before disable");
      await addon.disable();
      await test.wait(() => !Zotero.Suppl && oldApp.outlineReaders.size === 0 && !outer.document.querySelector("[data-suppl-outline-style]"),
        "Disable did not restore outline ownership", 60000);
      test.assert(!tree.hasAttribute("data-suppl-collection-tree") && !win.document.querySelector("[data-suppl-collection-tree-style]"),
        "Disable retained collection guides");
      await addon.enable();
      await test.wait(() => Zotero.Suppl?.ready && Zotero.Suppl.outlineReaders.get(mainHost)?.restore, "Re-enable did not attach to the existing PDF", 60000);
      test.assert(tree.hasAttribute("data-suppl-collection-tree") && win.document.querySelectorAll("[data-suppl-collection-tree-style]").length === 1,
        "Re-enable did not restore one copy of collection guides");
      await scroll(mainHost, 0, 570, "Main introduction");
      return { disabledRemovedStyle: true, disabledReleasedReaders: true, existingReaderReinstalled: true };
    });
    await step("all source files, attachment metadata and annotations remain unchanged", async () => {
      for (const saved of snapshots) {
        const item = await Zotero.Items.getAsync(saved.id);
        await item.reload(["tags", "itemData", "childItems"], true);
        test.assert(await Zotero.Suppl.files.hash(saved.path) === saved.sha256, "Outline changed a PDF source");
        test.assert(item.getField("title") === saved.title && JSON.stringify(item.getTags()) === saved.tags, "Outline changed attachment metadata");
        test.assert(JSON.stringify(item.getAnnotations().map(annotation => annotation.toJSON())) === saved.annotations, "Outline changed annotations");
      }
      return { sources: snapshots.length, hashesPreserved: true, metadataPreserved: true, annotationsPreserved: true };
    });
    result.status = "passed";
  } catch (error) { result.status = "failed"; result.error = { message: error.message, stack: error.stack }; }
  finally {
    for (const host of hosts) {
      let timer;
      try {
        if (host._isTabClosed || host._isUninitialized) continue;
        await Promise.race([host.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Owned outline reader close exceeded 15 seconds")), 15000); })]);
      }
      catch (error) { result.status = "failed"; (result.cleanupErrors ||= []).push(error.message); }
      finally { clearTimeout(timer); }
    }
    for (const [name, value] of preferences) {
      if (value === undefined) Zotero.Prefs.clear(prefix + name, true); else Zotero.Prefs.set(prefix + name, value, true);
    }
    if (lastSidebarTab === undefined) Zotero.Prefs.clear("reader.lastSidebarTab"); else Zotero.Prefs.set("reader.lastSidebarTab", lastSidebarTab);
    result.finishedAt = new Date().toISOString(); await persist();
  }
  return result;
})();
