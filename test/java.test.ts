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
  findJavaFxmlDeclarations,
  inspectJavaBundleLiteral,
  javaFileStructure,
  springMvcEndpoints,
} from "../src/modules/java/java.ts";
import {
  javaStructureParser,
  readJavaStructure,
  type JavaDeclaration,
} from "../src/modules/java/javaStructureParser.ts";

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

test(
  "JDK が返す注釈・オーバーロード・ネスト・compact constructor の宣言範囲を保持する",
  { skip: !compiler, timeout: 50_000 },
  async () => {
    const lines = [
      "@Deprecated",
      "class 請求 {",
      '  String description = "🧾"; @Deprecated void total() {}',
      "  void total(Unresolved amount) {}",
      "  class Nested { int cents; }",
      "  record Line(int amount) {",
      "    Line { if (amount < 0) throw new IllegalArgumentException(); }",
      "    Line(int amount, String unit) { this(amount); }",
      "  }",
      "}",
      "interface Rounding { void round(); }",
      "",
    ];
    const source = lines.join("\r\n");
    const result = await javaFileStructure(source, "請求.java");
    assert.equal(result.kind, "declarations");
    function names(declarations: JavaDeclaration[]): unknown[] {
      return declarations.map(({ name, kind, start, end, children }) => [
        name,
        kind,
        source.slice(start, end),
        names(children),
      ]);
    }
    assert.deepEqual(names(result.declarations), [
      [
        "請求",
        5,
        lines.slice(0, 10).join("\r\n"),
        [
          ["description", 8, 'String description = "🧾";', []],
          ["total", 6, "@Deprecated void total() {}", []],
          ["total", 6, "void total(Unresolved amount) {}", []],
          [
            "Nested",
            5,
            "class Nested { int cents; }",
            [["cents", 8, "int cents;", []]],
          ],
          [
            "Line",
            5,
            lines.slice(5, 9).join("\r\n").trimStart(),
            [
              ["amount", 8, "int amount", []],
              ["Line", 9, lines[6].trim(), []],
              ["Line", 9, lines[7].trim(), []],
            ],
          ],
        ],
      ],
      ["Rounding", 5, lines[10], [["round", 6, "void round();", []]]],
    ]);
  },
);

test(
  "構文を修正するまで Java の壊れた宣言を選択可能にしない",
  { skip: !compiler, timeout: 50_000 },
  async () => {
    assert.deepEqual(
      await javaFileStructure("class Broken { void action( }", "Broken.java"),
      { kind: "syntax" },
    );
  },
);

test(
  "同じ Java 宣言に並べたフィールドを一つの移動先にまとめる",
  { skip: !compiler, timeout: 50_000 },
  async () => {
    const source =
      "class Sample { @Deprecated int a = 1, b = 2, c; int next; }";
    const result = await javaFileStructure(source, "Sample.java");
    assert.equal(result.kind, "declarations");
    const [sample] = result.declarations;
    assert.deepEqual(
      sample.children.map(({ name, start, end }) => [
        name,
        source.slice(start, end),
      ]),
      [
        ["a, b, c", "@Deprecated int a = 1, b = 2, c;"],
        ["next", "int next;"],
      ],
    );
  },
);

test(
  "JDK が開始位置か終了位置を返さない宣言を構造ツリーから除く",
  { skip: !compiler, timeout: 50_000 },
  async (context) => {
    const directory = await mkdtemp(
      join(tmpdir(), "grove-java-structure-positions-"),
    );
    context.onTestFinished(() =>
      rm(directory, { recursive: true, force: true }),
    );
    const source = "class Demo { int noStart; int noEnd; int valid; }";
    await writeFile(join(directory, "Input.java"), source);
    await writeFile(
      join(directory, "Positions.java"),
      `
import com.sun.source.tree.*;
import com.sun.source.util.*;
import javax.tools.*;
import java.util.*;
import java.nio.file.*;
class Positions {
  public static void main(String[] args) throws Exception {
    var compiler = ToolProvider.getSystemJavaCompiler();
    try (var files = compiler.getStandardFileManager(null, null, null)) {
      var task = (JavacTask) compiler.getTask(null, files, null,
          List.of("-proc:none"), null, files.getJavaFileObjects("Input.java"));
      var unit = task.parse().iterator().next();
      var original = Trees.instance(task).getSourcePositions();
      var positions = new SourcePositions() {
        public long getStartPosition(CompilationUnitTree file, Tree tree) {
          if (tree instanceof VariableTree v && v.getName().contentEquals("noStart"))
            return Diagnostic.NOPOS;
          return original.getStartPosition(file, tree);
        }
        public long getEndPosition(CompilationUnitTree file, Tree tree) {
          if (tree instanceof VariableTree v && v.getName().contentEquals("noEnd"))
            return Diagnostic.NOPOS;
          return original.getEndPosition(file, tree);
        }
      };
      System.out.println("declarations");
      new JavaStructureParser(unit, positions, Files.readString(Path.of("Input.java")).length())
          .printDeclarations();
    }
  }
}
${javaStructureParser}
`,
    );
    const result = readJavaStructure(
      execFileSync("java", ["--source", "17", "Positions.java"], {
        cwd: directory,
        encoding: "utf8",
      }),
      source.length,
    );
    assert.equal(result.kind, "declarations");
    assert.deepEqual(
      result.declarations[0]?.children.map(({ name, start }) => [name, start]),
      [["valid", source.indexOf("int valid")]],
    );
  },
);

test("Java の構造と翻訳参照は起動できない JDK と入力上限を区別する", async () => {
  vi.stubEnv("PATH", "");
  try {
    assert.deepEqual(await javaFileStructure("class A {}", "A.java"), {
      kind: "jdk",
    });
    assert.deepEqual(await javaFileStructure("字".repeat(180_000), "A.java"), {
      kind: "limit",
    });
    await assert.rejects(javaFileStructure("", "../A.java"), /ファイル名/);
    assert.deepEqual(
      await inspectJavaBundleLiteral("class A {}", "A.java", 1),
      {
        kind: "jdk",
      },
    );
    assert.deepEqual(
      await inspectJavaBundleLiteral("字".repeat(180_000), "A.java", 1),
      {
        kind: "limit",
      },
    );
  } finally {
    vi.unstubAllEnvs();
  }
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
    // 出力超過で強制終了する子を Node で動かすと、終了時の V8 計測ファイルが途中で切れる。
    const oversizedBytes = 8 * 1024 * 1024 + 1;
    await writeFile(java, `#!/bin/sh\nprintf '%${oversizedBytes}s' x\n`);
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

test.skipIf(process.platform === "win32")(
  "Java の構造と翻訳参照はコンパイラーを含まない JRE、古い JDK、解析の失敗を区別する",
  async (context) => {
    const directory = await mkdtemp(
      join(tmpdir(), "grove-java-structure-launcher-"),
    );
    context.onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    vi.stubEnv("PATH", directory);
    const java = join(directory, "java");
    const source = "class Demo {}";
    async function launchWithModule(version?: number) {
      await writeFile(
        java,
        `#!${process.execPath}
if (process.argv.includes("--describe-module") && ${version !== undefined}) {
  console.log("jdk.compiler@${version}.0.1");
} else {
  console.error("JVM failed");
  process.exitCode = 1;
}
`,
        { mode: 0o700 },
      );
    }

    await launchWithModule();
    assert.deepEqual(await javaFileStructure(source, "Demo.java"), {
      kind: "jdk",
    });
    assert.deepEqual(await inspectJavaBundleLiteral(source, "Demo.java", 1), {
      kind: "jdk",
    });
    await launchWithModule(11);
    assert.deepEqual(await javaFileStructure(source, "Demo.java"), {
      kind: "jdk",
    });
    assert.deepEqual(await inspectJavaBundleLiteral(source, "Demo.java", 1), {
      kind: "jdk",
    });
    await launchWithModule(17);
    await assert.rejects(
      inspectJavaBundleLiteral(source, "Demo.java", 1),
      /Java の翻訳参照を解析できませんでした/,
    );
    await assert.rejects(
      javaFileStructure(source, "Demo.java"),
      /Java の解析に失敗/,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "Java の解析出力が途中で切れたり、クラス宣言が欠けたりすると FXML の位置を返さない",
  async (context) => {
    const directory = await mkdtemp(
      join(tmpdir(), "grove-java-fxml-launcher-"),
    );
    context.onTestFinished(async () => {
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    vi.stubEnv("PATH", directory);
    const sources = [{ fileName: "Order.java", content: "class Order {}" }];
    for (const [output, error] of [
      [
        "class\t1\t1\tdirect\n",
        /Java の作業ツリー解析結果を読み取れませんでした/,
      ],
      [
        "method\t2\t1\tsave\tparameterless\n--end-source--\n",
        /FXML コントローラーの解析結果を読み取れませんでした/,
      ],
    ] as const) {
      await writeFile(
        join(directory, "java"),
        `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(output)});\n`,
        { mode: 0o700 },
      );
      await assert.rejects(
        findJavaFxmlDeclarations(
          sources,
          "Order",
          new AbortController().signal,
        ),
        error,
      );
    }
  },
);
