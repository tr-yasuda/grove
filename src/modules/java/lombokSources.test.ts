import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";
import { Service } from "../../service.ts";
import { fileTextVersion } from "../editor/location.ts";
import { readLombokJar, runDelombok } from "./lombokProcess.ts";
import { javaRuntime } from "./runTarget.ts";

vi.mock("./lombokProcess.ts", { spy: true });
vi.mock("./runTarget.ts", { spy: true });

const path = "src/Product.java";
const original = "class Product {}\n";
const config = "config.stopBubbling = true\n";
const approvedJar = Buffer.from("test fixture");
const executable = "/verified/jdk/bin/java";
let service: Service;
let directory: string;
let session: string;
let worktree: string;
const expand = (
  requestId = crypto.randomUUID(),
  content = original,
  version = fileTextVersion(original),
) => service.api.lombokSource(session, path, requestId, content, version);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "grove-lombok-service-"));
  vi.stubEnv("ADE_WORKTREES", join(directory, "worktrees"));
  const repository = join(directory, "repository");
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, path), original);
  await writeFile(join(repository, "lombok.config"), config);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  service = new Service(":memory:", () => {});
  session = (await service.create(repository, "Lombok")).id;
  worktree = service.store.get(session).cwd;
  vi.mocked(readLombokJar).mockResolvedValue({
    kind: "verified",
    bytes: approvedJar,
    version: "1.18.48",
  });
  vi.mocked(javaRuntime).mockReturnValue({
    executable,
    version: "21",
    identity: "jdk",
  });
  vi.mocked(runDelombok).mockResolvedValue({ kind: "output", stdout: "" });
});
afterEach(async () => {
  await service.shutdown();
  service.store.db.close();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { force: true, recursive: true });
});

it("保存版、本文の UTF-8 容量、セッションの状態を検査してから Lombok を起動する", async () => {
  expect(await expand(crypto.randomUUID(), "é".repeat(256 * 1024 + 1))).toEqual(
    { kind: "tooLarge" },
  );
  expect(
    await expand(
      crypto.randomUUID(),
      original,
      fileTextVersion("before update"),
    ),
  ).toEqual({ kind: "changed" });
  await service.api.archive(session, true);
  expect(await expand()).toEqual({ kind: "changed" });
  expect(readLombokJar).not.toHaveBeenCalled();
  expect(runDelombok).not.toHaveBeenCalled();
});

it("作業ツリーと設定を維持し、出力がないときだけ変更なしを返す", async () => {
  let staged:
    | {
        directory: string;
        executable: string;
        path: string;
        source: string;
        config: string;
        stopFile: string;
        jar: Buffer;
      }
    | undefined;
  vi.mocked(runDelombok).mockImplementationOnce(async (java, staging, file) => {
    staged = {
      directory: staging,
      executable: java,
      path: file,
      source: await readFile(join(staging, file), "utf8"),
      config: await readFile(join(staging, "tree/lombok.config"), "utf8"),
      stopFile: await readFile(join(staging, "lombok.config"), "utf8"),
      jar: await readFile(join(staging, "lombok.jar")),
    };
    return { kind: "output", stdout: "" };
  });
  expect(await expand(crypto.randomUUID(), `\uFEFF${original}`)).toEqual({
    kind: "unchanged",
    lombokVersion: "1.18.48",
    javaVersion: "21",
  });
  expect(staged).toMatchObject({
    executable,
    path: "tree/src/Product.java",
    source: original,
    config,
    stopFile: config,
    jar: approvedJar,
  });
  await expect(stat(staged?.directory ?? "")).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await readFile(join(worktree, path), "utf8")).toBe(original);
  expect(await readFile(join(worktree, "lombok.config"), "utf8")).toBe(config);
});

it("実行中に近くへ設定が追加された場合は古い生成結果を表示しない", async () => {
  vi.mocked(runDelombok).mockImplementationOnce(async () => {
    await writeFile(
      join(worktree, "src/lombok.config"),
      "lombok.accessors.fluent = true\n",
    );
    return {
      kind: "output",
      stdout: "class Product { int getValue() { return 1; } }",
    };
  });
  expect(await expand()).toEqual({ kind: "changed" });
});

it("生成中に保存ファイルが削除された場合は開き直す結果を返す", async () => {
  vi.mocked(runDelombok).mockImplementationOnce(async () => {
    await rm(join(worktree, path));
    return { kind: "output", stdout: "class Product {}" };
  });
  expect(await expand()).toEqual({ kind: "changed" });
});

it("Jar が未設定、JDK がない、設定を継承できない、診断がある場合の結果を区別する", async () => {
  vi.mocked(readLombokJar).mockResolvedValueOnce({
    kind: "jarMissing",
    version: "1.18.48",
  });
  expect(await expand()).toEqual({ kind: "jarMissing", version: "1.18.48" });
  vi.mocked(javaRuntime).mockReturnValueOnce(undefined);
  expect(await expand()).toEqual({ kind: "jdk" });
  vi.mocked(javaRuntime).mockReturnValueOnce({
    executable: join(worktree, "java"),
    version: "21",
    identity: "",
  });
  expect(await expand()).toEqual({ kind: "jdk" });
  vi.mocked(runDelombok).mockResolvedValueOnce({ kind: "diagnostics" });
  expect(await expand()).toEqual({ kind: "diagnostics" });
  await writeFile(
    join(worktree, "src/lombok.config"),
    "import ../other.config\n",
  );
  expect(await expand()).toEqual({ kind: "configImport" });
  expect(runDelombok).toHaveBeenCalledTimes(1);
  await rm(join(worktree, "src/lombok.config"));
  vi.mocked(runDelombok).mockRejectedValueOnce(Error("runner unavailable"));
  expect(await expand()).toEqual({ kind: "failed" });
});

it("重複要求と同時実行上限を拒否し、取り消した実行が終了するまで実行枠を保持する", async () => {
  const finish = deferred<void>();
  vi.mocked(runDelombok)
    .mockImplementationOnce(async (_java, _staging, _file, signal) => {
      await finish.promise;
      signal.throwIfAborted();
      return { kind: "output", stdout: "old" };
    })
    .mockImplementationOnce(async () => {
      await finish.promise;
      return { kind: "output", stdout: "new" };
    });
  const firstId = crypto.randomUUID();
  const first = expand(firstId);
  try {
    await vi.waitFor(() => expect(runDelombok).toHaveBeenCalledTimes(1));
    const second = expand();
    await vi.waitFor(() => expect(runDelombok).toHaveBeenCalledTimes(2));
    expect(await expand(firstId)).toEqual({ kind: "busy" });
    service.api.cancelLombokSource(firstId);
    expect(await expand()).toEqual({ kind: "busy" });
    service.cancelLombokSources();
    finish.resolve();
    expect(await first).toEqual({ kind: "cancelled" });
    expect(await second).toEqual({ kind: "cancelled" });
  } finally {
    finish.resolve();
  }
  expect(await expand()).toEqual({
    kind: "unchanged",
    lombokVersion: "1.18.48",
    javaVersion: "21",
  });
  await service.shutdown();
  expect(await expand()).toEqual({ kind: "cancelled" });
});

it("Grove の終了は実行中の JVM と一時領域の片付けを待つ", async () => {
  const finish = deferred<void>();
  vi.mocked(runDelombok).mockImplementationOnce(async () => {
    await finish.promise;
    return { kind: "output", stdout: "should be discarded" };
  });
  const request = expand();
  try {
    await vi.waitFor(() => expect(runDelombok).toHaveBeenCalledOnce());
    const shutdown = service.shutdown().then(() => "finished");
    expect(await Promise.race([shutdown, expand()])).toEqual({
      kind: "cancelled",
    });
    const staging = vi.mocked(runDelombok).mock.calls[0][1];
    expect((await stat(staging)).isDirectory()).toBe(true);
    finish.resolve();
    expect(await shutdown).toBe("finished");
    expect(await request).toEqual({ kind: "cancelled" });
    await expect(stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    finish.resolve();
  }
});
