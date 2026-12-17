(function (root) {
  "use strict";
  const svgNS = "http://www.w3.org/2000/svg";
  function icon(doc, name, label, uri = "chrome://zotero-suppl/content/role-icons.svg") {
    const node = doc.createElementNS(svgNS, "svg");
    node.setAttribute("class", "suppl-icon");
    node.setAttribute("viewBox", "0 0 24 24");
    node.setAttribute("width", "18"); node.setAttribute("height", "18");
    node.setAttribute("fill", "none"); node.setAttribute("stroke", "currentColor");
    node.setAttribute("stroke-width", "1.7");
    node.setAttribute("stroke-linecap", "round"); node.setAttribute("stroke-linejoin", "round");
    if (label) { node.setAttribute("role", "img"); node.setAttribute("aria-label", label); }
    else node.setAttribute("aria-hidden", "true");
    const use = doc.createElementNS(svgNS, "use");
    use.setAttribute("href", uri + "#" + name);
    node.append(use);
    return node;
  }
  function roleIcon(role) { return root.SupplModel.TYPES.find(type => type.role === role)?.icon || "other"; }
  root.SupplUI = { icon, roleIcon };
  if (typeof module !== "undefined") module.exports = root.SupplUI;
})(globalThis);
