import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const maven = process.env.GROVE_TEST_MAVEN;
const cache = process.env.GROVE_TEST_MAVEN_REPOSITORY;
const screenshots = process.env.GROVE_MAVEN_SCREENSHOTS;

function pom(name: string, version: string, dependencies: string[][]) {
  return [
    '<project xmlns="http://maven.apache.org/POM/4.0.0">',
    "<modelVersion>4.0.0</modelVersion>",
    "<groupId>dev.example</groupId>",
    "<artifactId>" + name + "</artifactId>",
    "<version>" + version + "</version>",
    "<dependencies>",
    ...dependencies.map(
      ([id, v, scope]) => `<dependency><groupId>dev.example</groupId>
<artifactId>${id}</artifactId>
<version>${v}</version><scope>${scope}</scope></dependency>`,
    ),
    "</dependencies></project>",
    "",
  ].join("\n");
}

test(
  "Maven で同じ深さの二経路を確認し、競合元の直接依存を実行前の POM で読む",
  { skip: process.platform === "win32", timeout: 90000 },
  async (t) => {
    const temporary = mkdtempSync(join(tmpdir(), "grove-maven-browser-"));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const repo = join(temporary, "repo");
    process.env.ADE_WORKTREES = join(temporary, "worktrees");
    mkdirSync(join(repo, "app"), { recursive: true });
    writeFileSync(
      join(repo, "app/pom.xml"),
      pom("store", "1", [
        ["printer", "1", "compile"],
        ["binder", "1", "test"],
      ]),
    );
    const repository = join(temporary, "repository");
    if (maven) {
      assert(cache);
      cpSync(cache, repository, { recursive: true });
      process.env.GROVE_MAVEN_TEST_REPO = repository;
      process.env.MAVEN_OPTS =
        "-XX:ActiveProcessorCount=2 -Duser.home=" + temporary;
      for (const [artifact, version, dependencies] of [
        ["book", "1", []],
        ["book", "2", []],
        ["printer", "1", [["book", "1", "compile"]]],
        ["binder", "1", [["book", "2", "compile"]]],
      ] satisfies [string, string, string[][]][]) {
        const dir = join(repository, "dev/example", artifact, version);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, artifact + "-" + version + ".pom"),
          pom(artifact, version, dependencies),
        );
      }
    }
    writeFileSync(
      join(repo, "mvnw"),
      `#!/bin/sh
set -eu
touch started
if test -n "\${GROVE_TEST_MAVEN:-}"; then
  exec "$GROVE_TEST_MAVEN" "-Dmaven.repo.local=$GROVE_MAVEN_TEST_REPO" "$@"
fi
for arg in "$@"; do
 case "$arg" in -DoutputFile=*) out=\${arg#*=};; esac
done
echo '[INFO] --- dependency:3.10.0:tree (default-cli) @ store ---'
cat > "$out" <<'TREE'
dev.example:store:jar:1
+- dev.example:printer:jar:1:compile
|  \\- dev.example:book:jar:1:compile (scope not updated to compile)
\\- dev.example:binder:jar:1:test
   \\- (dev.example:book:jar:2:test - omitted for conflict with 1)
TREE
`,
      { mode: 0o755 },
    );
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    t.after(() => browser.close());
    for (const locale of ["ja", "en"]) {
      const ja = locale === "ja";
      const page = await browser.newPage({
        viewport: ja
          ? { width: 1320, height: 840 }
          : { width: 390, height: 740 },
      });
      page.setDefaultTimeout(12000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const grove = new Service(join(temporary, locale + ".sqlite"), (id) => {
        void page
          .evaluate(
            (session) =>
              window.dispatchEvent(
                new CustomEvent("grove-activity", { detail: session }),
              ),
            id,
          )
          .catch(() => {});
      });
      try {
        const session = await grove.api.create(repo, locale + " store");
        const handlers = {
          ...grove.api,
          pluginCatalog: async () => "[]",
          choose: async () => repo,
          setDialogLanguage: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        };
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(() => {
          window.grove = {
            invoke: Reflect.get(window, "invoke"),
            on(listener) {
              function update(event: Event) {
                if (
                  event instanceof CustomEvent &&
                  typeof event.detail === "string"
                )
                  listener(event.detail);
              }
              window.addEventListener("grove-activity", update);
              return () => window.removeEventListener("grove-activity", update);
            },
          };
        });
        await page.addInitScript(
          ({ locale, id }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
          },
          { locale, id: session.id },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page.getByTestId("run-tasks").click();
        const tasks = page.getByRole("dialog", {
          name: ja ? "ビルド・テスト" : "Build & test",
        });
        await tasks
          .getByRole("combobox", { name: ja ? "作業先" : "Working directory" })
          .selectOption("app");
        await tasks
          .getByRole("button", {
            name: ja ? /Maven の依存関係/ : /Maven dependencies/,
          })
          .click();
        const run = tasks.getByRole("button", {
          name: ja ? "実行する" : "Run",
          exact: true,
        });
        await run.focus();
        assert(!existsSync(join(session.cwd, "app/started")));
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-confirm.png`,
          });
        await page.keyboard.press("Enter");
        const show = page.getByRole("button", {
          name: ja
            ? "Maven の依存関係ツリーを開く"
            : "Open Maven dependency tree",
        });
        await show.click({ timeout: 30000 });
        const report = page.getByRole("dialog", {
          name: ja ? "Maven の依存関係ツリー" : "Maven dependency tree",
        });
        await report.getByRole("searchbox").fill("book");
        await report.getByRole("combobox").selectOption("test");
        await report.getByRole("checkbox").check();
        await report
          .getByText(ja ? "競合" : "Conflict", { exact: true })
          .waitFor();
        assert(existsSync(join(session.cwd, "app/started")));
        await report
          .getByRole("button", {
            name: /(?:依存経路|Dependency path).*dev\.example:book:jar:2/,
          })
          .click();
        const path = report.getByRole("list", {
          name: ja ? "依存経路" : "Dependency path",
        });
        assert.match(await path.innerText(), /dev\.example:binder:jar:1/);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-tree.png` });
        writeFileSync(
          join(session.cwd, "app/pom.xml"),
          pom("changed", "1", []),
        );
        await report.getByRole("button", { name: /POM .*binder/ }).click();
        await report.getByText("app/pom.xml:11", { exact: true }).waitFor();
        assert.match(
          await report.locator("mark").innerText(),
          /11 <artifactId>binder<\/artifactId>/,
        );
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-pom.png` });
        await page.keyboard.press("Escape");
        await report.waitFor({ state: "hidden" });
        assert(
          await show.evaluate((element) => document.activeElement === element),
        );
        assert.deepEqual(errors, []);
      } catch (error) {
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}-${locale}-failed.png`,
          });
        throw error;
      } finally {
        await page.close();
        await grove.shutdown();
        grove.store.db.close();
      }
    }
  },
);
