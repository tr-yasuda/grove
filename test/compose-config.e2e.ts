import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

declare global {
  interface Window {
    composeConfigBrowserInvoke: Window["grove"]["invoke"];
  }
}

const base = `name: grocery
services:
  api:
    image: alpine:base
    depends_on: [db]
    ports: ["8000:80"]
    expose: ["7777"]
    environment: {FIXTURE_TOKEN: synthetic-do-not-display}
  db:
    image: "postgres:\${HOME:-fixture}-\${DOCKER_CONFIG:-isolated}-\${GROVE_COMPOSE_TEST_TAG:-local}"
  migrations:
    image: alpine:fixture
    profiles: [tools]
`;
const override = `services:
  api:
    image: !override alpine:local
    ports: !override
      - target: 80
        published: "8080"
        host_ip: 127.0.0.1
        protocol: TCP
      - "0:90"
`;
const realCli = process.env.GROVE_COMPOSE_REAL_CLI === "1";
const screenshots = process.env.GROVE_COMPOSE_CONFIG_SCREENSHOTS;

test("作業ツリーの Compose 構成をファイル順とプロファイルを指定して確認する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-compose-config-e2e-"));
  const repo = join(scratch, "repo");
  const bin = join(scratch, "bin");
  const originalPath = process.env.PATH;
  const originalWorktrees = process.env.ADE_WORKTREES;
  let service: Service | undefined;
  let browser: Awaited<ReturnType<typeof launchChromium>> | undefined;
  try {
    await Promise.all([mkdir(repo), mkdir(bin)]);
    const git = (...args: string[]) =>
      execFileSync("git", [...testGitIdentity, ...args], {
        cwd: repo,
        stdio: "ignore",
      });
    git("init", "-b", "main");
    await writeFile(join(repo, ".gitignore"), ".env\n");
    await writeFile(join(repo, "compose.yaml"), base);
    await writeFile(join(repo, " compose.local.yaml"), override);
    await writeFile(
      join(repo, "compose.local.yaml"),
      override.replace("alpine:local", "alpine:trimmed"),
    );
    await writeFile(join(repo, "compose.empty.yaml"), "# empty override\n");
    git("add", ".");
    git("commit", "-m", "Compose の設定");

    if (!realCli) {
      await writeFile(
        join(bin, "docker"),
        `#!${process.execPath}
const { readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const document = readFileSync(0, 'utf8');
if (!args.includes('compose') || !args.includes('config') ||
    !document.includes('alpine:base') || !document.includes('alpine:local')) process.exit(91);
const api = { image: 'alpine:local', depends_on: { db: {} },
  ports: [
    { target: 80, published: '8080', host_ip: '127.0.0.1', protocol: 'TCP' },
    { target: 90, published: '0', protocol: 'tcp' }
  ],
  expose: ['7777'], environment: { FIXTURE_TOKEN: 'synthetic-do-not-display' }};
const services = { api, db: { image: 'postgres:fixture-isolated-local' } };
if (args[args.indexOf('--profile') + 1] === 'tools') services.migrations = { image: 'alpine:fixture' };
console.log(JSON.stringify({ name: 'grocery', services }));
`,
        { mode: 0o700 },
      );
      process.env.PATH = `${bin}:${originalPath}`;
    }
    process.env.ADE_WORKTREES = join(scratch, "trees");
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const session = await service.create(repo, "注文 API");
    await writeFile(
      join(session.cwd, ".env"),
      "GROVE_COMPOSE_TEST_TAG=synthetic-ignore-dotenv\n",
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
    const requests: unknown[][] = [];
    browser = await launchChromium();
    for (const locale of ["ja", "en"] as const) {
      const english = locale === "en";
      const page = await browser.newPage({
        viewport: { width: english ? 480 : 1060, height: 800 },
      });
      await page.exposeFunction(
        "composeConfigBrowserInvoke",
        (key: string, ...args: unknown[]) => {
          if (key === "composeConfig") requests.push(args);
          return dispatchDesktopRequest(handlers, key, args);
        },
      );
      await page.addInitScript((language) => {
        localStorage.setItem("grove.locale", language);
        window.grove = {
          invoke: window.composeConfigBrowserInvoke,
          on: () => () => {},
        };
      }, locale);
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const palette = english ? "Command palette" : "コマンドパレット";
      const open = page.getByRole("button", { name: palette, exact: true });
      await open.press("Enter");
      const search = page.getByRole("combobox", { name: palette });
      const title = english
        ? "Inspect Docker Compose configuration"
        : "Docker Compose の実効構成";
      await search.fill(title);
      await page
        .getByRole("option", { name: new RegExp(title, "i") })
        .waitFor();
      await search.press("Enter");
      const panel = page.getByRole("dialog", { name: title });
      assert.equal(requests.length, english ? 2 : 0);
      const input = panel.getByRole("textbox", {
        name: english
          ? "Configuration files (applied top to bottom)"
          : "設定ファイル（上から適用）",
      });
      await input.fill("compose.yaml\n compose.local.yaml\ncompose.empty.yaml");
      const load = panel.getByRole("button", {
        name: english ? "Load configuration" : "構成を取得",
      });
      await load.press("Enter");
      await panel.getByText("alpine:local", { exact: true }).waitFor();
      await panel
        .getByText("postgres:fixture-isolated-local", { exact: true })
        .waitFor();
      await panel
        .getByText(
          english ? "Auto-assigned → 90/tcp" : "自動割り当て → 90/tcp",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await panel.getByText("migrations", { exact: true }).count(),
        0,
      );
      const profiles = panel.getByRole("textbox", {
        name: english
          ? "Profiles (space- or comma-separated)"
          : "プロファイル（空白またはカンマ区切り）",
      });
      await profiles.fill("tools");
      assert.equal(
        await panel.getByText("alpine:local", { exact: true }).count(),
        0,
      );
      await load.press("Enter");
      await panel
        .getByRole("heading", { name: "migrations", exact: true })
        .waitFor();
      await panel
        .getByText(english ? "Published ports" : "公開ポート", { exact: true })
        .waitFor();
      await panel
        .getByText("127.0.0.1:8080 → 80/TCP", { exact: true })
        .waitFor();
      assert.equal(await panel.locator("dd").getByText(/7777/u).count(), 0);
      assert.deepEqual(requests.at(-1)?.[2], {
        files: ["compose.yaml", " compose.local.yaml", "compose.empty.yaml"],
        profiles: ["tools"],
      });
      assert.doesNotMatch(
        await panel.innerText(),
        /alpine:base|alpine:trimmed|8000|FIXTURE_TOKEN|synthetic-/u,
      );
      assert.equal(
        await panel
          .getByRole("region", {
            name: english ? "Project grocery" : "プロジェクト grocery",
          })
          .evaluate(
            (region) =>
              region === document.activeElement &&
              region.scrollWidth <= region.clientWidth,
          ),
        true,
      );
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `${locale}.png`) });
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert.equal(
        await open.evaluate((button) => button === document.activeElement),
        true,
      );
      await page.close();
    }
  } finally {
    await browser?.close();
    await service?.shutdown();
    service?.store.db.close();
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = originalWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
});
