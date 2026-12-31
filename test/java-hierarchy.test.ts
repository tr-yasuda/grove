import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import * as javaSources from "../src/modules/java/jpaSources.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import * as gitFiles from "../src/modules/git/files.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const root = "orders/src/main/java";
const paymentPath = `${root}/example/Payment.java`;
const payment = "package example; public interface Payment {}\n";
const cardPath = `${root}/example/Card.java`;

async function withRepository(
  files: Record<string, string>,
  operation: (
    service: Service,
    session: { id: string; cwd: string },
    repository: string,
  ) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-java-hierarchy-"));
  const repository = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), content);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "Java hierarchy");
    await operation(service, session, repository);
  } finally {
    await service.shutdown();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}

const noJdk = !jdkCompilerAvailable();
test.skipIf(noJdk)(
  "同じパッケージに同名型があっても解決できない import の型に結び付けない",
  async () => {
    const card =
      "package example; import external.Payment; public class Card implements Payment {}\n";
    await withRepository(
      { [paymentPath]: payment, [cardPath]: card },
      async ({ api }, { id }) => {
        const result = await api.javaHierarchy(
          id,
          cardPath,
          crypto.randomUUID(),
          card,
          card.indexOf("Card"),
        );
        expect(result.kind).toBe("hierarchy");
        if (result.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        expect(result.declarations[result.center].name).toBe("example.Card");
        expect(result.partial).toBe(true);
        expect(result.edges).toEqual([
          {
            kind: "unresolved",
            child: result.center,
            relation: "implements",
            name: "Payment",
          },
        ]);
      },
    );
  },
);

test.skipIf(noJdk)(
  "別モジュールとテストソースの変更を除き、同じパッケージの追加で宣言への移動を止める",
  async () => {
    const card = "package example; public class Card implements Payment {}\n";
    await withRepository(
      { [paymentPath]: payment, [cardPath]: card },
      async ({ api }, { id, cwd }) => {
        const search = () =>
          api.javaHierarchy(
            id,
            cardPath,
            crypto.randomUUID(),
            card,
            card.indexOf("Card"),
          );
        const result = await search();
        if (result.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        const target = result.declarations.find(
          ({ name }) => name === "example.Payment",
        );
        expect(target).toMatchObject({
          path: paymentPath,
          line: 1,
          column: 18,
        });
        if (!target) throw Error("Payment の宣言がありません。");
        const { path, line, column, version } = target;
        const open = () =>
          api.readWorktreeLocation({
            session: id,
            path,
            line,
            column,
            version,
            javaSnapshot: result.javaSnapshot,
          });
        for (const otherRoot of [
          "other/src/main/java",
          "orders/src/test/java",
        ]) {
          await mkdir(join(cwd, otherRoot), { recursive: true });
          await writeFile(join(cwd, otherRoot, "Payment.java"), payment);
        }
        expect(await open()).toEqual({ content: payment });

        await writeFile(
          join(cwd, root, "example/package-info.java"),
          "package example; interface Payment {}\n",
        );
        expect(await open()).toBeUndefined();
      },
    );
  },
);

test("別セッションの取消を無視し、読み取り待ちを取り消したら同じ作業先の枠を解放する", async () => {
  await withRepository(
    { [paymentPath]: payment },
    async (service, { id, cwd }, repository) => {
      const other = await service.create(repository, "Other");
      const hold = deferred<void>();
      const lock = withWorktreeLock(cwd, () => hold.promise);
      const request = crypto.randomUUID();
      const search = (session: string, requestId: string, text = payment) =>
        service.api.javaHierarchy(session, paymentPath, requestId, text, 18);
      const pending = search(id, request);
      try {
        const outcome = vi.fn();
        void pending.then(outcome);
        service.api.cancelJavaHierarchy(other.id, request);
        await nextTurn();
        expect(outcome).not.toHaveBeenCalled();
        expect(await search(id, crypto.randomUUID())).toEqual({ kind: "busy" });
        expect(
          await search(other.id, crypto.randomUUID(), payment + " "),
        ).toEqual({ kind: "sourceChanged" });

        service.api.cancelJavaHierarchy(id, request);
        await nextTurn();
        expect(outcome).toHaveBeenCalledWith({ kind: "cancelled" });
        const next = search(id, crypto.randomUUID());
        await service.shutdown();
        expect(await next).toEqual({ kind: "cancelled" });
        expect(await search(id, crypto.randomUUID())).toEqual({
          kind: "cancelled",
        });
      } finally {
        hold.resolve();
        await lock;
        await pending;
      }
    },
  );
});

test.skipIf(noJdk)(
  "明示 import、ジェネリックなインターフェース継承、メンバー型と JDK 型を区別する",
  async () => {
    const adaptersPath = `${root}/devices/Adapters.java`;
    const devicePaymentPath = `${root}/devices/Payment.java`;
    const visit =
      "\ufeffpackage devices;\r\nimport example.Payment;\r\n\r\npublic class Adapters {\r\n\tpublic interface Terminal extends Payment<String>, java.io.Serializable {}\r\n\tpublic record Reader() implements Terminal {}\r\n}\r\n";
    await withRepository(
      {
        [adaptersPath]: visit,
        [paymentPath]: "package example; public interface Payment<T> {}\n",
        [devicePaymentPath]: "package devices; public interface Payment {}\n",
      },
      async ({ api }, { id }) => {
        const result = await api.javaHierarchy(
          id,
          adaptersPath,
          crypto.randomUUID(),
          visit,
          visit.indexOf("interface Terminal"),
        );
        if (result.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        const active = result.declarations[result.center];
        expect(active).toMatchObject({
          path: adaptersPath,
          line: 5,
          column: 2,
          name: "devices.Adapters.Terminal",
          type: "INTERFACE",
        });
        const exposedRelations = result.edges.map((edge) => [
          result.declarations[edge.child].name,
          edge.relation,
          edge.kind,
          edge.kind === "link"
            ? result.declarations[edge.parent].name
            : edge.name,
        ]);
        expect(exposedRelations).toEqual([
          ["devices.Adapters.Terminal", "extends", "link", "example.Payment"],
          [
            "devices.Adapters.Terminal",
            "extends",
            "external",
            "java.io.Serializable",
          ],
          [
            "devices.Adapters.Reader",
            "implements",
            "link",
            "devices.Adapters.Terminal",
          ],
        ]);
        expect(result.partial).toBe(false);
      },
    );
  },
);

test.skipIf(noJdk)(
  "親の import が解決できない経由型から別のファイルのメンバー型を誤って開かない",
  async () => {
    const card =
      "package example; public class Card extends Bridge.Payment {}\n";
    const bridge =
      "package example; import external.Base; public class Bridge extends Base {}\n";
    const base =
      "package example; public class Base { public static class Payment {} }\n";
    await withRepository(
      {
        [cardPath]: card,
        [`${root}/example/Bridge.java`]: bridge,
        [`${root}/example/Base.java`]: base,
        [`${root}/example/Direct.java`]:
          "package example; class Direct extends Base.Payment {}\n",
      },
      async ({ api }, { id }) => {
        const graph = await api.javaHierarchy(
          id,
          cardPath,
          crypto.randomUUID(),
          card,
          card.indexOf("Card"),
        );
        if (graph.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        expect(
          graph.edges.filter(({ child }) => child === graph.center),
        ).toEqual([
          {
            kind: "unresolved",
            child: graph.center,
            relation: "extends",
            name: "Bridge.Payment",
          },
        ]);
        expect(
          graph.edges.find(
            (edge) => graph.declarations[edge.child].name === "example.Direct",
          ),
        ).toMatchObject({
          kind: "link",
          relation: "extends",
          parent: graph.declarations.findIndex(
            ({ name }) => name === "example.Base.Payment",
          ),
        });
      },
    );
  },
);

test("保存内容と範囲の照合で解析できない場合は場所を返さない", async () => {
  await withRepository(
    { [paymentPath]: payment },
    async ({ api }, { id, cwd }) => {
      const search = (path: string, source: string) =>
        api.javaHierarchy(id, path, crypto.randomUUID(), source, 0);
      expect(await search("Payment.java", payment)).toEqual({
        kind: "outsideRoot",
      });
      expect(
        await search("missing/src/main/java/Payment.java", payment),
      ).toEqual({ kind: "projectMissingDirectory" });
      expect(await search(paymentPath, payment + " ")).toEqual({
        kind: "sourceChanged",
      });
      expect(await search(paymentPath, "🍀".repeat(131_073))).toEqual({
        kind: "tooLarge",
      });
      await writeFile(join(cwd, cardPath), " ".repeat(512 * 1024 + 1));
      expect(await search(paymentPath, payment)).toEqual({
        kind: "incomplete",
      });
    },
  );
});

test.skipIf(noJdk)(
  "カーソルが型宣言の外にあるときは宣言位置を返さない",
  async () => {
    await withRepository(
      { [paymentPath]: payment },
      async ({ api }, { id }) => {
        expect(
          await api.javaHierarchy(
            id,
            paymentPath,
            crypto.randomUUID(),
            payment,
            0,
          ),
        ).toEqual({ kind: "no-type" });
      },
    );
  },
);

test.skipIf(noJdk)(
  "同じモジュールの Java に構文エラーがあるときは宣言位置を返さない",
  async () => {
    await withRepository(
      { [paymentPath]: payment, [cardPath]: "package example; class Card {\n" },
      async ({ api }, { id }) => {
        expect(
          await api.javaHierarchy(
            id,
            paymentPath,
            crypto.randomUUID(),
            payment,
            payment.indexOf("Payment"),
          ),
        ).toEqual({ kind: "syntax" });
      },
    );
  },
);

test.skipIf(noJdk)(
  "未解決の親を継承した外側の型から見えるはずの型を同名型に結び付けない",
  async () => {
    const outerPath = `${root}/example/Outer.java`;
    const outer = "package example; class Outer extends external.Base {}\n";
    const card =
      "package example; class Card extends Outer { class Inner extends Payment {} }\n";
    await withRepository(
      {
        [paymentPath]: "package example; public class Payment {}\n",
        [outerPath]: outer,
        [cardPath]: card,
        [`${root}/example/Safe.java`]:
          "package example; class Safe { class Inner extends Payment {} }\n",
      },
      async ({ api }, { id }) => {
        const graph = await api.javaHierarchy(
          id,
          cardPath,
          crypto.randomUUID(),
          card,
          card.indexOf("Inner"),
        );
        if (graph.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        expect(graph.declarations[graph.center].name).toBe(
          "example.Card.Inner",
        );
        expect(
          graph.edges.filter(({ child }) => child === graph.center),
        ).toEqual([
          {
            kind: "unresolved",
            child: graph.center,
            relation: "extends",
            name: "Payment",
          },
        ]);
        const safe = graph.declarations.findIndex(
          ({ name }) => name === "example.Safe.Inner",
        );
        const target = graph.declarations.findIndex(
          ({ name }) => name === "example.Payment",
        );
        expect(graph.edges).toContainEqual({
          kind: "link",
          child: safe,
          relation: "extends",
          parent: target,
        });
      },
    );
  },
);

test.skipIf(noJdk)(
  "オンデマンド import も同じ src/main/java と JDK の範囲で解決する",
  async () => {
    const card =
      "package example; import internal.*; class Card extends Payment {} class Gift extends internal.Payment {}\n";
    await withRepository(
      {
        [cardPath]: card,
        [`${root}/internal/Payment.java`]:
          "package internal; public class Payment {}\n",
        [`${root}/example/Delivery.java`]:
          "package example; import internal.Payment; class Delivery extends Payment {}\n",
      },
      async ({ api }, { id }) => {
        const graph = await api.javaHierarchy(
          id,
          cardPath,
          crypto.randomUUID(),
          card,
          card.indexOf("Card"),
        );
        if (graph.kind !== "hierarchy")
          throw Error("型階層を解析できませんでした。");
        expect(graph.partial).toBe(false);
        const target = graph.declarations.findIndex(
          ({ name }) => name === "internal.Payment",
        );
        for (const name of [
          "example.Card",
          "example.Gift",
          "example.Delivery",
        ]) {
          const child = graph.declarations.findIndex(
            (declaration) => declaration.name === name,
          );
          expect(graph.edges).toContainEqual({
            kind: "link",
            child,
            relation: "extends",
            parent: target,
          });
        }
      },
    );
  },
);

test.skipIf(noJdk).each([
  [
    "同じ外側の型での重複宣言",
    "package example; public class Outer { static class Payment {} static class Payment {} }\n",
    "package example; class Card extends Outer.Payment {}\n",
  ],
  [
    "パッケージ名との完全修飾名の衝突",
    "package example; public class Outer { static class Payment {} }\n",
    "package example.Outer; class Payment {}\n",
  ],
])("%s があれば曖昧な型の宣言行を返さない", async (_label, outer, card) => {
  await withRepository(
    {
      [`${root}/example/Outer.java`]: outer,
      [cardPath]: card,
    },
    async ({ api }, { id }) => {
      expect(
        await api.javaHierarchy(
          id,
          cardPath,
          crypto.randomUUID(),
          card,
          card.indexOf("class"),
        ),
      ).toEqual({ kind: "unverified" });
    },
  );
});

function paymentLocation(session: string) {
  const version = fileTextVersion(payment);
  return {
    session,
    path: paymentPath,
    line: 1,
    column: 18,
    version,
    javaSnapshot: {
      path: paymentPath,
      directory: root,
      purpose: "hierarchy" as const,
      version: javaSources.javaSourceSnapshotVersion(
        [
          {
            path: paymentPath,
            fileName: "Payment.java",
            content: payment,
            version,
          },
        ],
        session,
      ),
    },
  };
}

test("宣言の照合中にセッションをアーカイブすると一致した版も開かない", async () => {
  await withRepository({ [paymentPath]: payment }, async ({ api }, { id }) => {
    const location = paymentLocation(id);
    const reached = deferred<boolean>();
    const proceed = deferred<void>();
    const verify = javaSources.verifyJavaSourceSnapshot;
    const spy = vi
      .spyOn(javaSources, "verifyJavaSourceSnapshot")
      .mockImplementation(async (...args) => {
        const matches = await verify(...args);
        reached.resolve(matches);
        await proceed.promise;
        return matches;
      });
    const opening = api.readWorktreeLocation(location);
    try {
      expect(await reached.promise).toBe(true);
      api.archive(id, true);
      proceed.resolve();
      expect(await opening).toBeUndefined();
      expect(await api.readWorktreeLocation(location)).toBeUndefined();
      expect(
        await api.javaHierarchy(
          id,
          paymentPath,
          crypto.randomUUID(),
          payment,
          18,
        ),
      ).toEqual({ kind: "cancelled" });
    } finally {
      proceed.resolve();
      spy.mockRestore();
      await opening;
    }
  });
});

test("移動前に最終ソースを開く間に同名型が増えたら古い一覧で宣言を開かない", async () => {
  await withRepository(
    { [paymentPath]: payment, [cardPath]: "package example; class Card {}\n" },
    async ({ api }, { id, cwd }) => {
      execFileSync("git", ["update-index", "--skip-worktree", "--", cardPath], {
        cwd,
      });
      await rm(join(cwd, cardPath));
      const location = paymentLocation(id);
      expect(await api.readWorktreeLocation(location)).toEqual({
        content: payment,
      });
      const conflictPath = join(cwd, root, "example/Conflict.java");
      const checked = gitFiles.checked;
      const spy = vi
        .spyOn(gitFiles, "checked")
        .mockImplementation(async (...args) => {
          const entry = await checked(...args);
          if (args[1] === paymentPath)
            await writeFile(
              conflictPath,
              "package example; interface Payment {}\n",
            );
          return entry;
        });
      try {
        expect(await api.readWorktreeLocation(location)).toBeUndefined();
        expect(spy).toHaveBeenCalledWith(cwd, paymentPath);
      } finally {
        spy.mockRestore();
      }
    },
  );
});

test.skipIf(noJdk)(
  "継承した実装の宣言を開き、後から同じモジュールの継承関係が変われば移動を止める",
  async () => {
    const contract =
      "package example; public interface Payment<T> { void pay(T amount); }\n";
    const basePath = root + "/example/Base.java";
    const base =
      "package example;\npublic class Base {\n public void pay(Integer amount) {}\n}\n";
    await withRepository(
      {
        [paymentPath]: contract,
        [basePath]: base,
        [cardPath]:
          "package example; public class Card extends Base implements Payment<Integer> {}\n",
      },
      async ({ api }, { id, cwd }) => {
        const search = (source: string) =>
          api.javaMethodHierarchy(
            id,
            paymentPath,
            crypto.randomUUID(),
            source,
            source.indexOf("pay("),
          );
        expect(await search(contract + " ")).toEqual({ kind: "sourceChanged" });
        const result = await search(contract);
        if (result.kind !== "methods") throw Error(result.kind);
        expect(result.descendants).toMatchObject([
          {
            status: "inherited",
            type: { name: "example.Card", path: cardPath },
            methods: [{ name: "example.Base", path: basePath, line: 3 }],
          },
        ]);
        const { path, line, column, version } =
          result.descendants[0].methods[0];
        const open = () =>
          api.readWorktreeLocation({
            session: id,
            path,
            line,
            column,
            version,
            javaSnapshot: result.javaSnapshot,
          });
        expect(await open()).toEqual({ content: base });
        await writeFile(
          join(cwd, cardPath),
          "package example; public class Card {}\n",
        );
        expect(await open()).toBeUndefined();
      },
    );
  },
);

test("メソッド解析の待機中は同じセッションの型階層を重ねず、取り消すと次の解析を受け付ける", async () => {
  await withRepository(
    { [paymentPath]: payment },
    async ({ api }, { id, cwd }) => {
      const hold = deferred<void>();
      const lock = withWorktreeLock(cwd, () => hold.promise);
      const request = crypto.randomUUID();
      const pending = api.javaMethodHierarchy(
        id,
        paymentPath,
        request,
        payment,
        18,
      );
      try {
        const types = () =>
          api.javaHierarchy(
            id,
            paymentPath,
            crypto.randomUUID(),
            payment + " ",
            18,
          );
        expect(await types()).toEqual({ kind: "busy" });
        api.cancelJavaMethodHierarchy(id, request);
        expect(await pending).toEqual({ kind: "cancelled" });
        hold.resolve();
        expect(await types()).toEqual({ kind: "sourceChanged" });
      } finally {
        hold.resolve();
        await lock;
        await pending;
      }
    },
  );
});
