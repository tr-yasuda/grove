import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const installed = process.env.GROVE_NEXT_NODE_MODULES;
if (!installed)
  throw Error(
    "GROVE_NEXT_NODE_MODULES に Next.js の node_modules を指定してください。",
  );
const dependencies = resolve(installed);
const next = JSON.parse(
  await readFile(join(dependencies, "next/package.json"), "utf8"),
);
const scratch = await mkdtemp(join(tmpdir(), "grove-next-runtime-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const fixtures = [
  {
    file: "app/(shop)/orders/page.jsx",
    pattern: "/orders",
    url: "/orders",
    kind: "page",
    marker: "shop-orders",
    source:
      "export default function Page() { return <main>shop-orders</main>; }",
  },
  {
    file: "app/orders/[id]/page.jsx",
    pattern: "/orders/[id]",
    url: "/orders/17",
    kind: "page",
    marker: "one-order",
    source: "export default function Page() { return <main>one-order</main>; }",
  },
  {
    file: "app/docs/[[...slug]]/page.jsx",
    pattern: "/docs/[[...slug]]",
    url: "/docs",
    kind: "page",
    marker: "docs-optional",
    source:
      "export default function Page() { return <main>docs-optional</main>; }",
  },
  {
    file: "app/assets/[...path]/page.jsx",
    pattern: "/assets/[...path]",
    url: "/assets/images/logo",
    kind: "page",
    marker: "asset-catch-all",
    source:
      "export default function Page() { return <main>asset-catch-all</main>; }",
  },
  {
    file: "app/api/health/route.js",
    pattern: "/api/health",
    url: "/api/health",
    kind: "route",
    marker: "health-handler",
    source: "export function GET() { return new Response('health-handler'); }",
  },
  {
    file: "app/%5Finvoices/page.jsx",
    pattern: "/_invoices",
    url: "/_invoices",
    kind: "page",
    marker: "escaped-invoices",
    source:
      "export default function Page() { return <main>escaped-invoices</main>; }",
  },
  {
    file: "app/chapter%5Fone%5Ftwo/page.jsx",
    pattern: "/chapter_one_two",
    url: "/chapter_one_two",
    kind: "page",
    marker: "escaped-middle",
    source:
      "export default function Page() { return <main>escaped-middle</main>; }",
  },
  {
    file: "app/%5farchive/page.jsx",
    pattern: "/%5farchive",
    url: "/%5farchive",
    kind: "page",
    marker: "literal-lowercase-escape",
    source:
      "export default function Page() { return <main>literal-lowercase-escape</main>; }",
  },
] as const;
let processHandle: ChildProcess | undefined;

try {
  const files = [
    [
      "package.json",
      JSON.stringify({
        private: true,
        dependencies: { next: next.version, react: "*", "react-dom": "*" },
      }),
    ],
    [
      "app/layout.jsx",
      "export default function Layout({children}) { return <html><body>{children}</body></html>; }",
    ],
    [
      "app/_private/page.jsx",
      "export default function Hidden() { return 'hidden'; }",
    ],
    [
      "src/app/shadowed/page.jsx",
      "export default function Shadowed() { return 'shadowed'; }",
    ],
    ...fixtures.map(({ file, source }) => [file, source]),
  ];
  for (const [path, source] of files) {
    const file = join(repository, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Next.js のルートを比較する");
  const { id, cwd } = await service.api.create(
    repository,
    "Next.js のルートを比較する",
  );
  await symlink(dependencies, join(cwd, "node_modules"), "junction");

  const found = await service.api.nextRoutes(id);
  assert.equal(found.incomplete, false);
  assert.deepEqual(
    found.routes
      .map(({ pattern, kind, location }) =>
        [location.path, pattern, kind].join(" "),
      )
      .sort(),
    fixtures
      .map(({ file, pattern, kind }) => [file, pattern, kind].join(" "))
      .sort(),
  );

  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${address.port}`;
  processHandle = spawn(
    process.execPath,
    [
      join(dependencies, "next/dist/bin/next"),
      "dev",
      "--webpack",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(address.port),
    ],
    {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    },
  );
  const output: string[] = [];
  processHandle.stdout?.on("data", (chunk) => output.push(String(chunk)));
  processHandle.stderr?.on("data", (chunk) => output.push(String(chunk)));
  const endpoint = origin + "/api/health";
  const readyBy = Date.now() + 75_000;
  for (;;) {
    assert(
      processHandle.exitCode === null && Date.now() < readyBy,
      output.join(""),
    );
    const reply = await fetch(endpoint, {
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
    if (reply?.ok && (await reply.text()) === "health-handler") break;
    await pause(250);
  }
  for (const { url, marker, kind } of fixtures) {
    const response = await fetch(origin + url, {
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(response.status, 200, `${url}\n${output.join("")}`);
    const body = await response.text();
    if (kind === "route") assert.equal(body, marker, url);
    else assert(body.includes(`<main>${marker}</main>`), url);
  }
  const nestedDocs = await fetch(origin + "/docs/quick/start", {
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(nestedDocs.status, 200);
  assert((await nestedDocs.text()).includes("<main>docs-optional</main>"));
  for (const url of ["/_private", "/shadowed", "/assets"]) {
    const response = await fetch(origin + url, {
      signal: AbortSignal.timeout(20_000),
    });
    assert.equal(response.status, 404, url);
  }
  process.stdout.write(
    `Next.js ${next.version} の ${fixtures.length} 件を Grove の候補と HTTP 応答で照合しました。\n`,
  );
} finally {
  if (processHandle?.exitCode === null && processHandle.signalCode === null) {
    const closed = once(processHandle, "exit");
    processHandle.kill("SIGTERM");
    const killTimer = setTimeout(() => processHandle?.kill("SIGKILL"), 5_000);
    try {
      await closed;
    } finally {
      clearTimeout(killTimer);
    }
  }
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { force: true, recursive: true });
}
