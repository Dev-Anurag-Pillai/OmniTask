const { contextBridge, ipcRenderer } = require("electron");

const ALLOWED_EVENTS = new Set([
  "omnitask:event",
  "omnitask:scheduler",
  "omnitask:recorder",
  "omnitask:interrupt",
  "omnitask:dictation",
  "mark",
  "clear",
]);

contextBridge.exposeInMainWorld("omnitask", {
  invoke(channel, payload) {
    if (typeof channel !== "string" || !channel.startsWith("omnitask:")) {
      return Promise.reject(Error("Blocked IPC channel."));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(eventName, handler) {
    if (!ALLOWED_EVENTS.has(eventName) || typeof handler !== "function") {
      return () => {};
    }
    const listener = (_event, ...args) => handler(...args);
    ipcRenderer.on(eventName, listener);
    return () => ipcRenderer.removeListener(eventName, listener);
  },
});
