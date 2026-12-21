const path = require("node:path");
const { BrowserWindow, screen } = require("electron");

const ROOT_DIR = path.join(__dirname, "../../..");
const PRELOAD_PATH = path.join(__dirname, "preload-studio.js");
const ICON_PATH = path.join(ROOT_DIR, "assets", "icon.png");
const STUDIO_HTML = path.join(ROOT_DIR, "app", "studio", "index.html");
const OVERLAY_HTML = path.join(ROOT_DIR, "app", "overlay.html");

function hardenWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  return win;
}

function createStudioWindow({ show = true, onClose } = {}) {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1020,
    minHeight: 640,
    title: "OmniTask",
    icon: ICON_PATH,
    backgroundColor: "#0B0F1A",
    show,
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  hardenWindow(win);
  win.removeMenu();
  if (onClose) win.on("close", onClose);
  win.loadFile(STUDIO_HTML);
  return win;
}

function createOmniBarWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 540;
  const height = 68;
  const win = new BrowserWindow({
    width,
    height,
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: workArea.y + 18,
    title: "OmniTask OmniBar",
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  hardenWindow(win);
  win.loadFile(STUDIO_HTML, { hash: "/omnibar" });
  return win;
}

function createOverlayWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  const win = new BrowserWindow({
    ...bounds,
    title: "OmniTask Overlay",
    frame: false,
    transparent: true,
    focusable: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  hardenWindow(win);
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.loadFile(OVERLAY_HTML);
  return win;
}

module.exports = {
  createStudioWindow,
  createOmniBarWindow,
  createOverlayWindow,
};
