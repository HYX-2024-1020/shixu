const { contextBridge, ipcRenderer } = require("electron");
// AccountConnection flushes drafts and reloads after a switch. Bind both
// bridges at document creation so even a delayed first call keeps its old
// identity. Only the fresh document may acquire the next generation.
const workspace = ipcRenderer.invoke("workspace");
contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  board: {
    invoke: async (action, value) =>
      ipcRenderer.invoke("board", action, value, await workspace),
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
    onSource: (listener) => {
      const handler = (_event, id) => listener(id);
      ipcRenderer.on("board-source", handler);
      return () => ipcRenderer.removeListener("board-source", handler);
    },
  },
  store: async (method, value) => {
    return ipcRenderer.invoke("store", method, value, await workspace);
  },
  cloud: (action, value) => ipcRenderer.invoke("cloud", action, value),
  update: (action) => ipcRenderer.invoke("update", action),
  key: (action, value) => ipcRenderer.invoke("key", action, value),
  backup: (action) => ipcRenderer.invoke("backup", action),
  archive: (bytes, extension) =>
    ipcRenderer.invoke("archive", bytes, extension),
  office: (bytes, extension) => ipcRenderer.invoke("office", bytes, extension),
});
