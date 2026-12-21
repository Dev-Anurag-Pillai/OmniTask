// Main-process encrypted credential store backed by Electron safeStorage.
// Plaintext keys never leave the main process or appear in renderer payloads/logs.

function createSecretStore({ safeStorage, memory }) {
  const SETTING_KEY = "encryptedSecrets";

  function loadMap() {
    const data = memory.getSetting(SETTING_KEY, {});
    return data && typeof data === "object" ? data : {};
  }

  function saveMap(map) {
    memory.setSetting(SETTING_KEY, map);
  }

  function setSecret(slot, plaintext) {
    const clean = String(plaintext || "").trim();
    const map = loadMap();
    if (!clean) {
      delete map[slot];
      saveMap(map);
      return false;
    }
    if (!safeStorage?.isEncryptionAvailable?.()) {
      throw Error("System credential store encryption is unavailable.");
    }
    map[slot] = safeStorage.encryptString(clean).toString("base64");
    saveMap(map);
    return true;
  }

  function getSecret(slot) {
    const map = loadMap();
    const encoded = map[slot];
    if (!encoded) return "";
    if (!safeStorage?.isEncryptionAvailable?.()) return "";
    try {
      return safeStorage.decryptString(Buffer.from(encoded, "base64"));
    } catch {
      return "";
    }
  }

  function hasSecret(slot) {
    const map = loadMap();
    return Boolean(map[slot]);
  }

  function deleteSecret(slot) {
    const map = loadMap();
    delete map[slot];
    saveMap(map);
  }

  return { setSecret, getSecret, hasSecret, deleteSecret };
}

module.exports = { createSecretStore };
