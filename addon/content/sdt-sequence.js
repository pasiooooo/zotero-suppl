(function (root) {
  "use strict";

  function mergeSources(sources) {
    if (!Array.isArray(sources) || !sources.length) throw new Error("SDT sequence requires at least one source");
    let merged, pageOffset = 0, blockOffset = 0;
    for (const source of sources) {
      const structure = source?.structure;
      const fail = message => { throw new Error(`Cannot merge SDT source ${source?.key || source?.itemID || "unknown"}: ${message}`); };
      if (!structure || typeof structure !== "object") fail("missing structure");
      if (typeof structure.schemaVersion !== "string" || !/^1\.\d+\.\d+$/.test(structure.schemaVersion)) fail("unsupported schema version (major 1 required)");
      if (structure.metadata?.processor?.type !== "pdf") fail("missing PDF processor metadata");
      if (!Array.isArray(structure.content) || !structure.content.length) fail("missing readable content");
      if (!Array.isArray(structure.catalog?.pages) || !structure.catalog.pages.length) fail("missing page catalog");
      if (structure.catalog.outline != null && !Array.isArray(structure.catalog.outline)) fail("invalid outline");

      function shiftRef(ref, boundary = false) {
        if (!Array.isArray(ref) || !ref.length || !ref.every(index => Number.isSafeInteger(index) && index >= 0)) fail("invalid content reference");
        let node = { content: structure.content };
        for (let i = 0; i < ref.length; i++) {
          const index = ref[i], last = i === ref.length - 1;
          if (Array.isArray(node?.content)) {
            if (boundary && last && index === node.content.length) break;
            if (index >= node.content.length) fail("content reference out of bounds");
            node = node.content[index];
            if (!node || typeof node !== "object") fail("content reference points to a missing node");
          } else if (boundary && last && typeof node?.text === "string" && index <= node.text.length) break;
          else fail("content reference out of bounds");
        }
        return [ref[0] + blockOffset, ...ref.slice(1)];
      }

      function shiftPage(index) {
        if (!Number.isSafeInteger(index) || index < 0 || index >= structure.catalog.pages.length) fail("page index out of bounds");
        return index + pageOffset;
      }

      // Native SDT snapshots contain JSON data; mutate only this detached copy.
      const copy = JSON.parse(JSON.stringify(structure));
      function visit(node) {
        if (!node || typeof node !== "object" || Array.isArray(node)) fail("invalid content node");
        if (node.target?.position?.pageIndex != null) node.target.position.pageIndex = shiftPage(node.target.position.pageIndex);
        if (node.anchor != null) {
          if (!node.anchor || typeof node.anchor !== "object" || Array.isArray(node.anchor)) fail("invalid anchor");
          if (node.anchor.pageRects != null) {
            if (!Array.isArray(node.anchor.pageRects)) fail("invalid page rectangles");
            node.anchor.pageRects = node.anchor.pageRects.map(rect => {
              if (!Array.isArray(rect) || rect.length < 5 || !rect.slice(1, 5).every(Number.isFinite)) fail("invalid page rectangle");
              return [shiftPage(rect[0]), ...rect.slice(1)];
            });
          }
          if (node.anchor.textMap != null) {
            let runs;
            if (typeof node.anchor.textMap !== "string") fail("invalid text map");
            try { runs = JSON.parse(node.anchor.textMap); }
            catch (_) { fail("invalid text map JSON"); }
            if (!Array.isArray(runs)) fail("invalid text map runs");
            node.anchor.textMap = JSON.stringify(runs.map(run => {
              if (!Array.isArray(run) || run.length < 6 || !Number.isSafeInteger(run[0])
                  || !run.slice(2, 6).every(Number.isFinite)
                  || !run.slice(6).every(width => Number.isFinite(width)
                    || (Array.isArray(width) && width.length === 2 && width.every(Number.isFinite)))) fail("invalid text map run");
              return [run[0], shiftPage(run[1]), ...run.slice(2)];
            }));
          }
        }
        for (const field of ["previousPart", "nextPart", "ref"]) {
          if (node[field] != null) node[field] = shiftRef(node[field]);
        }
        for (const field of ["refs", "backRefs"]) {
          if (node[field] != null) {
            if (!Array.isArray(node[field])) fail(`invalid ${field}`);
            node[field] = node[field].map(ref => shiftRef(ref));
          }
        }
        if (node.content !== undefined) {
          if (!Array.isArray(node.content)) fail("invalid nested content");
          node.content.forEach(visit);
        }
      }
      copy.content.forEach(visit);
      for (const page of copy.catalog.pages) {
        if (!page || typeof page !== "object" || Array.isArray(page)) fail("invalid page catalog entry");
        if (page.contentRange != null) {
          if (!Array.isArray(page.contentRange) || page.contentRange.length !== 2) fail("invalid page content range");
          const [start, end] = page.contentRange;
          page.contentRange = [shiftRef(start, true), shiftRef(end, true)];
          let order = 0;
          for (let i = 0; i < Math.max(start.length, end.length) && order === 0; i++) {
            order = (start[i] ?? -1) - (end[i] ?? -1);
          }
          if (order > 0) fail("reversed page content range");
        }
      }
      function outline(node) {
        if (!node || typeof node !== "object" || Array.isArray(node)) fail("invalid outline node");
        if (node.ref != null) node.ref = shiftRef(node.ref);
        if (node.target?.position) node.target.position.pageIndex = shiftPage(node.target.position.pageIndex);
        if (node.children != null) {
          if (!Array.isArray(node.children)) fail("invalid outline children");
          node.children.forEach(outline);
        }
      }
      (copy.catalog.outline || []).forEach(outline);
      const group = { title: source.title || (source.role === "MAIN" ? "正文" : "补充材料"),
        ref: [blockOffset], supplGroup: true, children: copy.catalog.outline || [] };
      if (!merged) {
        merged = copy;
        merged.catalog.outline = [group];
      } else {
        merged.content = merged.content.concat(copy.content);
        merged.catalog.pages = merged.catalog.pages.concat(copy.catalog.pages);
        merged.catalog.outline.push(group);
      }
      pageOffset += structure.catalog.pages.length;
      blockOffset += structure.content.length;
    }
    return merged;
  }

  root.SupplSDTSequence = { mergeSources };
  if (typeof module !== "undefined" && module.exports) module.exports = root.SupplSDTSequence;
})(globalThis);
