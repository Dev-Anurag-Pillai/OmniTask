const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");

const BANNED_TERMS = [
  "opensky",
  "skydive",
  "freefall",
  "chatgpt",
  "openai",
  "codex",
  "claude",
  "gemini",
  "monstarx",
  "monstar lab",
  "saadkamal",
  "saad kamal",
  "omarchy",
  "trustedrouter",
];

const EXCLUDED_FILES = new Set([
  "THIRD_PARTY_NOTICES.md",
  "package-lock.json",
  "scripts/check-brand-hygiene.js",
]);

const EXCLUDED_DIRS = new Set([".git", "node_modules", "release"]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".icns",
  ".bmp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".wasm",
  ".gz",
  ".zip",
  ".7z",
  ".exe",
  ".dll",
  ".node",
  ".bin",
  ".pcm",
  ".wav",
  ".mp3",
  ".mp4",
  ".blockmap",
  ".db",
]);

function collectAllFiles() {
  const files = new Set();

  // Include all git-tracked files.
  const git = spawnSync("git", ["ls-files", "-z"], { cwd: root });
  if (git.status === 0) {
    for (const entry of git.stdout.toString("utf8").split("\0")) {
      if (entry) files.add(entry.replaceAll("\\", "/"));
    }
  }

  // Also walk the entire repo filesystem so untracked/newly built files are scanned too.
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files.add(path.relative(root, full).replaceAll("\\", "/"));
      }
    }
  }
  walk(root);

  return [...files]
    .filter((rel) => {
      if (EXCLUDED_FILES.has(rel)) return false;
      if (rel.startsWith("release/") || rel.startsWith("node_modules/") || rel.startsWith(".git/")) return false;
      const ext = path.extname(rel).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) return false;
      return fs.existsSync(path.join(root, rel));
    })
    .sort();
}

function scan() {
  const files = collectAllFiles();
  const pattern = new RegExp(
    "\\b(" + BANNED_TERMS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b",
    "gi",
  );
  const violations = [];

  for (const rel of files) {
    const content = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const matches = lines[i].match(pattern);
      if (matches) {
        violations.push({
          file: rel,
          line: i + 1,
          terms: [...new Set(matches.map((m) => m.toLowerCase()))],
          excerpt: lines[i].trim().slice(0, 120),
        });
      }
    }
  }

  return { checkedFiles: files.length, violations };
}

function main() {
  const { checkedFiles, violations } = scan();
  if (violations.length) {
    console.error(`Brand hygiene check FAILED (${violations.length} finding(s) across ${checkedFiles} files):`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.terms.join(", ")}] ${v.excerpt}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Brand hygiene check PASSED across ${checkedFiles} repository files (0 violations).`);
}

if (require.main === module) main();
module.exports = { scan, BANNED_TERMS };
