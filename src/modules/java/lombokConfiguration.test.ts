import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  readLombokConfiguration,
  sameLombokConfiguration,
} from "./lombokConfiguration.ts";

let directory: string;
let worktree: string;
const source = "src/nested/Product.java";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "grove-lombok-config-"));
  worktree = join(directory, "tree");
  await mkdir(join(worktree, "src/nested"), { recursive: true });
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

it("近い設定から最初の stopBubbling までを読み、対象外の親の import は評価しない", async () => {
  await writeFile(
    join(directory, "lombok.config"),
    "import /external/file.config\n",
  );
  await writeFile(join(worktree, "lombok.config"), "import another.config\n");
  await writeFile(
    join(worktree, "src/lombok.config"),
    "  CONFIG.stopBubblİng = TRUE\r\nlombok.accessors.fluent = true\r\n",
  );
  await writeFile(
    join(worktree, "src/nested/lombok.config"),
    "# import ../unused\nconfig.stopBubbling = true\nclear config.stopBubbling\n",
  );
  const result = await readLombokConfiguration(worktree, source);
  expect(result).toEqual({
    kind: "configuration",
    files: [
      {
        path: "src/nested/lombok.config",
        content:
          "# import ../unused\nconfig.stopBubbling = true\nclear config.stopBubbling\n",
        version: expect.any(String),
      },
      {
        path: "src/lombok.config",
        content:
          "  CONFIG.stopBubblİng = TRUE\r\nlombok.accessors.fluent = true\r\n",
        version: expect.any(String),
      },
    ],
  });
});

it("非標準の行区切りや空白に続く有効な import も起動前に拒否する", async () => {
  await writeFile(
    join(worktree, "lombok.config"),
    "# setting\u2028  import\f../some-file.config\u0085config.stopBubbling=true\n",
  );
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configImport",
  });
});

it("停止指定を false で上書きした場合、作業ツリーの外に設定があれば拒否する", async () => {
  await writeFile(
    join(directory, "lombok.config"),
    "lombok.accessors.fluent = true\n",
  );
  await writeFile(
    join(worktree, "lombok.config"),
    "config.stopBubbling = true\nconfig.stopBubbling = false\n",
  );
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configOutside",
  });
  await rm(join(directory, "lombok.config"));
  expect(await readLombokConfiguration(worktree, source)).toMatchObject({
    kind: "configuration",
    files: [{ path: "lombok.config" }],
  });
});

it("リンク、UTF-8 で読めない設定、上限を超える設定の使用を拒否する", async () => {
  const external = join(directory, "external.config");
  const config = join(worktree, "lombok.config");
  await writeFile(external, "config.stopBubbling = true\n");
  await symlink(external, config);
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configUnreadable",
  });
  await rm(config);
  await link(external, config);
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configUnreadable",
  });
  await rm(config);
  await writeFile(config, Buffer.from([0xff]));
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configUnreadable",
  });
  await writeFile(config, Buffer.alloc(64 * 1024 + 1, " "));
  expect(await readLombokConfiguration(worktree, source)).toEqual({
    kind: "configUnreadable",
  });
});

it("祖先を調べる上限を超えた場合、設定の継承を途中で打ち切って成功扱いしない", async () => {
  const nested = "layer/".repeat(65);
  await mkdir(join(worktree, nested), { recursive: true });
  expect(
    await readLombokConfiguration(worktree, `${nested}Product.java`),
  ).toEqual({ kind: "configUnreadable" });
});

it("設定の追加、版の変化と異なるファイルへの移動を区別する", () => {
  const config = {
    path: "lombok.config",
    version: "1",
    content: "config.stopBubbling = true",
  };
  expect(sameLombokConfiguration([config], [{ ...config }])).toBe(true);
  expect(sameLombokConfiguration([config], [])).toBe(false);
  expect(
    sameLombokConfiguration(
      [config],
      [{ ...config, path: "src/lombok.config" }],
    ),
  ).toBe(false);
  expect(sameLombokConfiguration([config], [{ ...config, version: "2" }])).toBe(
    false,
  );
  expect(
    sameLombokConfiguration(
      [config],
      [{ ...config, content: "config.stopBubbling = false" }],
    ),
  ).toBe(false);
});
