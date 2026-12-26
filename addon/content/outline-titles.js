(function (root) {
  "use strict";

  const han = /\p{Script=Han}/u;
  const gap = /([\p{Script=Han}—：:，。；、！？…“”‘’《》【】（）])[\s\u200b]+(?=[\p{Script=Han}—：:，。；、！？…“”‘’《》【】（）])/gu;
  const emptyPair = /[（(][\s\u200b]*[）)]/u;
  const variable = /^[∆\p{Script=Greek}A-Za-z][∆\p{Script=Greek}A-Za-z0-9]{0,7}(?: [∆\p{Script=Greek}A-Za-z0-9]{1,8})?$/u;

  function encloses(outer, inner, vertical = 1) {
    return outer?.length === 5 && inner?.length === 5 && outer.every(Number.isFinite) && inner.every(Number.isFinite)
      && outer[0] === inner[0] && outer[1] <= inner[1] + 1 && outer[2] <= inner[2] + vertical
      && outer[3] >= inner[3] - 1 && outer[4] >= inner[4] - vertical;
  }

  function inlineVariable(block, neighbors) {
    if (!block.content?.some(run => run.style?.italic) || block.anchor?.pageRects?.length !== 1) return false;
    const rect = block.anchor.pageRects[0];
    return neighbors.some(node => node?.type === "paragraph" && node.anchor?.pageRects?.some(box =>
      encloses(box, rect) && box[3] - box[1] > 1.5 * (rect[3] - rect[1])));
  }

  function fillPair(title, block, neighbors) {
    // Only accept a single math block inside the actual empty pair's glyph bounds.
    const runs = block.content?.filter(run => /^[（(]\s*[）)]$/u.test(run.text));
    if (runs?.length !== 1 || title.match(/[（(][\s\u200b]*[）)]/gu)?.length !== 1) return title;
    const map = JSON.parse(runs[0].anchor?.textMap || "[]");
    if (map.length !== 1) return title;
    const pair = map[0].slice(1, 6);
    // Subscripts and superscripts can extend slightly above or below the parentheses.
    const vertical = Math.min(3, (pair[4] - pair[2]) / 4);
    const math = neighbors.filter(node => node?.type === "math" && node.anchor?.pageRects?.length === 1
      && encloses(pair, node.anchor.pageRects[0], vertical));
    if (math.length !== 1 || !math[0].content?.every(run => typeof run.text === "string")) return title;
    const formula = math[0].content.map(run => run.text).join("").trim();
    if (!formula || formula.length > 64 || /[\r\n]/.test(formula)) return title;
    return title.replace(emptyPair, match => match[0] + formula + match.at(-1));
  }

  async function corrections(items, catalog, blocks) {
    const edits = new Map(), candidates = [];
    function visit(nodes, sources, parent) {
      if (!Array.isArray(nodes) || !Array.isArray(sources) || nodes.length !== sources.length) return;
      nodes.forEach((item, i) => {
        const source = sources[i], title = item?.title;
        if (typeof title !== "string" || source?.title !== title) return;
        const ref = source.ref?.[0];
        // Explicit bookmarks, links and file groups are never inferred headings.
        if (!source.supplGroup && !source.target && source.source !== "native" && !item.url && !item.location?.dest
          && source.ref?.length === 1 && Number.isSafeInteger(ref) && ref >= 0) {
          const chinese = han.test(title);
          const clean = chinese ? title.replace(gap, "$1") : title;
          if (clean !== title) edits.set(item, clean);
          const symbol = !item.items?.length && variable.test(title) && /^\s*\d/.test(parent) && han.test(parent);
          if (symbol || (chinese && emptyPair.test(title))) candidates.push({ item, ref, clean, symbol });
        }
        visit(item.items, source.children, title);
      });
    }
    visit(items, catalog, "");
    // Read only neighborhoods of ambiguous headings. Adjacent fragments often share a paragraph.
    candidates.sort((a, b) => a.ref - b.ref);
    for (let i = 0; i < candidates.length;) {
      const start = Math.max(0, candidates[i].ref - 4), first = i;
      let end = candidates[i++].ref + 4;
      while (i < candidates.length && candidates[i].ref <= end + 4 && end - start < 64) end = candidates[i++].ref + 4;
      try {
        const neighbors = await blocks(start, end);
        for (const { item, ref, clean, symbol } of candidates.slice(first, i)) {
          const block = neighbors[ref - start];
          if (block?.type !== "heading" || !Array.isArray(block.content)) continue;
          if (symbol) {
            const label = block.content.map(run => run.text).join("").trim();
            if (label === item.title && inlineVariable(block, neighbors)) edits.set(item, null);
          } else {
            const filled = fillPair(clean, block, neighbors);
            if (filled !== clean) edits.set(item, filled);
          }
        }
      } catch (_) { /* Missing or malformed positional evidence leaves the heading intact. */ }
    }
    return edits;
  }

  function create(reader, refresh) {
    const records = new WeakMap();
    function present(items) {
      const first = items?.[0];
      if (!first) return items;
      let record = records.get(first);
      if (!record) {
        const semantic = reader._primaryView?._documentData?._semanticDocument;
        const structure = (reader._primarySDTView || reader._secondarySDTView)?._structure;
        const pdf = first === semantic?.outline?.[0];
        const catalog = pdf ? semantic._catalog : structure?.catalog;
        if (!catalog?.outline || (!pdf && !first.location?.href?.startsWith("#sdt-"))) return items;
        const blocks = pdf ? (start, end) => semantic._reader.getBlocks(start, end)
          : (start, end) => structure.content.slice(start, end + 1);
        record = { original: items };
        records.set(first, record);
        corrections(items, catalog.outline, blocks).then(edits => {
          if (!edits.size) return;
          record.edits = edits;
          if (reader._state?.outline?.[0] === first) refresh();
        }).catch(() => {});
      }
      if (!record.edits || first === record.display?.[0]) return items;
      if (!record.display) {
        const copy = nodes => nodes.filter(node => record.edits.get(node) !== null).map(node => ({
          ...node, title: record.edits.get(node) ?? node.title, items: copy(node.items || [])
        }));
        record.display = copy(items);
        records.set(record.display[0], record);
      }
      return record.display;
    }
    return { present, original: items => records.get(items?.[0])?.original || items };
  }

  root.SupplOutlineTitles = Object.freeze({ create, corrections });
  if (typeof module !== "undefined" && module.exports) module.exports = root.SupplOutlineTitles;
})(globalThis);
