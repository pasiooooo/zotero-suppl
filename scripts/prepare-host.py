"""Prepare an isolated Zotero profile; launch is a separate explicit host action."""
import hashlib
import json
from pathlib import Path
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / ".work/host"
PROFILE = WORK / "profile"
DATA = WORK / "data"
FIXTURES = ROOT / "test/fixtures"
if WORK.resolve() != WORK or WORK.exists():
    raise SystemExit("Use a fresh checkout without .work/host for each isolated test.")
for folder in (WORK, PROFILE / "extensions", DATA, WORK / "linked"):
    folder.mkdir(parents=True, exist_ok=True)
manifest = json.loads((ROOT / "addon/manifest.json").read_text(encoding="utf-8"))
addon_id = manifest["applications"]["zotero"]["id"]
production = ROOT / "dist" / f"zotero-suppl-{manifest['version']}.xpi"
assert production.is_file(), "Build production XPI first"
shutil.copy2(production, PROFILE / "extensions" / (addon_id + ".xpi"))

runner_id = "host-test-" + addon_id
assert "@" in runner_id and "{{" not in runner_id, "Invalid native test addon ID"
runner_manifest = {"manifest_version": 2, "name": "Suppl isolated host acceptance", "version": "0.0.1",
                   "applications": {"zotero": {"id": runner_id, "update_url": manifest["applications"]["zotero"]["update_url"],
                                               "strict_min_version": manifest["applications"]["zotero"]["strict_min_version"],
                                               "strict_max_version": manifest["applications"]["zotero"]["strict_max_version"]}}}
configuration = {"root": str(ROOT), "profile": str(PROFILE), "data": str(DATA), "fixtures": str(FIXTURES), "artifacts": str(WORK)}
probes = sorted((ROOT / "test/host").glob("*-probe.js"))
configuration["version"] = manifest["version"]
configuration["probes"] = {hashlib.sha256(file.read_bytes()).hexdigest(): file.name for file in probes}
with zipfile.ZipFile(PROFILE / "extensions" / (runner_id + ".xpi"), "w", zipfile.ZIP_DEFLATED) as archive:
    archive.writestr("manifest.json", json.dumps(runner_manifest))
    archive.writestr("config.json", json.dumps(configuration))
    for file in probes:
        archive.write(file, "probes/" + file.name)
    for name in ("bootstrap.js", "run.js"):
        archive.write(ROOT / "test/host" / name, name)

preferences = {"extensions.zotero.dataDir": str(DATA), "extensions.zotero.useDataDir": True,
               "extensions.zotero.firstRun2": False, "extensions.zotero.httpServer.enabled": False,
               "extensions.zotero.server.enabled": False,
               "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
               "extensions.sideloadScopes": 15, "marionette.enabled": False,
               "extensions.startupScanScopes": 15, "extensions.logging.enabled": True,
               "extensions.update.enabled": False,
               # Keep the isolated GUI refreshing when a second test window covers it.
               "widget.windows.window_occlusion_tracking.enabled": False,
               # A fresh profile must not install templates into the user's office apps.
               "extensions.zoteroWinWordIntegration.skipInstallation": True,
               "extensions.zoteroMacWordIntegration.skipInstallation": True,
               "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
               "extensions.zotero.sync.autoSync": False,
               "extensions.zotero.autoRenameFiles": False,
               "extensions.zotero.zoteroattanger.autoMove": False,
               "extensions.zotero.zoteroattanger.autoRenameOnModify": False,
               "extensions.zotero.debug.log": True, "extensions.zotero.debug.level": 4,
               "app.update.auto": False, "app.update.enabled": False, "browser.shell.checkDefaultBrowser": False}
(PROFILE / "user.js").write_text("\n".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});" for k, v in preferences.items()) + "\n", encoding="utf-8")
(WORK / "config.json").write_text(json.dumps(configuration, indent=2) + "\n", encoding="utf-8")
assert DATA.resolve().is_relative_to(ROOT.resolve()) and PROFILE.resolve().is_relative_to(ROOT.resolve())
print(json.dumps({"profile": str(PROFILE), "data": str(DATA), "productionID": addon_id, "runnerID": runner_id}))
