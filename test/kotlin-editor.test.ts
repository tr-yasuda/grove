import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { compileBuffer } from "../src/modules/kotlin/compiler.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { test, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

const sourcePath = "src/例.kt";
const savedSource = "fun answer(): Int = 42\r\n";
const draftSource =
  '\uFEFF// 下書き\r\nfun answer(): Int {\r\n\tprintln("🌱"); return "wrong"\r\n}\r\n';

async function fixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-kotlin-editor-"));
  const bin = join(root, "bin");
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const service = new Service(join(root, "profile.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  await mkdir(bin);
  await writeFile(join(repo, sourcePath), savedSource);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "編集中の Kotlin");
  const request = (key: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      key,
      args,
    );
  const compiler = (script: string) =>
    writeFile(join(bin, "kotlinc"), `#!${process.execPath}\n${script}`, {
      mode: 0o700,
    });
  return { root, repo, bin, service, session, request, compiler };
}

test.skipIf(process.platform === "win32")(
  "編集中の Kotlin を一時ファイルで検査し、作業ツリーを保存せず位置つき診断を返す",
  async (context) => {
    const { session, repo, request, compiler } = await fixture(context);
    vi.stubEnv("CLASSPATH", "invalid-project-classpath");
    vi.stubEnv("KOTLIN_RUNNER", "1");
    const column = draftSource.split("\r\n")[2].indexOf('"wrong"') + 1;
    await compiler(`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const file = process.argv.find((arg) => arg.endsWith(".kt"));
assert.equal(file.split("/").at(-1), "例.kt");
assert.equal(readFileSync(file, "utf8"), ${JSON.stringify(draftSource)});
assert.notEqual(process.cwd(), ${JSON.stringify(session.cwd)});
assert.notEqual(process.cwd(), ${JSON.stringify(repo)});
assert(!process.argv.includes("-script"));
assert.equal(process.env.CLASSPATH, undefined);
assert.equal(process.env.KOTLIN_RUNNER, undefined);
assert(process.argv.includes("-J-Dorg.jetbrains.kotlin.cliMessageRenderer=XML"));
console.error('<MESSAGES><error path="' + file + '" line="3" column="${column}">Return type mismatch.</error></MESSAGES>');
process.exitCode = 1;
`);
    assert.deepEqual(
      await request(
        "checkKotlin",
        session.id,
        sourcePath,
        randomUUID(),
        draftSource,
      ),
      {
        kind: "checked",
        issues: [
          {
            line: 3,
            column,
            message: "Return type mismatch.",
            severity: "error",
          },
        ],
      },
    );
    for (const cwd of [repo, session.cwd]) {
      assert.equal(await readFile(join(cwd, sourcePath), "utf8"), savedSource);
      assert.deepEqual(await readdir(join(cwd, "src")), ["例.kt"]);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "別のセッションのパス、作業ツリー外、シンボリックリンクと Kotlin スクリプトを拒否する",
  async (context) => {
    const { session, repo, service, request, compiler } =
      await fixture(context);
    const another = await service.api.create(repo, "別の作業ツリー");
    await writeFile(join(session.cwd, "OnlyFirst.kt"), savedSource);
    await writeFile(join(session.cwd, "build.gradle.kts"), "println(42)");
    await symlink(join(repo, sourcePath), join(session.cwd, "Link.kt"));
    await compiler("process.exitCode = 2;");
    assert.throws(
      () =>
        request(
          "checkKotlin",
          session.id,
          "../外.kt",
          randomUUID(),
          draftSource,
        ),
      /相対パス/,
    );
    for (const [id, path] of [
      [session.id, "Link.kt"],
      [session.id, "build.gradle.kts"],
      [another.id, "OnlyFirst.kt"],
    ]) {
      assert.deepEqual(
        await request("checkKotlin", id, path, randomUUID(), draftSource),
        { kind: "changed" },
      );
    }
    assert.deepEqual(
      await request(
        "checkKotlin",
        session.id,
        sourcePath,
        randomUUID(),
        "葉".repeat(350_000),
      ),
      { kind: "inputLimit" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "コンパイラが見つからない場合と対象外の診断出力を区別する",
  async (context) => {
    const { bin, compiler } = await fixture(context);
    vi.stubEnv("PATH", bin);
    const signal = new AbortController().signal;
    assert.deepEqual(await compileBuffer("Demo.kt", savedSource, signal), {
      kind: "unavailable",
    });
    await compiler(
      `console.error('<MESSAGES><error path="/unrelated.kt" line="1" column="1">Unexpected diagnostic</error></MESSAGES>'); process.exitCode = 1;`,
    );
    assert.deepEqual(await compileBuffer("Demo.kt", savedSource, signal), {
      kind: "invalidOutput",
    });
    await compiler(
      `console.error("internal exception"); process.exitCode = 2;`,
    );
    assert.deepEqual(await compileBuffer("Demo.kt", savedSource, signal), {
      kind: "failed",
    });
    await compiler(
      `process.stdout.write("x".repeat(5 * 1024 * 1024)); ${waitForTermination}`,
    );
    assert.deepEqual(await compileBuffer("Demo.kt", savedSource, signal), {
      kind: "outputLimit",
    });
  },
);

test.skipIf(process.platform === "win32")(
  "起動から30秒経っても終了しないコンパイラを停止し、一時コピーを削除する",
  { timeout: 10_000 },
  async (context) => {
    const { root, compiler } = await fixture(context);
    const marker = join(root, "compiler-started");
    await compiler(`
require("node:fs").writeFileSync(${JSON.stringify(marker)}, process.cwd());
setInterval(() => {}, 1000);
`);
    const cancellation = new AbortController();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = compileBuffer("Demo.kt", savedSource, cancellation.signal);
    try {
      let directory: string | undefined;
      for (let attempt = 0; attempt < 100 && !directory; attempt++) {
        directory = await readFile(marker, "utf8").catch(() => undefined);
        if (!directory) await pause(20);
      }
      assert(directory, "一時ソースを渡されたコンパイラが起動していません");
      await vi.advanceTimersByTimeAsync(29_999);
      assert.equal(
        await readFile(join(directory, "Demo.kt"), "utf8"),
        savedSource,
      );
      await vi.advanceTimersByTimeAsync(1);
      assert.deepEqual(await result, { kind: "timeout" });
      await assert.rejects(readdir(directory), { code: "ENOENT" });
    } finally {
      cancellation.abort();
      await result;
      vi.useRealTimers();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "終了すると起動済みのコンパイラと子プロセスを止め、一時ファイルを削除する",
  async (context) => {
    const { root, service, session, request, compiler } =
      await fixture(context);
    const ready = join(root, "ready");
    const release = join(root, "release");
    const leaked = join(root, "leaked");
    const worker = `
import { existsSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(ready)}, process.cwd());
setInterval(() => {
  if (existsSync(${JSON.stringify(release)})) writeFileSync(${JSON.stringify(leaked)}, "");
}, 5);
`;
    await compiler(`
import { spawn } from "node:child_process";
spawn(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(worker)}], { stdio: "ignore" });
setInterval(() => {}, 100);
`);
    const active = request(
      "checkKotlin",
      session.id,
      sourcePath,
      randomUUID(),
      draftSource,
    );
    await vi.waitFor(async () => assert.ok(await readFile(ready, "utf8")), {
      timeout: 4_000,
    });
    const directory = await readFile(ready, "utf8");
    await service.shutdown();
    assert.deepEqual(await active, { kind: "cancelled" });
    await writeFile(release, "");
    await pause(75);
    await assert.rejects(readFile(leaked), { code: "ENOENT" });
    await assert.rejects(readdir(directory), { code: "ENOENT" });
    assert.deepEqual(
      await request(
        "checkKotlin",
        session.id,
        sourcePath,
        randomUUID(),
        draftSource,
      ),
      { kind: "changed" },
    );
  },
);

test.skipIf(process.platform === "win32")(
  "取り消された検査の結果を待つ間も別の要求IDを取り消せず、最新の本文だけを検査する",
  async (context) => {
    const { session, request, compiler } = await fixture(context);
    await compiler(`
import { readFileSync } from "node:fs";
const source = process.argv.at(-1);
if (readFileSync(source, "utf8") !== ${JSON.stringify(draftSource)}) process.exit(2);
console.error('<MESSAGES><warning path="' + source + '" line="1" column="1">最新\u001Aの警告</warning></MESSAGES>');
`);
    const locked = deferred<void>();
    const release = deferred<void>();
    const gate = withWorktreeLock(session.cwd, async () => {
      locked.resolve();
      await release.promise;
    });
    const firstId = randomUUID();
    const secondId = randomUUID();
    await locked.promise;
    const first = request(
      "checkKotlin",
      session.id,
      sourcePath,
      firstId,
      savedSource,
    );
    const second = request(
      "checkKotlin",
      session.id,
      sourcePath,
      secondId,
      draftSource,
    );
    try {
      await request("cancelKotlinCheck", session.id, firstId);
    } finally {
      release.resolve();
      await gate;
    }
    assert.deepEqual(await first, { kind: "cancelled" });
    assert.deepEqual(await second, {
      kind: "checked",
      issues: [
        { line: 1, column: 1, severity: "warning", message: "最新�の警告" },
      ],
    });
  },
);

test.skipIf(process.platform === "win32")(
  "一時領域が作業ツリーへのリンクか存在しない場合は拒否し、似た名前の外部ディレクトリでは検査できる",
  async (context) => {
    const { root, repo, session, request, compiler } = await fixture(context);
    await compiler('console.error("<MESSAGES/>");');
    const linked = join(root, "linked-temporary");
    await symlink(session.cwd, linked);
    for (const path of [linked, repo, join(root, "missing")]) {
      vi.stubEnv("TMPDIR", path);
      assert.deepEqual(
        await request(
          "checkKotlin",
          session.id,
          sourcePath,
          randomUUID(),
          draftSource,
        ),
        { kind: "temporaryDirectory" },
      );
    }
    const sibling = `${repo}-temporary`;
    await mkdir(sibling);
    vi.stubEnv("TMPDIR", sibling);
    assert.deepEqual(
      await request(
        "checkKotlin",
        session.id,
        sourcePath,
        randomUUID(),
        draftSource,
      ),
      { kind: "checked", issues: [] },
    );
    assert.deepEqual(await readdir(sibling), []);
  },
);

test.skipIf(process.platform === "win32")(
  "不完全なXML、対象外の行・列、エラーと終了コードの食い違いは診断として返さない",
  async (context) => {
    const { compiler } = await fixture(context);
    const text = "abc\ndef";
    const signal = new AbortController().signal;
    for (const [output, code, kind] of [
      ["<!DOCTYPE MESSAGES><MESSAGES/>", 0, "invalidOutput"],
      ["<MESSAGES>", 0, "invalidOutput"],
      ["<OTHER/>", 0, "invalidOutput"],
      [
        "<MESSAGES><exception>internal error</exception></MESSAGES>",
        0,
        "failed",
      ],
      ["<MESSAGES><error>missing JDK</error></MESSAGES>", 1, "failed"],
      [
        '<MESSAGES><warning path="SOURCE" line="NaN" column="1">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="1" column="1.5">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="0" column="1">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="1" column="0">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="3" column="1">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="1" column="5">bad</warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><warning path="SOURCE" line="1" column="1"><hidden/></warning></MESSAGES>',
        0,
        "invalidOutput",
      ],
      [
        '<MESSAGES><error path="SOURCE" line="1" column="1">bad</error></MESSAGES>',
        0,
        "invalidOutput",
      ],
      ["<MESSAGES/>", 1, "invalidOutput"],
    ] as const) {
      await compiler(
        `console.error(${JSON.stringify(output)}.replaceAll("SOURCE", process.argv.at(-1))); process.exitCode = ${code};`,
      );
      assert.deepEqual(
        await compileBuffer("Demo.kt", text, signal),
        { kind },
        output,
      );
    }
  },
);

test.skipIf(process.platform === "win32")(
  "同じ診断をまとめ、位置や重要度、本文の異なる指摘を区別して100件まで返す",
  async (context) => {
    const { compiler } = await fixture(context);
    await compiler(`
const source = process.argv.at(-1);
const warning = (line, column, text) => '<warning path="' + source + '" line="' + line + '" column="' + column + '">' + text + '</warning>';
console.error('<MESSAGES><info>compiler info</info><warning>global warning</warning>' +
  warning(1, 1, "同じ") + warning(1, 1, "同じ") + warning(2, 1, "同じ") + warning(1, 2, "同じ") +
  '<error path="' + source + '" line="1" column="1">同じ</error>' +
  warning(1, 1, "字".repeat(1001)) +
  Array.from({ length: 110 }, (_, n) => warning(2, 4, 'warning ' + n)).join('') + '</MESSAGES>');
process.exitCode = 1;
`);
    assert.deepEqual(
      await compileBuffer("Demo.kt", "abc\rdef", new AbortController().signal),
      {
        kind: "checked",
        issues: [
          { line: 1, column: 1, severity: "warning", message: "同じ" },
          { line: 2, column: 1, severity: "warning", message: "同じ" },
          { line: 1, column: 2, severity: "warning", message: "同じ" },
          { line: 1, column: 1, severity: "error", message: "同じ" },
          {
            line: 1,
            column: 1,
            severity: "warning",
            message: "字".repeat(1_000),
          },
          ...Array.from({ length: 95 }, (_value, id) => ({
            line: 2,
            column: 4,
            severity: "warning",
            message: `warning ${id}`,
          })),
        ],
      },
    );
  },
);

test.runIf(process.env.GROVE_TEST_KOTLINC === "1")(
  "実際の kotlinc が BOM、CRLF、タブ、UTF-16 の位置を返し、XML 内の警告も復元する",
  { timeout: 70_000 },
  async () => {
    const signal = new AbortController().signal;
    const firstLine = 'fun first(): Int { return "first" }';
    const text = draftSource.replace("// 下書き", firstLine);
    const result = await compileBuffer('白 " & 空.kt', text, signal);
    assert.equal(result.kind, "checked");
    assert.deepEqual(
      result.issues.map(({ line, column, severity }) => ({
        line,
        column,
        severity,
      })),
      [
        {
          line: 1,
          column: firstLine.indexOf('"first"') + 1,
          severity: "error",
        },
        {
          line: 3,
          column: draftSource.split("\r\n")[2].indexOf('"wrong"') + 1,
          severity: "error",
        },
      ],
    );
    assert.match(result.issues[0].message, /mismatch/i);
    const warnings = await compileBuffer(
      "Demo.kt",
      `@Deprecated("old < & > abc\\u0001def")
fun old() = 1
fun answer() = old()
fun second() = old()
`,
      signal,
    );
    assert.equal(warnings.kind, "checked");
    assert.deepEqual(
      warnings.issues.map(({ line, column, severity }) => ({
        line,
        column,
        severity,
      })),
      [
        { line: 3, column: 16, severity: "warning" },
        { line: 4, column: 16, severity: "warning" },
      ],
    );
    assert.match(warnings.issues[0].message, /old < & > abc�def/);
  },
);

test.runIf(process.env.GROVE_TEST_KOTLINC === "1")(
  "一時ディレクトリのパスにコロンがあっても外部のクラスを検査に含めない",
  { timeout: 45_000 },
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "grove-kotlin-classpath-"));
    context.onTestFinished(() => rm(root, { recursive: true, force: true }));
    const extraClasspath = join(root, "segment");
    const temporaryDirectory = join(root, "segment:tail");
    const javaSource = join(root, "External.java");
    await mkdir(extraClasspath);
    await mkdir(temporaryDirectory);
    await writeFile(
      javaSource,
      "package fixture; public class External { public static int value() { return 42; } }",
    );
    execFileSync("javac", ["-d", extraClasspath, javaSource]);
    vi.stubEnv("TMPDIR", temporaryDirectory);
    try {
      const result = await compileBuffer(
        "Demo.kt",
        "fun answer() = fixture.External.value()\n",
        new AbortController().signal,
      );
      assert.equal(result.kind, "checked");
      assert.equal(result.issues.length, 1);
      assert.match(result.issues[0].message, /unresolved reference .*fixture/i);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "一時領域が作業ツリーや元リポジトリの中なら本文を書き出さずに検査を断る",
  async (context) => {
    const { root, repo, session, request, compiler } = await fixture(context);
    const started = join(root, "compiler-started");
    const link = join(root, "linked-temp");
    await symlink(repo, link);
    await compiler(`
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(started)}, "");
console.log("<MESSAGES></MESSAGES>");
`);
    for (const temporaryRoot of [session.cwd, link]) {
      vi.stubEnv("TMPDIR", temporaryRoot);
      assert.deepEqual(
        await request(
          "checkKotlin",
          session.id,
          sourcePath,
          randomUUID(),
          draftSource,
        ),
        { kind: "temporaryDirectory" },
      );
    }
    await assert.rejects(readFile(started), { code: "ENOENT" });
  },
);
