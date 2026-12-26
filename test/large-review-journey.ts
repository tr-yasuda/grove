import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright";
import type { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";

const LAST_LINE = 100_000;
const LEDGER = "台帳.txt";
const HELPER = "audit.sh";
const BINARY = "ledger.bin";

export async function reviewLargeChange(
  page: Page,
  service: Service,
  repo: string,
) {
  const project = join(dirname(repo), "archive");
  execFileSync("git", ["clone", "--quiet", "--local", repo, project]);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { cwd },
    );
  git(project, "config", "core.filemode", "true");
  const prefix = Array.from(
    { length: LAST_LINE - 2 },
    (_, index) => "receipt-" + index + "\n",
  ).join("");
  const duplicate = "total=420";
  const original = prefix + duplicate + "\ntotal=007";
  writeFileSync(join(project, LEDGER), original);
  writeFileSync(join(project, HELPER), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
  writeFileSync(join(project, BINARY), Buffer.from([0, 7]));
  git(project, "add", ".");
  git(project, "commit", "-qm", "archive");
  const session = await service.api.create(project, "過去の売上");
  const { cwd, id } = session;
  const updated = prefix + duplicate + "\n" + duplicate;
  writeFileSync(join(cwd, LEDGER), updated);
  chmodSync(join(cwd, HELPER), 0o755);
  writeFileSync(join(cwd, BINARY), Buffer.from([0, 9]));
  const { rev } = await service.api.inspect(id);
  await page.reload();
  await page
    .locator(".sessions button")
    .filter({ hasText: session.name })
    .click();
  await page.getByRole("button", { name: /^変更 [0-9]+$/ }).click();
  const change = (path: string) =>
    page.getByTestId("change").and(page.getByTitle(path, { exact: true }));
  await change(LEDGER).click();
  await page.getByTitle("左右に並べる", { exact: true }).click();
  const diff = page.locator(".monaco-diff-editor");
  const originalTail = diff
    .locator(".original .view-line")
    .filter({ hasText: "total=007" });
  await page.getByText("末尾改行なし · 両方", { exact: true }).waitFor();
  await originalTail.getByText("total=007", { exact: true }).click();
  const comment = async (label: RegExp, text: string) => {
    await page.keyboard.press("Alt+c");
    const field = page.locator("#gc-comment");
    await field.waitFor();
    assert.match(
      await page.locator("label[for=gc-comment]").innerText(),
      label,
    );
    await field.fill(text);
    await field.press("Control+Enter");
    await field.waitFor({ state: "detached" });
    await page.getByTestId("note").filter({ hasText: text }).waitFor();
  };
  await comment(/変更前 · L100000\s+total=007/, "旧金額の確認");
  await page.getByTitle("統合表示", { exact: true }).click();
  const unified = page.locator(".monaco-diff-editor:not(.side-by-side)");
  await unified
    .locator(".view-lines.line-delete")
    .filter({ hasText: "total=007" })
    .waitFor();
  // 統合表示に切り替えた直後は削除行の追加で末尾の位置が動く。
  // 直前の同文にフォーカスしてから、キー操作で末尾へ移動する。
  const modified = unified.locator(".modified");
  await modified
    .locator(".view-line")
    .getByText(duplicate, { exact: true })
    .first()
    .click();
  await modified.locator('[role="textbox"]:focus').waitFor();
  await page.keyboard.press("Control+End");
  await comment(/変更後 · L100000\s+total=420/, "末尾の重複を削除");
  const notes = service.api.detail(id).notes;
  assert.equal(notes.length, 2);
  for (const note of notes) {
    assert.equal(note.path, LEDGER);
    assert.equal(note.target, rev);
    assert.equal(note.start, LAST_LINE);
    assert.equal(note.end, LAST_LINE);
    assert.equal(note.code, note.side === "old" ? "total=007" : duplicate);
  }
  await change(BINARY).click();
  await page.getByRole("alert").filter({ hasText: "バイナリ" }).waitFor();
  await page
    .getByRole("button", { name: "この版をレビュー済みにする" })
    .click();
  await page.getByRole("button", { name: "前回レビュー以降" }).click();
  await page
    .getByText("選択した2つの版に差分はありません", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "すべての変更", exact: true }).click();
  await change(HELPER).click();
  await page.getByText("モード 100644 → 100755", { exact: true }).waitFor();
  // The new last line has the same text, but is not the reviewed line.
  writeFileSync(join(cwd, LEDGER), prefix + duplicate);
  git(cwd, "add", LEDGER);
  git(cwd, "commit", "-qm", "drop duplicate");
  await page.getByTestId("submit-review").click();
  await page.locator(".activity").filter({ hasText: "差分が更新" }).waitFor();
  await page.getByRole("button", { name: /^レビュー 2/ }).click();
  await page.getByTestId("note").filter({ hasText: "旧版" }).nth(1).waitFor();
  assert(await page.getByTestId("submit-review").isDisabled());
  const history = service.api.detail(id);
  assert.deepEqual(history.notes, notes);
  assert(!history.events.some((event) => event.kind === "user"));
  await page
    .getByTestId("note")
    .filter({ hasText: "旧金額の確認" })
    .getByRole("button", { name: /変更前/ })
    .click();
  await originalTail.waitFor();
  logger.info(
    "10万行目の改行なし差分を両形式で確認し、同じ内容の別の行への誤送信を防止",
  );
}
