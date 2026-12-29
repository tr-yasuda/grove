import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { constants } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  quarkusSource,
  writeQuarkusProject,
} from "./fixtures/quarkusProject.ts";

const maven = process.env.GROVE_TEST_MAVEN;
const cachedRepository = process.env.GROVE_TEST_MAVEN_REPOSITORY;
const screenshots = process.env.GROVE_QUARKUS_SCREENSHOTS;
const STARTUP_LIMIT_MS = 35_000;
// Quarkus 3.40 throttles HTTP-triggered source scans (VertxHttpHotReplacementSetup).
const HOT_REPLACEMENT_INTERVAL_MS = 2_000;

function gitCommit(repository: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
}

async function openEditor(
  browser: Browser,
  service: Service,
  updates: EventEmitter,
  session: string,
  locale: "ja" | "en",
  sent: string[],
) {
  const page = await browser.newPage({
    viewport: { width: locale === "ja" ? 1320 : 760, height: 810 },
  });
  page.setDefaultTimeout(7_000);
  const notify = (id: string) => {
    void page
      .evaluate(
        (changedId) =>
          window.dispatchEvent(
            new CustomEvent("fixture-session-updated", { detail: changedId }),
          ),
        id,
      )
      .catch(() => {});
  };
  updates.on("changed", notify);
  page.once("close", () => updates.off("changed", notify));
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
  await page.exposeFunction("invoke", (name: string, ...args: unknown[]) => {
    sent.push(name);
    return dispatchDesktopRequest(handlers, name, args);
  });
  await page.addInitScript(
    ({ sessionId, language }) => {
      if (!localStorage.getItem("current")) {
        localStorage.setItem("current", JSON.stringify(sessionId));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify("greeting.http"));
        localStorage.setItem("grove.locale", language);
      }
      window.grove = {
        invoke: window.invoke,
        on: (callback) => {
          const handle = (event: Event) =>
            callback((event as CustomEvent<string>).detail);
          window.addEventListener("fixture-session-updated", handle);
          return () =>
            window.removeEventListener("fixture-session-updated", handle);
        },
      };
    },
    { sessionId: session, language: locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const text = (ja: string, en: string) => (locale === "ja" ? ja : en);
  const title = text("Quarkus 開発モード", "Quarkus dev mode");
  const launcher = page.getByRole("button", { name: title });
  const dialog = page.getByRole("dialog", { name: title });
  const log = dialog.getByRole("textbox", {
    name: text("Maven のログ", "Maven log"),
  });
  const review = dialog.getByRole("button", {
    name: text("起動内容を確認", "Review launch"),
  });
  const stop = dialog.getByRole("button", {
    name: text("停止する", "Stop dev mode"),
  });
  const stopped = dialog.getByText(text("停止しました", "Stopped"), {
    exact: true,
  });
  const running = dialog.getByText(
    text("Maven コマンドを実行中", "Maven command running"),
    { exact: true },
  );

  async function open() {
    await launcher.click();
    await dialog.waitFor();
  }
  async function close() {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(
      await launcher.evaluate((button) => button === document.activeElement),
    );
  }
  async function start(cwd: string) {
    await open();
    await review.click();
    await dialog.getByText(cwd, { exact: true }).waitFor();
    await dialog.getByText(/-Dquarkus.management.host=127.0.0.1/).waitFor();
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}-approval.png` });
    await dialog
      .getByRole("button", { name: text("起動する", "Start dev mode") })
      .click();
    await running.waitFor();
  }
  async function getGreeting(url: string, expected: string) {
    const requestLine = page
      .locator(".gc-file-host .view-line")
      .getByText(`GET ${url}`);
    await requestLine.click();
    const name = text("HTTP リクエスト", "HTTP request");
    await page.getByRole("button", { name, exact: true }).click();
    const preview = page.getByRole("region", { name, exact: true });
    await preview.getByText(`GET ${url}`, { exact: true }).waitFor();
    await preview
      .getByRole("button", { name: text("1件を送信", "Send one request") })
      .click();
    await preview.getByText("HTTP 200", { exact: true }).waitFor();
    await preview.getByText(expected, { exact: true }).waitFor();
    await preview.press("Escape");
    await preview.waitFor({ state: "hidden" });
  }
  return {
    page,
    dialog,
    log,
    open,
    close,
    review,
    stop,
    stopped,
    start,
    getGreeting,
    running,
  };
}

async function listeningPort(server = createServer()) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  return { server, port: addr.port };
}

async function matchingJavaPids(cwd: string) {
  const pids: number[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const proc = `/proc/${entry}`;
    try {
      if ((await readlink(join(proc, "cwd"))) !== cwd) continue;
      const command = await readFile(join(proc, "comm"), "utf8");
      if (command.trim() === "java") pids.push(Number(entry));
    } catch (error) {
      if (
        !["ENOENT", "EACCES", "EPERM", "ESRCH"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
    }
  }
  return pids;
}

async function stageOfflineMaven(
  service: Service,
  session: { id: string; cwd: string },
) {
  assert(cachedRepository);
  await mkdir(join(session.cwd, ".mvn"));
  const mavenConfig = "--offline\n--file\nalternate.xml\n";
  await writeFile(join(session.cwd, ".mvn/maven.config"), mavenConfig);
  await writeFile(
    join(session.cwd, "alternate.xml"),
    "<project>Unexpected POM</project>",
  );
  const approval = await service.api.prepareQuarkusDev(session.id);
  assert.equal(approval.kind, "ready");
  const repoArg = approval.args.find((arg) =>
    arg.startsWith("-Dmaven.repo.local="),
  );
  assert(repoArg);
  const cache = repoArg.slice("-Dmaven.repo.local=".length);
  await cp(cachedRepository, cache, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  });
  service.api.cancelQuarkusDev(session.id, approval.token);
}

test(
  "Quarkus の確認とログを開き直し、セッションを止める",
  { skip: process.platform !== "linux", timeout: 25_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-quarkus-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const updates = new EventEmitter();
    const service = new Service(join(scratch, "sessions.sqlite"), (id) =>
      updates.emit("changed", id),
    );
    const browser = await launchChromium();
    try {
      const repo = join(scratch, "repo");
      await writeQuarkusProject(repo, 8080);
      await writeFile(
        join(repo, "mvnw"),
        "#!/bin/sh\nprintf 'Quarkus fixture log\\n'\nexec sleep 45\n",
        { mode: 0o755 },
      );
      gitCommit(repo);
      const session = await service.api.create(repo, "Quarkus wrapper fixture");
      const sent: string[] = [];
      const english = await openEditor(
        browser,
        service,
        updates,
        session.id,
        "en",
        sent,
      );
      await english.start(session.cwd);
      await english.page.waitForFunction(() => {
        const log =
          document.querySelector<HTMLTextAreaElement>("dialog textarea");
        return log?.value.includes("Quarkus fixture log");
      });
      await english.close();
      await english.open();
      await english.running.waitFor();
      assert.match(await english.log.inputValue(), /Quarkus fixture log/);
      await english.stop.click();
      await english.stopped.waitFor();
      await english.close();
      assert.equal(sent.filter((name) => name === "startQuarkusDev").length, 1);
      assert.equal(sent.filter((name) => name === "stopQuarkusDev").length, 1);
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

test(
  "実 Quarkus で保存後に応答が変わり、停止と終了で JVM とポートを解放する",
  {
    skip:
      process.platform !== "linux" || !maven || !cachedRepository
        ? "GROVE_TEST_MAVEN と試験専用の GROVE_TEST_MAVEN_REPOSITORY が必要です。"
        : false,
    timeout: 120_000,
  },
  async () => {
    assert(maven && basename(maven) === "mvn");
    const originalPath = process.env.PATH;
    process.env.PATH = [dirname(maven), originalPath].join(delimiter);
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-quarkus-maven-browser-"),
    );
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const updates = new EventEmitter();
    const service = new Service(join(scratch, "sessions.sqlite"), (id) =>
      updates.emit("changed", id),
    );
    const browser = await launchChromium();
    try {
      const { server, port } = await listeningPort();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const url = `http://127.0.0.1:${port}/greeting`;
      const repo = join(scratch, "repo");
      await writeQuarkusProject(repo, port);
      gitCommit(repo);
      const first = await service.api.create(repo, "Quarkus greeting");
      const other = await service.api.create(repo, "Other session");
      await stageOfflineMaven(service, first);
      await stageOfflineMaven(service, other);

      const sent: string[] = [];
      const ja = await openEditor(
        browser,
        service,
        updates,
        first.id,
        "ja",
        sent,
      );
      await ja.start(first.cwd);
      await ja.page.waitForFunction(
        (port) => {
          const log =
            document.querySelector<HTMLTextAreaElement>("dialog textarea");
          return log?.value.includes(`Listening on: http://127.0.0.1:${port}`);
        },
        port,
        { timeout: STARTUP_LIMIT_MS },
      );
      assert.match(
        await ja.log.inputValue(),
        /Management interface listening on http:\/\/127\.0\.0\.1:\d+/,
      );
      const childPids = await matchingJavaPids(first.cwd);
      assert(childPids.length >= 2, "Maven と Quarkus の JVM が必要です");
      assert.equal(await ja.dialog.getByRole("link").count(), 0);
      if (screenshots)
        await ja.page.screenshot({ path: `${screenshots}-ja-running.png` });
      await ja.close();

      assert(!sent.some((method) => /send.*http/i.test(method)));
      await ja.getGreeting(url, "greeting before save");
      const firstResponseAt = performance.now();
      await ja.page
        .getByRole("button", { name: "アーカイブ", exact: true })
        .click();
      await ja.page.getByText(/先に実行を停止してください/).waitFor();
      assert.equal(service.store.get(first.id).archived, 0);

      await ja.page.getByRole("button", { name: /^Other session/ }).click();
      await ja.open();
      await ja.review.waitFor();
      assert.equal(await ja.running.count(), 0);
      await ja.close();
      await ja.page.getByRole("button", { name: /^Quarkus greeting/ }).click();
      await ja.open();
      await ja.running.waitFor();
      await ja.close();

      const search = ja.page.getByRole("dialog", { name: "すべてを検索" });
      async function selectFile(filename: string) {
        await ja.page.keyboard.press("Control+k");
        await search.getByRole("combobox").fill(filename);
        await search
          .getByRole("option", { name: new RegExp(filename) })
          .click();
        await search.waitFor({ state: "hidden" });
      }
      await selectFile(basename(quarkusSource));
      const line = ja.page
        .locator(".gc-file-host .view-line")
        .filter({ hasText: /greeting\s+before\s+save/ });
      await line.click();
      await ja.page.keyboard.press("Home");
      await ja.page.keyboard.press("Shift+End");
      await ja.page.keyboard.insertText('return "greeting after save";');
      await ja.page.keyboard.press("Control+s");
      for (let retry = 0; retry < 20; ++retry) {
        if (
          (await readFile(join(first.cwd, quarkusSource), "utf8")).includes(
            "greeting after save",
          )
        )
          break;
        await delay(100);
      }
      assert.match(
        await readFile(join(first.cwd, quarkusSource), "utf8"),
        /greeting after save/,
      );
      await selectFile("greeting.http");
      const timeSinceFirstResponse = performance.now() - firstResponseAt;
      if (timeSinceFirstResponse < HOT_REPLACEMENT_INTERVAL_MS)
        await delay(
          Math.ceil(HOT_REPLACEMENT_INTERVAL_MS - timeSinceFirstResponse),
        );
      await ja.getGreeting(url, "greeting after save");
      assert.deepEqual(await matchingJavaPids(first.cwd), childPids);

      await ja.open();
      await ja.stop.click();
      await ja.stopped.waitFor();
      assert.deepEqual(await matchingJavaPids(first.cwd), []);
      await assert.rejects(fetch(url));
      await ja.close();
      await ja.page
        .getByRole("button", { name: "アーカイブ", exact: true })
        .click();
      await ja.page
        .getByRole("button", { name: "復元", exact: true })
        .waitFor();
      assert.equal(service.store.get(first.id).archived, 1);

      let foreignRequests = 0;
      const foreign = createServer((_request, response) => {
        foreignRequests++;
        response.end("foreign service");
      });
      foreign.listen(port, "127.0.0.1");
      await once(foreign, "listening");
      const en = await openEditor(
        browser,
        service,
        updates,
        other.id,
        "en",
        [],
      );
      try {
        await en.start(other.cwd);
        await en.page.waitForFunction(
          () => {
            const log =
              document.querySelector<HTMLTextAreaElement>("dialog textarea");
            return /in use|unable to start HTTP/i.test(log?.value ?? "");
          },
          undefined,
          { timeout: STARTUP_LIMIT_MS },
        );
        assert.equal(foreignRequests, 0);
        assert.equal(await en.dialog.getByRole("link").count(), 0);
        assert.equal(await (await fetch(url)).text(), "foreign service");
        await en.stop.click();
        await en.stopped.waitFor();
        assert.equal(await (await fetch(url)).text(), "foreign service");
        if (screenshots)
          await en.page.screenshot({ path: `${screenshots}-en-occupied.png` });
        assert.deepEqual(await matchingJavaPids(other.cwd), []);
      } finally {
        await new Promise<void>((resolve) => foreign.close(() => resolve()));
      }

      await en.close();
      await en.start(other.cwd);
      await en.page.waitForFunction(
        (port) =>
          document
            .querySelector<HTMLTextAreaElement>("dialog textarea")
            ?.value.includes(`Listening on: http://127.0.0.1:${port}`),
        port,
        { timeout: STARTUP_LIMIT_MS },
      );
      if (screenshots)
        await en.page.screenshot({ path: `${screenshots}-en-running.png` });
      assert((await matchingJavaPids(other.cwd)).length >= 2);
      await service.shutdown();
      assert.deepEqual(await matchingJavaPids(other.cwd), []);
      await assert.rejects(fetch(url));
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
      if (originalPath !== undefined) process.env.PATH = originalPath;
    }
  },
);
