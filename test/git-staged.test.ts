import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi, type TestContext } from "vitest";
import * as gitCli from "../src/modules/git/cli.ts";
import * as commitProcess from "../src/modules/git/commitProcess.ts";
import { stagedCommitRecovery } from "../src/modules/workspace/stagedCommitRecovery.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

async function checkout(
  { onTestFinished }: TestContext,
  files: Record<string, string>,
  objectFormat: "sha1" | "sha256" = "sha1",
  referenceFormat?: "reftable",
) {
  const root = mkdtempSync(join(tmpdir(), "grove-staged-review-"));
  const repository = join(root, "repo");
  const profile = join(root, "sessions.sqlite");
  mkdirSync(repository);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(profile, () => {});
  onTestFinished(async () => {
    if (service.store.db.isOpen) {
      await service.shutdown();
      service.store.db.close();
    }
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
    });
  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    `--object-format=${objectFormat}`,
    ...(referenceFormat ? [`--ref-format=${referenceFormat}`] : []),
  );
  for (const [path, content] of Object.entries(files))
    writeFileSync(join(repository, path), content);
  git(repository, "add", "--all");
  git(repository, ...testGitIdentity, "commit", "-qm", "開始版");
  const session = await service.api.create(repository, "ステージ済みの差分");
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const invoke = (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args);
  const index = (cwd: string) =>
    readFileSync(
      git(
        cwd,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      ).trim(),
    );
  return { profile, repository, service, session, invoke, git, index };
}

function supportsCommitGuard() {
  const version = execFileSync("git", ["--version"], { encoding: "utf8" });
  const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(version) ?? [];
  return Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 54);
}

async function commitFixture(context: TestContext) {
  const checkoutResult = await checkout(context, { "rates.txt": "10%\n" });
  const {
    repository,
    session: { id, cwd },
    git,
    invoke,
    service,
  } = checkoutResult;
  git(repository, "config", "user.name", "Test");
  git(repository, "config", "user.email", "test@example.org");
  git(repository, "config", "commit.gpgSign", "false");
  writeFileSync(join(cwd, "rates.txt"), "20%\n");
  git(cwd, "add", "rates.txt");
  const review = randomUUID();
  const message = "料金を変更する";
  await invoke("gitStagedChanges", id, review);
  const preview = await service.api.gitStagedCommitPreview(id, review, message);
  const confirm = () =>
    invoke("gitStagedCommit", id, review, preview.request, message);
  const realIndex = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  return { ...checkoutResult, review, message, preview, confirm, realIndex };
}

function installCommitHook(
  fixture: Awaited<ReturnType<typeof commitFixture>>,
  name: string,
  script: string,
) {
  const directory = join(fixture.repository, "test-hooks");
  mkdirSync(directory, { recursive: true });
  fixture.git(fixture.repository, "config", "core.hooksPath", directory);
  writeFileSync(join(directory, name), "#!/bin/sh\nset -eu\n" + script + "\n", {
    mode: 0o700,
  });
}

test.skipIf(!supportsCommitGuard()).for([
  { action: "Git が一時インデックスを更新するとき", hook: false },
  { action: "フックが一時インデックスを分割するとき", hook: true },
])(
  "実インデックスの共有ファイルを保持する（$action）",
  async ({ hook }, context) => {
    const fixture = await commitFixture(context);
    const {
      repository,
      service,
      session: { id, cwd },
      invoke,
      git,
      index,
      message,
    } = fixture;
    git(repository, "config", "core.splitIndex", "true");
    git(repository, "config", "splitIndex.maxPercentChange", "0");
    git(cwd, "update-index", "--split-index");
    git(repository, "config", "splitIndex.sharedIndexExpire", "now");
    const sharedIndex = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--shared-index-path",
    ).trim();
    const sharedBefore = readFileSync(sharedIndex);
    const indexBefore = index(cwd);
    const older = new Date("2000-01-01T00:00:00Z");
    utimesSync(join(cwd, "rates.txt"), older, older);
    if (hook)
      installCommitHook(
        fixture,
        "pre-commit",
        "git -c core.splitIndex=true update-index --split-index --assume-unchanged -- rates.txt",
      );

    const review = randomUUID();
    await invoke("gitStagedChanges", id, review);
    const { request } = await service.api.gitStagedCommitPreview(
      id,
      review,
      message,
    );
    expect(readFileSync(sharedIndex)).toEqual(sharedBefore);
    expect(
      await invoke("gitStagedCommit", id, review, request, message),
    ).toMatchObject({
      status: "committed",
    });
    expect(readFileSync(sharedIndex)).toEqual(sharedBefore);
    expect(index(cwd)).toEqual(indexBefore);
    expect(git(cwd, "show", ":rates.txt")).toBe("20%\n");
    expect(git(cwd, "show", "HEAD:rates.txt")).toBe("20%\n");
    expect(git(repository, "config", "--get", "core.splitIndex")).toBe(
      "true\n",
    );
    expect(
      git(repository, "config", "--get", "splitIndex.sharedIndexExpire"),
    ).toBe("now\n");
  },
);

function startCommitTestProcess(script: string, ...args: string[]) {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "--eval", script, ...args],
    {
      stdio: "ignore",
    },
  );
  const exited = new Promise<NodeJS.Signals | null>((resolve) => {
    child.once("exit", (_, signal) => resolve(signal));
  });
  return { child, exited };
}

function startStagedCommitProcess(
  profile: string,
  session: string,
  message: string,
  environment: NodeJS.ProcessEnv = {},
  deadline?: number,
) {
  const serviceModule = new URL("../src/service.ts", import.meta.url);
  const gitModule = new URL("../src/modules/git/cli.ts", import.meta.url);
  return startCommitTestProcess(
    `
      import { randomUUID } from "node:crypto";
      import { registerHooks } from "node:module";
      const [profile, id, message, environment, deadline] = process.argv.slice(1);
      Object.assign(process.env, JSON.parse(environment));
      if (deadline) registerHooks({
        load(url, context, nextLoad) {
          const loaded = nextLoad(url, context);
          if (url !== ${JSON.stringify(gitModule.href)}) return loaded;
          const source = String(loaded.source);
          const original = "const GIT_TIMEOUT_MS = 120_000;";
          if (!source.includes(original)) throw Error("Git の制限時間を差し替えられません。");
          return { ...loaded, source: source.replace(original, "const GIT_TIMEOUT_MS = " + Number(deadline) + ";") };
        },
      });
      const { Service } = await import(${JSON.stringify(serviceModule.href)});
      const service = new Service(profile, () => {});
      const review = randomUUID();
      await service.api.gitStagedChanges(id, review);
      const { request } = await service.api.gitStagedCommitPreview(id, review, message);
      await service.api.gitStagedCommit(id, review, request, message);
    `,
    profile,
    session,
    message,
    JSON.stringify(environment),
    deadline ? String(deadline) : "",
  );
}

test.skipIf(!supportsCommitGuard() || process.platform !== "linux").for([
  {
    phase: "インデックスをロックする前",
    command: "cat",
    argument: "$1",
    file: "original-path",
    locked: false,
  },
  {
    phase: "ロックを取得して起動許可を受ける前",
    command: "cmp",
    argument: "$3",
    file: "original-index",
    locked: true,
  },
])(
  "Grove が強制終了したら旧要求ではコミットしない（$phase）",
  { timeout: 15_000 },
  async ({ command, argument, file, locked }, context) => {
    const {
      service,
      profile,
      session: { id, cwd },
      git,
      index,
      preview,
      realIndex,
      message,
    } = await commitFixture(context);
    const bin = join(dirname(profile), "paused-launcher-bin");
    const began = join(dirname(profile), "launcher-began");
    const release = join(dirname(profile), "launcher-release");
    const original = execFileSync("sh", ["-c", "command -v " + command], {
      encoding: "utf8",
    }).trim();
    mkdirSync(bin);
    writeFileSync(
      join(bin, command),
      `#!/bin/sh
case "${argument}" in
  */grove-staged-commit-*/${file})
    printf '%s\\n' "${argument}" > "$GROVE_TEST_BEGAN"
    while [ ! -e "$GROVE_TEST_RELEASE" ]; do sleep 0.02; done ;;
esac
exec "$GROVE_TEST_ORIGINAL" "$@"
`,
      { mode: 0o700 },
    );
    const before = index(cwd);
    await service.shutdown();
    service.store.db.close();
    const { child, exited } = startStagedCommitProcess(profile, id, message, {
      PATH: bin + ":" + process.env.PATH,
      GROVE_TEST_BEGAN: began,
      GROVE_TEST_RELEASE: release,
      GROVE_TEST_ORIGINAL: original,
    });
    let reopened: Service | undefined;
    let operation: string | undefined;
    try {
      await vi.waitFor(() => expect(existsSync(began)).toBe(true), {
        timeout: 5_000,
      });
      const directory = dirname(readFileSync(began, "utf8").trimEnd());
      operation = directory;
      child.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
      reopened = new Service(profile, () => {});
      const pending = await reopened.api.gitStagedCommitRecovery(id);
      if (!pending) throw Error("開始済みの復旧記録がありません。");
      expect(await reopened.api.gitStagedCommitRecoveryReady(id)).toBe(!locked);
      const history = await reopened.api.gitCommitHistory(
        id,
        pending.branch,
        null,
        randomUUID(),
      );
      expect(history.tip).toBe(preview.head);
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          pending.request,
          "history",
        ),
      ).toBe(!locked);

      writeFileSync(release, "");
      await vi.waitFor(() => expect(existsSync(directory)).toBe(false), {
        timeout: 5_000,
      });
      expect(existsSync(realIndex + ".lock")).toBe(false);
      expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
      expect(index(cwd)).toEqual(before);
      expect(await reopened.api.gitStagedCommitRecoveryReady(id)).toBe(true);
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          pending.request,
          "history",
        ),
      ).toBe(locked);

      const review = randomUUID();
      const newMessage = "確認し直した要求";
      await reopened.api.gitStagedChanges(id, review);
      const next = await reopened.api.gitStagedCommitPreview(
        id,
        review,
        newMessage,
      );
      expect(
        await reopened.api.gitStagedCommit(
          id,
          review,
          next.request,
          newMessage,
        ),
      ).toMatchObject({ status: "committed" });
      expect(
        git(cwd, "rev-list", "--count", preview.head + "..HEAD").trim(),
      ).toBe("1");
      expect(git(cwd, "log", "-1", "--format=%s").trim()).toBe(newMessage);
    } finally {
      child.kill("SIGKILL");
      writeFileSync(release, "");
      const directory = operation;
      if (directory) {
        await vi.waitFor(
          () => {
            if (existsSync(directory))
              throw Error("コミットの監督プロセスが片付けを終えていません。");
          },
          { timeout: 5_000 },
        );
      }
      if (reopened) {
        await reopened.shutdown();
        reopened.store.db.close();
      }
    }
  },
);

test.skipIf(!supportsCommitGuard())(
  "解除前の待機中に別接続が新しい要求を保存したら旧要求で消さない",
  async (context) => {
    const {
      profile,
      session: { id },
      service,
      preview,
      confirm,
    } = await commitFixture(context);
    expect(await confirm()).toMatchObject({ status: "committed" });
    using secondConnection = new DatabaseSync(profile);
    const otherRecovery = stagedCommitRecovery(secondConnection);
    const nextRequest = randomUUID();
    const gitRead = gitCli.gitReadLocalText;
    const duringCheck = vi
      .spyOn(gitCli, "gitReadLocalText")
      .mockImplementation(async (cwd, args, options) => {
        const response = await gitRead(cwd, args, options);
        if (args[0] === "rev-parse" && args.at(-1) === "index") {
          otherRecovery.acknowledge(id, preview.request);
          otherRecovery.begin(id, { ...preview, request: nextRequest });
        }
        return response;
      });
    try {
      expect(
        await service.api.gitStagedCommitAcknowledge(
          id,
          preview.request,
          "result",
        ),
      ).toBe(false);
      expect(await service.api.gitStagedCommitRecovery(id)).toEqual({
        request: nextRequest,
        branch: preview.branch,
        head: preview.head,
        tree: preview.tree,
      });
    } finally {
      duringCheck.mockRestore();
    }
  },
);

test.skipIf(!supportsCommitGuard())(
  "確定結果は再起動後も残り、現在の要求の受領だけで次の確定を許す",
  async (context) => {
    const {
      profile,
      service,
      session: { id, cwd },
      confirm,
      git,
      preview,
      realIndex,
    } = await commitFixture(context);
    const result = await confirm();
    const commit = git(cwd, "rev-parse", "HEAD").trim();
    expect(result).toEqual({ status: "committed", commit });
    await service.shutdown();
    service.store.db.close();

    const reopened = new Service(profile, () => {});
    try {
      expect(await reopened.api.gitStagedCommitRecovery(id)).toEqual({
        request: preview.request,
        branch: preview.branch,
        head: preview.head,
        tree: preview.tree,
        result,
      });
      writeFileSync(join(cwd, "rates.txt"), "30%\n");
      git(cwd, "add", "rates.txt");
      const review = randomUUID();
      await reopened.api.gitStagedChanges(id, review);
      await expect(
        reopened.api.gitStagedCommitPreview(id, review, "次の変更"),
      ).rejects.toThrow("前のコミット");
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          randomUUID(),
          "result",
        ),
      ).toBe(false);
      writeFileSync(realIndex + ".lock", "別の Git 操作");
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          preview.request,
          "result",
        ),
      ).toBe(false);
      rmSync(realIndex + ".lock");
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          preview.request,
          "result",
        ),
      ).toBe(true);
      expect(await reopened.api.gitStagedCommitRecovery(id)).toBeNull();
      const next = await reopened.api.gitStagedCommitPreview(
        id,
        review,
        "次の変更",
      );
      expect(
        await reopened.api.gitStagedCommit(
          id,
          review,
          next.request,
          "次の変更",
        ),
      ).toMatchObject({ status: "committed" });
      expect(
        await reopened.api.gitStagedCommitAcknowledge(
          id,
          preview.request,
          "history",
        ),
      ).toBe(false);
      expect(await reopened.api.gitStagedCommitRecovery(id)).toMatchObject({
        request: next.request,
        head: commit,
      });
    } finally {
      await reopened.shutdown();
      reopened.store.db.close();
    }
  },
);

test.skipIf(!supportsCommitGuard())(
  "復旧記録が保存できなければ Git のコミットを起動しない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { id, cwd },
      service,
      confirm,
      git,
      preview,
      index,
    } = fixture;
    const before = index(cwd);
    installCommitHook(fixture, "pre-commit", ": > unrecorded-commit");
    service.store.db.exec(`
      CREATE TRIGGER prevent_recovery_record BEFORE INSERT ON staged_commit_recovery
      BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END;
    `);
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "recovery-unavailable",
    });
    expect(await service.api.gitStagedCommitRecovery(id)).toBeNull();
    expect(existsSync(join(cwd, "unrecorded-commit"))).toBe(false);
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
    expect(index(cwd)).toEqual(before);
  },
);

test.skipIf(!supportsCommitGuard())(
  "Git の更新後に結果を保存できないときは、開始記録を残して履歴照合を求める",
  async (context) => {
    const {
      session: { id, cwd },
      service,
      confirm,
      git,
      preview,
    } = await commitFixture(context);
    service.store.db.exec(`
      CREATE TRIGGER prevent_result_write BEFORE UPDATE ON staged_commit_recovery
      BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END;
    `);
    expect(await confirm()).toEqual({
      status: "unknown",
      reason: "unconfirmed",
    });
    expect(git(cwd, "show", "HEAD:rates.txt")).toBe("20%\n");
    expect(git(cwd, "rev-parse", "HEAD^").trim()).toBe(preview.head);
    expect(await service.api.gitStagedCommitRecovery(id)).toEqual({
      request: preview.request,
      branch: preview.branch,
      head: preview.head,
      tree: preview.tree,
    });
    expect(
      await service.api.gitStagedCommitAcknowledge(
        id,
        preview.request,
        "result",
      ),
    ).toBe(false);
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "recovery-pending",
    });
    expect(
      await service.api.gitStagedCommitAcknowledge(
        id,
        preview.request,
        "history",
      ),
    ).toBe(true);
    expect(await confirm()).toEqual({ status: "failed", reason: "stale" });
  },
);

test.skipIf(!supportsCommitGuard() || process.platform !== "linux")(
  "確認前のインデックスコピー中に Grove を強制終了しても Git の操作を塞がない",
  async (context) => {
    const {
      session: { cwd },
      git,
      realIndex,
      preview,
    } = await commitFixture(context);
    const began = join(cwd, "preview-began");
    const module = new URL(
      "../src/modules/git/stagedCommitIndex.ts",
      import.meta.url,
    );
    const { child, exited } = startCommitTestProcess(
      `
        import { withStagedCommitIndexCopy } from ${JSON.stringify(module.href)};
        import { writeFile } from "node:fs/promises";
        import { setTimeout } from "node:timers/promises";
        const [cwd, marker] = process.argv.slice(1);
        await withStagedCommitIndexCopy(cwd, async () => {
          await writeFile(marker, "");
          await setTimeout(60_000);
        });
      `,
      cwd,
      began,
    );
    try {
      await vi.waitFor(() => expect(existsSync(began)).toBe(true), {
        timeout: 5_000,
      });
    } finally {
      child.kill("SIGKILL");
    }
    expect(await exited).toBe("SIGKILL");
    expect(existsSync(realIndex + ".lock")).toBe(false);
    expect(() => git(cwd, "add", "rates.txt")).not.toThrow();
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
  },
);

test.skipIf(!supportsCommitGuard() || process.platform !== "linux")(
  "Grove を強制終了しても、動作中の Git が終わるまでロックを保持して解放する",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      profile,
      session: { id, cwd },
      invoke,
      git,
      preview,
      realIndex,
    } = fixture;
    const began = join(cwd, "hook-began");
    const release = join(cwd, "hook-release");
    installCommitHook(
      fixture,
      "pre-commit",
      ": > hook-began\nwhile [ ! -e hook-release ]; do sleep 0.02; done",
    );
    const { child, exited } = startStagedCommitProcess(
      profile,
      id,
      fixture.message,
    );
    const lock = realIndex + ".lock";
    let lockedDirectory: string | undefined;
    try {
      await vi.waitFor(() => expect(existsSync(began)).toBe(true), {
        timeout: 5_000,
      });
      child.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
      lockedDirectory = readFileSync(lock, "utf8").split("\n")[1];
      expect(lockedDirectory).toBeDefined();
      expect(await invoke("gitStagedCommitRecoveryReady", id)).toBe(false);
      const pending = await fixture.service.api.gitStagedCommitRecovery(id);
      expect(pending).toEqual({
        request: expect.any(String),
        branch: preview.branch,
        head: preview.head,
        tree: preview.tree,
      });
      expect(
        await invoke(
          "gitStagedCommitAcknowledge",
          id,
          pending?.request,
          "history",
        ),
      ).toBe(false);
      expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
    } finally {
      child.kill("SIGKILL");
      writeFileSync(release, "");
      await vi.waitFor(
        () => {
          expect(existsSync(lock)).toBe(false);
          expect(lockedDirectory && existsSync(lockedDirectory)).toBeFalsy();
        },
        { timeout: 5_000 },
      );
    }
    expect(git(cwd, "show", "HEAD:rates.txt")).toBe("20%\n");
    expect(await invoke("gitStagedCommitRecoveryReady", id)).toBe(true);
    expect(git(cwd, "rev-parse", "HEAD^").trim()).toBe(preview.head);
    expect(() => git(cwd, "add", "rates.txt")).not.toThrow();
    const pending = await fixture.service.api.gitStagedCommitRecovery(id);
    expect(
      await invoke(
        "gitStagedCommitAcknowledge",
        id,
        pending?.request,
        "history",
      ),
    ).toBe(true);
    expect(await fixture.service.api.gitStagedCommitRecovery(id)).toBeNull();
  },
  12_000,
);

test.skipIf(!supportsCommitGuard() || process.platform !== "linux")(
  "Git フックが終了シグナルを無視しても時間切れ後に作業ファイルへ書き込めない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { cwd },
      git,
      preview,
      confirm,
      realIndex,
    } = fixture;
    installCommitHook(
      fixture,
      "pre-commit",
      "trap '' TERM\n : > waited-for-timeout\n sleep 1\n : > late-write",
    );
    const launch = commitProcess.runCommitProcess;
    const shorter = vi
      .spyOn(commitProcess, "runCommitProcess")
      .mockImplementation((launcher, args, directory, env, input) =>
        launch(launcher, args, directory, env, input, 350),
      );
    context.onTestFinished(() => shorter.mockRestore());
    expect(await confirm()).toMatchObject({
      status: "unknown",
      reason: "unconfirmed",
    });
    expect(readFileSync(join(cwd, "waited-for-timeout"), "utf8")).toBe("");
    expect(existsSync(realIndex + ".lock")).toBe(false);
    expect(() => git(cwd, "add", "rates.txt")).not.toThrow();
    await delay(1_050);
    expect(existsSync(join(cwd, "late-write"))).toBe(false);
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
  },
);

test.skipIf(!supportsCommitGuard() || process.platform !== "linux")(
  "Git の起動許可後に Grove を強制終了しても制限時間でロックを解放する",
  { timeout: 12_000 },
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      profile,
      session: { id, cwd },
      service,
      git,
      preview,
      realIndex,
      message,
    } = fixture;
    const began = join(cwd, "hook-began");
    const lateWrite = join(cwd, "late-write");
    installCommitHook(
      fixture,
      "pre-commit",
      "trap '' TERM\n : > hook-began\n sleep 3\n : > late-write\n exit 1",
    );
    const { child, exited } = startStagedCommitProcess(
      profile,
      id,
      message,
      {},
      900,
    );
    const lock = realIndex + ".lock";
    try {
      await vi.waitFor(() => expect(existsSync(began)).toBe(true), {
        timeout: 5_000,
      });
      child.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
      expect(await service.api.gitStagedCommitRecoveryReady(id)).toBe(false);
      await vi.waitFor(() => expect(existsSync(lock)).toBe(false), {
        timeout: 2_100,
      });
      expect(await service.api.gitStagedCommitRecoveryReady(id)).toBe(true);
      expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
      expect(() => git(cwd, "add", "rates.txt")).not.toThrow();
      await delay(2_200);
      expect(existsSync(lateWrite)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await vi.waitFor(
        () => {
          if (existsSync(lock)) throw Error("Git のロックが残っています。");
        },
        { timeout: 4_000 },
      );
    }
  },
);

const hookChanges: Record<string, { hook: string; script: string }> = {
  ツリーを変える: {
    hook: "pre-commit",
    script: "printf 'フックの変更\\n' > rates.txt\n git add rates.txt",
  },
  メッセージを変える: {
    hook: "commit-msg",
    script: "printf 'フックの変更\\n' >> \"$1\"",
  },
  同じコミットを指す別ブランチに切り替える: {
    hook: "pre-commit",
    script: "git symbolic-ref HEAD refs/heads/alternate",
  },
};

test.skipIf(!supportsCommitGuard()).for(
  Object.entries(hookChanges).map(([change, behavior]) => ({
    change,
    ...behavior,
  })),
)(
  "既存フックが$change 場合は参照を更新しない",
  async ({ hook, script }, context) => {
    const fixture = await commitFixture(context);
    const {
      session: { cwd },
      git,
      confirm,
      preview,
      index,
    } = fixture;
    const before = index(cwd);
    git(cwd, "branch", "alternate", preview.head);
    installCommitHook(fixture, hook, script);
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "guard-rejected",
    });
    expect(git(cwd, "rev-parse", "--verify", preview.branch).trim()).toBe(
      preview.head,
    );
    expect(
      git(cwd, "rev-parse", "--verify", "refs/heads/alternate").trim(),
    ).toBe(preview.head);
    expect(index(cwd)).toEqual(before);
  },
);

test.skipIf(!supportsCommitGuard())(
  "コミット前後の既存フックが起動した Git は動き、確定後のブランチ変更でも専用枝のコミットを返す",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { cwd },
      git,
      confirm,
      preview,
    } = fixture;
    git(cwd, "branch", "alternate", preview.head);
    installCommitHook(fixture, "pre-commit", "git tag before-commit");
    installCommitHook(
      fixture,
      "post-commit",
      "git tag after-commit\n git symbolic-ref HEAD refs/heads/alternate",
    );
    const result = await confirm();
    const commit = git(cwd, "rev-parse", "--verify", preview.branch).trim();
    expect(result).toEqual({
      status: "committed",
      commit,
      branchChanged: true,
    });
    expect(git(cwd, "tag", "--list")).toBe("after-commit\nbefore-commit\n");
    expect(git(cwd, "rev-parse", "before-commit").trim()).toBe(preview.head);
    expect(git(cwd, "rev-parse", "after-commit").trim()).toBe(commit);
    expect(git(cwd, "symbolic-ref", "HEAD")).toBe("refs/heads/alternate\n");
  },
);

test.skipIf(!supportsCommitGuard())(
  "確定直後にフックが次のコミットを追加しても、承認したコミットの ID を返す",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { cwd },
      git,
      confirm,
      preview,
    } = fixture;
    installCommitHook(
      fixture,
      "post-commit",
      'next=$(git commit-tree HEAD^{tree} -p HEAD -m follow-up)\ngit update-ref HEAD "$next" HEAD',
    );
    const result = await confirm();
    expect(git(cwd, "log", "-1", "--format=%s").trim()).toBe("follow-up");
    expect(git(cwd, "rev-parse", "HEAD^^").trim()).toBe(preview.head);
    expect(result).toEqual({
      status: "committed",
      commit: git(cwd, "rev-parse", "HEAD^").trim(),
    });
  },
);

test.skipIf(!supportsCommitGuard())(
  "確定直後にフックが別の履歴へ進めた場合は成功を断定せず、同じ要求を再実行しない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { cwd },
      git,
      confirm,
      preview,
    } = fixture;
    installCommitHook(
      fixture,
      "post-commit",
      'next=$(git commit-tree HEAD^{tree} -p HEAD^ -m replacement)\ngit update-ref HEAD "$next" HEAD',
    );
    expect(await confirm()).toEqual({
      status: "unknown",
      reason: "unconfirmed",
    });
    expect(git(cwd, "log", "-1", "--format=%s").trim()).toBe("replacement");
    expect(git(cwd, "rev-parse", "HEAD^").trim()).toBe(preview.head);
    const replaced = git(cwd, "rev-parse", "HEAD");
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "recovery-pending",
    });
    expect(git(cwd, "rev-parse", "HEAD")).toBe(replaced);
  },
);

test.skipIf(!supportsCommitGuard())(
  "別のコミット文字コードが設定されていても、承認したメッセージを UTF-8 で履歴に表示する",
  async (context) => {
    const {
      repository,
      service,
      session: { id, cwd },
      review,
      git,
      invoke,
    } = await commitFixture(context);
    git(repository, "config", "i18n.commitEncoding", "ISO-8859-1");
    const message = "Réparer les tarifs";
    const { request } = await service.api.gitStagedCommitPreview(
      id,
      review,
      message,
    );
    expect(
      await invoke("gitStagedCommit", id, review, request, message),
    ).toMatchObject({ status: "committed" });
    expect(git(cwd, "log", "-1", "--encoding=UTF-8", "--format=%s")).toBe(
      message + "\n",
    );
    expect(git(repository, "config", "--get", "i18n.commitEncoding")).toBe(
      "ISO-8859-1\n",
    );
  },
);

test.skipIf(!supportsCommitGuard())(
  "Git の署名が失敗すれば署名を省いてコミットしない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      repository,
      session: { cwd },
      git,
      confirm,
      preview,
      index,
    } = fixture;
    const before = index(cwd);
    const signer = join(repository, "reject-signature");
    writeFileSync(signer, "#!/bin/sh\n: > signer-called\nexit 1\n", {
      mode: 0o700,
    });
    git(repository, "config", "commit.gpgSign", "true");
    git(repository, "config", "gpg.format", "openpgp");
    git(repository, "config", "gpg.openpgp.program", signer);
    expect(await confirm()).toEqual({ status: "failed", reason: "git-failed" });
    expect(readFileSync(join(cwd, "signer-called"), "utf8")).toBe("");
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
    expect(index(cwd)).toEqual(before);
  },
);

test.skipIf(!supportsCommitGuard())(
  "確認の前後でマージが進行中なら、通常のコミットを始めずステージを保持する",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { id, cwd },
      git,
      index,
      invoke,
      confirm,
      preview,
      message,
    } = fixture;
    const head = git(cwd, "rev-parse", "HEAD").trim();
    const staged = index(cwd);
    const topic = git(
      cwd,
      "commit-tree",
      head + "^{tree}",
      "-p",
      head,
      "-m",
      "マージする変更",
    ).trim();
    // A merge updates the index too. Isolate the operation-state check from
    // the index identity check by installing only the merge marker.
    const mergeHead = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "MERGE_HEAD",
    ).trim();
    writeFileSync(mergeHead, topic + "\n");
    installCommitHook(fixture, "pre-commit", ": > pre-commit-called");

    expect(await confirm()).toEqual({
      status: "failed",
      reason: "unavailable",
    });
    expect(
      await invoke("gitStagedCommitAcknowledge", id, preview.request, "result"),
    ).toBe(true);
    const review = randomUUID();
    await invoke("gitStagedChanges", id, review);
    await expect(
      invoke("gitStagedCommitPreview", id, review, message),
    ).rejects.toThrow("進行中の Git 操作");
    expect(existsSync(join(cwd, "pre-commit-called"))).toBe(false);
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(head);
    expect(git(cwd, "rev-parse", "--verify", "MERGE_HEAD").trim()).toBe(topic);
    expect(index(cwd)).toEqual(staged);
    expect(git(cwd, "show", ":rates.txt")).toBe("20%\n");
  },
);

test.skipIf(!supportsCommitGuard())(
  "参照照合フックを無効にしたら確認と確定を拒み、コミットを始めない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      repository,
      session: { id, cwd },
      git,
      index,
      invoke,
      confirm,
      preview,
      message,
    } = fixture;
    const head = git(cwd, "rev-parse", "HEAD").trim();
    const staged = index(cwd);
    installCommitHook(fixture, "pre-commit", ": > pre-commit-called");
    git(repository, "config", "hook.reference-transaction.enabled", "false");

    expect(await confirm()).toEqual({
      status: "failed",
      reason: "unsupported",
    });
    expect(
      await invoke("gitStagedCommitAcknowledge", id, preview.request, "result"),
    ).toBe(true);
    const review = randomUUID();
    await invoke("gitStagedChanges", id, review);
    await expect(
      invoke("gitStagedCommitPreview", id, review, message),
    ).rejects.toThrow("コミット直前の照合を有効にできません");
    expect(existsSync(join(cwd, "pre-commit-called"))).toBe(false);
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(head);
    expect(index(cwd)).toEqual(staged);
  },
);

test.skipIf(!supportsCommitGuard())(
  "ハードリンクで共有したインデックスからは内容を読めても確定せず、どちらの内容も保持する",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      session: { id, cwd },
      git,
      index,
      invoke,
      confirm,
      preview,
      message,
      realIndex,
    } = fixture;
    const head = git(cwd, "rev-parse", "HEAD").trim();
    const staged = index(cwd);
    const sharedIndex = join(dirname(realIndex), "shared-index-test");
    linkSync(realIndex, sharedIndex);
    installCommitHook(fixture, "pre-commit", ": > pre-commit-called");

    expect(await confirm()).toMatchObject({ status: "failed" });
    expect(
      await invoke("gitStagedCommitAcknowledge", id, preview.request, "result"),
    ).toBe(true);
    const review = randomUUID();
    expect(await invoke("gitStagedChanges", id, review)).toMatchObject({
      files: [{ path: "rates.txt" }],
    });
    await expect(
      invoke("gitStagedCommitPreview", id, review, message),
    ).rejects.toThrow("一覧を更新してください");
    expect(existsSync(join(cwd, "pre-commit-called"))).toBe(false);
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(head);
    expect(index(cwd)).toEqual(staged);
    expect(readFileSync(sharedIndex)).toEqual(staged);
  },
);

test.skipIf(!supportsCommitGuard())(
  "追加予定のファイルだけなら空のコミットを準備せず、追加予定と作業ファイルを保持する",
  async (context) => {
    const {
      session: { id, cwd },
      git,
      index,
      invoke,
    } = await checkout(context, { "rates.txt": "10%\n" });
    writeFileSync(join(cwd, "notes.txt"), "作業中\n");
    git(cwd, "add", "-N", "--", "notes.txt");
    const staged = index(cwd);
    const head = git(cwd, "rev-parse", "HEAD");
    const review = randomUUID();

    expect(await invoke("gitStagedChanges", id, review)).toMatchObject({
      files: [],
    });
    await expect(
      invoke("gitStagedCommitPreview", id, review, "料金を変更する"),
    ).rejects.toThrow("ステージ済みの変更がありません");
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
    expect(index(cwd)).toEqual(staged);
    expect(readFileSync(join(cwd, "notes.txt"), "utf8")).toBe("作業中\n");
  },
);

test.skipIf(!supportsCommitGuard())(
  "別操作の index.lock や再ステージを検出し、どちらも上書きしない",
  async (context) => {
    const {
      session: { id, cwd },
      git,
      invoke,
      confirm,
      preview,
      realIndex,
      index,
      message,
      service,
    } = await commitFixture(context);
    const otherLock = realIndex + ".lock";
    writeFileSync(otherLock, "別の Git 処理\n");
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "index-locked",
    });
    expect(readFileSync(otherLock, "utf8")).toBe("別の Git 処理\n");
    rmSync(otherLock);
    expect(
      await invoke("gitStagedCommitAcknowledge", id, preview.request, "result"),
    ).toBe(true);
    const review = randomUUID();
    await invoke("gitStagedChanges", id, review);
    const approval = await service.api.gitStagedCommitPreview(
      id,
      review,
      message,
    );
    writeFileSync(join(cwd, "rates.txt"), "30%\n");
    git(cwd, "add", "rates.txt");
    const restaged = index(cwd);
    expect(
      await invoke("gitStagedCommit", id, review, approval.request, message),
    ).toEqual({ status: "failed", reason: "stale" });
    expect(git(cwd, "show", ":rates.txt")).toBe("30%\n");
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
    expect(index(cwd)).toEqual(restaged);
  },
);

test.skipIf(!supportsCommitGuard())(
  "別セッションや異なるメッセージでの確定を拒み、アーカイブ後の確認は使えない",
  async (context) => {
    const fixture = await commitFixture(context);
    const {
      repository,
      service,
      session: { id, cwd },
      git,
      invoke,
      review,
      preview,
      message,
      confirm,
    } = fixture;
    const sibling = await service.api.create(repository, "別件");
    expect(
      await invoke(
        "gitStagedCommit",
        sibling.id,
        review,
        preview.request,
        message,
      ),
    ).toEqual({ status: "failed", reason: "stale" });
    expect(
      await invoke(
        "gitStagedCommit",
        id,
        review,
        preview.request,
        message + "\n",
      ),
    ).toEqual({ status: "failed", reason: "stale" });
    service.api.archive(id, true);
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "unavailable",
    });
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
  },
);

test.skipIf(!supportsCommitGuard())(
  "コミット処理中はセッションをアーカイブできず、Git が終わればアーカイブできる",
  async (context) => {
    const {
      session: { id },
      service,
      confirm,
    } = await commitFixture(context);
    const gitCommand = gitCli.git;
    const committing = deferred<void>();
    const release = deferred<void>();
    const spy = vi
      .spyOn(gitCli, "git")
      .mockImplementation(async (cwd, args, ...rest) => {
        if (args.includes("commit")) {
          committing.resolve();
          await release.promise;
        }
        return gitCommand(cwd, args, ...rest);
      });
    context.onTestFinished(() => spy.mockRestore());
    const pending = confirm();
    try {
      await committing.promise;
      expect(() => service.api.archive(id, true)).toThrow(
        errorWithMessage("コミットを実行中"),
      );
    } finally {
      release.resolve();
    }
    expect(await pending).toMatchObject({ status: "committed" });
    expect(() => service.api.archive(id, true)).not.toThrow();
  },
);

test.skipIf(!supportsCommitGuard())(
  "一時領域を後片付けできなくてもコミット済みの版を返し、要求を再送しても増やさない",
  async (context) => {
    const {
      session: { cwd },
      git,
      confirm,
      realIndex,
      preview,
      index,
    } = await commitFixture(context);
    const before = index(cwd);
    const originalRemove = vi.mocked(fsPromises.rm).getMockImplementation();
    let leftBehind: string | undefined;
    const cleanup = vi
      .spyOn(fsPromises, "rm")
      .mockImplementation((path, options) => {
        if (
          typeof path === "string" &&
          basename(path).startsWith("grove-staged-commit-")
        ) {
          leftBehind = path;
          return Promise.reject(new Error("一時領域を削除できない"));
        }
        return originalRemove!(path, options);
      });
    context.onTestFinished(() => {
      cleanup.mockRestore();
      if (leftBehind) rmSync(leftBehind, { recursive: true, force: true });
    });
    expect(await confirm()).toEqual({
      status: "committed",
      commit: git(cwd, "rev-parse", "HEAD").trim(),
      cleanupRequired: true,
    });
    expect(leftBehind).toBeDefined();
    expect(() => readFileSync(realIndex + ".lock")).toThrow(/ENOENT/);
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "recovery-pending",
    });
    expect(git(cwd, "rev-parse", "HEAD^").trim()).toBe(preview.head);
    expect(index(cwd)).toEqual(before);
  },
);

test.skipIf(!supportsCommitGuard())(
  "フック一覧の照合後に参照検証フックが設定で無効化されたらコミットを止める",
  async (context) => {
    const {
      repository,
      session: { cwd },
      git,
      confirm,
      preview,
      index,
    } = await commitFixture(context);
    const before = index(cwd);
    const gitCommand = gitCli.git;
    const duringLaunch = vi
      .spyOn(gitCli, "git")
      .mockImplementation(async (directory, args, ...rest) => {
        if (args.includes("commit"))
          git(
            repository,
            "config",
            "hook.reference-transaction.enabled",
            "false",
          );
        return gitCommand(directory, args, ...rest);
      });
    context.onTestFinished(() => duringLaunch.mockRestore());
    expect(await confirm()).toEqual({
      status: "failed",
      reason: "unsupported",
    });
    expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(preview.head);
    expect(
      git(repository, "config", "--get", "hook.reference-transaction.enabled"),
    ).toBe("false\n");
    expect(index(cwd)).toEqual(before);
  },
);

test.skipIf(!supportsCommitGuard()).for([undefined, "reftable"] as const)(
  "確認したステージ全体を専用ブランチへコミットし、作業ファイルとインデックスを保持する（%s）",
  async (referenceFormat, context) => {
    const {
      repository,
      service,
      session: { id, cwd },
      invoke,
      git,
      index,
    } = await checkout(
      context,
      { "rates.txt": "10%\n" },
      "sha256",
      referenceFormat,
    );
    git(repository, "config", "user.name", "Test");
    git(repository, "config", "user.email", "test@example.org");
    git(repository, "config", "commit.gpgSign", "false");
    const sibling = await service.api.create(repository, "別件");
    const originalIndex = index(repository);
    const originalHead = git(repository, "rev-parse", "HEAD");
    const siblingIndex = index(sibling.cwd);
    const siblingHead = git(sibling.cwd, "rev-parse", "HEAD");
    writeFileSync(join(cwd, "rates.txt"), "20%\n");
    writeFileSync(join(cwd, "extra.txt"), "関連情報\n");
    git(cwd, "add", "rates.txt", "extra.txt");
    git(cwd, "update-index", "--split-index");
    writeFileSync(join(cwd, "rates.txt"), "未ステージの30%\n");
    const before = index(cwd);
    const review = randomUUID();
    const message = "料金を変更する\n\n関連情報を追加する";
    await invoke("gitStagedChanges", id, review);
    const preview = await service.api.gitStagedCommitPreview(
      id,
      review,
      message,
    );
    expect(preview).toMatchObject({
      branch: `refs/heads/ade/${basename(cwd)}`,
      head: originalHead.trim(),
      message: message + "\n",
    });
    expect(
      await invoke("gitStagedCommit", id, review, preview.request, message),
    ).toEqual({
      status: "committed",
      commit: git(cwd, "rev-parse", "HEAD").trim(),
    });
    expect(
      git(cwd, "diff-tree", "--no-commit-id", "-r", "--name-only", "HEAD"),
    ).toBe("extra.txt\nrates.txt\n");
    expect(git(cwd, "show", "HEAD:rates.txt")).toBe("20%\n");
    expect(git(cwd, "show", "HEAD:extra.txt")).toBe("関連情報\n");
    expect(
      git(cwd, "cat-file", "commit", "HEAD")
        .split("\n\n")
        .slice(1)
        .join("\n\n"),
    ).toBe(message + "\n");
    expect(git(cwd, "rev-parse", "HEAD^")).toBe(originalHead);
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("");
    expect(index(cwd)).toEqual(before);
    expect(readFileSync(join(cwd, "rates.txt"), "utf8")).toBe(
      "未ステージの30%\n",
    );
    expect(git(repository, "rev-parse", "HEAD")).toBe(originalHead);
    expect(git(sibling.cwd, "rev-parse", "HEAD")).toBe(siblingHead);
    expect(index(repository)).toEqual(originalIndex);
    expect(index(sibling.cwd)).toEqual(siblingIndex);
  },
);

test("取得時の HEAD とインデックスの差分を開き、再ステージは一覧の更新後に反映する", async (context) => {
  const {
    repository,
    service,
    session: { id, cwd },
    invoke,
    git,
    index,
  } = await checkout(
    context,
    {
      "rates [.].txt": "開始時の料金\n",
      "old\tname.txt": "改名する本文\n",
      "removed.txt": "削除前\n",
    },
    "sha256",
  );
  const path = "rates [.].txt";
  const sibling = await service.api.create(repository, "別件");
  const originalIndex = index(repository);
  const siblingIndex = index(sibling.cwd);
  writeFileSync(join(cwd, path), "現在の HEAD の料金\n");
  git(cwd, "add", "--", path);
  git(cwd, ...testGitIdentity, "commit", "-qm", "現在のレビュー起点");
  const head = git(cwd, "rev-parse", "HEAD").trim();
  const writeStage = (content: string) => {
    writeFileSync(join(cwd, path), content);
    git(cwd, "add", "--", path);
    writeFileSync(join(cwd, path), "現在の HEAD の料金\n");
  };
  writeStage("最初のステージ\n");
  git(cwd, "mv", "--", "old\tname.txt", "new\nname.txt");
  git(cwd, "rm", "--cached", "-q", "--", "removed.txt");
  git(cwd, "update-index", "--split-index");
  const firstRequest = randomUUID();
  const before = index(cwd);
  expect(await invoke("gitStagedChanges", id, firstRequest)).toEqual({
    head,
    renameDetectionUnavailable: false,
    files: [
      { path: "new\nname.txt", oldPath: "old\tname.txt", status: "R" },
      { path, oldPath: path, status: "M" },
      { path: "removed.txt", oldPath: "removed.txt", status: "D" },
    ],
  });
  expect(
    await invoke("gitStagedFile", id, firstRequest, "new\nname.txt"),
  ).toEqual({ before: "改名する本文\n", after: "改名する本文\n" });
  expect(
    await invoke("gitStagedFile", id, firstRequest, "removed.txt"),
  ).toEqual({ before: "削除前\n", after: "" });
  expect(
    await invoke("gitStagedFile", sibling.id, firstRequest, path),
  ).toBeNull();
  await expect(
    invoke("gitStagedFile", id, firstRequest, "not-listed.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
  expect(index(cwd)).toEqual(before);

  writeStage("新しいステージ\n");
  const restaged = index(cwd);
  expect(await invoke("gitStagedFile", id, firstRequest, path)).toEqual({
    before: "現在の HEAD の料金\n",
    after: "最初のステージ\n",
  });
  const nextRequest = randomUUID();
  await invoke("gitStagedChanges", id, nextRequest);
  await invoke("gitStagedCancel", id, firstRequest);
  expect(await invoke("gitStagedFile", id, firstRequest, path)).toBeNull();
  expect(await invoke("gitStagedFile", id, nextRequest, path)).toEqual({
    before: "現在の HEAD の料金\n",
    after: "新しいステージ\n",
  });
  await invoke("gitStagedCancel", id, nextRequest);
  expect(await invoke("gitStagedFile", id, nextRequest, path)).toBeNull();
  expect(index(cwd)).toEqual(restaged);
  expect(index(repository)).toEqual(originalIndex);
  expect(index(sibling.cwd)).toEqual(siblingIndex);
  expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(head);
  expect(readFileSync(join(cwd, path), "utf8")).toBe("現在の HEAD の料金\n");
});

test("初回コミット前は空の版と比較し、追加予定のファイルは実際のステージ後に表示する", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "base.txt": "以前の版" });
  git(cwd, "switch", "--orphan", "first");
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toEqual({
    head: null,
    renameDetectionUnavailable: false,
    files: [],
  });
  writeFileSync(join(cwd, "intent-only.txt"), "追加予定の本文\n");
  writeFileSync(join(cwd, "draft.txt"), "\uFEFF最初の本文\r\n");
  git(cwd, "add", "-N", "--", "intent-only.txt");
  git(cwd, "add", "--", "draft.txt");
  const refreshed = randomUUID();
  expect(await invoke("gitStagedChanges", id, refreshed)).toEqual({
    head: null,
    renameDetectionUnavailable: false,
    files: [{ path: "draft.txt", oldPath: "draft.txt", status: "A" }],
  });
  expect(await invoke("gitStagedFile", id, refreshed, "draft.txt")).toEqual({
    before: "",
    after: "\uFEFF最初の本文\r\n",
  });
  await expect(
    invoke("gitStagedFile", id, refreshed, "intent-only.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
});

test("改名を照合できないときに追加と削除を確認でき、欠けた本文の取得を試みない", async (context) => {
  const oldPath = "old-name.txt";
  const newPath = "new-name.txt";
  const common = "変わらない明細\n".repeat(12);
  const original = "以前の見出し\n" + common;
  const renamed = "更新した見出し\n" + common;
  const {
    session: { id, cwd },
    git,
    invoke,
    index,
  } = await checkout(context, { [oldPath]: original });
  git(cwd, "mv", "--", oldPath, newPath);
  writeFileSync(join(cwd, newPath), renamed);
  git(cwd, "add", "--", newPath);
  const first = randomUUID();
  expect(await invoke("gitStagedChanges", id, first)).toMatchObject({
    renameDetectionUnavailable: false,
    files: [{ path: newPath, oldPath, status: "R" }],
  });
  const headOid = git(cwd, "rev-parse", "HEAD").trim();
  const blob = git(cwd, "rev-parse", "HEAD:" + oldPath).trim();
  const objectPath = `objects/${blob.slice(0, 2)}/${blob.slice(2)}`;
  const objectFile = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    objectPath,
  ).trim();
  rmSync(objectFile);
  const savedIndex = index(cwd);
  const read = vi.spyOn(gitCli, "gitReadLocal");
  context.onTestFinished(() => read.mockRestore());
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toEqual({
    head: headOid,
    renameDetectionUnavailable: true,
    files: [
      { path: newPath, oldPath: newPath, status: "A" },
      { path: oldPath, oldPath, status: "D" },
    ],
  });
  await expect(invoke("gitStagedFile", id, request, oldPath)).rejects.toThrow(
    errorWithMessage("本文を読み取れません"),
  );
  expect(
    read.mock.calls.some(
      ([, args]) =>
        args[0] === "cat-file" && args[1] === "blob" && args[2] === blob,
    ),
  ).toBe(false);
  expect(await invoke("gitStagedFile", id, request, newPath)).toEqual({
    before: "",
    after: renamed,
  });
  expect(index(cwd)).toEqual(savedIndex);
});

test("バイナリと上限を超える本文を拒否し、サブモジュールはコミット ID を表示する", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "base.txt": "初期版" });
  const head = git(cwd, "rev-parse", "HEAD").trim();
  writeFileSync(join(cwd, "opaque.dat"), Buffer.from([0, 1, 2]));
  writeFileSync(join(cwd, "large.txt"), "x".repeat(8 * 1024 * 1024 + 1));
  git(cwd, "add", "--", "opaque.dat", "large.txt");
  git(cwd, "update-index", "--add", "--cacheinfo", `160000,${head},module`);
  const request = randomUUID();
  await invoke("gitStagedChanges", id, request);
  await expect(
    invoke("gitStagedFile", id, request, "opaque.dat"),
  ).rejects.toThrow(errorWithMessage("バイナリ"));
  await expect(
    invoke("gitStagedFile", id, request, "large.txt"),
  ).rejects.toThrow(errorWithMessage("8 MiB"));
  expect(await invoke("gitStagedFile", id, request, "module")).toEqual({
    before: "",
    after: `Subproject commit ${head}\n`,
  });
});

test("競合中のパスをステージ済みの本文として開かず、同じ一覧の別ファイルを読める", async (context) => {
  const {
    repository,
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, {
    "conflict.txt": "元の本文\n",
    "independent.txt": "確認前\n",
  });
  git(repository, "switch", "-qc", "incoming");
  writeFileSync(join(repository, "conflict.txt"), "取り込む内容\n");
  git(repository, ...testGitIdentity, "commit", "-qam", "取り込む変更");
  writeFileSync(join(cwd, "conflict.txt"), "現在の内容\n");
  git(cwd, ...testGitIdentity, "commit", "-qam", "現在の変更");
  expect(() => git(cwd, ...testGitIdentity, "merge", "incoming")).toThrow(
    errorWithMessage(/Command failed/),
  );
  writeFileSync(join(cwd, "independent.txt"), "別ファイルのステージ\n");
  git(cwd, "add", "--", "independent.txt");
  const stages = git(cwd, "ls-files", "--unmerged");
  expect(stages).toContain("conflict.txt");
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toMatchObject({
    files: [
      { path: "conflict.txt", oldPath: "conflict.txt", status: "U" },
      { path: "independent.txt", oldPath: "independent.txt", status: "M" },
    ],
  });
  await expect(
    invoke("gitStagedFile", id, request, "conflict.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
  expect(await invoke("gitStagedFile", id, request, "independent.txt")).toEqual(
    {
      before: "確認前\n",
      after: "別ファイルのステージ\n",
    },
  );
  expect(git(cwd, "ls-files", "--unmerged")).toBe(stages);
});

test("ファイルを選び直すと古い本文の取得を取り消し、新しい選択の本文だけを返す", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, {
    "first.txt": "以前の一件目\n",
    "next.txt": "以前の二件目\n",
  });
  writeFileSync(join(cwd, "first.txt"), "ステージした一件目\n");
  writeFileSync(join(cwd, "next.txt"), "ステージした二件目\n");
  git(cwd, "add", "--", "first.txt", "next.txt");
  const request = randomUUID();
  await invoke("gitStagedChanges", id, request);
  const began = deferred<void>();
  const release = deferred<void>();
  const gitRead = gitCli.gitReadLocal;
  let delay = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (directory, args, options) => {
      const output = await gitRead(directory, args, options);
      if (delay && args[0] === "cat-file" && args[1] === "blob") {
        delay = false;
        began.resolve();
        await release.promise;
      }
      return output;
    });
  context.onTestFinished(() => {
    release.resolve();
    hook.mockRestore();
  });
  const earlier = Promise.resolve(
    invoke("gitStagedFile", id, request, "first.txt"),
  ).catch((error: unknown) => error);
  await began.promise;
  const selected = invoke("gitStagedFile", id, request, "next.txt");
  release.resolve();
  expect(await earlier).toMatchObject({ name: "AbortError" });
  expect(await selected).toEqual({
    before: "以前の二件目\n",
    after: "ステージした二件目\n",
  });
});

test("ステージ一覧の取得中に HEAD が変わったら、更新した一覧からだけ本文を開ける", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "staged.txt": "最初の HEAD\n" });
  writeFileSync(join(cwd, "staged.txt"), "ステージ済み\n");
  git(cwd, "add", "--", "staged.txt");
  const gitRead = gitCli.gitReadLocal;
  let moveHead = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (directory, args, options) => {
      const output = await gitRead(directory, args, options);
      if (moveHead && args.includes("diff-index")) {
        moveHead = false;
        git(cwd, ...testGitIdentity, "commit", "-qm", "一覧取得中に移動");
      }
      return output;
    });
  context.onTestFinished(() => hook.mockRestore());
  const invalid = randomUUID();
  await expect(invoke("gitStagedChanges", id, invalid)).rejects.toThrow(
    errorWithMessage("一覧の取得中に HEAD が変わりました"),
  );
  expect(await invoke("gitStagedFile", id, invalid, "staged.txt")).toBeNull();
  writeFileSync(join(cwd, "staged.txt"), "新しい本文\n");
  git(cwd, "add", "--", "staged.txt");
  const refreshed = randomUUID();
  expect(await invoke("gitStagedChanges", id, refreshed)).toMatchObject({
    head: git(cwd, "rev-parse", "HEAD").trim(),
  });
  expect(await invoke("gitStagedFile", id, refreshed, "staged.txt")).toEqual({
    before: "ステージ済み\n",
    after: "新しい本文\n",
  });
});

test("一覧を開き直すと取得中だった一覧を取り消し、古い要求で本文を開けない", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "staged.txt": "元の本文\n" });
  writeFileSync(join(cwd, "staged.txt"), "ステージされた本文\n");
  git(cwd, "add", "--", "staged.txt");
  const started = deferred<void>();
  const gitRead = gitCli.gitReadLocal;
  let watching = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation((directory, args, options) => {
      const read = gitRead(directory, args, options);
      if (watching && args.includes("diff-index")) {
        watching = false;
        started.resolve();
      }
      return read;
    });
  context.onTestFinished(() => hook.mockRestore());
  const first = randomUUID();
  const obsolete = Promise.resolve(invoke("gitStagedChanges", id, first)).catch(
    (error: unknown) => error,
  );
  await started.promise;
  const second = randomUUID();
  const current = invoke("gitStagedChanges", id, second);
  expect(await obsolete).toMatchObject({ name: "AbortError" });
  expect(await current).toMatchObject({
    renameDetectionUnavailable: false,
    files: [{ path: "staged.txt", oldPath: "staged.txt", status: "M" }],
  });
  expect(await invoke("gitStagedFile", id, first, "staged.txt")).toBeNull();
  expect(await invoke("gitStagedFile", id, second, "staged.txt")).toEqual({
    before: "元の本文\n",
    after: "ステージされた本文\n",
  });
  expect(
    hook.mock.calls.filter(([, args]) => args.includes("--no-renames")),
  ).toHaveLength(0);
});

test("HEAD の照合中に一覧を閉じると取消になり、初回コミット前の一覧を返さない", async (context) => {
  const {
    session: { id },
    invoke,
  } = await checkout(context, { "tracked.txt": "元の本文\n" });
  const started = deferred<void>();
  const gitReadText = gitCli.gitReadLocalText;
  const hook = vi
    .spyOn(gitCli, "gitReadLocalText")
    .mockImplementation((cwd, args, options) => {
      const read = gitReadText(cwd, args, options);
      if (args[0] === "rev-parse" && args.includes("--quiet"))
        started.resolve();
      return read;
    });
  context.onTestFinished(() => hook.mockRestore());
  const request = randomUUID();
  const pending = Promise.resolve(
    invoke("gitStagedChanges", id, request),
  ).catch((error: unknown) => error);
  await started.promise;
  await invoke("gitStagedCancel", id, request);
  expect(await pending).toMatchObject({ name: "AbortError" });
  expect(await invoke("gitStagedFile", id, request, "tracked.txt")).toBeNull();
});

test("壊れたインデックスで改名の有無にかかわらず一覧を取得できなければ失敗を返す", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "tracked.txt": "元の本文\n" });
  const indexPath = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  const validIndex = readFileSync(indexPath);
  writeFileSync(indexPath, "incomplete");
  const request = randomUUID();
  await expect(invoke("gitStagedChanges", id, request)).rejects.toThrow(
    errorWithMessage(" -M "),
  );
  expect(await invoke("gitStagedFile", id, request, "tracked.txt")).toBeNull();
  expect(readFileSync(indexPath, "utf8")).toBe("incomplete");
  writeFileSync(indexPath, validIndex);
  expect(await invoke("gitStagedChanges", id, randomUUID())).toMatchObject({
    files: [],
  });
});

test.skipIf(process.platform !== "linux")(
  "UTF-8 に変換できないパスを一覧で識別し、別のファイルの本文として開かない",
  async (context) => {
    const {
      session: { id, cwd },
      service: { api },
      invoke,
      git,
    } = await checkout(context, { "base.txt": "元の本文\n" });
    writeFileSync(
      Buffer.concat([Buffer.from(cwd + "/opaque-"), Buffer.from([0xff])]),
      "開けないパス\n",
    );
    writeFileSync(join(cwd, "opaque-\\xff"), "似たパスの本文\n");
    git(cwd, "add", "--all");
    const request = randomUUID();
    expect(await invoke("gitStagedChanges", id, request)).toMatchObject({
      files: [
        { path: "opaque-\\xff", oldPath: "opaque-\\xff", status: "A" },
        {
          path: "",
          oldPath: "",
          status: "A",
          unsupportedLabel: expect.stringContaining("\\xff"),
        },
      ],
    });
    await expect(api.gitStagedFile(id, request, "")).rejects.toThrow(
      errorWithMessage("表示できません"),
    );
    expect(await invoke("gitStagedFile", id, request, "opaque-\\xff")).toEqual({
      before: "",
      after: "似たパスの本文\n",
    });
  },
);
