(function (root) {
  "use strict";

  function filterRows(rows, { query = "", libraryID = "", type = "", hideMainOnly = false, failedParentIDs } = {}) {
    const terms = query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return rows.filter(row => {
      if (libraryID !== "" && String(row.libraryID) !== String(libraryID)) return false;
      if (type && !row.materialTypes.includes(type)) return false;
      if (hideMainOnly && !failedParentIDs?.has(row.parentID) && row.unclassifiedCount === 0
        && (!row.materialTypes.length || row.materialTypes.every(role => role === "MAIN"))) return false;
      const text = `${row.title} ${row.creators}`.normalize("NFKC").toLocaleLowerCase();
      return terms.every(term => text.includes(term));
    });
  }

  const explanations = {
    "no-current": "没有当前版本", "multiple-current": "同一材料有多个当前版本",
    "stale-current": "当前标记未指向最新版本", "duplicate-version": "材料版本号重复",
    "duplicate-attachment-uid": "附件身份重复", "duplicate-role-index": "材料编号重复",
    "multiple-main": "多个正文材料", "inconsistent-role-index": "材料类型或编号不一致"
  };

  function defaultT(message, args = {}) {
    return message.replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(args, key) ? String(args[key]) : token);
  }

  function stateFor(row, t = defaultT) {
    const states = [];
    if (row.unclassifiedCount > 0) states.push(t("待识别 {count} 个附件", { count: row.unclassifiedCount }));
    if (row.conflicts.length) {
      const reasons = [...new Set(row.conflicts.flatMap(conflict =>
        typeof conflict === "string" ? [conflict] : conflict.reasons))];
      states.push(t("冲突：{reasons}", { reasons: reasons.map(reason => t(explanations[reason] || reason)).join(t("；")) }));
    }
    if (row.missingCount > 0) states.push(t("缺失 {count} 个文件", { count: row.missingCount }));
    if (row.missingUnchecked || row.missingCount === undefined) states.push(t("文件存在性尚未检查"));
    if (!states.length) states.push(t("无冲突 · 本地文件齐全"));
    return states.join(t("；"));
  }

  function stateBadges(row, t = defaultT) {
    const badges = [];
    if (row.unclassifiedCount > 0) badges.push({ name: "unclassified", label: t("待识别 {count} 个附件", { count: row.unclassifiedCount }), count: row.unclassifiedCount });
    if (row.conflicts.length) badges.push({ name: "conflict",
      label: stateFor({ ...row, unclassifiedCount: 0, missingCount: 0, missingUnchecked: false }, t), count: row.conflicts.length });
    if (row.missingCount > 0) badges.push({ name: "missing", label: t("缺失 {count} 个文件", { count: row.missingCount }), count: row.missingCount });
    if (row.missingUnchecked || row.missingCount === undefined) badges.push({ name: "unchecked", label: t("文件存在性尚未检查") });
    if (!badges.length) badges.push({ name: "check", label: t("无冲突 · 本地文件齐全") });
    return badges;
  }

  root.SupplLibrary = { filterRows, stateFor, stateBadges };
  if (typeof module !== "undefined" && module.exports) module.exports = root.SupplLibrary;
  if (typeof window === "undefined") return;

  window.addEventListener("DOMContentLoaded", async () => {
    const app = window.arguments[0];
    const t = (message, args) => app.t(message, args);
    const scope = window.arguments[1] ?? null;
    const Zotero = window.opener.Zotero;
    const html = "http://www.w3.org/1999/xhtml";
    for (const node of document.querySelectorAll("[data-icon]")) node.append(app.ui.icon(document, node.getAttribute("data-icon")));
    const controls = Object.fromEntries(["scope-title", "scope-label", "search", "library", "type", "hide-main-only", "refresh", "locate", "expand-all", "classify-selected", "export-selected", "select-all", "selection-count", "status", "materials"]
      .map(id => [id, document.getElementById(id)]));
    let rows = [], anchorID = null, running = false, pendingLanguage = false, pendingMainFilter = false, pendingRefresh = false;
    let statusContent = () => "";
    let initialSelection = Boolean(scope), initialExpansion = true;
    const selected = new Set(), expanded = new Set(), details = new Map(), drafts = new Map(), failedParentIDs = new Set();
    const shortLabels = { SUPPLEMENT: "补充", PUBLISHED: "出版版", ACCEPTEDMS: "接受稿" };

    // This XUL window has no HTML title tooltip listener. Keep one overlay outside the table.
    const tip = document.getElementById("suppl-tip");
    let tipOwner, tipTimer;
    function hideTip() {
      if (!tipOwner) return;
      window.clearTimeout(tipTimer);
      tipOwner = null; tip.hidden = true;
    }
    function showTip(event) {
      const target = event.target.closest?.("[data-tip]");
      if (!target || target === tipOwner) return;
      hideTip();
      const keyboard = event.type === "focusin";
      if (keyboard && !target.matches(":focus-visible")) return;
      tipOwner = target;
      tipTimer = window.setTimeout(() => {
        if (!target.isConnected || window.closed || target !== tipOwner) return;
        tip.textContent = target.dataset.tip;
        tip.hidden = false;
        const bounds = target.getBoundingClientRect();
        const x = bounds.left + (bounds.width - tip.offsetWidth) / 2;
        const above = bounds.top - tip.offsetHeight - 7;
        tip.style.left = Math.max(8, Math.min(x, window.innerWidth - tip.offsetWidth - 8)) + "px";
        tip.style.top = Math.max(8, above >= 8 ? above : Math.min(bounds.bottom + 7, window.innerHeight - tip.offsetHeight - 8)) + "px";
      }, keyboard ? 0 : 300);
    }
    for (const name of ["pointerover", "focusin"]) window.addEventListener(name, showTip);
    for (const name of ["pointerout", "focusout"]) window.addEventListener(name, event => {
      if (tipOwner && !tipOwner.contains(event.relatedTarget)) hideTip();
    });
    for (const name of ["pointerdown", "scroll", "resize", "blur"]) window.addEventListener(name, hideTip, name === "scroll");
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !tipOwner) return;
      if (!tip.hidden) event.preventDefault();
      hideTip();
    }, true);

    function hint(node, message) {
      node.dataset.tip = message;
      node.setAttribute("aria-description", message);
    }

    function localizeChrome() {
      if (window.closed) return;
      controls["scope-title"].setAttribute("data-suppl-l10n", scope ? "附件管理" : "全局材料");
      app.localize(document);
      controls["scope-label"].textContent = scope ? app.scopeLabel(scope) : t("展开条目即可调整附件类型。");
      if (scope) hint(controls["scope-label"], t("此窗口只管理打开时选定的范围。"));
      hint(controls.refresh, t("刷新此范围内的附件和文件状态"));
      hint(controls["select-all"], t("全选或取消当前筛选的条目"));
      hint(controls["hide-main-only"], t("隐藏只有正文的条目，保留未分类附件"));
      document.title = "Zotero Suppl · " + controls["scope-title"].textContent + (scope ? " · " + controls["scope-label"].textContent : "");
    }
    localizeChrome();

    function element(tag, text, parent) {
      const node = document.createElementNS(html, tag);
      if (text !== undefined) node.textContent = text;
      if (parent) parent.append(node);
      return node;
    }

    function selectionIcons(label) {
      for (const name of ["empty", "checked", "mixed"]) {
        const icon = app.ui.icon(document, "checkbox-" + name);
        icon.setAttribute("class", "suppl-icon suppl-selection-" + name); label.append(icon);
      }
    }
    selectionIcons(controls["select-all"].parentNode);

    function visibleRows() {
      return filterRows(rows, { query: controls.search.value, libraryID: controls.library.value, type: controls.type.value,
        hideMainOnly: controls["hide-main-only"].checked, failedParentIDs });
    }

    function writeStatus() {
      if (window.closed) return;
      controls.status.textContent = statusContent();
      controls["selection-count"].textContent = t("已选 {count} 项", { count: selected.size });
    }

    function setStatus(message, args) {
      if (window.closed) return;
      statusContent = typeof message === "function" ? message : () => t(message, args);
      writeStatus();
    }

    function updateStatus() {
      const visible = visibleRows();
      setStatus(!rows.length ? "此范围内暂无需要识别或管理的条目"
        : !visible.length ? "没有匹配的条目。请调整标题、作者或筛选条件"
          : "显示 {visible} / {total} 个条目 · {count} 个附件",
      { visible: visible.length, total: rows.length, count: visible.reduce((count, row) => count + row.materialCount, 0) });
    }

    function focusLocator() {
      const active = document.activeElement;
      if (active?.isConnected && Object.values(controls).includes(active) && active.matches("button, input, select")) return { node: active };
      const row = active?.closest(".suppl-parent-row, .suppl-detail-row");
      if (row?.parentNode !== controls.materials) return null;
      if (active.matches("button.suppl-detail-retry")) return { parentID: row.dataset.parentId, control: "retry" };
      const attachment = active.closest("tr[data-attachment-id]");
      if (attachment) return { parentID: row.dataset.parentId, attachmentID: attachment.dataset.attachmentId,
        control: active.dataset.field || "action", action: active.dataset.action };
      return { parentID: row.dataset.parentId,
        control: active.matches('input[type="checkbox"]') ? "checkbox" : "disclosure" };
    }

    function restoreFocus(locator) {
      if (!locator || window.closed) return;
      if (locator.node?.isConnected && !locator.node.disabled) { locator.node.focus(); return; }
      const parent = [...controls.materials.children].find(row => row.classList.contains("suppl-parent-row")
        && row.dataset.parentId === locator.parentID);
      let target;
      if (["role", "action", "retry"].includes(locator.control)) {
        const detail = [...controls.materials.children].find(row => row.classList.contains("suppl-detail-row")
          && row.dataset.parentId === locator.parentID);
        if (locator.control === "retry") target = detail?.querySelector("button.suppl-detail-retry");
        else {
          const attachment = [...(detail?.querySelectorAll("tr") || [])].find(row => row.dataset.attachmentId === locator.attachmentID);
          target = attachment?.querySelector(locator.control === "action" ? 'button[data-action="' + locator.action + '"]'
            : 'select[data-field="role"]');
        }
      } else target = parent?.querySelector(locator.control === "checkbox" ? 'input[type="checkbox"]' : "button.suppl-disclosure");
      if (!target || target.disabled) target = parent?.querySelector("button.suppl-disclosure");
      (target && !target.disabled ? target : controls.search).focus();
    }

    function syncSelection() {
      if (window.closed) return;
      const visible = visibleRows(), ids = new Set(visible.map(row => row.parentID));
      for (const id of selected) if (!ids.has(id)) selected.delete(id);
      if (!ids.has(anchorID)) anchorID = null;
      for (const row of controls.materials.children) {
        const checkbox = row.querySelector('input[type="checkbox"]');
        if (!checkbox) continue;
        const chosen = selected.has(Number(checkbox.value));
        checkbox.checked = chosen;
        row.classList.toggle("selected", chosen);
      }
      const allSelected = visible.length > 0 && selected.size === visible.length;
      controls["select-all"].checked = allSelected;
      controls["select-all"].indeterminate = selected.size > 0 && !allSelected;
      controls["select-all"].disabled = running || !visible.length;
      controls["classify-selected"].disabled = running || !selected.size;
      controls["export-selected"].disabled = running || !selected.size;
      controls.locate.disabled = running || selected.size !== 1;
      hint(controls.locate, selected.size === 1 ? t("在 Zotero 主窗口中定位这篇文献") : t("只选一个条目，即可在 Zotero 中定位"));
      hint(controls["classify-selected"], selected.size ? t("只识别所选条目中未分类的附件，已有分类保持不变") : t("先勾选要识别的条目"));
      hint(controls["export-selected"], selected.size ? t("选择文件夹，复制所选条目的全部附件") : t("先勾选要导出附件的条目"));
      controls["selection-count"].textContent = t("已选 {count} 项", { count: selected.size });
      const collapsed = visible.length > 0 && visible.every(row => expanded.has(row.parentID));
      const mode = collapsed ? "collapse-all" : "expand-all", button = controls["expand-all"];
      button.disabled = running || !visible.length;
      if (button.dataset.mode !== mode) {
        button.dataset.mode = mode; button.replaceChildren(app.ui.icon(document, mode));
        element("span", t(collapsed ? "折叠全部" : "展开全部"), button);
      }
      hint(button, t(collapsed ? "折叠当前筛选的全部条目" : "展开当前筛选的全部条目"));
      button.setAttribute("aria-label", button.dataset.tip);
    }

    function chooseParent(id, event) {
      const ids = visibleRows().map(row => row.parentID);
      if (event.shiftKey && anchorID !== null) {
        if (!event.ctrlKey && !event.metaKey) selected.clear();
        const first = ids.indexOf(anchorID), last = ids.indexOf(id);
        for (const value of ids.slice(Math.min(first, last), Math.max(first, last) + 1)) selected.add(value);
      } else {
        if (event.ctrlKey || event.metaKey) { if (selected.has(id)) selected.delete(id); else selected.add(id); }
        else { selected.clear(); selected.add(id); }
        anchorID = id;
      }
      syncSelection(); updateStatus();
    }

    function fileInfo(cell, filename, title, pdf) {
      const file = element("div", undefined, cell); file.className = "suppl-file";
      const ext = filename.match(/\.([a-z0-9]{1,5})$/i)?.[1];
      const format = element("span", pdf ? "PDF" : ext?.toUpperCase(), file);
      format.className = "suppl-format"; format.setAttribute("aria-hidden", "true");
      if (!ext && !pdf) format.append(app.ui.icon(document, "main"));
      const info = element("div", undefined, file); info.className = "suppl-file-info";
      const name = element("span", undefined, info); name.className = "suppl-filename";
      // Reserve the distinguishing suffix and extension even when a long shared stem is elided.
      const ending = filename.match(/(?:[_-][^\s_.]{1,20})?\.[^\s.]{1,10}$/u)?.[0] || "";
      element("span", filename.slice(0, filename.length - ending.length), name);
      if (ending) element("span", ending, name).className = "suppl-ending";
      name.tabIndex = 0;
      name.dataset.tip = title && title !== filename ? filename + "\n" + title : filename;
      if (title && title !== filename) element("small", title, info).className = "suppl-file-title";
      return info;
    }

    async function afterAttachment(id, task) {
      let failure;
      try { await task(); } catch (error) { failure = error; }
      if (window.closed) return;
      try {
        const next = await app.getGlobalMaterials({ kind: "items", parentIDs: [id] });
        if (window.closed) return;
        rows = rows.flatMap(row => row.parentID === id ? next : [row]);
        filterOptions(); details.delete(id);
        if (!next.length) expanded.delete(id);
        if (expanded.has(id)) await readDetails(id);
        render();
      }
      catch (error) {
        if (expanded.has(id)) await readDetails(id);
        render(); failure ||= error;
      }
      if (failure) throw failure;
    }

    function actionButton(parent, item, key, label, task, message) {
      const button = element("button", undefined, parent);
      button.className = "suppl-plain"; button.dataset.action = key;
      button.append(app.ui.icon(document, { read: "open-window", current: "check", renumber: "refresh" }[key]));
      element("span", t(label), button);
      button.setAttribute("aria-label", t("{action}：{filename}", { action: t(label), filename: item.attachmentFilename || t("未命名附件") }));
      hint(button, { read: t("在新窗口中只打开这份 PDF，不接续其他附件"), current: t("将最新保存的文件设为当前版本"),
        renumber: t("为同类型的附件分配新编号") }[key]);
      button.dataset.readonly = String(key !== "read" && !item.isEditable());
      button.disabled = running || button.dataset.readonly === "true";
      if (button.dataset.readonly === "true") hint(button, t("只读资料库，无法更改附件"));
      button.addEventListener("click", () => {
        if (running || window.closed || (key !== "read" && !item.isEditable())) return;
        return act(task, message, { preserveFocus: key !== "read" });
      });
      return button;
    }

    function materialSummary(record, cell) {
      const summary = element("div", undefined, cell); summary.className = "suppl-material-summary";
      if (!record.materialCount) element("span", t("无附件"), summary).className = "suppl-group-label";
      for (const { role, count, conflictCount } of record.materialGroups) {
        const label = role ? (shortLabels[role] ? t(shortLabels[role]) : app.labels[role]) : t("未分类");
        const group = element("span", undefined, summary);
        group.className = "suppl-material-group " + (role ? "classified" + (conflictCount ? " conflict" : "") : "unclassified");
        group.setAttribute("data-role", role || "UNCLASSIFIED");
        group.title = role ? t("已分类：{label} {count} 个附件", { label, count })
          : t("未分类 {count} 个附件", { count });
        if (conflictCount) group.title = t("{message}；冲突 {count} 项", { message: group.title, count: conflictCount });
        group.dataset.tip = group.title;
        group.setAttribute("aria-label", group.title); group.setAttribute("role", "img");
        group.append(app.ui.icon(document, role ? app.ui.roleIcon(role) : "unclassified"));
        element("span", label, group).className = "suppl-group-label";
        element("span", String(count), group).className = "suppl-group-count";
      }
      const entries = details.get(record.parentID)?.entries || [];
      const recordErrors = entries.filter(entry => entry.error), fileErrors = entries.filter(entry => entry.fileError);
      const warnings = [];
      if (record.conflicts.length || recordErrors.length) warnings.push({ name: "conflict",
        label: record.conflicts.length ? stateFor({ ...record, unclassifiedCount: 0, missingCount: 0, missingUnchecked: false }, t)
          : t("附件记录读取失败：{message}", { message: recordErrors.map(entry => t(entry.error)).join(t("；")) }) });
      if (record.missingCount > 0) warnings.push({ name: "missing", label: t("缺失 {count} 个文件", { count: record.missingCount }) });
      if (fileErrors.length) warnings.push({ name: "missing", label: t("文件检查失败：{message}", { message: fileErrors.map(entry => t(entry.fileError)).join(t("；")) }) });
      for (const { name, label } of warnings) {
        const warning = element("span", undefined, summary); warning.className = "suppl-file-status";
        warning.title = label; warning.setAttribute("aria-label", label); warning.setAttribute("role", "img");
        warning.dataset.tip = label;
        warning.append(app.ui.icon(document, name));
      }
    }

    function detail(record) {
      const row = element("tr", undefined, controls.materials);
      row.className = "suppl-detail-row"; row.dataset.parentId = String(record.parentID);
      const cell = element("td", undefined, row); cell.colSpan = 4;
      const box = element("div", undefined, cell); box.className = "suppl-inline-attachments";
      box.id = "suppl-attachments-" + record.parentID;
      box.setAttribute("role", "region"); box.setAttribute("aria-label", t("{title} 的附件", { title: record.title || t("无标题") }));
      const data = details.get(record.parentID);
      if (!data) { element("p", t("正在读取附件…"), box); return; }
      if (data.error) {
        element("p", t(data.error), box).setAttribute("role", "alert");
        const retry = element("button", t("重试读取"), box); retry.className = "suppl-detail-retry"; retry.disabled = running;
        hint(retry, t("重新读取这篇文献的附件"));
        retry.addEventListener("click", () => open(record.parentID));
        return;
      }
      if (!data.entries.length) { element("p", t("没有可用的文件附件。"), box); return; }
      const conflicts = new Map(data.resolved.conflicts.map(conflict => [conflict.materialId, conflict]));
      const groups = new Map();
      for (const { metadata } of data.entries) {
        if (!metadata) continue;
        const id = metadata.materialId.toLowerCase();
        const group = groups.get(id) || { count: 0, latest: 0 };
        group.count++; group.latest = Math.max(group.latest, metadata.version); groups.set(id, group);
      }
      if (conflicts.size) element("p", t("材料记录存在冲突。请选择最新已保存版本为当前；重复身份、版本号或类型需先调整。"), box).className = "suppl-note";
      const table = element("table", undefined, box); table.className = "suppl-inline-types";
      const header = element("tr", undefined, element("thead", undefined, table));
      for (const label of ["附件", "材料类型", "操作"]) element("th", t(label), header).setAttribute("scope", "col");
      const body = element("tbody", undefined, table);
      for (const entry of data.entries) {
        const { item, metadata, error, fileError, missing } = entry;
        const attachment = element("tr", undefined, body); attachment.dataset.attachmentId = String(item.id);
        const filename = item.attachmentFilename || t("未命名附件");
        const info = fileInfo(element("td", undefined, attachment), filename, error ? "" : item.getField("title"), item.isPDFAttachment());
        const id = metadata?.materialId.toLowerCase();
        const conflict = conflicts.get(id), group = groups.get(id);
        if (metadata && (group.count > 1 || !metadata.current || conflict)) {
          element("span", t("{state} v{version}", { state: t(metadata.current ? "当前" : "历史"), version: metadata.version }), info).className = "suppl-version";
        }
        if (!item.isEditable()) element("span", t("只读"), info).className = "suppl-readonly";
        if (missing) {
          const warning = element("small", t("本地文件缺失"), info); warning.className = "suppl-error missing";
          warning.setAttribute("aria-label", t("缺失 {count} 个文件", { count: 1 }));
        }
        if (error || conflict) {
          const reason = error ? t("附件记录读取失败：{message}", { message: t(error) }) : conflict.reasons.map(key => t(explanations[key] || "材料类型或编号不一致")).join(t("；"));
          const warning = element("small", reason, info); warning.className = "suppl-error conflict";
          warning.setAttribute("aria-label", reason);
        }
        if (fileError) element("small", t("文件检查失败：{message}", { message: t(fileError) }), info).className = "suppl-error";
        const wrap = element("div", undefined, element("td", undefined, attachment));
        wrap.className = "suppl-type-title " + (metadata ? "classified" + (error || conflict ? " conflict" : "") : "unclassified");
        wrap.dataset.role = metadata?.role || "UNCLASSIFIED";
        wrap.append(app.ui.icon(document, metadata ? app.ui.roleIcon(metadata.role) : "unclassified"));
        const type = element("select", undefined, wrap);
        type.setAttribute("aria-label", t("{filename} 材料类型", { filename }));
        element("option", t("未分类"), type).value = "";
        for (const [role, label] of Object.entries(app.labels)) element("option", label, type).value = role;
        const previous = metadata?.role || "";
        type.value = previous; type.dataset.field = "role"; type.dataset.savedValue = previous;
        type.dataset.readonly = String(!item.isEditable()); type.disabled = running || !item.isEditable();
        hint(type, type.dataset.readonly === "true" ? t("只读资料库，无法更改附件") : t("选择后立即保存，附件标题和文件名可能随之更改"));
        type.addEventListener("change", () => {
          const role = type.value;
          type.value = previous;
          if (role === previous || running || !item.isEditable()) return;
          drafts.delete(attachment.dataset.attachmentId);
          return act(() => afterAttachment(record.parentID, () => app.setRole(item, role)), "正在保存附件类型…");
        });
        wrap.append(app.ui.icon(document, "disclosure"));
        const actions = element("td", undefined, attachment); actions.className = "suppl-row-actions";
        if (item.isPDFAttachment()) actionButton(actions, item, "read", "单独阅读", () => Zotero.Reader.open(item.id, undefined,
          { openInWindow: true, allowDuplicate: true, supplSingle: true }), "正在处理…");
        const latest = metadata && metadata.version === group.latest;
        if (latest && (!metadata.current || conflict?.reasons.some(reason => ["no-current", "multiple-current", "stale-current"].includes(reason)))) {
          actionButton(actions, item, "current", "设为当前", () => afterAttachment(record.parentID, () => app.makeCurrent(item)), "正在设为当前版本…");
        }
        if (metadata && conflict?.reasons.includes("duplicate-role-index")) {
          actionButton(actions, item, "renumber", "重新编号", () => afterAttachment(record.parentID, () => app.setRole(item, metadata.role)), "正在重新编号…");
        }
      }
    }

    function render() {
      if (window.closed) return;
      hideTip();
      const focus = !running && focusLocator();
      rememberDrafts();
      const visible = visibleRows();
      controls.materials.replaceChildren();
      for (const record of visible) {
        const row = element("tr", undefined, controls.materials);
        row.className = "suppl-parent-row"; row.dataset.parentId = String(record.parentID);
        const selection = element("td", undefined, row), label = element("label", undefined, selection);
        label.className = "suppl-selection";
        const checkbox = element("input", undefined, label);
        checkbox.type = "checkbox"; checkbox.name = "parents"; checkbox.value = record.parentID;
        checkbox.disabled = running;
        checkbox.setAttribute("aria-label", t("选择 {title}", { title: record.title || t("无标题") }));
        checkbox.dataset.tip = checkbox.getAttribute("aria-label");
        selectionIcons(label);
        checkbox.addEventListener("change", () => {
          if (running) return;
          if (checkbox.checked) selected.add(record.parentID); else selected.delete(record.parentID);
          anchorID = record.parentID; syncSelection(); updateStatus();
        });
        label.addEventListener("click", event => event.stopPropagation());
        const disclosure = element("button", undefined, selection); disclosure.className = "suppl-disclosure";
        disclosure.append(app.ui.icon(document, "disclosure")); disclosure.disabled = running;
        const action = t(expanded.has(record.parentID) ? "折叠附件" : "展开附件");
        disclosure.dataset.tip = expanded.has(record.parentID) ? action : t("展开条目即可调整附件类型。");
        disclosure.setAttribute("aria-label", t("{action}：{title}", { action, title: record.title || t("无标题") }));
        disclosure.setAttribute("aria-expanded", String(expanded.has(record.parentID)));
        disclosure.setAttribute("aria-controls", "suppl-attachments-" + record.parentID);
        disclosure.addEventListener("click", event => {
          event.stopPropagation();
          if (running) return;
          if (expanded.has(record.parentID)) { expanded.delete(record.parentID); render(); }
          else return open(record.parentID);
        });
        row.addEventListener("click", event => { if (!running) chooseParent(record.parentID, event); });
        const title = element("td", record.title || t("无标题"), row);
        element("small", [record.creators, record.year].filter(Boolean).join(" · "), title);
        element("td", record.libraryName, row);
        materialSummary(record, element("td", undefined, row));
        if (expanded.has(record.parentID)) detail(record);
      }
      syncSelection(); updateStatus();
      restoreDrafts();
      if (!running) restoreFocus(focus);
    }

    function options(control, choices, allLabel) {
      const previous = control.value;
      control.replaceChildren();
      element("option", t(allLabel), control).value = "";
      for (const [value, label] of choices) element("option", label, control).value = value;
      control.value = choices.some(([value]) => String(value) === previous) ? previous : "";
    }

    async function act(task, message, { preserveFocus = true } = {}) {
      if (running || window.closed) return;
      hideTip();
      let focus = focusLocator();
      rememberDrafts();
      running = true;
      for (const control of document.querySelectorAll("button, input, select")) control.disabled = true;
      controls.materials.setAttribute("aria-busy", "true");
      setStatus(message);
      try { await task(); if (!preserveFocus) focus = null; }
      catch (error) { setStatus(error.message); }
      finally {
        running = false;
        if (window.closed) return;
        for (const control of document.querySelectorAll("button, input, select")) control.disabled = control.dataset.readonly === "true";
        controls.materials.setAttribute("aria-busy", "false");
        syncSelection();
        restoreDrafts();
        restoreFocus(focus);
        if (pendingLanguage) { pendingLanguage = false; relocalize(); }
        if (pendingMainFilter) {
          pendingMainFilter = false;
          const previousStatus = statusContent;
          render();
          statusContent = previousStatus; writeStatus();
        }
        if (pendingRefresh) { pendingRefresh = false; await requestRefresh(); }
      }
    }

    function filterOptions() {
      const libraries = [...new Map(rows.map(row => [row.libraryID, row.libraryName]))]
        .sort((a, b) => a[1].localeCompare(b[1]));
      const present = new Set(rows.flatMap(row => row.materialTypes));
      const types = ["UNCLASSIFIED", ...Object.keys(app.labels)].filter(role => present.has(role))
        .map(role => [role, role === "UNCLASSIFIED" ? t("未分类") : app.labels[role]]);
      options(controls.library, libraries, "全部资料库");
      options(controls.type, types, "全部材料类型");
    }

    function rememberDrafts() {
      for (const row of controls.materials.querySelectorAll("tr[data-attachment-id]")) {
        const role = row.querySelector('select[data-field="role"]');
        if (role.value !== role.dataset.savedValue) drafts.set(row.dataset.attachmentId, role.value);
        else drafts.delete(row.dataset.attachmentId);
      }
    }

    function restoreDrafts() {
      if (window.closed) return;
      for (const row of controls.materials.querySelectorAll("tr[data-attachment-id]")) {
        const draft = drafts.get(row.dataset.attachmentId);
        if (draft !== undefined) row.querySelector('select[data-field="role"]').value = draft;
      }
    }

    function relocalize() {
      if (window.closed) return;
      if (running) { pendingLanguage = true; return; }
      const focus = focusLocator(), previousStatus = statusContent;
      rememberDrafts();
      localizeChrome(); filterOptions(); controls["expand-all"].dataset.mode = "";
      render(); restoreDrafts();
      statusContent = previousStatus; writeStatus(); restoreFocus(focus);
    }

    function requestRefresh() {
      if (window.closed) return;
      if (running) { pendingRefresh = true; return; }
      return act(refresh, "正在读取各资料库材料…");
    }

    async function refresh() {
      if (window.closed) return;
      const next = await app.getGlobalMaterials(scope);
      if (window.closed) return;
      rows = filterRows(next); filterOptions();
      const currentIDs = new Set(rows.map(row => row.parentID));
      for (const id of failedParentIDs) if (!currentIDs.has(id)) failedParentIDs.delete(id);
      if (initialSelection) { for (const row of visibleRows()) selected.add(row.parentID); initialSelection = false; }
      if (initialExpansion) {
        initialExpansion = false;
        const threshold = app.pref("autoExpandThreshold", 5), visible = visibleRows();
        if (Number.isInteger(threshold) && threshold > 0 && threshold <= 1000 && visible.length <= threshold) {
          for (const row of visible) expanded.add(row.parentID);
        }
      }
      const retained = new Set(rows.map(row => row.parentID));
      for (const id of expanded) if (!retained.has(id)) expanded.delete(id);
      details.clear();
      render();
      for (const id of expanded) { if (window.closed) return; await readDetails(id); }
      render();
    }

    async function parent(id) {
      const item = await Zotero.Items.getAsync(id);
      if (!item || item.deleted || !item.isRegularItem()) throw new Error(t("条目已删除或不可用，请刷新材料列表。"));
      return item;
    }

    async function readDetails(id) {
      try {
        const entries = [];
        for (const item of await app.attachmentsFor(await parent(id))) {
          let metadata, error, fileError, missing;
          try { metadata = await app.readMetadata(item); } catch (failure) { error = failure.message; }
          error ||= app.errors?.get(item.id) || app.fileErrors?.get(item.id);
          try { missing = !await item.getFilePathAsync(); } catch (failure) { fileError = failure.message; }
          entries.push({ item, metadata, error, fileError, missing });
        }
        if (window.closed) return;
        const resolved = app.model.resolveMaterials(entries.filter(entry => entry.metadata).map(entry => ({ ...entry.metadata, itemID: entry.item.id })));
        details.set(id, { entries, resolved });
        const summary = rows.find(row => row.parentID === id);
        if (summary) {
          summary.missingCount = entries.filter(entry => entry.missing).length;
          summary.missingUnchecked = entries.some(entry => entry.fileError);
        }
      } catch (error) { details.set(id, { error: error.message }); }
    }

    function expandParents(ids) {
      if (!ids.length || running) return;
      return act(async () => {
        for (const id of ids) expanded.add(id);
        render();
        const failures = [];
        for (const id of ids) {
          const cached = details.get(id);
          if (!cached || cached.error) await readDetails(id);
          else {
            try { await parent(id); } catch (error) { details.set(id, { error: error.message }); }
          }
          if (window.closed) return;
          if (details.get(id).error) failures.push({ title: rows.find(row => row.parentID === id)?.title || id, message: details.get(id).error });
        }
        render();
        if (failures.length) setStatus(() => failures.map(failure => t("{title}：{message}", { title: failure.title, message: t(failure.message) })).join(t("；")));
      }, "正在读取附件…");
    }

    function open(id) { return expandParents([id]); }

    function selectedIDs() { return visibleRows().filter(row => selected.has(row.parentID)).map(row => row.parentID); }

    function exportSelected() {
      if (running || !selected.size) return;
      const ids = selectedIDs();
      return act(async () => {
        const parents = [], failures = [];
        for (const id of ids) {
          if (window.closed) return;
          try { parents.push(await parent(id)); } catch (error) { failures.push({ id, message: error.message }); }
        }
        if (window.closed) return;
        const result = parents.length ? await app.exportParents(parents) : undefined;
        if (window.closed) return;
        setStatus(() => (result ? t("已导出 {copied} 个附件；缺失 {missing}，失败 {failed}。目录：{directory}", {
          copied: result.copied.length, missing: result.missing.length, failed: result.errors.length + failures.length, directory: result.directory
        }) : t(parents.length ? "已取消导出" : "没有可导出的所选条目"))
          + failures.map(failure => t("；") + t("{title}：{message}", { title: rows.find(row => row.parentID === failure.id)?.title || failure.id, message: t(failure.message) })).join(""));
      }, "正在导出所选附件…");
    }

    function classifySelected() {
      if (running || !selected.size) return;
      const ids = selectedIDs();
      return act(async () => {
        let processed = 0, skipped = 0, refreshError;
        const failures = [], notes = [];
        for (const id of ids) {
          const label = rows.find(row => row.parentID === id)?.title || String(id);
          try {
            const item = await parent(id);
            if (!item.isEditable()) { skipped++; continue; }
            const result = await app.manageParent(item, true);
            if (result?.failures.length) throw new Error(result.failures.join("\n"));
            processed++; failedParentIDs.delete(id);
          } catch (error) { failures.push({ id, label, error: error.message }); failedParentIDs.add(id); }
        }
        if (window.closed) return;
        try { await refresh(); }
        catch (error) {
          refreshError = error.message;
          for (const id of expanded) await readDetails(id);
          render();
        }
        const hiddenFailure = controls.type.value && failures.some(failure => {
          const row = rows.find(row => row.parentID === failure.id);
          return row && !visibleRows().some(visible => visible.parentID === failure.id)
            && filterRows([row], { query: controls.search.value, libraryID: controls.library.value,
              hideMainOnly: controls["hide-main-only"].checked, failedParentIDs }).length;
        });
        if (hiddenFailure) { controls.type.value = ""; render(); notes.push(() => t("为保留失败项已清除类型筛选")); }
        for (const failure of failures) {
          if (rows.some(row => row.parentID === failure.id)) selected.add(failure.id);
          else notes.push(() => t("失败项已从材料列表消失，无法保持选中：{title}", { title: failure.label }));
        }
        syncSelection();
        const unknown = rows.filter(row => ids.includes(row.parentID)).reduce((count, row) => count + row.unclassifiedCount, 0);
        setStatus(() => t("已处理 {processed} 项；{unknown}；跳过 {skipped} 项；失败 {failed} 项", {
          processed, unknown: refreshError ? t("未分类状态未能刷新") : t("未分类 {count} 个附件", { count: unknown }), skipped, failed: failures.length
        }) + [...failures.map(failure => t("{title}：{message}", { title: failure.label, message: t(failure.error) })),
          ...notes.map(note => note()), ...(refreshError ? [t("刷新失败：{message}", { message: t(refreshError) })] : [])]
          .map(text => t("；") + text).join(""));
      }, "正在识别所选条目的未分类附件…");
    }

    controls.search.addEventListener("input", () => { if (!running) render(); });
    controls.library.addEventListener("change", () => { if (!running) render(); });
    controls.type.addEventListener("change", () => { if (!running) render(); });
    controls["hide-main-only"].checked = app.pref("hideMainOnly", false);
    controls["hide-main-only"].addEventListener("change", () => {
      Zotero.Prefs.set("extensions.zotero-suppl.hideMainOnly", controls["hide-main-only"].checked, true);
    });
    const mainFilterObserver = Zotero.Prefs.registerObserver("extensions.zotero-suppl.hideMainOnly", value => {
      if (window.closed) return;
      controls["hide-main-only"].checked = Boolean(value);
      if (running) { pendingMainFilter = true; return; }
      render();
    }, true);
    window.addEventListener("unload", () => Zotero.Prefs.unregisterObserver(mainFilterObserver), { once: true });
    controls.refresh.addEventListener("click", requestRefresh);
    controls.locate.addEventListener("click", () => {
      if (running || selected.size !== 1) return;
      return act(async () => {
        const pane = Zotero.getActiveZoteroPane?.() || Zotero.getMainWindow()?.ZoteroPane;
        const win = pane?.document?.defaultView || Zotero.getMainWindow();
        if (!pane || !win) throw new Error(t("请先打开 Zotero 主窗口。"));
        const item = await parent(selected.values().next().value);
        if (window.closed || win.closed) return;
        if (await pane.selectItem(item.id, { inLibraryRoot: true }) === false) {
          throw new Error(t("条目已删除或不可用，请刷新材料列表。"));
        }
        if (window.closed || win.closed) return;
        win.focus();
        setStatus("已定位父条目");
      }, "正在定位父条目…", { preserveFocus: false });
    });
    controls["select-all"].addEventListener("change", () => {
      if (running) return;
      selected.clear();
      if (controls["select-all"].checked) for (const row of visibleRows()) selected.add(row.parentID);
      anchorID = null; syncSelection(); updateStatus();
    });
    controls["expand-all"].addEventListener("click", () => {
      if (running) return;
      const ids = visibleRows().map(row => row.parentID);
      if (ids.length && ids.every(id => expanded.has(id))) { for (const id of ids) expanded.delete(id); render(); }
      else return expandParents(ids);
    });
    controls["classify-selected"].addEventListener("click", classifySelected);
    controls["export-selected"].addEventListener("click", exportSelected);
    window.addEventListener("suppl-language-changed", relocalize);
    window.addEventListener("suppl-refresh-requested", requestRefresh);
    await act(refresh, "正在读取各资料库材料…");
  }, { once: true });
})(globalThis);
