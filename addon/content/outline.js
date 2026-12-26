(function (root) {
  "use strict";

  const installs = new WeakMap();
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

  function positionOf(position) {
    if (!position || !Number.isInteger(position.pageIndex) || position.pageIndex < 0) return null;
    let y = Number.isFinite(position.y) ? position.y : undefined;
    if (y === undefined && Array.isArray(position.rects)) {
      const ys = position.rects.flatMap(rect => Array.isArray(rect) ? [rect[1], rect[3]].filter(Number.isFinite) : []);
      if (ys.length) y = Math.max(...ys);
    }
    return { pageIndex: position.pageIndex, y };
  }

  function destinationKey(dest) {
    if (typeof dest === "string") return "name:" + dest;
    try { return "array:" + JSON.stringify(dest); } catch (_) { return dest; }
  }

  function destinationPosition(dest) {
    if (!Array.isArray(dest) || !Number.isInteger(dest[0]) || dest[0] < 0) return null;
    const kind = dest[1]?.name;
    const y = kind === "XYZ" ? dest[3] : ["FitH", "FitBH"].includes(kind) ? dest[2] : kind === "FitR" ? dest[5] : undefined;
    return { pageIndex: dest[0], y: Number.isFinite(y) ? y : undefined };
  }

  function deeper(left, right) {
    return !left || right.path.length > left.path.length || (right.path.length === left.path.length && right.order > left.order) ? right : left;
  }

  function sortIndex(index) {
    index.pages = new Map();
    for (const entry of index.entries) {
      if (!entry.position) continue;
      const { pageIndex, y } = entry.position;
      if (!index.pages.has(pageIndex)) index.pages.set(pageIndex, { deepest: null, unknown: null, anchors: new Map() });
      const page = index.pages.get(pageIndex);
      page.deepest = deeper(page.deepest, entry);
      if (y === undefined) page.unknown = deeper(page.unknown, entry);
      else {
        // A later heading above the preceding one in a disjoint right column
        // starts a new reading flow. Sorting both columns by Y reverses sections.
        const rect = entry.item.location?.position?.rects?.[0], prev = page.lastRect;
        if (!page.right && prev && rect && y > page.lastY && rect[0] >= prev[2] && rect[0] - prev[0] > 72
          && prev[2] > prev[0] && rect[2] > rect[0]) {
          page.right = new Map();
          page.leftBottom = page.lastY;
          page.rightPaths = new Set();
        }
        const anchors = page.right || page.anchors;
        anchors.set(y, deeper(anchors.get(y), entry));
        // A later heading below both columns is reachable by ordinary vertical scrolling.
        if (page.right && y < page.leftBottom) page.anchors.set(y, deeper(page.anchors.get(y), entry));
        page.rightPaths?.add(entry.path.join("."));
        page.lastRect = rect; page.lastY = y;
      }
    }
    for (const page of index.pages.values()) {
      page.anchors = [...page.anchors].sort((a, b) => b[0] - a[0]);
      if (page.right) page.right = [...page.right].sort((a, b) => b[0] - a[0]);
      page.last = (page.right || page.anchors).at(-1)?.[1] || page.unknown;
    }
    index.pageNumbers = [...index.pages.keys()].sort((a, b) => a - b);
    return index;
  }

  function buildIndex(outline) {
    const index = { outline, entries: [], roots: Array.isArray(outline) ? [...outline] : [], textTargets: new WeakMap() };
    const ancestors = new Set();
    function visit(items, path, parentDepth) {
      if (!Array.isArray(items)) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || typeof item !== "object" || ancestors.has(item)) continue;
        const sourcePosition = positionOf(item.location?.position);
        const dest = item.location?.dest;
        const fromDestination = destinationPosition(dest);
        // CompositeDocument.getOutline2 attaches zero rects as a page-index placeholder.
        const rects = item.location?.position?.rects;
        const placeholder = dest !== undefined && Array.isArray(rects) && rects.length
          && rects.every(rect => Array.isArray(rect) && rect.length === 4 && rect.every(value => value === 0));
        const knownPage = fromDestination || sourcePosition;
        const directPosition = fromDestination?.y !== undefined ? fromDestination
          : placeholder && knownPage ? { pageIndex: knownPage.pageIndex, y: undefined } : sourcePosition || fromDestination;
        const grouped = item.supplGroup === true, depth = parentDepth + (grouped ? 0 : 1);
        index.entries.push({ item, path: [...path, i], depth, grouped, order: index.entries.length, siblings: items, children: item.items,
          childCount: Array.isArray(item.items) ? item.items.length : 0, sourcePosition,
          href: item.location?.href, dest, destKey: dest === undefined ? undefined : destinationKey(dest), position: directPosition });
        ancestors.add(item); visit(item.items, [...path, i], depth); ancestors.delete(item);
      }
    }
    visit(outline, [], 0);
    return sortIndex(index);
  }

  function sameOutline(index, outline) {
    if (!Array.isArray(outline) || outline.length !== index.roots.length || outline.some((item, i) => item !== index.roots[i])) return false;
    for (const entry of index.entries) {
      const item = entry.item, position = positionOf(item.location?.position);
      if (entry.siblings[entry.path.at(-1)] !== item || item.items !== entry.children || (Array.isArray(item.items) ? item.items.length : 0) !== entry.childCount
        || (item.supplGroup === true) !== entry.grouped || position?.pageIndex !== entry.sourcePosition?.pageIndex || position?.y !== entry.sourcePosition?.y
        || item.location?.href !== entry.href || (item.location?.dest === undefined ? undefined : destinationKey(item.location.dest)) !== entry.destKey) return false;
    }
    return true;
  }

  function findPath(index, position, previous) {
    if (!position || !Number.isInteger(position.pageIndex) || position.pageIndex < 0) return null;
    const pages = index.pageNumbers;
    let low = 0, high = pages.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (pages[middle] <= position.pageIndex) low = middle + 1; else high = middle;
    }
    let pageNumber = low - 1;
    if (pageNumber < 0) return null;
    const page = index.pages.get(pages[pageNumber]);
    if (pages[pageNumber] !== position.pageIndex) return page.last?.path || null;
    if (!Number.isFinite(position.y)) return page.deepest?.path || null;
    // PDF.js reports the viewport top in whole points. Only bridge a fractional
    // gap inside one point, never advance past an exact integer boundary.
    const passed = Number.isInteger(position.y) ? y => Math.ceil(y) >= position.y : y => y >= position.y;
    const anchors = page.right && passed(page.right[0][0]) && page.rightPaths.has(previous?.join("."))
      ? page.right : page.anchors;
    low = 0; high = anchors.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (passed(anchors[middle][0])) low = middle + 1; else high = middle;
    }
    if (low) return anchors[low - 1][1].path;
    if (page.unknown) return page.unknown.path;
    if (--pageNumber < 0) return page.anchors[0]?.[1].path || null;
    return index.pages.get(pages[pageNumber]).last?.path || null;
  }

  function currentPosition(stats = {}, viewState = {}, view) {
    stats ||= {}; viewState ||= {};
    const pageIndex = Number.isInteger(stats.pageIndex) ? stats.pageIndex
      : Number.isInteger(stats.position?.pageIndex) ? stats.position.pageIndex : viewState.pageIndex;
    if (!Number.isInteger(pageIndex) || pageIndex < 0) return null;
    const explicit = positionOf(stats.position);
    if (explicit?.pageIndex === pageIndex) return explicit;
    if (Number.isFinite(stats.top)) return { pageIndex, y: stats.top };
    const viewer = view?._iframeWindow?.PDFViewerApplication?.pdfViewer;
    const location = viewer?._location;
    // In vertical scrolling, currentPageNumber can already refer to the next
    // (most visible) page. Always take page and top from the same live sample.
    if (Number.isInteger(location?.pageNumber) && location.pageNumber > 0 && Number.isFinite(location.top)
      && (location.pageNumber === pageIndex + 1 || (viewer.scrollMode === 0 && !viewer.spreadMode))) {
      return { pageIndex: location.pageNumber - 1, y: location.top };
    }
    return { pageIndex, y: viewState.pageIndex === pageIndex && Number.isFinite(viewState.top) ? viewState.top : undefined };
  }

  function itemsForPath(outline, path) {
    if (!Array.isArray(path) || !path.length) return null;
    const result = [];
    let items = outline;
    for (const part of path) {
      if (!Number.isInteger(part) || !Array.isArray(items) || !items[part]) return null;
      result.push(items[part]); items = items[part].items;
    }
    return result;
  }

  function expandToDepth(index, depth) {
    let changed = false;
    for (const entry of index.entries) {
      if (!entry.childCount) continue;
      const expanded = entry.depth < depth;
      if (entry.item.expanded !== expanded) { entry.item.expanded = expanded; changed = true; }
    }
    return changed;
  }

  function fullyExpanded(index) {
    return index.entries.every(entry => !entry.childCount || entry.item.expanded === true);
  }

  function restoreTextLocations(items, catalog, pages) {
    if (!Array.isArray(items) || !Array.isArray(catalog) || items.length !== catalog.length) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i], source = catalog[i];
      if (!item || !source || item.title !== source.title) continue;
      if (source.supplGroup === true) item.supplGroup = true;
      const position = source.target?.position, rect = position?.rect;
      // Native SDT conversion omits bookmarks that lack a content ref.
      if (!item.location?.href && !item.location?.position && Number.isInteger(position?.pageIndex)
        && position.pageIndex >= 0 && position.pageIndex < pages && Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite)) {
        item.location = { ...item.location, position: { pageIndex: position.pageIndex, rects: [[...rect]] } };
      }
      restoreTextLocations(item.items, source.children, pages);
    }
  }

  function textPath(index, view, active) {
    const document = view?._iframeDocument;
    if (!view?._structure || !document || view._destroyed) return null;
    let targets = index.textTargets.get(document);
    if (!targets) {
      targets = new Map();
      let blocks;
      for (const entry of index.entries) {
        let element = typeof entry.href === "string" && entry.href.startsWith("#sdt-") ? document.getElementById(entry.href.slice(1)) : null;
        if (!element && entry.sourcePosition && typeof view.toDisplayedRange === "function") element = view.toDisplayedRange(entry.item.location.position);
        if (element) { targets.set(entry, { element, ratio: 0 }); continue; }
        if (!entry.position || !Number.isFinite(entry.position.y)) continue;
        if (!blocks) {
          blocks = new Map();
          for (const node of document.querySelectorAll("#sdt-content > [data-ref-path]")) {
            let content = { content: view._structure.content };
            for (const part of node.dataset.refPath.split(".")) content = content?.content?.[Number(part)];
            for (const rect of content?.anchor?.pageRects || []) {
              if (rect.length < 5 || !rect.every(Number.isFinite)) continue;
              if (!blocks.has(rect[0])) blocks.set(rect[0], []);
              blocks.get(rect[0]).push({ element: node, rect });
            }
          }
        }
        const point = entry.item.location?.position?.rects?.[0];
        const x = point ? (point[0] + point[2]) / 2 : undefined, y = entry.position.y;
        let closest, distance = Infinity;
        for (const candidate of blocks.get(entry.position.pageIndex) || []) {
          const [, x1, y1, x2, y2] = candidate.rect;
          const dx = Number.isFinite(x) ? Math.max(x1 - x, 0, x - x2) : 0, dy = Math.max(y1 - y, 0, y - y2);
          if (dx * dx + dy * dy < distance) { closest = candidate; distance = dx * dx + dy * dy; }
        }
        if (closest) {
          const [, , bottom, , top] = closest.rect;
          // shortcut: unmapped bookmarks use block-height proportions; use crop geometry for finer multipage or rotated-block offsets.
          targets.set(entry, { element: closest.element, ratio: top > bottom ? Math.max(0, Math.min(1, (top - y) / (top - bottom))) : 0 });
        }
      }
      index.textTargets.set(document, targets);
    }
    const window = view._iframeWindow, scrollY = window.scrollY || 0;
    const height = document.scrollingElement?.scrollHeight ?? document.body?.scrollHeight;
    const atEnd = scrollY > 0 && height > window.innerHeight + 2 && scrollY + window.innerHeight >= height - 2;
    let before, after, beforeTop = -Infinity, afterTop = Infinity;
    for (const [entry, target] of targets) {
      const rect = target.element.getBoundingClientRect(), top = rect.top + rect.height * target.ratio;
      if (!Number.isFinite(top)) continue;
      if (active && !entry.href && entry.item.location?.position) entry.item.location.scrollCoords = [0, scrollY + top];
      if ((top <= 2 || atEnd) && (top > beforeTop || top === beforeTop && deeper(before, entry) === entry)) { before = entry; beforeTop = top; }
      if (top < afterTop || top === afterTop && deeper(after, entry) === entry) { after = entry; afterTop = top; }
    }
    return { path: (before || after)?.path || null, signature: "text:" + scrollY };
  }

  function install(reader, styleText, options = {}) {
    if (!reader || reader._type !== "pdf" || typeof reader._updateState !== "function") return () => {};
    if (installs.has(reader)) return installs.get(reader);
    const descriptor = Object.getOwnPropertyDescriptor(reader, "_updateState"), original = reader._updateState;
    let active = true, generation = 0, index, baseView, pdfDocument, textDocument, resolvingGeneration = -1;
    let resumePending = false, activeKey, appliedDepth, button, observer, textOutline;
    const tracks = new Map();
    const titles = root.SupplOutlineTitles?.create(reader, () => {
      if (active && !root.closed && !reader._state?.outlineQuery && !resumePending) {
        reader._updateState({ outline: reader._state.outline });
      }
    });
    let selectionEvent, navigation, keyboardTree;
    function clearKeyboardPath() {
      if (!keyboardTree) return;
      keyboardTree.removeAttribute("data-suppl-outline-keyboard");
      keyboardTree.removeEventListener("pointermove", clearKeyboardPath, true);
      keyboardTree.removeEventListener("focusout", clearKeyboardPath, true);
      keyboardTree = null;
    }
    function captureSelection(event) {
      const pointer = event.type === "pointerdown";
      const selecting = (pointer || event.key === "ArrowUp" || event.key === "ArrowDown")
        && event.target?.closest?.(pointer ? "#outlineView .title" : "#outlineView");
      // React owns .active. Let CSS follow it, even if a stationary pointer
      // hovers a different branch while the sidebar scrolls.
      if (pointer) clearKeyboardPath();
      else if (selecting && selecting !== keyboardTree) {
        clearKeyboardPath();
        keyboardTree = selecting;
        keyboardTree.setAttribute("data-suppl-outline-keyboard", "1");
        keyboardTree.addEventListener("pointermove", clearKeyboardPath, true);
        keyboardTree.addEventListener("focusout", clearKeyboardPath, true);
      }
      selectionEvent = selecting ? event : null;
      if (!selecting && navigation && !event.target?.closest?.("#outlineView")) navigation.interrupted = true;
    }
    function releaseNavigation() {
      try { navigation?.detach(); } catch (_) { /* The PDF iframe may have been destroyed on reload. */ }
      navigation = null;
    }
    function selectEntry(entry, view) {
      releaseNavigation();
      const win = view?._iframeWindow;
      const container = win?.PDFViewerApplication?.pdfViewer?.container || view?._iframeDocument?.scrollingElement;
      const events = ["wheel", "pointerdown", "keydown"];
      const interrupt = () => { lock.interrupted = true; };
      const settled = () => { lock.end = [container.scrollTop, container.scrollLeft]; };
      const lock = navigation = {
        entry, view, until: Date.now() + 1500,
        detach() {
          for (const type of events) win?.removeEventListener?.(type, interrupt, true);
          container?.removeEventListener?.("scrollend", settled);
        },
        holds(signature) {
          if (this.end && (this.end[0] !== container.scrollTop || this.end[1] !== container.scrollLeft)) return false;
          if ((this.interrupted || Date.now() > this.until) && this.signature !== signature) return false;
          this.signature = signature;
          return true;
        }
      };
      for (const type of events) win?.addEventListener?.(type, interrupt, true);
      container?.addEventListener?.("scrollend", settled, { once: true });
    }
    let style;
    if (styleText && root.document?.head) {
      style = root.document.createElement("style"); style.textContent = styleText;
      style.setAttribute("data-suppl-outline-style", "true"); root.document.head.append(style);
    }

    function syncToolbar() {
      if (keyboardTree && !keyboardTree.isConnected) clearKeyboardPath();
      const search = root.document?.querySelector?.("#sidebarContainer .sidebar-toolbar .end > .search-box");
      if (!search) { button?.remove(); button = null; return; }
      if (!button || button.parentNode !== search.parentNode) {
        button?.remove();
        button = root.document.createElement("button"); button.type = "button";
        button.id = "suppl-outline-toggle"; button.className = "btn suppl-outline-toggle";
        button.addEventListener("click", () => {
          if (!active || button.disabled || !index) return;
          expandToDepth(index, fullyExpanded(index) ? 1 : Infinity);
          const state = reader._state, patch = { outline: [...state.outline] };
          const key = activeKey || "primaryViewStats";
          if (state[key]?.outlinePath) {
            const path = [...state[key].outlinePath];
            tracks.set(key, { ...tracks.get(key), path });
            patch[key] = { ...state[key], outlinePath: path };
          }
          reader._updateState(patch); syncToolbar();
        });
        search.after(button);
      }
      const hasPDFBranches = Boolean(index?.entries.some(entry => entry.childCount && !entry.grouped));
      const expandedAll = Boolean(hasPDFBranches && fullyExpanded(index));
      const message = expandedAll ? "收起至一级" : "展开全部目录";
      const label = options.getLabel?.(message) || message;
      button.setAttribute("title", label); button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(expandedAll));
      button.disabled = !hasPDFBranches || Boolean(reader._state?.outlineQuery) || resumePending;
      const state = expandedAll ? "expanded" : "collapsed";
      if (button.getAttribute("data-state") !== state) {
        const svg = root.document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "16"); svg.setAttribute("height", "16");
        svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "1.7");
        svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true");
        const path = root.document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", expandedAll ? "m8 7 4-4 4 4M4 12h16m-12 5 4 4 4-4" : "m8 3 4 4 4-4M4 12h16m-12 9 4-4 4 4");
        svg.append(path); button.replaceChildren(svg); button.setAttribute("data-state", state);
      }
    }

    function ensureIndex(state, patch, primary) {
      const view = reader._getActiveView?.(primary) || (primary ? reader._primarySDTView || reader._primaryView : reader._secondarySDTView || reader._secondaryView);
      const document = view?._iframeWindow?.PDFViewerApplication?.pdfDocument;
      const sdt = reader._primarySDTView || reader._secondarySDTView;
      const outline = state.outline;
      restoreTextLocations(outline, sdt?._structure?.catalog?.outline, sdt?._structure?.catalog?.pages?.length || 0);
      const changed = !index || view !== baseView || document !== pdfDocument
        || view?._iframeDocument !== textDocument
        || ((outline !== index.outline || own(patch, "outline")) && !sameOutline(index, outline));
      if (changed) {
        baseView = view; pdfDocument = document; textDocument = view?._iframeDocument; generation++;
        tracks.clear(); index = buildIndex(outline);
        if (navigation) {
          const location = navigation.entry.item.location;
          const entry = view === navigation.view && index.entries.find(candidate => candidate.item.location === location);
          if (entry) navigation.entry = entry;
          else releaseNavigation();
        }
      }
      index.outline = outline;
      return changed;
    }

    function resolveDestinations() {
      if (!active || resolvingGeneration === generation || typeof baseView?._getPositionFromDestination !== "function") return;
      resolvingGeneration = generation;
      const missing = index.entries.filter(entry => entry.dest !== undefined && (!entry.position || entry.position.y === undefined));
      if (!missing.length) return;
      const currentGeneration = generation, currentIndex = index, view = baseView, destinations = new Map();
      const requests = missing.map(entry => {
        if (!destinations.has(entry.destKey)) {
          destinations.set(entry.destKey, Promise.resolve().then(() => {
            if (!active || root.closed || generation !== currentGeneration) return null;
            return Reflect.apply(view._getPositionFromDestination, view, [entry.dest]);
          }).then(positionOf, () => null));
        }
        return destinations.get(entry.destKey).then(position => {
          if (active && generation === currentGeneration && position) entry.position = position;
        });
      });
      Promise.all(requests).then(() => {
        if (!active || generation !== currentGeneration) return;
        sortIndex(currentIndex);
        if (!root.closed && !reader._state?.outlineQuery && !resumePending) reader._updateState({
          primaryViewStats: reader._state.primaryViewStats, secondaryViewStats: reader._state.secondaryViewStats
        });
      }).catch(() => {});
    }

    function enhance(patch) {
      const previous = reader._state || {}, state = { ...previous, ...patch };
      const primary = typeof state.primary === "boolean" ? state.primary : reader._lastViewPrimary !== false;
      const overlay = reader._primarySDTView || reader._secondarySDTView;
      if (overlay && reader._baseViewOutline) {
        if (state.outline?.[0] && state.outline[0] !== reader._baseViewOutline[0]) textOutline = state.outline;
        // The native sidebar is shared; a mixed split must use the focused pane's locations.
        const desired = (primary ? reader._primarySDTView : reader._secondarySDTView) ? textOutline : reader._baseViewOutline;
        if (desired && state.outline?.[0] !== desired[0] && !state.outlineQuery && !previous.outlineQuery
          && (!resumePending || own(patch, "outline") && !index.entries.some(entry => own(entry.item, "expandedBak")))) {
          state.outline = desired; patch = { ...patch, outline: desired };
        }
      } else if (!overlay) textOutline = undefined;
      if (titles && !state.outlineQuery && (!index || state.outline !== index.outline || own(patch, "outline"))
        && (!resumePending || !index.entries.some(entry => own(entry.item, "expandedBak")))) {
        const displayed = titles.present(state.outline);
        if (displayed !== state.outline) {
          state.outline = displayed;
          patch = { ...patch, outline: displayed };
        }
      }
      const changed = ensureIndex(state, patch, primary);
      // Native OutlineView marks its item active synchronously, before navigating.
      // Only a real selection owns this transition, never a toggle or a React echo.
      if (own(patch, "outline") && selectionEvent?.eventPhase) {
        selectionEvent = null;
        const entry = index.entries.find(candidate => candidate.item.active);
        if (entry?.item.location) selectEntry(entry, baseView);
        else releaseNavigation();
      }
      const searching = Boolean(state.outlineQuery);
      // Search freezes the path itself. On clear, follow the current page,
      // even when the preceding keyboard jump had not finished scrolling.
      if (searching && !previous.outlineQuery) releaseNavigation();
      if (previous.outlineQuery && !searching) resumePending = true;
      const resuming = resumePending && own(patch, "outline") && !index.entries.some(entry => own(entry.item, "expandedBak"));
      if (resuming) resumePending = false;
      let output = patch;
      const put = (key, value) => { if (output === patch) output = { ...patch }; output[key] = value; };
      if (searching || resumePending) {
        for (const key of ["primaryViewStats", "secondaryViewStats"]) {
          if (own(patch, key)) put(key, { ...patch[key], outlinePath: previous[key]?.outlinePath });
        }
        return output;
      }
      const configured = Number(options.getDepth?.() ?? 3);
      const depth = Number.isInteger(configured) && configured >= 1 && configured <= 20 ? configured : 3;
      const depthApplied = index.entries.length && (changed || appliedDepth !== depth);
      if (depthApplied) {
        appliedDepth = depth;
        if (expandToDepth(index, depth)) put("outline", [...state.outline]);
      }
      const key = primary ? "primaryViewStats" : "secondaryViewStats";
      const focusChanged = key !== activeKey;
      activeKey = key;
      for (const statsKey of ["primaryViewStats", "secondaryViewStats"]) {
        const isActive = statsKey === key;
        if (!changed && !own(patch, statsKey) && !(isActive && (depthApplied || focusChanged || own(patch, "outline") || own(patch, "outlineQuery")))) continue;
        const stats = state[statsKey] || {};
        const isPrimary = statsKey === "primaryViewStats";
        const view = reader._getActiveView?.(isPrimary) || (isPrimary ? reader._primarySDTView || reader._primaryView : reader._secondarySDTView || reader._secondaryView);
        const viewState = state[statsKey.replace("Stats", "State")] || {};
        const text = textPath(index, view, isActive), position = text ? null : currentPosition(stats, viewState, view);
        const last = tracks.get(statsKey);
        let path = text ? text.path : findPath(index, position, last?.path);
        const nativeFallback = !text && !index.pageNumbers.length && itemsForPath(state.outline, stats.outlinePath);
        if (nativeFallback) path = stats.outlinePath;
        const signature = (text ? text.signature : position ? `${position.pageIndex}:${position.y ?? ""}` : "unknown")
          + (nativeFallback ? ":native:" + path.join(".") : "");
        if (isActive && navigation) {
          if (navigation.holds(signature)) path = navigation.entry.path;
          else releaseNavigation();
        }
        const samePath = last && path?.join(".") === last.path?.join(".");
        const moved = !samePath || last.signature !== signature || (isActive && focusChanged);
        let expanded = false;
        // An explicit outline update owns its expansion even if scroll stats are still queued.
        if (isActive && moved && path && !navigation && (!own(patch, "outline") || changed || depthApplied || resuming)) {
          const items = itemsForPath(state.outline, path);
          if (items) {
            for (const item of items.slice(0, -1)) if (!item.expanded) { item.expanded = true; expanded = true; }
            if (expanded) put("outline", [...state.outline]);
          }
        }
        // OutlineView's effect depends on array identity and schedules a sidebar scroll.
        if (samePath && !expanded && !depthApplied && !focusChanged && !resuming) path = last.path;
        else if (path) path = [...path];
        tracks.set(statsKey, { signature, path });
        if (stats.outlinePath !== path) put(statsKey, { ...stats, outlinePath: path });
      }
      if (own(output, "outline")) index.outline = output.outline;
      return output;
    }

    const wrapped = function (...args) {
      if (!active || root.closed || this !== reader || !args[0] || typeof args[0] !== "object") return Reflect.apply(original, this, args);
      let patch;
      try { patch = enhance(args[0]); } catch (_) { return Reflect.apply(original, this, args); }
      const result = Reflect.apply(original, this, [patch, ...args.slice(1)]);
      resolveDestinations();
      syncToolbar();
      return result;
    };
    try {
      Object.defineProperty(reader, "_updateState", { configurable: true, writable: true, enumerable: descriptor?.enumerable || false, value: wrapped });
    } catch (error) { style?.remove(); throw error; }
    const restore = () => {
      if (!active) return;
      active = false; generation++;
      releaseNavigation();
      clearKeyboardPath();
      root.document?.removeEventListener?.("pointerdown", captureSelection, true);
      root.document?.removeEventListener?.("keydown", captureSelection, true);
      observer?.disconnect(); button?.remove(); button = null;
      try { style?.remove(); } catch (_) {}
      if (reader._updateState === wrapped) {
        if (descriptor) Object.defineProperty(reader, "_updateState", descriptor); else delete reader._updateState;
      }
      installs.delete(reader);
      if (titles && !root.closed) {
        if (reader._baseViewOutline) reader._baseViewOutline = titles.original(reader._baseViewOutline);
        const outline = titles.original(reader._state?.outline);
        if (outline !== reader._state?.outline) reader._updateState({ outline });
      }
    };
    restore.refresh = () => { if (active && !root.closed) { reader._updateState({}); syncToolbar(); } };
    installs.set(reader, restore);
    try {
      root.document?.addEventListener?.("pointerdown", captureSelection, true);
      root.document?.addEventListener?.("keydown", captureSelection, true);
      if (root.MutationObserver && root.document?.body) {
        observer = new root.MutationObserver(() => { if (active && !root.closed) syncToolbar(); });
        observer.observe(root.document.body, { childList: true, subtree: true });
      }
      reader._updateState({});
    } catch (error) { restore(); throw error; }
    return restore;
  }

  root.SupplOutline = Object.freeze({ install, buildIndex, findPath, currentPosition, positionOf, itemsForPath, expandToDepth });
  if (typeof module !== "undefined" && module.exports) module.exports = root.SupplOutline;
})(globalThis);
