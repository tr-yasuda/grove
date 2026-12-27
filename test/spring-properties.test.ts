import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, expect, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const application =
  "server/src/main/resources/config/application-dev.properties";
const generated =
  "server/target/classes/META-INF/spring-configuration-metadata.json";

async function fixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-spring-properties-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  const service = new Service(join(root, "profile.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  await mkdir(join(repo, dirname(application)), { recursive: true });
  await writeFile(join(repo, application), "demo.timeout=10s\n");
  await writeFile(join(repo, "server/pom.xml"), "<project/>");
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "Spring Boot 設定");
  const write = async (path: string, text: string) => {
    const file = join(session.cwd, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  };
  const request = (path = application) =>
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
      "readSpringConfiguration",
      [session.id, path],
    );
  return { root, session, write, request };
}

test("セッションの生成済みメタデータから設定のキー、型、説明を取得する", async (context) => {
  const { write, request } = await fixture(context);
  await write(
    generated,
    JSON.stringify({
      properties: [
        {
          name: "demo.timeout",
          type: "java.time.Duration",
          description: "Connection timeout.",
        },
      ],
    }),
  );
  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [
      {
        name: "demo.timeout",
        type: "java.time.Duration",
        description: "Connection timeout.",
      },
    ],
  });
});

test("追加メタデータで説明と廃止情報を更新し、宣言済みの値だけを候補にする", async (context) => {
  const { write, request } = await fixture(context);
  await write(
    generated,
    JSON.stringify({
      properties: [
        {
          name: "demo.mode",
          type: "java.lang.String",
          description: "Old.",
          defaultValue: "private-default",
        },
        { name: "demo.removed", type: "boolean" },
        {
          name: "demo.password",
          type: "java.lang.String",
          defaultValue: "private-default",
        },
        { name: "demo.clientSecret", type: "java.lang.String" },
      ],
      hints: [
        {
          name: "demo.mode",
          values: [{ value: "fast", description: "Old detail." }],
        },
      ],
    }),
  );
  await write(
    "server/src/main/resources/META-INF/additional-spring-configuration-metadata.json",
    JSON.stringify({
      properties: [
        {
          name: "demo.mode",
          type: "java.lang.Integer",
          description: "Current mode.",
          deprecation: {
            level: "warning",
            replacement: "demo.strategy",
            reason: "Renamed.",
            since: "2.0",
          },
        },
        { name: "demo.strategy", type: "java.lang.String" },
      ],
      hints: [
        {
          name: "demo.mode",
          values: [
            { value: "fast", description: "Fast strategy." },
            { value: "reliable" },
          ],
          providers: [
            {
              name: "spring-bean-reference",
              parameters: { target: "Example" },
            },
          ],
        },
        { name: "demo.password", values: [{ value: "private-hint" }] },
        {
          name: "demo.clientSecret",
          values: [{ value: "private-camel-hint" }],
        },
      ],
      ignored: { properties: [{ name: "demo.removed" }] },
    }),
  );
  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [
      {
        name: "demo.mode",
        type: "java.lang.String",
        description: "Current mode.",
        deprecation: {
          level: "warning",
          replacement: "demo.strategy",
          reason: "Renamed.",
          since: "2.0",
        },
        values: [
          { value: "fast", description: "Fast strategy." },
          { value: "reliable" },
        ],
      },
      { name: "demo.password", type: "java.lang.String" },
      { name: "demo.clientSecret", type: "java.lang.String" },
      { name: "demo.strategy", type: "java.lang.String" },
    ],
  });
});

test("プロファイル別の設定では同じ Gradle モジュールの新しい宣言だけを読む", async (context) => {
  const { write, request } = await fixture(context);
  const application = "worker/config/application-local.properties";
  const metadata = (name: string) => JSON.stringify({ properties: [{ name }] });
  await write(application, "demo.token=private-existing\n");
  await write("worker/build.gradle.kts", "// 読み取るのは存在のみ");
  await write(
    "META-INF/spring-configuration-metadata.json",
    metadata("root.unrelated"),
  );
  await write(generated, metadata("maven.unrelated"));
  await write(
    "worker/target/classes/META-INF/spring-configuration-metadata.json",
    metadata("worker.old-maven"),
  );
  const unmarkedApplication =
    "unmarked/src/main/resources/application.properties";
  await write(unmarkedApplication, "");
  await expect(request(unmarkedApplication)).resolves.toEqual({
    kind: "missing",
  });
  const workerGenerated =
    "worker/build/classes/java/main/META-INF/spring-configuration-metadata.json";
  await write(workerGenerated, metadata("worker.first"));
  await expect(request(application)).resolves.toEqual({
    kind: "ready",
    properties: [{ name: "worker.first" }],
  });
  await write(workerGenerated, metadata("worker.updated"));
  await expect(request(application)).resolves.toEqual({
    kind: "ready",
    properties: [{ name: "worker.updated" }],
  });
  await write(workerGenerated, "broken JSON");
  await expect(request(application)).resolves.toEqual({ kind: "unavailable" });
});

test("同じモジュールの通常宣言を読み、テスト用の宣言はテスト時だけ重ねる", async (context) => {
  const { write, request } = await fixture(context);
  const testApplication = "server/src/test/resources/application.properties";
  await write(testApplication, "");
  await write(
    "server/src/main/resources/META-INF/spring-configuration-metadata.json",
    JSON.stringify({
      properties: [{ name: "server.mode", description: "Main mode." }],
    }),
  );
  await write(
    "server/target/test-classes/META-INF/spring-configuration-metadata.json",
    JSON.stringify({ properties: [{ name: "test.remote" }] }),
  );

  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [{ name: "server.mode", description: "Main mode." }],
  });
  await expect(request(testApplication)).resolves.toEqual({
    kind: "ready",
    properties: [
      { name: "server.mode", description: "Main mode." },
      { name: "test.remote" },
    ],
  });
});

test("埋め込みオブジェクトの値ヒントは静的な候補にせず、他の宣言は使える", async (context) => {
  const { write, request } = await fixture(context);
  await write(
    generated,
    JSON.stringify({
      properties: [
        { name: "demo.retries" },
        { name: "demo.mode", deprecated: true },
      ],
      hints: [
        {
          name: "demo.retries",
          values: [{ value: { count: 10 } }, { value: 3 }],
        },
      ],
    }),
  );
  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [
      { name: "demo.retries", values: [{ value: "3" }] },
      { name: "demo.mode", deprecation: { level: "warning" } },
    ],
  });
});

test("作業ツリーのメタデータがリンクに変わってもリンク先を候補にしない", async (context) => {
  const { root, session, request } = await fixture(context);
  const outside = join(root, "outside.json");
  const link = join(session.cwd, generated);
  await mkdir(dirname(link), { recursive: true });
  await writeFile(
    outside,
    JSON.stringify({ properties: [{ name: "outside.key" }] }),
  );
  await symlink(outside, link);
  await expect(request()).resolves.toEqual({ kind: "unavailable" });
});

test("整数と小数を JSON の表記のまま補完する", async (context) => {
  const { write, request } = await fixture(context);
  await write(
    generated,
    '{"properties":[{"name":"demo.limit"}],"hints":[{"name":"demo.limit","values":[{"value":9007199254740993},{"value":1.0000000000000001},{"value":0.1234567890123456789},{"value":[1,9007199254740993]}]}]}',
  );
  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [
      {
        name: "demo.limit",
        values: [
          { value: "9007199254740993" },
          { value: "1.0000000000000001" },
          { value: "0.1234567890123456789" },
          { value: ["1", "9007199254740993"] },
        ],
      },
    ],
  });
});

test("モジュール直下の追加メタデータで生成済みの説明と除外を更新する", async (context) => {
  const { write, request } = await fixture(context);
  await write(
    generated,
    JSON.stringify({
      properties: [
        { name: "demo.mode", description: "Old description." },
        { name: "demo.legacy" },
      ],
    }),
  );
  await write(
    "server/META-INF/additional-spring-configuration-metadata.json",
    JSON.stringify({
      properties: [{ name: "demo.mode", description: "Current description." }],
      ignored: { properties: [{ name: "demo.legacy" }] },
    }),
  );
  const testApplication = "server/src/test/resources/application.properties";
  await write(testApplication, "");
  await write(
    "server/target/test-classes/META-INF/spring-configuration-metadata.json",
    JSON.stringify({ properties: [{ name: "demo.legacy" }] }),
  );
  await expect(request(testApplication)).resolves.toEqual({
    kind: "ready",
    properties: [{ name: "demo.mode", description: "Current description." }],
  });
  await expect(request()).resolves.toEqual({
    kind: "ready",
    properties: [{ name: "demo.mode", description: "Current description." }],
  });
});
