import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import * as files from "../git/files.ts";
import { KarmaOutput } from "./karmaOutput.ts";

const candidate = "TESTS-Chrome_Headless.xml";
const valid =
  '<testsuite tests="1" failures="0" errors="0"><testcase name="works"/></testsuite>';
const exec = promisify(execFile);
function setup() {
  const output = new KarmaOutput();
  onTestFinished(() => output.close());
  return output;
}

test("実行ごとに空の領域を使い、前回の XML を探しに行かない", async () => {
  const previous = setup();
  await writeFile(join(previous.path, candidate), valid);
  const current = setup();
  expect(current.path).not.toBe(previous.path);
  expect(await current.read()).toEqual({ summary: { status: "missing" } });
  await previous.close();
  await expect(access(previous.path, constants.F_OK)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("2つのブラウザー結果がある出力を取り込まない", async () => {
  const output = setup();
  await writeFile(join(output.path, candidate), valid);
  await writeFile(join(output.path, "TESTS-Other.xml"), valid);
  expect(await output.read()).toEqual({ summary: { status: "multiple" } });
});

test.each(["symbolic", "hard"])(
  "別の出力への %s を拒否し、後片付けで参照先を消さない",
  async (kind) => {
    const output = setup();
    const other = await mkdtemp(join(tmpdir(), "grove-other-test-result-"));
    const externalReport = join(other, candidate);
    onTestFinished(() => rm(other, { recursive: true, force: true }));
    await writeFile(externalReport, valid);
    const file = join(output.path, candidate);
    if (kind === "symbolic") await symlink(externalReport, file);
    else await link(externalReport, file);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await output.close();
    await expect(
      access(externalReport, constants.F_OK),
    ).resolves.toBeUndefined();
  },
);

test("出力ディレクトリーをリンクに置き換えると取り込みと削除を止める", async () => {
  const output = setup();
  const other = await mkdtemp(join(tmpdir(), "grove-other-test-result-"));
  const externalReport = join(other, candidate);
  const relocated = output.path + "-moved";
  onTestFinished(() => rm(other, { recursive: true, force: true }));
  await writeFile(externalReport, valid);
  await rename(output.path, relocated);
  try {
    await symlink(other, output.path);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await expect(output.close()).rejects.toThrow(
      "一時出力先を片付けられませんでした",
    );
    await expect(
      access(externalReport, constants.F_OK),
    ).resolves.toBeUndefined();
  } finally {
    await rm(output.path, { force: true });
    await rename(relocated, output.path);
  }
});

test.skipIf(process.platform !== "linux")(
  "名前付きパイプの入力待ちをしない",
  async () => {
    const output = setup();
    await exec("mkfifo", [join(output.path, candidate)]);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
  },
);

test("512 KiB より大きい XML と無効な UTF-8 を拒否する", async () => {
  const output = setup();
  const file = join(output.path, candidate);
  await writeFile(file, valid);
  await truncate(file, 512 * 1024 + 1);
  expect(await output.read()).toEqual({ summary: { status: "tooLarge" } });
  await writeFile(
    file,
    Buffer.concat([Buffer.from(valid), Buffer.from([0xff])]),
  );
  expect(await output.read()).toEqual({ summary: { status: "invalid" } });
});

test("上限ぴったりのレポートは取り込み、契約外のファイル名は拒否する", async () => {
  const output = setup();
  const file = join(output.path, candidate);
  const padding = " ".repeat(512 * 1024 - Buffer.byteLength(valid) - 7);
  await writeFile(file, `<!--${padding}-->${valid}`);
  expect((await output.read()).summary).toMatchObject({
    status: "passed",
    passed: 1,
  });
  for (const name of ["x" + candidate, candidate + ".old"]) {
    await rename(file, join(output.path, name));
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await rename(join(output.path, name), file);
  }
});

test("同名の通常ディレクトリーへの置換を拒否し、置換後の内容を削除しない", async () => {
  const output = setup();
  const moved = output.path + "-moved";
  const report = join(output.path, candidate);
  await rename(output.path, moved);
  try {
    await mkdir(output.path);
    await writeFile(report, valid);
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
    await expect(output.close()).rejects.toThrow(
      "一時出力先を片付けられませんでした",
    );
    await expect(access(report)).resolves.toBeUndefined();
  } finally {
    await rm(output.path, { recursive: true, force: true });
    await rename(moved, output.path);
  }
});

test.each([
  "途中で短くなる",
  "読み取り直後に内容が変わる",
  "他の XML が追加される",
])("出力が %s 場合は途中の結果を取り込まない", async (change) => {
  const output = setup();
  const file = join(output.path, candidate);
  await writeFile(file, valid);
  const read = files.readExactBytes;
  const interception = vi
    .spyOn(files, "readExactBytes")
    .mockImplementationOnce(async (descriptor, size, onEarlyEnd) => {
      if (change === "途中で短くなる") await truncate(file, size - 1);
      const bytes = await read(descriptor, size, onEarlyEnd);
      if (change === "読み取り直後に内容が変わる")
        await writeFile(file, valid + "\n");
      if (change === "他の XML が追加される")
        await writeFile(join(output.path, "TESTS-Other.xml"), valid);
      return bytes;
    });
  try {
    expect(await output.read()).toEqual({ summary: { status: "unsafe" } });
  } finally {
    interception.mockRestore();
  }
});

test.each(["出力", "親", "親の名前"])(
  "%s ディレクトリーを照合後に差し替えても別ディレクトリーのファイルを消さない",
  async (swap) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "grove-cleanup-race-")),
    );
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const parent = await mkdtemp(join(root, "grove-karma-"));
    const output = join(parent, "junit");
    await mkdir(output);
    await writeFile(join(output, candidate), valid);
    const identity = async (directory: string) => {
      const { dev, ino, birthtimeNs } = await stat(directory, { bigint: true });
      return `${dev}:${ino}:${birthtimeNs}`;
    };
    const paths = join(root, "observed.json");
    const beforeUnlink = join(root, "replace-before-unlink.mjs");
    await writeFile(
      beforeUnlink,
      `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
const observed = ${JSON.stringify(paths)};
const report = ${JSON.stringify(candidate)};
if (${swap === "親の名前"}) {
  const parentName = ${JSON.stringify(basename(parent))};
  const lstat = fs.lstatSync;
  let parentChecks = 0;
  fs.lstatSync = (name, options) => {
    const result = lstat(name, options);
    if (name === parentName && ++parentChecks === 2) {
      const moved = parentName + "-moved";
      fs.renameSync(parentName, moved);
      fs.mkdirSync(parentName);
      fs.writeFileSync(join(parentName, report), "別のデータ");
      fs.writeFileSync(observed, JSON.stringify([
        join(process.cwd(), parentName),
        join(process.cwd(), moved, "junit"),
      ]));
    }
    return result;
  };
} else {
  const unlink = fs.unlinkSync;
  fs.unlinkSync = (name) => {
    const output = process.cwd();
    const swapParent = ${swap === "親"};
    const original = swapParent ? dirname(output) : output;
    const moved = original + "-moved";
    fs.renameSync(original, moved);
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(join(output, report), "別のデータ");
    const movedOutput = swapParent ? join(moved, "junit") : moved;
    fs.writeFileSync(observed, JSON.stringify([output, movedOutput]));
    unlink(name);
  };
}
syncBuiltinESMExports();
`,
    );

    await expect(
      exec(
        process.execPath,
        [
          "--import",
          beforeUnlink,
          fileURLToPath(new URL("./karmaOutputCleanup.ts", import.meta.url)),
          await identity(root),
          basename(parent),
          await identity(parent),
          await identity(output),
        ],
        { cwd: root, timeout: 3000 },
      ),
    ).rejects.toMatchObject({ code: 1 });
    const [replacement, moved] = JSON.parse(await readFile(paths, "utf8"));
    await expect(readFile(join(replacement, candidate), "utf8")).resolves.toBe(
      "別のデータ",
    );
    await expect(access(join(moved, candidate))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

test("Grove の起動環境にある NODE_OPTIONS を片付けプロセスに引き継がない", async () => {
  const output = setup();
  await writeFile(join(output.path, candidate), valid);
  vi.stubEnv("NODE_OPTIONS", "--import=/grove-test/nonexistent-preload.mjs");
  try {
    await output.close();
    await expect(access(output.path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    vi.unstubAllEnvs();
  }
});
