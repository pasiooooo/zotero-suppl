(function (root) {
  "use strict";

  const TAG_PREFIX = "suppl/";
  const LEGACY_PREFIX = "zotero-suppl:";
  const TYPES = Object.freeze([
    ["MAIN", "正文", "main", "正文标记，或 PDF 首页标题与 DOI 均匹配父条目；有摘要标题时可只匹配其中一项"],
    ["SUPPLEMENT", "补充材料", "supplement", "文件名、标题或 PDF 前两页的补充材料标记"],
    ["PR", "同行评审", "accepted", "PR、Peer Review 文件名或标题标记；PDF 页首 Peer Review File 等标题"],
    ["DATA", "数据", "data", "CSV、Excel、JSON、HDF5、MAT 等数据格式"],
    ["FIGURE", "图表", "figure", "PNG、JPEG、TIFF、SVG 等图像格式"],
    ["CODE", "代码", "code", "Python、R、MATLAB、C、JavaScript、Notebook 等"],
    ["BIB", "参考文献", "main", "BIB、Bibliography / Biblography 标记；BIB、RIS、ENW 格式"],
    ["TRANSLATION", "译文", "translation", "TRANSLATION 类型标记或原有分类"],
    ["PREPRINT", "预印本", "preprint", "PREPRINT 类型标记或原有分类"],
    ["ACCEPTEDMS", "作者接受稿", "accepted", "ACCEPTEDMS 类型标记或原有分类"],
    ["PUBLISHED", "出版商版本", "published", "PUBLISHED 类型标记或原有分类"],
    ["SLIDES", "幻灯片", "slides", "PPT、PPTX、ODP、Keynote"],
    ["POSTER", "海报", "poster", "POSTER 类型标记；其他海报可手动指定"],
    ["VIDEO", "视频", "video", "MP4、MOV、AVI、WebM 等视频格式"],
    ["SCAN", "扫描件", "scan", "SCAN 类型标记或原有分类"],
    ["OTHER", "杂项", "other", "仅手动指定；未识别文件保持未分类"],
  ].map(([role, label, icon, detection]) => Object.freeze({ role, label, icon, detection })));
  const ROLES = Object.freeze(TYPES.map(type => type.role));
  const SUFFIX_TAG = TAG_PREFIX + "filename-suffix:";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ROLE_PATTERN = `${ROLES.join("|")}|MISC|MAIN[ _]PDF|ACCEPTED[ _]MS|PEER[ _-]REVIEW|BIB(?:LIO|LO)GRAPHY`;
  const MARKER = `(?:${ROLE_PATTERN})(?:-[0-9]+)?(?:[ ]+\\(v[0-9]+\\))?`;
  const TAIL_MARKER = new RegExp(`(?:[ ]*_${MARKER}|[ ]+-[ ]+${MARKER}|[ ]*\\[${MARKER}\\]|[ ]+\\(${MARKER}\\))((?:[_ ][0-9]+)+)?$`, "i");
  const NAME_ROLE = new RegExp(`(?:^|_|[ ]+-[ ]+|\\[|\\()(${ROLE_PATTERN})(?:-[0-9]+)?(?:[ ]+\\(v[0-9]+\\))?[\\]\\)]?$`, "i");

  function isClassificationTag(tag) {
    const readable = tag.startsWith(TAG_PREFIX) ? tag.slice(TAG_PREFIX.length).toLowerCase()
      : tag.startsWith(LEGACY_PREFIX) ? tag.slice(LEGACY_PREFIX.length).toLowerCase() : "";
    return tag.startsWith(TAG_PREFIX + "v1:") || tag.startsWith(LEGACY_PREFIX + "v1:")
      || tag.startsWith(SUFFIX_TAG) || tag.startsWith(LEGACY_PREFIX + "filename-suffix:")
      || TYPES.some(type => tag === "材料：" + type.label) || tag === "材料：其他"
      || readable === "misc" || ROLES.some(role => readable === role.toLowerCase());
  }

  function checkRecord(record) {
    if (!record || typeof record !== "object") throw new Error("Invalid Zotero Suppl metadata: missing record");
    for (const key of ["materialId", "attachmentUid"]) {
      if (typeof record[key] !== "string" || !UUID.test(record[key])) throw new Error(`Invalid Zotero Suppl metadata: ${key} must be a UUID`);
    }
    if (!ROLES.includes(record.role)) throw new Error("Invalid Zotero Suppl metadata: unknown role");
    for (const key of ["index", "version"]) {
      if (!Number.isSafeInteger(record[key]) || record[key] < 1) throw new Error(`Invalid Zotero Suppl metadata: ${key} must be a positive safe integer`);
    }
    for (const key of ["current", "numbered"]) {
      if (typeof record[key] !== "boolean") throw new Error(`Invalid Zotero Suppl metadata: ${key} must be boolean`);
    }
  }

  function encodeMetadata(record) {
    checkRecord(record);
    const tag = `${TAG_PREFIX}v1:${record.materialId.toLowerCase()}:${record.attachmentUid.toLowerCase()}:${record.role.toLowerCase()}:${record.index}:${record.version}:${Number(record.current)}:${Number(record.numbered)}`;
    if (tag.length >= 255) throw new Error("Zotero Suppl metadata exceeds the tag length limit");
    return tag;
  }

  function readMetadata(tags = []) {
    if (!Array.isArray(tags)) throw new TypeError("Zotero Suppl metadata tags must be an array");
    let result = null;
    let checksum = null;
    let filenameSuffix;
    for (const entry of tags) {
      let tag = typeof entry === "string" ? entry : entry && entry.tag;
      if (typeof tag !== "string" || (!tag.startsWith(TAG_PREFIX) && !tag.startsWith(LEGACY_PREFIX))) continue;
      if (tag.length >= 255) throw new Error("Zotero Suppl metadata exceeds the tag length limit");
      if (tag.startsWith(LEGACY_PREFIX + "filename-suffix:")) {
        const value = normalizeSuffix(tag.slice((LEGACY_PREFIX + "filename-suffix:").length));
        if (filenameSuffix !== undefined && filenameSuffix !== value) throw new Error("Conflicting material filename suffixes");
        filenameSuffix = value; continue;
      }
      if (tag.startsWith(LEGACY_PREFIX)) tag = TAG_PREFIX + tag.slice(LEGACY_PREFIX.length);
      if (tag === TAG_PREFIX + "misc" || ROLES.some(role => tag === TAG_PREFIX + role.toLowerCase())) continue;
      if (tag.startsWith(SUFFIX_TAG)) {
        const value = decodeSuffix(tag.slice(SUFFIX_TAG.length));
        if (filenameSuffix !== undefined && filenameSuffix !== value) throw new Error("Conflicting material filename suffixes");
        filenameSuffix = value;
        continue;
      }
      if (tag.startsWith(`${TAG_PREFIX}sha256:`)) {
        const value = tag.slice(`${TAG_PREFIX}sha256:`.length).toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(value)) throw new Error("Invalid Zotero Suppl checksum tag");
        if (checksum && checksum !== value) throw new Error("Conflicting Zotero Suppl checksum tags");
        checksum = value;
        continue;
      }
      if (!tag.startsWith(`${TAG_PREFIX}v1:`)) throw new Error("Invalid or unsupported Zotero Suppl metadata tag");
      const fields = tag.slice(`${TAG_PREFIX}v1:`.length).split(":");
      if (fields.length !== 7 || !/^[1-9][0-9]*$/.test(fields[3]) || !/^[1-9][0-9]*$/.test(fields[4]) || !/^[01]$/.test(fields[5]) || !/^[01]$/.test(fields[6])) {
        throw new Error("Invalid Zotero Suppl metadata tag");
      }
      const record = {
        materialId: fields[0].toLowerCase(), attachmentUid: fields[1].toLowerCase(), role: fields[2].toUpperCase(),
        index: Number(fields[3]), version: Number(fields[4]), current: fields[5] === "1", numbered: fields[6] === "1",
      };
      checkRecord(record);
      if (result && encodeMetadata(result) !== encodeMetadata(record)) throw new Error("Conflicting Zotero Suppl metadata tags");
      result = record;
    }
    if (result && filenameSuffix !== undefined) result.filenameSuffix = filenameSuffix;
    return result;
  }

  function roleFromHint(value) {
    if (typeof value !== "string") return null;
    const key = value.trim().replace(/^\[|\]$/g, "").replace(/\s*\(v[0-9]+\)$/i, "").replace(/-[0-9]+$/, "").toUpperCase().replace(/[ _-]/g, "");
    if (key === "MISC") return "OTHER";
    if (ROLES.includes(key)) return key;
    return ({
      MAINPDF: "MAIN", SUPPLEMENTARY: "SUPPLEMENT", SUPPLEMENTARYMATERIAL: "SUPPLEMENT",
      PEERREVIEW: "PR", BIBLIOGRAPHY: "BIB", BIBLOGRAPHY: "BIB",
      SUPPLEMENTARYMATERIALS: "SUPPLEMENT", SUPPLEMENTARYINFORMATION: "SUPPLEMENT", SUPPORTINGINFORMATION: "SUPPLEMENT",
      DATASET: "DATA", DATASETS: "DATA", "数据集": "DATA", "正文": "MAIN", "补充材料": "SUPPLEMENT",
    })[key] || null;
  }

  function classify({ filename = "", title = "", contentType = "", text = "", roleHint, parentTitle = "", parentDOI = "" } = {}) {
    const explicit = roleFromHint(roleHint);
    if (explicit && explicit !== "OTHER") return explicit;
    const name = typeof filename === "string" ? filename.replace(/^.*[/\\]/, "") : "";
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    const mime = typeof contentType === "string" ? contentType.split(";", 1)[0].trim().toLowerCase() : "";
    const named = NAME_ROLE.exec(stem);
    const namedRole = named && roleFromHint(named[1]);
    if (namedRole && namedRole !== "OTHER") return namedRole;
    if (/[_-][ ]*(?:supplementary(?:[ _-]+(?:information|materials?))?|supporting[ _-]+information)(?:-[0-9]+)?$/i.test(stem)) return "SUPPLEMENT";
    if (/^(?:supplement(?:ary)?|supporting[ _-]+information|electronic[ _-]+supplementary[ _-]+material)(?:[ _-]|[0-9]|$)/i.test(stem)) return "SUPPLEMENT";
    const byExtension = {
      csv: "DATA", tsv: "DATA", xls: "DATA", xlsx: "DATA", ods: "DATA", json: "DATA", geojson: "DATA",
      h5: "DATA", hdf5: "DATA", nc: "DATA", parquet: "DATA", mat: "DATA", sav: "DATA", dta: "DATA", rds: "DATA",
      ppt: "SLIDES", pptx: "SLIDES", odp: "SLIDES", key: "SLIDES",
      png: "FIGURE", jpg: "FIGURE", jpeg: "FIGURE", tif: "FIGURE", tiff: "FIGURE", svg: "FIGURE", webp: "FIGURE", gif: "FIGURE", bmp: "FIGURE", eps: "FIGURE",
      mp4: "VIDEO", m4v: "VIDEO", mov: "VIDEO", avi: "VIDEO", webm: "VIDEO", mkv: "VIDEO", mpg: "VIDEO", mpeg: "VIDEO",
      py: "CODE", r: "CODE", jl: "CODE", m: "CODE", c: "CODE", h: "CODE", cpp: "CODE", f: "CODE", f90: "CODE", js: "CODE", ts: "CODE", sh: "CODE", ipynb: "CODE",
      bib: "BIB", ris: "BIB", enw: "BIB",
    }[extension];
    if (typeof byExtension === "string") return byExtension;
    if (mime.startsWith("image/")) return "FIGURE";
    if (mime.startsWith("video/")) return "VIDEO";
    if (["text/csv", "text/tab-separated-values", "application/json", "application/x-hdf5", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"].includes(mime)) return "DATA";
    if (["application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/vnd.oasis.opendocument.presentation"].includes(mime)) return "SLIDES";
    if (["text/x-python", "application/javascript", "text/javascript"].includes(mime)) return "CODE";
    const titled = roleFromHint(title);
    if (titled && titled !== "MAIN" && titled !== "OTHER") return titled;
    if (typeof text !== "string" || !text) return null;
    const pages = text.split("\f", 2).map(page => page.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
    if (!pages[0].length && !pages[1]?.length) return null;
    const header = pages.flat().slice(0, 40).join("\n").slice(0, 8000);
    const cover = pages[0].slice(0, 40).join("\n").slice(0, 8000)
      .split(/(?:^|\n)\s*(?:references|bibliography)\b|参考文献/i, 1)[0];
    const structure = /\babstract\b|摘\s*要|(?:^|\n)\s*(?:references|bibliography)\b|参考文献/i.exec(header);
    const frontmatter = structure ? header.slice(0, structure.index) : header;
    const normalize = value => typeof value === "string" ? value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}\u00ad]+/gu, "") : "";
    const normalizedTitle = normalize(parentTitle);
    const matchesTitle = normalizedTitle.length >= 12 && normalize(frontmatter).includes(normalizedTitle);
    const prefix = matchesTitle ? "\\b" : "(?:^|\\n)\\s*";
    const prose = "(?!\\s+(?:is|are|was|were|can|may|will|available|citation)\\b)";
    if (new RegExp(prefix + "peer[\\s-]+review(?:\\s+(?:file|reports?|history)\\b" + prose + "|[ .:]*$)", "im").test(frontmatter)) return "PR";
    if (new RegExp(prefix + "(?:supplementary\\s+(?:information|materials?|appendix)|supporting\\s+information|electronic\\s+supplementary\\s+material)\\b" + prose, "im").test(frontmatter)) return "SUPPLEMENT";
    const normalizeDOI = value => typeof value === "string" ? value.trim().toLowerCase().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "").trim().replace(/[.,;:)]+$/, "") : "";
    const doi = normalizeDOI(parentDOI);
    const matchesDOI = /^10\.\d{4,9}\//.test(doi) && (cover.match(/\b10\.\d{4,9}\/[^\s<>"\[\]]+/gi) || []).some(value => normalizeDOI(value) === doi);
    const firstTitle = matchesTitle && normalize(cover).includes(normalizedTitle);
    const abstract = structure && structure.index < cover.length && /^(?:abstract|摘\s*要)$/i.test(structure[0]);
    if ((abstract && (firstTitle || matchesDOI)) || (firstTitle && matchesDOI)) return "MAIN";
    return null;
  }

  function parseExclusions(value) {
    if (typeof value !== "string") throw new TypeError("Exclusion rules must be text");
    const patterns = [];
    for (const [index, line] of value.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try { patterns.push(new RegExp(line.trim(), "i")); }
      catch (error) { throw new Error(`Invalid exclusion regex (line ${index + 1}): ${error.message}`); }
    }
    return patterns;
  }

  function titleFor(record) {
    checkRecord(record);
    const title = (record.role === "OTHER" ? "misc" : record.role.toLowerCase()) + (record.role !== "MAIN" && record.numbered ? `-${String(record.index).padStart(2, "0")}` : "");
    return title + (record.current ? "" : ` (v${record.version})`);
  }

  function checkFilename(name) {
    if (typeof name !== "string" || !name.trim() || name.length > 255 || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(name) || /[ .]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) {
      throw new Error("Invalid material filename");
    }
  }

  function normalizeSuffix(value) {
    if (typeof value !== "string" || value.length > 80 || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(value)) throw new Error("后缀不能包含路径、控制字符或文件名禁用字符，最多 80 字符");
    const suffix = value.trim();
    if (suffix.endsWith(".")) throw new Error("后缀不能以句点结尾");
    if (encodeSuffix(suffix).length > 220) throw new Error("后缀过长，请缩短至 110 个 UTF-8 字节以内");
    return suffix;
  }

  function encodeSuffix(value) {
    return encodeURIComponent(value).replace(/%([0-9a-f]{2})|([^%])/gi,
      (_, hex, character) => hex || character.charCodeAt(0).toString(16).padStart(2, "0")).toLowerCase();
  }

  function decodeSuffix(value) {
    if (!/^(?:[0-9a-f]{2})*$/.test(value)) throw new Error("Invalid filename suffix tag");
    return normalizeSuffix(decodeURIComponent(value.replace(/../g, byte => "%" + byte)));
  }

  function defaultSuffix(role) {
    if (!ROLES.includes(role)) throw new Error("Unknown material role");
    return role === "MAIN" ? "" : role === "OTHER" ? "_MISC" : "_" + role;
  }

  function filenameFor(proposedName, record, options = {}) {
    checkRecord(record);
    checkFilename(proposedName);
    const suffix = normalizeSuffix(options.suffix === undefined ? defaultSuffix(record.role) : options.suffix);
    const dot = proposedName.lastIndexOf(".");
    let extension = dot > 0 ? proposedName.slice(dot) : "";
    let stem = dot > 0 ? proposedName.slice(0, dot) : proposedName;
    if (record.filenameSuffix) {
      const marker = new RegExp(record.filenameSuffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:-[0-9]+)?(?:[ ]+\\(v[0-9]+\\))?((?:[_ ][0-9]+)+)?$", "i");
      // On an extensionless file the only dot may belong to the recorded suffix.
      if (!options.external && record.filenameSuffix.includes(".") && !marker.test(stem) && marker.test(proposedName)) {
        stem = proposedName;
        extension = "";
      }
      stem = stem.replace(marker, "$1").trimEnd();
    }
    let previous;
    do {
      previous = stem;
      if (TAIL_MARKER.test(stem)) stem = stem.replace(TAIL_MARKER, "$1").trimEnd();
    } while (stem !== previous);
    if (!stem.trim()) throw new Error("Invalid material filename: empty stem after removing material markers");
    const numbered = record.role !== "MAIN" && record.numbered ? `-${String(record.index).padStart(2, "0")}` : "";
    const collision = options.collision ? ` ${options.collision}` : "";
    const result = stem + collision + suffix + numbered + extension;
    checkFilename(result);
    return result;
  }

  function nextIndex(records, role) {
    if (!Array.isArray(records) || !ROLES.includes(role)) throw new Error("Invalid material index request");
    let maximum = 0;
    for (const record of records) {
      checkRecord(record);
      if (record.role === role) maximum = Math.max(maximum, record.index);
    }
    if (maximum === Number.MAX_SAFE_INTEGER) throw new Error("Material index exceeds the safe integer limit");
    return maximum + 1;
  }

  function numberMaterials(records) {
    if (!Array.isArray(records)) throw new TypeError("Materials must be an array");
    const byRole = new Map();
    for (const record of records) {
      checkRecord(record);
      if (!byRole.has(record.role)) byRole.set(record.role, new Set());
      byRole.get(record.role).add(record.materialId.toLowerCase());
    }
    return records.map(record => ({ ...record, numbered: record.role !== "MAIN" && byRole.get(record.role).size > 1 }));
  }

  function resolveMaterials(records) {
    if (!Array.isArray(records)) throw new TypeError("Materials must be an array");
    const groups = new Map(), attachments = new Map(), indices = new Map();
    let mains = 0;
    for (const record of records) {
      checkRecord(record);
      const id = record.materialId.toLowerCase();
      if (!groups.has(id)) groups.set(id, { records: [] });
      const group = groups.get(id);
      group.records.push(record);
      if (record.current && record.role === "MAIN") mains++;
      // UIDs are unique per attachment. All versions of one material share a slot.
      const uid = record.attachmentUid.toLowerCase(), slot = `${record.role}:${record.index}`;
      const copy = attachments.get(uid), owner = indices.get(slot);
      if (copy) copy.duplicateUID = group.duplicateUID = true;
      else attachments.set(uid, group);
      if (owner && owner !== group) owner.duplicateSlot = group.duplicateSlot = true;
      else indices.set(slot, group);
    }
    const current = [], conflicts = [];
    for (const [materialId, { records: versions, duplicateUID, duplicateSlot }] of groups) {
      const reasons = [], first = versions[0];
      const chosen = versions.filter(r => r.current);
      if (!chosen.length) reasons.push("no-current");
      if (versions.length > 1) {
        if (chosen.length > 1) reasons.push("multiple-current");
        if (versions.some(r => r.role !== first.role || r.index !== first.index)) reasons.push("inconsistent-role-index");
        if (new Set(versions.map(r => r.version)).size !== versions.length) reasons.push("duplicate-version");
        if (chosen.length === 1 && versions.some(r => r.version > chosen[0].version)) reasons.push("stale-current");
      }
      if (duplicateUID) reasons.push("duplicate-attachment-uid");
      if (duplicateSlot) reasons.push("duplicate-role-index");
      if (mains > 1 && chosen.some(r => r.role === "MAIN")) reasons.push("multiple-main");
      if (reasons.length) conflicts.push({ materialId, reasons, records: versions });
      else current.push(chosen[0]);
    }
    return { current, conflicts };
  }

  const model = Object.freeze({ TAG_PREFIX, LEGACY_PREFIX, SUFFIX_TAG, ROLES, TYPES, normalizeSuffix, encodeSuffix, defaultSuffix, encodeMetadata, readMetadata, isClassificationTag, classify, parseExclusions, titleFor, filenameFor, nextIndex, numberMaterials, resolveMaterials });
  root.SupplModel = model;
  if (typeof module !== "undefined" && module.exports) module.exports = model;
})(globalThis);
