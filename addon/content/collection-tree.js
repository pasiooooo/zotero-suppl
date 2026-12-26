(function (root) {
  "use strict";

  const styles = new WeakMap();
  const ROW = '.row[role="treeitem"]';

  function useStylesheet(doc) {
    let entry = styles.get(doc);
    if (!entry) {
      const link = doc.createElementNS("http://www.w3.org/1999/xhtml", "link");
      link.setAttribute("rel", "stylesheet");
      link.setAttribute("href", "chrome://zotero-suppl/content/collection-tree.css");
      link.setAttribute("data-suppl-collection-tree-style", "1");
      (doc.head || doc.documentElement).appendChild(link);
      entry = { link, users: 0 };
      styles.set(doc, entry);
    }
    entry.users++;
    return () => {
      if (--entry.users) return;
      entry.link.remove();
      styles.delete(doc);
    };
  }

  // WindowedList appends newly visible rows at either end of the viewport
  // to the end of the DOM. Sort a snapshot only, never move Zotero's nodes.
  function visibleRows(container) {
    const rows = [];
    for (const elem of container.querySelectorAll(ROW + ", [data-suppl-tree-line]")) {
      const id = /-row-(\d+)$/.exec(elem.id);
      const level = Number(elem.getAttribute("aria-level"));
      if (!id || !elem.matches(ROW) || !Number.isInteger(level) || level < 1 || elem.style.display === "none") {
        clearRow(elem);
        continue;
      }
      rows.push({ elem, index: Number(id[1]), level });
    }
    return rows.sort((a, b) => a.index - b.index);
  }

  // Work backwards from the target. A shallower row is the parent, while
  // siblings and their descendants merely carry the vertical line through.
  // No scan of offscreen collections is needed, even for a very long branch.
  function threadPath(rows, target) {
    const path = new Map();
    let level = rows[target]?.level;
    if (!(level >= 3)) return path;
    path.set(target, "end");
    for (let i = target - 1; i >= 0 && level > 2; i--) {
      const row = rows[i];
      if (row.index + 1 !== rows[i + 1].index || row.level < level - 1) break;
      if (row.level === level - 1) {
        level--;
        path.set(i, level === 2 ? "start" : "bend");
      } else {
        path.set(i, String(level - 2));
      }
    }
    return path;
  }

  function clearRow(elem) {
    if (!elem.hasAttribute("data-suppl-tree-line")) return;
    elem.removeAttribute("data-suppl-tree-line");
    elem.removeAttribute("data-suppl-tree-thread");
    elem.style.removeProperty("--suppl-tree-col");
    elem.style.removeProperty("--suppl-tree-pass");
  }

  function paint(rows, target, view) {
    const path = threadPath(rows, target);
    for (let i = 0; i < rows.length; i++) {
      const { elem, level, index } = rows[i];
      if (level < 2) {
        clearRow(elem);
        continue;
      }
      // The last rendered row can still be in the middle of a branch.
      let next = rows[i + 1];
      if (!next && index + 1 < view?.rowCount) {
        const row = view.getRow?.(index + 1);
        if (row && !row.isSeparator?.()) next = { level: row.level + 1, index: index + 1 };
      }
      // Only connect to an actual child. Recycled or filtered rows may still
      // carry the old twisty's expanded state during a redraw.
      let line = "last";
      if (next?.index === index + 1 && next.level >= level) {
        line = next.level === level + 1 ? "branch" : "full";
      }
      if (elem.getAttribute("data-suppl-tree-line") !== line) elem.setAttribute("data-suppl-tree-line", line);
      const col = String(level - 2);
      if (elem.style.getPropertyValue("--suppl-tree-col") !== col) elem.style.setProperty("--suppl-tree-col", col);
      const thread = path.get(i) ?? null;
      if (elem.getAttribute("data-suppl-tree-thread") === thread) continue;
      if (thread === null) elem.removeAttribute("data-suppl-tree-thread");
      else elem.setAttribute("data-suppl-tree-thread", thread);
      if (thread && /^\d+$/.test(thread)) elem.style.setProperty("--suppl-tree-pass", thread);
      else elem.style.removeProperty("--suppl-tree-pass");
    }
  }

  function install(container, libraryView) {
    const doc = container?.ownerDocument, win = doc?.defaultView;
    if (!win?.MutationObserver || !win.requestAnimationFrame) return null;
    let frame = null, pointer = null, keyboard = false, active = true;
    const render = () => {
      frame = null;
      if (!active) return;
      const rows = visibleRows(container), view = libraryView?.collectionsView;
      // Read the native focus after Zotero has skipped filtered rows and
      // recycled its DOM. In pointer mode, hit-test again after each scroll.
      const focused = keyboard && view?.selection?.focused;
      const hit = !keyboard && pointer && doc.elementFromPoint(pointer.x, pointer.y)?.closest(ROW);
      const target = rows.findIndex(row => keyboard ? row.index === focused : row.elem === hit);
      paint(rows, target, view);
    };
    const schedule = () => {
      if (active && frame === null) frame = win.requestAnimationFrame(render);
    };
    const move = event => {
      // Scrolling a new row under the pointer can fire mouseover by itself.
      if (keyboard && (event.type === "mouseover" || (event.type === "mousemove"
        && pointer?.x === event.clientX && pointer?.y === event.clientY))) return;
      keyboard = false;
      pointer = { x: event.clientX, y: event.clientY };
      schedule();
    };
    const leave = () => { pointer = null; schedule(); };
    const navigate = event => {
      if (event.altKey || event.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)
        || !event.target?.matches?.(".virtualized-table, " + ROW)) return;
      keyboard = true;
      schedule();
    };
    const blur = () => {
      if (!keyboard) return;
      keyboard = false;
      schedule();
    };
    const observer = new win.MutationObserver(() => {
      if (!keyboard) return schedule();
      // Zotero applies arrow selection in its own animation frame. Paint
      // the resulting batch of row changes before that frame is presented.
      if (frame !== null) win.cancelAnimationFrame(frame);
      render();
    });
    const releaseStyle = useStylesheet(doc);
    const restore = () => {
      if (!active) return;
      active = false;
      observer.disconnect();
      if (frame !== null) win.cancelAnimationFrame(frame);
      container.removeEventListener("mouseover", move);
      container.removeEventListener("mousemove", move);
      container.removeEventListener("mousedown", move, true);
      container.removeEventListener("mouseleave", leave);
      container.removeEventListener("keydown", navigate, true);
      container.removeEventListener("focusout", blur, true);
      container.removeEventListener("scroll", schedule, true);
      container.removeAttribute("data-suppl-collection-tree");
      for (const elem of container.querySelectorAll("[data-suppl-tree-line]")) clearRow(elem);
      releaseStyle();
    };
    try {
      container.setAttribute("data-suppl-collection-tree", "1");
      container.addEventListener("mouseover", move);
      container.addEventListener("mousemove", move);
      container.addEventListener("mousedown", move, true);
      container.addEventListener("mouseleave", leave);
      container.addEventListener("keydown", navigate, true);
      container.addEventListener("focusout", blur, true);
      container.addEventListener("scroll", schedule, { capture: true, passive: true });
      observer.observe(container, { childList: true, subtree: true, attributeFilter: ["id", "aria-level", "role", "aria-activedescendant"] });
      render();
      return restore;
    } catch (error) {
      restore();
      throw error;
    }
  }

  root.SupplCollectionTree = { install, threadPath };
  if (typeof module !== "undefined") module.exports = root.SupplCollectionTree;
})(globalThis);
