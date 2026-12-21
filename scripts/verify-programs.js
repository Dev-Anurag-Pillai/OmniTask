const { createHash } = require("node:crypto");
const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { files, model, modelDigest } = require("../app/whisper");

const llamaProgram = (platform) =>
  platform === "win32" ? "llama-server.exe" : "llama-server";

// Optional native servers are validated whenever present in the packaged output.
// When C++ build tools are absent at build time, OmniTask ships cleanly without
// them and falls back to external loopback servers and built-in dictation.
function verifyPrograms(root, platform, digest = modelDigest, { required = false } = {}) {
  const folders = {
    whisper: files(platform),
    llama: [llamaProgram(platform), "LICENSE"],
  };
  const status = {};
  for (const [name, expected] of Object.entries(folders)) {
    const dir = join(root, name);
    if (!existsSync(dir)) {
      if (required) {
        throw Error(`Missing optional server folder: ${name}`);
      }
      status[name] = "omitted";
      continue;
    }
    const found = readdirSync(dir);
    const missing = expected.find((file) => !found.includes(file));
    if (missing) {
      throw Error(`Incomplete ${name} component: missing ${missing}.`);
    }
    const extra = found.find((file) => !expected.includes(file));
    if (extra) {
      throw Error(`Unexpected file in ${name}: ${extra}`);
    }
    if (name === "whisper") {
      const data = readFileSync(join(dir, model));
      if (createHash("sha256").update(data).digest("hex") !== digest) {
        throw Error("Packaged speech model checksum mismatch.");
      }
    }
    status[name] = "verified";
  }
  return status;
}

module.exports = { verifyPrograms };
