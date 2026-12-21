const { normalizeShortcut } = require("../../../app/commands");

function createKeyboardAdapter({ driver, safety } = {}) {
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
    await driver.type(text);
  }

  async function press(chord) {
    ensureSafe();
    if (typeof chord !== "string" || !chord.trim()) {
      throw Error("Key chord must be a non-empty string.");
    }
    if (!driver?.press) throw Error("Keyboard driver unavailable.");
    const normalized = normalizeShortcut(chord);
    await driver.press(normalized);
  }

  return { type, press };
}

module.exports = { createKeyboardAdapter };
