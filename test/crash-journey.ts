import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WebContents } from "electron";
import { recoveryObservations } from "../specs/recovery.ts";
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
  const state = 'document.querySelector("[data-testid=state]")';
  const sendButton = 'document.querySelector("[data-testid=send]")';

  function press(
    keyCode: string,
    modifiers: ("alt" | "shift" | "control")[] = [],
  ) {
    wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  }
  async function focusEditorLine(editor: "diff" | "file") {
    const box = (await js(
      editor === "diff"
        ? "document.querySelector('.modified .view-lines .view-line').getBoundingClientRect().toJSON()"
        : "document.querySelector('.gc-host .view-line').getBoundingClientRect().toJSON()",
    )) as DOMRect;
    for (const type of ["mouseDown", "mouseUp"] as const)
      wc.sendInputEvent({
        type,
        x: Math.round(box.left + 2),
        y: Math.round(box.top + box.height / 2),
        button: "left",
        clickCount: 1,
      });
  }
  async function createSession(name: string) {
    await wait("!!document.querySelector('[data-testid=repo]')");
    await js("document.querySelector('[data-testid=repo]').select()");
    await wc.insertText(join(profileRoot, "repo"));
    await js("document.querySelector('#sessionName').select()");
    await wc.insertText(name);
    await js("document.querySelector('[data-testid=create]').click()");
    await wait(
      `document.querySelector('.sessions [aria-current=true]')?.innerText.includes(${JSON.stringify(name)})`,
    );
    const session = (await rpc("list")).find(
      (session) => session.name === name,
    );
    assert.ok(session);
    return session;
  }
  async function insertPrompt(text: string) {
    await wait(`${focusPrompt}?.readOnly === false`);
    await js(focusPrompt + ".focus()");
    await wc.insertText(text);
    await wait(`${focusPrompt}.value === ${JSON.stringify(text)}`);
  }
  async function sendPrompt(text: string) {
    await insertPrompt(text);
    await wait(`${sendButton}?.disabled === false`);
    await js(sendButton + ".click()");
  }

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
    session: Awaited<ReturnType<typeof createSession>>,
    { name, prompt, comment, edit }: typeof first,
    dirty: boolean,
  ) {
    assert.equal(session.name, name);
    await switchTo(session.cwd, dirty);
    await sendPrompt("Create a greeting");
    await wait(
      `document.querySelector('.modified .view-lines')?.textContent.includes('Hi') && ${state}?.textContent === '完了'`,
    );
    await focusEditorLine("diff");
    await wait("!!document.activeElement.closest('.modified')");
    press("Home");
    press("Down", ["shift"]);
    press("C", ["alt"]);
    await wait("document.activeElement.id === 'gc-comment'");
    await wc.insertText(comment);
    press("Enter", ["control"]);
    await wait(
      "!!document.querySelector('[data-testid=submit-review]:enabled')",
    );

    await openMain();
    await wait(
      "document.querySelector('.gc-host .view-line')?.textContent.includes('base') && document.querySelector('.gc-bar')?.textContent.includes('保存済み')",
    );
    await sendPrompt("approval");
    await wait(
      "document.querySelector('.ask')?.textContent.includes('npm test')",
    );
    await focusEditorLine("file");
    await wait("!!document.activeElement.closest('.gc-host')");
    press("Home");
    for (const letter of edit)
      wc.sendInputEvent({ type: "char", keyCode: letter });
    await wait(
      "document.querySelector('.gc-bar')?.textContent.includes('未保存・下書きあり')",
    );
    const copyKey = "grove.prompt.copy.draft" + session.id;
    if (name === second.name) {
      await js(`(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === ${JSON.stringify(copyKey)}) {
            window.deniedPromptCopy = true;
            throw new DOMException("Fixture storage quota", "QuotaExceededError");
          }
          setItem.call(this, key, value);
        };
      })()`);
    }
    await insertPrompt(prompt);
    await wait(`${focusPrompt}.dataset.draftSaveState === 'saved'`);
    if (name === second.name) {
      assert.equal(await js("window.deniedPromptCopy"), true);
      const copy = await js(
        `JSON.parse(localStorage.getItem(${JSON.stringify(copyKey)}) ?? 'null')?.text`,
      );
      assert.notEqual(copy, prompt);
    }
    const { asks, notes } = await rpc("detail", session.id);
    assert.equal(asks.length, 1);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].delivery, "draft");
    assert.equal(notes[0].text, comment);
    assert.equal(notes[0].path, "hello.ts");
    assert.equal(notes[0].start, 1);
    assert.equal(readFileSync(join(session.cwd, "main.ts"), "utf8"), original);

    return { id: session.id, request: asks[0].id, notes };
  }
  if (crash) {
    const firstSession = await createSession(first.name);
    await js("document.querySelector('[title=新規セッション]').click()");
    const secondSession = await createSession(second.name);
    const previous = await prepare(firstSession, first, false);
    const active = await prepare(secondSession, second, true);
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
  const {
    restored: modelRestore,
    retried: modelRetry,
    switched: modelSwitch,
  } = recoveryObservations();
  const owners = [previous, active] as const;
  const pending = () =>
    Promise.all(
      owners.map(async ({ id }) => (await rpc("detail", id)).asks.length !== 0),
    );
  const sent = () =>
    Promise.all(
      owners.map(async ({ id }) =>
        (await rpc("detail", id)).notes.some((note) => note.sent > 0),
      ),
    );
  assert.deepEqual(
    owners.map(
      ({ id }) =>
        sessions.find((session) => session.id === id)?.state === "interrupted",
    ),
    modelRestore.interrupted,
  );
  assert.deepEqual(await pending(), modelRestore.pending);
  assert.deepEqual(await sent(), modelRestore.sent);
  const selected = () =>
    js("document.querySelector('.sessions .selected')?.title");
  const selectedPath = sessions.find(
    (session) => session.id === owners[modelRestore.active].id,
  )?.cwd;
  assert(selectedPath);
  await wait(
    `document.querySelector('.sessions .selected')?.title === ${JSON.stringify(selectedPath)}`,
  );
  const answered = [];
  for (const { id, request } of owners)
    answered.push(
      await rpc("answer", id, request, "accept").then(
        () => true,
        (error: unknown) => {
          assert.match(String(error), /期限が切れ/);
          return false;
        },
      ),
    );
  assert.deepEqual(answered, modelRetry.accepted);
  assert.deepEqual(await pending(), modelRetry.pending);
  assert.equal(
    await selected(),
    sessions.find((session) => session.id === owners[modelRetry.active].id)
      ?.cwd,
  );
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
      `${state}?.textContent === '中断' && !document.querySelector('.ask')`,
    );
    await wait(
      "document.querySelector('[data-testid=note]')?.textContent.includes(" +
        JSON.stringify(comment) +
        ")",
    );
    await wait(`${focusPrompt}?.value === ${JSON.stringify(prompt)}`);
    await wait(
      "document.querySelector('.recovery textarea')?.value===(" +
        JSON.stringify(edit + original) +
        ")",
    );
    const model = initial ? modelRestore : modelSwitch;
    assert.equal(witness.id, owners[model.active].id);
    const visible = await Promise.all([
      js(`${focusPrompt}?.value === ${JSON.stringify(prompt)}`),
      js(
        `document.querySelector('[data-testid=note]')?.textContent.includes(${JSON.stringify(comment)})`,
      ),
      js(
        `document.querySelector('.recovery textarea')?.value === ${JSON.stringify(edit + original)}`,
      ),
    ]);
    assert.deepEqual(visible, model.visible);
    if (initial) assert.deepEqual(visible, modelRetry.visible);
    assert.deepEqual(await sent(), model.sent);
    assert.equal(readFileSync(join(restored.cwd, "main.ts"), "utf8"), original);
    if (initial && process.env.GROVE_CRASH_RECOVERY_SCREENSHOT)
      writeFileSync(
        process.env.GROVE_CRASH_RECOVERY_SCREENSHOT,
        (await wc.capturePage()).toPNG(),
      );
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
    assert.equal(await js(focusPrompt + ".value"), prompt);
    await wait(`${sendButton}?.disabled === false`);
    await js(sendButton + ".click()");
    await wait(`${state}?.textContent === '完了'`);
    assert.equal(
      readFileSync(join(restored.cwd, "hello.ts"), "utf8"),
      'export const greeting = "Hello, world!"\n',
    );
    assert.deepEqual(
      (await rpc("detail", restored.id)).events
        .filter((event) => event.kind === "user")
        .map((event) => event.text),
      ["Create a greeting", "approval", prompt],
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
  assert(!existsSync(join(profileRoot, "repo", "hello.ts")));
}
