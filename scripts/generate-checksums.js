const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const releaseDir = path.join(root, "release");

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function main() {
  if (!fs.existsSync(releaseDir)) {
    throw Error("release/ directory does not exist.");
  }
  const files = fs
    .readdirSync(releaseDir)
    .filter((name) => name.endsWith(".exe") || name.endsWith(".zip"))
    .sort();
  if (!files.length) {
    throw Error("No installer artifacts found in release/.");
  }
  const lines = files.map((name) => {
    const digest = sha256File(path.join(releaseDir, name));
    return `${digest}  ${name}`;
  });
  const outputPath = path.join(releaseDir, "SHA256SUMS.txt");
  fs.writeFileSync(outputPath, lines.join("\n") + "\n", "utf8");
  console.log("Wrote " + outputPath);
  for (const line of lines) console.log("  " + line);
}

if (require.main === module) main();
module.exports = { sha256File, main };
