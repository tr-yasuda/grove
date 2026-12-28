import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, expect, it, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout({ onTestFinished }: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-next-routes-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const service = new Service(join(root, "sessions.db"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  await writeFile(join(repo, "README.md"), "作業先\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "作業先を作成する");
  const session = await service.api.create(repo, "注文のページを調べる");
  return { api: service.api, session, root };
}

async function put(cwd: string, path: string, content: string) {
  await mkdir(join(cwd, dirname(path)), { recursive: true });
  await writeFile(join(cwd, path), content);
}

it("作業先の App Router のページ候補からエディターで開く本文を読み込む", async (context) => {
  const { api, session } = await checkout(context);
  const manifest = JSON.stringify({ dependencies: { next: "16.0.0" } });
  const path = "app/orders/page.tsx";
  const content = "export default function Page() { return <p>注文</p>; }\n";
  await put(session.cwd, "package.json", manifest);
  await put(session.cwd, path, content);
  const found = await dispatchDesktopRequest(
    {
      ...api,
      choose: async () => undefined,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    },
    "nextRoutes",
    [session.id],
  );
  expect(found).toMatchObject({
    incomplete: false,
    routes: [
      {
        pattern: "/orders",
        kind: "page",
        location: { session: session.id, path, line: 1 },
      },
    ],
  });
  expect(await api.readWorktreeLocation(found.routes[0].location)).toEqual({
    content,
  });
});

it("パッケージを分けてファイル規約のルートを表示し、配信先を推測しない", async (context) => {
  const { api, session } = await checkout(context);
  const app = JSON.stringify({
    name: "same-display-name",
    dependencies: { next: "16.0.0" },
  });
  const mock = JSON.stringify({ other: { next: "16.0.0" } });
  for (const [path, text] of [
    ["apps/shop/package.json", app],
    ["apps/help/package.json", app],
    ["apps/unrelated/package.json", mock],
    ["apps/shop/app/(store)/orders/page.tsx", "shop"],
    ["apps/help/src/app/orders/page.js", "help"],
    ["apps/help/src/app/api/[id]/route.ts", "api"],
    ["apps/help/src/app/guides/[[...slug]]/page.jsx", "optional catch-all"],
    ["apps/help/src/app/downloads/[...files]/page.jsx", "catch-all"],
    ["apps/help/src/app/%5Finvoices/page.tsx", "escaped underscore"],
    ["apps/help/src/app/%5farchive/page.tsx", "lowercase escape"],
    [
      "apps/help/src/app/chapter%5Fone%5Ftwo/page.tsx",
      "escaped underscores in the middle",
    ],
    ["apps/shop/src/app/preferred/page.tsx", "shadowed by root app"],
    ["apps/help/src/app/_internal/page.tsx", "private folder"],
    ["apps/help/src/app/@panel/page.tsx", "parallel routes"],
    ["apps/help/src/app/(.)dialog/page.tsx", "intercepted route"],
    ["apps/help/src/app/orders/layout.tsx", "layout"],
    ["apps/help/pages/legacy.tsx", "pages router"],
    ["apps/unrelated/app/orders/page.tsx", "ordinary package"],
    ["apps/help/next.config.ts", "throw new Error('must not evaluate');"],
  ]) {
    await put(session.cwd, path, text);
  }
  const { routes, incomplete } = await api.nextRoutes(session.id);
  expect(incomplete).toBe(false);
  expect(
    routes.map(({ pattern, kind, location }) => [pattern, kind, location.path]),
  ).toEqual([
    ["/_invoices", "page", "apps/help/src/app/%5Finvoices/page.tsx"],
    ["/%5farchive", "page", "apps/help/src/app/%5farchive/page.tsx"],
    ["/api/[id]", "route", "apps/help/src/app/api/[id]/route.ts"],
    [
      "/chapter_one_two",
      "page",
      "apps/help/src/app/chapter%5Fone%5Ftwo/page.tsx",
    ],
    [
      "/downloads/[...files]",
      "page",
      "apps/help/src/app/downloads/[...files]/page.jsx",
    ],
    [
      "/guides/[[...slug]]",
      "page",
      "apps/help/src/app/guides/[[...slug]]/page.jsx",
    ],
    ["/orders", "page", "apps/help/src/app/orders/page.js"],
    ["/orders", "page", "apps/shop/app/(store)/orders/page.tsx"],
  ]);
});

it("表示後に本文、移動先、またはパッケージ宣言が変わると古い候補を開けない", async (context) => {
  const { api, session } = await checkout(context);
  const cwd = session.cwd;
  const path = "src/app/(public)/orders/page.ts";
  const manifest = JSON.stringify({ devDependencies: { next: "^16.0.0" } });
  await put(cwd, "package.json", manifest);
  await put(cwd, path, "original");
  const [route] = (await api.nextRoutes(session.id)).routes;
  expect(route.pattern).toBe("/orders");
  await put(cwd, path, "replacement");
  expect(await api.readWorktreeLocation(route.location)).toBeUndefined();
  const [refreshed] = (await api.nextRoutes(session.id)).routes;
  expect(await api.readWorktreeLocation(refreshed.location)).toEqual({
    content: "replacement",
  });

  await put(cwd, "package.json", JSON.stringify({ name: "no-longer-next" }));
  expect(await api.readWorktreeLocation(refreshed.location)).toBeUndefined();
  expect(await api.nextRoutes(session.id)).toEqual({
    routes: [],
    incomplete: false,
  });

  await put(cwd, "package.json", manifest);
  await rm(join(cwd, path));
  await put(cwd, "src/app/(public)/invoices/page.ts", "replacement");
  await expect(api.readWorktreeLocation(refreshed.location)).rejects.toThrow(
    /ENOENT/,
  );
  expect(
    (await api.nextRoutes(session.id)).routes.map(({ pattern }) => pattern),
  ).toEqual(["/invoices"]);
});

it("作業ツリー外へのリンクと Git の無視対象は候補に出さない", async (context) => {
  const { api, session, root } = await checkout(context);
  await put(
    session.cwd,
    "package.json",
    JSON.stringify({ optionalDependencies: { next: "^16.0.0" } }),
  );
  await put(session.cwd, ".gitignore", "/app/private/");
  await put(session.cwd, "app/private/page.tsx", "ignored");
  await put(session.cwd, "app/page.js", "home");
  await put(root, "outside.ts", "outside");
  await mkdir(join(session.cwd, "app", "outside"));
  await symlink(
    join(root, "outside.ts"),
    join(session.cwd, "app/outside/page.ts"),
  );
  const found = await api.nextRoutes(session.id);
  expect(found.incomplete).toBe(true);
  expect(
    found.routes.map(({ pattern, location }) => [pattern, location.path]),
  ).toEqual([["/", "app/page.js"]]);
});

it("一覧を閉じた後の探索を中断し、同じ作業先で開き直せる", async (context) => {
  const { api, session } = await checkout(context);
  const requestId = crypto.randomUUID();
  const existing = api.nextRoutes(session.id, requestId);
  api.cancelNextRoutes(session.id, crypto.randomUUID());
  expect(await existing).toEqual({ routes: [], incomplete: false });
  const canceled = api.nextRoutes(session.id, requestId);
  api.cancelNextRoutes(session.id, requestId);
  await expect(canceled).rejects.toMatchObject({ name: "AbortError" });
  expect(await api.nextRoutes(session.id, crypto.randomUUID())).toEqual({
    routes: [],
    incomplete: false,
  });
});

it("src とルート途中に Next.js を宣言しない package.json があっても、プロジェクトのページを見つける", async (context) => {
  const { api, session } = await checkout(context);
  const cwd = session.cwd;
  const manifest = JSON.stringify({ dependencies: { next: "^16.0.0" } });
  const nested = "src/app/orders/package.json";
  await put(cwd, "package.json", manifest);
  await put(cwd, "src/package.json", "{}");
  await put(cwd, nested, "{}");
  await put(cwd, "src/app/orders/page.ts", "orders");
  const names = async () =>
    (await api.nextRoutes(session.id)).routes.map(({ pattern }) => pattern);
  expect(await names()).toEqual(["/orders"]);
  execFileSync("git", ["add", nested], { cwd });
  await rm(join(cwd, nested));
  expect(await names()).toEqual(["/orders"]);
});

it("候補が src/app にあるとき、後から優先される app を作ると古い候補を開けない", async (context) => {
  const { api, session } = await checkout(context);
  const cwd = session.cwd;
  await put(
    cwd,
    "package.json",
    JSON.stringify({ dependencies: { next: "^16.0.0" } }),
  );
  await put(cwd, "src/app/orders/page.ts", "orders from src");
  const [shown] = (await api.nextRoutes(session.id)).routes;
  await put(cwd, "app/orders/page.ts", "orders from root");
  expect(await api.readWorktreeLocation(shown.location)).toBeUndefined();
  expect(
    (await api.nextRoutes(session.id)).routes.map(
      ({ location }) => location.path,
    ),
  ).toEqual(["app/orders/page.ts"]);
});

it("Next.js を宣言しない別パッケージのページで候補の上限を消費しない", async (context) => {
  const { api, session } = await checkout(context);
  const cwd = session.cwd;
  await put(cwd, "a-ordinary/package.json", "{}");
  await put(
    cwd,
    "z-next/package.json",
    JSON.stringify({ dependencies: { next: "^16.0.0" } }),
  );
  for (let index = 0; index < 257; index++) {
    await put(cwd, `a-ordinary/app/${index}/page.ts`, "ordinary");
  }
  await put(cwd, "z-next/app/orders/page.ts", "orders");
  const listed = await api.nextRoutes(session.id);
  expect(listed.incomplete).toBe(false);
  expect(listed.routes.map(({ pattern }) => pattern)).toEqual(["/orders"]);
});

it.skipIf(process.platform !== "linux")(
  "UTF-8 でないディレクトリーだけを除外し、残りのルートを表示する",
  async (context) => {
    const { api, session } = await checkout(context);
    const cwd = session.cwd;
    await put(
      cwd,
      "package.json",
      JSON.stringify({ dependencies: { next: "^16.0.0" } }),
    );
    await put(cwd, "app/orders/page.js", "orders");
    const directory = Buffer.concat([
      Buffer.from(join(cwd, "app") + "/"),
      Buffer.of(0xff),
    ]);
    await mkdir(directory);
    await writeFile(
      Buffer.concat([directory, Buffer.from("/page.js")]),
      "invalid path",
    );
    const listed = await api.nextRoutes(session.id);
    expect(listed.incomplete).toBe(true);
    expect(listed.routes.map(({ pattern }) => pattern)).toEqual(["/orders"]);
  },
);

it("候補の上限に達したときは、取り出せた候補と一部の表示であることを返す", async (context) => {
  const { api, session } = await checkout(context);
  const cwd = session.cwd;
  await put(
    cwd,
    "package.json",
    JSON.stringify({ dependencies: { next: "^16.0.0" } }),
  );
  for (let index = 0; index < 257; index++) {
    await put(cwd, `app/row-${String(index).padStart(3, "0")}/page.ts`, "page");
  }
  const found = await api.nextRoutes(session.id);
  expect(found.incomplete).toBe(true);
  expect(found.routes).toHaveLength(256);
  expect(found.routes[0].pattern).toBe("/row-000");
  expect(found.routes.at(-1)?.pattern).toBe("/row-255");
});

it("app のリンク先の有無を調べず、判断できないパッケージだけを一覧から外す", async (context) => {
  const { api, session, root } = await checkout(context);
  const cwd = session.cwd;
  const manifest = JSON.stringify({ dependencies: { next: "^16.0.0" } });
  await put(cwd, "shop/package.json", manifest);
  await put(cwd, "shop/src/app/orders/page.js", "orders");
  await put(cwd, "help/package.json", manifest);
  await put(cwd, "help/app/guide/page.js", "guide");
  const before = await api.nextRoutes(session.id);
  const oldRoute = before.routes.find(({ pattern }) => pattern === "/orders");
  assert.isDefined(oldRoute);

  const target = join(root, "link-target");
  await symlink(target, join(cwd, "shop/app"), "dir");
  const unavailable = await api.nextRoutes(session.id);
  expect(unavailable.incomplete).toBe(true);
  expect(unavailable.routes.map(({ pattern }) => pattern)).toEqual(["/guide"]);
  expect(await api.readWorktreeLocation(oldRoute.location)).toBeUndefined();

  await put(target, "other/page.js", "outside");
  expect(await api.nextRoutes(session.id)).toEqual(unavailable);
  expect(await api.readWorktreeLocation(oldRoute.location)).toBeUndefined();

  await rm(join(cwd, "shop/src/app/orders/page.js"));
  await rm(join(cwd, "shop/app"));
  await put(cwd, "shop/source/page.js", "inside");
  await symlink("source", join(cwd, "shop/app"), "dir");
  const linkedOnly = await api.nextRoutes(session.id);
  expect(linkedOnly.routes.map(({ pattern }) => pattern)).toEqual(["/guide"]);
});
