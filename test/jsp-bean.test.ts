import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jspPath = "orders/src/main/webapp/order.jsp";
const javaPath = "orders/src/main/java/shop/Order.java";
const javaText = "package shop;\npublic class Order {}\n";
const jspText = '<jsp:useBean id="order" class="shop.Order"/>';

async function write(root: string, path: string, content: string) {
  const destination = join(root, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content);
}

type Request = (
  method: string,
  args: unknown[],
) => ReturnType<typeof dispatchDesktopRequest>;

function search(
  request: Request,
  session: string,
  source: string,
  reference: string,
  requestId = crypto.randomUUID(),
) {
  const preceding = source.slice(0, source.indexOf(reference)).split("\n");
  return request("jspBean", [
    session,
    jspPath,
    fileTextVersion(source),
    preceding.length,
    preceding.at(-1)!.length + 1,
    requestId,
  ]);
}

async function withBeanWorktree(
  run: (
    request: Request,
    service: Service,
    session: Awaited<ReturnType<Service["create"]>>,
    repository: string,
  ) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-jsp-bean-"));
  const repository = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await write(repository, jspPath, jspText);
    await write(repository, javaPath, javaText);
    await write(repository, "catalog/src/main/java/shop/Order.java", javaText);
    await write(repository, "orders/src/test/java/shop/Order.java", javaText);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "注文");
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
    await run(
      (method, args) => dispatchDesktopRequest(handlers, method, args),
      service,
      session,
      repository,
    );
  } finally {
    await service.shutdown();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await rm(scratch, { recursive: true, force: true });
  }
}

test.skipIf(!jdkCompilerAvailable())(
  "JSP の class の値から同じモジュールの Java 型宣言を開く",
  { timeout: 20_000 },
  () =>
    withBeanWorktree(async (request, _service, session) => {
      const result = await search(request, session.id, jspText, "shop.Order");
      expect(result).toMatchObject({
        kind: "found",
        location: { path: javaPath, line: 2, column: 1, session: session.id },
      });
      expect(await request("readWorktreeLocation", [result.location])).toEqual({
        content: javaText,
      });
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "ネスト型のバイナリー名と正準名を区別し、字面が衝突すれば移動しない",
  { timeout: 45_000 },
  () =>
    withBeanWorktree(async (request, _service, session) => {
      const java =
        "package shop;\npublic class Order {\n  public static class Details {}\n}\n";
      await write(session.cwd, javaPath, java);
      async function lookup(attribute: "class" | "type", name: string) {
        const source = `<jsp:useBean id="order" ${attribute}="${name}"/>`;
        await write(session.cwd, jspPath, source);
        return search(request, session.id, source, name);
      }
      for (const [attribute, name] of [
        ["class", "shop.Order$Details"],
        ["type", "shop.Order.Details"],
      ] as const) {
        const result = await lookup(attribute, name);
        expect(result).toMatchObject({
          kind: "found",
          location: { path: javaPath, line: 3, column: 3 },
        });
        expect(
          await request("readWorktreeLocation", [result.location]),
        ).toEqual({ content: java });
      }
      expect(await lookup("class", "shop.Order.Details")).toEqual({
        kind: "missing",
      });
      expect(await lookup("type", "shop.Order$Details")).toEqual({
        kind: "missing",
      });
      await write(
        session.cwd,
        "orders/src/main/java/shop/Order$Details.java",
        "package shop;\npublic class Order$Details {}\n",
      );
      expect(await lookup("class", "shop.Order$Details")).toEqual({
        kind: "ambiguous",
      });
      expect(await lookup("type", "shop.Order$Details")).toEqual({
        kind: "ambiguous",
      });
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "JSP と web.xml、Java 候補集合、セッションの版を移動時に照合する",
  { timeout: 25_000 },
  () =>
    withBeanWorktree(async (request, service, session, repository) => {
      const result = await search(request, session.id, jspText, "shop.Order");
      expect(result.kind).toBe("found");
      const open = (target = result.location) =>
        request("readWorktreeLocation", [target]);
      const descriptor = "orders/src/main/webapp/WEB-INF/web.xml";
      const duplicate = "orders/src/main/java/shop/Copy.java";

      expect(await open()).toEqual({ content: javaText });
      const another = await service.create(repository, "別の注文");
      expect(
        await open({ ...result.location, session: another.id }),
      ).toBeUndefined();
      await write(session.cwd, jspPath, jspText + "\n");
      expect(await open()).toBeUndefined();
      expect(await search(request, session.id, jspText, "shop.Order")).toEqual({
        kind: "stale",
      });
      await write(session.cwd, jspPath, jspText);
      await write(session.cwd, javaPath, "\n" + javaText);
      expect(await open()).toBeUndefined();
      await write(session.cwd, javaPath, javaText);
      await write(session.cwd, duplicate, javaText);
      expect(await open()).toBeUndefined();
      expect(await search(request, session.id, jspText, "shop.Order")).toEqual({
        kind: "ambiguous",
      });
      await rm(join(session.cwd, duplicate));

      await write(session.cwd, descriptor, "<web-app/>");
      expect(await open()).toBeUndefined();
      const configured = await search(
        request,
        session.id,
        jspText,
        "shop.Order",
      );
      expect(configured.kind).toBe("found");
      expect(await open(configured.location)).toEqual({ content: javaText });
      await write(session.cwd, descriptor, "<web-app>\n</web-app>");
      expect(await open(configured.location)).toBeUndefined();
      await rm(join(session.cwd, descriptor));
      expect(await open(configured.location)).toBeUndefined();
      expect(await open()).toEqual({ content: javaText });

      await service.api.archive(session.id, true);
      expect(await open()).toBeUndefined();
      expect(await search(request, session.id, jspText, "shop.Order")).toEqual({
        kind: "cancelled",
      });
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "構文を解析できない Java ファイルがある場合は一意な候補とみなさない",
  { timeout: 20_000 },
  () =>
    withBeanWorktree(async (request, _service, session) => {
      await write(
        session.cwd,
        "orders/src/main/java/shop/Broken.java",
        "package shop;\nclass Broken { broken syntax here }\n",
      );
      expect(await search(request, session.id, jspText, "shop.Order")).toEqual({
        kind: "incomplete",
      });
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "JSP の短縮名やドット付きメンバー型から無名パッケージの型を開かない",
  { timeout: 20_000 },
  () =>
    withBeanWorktree(async (request, _service, session) => {
      await write(
        session.cwd,
        "orders/src/main/java/Order.java",
        "class Order {}\n",
      );
      await write(
        session.cwd,
        "orders/src/main/java/Outer.java",
        "class Outer { static class Inner {} }\n",
      );
      const imported =
        '<%@ page import="shop.Order" %>\n<jsp:useBean id="order" type="Order"/>';
      await write(session.cwd, jspPath, imported);
      expect(await search(request, session.id, imported, 'Order"/>')).toEqual({
        kind: "missing",
      });
      const nested = '<jsp:useBean id="order" type="Outer.Inner"/>';
      await write(session.cwd, jspPath, nested);
      expect(await search(request, session.id, nested, "Outer.Inner")).toEqual({
        kind: "missing",
      });
    }),
);

test.skipIf(!jdkCompilerAvailable())(
  "UTF-8 の JSP で日本語のパッケージ名と型名から Java 宣言を開く",
  { timeout: 20_000 },
  () =>
    withBeanWorktree(async (request, _service, session) => {
      const path = "orders/src/main/java/利用/販売/見本.java";
      const java = "package 利用.販売;\npublic class 見本 {}\n";
      const jsp =
        '<%@ page pageEncoding="UTF-8" %>\n<jsp:useBean id="order" class="利用.販売.見本"/>';
      await write(session.cwd, path, java);
      await write(session.cwd, jspPath, jsp);
      const result = await search(request, session.id, jsp, "利用.販売.見本");
      expect(result).toMatchObject({
        kind: "found",
        location: { path, line: 2, column: 1 },
      });
      expect(await request("readWorktreeLocation", [result.location])).toEqual({
        content: java,
      });
    }),
);

async function gitOnlyPath(repository: string) {
  const bin = join(dirname(repository), "bin");
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await mkdir(bin);
  await symlink(git, join(bin, "git"));
  return bin;
}

test.skipIf(process.platform === "win32")(
  "Java が PATH にない場合は、JSP の Bean 宣言を探すために JDK が必要だと返す",
  () =>
    withBeanWorktree(async (request, _service, session, repository) => {
      const bin = await gitOnlyPath(repository);
      vi.stubEnv("PATH", bin);
      try {
        expect(
          await search(request, session.id, jspText, "shop.Order"),
        ).toEqual({
          kind: "jdk",
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }),
);

test.skipIf(process.platform === "win32")(
  "JSP の Bean 検索を取り消すと、Java の解析を終えずに中止結果を返す",
  { timeout: 15_000 },
  () =>
    withBeanWorktree(async (request, _service, session, repository) => {
      const bin = await gitOnlyPath(repository);
      // Node を強制終了すると V8 の計測ファイルが途中で切れるため、代替の Java には Bash の組み込み命令だけを使う。
      const bash = execFileSync("sh", ["-c", "command -v bash"], {
        encoding: "utf8",
      }).trim();
      const started = join(bin, "java-pid");
      const finished = join(bin, "java-finished");
      await writeFile(
        join(bin, "java"),
        `#!${bash}
printf '%s' "$$" > "$GROVE_JSP_TEST_BIN/java-pid"
IFS= read -r unused
: > "$GROVE_JSP_TEST_BIN/java-finished"
`,
        { mode: 0o700 },
      );
      vi.stubEnv("PATH", bin);
      vi.stubEnv("GROVE_JSP_TEST_BIN", bin);
      const requestId = crypto.randomUUID();
      try {
        const pending = search(
          request,
          session.id,
          jspText,
          "shop.Order",
          requestId,
        );
        const pid = await vi.waitFor(
          async () => {
            const value = await readFile(started, "utf8");
            expect(value).toMatch(/^[1-9]\d*$/);
            return Number(value);
          },
          { timeout: 8_000 },
        );
        await request("cancelJspBean", [session.id, requestId]);
        expect(await pending).toEqual({ kind: "cancelled" });
        expect(() => process.kill(pid, 0)).toThrow(
          expect.objectContaining({ code: "ESRCH" }),
        );
        await expect(access(finished)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }),
);
