import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-symbol-rename-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const definition = "export const oldName = 1;\n";
const consumer =
  'import { oldName } from "@project/definition";\nexport const record = { oldName };\nfunction other(oldName: number) { return oldName; }\n';
const renamedConsumer =
  'import { newName } from "@project/definition";\nexport const record = { oldName: newName };\nfunction other(oldName: number) { return oldName; }\n';
const card =
  "export function Card({ label }: { label?: string }) { return <span>{label}</span>; }\n";
const app =
  'import { Card } from "./Card";\nconst label = "Grove";\nconst props = { label };\nexport const page = <Card {...props}></Card>;\nfunction other(Card: number) { return Card; }\n';
const renamedApp =
  'import { Panel } from "./Card";\nconst label = "Grove";\nconst props = { label };\nexport const page = <Panel {...props}></Panel>;\nfunction other(Card: number) { return Card; }\n';
const computed = `export const oldEntry = 1;
export const value = import("./computed").then(
  (copy: Record<string, number>) => copy.oldEntry,
);
`;
const config = JSON.stringify({
  compilerOptions: {
    lib: ["es5", "es2015.promise"],
    module: "CommonJS",
    strict: false,
    jsx: "preserve",
    paths: { "@project/*": ["./*"] },
  },
  include: ["*.ts", "*.tsx"],
});
function waitForRequest(requested: Promise<void>) {
  const deadline = AbortSignal.timeout(8_000);
  return Promise.race([
    requested,
    new Promise<never>((_resolve, reject) =>
      deadline.addEventListener("abort", () => reject(deadline.reason), {
        once: true,
      }),
    ),
  ]);
}

try {
  await mkdir(repository);
  execFileSync("git", ["init", "-q"], { cwd: repository });
  await writeFile(join(repository, "definition.ts"), definition);
  await writeFile(join(repository, "consumer.ts"), consumer);
  await writeFile(join(repository, "tsconfig.json"), config);
  await writeFile(join(repository, "Card.tsx"), card);
  await writeFile(join(repository, "App.tsx"), app);
  await writeFile(join(repository, "computed.ts"), computed);
  execFileSync("git", ["add", "."], { cwd: repository });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "base"], {
    cwd: repository,
  });

  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const label = <T extends string | RegExp>(japanese: T, english: T) =>
      ja ? japanese : english;
    const { id, cwd } = await service.api.create(
      repository,
      "TypeScript rename",
    );
    if (!ja)
      await rename(
        join(cwd, "tsconfig.json"),
        join(cwd, "tsconfig.build.json"),
      );
    const page = await browser.newPage({
      viewport: ja ? { width: 1280, height: 800 } : { width: 560, height: 780 },
    });
    page.setDefaultTimeout(8_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let inventoryGate:
      | { arrived: () => void; release: Promise<void> }
      | undefined;
    let reloadGate: typeof inventoryGate;
    let dropRenameReceipt = false;
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        if (method === "symbolRenameInventory" && inventoryGate) {
          const pending = inventoryGate;
          inventoryGate = undefined;
          pending.arrived();
          await pending.release;
        }
        if (
          method === "readEditorText" &&
          args[1] === "definition.ts" &&
          reloadGate
        ) {
          const pending = reloadGate;
          reloadGate = undefined;
          pending.arrived();
          await pending.release;
        }
        const result = await dispatchDesktopRequest(
          {
            ...service.api,
            flushDraftStorage: () => {},
            reloadRenderer: async () => {},
            setDialogLanguage: () => {},
            pluginCatalog: async () => "",
            choose: async () => repository,
            terminal: async () => {},
            input: () => {},
            terminalDrained: () => {},
          },
          method,
          args,
        );
        if (method === "applySymbolRename" && dropRenameReceipt) {
          dropRenameReceipt = false;
          throw Error("改名結果の応答が途切れました。");
        }
        return result;
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("grove.locale", locale);
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.locator("footer").filter({ hasText: cwd }).waitFor();
    await page
      .getByRole("button", { name: label("ファイル", "Files"), exact: true })
      .click();
    await page.getByTitle("definition.ts", { exact: true }).click();
    const editor = page.locator(".gc-file-host");
    const dialog = page.getByRole("dialog", {
      name: label("TypeScript の名前を変更", "Rename TypeScript symbol"),
    });
    const preview = dialog.getByRole("button", {
      name: label("差分を確認", "Preview changes"),
      exact: true,
    });
    const apply = dialog.getByRole("button", {
      name: label("名前を変更", "Apply rename"),
      exact: true,
    });
    const cancel = dialog.getByRole("button", {
      name: label("キャンセル", "Cancel"),
      exact: true,
    });
    const input = dialog.getByRole("textbox", {
      name: label("新しい名前", "New name"),
    });
    async function placeCaret(text: string, column: number) {
      await editor
        .locator(".view-line")
        .filter({ hasText: text })
        .first()
        .click();
      await page.keyboard.press("Home");
      for (let step = 0; step < column; step++)
        await page.keyboard.press("ArrowRight");
    }
    async function renameAt(text: string, column: number, name: string) {
      await placeCaret(text, column);
      await page.keyboard.press("F2");
      await input.fill(name);
      await preview.click();
    }

    if (ja) {
      const arrived = deferred<void>();
      const release = deferred<void>();
      inventoryGate = { arrived: arrived.resolve, release: release.promise };
      await renameAt("oldName", 14, "newName");
      await waitForRequest(arrived.promise);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      release.resolve();
      assert.equal(await service.api.textReplacementStatus(id), undefined);
      await page.getByTitle("consumer.ts", { exact: true }).click();
      await placeCaret("import", 0);
      await page.keyboard.insertText("// 保存しない下書き\n");
      page.once("dialog", (confirmation) => confirmation.accept());
      await page.getByTitle("definition.ts", { exact: true }).click();
      await renameAt("oldName", 14, "newName");
      await dialog
        .getByRole("alert")
        .getByText(/未保存の編集があります/)
        .waitFor();
      assert.equal(await apply.count(), 0);
      assert.equal(await readFile(join(cwd, "consumer.ts"), "utf8"), consumer);
      await cancel.click();
      assert(
        await editor.evaluate((host) => host.contains(document.activeElement)),
      );
      await page.getByTitle("consumer.ts", { exact: true }).click();
      page.once("dialog", (confirmation) => confirmation.accept());
      await page
        .getByRole("button", { name: "下書きを破棄", exact: true })
        .click();
      await page.getByTitle("definition.ts", { exact: true }).click();
    }
    await renameAt("oldName", 14, "newName");
    await dialog.getByText("consumer.ts", { exact: true }).waitFor();
    const reviewHeading = dialog.getByRole("heading", {
      name: label("名前を変更する差分", "Review rename"),
    });
    assert.equal(
      await reviewHeading.evaluate(
        (heading) => document.activeElement === heading,
      ),
      true,
    );
    await dialog.getByText("definition.ts", { exact: true }).waitFor();
    await dialog
      .getByText(
        label(
          "TypeScript プロジェクト · tsconfig.json",
          "TypeScript project · tsconfig.build.json",
        ),
        { exact: true },
      )
      .waitFor();
    await dialog
      .getByText("export const record = { oldName: newName };", { exact: true })
      .waitFor();
    assert.equal(
      await readFile(join(cwd, "definition.ts"), "utf8"),
      definition,
    );
    assert.equal(await readFile(join(cwd, "consumer.ts"), "utf8"), consumer);

    const screenshot = process.env.GROVE_SYMBOL_RENAME_SCREENSHOTS;
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}.png` });
    if (ja) {
      await writeFile(join(cwd, "tsconfig.json"), config + "\n");
      await apply.click();
      await dialog
        .getByRole("alert")
        .getByText(/確認後にファイルや設定が変わりました/)
        .waitFor();
      assert.equal(
        await readFile(join(cwd, "definition.ts"), "utf8"),
        definition,
      );
      assert.equal(await readFile(join(cwd, "consumer.ts"), "utf8"), consumer);
      assert.equal(await service.api.textReplacementStatus(id), undefined);
      await preview.click();
      await apply.waitFor();
    }
    const reloading = deferred<void>();
    const releaseReload = deferred<void>();
    reloadGate = { arrived: reloading.resolve, release: releaseReload.promise };
    await apply.click();
    await waitForRequest(reloading.promise);
    assert(await dialog.isVisible());
    await page.keyboard.insertText("waiting");
    assert.equal(await editor.getByText(/waiting/).count(), 0);
    releaseReload.resolve();
    await editor.locator(".view-line").filter({ hasText: "newName" }).waitFor();
    assert.equal(
      await readFile(join(cwd, "definition.ts"), "utf8"),
      "export const newName = 1;\n",
    );
    assert.equal(
      await readFile(join(cwd, "consumer.ts"), "utf8"),
      renamedConsumer,
    );
    assert(
      await editor.evaluate((host) => host.contains(document.activeElement)),
    );

    assert.equal(
      await readFile(join(repository, "consumer.ts"), "utf8"),
      consumer,
    );

    await page.getByTitle("computed.ts", { exact: true }).click();
    await renameAt(
      "export const oldEntry",
      computed.indexOf("oldEntry") + 1,
      "newEntry",
    );
    await dialog
      .getByRole("alert")
      .getByText(label(/参照先が変わる/, /change a binding/))
      .waitFor();
    assert.equal(await readFile(join(cwd, "computed.ts"), "utf8"), computed);
    await cancel.click();

    await page.getByTitle("Card.tsx", { exact: true }).click();
    await renameAt("export function Card", card.indexOf("Card") + 1, "card");
    await dialog
      .getByRole("alert")
      .getByText(label(/参照先が変わる/, /change a binding/))
      .waitFor();
    await cancel.click();
    const prop = card.indexOf("label", card.indexOf(":"));
    await renameAt("export function Card", prop + 1, "caption");
    await dialog
      .getByRole("alert")
      .getByText(label(/スプレッド/, /references through spreads/))
      .waitFor();
    assert.equal(await readFile(join(cwd, "App.tsx"), "utf8"), app);
    assert.equal(await readFile(join(cwd, "Card.tsx"), "utf8"), card);
    await cancel.click();

    await renameAt("export function Card", card.indexOf("Card") + 1, "Panel");
    await dialog.getByText("App.tsx", { exact: true }).waitFor();
    await dialog
      .getByText("export const page = <Panel {...props}></Panel>;", {
        exact: true,
      })
      .waitFor();
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-jsx-${locale}.png` });
    dropRenameReceipt = ja;
    await apply.click();
    if (ja) {
      await dialog
        .getByRole("alert")
        .getByText(/「置換対象を選ぶ」にある「前回の置換結果」/)
        .waitFor();
      assert.equal(await apply.count(), 0);
      await dialog.getByText("閉じる", { exact: true }).click();
    }
    await editor
      .locator(".view-line")
      .filter({ hasText: "export function Panel" })
      .waitFor();
    assert.equal(await readFile(join(cwd, "App.tsx"), "utf8"), renamedApp);
    assert.equal(
      await readFile(join(cwd, "Card.tsx"), "utf8"),
      card.replace("function Card", "function Panel"),
    );
    if (ja) {
      await page.getByTestId("prompt").focus();
      await page.keyboard.press("Shift");
      await page.keyboard.press("Shift");
      await page.getByRole("button", { name: "作業ツリー内を検索" }).click();
      const search = page.getByRole("dialog", { name: "作業ツリー内を検索" });
      await search.getByRole("button", { name: "置換対象を選ぶ" }).click();
      await search.getByRole("heading", { name: "前回の置換結果" }).waitFor();
      for (const [file, original] of [
        ["App.tsx", app],
        ["Card.tsx", card],
      ]) {
        await search
          .getByRole("button", { name: `${file} を元に戻す` })
          .click();
        await search.getByRole("button", { name: "復元を適用" }).click();
        await search
          .getByRole("listitem")
          .filter({ has: page.getByText(file, { exact: true }) })
          .getByText("復元済み", { exact: true })
          .waitFor();
        assert.equal(await readFile(join(cwd, file), "utf8"), original);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
