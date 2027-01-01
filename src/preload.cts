import * as electron from "electron";
const { contextBridge, ipcRenderer } = electron;
contextBridge.exposeInMainWorld("grove", {
  selectedBinaryVersion: async (file: File) => {
    const path = electron.webUtils.getPathForFile(file);
    if (!path) return;
    const version: unknown = await ipcRenderer.invoke(
      "verify-selected-binary",
      path,
      file.size,
    );
    return typeof version === "string" ? version : undefined;
  },
  flushDraftStorage: () => ipcRenderer.invoke("grove", "flushDraftStorage"),
  reloadRenderer: () => ipcRenderer.invoke("grove", "reloadRenderer"),
  invoke: (key: string, ...args: unknown[]) =>
    ipcRenderer.invoke("grove", key, ...args),
  onDesktopOpen: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("desktop-open", listener);
    return () => ipcRenderer.removeListener("desktop-open", listener);
  },
  on: (cb: (id: string, data?: string, drainToken?: string) => void) => {
    const listener = (
      _: unknown,
      id: string,
      data?: string,
      drainToken?: string,
    ) => cb(id, data, drainToken);
    ipcRenderer.on("event", listener);
    return () => ipcRenderer.removeListener("event", listener);
  },
});

// The renderer applies its saved language before DOMContentLoaded. Keep the
// last choice in the main process so crash recovery works without a renderer.
window.addEventListener(
  "DOMContentLoaded",
  () => {
    void ipcRenderer.invoke(
      "grove",
      "setDialogLanguage",
      document.documentElement.lang === "en" ? "en" : "ja",
    );
  },
  { once: true },
);
