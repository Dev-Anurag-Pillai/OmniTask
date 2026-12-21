const { controlMap } = require("../../../app/controls/map");

function createScreenAdapter({
  electron,
  access,
  apps,
  patchMatcher,
  ocrReader,
  defaultBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
} = {}) {
  async function captureScreen(options = {}) {
    const mode = options.mode || "display";
    const includeControls = options.includeControls !== false;
    const activeWindow = apps ? await apps.getActiveWindow().catch(() => null) : null;

    let bounds = defaultBounds();
    let scaleFactor = 1;
    let image = "";

    if (electron?.screen) {
      const display = electron.screen.getPrimaryDisplay();
      bounds = display.bounds;
      scaleFactor = display.scaleFactor || 1;
    }

    if (electron?.desktopCapturer) {
      const maxWidth = options.maxWidth || 1600;
      const aspect = bounds.height / Math.max(1, bounds.width);
      const sources = await electron.desktopCapturer.getSources({
        types: mode === "window" ? ["window", "screen"] : ["screen"],
        thumbnailSize: {
          width: Math.min(maxWidth, Math.round(bounds.width * scaleFactor)),
          height: Math.min(
            Math.round(maxWidth * aspect),
            Math.round(bounds.height * scaleFactor),
          ),
        },
        fetchWindowIcons: false,
      });

      let source = sources[0];
      if (mode === "window" && options.windowId) {
        const match = sources.find((s) => s.id === options.windowId || s.name === options.windowId);
        if (match) source = match;
      }
      if (source?.thumbnail && !source.thumbnail.isEmpty()) {
        let img = source.thumbnail;
        if (options.cropBox) {
          const size = img.getSize();
          const cx = Math.max(0, Math.floor((options.cropBox.x * size.width) / 1000));
          const cy = Math.max(0, Math.floor((options.cropBox.y * size.height) / 1000));
          const cw = Math.max(1, Math.min(size.width - cx, Math.floor((options.cropBox.w * size.width) / 1000)));
          const ch = Math.max(1, Math.min(size.height - cy, Math.floor((options.cropBox.h * size.height) / 1000)));
          img = img.crop({ x: cx, y: cy, width: cw, height: ch });
        }
        const jpeg = img.toJPEG(78);
        image = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
      }
    }

    let controls = [];
    if (includeControls && access?.run) {
      const snapshot = await access.run("snapshot", {
        named: !!options.includeEditControls,
      });
      if (snapshot) {
        controls = controlMap(snapshot, bounds, !!options.includeEditControls).map(
          (item, index) => ({
            id: item.target?.control?.id || `ctrl_${index}`,
            role: item.role,
            name: item.label || item.name || "",
            x: item.x,
            y: item.y,
            width: item.w || 0,
            height: item.h || 0,
            ...(item.target?.control?.state != null
              ? { state: item.target.control.state }
              : {}),
          }),
        );
      }
    }

    let badges;
    if (options.includeBadges && controls.length) {
      badges = controls.slice(0, 48).map((ctrl, idx) => ({
        number: idx + 1,
        x: ctrl.x,
        y: ctrl.y,
        controlId: ctrl.id,
      }));
    }

    let ocrText;
    if (options.includeOcr && image && typeof ocrReader === "function") {
      ocrText = await ocrReader(image).catch(() => "");
    }

    return {
      image,
      bounds,
      scaleFactor,
      activeWindow,
      controls,
      ...(badges ? { badges } : {}),
      ...(ocrText !== undefined ? { ocrText } : {}),
      timestamp: Date.now(),
    };
  }

  function diffFrames(beforeDataUrl, afterDataUrl, area) {
    if (!beforeDataUrl || !afterDataUrl) return false;
    if (beforeDataUrl === afterDataUrl) return true;
    if (typeof patchMatcher === "function") {
      return patchMatcher(beforeDataUrl, afterDataUrl, { action: "wait" }, area);
    }
    return false;
  }

  async function probeControlAt(point) {
    if (!access?.run || !point) return null;
    try {
      const snapshot = await access.run("snapshot", { at: point, named: true });
      const raw = snapshot?.controls?.[0];
      if (!raw) return null;
      return {
        id: raw.id || "probe_0",
        role: raw.role || "unknown",
        name: raw.name || "",
        x: raw.x,
        y: raw.y,
        width: raw.width,
        height: raw.height,
        ...(raw.state != null ? { state: raw.state } : {}),
      };
    } catch {
      return null;
    }
  }

  return { captureScreen, diffFrames, probeControlAt };
}

module.exports = { createScreenAdapter };
