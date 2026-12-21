const path = require("node:path");
const { createPointerAdapter } = require("./pointer");
const { createKeyboardAdapter } = require("./keyboard");
const { createAppsAdapter } = require("./apps");
const { createAudioAdapter } = require("./audio");
const { createSafetyController } = require("./safety");
const { createScreenAdapter } = require("./screen");
const { createLLMRouter } = require("./llm/router");
const { listProtocols, getProtocol, validateBaseUrl } = require("./llm/protocols");

// Unified Hardware-Abstraction Layer (HAL) isolating all low-level desktop
// sensory, actuator, audio, safety, and model-transport primitives from the Brain.
function createOmniMotor(options = {}) {
  const electron = options.electron;
  const driver = options.driver;
  const access = options.access;
  const getBounds =
    options.getBounds ||
    (() => {
      if (electron?.screen) return electron.screen.getPrimaryDisplay().bounds;
      return { x: 0, y: 0, width: 1920, height: 1080 };
    });

  const safety = createSafetyController({
    globalShortcut: options.globalShortcut ?? electron?.globalShortcut,
    driver,
    confirmHandler: options.confirmHandler,
  });

  const apps = createAppsAdapter(options.appsOptions);

  const screen = createScreenAdapter({
    electron,
    access,
    apps,
    patchMatcher: options.patchMatcher,
    ocrReader: options.ocrReader,
    defaultBounds: getBounds,
  });

  const pointer = createPointerAdapter({
    driver,
    getBounds,
    overlaySend: options.overlaySend,
    overlayClear: options.overlayClear,
    safety,
    wait: options.wait,
  });

  const keyboard = createKeyboardAdapter({ driver, safety });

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
  });

  function dispose() {
    safety.disarmEscape();
    safety.abort("Motor disposed");
    audio.stopServer();
    access?.close?.();
    pointer.clearMarks();
  }

  return {
    captureScreen: screen.captureScreen,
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
  listProtocols,
  getProtocol,
  validateBaseUrl,
};
