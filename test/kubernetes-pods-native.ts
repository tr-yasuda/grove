import { withTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BaseWindow, MessageBoxOptions } from "electron";
import { _electron } from "playwright";
import { Service } from "../src/service.ts";
import {
  fixtureKubernetes,
  fixturePod,
  fixturePodPath,
} from "./fixtures/kubernetesApi.ts";
import { fixtureKubernetesSession } from "./fixtures/kubernetesSession.ts";

const project = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const root = mkdtempSync(join(tmpdir(), "grove-kubernetes-electron-"));
const profile = join(root, "profile");
const resources = new AsyncDisposableStack();
resources.defer(() => rmSync(root, { recursive: true, force: true }));
const requests: string[] = [];
const token = "fixture-native-temporary";
const log = "electronic receipts fixture: previous terminated process";
try {
  mkdirSync(profile);
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  try {
    await fixtureKubernetesSession(service, root, "領収書の調査");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const fixture = await fixtureKubernetes(root, (request, response) => {
    const address = new URL(request.url ?? "", "https://fixture.invalid");
    requests.push(address.pathname);
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
    } else if (address.pathname === fixturePodPath) {
      response.end(JSON.stringify(fixturePod));
    } else if (
      address.pathname === fixturePodPath + "/log" &&
      address.searchParams.get("previous") === "true"
    ) {
      response.writeHead(200, { "content-type": "text/plain" }).end(log);
    } else response.writeHead(404).end();
  });
  resources.defer(() => fixture.close());
  const app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: project,
    env: {
      ...process.env,
      ADE_WORKTREES: join(root, "trees"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "data"),
    },
    timeout: 20_000,
  });
  await withTestApp(app, async () => {
    await app.evaluate(({ dialog }) => {
      // Network and IPC run as shipped. Replace the operator's choice at the OS dialog boundary.
      const messages: string[] = [];
      Object.assign(globalThis, { kubernetesPrompts: messages });
      dialog.showMessageBox = async (
        ...args: [MessageBoxOptions] | [BaseWindow, MessageBoxOptions]
      ) => {
        const options = args.length === 1 ? args[0] : args[1];
        if (options.title !== "Kubernetes Pod")
          throw Error("予期しないネイティブダイアログです。");
        messages.push(options.detail ?? "");
        return {
          response: messages.length === 1 ? 0 : 1,
          checkboxChecked: false,
        };
      };
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    await page
      .getByRole("button", { name: "コマンドパレット", exact: true })
      .press("Enter");
    const command = page.getByRole("combobox", { name: "コマンドパレット" });
    await command.fill("Kubernetes Pod");
    await page
      .getByRole("option", { name: "Kubernetes Pod", exact: false })
      .waitFor();
    await command.press("Enter");
    const panel = page.getByRole("dialog", { name: "Kubernetes Pod" });
    await panel
      .getByRole("textbox", { name: "API サーバー" })
      .fill(fixture.server);
    await panel.getByRole("textbox", { name: "名前空間" }).fill("payments");
    await panel.getByRole("textbox", { name: "Pod 名" }).fill("receipts-7");
    await panel.getByText("認証と CA", { exact: true }).click();
    await panel.getByLabel("Bearer トークン").fill(token);
    await panel
      .getByRole("textbox", { name: "CA 証明書（PEM）" })
      .fill(fixture.ca);
    await panel.getByText("認証と CA", { exact: true }).click();
    const status = panel.getByRole("button", { name: "状態を取得" });
    await status.click();
    await panel.getByText("取得を許可しませんでした。").waitFor();
    assert.deepEqual(requests, []);
    await status.click();
    await panel.getByText("Running", { exact: true }).waitFor();
    await panel
      .getByRole("combobox", { name: "ログの種類" })
      .selectOption("previous");
    await panel.getByRole("button", { name: "ログを取得" }).click();
    await panel.getByText(log).waitFor();
    assert.deepEqual(requests, [
      fixturePodPath,
      fixturePodPath,
      fixturePodPath + "/log",
      fixturePodPath,
    ]);
    const prompts: unknown = await app.evaluate(() =>
      Reflect.get(globalThis, "kubernetesPrompts"),
    );
    assert.ok(Array.isArray(prompts));
    assert.equal(prompts.length, 3);
    assert.ok(
      prompts.every(
        (description) =>
          typeof description === "string" &&
          description.includes(fixture.server) &&
          description.includes("領収書の調査") &&
          description.includes("payments") &&
          description.includes("receipts-7") &&
          !description.includes(token) &&
          !description.includes(fixture.ca.trim()),
      ),
    );
    assert.match(prompts[2], /コンテナ  api\n直前の終了ログ/);
    await panel.getByRole("button", { name: "Pod パネルを閉じる" }).click();
  });
  for (const file of readdirSync(profile, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const saved = readFileSync(join(file.parentPath, file.name));
    assert.ok(
      !saved.includes(token) &&
        !saved.includes(log) &&
        !saved.includes(fixture.ca.trim()),
    );
  }
} finally {
  await resources.disposeAsync();
}
