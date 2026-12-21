const { setTimeout: delay } = require("node:timers/promises");
const { Pointer, gridPoint } = require("../../../app/pointer");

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
  safety,
  wait = delay,
} = {}) {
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

  async function move(point, options = {}) {
    ensureSafe();
    const grid = toOverlayGrid(point);
    overlaySend({ action: "pointer", x: grid.x, y: grid.y, slow: !!options.slow });
    if (options.virtualOnly || !driver?.move) return;
    const target = resolvePoint(point, getBounds());
    await driver.move(target);
  }

  async function click(point, options = {}) {
    ensureSafe();
    const button = options.button === "right" ? "right" : "left";
    const count = options.count === 2 ? 2 : 1;
    const grid = toOverlayGrid(point);
    overlaySend({ action: "pointer", x: grid.x, y: grid.y });
    overlaySend({ action: "tap" });
    if (options.virtual) return;
    if (!driver?.click) throw Error("Pointer driver unavailable.");
    const target = resolvePoint(point, getBounds());
    if (borrowed && driver.cursorPixels) {
      await borrowed.borrow(target, async () => ensureSafe(), async (place) => {
        ensureSafe();
        await driver.click(place, button, count);
      });
    } else {
      ensureSafe();
      await driver.click(target, button, count);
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
    const bounds = getBounds();
    const start = resolvePoint(from, bounds);
    const end = resolvePoint(to, bounds);
    const steps = Math.max(2, Math.min(60, Math.round(options.steps || 12)));
    const stepDelayMs = Math.max(0, Math.min(100, options.stepDelayMs ?? 12));
    const button = options.button === "right" ? "right" : "left";

    const startGrid = toOverlayGrid(from);
    const endGrid = toOverlayGrid(to);
    overlaySend({ action: "pointer", x: startGrid.x, y: startGrid.y });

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
      for (let i = 1; i <= steps; i++) {
        ensureSafe();
        const t = i / steps;
        const current = {
          x: Math.round(start.x + (end.x - start.x) * t),
          y: Math.round(start.y + (end.y - start.y) * t),
        };
        await driver.move(current);
        overlaySend({
          action: "pointer",
          x: startGrid.x + (endGrid.x - startGrid.x) * t,
          y: startGrid.y + (endGrid.y - startGrid.y) * t,
        });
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
    if (point) {
      await move(point);
      ensureSafe();
    }
    await driver.scroll(Math.round(dy));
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
