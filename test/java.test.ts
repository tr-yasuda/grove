import { test } from "vitest";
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
import { bytecode, diagnose } from "../src/modules/java/java.ts";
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
