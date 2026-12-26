"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const Titles = require("../addon/content/outline-titles.js");

const source = (title, i, props) => ({ title, ref: [i], ...props });
const project = nodes => nodes.map(node => ({
  title: node.title, items: project(node.children || []), location: { position: { pageIndex: 0, y: 800 - node.ref[0] } }
}));
const rect = (...values) => ({ pageRects: [values] });
const run = (text, italic = false) => ({ text, style: { italic } });
const variable = (text, page = 0) => ({
  type: "heading", content: [run(text, true)], anchor: rect(page, 65, 441, 88, 453)
});
const paragraph = { type: "paragraph", anchor: rect(0, 48, 420, 287, 493) };
const tick = () => new Promise(resolve => setImmediate(resolve));

test("only inferred Han titles lose PDF letter spacing, broken dashes and wrapped gaps", async () => {
  const catalog = [
    source("1.2 工 程　地 质 — — 观\u200b测\n结 果", 0),
    source("2.2 模 型 : 使 用 PDF 3.0 与 R 语言", 1),
    source("A new result: part II", 2), source("手 工 书 签", 3, { source: "native" }),
    source("原 始 目 标", 4, { target: { position: { pageIndex: 1 } } }),
    source("自 定 义 材 料", 5, { supplGroup: true }), source("网 址", 6), source("原 生", 7),
    { title: "无 引 用", ref: [] }
  ];
  const tree = project(catalog);
  tree[6].url = "https://example.invalid/"; tree[7].location.dest = "named";
  let requested = false;
  const edits = await Titles.corrections(tree, catalog, () => { requested = true; });
  assert.equal(requested, false);
  assert.deepEqual([...edits.values()], ["1.2 工程地质——观测结果", "2.2 模型:使用 PDF 3.0 与 R 语言"]);
  assert.deepEqual(tree.map(node => node.title), catalog.map(node => node.title));
});

test("short titles are hidden only with evidence of italic variables inside the body of a numbered Chinese section", async () => {
  const catalog = [source("1 观测", 0, { children: [
    source("Qmin", 1), source("∆V", 2), source("Vβ", 3), source("GPS", 4), source("M", 5, { children: [source("结果", 6)] }),
    source("P", 7, { source: "native" })
  ] }), source("Qmin", 8), source("2 Methods", 9, { children: [source("Qmin", 10)] })];
  const tree = project(catalog);
  const blocks = [null, variable("Qmin"), variable("∆V", 1), variable("Vβ"),
    { ...variable("GPS"), content: [run("GPS")] }, variable("M"), paragraph, variable("P"),
    variable("Qmin"), null, variable("Qmin")];
  const requests = [];
  const edits = await Titles.corrections(tree, catalog, (start, end) => {
    requests.push([start, end]); return blocks.slice(start, end + 1);
  });
  assert.deepEqual(requests, [[0, 8]]);
  assert.deepEqual([...edits], [[tree[0].items[0], null], [tree[0].items[2], null]]);
  const noBody = await Titles.corrections(tree, catalog, () => blocks.slice(0, 6));
  assert.equal(noBody.size, 0);
});

test("an empty pair is filled only by an unambiguous math block inside its glyph bounds", async () => {
  const catalog = [source("3.1 临 界值 ( ) 与测试", 1)], tree = project(catalog);
  const heading = { type: "heading", content: [run("3.1 临 界值 "), {
    text: "( )", anchor: { textMap: "[[0,3,144,421,173,431,2,[26,3]]]" }
  }, run(" 与测试")] };
  const math = { type: "math", content: [run("∆"), run("Q", true), run("max")], anchor: rect(3, 149, 419.7, 169, 432.3) };
  const misplaced = { ...math, anchor: rect(3, 202, 421, 228, 431) };
  const check = async blocks => (await Titles.corrections(tree, catalog, () => blocks)).get(tree[0]);
  assert.equal(await check([math, heading, misplaced]), "3.1 临界值 (∆Qmax) 与测试");
  for (const blocks of [[misplaced, heading], [math, heading, math], [math, { type: "heading", content: [
    { text: "( )", anchor: { textMap: "invalid" } }
  ] }], [{ ...math, anchor: rect(4, 149, 421, 169, 431) }, heading]]) {
    assert.equal(await check(blocks), "3.1 临界值 ( ) 与测试");
  }
  const unavailable = await Titles.corrections(tree, catalog, () => { throw new Error("unavailable"); });
  assert.equal(unavailable.get(tree[0]), "3.1 临界值 ( ) 与测试");
});

function fixture() {
  const catalog = [source("1 试 验", 0, { children: [source("Qmin", 1), source("2 测 量", 2)] })];
  const original = project(catalog), content = [null, variable("Qmin"), null, paragraph];
  const semantic = { outline: original, _catalog: { outline: catalog }, _reader: {
    getBlocks: (start, end) => content.slice(start, end + 1)
  } };
  const reader = { _type: "pdf", _primaryView: { _documentData: { _semanticDocument: semantic } },
    _state: { outline: original, primary: true, primaryViewStats: { pageIndex: 0, top: 680 } },
    _updateState(patch) { this._state = { ...this._state, ...patch }; }
  };
  const scope = { SupplOutlineTitles: Titles };
  vm.runInNewContext(fs.readFileSync(require.resolve("../addon/content/outline.js"), "utf8"), scope);
  return { reader, original, catalog, content, semantic, api: scope.SupplOutline };
}

test("the displayed tree has matching indices and original destinations, and detaches without editing the catalog", async () => {
  const { reader, original, catalog, api } = fixture();
  const saved = JSON.stringify(catalog), restore = api.install(reader);
  await tick();
  const tree = reader._state.outline;
  assert.notEqual(tree[0], original[0]);
  assert.equal(tree[0].title, "1 试验");
  assert.equal(tree[0].items.length, 1);
  assert.equal(tree[0].items[0].location, original[0].items[1].location);
  assert.deepEqual([...reader._state.primaryViewStats.outlinePath], [0, 0]);
  reader._updateState({ outline: [...original] });
  assert.equal(reader._state.outline[0], tree[0]);
  assert.equal(original[0].items.length, 2);
  assert.equal(original[0].title, "1 试 验");
  assert.equal(JSON.stringify(catalog), saved);
  restore();
  assert.equal(reader._state.outline, original);
});

test("late corrections never replace a different document or publish after unload", async () => {
  for (const unload of [false, true]) {
    const { reader, semantic, original, api } = fixture();
    let finish;
    semantic._reader.getBlocks = () => new Promise(resolve => { finish = resolve; });
    const restore = api.install(reader);
    const next = project([source("另一 篇", 0)]);
    if (unload) restore();
    else reader._updateState({ outline: next });
    finish([]); await tick();
    assert.equal(reader._state.outline, unload ? original : next);
    restore();
  }
});

test("Reading Mode uses matching SDT references without changing the text document", async () => {
  const { reader, catalog, content, original } = fixture();
  const nodes = catalog.map(n => ({ title: n.title, location: { href: "#sdt-0" },
    items: n.children.map(c => ({ title: c.title, location: { href: "#sdt-" + c.ref[0] }, items: [] })) }));
  reader._primarySDTView = { _structure: { catalog: { outline: catalog }, content } };
  reader._state.outline = nodes;
  let shown;
  const titles = Titles.create(reader, () => { shown = titles.present(nodes); });
  titles.present(nodes); await tick();
  assert.equal(shown[0].items[0].location.href, "#sdt-2");
  assert.equal(shown[0].items[0].title, "2 测量");
  assert.equal(titles.original(shown), nodes);
  assert.equal(original[0].items.length, 2);
  assert.equal(nodes[0].items.length, 2);
});
