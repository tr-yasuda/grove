import {
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MavenDependencyOutput } from "./mavenDependencyOutput.ts";

const tree = "dev:root:jar:1\n";

it.each([
  ["ログがない", [], true],
  [
    "警告なし",
    ["[INFO] --- dependency:3.10.", "0:tree (default-cli) @ root ---"],
    false,
  ],
  [
    "分割された警告",
    ["[WARN", "ING] missing\n[INFO] dependency:3.10.0:tree"],
    true,
  ],
  [
    "同じ実行のエラー",
    ["[INFO] dependency:3.10.0:tree\n[ERROR] failure"],
    true,
  ],
] as const)(
  "直接依存のないツリーと出力欠落を区別する（%s）",
  async (_, chunks, warning) => {
    const output = new MavenDependencyOutput();
    try {
      for (const chunk of chunks) output.observe("stdout", chunk);
      writeFileSync(output.path, tree);
      expect(await output.read()).toEqual({
        kind: "tree",
        tree: { root: "dev:root:jar:1", nodes: [] },
        warning,
      });
    } finally {
      output.close();
    }
    expect(existsSync(output.path)).toBe(false);
  },
);

it.each([
  ["", "unavailable"],
  [tree + "+- bad", "invalid"],
  [Buffer.alloc(128 * 1024 + 1, 65), "limit"],
  [Buffer.from([0xff]), "unavailable"],
] as const)("Maven の不完全な出力を成功にしない（%#）", async (data, kind) => {
  const output = new MavenDependencyOutput();
  try {
    writeFileSync(output.path, data);
    expect(await output.read()).toEqual({ kind });
  } finally {
    output.close();
  }
});

it("Maven 実行中に同名ファイルが入れ替わったら内容を採用せず、別のファイルは削除しない", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "grove-maven-replacement-"));
  const output = new MavenDependencyOutput();
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(output.path, { force: true });
  });
  try {
    renameSync(output.path, join(dir, "original"));
    writeFileSync(output.path, tree, { flag: "wx" });
    expect(await output.read()).toEqual({ kind: "unavailable" });
  } finally {
    output.close();
  }
  expect(readFileSync(output.path, "utf8")).toBe(tree);
});
