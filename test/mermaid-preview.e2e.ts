import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const validDiagram = "flowchart LR\n  Intake[受付] --> Review[確認]";
const invalidDiagram = "sequenceDiagram\n  Alice->>";
const deepDiagram = [
  "flowchart TD",
  ...Array.from({ length: 17 }, (_, index) => `subgraph stage${index}`),
  "A --> B",
  ...Array.from({ length: 17 }, () => "end"),
].join("\n");
const localOnlyDiagram = [
  "---",
  "config:",
  "  imageLabels: true",
  "  securityLevel: loose",
  "---",
  "flowchart LR",
  "  A[Open review] --> B[\"<img src='https://example.invalid/diagram-image.png'>Confirm\"]",
  '  click A href "https://example.invalid/review"',
].join("\n");
const fence = (source: string) => `\`\`\`mermaid\n${source}\n\`\`\``;
const screenshots = process.env.GROVE_MERMAID_SCREENSHOTS;
const liveScreenshots = process.env.GROVE_LIVE_SCREENSHOTS;

async function verifyImage(image: Locator) {
  assert(
    await image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      return element.naturalWidth > 0 && element.naturalHeight > 0;
    }),
  );
}

void test("Markdown の編集中もプレビューを開いたまま、明示した図をオフラインで描画する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-mermaid-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  const file = "workflow.md";
  const originalHeading = "受け付けの流れ / Intake workflow";
  const markdown = [
    `# ${originalHeading}`,
    "",
    "処理の前後を確認します。",
    "",
    fence(validDiagram),
    "",
    "> Mermaid のシーケンス図",
    ">",
    ...fence("sequenceDiagram\n  Alice->>Bob: Confirm receipt")
      .split("\n")
      .map((line) => `> ${line}`),
    "",
    "確認後に担当者へ連絡します。",
    "",
    '<pre><code class="language-mermaid">ordinary HTML</code></pre>',
  ].join("\n");
  const invalidFile = "draft.markdown";
  const invalidMarkdown = fence(invalidDiagram);
  const deepFile = "deep.md";
  const localFile = "local-only.markdown";
  await mkdir(repo);
  await writeFile(join(repo, file), markdown);
  await writeFile(join(repo, invalidFile), invalidMarkdown);
  await writeFile(join(repo, deepFile), fence(deepDiagram));
  await writeFile(join(repo, localFile), fence(localOnlyDiagram));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const session = await service.api.create(repo, "依頼の受け付け");
  const browser = await launchChromium();
  const pageErrors: string[] = [];
  const remoteRequests: string[] = [];
  const workerUrls: string[] = [];
  const fileWrites: string[] = [];

  async function openFile(
    fileName: string,
    locale: "ja" | "en",
    width: number,
  ) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(5_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
    });
    page.on("worker", (worker) => workerUrls.push(worker.url()));
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        if (method === "write") fileWrites.push(String(args[1]));
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, fileName, locale }) => {
        if (window !== window.top) return;
        const diagramImages = new Map<string, Blob>();
        const createObjectURL = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (object) => {
          const url = createObjectURL(object);
          if (object instanceof Blob && object.type === "image/svg+xml")
            diagramImages.set(url, object);
          return url;
        };
        Object.defineProperty(window, "diagramImages", {
          value: diagramImages,
        });
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(fileName));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, fileName, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page
      .getByRole("button", {
        name: locale === "ja" ? "プレビュー" : "Preview",
        exact: true,
      })
      .press("Enter");
    return page;
  }

  try {
    const page = await openFile(file, "ja", 1280);
    const preview = page.locator(".document-preview");
    await preview.getByRole("heading", { name: originalHeading }).waitFor();
    const showDiagram = preview.getByRole("button", {
      name: "Mermaid の図を表示",
    });
    assert.equal(await showDiagram.count(), 2);
    assert.equal(await preview.getByRole("img").count(), 0);
    assert.equal(
      workerUrls.some((url) => url.includes("mermaid.worker")),
      false,
    );
    await showDiagram.first().press("Enter");
    const image = preview.getByRole("img", { name: "Mermaid の図" });
    await verifyImage(image);
    if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
    await showDiagram.press("Enter");
    await verifyImage(
      preview.locator("blockquote").getByRole("img", { name: "Mermaid の図" }),
    );
    assert.equal(await image.count(), 1);
    assert(await preview.getByText("確認後に担当者へ連絡します。").isVisible());
    assert(await preview.getByText("ordinary HTML").isVisible());

    const fileEditor = page.locator('.gc-file-host[aria-busy="false"]');
    const updatedHeading = "変更後の受け付けの流れ";
    const updatedDiagram = [
      "flowchart LR",
      "  Intake[受付] --> Review[確認] --> Assign[担当者を割り当てる]",
    ].join("\n");
    const workersBeforeEdit = workerUrls.filter((url) =>
      url.includes("mermaid.worker"),
    ).length;
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(
      (text) => navigator.clipboard.writeText(text),
      markdown
        .replace(originalHeading, updatedHeading)
        .replace(validDiagram, updatedDiagram),
    );
    await fileEditor.locator(".editor-scrollable").click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+v");
    const updatedPreviewHeading = preview.getByRole("heading", {
      name: updatedHeading,
    });
    await updatedPreviewHeading.waitFor();
    assert.equal(await fileEditor.locator(":focus").count(), 1);
    assert.equal(await image.count(), 0);
    assert.equal(await showDiagram.count(), 2);
    assert.equal(
      workerUrls.filter((url) => url.includes("mermaid.worker")).length,
      workersBeforeEdit,
    );
    assert.equal(await readFile(join(session.cwd, file), "utf8"), markdown);
    if (liveScreenshots) {
      await updatedPreviewHeading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${liveScreenshots}-editing.png` });
    }

    await showDiagram.first().press("Enter");
    await verifyImage(image);
    const renderedLabels = await image.evaluate(
      async (element: HTMLImageElement) => {
        const diagramImages: unknown = Reflect.get(window, "diagramImages");
        const blob: unknown =
          diagramImages instanceof Map ? diagramImages.get(element.src) : null;
        if (!(blob instanceof Blob)) return [];
        const svg = new DOMParser().parseFromString(
          await blob.text(),
          "image/svg+xml",
        );
        return Array.from(
          svg.querySelectorAll("text"),
          (label) => label.textContent,
        );
      },
    );
    assert.deepEqual(renderedLabels, ["受付", "確認", "担当者を割り当てる"]);
    if (liveScreenshots)
      await page.screenshot({ path: `${liveScreenshots}-diagram.png` });

    await fileEditor.locator(".editor-scrollable").click();
    await page.keyboard.press("Control+z");
    await preview.getByRole("heading", { name: originalHeading }).waitFor();
    assert.equal(await fileEditor.locator(":focus").count(), 1);
    assert.equal(await image.count(), 0);
    assert.equal(await readFile(join(session.cwd, file), "utf8"), markdown);
    await page.close();

    const draft = await openFile(invalidFile, "ja", 1280);
    const draftPreview = draft.locator(".document-preview");
    await draftPreview
      .getByRole("button", { name: "Mermaid の図を表示" })
      .press("Enter");
    await draftPreview
      .getByRole("status")
      .getByText("Mermaid の図を描画できませんでした。")
      .waitFor();
    const code = draftPreview.locator("pre code");
    assert.equal(await code.innerText(), invalidDiagram);
    await draft
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await code.evaluate((element) => {
      const selection = window.getSelection()!;
      selection.selectAllChildren(element);
    });
    await draft.keyboard.press("Control+c");
    assert.equal(
      await draft.evaluate(() => navigator.clipboard.readText()),
      invalidDiagram,
    );
    if (screenshots)
      await draft.screenshot({ path: `${screenshots}-ja-failure.png` });
    await draftPreview
      .getByRole("button", { name: "Mermaid の図を再試行" })
      .press("Enter");
    await draftPreview
      .getByRole("status")
      .getByText("Mermaid の図を描画できませんでした。")
      .waitFor();
    const editor = draft.locator('.gc-file-host[aria-busy="false"]');
    await editor.locator(".editor-scrollable").click();
    await draft.keyboard.press("Control+End");
    await draft.keyboard.press("Control+a");
    await draft.keyboard.insertText(
      `# 修正した手順\n\n${fence("sequenceDiagram\n  Alice->>Bob: Fixed draft")}`,
    );
    await draftPreview.getByRole("heading", { name: "修正した手順" }).waitFor();
    assert.equal(await draftPreview.getByRole("img").count(), 0);
    if (liveScreenshots)
      await draft.screenshot({ path: `${liveScreenshots}-draft.png` });
    await draftPreview
      .getByRole("button", { name: "Mermaid の図を表示" })
      .press("Enter");
    await verifyImage(draftPreview.getByRole("img", { name: "Mermaid の図" }));
    assert.equal(
      await readFile(join(session.cwd, invalidFile), "utf8"),
      invalidMarkdown,
    );
    await draft.close();

    const deep = await openFile(deepFile, "ja", 1280);
    const deepPreview = deep.locator(".document-preview");
    await deepPreview
      .getByRole("button", { name: "Mermaid の図を表示" })
      .press("Enter");
    await deepPreview
      .getByRole("status")
      .getByText("図が大きすぎます。ソースを確認してください。")
      .waitFor();
    assert.equal(
      await deepPreview.locator("pre code").innerText(),
      deepDiagram,
    );
    assert.equal(await deepPreview.getByRole("img").count(), 0);
    await deep.close();

    const english = await openFile(localFile, "en", 860);
    const englishPreview = english.locator(".document-preview");
    await englishPreview
      .getByRole("button", { name: "Show Mermaid diagram" })
      .press("Enter");
    const localImage = englishPreview.getByRole("img", {
      name: "Mermaid diagram",
    });
    await verifyImage(localImage);
    const originalLocation = english.url();
    await localImage.click();
    assert.equal(english.url(), originalLocation);
    assert.equal(
      await englishPreview.locator("svg, a[href], iframe").count(),
      0,
    );
    assert.equal(await englishPreview.getByRole("img").count(), 1);
    assert(
      await englishPreview.evaluate(
        (section) => section.scrollWidth <= section.clientWidth,
      ),
    );
    if (screenshots) {
      await englishPreview
        .getByText("Mermaid source", { exact: true })
        .scrollIntoViewIfNeeded();
      await english.screenshot({ path: `${screenshots}-en.png` });
    }
    const scrollArea = localImage.locator("..");
    assert(
      await scrollArea.evaluate((area) => {
        area.scrollLeft = 0;
        return area.scrollWidth > area.clientWidth;
      }),
    );
    await englishPreview
      .getByRole("button", { name: "Close Mermaid diagram" })
      .focus();
    await english.keyboard.press("Tab");
    assert(
      await scrollArea.evaluate((area) => area === document.activeElement),
    );
    for (let repeat = 0; repeat < 16; repeat++)
      await english.keyboard.press("ArrowRight", { delay: 60 });
    await english.waitForFunction(() => {
      const area = document.activeElement;
      return area && area.scrollWidth - area.clientWidth - area.scrollLeft < 1;
    });
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-right.png` });
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(remoteRequests, []);
    assert.deepEqual(fileWrites, []);
  } catch (error) {
    const errorsPage = browser.contexts().at(-1)?.pages().at(-1);
    const errorScreenshots = liveScreenshots ?? screenshots;
    if (errorScreenshots && errorsPage)
      await errorsPage
        .screenshot({ path: `${errorScreenshots}-error.png` })
        .catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
