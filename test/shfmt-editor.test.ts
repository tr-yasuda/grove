import { execFileSync } from "node:child_process";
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Service } from "../src/service.ts";
import { ShfmtFormats } from "../src/modules/editor/shfmt.ts";
import { deferred } from "./deferred.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

const scriptPath = "scripts/deploy.sh";
const otherPath = "scripts/other.sh";
const saved = "#!/bin/bash\nprintf ready\n";
const draft = "#!/bin/bash\nif true;then\nprintf draft\nfi\n";
const formatted = "#!/bin/bash\nif true; then\n  printf draft\nfi\n";
const originalPath = process.env.PATH;
let root: string;
let repository: string;
let executable: string;
let service: Service;
let session: Awaited<ReturnType<Service["api"]["create"]>>;

async function install(program: string, version = "v3.14.1") {
  await writeFile(
    executable,
    `#!${process.execPath}
const { readFileSync, writeFileSync, rmSync } = require("node:fs");
if (process.argv[2] === "--version") {
  console.log(${JSON.stringify(version)});
  process.exit(0);
}
const source = readFileSync(0, "utf8");
${program}
`,
    { mode: 0o700 },
  );
}

async function approval(path = scriptPath) {
  const request = await service.api.prepareShfmt(session.id, path);
  if (!("token" in request)) throw Error(JSON.stringify(request));
  return request;
}

async function run(source = draft) {
  const target = await approval();
  return service.api.runShfmt(session.id, scriptPath, target.token, source);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "grove-shfmt-service-"));
  repository = join(root, "repo");
  const tools = join(root, "bin");
  executable = join(tools, "shfmt");
  await mkdir(join(repository, "scripts"), { recursive: true });
  await mkdir(tools);
  const gitExecutable = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  await symlink(gitExecutable, join(tools, "git"));
  await writeFile(join(repository, scriptPath), saved);
  await writeFile(join(repository, otherPath), saved);
  await writeFile(
    join(repository, ".editorconfig"),
    "[*.sh]\nindent_size = 2\n",
  );
  await writeFile(
    join(repository, "scripts/.editorconfig"),
    "[*.sh]\nindent_style = space\n",
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("config", "maintenance.auto", "false");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("PATH", [tools, originalPath].join(delimiter));
  service = new Service(join(root, "sessions.sqlite"), () => {});
  session = await service.api.create(repository, "整形");
});

afterEach(async () => {
  await service?.shutdown();
  service?.store.db.close();
  vi.unstubAllEnvs();
  await rm(root, { force: true, recursive: true });
});

it.each(["v3.14.1", "3.14.1", "v3.15.0"])(
  "版表記 %s の shfmt に未保存本文と設定の写しを渡す",
  async (version) => {
    const sentinel = join(root, "launched");
    await install(
      `
      const path = require("node:path");
      const args = process.argv.slice(2);
      const file = args[2];
      if (args.join(" ") !== "--apply-ignore --filename " + file + " -") process.exit(10);
      if (path.relative(process.cwd(), file) !== "scripts/deploy.sh") process.exit(11);
      if (process.cwd() === ${JSON.stringify(session.cwd)}) process.exit(12);
      if (readFileSync(".editorconfig", "utf8") !== "[*.sh]\\nindent_size = 2\\n") process.exit(13);
      if (readFileSync("scripts/.editorconfig", "utf8") !== "[*.sh]\\nindent_style = space\\n") process.exit(14);
      if (readFileSync("../.editorconfig", "utf8") !== "root = true\\n") process.exit(15);
      if (source !== ${JSON.stringify(draft)}) process.exit(16);
      writeFileSync(${JSON.stringify(sentinel)}, process.cwd());
      process.stdout.write(${JSON.stringify(formatted)});
    `,
      version,
    );
    const target = await approval();
    expect(target).toMatchObject({
      cwd: session.cwd,
      entry: executable,
      configPaths: [
        join(session.cwd, "scripts/.editorconfig"),
        join(session.cwd, ".editorconfig"),
      ],
    });
    await expect(readFile(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
    const bomCrlf = (value: string) =>
      "\uFEFF" + value.replaceAll("\n", "\r\n");
    await expect(
      service.api.runShfmt(
        session.id,
        scriptPath,
        target.token,
        bomCrlf(draft),
      ),
    ).resolves.toEqual({
      kind: "formatted",
      text: bomCrlf(formatted),
    });
    await expect(
      readFile(join(await readFile(sentinel, "utf8"), ".editorconfig")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(session.cwd, scriptPath), "utf8")).toBe(saved);
    expect(await readFile(join(repository, scriptPath), "utf8")).toBe(saved);
  },
);

it("別ファイル、別セッション、取り消し済みの承認で整形しない", async () => {
  await install(`process.stdout.write(${JSON.stringify(formatted)});`);
  const anotherSession = await service.api.create(repository, "別作業");
  const target = await approval();
  await expect(
    service.api.runShfmt(anotherSession.id, scriptPath, target.token, draft),
  ).resolves.toEqual({ kind: "changed" });
  await expect(
    service.api.runShfmt(session.id, otherPath, target.token, draft),
  ).resolves.toEqual({ kind: "changed" });
  const fresh = await approval();
  service.api.cancelShfmt(session.id, target.token);
  await expect(
    service.api.runShfmt(session.id, scriptPath, fresh.token, draft),
  ).resolves.toEqual({ kind: "formatted", text: formatted });
  await expect(
    service.api.runShfmt(session.id, scriptPath, fresh.token, draft),
  ).resolves.toEqual({ kind: "changed" });
  const cancelled = await approval();
  service.api.cancelShfmt(session.id, cancelled.token);
  await expect(
    service.api.runShfmt(session.id, scriptPath, cancelled.token, draft),
  ).resolves.toEqual({ kind: "changed" });
  const navigated = await approval();
  service.cancelShfmtFormats();
  await expect(
    service.api.runShfmt(session.id, scriptPath, navigated.token, draft),
  ).resolves.toEqual({ kind: "changed" });
  const archived = await approval();
  service.api.archive(session.id, true);
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "changed",
  });
  service.api.archive(session.id, false);
  await expect(
    service.api.runShfmt(session.id, scriptPath, archived.token, draft),
  ).resolves.toEqual({ kind: "changed" });
});

it.each(["file", "config", "new config", "executable"] as const)(
  "確認後に %s が変わると起動しない",
  async (changed) => {
    const sentinel = join(root, "launched");
    await install(
      `writeFileSync(${JSON.stringify(sentinel)}, "launched"); process.stdout.write(source);`,
    );
    if (changed === "new config")
      await rm(join(session.cwd, "scripts/.editorconfig"));
    const target = await approval();
    const file = {
      file: join(session.cwd, scriptPath),
      config: join(session.cwd, ".editorconfig"),
      "new config": join(session.cwd, "scripts/.editorconfig"),
      executable,
    }[changed];
    await writeFile(file, "changed");
    expect(
      await service.api.runShfmt(session.id, scriptPath, target.token, draft),
    ).toEqual({ kind: "changed" });
    await expect(readFile(sentinel)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("作業ツリーへのリンク、元の checkout、相対 PATH の shfmt を除外する", async () => {
  const internal = join(session.cwd, "shfmt");
  const original = join(repository, "shfmt");
  const linked = join(root, "linked");
  const linkedDirectory = join(root, "linked-directory");
  await mkdir(linked);
  await writeFile(internal, "#!/bin/sh\nexit 8\n", { mode: 0o700 });
  await writeFile(original, "#!/bin/sh\nexit 9\n", { mode: 0o700 });
  await symlink(internal, join(linked, "shfmt"));
  await symlink(session.cwd, linkedDirectory);
  vi.stubEnv(
    "PATH",
    [
      "scripts",
      session.cwd,
      repository,
      linked,
      linkedDirectory,
      join(root, "bin"),
    ].join(delimiter),
  );
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "unavailable",
  });
});

it("実行ファイルでない shfmt とアクセスできない shfmt を除外する", async () => {
  const directory = join(root, "directory");
  await mkdir(join(directory, "shfmt"), { recursive: true });
  await install("process.stdout.write(source);");
  await chmod(executable, 0o600);
  vi.stubEnv("PATH", [directory, join(root, "bin")].join(delimiter));
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "unavailable",
  });
});

it("外部へのリンクまたは過大な .editorconfig を確認できない", async () => {
  await install("process.stdout.write(source);");
  const link = join(session.cwd, "scripts/.editorconfig");
  await rm(link);
  await symlink(join(repository, ".editorconfig"), link);
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "configuration",
  });
  await rm(link);
  await writeFile(link, "x".repeat(1024 * 1024));
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "metadataLimit",
  });
});

it("混在改行、CR、バイト上限を超えた本文を起動前に弾く", async () => {
  await install("process.stdout.write(source);");
  await expect(run("echo \0")).resolves.toEqual({ kind: "syntax" });
  await expect(run("echo one\r\necho two\n")).resolves.toEqual({
    kind: "lineEndings",
  });
  await expect(run("echo one\recho two\r")).resolves.toEqual({
    kind: "lineEndings",
  });
  await expect(run("あ".repeat(350_000))).resolves.toEqual({
    kind: "inputLimit",
  });
});

it.each([
  ["v3.14.0", "process.stdout.write(source);", "unsupportedVersion"],
  ["v3.13.9", "process.stdout.write(source);", "unsupportedVersion"],
  ["v4.0.0", "process.stdout.write(source);", "unsupportedVersion"],
  ["v3.14.1", "process.exitCode = 1;", "syntax"],
  ["v3.14.1", "process.exitCode = 2;", "failed"],
  ["v3.14.1", "process.stdout.write(Buffer.from([0xc0, 0xaf]));", "failed"],
  ["v3.14.1", "process.stdout.write('echo bad\\r\\n');", "failed"],
  [
    "v3.14.1",
    `process.stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1)); ${waitForTermination}`,
    "outputLimit",
  ],
  ["v3.14.1", "", "ignored"],
])(
  "shfmt $0 で $2 の場合は適用用の本文を返さない（%#）",
  async (version, program, kind) => {
    await install(program, version);
    await expect(run()).resolves.toEqual({ kind });
    expect(await readFile(join(session.cwd, scriptPath), "utf8")).toBe(saved);
  },
);

it("内側の root が祖先のリンクを探索範囲から外す", async () => {
  const outer = join(session.cwd, ".editorconfig");
  const inner = join(session.cwd, "scripts/.editorconfig");
  await rm(outer);
  await symlink(join(repository, ".editorconfig"), outer);
  await install("process.stdout.write(source);");
  for (const contents of [
    "# header\nROOT: true ; comment\n[*.sh]\nindent_style=space\n",
    "; header\nROOT = TRUE # comment\nroot = true\n[*.sh]\nroot = false\n",
  ]) {
    await writeFile(inner, contents);
    const target = await approval();
    expect(target.configPaths).toEqual([inner]);
    expect(
      await service.api.runShfmt(session.id, scriptPath, target.token, draft),
    ).toEqual({ kind: "formatted", text: draft });
  }
  for (const contents of [
    "root = true\nroot = false\n[*.sh]\n",
    "root = true\nroot = false\u2028other\n[*.sh]\n",
    "[*.sh]\nroot = true\n",
    "\uFEFFroot = true\n[*.sh]\n",
  ]) {
    await writeFile(inner, contents);
    expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
      kind: "configuration",
    });
  }
});

it("版の表示後に shfmt が入れ替わった場合は本文を渡さない", async () => {
  const changed = join(root, "changed");
  const started = join(root, "started");
  await writeFile(
    changed,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(started)}, "started");
`,
    { mode: 0o700 },
  );
  await writeFile(
    executable,
    `#!${process.execPath}
if (process.argv[2] === "--version") {
  require("node:fs").renameSync(${JSON.stringify(changed)}, ${JSON.stringify(executable)});
  console.log("v3.14.1");
}
`,
    { mode: 0o700 },
  );
  expect(await run()).toEqual({ kind: "changed" });
  await expect(readFile(started)).rejects.toMatchObject({ code: "ENOENT" });
});

it("途中で設定を変えると完了した整形を返さない", async () => {
  await install(`
    writeFileSync(${JSON.stringify(join(session.cwd, ".editorconfig"))}, ${JSON.stringify("[*.sh]\nindent_size=3\n")});
    process.stdout.write(source);
  `);
  expect(await run()).toEqual({ kind: "changed" });
  expect(await readFile(join(session.cwd, scriptPath), "utf8")).toBe(saved);
});

it("同じ作業ツリーで処理が重複せず、実行中止後にやり直せる", async () => {
  const started = join(root, "started");
  await install(`
    writeFileSync(${JSON.stringify(started)}, "started");
    setInterval(() => {}, 1000);
  `);
  const target = await approval();
  const pending = service.api.runShfmt(
    session.id,
    scriptPath,
    target.token,
    draft,
  );
  await vi.waitFor(
    async () => expect(await readFile(started, "utf8")).toBe("started"),
    { timeout: 3_000 },
  );
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "busy",
  });
  expect(() => service.api.archive(session.id, true)).toThrow(
    "先に実行を停止してください",
  );
  service.api.cancelShfmt(session.id, target.token);
  expect(await pending).toEqual({ kind: "cancelled" });
  await install("process.stdout.write(source);");
  expect(await run()).toEqual({ kind: "formatted", text: draft });
});

it("アーカイブの取り消し後も待機していた古い確認は発行しない", async () => {
  await install("process.stdout.write(source);");
  const hold = deferred<void>();
  const lock = withWorktreeLock(session.cwd, () => hold.promise);
  const pending = service.api.prepareShfmt(session.id, scriptPath);
  try {
    service.api.archive(session.id, true);
    service.api.archive(session.id, false);
  } finally {
    hold.resolve();
    await lock;
  }
  expect(await pending).toEqual({ kind: "changed" });
  expect(await run()).toEqual({ kind: "formatted", text: draft });
});

it("実行中に対象ファイルがなくなった場合は結果を破棄する", async () => {
  await install(`
    rmSync(${JSON.stringify(join(session.cwd, scriptPath))});
    process.stdout.write(source);
  `);
  expect(await run()).toEqual({ kind: "changed" });
  expect(await service.api.prepareShfmt(session.id, scriptPath)).toEqual({
    kind: "changed",
  });
  expect(await readFile(join(repository, scriptPath), "utf8")).toBe(saved);
});

it("確認後に同じ作業ツリーの別の実行が始まると再承認が必要になる", async () => {
  await install("process.stdout.write(source);");
  let busy = false;
  const shfmt = new ShfmtFormats(service.store, () => busy);
  try {
    const target = await shfmt.api.prepareShfmt(session.id, scriptPath);
    if (!("token" in target)) throw Error("初回の確認に失敗しました。");
    busy = true;
    expect(
      await shfmt.api.runShfmt(session.id, scriptPath, target.token, draft),
    ).toEqual({ kind: "busy" });
    busy = false;
    expect(
      await shfmt.api.runShfmt(session.id, scriptPath, target.token, draft),
    ).toEqual({ kind: "changed" });
  } finally {
    await shfmt.shutdown();
  }
});

it("終了時に版確認で待機中の子プロセスを止める", async () => {
  const started = join(root, "version-started");
  await writeFile(
    executable,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(started)}, process.argv[2]);
setInterval(() => {}, 1000);
`,
    { mode: 0o700 },
  );
  const shfmt = new ShfmtFormats(service.store, () => false);
  try {
    const target = await shfmt.api.prepareShfmt(session.id, scriptPath);
    if (!("token" in target)) throw Error("実行先の確認に失敗しました。");
    const pending = shfmt.api.runShfmt(
      session.id,
      scriptPath,
      target.token,
      draft,
    );
    await vi.waitFor(
      async () => expect(await readFile(started, "utf8")).toBe("--version"),
      { timeout: 3_000 },
    );
    await shfmt.shutdown();
    expect(await pending).toEqual({ kind: "cancelled" });
    expect(await shfmt.api.prepareShfmt(session.id, scriptPath)).toEqual({
      kind: "changed",
    });
  } finally {
    await shfmt.shutdown();
  }
});

it("作業ツリーの待機中に別の実行が始まると確認も整形も進めず、古い承認を破棄する", async () => {
  const started = join(root, "unexpected");
  await writeFile(
    executable,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(started)}, "started");
if (process.argv[2] === "--version") console.log("v3.14.1");
`,
    { mode: 0o700 },
  );
  let busy = false;
  const shfmt = new ShfmtFormats(service.store, () => busy);
  async function startOtherRunWhileQueued<T>(request: () => Promise<T>) {
    const otherRun = withWorktreeLock(session.cwd, async () => {
      busy = true;
    });
    const queued = request();
    try {
      await otherRun;
      return await queued;
    } finally {
      busy = false;
    }
  }
  try {
    const prepare = () => shfmt.api.prepareShfmt(session.id, scriptPath);
    expect(await startOtherRunWhileQueued(prepare)).toEqual({ kind: "busy" });
    const target = await prepare();
    if (!("token" in target)) throw Error("実行先の確認に失敗しました。");
    const execute = () =>
      shfmt.api.runShfmt(session.id, scriptPath, target.token, draft);
    expect(await startOtherRunWhileQueued(execute)).toEqual({ kind: "busy" });
    expect(await execute()).toEqual({ kind: "changed" });
    await expect(readFile(started)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await shfmt.shutdown();
  }
});
