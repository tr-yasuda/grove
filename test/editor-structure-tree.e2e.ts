import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { launchChromium } from "./chromium.ts";
import { installPrettierFixture } from "./fixtures/editorPrettier.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { Service } from "../src/service.ts";

declare global {
  interface Window {
    outlineWorker: {
      hold: () => void;
      pending: () => boolean;
      release: (invalid?: boolean) => void;
      lastUri: () => string | undefined;
      removed: (uri: string) => boolean;
    };
  }
}

const scratch = await mkdtemp(join(tmpdir(), "grove-editor-structure-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshot = process.env.GROVE_STRUCTURE_SCREENSHOTS;
const path = "example.ts";
const source = `export class Zebra {
  public make(value: number): string;
  public make(value: string): string;
  public make(value: number | string) { return String(value); }
}
export class Alpha {
  public make(value: string) { return value; }
}
`;
const library = `export declare class Bundle {
  static run(): void;
  run(): void;
  get value(): string;
  set value(next: string);
}
`;
const jsxPath = "dashboard.jsx";
const jsxSource = `export function Dashboard({ entries, show }) {
  return <>
    <Card heading={<Title />}>{show && entries.map((entry) => <>
      <Row key={entry.id} />
      <Row key={-entry.id} />
    </>)}</Card>
  </>;
}
`;
const errors: string[] = [];

async function openEditor(
  page: Page,
  id: string,
  file: string,
  locale: string,
) {
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    (operation: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, operation), operation);
      const method: unknown = Reflect.get(service.api, operation);
      assert(typeof method === "function", operation);
      return Reflect.apply(method, service.api, args);
    },
  );
  await page.addInitScript(
    ({ id, file, locale }) => {
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(file));
      window.grove = { invoke: window.invoke, on: () => () => {} };
      let holdNext = false;
      let heldReply: ((invalid?: boolean) => void) | undefined;
      let lastUri: string | undefined;
      const removed = new Set<string>();
      window.outlineWorker = {
        hold: () => {
          holdNext = true;
        },
        pending: () => !!heldReply,
        lastUri: () => lastUri,
        removed: (uri) => removed.has(uri),
        release: (invalid) => {
          const release = heldReply;
          if (!release) throw Error("Worker の保留応答がありません。");
          heldReply = undefined;
          release(invalid);
        },
      };
      const NativeWorker = window.Worker;
      let watched: { worker: Worker; sequence: unknown } | undefined;
      window.Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          this.addEventListener(
            "message",
            (event: MessageEvent<{ seq: string }>) => {
              if (
                watched?.worker !== this ||
                watched.sequence !== event.data?.seq
              )
                return;
              event.stopImmediatePropagation();
              watched = undefined;
              heldReply = (invalid) => {
                this.dispatchEvent(
                  new MessageEvent("message", {
                    data: invalid
                      ? { ...event.data, res: undefined }
                      : event.data,
                  }),
                );
              };
            },
            true,
          );
        }

        postMessage(
          message: unknown,
          transferOrOptions?: Transferable[] | StructuredSerializeOptions,
        ) {
          const request =
            message && typeof message === "object" && "method" in message
              ? message
              : undefined;
          const argumentsList =
            request && "args" in request && Array.isArray(request.args)
              ? request.args
              : [];
          if (
            request?.method === "$acceptRemovedModel" &&
            typeof argumentsList[0] === "string"
          )
            removed.add(argumentsList[0]);
          // Monaco 0.58 carries language-service methods through its Worker proxy.
          const outlineUri =
            request?.method === "$fmr" &&
            argumentsList[0] === "getNavigationTree" &&
            Array.isArray(argumentsList[1]) &&
            typeof argumentsList[1][0] === "string"
              ? argumentsList[1][0]
              : undefined;
          if (outlineUri) lastUri = outlineUri;
          if (holdNext && outlineUri && request && "req" in request) {
            holdNext = false;
            watched = { worker: this, sequence: request.req };
          }
          Reflect.apply(NativeWorker.prototype.postMessage, this, [
            message,
            transferOrOptions,
          ]);
        }
      };
    },
    { id, file, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
}

async function openSource(page: Page, file: string) {
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await page.getByTestId("search").fill(file);
  await page.locator(".palette .selected").filter({ hasText: file }).waitFor();
  await page.keyboard.press("Enter");
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
}

try {
  await mkdir(repository);
  await writeFile(join(repository, ".gitignore"), "/node_modules/\n");
  await writeFile(join(repository, path), source);
  await writeFile(join(repository, "lib.d.ts"), library);
  await writeFile(join(repository, jsxPath), jsxSource);
  await writeFile(
    join(repository, "legacy.es6"),
    "export const Legacy = () => <Mark />;\n",
  );
  await writeFile(
    join(repository, "large.tsx"),
    `export const View = () => ${"<Tag>".repeat(65)}${"</Tag>".repeat(65)};\nexport const status = "ok";\n`,
  );
  await writeFile(
    join(repository, "extra.js"),
    'function Talk() {}\nTalk.prototype.say = function(){ const words = "hi" };\nexport function runJavaScript() { return <small />; }\n',
  );
  await writeFile(join(repository, "empty.js"), "");
  await writeFile(
    join(repository, "component.TSX"),
    'export function View() { return <b id="x">Hello</b>; }\n',
  );
  await writeFile(
    join(repository, "generated.js"),
    Array.from(
      { length: 50_000 },
      (_unused, index) => `const n${index}=0;\n`,
    ).join(""),
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "構造を調べる");
  const other = await service.api.create(repository, "別の構造を調べる");
  await writeFile(join(other.cwd, path), "export class Other { fresh() {} }\n");
  await installPrettierFixture(session.cwd);

  const page = await browser.newPage({
    viewport: { width: 1540, height: 850 },
  });
  await openEditor(page, session.id, path, "ja");
  const panel = page.getByRole("region", { name: "構造ツリー", exact: true });
  const tree = panel.getByRole("tree", { name: "構造ツリー", exact: true });
  const filter = panel.getByRole("searchbox", { name: "名前で絞り込む" });
  const loading = panel.getByText("宣言を読み込み中…", { exact: true });
  const code = page.locator(".gc-file-host");
  const toggle = page.getByRole("button", { name: "構造ツリー", exact: true });

  await code.locator(".view-line").first().click();
  await page
    .getByRole("button", { name: "現在行をブックマーク", exact: true })
    .press("Enter");
  const bookmarks = page.getByRole("region", { name: "ブックマーク" });
  const bookmark = bookmarks.getByRole("button", {
    name: `${path}:1`,
    exact: true,
  });
  await bookmark.waitFor();
  await page.getByTitle("extra.js", { exact: true }).click();
  await code
    .locator(".view-line")
    .filter({ hasText: "function Talk" })
    .waitFor();
  await page.evaluate((documentText) => {
    const digest = SubtleCrypto.prototype.digest;
    const firstLine = documentText.slice(0, documentText.indexOf("\n"));
    const results = new Map<string, Promise<ArrayBuffer>>();
    let releaseLookup: (() => void) | undefined;
    const hold = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let lookups = 0;
    Reflect.set(window, "bookmarkLookups", () => lookups);
    Reflect.set(window, "releaseBookmarkLookup", releaseLookup);
    Reflect.set(window, "restoreBookmarkDigest", () => {
      SubtleCrypto.prototype.digest = digest;
      releaseLookup?.();
    });
    SubtleCrypto.prototype.digest = async function (algorithm, input) {
      const text =
        input instanceof Uint8Array
          ? new TextDecoder().decode(input)
          : undefined;
      if (text !== documentText && text !== firstLine)
        return digest.call(this, algorithm, input);
      const result = results.get(text) ?? digest.call(this, algorithm, input);
      results.set(text, result);
      if (text === documentText) {
        lookups++;
        await hold;
      }
      return result;
    };
  }, source);
  const activeLine = code.locator(".line-numbers.active-line-number");
  const mark = code.locator(".gc-line-bookmark");
  try {
    await bookmark.press("Enter");
    await page.waitForFunction(
      () => Reflect.get(window, "bookmarkLookups")() >= 2,
    );
    await toggle.click();
    await tree.getByRole("treeitem", { name: "Alpha", exact: true }).click();
    await activeLine.filter({ hasText: /^6$/ }).waitFor();
    assert.equal(await mark.count(), 0);
    await page.evaluate(() => Reflect.get(window, "releaseBookmarkLookup")());
    await mark.waitFor();
    assert.equal(
      await activeLine.textContent(),
      "6",
      "後から選んだ宣言にとどまる",
    );
    assert(
      await code.evaluate((host) => host.contains(document.activeElement)),
    );
  } finally {
    await page.evaluate(() => Reflect.get(window, "restoreBookmarkDigest")());
  }
  await bookmark.press("Enter");
  await activeLine.filter({ hasText: /^1$/ }).waitFor();
  await bookmarks
    .getByRole("button", {
      name: `行ブックマークを解除 · ${path}:1`,
      exact: true,
    })
    .click();
  await toggle.click();

  await page.evaluate(() => window.outlineWorker.hold());
  await toggle.click();
  await loading.waitFor();
  await page.waitForFunction(() => window.outlineWorker.pending());
  assert.equal(await tree.getByRole("treeitem").count(), 0);
  await code.locator(".view-line").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("// 未保存の追記\n");
  await tree.getByRole("treeitem", { name: "Zebra", exact: true }).waitFor();
  await page.evaluate(() => window.outlineWorker.release());
  assert.deepEqual(await tree.getByRole("treeitem").allTextContents(), [
    "Zebra",
    "make",
    "Alpha",
    "make",
  ]);

  await page.keyboard.press("Control+Home");
  for (let line = 0; line < 4; line++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  const methods = tree.getByRole("treeitem", { name: "make", exact: true });
  await methods
    .first()
    .and(tree.locator('[aria-current="location"]'))
    .waitFor();
  assert.equal(await methods.last().getAttribute("aria-current"), null);
  await tree.press("Home");
  await tree.press("ArrowLeft");
  assert.equal(await methods.count(), 1);
  await filter.fill("make");
  assert.equal(await methods.count(), 2);
  await filter.fill("");
  assert.equal(await methods.count(), 1);
  await tree.press("Home");
  await tree.press("ArrowRight");
  assert.equal(await methods.count(), 2);

  assert((await panel.boundingBox())!.x > (await code.boundingBox())!.x);
  if (screenshot) await page.screenshot({ path: `${screenshot}-ja.png` });
  await tree.press("End");
  await tree.press("Enter");
  await page.keyboard.insertText("checked_");
  await page.keyboard.press("Control+s");
  await page.getByText("保存済み", { exact: true }).waitFor();
  assert.equal(
    await readFile(join(session.cwd, path), "utf8"),
    "// 未保存の追記\n" +
      source.replace(
        "public make(value: string) { return value; }",
        "public checked_make(value: string) { return value; }",
      ),
  );
  assert(await tree.isVisible());

  await page
    .getByRole("button", { name: "Prettier で整形", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Prettier を実行" })
    .getByRole("button", { name: "Prettier を実行" })
    .click();
  const formatting = page.getByRole("dialog", { name: "整形の差分" });
  await formatting.waitFor();
  await page.evaluate(() => window.outlineWorker.hold());
  await formatting.getByRole("button", { name: "適用", exact: true }).click();
  await loading.waitFor();
  await page.waitForFunction(() => window.outlineWorker.pending());
  assert.equal(await tree.getByRole("treeitem").count(), 0);
  await page.evaluate(() => window.outlineWorker.release());
  await tree
    .getByRole("treeitem", { name: "checked_make", exact: true })
    .waitFor();
  await tree.press("End");
  await tree.press("Enter");
  await page.keyboard.insertText("formatted_");
  await page.keyboard.press("Control+s");
  await page.getByText("保存済み", { exact: true }).waitFor();
  assert.match(
    await readFile(join(session.cwd, path), "utf8"),
    /public formatted_checked_make\(value: string\) \{\n\s+return value;/,
  );

  await page.evaluate(() => window.outlineWorker.hold());
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("// 別セッションに切り替える\n");
  await page.waitForFunction(() => window.outlineWorker.pending());
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("region", { name: "セッション一覧" })
    .getByRole("button", { name: /^別の構造を調べる/ })
    .click();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByTitle(path, { exact: true }).click();
  await tree.getByRole("treeitem", { name: "Other", exact: true }).waitFor();
  await page.evaluate(() => window.outlineWorker.release());
  assert.deepEqual(await tree.getByRole("treeitem").allTextContents(), [
    "Other",
    "fresh",
  ]);
  const previousUri = await page.evaluate(() => window.outlineWorker.lastUri());
  assert(previousUri);
  await openSource(page, "extra.js");
  await tree
    .getByRole("treeitem", { name: "runJavaScript", exact: true })
    .waitFor();
  await page.waitForFunction(
    (uri) => window.outlineWorker.removed(uri),
    previousUri,
  );
  await writeFile(
    join(other.cwd, path),
    "export class Reloaded { newMethod() {} }\n",
  );
  await openSource(page, path);
  await tree.getByRole("treeitem", { name: "Reloaded", exact: true }).waitFor();
  assert.deepEqual(await tree.getByRole("treeitem").allTextContents(), [
    "Reloaded",
    "newMethod",
  ]);
  assert.notEqual(
    await page.evaluate(() => window.outlineWorker.lastUri()),
    previousUri,
  );

  const savedSource = await readFile(join(other.cwd, path), "utf8");
  await code.locator(".view-line").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(
    `${" ".repeat(10_001)}export function distant() {}\n`,
  );
  const distant = tree.getByRole("treeitem", { name: "distant", exact: true });
  await distant.click();
  const excerpt = page.locator("output").filter({
    hasText: "エディターの表示範囲外の定義",
  });
  await excerpt.getByText("2 行・10018 列", { exact: true }).waitFor();
  const name = excerpt.locator("mark");
  assert.equal(await name.textContent(), "distant");
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-ja-clipped.png` });
  assert(
    await name.evaluate((name) => {
      const viewport = name.closest("output")?.getBoundingClientRect();
      const bounds = name.getBoundingClientRect();
      return (
        !!viewport &&
        bounds.top >= viewport.top &&
        bounds.bottom <= viewport.bottom &&
        bounds.left >= viewport.left &&
        bounds.right <= viewport.right
      );
    }),
    "宣言名が抜粋の表示範囲内に収まる",
  );
  assert(await code.evaluate((host) => host.contains(document.activeElement)));
  assert.equal(await readFile(join(other.cwd, path), "utf8"), savedSource);
  await page.keyboard.press("ArrowLeft");
  await excerpt.waitFor({ state: "hidden" });

  await filter.focus();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  assert(await code.evaluate((host) => host.contains(document.activeElement)));
  await page.keyboard.press("Control+Shift+O");
  const quickOutline = page.locator(".quick-input-widget");
  await quickOutline
    .getByRole("option", { name: /Reloaded/ })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await quickOutline.waitFor({ state: "hidden" });

  const narrow = await browser.newPage({
    viewport: { width: 870, height: 740 },
  });
  await openEditor(narrow, session.id, "lib.d.ts", "en");
  const narrowPanel = narrow.getByRole("region", {
    name: "Structure tree",
    exact: true,
  });
  const narrowTree = narrowPanel.getByRole("tree");
  await narrow.evaluate(() => window.outlineWorker.hold());
  await narrow
    .getByRole("button", { name: "Structure tree", exact: true })
    .click();
  await narrow.waitForFunction(() => window.outlineWorker.pending());
  await narrow.evaluate(() => window.outlineWorker.release(true));
  await narrowPanel
    .getByText("Couldn't load structure.", { exact: true })
    .waitFor();
  await narrowPanel.getByRole("button", { name: "Retry", exact: true }).click();
  await narrowTree
    .getByRole("treeitem", { name: "Bundle", exact: true })
    .waitFor();
  const duplicateRun = narrowTree.getByRole("treeitem", { name: /^run / });
  const duplicateValue = narrowTree.getByRole("treeitem", { name: /^value / });
  assert.equal(await duplicateRun.count(), 2);
  assert.equal(await duplicateValue.count(), 2);
  assert.match(
    (await duplicateRun.first().getAttribute("aria-label")) ?? "",
    /static/,
  );
  assert.match(
    (await duplicateValue.first().getAttribute("aria-label")) ?? "",
    /get/,
  );
  assert.match(
    (await duplicateValue.last().getAttribute("aria-label")) ?? "",
    /set/,
  );
  assert(
    await duplicateRun
      .first()
      .getByText(/static/)
      .isVisible(),
  );
  assert(await duplicateValue.last().getByText(/set/).isVisible());
  assert(
    await narrowTree.evaluate((tree) => {
      const viewport = tree.getBoundingClientRect();
      return [...tree.querySelectorAll('[role="treeitem"]')].every((item) => {
        const row = item.getBoundingClientRect();
        return row.top >= viewport.top && row.bottom <= viewport.bottom;
      });
    }),
    "同名の兄弟を狭い画面でスクロールせず見比べられる",
  );
  const narrowCode = narrow.locator(".gc-file-host");
  await narrowCode
    .locator(".view-line")
    .filter({ hasText: "set value" })
    .waitFor();
  assert(
    (await narrowPanel.boundingBox())!.y < (await narrowCode.boundingBox())!.y,
  );
  if (screenshot)
    await narrow.screenshot({ path: `${screenshot}-en-narrow.png` });
  await openSource(narrow, "extra.js");
  await narrowTree
    .getByRole("treeitem", { name: "runJavaScript", exact: true })
    .waitFor();
  const prototypeMethod = narrowTree.getByRole("treeitem", {
    name: "say",
    exact: true,
  });
  await prototypeMethod.click();
  await prototypeMethod
    .and(narrowTree.locator('[aria-current="location"]'))
    .waitFor();
  await narrowTree
    .getByRole("treeitem", { name: "<small>", exact: true })
    .waitFor();
  await openSource(narrow, "component.TSX");
  await narrowTree
    .getByRole("treeitem", { name: "View", exact: true })
    .waitFor();
  const tag = narrowTree.getByRole("treeitem", { name: "<b>", exact: true });
  await tag.click();
  await tag.and(narrowTree.locator('[aria-current="location"]')).waitFor();
  assert.deepEqual(await narrowTree.getByRole("treeitem").allTextContents(), [
    "View",
    "<b>",
  ]);

  await openSource(narrow, "legacy.es6");
  await narrowTree
    .getByRole("treeitem", { name: "<Mark>", exact: true })
    .waitFor();

  await openSource(narrow, jsxPath);
  await narrowTree
    .getByRole("treeitem", { name: "Dashboard", exact: true })
    .waitFor();
  const jsxFilter = narrowPanel.getByRole("searchbox", {
    name: "Filter by name",
  });
  await jsxFilter.fill("absent");
  await narrowPanel.getByText("No matching items.", { exact: true }).waitFor();
  await jsxFilter.fill("Title");
  await narrowTree
    .getByRole("treeitem", { name: "heading", exact: true })
    .waitFor();
  await narrowTree
    .getByRole("treeitem", { name: "<Title>", exact: true })
    .waitFor();
  await jsxFilter.clear();
  const card = narrowTree.getByRole("treeitem", {
    name: "<Card>",
    exact: true,
  });
  await card.locator("[data-structure-disclosure]").click();
  assert.equal(await card.getAttribute("aria-expanded"), "false");
  const rows = narrowTree.getByRole("treeitem", { name: /^<Row> \d+:\d+$/ });
  assert.equal(await rows.count(), 0);
  await jsxFilter.fill("Row");
  await rows.last().waitFor();
  assert.equal(await rows.count(), 2);
  await rows.last().click();
  await rows
    .last()
    .and(narrowTree.locator('[aria-current="location"]'))
    .waitFor();
  const jsxActiveLine = narrowCode.locator(".line-numbers.active-line-number");
  await jsxActiveLine.filter({ hasText: /^5$/ }).waitFor();
  if (screenshot) await narrow.screenshot({ path: `${screenshot}-jsx-en.png` });
  await jsxFilter.clear();
  assert.equal(await card.getAttribute("aria-expanded"), "false");

  const jsxPage = await browser.newPage({
    viewport: { width: 1540, height: 850 },
  });
  await openEditor(jsxPage, session.id, jsxPath, "ja");
  await jsxPage
    .getByRole("button", { name: "構造ツリー", exact: true })
    .click();
  const jsxTree = jsxPage.getByRole("tree", {
    name: "構造ツリー",
    exact: true,
  });
  const japaneseRows = jsxTree.getByRole("treeitem", {
    name: /^<Row> \d+:\d+$/,
  });
  await japaneseRows.last().waitFor();
  const editor = jsxPage.locator(".gc-file-host");
  await editor.locator(".view-line").first().click();
  await jsxPage.evaluate(() => window.outlineWorker.hold());
  await jsxPage.keyboard.press("Control+Home");
  await jsxPage.keyboard.insertText("// 未保存の追記\n");
  await jsxPage.waitForFunction(() => window.outlineWorker.pending());
  assert.equal(await jsxTree.getByRole("treeitem").count(), 0);
  await jsxPage.keyboard.insertText("// 新しい行\n");
  await jsxTree
    .getByRole("treeitem", { name: "<Row> 7:8", exact: true })
    .waitFor();
  await jsxPage.evaluate(() => window.outlineWorker.release());
  await jsxTree.press("End");
  await jsxTree.press("Enter");
  await japaneseRows
    .last()
    .and(jsxTree.locator('[aria-current="location"]'))
    .waitFor();
  await editor
    .locator(".line-numbers.active-line-number")
    .filter({ hasText: /^7$/ })
    .waitFor();
  assert.equal(await readFile(join(session.cwd, jsxPath), "utf8"), jsxSource);
  if (screenshot)
    await jsxPage.screenshot({ path: `${screenshot}-jsx-ja.png` });
  jsxPage.once("dialog", (dialog) => dialog.accept());
  await openSource(jsxPage, "large.tsx");
  await jsxPage
    .getByText("JSX の構造が表示上限を超えました。", { exact: true })
    .waitFor();
  assert.deepEqual(await jsxTree.getByRole("treeitem").allTextContents(), [
    "View",
    "status",
  ]);
  await jsxPage.close();

  await openSource(narrow, "empty.js");
  await narrowPanel.getByText("No declarations.", { exact: true }).waitFor();
  await openSource(narrow, "generated.js");
  await narrowTree.getByRole("treeitem", { name: "n0", exact: true }).waitFor();
  assert((await narrowTree.getByRole("treeitem").count()) < 100);
  await narrowTree.press("End");
  const last = narrowTree.getByRole("treeitem", {
    name: "n49999",
    exact: true,
  });
  await last.waitFor();
  assert.equal(
    await narrowTree.getAttribute("aria-activedescendant"),
    await last.getAttribute("id"),
  );
  await narrowTree.press("Enter");
  await narrowCode
    .locator(".view-line")
    .filter({ hasText: "n49999" })
    .waitFor();
  await narrowPanel.getByRole("searchbox").fill("n12345");
  await narrowTree
    .getByRole("treeitem", { name: "n12345", exact: true })
    .waitFor();
  assert.equal(await narrowTree.getByRole("treeitem").count(), 1);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
