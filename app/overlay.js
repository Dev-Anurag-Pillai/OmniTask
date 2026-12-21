// Corner shapes follow the system, as in OmniTask's other windows.
if (!/Mac/.test(navigator.platform))
  document.documentElement.classList.add("win");
if (navigator.platform.startsWith("Win"))
  document.documentElement.classList.add("windows");
// The full-screen window can be a fraction of a DIP wider than the monitor.
// Position its marks from the native pixel offset when supplied.
function overlayPoint({ x, y }, pixel) {
  if (pixel)
    return { x: pixel.x / devicePixelRatio, y: pixel.y / devicePixelRatio };
  return { x: (x * innerWidth) / 1000, y: (y * innerHeight) / 1000 };
}
const place = (el, left, top, width, height) =>
  Object.assign(el.style, {
    left: left + "px",
    top: top + "px",
    width: width + "px",
    height: height + "px",
  });
function add(action) {
  const el = document.createElement("div");
  el.className = "mark " + action;
  document.body.append(el);
  return el;
}
// A box stands a little outside its target, but never off the screen.
function drawBox(el, x, y, w, h) {
  const edge = 4;
  const left = Math.max(edge, x - 10);
  const top = Math.max(edge, y - 10);
  const right = Math.min(innerWidth - edge, x + w + 10);
  const bottom = Math.min(innerHeight - edge, y + h + 10);
  place(el, left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}
function drawLine(el, x, y, w, h) {
  place(el, x, y, w, h);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.innerHTML = '<line x2="100%" y2="100%"/>';
  el.append(svg);
}
// OmniTask's precision monochrome cursor. The tip at (0, 0) is the exact click target.
let peak;
let lastGrid = null;
function movePointer(step, pixel) {
  const { x, y } = overlayPoint(step, pixel);
  lastGrid = { x, y };
  const at = `translate(${x}px, ${y}px)`;
  if (!peak?.isConnected) {
    peak = document.createElement("div");
    peak.innerHTML =
      '<svg viewBox="0 0 28 28" width="26" height="26" aria-hidden="true"><path d="M2 2 L22 10.5 L12.8 13.8 L9.5 23 Z" fill="#ececec" stroke="#0d0d0d" stroke-width="2" stroke-linejoin="round"/></svg>';
    peak.className = "pointer";
    document.body.append(peak);
    peak.style.transitionDuration = "0ms";
    peak.style.transform = at;
    void peak.offsetWidth;
  }
  const dur =
    typeof step.durationMs === "number" && Number.isFinite(step.durationMs)
      ? Math.max(0, Math.round(step.durationMs))
      : step.slow
        ? 450
        : 0;
  peak.style.transitionDuration = dur > 0 ? `${dur}ms` : "0ms";
  peak.className = step.slow ? "pointer slow" : "pointer";
  peak.style.transform = at;
}
function spawnRipple(x, y, { button, count } = {}) {
  const ring = document.createElement("div");
  ring.className =
    button === "right" ? "click-ripple right" : count === 2 ? "click-ripple double" : "click-ripple";
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  document.body.append(ring);
  setTimeout(() => ring.remove(), count === 2 ? 420 : 340);
}
function tapPointer(step, pixel) {
  if (peak?.isConnected) {
    peak.classList.remove("tap");
    void peak.offsetWidth;
    peak.classList.add("tap");
  }
  const pos =
    step && Number.isFinite(step.x) && Number.isFinite(step.y)
      ? overlayPoint(step, pixel)
      : lastGrid;
  if (pos) spawnRipple(pos.x, pos.y, step || {});
}
const bridge = globalThis.omnitask;
bridge.on("clear", () => {
  document.body.replaceChildren();
  peak = null;
  lastGrid = null;
});
bridge.on("mark", (s, pixel) => {
  if (s.action === "pointer") return movePointer(s, pixel);
  if (s.action === "tap") return tapPointer(s, pixel);
  if (s.action === "numbers") {
    document.body.replaceChildren();
    for (const [i, { x, y }] of s.points.entries()) {
      const badge = add("number");
      badge.style.left = x + "px";
      badge.style.top = y + "px";
      badge.textContent = String(i + 1);
    }
    return;
  }
  const el = add(s.action);
  const { x, y } = overlayPoint(s, pixel);
  if (s.action === "label") {
    place(el, x, y, 0, 0);
    return placeLabel(el, s, x, y);
  }
  const w = ((s.w || 0) * innerWidth) / 1000;
  const h = ((s.h || 0) * innerHeight) / 1000;
  if (s.action === "line") drawLine(el, x, y, w, h);
  else drawBox(el, x, y, w, h);
  if (s.text) placeCaption(el, s.text);
});
