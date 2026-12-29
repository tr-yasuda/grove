import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readDecompiledClass, readJarEntries } from "./jarArchive.ts";

const javaModules = spawnSync("java", ["--list-modules"], {
  encoding: "utf8",
  timeout: 3_000,
});
const jdkPresent =
  Number(/^jdk\.compiler@(\d+)/m.exec(javaModules.stdout ?? "")?.[1]) >= 17;

test(
  "復元後の ZIP に別の Java があっても選んだクラスの出力だけを読む",
  {
    skip: !jdkPresent,
    timeout: 15_000,
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "grove-vineflower-output-"));
    try {
      const source = "class Selected { int value() { return 42; } }\n";
      await writeFile(join(directory, "Main.java"), source);
      await writeFile(
        join(directory, "Nested1.java"),
        "class Other { int value() { return 17; } }",
      );
      execFileSync(
        "jar",
        ["--create", "--file", "Output.zip", "Nested1.java", "Main.java"],
        { cwd: directory },
      );
      await expect(readDecompiledClass(directory)).resolves.toBe(source);
      execFileSync(
        "jar",
        ["--create", "--file", "Output.zip", "Nested1.java"],
        { cwd: directory },
      );
      await expect(readDecompiledClass(directory)).rejects.toThrow(
        /did not produce readable Java/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("復元結果の ZIP が大きすぎると表示を拒否する", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "grove-vineflower-large-output-"),
  );
  try {
    const file = join(directory, "Output.zip");
    await writeFile(file, "");
    await truncate(file, 8 * 1024 * 1024 + 1);
    await expect(readDecompiledClass(directory)).rejects.toThrow(
      /preview limits/u,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("バージョンディレクトリーはマルチリリース宣言と有効な番号が揃う場合だけ版として表示する", () => {
  const paths = [
    "Sample.class",
    "META-INF/versions/8/Sample.class",
    "META-INF/versions/021/Sample.class",
    "META-INF/versions/21/Sample.class",
    "META-INF/versions/999999999999999999999/Sample.class",
  ];
  const encoded = paths
    .map((path) => Buffer.from(path).toString("base64"))
    .join("\n");
  expect(readJarEntries("multi-release\n" + encoded)).toEqual(
    paths.map((path, index) => ({ path, release: index === 3 ? 21 : null })),
  );
  expect(readJarEntries("regular\n" + encoded)).toEqual(
    paths.map((path) => ({ path, release: null })),
  );
});
