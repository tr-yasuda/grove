import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import {
  samplePom,
  springArchive,
  springMetadata,
} from "./fixtures/springInitializr.ts";

const screenshots = process.env.GROVE_SPRING_SCREENSHOTS;

async function openGrove(
  page: Page,
  service: Service,
  parent: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(8_000);
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        choose: async () => undefined,
        chooseSpringProjectParent: () => service.springProjects.choose(parent),
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      method,
      args,
    ),
  );
  await page.addInitScript((language) => {
    localStorage.setItem("grove.locale", language);
    window.grove = { invoke: window.invoke, on: () => () => {} };
  }, locale);
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

test(
  "Spring Initializr で選んだ依存関係を生成し、専用作業ツリーで pom.xml を開く",
  { skip: process.platform !== "linux" },
  async (context) => {
    const scratch = await realpath(
      await mkdtemp(join(tmpdir(), "grove-spring-browser-")),
    );
    const parent = join(scratch, "projects");
    await mkdir(parent);
    const restoreFetch = globalThis.fetch;
    const worktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "grove.sqlite"), () => {});
    const browser = await launchChromium();
    context.after(async () => {
      globalThis.fetch = restoreFetch;
      if (worktrees === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = worktrees;
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    });
    const requests: URL[] = [];
    const archiveDelivery = deferred<void>();
    globalThis.fetch = async (input) => {
      assert(input instanceof URL);
      requests.push(input);
      assert.equal(input.origin, "https://start.spring.io");
      if (input.pathname === "/") return Response.json(springMetadata);
      assert.equal(input.pathname, "/starter.tgz");
      await archiveDelivery.promise;
      return springArchive(scratch);
    };

    const page = await browser.newPage({
      viewport: { width: 1360, height: 820 },
    });
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await openGrove(page, service, parent, "ja");
    const entry = page.getByRole("dialog", { name: "新規セッション" });
    await entry
      .getByRole("button", { name: "Spring Initializr で作成" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Spring Initializr で作成",
    });
    await dialog.waitFor();
    assert.deepEqual(
      requests.map(({ pathname }) => pathname),
      [],
    );
    await dialog
      .getByRole("button", { name: "作成オプションを読み込む" })
      .click();
    await dialog
      .getByRole("combobox", { name: "Java", exact: true })
      .selectOption("17");
    await dialog.getByText("依存関係 (0)", { exact: true }).click();
    const search = dialog.getByRole("searchbox", { name: "依存関係を検索" });
    await search.fill("no match");
    await dialog
      .getByText("一致する依存関係がありません。", { exact: true })
      .waitFor();
    await search.fill("spring web");
    await dialog.getByRole("checkbox", { name: /Spring Web/ }).check();
    await dialog.getByRole("button", { name: "親フォルダーを選択" }).click();
    const project = join(parent, "demo");
    await dialog.getByText(project, { exact: true }).waitFor();
    assert.equal(requests.length, 1);
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, "spring-initializr-ja.png"),
      });
    await dialog.getByRole("button", { name: "作成して初期コミット" }).click();
    await dialog.getByRole("button", { name: "作成中…" }).waitFor();
    await page.reload();
    await entry
      .getByRole("button", { name: "Spring Initializr で作成" })
      .click();
    await dialog
      .getByText("Spring プロジェクトを作成中…", { exact: true })
      .waitFor();
    archiveDelivery.resolve();
    const use = dialog.getByRole("button", { name: "新規セッションに使う" });
    await use.waitFor();
    assert.equal(await readFile(join(project, "pom.xml"), "utf8"), samplePom);
    assert.equal(requests.length, 2);
    assert.deepEqual(Object.fromEntries(requests[1]!.searchParams), {
      type: "maven-project",
      language: "java",
      packaging: "jar",
      groupId: "com.example",
      artifactId: "demo",
      bootVersion: "4.2.1",
      javaVersion: "17",
      dependencies: "web",
    });
    await use.click();
    assert.equal(
      await entry.getByRole("textbox", { name: "Git リポジトリ" }).inputValue(),
      project,
    );
    await entry
      .getByRole("textbox", { name: "セッション名" })
      .fill("Spring 公開サンプル");
    await entry.getByRole("button", { name: "セッションを作成" }).click();
    await page
      .getByRole("button", { name: /^Spring 公開サンプル/ })
      .first()
      .waitFor();
    const [session] = service.api.list();
    assert.equal(session?.repo, project);
    assert.equal(
      await readFile(join(session!.cwd, "pom.xml"), "utf8"),
      samplePom,
    );
    await page.keyboard.press("Control+k");
    const find = page.getByRole("dialog", { name: "すべてを検索" });
    await find.getByRole("combobox").fill("pom.xml");
    await find.getByRole("option", { name: /pom\.xml/ }).click();
    await page.getByTitle("pom.xml", { exact: true }).waitFor();
    assert.deepEqual(
      errors.map(({ message }) => message),
      [],
    );

    const existing = join(parent, "reserved");
    await mkdir(existing);
    await writeFile(join(existing, "pom.xml"), "keep existing");
    const english = await browser.newPage({
      viewport: { width: 420, height: 760 },
    });
    english.on("pageerror", (error) => errors.push(error));
    await openGrove(english, service, parent, "en");
    await english.getByTitle("Command palette", { exact: true }).click();
    const palette = english.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Spring Initializr");
    await palette
      .getByRole("option", { name: /Create with Spring Initializr/ })
      .click();
    const form = english.getByRole("dialog", {
      name: "Create with Spring Initializr",
    });
    await form.getByRole("button", { name: "Create another project" }).click();
    await form.getByRole("button", { name: "Load project options" }).click();
    const artifact = form.getByRole("textbox", { name: "Artifact ID" });
    await artifact.fill("reserved");
    await form.getByRole("button", { name: "Choose parent folder" }).click();
    await form.getByRole("button", { name: "Create and commit" }).click();
    await form
      .getByRole("alert")
      .getByText(/choose an unused name/)
      .waitFor();
    assert.equal(await artifact.inputValue(), "reserved");
    assert.equal(
      await readFile(join(existing, "pom.xml"), "utf8"),
      "keep existing",
    );
    assert.equal(requests.length, 3);
    assert(
      await form
        .locator("section")
        .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
    );
    if (screenshots)
      await english.screenshot({
        path: join(screenshots, "spring-initializr-en-narrow.png"),
      });
    assert.deepEqual(
      errors.map(({ message }) => message),
      [],
    );
  },
);
