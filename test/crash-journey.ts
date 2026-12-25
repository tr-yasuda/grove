import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WebContents } from "electron";
import type { call } from "../ui/shared/bridge.ts";

type Desktop = {
  profileRoot: string;
  wc: WebContents;
  js: (expression: string) => Promise<unknown>;
  wait: (expression: string) => Promise<void>;
  rpc: typeof call;
  crash: boolean;
};

export async function checkRecovery({
  profileRoot,
  wc,
  js,
  wait,
  rpc,
  crash,
}: Desktop) {
  const first = {
    name: "作業の復旧",
    prompt: "この依頼はまだ送信しない",
    comment: "挨拶を日本語に変更",
    edit: "// 調査中",
  };
  const second = {
    name: "並行作業の復旧",
    prompt: "テストの追加を検討中",
    comment: "挨拶をドイツ語に変更",
    edit: "// 作業中",
  };
  const original = "// base\n";
  const marker = join(profileRoot, "pending.json");
  const focusPrompt = 'document.querySelector("[data-testid=prompt]")';

  async function openMain() {
    await js(
      "Array.from(document.querySelectorAll('.tabs button')).find(b=>b.textContent==='ファイル').click()",
    );
    await wait("!!document.querySelector('[title=\"main.ts\"]')");
    await js("document.querySelector('[title=\"main.ts\"]').click()");
  }
  async function switchTo(cwd: string, dirty: boolean) {
    const button = `Array.from(document.querySelectorAll('.sessions button')).find(button => button.title === ${JSON.stringify(cwd)})`;
    await wait("!!" + button);
    if (dirty) {
      // Automate only the native confirmation. The switch still goes through the session button.
      const message =
        await js(`(()=>{const confirm = window.confirm; let message;
try {window.confirm = text=>{message=text;return true};${button}.click();return message;}
finally {window.confirm=confirm;}})()`);
      assert.match(String(message), /未保存の変更/);
    } else await js(button + ".click()");
    await wait(
      `document.querySelector('.sessions .selected')?.title === ${JSON.stringify(cwd)}`,
    );
  }
  async function prepare(
    { name, prompt, comment, edit }: typeof first,
    initial: boolean,
  ) {
    const session = await rpc("create", join(profileRoot, "repo"), name);
    if (initial) {
      await js("document.querySelector('.backdrop')?.click()");
      await wait(
        `document.querySelector('.sessions .selected')?.title === ${JSON.stringify(session.cwd)}`,
      );
    } else await switchTo(session.cwd, true);
    await rpc("run", session.id, "Create a greeting");
    await wait(
      "document.querySelector('.modified .view-lines')?.textContent.includes('Hi')",
    );
    const { rev } = await rpc("inspect", session.id);
    await rpc("note", session.id, {
      path: "hello.ts",
      oldPath: "hello.ts",
      base: session.base,
      target: rev,
      side: "new",
      start: 1,
      end: 1,
      code: 'export const greeting = "Hi"',
      text: comment,
    });
    await wait(
      "!!document.querySelector('[data-testid=submit-review]:enabled')",
    );

    await openMain();
    await wait(
      "document.querySelector('.gc-host .view-line')?.textContent.includes('base') && document.querySelector('.gc-bar')?.textContent.includes('保存済み')",
    );
    await rpc("run", session.id, "approval");
    await wait(
      "document.querySelector('.ask')?.textContent.includes('npm test')",
    );
    const firstLine = (await js(
      "(()=>{const box=document.querySelector('.gc-host .view-line').getBoundingClientRect();return {x:Math.round(box.left+2),y:Math.round(box.top+box.height/2)}})()",
    )) as { x: number; y: number };
    for (const type of ["mouseDown", "mouseUp"] as const)
      wc.sendInputEvent({ type, ...firstLine, button: "left", clickCount: 1 });
    await wait("!!document.activeElement.closest('.gc-host')");
    wc.sendInputEvent({ type: "keyDown", keyCode: "Home" });
    wc.sendInputEvent({ type: "keyUp", keyCode: "Home" });
    for (const letter of edit)
      wc.sendInputEvent({ type: "char", keyCode: letter });
    await wait(
      "document.querySelector('.gc-bar')?.textContent.includes('未保存・下書きあり')",
    );
    await js(focusPrompt + ".focus()");
    await wc.insertText(prompt);
    await wait(focusPrompt + ".value===" + JSON.stringify(prompt));
    await wait(
      "JSON.parse(localStorage.getItem('draft" +
        session.id +
        "'))===" +
        JSON.stringify(prompt),
    );
    const { asks, notes } = await rpc("detail", session.id);
    assert.equal(asks.length, 1);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].delivery, "draft");
    assert.equal(notes[0].text, comment);
    assert.equal(readFileSync(join(session.cwd, "main.ts"), "utf8"), original);

    return { id: session.id, request: asks[0].id, notes };
  }
  if (crash) {
    await wait("!!document.querySelector('[data-testid=repo]')");
    const previous = await prepare(first, true);
    const active = await prepare(second, false);
    assert.notEqual(previous.id, active.id);
    assert.notEqual(previous.request, active.request);
    writeFileSync(marker, JSON.stringify({ previous, active }));
    process.kill(process.pid, "SIGKILL");
    assert.fail("強制終了できませんでした");
  }
  type Witness = Awaited<ReturnType<typeof prepare>>;
  const { previous, active }: { previous: Witness; active: Witness } =
    JSON.parse(readFileSync(marker, "utf8"));
  const sessions = await rpc("list");
  assert.equal(sessions.length, 2);
  async function recover(
    witness: Witness,
    { prompt, comment, edit }: typeof first,
    initial: boolean,
  ) {
    const restored = sessions.find((session) => session.id === witness.id);
    assert(restored);
    assert.equal(restored.state, "interrupted");
    const detail = await rpc("detail", restored.id);
    assert.deepEqual(detail.asks, []);
    assert.deepEqual(detail.notes, witness.notes);
    assert.deepEqual(
      detail.events
        .filter((event) => event.kind === "user")
        .map((event) => event.text),
      ["Create a greeting", "approval"],
    );
    await assert.rejects(
      rpc("answer", restored.id, witness.request, "accept"),
      /期限が切れ/,
    );
    assert.ok(
      !(await rpc("detail", restored.id)).events.some(
        (event) => event.kind === "decision",
      ),
    );

    if (initial)
      await wait(
        `document.querySelector('.sessions .selected')?.title === ${JSON.stringify(restored.cwd)}`,
      );
    else {
      await switchTo(restored.cwd, false);
      // Only the selected session's file opens automatically after restart.
      await openMain();
    }
    await wait(
      "document.querySelector('[data-testid=note]')?.textContent.includes(" +
        JSON.stringify(comment) +
        ")",
    );
    assert.equal(await js(focusPrompt + ".value"), prompt);
    await wait(
      "document.querySelector('.recovery textarea')?.value===(" +
        JSON.stringify(edit + original) +
        ")",
    );
    assert.equal(readFileSync(join(restored.cwd, "main.ts"), "utf8"), original);
    await js("document.querySelector('.recovery button').click()");
    await wait(
      `document.querySelector('.gc-host .view-line')?.textContent.includes(${JSON.stringify(edit.replace("// ", ""))})`,
    );
    await js("document.querySelector('.gc-bar button:last-child').click()");
    await wait(
      "document.querySelector('.gc-bar')?.textContent.includes('保存済み')",
    );
    assert.equal(
      readFileSync(join(restored.cwd, "main.ts"), "utf8"),
      edit + original,
    );

    return restored.cwd;
  }
  const secondCwd = await recover(active, second, true);
  const firstCwd = await recover(previous, first, false);
  assert.notEqual(secondCwd, firstCwd);
  assert.equal(
    readFileSync(join(secondCwd, "main.ts"), "utf8"),
    second.edit + original,
  );
  assert.equal(
    readFileSync(join(profileRoot, "repo", "main.ts"), "utf8"),
    original,
  );
}
