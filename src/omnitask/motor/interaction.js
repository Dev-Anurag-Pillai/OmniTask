// Human-like pointer motion and visible character-by-character typing helpers.

const DEFAULT_INTERACTION_PREFS = Object.freeze({
  showVirtualCursor: true,
  moveRealCursor: true,
  cursorSpeed: 1.0,
  humanCursorPath: true,
  showClickRipple: true,
  keepCursorVisible: true,
  humanTyping: true,
  typingWpm: 75,
  typingJitter: 0.3,
});

const INTERACTION_PRESETS = Object.freeze({
  instant: Object.freeze({
    showVirtualCursor: false,
    moveRealCursor: false,
    cursorSpeed: 3.0,
    humanCursorPath: false,
    showClickRipple: false,
    keepCursorVisible: false,
    humanTyping: false,
    typingWpm: 220,
    typingJitter: 0,
  }),
  natural: Object.freeze({
    showVirtualCursor: true,
    moveRealCursor: true,
    cursorSpeed: 1.0,
    humanCursorPath: true,
    showClickRipple: true,
    keepCursorVisible: true,
    humanTyping: true,
    typingWpm: 75,
    typingJitter: 0.3,
  }),
  demo: Object.freeze({
    showVirtualCursor: true,
    moveRealCursor: true,
    cursorSpeed: 0.55,
    humanCursorPath: true,
    showClickRipple: true,
    keepCursorVisible: true,
    humanTyping: true,
    typingWpm: 45,
    typingJitter: 0.35,
  }),
});

function clamp(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function normalizeInteractionPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    showVirtualCursor:
      typeof src.showVirtualCursor === "boolean"
        ? src.showVirtualCursor
        : DEFAULT_INTERACTION_PREFS.showVirtualCursor,
    moveRealCursor:
      typeof src.moveRealCursor === "boolean"
        ? src.moveRealCursor
        : DEFAULT_INTERACTION_PREFS.moveRealCursor,
    cursorSpeed: Math.round(clamp(src.cursorSpeed, 0.3, 3.0, DEFAULT_INTERACTION_PREFS.cursorSpeed) * 100) / 100,
    humanCursorPath:
      typeof src.humanCursorPath === "boolean"
        ? src.humanCursorPath
        : DEFAULT_INTERACTION_PREFS.humanCursorPath,
    showClickRipple:
      typeof src.showClickRipple === "boolean"
        ? src.showClickRipple
        : DEFAULT_INTERACTION_PREFS.showClickRipple,
    keepCursorVisible:
      typeof src.keepCursorVisible === "boolean"
        ? src.keepCursorVisible
        : DEFAULT_INTERACTION_PREFS.keepCursorVisible,
    humanTyping:
      typeof src.humanTyping === "boolean"
        ? src.humanTyping
        : DEFAULT_INTERACTION_PREFS.humanTyping,
    typingWpm: Math.round(clamp(src.typingWpm, 15, 300, DEFAULT_INTERACTION_PREFS.typingWpm)),
    typingJitter: Math.round(clamp(src.typingJitter, 0, 0.7, DEFAULT_INTERACTION_PREFS.typingJitter) * 100) / 100,
  };
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

// Generates a smooth, slightly arced Bezier trajectory from `from` to `to`.
// Returns `{ points, durationMs, stepDelayMs }`.
function computeMoveSteps(from, to, prefsInput, rng = Math.random) {
  const prefs = normalizeInteractionPrefs(prefsInput);
  const start = { x: Math.round(from?.x ?? to.x), y: Math.round(from?.y ?? to.y) };
  const end = { x: Math.round(to.x), y: Math.round(to.y) };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);

  if (dist < 6 || prefs.cursorSpeed >= 3.0 && !prefs.humanCursorPath) {
    return { points: [end], durationMs: 0, stepDelayMs: 0 };
  }

  // Fitts-inspired duration scaled by cursorSpeed (1.0x across 800px ~ 420ms).
  const rawDuration = (110 + dist * 0.4) / prefs.cursorSpeed;
  const durationMs = Math.round(Math.max(70, Math.min(1100, rawDuration)));
  const stepDelayMs = 14;
  const steps = Math.max(4, Math.min(48, Math.round(durationMs / stepDelayMs)));

  let ctrlX = (start.x + end.x) / 2;
  let ctrlY = (start.y + end.y) / 2;
  if (prefs.humanCursorPath && dist >= 24) {
    const arcScale = Math.min(72, dist * 0.14);
    const sign = rng() < 0.5 ? -1 : 1;
    const nx = -dy / dist;
    const ny = dx / dist;
    const magnitude = arcScale * (0.35 + rng() * 0.65) * sign;
    ctrlX += nx * magnitude;
    ctrlY += ny * magnitude;
  }

  const points = [];
  for (let i = 1; i <= steps; i++) {
    const u = easeInOutCubic(i / steps);
    const inv = 1 - u;
    const x = Math.round(inv * inv * start.x + 2 * inv * u * ctrlX + u * u * end.x);
    const y = Math.round(inv * inv * start.y + 2 * inv * u * ctrlY + u * u * end.y);
    points.push({ x, y });
  }
  // Guarantee exact pixel arrival on the final step.
  points[points.length - 1] = end;

  return { points, durationMs, stepDelayMs };
}

// Standard 5 characters/word WPM delay with natural punctuation pauses and jitter.
function computeCharDelayMs(ch, prevCh, prefsInput, rng = Math.random) {
  const prefs = normalizeInteractionPrefs(prefsInput);
  if (!prefs.humanTyping) return 0;
  const baseMs = 60_000 / (prefs.typingWpm * 5);
  let mult = 1;
  if (ch === "\n" || ch === "\r") mult = 2.0;
  else if (/[.!?;:]/.test(ch)) mult = 1.65;
  else if (ch === ",") mult = 1.35;
  else if (ch === " ") mult = 1.15;
  else if (prevCh === " ") mult = 1.1;

  const spread = prefs.typingJitter * 0.6;
  const jitter = spread > 0 ? 1 + (rng() * 2 - 1) * spread : 1;
  return Math.max(8, Math.round(baseMs * mult * jitter));
}

module.exports = {
  DEFAULT_INTERACTION_PREFS,
  INTERACTION_PRESETS,
  normalizeInteractionPrefs,
  computeMoveSteps,
  computeCharDelayMs,
  easeInOutCubic,
};
