import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { Service } from "../src/service.ts";
import { waitForStep } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const path = "app/src/main/java/example/Consumer.java";
const source = `package example;
import jakarta.inject.Inject;
import jakarta.enterprise.context.Dependent;
interface Catalog {}
@Dependent class Live implements Catalog {}
class Consumer { @Inject Catalog catalog; }
`;
const offset = source.indexOf("Catalog catalog");
const preparationTimeoutMs = 1500;

async function fixture(context: TestContext) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-cdi-worktree-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
      service.store.db.close();
    } finally {
      vi.unstubAllEnvs();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const repo = join(scratch, "repo");
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), source);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const first = await service.create(repo, "First");
  const find = (session: string, requestId = crypto.randomUUID()) =>
    service.api.searchCdiInjection(session, path, requestId, source, offset);
  return { service, repo, first, find };
}

it.skipIf(!jdkCompilerAvailable())(
  "待機中に取り消した CDI の検索は別の作業先と終了処理を待たせない",
  async (context) => {
    const { service, repo, first, find } = await fixture(context);
    const second = await service.create(repo, "Second");
    const ready = deferred<void>();
    const release = deferred<void>();
    const holder = withWorktreeLock(first.cwd, async () => {
      ready.resolve();
      await release.promise;
    });
    try {
      await waitForStep(
        ready.promise,
        "作業ツリーを保持する",
        preparationTimeoutMs,
      );
      const firstRequest = crypto.randomUUID();
      const secondRequest = crypto.randomUUID();
      const firstPending = find(first.id, firstRequest);
      expect(await find(first.id, firstRequest)).toEqual({ kind: "busy" });
      const pending = [firstPending, find(first.id, secondRequest)];
      service.api.cancelCdiInjection(second.id, firstRequest);
      expect(await find(second.id)).toEqual({ kind: "busy" });
      service.api.cancelCdiInjection(first.id, firstRequest);
      service.api.cancelCdiInjection(first.id, secondRequest);
      await expect(
        waitForStep(
          Promise.all(pending),
          "待機中の検索を取り消す",
          preparationTimeoutMs,
        ),
      ).resolves.toEqual([{ kind: "cancelled" }, { kind: "cancelled" }]);
      expect(await find(second.id)).toMatchObject({
        kind: "matches",
        candidates: [{ name: "example.Live", path }],
      });

      const cancelledAtExit = find(first.id);
      await waitForStep(
        service.shutdown(),
        "検索を取り消してサービスを終了する",
        preparationTimeoutMs,
      );
      expect(await cancelledAtExit).toEqual({ kind: "cancelled" });
      expect(await find(second.id)).toEqual({ kind: "cancelled" });
    } finally {
      release.resolve();
      await holder;
    }
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "候補のファイルに変更がなくても Vetoed パッケージ追加後の移動を止める",
  async (context) => {
    const { service, first, find } = await fixture(context);
    const found = await find(first.id);
    expect(found.kind).toBe("matches");
    if (found.kind !== "matches") throw Error("候補がありません。");
    const [candidate] = found.candidates;
    const { line, column, version } = candidate;
    const location = {
      session: first.id,
      path,
      line,
      column,
      version,
      javaSnapshot: found.javaSnapshot,
    };
    expect(await service.api.readWorktreeLocation(location)).toMatchObject({
      content: source,
    });
    const vetoPath = join(first.cwd, dirname(path), "package-info.java");
    await writeFile(
      vetoPath,
      "@jakarta.enterprise.inject.Vetoed package example;\n",
    );
    expect(await service.api.readWorktreeLocation(location)).toBeUndefined();
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "Vetoed を追加した作業ツリーを検索すると Bean クラスが候補から外れる",
  async (context) => {
    const { first, find } = await fixture(context);
    await writeFile(
      join(first.cwd, dirname(path), "package-info.java"),
      "@jakarta.enterprise.inject.Vetoed package example;\n",
    );
    expect(await find(first.id)).toMatchObject({
      kind: "matches",
      candidates: [],
    });
  },
);

it("範囲外、現在の本文を読めない場合、外部で変わった場合を区別する", async (context) => {
  const { service, first, find } = await fixture(context);
  const request = (inputPath: string, text: string) =>
    service.api.searchCdiInjection(
      first.id,
      inputPath,
      crypto.randomUUID(),
      text,
      offset,
    );
  expect(
    await request("app/src/test/java/example/Consumer.java", source),
  ).toEqual({ kind: "outsideRoot" });
  expect(await request("missing/src/main/java/Consumer.java", source)).toEqual({
    kind: "projectMissingDirectory",
  });
  expect(await request(path, "界".repeat(180_000))).toEqual({
    kind: "tooLarge",
  });
  await writeFile(join(first.cwd, path), source + "// external edit\n");
  expect(await find(first.id)).toEqual({ kind: "sourceChanged" });
  await writeFile(join(first.cwd, path), new Uint8Array([0]));
  expect(await find(first.id)).toEqual({ kind: "incomplete" });
});
