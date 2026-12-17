"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const io = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { pathToFileURL, fileURLToPath } = require("node:url");
const Model = require("../addon/content/model.js");
const Files = require("../addon/content/files.js");
const code = fs.readFileSync(path.join(__dirname, "../addon/content/files.js"), "utf8");
const record = (extra = {}) => ({
  materialId: "11111111-1111-4111-8111-000000000001",
  attachmentUid: crypto.randomUUID(),
  role: "DATA", index: 1, version: 1, current: true, numbered: false, ...extra,
});

async function platform(t) {
  const temporaryRoot = path.resolve(os.tmpdir());
  const root = await io.mkdtemp(path.join(temporaryRoot, "suppl-files-"));
  t.after(async () => {
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), temporaryRoot);
    assert.ok(path.basename(resolved).startsWith("suppl-files-"));
    await io.rm(resolved, { recursive: true, force: true });
  });
  const requests = [];
  const urlReads = [];
  t.after(() => assert.deepEqual(urlReads, [], "Export must never read an attachment URL"));
  const copied = [];
  const failures = new Set();
  const symlinks = new Set();
  const items = new Map();
  const jsonWrites = [];
  const citationLookups = [];
  async function call(action) {
    try { return await action(); }
    catch (error) {
      const name = { ENOENT: "NotFoundError", EEXIST: "NoModificationAllowedError", EACCES: "NotAllowedError" }[error.code];
      if (name) throw new DOMException(error.message, name);
      throw error;
    }
  }
  const IOUtils = {
    exists: target => call(async () => {
      try { await io.access(target); return true; }
      catch (error) { if (error.code === "ENOENT") return false; throw error; }
    }),
    readUTF8: target => call(() => io.readFile(target, "utf8")),
    writeJSON: async target => { jsonWrites.push(target); },
    makeDirectory: (target, options = {}) => call(() => io.mkdir(target,
      { recursive: options.ignoreExisting !== false && options.createAncestors !== false })),
    computeHexDigest: (target, algorithm) => call(async () => crypto.createHash(algorithm).update(await io.readFile(target)).digest("hex")),
    stat: target => call(async () => {
      const info = await io.stat(target);
      return { type: info.isFile() ? "regular" : info.isDirectory() ? "directory" : "other", size: info.size };
    }),
    copy: (source, target, options = {}) => call(async () => {
      if (failures.has(source)) throw new Error("Copy denied for fixture");
      copied.push({ source, target, options });
      await io.copyFile(source, target, options.noOverwrite ? fs.constants.COPYFILE_EXCL : 0);
    }),
    getChildren: target => call(async () => (await io.readdir(target)).map(name => path.join(target, name))),
  };
  const PathUtils = {
    join: (...components) => path.join(...components),
    filename: target => path.basename(target),
    parent: target => path.dirname(target) === target ? null : path.dirname(target),
    isAbsolute: target => path.isAbsolute(target),
    toFileURI: target => pathToFileURL(target).href,
    split: target => [path.parse(target).root, ...target.slice(path.parse(target).root.length).split(path.sep).filter(Boolean)],
  };
  const Components = { interfaces: { nsIIOService: {}, nsIFileURL: {} }, classes: {
    "@mozilla.org/network/io-service;1": { getService: () => ({ newURI: uri => ({
      QueryInterface: () => ({ file: { path: fileURLToPath(uri) } }),
    }) }) },
  } };
  const Zotero = {
    isWin: process.platform === "win32",
    File: { pathToFile: target => ({ path: target,
      isSymlink: () => symlinks.has(target) || fs.lstatSync(target).isSymbolicLink(),
      contains: other => {
        const relative = path.relative(target, other.path);
        return Boolean(relative) && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
      },
    }) },
    Items: { get: id => items.get(id) },
    HTTP: { request: async (...args) => { requests.push(args); throw new Error("Unexpected HTTP request"); } },
  };
  const app = { metadata: item => item.record || null,
    isExcluded: item => Model.parseExclusions(app.excludePatterns || "").some(rule => rule.test(item.attachmentFilename)),
    citationKeyFor: async parent => {
      citationLookups.push(parent.id);
      if (!parent.citekey) throw new Error("Missing citekey");
      return parent.citekey;
    } };
  const scope = { Zotero, IOUtils, PathUtils, Components, URL };
  vm.runInNewContext(code, scope, { filename: "files.js" });
  async function write(relative, bytes) {
    const target = path.join(root, relative);
    await io.mkdir(path.dirname(target), { recursive: true });
    await io.writeFile(target, bytes);
    return target;
  }
  function item(id, source, extra = {}) {
    const attachment = { id, key: "ATT" + String(id).padStart(5, "0"), libraryID: 1,
      get url() { urlReads.push(id); return ""; },
      record: record(), attachmentFilename: path.basename(source),
      attachmentContentType: "text/csv", stored: false, getFilePath() { return source; },
      getField(field) { return field === "url" ? this.url : this.title || ""; },
      async getFilePathAsync() { return await IOUtils.exists(source) ? source : false; },
      isStoredFileAttachment() { return this.stored; }, ...extra };
    items.set(id, attachment);
    return attachment;
  }
  function parent(ids, extra = {}) {
    return { id: 101, key: "PARENT01", libraryID: 1, citekey: "Suppl2026", getField: () => "../CON:<paper>|\\title.. ",
      getAttachments: () => ids, ...extra };
  }
  return { root, app, service: new scope.SupplFiles(app), requests, copied,
    failures, symlinks, jsonWrites, citationLookups, write, item, parent };
}

test("files.js loads as CommonJS and as a standalone Zotero script", () => {
  assert.equal(Files, globalThis.SupplFiles);
  const scope = {};
  vm.runInNewContext(code, scope);
  assert.equal(typeof scope.SupplFiles.prototype.export, "function");
});

test("citekey export flattens ordinary files and history, continues failures, and preserves all sources", async t => {
  const f = await platform(t);
  const history = f.item(1, await f.write("local/old/same.csv", "old"), { record: record({ current: false }) });
  const current = f.item(2, await f.write("local/current/same.csv", "current"));
  const unmanaged = f.item(3, await f.write("local/raw/raw.NAME.csv", "raw"), { record: null });
  const repeated = f.item(4, await f.write("local/second/SAME.csv", "second"));
  const missing = f.item(5, path.join(f.root, "local/missing.csv"));
  const failed = f.item(6, await f.write("local/denied.csv", "denied"));
  const after = f.item(7, await f.write("local/after.csv", "after"));
  f.failures.add(failed.getFilePath());
  const target = path.join(f.root, "export");
  await f.write("export/same.csv", "existing target");
  const parent = f.parent([history.id, current.id, unmanaged.id, repeated.id, missing.id, failed.id, after.id]);
  const result = await f.service.export([parent, parent], target);
  assert.equal(result.copied.length, 5);
  assert.equal(result.missing.length, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.parents.length, 1);
  const parentDir = path.join(target, parent.citekey);
  assert.equal(result.parents[0].directory, parentDir);
  assert.equal(result.parents[0].citekey, parent.citekey);
  assert.equal(result.directory, parentDir);
  assert.deepEqual(f.citationLookups, [parent.id]);
  assert.equal(result.copied.find(entry => entry.itemID === current.id).destination, path.join(parentDir, "same.csv"));
  for (const collision of [history, repeated]) {
    const exported = result.copied.find(entry => entry.itemID === collision.id);
    assert.equal(path.dirname(exported.destination), parentDir);
    assert.match(path.basename(exported.destination), /^same-\d+\.csv$/i);
    assert.equal(exported.filename, collision.attachmentFilename);
  }
  assert.equal(new Set(result.copied.map(entry => entry.destination.toLowerCase())).size, result.copied.length);
  assert.equal(result.copied.find(entry => entry.itemID === unmanaged.id).destination, path.join(parentDir, "raw.NAME.csv"));
  assert.equal(result.missing[0].itemKey, missing.key);
  assert.equal(result.missing[0].filename, "missing.csv");
  assert.equal(result.errors[0].itemKey, failed.key);
  assert.equal(result.copied.find(entry => entry.itemID === history.id).metadata.current, false);
  for (const entry of [...result.copied, ...result.missing, ...result.errors]) {
    assert.equal(Object.hasOwn(entry, "sourceURL"), false);
  }
  assert.equal(await io.readFile(path.join(target, "same.csv"), "utf8"), "existing target");
  assert.deepEqual((await io.readdir(target)).sort(), [parent.citekey, "same.csv"].sort());
  const names = await io.readdir(parentDir);
  assert.ok(!names.includes("versions"));
  assert.ok(!names.includes("manifest.json"));
  assert.equal(names.length, result.copied.length);
  assert.equal(f.jsonWrites.length, 0);
  for (const entry of result.copied) {
    assert.equal(path.dirname(entry.destination), parentDir);
    assert.equal(entry.filename, path.basename(entry.sourcePath));
    assert.deepEqual(await io.readFile(entry.sourcePath), await io.readFile(entry.destination));
    const relative = path.relative(result.directory, entry.destination);
    assert.ok(relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
  }
  assert.ok(f.copied.every(copy => copy.options.noOverwrite === true));
  const copyCount = f.copied.length;
  const again = await f.service.export([parent], target);
  assert.equal(again.directory, result.directory);
  assert.equal(again.copied.length, 5);
  assert.equal(f.copied.length, copyCount);
  assert.ok(again.copied.every(entry => entry.reused === true));
  assert.deepEqual((await io.readdir(parentDir)).sort(), names.sort());
  assert.equal(await io.readFile(current.getFilePath(), "utf8"), "current");
});

test("citekey export skips regex-excluded files without accessing them or counting them as missing", async t => {
  const f = await platform(t);
  f.app.excludePatterns = "MinerU.*\\.zip$";
  const cache = f.item(1, await f.write("local/[LLM for Zotero] MinerU cache example.zip", "cache"));
  const missingCache = f.item(2, path.join(f.root, "MinerU missing.ZIP"), { record: null });
  const ordinary = f.item(3, await f.write("local/other.zip", "ordinary"), { record: null });
  for (const excluded of [cache, missingCache]) {
    excluded.getFilePath = excluded.getFilePathAsync = () => assert.fail("Excluded files must not be accessed");
  }
  const result = await f.service.export([f.parent([1, 2, 3])], path.join(f.root, "export"));
  assert.deepEqual(Array.from(result.copied, entry => entry.itemID), [ordinary.id]);
  assert.equal(result.missing.length, 0);
  assert.equal(result.errors.length, 0);
  assert.equal(await io.readFile(path.join(f.root, "local", cache.attachmentFilename), "utf8"), "cache");
});

test("citekey export preserves different destination bytes and reuses an identical earlier copy", async t => {
  const f = await platform(t);
  const source = await f.write("local/data.csv", "source data");
  const attachment = f.item(1, source);
  const parent = f.parent([attachment.id]);
  const existing = await f.write("export/" + parent.citekey + "/data.csv", "different destination data");
  const unrelated = await f.write("export/" + parent.citekey + "/notes.txt", "user notes");
  const target = path.join(f.root, "export");
  const first = await f.service.export([parent], target);
  assert.equal(first.copied.length, 1);
  assert.equal(first.errors.length, 0);
  assert.equal(path.dirname(first.copied[0].destination), path.dirname(existing));
  assert.notEqual(first.copied[0].destination, existing);
  assert.equal(await io.readFile(first.copied[0].destination, "utf8"), "source data");
  assert.equal(await io.readFile(existing, "utf8"), "different destination data");
  assert.equal(await io.readFile(unrelated, "utf8"), "user notes");
  const copied = f.copied.length;
  const second = await f.service.export([parent], target);
  assert.equal(second.copied[0].destination, first.copied[0].destination);
  assert.equal(second.copied[0].reused, true);
  assert.equal(f.copied.length, copied);
  assert.equal(await io.readFile(source, "utf8"), "source data");
  assert.deepEqual((await io.readdir(target)).sort(), [parent.citekey]);
  assert.equal(f.jsonWrites.length, 0);
});

test("multiple citekeys use sibling folders and a missing citekey does not stop other parents", async t => {
  const f = await platform(t);
  const first = f.item(1, await f.write("local/one/data.csv", "one"));
  const second = f.item(2, await f.write("local/two/data.csv", "two"));
  const alpha = f.parent([first.id], { id: 101, key: "PARENT01", citekey: "Alpha2026" });
  const beta = f.parent([second.id], { id: 102, key: "PARENT02", citekey: "Beta2026" });
  const noKey = f.parent([], { id: 103, key: "PARENT03", citekey: null });
  const target = path.join(f.root, "export");
  const result = await f.service.export([noKey, alpha, beta, alpha], target);
  assert.equal(result.directory, target);
  assert.equal(result.parents.length, 2);
  assert.equal(result.copied.length, 2);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].parentKey, noKey.key);
  assert.match(result.errors[0].reason, /citekey/);
  assert.deepEqual(f.citationLookups, [noKey.id, alpha.id, beta.id]);
  assert.deepEqual((await io.readdir(target)).sort(), [alpha.citekey, beta.citekey].sort());
  assert.equal(await io.readFile(path.join(target, alpha.citekey, "data.csv"), "utf8"), "one");
  assert.equal(await io.readFile(path.join(target, beta.citekey, "data.csv"), "utf8"), "two");
  assert.equal(f.jsonWrites.length, 0);
});

test("stored HTML snapshots include nested resources and report skipped links without stopping other resources", async t => {
  const f = await platform(t);
  const source = await f.write("storage/snapshot/page.html", '<img src="assets/picture.png">');
  const image = await f.write("storage/snapshot/assets/picture.png", "image");
  const style = await f.write("storage/snapshot/assets/style.css", "body{}");
  const externalLink = await f.write("storage/snapshot/assets/outside/secret.txt", "external secret");
  f.symlinks.add(path.dirname(externalLink));
  const attachment = f.item(1, source, { attachmentContentType: "text/html", stored: true });
  const result = await f.service.export([f.parent([attachment.id])], path.join(f.root, "export"));
  assert.equal(result.copied.length, 1);
  assert.equal(result.copied[0].partial, true);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].reason, /symbolic link/i);
  const output = path.dirname(result.copied[0].destination);
  assert.equal(path.dirname(output), path.join(f.root, "export", "Suppl2026"));
  assert.ok(path.basename(output).startsWith("page"));
  assert.equal(await io.readFile(path.join(output, "assets/picture.png"), "utf8"), "image");
  assert.equal(await io.readFile(path.join(output, "assets/style.css"), "utf8"), "body{}");
  assert.ok(!fs.existsSync(path.join(output, "assets/outside/secret.txt")));
  assert.ok(f.copied.some(copy => copy.source === image));
  assert.ok(f.copied.some(copy => copy.source === style));
});

test("linked HTML copies only actual local resources, follows CSS imports once, and reports outside/missing/link references", async t => {
  const f = await platform(t);
  const html = `<!doctype html><link rel=stylesheet href="styles/main.css?rev=1&amp;v=2">
    <a href="private.csv">not a resource</a><img src=assets/picture.png>
    <img srcset="assets/picture.png 1x, assets/picture-2.png 2x"><img src="assets/a&amp;b.png">
    <img src="../outside/secret.txt"><img src="assets/missing.png"><img src="assets/link/secret.txt">
    <img src="https://example.invalid/image.png"><img src="data:image/png;base64,AAAA">
    <script src="app.js"></script><script>const example = '<img src="private.csv">';</script>
    <div style="background:url('assets/icon.svg')"></div><iframe src="frames/child.html"></iframe>`;
  const source = await f.write("linked/page.html", html);
  const resources = {
    "styles/main.css": `@import url('nested.css'); body { background: url('../assets/bg image.png'); }`,
    "styles/nested.css": `@import 'main.css';`,
    "assets/picture.png": "image", "assets/picture-2.png": "image2", "assets/a&b.png": "entity",
    "assets/bg image.png": "background", "assets/icon.svg": "<svg/>", "app.js": "console.log('ok')",
    "frames/child.html": '<img src="../assets/picture.png">',
  };
  for (const [relative, bytes] of Object.entries(resources)) await f.write("linked/" + relative, bytes);
  await f.write("linked/private.csv", "private material");
  await f.write("outside/secret.txt", "outside secret");
  const linkedResource = await f.write("linked/assets/link/secret.txt", "link secret");
  f.symlinks.add(path.dirname(linkedResource));
  const attachment = f.item(1, source, { record: null, attachmentContentType: "text/html" });
  const result = await f.service.export([f.parent([attachment.id])], path.join(f.root, "export"));
  assert.equal(result.copied.length, 1);
  assert.equal(result.copied[0].partial, true);
  assert.equal(result.errors.length, 3);
  assert.ok(result.errors.some(entry => /outside/.test(entry.reason)));
  assert.ok(result.errors.some(entry => /symbolic link/i.test(entry.reason)));
  const output = path.dirname(result.copied[0].destination);
  assert.equal(path.dirname(output), path.join(f.root, "export", "Suppl2026"));
  assert.ok(path.basename(output).startsWith("page"));
  for (const [relative, bytes] of Object.entries(resources)) {
    assert.equal(await io.readFile(path.join(output, relative), "utf8"), bytes);
  }
  assert.ok(!fs.existsSync(path.join(output, "private.csv")));
  assert.ok(!fs.existsSync(path.join(output, "assets/link/secret.txt")));
  assert.equal(result.copied[0].resources.length, Object.keys(resources).length);
  assert.equal(f.requests.length, 0);
});

test("symlinked sources and target folders are rejected and exports create no manifest", async t => {
  const f = await platform(t);
  const source = await f.write("linked/data.csv", "a,b\n1,2\n");
  const attachment = f.item(1, source);
  f.symlinks.add(path.dirname(source));
  const result = await f.service.export([f.parent([attachment.id])], path.join(f.root, "export"));
  assert.equal(result.copied.length, 0);
  assert.equal(result.errors.length, 1);
  f.symlinks.delete(path.dirname(source));
  f.symlinks.add(path.join(f.root, "export"));
  await assert.rejects(f.service.export([f.parent([attachment.id])], path.join(f.root, "export")), /symbolic link/i);
  f.symlinks.clear();
  f.symlinks.add(path.join(f.root, "export", "Suppl2026"));
  const rejectedParent = await f.service.export([f.parent([attachment.id])], path.join(f.root, "export"));
  assert.equal(rejectedParent.copied.length, 0);
  assert.equal(rejectedParent.errors.length, 1);
  f.symlinks.clear();
  const completed = await f.service.export([f.parent([attachment.id])], path.join(f.root, "export"));
  assert.equal(completed.copied.length, 1);
  assert.equal(completed.errors.length, 0);
  assert.equal(f.jsonWrites.length, 0);
  assert.deepEqual(await io.readdir(completed.directory), ["data.csv"]);
});

test("snapshots with the same HTML filename keep their own conflicting resource bytes", async t => {
  for (const stored of [true, false]) {
    await t.test(stored ? "stored snapshots" : "linked snapshots", async t => {
      const f = await platform(t);
      const html = '<html><link rel="stylesheet" href="assets/style.css"><img src="assets/image.svg"></html>';
      const oldSource = await f.write("snapshots/old/page.html", html);
      const newSource = await f.write("snapshots/new/page.html", html);
      const oldImage = await f.write("snapshots/old/assets/image.svg", "old image");
      const newImage = await f.write("snapshots/new/assets/image.svg", "new image");
      for (const version of ["old", "new"]) {
        await f.write("snapshots/" + version + "/assets/style.css", 'body { background: url("image.svg"); }');
      }
      const old = f.item(1, oldSource, { stored, attachmentContentType: "text/html", record: record({ current: false }) });
      const current = f.item(2, newSource, { stored, attachmentContentType: "text/html" });
      const parent = f.parent([old.id, current.id]);
      const target = path.join(f.root, "export");
      const result = await f.service.export([parent], target);
      assert.equal(result.errors.length, 0, JSON.stringify(result.errors));
      assert.equal(result.copied.length, 2);
      assert.ok(result.copied.every(entry => !entry.partial));
      const directories = new Set(result.copied.map(entry => path.dirname(entry.destination)));
      assert.equal(directories.size, 2);
      for (const entry of result.copied) {
        const output = path.dirname(entry.destination);
        assert.equal(path.dirname(output), path.join(target, parent.citekey));
        assert.ok(path.basename(output).startsWith("page"));
        assert.equal(path.basename(entry.destination), "page.html");
        assert.equal(await io.readFile(entry.destination, "utf8"), html);
        assert.equal(await io.readFile(path.join(output, "assets/image.svg"), "utf8"), entry.itemID === old.id ? "old image" : "new image");
        assert.equal(await io.readFile(path.join(output, "assets/style.css"), "utf8"), 'body { background: url("image.svg"); }');
        assert.equal(await io.readFile(entry.sourcePath, "utf8"), html);
      }
      assert.equal(await io.readFile(oldImage, "utf8"), "old image");
      assert.equal(await io.readFile(newImage, "utf8"), "new image");
      assert.deepEqual(await io.readdir(target), [parent.citekey]);
      assert.equal(f.jsonWrites.length, 0);
      const exportedHashes = await Promise.all(result.copied.map(entry => f.service.hash(entry.destination)));
      const second = await f.service.export([parent], target);
      assert.equal(second.errors.length, 0, JSON.stringify(second.errors));
      assert.equal(second.copied.length, 2);
      assert.equal(second.directory, result.directory);
      assert.deepEqual(await Promise.all(result.copied.map(entry => f.service.hash(entry.destination))), exportedHashes);
    });
  }
});

test("exporting into a stored snapshot directory cannot recursively copy the export into itself", async t => {
  const f = await platform(t);
  const source = await f.write("storage/page.html", '<img src="assets/image.png">');
  const image = await f.write("storage/assets/image.png", "original image");
  const attachment = f.item(1, source, { stored: true, attachmentContentType: "text/html" });
  const result = await f.service.export([f.parent([attachment.id])], path.dirname(source));
  assert.equal(result.copied.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].reason, /source directory/);
  assert.equal(f.copied.length, 0);
  assert.equal(await io.readFile(image, "utf8"), "original image");
});

test("F2: exporting different versions in either order never clobbers data or re-copies identical files", async t => {
  const f = await platform(t), target = path.join(f.root, "export");
  for (const n of [2, 4, 7]) {
    const ids = Array.from({ length: n }, (_, i) => i + 1), citekey = `Paper${n}`;
    const existing = await f.write(`export/${citekey}/data.csv`, "user");
    for (const id of ids) f.item(id, await f.write(`local/${id}/data.csv`, `v${id}`), {
      record: record({ version: id, current: id === n }) });
    for (const order of [ids, [...ids].reverse()]) {
      const before = f.copied.length;
      const result = await f.service.export([f.parent(order, { citekey })], target);
      assert.equal(result.copied.length, n);
      assert.equal(f.copied.length - before, order === ids ? n : 0);
      for (const { itemID, destination } of result.copied) {
        assert.equal(path.dirname(destination), path.dirname(existing));
        assert.equal(await io.readFile(destination, "utf8"), `v${itemID}`);
      }
      assert.equal(await io.readFile(existing, "utf8"), "user");
    }
  }
});
