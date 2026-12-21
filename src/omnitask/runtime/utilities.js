const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

// Optional per-job fast-path OS utilities. Disabled by default (allowOsUtilities=false).
// Never passes screen/model text into a shell. execFile always uses shell: false.
function createOsUtilities({ clipboard, safety, allowedRoots = [] } = {}) {
  function assertEnabled(job) {
    if (!job?.allowOsUtilities) {
      throw Error("Fast-path OS utilities are disabled for this job. Enable them in Job Details -> Playbook.");
    }
  }

  function validatePath(rawPath) {
    if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
      throw Error("Invalid filesystem path.");
    }
    const resolved = path.resolve(rawPath);
    if (allowedRoots.length > 0) {
      const ok = allowedRoots.some((root) => {
        const normRoot = path.resolve(root).toLowerCase();
        return resolved.toLowerCase() === normRoot || resolved.toLowerCase().startsWith(normRoot + path.sep);
      });
      if (!ok) throw Error("Path is outside allowed workspace directories.");
    }
    return resolved;
  }

  async function runUtility(job, action, { autonomyMode } = {}) {
    assertEnabled(job);
    const kind = action?.type;

    if (kind === "clipboard_read") {
      const text = clipboard?.readText ? clipboard.readText() : "";
      return { ok: true, result: text.slice(0, 10_000) };
    }
    if (kind === "clipboard_write") {
      if (clipboard?.writeText) clipboard.writeText(String(action.text || ""));
      return { ok: true, result: "Clipboard updated." };
    }
    if (kind === "fs_list") {
      const dir = validatePath(action.path);
      const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 500).map((e) => ({
        name: e.name,
        type: e.isDirectory() ? "dir" : "file",
        path: path.join(dir, e.name),
      }));
      return { ok: true, result: entries };
    }
    if (kind === "fs_read_text") {
      const file = validatePath(action.path);
      const data = fs.readFileSync(file, "utf8").slice(0, 40_000);
      return { ok: true, result: data };
    }
    if (kind === "fs_mkdir") {
      const dir = validatePath(action.path);
      fs.mkdirSync(dir, { recursive: true });
      return { ok: true, result: `Directory ready: ${dir}` };
    }
    if (kind === "fs_write_text") {
      const file = validatePath(action.path);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, String(action.text ?? ""), "utf8");
      return { ok: true, result: `Wrote ${String(action.text ?? "").length} char(s) to ${path.basename(file)}.` };
    }
    if (kind === "fs_append_text") {
      const file = validatePath(action.path);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, String(action.text ?? ""), "utf8");
      return { ok: true, result: `Appended to ${path.basename(file)}.` };
    }
    if (kind === "fs_move") {
      const from = validatePath(action.from || action.path);
      const rawTo = action.to;
      if (!rawTo) throw Error("fs_move requires a destination 'to' path.");
      let dest = validatePath(rawTo);
      if (fs.existsSync(dest) && fs.statSync(dest).isDirectory()) {
        dest = path.join(dest, path.basename(from));
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(from, dest);
      } catch (err) {
        if (err.code === "EXDEV") {
          fs.copyFileSync(from, dest);
          fs.unlinkSync(from);
        } else {
          throw err;
        }
      }
      return { ok: true, result: `Moved ${path.basename(from)} to ${dest}.` };
    }
    if (kind === "utility_exec") {
      const program = String(action.program || "").trim();
      const args = Array.isArray(action.args)
        ? action.args.map((a) => String(a)).filter((a) => !a.includes("\0"))
        : [];
      if (!program || /[\r\n\0]/.test(program)) {
        throw Error("Invalid executable target.");
      }
      if (autonomyMode !== "autonomous") {
        const ok = await safety?.requestConfirmation({
          kind: "utility",
          title: `Allow running utility: ${path.basename(program)}`,
          details: `${program} ${args.join(" ")}`.trim(),
          riskLevel: "high",
        });
        if (!ok) return { ok: false, result: "Utility execution denied by user." };
      }
      const { stdout, stderr } = await execFileAsync(program, args, {
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 256 * 1024,
      });
      return {
        ok: true,
        result: { stdout: stdout.slice(0, 10_000), stderr: stderr.slice(0, 4000) },
      };
    }

    throw Error(`Unsupported OS utility action: ${kind}`);
  }

  return { runUtility };
}

module.exports = { createOsUtilities };
