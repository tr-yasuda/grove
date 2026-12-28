import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// The launcher creates a unique profile so the test never touches a real session.
import { app, dialog } from "electron";

// 静的 import が失敗すると Electron のエラーダイアログが CI で閉じられない。
function failStartup(error) {
  writeSync(2, "試験アプリの読み込みに失敗しました。\n");
  try {
    const detail =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeSync(2, `${detail}\n`);
  } catch {
    writeSync(2, "例外を文字列に変換できません。\n");
  }
  process.exit(1);
}
const { start } = await import("../out/desktop.js").catch(failStartup);
const { logger } = await import("../out/platform/logger.js").catch(failStartup);
if (typeof start !== "function")
  failStartup("desktop.js に start がありません。");
if (typeof logger?.info !== "function" || typeof logger?.error !== "function")
  failStartup("logger.js の logger を使用できません。");

const RENDERER_EXIT_TIMEOUT_MS = 15_000;
const tmp = process.env.GROVE_TEST_DIR;
assert(tmp && process.env.GROVE_FAKE === "1");
const crashPhase = ["crash", "recover"].includes(process.env.GROVE_PHASE);
const profile = join(tmp, crashPhase ? "recovery-profile" : "profile");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
void app.whenReady().then(async () => {
  try {
    const win = await start();
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code, true);
    const buttonByText = (text) =>
      `Array.from(document.querySelectorAll("button")).find(button => button.textContent === ${JSON.stringify(text)})`;
    const sinceReview = buttonByText("前回レビュー以降");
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
    if (crashPhase) {
      const { checkRecovery } = await import("./crash-journey.ts");
      win.focus();
      await checkRecovery({
        profileRoot: tmp,
        js,
        rpc,
        wait,
        wc,
        crash: process.env.GROVE_PHASE === "crash",
      });
      logger.info(
        "PASS 強制終了しても依頼文、未送信レビュー、未保存の編集が復元でき、古い承認は使えない",
      );
    } else if (process.env.GROVE_PHASE === "run") {
      assert.deepEqual(await rpc("list"), []);
      await wait("!!document.querySelector('[data-testid=repo]')");
      const s = await rpc("create", join(tmp, "repo"), "Desktop session");
      // A renderer bug must not archive the session via string coercion.
      await assert.rejects(rpc("archive", s.id, "false"), /引数が不正/);
      assert.equal((await rpc("list"))[0].archived, 0);
      await js("document.querySelector('.backdrop')?.click()");
      await wait(
        "document.querySelector('.canvas .blank')?.textContent.includes('選択した2つの版に差分はありません')",
      );
      const { rev: beforeStaging } = await rpc("inspect", s.id);
      const git = (...args) =>
        execFileSync("git", args, { cwd: s.cwd, encoding: "utf8" });
      writeFileSync(join(s.cwd, "main.ts"), "// old staged content\n");
      git("add", "main.ts");
      git("restore", "--source=HEAD", "--worktree", "main.ts");
      const refresh = () =>
        js("document.querySelector('[title=\"変更を再読み込み\"]').click()");
      await refresh();
      await wait(`document.querySelector('.work > output')?.getClientRects().length
        && document.querySelector('.work > output')?.textContent?.includes('ステージ済みの差分')
        && document.querySelector('.canvas .blank')?.textContent.includes('選択した2つの版に差分はありません')`);
      assert.match(git("diff", "--cached"), /\+\/\/ old staged content/);
      assert.equal((await rpc("inspect", s.id)).rev, beforeStaging);
      const switchLocale = async (locale, warning) => {
        await js("document.querySelector('[data-testid=settings]').click()");
        const languageSelector = 'select[aria-label="言語 / Language"]';
        await wait(
          `!!document.querySelector(${JSON.stringify(languageSelector)})`,
        );
        await Promise.all([
          once(wc, "did-finish-load", { signal: AbortSignal.timeout(5000) }),
          js(`(() => {
            const language = document.querySelector(${JSON.stringify(languageSelector)});
            language.value = ${JSON.stringify(locale)};
            language.dispatchEvent(new Event('change', { bubbles: true }));
          })()`),
        ]);
        await wait(`document.documentElement.lang === ${JSON.stringify(locale)}
          && document.querySelector('.sessions .selected')?.title === ${JSON.stringify(s.cwd)}
          && document.querySelector('.work > output')?.textContent.includes(${JSON.stringify(warning)})`);
      };
      await switchLocale("en", "Staged changes differ from the worktree.");
      const rendererUrl = wc.getURL();
      const otherFile = join(tmp, "other-page.html");
      writeFileSync(otherFile, "<title>Outside Grove</title>");
      for (const destination of [
        pathToFileURL(otherFile).href,
        "https://example.invalid/",
      ]) {
        const [[event]] = await Promise.all([
          once(wc, "will-navigate", { signal: AbortSignal.timeout(3000) }),
          js(`location.assign(${JSON.stringify(destination)})`),
        ]);
        assert.equal(event.url, destination);
        assert.equal(event.defaultPrevented, true);
        assert.equal(wc.getURL(), rendererUrl);
      }
      await switchLocale("ja", "ステージ済みの内容が作業ツリーと異なります。");
      logger.info(
        "PASS Electronの設定で言語を往復してもセッションは開いたままで、別のページへの移動は拒否する",
      );
      git("add", "main.ts");
      await refresh();
      await wait("!document.querySelector('.work > output')");
      assert.equal((await rpc("inspect", s.id)).rev, beforeStaging);
      logger.info(
        "PASS 作業ツリーの差分が空でも、ステージに残る差分の確認方法がレビューに表示される",
      );
      await rpc("run", s.id, "Create a greeting");
      await wait(
        "document.querySelector('.modified .view-lines')?.textContent.includes('Hi')",
      );
      await js(`${buttonByText("この版をレビュー済みにする")}.click()`);
      await wait(`!!${sinceReview}`);
      const { rev } = await rpc("inspect", s.id);
      await js("document.querySelector('[aria-label=プラグイン]').click()");
      const pluginButton = async (name) => {
        const button = `Array.from(document.querySelectorAll("dialog button")).find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
        await wait(`!!(${button})`);
        await js(`(${button}).click()`);
      };
      await pluginButton("Marketplace");
      await pluginButton("詳細");
      await pluginButton("インストール");
      await wait("!!document.querySelector('dialog form input[name=root]')");
      await js("document.querySelector('.backdrop').click()");
      await js("document.querySelector('[title=コマンドパレット]').click()");
      await wait(
        "document.activeElement?.matches('dialog [data-testid=search]')",
      );
      await wc.insertText("Change folders");
      const changeFolders = `Array.from(document.querySelectorAll('dialog [role=option]')).find(b=>b.textContent.includes('Change folders'))`;
      await wait(
        `document.activeElement.value === 'Change folders' && !!(${changeFolders}) && !document.querySelector('dialog [aria-busy=true]')`,
      );
      await js(`(${changeFolders}).click()`);
      await wait(
        "document.querySelector('dialog output')?.innerText === '. · 1'",
      );
      await js("document.querySelector('.backdrop').click()");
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
      const press = (keyCode, modifiers = []) => {
        wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
        wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
      };
      const type = (text) => {
        for (const keyCode of text) {
          wc.sendInputEvent({ type: "keyDown", keyCode });
          wc.sendInputEvent({ type: "char", keyCode });
          wc.sendInputEvent({ type: "keyUp", keyCode });
        }
      };
      type("pwd");
      press("Enter");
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
      logger.info("PASS 端末の出力が転送上限を何度超えても続きを表示できる");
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
      // With only two sessions, traversing in the wrong direction also passes.
      const middle = await rpc("create", join(tmp, "repo"), "Middle session");
      const other = await rpc("create", join(tmp, "repo"), "Other terminal");
      await wait("document.querySelectorAll('.sessions button').length === 3");
      assert.deepEqual(
        await js(
          "Array.from(document.querySelectorAll('.sessions button'), b => b.title)",
        ),
        [other.cwd, middle.cwd, s.cwd],
      );
      mkdirSync(join(s.cwd, "alpha"));
      mkdirSync(join(other.cwd, "beta"));
      const switchTo = async (target, reverse = false) => {
        press("Tab", reverse ? ["control", "shift"] : ["control"]);
        await wait(`document.querySelector('.sessions .selected')?.title === ${JSON.stringify(target.cwd)}
          && document.activeElement.matches('.xterm-helper-textarea')
          && document.activeElement.getClientRects().length > 0`);
      };
      await js(`window.streams = {};
        window.grove.on((id, data) => {
          if (data) window.streams[id] = (window.streams[id] ?? "") + data;
        }); void 0`);
      const finishPwd = async (session, suffix, folder = "") => {
        const path = join(session.cwd, folder);
        const marker = "done" + (folder || "root");
        type(suffix + " && echo " + marker);
        press("Enter");
        // Bash の Readline はコマンドのエコーと出力の間に貼り付けモード解除と CR を挟む。
        const endPaste = JSON.stringify("\x1b[?2004l\r");
        const lines = JSON.stringify("\r\n" + path + "\r\n" + marker + "\r\n");
        await wait(
          `window.streams[${JSON.stringify(session.id)}]?.replaceAll(${endPaste}, "").includes(${lines})`,
        );
        await wait(
          `document.activeElement.closest('.xterm').querySelector('.xterm-rows').textContent.includes(${JSON.stringify(path + marker)})`,
        );
      };
      // Leave separate unfinished commands in each shell. Neither half
      // should leak into the other session when focus changes.
      type("cd alpha");
      press("Enter");
      type("p");
      await switchTo(other);
      assert.equal(await js(`!!${sinceReview}`), false);
      // Focus can move before the new shell has attached and emitted its prompt.
      await wait(`!!window.streams[${JSON.stringify(other.id)}]`);
      await finishPwd(other, "pwd");
      type("cd beta");
      press("Enter");
      type("pw");
      await switchTo(s, true);
      await finishPwd(s, "wd", "alpha");
      await switchTo(other);
      await finishPwd(other, "d", "beta");
      await switchTo(s, true);
      const streams = await js("window.streams");
      assert.match(streams[s.id], /cd alpha/);
      assert.doesNotMatch(streams[s.id], /cd beta/);
      assert.match(streams[other.id], /cd beta/);
      assert.doesNotMatch(streams[other.id], /cd alpha/);
      assert(!streams[s.id].includes(other.cwd));
      assert(!streams[other.id].includes(s.cwd));
      if (process.platform === "darwin") {
        // The launchers set SHELL=/bin/sh. The middle session has no PTY yet.
        const checkShell = async (id, expected) => {
          await rpc("input", id, 'printf "grove-shell=%s\\n" "${0##*/}"\r');
          await wait(
            `window.streams[${JSON.stringify(id)}]?.includes("grove-shell=${expected}\\r\\n")`,
          );
        };
        await checkShell(s.id, "sh");
        const previous = process.env.ZDOTDIR;
        try {
          process.env.ZDOTDIR = tmp;
          delete process.env.SHELL;
          await rpc("terminal", middle.id, 80, 24);
          await checkShell(middle.id, "zsh");
        } finally {
          process.env.SHELL = "/bin/sh";
          if (previous === undefined) delete process.env.ZDOTDIR;
          else process.env.ZDOTDIR = previous;
        }
        logger.info("PASS SHELL の指定を優先し、未設定時は zsh を起動する");
      }
      await js("document.querySelector('[data-testid=settings]').click()");
      await wait(
        "!!document.querySelector('select[aria-label=\"言語 / Language\"]')",
      );
      await js(`(() => {
        const language = document.querySelector('select[aria-label="言語 / Language"]');
        language.value = "en";
        language.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await wait(
        "document.querySelector('.dialog')?.textContent.includes('次回起動時')",
      );
      assert.equal(await js("document.documentElement.lang"), "ja");
      assert.equal(await js("localStorage.getItem('grove.locale')"), "en");
      await rpc(
        "input",
        other.id,
        `awk 'BEGIN { for (i=0; i<131072; i++) print "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"; print "finished-" i }'\r`,
      );
      await wait(
        `window.streams[${JSON.stringify(other.id)}].includes("finished-131072")`,
      );
      await wait(
        "Array.from(document.querySelectorAll('.xterm-rows')).some(rows => rows.textContent.includes('donealpha'))",
      );
      logger.info("PASS 言語変更後も端末の表示と非表示の端末の出力が保たれる");
      logger.info(
        "PASS Ctrl+TabとCtrl+Shift+Tabで切り替えても各端末の作業ディレクトリと入力途中のコマンドが残る",
      );
      logger.info(
        "PASS Electronの画面からpreloadとIPCを介してworktree、Codexの代替プロセス、Monaco、レビュー、端末を操作できる",
      );
    } else {
      await js("document.querySelector('[aria-label=Plugins]').click()");
      await wait("!!document.querySelector('dialog form input[name=root]')");
      await js("document.querySelector('.backdrop').click()");
      const s = (await rpc("list")).find(
        (row) => row.name === "Desktop session",
      );
      assert(s);
      await wait(
        `document.querySelector('.sessions .selected')?.title === ${JSON.stringify(s.cwd)}`,
      );
      assert.equal(await js("document.documentElement.lang"), "en");
      assert.equal(s.state, "completed");
      const d = await rpc("detail", s.id);
      assert(d.notes[0].sent > 0);
      await wait(
        "document.querySelector('.modified .view-lines')?.textContent.includes('world!')",
      );
      await js(`${buttonByText("Since last review")}.click()`);
      await wait(
        "document.querySelector('.original .view-lines')?.textContent.includes('Hi')",
      );
      logger.info(
        "PASS Electronを再起動するとSQLiteに保存したセッションとレビュー済みの差分が復元される",
      );
      const crashPrompts = [];
      dialog.showMessageBoxSync = (_parent, options) => {
        crashPrompts.push(options);
        return 1;
      };
      const rendererPid = wc.getOSProcessId();
      assert(Number.isInteger(rendererPid) && rendererPid > 1);
      assert.notEqual(rendererPid, process.pid);
      assert.equal(
        app.getAppMetrics().find(({ pid }) => pid === rendererPid)?.type,
        "Tab",
        "テストウィンドウのレンダラープロセスを確認できません。",
      );
      const signal = AbortSignal.timeout(RENDERER_EXIT_TIMEOUT_MS);
      const shutdown = Promise.all([
        once(wc, "render-process-gone", { signal }),
        once(win, "closed", { signal }),
      ]);
      // forcefullyCrashRenderer() がコアダンプで止まる Linux 環境でも、レンダラー終了後の処理を検査する。
      process.kill(rendererPid, "SIGKILL");
      const [[, details]] = await shutdown;
      assert.equal(details.reason, "killed");
      assert.equal(crashPrompts.length, 1);
      assert.equal(crashPrompts[0].type, "error");
      assert.equal(crashPrompts[0].cancelId, 0);
      assert.match(crashPrompts[0].buttons[1], /閉じる|Close/);
      logger.info("PASS レンダラーの異常終了後にウィンドウを閉じられる");
      return;
    }
    win.close();
  } catch (e) {
    logger.error(e);
    app.exit(1);
  }
});
