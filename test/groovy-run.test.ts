import { execFileSync } from "node:child_process";
import {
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
import { delimiter, dirname, join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "scripts/集計 report.groovy";
const source = "println '集計'\n";

async function setup(context: TestContext) {
  const scratch = await mkdtemp(
    join(await realpath(tmpdir()), "grove-groovy-"),
  );
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const repository = join(scratch, "repository");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  await mkdir(join(repository, "scripts"), { recursive: true });
  await writeFile(join(repository, path), source);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const bin = join(scratch, "bin");
  await mkdir(bin);
  const executable = join(bin, "groovy");
  const install = (script: string) =>
    writeFile(executable, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
    ...service.api,
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
  };
  const { id, cwd } = await service.api.create(repository, "Groovy");
  const dispatch = (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args);
  const prepare = (file = path, version = fileTextVersion(source)) =>
    service.api.prepareGroovyRun(id, file, { version, args: [] });
  const confirm = async () => {
    const preview = await prepare();
    if (preview.kind !== "ready") throw Error(preview.kind);
    return preview;
  };
  return { service, id, cwd, executable, install, dispatch, prepare, confirm };
}

test("保存済みの Groovy スクリプトを確認して実行し、出力と終了コードを読む", async (context) => {
  const { service, id, cwd, executable, install, dispatch } =
    await setup(context);
  await install(
    [
      "printf 'started' >> launches",
      '[ "$#" = 2 ] && [ "$1" = -e ] || exit 99',
      "pwd -P",
      "cat <&3 || exit 99",
      'printf "sample error\\n" >&2',
      "exit 7",
    ].join("\n"),
  );

  const args = ["two words", "", "--version", "@args.txt", "@@", "緑 🍃"];
  const preview = await dispatch("prepareGroovyRun", id, path, {
    version: fileTextVersion(source),
    args,
  });
  expect(preview).toMatchObject({
    kind: "ready",
    mode: "run",
    path,
    cwd,
    interpreter: "groovy",
    executable,
    args,
  });
  expect(service.api.nodeRunState(id)).toBeUndefined();
  await expect(readFile(join(cwd, "launches"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  if (typeof preview?.token !== "string")
    throw Error("確認を作成できませんでした。");
  const started = await dispatch("startNodeRun", id, preview.token);
  expect(started).toMatchObject({ kind: "started" });
  await vi.waitFor(() =>
    expect(service.api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      interpreter: "groovy",
      stdout: `${cwd}\n{"name":"集計 report.groovy","args":["two words","","--version","@args.txt","@@","緑 🍃"]}\n${source}`,
      stderr: "sample error\n",
      exitCode: 7,
    }),
  );
  expect(await readFile(join(cwd, "launches"), "utf8")).toBe("started");
});

test("Groovy の保存版、拡張子、実行ファイルが確認できない場合は開始できない", async (context) => {
  const { service, id, cwd, executable, prepare } = await setup(context);
  await writeFile(join(cwd, "scripts/build.gradle"), source);
  await symlink("集計 report.groovy", join(cwd, "scripts/link.groovy"));
  const git = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await symlink(git, join(dirname(executable), "git"));
  vi.stubEnv("PATH", dirname(executable));
  expect(await prepare()).toEqual({ kind: "unavailable" });
  await writeFile(executable, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
  expect(await prepare(path, "a".repeat(64))).toEqual({ kind: "changed" });
  expect(await prepare("scripts/build.gradle")).toEqual({ kind: "changed" });
  expect(await prepare("scripts/link.groovy")).toEqual({ kind: "changed" });
  expect(service.api.nodeRunState(id)).toBeUndefined();
});

test.for(["ファイル名", "本文", "実行ファイル"] as const)(
  "確認後に Groovy の%sが変わると実行を開始しない",
  async (changed, context) => {
    const { service, id, cwd, install, confirm } = await setup(context);
    await install("printf 'executed' > launched");
    const { token } = await confirm();
    const original = join(cwd, path);
    switch (changed) {
      case "ファイル名":
        await rename(original, join(cwd, "scripts/移動先.groovy"));
        break;
      case "本文":
        await writeFile(original, "println 'modified'\n");
        break;
      case "実行ファイル":
        await install("printf 'different executable' > launched");
        break;
    }

    expect(service.api.startNodeRun(id, token).kind).toBe("started");
    await vi.waitFor(() =>
      expect(service.api.nodeRunState(id)).toMatchObject({
        phase: "finished",
        error: "changed",
      }),
    );
    await expect(readFile(join(cwd, "launched"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(service.api.startNodeRun(id, token)).toEqual({ kind: "changed" });
  },
);

test("Groovy が本文を読む直前に同名のファイルを書き換えても、確認した本文を渡す", async (context) => {
  const { service, id, cwd, install, confirm } = await setup(context);
  await install(
    [
      'printf "changed after launch" > "scripts/集計 report.groovy"',
      "IFS= read -r metadata <&3 || exit 99",
      "cat <&3",
    ].join("\n"),
  );
  const { token } = await confirm();
  expect(service.api.startNodeRun(id, token).kind).toBe("started");
  await vi.waitFor(() =>
    expect(service.api.nodeRunState(id)).toMatchObject({
      phase: "finished",
      stdout: source,
      stderr: "",
      exitCode: 0,
    }),
  );
  expect(await readFile(join(cwd, path), "utf8")).toBe("changed after launch");
});

test("UTF-8 BOM がある Groovy 本文は確認前に取り除くよう案内する", async (context) => {
  const { cwd, install, prepare } = await setup(context);
  await install("exit 99");
  const withBom = "\uFEFF" + source;
  await writeFile(join(cwd, path), withBom);
  expect(await prepare(path, fileTextVersion(withBom))).toEqual({
    kind: "groovyBom",
  });
});
