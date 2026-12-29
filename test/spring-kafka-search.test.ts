import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const originPath = "one/src/main/java/Producer.java";
const targetPath = "one/src/main/java/Listener.java";
const otherModule = "two/src/main/java/Other.java";
const testSource = "one/src/test/java/Fixture.java";
const producer = `import org.springframework.kafka.core.KafkaTemplate;
class Producer {
  void publish(KafkaTemplate<String, String> target) {
    target.send("orders.created", "payload");
  }
}
`;
function listener(type: string) {
  return `import org.springframework.kafka.annotation.KafkaListener;
class ${type} {
  @KafkaListener(topics = "orders.created") void handle(String event) {}
  @KafkaListener(topicPattern = "orders.*") void unresolved(String event) {}
}
`;
}

async function withRepository(
  operation: (
    service: Service,
    session: { id: string; cwd: string },
  ) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-kafka-scope-"));
  const repository = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    for (const [path, source] of [
      [originPath, producer],
      [targetPath, listener("Listener")],
      [otherModule, listener("Other")],
      [testSource, listener("Fixture")],
    ]) {
      await mkdir(dirname(join(repository, path)), { recursive: true });
      await writeFile(join(repository, path), source);
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.create(repository, "Kafka");
    await operation(service, session);
  } finally {
    await service.shutdown();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}

test.skipIf(!jdkCompilerAvailable())(
  "同一ルートの候補を開ける版と、他の Java ファイルの変更で無効な版を判定する",
  async () => {
    await withRepository(async ({ api }, { id, cwd }) => {
      const result = await api.springKafkaTopics(
        id,
        originPath,
        crypto.randomUUID(),
        producer,
      );
      expect(result.kind).toBe("topics");
      if (result.kind !== "topics") throw Error("検索結果がありません。");
      expect(
        result.candidates.map(({ path, line, column }) => ({
          path,
          line,
          column,
        })),
      ).toEqual([{ path: targetPath, line: 3, column: 27 }]);
      const { path, line, column, version } = result.candidates[0];
      const open = {
        session: id,
        path,
        line,
        column,
        version,
        javaSnapshot: result.javaSnapshot,
      };
      await writeFile(
        join(cwd, otherModule),
        `// 別のモジュール\n${listener("Other")}`,
      );
      expect(await api.readWorktreeLocation(open)).toEqual({
        content: listener("Listener"),
      });
      await writeFile(join(cwd, "one/src/main/java/New.java"), listener("New"));
      expect(await api.readWorktreeLocation(open)).toBeUndefined();
      const updated = await api.springKafkaTopics(
        id,
        originPath,
        crypto.randomUUID(),
        producer,
      );
      expect(updated.kind).toBe("topics");
      if (updated.kind !== "topics") throw Error("再検索結果がありません。");
      expect(updated.candidates.map(({ path }) => path)).toEqual([
        targetPath,
        "one/src/main/java/New.java",
      ]);
    });
  },
);

test("保存版が違う場合とファイルを読み切れない場合、候補の代わりに原因を返す", async () => {
  await withRepository(async ({ api }, { id, cwd }) => {
    const search = (path: string, source: string) =>
      api.springKafkaTopics(id, path, crypto.randomUUID(), source);
    expect(await search("Producer.java", producer)).toEqual({
      kind: "outsideJavaRoots",
    });
    expect(
      await search(originPath, producer.replace("payload", "draft")),
    ).toEqual({ kind: "sourceChanged" });
    expect(await search(originPath, "📦".repeat(131_073))).toEqual({
      kind: "tooLarge",
    });
    expect(await search("gone/src/main/java/Producer.java", producer)).toEqual({
      kind: "projectMissingDirectory",
    });
    await writeFile(join(cwd, targetPath), " ".repeat(512 * 1024 + 1));
    expect(await search(originPath, producer)).toEqual({ kind: "incomplete" });
  });
});

test.skipIf(!jdkCompilerAvailable())(
  "解析枠は中止した要求が終了するまで保持し、別セッションから取消できない",
  async () => {
    await withRepository(async (service, { id }) => {
      const request = crypto.randomUUID();
      const cancelled = crypto.randomUUID();
      const launch = (requestId: string) =>
        service.api.springKafkaTopics(id, originPath, requestId, producer);
      const first = launch(request);
      expect(await launch(request)).toEqual({ kind: "busy" });
      service.api.cancelSpringKafkaTopics("other-session", request);
      const second = launch(cancelled);
      service.api.cancelSpringKafkaTopics(id, cancelled);
      expect(await launch(crypto.randomUUID())).toEqual({ kind: "busy" });
      expect(await second).toEqual({ kind: "cancelled" });
      expect((await first).kind).toBe("topics");

      const renderer = launch(crypto.randomUUID());
      service.cancelSpringKafkaTopics();
      expect(await renderer).toEqual({ kind: "cancelled" });

      const last = launch(crypto.randomUUID());
      await service.shutdown();
      expect(await last).toEqual({ kind: "cancelled" });
      expect(await launch(crypto.randomUUID())).toEqual({ kind: "cancelled" });
    });
  },
);

test.skipIf(!jdkCompilerAvailable())(
  "受信側の明示トピックを送信に結び、構文エラーのある検索範囲を拒否する",
  async () => {
    await withRepository(async ({ api }, { id, cwd }) => {
      const search = () =>
        api.springKafkaTopics(
          id,
          targetPath,
          crypto.randomUUID(),
          listener("Listener"),
        );
      const result = await search();
      expect(result.kind).toBe("topics");
      if (result.kind !== "topics") throw Error("受信の検索結果がありません。");
      expect(result.origins.map(({ topic }) => topic)).toEqual([
        "orders.created",
        undefined,
      ]);
      expect(result.candidates.map(({ path }) => path)).toEqual([originPath]);
      await writeFile(join(cwd, originPath), "class Producer { void broken( }");
      expect(await search()).toEqual({ kind: "syntax" });
    });
  },
);

test("作業ツリーの場所が変わったときは検索を拒否する", async () => {
  await withRepository(async ({ api }, { id, cwd }) => {
    await rename(cwd, cwd + "-moved");
    await expect(
      api.springKafkaTopics(id, originPath, crypto.randomUUID(), producer),
    ).rejects.toThrow(/作業ツリー|ENOENT/);
  });
});
