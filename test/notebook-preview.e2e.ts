import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-notebook-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const file = "売上 レポート.ipynb";
const screenshots = process.env.GROVE_NOTEBOOK_SCREENSHOTS;
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNovrEYAAPgAf9DKU+sAAAAAElFTkSuQmCC";
const pngRejectedByDecoder =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAAUFCQ0QAdGWvygAAAAxJREFUeJxjYGBgAAAABAAB9hc4VQAAAABJRU5ErkJggg==";
const saved = JSON.stringify(
  {
    nbformat: 4,
    nbformat_minor: 4,
    metadata: {},
    cells: [
      {
        cell_type: "markdown",
        metadata: {},
        source: ["# Quarterly report\n", "Sales by month"],
      },
      {
        cell_type: "code",
        metadata: {},
        execution_count: 7,
        source: ["sales = [12, 15]\n", "print(sum(sales))"],
        outputs: [
          { output_type: "stream", name: "stdout", text: "27\n" },
          {
            output_type: "display_data",
            metadata: {},
            data: { "image/png": png },
          },
          {
            output_type: "display_data",
            metadata: {},
            data: {
              "text/html": '<img src="https://example.invalid/notebook.png">',
              "image/svg+xml": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            },
          },
          {
            output_type: "display_data",
            metadata: {},
            data: {
              "image/png": pngRejectedByDecoder,
              "text/plain": "Recoverable output from the same record",
            },
          },
        ],
      },
    ],
  },
  null,
  2,
);

try {
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await writeFile(join(repo, file), saved);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "売上レポートのレビュー");
  const other = await service.api.create(repo, "別の作業先");
  await writeFile(
    join(other.cwd, file),
    saved.replace("Quarterly report", "Other worktree"),
  );
  const pageErrors: string[] = [];
  const remoteRequests: string[] = [];

  async function openFile(locale: "ja" | "en", width: number) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
    });
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, file, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(file));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, file, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    return page;
  }

  const page = await openFile("ja", 1280);
  await page.getByRole("button", { name: "ノートブックを表示" }).click();
  const panel = page.getByRole("region", { name: "ノートブック" });
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await panel.getByText("print(sum(sales))", { exact: false }).waitFor();
  await panel.getByText("JSON に含まれる出力", { exact: true }).waitFor();
  await panel.getByText("27", { exact: true }).waitFor();
  await panel.getByText("未対応の出力です。", { exact: true }).waitFor();
  await panel.getByText("PNG を表示できません。", { exact: true }).waitFor();
  await panel
    .getByText("Recoverable output from the same record", { exact: true })
    .waitFor();
  const image = panel.getByRole("img", { name: "記録された PNG 出力" });
  assert(
    await image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      return element.naturalWidth === 1 && element.naturalHeight === 1;
    }),
  );
  assert.equal(await panel.locator("img, svg").count(), 1);
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  await panel.evaluate((section) => {
    section.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
      }),
    );
  });
  assert(await panel.isVisible());

  async function replaceInEditor(
    lineFragment: string,
    before: string,
    after: string,
  ) {
    const lines = saved.split("\n");
    const line = lines.findIndex((value) => value.includes(lineFragment));
    assert.notEqual(line, -1);
    const original = lines[line];
    const column = original.indexOf(before);
    assert.notEqual(column, -1);
    await editor.click();
    assert(
      await editor.evaluate((host) => host.contains(document.activeElement)),
    );
    await page.keyboard.press("Control+Home");
    for (let row = 0; row < line; row++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    for (let offset = original.length; offset > column; offset--)
      await page.keyboard.press("ArrowLeft");
    for (const _ of before) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.insertText(after);
  }

  await replaceInEditor("sales = [12, 15]", "15", "29");
  await panel
    .getByRole("status")
    .getByText("本文が更新されました。表示を更新してください。")
    .waitFor();
  assert.equal(await panel.getByText("27", { exact: true }).count(), 0);
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-ja-stale.png` });
  await panel.getByRole("button", { name: "表示を更新" }).press("Enter");
  await panel.getByText("sales = [12, 29]", { exact: false }).waitFor();
  await panel
    .getByText(/セルと出力は未保存の JSON から表示しています/)
    .waitFor();
  await panel.getByText("27", { exact: true }).waitFor();
  await panel.getByText("JSON に含まれる出力", { exact: true }).waitFor();
  await panel
    .getByText(/現在のコードを実行した結果と一致しないことがあります/)
    .waitFor();

  await replaceInEditor("27\\n", "27", "41");
  await panel.getByRole("status").waitFor();
  await panel.getByRole("button", { name: "表示を更新" }).press("Enter");
  await panel.getByText("41", { exact: true }).waitFor();
  assert.equal(await panel.getByText("27", { exact: true }).count(), 0);
  if (screenshots) {
    await panel.getByText("41", { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${screenshots}-ja-draft.png` });
  }
  await panel.getByRole("button", { name: "閉じる" }).press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert(
    await editor.evaluate((host) => host.contains(document.activeElement)),
  );
  assert.equal(await readFile(join(session.cwd, file), "utf8"), saved);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: /別の作業先/ }).click();
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await page.getByTestId("search").fill(file);
  await page.locator(".palette .selected").filter({ hasText: file }).waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "ノートブックを表示" }).click();
  await panel.getByText("Other worktree", { exact: false }).waitFor();
  assert.equal(
    await panel.getByText("Quarterly report", { exact: false }).count(),
    0,
  );
  await page.close();

  const english = await openFile("en", 820);
  await english
    .getByRole("button", { name: "Show notebook", disabled: false })
    .press("Enter");
  const englishPanel = english.getByRole("region", { name: "Notebook" });
  await englishPanel
    .getByRole("heading", { name: "Outputs in the JSON", exact: true })
    .waitFor();
  assert(
    await englishPanel.evaluate(
      (section) => section.scrollWidth <= section.clientWidth,
    ),
  );
  if (screenshots) {
    await englishPanel
      .getByText("27", { exact: true })
      .scrollIntoViewIfNeeded();
    await english.screenshot({ path: `${screenshots}-en-narrow.png` });
  }
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(remoteRequests, []);
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (screenshots && page)
    await page
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
