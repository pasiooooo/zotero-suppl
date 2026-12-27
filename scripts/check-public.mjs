// From a repository root: node scripts/check-public.mjs [--staged]
// Default: check the entire index. With --staged, check only added or changed
// entries. Read the staged bytes even when the worktree differs. No network.
import { execFileSync } from "node:child_process";

function git(args, input) {
  return execFileSync("git", args, {
    input,
    maxBuffer: 96 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

const localPath =
  /(?:^|\/)(?:\.env(?!(?:\.\w+)?\.example$)(?:\.[^/]*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.ssh|\.aws|\.codex|\.agents?|\.worktrees|\.work|\.native-tests|\.codex-tmp|\.venv|\.vscode|\.idea|AGENTS\.md|zotero-cmd\.json|logins\.json|cookies\.txt|key4\.db|id_(?:rsa|ed25519)|credentials?\.json|secrets?\.(?:json|ya?ml)|tmp|logs?|profiles?|private|reports|node_modules)(?:\/|$)/i;
const outputPath =
  /^(?:builds?|dist|outputs?|coverage|test-results|playwright-report)\/|(?:^|\/)(?:model-comparison|(?:local|private)-samples|drafts?)\/|^docs\/(?:.*_VALIDATION(?:_zh)?\.(?:md|json)|.*\.(?:log|jsonl?|har))$|^tests?\/native\/(?:papers|paper-checks)\.json$|(?:^|\/)paper-checks\.json$|\.(?:pdf|xpi|zip|tar|tgz|gz|7z|har|log|sqlite\d*(?:[-.].*)?|db|pfx|p12|pem|key|kdbx|bib|ris|docx?|xlsx?|bak|dmp|jks|kdb|p7b|ovpn|rdp)$/i;
const runtimeAsset = /^docs\/demo\/[^/]+\.(?:png|gif)$/;
const checks = [
  ["private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    "access token",
    /\b(?:gh[pousr]_[a-z\d]{30,}|github_pat_[a-z\d_]{32,}|sk-(?:proj-)?[a-z\d_-]{24,}|AKIA[A-Z\d]{16}|xox[baprs]-[a-z\d-]{20,})\b/i,
  ],
  [
    "credential in environment file",
    /^\s*(?:export\s+)?(?:[A-Z][A-Z0-9_]*_)?(?:API_?KEY|TOKEN|PASSWORD|CLIENT_SECRET)\s*=\s*[a-z\d._~+/-]{16,}=*\s*$/i,
  ],
  ["credential in URL", /https?:\/\/[^/\s:@]+:[^/\s@]+@[\w.-]+/i],
  [
    "literal credential",
    /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|authorization|secret[_-]?key)["']?\s*[:=]\s*["'](?:bearer\s+)?[a-z\d._~+/-]{20,}={0,2}["']/i,
  ],
  [
    "personal path",
    /(?:(?<![\w-])[a-z]:[\\/]+(?![\\/]|program files(?: \(x86\))?[\\/])|(?<![\w.])\/(?:Users|home|Volumes)\/)[^/\\$\s"'<>]+[\\/]/i,
  ],
  [
    "personal email",
    /\b[\w.+-]+@(?:gmail|qq|163|126|outlook|hotmail|icloud|foxmail|protonmail)\.[a-z]{2,}\b/i,
  ],
  [
    "Zotero item link",
    /zotero:\/\/(?:select|open-pdf)\/(?:library|groups\/\d+)\/items\/[A-Z\d]{8}\b/,
  ],
  [
    "local validation data",
    /"(?:storePath|profilePath|deviceName|computerName|pdfSHA256|captionSHA256|pngSHA256)"\s*:\s*"(?:[a-z]:[\\/]|\/(?:Users|home)\/|[a-f\d]{64})/i,
  ],
];

// Only the reviewed synthetic PDF bytes may appear under these names.
const fixtures = new Map([
  ["test/fixtures/Identify_article.pdf", "031a1ea6af5a682d3bdde3ef6925db0b11a4d743"],
  ["test/fixtures/Identify_report.pdf", "674547a5bbc3122ef3bbeb5d23512ad1685f6c64"],
  ["test/fixtures/Identify_support.pdf", "8600a855fa742619f13b528752039a7cddc304a4"],
  ["test/fixtures/NoOutline_main.pdf", "9af2c6168fd6686973a3e089f56970bad003ebda"],
  ["test/fixtures/NoOutline_supplement.pdf", "80a0f38ad3022f14b161f9867dc440839e7549bd"],
  ["test/fixtures/Outline_deep.pdf", "4c2aa461201d2ef4cfaac7a2584201530091bea9"],
  ["test/fixtures/Outline_main.pdf", "9ce5c0c31c1af46d277fcb17aa62750fa8f83f58"],
  ["test/fixtures/Outline_supplement.pdf", "d3c81c5ae0f53de44a385adbe9a36046445346e1"],
  ["test/fixtures/Paper.pdf", "faa5633fe2083bd71d9142466b23282b044827da"],
  ["test/fixtures/Paper_supplementary.pdf", "f0519c88a43bd1b80ab17124171baca9ba5ae463"],
  ["test/fixtures/Paper_supplementary_updated.pdf", "3535c9552c3a5656ba3beb19607e5820412d8e8b"],
]);

function check(path, bytes, oid) {
  if (fixtures.get(path) === oid) return null;
  if (localPath.test(path) || outputPath.test(path))
    return "private file or generated output";
  if (
    /^%PDF-|^SQLite format 3|^PK\x03\x04/.test(bytes.toString("latin1", 0, 16))
  )
    return "embedded document or archive";
  if (bytes.includes(0))
    return runtimeAsset.test(path) ? null : "unexpected binary file";
  const text = bytes.toString("utf8");
  if (
    /(?:pdf|png|caption)SHA256["']?\]?\s*(?:[:=]+|==)\s*\(?\s*["'][a-f\d]{64}["']/i.test(
      text,
    )
  )
    return "document fingerprint";
  const lines = text.split("\n");
  for (const [label, pattern] of checks) {
    const line = lines.findIndex((value) => {
      // Match only the placeholder strings used by the regression tests.
      if (label === "personal path" && /^tests?\//.test(path)) {
        value = value.replace(/\b[A-Z]:[\\/]+(?:files|storage|fixture|export)[\\/]+/g, "");
      }
      return pattern.test(value);
    });
    if (line >= 0) return label + " at line " + (line + 1);
  }
  return null;
}

function scan() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--staged")) {
    console.error("Usage: node scripts/check-public.mjs [--staged]");
    process.exitCode = 2;
    return;
  }
  if (git(["rev-parse", "--show-prefix"]).toString("utf8").trim())
    throw new Error("not repository root");
  const records = git(["ls-files", "--stage", "-z"])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  const changed = args.length
    ? new Set(
        git(["diff", "--cached", "--name-only", "--no-renames", "-z", "--"])
          .toString("utf8")
          .split("\0"),
      )
    : null;
  const entries = records
    .map((row) => {
      const tab = row.indexOf("\t");
      const [mode, oid, stage] = row.slice(0, tab).split(" ");
      if (!/^100(?:644|755)$/.test(mode) || stage !== "0")
        throw new Error("unsupported entry");
      return { oid, path: row.slice(tab + 1) };
    })
    .filter(({ path }) => !changed || changed.has(path));
  if (!entries.length) {
    console.log("No files to inspect.");
    return;
  }
  const objects = git(
    ["cat-file", "--batch"],
    entries.map(({ oid }) => oid + "\n").join(""),
  );
  let offset = 0;
  let failures = 0;
  for (const { oid, path } of entries) {
    const start = objects.indexOf(10, offset) + 1;
    const [found, type, size] = objects
      .toString("ascii", offset, start - 1)
      .split(" ");
    const end = start + Number(size);
    if (
      found !== oid ||
      type !== "blob" ||
      !Number.isSafeInteger(end) ||
      objects[end] !== 10
    )
      throw new Error("invalid object");
    const issue = check(path, objects.subarray(start, end), oid);
    offset = end + 1;
    if (issue) {
      failures++;
      // File names may themselves contain private paper titles or tokens.
      const publicPath =
        path.length <= 140 &&
        /^[.\w/-]+$/.test(path) &&
        !checks.some(([, pattern]) => pattern.test(path)) &&
        !/\.(?:pdf|docx?|xlsx?|bib|ris)$/i.test(path) &&
        !/(?:^|\/)(?:private|tmp|logs?|profiles?)\//i.test(path);
      console.error(
        (publicPath ? JSON.stringify(path) : "[name hidden]") + ": " + issue,
      );
    }
  }
  if (failures) process.exitCode = 1;
  else console.log("Checked " + entries.length + " files in the Git index.");
}

try {
  scan();
} catch {
  console.error(
    "Could not inspect the entire Git index. Run from the repository root and resolve any unmerged or unsupported entries.",
  );
  process.exitCode = 2;
}
