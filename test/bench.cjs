"use strict";
// Run this same driver against either checkout. The host is an in-memory Zotero stub.
const assert = require("node:assert/strict");
const path = require("node:path");
const dir = path.resolve(process.argv[2] || ".", "addon/content");
const M = require(path.join(dir, "model.js"));
require(path.join(dir, "l10n.js"));
const App = require(path.join(dir, "app.js"));
const Outline = require(path.join(dir, "outline.js"));
const ids = count => Array.from({ length: count }, (_, i) => i + 1);
const uuid = i => `abcd0000-0000-4000-8000-${String(i).padStart(12, "0")}`;
function library(count, batch = false) {
  const index = new Map();
  class Item {
    constructor(id, parentID) {
      Object.assign(this, { id, parentID, tags: [], children: [], fields: {}, libraryID: 1,
        attachmentFilename: `paper-${id}.${batch ? "csv" : "pdf"}`, _loaded: { childItems: true } });
      index.set(id, this);
    }
    getAttachments() { return this.children; }
    isRegularItem() { return !this.parentID; }
    isEditable() { return true; }
    isFileAttachment() { return !!this.parentID; }
    isPDFAttachment() { return !batch; }
    getTags() { return this.tags; }
    setTags(tags) { this.tags = tags; }
    getField(field) { return this.fields[field] ?? ""; }
    setField(key, value) { this.fields[key] = value; return true; }
    async saveTx() {}
    async getFilePathAsync() { return this.attachmentFilename; }
    async renameAttachmentFile(name) { this.attachmentFilename = name; return true; }
  }
  global.Zotero = { Item, Prefs: { get() {} }, Reader: {}, Utilities: { Internal: {} }, Libraries: { get: () => ({ name: "A" }) },
    Items: { get: id => index.get(id), loadDataTypes: async () => {}, getAsync: async id => Array.isArray(id) ? id.map(i => index.get(i)) : index.get(id) },
    DB: { columnQueryAsync: async () => [] }, Attachments: { getFileBaseNameFromItem: (item, opts) => opts.attachmentTitle },
    File: { pathToFile: path => ({ path, normalize() {}, isSymlink: () => false }) } };
  global.PathUtils = { filename: name => name };
  const app = new App();
  let serial = 0;
  app.uuid = () => uuid(++serial);
  app.installHooks();
  const parents = ids(batch ? 1 : count).map(i => new Item(2 * count + 1 + i));
  for (const i of ids(count)) {
    const parent = batch ? parents[0] : parents[i - 1];
    for (const role of batch ? [null] : ["MAIN", "SUPPLEMENT"]) {
      const child = new Item(i * 2 + Number(role === "SUPPLEMENT"), parent.id);
      parent.children.push(child.id);
      if (role) app.setMetadata(child, { materialId: app.uuid(), attachmentUid: app.uuid(), role, index: 1, version: 1, current: true, numbered: false });
    }
  }
  return { app, parents };
}
async function bench(name, iterations, setup, run, check) {
  const samples = [];
  for (let round = -2; round < 9; round++) {
    const state = setup();
    const start = performance.now();
    const result = await run(state, iterations);
    const elapsed = performance.now() - start;
    check(result, state, iterations);
    if (round >= 0) samples.push(elapsed * 1000 / iterations);
  }
  samples.sort((a, b) => a - b);
  console.log(name, ...[samples[4], samples[2], samples[6]].map(x => x.toFixed(3)));
}
async function main() {
  console.log("case median_us q1_us q3_us");
  for (const n of [10, 1000, 10000]) {
    const { app, parents } = library(n), repetitions = n === 10 ? 2000 : n === 1000 ? 250 : 40;
    const picked = Array.from({ length: repetitions }, (_, i) => parents[(i * 7919 + n - 1) % n]);
    await bench(`best-${n}`, repetitions, () => picked, async list => {
      const results = [];
      for (const parent of list) results.push((await parent.getBestAttachment()).id);
      return results;
    }, results => assert.deepEqual(results, picked.map(p => p.children[0])));
    await bench(`name-${n}`, repetitions, () => picked,
      list => list.map(p => Zotero.Attachments.getFileBaseNameFromItem(p, { attachmentTitle: "supplement" })),
      results => assert.deepEqual(results, Array(repetitions).fill("")));
    if (n < 10000) await bench(`summary-${n}`, 1, () => ({ kind: "items", parentIDs: parents.map(p => p.id) }),
      scope => app.getGlobalMaterials(scope), rows => {
        assert.equal(rows.length, n);
        for (const row of rows) assert.deepEqual(row.materialCounts, { MAIN: 1, SUPPLEMENT: 1 });
      });
  }
  const batches = process.env.SUPPL_BENCH_LARGE === "1" ? [10, 1000, 10000] : [10, 1000];
  for (const n of batches) await bench(`classify-${n}`, 1, () => library(n, true),
    ({ app, parents }) => app.manageParent(parents[0]), ({ failures }, { parents }) => {
      assert.deepEqual(failures, []);
      parents[0].children.forEach((id, i) => {
        const child = Zotero.Items.get(id);
        assert.equal(M.readMetadata(child.tags).index, i + 1);
        assert.equal(child.attachmentFilename, `paper-${id}_DATA-${String(i + 1).padStart(2, "0")}.csv`);
      });
    });
  for (const n of [20, 2000]) {
    const outline = ids(n).map(i => ({ location: { dest: `page-${i}`, position: { pageIndex: i - 1, y: 200 } } }));
    let inspected = 0, resolved = 0;
    const view = { get _getPositionFromDestination() { inspected++; return () => { resolved++; }; } };
    const reader = { _type: "pdf", _primaryView: view, _state: { outline },
      _updateState(patch) { Object.assign(this._state, patch); } };
    const restore = Outline.install(reader);
    await bench(`follow-${n}`, 1000, () => reader, (r, count) => {
      const paths = [];
      for (let i = 0; i < count; i++) {
        r._updateState({ primaryViewStats: { pageIndex: i % n } });
        paths.push(r._state.primaryViewStats.outlinePath[0]);
      }
      return paths;
    }, (paths, _, count) => assert.deepEqual(paths, ids(count).map(i => (i - 1) % n)));
    assert.ok(inspected > 0, "the host exposes a destination resolver");
    assert.equal(resolved, 0, "resolved positions must not trigger PDF reads");
    restore();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
