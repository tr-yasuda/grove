import { acquireProfile } from "./persistence/lease.ts";
import { Shells } from "./modules/terminal/shell.ts";
import { app, BrowserWindow, ipcMain, dialog, Menu } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { Service } from "./service.ts";

export async function start() {
	const unlock = acquireProfile(
		join(app.getPath("userData"), "grove.lock.sqlite"),
	);
	if (!unlock)
		throw Error("このプロファイルは別の Grove ウィンドウで開いています。");
	app.once("quit", unlock);
	const win = new BrowserWindow({
		title: "Grove",
		width: 1540,
		height: 960,
		minWidth: 1020,
		minHeight: 660,
		backgroundColor: "#101312",
		autoHideMenuBar: true,
		webPreferences: {
			preload: join(import.meta.dirname, "preload.cjs"),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
		},
	});
	const url = pathToFileURL(
		join(import.meta.dirname, "../dist/index.html"),
	).href;
	const wc = win.webContents;
	wc.on("will-prevent-unload", (e) => {
		if (
			dialog.showMessageBoxSync(win, {
				type: "warning",
				message:
					"未保存の変更があります。最後の入力は下書きに残らない場合があります。",
				buttons: ["作業に戻る", "保存せずに離れる"],
				defaultId: 0,
				cancelId: 0,
			}) === 1
		)
			e.preventDefault();
	});
	wc.on("context-menu", (_, p) => {
		if (!p.isEditable && !p.selectionText) return;
		Menu.buildFromTemplate(
			p.isEditable
				? [
						{ role: "undo" },
						{ role: "redo" },
						{ type: "separator" },
						{ role: "cut" },
						{ role: "copy" },
						{ role: "paste" },
						{ role: "selectAll" },
					]
				: [{ role: "copy" }],
		).popup({ window: win });
	});
	wc.setWindowOpenHandler(() => ({ action: "deny" }));
	wc.on("will-navigate", (e) => e.preventDefault());
	wc.session.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
	const send = (id: string, data?: string) => {
		if (!win.isDestroyed()) wc.send("event", id, data);
	};
	const service = new Service(
		join(app.getPath("userData"), "grove.sqlite"),
		(id) => send(id),
	);
	const terminals = new Shells(service.store, send);
	const handlers = {
		...service.api,
		choose: async () =>
			(
				await dialog.showOpenDialog(win, {
					title: "Git リポジトリを選択",
					buttonLabel: "選択",
					properties: ["openDirectory"],
				})
			).filePaths[0],
		terminal: terminals.attach.bind(terminals),
		input: terminals.input.bind(terminals),
	};
	const pendingMutations = new Set<Promise<unknown>>();
	ipcMain.handle("grove", (event, key: string, ...args: unknown[]) => {
		if (
			event.senderFrame !== wc.mainFrame ||
			event.senderFrame.url !== url ||
			!Object.hasOwn(handlers, key)
		)
			throw Error("無効なリクエストです。");
		const result = Reflect.apply(
			handlers[key as keyof typeof handlers],
			handlers,
			args,
		);
		if (
			(key === "write" || key === "create" || key === "inspect") &&
			result instanceof Promise
		) {
			pendingMutations.add(result);
			const release = () => pendingMutations.delete(result);
			void result.then(release, release);
		}
		return result;
	});
	let confirmedCrashClose = false;
	win.on("close", (e) => {
		if (
			!confirmedCrashClose &&
			service.tasks.size &&
			dialog.showMessageBoxSync(win, {
				type: "warning",
				message: "実行中のタスクを中断して終了しますか？",
				buttons: ["作業に戻る", "中断して終了"],
				defaultId: 0,
				cancelId: 0,
			}) !== 1
		)
			e.preventDefault();
	});
	wc.on("render-process-gone", (_, details) => {
		if (win.isDestroyed() || details.reason === "clean-exit") return;
		const hasRunningTasks = service.tasks.size > 0;
		const choice = dialog.showMessageBoxSync(win, {
			type: "error",
			message: hasRunningTasks
				? "表示プロセスが終了しました。実行中のタスクは継続しています。"
				: "表示プロセスが終了しました。",
			buttons: [
				"画面を再読み込み",
				hasRunningTasks ? "中断して終了" : "閉じる",
			],
			defaultId: 0,
			cancelId: 0,
		});
		if (choice === 0) void win.loadURL(url);
		else {
			// The recovery prompt already confirmed interruption. A second dialog
			// could strand the user in a window whose renderer no longer exists.
			confirmedCrashClose = true;
			win.close();
		}
	});
	// Keep the profile lease until pending file operations and the final log commit finish.
	let draining = false;
	app.on("before-quit", (e) => {
		if (draining || !win.isDestroyed()) {
			e.preventDefault();
			if (!draining) win.close();
		}
	});
	app.on("window-all-closed", () => {});
	win.on("closed", () => {
		draining = true;
		terminals.close();
		void Promise.allSettled([service.shutdown(), ...pendingMutations]).then(
			() => {
				service.store.db.close();
				draining = false;
				app.quit();
			},
		);
	});
	await win.loadURL(url);
	return win;
}
