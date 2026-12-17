(function () {
  "use strict";
  // Zotero loads pane scripts before inserting the fragment, then dispatches its load event.
  document.addEventListener("load", function onLoad(event) {
    if (event.target.id !== "zotero-suppl-prefs") return;
    document.removeEventListener("load", onLoad, true);
    const app = Zotero.Suppl;
    const root = event.target;
    const prefsWindow = root.ownerDocument.defaultView;
    prefsWindow.addEventListener("keydown", event => {
      if (!root.isConnected || !root.getClientRects().length) return;
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      prefsWindow.close();
    });
    const language = root.querySelector("#suppl-language");
    const preference = app.pref("language", "auto");
    language.value = ["auto", "en-US", "zh-CN"].includes(preference) ? preference : "auto";
    for (const checkbox of root.querySelectorAll("[data-suppl-pref]")) {
      const name = checkbox.getAttribute("data-suppl-pref");
      checkbox.checked = app.pref(name, name !== "autoProcessImports" && name !== "hideMainOnly");
      checkbox.addEventListener("command", () => {
        Zotero.Prefs.set("extensions.zotero-suppl." + name, checkbox.checked, true);
      });
    }
    let mainFilterObserver;
    const stopObservingMainFilter = () => {
      if (mainFilterObserver === undefined) return;
      Zotero.Prefs.unregisterObserver(mainFilterObserver);
      mainFilterObserver = undefined;
      if (app.active === false) return;
      const restoreIndex = app.restores.indexOf(stopObservingMainFilter);
      if (restoreIndex !== -1) app.restores.splice(restoreIndex, 1);
    };
    mainFilterObserver = Zotero.Prefs.registerObserver("extensions.zotero-suppl.hideMainOnly", value => {
      if (!root.isConnected) { Promise.resolve().then(stopObservingMainFilter); return; }
      const checkbox = root.querySelector('[data-suppl-pref="hideMainOnly"]');
      if (checkbox) checkbox.checked = Boolean(value);
    }, true);
    app.restores.push(stopObservingMainFilter);
    root.addEventListener("unload", stopObservingMainFilter, { once: true });
    const html = "http://www.w3.org/1999/xhtml", body = root.querySelector("#suppl-type-settings");
    body.replaceChildren();
    for (const icon of root.querySelectorAll("[data-suppl-icon]")) {
      icon.replaceChildren(app.ui.icon(document, icon.getAttribute("data-suppl-icon")));
    }
    const previews = [];
    const languageFeedback = root.querySelector("#suppl-language-feedback");
    const localize = () => {
      app.localize(root);
      for (const preview of previews) preview();
    };
    language.addEventListener("command", () => {
      try { app.setLanguage(language.value); languageFeedback.textContent = ""; localize(); }
      catch (error) {
        language.value = app.pref("language", "auto");
        languageFeedback.textContent = app.t(error.message);
      }
    });
    const element = (tag, parent, text) => {
      const node = document.createElementNS(html, tag);
      if (text !== undefined) node.textContent = text;
      parent.append(node); return node;
    };
    // Keep validation beside the field, including when another section is collapsed.
    function bindField(input, feedback, validate, save) {
      let saved = false, saveError;
      function preview() {
        let message = saveError;
        try { validate(); }
        catch (error) {
          const line = /^Invalid exclusion regex \(line (\d+)\)/.exec(error.message)?.[1];
          message = line ? app.t("第 {line} 行的正则表达式无效，修改未保存。", { line }) : error.message;
        }
        if (message) {
          input.setAttribute("aria-invalid", "true"); feedback.classList.add("suppl-error");
          feedback.textContent = app.t(message);
        } else {
          input.removeAttribute("aria-invalid"); feedback.classList.remove("suppl-error");
          feedback.textContent = saved ? app.t("设置已保存。") : "";
        }
      }
      previews.push(preview);
      input.addEventListener("input", () => { saved = false; saveError = null; preview(); });
      input.addEventListener("change", () => {
        try { save(); saved = true; saveError = null; }
        catch (error) { saved = false; saveError = error.message; }
        preview();
      });
    }
    const exclusions = root.querySelector("#suppl-exclude-patterns");
    exclusions.value = app.pref("excludePatterns", "");
    bindField(exclusions, root.querySelector("#suppl-exclude-feedback"),
      () => app.model.parseExclusions(exclusions.value), () => app.setExcludePatterns(exclusions.value));
    for (const input of root.querySelectorAll("[data-suppl-number]")) {
      const name = input.getAttribute("data-suppl-number");
      const threshold = name === "autoExpandThreshold";
      input.value = app.pref(name, threshold ? 5 : 3);
      const feedback = root.querySelector(threshold ? "#suppl-expand-feedback" : "#suppl-depth-feedback");
      bindField(input, feedback, () => {
        const value = Number(input.value);
        const valid = String(input.value).trim() !== "" && Number.isInteger(value)
          && (threshold ? value >= 0 && value <= 1000 : value >= 1 && value <= 20);
        if (!valid) throw new Error(threshold ? "请输入 0 到 1000 的整数" : "请输入 1 到 20 的整数");
      }, () => {
        input.value = threshold ? app.setAutoExpandThreshold(input.value) : app.setOutlineDepth(input.value);
      });
    }
    for (const type of app.model.TYPES) {
      const row = element("tr", body);
      const name = element("td", row), title = element("div", name);
      title.className = "suppl-type-title";
      title.setAttribute("data-role", type.role);
      title.append(app.ui.icon(document, type.icon));
      element("span", title, type.label).setAttribute("data-suppl-l10n", type.label);
      element("small", name, type.detection).setAttribute("data-suppl-l10n", type.detection);
      const input = element("input", element("td", row));
      input.type = "text"; input.maxLength = 80;
      input.setAttribute("data-suffix-role", type.role);
      input.value = app.pref("suffix." + type.role, "");
      const preview = element("code", element("td", row));
      const feedback = element("small", input.parentNode);
      feedback.className = "suppl-feedback";
      feedback.id = "suppl-suffix-" + type.role;
      feedback.setAttribute("role", "status");
      input.setAttribute("aria-describedby", feedback.id + " suppl-suffix-status");
      bindField(input, feedback, () => {
        input.setAttribute("aria-label", app.t("{type}的文件名后缀", { type: app.labels[type.role] }));
        input.placeholder = app.model.defaultSuffix(type.role) || app.t("无后缀");
        preview.textContent = app.t("请修正后缀");
        const suffix = app.model.normalizeSuffix(input.value) || app.model.defaultSuffix(type.role);
        const extension = { DATA: ".csv", SLIDES: ".pptx", FIGURE: ".png", VIDEO: ".mp4", CODE: ".py", OTHER: ".zip", BIB: ".bib" }[type.role] || ".pdf";
        preview.textContent = "Paper" + suffix + extension;
      }, () => { input.value = app.setSuffix(type.role, input.value); });
    }
    localize();
  }, true);
})();
