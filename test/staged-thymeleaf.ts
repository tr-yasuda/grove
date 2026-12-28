import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const applicationPath = process.argv[2];
if (!applicationPath)
  throw Error("ステージ済みアプリのディレクトリーを指定してください。");
const application = resolve(applicationPath);
const thymeleaf = join(application, "out/modules/thymeleaf");
const { searchThymeleafFragment } = await import(
  pathToFileURL(join(thymeleaf, "fragmentTask.js")).href
);
const cwd = await mkdtemp(join(tmpdir(), "grove-staged-thymeleaf-"));
const root = "src/main/resources/templates";
const sourcePath = `${root}/order.html`;
const targetPath = `${root}/shared/header.html`;
const source =
  '<main th:replace="~{shared/header &#58;&#58; siteNav}">注文</main>';
const target = '\n<section th:fragment="siteNav">メニュー</section>';
const version = (text: string) =>
  createHash("sha256").update(text).digest("hex");
try {
  await mkdir(dirname(join(cwd, targetPath)), { recursive: true });
  await writeFile(join(cwd, sourcePath), source);
  await writeFile(join(cwd, targetPath), target);
  const result = await searchThymeleafFragment(
    {
      cwd,
      session: "staged-session",
      path: sourcePath,
      version: version(source),
      line: 1,
      column: source.indexOf("shared/header") + 1,
    },
    new AbortController().signal,
  );
  assert.deepEqual(result, {
    kind: "found",
    name: "siteNav",
    location: {
      session: "staged-session",
      path: targetPath,
      version: version(target),
      sourceFile: { path: sourcePath, version: version(source) },
      line: 2,
      column: 10,
    },
  });
  const requireFromWorker = createRequire(
    join(thymeleaf, "fragmentDocument.js"),
  );
  assert.ok(
    requireFromWorker
      .resolve("parse5")
      .startsWith(join(application, "node_modules", "parse5") + sep),
  );
} finally {
  await rm(cwd, { recursive: true, force: true });
}
