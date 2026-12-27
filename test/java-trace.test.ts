import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { javaTraceApi } from "../src/modules/java/traceApi.ts";
import { deferred } from "./deferred.ts";
import { findJavaTraceSources } from "../src/modules/java/traceSources.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

it("同名クラスの候補をコミットに固定し、名前付きモジュールの宣言を照合する", async ({
  onTestFinished,
}) => {
  const repository = mkdtempSync(join(tmpdir(), "grove-trace-sources-"));
  onTestFinished(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  const sourceTail = "example/Invoice.java";
  const billing = "billing/src/main/java/" + sourceTail;
  const archive = "archive/src/main/java/" + sourceTail;
  const patchedTestSource = "billing/src/test/java/" + sourceTail;
  for (const [file, source] of [
    [billing, "package example; class Invoice {}\n"],
    [archive, "package example; class Invoice {}\n"],
    [patchedTestSource, "package example; class Invoice {}\n"],
    [
      "billing/src/main/java/module-info.java",
      "/* module obsolete {} */\nopen module billing /* module */ . core {}\n",
    ],
    [
      "archive/src/main/java/module-info.java",
      "// module billing.core {}\nmodule archive.core {}\n",
    ],
  ]) {
    mkdirSync(join(repository, dirname(file)), { recursive: true });
    writeFileSync(join(repository, file), source);
  }
  mkdirSync(join(repository, "link/example"), { recursive: true });
  symlinkSync("../../" + billing, join(repository, "link", sourceTail));
  git("init", "-qb", "main", "--template=");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Both modules");
  const commit = git("rev-parse", "HEAD");
  git("rm", billing);
  git(...testGitIdentity, "commit", "-qm", "Remove billing source");
  const head = git("rev-parse", "HEAD");
  const trace = javaTraceApi(async () => repository);

  await expect(
    trace.javaTraceSource("session", "older-source", commit, billing),
  ).resolves.toBe("package example; class Invoice {}\n");
  await expect(
    trace.javaTraceSource("session", "deleted-source", head, billing),
  ).rejects.toThrow(
    errorWithMessage("指定したコミットにファイルがありません。"),
  );

  expect(
    await findJavaTraceSources(repository, commit, sourceTail, "billing.core"),
  ).toEqual({
    commit,
    sourcePaths: [billing],
    unverifiedModulePaths: [patchedTestSource],
  });
  expect(await findJavaTraceSources(repository, commit, sourceTail)).toEqual({
    commit,
    sourcePaths: [archive, billing, patchedTestSource],
    unverifiedModulePaths: [],
  });
  expect(await findJavaTraceSources(repository, undefined, sourceTail)).toEqual(
    {
      commit: head,
      sourcePaths: [archive, patchedTestSource],
      unverifiedModulePaths: [],
    },
  );
  expect(
    await findJavaTraceSources(
      repository,
      undefined,
      sourceTail,
      "billing.core",
    ),
  ).toEqual({
    commit: head,
    sourcePaths: [],
    unverifiedModulePaths: [patchedTestSource],
  });
  await expect(
    findJavaTraceSources(repository, commit, sourceTail, "billing.core", {
      sourceRoot: "archive/src/main/java/example",
    }),
  ).resolves.toEqual({
    commit,
    sourcePaths: [],
    unverifiedModulePaths: [],
  });

  const missingDescriptor = git(
    "rev-parse",
    commit + ":archive/src/main/java/module-info.java",
  );
  unlinkSync(
    join(
      repository,
      ".git",
      "objects",
      missingDescriptor.slice(0, 2),
      missingDescriptor.slice(2),
    ),
  );
  expect(
    await findJavaTraceSources(repository, commit, sourceTail, "billing.core"),
  ).toEqual({
    commit,
    sourcePaths: [billing],
    unverifiedModulePaths: [archive, patchedTestSource],
  });

  const missing = git("rev-parse", commit + ":" + billing);
  unlinkSync(
    join(repository, ".git", "objects", missing.slice(0, 2), missing.slice(2)),
  );
  expect(await findJavaTraceSources(repository, commit, sourceTail)).toEqual({
    commit,
    sourcePaths: [archive, billing, patchedTestSource],
    unverifiedModulePaths: [],
  });
});

it("検索の連打で先行処理が積み上がらず、閉じた要求だけを止める", async () => {
  const firstStarted = deferred<void>();
  const firstClosed = deferred<void>();
  const lastStarted = deferred<void>();
  const lastClosed = deferred<void>();
  const ownershipChecks: AbortSignal[] = [];
  const api = javaTraceApi(async (_session, signal) => {
    if (!signal) throw Error("所有者の検査に中断シグナルが届きませんでした。");
    ownershipChecks.push(signal);
    firstStarted.resolve();
    if (ownershipChecks.length === 1) {
      await firstClosed.promise;
    } else {
      lastStarted.resolve();
      await lastClosed.promise;
    }
    signal.throwIfAborted();
    throw Error("中断済みの要求が所有者の検査を通過しました。");
  });
  const find = (request: string) =>
    api
      .javaTraceSources("session", request, undefined, "example/Invoice.java")
      .catch((error: Error) => error);
  const first = find("first");
  await firstStarted.promise;
  const replaced = find("replaced");
  const last = api
    .javaTraceSource(
      "session",
      "last",
      "a".repeat(40),
      "src/example/Invoice.java",
    )
    .catch((error: Error) => error);

  expect(ownershipChecks).toHaveLength(1);
  expect(ownershipChecks[0].aborted).toBe(true);
  firstClosed.resolve();
  await lastStarted.promise;
  expect(ownershipChecks).toHaveLength(2);
  api.cancelJavaTraceRead("session", "replaced");
  expect(ownershipChecks[1].aborted).toBe(false);
  api.cancelJavaTraceRead("session", "last");
  expect(ownershipChecks[1].aborted).toBe(true);
  lastClosed.resolve();
  await expect(first).resolves.toEqual({ canceled: true });
  await expect(replaced).resolves.toEqual({ canceled: true });
  await expect(last).resolves.toEqual({ canceled: true });
});

it("ソース候補が多い場合に件数を制限し、ディレクトリを指定して残りを探せる", async ({
  onTestFinished,
}) => {
  const repository = mkdtempSync(join(tmpdir(), "grove-many-trace-sources-"));
  onTestFinished(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-qb", "main", "--template=");
  for (let index = 0; index < 257; index++) {
    const directory = join(
      repository,
      "module-" + index.toString().padStart(3, "0"),
      "example",
    );
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "Invoice.java"),
      "package example; class Invoice {}\n",
    );
  }
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Repeated source roots");
  const commit = git("rev-parse", "HEAD");
  const candidates = await findJavaTraceSources(
    repository,
    commit,
    "example/Invoice.java",
  );
  expect(candidates.truncated).toBe(true);
  expect(candidates.sourcePaths).toHaveLength(256);
  expect(candidates.sourcePaths).not.toContain(
    "module-256/example/Invoice.java",
  );
  await expect(
    findJavaTraceSources(
      repository,
      commit,
      "example/Invoice.java",
      undefined,
      {
        sourceRoot: "module-256",
      },
    ),
  ).resolves.toEqual({
    commit,
    sourcePaths: ["module-256/example/Invoice.java"],
    unverifiedModulePaths: [],
  });
});
