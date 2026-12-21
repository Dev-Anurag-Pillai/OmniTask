function createSafetyController({
  globalShortcut,
  driver,
  confirmHandler,
} = {}) {
  let controller = new AbortController();
  let escapeArmed = false;
  let escapeHandler = null;
  let lastAbortReason = "";

  function armEscape(handler) {
    escapeHandler = typeof handler === "function" ? handler : null;
    if (globalShortcut && typeof globalShortcut.register === "function") {
      try {
        if (!globalShortcut.isRegistered?.("Escape")) {
          const registered = globalShortcut.register("Escape", () => {
            abort("Emergency stop triggered (Esc)");
            escapeHandler?.("Emergency stop triggered (Esc)");
          });
          escapeArmed = registered !== false;
        } else {
          escapeArmed = true;
        }
      } catch {
        escapeArmed = true;
      }
    } else {
      escapeArmed = true;
    }
    return escapeArmed;
  }

  function disarmEscape() {
    if (!escapeArmed) return;
    escapeArmed = false;
    escapeHandler = null;
    if (globalShortcut && typeof globalShortcut.unregister === "function") {
      try {
        globalShortcut.unregister("Escape");
      } catch {
        // Ignore when already unregistered.
      }
    }
  }

  function abort(reason = "Stopped by user") {
    lastAbortReason = reason;
    if (!controller.signal.aborted) {
      controller.abort(Error(reason));
    }
  }

  function resetAbort() {
    lastAbortReason = "";
    controller = new AbortController();
    return controller.signal;
  }

  function snapshotHands() {
    return {
      clicks: typeof driver?.clicks === "function" ? driver.clicks() : null,
      strokes: typeof driver?.strokes === "function" ? driver.strokes() : null,
    };
  }

  function checkTakeover(baseline) {
    if (!baseline) return false;
    const now = snapshotHands();
    const clickDelta =
      baseline.clicks != null && now.clicks != null && now.clicks !== baseline.clicks;
    const strokeDelta =
      baseline.strokes != null && now.strokes != null && now.strokes !== baseline.strokes;
    return !!(clickDelta || strokeDelta || driver?.pressing?.());
  }

  async function requestConfirmation(req) {
    if (controller.signal.aborted || req?.signal?.aborted) return false;
    if (typeof confirmHandler !== "function") {
      // Fail-closed: never auto-approve when no human confirmation handler is attached.
      return false;
    }
    const result = await confirmHandler({
      ...req,
      signal: req?.signal || controller.signal,
    });
    return result === true && !controller.signal.aborted;
  }

  return {
    armEscape,
    disarmEscape,
    isArmed: () => escapeArmed,
    abort,
    resetAbort,
    isAborted: () => controller.signal.aborted,
    getAbortReason: () => lastAbortReason,
    getSignal: () => controller.signal,
    snapshotHands,
    checkTakeover,
    requestConfirmation,
  };
}

module.exports = { createSafetyController };
