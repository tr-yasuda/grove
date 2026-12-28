import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { app, ipcMain } from "electron";
import { loadTestApp } from "./loadTestApp.mjs";

const { start, logger } = await loadTestApp();

const {
  GROVE_TEST_DIR: scratch,
  GROVE_PHASE: phase,
  GROVE_ACCEPTED: accepted,
  GROVE_PROMPT_RECOVERY_SCREENSHOTS: screenshots,
  GROVE_PROMPT_RECOVERY_LOCALE: locale,
} = process.env;
assert(scratch && process.env.GROVE_FAKE === "1");
const profile = join(scratch, "receipt-profile-" + accepted + "-" + locale);
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const prompt = "この依頼は一度だけ受け付ける";
const field = 'document.querySelector("[data-testid=prompt]")';
const send = 'document.querySelector("[data-testid=send]")';
let unexpectedSends = 0;

const installHandler = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, callback) =>
  installHandler(channel, async (event, ...args) => {
    if (args[0] === "submitPrompt") {
      assert.equal(args[2], prompt);
      if (phase !== "crash") unexpectedSends++;
      else {
        if (accepted === "1") await callback(event, ...args);
        process.kill(process.pid, "SIGKILL");
      }
    }
    return callback(event, ...args);
  });

void app.whenReady().then(async () => {
  try {
    const win = await start();
    win.focus();
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code, true);
    async function wait(code) {
      for (let attempt = 0; attempt < 150; attempt++) {
        if (await js(code)) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("Timed out " + code);
    }
    const rpc = (...args) =>
      js(`window.grove.invoke(...${JSON.stringify(args)})`);
    if (phase === "crash") {
      await wait("!!document.querySelector('[data-testid=repo]')");
      await rpc("create", join(scratch, "repo"), "送信応答を失う");
      await js("document.querySelector('.backdrop')?.click()");
      await wait(`${field}?.readOnly === false`);
      await js(field + ".focus()");
      await wc.insertText(prompt);
      await wait(
        `${field}?.value === ${JSON.stringify(prompt)} && ${field}.dataset.draftSaveState === 'saved'`,
      );
      await js(send + ".click()");
      await wait("false");
    }
    const [session] = await rpc("list");
    assert.ok(session);
    await wait(
      accepted === "1"
        ? `${field}?.value === '' && ${field}?.dataset.draftSaveState === 'saved'`
        : `${field}?.value === ${JSON.stringify(prompt)} && ${field}?.dataset.draftSaveState === 'deliveryUnknown'`,
    );
    assert.equal(await js(send + ".disabled"), true);
    assert.equal(
      (await rpc("detail", session.id)).events.filter(
        ({ kind }) => kind === "user",
      ).length,
      Number(accepted),
    );
    if (accepted === "0") {
      const english = locale === "en";
      if (english) {
        await js("localStorage.setItem('grove.locale', 'en')");
        const reloaded = once(wc, "did-finish-load", {
          signal: AbortSignal.timeout(10000),
        });
        wc.reload();
        await reloaded;
      }
      await wait(
        `document.documentElement.lang === ${JSON.stringify(locale)} &&
          ${field}?.dataset.draftSaveState === 'deliveryUnknown' &&
          document.querySelector('[role=alert]')?.textContent.includes(${JSON.stringify(
            english ? "no acceptance record" : "受付記録が見つかりません",
          )})`,
      );
      assert.equal(await js(field + ".readOnly"), true);
      assert.equal(await js(send + ".disabled"), true);
      const historyCount = async () =>
        (await rpc("detail", session.id)).events.filter(
          ({ kind }) => kind === "user",
        ).length;
      const settled = () =>
        wait(
          `document.querySelector('.canvas .blank')?.textContent === ${JSON.stringify(
            english
              ? "No differences between the selected versions"
              : "選択した2つの版に差分はありません",
          )} && !document.querySelector("footer.bar output")`,
        );
      assert.equal(await historyCount(), 0);
      if (screenshots) {
        await settled();
        writeFileSync(
          screenshots + "-" + locale + "-locked.png",
          (await wc.capturePage()).toPNG(),
        );
      }
      const restore = english
        ? "Restore after checking"
        : "確認して下書きを戻す";
      await js(`Array.from(document.querySelectorAll('button')).find(
        button => button.textContent === ${JSON.stringify(restore)}
      ).click()`);
      await wait(
        `${field}?.dataset.draftSaveState === 'saved' && ${send}?.disabled === false`,
      );
      assert.equal(await js(field + ".value"), prompt);
      assert.equal(await js(field + ".readOnly"), false);
      assert.equal(await js("document.activeElement === " + field), true);
      assert.equal(await historyCount(), 0);
      if (screenshots) {
        await settled();
        assert.equal(await js("document.activeElement === " + field), true);
        writeFileSync(
          screenshots + "-" + locale + "-restored.png",
          (await wc.capturePage()).toPNG(),
        );
      }
    }
    assert.equal(unexpectedSends, 0);
    logger.info(
      accepted === "1"
        ? "PASS 受付後に応答を受け取れず終了しても本文は復活しない"
        : "PASS 受付前に終了すると履歴の確認と選択まで再送しない",
    );
    app.quit();
  } catch (error) {
    logger.error(error);
    app.exit(1);
  }
});
