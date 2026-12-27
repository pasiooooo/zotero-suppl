"""Build a reproducible XPI from reviewed sources, using only the standard library."""
import hashlib
import json
import os
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ADDON = ROOT / "addon"
DOCS = ("LICENSE", "README.md", "CHANGELOG.md")
FILES = {
    "bootstrap.js", "manifest.json",
    "_locales/en/messages.json", "_locales/zh_CN/messages.json",
} | {"content/" + name for name in (
    "app.js", "collection-tree.css", "collection-tree.js", "files.js", "icon.svg", "l10n.js", "library.js", "library.xhtml",
    "menu-export.svg", "menu-library.svg", "menu-manage.svg",
    "model.js", "outline.css", "outline-titles.js", "outline.js", "pdf-sequence.js", "prefs.js",
    "prefs.xhtml", "reader.js", "role-icons.svg", "sdt-sequence.js",
    "ui.css", "ui.js",
)}

actual = {p.relative_to(ADDON).as_posix() for p in ADDON.rglob("*") if p.is_file() or p.is_symlink()}
if actual != FILES:
    raise SystemExit(f"Unexpected or missing add-on files: {sorted(actual ^ FILES)}")
sources = {name: ADDON / name for name in sorted(FILES)}
sources.update({name: ROOT / name for name in DOCS})
for name, source in sources.items():
    if source.resolve() != source or source.is_symlink():
        raise SystemExit(f"Linked package input: {name}")
    if source.suffix in {".xhtml", ".svg"}:
        ET.parse(source)

manifest = json.loads(sources["manifest.json"].read_bytes())
package = json.loads((ROOT / "package.json").read_bytes())
version = manifest["version"]
if version != package["version"] or not re.fullmatch(r"\d+\.\d+\.\d+", version):
    raise SystemExit("Invalid or inconsistent version")
if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ.get("GITHUB_REF_NAME") != "v" + version:
    raise SystemExit("Release tag does not match version")

changelog = sources["CHANGELOG.md"].read_text(encoding="utf-8")
# A published XPI includes its original documents byte for byte. Later edits
# still feed the release page. New versions use the current files by default.
archive_docs = ROOT / "packaging" / f"v{version}"
if archive_docs.is_dir():
    for name in ("README.md", "CHANGELOG.md"):
        archived = archive_docs / (name + ".in")
        if not archived.is_file() or archived.resolve() != archived or archived.is_symlink():
            raise SystemExit(f"Missing or linked package input: {name}")
        sources[name] = archived

match = re.search(r"^## \[" + re.escape(version) + r"\][^\n]*\n(.*?)(?=^## |\Z)", changelog, re.M | re.S)
if not match or not match.group(1).strip():
    raise SystemExit("Missing release notes in CHANGELOG.md")

output = ROOT / "dist"
output.mkdir(exist_ok=True)
xpi = output / f"zotero-suppl-{version}.xpi"
# Store bytes verbatim so zlib versions cannot affect the hash in update.json.
with zipfile.ZipFile(xpi, "w", compression=zipfile.ZIP_STORED) as archive:
    for name, source in sources.items():
        info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        archive.writestr(info, source.read_bytes())
with zipfile.ZipFile(xpi) as archive:
    if archive.testzip() is not None or archive.namelist() != list(sources):
        raise SystemExit("Invalid XPI contents")
    for info in archive.infolist():
        if info.create_system != 3 or archive.read(info) != sources[info.filename].read_bytes():
            raise SystemExit(f"XPI verification failed for {info.filename}")
digest = hashlib.sha256(xpi.read_bytes()).hexdigest()
(output / "SHA256SUMS").write_text(f"{digest}  {xpi.name}\n", encoding="utf-8", newline="\n")
(output / "release-notes.md").write_text(match.group(1).strip() + "\n", encoding="utf-8", newline="\n")
print(f"Built {xpi} ({xpi.stat().st_size:,} bytes), SHA-256 {digest}")
