import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { deferred } from "./deferred.ts";
import { randomUUID } from "node:crypto";
import { angularRelatedFiles } from "../src/modules/angular/relatedFiles.ts";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";

const aPath = "src/receipt.ts";
const bPath = "src/print.ts";
const templatePath = "src/tpl/sale.html";
const stylePath = "src/receipt.scss";
const aSource = `\ufeffimport { Component } from '@angular/core';\r\n@Component({ templateUrl: './tpl/sale.html', styleUrl: './receipt.scss' })\r\nexport class Receipt {}\r\n`;
const bSource = `import * as ng from '@angular/core';\n@ng.Component({ templateUrl: 'tpl/sale.html' }) class Print {}`;

test("共有テンプレートの所有者をすべて返し、検索後の版を照合する", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-angular-files-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    await mkdir(join(cwd, "src/tpl"), { recursive: true });
    const html = "<p>合計</p>\n";
    await writeFile(join(cwd, aPath), aSource);
    await writeFile(join(cwd, bPath), bSource);
    await writeFile(
      join(cwd, "src/other.ts"),
      `import { Component } from '@angular/core';
@Component({ templateUrl: './other.html' }) class Other {}`,
    );
    await writeFile(join(cwd, templatePath), html);
    await writeFile(join(cwd, stylePath), "p { color: green }\n");
    await writeFile(
      join(cwd, "src/angular-js.ts"),
      "import angular from 'angular'; angular.module('demo').component('js', { templateUrl: 'tpl/sale.html' });",
    );
    await writeFile(join(cwd, ".gitignore"), "ignored.ts\n");
    await writeFile(join(cwd, "src/ignored.ts"), bSource);
    const forward = await angularRelatedFiles(
      cwd,
      "session",
      aPath,
      fileTextVersion(aSource),
    );
    expect(forward.kind).toBe("results");
    if (forward.kind !== "results") return;
    expect(
      forward.files.map(({ kind, location }) => [kind, location.path]),
    ).toEqual([
      ["template", templatePath],
      ["style", stylePath],
    ]);
    const reverse = await angularRelatedFiles(
      cwd,
      "session",
      templatePath,
      fileTextVersion(html),
    );
    expect(reverse.kind).toBe("results");
    if (reverse.kind !== "results") return;
    expect(reverse.incomplete).toBe(false);
    expect(
      reverse.files.map(({ component, location }) => [
        component,
        location.path,
        location.line,
        location.column,
      ]),
    ).toEqual([
      ["Print", bPath, 2, 55],
      ["Receipt", aPath, 3, 14],
    ]);
    expect(await readWorktreeLocation(cwd, forward.files[0]!.location)).toEqual(
      { content: html },
    );
    await writeFile(
      join(cwd, aPath),
      aSource.replace("sale.html", "refund.html"),
    );
    expect(
      await readWorktreeLocation(cwd, forward.files[0]!.location),
    ).toBeUndefined();
    expect(
      await angularRelatedFiles(
        cwd,
        "session",
        aPath,
        fileTextVersion(aSource),
      ),
    ).toEqual({ kind: "stale" });
    await writeFile(join(cwd, templatePath), "外部で編集\n");
    expect(
      await readWorktreeLocation(cwd, reverse.files[0]!.location),
    ).toBeUndefined();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("ファイルがリンクや未作成の場合は候補に含めない", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-angular-paths-"));
  try {
    const source = `import { Component } from '@angular/core';
@Component({ templateUrl: "link.html", styleUrls: ["missing.css", "preview.class"] }) class Local {}`;
    await writeFile(join(cwd, "local.ts"), source);
    await writeFile(join(cwd, "target.html"), "<p>元の内容</p>");
    await symlink("target.html", join(cwd, "link.html"));
    await writeFile(
      join(cwd, "preview.class"),
      "テキストでもエディターで開けない拡張子",
    );
    expect(
      await angularRelatedFiles(
        cwd,
        "session",
        "local.ts",
        fileTextVersion(source),
      ),
    ).toEqual({
      kind: "results",
      files: [],
      incomplete: true,
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("確認範囲を超えた検索でも、上限までに見つかった候補を返す", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "grove-angular-scan-bounds-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    const template = "<p>領収書</p>";
    const invalid = "const = ;";
    const oversized = "/*" + " ".repeat(512 * 1024) + "*/";
    await writeFile(join(cwd, "receipt.html"), template);
    await writeFile(join(cwd, "bad.ts"), invalid);
    await writeFile(join(cwd, "big.ts"), oversized);
    await writeFile(join(cwd, "removed.ts"), "export class Removed {}");
    execFileSync("git", ["add", "removed.ts"], { cwd });
    await rm(join(cwd, "removed.ts"));
    await writeFile(
      join(cwd, "good.ts"),
      `import { Component } from '@angular/core';
@Component({ templateUrl: './receipt.html' }) class Receipt {}`,
    );
    const unavailable = { kind: "results", files: [], incomplete: true };
    for (const [path, source] of [
      ["bad.ts", invalid],
      ["big.ts", oversized],
    ]) {
      expect(
        await angularRelatedFiles(
          cwd,
          "session",
          path,
          fileTextVersion(source),
        ),
      ).toEqual(unavailable);
    }
    const reverse = () =>
      angularRelatedFiles(
        cwd,
        "session",
        "receipt.html",
        fileTextVersion(template),
      );
    expect(await reverse()).toMatchObject({
      kind: "results",
      incomplete: true,
      files: [{ component: "Receipt", location: { path: "good.ts" } }],
    });

    await rm(join(cwd, "bad.ts"));
    await rm(join(cwd, "big.ts"));
    execFileSync("git", ["rm", "--cached", "-q", "removed.ts"], { cwd });
    const declarations = Array.from(
      { length: 101 },
      (_, index) =>
        `@Component({ templateUrl: './receipt.html' }) class Receipt${index} {}`,
    ).join("\n");
    const manyComponents = `import { Component } from '@angular/core';\n${declarations}`;
    await writeFile(join(cwd, "good.ts"), manyComponents);
    const forward = await angularRelatedFiles(
      cwd,
      "session",
      "good.ts",
      fileTextVersion(manyComponents),
    );
    for (const result of [await reverse(), forward]) {
      if (result.kind !== "results")
        throw Error("関連ファイルの結果がありません。");
      expect(result.incomplete).toBe(true);
      expect(result.files).toHaveLength(100);
      expect(result.files.at(-1)?.component).toBe("Receipt99");
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

const localSource = `import { Component } from '@angular/core';
@Component({templateUrl: './view.html'}) class Local {}`;
const localVersion = fileTextVersion(localSource);

async function withAngularSession(
  run: (service: Service, id: string) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-angular-session-"));
  const previous = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  try {
    await mkdir(repository);
    await writeFile(join(repository, "local.ts"), localSource);
    await writeFile(join(repository, "view.html"), "<p>初期状態</p>\n");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "最初のテンプレート");
    const { id } = await service.api.create(repository, "編集中");
    await run(service, id);
  } finally {
    if (previous === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previous;
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

test("検索の中断後に同じ作業ツリーで新しい検索と保存を続けられる", async () => {
  await withAngularSession(async (service, id) => {
    const request = randomUUID();
    const aborted = service.api.angularRelatedFiles(
      id,
      "local.ts",
      localVersion,
      request,
    );
    service.api.cancelAngularRelatedFiles(id, request);
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    await service.api.write(
      id,
      "view.html",
      "<p>初期状態</p>\n",
      "<p>保存した本文</p>\n",
    );
    const next = await service.api.angularRelatedFiles(
      id,
      "local.ts",
      localVersion,
      randomUUID(),
    );
    expect(next).toMatchObject({
      kind: "results",
      incomplete: false,
      files: [
        {
          location: {
            path: "view.html",
            version: fileTextVersion("<p>保存した本文</p>\n"),
          },
        },
      ],
    });
  });
});

test("終了時は待機中の検索を中止し、置き換えた検索の Worker の回収を待つ", async () => {
  await withAngularSession(async (service, id) => {
    const workerReady = deferred<void>();
    const workerTerminating = deferred<void>();
    const workerTerminated = deferred<void>();
    const send = vi
      .spyOn(Worker.prototype, "postMessage")
      .mockImplementationOnce(() => {
        workerReady.resolve();
      });
    const terminateWorker = Worker.prototype.terminate;
    const terminate = vi
      .spyOn(Worker.prototype, "terminate")
      .mockImplementationOnce(async function (this: Worker) {
        workerTerminating.resolve();
        await workerTerminated.promise;
        return terminateWorker.call(this);
      });

    const search = () =>
      service.api.angularRelatedFiles(
        id,
        "local.ts",
        localVersion,
        randomUUID(),
      );
    const first = search();
    const firstRejected = first.catch((error: Error) => error.name);
    try {
      await workerReady.promise;
      const queued = search();
      const queuedRejected = queued.catch((error: Error) => error.name);
      await workerTerminating.promise;

      const completed = vi.fn();
      const shutdown = service.shutdown().then(completed);
      await setImmediate();
      expect(completed).not.toHaveBeenCalled();
      workerTerminated.resolve();
      expect(await firstRejected).toBe("AbortError");
      expect(await queuedRejected).toBe("AbortError");
      await shutdown;
      expect(terminate).toHaveBeenCalledOnce();
      await expect(search()).rejects.toThrow("終了中です。");
    } finally {
      workerTerminated.resolve();
      send.mockRestore();
      terminate.mockRestore();
    }
  });
});
