(function () {
  "use strict";

  function filename(value) {
    if (typeof value !== "string" || !value || value === "." || value === ".."
      || /[/\\\x00-\x1f]/.test(value)) {
      throw new Error("Invalid attachment filename");
    }
    return value;
  }

  function directoryName(value) {
    let name = String(value || "item").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .slice(0, 100).replace(/[. ]+$/, "");
    if (!name) name = "item";
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = "_" + name;
    return name;
  }

  function message(error) {
    return error?.message || String(error);
  }

  function decodeEntities(value) {
    const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
    return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, name) => {
      if (name[0] !== "#") return entities[name.toLowerCase()];
      const code = parseInt(name.slice(name[1].toLowerCase() === "x" ? 2 : 1),
        name[1].toLowerCase() === "x" ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
  }

  function cssReferences(text) {
    return Array.from(text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi),
    match => match.slice(1).find(value => value !== undefined)?.trim()).filter(Boolean);
  }

  function htmlReferences(text) {
    // shortcut: discover literal HTML/CSS URLs; use browser capture for script-generated resources.
    const references = [];
    text = text.replace(/<!--[\s\S]*?-->/g, "")
      .replace(/(<script\b[^>]*>)[\s\S]*?<\/script\s*>/gi, "$1</script>");
    for (const tag of text.matchAll(/<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const attributes = Object.create(null);
      for (const attribute of tag[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
        attributes[attribute[1].toLowerCase()] = decodeEntities(attribute.slice(2).find(value => value !== undefined));
      }
      const name = tag[1].toLowerCase();
      if (/^(?:img|script|iframe|embed|video|audio|source|track|input)$/.test(name) && attributes.src) {
        references.push(attributes.src);
      }
      if (name === "link" && /\bstylesheet\b/i.test(attributes.rel || "") && attributes.href) {
        references.push(attributes.href);
      }
      if (name === "object" && attributes.data) references.push(attributes.data);
      if (name === "image" && (attributes.href || attributes["xlink:href"])) {
        references.push(attributes.href || attributes["xlink:href"]);
      }
      if (attributes.poster) references.push(attributes.poster);
      if (attributes.srcset && !attributes.srcset.trim().startsWith("data:")) {
        references.push(...attributes.srcset.split(",").map(candidate => candidate.trim().split(/\s+/)[0]));
      }
      if (attributes.style) references.push(...cssReferences(attributes.style));
    }
    for (const style of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
      references.push(...cssReferences(style[1]));
    }
    return references;
  }

  class SupplFiles {
    constructor(app) {
      this.app = app;
    }

    async hash(path) {
      return IOUtils.computeHexDigest(path, "sha256");
    }

    async assertNoSymlinks(path) {
      if (!PathUtils.isAbsolute(path)) throw new Error("An absolute file path is required");
      for (let current = path; current; current = PathUtils.parent(current)) {
        if (await IOUtils.exists(current) && Zotero.File.pathToFile(current).isSymlink()) {
          throw new Error("Symbolic link skipped: " + current);
        }
      }
    }

    async copyTree(source, destination, evidence, result, resources) {
      if (Zotero.File.pathToFile(source).contains(Zotero.File.pathToFile(destination))) {
        throw new Error("Cannot export a snapshot into its source directory");
      }
      await IOUtils.makeDirectory(destination);
      for (const path of await IOUtils.getChildren(source)) {
        let target;
        try {
          target = path === evidence.sourcePath ? evidence.destination : PathUtils.join(destination, filename(PathUtils.filename(path)));
          await this.assertNoSymlinks(path);
          const info = await IOUtils.stat(path);
          if (info.type === "directory") {
            await this.copyTree(path, target, evidence, result, resources);
          }
          else if (info.type === "regular") {
            await this.copyExportFile(path, target);
            resources.push({ sourcePath: path, destination: target });
          }
          else throw new Error("Non-regular snapshot resource skipped");
        }
        catch (error) {
          result.errors.push({ ...evidence, resourcePath: path, destination: target, reason: message(error) });
        }
      }
    }

    async copyLinkedResources(context, root, destination, evidence, result, resources, visited, isHTML) {
      let references;
      try {
        const text = await IOUtils.readUTF8(context);
        references = isHTML ? htmlReferences(text) : cssReferences(text);
      }
      catch (error) {
        result.errors.push({ ...evidence, resourcePath: context, reason: message(error) });
        return;
      }
      for (const reference of new Set(references)) {
        let path;
        let target;
        try {
          const url = new URL(reference, PathUtils.toFileURI(context));
          if (url.protocol !== "file:") continue;
          url.hash = "";
          url.search = "";
          const service = Components.classes["@mozilla.org/network/io-service;1"]
            .getService(Components.interfaces.nsIIOService);
          path = service.newURI(url.href).QueryInterface(Components.interfaces.nsIFileURL).file.path;
          if (!Zotero.File.pathToFile(root).contains(Zotero.File.pathToFile(path))) {
            throw new Error("Snapshot resource is outside its attachment directory");
          }
          const identity = Zotero.isWin ? path.toLowerCase() : path;
          if (visited.has(identity)) continue;
          visited.add(identity);
          await this.assertNoSymlinks(path);
          if ((await IOUtils.stat(path)).type !== "regular") throw new Error("Snapshot resource is not a regular file");
          const components = PathUtils.split(path).slice(PathUtils.split(root).length).map(filename);
          target = PathUtils.join(destination, ...components);
          await IOUtils.makeDirectory(PathUtils.parent(target));
          await this.copyExportFile(path, target);
          resources.push({ sourcePath: path, destination: target });
          if (/\.(?:css|html?|xhtml)$/i.test(path)) {
            await this.copyLinkedResources(path, root, destination, evidence, result, resources, visited,
              /\.(?:html?|xhtml)$/i.test(path));
          }
        }
        catch (error) {
          result.errors.push({ ...evidence, reference, resourcePath: path, destination: target, reason: message(error) });
        }
      }
    }

    async copyExportFile(source, destination) {
      if (await IOUtils.exists(destination)) {
        await this.assertNoSymlinks(destination);
        if ((await IOUtils.stat(destination)).type === "regular" && await this.hash(source) === await this.hash(destination)) return true;
      }
      await IOUtils.copy(source, destination, { noOverwrite: true });
      return false;
    }

    async export(parents, targetDir) {
      await this.assertNoSymlinks(targetDir);
      await IOUtils.makeDirectory(targetDir);
      const result = { directory: targetDir, parents: [], copied: [], missing: [], errors: [] };
      const seen = new Set();
      for (const parent of parents) {
        const parentKey = parent.key;
        const parentLibraryID = parent.libraryID;
        const identity = (parentLibraryID ?? 0) + ":" + (parentKey || parent.id);
        if (seen.has(identity)) continue;
        seen.add(identity);
        try {
          const citekey = await this.app.citationKeyFor(parent);
          const parentDir = PathUtils.join(targetDir, directoryName(citekey));
          await this.assertNoSymlinks(parentDir);
          await IOUtils.makeDirectory(parentDir);
          result.parents.push({ parentKey, parentLibraryID, citekey, directory: parentDir });
          const attachments = parent.getAttachments().map(itemID => {
            try {
              const item = Zotero.Items.get(itemID);
              if (!item) throw new Error("Attachment item was not found");
              let metadata;
              let metadataError;
              try { metadata = this.app.metadata(item); }
              catch (error) { metadataError = message(error); }
              return { itemID, item, metadata, metadataError };
            }
            catch (error) { return { itemID, error }; }
          }).sort((a, b) => Number(a.metadata?.current === false) - Number(b.metadata?.current === false));
          const usedNames = new Set();
          for (const attachment of attachments) {
            const { itemID, item, metadata, metadataError } = attachment;
            const evidence = { parentKey, parentLibraryID, itemID, metadata: metadata || null };
            try {
              if (attachment.error) throw attachment.error;
              if (this.app.isExcluded(item)) continue;
              evidence.itemKey = item.key;
              evidence.filename = item.attachmentFilename || "";
              evidence.sourcePath = item.getFilePath();
              if (metadataError) evidence.metadataError = metadataError;
              const source = await item.getFilePathAsync();
              if (!source) {
                result.missing.push({ ...evidence, reason: "No local attachment file" });
                continue;
              }
              evidence.sourcePath = source;
              await this.assertNoSymlinks(source);
              const name = filename(PathUtils.filename(source));
              evidence.filename = name;
              if ((await IOUtils.stat(source)).type !== "regular") throw new Error("Attachment is not a regular file");
              const isHTML = item.attachmentContentType?.split(";", 1)[0] === "text/html";
              let exportName = name, ordinal = 1;
              const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : "";
              // Each snapshot keeps its own relative resources; identical HTML can use different images.
              const exportDir = isHTML ? PathUtils.join(parentDir, directoryName(stem + "-" + item.key)) : parentDir;
              await this.assertNoSymlinks(exportDir);
              await IOUtils.makeDirectory(exportDir);
              while (!isHTML) {
                const candidate = PathUtils.join(exportDir, exportName);
                if (!usedNames.has(exportName.normalize("NFC").toLowerCase())) {
                  if (!await IOUtils.exists(candidate)) break;
                  await this.assertNoSymlinks(candidate);
                  if ((await IOUtils.stat(candidate)).type === "regular" && await this.hash(source) === await this.hash(candidate)) break;
                }
                exportName = stem + "-" + (++ordinal) + extension;
              }
              if (!isHTML) usedNames.add(exportName.normalize("NFC").toLowerCase());
              evidence.destination = PathUtils.join(exportDir, exportName);
              if (isHTML) {
                const resources = [];
                const errorCount = result.errors.length;
                if (item.isStoredFileAttachment()) {
                  await this.copyTree(PathUtils.parent(source), exportDir, evidence, result, resources);
                }
                else {
                  evidence.reused = await this.copyExportFile(source, evidence.destination);
                  await this.copyLinkedResources(source, PathUtils.parent(source), exportDir, evidence,
                    result, resources, new Set([Zotero.isWin ? source.toLowerCase() : source]), true);
                }
                if (await IOUtils.exists(evidence.destination)) {
                  result.copied.push({ ...evidence, resources, partial: result.errors.length !== errorCount });
                }
                else if (result.errors.length === errorCount) throw new Error("Snapshot main file was not copied");
              }
              else {
                evidence.reused = await this.copyExportFile(source, evidence.destination);
                result.copied.push({ ...evidence });
              }
            }
            catch (error) {
              result.errors.push({ ...evidence, reason: message(error) });
            }
          }
        }
        catch (error) {
          result.errors.push({ parentKey, parentLibraryID, reason: message(error) });
        }
      }
      if (result.parents.length === 1) result.directory = result.parents[0].directory;
      return result;
    }
  }

  globalThis.SupplFiles = SupplFiles;
  if (typeof module !== "undefined" && module.exports) module.exports = SupplFiles;
})();
