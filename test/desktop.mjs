import assert from "node:assert/strict";
import { join } from "node:path";
// The launcher creates a unique profile so the test never touches a real session.
import { app, dialog } from "electron";
import { start } from "../out/desktop.js";
import { logger } from "../out/platform/logger.js";

const tmp = process.env.GROVE_TEST_DIR;
assert(tmp && process.env.GROVE_FAKE === "1");
app.setPath("userData", join(tmp, "profile"));
void app.whenReady().then(async () => {
	try {
		const win = await start();
		const wc = win.webContents;
		const js = (code) => wc.executeJavaScript(code, true);
		const rpc = (...args) =>
			js(`window.grove.invoke(...${JSON.stringify(args)})`);
		const wait = async (expr) => {
			for (let n = 0; n < 150; n++) {
				if (await js(expr)) return;
				await new Promise((r) => setTimeout(r, 100));
			}
			throw Error(
				`Timed out: ${expr}\n${await js("document.body.innerText.slice(0,1200)")}`,
			);
		};
		assert.equal(await js("typeof require"), "undefined");
		if (process.env.GROVE_PHASE === "run") {
			assert.deepEqual(await rpc("list"), []);
			await wait("!!document.querySelector('[data-testid=repo]')");
			const s = await rpc("create", join(tmp, "repo"), "Desktop session");
			// A renderer bug must not archive the session via string coercion.
			await assert.rejects(rpc("archive", s.id, "false"), /引数が不正/);
			assert.equal((await rpc("list"))[0].archived, 0);
			await js("document.querySelector('.backdrop')?.click()");
			await rpc("run", s.id, "Create a greeting");
			await wait(
				"document.querySelector('.modified .view-lines')?.textContent.includes('Hi')",
			);
			const { rev } = await rpc("inspect", s.id);
			await rpc("note", s.id, {
				path: "hello.ts",
				oldPath: "hello.ts",
				base: s.base,
				target: rev,
				side: "new",
				start: 1,
				end: 1,
				code: 'export const greeting = "Hi"',
				text: "Expand greeting",
			});
			await wait(
				"!!document.querySelector('[data-testid=submit-review]:enabled')",
			);
			await js("document.querySelector('[data-testid=submit-review]').click()");
			await wait(
				"document.querySelector('.modified .view-lines')?.textContent.includes('world!')",
			);
			await js(
				"window.output='';window.grove.on((id,data)=>{if(data)window.output+=data});document.querySelector('[title=\"ターミナルの表示切り替え\"]').click()",
			);
			win.focus();
			await wait("document.activeElement.matches('.xterm-helper-textarea')");
			// Use real Chromium key events. No direct PTY setup or input over IPC.
			for (const keyCode of "pwd") {
				wc.sendInputEvent({ type: "keyDown", keyCode });
				wc.sendInputEvent({ type: "char", keyCode });
				wc.sendInputEvent({ type: "keyUp", keyCode });
			}
			wc.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
			wc.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
			await wait(`window.output.includes(${JSON.stringify(s.cwd)})`);
			await wait(
				`document.querySelector('.xterm-rows').textContent.includes(${JSON.stringify(s.cwd)})`,
			);
			// Cross multiple xterm parser windows. The end marker must be parsed
			// after the burst, rather than matched in the echoed command.
			await js(
				"window.drainCount=0;window.grove.on((id,data,token)=>{if(token)window.drainCount++});void 0",
			);
			await rpc(
				"input",
				s.id,
				'awk \'BEGIN { for (i=0; i<12000; i++) print i, "0123456789abcdef0123456789abcdef0123456789abcdef"; print "parsed-" i }\'\r',
			);
			await wait(
				"window.drainCount>=4 && document.querySelector('.xterm-rows').textContent.includes('parsed-12000')",
			);
			logger.info("PASS terminal stream through multiple output windows");
			for (const size of [0, -1, 1.5, 4097]) {
				await assert.rejects(
					rpc("terminal", s.id, size, 24),
					/無効なターミナルサイズ/,
				);
				await assert.rejects(
					rpc("terminal", s.id, 80, size),
					/無効なターミナルサイズ/,
				);
			}
			logger.info(
				"PASS Electron renderer, preload, IPC, worktree, Codex fixture, Monaco, review and PTY",
			);
		} else {
			const [s] = await rpc("list");
			assert.equal(s.state, "completed");
			const d = await rpc("detail", s.id);
			assert(d.notes[0].sent > 0);
			await wait(
				"document.querySelector('.modified .view-lines')?.textContent.includes('world!')",
			);
			logger.info("PASS Electron restart, SQLite and reviewed diff");
			// Only automate the user's native dialog choice. Let Electron actually
			// lose the renderer and require shutdown through the normal close path.
			let crashPrompts = 0;
			dialog.showMessageBoxSync = (_parent, options) => {
				assert.equal(options.type, "error");
				assert.equal(options.cancelId, 0);
				assert.match(options.buttons[1], /閉じる|Close/);
				crashPrompts++;
				return 1;
			};
			win.once("closed", () => {
				assert.equal(crashPrompts, 1);
				logger.info("PASS renderer crash closed the window");
			});
			wc.forcefullyCrashRenderer();
			return;
		}
		win.close();
	} catch (e) {
		logger.error(e);
		app.exit(1);
	}
});
