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

const producerPath = "orders/src/main/java/sample/Producer.java";
const listenerPath = "orders/src/main/java/sample/Listener.java";
const auditPath = "orders/src/main/java/sample/Audit.java";
const outsidePath = "billing/src/main/java/sample/Listener.java";
const producer = `package sample;
import org.springframework.kafka.core.KafkaTemplate;

class Producer {
  void submit(KafkaTemplate<String, String> template) {
    template.send("orders.created", "payload");
    template.send("orders.cancelled", "payload");
  }
}
`;
const listener = `package sample;
import org.springframework.kafka.annotation.KafkaListener;

class Listener {
  @KafkaListener(topics = {"orders.created", "orders.cancelled", "orders.deleted", "#{bean.topic}"}, containerFactory = "archiveKafka")
  void update(String event) {}
}
`;
const audit = `package sample;
import org.springframework.kafka.annotation.KafkaListener;

class Audit {
  @KafkaListener(topics = "orders.created")
  void record(String event) {}
}
`;

test(
  "Kafka の複数候補から送受信箇所を開き、編集中や保存版が変わったときは移動を止める",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-spring-kafka-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, source] of [
        [producerPath, producer],
        [listenerPath, listener],
        [auditPath, audit],
        [outsidePath, listener],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Kafka");
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_SPRING_KAFKA_SCREENSHOTS;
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
        async function open(locale: "ja" | "en", path: string, width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 800 },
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
            { id: session.id, path, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          await editor
            .locator(".view-line")
            .filter({ hasText: "orders.created" })
            .waitFor();
          const title = locale === "ja" ? "Kafka トピック" : "Kafka topics";
          const opener = page.getByRole("button", { name: title });
          const panel = page.getByRole("region", { name: title });
          async function filterKafka() {
            await page
              .getByRole("button", {
                name:
                  locale === "ja"
                    ? "このファイルの操作"
                    : "Actions for this file",
                exact: true,
              })
              .click();
            const query = page.getByRole("searchbox", {
              name:
                locale === "ja"
                  ? "ファイルの操作を検索"
                  : "Search file actions",
            });
            await query.fill(
              locale === "ja" ? "Kafka topics" : "Kafka トピック",
            );
            await opener.waitFor();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-actions.png`,
              });
            return query;
          }
          const selectedFile = () =>
            page.evaluate(() =>
              JSON.parse(localStorage.getItem("selected") ?? "null"),
            );
          async function expectPosition(path: string, line: number) {
            await editor
              .locator(".line-numbers.active-line-number")
              .filter({ hasText: new RegExp(`^${line}$`) })
              .waitFor();
            await editor.locator(".monaco-editor.focused").waitFor();
            assert.equal(await selectedFile(), path);
          }
          return {
            page,
            editor,
            opener,
            panel,
            selectedFile,
            expectPosition,
            filterKafka,
          };
        }

        const ja = await open("ja", producerPath, 1380);
        await ja.filterKafka();
        await ja.opener.press("Enter");
        await ja.panel.getByRole("combobox").waitFor();
        await ja.panel
          .getByRole("button", { name: "閉じる", exact: true })
          .press("Enter");
        await ja.panel.waitFor({ state: "hidden" });
        assert(
          await ja.opener.evaluate(
            (button) => document.activeElement === button,
          ),
        );
        await ja.opener.click();
        const listenerButton = ja.panel.getByRole("button", {
          name: `受信 · ${listenerPath}（5 行 28 列）`,
        });
        const auditButton = ja.panel.getByRole("button", {
          name: `受信 · ${auditPath}（5 行 27 列）`,
        });
        await listenerButton.waitFor();
        await auditButton.waitFor();
        assert.equal(
          await ja.panel.getByRole("button", { name: /billing/ }).count(),
          0,
        );
        await ja.panel.getByText(/接続先、実際の配送/).waitFor();
        if (screenshots)
          await ja.page.screenshot({ path: `${screenshots}-ja.png` });
        await listenerButton.click();
        await ja.expectPosition(listenerPath, 5);

        await ja.opener.click();
        const origin = ja.panel.getByRole("combobox", {
          name: "このファイルの送受信",
        });
        await origin.selectOption({ index: 2 });
        await ja.panel
          .getByText("同じソースルートに相手側の候補が見つかりません。")
          .waitFor();
        await origin.selectOption({ index: 3 });
        await ja.panel
          .getByText("この箇所のトピック名をコードから確定できません。")
          .waitFor();
        await origin.selectOption({ index: 0 });
        await ja.panel
          .getByRole("button", { name: `送信 · ${producerPath}（6 行 19 列）` })
          .click();
        await ja.expectPosition(producerPath, 6);
        await ja.opener.click();
        await origin.selectOption({ index: 1 });
        await ja.panel
          .getByRole("button", { name: `受信 · ${listenerPath}（5 行 46 列）` })
          .click();
        await ja.expectPosition(listenerPath, 5);
        await ja.opener.click();
        await ja.panel
          .getByRole("button", { name: `送信 · ${producerPath}（7 行 19 列）` })
          .waitFor();
        assert.equal(await origin.inputValue(), "1");
        await ja.page.close();

        const en = await open("en", listenerPath, 860);
        const enQuery = await en.filterKafka();
        await en.opener.press("Enter");
        await en.panel.getByRole("combobox").waitFor();
        await enQuery.fill("Check syntax");
        await en.opener.waitFor({ state: "hidden" });
        await en.panel
          .getByRole("button", { name: "Close", exact: true })
          .press("Enter");
        await en.panel.waitFor({ state: "hidden" });
        assert(
          await enQuery.evaluate((input) => document.activeElement === input),
        );
        await enQuery.fill("Kafka トピック");
        await en.opener.click();
        const previous = en.panel.getByRole("button", {
          name: `Send · ${producerPath} (line 6, column 19)`,
        });
        await previous.waitFor();
        await writeFile(
          join(session.cwd, producerPath),
          "// shifted\n" + producer,
        );
        await previous.click();
        await en.panel
          .getByRole("alert")
          .getByText(
            "Java files changed after the search. Search for Kafka topics again.",
          )
          .waitFor();
        assert.equal(await en.selectedFile(), listenerPath);
        if (screenshots)
          await en.page.screenshot({ path: `${screenshots}-en-stale.png` });
        await en.panel.getByRole("button", { name: "Search again" }).click();
        const current = en.panel.getByRole("button", {
          name: `Send · ${producerPath} (line 7, column 19)`,
        });
        await current.waitFor();
        assert(
          await current.evaluate(
            (button) => button.scrollWidth <= button.clientWidth,
          ),
        );
        if (screenshots)
          await en.page.screenshot({ path: `${screenshots}-en.png` });
        await current.click();
        await en.expectPosition(producerPath, 7);
        await en.page.keyboard.press("Control+End");
        await en.page.keyboard.insertText("// saved while tracing\n");
        await en.opener.click();
        await en.panel.getByText("Save this file before searching.").waitFor();
        await en.page
          .getByRole("button", { name: "Save", exact: true })
          .click();
        await en.page.getByText("Saved", { exact: true }).waitFor();
        assert(
          (await service.api.read(session.id, producerPath)).endsWith(
            "// saved while tracing\n",
          ),
        );
        await en.opener.click();
        await en.panel
          .getByRole("combobox", {
            name: "Send and receive sites in this file",
          })
          .selectOption({ index: 0 });
        await en.panel
          .getByRole("button", {
            name: `Receive · ${listenerPath} (line 5, column 28)`,
          })
          .waitFor();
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
