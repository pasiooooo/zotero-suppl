"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Model = require("../addon/content/model.js");

const material = n => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const attachment = n => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const record = (fields = {}) => ({
  materialId: material(1),
  attachmentUid: attachment(1),
  role: "SUPPLEMENT",
  index: 1,
  version: 1,
  current: true,
  numbered: false,
  ...fields,
});

test("the model loads in CommonJS and as a dependency-free browser script", () => {
  assert.equal(globalThis.SupplModel, Model);
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../addon/content/model.js"), "utf8"), sandbox);
  assert.equal(typeof sandbox.SupplModel.filenameFor, "function");
  assert.equal(sandbox.SupplModel.titleFor(record({ role: "MAIN" })), "main");
});

test("sync metadata round-trips within the Zotero tag length limit", () => {
  for (const role of Model.ROLES) {
    const original = record({ role, index: Number.MAX_SAFE_INTEGER, version: Number.MAX_SAFE_INTEGER });
    const encoded = Model.encodeMetadata(original);
    assert.ok(encoded.startsWith("suppl/v1:"));
    assert.equal(encoded, encoded.toLowerCase());
    assert.ok(encoded.length < 255);
    assert.deepEqual(Model.readMetadata([{ tag: "supplement" }, { tag: encoded, type: 0 }]), original);
    assert.deepEqual(Model.readMetadata([encoded, encoded]), original);
  }
  assert.equal(Model.readMetadata(["ordinary-tag", "ZotAssets: main"]), null);
});

test("classification tag removal covers current and legacy labels but preserves checksums and user tags", () => {
  for (const tag of [Model.encodeMetadata(record()), Model.encodeMetadata(record()).replace("suppl/", "zotero-suppl:"),
    "suppl/supplement", "suppl/PR", "suppl/misc", "zotero-suppl:SUPPLEMENT", "材料：补充材料", "材料：其他",
    Model.SUFFIX_TAG + Model.encodeSuffix("_SM"), "zotero-suppl:filename-suffix:_SM"]) {
    assert.equal(Model.isClassificationTag(tag), true, tag);
  }
  for (const tag of ["my-label", "suppl/sha256:" + "a".repeat(64), "zotero-suppl:sha256:" + "a".repeat(64), "suppl/custom-label"]) {
    assert.equal(Model.isClassificationTag(tag), false, tag);
  }
});

test("legacy tags migrate to lowercase suppl metadata and custom suffix evidence stays ASCII lowercase", () => {
  const value = record();
  const tag = Model.encodeMetadata(value);
  const legacy = tag.replace("suppl/", "zotero-suppl:").replace(":supplement:", ":SUPPLEMENT:");
  assert.deepEqual(Model.readMetadata([legacy, "材料：补充材料"]), value);
  const encoded = Model.SUFFIX_TAG + Model.encodeSuffix("_SM中文");
  assert.match(encoded, /^[\x20-\x7e]+$/);
  assert.equal(encoded, encoded.toLowerCase());
  assert.deepEqual(Model.readMetadata([tag, "suppl/supplement", encoded]), { ...value, filenameSuffix: "_SM中文" });
});

test("custom suffix changes strip the applied marker, keep stable ordinals and preserve external basenames", () => {
  const value = record({ numbered: true });
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT-01.pdf", value, { suffix: "_SM" }), "Paper_SM-01.pdf");
  const old = { ...value, filenameSuffix: "_SM" };
  assert.equal(Model.filenameFor("New external title_SM-01_2.pdf", old, { suffix: "[extra]" }), "New external title_2[extra]-01.pdf");
  assert.equal(Model.filenameFor("Paper_SM-01.pdf", old), "Paper_SUPPLEMENT-01.pdf");
  assert.equal(Model.filenameFor("Loss.pdf", value, { suffix: "s" }), "Losss-01.pdf");
  assert.equal(Model.filenameFor("Findings_SM_SM-01.pdf", old, { suffix: "_SI" }), "Findings_SM_SI-01.pdf");
  assert.equal(Model.filenameFor("Findings_SM_SM-01.pdf", old, { suffix: "_SM" }), "Findings_SM_SM-01.pdf");
  for (const suffix of ["../outside", "_SM?", "_SM.", "\n_SM", "a".repeat(81)]) assert.throws(() => Model.normalizeSuffix(suffix));
});

test("metadata rejects invalid fields and damaged or conflicting machine tags", () => {
  for (const fields of [
    { materialId: "not-a-uuid" }, { attachmentUid: "" }, { role: "PDF" },
    { index: 0 }, { index: 1.5 }, { version: -1 }, { version: Infinity },
    { current: 1 }, { numbered: "false" },
  ]) {
    assert.throws(() => Model.encodeMetadata(record(fields)), /metadata/i);
  }
  const tag = Model.encodeMetadata(record());
  assert.throws(() => Model.readMetadata([tag, Model.encodeMetadata(record({ current: false }))]), /conflict/i);
  assert.throws(() => Model.readMetadata([tag, "zotero-suppl:v1:broken"]), /metadata/i);
  assert.throws(() => Model.readMetadata(["zotero-suppl:v99:anything"]), /metadata/i);
  assert.throws(() => Model.readMetadata([tag, "suppl/unknown"]), /unsupported/i);
  assert.throws(() => Model.readMetadata([`${tag}:extra`]), /metadata/i);
  assert.throws(() => Model.readMetadata([tag.replace(":supplement:1:1:", ":supplement:01:1:")]), /metadata/i);
  assert.throws(() => Model.readMetadata([`zotero-suppl:${"x".repeat(255)}`]), /length/i);
});

test("independent checksum tags do not hide conflicting attachment metadata", () => {
  const tag = Model.encodeMetadata(record());
  const sha = `zotero-suppl:sha256:${"a".repeat(64)}`;
  assert.deepEqual(Model.readMetadata([sha, tag]), record());
  assert.equal(Model.readMetadata([sha]), null);
  assert.throws(() => Model.readMetadata(["zotero-suppl:sha256:bad", tag]), /checksum/i);
  assert.throws(() => Model.readMetadata([sha, `zotero-suppl:sha256:${"b".repeat(64)}`, tag]), /conflict/i);
});

test("titles distinguish archived versions while MAIN always has a short current title", () => {
  assert.equal(Model.titleFor(record()), "supplement");
  assert.equal(Model.titleFor(record({ numbered: true, index: 2 })), "supplement-02");
  assert.equal(Model.titleFor(record({ numbered: true, index: 101, current: false, version: 3 })), "supplement-101 (v3)");
  assert.equal(Model.titleFor(record({ role: "MAIN", numbered: true, index: 5, version: 2 })), "main");
  assert.equal(Model.titleFor(record({ role: "MAIN", current: false })), "main (v1)");
});

test("MISC keeps the OTHER role identity while using the new readable names", () => {
  const misc = record({ role: "OTHER", numbered: true, index: 2 });
  assert.ok(Model.ROLES.includes("OTHER"));
  assert.equal(Model.TYPES.find(type => type.role === "OTHER").label, "杂项");
  assert.equal(Model.TYPES.find(type => type.role === "OTHER").icon, "other", "The existing SVG symbol remains the icon key");
  assert.equal(Model.titleFor(misc), "misc-02");
  assert.equal(Model.defaultSuffix("OTHER"), "_MISC");
  assert.equal(Model.filenameFor("Paper_OTHER-02.pdf", misc), "Paper_MISC-02.pdf");
  assert.equal(Model.filenameFor("Paper_MISC-02.pdf", misc), "Paper_MISC-02.pdf");
  for (const hint of ["MISC", "misc", "OTHER", "other"]) {
    assert.equal(Model.classify({ filename: "unknown.pdf", roleHint: hint }), null, hint);
  }
  for (const filename of ["Paper_OTHER.pdf", "Paper_other.pdf", "Paper_MISC.pdf", "Paper_misc.pdf"]) {
    assert.equal(Model.classify({ filename }), null, filename);
  }
  const encoded = Model.encodeMetadata(misc);
  assert.match(encoded, /:other:/, "Machine metadata retains the existing role identifier");
  assert.deepEqual(Model.readMetadata([encoded]), misc);
  assert.deepEqual(Model.readMetadata([encoded, "suppl/misc"]), misc, "The new readable type tag coexists with OTHER metadata");
  assert.deepEqual(Model.readMetadata([encoded, "suppl/other"]), misc, "The legacy readable type tag remains accepted");
  assert.deepEqual(Model.readMetadata([encoded, "zotero-suppl:misc"]), misc, "Legacy-prefix MISC readable tags are normalized");
});

test("file naming is idempotent, switches old roles, and handles attachmentTitle templates", () => {
  for (const role of Model.ROLES) {
    const current = record({ role, numbered: true, index: 2 });
    const expected = role === "MAIN" ? "paper.PDF" : role === "OTHER" ? "paper_MISC-02.PDF" : `paper_${role}-02.PDF`;
    assert.equal(Model.filenameFor("paper.PDF", current), expected);
    assert.equal(Model.filenameFor(expected, current), expected);
    assert.equal(Model.filenameFor("paper_CODE-07_SUPPLEMENT-01.PDF", current), expected);
    assert.equal(Model.filenameFor("paper - supplement-01.PDF", current), expected);
    assert.equal(Model.filenameFor("paper (supplement-01 (v1)).PDF", current), expected);
    assert.equal(Model.filenameFor("paper_main.PDF", current), expected);
  }
  assert.equal(Model.filenameFor("paper_DATA.csv", record({ role: "DATA" })), "paper_DATA.csv");
  assert.equal(Model.filenameFor("paper", record()), "paper_SUPPLEMENT");
});

test("native filename collision numbers stay in the base before the final material marker", () => {
  const numbered = Object.freeze(record({ numbered: true, index: 1, version: 3 }));
  for (const [input, expected] of [
    ["Paper_SUPPLEMENT-01_1.pdf", "Paper_1_SUPPLEMENT-01.pdf"],
    ["Paper_SUPPLEMENT-01_12.PDF", "Paper_12_SUPPLEMENT-01.PDF"],
    ["Paper_SUPPLEMENT_1.pdf", "Paper_1_SUPPLEMENT-01.pdf"],
    ["Paper_SUPPLEMENT-01_1_2.pdf", "Paper_1_2_SUPPLEMENT-01.pdf"],
    ["Paper_CODE-03_SUPPLEMENT-01_1.pdf", "Paper_1_SUPPLEMENT-01.pdf"],
    ["Paper_SUPPLEMENT-01_1_CODE-03_2.pdf", "Paper_1_2_SUPPLEMENT-01.pdf"],
  ]) {
    assert.equal(Model.filenameFor(input, numbered), expected, input);
    assert.equal(Model.filenameFor(expected, numbered), expected, `idempotence: ${expected}`);
  }
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT_1.pdf", record()), "Paper_1_SUPPLEMENT.pdf");
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT-01_1.pdf", record({ role: "DATA", numbered: true, index: 7 })), "Paper_1_DATA-07.pdf");
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT-01_1.pdf", record({ role: "MAIN" })), "Paper_1.pdf");
  for (const stem of ["Paper_SUPPLEMENT-method_1", "Paper_supplementary_1", "Paper_SUPPLEMENT-01_1a"]) {
    assert.equal(Model.filenameFor(`${stem}.pdf`, numbered), `${stem}_SUPPLEMENT-01.pdf`);
  }
  assert.equal(numbered.index, 1);
  assert.equal(numbered.version, 3);
  assert.equal(Model.titleFor(numbered), "supplement-01");
});

test("native spaced filename collision numbers stay before the final material marker", () => {
  const current = Object.freeze(record({ numbered: true }));
  for (const [input, expected] of [
    ["Paper_SUPPLEMENT-01 2.pdf", "Paper 2_SUPPLEMENT-01.pdf"],
    ["Paper_SUPPLEMENT-01 12.PDF", "Paper 12_SUPPLEMENT-01.PDF"],
    ["Paper_SUPPLEMENT 2.pdf", "Paper 2_SUPPLEMENT-01.pdf"],
    ["Paper_SUPPLEMENT-01_1 2.pdf", "Paper_1 2_SUPPLEMENT-01.pdf"],
  ]) {
    assert.equal(Model.filenameFor(input, current), expected, input);
    assert.equal(Model.filenameFor(expected, current), expected, `idempotence: ${expected}`);
  }
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT 2.pdf", record()), "Paper 2_SUPPLEMENT.pdf");
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT-01 2.pdf", record({ role: "MAIN" })), "Paper 2.pdf");
  for (const stem of ["Paper_SUPPLEMENT-method 2", "Paper_supplementary 2", "Paper_SUPPLEMENT-01 2a"]) {
    assert.equal(Model.filenameFor(`${stem}.pdf`, current), `${stem}_SUPPLEMENT-01.pdf`);
  }
});

test("ZotAssets migration retains each original role and only strips complete trailing markers", () => {
  const legacy = {
    main_pdf: "MAIN", SUPPLEMENT: "SUPPLEMENT", data: "DATA", code: "CODE", figure: "FIGURE",
    translation: "TRANSLATION", scan: "SCAN", published: "PUBLISHED", accepted_ms: "ACCEPTEDMS",
    preprint: "PREPRINT", other: "OTHER",
  };
  for (const [hint, role] of Object.entries(legacy)) {
    assert.ok(Model.ROLES.includes(role));
    assert.equal(Model.classify({ filename: "unknown.pdf", roleHint: hint }), role === "OTHER" ? null : role);
    assert.equal(Model.classify({ filename: "unknown.pdf", roleHint: hint.toUpperCase() }), role === "OTHER" ? null : role);
    const current = record({ role });
    const expected = role === "MAIN" ? "paper.pdf" : role === "OTHER" ? "paper_MISC.pdf" : `paper_${role}.pdf`;
    assert.equal(Model.filenameFor(`paper [${hint}].pdf`, current), expected);
    assert.equal(Model.filenameFor(`paper [${hint}]_DATA.pdf`, current), expected);
    assert.equal(Model.filenameFor(expected, current), expected);
  }
  assert.equal(Model.filenameFor("paper [Main].pdf", record()), "paper_SUPPLEMENT.pdf");
  assert.equal(Model.filenameFor("paper [Accepted MS].pdf", record()), "paper_SUPPLEMENT.pdf");
  assert.equal(Model.filenameFor("Translation of a scan [unrelated].pdf", record()), "Translation of a scan [unrelated]_SUPPLEMENT.pdf");
  assert.equal(Model.filenameFor("The [Supplement] hypothesis.pdf", record()), "The [Supplement] hypothesis_SUPPLEMENT.pdf");
});

test("file naming preserves normal title words and refuses paths or illegal filenames", () => {
  const current = record();
  for (const stem of ["The main effect", "A supplement to the theory", "Data driven models", "supplemental", "paper_SUPPLEMENT-analysis", "paper_data-model"]) {
    assert.equal(Model.filenameFor(`${stem}.pdf`, current), `${stem}_SUPPLEMENT.pdf`);
  }
  for (const name of ["", " ", ".", "..", "folder/paper.pdf", "folder\\paper.pdf", "C:paper.pdf", "bad?.pdf", "bad\u0000.pdf", "paper.pdf ", "paper.", "CON.pdf", "LPT1.csv", "_SUPPLEMENT.pdf"]) {
    assert.throws(() => Model.filenameFor(name, current), /filename/i);
  }
  assert.throws(() => Model.filenameFor(`${"x".repeat(250)}.pdf`, current), /filename/i);
});

test("explicit role hints outrank filenames, extensions and MIME", () => {
  assert.equal(Model.classify({ roleHint: "MAIN", filename: "supplement.csv", contentType: "image/png" }), "MAIN");
  assert.equal(Model.classify({ roleHint: "Supplementary Material", filename: "paper.pdf" }), "SUPPLEMENT");
  assert.equal(Model.classify({ roleHint: "数据集", filename: "paper.pdf" }), "DATA");
  assert.equal(Model.classify({ roleHint: "other", filename: "slides.pptx" }), "SLIDES");
  assert.equal(Model.classify({ roleHint: "supplement-02 (v1)", filename: "paper.pdf" }), "SUPPLEMENT");
});

test("peer review and bibliography names, hints and formats use PR and BIB markers", () => {
  for (const [role, names] of [
    ["PR", ["PR", "Peer Review", "Peer_Review", "Peer-Review"]],
    ["BIB", ["BIB", "Bibliography", "Biblography"]],
  ]) {
    assert.ok(Model.ROLES.includes(role));
    for (const name of names) {
      assert.equal(Model.classify({ roleHint: name }), role);
      assert.equal(Model.classify({ title: name }), role);
      for (const filename of [`${name}.pdf`, `Paper_${name}-01.pdf`, `Paper [${name}].pdf`]) {
        assert.equal(Model.classify({ filename }), role, filename);
        if (filename.startsWith("Paper")) assert.equal(Model.filenameFor(filename, record({ role })), `Paper_${role}.pdf`);
      }
    }
    const value = record({ role });
    assert.equal(Model.titleFor(value), role.toLowerCase());
    assert.equal(Model.defaultSuffix(role), "_" + role);
    assert.equal(Model.filenameFor(`Paper_${role}-01.pdf`, value), `Paper_${role}.pdf`);
    assert.deepEqual(Model.readMetadata([Model.encodeMetadata(value), "suppl/" + role.toLowerCase()]), value);
  }
  for (const filename of ["references.bib", "references.RIS", "references.enw"]) {
    assert.equal(Model.classify({ filename }), "BIB");
  }
  assert.equal(Model.classify({ filename: "The peer review process.pdf" }), null);
});

test("peer review PDF headings after license text outrank an unsaved MISC marker without guessing prose", () => {
  const license = Array.from({ length: 14 }, () => "Open Access license and anonymous reviewer attribution.").join("\n");
  for (const heading of ["Peer Review File", "Peer review reports", "Peer-Review History", "Peer Review", " Peer\tReview File: "]) {
    const text = license + "\n\n" + heading + "\nRole of Critical Stress in Quantifying the Magnitude of Fluid-Injection Triggered Earthquakes";
    assert.equal(Model.classify({ filename: "Yu_2024_MISC.pdf", title: "misc", contentType: "application/pdf", text }), "PR", heading);
    assert.equal(Model.classify({ filename: "download.pdf", title: "PDF", text }), "PR", heading);
    assert.equal(Model.classify({ filename: "paper_SUPPLEMENT.pdf", text }), "SUPPLEMENT", "Specific filename types are preserved");
    assert.equal(Model.classify({ filename: "download.pdf", roleHint: "OTHER", text }), "PR", "Misc is not an automatic classification");
  }
  for (const text of ["This study underwent peer review.", "Peer Review File is described in the methods.",
    "Reports of anonymous peer reviewers are licensed under CC BY.", "REVIEWER COMMENTS", "References\nPeer Review File citation"]) {
    assert.equal(Model.classify({ filename: "paper_MISC.pdf", title: "misc", text }), null, text);
  }
  assert.equal(Model.classify({ filename: "paper_MISC.pdf", text: "" }), null);
  assert.equal(Model.classify({ filename: "data.csv", text: "Peer Review File" }), "DATA");
});

test("type menus share a common-use order with manual-only Misc last", () => {
  assert.deepEqual(Model.ROLES, ["MAIN", "SUPPLEMENT", "PR", "DATA", "FIGURE", "CODE", "BIB",
    "TRANSLATION", "PREPRINT", "ACCEPTEDMS", "PUBLISHED", "SLIDES", "POSTER", "VIDEO", "SCAN", "OTHER"]);
  assert.deepEqual(Model.TYPES.map(type => type.role), Model.ROLES);
  assert.equal(Model.TYPES.at(-1).detection, "仅手动指定；未识别文件保持未分类");
});

test("empty filename suffix removes managed markers and custom suffixes without dropping native collision numbers", () => {
  const cleared = record({ numbered: false, filenameSuffix: "_SM" });
  for (const [name, expected] of [["Paper_SM-01.pdf", "Paper.pdf"], ["Paper_SM-02 (v3).pdf", "Paper.pdf"],
    ["Paper_SUPPLEMENT-01_2.pdf", "Paper_2.pdf"], ["Paper_MAIN.pdf", "Paper.pdf"]]) {
    assert.equal(Model.filenameFor(name, cleared, { suffix: "" }), expected);
  }
});

test("exclusion rules ignore blank lines, match filenames case-insensitively and reject invalid lines", () => {
  const rules = Model.parseExclusions(" \r\n MinerU.*\\.zip$ \r\n\n ^scratch\\. \n");
  assert.equal(rules.length, 2);
  for (const filename of ["[LLM for Zotero] MinerU cache example.zip", "mineru cache.ZIP", "scratch.txt"]) {
    assert.ok(rules.some(rule => rule.test(filename)), filename);
  }
  for (const filename of ["MinerU.pdf", "other.zip", "MinerU.zip.pdf"]) {
    assert.ok(!rules.some(rule => rule.test(filename)), filename);
  }
  assert.deepEqual(Model.parseExclusions(""), []);
  assert.throws(() => Model.parseExclusions("valid\n\n["), /3/);
  assert.throws(() => Model.parseExclusions(null), TypeError);
});

test("classification uses obvious names, known formats and strong headings", () => {
  const examples = [
    [{ filename: "paper_SUPPLEMENT-01.pdf" }, "SUPPLEMENT"],
    [{ filename: "Supporting Information.pdf" }, "SUPPLEMENT"],
    [{ filename: "supplementary_methods.pdf" }, "SUPPLEMENT"],
    [{ filename: "main.pdf" }, "MAIN"],
    [{ filename: "paper_POSTER.pdf" }, "POSTER"],
    [{ filename: "measurements.csv", contentType: "application/pdf" }, "DATA"],
    [{ filename: "measurement.h5" }, "DATA"],
    [{ filename: "talk.PPTX" }, "SLIDES"],
    [{ filename: "figure.svg" }, "FIGURE"],
    [{ filename: "recording.mp4" }, "VIDEO"],
    [{ filename: "analysis.py" }, "CODE"],
    [{ contentType: "text/csv; charset=utf-8" }, "DATA"],
    [{ contentType: "video/webm" }, "VIDEO"],
    [{ contentType: "image/jpeg" }, "FIGURE"],
    [{ contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }, "SLIDES"],
    [{ filename: "download.pdf", text: "Journal name\nSupporting Information\nMethods and tables" }, "SUPPLEMENT"],
    [{ filename: "download.pdf", title: "Supplementary information" }, "SUPPLEMENT"],
  ];
  for (const [input, expected] of examples) assert.equal(Model.classify(input), expected, JSON.stringify(input));
});

test("PDF paragraph headings survive wrapped labels, author prefixes and merged title text", () => {
  const parentTitle = "Measuring light patterns with a continuous-flow test rig";
  for (const text of [
    "Supporting Information " + parentTitle + " Experimental methods",
    "Supporting\nInformation\n" + parentTitle,
    "Cover page\fSupporting Information " + parentTitle,
    Array(12).fill("Author and affiliation").join("\n") + "\nSupplementary Materials: Experimental methods",
    parentTitle + " Jane Doe SUPPORTING INFORMATION Experimental methods",
  ]) assert.equal(Model.classify({ filename: "download.pdf", text, parentTitle }), "SUPPLEMENT", text);
  assert.equal(Model.classify({ filename: "download.pdf", text: "Peer Review File " + parentTitle }), "PR");
  assert.equal(Model.classify({ filename: "download.pdf", text: "Supporting Information is available on the publisher website." }), null);
});

test("main PDFs with labeled abstracts require parent evidence, not a unique file or incidental DOI", () => {
  const parentTitle = "Measuring light patterns with a continuous-flow test rig";
  const parentDOI = "10.5555/fixture.1a00003";
  const article = parentTitle.replace("continuous-flow", "continuous-\nflow") + "\nAuthors\nABSTRACT: We report reaction optimization.\nIntroduction";
  assert.equal(Model.classify({ filename: "download.pdf", text: article, parentTitle }), "MAIN");
  assert.equal(Model.classify({ filename: "download.pdf", text: "DOI: " + parentDOI + ".\nAbstract We report reaction optimization.", parentDOI: "https://doi.org/" + parentDOI }), "MAIN");
  assert.equal(Model.classify({ filename: "download.pdf", text: "10.5555/1234\n摘要：研究结果", parentDOI: "10.5555/1234" }), "MAIN");
  for (const text of [
    "Unrelated article\nAbstract We discuss related papers.\nReferences\n" + parentTitle,
    "10.5555/fixture.1a00003.s001\nAbstract Other document",
    parentTitle + "\nSupplementary Information\nAbstract Additional experiments",
    parentTitle + "\nPeer Review File\nAbstract quoted from the manuscript",
    parentTitle + "\nNo article structure",
  ]) assert.notEqual(Model.classify({ filename: "download.pdf", text, parentTitle, parentDOI }), "MAIN", text);
  assert.equal(Model.classify({ filename: "download.pdf", text: article }), null);
});

test("Long and short article headings identify MAIN without an Abstract label", () => {
  for (const input of [
    { parentTitle: "Tracking Reflections Across a Glass-Liquid Boundary in a Model Chamber",
      parentDOI: "10.5555/FixtureLetters.120.001234",
      text: "Tracking Reflections Across a Glass-Liquid Boundary in a Model Chamber\nAuthors and affiliations\n(Received 1 January 2020; published 1 April 2020)\nWe generated a sequence of test frames and measured the reflection angle at each marked position.\nDOI: 10.5555/FixtureLetters.120.001234" },
    { parentTitle: "Foldable sensor-grid prototypes", parentDOI: "10.5555/fixture.2020.115",
      text: "Foldable sensor-grid prototypes\nAuthors and affiliations\nOur test grid has flexible hinges between rows. Each row records a separate signal as the grid folds around a cylinder.\nARTICLES\nPUBLISHED ONLINE: 8 JUNE 2020 | DOI: 10.5555/FIXTURE.2020.115" },
  ]) {
    assert.doesNotMatch(input.text, /abstract/i);
    assert.equal(Model.classify({ filename: "download.pdf", ...input }), "MAIN", input.parentTitle);
  }
});

test("unlabeled articles require both parent identifiers on the first page before references", () => {
  const parentTitle = "Foldable sensor-grid prototypes", parentDOI = "10.5555/fixture.2020.115";
  const article = parentTitle + "\nAuthors\nWe report the design and delivery of flexible electronics.\nDOI: " + parentDOI;
  for (const text of [
    parentTitle + "\nAuthors\nWe report experimental results.",
    "Unrelated title\nAuthors\nDOI: " + parentDOI,
    parentTitle + "\nAuthors\nDOI: " + parentDOI + ".s001",
    parentTitle + "\nAuthors\nReferences\nDOI: " + parentDOI,
    "Unrelated title\nAbstract We cite a related paper.\nReferences\n" + parentTitle + " DOI: " + parentDOI,
    "Cover page\f" + article,
    parentTitle + "\nAuthors\fDOI: " + parentDOI,
  ]) assert.equal(Model.classify({ filename: "download.pdf", text, parentTitle, parentDOI }), null, text);
  assert.equal(Model.classify({ filename: "download.pdf", text: article, parentTitle: "A different paper title", parentDOI }), null);
  assert.equal(Model.classify({ filename: "download.pdf", text: article, parentTitle, parentDOI: "10.5555/other" }), null);
  for (const [heading, expected] of [["Supporting Information", "SUPPLEMENT"], ["Peer Review File", "PR"]]) {
    assert.equal(Model.classify({ filename: "download.pdf", text: heading + "\n" + article, parentTitle, parentDOI }), expected);
    assert.equal(Model.classify({ filename: "download.pdf", text: article + "\f" + heading, parentTitle, parentDOI }), expected);
  }
  assert.equal(Model.classify({ filename: "download.pdf", text: article + "\nSupporting Information is available online.", parentTitle, parentDOI }), "MAIN");
});

test("supplementary filename suffixes and numbered aliases classify existing PDF attachments", () => {
  for (const filename of [
    "Paper_supplementary.pdf", "Paper-supplementary.pdf",
    "Paper_supplementary-01.pdf", "Paper-supplementary-02.pdf", "Paper_SUPPLEMENTARY-101.PDF",
    "Paper_supplementary information.pdf", "Paper-supplementary_materials-03.pdf",
    "Paper_supplementary-material-01.pdf", "Paper_supporting-information-01.pdf", "Paper - supplementary information-04.pdf",
  ]) {
    assert.equal(Model.classify({ filename, title: "PDF", contentType: "application/pdf" }), "SUPPLEMENT", filename);
  }
  assert.equal(Model.classify({ filename: "Paper_supplementary.pdf", roleHint: "MAIN" }), "MAIN");
  assert.equal(Model.filenameFor("Paper_supplementary.pdf", record()), "Paper_supplementary_SUPPLEMENT.pdf");
});

test("supplementary words outside a complete filename suffix remain ambiguous", () => {
  for (const filename of [
    "Paper Supplementary.pdf", "Understanding supplementary information.pdf",
    "Paper_unsupplementary.pdf", "Paper_supplementary_notes.pdf", "Paper-supplementary-models.pdf",
    "Paper_supplementary-01-methods.pdf", "Paper_supplementary-01.pdf.backup",
  ]) {
    assert.equal(Model.classify({ filename, title: "PDF", contentType: "application/pdf" }), null, filename);
  }
  assert.equal(Model.classify({ filename: "Paper.pdf", title: "Supplementary developments in modeling" }), null);
  assert.equal(Model.classify({ filename: "Paper.pdf", text: "Abstract\nWe consider supplementary information in the discussion." }), null);
});

test("ambiguous PDFs, generic archives and incidental words remain unclassified", () => {
  for (const input of [
    {}, { filename: "paper.pdf" }, { filename: "download.pdf", contentType: "application/pdf" },
    { filename: "Main effects of pressure.pdf" }, { filename: "data-driven-earthquake-models.pdf" },
    { filename: "A supplement to the theory.pdf" }, { filename: "archive.zip", contentType: "application/zip" },
    { filename: "document.constructor" }, { filename: "file.__proto__" },
    { filename: "paper.pdf", text: "Abstract\nThis article includes supplementary information.\nIntroduction" },
    { filename: "paper.pdf", text: "Supporting Information is available on the publisher website." },
    { filename: "paper.pdf", title: "Supplementary research on fault friction" },
  ]) {
    assert.equal(Model.classify(input), null, JSON.stringify(input));
  }
});

test("stable indices count logical materials once and singleton numbering is removed after deletion", () => {
  const history = Object.freeze(record({ current: false }));
  const current = Object.freeze(record({ attachmentUid: attachment(2), version: 2 }));
  assert.deepEqual(Model.numberMaterials([history, current]).map(r => r.numbered), [false, false]);
  const second = record({ materialId: material(2), attachmentUid: attachment(3), index: 7 });
  const numbered = Model.numberMaterials([history, current, second]);
  assert.deepEqual(numbered.map(r => [r.index, r.numbered]), [[1, true], [1, true], [7, true]]);
  const survivor = Model.numberMaterials([numbered[2]]);
  assert.equal(survivor[0].index, 7);
  assert.equal(survivor[0].numbered, false);
  assert.equal(Model.titleFor(survivor[0]), "supplement");
  assert.equal(Model.filenameFor("Paper_SUPPLEMENT-07.pdf", survivor[0]), "Paper_SUPPLEMENT.pdf");
  const remainingVersions = Model.numberMaterials(numbered.slice(0, 2));
  assert.deepEqual(remainingVersions.map(value => value.numbered), [false, false]);
  assert.deepEqual(remainingVersions.map(Model.titleFor), ["supplement (v1)", "supplement"]);
  assert.equal(Model.nextIndex(numbered, "SUPPLEMENT"), 8);
  assert.equal(Model.nextIndex(numbered, "DATA"), 1);
  assert.equal(history.numbered, false);
  assert.throws(() => Model.nextIndex([record({ index: Number.MAX_SAFE_INTEGER })], "SUPPLEMENT"), /index/i);
});

test("resolving materials chooses only current versions and never substitutes archived MAIN", () => {
  const history = record({ role: "MAIN", current: false, itemID: 10 });
  const current = record({ role: "MAIN", attachmentUid: attachment(2), version: 2, itemID: 11 });
  const supplement = record({ materialId: material(2), attachmentUid: attachment(3), itemID: 12 });
  const resolved = Model.resolveMaterials([history, current, supplement]);
  assert.deepEqual(resolved.current.map(r => r.itemID), [11, 12]);
  assert.deepEqual(resolved.conflicts, []);
  assert.deepEqual(Model.resolveMaterials([history]).current, []);
});

test("nonempty materials without a current pointer conflict and preserve saved history", () => {
  assert.deepEqual(Model.resolveMaterials([]), { current: [], conflicts: [] });
  const history = Object.freeze(record({ role: "MAIN", current: false, itemID: 10 }));
  const latest = Object.freeze(record({ role: "MAIN", attachmentUid: attachment(2), version: 2, current: false, itemID: 11 }));
  const data = Object.freeze(record({ materialId: material(2), attachmentUid: attachment(3), role: "DATA", index: 7, numbered: true, itemID: 12 }));
  for (const saved of [[history], [history, latest]]) {
    const resolved = Model.resolveMaterials([...saved, data]);
    assert.deepEqual(resolved.current, [data]);
    assert.deepEqual(resolved.conflicts, [{ materialId: material(1), reasons: ["no-current"], records: saved }]);
    assert.equal(resolved.conflicts[0].records[0], history);
    assert.ok(resolved.conflicts[0].records.every(r => r.current === false));
    assert.equal(resolved.current[0].itemID, 12);
    assert.equal(resolved.current[0].index, 7);
  }
});

test("multiple current versions and concurrent duplicate versions block the whole material", () => {
  const first = record({ itemID: 1 });
  const second = record({ attachmentUid: attachment(2), version: 2, itemID: 2 });
  let resolved = Model.resolveMaterials([first, second]);
  assert.deepEqual(resolved.current, []);
  assert.ok(resolved.conflicts[0].reasons.includes("multiple-current"));
  const third = record({ attachmentUid: attachment(3), version: 2, current: false, itemID: 3 });
  resolved = Model.resolveMaterials([record({ current: false }), second, third]);
  assert.deepEqual(resolved.current, []);
  assert.ok(resolved.conflicts[0].reasons.includes("duplicate-version"));
});

test("copied attachment identities block every affected material without blocking unrelated data", () => {
  const first = record({ current: false });
  const copied = record({ materialId: material(2), index: 2 });
  const data = record({ materialId: material(3), attachmentUid: attachment(3), role: "DATA" });
  const resolved = Model.resolveMaterials([first, copied, data]);
  assert.deepEqual(resolved.current, [data]);
  assert.equal(resolved.conflicts.length, 2);
  assert.ok(resolved.conflicts.every(c => c.reasons.includes("duplicate-attachment-uid")));
  const sameLogical = Model.resolveMaterials([first, record({ version: 2 })]);
  assert.deepEqual(sameLogical.current, []);
  assert.ok(sameLogical.conflicts[0].reasons.includes("duplicate-attachment-uid"));
});

test("role/index inconsistency, concurrent index allocation and stale current markers are conflicts", () => {
  for (const fields of [{ role: "DATA" }, { index: 2 }]) {
    const resolved = Model.resolveMaterials([
      record({ current: false }),
      record({ attachmentUid: attachment(2), version: 2, ...fields }),
    ]);
    assert.deepEqual(resolved.current, []);
    assert.ok(resolved.conflicts[0].reasons.includes("inconsistent-role-index"));
  }
  const duplicated = Model.resolveMaterials([record(), record({ materialId: material(2), attachmentUid: attachment(2) })]);
  assert.deepEqual(duplicated.current, []);
  assert.ok(duplicated.conflicts.every(c => c.reasons.includes("duplicate-role-index")));
  const stale = Model.resolveMaterials([record(), record({ attachmentUid: attachment(2), version: 2, current: false })]);
  assert.deepEqual(stale.current, []);
  assert.ok(stale.conflicts[0].reasons.includes("stale-current"));
});

test("two independently assigned MAIN materials require manual conflict resolution", () => {
  const resolved = Model.resolveMaterials([
    record({ role: "MAIN" }),
    record({ role: "MAIN", materialId: material(2), attachmentUid: attachment(2), index: 2 }),
  ]);
  assert.deepEqual(resolved.current, []);
  assert.ok(resolved.conflicts.every(c => c.reasons.includes("multiple-main")));
});

test("M1: only the first two pages supply PR or supplement headings, only the first supplies MAIN evidence", () => {
  const parentTitle = "A study of soft materials", parentDOI = "10.1234/soft";
  for (const [role, label] of [["PR", "Peer Review File"], ["PR", "Peer Review History"],
    ["SUPPLEMENT", "Supporting Information"], ["SUPPLEMENT", "Supplementary Materials"],
    ["MAIN", parentTitle + "\nAbstract"], ["MAIN", parentDOI + "\n摘要"], ["MAIN", parentTitle + "\n" + parentDOI]]) {
    for (const page of [0, 1, 2, 4]) for (const sep of [" ", "\n"]) {
      const text = "Cover\f".repeat(page) + label.replaceAll(" ", sep);
      assert.equal(Model.classify({ text, parentTitle, parentDOI }), page < (role === "MAIN" ? 1 : 2) ? role : null, text);
    }
  }
  for (const evidence of [parentDOI, parentTitle]) for (const label of ["Abstract", "摘要"]) {
    const text = evidence + "\f" + label;
    assert.equal(Model.classify({ text, parentTitle, parentDOI }), null, text);
  }
});

test("M2: applying a remembered suffix twice is stable, including extensionless files", () => {
  for (const suffix of [".csv", "_custom.name", "_Ω+", "_SM"]) for (const extension of ["", ".pdf", ".tar.gz"]) {
    for (const numbered of [false, true]) {
      const value = record({ role: "DATA", index: 2, numbered });
      const applied = { ...value, filenameSuffix: suffix };
      const name = "paper" + extension;
      const once = Model.filenameFor(name, value, { suffix });
      assert.equal(Model.filenameFor(once, applied, { suffix }), once);
      assert.equal(Model.filenameFor(once, { ...applied, numbered: false }, { suffix: "" }), name);
    }
  }
});

test("M3: legacy tag migration, numbering and erasure preserve identity across roles and versions", () => {
  for (const role of Model.ROLES) for (const index of [1, 9, 10, 100, Number.MAX_SAFE_INTEGER]) {
    const a = record({ role, index, current: false }), b = { ...a, version: 2, attachmentUid: attachment(2), current: true };
    const tag = Model.encodeMetadata(b);
    assert.ok(tag.length < 255);
    assert.deepEqual(Model.readMetadata([tag.replace("suppl/", "zotero-suppl:"), "other", tag]), b);
    const sibling = record({ role, index: index === 1 ? 2 : 1, materialId: material(2), attachmentUid: attachment(3) });
    const numbered = Model.numberMaterials([a, b, sibling]);
    assert.ok(numbered.every(r => r.numbered === (role !== "MAIN")));
    assert.deepEqual(Model.numberMaterials(numbered.slice(0, 2)), [a, b]);
    for (const r of numbered) {
      const name = Model.filenameFor("paper.pdf", r);
      assert.equal(Model.filenameFor(name, r), name);
      assert.equal(Model.filenameFor(name, { ...r, numbered: false }, { suffix: "" }), "paper.pdf");
    }
    if (index < Number.MAX_SAFE_INTEGER) assert.equal(Model.nextIndex([b, a], role), index + 1);
    else assert.throws(() => Model.nextIndex([a], role));
  }
});

test("M4: a conflicting group never contributes a current item, irrespective of arrival order", () => {
  const a = record({ current: false }), b = record({ version: 2, attachmentUid: attachment(2) });
  for (const [reason, changes] of [["no-current", { current: false }], ["multiple-current", { current: true }],
    ["duplicate-version", { version: 1 }], ["inconsistent-role-index", { index: 2 }],
    ["duplicate-attachment-uid", { attachmentUid: a.attachmentUid }], ["stale-current", { version: 3 }],
    ["duplicate-role-index", { materialId: material(3) }], ["multiple-main", { materialId: material(3), index: 2 }]]) {
    const pair = [a, b].map(r => ({ ...r }));
    if (reason === "multiple-main") for (const r of pair) Object.assign(r, { role: "MAIN", current: true });
    if (reason === "duplicate-role-index") pair[0].current = true;
    Object.assign(pair[reason === "multiple-current" || reason === "stale-current" ? 0 : 1], changes);
    for (const order of [pair, [...pair].reverse()]) {
      const valid = record({ role: "CODE", materialId: material(9), attachmentUid: attachment(9) });
      const result = Model.resolveMaterials([order[0], valid, order[1]]);
      assert.deepEqual(result.current, [valid], reason);
      assert.ok(result.conflicts.length && result.conflicts.every(c => c.reasons.includes(reason)), reason);
    }
  }
});

test("M5: intersecting conflicts match pairwise checks in first-material order", () => {
  const first = record({ role: "MAIN", materialId: material("abc"), attachmentUid: attachment("def") });
  const pool = [first, first, { ...first, materialId: first.materialId.toUpperCase(), current: false, attachmentUid: attachment(2), version: 2 },
    { ...first, role: "DATA", index: 2, attachmentUid: attachment(3) },
    { ...first, materialId: material(2), attachmentUid: attachment(2) },
    { ...first, materialId: material(3), index: 2 },
    { ...first, materialId: material(6), attachmentUid: first.attachmentUid.toUpperCase() },
    record({ materialId: material(4), attachmentUid: attachment(4), role: "DATA", index: 2 }),
    record({ materialId: material(5), attachmentUid: attachment(5), current: false })];
  for (let mask = 0; mask < 2 ** pool.length; mask++) {
    const input = pool.filter((_, i) => mask & (1 << i));
    if (mask & 1) input.reverse();
    const current = [], conflicts = [];
    const id = r => r.materialId.toLowerCase(), uid = r => r.attachmentUid.toLowerCase();
    for (const materialId of new Set(input.map(id))) {
      const records = input.filter(r => id(r) === materialId), chosen = records.filter(r => r.current);
      const sameSlot = (a, b) => a.role === b.role && a.index === b.index;
      const reasons = [];
      if (!chosen.length) reasons.push("no-current");
      if (chosen.length > 1) reasons.push("multiple-current");
      if (records.some(r => !sameSlot(r, records[0]))) reasons.push("inconsistent-role-index");
      if (records.some(r => records.filter(s => s.version === r.version).length > 1)) reasons.push("duplicate-version");
      if (chosen.length === 1 && records.some(r => r.version > chosen[0].version)) reasons.push("stale-current");
      if (records.some(r => input.filter(s => uid(s) === uid(r)).length > 1)) reasons.push("duplicate-attachment-uid");
      if (records.some(r => input.some(s => id(s) !== materialId && sameSlot(r, s)))) reasons.push("duplicate-role-index");
      if (chosen.some(r => r.role === "MAIN") && input.filter(r => r.role === "MAIN" && r.current).length > 1) reasons.push("multiple-main");
      if (reasons.length) conflicts.push({ materialId, records, reasons });
      else current.push(...chosen);
    }
    assert.deepEqual(Model.resolveMaterials(input), { current, conflicts }, `subset ${mask}`);
  }
});

test("M6: heading priority survives line wrapping, cover pages and author prefixes", () => {
  const parentTitle = "A study of soft materials";
  for (const [heading, role] of [["Peer Review File", "PR"], ["Supporting Information", "SUPPLEMENT"]]) {
    for (const join of [" ", "\n", "\r\n"]) for (const cover of ["", "Cover\f"]) {
      const label = heading.replaceAll(" ", join);
      for (const prefix of ["License\n", `${parentTitle} Jane Doe `]) {
        const input = { filename: "download_MISC.pdf", parentTitle };
        const text = cover + prefix + label + " " + parentTitle + "\nAbstract";
        assert.equal(Model.classify({ ...input, text }), role, text);
        for (const boundary of ["Abstract", "References", "参考文献"]) {
          assert.equal(Model.classify({ ...input, text: boundary + "\n" + text }), null, boundary + text);
        }
      }
    }
  }
});

test("M7: ordinary PDFs require two independent signals among title, complete DOI and labeled abstract", () => {
  const parentTitle = "A study of soft materials", parentDOI = "10.1234/Soft.42";
  for (const title of ["Another paper", parentTitle, parentTitle.toUpperCase().replaceAll(" ", "\n")]) {
    for (const doi of ["", parentDOI, parentDOI.toLowerCase() + ".", parentDOI + ".s001"]) {
      for (const label of ["", "Abstract", "摘 要"]) {
        const votes = [title !== "Another paper", !!doi && !doi.endsWith(".s001"), !!label].filter(Boolean).length;
        const text = [title, "Authors", doi, label, "Methods", "References", parentDOI].join("\n");
        const input = { filename: "download.pdf", parentTitle, parentDOI: "https://doi.org/" + parentDOI };
        assert.equal(Model.classify({ ...input, text }), votes >= 2 ? "MAIN" : null, text);
      }
    }
  }
});
