"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const L = require("../addon/content/l10n.js");
const M = require("../addon/content/model.js");
const content = path.join(__dirname, "../addon/content");

test("language overrides are explicit and automatic language follows Zotero before the platform fallback", () => {
  const platform = { locale: { appLocalesAsBCP47: ["en-US"] } };
  assert.equal(L.resolveLocale("auto", { locale: "zh-CN" }, platform), "zh-CN");
  assert.equal(L.resolveLocale("auto", { locale: "zh-TW" }, platform), "zh-CN");
  assert.equal(L.resolveLocale("en-US", { locale: "zh-CN" }, platform), "en-US");
  assert.equal(L.resolveLocale("zh-CN", { locale: "en-US" }, platform), "zh-CN");
  assert.equal(L.resolveLocale("auto", {}, { locale: { appLocalesAsBCP47: ["zh-CN"] } }), "zh-CN");
  assert.equal(L.resolveLocale("auto", {}, { locale: { appLocaleAsBCP47: "zh-CN" } }), "zh-CN");
  assert.equal(L.resolveLocale("unknown", { locale: "fr-FR" }, platform), "en-US");
  assert.equal(L.resolveLocale(), "en-US");
});

test("language precedence keeps menu translations consistent across host and platform locales", () => {
  const locales = [[undefined, undefined], ["zh", "zh-CN"], ["ZH_Hant_TW", "zh-CN"], ["zh-Hans", "zh-CN"],
    ["zhang", "en-US"], ["fr-FR", "en-US"], ["en-GB", "en-US"]];
  for (const choice of ["auto", "zh-CN", "en-US", "unsupported"]) {
    for (const [host, hostLanguage] of locales) for (const [platform, platformLanguage] of locales) {
      const explicit = ["zh-CN", "en-US"].includes(choice) ? choice : undefined;
      const expected = explicit || hostLanguage || platformLanguage || "en-US";
      const locale = L.resolveLocale(choice, { locale: host }, { locale: { appLocalesAsBCP47: [platform] } });
      const context = JSON.stringify({ choice, host, platform });
      assert.equal(locale, expected, context);
      for (const [key, label] of [["跟随 Zotero", "Follow Zotero"], ["识别所选", "Identify selected"],
        ["管理附件…", "Manage attachments…"], ["全局材料…", "All materials…"],
        ["导出全部材料…", "Export all materials…"]]) {
        assert.equal(L.t(key, {}, locale), expected === "en-US" ? label : key, context);
      }
    }
  }
});

test("material update labels are absent from the translation catalog", () => {
  for (const key of ["检查材料更新", "检查所选更新", "来源与更新", "自动检查材料下载来源"]) {
    assert.equal(L.t(key, {}, "en-US"), key);
  }
});

test("attachment details localize manual classification, history, conflict repair and export", () => {
  for (const [key, label] of [
    ["附件", "Attachment"], ["材料类型", "Material type"],
    ["操作", "Actions"], ["未分类", "Unclassified"],
    ["历史版本", "Previous version"], ["单独阅读", "Read separately"],
    ["设为当前", "Set as current"], ["重新编号", "Renumber"], ["导出所选附件", "Export selected attachments"]
  ]) {
    assert.equal(L.t(key, {}, "en-US"), label);
    assert.equal(L.t(key, {}, "zh-CN"), key);
  }
  assert.equal(L.t("缺失 {count} 个文件", { count: 2 }, "en-US"), "Missing files: 2");
  assert.equal(L.t("文件检查失败：{message}", { message: "EACCES" }, "en-US"), "File check failed: EACCES");
});

test("translation substitutes parameters once and leaves unknown diagnostic text unchanged", () => {
  const filename = "{reason}<img src='file.pdf'>数据.pdf";
  assert.equal(L.t("文件缺失：{filename}", { filename }, "en-US"), "Missing file: " + filename);
  assert.equal(L.t("文件缺失：{filename}", { filename }, "zh-CN"), "文件缺失：" + filename);
  assert.equal(L.t("NS_ERROR_FAILURE at addon.js:42", {}, "zh-CN"), "NS_ERROR_FAILURE at addon.js:42");
  assert.equal(L.t("Current version", {}, "zh-CN"), "当前版本");
  assert.equal(L.t("当前版本", {}, "en-US"), "Current version");
  assert.equal(L.t("toString", {}, "en-US"), "toString");
});

test("outline and MISC labels have the requested English and Chinese text", () => {
  for (const [key, expected] of [
    ["展开全部目录", "Expand all outline entries"],
    ["收起至一级", "Collapse to level 1"],
    ["目录默认展开层级", "Default outline depth"],
    ["PDF 目录", "PDF outline"],
    ["默认展开 3 级，正文和补充材料等分组不计入层级。", "Expand 3 levels by default. Material groups don’t count as levels."],
    ["杂项", "Misc"],
    ["仅手动指定；未识别文件保持未分类", "Manual assignment only; unidentified files stay unclassified"],
    ["请输入 1 到 20 的整数", "Enter an integer from 1 to 20"],
  ]) {
    assert.equal(L.t(key, {}, "en-US"), expected);
    assert.equal(L.t(key, {}, "zh-CN"), key);
  }
});

test("every static UI translation and role description has an English value with matching parameters", () => {
  const keys = new Set(M.TYPES.flatMap(type => [type.label, type.detection]));
  for (const name of ["app.js", "prefs.js", "library.js"]) {
    const source = fs.readFileSync(path.join(content, name), "utf8");
    for (const match of source.matchAll(/\bt\(\s*("(?:\\.|[^"\\])*")/g)) {
      const key = JSON.parse(match[1]);
      if (/\p{Script=Han}/u.test(key)) keys.add(key);
    }
  }
  for (const name of ["prefs.xhtml", "library.xhtml"]) {
    const source = fs.readFileSync(path.join(content, name), "utf8");
    for (const match of source.matchAll(/data-suppl-l10n(?:-[\w-]+)?="([^"]+)"/g)) keys.add(match[1]);
  }
  for (const key of keys) {
    const english = L.t(key, {}, "en-US");
    assert.doesNotMatch(english, /\p{Script=Han}/u, "Untranslated UI: " + key);
    const parameters = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();
    assert.deepEqual(parameters(english), parameters(key), "Different translation parameters: " + key);
  }
  assert.ok(keys.size > 100, "Coverage includes the actual window and preference text");
});

test("static localization preserves SVG siblings and editable values and can switch back", () => {
  const node = (attributes = {}, text = "") => ({ attributes, textContent: text,
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; } });
  const label = node({ "data-suppl-l10n": "识别所选" }, "识别所选");
  const input = Object.assign(node({ "data-suppl-l10n-placeholder": "检索标题或作者",
    "data-suppl-l10n-aria-label": "检索标题或作者" }), { value: "Pending 数据 title", svg: { id: "unchanged" } });
  const root = Object.assign(node(), { querySelectorAll: () => [label, input] });
  L.localize(root, "en-US");
  assert.equal(label.textContent, "Identify selected");
  assert.equal(input.attributes.placeholder, "Search titles or authors");
  assert.equal(input.attributes["aria-label"], "Search titles or authors");
  assert.equal(input.value, "Pending 数据 title");
  assert.equal(input.svg.id, "unchanged");
  assert.equal(root.attributes.lang, "en-US");
  L.localize(root, "zh-CN");
  assert.equal(label.textContent, "识别所选");
  assert.equal(root.attributes.lang, "zh-CN");
  assert.equal(input.value, "Pending 数据 title");
});
