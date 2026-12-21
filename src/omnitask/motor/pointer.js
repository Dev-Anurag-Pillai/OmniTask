const { setTimeout: delay } = require("node:timers/promises");
const { Pointer, gridPoint } = require("../../../app/pointer");
const {
  DEFAULT_INTERACTION_PREFS,
  normalizeInteractionPrefs,
  computeMoveSteps,
} = require("./interaction");

function resolvePoint(point, bounds) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw Error("Invalid pointer coordinates.");
  }
  if (bounds && point.coordinateSpace !== "screen") {
    return gridPoint(bounds, point);
  }
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

function createPointerAdapter({
  driver,
  getBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
  overlaySend = () => {},
  overlayClear = () => {},
  getInteractionPrefs = () => DEFAULT_INTERACTION_PREFS,
  safety,
  wait = delay,
} = {}) {
  const getPrefs = () => normalizeInteractionPrefs(getInteractionPrefs());

  const borrowed = driver
    ? new Pointer({
        driver,
        cursor: () => (driver.cursorPixels ? driver.cursorPixels() : { x: 0, y: 0 }),
        toScreen: (p) => p,
        delay: wait,
      })
    : null;

  const ensureSafe = () => {
    if (safety?.isAborted()) {
      throw Error("Action aborted by emergency stop.");
    }
  };

  const toOverlayGrid = (point) => {
    if (point.coordinateSpace !== "screen") {
      return { x: point.x, y: point.y };
    }
    const b = getBounds();
    return {
      x: Math.max(0, Math.min(1000, ((point.x - b.x) * 1000) / Math.max(1, b.width))),
      y: Math.max(0, Math.min(1000, ((point.y - b.y) * 1000) / Math.max(1, b.height))),
    };
  };

  const screenToGrid = (screenPt, bounds) => ({
    x: Math.max(0, Math.min(1000, ((screenPt.x - bounds.x) * 1000) / Math.max(1, bounds.width))),
    y: Math.max(0, Math.min(1000, ((screenPt.y - bounds.y) * 1000) / Math.max(1, bounds.height))),
  });

  // Glides the real cursor and/or virtual overlay cursor along a curved human path.
  async function glideTo(point, targetScreen, bounds, prefs, options = {}) {
    const grid = toOverlayGrid(point);
    const shouldMoveReal =
      !options.virtualOnly && !options.virtual && prefs.moveRealCursor && typeof driver?.move === "function";

    if (!shouldMoveReal) {
      if (prefs.showVirtualCursor) {
        const fromScreen = driver?.cursorPixels?.() || { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const { durationMs } = computeMoveSteps(fromScreen, targetScreen, prefs);
        overlaySend({
          action: "pointer",
          x: grid.x,
          y: grid.y,
          durationMs: options.slow ? Math.max(durationMs, 500) : durationMs,
          slow: !!options.slow,
        });
        if (durationMs > 0 && !options.skipWait) {
          await wait(durationMs);
          ensureSafe();
        }
      }
      return;
    }

    const fromScreen = driver.cursorPixels ? driver.cursorPixels() : targetScreen;
    const motion = computeMoveSteps(fromScreen, targetScreen, options.slow ? { ...prefs, cursorSpeed: Math.min(prefs.cursorSpeed, 0.55) } : prefs);

    for (let i = 0; i < motion.points.length; i++) {
      ensureSafe();
      if (driver.pressing?.()) throw Error("Paused · You took control");
      const stepPt = motion.points[i];
      await driver.move(stepPt);
      if (prefs.showVirtualCursor) {
        const stepGrid = screenToGrid(stepPt, bounds);
        overlaySend({
          action: "pointer",
          x: stepGrid.x,
          y: stepGrid.y,
          durationMs: 0,
        });
      }
      if (i + 1 < motion.points.length && motion.stepDelayMs > 0) {
        await wait(motion.stepDelayMs);
      }
    }
  }

  async function move(point, options = {}) {
    ensureSafe();
    const prefs = getPrefs();
    const bounds = getBounds();
    const target = resolvePoint(point, bounds);
    await glideTo(point, target, bounds, prefs, options);
    if (!options.virtualOnly && !prefs.moveRealCursor && driver?.move) {
      ensureSafe();
      await driver.move(target);
    }
  }

  async function click(point, options = {}) {
    ensureSafe();
    const prefs = getPrefs();
    const button = options.button === "right" ? "right" : "left";
    const count = options.count === 2 ? 2 : 1;
    const bounds = getBounds();
    const target = resolvePoint(point, bounds);
    const grid = toOverlayGrid(point);

    await glideTo(point, target, bounds, prefs, options);
    if (prefs.showVirtualCursor) {
      overlaySend({ action: "pointer", x: grid.x, y: grid.y, durationMs: 0 });
      if (prefs.showClickRipple) {
        overlaySend({ action: "tap", x: grid.x, y: grid.y, button, count });
      }
    }
    if (options.virtual) return;
    if (!driver?.click) throw Error("Pointer driver unavailable.");

    if (prefs.moveRealCursor || !borrowed || !driver.cursorPixels) {
      // Leave the real OS cursor where it clicked so successive actions look natural.
      if (driver.move) {
        ensureSafe();
        if (driver.pressing?.()) throw Error("Paused · You took control");
        await driver.move(target);
        if (prefs.humanCursorPath) await wait(25);
      }
      ensureSafe();
      await driver.click(target, button, count);
      if (prefs.showVirtualCursor && !prefs.keepCursorVisible) {
        overlayClear();
      }
    } else {
      await borrowed.borrow(target, async () => ensureSafe(), async (place) => {
        ensureSafe();
        await driver.click(place, button, count);
      });
    }
  }

  async function doubleClick(point, options = {}) {
    return click(point, { ...options, button: "left", count: 2 });
  }

  async function rightClick(point, options = {}) {
    return click(point, { ...options, button: "right", count: 1 });
  }

  // Interpolated drag-and-drop primitive with abort and takeover checks between steps.
  async function drag(from, to, options = {}) {
    ensureSafe();
    if (!driver?.move) throw Error("Pointer driver unavailable for drag.");
    const prefs = getPrefs();
    const bounds = getBounds();
    const start = resolvePoint(from, bounds);
    const end = resolvePoint(to, bounds);
    const button = options.button === "right" ? "right" : "left";

    // Approach start smoothly like a human before pressing mouse down.
    await glideTo(from, start, bounds, prefs, options);

    const motion = computeMoveSteps(start, end, prefs);
    const steps = Number.isFinite(options.steps)
      ? Math.max(2, Math.min(60, Math.round(options.steps)))
      : motion.points.length;
    const stepDelayMs = Number.isFinite(options.stepDelayMs)
      ? Math.max(0, Math.min(100, options.stepDelayMs))
      : Math.max(8, motion.stepDelayMs);

    // Use native mouseDown/mouseUp if provided; otherwise compose via Koffi SendInput on Windows.
    let downFn = driver.mouseDown;
    let upFn = driver.mouseUp;
    if (!downFn || !upFn) {
      if (process.platform === "win32") {
        const ffi = require("koffi");
        const user32 = ffi.load("user32.dll");
        const mouseEvent = user32.func(
          "void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)",
        );
        const downFlag = button === "right" ? 0x0008 : 0x0002;
        const upFlag = button === "right" ? 0x0010 : 0x0004;
        downFn = () => mouseEvent(downFlag, 0, 0, 0, 0);
        upFn = () => mouseEvent(upFlag, 0, 0, 0, 0);
      } else {
        throw Error("Drag is not supported by the active pointer driver.");
      }
    }

    await driver.move(start);
    if (stepDelayMs) await wait(stepDelayMs);
    ensureSafe();
    await downFn(start, button);
    try {
      const pathPts =
        Number.isFinite(options.steps) || steps !== motion.points.length
          ? Array.from({ length: steps }, (_, idx) => {
              const t = (idx + 1) / steps;
              return {
                x: Math.round(start.x + (end.x - start.x) * t),
                y: Math.round(start.y + (end.y - start.y) * t),
              };
            })
          : motion.points;
      for (const current of pathPts) {
        ensureSafe();
        await driver.move(current);
        if (prefs.showVirtualCursor) {
          const g = screenToGrid(current, bounds);
          overlaySend({ action: "pointer", x: g.x, y: g.y, durationMs: 0 });
        }
        if (stepDelayMs) await wait(stepDelayMs);
      }
    } finally {
      await upFn(end, button);
    }
  }

  async function scroll(dy, point) {
    ensureSafe();
    if (!Number.isFinite(dy) || dy === 0) return;
    if (!driver?.scroll) throw Error("Scroll driver unavailable.");
    const prefs = getPrefs();
    if (point) {
      await move(point);
      ensureSafe();
    }
    const total = Math.round(dy);
    if (prefs.humanCursorPath && prefs.cursorSpeed < 2.5 && Math.abs(total) >= 120) {
      const ticks = Math.min(5, Math.max(2, Math.round(Math.abs(total) / 90)));
      let sent = 0;
      for (let i = 1; i <= ticks; i++) {
        ensureSafe();
        const targetSum = Math.round((total * i) / ticks);
        const delta = targetSum - sent;
        sent = targetSum;
        if (delta !== 0) await driver.scroll(delta);
        if (i < ticks) await wait(Math.round(35 / Math.max(0.4, prefs.cursorSpeed)));
      }
      return;
    }
    await driver.scroll(total);
  }

  function highlight(mark) {
    if (!mark || typeof mark !== "object") return;
    overlaySend(mark);
  }

  function showBadges(points) {
    if (!Array.isArray(points)) return;
    overlaySend({ action: "numbers", points });
  }

  function clearMarks() {
    overlayClear();
  }

  return {
    move,
    click,
    doubleClick,
    rightClick,
    drag,
    scroll,
    highlight,
    showBadges,
    clearMarks,
  };
}

module.exports = { createPointerAdapter, resolvePoint };
