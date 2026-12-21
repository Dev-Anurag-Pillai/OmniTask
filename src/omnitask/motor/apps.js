const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { windowsApps, openWindowsApp } = require("../../../app/windows-apps");
const { programs } = require("../../../app/commands");

const SAFE_URI_SCHEMES =
  /^(?:ms-settings|mailto|ms-clock|ms-calculator|microsoft\.windows\.camera|ms-photos|ms-windows-store|windowsdefender|ms-screenclip):[a-z0-9._/?=&%-]*$/i;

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
  const SetForegroundWindow = user32.func("bool SetForegroundWindow(void *hwnd)");
  const ShowWindow = user32.func("bool ShowWindow(void *hwnd, int nCmdShow)");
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
      match =
        windows.find((w) => w.id === target || w.handle === target) ||
        windows.find((w) => w.title.toLowerCase().includes(target.toLowerCase())) ||
        windows.find((w) => (w.processName || "").toLowerCase().includes(target.toLowerCase()));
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
    if (!match) return false;
    const ptr = win32.ffi.decode(BigInt(match.handle), "void *");
    if (match.isMinimized) win32.ShowWindow(ptr, 9 /* SW_RESTORE */);
    return !!win32.SetForegroundWindow(ptr);
  }

  async function launchUri(uri) {
    if (!SAFE_URI_SCHEMES.test(uri)) {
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

    // 1. Allowlisted OS URI schemes (e.g. ms-settings:, ms-clock:, mailto:)
    if (SAFE_URI_SCHEMES.test(cleanTarget)) {
      return launchUri(cleanTarget);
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
      const name = await knownLauncher(lower);
      return { launched: true, name: name || lower };
    }

    // 4. Direct executable path or Windows System32 binary (never via shell)
    const exePath = resolveWindowsExecutable(cleanTarget);
    if (!exePath) {
      throw Error(`Application not found: ${path.basename(cleanTarget)}`);
    }
    return launchExecutable(exePath, safeArgs);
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

  return { listWindows, getActiveWindow, focusWindow, launchApp };
}

module.exports = { createAppsAdapter, listWindowsWin32 };
