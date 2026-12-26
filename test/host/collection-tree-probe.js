globalThis.HOST_RESULT = (async () => {
  const { assert, wait, config } = test;
  assert(test.report.status === "initial-native-passed" && Zotero.DataDirectory.dir === config.data
    && Services.dirsvc.get("ProfD", Components.interfaces.nsIFile).path === config.profile, "Wrong isolated library");
  const tabs = win.Zotero_Tabs, pane = win.ZoteroPane, initial = tabs.selectedID;
  const other = tabs.addLibraryTab?.();
  const view = other ? await pane.waitForLibraryView(other) : pane;
  const container = other ? view.getElement("zotero-collections-tree") : win.document.getElementById("zotero-collections-tree");
  const tree = view.collectionsView;
  const index = id => tree.getRowIndexByID("C" + id);
  const list = tree.tree._jsWindow;
  const row = i => list.getElementByIndex(i);
  const thread = i => row(i)?.getAttribute("data-suppl-tree-thread");
  const settle = async () => {
    let ready = false;
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => { ready = true; }));
    await wait(() => ready, "Zotero did not refresh the tree window (visibility " +
      win.document.visibilityState + ", state " + win.windowState + ")", 15000);
  };
  const create = async (name, parentID) => {
    const collection = new Zotero.Collection();
    collection.libraryID = Zotero.Libraries.userLibraryID;
    collection.name = name;
    if (parentID) collection.parentID = parentID;
    await collection.save({ skipSelect: true });
    return collection.id;
  };
  const result = { version: app.version, host: Zotero.version };
  try {
    // The preceding cross-window test closes the foreground window.
    if (win.windowState === win.STATE_MINIMIZED) win.restore();
    win.focus();
    tabs.select(other || "zotero-pane");
    await wait(() => container.hasAttribute("data-suppl-collection-tree") && list.getWindowHeight() > 0,
      "Collection pane not decorated", 6000);
    const count = Math.ceil(list.getWindowHeight() / list.itemHeight) + 30;
    let root, branch, leaf, sibling;
    await Zotero.DB.executeTransaction(async () => {
      root = await create("Guide A");
      branch = await create("Branch", root);
      await create("A previous leaf", branch);
      leaf = await create("B deep target", branch);
      sibling = await create("C deep sibling", branch);
      for (let i = 0; i < count; i++) await create("Row " + String(i).padStart(3, "0"), branch);
      await create("Guide B");
    });
    await tree.expandToCollection(leaf);
    await wait(() => index(sibling) > 0 && tree.rowCount > count, "Nested collection fixtures missing", 6000);
    const r = index(root), b = index(branch), l = index(leaf), s = index(sibling);
    assert(l === b + 2 && s === l + 1 && r === b - 1, "Unexpected tree order");
    const jump = async i => { list.scrollToRow(i, true); await settle(); };
    await jump(10);
    await jump(0);
    const domOrder = [...container.querySelectorAll('.row[role="treeitem"]')].map(node => Number(node.id.split("-").pop()));
    result.unsorted = domOrder.some((id, i) => i && id < domOrder[i - 1]);
    assert(result.unsorted, "Scroll did not reproduce out-of-order virtual rows");
    assert(domOrder.length < tree.rowCount, "Virtualization disabled");
    const label = i => win.getComputedStyle(row(i).querySelector(".cell-text"));
    assert(label(r).fontWeight === "700" && label(b).fontWeight === "400" && label(l).fontStyle === "italic",
      "Collection font levels did not apply");
    const hover = (type = "mouseover", dx = 0) => {
      // The new-profile notice can move the whole pane between snapshots.
      const box = row(l).getBoundingClientRect();
      const clientX = box.left + box.width / 2 + dx, clientY = box.top + box.height / 2;
      row(l).dispatchEvent(new win.MouseEvent(type, { bubbles: true, clientX, clientY }));
      return { clientX, clientY };
    };
    const { clientX, clientY } = hover();
    await settle();
    assert(thread(l) === "end", "Mouseover did not highlight deep target: " + JSON.stringify({
      clientX, clientY, expected: row(l).id, actual: win.document.elementFromPoint(clientX, clientY)?.closest(".row")?.id,
      hit: win.document.elementFromPoint(clientX, clientY)?.outerHTML?.slice(0, 130),
      hidden: win.document.hidden, visibility: win.document.visibilityState, state: win.windowState, domOrder,
      threads: [...container.querySelectorAll("[data-suppl-tree-thread]")].map(node => node.id)
    }));
    assert(thread(r) === "start" && thread(b) === "bend" && thread(l - 1) === "2" && !thread(s),
      "Path should contain only ancestors, intervening rows and target");
    const style = win.getComputedStyle(row(l));
    result.layers = style.backgroundSize;
    result.positions = style.backgroundPosition;
    assert(style.backgroundImage.includes("linear-gradient") && style.backgroundSize.startsWith("2px 50%, 18px 2px")
      && style.backgroundPosition.includes("32px"), "Path did not paint at the level-4 indent: " + JSON.stringify(result));
    const w = Components.utils.waiveXrays(win), context = w.docShell.browsingContext;
    const arrow = i => row(i).querySelector(".twisty");
    result.checkedPaths = [];
    const snapshot = async (name, active = null) => {
      await settle();
      const rect = container.getBoundingClientRect();
      const left = Math.floor(rect.left), top = Math.floor(rect.top);
      const canvas = w.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = Math.ceil(rect.width); canvas.height = Math.ceil(rect.height);
      const bitmap = await context.currentWindowGlobal.drawSnapshot(
        new w.DOMRect(left, top, canvas.width, canvas.height), 1, "#ffffff");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0); bitmap.close();
      await IOUtils.write(PathUtils.join(config.artifacts, name + ".png"),
        Uint8Array.from(w.atob(canvas.toDataURL().split(",")[1]), char => char.charCodeAt(0)));
      if (active === null || win.matchMedia("(forced-colors: active)").matches) return;

      // Sample the actual painted path, including both sides of the bend.
      // The coordinates come from native click targets, not the plugin's CSS.
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const direction = win.getComputedStyle(row(b)).direction === "rtl" ? -1 : 1;
      const edge = i => {
        const box = arrow(i).getBoundingClientRect();
        return Math.round((direction === 1 ? box.left : box.right - 1) - left);
      };
      const center = i => {
        const box = row(i).getBoundingClientRect();
        return Math.round((box.top + box.bottom) / 2 - top);
      };
      const x1 = edge(r), x2 = edge(b), y1 = center(r), y2 = center(b), y3 = center(l);
      const ink = (x, y) => {
        const offset = 4 * (canvas.width * y + x);
        if (active) return pixels[offset + 2] - pixels[offset] > 75;
        // The idle guide blends with the row background in dark mode.
        const background = 4 * (canvas.width * y + x1 - 14 * direction);
        return Math.abs(pixels[offset] - pixels[background]) > 12;
      };
      assert((x2 - x1) * direction === 16, name + " changed native arrow spacing");
      // Chrome can place a row on fractional CSS coordinates. Locate the
      // painted centers within one pixel, then require an unbroken path.
      const atCenter = (x, y) => [y - 1, y, y + 1].find(v => ink(x, v));
      const start = atCenter(x1, y1), joint = atCenter(x1 + 6 * direction, y2), end = atCenter(x2 + 6 * direction, y3);
      assert([start, joint, end].every(Number.isInteger), name + " missed a native row center");
      for (let y = start; y <= end; y++) {
        assert(ink(y < joint ? x1 : x2, y), name + " broke the vertical path at " + y);
      }
      const width = active ? 2 : 1;
      for (let i = 0; i < 16 + width; i++) {
        assert(ink(x1 + i * direction, joint), name + " broke the horizontal path at " + i);
      }
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        for (let dx = width; dx < (active ? 14 : 4); dx++) for (let dy = -5; dy <= 5; dy++) {
          assert(!ink(x + direction * dx, y + dy), name + " drew over the arrow or its margin");
        }
      }
      result.checkedPaths.push(name);
    };
    const table = container.querySelector(".virtualized-table");
    const scheme = context.prefersColorSchemeOverride, dir = table.getAttribute("dir");
    try {
      for (const theme of ["light", "dark"]) {
        context.prefersColorSchemeOverride = theme;
        await wait(() => win.matchMedia("(prefers-color-scheme: " + theme + ")").matches, "Missing " + theme + " theme");
        const name = theme === "light" ? "collection-tree" : "collection-tree-dark";
        await snapshot(name, true);
        container.dispatchEvent(new win.MouseEvent("mouseleave"));
        await snapshot(name + "-idle", false);
        hover();
      }
      table.setAttribute("dir", "rtl");
      await settle(); hover();
      assert(win.getComputedStyle(row(b)).direction === "rtl", "Tree did not mirror");
      await snapshot("collection-tree-rtl", true);
    } finally {
      if (dir == null) table.removeAttribute("dir"); else table.setAttribute("dir", dir);
      context.prefersColorSchemeOverride = scheme;
    }
    await settle(); hover();
    await jump(1);
    await wait(() => thread(s) === "end" && thread(l) === "2", "Stationary pointer failed to follow the scroll", 4000);
    await jump(12);
    await wait(() => thread(l + 12) === "end" && thread(l + 11) === "2", "Offscreen ancestors lost the path", 4000);
    await jump(0);
    await wait(() => thread(l) === "end" && !thread(s), "Scrolling back left a stale highlight", 4000);
    await tree.selectWait(l);
    table.focus();
    const sendKey = (key, repeat = false) => table.dispatchEvent(
      new win.KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, repeat }));
    const press = async (key, expected) => {
      assert(win.document.activeElement === table, "Native library tree lost focus before " + key + " to "
        + win.document.activeElement?.outerHTML.slice(0, 165) + ", target thread " + thread(tree.selection.focused));
      sendKey(key);
      await wait(() => tree.selection.focused === expected && thread(expected) === "end",
        "Keyboard did not follow the native collection focus on " + key, 4000);
      await settle();
      assert(thread(r) === "start" && thread(b) === "bend" && thread(l - 1) === "2"
        && thread(l) === (expected === l ? "end" : "2") && thread(s) === (expected === s ? "end" : null),
        "Wrong branch after " + key);
    };
    await press("ArrowDown", s);
    hover(); await settle();
    assert(thread(s) === "end", "Stationary pointer took over during keyboard navigation");
    await snapshot("collection-tree-keyboard");
    await press("ArrowUp", l);
    await press("ArrowDown", s);
    const { clientX: moveX, clientY: moveY } = hover("mousemove", 2);
    await settle();
    assert(thread(l) === "end" && !thread(s) && tree.selection.focused === s,
      "Pointer did not resume independently of focus " + JSON.stringify({ focused: tree.selection.focused, s, l,
        hit: win.document.elementFromPoint(moveX, moveY)?.closest(".row")?.id,
        end: container.querySelector('[data-suppl-tree-thread="end"]')?.id }));
    await press("ArrowUp", l);
    const distance = Math.ceil(list.getWindowHeight() / list.itemHeight) + 6;
    // VirtualizedTable coalesces repeated events to one selection per frame.
    const repeat = async (key, delta) => {
      for (let i = 0; i < distance; i++) {
        const expected = tree.selection.focused + delta;
        sendKey(key, true);
        await new Promise(resolve => win.requestAnimationFrame(resolve));
        assert(tree.selection.focused === expected && thread(expected) === "end",
          "Thread lag on " + key + " expected " + expected + " focus " + tree.selection.focused
          + " end " + container.querySelector('[data-suppl-tree-thread="end"]')?.id);
      }
    };
    await repeat("ArrowDown", 1);
    await wait(() => tree.selection.focused === l + distance && thread(l + distance) === "end",
      "Key repeats lost the path when scrolling beyond the virtual window", 4000);
    await settle();
    assert(!row(b) && thread(l + distance - 1) === "2" && thread(l + distance) === "end",
      "Offscreen branch did not carry the keyboard path to the new row");
    await repeat("ArrowUp", -1);
    await wait(() => tree.selection.focused === l && thread(l) === "end", "Reverse keyboard scroll lost focus", 4000);
    await jump(0);
    assert(thread(r) === "start" && thread(b) === "bend" && thread(l) === "end" && !thread(s),
      "Recycled rows retained an old keyboard path");
    container.dispatchEvent(new win.MouseEvent("mouseleave"));
    await settle();
    assert(thread(l) === "end", "A pointer exit cleared the keyboard path");
    const items = (other ? view.getElement("zotero-items-tree") : win.document.getElementById("zotero-items-tree"))
      .querySelector(".virtualized-table");
    items.focus(); await settle();
    assert(win.document.activeElement === items && !container.querySelector("[data-suppl-tree-thread]"),
      "Moving focus to items left a keyboard path, active " + win.document.activeElement?.id
        + ", end " + container.querySelector('[data-suppl-tree-thread="end"]')?.id);
    result.keyboard = { down: true, up: true, repeats: 2 * distance, parkedPointer: true, resumed: true, blur: true };
    hover(); await settle();
    container.dispatchEvent(new win.MouseEvent("mouseleave"));
    await settle();
    assert(!container.querySelector("[data-suppl-tree-thread]"), "Mouseleave left a highlighted row");
    const clickArrow = async open => {
      const bounds = arrow(b).getBoundingClientRect();
      const clientX = bounds.x + bounds.width / 2, clientY = bounds.y + bounds.height / 2;
      const target = win.document.elementFromPoint(clientX, clientY);
      assert(target?.closest(".twisty") === arrow(b), "Guide blocked the native arrow");
      for (const type of ["mousedown", "mouseup"]) {
        target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY }));
      }
      await wait(() => tree.isContainerOpen(b) === open, "Native arrow did not toggle");
      await settle();
      await wait(() => arrow(b)?.classList.contains("open") === open && !arrow(b).getAnimations().length,
        "Native arrow did not finish rotating");
    };
    await clickArrow(false);
    assert(index(leaf) === false && row(b).getAttribute("data-suppl-tree-line") === "last", "Collapse left a full branch");
    await snapshot("collection-tree-collapsed");
    await clickArrow(true);
    assert(row(b).getAttribute("data-suppl-tree-line") === "branch", "Reopened branch did not reconnect");
    result.arrowClicks = 2;
    await tree.setFilter("deep target");
    await settle();
    const filtered = row(index(leaf));
    assert(filtered?.getAttribute("data-suppl-tree-line") === "last", "Filtered last child did not terminate");
    await tree.setFilter("");
    result.rows = tree.rowCount;
    result.rendered = domOrder.length;
    result.scrolled = result.filtered = result.collapsed = true;
    if (other) {
      const first = pane.libraryViews.find(candidate => candidate !== view).getElement("zotero-collections-tree");
      tabs.close(other);
      await wait(() => !container.hasAttribute("data-suppl-collection-tree"), "Unloaded tree still decorated", 4000);
      assert(first.hasAttribute("data-suppl-collection-tree") && win.document.querySelectorAll("[data-suppl-collection-tree-style]").length === 1,
        "Closing a tab broke the remaining library");
      result.unloaded = true;
    }
    return result;
  } finally {
    if (other && pane.getLibraryView(other)) tabs.close(other);
    tabs.select(initial);
  }
})();
