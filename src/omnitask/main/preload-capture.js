const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("omniCapture", {
  onCommand(callback) {
    if (typeof callback !== "function") return;
    ipcRenderer.removeAllListeners("omnitask:capture:cmd");
    ipcRenderer.on("omnitask:capture:cmd", (_event, payload) => {
      callback(payload);
    });
  },
  sendResult(payload) {
    ipcRenderer.send("omnitask:capture:res", payload);
  },
  sendEvent(payload) {
    ipcRenderer.send("omnitask:capture:evt", payload);
  },
});
