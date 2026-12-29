import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const chart = "deploy/Chart.yaml";
const resources = "deploy/templates/resources.yaml";
const screenshots = process.env.GROVE_HELM_SCREENSHOTS;

function needsHelm() {
  if (process.platform !== "linux") return "Linux の隔離環境が必要です。";
  try {
    execFileSync("helm", ["version", "--short"], { stdio: "ignore" });
    execFileSync("bwrap", ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    if (process.env.GROVE_TEST_HELM === "1")
      throw Error("Helm と bubblewrap を PATH に入れてください。");
    return "Helm と bubblewrap が必要です。";
  }
}

const configMap = `apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-settings
  namespace: {{ .Release.Namespace }}
data:
  password: {{ .Values.password | quote }}
`;

const serviceTemplate = `---
apiVersion: v1
kind: Service
metadata:
  name: legacy
  namespace: {{ .Release.Namespace }}
`;

const secretTemplate = `---
apiVersion: v1
kind: Secret
metadata:
  name: keys
  namespace: {{ .Release.Namespace }}
stringData:
  token: browser-secret-marker
`;

test(
  "Chart.yaml から同じ条件で描画してリソース差分を確認し、未保存の本文を保つ",
  { skip: needsHelm() },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-helm-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const repository = join(scratch, "repo");
    const chartText = "apiVersion: v2\nname: sample\nversion: 0.1.0\n";
    try {
      await mkdir(join(repository, "deploy", "templates"), { recursive: true });
      await writeFile(join(repository, chart), chartText);
      await writeFile(join(repository, resources), configMap + serviceTemplate);
      await writeFile(
        join(repository, "first.yaml"),
        "password: first-marker\n",
      );
      await writeFile(join(repository, "last.yaml"), "password: base-marker\n");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository, encoding: "utf8" });
      git("init", "-qb", "main");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "試験用チャート");
      const session = await service.api.create(
        repository,
        "Helm チャートを確認",
      );
      await writeFile(join(session.cwd, resources), configMap + secretTemplate);
      await writeFile(
        join(session.cwd, "last.yaml"),
        "password: workspace-marker\n",
      );
      const browser = await launchChromium();
      try {
        for (const locale of ["ja", "en"] as const) {
          const tr = (ja: string, en: string) => (locale === "ja" ? ja : en);
          const page = await browser.newPage({
            viewport:
              locale === "ja"
                ? { width: 1440, height: 1000 }
                : { width: 800, height: 840 },
          });
          page.setDefaultTimeout(8_000);
          const errors: Error[] = [];
          page.on("pageerror", (error) => errors.push(error));
          await page.exposeFunction(
            "invoke",
            (operation: string, ...args: unknown[]) =>
              dispatchDesktopRequest(
                {
                  ...service.api,
                  flushDraftStorage: () => {},
                  reloadRenderer: async () => {},
                  setDialogLanguage: () => {},
                  pluginCatalog: async () => "",
                  choose: async () => undefined,
                  terminal: async () => {},
                  input: () => {},
                  terminalDrained: () => {},
                },
                operation,
                args,
              ),
          );
          await page.addInitScript(
            ({ session, locale }) => {
              localStorage.setItem("current", JSON.stringify(session));
              localStorage.setItem("grove.locale", locale);
              window.grove = {
                invoke: (method, ...args) => window.invoke(method, ...args),
                on: () => () => {},
              };
            },
            { session: session.id, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          await page
            .getByRole("button", { name: tr("ファイル", "Files"), exact: true })
            .click();
          await page.getByTitle("deploy/", { exact: true }).click();
          await page.getByTitle(chart, { exact: true }).click();

          const title = tr("Helm の変更を比較", "Compare Helm changes");
          const opener = page.getByRole("button", { name: title, exact: true });
          await opener.click();
          const panel = page.getByRole("region", { name: title });
          const release = panel.getByRole("textbox", {
            name: tr("リリース名", "Release"),
            exact: true,
          });
          assert(
            await release.evaluate((input) => input === document.activeElement),
          );
          await release.fill("orders");
          await panel
            .getByRole("textbox", {
              name: tr("名前空間", "Namespace"),
              exact: true,
            })
            .fill("staging");
          await panel
            .getByRole("textbox", { name: /値ファイル|Values files/ })
            .fill("first.yaml\nlast.yaml");
          const compare = panel.getByRole("button", {
            name: tr("比較する", "Compare"),
            exact: true,
          });
          await compare.click();
          const settings = panel.getByRole("row", { name: /orders-settings/ });
          await settings.waitFor();
          assert.deepEqual(await settings.getByRole("cell").allTextContents(), [
            tr("変更", "Changed"),
            "ConfigMap",
            "staging",
            "orders-settings",
          ]);
          assert.deepEqual(
            await panel
              .getByRole("row", { name: /Secret/ })
              .getByRole("cell")
              .allTextContents(),
            [tr("追加", "Added"), "Secret", "staging", "keys"],
          );
          assert.deepEqual(
            await panel
              .getByRole("row", { name: /Service/ })
              .getByRole("cell")
              .allTextContents(),
            [tr("削除", "Removed"), "Service", "staging", "legacy"],
          );
          assert.doesNotMatch(
            await panel.innerText(),
            /(?:browser-secret|base|workspace|first)-marker/,
          );
          const table = panel.getByRole("table");
          assert(
            await table.evaluate((element) => {
              const report = element.getBoundingClientRect();
              const bounds = element
                .closest("section")!
                .getBoundingClientRect();
              return (
                report.top >= bounds.top && report.bottom <= bounds.bottom + 1
              );
            }),
            "比較結果が狭いパネルに収まる",
          );
          const heading = panel.getByRole("heading", {
            name: title,
            exact: true,
          });
          const dismiss = panel.getByRole("button", {
            name: tr("閉じる", "Close"),
            exact: true,
          });
          for (const control of [heading, dismiss]) {
            assert(
              await control.evaluate((element) => {
                const controlBounds = element.getBoundingClientRect();
                const panelBounds = element
                  .closest("section")!
                  .getBoundingClientRect();
                return (
                  controlBounds.top >= panelBounds.top &&
                  controlBounds.bottom <= panelBounds.bottom
                );
              }),
              "比較結果へ移動した後も見出しと閉じる操作が見える",
            );
          }
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });

          await panel
            .getByRole("button", { name: tr("閉じる", "Close"), exact: true })
            .click();
          assert(
            await opener.evaluate(
              (button) => button === document.activeElement,
            ),
          );
          if (locale === "ja") {
            const editor = page.locator(".monaco-editor .view-line");
            await editor.first().click();
            await page.keyboard.press("Control+End");
            await page.keyboard.insertText("# 保存前の編集\n");
            await editor.filter({ hasText: "保存前の編集" }).waitFor();
            await opener.click();
            await panel
              .getByText("このファイルを保存してから比較してください。")
              .waitFor();
            assert(await compare.isDisabled());
            assert.equal(
              await readFile(join(session.cwd, chart), "utf8"),
              chartText,
            );
          }
          assert.deepEqual(errors, []);
          await page.close();
        }
      } finally {
        await browser.close();
      }
      assert.equal(
        await readFile(join(repository, resources), "utf8"),
        configMap + serviceTemplate,
      );
      assert.equal(git("status", "--porcelain"), "");
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
