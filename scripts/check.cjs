"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const root = path.resolve(__dirname, "..");
const read = name => fs.readFileSync(path.join(root, name));
const manifest = JSON.parse(read("addon/manifest.json"));
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const { id, update_url, strict_min_version, strict_max_version } = manifest.applications.zotero;
const { version } = manifest;
const repo = "pasiooooo/zotero-suppl";
assert.match(version, /^\d+\.\d+\.\d+$/);
for (const entry of [pkg, lock, lock.packages[""]]) assert.equal(entry.version, version, "Version mismatch");
assert.match(id, /^[^@\s]+@[^@\s]+$/, "Expected a Zotero add-on ID");
assert.equal(manifest.homepage_url, `https://github.com/${repo}`);
assert.equal(update_url, `https://raw.githubusercontent.com/${repo}/main/update.json`);
assert.equal(strict_min_version, "10.0.7");
assert.equal(strict_max_version, "11.*");

function check(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) check(file);
    else if (/\.(?:js|cjs)$/.test(file)) {
      const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
      if (result.status !== 0) throw new Error(result.error?.message || result.stderr || "JavaScript check failed");
    }
  }
}

const mode = process.argv[2];
if (!mode) {
  for (const dir of ["addon", "scripts", "test"]) check(path.join(root, dir));
  console.log("JavaScript syntax and plugin metadata passed");
} else {
  assert.ok(["--verify-update", "--write-update"].includes(mode), "Unknown option");
  const name = `zotero-suppl-${version}.xpi`;
  const digest = createHash("sha256").update(read(`dist/${name}`)).digest("hex");
  assert.equal(read("dist/SHA256SUMS").toString(), `${digest}  ${name}\n`);
  const release = {
    version,
    update_link: `${manifest.homepage_url}/releases/download/v${version}/${name}`,
    update_hash: `sha256:${digest}`,
    applications: { zotero: { strict_min_version, strict_max_version } },
  };
  const expected = { addons: { [id]: { updates: [release] } } };
  if (mode === "--write-update") {
    fs.writeFileSync(path.join(root, "update.json"), JSON.stringify(expected, null, 2) + "\n");
  }
  assert.deepEqual(JSON.parse(read("update.json")), expected, "Stale update.json. Rebuild and run node scripts/check.cjs --write-update");
  console.log(`Verified update.json and SHA256SUMS against ${name}`);
}
