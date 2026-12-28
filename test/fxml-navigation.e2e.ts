import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import {
  actionSource,
  actionSourcePath,
  controllerPath,
  controllerSource,
  fxmlPath,
  fxmlSource,
} from "./fixtures/fxml.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

test(
  "Chromium で FXML の参照を開き、保存と Java ソースの版を照合してから宣言へ移動する",
  { timeout: 90_000, skip: !jdkCompilerAvailable() },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-fxml-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    let browser: Browser | undefined;
    try {
      for (const [path, source] of [
        [controllerPath, controllerSource],
        [actionSourcePath, actionSource],
        [fxmlPath, fxmlSource],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "注文画面");
      browser = await launchChromium();
      const errors: string[] = [];
      const screenshots = process.env.GROVE_FXML_SCREENSHOTS;
      const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
        ...service.api,
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
      };
      async function openFile(page: Page, locale: "ja" | "en") {
        page.setDefaultTimeout(12_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("selected", JSON.stringify(path));
            localStorage.setItem("editing", "true");
            localStorage.setItem("grove.locale", locale);
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, path: fxmlPath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await editor
          .locator(".view-line")
          .filter({ hasText: "onAction" })
          .waitFor();
        return editor;
      }

      const ja = await browser.newPage({
        viewport: { width: 1360, height: 820 },
      });
      const jaEditor = await openFile(ja, "ja");
      const jaOpener = ja.getByRole("button", { name: "FXML の参照" });
      const jaPanel = ja.getByRole("region", { name: "FXML の参照" });
      await jaOpener.focus();
      await ja.keyboard.press("Enter");
      const saveHandler = jaPanel.getByRole("button", {
        name: /onAction="#save".*OrderController\.java/,
      });
      await saveHandler.waitFor();
      if (screenshots) await ja.screenshot({ path: `${screenshots}-ja.png` });
      await ja.keyboard.press("Escape");
      assert(
        await jaOpener.evaluate((button) => button === document.activeElement),
      );
      const editableAction = jaEditor
        .locator(".view-line")
        .filter({ hasText: 'onAction="#save"' });
      await editableAction.click();
      await ja.keyboard.press("Home");
      await ja.keyboard.press("Shift+End");
      await ja.keyboard.insertText('    onAction="#cancel"/>');
      await jaOpener.click();
      const cancelHandler = jaPanel.getByRole("button", {
        name: /onAction="#cancel".*OrderController\.java/,
      });
      await cancelHandler.click();
      await jaPanel
        .getByRole("alert")
        .getByText("編集中のファイルを保存してから、もう一度検索してください。")
        .waitFor();
      assert.equal(await service.api.read(session.id, fxmlPath), fxmlSource);
      await ja.getByRole("button", { name: "保存", exact: true }).click();
      await ja.getByText("保存済み", { exact: true }).waitFor();
      const checkout = service.store.get(session.id).cwd;
      const savedFxml = await service.api.read(session.id, fxmlPath);
      await writeFile(
        join(checkout, fxmlPath),
        savedFxml.replace("#cancel", "#save"),
      );
      await cancelHandler.click();
      await jaPanel
        .getByRole("alert")
        .getByText(/先に「変更を再読み込み」/)
        .waitFor();
      await ja.getByRole("button", { name: "変更を再読み込み" }).click();
      await editableAction.waitFor();
      await jaPanel.waitFor({ state: "detached" });
      await jaOpener.click();
      await saveHandler.waitFor();
      await writeFile(
        join(checkout, controllerPath),
        `// editor moved the declaration\n${controllerSource}`,
      );
      await saveHandler.click();
      await jaPanel
        .getByRole("alert")
        .getByText(/再検索してください/)
        .waitFor();
      const searchAgain = jaPanel.getByRole("button", { name: "再検索" });
      await searchAgain.focus();
      await ja.keyboard.press("Enter");
      await saveHandler.waitFor();
      await ja.keyboard.press("Escape");
      await jaPanel.waitFor({ state: "detached" });
      assert(
        await jaOpener.evaluate((button) => button === document.activeElement),
      );
      await jaOpener.click();
      await saveHandler.click();
      await jaEditor.locator(".monaco-editor.focused").waitFor();
      await ja.keyboard.insertText("/* 移動先 */ ");
      const moved = jaEditor
        .locator(".view-line")
        .filter({ hasText: "/* 移動先 */" });
      await moved.waitFor();
      assert.match(
        (await moved.innerText()).replaceAll("\u00a0", " "),
        /\/\* 移動先 \*\/\s+@FXML private void save\(/,
      );
      await ja.keyboard.press("Control+z");
      assert.match(
        await service.api.read(session.id, fxmlPath),
        /onAction="#save"/,
      );
      await ja.close();

      const en = await browser.newPage({
        viewport: { width: 960, height: 680 },
      });
      const enEditor = await openFile(en, "en");
      await en.getByRole("button", { name: "FXML references" }).click();
      const enPanel = en.getByRole("region", { name: "FXML references" });
      const controller = enPanel.getByRole("button", {
        name: /fx:controller="example.OrderController".*OrderController\.java/,
      });
      await controller.waitFor();
      if (screenshots) await en.screenshot({ path: `${screenshots}-en.png` });
      const backup = join(checkout, "backup/example/OrderController.java");
      await mkdir(dirname(backup), { recursive: true });
      await writeFile(backup, controllerSource);
      await controller.click();
      await enPanel
        .getByRole("alert")
        .getByText(/Search again\./)
        .waitFor();
      await enPanel.getByRole("button", { name: "Search again" }).click();
      await enPanel
        .getByText("Multiple declarations match example.OrderController.")
        .waitFor();
      if (screenshots)
        await en.screenshot({ path: `${screenshots}-en-ambiguous.png` });
      assert.equal(await controller.count(), 0);
      await rm(backup);
      await enPanel.getByRole("button", { name: "Search again" }).click();
      await controller.click();
      await enEditor
        .locator(".view-line")
        .filter({ hasText: "public class OrderController" })
        .waitFor();
      await enEditor.locator(".monaco-editor.focused").waitFor();
      await en.keyboard.insertText("/* selected class */ ");
      const selected = enEditor
        .locator(".view-line")
        .filter({ hasText: "/* selected class */" });
      await selected.waitFor();
      assert.match(
        (await selected.innerText()).replaceAll("\u00a0", " "),
        /\/\* selected class \*\/\s+public class OrderController/,
      );
      await en.keyboard.press("Control+z");
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

const javafxModulePath = process.env.GROVE_JAVAFX_MODULE_PATH;

test(
  "JavaFX の FXMLLoader で同じ FXML と Java の処理がつながる",
  { timeout: 30_000, skip: !javafxModulePath },
  async () => {
    assert(javafxModulePath);
    const scratch = await mkdtemp(join(tmpdir(), "grove-fxml-runtime-"));
    const packageDir = join(scratch, "example");
    const path = join(scratch, "order.fxml");
    try {
      await mkdir(packageDir);
      for (const [file, source] of [
        ["OrderController.java", controllerSource],
        ["OrderAction.java", actionSource],
        [
          "Probe.java",
          `package example;
import java.nio.file.Path;
import javafx.event.ActionEvent;
import javafx.fxml.FXMLLoader;
public final class Probe {
    public static void main(String[] args) throws Exception {
        var loader = new FXMLLoader(Path.of(args[0]).toUri().toURL());
        OrderAction action = loader.load();
        action.getOnAction().handle(new ActionEvent());
        OrderController controller = loader.getController();
        System.out.println(controller.clicked);
    }
}`,
        ],
      ])
        await writeFile(join(packageDir, file), source);
      const options = [
        "--module-path",
        javafxModulePath,
        "--add-modules",
        "javafx.fxml,javafx.graphics",
      ];
      execFileSync(
        "javac",
        [
          ...options,
          "example/Probe.java",
          "example/OrderAction.java",
          "example/OrderController.java",
        ],
        { cwd: scratch },
      );
      for (const [handler, result] of [
        ["save", "saved"],
        ["cancel", "cancelled"],
      ]) {
        await writeFile(path, fxmlSource.replace("#save", `#${handler}`));
        const output = execFileSync(
          "java",
          [...options, "-cp", ".", "example.Probe", path],
          { cwd: scratch, encoding: "utf8" },
        );
        assert.equal(output.trim(), result);
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
