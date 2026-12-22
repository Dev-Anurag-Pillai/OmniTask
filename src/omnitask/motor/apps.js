const { spawn } = require("node:child_process");
const { existsSync, readdirSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { windowsApps, openWindowsApp } = require("../../../app/windows-apps");
const { programs } = require("../../../app/commands");

function getUserFolders() {
  const home = os.homedir();
  const oneDrive = process.env.OneDrive || path.join(home, "OneDrive");
  const pickDir = (...candidates) => candidates.find((p) => p && existsSync(p)) || candidates[0];
  return {
    home,
    desktop: pickDir(path.join(home, "Desktop"), path.join(oneDrive, "Desktop")),
    downloads: pickDir(path.join(home, "Downloads")),
    documents: pickDir(path.join(home, "Documents"), path.join(oneDrive, "Documents")),
    pictures: pickDir(path.join(home, "Pictures"), path.join(oneDrive, "Pictures")),
    videos: pickDir(path.join(home, "Videos")),
  };
}

function formatUserFoldersLine(folders = getUserFolders()) {
  return `Desktop="${folders.desktop}" | Downloads="${folders.downloads}" | Documents="${folders.documents}" | Pictures="${folders.pictures}"`;
}

const SAFE_URI_SCHEMES =
  /^(?:ms-settings|mailto|ms-clock|ms-calculator|microsoft\.windows\.camera|ms-photos|ms-windows-store|windowsdefender|ms-screenclip):[a-z0-9._/?=&%-]*$/i;
const SAFE_HTTPS_URL = /^https:\/\/[^\s"'<>\\]+$/i;

const COMMON_APP_ALIASES = Object.freeze({
  word: ["word", "microsoft word"],
  excel: ["excel", "microsoft excel"],
  powerpoint: ["powerpoint", "microsoft powerpoint"],
  outlook: ["outlook", "microsoft outlook"],
  browser: ["google chrome", "microsoft edge", "brave", "firefox", "ulaa", "opera"],
  files: ["file explorer", "explorer"],
  explorer: ["file explorer", "explorer"],
  terminal: ["windows terminal", "powershell"],
  powershell: ["windows powershell", "powershell"],
  cmd: ["command prompt", "cmd"],
  vscode: ["visual studio code", "code"],
  code: ["visual studio code", "code"],
});

let cachedShortcuts = null;
let cacheTimestamp = 0;

function scanStartMenuShortcuts({ maxDepth = 3, maxItems = 400 } = {}) {
  if (process.platform !== "win32") return [];
  if (cachedShortcuts && Date.now() - cacheTimestamp < 300_000) return cachedShortcuts;

  const roots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    process.env.APPDATA
      ? path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs")
      : "",
  ].filter(Boolean);

  const found = [];
  const seenNames = new Set();

  function walk(dir, depth) {
    if (depth > maxDepth || found.length >= maxItems || !existsSync(dir)) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxItems) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.lnk$/i.test(entry.name)) {
        const displayName = entry.name.replace(/\.lnk$/i, "").trim();
        const key = displayName.toLowerCase();
        // Skip uninstallers and help links.
        if (!displayName || /uninstall|readme|help|release notes|documentation/i.test(displayName)) continue;
        if (seenNames.has(key)) continue;
        seenNames.add(key);
        found.push({ name: displayName, key, path: full });
      }
    }
  }

  for (const r of roots) walk(r, 0);
  found.sort((a, b) => a.name.localeCompare(b.name));
  cachedShortcuts = found;
  cacheTimestamp = Date.now();
  return found;
}

function matchShortcutExactOrFuzzy(q, list) {
  if (!q || q.length < 2) return null;
  const exact = list.find((s) => s.key === q);
  if (exact) return exact;

  if (Object.hasOwn(COMMON_APP_ALIASES, q)) {
    for (const alias of COMMON_APP_ALIASES[q]) {
      const match =
        list.find((s) => s.key === alias) ||
        list.find((s) => s.key.includes(alias));
      if (match) return match;
    }
  }

  return (
    list.find((s) => s.key.startsWith(q)) ||
    list.find((s) => s.key.includes(q)) ||
    null
  );
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findInstalledShortcut(target, list = scanStartMenuShortcuts()) {
  const q = String(target || "").trim().toLowerCase();
  if (!q || q.length < 2) return null;

  // 1. Direct match on the raw target string first (preserves names like "Slack for Desktop").
  const direct = matchShortcutExactOrFuzzy(q, list);
  if (direct) return direct;

  // 2. Fallback: strip leading action verb, trailing purpose clause, and generic filler words
  //    so phrases like "Launch Ulaa browser to perform search." resolve cleanly to "Ulaa".
  const stripped = q
    .replace(/^(?:launch|open|start|run)\s+/i, "")
    .replace(/\s+(?:to|in order to|so that|for|and)\s+.*$/i, "")
    .replace(/[.,!;]+$/g, "")
    .trim();
  if (stripped && stripped !== q) {
    const afterStrip = matchShortcutExactOrFuzzy(stripped, list);
    if (afterStrip) return afterStrip;
  }

  const core = stripped
    .replace(/\b(?:the|app|application|browser|program|software|window)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (core && core !== stripped) {
    const afterCore = matchShortcutExactOrFuzzy(core, list);
    if (afterCore) return afterCore;
  }

  // 3. Whole-word match against aliases and installed shortcut keys (longest match wins).
  const hay = core || stripped || q;
  for (const [aliasKey, targets] of Object.entries(COMMON_APP_ALIASES)) {
    if (aliasKey.length < 3) continue;
    if (new RegExp(`\\b${escapeRegex(aliasKey)}\\b`, "i").test(hay)) {
      for (const alias of targets) {
        const hit =
          list.find((s) => s.key === alias) ||
          list.find((s) => s.key.includes(alias));
        if (hit) return hit;
      }
    }
  }

  let best = null;
  for (const s of list) {
    if (!s.key || s.key.length < 3) continue;
    if (new RegExp(`\\b${escapeRegex(s.key)}\\b`, "i").test(hay)) {
      if (!best || s.key.length > best.key.length) best = s;
    }
  }
  return best;
}

let win32Bindings = null;

function getWin32Bindings() {
  if (process.platform !== "win32") return null;
  if (win32Bindings) return win32Bindings;
  const ffi = require("koffi");
  const user32 = ffi.load("user32.dll");
  const kernel32 = ffi.load("kernel32.dll");

  const EnumWindowsProc = ffi.proto("bool __stdcall EnumWindowsProc(void *hwnd, intptr_t lParam)");
  const EnumWindows = user32.func("bool EnumWindows(EnumWindowsProc *cb, intptr_t lParam)");
  const IsWindowVisible = user32.func("bool IsWindowVisible(void *hwnd)");
  const IsIconic = user32.func("bool IsIconic(void *hwnd)");
  const GetWindowTextLengthW = user32.func("int GetWindowTextLengthW(void *hwnd)");
  const GetWindowTextW = user32.func("int GetWindowTextW(void *hwnd, void *buf, int maxCount)");
  const GetWindowThreadProcessId = user32.func("uint32_t GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)");
  const GetForegroundWindow = user32.func("void *GetForegroundWindow()");
  const SetForegroundWindow = user32.func("bool SetForegroundWindow(uintptr_t hwnd)");
  const ShowWindow = user32.func("bool ShowWindow(uintptr_t hwnd, int nCmdShow)");
  const GetWindowRect = user32.func("bool GetWindowRect(void *hwnd, void *rect)");
  const OpenProcess = kernel32.func("void *OpenProcess(uint32_t access, bool inherit, uint32_t pid)");
  const CloseHandle = kernel32.func("bool CloseHandle(void *handle)");
  const QueryFullProcessImageNameW = kernel32.func(
    "bool QueryFullProcessImageNameW(void *process, uint32_t flags, void *exeName, _Inout_ uint32_t *size)",
  );

  win32Bindings = {
    ffi,
    EnumWindowsProc,
    EnumWindows,
    IsWindowVisible,
    IsIconic,
    GetWindowTextLengthW,
    GetWindowTextW,
    GetWindowThreadProcessId,
    GetForegroundWindow,
    SetForegroundWindow,
    ShowWindow,
    GetWindowRect,
    OpenProcess,
    CloseHandle,
    QueryFullProcessImageNameW,
  };
  return win32Bindings;
}

function readProcessName(win32, pid) {
  let handle = null;
  try {
    handle = win32.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
    if (!handle) return "";
    const buf = Buffer.alloc(1024);
    const size = [512];
    if (!win32.QueryFullProcessImageNameW(handle, 0, buf, size)) return "";
    const fullPath = buf.toString("utf16le", 0, size[0] * 2);
    return path.basename(fullPath);
  } catch {
    return "";
  } finally {
    if (handle) win32.CloseHandle(handle);
  }
}

function listWindowsWin32() {
  const win32 = getWin32Bindings();
  if (!win32) return [];
  const activeHandle = win32.GetForegroundWindow();
  const activeAddr = activeHandle ? win32.ffi.address(activeHandle).toString() : "";
  const windows = [];

  // koffi 3.x requires ffi.pointer(Proto) when registering a callback.
  const cb = win32.ffi.register((hwnd) => {
    try {
      if (!win32.IsWindowVisible(hwnd)) return true;
      const len = win32.GetWindowTextLengthW(hwnd);
      if (len <= 0) return true;
      const titleBuf = Buffer.alloc((len + 2) * 2);
      const actual = win32.GetWindowTextW(hwnd, titleBuf, len + 1);
      if (actual <= 0) return true;
      const title = titleBuf.toString("utf16le", 0, actual * 2).trim();
      if (!title) return true;

      const pidOut = [0];
      win32.GetWindowThreadProcessId(hwnd, pidOut);
      const pid = pidOut[0] >>> 0;
      const addr = win32.ffi.address(hwnd).toString();
      const rectBuf = Buffer.alloc(16);
      let bounds;
      if (win32.GetWindowRect(hwnd, rectBuf)) {
        const left = rectBuf.readInt32LE(0);
        const top = rectBuf.readInt32LE(4);
        const right = rectBuf.readInt32LE(8);
        const bottom = rectBuf.readInt32LE(12);
        bounds = { x: left, y: top, width: right - left, height: bottom - top };
      }

      windows.push({
        id: addr,
        handle: addr,
        title,
        pid,
        processName: pid ? readProcessName(win32, pid) : "",
        bounds,
        isActive: addr === activeAddr,
        isMinimized: !!win32.IsIconic(hwnd),
      });
    } catch {
      // Ignore transient/protected windows during enumeration.
    }
    return true;
  }, win32.ffi.pointer(win32.EnumWindowsProc));

  try {
    win32.EnumWindows(cb, 0);
  } finally {
    win32.ffi.unregister(cb);
  }
  return windows;
}

function resolveWindowsExecutable(target) {
  if (!target) return null;
  if (existsSync(target)) return target;
  if (process.platform !== "win32") return null;
  // Never allow path traversal for bare system executable lookups.
  if (/[\\/]/.test(target)) return null;
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const candidates = [
    path.join(sysRoot, "System32", target),
    path.join(sysRoot, target),
  ];
  if (!/\.exe$/i.test(target)) {
    candidates.push(path.join(sysRoot, "System32", `${target}.exe`));
    candidates.push(path.join(sysRoot, `${target}.exe`));
  }
  return candidates.find((p) => existsSync(p)) || null;
}

function createAppsAdapter({
  listImpl,
  focusImpl,
  launchImpl,
  openExternal,
  knownLauncher = openWindowsApp,
} = {}) {
  async function listWindows() {
    if (listImpl) return listImpl();
    if (process.platform === "win32") return listWindowsWin32();
    return [];
  }

  async function getActiveWindow() {
    const windows = await listWindows();
    return windows.find((w) => w.isActive) || null;
  }

  async function focusWindow(target) {
    if (focusImpl) return focusImpl(target);
    if (process.platform !== "win32") return false;
    const win32 = getWin32Bindings();
    const windows = listWindowsWin32();
    let match = null;

    if (typeof target === "string") {
      const q = target.trim().toLowerCase();
      if (!q) return false;
      match =
        windows.find((w) => w.id === target || w.handle === target) ||
        windows.find((w) => w.title.toLowerCase().includes(q)) ||
        windows.find((w) => (w.processName || "").toLowerCase().includes(q));
    } else if (target && typeof target === "object") {
      if (target.handle) {
        match = windows.find((w) => w.handle === String(target.handle));
      } else if (target.pid) {
        match = windows.find((w) => w.pid === Number(target.pid));
      } else if (target.titlePattern) {
        const re = new RegExp(target.titlePattern, "i");
        match = windows.find((w) => re.test(w.title) || re.test(w.processName || ""));
      }
    }
    if (!match || !/^\d+$/.test(String(match.handle || ""))) return false;
    // Pass raw HWND as uintptr_t — never call ffi.decode(BigInt(hwnd), "void *"), which dereferences the handle and segfaults (0xC0000005).
    const hwndVal = BigInt(match.handle);
    if (match.isMinimized) win32.ShowWindow(hwndVal, 9 /* SW_RESTORE */);
    return !!win32.SetForegroundWindow(hwndVal);
  }

  async function launchUri(uri) {
    const isSafeScheme = SAFE_URI_SCHEMES.test(uri);
    let isSafeHttps = false;
    if (!isSafeScheme && SAFE_HTTPS_URL.test(uri)) {
      try {
        const parsed = new URL(uri);
        isSafeHttps = parsed.protocol === "https:" && !parsed.username && !parsed.password;
      } catch {
        isSafeHttps = false;
      }
    }
    if (!isSafeScheme && !isSafeHttps) {
      throw Error(`URI scheme is not allowlisted: ${uri}`);
    }
    if (typeof openExternal === "function") {
      await openExternal(uri);
      return { launched: true, name: uri };
    }
    if (process.platform === "win32") {
      const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
      const child = spawn(explorer, [uri], {
        detached: true,
        stdio: "ignore",
        shell: false,
      });
      await new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
      return { launched: true, name: uri };
    }
    throw Error("Unable to open system URI on this platform.");
  }

  function listInstalledApps() {
    return scanStartMenuShortcuts().map((s) => ({ name: s.name, path: s.path }));
  }

  async function launchShortcut(shortcut) {
    const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
    const child = spawn(explorer, [shortcut.path], {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    return { launched: true, name: shortcut.name };
  }

  async function launchApp(target, args = []) {
    if (typeof target !== "string" || !target.trim()) {
      throw Error("Application target must be a non-empty string.");
    }
    const cleanTarget = target.trim();
    const safeArgs = Array.isArray(args)
      ? args.filter((a) => typeof a === "string" && !/[\0\r\n]/.test(a))
      : [];

    if (launchImpl) return launchImpl(cleanTarget, safeArgs);

    const lower = cleanTarget.toLowerCase();

    // 1. Allowlisted OS URI schemes or safe HTTPS URLs (e.g. ms-settings:, https://...)
    if (SAFE_URI_SCHEMES.test(cleanTarget) || SAFE_HTTPS_URL.test(cleanTarget)) {
      return launchUri(cleanTarget);
    }

    // 1.5 Known user folders ("desktop", "downloads", "documents", "pictures", "videos", "home")
    if (process.platform === "win32" && safeArgs.length === 0) {
      const folderKey = lower.replace(/^(?:my|the|user)\s+/, "").replace(/\s+folder$/, "");
      const folders = getUserFolders();
      if (Object.hasOwn(folders, folderKey) && folders[folderKey] && existsSync(folders[folderKey])) {
        const explorer = path.join(process.env.SystemRoot || "C:\\Windows", "explorer.exe");
        return launchExecutable(explorer, [folders[folderKey]]);
      }
    }

    // 2. General OS aliases mapped from app/commands.js (settings, calculator, notes, files, etc.)
    if (process.platform === "win32" && Object.hasOwn(programs, lower) && programs[lower][1]) {
      const mapped = programs[lower][1];
      if (SAFE_URI_SCHEMES.test(mapped)) return launchUri(mapped);
      const resolved = resolveWindowsExecutable(mapped);
      if (resolved) return launchExecutable(resolved, safeArgs);
    }

    // 3. Standard installed Windows apps (chrome, edge, word, excel, vscode, whatsapp, teams)
    if (process.platform === "win32" && windowsApps.includes(lower) && safeArgs.length === 0) {
      try {
        const name = await knownLauncher(lower);
        if (name) return { launched: true, name };
      } catch {
        // Fall through to Start Menu discovery.
      }
    }

    // 4. Direct executable path or Windows System32 binary (never via shell)
    const exePath = resolveWindowsExecutable(cleanTarget);
    if (exePath) {
      return launchExecutable(exePath, safeArgs);
    }

    // 5. Dynamic Start Menu shortcut discovery (any installed browser, Office app, tool, etc.)
    if (process.platform === "win32" && safeArgs.length === 0) {
      const shortcut = findInstalledShortcut(cleanTarget);
      if (shortcut) return launchShortcut(shortcut);
    }

    throw Error(`Application not found: ${path.basename(cleanTarget)}`);
  }

  async function launchExecutable(exePath, safeArgs) {
    const child = spawn(exePath, safeArgs, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: false,
    });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    return { launched: true, name: path.basename(exePath) };
  }

  return { listWindows, getActiveWindow, focusWindow, launchApp, listInstalledApps };
}

module.exports = {
  createAppsAdapter,
  listWindowsWin32,
  findInstalledShortcut,
  scanStartMenuShortcuts,
  getUserFolders,
  formatUserFoldersLine,
};
