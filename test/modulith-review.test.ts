import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { springModulithReview } from "../src/modules/modulith/review.ts";
import { springModulithSelection } from "../src/modules/modulith/contract.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const orders = "app/src/main/java/demo/orders/package-info.java";
const inventory = "app/src/main/java/demo/inventory/package-info.java";
const spi = "app/src/main/java/demo/orders/spi/package-info.java";
const name = "org.springframework.modulith";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function write(cwd: string, path: string, content: string) {
  await mkdir(join(cwd, path, ".."), { recursive: true });
  await writeFile(join(cwd, path), content);
}

async function useRepository(
  run: (
    service: Service,
    session: Awaited<ReturnType<Service["api"]["create"]>>,
    repo: string,
  ) => Promise<void>,
) {
  const temp = await mkdtemp(join(tmpdir(), "grove-modulith-"));
  const repo = join(temp, "repo");
  vi.stubEnv("ADE_WORKTREES", join(temp, "trees"));
  const service = new Service(join(temp, "sessions.sqlite"), () => {});
  try {
    await write(
      repo,
      orders,
      `@ApplicationModule(id = "purchase")
package demo.orders;
import ${name}.ApplicationModule;`,
    );
    await write(
      repo,
      inventory,
      `// kept in Git
@${name}.NamedInterface(name = "stock")
package demo.inventory;
`,
    );
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "initial declarations");
    await run(service, await service.api.create(repo, "境界レビュー"), repo);
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(temp, { recursive: true, force: true });
  }
}

test.skipIf(!compilerAvailable)(
  "保存済みの境界宣言を選んだ版と比較し、削除側と変更側を照合して開く",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }, repo) => {
      const changed = `// saved in the worktree
@${name}.ApplicationModule(
  allowedDependencies = {}, type = Type.OPEN, id = "sales"
)
package demo.orders;
import ${name}.ApplicationModule.Type;
`;
      await write(cwd, orders, changed);
      await rm(join(cwd, inventory));
      await write(
        cwd,
        spi,
        `@NamedInterface
package demo.orders.spi;
import ${name}.NamedInterface;
`,
      );
      const target = (await api.inspect(id)).rev;
      const result = await api.compareSpringModulith(
        id,
        { base, target },
        crypto.randomUUID(),
      );
      expect(result.kind).toBe("compared");
      if (result.kind !== "compared") throw Error(result.kind);
      expect(result.issues).toEqual([]);
      expect(result.changes).toEqual([
        {
          path: inventory,
          kind: "namedInterface",
          before: expect.objectContaining({
            packageName: "demo.inventory",
            annotation: { kind: "namedInterface", names: ["stock"] },
            line: 2,
          }),
          after: null,
        },
        {
          path: orders,
          kind: "applicationModule",
          before: expect.objectContaining({
            packageName: "demo.orders",
            annotation: {
              kind: "applicationModule",
              id: "purchase",
              allowedDependencies: null,
              type: "CLOSED",
            },
            line: 1,
          }),
          after: expect.objectContaining({
            packageName: "demo.orders",
            annotation: {
              kind: "applicationModule",
              id: "sales",
              allowedDependencies: [],
              type: "OPEN",
            },
            line: 2,
          }),
        },
        {
          path: spi,
          kind: "namedInterface",
          before: null,
          after: expect.objectContaining({
            packageName: "demo.orders.spi",
            annotation: { kind: "namedInterface", names: ["spi"] },
            line: 1,
          }),
        },
      ]);
      const old = result.changes[0].before!;
      const after = result.changes[1].after!;
      const oldSource = {
        revision: base,
        path: inventory,
        start: old.start,
        end: old.end,
        version: old.version,
        worktree: false,
      };
      const currentSource = {
        revision: target,
        path: orders,
        start: after.start,
        end: after.end,
        version: after.version,
        worktree: true,
      };
      expect(
        await api.springModulithSource(
          id,
          springModulithSelection.parse(oldSource),
        ),
      ).toEqual({
        kind: "source",
        line: 2,
        declaration: `@${name}.NamedInterface(name = "stock")`,
      });
      expect(await api.springModulithSource(id, currentSource)).toEqual({
        kind: "source",
        line: 2,
        declaration: changed.split("\n").slice(1, 4).join("\n"),
      });
      await write(cwd, orders, changed.replace(/\n/g, "\r\n"));
      expect(await api.springModulithSource(id, currentSource)).toMatchObject({
        kind: "source",
        line: 2,
      });
      await write(cwd, orders, "\n" + changed);
      expect(await api.springModulithSource(id, currentSource)).toEqual({
        kind: "stale",
      });
      expect(
        await api.springModulithSource(id, {
          ...currentSource,
          worktree: false,
        }),
      ).toMatchObject({ kind: "source", line: 2 });
      expect(
        await api.springModulithSource(id, {
          ...oldSource,
          version: after.version,
        }),
      ).toEqual({ kind: "unavailable" });
      await write(cwd, orders, " ".repeat(65537));
      expect(await api.springModulithSource(id, currentSource)).toEqual({
        kind: "stale",
      });
      await rm(join(cwd, orders));
      await symlink(join(repo, orders), join(cwd, orders));
      expect(await api.springModulithSource(id, currentSource)).toEqual({
        kind: "stale",
      });
      expect(
        await api.springModulithSource(id, {
          ...currentSource,
          revision: "0".repeat(base.length),
        }),
      ).toEqual({ kind: "unavailable" });
      expect(git(cwd, "diff", "--cached")).toBe("");
      expect(git(repo, "status", "--porcelain")).toBe("");
    });
  },
);

test.skipIf(!compilerAvailable)(
  "未解決の値や構文、リンクを宣言の削除として扱わず、別のファイルの宣言差分は読み取る",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(
        cwd,
        orders,
        `@ApplicationModule(allowedDependencies = "order" + "::spi")
package demo.orders;
import ${name}.ApplicationModule;
`,
      );
      await write(
        cwd,
        inventory,
        `@NamedInterface("stock"
package demo.inventory;
import ${name}.NamedInterface;
`,
      );
      await mkdir(join(cwd, spi, ".."), { recursive: true });
      await symlink(join(cwd, orders), join(cwd, spi));
      await write(
        cwd,
        "valid/package-info.java",
        `@${name}.NamedInterface(value = { "z", "a", "z" })
package demo.api;`,
      );
      await write(
        cwd,
        "unresolved/package-info.java",
        `@ApplicationModule
package demo.unresolved;
import ${name}.*;
`,
      );
      await write(
        cwd,
        "wrong-enum/package-info.java",
        `@ApplicationModule(type = Type.OPEN)
package demo.wrong;
import ${name}.ApplicationModule;
import example.Type;
`,
      );
      await write(
        cwd,
        "invalid-literal/package-info.java",
        String.raw`@ApplicationModule(id = "\uD800")
package demo.invalid;
import ${name}.ApplicationModule;
`,
      );
      const target = (await api.inspect(id)).rev;
      expect(
        await api.compareSpringModulith(
          id,
          { base, target },
          crypto.randomUUID(),
        ),
      ).toEqual({
        kind: "compared",
        changes: [
          {
            path: "valid/package-info.java",
            kind: "namedInterface",
            before: null,
            after: expect.objectContaining({
              annotation: { kind: "namedInterface", names: ["a", "z"] },
            }),
          },
        ],
        issues: [
          { path: inventory, side: "target", reason: "syntax" },
          { path: orders, side: "target", reason: "unresolved" },
          { path: spi, side: "target", reason: "input" },
          {
            path: "invalid-literal/package-info.java",
            side: "target",
            reason: "unresolved",
          },
          {
            path: "unresolved/package-info.java",
            side: "target",
            reason: "unresolved",
          },
          {
            path: "wrong-enum/package-info.java",
            side: "target",
            reason: "unresolved",
          },
        ],
      });
    });
  },
);

test.skipIf(!compilerAvailable)(
  "同じ宣言の書式と許可先の順序の変更を除き、明示された型とルート直下の宣言を比較する",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(
        cwd,
        orders,
        `@ApplicationModule(
  allowedDependencies = {"inventory", "checkout::spi"}, id = "purchase", type = CLOSED)
package demo.orders;
import ${name}.ApplicationModule;
import static ${name}.ApplicationModule.Type.CLOSED;
`,
      );
      await write(
        cwd,
        "package-info.java",
        "\ufeff" +
          `@${name}.NamedInterface(value = { "public" }, name = "public")
package demo;
`,
      );
      const initial = (await api.inspect(id)).rev;
      const result = await api.compareSpringModulith(
        id,
        { base, target: initial },
        crypto.randomUUID(),
      );
      expect(result).toMatchObject({
        kind: "compared",
        issues: [],
        changes: [
          {
            path: orders,
            after: {
              annotation: {
                allowedDependencies: ["checkout::spi", "inventory"],
              },
            },
          },
          {
            path: "package-info.java",
            after: { annotation: { names: ["public"] }, line: 1, start: 0 },
          },
        ],
      });
      await write(
        cwd,
        orders,
        `// Annotation with the same values.
@${name}.ApplicationModule(
  type = ${name}.ApplicationModule.Type.CLOSED, id = "purchase",
  allowedDependencies = {"checkout::spi", "inventory"})
package demo.orders;
`,
      );
      await write(
        cwd,
        "package-info.java",
        `@${name}.NamedInterface("public")
package demo;
`,
      );
      await write(
        cwd,
        "other/package-info.java",
        `@NamedInterface("other")
package demo.other;
import example.annotations.NamedInterface;
`,
      );
      const target = (await api.inspect(id)).rev;
      expect(
        await api.compareSpringModulith(
          id,
          { base: initial, target },
          crypto.randomUUID(),
        ),
      ).toEqual({
        kind: "compared",
        changes: [],
        issues: [],
      });
    });
  },
);

test("比較の中止を要求 ID と照合し、作業ツリー単位で再試行できる", async () => {
  await useRepository(async ({ api }, { id, base, cwd }) => {
    await write(cwd, orders, `@${name}.ApplicationModule package demo.orders;`);
    const target = (await api.inspect(id)).rev;
    const request = { base, target };
    const unchanged = api.compareSpringModulith(
      id,
      { base, target: base },
      crypto.randomUUID(),
    );
    api.cancelSpringModulith(id, crypto.randomUUID());
    expect(await unchanged).toEqual({
      kind: "compared",
      changes: [],
      issues: [],
    });
    const requestId = crypto.randomUUID();
    const pending = api.compareSpringModulith(id, request, requestId);
    expect(
      await api.compareSpringModulith(id, request, crypto.randomUUID()),
    ).toEqual({ kind: "busy" });
    api.cancelSpringModulith(id, requestId);
    expect(await pending).toEqual({ kind: "cancelled" });
    expect(
      await api.compareSpringModulith(
        id,
        { base, target: base },
        crypto.randomUUID(),
      ),
    ).toEqual({
      kind: "compared",
      changes: [],
      issues: [],
    });
    expect(
      await api.compareSpringModulith(
        id,
        { base, target: "0".repeat(base.length) },
        crypto.randomUUID(),
      ),
    ).toEqual({
      kind: "unavailable",
    });
  });
});

test("不正な本文を飛ばし、解析のファイル数とバイト数の上限を守る", async () => {
  await useRepository(async ({ api }, { id, cwd, base }) => {
    await write(cwd, orders, " ".repeat(65537));
    await write(cwd, inventory, "\0");
    await write(cwd, "ignored/not-package-info.java", "package demo;");
    const invalidPathIssue =
      process.platform === "linux"
        ? {
            path: "bad-\\xff/package-info.java",
            escapedPath: true,
            side: "target",
            reason: "input",
          }
        : undefined;
    if (invalidPathIssue) {
      const unreadableDirectory = Buffer.concat([
        Buffer.from(join(cwd, "bad-")),
        Buffer.from([0xff]),
      ]);
      await mkdir(unreadableDirectory);
      await writeFile(
        Buffer.concat([unreadableDirectory, Buffer.from("/package-info.java")]),
        "package demo;",
      );
    }
    const invalid = (await api.inspect(id)).rev;
    expect(
      await api.compareSpringModulith(
        id,
        { base, target: invalid },
        crypto.randomUUID(),
      ),
    ).toEqual({
      kind: "compared",
      changes: [],
      issues: [
        { path: inventory, side: "target", reason: "input" },
        { path: orders, side: "target", reason: "limit" },
        ...(invalidPathIssue ? [invalidPathIssue] : []),
      ],
    });

    for (let packageIndex = 0; packageIndex < 33; packageIndex++)
      await write(
        cwd,
        `complex/p${packageIndex}/package-info.java`,
        " ".repeat(65536),
      );
    const tooManyBytes = (await api.inspect(id)).rev;
    expect(
      await api.compareSpringModulith(
        id,
        { base, target: tooManyBytes },
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "limit" });

    for (let packageIndex = 0; packageIndex < 129; packageIndex++)
      await write(
        cwd,
        `complex/p${packageIndex}/package-info.java`,
        `package p${packageIndex};`,
      );
    const tooManyPaths = (await api.inspect(id)).rev;
    expect(
      await api.compareSpringModulith(
        id,
        { base, target: tooManyPaths },
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "limit" });
  });
});

test.skipIf(process.platform !== "linux" || !compilerAvailable)(
  "エスケープ表記と同じ名前を持つ有効なパスの変更を表示する",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      const path = "same/a-\\xff/package-info.java";
      await write(
        cwd,
        path,
        `@${name}.NamedInterface("shipment") package demo.shipment;`,
      );
      const raw = Buffer.concat([
        Buffer.from(join(cwd, "same/a-")),
        Buffer.from([0xff]),
      ]);
      await mkdir(raw);
      await writeFile(
        Buffer.concat([raw, Buffer.from("/package-info.java")]),
        "package invalid;",
      );
      const target = (await api.inspect(id)).rev;
      expect(
        await api.compareSpringModulith(
          id,
          { base, target },
          crypto.randomUUID(),
        ),
      ).toMatchObject({
        kind: "compared",
        changes: [{ path, after: { packageName: "demo.shipment" } }],
        issues: [{ path, side: "target", reason: "input", escapedPath: true }],
      });
    });
  },
);

test.skipIf(!compilerAvailable)(
  "ident で変換された作業ツリーから比較時の Git 版を開き、二重 BOM の位置を誤表示しない",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(cwd, ".gitattributes", "package-info.java ident\n");
      await write(
        cwd,
        orders,
        "// $Id$\n" +
          `@${name}.ApplicationModule(id = "sales")\npackage demo.orders;\n`,
      );
      await write(
        cwd,
        inventory,
        "\ufeff\ufeff// comment\n" +
          `@${name}.NamedInterface("stock")\npackage demo.inventory;\n`,
      );
      git(cwd, "add", ".");
      await rm(join(cwd, orders));
      git(cwd, "checkout", "--", orders);
      expect(await readFile(join(cwd, orders), "utf8")).toMatch(
        /\$Id: [0-9a-f]+ \$/,
      );
      const target = (await api.inspect(id)).rev;
      const report = await api.compareSpringModulith(
        id,
        { base, target },
        crypto.randomUUID(),
      );
      expect(report).toMatchObject({
        kind: "compared",
        changes: [{ path: orders, after: { line: 2 } }],
        issues: [{ path: inventory, side: "target", reason: "syntax" }],
      });
      if (report.kind !== "compared") throw Error(report.kind);
      const declaration = report.changes[0].after!;
      const { start, end, version } = declaration;
      const selection = {
        revision: target,
        path: orders,
        start,
        end,
        version,
        worktree: true,
      };
      expect(await api.springModulithSource(id, selection)).toEqual({
        kind: "stale",
      });
      expect(
        await api.springModulithSource(id, { ...selection, worktree: false }),
      ).toEqual({
        kind: "source",
        line: 2,
        declaration: `@${name}.ApplicationModule(id = "sales")`,
      });
    });
  },
);

test.skipIf(!compilerAvailable)(
  "比較中と宣言を開くときの置換参照を検出し、同じ表示版に異なる本文を混ぜない",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(
        cwd,
        orders,
        `@${name}.ApplicationModule(id = "sales")\npackage demo.orders;\n`,
      );
      const target = (await api.inspect(id)).rev;
      const report = await api.compareSpringModulith(
        id,
        { base, target },
        crypto.randomUUID(),
      );
      expect(report.kind).toBe("compared");
      if (report.kind !== "compared") throw Error(report.kind);
      const { start, end, version } = report.changes[0].before!;
      const beforeBlob = git(cwd, "rev-parse", `${base}:${orders}`);
      const afterBlob = git(cwd, "rev-parse", `${target}:${orders}`);
      git(cwd, "replace", beforeBlob, afterBlob);
      expect(git(cwd, "show", `${base}:${orders}`)).toContain('"sales"');
      expect(
        await api.compareSpringModulith(
          id,
          { base, target },
          crypto.randomUUID(),
        ),
      ).toEqual({ kind: "replacements" });
      expect(
        await api.springModulithSource(id, {
          revision: base,
          path: orders,
          start,
          end,
          version,
          worktree: false,
        }),
      ).toEqual({ kind: "replacements" });
    });
  },
);

test("終了時に待機中の比較を中止し、新しい比較を受け付けない", async () => {
  const review = springModulithReview(
    async (_session, _read, signal) =>
      new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const revision = "a".repeat(40);
  const request = { base: revision, target: revision };
  const pending = review.api.compareSpringModulith(
    "session",
    request,
    crypto.randomUUID(),
  );
  await review.shutdown();
  expect(await pending).toEqual({ kind: "cancelled" });
  expect(
    await review.api.compareSpringModulith(
      "session",
      request,
      crypto.randomUUID(),
    ),
  ).toEqual({ kind: "unavailable" });
});

const defaultDependency = String.raw`"\u00af\\_(\u30c4)_/\u00af"`;
test
  .skipIf(!compilerAvailable)
  .each([defaultDependency, `{ ${defaultDependency} }`])(
  "許可先の既定値だけを指定した %s を省略と同じ扱いにする",
  async (expression) => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(
        cwd,
        orders,
        `@${name}.ApplicationModule(id = "purchase", allowedDependencies = ${expression})
package demo.orders;
`,
      );
      const target = (await api.inspect(id)).rev;
      expect(
        await api.compareSpringModulith(
          id,
          { base, target },
          crypto.randomUUID(),
        ),
      ).toEqual({
        kind: "compared",
        changes: [],
        issues: [],
      });
    });
  },
);

test.skipIf(!compilerAvailable)(
  "許可先の配列に複数の要素があるときは既定値と同じ文字列も残す",
  async () => {
    await useRepository(async ({ api }, { id, cwd, base }) => {
      await write(
        cwd,
        orders,
        `@${name}.ApplicationModule(id = "purchase", allowedDependencies = { ${defaultDependency}, "inventory" })
package demo.orders;
`,
      );
      const duplicate = "duplicate/package-info.java";
      await write(
        cwd,
        duplicate,
        `@${name}.ApplicationModule(allowedDependencies = { ${defaultDependency}, ${defaultDependency} })
package demo.duplicate;
`,
      );
      const target = (await api.inspect(id)).rev;
      expect(
        await api.compareSpringModulith(
          id,
          { base, target },
          crypto.randomUUID(),
        ),
      ).toMatchObject({
        kind: "compared",
        issues: [],
        changes: [
          {
            path: orders,
            before: { annotation: { allowedDependencies: null } },
            after: {
              annotation: { allowedDependencies: ["inventory", "¯\\_(ツ)_/¯"] },
            },
          },
          {
            path: duplicate,
            before: null,
            after: {
              annotation: { allowedDependencies: ["¯\\_(ツ)_/¯"] },
            },
          },
        ],
      });
    });
  },
);

test.skipIf(!compilerAvailable)(
  "空白だけの ID を既定値として比較し、文字を含む ID の元の表記を保つ",
  async () => {
    await useRepository(async ({ api }, { id, cwd }) => {
      await write(
        cwd,
        orders,
        `@${name}.ApplicationModule
package demo.orders;
`,
      );
      const base = (await api.inspect(id)).rev;
      await write(
        cwd,
        orders,
        `@${name}.ApplicationModule(id = " ")
package demo.orders;
`,
      );
      await write(
        cwd,
        inventory,
        `@${name}.ApplicationModule(id = " inventory ")
package demo.inventory;
`,
      );
      const target = (await api.inspect(id)).rev;
      const report = await api.compareSpringModulith(
        id,
        { base, target },
        crypto.randomUUID(),
      );
      expect(report).toMatchObject({
        kind: "compared",
        changes: [
          {
            path: inventory,
            kind: "applicationModule",
            after: { annotation: { id: " inventory " } },
          },
          { path: inventory, kind: "namedInterface", after: null },
        ],
        issues: [],
      });
    });
  },
);
