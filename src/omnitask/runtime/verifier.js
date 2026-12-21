// Post-action verification comparing before/after visual state and active window metadata.

const MUTATING_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "type",
  "press",
  "scroll",
  "launch_app",
  "focus_window",
]);

function verifyTransition({ action, beforeFrame, afterFrame, motor, expectedPostcondition }) {
  const type = String(action?.type || action?.action || "");
  if (!MUTATING_ACTIONS.has(type)) {
    return {
      ok: true,
      status: "verified",
      detail: "Non-mutating action completed.",
    };
  }

  // Prefer motor visual diff when both frames carry image payloads.
  if (beforeFrame?.image && afterFrame?.image && typeof motor?.diffFrames === "function") {
    const identical = motor.diffFrames(beforeFrame.image, afterFrame.image);
    if (!identical) {
      return {
        ok: true,
        status: "verified",
        detail: expectedPostcondition
          ? `Visual change confirmed (${expectedPostcondition}).`
          : "Visual screen transition confirmed.",
      };
    }
    const windowChanged =
      beforeFrame.activeWindow?.title !== afterFrame.activeWindow?.title ||
      beforeFrame.activeWindow?.handle !== afterFrame.activeWindow?.handle;
    if (windowChanged) {
      return {
        ok: true,
        status: "verified",
        detail: `Active window switched to "${afterFrame.activeWindow?.title || "unknown"}".`,
      };
    }
    return {
      ok: false,
      status: "failed",
      detail: "No visual or active-window transition detected after action.",
    };
  }

  // Check active window change if images are unavailable in headless mocks.
  if (
    beforeFrame?.activeWindow?.title !== afterFrame?.activeWindow?.title ||
    beforeFrame?.controls?.length !== afterFrame?.controls?.length
  ) {
    return {
      ok: true,
      status: "verified",
      detail: "UI metadata state changed.",
    };
  }

  return {
    ok: false,
    status: "failed",
    detail: "No detectable transition after action.",
  };
}

module.exports = { verifyTransition, MUTATING_ACTIONS };
