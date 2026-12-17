"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const addon = path.join(__dirname, "..", "addon");

test("material management does not contact attachment servers, capture download origins or run scheduled checks", () => {
  const files = fs.readdirSync(addon, { recursive: true }).filter(name => name.endsWith(".js"));
  const remote = /Zotero\.HTTP\b|\bfetch\s*\(|\bXMLHttpRequest\b|Zone\.Identifier|ZoneTransfer|HostUrl|SupplSources|update-cache\.json|dailyUpdates|updateIntervalDays|scheduleUpdateCheck|saveNewVersion|importFromFile/;
  for (const file of files) {
    const code = fs.readFileSync(path.join(addon, file), "utf8");
    assert.equal(code.match(remote)?.[0], undefined, file);
  }
  const { applications } = JSON.parse(fs.readFileSync(path.join(addon, "manifest.json"), "utf8"));
  assert.equal(applications.zotero.update_url, "https://raw.githubusercontent.com/pasiooooo/zotero-suppl/main/update.json");
});
