const path = require("node:path");
const { createPointerAdapter } = require("./pointer");
const { createKeyboardAdapter } = require("./keyboard");
const { createAppsAdapter } = require("./apps");
const { createAudioAdapter } = require("./audio");
const { createSafetyController } = require("./safety");
const { createScreenAdapter } = require("./screen");
const { createLLMRouter } = require("./llm/router");
const { listProtocols, getProtocol, validateBaseUrl } = require("./llm/protocols");
const { createLiveStreamSession } = require("./llm/live-stream");
const {
  DEFAULT_INTERACTION_PREFS,
  INTERACTION_PRESETS,
  normalizeInteractionPrefs,
} = require("./interaction");

// Unified Hardware-Abstraction Layer (HAL) isolating all low-level desktop
// sensory, actuator, audio, safety, and model-transport primitives from the Brain.
function createOmniMotor(options = {}) {
  const electron = options.electron;
  const driver = options.driver;
  const access = options.access;
  const getBounds =
    options.getBounds ||
    (() => {
      if (electron?.screen) {
        const display = electron.screen.getPrimaryDisplay();
        if (typeof electron.screen.dipToScreenRect === "function") {
          try {
            return electron.screen.dipToScreenRect(null, display.bounds);
          } catch {
            // Fall through to scale multiplication.
          }
        }
        const s = display.scaleFactor || 1;
        return {
          x: Math.round(display.bounds.x * s),
          y: Math.round(display.bounds.y * s),
          width: Math.round(display.bounds.width * s),
          height: Math.round(display.bounds.height * s),
        };
      }
      return { x: 0, y: 0, width: 1920, height: 1080 };
    });

  const safety = createSafetyController({
    globalShortcut: options.globalShortcut ?? electron?.globalShortcut,
    driver,
    confirmHandler: options.confirmHandler,
  });

  const apps = createAppsAdapter({
    openExternal: electron?.shell?.openExternal
      ? (uri) => electron.shell.openExternal(uri)
      : undefined,
    ...(options.appsOptions || {}),
  });

  const screen = createScreenAdapter({
    electron,
    access,
    apps,
    liveScreen: options.liveScreen,
    patchMatcher: options.patchMatcher,
    ocrReader: options.ocrReader,
    defaultBounds: getBounds,
  });

  const pointer = createPointerAdapter({
    driver,
    getBounds,
    overlaySend: options.overlaySend,
    overlayClear: options.overlayClear,
    getInteractionPrefs: options.getInteractionPrefs,
    safety,
    wait: options.wait,
  });

  const keyboard = createKeyboardAdapter({
    driver,
    safety,
    getInteractionPrefs: options.getInteractionPrefs,
    wait: options.wait,
  });

  const vendorDir =
    options.whisperVendorDir ||
    (electron?.app?.isPackaged
      ? path.join(process.resourcesPath, "whisper")
      : path.join(__dirname, "../../../vendor/whisper", `win-${process.arch}`));

  const audio = createAudioAdapter({
    vendorDir,
    customPort: options.whisperPort,
    request: options.request,
    env: options.env,
  });

  const llm = createLLMRouter({
    request: options.request,
    defaultConfig: options.defaultLLMConfig,
    WebSocketImpl: options.WebSocketImpl,
  });

  function dispose() {
    safety.disarmEscape();
    safety.abort("Motor disposed");
    audio.stopServer();
    screen.liveScreen?.stop?.();
    access?.close?.();
    pointer.clearMarks();
  }

  return {
    captureScreen: screen.captureScreen,
    waitForFrameChange: screen.waitForFrameChange,
    liveScreen: screen.liveScreen,
    diffFrames: screen.diffFrames,
    probeControlAt: screen.probeControlAt,
    pointer,
    keyboard,
    apps,
    audio,
    llm,
    safety,
    dispose,
  };
}

module.exports = {
  createOmniMotor,
  createLiveStreamSession,
  DEFAULT_INTERACTION_PREFS,
  INTERACTION_PRESETS,
  normalizeInteractionPrefs,
  listProtocols,
  getProtocol,
  validateBaseUrl,
};
