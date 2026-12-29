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

const javaRoot = "orders/src/main/java/example";
const consumerPath = `${javaRoot}/Consumer.java`;
const portsPath = `${javaRoot}/Ports.java`;
const consumer = `package example;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

@Service class Consumer {
    @Autowired Port mainPort;
    Consumer(@Qualifier("history") Port auditPort) {}
}
interface Port {}
`;
const config = `package example;
import org.springframework.context.annotation.*;
import org.springframework.beans.factory.annotation.Qualifier;

@Configuration(proxyBeanMethods = false)
class Ports {
    @Bean @Primary
    Port livePort() { return null; }

    @Bean(name = {"audit", "history"}) @Profile("staging") @Qualifier("audit-log")
    Port auditPort() { return null; }
}
`;

test(
  "Spring Bean を候補から選んで開き、検索後のソース追加では移動を止める",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable() ? false : "JDK 17 以降が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-spring-beans-browser-"),
    );
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, content] of [
        [consumerPath, consumer],
        [portsPath, config],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), content);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Spring Beans");
      const screenshots = process.env.GROVE_SPRING_BEANS_SCREENSHOTS;
      const browser = await launchChromium();
      try {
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
        const errors: string[] = [];
        for (const locale of ["ja", "en"] as const) {
          const japanese = locale === "ja";
          const page = await browser.newPage({
            viewport: { width: japanese ? 1320 : 780, height: 800 },
          });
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
                invoke: (operation: string, ...args: unknown[]) =>
                  Reflect.get(window, "invoke")(operation, ...args),
                on: () => () => {},
              });
            },
            { id: session.id, path: consumerPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const currentFile = () =>
            page.evaluate(() =>
              JSON.parse(localStorage.getItem("selected") ?? "null"),
            );
          const title = japanese
            ? "Spring Bean の候補"
            : "Spring bean candidates";
          const opener = page.getByRole("button", { name: title, exact: true });
          const panel = page.getByRole("region", { name: title });
          const injection = editor.locator(".view-line").filter({
            hasText: japanese
              ? "@Autowired Port mainPort;"
              : 'Consumer(@Qualifier("history") Port auditPort)',
          });
          await injection.click();
          await page.keyboard.press("End");
          for (let column = 0; column < (japanese ? 1 : 5); column++)
            await page.keyboard.press("ArrowLeft");
          await page
            .getByRole("button", {
              name: japanese ? "このファイルの操作" : "Actions for this file",
              exact: true,
            })
            .click();
          await page
            .getByRole("searchbox", {
              name: japanese ? "ファイルの操作を検索" : "Search file actions",
            })
            .fill(japanese ? "spring bean candidates" : "spring bean の候補");
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-actions.png`,
            });
          await opener.press("Enter");
          const audit = panel.getByRole("button", { name: /^audit\b/ });
          await audit.waitFor();
          assert.equal(await currentFile(), consumerPath);
          assert.equal(
            await panel.getByRole("button", { name: /^livePort\b/ }).count(),
            japanese ? 1 : 0,
          );
          await panel.getByText(/@Profile.*staging/u).waitFor();
          if (!japanese) await panel.getByText(/Matched by alias/u).waitFor();
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          if (japanese) {
            await writeFile(
              join(session.cwd, javaRoot, "Extra.java"),
              "package example; class Extra {}\n",
            );
            await audit.click();
            await panel
              .getByRole("alert")
              .filter({ hasText: /検索後に Java ファイルが変わりました/ })
              .waitFor();
            assert.equal(await currentFile(), consumerPath);
            if (screenshots)
              await page.screenshot({ path: `${screenshots}-ja-stale.png` });
            await panel
              .getByRole("button", { name: "再検索", exact: true })
              .click();
            await audit.waitFor();
            await audit.press("Enter");
          } else {
            await panel.press("Escape");
            await panel.waitFor({ state: "hidden" });
            assert(
              await opener.evaluate(
                (button) => button === document.activeElement,
              ),
            );
            await opener.press("Enter");
            await audit.press("Enter");
          }
          await editor
            .locator(".active-line-number")
            .getByText("10", { exact: true })
            .waitFor();
          assert.equal(await currentFile(), portsPath);
          await editor.locator(".monaco-editor.focused").waitFor();
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-target.png`,
            });
          await page.close();
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
