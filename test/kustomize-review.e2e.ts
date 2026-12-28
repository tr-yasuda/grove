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

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const kustomization = `resources: [../../base]
replicas:
- name: dashboard
  count: 2
secretGenerator:
- name: local-credential
  envs: [token.env]
generatorOptions:
  disableNameSuffixHash: true
`;

test(
  "比較元と作業ツリーの本番 overlay を画面から比較し、安全な差分を読み直せる",
  {
    skip: process.env.GROVE_TEST_KUSTOMIZE !== "1",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-kustomize-browser-"));
    const repo = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      const overlayPath = "deploy/overlays/production/kustomization.yaml";
      await mkdir(join(repo, "deploy/overlays/production"), {
        recursive: true,
      });
      await mkdir(join(repo, "deploy/base"));
      await writeFile(
        join(repo, "deploy/base/kustomization.yaml"),
        "resources: [deployment.yaml]\n",
      );
      await writeFile(
        join(repo, "deploy/base/deployment.yaml"),
        "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: dashboard\nspec:\n  replicas: 1\n",
      );
      await writeFile(join(repo, overlayPath), kustomization);
      await writeFile(
        join(repo, "deploy/overlays/production/token.env"),
        "token=grove-test-base-credential\n",
      );
      git(repo, "init", "-qb", "main", "--template=");
      git(repo, "add", ".");
      git(repo, ...testGitIdentity, "commit", "-qm", "Base manifests");
      const handlers = {
        ...service.api,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "[]",
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      };
      for (const locale of ["ja", "en"] as const) {
        const label = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
        const session = await service.api.create(
          repo,
          "本番 overlay のレビュー",
        );
        const changedOverlay = kustomization.replace("count: 2", "count: 5");
        await writeFile(join(session.cwd, overlayPath), changedOverlay);
        await writeFile(
          join(session.cwd, "deploy/overlays/production/token.env"),
          "token=grove-test-worktree-credential\n",
        );
        const head = git(session.cwd, "rev-parse", "HEAD");
        const page = await browser.newPage({
          viewport: label(
            { width: 1400, height: 850 },
            { width: 760, height: 720 },
          ),
        });
        page.setDefaultTimeout(8_000);
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ id, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            window.grove = {
              invoke: (...args) => window.invoke(...args),
              on: () => () => {},
            };
          },
          { id: session.id, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const button = page.getByRole("button", {
          name: label("Kustomize の差分", "Kustomize changes"),
          exact: true,
        });
        await button.waitFor();
        const bounds = await button.boundingBox();
        assert(
          bounds &&
            bounds.x >= 0 &&
            bounds.x + bounds.width <= (page.viewportSize()?.width ?? 0),
        );
        await button.click();
        const dialog = page.getByRole("dialog", {
          name: label("Kustomize の差分", "Kustomize changes"),
        });
        const root = dialog.getByRole("textbox", {
          name: label("プロジェクトの範囲", "Project directory"),
        });
        const overlay = dialog.getByRole("textbox", { name: "Overlay" });
        assert.equal(
          await root.evaluate((element) => element === document.activeElement),
          true,
        );
        await root.fill("deploy");
        await overlay.fill("overlays/production");
        const compare = dialog.getByRole("button", {
          name: label("比較する", "Compare"),
          exact: true,
        });
        await compare.click();
        await dialog.getByText("/spec/replicas", { exact: true }).waitFor();
        await dialog.getByText("/data", { exact: true }).waitFor();
        const report = await dialog.innerText();
        assert.match(report, /dashboard/);
        assert.match(report, /local-credential/);
        assert.doesNotMatch(
          report,
          /grove-test-(base|worktree)-credential|Z3JvdmUtdGVzdC/,
        );
        assert.equal(git(session.cwd, "rev-parse", "HEAD"), head);
        assert.equal(git(session.cwd, "diff", "--cached"), "");
        assert.equal(git(repo, "status", "--porcelain"), "");
        if (process.env.GROVE_KUSTOMIZE_SCREENSHOTS)
          await page.screenshot({
            path: join(
              process.env.GROVE_KUSTOMIZE_SCREENSHOTS,
              `kustomize-${locale}.png`,
            ),
          });
        await overlay.fill("overlays/missing");
        assert.equal(
          await dialog.getByText("/spec/replicas", { exact: true }).count(),
          0,
        );
        await compare.click();
        await dialog
          .getByRole("alert")
          .filter({
            hasText: label(
              "Kustomization が見つかりません",
              "Kustomization was not found",
            ),
          })
          .waitFor();
        await page.keyboard.press("Escape");
        assert.equal(
          await button.evaluate(
            (element) => element === document.activeElement,
          ),
          true,
        );
        assert.deepEqual(pageErrors, []);
        await page.close();
      }
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
