import type { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { start } from "./desktop.ts";
import { acquireProfile } from "./persistence/lease.ts";

const desktop = vi.hoisted(() => ({
	choose: vi.fn<() => number>(),
	handle: vi.fn(),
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
		ipcMain: { handle: desktop.handle },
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

it("warns on close when a completed turn is only held in memory", async () => {
	const { Service } = await import("./service.ts");
	const pending = vi
		.spyOn(Service.prototype, "hasPendingOutcomes", "get")
		.mockReturnValue(true);
	const directory = mkdtempSync(join(tmpdir(), "grove-pending-"));
	desktop.userData.mockReturnValue(directory);
	desktop.choose.mockReturnValueOnce(0);
	desktop.quit.mockClear();
	const window = await start();
	try {
		const preventDefault = vi.fn();
		window.emit("close", { preventDefault });
		expect(preventDefault).toHaveBeenCalledOnce();
		expect(desktop.choose).toHaveBeenLastCalledWith(
			window,
			expect.objectContaining({
				detail: expect.stringContaining("未保存の実行結果"),
				cancelId: 0,
			}),
		);
	} finally {
		pending.mockRestore();
		window.close();
		await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
		rmSync(directory, { recursive: true, force: true });
	}
});

it("keeps the lease and offers a localized save retry for failures first discovered after close", async () => {
	const { Service } = await import("./service.ts");
	const directory = mkdtempSync(join(tmpdir(), "grove-drain-"));
	desktop.userData.mockReturnValue(directory);
	desktop.quit.mockClear();
	desktop.choose.mockClear().mockReturnValueOnce(0).mockReturnValue(1);
	const window = await start();
	const renderer = window.webContents;
	Object.assign(renderer, {
		mainFrame: { url: desktop.load.mock.lastCall?.[0] },
	});
	const dispatch = desktop.handle.mock.lastCall?.[1];
	dispatch({ senderFrame: renderer.mainFrame }, "setDialogLanguage", "en");
	let unsaved = false;
	const pending = vi
		.spyOn(Service.prototype, "hasPendingOutcomes", "get")
		.mockImplementation(() => unsaved);
	const shutdown = vi
		.spyOn(Service.prototype, "shutdown")
		.mockImplementation(async () => {
			unsaved = true;
		});
	let locked = false;
	const retry = vi
		.spyOn(Service.prototype, "retryAfterShutdown")
		.mockImplementation(() => {
			unsaved = false;
			const release = acquireProfile(join(directory, "grove.lock.sqlite"));
			locked = !release;
			release?.();
		});
	try {
		window.emit("close", { preventDefault: vi.fn() });
		expect(desktop.choose).not.toHaveBeenCalled();
		window.close();
		await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
		expect(desktop.choose).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				buttons: ["Retry save", "Quit without saving"],
				cancelId: 0,
			}),
		);
		expect(retry).toHaveBeenCalledOnce();
		expect(locked).toBe(true);
	} finally {
		pending.mockRestore();
		shutdown.mockRestore();
		retry.mockRestore();
		rmSync(directory, { recursive: true, force: true });
	}
});
