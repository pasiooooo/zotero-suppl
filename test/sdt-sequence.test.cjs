"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { reference: nativeReader, nativeFixtures: nativeFixture, nativeContext } = require("./native-sdt.cjs");
const { mergeSources } = require("../addon/content/sdt-sequence.js");

function paragraph(text, page) {
  return { type: "paragraph", anchor: { pageRects: [[page, 10, 10, 60, 20]] }, content: [{ text,
    anchor: { textMap: JSON.stringify([[0, page, 10, 10, 60, 20, 5, [0, 5], ...Array(text.length - 2).fill(5)]]) } }] };
}

function fixture() {
  const main = { schemaVersion: "1.1.0", metadata: { processor: { type: "pdf", version: 14 },
    source: { properties: { language: "en" }, hash: "main" } }, catalog: {
    pages: [{ viewRect: [0, 0, 320, 440], label: "1", contentRange: [[0], [1]] }],
    outline: [{ title: "Main section", ref: [0], children: [{ title: "Detail", ref: [0, 0] }] }]
  }, content: [paragraph("Main text.", 0)] };
  const supplement = { schemaVersion: "1.2.0", metadata: { processor: { type: "pdf", version: 14 },
    source: { properties: { language: "zh" }, hash: "supplement" } }, catalog: {
    pages: [
      { viewRect: [0, 0, 360, 480], label: "1", contentRange: [[0, 0, 0], [0, 0, 10]] },
      { viewRect: [0, 0, 360, 480], rotation: 90, label: "2", contentRange: [[1], [2]] }
    ], outline: [{ title: "Supplement section", ref: [0], children: [{ title: "Nested", ref: [1, 0, 0] }] }]
  }, content: [paragraph("Supplement", 0), { type: "section", content: [paragraph("Nested data", 1)] }] };
  supplement.content[0].nextPart = [1, 0];
  supplement.content[1].content[0].previousPart = [0];
  supplement.content[0].content[0].refs = [[1, 0, 0]];
  supplement.content[1].content[0].backRefs = [[0, 0]];
  supplement.content[0].content[0].ref = [1];
  supplement.content[0].content[0].target = { position: { pageIndex: 1 } };
  return [{ key: "MAIN0001", itemID: 101, title: "main", role: "MAIN", structure: main },
    { key: "SUPP0001", itemID: 202, title: "supplement-01", role: "SUPPLEMENT", structure: supplement }];
}

test("SDT merge shifts source-local anchors, reference paths and page ranges without changing snapshots", () => {
  const sources = fixture(), before = JSON.stringify(sources);
  const merged = mergeSources(sources);
  assert.equal(JSON.stringify(sources), before);
  assert.equal(merged.content.length, 3);
  assert.equal(merged.catalog.pages.length, 3);
  assert.deepEqual(merged.content[1].anchor.pageRects, [[1, 10, 10, 60, 20]]);
  const originalRuns = JSON.parse(sources[1].structure.content[0].content[0].anchor.textMap);
  const runs = JSON.parse(merged.content[1].content[0].anchor.textMap);
  assert.deepEqual(runs, originalRuns.map(run => [run[0], run[1] + 1, ...run.slice(2)]));
  assert.deepEqual(merged.content[1].nextPart, [2, 0]);
  assert.deepEqual(merged.content[2].content[0].previousPart, [1]);
  assert.deepEqual(merged.content[1].content[0].refs, [[2, 0, 0]]);
  assert.deepEqual(merged.content[2].content[0].backRefs, [[1, 0]]);
  assert.deepEqual(merged.content[1].content[0].ref, [2]);
  assert.equal(merged.content[1].content[0].target.position.pageIndex, 2);
  assert.deepEqual(merged.catalog.pages[1].contentRange, [[1, 0, 0], [1, 0, 10]]);
  assert.deepEqual(merged.catalog.pages[2].contentRange, [[2], [3]]);
  assert.equal(merged.catalog.pages[2].rotation, 90);
  assert.deepEqual(merged.catalog.pages[2].viewRect, [0, 0, 360, 480]);
  assert.deepEqual(merged.metadata, sources[0].structure.metadata);
  assert.deepEqual(merged.catalog.outline, [
    { title: "main", ref: [0], supplGroup: true, children: sources[0].structure.catalog.outline },
    { title: "supplement-01", ref: [1], supplGroup: true, children: [
      { title: "Supplement section", ref: [1], children: [{ title: "Nested", ref: [2, 0, 0] }] }
    ] }
  ]);
  merged.content[0].content[0].text = "changed";
  merged.metadata.source.properties.language = "changed";
  assert.equal(JSON.stringify(sources), before, "all output data must be detached from source snapshots");
});

test("native PDF outline targets remain source-correct in continuous Reading Mode", () => {
  const sources = fixture();
  const target = { position: { pageIndex: 1, rect: [10, 20, 10, 20] } };
  sources[1].structure.catalog.outline[0].children.push({ title: "Native bookmark", target });
  const before = JSON.stringify(sources), merged = mergeSources(sources);
  assert.deepEqual(merged.catalog.outline[1].children[0].children[1].target,
    { position: { pageIndex: 2, rect: [10, 20, 10, 20] } });
  assert.equal(JSON.stringify(sources), before);
  target.position.pageIndex = 2;
  assert.throws(() => mergeSources(sources), /page index out of bounds/);
});

test("SDT merge rejects missing, incompatible and out-of-range supplementary data instead of omitting it", () => {
  assert.throws(() => mergeSources([]), /at least one source/);
  const invalid = [
    [source => { source.structure = null; }, /SUPP0001: missing structure/],
    [source => { source.structure.schemaVersion = "2.0.0"; }, /major 1/],
    [source => { source.structure.metadata.processor.type = "epub"; }, /PDF processor/],
    [source => { source.structure.content = []; }, /missing readable content/],
    [source => { source.structure.catalog.pages = []; }, /missing page catalog/],
    [source => { source.structure.content[0].anchor.pageRects[0][0] = 2; }, /page index out of bounds/],
    [source => { source.structure.content[0].content[0].anchor.textMap = "not-json"; }, /text map JSON/],
    [source => { source.structure.content[0].content[0].anchor.textMap = "[[0,2,10,10,20,20]]"; }, /page index out of bounds/],
    [source => { source.structure.content[0].nextPart = [2]; }, /content reference out of bounds/],
    [source => { source.structure.content[0].content[0].refs = [[1, 99]]; }, /content reference out of bounds/],
    [source => { source.structure.catalog.pages[0].contentRange = [[0], [3]]; }, /content reference out of bounds/],
    [source => { source.structure.catalog.pages[0].contentRange = [[0, 0, 11], [1]]; }, /content reference out of bounds/],
    [source => { source.structure.catalog.pages[0].contentRange = [[1], [0]]; }, /reversed/],
    [source => { source.structure.catalog.outline[0].ref = [0, 0, 1]; }, /content reference out of bounds/]
  ];
  for (const [change, message] of invalid) {
    const sources = fixture(); change(sources[1]);
    const before = JSON.stringify(sources);
    assert.throws(() => mergeSources(sources), message);
    assert.equal(JSON.stringify(sources), before, "failed merges must also preserve snapshots");
  }
});

test("SDT merge retains empty page ranges and optional outline while validating nested half-open boundaries", () => {
  const sources = fixture();
  delete sources[1].structure.catalog.outline;
  sources[1].structure.catalog.pages[0].contentRange = [[0], [0]];
  sources[1].structure.catalog.pages[1].contentRange = [[1, 0], [1, 1]];
  const result = mergeSources(sources);
  assert.deepEqual(result.catalog.pages[1].contentRange, [[1], [1]]);
  assert.deepEqual(result.catalog.pages[2].contentRange, [[2, 0], [2, 1]]);
  assert.deepEqual(result.catalog.outline[1].children, []);
});

test("SDT merge preserves native optional null anchors, word maps, links and page ranges", () => {
  const sources = fixture(), supplement = sources[1].structure;
  supplement.content[0].anchor = null;
  supplement.content[0].previousPart = null;
  supplement.content[0].nextPart = null;
  supplement.content[0].refs = [];
  supplement.content[0].backRefs = [];
  supplement.content[0].content[0].anchor.textMap = null;
  supplement.content[0].content[0].refs = null;
  supplement.content[0].content[0].backRefs = null;
  supplement.content[0].content[0].ref = null;
  supplement.catalog.pages[0].contentRange = null;
  supplement.catalog.outline[0].ref = null;
  const before = JSON.stringify(sources), merged = mergeSources(sources);
  assert.equal(merged.content[1].anchor, null);
  assert.equal(merged.content[1].nextPart, null);
  assert.equal(merged.content[1].content[0].anchor.textMap, null);
  assert.equal(merged.content[1].content[0].ref, null);
  assert.equal(merged.content[1].content[0].refs, null);
  assert.equal(merged.content[1].content[0].backRefs, null);
  assert.deepEqual(merged.content[1].refs, []);
  assert.deepEqual(merged.content[1].backRefs, []);
  assert.equal(merged.catalog.pages[1].contentRange, null);
  assert.equal(merged.catalog.outline[1].children[0].ref, null);
  assert.equal(JSON.stringify(sources), before);
});

const nativeMapper = () => nativeContext().Mapper;

test("actual Zotero mapper maps the merged second source and reverses its global content path", {
  skip: !fs.existsSync(nativeReader) && "local Zotero source cache is unavailable"
}, () => {
  const sources = fixture(), NativeMapper = nativeMapper();
  const original = new NativeMapper(sources[0].structure);
  const merged = mergeSources(sources), mapper = new original.constructor(merged);
  const expected = { start: [1, 0, 0], end: [1, 0, 10] };
  const position = mapper.sdtToSourcePosition(expected);
  assert.equal(position.pageIndex, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(mapper.sourceToSDTPosition(position))), expected);
  assert.equal(mapper.sdtToSourcePosition({ start: [2, 0, 0, 0], end: [2, 0, 0, 11] }).pageIndex, 2);
});

test("actual materialized SDT caches preserve source content, rotation and native second-source mapping", {
  skip: (!fs.existsSync(nativeReader) || !fs.existsSync(nativeFixture)) && "local materialized native SDT fixture is unavailable"
}, () => {
  const sources = JSON.parse(fs.readFileSync(nativeFixture, "utf8")), before = JSON.stringify(sources);
  const merged = mergeSources(sources), Mapper = nativeMapper();
  const original = new Mapper(sources[0].structure), mapper = new original.constructor(merged);
  const blocks = sources[0].structure.content.length, pages = sources[0].structure.catalog.pages.length;
  const expected = { start: [blocks, 0, 0], end: [blocks, 0, 10] };
  const position = mapper.sdtToSourcePosition(expected);
  assert.equal(position.pageIndex, pages);
  assert.deepEqual(JSON.parse(JSON.stringify(mapper.sourceToSDTPosition(position))), expected);
  assert.equal(merged.catalog.pages[pages + 1].rotation, sources[1].structure.catalog.pages[1].rotation);
  assert.deepEqual(merged.catalog.pages[pages + 1].contentRange[1], [merged.content.length]);
  assert.equal(JSON.stringify(sources), before);
});
