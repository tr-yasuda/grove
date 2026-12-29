import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { NodeRuns } from "../src/modules/nodeRun/api.ts";
import { spawnScript } from "../src/modules/nodeRun/process.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

vi.mock(import("node:fs/promises"), async (load) => {
  const files = await load();
  return { ...files, rm: vi.fn(files.rm) };
});

const filename = "scripts/実行 sample.sh";

async function setup(context: TestContext, source: string, file = filename) {
  const temporary = await mkdtemp(
    join(await realpath(tmpdir()), "grove-shell-run-"),
  );
  const repository = join(temporary, "repo");
  const database = join(temporary, "grove.sqlite");
  const service = new Service(database, () => {});
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(temporary, { recursive: true, force: true });
    }
  });
  vi.stubEnv("ADE_WORKTREES", join(temporary, "trees"));
  await mkdir(join(repository, "scripts"), { recursive: true });
  await writeFile(join(repository, file), source);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const { id, cwd } = await service.api.create(repository, "Shell");
  const dispatch = (operation: string, ...args: unknown[]): Promise<unknown> =>
    Promise.resolve(
      dispatchDesktopRequest(
        {
          ...service.api,
          choose: async () => undefined,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
        },
        operation,
        args,
      ),
    );
  const version = fileTextVersion(source);
  const prepare = (args: string[] = []) =>
    service.api.prepareShellRun(id, file, { version, args });
  const confirm = async (args: string[] = []) => {
    const preview = await prepare(args);
    if (preview.kind !== "ready") throw Error(preview.kind);
    return preview;
  };
  const finished = () =>
    vi.waitFor(() => {
      const state = service.api.nodeRunState(id);
      expect(state?.phase).toBe("finished");
      return state;
    });
  return {
    service,
    database,
    temporary,
    id,
    cwd,
    dispatch,
    version,
    prepare,
    confirm,
    finished,
  };
}

test("保存済み Bash を確認してから起動し、引数、両出力と終了コードを確認する", async (context) => {
  const source = [
    "#!/usr/bin/env bash",
    '[[ -n "$BASH_VERSION" ]] || exit 99',
    "pwd -P",
    'printf "<%s><%s><%s>\\n" "$1" "$2" "$3"',
    'printf "failure\\n" >&2',
    "exit 7",
  ].join("\n");
  const { dispatch, id, cwd, version, service } = await setup(context, source);
  const args = ["two words", "", "$(exit 99)"];
  const preview = await dispatch("prepareShellRun", id, filename, {
    version,
    args,
  });
  expect(preview).toMatchObject({
    kind: "ready",
    path: filename,
    cwd,
    interpreter: "bash",
    executable: expect.stringMatching(/\/bash$/),
    args,
  });
  expect(service.api.nodeRunState(id)).toBeUndefined();
  const started = await dispatch(
    "startNodeRun",
    id,
    (preview as { token: string }).token,
  );
  expect(started).toMatchObject({ kind: "started" });
  await vi.waitFor(() => {
    expect(service.api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      interpreter: "bash",
      stdout: `${cwd}\n<two words><><$(exit 99)>\n`,
      stderr: "failure\n",
      exitCode: 7,
    });
  });
});

test("シェルが開く直前にパスを書き換えても確認済みの本文だけを実行する", async (context) => {
  const { service, id, cwd, temporary, version } = await setup(
    context,
    "#!/usr/bin/env bash\nprintf 'confirmed\\n'\n",
  );
  const shell = execFileSync("sh", ["-c", "command -v bash"], {
    encoding: "utf8",
  }).trim();
  const executable = join(temporary, "bash");
  await writeFile(
    executable,
    [
      "#!/bin/sh",
      'printf "printf swapped" > "$PWD/scripts/実行 sample.sh"',
      `exec "${shell}" "$@"`,
    ].join("\n"),
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", temporary + delimiter + process.env.PATH);
  const preview = await service.api.prepareShellRun(id, filename, {
    version,
    args: [],
  });
  expect(preview).toMatchObject({ kind: "ready", executable });
  if (preview.kind !== "ready") throw Error(preview.kind);
  expect(service.api.startNodeRun(id, preview.token).kind).toBe("started");
  await vi.waitFor(() =>
    expect(service.api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      exitCode: 0,
      stdout: "confirmed\n",
    }),
  );
  expect(await readFile(join(cwd, filename), "utf8")).toBe("printf swapped");
});

test.for([
  ["#!/bin/sh", "scripts/plain.bash", "sh"],
  ["", "scripts/plain.sh", "sh"],
  ["", "scripts/plain.bash", "bash"],
] as const)(
  "先頭行 %s とファイル名 %s に対応する %s を使う",
  async ([shebang, path, interpreter], context) => {
    const source = [
      shebang,
      "if read line; then exit 98; fi",
      'if [ -n "${BASH_ENV-}${ENV-}" ]; then exit 99; fi',
      'printf "<%s><%s>\\n" "$1" "$2"',
    ].join("\n");
    const { service, temporary, id, confirm, finished } = await setup(
      context,
      source,
      path,
    );
    const startupFile = join(temporary, "startup.sh");
    await writeFile(startupFile, "exit 97\n");
    vi.stubEnv("BASH_ENV", startupFile);
    vi.stubEnv("ENV", startupFile);
    const preview = await confirm(["two words", ""]);
    expect(preview.interpreter).toBe(interpreter);
    expect(preview.executable).toMatch(
      shebang ? /^\/bin\/sh$/ : new RegExp(`/${interpreter}$`),
    );
    expect(service.api.startNodeRun(id, preview.token).kind).toBe("started");
    expect(await finished()).toMatchObject({
      stdout: "<two words><>\n",
      stderr: "",
      exitCode: 0,
    });
  },
);

test.for(["#!/bin/zsh", "#!/usr/bin/env -S bash -e", "#!/bin/sh -e", "#!bash"])(
  "Grove が同じ意味で起動できない先頭行 %s を拒否する",
  async (declaration, context) => {
    const { prepare, service, id } = await setup(
      context,
      declaration + "\nprintf unexpected",
    );
    expect(await prepare()).toEqual({ kind: "shellShebang" });
    expect(service.api.nodeRunState(id)).toBeUndefined();
  },
);

test("宣言した絶対パスが存在しない場合は別のインタープリターを起動しない", async (context) => {
  const { prepare } = await setup(
    context,
    "#!/missing/grove-runtime/bash\nprintf unexpected",
  );
  expect(await prepare()).toEqual({ kind: "unavailable" });
});

test("PATH の相対ディレクトリをシェルの検索先に使わない", async (context) => {
  const { prepare, temporary } = await setup(
    context,
    "#!/usr/bin/env sh\nprintf unexpected",
  );
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const gitOnly = join(temporary, "git-only");
  await mkdir(gitOnly);
  await symlink(git, join(gitOnly, "git"));
  await writeFile(join(temporary, "sh"), "#!/bin/sh\nprintf unexpected", {
    mode: 0o700,
  });
  vi.stubEnv(
    "PATH",
    [gitOnly, relative(process.cwd(), temporary)].join(delimiter),
  );
  expect(await prepare()).toEqual({ kind: "unavailable" });
});

test("対象外のファイル、保存版の不一致、無効な引数を受け付けない", async (context) => {
  const { service, id, version } = await setup(context, "printf confirmed");
  expect(
    await service.api.prepareShellRun(id, "notes.txt", { version, args: [] }),
  ).toEqual({ kind: "changed" });
  expect(
    await service.api.prepareShellRun(id, filename, {
      version: "0".repeat(64),
      args: [],
    }),
  ).toEqual({ kind: "changed" });
  expect(
    await service.api.prepareShellRun(id, filename, { version, args: ["\0"] }),
  ).toEqual({ kind: "changed" });
  expect(
    await service.api.prepareShellRun(id, filename, {
      version,
      args: ["\uD800"],
    }),
  ).toEqual({ kind: "changed" });
});

test.for([
  "ファイルの編集",
  "リンクへの差し替え",
  "作業ツリーのリンク化",
] as const)(
  "実行確認後の%sでスクリプトを起動しない",
  async (change, context) => {
    const { temporary, service, cwd, id, confirm, finished } = await setup(
      context,
      "printf confirmed > started\n",
    );
    const { token } = await confirm();
    const entry = join(cwd, filename);
    await withWorktreeLock(cwd, async () => {
      expect(service.api.startNodeRun(id, token).kind).toBe("started");
      if (change === "ファイルの編集") {
        await writeFile(entry, "printf changed > started\n");
      } else if (change === "リンクへの差し替え") {
        const outside = join(temporary, "outside.sh");
        await writeFile(outside, "printf changed > started\n");
        await rm(entry);
        await symlink(outside, entry);
      } else {
        const moved = join(temporary, "original-worktree");
        await rename(cwd, moved);
        await symlink(moved, cwd);
      }
    });
    expect(await finished()).toMatchObject({ error: "changed" });
    await expect(access(join(cwd, "started"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("確認したインタープリターが同じ場所で置き換わった場合は起動しない", async (context) => {
  const { temporary, service, cwd, id, confirm, finished } = await setup(
    context,
    "#!/usr/bin/env bash\nprintf confirmed > started\n",
  );
  const executable = join(temporary, "bash");
  await symlink("/bin/sh", executable);
  vi.stubEnv("PATH", temporary + delimiter + process.env.PATH);
  const preview = await confirm();
  expect(preview.executable).toBe(executable);
  await rm(executable);
  await writeFile(executable, "#!/bin/sh\nprintf changed > started\n", {
    mode: 0o700,
  });
  expect(service.api.startNodeRun(id, preview.token).kind).toBe("started");
  expect(await finished()).toMatchObject({ error: "changed" });
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("取り消し、再読み込みと起動済みの確認を再利用できない", async (context) => {
  const { service, id, cwd, confirm, finished } = await setup(
    context,
    "printf 1 >> started\n",
  );
  const { token: cancelled } = await confirm();
  service.api.cancelNodeRunPreview(id, cancelled);
  expect(service.api.startNodeRun(id, cancelled)).toEqual({ kind: "changed" });

  const { token: old } = await confirm();
  service.cancelNodeRuns();
  expect(service.api.startNodeRun(id, old)).toEqual({ kind: "changed" });
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  const { token } = await confirm();
  expect(service.api.startNodeRun(id, token).kind).toBe("started");
  expect(await finished()).toMatchObject({ exitCode: 0 });
  expect(service.api.startNodeRun(id, token)).toEqual({ kind: "changed" });
  expect(await readFile(join(cwd, "started"), "utf8")).toBe("1");
});

test.for(["停止", "自然終了", "再読み込み"] as const)(
  "シェルの%s後は同じグループのバックグラウンド処理も終わる",
  async (action, context) => {
    const source = [
      "(while [ ! -f release ]; do sleep 0.05; done; printf unexpected > after-stop) &",
      'printf "%s\\n" "$!"',
      ...(action === "自然終了" ? [] : ["wait"]),
    ].join("\n");
    const { service, cwd, id, confirm, finished } = await setup(
      context,
      source,
    );
    const { token } = await confirm();
    const run = service.api.startNodeRun(id, token);
    if (run.kind !== "started") throw Error(run.kind);
    const childPid = await vi.waitFor(() => {
      const stdout = service.api.nodeRunState(id)?.stdout ?? "";
      expect(stdout).toMatch(/^[0-9]+\n$/);
      return Number(stdout);
    });
    if (action === "停止") service.api.stopNodeRun(id, run.id);
    if (action === "再読み込み") service.cancelNodeRuns();
    expect(await finished()).toMatchObject(
      action === "自然終了" ? { exitCode: 0 } : { stopped: true },
    );
    await writeFile(join(cwd, "release"), "");
    await vi.waitFor(() => {
      const status = spawnSync("ps", ["-o", "stat=", "-p", String(childPid)], {
        encoding: "utf8",
      });
      expect(status.error).toBeUndefined();
      if (status.status === 1) return;
      expect(status.status).toBe(0);
      // A reparented child can remain briefly as a zombie in the test container.
      expect(status.stdout.trim()).toMatch(/^Z/);
    });
    await expect(access(join(cwd, "after-stop"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("保存版の照合待ちにアーカイブして戻した場合は古い確認を発行しない", async (context) => {
  const { service, cwd, id, prepare } = await setup(
    context,
    "printf unexpected > started",
  );
  let waiting: ReturnType<typeof prepare> | undefined;
  await withWorktreeLock(cwd, async () => {
    waiting = prepare();
    service.api.archive(id, true);
    service.api.archive(id, false);
  });
  expect(await waiting).toEqual({ kind: "changed" });
  expect(service.api.nodeRunState(id)).toBeUndefined();
});

test("同じセッションで後から確認した内容だけを開始できる", async (context) => {
  const { service, cwd, id, prepare, finished } = await setup(
    context,
    'printf "%s" "$1"',
  );
  let previous: ReturnType<typeof prepare> | undefined;
  let next: ReturnType<typeof prepare> | undefined;
  await withWorktreeLock(cwd, async () => {
    previous = prepare(["previous"]);
    next = prepare(["next"]);
  });
  expect(await previous).toEqual({ kind: "changed" });
  const newest = await next;
  expect(newest).toMatchObject({ kind: "ready", args: ["next"] });
  if (newest?.kind !== "ready") throw Error("新しい確認が作られていません。");
  expect(service.api.startNodeRun(id, newest.token).kind).toBe("started");
  expect(await finished()).toMatchObject({ exitCode: 0, stdout: "next" });
});

test("アプリを開き直した後に実行や確認が復元されず、新しい確認で実行できる", async (context) => {
  const { database, service, cwd, id, version, confirm } = await setup(
    context,
    "printf confirmed > started",
  );
  const { token } = await confirm();
  await service.shutdown();
  const restarted = new Service(database, () => {});
  try {
    expect(restarted.api.nodeRunState(id)).toBeUndefined();
    expect(restarted.api.startNodeRun(id, token)).toEqual({ kind: "changed" });
    await expect(access(join(cwd, "started"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const fresh = await restarted.api.prepareShellRun(id, filename, {
      version,
      args: [],
    });
    if (fresh.kind !== "ready") throw Error(fresh.kind);
    expect(restarted.api.startNodeRun(id, fresh.token).kind).toBe("started");
    await vi.waitFor(() =>
      expect(restarted.api.nodeRunState(id)).toMatchObject({
        phase: "finished",
        exitCode: 0,
      }),
    );
    expect(await readFile(join(cwd, "started"), "utf8")).toBe("confirmed");
  } finally {
    await restarted.shutdown();
    restarted.store.db.close();
  }
});

test("一時ディレクトリを作れない場合はスクリプトを起動せず失敗を返す", async (context) => {
  const { service, cwd, id, temporary, confirm, finished } = await setup(
    context,
    "printf unexpected > started",
  );
  const { token } = await confirm();
  vi.stubEnv("TMPDIR", join(temporary, "missing"));
  expect(service.api.startNodeRun(id, token).kind).toBe("started");
  expect(await finished()).toMatchObject({ error: "failed" });
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("同じセッションでスクリプトを実行中は新しい確認を準備できない", async (context) => {
  const { service, id, prepare, confirm, finished } = await setup(
    context,
    "sleep 30",
  );
  const { token } = await confirm();
  const run = service.api.startNodeRun(id, token);
  if (run.kind !== "started") throw Error(run.kind);
  expect(await prepare()).toEqual({ kind: "busy" });
  service.api.stopNodeRun(id, run.id);
  expect(await finished()).toMatchObject({ stopped: true });
});

test("絶対パスのない PATH をそのまま渡して作業ツリーのコマンドを探索させない", async (context) => {
  const source = [
    "if command -v grove-test-command >/dev/null; then exit 98; fi",
    "printf confirmed",
  ].join("\n");
  const { cwd } = await setup(context, source);
  await writeFile(join(cwd, "grove-test-command"), "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  vi.stubEnv("PATH", "");
  let stdout = "";
  const run = spawnScript({
    cwd,
    executable: "/bin/sh",
    source: join(cwd, filename),
    args: [],
    profileCpu: false,
    output: (name, chunk) => {
      if (name === "stdout") stdout += chunk;
    },
    onStart: () => {},
    onExit: () => {},
    onStopFailure: () => {},
    onError: (error) => {
      throw Error(error);
    },
  });
  expect(await run.completion).toMatchObject({ exitCode: 0 });
  expect(stdout).toBe("confirmed");
});

test("BOM 付きの先頭行を宣言なしと解釈せず、保存版の再確認を求める", async (context) => {
  const { prepare, service, id } = await setup(
    context,
    "\uFEFF#!/bin/zsh\nprintf unexpected",
  );
  expect(await prepare()).toEqual({ kind: "shellBom" });
  expect(service.api.nodeRunState(id)).toBeUndefined();
});

test("インタープリター自体を起動できなければ、スクリプトの終了コードと区別する", async (context) => {
  const { service, cwd, id, temporary, confirm, finished } = await setup(
    context,
    "#!/usr/bin/env bash\nprintf unexpected > started",
  );
  const executable = join(temporary, "bash");
  await writeFile(executable, `#!${join(temporary, "missing-runtime")}\n`, {
    mode: 0o700,
  });
  vi.stubEnv("PATH", temporary + delimiter + process.env.PATH);
  const { token } = await confirm();
  expect(service.api.startNodeRun(id, token).kind).toBe("started");
  expect(await finished()).toMatchObject({
    error: "failed",
    stdout: "",
  });
  await expect(access(join(cwd, "started"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test.for(["再試行", "自力で終了"] as const)(
  "最初の停止要求を OS が拒否しても、%s した後に実際の終了結果を表示する",
  async (outcome, context) => {
    const source = [
      'printf "%s\\n" "$$"',
      'attempts=0; while [ ! -f release ]; do [ "$attempts" -lt 100 ] || exit 79; attempts=$((attempts + 1)); sleep 0.05; done',
      "exit 23",
    ].join("\n");
    const { service, cwd, id, confirm, finished } = await setup(
      context,
      source,
    );
    const { token } = await confirm();
    const run = service.api.startNodeRun(id, token);
    if (run.kind !== "started") throw Error(run.kind);
    const pid = await vi.waitFor(() => {
      const stdout = service.api.nodeRunState(id)?.stdout ?? "";
      expect(stdout).toMatch(/^[0-9]+\n$/);
      return Number(stdout);
    });
    const kill = process.kill;
    let attempts = 0;
    const signal = vi
      .spyOn(process, "kill")
      .mockImplementation((target, signalName) => {
        if (target === -pid && signalName === "SIGKILL" && attempts++ === 0) {
          throw Object.assign(new Error("停止を拒否"), { code: "EPERM" });
        }
        return kill(target, signalName);
      });
    try {
      service.api.stopNodeRun(id, run.id);
      expect(service.api.nodeRunState(id)).toMatchObject({
        phase: "stopping",
        stopFailed: "signal",
      });
      expect(kill(pid, 0)).toBe(true);
      if (outcome === "再試行") service.api.stopNodeRun(id, run.id);
      else await writeFile(join(cwd, "release"), "");
      expect(await finished()).toMatchObject(
        outcome === "再試行"
          ? { exitSignal: "SIGKILL", stopped: true, stopFailed: undefined }
          : { exitCode: 23, stopped: undefined, stopFailed: undefined },
      );
      expect(attempts).toBe(outcome === "再試行" ? 2 : 1);
    } finally {
      signal.mockRestore();
      await writeFile(join(cwd, "release"), "");
    }
  },
);

test("Grove の終了を妨げているプロセスを保持し、権限を直した後に停止を再確認できる", async (context) => {
  const { service, id, confirm, finished } = await setup(
    context,
    'printf "%s\\n" "$$"\nsleep 30',
  );
  const { token } = await confirm();
  const run = service.api.startNodeRun(id, token);
  if (run.kind !== "started") throw Error(run.kind);
  const pid = await vi.waitFor(() => {
    const stdout = service.api.nodeRunState(id)?.stdout ?? "";
    expect(stdout).toMatch(/^[0-9]+\n$/);
    return Number(stdout);
  });
  const kill = process.kill;
  const signal = vi
    .spyOn(process, "kill")
    .mockImplementation((target, name) => {
      if (target === -pid && name === "SIGKILL")
        throw Object.assign(new Error("停止を拒否"), { code: "EPERM" });
      return kill(target, name);
    });
  vi.useFakeTimers();
  try {
    const shutdown = service.shutdown();
    await vi.runOnlyPendingTimersAsync();
    await shutdown;
    expect(service.hasActiveNodeRuns).toBe(true);
    expect(service.api.nodeRunState(id)).toMatchObject({
      phase: "stopping",
      stopFailed: "signal",
    });
    expect(kill(pid, 0)).toBe(true);
  } finally {
    vi.useRealTimers();
    signal.mockRestore();
  }
  await service.retryScriptRunShutdown();
  expect(service.hasActiveNodeRuns).toBe(false);
  expect(await finished()).toMatchObject({
    exitSignal: "SIGKILL",
    stopped: true,
  });
});

test("確認用の一時ファイルを削除できなければ起動せず、元のファイルを編集できる", async (context) => {
  const source = "printf unexpected > started";
  const { service, cwd, id, temporary, confirm, finished } = await setup(
    context,
    source,
  );
  vi.stubEnv("TMPDIR", temporary);
  const { token } = await confirm();
  const remove = vi
    .mocked(rm)
    .mockRejectedValueOnce(
      Object.assign(new Error("削除を拒否"), { code: "EACCES" }),
    );
  try {
    expect(service.api.startNodeRun(id, token).kind).toBe("started");
    expect(await finished()).toMatchObject({ error: "failed", stdout: "" });
    expect(await readFile(join(cwd, filename), "utf8")).toBe(source);
    await expect(access(join(cwd, "started"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    remove.mockRestore();
  }
  await service.api.write(id, filename, source, "printf edited");
  expect(await readFile(join(cwd, filename), "utf8")).toBe("printf edited");
});

test("シェル終了後のグループ確認が失敗したら再確認まで終了コードを表示しない", async (context) => {
  const source = [
    'printf "%s\\n" "$$"',
    'attempts=0; while [ ! -f release ]; do [ "$attempts" -lt 100 ] || exit 79; attempts=$((attempts + 1)); sleep 0.05; done',
    "exit 17",
  ].join("\n");
  const { service, cwd, id, confirm, finished } = await setup(context, source);
  const { token } = await confirm();
  const run = service.api.startNodeRun(id, token);
  if (run.kind !== "started") throw Error(run.kind);
  const pid = await vi.waitFor(() => {
    const stdout = service.api.nodeRunState(id)?.stdout ?? "";
    expect(stdout).toMatch(/^[0-9]+\n$/);
    return Number(stdout);
  });
  const kill = process.kill;
  const probe = vi.spyOn(process, "kill").mockImplementation((target, name) => {
    if (target === -pid && name === 0)
      throw Object.assign(new Error("終了確認を拒否"), { code: "EPERM" });
    return kill(target, name);
  });
  try {
    await writeFile(join(cwd, "release"), "");
    await vi.waitFor(() => {
      const state = service.api.nodeRunState(id);
      expect(state).toMatchObject({
        phase: "stopping",
        stopFailed: "confirmation",
      });
      expect(state?.exitCode).toBeUndefined();
    });
  } finally {
    probe.mockRestore();
  }
  service.api.stopNodeRun(id, run.id);
  expect(await finished()).toMatchObject({
    exitCode: 17,
    stopFailed: undefined,
  });
});

test("保存版の照合待ちに同じセッションの実行枠が埋まった場合は確認を発行しない", async (context) => {
  const { service, id, cwd, version } = await setup(context, "printf ready");
  let occupied = false;
  const scripts = new NodeRuns(
    service.store,
    (session) => session === id && occupied,
  );
  const prepare = () =>
    scripts.api.prepareShellRun(id, filename, { version, args: [] });
  let pending: ReturnType<typeof prepare> | undefined;
  await withWorktreeLock(cwd, async () => {
    pending = prepare();
    occupied = true;
  });
  expect(await pending).toEqual({ kind: "busy" });
  expect(scripts.api.nodeRunState(id)).toBeUndefined();
  occupied = false;
  expect(await prepare()).toMatchObject({ kind: "ready" });
});

test("リーダー終了後の停止を OS が拒んだときは同じ PGID に停止信号を再送せず終了状態を確認する", async (context) => {
  const source = [
    'printf "%s\\n" "$$"',
    'attempts=0; while [ ! -f release ]; do [ "$attempts" -lt 100 ] || exit 79; attempts=$((attempts + 1)); sleep 0.05; done',
    "exit 29",
  ].join("\n");
  const { service, cwd, id, confirm, finished } = await setup(context, source);
  const { token } = await confirm();
  const run = service.api.startNodeRun(id, token);
  if (run.kind !== "started") throw Error(run.kind);
  const pid = await vi.waitFor(() => {
    const stdout = service.api.nodeRunState(id)?.stdout ?? "";
    expect(stdout).toMatch(/^[0-9]+\n$/);
    return Number(stdout);
  });

  const kill = process.kill;
  let attempts = 0;
  let probes = 0;
  let groupReassigned = false;
  let signalsToReassignedGroup = 0;
  const signals = vi
    .spyOn(process, "kill")
    .mockImplementation((target, signal) => {
      if (target !== -pid) return kill(target, signal);
      if (signal === "SIGKILL") {
        if (groupReassigned) signalsToReassignedGroup++;
        else attempts++;
      }
      if (signal === 0) probes++;
      throw Object.assign(new Error("プロセスグループの操作を拒否"), {
        code: "EPERM",
      });
    });
  try {
    await writeFile(join(cwd, "release"), "");
    await vi.waitFor(() =>
      expect(service.api.nodeRunState(id)).toMatchObject({
        phase: "stopping",
        stopFailed: "confirmation",
      }),
    );
    expect(() => kill(pid, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
    expect(attempts).toBe(1);
    groupReassigned = true;
    const previousProbes = probes;
    service.api.stopNodeRun(id, run.id);
    await vi.waitFor(() => expect(probes).toBeGreaterThan(previousProbes));
    expect(signalsToReassignedGroup).toBe(0);
  } finally {
    signals.mockRestore();
    service.api.stopNodeRun(id, run.id);
  }
  expect(await finished()).toMatchObject({
    exitCode: 29,
    stopFailed: undefined,
  });
});
