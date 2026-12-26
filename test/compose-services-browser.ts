import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

declare global {
  interface Window {
    composeBrowserInvoke: Window["grove"]["invoke"];
  }
}

const scratch = await mkdtemp(join(tmpdir(), "grove-compose-browser-"));
const repo = join(scratch, "repo");
const config = join(scratch, "docker-config");
const bin = join(scratch, "bin");
const host = "unix:///run/user/1000/docker.sock";
const fixtureLog = "Obsolete cache cleared for the test runner";
const screens = process.env.GROVE_COMPOSE_SCREENSHOTS;
let browser: Browser | undefined;
let service: Service | undefined;
try {
  await Promise.all([mkdir(repo), mkdir(config), mkdir(bin)]);
  const git = (...args: string[]) =>
    execFileSync("git", [...testGitIdentity, ...args], {
      cwd: repo,
      stdio: "ignore",
    });
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "test");
  process.env.ADE_WORKTREES = join(scratch, "trees");
  process.env.DOCKER_CONFIG = config;
  process.env.DOCKER_HOST = host;
  delete process.env.DOCKER_CONTEXT;
  process.env.PATH = `${bin}:${process.env.PATH}`;

  service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const session = await service.create(repo, "注文サービス");
  const containers = [
    { service: "api", id: "a".repeat(64), state: "running" },
    { service: "worker", id: "b".repeat(64), state: "exited" },
    { service: "batch", id: "c".repeat(64), state: "created" },
  ].map((row) => ({
    ...row,
    name: `orders-${row.service}-1`,
    project: "orders",
    oneOff: "False",
    worktree: session.cwd,
  }));
  await writeFile(
    join(bin, "docker"),
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'context' && args[1] === 'show') console.log('default');
else if (args[0] === 'context' && args[1] === 'inspect') console.log(${JSON.stringify(host)});
else if (args[0] === '--host' && args[1] === ${JSON.stringify(host)} && args[2] === 'container') {
  if (args[3] === 'ls' && args.includes(${JSON.stringify(`label=com.docker.compose.project.working_dir=${session.cwd}`)})) {
    for (const row of ${JSON.stringify(containers)}) console.log(JSON.stringify(row));
  } else if (args[3] === 'logs' && args.at(-1) === ${JSON.stringify(containers[1].id)}) {
    for (let line = 1; line <= 32; line++) console.log('2026-12-26T17:30:03.000000000Z Worker step ' + line);
    console.log('2026-12-26T17:30:04.000000000Z ' + ${JSON.stringify(fixtureLog)});
  } else process.exit(91);
} else process.exit(91);
`,
    { mode: 0o700 },
  );
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "[]",
    choose: async () => undefined,
    terminalDrained: () => {},
    input: () => {},
    terminal: async () => {},
  };
  const calls: string[] = [];
  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1120, height: 780 },
  });
  await page.exposeFunction(
    "composeBrowserInvoke",
    (key: string, ...args: unknown[]) => {
      calls.push(key);
      return dispatchDesktopRequest(handlers, key, args);
    },
  );
  await page.addInitScript(() => {
    window.grove = { invoke: window.composeBrowserInvoke, on: () => () => {} };
  });
  await page.goto(new URL("../dist/index.html", import.meta.url).href);

  for (const locale of ["ja", "en"]) {
    if (locale === "en") {
      await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
      await page.setViewportSize({ width: 540, height: 780 });
      await page.reload();
    }
    const english = locale === "en";
    const title = english
      ? "Docker Compose services"
      : "Docker Compose サービス";
    const commandPalette = page.getByRole("button", {
      name: english ? "Command palette" : "コマンドパレット",
      exact: true,
    });
    await commandPalette.press("Enter");
    const search = page.getByRole("combobox", {
      name: english ? "Command palette" : "コマンドパレット",
    });
    await search.fill(title);
    await page.getByRole("option", { name: new RegExp(title, "i") }).waitFor();
    await search.press("Enter");
    const panel = page.getByRole("dialog", { name: title });
    const refresh = panel.getByRole("button", {
      name: english ? "Refresh status" : "状態を取得",
    });
    await refresh.waitFor();
    assert.deepEqual(
      calls.filter((key) => key.startsWith("compose")),
      [],
    );
    await refresh.press("Enter");
    await panel
      .getByText(english ? "Running" : "実行中", { exact: true })
      .waitFor();
    await panel
      .getByText(english ? "Exited" : "終了", { exact: true })
      .waitFor();
    await panel
      .getByRole("button", {
        name: english
          ? "Show logs for orders-worker-1"
          : "orders-worker-1 のログを表示",
      })
      .click();
    await panel.getByText(new RegExp(fixtureLog)).waitFor();
    const pre = panel.locator("pre");
    assert.ok(
      await refresh.evaluate((button) => {
        const bounds = button.getBoundingClientRect();
        const dialog = button.closest(".dialog")?.getBoundingClientRect();
        return (
          dialog && bounds.top >= dialog.top && bounds.bottom <= dialog.bottom
        );
      }),
    );
    assert.ok(
      await pre.evaluate(
        (output) =>
          output.scrollTop > 0 &&
          output.scrollHeight - output.clientHeight - output.scrollTop <= 1,
      ),
    );
    assert.deepEqual(
      calls.filter((key) => key.startsWith("compose")),
      ["composeStatus", "composeLogs"],
    );
    if (screens)
      await page.screenshot({ path: join(screens, `${locale}.png`) });
    assert.ok(
      await page.evaluate(
        (line) =>
          !Object.values(localStorage).some((value) => value.includes(line)),
        fixtureLog,
      ),
    );
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    assert.ok(
      await commandPalette.evaluate(
        (element) => element === document.activeElement,
      ),
    );
    calls.length = 0;
  }
  assert.deepEqual(service.store.events(session.id), []);
} finally {
  await browser?.close();
  await service?.shutdown();
  service?.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
