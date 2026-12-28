import { EventEmitter } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { kustomizeSandbox, renderKustomize } from "./kustomizeSandbox.ts";

vi.mock("node:fs/promises", { spy: true });
vi.mock("node:child_process", { spy: true });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const sandbox = { kubectl: "/trusted/kubectl", bubblewrap: "/trusted/bwrap" };

function fakeProcess() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const input = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdio: [null, stdout, stderr, input],
    kill: vi.fn(() => true),
  });
  vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcess);
  return { proc, input, stdout, stderr };
}

it.runIf(process.platform === "linux")(
  "依存ツールは絶対パスから探し、作業ツリーと元のリポジトリを参照する候補を採用しない",
  async () => {
    vi.stubEnv("PATH", ".:/session/bin:/broken:/link:/dir:/denied:/trusted");
    vi.mocked(realpath).mockImplementation(async (path) => {
      const text = path.toString();
      if (text.startsWith("/broken/")) throw Error("a missing path");
      return text.startsWith("/link/")
        ? text.replace("/link/", "/repo/")
        : text;
    });
    vi.mocked(stat).mockImplementation(
      async (path) =>
        ({ isFile: () => !path.toString().startsWith("/dir/") }) as Awaited<
          ReturnType<typeof stat>
        >,
    );
    vi.mocked(access).mockImplementation(async (path) => {
      if (path.toString().startsWith("/denied/"))
        throw Error("Permission denied");
    });
    expect(await kustomizeSandbox(["/session", "/repo"])).toEqual(sandbox);
    vi.stubEnv("PATH", ".:/session/bin:/broken");
    expect(await kustomizeSandbox(["/session", "/repo"])).toBeUndefined();
  },
);

it("環境変数とホストパスを渡さず、選んだファイルの内容を読み取り専用の入力にする", async () => {
  const { proc, input, stdout } = fakeProcess();
  const incoming: Buffer[] = [];
  input.on("data", (bytes: Buffer) => incoming.push(bytes));
  const manifest = Buffer.from("manifest\n");
  const settings = Buffer.from("resources: []\n");
  const output = renderKustomize(
    sandbox,
    [{ path: "overlay/kustomization.yaml", bytes: settings }],
    "overlay",
    new AbortController().signal,
  );
  expect(spawn).toHaveBeenCalledWith(
    "/trusted/bwrap",
    [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--ro-bind",
      "/trusted/kubectl",
      "/kubectl",
      "--tmpfs",
      "/tmp",
      "--setenv",
      "HOME",
      "/tmp",
      "--setenv",
      "KUBECONFIG",
      "/tmp/kubeconfig",
      "--setenv",
      "GOMEMLIMIT",
      "128MiB",
      "--ro-bind-data",
      "3",
      "/input/overlay/kustomization.yaml",
      "--",
      "/kubectl",
      "kustomize",
      "/input/overlay",
      "--load-restrictor=LoadRestrictionsRootOnly",
    ],
    { cwd: "/", env: {}, stdio: ["ignore", "pipe", "pipe", "pipe"] },
  );
  expect(Buffer.concat(incoming)).toEqual(settings);
  stdout.end(manifest);
  proc.emit("close", 0);
  expect(await output).toEqual({ kind: "rendered", manifest });
});

it.each([
  ["bwrap:", "unavailable"],
  ["Error:", "failed"],
])("子プロセスの診断本文が失敗の応答に残らない (%s)", async (prefix, kind) => {
  const { proc, stderr } = fakeProcess();
  const output = renderKustomize(
    sandbox,
    [],
    ".",
    new AbortController().signal,
  );
  stderr.write(Buffer.from(prefix.slice(0, 2)));
  stderr.end(Buffer.from(prefix.slice(2) + " synthetic hidden value"));
  proc.emit("close", 1);
  expect(await output).toEqual({ kind });
});

it("隔離が入力を読み取る前に通信を閉じても失敗結果を返す", async () => {
  const { proc, input, stderr } = fakeProcess();
  const result = renderKustomize(
    sandbox,
    [{ path: "kustomization.yaml", bytes: Buffer.from("resources: []") }],
    ".",
    new AbortController().signal,
  );
  input.emit("error", Error("The sandbox closed its input"));
  stderr.write(Buffer.from("bwrap: isolated startup failed"));
  proc.emit("close", 1);
  expect(await result).toEqual({ kind: "unavailable" });
});

it("実行ファイルの起動に失敗した時点では成功を返さない", async () => {
  const { proc } = fakeProcess();
  const output = renderKustomize(
    sandbox,
    [],
    ".",
    new AbortController().signal,
  );
  proc.emit("error", Error("unavailable"));
  proc.emit("close", null);
  expect(await output).toEqual({ kind: "unavailable" });
});

it.each(["abort", "timeout", "output"] as const)(
  "中止または上限の超過では子プロセスの終了を待つ (%s)",
  async (reason) => {
    vi.useFakeTimers();
    const { proc, stdout } = fakeProcess();
    const abort = new AbortController();
    let returned = false;
    const output = renderKustomize(sandbox, [], ".", abort.signal).then(
      (result) => {
        returned = true;
        return result;
      },
    );
    if (reason === "abort") abort.abort();
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(8_000);
    if (reason === "output") stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1));
    await Promise.resolve();
    expect(proc.kill).toHaveBeenCalledWith("SIGKILL");
    expect(returned).toBe(false);
    proc.emit("close", null);
    expect(await output).toEqual({
      kind: reason === "abort" ? "cancelled" : "limited",
    });
  },
);

it("すでに中止した要求から子プロセスを起動しない", async () => {
  fakeProcess();
  const signal = AbortSignal.abort();
  expect(await renderKustomize(sandbox, [], ".", signal)).toEqual({
    kind: "cancelled",
  });
  expect(spawn).not.toHaveBeenCalled();
});
