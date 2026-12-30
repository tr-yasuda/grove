import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { quintLines } from "../specs/quintCli.ts";
import { eclipseClassSource } from "../src/modules/lsp/eclipseClassSource.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const path = "library/src/Calculator.java";
const source = "class Calculator { int value = 42; }\n";
// javac -proc:none --release 17 -g:source Calculator.java
const calculatorClass =
  "yv66vgAAAD0AEAoAAgADBwAEDAAFAAYBABBqYXZhL2xhbmcvT2JqZWN0AQAGPGluaXQ+AQADKClWCQAIAAkHAAoMAAsADAEACkNhbGN1bGF0b3IBAAV2YWx1ZQEAAUkBAARDb2RlAQAKU291cmNlRmlsZQEAD0NhbGN1bGF0b3IuamF2YQAgAAgAAgAAAAEAAAALAAwAAAABAAAABQAGAAEADQAAABcAAgABAAAACyq3AAEqECq1AAexAAAAAAABAA4AAAACAA8=";
const snapshot = { path, text: source, view: 1, version: 1 };
const project =
  "<projectDescription><name>Library</name><buildSpec><buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand></buildSpec><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>";
const classpath =
  '<classpath><classpathentry kind="src" path="src"/><classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/><classpathentry kind="output" path="bin"/></classpath>';

type ServerOptions = {
  name?: string;
  command?: string;
  project?: string;
  result?: unknown;
  missingBuild?: boolean;
  buildErrorCode?: number;
  holdBuild?: boolean;
  dropBuild?: boolean;
  notReady?: boolean;
  description?: string;
  classpath?: string;
  effectiveOutput?: string;
  effectiveSourceOutput?: string;
  effectiveEntryKind?: number;
  annotations?: string;
  remapProject?: boolean;
  effectiveNature?: string;
  effectiveLibrary?: boolean;
  emitClass?: boolean;
};

async function fixture(options: ServerOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "grove-jdt-build-"));
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  const service = new Service(join(root, "profile.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const { description, classpath: launchClasspath, ...serverOptions } = options;
  const repo = join(root, "repo");
  await mkdir(join(repo, "library/src"), { recursive: true });
  await writeFile(join(repo, path), source);
  await writeFile(join(repo, "library/.project"), description ?? project);
  await writeFile(
    join(repo, "library/.classpath"),
    launchClasspath ?? classpath,
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "Java のプロジェクト");
  const request = (key: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      key,
      args,
    );

  const script = join(root, "server.cjs");
  const journal = join(root, "requests.jsonl");
  await writeFile(
    script,
    `
    const fs = require("node:fs");
    const { join } = require("node:path");
    const { pathToFileURL } = require("node:url");
    const options = JSON.parse(process.argv[3]);
    let pending = Buffer.alloc(0);
    let projectQueries = 0;
    process.stdin.on("data", (bytes) => {
      pending = Buffer.concat([pending, bytes]);
      while (true) {
        const boundary = pending.indexOf("\\r\\n\\r\\n");
        if (boundary === -1) return;
        const size = Number(pending.subarray(0, boundary).toString().split(": ")[1]);
        if (pending.length < boundary + 4 + size) return;
        const message = JSON.parse(pending.subarray(boundary + 4, boundary + 4 + size));
        pending = pending.subarray(boundary + 4 + size);
        fs.appendFileSync(process.argv[2], JSON.stringify(message) + "\\n");
        if (message.method === "exit") process.exit(0);
        if (message.method === "initialized" && !options.notReady) {
          for (const type of ["Starting", "ServiceReady", "ServiceReady"]) {
            const status = JSON.stringify({ jsonrpc: "2.0", method: "language/status", params: { type } });
            process.stdout.write("Content-Length: " + Buffer.byteLength(status) + "\\r\\n\\r\\n" + status);
          }
        }
        if (!message.id) continue;
        let result = null;
        switch (message.method) {
          case "initialize":
            result = {
              serverInfo: { name: options.name ?? "JDT Language Server (Standard)", version: "1.64.0" },
              capabilities: {
                textDocumentSync: { openClose: true, change: 2, save: { includeText: true } },
                executeCommandProvider: { commands: [options.command ?? "java.project.getClasspaths", "java.project.getSettings"] },
              },
            };
            break;
          case "workspace/executeCommand":
            if (message.params.command === "java.project.getSettings") {
              const root = join(process.cwd(), "library");
              result = {
                "org.eclipse.jdt.ls.core.natureIds": [options.effectiveNature ?? "org.eclipse.jdt.core.javanature"],
                "org.eclipse.jdt.ls.core.outputPath": join(root, options.effectiveOutput ?? "bin"),
                "org.eclipse.jdt.ls.core.classpathEntries": [
                  {
                    kind: options.effectiveEntryKind ?? 3,
                    path: join(root, "src"),
                    ...(options.effectiveSourceOutput ? { output: join(root, options.effectiveSourceOutput) } : {}),
                  },
                  ...(options.effectiveLibrary ? [{ kind: 1, path: join(root, "lib.jar") }] : []),
                ],
                "org.eclipse.jdt.core.compiler.processAnnotations": options.annotations ?? "disabled",
              };
            } else {
              const moved = options.remapProject && projectQueries++ > 0;
              result = { projectRoot: options.project ?? pathToFileURL(join(process.cwd(), moved ? "." : "library")).href };
            }
            break;
          case "java/buildProjects":
            result = options.result === undefined ? 1 : options.result;
            break;
        }
        const build = message.method === "java/buildProjects";
        if (build && options.dropBuild) continue;
        if (build && options.emitClass) {
          const output = join(process.cwd(), "library", "bin");
          fs.mkdirSync(output, { recursive: true });
          fs.writeFileSync(join(output, "Calculator.class"), Buffer.from(${JSON.stringify(calculatorClass)}, "base64"));
        }
        const answer = JSON.stringify({
          jsonrpc: "2.0", id: message.id,
          ...(build && (options.missingBuild || options.buildErrorCode)
            ? { error: { code: options.buildErrorCode ?? -32601, message: "Build request error" } }
            : { result }),
        });
        const send = () => process.stdout.write("Content-Length: " + Buffer.byteLength(answer) + "\\r\\n\\r\\n" + answer);
        if (build && options.holdBuild) {
          let remaining = 160;
          const release = setInterval(() => {
            if (fs.existsSync(process.argv[2] + "-release") || --remaining === 0) {
              clearInterval(release);
              send();
            }
          }, 25);
        } else send();
      }
    });
  `,
  );
  const connect = async () => {
    const launch = await service.api.languageServerPrepare(session.id, {
      executable: process.execPath,
      args: [script, journal, JSON.stringify(serverOptions)],
      language: "java",
      suffix: ".java",
      jdtBuild: true,
    });
    const connection = await service.api.languageServerStart(
      session.id,
      launch.token,
    );
    assert.equal(connection.state, "connected");
    if (!options.name && !options.command && !options.notReady) {
      await vi.waitFor(() => {
        const status = service.api.languageServerStatus(session.id);
        assert.ok(status?.state === "connected");
        assert.equal(status.jdtBuild, "ready");
      });
    }
    assert.equal(
      await request("languageServerSync", session.id, connection.id, snapshot),
      "synced",
    );
    return connection;
  };
  let connection = await connect();
  const prepare = (value = snapshot) =>
    request("languageServerPrepareJavaBuild", session.id, connection.id, value);
  const approve = (token: unknown) =>
    request("languageServerStartJavaBuild", session.id, connection.id, token);
  const plan = async () => {
    const preview = await prepare();
    assert.ok(preview && typeof preview === "object" && "token" in preview);
    return preview;
  };
  return {
    request,
    prepare,
    plan,
    approve,
    release: () => writeFile(journal + "-release", ""),
    reconnect: async () => {
      await request("languageServerStop", session.id, connection.id);
      connection = await connect();
      return connection;
    },
    session,
    connection,
    messages: async () =>
      (await readFile(journal, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: unknown }),
  };
}

test("保存済み Java の所属プロジェクトを確認し、承認後に増分ビルドを一度だけ要求する", async () => {
  const { approve, plan, session, messages } = await fixture();
  const preview = await plan();
  assert.deepEqual(preview, {
    kind: "ready",
    token: preview.token,
    cwd: session.cwd,
    project: "library",
    path,
    outputs: ["library/bin"],
  });
  assert.equal(
    (await messages()).some(
      (message) => message.method === "java/buildProjects",
    ),
    false,
  );
  assert.deepEqual(await approve(preview.token), { kind: "succeeded" });
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.deepEqual(
    (await messages())
      .filter((message) => message.method === "java/buildProjects")
      .map((message) => message.params),
    [
      {
        identifiers: [{ uri: pathToFileURL(join(session.cwd, path)).href }],
        isFullBuild: false,
      },
    ],
  );
});

test("ビルドメソッドを持たないサーバーの応答を非対応と表示する", async () => {
  const { approve, plan } = await fixture({ missingBuild: true });
  assert.deepEqual(await approve((await plan()).token), {
    kind: "unsupported",
  });
});

test("保存されていない Java を同期してもビルド対象を照会しない", async () => {
  const { request, connection, prepare, session, messages } = await fixture();
  const edited = { ...snapshot, text: source.replace("42", "13"), version: 2 };
  assert.equal(
    await request("languageServerSync", session.id, connection.id, edited),
    "synced",
  );
  assert.deepEqual(await prepare(edited), { kind: "unsaved" });
  assert.deepEqual(await prepare(snapshot), { kind: "stale" });
  assert.equal(
    (await messages()).some(
      ({ method }) =>
        method === "java/buildProjects" ||
        method === "workspace/executeCommand",
    ),
    false,
  );
});

test("取り消し済みの確認、未発行のトークン、別の接続では実行できない", async () => {
  const { request, connection, plan, approve, session, messages } =
    await fixture();
  const invalid = randomUUID();
  assert.deepEqual(await approve(invalid), { kind: "stale" });
  const preview = await plan();
  assert.deepEqual(
    await request(
      "languageServerStartJavaBuild",
      session.id,
      invalid,
      preview.token,
    ),
    { kind: "stale" },
  );
  await request(
    "languageServerCancelJavaBuild",
    session.id,
    connection.id,
    invalid,
  );
  await request(
    "languageServerCancelJavaBuild",
    session.id,
    connection.id,
    preview.token,
  );
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test("表示後に期限が過ぎた承認を消費してもビルドしない", async () => {
  const { plan, approve, messages } = await fixture();
  const preview = await plan();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 121_000);
  try {
    assert.deepEqual(await approve(preview.token), { kind: "stale" });
  } finally {
    clock.mockRestore();
  }
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test.each([
  ["汎用 Java サーバー", { name: "Generic Java" }],
  ["所属先の照会に未対応", { command: "java.project.somethingElse" }],
] as const)(
  "%sにはビルドもプロジェクト照会も要求しない",
  async (_label, options) => {
    const { prepare, messages } = await fixture(options);
    assert.deepEqual(await prepare(), { kind: "unsupported" });
    assert.equal(
      (await messages()).some(
        ({ method }) =>
          method === "java/buildProjects" ||
          method === "workspace/executeCommand",
      ),
      false,
    );
  },
);

test.each([
  [0, "failed"],
  [2, "errors"],
  [3, "cancelled"],
  [9, "unknown"],
  ["1", "unknown"],
  [null, "unknown"],
] as const)(
  "JDT LS のステータス %s を %s と判定する",
  async (result, expected) => {
    const { plan, approve } = await fixture({ result });
    assert.deepEqual(await approve((await plan()).token), { kind: expected });
  },
);

test("所属プロジェクトの応答で外部ディレクトリーを指す URI を退ける", async () => {
  const { prepare, messages } = await fixture({
    project: "file:///outside-project/",
  });
  assert.deepEqual(await prepare(), { kind: "projectUnavailable" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test("接続後に Eclipse の設定が変わった場合は再接続を求める", async () => {
  const { prepare, session } = await fixture();
  await writeFile(
    join(session.cwd, "library/.classpath"),
    classpath.replace('path="bin"', 'path="new-bin"'),
  );
  assert.deepEqual(await prepare(), { kind: "eclipseReload" });
});

test("見えている出力の下に直接のリンクがある場合は確認を止める", async () => {
  const { prepare, session } = await fixture();
  const classes = join(session.cwd, "library/bin");
  await symlink(tmpdir(), classes, "dir");
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
});

test("出力ディレクトリーの奥にリンクがある場合は確認を止める", async () => {
  const { prepare, session } = await fixture();
  const classes = join(session.cwd, "library/bin/package");
  await mkdir(classes, { recursive: true });
  await symlink(tmpdir(), join(classes, "linked"), "dir");
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
});

test("個別のソース出力を確認画面に含める", async () => {
  const { plan } = await fixture({
    classpath: classpath.replace('path="src"', 'path="src" output="bin/main"'),
    effectiveSourceOutput: "bin/main",
  });
  const preview = await plan();
  assert.ok("outputs" in preview);
  assert.deepEqual(preview.outputs, ["library/bin", "library/bin/main"]);
});

const changes = ["disk", "view", "project", "connection", "output"] as const;
const moments = ["before", "after"] as const;
const modelCases = z.array(
  z.tuple([
    z.enum(moments),
    z.enum(changes),
    z.enum(["stale", "changedDuringBuild"]),
  ]),
);
let replay: z.infer<typeof modelCases>;
let unknownRetry: "unknown";

beforeAll(() => {
  const output = quintLines(
    "specs/JavaProjectBuild.qnt::JavaProjectBuild",
    'val normal = check("none")',
    "replayCases(normal.seen)",
    "unknownAfterView(normal.seen)",
  );
  unknownRetry = z.literal("unknown").parse(JSON.parse(output.pop() ?? ""));
  replay = modelCases.parse(JSON.parse(output.join("\n")));
  assert.equal(
    new Set(replay.map(([moment, change]) => `${moment}:${change}`)).size,
    9,
  );
});

test.each(
  moments.flatMap((moment) =>
    changes
      .filter((change) => moment === "before" || change !== "output")
      .map((change) => ({ moment, change })),
  ),
)("Quint の $moment / $change を再生する", async ({ moment, change }) => {
  const actual = replay.find(([at, kind]) => at === moment && kind === change);
  assert.ok(actual);
  const {
    plan,
    prepare,
    approve,
    connection,
    messages,
    release,
    request,
    session,
  } = await fixture({ holdBuild: moment === "after" });
  const preview = await plan();
  const running = moment === "after" ? approve(preview.token) : undefined;
  if (running) {
    await vi.waitFor(async () =>
      assert.equal(
        (await messages()).filter(
          ({ method }) => method === "java/buildProjects",
        ).length,
        1,
      ),
    );
    assert.deepEqual(await prepare(), { kind: "busy" });
    assert.deepEqual(await approve(preview.token), { kind: "stale" });
  }
  switch (change) {
    case "disk":
      await writeFile(join(session.cwd, path), source.replace("42", "13"));
      break;
    case "view":
      await request(
        "languageServerClose",
        session.id,
        connection.id,
        snapshot.view,
      );
      break;
    case "project":
      await writeFile(
        join(session.cwd, "library/.classpath"),
        classpath.replace('path="bin"', 'path="new-bin"'),
      );
      break;
    case "connection":
      await request("languageServerStop", session.id, connection.id);
      break;
    case "output":
      await mkdir(join(session.cwd, "library/bin"));
      await writeFile(
        join(session.cwd, "library/bin/keep.txt"),
        "work in progress",
      );
      break;
  }
  if (running) await release();
  assert.deepEqual(await (running ?? approve(preview.token)), {
    kind: actual[2],
  });
  assert.equal(
    (await messages()).filter(({ method }) => method === "java/buildProjects")
      .length,
    moment === "after" ? 1 : 0,
  );
});

test("確認後に作業ツリーを同名の別ディレクトリーに差し替えるとビルドしない", async () => {
  const { plan, approve, session, messages } = await fixture();
  const preview = await plan();
  await rename(session.cwd, session.cwd + ".original");
  await mkdir(session.cwd);
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test.each([
  [
    "Eclipse リンク",
    {
      description: project.replace(
        "</projectDescription>",
        "<linkedResources><link><name>bin</name><type>2</type><location>/outside</location></link></linkedResources></projectDescription>",
      ),
    },
    "eclipseLinks",
  ],
  [
    "Eclipse プロジェクト参照",
    {
      description: project.replace(
        "</projectDescription>",
        "<projects><project>Other</project></projects></projectDescription>",
      ),
    },
    "eclipseReferences",
  ],
  [
    "Java クラスパスのプロジェクト参照",
    {
      classpath: classpath.replace(
        "</classpath>",
        '<classpathentry kind="src" path="/Other"/></classpath>',
      ),
    },
    "eclipseReferences",
  ],
  [
    "追加ビルダー",
    {
      description: project.replace(
        "</buildSpec>",
        "<buildCommand><name>custom.builder</name></buildCommand></buildSpec>",
      ),
    },
    "eclipseBuilder",
  ],
  [
    "利用中の既定出力との食い違い",
    { effectiveOutput: "old-bin" },
    "eclipseReload",
  ],
  [
    "利用中のソース出力との食い違い",
    { effectiveSourceOutput: "old-bin" },
    "eclipseReload",
  ],
  ["利用中のプロジェクト参照", { effectiveEntryKind: 2 }, "eclipseReferences"],
  ["アノテーション処理", { annotations: "enabled" }, "eclipseAnnotations"],
  [
    "解決できないコンテナー",
    {
      classpath: classpath.replace(
        "org.eclipse.jdt.launching.JRE_CONTAINER",
        "custom.container",
      ),
    },
    "eclipseClasspath",
  ],
])("%sで確認を止め、ビルドを要求しない", async (_name, options, kind) => {
  const { prepare, messages } = await fixture(options);
  assert.deepEqual(await prepare(), { kind });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test("サーバーが完了を返さない場合は結果不明とし、同じ接続で再度実行しない", async () => {
  const { plan, prepare, approve, messages } = await fixture({
    dropBuild: true,
  });
  const preview = await plan();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const pending = approve(preview.token);
    await vi.waitFor(async () =>
      assert(
        (await messages()).some(
          ({ method }) => method === "java/buildProjects",
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(15_000);
    assert(
      !(await messages()).some(({ method }) => method === "$/cancelRequest"),
    );
    await vi.advanceTimersByTimeAsync(120_000);
    assert.deepEqual(await pending, { kind: "unknown" });
  } finally {
    vi.useRealTimers();
  }
  assert.deepEqual(await prepare(), { kind: "unknown" });
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  const journal = await messages();
  assert.equal(
    journal.filter(({ method }) => method === "java/buildProjects").length,
    1,
  );
  await vi.waitFor(async () =>
    assert.equal(
      (await messages()).filter(({ method }) => method === "$/cancelRequest")
        .length,
      1,
    ),
  );
});

test("JDT LS がプロジェクト読み込み前であることを返し、ビルド要求を送らない", async () => {
  const { prepare, messages } = await fixture({ notReady: true });
  assert.deepEqual(await prepare(), { kind: "eclipseLoading" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test.each([
  [
    "外部ホストの URI",
    { project: "file://host/library" },
    "projectUnavailable",
  ],
  ["壊れた XML", { description: "<projectDescription>" }, "projectUnavailable"],
  [
    "DTD を含む XML",
    { description: "<!DOCTYPE projectDescription>" + project },
    "projectUnavailable",
  ],
  [
    "上限を超えた設定",
    { description: project + " ".repeat(256 * 1024) },
    "projectUnavailable",
  ],
  [
    "Java ビルダーのない設定",
    {
      description:
        "<projectDescription><name>Library</name></projectDescription>",
    },
    "eclipseBuilder",
  ],
  [
    "既定の出力先のない設定",
    {
      classpath: classpath.replace(
        '<classpathentry kind="output" path="bin"/>',
        "",
      ),
    },
    "eclipseOutput",
  ],
  [
    "パスの区切りが曖昧な出力先",
    { classpath: classpath.replace('path="bin"', 'path="volume:bin"') },
    "eclipseOutput",
  ],
  [
    "変数で解決するクラスパス",
    { classpath: classpath.replace('kind="con"', 'kind="var"') },
    "eclipseClasspath",
  ],
  [
    "利用中のプロジェクト種別が Java 以外",
    { effectiveNature: "custom.nature" },
    "eclipseBuilder",
  ],
  [
    "利用中のクラスパスに不明な項目がある",
    { effectiveEntryKind: 4 },
    "eclipseClasspath",
  ],
] as const)("%sでは確認を開かない", async (_name, options, kind) => {
  const { prepare } = await fixture(options);
  assert.deepEqual(await prepare(), { kind });
});

test("照会中に別のサブプロジェクトへ解決が変わった場合は再確認を求める", async () => {
  const { plan, approve, messages } = await fixture({ remapProject: true });
  assert.deepEqual(await approve((await plan()).token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test("JDT が生成した出力にハードリンクができたら次のビルドを拒否する", async () => {
  const { prepare, plan, approve, session } = await fixture({
    effectiveLibrary: true,
    emitClass: true,
  });
  assert.deepEqual(await approve((await plan()).token), { kind: "succeeded" });
  const classes = join(session.cwd, "library/bin");
  const output = join(classes, "Calculator.class");
  await link(output, join(classes, "alias.class"));
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
  assert.deepEqual(
    await readFile(output),
    Buffer.from(calculatorClass, "base64"),
  );
});

test.each([
  ["未知の結果", { result: 9 }],
  ["RPC 内部エラー", { buildErrorCode: -32603 }],
] as const)(
  "%sを旧ビューが受け取ったあとも結果不明の接続で再実行しない",
  async (_name, options) => {
    const {
      plan,
      approve,
      prepare,
      release,
      request,
      session,
      connection,
      messages,
    } = await fixture({ ...options, holdBuild: true });
    const pending = approve((await plan()).token);
    await vi.waitFor(async () =>
      assert.equal(
        (await messages()).filter(
          ({ method }) => method === "java/buildProjects",
        ).length,
        1,
      ),
    );
    await request(
      "languageServerClose",
      session.id,
      connection.id,
      snapshot.view,
    );
    await release();
    assert.deepEqual(await pending, { kind: "changedDuringBuild" });
    const reopened = { ...snapshot, view: 2 };
    assert.equal(
      await request("languageServerSync", session.id, connection.id, reopened),
      "synced",
    );
    assert.deepEqual(await prepare(reopened), { kind: unknownRetry });
  },
);

test("既存の利用者ファイルがある出力先で最初のビルドを認めない", async () => {
  const { prepare, session } = await fixture();
  const output = join(session.cwd, "library/bin");
  await mkdir(output);
  await writeFile(join(output, "keep.txt"), "work in progress");
  assert.deepEqual(await prepare(), { kind: "eclipseExistingOutputs" });
  assert.equal(
    await readFile(join(output, "keep.txt"), "utf8"),
    "work in progress",
  );
});

test("出力が空であることを確認したあとに利用者ファイルが増えると実行しない", async () => {
  const { plan, approve, session, messages } = await fixture();
  const preview = await plan();
  const output = join(session.cwd, "library/bin");
  await mkdir(output);
  await writeFile(join(output, "keep.txt"), "work in progress");
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    await readFile(join(output, "keep.txt"), "utf8"),
    "work in progress",
  );
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test.each([
  "<triggers>clean,</triggers>",
  "<triggers/>",
  "<triggers> </triggers>",
])("実行条件が %s の Java ビルダーでは確認を開かない", async (triggers) => {
  const { prepare } = await fixture({
    description: project.replace(
      "</buildCommand>",
      triggers + "</buildCommand>",
    ),
  });
  assert.deepEqual(await prepare(), { kind: "eclipseBuilder" });
});

test("生成を確認した出力を明示再接続後も使え、外部変更された出力は保護する", async () => {
  const { prepare, plan, approve, reconnect, session, messages } =
    await fixture({ emitClass: true });
  assert.deepEqual(await approve((await plan()).token), { kind: "succeeded" });
  const next = await plan();
  await reconnect();
  assert.deepEqual(await approve(next.token), { kind: "stale" });
  assert.deepEqual(await approve((await plan()).token), { kind: "succeeded" });
  const received = await plan();
  const output = join(session.cwd, "library/bin/Calculator.class");
  await writeFile(output, "file from outside the build");
  assert.deepEqual(await approve(received.token), { kind: "stale" });
  assert.deepEqual(await prepare(), { kind: "eclipseExistingOutputs" });
  assert.equal(await readFile(output, "utf8"), "file from outside the build");
  assert.equal(
    (await messages()).filter(({ method }) => method === "java/buildProjects")
      .length,
    2,
  );
});

test.skipIf(!compilerAvailable)(
  "ドル記号を含むファイルから生成した別の型と内部型を次の増分ビルドで使える",
  async () => {
    const { plan, approve, release, session, messages } = await fixture({
      holdBuild: true,
    });
    const java = join(session.cwd, "library/src/example/Dollar$Name.java");
    await mkdir(join(session.cwd, "library/src/example"));
    await writeFile(
      java,
      "package example; public class Dollar$Name { static class Inner {} } class Neighbor {}",
    );
    const pending = approve((await plan()).token);
    await vi.waitFor(async () => {
      assert.ok(
        (await messages()).some(
          ({ method }) => method === "java/buildProjects",
        ),
      );
    });
    const output = join(session.cwd, "library/bin");
    execFileSync("javac", ["-proc:none", "-d", output, java]);
    for (const name of ["Dollar$Name", "Dollar$Name$Inner", "Neighbor"]) {
      await readFile(join(output, "example", `${name}.class`));
    }
    await release();
    assert.deepEqual(await pending, { kind: "succeeded" });
    assert.deepEqual(await approve((await plan()).token), {
      kind: "succeeded",
    });
    assert.equal(
      (await messages()).filter(({ method }) => method === "java/buildProjects")
        .length,
      2,
    );
  },
);

test("クラスのメタデータ読み取りで切断されたバイナリーと余分なバイトを拒否する", () => {
  const bytes = Buffer.from(calculatorClass, "base64");
  assert.deepEqual(eclipseClassSource(bytes), {
    internalName: "Calculator",
    sourceFile: "Calculator.java",
  });
  for (let size = 0; size < bytes.length; size++)
    assert.equal(eclipseClassSource(bytes.subarray(0, size)), undefined);
  assert.equal(
    eclipseClassSource(Buffer.concat([bytes, Buffer.from([0])])),
    undefined,
  );
});

test.skipIf(!compilerAvailable)(
  "JDK が出力した補助文字のクラス名と SourceFile を取り出せる",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "grove-jdt-class-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const java = join(directory, "𠮷.java");
    await writeFile(
      java,
      String.raw`package example; public class 𠮷 implements Runnable {
        static final String NUL = "\0";
        static final long COUNT = 40000000000L;
        static final double LIMIT = 1.5;
        public void run() { Runnable action = () -> {}; action.run(); }
      }`,
    );
    execFileSync("javac", [
      "-proc:none",
      "-encoding",
      "UTF-8",
      "-d",
      directory,
      java,
    ]);
    const bytes = await readFile(join(directory, "example/𠮷.class"));
    assert.deepEqual(eclipseClassSource(bytes), {
      internalName: "example/𠮷",
      sourceFile: "𠮷.java",
    });
    const firstSurrogate = bytes.indexOf(Buffer.from("eda182", "hex"));
    assert.ok(firstSurrogate >= 0);
    bytes[firstSurrogate + 1] = 0;
    assert.equal(eclipseClassSource(bytes), undefined);
  },
);

test("出力先に入れ子の Git メタデータがあるときは確認を拒否する", async () => {
  const { prepare, session } = await fixture();
  const output = join(session.cwd, "library/bin/.git");
  await mkdir(output, { recursive: true });
  await writeFile(join(output, "HEAD"), "ref: refs/heads/main");
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
  assert.equal(
    await readFile(join(output, "HEAD"), "utf8"),
    "ref: refs/heads/main",
  );
});

test("ソースを覆う出力先を拒否する", async () => {
  const { prepare } = await fixture({
    classpath: classpath.replace('path="bin"', 'path="src/classes"'),
  });
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
});

test("明示的なフィルターでコンパイル対象を確定できないソースを拒否する", async () => {
  const { prepare } = await fixture({
    classpath: classpath.replace(
      'path="src"',
      'path="src" excluding="Calculator.java"',
    ),
  });
  assert.deepEqual(await prepare(), { kind: "eclipseClasspath" });
});

test.each([
  ["テキストファイル", "keep.txt", Buffer.from("外部の作業")],
  [
    "対応する Java がないファイル",
    "Saved.class",
    Buffer.from("手元のバイナリー"),
  ],
  [
    "クラスの拡張子を付けたテキスト",
    "Calculator.class",
    Buffer.from("手元の変更"),
  ],
  [
    "クラスのヘッダーだけのファイル",
    "Calculator.class",
    Buffer.from("cafebabe0000003d0001", "hex"),
  ],
])(
  "ビルド中に外部から書かれた%sを次回の削除対象に含めない",
  async (_description, name, value) => {
    const { plan, prepare, approve, release, session, messages, reconnect } =
      await fixture({ holdBuild: true, emitClass: true });
    const pending = approve((await plan()).token);
    const output = join(session.cwd, "library/bin");
    await vi.waitFor(async () => {
      await readFile(join(output, "Calculator.class"));
    });
    const outside = join(output, name);
    await writeFile(outside, value);
    await release();
    await pending;
    await reconnect();
    assert.deepEqual(await prepare(), { kind: "eclipseExistingOutputs" });
    assert.deepEqual(await readFile(outside), value);
    assert.equal(
      (await messages()).filter(({ method }) => method === "java/buildProjects")
        .length,
      1,
    );
  },
);

test.each([
  {
    reason: "バイナリー名と出力パスが一致しない",
    outputPath: "package/Calculator.class",
    sourceFile: "Calculator.java",
  },
  {
    reason: "SourceFile に対応する Java ファイルがない",
    outputPath: "Calculator.class",
    sourceFile: "OtherClass.java",
  },
  {
    reason: "SourceFile と同名のディレクトリーしかない",
    outputPath: "Calculator.class",
    sourceFile: "OtherClass.java",
    sourceDirectory: "OtherClass.java",
  },
])(
  "$reason クラスがあると次のビルド確認を開かない",
  async ({ outputPath, sourceFile, sourceDirectory }) => {
    const { plan, prepare, approve, release, session } = await fixture({
      holdBuild: true,
      emitClass: true,
    });
    const sourceRoot = join(session.cwd, "library/src");
    await mkdir(join(sourceRoot, "package"));
    await writeFile(join(sourceRoot, "package/Calculator.java"), source);
    if (sourceDirectory) await mkdir(join(sourceRoot, sourceDirectory));
    const pending = approve((await plan()).token);
    const output = join(session.cwd, "library/bin");
    const bytes = await vi.waitFor(() =>
      readFile(join(output, "Calculator.class")),
    );
    const sourceFileIndex = bytes.indexOf("Calculator.java");
    assert.ok(sourceFileIndex >= 0);
    assert.equal(sourceFile.length, "Calculator.java".length);
    bytes.write(sourceFile, sourceFileIndex, "ascii");
    const destination = join(output, outputPath);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
    await release();
    assert.deepEqual(await pending, { kind: "succeeded" });
    assert.deepEqual(await prepare(), { kind: "eclipseExistingOutputs" });
  },
);

test("ソースと内容が同じリソースはクラスと一緒に次の増分ビルドで使える", async () => {
  const { plan, prepare, approve, release, session } = await fixture({
    holdBuild: true,
    emitClass: true,
  });
  await writeFile(
    join(session.cwd, "library/src/messages.properties"),
    "hello=こんにちは",
  );
  const pending = approve((await plan()).token);
  const output = join(session.cwd, "library/bin");
  await vi.waitFor(async () => {
    await readFile(join(output, "Calculator.class"));
  });
  await writeFile(join(output, "messages.properties"), "hello=こんにちは");
  await release();
  assert.deepEqual(await pending, { kind: "succeeded" });
  assert.equal((await prepare()).kind, "ready");
});

test("出力を作る直前に別の Java ファイルが増えると、承認を取り消す", async () => {
  const { plan, approve, session, messages } = await fixture();
  const preview = await plan();
  await writeFile(join(session.cwd, "library/src/New.java"), "class New {}");
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});

test("深すぎる出力先の走査を打ち切って作業先のロックを解放する", async () => {
  const { prepare, session } = await fixture();
  await mkdir(join(session.cwd, "library/bin", "deep/".repeat(65)), {
    recursive: true,
  });
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
});

test("ビルド中に画面を閉じても同じ接続で確認済みの生成物を再利用できる", async () => {
  const { plan, approve, prepare, release, request, session, connection } =
    await fixture({ holdBuild: true, emitClass: true });
  const pending = approve((await plan()).token);
  await vi.waitFor(() =>
    readFile(join(session.cwd, "library/bin/Calculator.class")),
  );
  await request(
    "languageServerClose",
    session.id,
    connection.id,
    snapshot.view,
  );
  await release();
  assert.deepEqual(await pending, { kind: "changedDuringBuild" });
  const reopened = { ...snapshot, view: 2 };
  assert.equal(
    await request("languageServerSync", session.id, connection.id, reopened),
    "synced",
  );
  const next = await prepare(reopened);
  assert.ok(next && typeof next === "object" && "token" in next);
});

test("ビルド中に Java を保存すると古い結果を表示せず次の保存版をビルドできる", async () => {
  const { plan, approve, prepare, release, request, session, connection } =
    await fixture({ holdBuild: true, emitClass: true });
  const pending = approve((await plan()).token);
  await vi.waitFor(() =>
    readFile(join(session.cwd, "library/bin/Calculator.class")),
  );
  const next = {
    ...snapshot,
    version: snapshot.version + 1,
    text: source.replace("42", "43"),
  };
  await writeFile(join(session.cwd, path), next.text);
  assert.equal(
    await request("languageServerSync", session.id, connection.id, next),
    "synced",
  );
  await release();
  assert.deepEqual(await pending, { kind: "changedDuringBuild" });
  const preview = await prepare(next);
  assert.ok(
    preview && typeof preview === "object" && "token" in preview,
    JSON.stringify(preview),
  );
  assert.deepEqual(await approve(preview.token), { kind: "succeeded" });
});

test("選択していないソースルートの除外設定もビルド前に検査する", async () => {
  const { prepare, session } = await fixture({
    classpath: classpath.replace(
      "</classpath>",
      '<classpathentry kind="src" path="generated" excluding="Skip.java"/></classpath>',
    ),
  });
  await mkdir(join(session.cwd, "library/generated"));
  assert.deepEqual(await prepare(), { kind: "eclipseClasspath" });
});

test.each([false, true])(
  "エディターの上限を超えるリソースのコピーを照合する（応答前の編集 %s）",
  async (edit) => {
    const { plan, prepare, approve, release, session } = await fixture({
      holdBuild: true,
      emitClass: true,
    });
    const original = join(session.cwd, "library/src/asset.bin");
    const bytes = Buffer.alloc(9 * 1024 * 1024, 7);
    await writeFile(original, bytes);
    const pending = approve((await plan()).token);
    await vi.waitFor(() =>
      readFile(join(session.cwd, "library/bin/Calculator.class")),
    );
    await writeFile(join(session.cwd, "library/bin/asset.bin"), bytes);
    if (edit) await writeFile(original, "replacement");
    await release();
    assert.deepEqual(await pending, {
      kind: edit ? "changedDuringBuild" : "succeeded",
    });
    assert.equal((await prepare()).kind, "ready");
  },
);

test("ソースルートのリソースだけで64 MiBを超える場合は空の出力先でも理由を示す", async () => {
  const { session, prepare } = await fixture();
  const ignored = join(session.cwd, "library/src/legacy.class");
  await writeFile(ignored, "");
  await truncate(ignored, 65 * 1024 * 1024);
  assert.equal((await prepare()).kind, "ready");
  const file = join(session.cwd, "library/src/asset.bin");
  await writeFile(file, "");
  await truncate(file, 64 * 1024 * 1024 + 1);
  assert.deepEqual(await prepare(), { kind: "eclipseResources" });
});

test("別のルートの入力が見つからないときはビルドしない", async () => {
  const { prepare } = await fixture({
    classpath: classpath.replace(
      "</classpath>",
      '<classpathentry kind="src" path="generated"/></classpath>',
    ),
  });
  assert.deepEqual(await prepare(), { kind: "eclipseOutput" });
});

test.each([
  ["不明な定数プール項目", 10, "ff"],
  ["定数プールの範囲外を指す this_class", "this", "ffff"],
  ["通常クラスに親クラスがない", "parent", "0000"],
  ["Java 1.0 より前の版", 6, "002c"],
  ["予約済みのマイナー版", 4, "0001"],
  ["不正な SourceFile の長さ", -6, "00000001"],
  ["SourceFile の名前の参照先がない", -2, "ffff"],
] as const)(
  "クラスの構造が不正なら生成物と認めない（%s）",
  (_, position, hex) => {
    const bytes = Buffer.from(calculatorClass, "base64");
    const header = bytes.indexOf(Buffer.from("0020000800020000", "hex"));
    assert.ok(header > 0);
    const offset =
      typeof position === "string"
        ? header + (position === "this" ? 2 : 4)
        : position < 0
          ? bytes.length + position
          : position;
    bytes.write(hex, offset, "hex");
    assert.equal(eclipseClassSource(bytes), undefined);
  },
);

test.each(["c181", "e08081", "f0808080", "00"])(
  "SourceFile に変則 UTF-8 にないバイト列 %s があれば出力を拒否する",
  (hex) => {
    const bytes = Buffer.from(calculatorClass, "base64");
    const offset = bytes.indexOf("Calculator.java");
    assert.ok(offset > 0);
    bytes.write(hex, offset, "hex");
    assert.equal(eclipseClassSource(bytes), undefined);
  },
);

test("確認中に別の Java ファイルが同じパスで更新されたらビルドしない", async () => {
  const { plan, approve, session, messages } = await fixture();
  const other = join(session.cwd, "library/src/Other.java");
  await writeFile(other, "class Other {}");
  const preview = await plan();
  await writeFile(other, "class Other { int count; }");
  assert.deepEqual(await approve(preview.token), { kind: "stale" });
  assert.equal(
    (await messages()).some(({ method }) => method === "java/buildProjects"),
    false,
  );
});
