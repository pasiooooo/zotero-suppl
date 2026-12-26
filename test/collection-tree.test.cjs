"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { threadPath, install } = require("../addon/content/collection-tree.js");

test("a hovered collection highlights only its ancestors and crosses intervening branches at the right indent", () => {
  const rows = [1, 2, 3, 2, 3, 4, 5, 3, 4, 4, 5, 4].map((level, index) => ({ index, level }));
  assert.deepEqual([...threadPath(rows, 10)], [
    [10, "end"], [9, "bend"], [8, "2"], [7, "bend"], [6, "1"], [5, "1"], [4, "1"], [3, "start"],
  ]);
  for (const i of [-1, 0, 1, 3]) assert.equal(threadPath(rows, i).size, 0);
  assert.deepEqual([...threadPath(rows.slice(5), 2)], [[2, "end"], [1, "1"], [0, "1"]]);
  assert.deepEqual([...threadPath([rows[3], rows[5], rows[6]], 2)], [[2, "end"], [1, "bend"]]);
  assert.equal(threadPath(Array.from({ length: 50 }, (_, index) => ({ index, level: index + 2 })), 49).size, 50);
});

function element(id, level) {
  const attrs = new Map([["aria-level", level]]), props = new Map();
  return {
    id, matches: () => true, closest() { return this; },
    getAttribute: key => attrs.get(key) ?? null, setAttribute: (k, v) => attrs.set(k, v),
    hasAttribute: key => attrs.has(key), removeAttribute: key => attrs.delete(key),
    style: { getPropertyValue: k => props.get(k), setProperty: (k, v) => props.set(k, v), removeProperty: k => props.delete(k) },
  };
}

test("reverse scroll, row recycling and unload preserve Zotero DOM order and release all helpers", () => {
  let hit, observer, callback, disconnected = 0, links = 0;
  const win = {
    MutationObserver: class {
      constructor(fn) { observer = fn; }
      observe() {}
      disconnect() { disconnected++; }
    },
    requestAnimationFrame(fn) { assert.equal(callback, undefined); callback = fn; return 0; },
    cancelAnimationFrame(id) { assert.equal(id, 0); callback = undefined; }
  };
  const render = () => { const fn = callback; callback = undefined; fn(); };
  const doc = {
    defaultView: win, elementFromPoint: () => hit,
    createElementNS: () => ({ ...element(), remove() { links--; } }),
    head: { appendChild() { links++; } }
  };
  const rows = [2, 3, 4, 4].map((level, i) => element("tree-tab-A-row-" + i, level));
  const events = new Map(), dom = [rows[2], rows[3], rows[1], rows[0]];
  const pane = {
    ...element(), ownerDocument: doc, querySelectorAll: () => dom,
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener(name, fn) { assert.equal(fn, events.get(name)); events.delete(name); }
  };
  const selection = { focused: 0 };
  const restore = install(pane, { collectionsView: { selection, rowCount: 5, getRow: i => i === 4 ? { level: 3 } : null } });
  const thread = node => node.getAttribute("data-suppl-tree-thread");
  const lines = () => rows.map(node => node.getAttribute("data-suppl-tree-line"));
  assert.equal(links, 1);
  assert.deepEqual(lines(), ["branch", "branch", "full", "full"]);
  hit = rows[2];
  events.get("mouseover")({ clientX: 12, clientY: 40 });
  events.get("mousemove")({ clientX: 13, clientY: 40 });
  render();
  assert.deepEqual(rows.map(thread), ["start", "bend", "end", null]);
  hit = rows[3]; events.get("scroll")(); observer(); render();
  assert.deepEqual(rows.map(thread), ["start", "bend", "2", "end"]);
  assert.deepEqual(dom, [rows[2], rows[3], rows[1], rows[0]]);
  const keydown = (key, target = pane) => events.get("keydown")({ key, target });
  keydown("ArrowUp", { matches: () => false }); // inline name editor
  keydown("Enter");
  assert.equal(callback, undefined);
  keydown("ArrowUp");
  selection.focused = 2; // Zotero changes selection after the capture listener
  events.get("mouseover")({ type: "mouseover", clientX: 13, clientY: 40 });
  events.get("mousemove")({ type: "mousemove", clientX: 13, clientY: 40 });
  observer();
  assert.equal(callback, undefined, "The native selection must be painted in the same frame");
  assert.deepEqual(rows.map(thread), ["start", "bend", "end", null]);
  keydown("ArrowDown");
  selection.focused = 3; render();
  assert.deepEqual(rows.map(thread), ["start", "bend", "2", "end"]);
  selection.focused = 15; observer();
  assert.deepEqual(rows.map(thread), [null, null, null, null], "An unmounted row cannot own a visible path");
  selection.focused = 1; observer();
  assert.deepEqual(rows.map(thread), ["start", "end", null, null]);
  events.get("mousemove")({ type: "mousemove", clientX: 14, clientY: 40 }); render();
  assert.deepEqual(rows.map(thread), ["start", "bend", "2", "end"]);
  keydown("ArrowUp"); events.get("mouseleave")(); render();
  assert.deepEqual(rows.map(thread), ["start", "end", null, null]);
  events.get("focusout")(); render();
  assert.deepEqual(rows.map(thread), [null, null, null, null]);
  keydown("ArrowDown"); selection.focused = 2;
  events.get("mousedown")({ type: "mousedown", clientX: 14, clientY: 40 }); render();
  assert.deepEqual(rows.map(thread), ["start", "bend", "2", "end"]);
  rows[2].id = "tree-tab-A-row-7"; rows[2].setAttribute("aria-level", "2");
  rows[3].matches = () => false;
  observer(); render();
  assert.deepEqual(rows.map(thread), [null, null, null, null]);
  assert.deepEqual(lines(), ["branch", "last", "last", null]);
  events.get("mouseleave")(); restore(); restore();
  assert.equal(callback, undefined);
  assert.equal(disconnected, 1);
  assert.equal(events.size + links, 0);
  for (const row of rows) {
    assert.equal(row.hasAttribute("data-suppl-tree-line"), false);
    assert.equal(row.style.getPropertyValue("--suppl-tree-col"), undefined);
    assert.equal(row.style.getPropertyValue("--suppl-tree-pass"), undefined);
  }
});
