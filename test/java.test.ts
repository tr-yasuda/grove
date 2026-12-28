import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  rm,
  writeFile,
  realpath,
  symlink,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bytecode,
  diagnose,
  springMvcEndpoints,
} from "../src/modules/java/java.ts";
function available(module: string) {
  try {
    execFileSync("java", ["--describe-module", module], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const compiler = available("jdk.compiler");
test(
  "Javaの構文検査では列をUTF-16単位で数え、型の解決は行わない",
  {
    skip: !compiler,
    timeout: 50000,
  },
  async () => {
    assert.deepEqual(
      await diagnose("public class Test { UnknownType value; }"),
      [],
    );
    const code = "class Test {\r\n\tint 変数 = ;\r\n}";
    const [issue] = await diagnose(code);
    assert.equal(issue.line, 2);
    assert.equal(issue.column, code.split("\r\n")[1].indexOf(";") + 1);
    assert(issue.message);
  },
);
test(
  "javapでクラスを初期化せずにプライベートメソッドを逆アセンブルする",
  {
    skip: !compiler || !available("jdk.jdeps"),
    timeout: 30000,
  },
  async (context) => {
    const dir = await realpath(
      await mkdtemp(join(tmpdir(), "grove-bytecode-")),
    );
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }));
    // Only this fixed test fixture is compiled. A static initializer would fail on load.
    await writeFile(
      join(dir, "Demo.java"),
      "class Demo { static { if (true) throw new Error(); } private int value(){ return 42; } }",
    );
    execFileSync(
      "java",
      [
        "-m",
        "jdk.compiler/com.sun.tools.javac.Main",
        "-proc:none",
        "Demo.java",
      ],
      { cwd: dir },
    );
    const result = await bytecode(dir, "Demo.class");
    assert.match(result, /private int value\(\)/);
    assert.match(result, /bipush\s+42/);
    assert.deepEqual((await readdir(dir)).sort(), ["Demo.class", "Demo.java"]);
  },
);
test("Javaビューアは作業領域外のパス、シンボリックリンク、不正なデータを拒否する", async (context) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "grove-class-path-")),
  );
  context.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "Empty.class"), "not a class");
  await assert.rejects(bytecode(dir, "Empty.class"), /無効/);
  await assert.rejects(bytecode(dir, "../Empty.class"), /相対パス/);
  await assert.rejects(bytecode(dir, "Empty.java"), /\.class/);
  if (process.platform !== "win32") {
    await symlink("Empty.class", join(dir, "Link.class"));
    await assert.rejects(bytecode(dir, "Link.class"), /リンク/);
  }
});

test(
  "型検査は編集中のファイル名とJDKだけを使い、解析プログラムを参照させない",
  { skip: !compiler, timeout: 50000 },
  async () => {
    const options = {
      fileName: "例.java",
      locale: "en",
      mode: "types",
    } as const;
    const code =
      'public class 例 { static { if (true) throw new Error(); }\r\n\tString 値 = "🌱"; int x = 値; GroveParser helper; }';
    const issues = await diagnose(code, options);
    assert.equal(issues.length, 2);
    const [assignment, helper] = [...issues].sort(
      (a, b) => a.column - b.column,
    );
    assert.equal(assignment.line, 2);
    assert.equal(
      assignment.column,
      code.split("\r\n")[1].lastIndexOf("値") + 1,
    );
    assert.match(assignment.message, /incompatible types/);
    assert.match(helper.message, /GroveParser/);
    assert.deepEqual(
      await diagnose(
        "public class 例 { java.util.List<String> names; }",
        options,
      ),
      [],
    );
    await assert.rejects(
      diagnose("", { ...options, fileName: "../例.java" }),
      /ファイル名/,
    );
  },
);

test(
  "モジュール宣言でJDKのモジュールと存在しないモジュールを区別する",
  { skip: !compiler, timeout: 50000 },
  async () => {
    const options = {
      mode: "types",
      fileName: "module-info.java",
      locale: "en",
    } as const;
    const issues = await diagnose(
      "module app { requires java.sql; requires absent.example; }",
      options,
    );
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /absent.example/);
  },
);

test("診断と逆アセンブルは入力が8 MiBを超える場合とクラスのヘッダーが途中の場合を拒否する", async (context) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "grove-class-boundaries-")),
  );
  context.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(diagnose("字".repeat(2_796_203)), /8 MiB/);
  await writeFile(
    join(directory, "Short.class"),
    Buffer.from([0xca, 0xfe, 0xba]),
  );
  await writeFile(
    join(directory, "Large.class"),
    Buffer.alloc(8 * 1024 * 1024 + 1),
  );
  await assert.rejects(bytecode(directory, "Short.class"), /無効/);
  await assert.rejects(bytecode(directory, "Large.class"), /8 MiB/);
});

test.skipIf(process.platform === "win32")(
  "JDKの起動失敗、出力上限、壊れた診断を区別して表示する",
  async (context) => {
    const directory = await mkdtemp(
      join(tmpdir(), "grove-java-diagnostic-launcher-"),
    );
    context.onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    vi.stubEnv("PATH", directory);
    const source = "class Demo {\n}\n";
    await assert.rejects(diagnose(source), /Java が見つかりません/);
    const java = join(directory, "java");
    async function install(body: string) {
      await writeFile(java, `#!${process.execPath}\n${body}\n`, {
        mode: 0o700,
      });
    }
    await install('console.error("JVM failed"); process.exitCode = 2;');
    await assert.rejects(diagnose(source), /Java の解析に失敗しました/);
    await install('process.stdout.write("x".repeat(8 * 1024 * 1024 + 1));');
    await assert.rejects(diagnose(source), /解析結果が 8 MiB を超えました/);
    for (const body of [
      'console.log("no separator");',
      'console.log("2.5\\tinvalid offset");',
    ]) {
      await install(body);
      await assert.rejects(diagnose(source), /診断結果を読み取れません/);
    }
    await install('console.log("invalid status");');
    await assert.rejects(
      springMvcEndpoints(source, "Demo.java"),
      /解析結果を読み取れません/,
    );
  },
);
