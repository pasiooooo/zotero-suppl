"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const dir = process.env.SUPPL_NATIVE_SDT || path.resolve(__dirname, "../.work/host/native");
const reference = path.resolve(dir, "reader.js");
const nativeFixtures = path.resolve(dir, "sources.json");
const packPath = path.resolve(dir, "main.pack");
const parserPath = path.resolve(dir, "parser.js");

function nativeContext(globals, extra = () => "") {
  const code = fs.readFileSync(reference, "utf8");
  function slice(from, until) {
    const start = code.indexOf(from), end = code.indexOf(until, start);
    assert.ok(start >= 0 && end > start, `Native module bounds: ${from}`);
    return code.slice(start, end);
  }
  const context = vm.createContext({ console, ...globals });
  // Zotero 11 bundles the DOM view between the PDF decoder and mapper.
  // Extract just the two module groups needed by this headless test.
  const pdf = ";// ./structured-document-text/src/pdf/constants.js";
  const end = ";// ./structured-document-text/src/dom/deltamap.js";
  const split = ";// ./src/common/read-aloud/segment-split.ts";
  const mapper = ";// ./structured-document-text/src/pdf/utils.js";
  const modules = slice(pdf, end);
  vm.runInContext("const PDF_NOTE_DIMENSIONS = 22;\n"
    + slice(";// ./structured-document-text/src/range.js", ";// ./src/dom/common/lib/sdt-image.ts")
    + (modules.includes(split) ? slice(pdf, split) + slice(mapper, end) : modules)
    + "\nglobalThis.Mapper = PDFPositionMapper;\n" + extra(slice), context, { filename: reference });
  return context;
}

module.exports = { reference, nativeFixtures, packPath, parserPath, nativeContext };
