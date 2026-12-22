const fs = require("node:fs");
const path = require("node:path");
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  nativeImage,
  safeStorage,
  clipboard,
  desktopCapturer,
  screen,
  session,
  shell,
} = require("electron");

const { createOmniMotor, DEFAULT_INTERACTION_PREFS, normalizeInteractionPrefs } = require("../motor");
const { openDatabase } = require("../brain/db");
const { createMemoryStore } = require("../brain/memory");
const { seedBuiltinKnowledge } = require("../brain/knowledge");
const { createResearcher } = require("../brain/researcher");
const { createSkillCompiler } = require("../brain/skill-compiler");
const { createCoachingEngine } = require("../brain/coaching");
const { createAutonomousRuntime } = require("../runtime/loop");
const { createSkillForge } = require("../runtime/skill-forge");
const { createWorkdayScheduler } = require("../scheduler/scheduler");
const { createWatchRecorder } = require("../recorder/recorder");
const { createSecretStore } = require("./secrets");
const { createProfileManager } = require("./llm-profiles");
const { registerIpcHandlers } = require("./ipc");
const {
  createStudioWindow,
  createOmniBarWindow,
  createOverlayWindow,
} = require("./windows");

const ROOT_DIR = path.join(__dirname, "../../..");
const SMOKE_MODE = process.argv.includes("--omnitask-smoke");

let db = null;
let tray = null;
let studioWin = null;
let omniBarWin = null;
let overlayWin = null;
let quitting = false;
let motor = null;
let scheduler = null;
let logFilePath = null;

function writeLog(level, msg) {
  if (!logFilePath) return;
  try {
    const line = `[${new Date().toISOString()}] [${level}] ${String(msg || "").slice(0, 1200)}\n`;
    if (fs.existsSync(logFilePath) && fs.statSync(logFilePath).size > 1_000_000) {
      fs.writeFileSync(logFilePath, line, "utf8");
    } else {
      fs.appendFileSync(logFilePath, line, "utf8");
    }
  } catch {
    // Ignore log write failures.
  }
}

process.on("uncaughtException", (err) => {
  writeLog("UNCAUGHT", err?.stack || err?.message || String(err));
  console.error("[OmniTask] Uncaught exception:", err);
});
process.on("unhandledRejection", (reason) => {
  writeLog("UNHANDLED", reason?.stack || reason?.message || String(reason));
  console.error("[OmniTask] Unhandled rejection:", reason);
});

function broadcast(channel, payload) {
  for (const win of [studioWin, omniBarWin]) {
    try {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    } catch {
      // Ignore send to closing window.
    }
  }
}

function sendOverlay(eventName, ...args) {
  try {
    if (!overlayWin || overlayWin.isDestroyed() || overlayWin.webContents.isDestroyed()) return;
    if (eventName === "mark" && !overlayWin.isVisible()) overlayWin.showInactive();
    if (eventName === "clear" && overlayWin.isVisible()) overlayWin.hide();
    overlayWin.webContents.send(eventName, ...args);
  } catch (err) {
    writeLog("OVERLAY_ERR", err?.message || String(err));
  }
}

function focusStudio() {
  if (!studioWin || studioWin.isDestroyed()) {
    studioWin = createStudioWindow({
      show: true,
      onClose: (e) => {
        if (!quitting && !SMOKE_MODE) {
          e.preventDefault();
          studioWin.hide();
        }
      },
    });
  } else {
    studioWin.show();
    studioWin.focus();
  }
}

function toggleOmniBar() {
  if (!omniBarWin || omniBarWin.isDestroyed()) {
    omniBarWin = createOmniBarWindow();
  }
  if (omniBarWin.isVisible()) omniBarWin.hide();
  else {
    omniBarWin.show();
    omniBarWin.focus();
  }
}

function rebuildTray(memory) {
  if (!tray || tray.isDestroyed()) return;
  const paused = scheduler?.getStatus()?.paused;
  const menu = Menu.buildFromTemplate([
    { label: "Open OmniTask Studio", click: () => focusStudio() },
    { label: "Toggle OmniBar", click: () => toggleOmniBar() },
    { type: "separator" },
    {
      label: paused ? "Resume Scheduled Jobs" : "Pause All Scheduled Jobs",
      click: () => scheduler?.setMasterPaused(!paused),
    },
    {
      label: "Emergency Stop (Esc)",
      click: () => {
        motor?.safety?.abort("Emergency stop triggered from tray");
        broadcast("omnitask:interrupt", { reason: "Emergency stop triggered from tray" });
      },
    },
    { type: "separator" },
    {
      label: "Quit OmniTask",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  const status = scheduler?.getStatus();
  const tip = paused
    ? "OmniTask — Scheduled Jobs Paused"
    : status?.queue?.active
      ? "OmniTask — Active Shift Running"
      : status?.nextScheduled
        ? `OmniTask — Next: ${status.nextScheduled.jobName}`
        : "OmniTask — Idle";
  tray.setToolTip(tip);
  memory?.getSetting?.("theme", "dark");
}

function initApp() {
  app.setName("OmniTask");
  if (process.platform === "win32") {
    app.setAppUserModelId("com.omnitask.desktop");
  }

  const userDataDir = app.getPath("userData");
  if (!SMOKE_MODE) {
    logFilePath = path.join(userDataDir, "omnitask.log");
    writeLog("INFO", `OmniTask starting (v${app.getVersion()}, electron node ${process.version})`);
  }
  const dbPath = SMOKE_MODE ? ":memory:" : path.join(userDataDir, "omnitask.db");
  db = openDatabase(dbPath);
  const memory = createMemoryStore(db);
  seedBuiltinKnowledge(memory);
  // Clean up any zombie 'running' entries left behind by a prior unexpected close.
  for (const stale of memory.listRuns({ limit: 50 })) {
    if (stale.status === "running") {
      memory.updateRun(stale.id, {
        status: "stopped",
        summary: "Previous run ended unexpectedly.",
      });
    }
  }
  const secrets = createSecretStore({ safeStorage, memory });
  const skillsDir = path.join(userDataDir, "skills");
  const skillForge = createSkillForge({
    skillsDir,
    memory,
  });

  // Legacy-compatible default getter reads the assigned `standard` profile.
  let profileManager = null;
  const getLlmConfig = ({ redactKey = false } = {}) => {
    if (profileManager) {
      const cfg = profileManager.resolveRoleConfig("standard", { redactKey });
      if (cfg) return cfg;
    }
    const saved = memory.getSetting("llmConfig", {
      protocol: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "",
    });
    const slot = `llm:${saved.protocol || "ollama"}`;
    const hasApiKey = secrets.hasSecret(slot);
    if (redactKey) {
      return { ...saved, hasApiKey };
    }
    return { ...saved, apiKey: secrets.getSecret(slot) };
  };

  let driver = null;
  let access = null;
  if (!SMOKE_MODE) {
    try {
      driver = require(path.join(ROOT_DIR, "app", "native.js"));
    } catch (err) {
      console.error("[OmniTask] Native input driver failed to load:", err.message);
      driver = null;
    }
    try {
      const { platformAccess } = require(path.join(ROOT_DIR, "app", "controls", "platform.js"));
      access = platformAccess((read) => read());
    } catch (err) {
      console.error("[OmniTask] UI automation access failed to load:", err.message);
      access = null;
    }
  }

  motor = createOmniMotor({
    electron: { app, BrowserWindow, globalShortcut, ipcMain, desktopCapturer, screen, session, nativeImage, shell },
    driver,
    access,
    overlaySend: (mark) => sendOverlay("mark", mark),
    overlayClear: () => sendOverlay("clear"),
    getInteractionPrefs: () =>
      normalizeInteractionPrefs(memory.getSetting("interactionPrefs", DEFAULT_INTERACTION_PREFS)),
    defaultLLMConfig: () => getLlmConfig(),
    confirmHandler: async (req) => {
      const { dialog } = require("electron");
      const res = await dialog.showMessageBox(studioWin || undefined, {
        type: "warning",
        title: "OmniTask — Action Confirmation",
        message: req.title || "Allow this action?",
        detail: req.details || "",
        buttons: ["Deny", "Allow"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return res.response === 1;
    },
  });

  profileManager = createProfileManager({ memory, secrets, llm: motor.llm });
  const resolveRoleConfig = (role, opts) => profileManager.resolveRoleConfig(role, opts);
  const resolveFallbackConfig = (err, primaryCfg) => profileManager.resolveFallbackConfig(err, primaryCfg);

  const researcher = createResearcher({ memory, llm: motor.llm });
  const compiler = createSkillCompiler({ llm: motor.llm, memory, skillForge, resolveFallbackConfig });
  const coaching = createCoachingEngine({ memory });
  let studioMinimizedForRun = false;
  const runtime = createAutonomousRuntime({
    motor,
    memory,
    researcher,
    skillForge,
    resolveRoleConfig,
    resolveFallbackConfig,
    getRuntimePrefs: () => ({
      allowWebResearch: memory.getSetting("allowWebResearch", true),
      enableFastPath: memory.getSetting("enableFastPath", true),
      allowSelfBuiltSkills: memory.getSetting("allowSelfBuiltSkills", true),
    }),
    screenshotsDir: SMOKE_MODE ? null : path.join(userDataDir, "screenshots"),
    clipboard,
    onEvent: (evt) => {
      const minimizeDuringRuns = memory.getSetting("hideWindowDuringRuns", false);
      if (!SMOKE_MODE && minimizeDuringRuns) {
        if (evt.type === "run_started") {
          const mode = evt.run?.autonomyMode;
          if (mode === "supervised" || mode === "autonomous") {
            if (studioWin && !studioWin.isDestroyed() && studioWin.isVisible() && !studioWin.isMinimized()) {
              // Minimize to taskbar instead of hiding so the user always sees OmniTask is still open.
              studioWin.minimize();
              studioMinimizedForRun = true;
            }
            if (omniBarWin && !omniBarWin.isDestroyed()) {
              omniBarWin.showInactive();
            }
          }
        } else if (evt.type === "run_finished" || evt.type === "interrupt") {
          if (studioMinimizedForRun && studioWin && !studioWin.isDestroyed()) {
            studioMinimizedForRun = false;
            if (studioWin.isMinimized()) studioWin.restore();
            studioWin.show();
            studioWin.focus();
          }
          if (omniBarWin && !omniBarWin.isDestroyed() && omniBarWin.isVisible()) {
            omniBarWin.hide();
          }
        }
      }
      broadcast("omnitask:event", evt);
      rebuildTray(memory);
    },
  });

  scheduler = createWorkdayScheduler({
    memory,
    runtime,
    motor,
    getLlmConfig,
    resolveRoleConfig,
    onUpdate: (status) => {
      broadcast("omnitask:scheduler", status);
      rebuildTray(memory);
    },
  });

  const recorder = createWatchRecorder({
    motor,
    memory,
    getLlmConfig: () => resolveRoleConfig("reasoning") || getLlmConfig(),
    onStatus: (status) => broadcast("omnitask:recorder", status),
  });

  registerIpcHandlers({
    app,
    shell,
    motor,
    memory,
    researcher,
    skillForge,
    compiler,
    coaching,
    runtime,
    scheduler,
    recorder,
    secrets,
    profileManager,
    resolveRoleConfig,
    getLlmConfig,
    toggleOmniBar,
    focusStudio,
    broadcast,
    setLoginItem: (enabled) => {
      if (app.isPackaged) {
        app.setLoginItemSettings({ openAtLogin: enabled });
      }
    },
  });

  overlayWin = createOverlayWindow();
  omniBarWin = createOmniBarWindow();
  studioWin = createStudioWindow({
    show: !SMOKE_MODE,
    onClose: (e) => {
      if (!quitting && !SMOKE_MODE) {
        e.preventDefault();
        studioWin.hide();
      }
    },
  });

  const attachCrashLog = (name, win) => {
    win?.webContents?.on("render-process-gone", (_e, details) => {
      writeLog("RENDER_GONE", `${name}: reason=${details?.reason} exitCode=${details?.exitCode}`);
    });
  };
  app.on("child-process-gone", (_e, details) => {
    writeLog("CHILD_GONE", `type=${details?.type} name=${details?.name || ""} reason=${details?.reason} exitCode=${details?.exitCode}`);
  });
  attachCrashLog("overlay", overlayWin);
  attachCrashLog("omnibar", omniBarWin);
  attachCrashLog("studio", studioWin);

  const attachLocalEscape = (win) => {
    win?.webContents?.on("before-input-event", (_e, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        if (recorder.isRecording()) {
          recorder.stopAndCompile({ llmConfig: getLlmConfig() }).catch(() => {});
        } else if (scheduler.arbiter.isBusy()) {
          motor.safety.abort("Emergency stop triggered (Esc)");
          sendOverlay("clear");
          broadcast("omnitask:interrupt", { reason: "Emergency stop triggered (Esc)" });
        } else {
          sendOverlay("clear");
        }
      }
    });
  };
  attachLocalEscape(omniBarWin);
  attachLocalEscape(studioWin);

  if (!SMOKE_MODE) {
    const icon = nativeImage.createFromPath(path.join(ROOT_DIR, "assets", "tray.png")).resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.on("click", () => focusStudio());
    rebuildTray(memory);
    const barHotkey = memory.getSetting("hotkey", "CommandOrControl+Shift+Space");
    try {
      globalShortcut.register(barHotkey, () => toggleOmniBar());
    } catch {
      // Ignore if hotkey is claimed by another application.
    }
    scheduler.start();
  } else {
    // Deep headless smoke test for packaged OmniTask.exe.
    const reportFile = process.env.OMNITASK_SMOKE_REPORT;
    const consoleErrors = [];
    const writeReport = (payload) => {
      if (reportFile) {
        require("node:fs").writeFileSync(reportFile, JSON.stringify(payload, null, 2));
      }
    };
    studioWin.webContents.on("console-message", (event) => {
      if (event?.level === "error") {
        consoleErrors.push(String(event?.message || "Console error"));
      }
    });
    studioWin.webContents.once("render-process-gone", (_e, details) => {
      writeReport({ ok: false, error: `Renderer exited: ${details?.reason}`, consoleErrors });
      quitting = true;
      app.exit(1);
    });
    studioWin.webContents.once("did-finish-load", async () => {
      try {
        const deadline = Date.now() + 12_000;
        let dom = null;
        while (Date.now() < deadline) {
          dom = await studioWin.webContents.executeJavaScript(`(() => {
            const sidebar = document.querySelector('.sidebar');
            const bodyText = document.body.innerText || '';
            const hasGuide = bodyText.includes('Welcome to OmniTask');
            const hasNewJobBtn = bodyText.includes('New job');
            const tabs = ['Schedule', 'History', 'Settings'];
            const missingTabs = tabs.filter(t => !bodyText.includes(t));
            const runButtons = [...document.querySelectorAll('button')].filter(b => /^Run$|^Stop$/.test((b.textContent || '').trim())).length;
            const rootHtmlLength = document.getElementById('root')?.innerHTML?.length || 0;
            return {
              ready: !!sidebar && hasNewJobBtn && missingTabs.length === 0,
              hasSidebar: !!sidebar,
              hasGuide,
              hasNewJobBtn,
              missingTabs,
              runButtons,
              rootHtmlLength,
            };
          })()`);
          if (dom.ready) break;
          await new Promise((r) => setTimeout(r, 150));
        }

        const ipcCheck = await studioWin.webContents.executeJavaScript(`(async () => {
          const created = await window.omnitask.invoke('omnitask:jobs:create', { name: 'Smoke IPC Job' });
          if (!created.ok || !created.data?.id) return { ok: false, step: 'create', error: created.error };
          const id = created.data.id;
          const listedBefore = await window.omnitask.invoke('omnitask:jobs:list');
          if (!listedBefore.ok || !listedBefore.data.some(j => j.id === id)) {
            return { ok: false, step: 'list_before', error: listedBefore.error };
          }
          const detail = await window.omnitask.invoke('omnitask:jobs:get', { jobId: id });
          if (!detail.ok || detail.data?.job?.name !== 'Smoke IPC Job') {
            return { ok: false, step: 'get', error: detail.error };
          }
          const deleted = await window.omnitask.invoke('omnitask:jobs:delete', { jobId: id });
          if (!deleted.ok || !deleted.data) {
            return { ok: false, step: 'delete', error: deleted.error };
          }
          const listedAfter = await window.omnitask.invoke('omnitask:jobs:list');
          if (!listedAfter.ok || listedAfter.data.some(j => j.id === id)) {
            return { ok: false, step: 'list_after', error: 'Job still present after delete' };
          }
          return { ok: true, crudVerified: true };
        })()`);

        const title = studioWin.getTitle();
        const smokeRes = {
          ok: title === "OmniTask" && !!dom?.ready && !!ipcCheck?.ok && consoleErrors.length === 0,
          title,
          dom,
          ipcCheck,
          consoleErrors,
          sqliteEngine: db.engine,
          nodeVersion: process.version,
          isPackaged: app.isPackaged,
        };
        writeReport(smokeRes);
        quitting = true;
        app.exit(smokeRes.ok ? 0 : 1);
      } catch (err) {
        writeReport({ ok: false, error: err.message, consoleErrors });
        quitting = true;
        app.exit(1);
      }
    });
    setTimeout(() => {
      writeReport({ ok: false, error: "Smoke timeout", consoleErrors });
      quitting = true;
      app.exit(1);
    }, 20000).unref();
  }
}

const gotLock = SMOKE_MODE || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => focusStudio());
  app.whenReady().then(initApp);
  app.on("before-quit", async () => {
    writeLog("INFO", "OmniTask quitting cleanly.");
    quitting = true;
    await scheduler?.stop?.();
    motor?.dispose?.();
    db?.close?.();
    globalShortcut.unregisterAll();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && (quitting || SMOKE_MODE)) {
      app.quit();
    }
  });
}
