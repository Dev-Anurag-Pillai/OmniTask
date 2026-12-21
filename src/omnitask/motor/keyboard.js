const { setTimeout: delay } = require("node:timers/promises");
const { normalizeShortcut } = require("../../../app/commands");
const {
  DEFAULT_INTERACTION_PREFS,
  normalizeInteractionPrefs,
  computeCharDelayMs,
} = require("./interaction");

function createKeyboardAdapter({
  driver,
  safety,
  getInteractionPrefs = () => DEFAULT_INTERACTION_PREFS,
  wait = delay,
} = {}) {
  const getPrefs = () => normalizeInteractionPrefs(getInteractionPrefs());

  const ensureSafe = () => {
    if (safety?.isAborted()) {
      throw Error("Action aborted by emergency stop.");
    }
  };

  async function type(text) {
    ensureSafe();
    if (typeof text !== "string") throw Error("Text must be a string.");
    if (!text.length) return;
    if (text.length > 20_000) throw Error("Text input exceeds maximum safe length.");
    if (!driver?.type) throw Error("Keyboard driver unavailable.");

    const prefs = getPrefs();
    if (!prefs.humanTyping) {
      await driver.type(text);
      return;
    }

    // Iterate by full Unicode code points so surrogate pairs are never split.
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
      ensureSafe();
      const ch = chars[i];
      await driver.type(ch);
      if (i + 1 < chars.length) {
        const ms = computeCharDelayMs(ch, i > 0 ? chars[i - 1] : "", prefs);
        if (ms > 0) {
          await wait(ms);
          ensureSafe();
        }
      }
    }
  }

  async function press(chord) {
    ensureSafe();
    if (typeof chord !== "string" || !chord.trim()) {
      throw Error("Key chord must be a non-empty string.");
    }
    if (!driver?.press) throw Error("Keyboard driver unavailable.");
    const prefs = getPrefs();
    if (prefs.humanTyping && prefs.cursorSpeed < 0.8) {
      await wait(Math.round(90 / Math.max(0.3, prefs.cursorSpeed)));
      ensureSafe();
    }
    const normalized = normalizeShortcut(chord);
    await driver.press(normalized);
  }

  return { type, press };
}

module.exports = { createKeyboardAdapter };
