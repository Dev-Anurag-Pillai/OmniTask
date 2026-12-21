const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const ROOT_DIR = path.join(__dirname, "../../..");
const DEFAULT_CAPTURE_HTML = path.join(ROOT_DIR, "app", "capture.html");
const DEFAULT_CAPTURE_PRELOAD = path.join(ROOT_DIR, "src", "omnitask", "main", "preload-capture.js");

function createLiveScreen({
  electron,
  fallbackGrab,
  diffFrames,
  captureHtmlPath = DEFAULT_CAPTURE_HTML,
  capturePreloadPath = DEFAULT_CAPTURE_PRELOAD,
  wait = delay,
} = {}) {
  let captureWin = null;
  let ipcRegistered = false;
  let handlerInstalled = false;
  let startPromise = null;
  let active = false;
  let mode = "idle";
  let nextCmdId = 1;
  const pending = new Map();
  const subscribers = new Set();
  let pushActive = false;

  let streamInitMs = 0;
  let frameCount = 0;
  let totalGrabMs = 0;
  let lastGrabMs = 0;
  let lastFrame = null;

  function canUseDxgi() {
    return Boolean(
      electron?.BrowserWindow &&
        electron?.session?.defaultSession?.setDisplayMediaRequestHandler &&
        electron?.ipcMain &&
        electron?.desktopCapturer &&
        electron?.screen,
    );
  }

  function handleResult(event, payload) {
    if (!captureWin || captureWin.isDestroyed() || event?.sender !== captureWin.webContents) return;
    const entry = pending.get(payload?.id);
    if (!entry) return;
    pending.delete(payload.id);
    clearTimeout(entry.timer);
    if (payload.ok) entry.resolve(payload.data);
    else entry.reject(Error(payload.error || "Live capture command failed."));
  }

  function handleEvent(event, payload) {
    if (!captureWin || captureWin.isDestroyed() || event?.sender !== captureWin.webContents) return;
    if (payload?.type === "ended") {
      active = false;
      pushActive = false;
      if (mode === "dxgi-stream") mode = "idle";
      return;
    }
    if (payload?.type === "frame" && payload.image) {
      frameCount++;
      lastGrabMs = Number(payload.grabMs) || 0;
      totalGrabMs += lastGrabMs;
      lastFrame = {
        image: payload.image,
        width: payload.width,
        height: payload.height,
        videoWidth: payload.videoWidth,
        videoHeight: payload.videoHeight,
        changeRatio: payload.changeRatio,
        grabMs: lastGrabMs,
        mode: "dxgi-stream",
        timestamp: payload.timestamp || Date.now(),
      };
      for (const listener of subscribers) {
        try {
          listener(lastFrame);
        } catch {
          // Isolate slow or throwing frame listeners.
        }
      }
    }
  }

  function rejectAllPending(reason) {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(Error(reason));
    }
    pending.clear();
  }

  function sendCommand(cmd, args = {}, timeoutMs = 6000) {
    if (!captureWin || captureWin.isDestroyed()) {
      return Promise.reject(Error("Capture window is not available."));
    }
    const id = nextCmdId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(`Live capture command "${cmd}" timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      captureWin.webContents.send("omnitask:capture:cmd", { id, cmd, args });
    });
  }

  function installDisplayMediaHandler() {
    if (handlerInstalled) return;
    const ses = electron.session.defaultSession;
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const senderUrl = String(request?.frame?.url || "");
        const isCapturePage =
          captureWin &&
          !captureWin.isDestroyed() &&
          senderUrl.toLowerCase().includes("capture.html");
        if (!isCapturePage) {
          callback({});
          return;
        }
        const primary = electron.screen.getPrimaryDisplay();
        const sources = await electron.desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 1, height: 1 },
          fetchWindowIcons: false,
        });
        const chosen =
          sources.find((s) => String(s.display_id) === String(primary.id)) || sources[0];
        if (!chosen) callback({});
        else callback({ video: chosen });
      } catch {
        callback({});
      }
    });
    handlerInstalled = true;
  }

  function ensureWindow() {
    if (captureWin && !captureWin.isDestroyed()) return captureWin;
    if (!ipcRegistered) {
      electron.ipcMain.on("omnitask:capture:res", handleResult);
      electron.ipcMain.on("omnitask:capture:evt", handleEvent);
      ipcRegistered = true;
    }
    installDisplayMediaHandler();
    captureWin = new electron.BrowserWindow({
      show: false,
      width: 320,
      height: 180,
      skipTaskbar: true,
      webPreferences: {
        preload: capturePreloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });
    captureWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    captureWin.webContents.on("will-navigate", (e) => e.preventDefault());
    captureWin.webContents.on("render-process-gone", () => {
      active = false;
      pushActive = false;
      mode = "capturer-fallback";
      rejectAllPending("Live capture renderer crashed; falling back.");
      captureWin = null;
    });
    captureWin.on("closed", () => {
      active = false;
      pushActive = false;
      captureWin = null;
      rejectAllPending("Live capture window closed.");
    });
    return captureWin;
  }

  async function start({ maxWidth = 1280, fps = 15 } = {}) {
    if (active && mode === "dxgi-stream") {
      return { ok: true, mode, initMs: streamInitMs };
    }
    if (startPromise) return startPromise;

    startPromise = (async () => {
      if (!canUseDxgi()) {
        mode = "capturer-fallback";
        active = false;
        return { ok: false, mode, initMs: 0 };
      }
      const t0 = Date.now();
      try {
        const win = ensureWindow();
        if (!win.webContents.getURL()) {
          await win.loadFile(captureHtmlPath);
        }
        const info = await sendCommand("start", { maxWidth, fps }, 8000);
        streamInitMs = Date.now() - t0;
        active = Boolean(info?.active);
        mode = active ? "dxgi-stream" : "capturer-fallback";
        return { ok: active, mode, width: info?.width, height: info?.height, initMs: streamInitMs };
      } catch {
        active = false;
        mode = "capturer-fallback";
        return { ok: false, mode, initMs: Date.now() - t0 };
      } finally {
        startPromise = null;
      }
    })();

    return startPromise;
  }

  async function grabFrame({ maxWidth = 1280, quality = 0.72, cropBox, annotateGrid = false } = {}) {
    const t0 = Date.now();
    if (canUseDxgi() && !active) {
      await start({ maxWidth });
    }
    if (active && mode === "dxgi-stream") {
      try {
        const data = await sendCommand("grab", { maxWidth, quality, cropBox, annotateGrid }, 3000);
        frameCount++;
        lastGrabMs = Number(data.grabMs) || Date.now() - t0;
        totalGrabMs += lastGrabMs;
        const result = {
          image: data.image || "",
          ...(data.annotatedImage ? { annotatedImage: data.annotatedImage } : {}),
          width: data.width,
          height: data.height,
          videoWidth: data.videoWidth,
          videoHeight: data.videoHeight,
          changed: data.changed !== false,
          changeRatio: Number(data.changeRatio) || 0,
          grabMs: Math.round(lastGrabMs * 10) / 10,
          mode: "dxgi-stream",
          timestamp: data.timestamp || Date.now(),
        };
        if (!cropBox) lastFrame = result;
        return result;
      } catch {
        active = false;
        mode = "capturer-fallback";
      }
    }

    // Clean fallback for headless/mock environments or if DXGI track ends unexpectedly.
    if (typeof fallbackGrab === "function") {
      const fb = await fallbackGrab({ maxWidth, quality, cropBox });
      const elapsed = Date.now() - t0;
      frameCount++;
      lastGrabMs = elapsed;
      totalGrabMs += elapsed;
      const result = {
        image: typeof fb === "string" ? fb : fb?.image || "",
        width: fb?.width,
        height: fb?.height,
        changed: true,
        changeRatio: 1,
        grabMs: elapsed,
        mode: "capturer-fallback",
        timestamp: Date.now(),
      };
      if (!cropBox) lastFrame = result;
      return result;
    }

    return {
      image: "",
      changed: false,
      changeRatio: 0,
      grabMs: 0,
      mode: "mock",
      timestamp: Date.now(),
    };
  }

  async function markBaseline() {
    if (active && mode === "dxgi-stream") {
      try {
        await sendCommand("markBaseline", {}, 1500);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async function waitForChange(
    beforeFrame,
    {
      maxWaitMs = 900,
      pollMs = 55,
      settleMs = 110,
      minChangeRatio = 0.006,
      getActiveWindow,
      signal,
    } = {},
  ) {
    const startMs = Date.now();
    const beforeTitle = beforeFrame?.activeWindow?.title || "";
    const beforeHandle = beforeFrame?.activeWindow?.handle || "";

    while (Date.now() - startMs < maxWaitMs) {
      if (signal?.aborted) break;
      await wait(pollMs);
      if (signal?.aborted) break;

      let changed = false;
      let winSwitched = false;
      if (typeof getActiveWindow === "function" && (beforeTitle || beforeHandle)) {
        const win = await getActiveWindow().catch(() => null);
        if (win && (win.title !== beforeTitle || (beforeHandle && win.handle !== beforeHandle))) {
          changed = true;
          winSwitched = true;
        }
      }

      if (!changed && active && mode === "dxgi-stream") {
        try {
          const probe = await sendCommand("probeChange", { minChangeRatio }, 1000);
          if (probe?.changed) changed = true;
        } catch {
          break;
        }
      } else if (!changed && typeof fallbackGrab === "function" && beforeFrame?.image) {
        const candidate = await grabFrame({});
        const identical =
          typeof diffFrames === "function"
            ? diffFrames(beforeFrame.image, candidate.image)
            : candidate.image === beforeFrame.image;
        if (!identical) {
          return {
            frame: candidate,
            changed: true,
            waitedMs: Date.now() - startMs,
          };
        }
      }

      if (changed) {
        if (settleMs > 0 && !signal?.aborted) {
          await wait(winSwitched ? Math.max(settleMs, 180) : settleMs);
        }
        const frame = await grabFrame({});
        return {
          frame,
          changed: true,
          waitedMs: Date.now() - startMs,
        };
      }
    }

    const frame = await grabFrame({});
    return {
      frame,
      changed: false,
      waitedMs: Date.now() - startMs,
    };
  }

  async function subscribeFrames(listener, { intervalMs = 900, quality = 0.68, minChangeRatio = 0.006 } = {}) {
    if (typeof listener !== "function") return () => {};
    subscribers.add(listener);
    if (canUseDxgi()) {
      await start({});
      if (active && mode === "dxgi-stream" && !pushActive) {
        await sendCommand("startPush", { intervalMs, quality, minChangeRatio }, 3000).catch(() => {});
        pushActive = true;
      }
    }
    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0 && pushActive && active && captureWin && !captureWin.isDestroyed()) {
        pushActive = false;
        sendCommand("stopPush", {}, 1500).catch(() => {});
      }
    };
  }

  function latestFrame() {
    return lastFrame;
  }

  function stats() {
    return {
      mode,
      active,
      pushActive,
      frameCount,
      streamInitMs,
      lastGrabMs: Math.round(lastGrabMs * 10) / 10,
      avgGrabMs: frameCount > 0 ? Math.round((totalGrabMs / frameCount) * 10) / 10 : 0,
    };
  }

  function stop() {
    subscribers.clear();
    pushActive = false;
    active = false;
    mode = "idle";
    rejectAllPending("Live screen stopped.");
    if (captureWin && !captureWin.isDestroyed()) {
      try {
        captureWin.webContents.send("omnitask:capture:cmd", { id: 0, cmd: "stop", args: {} });
      } catch {
        // Window shutting down.
      }
      captureWin.destroy();
      captureWin = null;
    }
    if (ipcRegistered && electron?.ipcMain) {
      electron.ipcMain.removeListener("omnitask:capture:res", handleResult);
      electron.ipcMain.removeListener("omnitask:capture:evt", handleEvent);
      ipcRegistered = false;
    }
  }

  return {
    start,
    stop,
    isActive: () => active,
    grabFrame,
    latestFrame,
    markBaseline,
    waitForChange,
    subscribeFrames,
    stats,
  };
}

module.exports = { createLiveScreen };
