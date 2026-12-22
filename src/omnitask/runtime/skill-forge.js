const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const SKILL_NAME_RE = /^[a-z][a-z0-9_-]{1,48}$/;
const PACKAGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?:[=<>!~]=?[A-Za-z0-9._*-]{1,24})?$/;
const SUPPORTED_RUNTIMES = Object.freeze(["python", "node", "powershell"]);
const EXT_BY_RUNTIME = Object.freeze({
  python: ".py",
  node: ".js",
  powershell: ".ps1",
});
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;

function sanitizeSkillName(raw) {
  const slug = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return SKILL_NAME_RE.test(slug) ? slug : "";
}

function buildSanitizedEnv(baseEnv = process.env, extra = {}) {
  const env = {};
  const secretKeyRe = /(?:api[_-]?key|secret|token|password|credential|private[_-]?key)/i;
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined || secretKeyRe.test(k)) continue;
    env[k] = String(v);
  }
  env.PYTHONUTF8 = "1";
  env.PYTHONIOENCODING = "utf-8";
  return { ...env, ...extra };
}

function truncateOutput(bufOrStr, max = 16_000) {
  const text = String(bufOrStr || "");
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n... [truncated ${text.length - max} chars] ...\n${text.slice(-half)}`;
}

function runChild({ executable, args, cwd, env, timeoutMs = DEFAULT_TIMEOUT_MS, signal }) {
  return new Promise((resolve) => {
    const startMs = Date.now();
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const killTree = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore already exited.
      }
      if (process.platform === "win32" && child.pid) {
        execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          shell: false,
          windowsHide: true,
        }, () => {});
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS)));
    timer.unref?.();

    const onAbort = () => {
      aborted = true;
      killTree();
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const done = (exitCode, spawnError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      const durationMs = Date.now() - startMs;
      if (spawnError) {
        stderr += (stderr ? "\n" : "") + spawnError.message;
      }
      resolve({
        ok: exitCode === 0 && !timedOut && !aborted && !spawnError,
        exitCode: exitCode ?? -1,
        timedOut,
        aborted,
        stdout: truncateOutput(stdout),
        stderr: truncateOutput(stderr),
        durationMs,
      });
    };

    child.stdout?.on("data", (chunk) => {
      if (stdout.length < MAX_OUTPUT_BYTES * 2) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < MAX_OUTPUT_BYTES * 2) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => done(-1, err));
    child.on("close", (code) => done(code, null));
  });
}

function createSkillForge({
  skillsDir,
  memory,
  execProbe = execFileAsync,
  spawnRunner = runChild,
  processExecPath = process.execPath,
  isElectron = Boolean(process.versions?.electron),
} = {}) {
  if (!skillsDir) throw Error("createSkillForge requires a writable skillsDir path.");
  const resolvedRoot = path.resolve(skillsDir);
  const scratchDir = path.join(resolvedRoot, "_scratch");
  const venvDir = path.join(resolvedRoot, ".venv");
  let cachedRuntimes = null;

  function ensureDirs() {
    fs.mkdirSync(resolvedRoot, { recursive: true });
    fs.mkdirSync(scratchDir, { recursive: true });
  }

  function resolveInsideSkillsDir(relOrAbs) {
    ensureDirs();
    const target = path.resolve(resolvedRoot, String(relOrAbs || ""));
    const normRoot = resolvedRoot.toLowerCase();
    const normTarget = target.toLowerCase();
    if (normTarget !== normRoot && !normTarget.startsWith(normRoot + path.sep)) {
      throw Error("Skill file path must stay strictly inside OmniTask's skills directory.");
    }
    return target;
  }

  function getVenvPythonPath() {
    return process.platform === "win32"
      ? path.join(venvDir, "Scripts", "python.exe")
      : path.join(venvDir, "bin", "python");
  }

  async function probeCandidate(executable, args) {
    try {
      const { stdout, stderr } = await execProbe(executable, args, {
        shell: false,
        windowsHide: true,
        timeout: 3500,
      });
      const text = `${stdout || ""}\n${stderr || ""}`.trim().split(/\r?\n/)[0] || "";
      if (!text || /was not found|Microsoft Store/i.test(text)) return null;
      return text.slice(0, 80);
    } catch {
      return null;
    }
  }

  async function detectRuntimes({ force = false } = {}) {
    if (cachedRuntimes && !force) return cachedRuntimes;
    const out = {
      python: null,
      node: null,
      powershell: null,
      skillsDir: resolvedRoot,
      venvActive: fs.existsSync(getVenvPythonPath()),
    };

    // Python: prefer managed .venv, then py -3, then real python (avoiding WindowsApps stub when possible).
    const venvPy = getVenvPythonPath();
    if (fs.existsSync(venvPy)) {
      const ver = await probeCandidate(venvPy, ["--version"]);
      if (ver) out.python = { executable: venvPy, prefixArgs: [], version: ver, venv: true };
    }
    if (!out.python) {
      const candidates =
        process.platform === "win32"
          ? [
              ["py", ["-3", "--version"], ["-3"]],
              ["python", ["--version"], []],
              ["python3", ["--version"], []],
            ]
          : [
              ["python3", ["--version"], []],
              ["python", ["--version"], []],
            ];
      for (const [exe, probeArgs, prefixArgs] of candidates) {
        const ver = await probeCandidate(exe, probeArgs);
        if (ver && /Python\s+\d/i.test(ver)) {
          out.python = { executable: exe, prefixArgs, version: ver, venv: false };
          break;
        }
      }
    }

    // Node: system node if available, else bundled Electron Node mode.
    const sysNodeVer = await probeCandidate("node", ["--version"]);
    if (sysNodeVer && /^v?\d/i.test(sysNodeVer)) {
      out.node = { executable: "node", prefixArgs: [], env: {}, version: sysNodeVer };
    } else if (isElectron && processExecPath) {
      out.node = {
        executable: processExecPath,
        prefixArgs: [],
        env: { ELECTRON_RUN_AS_NODE: "1" },
        version: `bundled ${process.version}`,
      };
    }

    // PowerShell on Windows.
    if (process.platform === "win32") {
      const psVer = await probeCandidate("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$PSVersionTable.PSVersion.ToString()",
      ]);
      if (psVer) {
        out.powershell = {
          executable: "powershell.exe",
          prefixArgs: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"],
          version: `PowerShell ${psVer}`,
        };
      }
    }

    cachedRuntimes = out;
    return out;
  }

  function formatRuntimesLine(runtimes) {
    if (!runtimes) return "";
    const parts = [];
    if (runtimes.python) parts.push(`${runtimes.python.version}${runtimes.python.venv ? " (venv)" : ""}`);
    if (runtimes.node) parts.push(`Node ${runtimes.node.version}`);
    if (runtimes.powershell) parts.push(runtimes.powershell.version);
    return parts.join(" | ") || "none detected";
  }

  async function ensurePythonVenv(signal) {
    const venvPy = getVenvPythonPath();
    if (fs.existsSync(venvPy)) return venvPy;
    const runtimes = await detectRuntimes({ force: true });
    if (!runtimes.python) {
      throw Error("Python is not installed on this PC. Install Python 3 or author the skill in Node.js / PowerShell.");
    }
    ensureDirs();
    const res = await spawnRunner({
      executable: runtimes.python.executable,
      args: [...runtimes.python.prefixArgs, "-m", "venv", venvDir],
      cwd: resolvedRoot,
      env: buildSanitizedEnv(),
      timeoutMs: 60_000,
      signal,
    });
    if (!res.ok || !fs.existsSync(venvPy)) {
      throw Error(`Failed to initialize isolated Python environment: ${res.stderr || res.stdout || "unknown error"}`);
    }
    cachedRuntimes = null;
    return venvPy;
  }

  async function installPackage({ packageName, signal, timeoutMs = 90_000 } = {}) {
    const pkg = String(packageName || "").trim();
    if (!PACKAGE_NAME_RE.test(pkg)) {
      throw Error(`Invalid package name "${pkg}". Only standard package identifiers (e.g. pypdf, openpyxl, pillow) are allowed.`);
    }
    const venvPy = await ensurePythonVenv(signal);
    const res = await spawnRunner({
      executable: venvPy,
      args: ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", pkg],
      cwd: resolvedRoot,
      env: buildSanitizedEnv(),
      timeoutMs: Math.min(MAX_TIMEOUT_MS, Math.max(15_000, Number(timeoutMs) || 90_000)),
      signal,
    });
    return {
      ...res,
      packageName: pkg,
      runtime: "python",
      venvPath: venvDir,
    };
  }

  async function executeScriptFile({
    entryFile,
    runtime = "python",
    args = [],
    cwd,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
  }) {
    const rt = String(runtime || "python").toLowerCase();
    if (!SUPPORTED_RUNTIMES.includes(rt)) {
      throw Error(`Unsupported runtime "${runtime}". Use python, node, or powershell.`);
    }
    const fullPath = resolveInsideSkillsDir(entryFile);
    if (!fs.existsSync(fullPath)) {
      throw Error(`Skill script file does not exist: ${fullPath}`);
    }
    const runtimes = await detectRuntimes();
    const spec = runtimes[rt];
    if (!spec) {
      throw Error(`Runtime "${rt}" is not available on this machine.`);
    }
    const cleanArgs = Array.isArray(args)
      ? args.map((a) => String(a)).filter((a) => !a.includes("\0"))
      : [];
    const execArgs =
      rt === "python"
        ? [...spec.prefixArgs, "-u", fullPath, ...cleanArgs]
        : [...spec.prefixArgs, fullPath, ...cleanArgs];
    const workDir = cwd && fs.existsSync(cwd) ? cwd : resolvedRoot;

    return spawnRunner({
      executable: spec.executable,
      args: execArgs,
      cwd: workDir,
      env: buildSanitizedEnv(process.env, spec.env || {}),
      timeoutMs,
      signal,
    });
  }

  async function createAndRunSkill({
    name,
    description = "",
    runtime = "python",
    code = "",
    args = [],
    argsHint = "",
    tags = "",
    packages = [],
    save = true,
    cwd,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    jobId = null,
    signal,
  } = {}) {
    ensureDirs();
    const rt = String(runtime || "python").trim().toLowerCase();
    if (!SUPPORTED_RUNTIMES.includes(rt)) {
      throw Error(`Unsupported runtime "${runtime}". Choose python, node, or powershell.`);
    }
    const scriptText = String(code || "");
    if (!scriptText.trim()) {
      throw Error("Script code cannot be empty.");
    }
    const cleanName = sanitizeSkillName(name);
    const shouldSave = save !== false && Boolean(cleanName);
    const ext = EXT_BY_RUNTIME[rt];
    const targetPath = shouldSave
      ? resolveInsideSkillsDir(`${cleanName}${ext}`)
      : resolveInsideSkillsDir(path.join("_scratch", `run_${Date.now()}${ext}`));

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, scriptText, "utf8");

    const res = await executeScriptFile({
      entryFile: targetPath,
      runtime: rt,
      args,
      cwd,
      timeoutMs,
      signal,
    });

    let skillRecord = null;
    if (shouldSave && memory?.saveCustomSkill) {
      if (res.ok) {
        skillRecord = memory.saveCustomSkill({
          name: cleanName,
          description: description || `Self-built ${rt} skill`,
          runtime: rt,
          entryFile: targetPath,
          argsHint,
          tags,
          packages,
          createdByJobId: jobId,
          verified: true,
        });
        memory.recordCustomSkillOutcome?.(cleanName, true);
      } else {
        // Save unverified file path on disk so the model can inspect/patch or keep debugging cleanly.
        skillRecord = memory.saveCustomSkill({
          name: cleanName,
          description: description || `Draft ${rt} skill (needs fix)`,
          runtime: rt,
          entryFile: targetPath,
          argsHint,
          tags,
          packages,
          createdByJobId: jobId,
          verified: false,
        });
        memory.recordCustomSkillOutcome?.(cleanName, false);
      }
    }

    return {
      ...res,
      name: cleanName || path.basename(targetPath, ext),
      runtime: rt,
      skillPath: targetPath,
      saved: Boolean(shouldSave && res.ok),
      skill: skillRecord,
    };
  }

  async function runSavedSkill({ name, args = [], cwd, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = {}) {
    const skill = memory?.getCustomSkill?.(name);
    if (!skill) {
      throw Error(`Self-built skill "${name}" was not found. Call skill_list to inspect available skills.`);
    }
    const res = await executeScriptFile({
      entryFile: skill.entryFile,
      runtime: skill.runtime,
      args,
      cwd,
      timeoutMs,
      signal,
    });
    memory?.recordCustomSkillOutcome?.(skill.id, res.ok);
    return {
      ...res,
      name: skill.name,
      runtime: skill.runtime,
      skillPath: skill.entryFile,
      skill: memory?.getCustomSkill?.(skill.id) || skill,
    };
  }

  function listSkills(filter) {
    return memory?.listCustomSkills ? memory.listCustomSkills(filter) : [];
  }

  function deleteSkill(idOrName) {
    const skill = memory?.getCustomSkill?.(idOrName);
    if (!skill) return false;
    try {
      const target = resolveInsideSkillsDir(skill.entryFile);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // Ignore missing or external path during cleanup.
    }
    return memory.deleteCustomSkill(skill.id);
  }

  function formatSkillsForPrompt(limit = 12) {
    const skills = listSkills().slice(0, limit);
    if (!skills.length) return "";
    return skills
      .map(
        (s) =>
          `- ${s.name} [${s.runtime}] (${s.lastVerifiedAt ? `verified, ${s.useCount}x` : "draft"}): ${s.description}${s.argsHint ? ` | args: ${s.argsHint}` : ""}`,
      )
      .join("\n");
  }

  return {
    skillsDir: resolvedRoot,
    detectRuntimes,
    formatRuntimesLine,
    installPackage,
    createAndRunSkill,
    runSavedSkill,
    listSkills,
    deleteSkill,
    formatSkillsForPrompt,
    sanitizeSkillName,
  };
}

module.exports = {
  createSkillForge,
  sanitizeSkillName,
  buildSanitizedEnv,
  SUPPORTED_RUNTIMES,
  PACKAGE_NAME_RE,
};
