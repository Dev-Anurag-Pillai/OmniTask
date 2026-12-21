const { controlMap } = require("../../../app/controls/map");

function createScreenAdapter({
  electron,
  access,
  apps,
  patchMatcher,
  ocrReader,
  defaultBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
} = {}) {
  function getPhysicalBounds() {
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
    return defaultBounds();
  }

  function defaultPatchCompare(beforeDataUrl, afterDataUrl, area) {
    const nativeImage = electron?.nativeImage;
    if (!nativeImage) return false;
    try {
      const imgA = nativeImage.createFromDataURL(beforeDataUrl);
      const imgB = nativeImage.createFromDataURL(afterDataUrl);
      if (imgA.isEmpty() || imgB.isEmpty()) return false;
      const sizeA = imgA.getSize();
      const sizeB = imgB.getSize();
      if (sizeA.width !== sizeB.width || sizeA.height !== sizeB.height) return false;

      let cropA = imgA;
      let cropB = imgB;
      if (area && Number.isFinite(area.x) && Number.isFinite(area.y) && area.w > 0 && area.h > 0) {
        const rect = {
          x: Math.max(0, Math.floor((area.x * sizeA.width) / 1000)),
          y: Math.max(0, Math.floor((area.y * sizeA.height) / 1000)),
          width: Math.max(1, Math.min(sizeA.width, Math.floor((area.w * sizeA.width) / 1000))),
          height: Math.max(1, Math.min(sizeA.height, Math.floor((area.h * sizeA.height) / 1000))),
        };
        cropA = imgA.crop(rect);
        cropB = imgB.crop(rect);
      }

      // Fast thumbnail bitmap diff to tolerate tiny JPEG fluctuations.
      const a = cropA.resize({ width: 160 }).toBitmap();
      const b = cropB.resize({ width: 160 }).toBitmap();
      if (!a.length || a.length !== b.length) return false;
      let diffPixels = 0;
      const totalPixels = a.length / 4;
      for (let i = 0; i < a.length; i += 4) {
        const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (delta > 36) diffPixels++;
      }
      return diffPixels / Math.max(1, totalPixels) < 0.005;
    } catch {
      return false;
    }
  }

  async function captureScreen(options = {}) {
    const mode = options.mode || "display";
    const includeControls = options.includeControls !== false;
    const activeWindow = apps ? await apps.getActiveWindow().catch(() => null) : null;

    const physicalBounds = getPhysicalBounds();
    let logicalBounds = defaultBounds();
    let scaleFactor = 1;
    let image = "";

    if (electron?.screen) {
      const display = electron.screen.getPrimaryDisplay();
      logicalBounds = display.bounds;
      scaleFactor = display.scaleFactor || 1;
    } else {
      logicalBounds = physicalBounds;
    }

    if (electron?.desktopCapturer) {
      const maxWidth = options.maxWidth || 1440;
      const aspect = logicalBounds.height / Math.max(1, logicalBounds.width);
      const sources = await electron.desktopCapturer.getSources({
        types: mode === "window" ? ["window", "screen"] : ["screen"],
        thumbnailSize: {
          width: Math.min(maxWidth, physicalBounds.width),
          height: Math.min(Math.round(maxWidth * aspect), physicalBounds.height),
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
        // Use physical bounds because Windows UIA coordinates are PER_MONITOR_AWARE_V2 pixels.
        controls = controlMap(snapshot, physicalBounds, !!options.includeEditControls).map(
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
      bounds: physicalBounds,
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
    return defaultPatchCompare(beforeDataUrl, afterDataUrl, area);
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

  return { captureScreen, diffFrames, probeControlAt, getPhysicalBounds };
}

module.exports = { createScreenAdapter };
