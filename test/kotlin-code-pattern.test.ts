import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { inspectKotlinCodePattern } from "../src/modules/kotlin/codePatternProcess.ts";
import { KotlinPsiChecks } from "../src/modules/kotlin/psiChecks.ts";
import { confirmProcessGroupExited } from "../src/platform/processGroup.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const testCompiler = process.env.GROVE_TEST_KOTLINC === "1";

test.skipIf(!testCompiler)(
  "Kotlin の式を構文で探し、同名の変数が同じ式を指す範囲を返す",
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), "grove-kotlin-pattern-"));
    vi.stubEnv("ADE_WORKTREES", join(directory, "worktrees"));
    const service = new Service(join(directory, "profile.sqlite"), () => {});
    const repo = join(directory, "repository");
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    context.onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    git("init", "-q");
    git(...testGitIdentity, "commit", "-qm", "Initial", "--allow-empty");
    const session = await service.api.create(repo, "Kotlin の構文検索");
    const text = [
      "// pair(x, x)",
      'val example = "😀 pair(x, x)"',
      "val different = pair(x, y)",
      "val same = pair(sum(x, 1), sum(x, /* comment */ 1))",
    ].join("\r\n");
    const start = text.indexOf("pair(sum");
    const request = dispatchDesktopRequest(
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
      "searchKotlinCodePattern",
      [session.id, randomUUID(), text, "pair($value$, $value$)"],
    );
    await expect(request).resolves.toEqual({
      kind: "matches",
      matches: [{ start, end: text.length }],
      limited: false,
    });
  },
);

test.skipIf(!testCompiler)(
  "インポートの名前を除き、BOM と単独 CR を含む本文の式の範囲を返す",
  async () => {
    const text =
      "\uFEFFpackage settings.current\rimport settings.current\rval state = settings.current\r";
    const start = text.lastIndexOf("settings.current");
    await expect(
      inspectKotlinCodePattern(
        text,
        "settings.current",
        AbortSignal.timeout(10_000),
      ),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start, end: text.length - 1 }],
    });
  },
);

test.skipIf(!testCompiler)(
  "安全呼び出しのレシーバーと別名の変数を照合し、テンプレート内の式にも移動できる",
  async () => {
    const matching = "store?.pair(first, second)";
    const text = [
      "val plain = store.pair(first, second)",
      'val displayed = "🌱 ${store?.pair(first, second)}"',
      "val missing = store?.pair(first)",
    ].join("\n");
    const start = text.indexOf(matching);
    await expect(
      inspectKotlinCodePattern(
        text,
        "$receiver$?.pair($left$, $right$)",
        AbortSignal.timeout(10_000),
      ),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start, end: start + matching.length }],
    });
  },
);

test.skipIf(!testCompiler)(
  "二つの式、型名の変数、構文エラーのある本文を検索結果として扱わない",
  async () => {
    const text = "val item = pair(1, 2)";
    for (const [source, query, kind] of [
      [text, "pair(1, 2); other()", "querySyntax"],
      [text, "item is $Type$", "querySyntax"],
      [text + "\nval unfinished =", "pair(1, 2)", "sourceSyntax"],
    ]) {
      await expect(
        inspectKotlinCodePattern(source, query, AbortSignal.timeout(10_000)),
      ).resolves.toEqual({ kind });
    }
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "上限を超えた検索で最初の二百件を本文順に返す",
  async () => {
    const lines = Array.from({ length: 201 }, (_, i) => `val a${i} = 42\n`);
    const text = lines.join("");
    let offset = 0;
    const expected = lines.slice(0, 200).map((line) => {
      const start = offset + line.lastIndexOf("42");
      offset += line.length;
      return { start, end: start + 2 };
    });
    await expect(
      inspectKotlinCodePattern(text, "42", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({ kind: "matches", limited: true, matches: expected });
  },
);

test.skipIf(process.platform === "win32")(
  "標準入力で検索し、中止後に子プロセスと一時領域を片付けて次の要求を受け付ける",
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "grove-kotlin-pattern-fake-"));
    const executable = join(root, "bin");
    const library = join(root, "lib");
    await mkdir(executable);
    await mkdir(library);
    await writeFile(join(library, "kotlin-compiler.jar"), "");
    await writeFile(join(executable, "kotlinc"), "", { mode: 0o700 });
    vi.stubEnv("PATH", join(root, "missing") + delimiter + executable);
    vi.stubEnv("TMPDIR", root);
    vi.stubEnv("CLASSPATH", "project.jar");
    vi.stubEnv("JAVA_TOOL_OPTIONS", "malformed");
    const searches = new KotlinPsiChecks(() => ({
      cwd: join(root, "tree"),
      repo: join(root, "repo"),
      archived: 0,
    }));
    context.onTestFinished(async () => {
      await searches.shutdown();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    const java = join(executable, "java");
    await writeFile(
      java,
      `#!${process.execPath}
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
assert.equal(process.env.CLASSPATH, undefined);
assert.equal(process.env.JAVA_TOOL_OPTIONS, undefined);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const request = Buffer.concat(chunks);
const size = request.readUInt32BE(0);
assert.equal(request.length, 8 + size + request.readUInt32BE(4));
assert.equal(request.toString("utf8", 8, 8 + size), "val a = 42");
assert.equal(request.toString("utf8", 8 + size), "42");
assert.deepEqual(process.argv.slice(2), [
  "-Xmx512m",
  "-XX:TieredStopAtLevel=1",
  "-Dfile.encoding=UTF-8",
  "-Djava.awt.headless=true",
  "-cp",
  "compiler/kotlin-compiler.jar",
  "GroveKotlinPattern.java",
]);
writeFileSync(${JSON.stringify(join(root, "entered"))}, process.cwd());
setInterval(() => {}, 1000);
`,
      { mode: 0o700 },
    );
    const {
      searchKotlinCodePattern,
      cancelKotlinCodePattern,
      inspectKtorRoutes,
      cancelKtorRoutes,
    } = searches.api;
    const active = searchKotlinCodePattern(
      "session",
      "current",
      "val a = 42",
      "42",
    );
    let workingDirectory = "";
    await expect
      .poll(async () => {
        workingDirectory = await readFile(join(root, "entered"), "utf8").catch(
          () => "",
        );
        return workingDirectory;
      })
      .toMatch(/grove-kotlin-pattern-/);
    cancelKtorRoutes("current");
    await expect(
      inspectKtorRoutes("session", "other", "val a = 42"),
    ).resolves.toEqual({ kind: "busy" });
    cancelKotlinCodePattern("later");
    await expect(
      searchKotlinCodePattern("session", "later", "val a = 42", "42"),
    ).resolves.toEqual({ kind: "busy" });
    cancelKotlinCodePattern("current");
    await expect(active).resolves.toEqual({ kind: "cancelled" });
    await expect(access(workingDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await writeFile(
      java,
      `#!${process.execPath}\nfor await (const _chunk of process.stdin) {}\nconsole.log("matches\\n8\\t10");\n`,
    );
    await expect(
      searchKotlinCodePattern("session", "later", "val a = 42", "42"),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start: 8, end: 10 }],
    });
    await searches.shutdown();
    await expect(
      searchKotlinCodePattern("session", "later", "val a = 42", "42"),
    ).resolves.toEqual({ kind: "cancelled" });
  },
);

test.skipIf(process.platform === "win32")(
  "検索中にメインを強制終了しても一時領域に本文と検索式を残さない",
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "grove-kotlin-pattern-crash-"));
    const bin = join(root, "bin");
    const library = join(root, "lib");
    const ready = join(root, "ready");
    let parserGroup: number | undefined;
    context.onTestFinished(async () => {
      if (parserGroup !== undefined) {
        try {
          process.kill(-parserGroup, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
        if (!(await confirmProcessGroupExited(parserGroup)))
          throw Error("テスト用の JVM を終了できませんでした。");
      }
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(bin);
    await mkdir(library);
    await writeFile(join(library, "kotlin-compiler.jar"), "");
    await writeFile(join(bin, "kotlinc"), "", { mode: 0o700 });
    await writeFile(
      join(bin, "java"),
      `#!${process.execPath}
import { renameSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(ready + ".new")}, JSON.stringify([process.cwd(), process.pid, process.ppid]));
renameSync(${JSON.stringify(ready + ".new")}, ${JSON.stringify(ready)});
setTimeout(() => {}, 6000);
`,
      { mode: 0o700 },
    );

    const module = new URL(
      "../src/modules/kotlin/codePatternProcess.ts",
      import.meta.url,
    ).href;
    const main = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import { inspectKotlinCodePattern } from ${JSON.stringify(module)};
      await inspectKotlinCodePattern('val draft = find("本文🌱")', 'find($pattern$)', new AbortController().signal);
    `,
      ],
      {
        env: { PATH: bin, TMPDIR: root },
        stdio: "ignore",
      },
    );
    const exit = once(main, "exit");
    try {
      await expect
        .poll(
          async () =>
            access(ready).then(
              () => true,
              () => false,
            ),
          { timeout: 3000 },
        )
        .toBe(true);
      const [workingDirectory, pid, parentPid]: [string, number, number] =
        JSON.parse(await readFile(ready, "utf8"));
      parserGroup = parentPid === main.pid ? pid : parentPid;
      expect(workingDirectory).toMatch(/grove-kotlin-pattern-/);
      expect(main.kill("SIGKILL")).toBe(true);
      await expect(exit).resolves.toEqual([null, "SIGKILL"]);
      expect((await readdir(workingDirectory)).sort()).toEqual([
        "GroveKotlinPattern.java",
        "compiler",
      ]);
      const helper = await readFile(
        join(workingDirectory, "GroveKotlinPattern.java"),
        "utf8",
      );
      expect(helper).not.toContain("本文🌱");
      expect(helper).not.toContain("find($pattern$)");
      expect(await confirmProcessGroupExited(parserGroup)).toBe(true);
    } finally {
      if (main.exitCode === null && main.signalCode === null)
        main.kill("SIGKILL");
      await exit;
    }
  },
  12_000,
);

test("作業ツリーや元のリポジトリにある一時領域を拒否する", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grove-kotlin-pattern-paths-"));
  const cwd = join(root, "worktree");
  const repo = join(root, "repository");
  const worktreeTemporaryDirectory = join(cwd, "temporary");
  await mkdir(worktreeTemporaryDirectory, { recursive: true });
  await mkdir(repo);
  const tools = join(root, "bin");
  const library = join(root, "lib");
  await mkdir(tools);
  await mkdir(library);
  await writeFile(join(library, "kotlin-compiler.jar"), "");
  await writeFile(join(tools, "kotlinc"), "", { mode: 0o700 });
  await writeFile(
    join(tools, "java"),
    `#!${process.execPath}\nconsole.log("matches");\n`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", tools);
  const searches = new KotlinPsiChecks(() => ({
    cwd,
    repo,
    archived: 0,
  }));
  context.onTestFinished(async () => {
    await searches.shutdown();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  for (const path of [worktreeTemporaryDirectory, repo]) {
    vi.stubEnv("TMPDIR", path);
    await expect(
      searches.api.searchKotlinCodePattern(
        "session",
        "query",
        "val x = 42",
        "42",
      ),
    ).resolves.toEqual({ kind: "temporaryDirectory" });
    await expect(readdir(path)).resolves.toEqual([]);
  }
});

test("検索式と本文の UTF-8 上限、起動できない環境と中止済みの要求を見分ける", async () => {
  vi.stubEnv("PATH", ".");
  try {
    const signal = AbortSignal.timeout(10_000);
    await expect(
      inspectKotlinCodePattern("x", "語".repeat(3_000), signal),
    ).resolves.toEqual({ kind: "inputLimit" });
    await expect(
      inspectKotlinCodePattern("語".repeat(360_000), "x", signal),
    ).resolves.toEqual({ kind: "inputLimit" });
    await expect(inspectKotlinCodePattern("x", "x", signal)).resolves.toEqual({
      kind: "unavailable",
    });
    await expect(
      inspectKotlinCodePattern("x", "x", AbortSignal.abort()),
    ).resolves.toEqual({ kind: "cancelled" });
  } finally {
    vi.unstubAllEnvs();
  }
});

test.skipIf(process.platform === "win32")(
  "Kotlin の配布物の欠落と JVM の起動後の異常終了を区別する",
  async (context) => {
    const root = await mkdtemp(join(tmpdir(), "grove-kotlin-pattern-java-"));
    context.onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    const bin = join(root, "bin");
    await mkdir(bin);
    vi.stubEnv("PATH", bin);
    await writeFile(join(bin, "kotlinc"), "", { mode: 0o700 });
    const signal = AbortSignal.timeout(10_000);
    const inspect = () =>
      inspectKotlinCodePattern("val x = 42", "42", signal, root);
    await expect(inspect()).resolves.toEqual({ kind: "unavailable" });
    await mkdir(join(root, "lib"));
    await writeFile(join(root, "lib", "kotlin-compiler.jar"), "");
    await expect(inspect()).resolves.toEqual({ kind: "unavailable" });
    await writeFile(
      join(bin, "java"),
      `#!${process.execPath}\nprocess.exitCode = 1;\n`,
      { mode: 0o700 },
    );
    await expect(inspect()).resolves.toEqual({ kind: "failed" });
    expect((await readdir(root)).sort()).toEqual(["bin", "lib"]);
  },
);

test("アーカイブ済みと取得できないセッションから JVM を起動しない", async () => {
  const searches = new KotlinPsiChecks((session) => {
    if (session !== "archived") throw Error("セッションがありません。");
    return { cwd: "/tree", repo: "/repo", archived: 1 };
  });
  const { searchKotlinCodePattern } = searches.api;
  await expect(
    searchKotlinCodePattern("archived", "first", "42", "42"),
  ).resolves.toEqual({ kind: "changed" });
  await expect(
    searchKotlinCodePattern("missing", "second", "42", "42"),
  ).resolves.toEqual({ kind: "failed" });
  await searches.shutdown();
});

test.skipIf(!testCompiler)(
  "無名関数やラムダ式を検索し、関数本体だけのブロックを候補から除く",
  async () => {
    const anonymous = "fun(x: Int): Int = x + 1";
    const text = [
      "fun f() { val one = 1; println(one) }",
      "fun g() { run { val two = 2; println(two) } }",
      "val anonymous = " + anonymous,
    ].join("\n");
    const matches = await inspectKotlinCodePattern(
      text,
      "$expression$",
      AbortSignal.timeout(10_000),
    );
    expect(matches.kind).toBe("matches");
    if (matches.kind !== "matches") throw Error("式の結果がありません。");
    const snippets = matches.matches.map(({ start, end }) =>
      text.slice(start, end),
    );
    expect(snippets).toContain(anonymous);
    expect(snippets).toContain("{ val two = 2; println(two) }");
    expect(snippets).not.toContain("{ val one = 1; println(one) }");
    expect(snippets).not.toContain("val two = 2; println(two)");
    await expect(
      inspectKotlinCodePattern(text, anonymous, AbortSignal.timeout(10_000)),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start: text.length - anonymous.length, end: text.length }],
    });
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "検索式の前後のコメントを無視し、同名の変数の位置を照合する",
  async () => {
    const text = "val a = pair(1, 1)\nval b = pair(1, 2)";
    await expect(
      inspectKotlinCodePattern(
        text,
        "/* 番号を照合 */ pair($id$, $id$) // 検索式",
        AbortSignal.timeout(10_000),
      ),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start: 8, end: 18 }],
    });
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "呼び出し可能参照のレシーバーを検索し、参照名を式として扱わない",
  async () => {
    const text =
      "val plain = build()\nval callback = build()::run\nval action = ::build";
    const starts = [text.indexOf("build()"), text.lastIndexOf("build()")];
    await expect(
      inspectKotlinCodePattern(text, "build()", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: starts.map((start) => ({ start, end: start + 7 })),
    });
    await expect(
      inspectKotlinCodePattern(text, "build", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({ kind: "matches", limited: false, matches: [] });
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "代入文と反復文、注釈の型名を除き、文の中にある式を検索する",
  async () => {
    const text = [
      "@OptIn(Foo::class)",
      "fun report() {",
      "  var i = 0",
      "  while (i < 3) i += 1",
      "  i = 4",
      "  for (n in listOf(1)) println(n)",
      "}",
    ].join("\n");
    const result = await inspectKotlinCodePattern(
      text,
      "$expression$",
      AbortSignal.timeout(10_000),
    );
    expect(result.kind).toBe("matches");
    if (result.kind !== "matches") throw Error("式の結果がありません。");
    const snippets = result.matches.map(({ start, end }) =>
      text.slice(start, end),
    );
    expect(snippets).toContain("i < 3");
    expect(snippets).toContain("listOf(1)");
    expect(snippets).toContain("Foo::class");
    expect(snippets).not.toContain("i = 4");
    expect(snippets).not.toContain("i += 1");
    expect(snippets).not.toContain("while (i < 3) i += 1");
    expect(snippets).not.toContain("for (n in listOf(1)) println(n)");
    expect(snippets).not.toContain("OptIn");
    await expect(
      inspectKotlinCodePattern(text, "i = 4", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({ kind: "querySyntax" });
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "別の呼び出しを呼び出し先に使う式で内側の呼び出しを検索し、単純名を除く",
  async () => {
    const text = "fun build(): () -> Int = { 1 }\nval action = build()()";
    const start = text.lastIndexOf("build()");
    await expect(
      inspectKotlinCodePattern(text, "build()", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start, end: start + "build()".length }],
    });
    await expect(
      inspectKotlinCodePattern(text, "build", AbortSignal.timeout(10_000)),
    ).resolves.toEqual({ kind: "matches", limited: false, matches: [] });
  },
  15_000,
);

test.skipIf(!testCompiler)(
  "検索式の呼び出し先に変数を置くと関数型の値を呼び出す式にも一致する",
  async () => {
    const text = [
      "val action: () -> Int = { 42 }",
      "val value = action()",
      "val different = action.invoke()",
    ].join("\n");
    const start = text.indexOf("action()");
    await expect(
      inspectKotlinCodePattern(
        text,
        "$callable$()",
        AbortSignal.timeout(10_000),
      ),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [{ start, end: start + "action()".length }],
    });
    const qualified = "action.invoke()";
    const receiverStart = text.indexOf(qualified);
    await expect(
      inspectKotlinCodePattern(
        text,
        "$receiver$.$callable$()",
        AbortSignal.timeout(10_000),
      ),
    ).resolves.toEqual({
      kind: "matches",
      limited: false,
      matches: [
        { start: receiverStart, end: receiverStart + qualified.length },
      ],
    });
  },
  15_000,
);

test.skipIf(process.platform === "win32")(
  "監視プロセスがツールの終了コードを親へ返す",
  async () => {
    const guardian = new URL(
      "../src/modules/kotlin/toolGuardian.ts",
      import.meta.url,
    );
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(guardian),
        process.execPath,
        "--eval",
        "process.exitCode = 7;",
      ],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    try {
      await expect(
        once(child, "exit", { signal: AbortSignal.timeout(3_000) }),
      ).resolves.toEqual([7, null]);
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }
  },
);
