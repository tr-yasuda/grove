import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, test, expect, onTestFinished, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const javaRoot = "orders/src/main/java/example";
const originPath = `${javaRoot}/Audit.java`;
const aspect = `package example;
import org.aspectj.lang.annotation.Before;
import org.aspectj.lang.annotation.Pointcut;

class Audit {
    @Pointcut("execution(* example.Order.save())")
    private void /* local */ local() {}

    @Before("local()")
    void audit() {}
}
`;

const activeFixtures = new Set<Promise<void>>();

beforeAll(() => {
  // A timed-out test must not restore ADE_WORKTREES during another session's creation.
  const trees = mkdtempSync(join(tmpdir(), "grove-pointcut-trees-"));
  vi.stubEnv("ADE_WORKTREES", trees);
  return async () => {
    await Promise.all(activeFixtures);
    vi.unstubAllEnvs();
    await rm(trees, { recursive: true, force: true });
  };
});

async function withRepository(
  sources: Record<string, string>,
  run: (
    service: Service,
    session: Awaited<ReturnType<Service["create"]>>,
  ) => Promise<void>,
) {
  const scratch = mkdtempSync(join(tmpdir(), "grove-spring-pointcuts-"));
  const repository = join(scratch, "repo");
  let service: Service | undefined;
  const finished = deferred<void>();
  activeFixtures.add(finished.promise);
  onTestFinished(async () => {
    try {
      await service?.shutdown();
    } finally {
      // Service.create can still be resolving the checkout root after a timeout.
      await finished.promise;
      service?.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  try {
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    for (const [path, source] of Object.entries(sources)) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), source);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    await run(service, await service.create(repository, "Pointcuts"));
  } finally {
    finished.resolve();
    activeFixtures.delete(finished.promise);
  }
}

test.skipIf(!jdkCompilerAvailable())(
  "保存済みのアドバイスから同じ型のポイントカット宣言を開く",
  () =>
    withRepository({ [originPath]: aspect }, async (service, session) => {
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
      const found = (await dispatchDesktopRequest(
        handlers,
        "springPointcutDeclaration",
        [
          session.id,
          originPath,
          crypto.randomUUID(),
          aspect,
          aspect.indexOf('local()"') + 2,
        ],
      )) as Awaited<ReturnType<typeof service.api.springPointcutDeclaration>>;
      expect(found).toMatchObject({
        kind: "found",
        location: {
          path: originPath,
          line: 7,
          column: 30,
          javaSnapshot: { path: originPath, purpose: "springPointcuts" },
        },
        name: "local",
      });
      if (found.kind !== "found") throw Error("宣言がありません。");
      expect(
        await dispatchDesktopRequest(handlers, "readWorktreeLocation", [
          { ...found.location, session: session.id },
        ]),
      ).toEqual({ content: aspect });
    }),
);

const sharedPath = `${javaRoot}/shared/CommonPointcuts.java`;
const shared = `package example.shared;
import org.aspectj.lang.annotation.Pointcut;
public class CommonPointcuts {
    @Pointcut("within(example.orders..*)")
    public void excluded() {}

    @Pointcut("within(example.privateapi..*)")
    private void internalOnly() {}
}
`;
const combined = aspect
  .replace(
    "import org.aspectj.lang.annotation.Before;",
    "import org.aspectj.lang.annotation.Around;\nimport example.shared.CommonPointcuts;",
  )
  .replace(
    '@Before("local()")',
    '@Around(value = "local() && !(example.shared.CommonPointcuts.excluded() || example.shared.CommonPointcuts.internalOnly() || CommonPointcuts.excluded())", argNames = "context")',
  );

test.skipIf(!jdkCompilerAvailable()).each([
  [
    "example.shared.CommonPointcuts.excluded()",
    0,
    expect.objectContaining({
      kind: "found",
      location: expect.objectContaining({
        path: sharedPath,
        line: 5,
        column: 17,
      }),
    }),
  ],
  ["internalOnly()", 0, { kind: "unresolved" }],
  ["|| CommonPointcuts.excluded()", 3, { kind: "unresolved" }],
] as const)(
  "完全修飾した共有宣言を開き、非公開のメソッドと単純な型名は拒否する（%s）",
  (reference, offset, expected) =>
    withRepository(
      { [originPath]: combined, [sharedPath]: shared },
      async (service, { id }) => {
        const result = await service.api.springPointcutDeclaration(
          id,
          originPath,
          crypto.randomUUID(),
          combined,
          combined.indexOf(reference) + offset,
        );
        expect(result).toEqual(expected);
      },
    ),
);

test.skipIf(!jdkCompilerAvailable())(
  "オーバーロードしたポイントカットから引数なしの宣言を選び出さない",
  () => {
    const overloaded = aspect.replace(
      '    @Before("local()")',
      '    @Pointcut("execution(* example.Order.save()) && args(order)")\n    private void local(Object order) {}\n\n    @Before("local()")',
    );
    return withRepository(
      { [originPath]: overloaded },
      async (service, { id }) => {
        expect(
          await service.api.springPointcutDeclaration(
            id,
            originPath,
            crypto.randomUUID(),
            overloaded,
            overloaded.indexOf('local()"'),
          ),
        ).toEqual({ kind: "unresolved" });
      },
    );
  },
);

test.skipIf(!jdkCompilerAvailable())(
  "継承元や同じファイルの別の型から非修飾名の宣言を選ばない",
  () => {
    const inherited =
      aspect
        .replace("class Audit {", "class Audit extends Parent {")
        .replace('@Before("local()")', '@Before("fromParent()")') +
      '\nclass Parent {\n    @Pointcut("execution(* *(..))")\n    public void fromParent() {}\n}\n';
    return withRepository(
      { [originPath]: inherited },
      async (service, { id }) => {
        const found = await service.api.springPointcutDeclaration(
          id,
          originPath,
          crypto.randomUUID(),
          inherited,
          inherited.indexOf("fromParent()"),
        );
        expect(found).toEqual({ kind: "unresolved" });
      },
    );
  },
);

const literalSource = `package example;
import org.aspectj.lang.annotation.Pointcut;
class Audit {
    @Pointcut("within(example..*)")
    private void local() {}
    @org.aspectj.lang.annotation.After("""
        local() && !within(example.internal..*)
        """)
    void after() {}
    @Pointcut(value = "l\\u006fcal()")
    void composite() {}
    @Before("local()")
    void unrelated() {}
    @org.aspectj.lang.annotation.After("local()" + "")
    void concatenated() {}
}
@interface Before { String value(); }
`;

const localDeclaration = expect.objectContaining({
  kind: "found",
  location: expect.objectContaining({ path: originPath, line: 5 }),
});
test.skipIf(!jdkCompilerAvailable()).each([
  ["local() &&", 0, localDeclaration],
  ["l\\u006fcal()", 3, localDeclaration],
  ['@Before("local()")', 10, { kind: "noReference" }],
  ['"local()" + ""', 1, { kind: "noReference" }],
] as const)(
  "明示した @After と @Pointcut のリテラルだけをカーソルから特定する（%s）",
  (marked, offset, expected) =>
    withRepository({ [originPath]: literalSource }, async (service, { id }) => {
      const result = await service.api.springPointcutDeclaration(
        id,
        originPath,
        crypto.randomUUID(),
        literalSource,
        literalSource.indexOf(marked) + offset,
      );
      expect(result).toEqual(expected);
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "ソースの集合とセッションを移動前に照合する",
  () =>
    withRepository(
      { [originPath]: combined, [sharedPath]: shared },
      async (service, session) => {
        const offset = combined.indexOf(
          "example.shared.CommonPointcuts.excluded()",
        );
        const search = () =>
          service.api.springPointcutDeclaration(
            session.id,
            originPath,
            crypto.randomUUID(),
            combined,
            offset,
          );
        const found = await search();
        if (found.kind !== "found") throw Error("宣言がありません。");
        const location = { ...found.location, session: session.id };
        const unrelated = "other/src/main/java/example/Extra.java";
        await mkdir(dirname(join(session.cwd, unrelated)), { recursive: true });
        await writeFile(
          join(session.cwd, unrelated),
          "package example; class Extra {}\n",
        );
        expect(await service.api.readWorktreeLocation(location)).toEqual({
          content: shared,
        });
        const other = await service.create(session.repo, "Other pointcuts");
        expect(
          await service.api.readWorktreeLocation({
            ...location,
            session: other.id,
          }),
        ).toBeUndefined();
        const extraPath = join(session.cwd, javaRoot, "Extra.java");
        await writeFile(extraPath, "package example; class Extra {}\n");
        expect(
          await service.api.readWorktreeLocation(location),
        ).toBeUndefined();
        const current = await search();
        if (current.kind !== "found") throw Error("宣言がありません。");
        expect(
          await service.api.readWorktreeLocation({
            ...current.location,
            session: session.id,
          }),
        ).toEqual({ content: shared });
        await writeFile(
          join(session.cwd, originPath),
          combined + "// changed\n",
        );
        expect(
          await service.api.readWorktreeLocation({
            ...current.location,
            session: session.id,
          }),
        ).toBeUndefined();
        expect(await search()).toEqual({ kind: "sourceChanged" });
      },
    ),
);

test.skipIf(!jdkCompilerAvailable())(
  "注釈型を確定できない式でもカーソルが参照名の外にあれば置き直しを案内する",
  () => {
    const content = aspect.replace(
      "import org.aspectj.lang.annotation.Before;",
      "import org.aspectj.lang.annotation.*;",
    );
    return withRepository(
      { [originPath]: content },
      async (service, { id }) => {
        const offset = content.indexOf('local()"') + "local".length;
        const result = await service.api.springPointcutDeclaration(
          id,
          originPath,
          crypto.randomUUID(),
          content,
          offset,
        );
        expect(result).toEqual({ kind: "noReference" });
      },
    );
  },
);

test.skipIf(!jdkCompilerAvailable()).each([
  [
    "import java.util.*;",
    "",
    "@Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "import java.util.*;",
    "",
    "@org.aspectj.lang.annotation.Before",
    "@Pointcut",
    "annotationUnresolved",
  ],
  [
    "import java.util.*;",
    "",
    "@org.aspectj.lang.annotation.Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "found",
  ],
  [
    "import org.aspectj.lang.annotation.Before; import org.aspectj.lang.annotation.Pointcut; import java.util.*;",
    "",
    "@Before",
    "@Pointcut",
    "found",
  ],
  [
    "import external.Before;",
    "",
    "@Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "import external.Pointcut;",
    "",
    "@org.aspectj.lang.annotation.Before",
    "@Pointcut",
    "annotationUnresolved",
  ],
  [
    "import external.types.*;",
    "",
    "@Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "import org.aspectj.lang.annotation.Before;",
    " extends external.Parent",
    "@Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "",
    " extends external.Parent",
    "@org.aspectj.lang.annotation.Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "import external.types.*;",
    "",
    "@org.aspectj.lang.annotation.Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "annotationUnresolved",
  ],
  [
    "import org.aspectj.lang.annotation.Before; import org.aspectj.lang.annotation.Pointcut; import external.types.*;",
    "",
    "@Before",
    "@Pointcut",
    "found",
  ],
  [
    "import external.Before;",
    "",
    "@org.aspectj.lang.annotation.Before",
    "@org.aspectj.lang.annotation.Pointcut",
    "found",
  ],
] as const)(
  "%s と型宣言 %j の %s と %s は注釈が確定する場合だけ移動する",
  (imports, parent, adviceAnnotation, pointcutAnnotation, kind) => {
    const content = `package example;
import org.aspectj.lang.annotation.*;
${imports}
class Audit${parent} {
    ${pointcutAnnotation}("within(example..*)") void local() {}
    ${adviceAnnotation}("local()") void audit() {}
}
`;
    return withRepository(
      { [originPath]: content },
      async (service, { id }) => {
        const found = await service.api.springPointcutDeclaration(
          id,
          originPath,
          crypto.randomUUID(),
          content,
          content.indexOf('local()"'),
        );
        expect(found.kind).toBe(kind);
      },
    );
  },
);
