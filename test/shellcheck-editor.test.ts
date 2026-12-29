import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { ShellChecks } from "../src/modules/editor/shellCheck.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

const path = "deploy.sh";
const saved = "#!/bin/sh\nprintf 'ready\\n'\n";
const draft = '#!/bin/sh\n\tprintf "😺%s" $1\n';
const gate = JSON.stringify({
  file: "-",
  line: 2,
  column: 15,
  endLine: 2,
  endColumn: 17,
  level: "info",
  code: 2086,
  message: "Double quote to prevent globbing and word splitting.",
});

describe("ShellCheck の作業先とプロセスを制限する", () => {
  let scratch: string;
  let repository: string;
  let systemBin: string;
  let cwd: string;
  let id: string;
  let service: Service;

  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "grove-shellcheck-editor-"));
    repository = join(scratch, "repo");
    systemBin = join(scratch, "tools");
    vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
    await mkdir(repository);
    await mkdir(systemBin);
    await writeFile(join(repository, path), saved);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    service = new Service(join(scratch, "sessions.sqlite"), () => {});
    ({ cwd, id } = await service.api.create(repository, "ShellCheck"));
    const gitExecutable = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    await symlink(gitExecutable, join(systemBin, "git"));
    vi.stubEnv("PATH", systemBin);
  });
  afterEach(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  const install = async (file: string, javascript: string) =>
    writeFile(file, `#!${process.execPath}\n${javascript}\n`, { mode: 0o700 });

  it("プロジェクト外から ShellCheck を起動し、指定引数と未保存本文だけを渡す", async () => {
    const record = join(scratch, "invocation.json");
    vi.stubEnv("SHELLCHECK_OPTS", "--external-sources --exclude=SC2086");
    await install(
      join(systemBin, "shellcheck"),
      `
const { readFileSync, writeFileSync } = require("node:fs");
writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  environmentKeys: Object.keys(process.env).filter((key) => key !== "NODE_V8_COVERAGE").sort(),
  locale: process.env.LC_ALL,
  input: readFileSync(0, "utf8"),
}));
console.log(JSON.stringify({ comments: [${gate}] }));
process.exitCode = 1;
`,
    );
    const result = await service.api.checkShell(id, path, randomUUID(), draft);
    expect(result).toEqual({
      kind: "checked",
      total: 1,
      diagnostics: [
        {
          line: 2,
          column: 16,
          endLine: 2,
          endColumn: 18,
          level: "info",
          code: 2086,
          message: "Double quote to prevent globbing and word splitting.",
        },
      ],
    });
    expect(JSON.parse(await readFile(record, "utf8"))).toEqual({
      args: ["--norc", "--format=json1", "--", "-"],
      cwd: systemBin,
      environmentKeys: ["LC_ALL"],
      locale: "C.UTF-8",
      input: draft,
    });
    expect(await readFile(join(cwd, path), "utf8")).toBe(saved);
  });

  it("明示された方言を優先し、方言が未指定のときだけ拡張子を使う", async () => {
    const script = "deploy.dash";
    await writeFile(join(cwd, script), saved);
    await install(
      join(systemBin, "shellcheck"),
      `
const { readFileSync } = require("node:fs");
const source = readFileSync(0, "utf8");
const args = process.argv.slice(2);
const selected = source.startsWith("# shellcheck shell=bash") ? "bash" : args.includes("--shell=dash") ? "dash" : "unknown";
const diagnostic = { file: "-", line: 1, column: 1, endLine: 1, endColumn: 1, level: "error" };
const found = selected === "dash"
  ? [{ ...diagnostic, code: 3028, message: "In dash, RANDOM is not supported." }]
  : selected === "unknown"
  ? [{ ...diagnostic, code: 2148, message: "Add a shebang or a shell directive." }]
  : args.includes("--shell=dash") ? [{ ...diagnostic, code: 3028, message: "Wrongly overridden." }] : [];
console.log(JSON.stringify({ comments: found }));
process.exitCode = found.length ? 1 : 0;
`,
    );
    const command = 'printf "%s" "$RANDOM"\n';
    expect(
      await service.api.checkShell(id, script, randomUUID(), command),
    ).toMatchObject({
      kind: "checked",
      total: 1,
      diagnostics: [{ code: 3028, line: 1 }],
    });
    expect(
      await service.api.checkShell(
        id,
        script,
        randomUUID(),
        "# shellcheck shell=bash\n" + command,
      ),
    ).toEqual({
      kind: "checked",
      total: 0,
      diagnostics: [],
    });
    expect(
      await service.api.checkShell(
        id,
        script,
        randomUUID(),
        "# shellcheck disable=SC2148 # shell=bash would change this check\n" +
          command,
      ),
    ).toMatchObject({
      kind: "checked",
      total: 1,
      diagnostics: [{ code: 3028 }],
    });
    expect(
      await service.api.checkShell(id, path, randomUUID(), command),
    ).toMatchObject({
      kind: "checked",
      total: 1,
      diagnostics: [{ code: 2148, line: 1 }],
    });
  });

  it("相対 PATH、作業ツリー、元のリポジトリ、同じ場所へのリンクから実行しない", async () => {
    const repositoryTool = join(repository, "shellcheck");
    const worktreeTool = join(cwd, "shellcheck");
    const linkedDirectory = join(scratch, "linked-tools");
    await mkdir(linkedDirectory);
    for (const script of [repositoryTool, worktreeTool]) {
      await install(script, "console.log(JSON.stringify({ comments: [] }));");
    }
    await symlink(worktreeTool, join(linkedDirectory, "shellcheck"));
    vi.stubEnv(
      "PATH",
      [".", cwd, repository, linkedDirectory, systemBin].join(delimiter),
    );
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      { kind: "unavailable" },
    );
    await mkdir(join(systemBin, "shellcheck"));
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      { kind: "unavailable" },
    );
  });

  it("作業ツリーを指す PATH の別名を経由するときも、そのツリーから起動しない", async () => {
    const alias = join(scratch, "worktree-alias");
    const external = join(scratch, "external-shellcheck");
    await install(external, "console.log(JSON.stringify({ comments: [] }));");
    await symlink(cwd, alias);
    await symlink(external, join(cwd, "shellcheck"));
    vi.stubEnv("PATH", [alias, systemBin].join(delimiter));
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      {
        kind: "unavailable",
      },
    );
  });

  it("起動権限のない候補を飛ばし、次に見つかった有効な実行ファイルを使う", async () => {
    const extra = join(scratch, "extra");
    await mkdir(extra);
    await install(join(systemBin, "shellcheck"), "process.exitCode = 2;");
    await chmod(join(systemBin, "shellcheck"), 0o600);
    await install(
      join(extra, "shellcheck"),
      "console.log(JSON.stringify({ comments: [] }));",
    );
    vi.stubEnv("PATH", [systemBin, extra].join(delimiter));
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      {
        kind: "checked",
        diagnostics: [],
        total: 0,
      },
    );
  });

  it.each([
    [
      "処理失敗",
      `console.log(JSON.stringify({ comments: [${gate}] })); process.exitCode = 2;`,
      "failed",
    ],
    [
      "不正な応答",
      'console.log("cannot read"); process.exitCode = 1;',
      "invalidOutput",
    ],
    [
      "過大な出力",
      `process.stderr.write("x".repeat(4 * 1024 * 1024 + 1)); ${waitForTermination}`,
      "outputLimit",
    ],
  ] as const)("%sと診断を区別する", async (_label, script, kind) => {
    await install(join(systemBin, "shellcheck"), script);
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      { kind },
    );
    expect(await readFile(join(cwd, path), "utf8")).toBe(saved);
  });

  it("作業ツリーにある通常ファイルと1 MiB以内の本文を受け取る", async () => {
    await install(
      join(systemBin, "shellcheck"),
      "console.log(JSON.stringify({ comments: [] }));",
    );
    await symlink(join(repository, path), join(cwd, "link.sh"));
    expect(
      await service.api.checkShell(id, "link.sh", randomUUID(), draft),
    ).toEqual({ kind: "changed" });
    expect(
      await service.api.checkShell(
        id,
        path,
        randomUUID(),
        "文".repeat(349_526),
      ),
    ).toEqual({ kind: "inputLimit" });
    await service.api.archive(id, true);
    expect(await service.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      { kind: "changed" },
    );
  });

  it("検査が作業ツリーを待つ間は一致した要求だけを中止できる", async () => {
    await install(
      join(systemBin, "shellcheck"),
      "console.log(JSON.stringify({ comments: [] }));",
    );
    const running = service.api.checkShell(id, path, randomUUID(), draft);
    service.api.cancelShellCheck(id, randomUUID());
    expect(await running).toEqual({
      kind: "checked",
      diagnostics: [],
      total: 0,
    });

    const blocked = deferred<void>();
    const lock = withWorktreeLock(cwd, () => blocked.promise);
    const request = randomUUID();
    const pending = service.api.checkShell(id, path, request, draft);
    try {
      service.api.cancelShellCheck(id, request);
    } finally {
      blocked.resolve();
      await lock;
    }
    expect(await pending).toEqual({ kind: "cancelled" });
  });

  it("同じセッションで再検査すると先の要求が中止される", async () => {
    await install(
      join(systemBin, "shellcheck"),
      "console.log(JSON.stringify({ comments: [] }));",
    );
    const old = service.api.checkShell(id, path, randomUUID(), saved);
    const latest = service.api.checkShell(id, path, randomUUID(), draft);
    expect(await old).toEqual({ kind: "cancelled" });
    expect(await latest).toEqual({
      kind: "checked",
      diagnostics: [],
      total: 0,
    });
  });

  it("Grove の終了時は待機中の検査が中止され、新規の検査を受け付けない", async () => {
    const checker = new ShellChecks(service.store);
    const blocked = deferred<void>();
    const lock = withWorktreeLock(cwd, () => blocked.promise);
    const pending = checker.api.checkShell(id, path, randomUUID(), draft);
    const closing = checker.shutdown();
    blocked.resolve();
    await lock;
    await closing;
    expect(await pending).toEqual({ kind: "cancelled" });
    expect(await checker.api.checkShell(id, path, randomUUID(), draft)).toEqual(
      { kind: "changed" },
    );
  });
});
