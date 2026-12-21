const { lstatSync, readdirSync, readFileSync } = require("node:fs");
const { dirname, join, normalize } = require("node:path");
const asar = require("@electron/asar");

// Compare packaged archive entries against project source directories.
// Reject private files, symlinks, and unexpected drift.
function verifySources(archive, project, external = []) {
  const expected = new Set();
  for (const dir of ["app", "assets", "src/omnitask"]) {
    const full = join(project, dir);
    try {
      lstatSync(full);
    } catch {
      continue;
    }
    for (const name of readdirSync(full, { recursive: true })) {
      const rel = join(dir, name);
      const norm = rel.replaceAll("\\", "/");
      if (/(^|\/)(\.|__pycache__\/)/.test(norm)) continue;
      // UI TypeScript sources compile into app/studio/ and should not ship raw.
      if (/^src\/omnitask\/ui\//.test(norm)) continue;
      if (norm.endsWith(".d.ts")) continue;
      const info = lstatSync(join(project, rel));
      if (info.isDirectory()) continue;
      if (!info.isFile()) throw Error("Unexpected source link: " + norm);
      expected.add(normalize(rel));
    }
  }

  for (const file of external) {
    const output = join(dirname(archive), file);
    if (
      !lstatSync(output).isFile() ||
      !readFileSync(output).equals(readFileSync(join(project, file)))
    ) {
      throw Error("External resource differs from source: " + file);
    }
    expected.delete(normalize(file));
  }

  const entries = asar.listPackage(archive).map((s) => s.replaceAll("\\", "/"));
  const privateName =
    /\/(?:\.env(?:\..*)?|\.npmrc|\.git|\.ssh|id_rsa|credentials\.json|preferences\.json|omnitask\.db|[^/]+\.(?:pem|key|pfx|p12|mobileprovision|keystore|jks))(?:\/|$)/i;

  for (const entry of entries) {
    if (privateName.test(entry)) {
      throw Error("Private file in package: " + entry);
    }
    if (!/^\/(app|assets|src\/omnitask)\//.test(entry)) continue;
    const rel = normalize(entry.slice(1));
    const info = asar.statFile(archive, rel, false);
    if (info.files) continue;
    if (info.link !== undefined || !expected.delete(rel)) {
      throw Error("Unexpected packaged source: " + entry);
    }
    const source = readFileSync(join(project, rel));
    if (
      source.length !== info.size ||
      !source.equals(asar.extractFile(archive, rel, false))
    ) {
      throw Error("Packaged file differs from source: " + entry);
    }
  }
  if (expected.size) {
    throw Error("Missing application file: " + expected.values().next().value);
  }
  return entries;
}

function verifyReleaseIdentity(archive, source, tag) {
  if (tag && tag !== "v" + source.version) {
    throw Error("Release tag differs from the checkout.");
  }
  const packaged = JSON.parse(
    asar.extractFile(archive, "package.json", false).toString("utf8"),
  );
  for (const key of ["name", "main", "version"]) {
    if (packaged[key] !== source[key]) {
      throw Error("Packaged manifest differs from source: " + key);
    }
  }
}

module.exports = { verifySources, verifyReleaseIdentity };
