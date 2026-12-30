import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import * as javaAnalysis from "../src/modules/java/java.ts";
import { deferred } from "./deferred.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const standardDescriptor = "orders/src/main/webapp/WEB-INF/web.xml";
const alternateDescriptor = "orders/web/WEB-INF/web.xml";
const javaPath = "orders/src/main/java/example/Orders.java";
const javaText =
  "package example;\npublic class Orders {\n\tstatic class Details {}\n}\n";
const duplicatePath = "orders/src/main/java/example/Duplicate.java";
const webXml = `<web-app>
  <servlet><servlet-name>orders</servlet-name><servlet-class>example.Orders$Details</servlet-class></servlet>
  <servlet-mapping><servlet-name>orders</servlet-name><url-pattern>/orders</url-pattern></servlet-mapping>
</web-app>`;

type Handlers = Parameters<typeof dispatchDesktopRequest>[0];

async function inServletWorktrees(
  run: (
    service: Service,
    handlers: Handlers,
    repository: string,
    session: Awaited<ReturnType<Service["create"]>>,
  ) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-servlet-integration-"));
  const repository = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    for (const [path, text] of [
      [standardDescriptor, webXml],
      [alternateDescriptor, webXml],
      [javaPath, javaText],
      ["catalog/src/main/java/example/Orders.java", javaText],
      ["orders/src/test/java/example/Orders.java", javaText],
    ]) {
      const target = join(repository, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, text);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "注文");
    const handlers: Handlers = {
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
    await run(service, handlers, repository, session);
  } finally {
    await service.shutdown();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
}

test.skipIf(!jdkCompilerAvailable())(
  "同じモジュールの Java 型を元の行と照合し、別の作業先とファイルの版では移動を拒否する",
  { timeout: 20_000 },
  async () =>
    inServletWorktrees(async (service, handlers, repository, session) => {
      const result = await dispatchDesktopRequest(handlers, "servletMappings", [
        session.id,
        standardDescriptor,
        crypto.randomUUID(),
        webXml,
        true,
      ]);
      expect(result).toMatchObject({
        kind: "mappings",
        java: {
          kind: "resolved",
          classes: [
            {
              name: "example.Orders$Details",
              kind: "found",
              location: {
                session: session.id,
                path: javaPath,
                line: 3,
                column: 2,
              },
            },
          ],
        },
      });
      const location = result.java.classes[0].location;
      const open = (target = location) =>
        dispatchDesktopRequest(handlers, "readWorktreeLocation", [target]);
      expect(await open()).toEqual({ content: javaText });

      const other = await service.create(repository, "別の注文");
      expect(await open({ ...location, session: other.id })).toBeUndefined();

      await writeFile(join(session.cwd, duplicatePath), javaText);
      expect(await open()).toBeUndefined();
      await rm(join(session.cwd, duplicatePath));
      await writeFile(join(session.cwd, standardDescriptor), "\n" + webXml);
      expect(await open()).toBeUndefined();
      await writeFile(join(session.cwd, standardDescriptor), webXml);
      await writeFile(join(session.cwd, javaPath), "\n" + javaText);
      expect(await open()).toBeUndefined();
    }),
);

test("標準配置以外や未保存の記述子でも XML の宣言が読める", async () =>
  inServletWorktrees(async (_service, handlers, _repository, session) => {
    for (const [path, source, includeJava, kind] of [
      [alternateDescriptor, webXml, true, "outsideRoot"],
      [standardDescriptor, webXml, false, "notRequested"],
      [standardDescriptor, "\n" + webXml, true, "sourceChanged"],
    ] as const) {
      expect(
        await dispatchDesktopRequest(handlers, "servletMappings", [
          session.id,
          path,
          crypto.randomUUID(),
          source,
          includeJava,
        ]),
      ).toMatchObject({
        kind: "mappings",
        java: { kind },
        rows: [
          { pattern: { value: "/orders" }, servlet: { kind: "declared" } },
        ],
      });
    }
  }));

test.skipIf(!jdkCompilerAvailable())(
  "Java の候補なし、重複、構文不正、読み取れないソースを区別する",
  { timeout: 20_000 },
  async () =>
    inServletWorktrees(async (_service, handlers, _repository, session) => {
      const java = join(session.cwd, javaPath);
      const duplicate = join(session.cwd, duplicatePath);
      const inspect = () =>
        dispatchDesktopRequest(handlers, "servletMappings", [
          session.id,
          standardDescriptor,
          crypto.randomUUID(),
          webXml,
          true,
        ]);

      await writeFile(duplicate, javaText);
      expect(await inspect()).toMatchObject({
        java: {
          kind: "resolved",
          classes: [{ name: "example.Orders$Details", kind: "ambiguous" }],
        },
      });
      await rm(duplicate);
      await writeFile(java, "package example; class Orders { class Wrong {} }");
      expect(await inspect()).toMatchObject({
        java: {
          kind: "resolved",
          classes: [{ name: "example.Orders$Details", kind: "missing" }],
        },
      });
      await writeFile(java, "package example; class Orders {");
      expect(await inspect()).toMatchObject({ java: { kind: "incomplete" } });
      await writeFile(java, Buffer.from([255]));
      expect(await inspect()).toMatchObject({ java: { kind: "incomplete" } });
      await rm(join(session.cwd, "orders/src/main/java"), { recursive: true });
      expect(await inspect()).toMatchObject({
        java: {
          kind: "resolved",
          classes: [{ name: "example.Orders$Details", kind: "missing" }],
        },
      });
    }),
);

test("Java 解析の障害が起きても XML を読める", async () => {
  const parse = vi.spyOn(javaAnalysis, "findJavaTypeDeclarations");
  const cases = [
    [new javaAnalysis.JavaUnavailable(), "jdk"],
    [new javaAnalysis.JavaAnalysisTimeout(), "timeout"],
    [new javaAnalysis.JavaAnalysisOutputLimit(), "outputLimit"],
    [new Error(), "failed"],
  ] as const;
  try {
    await inServletWorktrees(
      async (_service, handlers, _repository, session) => {
        for (const [failure, state] of cases) {
          parse.mockRejectedValueOnce(failure);
          expect(
            await dispatchDesktopRequest(handlers, "servletMappings", [
              session.id,
              standardDescriptor,
              crypto.randomUUID(),
              webXml,
              true,
            ]),
          ).toMatchObject({
            kind: "mappings",
            rows: [{ pattern: { value: "/orders" } }],
            java: { kind: state },
          });
        }
      },
    );
  } finally {
    parse.mockRestore();
  }
});

test("異なる要求の取消を無視し、終了時に残った Java 解析を待つ", async () => {
  const started = deferred<AbortSignal>();
  const parse = vi
    .spyOn(javaAnalysis, "findJavaTypeDeclarations")
    .mockImplementationOnce((_sources, signal) => {
      started.resolve(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
  try {
    await inServletWorktrees(async (service, handlers, repository, session) => {
      const other = await service.create(repository, "別の注文");
      const request = crypto.randomUUID();
      const inspect = () =>
        dispatchDesktopRequest(handlers, "servletMappings", [
          session.id,
          standardDescriptor,
          request,
          webXml,
          true,
        ]);
      const active = inspect();
      const signal = await started.promise;
      expect(await inspect()).toMatchObject({ java: { kind: "busy" } });
      dispatchDesktopRequest(handlers, "cancelServletMappings", [
        other.id,
        request,
      ]);
      dispatchDesktopRequest(handlers, "cancelServletMappings", [
        session.id,
        crypto.randomUUID(),
      ]);
      expect(signal.aborted).toBe(false);
      const stopping = service.shutdown();
      expect(await active).toMatchObject({ java: { kind: "cancelled" } });
      await stopping;
      expect(signal.aborted).toBe(true);
    });
  } finally {
    parse.mockRestore();
  }
});
