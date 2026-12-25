import type { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { start } from "./desktop.ts";
import { acquireProfile } from "./persistence/lease.ts";

const desktop = vi.hoisted(() => ({
	choose: vi.fn<() => number>(),
	userData: vi.fn<() => string>(),
	load: vi.fn(),
	close: vi.fn(),
	quit: vi.fn(),
}));

vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	const app = Object.assign(new EventEmitter(), {
		getPath: desktop.userData,
		quit() {
			app.emit("quit");
			desktop.quit();
		},
	});
	return {
		app,
		ipcMain: { handle: vi.fn() },
		dialog: { showMessageBoxSync: desktop.choose },
		Menu: {},
		BrowserWindow: class extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), {
				session: { setPermissionRequestHandler: vi.fn() },
				setWindowOpenHandler: vi.fn(),
			});
			isDestroyed() {
				return false;
			}
			loadURL = desktop.load;
			close() {
				desktop.close();
				this.emit("closed");
			}
		},
	};
});
it("reloads the same renderer or drains and releases its profile when the user chooses Close after a crash", async () => {
	const directory = mkdtempSync(join(tmpdir(), "grove-renderer-"));
	desktop.userData.mockReturnValue(directory);
	desktop.choose.mockReturnValueOnce(0).mockReturnValueOnce(1);
	const window = await start();
	try {
		const renderer: EventEmitter = window.webContents;
		renderer.emit("render-process-gone", {}, { reason: "clean-exit" });
		expect(desktop.choose).not.toHaveBeenCalled();
		renderer.emit("render-process-gone", {}, { reason: "crashed" });
		expect(desktop.load).toHaveBeenCalledTimes(2);
		expect(desktop.load.mock.calls[1]).toEqual(desktop.load.mock.calls[0]);
		expect(desktop.close).not.toHaveBeenCalled();
		renderer.emit("render-process-gone", {}, { reason: "oom" });
		expect(desktop.close).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
		const release = acquireProfile(join(directory, "grove.lock.sqlite"));
		expect(release).toBeDefined();
		release?.();
	} finally {
		if (!desktop.close.mock.calls.length) window.close();
		await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
		rmSync(directory, { recursive: true, force: true });
	}
});
