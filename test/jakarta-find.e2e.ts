import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const repositoryPath = "billing/src/main/java/shop/InvoiceRepository.java";
const entityPath = "billing/src/main/java/shop/Invoice.java";
const repositorySource = `package shop;
import java.util.Optional;
import jakarta.data.repository.*;

@Repository
public interface InvoiceRepository {
  @Find Invoice lookup(@By("invoiceNumber") String number);
  @Find Optional<Invoice> optional(String invoiceNumber);
}
`;
const entitySource = `package shop;
import jakarta.persistence.*;

@Entity
public class Invoice {
  @Id private Long id;
  @Column(name = "invoice_no")
  private String invoiceNumber;
}
`;

test(
  "Chromium で Jakarta Data の引数から宣言を開き、保存前の編集と検索後の型や行の変化で移動を止める",
  {
    timeout: 75_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-jakarta-find-browser-"),
    );
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, source] of [
        [repositoryPath, repositorySource],
        [entityPath, entitySource],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Jakarta Data");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_JAKARTA_FIND_SCREENSHOTS;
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
        async function open(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 760 },
          });
          page.setDefaultTimeout(10_000);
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
                invoke: (operation: string, ...args: unknown[]) =>
                  Reflect.get(window, "invoke")(operation, ...args),
                on: () => () => {},
              });
            },
            { id: session.id, path: repositoryPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const method = editor
            .locator(".view-line")
            .filter({ hasText: "@Find Invoice lookup" });
          await method.waitFor();
          const title = locale === "ja" ? "JPA の宣言" : "JPA declarations";
          const opener = page.getByRole("button", { name: title });
          await opener.click();
          const panel = page.getByRole("region", { name: title });
          const search = panel.getByRole("button", {
            name:
              locale === "ja"
                ? "Jakarta Data の @Find 引数を調べる"
                : "Inspect Jakarta Data @Find parameters",
          });
          await search.click();
          const selectedPath = () =>
            page.evaluate(() =>
              JSON.parse(localStorage.getItem("selected") ?? "null"),
            );
          return { page, editor, method, opener, panel, search, selectedPath };
        }

        const japanese = await open("ja", 1280);
        const explicit = japanese.panel.getByRole("button", {
          name: /number → invoiceNumber.*Invoice\.java.*8 行.*@By/u,
        });
        await explicit.waitFor();
        await japanese.panel.getByText(/-parameters/u).waitFor();
        await japanese.panel
          .getByText(/依存 JAR と検索範囲外の生成ソース/u)
          .waitFor();
        if (screenshots)
          await japanese.page.screenshot({ path: `${screenshots}-ja.png` });
        await explicit.click();
        await japanese.editor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^8$/u })
          .waitFor();
        await japanese.editor
          .locator(".view-line")
          .filter({ hasText: "private String invoiceNumber;" })
          .waitFor();
        await japanese.editor.locator(".monaco-editor.focused").waitFor();
        assert.equal(await japanese.selectedPath(), entityPath);
        await japanese.page.close();

        const english = await open("en", 960);
        const currentCandidate = english.panel.getByRole("button", {
          name: /invoiceNumber → invoiceNumber.*Invoice\.java.*line 8.*Java source candidate/u,
        });
        await currentCandidate.waitFor();
        await english.panel
          .getByText(/Dependency JARs and generated sources/u)
          .waitFor();
        if (screenshots)
          await english.page.screenshot({ path: `${screenshots}-en.png` });
        const duplicate = join(
          session.cwd,
          "billing/src/main/java/other/Invoice.java",
        );
        await mkdir(dirname(duplicate));
        await writeFile(duplicate, entitySource);
        await currentCandidate.click();
        const stale = english.panel
          .getByRole("alert")
          .getByText(
            "Java files changed after the search. Inspect Jakarta Data @Find parameters again.",
          );
        await stale.waitFor();
        assert.equal(await english.selectedPath(), repositoryPath);
        await rm(duplicate);
        await english.search.click();
        await currentCandidate.waitFor();
        await writeFile(
          join(session.cwd, entityPath),
          "// Updated externally\n" + entitySource,
        );
        await currentCandidate.click();
        await stale.waitFor();
        assert.equal(await english.selectedPath(), repositoryPath);

        await english.method.click();
        await english.page.keyboard.press("Home");
        await english.page.keyboard.insertText("/* draft */ ");
        await english.panel.waitFor({ state: "detached" });
        await english.opener.click();
        await english.search.click();
        const updatedCandidate = english.panel.getByRole("button", {
          name: /invoiceNumber → invoiceNumber.*Invoice\.java.*line 9.*Java source candidate/u,
        });
        await updatedCandidate.waitFor();
        await updatedCandidate.click();
        await english.panel
          .getByRole("alert")
          .getByText("Save the current file, then search again.")
          .waitFor();
        await english.editor
          .locator(".view-line")
          .filter({ hasText: "/* draft */" })
          .waitFor();
        assert.equal(await english.selectedPath(), repositoryPath);
        assert.equal(
          await service.api.read(session.id, repositoryPath),
          repositorySource,
        );
        await english.page
          .getByRole("button", { name: "Save", exact: true })
          .click();
        await english.page.getByText("Saved", { exact: true }).waitFor();
        assert.match(
          await service.api.read(session.id, repositoryPath),
          /\/\* draft \*\//u,
        );
        await english.search.click();
        await updatedCandidate.waitFor();
        const savedRepository = await service.api.read(
          session.id,
          repositoryPath,
        );
        await writeFile(
          join(session.cwd, repositoryPath),
          "// Repository updated externally\n" + savedRepository,
        );
        await updatedCandidate.click();
        await stale.waitFor();
        await english.search.click();
        await updatedCandidate.click();
        const reloadMessage = english.panel
          .getByRole("alert")
          .getByText(/use Refresh changes first/u);
        await reloadMessage.waitFor();
        if (screenshots)
          await english.page.screenshot({
            path: `${screenshots}-en-reload.png`,
          });
        assert.equal(await english.selectedPath(), repositoryPath);
        await english.page
          .getByRole("button", { name: "Refresh changes" })
          .click();
        await english.editor
          .locator(".view-line")
          .filter({ hasText: "Repository updated externally" })
          .waitFor();
        await english.panel.waitFor({ state: "detached" });
        await english.opener.click();
        await english.search.click();
        await updatedCandidate.click();
        await english.editor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^9$/u })
          .waitFor();
        await english.editor.locator(".monaco-editor.focused").waitFor();
        assert.equal(await english.selectedPath(), entityPath);
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
