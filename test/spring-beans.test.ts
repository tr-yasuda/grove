import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { javaSourceSnapshotVersion } from "../src/modules/java/jpaSources.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const root = "orders/src/main/java";
const originPath = `${root}/Consumer.java`;
const candidatePath = `${root}/Store.java`;
const consumer = `import org.springframework.beans.factory.annotation.Autowired;
class Consumer {
    @Autowired Store storage;
}
`;
const store = `import org.springframework.stereotype.Component;
@Component class Store {}
`;

const activeFixtures = new Set<Promise<void>>();
beforeAll(() => {
  // A timed-out request may still be shutting down when the next test starts.
  const trees = mkdtempSync(join(tmpdir(), "grove-spring-bean-trees-"));
  vi.stubEnv("ADE_WORKTREES", trees);
  return async () => {
    await Promise.all(activeFixtures);
    vi.unstubAllEnvs();
    await rm(trees, { recursive: true, force: true });
  };
});

async function withRepository(
  files: Record<string, string>,
  operation: (
    service: Service,
    session: { id: string; cwd: string },
    repository: string,
  ) => Promise<void>,
) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-spring-beans-"));
  const repository = join(scratch, "repo");
  const finished = deferred<void>();
  activeFixtures.add(finished.promise);
  let service: Service | undefined;
  onTestFinished(async () => {
    try {
      await service?.shutdown();
    } finally {
      await finished.promise;
      service?.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  try {
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), content);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "Beans");
    await operation(service, session, repository);
  } finally {
    finished.resolve();
    activeFixtures.delete(finished.promise);
  }
}

const noJdk = !jdkCompilerAvailable();
test.skipIf(noJdk)(
  "保存した注入フィールドから同じ型の Spring コンポーネントの宣言を開く",
  async () => {
    await withRepository(
      { [originPath]: consumer, [candidatePath]: store },
      async (service, { id }) => {
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          choose: async () => undefined,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
        };
        const result = (await dispatchDesktopRequest(
          handlers,
          "springBeanCandidates",
          [
            id,
            originPath,
            crypto.randomUUID(),
            consumer,
            consumer.indexOf("storage"),
          ],
        )) as Awaited<ReturnType<typeof service.api.springBeanCandidates>>;
        expect(result.kind).toBe("matches");
        if (result.kind !== "matches") throw Error("候補がありません。");
        expect(result.candidates).toEqual([
          expect.objectContaining({
            path: candidatePath,
            line: 2,
            column: 1,
            name: "store",
          }),
        ]);
        const { path, line, column, version } = result.candidates[0];
        expect(
          await service.api.readWorktreeLocation({
            session: id,
            path,
            line,
            column,
            version,
            javaSnapshot: result.javaSnapshot,
          }),
        ).toEqual({ content: store });
      },
    );
  },
);

test.skipIf(noJdk)(
  "PreAuthorize の Bean 名からコンポーネントの宣言を開く",
  async () => {
    const source = `import org.springframework.security.access.prepost.PreAuthorize;
class Consumer {
  @PreAuthorize("@store.canRead()")
  void find() {}
}
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: store },
      async (service, { id, cwd }, repository) => {
        const { api } = service;
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("@store") + 2,
        );
        expect(result).toMatchObject({
          kind: "matches",
          reference: "store",
          candidates: [
            expect.objectContaining({
              kind: "component",
              path: candidatePath,
              line: 2,
              column: 1,
              name: "store",
              matchedBy: "name",
            }),
          ],
        });
        if (result.kind !== "matches") throw Error("候補がありません。");
        const { path, line, column, version } = result.candidates[0];
        const target = {
          session: id,
          path,
          line,
          column,
          version,
          javaSnapshot: result.javaSnapshot,
        };
        expect(await api.readWorktreeLocation(target)).toEqual({
          content: store,
        });
        const other = await service.create(repository, "Other orders");
        expect(
          await api.readWorktreeLocation({ ...target, session: other.id }),
        ).toBeUndefined();
        await writeFile(
          join(cwd, originPath),
          source.replace("@store", "@another"),
        );
        expect(await api.readWorktreeLocation(target)).toBeUndefined();
      },
    );
  },
);

const spelConsumer = String.raw`import org.springframework.security.access.prepost.PreAuthorize;
class Consumer {
  @org.springframework.security.access.prepost.PostAuthorize(value = "@'orders.audit'.canRead(returnObject)")
  void readAudit() {}
  @PreAuthorize("hasAuthority('ROLE_''@store') and @store.canRead()")
  void checkRole() {}
  @PreAuthorize("hasAuthority(\"ROLE_\"\"@store\") and @\"orders.audit\".canRead()")
  void checkQuotedRole() {}
  @PreAuthorize("@\r\n_$order19.canRead()")
  void checkOrder() {}
  @PreAuthorize("@missing.canRead()")
  void missing() {}
  static class Local {
    @interface PreAuthorize { String value(); }
    @PreAuthorize("@store.canRead()")
    void read() {}
  }
}
`;
const spelBeans = `import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Component;
@Configuration
class Ports {
  @Bean(name = {"auditPort", "orders.audit"}, autowireCandidate = false)
  String audit() { return ""; }
}
@Component("orders.audit")
class Audit {}
`;

test.skipIf(noJdk)(
  "PostAuthorize の引用名を別名と明示した Bean 名の両方に照合する",
  async () => {
    const portsPath = `${root}/Ports.java`;
    await withRepository(
      {
        [originPath]: spelConsumer,
        [portsPath]: spelBeans,
        "billing/src/main/java/OtherPorts.java": spelBeans,
      },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          spelConsumer,
          spelConsumer.indexOf("orders.audit"),
        );
        expect(result).toMatchObject({
          kind: "matches",
          reference: "orders.audit",
          candidates: [
            expect.objectContaining({
              path: portsPath,
              line: 6,
              column: 3,
              kind: "bean",
              name: "auditPort",
              aliases: ["orders.audit"],
              matchedBy: "alias",
            }),
            expect.objectContaining({
              path: portsPath,
              line: 9,
              column: 1,
              kind: "component",
              name: "orders.audit",
              matchedBy: "name",
            }),
          ],
        });
      },
    );
  },
);

test.skipIf(noJdk).each([
  ["単一引用符の中の @store", "''@store", 3, { kind: "no-injection" }],
  [
    "二重引用符の中の @store",
    String.raw`\"\"@store`,
    5,
    { kind: "no-injection" },
  ],
  [
    "SpEL 内の次の Bean 名",
    "and @store",
    6,
    {
      kind: "matches",
      reference: "store",
      candidates: [
        expect.objectContaining({ name: "store", path: candidatePath }),
      ],
    },
  ],
  [
    "Java でエスケープした二重引用符の Bean 名",
    String.raw`@\"orders.audit\"`,
    4,
    {
      kind: "matches",
      reference: "orders.audit",
      candidates: [
        expect.objectContaining({ name: "auditPort", matchedBy: "alias" }),
        expect.objectContaining({ name: "orders.audit", matchedBy: "name" }),
      ],
    },
  ],
  [
    "探した名前の候補がない場合",
    "@missing",
    4,
    {
      kind: "matches",
      reference: "missing",
      candidates: [],
    },
  ],
  [
    "記号と数字を含む Bean 名の末尾",
    "_$order19",
    8,
    { kind: "matches", reference: "_$order19", candidates: [] },
  ],
  ["独自の同名注釈", "@store.canRead()", 2, { kind: "no-injection" }],
  ["コードのメソッド名", ".canRead(returnObject)", 4, { kind: "no-injection" }],
])("%s のカーソル位置を照合する", async (_label, marker, index, expected) => {
  await withRepository(
    {
      [originPath]: spelConsumer,
      [candidatePath]: store,
      [`${root}/Ports.java`]: spelBeans,
    },
    async ({ api }, { id }) => {
      expect(
        await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          spelConsumer,
          spelConsumer.lastIndexOf(marker) + index,
        ),
      ).toMatchObject(expected);
    },
  );
});

test.skipIf(noJdk).each([
  ["エスケープした @ と Bean 名", String.raw`"\100stor\145.canRead()"`, "145"],
  [
    "Unicode エスケープの後の Bean 名",
    String.raw`"hasAuthority('\u0040admin') and @store.canRead()"`,
    "@store",
  ],
  [
    "テキストブロック",
    `"""
    hasAuthority("ROLE_@store") and
      @store.canRead()
    """`,
    "@store.canRead",
  ],
  [
    "行継続を含むテキストブロック",
    `"""
    @sto\\
    re.canRead()
    """`,
    "re.canRead",
  ],
  [
    "連続する Unicode エスケープと短い8進エスケープの後の Bean 名",
    String.raw`"hasAuthority('\\u0040\47\477x') and \u0040\u0073tore.canRead()"`,
    "0040\\u0073",
  ],
  ["SpEL の空白を挟んだ Bean 名", String.raw`"@ \tstore.canRead()"`, "store"],
])(
  "%s から元のカーソル位置で Bean 名を調べる",
  async (_label, argument, marker) => {
    const source =
      `\ufeffimport org.springframework.security.access.prepost.PreAuthorize;
class Consumer {
  @PreAuthorize(${argument})
  void read() {}
}
`.replaceAll("\n", "\r\n");
    await withRepository(
      { [originPath]: source, [candidatePath]: store },
      async ({ api }, { id }) => {
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            source.indexOf(marker),
          ),
        ).toMatchObject({
          kind: "matches",
          reference: "store",
          candidates: [
            expect.objectContaining({ name: "store", path: candidatePath }),
          ],
        });
      },
    );
  },
);

test.skipIf(noJdk).each([
  ["注釈の定数参照", "Policy.RULE", "RULE"],
  ["文字列以外の引数", "42", "42"],
  ["文字列の開始引用符", '"@store"', '"@'],
  ["文字列の終了引用符", '"@store"', '") void'],
  ["テキストブロックの字下げ", '"""\n    @store\n    """', "    @"],
  ["テキストブロックの改行", '"""\n    @store\n    """', '\n    """'],
  ["テキストブロックの行継続記号", '"""\n    @sto\\\n    re\n    """', "\\"],
  ["存在しない注釈の属性", `invalid = "@store.canRead()"`, "@store"],
  ["連結した文字列", `"@" + "store.canRead()"`, "store.canRead"],
  ["参照名を持たない @", `"@"`, '@"'],
  ["数字で始まる引用なしの参照名", `"@1store"`, "1store"],
  ["演算子の名前に一致する引用なしの参照名", `"@gt"`, "@gt"],
  ["閉じていない SpEL の文字列", `"'@store"`, "@store"],
  ["閉じていない SpEL の引用名", `"@'store"`, "'store"],
  ["空の SpEL の引用名", `"@''"`, "@''"],
])("%s では Bean 名を確定しない", async (_label, argument, marker) => {
  const source = `import org.springframework.security.access.prepost.PreAuthorize;
class Consumer { @PreAuthorize(${argument}) void read() {} }
class Policy { static final String RULE = "@store.canRead()"; }
`;
  const cursor = source.indexOf(marker);
  expect(cursor).toBeGreaterThanOrEqual(0);
  await withRepository(
    { [originPath]: source, [candidatePath]: store },
    async ({ api }, { id }) => {
      expect(
        await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          cursor,
        ),
      ).toEqual({ kind: "no-injection" });
    },
  );
});

test.skipIf(noJdk)(
  "依存ライブラリーの型が未解決でも、同じモジュールで確認できた Bean 名を表示する",
  async () => {
    const source = `import org.springframework.security.access.prepost.PreAuthorize;
class Consumer { @PreAuthorize("@policy.canRead()") void read() {} }
`;
    const declarations = `import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Component;
@Configuration
class Policies {
  @Bean ExternalPolicy policy() { return null; }
  @Bean(name = UNKNOWN) ExternalPolicy invalid() { return null; }
}
@Component("policy")
class LocalPolicy extends ExternalPolicy {}
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: declarations },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("@policy"),
        );
        expect(result).toMatchObject({
          kind: "matches",
          reference: "policy",
          candidates: [
            expect.objectContaining({ kind: "bean", line: 6, name: "policy" }),
            expect.objectContaining({
              kind: "component",
              line: 9,
              name: "policy",
            }),
          ],
        });
      },
    );
  },
);

const qualifiedConsumer = `import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
@Service class Consumer {
    @Autowired Port plain;
    @Autowired @Qualifier("audit") Port qualified;
    Consumer(@Qualifier("history") Port alias) {}
    @Qualifier("history") Port notAnInjection;
}
interface Port {}
`;
const beanConfiguration = `import org.springframework.context.annotation.*;
import org.springframework.beans.factory.annotation.Qualifier;
@Configuration(proxyBeanMethods = false)
@Profile("release")
class Ports {
    @Bean(name = {"auditPort", "history"}) @Qualifier("audit")
    Port makeAudit() { return null; }
    @Bean(value = "audit", defaultCandidate = false)
    Port nameMatch() { return null; }
    @Bean(autowireCandidate = false) @Qualifier("audit")
    Port excluded() { return null; }
    @Bean(name = "history")
    String incompatible() { return null; }
    @Bean @Primary
    Port mainPort() { return null; }
}
class NotAConfiguration {
    @Bean Port ignored() { return null; }
}
`;

test.skipIf(noJdk).each([
  [
    "コンストラクター引数の別名",
    "Port alias",
    [
      expect.objectContaining({
        name: "auditPort",
        aliases: ["history"],
        matchedBy: "alias",
        line: 6,
        primary: false,
        profiles: ["release"],
      }),
    ],
  ],
  [
    "フィールドの明示修飾子と Bean 名",
    "Port qualified",
    [
      expect.objectContaining({ name: "auditPort", matchedBy: "qualifier" }),
      expect.objectContaining({ name: "audit", matchedBy: "name" }),
    ],
  ],
  [
    "修飾子のないフィールドの型",
    "Port plain",
    [
      expect.objectContaining({
        name: "auditPort",
        matchedBy: "type",
        primary: false,
      }),
      expect.objectContaining({
        name: "mainPort",
        matchedBy: "type",
        primary: true,
      }),
    ],
  ],
])(
  "%s を同じモジュールの宣言と照合する",
  async (_label, declaration, expected) => {
    await withRepository(
      {
        [originPath]: qualifiedConsumer,
        [`${root}/Ports.java`]: beanConfiguration,
      },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          qualifiedConsumer,
          qualifiedConsumer.indexOf(declaration),
        );
        expect(result.kind).toBe("matches");
        if (result.kind !== "matches") throw Error("候補がありません。");
        expect(result.candidates).toEqual(expected);
      },
    );
  },
);

test.skipIf(noJdk)("修飾子だけのフィールドは注入点にならない", async () => {
  await withRepository(
    {
      [originPath]: qualifiedConsumer,
      [`${root}/Ports.java`]: beanConfiguration,
    },
    async ({ api }, { id }) => {
      expect(
        await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          qualifiedConsumer,
          qualifiedConsumer.indexOf("notAnInjection"),
        ),
      ).toEqual({ kind: "no-injection" });
    },
  );
});

test.skipIf(noJdk)(
  "型引数を照合し、同名の他モジュールの注釈と型が合わない宣言を除く",
  async () => {
    const source = `package example;
import org.springframework.beans.factory.annotation.Autowired;
class Consumer {
    @Autowired Port<String> port;
}
interface Port<T> {}
`;
    const declarations = `package example;
import org.springframework.stereotype.Component;
@Component class Matching implements Port<String> {}
@Component class WrongType implements Port<Integer> {}
@Component class Unresolved implements Port<Missing> {}
@Component class MissingParent extends Missing implements Port<String> {}
@Component abstract class AbstractMatch implements Port<String> {}
class Local {
    @interface Component { String value() default ""; }
    @Component static class Fake implements Port<String> {}
}
`;
    const peerPath = `${root}/Declarations.java`;
    await withRepository(
      {
        [originPath]: source,
        [peerPath]: declarations,
        "billing/src/main/java/Declarations.java": declarations,
        "orders/src/test/java/Declarations.java": declarations,
        [`${root}/nested/src/test/java/Declarations.java`]: declarations,
        [`${root}/nested/src/main/java/Declarations.java`]: declarations,
      },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("port;"),
        );
        expect(result.kind).toBe("matches");
        if (result.kind !== "matches") throw Error("候補がありません。");
        expect(
          result.candidates.map(({ path, name }) => ({ path, name })),
        ).toEqual([{ path: peerPath, name: "matching" }]);
      },
    );
  },
);

test.skipIf(noJdk).each([
  [
    "別パッケージの Autowired",
    `@interface Autowired {}\nclass Consumer { @Autowired Store storage; }`,
    "no-injection",
  ],
  [
    "複数コンストラクターの未注釈の引数",
    `import org.springframework.stereotype.Service;\n@Service class Consumer { Consumer() {} Consumer(Store storage) {} }`,
    "no-injection",
  ],
  [
    "解決できない注入型",
    `import org.springframework.beans.factory.annotation.Autowired;\nclass Consumer { @Autowired Missing storage; }`,
    "unresolved",
  ],
  [
    "Spring の Value で上書きした値",
    `import org.springframework.beans.factory.annotation.*;\nclass Consumer { @Autowired @Value("other") Store storage; }`,
    "unsupported",
  ],
  [
    "static フィールド",
    `import org.springframework.beans.factory.annotation.Autowired;\nclass Consumer { @Autowired static Store storage; }`,
    "no-injection",
  ],
  [
    "未解決の修飾子定数",
    `import org.springframework.beans.factory.annotation.*;\nclass Consumer { @Autowired @Qualifier(UNKNOWN) Store storage; }`,
    "unresolved",
  ],
])("%s に移動先を出さない", async (_label, source, kind) => {
  await withRepository(
    { [originPath]: source, [candidatePath]: store },
    async ({ api }, { id }) => {
      expect(
        await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("storage"),
        ),
      ).toEqual({ kind });
    },
  );
});

test.skipIf(noJdk)(
  "明示 Autowired のコンストラクターを認識し、先頭 BOM と CRLF があっても宣言位置がずれない",
  async () => {
    const source =
      "\ufeffimport org.springframework.beans.factory.annotation.Autowired;\r\nclass Consumer {\r\n  Consumer() {}\r\n  @Autowired Consumer(Store storage) {}\r\n}\r\n";
    const candidate =
      "\ufeff// 📦\r\nimport org.springframework.stereotype.Component;\r\n\t@Component class Store {}\r\n";
    await withRepository(
      { [originPath]: source, [candidatePath]: candidate },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("storage"),
        );
        if (result.kind !== "matches")
          throw Error(`候補がありません ${result.kind}`);
        expect(result.candidates).toEqual([
          expect.objectContaining({ path: candidatePath, line: 3, column: 2 }),
        ]);
      },
    );
  },
);

function storeLocation(session: string) {
  const version = fileTextVersion(store);
  return {
    session,
    path: candidatePath,
    line: 2,
    column: 1,
    version,
    javaSnapshot: {
      path: originPath,
      directory: root,
      purpose: "springBeans" as const,
      version: javaSourceSnapshotVersion(
        [
          {
            path: originPath,
            fileName: "Consumer.java",
            content: consumer,
            version: fileTextVersion(consumer),
          },
          {
            path: candidatePath,
            fileName: "Store.java",
            content: store,
            version,
          },
        ],
        session,
      ),
    },
  };
}

test("Spring Bean の候補が一致していても別のセッションの版では宣言を開けない", async () => {
  await withRepository(
    { [originPath]: consumer, [candidatePath]: store },
    async (service, { id }, repository) => {
      const location = storeLocation(id);
      const other = await service.create(repository, "Other");
      expect(
        await service.api.readWorktreeLocation({
          ...location,
          session: other.id,
        }),
      ).toBeUndefined();
    },
  );
});

test("Spring Bean の候補を照合した後に Java が増えたら宣言を開けない", async () => {
  await withRepository(
    { [originPath]: consumer, [candidatePath]: store },
    async ({ api }, { id, cwd }) => {
      const location = storeLocation(id);
      expect(await api.readWorktreeLocation(location)).toEqual({
        content: store,
      });
      await writeFile(
        join(cwd, root, "Unrelated.java"),
        "class Unrelated {}\n",
      );
      expect(await api.readWorktreeLocation(location)).toBeUndefined();
    },
  );
});

test("作業先の先行操作が終わらなくても中止済みの検索枠を返して終了できる", async () => {
  await withRepository(
    { [originPath]: consumer, [candidatePath]: store },
    async (service, { id, cwd }, repository) => {
      const other = await service.create(repository, "Other");
      const hold = deferred<void>();
      const lock = withWorktreeLock(cwd, () => hold.promise);
      try {
        const request = crypto.randomUUID();
        const search = (session: string, request: string, source = consumer) =>
          service.api.springBeanCandidates(
            session,
            originPath,
            request,
            source,
            source.indexOf("storage"),
          );
        const pending = search(id, request);
        service.api.cancelSpringBeanCandidates(other.id, request);
        expect(await search(id, crypto.randomUUID())).toEqual({ kind: "busy" });
        expect(
          await search(other.id, crypto.randomUUID(), consumer + " "),
        ).toEqual({ kind: "sourceChanged" });
        service.api.cancelSpringBeanCandidates(id, request);
        expect(await pending).toEqual({ kind: "cancelled" });
        const next = search(id, crypto.randomUUID());
        await service.shutdown();
        expect(await next).toEqual({ kind: "cancelled" });
        expect(await search(id, crypto.randomUUID())).toEqual({
          kind: "cancelled",
        });
      } finally {
        hold.resolve();
        await lock;
      }
    },
  );
});

test("保存版と作業範囲を照合できないときは検索を始めない", async () => {
  await withRepository(
    { [originPath]: consumer, [candidatePath]: store },
    async ({ api }, { id, cwd }) => {
      const search = (path: string, source = consumer, offset = 0) =>
        api.springBeanCandidates(id, path, crypto.randomUUID(), source, offset);
      expect(await search("Consumer.java")).toEqual({ kind: "outsideRoot" });
      expect(await search("no-module/src/main/java/Consumer.java")).toEqual({
        kind: "projectMissingDirectory",
      });
      expect(await search(originPath, consumer + " ")).toEqual({
        kind: "sourceChanged",
      });
      expect(await search(originPath, "📦".repeat(131_073))).toEqual({
        kind: "tooLarge",
      });
      expect(await search(originPath, consumer, consumer.length + 1)).toEqual({
        kind: "no-injection",
      });
      await writeFile(join(cwd, candidatePath), " ".repeat(512 * 1024 + 1));
      expect(await search(originPath)).toEqual({ kind: "incomplete" });
    },
  );
});

test.skipIf(noJdk)(
  "プリミティブ型は対応するラッパーだけに一致し、数値の拡大変換を候補にしない",
  async () => {
    const client = `import org.springframework.beans.factory.annotation.Autowired;
class Consumer { @Autowired long number; }
`;
    const config = `import org.springframework.context.annotation.*;
@Configuration(proxyBeanMethods = false) class Ports {
  @Bean int asInt() { return 42; }
  @Bean Long asLong() { return 17L; }
}
`;
    await withRepository(
      { [originPath]: client, [`${root}/Ports.java`]: config },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          client,
          client.indexOf("number"),
        );
        if (result.kind !== "matches")
          throw Error(`候補がありません ${result.kind}`);
        expect(result.candidates.map(({ name }) => name)).toEqual(["asLong"]);
      },
    );
  },
);

const containerConsumer = `import java.util.*;
import org.springframework.beans.factory.annotation.*;
class Consumer {
  @Autowired @Qualifier("cold") Port qualified;
  @Autowired Optional<Port> optional;
  @Autowired List<Port> collection;
  @Autowired Port[] array;
}
interface Port {}
`;
const containerBeans = `import java.util.*;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.*;
@Qualifier("cold")
class Cold implements Port {}
@Configuration(proxyBeanMethods = false) class Ports {
  @Bean Cold coldFactory() { return new Cold(); }
  @Bean @Qualifier("warm") Cold otherFactory() { return new Cold(); }
  @Bean Optional<Port> optionalFactory() { return Optional.empty(); }
  @Bean List<Port> collectionFactory() { return List.of(); }
  @Bean Port[] arrayFactory() { return new Port[0]; }
}
`;

test.skipIf(noJdk).each([
  [
    "ファクトリーメソッドに修飾子がなければ宣言された戻り値の型の修飾子を照合する",
    "Port qualified",
    {
      kind: "matches",
      candidates: [
        expect.objectContaining({
          name: "coldFactory",
          matchedBy: "qualifier",
        }),
      ],
    },
  ],
  [
    "Optional の型引数を照合し Optional を戻す Bean は候補として表示しない",
    "Optional<Port> optional",
    {
      kind: "matches",
      candidates: [
        expect.objectContaining({ name: "coldFactory" }),
        expect.objectContaining({ name: "otherFactory" }),
      ],
    },
  ],
  [
    "コレクション注入では単一の Bean の宣言を表示しない",
    "List<Port> collection",
    { kind: "unsupported" },
  ],
  [
    "配列注入では単一の Bean の宣言を表示しない",
    "Port[] array",
    { kind: "unsupported" },
  ],
])("%s", async (_test, site, expected) => {
  await withRepository(
    { [originPath]: containerConsumer, [`${root}/Ports.java`]: containerBeans },
    async ({ api }, { id }) => {
      const result = await api.springBeanCandidates(
        id,
        originPath,
        crypto.randomUUID(),
        containerConsumer,
        containerConsumer.indexOf(site),
      );
      expect(result).toMatchObject(expected);
      expect(result.kind === "matches" ? result.candidates.length : 0).toBe(
        "candidates" in expected ? expected.candidates.length : 0,
      );
    },
  );
});

test.skipIf(noJdk)(
  "未解決の親の型引数を候補から外し、型変数を持つ健全な親からの継承は照合する",
  async () => {
    const source = `import org.springframework.beans.factory.annotation.Autowired;
class Consumer { @Autowired Port<?> storage; }
interface Port<T> {}
`;
    const candidates = `import org.springframework.stereotype.Component;
class Unresolved implements Port<Missing> {}
@Component class Derived extends Unresolved {}
class Generic<T> implements Port<T> {}
@Component class Working extends Generic<String> {}
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: candidates },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("storage"),
        );
        if (result.kind !== "matches")
          throw Error(`候補がありません ${result.kind}`);
        expect(result.candidates.map(({ name }) => name)).toEqual(["working"]);
      },
    );
  },
);

const lazyInjection = `import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Component;
@Component class Consumer {
  @Autowired @Lazy Port deferred;
  Consumer(Port constructorPort, @Lazy Other other) {}
}
interface Port {}
class Other {}
`;

test.skipIf(noJdk).each([
  ["遅延プロキシを注入するフィールド", "deferred"],
  ["別の引数に Lazy があるコンストラクター", "constructorPort"],
])("%s は型が合う Spring の宣言候補を表示する", async (_label, site) => {
  await withRepository(
    {
      [originPath]: lazyInjection,
      [candidatePath]: `import org.springframework.stereotype.Component;
@Component class Store implements Port {}
`,
    },
    async ({ api }, { id }) => {
      const result = await api.springBeanCandidates(
        id,
        originPath,
        crypto.randomUUID(),
        lazyInjection,
        lazyInjection.indexOf(site),
      );
      if (result.kind !== "matches")
        throw Error(`候補がありません ${result.kind}`);
      expect(result.candidates.map(({ name }) => name)).toEqual(["store"]);
    },
  );
});

test.skipIf(noJdk)(
  "トランザクション属性を指定したコンポーネントと Bean メソッドを照合する",
  async () => {
    const source = `import org.springframework.beans.factory.annotation.Autowired;
class Consumer { @Autowired Port storage; }
interface Port {}
`;
    const declarations = `import org.springframework.context.annotation.*;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.*;
@Component @Transactional(
  propagation = Propagation.REQUIRES_NEW,
  isolation = Isolation.READ_COMMITTED,
  rollbackFor = IllegalStateException.class)
class Store implements Port {}
@Configuration(proxyBeanMethods = false)
class Factories {
  @Transactional(readOnly = true) @Bean Port archive() { return null; }
  @Transactional(timeout = UNKNOWN) @Bean Port malformed() { return null; }
}
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: declarations },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("storage"),
        );
        if (result.kind !== "matches")
          throw Error(`候補がありません ${result.kind}`);
        expect(result.candidates.map(({ name }) => name)).toEqual([
          "store",
          "archive",
        ]);
      },
    );
  },
);

test.skipIf(noJdk)(
  "型変数が注入型に影響しないコンポーネントだけを候補に含める",
  async () => {
    const source = `import org.springframework.beans.factory.annotation.Autowired;
class Consumer { @Autowired Port storage; }
interface Port {}
`;
    const declarations = `import org.springframework.stereotype.Component;
@Component class Store<T> implements Port {}
@Component class Broken<T extends Missing> implements Port {}
@Component class Unrelated<T> {}
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: declarations },
      async ({ api }, { id }) => {
        const result = await api.springBeanCandidates(
          id,
          originPath,
          crypto.randomUUID(),
          source,
          source.indexOf("storage"),
        );
        if (result.kind !== "matches")
          throw Error(`候補がありません ${result.kind}`);
        expect(result.candidates.map(({ name }) => name)).toEqual(["store"]);
      },
    );
  },
);

test.skipIf(noJdk).each([
  [
    "別の明示インポート",
    "import org.springframework.security.access.prepost.*; import other.PreAuthorize;",
    "",
  ],
  [
    "外部の親クラス",
    "import org.springframework.security.access.prepost.PreAuthorize;",
    "extends other.Base",
  ],
  [
    "間接的に継承した外部型",
    "import org.springframework.security.access.prepost.PreAuthorize; interface Local extends other.External {}",
    "implements Local",
  ],
])(
  "%s から同名の注釈を参照し得る場合は Spring の式に移動しない",
  async (_label, imports, parents) => {
    const source = `${imports}
class Consumer ${parents} { @PreAuthorize("@store.canRead()") void read() {} }
`;
    await withRepository(
      { [originPath]: source, [candidatePath]: store },
      async ({ api }, { id }) => {
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            source.indexOf("@store"),
          ),
        ).toEqual({ kind: "unresolved" });
      },
    );
  },
);

test.skipIf(noJdk)(
  "完全修飾した注釈を識別し、別の Component の候補を除く",
  async () => {
    const source = `class Consumer {
  @org.springframework.security.access.prepost.PreAuthorize("@store.canRead()") void read() {}
}`;
    const other = `import org.springframework.stereotype.*;
import other.Component;
@Component("store") class Unrelated {}`;
    await withRepository(
      {
        [originPath]: source,
        [candidatePath]: store,
        [`${root}/Unrelated.java`]: other,
      },
      async ({ api }, { id }) => {
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            source.indexOf("@store"),
          ),
        ).toMatchObject({
          kind: "matches",
          reference: "store",
          candidates: [expect.objectContaining({ path: candidatePath })],
        });
      },
    );
  },
);

test.skipIf(noJdk)(
  "標準ライブラリーの一括インポートと同名の static フィールドがあっても Bean の条件を保つ",
  async () => {
    const source = `import java.util.*;
import org.springframework.security.access.prepost.*;
import static other.Constants.PreAuthorize;
class Consumer { @PreAuthorize("@store.canRead()") void read() {} }`;
    const declarations = `import java.util.*;
import org.springframework.stereotype.*;
import org.springframework.context.annotation.*;
@Profile("restricted") @Component class Store {}`;
    await withRepository(
      {
        [originPath]: source,
        [candidatePath]: declarations,
        [`${root}/other/Constants.java`]:
          "package other; public class Constants { public static final int PreAuthorize = 1; }",
      },
      async ({ api }, { id }) => {
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            source.indexOf("@store"),
          ),
        ).toMatchObject({
          kind: "matches",
          reference: "store",
          candidates: [
            expect.objectContaining({
              path: candidatePath,
              profiles: ["restricted"],
            }),
          ],
        });
      },
    );
  },
);

test.skipIf(noJdk).each([
  [
    "親型のあるメソッド名",
    "class Consumer extends other.Base",
    "canRead",
    "no-injection",
  ],
  [
    "完全修飾名の先頭を隠し得る外部型",
    "import other.*; class Consumer",
    "@store",
    "unresolved",
  ],
  [
    "完全修飾名の先頭を隠し得る親型",
    "class Consumer extends other.Base",
    "@store",
    "unresolved",
  ],
])(
  "%s では Bean 参照と注釈の識別を区別する",
  async (_label, header, marker, kind) => {
    const source = `${header} {
  @org.springframework.security.access.prepost.PreAuthorize("@store.canRead()") void read() {}
}`;
    await withRepository(
      { [originPath]: source, [candidatePath]: store },
      async ({ api }, { id }) => {
        const cursor = source.indexOf(marker);
        expect(cursor).toBeGreaterThanOrEqual(0);
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            cursor,
          ),
        ).toEqual({ kind });
      },
    );
  },
);

test.skipIf(noJdk)(
  "別名やプロファイルを確定できない宣言を無条件の既定名で表示しない",
  async () => {
    const source = `import org.springframework.security.access.prepost.PreAuthorize;
class Consumer { @PreAuthorize("@store.canRead()") void read() {} }`;
    const declarations = `import org.springframework.stereotype.Component;
import org.springframework.stereotype.*;
import org.springframework.context.annotation.*;
import other.*;
@Component @Service("api") class Store {}
@Component("store") @Profile("staging") class PreviewStore {}
@Component("store") class KnownStore {}`;
    await withRepository(
      { [originPath]: source, [candidatePath]: declarations },
      async ({ api }, { id }) => {
        expect(
          await api.springBeanCandidates(
            id,
            originPath,
            crypto.randomUUID(),
            source,
            source.indexOf("@store"),
          ),
        ).toMatchObject({
          kind: "matches",
          reference: "store",
          candidates: [
            expect.objectContaining({ path: candidatePath, line: 7 }),
          ],
        });
      },
    );
  },
);
