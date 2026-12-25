import * as electron from "electron";
const { contextBridge, ipcRenderer } = electron;
contextBridge.exposeInMainWorld("grove", {
	invoke: (key: string, ...args: unknown[]) =>
		ipcRenderer.invoke("grove", key, ...args),
	on: (cb: (id: string, data?: string) => void) => {
		const listener = (_: unknown, id: string, data?: string) => cb(id, data);
		ipcRenderer.on("event", listener);
		return () => ipcRenderer.removeListener("event", listener);
	},
});
