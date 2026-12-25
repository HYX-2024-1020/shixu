const { contextBridge, ipcRenderer } = require("electron");
let lease;
contextBridge.exposeInMainWorld("boardHost", {
  invoke: async (action, value) => {
    lease ??= ipcRenderer.invoke("boardLease");
    return ipcRenderer.invoke("board", action, value, await lease);
  },
  onWindowChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("board-window-changed", handler);
    return () => ipcRenderer.removeListener("board-window-changed", handler);
  },
  onChanged: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("board-changed", handler);
    return () => ipcRenderer.removeListener("board-changed", handler);
  },
});
